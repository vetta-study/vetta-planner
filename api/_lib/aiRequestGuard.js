// Shared AI-call gating: tenant resolution, rate limiting (global breaker +
// per-user hour/month + token budget), and ai_call event logging. Every AI
// route requires a signed-in user since 2026-09-23 — there is no anonymous
// path. Extracted from api/chat.js so api/agent.js (the
// tool-calling agent) enforces the exact same limits instead of drifting.
//
// One agent run == one ai_call event, regardless of internal tool hops — the
// caller logs once after the run completes, same as chat.js always has.
// Because that row lands up to ~55 s after the cap check, checkAiRateLimit
// also reserves an in-flight slot (see reserveAiSlot) that the caller must
// release once its ai_call row is written (register OPEN-32).

import { randomUUID } from "node:crypto";
import { asc, eq, sql } from "drizzle-orm";
import { getDb, schema } from "../../db/client.js";
import { getRedis } from "../../db/redis.js";
import { AI_MONTHLY_CAP } from "../../src/lib/aiLimits.js";
import { ensureMembership, isPseudonymousTenantError } from "./auth.js";
import { aiRemaining as calcAiRemaining, isMonthlyLimited } from "./rateLimit.js";
import { captureServerError } from "./sentry.js";
import { getTenant } from "./tenant.js";

// W4-5 (M5) — no tenant/user tier concept exists anywhere in the codebase
// yet (checked db/schema.js and api/_lib for "tier"/"plan"/"premium": none).
// Actual tiering (different caps per plan) is a product decision this batch
// does not make unilaterally — see docs/workflows.md Wave 4 notes. This is
// the safe partial version: the cap VALUES are now env-configurable (still
// defaulting to the prior hardcoded 50/50) so a future tier rollout can raise
// a specific deployment's cap without a code change. Never silently raised.
export const RATE_LIMIT_PER_HOUR = Number(process.env.AI_HOURLY_CAP_DEFAULT) || 50;
export const RATE_LIMIT_PER_MONTH = Number(process.env.AI_MONTHLY_CAP_DEFAULT) || AI_MONTHLY_CAP;
// Authed per-user monthly cap for mode-scoped callers (e.g. Cortex's
// sessions.summarize / skills.recommend, wired in Task D2). Independently
// env-tunable so a Cortex user's budget doesn't collide with the planner's
// RATE_LIMIT_PER_MONTH suggestion cap. Only takes effect when the caller
// passes both `mode` and `authedMonthlyCap` to checkAiRateLimit — see there.
export const CORTEX_USER_MONTHLY_CAP = Number(process.env.AI_CORTEX_USER_MONTHLY_CAP) || 100;
// Optional global circuit breaker: max ai_call across ALL callers per rolling
// 24h. Off unless AI_GLOBAL_DAILY_CAP is set, because tripping it denies every
// user — operators opt in with a number they're comfortable defending. Catches
// distributed abuse (many IPs) that the per-IP cap alone cannot.
const GLOBAL_DAILY_CAP = Number(process.env.AI_GLOBAL_DAILY_CAP) || 0;
// Admin agent runs (api/admin/[action].js's `assistant`/`coach-plan`/`digest`
// actions, mode:"admin:*") are NOT gated by the student RATE_LIMIT_PER_MONTH
// cap above — an admin asking the cohort assistant a question is a different
// usage pattern than a student's monthly suggestion budget (RATE_LIMIT_PER_MONTH,
// 50/month). They still need
// a breaker against runaway cost, so this is a separate, tenant-scoped daily
// cap, counted from the same events table via the mode prefix.
const ADMIN_AI_DAILY_CAP = Number(process.env.ADMIN_AI_DAILY_CAP) || 50;
// Monthly token-cost budget per authed user. Cost units weight output tokens 4×
// input and cache reads at 0.25× (Gemini Flash-Lite pricing ratios).
// Off unless AI_USER_MONTHLY_TOKEN_BUDGET is set (like GLOBAL_DAILY_CAP).
// NOTE: SQL cost weights already use Gemini ratios (4× output, 0.25× cache-read).
// Budget thresholds in AI_USER/TENANT_MONTHLY_TOKEN_BUDGET are off by default (0).
// When enabling, calibrate against your Gemini spend rather than prior Anthropic values.
const USER_MONTHLY_TOKEN_BUDGET = Number(process.env.AI_USER_MONTHLY_TOKEN_BUDGET) || 0;
// Monthly token-cost budget across the whole tenant (students + admin AI combined).
const TENANT_MONTHLY_TOKEN_BUDGET = Number(process.env.AI_TENANT_MONTHLY_TOKEN_BUDGET) || 0;

// ── Cap rollout mode ───────────────────────────────────────────────────────
// The three budgets above ship at 0 (off) for a good reason, stated at their
// declarations: tripping one denies real users, so an operator should opt in
// with a number they can defend. The catch is that there is no safe way to
// LEARN that number — you cannot calibrate a cap you have never run, and the
// first time you find out a value was too low is when students get a 503.
//
// AI_CAPS_MODE="observe" closes that gap: every cap is evaluated and every
// breach is logged with the observed value, but nothing is denied. Run it for
// a billing cycle, read the real numbers out of the logs, then set
// AI_CAPS_MODE="enforce" (the default) with a value you have evidence for.
//
// Deliberately fails toward enforcement: any value other than "observe" ---
// including unset, empty, or a typo --- enforces. A mode string that silently
// disabled a spend cap would be worse than the disabled caps this replaces.
const CAPS_OBSERVE_ONLY =
  String(process.env.AI_CAPS_MODE || "")
    .trim()
    .toLowerCase() === "observe";

const _capWarnAt = new Map(); // label -> epoch ms
const CAP_WARN_INTERVAL_MS = 60_000;

/**
 * Whether a breached cap should actually deny the request.
 *
 * Always logs the breach --- in observe mode that log IS the deliverable, and
 * in enforce mode it is how you find out a cap is biting. Throttled per label
 * so a sustained breach does not drown the log it lives in.
 *
 * @param {string} label     e.g. "global_daily" --- also the throttle key
 * @param {number} observed  the measured value
 * @param {number} cap       the configured ceiling
 * @returns {boolean} true when the caller should deny
 */
function capBreachDenies(label, observed, cap) {
  const now = Date.now();
  if (now - (_capWarnAt.get(label) || 0) >= CAP_WARN_INTERVAL_MS) {
    _capWarnAt.set(label, now);
    const verdict = CAPS_OBSERVE_ONLY ? "OBSERVE (allowing)" : "ENFORCE (denying)";
    console.warn(`[aiRequestGuard] cap ${label} breached: ${observed} >= ${cap} --- ${verdict}`);
  }
  return !CAPS_OBSERVE_ONLY;
}

/** Test seam only. */
export function _resetCapWarnState() {
  _capWarnAt.clear();
}

// ── Token-estimate size guards (improvement plan item 2.4) ─────────────────
// Replaces the old char-count caps (e.g. "120,000 chars") sprinkled across
// api/chat.js, api/agent.js, etc. with an equivalent token-denominated cap.
// This is a rough calibrated heuristic, NOT an exact tokenizer — Gemini's
// actual tokenizer runs close enough to ~4 chars/token for English prose
// that a hard abuse-prevention ceiling doesn't need a real tokenizer
// dependency (tiktoken/gpt-tokenizer are overkill for a ceiling, not a
// billing figure). aiProvider.js logs {estimatedTokens, actualTokens} per
// suggestion call so this divisor can be recalibrated from real data later.
export const CHARS_PER_TOKEN_ESTIMATE = 4;

/**
 * Rough token-count estimate for `text` — Math.ceil(chars / 4). See the
 * CHARS_PER_TOKEN_ESTIMATE comment above for why this is an approximation,
 * not an exact tokenizer.
 * @param {string|null|undefined} text
 * @returns {number}
 */
export function estimateTokens(text) {
  return Math.ceil(String(text ?? "").length / CHARS_PER_TOKEN_ESTIMATE);
}

// Shared ceiling for the assembled one-shot suggestion prompt (system +
// message combined), enforced from two angles: api/chat.js rejects a request
// outright if the client-sent free-text content alone exceeds it, and
// api/_lib/assembleContext.js's trimElectivesToTokenBudget rank-aware-trims
// the electives listing to stay under it. Both call sites import this one
// constant so the two guards can't silently drift apart on what "too large"
// means for the same underlying model call.
export const SUGGEST_CONTENT_TOKEN_BUDGET = 30_000;

export function clientIpFrom(req) {
  // Vercel prepends the real client IP as the first x-forwarded-for entry, so
  // split(",")[0] is the actual client and cannot be spoofed by the caller.
  return req.headers["x-forwarded-for"]?.split(",")[0]?.trim() || req.socket?.remoteAddress || "unknown";
}

// ── In-flight reservation (register OPEN-32) ───────────────────────────────
// The caps below count ai_call rows, and a row is only written once the run
// finishes, so N simultaneous requests all saw the same count and all passed.
// A reservation taken BEFORE the count closes that window.
//
// Primary: a small per-user pool of Upstash slots (`SET NX PX`). Per user, not
// per user+tenant: every cap it protects counts per user across tenants, and a
// user can self-enrol in any tenant slug (OPEN-20), so a tenant-keyed lock
// would allow one parallel run per slug. More than one slot because the
// planner legitimately overlaps calls — the fire-and-forget column suggestion
// can still be running when the student presses Suggest, and an off-list
// profession lookup can overlap either. Overshoot past any cap is therefore
// bounded at SLOTS-1 per user instead of unbounded.
//
// Fallback when Upstash is unconfigured or erroring (db/redis.js fails OPEN by
// design; this path deliberately does not): an `ai_call_pending` events row
// written before the count, which the count queries include. Not a lock — two
// requests can still both pass in the few ms between insert and count — but
// the window shrinks from the whole run to one round trip. A pending row only
// counts while it is younger than the slot TTL — the same lifetime as an
// Upstash slot — so a run killed before its release stops counting once it
// can no longer be running; reapStaleAiCallPending (monitor-scan cron) deletes
// the leftovers. If even the insert fails the request proceeds unreserved, the
// same fail-open posture as the counts.
//
// 4 slots: each Continue on About You fires a column suggestion with no abort
// (a superseded run keeps its slot until it finishes), so Continue/Back/
// Continue, then Suggest, then an off-list profession lookup is 4 at once for
// an ordinary student. Overshoot stays bounded at 3 calls per user.
export const AI_INFLIGHT_SLOTS_PER_USER = Number(process.env.AI_INFLIGHT_SLOTS_PER_USER) || 4;
// The longest maxDuration any guarded route declares (api/agent.js 60,
// api/chat.js 60, api/professions-lookup.js 70). Vercel reads
// `export const config` statically, so each route keeps a literal; the route
// tests assert none exceeds this.
export const AI_ROUTE_MAX_DURATION_S = 70;
// Outlives the longest guarded run, so a slot whose release never ran
// (instance frozen after res.end) frees itself only once its run is dead.
export const AI_INFLIGHT_TTL_MS = (AI_ROUTE_MAX_DURATION_S + 5) * 1000;
export const AI_CALL_PENDING_TYPE = "ai_call_pending";
// Pending rows older than this are certainly orphaned (TTL + margin).
const AI_PENDING_REAP_AFTER_MS = AI_INFLIGHT_TTL_MS + 5 * 60_000;

// Oldest created_at at which an ai_call_pending row still counts.
function pendingSince() {
  return new Date(Date.now() - AI_INFLIGHT_TTL_MS);
}

/**
 * Delete orphaned ai_call_pending rows (a run killed before its release).
 * They already stopped counting at the TTL; this is table hygiene. Bounded per
 * call, never throws. Run from the monitor-scan cron.
 * @returns {Promise<number|null>} rows deleted, or null when the delete failed
 */
export async function reapStaleAiCallPending(db = getDb()) {
  try {
    const before = new Date(Date.now() - AI_PENDING_REAP_AFTER_MS);
    const result = await db.execute(sql`delete from events where id in (
        select id from events
        where type = ${AI_CALL_PENDING_TYPE} and tenant_id is null and created_at < ${before}
        limit 500)`);
    return result?.rowCount ?? 0;
  } catch (e) {
    console.warn("[aiRequestGuard] stale ai_call_pending reap failed:", e.message);
    return null;
  }
}
// Compare-and-delete, so a run that outlived its TTL cannot free a slot a
// later request has since taken.
const RELEASE_SLOT_SCRIPT =
  'if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) end return 0';

const NOOP_RELEASE = async () => {};

function releaseOnce(fn) {
  let done = false;
  return async () => {
    if (done) return;
    done = true;
    try {
      await fn();
    } catch (e) {
      console.warn("[aiRequestGuard] in-flight release failed:", e.message);
    }
  };
}

async function reserveViaRedis(redis, userId) {
  const token = randomUUID();
  for (let i = 0; i < AI_INFLIGHT_SLOTS_PER_USER; i++) {
    const key = `ai-inflight:${userId}:${i}`;
    const got = await redis.set(key, token, { nx: true, px: AI_INFLIGHT_TTL_MS });
    if (got === "OK") {
      return { ok: true, selfCount: 0, release: releaseOnce(() => redis.eval(RELEASE_SLOT_SCRIPT, [key], [token])) };
    }
  }
  return {
    ok: false,
    status: 429,
    error: "Another AI request is still running. Please wait for it to finish, then try again.",
    reason: "in_flight",
  };
}

async function reserveViaPendingRow(userId, mode) {
  try {
    const db = getDb();
    const [row] = await db
      .insert(schema.events)
      .values({
        tenantId: null,
        userId,
        type: AI_CALL_PENDING_TYPE,
        payload: { status: "pending", mode, startedAt: new Date().toISOString() },
      })
      .returning({ id: schema.events.id });
    if (row?.id == null) return { ok: true, selfCount: 0, release: NOOP_RELEASE };
    return {
      ok: true,
      selfCount: 1,
      release: releaseOnce(() => db.delete(schema.events).where(eq(schema.events.id, row.id))),
    };
  } catch (e) {
    console.warn("[aiRequestGuard] pending ai_call reservation failed, proceeding unreserved:", e.message);
    return { ok: true, selfCount: 0, release: NOOP_RELEASE };
  }
}

/**
 * Reserve an in-flight AI slot for this user. `selfCount` is how many rows the
 * reservation itself added to the cap counts (1 for the pending-row fallback),
 * so the caller can exclude its own reservation.
 * @returns {Promise<{ok: true, selfCount: number, release: () => Promise<void>} | {ok: false, status: number, error: string, reason: string}>}
 */
export async function reserveAiSlot(user, mode = null) {
  const redis = getRedis();
  if (redis) {
    try {
      return await reserveViaRedis(redis, user.id);
    } catch (e) {
      console.warn("[aiRequestGuard] in-flight lock unavailable, falling back to a pending row:", e.message);
    }
  }
  return reserveViaPendingRow(user.id, mode);
}

function monthlyLimitReached(now) {
  const resetDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
  });
  return { ok: false, status: 429, error: `Monthly limit reached: resets on ${resetDate}`, reason: "monthly" };
}

/**
 * Resolve a single tenant_id for the whole request — context assembly and
 * analytics logging MUST agree on the same tenant, so this is the only
 * tenant lookup the AI endpoints perform (call it once, reuse the result).
 * Priority: 1) tenant slug in request body  2) user's oldest membership.
 * Returns null if neither resolves (request proceeds tenant-less).
 * The fallback is ordered because some users belong to more than one tenant
 * (2 of 69 on 2026-09-23); an unordered LIMIT 1 lets Postgres pick either, so
 * the same request could resolve to a different tenant from one call to the next.
 */
export async function resolveTenantId(req, user) {
  if (!user) return null;
  const slug = req.body?.tenant;
  if (slug) {
    const t = await getTenant(slug);
    if (t) {
      // A signed-in user may self-enrol as a student in any tenant by slug
      // (always role=student, no privilege escalation; register OPEN-20 stays
      // open for every unflagged tenant). The exception is the ID-account
      // boundary (spec S4): a pseudonymousStudents tenant never self-enrols
      // (join_required), and an ID account is never enrolled elsewhere
      // (wrong_tenant). Either refusal returns null here — deliberately
      // BEFORE the oldest-membership fallback below, which would otherwise
      // hand a request that named /tum the pilot tenant's id. Every caller
      // already maps null to a 404/400 without opening an incident.
      try {
        await ensureMembership(getDb(), user, t);
      } catch (err) {
        if (isPseudonymousTenantError(err)) return null;
        throw err;
      }
      return t.id;
    }
  }
  try {
    const db = getDb();
    const rows = await db
      .select({ tenantId: schema.memberships.tenantId })
      .from(schema.memberships)
      .where(eq(schema.memberships.userId, user.id))
      .orderBy(asc(schema.memberships.createdAt), asc(schema.memberships.tenantId))
      .limit(1);
    return rows[0]?.tenantId ?? null;
  } catch {
    return null;
  }
}

/**
 * Enforce every AI rate limit for a signed-in caller (global breaker, per-user
 * hour/month, per-user token budget). A null user is refused with 401: the
 * routes already reject signed-out callers, this is the backstop.
 *
 * @param {object} req
 * @param {{id: string}|null} user
 * @param {object} [opts]
 * @param {string} [opts.mode] When set, the monthly count is scoped to
 *   ai_call events whose payload.mode matches this value.
 * @param {number} [opts.authedMonthlyCap] Overrides RATE_LIMIT_PER_MONTH for
 *   the monthly limit check. Ignored unless `mode` is also set. When `mode`
 *   is set but this is omitted, the monthly count is still scoped by mode,
 *   just checked against RATE_LIMIT_PER_MONTH.
 * Also reserves an in-flight slot (reserveAiSlot). Every result carries
 * `release`; on `ok: true` the caller MUST call it once the run's ai_call row
 * is written (and again in a `finally` as a backstop — it is idempotent). A
 * refused request has already been released.
 *
 * @returns {Promise<{ok: true, monthCount: number|null, release: () => Promise<void>} | {ok: false, status: number, error: string, release: () => Promise<void>}>}
 */
export async function checkAiRateLimit(_req, user, opts = {}) {
  if (!user) {
    return { ok: false, status: 401, error: "Sign-in required", reason: "unauthenticated", release: NOOP_RELEASE };
  }
  const slot = await reserveAiSlot(user, opts.mode ?? null);
  if (!slot.ok) return { ...slot, release: NOOP_RELEASE };
  const result = await countAiCaps(user, opts, slot.selfCount);
  if (!result.ok) await slot.release();
  return { ...result, release: slot.release };
}

// The cap counts behind checkAiRateLimit. Each count includes live pending
// reservations (ai_call_pending younger than the TTL) minus `selfCount`, this
// request's own.
async function countAiCaps(user, opts, selfCount) {
  const { mode = null, authedMonthlyCap = null } = opts;
  let monthCount = null;
  const liveSince = pendingSince();

  // Global circuit breaker (opt-in via AI_GLOBAL_DAILY_CAP) — applies to every
  // caller, checked before per-user limits. Defense-in-depth against abuse
  // spread across many accounts.
  if (GLOBAL_DAILY_CAP > 0) {
    try {
      const db = getDb();
      const dayAgo = new Date(Date.now() - 24 * 3600_000);
      const g = await db.execute(sql`select count(*)::int as count from events
          where (type = 'ai_call' or (type = ${AI_CALL_PENDING_TYPE} and created_at >= ${liveSince}))
            and created_at >= ${dayAgo}`);
      const globalCount = Math.max(0, (g.rows[0]?.count ?? 0) - selfCount);
      if (globalCount >= GLOBAL_DAILY_CAP && capBreachDenies("global_daily", globalCount, GLOBAL_DAILY_CAP)) {
        return {
          ok: false,
          status: 503,
          error: "AI is temporarily at capacity. Please try again later.",
          reason: "infra_global_cap",
        };
      }
    } catch (e) {
      // Backstop only — a failure here must not take the whole endpoint down.
      console.warn("[aiRequestGuard] global cap check failed, continuing:", e.message);
    }
  }

  const now = new Date();
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  try {
    const db = getDb();
    const hourAgo = new Date(Date.now() - 3600_000);
    // Reset on the 1st of each calendar month (UTC) — predictable for students.

    const [hourResult, monthResult] = await Promise.all([
      db.execute(sql`select count(*)::int as count from events
            where user_id = ${user.id}
              and (type = 'ai_call' or (type = ${AI_CALL_PENDING_TYPE} and created_at >= ${liveSince}))
              and created_at >= ${hourAgo}`),
      db.execute(sql`select count(*)::int as count from events
            where user_id = ${user.id}
              and (type = 'ai_call' or (type = ${AI_CALL_PENDING_TYPE} and created_at >= ${liveSince}))
              and created_at >= ${monthStart}
              and (${mode}::text is null or payload->>'mode' = ${mode})`),
    ]);

    const hourCount = Math.max(0, (hourResult.rows[0]?.count ?? 0) - selfCount);
    monthCount = Math.max(0, (monthResult.rows[0]?.count ?? 0) - selfCount);

    if (hourCount >= RATE_LIMIT_PER_HOUR) {
      return { ok: false, status: 429, error: `Rate limit: ${RATE_LIMIT_PER_HOUR} AI calls/hour`, reason: "hourly" };
    }
    const effectiveAuthedCap = mode && authedMonthlyCap ? authedMonthlyCap : RATE_LIMIT_PER_MONTH;
    if (isMonthlyLimited(monthCount, effectiveAuthedCap)) {
      return monthlyLimitReached(now);
    }
    // The token budgets (here and checkTenantTokenBudget) sum ai_call rows
    // only, deliberately: an ai_call_pending row carries no token usage, so
    // including it would add 0. A token budget is inherently after-the-fact —
    // a run's cost is unknown until it finishes; the slot pool bounds how many
    // can be in flight.
    if (USER_MONTHLY_TOKEN_BUDGET > 0) {
      try {
        const tokenResult = await db.execute(sql`
            select coalesce(sum(
              coalesce((payload->'tokens'->>'input_tokens')::int, 0)
              + 4 * coalesce((payload->'tokens'->>'output_tokens')::int, 0)
              + 0.25::numeric * coalesce((payload->'tokens'->>'cache_read_input_tokens')::int, 0)
            ), 0)::numeric as cost_units
            from events
            where user_id = ${user.id} and type = 'ai_call' and created_at >= ${monthStart}`);
        const userCost = Number(tokenResult.rows[0]?.cost_units ?? 0);
        if (
          userCost >= USER_MONTHLY_TOKEN_BUDGET &&
          capBreachDenies("user_monthly_tokens", userCost, USER_MONTHLY_TOKEN_BUDGET)
        ) {
          return { ok: false, status: 429, error: "Monthly AI usage budget reached", reason: "token_budget" };
        }
      } catch (e) {
        // Fail OPEN (proceed) — availability over strictness for authed users.
        // Report to Sentry so this budget-check bypass is never silent.
        await captureServerError(e, { where: "aiRequestGuard.userTokenBudget", failOpen: true, userId: user.id });
      }
    }
  } catch (e) {
    // Fail OPEN (proceed) — a DB blip must not deny logged-in users. Report
    // to Sentry so the bypass is visible.
    await captureServerError(e, { where: "aiRequestGuard.dbRateLimit", failOpen: true, userId: user.id });
  }

  return { ok: true, monthCount };
}

/**
 * Monthly weighted-token-cost budget for a tenant. Sums cost units from all
 * ai_call events this calendar month. Accepts an optional db arg so callers
 * with an existing DB handle (e.g. checkAdminAiRateLimit) skip re-calling
 * getDb(). Fails open on DB error — budget is a soft profit backstop.
 *
 * @param {number} tenantId
 * @param {object} [db]
 * @returns {Promise<{ok: true} | {ok: false, status: number, error: string}>}
 */
export async function checkTenantTokenBudget(tenantId, db) {
  if (!TENANT_MONTHLY_TOKEN_BUDGET || !tenantId) return { ok: true };
  try {
    const _db = db ?? getDb();
    const now = new Date();
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const result = await _db.execute(sql`
      select coalesce(sum(
        coalesce((payload->'tokens'->>'input_tokens')::int, 0)
        + 4 * coalesce((payload->'tokens'->>'output_tokens')::int, 0)
        + 0.25::numeric * coalesce((payload->'tokens'->>'cache_read_input_tokens')::int, 0)
      ), 0)::numeric as cost_units
      from events
      where tenant_id = ${tenantId} and type = 'ai_call' and created_at >= ${monthStart}`);
    const costUnits = Number(result.rows[0]?.cost_units ?? 0);
    if (
      costUnits >= TENANT_MONTHLY_TOKEN_BUDGET &&
      capBreachDenies("tenant_monthly_tokens", costUnits, TENANT_MONTHLY_TOKEN_BUDGET)
    ) {
      return {
        ok: false,
        status: 429,
        error: "Monthly AI budget reached for this tenant",
        reason: "tenant_token_budget",
      };
    }
    return { ok: true };
  } catch (e) {
    console.warn("[aiRequestGuard] tenant token budget check failed, allowing:", e.message);
    return { ok: true };
  }
}

/**
 * Tenant-scoped daily breaker for admin agent runs (see ADMIN_AI_DAILY_CAP
 * above). Fails OPEN (allows the call) on a DB error — an admin is an
 * authenticated, role-checked user, so a transient stats-query failure
 * shouldn't block their question.
 *
 * @param {object} db
 * @param {number} tenantId
 * @returns {Promise<{ok: true} | {ok: false, status: number, error: string}>}
 */
export async function checkAdminAiRateLimit(db, tenantId) {
  if (ADMIN_AI_DAILY_CAP <= 0) return checkTenantTokenBudget(tenantId, db);
  try {
    const dayAgo = new Date(Date.now() - 24 * 3600_000);
    // ai_call only: admin runs never reserve an in-flight slot (they do not go
    // through checkAiRateLimit), so no admin ai_call_pending rows exist. This
    // cap therefore keeps the count-after-run race (register OPEN-32 residual).
    const result = await db.execute(sql`select count(*)::int as count from events
        where tenant_id = ${tenantId}
          and type = 'ai_call'
          and payload->>'mode' like 'admin:%'
          and created_at >= ${dayAgo}`);
    const count = result.rows?.[0]?.count ?? 0;
    if (count >= ADMIN_AI_DAILY_CAP) {
      return {
        ok: false,
        status: 429,
        error: `Admin AI daily limit reached (${ADMIN_AI_DAILY_CAP}/day for this tenant)`,
      };
    }
    return checkTenantTokenBudget(tenantId, db);
  } catch (e) {
    console.warn("[aiRequestGuard] admin AI rate limit check failed, allowing:", e.message);
    return { ok: true };
  }
}

/**
 * Compute the `_aiRemaining` counter for the response, given the monthCount
 * resolved by checkAiRateLimit. Null for a signed-out caller.
 *
 * @param {object} params
 * @param {number} [params.authedMonthlyCap] Mirrors checkAiRateLimit's
 *   `opts.authedMonthlyCap` — pass the SAME value given to checkAiRateLimit
 *   so `_aiRemaining` reflects the caller's actual cap (e.g. Cortex's
 *   CORTEX_USER_MONTHLY_CAP) instead of always assuming the planner's
 *   RATE_LIMIT_PER_MONTH. Falls back to RATE_LIMIT_PER_MONTH when omitted —
 *   existing callers that don't pass it keep their prior behavior unchanged.
 */
export function computeAiRemaining({ user, monthCount, authedMonthlyCap = null }) {
  if (!user || monthCount === null) return null;
  return calcAiRemaining(monthCount, authedMonthlyCap ?? RATE_LIMIT_PER_MONTH);
}

/**
 * Read-only current-month ai_call count for one authed user, optionally
 * scoped to a `mode` (e.g. Cortex's shared "cortex_os" budget). Unlike
 * checkAiRateLimit, this never blocks/denies and never touches the hourly
 * burst guard or global breaker — it exists purely so a settings/diagnostic
 * display (Cortex Task E4: Settings > Data "AI spend this month") can show
 * the current count even when the user is already at/over their cap, where
 * checkAiRateLimit's `{ok: false}` path would otherwise omit monthCount
 * entirely. Fails soft (returns null) on a DB error — a display-only read
 * must never throw.
 * @param {string} userId
 * @param {string|null} [mode]
 * @returns {Promise<number|null>}
 */
export async function getAuthedMonthlyModeCount(userId, mode = null) {
  try {
    const db = getDb();
    const now = new Date();
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    // Same row set as checkAiRateLimit's monthly cap (live pending reservations
    // included), so the displayed count is the number the cap compares.
    const result = await db.execute(sql`select count(*)::int as count from events
        where user_id = ${userId}
          and (type = 'ai_call' or (type = ${AI_CALL_PENDING_TYPE} and created_at >= ${pendingSince()}))
          and created_at >= ${monthStart}
          and (${mode}::text is null or payload->>'mode' = ${mode})`);
    return result.rows[0]?.count ?? 0;
  } catch (e) {
    console.warn("[aiRequestGuard] getAuthedMonthlyModeCount failed:", e.message);
    return null;
  }
}

/**
 * Fire-and-forget ai_call event log — analytics + the rate-limit accounting
 * above both read from this. `mode` distinguishes suggestion vs. plan-check
 * (api/chat.js) / agent mode (api/agent.js) for the admin dashboard's funnel.
 * `extra` lets callers append additive payload fields (e.g. agent hop count)
 * without changing this function's contract.
 */
export async function guardTenantBudget(tenantId) {
  if (!tenantId) return null;
  const b = await checkTenantTokenBudget(tenantId);
  return b.ok ? null : b;
}

// F4 — async so callers can await the insert before the serverless handler
// responds (an unawaited insert is silently dropped when the instance freezes
// right after res.end, under-counting the rate-limit rows this feeds).
// Failures are still swallowed — only the ordering guarantee changed.
export async function logAiCallEvent({ tenantId, user, status, mode, model, usage, extra }) {
  try {
    const db = getDb();
    await db.insert(schema.events).values({
      tenantId,
      userId: user?.id || null,
      type: "ai_call",
      payload: {
        tokens: usage || null,
        status,
        mode,
        model: model || null,
        ...(extra || {}),
      },
    });
  } catch {}
}

/**
 * Fire-and-forget cache-hit event log — recorded when a suggestion request is
 * served from api/_lib/aiResponseCache.js instead of calling the model (no
 * quota consumed, no ai_call event). Lets the owner hub compute a cache-hit
 * rate; excludes the circuit-breaker-degraded cache serve (that path already
 * logs `ai_degraded_served` — counting it here would inflate the rate during
 * an "ai" breaker outage, when every request is forced onto the cache).
 */
// F4 — async + awaited at call sites, same reasoning as logAiCallEvent above.
export async function logCacheHitEvent({ tenantId, user, mode }) {
  try {
    const db = getDb();
    await db.insert(schema.events).values({
      tenantId,
      userId: user?.id || null,
      type: "ai_cache_hit",
      payload: { mode },
    });
  } catch {}
}

// Per-instance dedup for rate_limited event logging — an abuser hammering a
// 429 must not turn each rejected request into a DB insert. Soft, per-warm-
// instance bound (not a hard cross-instance guarantee); max-size eviction
// keeps a long-lived instance from growing this Map unbounded.
const RATE_LIMITED_DEDUP_WINDOW_MS = 10 * 60_000;
const RATE_LIMITED_DEDUP_MAX_KEYS = 1000;
const _rateLimitedDedup = new Map(); // userId -> loggedAt

/**
 * Fire-and-forget rate_limited event log. Callers must invoke this from the
 * ROUTE (api/chat.js / api/agent.js) in the 429 return path, AFTER tenant
 * resolution — checkAiRateLimit itself runs before resolveTenantId, so
 * logging inside the guard would always write tenantId:null and the owner
 * hub's per-tenant rate-limit view would stay empty forever. Do not call this
 * for the fail-closed "rate limit check unavailable" 429 or the global-cap
 * 503 — those are infra failures, not abuse, and would pollute the metric.
 */
// Guard rejection reasons that are not caller abuse — an infra/degraded-check
// failure, the signed-out backstop, or an in-flight slot refusal (mostly an
// impatient double-press, and the owner rate-limits panel counts caps, not
// concurrency) — never logged as rate_limited (would pollute the abuse metric).
const INFRA_REJECTION_REASONS = new Set(["infra_global_cap", "infra_check_failed", "unauthenticated", "in_flight"]);

/**
 * Route-level helper: given the {ok:false,...} result of checkAiRateLimit,
 * resolve the tenant (best-effort) and log a rate_limited event — unless the
 * rejection was an infra failure. Call this from api/chat.js / api/agent.js
 * right before returning the guard's error response; it never throws and
 * never blocks the response.
 */
export async function logGuardRejection(req, user, guard, mode) {
  if (!guard || guard.ok || INFRA_REJECTION_REASONS.has(guard.reason)) return;
  let tenantId = null;
  try {
    tenantId = await resolveTenantId(req, user);
  } catch {
    // best-effort only — a failed lookup must not block the 429 response
  }
  await logRateLimitedEvent({
    tenantId,
    userId: user?.id || null,
    reason: guard.reason || "unknown",
    mode: mode || req.body?.mode || null,
    authed: !!user,
  });
}

// F4 — async + awaited at call sites, same reasoning as logAiCallEvent above.
export async function logRateLimitedEvent({ tenantId, userId, reason, mode, authed }) {
  try {
    const key = String(userId || "");
    const now = Date.now();
    const last = _rateLimitedDedup.get(key);
    if (last && now - last < RATE_LIMITED_DEDUP_WINDOW_MS) return;
    if (_rateLimitedDedup.size >= RATE_LIMITED_DEDUP_MAX_KEYS && !_rateLimitedDedup.has(key)) {
      // Evict the oldest entry rather than let the Map grow without bound.
      const oldestKey = _rateLimitedDedup.keys().next().value;
      if (oldestKey !== undefined) _rateLimitedDedup.delete(oldestKey);
    }
    _rateLimitedDedup.set(key, now);
    const db = getDb();
    await db.insert(schema.events).values({
      tenantId: tenantId || null,
      userId: userId || null,
      type: "rate_limited",
      payload: { reason, mode: mode || null, authed: !!authed },
    });
  } catch {}
}

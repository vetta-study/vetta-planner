// Calendar subscription feed (docs/plans/2026-10-04-timetable-next-spec.md
// §6.2, T2): a private, revocable URL per plan that a phone calendar polls.
//
// Security shape, all of it load-bearing:
//   - the token is 32 random bytes (base64url, 43 chars), shown to the student
//     ONCE; only sha256(token) hex is stored (calendar_feeds.token_hash);
//   - the public route's tenant comes from the feed row, and every later query
//     carries that tenant_id; plan_courses has none, so it is scoped through
//     the plan join;
//   - unknown, revoked, flag-off and owner-gone all end in the same 404 (the
//     route decides that; this module only returns null);
//   - reads name their columns (raw SQL here, explicit drizzle maps for the
//     student status read), never a bare select().
//
// The calendar itself is the same pure model the client download uses
// (src/lib/timetable/view.js + ics.js), so the feed cannot drift from it.

import { createHash } from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import { schema } from "../../db/client.js";
import { de } from "../../src/i18n/de.js";
import { intakeOffset } from "../../src/lib/planStructure.js";
import { validAnchor } from "../../src/lib/timetable/anchor.js";
import { buildPlanIcs, icsLabels } from "../../src/lib/timetable/ics.js";
import { buildTimetableModel } from "../../src/lib/timetable/view.js";
import { hexDigestsMatch, mintToken, sha256Hex } from "./bearerToken.js";
import { strongEtag } from "./etag.js";

// The label every error report uses instead of the request path, which
// carries the token (spec §6.2 step 12).
export const FEED_ROUTE_LABEL = "/api/calendar/:token";
export const FEED_REFRESH = "PT1H";
const MAX_PERIOD = 24;
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

const rowsOf = (res) => res?.rows || res || [];

/** The T2 switch: absent or anything but `true` is off. Callers check timetableEnabled first. */
export const calendarFeedEnabled = (tenant) => tenant?.featureFlags?.calendarFeed === true;

export function hashFeedToken(token) {
  return sha256Hex(token);
}

/** A fresh token and the only thing we keep of it. */
export function mintFeedToken() {
  return mintToken();
}

/** The path segment ("<token>.ics", or the bare token) → token, or null. */
export function parseFeedToken(raw) {
  if (typeof raw !== "string") return null;
  const token = raw.endsWith(".ics") ? raw.slice(0, -4) : raw;
  return TOKEN_RE.test(token) ? token : null;
}

/** Constant-time comparison of two sha256 hex digests. */
export function hashesMatch(a, b) {
  return hexDigestsMatch(a, b);
}

/**
 * The key inside every event UID of a feed. One-way from the plan id: the public
 * file must not carry the plan id itself (an internal identifier tied to the
 * account). Stable per plan, so a new link keeps the same UIDs.
 */
export const feedPlanKey = (planId) =>
  `f${createHash("sha256").update(`vetta-calendar-uid:${planId}`).digest("hex").slice(0, 24)}`;

export const feedLang = (raw) => (raw === "de" ? "de" : "en");

/** The path handed to the student once; the client adds the origin. */
export const feedPath = (token, lang) => `/api/calendar/${token}.ics?lang=${feedLang(lang)}`;

// ── Public feed reads ────────────────────────────────────────────────────────

/**
 * The active feed for a token hash with its plan, owner membership and
 * tenant, or null. The membership join makes a feed whose owner left the
 * tenant unreachable; the tenant comes from the feed row, never the request.
 */
export async function findFeedByHash(db, hash) {
  const res = await db.execute(sql`
    SELECT f.id, f.plan_id, f.tenant_id, f.token_hash, p.active_variant, m.intake,
           t.name AS tenant_name, t.rules_config, t.feature_flags
    FROM calendar_feeds f
    JOIN plans p       ON p.id = f.plan_id AND p.tenant_id = f.tenant_id
    JOIN memberships m ON m.user_id = p.user_id AND m.tenant_id = p.tenant_id
    JOIN tenants t     ON t.id = f.tenant_id
    WHERE f.token_hash = ${hash} AND f.revoked_at IS NULL
    LIMIT 1
  `);
  const row = rowsOf(res)[0];
  if (!row || !hashesMatch(row.token_hash, hash)) return null;
  return {
    id: row.id,
    planId: row.plan_id,
    tenantId: row.tenant_id,
    activeVariant: row.active_variant,
    intake: row.intake,
    tenant: {
      id: row.tenant_id,
      name: row.tenant_name,
      rulesConfig: row.rules_config || {},
      featureFlags: row.feature_flags || {},
    },
  };
}

export async function loadFeedSettings(db, tenantId, planId) {
  const res = await db.execute(sql`
    SELECT anchor, groups FROM timetable_plan_settings
    WHERE plan_id = ${planId} AND tenant_id = ${tenantId}
    LIMIT 1
  `);
  const row = rowsOf(res)[0];
  return { anchor: row?.anchor ?? null, groups: row?.groups || {} };
}

/**
 * The plan's active-variant catalogue courses as view.js plan entries.
 * Custom courses are left out (they have no sessions). A stored code that is
 * no longer a live course follows its alias (the live code always wins), so a
 * renamed course keeps its sessions; a code with no course row is dropped.
 * Names follow the feed language when the course carries a German name.
 */
export async function loadFeedPlanEntries(db, tenantId, planId, lang) {
  const res = await db.execute(sql`
    SELECT pc.assigned_q, c.code, c.name, c.ec, c.span, c.i18n
    FROM plan_courses pc
    JOIN plans p ON p.id = pc.plan_id AND p.tenant_id = ${tenantId}
    JOIN courses c ON c.tenant_id = ${tenantId} AND c.code = COALESCE(
      (SELECT a.new_code FROM course_code_aliases a
        WHERE a.tenant_id = ${tenantId} AND a.old_code = pc.course_code
          AND NOT EXISTS (SELECT 1 FROM courses c0 WHERE c0.tenant_id = ${tenantId} AND c0.code = pc.course_code)),
      pc.course_code)
    WHERE pc.plan_id = ${planId} AND pc.variant = p.active_variant AND pc.display_type <> 'custom'
    ORDER BY pc.id
  `);
  return rowsOf(res).map((r) => {
    const deName = r.i18n?.de?.name;
    return {
      course: {
        code: r.code,
        name: lang === "de" && typeof deName === "string" && deName ? deName : r.name,
        ec: Number(r.ec) || 0,
        span: Number(r.span) || 1,
      },
      assignedQ: Number(r.assigned_q),
    };
  });
}

// ── Building the calendar ────────────────────────────────────────────────────

/** Mirrors the client: the intake offset only counts with intakeChoice on. */
export function feedOffset(tenant, intake) {
  // Same flag test as resolveOwnerOffset (api/_lib/hydratePlan.js), so the two can never disagree.
  return tenant?.featureFlags?.intakeChoice ? intakeOffset(tenant.rulesConfig, intake) : 0;
}

/** German only where the tenant serves German at all (featureFlags.bilingualDe). */
export function feedLanguage(tenant, requested) {
  return feedLang(requested) === "de" && tenant?.featureFlags?.bilingualDe === true ? "de" : "en";
}

export function feedLabels(lang) {
  return icsLabels((en) => (lang === "de" && de[en] ? de[en] : en));
}

/**
 * The feed body. An invalid or missing anchor, or a plan with no catalogue
 * courses, is a valid EMPTY calendar — never an error. periodCount is the last
 * occupied column: a term mapped past it has no entries, so no events either
 * (view.js), which makes the events identical to the client download.
 */
export function buildFeedIcs({ tenantName, data, settings, planEntries, slotsPerYear, offset, planId, labels, now }) {
  const anchor = validAnchor(settings?.anchor ?? null, { slotsPerYear, offset });
  let views = [];
  if (anchor && planEntries.length) {
    const last = Math.max(...planEntries.map((p) => p.assignedQ + (p.course.span || 1) - 1));
    const periodCount = Math.min(MAX_PERIOD, Math.max(1, last));
    views = buildTimetableModel({
      data,
      anchor,
      groups: settings?.groups || {},
      planEntries,
      slotsPerYear,
      periodCount,
    }).views;
  }
  return buildPlanIcs({
    // Never student-authored text: the plan name may be the student's own name.
    calName: `Vetta · ${tenantName}`,
    views,
    planKey: feedPlanKey(planId),
    now,
    labels,
    refreshInterval: FEED_REFRESH,
  });
}

/** Strong ETag over the body minus DTSTAMP (which changes on every build). */
export function feedEtag(body) {
  const stable = body
    .split("\r\n")
    .filter((line) => !line.startsWith("DTSTAMP:"))
    .join("\r\n");
  return strongEtag(stable);
}

// Shared with the public API (api/_lib/etag.js); re-exported for the feed route.
export { etagMatches } from "./etag.js";

/** At most one write per feed per hour (spec §6.2 step 10). */
export async function touchFeed(db, feed) {
  await db.execute(sql`
    UPDATE calendar_feeds SET last_fetched_at = now()
    WHERE id = ${feed.id} AND tenant_id = ${feed.tenantId}
      AND (last_fetched_at IS NULL OR last_fetched_at < now() - interval '1 hour')
  `);
}

// ── Student side (api/timetable.js) ──────────────────────────────────────────

const iso = (d) => (d ? new Date(d).toISOString() : null);

/** What the student may see of their link: never the token, never the hash. */
export function feedStatusOut(row) {
  return row
    ? { active: true, createdAt: iso(row.createdAt), lastFetchedAt: iso(row.lastFetchedAt) }
    : { active: false, createdAt: null, lastFetchedAt: null };
}

export async function readFeedStatus(db, tenantId, planId) {
  const CF = schema.calendarFeeds;
  const [row] = await db
    .select({ createdAt: CF.createdAt, lastFetchedAt: CF.lastFetchedAt })
    .from(CF)
    .where(and(eq(CF.planId, planId), eq(CF.tenantId, tenantId), isNull(CF.revokedAt)))
    .limit(1);
  return feedStatusOut(row);
}

function revokeStatement(db, tenantId, planId) {
  const CF = schema.calendarFeeds;
  return db
    .update(CF)
    .set({ revokedAt: sql`now()` })
    .where(and(eq(CF.planId, planId), eq(CF.tenantId, tenantId), isNull(CF.revokedAt)));
}

/**
 * Revokes the plan's active link and creates a new one in ONE batch (one
 * transaction on Neon HTTP). A concurrent create trips the partial unique
 * index calendar_feeds_one_active_idx; the caller turns that into a 409.
 * Returns the token, which is never stored or logged.
 */
export async function createFeed(db, tenantId, planId) {
  const CF = schema.calendarFeeds;
  const { token, hash } = mintFeedToken();
  const [, inserted] = await db.batch([
    revokeStatement(db, tenantId, planId),
    db.insert(CF).values({ tenantId, planId, tokenHash: hash }).returning({ createdAt: CF.createdAt }),
  ]);
  return { token, feed: feedStatusOut({ createdAt: inserted?.[0]?.createdAt ?? new Date(), lastFetchedAt: null }) };
}

/** Idempotent: revoking a plan with no active link changes nothing. */
export async function revokeFeed(db, tenantId, planId) {
  await revokeStatement(db, tenantId, planId);
  return feedStatusOut(null);
}

export function isUniqueViolation(err) {
  return (err?.code ?? err?.cause?.code) === "23505";
}

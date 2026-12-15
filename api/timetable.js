// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

// /api/timetable — student timetable (docs/superpowers/specs/2026-09-27-timetable-design.md §6)
//   GET  ?tenant=<slug>[&planId=<uuid>]  published terms/sessions/exams + the caller's plan settings
//   POST { action: "settings-save", planId, anchor, groups }
//   POST { action: "feed-create", planId, lang } / { action: "feed-revoke", planId }
//        calendar subscription (docs/plans/2026-10-04-timetable-next-spec.md
//        §6.2); 404 unless featureFlags.calendarFeed, and GET then carries
//        `feed` (status only — the token is returned once, by feed-create).
// 404 unless featureFlags.timetable AND rulesConfig.timetable.slotsPerYear.

import { and, eq } from "drizzle-orm";
import { schema } from "../db/client.js";
import { TIMETABLE_PLAN_SETTINGS_COLUMNS } from "../db/columns.js";
import { validAnchor } from "../src/lib/timetable/anchor.js";
import { KINDS } from "../src/lib/timetable/attended.js";
import { handleCorsAndMethod, isAuthDependencyError } from "./_lib/auth.js";
import { enforceIpRateLimit, ipRateLimitOk } from "./_lib/ipRateLimit.js";
import { captureServerError } from "./_lib/sentry.js";
import { resolveStudentContext } from "./_lib/studentContext.js";
import {
  loadPublishedTimetable,
  roomInfoEnabled,
  timetableEnabled,
  timetableSlotsPerYear,
} from "./_lib/timetableData.js";
import {
  calendarFeedEnabled,
  createFeed,
  feedOffset,
  feedPath,
  isUniqueViolation,
  readFeedStatus,
  revokeFeed,
} from "./_lib/timetableFeed.js";
import { withErrorHandler } from "./_lib/withErrorHandler.js";

// 120, matching api/courses.js: a pilot lecture hall shares one NAT address.
const RATE_LIMIT = 120;
const RATE_WINDOW_MS = 10 * 60 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_GROUP_CODES = 200;
const FEED_ACTIONS = new Set(["feed-create", "feed-revoke"]);
const FEED_CREATE_LIMIT = 10;

async function ownedPlan(db, planId, user, tenant) {
  if (typeof planId !== "string" || !UUID.test(planId)) return null;
  const P = schema.plans;
  const [plan] = await db
    .select({ id: P.id })
    .from(P)
    .where(and(eq(P.id, planId), eq(P.userId, user.id), eq(P.tenantId, tenant.id)))
    .limit(1);
  return plan || null;
}

function parseAnchor(a, slotsPerYear) {
  if (a === null) return { value: null };
  const ok =
    a &&
    Number.isInteger(a.academicYear) &&
    a.academicYear >= 2000 &&
    a.academicYear <= 2100 &&
    Number.isInteger(a.slot) &&
    a.slot >= 1 &&
    a.slot <= slotsPerYear &&
    Number.isInteger(a.period) &&
    a.period >= 1 &&
    a.period <= 24;
  return ok ? { value: { academicYear: a.academicYear, slot: a.slot, period: a.period } } : { error: "Invalid anchor" };
}

// JSON.parse gives "__proto__" an own enumerable data property (not the
// special accessor), so it survives a naive {} accumulator and can shadow
// Object.prototype on every later read of `out`/`clean` in this process.
// Object.create(null) accumulators can't be polluted even before the
// explicit key check below; they're converted to plain objects only once,
// right before the sanitized value leaves this function.
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function parseGroups(g) {
  if (g == null) return { value: {} };
  if (typeof g !== "object" || Array.isArray(g)) return { error: "Invalid groups" };
  const entries = Object.entries(g);
  if (entries.length > MAX_GROUP_CODES) return { error: "Too many courses" };
  const out = Object.create(null);
  for (const [code, choice] of entries) {
    if (FORBIDDEN_KEYS.has(code)) return { error: "Invalid groups" };
    if (code.length > 64 || !choice || typeof choice !== "object" || Array.isArray(choice))
      return { error: "Invalid groups" };
    const clean = Object.create(null);
    for (const [kind, label] of Object.entries(choice)) {
      if (FORBIDDEN_KEYS.has(kind)) return { error: "Invalid groups" };
      if (!KINDS.includes(kind) || typeof label !== "string" || !label || label.length > 16)
        return { error: "Invalid groups" };
      clean[kind] = label;
    }
    out[code] = { ...clean };
  }
  return { value: { ...out } };
}

async function storedSettings(db, planId, tenantId) {
  const TPS = schema.timetablePlanSettings;
  const [row] = await db
    .select(TIMETABLE_PLAN_SETTINGS_COLUMNS)
    .from(TPS)
    .where(and(eq(TPS.planId, planId), eq(TPS.tenantId, tenantId)))
    .limit(1);
  return row || null;
}

async function memberIntake(db, user, tenant) {
  const M = schema.memberships;
  const [row] = await db
    .select({ intake: M.intake })
    .from(M)
    .where(and(eq(M.userId, user.id), eq(M.tenantId, tenant.id)))
    .limit(1);
  return row?.intake ?? null;
}

// feed-create / feed-revoke. Same 404 as an unknown route while the flag is
// off, before anything is read.
async function feedAction(res, { user, tenant, db }, body) {
  if (!calendarFeedEnabled(tenant)) return res.status(404).json({ error: "Not found" });
  const plan = await ownedPlan(db, body.planId, user, tenant);
  if (!plan) return res.status(404).json({ error: "Plan not found" });
  if (body.action === "feed-revoke") return res.status(200).json({ feed: await revokeFeed(db, tenant.id, plan.id) });

  // A link to a plan whose columns are not tied to terms would serve an empty
  // calendar forever; the same validity rule the client and the feed use.
  const row = await storedSettings(db, plan.id, tenant.id);
  const offset = feedOffset(tenant, await memberIntake(db, user, tenant));
  if (!validAnchor(row?.anchor ?? null, { slotsPerYear: timetableSlotsPerYear(tenant), offset }))
    return res.status(400).json({ error: "Choose your first column first" });
  if (!(await ipRateLimitOk("feed-create", FEED_CREATE_LIMIT, "1 h", 3600000, user.id)))
    return res.status(429).json({ error: "Too many requests" });
  let created;
  try {
    created = await createFeed(db, tenant.id, plan.id);
  } catch (err) {
    if (isUniqueViolation(err)) return res.status(409).json({ error: "Try again" });
    throw err;
  }
  // The only response that ever carries the token.
  res.setHeader("Cache-Control", "no-store");
  return res.status(200).json({ feed: created.feed, path: feedPath(created.token, body.lang) });
}

async function handler(req, res) {
  if (handleCorsAndMethod(req, res, ["GET", "POST", "OPTIONS"])) return;
  if (await enforceIpRateLimit(req, res, "timetable-burst", RATE_LIMIT, "10 m", RATE_WINDOW_MS)) return;
  try {
    const ctx = await resolveStudentContext(req, res);
    if (!ctx) return;
    const { user, tenant, db } = ctx;
    if (!timetableEnabled(tenant)) return res.status(404).json({ error: "Not found" });
    const slotsPerYear = timetableSlotsPerYear(tenant);
    const TPS = schema.timetablePlanSettings;

    if (req.method === "GET") {
      const data = await loadPublishedTimetable(db, tenant.id, { roomInfo: roomInfoEnabled(tenant) });
      let settings = null;
      let plan = null;
      const planId = req.query?.planId;
      if (planId) {
        plan = await ownedPlan(db, planId, user, tenant);
        if (plan) {
          const row = await storedSettings(db, plan.id, tenant.id);
          settings = row ? { anchor: row.anchor ?? null, groups: row.groups || {} } : { anchor: null, groups: {} };
        }
      }
      // Flag off: the key is absent, so the response is unchanged.
      if (!calendarFeedEnabled(tenant)) return res.status(200).json({ slotsPerYear, ...data, settings });
      const feed = plan ? await readFeedStatus(db, tenant.id, plan.id) : null;
      return res.status(200).json({ slotsPerYear, ...data, settings, feed });
    }

    const body = req.body || {};
    if (FEED_ACTIONS.has(body.action)) return await feedAction(res, ctx, body);
    if (body.action !== "settings-save") return res.status(400).json({ error: "Unknown action" });
    const anchor = parseAnchor(body.anchor, slotsPerYear);
    if (anchor.error) return res.status(400).json({ error: anchor.error });
    const groups = parseGroups(body.groups);
    if (groups.error) return res.status(400).json({ error: groups.error });
    const plan = await ownedPlan(db, body.planId, user, tenant);
    if (!plan) return res.status(404).json({ error: "Plan not found" });
    const values = {
      planId: plan.id,
      tenantId: tenant.id,
      anchor: anchor.value,
      groups: groups.value,
      updatedAt: new Date(),
    };
    await db
      .insert(TPS)
      .values(values)
      .onConflictDoUpdate({
        target: TPS.planId,
        set: { anchor: values.anchor, groups: values.groups, updatedAt: values.updatedAt },
      });
    return res.status(200).json({ settings: { anchor: values.anchor, groups: values.groups } });
  } catch (err) {
    if (isAuthDependencyError(err)) throw err;
    console.error("[/api/timetable]", err);
    await captureServerError(err, { route: "/api/timetable" });
    return res.status(500).json({ error: "Internal server error" });
  }
}

export default withErrorHandler(handler, { scope: "backend" });

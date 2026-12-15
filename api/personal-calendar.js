// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

// /api/personal-calendar — "Connect your TUMonline calendar"
// (docs/integrations/03-spec.md §I3.3, review changes 2026-10-19).
//   GET  ?tenant=                         status (+ the lazy refresh)
//   GET  ?tenant=&view=courses            courses the feed matched + unmatched titles
//   GET  ?tenant=&view=events&from=&to=   events overlapping [from, to], ≤ 180 days
//   POST { action: "connect", url }       validate, seal, store, fetch now
//   POST { action: "refresh" }            re-fetch when the last fetch is > 15 min old
//   POST { action: "disconnect" }         hard delete of the link and its events
// 404 unless featureFlags.personalCalendarImport AND
// rulesConfig.personalCalendar.hosts is non-empty, checked before any read.
//
// Privacy: the URL arrives only in a POST body and is never returned, logged
// or put in an error; no response carries the fingerprint, the ciphertext or
// an event uid hash. Every query is keyed by the session's (tenant, user).
// Adding to the plan is client-side through the planner's own add path
// (§I3.4) — this route never writes plan_courses.

import { handleCorsAndMethod, isAuthDependencyError } from "./_lib/auth.js";
import { enforceIpRateLimit, ipRateLimitOk } from "./_lib/ipRateLimit.js";
import { FeedError, personalCalendarEnabled } from "./_lib/personalCalendar/fetch.js";
import { summariseCourses } from "./_lib/personalCalendar/match.js";
import { connect, refresh, status, statusOut } from "./_lib/personalCalendar/service.js";
import * as store from "./_lib/personalCalendar/store.js";
import { captureServerError } from "./_lib/sentry.js";
import { resolveStudentContext } from "./_lib/studentContext.js";
import { loadPublishedTimetable } from "./_lib/timetableData.js";
import { withErrorHandler } from "./_lib/withErrorHandler.js";

export const config = { maxDuration: 30 };

// Two tiers, the api/plans.js shape: a loose pre-auth burst cap per IP (a
// campus NAT puts hundreds of students behind one address, and every timetable
// load reads the status and the events), then the real cap per signed-in user.
const IP_RATE_LIMIT = 600;
const USER_RATE_LIMIT = 60;
const RATE_WINDOW_MS = 10 * 60 * 1000;
const CONNECT_LIMIT = 10;
const MAX_VIEW_DAYS = 180;
const DAY_MS = 86_400_000;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

async function coursesView(res, { tenant, user, db }) {
  const [, rows] = await Promise.all([
    store.touchUsed(db, tenant.id, user.id),
    store.courseEventRows(db, tenant.id, user.id),
  ]);
  const codes = [...new Set(rows.map((r) => r.courseCode).filter(Boolean))];
  const [catalogue, timetable] = await Promise.all([
    store.tenantCourseFacts(db, tenant.id, codes),
    loadPublishedTimetable(db, tenant.id),
  ]);
  return res.status(200).json(summariseCourses(rows, catalogue, timetable.terms || []));
}

function parseRange(query) {
  const { from, to } = query || {};
  if (!ISO_DATE.test(from || "") || !ISO_DATE.test(to || "")) return null;
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a || b - a > MAX_VIEW_DAYS * DAY_MS) return null;
  // A day of margin each side: the client places events in the term's own zone.
  return { from: new Date(a - DAY_MS), to: new Date(b + 2 * DAY_MS) };
}

async function eventsView(req, res, { tenant, user, db }) {
  const range = parseRange(req.query);
  if (!range) return res.status(400).json({ error: "Invalid range" });
  // No touchUsed here: the client reads the status (which touches) on the same
  // load, then one events range per plan term — N writes to one row for nothing.
  const rows = await store.listEvents(db, tenant.id, user.id, range.from, range.to);
  const events = rows.map(({ id, startsAt, endsAt, allDay, title, location, status: st, kind, courseCode }) => ({
    id,
    startsAt,
    endsAt,
    allDay,
    title,
    location,
    status: st,
    kind,
    courseCode,
  }));
  return res.status(200).json({ events });
}

async function handleGet(req, res, ctx) {
  const view = req.query?.view;
  if (view === "courses") return coursesView(res, ctx);
  if (view === "events") return eventsView(req, res, ctx);
  if (view !== undefined) return res.status(400).json({ error: "Unknown view" });
  return res.status(200).json(await status(ctx.db, ctx));
}

async function connectAction(res, ctx, body) {
  if (!(await ipRateLimitOk("personal-cal-connect", CONNECT_LIMIT, "1 h", 3600000, ctx.user.id)))
    return res.status(429).json({ error: "Too many requests" });
  let result;
  try {
    result = await connect(ctx.db, { ...ctx, rawUrl: body.url });
  } catch (err) {
    if (err instanceof FeedError && err.code === "invalid_url") return res.status(400).json({ error: "invalid_url" });
    if (err instanceof FeedError && err.code === "host_refused") return res.status(422).json({ error: "host_refused" });
    throw err;
  }
  if (result.status === "error") return res.status(422).json({ error: result.error });
  // Another paste (a second tab, a double submit) replaced this link while it
  // was fetching: the newer one is what is stored, and this one has no result.
  if (result.status === "superseded") return res.status(409).json({ error: "superseded" });
  return res.status(200).json({ status: result.status, eventCount: result.eventCount, matched: result.matched });
}

async function handlePost(res, ctx, body) {
  if (body.action === "connect") return connectAction(res, ctx, body);
  if (body.action === "refresh") {
    const source = await refresh(ctx.db, ctx);
    return res.status(200).json(source ? statusOut(source) : { connected: false });
  }
  if (body.action === "disconnect") {
    await store.deleteSource(ctx.db, ctx.tenant.id, ctx.user.id);
    return res.status(200).json({ connected: false });
  }
  return res.status(400).json({ error: "Unknown action" });
}

// Never logs err.message: a driver error can quote bound values (the sealed
// URL among them), and a URL error can quote its input.
async function failed(res, err) {
  if (err instanceof FeedError && err.code === "key_missing")
    return res.status(503).json({ error: "personal_feed_key_missing" });
  const label = `${err?.name || "Error"}${typeof err?.code === "string" ? `:${err.code}` : ""}`;
  console.error("[/api/personal-calendar] failed:", label);
  await captureServerError(new Error(`personal-calendar failed (${label})`), { route: "/api/personal-calendar" });
  return res.status(500).json({ error: "Internal server error" });
}

async function handler(req, res) {
  if (handleCorsAndMethod(req, res, ["GET", "POST", "OPTIONS"])) return;
  if (await enforceIpRateLimit(req, res, "personal-cal", IP_RATE_LIMIT, "10 m", RATE_WINDOW_MS)) return;
  res.setHeader("Cache-Control", "no-store");
  try {
    const ctx = await resolveStudentContext(req, res);
    if (!ctx) return;
    if (!personalCalendarEnabled(ctx.tenant)) return res.status(404).json({ error: "Not found" });
    if (!(await ipRateLimitOk("personal-cal-user", USER_RATE_LIMIT, "10 m", RATE_WINDOW_MS, `u:${ctx.user.id}`)))
      return res.status(429).json({ error: "Too many requests" });
    if (req.method === "GET") return await handleGet(req, res, ctx);
    const body = req.body && typeof req.body === "object" ? req.body : {};
    return await handlePost(res, ctx, body);
  } catch (err) {
    if (isAuthDependencyError(err)) throw err;
    return failed(res, err);
  }
}

export default withErrorHandler(handler, { scope: "backend", route: "/api/personal-calendar" });

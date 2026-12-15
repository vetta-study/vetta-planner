// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.
//
// Shared error-capture wrapper for the simple top-level api/*.js handlers,
// and (via reportIncident() directly) the two [action].js routers' own
// top-level catch blocks. Turns every uncaught server error into:
//   1. a Sentry capture (api/_lib/sentry.js)
//   2. a deduped incidents row (fingerprint -> upsert, api/_lib/fingerprint.js)
//   3. an events-table record (api/_lib/logServerEvent.js) so the monitor-scan
//      cron can aggregate incident_error events alongside the other quality
//      signals it already watches
//   4. on the FIRST time this fingerprint opens (not a repeat occurrence), a
//      notify() call (api/_lib/notify.js) — fire-and-forget, never throws.
//
// This is a belt-and-braces safety net, not the primary detection path: most
// handlers already catch+respond internally (see api/courses.js etc), so this
// wrapper mainly protects code paths OUTSIDE those inner try/catches
// (auth/rate-limit gates that run before the handler's own try) which today
// would otherwise crash with Vercel's generic error page instead of the
// codebase's normal `{error:"..."}` JSON shape.

import { eq, sql } from "drizzle-orm";
import { getDb, schema } from "../../db/client.js";
import { fingerprint } from "./fingerprint.js";
import { logServerEvent } from "./logServerEvent.js";
import { notify } from "./notify.js";
import { stripQueryParams } from "./redactQueryParams.js";
import { captureServerError } from "./sentry.js";

const GENERIC_ERROR_BODY = { error: "Internal server error" };

// Route without the query string — keeps the fingerprint stable across
// requests that only differ by query params (tenant slug, ids, etc).
function routeFromReq(req) {
  const raw = req?.url || "unknown";
  const qIdx = raw.indexOf("?");
  return qIdx >= 0 ? raw.slice(0, qIdx) : raw;
}

/**
 * Open (or bump) a deduped incident from an already-described failure —
 * no Error object or request required, so non-error signal sources (e.g.
 * monitor-scan's client_crash aggregation) can call it directly. Never
 * throws — a failure in reporting must never mask the original problem.
 *
 * @param {{scope: "ai"|"backend"|"frontend"|"deploy", route: string,
 *          message: string, statusCode?: number, severity?: string}} params
 * @returns {Promise<{incidentId: string|null, isFirstInsert: boolean, fingerprint: string}>}
 */
export async function openIncident({ scope, route, message: rawMessage, statusCode = 500, severity }) {
  // Everything below — the incidents row, PostHog, the alert email — gets the
  // redacted text. See redactQueryParams.js.
  const message = stripQueryParams(rawMessage);
  const fp = fingerprint({ scope, route, message, statusCode });
  const now = new Date();

  // Upsert against the partial-unique index on (fingerprint) WHERE status NOT
  // IN ('resolved','escalated') — see db/schema.js / db/migrations/0013. A
  // fresh row starts count=1; RETURNING lets us tell a brand-new incident
  // (count === 1) apart from a repeat occurrence (count bumped on conflict)
  // without a separate SELECT.
  let isFirstInsert = false;
  let incidentId = null;
  try {
    const db = getDb();
    const [row] = await db
      .insert(schema.incidents)
      .values({
        fingerprint: fp,
        scope,
        ...(severity ? { severity } : {}),
        errorSignature: message.slice(0, 2000),
        deploySha: process.env.VERCEL_GIT_COMMIT_SHA || null,
        firstSeen: now,
        lastSeen: now,
        count: 1,
        samples: [{ at: now.toISOString(), route, message: message.slice(0, 500) }],
      })
      .onConflictDoUpdate({
        target: schema.incidents.fingerprint,
        targetWhere: sql`status NOT IN ('resolved', 'escalated')`,
        set: {
          count: sql`${schema.incidents.count} + 1`,
          lastSeen: now,
        },
      })
      .returning({ id: schema.incidents.id, count: schema.incidents.count });
    isFirstInsert = row?.count === 1;
    incidentId = row?.id ?? null;
  } catch (dbErr) {
    console.warn("[reportIncident] incident upsert failed (non-fatal):", dbErr.message);
  }

  logServerEvent({
    type: "incident_error",
    payload: { scope, route, fingerprint: fp, message: message.slice(0, 500), statusCode },
  });

  // notify() never throws (see notify.js) — no try/catch needed here.
  if (isFirstInsert) {
    await notify({
      kind: "opened",
      incident: { id: incidentId, scope, fingerprint: fp },
      detail: `${route}: ${message}`,
    });
  }

  // Best-effort nudge: rather than only waiting for the next monitor-scan
  // cron tick to notice this incident, try diagnosing it right away. Must
  // never block or fail the caller's response — deliberately not awaited,
  // and its own errors are swallowed. Only worth attempting on a brand-new
  // incident; a repeat occurrence of an already-open incident gains nothing
  // (the next tick — or an earlier nudge already in flight — covers it).
  if (isFirstInsert && incidentId) {
    void triggerImmediateDiagnose(incidentId).catch(() => {});
  }

  return { incidentId, isFirstInsert, fingerprint: fp };
}

// Loads the freshly-opened incident and hands it to the same diagnose
// pipeline monitor-scan uses (dynamic import avoids a circular top-level
// import, since api/admin/[action].js imports openIncident from this
// file). runDiagnosePipeline's own claimIncidentForDiagnose CAS makes this
// safe to race against a concurrent scan tick — whichever caller wins the
// open->diagnosing transition proceeds, the other silently no-ops.
async function triggerImmediateDiagnose(incidentId) {
  const db = getDb();
  const [incident] = await db.select().from(schema.incidents).where(eq(schema.incidents.id, incidentId));
  if (!incident || incident.status !== "open") return;
  const { runDiagnosePipeline } = await import("./admin/monitor.js");
  await runDiagnosePipeline(incident, { db });
}

/**
 * Report a caught server error as a deduped incident. Safe to call directly
 * from a handler's own catch block (see api/admin/[action].js,
 * api/submissions/[action].js) as well as from withErrorHandler() below.
 * Never throws — a failure in reporting must never mask the original error
 * or break the caller's own error response.
 *
 * @param {Error}  err
 * @param {object} req
 * @param {"ai"|"backend"|"frontend"|"deploy"} scope
 * @param {string} [routeLabel]  a fixed route used INSTEAD of the request
 *   path — for routes whose path carries a secret (the calendar feed token,
 *   docs/plans/2026-10-04-timetable-next-spec.md §6.2 step 12).
 */
export async function reportIncident(err, req, scope, routeLabel) {
  const route = routeLabel || routeFromReq(req);
  const message = err?.message || String(err);

  // An auth-dependency outage is an infra fault regardless of which route
  // surfaced it — without this, chat/agent (wrapped with scope:"ai") would
  // tag a Clerk outage as an AI incident, exposing it to the soft AI-distress
  // severity bumps in monitor-scan. Name check (not instanceof) to avoid
  // importing auth.js here.
  // Both auth-dependency error classes, kept in sync with isAuthDependencyError
  // in auth.js: OwnerAuthUnavailableError reaches here from the Clerk re-link
  // path (getOrCreateUser), which chat/agent/professions-lookup run under
  // scope:"ai". Misfiling a Clerk outage as an AI incident is what this rescue
  // exists to prevent.
  const AUTH_DEPENDENCY_ERROR_NAMES = new Set(["AuthServiceUnavailableError", "OwnerAuthUnavailableError"]);
  const effectiveScope = AUTH_DEPENDENCY_ERROR_NAMES.has(err?.name) ? "backend" : scope;

  await captureServerError(err, { route });

  await openIncident({ scope: effectiveScope, route, message, statusCode: err?.statusCode || 500 });
}

/**
 * Wrap a Vercel Function handler so any error it throws (i.e. one that
 * escapes the handler's own try/catch, or occurs before the handler's own
 * try block even starts) is captured as an incident before the client gets
 * the same generic 500 it always got. Does not change the response contract
 * for errors the handler already catches and responds to itself.
 *
 * @param {(req: object, res: object, ...rest: any[]) => Promise<any>} handler
 * @param {{scope: "ai"|"backend"|"frontend"|"deploy", route?: string}} opts
 *   `route` replaces the request path in every report (see reportIncident).
 */
export function withErrorHandler(handler, { scope, route }) {
  return async function wrapped(req, res, ...rest) {
    try {
      return await handler(req, res, ...rest);
    } catch (err) {
      console.error(`[withErrorHandler:${scope}]`, err);
      await reportIncident(err, req, scope, route).catch(() => {});
      if (!res.headersSent) {
        return res.status(500).json(GENERIC_ERROR_BODY);
      }
    }
  };
}

// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.
//
// /api/admin/[action] — Consolidated admin router (admin only)
//
// Single Vercel Function that dispatches by `action` path parameter:
//   GET  /api/admin/overview      → Overview page: cohort headline, tiles, needs-attention
//   GET  /api/admin/students      → Students roster: every student account + plan verdicts (admin only)
//   GET  /api/admin/institution   → curriculum + capacity analytics (institutional)
//   GET  /api/admin/report        → PDF-report blocks: review turnaround, activity by type, cohort codes
//   GET  /api/admin/plans         → list plans
//   GET  /api/admin/users         → list users with plan counts
//   PATCH /api/admin/users        → change user role, OR correct a student's
//                                   autumn/spring intake — which also re-places
//                                   every variant of their saved plans
//   GET  /api/admin/courses       → list courses
//   DELETE /api/admin/courses     → delete a course
//   POST /api/admin/courses-import → bulk import courses
//   GET  /api/admin/activity      → tenant event log
//   GET  /api/admin/rate-limits   → AI rate-limit status
//   GET  /api/admin/export        → export tenant data (?type=courses|plans)
//   POST /api/admin/coordinator-token → rotate the coordinator dashboard token
//   GET/POST /api/admin/timetable-* → term + session editor (spec 2026-09-27-timetable-design.md §6)
//   GET  /api/admin/timetable-catalogue → one term's whole-catalogue timetable, JSON or importer CSV
//                                   (timetable spec 2026-10-04 §6.6; 404 unless featureFlags.timetableCatalogue)
//   GET  /api/admin/studyguide-status → studyguide status line, own tenant only (docs/studyguide/06-spec.md §11.1)
//   GET/POST /api/admin/integrations-* → connections to university systems: list, runs, run,
//                                   start, tick, abort, accept, status (docs/integrations/03-spec.md §I1.5;
//                                   404 unless featureFlags.integrations)
//   GET  /api/admin/integrations-cron → MACHINE (CRON_SECRET): the integrations cron tick, every 10 min
//   GET  /api/admin/integrations-api-keys, POST …-api-key-create / …-api-key-revoke → the tenant's
//                                   public API keys (docs/integrations/03-spec.md §I4.6; create 404s
//                                   unless featureFlags.integrations AND featureFlags.publicApi; list and
//                                   revoke need only the admin, so a leaked key is always revocable)
//
// Consolidating into one function keeps us under the Vercel Hobby 12-function limit.
//
// The per-action handler bodies live in cohesive modules under api/_lib/admin/
// (grouped by domain: reports, coordinator, submissions, ai, timetable,
// monitor). This file is the thin dispatcher: shared auth/guard, the
// action→handler routing map, and the top-level error capture.

import { and, eq } from "drizzle-orm";
import { getDb, schema } from "../../db/client.js";
import { MEMBERSHIP_COLUMNS } from "../../db/columns.js";
import { handleAssistant, handleCoachPlan, handleDigest } from "../_lib/admin/ai.js";
import { handleApiKeyCreate, handleApiKeyRevoke, handleApiKeys } from "../_lib/admin/apiKeys.js";
import { handleCohortView, handleCoordinatorToken } from "../_lib/admin/coordinator.js";
import {
  handleIntegrationsAbort,
  handleIntegrationsAccept,
  handleIntegrationsCron,
  handleIntegrationsList,
  handleIntegrationsRun,
  handleIntegrationsRuns,
  handleIntegrationsStart,
  handleIntegrationsStatus,
  handleIntegrationsTick,
} from "../_lib/admin/integrations.js";
import { handleMonitorIncidents, handleMonitorScan, handleMonitorWatch } from "../_lib/admin/monitor.js";
import { handleOverview } from "../_lib/admin/overview.js";
import { handlePacingRisk, handleRecoveryPlan } from "../_lib/admin/recovery.js";
import { handleReport } from "../_lib/admin/report.js";
import {
  handleActivity,
  handleCourses,
  handleCoursesImport,
  handleDashboard,
  handleExport,
  handleInstitution,
  handlePlans,
  handleRateLimits,
  handleUsers,
} from "../_lib/admin/reports.js";
import { handleStudents } from "../_lib/admin/students.js";
import { handleAdminReply, handleReview, handleSubmission, handleSubmissions } from "../_lib/admin/submissions.js";
import { handleTimetableCatalogue } from "../_lib/admin/timetableCatalogue.js";
import {
  handleTimetableCourse,
  handleTimetableCourseSave,
  handleTimetableTermDelete,
  handleTimetableTermSave,
  handleTimetableTermStatus,
  handleTimetableTerms,
} from "../_lib/admin/timetableEditor.js";
import { getOrCreateUser, handleCorsAndMethod, requireAdvisorOrAdmin } from "../_lib/auth.js";
import { verifyCronSecret } from "../_lib/cronAuth.js";
import {
  getVerifiedClerkEmail,
  isPlatformOwner,
  OwnerAuthUnavailableError,
  parseOwnerEmails,
} from "../_lib/ownerAuth.js";
import { formatStatusLine, getStudyguideStatus } from "../_lib/studyguide/status.js";
import { resolveTenant } from "../_lib/tenant.js";
import { reportIncident } from "../_lib/withErrorHandler.js";

// The integrations cron slices runs for up to 240 s (docs/integrations/03-spec.md
// §I1.4); every other action here finishes far below this ceiling.
export const config = { maxDuration: 300 };

const OWNER_EMAILS = parseOwnerEmails(process.env.PLATFORM_OWNER_EMAILS);

// Actions accessible to advisors (and admins). Everything else requires admin.
const ADVISOR_ACTIONS = new Set([
  "submissions",
  "submission",
  "review",
  "coach-plan",
  "admin-reply",
  "pacing-risk",
  "recovery-plan",
]);

// Actions invoked by the external monitor cron (see task 4's handleMonitorScan
// / handleMonitorWatch), not a signed-in admin — gated by a CRON_SECRET bearer
// instead of the Clerk session below. Never add an admin-facing action here:
// `monitor-incidents` (admin read view) stays behind requireAdmin.
// `integrations-cron` (the integrations tick) follows the monitor-scan precedent.
const MACHINE_ACTIONS = new Set(["monitor-scan", "monitor-watch", "integrations-cron"]);

// Platform-wide views that live under /admin/<slug> but are not about <slug>.
// monitor-incidents returns every tenant's incidents, so a tenant admin must
// not see it — TUM's coordinator reading TU Delft's error traces is a
// cross-tenant leak (security register OPEN-21). Passing requireAdmin is
// necessary but not sufficient: the caller must also be a platform owner.
const OWNER_ONLY_ACTIONS = new Set(["monitor-incidents"]);

// A Clerk outage here resolves to "not owner" (then 403), never a 5xx — the
// owner check must never degrade ordinary tenant-admin access.
async function isOwnerUser(user) {
  if (OWNER_EMAILS.length === 0) return false;
  try {
    return isPlatformOwner(await getVerifiedClerkEmail(user.clerkId), OWNER_EMAILS);
  } catch (err) {
    if (!(err instanceof OwnerAuthUnavailableError)) throw err;
    console.warn("[admin] owner check unavailable, treating as non-owner:", err.message);
    return false;
  }
}

async function requireAdmin(req, res) {
  const user = await getOrCreateUser(req);
  if (!user) {
    res.status(401).json({ error: "Sign-in required" });
    return null;
  }
  const tenant = await resolveTenant(req);
  if (!tenant) {
    res.status(400).json({ error: "Missing or unknown tenant" });
    return null;
  }
  const db = getDb();

  // Membership check runs FIRST (cheap, already-required DB query) — real
  // tenant admins, the overwhelming majority of requireAdmin callers, get
  // granted here and never pay the owner-bypass Clerk round-trip below.
  const [membership] = await db
    .select(MEMBERSHIP_COLUMNS)
    .from(schema.memberships)
    .where(and(eq(schema.memberships.userId, user.id), eq(schema.memberships.tenantId, tenant.id)))
    .limit(1);
  if (membership?.role === "admin") {
    // slug is derived from the resolved tenant — handleActivity/handleExport
    // use it for response labels and export filenames.
    return { user, tenant, slug: tenant.slug, db };
  }

  // Platform-owner bypass (docs/archive/owner-command-center-plan.md D2): the owner
  // hub's tenant-table/incident rows deep-link into /admin/<slug>, which
  // this handler gates — the owner allowlist grants cross-tenant READ access
  // to the hub itself but does not, on its own, grant per-tenant admin, so
  // without this bypass every such link would 403. Deliberate tradeoff
  // (documented in docs/codebase.md): the owner email now also has full
  // per-tenant admin capability, including mutations, everywhere. Only
  // reached when membership didn't already grant access — a plain
  // signed-in student/advisor hitting this route pays the Clerk round-trip
  // exactly once before 403ing, not on every request. A Clerk-fetch failure
  // here falls through to a 403 rather than 503ing every admin request —
  // the owner bypass must never degrade ordinary tenant-admin access.
  if (await isOwnerUser(user)) {
    // isOwner lets OWNER_ONLY_ACTIONS skip a second Clerk round-trip.
    return { user, tenant, slug: tenant.slug, db, isOwner: true };
  }

  res.status(403).json({ error: "Admin access required" });
  return null;
}

// Lightweight "may I enter /admin/<slug>, and as what?" probe for the route
// guard. Reaching here means requireAdmin already passed (admin membership or
// platform owner), so this is a pure read of the caller's own role: no DB
// queries beyond requireAdmin's, no PII, nothing about other users/tenants.
async function handleWhoami(_req, res, ctx) {
  const isOwner = ctx.isOwner === true || (await isOwnerUser(ctx.user));
  return res.status(200).json({ role: isOwner ? "owner" : "admin", isOwner, tenant: ctx.slug });
}

// Studyguide status line (S-22). ctx.tenant is the tenant requireAdmin just
// verified the caller administers; no parameter can point this elsewhere.
async function handleStudyguideStatus(req, res, ctx) {
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });
  const status = await getStudyguideStatus(ctx.db, ctx.tenant);
  return res.status(200).json({ status, line: formatStatusLine(status) });
}

// ---------- router ----------
const HANDLERS = {
  whoami: handleWhoami,
  dashboard: handleDashboard,
  overview: handleOverview,
  students: handleStudents,
  institution: handleInstitution,
  report: handleReport,
  plans: handlePlans,
  users: handleUsers,
  courses: handleCourses,
  "courses-import": handleCoursesImport,
  "timetable-terms": handleTimetableTerms,
  "timetable-term-save": handleTimetableTermSave,
  "timetable-term-status": handleTimetableTermStatus,
  "timetable-term-delete": handleTimetableTermDelete,
  "timetable-course": handleTimetableCourse,
  "timetable-course-save": handleTimetableCourseSave,
  "timetable-catalogue": handleTimetableCatalogue,
  "studyguide-status": handleStudyguideStatus,
  activity: handleActivity,
  "rate-limits": handleRateLimits,
  export: handleExport,
  "cohort-view": handleCohortView,
  "coordinator-token": handleCoordinatorToken,
  assistant: handleAssistant,
  digest: handleDigest,
  "coach-plan": handleCoachPlan,
  submissions: handleSubmissions,
  submission: handleSubmission,
  review: handleReview,
  "admin-reply": handleAdminReply,
  "pacing-risk": handlePacingRisk,
  "recovery-plan": handleRecoveryPlan,
  "monitor-scan": handleMonitorScan,
  "monitor-watch": handleMonitorWatch,
  "monitor-incidents": handleMonitorIncidents,
  "integrations-list": handleIntegrationsList,
  "integrations-runs": handleIntegrationsRuns,
  "integrations-run": handleIntegrationsRun,
  "integrations-start": handleIntegrationsStart,
  "integrations-tick": handleIntegrationsTick,
  "integrations-abort": handleIntegrationsAbort,
  "integrations-accept": handleIntegrationsAccept,
  "integrations-status": handleIntegrationsStatus,
  "integrations-cron": handleIntegrationsCron,
  "integrations-api-keys": handleApiKeys,
  "integrations-api-key-create": handleApiKeyCreate,
  "integrations-api-key-revoke": handleApiKeyRevoke,
};

export default async function handler(req, res) {
  if (handleCorsAndMethod(req, res, ["GET", "POST", "PATCH", "DELETE", "OPTIONS"])) return;

  try {
    const action = req.query?.action;
    const fn = HANDLERS[action];
    if (!fn) return res.status(404).json({ error: `Unknown admin action: ${action}` });

    // Machine actions (external monitor cron) bypass the Clerk session gate
    // entirely — authorized by a constant-time CRON_SECRET bearer check
    // instead. Never reaches requireAdmin/requireAdvisorOrAdmin below.
    if (MACHINE_ACTIONS.has(action)) {
      if (!verifyCronSecret(req)) {
        return res.status(401).json({ error: "Unauthorized" });
      }
      // Synthetic tenant-less context — mirrors the shape requireAdmin()
      // returns ({user, tenant, slug, db}) minus the Clerk-derived fields,
      // which monitor-scan/monitor-watch don't have (no signed-in user).
      const ctx = { user: null, tenant: null, slug: null, db: getDb() };
      return await fn(req, res, ctx);
    }

    const isAdvisorRoute = ADVISOR_ACTIONS.has(action);
    const ctx = isAdvisorRoute
      ? await requireAdvisorOrAdmin(req, res, { isOwner: isOwnerUser })
      : await requireAdmin(req, res);
    if (!ctx) return; // auth helper already responded

    if (OWNER_ONLY_ACTIONS.has(action) && !(ctx.isOwner || (await isOwnerUser(ctx.user)))) {
      return res.status(403).json({ error: "Platform health is visible to the platform operator only" });
    }

    return await fn(req, res, ctx);
  } catch (err) {
    console.error("[/api/admin/[action]]", err);
    await reportIncident(err, req, "backend");
    return res.status(500).json({ error: "Internal server error" });
  }
}

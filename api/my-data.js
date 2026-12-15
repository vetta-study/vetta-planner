// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

// GET /api/my-data
// GDPR Art. 15 (access) + Art. 20 (portability): returns every row Vetta
// holds about the signed-in user as one downloadable JSON file. The mirror
// image of api/delete-account.js — the same tables that erasure removes are
// the ones listed here.
//
// Every query is filtered on the resolved local user id: directly on the
// table's own user_id, or through plans.user_id for the tables that hang off
// a plan (plan_courses, shares, timetable_plan_settings). Every select names
// its columns, so a column added to db/schema.js later is not exported until
// someone decides it should be, and secrets stay out by construction:
// pseudonymous_credentials.key_hash, shares.token and sso_identities.subject_hash
// are never selected, and neither are a personal calendar's url_ciphertext /
// url_fingerprint (the TUMonline link is a bearer secret) or its events'
// uid_hash / source_id.

import { asc, eq } from "drizzle-orm";
import { getDb, schema } from "../db/client.js";
import { CONTACT_EMAIL } from "../src/lib/contact.js";
import { handleCorsAndMethod, resolveUserByClerkId, verifyClerkSession } from "./_lib/auth.js";
import { enforceIpRateLimit } from "./_lib/ipRateLimit.js";
import { isUndefinedTable } from "./_lib/pgErrors.js";
import { withErrorHandler } from "./_lib/withErrorHandler.js";

const MY_DATA_RATE_LIMIT = 10;
const MY_DATA_RATE_WINDOW_MS = 10 * 60 * 1000;

const EXPORT_FORMAT = "vetta-my-data/1";

const HELD_ELSEWHERE = [
  "Clerk (our sign-in provider) holds your account email address and name, and your sign-in sessions, including the IP address and browser used for each.",
  "Sentry holds error reports from the app, which can include the page you were on and your browser details when an error happened.",
  "PostHog holds usage analytics: which pages and features you used, and when.",
  `None of that is in this file. To get a copy of it, or to have it deleted, write to ${CONTACT_EMAIL}.`,
];

const HOW_TO_DELETE =
  'To delete your account and all of the data in this file, open the account menu in the planner and choose "Delete account".';

function emptyExport(now) {
  return {
    exportedAt: now.toISOString(),
    format: EXPORT_FORMAT,
    user: null,
    memberships: [],
    plans: [],
    shares: [],
    timetablePlanSettings: [],
    calendarFeeds: [],
    submissions: [],
    messages: [],
    studentRecords: [],
    aiSuggestions: [],
    aiDismissedCourses: [],
    events: [],
    pseudonymousCredentials: [],
    ltiIdentities: [],
    ssoIdentities: [],
    personalCalendarSources: [],
    personalCalendarEvents: [],
    heldElsewhere: HELD_ELSEWHERE,
    howToDelete: HOW_TO_DELETE,
  };
}

// University logins (register CTL-39): which login, how and when it was
// linked. subject_hash is an HMAC of the university identifier — never selected.
// The table arrives with migration 0051; until it has run, the export simply
// has none (defence in depth — the migration still runs before this ships).
// Any other failure still fails the whole export rather than shortening it.
async function readSsoIdentities(db, userId) {
  const s = schema;
  try {
    return await db
      .select({
        tenantSlug: s.tenants.slug,
        providerSlug: s.ssoProviders.slug,
        linkedVia: s.ssoIdentities.linkedVia,
        affiliations: s.ssoIdentities.affiliations,
        createdAt: s.ssoIdentities.createdAt,
        lastLoginAt: s.ssoIdentities.lastLoginAt,
      })
      .from(s.ssoIdentities)
      .innerJoin(s.tenants, eq(s.ssoIdentities.tenantId, s.tenants.id))
      .innerJoin(s.ssoProviders, eq(s.ssoIdentities.providerId, s.ssoProviders.id))
      .where(eq(s.ssoIdentities.userId, userId))
      .orderBy(asc(s.ssoIdentities.createdAt));
  } catch (err) {
    if (isUndefinedTable(err)) return [];
    throw err;
  }
}

// LTI links (integrations spec §I5.9): which platform, when. subject_hash is
// an HMAC of the platform's user id — never selected. The table arrives with
// migration 0072; until it has run the export has none, exactly as
// readSsoIdentities. Any other failure still fails the whole export.
async function readLtiIdentities(db, userId) {
  const s = schema;
  try {
    return await db
      .select({
        platform: s.ltiPlatforms.slug,
        tenantSlug: s.tenants.slug,
        linkedVia: s.ltiIdentities.linkedVia,
        createdAt: s.ltiIdentities.createdAt,
        lastLaunchAt: s.ltiIdentities.lastLaunchAt,
      })
      .from(s.ltiIdentities)
      .innerJoin(s.ltiPlatforms, eq(s.ltiIdentities.platformId, s.ltiPlatforms.id))
      .innerJoin(s.tenants, eq(s.ltiIdentities.tenantId, s.tenants.id))
      .where(eq(s.ltiIdentities.userId, userId));
  } catch (err) {
    if (isUndefinedTable(err)) return [];
    throw err;
  }
}

// The personal-calendar tables are created by migration 0070. The export is a
// legal duty (GDPR Art. 15/20), so code that ships before the migration must
// not 500 it: a missing table has no rows to export. Any other failure still
// fails the request. Not gated on the tenant flag: a student's rows stay
// exportable after a tenant switches the feature off.
async function orEmptyBeforeMigration(query) {
  try {
    return await query;
  } catch (err) {
    if (isUndefinedTable(err)) return [];
    throw err;
  }
}

// All reads for one user, in parallel. Small tables, indexed on user_id.
async function readUserRows(db, userId) {
  const s = schema;
  const ownPlan = eq(s.plans.userId, userId);
  const [
    memberships,
    plans,
    planCourses,
    shares,
    timetablePlanSettings,
    calendarFeeds,
    submissions,
    messages,
    studentRecords,
    aiSuggestions,
    aiDismissedCourses,
    events,
    pseudonymousCredentials,
    ltiIdentities,
    ssoIdentities,
    personalCalendarSources,
    personalCalendarEvents,
  ] = await Promise.all([
    db
      .select({
        tenantSlug: s.tenants.slug,
        role: s.memberships.role,
        trackCode: s.memberships.trackCode,
        intake: s.memberships.intake,
        intakeSetAt: s.memberships.intakeSetAt,
        createdAt: s.memberships.createdAt,
      })
      .from(s.memberships)
      .innerJoin(s.tenants, eq(s.memberships.tenantId, s.tenants.id))
      .where(eq(s.memberships.userId, userId)),
    db
      .select({
        id: s.plans.id,
        tenantSlug: s.tenants.slug,
        name: s.plans.name,
        trackCode: s.plans.trackCode,
        profileCode: s.plans.profileCode,
        ambitionCode: s.plans.ambitionCode,
        ambitionDetail: s.plans.ambitionDetail,
        activeVariant: s.plans.activeVariant,
        interests: s.plans.interests,
        ambitions: s.plans.ambitions,
        skills: s.plans.skills,
        state: s.plans.state,
        createdAt: s.plans.createdAt,
        updatedAt: s.plans.updatedAt,
      })
      .from(s.plans)
      .innerJoin(s.tenants, eq(s.plans.tenantId, s.tenants.id))
      .where(ownPlan)
      .orderBy(asc(s.plans.createdAt)),
    db
      .select({
        planId: s.planCourses.planId,
        courseCode: s.planCourses.courseCode,
        variant: s.planCourses.variant,
        assignedQ: s.planCourses.assignedQ,
        displayType: s.planCourses.displayType,
        note: s.planCourses.note,
        customName: s.planCourses.customName,
        customEc: s.planCourses.customEc,
        customLink: s.planCourses.customLink,
        customSpan: s.planCourses.customSpan,
      })
      .from(s.planCourses)
      .innerJoin(s.plans, eq(s.planCourses.planId, s.plans.id))
      .where(ownPlan)
      .orderBy(asc(s.planCourses.id)),
    // shares.token is a bearer link to the plan — left out so a leaked export
    // file cannot be used to open the plan.
    db
      .select({
        id: s.shares.id,
        planId: s.shares.planId,
        advisorEmail: s.shares.advisorEmail,
        comments: s.shares.comments,
        expiresAt: s.shares.expiresAt,
        createdAt: s.shares.createdAt,
      })
      .from(s.shares)
      .innerJoin(s.plans, eq(s.shares.planId, s.plans.id))
      .where(ownPlan),
    db
      .select({
        planId: s.timetablePlanSettings.planId,
        anchor: s.timetablePlanSettings.anchor,
        groups: s.timetablePlanSettings.groups,
        updatedAt: s.timetablePlanSettings.updatedAt,
      })
      .from(s.timetablePlanSettings)
      .innerJoin(s.plans, eq(s.timetablePlanSettings.planId, s.plans.id))
      .where(ownPlan),
    // Calendar subscription links (timetable-next spec §9): metadata only.
    // token_hash is left out — the token itself is never stored.
    db
      .select({
        planId: s.calendarFeeds.planId,
        createdAt: s.calendarFeeds.createdAt,
        revokedAt: s.calendarFeeds.revokedAt,
        lastFetchedAt: s.calendarFeeds.lastFetchedAt,
      })
      .from(s.calendarFeeds)
      .innerJoin(s.plans, eq(s.calendarFeeds.planId, s.plans.id))
      .where(ownPlan),
    // reviewer_id is another user's internal id; the decision itself
    // (status, note, comments with author names) is kept.
    db
      .select({
        id: s.submissions.id,
        planId: s.submissions.planId,
        tenantSlug: s.tenants.slug,
        trackCode: s.submissions.trackCode,
        snapshotCourses: s.submissions.snapshotCourses,
        status: s.submissions.status,
        decisionNote: s.submissions.decisionNote,
        comments: s.submissions.comments,
        submittedAt: s.submissions.submittedAt,
        decidedAt: s.submissions.decidedAt,
      })
      .from(s.submissions)
      .innerJoin(s.tenants, eq(s.submissions.tenantId, s.tenants.id))
      .where(eq(s.submissions.userId, userId))
      .orderBy(asc(s.submissions.submittedAt)),
    db
      .select({
        id: s.messages.id,
        tenantSlug: s.tenants.slug,
        submissionId: s.messages.submissionId,
        type: s.messages.type,
        title: s.messages.title,
        body: s.messages.body,
        payload: s.messages.payload,
        readAt: s.messages.readAt,
        createdAt: s.messages.createdAt,
      })
      .from(s.messages)
      .innerJoin(s.tenants, eq(s.messages.tenantId, s.tenants.id))
      .where(eq(s.messages.userId, userId))
      .orderBy(asc(s.messages.createdAt)),
    db
      .select({
        tenantSlug: s.tenants.slug,
        courseCode: s.studentRecords.courseCode,
        ec: s.studentRecords.ec,
        grade: s.studentRecords.grade,
        status: s.studentRecords.status,
        source: s.studentRecords.source,
        importedAt: s.studentRecords.importedAt,
      })
      .from(s.studentRecords)
      .innerJoin(s.tenants, eq(s.studentRecords.tenantId, s.tenants.id))
      .where(eq(s.studentRecords.userId, userId)),
    // tenant_id is nullable here, so the tenant join is a left join.
    db
      .select({
        id: s.aiSuggestions.id,
        tenantSlug: s.tenants.slug,
        trackCode: s.aiSuggestions.trackCode,
        profileCode: s.aiSuggestions.profileCode,
        keywords: s.aiSuggestions.keywords,
        suggestedCodes: s.aiSuggestions.suggestedCodes,
        createdAt: s.aiSuggestions.createdAt,
      })
      .from(s.aiSuggestions)
      .leftJoin(s.tenants, eq(s.aiSuggestions.tenantId, s.tenants.id))
      .where(eq(s.aiSuggestions.userId, userId))
      .orderBy(asc(s.aiSuggestions.createdAt)),
    db
      .select({
        tenantSlug: s.tenants.slug,
        courseCode: s.aiDismissedCourses.courseCode,
        dismissedAt: s.aiDismissedCourses.dismissedAt,
      })
      .from(s.aiDismissedCourses)
      .innerJoin(s.tenants, eq(s.aiDismissedCourses.tenantId, s.tenants.id))
      .where(eq(s.aiDismissedCourses.userId, userId)),
    db
      .select({
        id: s.events.id,
        tenantSlug: s.tenants.slug,
        anonId: s.events.anonId,
        sessionId: s.events.sessionId,
        type: s.events.type,
        payload: s.events.payload,
        createdAt: s.events.createdAt,
        firstSessionAt: s.events.firstSessionAt,
      })
      .from(s.events)
      .leftJoin(s.tenants, eq(s.events.tenantId, s.tenants.id))
      .where(eq(s.events.userId, userId))
      .orderBy(asc(s.events.createdAt)),
    // key_hash is the only credential an ID account has — never selected.
    db
      .select({
        tenantSlug: s.tenants.slug,
        cohortLabel: s.pseudonymousCohortCodes.label,
        createdAt: s.pseudonymousCredentials.createdAt,
        lastUsedAt: s.pseudonymousCredentials.lastUsedAt,
      })
      .from(s.pseudonymousCredentials)
      .innerJoin(s.tenants, eq(s.pseudonymousCredentials.tenantId, s.tenants.id))
      .leftJoin(s.pseudonymousCohortCodes, eq(s.pseudonymousCredentials.cohortCodeId, s.pseudonymousCohortCodes.id))
      .where(eq(s.pseudonymousCredentials.userId, userId)),
    readLtiIdentities(db, userId),
    readSsoIdentities(db, userId),
    // Connected TUMonline calendar (integrations spec §I3.6): metadata only.
    // The link itself is a bearer secret — same reasoning as shares.token.
    orEmptyBeforeMigration(
      db
        .select({
          tenantSlug: s.tenants.slug,
          host: s.personalCalendarSources.host,
          status: s.personalCalendarSources.status,
          lastError: s.personalCalendarSources.lastError,
          eventCount: s.personalCalendarSources.eventCount,
          lastFetchedAt: s.personalCalendarSources.lastFetchedAt,
          lastSuccessAt: s.personalCalendarSources.lastSuccessAt,
          // Drives the 180-day deletion: the student can see when the clock started.
          lastUsedAt: s.personalCalendarSources.lastUsedAt,
          createdAt: s.personalCalendarSources.createdAt,
        })
        .from(s.personalCalendarSources)
        .innerJoin(s.tenants, eq(s.personalCalendarSources.tenantId, s.tenants.id))
        .where(eq(s.personalCalendarSources.userId, userId))
    ),
    orEmptyBeforeMigration(
      db
        .select({
          id: s.personalCalendarEvents.id,
          tenantSlug: s.tenants.slug,
          startsAt: s.personalCalendarEvents.startsAt,
          endsAt: s.personalCalendarEvents.endsAt,
          allDay: s.personalCalendarEvents.allDay,
          title: s.personalCalendarEvents.title,
          location: s.personalCalendarEvents.location,
          status: s.personalCalendarEvents.status,
          kind: s.personalCalendarEvents.kind,
          courseCode: s.personalCalendarEvents.courseCode,
          matchKind: s.personalCalendarEvents.matchKind,
        })
        .from(s.personalCalendarEvents)
        .innerJoin(s.tenants, eq(s.personalCalendarEvents.tenantId, s.tenants.id))
        .where(eq(s.personalCalendarEvents.userId, userId))
        .orderBy(asc(s.personalCalendarEvents.startsAt))
    ),
  ]);

  const coursesByPlan = new Map();
  for (const pc of planCourses) {
    if (!coursesByPlan.has(pc.planId)) coursesByPlan.set(pc.planId, []);
    coursesByPlan.get(pc.planId).push(pc);
  }

  return {
    memberships,
    plans: plans.map((p) => ({ ...p, planCourses: coursesByPlan.get(p.id) || [] })),
    shares,
    timetablePlanSettings,
    calendarFeeds,
    submissions,
    messages,
    studentRecords,
    aiSuggestions,
    aiDismissedCourses,
    events,
    pseudonymousCredentials,
    ltiIdentities,
    ssoIdentities,
    personalCalendarSources,
    personalCalendarEvents,
  };
}

async function handler(req, res) {
  if (handleCorsAndMethod(req, res, ["GET", "OPTIONS"])) return;
  if (await enforceIpRateLimit(req, res, "my-data-burst", MY_DATA_RATE_LIMIT, "10 m", MY_DATA_RATE_WINDOW_MS)) return;

  const session = await verifyClerkSession(req);
  if (!session?.clerkId) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  try {
    const db = getDb();
    // Same resolver as delete-account: a bare clerk_id lookup returns nothing
    // after a Clerk instance migration, which here would hand the student an
    // empty file while their data sits in the database.
    const user = await resolveUserByClerkId(db, session.clerkId);

    const now = new Date();
    const payload = emptyExport(now);
    if (user) {
      payload.user = {
        id: user.id,
        clerkId: user.clerkId,
        email: user.email,
        name: user.name,
        createdAt: user.createdAt,
      };
      Object.assign(payload, await readUserRows(db, user.id));
    }

    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="vetta-my-data-${now.toISOString().slice(0, 10)}.json"`);
    return res.status(200).send(JSON.stringify(payload, null, 2));
  } catch (err) {
    console.error("[my-data]", err);
    return res.status(500).json({ error: "Internal server error" });
  }
}

export default withErrorHandler(handler, { scope: "backend" });

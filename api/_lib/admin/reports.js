// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.
//
// Admin data/reporting handlers extracted from api/admin/[action].js:
// dashboard, plans, users, courses, courses-import, activity, rate-limits,
// export, institution.

import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { schema } from "../../../db/client.js";
import { COURSE_ROW_COLUMNS, MEMBERSHIP_COLUMNS } from "../../../db/columns.js";
import { courseTypeEnum } from "../../../db/schema.js";
import { intakeOffset } from "../../../src/lib/planStructure.js";
import { INACTIVITY_MS } from "../../../src/lib/sessionWindow.js";
import { DASHBOARD_RANGES, getDashboardStats, getRateLimitUsage } from "../adminStats.js";
import { boundLongText, courseChangeDiff } from "../archive/courseChangeDiff.js";
import { bustCatalogue, COURSE_COLUMNS } from "../courseRows.js";
import { remapPlansForOffset } from "../intakeRemap.js";
import { computeContentHash } from "../studyguide/contentHash.js";
import { cutUnits, wellFormed } from "../textCut.js";
import { utcIso } from "../utcIso.js";
import {
  bustAfterRename,
  COURSE_DETAILS_COLUMNS,
  courseChangeStatement,
  courseDetailsUpsert,
  courseDetailsUpsertByCode,
  courseImportLogStatement,
  courseRemovalLogStatement,
  dropUnchangedText,
  mergeCourseDetails,
  parseCourseTextFields,
  renameCourseStatements,
  replaceCodeInList,
} from "./courseWrites.js";
import { demandToCsv, getDemandForecast, getInstitutionStats } from "./institution.js";
import { demandTermLabeller } from "./institutionDemand.js";
import { intParam, toRows } from "./shared.js";

// The course_type enum values, and the code rule every course writer applies.
const COURSE_TYPES = new Set(courseTypeEnum.enumValues);
const COURSE_CODE_RE = /^[A-Za-z0-9._-]{2,64}$/;

const ALLOWED_ROLES = new Set(["student", "advisor", "admin"]);
const ALLOWED_INTAKES = new Set(["autumn", "spring"]);

// ---------- per-user access history (AdminUsers "Logins" / "Last access") ----------
// A *visit* is a run of one user's events with no gap longer than the client's
// own session window. Same 30 minutes the browser applies in src/lib/sessionId.js,
// imported from the shared DOM-free constants module rather than restated, so the
// admin count and the client's session concept cannot drift apart: a student who
// leaves the planner open all afternoon is one visit, and the one who comes back
// a few hours later is a second.
const VISIT_GAP_MINUTES = Math.round(INACTIVITY_MS / 60000);

// Deliberately NOT `count(distinct session_id)`. session_id is null on every
// server-written row (plan_updated, plan_created, ai_call — 646/114/72 rows in
// production today) and on every row predating migration 0025, so a distinct
// count reports 0 visits for real, active students and 0 for every user in
// tum-sandbox. The lag() gap runs off created_at, which every row has.
//
// Tenant-scoped by tenant_id; `user_id is not null` also excludes the analytics
// probe rows (analytics-spec.md §16.7), which are written unauthenticated and so
// never carry a user.
async function getUserAccessStats(db, tenantId) {
  const r = await db.execute(sql`
    with steps as (
      select
        user_id,
        created_at,
        case
          when lag(created_at) over w is null then 1
          when created_at - lag(created_at) over w >= make_interval(mins => ${VISIT_GAP_MINUTES}) then 1
          else 0
        end as new_visit
      from events
      where tenant_id = ${tenantId} and user_id is not null
      window w as (partition by user_id order by created_at)
    )
    select user_id, sum(new_visit)::int as visit_count, max(created_at) as last_seen_at
    from steps
    group by 1
  `);
  const byUser = new Map();
  for (const row of toRows(r)) {
    byUser.set(row.user_id, {
      visitCount: Number(row.visit_count) || 0,
      lastSeenAt: utcIso(row.last_seen_at),
    });
  }
  return byUser;
}

// ---------- intake correction (spec §7.3) ----------
// A tenant admin corrects a student's recorded intake, and every plan that
// student owns is re-placed under the new offset: nearest legal column, ties to
// the earlier one, thesis re-pinned. An entry with no legal column at the
// plan's length is REPORTED back as `stranded`, never dropped — no such course
// exists in either current catalogue, but a future one must not be able to
// disappear a student's work silently.
//
// Scoped by tenant throughout: the membership by (userId, tenantId), the plans
// by (userId, tenantId), and the plan_courses rows only through those plan ids.
async function handleIntakeCorrection(res, ctx, userId, intake) {
  const { user, tenant, db } = ctx;
  if (!userId) return res.status(400).json({ error: "userId required" });
  if (!ALLOWED_INTAKES.has(intake)) {
    return res.status(400).json({ error: "intake must be 'autumn' or 'spring'" });
  }
  if (tenant?.featureFlags?.intakeChoice !== true) {
    return res.status(409).json({ error: "Intake choice is not enabled for this tenant" });
  }

  const membershipScope = and(eq(schema.memberships.userId, userId), eq(schema.memberships.tenantId, tenant.id));
  const [m] = await db.select(MEMBERSHIP_COLUMNS).from(schema.memberships).where(membershipScope).limit(1);
  if (!m) return res.status(404).json({ error: "User not found in this tenant" });

  await db.update(schema.memberships).set({ intake, intakeSetAt: new Date() }).where(membershipScope);

  const offset = intakeOffset(tenant.rulesConfig, intake);
  // Shared with POST /api/intake (api/_lib/intakeRemap.js) so a student's own
  // first declaration and an admin's later correction move the same courses to
  // the same columns.
  const { moved, stranded } = await remapPlansForOffset(db, schema, tenant, userId, offset);

  try {
    await db.insert(schema.events).values({
      tenantId: tenant.id,
      userId: user.id,
      type: "user_intake_changed",
      payload: { targetUserId: userId, intake, offset, moved, stranded },
    });
  } catch (e) {
    console.warn("[admin/users] event log failed:", e.message);
  }

  return res.status(200).json({ success: true, intake, offset, moved, stranded });
}

// ---------- dashboard (aggregate overview for Admin.jsx) ----------
export async function handleDashboard(req, res, ctx) {
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });
  const { tenant, db } = ctx;
  // Rejected rather than defaulted: silently serving a 30-day number for
  // `?range=lastyear` is the failure mode where an advisor reads the tile as
  // an all-time figure and plans capacity against it.
  const range = req.query?.range ?? "30";
  if (!Object.hasOwn(DASHBOARD_RANGES, range)) {
    return res
      .status(400)
      .json({ error: `Invalid range. Must be one of: ${Object.keys(DASHBOARD_RANGES).join(", ")}` });
  }
  const stats = await getDashboardStats(db, tenant.id, { rangeDays: DASHBOARD_RANGES[range] });
  return res.status(200).json({ tenant: { name: tenant.name, slug: tenant.slug }, ...stats });
}

// ---------- plans ----------
export async function handlePlans(req, res, ctx) {
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });
  const { tenant, db } = ctx;
  const limit = intParam(req.query?.limit, 100, { max: 1000 });
  const offset = intParam(req.query?.offset, 0);

  const plans = await db
    .select({
      id: schema.plans.id,
      name: schema.plans.name,
      studentEmail: schema.users.email,
      studentName: schema.users.name,
      updatedAt: schema.plans.updatedAt,
      variant: schema.plans.activeVariant,
      trackCode: schema.plans.trackCode,
      profileCode: schema.plans.profileCode,
      userId: schema.plans.userId,
    })
    .from(schema.plans)
    .innerJoin(schema.users, eq(schema.plans.userId, schema.users.id))
    .where(eq(schema.plans.tenantId, tenant.id))
    .orderBy(desc(schema.plans.updatedAt))
    .limit(limit)
    .offset(offset);

  const courseCountsByPlanId = new Map();
  if (plans.length > 0) {
    const planIds = plans.map((p) => p.id);
    const counts = await db
      .select({ planId: schema.planCourses.planId })
      .from(schema.planCourses)
      .where(inArray(schema.planCourses.planId, planIds));
    for (const row of counts) {
      courseCountsByPlanId.set(row.planId, (courseCountsByPlanId.get(row.planId) || 0) + 1);
    }
  }

  return res.status(200).json({
    plans: plans.map((p) => ({ ...p, courseCount: courseCountsByPlanId.get(p.id) || 0 })),
  });
}

// ---------- users ----------
export async function handleUsers(req, res, ctx) {
  const { user, tenant, db } = ctx;
  if (req.method === "GET") {
    const limit = intParam(req.query?.limit, 100, { max: 1000 });
    const offset = intParam(req.query?.offset, 0);
    const users = await db
      .select({
        userId: schema.users.id,
        email: schema.users.email,
        name: schema.users.name,
        role: schema.memberships.role,
        // Shown read-only in AdminUsers so a coordinator can see who started
        // in which term before correcting one.
        intake: schema.memberships.intake,
        createdAt: schema.memberships.createdAt,
      })
      .from(schema.memberships)
      .innerJoin(schema.users, eq(schema.memberships.userId, schema.users.id))
      .where(eq(schema.memberships.tenantId, tenant.id))
      .orderBy(schema.users.email)
      .limit(limit)
      .offset(offset);

    const userIds = users.map((u) => u.userId);
    const planCounts =
      userIds.length > 0
        ? await db
            .select({ userId: schema.plans.userId, id: schema.plans.id })
            .from(schema.plans)
            .where(and(eq(schema.plans.tenantId, tenant.id), inArray(schema.plans.userId, userIds)))
        : [];
    const countByUser = {};
    planCounts.forEach((pc) => {
      countByUser[pc.userId] = (countByUser[pc.userId] || 0) + 1;
    });

    const access = userIds.length > 0 ? await getUserAccessStats(db, tenant.id) : new Map();

    return res.status(200).json({
      // The gap the "Logins" column counts in, so the UI states the unit from
      // the server rather than hardcoding a number that could disagree with it.
      visitGapMinutes: VISIT_GAP_MINUTES,
      users: users.map((u) => ({
        ...u,
        // AdminUsers.jsx cannot tell "this row is me" any other way: Clerk's
        // useAuth().userId is the Clerk id (user_xxx), never equal to this
        // DB uuid, so that comparison silently never matched — self-role-edit
        // and (unguarded in the UI, though the DELETE handler still blocks it
        // server-side) self-delete both rendered as if for anyone else.
        isSelf: u.userId === user.id,
        planCount: countByUser[u.userId] || 0,
        visitCount: access.get(u.userId)?.visitCount ?? 0,
        lastSeenAt: access.get(u.userId)?.lastSeenAt ?? null,
      })),
    });
  }

  if (req.method === "PATCH") {
    const { userId, role, trackCode, intake } = req.body || {};
    // Intake correction (spec §7.3) is its own PATCH, not a field on the role
    // change: a coordinator fixing a student's start term is a different
    // action from promoting them, and bundling the two would make either one
    // able to silently perform the other.
    if (intake !== undefined && role === undefined) {
      return handleIntakeCorrection(res, ctx, userId, intake);
    }
    if (!userId || !role) return res.status(400).json({ error: "userId and role required" });
    if (!ALLOWED_ROLES.has(role))
      return res.status(400).json({ error: `Invalid role. Must be one of: ${[...ALLOWED_ROLES].join(", ")}` });
    if (userId === user.id) return res.status(400).json({ error: "Cannot change your own role" });
    if (trackCode !== undefined && trackCode !== null && typeof trackCode !== "string")
      return res.status(400).json({ error: "trackCode must be a string" });

    if (typeof trackCode === "string" && trackCode.trim().length > 32)
      return res.status(400).json({ error: "trackCode max 32 chars" });
    const safeTrackCode = typeof trackCode === "string" ? trackCode.trim() || null : null;

    const [m] = await db
      .select(MEMBERSHIP_COLUMNS)
      .from(schema.memberships)
      .where(and(eq(schema.memberships.userId, userId), eq(schema.memberships.tenantId, tenant.id)))
      .limit(1);
    if (!m) return res.status(404).json({ error: "User not found in this tenant" });

    await db
      .update(schema.memberships)
      .set({ role, trackCode: role === "advisor" ? safeTrackCode : null })
      .where(and(eq(schema.memberships.userId, userId), eq(schema.memberships.tenantId, tenant.id)));

    try {
      await db.insert(schema.events).values({
        tenantId: tenant.id,
        userId: user.id,
        type: "user_role_changed",
        payload: { targetUserId: userId, newRole: role, trackCode: role === "advisor" ? safeTrackCode : null },
      });
    } catch (e) {
      console.warn("[admin/users] event log failed:", e.message);
    }

    return res.status(200).json({ success: true });
  }

  if (req.method === "DELETE") {
    const { userId } = req.body || {};
    if (!userId) return res.status(400).json({ error: "userId required" });
    if (userId === user.id) return res.status(400).json({ error: "Cannot delete your own account" });

    const [membership] = await db
      .select(MEMBERSHIP_COLUMNS)
      .from(schema.memberships)
      .where(and(eq(schema.memberships.userId, userId), eq(schema.memberships.tenantId, tenant.id)))
      .limit(1);
    if (!membership) return res.status(404).json({ error: "User not found in this tenant" });

    // A `users` row is global (one per Clerk account); `memberships` is what's
    // tenant-scoped. Most students belong to exactly one tenant, so the common
    // case is a full GDPR-style erasure (mirrors api/delete-account.js: events
    // first, then users, which cascades memberships/plans/plan_courses/shares/
    // submissions/messages/student_records/ai_dismissed_courses, and nulls
    // ai_suggestions.user_id). If this account also has a membership elsewhere
    // (shared Clerk instance across tenants), a full delete would silently
    // destroy another tenant's data — so that case strips only this tenant's
    // rows and leaves the user row and every other tenant's data untouched.
    const allMemberships = await db
      .select({ tenantId: schema.memberships.tenantId })
      .from(schema.memberships)
      .where(eq(schema.memberships.userId, userId));

    if (allMemberships.length > 1) {
      await db.batch([
        db.delete(schema.events).where(and(eq(schema.events.userId, userId), eq(schema.events.tenantId, tenant.id))),
        // ai_suggestions.user_id is ON DELETE SET NULL (survives the users
        // cascade in the single-tenant branch below), so it needs an explicit,
        // tenant-scoped delete here too — otherwise this student's suggestion
        // history for this tenant stays fully attributed after a "delete".
        db
          .delete(schema.aiSuggestions)
          .where(and(eq(schema.aiSuggestions.userId, userId), eq(schema.aiSuggestions.tenantId, tenant.id))),
        db
          .delete(schema.aiDismissedCourses)
          .where(and(eq(schema.aiDismissedCourses.userId, userId), eq(schema.aiDismissedCourses.tenantId, tenant.id))),
        db
          .delete(schema.studentRecords)
          .where(and(eq(schema.studentRecords.userId, userId), eq(schema.studentRecords.tenantId, tenant.id))),
        db
          .delete(schema.messages)
          .where(and(eq(schema.messages.userId, userId), eq(schema.messages.tenantId, tenant.id))),
        db
          .delete(schema.submissions)
          .where(and(eq(schema.submissions.userId, userId), eq(schema.submissions.tenantId, tenant.id))),
        // The student's connected TUMonline calendar in THIS tenant (the sealed
        // feed link and its events; the users cascade covers it only in the
        // single-tenant branch). Events first, then the source. No guard for a
        // missing table: migration 0070 runs on prod before this code deploys.
        db
          .delete(schema.personalCalendarEvents)
          .where(
            and(eq(schema.personalCalendarEvents.userId, userId), eq(schema.personalCalendarEvents.tenantId, tenant.id))
          ),
        db
          .delete(schema.personalCalendarSources)
          .where(
            and(
              eq(schema.personalCalendarSources.userId, userId),
              eq(schema.personalCalendarSources.tenantId, tenant.id)
            )
          ),
        // Cascades plan_courses / shares for this tenant's plans only.
        db.delete(schema.plans).where(and(eq(schema.plans.userId, userId), eq(schema.plans.tenantId, tenant.id))),
        // This tenant's LMS and university-login links (lti_identities and
        // sso_identities cascade only on the users row, which this branch keeps).
        db
          .delete(schema.ltiIdentities)
          .where(and(eq(schema.ltiIdentities.userId, userId), eq(schema.ltiIdentities.tenantId, tenant.id))),
        db
          .delete(schema.ssoIdentities)
          .where(and(eq(schema.ssoIdentities.userId, userId), eq(schema.ssoIdentities.tenantId, tenant.id))),
        db
          .delete(schema.memberships)
          .where(and(eq(schema.memberships.userId, userId), eq(schema.memberships.tenantId, tenant.id))),
      ]);
    } else {
      await db.batch([
        db.delete(schema.events).where(eq(schema.events.userId, userId)),
        db.delete(schema.users).where(eq(schema.users.id, userId)),
      ]);
    }

    // Best-effort: force the coordinator/digest caches to recompute instead of
    // showing this student for up to an hour (CACHE_TTL_MS / DIGEST_CACHE_TTL_MS
    // in api/coordinator.js and api/_lib/admin/ai.js).
    try {
      await db
        .update(schema.tenants)
        .set({ coordinatorCacheAt: null, digestCacheAt: null })
        .where(eq(schema.tenants.id, tenant.id));
    } catch (e) {
      console.warn("[admin/users] cache invalidation failed:", e.message);
    }

    try {
      await db.insert(schema.events).values({
        tenantId: tenant.id,
        userId: user.id,
        type: "user_deleted",
        payload: { targetUserId: userId, multiTenant: allMemberships.length > 1 },
      });
    } catch (e) {
      console.warn("[admin/users] event log failed:", e.message);
    }

    return res.status(200).json({ success: true });
  }

  return res.status(405).json({ error: "Method not allowed" });
}

// ---------- courses ----------
export async function handleCourses(req, res, ctx) {
  const { user, tenant, db } = ctx;
  if (req.method === "GET") {
    const limit = intParam(req.query?.limit, 100, { max: 1000 });
    const offset = intParam(req.query?.offset, 0);
    const courses = await db
      .select({
        id: schema.courses.id,
        code: schema.courses.code,
        name: schema.courses.name,
        ec: schema.courses.ec,
        type: schema.courses.type,
        span: schema.courses.span,
        quarters: schema.courses.quarters,
        category: schema.courses.category,
        tracksCodes: schema.courses.tracksCodes,
        tags: schema.courses.tags,
        prereqs: schema.courses.prereqs,
        desc: schema.courses.desc,
        assessment: schema.courses.assessment,
        expectedKnowledge: schema.courses.expectedKnowledge,
        regRequired: schema.courses.regRequired,
      })
      .from(schema.courses)
      .where(eq(schema.courses.tenantId, tenant.id))
      .orderBy(schema.courses.code)
      .limit(limit)
      .offset(offset);
    return res.status(200).json({
      courses: courses.map((c) => ({
        ...c,
        quarters: typeof c.quarters === "string" ? JSON.parse(c.quarters) : c.quarters,
      })),
    });
  }

  if (req.method === "PATCH") {
    const { courseId, code, name, ec, type, span, quarters, category, tracksCodes, tags, prereqs, regRequired } =
      req.body || {};
    if (!courseId) return res.status(400).json({ error: "courseId required" });

    const [course] = await db
      .select(COURSE_COLUMNS)
      .from(schema.courses)
      .where(and(eq(schema.courses.id, courseId), eq(schema.courses.tenantId, tenant.id)))
      .limit(1);
    if (!course) return res.status(404).json({ error: "Course not found" });

    const ALLOWED_TYPES = COURSE_TYPES;
    const updates = {};

    if (code !== undefined) {
      const trimmedCode = String(code).trim().slice(0, 64);
      if (!COURSE_CODE_RE.test(trimmedCode))
        return res.status(400).json({ error: "Invalid course code (must be 2-64 alphanumeric with ._-)" });
      updates.code = trimmedCode;
    }
    if (name !== undefined) {
      const trimmedName = cutUnits(String(name).trim(), 500);
      if (!trimmedName) return res.status(400).json({ error: "name cannot be empty" });
      updates.name = trimmedName;
    }
    if (ec !== undefined) {
      const numEc = Number(ec);
      if (!Number.isFinite(numEc) || numEc <= 0 || numEc > 60)
        return res.status(400).json({ error: "ec must be a positive number no greater than 60" });
      updates.ec = numEc;
    }
    if (type !== undefined) {
      if (!ALLOWED_TYPES.has(type))
        return res.status(400).json({ error: `Invalid type. Must be one of: ${[...ALLOWED_TYPES].join(", ")}` });
      updates.type = type;
    }
    if (span !== undefined) {
      const numSpan = Number(span);
      if (!Number.isFinite(numSpan) || numSpan < 1 || numSpan > 4)
        return res.status(400).json({ error: "span must be 1-4" });
      updates.span = numSpan;
    }
    if (quarters !== undefined) {
      if (
        !Array.isArray(quarters) ||
        quarters.length === 0 ||
        !quarters.every((q) => Number.isInteger(q) && q >= 1 && q <= 4)
      )
        return res.status(400).json({ error: "quarters must be a non-empty array of integers 1-4" });
      updates.quarters = quarters;
    }
    if (category !== undefined) {
      const trimmedCategory = category === null ? null : cutUnits(String(category).trim(), 32);
      if (trimmedCategory !== null && trimmedCategory.length === 0) updates.category = null;
      else updates.category = trimmedCategory;
    }
    if (tracksCodes !== undefined) {
      if (!Array.isArray(tracksCodes) || tracksCodes.length > 8 || !tracksCodes.every((tr) => typeof tr === "string"))
        return res.status(400).json({ error: "tracksCodes must be an array of at most 8 strings" });
      updates.tracksCodes = tracksCodes.map((tr) => cutUnits(tr.trim(), 32)).filter(Boolean);
    }
    if (tags !== undefined) {
      if (!Array.isArray(tags) || !tags.every((tg) => typeof tg === "string"))
        return res.status(400).json({ error: "tags must be an array of strings" });
      updates.tags = tags.map((tg) => wellFormed(tg.trim())).filter(Boolean);
    }
    if (prereqs !== undefined) {
      if (!Array.isArray(prereqs) || !prereqs.every((pr) => typeof pr === "string"))
        return res.status(400).json({ error: "prereqs must be an array of strings" });
      updates.prereqs = prereqs.map((pr) => wellFormed(pr.trim())).filter(Boolean);
    }
    if (regRequired !== undefined) {
      updates.regRequired = Boolean(regRequired);
    }
    // desc/assessment/expectedKnowledge and the study-guide fields: parsed into
    // plain text (courses.*) + structured blocks (course_details), emails
    // removed (courseWrites.js, 06-spec §2.8). Unchanged text is skipped.
    const detailRows = await db
      .select(COURSE_DETAILS_COLUMNS)
      .from(schema.courseDetails)
      .where(and(eq(schema.courseDetails.courseId, courseId), eq(schema.courseDetails.tenantId, tenant.id)))
      .limit(1);
    const existingDetails = detailRows?.[0] ?? null;
    const text = parseCourseTextFields(dropUnchangedText(req.body, course, existingDetails));
    if (text.error) return res.status(400).json({ error: text.error });
    Object.assign(updates, text.courseUpdates);

    if (Object.keys(updates).length === 0 && text.fields.length === 0)
      return res.status(400).json({ error: "No fields to update" });

    if (updates.code && updates.code !== course.code) {
      const [dupe] = await db
        .select({ id: schema.courses.id })
        .from(schema.courses)
        .where(and(eq(schema.courses.tenantId, tenant.id), eq(schema.courses.code, updates.code)))
        .limit(1);
      if (dupe) return res.status(400).json({ error: `Course code ${updates.code} already exists` });
    }

    const details = mergeCourseDetails(existingDetails, text);
    const contentHash = computeContentHash({ ...course, ...updates }, details);

    // ONE batch: a rename (every by-code reference + the alias), the other
    // column updates and the details row commit together or not at all.
    const renamed = updates.code !== undefined && updates.code !== course.code;
    const { code: _code, ...columnUpdates } = updates;
    const statements = renamed
      ? renameCourseStatements(db, tenant.id, courseId, course.code, updates.code, { actor: user.id, source: "admin" })
      : [];
    if (Object.keys(columnUpdates).length > 0) {
      statements.push(
        db
          .update(schema.courses)
          .set(columnUpdates)
          .where(and(eq(schema.courses.id, courseId), eq(schema.courses.tenantId, tenant.id)))
      );
    }
    statements.push(courseDetailsUpsert(db, tenant.id, courseId, details, contentHash));
    // Change log (archive spec §6 A3): same batch, every tenant, not behind any flag.
    // A rename also rewrites the course's own prereqs/replaces (the array
    // rewrite runs on every course); a value this request sets is written
    // after it, so it wins.
    const renamedLists = renamed
      ? {
          prereqs: replaceCodeInList(course.prereqs, course.code, updates.code),
          replaces: replaceCodeInList(course.replaces, course.code, updates.code),
        }
      : {};
    const changeDiff = courseChangeDiff({
      beforeCourse: course,
      afterCourse: { ...course, ...renamedLists, ...updates },
      beforeDetails: existingDetails,
      afterDetails: details,
    });
    if (Object.keys(changeDiff).length > 0) {
      statements.push(
        courseChangeStatement(db, {
          tenantId: tenant.id,
          courseId,
          courseCode: updates.code || course.code,
          actor: user.id,
          source: "admin",
          diff: changeDiff,
        })
      );
    }
    await db.batch(statements);
    await (renamed ? bustAfterRename(tenant.id) : bustCatalogue(tenant.id));

    try {
      await db.insert(schema.events).values({
        tenantId: tenant.id,
        userId: user.id,
        type: "course_updated",
        payload: {
          courseId,
          courseCode: updates.code || course.code,
          fields: [...new Set([...Object.keys(updates), ...text.fields])],
        },
      });
    } catch (e) {
      console.warn("[admin/courses] event log failed:", e.message);
    }

    return res.status(200).json({ success: true });
  }

  if (req.method === "DELETE") {
    const { courseId } = req.body || {};
    if (!courseId) return res.status(400).json({ error: "courseId required" });
    const [course] = await db
      .select({ code: schema.courses.code, name: schema.courses.name })
      .from(schema.courses)
      .where(and(eq(schema.courses.id, courseId), eq(schema.courses.tenantId, tenant.id)))
      .limit(1);
    if (!course) return res.status(404).json({ error: "Course not found" });

    const planRows = await db
      .select({ id: schema.plans.id })
      .from(schema.plans)
      .where(eq(schema.plans.tenantId, tenant.id));
    const planIds = planRows.map((p) => p.id);
    if (planIds.length) {
      await db
        .delete(schema.planCourses)
        .where(and(eq(schema.planCourses.courseCode, course.code), inArray(schema.planCourses.planId, planIds)));
    }
    // The course_details row goes with the course (FK cascade): the admin asked
    // for the course to go. The audit event records that it had one.
    const detailRows = await db
      .select({ id: schema.courseDetails.id })
      .from(schema.courseDetails)
      .where(and(eq(schema.courseDetails.courseId, courseId), eq(schema.courseDetails.tenantId, tenant.id)))
      .limit(1);
    // The removal is logged (every field { before, after: null }) from the live
    // row, in the same batch as the delete (archive spec §6 A3).
    await db.batch([
      courseRemovalLogStatement(db, { tenantId: tenant.id, courseId, actor: user.id }),
      db.delete(schema.courses).where(and(eq(schema.courses.id, courseId), eq(schema.courses.tenantId, tenant.id))),
    ]);
    // An alias that pointed at the deleted code now points nowhere.
    await db
      .delete(schema.courseCodeAliases)
      .where(and(eq(schema.courseCodeAliases.tenantId, tenant.id), eq(schema.courseCodeAliases.newCode, course.code)));
    await bustCatalogue(tenant.id);

    try {
      await db.insert(schema.events).values({
        tenantId: tenant.id,
        userId: user.id,
        type: "course_deleted",
        payload: { courseCode: course.code, courseName: course.name, hadDetails: (detailRows?.length ?? 0) > 0 },
      });
    } catch (e) {
      console.warn("[admin/courses] event log failed:", e.message);
    }
    return res.status(200).json({ success: true });
  }

  return res.status(405).json({ error: "Method not allowed" });
}

// ---------- courses-import ----------

// Columns the content hash reads that an import does not set, plus the ones
// it does set (their prior values are the change log's `before`). The hash
// reads `{ ...prior, ...row }`, and the row carries every import-set column,
// so the extra prior columns never reach it.
const COURSE_IMPORT_PRIOR_COLUMNS = {
  code: schema.courses.code,
  quarters: schema.courses.quarters,
  assessment: schema.courses.assessment,
  expectedKnowledge: schema.courses.expectedKnowledge,
  i18n: schema.courses.i18n,
  name: schema.courses.name,
  ec: schema.courses.ec,
  span: schema.courses.span,
  type: schema.courses.type,
  category: schema.courses.category,
  tags: schema.courses.tags,
  tracksCodes: schema.courses.tracksCodes,
  profileCodes: schema.courses.profileCodes,
  prereqs: schema.courses.prereqs,
  desc: schema.courses.desc,
  meta: schema.courses.meta,
};

// The change-log entries of one import: per row, the import-written columns
// before (null for a new code) and after the upsert, meta merged as the SQL
// merges it. Rows that change nothing are left out. Long texts (desc, …) are
// logged as { length, sha256, head } digests (boundLongText,
// ../archive/courseChangeDiff.js): the upsert already carries every text once,
// and up to 2000 rows must not send each description twice more.
function importChangeEntries(rowsToUpsert, existingByCode) {
  const entries = [];
  for (const { tenantId: _t, ...written } of rowsToUpsert) {
    const prior = existingByCode.get(written.code)?.course ?? null;
    // meta.importedAt changes on every import: compare without it, or every
    // re-import would log a timestamp-only "change" for every row.
    const { importedAt: _at, ...writtenMeta } = written.meta || {};
    const { importedAt: _priorAt, ...priorMeta } = prior?.meta || {};
    const after = { ...written, meta: { ...priorMeta, ...writtenMeta } };
    const before = prior
      ? Object.fromEntries(Object.keys(after).map((k) => [k, k === "meta" ? priorMeta : prior[k]]))
      : null;
    const diff = courseChangeDiff({ beforeCourse: before, afterCourse: after });
    if (Object.keys(diff).length > 0) entries.push({ code: written.code, diff: boundLongText(diff) });
  }
  return entries;
}

// prereqs arrive as a string[] (JSON import) or one comma/space-separated
// string (CSV). Always stored as a string[] of codes (06-spec S-03): the raw
// string used to be written verbatim into a jsonb array column.
function normalizePrereqs(value) {
  const parts = Array.isArray(value) ? value : typeof value === "string" ? value.split(/[\s,;]+/) : [];
  const codes = parts.map((p) => String(p).trim().slice(0, 64)).filter((p) => COURSE_CODE_RE.test(p));
  return [...new Set(codes)].slice(0, 50);
}

export async function handleCoursesImport(req, res, ctx) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  const { user, tenant, db } = ctx;
  const body = req.body || {};
  if (!Array.isArray(body.courses)) return res.status(400).json({ error: "courses must be an array" });

  // Hard cap on payload size — even though admin-only, an admin token + a
  // malicious CSV could otherwise DoS the function. 2000 is well above any
  // realistic MSc programme catalogue (~450 courses for TU Delft AE).
  const MAX_COURSES = 2000;
  if (body.courses.length > MAX_COURSES) {
    return res.status(400).json({ error: `Too many courses (max ${MAX_COURSES})` });
  }

  const MAX_COURSE_NAME = 500;
  // The course_type enum only (db/schema.js). `ppd`/`custom` used to be
  // accepted here and then failed the WHOLE insert on the enum; now such a row
  // is a per-row error and the rest of the file imports.
  const ALLOWED_TYPES = COURSE_TYPES;

  const errors = [];
  const rowsToUpsert = [];
  const parsedText = new Map(); // code -> parseCourseTextFields result (desc only)
  for (let i = 0; i < body.courses.length; i++) {
    const c = body.courses[i];
    const code = String(c.code || "")
      .trim()
      .slice(0, 64);
    const name = cutUnits(String(c.name || ""), MAX_COURSE_NAME);
    const ec = Number(c.ec) || 0;
    const span = Number(c.span) || 1;
    const category = c.category ? cutUnits(String(c.category).trim(), 32) : null;
    const tags = Array.isArray(c.tags) ? c.tags.map((t) => cutUnits(String(t), 64)) : [];
    const tracksCodes = Array.isArray(c.tracksCodes) ? c.tracksCodes.map((t) => cutUnits(String(t), 64)) : [];
    const profileCodes = Array.isArray(c.profileCodes) ? c.profileCodes.map((t) => cutUnits(String(t), 64)) : [];
    const quarters = Array.isArray(c.quarters) ? c.quarters.filter((q) => Number.isInteger(q) && q >= 1 && q <= 4) : [];

    if (!code || !COURSE_CODE_RE.test(code)) {
      errors.push({ code: code || `row_${i}`, reason: "Invalid course code (must be 2-64 alphanumeric with ._-)" });
      continue;
    }
    if (c.type !== undefined && c.type !== null && c.type !== "" && !ALLOWED_TYPES.has(c.type)) {
      errors.push({ code, reason: `Invalid type. Must be one of: ${[...ALLOWED_TYPES].join(", ")}` });
      continue;
    }
    if (!Number.isFinite(span) || span < 1 || span > 4) {
      errors.push({ code, reason: "span must be 1-4" });
      continue;
    }
    if (quarters.length === 0) {
      errors.push({ code, reason: "quarters must include at least one (1-4)" });
      continue;
    }

    // Same writer as the PATCH (courseWrites.js): 5000-char cap, email
    // redaction, plain text for courses.desc + blocks for course_details.
    const text = parseCourseTextFields({ desc: c.desc == null || c.desc === "" ? null : String(c.desc) });
    parsedText.set(code, text);
    rowsToUpsert.push({
      tenantId: tenant.id,
      code,
      name: name || code,
      ec,
      span,
      type: ALLOWED_TYPES.has(c.type) ? c.type : "elective",
      category,
      tags,
      tracksCodes,
      profileCodes,
      prereqs: normalizePrereqs(c.prereqs),
      desc: text.courseUpdates.desc,
      quarters,
      meta: { imported: true, importedAt: new Date().toISOString() },
    });
  }

  let imported = 0;
  let updated = 0;
  if (rowsToUpsert.length > 0) {
    const codes = rowsToUpsert.map((r) => r.code);
    // Existing rows + details, for the content hash (06-spec §3.4): the import
    // only sets some columns, the hash covers them all.
    const existing = await db
      .select({ course: COURSE_IMPORT_PRIOR_COLUMNS, details: COURSE_DETAILS_COLUMNS })
      .from(schema.courses)
      .leftJoin(
        schema.courseDetails,
        and(eq(schema.courseDetails.courseId, schema.courses.id), eq(schema.courseDetails.tenantId, tenant.id))
      )
      .where(and(eq(schema.courses.tenantId, tenant.id), inArray(schema.courses.code, codes)));
    const existingByCode = new Map((existing || []).map((r) => [r.course.code, r]));
    const detailsPayload = rowsToUpsert.map((row) => {
      const prior = existingByCode.get(row.code);
      // A left join with no details row yields an all-null object.
      const priorDetails = prior?.details?.blocks ? prior.details : null;
      const details = mergeCourseDetails(priorDetails, parsedText.get(row.code));
      return {
        code: row.code,
        blocks: details.blocks,
        field_sources: details.fieldSources,
        content_hash: computeContentHash({ ...(prior?.course || {}), ...row }, details),
      };
    });

    const changeEntries = importChangeEntries(rowsToUpsert, existingByCode);
    const [result] = await db.batch([
      db
        .insert(schema.courses)
        .values(rowsToUpsert)
        .onConflictDoUpdate({
          target: [schema.courses.tenantId, schema.courses.code],
          set: {
            name: sql`excluded.name`,
            ec: sql`excluded.ec`,
            span: sql`excluded.span`,
            type: sql`excluded.type`,
            category: sql`excluded.category`,
            tags: sql`excluded.tags`,
            tracksCodes: sql`excluded.tracks_codes`,
            profileCodes: sql`excluded.profile_codes`,
            prereqs: sql`excluded.prereqs`,
            desc: sql`excluded.desc`,
            quarters: sql`excluded.quarters`,
            // Merge, never replace: the import writes {imported, importedAt}, and a
            // replace would silently drop every other key on the row — e.g. a
            // graduation project's meta.earliestPeriod (IDE spec S6).
            meta: sql`coalesce(${schema.courses.meta}, '{}'::jsonb) || excluded.meta`,
            // updated_at is the courses_touch_updated_at trigger's job (0042).
          },
        })
        .returning({
          code: schema.courses.code,
          createdAt: schema.courses.createdAt,
          updatedAt: schema.courses.updatedAt,
        }),
      // Blocks + hash for every imported row, including the ones inserted above.
      courseDetailsUpsertByCode(db, tenant.id, detailsPayload),
      // A code that is live again is no longer an alias of anything.
      db
        .delete(schema.courseCodeAliases)
        .where(and(eq(schema.courseCodeAliases.tenantId, tenant.id), inArray(schema.courseCodeAliases.oldCode, codes))),
      // Change log (archive spec §6 A3), after the upsert so new codes resolve to their ids.
      ...(changeEntries.length > 0
        ? [
            courseImportLogStatement(db, {
              tenantId: tenant.id,
              actor: user.id,
              source: "import",
              entries: changeEntries,
            }),
          ]
        : []),
    ]);
    // A fresh insert has created_at = updated_at (both default now() in one
    // statement); an updated row keeps its old created_at while the trigger
    // moves updated_at.
    const rows = Array.isArray(result) ? result : [];
    imported = rows.filter((r) => {
      const u = new Date(r.updatedAt).getTime();
      const c = new Date(r.createdAt).getTime();
      return u <= c + 1000;
    }).length;
    updated = rows.length - imported;
    await bustCatalogue(tenant.id);
  }

  try {
    await db.insert(schema.events).values({
      tenantId: tenant.id,
      userId: user.id,
      type: "courses_imported",
      payload: { courseCount: rowsToUpsert.length, imported, updated, errors: errors.length },
    });
  } catch (e) {
    console.warn("[admin/courses-import] event log failed:", e.message);
  }

  return res.status(200).json({
    imported,
    updated,
    errors,
    message:
      errors.length === 0
        ? `Successfully imported ${imported + updated} course(s)`
        : `Imported ${imported} new, updated ${updated} existing with ${errors.length} error(s)`,
  });
}

// ---------- activity ----------
export async function handleActivity(req, res, ctx) {
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });
  const { tenant, db, slug } = ctx;
  const limit = intParam(req.query?.limit, 100, { max: 1000 });
  const type = req.query?.type || "all";
  const sinceParam = req.query?.since;
  const sinceDate = sinceParam ? new Date(sinceParam) : null;

  const conditions = [eq(schema.events.tenantId, tenant.id)];
  if (type !== "all") conditions.push(eq(schema.events.type, type));
  if (sinceDate && !Number.isNaN(sinceDate.getTime())) conditions.push(gte(schema.events.createdAt, sinceDate));

  const events = await db
    .select({
      id: schema.events.id,
      type: schema.events.type,
      userEmail: schema.users.email,
      payload: schema.events.payload,
      createdAt: schema.events.createdAt,
    })
    .from(schema.events)
    .leftJoin(schema.users, eq(schema.events.userId, schema.users.id))
    .where(and(...conditions))
    .orderBy(desc(schema.events.createdAt))
    .limit(limit);

  return res.status(200).json({
    events: events.map((e) => ({
      id: e.id,
      type: e.type,
      userEmail: e.userEmail || "system",
      payload: typeof e.payload === "string" ? JSON.parse(e.payload) : e.payload,
      createdAt: e.createdAt,
    })),
    count: events.length,
    tenant: slug,
  });
}

// ---------- rate-limits ----------
export async function handleRateLimits(req, res, ctx) {
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });
  const { tenant, db } = ctx;
  return res.status(200).json(await getRateLimitUsage(db, tenant.id));
}

// ---------- export ----------
export async function handleExport(req, res, ctx) {
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });
  const { tenant, db, slug } = ctx;
  const type = req.query?.type || "courses";

  if (type === "courses") {
    const courses = await db
      .select(COURSE_ROW_COLUMNS)
      .from(schema.courses)
      .where(eq(schema.courses.tenantId, tenant.id))
      .orderBy(schema.courses.code);
    const data = courses.map((c) => ({
      code: c.code,
      name: c.name,
      ec: c.ec,
      span: c.span,
      type: c.type,
      quarters: typeof c.quarters === "string" ? JSON.parse(c.quarters) : c.quarters,
      tags: typeof c.tags === "string" ? JSON.parse(c.tags) : c.tags,
      prereqs: c.prereqs,
      description: c.desc,
    }));
    res.setHeader("Content-Type", "application/json");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="courses-${slug}-${new Date().toISOString().split("T")[0]}.json"`
    );
    return res.status(200).json(data);
  }

  if (type === "plans") {
    const plans = await db
      .select({
        id: schema.plans.id,
        name: schema.plans.name,
        studentEmail: schema.users.email,
        studentName: schema.users.name,
        variant: schema.plans.activeVariant,
        trackCode: schema.plans.trackCode,
        profileCode: schema.plans.profileCode,
        interests: schema.plans.interests,
        ambitions: schema.plans.ambitions,
        skills: schema.plans.skills,
      })
      .from(schema.plans)
      .leftJoin(schema.users, eq(schema.plans.userId, schema.users.id))
      .where(eq(schema.plans.tenantId, tenant.id))
      .orderBy(schema.plans.name);

    // One query for the whole cohort's plan_courses, grouped in JS — not one
    // query per plan. The per-plan version fanned out uncapped and concurrent
    // on a function that declares no maxDuration, so it worked at demo size and
    // fell over exactly when a real cohort exported. Same batching idiom as
    // handlePlans above and enrichPlanCourses.js:33.
    const planIds = plans.map((p) => p.id);
    const planCourseRows = planIds.length
      ? await db
          .select({
            planId: schema.planCourses.planId,
            courseCode: schema.planCourses.courseCode,
            courseName: schema.courses.name,
            ec: schema.courses.ec,
            variant: schema.planCourses.variant,
            assignedQuarter: schema.planCourses.assignedQ,
            note: schema.planCourses.note,
          })
          .from(schema.planCourses)
          .leftJoin(
            schema.courses,
            and(eq(schema.planCourses.courseCode, schema.courses.code), eq(schema.courses.tenantId, tenant.id))
          )
          .where(inArray(schema.planCourses.planId, planIds))
          .orderBy(schema.planCourses.planId, schema.planCourses.courseCode)
      : [];

    const coursesByPlan = new Map();
    for (const row of planCourseRows) {
      const list = coursesByPlan.get(row.planId);
      if (list) list.push(row);
      else coursesByPlan.set(row.planId, [row]);
    }

    const data = plans.map((p) => ({
      id: p.id,
      name: p.name,
      studentEmail: p.studentEmail,
      studentName: p.studentName,
      variant: p.variant,
      trackCode: p.trackCode,
      profileCode: p.profileCode,
      interests: p.interests,
      ambitions: p.ambitions,
      skills: p.skills,
      courses: (coursesByPlan.get(p.id) || []).map((c) => ({
        code: c.courseCode,
        name: c.courseName,
        ec: c.ec,
        variant: c.variant,
        assignedQuarter: c.assignedQuarter,
        note: c.note,
      })),
    }));
    res.setHeader("Content-Type", "application/json");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="plans-${slug}-${new Date().toISOString().split("T")[0]}.json"`
    );
    return res.status(200).json(data);
  }

  // Per-term module demand as CSV — the artefact a department hands to the
  // timetabling office. Aggregate only: no student identifiers leave here.
  if (type === "demand") {
    const demand = await getDemandForecast(db, tenant.id, { topN: Number.POSITIVE_INFINITY });
    const termLabel = demandTermLabeller(tenant);
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="module-demand-${slug}-${new Date().toISOString().split("T")[0]}.csv"`
    );
    return res.status(200).send(demandToCsv(demand, termLabel));
  }

  return res.status(400).json({ error: "Invalid type. Must be 'courses', 'plans' or 'demand'" });
}

// ---------- institution (curriculum + capacity view for AdminCurriculum.jsx) ----------
export async function handleInstitution(req, res, ctx) {
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });
  const { tenant, db } = ctx;
  const stats = await getInstitutionStats(db, tenant.id, tenant.rulesConfig || {});
  return res.status(200).json({
    tenant: { name: tenant.name, slug: tenant.slug },
    // The UI labels every term/column/category from the tenant's own config —
    // shipped alongside the numbers so the page never needs a second fetch and
    // never hardcodes a tenant's vocabulary.
    labels: {
      termLabels: tenant.displayConfig?.termScheme?.labels || null,
      termWord: tenant.rulesConfig?.quarterLabel || null,
      categoryLabels: tenant.displayConfig?.categoryLabels || null,
    },
    ...stats,
  });
}

// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

// /api/plans  — CRUD on per-user study plans.
//   GET  ?tenant=tudelft               → list current user's plans
//   GET  ?tenant=tudelft&id=<planId>   → fetch one plan with its courses
//   POST                                → create / replace a plan (no id: updates the
//                                         newest existing plan, inserts only if none)
//   DELETE ?id=<planId>                 → remove a plan
//   DELETE ?all=1                       → "Start over": remove all own plans in this tenant
//                                         (submitted ones are emptied, not deleted)
//
// Auth required (Clerk session). Anonymous requests get 401.

import { and, desc, eq, inArray } from "drizzle-orm";
import { schema } from "../db/client.js";
import { PLAN_COLUMNS, PLAN_COURSE_COLUMNS } from "../db/columns.js";
import { effectiveSpan, sanitizePeriodCount } from "../src/lib/planStructure.js";
import { recordAcceptance, recordPlanAffinity } from "./_lib/affinity.js";
import { handleCorsAndMethod, isAuthDependencyError } from "./_lib/auth.js";
import { sanitizeCustomFields } from "./_lib/customCourse.js";
import { enrichPlanCourses } from "./_lib/enrichPlanCourses.js";
import { enforceIpRateLimit, ipRateLimitOk } from "./_lib/ipRateLimit.js";
import { extractKeywords } from "./_lib/keywords.js";
import { captureServerError } from "./_lib/sentry.js";
import { resolveStudentContext } from "./_lib/studentContext.js";
import { withErrorHandler } from "./_lib/withErrorHandler.js";

// Two limits, security register OPEN-06. The per-IP one runs first, before
// Clerk verification, so an unauthenticated flood is refused cheaply. It is
// only an abuse backstop, sized so a lecture hall behind one university NAT
// fits: 300 students on TUM eduroam may share a handful of public addresses,
// and at the old 60/IP the 61st save in 10 minutes 429'd for all of them
// (docs/qa/loadtest-2026-10-04.md). The real per-caller cap is keyed on the
// VERIFIED user id after resolveStudentContext — never on anything the client
// sends.
const PLANS_IP_RATE_LIMIT = 2000;
const PLANS_USER_RATE_LIMIT = 120;
const PLANS_RATE_WINDOW_MS = 10 * 60 * 1000;

// DELETE ?all=1 — "Start over": erase every plan this student has in this
// tenant, not just the one the client happens to hold an id for (with
// duplicates left behind, the next load hydrated an older one straight back).
// submissions.plan_id is ON DELETE CASCADE, so deleting a plan that was ever
// submitted would silently take the submission and its review history with
// it. Those plans are kept as rows but emptied — courses removed, track and
// answers cleared — so the submission (which carries its own snapshot)
// survives, and hydration skips them (no trackCode) instead of restoring them.
// Deleting a non-submitted plan also cascades its plan_courses, its
// timetable_plan_settings and any shares rows (legacy — no route creates them
// any more). That is intended: Start over erases the plan and everything
// hanging off it.
async function deleteAllOwnPlans(db, user, tenant, res) {
  const ownPlans = await db
    .select({ id: schema.plans.id })
    .from(schema.plans)
    .where(and(eq(schema.plans.userId, user.id), eq(schema.plans.tenantId, tenant.id)));
  const ownIds = ownPlans.map((p) => p.id);
  if (!ownIds.length) return res.status(200).json({ deleted: 0, emptied: 0 });

  const submitted = await db
    .selectDistinct({ planId: schema.submissions.planId })
    .from(schema.submissions)
    .where(and(eq(schema.submissions.userId, user.id), inArray(schema.submissions.planId, ownIds)));
  const keepIds = new Set(submitted.map((s) => s.planId));
  const deleteIds = ownIds.filter((id) => !keepIds.has(id));
  const emptyIds = [...keepIds];

  // Every statement re-applies the user + tenant scope rather than trusting
  // the id lists alone. db.batch() is the neon-http atomicity primitive.
  const ownScope = (ids) =>
    and(inArray(schema.plans.id, ids), eq(schema.plans.userId, user.id), eq(schema.plans.tenantId, tenant.id));
  const queries = [];
  if (deleteIds.length) queries.push(db.delete(schema.plans).where(ownScope(deleteIds)));
  if (emptyIds.length) {
    queries.push(
      db
        .update(schema.plans)
        .set({
          trackCode: null,
          profileCode: null,
          ambitionCode: null,
          ambitionDetail: null,
          interests: null,
          ambitions: null,
          skills: null,
          activeVariant: "A",
          state: {},
          updatedAt: new Date(),
        })
        .where(ownScope(emptyIds)),
      db.delete(schema.planCourses).where(inArray(schema.planCourses.planId, emptyIds))
    );
  }
  await db.batch(queries);
  return res.status(200).json({ deleted: deleteIds.length, emptied: emptyIds.length });
}

async function handler(req, res) {
  if (handleCorsAndMethod(req, res, ["GET", "POST", "DELETE", "OPTIONS"])) return;
  if (await enforceIpRateLimit(req, res, "plans-burst", PLANS_IP_RATE_LIMIT, "10 m", PLANS_RATE_WINDOW_MS)) return;

  try {
    const ctx = await resolveStudentContext(req, res);
    if (!ctx) return;
    const { user, tenant, db } = ctx;
    if (!(await ipRateLimitOk("plans-user", PLANS_USER_RATE_LIMIT, "10 m", PLANS_RATE_WINDOW_MS, `u:${user.id}`))) {
      return res.status(429).json({ error: "Too many requests" });
    }

    if (req.method === "GET") {
      const planId = req.query?.id;
      if (planId) {
        // Tenant filter prevents cross-tenant leak even though planId is unguessable.
        let [plan] = await db
          .select(PLAN_COLUMNS)
          .from(schema.plans)
          .where(
            and(eq(schema.plans.id, planId), eq(schema.plans.userId, user.id), eq(schema.plans.tenantId, tenant.id))
          )
          .limit(1);
        if (!plan) return res.status(404).json({ error: "Plan not found" });
        // ── Multi-semester structure: sanitize before serving (docs/plans/
        // multi-semester-structure-plan.md §2) ─────────────────────────────
        // POST already never trusts a client-supplied periodCount past what
        // the tenant's CURRENT flag state allows (see the POST branch
        // below); GET must hold the same line on the way OUT. Without this,
        // a tenant flipped back OFF after being ON would keep serving an old
        // plan's periodCount>4 on every GET, even though POST would refuse
        // to save it — the client would then validate an 8-semester layout
        // against a tenant that no longer supports one.
        // Only a plan that already carries a `state` object has anything to
        // sanitize — a legacy plan with no `state` at all (predating this
        // column's use) is left byte-identical rather than growing a
        // synthetic { periodCount: 4 } it never had.
        if (plan.state && typeof plan.state === "object") {
          const planStructureRules = tenant.rulesConfig?.planStructure || {};
          const multiSemesterOn = tenant.featureFlags?.multiSemester === true;
          const sanitizedPeriodCount = sanitizePeriodCount(
            multiSemesterOn ? plan.state.periodCount : undefined,
            planStructureRules
          );
          // Same line for splitCourseCodes: a stored list from before the flag
          // was turned off (or from before the allowlist existed) must not keep
          // halving per-period EC on the client, so it's re-filtered on the way
          // out exactly like POST filters it on the way in.
          const splittableAllowlist = new Set(
            Array.isArray(planStructureRules.splittableCourseCodes) ? planStructureRules.splittableCourseCodes : []
          );
          const storedSplitCodes = Array.isArray(plan.state.splitCourseCodes) ? plan.state.splitCourseCodes : [];
          const sanitizedSplitCodes = multiSemesterOn
            ? storedSplitCodes.filter((c) => typeof c === "string" && splittableAllowlist.has(c))
            : [];
          if (
            plan.state.periodCount !== sanitizedPeriodCount ||
            sanitizedSplitCodes.length !== storedSplitCodes.length
          ) {
            plan = {
              ...plan,
              state: {
                ...plan.state,
                periodCount: sanitizedPeriodCount,
                ...(sanitizedSplitCodes.length
                  ? { splitCourseCodes: sanitizedSplitCodes }
                  : { splitCourseCodes: undefined }),
              },
            };
            if (!sanitizedSplitCodes.length) delete plan.state.splitCourseCodes;
          }
        }
        const rawCourses = await db
          .select(PLAN_COURSE_COLUMNS)
          .from(schema.planCourses)
          .where(eq(schema.planCourses.planId, plan.id));
        const courses = await enrichPlanCourses(rawCourses, plan.tenantId);
        return res.status(200).json({ plan, courses });
      }
      const plans = await db
        .select(PLAN_COLUMNS)
        .from(schema.plans)
        .where(and(eq(schema.plans.userId, user.id), eq(schema.plans.tenantId, tenant.id)));
      return res.status(200).json({ plans });
    }

    if (req.method === "POST") {
      const body = req.body || {};
      const {
        id,
        trackCode,
        profileCode,
        ambitionCode,
        ambitionDetail,
        name = "My plan",
        activeVariant = "A",
        ambitions,
        skills,
        state = {},
        courses = [], // [{ courseCode, variant, assignedQ, displayType, note }]
      } = body;

      // ── Input bounds (prevent storage abuse) ─────────────────────────────
      const MAX_TEXT_LEN = 4000; // ~1 page of text per field
      const MAX_COURSES = 120; // MSc programmes have <200 courses total
      const ALLOWED_VARIANTS = new Set(["A", "B"]);
      const ALLOWED_DISPLAY_TYPES = new Set(["core", "profile", "elective", "ppd", "custom", "me"]);
      const ALLOWED_STRUCTURE_MODES = new Set(["fullTime", "partTime", "custom"]);

      const safeName = String(name || "My plan").slice(0, 128);
      const safeAmbitions = String(ambitions || "").slice(0, MAX_TEXT_LEN);
      const safeSkills = String(skills || "").slice(0, MAX_TEXT_LEN);
      const safeTrackCode = trackCode ? String(trackCode).slice(0, 32) : null;
      const safeProfileCode = profileCode ? String(profileCode).slice(0, 32) : null;
      const safeAmbitionCode = ambitionCode ? String(ambitionCode).slice(0, 32) : null;
      const safeAmbitionDetail = ambitionDetail ? String(ambitionDetail).slice(0, MAX_TEXT_LEN) : null;
      const safeVariant = ALLOWED_VARIANTS.has(activeVariant) ? activeVariant : "A";

      // ── Multi-semester structure (docs/archive/multi-semester-structure-plan.md §2) ──
      // The server never trusts a client-supplied periodCount: flag-OFF
      // tenants get it normalized to baseCount regardless of what the client
      // sent (`raw` below is skipped entirely for them), flag-ON tenants get
      // it clamped into the tenant's configured [baseCount, customMax] bounds.
      const rawState = state && typeof state === "object" && !Array.isArray(state) ? state : {};
      const planStructureRules = tenant.rulesConfig?.planStructure || {};
      const multiSemesterOn = tenant.featureFlags?.multiSemester === true;
      let sanitizedPeriodCount = sanitizePeriodCount(
        multiSemesterOn ? rawState.periodCount : undefined,
        planStructureRules
      );
      // The tenant's configured mode list is the authority, not the global
      // enum: a tenant that only enables fullTime must not end up storing a
      // partTime/custom plan just because a crafted payload named one. With
      // custom disabled, periodCount can only be one of the mode counts the
      // tenant actually offers — anything else snaps back to baseCount.
      const configuredModes =
        Array.isArray(planStructureRules.modes) && planStructureRules.modes.length
          ? planStructureRules.modes.filter((m) => ALLOWED_STRUCTURE_MODES.has(m))
          : [...ALLOWED_STRUCTURE_MODES];
      const safeStructureMode =
        ALLOWED_STRUCTURE_MODES.has(rawState.structureMode) && configuredModes.includes(rawState.structureMode)
          ? rawState.structureMode
          : null;
      if (multiSemesterOn && !configuredModes.includes("custom")) {
        const baseCountVal = Number.isInteger(planStructureRules.baseCount) ? planStructureRules.baseCount : 4;
        const allowedCounts = new Set([
          baseCountVal,
          ...(configuredModes.includes("partTime") && Number.isInteger(planStructureRules.partTimeCount)
            ? [planStructureRules.partTimeCount]
            : []),
        ]);
        if (!allowedCounts.has(sanitizedPeriodCount)) sanitizedPeriodCount = baseCountVal;
      }
      // Thesis-split course codes (workload-display only — see planStructure.js's
      // effectiveSpan). Flag-OFF tenants never get split semantics, even if an
      // old payload still carries them (e.g. after the flag was turned back off).
      // Intersected with the tenant's splittableCourseCodes allowlist — the
      // client only offers the toggle for those, so any other code here is a
      // crafted payload trying to halve an arbitrary course's per-period EC.
      const splittableAllowlist = new Set(
        Array.isArray(planStructureRules.splittableCourseCodes) ? planStructureRules.splittableCourseCodes : []
      );
      const safeSplitCourseCodes =
        multiSemesterOn && Array.isArray(rawState.splitCourseCodes)
          ? [
              ...new Set(
                rawState.splitCourseCodes
                  .filter((c) => typeof c === "string")
                  .map((c) => c.slice(0, 64))
                  .filter((c) => splittableAllowlist.has(c))
              ),
            ]
          : [];

      // state is stored as JSONB — cap its serialized size, but the structure
      // fields above are load-bearing (a dropped periodCount silently
      // reinterprets an 8-semester plan as 4) so they're re-attached even when
      // the free-form rest of `state` overflows the cap instead of being
      // wiped along with it.
      const stateStr = JSON.stringify(rawState);
      const safeState = {
        ...(stateStr.length <= 4096 ? rawState : {}),
        periodCount: sanitizedPeriodCount,
        ...(safeStructureMode ? { structureMode: safeStructureMode } : {}),
        ...(safeSplitCourseCodes.length ? { splitCourseCodes: safeSplitCourseCodes } : {}),
      };
      // The rawState spread above would otherwise leak the UNSANITIZED values
      // straight back in whenever the sanitized value is "absent" (null mode,
      // empty split list) — deletion, not conditional spread, is what actually
      // enforces the drop.
      if (!safeStructureMode) delete safeState.structureMode;
      if (!safeSplitCourseCodes.length) delete safeState.splitCourseCodes;

      if (!Array.isArray(courses) || courses.length > MAX_COURSES) {
        return res.status(400).json({ error: `Too many courses (max ${MAX_COURSES})` });
      }

      // Look up each course's span so we can reject placements that would run
      // past the plan's structure — ecInQuarter() silently drops the overflow EC,
      // which would otherwise make the plan's quarter-summed total disagree
      // with its raw EC sum.
      const candidateCodes = [
        ...new Set(courses.map((c) => String(c.courseCode || c.course?.code || "").slice(0, 64))),
      ];
      const spanByCode = {};
      if (candidateCodes.length) {
        const spanRows = await db
          .select({ code: schema.courses.code, span: schema.courses.span })
          .from(schema.courses)
          .where(and(eq(schema.courses.tenantId, tenant.id), inArray(schema.courses.code, candidateCodes)));
        for (const r of spanRows) spanByCode[r.code] = r.span || 1;
      }
      // Flag-aware bounds (docs/archive/multi-semester-structure-plan.md §4,
      // "reject-not-filter"): a course whose placement doesn't fit the plan's
      // sanitized period count is rejected with a 400 naming the offending
      // codes — NEVER silently dropped. Silent filtering + last-writer-wins
      // sync is how a stale tab used to permanently delete a student's course.
      const outOfRangeCodes = [];
      for (const c of courses) {
        const code = String(c.courseCode || c.course?.code || "").slice(0, 64);
        const q = Number(c.assignedQ);
        if (!Number.isFinite(q)) continue; // malformed numeric — dropped by the regex/finite filter below, not a range violation
        const custom = sanitizeCustomFields(c);
        const span = effectiveSpan({
          spanOverride: safeSplitCourseCodes.includes(code) ? 2 : undefined,
          // A custom course has no `courses` row, so spanByCode can never know
          // its length — its span comes from the payload (already clamped to
          // [1, MAX_CUSTOM_SPAN] by sanitizeCustomFields). Without this a
          // 3-period custom course was range-checked as if it were 1 period
          // long and could be stored running off the end of the plan.
          course: { span: custom?.customSpan || spanByCode[code] || 1 },
        });
        if (q < 1 || q + span - 1 > sanitizedPeriodCount) outOfRangeCodes.push(code);
      }
      if (outOfRangeCodes.length > 0) {
        const uniqueCodes = [...new Set(outOfRangeCodes)];
        return res.status(400).json({
          error: `These courses don't fit the plan's ${sanitizedPeriodCount}-semester structure and were rejected (not saved): ${uniqueCodes.join(", ")}`,
          outOfRangeCodes: uniqueCodes,
        });
      }

      // Validate course payload before touching DB so a bad request doesn't
      // wipe the existing plan_courses.
      // Course codes are alphanumeric + limited separators (e.g. AE4811, CS-101, TUE.2IP90).
      const COURSE_CODE_RE = /^[A-Za-z0-9._-]{2,64}$/;
      const courseRowsToInsert = courses
        .map((c) => ({
          courseCode: String(c.courseCode || c.course?.code || "").slice(0, 64),
          variant: ALLOWED_VARIANTS.has(c.variant) ? c.variant : "A",
          assignedQ: Number(c.assignedQ),
          displayType: ALLOWED_DISPLAY_TYPES.has(c.displayType) ? c.displayType : "elective",
          note: c.note ? String(c.note).slice(0, 500) : null,
          ...(sanitizeCustomFields(c) || {
            customName: null,
            customEc: null,
            customLink: null,
            customSpan: null,
          }),
        }))
        .filter(
          (c) =>
            c.courseCode &&
            COURSE_CODE_RE.test(c.courseCode) &&
            Number.isFinite(c.assignedQ) &&
            c.assignedQ >= 1 &&
            c.assignedQ <= sanitizedPeriodCount
        );

      let plan;
      // One plan row per student per tenant (Plan B lives in the same row, as
      // variant-B plan_courses). A POST without an id used to always INSERT,
      // so every client path that lost track of its id — a new device, a save
      // racing sign-in hydration, two tabs — minted another "My plan" row
      // (33 of them on one TUM account, 2026-10-04). A create from a student
      // who already has a plan here now updates their newest one instead.
      // Both lookups are scoped to this user AND this tenant.
      let existing;
      if (id) {
        [existing] = await db
          .select(PLAN_COLUMNS)
          .from(schema.plans)
          .where(and(eq(schema.plans.id, id), eq(schema.plans.userId, user.id), eq(schema.plans.tenantId, tenant.id)))
          .limit(1);
        if (!existing) return res.status(404).json({ error: "Plan not found" });
      } else {
        [existing] = await db
          .select(PLAN_COLUMNS)
          .from(schema.plans)
          .where(and(eq(schema.plans.userId, user.id), eq(schema.plans.tenantId, tenant.id)))
          .orderBy(desc(schema.plans.updatedAt))
          .limit(1);
        // A client with no id and no courses that would land on a plan which
        // HAS courses is a stale session (fresh device, cleared storage), not
        // a student emptying their plan — that student would be sending the
        // id. Refuse rather than wipe it; the client re-hydrates from the
        // plan named here. Chosen over "adopt without overwriting" because a
        // 200 would tell the client its (empty) state was saved when it was not.
        if (existing && courseRowsToInsert.length === 0) {
          const [hasCourse] = await db
            .select({ planId: schema.planCourses.planId })
            .from(schema.planCourses)
            .where(eq(schema.planCourses.planId, existing.id))
            .limit(1);
          if (hasCourse) return res.status(409).json({ error: "stale_client", planId: existing.id });
        }
      }
      if (existing) {
        const targetId = existing.id;

        // ── Stale-tab shrink guard ──────────────────────────────────────
        // `plans` has no revision/version column (adding one is a schema
        // migration, out of scope per the structure plan's "no schema
        // migration" constraint), so this is a heuristic, not true
        // optimistic concurrency control. It catches the one failure mode
        // that matters here: a tab still showing an old, smaller
        // periodCount saves over a plan that was restructured LARGER in
        // another tab meanwhile, silently truncating the courses the
        // newer tab had placed past the stale tab's bound. It only fires
        // when the incoming periodCount is *shrinking* relative to what's
        // stored AND the incoming payload is missing a course code the
        // stored plan has — a legitimate restructure-shrink always keeps
        // every course (plan §6, "total function, no course is ever
        // dropped"), it only moves them, so a genuine shrink never trips
        // this guard.
        const storedPeriodCount = sanitizePeriodCount(existing.state?.periodCount, planStructureRules);
        if (sanitizedPeriodCount < storedPeriodCount) {
          const existingCourseRows = await db
            .select({ courseCode: schema.planCourses.courseCode })
            .from(schema.planCourses)
            .where(eq(schema.planCourses.planId, targetId));
          const incomingCodes = new Set(courseRowsToInsert.map((c) => c.courseCode));
          const droppedCodes = [
            ...new Set(existingCourseRows.map((r) => r.courseCode).filter((code) => !incomingCodes.has(code))),
          ];
          if (droppedCodes.length > 0) {
            return res.status(400).json({
              error: `This plan was restructured to ${storedPeriodCount} semesters elsewhere and this save (${sanitizedPeriodCount} semesters) is missing courses it already has. Refresh and retry: ${droppedCodes.join(", ")}`,
              staleStructure: true,
              droppedCodes,
            });
          }
        }

        // Update + replace-courses as one atomic operation. The neon-http
        // driver has no db.transaction() support ("No transactions support
        // in neon-http driver" — drizzle-orm/neon-http/session.cjs), so
        // db.batch() is the real atomicity primitive: it's backed by
        // Neon's HTTP transaction endpoint, and either every statement
        // lands or none do — unlike the previous update-then-delete-then-
        // insert sequence, where a mid-sequence failure could leave the
        // plan row updated but its courses only partially replaced.
        //
        // Deliberately NOT using .returning() on the batched update: the
        // neon-http driver's batch() forces arrayMode for the whole HTTP
        // transaction and ignores the per-query arrayMode a .returning()
        // query asks for (confirmed in api/delete-account.js's batch —
        // same driver, same trap), so a batched .returning() risks
        // shape-mismatched rows. The written values are already known
        // here, so `plan` is built locally instead of round-tripped.
        const nextUpdatedAt = new Date();
        const planUpdates = {
          trackCode: safeTrackCode,
          profileCode: safeProfileCode,
          ambitionCode: safeAmbitionCode,
          ambitionDetail: safeAmbitionDetail,
          name: safeName,
          activeVariant: safeVariant,
          ambitions: safeAmbitions,
          skills: safeSkills,
          state: safeState,
          updatedAt: nextUpdatedAt,
        };
        const batchQueries = [
          db
            .update(schema.plans)
            .set(planUpdates)
            .where(
              and(eq(schema.plans.id, targetId), eq(schema.plans.userId, user.id), eq(schema.plans.tenantId, tenant.id))
            ),
          db.delete(schema.planCourses).where(eq(schema.planCourses.planId, targetId)),
        ];
        if (courseRowsToInsert.length) {
          batchQueries.push(
            db.insert(schema.planCourses).values(courseRowsToInsert.map((c) => ({ ...c, planId: targetId })))
          );
        }
        await db.batch(batchQueries);
        plan = { ...existing, ...planUpdates };
      } else {
        [plan] = await db
          .insert(schema.plans)
          .values({
            userId: user.id,
            tenantId: tenant.id,
            trackCode: safeTrackCode,
            profileCode: safeProfileCode,
            ambitionCode: safeAmbitionCode,
            ambitionDetail: safeAmbitionDetail,
            name: safeName,
            activeVariant: safeVariant,
            ambitions: safeAmbitions,
            skills: safeSkills,
            state: safeState,
          })
          .returning(PLAN_COLUMNS);
        if (courseRowsToInsert.length) {
          await db.insert(schema.planCourses).values(courseRowsToInsert.map((c) => ({ ...c, planId: plan.id })));
        }
      }

      // Fire-and-forget analytics
      db.insert(schema.events)
        .values({
          tenantId: tenant.id,
          userId: user.id,
          type: existing ? "plan_updated" : "plan_created",
          payload: { trackCode: safeTrackCode, profileCode: safeProfileCode, courseCount: courseRowsToInsert.length },
        })
        .catch((e) => console.warn("[plans] event insert failed:", e.message));

      // ── Self-improving suggestions ──
      // Pair every keyword in the student's interests/ambitions/skills with
      // every elective in the saved plan, then update acceptance counts for
      // any AI suggestions from the last 24h that ended up in the plan.
      const keywords = extractKeywords(ambitions, skills);
      const electiveCodes = courseRowsToInsert
        .filter((c) => c.displayType !== "core" && c.displayType !== "profile")
        .map((c) => c.courseCode);
      if (keywords.length > 0 && electiveCodes.length > 0) {
        // Run both fire-and-forget so they don't block the response.
        recordPlanAffinity({ tenantId: tenant.id, keywords, electiveCodes }).catch(() => {});
        recordAcceptance({ tenantId: tenant.id, userId: user.id, keywords, electiveCodes }).catch(() => {});
      }

      return res.status(200).json({ plan });
    }

    if (req.method === "DELETE") {
      if (req.query?.all === "1") return deleteAllOwnPlans(db, user, tenant, res);
      const id = req.query?.id;
      if (!id) return res.status(400).json({ error: "Missing ?id=" });
      await db
        .delete(schema.plans)
        .where(and(eq(schema.plans.id, id), eq(schema.plans.userId, user.id), eq(schema.plans.tenantId, tenant.id)));
      return res.status(204).end();
    }
  } catch (err) {
    // A Clerk service outage must reach withErrorHandler (500 + incident) —
    // this catch only Sentry-captures, so it would hide the outage from the
    // self-healing pipeline.
    if (isAuthDependencyError(err)) throw err;
    console.error("[/api/plans]", err);
    await captureServerError(err, { route: "/api/plans" });
    return res.status(500).json({ error: "Internal server error" });
  }
}

export default withErrorHandler(handler, { scope: "backend" });

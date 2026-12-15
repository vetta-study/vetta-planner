// Mode B hydration for api/agent.js — resolve a *saved* plan by id into the
// same plan/rulesConfig/allCourses/intent shape Mode A reads straight out of
// the client request body, so the coach can run against a student's stored
// plan without the browser holding the live state.
//
// Two entry points sharing one hydration body: `hydratePlanForAgent`
// (student-facing, tenant- AND owner-scoped — a planId from another tenant
// or another user resolves to "not found", never partial data, same
// invariant as api/share.js's ownership check) and `hydratePlanForAdvisor`
// (admin "coach this plan" surface, api/admin/[action].js's `coach-plan`
// action — tenant-scoped only, since the admin is deliberately coaching a
// plan it doesn't own).

import { and, eq } from "drizzle-orm";
import { getDb, schema } from "../../db/client.js";
import { COURSE_ROW_COLUMNS, PLAN_COLUMNS, PLAN_COURSE_COLUMNS, TENANT_COLUMNS } from "../../db/columns.js";
import { allowedPeriods, intakeOffset, sanitizePeriodCount } from "../../src/lib/planStructure.js";
import { isCompulsory, restoredDisplayType } from "../../src/lib/validation.js";
import { resolveTenantId } from "./aiRequestGuard.js";
import { customCourseFrom, sanitizeCustomFields } from "./customCourse.js";
import { enrichPlanCourses } from "./enrichPlanCourses.js";
import { getServerRulesConfig } from "./rulesConfig.js";
import { resolveTenant } from "./tenant.js";

// Picks the legal period closest to a (possibly illegal, possibly missing)
// requested one — used only once a course's placement has already failed the
// congruence check, so the remap is the smallest real move rather than
// collapsing to the course's first offered period (the old
// `course.quarters[0] || 1` behavior, which discarded semesters 5+ on every
// AI call before this fix).
function nearestLegalPeriod(legalPeriods, requestedQ) {
  if (legalPeriods.length === 0) return 1;
  if (!Number.isFinite(requestedQ)) return legalPeriods[0];
  return legalPeriods.reduce((best, p) => (Math.abs(p - requestedQ) < Math.abs(best - requestedQ) ? p : best));
}

// Sanitizes a plan's stored/client-supplied periodCount + thesis-split course
// codes against this tenant's config, in the one place both hydration entry
// points (live plan / saved plan) need it. Flag-OFF tenants get periodCount
// forced to baseCount and splitCourseCodes forced to [] regardless of what a
// stale payload carries (e.g. after the flag was turned back off) — the
// server never trusts a client/stored periodCount past what the tenant
// actually allows (docs/archive/multi-semester-structure-plan.md §2).
function sanitizeStructureFields(tenant, rawPeriodCount, rawSplitCourseCodes) {
  const planStructureRules = tenant?.rulesConfig?.planStructure || {};
  const multiSemesterOn = tenant?.featureFlags?.multiSemester === true;
  const periodCount = sanitizePeriodCount(multiSemesterOn ? rawPeriodCount : undefined, planStructureRules);
  const splitCourseCodes =
    multiSemesterOn && Array.isArray(rawSplitCourseCodes)
      ? [...new Set(rawSplitCourseCodes.filter((c) => typeof c === "string"))]
      : [];
  return { periodCount, splitCourseCodes };
}

// The intake offset belongs to the plan's OWNER, not the caller.
// `hydratePlanForAdvisor` coaches an admin about someone else's plan; reading
// the admin's own intake there would mis-place every course in the plan under
// review — the same reason the imported-progress read below is scoped by
// `planRow.userId`.
//
// A function, never a module-level variable: these modules run per-request in
// warm serverless instances, where module state leaks between users.
//
// Returns 0 whenever the tenant has intakeChoice off, so a flag-off tenant
// runs exactly today's arithmetic regardless of what the column carries.
//
// Exported for api/_lib/chatHandler.js, which assembles its own context and so
// never passes through the hydration bodies below, but must resolve the offset
// the same way. `tenant` needs only { id, featureFlags, rulesConfig }.
export async function resolveOwnerOffset(db, tenant, ownerUserId) {
  if (!tenant?.featureFlags?.intakeChoice || !ownerUserId) return 0;
  const [membership] = await db
    .select({ intake: schema.memberships.intake })
    .from(schema.memberships)
    .where(and(eq(schema.memberships.userId, ownerUserId), eq(schema.memberships.tenantId, tenant.id)))
    .limit(1);
  return ownerOffsetFor(tenant, membership?.intake);
}

// The same rule as resolveOwnerOffset for a caller that already read the
// owner's `memberships.intake` (the admin export-gate count loads every
// student's intake in one query).
export function ownerOffsetFor(tenant, intake) {
  if (!tenant?.featureFlags?.intakeChoice) return 0;
  return intakeOffset(tenant.rulesConfig, intake);
}

/**
 * @param {object} params
 * @param {object} params.req
 * @param {{id: string}|null} params.user
 * @param {string} params.planId
 * @returns {Promise<
 *   | { ok: true, tenantId: number, plan: Array, rulesConfig: object, allCourses: Array, intent: object }
 *   | { ok: false, status: number, error: string }
 * >}
 */
export async function hydratePlanForAgent({ req, user, planId }) {
  if (!user) return { ok: false, status: 401, error: "Sign-in required" };

  const tenant = await resolveTenant(req);
  if (!tenant) return { ok: false, status: 404, error: "Unknown tenant" };

  return hydratePlanRow({
    tenant,
    where: and(eq(schema.plans.id, planId), eq(schema.plans.tenantId, tenant.id), eq(schema.plans.userId, user.id)),
  });
}

/**
 * Admin/advisor variant of {@link hydratePlanForAgent}: the caller (an admin,
 * already gated by `requireAdmin`) is coaching a *student's* saved plan, so
 * the owner check is intentionally dropped — only the tenant scope remains.
 * `tenant` must already be resolved by the caller (no `req` here).
 *
 * @param {object} params
 * @param {{id: number, slug: string}} params.tenant
 * @param {string} params.planId
 */
export async function hydratePlanForAdvisor({ tenant, planId }) {
  return hydratePlanRow({
    tenant,
    where: and(eq(schema.plans.id, planId), eq(schema.plans.tenantId, tenant.id)),
  });
}

// The track / profile codes this tenant's catalogue actually defines, derived
// from the course rows already loaded for the request — no extra query, and it
// cannot drift from the codes isCompulsory() matches against, because it is
// built from the same arrays isCompulsory() reads.
function catalogueCodeSets(allCourses) {
  const tracks = new Set();
  const profiles = new Set();
  for (const course of allCourses) {
    for (const track of course.tracks || []) tracks.add(track);
    for (const profile of course.profiles || []) profiles.add(profile);
  }
  return { tracks, profiles };
}

// `trackCode` / `profileCode` decide, through isCompulsory(), whether a plan
// entry keeps its catalogue type or is flattened to "elective" — i.e. whether
// the repair simulation may remove it. isCompulsory() returns false for ANY
// code it does not recognise (validation.js:118 is a plain `includes`), so one
// unrecognised track silently marks every core course in the plan removable
// for that call, and the student gets advice that cannot pass the submission
// gate.
//
// Mode A takes both codes straight out of the request body; Mode B reads them
// off the saved row, which api/plans.js:149 stores with a length cap and no
// catalogue check. Neither is validated at the point of use, so do it here, in
// the one place both modes pass through: a code the catalogue does not define
// resolves to null rather than being carried forward.
//
// Null is the honest outcome, not a fallback — there is deliberately no
// "authoritative" source to substitute. `memberships.track_code` is forced to
// null for every student (admin/reports.js:194 sets it only for advisors, to
// scope their roster), and `plans_user_tenant_idx` is not unique, so a student
// may hold several plans and none of them is "the" one. The track is the
// student's own choice by design; what the server can insist on is that the
// choice names a track that exists.
//
// Validating here also keeps an arbitrary client string out of everything
// downstream that consumes intent: getServerRulesConfig's compulsory set, the
// retrieval query text, the prompt, and the trackCode column persisted with
// each suggestion (agentHandler.js:1271).
function sanitizeIntentCodes(intent, allCourses) {
  const { tracks, profiles } = catalogueCodeSets(allCourses);
  const known = (set, code) => (typeof code === "string" && set.has(code) ? code : null);
  return {
    trackCode: known(tracks, intent?.trackCode),
    profileCode: known(profiles, intent?.profileCode),
  };
}

export function reshapeCourseRows(courseRows) {
  return courseRows.map((c) => ({
    code: c.code,
    name: c.name,
    ec: Number(c.ec) || 0,
    quarters: (Array.isArray(c.quarters) ? c.quarters : [])
      .map(Number)
      .filter((quarter) => Number.isInteger(quarter) && quarter > 0),
    span: Number.isInteger(Number(c.span)) && Number(c.span) > 0 ? Number(c.span) : 1,
    tracks: c.tracksCodes,
    profiles: c.profileCodes,
    type: c.type,
    category: c.category || undefined,
    tags: c.tags,
    prereqs: c.prereqs,
    desc: c.desc,
    expectedKnowledge: c.expectedKnowledge,
    // Graduation-project placement floor (IDE spec S6). Omitted unless set, so
    // allowedPeriods and every other reader see today's shape on other tenants.
    ...(c.meta?.earliestPeriod ? { earliestPeriod: c.meta.earliestPeriod } : {}),
  }));
}

// The (code, tracks, replaces) triples getServerRulesConfig needs for the
// not_open_to_track successor exemption (IDE spec S8.5). Kept out of
// reshapeCourseRows on purpose: adding `replaces` to the plan's course objects
// would switch on the server's superseded_course check for TU Delft, a change
// to an existing tenant's AI context.
function equivalenceRows(courseRows) {
  return courseRows.map((c) => ({ code: c.code, tracks: c.tracksCodes, replaces: c.replaces }));
}

// Mode B's plan entries come from enrichPlanCourses, which carries neither
// `tracks` nor `meta`. Add the two facts the IDE checks read from the
// catalogue row (IDE spec S6, S8.5): earliestPeriod whenever the row has one,
// and tracks only for a track-scoped tenant (rules stamped with trackCode) or
// one with SPO module columns (rulesConfig.moduleColumns), so every other tenant's entries stay exactly as enrichPlanCourses built them.
// Custom and unknown codes keep the enriched row.
//
// displayType: the saved plan_courses value is NOT trusted as-is. After a
// track/profile change it can still say "core" for a course no longer
// compulsory (or "elective" for one that now is), and isCompulsoryEntry reads
// it first — so the coach pinned a different set than the browser, which
// re-derives on restore. Same rule as App's buildVariant: restoredDisplayType.
function withCatalogueFacts(course, catalogueByCode, trackScoped, trackCode, profileCode) {
  const row = course.type === "custom" ? null : catalogueByCode.get(course.code);
  if (!row) return course;
  return {
    ...course,
    ...(row.earliestPeriod ? { earliestPeriod: row.earliestPeriod } : {}),
    ...(trackScoped ? { tracks: row.tracks } : {}),
    displayType: restoredDisplayType(row, course.displayType, trackCode, profileCode),
  };
}

/**
 * Hydrate a browser-held live plan against authoritative tenant data.
 * The browser may choose placement and display metadata, but it never defines
 * course facts or degree rules.
 */
export async function hydrateLivePlanForAgent({
  req,
  user,
  plan,
  intent = {},
  periodCount: rawPeriodCount,
  splitCourseCodes: rawSplitCourseCodes,
}) {
  const db = getDb();
  const tenantId = await resolveTenantId(req, user);
  if (!tenantId) return { ok: false, status: 404, error: "Unknown tenant" };
  const tenantRows = await db
    .select(TENANT_COLUMNS)
    .from(schema.tenants)
    .where(eq(schema.tenants.id, tenantId))
    .limit(1);
  const tenant = tenantRows[0] || null;
  if (!tenant) return { ok: false, status: 404, error: "Unknown tenant" };

  const { periodCount, splitCourseCodes } = sanitizeStructureFields(tenant, rawPeriodCount, rawSplitCourseCodes);
  const splitSet = new Set(splitCourseCodes);
  // Here the caller IS the owner — this is the student's own live plan.
  const offset = await resolveOwnerOffset(db, tenant, user?.id);

  const courseRows = await db
    .select(COURSE_ROW_COLUMNS)
    .from(schema.courses)
    .where(eq(schema.courses.tenantId, tenant.id));
  const allCourses = reshapeCourseRows(courseRows);
  // Both codes arrive as free text in the request body — see sanitizeIntentCodes.
  // Everything below reads these, never `intent.trackCode` directly.
  const { trackCode, profileCode } = sanitizeIntentCodes(intent, allCourses);
  const byCode = new Map(allCourses.map((course) => [course.code, course]));
  const unknownCodes = [];
  const seenCodes = new Set();
  const authoritativePlan = [];

  for (const entry of plan || []) {
    const code = entry?.course?.code;
    const requestedQ = Number(entry.assignedQ);
    // Custom course (a module from another Master's programme, typed by the
    // student): there is no `courses` row to resolve — that is what makes it
    // custom — so it is NOT an unknown code. The saved-plan path already
    // handles this (enrichPlanCourses.js's customName branch); before this
    // branch existed, Mode A rejected it and every AI call from a plan
    // holding one 409'd with "Your course catalogue changed", permanently.
    //
    // Keyed on a well-formed sanitize result, not on displayType alone, so a
    // crafted entry claiming "custom" with no metadata behind it still falls
    // through to the unknown-code check rather than becoming a nameless 0-EC
    // course. Custom wins over a catalogue hit on the same code, matching
    // enrichPlanCourses.
    const custom = typeof code === "string" && code ? sanitizeCustomFields(entry) : null;
    if (custom && !seenCodes.has(code)) {
      seenCodes.add(code);
      // No allowedPeriods() remap: a custom course has no catalogue slot to be
      // congruent with, so its legal period is the one the student put it in,
      // clamped to the plan's length (same as the saved-plan path, which uses
      // the stored assignedQ as-is).
      const assignedQ = Number.isInteger(requestedQ) ? Math.min(Math.max(requestedQ, 1), periodCount) : 1;
      authoritativePlan.push({
        course: customCourseFrom(code, custom, assignedQ),
        assignedQ,
        displayType: "custom",
      });
      continue;
    }
    const course = byCode.get(code);
    if (!course || seenCodes.has(code)) {
      unknownCodes.push(code || "(missing course code)");
      continue;
    }
    seenCodes.add(code);
    // Thesis-split (planStructure.js's effectiveSpan): the entry's span
    // override affects which periods are legal (a split half needs its tail
    // to fit inside periodCount too), so allowedPeriods sees the overridden
    // span, not the catalogue's own.
    const isSplit = splitSet.has(code);
    const legalCourse = isSplit ? { ...course, span: 2 } : course;
    // Congruence-aware (planStructure.js "Placement rule"): legal iff the
    // period's catalogue slot is one this course is offered in AND it fits
    // inside periodCount — not the old raw `course.quarters.includes(q)`,
    // which only ever matched q in 1-4 and silently collapsed every
    // semester-5+ placement to the course's first offered slot on every AI
    // call. Only remap when actually illegal, to the nearest legal slot.
    const legalPeriods = allowedPeriods(legalCourse, periodCount, undefined, offset);
    const assignedQ =
      Number.isInteger(requestedQ) && legalPeriods.includes(requestedQ)
        ? requestedQ
        : nearestLegalPeriod(legalPeriods, requestedQ);
    authoritativePlan.push({
      course,
      assignedQ,
      // Per-STUDENT role, not the catalogue's absolute type: a course that is
      // core for another track is an ordinary elective in this plan, and
      // stamping it "core" here would make it non-removable in the repair
      // simulation — the AI call then fails closed with a 422. isCompulsory is
      // the same authority the compulsory backfill uses.
      // Mode B (hydratePlanRow) reads display_type off the saved row and is
      // already correct; do not copy this there.
      displayType: isCompulsory(course, trackCode, profileCode) ? course.type : "elective",
      ...(isSplit ? { spanOverride: 2 } : {}),
    });
  }
  if (unknownCodes.length > 0) {
    return {
      ok: false,
      status: 409,
      error: "Your course catalogue changed. Refresh before asking AI again.",
      unknownCodes,
    };
  }

  const rulesConfig = await getServerRulesConfig({
    tenant,
    trackCode,
    profileCode,
    allCourses,
    equivalenceCourses: equivalenceRows(courseRows),
  });

  return {
    ok: true,
    tenantId: tenant.id,
    plan: authoritativePlan,
    rulesConfig,
    allCourses,
    // The caller's other intent fields (interests/ambitions/skills/profession)
    // are free text by nature and pass through; the two CODES are overwritten
    // with the validated ones, so nothing downstream — prompt, retrieval query,
    // or the trackCode persisted with each suggestion — can see a code this
    // tenant's catalogue does not define.
    intent: { ...intent, trackCode, profileCode },
    // No completed-course source since the grade import was removed
    // (2026-09-23); the keys stay because the agent and admin callers read them.
    completedCredits: [],
    completedCodes: new Set(),
    periodCount,
    splitCourseCodes,
    offset,
  };
}

async function hydratePlanRow({ tenant, where }) {
  const db = getDb();
  const [planRow] = await db.select(PLAN_COLUMNS).from(schema.plans).where(where).limit(1);
  if (!planRow) return { ok: false, status: 404, error: "Plan not found" };

  const [planCourseRows, courseRows] = await Promise.all([
    db
      .select(PLAN_COURSE_COLUMNS)
      .from(schema.planCourses)
      .where(and(eq(schema.planCourses.planId, planRow.id), eq(schema.planCourses.variant, planRow.activeVariant))),
    db.select(COURSE_ROW_COLUMNS).from(schema.courses).where(eq(schema.courses.tenantId, tenant.id)),
  ]);

  const enriched = await enrichPlanCourses(planCourseRows, tenant.id);
  const assembled = await assembleSavedPlan({ tenant, planRow, enriched, courseRows });

  const intent = {
    trackCode: assembled.trackCode,
    profileCode: assembled.profileCode,
    interests: planRow.interests || "",
    ambitions: planRow.ambitions || "",
    skills: planRow.skills || "",
  };

  // The plan's OWNER, never the caller — see resolveOwnerOffset.
  const offset = await resolveOwnerOffset(db, tenant, planRow.userId);

  return {
    ok: true,
    tenantId: tenant.id,
    plan: assembled.plan,
    rulesConfig: assembled.rulesConfig,
    allCourses: assembled.allCourses,
    intent,
    completedCredits: [],
    completedCodes: new Set(),
    periodCount: assembled.periodCount,
    splitCourseCodes: assembled.splitCourseCodes,
    offset,
  };
}

/**
 * The DB-free core of a saved-plan hydration: turns one plan row plus its
 * already-enriched plan_courses rows into the plan / rulesConfig / periodCount
 * that runValidation takes. Shared by hydratePlanRow (one plan, AI coach) and
 * api/_lib/admin/exportGate.js (every current plan of a tenant, for the
 * admin "Plans blocked" count), so the two cannot rebuild a plan differently.
 *
 * @param {object} params
 * @param {object} params.tenant  full tenant row (rulesConfig, featureFlags)
 * @param {object} params.planRow  camelCase plans row (trackCode, profileCode, state)
 * @param {Array} params.enriched  enrichPlanCourses / enrichPlanCourseRows output
 * @param {Array} params.courseRows  camelCase courses rows for the tenant
 * @param {Array} [params.allCourses]  reshapeCourseRows(courseRows), when the caller already built it
 * @param {Map} [params.rulesConfigCache]  keyed by track|profile; one getServerRulesConfig per pair
 * @param {boolean} [params.carryTracks]  stamp every catalogue entry with its `tracks`, as the browser's
 *   catalogue objects are. The module-column checks (courseModuleColumn) read them. Without the
 *   flag, tracks are still carried for a track-scoped tenant and for one with SPO module columns.
 */
export async function assembleSavedPlan({
  tenant,
  planRow,
  enriched,
  courseRows,
  allCourses = reshapeCourseRows(courseRows),
  rulesConfigCache = null,
  carryTracks = false,
}) {
  // Multi-semester structure (docs/archive/multi-semester-structure-plan.md §2):
  // periodCount/splitCourseCodes live in the plan's `state` jsonb, not on
  // plan_courses rows — read + sanitize them here or a saved-plan AI call
  // (Mode B) silently reverts to the base 4-semester shape every time.
  const { periodCount, splitCourseCodes } = sanitizeStructureFields(
    tenant,
    planRow.state?.periodCount,
    planRow.state?.splitCourseCodes
  );
  const splitSet = new Set(splitCourseCodes);

  // Same validation as Mode A: api/plans.js:149 stores whatever the browser
  // sent, capped at 32 chars and never checked against the catalogue, so a
  // stale code (a track renamed or retired since the plan was saved) or a
  // hand-crafted one can sit in the column. See sanitizeIntentCodes.
  const { trackCode, profileCode } = sanitizeIntentCodes(planRow, allCourses);

  const rulesKey = `${trackCode}|${profileCode}`;
  let rulesConfig = rulesConfigCache?.get(rulesKey);
  if (!rulesConfig) {
    rulesConfig = await getServerRulesConfig({
      tenant,
      trackCode,
      profileCode,
      allCourses,
      equivalenceCourses: equivalenceRows(courseRows),
    });
    rulesConfigCache?.set(rulesKey, rulesConfig);
  }

  // Re-apply the thesis-split workload override (planStructure.js's
  // effectiveSpan) — the DB stores the plan's split CHOICE at the state
  // level, not per plan_courses row, so it has to be re-threaded onto the
  // matching entries here or the AI never sees the split.
  const catalogueByCode = new Map(allCourses.map((c) => [c.code, c]));
  // A tenant with SPO module columns (TUM) maps every mastermodule to its
  // column by course.tracks (courseModuleColumn). Without tracks each module
  // falls into the track-less FLEX column, so the coach, validate_plan and the
  // recovery tier all saw false column_low/column_high/column_deadline_missed.
  const trackScoped =
    carryTracks || rulesConfig.trackCode !== undefined || (rulesConfig.moduleColumns?.length ?? 0) > 0;
  const plan = enriched.map((course) => ({
    course: withCatalogueFacts(course, catalogueByCode, trackScoped, trackCode, profileCode),
    assignedQ: course.assignedQ,
    ...(splitSet.has(course.code) ? { spanOverride: 2 } : {}),
  }));

  return { plan, rulesConfig, allCourses, trackCode, profileCode, periodCount, splitCourseCodes };
}

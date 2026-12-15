// Tool schemas + implementations for the Phase 2 tool-calling agent
// (api/agent.js). Each tool wraps an existing deterministic function —
// nothing here is new logic except the thin glue.
//
// Tenant isolation: every impl receives `(input, ctx)`. `ctx` carries
// `tenantId`/`plan`/`rulesConfig`/`allCourses`/`intent`/`aiCourseStats`, all
// resolved server-side by api/agent.js BEFORE the model is called — `input`
// (the model-supplied tool arguments) only ever carries search/filter
// parameters (a course code, keywords, quarters), never plan or tenant data.
// A prompt-injected "fetch tenant 5's stats" has no input field that could
// reach another tenant: tools 1-4 are pure/in-memory over ctx.plan/ctx.allCourses,
// and tools 5-8 are DB-backed but always scoped to ctx.tenantId.
//
// Expected `ctx.allCourses` shape (richer than the Phase 1 chat.js payload,
// since search_courses needs `name`/`tags` to be useful):
//   { code, name, ec, quarters, span, type, category, prereqs, tags }
//
// `ctx.aiCourseStats` (optional): per-code community accept-rate stats from
// api/_lib/affinity.js's getCourseAcceptanceRates, as computed once by
// assembleContext.js — passed through so search_courses' relevance ranking
// (api/_lib/courseRetrieval.js) can apply the same small accept-rate boost
// the one-shot suggest prompt's ranking uses.

import { isInElectivePool, poolOptionsFrom } from "../../src/lib/coursePool.js";
import { catalogueSlotOf } from "../../src/lib/planStructure.js";
import { computePlanConstraints, getSubmissionGate, runValidation } from "../../src/lib/validation.js";
import { getCourseAcceptanceRates, getTopCoursesForKeywords } from "./affinity.js";
import { excludeDismissedIfNarrow, scoreCoursesForContext } from "./courseRetrieval.js";
import { getPeerElectives } from "./peerElectives.js";
import { getKnownPitfalls } from "./pitfalls.js";
import { categoryLabelFieldOf, columnFieldOf } from "./promptBlocks.js";

function planCodesOf(ctx) {
  return new Set((ctx.plan || []).map((p) => p?.course?.code).filter(Boolean));
}

// ── 1. validate_plan ──────────────────────────────────────────────────────────
const validatePlanSchema = {
  name: "validate_plan",
  description:
    "Validate the current plan against the programme rules. Returns blocking errors, advisory warnings, an EC summary, and prerequisite ordering violations.",
  parameters: { type: "object", properties: {} },
};
// Imported-progress reader helpers — `ctx.completedCredits` (passed-but-not-in-
// plan catalogue courses) and `ctx.completedCodes` (every code the student has
// already passed) are set by api/_lib/agentHandler.js's agentCtx from the same
// values assembleContext.js used to compute the HARD CONSTRAINTS block. Every
// tool that re-derives an EC number or a prerequisite verdict must read them,
// or it reports a different truth to the model than the system prompt does.
// Defaulted here (rather than assumed) so a bare ctx in a unit test still works.
function completedCreditsOf(ctx) {
  return Array.isArray(ctx.completedCredits) ? ctx.completedCredits : [];
}
function completedCodesOf(ctx) {
  return ctx.completedCodes instanceof Set ? ctx.completedCodes : new Set();
}

async function validatePlanImpl(_input, ctx) {
  const validation = runValidation(
    ctx.plan || [],
    ctx.rulesConfig || {},
    completedCreditsOf(ctx),
    completedCodesOf(ctx),
    ctx.periodCount || 4,
    // The plan OWNER's intake offset, already on ctx (agentHandler.js:392,417
    // set it from hydratePlan) and already read by search_courses' period
    // filter below. This call omitted it, so validate_plan reported a February
    // student's plan judged in a September student's column numbering — the
    // model was told about conflicts and period violations the student cannot
    // see, and missed ones they can. Live for any tenant with both
    // featureFlags.intakeChoice and the coach AI on, which today is tudelft.
    //
    // 0 for every autumn student and every flag-off tenant, so offset-0
    // behaviour — every eval fixture included — is byte-identical.
    ctx.offset || 0
  );
  // Prefer the real tenant flag when getServerRulesConfig has injected it
  // (Mode B — see api/_lib/rulesConfig.js's `rest.prereqsEnforced`), falling
  // back to the quarterLabel==="Sem" TUM-detection proxy already used one
  // function below (enforceTracks) for Mode A / any path that doesn't go
  // through getServerRulesConfig. Matches src/lib/tenantFlags.js's
  // client-side default (`!_isTUM`), so the AI's "blocked" verdict agrees
  // with the student-facing submit gate (src/hooks/useSubmissions.js) for
  // TUM's advisory-only prereq ordering.
  const blockPrereqOrdering =
    ctx.rulesConfig?.prereqsEnforced !== undefined
      ? ctx.rulesConfig.prereqsEnforced
      : ctx.rulesConfig?.quarterLabel !== "Sem";
  const gate = getSubmissionGate(validation, { blockPrereqOrdering });
  return { ...validation, gate };
}

// ── 2. compute_constraints ────────────────────────────────────────────────────
const computeConstraintsSchema = {
  name: "compute_constraints",
  description:
    "Get EC headroom, PPD/category/column gaps, and per-quarter capacity for the current plan, plus `blockedElectiveCodes` (electives whose prerequisites are not yet satisfied — do not suggest these), `safeToRemoveCodes` (plan entries that can be removed without breaking a prerequisite or a category/column minimum) and `swapRequiredCodes` (the subset of those that take the plan total below the minimum on their own: remove one only paired with an add that restores the total, naming that add in the removal's `swapFor`). All code lists are capped at 30; the matching *Count field gives the true total.",
  parameters: { type: "object", properties: {} },
};
// Two `removableEntries`/`electivesWithUnmetPrereqs` fields dominate
// computePlanConstraints' payload: both are catalogue-sized (on the TUM
// catalogue that is ~74 blocked electives plus every removable plan entry, each
// carrying name/category/column/dependency arrays). The model needs the CODES
// to reason, never the full objects — and the same codes are already spelled
// out in the system prompt's HARD CONSTRAINTS / REMOVAL CANDIDATES blocks. The
// raw object was re-serialised into the conversation on every hop and retained
// for all remaining hops, so it was paid for repeatedly. Project to codes and
// cap; everything the prompt's arithmetic depends on is kept verbatim.
const MAX_LISTED_CODES = 30;

async function computeConstraintsImpl(_input, ctx) {
  const hc = computePlanConstraints(
    ctx.plan || [],
    ctx.rulesConfig || {},
    ctx.allCourses || [],
    completedCreditsOf(ctx),
    completedCodesOf(ctx),
    ctx.periodCount || 4
  );
  const { removableEntries, electivesWithUnmetPrereqs, ...rest } = hc;
  const blocked = electivesWithUnmetPrereqs || [];
  const removable = (removableEntries || []).filter((e) => e.safeToRemove);
  // Removals become swaps: safe to offer, but only paired with an add.
  const swapRequired = removable.filter((e) => e.dropsTotalBelowMin);
  return {
    ...rest,
    blockedElectiveCodes: blocked.slice(0, MAX_LISTED_CODES).map((e) => e.code),
    blockedElectiveCount: blocked.length,
    safeToRemoveCodes: removable.slice(0, MAX_LISTED_CODES).map((e) => e.code),
    safeToRemoveCount: removable.length,
    swapRequiredCodes: swapRequired.slice(0, MAX_LISTED_CODES).map((e) => e.code),
    swapRequiredCount: swapRequired.length,
  };
}

// ── 3. check_prerequisites ────────────────────────────────────────────────────
const checkPrerequisitesSchema = {
  name: "check_prerequisites",
  description:
    "Check whether a specific course's prerequisites are satisfied and correctly ordered in the current plan. Works whether the course is already in the plan or just a candidate.",
  parameters: {
    type: "object",
    properties: { courseCode: { type: "string", description: "e.g. AE4234" } },
    required: ["courseCode"],
  },
};
async function checkPrerequisitesImpl({ courseCode }, ctx) {
  const allCourses = ctx.allCourses || [];
  const plan = ctx.plan || [];
  const planEntry = plan.find((p) => p.course.code === courseCode);
  const course = allCourses.find((c) => c.code === courseCode) || planEntry?.course;
  if (!course) return { error: `unknown course code: ${courseCode}` };
  // W3-2/H4b — the model explicitly named this code, so treat it as
  // "surfaced" the same as a search_courses result (see ctx.surfacedCodes'
  // doc comment on searchCoursesImpl below).
  ctx.surfacedCodes?.add(courseCode);

  const placement = {};
  plan.forEach((p) => {
    placement[p.course.code] = p.assignedQ;
  });

  const prereqs = course.prereqs || [];
  const completed = completedCodesOf(ctx);
  const issues = [];
  const satisfiedByCompletedCredit = [];
  for (const req of prereqs) {
    // A prerequisite the student has already PASSED is satisfied no matter
    // where (or whether) it sits in the plan — this is exactly how
    // src/lib/validation.js and api/_lib/suggestionVerifier.js's
    // findPrereqViolatingAdds treat it. Without this the tool answered
    // "missing from plan" for a course the system prompt had deliberately
    // left OFF its "Do NOT suggest (prerequisites not yet in the plan)" list,
    // so the model was told two different things about the same course.
    if (completed.has(req)) {
      satisfiedByCompletedCredit.push(req);
      continue;
    }
    if (placement[req] === undefined) {
      issues.push(`${req}: missing from plan`);
    } else if (planEntry && placement[req] >= planEntry.assignedQ) {
      issues.push(`${req}: scheduled in the same quarter or later — must come earlier`);
    }
  }
  return {
    courseCode,
    prereqs,
    inPlan: !!planEntry,
    satisfied: issues.length === 0,
    issues,
    ...(satisfiedByCompletedCredit.length > 0 ? { satisfiedByCompletedCredit } : {}),
    // Not a prereq, not blocking — a soft-guidance tenant (e.g. TUM) records a
    // recommended predecessor here even when `prereqs` itself is empty (see
    // assembleContext.js's matching "Some electives below carry
    // `expectedKnowledge`" line).
    ...(course.expectedKnowledge ? { expectedKnowledge: course.expectedKnowledge } : {}),
  };
}

// ── 4. search_courses ─────────────────────────────────────────────────────────
// Cap on how many ranked courses one search_courses call returns. Every result
// is re-serialised into the conversation and retained for the rest of the run,
// so this is paid once per remaining hop; 24 ranked candidates is already far
// more than any single suggestion set needs.
const SEARCH_RESULT_LIMIT = 24;

const searchCoursesSchema = {
  name: "search_courses",
  description:
    "Find catalogue electives this student is eligible for, ranked by relevance to their interests (tag/name/description overlap plus a small community accept-rate signal). Already-planned and already-passed courses are excluded. With no `quarters` argument the search is limited to the periods that still need EC. Returns code, name, ec, quarters, span, category, prereqs, tags, expectedKnowledge (recommended prior knowledge, not enforced, present only when the catalogue records one) — plus `total`, the number of matches before the result cap.",
  parameters: {
    type: "object",
    properties: {
      keywords: { type: "array", items: { type: "string" }, description: "Matched against course name/code/tags" },
      quarters: {
        type: "array",
        items: { type: "integer" },
        description:
          "Only courses offered in one of these quarters. Omit to search the periods that still need EC, which is what you normally want.",
      },
      excludeInPlan: { type: "boolean", description: "Default true — drop courses already in the plan" },
    },
  },
};
async function searchCoursesImpl({ keywords, quarters, excludeInPlan } = {}, ctx) {
  const planCodes = planCodesOf(ctx);
  // P0 — never surface an elective outside this student's track/profile (real
  // user complaint, docs/ideas_from_feedbacks.txt:3). TUM-like tenants
  // (quarterLabel "Sem") reuse tracks[] for SPO column mapping and have no
  // student-chosen track, so the track axis is skipped there; profile still
  // applies. See src/lib/coursePool.js's isInElectivePool.
  const eligOpts = poolOptionsFrom(
    ctx.rulesConfig,
    ctx.intent?.trackCode,
    ctx.intent?.profileCode,
    ctx.rulesConfig?.borrowedElectives
  );
  const completed = completedCodesOf(ctx);
  let results = (ctx.allCourses || []).filter((c) => isInElectivePool(c, eligOpts));
  if (excludeInPlan !== false) results = results.filter((c) => !planCodes.has(c.code));
  // §8 amendment 5 — a course the student has already PASSED must never be
  // offered back as a new suggestion; they already hold the credit, and adding
  // it would double-count its EC into every category/column bucket.
  // assembleContext.js's availableElectives has always applied this filter; the
  // agent path reaches the catalogue only through this tool, so without the
  // same filter here the default student-facing path could re-offer a passed
  // course while the one-shot fallback could not.
  if (completed.size > 0) results = results.filter((c) => !completed.has(c.code));
  // Period narrowing: honour an explicit `quarters` argument, otherwise fall
  // back to the periods that still need EC (ctx.lightQuarters, computed by
  // api/_lib/agentHandler.js from the same computeLightQuarters
  // assembleContext.js uses to narrow its own pool). Previously an unfiltered
  // call could return electives offered ONLY in periods already at their floor
  // — courses the one-shot path deliberately hides, and which the placement
  // step downstream then has to squeeze into a period with no headroom.
  const periodFilter =
    Array.isArray(quarters) && quarters.length > 0
      ? quarters
      : Array.isArray(ctx.lightQuarters) && ctx.lightQuarters.length > 0
        ? ctx.lightQuarters
        : null;
  if (periodFilter) {
    // periodFilter carries PERIOD NUMBERS (1..n on a multi-semester plan —
    // ctx.lightQuarters can include e.g. 5-8), while course.quarters is
    // always the catalogue's fixed 1-4 slot numbering. Map through
    // catalogueSlotOf before comparing, or a period past 4 never matches any
    // course (docs/archive/multi-semester-structure-plan.md "Placement rule").
    // The student's intake offset comes from the per-request tool context
    // (ctx), never from module scope — this runs in a warm serverless instance
    // where module state leaks between users. 0 is autumn, today's behaviour.
    const catalogueSlots = new Set(periodFilter.map((p) => catalogueSlotOf(p, undefined, ctx.offset || 0)));
    results = results.filter((c) => (c.quarters || []).some((q) => catalogueSlots.has(q)));
  }
  if (Array.isArray(keywords) && keywords.length > 0) {
    const kws = keywords.map((k) => String(k).toLowerCase());
    results = results.filter((c) => {
      const hay = [c.name, c.code, ...(c.tags || [])].join(" ").toLowerCase();
      return kws.some((k) => hay.includes(k));
    });
  }
  // Rank unconditionally (api/_lib/courseRetrieval.js — tag/name/description-
  // weighted overlap + a small community accept-rate boost), not only when the
  // model happened to pass keywords. A no-keyword call used to return the first
  // 30 courses in raw catalogue order with no accept-rate signal and with this
  // student's dismissed courses still in the list — an arbitrary slice
  // presented to the model as "ranked by relevance". With no keywords the
  // student's own interests/ambitions (ctx.intent.keywords) are the query, and
  // scoreCoursesForContext's cold-start branch ranks by accept-rate when even
  // that yields no lexical signal.
  // H5 — the same retrieval penalty + narrow-pool hard-exclude the one-shot
  // suggest prompt applies (assembleContext.js's buildSuggestionPrompt),
  // scoped to this agent run's ctx.dismissedCodes (agentHandler.js's agentCtx —
  // this student's server-recorded dismissals union any Plan B excludeCodes).
  const queryText = [...(Array.isArray(keywords) ? keywords : []), ...(ctx.intent?.keywords || [])].join(" ");
  const scored = scoreCoursesForContext(results, queryText, {
    aiCourseStats: ctx.aiCourseStats,
    dismissedCodes: ctx.dismissedCodes,
  });
  results = excludeDismissedIfNarrow(scored, ctx.dismissedCodes, scored.length).map((r) => r.course);
  const returned = results.slice(0, SEARCH_RESULT_LIMIT);
  // W3-2/H4b — `ctx.surfacedCodes` (a Set, initialised once per agent run by
  // api/agent.js) accumulates every code this tool actually showed the
  // model. api/agent.js uses it purely as an instrumentation/poolMiss signal
  // for now (see its doc comment on why this doesn't yet hard-narrow
  // verifySuggestions' catalogue pool) — optional-chained so callers/tests
  // that don't set it up (e.g. a bare ctx in a unit test) are unaffected.
  for (const c of returned) ctx.surfacedCodes?.add(c.code);
  return {
    total: results.length,
    courses: returned.map((c) => ({
      code: c.code,
      name: c.name,
      ec: c.ec,
      quarters: c.quarters,
      // `span` (how many consecutive periods the course runs over) is what
      // turns `ec` into a per-period load. Without it the model reads a 12 EC
      // / span-2 course as 12 EC landing in one quarter and either wrongly
      // rejects it against the per-quarter ceiling the system prompt states or
      // overfills the following quarter. The one-shot path has always rendered
      // it (assembleContext.js's buildSuggestionPrompt).
      span: c.span,
      category: c.category,
      // Requirement name for an internal category key (promptBlocks.js
      // categoryLabelFieldOf) — same field the candidate list carries.
      ...categoryLabelFieldOf(c, ctx.rulesConfig?.categoryMinimums),
      // SPO module column (TUM's pillars), so the model can tell which course
      // closes a "<column> needs N more EC" gap. Absent on tenants without columns.
      ...columnFieldOf(c, ctx.rulesConfig?.moduleColumns),
      prereqs: c.prereqs || [],
      // Same 6-tag cap the one-shot listing uses — tags are the highest-weighted
      // ranking signal, so showing them lets the model see WHY a course ranked
      // instead of re-judging relevance from the name alone.
      tags: (c.tags || []).slice(0, 6),
      // See assembleContext.js's renderElectiveEntries — same field, same
      // "advisory, not a prereq" framing, omitted when the catalogue has none.
      ...(c.expectedKnowledge ? { expectedKnowledge: c.expectedKnowledge } : {}),
    })),
  };
}

// ── 5. get_peer_recommendations ───────────────────────────────────────────────
const getPeerRecommendationsSchema = {
  name: "get_peer_recommendations",
  description: "Most popular electives among students in the same track + profile (privacy floor: ≥3 students).",
  parameters: { type: "object", properties: {} },
};
async function getPeerRecommendationsImpl(_input, ctx) {
  if (!ctx.tenantId || !ctx.intent?.trackCode) return { courses: [] };
  const courses = await getPeerElectives(ctx.tenantId, ctx.intent.trackCode, ctx.intent.profileCode || null);
  for (const c of courses) ctx.surfacedCodes?.add(c.courseCode);
  return { courses };
}

// ── 6. get_affinity_recommendations ───────────────────────────────────────────
// Register OPEN-33 stop-gap: the query is ALWAYS the caller's own intent
// keywords. A model-chosen list let one coach run probe "which courses did
// students who typed word X pick", with no minimum group size behind it, so
// the argument is gone from the schema and ignored if the model sends it
// anyway. The admin tool of the same name (adminTools.js) is unchanged.
const getAffinityRecommendationsSchema = {
  name: "get_affinity_recommendations",
  description: "Courses historically chosen + AI-accepted by students who share this student's interests.",
  parameters: { type: "object", properties: {} },
};
async function getAffinityRecommendationsImpl(_input, ctx) {
  const kws = ctx.intent?.keywords || [];
  if (!ctx.tenantId || kws.length === 0) return { courses: [] };
  const courses = await getTopCoursesForKeywords(ctx.tenantId, kws, 8);
  for (const c of courses) ctx.surfacedCodes?.add(c.courseCode);
  return { courses };
}

// ── 7. get_known_pitfalls ─────────────────────────────────────────────────────
const getKnownPitfallsSchema = {
  name: "get_known_pitfalls",
  description:
    "Common mistakes at this programme: prerequisite conflicts, omitted compulsory courses, overloaded programme terms. A programme term is the position in a student's own degree (their first, second, third term of study), not a calendar term.",
  parameters: { type: "object", properties: {} },
};
async function getKnownPitfallsImpl(_input, ctx) {
  if (!ctx.tenantId) return { sampleSize: 0, prerequisiteConflicts: [], missingCompulsory: [], overloadedQuarters: [] };
  return getKnownPitfalls(ctx.tenantId, {
    trackCode: ctx.intent?.trackCode || null,
    profileCode: ctx.intent?.profileCode || null,
  });
}

// ── 8. get_acceptance_rates ───────────────────────────────────────────────────
const getAcceptanceRatesSchema = {
  name: "get_acceptance_rates",
  description: "Community acceptance rate (suggested vs. kept) for a set of course codes.",
  parameters: {
    type: "object",
    properties: { codes: { type: "array", items: { type: "string" } } },
    required: ["codes"],
  },
};
// Register OPEN-33 stop-gap: rows built from fewer than this many records are
// withheld. sampleSize counts suggestion records (one per save), not distinct
// students, so this is a partial floor only — a distinct-student floor needs a
// schema change. Applied here, not in getCourseAcceptanceRates, so the admin
// tool and the suggestion-card badges that share that function are unchanged.
const STUDENT_ACCEPTANCE_MIN_SAMPLE = 3;
async function getAcceptanceRatesImpl({ codes } = {}, ctx) {
  if (!ctx.tenantId || !Array.isArray(codes) || codes.length === 0) return {};
  const rates = await getCourseAcceptanceRates(ctx.tenantId, codes);
  return Object.fromEntries(
    Object.entries(rates || {}).filter(([, r]) => (r?.sampleSize ?? 0) >= STUDENT_ACCEPTANCE_MIN_SAMPLE)
  );
}

// ── Registry ───────────────────────────────────────────────────────────────────

export const ALL_AGENT_TOOLS = [
  { schema: validatePlanSchema, impl: validatePlanImpl },
  { schema: computeConstraintsSchema, impl: computeConstraintsImpl },
  { schema: checkPrerequisitesSchema, impl: checkPrerequisitesImpl },
  { schema: searchCoursesSchema, impl: searchCoursesImpl },
  { schema: getPeerRecommendationsSchema, impl: getPeerRecommendationsImpl },
  { schema: getAffinityRecommendationsSchema, impl: getAffinityRecommendationsImpl },
  { schema: getKnownPitfallsSchema, impl: getKnownPitfallsImpl },
  { schema: getAcceptanceRatesSchema, impl: getAcceptanceRatesImpl },
];

/**
 * Build the `{tools, toolImpls}` pair runAgent() expects, restricted to a
 * subset of tool names, from an arbitrary `{schema, impl}` registry. Shared
 * by pickTools() below and api/_lib/professionTools.js's
 * pickProfessionTools(), so both agents' tool-selection logic stays identical
 * without professionTools.js reaching into this module's private state.
 *
 * @param {Array<{schema: object, impl: Function}>} toolList
 * @param {string[]} names
 */
export function pickFrom(toolList, names) {
  const allowed = new Set(names);
  const picked = toolList.filter((t) => allowed.has(t.schema.name));
  return {
    tools: picked.map((t) => t.schema),
    toolImpls: Object.fromEntries(picked.map((t) => [t.schema.name, t.impl])),
  };
}

/**
 * Build the `{tools, toolImpls}` pair runAgent() expects, restricted to a
 * subset of tool names. Lets api/agent.js give the cheap Suggestion agent a
 * smaller toolset (since assembleContext already front-loads affinity/
 * pitfalls/peers into the system prompt) and the Plan-coach agent the full set.
 *
 * @param {string[]} names
 */
export function pickTools(names) {
  return pickFrom(ALL_AGENT_TOOLS, names);
}

// Suggest mode deliberately does NOT get compute_constraints. Its entire return
// value is already rendered into the suggest system prompt by
// assembleContext.js's contextToPromptBlocks — total EC and target band, EC
// still needed, PPD/category/column gaps, per-period headroom, the
// prerequisite-blocked codes, and the safe removal candidates — so calling it
// buys the model nothing and costs a full round-trip plus a tool result that is
// then re-serialised into every remaining hop. Observed in a live run: the model
// called it, learned nothing new, and returned an empty turn. Coach keeps it:
// coach answers open questions about a plan ("why is this blocked?"), where
// pulling the numbers on demand is the point.
export const SUGGESTION_TOOL_NAMES = ["search_courses", "check_prerequisites"];
export const COACH_TOOL_NAMES = ALL_AGENT_TOOLS.map((t) => t.schema.name);

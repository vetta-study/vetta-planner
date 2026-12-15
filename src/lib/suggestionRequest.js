// Pure request-building for the "Ask AI" suggestion flow.
//
// Extracted verbatim from usePlanAI.js's _askAIStart, which had grown to ~560
// lines by carrying all of this inline. Nothing here touches React state or the
// network: given the plan/catalogue/rules/intent it returns the derived bag
// (_askAIStart destructures it) that both the outgoing /api/agent payload and
// the client-side deterministic fallback/reconciliation read from.
//
// Keeping it pure is the point — the elective-eligibility gate, the
// light-quarter scoping, the EC band and the removal plan are the parts that
// decide what the model may see, and they are now directly testable without
// rendering the hook or stubbing a transport.

import { isInElectivePool, poolOptionsFrom } from "./coursePool.js";
import { isAtEcCeiling } from "./planConstraints.js";
import { catalogueSlotOf, withSpanOverrides } from "./planStructure.js";
import { computeRemovalPlan } from "./removalPlan.js";
import { GENERIC_RULES_DEFAULTS } from "./rulesDefaults.js";
import {
  computeCategoryTargets,
  computeEcTarget,
  computeLightQuarters,
  computePlanConstraints,
  computeSuggestionFloorDeficit,
  tokenizeInterests,
} from "./validation.js";

// Stable fingerprint of everything a suggestion answer was computed against.
// Exists to detect STUDENT EDITS between sending a request and applying its
// answer — it is not prompt input, so it deliberately reads the raw intent
// fields (never the prompt-shaped ones: buildSuggestionRequest blanks
// `ambitions` in the outgoing intent when a profession is selected, and
// comparing that against the live raw value would report a phantom edit on
// every call).
export function planRequestSignature(plan, track, profile, context = {}) {
  const placements = (plan || [])
    .map((entry) => `${entry?.course?.code || ""}:${Number(entry?.assignedQ) || 0}`)
    .sort();
  const profession = context.profession
    ? {
        name: context.profession.name || "",
        desc: context.profession.desc || "",
        skills: context.profession.skills || [],
      }
    : null;
  return JSON.stringify({
    placements,
    track: track || "",
    profile: profile || "",
    ambitions: context.ambitions || "",
    ambitionDetail: context.ambitionDetail || "",
    skills: context.skills || "",
    profession,
    request: context.request || "",
    targetCategories: [...(context.targetCategories || [])].sort(),
  });
}

/**
 * Build everything a suggestion request needs from live planner state.
 *
 * @param {object} o
 * @param {Array} o.basePlan          plan the request is computed against (Plan A, Plan B, or an override)
 * @param {string} o.activeTrack      resolved track code (override > plan-B track > track)
 * @param {string} o.activeProfile    resolved profile code, same precedence
 * @param {Array} o.allCourses        live catalogue (`C`)
 * @param {object} o.tracks           live `TRACKS` map (display names only)
 * @param {object} o.rulesConfig      tenant rules config (already resolved — no getter)
 * @param {string} o.extra            student's free-text request, "" when none
 * @param {string[]} o.targetCategories category scope for "Ask AI to fix", [] when none
 * @param {object} o.intent           {skills, ambitions, ambitionDetail, profession}
 * @param {number} [o.periodCount=4]  plan-level semester count (planStructure.js) — threaded into
 *                                    computePlanConstraints so an 8-semester plan's headroom/EC math
 *                                    isn't silently computed against the default 4-period window.
 * @param {string[]} [o.splitCourseCodes] thesis-split course codes (planStructure.js's
 *                                    withSpanOverrides) — covers the gap between toggling a split and
 *                                    the next restructure re-stamping entry.spanOverride from it.
 * @returns {object} derived request bag
 */
export function buildSuggestionRequest(o) {
  const {
    activeTrack,
    activeProfile,
    allCourses,
    tracks,
    rulesConfig,
    extra,
    targetCategories = [],
    intent = {},
    periodCount = 4,
    splitCourseCodes = [],
    // The student's intake offset (0 = autumn = today's behaviour). Always an
    // explicit argument — never module state; this module is also read by the
    // server-side pipeline.
    offset = 0,
    // Borrowed electives: a course compulsory for another track is selectable
    // here. Always an explicit argument for the same reason as `offset` — the
    // client reads it from tenantFlags and the server from rulesConfig, and
    // defaulting it to false is what keeps every other tenant unchanged.
    borrowedElectives = false,
  } = o;
  // Boundary normalization (planStructure.js's withSpanOverrides) — see
  // validation.js's identical comment. Normalized once here so every EC/
  // workload read below (computePlanConstraints AND the ctxPlan sent to the
  // server) sees the same corrected course.span.
  const basePlan = withSpanOverrides(o.basePlan, splitCourseCodes);

  // P0 — never let the AI see (or the fallback resolve) an elective tagged to
  // a track/profile this student isn't on (real user complaint,
  // docs/ideas_from_feedbacks.txt:3). TUM-like tenants (quarterLabel "Sem")
  // reuse tracks[] for SPO column mapping and have no student-chosen track,
  // so the track axis is skipped there; the profile axis still applies.
  const eligOpts = poolOptionsFrom(rulesConfig, activeTrack, activeProfile, borrowedElectives);
  const av = allCourses.filter((c) => isInElectivePool(c, eligOpts) && !basePlan.find((p) => p.course.code === c.code));
  // HARD CONSTRAINTS — deterministic, computed client-side. Tells the AI the
  // EC headroom, PPD gap, still-missing compulsory codes and which available
  // electives have unmet prereqs, so it only suggests courses that actually fit.
  const hc = computePlanConstraints(basePlan, rulesConfig, allCourses, [], new Set(), periodCount);
  // Quarter numbers (not display strings) that actually need filling — the
  // SAME shared function the server scopes its own elective pool and the
  // agent's search_courses tool with, so client and server can't drift. The
  // period-targeting heuristics it reads live in tenant config
  // (rulesConfig.aiHeuristics), not in hardcoded per-tenant branches. The
  // display-string rendering ("Light quarters: Q1 (5.0 EC)") happens
  // server-side in assembleContext.js's buildSuggestionPrelude.
  const lightQNums = computeLightQuarters(hc, rulesConfig);
  // Remaining numeric heuristic read directly here (computeLightQuarters does
  // its own merge for the period-targeting half): the EC-band buffer, which
  // also lives in tenant config rather than in per-tenant branches.
  const aiH = { ...GENERIC_RULES_DEFAULTS.aiHeuristics, ...(rulesConfig.aiHeuristics || {}) };
  // When the student has no specific freeform request, restrict the elective
  // pool to courses that can go in the light quarters. This is the primary
  // guard: the AI literally cannot see courses that would only fill already-
  // full quarters. When extra is set (student asked for something specific)
  // keep the full pool so their request can be honoured.
  // lightQNums are PERIOD numbers (1..n) while course.quarters are catalogue
  // SLOTS (1..4) — fold each light period onto its slot (catalogueSlotOf, the
  // congruence rule hydratePlan.js remaps placements with) before comparing,
  // or at n>4 a light Sem 5 (slot 1) matches nothing and the pool collapses.
  // At n=4 the fold is the identity, so flag-off behavior is byte-identical.
  const lightSlots = new Set(lightQNums.map((s) => catalogueSlotOf(s, undefined, offset)));
  let avFiltered =
    !extra && lightQNums.length > 0 ? av.filter((c) => (c.quarters || []).some((q) => lightSlots.has(q))) : av;
  // Category-scoped fixes (e.g. TUM's per-category EC minimums) narrow the
  // pool further, regardless of `extra` — sending the model the full 500+
  // course catalogue to fix one deficient category buries the relevant
  // courses in noise and the AI comes back with no usable suggestions.
  if (targetCategories.length > 0) {
    avFiltered = avFiltered.filter((c) => targetCategories.indexOf(c.category) >= 0);
  }
  // EC-sum target for the suggested set (replaces a fixed course count): the
  // AI should pick as many or as few courses as it takes for their combined
  // EC to land in [n, n+8], where n is the EC actually still needed — a
  // fixed count over/under-shoots depending on course size (see TUM, whose
  // 5 EC modules made a flat "10-14 courses" instruction overshoot).
  // Whole-plan ecRemainingToMin (hc.ecRemainingToMin) is 0 whenever the
  // aggregate 4-quarter total already clears the minimum — even when one
  // specific quarter is still light, or a category/column minimum is still
  // deficient. computeSuggestionFloorDeficit (src/lib/validation.js) widens
  // the floor to whichever deficit is largest — the SAME shared function
  // api/_lib/assembleContext.js's computeSuggestionEcTarget calls, so the
  // client mirror can never drift from the server prompt.
  const overrideMin = computeSuggestionFloorDeficit(hc, rulesConfig, { targetCategories });
  const ecTarget = computeEcTarget(hc, {
    targetCategories,
    overrideMin,
    buffer: aiH.ecBandBufferEc,
  });
  // Per-category EC targets (always computed, not just for the category-scoped
  // "Ask AI to fix" flow) — lets the deterministic picker and the reconciliation
  // pass spread suggestions across every deficient category instead of letting
  // one (e.g. "key skills", min 2 EC) absorb the whole EC band while a sibling
  // (e.g. "supplementary modules", min 9 EC) stays untouched.
  const categoryTargets = computeCategoryTargets(hc);
  // Overload/over-max is a removal problem, not an add problem.
  // computeRemovalPlan (src/lib/validation.js) is the single source of
  // truth for "what to remove" — safety-filtered (never compulsory, never a
  // course another in-plan course depends on, never one that would drop a
  // sibling category/the total below its own minimum) and ranked by least-
  // aligned-with-the-student's-interests first, so a request like "fix this
  // overloaded semester" proposes a surgical minimal removal instead of
  // just piling on more courses. Mirrors api/_lib/assembleContext.js's
  // contextToPromptBlocks exactly, so the agent and the deterministic safety
  // logic never disagree on what's removable.
  const removalPlan = computeRemovalPlan(hc, {
    interestKeywords: tokenizeInterests(intent.skills, intent.ambitions, intent.ambitionDetail),
    // Activates computeRemovalPlan's guarantee pass: total-scope picks are
    // proven against runValidation before they ever become fallback cards.
    // periodCount keeps that re-validation on the same n-period window `hc`
    // itself was computed against.
    plan: basePlan,
    rulesConfig,
    periodCount,
  });
  // Structured context sent to the server (api/_lib/assembleContext.js
  // builds 100% of the prompt text from these fields — see
  // buildSuggestionPrompt/buildSuggestionPrelude/buildAgentTaskMessage).
  // Trimmed to the fields computePlanConstraints/runValidation actually need,
  // to keep the request payload small — but `name`/`tags` are kept because
  // the agent's search_courses tool (api/_lib/agentTools.js) keyword-matches
  // against them; without them every keyword search comes back empty and the
  // agent reports no courses.
  const ctxPlan = basePlan.map((p) => ({
    course: {
      code: p.course.code,
      ec: p.course.ec,
      quarters: p.course.quarters,
      span: p.course.span,
      category: p.course.category,
      type: p.course.type,
      prereqs: p.course.prereqs,
    },
    assignedQ: p.assignedQ,
    displayType: p.displayType,
    // A custom course is the one entry whose facts exist NOWHERE but here —
    // it has no row in the tenant `courses` table, so the server cannot look
    // its name or EC up the way it does for every other entry. The trim above
    // drops `name`, and hydratePlan's sanitizer treats a nameless "custom"
    // entry as unusable metadata, so without these three fields the server
    // could not tell a custom course from a code that no longer exists and
    // failed the whole AI request closed with "Your course catalogue
    // changed" — permanently, for any student who added one.
    ...(p.displayType === "custom"
      ? { customName: p.course.name, customEc: p.course.ec, customSpan: p.course.span }
      : {}),
  }));
  const selProf = intent.profession || null;
  const ctxIntent = {
    trackCode: activeTrack,
    profileCode: activeProfile,
    // Blanked when a profession is selected — the server prelude renders the
    // profession block instead. (planRequestSignature deliberately does NOT
    // read this; see its doc comment.)
    ambitions: selProf ? "" : intent.ambitions || "",
    skills: intent.skills || "",
    // Display names + rich career-ambition data, structured (not prose) —
    // api/_lib/assembleContext.js's buildSuggestionPrelude renders these
    // into the "Track/Pillar: …", "Career target: …" prompt lines server-side.
    trackName: tracks[activeTrack]?.name || "",
    profileName: tracks[activeTrack]?.profiles?.[activeProfile] || "",
    ambitionDetail: intent.ambitionDetail || "",
    profession: selProf ? { name: selProf.name, desc: selProf.desc, skills: selProf.skills } : null,
  };

  return {
    eligOpts,
    av,
    avFiltered,
    lightQNums,
    hc,
    ecTarget,
    categoryTargets,
    removalPlan,
    overloadedQuarters: (hc.quarterHeadroom || []).filter((q) => q.overBy > 0),
    overMaxCategories: (hc.categoryHeadroom || []).filter((c) => c.ecOverMax > 0),
    // Whole-plan total over the hard max (total_ec_high) — the third removal
    // scenario, invisible to the fallback trigger without this.
    totalOverHardMax: (hc.ecOverHardMax || 0) > 0,
    // No room to add anything and nothing to remove: an add-only call can only
    // fail with total_ec_high (see planConstraints.js's isAtEcCeiling).
    atEcCeiling: isAtEcCeiling(hc, ecTarget),
    ctxPlan,
    ctxIntent,
  };
}

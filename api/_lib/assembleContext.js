// Server-side context-assembly layer for the AI coach/suggestion endpoints.
//
// One job: given a plan + tenant rules + tenant catalogue + student intent,
// merge every existing deterministic signal into a single structured object,
// and render it into the prompt blocks Claude receives. No LLM calls here —
// pure assembly over functions that already exist (validation, affinity,
// pitfalls, peer popularity, and — for advisors — coordinator stats).
//
// Replaces the prompt-building that used to be split across the browser
// (src/App.jsx askAI(), the `_hcBlock` string) and the server (api/chat.js's
// inline HISTORICAL CONTEXT / KNOWN PITFALLS injection): one source of truth,
// authoritative because it's computed server-side from the same plan data the
// client used to build into the same numbers — but now the model sees them
// as a single coherent `system` prompt instead of duplicated prose.

import { getDb } from "../../db/client.js";
import { isInElectivePool, poolOptionsFrom } from "../../src/lib/coursePool.js";
import { catalogueSlotOf } from "../../src/lib/planStructure.js";
import {
  computeLightQuarters,
  computePlanConstraints,
  getSubmissionGate,
  runValidation,
} from "../../src/lib/validation.js";
import { getCourseAcceptanceRates, getTopCoursesForKeywords } from "./affinity.js";
import { getAuthoritativeCodeSet } from "./authoritativeCourseCodes.js";
import { getDismissedCourseCodes } from "./dismissedCourses.js";
import { extractKeywords } from "./keywords.js";
import { getPeerElectives } from "./peerElectives.js";
import { getKnownPitfalls } from "./pitfalls.js";

// Stamped onto every ai_call event (api/agent.js, api/chat.js) and the
// suggestion response itself so quality metrics can be sliced/joined by
// which prompt version produced them (see C4 in the AI premium audit —
// nothing about prompt quality was previously measurable). Bump whenever a
// change to this file's rendered prompt text ships, alongside the existing
// SUGGEST_CACHE_VERSION bump in api/agent.js/api/chat.js.
// p2: multi-semester structure (docs/archive/multi-semester-structure-plan.md)
// — the TUM narrative in buildSuggestionPrompt's user turn is now
// periodCount-aware (buildTumStructureNarrative). n=4/flag-OFF output is
// byte-identical to p1; only an n>4 plan's prompt text actually changes.
// p3: tudelft-ide (IDE spec S10) — codePrefix from rulesConfig.aiHeuristics,
// the non-TUM EC band and pitfalls cap from the tenant rules, and a PLAN
// STRUCTURE block for an unstretched plan with periodsPerYear set. Every
// existing tenant's prompt text is byte-identical to p2
// (tests/ai-prompt-zero-change.test.js); only an IDE prompt changes.
// p4: REASONING_VOICE_INSTRUCTION (promptBlocks.js) — second-person,
// course-named, non-overclaiming "reasoning"/"reason" on suggest and coach,
// formal "Sie" in German, few-shot examples rewritten to match. Changes every
// tenant's prompt, so tests/fixtures/ai-prompt-hashes.json was re-recorded.
// p5: tenant period vocabulary (buildPeriodVocabularyInstruction, few-shot and
// pitfalls named "Sem N" on TUM), `categoryLabel` on rendered electives with an
// own-category rule for reasons, and "you only suggest" (both languages) in
// REASONING_VOICE_INSTRUCTION. Changes every tenant's prompt; fixture re-recorded.
export const PROMPT_VERSION = "p5";

/**
 * @param {object} params
 * @param {number|null} params.tenantId
 * @param {Array<{course: object, assignedQ: number}>} [params.plan]
 * @param {object} [params.rulesConfig]   same shape runValidation/computePlanConstraints accept
 * @param {Array<object>} [params.allCourses]  tenant course catalogue (trimmed fields ok)
 * @param {{trackCode?: string|null, profileCode?: string|null, interests?: string, ambitions?: string, skills?: string, trackName?: string, profileName?: string, ambitionDetail?: string, profession?: {name?: string, desc?: string, skills?: string[]}|null}} [params.intent]
 * @param {boolean} [params.isAdvisor]  gate for coordinator/cohort stats — never exposed to a student agent
 * @param {string|null} [params.userId]  H5 — signed-in student's local users.id;
 *   null/omitted (scripts, evals) means no dismissedCodes fetch.
 * @param {Array<object>} [params.completedCredits]  imported-progress reader
 *   (docs/archive/imported-progress-reader-scope.md §8 amendment 4) — passed-but-not-
 *   in-plan catalogue courses, threaded into the EC math so the coach's HARD
 *   CONSTRAINTS block reflects credit the student already has.
 * @param {Set<string>} [params.completedCodes]  same amendment — full
 *   completed-code Set (completedInPlanCodes ∪ completedCredits' codes),
 *   threaded into prereq exclusion AND used to keep an already-passed course
 *   out of the candidate pool (§8 amendment 5).
 * @param {string[]} [params.dismissedCodes]  this student's dismissals, when the
 *   caller has already fetched them. Both suggest entry points read this list
 *   BEFORE calling here — it is part of their cache key (see
 *   cheapSuggestCacheKey) — so without this parameter the identical indexed
 *   SELECT ran a second time on every cache miss. Omit (the default) to fetch
 *   it here as before.
 * @param {number} [params.periodCount=4]  plan-level semester count
 *   (src/lib/planStructure.js) — sanitized by the caller (hydratePlan.js /
 *   agentHandler.js). Threaded into computePlanConstraints/runValidation so
 *   the HARD CONSTRAINTS block (quarterHeadroom, workload bands, etc.) covers
 *   the plan's real structure instead of silently truncating to periods 1-4.
 * @returns {Promise<object>} the unified context object
 */
export async function assembleContext({
  tenantId = null,
  plan = [],
  rulesConfig = {},
  allCourses = [],
  intent = {},
  isAdvisor = false,
  userId = null,
  completedCredits = [],
  completedCodes = new Set(),
  // Renamed locally: the Promise.all below binds the resolved list to
  // `dismissedCodes`, which is also what this context object exposes.
  dismissedCodes: presetDismissedCodes,
  periodCount = 4,
  // The plan OWNER's intake offset, resolved per request by hydratePlan.js.
  // 0 (autumn, and every tenant with intakeChoice off) leaves every prompt
  // string byte-identical to today's — the golden eval cases pin them.
  offset = 0,
}) {
  const safePlan = Array.isArray(plan) ? plan : [];
  const safeCourses = Array.isArray(allCourses) ? allCourses : [];
  const {
    trackCode = null,
    profileCode = null,
    interests = "",
    ambitions = "",
    skills = "",
    trackName = "",
    profileName = "",
    ambitionDetail = "",
    profession = null,
  } = intent || {};
  const keywords = extractKeywords(interests, ambitions, skills);

  // Pure, in-memory — no DB. Same functions that drove the client-built
  // HARD CONSTRAINTS block (src/App.jsx askAI) and the share gate.
  const constraints = computePlanConstraints(
    safePlan,
    rulesConfig,
    safeCourses,
    completedCredits,
    completedCodes,
    periodCount
  );
  const validation = runValidation(safePlan, rulesConfig, completedCredits, completedCodes, periodCount, offset);
  // Prefer the real tenant flag when getServerRulesConfig has injected it
  // (Mode B — see api/_lib/rulesConfig.js's `rest.prereqsEnforced`); tenant.
  // featureFlags isn't loaded server-side for the student-facing suggest/coach
  // paths otherwise (only rulesConfig reaches this call, see
  // agentHandler.js/chatHandler.js), so fall back to the same quarterLabel===
  // "Sem" TUM-detection proxy api/_lib/agentTools.js's validate_plan tool and
  // the "enforceTracks" check below use. Keeps the HARD CONSTRAINTS block's
  // "blocked" language consistent with the student-facing submit gate
  // (src/hooks/useSubmissions.js), which is advisory-only (never blocking)
  // for TUM's prereq ordering.
  const blockPrereqOrdering =
    rulesConfig?.prereqsEnforced !== undefined ? rulesConfig.prereqsEnforced : rulesConfig?.quarterLabel !== "Sem";
  const gate = getSubmissionGate(validation, { blockPrereqOrdering });

  // DB-backed signals. Each already fails soft (returns [] / null on error),
  // so a slow stats table never blocks the AI call. Run in parallel.
  let coordinatorPromise = Promise.resolve(null);
  if (isAdvisor && tenantId) {
    try {
      // Lazy import keeps coordinatorStats (and its admin-only query surface)
      // out of the hot path for the common student suggestion request.
      coordinatorPromise = import("./coordinatorStats.js")
        .then(({ computeCoordinatorStats }) => computeCoordinatorStats(getDb(), tenantId).catch(() => null))
        // A rejected dynamic import escapes the surrounding try/catch (it's
        // async) and would reject the Promise.all below — fail soft to null.
        .catch(() => null);
    } catch {
      coordinatorPromise = Promise.resolve(null);
    }
  }

  // Catalogue electives not already in the plan, narrowed to quarters that
  // still need more EC (mirrors src/hooks/usePlanAI.js's lightQNums exactly,
  // via computeLightQuarters below — the AI should not see courses that only
  // fit into quarters that are already at/over their floor).
  const planCodes = new Set(safePlan.map((p) => p?.course?.code).filter(Boolean));
  const lightQuarters = computeLightQuarters(constraints, rulesConfig);
  // lightQuarters are PERIOD numbers (1..periodCount) while course.quarters
  // are catalogue SLOTS (1..4) — fold each light period onto its slot
  // (catalogueSlotOf, the same congruence rule hydratePlan.js remaps
  // placements with) before comparing. At n=4 the fold is the identity, so
  // the flag-off pool is byte-identical; at n>4 a light Sem 5 (slot 1) now
  // matches slot-1 courses instead of matching nothing.
  // The offset re-anchors that fold to the student's own start, so a spring
  // student's light column 1 maps onto the calendar slot they actually reach.
  const lightSlots = new Set(lightQuarters.map((s) => catalogueSlotOf(s, undefined, offset)));
  // P0 — never surface an elective tagged to a track/profile this student
  // isn't on (real user complaint, docs/ideas_from_feedbacks.txt:3). TUM-like
  // tenants (quarterLabel "Sem") have no student-chosen track and reuse
  // tracks[] for SPO column mapping, so the track axis is skipped there; the
  // profile axis still applies. See src/lib/validation.js's isEligibleForStudent.
  const poolOpts = poolOptionsFrom(rulesConfig, trackCode, profileCode, rulesConfig?.borrowedElectives);
  const availableElectives = safeCourses
    .filter((c) => isInElectivePool(c, poolOpts) && !planCodes.has(c.code))
    // §8 amendment 5 — a passed-but-not-in-plan course (imported-progress
    // reader) must never be offered back to the student as a "new" AI
    // suggestion; they already have the credit.
    .filter((c) => !completedCodes.has(c.code))
    .filter((c) => lightQuarters.length === 0 || (c.quarters || []).some((q) => lightSlots.has(q)));
  const electiveCodes = availableElectives.map((c) => c.code);

  const [affinity, rawPitfalls, peers, coordinator, aiCourseStats, dismissedCodes, authoritativeCodes] =
    await Promise.all([
      tenantId && keywords.length > 0 ? getTopCoursesForKeywords(tenantId, keywords, 8) : Promise.resolve([]),
      tenantId ? getKnownPitfalls(tenantId, { trackCode, profileCode }) : Promise.resolve(null),
      tenantId && trackCode ? getPeerElectives(tenantId, trackCode, profileCode) : Promise.resolve([]),
      coordinatorPromise,
      // Community accept/reject signal (api/_lib/affinity.js) for every
      // candidate elective — feeds both the courseRetrieval accept-rate boost
      // and the PEER SIGNAL prompt block below. Computed once here so every
      // caller (chat.js's one-shot prompt, agent.js's search_courses tool)
      // reads the same numbers.
      tenantId && electiveCodes.length > 0 ? getCourseAcceptanceRates(tenantId, electiveCodes) : Promise.resolve({}),
      // H5 — this specific student's explicit dismissals (api/_lib/dismissedCourses.js),
      // never tenant-aggregate like the accept-rate stats above. Merged with
      // any client-supplied excludeCodes (Plan B mode) by buildSuggestionPrompt/
      // agentCtx below into one "effective dismissed" set for retrieval scoring.
      // Reuses the caller's already-fetched list when it passed one (see the
      // `dismissedCodes` param) instead of repeating the same query.
      Array.isArray(presetDismissedCodes)
        ? Promise.resolve(presetDismissedCodes)
        : tenantId && userId
          ? getDismissedCourseCodes(tenantId, userId)
          : Promise.resolve([]),
      // Defence-in-depth for the KNOWN PITFALLS prompt block: pitfall codes come
      // from client-writable plan_validation events (api/analytics.js), so they
      // are cross-checked below against the tenant's real catalogue before any
      // rendering into an AI system prompt.
      getAuthoritativeCodeSet(tenantId),
    ]);

  const pitfalls = filterPitfallsToAuthoritative(rawPitfalls, authoritativeCodes);

  return {
    tenant: { id: tenantId },
    intent: {
      trackCode,
      profileCode,
      interests,
      ambitions,
      skills,
      trackName,
      profileName,
      ambitionDetail,
      profession,
      keywords,
    },
    rulesConfig,
    periodCount,
    // Carried on the context so every prompt builder below reads the same
    // per-request value instead of re-deriving (or caching) its own.
    offset,
    // The normalized plan itself — computeRemovalPlan's guarantee pass
    // (contextToPromptBlocks below) needs it to prove its total-scope picks
    // introduce no new blocking finding.
    plan: safePlan,
    constraints,
    validation,
    gate,
    affinity,
    pitfalls,
    peers,
    coordinator,
    availableElectives,
    aiCourseStats,
    dismissedCodes,
    meta: { assembledAt: new Date().toISOString() },
  };
}

// Drops pitfall course codes that don't exist in the tenant's authoritative
// catalogue (getAuthoritativeCodeSet). plan_validation events are writable by
// unauthenticated clients, so a fabricated "code" would otherwise be
// interpolated raw into the KNOWN PITFALLS system-prompt block — a prompt-
// injection channel. Passthrough when codeSet is null (no authority
// available), matching filterAddsToAuthoritative's fail-open policy.
export function filterPitfallsToAuthoritative(pitfalls, codeSet) {
  if (!pitfalls || !codeSet) return pitfalls;
  return {
    ...pitfalls,
    prerequisiteConflicts: (pitfalls.prerequisiteConflicts || []).filter((p) => codeSet.has(p.code)),
    missingCompulsory: (pitfalls.missingCompulsory || []).filter((p) => codeSet.has(p.code)),
  };
}

// Prompt renderers live in promptBlocks.js (shared) and agentPromptBlocks.js
// (tool-calling agent only); re-exported so this module's ~25 importers keep
// working unchanged.
export { buildAgentCandidateBlock, buildAgentTaskMessage } from "./agentPromptBlocks.js";
export {
  buildCoachPersona,
  buildFewShotBlock,
  buildRetrievalQueryText,
  buildStructureRulesBlock,
  buildSuggestionPrelude,
  buildSuggestionPrompt,
  computeCourseAllowance,
  computeLightQuarters,
  computeSuggestionEcTarget,
  contextToPromptBlocks,
  fenceStudentText,
  renderElectiveEntries,
  selectCandidateElectives,
} from "./promptBlocks.js";

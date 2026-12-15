// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

// Per-mode agent configuration and the suggest-cache version for api/agent.js.
// Moved verbatim out of api/_lib/agentHandler.js, which still re-exports every
// name here so existing importers (api/agent.js, tests) keep working.

import { SOFT_EXCLUDE_MAX } from "../../src/lib/aiLimits.js";
import { COACH_TOOL_NAMES, SUGGESTION_TOOL_NAMES } from "./agentTools.js";
import { GEMINI_MODELS, GEMINI_TEMPERATURES } from "./aiProvider.js";

// Server-selected per mode — the client cannot request a different model.
// Suggestion stays cheap/high-volume (Flash-Lite); the coach gets the reasoning
// model (Flash); review (explicit "deep review" UI action only) gets a stronger tier.
// `verify: true` marks modes whose adds/remove output should be checked against
// the real rules engine (api/_lib/suggestionVerifier.js) before it reaches the
// student — both suggest (auto suggestion cards) and coach ("Ask AI to fix
// this") return the same {courses,remove} shape, so both benefit identically.
export const MODE_CONFIG = {
  suggest: {
    model: GEMINI_MODELS.suggest,
    temperature: GEMINI_TEMPERATURES.suggest,
    // W2-5/H8 — already the strict-JSON temperature; explicit here (rather
    // than falling back to `temperature`) so both modes' final-call
    // temperature is a visible, intentional choice, not an accident of
    // suggest's tool-hop temperature happening to already be low.
    finalTemperature: GEMINI_TEMPERATURES.suggest,
    toolNames: SUGGESTION_TOOL_NAMES,
    maxHops: 2,
    maxTokens: 1024,
    verify: true,
  },
  coach: {
    model: GEMINI_MODELS.coach,
    temperature: GEMINI_TEMPERATURES.coach,
    // W2-5/H8 — coach's tool-reasoning hops stay at 0.7 (unchanged), but its
    // final JSON-producing call (the forced-final in agentLoop.js and the
    // corrective retry below) now runs at the same low, strict-JSON
    // temperature suggest already uses — max malformed-JSON exposure was
    // exactly the wrong place for coach's highest sampling temperature.
    finalTemperature: GEMINI_TEMPERATURES.suggest,
    toolNames: COACH_TOOL_NAMES,
    maxHops: Number(process.env.AI_COACH_MAX_HOPS) || 4,
    maxTokens: 2048,
    verify: true,
  },
};

// Token-estimate-based (improvement plan item 2.4) — see estimateTokens'
// doc comment in aiRequestGuard.js for the ~4 chars/token approximation.
export const MAX_MESSAGE_TOKENS = 5_000; // was 20,000 chars

// Hard ceiling for the deficit-scaled token budget (see deriveMaxTokens) — a
// mode's MODE_CONFIG.maxTokens is now the floor, not the fixed cap.
export const MODE_HARD_CEIL = 4096;

// Only the remove-gating sentence varies. The over-limit gate alone can never
// produce a swap on a plan that is inside every limit: on 2026-09-25
// (tum-sandbox) "replace Aircraft Design Basics with …" on a valid 120 EC plan
// came back "cannot be fulfilled due to the EC constraints". A request that
// names a plan course to replace gets the REQUESTED SWAP variant (see
// findRequestedSwaps in promptBlocks.js); every other request keeps
// OUTPUT_INSTRUCTION byte-identical.
const REMOVE_GATE_OVER_LIMIT =
  'Only populate "remove" when the system prompt\'s REMOVAL CANDIDATES section says a quarter, category, or the plan total is over its limit — pick codes only from that list, never a compulsory course.';
const REMOVE_GATE_REQUESTED_SWAP =
  'Only populate "remove" when the system prompt\'s REMOVAL CANDIDATES section says a quarter, category, or the plan total is over its limit, or its REQUESTED SWAP section lists a course the student asked to replace — pick codes only from those lists, never a compulsory course.';

function outputInstruction(removeGate) {
  return (
    '\n\nWhen you are done using tools (if any), respond with JSON only, no markdown fences: {"reasoning":"2-3 sentences","courses":[{"code":"<course code>","reason":"max 15 words"}],"remove":[{"code":"<course code already in the plan>","reason":"max 15 words","swapFor":"<code from courses, only for a swap>"}],"move":[{"code":"<course code already in the plan>","to":<period number>,"reason":"max 15 words"}]}. ' +
    removeGate +
    ' A removal marked "swap" there must be paired with an add in "courses" that restores the plan total: put that add\'s code in its "swapFor". Use "move" to re-place a course the plan already has into a period it is also offered in — the right answer when a period is over its workload guideline and the course itself is fine. Leave "remove" and "move" as empty arrays otherwise.'
  );
}

export const OUTPUT_INSTRUCTION = outputInstruction(REMOVE_GATE_OVER_LIMIT);
export const OUTPUT_INSTRUCTION_REQUESTED_SWAP = outputInstruction(REMOVE_GATE_REQUESTED_SWAP);

// Suggest-mode response cache version. Bump whenever the shape/trustworthiness
// of what gets cached changes — verification/repair below means a cached entry
// written under an older version might be an unverified raw model response,
// which must never be served as a "hit" once this guardrail exists. Also bump
// whenever a call site's temperature changes (see GEMINI_TEMPERATURES in
// aiProvider.js) — the cache key doesn't otherwise vary with temperature, so
// without a bump a pre-change entry (implicit Gemini default temp 1.0) could
// be served as a hit for a post-change request expecting the new sampling
// behavior. v4: suggest/coach calls now set an explicit temperature. v5:
// forced-final/corrective-retry calls now enforce responseFormat (C2 —
// invisible in the cache key since it doesn't change system/message text);
// assembleContext.js's student-free-text fencing (C1) and courseRetrieval.js's
// cold-start ranking (H1) also shipped alongside this bump. v6: rendered
// elective objects now include `tags` (H3 — assembleContext.js's
// buildSuggestionPrompt render()), changing the actual prompt text sent to
// the model on this endpoint's path too (agent.js's search_courses tool
// reads the same course objects), so a pre-change cache hit must not replay.
// v7: H5 per-student dismiss signal — assembleContext.js's buildSuggestionPrompt
// now merges this student's dismissed codes into retrieval scoring/hard-exclude
// (api/_lib/courseRetrieval.js), and agentCtx.dismissedCodes below feeds the
// same penalty into search_courses; a stale cache entry could otherwise
// re-serve a suggestion set computed before a dismissal existed.
// v8: W2-5/H8 — coach mode's system prompt now has a persona/scope block
// (buildCoachPersona) and BOTH modes' system prompt now includes a
// tool-aware few-shot block (buildFewShotBlock({toolAware:true})) that
// wasn't there before — changes the actual prompt text sent to the model on
// this endpoint's path, so a pre-change cache hit must not replay. (The
// finalTemperature change is invisible in the cache key the same way C2's
// responseFormat was, but ships in the same release as this text change so
// the bump covers it too.)
// v9: W4-3 — assembleContext.js's three overlapping peer-signal blocks
// (HISTORICAL CONTEXT/affinity, PEER SIGNAL/accept-rate, PEER
// POPULARITY/track-profile-peers) are now one deduplicated COMMUNITY SIGNAL
// block — changes the actual prompt text sent to the model on this
// endpoint's path, so a pre-change cache hit must not replay.
// v10: total_ec_high removal scope — computeRemovalPlan now emits a "total"
// scope (REMOVAL CANDIDATES block renders for plans over the hard total max)
// and OUTPUT_INSTRUCTION's remove-gating text changed accordingly; a stale
// cache hit would replay the old leave-remove-empty instruction.
// v11: P0 — track/profile elective eligibility gate. availableElectives /
// search_courses now exclude courses tagged to a track/profile the student
// isn't on, and the verifier/corrective-retry reject such adds; a stale cache
// hit would replay a suggestion built from the un-filtered pool.
// v12: F2 — cheapSuggestCacheKey's planSig now keys on each entry's real
// placement (assignedQ, falling back to quarter) instead of the always-empty
// `quarter` field; pre-change entries were keyed placement-blind, so a stale
// hit could replay a suggestion computed for a different quarter layout.
// v13: live requests hydrate authoritative catalogue/rules and responses
// include per-course quality metadata.
// v15: the suggest system prompt changed materially — its EC band is now the
// same widened target the user turn quotes (it used to understate the floor),
// it carries a ranked CANDIDATE ELECTIVES shortlist and an anti-fabrication
// line, and compute_constraints was dropped from the suggest toolset. A
// pre-change entry was produced from a prompt that stated a different EC band,
// so it must not replay.
// v16: the key gained an explicit `route` discriminator and the client's
// max_tokens override (see probeAgentSuggestCache) — both change which entry a
// request maps to, so entries written under v15 must not be replayed.
// v17: the suggestion package gained a third operation — `move` (re-place a
// course the plan already has). OUTPUT_INSTRUCTION and the response schema both
// changed, and the deterministic repair behind them is now a whole-plan solver
// (src/lib/planSolver.js) that returns a different, valid-by-construction set
// for the same inputs. A pre-change entry replays the old, weaker answer.
// v18: multi-semester structure (docs/archive/multi-semester-structure-plan.md)
// — periodCount now flows into assembleContext/agentCtx/verifySuggestions/
// repairSuggestions, changing the HARD CONSTRAINTS block, the TUM narrative
// (n>4), and the set of periods a course/move is allowed to land in. A
// pre-change cache entry was computed against an implicit periodCount=4 and
// must not be replayed for a plan with a real structure attached.
// v19: assembleContext.js's renderElectiveEntries now includes `expectedKnowledge`
// per course, and contextToPromptBlocks gained an advisory "some electives
// below carry expectedKnowledge" line, plus agentTools.js's search_courses/
// check_prerequisites results carry the same field — so a soft-guidance
// tenant (prereqs intentionally empty, e.g. TUM) gets a recommended-order hint
// it previously never saw. A pre-change cache entry was rendered without any
// of this text and must not be replayed.
// v20: autumn/spring intake (docs/superpowers/specs/
// 2026-09-08-intake-autumn-spring-design.md) — assembleContext now translates
// each candidate's offering into the student's own column numbers (`periods`
// instead of `quarters`) and drops the congruence-rule prose whenever the
// student carries a non-zero intake offset. A cached pre-shift suggestion
// served to a spring student is a wrong answer with a green test suite, so the
// version moves even though offset-0 prompts are byte-identical.
// v21: borrowed electives — the rendered candidate pool now includes courses
// that are compulsory for ANOTHER track. A stale v20 hit would replay a
// suggestion built from the narrower pool.
// v22: declined-suggestion memory (docs/plans/2026-09-18-ai-declined-memory.md)
// — buildSuggestionPrelude now renders a "DO NOT SUGGEST" line listing the
// student's dismissals and the codes an earlier round already showed them, so
// the assembled prompt text changed for every student who has either. The diff
// that changes that prose is in assembleContext.js, not here — exactly the
// b208345 trap — so the bump lives on this constant deliberately.
// v24 (skips v23, which another open branch uses): removals become swaps. The
// REMOVAL CANDIDATES block now offers removals that take the plan total below
// the minimum (marked "swap"), OUTPUT_INSTRUCTION and compute_constraints gained
// `swapFor`/`swapRequiredCodes`, and suggestionVerifier.js rejects an unpaired
// below-minimum removal while repairSuggestions pairs its own. A pre-change
// entry was built from a prompt that offered nothing to remove and carries no
// swapFor, so it must not replay.
// v25 (this branch was v23 before main's v24 landed): tudelft-ide
// (docs/plans/2026-09-23-ide-tenant.md S4, S10) — the prompt now reads the
// course-code prefix (aiHeuristics.codePrefix), the non-TUM EC band and the
// pitfalls cap from the tenant rules, adds a PLAN STRUCTURE block for an
// unstretched two-year plan, and validation gained not_open_to_track (which the
// apply guard and the repair both see). tum/tum-sandbox/tudelft prompts are
// byte-identical (tests/ai-prompt-zero-change.test.js), so their v24 entries
// would replay correctly; the bump is the /ai-pipeline-change rule for any
// prompt or repair change, and costs one 15-minute TTL.
// v26 (skips v25, which open PR #147 uses): lone-removal parity. An unpaired
// removal is now judged by findRemovalBlockingFindings (src/lib/validation.js),
// the verdict the client's Remove button runs. suggestionVerifier.js used to
// ask only "does it drop the total below the minimum"; it now also sends back a
// removal that breaks a category/column minimum or a prerequisite (with a new
// "on its own it breaks: …" reason the model reads on retry), and
// repairSuggestions pairs such removals instead of leaving them unpaired. A v24
// entry may carry an unpaired removal the student's click would refuse.
// v27 (this branch, on top of main's v26): merging PR #147's tudelft-ide
// prompt changes (v25 above) with main's lone-removal parity (v26 above) —
// both prompt/repair changes are now live together, so a v25 or v26 entry
// must not replay.
// v28 (skips v27, which open PR #147 uses): student-requested swaps. A request
// that asks to replace a course the plan already has now renders a REQUESTED
// SWAP block (promptBlocks.js findRequestedSwaps) and the
// OUTPUT_INSTRUCTION_REQUESTED_SWAP gate, so a valid plan can return a swap. A
// v26 entry for the same request was built from a prompt that forbade any
// removal and answered "cannot be fulfilled", so it must not replay.
// v29: a dropped requested swap is explained, not announced. The REQUESTED
// SWAP line now names the replacement's required "category" value, repair no
// longer undoes a requested swap by re-adding the course, and the verification
// block gained `droppedSwaps`. A v28 entry can be the MW0258 answer itself —
// the model's reasoning announcing a swap with no card and no droppedSwaps for
// the client to say so — so it must not replay.
// v30 (this branch, on top of main's v29): merging PR #147's tudelft-ide
// prompt changes (v25/v27 above) with main's requested swaps (v28, v29) —
// the REQUESTED SWAP block, droppedSwaps and the repair exclusion now run on
// the tudelft-ide prompt too, so no v27, v28 or v29 entry may replay.
// v31: a repaired package keeps the periods the solver placed each add in
// (agentRepair.js toOutputItems carries assignedQ). A v30 entry for a repaired
// answer carries card quarters re-picked by the placement heuristic, which can
// put a course ahead of its own prerequisite, so it must not replay.
// v32: "Suggest for me" sends maxAdds and gets at most that many adds
// (capSuggestionBatch). maxAdds is in the key, but a v31 entry written for the
// same button holds the uncapped 15-card package, so it must not replay.
// v33: the shared tokenizer (src/lib/lexicon.js) now folds diacritics, so
// German course text scores whole words ("stromungsmechanik") in
// courseRetrieval and the prompt's top-K elective list can differ from a v32
// entry built on the old "str" + "mungsmechanik" fragments.
// v34: courseRetrieval now scores course descriptions (it read
// `course.description`, but catalogue rows carry `desc`), so the retrieval-
// ranked top-K elective list in the prompt can differ from a v33 entry
// (studyguide 07 §5 S1.7, search/s1-s2).
// v35: under-minimum module columns now shape the prompt — candidates carry a
// `column` field, the shortlist always holds courses for each short column, the
// gap line names them, and soft exclusions no longer hide a column's only
// courses — so a v34 entry can be a plan that leaves a column empty.
// v36: the prompt now tells the model to write "reasoning"/"reason" to the
// student in second person (formal "Sie" in German), name courses instead of
// bare codes, and never claim every requirement is met unless it is; the
// few-shot examples were rewritten to match. The solver's reason strings are
// localized too (planSolver.js REASON_TEXT), so a v35 repaired package can
// carry an English solver reason into a German response.
// v37: live check after #186 (2026-10-04). The prompt now names periods in the
// tenant's own term (TUM: "semester"/"Sem 3", TU Delft: "quarter"/"Q3") in a
// vocabulary line, the few-shot examples and the pitfalls line; every elective
// (candidate list and search_courses) carries `categoryLabel`, with a rule that
// a reason names the course's own category; and the model is told it only
// suggests (never "I added…", incl. German "Ich habe … hinzugefügt"). A v36
// entry can be exactly the "in quarter 2" / wrong-category / "Ich habe
// hinzugefügt" answer, so it must not replay.
// v38: a saved TUM plan (planId path) now keeps each master's module's `tracks`
// (hydratePlan.js assembleSavedPlan), so modules land in their real SPO column
// instead of FLEX. A v37 entry can be advice built on phantom column_low /
// column_high FLEX / column_deadline_missed findings.
// v39: EC above an SPO column's max (TUM Flex 15 / STUDSPEZ 35) no longer
// count: gateTotalEcOf subtracts them, so planConstraints' ecRemainingToMin /
// ecOverHardMax, the verifier's deficit and the solver's total all changed
// for a plan with surplus, and column_high is a warning, not a blocker. A v38
// entry can say "total met" on a plan whose counted total is short.
export const SUGGEST_CACHE_VERSION = "v39";

// Ceiling on a client-sent `maxAdds` (agentHandler.js parseAgentRequest). The
// client asks for 5; anything above this is clamped rather than trusted.
export const MAX_ADDS_CEILING = 10;

// Ceiling on `softExcludeCodes` (codes an earlier round showed and the student
// neither added nor dismissed — src/hooks/usePlanAI.js's decaying ledger). The
// client already caps its own list; this is the server's own bound, because the
// field is client-supplied. Kept small on purpose: every excluded code is one
// the deterministic top-up (src/lib/planSolver.js pickDeterministicFixCourses)
// may no longer use to close an EC undershoot, so an unbounded list can starve
// the repair into an infeasible package.
// One constant shared with the client (src/lib/aiLimits.js).
export const MAX_SOFT_EXCLUDE_CODES = SOFT_EXCLUDE_MAX;

// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

// Prompt blocks used only by the tool-calling agent (api/agent.js): the seeded
// candidate shortlist and the closing task message. Moved verbatim out of
// api/_lib/assembleContext.js, which re-exports both.

import {
  computeSuggestionEcTarget,
  courseAllowanceHint,
  renderElectiveEntries,
  selectCandidateElectives,
} from "./promptBlocks.js";

// How many ranked candidates the tool-calling agent's system prompt is seeded
// with. Much smaller than SUGGEST_TOP_K (the one-shot path's 70) because the
// agent can always widen via search_courses — this is grounding, not the whole
// search space.
const AGENT_CANDIDATE_TOP_K = 24;

/**
 * Ranked candidate shortlist for the tool-calling agent's system prompt.
 *
 * The agent path used to send the model tools and NO catalogue whatsoever, on
 * the assumption it would call search_courses before answering. It frequently
 * did not: in a live golden-case run the model called compute_constraints,
 * returned an empty turn, and then produced its final answer having never seen
 * a single real course code — so it invented plausible-looking ones (AE2320,
 * AE2330, IN2106, MW00001). Every such code is then dropped by the verifier and
 * silently replaced by the deterministic repair's own picks, which is precisely
 * the "AI suggestion" the student was not asking for.
 *
 * Seeding the shortlist costs roughly 500-800 tokens once, and removes both the
 * hallucination and (usually) an entire search_courses round-trip whose result
 * would have been re-serialised into every subsequent hop anyway. search_courses
 * stays available for anything outside the shortlist.
 *
 * @param {Awaited<ReturnType<typeof assembleContext>>} ctx
 * @param {object} [opts]  same targetCategories/request/excludeCodes as selectCandidateElectives
 * @returns {{block: string, pool: object[]}}
 */
export function buildAgentCandidateBlock(ctx, opts = {}) {
  const pool = selectCandidateElectives(ctx, { ...opts, topK: AGENT_CANDIDATE_TOP_K });
  if (pool.length === 0) {
    return {
      pool,
      block:
        "\n\nCANDIDATE ELECTIVES: none of this programme's electives are currently eligible for this student " +
        "(already planned, already passed, wrong track/profile, or not offered in a period that still needs EC). " +
        "Say so in your reasoning and return an empty `courses` array — never invent a course code.\n",
    };
  }
  return {
    pool,
    block:
      `\n\nCANDIDATE ELECTIVES (${pool.length} best matches for this student, already filtered to what they are ` +
      "eligible for and ranked by fit — prefer these, and use search_courses only if none of them work):\n" +
      `${JSON.stringify(
        renderElectiveEntries(
          pool,
          ctx.periodCount ?? 4,
          ctx.offset || 0,
          ctx.rulesConfig?.moduleColumns,
          ctx.rulesConfig?.categoryMinimums
        )
      )}\n`,
  };
}

/**
 * Tool-calling agent task message (api/agent.js, suggest mode only): unlike
 * the one-shot prompt above, the agent has search_courses/
 * get_affinity_recommendations/etc. tools instead of a catalogue dump, so
 * this is just the closing instruction — track/profile/ambitions/skills/
 * EC-status/the student's specific request now live in the shared prelude
 * (folded into api/agent.js's system prompt) instead of being duplicated in
 * the user turn.
 *
 * @param {Awaited<ReturnType<typeof assembleContext>>} ctx
 * @param {object} [opts]  same targetCategories/overrideMin as computeSuggestionEcTarget,
 *   plus `requestedSwaps` (promptBlocks.js findRequestedSwaps)
 * @returns {string}
 */
export function buildAgentTaskMessage(ctx, opts = {}) {
  const rc = ctx.rulesConfig || {};
  const isTUMLike = rc.quarterLabel === "Sem";
  const ecTarget = computeSuggestionEcTarget(ctx, opts);
  const targetCategories = Array.isArray(opts.targetCategories) ? opts.targetCategories : [];
  const categoryInstruction =
    targetCategories.length > 0
      ? ` Prioritize only these deficient categories: ${targetCategories.join(
          ", "
        )}. A course may use any offered period with remaining headroom; do not limit the search to the single lightest period.`
      : "";
  const what = isTUMLike ? "electives for Year 2 Sem 3" : "electives";
  // A swap the student asked for (findRequestedSwaps) is paid for by its own
  // removal, so it sits outside every EC limit stated here. Empty otherwise,
  // which keeps the message byte-identical for every other request.
  const swapInstruction = (opts.requestedSwaps || []).some((s) => s.swappable)
    ? ' The swap the student asked for is the exception to this EC limit: return it as a `remove` with "swapFor" plus its replacement in `courses` (see REQUESTED SWAP in the system prompt).'
    : "";
  // Mirrors contextToPromptBlocks' ceiling wording exactly — the system prompt
  // and this user turn must never state different EC targets (they used to:
  // the system block quoted the un-widened floor while this quoted the widened
  // one, and the model followed whichever it read last).
  if (ecTarget.max <= 0) {
    return (
      "The plan is already at its total-EC maximum, so do NOT add any course. Use your tools to confirm, then " +
      `return an empty \`courses\` array and populate \`remove\` if the system prompt lists removal candidates.${categoryInstruction}${swapInstruction}`
    );
  }
  const countHint = courseAllowanceHint(ecTarget, opts);
  if (ecTarget.min >= ecTarget.max) {
    return (
      `Use your tools as needed, then suggest ${what} totalling AT MOST ${ecTarget.max} EC — that is all the room ` +
      `the plan has left, so going over is a hard failure — that fit the constraints in the system prompt.${countHint}${categoryInstruction}${swapInstruction}`
    );
  }
  return (
    `Use your tools as needed, then suggest ${what} whose ` +
    `combined EC totals between ${ecTarget.min} and ${ecTarget.max} EC (never more than ${ecTarget.max}) — pick as ` +
    `many or as few as it takes to land in that band, not a fixed count — that fit the constraints in the system prompt.${countHint}${categoryInstruction}${swapInstruction}`
  );
}

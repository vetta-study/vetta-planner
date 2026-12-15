// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

// Shared bits of the AI-suggestion post-processing pipeline used by BOTH
// api/chat.js (one-shot path) and api/agent.js (tool-calling path).
//
// Deliberately narrow: only genuinely-identical, shape-safe logic lives here.
// The two endpoints' parsers (chat's fence-strip+safeParseJson vs agent's
// brace-balanced scan — PR#33-sensitive), their verify sequences (chat is
// one-shot with no corrective model call; agent does a corrective retry),
// their response shapes (chat's content-array vs agent's flat object), and
// their cache key/value shapes are intentionally NOT unified — hoisting them
// would risk drifting each endpoint's externally-observable response shape.
// The heavy shared arithmetic (verifySuggestions/repairSuggestions/
// assignPlacementQuarters/deriveEcTarget/deriveMaxTokens) already lives in
// api/_lib/suggestionVerifier.js.
//
// persistSuggestion below owns only the persist SEQUENCE both endpoints share
// (log batch -> acceptance stats -> suggest cache -> ai_call event); every
// value that differs between them (codes, intent fields, stats source, cache
// body, ai_call payload) is still built by the caller and passed in.

import { getCourseAcceptanceRates, logSuggestion } from "./affinity.js";
import { logAiCallEvent } from "./aiRequestGuard.js";
import { putCached as putSuggestCached } from "./aiResponseCache.js";
import { assignPlacementQuarters } from "./suggestionVerifier.js";

// Stamp a rules-recommended placement quarter onto each final add, then
// normalize to the {code,reason[,q][,provenance]} shape the client reads —
// `q` is only present when the course resolved against the catalogue
// (assignPlacementQuarters returns q:null otherwise). `provenance` ("ai" for
// a model-sourced add, "auto" for one suggestionVerifier.js's repair top-up
// injected — see repairSuggestions) is carried through unchanged when the
// caller's add item already carried one; omitted otherwise (never invented
// here). Byte-identical logic in both endpoints' final stamping step;
// `params` accepts the same object each call site already built (extra keys
// like ecTarget/track/profile are ignored by assignPlacementQuarters).
export function stampPlacementQuarters(params) {
  return assignPlacementQuarters(params).map((c) => {
    const base = c.q != null ? { code: c.code, reason: c.reason, q: c.q } : { code: c.code, reason: c.reason };
    return c.provenance ? { ...base, provenance: c.provenance } : base;
  });
}

/**
 * Persist step shared by api/chat.js (persistChatResult) and api/agent.js
 * (persistAgentResult), in the order both have always run it:
 *   1. log the suggested batch (fire-and-forget — a failed insert never fails
 *      the response),
 *   2. fetch community acceptance rates for the suggested codes,
 *   3. write the short-TTL suggest cache,
 *   4. log the ai_call analytics event (awaited, so a serverless freeze cannot
 *      undercount the rate limit).
 * Steps 2-4 read their inputs through thunks so each value is computed at the
 * same point in the sequence as before: durationMs is measured after the cache
 * write, and a cache body is never built for a response that is not cached.
 *
 * @param {object} p
 * @param {number|null} p.tenantId
 * @param {{id?: string}|null} p.user
 * @param {string[]} p.suggestedCodes
 * @param {boolean} p.logBatch  steps 1-2 run only when this is true, tenantId is set and there are codes
 * @param {string|null|undefined} p.trackCode
 * @param {string|null|undefined} p.profileCode
 * @param {string[]} p.keywords
 * @param {() => (object|null|Promise<object|null>)} [p.getCourseStats]  defaults to
 *   getCourseAcceptanceRates(tenantId, suggestedCodes), null on error
 * @param {string|null} p.cacheKey
 * @param {boolean} p.shouldCache
 * @param {() => object} p.cacheBody
 * @param {() => object} p.aiCallEvent  the argument for logAiCallEvent
 * @returns {Promise<{courseStats: object|null}>}
 */
export async function persistSuggestion({
  tenantId,
  user,
  suggestedCodes,
  logBatch,
  trackCode,
  profileCode,
  keywords,
  getCourseStats,
  cacheKey,
  shouldCache,
  cacheBody,
  aiCallEvent,
}) {
  let courseStats = null;
  if (logBatch && tenantId && suggestedCodes.length > 0) {
    logSuggestion({
      tenantId,
      userId: user?.id || null,
      trackCode: trackCode || null,
      profileCode: profileCode || null,
      keywords,
      suggestedCodes,
    }).catch(() => {});
    courseStats = getCourseStats
      ? await getCourseStats()
      : await getCourseAcceptanceRates(tenantId, suggestedCodes).catch(() => null);
  }

  if (cacheKey && shouldCache) {
    await putSuggestCached(cacheKey, tenantId, cacheBody());
  }

  await logAiCallEvent(aiCallEvent());

  return { courseStats };
}

// AI spend estimation for the owner Command Center hub. Cost is derived at
// READ time from stored token counts (events.payload.tokens) — never stored
// as dollars — so a price change only affects future estimates, not history.
// Prices below must be periodically reconciled against Google's current
// Gemini API pricing page; PRICES_AS_OF is surfaced in the UI next to every
// dollar figure so a stale table is visible, never silently wrong.

export const PRICES_AS_OF = "2026-08";

// USD per 1,000,000 tokens. cache_read_input_tokens are billed separately
// (Gemini's published "context caching price" per model — ¼ of input for
// the 2.5 family, not a fixed ratio for 3.x); cache_creation_input_tokens
// are not billed separately by Gemini's API and are priced at 0 here.
// gemini-3.6-flash added 2026-08-09 (coach/planCheck moved to it — see
// GEMINI_MODELS in api/_lib/aiProvider.js). Old gemini-2.5-* entries stay,
// deliberately never removed — still needed to price both historical
// events (via MODE_MODEL_FALLBACK below) and suggest-tier events, which
// stays on gemini-2.5-flash-lite.
const PRICES_PER_MILLION = {
  "gemini-2.5-flash": { input: 0.3, output: 2.5, cacheRead: 0.075 },
  "gemini-2.5-flash-lite": { input: 0.1, output: 0.4, cacheRead: 0.025 },
  "gemini-3.6-flash": { input: 1.5, output: 7.5, cacheRead: 0.15 },
};

// Grounding with Google Search, priced per request (not per token), and
// unlike token pricing this genuinely differs by model family — applied via
// estimateCostUsd's `opts.groundedRequests`, independent of the token-based
// price table above (a grounded call has its own token usage too — see
// api/_lib/aiProvider.js's callGroundedSearch — both costs are additive).
// GROUNDED_SEARCH_PRICE_USD is the gemini-2.5 family rate ($35/1,000
// requests) and stays the fallback for any model not in the override table
// below (unknown models, and the null/undefined case aiPricing.test.js
// exercises directly).
export const GROUNDED_SEARCH_PRICE_USD = 0.035;

// gemini-3.x models grid rate: $14/1,000 requests (after a 5,000/month free
// allowance shared across all Gemini 3.x models — unmodeled here, same flat-
// per-request simplification as the fallback above). Checked against
// Google's pricing page 2026-08-09.
const GROUNDED_SEARCH_PRICE_OVERRIDES = [{ prefix: "gemini-3", price: 0.014 }];

function groundedSearchPriceUsd(model) {
  const hit = model && GROUNDED_SEARCH_PRICE_OVERRIDES.find((e) => model.startsWith(e.prefix));
  return hit ? hit.price : GROUNDED_SEARCH_PRICE_USD;
}

/**
 * Estimate USD cost for one call's token usage plus (optionally) grounded-
 * search request cost. Returns 0 for an unknown/missing model or missing
 * tokens with no grounded requests either — callers should track "unknown
 * cost" volume separately (see api/owner/[action].js's ai-usage
 * `unknownCostCalls`) rather than let a bad model string blow up an
 * aggregate query. Grounded-request cost is priced independently of the
 * model/tokens — it's returned even when the model is unknown, since a
 * grounded-search call's per-request charge doesn't depend on token pricing.
 * @param {string|null|undefined} model
 * @param {{input_tokens?:number, output_tokens?:number, cache_read_input_tokens?:number, thinking_tokens?:number}|null|undefined} tokens
 * @param {{groundedRequests?: number}} [opts]
 * @returns {number}
 */
export function estimateCostUsd(model, tokens, opts = {}) {
  const groundedCost = (opts.groundedRequests || 0) * groundedSearchPriceUsd(model);
  const price = model ? PRICES_PER_MILLION[model] : null;
  if (!price || !tokens) return groundedCost;
  const input = tokens.input_tokens || 0;
  const output = tokens.output_tokens || 0;
  const cacheRead = tokens.cache_read_input_tokens || 0;
  const thinking = tokens.thinking_tokens || 0;
  return (
    (input * price.input + output * price.output + cacheRead * price.cacheRead + thinking * price.output) / 1_000_000 +
    groundedCost
  );
}

// Frozen literal — deliberately NOT importing MODE_CONFIG (api/agent.js) or
// GEMINI_MODELS (api/_lib/aiProvider.js) live. Those exist to pick the model
// for a NEW call; if a future model-tier bump changes what "coach" or
// "suggest" maps to, importing them here would silently reprice every
// historical event that predates this file (no `model` in its payload) at
// the NEW tier's rate. This map is a point-in-time record of what each mode
// actually used as of PRICES_AS_OF, for estimating pre-instrumentation
// events only — update it deliberately, alongside PRICES_AS_OF, not
// automatically.
export const MODE_MODEL_FALLBACK = {
  interest: "gemini-2.5-flash-lite",
  plan: "gemini-2.5-flash",
  "agent:suggest": "gemini-2.5-flash-lite",
  "agent:coach": "gemini-2.5-flash",
  cortex_os: "gemini-2.5-flash", // crud-sessions.js SUMMARIZE_MODE + crud-skills.js RECOMMEND_MODE
  cortex_agent_chat: "gemini-2.5-flash", // cortex-agent-chat.js CORTEX_MODE
  profession_lookup: "gemini-2.5-flash",
  "admin:analyst": "gemini-2.5-flash",
  "admin:digest": "gemini-2.5-flash",
  "admin:coach": "gemini-2.5-flash",
  "admin:diagnose": "gemini-2.5-flash",
  "admin:ics-suggest": "gemini-2.5-flash-lite",
  "owner:growth": "gemini-2.5-flash",
  "script:translate-de": "gemini-2.5-flash", // scripts/translate-tum-de.js + translate-en-to-de.js, GEMINI_MODELS.coach
  "script:eval": "gemini-2.5-flash-lite", // scripts/eval-suggestions.mjs, GEMINI_MODELS.suggest
};

/**
 * Resolve the model to use for cost estimation: the event's own stored
 * model (post-Phase-B events), else the frozen mode fallback, else null
 * (contributes to unknownCostCalls).
 * @param {string|null|undefined} storedModel
 * @param {string|null|undefined} mode
 * @returns {string|null}
 */
export function resolveModelForCost(storedModel, mode) {
  return storedModel || MODE_MODEL_FALLBACK[mode] || null;
}

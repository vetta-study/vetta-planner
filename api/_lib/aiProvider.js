// AI provider seam — all model calls go through callModel() so the rest of the
// codebase is provider-agnostic. Uses Gemini's OpenAI-compatible endpoint:
//   https://generativelanguage.googleapis.com/v1beta/openai/chat/completions
// This means one request/response shape for both the single-call (chat.js) and
// tool-use loop (agentLoop.js) paths, with standard OpenAI tool-calling format.
// Gemini applies implicit context caching automatically — no cache_control needed.

import { withBreaker } from "./circuitBreaker.js";
import { logServerEvent } from "./logServerEvent.js";

const GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions";

// Retry policy (env-tunable, see .env.example). Retries stay INSIDE the
// existing per-call AbortController budget (resolvedTimeout below) — they
// never extend the total time a caller waits.
const RETRYABLE_STATUSES = new Set([429, 500, 502, 503, 529]);
// 504 and AbortError (timeout) are deliberately excluded — a timeout means
// the budget is already spent, retrying would just burn more of it for
// nothing. Other 4xx (400/401/403/404/...) are non-transient — retrying
// won't change the outcome.
const RETRY_BACKOFF_CAP_MS = 4_000;
const RETRY_AFTER_CAP_MS = 10_000;
// Minimum time we're willing to allocate to another attempt; if less than
// this remains in the budget, fail through to normal error handling instead
// of starting an attempt that's likely to be aborted mid-flight anyway.
const MIN_ATTEMPT_MS = 1_000;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Number(process.env.X) || fallback (the idiom used elsewhere in this repo,
// e.g. aiRequestGuard.js's *_CAP constants) silently discards an explicit
// "0" — 0 is falsy, so `0 || fallback` evaluates to fallback. That's fine
// for the existing "0 = disabled" env vars but wrong for GEMINI_MAX_RETRIES,
// where an operator setting 0 explicitly means "no retries", a meaningfully
// different value from "unset, use the default".
function envInt(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

// Parses a Retry-After response header (seconds form, per RFC), capped so a
// server can't push us past our own timeout budget.
function parseRetryAfterMs(headerValue) {
  if (!headerValue) return null;
  const secs = Number(headerValue);
  if (!Number.isFinite(secs) || secs < 0) return null;
  return Math.min(secs * 1000, RETRY_AFTER_CAP_MS);
}

// Fire-and-forget retry-attempt log. logServerEvent() itself only swallows
// async insert failures, not a synchronous getDb() throw (e.g. DATABASE_URL
// unset in local dev) — guard here so a logging hiccup can never abort a
// retry loop.
function logRetryAttempt(payload) {
  try {
    logServerEvent({ type: "ai_retry", payload });
  } catch (e) {
    console.warn("[aiProvider] ai_retry log failed:", e.message);
  }
}

// Gemini model IDs. Keep here so callers import one constant rather than
// hardcoding strings.
//
// suggest deliberately stays on gemini-2.5-flash-lite (2026-08-09 decision):
// it's the highest-volume path (every student session) and the 3.x
// equivalent (gemini-3.5-flash-lite) costs ~3x input / ~6x output per
// token — not upgraded pending a real per-request-volume cost review.
//
// coach/planCheck moved to gemini-3.6-flash (GA 2026-07-21) — the reasoning/
// agentic-tool-calling tier, lower relative volume (owner-triggered growth/
// scout runs, student "ask AI to fix this"), where the newer model's
// agentic-planning improvement is worth the ~4x-per-call cost (measured
// against a real production research run: $0.083 -> $0.342 for the same
// token counts). See noThinkEffort() below for a Gemini-3-specific
// reasoning_effort incompatibility this swap surfaced.
export const GEMINI_MODELS = {
  suggest: "gemini-2.5-flash-lite", // cheap, high-volume (replaces claude-haiku)
  coach: "gemini-3.6-flash", // reasoning, multi-hop (replaces claude-sonnet)
  planCheck: "gemini-3.6-flash", // single-call plan analysis (replaces claude-sonnet)
};

// Gemini 3.x rejects reasoning_effort:"none" outright (400 INVALID_ARGUMENT)
// — its thinking_level vocabulary floors at "minimal" instead. Both are the
// correct "this call only emits already-decided JSON, thinking buys nothing"
// value for their respective family — empirically confirmed live (2026-08-09):
// "minimal" on gemini-3.6-flash gives 0 thinking tokens and clean,
// non-truncated JSON, identical in effect to "none" on gemini-2.5-flash.
// Needed because this codebase now runs a mixed fleet (suggest still on
// gemini-2.5-flash-lite, coach/planCheck on gemini-3.6-flash) and several
// call sites share code paths across both (e.g. agentHandler.js's corrective
// retry, agentLoop.js's forced-final) — a hardcoded "none" would 400 on the
// coach-tier calls that hit those same shared paths.
export function noThinkEffort(model) {
  return /^gemini-[3-9]/.test(model ?? "") ? "minimal" : "none";
}

// Google deprecated custom sampling (temperature/top_p/top_k): since
// gemini-3.6-flash they are pinned to defaults (a custom value has no effect),
// and upcoming models will 400 on any request that includes them. Only the
// 2.x family still honours temperature, so send it there and nowhere else.
// Still needed on gemini-2.5-flash-lite: suggest relies on 0.2 for stable JSON.
function supportsSampling(model) {
  return /^gemini-2/.test(model ?? "");
}

// Temperature per mode, keyed the same way as GEMINI_MODELS so every call
// site threads both through the same mode selector instead of hardcoding
// temperature separately. Gemini's default (1.0, applied whenever the field
// is omitted — the previous behavior) caused JSON-shape inconsistency on
// flash-lite's suggest/planCheck paths, which need low-variance structured
// output far more than they need creative variety. coach is a conversational
// multi-hop tool-calling loop, where more natural phrasing/reasoning variety
// is worth keeping.
export const GEMINI_TEMPERATURES = {
  suggest: 0.2,
  coach: 0.7,
  planCheck: 0.2,
};

export function safeParseJson(str, fallback = {}) {
  try {
    return JSON.parse(str);
  } catch {
    return fallback;
  }
}

// Shared JSON-from-model-text parser and single source of truth for pulling a
// JSON object out of a model's text response. Every call site that used to
// hand-roll `raw.replace(/```json|```/g, "").trim()` + a brace scan now
// delegates here: api/agent.js (parseFinalJson), api/chat.js
// (parseSuggestionJson), api/_lib/admin/ai.js (parseCoachJson), plus the
// professions/cortex/timetable callers that already used it. (api/_lib/admin/
// monitor.js parses its own bespoke shape and is intentionally not migrated.)
//
// Strips code fences, finds the first `{` (Gemini sometimes prepends prose
// before the JSON blob), then does a brace-balanced scan — string-aware
// (quotes and backslash-escapes inside string values don't count as
// structural braces) — so trailing prose AFTER the closing brace doesn't break
// parsing. Parses via safeParseJson() rather than reimplementing JSON.parse
// error handling. Returns null (not a fallback object) on unparseable input,
// so callers can distinguish "got valid JSON" from "got garbage" and respond
// accordingly (e.g. a 502, never persisting garbage).
export function parseModelJson(raw) {
  if (typeof raw !== "string") return null;
  const cleaned = raw.replace(/```json|```/g, "").trim();
  const start = cleaned.indexOf("{");
  if (start < 0) return null;
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < cleaned.length; i++) {
    const c = cleaned[i];
    if (esc) {
      esc = false;
      continue;
    }
    if (c === "\\" && inStr) {
      esc = true;
      continue;
    }
    if (c === '"') {
      inStr = !inStr;
      continue;
    }
    if (inStr) continue;
    if (c === "{") depth++;
    else if (c === "}") {
      if (--depth === 0) return safeParseJson(cleaned.slice(start, i + 1), null);
    }
  }
  return null;
}

// Map Gemini's OpenAI-compat usage object to the Anthropic-shaped structure
// stored in events.payload.tokens. Keeps the DB schema, budget SQL, and
// analytics queries unchanged after the provider switch.
//   input_tokens             — tokens NOT served from cache
//   output_tokens            — generated tokens
//   cache_read_input_tokens  — tokens served from Gemini's implicit cache (¼ price)
//   cache_creation_input_tokens — always 0 for Gemini (no per-call cache-write charge)
//   thinking_tokens          — reasoning/"thinking" tokens. When Gemini's
//     OpenAI-compat shim reports usage.completion_tokens_details.reasoning_tokens,
//     that count is a SUBSET of completion_tokens (already reflected in
//     output_tokens above) — it is surfaced here only for cost-model
//     transparency and must NOT be added on top of output_tokens again
//     (aiPricing.js's estimateCostUsd prices it at the output rate, which
//     double-charges only if a caller also double-adds it to output_tokens —
//     it does not). When that field is absent, total_tokens minus
//     prompt_tokens minus completion_tokens is the only case that represents
//     genuinely UNCOUNTED tokens (billed but not reflected in either input or
//     output above), so that delta is safe to add — floored at 0 in case a
//     future response reports total_tokens <= prompt+completion.
function normalizeUsage(openaiUsage) {
  if (!openaiUsage) return null;
  const cached = openaiUsage.prompt_tokens_details?.cached_tokens ?? 0;
  const prompt = openaiUsage.prompt_tokens ?? 0;
  const completion = openaiUsage.completion_tokens ?? 0;
  const reasoning = openaiUsage.completion_tokens_details?.reasoning_tokens;
  const thinking =
    reasoning ?? (openaiUsage.total_tokens != null ? Math.max(0, openaiUsage.total_tokens - prompt - completion) : 0);
  return {
    input_tokens: Math.max(0, prompt - cached),
    output_tokens: completion,
    cache_read_input_tokens: cached,
    cache_creation_input_tokens: 0,
    thinking_tokens: thinking,
  };
}

// Adds two normalized usage objects (or nullish) field-by-field. Used to
// accumulate partial usage across retry attempts (callModel's retry loop)
// since a retried-but-failed attempt's response can still carry a billed
// usage object that must not be lost when the next attempt succeeds/fails.
function sumUsage(a, b) {
  if (!a) return b ?? null;
  if (!b) return a;
  return {
    input_tokens: (a.input_tokens || 0) + (b.input_tokens || 0),
    output_tokens: (a.output_tokens || 0) + (b.output_tokens || 0),
    cache_read_input_tokens: (a.cache_read_input_tokens || 0) + (b.cache_read_input_tokens || 0),
    cache_creation_input_tokens: (a.cache_creation_input_tokens || 0) + (b.cache_creation_input_tokens || 0),
    thinking_tokens: (a.thinking_tokens || 0) + (b.thinking_tokens || 0),
  };
}

/**
 * Call the AI model via Gemini's OpenAI-compatible endpoint.
 * Accepts the same logical parameters as the old callAnthropic() so callers
 * need only swap the import. Messages must be in OpenAI role format:
 *   {role:"user"|"assistant"|"tool", content, tool_calls?, tool_call_id?}
 * Tools must carry {name, description, parameters} (JSON-Schema).
 *
 * @param {object} params
 * @param {string} params.model       e.g. "gemini-2.5-flash-lite"
 * @param {string} [params.system]    system prompt prepended as role:"system"
 * @param {Array}  params.messages    conversation in OpenAI format
 * @param {Array}  [params.tools]     [{name, description, parameters}]
 * @param {number} [params.max_tokens]
 * @param {number} [params.timeoutMs]  per-call timeout override (defaults to GEMINI_TIMEOUT_MS env or 55 s)
 * @param {object} [params.responseFormat]  e.g. {type:"json_object"} to force valid-JSON-only output
 *   (Gemini's OpenAI-compat endpoint honors this; prevents prose-wrapped/truncated JSON on JSON-only prompts)
 * @param {number} [params.temperature]  sampling temperature; omitted entirely from the request body
 *   (Gemini's own default applies) unless a caller passes one explicitly AND the model is gemini-2.x —
 *   gemini-3+ rejects/ignores custom sampling (see supportsSampling). See GEMINI_TEMPERATURES for the
 *   per-mode values callers should thread through.
 * @param {"none"|"minimal"|"low"|"medium"|"high"} [params.reasoningEffort]  Gemini's thinking budget, via
 *   the OpenAI-compat `reasoning_effort` field. Omitted entirely unless a caller passes it, so every
 *   existing call site keeps the model's default behavior. "none" is gemini-2.5-only — gemini-3.x
 *   rejects it with a 400; use noThinkEffort(model) (below) to pick the right value for either family.
 *
 *   Measured against the live endpoint before wiring this up, since the two families behave
 *   differently and the wrong value is actively harmful:
 *     - gemini-2.5-flash (coach/planCheck) thinks by default. On a trivial prompt that cost 119
 *       thinking tokens (total 297 vs 179 with "none") — billed at the output rate.
 *     - gemini-2.5-flash-lite (suggest) does NOT think by default, so "none" is a no-op there, but
 *       asking for "low" made it spend the whole budget thinking and return finish_reason "length"
 *       with 16 completion tokens. Thinking tokens count against max_tokens, so raising the effort
 *       on a JSON-emitting call truncates the answer.
 *   Hence: "none" on calls whose entire job is to emit already-decided JSON, and nothing at all on
 *   the reasoning hops.
 * @returns {Promise<{ok:boolean, status:number, text:string, toolCalls:Array, stopReason:string, usage:object|null, raw:object}>}
 */
export async function callModel({
  model,
  system,
  messages,
  tools,
  max_tokens,
  timeoutMs,
  responseFormat,
  temperature,
  reasoningEffort,
}) {
  const resolvedTimeout = timeoutMs ?? (Number(process.env.GEMINI_TIMEOUT_MS) || 55_000);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), resolvedTimeout);
  const callStart = Date.now();

  const openAiMessages = system ? [{ role: "system", content: system }, ...messages] : messages;
  const body = JSON.stringify({
    model,
    max_tokens,
    ...(temperature != null && supportsSampling(model) ? { temperature } : {}),
    messages: openAiMessages,
    ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
    ...(responseFormat ? { response_format: responseFormat } : {}),
    ...(tools?.length
      ? {
          tools: tools.map((t) => ({
            type: "function",
            function: {
              name: t.name,
              description: t.description || "",
              parameters: t.parameters ?? { type: "object", properties: {} },
            },
          })),
        }
      : {}),
  });

  const maxRetries = envInt("GEMINI_MAX_RETRIES", 3);
  const retryBaseMs = envInt("GEMINI_RETRY_BASE_MS", 300);

  // Usage summed across retryable-but-failed attempts (a 429/5xx response
  // body can still carry a billed usage object — Gemini bills the attempt
  // even when it tells the caller to retry). Declared before
  // networkErrorResult() so that closure sees the current value at call
  // time (it's only invoked after this may have been mutated below).
  let accumulatedUsage = null;

  const networkErrorResult = (err) => {
    clearTimeout(timer);
    const isTimeout = err.name === "AbortError";
    return {
      ok: false,
      status: isTimeout ? 504 : 0,
      text: "",
      toolCalls: [],
      stopReason: isTimeout ? "timeout" : "network_error",
      usage: accumulatedUsage,
      raw: { error: err.message },
    };
  };

  let response;
  for (let attempt = 0; ; attempt++) {
    let fetchErr = null;
    try {
      response = await fetch(GEMINI_URL, {
        method: "POST",
        signal: controller.signal,
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${process.env.GEMINI_API_KEY}`,
        },
        body,
      });
    } catch (err) {
      fetchErr = err;
    }

    // Never retry a timeout (AbortError) — the whole budget is already spent.
    if (fetchErr?.name === "AbortError") return networkErrorResult(fetchErr);

    const isNetworkError = !!fetchErr;
    const isRetryableStatus = !isNetworkError && RETRYABLE_STATUSES.has(response.status);

    // Success, or a non-retryable status (2xx/3xx, other 4xx, or 504) — stop
    // retrying and fall through to normal response handling below.
    if (!isNetworkError && !isRetryableStatus) break;

    if (attempt >= maxRetries) {
      // Retries exhausted: network errors return the standard error shape,
      // exhausted retryable HTTP statuses fall through with the last response.
      if (isNetworkError) return networkErrorResult(fetchErr);
      break;
    }

    const elapsed = Date.now() - callStart;
    const remaining = resolvedTimeout - elapsed;
    if (remaining < MIN_ATTEMPT_MS) {
      if (isNetworkError) return networkErrorResult(fetchErr);
      break; // not enough budget left for another attempt — return current response
    }

    // Peek the failed attempt's body for a billed usage object before
    // retrying — clone() so the original `response` is left untouched for
    // the eventual final-attempt read below (a Response body can only be
    // consumed once). Best-effort: a retryable HTTP status rarely carries a
    // JSON body with usage, but when it does (e.g. a 5xx returned after
    // partial billed processing), it must not be silently dropped.
    if (!isNetworkError) {
      const attemptUsage = await response
        .clone()
        .json()
        .then((j) => normalizeUsage(j?.usage))
        .catch(() => null);
      if (attemptUsage) accumulatedUsage = sumUsage(accumulatedUsage, attemptUsage);
    }

    const retryAfterMs = isNetworkError ? null : parseRetryAfterMs(response.headers?.get?.("retry-after"));
    const backoffMs = Math.min(retryBaseMs * 2 ** attempt, RETRY_BACKOFF_CAP_MS);
    const jitter = Math.random() * backoffMs * 0.2;
    const delayMs = Math.max(0, Math.min(retryAfterMs ?? backoffMs + jitter, remaining - MIN_ATTEMPT_MS));

    logRetryAttempt({
      model,
      attempt: attempt + 1,
      maxRetries,
      status: isNetworkError ? 0 : response.status,
      reason: isNetworkError ? "network_error" : `http_${response.status}`,
      delayMs: Math.round(delayMs),
    });

    await sleep(delayMs);
  }
  clearTimeout(timer);

  let raw;
  try {
    raw = await response.json();
  } catch (_err) {
    // Non-JSON body (e.g. a 5xx HTML error page) — preserve the
    // "always resolves to a result/error-shape" contract rather than
    // throwing a SyntaxError. Same shape as networkErrorResult() above.
    return {
      ok: false,
      status: response.status,
      text: "",
      toolCalls: [],
      stopReason: "parse_error",
      usage: accumulatedUsage,
      raw: { error: "non-JSON response body" },
    };
  }
  const choice = raw.choices?.[0];
  const message = choice?.message;
  const stopReason = choice?.finish_reason ?? "";
  const text = message?.content ?? "";
  const toolCalls = (message?.tool_calls ?? []).map((tc) => {
    const argsRaw = tc.function?.arguments ?? "{}";
    return {
      id: tc.id,
      name: tc.function?.name,
      argsRaw,
      args: safeParseJson(argsRaw),
      // Gemini 3.x only: an opaque per-function-call signature that MUST be
      // echoed back verbatim when this tool-call turn is re-sent on a later
      // hop, or the API rejects the whole request. See toolCallMessage().
      // Undefined on gemini-2.5 (which doesn't emit or require it).
      thoughtSignature: tc.extra_content?.google?.thought_signature,
    };
  });

  return {
    ok: response.ok,
    status: response.status,
    text,
    toolCalls,
    stopReason,
    usage: sumUsage(accumulatedUsage, normalizeUsage(raw.usage)),
    raw,
  };
}

/**
 * Build the OpenAI-format assistant turn that re-sends a model's tool-call
 * request on the next hop, from callModel()'s normalized `toolCalls`.
 *
 * Exists because Gemini 3.x added a hard requirement the 2.5 family didn't
 * have: every functionCall part carries an opaque `thought_signature`, and
 * re-sending that tool-call turn WITHOUT it fails the whole request with
 * `400 INVALID_ARGUMENT: Function call is missing a thought_signature in
 * functionCall parts`. Verified live against gemini-3.6-flash on 2026-08-10:
 * the signature is per-tool-call (`tool_calls[i].extra_content.google.
 * thought_signature`), never message-level, and echoing it back verbatim
 * turns that same 400 into a 200. Only multi-hop runs hit it — a single hop
 * that answers directly never re-sends the turn — which is exactly why it
 * has to be handled here rather than left to fail intermittently in prod.
 *
 * The field is simply absent on gemini-2.5 responses, so the spread is a
 * no-op there and this stays safe for the mixed model fleet.
 *
 * @param {string|null} text  the assistant's accompanying content, if any
 * @param {Array<{id:string, name:string, argsRaw:string, thoughtSignature?:string}>} toolCalls
 */
export function toolCallMessage(text, toolCalls) {
  return {
    role: "assistant",
    content: text || null,
    tool_calls: toolCalls.map((tc) => ({
      id: tc.id,
      type: "function",
      function: { name: tc.name, arguments: tc.argsRaw },
      ...(tc.thoughtSignature ? { extra_content: { google: { thought_signature: tc.thoughtSignature } } } : {}),
    })),
  };
}

const GEMINI_NATIVE_URL = (model) => `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;

// Gemini's OpenAI-compat shim (GEMINI_URL, callModel() above) doesn't expose
// live Google Search grounding — that's only on the native generateContent
// endpoint, with tools:[{google_search:{}}]. Used by api/professions-lookup.js
// to answer an off-list career ambition with citations, instead of a plain
// parametric-knowledge guess. Same GEMINI_API_KEY, no new credential.
//
// @param {object} params
// @param {string} params.model     e.g. GEMINI_MODELS.coach
// @param {string} params.prompt   plain text prompt (no system/tool-calling support here)
// @param {number} [params.timeoutMs]
// @returns {Promise<{ok:boolean, status:number, text:string, citationUrls:string[], usage:object|null, raw:object}>}
export async function callGroundedSearch({ model, prompt, timeoutMs }) {
  const resolvedTimeout = timeoutMs ?? (Number(process.env.GEMINI_TIMEOUT_MS) || 55_000);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), resolvedTimeout);

  const body = JSON.stringify({
    contents: [{ parts: [{ text: prompt }] }],
    tools: [{ google_search: {} }],
  });

  let response;
  try {
    // Key in a header, never the query string (register CTL-55): a URL is
    // what proxies, error messages and request logs record verbatim.
    response = await fetch(GEMINI_NATIVE_URL(model), {
      method: "POST",
      signal: controller.signal,
      headers: { "Content-Type": "application/json", "x-goog-api-key": process.env.GEMINI_API_KEY },
      body,
    });
  } catch (err) {
    clearTimeout(timer);
    const isTimeout = err.name === "AbortError";
    return {
      ok: false,
      status: isTimeout ? 504 : 0,
      text: "",
      citationUrls: [],
      usage: null,
      raw: { error: err.message },
    };
  }
  clearTimeout(timer);

  let raw;
  try {
    raw = await response.json();
  } catch (_err) {
    // Non-JSON body (e.g. a 5xx HTML error page) — preserve the
    // "always resolves" contract. Same shape as the network-error
    // catch above.
    return {
      ok: false,
      status: response.status,
      text: "",
      citationUrls: [],
      usage: null,
      raw: { error: "non-JSON response body" },
    };
  }
  const candidate = raw.candidates?.[0];
  const text = (candidate?.content?.parts ?? []).map((p) => p.text ?? "").join("");
  const groundingChunks = candidate?.groundingMetadata?.groundingChunks ?? [];
  // .uri is Google's opaque grounding-api-redirect link, not the resolved
  // source URL — it never contains the actual domain (e.g. linkedin.com).
  // .title is where Gemini surfaces the source's site/page name, so callers
  // that need to detect a specific source (e.g. "did this cite LinkedIn?")
  // must check citationTitles, not citationUrls.
  const citationUrls = groundingChunks.map((c) => c.web?.uri).filter(Boolean);
  const citationTitles = groundingChunks.map((c) => c.web?.title).filter(Boolean);

  // The native generateContent endpoint reports usage as usageMetadata, not
  // OpenAI-compat's `usage` — a different shape than normalizeUsage() above
  // handles, so it's mapped inline here into the same normalized 5-field
  // shape stored in events.payload.tokens. thoughtsTokenCount is Gemini's
  // grounded-search "thinking" tokens (query planning / result synthesis);
  // no double-count risk here since there's no separate completion_tokens
  // field on this endpoint to have already included it.
  const um = raw.usageMetadata;
  const cachedTokens = um?.cachedContentTokenCount ?? 0;
  const usage = um
    ? {
        input_tokens: Math.max(0, (um.promptTokenCount ?? 0) - cachedTokens),
        output_tokens: um.candidatesTokenCount ?? 0,
        cache_read_input_tokens: cachedTokens,
        cache_creation_input_tokens: 0,
        thinking_tokens: um.thoughtsTokenCount ?? 0,
      }
    : null;

  return { ok: response.ok, status: response.status, text, citationUrls, citationTitles, usage, raw };
}

// Statuses that indicate the AI dependency itself is unhealthy, for the "ai"
// circuit breaker (api/_lib/circuitBreaker.js) — the same transient upstream
// failures callModel() already retries (RETRYABLE_STATUSES) plus a timeout
// (504) and network failure (status 0), which retrying couldn't recover from
// within budget but still signal an unhealthy dependency. Non-transient 4xx
// (400/401/403/404/...) are caller-side errors, not a dependency outage, so
// they do NOT count against the breaker.
const AI_BREAKER_TRIP_STATUSES = new Set([...RETRYABLE_STATUSES, 504, 0]);

function isTransientAiFailure(result) {
  return !result.ok && AI_BREAKER_TRIP_STATUSES.has(result.status);
}

const circuitOpenResult = () => ({
  ok: false,
  status: 503,
  text: "",
  toolCalls: [],
  stopReason: "circuit_open",
  usage: null,
  raw: { error: "AI temporarily unavailable" },
});

/**
 * callModel(), wrapped by the "ai" circuit breaker. Same params and return
 * shape as callModel() itself — callModel()'s own exported signature/behavior
 * is untouched; this is an additive entry point for callers that want
 * breaker protection (api/_lib/agentLoop.js, api/chat.js).
 *
 * callModel() resolves rather than throws on an HTTP-level failure, so a
 * transient upstream failure (isTransientAiFailure) is promoted to a thrown
 * error inside the breaker's tracked call so it actually counts toward
 * tripping the breaker, then converted back to the normal result shape
 * either way. When the breaker is open, resolves the same shape a transient
 * failure would (status 503, stopReason "circuit_open") without calling out
 * to Gemini at all.
 *
 * @param {Parameters<typeof callModel>[0]} params
 * @returns {ReturnType<typeof callModel>}
 */
export async function callModelGuarded(params) {
  try {
    return await withBreaker(
      "ai",
      async () => {
        const result = await callModel(params);
        if (isTransientAiFailure(result)) {
          const err = new Error(`ai call failed: status ${result.status}`);
          err.callResult = result;
          throw err;
        }
        return result;
      },
      { fallback: (err) => err?.callResult ?? circuitOpenResult() }
    );
  } catch (err) {
    // withBreaker only routes through `fallback` when the breaker was
    // already open before this call; a single failure recorded while still
    // closed/half-open is rethrown (correctly, from the breaker's point of
    // view) after recordFailure(). Catch it here too so callModelGuarded
    // NEVER throws — same "always resolves" contract as callModel() itself.
    return err?.callResult ?? circuitOpenResult();
  }
}

const groundedCircuitOpenResult = () => ({
  ok: false,
  status: 503,
  text: "",
  citationUrls: [],
  citationTitles: [],
  usage: null,
  raw: { error: "AI temporarily unavailable" },
});

/**
 * callGroundedSearch(), wrapped by the same "ai" circuit breaker as
 * callModelGuarded() — a grounded-search outage is the same underlying
 * Gemini dependency, so it should trip/observe the same breaker state.
 * @param {Parameters<typeof callGroundedSearch>[0]} params
 * @returns {ReturnType<typeof callGroundedSearch>}
 */
export async function callGroundedSearchGuarded(params) {
  try {
    return await withBreaker(
      "ai",
      async () => {
        const result = await callGroundedSearch(params);
        if (isTransientAiFailure(result)) {
          const err = new Error(`grounded search failed: status ${result.status}`);
          err.callResult = result;
          throw err;
        }
        return result;
      },
      { fallback: (err) => err?.callResult ?? groundedCircuitOpenResult() }
    );
  } catch (err) {
    return err?.callResult ?? groundedCircuitOpenResult();
  }
}

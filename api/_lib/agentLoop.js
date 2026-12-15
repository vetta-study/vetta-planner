// Tool-use loop, now provider-agnostic via api/_lib/aiProvider.js.
// Conversation is maintained in OpenAI-compat format throughout:
//   tool call request: { role:"assistant", content, tool_calls:[{id,type,function:{name,arguments}}] }
//   tool call result:  { role:"tool", tool_call_id, content }
// runAgent()'s public signature and return shape { ok, status, data, hops } are
// unchanged so api/agent.js needs no edits at the call site. data.text carries
// the final text; data.usage is the normalized 4-field token object.
//
// Tenant isolation is preserved: ctx (carrying tenantId/plan/rulesConfig/
// allCourses) is still injected server-side before the model is called —
// tool impls still source data from ctx, never from model-supplied input.

import { callModelGuarded, noThinkEffort, toolCallMessage } from "./aiProvider.js";

const USAGE_FIELDS = ["input_tokens", "output_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"];

// Sums the 4-field usage object across every model call in an agent run —
// a multi-hop run makes N model calls but only logs ONE ai_call event, so
// that event's usage must be the total, not just the final hop's (which is
// all r.usage alone would give the caller).
export function addUsage(total, usage) {
  if (!usage) return total;
  const next = total ? { ...total } : Object.fromEntries(USAGE_FIELDS.map((f) => [f, 0]));
  for (const f of USAGE_FIELDS) next[f] = (next[f] || 0) + (usage[f] || 0);
  return next;
}

const toResult = (r, hops, totalUsage) => ({
  ok: r.ok,
  status: r.status,
  data: { text: r.text, usage: addUsage(totalUsage, r.usage), stopReason: r.stopReason },
  hops,
});

// Run a tool impl without letting a single tool fault crash the whole agent
// run — the model sees {error} as the tool result and can route around it.
async function safeRun(impl, input, ctx) {
  try {
    return await impl(input || {}, ctx);
  } catch (err) {
    return { error: err?.message || "tool failed" };
  }
}

/**
 * @param {object} params
 * @param {string} params.model
 * @param {string} [params.system]
 * @param {Array<{role: "user"|"assistant"|"tool", content: any}>} params.messages  OpenAI format
 * @param {Array<{name:string, description:string, parameters:object}>} [params.tools]
 * @param {Record<string, (input: object, ctx: object) => Promise<object>>} [params.toolImpls]
 * @param {object} [params.ctx]          injected context (tenantId, plan, rulesConfig, allCourses) — NEVER model-supplied
 * @param {number} [params.maxHops]      tool-call step budget (default 5) — bounds cost/latency and prevents infinite loops
 * @param {number} [params.max_tokens]
 * @param {number} [params.temperature]  sampling temperature, passed through unchanged to every
 *   tool-hop call this run makes — see aiProvider.js's GEMINI_TEMPERATURES for the per-mode value
 *   callers should pass.
 * @param {number} [params.finalTemperature]  W2-5/H8 — sampling temperature for the forced-final
 *   call ONLY (same scoping as responseFormat below); defaults to `temperature` when omitted, so
 *   existing callers that don't pass it keep their prior behavior unchanged. Lets a mode reason at
 *   a higher temperature over its tool-hops while still producing its final strict-JSON answer at a
 *   low temperature — see api/agent.js's MODE_CONFIG.coach for the motivating case (0.7 tool-hops,
 *   0.2 final).
 * @param {object} [params.responseFormat]  C2 — passed ONLY to the forced-final call below (tools:[]),
 *   never to a tool-hop call: every hop-loop call (including the one that naturally returns the final
 *   answer without exhausting maxHops) still has `tools` attached, since the model decides per-call
 *   whether to call a tool or answer — combining a JSON-only response_format with tool definitions
 *   is not a combination most OpenAI-compatible APIs support. See api/_lib/aiSchemas.js.
 * @param {(step: {name: string, status: "running"|"done"|"error"}) => void} [params.onToolStep]
 *   Optional progress hook, fired right before and after each tool impl runs
 *   (lets api/agent.js stream {type:"tool",...} SSE frames without runAgent
 *   knowing anything about HTTP/SSE itself).
 * @param {number} [params.deadlineMs]  W3-3/H7 — absolute Date.now()-based deadline for the
 *   WHOLE run (every hop + the forced-final call), not a per-call timeout. Without this, each
 *   hop gets its own fresh ~55s AbortController (aiProvider.js) — a run with several hops plus
 *   the forced-final/corrective calls can worst-case exceed Vercel's maxDuration (api/agent.js
 *   sets 60s) even though every individual call "succeeded" within its own budget, killing the
 *   function mid-stream with no terminal SSE frame. When set: each call's `timeoutMs` becomes
 *   whatever remains of the deadline minus a 2s flush reserve (capped at the usual ~55s
 *   default, never raised above it); once fewer than ~3s remain, no further tool hop is
 *   attempted — the loop exits straight to the forced-final section, and if even that can't fit
 *   in the remaining budget, the run resolves `{ok:false, status:504, stopReason:"deadline_exceeded"}`
 *   instead of starting a call that would just get killed by the platform timeout anyway. Omit
 *   (the default) to keep every pre-existing caller's unbounded-per-call behavior unchanged.
 * @returns {Promise<{ok: boolean, status: number, data: {text:string, usage:object|null, stopReason:string}, hops: number}>}
 */
export async function runAgent({
  model,
  system,
  messages,
  tools = [],
  toolImpls = {},
  ctx = {},
  maxHops = 5,
  max_tokens = 4096,
  temperature,
  finalTemperature,
  responseFormat,
  onToolStep,
  deadlineMs,
}) {
  const convo = messages.slice();
  let hops = 0;
  let totalUsage = null;

  // W3-3/H7 — see deadlineMs's doc comment above. Reserve 2s so the model's
  // response still has time to actually flush back to the client before the
  // platform's own hard timeout fires; below MIN_REMAINING_MS there isn't
  // enough budget left to safely start another call at all.
  const RESPONSE_FLUSH_RESERVE_MS = 2_000;
  const MIN_REMAINING_MS = 3_000;
  // Budget the hop loop must leave behind for the forced-final call. Without
  // it, the loop guard and the forced-final guard were the same predicate, so
  // any run the deadline actually stopped went: `deadlineExceeded()` breaks the
  // loop -> `deadlineExceeded()` is still true a microsecond later -> return
  // 504 with an empty answer. The reserve the loop's own comment describes was
  // never actually reserved. A tool hop plus its round-trip needs meaningfully
  // more headroom than the final call, so stop hopping this much earlier.
  const FINAL_CALL_RESERVE_MS = 12_000;
  // Mirrors aiProvider.js's own GEMINI_TIMEOUT_MS default — the deadline-based
  // timeout is a ceiling additional to that default, never a way to grant a
  // single call MORE time than it would otherwise get.
  const DEFAULT_CALL_TIMEOUT_MS = Number(process.env.GEMINI_TIMEOUT_MS) || 55_000;

  function deadlineExceeded() {
    return deadlineMs != null && deadlineMs - Date.now() < MIN_REMAINING_MS;
  }
  // Stricter than deadlineExceeded(): once at least one hop has run, stop
  // hopping early enough that the forced-final call still fits. The `hops > 0`
  // condition matters — applying the reserve to the FIRST hop would make a
  // short-budget run do nothing at all, which is strictly worse than doing one
  // hop and answering from it.
  function hopBudgetExhausted() {
    if (deadlineMs == null) return false;
    const remaining = deadlineMs - Date.now();
    if (remaining < MIN_REMAINING_MS) return true;
    return hops > 0 && remaining < MIN_REMAINING_MS + FINAL_CALL_RESERVE_MS;
  }
  function callTimeoutMs() {
    if (deadlineMs == null) return undefined;
    const remaining = deadlineMs - Date.now() - RESPONSE_FLUSH_RESERVE_MS;
    return Math.max(0, Math.min(DEFAULT_CALL_TIMEOUT_MS, remaining));
  }
  const deadlineExceededResult = () => ({
    ok: false,
    status: 504,
    data: { text: "", usage: totalUsage, stopReason: "deadline_exceeded" },
    hops,
  });

  while (hops < maxHops) {
    // Not enough budget left to safely run another hop AND still fit the
    // forced-final call afterwards — stop hopping now rather than spend the
    // little remaining budget on a tool round-trip and have nothing left for
    // an actual answer.
    if (hopBudgetExhausted()) break;
    const result = await callModelGuarded({
      model,
      system,
      messages: convo,
      tools,
      max_tokens,
      temperature,
      timeoutMs: callTimeoutMs(),
    });
    if (!result.ok) return toResult(result, hops, totalUsage);
    if (result.stopReason !== "tool_calls") {
      // The model answered instead of calling a tool. Normally that IS the
      // final answer — but Gemini also reaches this branch when it returns a
      // completely empty candidate: `finish_reason:"stop"`, `completion_tokens:0`
      // and a bare `{"role":"assistant"}` message with neither content nor
      // tool_calls. Returning that as the answer hands the caller `text:""`,
      // which parses to nothing, fails schema validation, and burns the whole
      // corrective-retry + deterministic-repair path for a suggestion the model
      // never actually declined to give. Measured on 6 of 21 live golden cases.
      //
      // An empty reply is therefore treated as "no answer yet" rather than "the
      // answer": fall through to the forced-final section below, which re-asks
      // with `tools:[]` + the caller's responseFormat (JSON enforced) +
      // finalTemperature — the same call that already produces clean JSON on
      // every run that exhausts maxHops. `result.usage` is still accumulated so
      // the empty attempt's billed tokens are never lost.
      if (String(result.text ?? "").trim() !== "") {
        return toResult(result, hops, totalUsage);
      }
      totalUsage = addUsage(totalUsage, result.usage);
      break;
    }
    totalUsage = addUsage(totalUsage, result.usage);

    hops++;

    // Append the assistant's tool-call turn in OpenAI format. Built via
    // toolCallMessage() so each call carries back its Gemini-3.x
    // thought_signature — without it the NEXT hop 400s outright.
    convo.push(toolCallMessage(result.text, result.toolCalls));

    // Run each requested tool and collect results in order before appending,
    // so the conversation stays deterministically ordered even when tool impls
    // complete at different speeds.
    const toolResultMessages = await Promise.all(
      result.toolCalls.map(async (tc) => {
        onToolStep?.({ name: tc.name, status: "running" });
        const impl = toolImpls[tc.name];
        const out = impl ? await safeRun(impl, tc.args, ctx) : { error: `unknown tool: ${tc.name}` };
        onToolStep?.({ name: tc.name, status: out?.error ? "error" : "done" });
        return { role: "tool", tool_call_id: tc.id, content: JSON.stringify(out) };
      })
    );
    convo.push(...toolResultMessages);
  }

  // Hop budget (or the deadline, W3-3/H7) exhausted — force a final answer
  // with tools removed so the model can't request another tool call and must
  // produce text instead. Safe to pass responseFormat here (unlike every
  // call above): tools:[] means there's no tool-calling/JSON-mode conflict.
  // If even the forced-final call can't fit in what's left of the deadline,
  // don't start it — it would just get killed by the platform's own hard
  // timeout with no chance to flush a response. Resolve a distinct
  // deadline_exceeded result instead so the caller (api/agent.js) can emit an
  // explicit terminal SSE error frame rather than the function being killed
  // silently mid-stream.
  if (deadlineExceeded()) return deadlineExceededResult();

  const final = await callModelGuarded({
    model,
    system,
    messages: convo,
    tools: [],
    max_tokens,
    // W2-5/H8 — falls back to `temperature` when the caller didn't pass
    // finalTemperature, so this is a no-op for every pre-existing caller.
    temperature: finalTemperature ?? temperature,
    responseFormat,
    // This call's only job is to emit the JSON for a decision the tool hops
    // already made, so thinking buys nothing here — and on gemini-2.5-flash it
    // is billed at the output rate AND counted against max_tokens, which is how
    // a long answer gets truncated mid-object. See callModel's reasoningEffort
    // doc for the measurements. Only applied when the caller asked for a
    // specific response format, i.e. when this really is a formatting call.
    // noThinkEffort (not a hardcoded "none") because this generic loop is
    // shared across a mixed model fleet — gemini-3.x 400s on "none".
    reasoningEffort: responseFormat ? noThinkEffort(model) : undefined,
    timeoutMs: callTimeoutMs(),
  });
  return toResult(final, hops, totalUsage);
}

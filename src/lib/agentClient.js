// Client for the tool-calling agent endpoint (/api/agent): the SSE reader,
// error classification for student-facing copy, and the progress-step
// labels. Moved out of src/hooks/usePlanAI.js; behaviour unchanged.

import { AI_MONTHLY_CAP } from "./aiLimits.js";
import { t } from "./i18n.js";
import { isPublicVisitor, PUBLIC_VISITOR_AI_MESSAGE } from "./publicPlanner.js";
import { getActiveTenantSlug } from "./tenant.js";

function _friendlyAgentError(raw) {
  return raw.includes("Monthly limit")
    ? raw.replace("Monthly limit reached: ", `You've used all ${AI_MONTHLY_CAP} AI suggestions this month. `)
    : raw.includes("Rate limit")
      ? "Too many requests — please wait a moment before trying again."
      : raw;
}

// W3-5/M6 — every distinguishable failure bucket the server can actually
// hand back (see the doc comments on callAgent's throw sites below), so
// _onAskAiError can show
// specific copy instead of collapsing everything into "Could not reach AI."
// aiRequestGuard.js does not currently return a Retry-After header/field on
// any 429 — checked before writing this — so there is nothing to surface for
// that; revisit if/when it does.
// docs/analytics-spec.md §10 tile 15. Split out of askAI's .catch so the one
// part with real branching is testable — the hook itself has no renderHook
// harness; the tests live in agentClient.test.js.
//
// The distinction it draws is the reason quality_ai_error exists at all:
// apiFetch's captureApiError already reports every failure that arrives as an
// HTTP error status, but a mid-stream error frame rides an already-committed
// 200 and is invisible there. "stream" is that case. Never the message — it is
// model/server prose.
export function _aiErrorEvent(err, mode) {
  const status = typeof err?.status === "number" ? err.status : null;
  return { mode, status_code: status, error_type: status === null ? "stream" : "http" };
}

export function _classifyAgentError(err) {
  const status = err.status;
  const stopReason = err.stopReason;
  const em = err.message || "";
  // callAgent refused before any request: a signed-out public-planner visitor.
  if (err.publicVisitor) return PUBLIC_VISITOR_AI_MESSAGE;
  // Every AI route requires sign-in (2026-09-23), so a 401 means the Clerk
  // session lapsed mid-visit — say so instead of a generic failure.
  if (status === 401) {
    return "Your session has expired. Please sign in again.";
  }
  if (em.includes("Monthly AI budget reached for this tenant") || (em.includes("tenant") && em.includes("budget"))) {
    return "AI suggestions are unavailable because this university's monthly AI budget has been reached.";
  }
  if (status === 429 || em.includes("Rate limit") || em.includes("Monthly limit") || em.includes("AI suggestions")) {
    // _friendlyAgentError already rewrote the monthly-cap message into
    // student-facing prose; the hourly-burst one is still the generic
    // "Rate limit: ..." server string at this point.
    return em.includes("all ") ? em : "Too many requests — please wait a moment before trying again.";
  }
  if (
    status === 503 ||
    stopReason === "circuit_open" ||
    em.includes("temporarily at capacity") ||
    em.includes("temporarily unavailable")
  ) {
    return "The AI is temporarily unavailable — please try again in a minute.";
  }
  if (stopReason === "deadline_exceeded" || em.includes("deadline_exceeded")) {
    return "That took longer than expected — please try again, or try a shorter request.";
  }
  // api/agent.js's verifier rejection (an SSE error frame, so no status). The
  // raw server string is "Manual review is required" — useless to a student, and
  // it reached German students untranslated.
  if (em.includes("fully verified repair")) {
    return "The AI couldn't find a change that fits your plan's rules. Adjust your plan or your request and try again.";
  }
  if (err.name === "TypeError" || em.includes("Failed to fetch") || em.includes("NetworkError")) {
    return "Connection problem — check your internet and try again.";
  }
  return null; // no specific bucket matched — caller falls back to its existing generic copy
}

// Transport for the tool-calling agent (api/agent.js). It returns
// {reasoning, courses, _aiRemaining, _courseStats} already parsed server-side.
//
// Phase 3: always requests SSE (`stream:true`) so multi-hop coach/review
// runs can report progress via `onStep({name,status})` before the terminal
// result lands. If the server ever answers with a plain JSON body instead
// (e.g. a pre-stream validation/rate-limit error, which never opens the
// stream), that's handled as a normal non-streaming response — no separate
// non-streaming code path to keep in sync.
// `onFirstFrame` (W4 latency) is invoked once, the first time a `data:` frame
// parses — the moment the server stops being silent and the progress label
// appears. It is NOT a first *token*: this endpoint streams
// `{type:"tool",name,status}` step frames and one terminal `result`
// (api/_lib/agentHandler.js:799,1103), never model tokens. It is never called
// on the non-streaming branch below, which by construction has no frames.
export async function callAgent(payload, onStep, onFirstFrame) {
  // AI is sign-in only (no public spend): refuse before any request.
  if (isPublicVisitor()) throw Object.assign(new Error(PUBLIC_VISITOR_AI_MESSAGE), { publicVisitor: true });
  var headers = { "Content-Type": "application/json" };
  try {
    if (typeof window !== "undefined" && window.Clerk && window.Clerk.session) {
      const token = await window.Clerk.session.getToken();
      if (token) headers.Authorization = `Bearer ${token}`;
    }
  } catch (_) {}
  var r = await fetch("/api/agent", {
    method: "POST",
    headers: headers,
    body: JSON.stringify({ ...payload, tenant: getActiveTenantSlug(), stream: true }),
  });
  var contentType = r.headers?.get?.("content-type") || "";
  if (!contentType.includes("text/event-stream") || !r.body?.getReader) {
    const text = await r.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch (_) {
      throw new Error(`Invalid API response: ${text.slice(0, 200)}`);
    }
    if (!r.ok) {
      const raw =
        typeof data.error === "string" ? data.error : data.error?.message || `API request failed (${r.status})`;
      const err = new Error(_friendlyAgentError(raw));
      // W3-5/M6 — real HTTP status IS available here (this branch only ever
      // runs for a pre-stream failure: bad mode/missing message, a rate-limit
      // or budget-guard rejection — headers haven't been committed to SSE
      // yet), unlike the mid-stream error frame below where the response is
      // already a 200 SSE stream. Lets _classifyAgentError distinguish a 429
      // from a 503 without string-matching the message alone.
      err.status = r.status;
      // `error` is a plain student-readable string and `stopReason` is its
      // sibling (api/agent.js); older responses nested it inside `error`, so
      // both shapes are read here rather than only the current one.
      err.stopReason = data.stopReason || data.error?.stopReason || null;
      throw err;
    }
    return data;
  }
  var reader = r.body.getReader();
  var decoder = new TextDecoder();
  var buf = "";
  var result = null;
  var errPayload = null;
  var errStopReason = null;
  var sawFrame = false;
  while (true) {
    const chunk = await reader.read();
    if (chunk.done) break;
    buf += decoder.decode(chunk.value, { stream: true });
    const frames = buf.split("\n\n");
    buf = frames.pop();
    for (let i = 0; i < frames.length; i++) {
      const line = frames[i].trim();
      if (!line.startsWith("data:")) continue;
      let evt;
      try {
        evt = JSON.parse(line.slice(5).trim());
      } catch (_) {
        continue;
      }
      if (onFirstFrame && !sawFrame) {
        sawFrame = true; // once only, whatever the frame turns out to be
        try {
          onFirstFrame();
        } catch (_) {
          // A timing failure must never abort the stream it is measuring.
        }
      }
      if (evt.type === "tool") {
        if (onStep) onStep(evt);
      } else if (evt.type === "result") result = evt;
      else if (evt.type === "error") {
        errPayload = evt.error;
        // Sibling of `error` on the frame, not a property of it — reading only
        // evt.error would silently drop the one field that lets
        // _classifyAgentError tell a timeout from an outage.
        errStopReason = evt.stopReason || null;
      }
    }
  }
  if (errPayload) {
    const rawErr = typeof errPayload === "string" ? errPayload : errPayload?.message || "API request failed";
    const err = new Error(_friendlyAgentError(rawErr));
    // W3-5/M6/W3-3 — an error frame on an already-open SSE stream has no real
    // HTTP status of its own (the response already committed to 200) — the
    // one thing it DOES carry is agentLoop.js's `stopReason` (e.g.
    // "deadline_exceeded" from the run-level deadline, or "circuit_open" from
    // the AI circuit breaker), which is exactly what api/agent.js forwards as
    // `data`/`errPayload` in this path.
    err.stopReason = errStopReason || (typeof errPayload === "object" && errPayload?.stopReason) || null;
    throw err;
  }
  if (!result) throw new Error("Unexpected response from AI (no content). Please try again.");
  return result;
}

// Human-readable progress line per agent tool (api/_lib/agentTools.js names)
// for the SSE reader above — shown while the coach/review agent is mid-hop.
var AGENT_STEP_LABELS = {
  validate_plan: "Validating your plan…",
  compute_constraints: "Checking EC and category gaps…",
  check_prerequisites: "Checking prerequisites…",
  search_courses: "Searching the course catalogue…",
  get_peer_recommendations: "Looking at peer electives…",
  get_affinity_recommendations: "Matching courses to your interests…",
  get_known_pitfalls: "Checking for known pitfalls…",
  get_acceptance_rates: "Checking course acceptance rates…",
};
export function agentStepLabel(evt) {
  return t((evt && AGENT_STEP_LABELS[evt.name]) || "Thinking…");
}

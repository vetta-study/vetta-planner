// Error classification, the quality_ai_error payload, and the SSE client's
// wire contract with api/agent.js. Moved from src/hooks/usePlanAI.test.js
// with the code (src/lib/agentClient.js).
import { afterEach, describe, expect, it, vi } from "vitest";
import { de } from "../i18n/de.js";
import { _aiErrorEvent, callAgent as _callAgent, _classifyAgentError } from "./agentClient.js";
import { PUBLIC_VISITOR_AI_MESSAGE, setPublicVisitor } from "./publicPlanner.js";

function err(message, extra = {}) {
  const e = new Error(message);
  Object.assign(e, extra);
  return e;
}

describe("_classifyAgentError", () => {
  it("returns null for a message it doesn't recognize (caller falls back to its own generic copy)", () => {
    expect(_classifyAgentError(err("something totally unrelated"))).toBeNull();
  });

  it("tells a signed-out caller (401) that the session expired", () => {
    expect(_classifyAgentError(err("Sign-in required", { status: 401 }))).toMatch(/session has expired/i);
  });

  it("a signed-out public-planner visitor: callAgent refuses with no request, and the copy says AI isn't in the demo", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    setPublicVisitor(true);
    try {
      const e = await _callAgent({ mode: "suggest" }).catch((x) => x);
      expect(e.publicVisitor).toBe(true);
      expect(fetchSpy).not.toHaveBeenCalled();
      const msg = _classifyAgentError(e);
      expect(msg).toBe(PUBLIC_VISITOR_AI_MESSAGE);
      expect(de[msg]).toBeTruthy();
    } finally {
      setPublicVisitor(false);
      vi.unstubAllGlobals();
    }
  });

  it("classifies an hourly rate-limit rejection (status 429, generic server string)", () => {
    const result = _classifyAgentError(err("Rate limit: 50 AI calls/hour", { status: 429 }));
    expect(result).toMatch(/too many requests/i);
  });

  it("passes through the already-friendly monthly-cap message untouched", () => {
    const friendly = "You've used all 50 AI suggestions this month. resets on 1 August";
    const result = _classifyAgentError(err(friendly, { status: 429 }));
    expect(result).toBe(friendly);
  });

  it("replaces the server's verifier-rejection prose (an SSE error frame, no status) with student copy", () => {
    const result = _classifyAgentError(
      err("The AI could not produce a fully verified repair. Manual review is required.")
    );
    expect(result).toMatch(/couldn't find a change that fits your plan's rules/i);
    expect(result).not.toMatch(/manual review/i);
  });

  it("every fixed-copy bucket has a German translation (the extractor never sees these literals)", () => {
    const buckets = [
      err("x", { status: 401 }),
      err("Monthly AI budget reached for this tenant"),
      err("x", { status: 429 }),
      err("x", { status: 503 }),
      err("x", { stopReason: "deadline_exceeded" }),
      err("The AI could not produce a fully verified repair. Manual review is required."),
      new TypeError("Failed to fetch"),
    ];
    for (const e of buckets) {
      const copy = _classifyAgentError(e);
      expect(copy, `no copy for ${e.message}`).toBeTruthy();
      expect(de[copy], `no German for "${copy}"`).toBeTruthy();
    }
  });

  it("explains a tenant monthly-budget rejection instead of falling back to the generic columns error", () => {
    const result = _classifyAgentError(err("Monthly AI budget reached for this tenant", { status: 429 }));
    expect(result).toMatch(/university's monthly AI budget/i);
  });

  it("uses an HTTP 429 even when the response body has no recognizable rate-limit text", () => {
    const result = _classifyAgentError(err("Upstream throttled", { status: 429 }));
    expect(result).toMatch(/too many requests/i);
  });

  it("classifies a circuit-breaker/infra 503 by status alone", () => {
    const result = _classifyAgentError(err("API request failed (503)", { status: 503 }));
    expect(result).toMatch(/temporarily unavailable/i);
  });

  it("classifies a mid-stream circuit_open error frame (no HTTP status, only stopReason)", () => {
    const result = _classifyAgentError(err("API request failed", { stopReason: "circuit_open" }));
    expect(result).toMatch(/temporarily unavailable/i);
  });

  it("classifies a mid-stream deadline_exceeded error frame (W3-3/H7)", () => {
    const result = _classifyAgentError(err("API request failed", { stopReason: "deadline_exceeded" }));
    expect(result).toMatch(/too long|longer than expected/i);
  });

  it("classifies a network-level fetch failure by error name", () => {
    const result = _classifyAgentError(err("Failed to fetch", { name: "TypeError" }));
    expect(result).toMatch(/connection problem/i);
  });

  it("does not misclassify an ordinary technical/parse error as a rate-limit or infra failure", () => {
    expect(_classifyAgentError(err("Invalid API response: <html>..."))).toBeNull();
  });
});

// The stopReason wire contract with api/agent.js. It broke silently once: the
// error payload was flattened from {error:{...,stopReason}} to a plain
// {error:"string", stopReason} sibling, and since reading a missing property
// off a string just yields undefined, every mid-stream timeout/outage
// downgraded to the generic "something went wrong" copy with nothing failing.
describe("_callAgent error payloads", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function stubJsonError(body, status = 503) {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        status,
        headers: { get: () => "application/json" },
        text: async () => JSON.stringify(body),
      })
    );
  }

  function stubSseFrames(frames) {
    const payload = frames.map((f) => `data: ${JSON.stringify(f)}\n\n`).join("");
    const bytes = new TextEncoder().encode(payload);
    let sent = false;
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        headers: { get: () => "text/event-stream" },
        body: {
          getReader: () => ({
            read: async () => {
              if (sent) return { done: true };
              sent = true;
              return { done: false, value: bytes };
            },
          }),
        },
      })
    );
  }

  it("reads stopReason as a sibling of a plain-string error on the non-stream path", async () => {
    stubJsonError({
      error: "The AI is temporarily unavailable. Please try again shortly.",
      stopReason: "circuit_open",
    });
    await expect(_callAgent({ mode: "suggest", message: "hi" })).rejects.toMatchObject({
      stopReason: "circuit_open",
      status: 503,
    });
  });

  it("still reads stopReason nested inside a legacy object-shaped error", async () => {
    stubJsonError({ error: { message: "upstream", stopReason: "deadline_exceeded" } });
    await expect(_callAgent({ mode: "suggest", message: "hi" })).rejects.toMatchObject({
      stopReason: "deadline_exceeded",
    });
  });

  it("reads stopReason off a mid-stream SSE error frame, not out of the error string", async () => {
    stubSseFrames([{ type: "error", error: "The AI took too long to respond.", stopReason: "deadline_exceeded" }]);
    await expect(_callAgent({ mode: "suggest", message: "hi" })).rejects.toMatchObject({
      stopReason: "deadline_exceeded",
    });
  });

  it("leaves stopReason null when the frame carries none", async () => {
    stubSseFrames([{ type: "error", error: "Internal server error" }]);
    await expect(_callAgent({ mode: "suggest", message: "hi" })).rejects.toMatchObject({ stopReason: null });
  });
});

// docs/archive/analytics-coverage-plan.md W4. The callback behind
// ai_completed's time_to_first_frame_ms. Named "frame", not "token", on
// purpose: this endpoint streams {type:"tool",name,status} step frames and one
// terminal result (api/_lib/agentHandler.js:799,1103) — no model tokens are
// streamed at all, so a first-token measurement does not exist to be taken.
// What the first frame does mark is the moment the progress label appears,
// which is the latency the student actually perceives.
describe("_callAgent onFirstFrame (W4 latency)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function stubSse(frames) {
    const payload = frames.map((f) => `data: ${JSON.stringify(f)}\n\n`).join("");
    const bytes = new TextEncoder().encode(payload);
    let sent = false;
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        headers: { get: () => "text/event-stream" },
        body: {
          getReader: () => ({
            read: async () => {
              if (sent) return { done: true };
              sent = true;
              return { done: false, value: bytes };
            },
          }),
        },
      })
    );
  }

  it("fires once on the first frame, not once per frame", async () => {
    stubSse([
      { type: "tool", name: "validate_plan", status: "running" },
      { type: "tool", name: "validate_plan", status: "done" },
      { type: "result", courses: [], reasoning: "" },
    ]);
    const onFirstFrame = vi.fn();
    await _callAgent({ mode: "suggest", message: "hi" }, undefined, onFirstFrame);
    expect(onFirstFrame).toHaveBeenCalledTimes(1);
  });

  // A run that fails mid-stream still had a real perceived latency — the
  // progress label appeared — so the measurement has to survive the throw.
  it("fires before a mid-stream error frame rejects the call", async () => {
    stubSse([
      { type: "tool", name: "validate_plan", status: "running" },
      { type: "error", error: "The AI took too long to respond." },
    ]);
    const onFirstFrame = vi.fn();
    await expect(_callAgent({ mode: "suggest", message: "hi" }, undefined, onFirstFrame)).rejects.toThrow();
    expect(onFirstFrame).toHaveBeenCalledTimes(1);
  });

  it("never fires on the non-streaming branch, which has no frames", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        status: 429,
        headers: { get: () => "application/json" },
        text: async () => JSON.stringify({ error: "Rate limited" }),
      })
    );
    const onFirstFrame = vi.fn();
    await expect(_callAgent({ mode: "suggest", message: "hi" }, undefined, onFirstFrame)).rejects.toMatchObject({
      status: 429,
    });
    expect(onFirstFrame).not.toHaveBeenCalled();
  });

  it("still delivers the result when the timing callback throws", async () => {
    stubSse([{ type: "result", courses: [], reasoning: "ok" }]);
    const data = await _callAgent({ mode: "suggest", message: "hi" }, undefined, () => {
      throw new Error("clock unavailable");
    });
    expect(data.reasoning).toBe("ok");
  });

  it("still reports step progress to onStep alongside the timing callback", async () => {
    stubSse([
      { type: "tool", name: "validate_plan", status: "running" },
      { type: "result", courses: [], reasoning: "" },
    ]);
    const onStep = vi.fn();
    await _callAgent({ mode: "suggest", message: "hi" }, onStep, vi.fn());
    expect(onStep).toHaveBeenCalledTimes(1);
    expect(onStep.mock.calls[0][0]).toMatchObject({ name: "validate_plan", status: "running" });
  });
});

// ── _aiErrorEvent — quality_ai_error's payload ──────────────────────────────
// The http/stream split is the whole point of the type. apiFetch already
// reports every failure that carries an HTTP error status; this exists for the
// one it cannot see — a mid-stream error frame on an already-committed 200.
// If that classification is wrong, tile 15 counts the wrong failures and the
// server's own validator (which pairs the two fields) rejects the row outright.
describe("_aiErrorEvent", () => {
  it("classifies an error carrying a numeric status as http", () => {
    expect(_aiErrorEvent(err("boom", { status: 502 }), "planA")).toEqual({
      mode: "planA",
      status_code: 502,
      error_type: "http",
    });
  });

  it("classifies an error with no status as stream — the case the type exists for", () => {
    expect(_aiErrorEvent(err("model stopped"), "planB")).toEqual({
      mode: "planB",
      status_code: null,
      error_type: "stream",
    });
  });

  it.each([
    ["a string status", { status: "502" }],
    ["a null status", { status: null }],
    ["an undefined status", {}],
  ])("treats %s as stream rather than passing a non-number through", (_label, extra) => {
    const out = _aiErrorEvent(err("x", extra), "planA");
    expect(out.status_code).toBeNull();
    expect(out.error_type).toBe("stream");
  });

  it("never carries the error message — it is model/server prose", () => {
    const out = _aiErrorEvent(err("Gemini said: the student's plan for TU Delft is..."), "planA");
    expect(JSON.stringify(out)).not.toContain("Gemini");
    expect(Object.keys(out).sort()).toEqual(["error_type", "mode", "status_code"]);
  });

  it("survives a thrown non-Error", () => {
    // .catch receives whatever was thrown; a bare string must not crash the
    // analytics call and take the error handler down with it.
    expect(_aiErrorEvent("just a string", "planA").error_type).toBe("stream");
    expect(_aiErrorEvent(null, "planA").error_type).toBe("stream");
  });
});

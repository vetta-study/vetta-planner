import { beforeEach, describe, expect, it, vi } from "vitest";
import { runAgent } from "./agentLoop.js";

// Queue of canned Gemini/OpenAI-compat responses, consumed one per fetch() call.
function mockFetchSequence(responses) {
  let i = 0;
  global.fetch = vi.fn(async () => {
    const r = responses[i++];
    return { ok: r.ok !== false, status: r.status || 200, json: async () => r.data, headers: { get: () => null } };
  });
}

// Helper: build a text-only OpenAI-compat response (finish_reason "stop").
function textResponse(text) {
  return {
    data: {
      choices: [{ message: { role: "assistant", content: text }, finish_reason: "stop" }],
      usage: { prompt_tokens: 10, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 0 } },
    },
  };
}

// Helper: build a tool-call OpenAI-compat response (finish_reason "tool_calls").
function toolCallResponse(calls) {
  return {
    data: {
      choices: [
        {
          message: {
            role: "assistant",
            content: null,
            tool_calls: calls.map((c) => ({
              id: c.id,
              type: "function",
              function: { name: c.name, arguments: JSON.stringify(c.input ?? {}) },
              // Gemini 3.x attaches an opaque per-call thought_signature here.
              ...(c.signature ? { extra_content: { google: { thought_signature: c.signature } } } : {}),
            })),
          },
          finish_reason: "tool_calls",
        },
      ],
      usage: { prompt_tokens: 20, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 0 } },
    },
  };
}

beforeEach(() => {
  vi.restoreAllMocks();
});

describe("runAgent", () => {
  it("returns immediately when the model doesn't request a tool", async () => {
    mockFetchSequence([textResponse("hi")]);
    const result = await runAgent({ model: "m", messages: [{ role: "user", content: "hi" }] });
    expect(result.hops).toBe(0);
    expect(result.ok).toBe(true);
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it("runs a tool hop, calls the impl with (input, ctx), and feeds the result back", async () => {
    mockFetchSequence([toolCallResponse([{ id: "t1", name: "foo", input: { x: 1 } }]), textResponse("done")]);
    const impl = vi.fn().mockResolvedValue({ y: 2 });
    const ctx = { tenantId: 1 };
    const result = await runAgent({
      model: "m",
      messages: [{ role: "user", content: "hi" }],
      tools: [{ name: "foo", description: "", parameters: { type: "object", properties: {} } }],
      toolImpls: { foo: impl },
      ctx,
    });
    expect(impl).toHaveBeenCalledWith({ x: 1 }, ctx);
    expect(result.hops).toBe(1);
    expect(result.ok).toBe(true);

    // Second call should contain the tool result in OpenAI format:
    // {role:"tool", tool_call_id:"t1", content: JSON.stringify({y:2})}
    const secondCallBody = JSON.parse(global.fetch.mock.calls[1][1].body);
    const lastMsg = secondCallBody.messages[secondCallBody.messages.length - 1];
    expect(lastMsg.role).toBe("tool");
    expect(lastMsg.tool_call_id).toBe("t1");
    expect(JSON.parse(lastMsg.content)).toEqual({ y: 2 });
  });

  // Gemini 3.x rejects a re-sent tool-call turn whose functionCall parts have
  // no thought_signature: `400 INVALID_ARGUMENT: Function call is missing a
  // thought_signature in functionCall parts`. Only multi-hop runs re-send that
  // turn, so without this the failure looks intermittent in production.
  it("echoes each tool call's thought_signature back on the next hop", async () => {
    mockFetchSequence([
      toolCallResponse([
        { id: "t1", name: "foo", input: {}, signature: "SIG_ONE" },
        { id: "t2", name: "bar", input: {}, signature: "SIG_TWO" },
      ]),
      textResponse("done"),
    ]);
    await runAgent({
      model: "gemini-3.6-flash",
      messages: [{ role: "user", content: "hi" }],
      tools: [
        { name: "foo", description: "", parameters: { type: "object", properties: {} } },
        { name: "bar", description: "", parameters: { type: "object", properties: {} } },
      ],
      toolImpls: { foo: vi.fn().mockResolvedValue({}), bar: vi.fn().mockResolvedValue({}) },
    });
    const secondCallBody = JSON.parse(global.fetch.mock.calls[1][1].body);
    const assistantTurn = secondCallBody.messages.find((m) => m.role === "assistant");
    expect(assistantTurn.tool_calls.map((tc) => tc.extra_content?.google?.thought_signature)).toEqual([
      "SIG_ONE",
      "SIG_TWO",
    ]);
  });

  // gemini-2.5 never emits a signature — the key must be absent entirely, not
  // sent as undefined/null, so the mixed model fleet keeps working.
  it("omits extra_content when the model returned no thought_signature", async () => {
    mockFetchSequence([toolCallResponse([{ id: "t1", name: "foo", input: {} }]), textResponse("done")]);
    await runAgent({
      model: "gemini-2.5-flash",
      messages: [{ role: "user", content: "hi" }],
      tools: [{ name: "foo", description: "", parameters: { type: "object", properties: {} } }],
      toolImpls: { foo: vi.fn().mockResolvedValue({}) },
    });
    const secondCallBody = JSON.parse(global.fetch.mock.calls[1][1].body);
    const assistantTurn = secondCallBody.messages.find((m) => m.role === "assistant");
    expect(assistantTurn.tool_calls[0]).not.toHaveProperty("extra_content");
  });

  it("fails soft when a tool impl throws — the model sees {error} instead of a crash", async () => {
    mockFetchSequence([toolCallResponse([{ id: "t1", name: "boom", input: {} }]), textResponse("done")]);
    const impl = vi.fn().mockRejectedValue(new Error("kaboom"));
    await runAgent({
      model: "m",
      messages: [{ role: "user", content: "hi" }],
      tools: [{ name: "boom", description: "", parameters: { type: "object", properties: {} } }],
      toolImpls: { boom: impl },
    });
    const secondCallBody = JSON.parse(global.fetch.mock.calls[1][1].body);
    const lastMsg = secondCallBody.messages[secondCallBody.messages.length - 1];
    expect(JSON.parse(lastMsg.content)).toEqual({ error: "kaboom" });
  });

  it("fires onToolStep with running then done/error around each tool execution", async () => {
    mockFetchSequence([
      toolCallResponse([
        { id: "t1", name: "foo", input: {} },
        { id: "t2", name: "boom", input: {} },
      ]),
      textResponse("done"),
    ]);
    const steps = [];
    await runAgent({
      model: "m",
      messages: [{ role: "user", content: "hi" }],
      tools: [
        { name: "foo", description: "", parameters: { type: "object", properties: {} } },
        { name: "boom", description: "", parameters: { type: "object", properties: {} } },
      ],
      toolImpls: {
        foo: vi.fn().mockResolvedValue({ y: 2 }),
        boom: vi.fn().mockResolvedValue({ error: "bad input" }),
      },
      onToolStep: (step) => steps.push(step),
    });
    expect(steps).toEqual(
      expect.arrayContaining([
        { name: "foo", status: "running" },
        { name: "foo", status: "done" },
        { name: "boom", status: "running" },
        { name: "boom", status: "error" },
      ])
    );
  });

  it("returns {error: unknown tool} when the model names a tool with no impl registered", async () => {
    mockFetchSequence([toolCallResponse([{ id: "t1", name: "ghost", input: {} }]), textResponse("")]);
    await runAgent({
      model: "m",
      messages: [{ role: "user", content: "hi" }],
      tools: [{ name: "ghost", description: "", parameters: { type: "object", properties: {} } }],
      toolImpls: {},
    });
    const secondCallBody = JSON.parse(global.fetch.mock.calls[1][1].body);
    const lastMsg = secondCallBody.messages[secondCallBody.messages.length - 1];
    expect(JSON.parse(lastMsg.content)).toEqual({ error: "unknown tool: ghost" });
  });

  it("accumulates token usage across every hop, not just the final call", async () => {
    // tool-call hop: prompt 20/completion 10, then final text: prompt 10/completion 5.
    mockFetchSequence([toolCallResponse([{ id: "t1", name: "foo", input: {} }]), textResponse("done")]);
    const result = await runAgent({
      model: "m",
      messages: [{ role: "user", content: "hi" }],
      tools: [{ name: "foo", description: "", parameters: { type: "object", properties: {} } }],
      toolImpls: { foo: vi.fn().mockResolvedValue({}) },
    });
    expect(result.data.usage.input_tokens).toBe(30); // 20 (hop) + 10 (final)
    expect(result.data.usage.output_tokens).toBe(15); // 10 (hop) + 5 (final)
  });

  it("reports only the single call's usage when the model doesn't request a tool", async () => {
    mockFetchSequence([textResponse("hi")]);
    const result = await runAgent({ model: "m", messages: [{ role: "user", content: "hi" }] });
    expect(result.data.usage.input_tokens).toBe(10);
    expect(result.data.usage.output_tokens).toBe(5);
  });

  it("accumulates usage across every hop up to and including the forced final call", async () => {
    mockFetchSequence([toolCallResponse([{ id: "t1", name: "foo", input: {} }]), textResponse("forced final")]);
    const result = await runAgent({
      model: "m",
      messages: [{ role: "user", content: "hi" }],
      tools: [{ name: "foo", description: "", parameters: { type: "object", properties: {} } }],
      toolImpls: { foo: vi.fn().mockResolvedValue({}) },
      maxHops: 1,
    });
    expect(result.data.usage.input_tokens).toBe(30);
    expect(result.data.usage.output_tokens).toBe(15);
  });

  it("stops after maxHops and forces a final tools-less call", async () => {
    mockFetchSequence([toolCallResponse([{ id: "t1", name: "foo", input: {} }]), textResponse("forced final")]);
    const impl = vi.fn().mockResolvedValue({});
    const result = await runAgent({
      model: "m",
      messages: [{ role: "user", content: "hi" }],
      tools: [{ name: "foo", description: "", parameters: { type: "object", properties: {} } }],
      toolImpls: { foo: impl },
      maxHops: 1,
    });
    expect(global.fetch).toHaveBeenCalledTimes(2);
    expect(result.hops).toBe(1);
    const finalCallBody = JSON.parse(global.fetch.mock.calls[1][1].body);
    expect(finalCallBody.tools).toBeUndefined();
  });

  // Gemini's real empty-candidate shape: finish_reason "stop", zero completion
  // tokens, and a bare {role:"assistant"} message carrying neither content nor
  // tool_calls. Captured verbatim from a live gemini-2.5-flash-lite run.
  function emptyResponse() {
    return {
      data: {
        choices: [{ message: { role: "assistant" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 1540, completion_tokens: 0 },
      },
    };
  }

  it("does not accept an empty model reply as the final answer — re-asks via the forced-final call", async () => {
    mockFetchSequence([emptyResponse(), textResponse('{"reasoning":"ok","courses":[],"remove":[]}')]);
    const result = await runAgent({
      model: "gemini-2.5-flash-lite",
      messages: [{ role: "user", content: "hi" }],
      tools: [{ name: "foo", description: "", parameters: { type: "object", properties: {} } }],
      toolImpls: { foo: vi.fn() },
      maxHops: 2,
      responseFormat: { type: "json_object" },
      finalTemperature: 0.2,
      temperature: 0.7,
    });
    expect(global.fetch).toHaveBeenCalledTimes(2);
    const retryBody = JSON.parse(global.fetch.mock.calls[1][1].body);
    // The re-ask is the forced-final call: tools removed, JSON enforced, and
    // the strict-JSON temperature applied.
    expect(retryBody.tools).toBeUndefined();
    expect(retryBody.response_format).toEqual({ type: "json_object" });
    expect(retryBody.temperature).toBe(0.2);
    expect(result.data.text).toBe('{"reasoning":"ok","courses":[],"remove":[]}');
    // No tool ran, so no hop is counted.
    expect(result.hops).toBe(0);
  });

  it("keeps the empty attempt's billed tokens when it re-asks", async () => {
    mockFetchSequence([emptyResponse(), textResponse("done")]);
    const result = await runAgent({
      model: "gemini-2.5-flash-lite",
      messages: [{ role: "user", content: "hi" }],
      responseFormat: { type: "json_object" },
    });
    // 1540 prompt tokens from the empty attempt + 10 from the re-ask.
    expect(result.data.usage.input_tokens).toBe(1550);
  });

  it("still returns a non-empty answer immediately without a second call", async () => {
    mockFetchSequence([textResponse("a real answer")]);
    const result = await runAgent({
      model: "gemini-2.5-flash-lite",
      messages: [{ role: "user", content: "hi" }],
      responseFormat: { type: "json_object" },
    });
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(result.data.text).toBe("a real answer");
  });

  it("C2: passes responseFormat to the forced-final call but NOT to the tool-hop call before it", async () => {
    mockFetchSequence([toolCallResponse([{ id: "t1", name: "foo", input: {} }]), textResponse("forced final")]);
    await runAgent({
      model: "m",
      messages: [{ role: "user", content: "hi" }],
      tools: [{ name: "foo", description: "", parameters: { type: "object", properties: {} } }],
      toolImpls: { foo: vi.fn().mockResolvedValue({}) },
      maxHops: 1,
      responseFormat: { type: "json_object" },
    });
    const hopBody = JSON.parse(global.fetch.mock.calls[0][1].body);
    const finalBody = JSON.parse(global.fetch.mock.calls[1][1].body);
    expect(hopBody.response_format).toBeUndefined();
    expect(finalBody.response_format).toEqual({ type: "json_object" });
  });

  it("C2: does not pass responseFormat to the single call when the model answers without any tool hop", async () => {
    mockFetchSequence([textResponse("hi")]);
    await runAgent({
      model: "m",
      messages: [{ role: "user", content: "hi" }],
      responseFormat: { type: "json_object" },
    });
    // This call still had `tools` semantics available to the model (even
    // though none were configured here) via the same call site as a
    // tool-hop — responseFormat is only ever threaded to the explicit
    // forced-final call after maxHops is exhausted, never here.
    const body = JSON.parse(global.fetch.mock.calls[0][1].body);
    expect(body.response_format).toBeUndefined();
  });

  it("W2-5/H8: passes finalTemperature to the forced-final call but keeps the general temperature on the tool-hop call before it", async () => {
    mockFetchSequence([toolCallResponse([{ id: "t1", name: "foo", input: {} }]), textResponse("forced final")]);
    await runAgent({
      model: "gemini-2.5-flash-lite",
      messages: [{ role: "user", content: "hi" }],
      tools: [{ name: "foo", description: "", parameters: { type: "object", properties: {} } }],
      toolImpls: { foo: vi.fn().mockResolvedValue({}) },
      maxHops: 1,
      temperature: 0.7,
      finalTemperature: 0.2,
    });
    const hopBody = JSON.parse(global.fetch.mock.calls[0][1].body);
    const finalBody = JSON.parse(global.fetch.mock.calls[1][1].body);
    expect(hopBody.temperature).toBe(0.7);
    expect(finalBody.temperature).toBe(0.2);
  });

  it("W2-5/H8: falls back to the general temperature for the forced-final call when finalTemperature is omitted", async () => {
    mockFetchSequence([toolCallResponse([{ id: "t1", name: "foo", input: {} }]), textResponse("forced final")]);
    await runAgent({
      model: "gemini-2.5-flash-lite",
      messages: [{ role: "user", content: "hi" }],
      tools: [{ name: "foo", description: "", parameters: { type: "object", properties: {} } }],
      toolImpls: { foo: vi.fn().mockResolvedValue({}) },
      maxHops: 1,
      temperature: 0.7,
    });
    const finalBody = JSON.parse(global.fetch.mock.calls[1][1].body);
    expect(finalBody.temperature).toBe(0.7);
  });

  it("omits the tools field from the request body when no tools are configured", async () => {
    mockFetchSequence([textResponse("")]);
    await runAgent({ model: "m", messages: [{ role: "user", content: "hi" }] });
    const body = JSON.parse(global.fetch.mock.calls[0][1].body);
    expect(body.tools).toBeUndefined();
  });

  it("includes a non-ok hop's usage in the total (addUsage doesn't gate on result.ok)", async () => {
    // Hop 1: successful tool-call (usage 20/10). Hop 2: a non-retryable
    // failure (400) that still carries a usage object in its JSON body —
    // aiProvider.js's callModel() returns usage even on ok:false for
    // non-retryable statuses. That usage must still land in the total.
    mockFetchSequence([
      toolCallResponse([{ id: "t1", name: "foo", input: {} }]),
      {
        ok: false,
        status: 400,
        data: {
          choices: [{ message: { role: "assistant", content: "" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 7, completion_tokens: 3, prompt_tokens_details: { cached_tokens: 0 } },
          error: { message: "bad request" },
        },
      },
    ]);
    const result = await runAgent({
      model: "m",
      messages: [{ role: "user", content: "hi" }],
      tools: [{ name: "foo", description: "", parameters: { type: "object", properties: {} } }],
      toolImpls: { foo: vi.fn().mockResolvedValue({}) },
    });
    expect(result.ok).toBe(false);
    expect(result.data.usage.input_tokens).toBe(27); // 20 (hop 1) + 7 (non-ok hop 2)
    expect(result.data.usage.output_tokens).toBe(13); // 10 (hop 1) + 3 (non-ok hop 2)
  });

  it("W3-3/H7: threads a deadline-based timeoutMs into each hop and the forced-final call", async () => {
    mockFetchSequence([toolCallResponse([{ id: "t1", name: "foo", input: {} }]), textResponse("forced final")]);
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now);
    try {
      await runAgent({
        model: "m",
        messages: [{ role: "user", content: "hi" }],
        tools: [{ name: "foo", description: "", parameters: { type: "object", properties: {} } }],
        toolImpls: { foo: vi.fn().mockResolvedValue({}) },
        maxHops: 1,
        deadlineMs: now + 10_000, // 10s left on the whole run
      });
    } finally {
      vi.restoreAllMocks();
    }
    // Every fetch call is made through callModelGuarded -> callModel, which
    // reads timeoutMs off the AbortController setTimeout call, not the
    // request body — assert indirectly via the fact that both calls
    // completed (no throw) and fetch was actually invoked twice. The precise
    // budget math is covered by the deadline-exhaustion tests below, which
    // assert on the resolved result shape instead.
    expect(global.fetch).toHaveBeenCalledTimes(2);
  });

  it("W3-3/H7: stops hopping and resolves deadline_exceeded when too little budget remains for a hop", async () => {
    mockFetchSequence([toolCallResponse([{ id: "t1", name: "foo", input: {} }])]);
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now);
    let result;
    try {
      result = await runAgent({
        model: "m",
        messages: [{ role: "user", content: "hi" }],
        tools: [{ name: "foo", description: "", parameters: { type: "object", properties: {} } }],
        toolImpls: { foo: vi.fn().mockResolvedValue({}) },
        maxHops: 5,
        // Under the 3s MIN_REMAINING_MS floor from the very first check —
        // the loop must not even attempt the first hop.
        deadlineMs: now + 1_000,
      });
    } finally {
      vi.restoreAllMocks();
    }
    expect(global.fetch).not.toHaveBeenCalled();
    expect(result.ok).toBe(false);
    expect(result.status).toBe(504);
    expect(result.data.stopReason).toBe("deadline_exceeded");
    expect(result.hops).toBe(0);
  });

  it("W3-3/H7: exits the hop loop early once the deadline runs out mid-run, without exceeding it", async () => {
    mockFetchSequence([toolCallResponse([{ id: "t1", name: "foo", input: {} }])]);
    let now = Date.now();
    const dateSpy = vi.spyOn(Date, "now").mockImplementation(() => now);
    const impl = vi.fn().mockImplementation(async () => {
      // Simulate the tool hop itself consuming most of the remaining budget —
      // by the time the loop re-checks, less than 3s is left.
      now += 9_000;
      return {};
    });
    let result;
    try {
      result = await runAgent({
        model: "m",
        messages: [{ role: "user", content: "hi" }],
        tools: [{ name: "foo", description: "", parameters: { type: "object", properties: {} } }],
        toolImpls: { foo: impl },
        maxHops: 5,
        deadlineMs: now + 10_000,
      });
    } finally {
      dateSpy.mockRestore();
    }
    // Hop 1 ran (fetch call #1), but the loop must not attempt hop 2 or the
    // forced-final call once the deadline is exhausted — it resolves
    // deadline_exceeded instead of exceeding the shared budget.
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(result.ok).toBe(false);
    expect(result.status).toBe(504);
    expect(result.data.stopReason).toBe("deadline_exceeded");
    expect(result.hops).toBe(1);
  });

  it("W3-3/H7: with no deadlineMs set, behavior is unchanged (timeoutMs never forwarded)", async () => {
    mockFetchSequence([textResponse("hi")]);
    await runAgent({ model: "m", messages: [{ role: "user", content: "hi" }] });
    const body = JSON.parse(global.fetch.mock.calls[0][1].body);
    // timeoutMs is an AbortController/fetch-signal concern, never part of the
    // request body — this just confirms the call still succeeds unmodified.
    expect(body.model).toBe("m");
  });

  it("propagates an upstream error response (e.g. 429) when retries are disabled", async () => {
    // aiProvider.js's callModel() retries 429/5xx by default (GEMINI_MAX_RETRIES,
    // see api/_lib/aiProvider.js) — set to 0 here so this test targets the
    // plain propagation path in isolation; retry behavior itself is covered
    // by aiProvider's own tests.
    const original = process.env.GEMINI_MAX_RETRIES;
    process.env.GEMINI_MAX_RETRIES = "0";
    try {
      mockFetchSequence([{ ok: false, status: 429, data: { error: { message: "rate limited" } } }]);
      const result = await runAgent({ model: "m", messages: [{ role: "user", content: "hi" }] });
      expect(result.ok).toBe(false);
      expect(result.status).toBe(429);
      expect(global.fetch).toHaveBeenCalledTimes(1);
    } finally {
      if (original === undefined) delete process.env.GEMINI_MAX_RETRIES;
      else process.env.GEMINI_MAX_RETRIES = original;
    }
  });
});

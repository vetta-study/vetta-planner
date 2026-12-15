import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { callGroundedSearch, callModel, GEMINI_TEMPERATURES, noThinkEffort } from "./aiProvider.js";

vi.mock("./logServerEvent.js", () => ({ logServerEvent: vi.fn() }));

// Queue of canned Gemini/OpenAI-compat fetch responses, consumed one per call.
function mockFetchSequence(responses) {
  let i = 0;
  global.fetch = vi.fn(async () => {
    const r = responses[i++];
    if (r.reject) throw r.reject;
    const mockResponse = {
      ok: r.ok !== false,
      status: r.status || 200,
      json: async () => r.data ?? {},
      headers: { get: (name) => (r.headers ? (r.headers[name.toLowerCase()] ?? null) : null) },
    };
    // callModel()'s retry loop peeks a retryable-but-failed attempt's body
    // via response.clone().json() (Response bodies can only be consumed
    // once) — real fetch Responses support clone(), so the mock must too.
    mockResponse.clone = () => mockResponse;
    return mockResponse;
  });
}

function textResponse(text) {
  return {
    data: {
      choices: [{ message: { role: "assistant", content: text }, finish_reason: "stop" }],
      usage: { prompt_tokens: 10, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 0 } },
    },
  };
}

const ORIGINAL_ENV = { ...process.env };

beforeEach(() => {
  vi.restoreAllMocks();
  // Fast, deterministic retry delays for tests — real setTimeout-based sleep,
  // kept tiny so this suite doesn't take seconds to run.
  process.env.GEMINI_RETRY_BASE_MS = "5";
  process.env.GEMINI_MAX_RETRIES = "3";
});

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

describe("callModel responseFormat", () => {
  it("includes response_format in the request body when passed", async () => {
    mockFetchSequence([textResponse('{"a":1}')]);
    await callModel({
      model: "m",
      messages: [{ role: "user", content: "hi" }],
      responseFormat: { type: "json_object" },
    });
    const body = JSON.parse(global.fetch.mock.calls[0][1].body);
    expect(body.response_format).toEqual({ type: "json_object" });
  });

  it("omits response_format from the request body when not passed", async () => {
    mockFetchSequence([textResponse("plain text")]);
    await callModel({ model: "m", messages: [{ role: "user", content: "hi" }] });
    const body = JSON.parse(global.fetch.mock.calls[0][1].body);
    expect(body.response_format).toBeUndefined();
  });
});

describe("callModel reasoningEffort", () => {
  it("sends reasoning_effort when passed", async () => {
    mockFetchSequence([textResponse("ok")]);
    await callModel({ model: "m", messages: [{ role: "user", content: "hi" }], reasoningEffort: "none" });
    const body = JSON.parse(global.fetch.mock.calls[0][1].body);
    expect(body.reasoning_effort).toBe("none");
  });

  it("omits reasoning_effort entirely when not passed, so the model's default applies", async () => {
    mockFetchSequence([textResponse("ok")]);
    await callModel({ model: "m", messages: [{ role: "user", content: "hi" }] });
    const body = JSON.parse(global.fetch.mock.calls[0][1].body);
    expect(body).not.toHaveProperty("reasoning_effort");
  });
});

describe("callModel temperature", () => {
  it("includes temperature in the request body when passed", async () => {
    mockFetchSequence([textResponse("ok")]);
    await callModel({ model: "gemini-2.5-flash-lite", messages: [{ role: "user", content: "hi" }], temperature: 0.2 });
    const body = JSON.parse(global.fetch.mock.calls[0][1].body);
    expect(body.temperature).toBe(0.2);
  });

  it("omits temperature from the request body when not passed", async () => {
    mockFetchSequence([textResponse("ok")]);
    await callModel({ model: "gemini-2.5-flash-lite", messages: [{ role: "user", content: "hi" }] });
    const body = JSON.parse(global.fetch.mock.calls[0][1].body);
    expect(body).not.toHaveProperty("temperature");
  });

  it("differs between suggest and coach mode temperatures", async () => {
    expect(GEMINI_TEMPERATURES.suggest).not.toBe(GEMINI_TEMPERATURES.coach);

    mockFetchSequence([textResponse("ok"), textResponse("ok")]);
    await callModel({
      model: "gemini-2.5-flash-lite",
      messages: [{ role: "user", content: "hi" }],
      temperature: GEMINI_TEMPERATURES.suggest,
    });
    await callModel({
      model: "gemini-2.5-flash-lite",
      messages: [{ role: "user", content: "hi" }],
      temperature: GEMINI_TEMPERATURES.coach,
    });
    const suggestBody = JSON.parse(global.fetch.mock.calls[0][1].body);
    const coachBody = JSON.parse(global.fetch.mock.calls[1][1].body);
    expect(suggestBody.temperature).toBe(GEMINI_TEMPERATURES.suggest);
    expect(coachBody.temperature).toBe(GEMINI_TEMPERATURES.coach);
    expect(suggestBody.temperature).not.toBe(coachBody.temperature);
  });

  it("never sends temperature to gemini-3+ models (sampling params are deprecated and will 400)", async () => {
    mockFetchSequence([textResponse("ok")]);
    await callModel({ model: "gemini-3.6-flash", messages: [{ role: "user", content: "hi" }], temperature: 0.7 });
    const body = JSON.parse(global.fetch.mock.calls[0][1].body);
    expect(body).not.toHaveProperty("temperature");
  });
});

describe("noThinkEffort", () => {
  it("picks the level each family accepts", () => {
    expect(noThinkEffort("gemini-2.5-flash-lite")).toBe("none");
    expect(noThinkEffort("gemini-3.6-flash")).toBe("minimal");
    expect(noThinkEffort("gemini-3.8-flash")).toBe("minimal");
  });
});

describe("callModel tool schema serialization", () => {
  it("advertises a tool's parameters (properties preserved) to Gemini via t.parameters", async () => {
    mockFetchSequence([textResponse("ok")]);
    await callModel({
      model: "m",
      messages: [{ role: "user", content: "hi" }],
      tools: [
        {
          name: "explore_events",
          description: "d",
          parameters: { type: "object", properties: { groupBy: { type: "string" } } },
        },
      ],
    });
    const body = JSON.parse(global.fetch.mock.calls[0][1].body);
    expect(body.tools[0].function.parameters.properties).toHaveProperty("groupBy");
  });
});

describe("callModel retry policy", () => {
  it("retries on a 503 then succeeds on the next attempt", async () => {
    mockFetchSequence([{ ok: false, status: 503, data: {} }, textResponse("recovered")]);
    const result = await callModel({ model: "m", messages: [{ role: "user", content: "hi" }] });
    expect(result.ok).toBe(true);
    expect(result.text).toBe("recovered");
    expect(global.fetch).toHaveBeenCalledTimes(2);
  });

  it("retries on 429/500/502/529 (all RETRYABLE_STATUSES) then succeeds", async () => {
    for (const status of [429, 500, 502, 529]) {
      mockFetchSequence([{ ok: false, status, data: {} }, textResponse("ok")]);
      const result = await callModel({ model: "m", messages: [{ role: "user", content: "hi" }] });
      expect(result.ok).toBe(true);
      expect(global.fetch).toHaveBeenCalledTimes(2);
    }
  });

  it("retries on a network error (fetch throws a non-abort error) then succeeds", async () => {
    mockFetchSequence([{ reject: new Error("ECONNRESET") }, textResponse("recovered")]);
    const result = await callModel({ model: "m", messages: [{ role: "user", content: "hi" }] });
    expect(result.ok).toBe(true);
    expect(global.fetch).toHaveBeenCalledTimes(2);
  });

  it("gives up after exhausting retries and returns the last failing response", async () => {
    process.env.GEMINI_MAX_RETRIES = "2";
    mockFetchSequence([
      { ok: false, status: 503, data: { error: "1" } },
      { ok: false, status: 503, data: { error: "2" } },
      { ok: false, status: 503, data: { error: "3" } },
    ]);
    const result = await callModel({ model: "m", messages: [{ role: "user", content: "hi" }] });
    expect(result.ok).toBe(false);
    expect(result.status).toBe(503);
    expect(global.fetch).toHaveBeenCalledTimes(3); // 1 initial + 2 retries
  });

  it("never retries a 504 (explicit upstream response)", async () => {
    mockFetchSequence([{ ok: false, status: 504, data: {} }]);
    const result = await callModel({ model: "m", messages: [{ role: "user", content: "hi" }] });
    expect(result.ok).toBe(false);
    expect(result.status).toBe(504);
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it("never retries an AbortError (timeout) — returns immediately with status 504", async () => {
    const abortErr = new Error("aborted");
    abortErr.name = "AbortError";
    mockFetchSequence([{ reject: abortErr }]);
    const result = await callModel({ model: "m", messages: [{ role: "user", content: "hi" }] });
    expect(result.ok).toBe(false);
    expect(result.status).toBe(504);
    expect(result.stopReason).toBe("timeout");
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it("never retries other non-retryable 4xx (e.g. 404)", async () => {
    mockFetchSequence([{ ok: false, status: 404, data: {} }]);
    const result = await callModel({ model: "m", messages: [{ role: "user", content: "hi" }] });
    expect(result.ok).toBe(false);
    expect(result.status).toBe(404);
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it("honors a Retry-After header instead of the exponential backoff", async () => {
    const { logServerEvent } = await import("./logServerEvent.js");
    mockFetchSequence([{ ok: false, status: 429, headers: { "retry-after": "1" } }, textResponse("ok")]);
    await callModel({ model: "m", messages: [{ role: "user", content: "hi" }] });
    expect(logServerEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: "ai_retry", payload: expect.objectContaining({ delayMs: 1000 }) })
    );
  });

  it("respects GEMINI_MAX_RETRIES=0 — propagates the first failure without retrying", async () => {
    process.env.GEMINI_MAX_RETRIES = "0";
    mockFetchSequence([{ ok: false, status: 503, data: {} }]);
    const result = await callModel({ model: "m", messages: [{ role: "user", content: "hi" }] });
    expect(result.ok).toBe(false);
    expect(result.status).toBe(503);
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it("never starts another attempt once the remaining timeout budget is below the minimum", async () => {
    // timeoutMs just over MIN_ATTEMPT_MS (1000ms, hardcoded in aiProvider.js) —
    // after the first failed attempt there isn't enough budget left for
    // another full attempt, so it must stop retrying and return the failure
    // rather than starting (and likely aborting mid-flight) a doomed attempt.
    process.env.GEMINI_RETRY_BASE_MS = "50";
    mockFetchSequence([
      { ok: false, status: 503, data: {} },
      { ok: false, status: 503, data: {} },
      { ok: false, status: 503, data: {} },
      { ok: false, status: 503, data: {} },
    ]);
    const result = await callModel({ model: "m", messages: [{ role: "user", content: "hi" }], timeoutMs: 1050 });
    expect(result.ok).toBe(false);
    expect(result.status).toBe(503);
    // Bounded well below GEMINI_MAX_RETRIES(3)+1=4 — the budget check must
    // cut the loop short.
    expect(global.fetch.mock.calls.length).toBeLessThan(4);
  });

  it("callModel()'s own signature/behavior is unchanged for a plain successful call", async () => {
    mockFetchSequence([textResponse("hello")]);
    const result = await callModel({ model: "m", messages: [{ role: "user", content: "hi" }] });
    expect(result).toEqual(
      expect.objectContaining({ ok: true, status: 200, text: "hello", toolCalls: [], stopReason: "stop" })
    );
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it("accumulates usage from a retryable-but-failed attempt into the final success result", async () => {
    mockFetchSequence([
      {
        ok: false,
        status: 503,
        data: { usage: { prompt_tokens: 100, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 0 } } },
      },
      textResponse("recovered"), // prompt_tokens: 10, completion_tokens: 5
    ]);
    const result = await callModel({ model: "m", messages: [{ role: "user", content: "hi" }] });
    expect(result.ok).toBe(true);
    expect(result.usage).toEqual({
      input_tokens: 110,
      output_tokens: 25,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0,
      thinking_tokens: 0,
    });
  });

  it("returns accumulated partial usage (not null) when retries are exhausted with no final usage", async () => {
    process.env.GEMINI_MAX_RETRIES = "1";
    mockFetchSequence([
      {
        ok: false,
        status: 503,
        data: { usage: { prompt_tokens: 50, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 0 } } },
      },
      { ok: false, status: 503, data: {} }, // final failing attempt carries no usage
    ]);
    const result = await callModel({ model: "m", messages: [{ role: "user", content: "hi" }] });
    expect(result.ok).toBe(false);
    expect(result.usage).toEqual({
      input_tokens: 50,
      output_tokens: 10,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0,
      thinking_tokens: 0,
    });
  });
});

describe("callModel normalizeUsage thinking tokens", () => {
  it("surfaces completion_tokens_details.reasoning_tokens as thinking_tokens without inflating output_tokens", async () => {
    mockFetchSequence([
      {
        data: {
          choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
          usage: {
            prompt_tokens: 10,
            completion_tokens: 20,
            completion_tokens_details: { reasoning_tokens: 8 },
          },
        },
      },
    ]);
    const result = await callModel({ model: "m", messages: [{ role: "user", content: "hi" }] });
    expect(result.usage.output_tokens).toBe(20); // unchanged — reasoning is a subset, not added on top
    expect(result.usage.thinking_tokens).toBe(8);
  });

  it("falls back to the total-minus-prompt-minus-completion delta when reasoning_tokens is absent", async () => {
    mockFetchSequence([
      {
        data: {
          choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 20 },
        },
      },
    ]);
    const result = await callModel({ model: "m", messages: [{ role: "user", content: "hi" }] });
    expect(result.usage.thinking_tokens).toBe(5); // 20 - 10 - 5
  });

  it("never returns a negative thinking_tokens delta", async () => {
    mockFetchSequence([
      {
        data: {
          choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 12 },
        },
      },
    ]);
    const result = await callModel({ model: "m", messages: [{ role: "user", content: "hi" }] });
    expect(result.usage.thinking_tokens).toBe(0);
  });

  it("returns thinking_tokens: 0 when neither reasoning_tokens nor total_tokens is present", async () => {
    mockFetchSequence([textResponse("ok")]);
    const result = await callModel({ model: "m", messages: [{ role: "user", content: "hi" }] });
    expect(result.usage.thinking_tokens).toBe(0);
  });
});

describe("callGroundedSearch usage parsing", () => {
  function groundedResponse({ prompt = 10, candidates = 5, cached = 0, thoughts = 0 } = {}) {
    return {
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [{ content: { parts: [{ text: "answer" }] } }],
        usageMetadata: {
          promptTokenCount: prompt,
          candidatesTokenCount: candidates,
          cachedContentTokenCount: cached,
          thoughtsTokenCount: thoughts,
        },
      }),
    };
  }

  beforeEach(() => {
    process.env.GEMINI_API_KEY = "test-key";
  });

  it("parses usageMetadata into the normalized 5-field usage shape", async () => {
    global.fetch = vi.fn(async () => groundedResponse({ prompt: 100, candidates: 40, cached: 10, thoughts: 15 }));
    const result = await callGroundedSearch({ model: "m", prompt: "who?" });
    expect(result.usage).toEqual({
      input_tokens: 90, // 100 - 10 cached
      output_tokens: 40,
      cache_read_input_tokens: 10,
      cache_creation_input_tokens: 0,
      thinking_tokens: 15,
    });
  });

  // Register CTL-55: a key in the query string ends up wherever the URL is
  // logged; the header form never does.
  it("sends GEMINI_API_KEY in the x-goog-api-key header, never in the URL", async () => {
    global.fetch = vi.fn(async () => groundedResponse({ prompt: 1, candidates: 1, cached: 0, thoughts: 0 }));
    await callGroundedSearch({ model: "m", prompt: "who?" });
    const [url, init] = global.fetch.mock.calls[0];
    expect(url).not.toContain("test-key");
    expect(url).not.toContain("key=");
    expect(init.headers["x-goog-api-key"]).toBe("test-key");
  });

  it("returns usage: null when the response has no usageMetadata", async () => {
    global.fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ candidates: [{ content: { parts: [{ text: "answer" }] } }] }),
    }));
    const result = await callGroundedSearch({ model: "m", prompt: "who?" });
    expect(result.usage).toBeNull();
  });

  it("returns usage: null on a network error", async () => {
    global.fetch = vi.fn(async () => {
      throw new Error("ECONNRESET");
    });
    const result = await callGroundedSearch({ model: "m", prompt: "who?" });
    expect(result.ok).toBe(false);
    expect(result.usage).toBeNull();
  });
});

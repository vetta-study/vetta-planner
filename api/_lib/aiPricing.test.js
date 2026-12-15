import { describe, expect, it } from "vitest";
import { estimateCostUsd, GROUNDED_SEARCH_PRICE_USD, MODE_MODEL_FALLBACK, resolveModelForCost } from "./aiPricing.js";

describe("estimateCostUsd", () => {
  it("prices a gemini-2.5-flash call by input/output/cache-read tokens", () => {
    const cost = estimateCostUsd("gemini-2.5-flash", {
      input_tokens: 1_000_000,
      output_tokens: 1_000_000,
      cache_read_input_tokens: 0,
    });
    expect(cost).toBeCloseTo(0.3 + 2.5, 6);
  });

  it("prices a gemini-2.5-flash-lite call at its own (cheaper) rates", () => {
    const cost = estimateCostUsd("gemini-2.5-flash-lite", {
      input_tokens: 1_000_000,
      output_tokens: 1_000_000,
      cache_read_input_tokens: 0,
    });
    expect(cost).toBeCloseTo(0.1 + 0.4, 6);
  });

  it("discounts cache-read tokens relative to plain input tokens", () => {
    const plainInput = estimateCostUsd("gemini-2.5-flash", { input_tokens: 1_000_000 });
    const cacheRead = estimateCostUsd("gemini-2.5-flash", { cache_read_input_tokens: 1_000_000 });
    expect(cacheRead).toBeLessThan(plainInput);
    expect(cacheRead).toBeCloseTo(0.075, 6);
  });

  it("returns 0 for an unknown model", () => {
    expect(estimateCostUsd("some-future-model", { input_tokens: 1_000_000, output_tokens: 1_000_000 })).toBe(0);
  });

  it("returns 0 for a null/undefined model", () => {
    expect(estimateCostUsd(null, { input_tokens: 1_000_000 })).toBe(0);
    expect(estimateCostUsd(undefined, { input_tokens: 1_000_000 })).toBe(0);
  });

  it("returns 0 for null/undefined tokens (grounded search has no usage)", () => {
    expect(estimateCostUsd("gemini-2.5-flash", null)).toBe(0);
    expect(estimateCostUsd("gemini-2.5-flash", undefined)).toBe(0);
  });

  it("treats missing individual token fields as 0", () => {
    expect(estimateCostUsd("gemini-2.5-flash", {})).toBe(0);
  });

  it("prices thinking_tokens at the model's output rate", () => {
    const cost = estimateCostUsd("gemini-2.5-flash", { thinking_tokens: 1_000_000 });
    expect(cost).toBeCloseTo(2.5, 6);
  });

  it("adds thinking_tokens cost on top of input/output/cache-read", () => {
    const withThinking = estimateCostUsd("gemini-2.5-flash", {
      input_tokens: 1_000_000,
      output_tokens: 1_000_000,
      thinking_tokens: 1_000_000,
    });
    const withoutThinking = estimateCostUsd("gemini-2.5-flash", {
      input_tokens: 1_000_000,
      output_tokens: 1_000_000,
    });
    expect(withThinking).toBeCloseTo(withoutThinking + 2.5, 6);
  });

  it("adds grounded-request cost via opts.groundedRequests", () => {
    const cost = estimateCostUsd("gemini-2.5-flash", { input_tokens: 1_000_000 }, { groundedRequests: 3 });
    expect(cost).toBeCloseTo(0.3 + 3 * GROUNDED_SEARCH_PRICE_USD, 6);
  });

  it("prices grounded requests even when the model/tokens are unknown", () => {
    expect(estimateCostUsd(null, null, { groundedRequests: 2 })).toBeCloseTo(2 * GROUNDED_SEARCH_PRICE_USD, 6);
    expect(estimateCostUsd("some-future-model", { input_tokens: 100 }, { groundedRequests: 1 })).toBeCloseTo(
      GROUNDED_SEARCH_PRICE_USD,
      6
    );
  });

  it("stays backward-compatible when opts is omitted", () => {
    expect(estimateCostUsd("gemini-2.5-flash", { input_tokens: 1_000_000 })).toBeCloseTo(0.3, 6);
  });
});

describe("resolveModelForCost", () => {
  it("prefers the event's own stored model", () => {
    expect(resolveModelForCost("gemini-2.5-flash-lite", "plan")).toBe("gemini-2.5-flash-lite");
  });

  it("falls back to the frozen mode map when no model is stored", () => {
    expect(resolveModelForCost(null, "interest")).toBe(MODE_MODEL_FALLBACK.interest);
    expect(resolveModelForCost(undefined, "agent:coach")).toBe(MODE_MODEL_FALLBACK["agent:coach"]);
  });

  it("returns null when neither a stored model nor a known mode is available", () => {
    expect(resolveModelForCost(null, "some_unknown_mode")).toBeNull();
    expect(resolveModelForCost(null, null)).toBeNull();
  });
});

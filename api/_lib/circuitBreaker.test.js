import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// CB_FAIL_THRESHOLD/CB_WINDOW_MS/CB_COOLDOWN_MS are read from process.env at
// module load time, so each test sets env vars then dynamically re-imports a
// fresh module instance (vi.resetModules) to pick them up. Fake timers give
// deterministic control over Date.now() for cooldown/half-open transitions
// without real sleeps.

vi.mock("../../db/redis.js", () => ({ getRedis: vi.fn(() => null) }));

async function freshBreaker({ threshold = 3, windowMs = 60_000, cooldownMs = 30_000 } = {}) {
  vi.resetModules();
  process.env.CB_FAIL_THRESHOLD = String(threshold);
  process.env.CB_WINDOW_MS = String(windowMs);
  process.env.CB_COOLDOWN_MS = String(cooldownMs);
  return import("./circuitBreaker.js");
}

describe("circuitBreaker", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-01T00:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("starts closed for a dependency with no recorded failures", async () => {
    const { getBreakerState } = await freshBreaker();
    expect(await getBreakerState("ai")).toBe("closed");
  });

  it("stays closed below CB_FAIL_THRESHOLD", async () => {
    const { getBreakerState, recordFailure } = await freshBreaker({ threshold: 3 });
    await recordFailure("ai");
    await recordFailure("ai");
    expect(await getBreakerState("ai")).toBe("closed");
  });

  it("trips open at CB_FAIL_THRESHOLD failures within CB_WINDOW_MS", async () => {
    const { getBreakerState, recordFailure } = await freshBreaker({ threshold: 3 });
    await recordFailure("ai");
    await recordFailure("ai");
    await recordFailure("ai");
    expect(await getBreakerState("ai")).toBe("open");
  });

  it("does not count failures outside the rolling window toward the threshold", async () => {
    const { getBreakerState, recordFailure } = await freshBreaker({ threshold: 3, windowMs: 10_000 });
    await recordFailure("ai");
    await recordFailure("ai");
    vi.advanceTimersByTime(11_000); // window elapsed — count resets
    await recordFailure("ai");
    expect(await getBreakerState("ai")).toBe("closed");
  });

  it("transitions open -> half-open once CB_COOLDOWN_MS elapses", async () => {
    const { getBreakerState, recordFailure } = await freshBreaker({ threshold: 1, cooldownMs: 5_000 });
    await recordFailure("ai");
    expect(await getBreakerState("ai")).toBe("open");
    vi.advanceTimersByTime(5_001);
    expect(await getBreakerState("ai")).toBe("half-open");
  });

  it("recordSuccess in half-open closes the breaker", async () => {
    const { getBreakerState, recordFailure, recordSuccess } = await freshBreaker({ threshold: 1, cooldownMs: 5_000 });
    await recordFailure("ai");
    vi.advanceTimersByTime(5_001);
    expect(await getBreakerState("ai")).toBe("half-open");
    await recordSuccess("ai");
    expect(await getBreakerState("ai")).toBe("closed");
  });

  it("a failure in half-open reopens immediately with a fresh cooldown", async () => {
    const { getBreakerState, recordFailure } = await freshBreaker({ threshold: 1, cooldownMs: 5_000 });
    await recordFailure("ai");
    vi.advanceTimersByTime(5_001);
    expect(await getBreakerState("ai")).toBe("half-open");
    await recordFailure("ai");
    expect(await getBreakerState("ai")).toBe("open");
    // fresh cooldown clock — 1ms after the original open+cooldown boundary
    // should still be open, not half-open again, since openedAt was reset.
    vi.advanceTimersByTime(1);
    expect(await getBreakerState("ai")).toBe("open");
  });

  it("a failure recorded while already open never closes the breaker (stale-window fall-through)", async () => {
    const { getBreakerState, recordFailure } = await freshBreaker({
      threshold: 2,
      windowMs: 10_000,
      cooldownMs: 60_000,
    });
    await recordFailure("ai");
    await recordFailure("ai"); // trips open; windowStart is the trip window's
    expect(await getBreakerState("ai")).toBe("open");
    vi.advanceTimersByTime(11_000); // window now stale, cooldown NOT elapsed
    await recordFailure("ai"); // a straggler in-flight failure lands post-trip
    expect(await getBreakerState("ai")).toBe("open"); // must not reset to closed
  });

  it("fails open (closed) for ai on a breaker-store read error", async () => {
    vi.resetModules();
    vi.doMock("../../db/redis.js", () => ({
      getRedis: () => ({
        get: () => {
          throw new Error("redis down");
        },
      }),
    }));
    process.env.CB_FAIL_THRESHOLD = "3";
    const { getBreakerState } = await import("./circuitBreaker.js");
    expect(await getBreakerState("ai")).toBe("closed");
    vi.doUnmock("../../db/redis.js");
  });

  it("NEVER fails open for auth — a store error denies (open) instead", async () => {
    vi.resetModules();
    vi.doMock("../../db/redis.js", () => ({
      getRedis: () => ({
        get: () => {
          throw new Error("redis down");
        },
      }),
    }));
    process.env.CB_FAIL_THRESHOLD = "3";
    const { getBreakerState } = await import("./circuitBreaker.js");
    expect(await getBreakerState("auth")).toBe("open");
    vi.doUnmock("../../db/redis.js");
  });

  describe("withBreaker", () => {
    it("calls fn and records success when the breaker is closed", async () => {
      const { withBreaker, getBreakerState } = await freshBreaker({ threshold: 1 });
      const fn = vi.fn().mockResolvedValue("ok");
      const result = await withBreaker("ai", fn);
      expect(result).toBe("ok");
      expect(fn).toHaveBeenCalledTimes(1);
      expect(await getBreakerState("ai")).toBe("closed");
    });

    it("records a failure and rethrows when fn rejects", async () => {
      const { withBreaker, getBreakerState } = await freshBreaker({ threshold: 1 });
      const fn = vi.fn().mockRejectedValue(new Error("boom"));
      await expect(withBreaker("ai", fn)).rejects.toThrow("boom");
      expect(await getBreakerState("ai")).toBe("open");
    });

    it("skips fn and resolves the fallback value when the breaker is open", async () => {
      const { withBreaker, recordFailure } = await freshBreaker({ threshold: 1 });
      await recordFailure("ai");
      const fn = vi.fn();
      const result = await withBreaker("ai", fn, { fallback: "cached" });
      expect(result).toBe("cached");
      expect(fn).not.toHaveBeenCalled();
    });

    it("invokes a function fallback with the CircuitOpenError when open", async () => {
      const { withBreaker, recordFailure, CircuitOpenError } = await freshBreaker({ threshold: 1 });
      await recordFailure("ai");
      const fallback = vi.fn((err) => `fallback:${err.dep}`);
      const result = await withBreaker("ai", vi.fn(), { fallback });
      expect(result).toBe("fallback:ai");
      expect(fallback).toHaveBeenCalledWith(expect.any(CircuitOpenError));
    });

    it("rejects with CircuitOpenError when open and no fallback is given", async () => {
      const { withBreaker, recordFailure, CircuitOpenError } = await freshBreaker({ threshold: 1 });
      await recordFailure("ai");
      await expect(withBreaker("ai", vi.fn())).rejects.toBeInstanceOf(CircuitOpenError);
    });
  });
});

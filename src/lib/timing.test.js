// Tests for the latency helpers (docs/archive/analytics-coverage-plan.md W4).
// The property that matters most is the negative one: nothing here may throw
// into a caller, because a timing failure must never break the AI request or
// the page render it is measuring. So every case that removes or breaks a
// clock asserts a null, never an exception.
//
// Runs in the node environment (vitest.config.js only maps *.dom.test.* to
// jsdom), so `performance` is stubbed the way sessionId.test.js stubs storage.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { msSince, msSincePageLoad, now } from "./timing.js";

function stubPerf(value) {
  vi.stubGlobal("performance", { now: () => value });
}

describe("now", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("prefers performance.now()", () => {
    stubPerf(1234.56);
    expect(now()).toBe(1234.56);
  });

  it("falls back to Date.now() when performance is absent", () => {
    // Fake timers patch `performance`, so they have to be installed while it
    // still exists — stubbing it away first makes vitest itself throw.
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-29T09:00:00Z"));
    vi.stubGlobal("performance", undefined);
    expect(now()).toBe(Date.now());
  });

  it("falls back when performance.now throws rather than propagating", () => {
    vi.stubGlobal("performance", {
      now: () => {
        throw new Error("blocked by a privacy extension");
      },
    });
    expect(() => now()).not.toThrow();
    expect(typeof now()).toBe("number");
  });

  // Some hardened/privacy browsers stub performance.now() to a non-number.
  it("falls back when performance.now returns something that is not a finite number", () => {
    vi.stubGlobal("performance", { now: () => Number.NaN });
    expect(Number.isFinite(now())).toBe(true);
  });
});

describe("msSince", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("returns whole milliseconds elapsed", () => {
    let clock = 1000;
    vi.stubGlobal("performance", { now: () => clock });
    const start = now();
    clock = 9421.7;
    expect(msSince(start)).toBe(8422);
  });

  it("returns 0 rather than null for an instant measurement", () => {
    stubPerf(500);
    expect(msSince(now())).toBe(0);
  });

  it.each([
    ["null", null],
    ["undefined", undefined],
    ["a string", "1000"],
    ["NaN", Number.NaN],
    ["Infinity", Number.POSITIVE_INFINITY],
  ])("returns null for a start of %s", (_label, start) => {
    stubPerf(500);
    expect(msSince(start)).toBeNull();
  });

  // A clock that runs backwards would otherwise write a negative duration_ms
  // into the events table. A missing number is honest; a negative one is not.
  it("returns null rather than a negative duration when the clock goes backwards", () => {
    let clock = 5000;
    vi.stubGlobal("performance", { now: () => clock });
    const start = now();
    clock = 1000;
    expect(msSince(start)).toBeNull();
  });
});

describe("msSincePageLoad", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // performance.now()'s time origin IS the navigation start, so this is the
  // number directly — no baseline arithmetic to get wrong.
  it("reports performance.now() rounded, since its origin is the navigation start", () => {
    stubPerf(842.4);
    expect(msSincePageLoad()).toBe(842);
  });

  it("returns a non-negative number on the Date.now() fallback path", () => {
    vi.stubGlobal("performance", undefined);
    const v = msSincePageLoad();
    expect(typeof v).toBe("number");
    expect(v).toBeGreaterThanOrEqual(0);
  });

  it("never throws when performance.now is hostile", () => {
    vi.stubGlobal("performance", {
      now: () => {
        throw new Error("nope");
      },
    });
    expect(() => msSincePageLoad()).not.toThrow();
  });
});

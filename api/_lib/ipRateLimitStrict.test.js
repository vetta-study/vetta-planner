// ipRateLimitStrict: the fail-closed variant (public API per-key rate). Unlike
// ipRateLimitOk it never degrades to the per-instance bucket when the shared
// store cannot answer.

import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mockGetRateLimiter = vi.fn(() => null);
vi.mock("../../db/redis.js", () => ({
  getRateLimiter: (...a) => mockGetRateLimiter(...a),
}));

beforeEach(() => {
  vi.resetModules();
  mockGetRateLimiter.mockReturnValue(null);
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
});

it("answers ok / limited from a working Redis limiter", async () => {
  const limit = vi.fn().mockResolvedValueOnce({ success: true }).mockResolvedValueOnce({ success: false });
  mockGetRateLimiter.mockReturnValue({ limit });
  const { ipRateLimitStrict } = await import("./ipRateLimit.js");
  expect(await ipRateLimitStrict("strict-ok", 5, "1 m", 60_000, "1")).toBe("ok");
  expect(await ipRateLimitStrict("strict-ok", 5, "1 m", 60_000, "1")).toBe("limited");
});

it("answers unavailable when a configured limiter throws, on every call, never from the in-memory bucket", async () => {
  mockGetRateLimiter.mockReturnValue({ limit: () => Promise.reject(new Error("upstash down")) });
  const { ipRateLimitStrict } = await import("./ipRateLimit.js");
  for (let i = 0; i < 3; i++) expect(await ipRateLimitStrict("strict-down", 1, "1 m", 60_000, "1")).toBe("unavailable");
});

it("answers unavailable when a configured limiter hangs past the timeout", async () => {
  vi.stubEnv("RATE_LIMIT_TIMEOUT_MS", "20");
  mockGetRateLimiter.mockReturnValue({ limit: () => new Promise(() => {}) });
  const { ipRateLimitStrict } = await import("./ipRateLimit.js");
  expect(await ipRateLimitStrict("strict-hang", 1, "1 m", 60_000, "1")).toBe("unavailable");
});

it("uses memory without Upstash outside production, and refuses in production", async () => {
  const { ipRateLimitStrict } = await import("./ipRateLimit.js");
  const prefix = `strict-${Math.random()}`;
  expect(await ipRateLimitStrict(prefix, 1, "1 m", 60_000, "1")).toBe("ok");
  expect(await ipRateLimitStrict(prefix, 1, "1 m", 60_000, "1")).toBe("limited");
  vi.stubEnv("VERCEL_ENV", "production");
  expect(await ipRateLimitStrict(`${prefix}-prod`, 1, "1 m", 60_000, "1")).toBe("unavailable");
});

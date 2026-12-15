import { beforeEach, expect, it, vi } from "vitest";

const mockGetRateLimiter = vi.fn(() => null);
vi.mock("../../db/redis.js", () => ({
  getRateLimiter: (...a) => mockGetRateLimiter(...a),
}));

beforeEach(() => {
  vi.resetModules();
  mockGetRateLimiter.mockReturnValue(null);
});

it("allows requests under the limit and blocks once exceeded (in-memory fallback)", async () => {
  const { ipRateLimitOk } = await import("./ipRateLimit.js");
  const prefix = `test-${Math.random()}`;
  expect(await ipRateLimitOk(prefix, 2, "10 m", 10 * 60 * 1000, "9.9.9.9")).toBe(true);
  expect(await ipRateLimitOk(prefix, 2, "10 m", 10 * 60 * 1000, "9.9.9.9")).toBe(true);
  expect(await ipRateLimitOk(prefix, 2, "10 m", 10 * 60 * 1000, "9.9.9.9")).toBe(false);
});

it("tracks distinct IPs in separate buckets", async () => {
  const { ipRateLimitOk } = await import("./ipRateLimit.js");
  const prefix = `test-${Math.random()}`;
  expect(await ipRateLimitOk(prefix, 1, "10 m", 10 * 60 * 1000, "1.1.1.1")).toBe(true);
  expect(await ipRateLimitOk(prefix, 1, "10 m", 10 * 60 * 1000, "2.2.2.2")).toBe(true);
  expect(await ipRateLimitOk(prefix, 1, "10 m", 10 * 60 * 1000, "1.1.1.1")).toBe(false);
});

it("uses the Redis-backed limiter when available instead of the fallback Map", async () => {
  const limit = vi.fn().mockResolvedValueOnce({ success: true }).mockResolvedValueOnce({ success: false });
  mockGetRateLimiter.mockReturnValue({ limit });
  const { ipRateLimitOk } = await import("./ipRateLimit.js");
  expect(await ipRateLimitOk("redis-test", 5, "10 m", 10 * 60 * 1000, "3.3.3.3")).toBe(true);
  expect(await ipRateLimitOk("redis-test", 5, "10 m", 10 * 60 * 1000, "3.3.3.3")).toBe(false);
  expect(limit).toHaveBeenCalledTimes(2);
});

it("enforceIpRateLimit writes a 429 and returns true when the limit is exceeded", async () => {
  const { enforceIpRateLimit } = await import("./ipRateLimit.js");
  const prefix = `test-${Math.random()}`;
  const res = {
    statusCode: null,
    body: undefined,
    status(c) {
      this.statusCode = c;
      return this;
    },
    json(b) {
      this.body = b;
      return this;
    },
  };
  const req = {};
  expect(await enforceIpRateLimit(req, res, prefix, 1, "10 m", 10 * 60 * 1000)).toBe(false);
  expect(await enforceIpRateLimit(req, res, prefix, 1, "10 m", 10 * 60 * 1000)).toBe(true);
  expect(res.statusCode).toBe(429);
});

// ── A CONFIGURED limiter that fails ─────────────────────────────────────────
// Previously unhandled: `await limiter.limit(ip)` had no try/catch, so a
// quota/network/plan failure escaped to withErrorHandler, became a 500, and
// opened an incident carrying caller-influenced text into the autofix pipeline.
// A Redis hiccup cost a service outage plus incident noise, not degraded
// limiting. See docs/mcp-server-plan.md §9.1.

it("degrades to in-memory limiting when a configured limiter throws, never rejecting", async () => {
  const limit = vi.fn().mockRejectedValue(new Error("upstash quota exceeded"));
  mockGetRateLimiter.mockReturnValue({ limit });
  const { ipRateLimitOk } = await import("./ipRateLimit.js");
  const prefix = `throw-${Math.random()}`;

  // Does not reject, and the in-memory bucket takes over with the same limit.
  await expect(ipRateLimitOk(prefix, 2, "10 m", 10 * 60 * 1000, "4.4.4.4")).resolves.toBe(true);
  expect(await ipRateLimitOk(prefix, 2, "10 m", 10 * 60 * 1000, "4.4.4.4")).toBe(true);
  expect(await ipRateLimitOk(prefix, 2, "10 m", 10 * 60 * 1000, "4.4.4.4")).toBe(false);
});

it("times out a hung limiter rather than holding the request open", async () => {
  vi.stubEnv("RATE_LIMIT_TIMEOUT_MS", "20");
  const limit = vi.fn(() => new Promise(() => {})); // never settles
  mockGetRateLimiter.mockReturnValue({ limit });
  const { ipRateLimitOk } = await import("./ipRateLimit.js");

  const started = Date.now();
  await expect(ipRateLimitOk(`hang-${Math.random()}`, 5, "10 m", 10 * 60 * 1000, "5.5.5.5")).resolves.toBe(true);
  expect(Date.now() - started).toBeLessThan(2000);
  vi.unstubAllEnvs();
});

it("enforceIpRateLimit returns 429, never 500, when the limiter is broken", async () => {
  // The whole point: a broken limiter must not surface as a server error.
  const limit = vi.fn().mockRejectedValue(new Error("network unreachable"));
  mockGetRateLimiter.mockReturnValue({ limit });
  const { enforceIpRateLimit } = await import("./ipRateLimit.js");
  const prefix = `broken-${Math.random()}`;
  const res = {
    statusCode: null,
    status(c) {
      this.statusCode = c;
      return this;
    },
    json() {
      return this;
    },
  };

  expect(await enforceIpRateLimit({}, res, prefix, 1, "10 m", 10 * 60 * 1000)).toBe(false);
  expect(res.statusCode).toBeNull();
  expect(await enforceIpRateLimit({}, res, prefix, 1, "10 m", 10 * 60 * 1000)).toBe(true);
  expect(res.statusCode).toBe(429);
});

it("throttles the outage warning instead of logging once per request", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const limit = vi.fn().mockRejectedValue(new Error("down"));
  mockGetRateLimiter.mockReturnValue({ limit });
  const { ipRateLimitOk } = await import("./ipRateLimit.js");
  const prefix = `noisy-${Math.random()}`;

  for (let i = 0; i < 5; i++) {
    await ipRateLimitOk(prefix, 100, "10 m", 10 * 60 * 1000, "6.6.6.6");
  }

  expect(warn).toHaveBeenCalledTimes(1);
  warn.mockRestore();
});

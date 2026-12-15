import { beforeEach, describe, expect, it, vi } from "vitest";

// Register OPEN-32: the AI caps count ai_call rows that are only written once
// a run finishes, so a burst of simultaneous requests all saw the same count
// and all passed. checkAiRateLimit now reserves an in-flight slot first.

const mockExecute = vi.fn();
const mockReturning = vi.fn();
const mockInsertValues = vi.fn(() => ({ returning: mockReturning }));
const mockDeleteWhere = vi.fn();
const mockDb = {
  execute: mockExecute,
  insert: vi.fn(() => ({ values: mockInsertValues })),
  delete: vi.fn(() => ({ where: mockDeleteWhere })),
};

vi.mock("../../db/client.js", () => ({
  getDb: () => mockDb,
  schema: { memberships: {}, events: { id: "events.id" } },
}));

vi.mock("drizzle-orm", () => ({
  asc: (col) => ({ asc: col }),
  eq: (a, b) => ({ eq: [a, b] }),
  sql: Object.assign((strings, ...values) => ({ sql: strings, values }), { raw: (s) => ({ sql: s }) }),
}));

// In-memory stand-in for Upstash with the two commands the lock uses. Each
// call yields to the event loop first, so concurrent callers really interleave.
let redisStore;
let fakeRedis;
function makeFakeRedis() {
  return {
    set: vi.fn(async (key, value, opts) => {
      await Promise.resolve();
      if (opts?.nx && redisStore.has(key)) return null;
      redisStore.set(key, value);
      return "OK";
    }),
    eval: vi.fn(async (_script, [key], [token]) => {
      await Promise.resolve();
      if (redisStore.get(key) !== token) return 0;
      redisStore.delete(key);
      return 1;
    }),
  };
}
let redisAvailable = true;
vi.mock("../../db/redis.js", () => ({
  getRedis: () => (redisAvailable ? fakeRedis : null),
}));

vi.mock("./auth.js", () => ({ ensureMembership: vi.fn(), isPseudonymousTenantError: () => false }));
vi.mock("./tenant.js", () => ({ getTenant: vi.fn() }));
vi.mock("./sentry.js", () => ({ captureServerError: vi.fn() }));

import { readFileSync } from "node:fs";
import {
  AI_INFLIGHT_SLOTS_PER_USER,
  AI_INFLIGHT_TTL_MS,
  AI_ROUTE_MAX_DURATION_S,
  checkAiRateLimit,
  getAuthedMonthlyModeCount,
  logGuardRejection,
  reapStaleAiCallPending,
} from "./aiRequestGuard.js";

const user = { id: "u1" };
const req = { body: {}, headers: {}, socket: {} };

function counts(n) {
  mockExecute.mockImplementation(async () => ({ rows: [{ count: n }] }));
}

beforeEach(() => {
  vi.clearAllMocks();
  redisStore = new Map();
  fakeRedis = makeFakeRedis();
  redisAvailable = true;
  mockReturning.mockResolvedValue([{ id: 99 }]);
  mockDeleteWhere.mockResolvedValue(undefined);
  counts(0);
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("checkAiRateLimit — Upstash in-flight lock", () => {
  it("lets at most AI_INFLIGHT_SLOTS_PER_USER of a concurrent burst through and 429s the rest", async () => {
    const burst = 10;
    const results = await Promise.all(Array.from({ length: burst }, () => checkAiRateLimit(req, user)));
    const passed = results.filter((r) => r.ok);
    const refused = results.filter((r) => !r.ok);

    expect(passed).toHaveLength(AI_INFLIGHT_SLOTS_PER_USER);
    expect(refused).toHaveLength(burst - AI_INFLIGHT_SLOTS_PER_USER);
    for (const r of refused) {
      expect(r).toMatchObject({ status: 429, reason: "in_flight" });
      expect(r.error).toMatch(/still running/);
    }
    // Lock path writes no pending row.
    expect(mockDb.insert).not.toHaveBeenCalled();
  });

  it("frees the slot on release, so the next request passes", async () => {
    const held = await Promise.all(
      Array.from({ length: AI_INFLIGHT_SLOTS_PER_USER }, () => checkAiRateLimit(req, user))
    );
    expect(held.every((r) => r.ok)).toBe(true);
    expect((await checkAiRateLimit(req, user)).reason).toBe("in_flight");

    await held[0].release();
    await held[0].release(); // idempotent
    expect((await checkAiRateLimit(req, user)).ok).toBe(true);
  });

  it("keys the lock per user — another user is not blocked", async () => {
    await Promise.all(Array.from({ length: AI_INFLIGHT_SLOTS_PER_USER }, () => checkAiRateLimit(req, user)));
    expect((await checkAiRateLimit(req, { id: "u2" })).ok).toBe(true);
  });

  it("sets each slot with NX and a TTL so a never-released slot expires", async () => {
    await checkAiRateLimit(req, user);
    expect(fakeRedis.set).toHaveBeenCalledWith("ai-inflight:u1:0", expect.any(String), {
      nx: true,
      px: AI_INFLIGHT_TTL_MS,
    });
  });

  it("defaults to 4 slots — the overlap an ordinary student can produce", () => {
    // Continue/Back/Continue on About You (2 un-aborted column suggestions),
    // then Suggest, then an off-list profession lookup.
    expect(AI_INFLIGHT_SLOTS_PER_USER).toBe(4);
  });

  it("does not log an in_flight refusal as a rate_limited abuse event", async () => {
    await logGuardRejection(req, user, { ok: false, status: 429, reason: "in_flight" }, "agent");
    expect(mockDb.insert).not.toHaveBeenCalled();
  });

  it("releases the slot itself when a cap refuses the request", async () => {
    counts(10_000); // over the hourly cap
    const r = await checkAiRateLimit(req, user);
    expect(r).toMatchObject({ ok: false, reason: "hourly" });
    expect(redisStore.size).toBe(0);
  });

  it("does not touch Redis for a signed-out caller", async () => {
    const r = await checkAiRateLimit(req, null);
    expect(r.status).toBe(401);
    expect(fakeRedis.set).not.toHaveBeenCalled();
  });
});

describe("checkAiRateLimit — pending-row fallback (no Upstash)", () => {
  it("writes an ai_call_pending row before counting and deletes it on release", async () => {
    redisAvailable = false;
    const r = await checkAiRateLimit(req, user, { mode: "profession_lookup" });
    expect(r.ok).toBe(true);
    expect(mockInsertValues).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "u1",
        type: "ai_call_pending",
        payload: expect.objectContaining({ status: "pending", mode: "profession_lookup" }),
      })
    );
    // The insert happened before any count query.
    expect(mockInsertValues.mock.invocationCallOrder[0]).toBeLessThan(mockExecute.mock.invocationCallOrder[0]);
    // Every count includes pending reservations.
    for (const [q] of mockExecute.mock.calls) expect(q.values).toContain("ai_call_pending");

    await r.release();
    expect(mockDeleteWhere).toHaveBeenCalledWith({ eq: ["events.id", 99] });
  });

  it("does not count its own reservation, but does count other in-flight ones", async () => {
    redisAvailable = false;
    // DB sees 50 rows: 49 finished/pending others + this request's own pending row.
    counts(50);
    const r = await checkAiRateLimit(req, user);
    expect(r.ok).toBe(true);
    expect(r.monthCount).toBe(49);

    // 51 rows = the cap (50/hour) already reached by others → refused, row removed.
    counts(51);
    const refused = await checkAiRateLimit(req, user);
    expect(refused).toMatchObject({ ok: false, reason: "hourly" });
    expect(mockDeleteWhere).toHaveBeenCalledTimes(1);
  });

  it("falls back to a pending row when Upstash errors", async () => {
    fakeRedis.set.mockRejectedValueOnce(new Error("upstash down"));
    const r = await checkAiRateLimit(req, user);
    expect(r.ok).toBe(true);
    expect(mockInsertValues).toHaveBeenCalledWith(expect.objectContaining({ type: "ai_call_pending" }));
  });

  it("proceeds unreserved when the pending insert itself fails (same fail-open as the counts)", async () => {
    redisAvailable = false;
    mockReturning.mockRejectedValueOnce(new Error("db down"));
    const r = await checkAiRateLimit(req, user);
    expect(r.ok).toBe(true);
    await r.release();
    expect(mockDeleteWhere).not.toHaveBeenCalled();
  });

  it("counts a pending row only while it is younger than the slot TTL", async () => {
    redisAvailable = false;
    const before = Date.now();
    await checkAiRateLimit(req, user);
    for (const [q] of mockExecute.mock.calls) {
      const text = q.sql.join("?");
      expect(text).toMatch(/type = 'ai_call' or \(type = \? and created_at >= \?\)/);
      const liveSince = q.values[q.values.indexOf("ai_call_pending") + 1];
      expect(liveSince).toBeInstanceOf(Date);
      expect(before - liveSince.getTime()).toBeGreaterThanOrEqual(AI_INFLIGHT_TTL_MS - 50);
      expect(before - liveSince.getTime()).toBeLessThanOrEqual(AI_INFLIGHT_TTL_MS + 50);
    }
  });
});

describe("getAuthedMonthlyModeCount", () => {
  it("counts the same rows as the monthly cap (live pending reservations included)", async () => {
    counts(7);
    expect(await getAuthedMonthlyModeCount("u1", "profession_lookup")).toBe(7);
    const [q] = mockExecute.mock.calls[0];
    expect(q.sql.join("?")).toMatch(/type = 'ai_call' or \(type = \? and created_at >= \?\)/);
    expect(q.values).toContain("ai_call_pending");
  });
});

describe("reapStaleAiCallPending", () => {
  it("deletes at most 500 ai_call_pending rows older than TTL + margin and returns the count", async () => {
    mockExecute.mockResolvedValueOnce({ rowCount: 3, rows: [] });
    const before = Date.now();
    expect(await reapStaleAiCallPending(mockDb)).toBe(3);
    const [q] = mockExecute.mock.calls[0];
    const text = q.sql.join("?");
    expect(text).toMatch(/delete from events/);
    expect(text).toMatch(/limit 500/);
    expect(q.values[0]).toBe("ai_call_pending");
    // Never reaps a row that could still belong to a running request.
    expect(before - q.values[1].getTime()).toBeGreaterThan(AI_INFLIGHT_TTL_MS);
  });

  it("never throws — a failed delete returns null and is retried next tick", async () => {
    mockExecute.mockRejectedValueOnce(new Error("db down"));
    expect(await reapStaleAiCallPending(mockDb)).toBeNull();
  });
});

// The TTL must outlive every guarded run, or a slot frees while its run is
// still going. Read the literals the way Vercel does — statically.
describe("in-flight TTL vs route maxDuration", () => {
  it.each([
    "../agent.js",
    "../chat.js",
    "../professions-lookup.js",
  ])("%s declares a maxDuration the TTL covers", (rel) => {
    const src = readFileSync(new URL(rel, import.meta.url), "utf8");
    const m = src.match(/export const config = \{ maxDuration: (\d+) \}/);
    expect(m, `${rel} must declare an explicit maxDuration`).not.toBeNull();
    const maxDuration = Number(m[1]);
    expect(maxDuration).toBeLessThanOrEqual(AI_ROUTE_MAX_DURATION_S);
    expect(AI_INFLIGHT_TTL_MS).toBeGreaterThan(maxDuration * 1000);
  });
});

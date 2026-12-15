// cachedForecast's two cache layers: the per-instance memo must expire when the
// shared (Redis) entry it was copied from expires, not a full TTL after the copy.

import { beforeEach, describe, expect, it, vi } from "vitest";

const cache = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn(async () => {}) }));
vi.mock("../cache.js", () => ({ cacheGet: cache.get, cacheSet: cache.set }));
const forecast = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("../admin/institutionDemand.js", () => ({
  getDemandForecast: forecast.get,
  demandTermLabeller: () => () => "",
  demandToCsv: () => "",
}));

const { _resetDemandMemo, cachedForecast } = await import("./scheduling.js");

const TTL_MS = 600_000;
const T0 = 1_800_000_000_000;
const VALUE = { terms: [{ term: 1, courses: [] }] };

beforeEach(() => {
  _resetDemandMemo();
  cache.get.mockReset();
  cache.set.mockClear();
  forecast.get.mockReset();
});

describe("cachedForecast memo", () => {
  it("expires a memo copied from Redis at the Redis entry's own age, not the copy time", async () => {
    cache.get.mockResolvedValue({ at: T0, value: VALUE });
    expect(await cachedForecast({}, 1, T0 + 500_000)).toEqual(VALUE);
    // Still inside the entry's TTL: served from the memo.
    await cachedForecast({}, 1, T0 + 550_000);
    expect(cache.get).toHaveBeenCalledTimes(1);
    // Past the ORIGINAL expiry (T0 + TTL) but within TTL of the copy: must ask Redis again.
    await cachedForecast({}, 1, T0 + TTL_MS + 1000);
    expect(cache.get).toHaveBeenCalledTimes(2);
    expect(forecast.get).not.toHaveBeenCalled();
  });

  it("stamps a freshly computed forecast with now, in Redis and in the memo", async () => {
    cache.get.mockResolvedValue(null);
    forecast.get.mockResolvedValue({ terms: [{ term: 1, courses: [], electives: [], truncated: false }] });
    const first = await cachedForecast({}, 1, T0);
    expect(cache.set).toHaveBeenCalledWith(expect.stringContaining(":1"), { at: T0, value: first }, 600);
    await cachedForecast({}, 1, T0 + TTL_MS - 1);
    expect(forecast.get).toHaveBeenCalledTimes(1);
    await cachedForecast({}, 1, T0 + TTL_MS + 1);
    expect(forecast.get).toHaveBeenCalledTimes(2);
  });
});

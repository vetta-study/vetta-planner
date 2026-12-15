import { beforeEach, describe, expect, it, vi } from "vitest";

// tenant.js is the single chokepoint every tenant-scoped endpoint funnels
// through, so these tests pin the security-relevant behaviour: a malformed slug
// never reaches the DB, the cache short-circuits the query, and only a real hit
// is cached. Drizzle's query builder is mocked — we verify orchestration, not SQL.

const mockSelect = vi.fn();
const mockDb = { select: mockSelect };
vi.mock("../../db/client.js", () => ({
  getDb: () => mockDb,
  schema: { tenants: { slug: "slug" } },
}));

vi.mock("drizzle-orm", () => ({
  eq: (a, b) => ({ eq: [a, b] }),
}));

const mockCacheGet = vi.fn();
const mockCacheSet = vi.fn();
vi.mock("./cache.js", () => ({
  cacheGet: (...a) => mockCacheGet(...a),
  cacheSet: (...a) => mockCacheSet(...a),
}));

const mockIsValidTenantSlug = vi.fn();
vi.mock("./rateLimit.js", () => ({
  isValidTenantSlug: (...a) => mockIsValidTenantSlug(...a),
}));

import { getTenant, getTenantUncached, resolveTenant, tenantSlugFrom, UNCACHED_TENANT_KEYS } from "./tenant.js";

// Builds the chain getTenant drives: select().from().where().limit(1).
function selectChain(result) {
  return { from: () => ({ where: () => ({ limit: () => Promise.resolve(result) }) }) };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockIsValidTenantSlug.mockReturnValue(true);
  mockCacheGet.mockResolvedValue(null);
  mockCacheSet.mockResolvedValue(undefined);
});

describe("getTenant", () => {
  it("rejects a malformed slug before touching the cache or DB (ENG-003)", async () => {
    mockIsValidTenantSlug.mockReturnValue(false);
    const result = await getTenant("../etc/passwd");
    expect(result).toBeNull();
    expect(mockCacheGet).not.toHaveBeenCalled();
    expect(mockSelect).not.toHaveBeenCalled();
  });

  it("returns the cached tenant without hitting the DB", async () => {
    const cached = { id: 1, slug: "tudelft" };
    mockCacheGet.mockResolvedValue(cached);
    const result = await getTenant("tudelft");
    expect(result).toBe(cached);
    expect(mockCacheGet).toHaveBeenCalledWith("tenant:slug:v2:tudelft");
    expect(mockSelect).not.toHaveBeenCalled();
  });

  it("queries the DB on a cache miss and caches a hit", async () => {
    const row = { id: 2, slug: "tum" };
    mockSelect.mockReturnValue(selectChain([row]));
    const result = await getTenant("tum");
    expect(result).toEqual(row);
    expect(mockSelect).toHaveBeenCalledOnce();
    expect(mockCacheSet).toHaveBeenCalledWith("tenant:slug:v2:tum", row, 300);
  });

  it("returns null and does not cache when the tenant is unknown", async () => {
    mockSelect.mockReturnValue(selectChain([]));
    const result = await getTenant("ghost");
    expect(result).toBeNull();
    expect(mockCacheSet).not.toHaveBeenCalled();
  });
});

describe("tenantSlugFrom", () => {
  it("reads ?tenant, then ?slug", () => {
    expect(tenantSlugFrom({ query: { tenant: "tudelft" } })).toBe("tudelft");
    expect(tenantSlugFrom({ query: { slug: "tum" } })).toBe("tum");
  });

  it("returns null for a missing or non-string slug", () => {
    expect(tenantSlugFrom({ query: {} })).toBeNull();
    expect(tenantSlugFrom({ query: { tenant: ["a", "b"] } })).toBeNull();
    expect(tenantSlugFrom({})).toBeNull();
  });
});

describe("resolveTenant", () => {
  it("resolves a slug from the query", async () => {
    const row = { id: 3, slug: "tudelft" };
    mockSelect.mockReturnValue(selectChain([row]));
    const result = await resolveTenant({ query: { tenant: "tudelft" }, body: {} });
    expect(result).toEqual(row);
  });

  it("falls back to the request body when the query has no slug", async () => {
    const row = { id: 4, slug: "tum" };
    mockSelect.mockReturnValue(selectChain([row]));
    const result = await resolveTenant({ query: {}, body: { tenant: "tum" } });
    expect(result).toEqual(row);
  });

  it("returns null when no slug is present anywhere", async () => {
    const result = await resolveTenant({ query: {}, body: {} });
    expect(result).toBeNull();
    expect(mockSelect).not.toHaveBeenCalled();
  });
});

// OPEN-31: names/emails (coordinator cohort cache), token hashes and the digest
// never enter the shared cache — the DB read itself does not select them.
describe("getTenant cache contents", () => {
  it("selects no coordinator, token-hash or digest column", async () => {
    mockCacheGet.mockResolvedValue(null);
    mockSelect.mockReturnValue(selectChain([{ id: 1, slug: "tum" }]));
    await getTenant("tum");
    const selected = Object.keys(mockSelect.mock.calls.at(-1)[0]);
    expect(selected).toContain("featureFlags");
    for (const k of UNCACHED_TENANT_KEYS) expect(selected).not.toContain(k);
  });
});

describe("getTenantUncached", () => {
  it("reads exactly the uncached columns from the DB, never the cache", async () => {
    const row = { coordinatorTokenHash: "h" };
    mockSelect.mockReturnValue(selectChain([row]));
    expect(await getTenantUncached(7, mockDb)).toBe(row);
    expect(Object.keys(mockSelect.mock.calls.at(-1)[0]).sort()).toEqual([...UNCACHED_TENANT_KEYS].sort());
    expect(mockCacheGet).not.toHaveBeenCalled();
  });

  it("returns {} for an unknown tenant", async () => {
    mockSelect.mockReturnValue(selectChain([]));
    expect(await getTenantUncached(999, mockDb)).toEqual({});
  });
});

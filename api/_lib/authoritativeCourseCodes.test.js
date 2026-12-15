import { beforeEach, describe, expect, it, vi } from "vitest";

// CATALOGUE-TRUST-HARDENING — the DB-backed code-set authority. Mocks the
// Drizzle client the same way hydratePlan.test.js does (chainable
// select().from().where() resolving to rows); each test uses a distinct
// tenantId so the module-level TTL cache never bleeds between tests.

const mockSelect = vi.fn();
const mockGetDb = vi.fn(() => ({ select: mockSelect }));

vi.mock("../../db/client.js", () => ({
  getDb: (...a) => mockGetDb(...a),
  schema: {
    courses: { code: "code", tenantId: "tenant_id" },
  },
}));

vi.mock("drizzle-orm", () => ({
  eq: (a, b) => ({ eq: [a, b] }),
}));

import { filterAddsToAuthoritative, getAuthoritativeCodeSet } from "./authoritativeCourseCodes.js";

function chain(result) {
  return {
    from: () => ({
      where: () => (result instanceof Error ? Promise.reject(result) : Promise.resolve(result)),
    }),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockGetDb.mockReturnValue({ select: mockSelect });
});

describe("getAuthoritativeCodeSet", () => {
  it("returns null for a null/missing tenantId (no authority — caller skips the check)", async () => {
    expect(await getAuthoritativeCodeSet(null)).toBeNull();
    expect(await getAuthoritativeCodeSet(undefined)).toBeNull();
    expect(mockSelect).not.toHaveBeenCalled();
  });

  it("fetches the tenant's codes from the DB as a Set", async () => {
    mockSelect.mockReturnValue(chain([{ code: "AE1110" }, { code: "AE2220" }]));
    const set = await getAuthoritativeCodeSet(9001);
    expect(set).toEqual(new Set(["AE1110", "AE2220"]));
  });

  it("caches per tenant — the second call within the TTL makes no DB query", async () => {
    mockSelect.mockReturnValue(chain([{ code: "AE1" }]));
    await getAuthoritativeCodeSet(9002);
    await getAuthoritativeCodeSet(9002);
    expect(mockSelect).toHaveBeenCalledTimes(1);
  });

  it("returns null on a DB error with no cached copy (fail-open, never fail-closed on outage)", async () => {
    mockSelect.mockReturnValue(chain(new Error("connection refused")));
    expect(await getAuthoritativeCodeSet(9003)).toBeNull();
  });

  it("treats an EMPTY result set as authoritative (a tenant with no DB courses has no valid codes)", async () => {
    mockSelect.mockReturnValue(chain([]));
    const set = await getAuthoritativeCodeSet(9004);
    expect(set).toEqual(new Set());
  });
});

describe("filterAddsToAuthoritative", () => {
  const codeSet = new Set(["AE1", "AE2"]);

  it("drops adds whose code is not in the authoritative set, keeping item shape for survivors", () => {
    const adds = [
      { code: "AE1", reason: "good", provenance: "ai" },
      { code: "FAKE-999", reason: "fabricated by a malicious client catalogue" },
      "AE2",
      "EVIL",
    ];
    const result = filterAddsToAuthoritative(adds, codeSet);
    expect(result.adds).toEqual([{ code: "AE1", reason: "good", provenance: "ai" }, "AE2"]);
    expect(result.dropped).toEqual(["FAKE-999", "EVIL"]);
  });

  it("passes everything through untouched when codeSet is null (no authority available)", () => {
    const adds = [{ code: "ANY" }];
    expect(filterAddsToAuthoritative(adds, null)).toEqual({ adds, dropped: [] });
  });

  it("drops everything against an empty (but authoritative) set", () => {
    const result = filterAddsToAuthoritative([{ code: "AE1" }], new Set());
    expect(result.adds).toEqual([]);
    expect(result.dropped).toEqual(["AE1"]);
  });

  it("handles non-array adds and code-less items without throwing", () => {
    expect(filterAddsToAuthoritative(undefined, codeSet)).toEqual({ adds: [], dropped: [] });
    const result = filterAddsToAuthoritative([{}], codeSet);
    expect(result.adds).toEqual([]);
    expect(result.dropped).toHaveLength(1);
  });
});

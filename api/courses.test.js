import { beforeEach, describe, expect, it, vi } from "vitest";

// ── Boundary mocks for api/courses.js ────────────────────────────────────────
// courses.js is a tenant-scoped catalogue read with a cache in front. These
// tests verify tenant resolution, the cache hit/miss branch, that the query is
// tenant-scoped, and the re-shaped response, not Drizzle internals.

let selectQueue = [];
let whereArgs = [];

function chain(value) {
  const obj = {
    from: () => obj,
    where: (a) => {
      whereArgs.push(a);
      return obj;
    },
    // biome-ignore lint/suspicious/noThenProperty: intentional thenable mock.
    then: (resolve, reject) => Promise.resolve(value).then(resolve, reject),
    catch: (reject) => Promise.resolve(value).catch(reject),
  };
  return obj;
}

const mockDb = { select: vi.fn(() => chain(selectQueue.shift())) };

vi.mock("../db/client.js", () => ({
  getDb: () => mockDb,
  schema: {
    courses: {
      code: "courses.code",
      tenantId: "courses.tenantId",
    },
  },
}));

vi.mock("drizzle-orm", () => ({ eq: (a, b) => ({ eq: [a, b] }) }));

const mockHandleCors = vi.fn(() => false);
const mockVerify = vi.fn();
const mockResolveUser = vi.fn();
vi.mock("./_lib/auth.js", () => ({
  handleCorsAndMethod: (...a) => mockHandleCors(...a),
  verifyClerkSession: (...a) => mockVerify(...a),
  resolveUserByClerkId: (...a) => mockResolveUser(...a),
}));

const mockCacheGet = vi.fn();
const mockCacheSet = vi.fn();
vi.mock("./_lib/cache.js", () => ({
  cacheGet: (...a) => mockCacheGet(...a),
  cacheSet: (...a) => mockCacheSet(...a),
  cacheDel: vi.fn(),
}));

const mockGetTenant = vi.fn();
const mockTenantSlugFrom = vi.fn();
vi.mock("./_lib/tenant.js", () => ({
  getTenant: (...a) => mockGetTenant(...a),
  tenantSlugFrom: (...a) => mockTenantSlugFrom(...a),
}));

vi.mock("./_lib/withErrorHandler.js", () => ({ withErrorHandler: (h) => h }));

import handler from "./courses.js";

function makeRes() {
  const res = {
    statusCode: null,
    body: undefined,
    headers: {},
    status(c) {
      res.statusCode = c;
      return res;
    },
    json(b) {
      res.body = b;
      return res;
    },
    setHeader(k, v) {
      res.headers[k] = v;
    },
  };
  return res;
}

beforeEach(() => {
  vi.clearAllMocks();
  selectQueue = [];
  whereArgs = [];
  mockHandleCors.mockReturnValue(false);
  mockTenantSlugFrom.mockReturnValue("tudelft");
  mockGetTenant.mockResolvedValue({ id: 7, slug: "tudelft" });
  mockCacheGet.mockResolvedValue(null);
  mockCacheSet.mockResolvedValue(undefined);
  // A signed-in member unless a test says otherwise (06-spec §2.2).
  mockVerify.mockResolvedValue({ clerkId: "user_1" });
  mockResolveUser.mockResolvedValue({ id: "uuid-1", email: "student@tudelft.nl" });
});

// ── Members-only (06-spec S-06, founder decision D2) ─────────────────────────
describe("access", () => {
  it("401s without a token, before the cache or the database is read (AC-10)", async () => {
    mockVerify.mockResolvedValue(null);
    const res = makeRes();
    await handler({ query: { tenant: "tudelft" }, headers: {} }, res);
    expect(res.statusCode).toBe(401);
    expect(res.body).toEqual({ error: "sign_in_required" });
    expect(res.headers["Cache-Control"]).toBe("no-store");
    expect(mockCacheGet).not.toHaveBeenCalled();
    expect(mockDb.select).not.toHaveBeenCalled();
  });

  it("403s an ID account outside its own tenant", async () => {
    mockResolveUser.mockResolvedValue({ id: "uuid-2", email: "s-abc12345@anon.vetta.study" });
    const res = makeRes();
    await handler({ query: { tenant: "tudelft" }, headers: {} }, res);
    expect(res.statusCode).toBe(403);
    expect(res.body).toEqual({ error: "not_member" });
    expect(res.headers["Cache-Control"]).toBe("no-store");
  });

  it("serves a member privately, varying on Authorization (AC-11)", async () => {
    selectQueue = [[]];
    const res = makeRes();
    await handler({ query: { tenant: "tudelft" }, headers: {} }, res);
    expect(res.statusCode).toBe(200);
    expect(res.headers["Cache-Control"]).toBe("private, max-age=60");
    expect(res.headers.Vary).toBe("Origin, Authorization");
    expect(res.headers["Cache-Control"]).not.toMatch(/public|s-maxage/);
  });

  it("lets the CDN cache a public planner catalogue, for anonymous and signed-in callers alike", async () => {
    mockGetTenant.mockResolvedValue({ id: 9, slug: "tudelft-ide", featureFlags: { publicPlanner: true } });
    for (const session of [null, { clerkId: "user_1" }]) {
      mockVerify.mockResolvedValue(session);
      mockCacheGet.mockResolvedValueOnce([{ code: "IDE1" }]);
      const res = makeRes();
      await handler({ query: { tenant: "tudelft-ide" }, headers: {} }, res);
      expect(res.statusCode).toBe(200);
      expect(res.headers["Cache-Control"]).toBe("public, s-maxage=60, stale-while-revalidate=60");
      expect(res.headers.Vary).toBe("Origin");
    }
  });

  it("never makes a members-only catalogue public (flag absent, false or truthy-but-not-true)", async () => {
    for (const publicPlanner of [undefined, false, "true", 1]) {
      mockGetTenant.mockResolvedValue({ id: 7, slug: "tudelft", featureFlags: { publicPlanner } });
      mockCacheGet.mockResolvedValueOnce([{ code: "AE1" }]);
      const res = makeRes();
      await handler({ query: { tenant: "tudelft" }, headers: {} }, res);
      expect(res.statusCode).toBe(200);
      expect(res.headers["Cache-Control"]).toBe("private, max-age=60");
    }
  });

  it("serves a cache hit privately too", async () => {
    mockCacheGet.mockResolvedValueOnce([{ code: "AE1" }]);
    const res = makeRes();
    await handler({ query: { tenant: "tudelft" }, headers: {} }, res);
    expect(res.headers["Cache-Control"]).toBe("private, max-age=60");
    expect(res.headers.Vary).toBe("Origin, Authorization");
  });
});

it("400s when no tenant slug is present", async () => {
  mockTenantSlugFrom.mockReturnValueOnce(null);
  const res = makeRes();
  await handler({ query: {}, headers: {} }, res);
  expect(res.statusCode).toBe(400);
  expect(res.body).toEqual({ error: "Missing ?tenant=slug" });
});

it("404s an unknown tenant", async () => {
  mockGetTenant.mockResolvedValueOnce(null);
  const res = makeRes();
  await handler({ query: { tenant: "nope" }, headers: {} }, res);
  expect(res.statusCode).toBe(404);
  expect(res.body).toEqual({ error: "Unknown tenant" });
});

it("serves from cache without querying the db on a hit", async () => {
  mockCacheGet.mockResolvedValueOnce([{ code: "AE1" }]);
  const res = makeRes();
  await handler({ query: { tenant: "tudelft" }, headers: {} }, res);
  expect(res.statusCode).toBe(200);
  expect(res.body).toEqual({ tenant: "tudelft", courses: [{ code: "AE1" }] });
  expect(res.headers["Cache-Control"]).toBe("private, max-age=60");
  expect(mockDb.select).not.toHaveBeenCalled();
  expect(mockCacheSet).not.toHaveBeenCalled();
});

it("on a cache miss queries the tenant-scoped catalogue, reshapes, and repopulates the cache", async () => {
  const courseRows = [
    {
      code: "AE1",
      name: "Aero 1",
      ec: 5,
      quarters: [1],
      span: 1,
      tracksCodes: ["ASM"],
      profileCodes: ["MM"],
      type: "core",
      category: null,
      tags: [],
      externalId: "ext-1",
      prereqs: [],
      desc: "d",
      assessment: "exam",
      expectedKnowledge: "calc",
    },
  ];
  selectQueue = [courseRows];
  const res = makeRes();
  await handler({ query: { tenant: "tudelft" }, headers: {} }, res);

  expect(res.statusCode).toBe(200);
  expect(res.body.tenant).toBe("tudelft");
  expect(res.body.courses).toEqual([
    {
      code: "AE1",
      name: "Aero 1",
      ec: 5,
      quarters: [1],
      span: 1,
      tracks: ["ASM"],
      profiles: ["MM"],
      type: "core",
      category: undefined,
      tags: [],
      id: "ext-1",
      prereqs: [],
      desc: "d",
      assessment: "exam",
      expectedKnowledge: "calc",
    },
  ]);
  // catalogue query is scoped to the tenant id
  expect(whereArgs[0]).toEqual({ eq: ["courses.tenantId", 7] });
  expect(mockCacheSet).toHaveBeenCalledWith("courses:tenant:7", res.body.courses, 300);
});

it("omits `i18n` entirely from the response when a course row has no translation (byte-identical tudelft payload)", async () => {
  const courseRows = [
    {
      code: "AE1",
      name: "Aero 1",
      ec: 5,
      quarters: [1],
      span: 1,
      tracksCodes: [],
      profileCodes: [],
      type: "core",
      category: null,
      tags: [],
      externalId: null,
      prereqs: [],
      desc: "d",
      assessment: "exam",
      expectedKnowledge: "calc",
      i18n: null, // every non-bilingual tenant's rows, per migration 0020
    },
  ];
  selectQueue = [courseRows, []];
  const res = makeRes();
  await handler({ query: { tenant: "tudelft" }, headers: {} }, res);
  expect(res.statusCode).toBe(200);
  expect(res.body.courses[0]).not.toHaveProperty("i18n");
});

it("passes through `i18n` when a course row has a translation (bilingual tenant)", async () => {
  const courseRows = [
    {
      code: "AE1",
      name: "Aerodynamics",
      ec: 5,
      quarters: [1],
      span: 1,
      tracksCodes: [],
      profileCodes: [],
      type: "core",
      category: null,
      tags: [],
      externalId: null,
      prereqs: [],
      desc: "d",
      assessment: "exam",
      expectedKnowledge: "calc",
      i18n: { de: { name: "Aerodynamik" } },
    },
  ];
  selectQueue = [courseRows, []];
  const res = makeRes();
  await handler({ query: { tenant: "tudelft" }, headers: {} }, res);
  expect(res.statusCode).toBe(200);
  expect(res.body.courses[0].i18n).toEqual({ de: { name: "Aerodynamik" } });
});

// IDE pilot spec S6: a graduation project's placement floor ships from
// courses.meta; every other row's payload keeps its shape.
it("ships meta.earliestPeriod as earliestPeriod, and omits it for a row whose meta lacks it", async () => {
  const base = {
    name: "x",
    ec: 5,
    quarters: [1],
    span: 1,
    tracksCodes: [],
    profileCodes: [],
    type: "core",
    category: null,
    tags: [],
    externalId: null,
    prereqs: [],
    desc: "d",
    assessment: "exam",
    expectedKnowledge: "calc",
  };
  selectQueue = [
    [
      { ...base, code: "IDEM1001", ec: 30, category: "thesis", meta: { earliestPeriod: 7 } },
      { ...base, code: "AE1", meta: { imported: true } },
      { ...base, code: "AE2", meta: null },
    ],
    [],
  ];
  const res = makeRes();
  await handler({ query: { tenant: "tudelft-ide" }, headers: {} }, res);
  const [grad, ae1, ae2] = res.body.courses;
  expect(grad.earliestPeriod).toBe(7);
  expect(ae1).not.toHaveProperty("earliestPeriod");
  expect(ae2).not.toHaveProperty("earliestPeriod");
  expect(ae1).not.toHaveProperty("meta");
});

import { beforeEach, describe, expect, it, vi } from "vitest";

// ── canReadCatalogue boundary mocks ──────────────────────────────────────────
// The gate must decide membership WITHOUT writing: a GET that creates users or
// memberships rows would be a side effect of reading the catalogue.
let membershipRows = [];
const mockInsert = vi.fn();
const mockDb = {
  select: vi.fn(() => ({ from: () => ({ where: () => ({ limit: async () => membershipRows }) }) })),
  insert: mockInsert,
  update: vi.fn(),
  delete: vi.fn(),
};
vi.mock("../../db/client.js", () => ({
  getDb: () => mockDb,
  schema: {
    courses: new Proxy({}, { get: (_t, k) => `courses.${String(k)}` }),
    memberships: { userId: "m.user_id", tenantId: "m.tenant_id" },
  },
}));

const mockVerify = vi.fn();
const mockResolveUser = vi.fn();
vi.mock("./auth.js", () => ({
  verifyClerkSession: (...a) => mockVerify(...a),
  resolveUserByClerkId: (...a) => mockResolveUser(...a),
}));
const mockCacheDel = vi.fn(async () => {});
vi.mock("./cache.js", () => ({ cacheDel: (...a) => mockCacheDel(...a) }));

import { bustCatalogue, COURSE_COLUMNS, canReadCatalogue, toLegacyShape } from "./courseRows.js";

const ROW = {
  id: 11,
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
  externalId: 991,
  prereqs: [],
  desc: "d",
  assessment: "exam",
  expectedKnowledge: "calc",
  regRequired: false,
  discontinued: false,
  replaces: [],
  meta: {},
  i18n: null,
  updatedAt: new Date(0),
};

// The element api/courses.js served before this module existed, verbatim.
const LEGACY = {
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
  id: 991,
  prereqs: [],
  desc: "d",
  assessment: "exam",
  expectedKnowledge: "calc",
};

beforeEach(() => {
  vi.clearAllMocks();
  membershipRows = [];
});

describe("COURSE_COLUMNS", () => {
  it("is an explicit column list (never a bare select), without the 0042 timestamps", () => {
    expect(Object.keys(COURSE_COLUMNS)).toEqual([
      "id",
      "code",
      "name",
      "ec",
      "quarters",
      "span",
      "type",
      "category",
      "tracksCodes",
      "profileCodes",
      "tags",
      "prereqs",
      "externalId",
      "desc",
      "assessment",
      "expectedKnowledge",
      "regRequired",
      "discontinued",
      "replaces",
      "meta",
      "i18n",
    ]);
  });
});

describe("toLegacyShape", () => {
  it("is byte-identical to the old /api/courses element for a row without optional data", () => {
    expect(JSON.stringify(toLegacyShape(ROW))).toBe(JSON.stringify(LEGACY));
  });

  it("adds regRequired only when true", () => {
    expect(toLegacyShape({ ...ROW, regRequired: true }).regRequired).toBe(true);
    expect(toLegacyShape(ROW)).not.toHaveProperty("regRequired");
  });

  it("keeps the omit-when-default rule for provenance, earliestPeriod and i18n", () => {
    const full = toLegacyShape({
      ...ROW,
      discontinued: true,
      replaces: ["X"],
      meta: { earliestPeriod: 7 },
      i18n: { de: { name: "Aero" } },
    });
    expect(full).toMatchObject({
      discontinued: true,
      replaces: ["X"],
      earliestPeriod: 7,
      i18n: { de: { name: "Aero" } },
    });
    expect(full).not.toHaveProperty("meta");
    expect(full).not.toHaveProperty("updatedAt");
  });

  it("aiPayload keeps exactly the shape the chat/agent pipeline has always read", () => {
    const ai = toLegacyShape(
      {
        ...ROW,
        regRequired: true,
        discontinued: true,
        replaces: ["X"],
        meta: { earliestPeriod: 7 },
        i18n: { de: { name: "Aero" } },
      },
      { aiPayload: true }
    );
    expect(ai).toEqual({ ...LEGACY, earliestPeriod: 7 });
  });
});

describe("canReadCatalogue", () => {
  const CLERK_TENANT = { id: 1, slug: "tum", featureFlags: {} };
  const ID_TENANT = { id: 2, slug: "tudelft-ide", featureFlags: { pseudonymousStudents: true } };
  const req = { headers: { authorization: "Bearer t" } };

  it("401s without a session, before reading any tenant flag", async () => {
    mockVerify.mockResolvedValue(null);
    const tenant = {
      id: 3,
      get featureFlags() {
        throw new Error("flag read before the session check");
      },
    };
    expect(await canReadCatalogue(tenant, { headers: {} }, { surface: "studyguide" })).toEqual({
      ok: false,
      status: 401,
      body: { error: "sign_in_required" },
    });
  });

  it("admits a brand-new signed-in Clerk student without writing a users or memberships row", async () => {
    mockVerify.mockResolvedValue({ clerkId: "user_new" });
    mockResolveUser.mockResolvedValue(null);
    expect(await canReadCatalogue(CLERK_TENANT, req, { surface: "courses" })).toEqual({
      ok: true,
      rateKey: "u:user_new",
    });
    expect(mockInsert).not.toHaveBeenCalled();
    expect(mockDb.update).not.toHaveBeenCalled();
  });

  it("admits an existing Clerk user keyed by their users.id", async () => {
    mockVerify.mockResolvedValue({ clerkId: "user_1" });
    mockResolveUser.mockResolvedValue({ id: "uuid-1", email: "s@tum.de" });
    expect(await canReadCatalogue(CLERK_TENANT, req, { surface: "courses" })).toEqual({
      ok: true,
      rateKey: "u:uuid-1",
    });
  });

  it("refuses an ID account on a Clerk tenant", async () => {
    mockVerify.mockResolvedValue({ clerkId: "user_id" });
    mockResolveUser.mockResolvedValue({ id: "uuid-2", email: "s-7kq4m9xp@anon.vetta.study" });
    const r = await canReadCatalogue(CLERK_TENANT, req, { surface: "courses" });
    expect(r).toEqual({ ok: false, status: 403, body: { error: "not_member" } });
  });

  it("admits a member of an ID-account tenant and refuses a non-member or an unknown user", async () => {
    mockVerify.mockResolvedValue({ clerkId: "user_p" });
    mockResolveUser.mockResolvedValue({ id: "uuid-3", email: "s-abc@anon.vetta.study" });
    membershipRows = [{ userId: "uuid-3" }];
    expect(await canReadCatalogue(ID_TENANT, req, { surface: "courses" })).toEqual({ ok: true, rateKey: "u:uuid-3" });
    membershipRows = [];
    expect((await canReadCatalogue(ID_TENANT, req, { surface: "courses" })).status).toBe(403);
    mockResolveUser.mockResolvedValue(null);
    expect((await canReadCatalogue(ID_TENANT, req, { surface: "courses" })).status).toBe(403);
    expect(mockInsert).not.toHaveBeenCalled();
  });

  it("404s the study-guide surface when the tenant's flag is off, after the session check", async () => {
    mockVerify.mockResolvedValue({ clerkId: "user_1" });
    mockResolveUser.mockResolvedValue({ id: "uuid-1", email: "s@tum.de" });
    expect(await canReadCatalogue(CLERK_TENANT, req, { surface: "studyguide" })).toEqual({
      ok: false,
      status: 404,
      body: { error: "not_found" },
    });
    const on = { ...CLERK_TENANT, featureFlags: { studyguide: true } };
    expect((await canReadCatalogue(on, req, { surface: "studyguide" })).ok).toBe(true);
  });

  describe("public planner tenant (featureFlags.publicPlanner)", () => {
    const DEMO = { ...ID_TENANT, featureFlags: { pseudonymousStudents: true, publicPlanner: true, studyguide: true } };
    const anon = { headers: { "x-forwarded-for": "203.0.113.7, 10.0.0.1" } };

    it("serves the planner catalogue to a signed-out caller, rate-keyed on the IP", async () => {
      mockVerify.mockResolvedValue(null);
      expect(await canReadCatalogue(DEMO, anon, { surface: "courses" })).toEqual({
        ok: true,
        rateKey: "ip:203.0.113.7",
      });
      expect(mockResolveUser).not.toHaveBeenCalled();
    });

    it("admits a signed-in non-member without the ID-account membership check", async () => {
      mockVerify.mockResolvedValue({ clerkId: "user_x" });
      membershipRows = [];
      expect(await canReadCatalogue(DEMO, req, { surface: "courses" })).toEqual({ ok: true, rateKey: "c:user_x" });
    });

    it("keeps the study guide behind sign-in", async () => {
      mockVerify.mockResolvedValue(null);
      expect((await canReadCatalogue(DEMO, anon, { surface: "studyguide" })).status).toBe(401);
    });

    it("still 401s a signed-out caller when the flag is off or not exactly true", async () => {
      mockVerify.mockResolvedValue(null);
      expect((await canReadCatalogue(ID_TENANT, anon, { surface: "courses" })).status).toBe(401);
      const truthy = { ...ID_TENANT, featureFlags: { publicPlanner: "true" } };
      expect((await canReadCatalogue(truthy, anon, { surface: "courses" })).status).toBe(401);
    });
  });
});

describe("bustCatalogue", () => {
  it("drops both Redis keys for the tenant", async () => {
    await bustCatalogue(9);
    expect(mockCacheDel.mock.calls.map((c) => c[0]).sort()).toEqual(["courses:tenant:9", "studyguide:index:9"]);
  });
});

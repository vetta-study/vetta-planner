import { beforeEach, expect, it, vi } from "vitest";

// ── Boundary mocks for api/tenants.js ────────────────────────────────────────
// Tenant config + tracks + profiles read. Focus: slug resolution, 4xx paths,
// and that tracks/profiles get grouped into the response shape the planner
// expects.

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
    tracks: { tenantId: "tracks.tenantId" },
    profiles: { trackId: "profiles.trackId" },
  },
}));

vi.mock("drizzle-orm", () => ({
  eq: (a, b) => ({ eq: [a, b] }),
  inArray: (a, b) => ({ inArray: [a, b] }),
}));

const mockHandleCors = vi.fn(() => false);
vi.mock("./_lib/auth.js", () => ({ handleCorsAndMethod: (...a) => mockHandleCors(...a) }));

const mockGetTenant = vi.fn();
const mockTenantSlugFrom = vi.fn();
vi.mock("./_lib/tenant.js", () => ({
  getTenant: (...a) => mockGetTenant(...a),
  tenantSlugFrom: (...a) => mockTenantSlugFrom(...a),
}));

vi.mock("./_lib/withErrorHandler.js", () => ({ withErrorHandler: (h) => h }));

import handler from "./tenants.js";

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

const tenant = {
  id: 7,
  slug: "tudelft",
  name: "TU Delft",
  branding: { color: "#00a" },
  rulesConfig: { minTotalEC: 60 },
  featureFlags: { ai: true },
  displayConfig: { theme: "light" },
};

beforeEach(() => {
  vi.clearAllMocks();
  selectQueue = [];
  whereArgs = [];
  mockHandleCors.mockReturnValue(false);
  mockTenantSlugFrom.mockReturnValue("tudelft");
  mockGetTenant.mockResolvedValue(tenant);
});

it("400s when no slug is present", async () => {
  mockTenantSlugFrom.mockReturnValueOnce(null);
  const res = makeRes();
  await handler({ query: {} }, res);
  expect(res.statusCode).toBe(400);
  expect(res.body).toEqual({ error: "Missing ?slug=" });
});

it("404s an unknown tenant", async () => {
  mockGetTenant.mockResolvedValueOnce(null);
  const res = makeRes();
  await handler({ query: { slug: "nope" } }, res);
  expect(res.statusCode).toBe(404);
  expect(res.body).toEqual({ error: "Unknown tenant" });
});

it("groups profiles under their track and returns the full config", async () => {
  const trackRows = [
    { id: 1, code: "ASM", name: "Aerospace Structures" },
    { id: 2, code: "AD", name: "Aerodynamics" },
  ];
  const profRows = [
    { trackId: 1, code: "MM", name: "Materials" },
    { trackId: 1, code: "SS", name: "Stability" },
    { trackId: 2, code: "CFD", name: "Computational" },
  ];
  selectQueue = [trackRows, profRows];
  const res = makeRes();
  await handler({ query: { slug: "tudelft" } }, res);

  expect(res.statusCode).toBe(200);
  expect(res.body).toEqual({
    slug: "tudelft",
    name: "TU Delft",
    branding: { color: "#00a" },
    tracks: {
      ASM: { name: "Aerospace Structures", abbr: "ASM", profiles: { MM: "Materials", SS: "Stability" } },
      AD: { name: "Aerodynamics", abbr: "AD", profiles: { CFD: "Computational" } },
    },
    rulesConfig: { minTotalEC: 60 },
    featureFlags: { ai: true },
    displayConfig: { theme: "light" },
  });
  expect(res.headers["Cache-Control"]).toMatch(/max-age=300/);
  // tracks query is scoped to the tenant id
  expect(whereArgs[0]).toEqual({ eq: ["tracks.tenantId", 7] });
});

it("skips the profiles query entirely when a tenant has no tracks", async () => {
  selectQueue = [[]]; // no tracks → second select never runs
  const res = makeRes();
  await handler({ query: { slug: "tudelft" } }, res);
  expect(res.statusCode).toBe(200);
  expect(res.body.tracks).toEqual({});
  expect(mockDb.select).toHaveBeenCalledTimes(1);
});

it("omits i18n and profilesI18n entirely when no row has translations (tudelft byte-identical)", async () => {
  const trackRows = [{ id: 1, code: "ASM", name: "Aerospace Structures", i18n: null }];
  const profRows = [{ trackId: 1, code: "MM", name: "Materials", i18n: null }];
  selectQueue = [trackRows, profRows];
  const res = makeRes();
  await handler({ query: { slug: "tudelft" } }, res);

  expect(res.statusCode).toBe(200);
  expect(res.body.tracks).toEqual({
    ASM: { name: "Aerospace Structures", abbr: "ASM", profiles: { MM: "Materials" } },
  });
  expect(res.body.tracks.ASM).not.toHaveProperty("i18n");
  expect(res.body.tracks.ASM).not.toHaveProperty("profilesI18n");
});

it("adds track i18n and a profilesI18n sibling map when translations exist (TUM bilingual)", async () => {
  const trackRows = [{ id: 1, code: "GESAMT", name: "Overall System", i18n: { de: { name: "Gesamtsystem" } } }];
  const profRows = [
    { trackId: 1, code: "MM", name: "Materials", i18n: { de: { name: "Werkstoffe" } } },
    { trackId: 1, code: "SS", name: "Stability", i18n: null },
  ];
  selectQueue = [trackRows, profRows];
  const res = makeRes();
  await handler({ query: { slug: "tudelft" } }, res);

  expect(res.statusCode).toBe(200);
  expect(res.body.tracks).toEqual({
    GESAMT: {
      name: "Overall System",
      abbr: "GESAMT",
      profiles: { MM: "Materials", SS: "Stability" },
      i18n: { de: { name: "Gesamtsystem" } },
      profilesI18n: { MM: { de: { name: "Werkstoffe" } } },
    },
  });
});

// ── Response-field allowlist (docs/mcp-server-plan.md §12) ──────────────────
// api/_lib/tenant.js's getTenant does `db.select()` with no field list — a
// SELECT *, whose result is also written to Redis for 300s. So the FULL tenant
// row reaches this handler, coordinator token hashes and all, and only the
// explicit object literal at the end of tenants.js keeps them off the wire.
//
// §12 calls that out as the thing a future `res.json(tenant)` refactor would
// break, and asks for it to be made structurally impossible rather than
// remembered. This is the mechanical half of that: the response is asserted
// field-by-field, so ANY new tenants column is off the wire by default and a
// spread has to fail a test before it can ship.

const fullTenantRow = {
  ...tenant,
  // Internal gate — migration 0024. Publishing it would tell any caller which
  // universities are agent-exposed, which is the commercial-confidentiality
  // problem the column exists to prevent (§3.1).
  mcpPublic: false,
  // Bearer-credential material and cached cohort aggregates.
  coordinatorEnabled: true,
  coordinatorTokenHash: "a".repeat(64),
  coordinatorTokenPrevHash: "b".repeat(64),
  coordinatorTokenExpiresAt: new Date("2027-01-01"),
  coordinatorCacheJson: { cohort: "secret aggregates" },
  digestCacheText: "internal narrative brief",
  semesterStartAt: new Date("2026-09-01"),
  createdAt: new Date("2026-01-01"),
  id: 7,
};

it("returns only the allowlisted fields, never the whole tenant row", async () => {
  mockGetTenant.mockResolvedValueOnce(fullTenantRow);
  selectQueue = [[], []];
  const res = makeRes();

  await handler({ query: { slug: "tudelft" } }, res);

  expect(res.statusCode).toBe(200);
  expect(Object.keys(res.body).sort()).toEqual(
    ["branding", "displayConfig", "featureFlags", "name", "rulesConfig", "slug", "tracks"].sort()
  );
});

it("never leaks mcpPublic, coordinator credentials, caches or internal ids", async () => {
  mockGetTenant.mockResolvedValueOnce(fullTenantRow);
  selectQueue = [[], []];
  const res = makeRes();

  await handler({ query: { slug: "tudelft" } }, res);

  const wire = JSON.stringify(res.body);
  for (const forbidden of [
    "mcpPublic",
    "mcp_public",
    "coordinatorTokenHash",
    "coordinatorTokenPrevHash",
    "coordinatorCacheJson",
    "coordinatorEnabled",
    "digestCacheText",
    "semesterStartAt",
  ]) {
    expect(wire, `${forbidden} must not reach the client`).not.toContain(forbidden);
  }
  // Values, not just key names — a rename would otherwise slip through.
  expect(wire).not.toContain("a".repeat(64));
  expect(wire).not.toContain("secret aggregates");
  expect(wire).not.toContain("internal narrative brief");
});

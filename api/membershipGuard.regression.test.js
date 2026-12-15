// Per-call-site regression tests for the ID-account membership guard
// (docs/plans/2026-09-23-pseudonymous-pilot-accounts.md S4, S9), part 1:
// the three student-route preludes (plans, intake, submissions) and
// analytics' denialFor.
//
// Unlike each route's own test file, these run the REAL ensureMembership and
// the REAL resolveStudentContext against a fake db, with only getOrCreateUser
// and the tenant lookup controlled. The TUM case is the zero-change proof: an
// unflagged tenant and a normal user still get the membership insert and a 200
// (analytics: 202). The mismatch case gives the documented status and never
// reaches reportIncident / captureServerError.
//
// The AI call sites (resolveTenantId) are in aiTenant.membershipGuard.test.js.

import { getTableName } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ db: null }));

vi.mock("../db/client.js", async (importOriginal) => ({
  ...(await importOriginal()),
  getDb: () => h.db,
}));
vi.mock("../db/redis.js", () => ({ getRedis: () => null, getRateLimiter: () => null }));

const mockGetOrCreateUser = vi.fn();
vi.mock("./_lib/auth.js", async (importOriginal) => ({
  ...(await importOriginal()),
  getOrCreateUser: (...a) => mockGetOrCreateUser(...a),
}));

const mockResolveTenant = vi.fn();
const mockGetTenant = vi.fn();
vi.mock("./_lib/tenant.js", () => ({
  resolveTenant: (...a) => mockResolveTenant(...a),
  getTenant: (...a) => mockGetTenant(...a),
}));

vi.mock("./_lib/ipRateLimit.js", () => ({
  enforceIpRateLimit: vi.fn(async () => false),
  ipRateLimitOk: vi.fn(async () => true),
}));
const mockReportIncident = vi.fn(async () => {});
vi.mock("./_lib/withErrorHandler.js", () => ({
  withErrorHandler: (fn) => fn,
  reportIncident: (...a) => mockReportIncident(...a),
}));
const mockCaptureServerError = vi.fn();
vi.mock("./_lib/sentry.js", () => ({ captureServerError: (...a) => mockCaptureServerError(...a) }));

const { default: plansHandler } = await import("./plans.js");
const { default: intakeHandler } = await import("./intake.js");
const { default: submissionsHandler } = await import("./submissions/[action].js");
const { default: analyticsHandler, resetAnalyticsRateLimits, resetFirstSessionCache } = await import("./analytics.js");

// A drizzle-shaped fake: every query builder is a thenable that resolves to
// the rows `rowsFor(table)` returns, and every insert is logged by table name.
function makeFakeDb(rowsFor) {
  const log = { inserts: [], selects: [] };
  function builder(onResolve) {
    const q = {};
    for (const m of ["where", "orderBy", "limit", "innerJoin", "leftJoin", "groupBy", "set", "returning"]) {
      q[m] = () => q;
    }
    q.onConflictDoNothing = () => q;
    q.onConflictDoUpdate = () => q;
    // biome-ignore lint/suspicious/noThenProperty: a thenable query builder, like drizzle's own.
    q.then = (res, rej) => Promise.resolve().then(onResolve).then(res, rej);
    return q;
  }
  const db = {
    log,
    select: () => {
      let table;
      const q = builder(() => rowsFor(table));
      q.from = (t) => {
        table = getTableName(t);
        log.selects.push(table);
        return q;
      };
      return q;
    },
    insert: (t) => {
      const entry = { table: getTableName(t), values: undefined };
      log.inserts.push(entry);
      const q = builder(() => []);
      q.values = (v) => {
        entry.values = v;
        return q;
      };
      return q;
    },
    update: () => builder(() => []),
    delete: () => builder(() => []),
    batch: (qs) => Promise.all(qs),
    execute: async () => ({ rows: [] }),
  };
  return db;
}

const TUM = { id: 1, slug: "tum", featureFlags: { bilingualDe: true }, rulesConfig: {} };
const PILOT = { id: 9, slug: "tudelft-ide", featureFlags: { pseudonymousStudents: true }, rulesConfig: {} };
const alice = { id: "u-alice", email: "alice@tum.de" };
const idAccount = { id: "u-id", email: "s-7kq4m9xp@anon.vetta.study" };

// No membership row anywhere unless a test says otherwise.
let memberships;
beforeEach(() => {
  vi.clearAllMocks();
  memberships = [];
  h.db = makeFakeDb((table) => (table === "memberships" ? memberships : []));
  resetAnalyticsRateLimits();
  resetFirstSessionCache();
});

function makeRes() {
  const res = {
    statusCode: null,
    body: undefined,
    headersSent: false,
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
    end() {
      return res;
    },
  };
  return res;
}

const get = (url, query) => ({ method: "GET", url, headers: {}, query, body: undefined });
const membershipInserts = () => h.db.log.inserts.filter((i) => i.table === "memberships").map((i) => i.values);

function asTum(user = alice) {
  mockGetOrCreateUser.mockResolvedValue(user);
  mockResolveTenant.mockResolvedValue(TUM);
  mockGetTenant.mockResolvedValue(TUM);
}
function asPilotWithoutMembership(user = alice) {
  mockGetOrCreateUser.mockResolvedValue(user);
  mockResolveTenant.mockResolvedValue(PILOT);
  mockGetTenant.mockResolvedValue(PILOT);
}

function expectNoIncident() {
  expect(mockReportIncident).not.toHaveBeenCalled();
  expect(mockCaptureServerError).not.toHaveBeenCalled();
}

describe("api/plans.js — prelude via resolveStudentContext", () => {
  it("TUM user: membership granted as before, 200 with the plan list", async () => {
    asTum();
    const res = makeRes();
    await plansHandler(get("/api/plans?tenant=tum", { tenant: "tum" }), res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ plans: [] });
    expect(membershipInserts()).toEqual([{ userId: "u-alice", tenantId: 1 }]);
  });

  it("normal account on a flagged tenant with no membership: 403 join_required, nothing written", async () => {
    asPilotWithoutMembership();
    const res = makeRes();
    await plansHandler(get("/api/plans?tenant=tudelft-ide", { tenant: "tudelft-ide" }), res);
    expect(res.statusCode).toBe(403);
    expect(res.body).toEqual({ error: "pseudonymous_tenant", reason: "join_required" });
    expect(membershipInserts()).toEqual([]);
    expect(h.db.log.selects).not.toContain("plans");
    expectNoIncident();
  });
});

describe("api/intake.js — prelude via resolveStudentContext", () => {
  it("TUM user: membership granted as before, 200 with the intake", async () => {
    asTum();
    const res = makeRes();
    await intakeHandler(get("/api/intake?tenant=tum", { tenant: "tum" }), res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual(expect.objectContaining({ intake: "autumn", intakeSetAt: null }));
    expect(membershipInserts()).toEqual([{ userId: "u-alice", tenantId: 1 }]);
  });

  it("ID account on TUM: 403 wrong_tenant, nothing written", async () => {
    asTum(idAccount);
    const res = makeRes();
    await intakeHandler(get("/api/intake?tenant=tum", { tenant: "tum" }), res);
    expect(res.statusCode).toBe(403);
    expect(res.body).toEqual({ error: "pseudonymous_tenant", reason: "wrong_tenant" });
    expect(membershipInserts()).toEqual([]);
    expectNoIncident();
  });
});

describe("api/submissions/[action].js — buildCtx via resolveStudentContext", () => {
  it("TUM user: membership granted as before, 200 from status", async () => {
    asTum();
    const res = makeRes();
    await submissionsHandler(get("/api/submissions/status?tenant=tum", { action: "status", tenant: "tum" }), res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ pending: null });
    expect(membershipInserts()).toEqual([{ userId: "u-alice", tenantId: 1 }]);
  });

  it("normal account on a flagged tenant: 403 join_required, no incident", async () => {
    asPilotWithoutMembership();
    const res = makeRes();
    await submissionsHandler(
      get("/api/submissions/status?tenant=tudelft-ide", { action: "status", tenant: "tudelft-ide" }),
      res
    );
    expect(res.statusCode).toBe(403);
    expect(res.body).toEqual({ error: "pseudonymous_tenant", reason: "join_required" });
    expect(membershipInserts()).toEqual([]);
    expectNoIncident();
  });
});

describe("api/analytics.js — denialFor bootstrap", () => {
  let ip = 0;
  const post = (body) => {
    ip++;
    return { method: "POST", url: "/api/analytics", headers: { "x-forwarded-for": `10.9.0.${ip}` }, body };
  };
  const eventInserts = () => h.db.log.inserts.filter((i) => i.table === "events");

  it("TUM non-member: student membership bootstrapped as before, 202 and the event is stored", async () => {
    asTum();
    const res = makeRes();
    await analyticsHandler(post({ tenant: "tum", type: "ai_accepted", payload: {} }), res);
    expect(res.statusCode).toBe(202);
    expect(membershipInserts()).toEqual([{ userId: "u-alice", tenantId: 1 }]);
    expect(eventInserts()).toHaveLength(1);
  });

  it("ID account on TUM: event dropped as DENIED (403), no membership, no incident", async () => {
    asTum(idAccount);
    const res = makeRes();
    await analyticsHandler(post({ tenant: "tum", type: "ai_accepted", payload: {} }), res);
    expect(res.statusCode).toBe(403);
    expect(membershipInserts()).toEqual([]);
    expect(eventInserts()).toHaveLength(0);
    expectNoIncident();
  });

  it("normal account on a flagged tenant: event dropped as DENIED (403), no membership, no incident", async () => {
    asPilotWithoutMembership();
    const res = makeRes();
    await analyticsHandler(post({ tenant: "tudelft-ide", type: "ai_accepted", payload: {} }), res);
    expect(res.statusCode).toBe(403);
    expect(membershipInserts()).toEqual([]);
    expect(eventInserts()).toHaveLength(0);
    expectNoIncident();
  });
});

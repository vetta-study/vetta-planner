// Per-call-site regression tests for the ID-account membership guard
// (docs/plans/2026-09-23-pseudonymous-pilot-accounts.md S4, S9), part 2:
// resolveTenantId (api/_lib/aiRequestGuard.js) as each AI route reaches it.
//
// REAL resolveTenantId + REAL ensureMembership against a fake db. The TUM case
// is the zero-change proof (membership granted, request proceeds); the
// mismatch case must map to the route's existing "unknown tenant" answer —
// chat 404, agent Mode A 404, professions 400 — without an incident and
// without falling back to the caller's oldest membership (which would hand a
// request that named /tum the pilot tenant's id).
//
// Part 1 (plans, intake, submissions, analytics) is membershipGuard.regression.test.js.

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
  handleCorsAndMethod: () => false,
}));

// Only the per-user rate limiter is stubbed; resolveTenantId and
// guardTenantBudget stay real.
vi.mock("./_lib/aiRequestGuard.js", async (importOriginal) => ({
  ...(await importOriginal()),
  checkAiRateLimit: vi.fn(async () => ({ ok: true })),
}));

const mockGetTenant = vi.fn();
vi.mock("./_lib/tenant.js", () => ({
  getTenant: (...a) => mockGetTenant(...a),
  resolveTenant: vi.fn(async () => null),
}));

const mockReportIncident = vi.fn(async () => {});
vi.mock("./_lib/withErrorHandler.js", () => ({
  withErrorHandler: (fn) => fn,
  reportIncident: (...a) => mockReportIncident(...a),
}));
vi.mock("./_lib/logServerEvent.js", () => ({ logServerEvent: vi.fn() }));
vi.mock("./_lib/rulesConfig.js", () => ({ getServerRulesConfig: vi.fn(async () => ({})) }));
vi.mock("./_lib/enrichPlanCourses.js", () => ({ enrichPlanCourses: vi.fn(async () => []) }));
vi.mock("./_lib/professionAgent.js", () => ({ runProfessionAgent: vi.fn(), validateAndTagProfile: vi.fn() }));
vi.mock("./_lib/professionTools.js", () => ({ pickProfessionTools: () => ({ toolImpls: {} }) }));

const { resolveChatTenantAndBudget } = await import("./_lib/chatHandler.js");
const { hydrateLivePlanForAgent } = await import("./_lib/hydratePlan.js");
const { default: professionsHandler } = await import("./professions-lookup.js");

const TUM = { id: 1, slug: "tum", featureFlags: { bilingualDe: true }, rulesConfig: {} };
const PILOT = { id: 9, slug: "tudelft-ide", featureFlags: { pseudonymousStudents: true }, rulesConfig: {} };
const alice = { id: "u-alice", email: "alice@tum.de" };
const idAccount = { id: "u-id", email: "s-7kq4m9xp@anon.vetta.study" };
const PROFESSION_ROW = { code: "ENGINEER", name: "Engineer", tenantId: 1 };

// See membershipGuard.regression.test.js for the shape; `rowsFor(table)`
// decides what each select resolves to.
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
  return {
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
    execute: async () => ({ rows: [] }),
  };
}

// The pilot student's only membership is on the pilot tenant; it must never
// be what a request naming /tum resolves to.
let memberships;
beforeEach(() => {
  vi.clearAllMocks();
  memberships = [];
  h.db = makeFakeDb((table) => {
    if (table === "memberships") return memberships;
    if (table === "tenants") return [TUM];
    if (table === "professions") return [PROFESSION_ROW];
    return [];
  });
  mockGetTenant.mockImplementation(async (slug) => ({ tum: TUM, "tudelft-ide": PILOT })[slug] || null);
});

const membershipInserts = () => h.db.log.inserts.filter((i) => i.table === "memberships").map((i) => i.values);
const aiReq = (tenant) => ({ method: "POST", headers: {}, query: {}, body: { tenant, name: "Engineer" } });

function makeRes() {
  const res = {
    statusCode: null,
    body: undefined,
    status(c) {
      res.statusCode = c;
      return res;
    },
    json(b) {
      res.body = b;
      return res;
    },
  };
  return res;
}

describe("/api/chat — resolveChatTenantAndBudget", () => {
  it("TUM user: membership granted as before, the call proceeds with TUM's id", async () => {
    const result = await resolveChatTenantAndBudget({ req: aiReq("tum"), user: alice });
    expect(result).toEqual({ ok: true, tenantId: 1 });
    expect(membershipInserts()).toEqual([{ userId: "u-alice", tenantId: 1 }]);
  });

  it("ID account naming /tum: 404 Unknown tenant, no fallback to its pilot membership", async () => {
    memberships = [{ tenantId: 9 }];
    const result = await resolveChatTenantAndBudget({ req: aiReq("tum"), user: idAccount });
    expect(result).toEqual({ ok: false, status: 404, error: "Unknown tenant" });
    expect(membershipInserts()).toEqual([]);
    expect(h.db.log.selects).not.toContain("memberships");
    expect(mockReportIncident).not.toHaveBeenCalled();
  });
});

describe("/api/agent Mode A — hydrateLivePlanForAgent", () => {
  it("TUM user: membership granted as before, the live plan hydrates", async () => {
    const result = await hydrateLivePlanForAgent({ req: aiReq("tum"), user: alice, plan: [] });
    expect(result.ok).toBe(true);
    expect(membershipInserts()).toEqual([{ userId: "u-alice", tenantId: 1 }]);
  });

  it("normal account naming a flagged tenant: 404 Unknown tenant, not a 500", async () => {
    const result = await hydrateLivePlanForAgent({ req: aiReq("tudelft-ide"), user: alice, plan: [] });
    expect(result).toEqual({ ok: false, status: 404, error: "Unknown tenant" });
    expect(membershipInserts()).toEqual([]);
    expect(mockReportIncident).not.toHaveBeenCalled();
  });
});

describe("/api/professions-lookup POST", () => {
  it("TUM user: membership granted as before, 200 from the profession cache", async () => {
    mockGetOrCreateUser.mockResolvedValue(alice);
    const res = makeRes();
    await professionsHandler(aiReq("tum"), res);
    expect(res.statusCode).toBe(200);
    expect(membershipInserts()).toEqual([{ userId: "u-alice", tenantId: 1 }]);
  });

  it("ID account naming /tum: 400 Unknown or missing tenant, no incident", async () => {
    mockGetOrCreateUser.mockResolvedValue(idAccount);
    memberships = [{ tenantId: 9 }];
    const res = makeRes();
    await professionsHandler(aiReq("tum"), res);
    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ error: "Unknown or missing tenant" });
    expect(membershipInserts()).toEqual([]);
    expect(mockReportIncident).not.toHaveBeenCalled();
  });
});

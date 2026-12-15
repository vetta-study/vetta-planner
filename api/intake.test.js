import { beforeEach, describe, expect, it, vi } from "vitest";

// ── Boundary mocks for api/intake.js ─────────────────────────────────────────
// Same shape as api/plans.test.js: the Drizzle query builder is a thenable
// chain, so these tests verify the handler's routing, auth gating, status codes
// and — most importantly — that EVERY membership read and write is scoped by
// BOTH userId AND tenantId.

let selectQueue = [];
let whereArgs = [];
let setArgs = [];
let updateClaims = [{ userId: "user-1" }];

function chain(value) {
  const obj = {
    from: () => obj,
    where: (a) => {
      whereArgs.push(a);
      return obj;
    },
    limit: () => obj,
    returning: () => Promise.resolve(updateClaims),
    set: (a) => {
      setArgs.push(a);
      return obj;
    },
    // biome-ignore lint/suspicious/noThenProperty: intentional thenable mock so `await db.select(...).from(...).where(...)` resolves without a terminal call.
    then: (resolve, reject) => Promise.resolve(value).then(resolve, reject),
    catch: (reject) => Promise.resolve(value).catch(reject),
  };
  return obj;
}

const mockDb = {
  select: vi.fn(() => chain(selectQueue.shift())),
  update: vi.fn(() => chain([])),
};

vi.mock("../db/client.js", () => ({
  getDb: () => mockDb,
  schema: {
    memberships: {
      userId: "memberships.userId",
      tenantId: "memberships.tenantId",
      intake: "memberships.intake",
      intakeSetAt: "memberships.intakeSetAt",
    },
  },
}));

vi.mock("drizzle-orm", () => ({
  and: (...args) => ({ and: args }),
  or: (...args) => ({ or: args }),
  eq: (a, b) => ({ eq: [a, b] }),
  lt: (a, b) => ({ lt: [a, b] }),
  isNull: (a) => ({ isNull: a }),
}));

const mockGetOrCreateUser = vi.fn();
const mockHandleCors = vi.fn(() => false);
const mockEnsureMembership = vi.fn();
vi.mock("./_lib/auth.js", () => ({
  ensureMembership: (...a) => mockEnsureMembership(...a),
  getOrCreateUser: (...a) => mockGetOrCreateUser(...a),
  handleCorsAndMethod: (...a) => mockHandleCors(...a),
}));

const mockResolveTenant = vi.fn();
vi.mock("./_lib/tenant.js", () => ({ resolveTenant: (...a) => mockResolveTenant(...a) }));

vi.mock("./_lib/ipRateLimit.js", () => ({ enforceIpRateLimit: vi.fn(async () => false) }));

// The remap's own behaviour (which variants, batching, stranded entries) is
// covered against a real plan in api/_lib/admin/reports.test.js. What matters
// at THIS boundary is that the handler calls it for the right student with the
// right offset, and that a failure inside it cannot cost the student their
// answer.
const mockRemap = vi.fn(async () => ({ moved: 0, stranded: [] }));
vi.mock("./_lib/intakeRemap.js", () => ({ remapPlansForOffset: (...a) => mockRemap(...a) }));
vi.mock("./_lib/withErrorHandler.js", () => ({ withErrorHandler: (h) => h }));

import handler from "./intake.js";

const user = { id: "user-1" };
const tenant = { id: 7, slug: "tudelft", rulesConfig: {}, featureFlags: { intakeChoice: true } };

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
    setHeader() {},
    end() {
      return res;
    },
  };
  return res;
}

// Collect every {col,val} eq pair reachable from a where() argument.
function eqsIn(whereArg) {
  const out = [];
  function walk(x) {
    if (!x || typeof x !== "object") return;
    if (x.eq) out.push(x.eq);
    if (x.and) x.and.forEach(walk);
  }
  walk(whereArg);
  return out;
}
const cols = (whereArg) => eqsIn(whereArg).map(([c]) => c);

beforeEach(() => {
  vi.clearAllMocks();
  selectQueue = [];
  updateClaims = [{ userId: "user-1" }];
  mockRemap.mockResolvedValue({ moved: 0, stranded: [] });
  whereArgs = [];
  setArgs = [];
  mockHandleCors.mockReturnValue(false);
  mockGetOrCreateUser.mockResolvedValue(user);
  mockResolveTenant.mockResolvedValue(tenant);
});

describe("GET /api/intake", () => {
  it("401s without a signed-in user", async () => {
    mockGetOrCreateUser.mockResolvedValue(null);
    const res = makeRes();
    await handler({ method: "GET", query: {} }, res);
    expect(res.statusCode).toBe(401);
  });

  it("400s on an unknown tenant", async () => {
    mockResolveTenant.mockResolvedValue(null);
    const res = makeRes();
    await handler({ method: "GET", query: {} }, res);
    expect(res.statusCode).toBe(400);
  });

  it("returns the membership's intake for the current tenant", async () => {
    const setAt = new Date("2026-09-08T00:00:00.000Z");
    selectQueue.push([{ intake: "spring", intakeSetAt: setAt }]);
    mockResolveTenant.mockResolvedValue({
      ...tenant,
      rulesConfig: { intake: { springOffset: 2 } },
      featureFlags: { intakeChoice: true },
    });
    const res = makeRes();
    await handler({ method: "GET", query: {} }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ intake: "spring", intakeSetAt: setAt, springOffset: 2, enabled: true });
  });

  it("defaults an unanswered membership to autumn with a null intakeSetAt", async () => {
    selectQueue.push([{ intake: "autumn", intakeSetAt: null }]);
    const res = makeRes();
    await handler({ method: "GET", query: {} }, res);
    expect(res.body).toMatchObject({ intake: "autumn", intakeSetAt: null });
  });

  it("returns enabled:false and springOffset:0 when the tenant flag is off", async () => {
    mockResolveTenant.mockResolvedValue({ id: 7, slug: "tudelft", rulesConfig: {}, featureFlags: {} });
    selectQueue.push([{ intake: "autumn", intakeSetAt: null }]);
    const res = makeRes();
    await handler({ method: "GET", query: {} }, res);
    expect(res.body).toMatchObject({ enabled: false, springOffset: 0 });
  });

  it("reads the membership scoped by BOTH userId and tenantId", async () => {
    selectQueue.push([{ intake: "autumn", intakeSetAt: null }]);
    await handler({ method: "GET", query: {} }, makeRes());
    expect(cols(whereArgs[0])).toEqual(expect.arrayContaining(["memberships.userId", "memberships.tenantId"]));
  });
});

describe("POST /api/intake", () => {
  it("rejects a value other than autumn or spring with 400", async () => {
    for (const intake of ["winter", "", null, undefined, "AUTUMN"]) {
      const res = makeRes();
      await handler({ method: "POST", query: {}, body: { intake } }, res);
      expect(res.statusCode).toBe(400);
    }
    expect(mockDb.update).not.toHaveBeenCalled();
  });

  it("writes the intake and stamps intake_set_at", async () => {
    selectQueue.push([{ intake: "autumn", intakeSetAt: null }]);
    const res = makeRes();
    await handler({ method: "POST", query: {}, body: { intake: "spring" } }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.intake).toBe("spring");
    expect(typeof res.body.intakeSetAt).toBe("string");
    expect(setArgs[0].intake).toBe("spring");
    expect(setArgs[0].intakeSetAt).toBeInstanceOf(Date);
  });

  // Was a 409 until 2026-09-08. Locking the first click turned a mis-click
  // into a coordinator ticket, on tenants whose coordinators are not watching
  // a queue — so the student who most needed to fix their plan was the one who
  // could not.
  it("lets a student who has already answered switch to the other intake", async () => {
    selectQueue.push([{ intake: "autumn", intakeSetAt: new Date("2026-09-01T00:00:00.000Z") }]);
    const res = makeRes();
    await handler({ method: "POST", query: {}, body: { intake: "spring" } }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.intake).toBe("spring");
    expect(setArgs[0].intake).toBe("spring");
  });

  // Re-stamped on every write, so it keeps meaning "has been asked" (which is
  // what suppresses the blocking first-run picker) and additionally records
  // when they last changed it. Clearing it would reopen the blocking modal.
  it("re-stamps intake_set_at on a change, never clears it", async () => {
    selectQueue.push([{ intake: "spring", intakeSetAt: new Date("2026-09-01T00:00:00.000Z") }]);
    const res = makeRes();
    await handler({ method: "POST", query: {}, body: { intake: "autumn" } }, res);
    expect(setArgs[0].intakeSetAt).toBeInstanceOf(Date);
    expect(setArgs[0].intakeSetAt.getTime()).toBeGreaterThan(Date.parse("2026-09-01T00:00:00.000Z"));
    expect(res.body.intakeSetAt).toBe(setArgs[0].intakeSetAt.toISOString());
  });

  // Idempotent, not an error: the change dialog keeps the current answer
  // clickable, and the remap is a no-op at the offset the plan already sits at.
  it("accepts re-submitting the value the student already has", async () => {
    selectQueue.push([{ intake: "spring", intakeSetAt: new Date() }]);
    const res = makeRes();
    await handler({ method: "POST", query: {}, body: { intake: "spring" } }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.intake).toBe("spring");
  });

  // ensureMembership guarantees a row; no row means it was deleted between the
  // two calls, and inventing one here would write an unscoped orphan.
  it("409s and writes nothing when the membership row is gone", async () => {
    selectQueue.push([]);
    const res = makeRes();
    await handler({ method: "POST", query: {}, body: { intake: "spring" } }, res);
    expect(res.statusCode).toBe(409);
    expect(mockDb.update).not.toHaveBeenCalled();
    expect(mockRemap).not.toHaveBeenCalled();
  });

  it("only ever writes the membership for the resolved tenant and signed-in user", async () => {
    // A membership write scoped by user alone would let a student change their
    // intake on a tenant they are not a member of.
    selectQueue.push([{ intake: "autumn", intakeSetAt: null }]);
    await handler({ method: "POST", query: {}, body: { intake: "spring" } }, makeRes());
    for (const arg of whereArgs) {
      expect(cols(arg)).toEqual(expect.arrayContaining(["memberships.userId", "memberships.tenantId"]));
    }
  });

  // `role` and `track_code` live on the same membership row. An exact key list,
  // not a `not.toHaveProperty` pair, so that a field added to the row later
  // fails this test instead of silently riding along in the response.
  // `moved`/`stranded` are the student's own plan data and are deliberate: the
  // client needs `moved` to tell them their plan was rearranged.
  it("never returns any other membership field", async () => {
    selectQueue.push([{ intake: "autumn", intakeSetAt: null, role: "admin", trackCode: "ASM" }]);
    const res = makeRes();
    await handler({ method: "POST", query: {}, body: { intake: "autumn" } }, res);
    expect(Object.keys(res.body).sort()).toEqual(["intake", "intakeSetAt", "moved", "stranded"]);
    expect(res.body).not.toHaveProperty("role");
    expect(res.body).not.toHaveProperty("trackCode");
  });
});

// Migration 0027 backfilled every membership to 'autumn' with a NULL
// intake_set_at, so this picker shows to students who ALREADY HAVE PLANS.
// Recording "spring" without moving their courses would leave every column
// meaning a different term than the course sitting in it — a plan that still
// renders and is quietly wrong.
describe("POST /api/intake — re-placing existing plans", () => {
  const springTenant = {
    id: 7,
    slug: "tudelft",
    rulesConfig: { intake: { springOffset: 2 } },
    featureFlags: { intakeChoice: true },
  };

  it("remaps the caller's OWN plans at the tenant's spring offset", async () => {
    mockResolveTenant.mockResolvedValue(springTenant);
    selectQueue.push([{ intake: "autumn", intakeSetAt: null }]);
    mockRemap.mockResolvedValue({ moved: 3, stranded: [] });
    const res = makeRes();
    await handler({ method: "POST", query: {}, body: { intake: "spring" } }, res);
    expect(mockRemap).toHaveBeenCalledTimes(1);
    const [, , passedTenant, passedUserId, passedOffset] = mockRemap.mock.calls[0];
    expect(passedTenant).toBe(springTenant);
    expect(passedUserId).toBe(user.id);
    expect(passedOffset).toBe(2);
    expect(res.body).toEqual(expect.objectContaining({ intake: "spring", moved: 3 }));
  });

  // Autumn is offset 0, which is where the plan already is.
  it("remaps at offset 0 when the student answers autumn", async () => {
    mockResolveTenant.mockResolvedValue(springTenant);
    selectQueue.push([{ intake: "autumn", intakeSetAt: null }]);
    const res = makeRes();
    await handler({ method: "POST", query: {}, body: { intake: "autumn" } }, res);
    expect(mockRemap.mock.calls[0][4]).toBe(0);
    expect(res.body.moved).toBe(0);
  });

  // A tenant with no configured springOffset must not half-shift anyone.
  it("remaps at offset 0 when the tenant has no springOffset configured", async () => {
    mockResolveTenant.mockResolvedValue({
      id: 7,
      slug: "tudelft",
      rulesConfig: {},
      featureFlags: { intakeChoice: true },
    });
    selectQueue.push([{ intake: "autumn", intakeSetAt: null }]);
    await handler({ method: "POST", query: {}, body: { intake: "spring" } }, makeRes());
    expect(mockRemap.mock.calls[0][4]).toBe(0);
  });

  it("reports stranded courses rather than hiding them", async () => {
    mockResolveTenant.mockResolvedValue(springTenant);
    selectQueue.push([{ intake: "autumn", intakeSetAt: null }]);
    mockRemap.mockResolvedValue({ moved: 1, stranded: ["ODD-101"] });
    const res = makeRes();
    await handler({ method: "POST", query: {}, body: { intake: "spring" } }, res);
    expect(res.body.stranded).toEqual(["ODD-101"]);
  });

  // The intake is already recorded and the remap is idempotent, so failing the
  // whole request would be worse than reporting moved:0 — the answer would be
  // lost while the plan was already partly moved. Re-submitting converges.
  it("still records the intake when the remap throws", async () => {
    mockResolveTenant.mockResolvedValue(springTenant);
    selectQueue.push([{ intake: "autumn", intakeSetAt: null }]);
    mockRemap.mockRejectedValue(new Error("neon exploded"));
    const res = makeRes();
    await handler({ method: "POST", query: {}, body: { intake: "spring" } }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual(expect.objectContaining({ intake: "spring", moved: 0 }));
  });
});

// Hiding the picker is not access control. The endpoint is reachable by any
// signed-in student whatever the UI renders, and the ADMIN undo path refuses
// while the flag is off — so an ungated write let a student on a flag-off
// tenant stamp intake_set_at permanently, with no admin able to reverse it and
// no chance of ever being shown the picker if that tenant enabled it later.
describe("POST /api/intake — the flag gates the write, not just the UI", () => {
  const flagOff = { id: 7, slug: "tum", rulesConfig: {}, featureFlags: { intakeChoice: false } };
  const noFlags = { id: 7, slug: "tum", rulesConfig: {}, featureFlags: {} };

  it.each([
    ["explicitly false", flagOff],
    ["absent entirely", noFlags],
  ])("409s and writes nothing when intakeChoice is %s", async (_label, t) => {
    mockResolveTenant.mockResolvedValue(t);
    const res = makeRes();
    await handler({ method: "POST", query: {}, body: { intake: "spring" } }, res);
    expect(res.statusCode).toBe(409);
    expect(mockDb.update).not.toHaveBeenCalled();
    expect(mockRemap).not.toHaveBeenCalled();
  });

  // The GET stays readable so the client can learn the feature is off.
  it("still answers GET when the flag is off", async () => {
    mockResolveTenant.mockResolvedValue(flagOff);
    selectQueue.push([{ intake: "autumn", intakeSetAt: null }]);
    const res = makeRes();
    await handler({ method: "GET", query: {} }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.enabled).toBe(false);
  });
});

// The read and the write are two round trips with nothing held between them, so
// simultaneous requests all pass the read's check. The database, not that read,
// has to be what serialises them: two interleaved writes would each run a full
// re-placement of the same rows, and a plan mixing two offsets renders normally
// while being silently wrong.
//
// The predicate used to be intake_set_at IS NULL, which is true at most once in
// a membership's life — correct while the answer could never change, and a
// permanent block on every legitimate change now that it can.
describe("POST /api/intake — concurrent writes are serialised by the write itself", () => {
  it("compare-and-swaps on the intake value it just read", async () => {
    selectQueue.push([{ intake: "autumn", intakeSetAt: new Date() }]);
    await handler({ method: "POST", query: {}, body: { intake: "spring" } }, makeRes());
    const updateWhere = whereArgs[whereArgs.length - 1];
    const json = JSON.stringify(updateWhere);
    expect(json).toContain("memberships.intake");
    expect(json).toContain("autumn");
  });

  // The remap runs OUTSIDE the write's transaction — neon-http has neither
  // interactive transactions nor a session to hold an advisory lock in — so
  // once the swap commits, a second request reads the new value, legitimately
  // swaps it back, and starts a second remap at a different offset while the
  // first is still writing the same plan_courses rows. The cooldown clause is
  // the only thing serialising that, and it has to live INSIDE this predicate:
  // as a separate `if` it would be the check-then-act shape the CAS exists to
  // remove.
  it("also gates the write on a cooldown, in the same predicate", async () => {
    selectQueue.push([{ intake: "autumn", intakeSetAt: new Date() }]);
    await handler({ method: "POST", query: {}, body: { intake: "spring" } }, makeRes());
    const updateWhere = whereArgs[whereArgs.length - 1];
    const json = JSON.stringify(updateWhere);
    // A cutoff comparison against intake_set_at...
    expect(json).toContain("lt");
    expect(json).toContain("memberships.intakeSetAt");
    // ...OR-ed with is-null, because a first-ever answer has no timestamp and
    // NULL < cutoff is NULL. Without this the very first write matches no row.
    expect(json).toContain("or");
    expect(json).toContain("isNull");
  });

  // A student who mis-clicked and immediately corrects it is the common case,
  // so the two rejections cannot share one message: one means wait a moment,
  // the other means your view is stale.
  it("distinguishes the cooldown rejection from a lost race", async () => {
    selectQueue.push([{ intake: "autumn", intakeSetAt: new Date() }]);
    updateClaims = [];
    const res = makeRes();
    await handler({ method: "POST", query: {}, body: { intake: "spring" } }, res);
    expect(res.statusCode).toBe(409);
    expect(res.body.error).toContain("try again in a moment");
    expect(res.body.retryAfterMs).toBeGreaterThan(0);
    expect(mockRemap).not.toHaveBeenCalled();
  });

  it("reports a lost race, not a cooldown, when the timestamp is old", async () => {
    selectQueue.push([{ intake: "autumn", intakeSetAt: new Date(Date.now() - 60_000) }]);
    updateClaims = [];
    const res = makeRes();
    await handler({ method: "POST", query: {}, body: { intake: "spring" } }, res);
    expect(res.statusCode).toBe(409);
    expect(res.body.error).toContain("another session");
    expect(res.body.retryAfterMs).toBeUndefined();
  });

  it("409s and does not remap when the UPDATE claims no row", async () => {
    selectQueue.push([{ intake: "autumn", intakeSetAt: null }]);
    updateClaims = []; // a concurrent request changed the value first
    const res = makeRes();
    await handler({ method: "POST", query: {}, body: { intake: "spring" } }, res);
    expect(res.statusCode).toBe(409);
    expect(mockRemap).not.toHaveBeenCalled();
  });

  it("remaps only for the request that actually claimed the row", async () => {
    selectQueue.push([{ intake: "autumn", intakeSetAt: null }]);
    const res = makeRes();
    await handler({ method: "POST", query: {}, body: { intake: "spring" } }, res);
    expect(res.statusCode).toBe(200);
    expect(mockRemap).toHaveBeenCalledTimes(1);
  });
});

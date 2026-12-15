// ensureMembership(db, user, tenant) — the ID-account membership guard
// (docs/plans/2026-09-23-pseudonymous-pilot-accounts.md S4, S9).
//
// The first three cases are the zero-change proof for tum / tum-sandbox /
// tudelft: an unflagged tenant and a normal user take exactly the insert the
// old (db, userId, tenantId) version made, with the same values and the same
// conflict target, and never read the memberships table first.

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../db/client.js", () => ({
  getDb: vi.fn(),
  schema: {
    users: { clerkId: "users.clerk_id", email: "users.email", id: "users.id" },
    memberships: { userId: "memberships.user_id", tenantId: "memberships.tenant_id" },
  },
}));
vi.mock("../../db/redis.js", () => ({ getRedis: () => null }));
vi.mock("./tenant.js", () => ({ resolveTenant: vi.fn() }));
vi.mock("drizzle-orm", async (importOriginal) => ({
  ...(await importOriginal()),
  and: (...args) => ({ and: args }),
  eq: (a, b) => ({ eq: [a, b] }),
}));

const { ensureMembership, isPseudonymousTenantError } = await import("./auth.js");

let selectRows;
let calls;

function makeDb() {
  calls = { insert: [], values: [], conflict: [], select: 0, where: [] };
  return {
    insert: vi.fn((table) => {
      calls.insert.push(table);
      const q = {
        values: (v) => {
          calls.values.push(v);
          return q;
        },
        onConflictDoNothing: async (o) => {
          calls.conflict.push(o);
        },
      };
      return q;
    }),
    select: vi.fn(() => {
      calls.select++;
      const q = {
        from: () => q,
        where: (w) => {
          calls.where.push(w);
          return q;
        },
        limit: async () => selectRows,
      };
      return q;
    }),
  };
}

const TUM = { id: 1, slug: "tum", featureFlags: { bilingualDe: true } };
const PILOT = { id: 9, slug: "tudelft-ide", featureFlags: { pseudonymousStudents: true } };
const alice = { id: "u-1", email: "alice@tum.de" };
const idAccount = { id: "u-2", email: "s-7kq4m9xp@anon.vetta.study" };

beforeEach(() => {
  selectRows = [];
});

async function reasonOf(promise) {
  try {
    await promise;
  } catch (err) {
    return isPseudonymousTenantError(err) ? err.reason : `other:${err.name}`;
  }
  return "resolved";
}

describe("ensureMembership — unflagged tenant (TUM path, unchanged)", () => {
  it("normal user on a normal tenant → the same insert as before, no read first", async () => {
    const db = makeDb();
    await ensureMembership(db, alice, TUM);
    expect(calls.select).toBe(0);
    expect(calls.values).toEqual([{ userId: "u-1", tenantId: 1 }]);
    expect(calls.conflict).toEqual([{ target: ["memberships.user_id", "memberships.tenant_id"] }]);
  });

  it("featureFlags: null is an unflagged tenant", async () => {
    const db = makeDb();
    await ensureMembership(db, alice, { id: 3, slug: "tudelft", featureFlags: null });
    expect(calls.values).toEqual([{ userId: "u-1", tenantId: 3 }]);
  });

  it('a user with email "" (local dev) is not an ID account', async () => {
    const db = makeDb();
    await ensureMembership(db, { id: "u-dev", email: "" }, TUM);
    expect(calls.values).toEqual([{ userId: "u-dev", tenantId: 1 }]);
  });
});

describe("ensureMembership — ID-account boundary", () => {
  it("ID-account user on a normal tenant → wrong_tenant, nothing written", async () => {
    const db = makeDb();
    expect(await reasonOf(ensureMembership(db, idAccount, TUM))).toBe("wrong_tenant");
    expect(calls.insert).toHaveLength(0);
  });

  it("flagged tenant + existing membership → resolves without an insert", async () => {
    const db = makeDb();
    selectRows = [{ userId: "u-2" }];
    expect(await reasonOf(ensureMembership(db, idAccount, PILOT))).toBe("resolved");
    expect(calls.insert).toHaveLength(0);
    // The lookup is scoped by BOTH user and tenant.
    expect(JSON.stringify(calls.where[0])).toContain("u-2");
    expect(JSON.stringify(calls.where[0])).toContain("9");
  });

  it("flagged tenant + no membership → join_required, nothing written", async () => {
    const db = makeDb();
    selectRows = [];
    expect(await reasonOf(ensureMembership(db, alice, PILOT))).toBe("join_required");
    expect(calls.insert).toHaveLength(0);
  });

  it("the old (db, userId, tenantId) primitives → TypeError, nothing written", async () => {
    const db = makeDb();
    await expect(ensureMembership(db, "u-1", 1)).rejects.toThrow(TypeError);
    await expect(ensureMembership(db, alice, 1)).rejects.toThrow(TypeError);
    await expect(ensureMembership(db, { id: "u-1" }, null)).rejects.toThrow(TypeError);
    expect(calls.insert).toHaveLength(0);
    expect(calls.select).toBe(0);
  });
});

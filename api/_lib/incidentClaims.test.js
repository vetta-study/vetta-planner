import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../db/client.js", () => ({
  schema: {
    incidents: { id: "id", status: "status", leaseUntil: "lease_until" },
  },
}));

vi.mock("drizzle-orm", () => ({
  and: (...args) => ({ and: args }),
  eq: (a, b) => ({ eq: [a, b] }),
  or: (...args) => ({ or: args }),
  isNull: (a) => ({ isNull: a }),
  lt: (a, b) => ({ lt: [a, b] }),
}));

import { claimHealingLease, claimIncidentStatus, releaseHealingLease } from "./incidentClaims.js";

// Chainable update mock: captures .set()/.where() args, resolves .returning()
// from a queue (one value per chain, [] when exhausted).
let returningQueue = [];
let capturedSets = [];
let capturedWheres = [];

function makeDb() {
  return {
    update: vi.fn(() => ({
      set: (s) => {
        capturedSets.push(s);
        return {
          where: (w) => {
            capturedWheres.push(w);
            return {
              returning: () => Promise.resolve(returningQueue.shift() ?? []),
              // biome-ignore lint/suspicious/noThenProperty: intentional thenable mock.
              then: (resolve, reject) => Promise.resolve(undefined).then(resolve, reject),
            };
          },
        };
      },
    })),
  };
}

beforeEach(() => {
  returningQueue = [];
  capturedSets = [];
  capturedWheres = [];
});

describe("claimIncidentStatus", () => {
  it("returns true and sets status + extra columns when the conditional update wins", async () => {
    returningQueue = [[{ id: "inc-1" }]];
    const db = makeDb();
    const won = await claimIncidentStatus(db, "inc-1", "open", "diagnosing", { severity: "high" });
    expect(won).toBe(true);
    expect(capturedSets[0]).toEqual({ status: "diagnosing", severity: "high" });
    expect(capturedWheres[0]).toEqual({ and: [{ eq: ["id", "inc-1"] }, { eq: ["status", "open"] }] });
  });

  it("returns false when no row matched (another tick already moved it)", async () => {
    returningQueue = [[]];
    const won = await claimIncidentStatus(makeDb(), "inc-1", "open", "diagnosing");
    expect(won).toBe(false);
  });
});

describe("claimHealingLease", () => {
  it("acquires the lease: sets leaseUntil ~120s ahead, gated on status='healing' and expired/absent lease", async () => {
    returningQueue = [[{ id: "inc-1" }]];
    const before = Date.now();
    const won = await claimHealingLease(makeDb(), "inc-1");
    expect(won).toBe(true);
    const lease = capturedSets[0].leaseUntil;
    expect(lease).toBeInstanceOf(Date);
    expect(lease.getTime() - before).toBeGreaterThanOrEqual(120_000);
    expect(lease.getTime() - before).toBeLessThan(125_000);
    const { and: predicates } = capturedWheres[0];
    expect(predicates[0]).toEqual({ eq: ["id", "inc-1"] });
    expect(predicates[1]).toEqual({ eq: ["status", "healing"] });
    expect(predicates[2].or[0]).toEqual({ isNull: "lease_until" });
    expect(predicates[2].or[1].lt[0]).toBe("lease_until");
  });

  it("returns false when another tick holds an unexpired lease", async () => {
    returningQueue = [[]];
    const won = await claimHealingLease(makeDb(), "inc-1");
    expect(won).toBe(false);
  });
});

describe("releaseHealingLease", () => {
  it("nulls leaseUntil for the incident", async () => {
    const db = makeDb();
    await releaseHealingLease(db, "inc-1");
    expect(capturedSets[0]).toEqual({ leaseUntil: null });
    expect(capturedWheres[0]).toEqual({ eq: ["id", "inc-1"] });
  });
});

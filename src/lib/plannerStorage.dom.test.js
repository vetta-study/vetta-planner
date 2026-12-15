// @vitest-environment jsdom
// The planner blob belongs to one account (docs/plans/2026-09-27-signout-clears-planner.md).
// Found in the IDE acceptance: account B, joined on the browser account A had just
// signed out of, opened on A's plan. plannerStorage.js snapshots localStorage at
// module load, so every test seeds storage first and then imports a fresh module.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const BLOB = "aePlanner.tudelft-ide.v1";

async function load(seed = {}) {
  for (const [k, v] of Object.entries(seed)) localStorage.setItem(k, typeof v === "string" ? v : JSON.stringify(v));
  vi.resetModules();
  return import("./plannerStorage.js");
}

function blob(key = BLOB) {
  const raw = localStorage.getItem(key);
  return raw ? JSON.parse(raw) : null;
}

beforeEach(() => {
  window.history.pushState({}, "", "/tudelft-ide");
});

afterEach(() => {
  localStorage.clear();
  window.history.pushState({}, "", "/");
});

describe("claimStoredPlanner", () => {
  it("keeps the plan of the account that wrote it", async () => {
    const m = await load({ [BLOB]: { ownerId: "user_A", planA: [{ code: "IDEM1001" }] } });
    expect(m.claimStoredPlanner("user_A")).toBe("match");
    expect(m._g("planA", [])).toEqual([{ code: "IDEM1001" }]);
  });

  it("adopts a plan saved before owners were recorded, and stamps it", async () => {
    const m = await load({ [BLOB]: { planA: [{ code: "IDEM1001" }] } });
    expect(m.claimStoredPlanner("user_A")).toBe("adopted");
    expect(blob().ownerId).toBe("user_A");
    expect(m._g("planA", [])).toEqual([{ code: "IDEM1001" }]);
    expect(m.claimStoredPlanner("user_A")).toBe("match");
  });

  it("stamps an empty device, so the first save already carries the owner", async () => {
    const m = await load();
    expect(m.claimStoredPlanner("user_B")).toBe("adopted");
    m.saveStored({ planA: [] });
    expect(blob().ownerId).toBe("user_B");
  });

  it("wipes another account's planner data, every slug, and keeps device settings", async () => {
    const m = await load({
      [BLOB]: { ownerId: "user_A", planA: [{ code: "IDEM1001" }], ambitions: "A's ambitions" },
      "aePlanner.tum.v1": { ownerId: "user_A", planA: [] },
      "aePlanner.tudelft-ide.dismissedCourses": ["IDEM1002"],
      "aePlanner.tudelft-ide.aiShownNotTaken": { IDEM1003: 1 },
      "aePlanner.consent.v2": "granted",
      "aePlanner.pseudoKey.tudelft-ide": "ABCD-EFGH-JKMN-PQRS-TVWX",
    });
    expect(m.claimStoredPlanner("user_B")).toBe("foreign");
    expect(m._g("planA", [])).toEqual([]);
    expect(m._g("ambitions", "")).toBe("");
    expect(localStorage.getItem("aePlanner.tum.v1")).toBeNull();
    expect(localStorage.getItem("aePlanner.tudelft-ide.dismissedCourses")).toBeNull();
    expect(localStorage.getItem("aePlanner.tudelft-ide.aiShownNotTaken")).toBeNull();
    expect(localStorage.getItem("aePlanner.consent.v2")).toBe("granted");
    // The key belongs to pseudonymousSession.js; it is not planner data.
    expect(localStorage.getItem("aePlanner.pseudoKey.tudelft-ide")).toBe("ABCD-EFGH-JKMN-PQRS-TVWX");
    // The new owner's own saves persist, stamped with the new owner.
    m.saveStored({ planA: [{ code: "IDEM3001" }] });
    expect(blob()).toEqual({ ownerId: "user_B", planA: [{ code: "IDEM3001" }] });
  });
});

describe("forgetPlannerData (sign-out)", () => {
  it("removes the plan, and a save racing the sign-out cannot write it back", async () => {
    const m = await load({ [BLOB]: { ownerId: "user_A", planA: [{ code: "IDEM1001" }] } });
    m.forgetPlannerData();
    expect(blob()).toBeNull();
    expect(m._g("planA", [])).toEqual([]);
    // The planner is still mounted until the sign-out navigation lands; its
    // persistence effect must not recreate an ownerless blob.
    m.saveStored({ planA: [{ code: "IDEM1001" }] });
    expect(blob()).toBeNull();
  });
});

describe("clearStored (plan reset)", () => {
  it("empties the plan but keeps the owner, so a reset plan is never ownerless", async () => {
    const m = await load({ [BLOB]: { ownerId: "user_A", planA: [{ code: "IDEM1001" }] } });
    m.clearStored();
    expect(m._g("planA", [])).toEqual([]);
    m.saveStored({ planA: [] });
    expect(blob().ownerId).toBe("user_A");
  });
});

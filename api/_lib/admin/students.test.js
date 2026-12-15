import { beforeEach, describe, expect, it, vi } from "vitest";

// adminStats.js pulls db/client.js (and a DB URL) at import; only its range map is needed.
vi.mock("../adminStats.js", () => ({ DASHBOARD_RANGES: { 30: 30, 90: 90, all: null } }));

import { getStudentRoster } from "./students.js";

function flatSql(q) {
  if (q == null) return "";
  if (typeof q !== "object") return `⟨${q}⟩`;
  if (Array.isArray(q.queryChunks)) return q.queryChunks.map(flatSql).join("");
  if (Array.isArray(q.value)) return q.value.join("");
  if ("value" in q) return `⟨${q.value}⟩`;
  return "";
}

let rosterRows;
let perPlanRows;
const mockDb = {
  execute: vi.fn(async (q) => {
    const text = flatSql(q);
    if (text.includes("AS ec_sum")) {
      if (perPlanRows instanceof Error) throw perPlanRows;
      return { rows: perPlanRows };
    }
    if (text.includes("last_submission")) return { rows: rosterRows };
    return { rows: [] };
  }),
};

const TID = 9;
const NOW = new Date("2026-09-30T12:00:00Z");
const RULES = { minTotalEC: 60, maxTotalEC: 65, ppdMin: 4, ppdMax: 12 };
const row = (o) => ({
  user_id: o.id,
  name: o.name ?? null,
  email: o.email ?? `${o.id}@x.nl`,
  plan_id: o.plan ?? null,
  track_code: "T",
  last_at: o.last ?? null,
  submission_id: null,
  ...o.extra,
});
const ec = (plan, category, ec_sum) => ({ plan_id: plan, track_code: "T", category, ec_sum });

beforeEach(() => {
  mockDb.execute.mockClear();
  rosterRows = [
    row({ id: "u1", name: "Ada", plan: "p1", last: "2026-09-29T10:00:00Z" }),
    row({ id: "u2", name: "Bo", plan: "p2", last: "2026-09-01T10:00:00Z" }),
    row({ id: "u3", name: "Cy" }),
    row({ id: "u4", email: "s-7kq4m9xp@anon.vetta.study", plan: "p4", last: "2026-09-30T08:00:00Z" }),
  ];
  perPlanRows = [
    ec("p1", "x", 56),
    ec("p1", "ppd", 6), // 62, PPD ok → complete, not blocked
    ec("p2", "x", 40), // below minimum, no PPD
    ec("p4", "x", 62), // in range but PPD 0 → complete yet blocked
  ];
});

describe("getStudentRoster", () => {
  it("scopes every query to the tenant and lists student members only", async () => {
    await getStudentRoster(mockDb, TID, RULES, { now: NOW });
    const texts = mockDb.execute.mock.calls.map((c) => flatSql(c[0]));
    for (const t of texts) expect(t).toContain(`⟨${TID}⟩`);
    const roster = texts.find((t) => t.includes("last_submission"));
    expect(roster).toContain("m.role = 'student'");
    expect(roster).toContain("e.tenant_id = ⟨9⟩");
    expect(roster).toContain("s.tenant_id = ⟨9⟩");
  });

  it("gives each student the Overview's verdicts, and counts that agree", async () => {
    const out = await getStudentRoster(mockDb, TID, RULES, { now: NOW });
    const byId = Object.fromEntries(out.students.map((s) => [s.userId, s]));
    expect(byId.u1).toEqual(expect.objectContaining({ totalEc: 62, complete: true, blocked: false, inactive: false }));
    expect(byId.u2).toEqual(
      expect.objectContaining({ totalEc: 40, belowMinimum: true, blocked: true, inactive: true })
    );
    expect(byId.u3).toEqual(expect.objectContaining({ hasPlan: false, totalEc: null, blocked: null, inactive: false }));
    expect(byId.u4).toEqual(expect.objectContaining({ complete: true, blocked: true }));
    expect(out.counts).toEqual({
      all: 4,
      blocked: 2,
      belowMinimum: 1,
      overMaximum: 0,
      complete: 2,
      noPlan: 1,
      inactive: 1,
    });
    expect(out.ecMin).toBe(60);
    expect(out.ecMax).toBe(65);
    expect(out.hasPpdBand).toBe(true);
  });

  it("reports no PPD band for rules without one (TUM)", async () => {
    const { ppdMin: _a, ppdMax: _b, ...tum } = RULES;
    const out = await getStudentRoster(mockDb, TID, tum, { now: NOW });
    expect(out.hasPpdBand).toBe(false);
  });

  it("shows an ID account's generated ID, never its placeholder address", async () => {
    const out = await getStudentRoster(mockDb, TID, RULES, { now: NOW });
    const u4 = out.students.find((s) => s.userId === "u4");
    expect(u4.name).toBe("s-7kq4m9xp");
    expect(u4.email).toBeNull();
  });

  it("still lists everyone when the plan verdict query fails", async () => {
    perPlanRows = new Error("42703 boom");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const out = await getStudentRoster(mockDb, TID, RULES, { now: NOW });
    warn.mockRestore();
    expect(out.verdictsAvailable).toBe(false);
    expect(out.students).toHaveLength(4);
    expect(out.students[0].blocked).toBeNull();
  });
});

describe("one Complete rule", () => {
  it("classifyPlans agrees with the Overview headline, including the hard-cap edge", async () => {
    const { classifyPlans, summarisePlans } = await import("./overview.js");
    const rules = { minTotalEC: 120, maxTotalEC: 120, maxTotalECHard: 124 };
    const rows = [120, 122, 124, 125, 119].map((ec, i) => ({ planId: `p${i}`, trackCode: "T", category: "x", ec }));
    const perPlanComplete = [...classifyPlans(rows, rules).values()].filter((p) => p.complete).length;
    expect(perPlanComplete).toBe(3);
    expect(summarisePlans(rows, rules).completeStudents).toBe(perPlanComplete);
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

// adminStats.js pulls db/client.js (and a DB URL) at import; only its range map is needed.
vi.mock("../adminStats.js", () => ({ DASHBOARD_RANGES: { 30: 30, 90: 90, all: null } }));

import { getPlanGateVerdicts } from "./exportGate.js";
import { getOverviewStats } from "./overview.js";
import { getStudentRoster } from "./students.js";

// Flattens a drizzle sql`` object, nested fragments included; params render as ⟨value⟩.
function flatSql(q) {
  if (q == null) return "";
  if (typeof q !== "object") return `⟨${q}⟩`;
  if (Array.isArray(q.queryChunks)) return q.queryChunks.map(flatSql).join("");
  if (Array.isArray(q.value)) return q.value.join("");
  if ("value" in q) return `⟨${q.value}⟩`;
  return "";
}

let routes;
const mockDb = {
  execute: vi.fn(async (q) => {
    const text = flatSql(q);
    for (const [marker, result] of routes) {
      if (!text.includes(marker)) continue;
      if (result instanceof Error) throw result;
      return { rows: result };
    }
    return { rows: [] };
  }),
};
const allSql = () => mockDb.execute.mock.calls.map((c) => flatSql(c[0]));

const TID = 7;
// A cut-down TUM SPO: 20 EC exactly, 10 EC of master's modules, two pillar
// columns of ≥5 EC each (10 combined), one pillar exam by semester 2.
const TENANT = {
  id: TID,
  slug: "tum-test",
  featureFlags: { prereqsEnforced: false },
  rulesConfig: {
    configVersion: 1,
    minTotalEC: 20,
    maxTotalEC: 20,
    quarterLabel: "Sem",
    categoryMinimums: [{ category: "mastermodule", label: "Master's modules", min: 10 }],
    moduleColumns: [
      { key: "A", n: 1, track: "A", label: "Column A", min: 5, max: null },
      { key: "B", n: 2, track: "B", label: "Column B", min: 5, max: null },
    ],
    moduleColumnMinTotal: 10,
    moduleColumnDeadlineQuarter: 2,
  },
};

const course = (code, category, tracks, ec) => ({
  code,
  name: code,
  ec,
  quarters: [1, 2, 3, 4],
  span: 1,
  type: "elective",
  category,
  tracksCodes: tracks,
  profileCodes: [],
  tags: [],
  prereqs: [],
  replaces: [],
  meta: {},
});
const CATALOGUE = [
  course("A1", "mastermodule", ["A"], 5),
  course("A2", "mastermodule", ["A"], 5),
  course("B1", "mastermodule", ["B"], 5),
  course("X1", "ergaenzungen", [], 10),
];

const pc = (planId, courseCode, assignedQ) => ({
  planId,
  courseCode,
  assignedQ,
  displayType: "elective",
  variant: "A",
});

// Five plans per verdict so the Overview tile clears the k=5 floor.
const ids = (prefix) => Array.from({ length: 5 }, (_, i) => `${prefix}${i}`);
const OK = ids("ok");
const COLUMN = ids("col"); // EC and category fine; column B empty
const DEADLINE = ids("late"); // EC, category and columns fine; no pillar exam by semester 2

const PLAN_COURSES = [
  ...OK.flatMap((id) => [pc(id, "A1", 1), pc(id, "B1", 1), pc(id, "X1", 2)]),
  ...COLUMN.flatMap((id) => [pc(id, "A1", 1), pc(id, "A2", 1), pc(id, "X1", 2)]),
  ...DEADLINE.flatMap((id) => [pc(id, "A1", 3), pc(id, "B1", 3), pc(id, "X1", 1)]),
];
const ALL_IDS = [...OK, ...COLUMN, ...DEADLINE];

// What getPerPlanCategoryEc returns for the same plans: the EC-only view.
const PER_PLAN_ROWS = ALL_IDS.flatMap((id) => [
  { plan_id: id, track_code: null, category: "mastermodule", ec_sum: 10 },
  { plan_id: id, track_code: null, category: "ergaenzungen", ec_sum: 10 },
]);

beforeEach(() => {
  mockDb.execute.mockClear();
  routes = [
    [
      'pl.state AS "state"',
      ALL_IDS.map((id) => ({ id, trackCode: null, profileCode: null, state: {}, intake: "autumn" })),
    ],
    ['pc.course_code AS "courseCode"', PLAN_COURSES],
    ['tracks_codes AS "tracksCodes"', CATALOGUE],
    ["AS ec_sum", PER_PLAN_ROWS],
    ["FROM memberships WHERE tenant_id", [{ n: ALL_IDS.length }]],
  ];
});

describe("getPlanGateVerdicts", () => {
  it("blocks on module-column and exam-deadline rules the EC rows cannot see", async () => {
    const verdicts = await getPlanGateVerdicts(mockDb, TENANT);
    expect(verdicts.size).toBe(ALL_IDS.length);
    for (const id of OK) expect(verdicts.get(id)).toEqual({ blocked: false, blockingTypes: [] });
    for (const id of COLUMN) {
      expect(verdicts.get(id).blocked).toBe(true);
      expect(verdicts.get(id).blockingTypes).toEqual(["column_low"]);
    }
    for (const id of DEADLINE) {
      expect(verdicts.get(id).blocked).toBe(true);
      expect(verdicts.get(id).blockingTypes).toEqual(["column_deadline_missed"]);
    }
  });

  it("reads only this tenant's plans, through current_plans on the active variant", async () => {
    await getPlanGateVerdicts(mockDb, TENANT);
    const texts = allSql();
    expect(texts).toHaveLength(3);
    for (const text of texts) expect(text).toContain(`⟨${TID}⟩`);
    const planCourses = texts.find((t) => t.includes("plan_courses"));
    expect(planCourses).toContain("current_plans");
    expect(planCourses).toContain("pc.variant = cp.active_variant");
    expect(texts.find((t) => t.includes("FROM courses"))).toContain("WHERE tenant_id = ⟨7⟩");
    expect(texts.find((t) => t.includes("memberships m"))).toContain("m.tenant_id = cp.tenant_id");
  });

  it("does not block on prerequisite ordering when the tenant leaves prerequisites advisory", async () => {
    routes[2] = [
      'tracks_codes AS "tracksCodes"',
      CATALOGUE.map((c) => (c.code === "A1" ? { ...c, prereqs: ["B1"] } : c)),
    ];
    const verdicts = await getPlanGateVerdicts(mockDb, TENANT);
    // OK plans hold A1 and B1 in the same semester, which breaks the ordering.
    expect(verdicts.get(OK[0]).blocked).toBe(false);
    const enforced = await getPlanGateVerdicts(mockDb, { ...TENANT, featureFlags: { prereqsEnforced: true } });
    expect(enforced.get(OK[0])).toEqual({ blocked: true, blockingTypes: ["prerequisite_ordering"] });
  });

  it("does not count a plan over the hard cap as blocked, except where export is advisory-only", async () => {
    // Founder, 2026-10-11: over the cap the student confirms and exports. The OK
    // plans hold 20 EC; a 15 EC cap puts them over it and nothing else.
    const overCap = { ...TENANT, rulesConfig: { ...TENANT.rulesConfig, minTotalEC: 15, maxTotalEC: 15 } };
    const tum = await getPlanGateVerdicts(mockDb, overCap);
    expect(tum.get(OK[0])).toEqual({ blocked: false, blockingTypes: [] });
    const delft = await getPlanGateVerdicts(mockDb, {
      ...overCap,
      featureFlags: { ...overCap.featureFlags, exportAdvisoryOnly: true },
    });
    expect(delft.get(OK[0])).toEqual({ blocked: true, blockingTypes: ["total_ec_high"] });
  });
});

describe("Plans blocked uses the export gate", () => {
  it("Overview tile counts column and deadline failures (the EC-only rule counted 0)", async () => {
    const before = await getOverviewStats(mockDb, TID, TENANT.rulesConfig, { slug: "tum-test" });
    expect(before.tiles.blockedStudents).toBe(0);
    const after = await getOverviewStats(mockDb, TID, TENANT.rulesConfig, { slug: "tum-test", tenant: TENANT });
    expect(after.tiles.blockedStudents).toBe(COLUMN.length + DEADLINE.length);
  });

  it("never runs the gate for a tenant row that is not the requested tenant", async () => {
    const out = await getOverviewStats(mockDb, TID, TENANT.rulesConfig, {
      slug: "tum-test",
      tenant: { ...TENANT, id: 99 },
    });
    expect(out.tiles.blockedStudents).toBe(0);
    expect(allSql().some((t) => t.includes("plan_courses pc ON pc.plan_id = cp.id"))).toBe(false);
  });

  it("Students roster marks the same plans blocked as the tile counts", async () => {
    routes.push([
      "last_submission AS",
      ALL_IDS.map((id, i) => ({ user_id: `u${i}`, name: id, email: `${id}@x`, plan_id: id })),
    ]);
    const roster = await getStudentRoster(mockDb, TID, TENANT.rulesConfig, { tenant: TENANT });
    expect(roster.counts.blocked).toBe(COLUMN.length + DEADLINE.length);
    const blocked = roster.students.filter((s) => s.blocked).map((s) => s.planId);
    expect(blocked).toEqual([...COLUMN, ...DEADLINE]);
  });

  it("falls back to the EC-only rule when the gate query fails", async () => {
    routes[0] = [routes[0][0], new Error("boom")];
    const out = await getOverviewStats(mockDb, TID, TENANT.rulesConfig, { slug: "tum-test", tenant: TENANT });
    expect(out.cohort.studentsWithPlan).toBe(ALL_IDS.length);
    expect(out.tiles.blockedStudents).toBe(0);
  });
});

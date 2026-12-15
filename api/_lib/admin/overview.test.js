import { beforeEach, describe, expect, it, vi } from "vitest";

// adminStats.js pulls db/client.js (and a DB URL) at import; only its range map is needed.
vi.mock("../adminStats.js", () => ({ DASHBOARD_RANGES: { 30: 30, 90: 90, all: null } }));

import { getElectiveDemandSummary } from "./institutionDemand.js";
import { getOverviewStats, lastWeekKeys, summarisePlans } from "./overview.js";

// Flattens a drizzle sql`` object, nested fragments included; params render as ⟨value⟩.
function flatSql(q) {
  if (q == null) return "";
  if (typeof q !== "object") return `⟨${q}⟩`;
  if (Array.isArray(q.queryChunks)) return q.queryChunks.map(flatSql).join("");
  if (Array.isArray(q.value)) return q.value.join("");
  if ("value" in q) return `⟨${q.value}⟩`;
  return "";
}

// Each query is recognised by a marker unique to it; the value is its rows (or an Error).
let routes;
const mockDb = {
  execute: vi.fn(async (q) => {
    const text = flatSql(q);
    for (const [marker, result] of routes) {
      if (text.includes(marker)) {
        if (result instanceof Error) throw result;
        return { rows: result };
      }
    }
    return { rows: [] };
  }),
};
const allSql = () => mockDb.execute.mock.calls.map((c) => flatSql(c[0]));
const sqlWith = (marker) => allSql().find((t) => t.includes(marker));

const TID = 42;
const NOW = new Date("2026-09-30T12:00:00Z"); // a Wednesday
const RULES = {
  minTotalEC: 60,
  maxTotalEC: 65,
  categoryMinimums: [{ category: "ppd", min: 10, tracks: ["FPP"] }],
};

// n students each with one current plan of `ec` EC in category "x" (track FPP).
const perPlanRows = (specs) =>
  specs.flatMap(({ id, ec, track = "FPP", cats }) =>
    (cats || [["x", ec]]).map(([category, sum]) => ({ plan_id: id, track_code: track, category, ec_sum: sum }))
  );

beforeEach(() => {
  mockDb.execute.mockClear();
  routes = [
    ["FROM memberships WHERE tenant_id", [{ n: 10 }]],
    [
      "AS ec_sum",
      perPlanRows([
        { id: "p1", ec: 60 },
        { id: "p2", ec: 62 },
        { id: "p3", ec: 30 },
        { id: "p4", ec: 70 },
        {
          id: "p5",
          cats: [
            ["x", 55],
            ["ppd", 10],
          ],
        },
        { id: "p6", ec: 61, track: "OTHER" },
      ]),
    ],
    ["AS ai", [{ active: 7, ai: 5 }]],
    ["last_at", [{ n: 3 }]],
    [
      "to_char(",
      [
        { week: "2026-09-28", students: 8 },
        { week: "2026-09-21", students: 2 },
      ],
    ],
    ["AS in_demand", [{ code: "AE4202", name: "CFD", students: 6, in_demand: 4 }]],
    ["FROM submissions", [{ n: 2, oldest: "2026-09-24T09:00:00Z" }]],
  ];
});

describe("getOverviewStats SQL", () => {
  it("scopes every query to the tenant id param", async () => {
    await getOverviewStats(mockDb, TID, RULES, { now: NOW, slug: "x" });
    expect(mockDb.execute).toHaveBeenCalledTimes(7);
    for (const text of allSql()) expect(text).toContain(`⟨${TID}⟩`);
  });

  it("reads plans only through current_plans on the active variant", async () => {
    await getOverviewStats(mockDb, TID, RULES, { now: NOW, slug: "x" });
    const demand = sqlWith("AS in_demand");
    expect(demand).toContain("current_plans");
    expect(demand).toContain("pc.variant = p.active_variant");
    expect(demand).toContain("c.tenant_id = ⟨42⟩");
    expect(sqlWith("AS ec_sum")).toContain("current_plans");
  });

  it("floors module demand on distinct students at k=5 and groups by ordinal", async () => {
    await getOverviewStats(mockDb, TID, RULES, { now: NOW, slug: "x" });
    const demand = sqlWith("AS in_demand");
    expect(demand).toMatch(/HAVING count\(DISTINCT user_id\) >= ⟨5⟩/);
    expect(demand).toContain("GROUP BY 1");
  });

  it("counts only elective picks, with the demand forecast's per-student compulsory predicate", async () => {
    await getOverviewStats(mockDb, TID, RULES, { now: NOW, slug: "x" });
    const demand = sqlWith("AS in_demand");
    expect(demand).toContain("c.type = 'core' AND c.tracks_codes @> jsonb_build_array(p.track_code)");
    expect(demand).toContain("c.profile_codes @> jsonb_build_array(p.profile_code)");
    expect(demand).toContain(") IS TRUE AS required");
    expect(demand).toContain("WHERE NOT required");
    expect(demand).toContain("c.tenant_id = p.tenant_id");
  });

  it("counts events only for student members of the same tenant", async () => {
    await getOverviewStats(mockDb, TID, RULES, { now: NOW, slug: "x" });
    for (const marker of ["AS ai", "last_at", "to_char("]) {
      const text = sqlWith(marker);
      expect(text).toContain("m.user_id = e.user_id AND m.tenant_id = e.tenant_id AND m.role = 'student'");
      expect(text).toContain("e.tenant_id = ⟨42⟩");
    }
  });

  it("windows activity by range, and all-time drops the window", async () => {
    await getOverviewStats(mockDb, TID, RULES, { now: NOW, slug: "x", rangeDays: 90 });
    expect(sqlWith("AS ai")).toContain("⟨90⟩::int * interval '1 day'");
    mockDb.execute.mockClear();
    await getOverviewStats(mockDb, TID, RULES, { now: NOW, slug: "x", rangeDays: null });
    expect(sqlWith("AS ai")).not.toContain("interval");
  });

  it("does not query submissions when hideSubmit is on", async () => {
    const out = await getOverviewStats(mockDb, TID, RULES, { now: NOW, slug: "x", hideSubmit: true });
    expect(sqlWith("FROM submissions")).toBeUndefined();
    expect(out.attention.find((r) => r.id === "pending-reviews")).toBeUndefined();
  });
});

describe("getOverviewStats shaping", () => {
  it("builds cohort, tiles and attention per the contract", async () => {
    const out = await getOverviewStats(mockDb, TID, RULES, { now: NOW, slug: "tudelft", rangeDays: 30 });
    expect(out.rangeDays).toBe(30);
    expect(out.cohort).toEqual({
      studentAccounts: 10,
      studentsWithPlan: 6,
      completeStudents: 4, // p1, p2, p5 (65), p6
      pctComplete: 40,
      ecMin: 60,
      ecMax: 65,
      hasPpdBand: false,
      suppressed: false,
    });
    // p3 below, p4 over, p1/p2 fail the FPP ppd minimum; p5 meets it, p6 is on a track it does not apply to.
    // That is 4 blocked students: under k, so the tile is withheld even though the cohort (6) is not.
    expect(out.tiles).toEqual({
      activeStudents: 7,
      blockedStudents: null,
      topModule: { code: "AE4202", name: "CFD", students: 6 },
      modulesInDemand: 4,
      aiStudents: 5,
    });
    expect(out.attention.map((r) => [r.id, r.count])).toEqual([
      ["pending-reviews", 2],
      ["below-minimum", 1],
      ["over-maximum", 1],
      ["inactive", 3],
      ["no-plan", 4],
    ]);
    expect(out.attention[0].label).toBe("plans waiting for review, oldest 6 days");
  });

  // oldest is a naive UTC string from db.execute: 5d23h before NOW in UTC.
  // Read as Italian local time (the pre-utcIso bug) it would be 6d1h.
  it("ages the oldest pending review in UTC, whatever the server zone", async () => {
    routes = routes.map(([m, r]) =>
      m === "FROM submissions" ? [m, [{ n: 2, oldest: "2026-09-24 13:00:00" }]] : [m, r]
    );
    const out = await getOverviewStats(mockDb, TID, RULES, { now: NOW, slug: "tudelft", rangeDays: 30 });
    expect(out.attention[0].label).toBe("plans waiting for review, oldest 5 days");
  });

  it("flags a PPD band only when the tenant's rules define one (TU Delft, not TUM)", async () => {
    const delft = await getOverviewStats(mockDb, TID, { ...RULES, ppdMin: 10 }, { now: NOW, slug: "tudelft" });
    expect(delft.cohort.hasPpdBand).toBe(true);
    const tum = await getOverviewStats(mockDb, TID, RULES, { now: NOW, slug: "tum" });
    expect(tum.cohort.hasPpdBand).toBe(false);
  });

  it("suppresses pct and every tile when fewer than 5 students have a plan", async () => {
    routes[1] = [
      "AS ec_sum",
      perPlanRows([
        { id: "p1", ec: 60 },
        { id: "p2", ec: 60 },
      ]),
    ];
    const out = await getOverviewStats(mockDb, TID, RULES, { now: NOW, slug: "x" });
    expect(out.cohort.suppressed).toBe(true);
    expect(out.cohort.pctComplete).toBeNull();
    expect(Object.values(out.tiles).every((v) => v === null)).toBe(true);
    // attention counts stay exact
    expect(out.attention.find((r) => r.id === "no-plan").count).toBe(8);
  });

  it("floors active and AI tiles on their own group size, not just the cohort's", async () => {
    routes[2] = ["AS ai", [{ active: 4, ai: 2 }]];
    const out = await getOverviewStats(mockDb, TID, RULES, { now: NOW, slug: "x" });
    expect(out.cohort.suppressed).toBe(false);
    expect(out.tiles.activeStudents).toBeNull();
    expect(out.tiles.aiStudents).toBeNull();
    expect(out.tiles.modulesInDemand).toBe(4);
  });

  it("fills weeklyActive to 12 weeks oldest-first, zero stays 0, 1..4 becomes null", async () => {
    const out = await getOverviewStats(mockDb, TID, RULES, { now: NOW, slug: "x" });
    expect(out.weeklyActive).toHaveLength(12);
    expect(out.weeklyActive[0].week).toBe("2026-07-13");
    expect(out.weeklyActive.at(-1)).toEqual({ week: "2026-09-28", students: 8 });
    expect(out.weeklyActive.at(-2)).toEqual({ week: "2026-09-21", students: null });
    expect(out.weeklyActive[0].students).toBe(0);
  });

  it("degrades a failing block to null instead of rejecting", async () => {
    routes[2] = ["AS ai", new Error("42703 boom")];
    routes[5] = ["AS in_demand", new Error("42803 boom")];
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const out = await getOverviewStats(mockDb, TID, RULES, { now: NOW, slug: "x" });
    warn.mockRestore();
    expect(out.tiles.activeStudents).toBeNull();
    expect(out.tiles.aiStudents).toBeNull();
    expect(out.tiles.topModule).toBeNull();
    expect(out.tiles.modulesInDemand).toBeNull();
    expect(out.cohort.completeStudents).toBe(4); // the plan block survived
  });

  it("a failing plan query suppresses the cohort rather than 500ing", async () => {
    routes[1] = ["AS ec_sum", new Error("down")];
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const out = await getOverviewStats(mockDb, TID, RULES, { now: NOW, slug: "x" });
    warn.mockRestore();
    expect(out.cohort.studentsWithPlan).toBeNull();
    expect(out.cohort.suppressed).toBe(true);
    expect(out.attention.map((r) => r.id)).toEqual(["pending-reviews", "inactive"]);
  });
});

describe("summarisePlans", () => {
  it("uses the hard cap, not the soft maximum", () => {
    const rows = [
      { planId: "a", trackCode: null, category: "x", ec: 122 },
      { planId: "b", trackCode: null, category: "x", ec: 125 },
    ];
    const out = summarisePlans(rows, { minTotalEC: 120, maxTotalEC: 120, maxTotalECHard: 124 });
    expect(out).toMatchObject({ completeStudents: 1, overMaximum: 1, belowMinimum: 0, blockedStudents: 1 });
  });

  it("counts a plan outside the PPD band or a category maximum as blocked, as validation.js does", () => {
    const rules = {
      minTotalEC: 60,
      maxTotalEC: 65,
      ppdMin: 4,
      ppdMax: 12,
      categoryMinimums: [{ category: "y", max: 10 }],
    };
    const rows = [
      { planId: "noPpd", trackCode: "T", category: "x", ec: 62 },
      { planId: "okPpd", trackCode: "T", category: "x", ec: 56 },
      { planId: "okPpd", trackCode: "T", category: "ppd", ec: 6 },
      { planId: "tooMuchY", trackCode: "T", category: "ppd", ec: 6 },
      { planId: "tooMuchY", trackCode: "T", category: "y", ec: 56 },
    ];
    const out = summarisePlans(rows, rules);
    expect(out.completeStudents).toBe(3);
    expect(out.blockedStudents).toBe(2);
  });

  it("returns null range counts when the tenant has no EC rules", () => {
    const out = summarisePlans([{ planId: "a", trackCode: null, category: "x", ec: 10 }], {});
    expect(out).toMatchObject({ completeStudents: null, belowMinimum: null, overMaximum: null, blockedStudents: 0 });
  });
});

describe("lastWeekKeys", () => {
  it("returns 12 UTC Mondays ending with the current week", () => {
    const keys = lastWeekKeys(new Date("2026-10-04T23:59:00Z")); // Sunday
    expect(keys).toHaveLength(12);
    expect(keys.at(-1)).toBe("2026-09-28");
    expect(keys[0]).toBe("2026-07-13");
  });
});

// One query feeds the Overview tiles and the Courses page (payload.electiveDemand),
// so "electives in demand" and "most planned elective" cannot disagree between them.
describe("getElectiveDemandSummary", () => {
  beforeEach(() => {
    mockDb.execute.mockClear();
  });

  it("returns the top 10 electives across terms with the total in demand", async () => {
    routes = [
      [
        "AS in_demand",
        [
          { code: "AE4903", name: "Space Propulsion", students: 12, in_demand: 22 },
          { code: "AE4202", name: null, students: 9, in_demand: 22 },
        ],
      ],
    ];
    const out = await getElectiveDemandSummary(mockDb, TID);
    expect(out).toEqual({
      topModule: { code: "AE4903", name: "Space Propulsion", students: 12 },
      topModules: [
        { code: "AE4903", name: "Space Propulsion", students: 12 },
        { code: "AE4202", name: "AE4202", students: 9 },
      ],
      modulesInDemand: 22,
    });
    expect(sqlWith("AS in_demand")).toContain("LIMIT ⟨10⟩");
  });

  it("returns zero, not null, when no elective reaches the floor", async () => {
    routes = [];
    expect(await getElectiveDemandSummary(mockDb, TID)).toEqual({
      topModule: null,
      topModules: [],
      modulesInDemand: 0,
    });
  });
});

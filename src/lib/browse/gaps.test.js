// Unit tests for the "Show what I still need" gap derivation (GitHub issue
// #124 W5).
//
// The constraints these feed on are NOT hand-written objects wherever it
// matters: they come out of the real `computePlanConstraints()` in
// src/lib/validation.js, so a change to the EC math shows up here as a failing
// test rather than as a Browse button quietly pointing at the wrong bucket.
//
// The second half proves the point the feature actually rests on: every
// `filterState` this module emits is run through `matchesFilters` — the same
// predicate the results list is built from — and the resulting course set is
// asserted by code, never by inspection.

import { describe, expect, it } from "vitest";
import { TUM_MODULE_COLUMNS } from "../tenantFlags.js";
import { computePlanConstraints } from "../validation.js";
import { matchesFilters } from "./filterPredicate.js";
import { buildGapOptions } from "./gaps.js";

const COURSES = [
  { code: "ERG1", name: "Supplementary A", ec: 6, category: "ergaenzungen", quarters: [1, 2], type: "elective" },
  { code: "LAB1", name: "Lab A", ec: 8, category: "hochschulpraktika", quarters: [1], type: "elective" },
  {
    code: "MM_ANT",
    name: "Propulsion module",
    ec: 5,
    category: "mastermodule",
    tracks: ["ANTRIEB"],
    quarters: [1],
    type: "elective",
  },
  {
    code: "MM_FLEX",
    name: "Flexible module",
    ec: 5,
    category: "mastermodule",
    tracks: [],
    quarters: [2],
    type: "elective",
  },
  { code: "PPD1", name: "Ethics", ec: 5, category: "ppd", quarters: [1], type: "elective" },
  { code: "ME1", name: "Management", ec: 4, category: "me", quarters: [1], type: "elective" },
];

const CTX = {
  planCodes: new Set(),
  passedCodes: new Set(),
  track: "",
  profile: "",
  _isTUM: true,
  periodCount: 4,
  offset: 0,
};

// Every browsable category/column in the fixture, i.e. what BrowseElectives
// would hand in. `thesis` is deliberately absent, exactly as the real
// categoryOptions excludes it.
const ALL_CATEGORIES = ["ergaenzungen", "hochschulpraktika", "mastermodule", "ppd", "me"];

const RULES_BUCKETS = {
  minTotalEC: 120,
  maxTotalEC: 120,
  categoryMinimums: [
    { category: "ergaenzungen", label: "Supplementary modules", min: 9 },
    { category: "hochschulpraktika", label: "Lab courses", min: 8 },
    { category: "thesis", label: "Thesis", min: 30, max: 30 },
  ],
  moduleColumns: TUM_MODULE_COLUMNS,
};

// TU Delft shape: a PPD band and a plan total, no per-category minimums at all.
const RULES_PPD = { minTotalEC: 60, maxTotalEC: 65, ppdMin: 4, ppdMax: 12 };

function constraintsFor(plan, rules) {
  return computePlanConstraints(plan, rules, COURSES, [], new Set(), 4);
}

function byId(gaps) {
  return gaps.map((g) => g.id);
}

describe("buildGapOptions — degrade-to-nothing paths", () => {
  it("returns [] for null/undefined constraints (prop not wired yet)", () => {
    expect(buildGapOptions(null)).toEqual([]);
    expect(buildGapOptions(undefined)).toEqual([]);
  });

  it("returns [] when every bucket and the plan total are satisfied", () => {
    const plan = [
      { course: COURSES[0], assignedQ: 1 },
      { course: COURSES[1], assignedQ: 1 },
    ];
    const hc = constraintsFor(plan, {
      minTotalEC: 14,
      maxTotalEC: 20,
      categoryMinimums: [
        { category: "ergaenzungen", label: "Supplementary modules", min: 6 },
        { category: "hochschulpraktika", label: "Lab courses", min: 8 },
      ],
    });
    expect(buildGapOptions(hc, { categoryOptions: ALL_CATEGORIES })).toEqual([]);
  });

  it("returns [] when constraints carry no buckets and no total shortfall", () => {
    const hc = constraintsFor([], { minTotalEC: 0, maxTotalEC: 65 });
    expect(buildGapOptions(hc)).toEqual([]);
  });
});

describe("buildGapOptions — what it reads off computePlanConstraints", () => {
  it("turns each unmet categoryMinimum into a row carrying its own remaining EC", () => {
    const hc = constraintsFor([], RULES_BUCKETS);
    const gaps = buildGapOptions(hc, { categoryOptions: ALL_CATEGORIES, columns: [] });
    const erg = gaps.find((g) => g.id === "category:ergaenzungen");
    expect(erg).toMatchObject({ kind: "category", label: "Supplementary modules", ec: 9 });
    expect(erg.filterState.fCat).toBe("ergaenzungen");
    // Exactly the figure the validation layer computed — not recomputed here.
    expect(erg.ec).toBe(hc.categoryHeadroom.find((c) => c.category === "ergaenzungen").ecRemainingToMin);
  });

  it("drops a bucket the student cannot browse into (TUM's auto-added thesis)", () => {
    const hc = constraintsFor([], RULES_BUCKETS);
    expect(hc.categoryHeadroom.find((c) => c.category === "thesis").ecRemainingToMin).toBe(30);
    const gaps = buildGapOptions(hc, { categoryOptions: ALL_CATEGORIES, columns: [] });
    expect(byId(gaps)).not.toContain("category:thesis");
  });

  it("offers every category when no categoryOptions list is given", () => {
    const hc = constraintsFor([], RULES_BUCKETS);
    const gaps = buildGapOptions(hc, { columns: [] });
    expect(byId(gaps)).toContain("category:thesis");
  });

  it("turns each unmet module column into a row, gated on the browsable column list", () => {
    const hc = constraintsFor([], RULES_BUCKETS);
    const gaps = buildGapOptions(hc, {
      categoryOptions: ALL_CATEGORIES,
      columns: [{ key: "ANTRIEB" }, { key: "FLUID" }],
    });
    const ant = gaps.find((g) => g.id === "column:ANTRIEB");
    expect(ant).toMatchObject({ kind: "column", label: "Propulsion Systems", ec: 5 });
    expect(ant.filterState.fCol).toBe("ANTRIEB");
    // GESAMT is equally short but was not offered as a browsable column.
    expect(byId(gaps)).not.toContain("column:GESAMT");
    // Columns whose min is 0 (STUDSPEZ/FLEX) are not a shortfall at all.
    expect(byId(gaps)).not.toContain("column:FLEX");
  });

  it("turns an unmet PPD band into a row that flips the PPD toggle", () => {
    const hc = constraintsFor([], RULES_PPD);
    const gaps = buildGapOptions(hc, { ppdLabel: "PPD" });
    const ppd = gaps.find((g) => g.id === "ppd");
    expect(ppd).toMatchObject({ kind: "ppd", label: "PPD", ec: 4 });
    expect(ppd.filterState).toMatchObject({ filterPPD: true, filterME: false, fCat: "" });
  });

  it("has no PPD row once the band is met, and none at all for a tenant without one", () => {
    const met = constraintsFor([{ course: COURSES[4], assignedQ: 1 }], RULES_PPD);
    expect(byId(buildGapOptions(met))).not.toContain("ppd");
    const noBand = constraintsFor([], { minTotalEC: 60, maxTotalEC: 65 });
    expect(byId(buildGapOptions(noBand))).not.toContain("ppd");
  });

  it("appends the whole-plan EC minimum last, however large it is", () => {
    const gaps = buildGapOptions(constraintsFor([], RULES_PPD), { ppdLabel: "PPD", totalLabel: "Your plan" });
    // 60 EC total vs a 4 EC PPD gap — the total row still comes last, because
    // it is the one row that narrows nothing.
    expect(byId(gaps)).toEqual(["ppd", "total"]);
    expect(gaps[1]).toMatchObject({ kind: "total", label: "Your plan", ec: 60 });
  });

  it("keeps the control useful for a tenant whose only bucket is already met", () => {
    const hc = constraintsFor([{ course: COURSES[4], assignedQ: 1 }], RULES_PPD);
    const gaps = buildGapOptions(hc);
    expect(byId(gaps)).toEqual(["total"]);
    expect(gaps[0].ec).toBe(55);
  });

  it("orders bucket rows largest shortfall first", () => {
    const hc = constraintsFor([], RULES_BUCKETS);
    const gaps = buildGapOptions(hc, {
      categoryOptions: ALL_CATEGORIES,
      columns: TUM_MODULE_COLUMNS,
    });
    const bucketEcs = gaps.filter((g) => g.kind !== "total").map((g) => g.ec);
    expect(bucketEcs).toEqual([...bucketEcs].sort((a, b) => b - a));
    expect(gaps[0].id).toBe("category:ergaenzungen"); // 9 EC, the biggest hole
  });

  it("caps to `limit` from the top when a caller asks for one", () => {
    const hc = constraintsFor([], RULES_BUCKETS);
    const all = buildGapOptions(hc, { categoryOptions: ALL_CATEGORIES, columns: TUM_MODULE_COLUMNS });
    expect(all.length).toBeGreaterThan(2);
    expect(
      byId(buildGapOptions(hc, { categoryOptions: ALL_CATEGORIES, columns: TUM_MODULE_COLUMNS, limit: 2 }))
    ).toEqual(byId(all).slice(0, 2));
  });
});

describe("buildGapOptions — the emitted filterState, run through matchesFilters", () => {
  function shownBy(filterState) {
    return COURSES.filter((c) => matchesFilters(c, filterState, CTX)).map((c) => c.code);
  }

  it("a category gap shows exactly that category's browsable courses", () => {
    const hc = constraintsFor([], RULES_BUCKETS);
    const gap = buildGapOptions(hc, { categoryOptions: ALL_CATEGORIES, columns: [] }).find(
      (g) => g.id === "category:ergaenzungen"
    );
    expect(shownBy(gap.filterState)).toEqual(["ERG1"]);
  });

  it("a column gap shows exactly the master's modules in that column", () => {
    const hc = constraintsFor([], RULES_BUCKETS);
    const gap = buildGapOptions(hc, {
      categoryOptions: ALL_CATEGORIES,
      columns: TUM_MODULE_COLUMNS,
    }).find((g) => g.id === "column:ANTRIEB");
    // MM_FLEX is a mastermodule too, but falls into the track-less FLEX column.
    expect(shownBy(gap.filterState)).toEqual(["MM_ANT"]);
  });

  it("the PPD gap shows exactly the PPD courses", () => {
    const gap = buildGapOptions(constraintsFor([], RULES_PPD)).find((g) => g.id === "ppd");
    expect(shownBy(gap.filterState)).toEqual(["PPD1"]);
  });

  it("the whole-plan row shows everything still addable", () => {
    const gap = buildGapOptions(constraintsFor([], RULES_PPD)).find((g) => g.id === "total");
    expect(shownBy(gap.filterState)).toEqual(COURSES.map((c) => c.code));
  });

  it("a gap's filter state stands alone — it never inherits the facets already set", () => {
    const hc = constraintsFor([], RULES_BUCKETS);
    const gap = buildGapOptions(hc, { categoryOptions: ALL_CATEGORIES, columns: [] }).find(
      (g) => g.id === "category:hochschulpraktika"
    );
    // With a quarter + EC pill active, LAB1 is filtered out...
    const stale = { fQ: 2, fEC: 5, fCat: "", fCol: "", fAssess: "", filterPPD: true };
    expect(COURSES.filter((c) => matchesFilters(c, stale, CTX)).map((c) => c.code)).not.toContain("LAB1");
    // ...and applying the gap clears them, so the bucket is fully visible.
    expect(shownBy(gap.filterState)).toEqual(["LAB1"]);
  });

  it("leaves filterProfile out so the student's own profile preference survives", () => {
    const gap = buildGapOptions(constraintsFor([], RULES_PPD)).find((g) => g.id === "total");
    expect("filterProfile" in gap.filterState).toBe(false);
    // Merging the student's value back in is the caller's job and still works.
    const merged = { ...gap.filterState, filterProfile: true };
    expect(COURSES.filter((c) => matchesFilters(c, merged, CTX)).length).toBe(COURSES.length);
  });
});

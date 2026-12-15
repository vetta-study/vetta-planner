import { describe, expect, it } from "vitest";
import {
  computeCatchUpRate,
  computeCategoryDeficits,
  computeDeadlineProximity,
  computePacingTier,
  ROSTER_MODES,
  resolveRosterMode,
} from "./pacingRisk.js";

// Minimal TUM-shaped fixture (same category/column vocabulary as
// eval/golden/tum-11-part-time-8-semesters.json) — enough to exercise every
// component without a live catalogue.
const RULES = {
  minTotalEC: 120,
  maxTotalEC: 120,
  quarterOverloadEC: 35,
  categoryMinimums: [
    { category: "mastermodule", label: "Master's modules", min: 60 },
    { category: "thesis", label: "Thesis", min: 30 },
  ],
};

const course = (code, ec, category, quarters) => ({
  code,
  name: code,
  ec,
  quarters,
  span: 1,
  type: "elective",
  category,
  prereqs: [],
  tags: [],
});

const ALL_COURSES = [course("MM1", 10, "mastermodule", [1, 3]), course("MM2", 10, "mastermodule", [2, 4])];

const entry = (c, assignedQ) => ({ course: c, assignedQ });

describe("computeCatchUpRate", () => {
  it("flags red when the required rate exceeds quarterOverloadEC", () => {
    // 0 EC placed, periodCount=4, all periods still open — 120/4 = 30/period, under 35, not red.
    const under = computeCatchUpRate({ plan: [], rulesConfig: RULES, periodCount: 4 });
    expect(under.red).toBe(false);

    // periodCount=4 but only 1 period left (lastOccupied=3) and 0 EC placed — 120/1 = 120/period, red.
    const plan = [entry(ALL_COURSES[0], 3)];
    const over = computeCatchUpRate({ plan, rulesConfig: RULES, periodCount: 4 });
    expect(over.periodsRemaining).toBe(1);
    expect(over.red).toBe(true);
  });

  it("reports the shortfall directly (no rate) when periodsRemaining is 0", () => {
    const plan = [entry(ALL_COURSES[0], 4)]; // lastOccupied === periodCount
    const r = computeCatchUpRate({ plan, rulesConfig: RULES, periodCount: 4 });
    expect(r.periodsRemaining).toBe(0);
    expect(r.requiredRate).toBeNull();
    expect(r.red).toBe(true); // 10 EC placed, 120 required — still short
  });

  it("is never red when minTotalEC is already met", () => {
    const plan = [entry({ ...ALL_COURSES[0], ec: 120 }, 4)];
    const r = computeCatchUpRate({ plan, rulesConfig: RULES, periodCount: 4 });
    expect(r.red).toBe(false);
  });
});

describe("computeCategoryDeficits", () => {
  it("marks a deficit unfillable when no eligible course fits a remaining period", () => {
    const plan = [entry(ALL_COURSES[0], 1), entry(ALL_COURSES[1], 2)]; // 20/60 EC mastermodule, lastOccupied=2
    // No mastermodule course left in ALL_COURSES that fits period 3/4 with quarters [1,3]/[2,4] — MM1 fits q3(p3), MM2 fits q4(p4). Both still fit -> fillable.
    const d = computeCategoryDeficits({
      plan,
      rulesConfig: RULES,
      allCourses: ALL_COURSES,
      periodCount: 4,
    });
    const mm = d.find((x) => x.category === "mastermodule");
    expect(mm.deficit).toBe(40);
    expect(mm.fillable).toBe(true);
  });

  it("marks unfillable when the deficit category has no catalogue course at all", () => {
    const plan = [];
    const d = computeCategoryDeficits({ plan, rulesConfig: RULES, allCourses: [], periodCount: 4 });
    const thesis = d.find((x) => x.category === "thesis");
    expect(thesis.deficit).toBe(30);
    expect(thesis.fillable).toBe(false);
  });

  it("reports zero deficit as fillable when the minimum is already met", () => {
    const plan = [entry({ ...ALL_COURSES[0], ec: 60 }, 1)];
    const d = computeCategoryDeficits({ plan, rulesConfig: RULES, allCourses: ALL_COURSES, periodCount: 4 });
    expect(d.find((x) => x.category === "mastermodule").deficit).toBe(0);
  });
});

describe("computeDeadlineProximity", () => {
  it("returns near:false when no deadline is configured", () => {
    expect(computeDeadlineProximity({ rulesConfig: RULES, plan: [], periodCount: 4 })).toEqual({
      deadlinePeriod: null,
      near: false,
    });
  });

  it("flags near when the scaled deadline is within one period of lastOccupied", () => {
    const rules = { ...RULES, moduleColumnDeadlineQuarter: 2 };
    const plan = [entry(ALL_COURSES[0], 1)]; // lastOccupied=1, deadline=2 -> within 1
    expect(computeDeadlineProximity({ rulesConfig: rules, plan, periodCount: 4 }).near).toBe(true);
  });

  it("does not flag near when the deadline is more than one period out", () => {
    const rules = { ...RULES, moduleColumnDeadlineQuarter: 4 };
    const plan = [entry(ALL_COURSES[0], 1)];
    expect(computeDeadlineProximity({ rulesConfig: rules, plan, periodCount: 4 }).near).toBe(false);
  });
});

describe("computePacingTier", () => {
  it("is ok for an empty plan against a rules config with no floor and no minimums", () => {
    // runValidation defaults minTotalEC to 60 when unset, so an all-defaults
    // {} would trip total_ec_low — a "_low" type that's the normal mid-plan
    // state, filtered out of GENUINE_BLOCKING_TYPES. Set minTotalEC:0 to keep
    // this test about "no minimums configured", not that filtering.
    const r = computePacingTier({ plan: [], rulesConfig: { minTotalEC: 0 }, periodCount: 4 });
    expect(r.tier).toBe("ok");
    expect(r.reasons).toEqual([]);
  });

  it("defaults periodCount to 4 when absent, matching production's default", () => {
    const r = computePacingTier({ plan: [], rulesConfig: { minTotalEC: 0 } });
    expect(r.tier).toBe("ok");
  });

  it("does not treat an ordinary mid-plan EC/category shortfall as at_risk on its own", () => {
    // total_ec_low and category_low are blocking in getSubmissionGate (a
    // submit-time gate) but are the NORMAL state of any incomplete plan —
    // computePacingTier must not surface them as "blocking_gate" reasons.
    const r = computePacingTier({ plan: [], rulesConfig: RULES, allCourses: ALL_COURSES, periodCount: 4 });
    expect(r.reasons.some((x) => x.code === "blocking_gate")).toBe(false);
  });

  it("is at_risk when a genuine (non-'_low') blocking finding fires, e.g. total EC over the hard max", () => {
    const rules = { minTotalEC: 0, maxTotalEC: 10, categoryMinimums: [] };
    const plan = [entry({ ...ALL_COURSES[0], ec: 20 }, 1)];
    const r = computePacingTier({ plan, rulesConfig: rules, periodCount: 4 });
    expect(r.tier).toBe("at_risk");
    expect(r.reasons.some((x) => x.code === "blocking_gate")).toBe(true);
  });

  it("is at_risk when a category deficit is unfillable, even without a blocking gate finding", () => {
    // rulesConfig with no categoryMinimums avoids the generic total_ec gate finding path
    // interfering; isolate the unfillable-category branch directly via computeCategoryDeficits
    // already covered above — this test asserts the tier wiring picks it up.
    const rules = {
      minTotalEC: 0,
      maxTotalEC: 999,
      categoryMinimums: [{ category: "thesis", label: "Thesis", min: 30 }],
    };
    const r = computePacingTier({ plan: [], rulesConfig: rules, allCourses: [], periodCount: 4 });
    expect(r.tier).toBe("at_risk");
    expect(r.reasons.some((x) => x.code === "category_unfillable")).toBe(true);
  });

  it("is watch (not at_risk) when a deficit is fillable but behind pace", () => {
    const rules = {
      minTotalEC: 0,
      maxTotalEC: 999,
      categoryMinimums: [{ category: "mastermodule", label: "Master's modules", min: 20 }],
    };
    const plan = [entry(ALL_COURSES[0], 1)]; // 10/20 EC, MM2 still fits later periods
    const r = computePacingTier({ plan, rulesConfig: rules, allCourses: ALL_COURSES, periodCount: 4 });
    expect(r.tier).toBe("watch");
    expect(r.reasons.some((x) => x.code === "category_behind")).toBe(true);
  });
});

describe("resolveRosterMode", () => {
  it("defaults to submitted when unset", () => {
    expect(resolveRosterMode({})).toBe(ROSTER_MODES.SUBMITTED);
    expect(resolveRosterMode(undefined)).toBe(ROSTER_MODES.SUBMITTED);
  });

  it("defaults to submitted on an unknown value (never crashes on bad config)", () => {
    expect(resolveRosterMode({ advisorRosterMode: "everyone" })).toBe(ROSTER_MODES.SUBMITTED);
  });

  it("returns the configured mode when valid", () => {
    expect(resolveRosterMode({ advisorRosterMode: "all_plans" })).toBe(ROSTER_MODES.ALL_PLANS);
    expect(resolveRosterMode({ advisorRosterMode: "opt_in" })).toBe(ROSTER_MODES.OPT_IN);
  });
});

describe("the plan owner's intake offset", () => {
  // offset=2 on a 4-period cycle (TU Delft spring): catalogueSlotOf maps
  // student period 1→slot 3, 2→4, 3→1, 4→2. So a course offered only in
  // catalogue slot 1 is reachable at student period 3 for a spring student,
  // and only at period 1 for an autumn one.
  const SLOT1_ONLY = course("SLOT1", 40, "mastermodule", [1]);
  // lastOccupied = 2, so a fill needs a period of 3 or 4.
  const plan = [entry(ALL_COURSES[0], 1), entry(ALL_COURSES[1], 2)];
  // SLOT1_ONLY is the ONLY candidate: ALL_COURSES[0] is also a mastermodule
  // offered in slot 3, which fills the deficit at either offset and would hide
  // the difference. And only one category minimum — RULES also requires 30 EC
  // of thesis, for which no candidate exists at all, so that deficit is
  // unfillable at every offset and would swamp the reason codes below.
  const all = [SLOT1_ONLY];
  const RULES_MM = { ...RULES, categoryMinimums: [RULES.categoryMinimums[0]] };

  it("decides category fillability in the owner's columns, not period 1's", () => {
    const autumn = computeCategoryDeficits({ plan, rulesConfig: RULES_MM, allCourses: all, periodCount: 4 });
    const springer = computeCategoryDeficits({
      plan,
      rulesConfig: RULES_MM,
      allCourses: all,
      periodCount: 4,
      offset: 2,
    });
    const mm = (d) => d.find((x) => x.category === "mastermodule");
    // Same 40 EC short either way — but only the spring student can still fill it.
    expect(mm(autumn).deficit).toBe(40);
    expect(mm(springer).deficit).toBe(40);
    expect(mm(autumn).fillable).toBe(false);
    expect(mm(springer).fillable).toBe(true);
  });

  it("carries that through to the roster tier", () => {
    // An unfillable category deficit is at_risk; a fillable one is only watch.
    const autumn = computePacingTier({ plan, rulesConfig: RULES_MM, allCourses: all, periodCount: 4 });
    const springer = computePacingTier({ plan, rulesConfig: RULES_MM, allCourses: all, periodCount: 4, offset: 2 });
    expect(autumn.reasons.some((r) => r.code === "category_unfillable")).toBe(true);
    expect(springer.reasons.some((r) => r.code === "category_unfillable")).toBe(false);
    // Not asserting "category_behind" appears instead: this plan is 100 EC
    // short over 2 remaining periods, so computeCatchUpRate is red and the
    // tier is at_risk either way — and category_behind is only pushed inside
    // the watch branch. The offset changes which reason fires, not the tier.
  });

  it("is byte-identical when the offset is omitted and when it is 0", () => {
    const omitted = computePacingTier({ plan, rulesConfig: RULES_MM, allCourses: all, periodCount: 4 });
    const zero = computePacingTier({ plan, rulesConfig: RULES_MM, allCourses: all, periodCount: 4, offset: 0 });
    expect(omitted).toEqual(zero);
  });
});

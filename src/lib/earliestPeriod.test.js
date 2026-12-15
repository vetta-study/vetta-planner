// IDE pilot spec S6 (docs/plans/2026-09-23-ide-tenant.md): a graduation
// project carries earliestPeriod 7 and lands in Y2 Q3-Q4.
import { describe, expect, it } from "vitest";
import { mkCompulsoryEntry, mkPlanEntry } from "./planHelpers.js";
import { allowedPeriods } from "./planStructure.js";
import { runValidation } from "./validation.js";

const GRAD = {
  code: "IDEM1001",
  name: "Graduation Project DfI",
  ec: 30,
  quarters: [1, 2, 3, 4],
  span: 2,
  type: "core",
  tracks: ["DFI"],
  category: "thesis",
  earliestPeriod: 7,
};

describe("allowedPeriods with earliestPeriod", () => {
  it("allows only period 7 at n=8, at offset 0 and at offset 2", () => {
    expect(allowedPeriods(GRAD, 8)).toEqual([7]);
    expect(allowedPeriods(GRAD, 8, 4, 2)).toEqual([7]);
  });

  it("allows nothing when the plan is too short", () => {
    expect(allowedPeriods(GRAD, 4)).toEqual([]);
  });

  it("zero change: a course without earliestPeriod keeps every period", () => {
    const { earliestPeriod, ...plain } = GRAD;
    expect(earliestPeriod).toBe(7);
    expect(allowedPeriods(plain, 8)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(allowedPeriods({ quarters: [2], span: 1 }, 8)).toEqual([2, 6]);
  });
});

describe("mkCompulsoryEntry with earliestPeriod", () => {
  it("seeds the graduation project at period 7 on an 8-period plan", () => {
    expect(mkCompulsoryEntry(GRAD, 8, 0).assignedQ).toBe(7);
  });

  it("falls back to the last period the span fits in when n < 8", () => {
    expect(mkCompulsoryEntry(GRAD, 4, 0).assignedQ).toBe(3);
    expect(mkCompulsoryEntry(GRAD, 6, 0).assignedQ).toBe(5);
  });

  it("zero change: a thesis without earliestPeriod still takes its last catalogue slot at offset 0", () => {
    const { earliestPeriod, ...tumThesis } = GRAD;
    expect(earliestPeriod).toBe(7);
    expect(mkCompulsoryEntry(tumThesis, 8, 0).assignedQ).toBe(4);
    expect(mkCompulsoryEntry({ ...tumThesis, quarters: [4], span: 1 }, 4, 0).assignedQ).toBe(4);
  });
});

describe("placement_out_of_range for a graduation project placed too early", () => {
  it("flags period 3", () => {
    const res = runValidation([{ course: GRAD, assignedQ: 3 }], {}, [], new Set(), 8, 0);
    const f = res.findings.find((x) => x.type === "placement_out_of_range");
    expect(f.items).toEqual([expect.objectContaining({ code: "IDEM1001", assignedQ: 3 })]);
  });

  it("does not flag period 7", () => {
    const res = runValidation([{ course: GRAD, assignedQ: 7 }], {}, [], new Set(), 8, 0);
    expect(res.findings.some((x) => x.type === "placement_out_of_range")).toBe(false);
  });

  it("flags period 6 (one before earliest) and carries earliestPeriod: 7 on the item", () => {
    const res = runValidation([{ course: GRAD, assignedQ: 6 }], {}, [], new Set(), 8, 0);
    const f = res.findings.find((x) => x.type === "placement_out_of_range");
    expect(f.items).toEqual([expect.objectContaining({ code: "IDEM1001", assignedQ: 6, earliestPeriod: 7 })]);
  });

  it("flags period 8 (span runs past n=8) and carries earliestPeriod: 7 on the item", () => {
    const res = runValidation([{ course: GRAD, assignedQ: 8 }], {}, [], new Set(), 8, 0);
    const f = res.findings.find((x) => x.type === "placement_out_of_range");
    expect(f.items).toEqual([expect.objectContaining({ code: "IDEM1001", assignedQ: 8, earliestPeriod: 7 })]);
  });

  it("zero change: a course without earliestPeriod (e.g. tudelft/tum) omits the field from the item", () => {
    const { earliestPeriod, ...plainThesis } = GRAD;
    // n=8, no earliestPeriod → allowed periods are [1..7] (see the plain-course
    // test above); period 8 is still out of range because the span (2) runs
    // past n, so this still exercises the finding, just without the field.
    const res = runValidation([{ course: plainThesis, assignedQ: 8 }], {}, [], new Set(), 8, 0);
    const f = res.findings.find((x) => x.type === "placement_out_of_range");
    expect(f.items).toEqual([expect.objectContaining({ code: "IDEM1001", assignedQ: 8 })]);
    expect(f.items[0]).not.toHaveProperty("earliestPeriod");
  });
});

describe("mkPlanEntry with earliestPeriod under the year layout (S3.3 + S6)", () => {
  const IDE = { yearAware: true, periodsPerYear: 4, periodCount: 8 };
  it("a Browse-added graduation project lands at period 7 from either year tab", () => {
    expect(mkPlanEntry(GRAD, { ...IDE, activeYear: 1 }).assignedQ).toBe(7);
    expect(mkPlanEntry(GRAD, { ...IDE, activeYear: 2 }).assignedQ).toBe(7);
    expect(mkPlanEntry(GRAD, { ...IDE, activeYear: 1, targetQ: 1 }).assignedQ).toBe(7);
  });
});

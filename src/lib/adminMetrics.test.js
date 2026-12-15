import { describe, expect, it } from "vitest";
import { ADMIN_COHORT_FILTERS, blockedStudentsCopy, cohortFilterFormula } from "./adminMetrics.js";

describe("cohortFilterFormula", () => {
  const blocked = ADMIN_COHORT_FILTERS.find((f) => f.id === "blocked");

  it("names the PPD band on the Blocked filter only when the tenant has one", () => {
    expect(cohortFilterFormula(blocked, false)).not.toMatch(/PPD/);
    expect(cohortFilterFormula(blocked, undefined)).not.toMatch(/PPD/);
    expect(cohortFilterFormula(blocked, true)).toContain("credit range, PPD band, category ranges");
  });

  it("leaves every other filter's line untouched", () => {
    for (const f of ADMIN_COHORT_FILTERS.filter((x) => x.id !== "blocked")) {
      expect(cohortFilterFormula(f, true)).toBe(f.formula);
    }
  });
});

describe("blockedStudentsCopy", () => {
  it("never mentions the PPD band for a tenant without one", () => {
    const { caption, formula } = blockedStudentsCopy(false);
    expect(caption).not.toMatch(/PPD/);
    expect(formula).not.toMatch(/PPD/);
    expect(blockedStudentsCopy(undefined)).toEqual({ caption, formula });
  });

  it("names the PPD band in the formula when the tenant has one", () => {
    const { caption, formula } = blockedStudentsCopy(true);
    expect(caption).toBe(blockedStudentsCopy(false).caption);
    expect(formula).toContain("above the hard maximum, outside the PPD band, or outside a category");
  });
});

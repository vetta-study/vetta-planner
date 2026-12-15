import { describe, expect, it } from "vitest";
import { academicYearLabel } from "../academicYear.js";
import { guideAcademicYear } from "./academicYear.js";

describe("guideAcademicYear", () => {
  it("the tenant's configured year wins", () => {
    expect(guideAcademicYear({ studyguide: { academicYear: "2026-27" } }, new Date(2030, 0, 1))).toBe("2026-27");
  });

  it("an invalid configured value is ignored", () => {
    const jan = new Date(2027, 0, 15);
    for (const bad of ["2026/27", "2026-2027", "26-27", 2026, null]) {
      expect(guideAcademicYear({ studyguide: { academicYear: bad } }, jan)).toBe("2026-27");
    }
    expect(guideAcademicYear(undefined, jan)).toBe("2026-27");
  });

  it("the clock rule turns in September", () => {
    expect(guideAcademicYear({}, new Date(2026, 7, 31))).toBe("2025-26");
    expect(guideAcademicYear({}, new Date(2026, 8, 1))).toBe("2026-27");
  });
});

describe("academicYearLabel (shared with the planner)", () => {
  it("keeps the planner's long format by default", () => {
    expect(academicYearLabel(new Date(2026, 9, 1))).toBe("2026-2027");
    expect(academicYearLabel(new Date(2026, 9, 1), { short: true })).toBe("2026-27");
  });
});

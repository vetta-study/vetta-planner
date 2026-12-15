import { describe, expect, it } from "vitest";
import { activeTabFor, adminSectionFor, adminSubPath, visibleTabs } from "./adminNav.js";

describe("adminNav", () => {
  it("reads the sub-path after /admin/:slug", () => {
    expect(adminSubPath("/admin/tum")).toBe("");
    expect(adminSubPath("/admin/tum/")).toBe("");
    expect(adminSubPath("/admin/tum/students/review/p1")).toBe("students/review/p1");
    expect(adminSubPath("/tum")).toBe("");
  });

  it("maps a sub-path to its section", () => {
    expect(adminSectionFor("").id).toBe("overview");
    expect(adminSectionFor("students/review/p1").id).toBe("students");
    expect(adminSectionFor("settings/catalogue").id).toBe("settings");
    // Prefix match is per segment: "coursesx" is not Courses.
    expect(adminSectionFor("coursesx")).toBeNull();
  });

  it("picks the longest matching tab and honours hideSubmit", () => {
    const students = adminSectionFor("students");
    expect(activeTabFor(visibleTabs(students), "students/review/p1").label).toBe("Review queue");
    expect(activeTabFor(visibleTabs(students), "students").label).toBe("Cohort");
    expect(visibleTabs(students, { hideSubmit: true }).map((t) => t.label)).toEqual(["Cohort"]);
    const flagged = visibleTabs(students, { featureFlags: { advisorRecovery: true } });
    expect(flagged.map((t) => t.label)).toEqual(["Cohort", "Review queue", "At risk"]);
    expect(activeTabFor(flagged, "students/at-risk").label).toBe("At risk");
  });
});

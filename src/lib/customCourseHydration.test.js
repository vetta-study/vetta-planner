import { describe, expect, it } from "vitest";
import { customEntryFromServerRow } from "./customCourseHydration.js";

// Value: protects=custom courses survive sign-in hydration on a fresh device;
// fails_when=the helper returns null for a well-formed custom row or changes
// the entry shape usePlanSync's customFields reads; why_new=no test loaded a
// custom course from the server before; seam=none; no_claim=App.jsx wiring
// (the hydration effect is exercised live, not here).
describe("customEntryFromServerRow", () => {
  const row = {
    courseCode: "QA9999",
    variant: "A",
    assignedQ: 2,
    displayType: "custom",
    customName: "QA Custom Test Course",
    customEc: 5,
    customLink: "https://example.org/x",
    customSpan: 2,
    // what api/_lib/enrichPlanCourses.js adds on top of the row
    code: "QA9999",
    name: "QA Custom Test Course",
    ec: 5,
    span: 2,
  };

  it("rebuilds the shape CustomCourseDialog hands to onAddCustom", () => {
    const e = customEntryFromServerRow(row);
    expect(e).toMatchObject({ assignedQ: 2, displayType: "custom", compulsory: false });
    expect(e.course).toMatchObject({
      code: "QA9999",
      name: "QA Custom Test Course",
      ec: 5,
      quarters: [2],
      span: 2,
      type: "custom",
      category: "custom",
      tags: ["custom"],
      customLink: "https://example.org/x",
    });
  });

  it("round-trips through the fields the next save sends", () => {
    const e = customEntryFromServerRow(row);
    // mirrors customFields() in usePlanSync.js
    expect({
      customName: e.course.name,
      customEc: e.course.ec,
      customLink: e.course.customLink || null,
      customSpan: e.course.span || 1,
    }).toEqual({
      customName: "QA Custom Test Course",
      customEc: 5,
      customLink: "https://example.org/x",
      customSpan: 2,
    });
  });

  it("drops an unsafe link and defaults span", () => {
    const e = customEntryFromServerRow({
      ...row,
      customLink: "javascript:alert(1)",
      customSpan: undefined,
      span: undefined,
    });
    expect(e.course.customLink).toBe("");
    expect(e.course.span).toBe(1);
  });

  it("returns null for a row that is not a custom course", () => {
    expect(customEntryFromServerRow({ courseCode: "MW0007", assignedQ: 1, displayType: "elective" })).toBeNull();
    expect(customEntryFromServerRow(null)).toBeNull();
  });
});

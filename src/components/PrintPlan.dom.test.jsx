// @vitest-environment jsdom
// IDE pilot spec S3.4 (docs/plans/2026-09-23-ide-tenant.md): the PDF sheet
// under the year layout prints one block per year, four slot-labelled
// columns each, with TU Delft's own four-column `p-grid`. TU Delft and the
// TUM multi-semester sheet render as today. Real tenantFlags, hydrated per
// case; the IDE tenant is an inline fixture (8 periods, 4 per year).
import { cleanup, render, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { hydrateTenantConfig } from "../lib/tenantFlags.js";
import { PrintPlan } from "./PrintPlan.jsx";

afterEach(cleanup);

const GRAD = { code: "GRAD", name: "Graduation project", ec: 30, quarters: [1, 2, 3, 4], span: 2, category: "thesis" };
const EL = { code: "EL", name: "Faculty elective", ec: 5, quarters: [1], span: 1, category: "elective" };

function renderSheet(props) {
  const plan = props.plan;
  return render(
    <PrintPlan
      tenantName="Fixture"
      academicYearLabel={() => "2026/27"}
      _trackProfileLabel="Integrated Product Design"
      exportGateState={{ status: "ok" }}
      displayPlan={plan}
      intakeOffset={0}
      liveValidation={{ findings: [] }}
      totEC={plan.reduce((s, p) => s + p.course.ec, 0)}
      tumY1EC={0}
      tumY2EC={0}
      {...props}
    />
  );
}

const sheet = (container) => container.querySelector("#print-plan");
const headings = (container) =>
  Array.from(sheet(container).querySelectorAll(".p-year-heading")).map((el) => el.textContent);
const qLabels = (container) => Array.from(sheet(container).querySelectorAll(".p-qlabel")).map((el) => el.textContent);

describe("PrintPlan — year layout", () => {
  it("prints 2 year blocks of 4 slot-labelled columns in the four-column grid", () => {
    hydrateTenantConfig({
      slug: "ide-fixture",
      rulesConfig: {
        quarterLabel: "Q",
        planStructure: { modes: ["fullTime"], baseCount: 8, customMin: 8, customMax: 8, periodsPerYear: 4 },
      },
      featureFlags: { multiSemester: true },
      displayConfig: { termScheme: { count: 4, labels: ["Sep-Nov", "Nov-Jan", "Feb-Apr", "Apr-Jun"] } },
    });
    const plan = [
      { course: EL, assignedQ: 5 },
      { course: GRAD, assignedQ: 7 },
    ];
    const { container } = renderSheet({
      plan,
      multiSemesterActive: true,
      n: 8,
      baseCount: 8,
      totalYears: 2,
      periodsPerYear: 4,
    });
    expect(headings(container)).toEqual(["Year 1", "Year 2"]);
    const grids = sheet(container).querySelectorAll(".p-grid");
    expect(grids).toHaveLength(2);
    grids.forEach((g) => {
      expect(g.className).toBe("p-grid");
      expect(g.querySelectorAll(".p-qcard")).toHaveLength(4);
    });
    expect(qLabels(container).slice(4)).toEqual([
      "Q1 · Sep-Nov · 5.0 EC",
      "Q2 · Nov-Jan · 0.0 EC",
      "Q3 · Feb-Apr · 15.0 EC",
      "Q4 · Apr-Jun · 15.0 EC",
    ]);
    expect(within(grids[1]).getByText("Graduation project")).toBeTruthy();
    // n === baseCount: no advisory line on the sheet.
    expect(sheet(container).textContent).not.toMatch(/Advisory plan/);
  });

  it("zero change: TU Delft prints its one-year four-column sheet", () => {
    hydrateTenantConfig({ slug: "tudelft", rulesConfig: {}, featureFlags: {}, displayConfig: {} });
    const { container } = renderSheet({
      plan: [{ course: EL, assignedQ: 1 }],
      multiSemesterActive: false,
      n: 4,
      totalYears: 2,
      periodsPerYear: 2,
    });
    expect(headings(container)[0]).toBe("Year 1: Courses");
    expect(sheet(container).querySelector(".p-grid").className).toBe("p-grid");
    expect(qLabels(container)[0]).toBe("Q1 · Sep-Nov · 5.0 EC");
  });

  it("zero change: tum-sandbox multi-semester keeps two-column semester blocks and the advisory line at n>4", () => {
    hydrateTenantConfig({
      slug: "tum-sandbox",
      rulesConfig: { planStructure: { modes: ["fullTime", "partTime", "custom"], baseCount: 4 } },
      featureFlags: { multiSemester: true },
      displayConfig: {},
    });
    const { container } = renderSheet({
      plan: [{ course: EL, assignedQ: 5 }],
      multiSemesterActive: true,
      n: 8,
      baseCount: 4,
      totalYears: 4,
      periodsPerYear: 2,
    });
    expect(headings(container)).toEqual(["Year 1", "Year 2", "Year 3", "Year 4"]);
    sheet(container)
      .querySelectorAll(".p-grid")
      .forEach((g) => {
        expect(g.className).toBe("p-grid p-grid-sem");
      });
    expect(qLabels(container)[4]).toBe("WS (Sem 5) · 5.0 EC");
    expect(sheet(container).textContent).toMatch(/Advisory plan/);
  });
});

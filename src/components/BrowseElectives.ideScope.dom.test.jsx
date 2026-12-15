// @vitest-environment jsdom
//
// IDE pilot spec S4.1 (docs/plans/2026-09-23-ide-tenant.md): the "What I still
// need" gaps are computed from rules scoped to the student's track, so a DfI
// student is never told to take IPD theme courses.
//
// The gap rows themselves only render categories Browse can filter on, so the
// assertion is on the rules handed to computePlanConstraints — the one input
// this change controls.
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BrowseElectives } from "./BrowseElectives.jsx";

vi.mock("../lib/track.js", () => ({ trackEvent: vi.fn() }));

const tenantState = vi.hoisted(() => ({ rulesConfig: {} }));
vi.mock("../lib/tenantFlags.js", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    get _hydratedRulesConfig() {
      return tenantState.rulesConfig;
    },
  };
});

const constraintsSpy = vi.hoisted(() => ({ calls: [] }));
vi.mock("../lib/validation.js", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    computePlanConstraints: (...args) => {
      constraintsSpy.calls.push(args[1]);
      return actual.computePlanConstraints(...args);
    },
  };
});

const IDE_RULES = {
  minTotalEC: 120,
  categoryMinimums: [
    { category: "theme_ipd", label: "IPD theme courses (choose 3)", min: 15, tracks: ["IPD"] },
    { category: "theme_dfi", label: "DfI theme courses (choose 3)", min: 15, tracks: ["DFI"] },
    { category: "thesis", label: "Graduation project", min: 30, max: 30 },
  ],
};

const COURSES = [
  { code: "IDEM2211", name: "IPD theme", ec: 5, category: "theme_ipd", quarters: [3], type: "elective", tracks: [] },
  { code: "IDEM1211", name: "DfI theme", ec: 5, category: "theme_dfi", quarters: [3], type: "elective", tracks: [] },
];

function renderPanel(track, rules) {
  tenantState.rulesConfig = rules;
  constraintsSpy.calls = [];
  render(
    <BrowseElectives
      courses={COURSES}
      plan={[]}
      filterProfile={false}
      onFilterProfileToggle={() => {}}
      track={track}
      profile=""
      _isTUDelft={false}
      _isTUM={false}
      onAdd={() => {}}
    />
  );
  return constraintsSpy.calls.at(-1);
}

afterEach(() => {
  cleanup();
  tenantState.rulesConfig = {};
});

describe("BrowseElectives — track-scoped gaps (IDE S4.1)", () => {
  it("a DfI student's gaps come from the DfI minimum, never the IPD one", () => {
    const rules = renderPanel("DFI", IDE_RULES);
    expect(rules.categoryMinimums.map((r) => r.category)).toEqual(["theme_dfi", "thesis"]);
    expect(rules.trackCode).toBe("DFI");
  });

  it("an IPD student's gaps come from the IPD minimum", () => {
    const rules = renderPanel("IPD", IDE_RULES);
    expect(rules.categoryMinimums.map((r) => r.category)).toEqual(["theme_ipd", "thesis"]);
  });

  it("zero change: rules that name no tracks reach computePlanConstraints as the same object", () => {
    const unscoped = { categoryMinimums: [{ category: "mastermodule", min: 30 }] };
    expect(renderPanel("AERO", unscoped)).toBe(unscoped);
  });
});

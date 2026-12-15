// @vitest-environment jsdom
// IDE pilot spec S3.3 (docs/plans/2026-09-23-ide-tenant.md): addToPlan places
// year-aware under the year layout — an AI accept keeps the server's period,
// a Browse add lands in the year tab the student is on. Hydrates the REAL
// tenantFlags module with an inline IDE-shaped fixture (8 periods, 4 per
// year, not TUM); the TU Delft case pins zero change.
import { act, cleanup, render } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GENERIC_RULES_DEFAULTS } from "../lib/rulesDefaults.js";
import { hydrateTenantConfig } from "../lib/tenantFlags.js";
import { usePlanEdits } from "./usePlanEdits.js";

vi.mock("../lib/track.js", () => ({ trackEvent: () => {} }));

const IDE_TENANT = {
  slug: "ide-fixture",
  rulesConfig: {
    quarterLabel: "Q",
    planStructure: { modes: ["fullTime"], baseCount: 8, customMin: 8, customMax: 8, periodsPerYear: 4 },
  },
  featureFlags: { multiSemester: true },
  displayConfig: {},
};

const elective = { code: "EL1", name: "Elective", ec: 5, category: "elective", quarters: [2], span: 1 };

let api;
let state;
function Harness({ yv, n, periodsPerYear, aiTargetQ }) {
  const [planA, setPlanA] = useState([]);
  state = { planA };
  api = usePlanEdits({
    plan: planA,
    setPlan: setPlanA,
    planA,
    setPlanA,
    planB: null,
    setPlanB: () => {},
    activePlan: "A",
    yv,
    yvB: 1,
    n,
    intakeOffset: 0,
    effectiveSplitCodes: [],
    getRulesConfig: () => ({ ...GENERIC_RULES_DEFAULTS, minTotalEC: 0 }),
    completedCredits: [],
    completedCodes: new Set(),
    aiRemoveSug: [],
    setAiRemoveSug: () => {},
    setAiNotice: () => {},
    aiPromptVersion: null,
    aiQuality: {},
    aiProvenance: {},
    aiTargetQ: aiTargetQ || {},
    setAiSug: () => {},
    setAiMoveSug: () => {},
    reconcileAfterAccept: () => {},
    confirmRemove: null,
    setConfirmRemove: () => {},
    splitCourseCodes: [],
    setSplitCourseCodes: () => {},
    periodCount: n,
    setPeriodCount: () => {},
    structureMode: "fullTime",
    setYv: () => {},
    periodsPerYear,
    hasRemoteId: false,
    commitPlanChange: () => Promise.resolve({ ok: true }),
    setToast: () => {},
    setRefinePrompt: () => {},
    setRestructureOpen: () => {},
  });
  return null;
}

afterEach(() => cleanup());

describe("addToPlan under the year layout", () => {
  it("an ai_accepted add with target period 6 lands at 6", () => {
    hydrateTenantConfig(IDE_TENANT);
    render(<Harness yv={1} n={8} periodsPerYear={4} aiTargetQ={{ EL1: 6 }} />);
    act(() => api.acceptSuggestion(elective, "browse"));
    expect(state.planA.map((p) => p.assignedQ)).toEqual([6]);
  });

  it("a Browse add of a slot-2 course from the Year 2 tab lands at period 6", () => {
    hydrateTenantConfig(IDE_TENANT);
    let result;
    render(<Harness yv={2} n={8} periodsPerYear={4} />);
    act(() => {
      result = api.addToPlan(elective, "browse", 2);
    });
    expect(state.planA.map((p) => p.assignedQ)).toEqual([6]);
    // The Browse confirmation reads the REAL period back.
    expect(result.period).toBe(6);
  });

  it("zero change: TU Delft (no year layout) drops a period-6 AI target to the catalogue slot", () => {
    hydrateTenantConfig({ slug: "tudelft", rulesConfig: {}, featureFlags: {}, displayConfig: {} });
    render(<Harness yv={1} n={4} periodsPerYear={2} aiTargetQ={{ EL1: 6 }} />);
    act(() => api.acceptSuggestion(elective, "browse"));
    expect(state.planA.map((p) => p.assignedQ)).toEqual([2]);
  });
});

// Browse fit (browse-relevance spec §6.2): the preview must be the very entry
// the real add creates, or a card's "Sem 2 would be 36 EC" talks about a
// semester the course never lands in.
describe("previewAddEntry", () => {
  it("equals the entry addToPlan creates, under the year layout", () => {
    hydrateTenantConfig(IDE_TENANT);
    render(<Harness yv={2} n={8} periodsPerYear={4} />);
    const preview = api.previewAddEntry(elective, 2);
    act(() => {
      api.addToPlan(elective, "browse", 2);
    });
    expect(state.planA[0]).toEqual(preview);
  });

  it("equals the entry addToPlan creates for TUM with the Year 2 tab (preferQ3)", () => {
    hydrateTenantConfig({ slug: "tum", rulesConfig: {}, featureFlags: {}, displayConfig: {} });
    const tumCourse = { code: "TM1", name: "TUM course", ec: 5, category: "mastermodule", quarters: [1, 3], span: 1 };
    render(<Harness yv={2} n={4} periodsPerYear={2} />);
    const preview = api.previewAddEntry(tumCourse, undefined);
    act(() => {
      api.addToPlan(tumCourse, "browse", undefined);
    });
    expect(state.planA[0]).toEqual(preview);
    expect(preview.assignedQ).toBe(3);
  });
});

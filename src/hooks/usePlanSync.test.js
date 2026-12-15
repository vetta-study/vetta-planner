// Multi-semester structure (docs/archive/multi-semester-structure-plan.md §2/§6,
// Lane C). No usePlanSync.test.js existed before this task; a full
// renderHook harness for the whole hook (debounce timing, network mocking,
// React effect assertions) is a much larger lift than this batch's scope —
// same call made in src/hooks/usePlanAI.test.js's header comment. This file
// covers the two pure, exported helpers that carry the actual new logic:
// `shouldGateCreation` (the plan-creation race guard) and
// `structureStateExtras` (the additive state-serialization shape). A fuller
// hook-level test suite (debounce, commitPlanChange's network round-trip,
// the onSyncRejected callback) landed afterward as
// src/hooks/usePlanSync.dom.test.jsx.
import { describe, expect, it } from "vitest";
import { payloadSignature, shouldGateCreation, structureStateExtras } from "./usePlanSync.js";

describe("shouldGateCreation", () => {
  it("never gates once a remote plan already exists (updates always proceed)", () => {
    expect(shouldGateCreation(true, true, true)).toBe(false);
    expect(shouldGateCreation(true, true, undefined)).toBe(false);
    expect(shouldGateCreation(true, false, true)).toBe(false);
  });

  it("never gates a flag-OFF tenant, even with a structure choice nominally pending", () => {
    expect(shouldGateCreation(false, false, true)).toBe(false);
    expect(shouldGateCreation(false, undefined, true)).toBe(false);
  });

  it("gates the FIRST create for a flag-ON tenant while the picker's choice is pending", () => {
    expect(shouldGateCreation(false, true, true)).toBe(true);
  });

  it("stops gating once the choice is no longer pending (chosen, or picker cannot show)", () => {
    // False covers BOTH resolutions: the student picked a structureMode, or
    // the plan is non-empty so StructurePicker can never render — the
    // pre-existing-populated-plan case that a structureMode-null gate would
    // have deadlocked into never syncing.
    expect(shouldGateCreation(false, true, false)).toBe(false);
    expect(shouldGateCreation(false, true, null)).toBe(false);
    expect(shouldGateCreation(false, true, undefined)).toBe(false);
  });
});

describe("structureStateExtras", () => {
  it("omits every field entirely when nothing is resolved yet (round-trips a plain {yv, filterProfile} state)", () => {
    expect(structureStateExtras(undefined, undefined, undefined)).toEqual({});
    expect(structureStateExtras(null, null, [])).toEqual({});
  });

  it("includes periodCount whenever it is a resolved (non-null) value, including 0-ish edge cases", () => {
    expect(structureStateExtras(4, null, null)).toEqual({ periodCount: 4 });
    expect(structureStateExtras(8, null, null)).toEqual({ periodCount: 8 });
  });

  it("includes structureMode only when truthy", () => {
    expect(structureStateExtras(null, "partTime", null)).toEqual({ structureMode: "partTime" });
    expect(structureStateExtras(null, "", null)).toEqual({});
  });

  it("includes splitCourseCodes only when a non-empty array", () => {
    expect(structureStateExtras(null, null, ["AE5061"])).toEqual({ splitCourseCodes: ["AE5061"] });
    expect(structureStateExtras(null, null, [])).toEqual({});
    expect(structureStateExtras(null, null, "not-an-array")).toEqual({});
  });

  it("combines all three when fully resolved", () => {
    expect(structureStateExtras(8, "partTime", ["AE5061"])).toEqual({
      periodCount: 8,
      structureMode: "partTime",
      splitCourseCodes: ["AE5061"],
    });
  });
});

describe("payloadSignature", () => {
  it("ignores the row id and nothing else", () => {
    const a = { id: 1, tenant: "tum", courses: [{ courseCode: "X", assignedQ: 1 }] };
    expect(payloadSignature(a)).toBe(payloadSignature({ ...a, id: 2 }));
    expect(payloadSignature(a)).not.toBe(payloadSignature({ ...a, courses: [] }));
    expect(payloadSignature(null)).toBe("");
  });
});

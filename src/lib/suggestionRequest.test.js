// Tests for the request-building seam extracted out of usePlanAI's _askAIStart.
// These paths decide what the model is allowed to see (eligibility gate,
// light-quarter scoping, category scoping) and what the response side compares
// against (planRequestSignature) — previously only reachable by rendering the
// hook and stubbing the transport.
//
// Run with: npx vitest run src/lib/suggestionRequest.test.js

import { describe, expect, it } from "vitest";
import { catalogueSlotOf } from "./planStructure.js";
import { GENERIC_RULES_DEFAULTS } from "./rulesDefaults.js";
import { buildSuggestionRequest, planRequestSignature } from "./suggestionRequest.js";

function course(code, over = {}) {
  return {
    code,
    name: code,
    ec: 5,
    quarters: [1],
    type: "elective",
    category: "elective",
    prereqs: [],
    tags: [],
    ...over,
  };
}
function entry(c, q) {
  return { course: c, assignedQ: q ?? c.quarters[0], displayType: c.type };
}
function build(over = {}) {
  return buildSuggestionRequest({
    basePlan: [],
    activeTrack: "",
    activeProfile: "",
    allCourses: [],
    tracks: {},
    rulesConfig: GENERIC_RULES_DEFAULTS,
    extra: "",
    targetCategories: [],
    intent: {},
    ...over,
  });
}

describe("buildSuggestionRequest — elective pool", () => {
  it("offers only electives that are not already in the plan", () => {
    const inPlan = course("IN1");
    const free = course("FREE1");
    const core = course("CORE1", { type: "core" });
    const req = build({ allCourses: [inPlan, free, core], basePlan: [entry(inPlan)] });
    expect(req.av.map((c) => c.code)).toEqual(["FREE1"]);
  });

  it("enforces the track axis for quarter-based tenants but not for 'Sem' tenants", () => {
    const tagged = course("T1", { tracks: ["OTHER"] });
    const quarterTenant = build({ allCourses: [tagged], activeTrack: "MINE" });
    expect(quarterTenant.eligOpts.enforceTracks).toBe(true);
    expect(quarterTenant.av).toEqual([]);

    // TUM-like: tracks[] is SPO column mapping, not a student choice.
    const semTenant = build({
      allCourses: [tagged],
      activeTrack: "MINE",
      rulesConfig: { ...GENERIC_RULES_DEFAULTS, quarterLabel: "Sem" },
    });
    expect(semTenant.eligOpts.enforceTracks).toBe(false);
    expect(semTenant.av.map((c) => c.code)).toEqual(["T1"]);
  });
});

describe("buildSuggestionRequest — light-quarter scoping", () => {
  // Q1 is filled past the 12 EC generic default; Q2 stays light.
  const filled = [entry(course("F1", { ec: 15 }), 1)];
  const q1Only = course("Q1ONLY", { quarters: [1] });
  const q2Only = course("Q2ONLY", { quarters: [2] });

  it("hides courses that can only fill an already-full quarter", () => {
    const req = build({ allCourses: [q1Only, q2Only], basePlan: filled });
    expect(req.lightQNums).not.toContain(1);
    expect(req.avFiltered.map((c) => c.code)).toEqual(["Q2ONLY"]);
  });

  it("keeps the full pool when the student asked for something specific", () => {
    const req = build({ allCourses: [q1Only, q2Only], basePlan: filled, extra: "something about turbines" });
    expect(req.avFiltered.map((c) => c.code)).toEqual(["Q1ONLY", "Q2ONLY"]);
  });

  it("honours a tenant's single target period only once it is under its floor", () => {
    const rulesConfig = {
      ...GENERIC_RULES_DEFAULTS,
      aiHeuristics: { ...GENERIC_RULES_DEFAULTS.aiHeuristics, targetPeriod: 2, targetPeriodFloorEc: 10 },
    };
    expect(build({ rulesConfig }).lightQNums).toEqual([2]);
    // Sem 2 now clears the floor — nothing is light, so no scoping applies.
    const full = [entry(course("F2", { ec: 12, quarters: [2] }), 2)];
    expect(build({ rulesConfig, basePlan: full }).lightQNums).toEqual([]);
  });

  // F12 — lightQNums are PERIOD numbers (1..n) while course.quarters are
  // catalogue SLOTS (1..4). At n=8, a light Sem 5 must match slot-1 courses
  // via the congruence fold instead of matching nothing.
  it("n=8: a light period 5 (catalogue slot 1) keeps slot-1 courses in the pool", () => {
    // Fill periods 1-4 past the 12 EC floor so only later periods stay light.
    const filledPlan = [1, 2, 3, 4].map((q) => entry(course(`F${q}`, { ec: 15, quarters: [q] }), q));
    const req = build({
      allCourses: [q1Only, q2Only],
      basePlan: filledPlan,
      periodCount: 8,
    });
    expect(req.lightQNums).toEqual(expect.arrayContaining([5, 6]));
    expect(req.lightQNums).not.toContain(1);
    // Pre-fix this pool was EMPTY: periods 5-8 never matched quarters 1-4.
    expect(req.avFiltered.map((c) => c.code)).toEqual(["Q1ONLY", "Q2ONLY"]);
  });
});

describe("buildSuggestionRequest — category scoping", () => {
  it("narrows the pool to the targeted categories even when `extra` is set", () => {
    const wanted = course("KS1", { category: "keyskills" });
    const other = course("OT1", { category: "elective" });
    const req = build({
      allCourses: [wanted, other],
      extra: "fix my key skills",
      targetCategories: ["keyskills"],
    });
    expect(req.avFiltered.map((c) => c.code)).toEqual(["KS1"]);
  });
});

describe("buildSuggestionRequest — atEcCeiling", () => {
  // quarterOverloadEC as in scripts/catalogues/tum.config.json: the default 19
  // would flag every 30 EC semester as overloaded.
  const TUM = {
    minTotalEC: 120,
    maxTotalEC: 120,
    maxTotalECAdvice: 122,
    maxTotalECHard: 124,
    quarterLabel: "Sem",
    quarterOverloadEC: 35,
  };
  const planOf = (lastEc) => [
    entry(course("S1", { ec: 30, quarters: [1] })),
    entry(course("S2", { ec: 30, quarters: [2] })),
    entry(course("S3", { ec: 30, quarters: [3] })),
    entry(course("S4", { ec: lastEc, quarters: [4] })),
  ];

  it("is true for a TUM plan at 123 EC (advice ceiling 122, hard cap 124)", () => {
    expect(build({ basePlan: planOf(33), rulesConfig: TUM }).atEcCeiling).toBe(true);
  });

  it("is false with headroom left", () => {
    expect(build({ basePlan: planOf(31), rulesConfig: TUM }).atEcCeiling).toBe(false);
  });
});

describe("buildSuggestionRequest — structured server context", () => {
  it("blanks free-text ambitions when a profession is selected, and keeps them otherwise", () => {
    const profession = { name: "Structures engineer", desc: "d", skills: ["fem"] };
    const withProf = build({ intent: { ambitions: "raw text", profession } });
    expect(withProf.ctxIntent.ambitions).toBe("");
    expect(withProf.ctxIntent.profession).toEqual(profession);

    const withoutProf = build({ intent: { ambitions: "raw text" } });
    expect(withoutProf.ctxIntent.ambitions).toBe("raw text");
    expect(withoutProf.ctxIntent.profession).toBeNull();
  });

  it("resolves track/profile display names from the live TRACKS map", () => {
    const req = build({
      activeTrack: "AE",
      activeProfile: "P1",
      tracks: { AE: { name: "Aerospace", profiles: { P1: "Flight" } } },
    });
    expect(req.ctxIntent.trackName).toBe("Aerospace");
    expect(req.ctxIntent.profileName).toBe("Flight");
  });

  it("trims the plan payload to the fields the server prompt needs", () => {
    const c = course("C1", { description: "should not be sent" });
    const req = build({ basePlan: [entry(c, 2)] });
    expect(req.ctxPlan).toEqual([
      {
        course: {
          code: "C1",
          ec: 5,
          quarters: [1],
          span: undefined,
          category: "elective",
          type: "elective",
          prereqs: [],
        },
        assignedQ: 2,
        displayType: "elective",
      },
    ]);
  });

  // The server can look every other entry up in the tenant `courses` table; a
  // custom course exists nowhere but this payload, so the trim above must not
  // take its name and EC with it — see api/_lib/customCourse.js.
  it("carries a custom course's own name, EC and span through the trim", () => {
    const c = course("XX9999", { name: "Thermodynamics", ec: 5, span: 1, type: "custom", category: "custom" });
    const req = build({ basePlan: [{ course: c, assignedQ: 1, displayType: "custom" }] });
    expect(req.ctxPlan[0]).toMatchObject({
      displayType: "custom",
      customName: "Thermodynamics",
      customEc: 5,
      customSpan: 1,
    });
  });

  it("adds no custom fields to an ordinary catalogue entry", () => {
    const req = build({ basePlan: [entry(course("C1"), 2)] });
    expect(req.ctxPlan[0]).not.toHaveProperty("customName");
  });
});

describe("planRequestSignature", () => {
  const c1 = course("C1");
  const c2 = course("C2");

  it("ignores plan ordering but not placement", () => {
    const a = planRequestSignature([entry(c1, 1), entry(c2, 2)], "T", "P");
    expect(planRequestSignature([entry(c2, 2), entry(c1, 1)], "T", "P")).toBe(a);
    expect(planRequestSignature([entry(c1, 1), entry(c2, 3)], "T", "P")).not.toBe(a);
  });

  it("ignores targetCategories ordering", () => {
    const a = planRequestSignature([], "T", "P", { targetCategories: ["b", "a"] });
    expect(planRequestSignature([], "T", "P", { targetCategories: ["a", "b"] })).toBe(a);
  });

  it("reads raw ambitions, so a selected profession does not report a phantom edit", () => {
    const profession = { name: "n", desc: "d", skills: [] };
    const sent = planRequestSignature([], "T", "P", { ambitions: "raw", profession });
    // The response side re-derives from the same raw fields — must match.
    expect(planRequestSignature([], "T", "P", { ambitions: "raw", profession })).toBe(sent);
    // …and must NOT match the prompt-shaped intent, where ambitions is blanked.
    expect(planRequestSignature([], "T", "P", { ambitions: "", profession })).not.toBe(sent);
  });

  it("changes when the student edits any tracked intent field", () => {
    const base = planRequestSignature([], "T", "P", { skills: "cad" });
    expect(planRequestSignature([], "T", "P", { skills: "cfd" })).not.toBe(base);
    expect(planRequestSignature([], "T2", "P", { skills: "cad" })).not.toBe(base);
    expect(planRequestSignature([], "T", "P", { skills: "cad", request: "more space" })).not.toBe(base);
  });
});

describe("light-period to slot mapping with an intake offset", () => {
  it("maps the student's light columns onto the calendar slots a spring student actually reaches", () => {
    // Column 1 for a spring student (offset 2) is calendar slot 3.
    expect(catalogueSlotOf(1, undefined, 2)).toBe(3);
    expect(catalogueSlotOf(3, undefined, 2)).toBe(1);
  });
});

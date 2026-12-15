import { describe, expect, it } from "vitest";
import { attachSuggestionQuality } from "./suggestionQuality.js";

describe("attachSuggestionQuality", () => {
  it("separates rule validity from recommendation quality", () => {
    const [strong, weak] = attachSuggestionQuality({
      suggestions: [{ code: "CFD" }, { code: "GEN" }],
      allCourses: [
        { code: "CFD", name: "Computational Fluid Dynamics", ec: 5, quarters: [2], tags: ["aerodynamics"] },
        { code: "GEN", name: "General Seminar", ec: 5, quarters: [1], tags: [], prereqs: ["MISSING"] },
      ],
      plan: [{ course: { code: "BUSY", ec: 18 }, assignedQ: 1 }],
      intent: { ambitions: "Aerodynamics engineer", skills: "computational fluid dynamics" },
      rulesConfig: { quarterOverloadEC: 19 },
      completedCodes: new Set(),
    });

    expect(strong.quality.label).toBe("strong_match");
    expect(strong.quality.signals).toEqual(expect.objectContaining({ scheduleFit: true, prerequisitesMet: true }));
    expect(weak.quality.label).toBe("valid_option");
    expect(weak.quality.score).toBeLessThan(strong.quality.score);
    expect(weak.quality.signals).toEqual(expect.objectContaining({ scheduleFit: false, prerequisitesMet: false }));
  });

  it("does not claim a strong personal match when the student supplied no goals", () => {
    const [result] = attachSuggestionQuality({
      suggestions: [{ code: "GEN" }],
      allCourses: [{ code: "GEN", name: "General Seminar", ec: 5, quarters: [1], prereqs: [] }],
      plan: [],
      intent: {},
      rulesConfig: {},
    });

    expect(result.quality.label).toBe("valid_option");
    expect(result.quality.signals.careerMatches).toEqual([]);
  });

  it("scores schedule fit using the verified q placement", () => {
    const [result] = attachSuggestionQuality({
      suggestions: [{ code: "GEN", q: 2 }],
      allCourses: [{ code: "GEN", name: "General Seminar", ec: 5, quarters: [1, 2], prereqs: [] }],
      plan: [{ course: { code: "BUSY", ec: 18 }, assignedQ: 1 }],
      intent: {},
      rulesConfig: { quarterOverloadEC: 19 },
    });

    expect(result.quality.signals.scheduleFit).toBe(true);
  });
});

// Fit signals for Browse cards (browse-relevance spec §6.2, P1.1). The EC math
// is whatIfAdd's (validation.whatIf.test.js); this proves the mapping to a
// card status/line and the Best-fit order, including the two invariants:
// ranking never hides a course, and a warning never outranks being reachable.
import { describe, expect, it } from "vitest";
import tumConfig from "../../../scripts/catalogues/tum.config.json";
import { mkPlanEntry } from "../planHelpers.js";
import { computeFits } from "./fit.js";

const TUM = tumConfig.rulesConfig;

function course(code, ec, { quarters = [1, 3], category = "mastermodule", tracks = [], prereqs = [] } = {}) {
  return { code, name: `${code} Course`, ec, quarters, span: 1, category, tracks, prereqs };
}
// Stands in for usePlanEdits.js previewAddEntry (TUM, Plan A, year tab 1).
const makeEntry = (c, targetQ) => mkPlanEntry(c, { isTUM: true, targetQ, periodCount: 4, offset: 0 });
function ctx(plan, extra = {}) {
  return {
    plan,
    rulesConfig: TUM,
    completedCredits: [],
    completedCodes: new Set(),
    periodCount: 4,
    offset: 0,
    makeEntry,
    ...extra,
  };
}
const placed = (c, q) => ({ ...mkPlanEntry(c, { isTUM: true }), assignedQ: q });

describe("placement — whatever the real add would do", () => {
  it("asks makeEntry with the semester filter, so the fit talks about where the course lands", () => {
    const heavy = [1, 2, 3, 4, 5, 6].map((i) => placed(course(`H${i}`, 6, { tracks: ["GESAMT"] }), 1));
    const candidate = course("P1", 5, { tracks: ["ANTRIEB"], quarters: [1, 3] });
    expect(computeFits([candidate], ctx(heavy)).get("P1").status).toBe("warn");
    expect(computeFits([candidate], ctx(heavy, { targetQ: 3 })).get("P1").status).toBe("counts");
  });
});

describe("computeFits", () => {
  it("counts: names the gap it closes and the EC left after", () => {
    const fits = computeFits([course("P1", 5, { tracks: ["ANTRIEB"] })], ctx([]));
    const fit = fits.get("P1");
    expect(fit.status).toBe("counts");
    expect(fit.lines[0]).toEqual({ kind: "counts", label: "Propulsion Systems", ec: 0 });
    expect(fit.ecClosed).toBe(5);
  });

  it("neutral: a course that closes no open requirement says nothing", () => {
    const plan = [placed(course("R1", 11, { category: "forschungspraxis", quarters: [1, 2, 3, 4] }), 2)];
    const fits = computeFits([course("K1", 3, { category: "other", quarters: [1, 2, 3, 4] })], ctx(plan));
    expect(fits.get("K1")).toEqual({ status: "neutral", lines: [], ecClosed: 0, closes: 0, gap: 0 });
  });

  it("warn: a category the add would push over its maximum reads as full", () => {
    const plan = [placed(course("R1", 11, { category: "forschungspraxis", quarters: [1, 2, 3, 4] }), 2)];
    const fit = computeFits([course("R2", 6, { category: "forschungspraxis", quarters: [1, 2, 3, 4] })], ctx(plan)).get(
      "R2"
    );
    expect(fit.status).toBe("warn");
    expect(fit.lines[0]).toEqual({ kind: "full", label: "Research practice" });
  });

  it("warn: an overloaded semester names the period and its EC after the add", () => {
    const heavy = [1, 2, 3, 4, 5, 6].map((i) => placed(course(`H${i}`, 6, { tracks: ["GESAMT"] }), 1));
    const fit = computeFits([course("P1", 5, { tracks: ["ANTRIEB"] })], ctx(heavy)).get("P1");
    expect(fit.status).toBe("warn");
    expect(fit.lines[0]).toEqual({ kind: "load", period: 1, ec: 41 });
    // It still counts toward its column, as a second line.
    expect(fit.lines.some((l) => l.kind === "counts")).toBe(true);
  });

  it("warn: a span-2 course that overloads its SECOND period gets the load line", () => {
    const heavy = [1, 2, 3, 4, 5, 6].map((i) => placed(course(`H${i}`, 6, { tracks: ["GESAMT"], quarters: [2] }), 2));
    const spanning = { ...course("S2", 10, { tracks: ["ANTRIEB"], quarters: [1] }), span: 2 };
    const fit = computeFits([spanning], ctx(heavy)).get("S2");
    expect(fit.lines.find((l) => l.kind === "load")).toMatchObject({ period: 2 });
  });

  it("warn: a missing advisory prerequisite names the course it expects", () => {
    const fit = computeFits([course("P2", 5, { tracks: ["ANTRIEB"], prereqs: ["P1"] })], ctx([])).get("P2");
    expect(fit.status).toBe("warn");
    expect(fit.lines[0]).toEqual({ kind: "prereq", codes: ["P1"] });
  });

  it("warn: going over the hard total names the total and its maximum", () => {
    const plan = Array.from({ length: 24 }, (_, i) =>
      placed(course(`T${i}`, 5, { category: "other", quarters: [1, 2, 3, 4] }), (i % 4) + 1)
    );
    const fit = computeFits([course("X", 5, { category: "other", quarters: [1, 2, 3, 4] })], ctx(plan)).get("X");
    expect(fit.lines.some((l) => l.kind === "total_high")).toBe(true);
  });

  it("covers every candidate it is given", () => {
    const list = [course("A", 5, { tracks: ["GESAMT"] }), course("B", 5, { tracks: ["FLUID"] })];
    expect([...computeFits(list, ctx([])).keys()]).toEqual(["A", "B"]);
  });
});

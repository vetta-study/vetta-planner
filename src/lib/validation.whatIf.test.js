// whatIfAdd (browse-relevance spec §6.1, P1.0): the per-candidate delta Browse's
// fit line reads. All EC math stays in validation.js (spec invariant 2), so the
// deltas here are asserted against runValidation itself: whatever the sidebar
// would show after the real add is what whatIfAdd must report.
import { describe, expect, it } from "vitest";
import tudelftConfig from "../../scripts/catalogues/tudelft.config.json";
import tumConfig from "../../scripts/catalogues/tum.config.json";
import { findNewValidationFindings, runValidation, whatIfAdd } from "./validation.js";

const TUM = tumConfig.rulesConfig;
const TUD = tudelftConfig.rulesConfig;

function course(code, ec, { quarters = [1, 3], category = "mastermodule", tracks = [], prereqs = [] } = {}) {
  return { code, name: `${code} Course`, ec, quarters, span: 1, category, tracks, prereqs };
}
function entry(c, q) {
  return { course: c, assignedQ: q, displayType: "elective", compulsory: false };
}
function summary(result) {
  return result.findings.find((f) => f.type === "ec_summary").data;
}

describe("whatIfAdd", () => {
  it("reports the column and category gaps a course closes, with EC left after", () => {
    const plan = [entry(course("A1", 5, { tracks: ["GESAMT"] }), 1)];
    const candidate = entry(course("P1", 5, { tracks: ["ANTRIEB"] }), 1);
    const out = whatIfAdd(plan, candidate, TUM);
    const column = out.reduces.find((r) => r.kind === "column");
    const category = out.reduces.find((r) => r.kind === "category");
    expect(column).toMatchObject({ key: "ANTRIEB", label: "Propulsion Systems", ecClosed: 5, ecLeftAfter: 0 });
    expect(category).toMatchObject({ key: "mastermodule", ecClosed: 5, ecLeftAfter: 50 });
    // Column first: the more specific requirement leads the card line.
    expect(out.reduces[0].kind).toBe("column");
  });

  it("caps ecClosed at what was missing", () => {
    const plan = [entry(course("P0", 3, { tracks: ["ANTRIEB"] }), 1)];
    const out = whatIfAdd(plan, entry(course("P1", 6, { tracks: ["ANTRIEB"] }), 3), TUM);
    expect(out.reduces.find((r) => r.kind === "column")).toMatchObject({ ecClosed: 2, ecLeftAfter: 0 });
  });

  it("says nothing reduces when the requirement is already met", () => {
    const plan = [entry(course("P0", 5, { tracks: ["ANTRIEB"] }), 1)];
    const out = whatIfAdd(plan, entry(course("P1", 5, { tracks: ["ANTRIEB"] }), 3), TUM);
    expect(out.reduces.find((r) => r.kind === "column")).toBeUndefined();
  });

  it("matches runValidation after the real add for every reported gap", () => {
    const plan = [
      entry(course("A1", 5, { tracks: ["GESAMT"] }), 1),
      entry(course("R1", 6, { category: "forschungspraxis", quarters: [1, 2, 3, 4] }), 2),
    ];
    const candidate = entry(course("S1", 5, { tracks: ["STRUKTUR"] }), 3);
    const out = whatIfAdd(plan, candidate, TUM);
    const after = summary(runValidation([...plan, candidate], TUM));
    for (const r of out.reduces) {
      const row =
        r.kind === "column"
          ? after.columns.find((c) => c.key === r.key)
          : after.categories.find((c) => c.category === r.key);
      expect(r.ecLeftAfter).toBe(Math.max(0, row.min - row.ec));
    }
  });

  it("names a category the add pushes over its maximum as full", () => {
    const plan = [entry(course("R1", 11, { category: "forschungspraxis", quarters: [1, 2, 3, 4] }), 2)];
    const out = whatIfAdd(
      plan,
      entry(course("R2", 6, { category: "forschungspraxis", quarters: [1, 2, 3, 4] }), 3),
      TUM
    );
    expect(out.full).toEqual([{ kind: "category", key: "forschungspraxis", label: "Research practice" }]);
    expect(out.reduces).toEqual([]);
  });

  it("returns exactly findNewValidationFindings' list (minus underload) as newFindings", () => {
    const plan = [entry(course("A1", 5, { tracks: ["GESAMT"] }), 1)];
    const candidate = entry(course("X1", 5, { tracks: ["FLUID"], prereqs: ["ZZ999"] }), 1);
    const out = whatIfAdd(plan, candidate, TUM);
    expect(out.newFindings).toEqual(
      findNewValidationFindings(plan, [...plan, candidate], TUM, [], new Set(), ["workload_underload"])
    );
  });

  it("never reports the whole-plan total as something a course closes", () => {
    const out = whatIfAdd([], entry(course("A1", 5, { tracks: ["GESAMT"] }), 1), TUM);
    expect(out.reduces.some((r) => r.kind === "total")).toBe(false);
    expect(Object.keys(out).sort()).toEqual(["full", "newFindings", "reduces"]);
  });

  it("gives the same answer with a precomputed before-result", () => {
    const plan = [entry(course("A1", 5, { tracks: ["GESAMT"] }), 1)];
    const candidate = entry(course("P1", 5, { tracks: ["ANTRIEB"] }), 1);
    const before = runValidation(plan, TUM);
    expect(whatIfAdd(plan, candidate, TUM, [], new Set(), 4, 0, before)).toEqual(whatIfAdd(plan, candidate, TUM));
  });

  it("reports an overshoot of a capped requirement as full only, never also as closing it", () => {
    const plan = [entry(course("R1", 6, { category: "forschungspraxis", quarters: [1, 2, 3, 4] }), 2)];
    const out = whatIfAdd(
      plan,
      entry(course("R2", 6, { category: "forschungspraxis", quarters: [1, 2, 3, 4] }), 3),
      TUM
    );
    expect(out.full.map((f) => f.key)).toEqual(["forschungspraxis"]);
    expect(out.reduces.find((r) => r.key === "forschungspraxis")).toBeUndefined();
  });

  it("names a module column pushed over its maximum as full", () => {
    const plan = [1, 2, 3, 4, 5, 6, 7].map((i) => entry(course(`S${i}`, 5, { tracks: ["STUDSPEZ"] }), (i % 4) + 1));
    const out = whatIfAdd(plan, entry(course("S8", 5, { tracks: ["STUDSPEZ"] }), 1), TUM);
    expect(out.full).toContainEqual({ kind: "column", key: "STUDSPEZ", label: expect.any(String) });
  });

  it("TU Delft PPD: counts toward the PPD minimum, and over the maximum reads as full", () => {
    const ppd = (code, ec) => course(code, ec, { category: "ppd", quarters: [1, 2, 3, 4] });
    const low = whatIfAdd([entry(ppd("P1", 2), 1)], entry(ppd("P2", 1), 2), TUD);
    expect(low.reduces.find((r) => r.kind === "ppd")).toMatchObject({ ecClosed: 1, ecLeftAfter: 1, gapBefore: 2 });
    const high = whatIfAdd([entry(ppd("P1", 12), 1)], entry(ppd("P2", 1), 2), TUD);
    expect(high.full).toEqual([{ kind: "ppd", key: "ppd", label: "PPD" }]);
  });

  it("passes completed credits and the intake offset through to both validations", () => {
    const done = [course("D1", 3, { tracks: ["ANTRIEB"] })];
    const out = whatIfAdd([], entry(course("P1", 5, { tracks: ["ANTRIEB"] }), 1), TUM, done, new Set(["D1"]), 4, 2);
    expect(out.reduces.find((r) => r.kind === "column")).toMatchObject({ ecClosed: 2, ecLeftAfter: 0, gapBefore: 2 });
    const after = summary(
      runValidation([entry(course("P1", 5, { tracks: ["ANTRIEB"] }), 1)], TUM, done, new Set(["D1"]), 4, 2)
    );
    expect(after.columns.find((c) => c.key === "ANTRIEB").ec).toBe(8);
  });

  it("rounds to one decimal like the sidebar's requirement rows", () => {
    const third = course("F1", 10 / 3, { tracks: ["ANTRIEB"] });
    const out = whatIfAdd([], entry(third, 1), TUM);
    const column = out.reduces.find((r) => r.kind === "column");
    expect(column.ecClosed).toBe(3.3);
    expect(column.ecLeftAfter).toBe(1.7);
  });
});

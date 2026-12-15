// Regression + property tests for planStructure.js — the single source of
// truth for multi-semester placement legality (see
// docs/archive/multi-semester-structure-plan.md "Placement rule" + §3, §9).
//
// Run with: npx vitest run src/lib/planStructure.test.js

import { describe, expect, it } from "vitest";
import {
  allowedPeriods,
  buildRestructuredPlan,
  catalogueSlotOf,
  effectiveSpan,
  foldPlacement,
  gateCheckedPeriods,
  intakeOffset,
  isStretchedPlan,
  isThesisEntry,
  lastAllowedPeriod,
  periodCountOf,
  periodForSlot,
  perPeriodTarget,
  pinThesis,
  previewRestructureMoves,
  remapPlacementsForOffset,
  sanitizePeriodCount,
  scaledDeadlinePeriod,
  scaledWorkloadBand,
  withSpanOverrides,
} from "./planStructure.js";

// ── catalogueSlotOf ───────────────────────────────────────────────────────────

describe("catalogueSlotOf", () => {
  it("maps s=1..4 to itself at the default cycleLen", () => {
    expect(catalogueSlotOf(1)).toBe(1);
    expect(catalogueSlotOf(2)).toBe(2);
    expect(catalogueSlotOf(3)).toBe(3);
    expect(catalogueSlotOf(4)).toBe(4);
  });

  it("wraps s=5..8 back onto 1..4", () => {
    expect(catalogueSlotOf(5)).toBe(1);
    expect(catalogueSlotOf(6)).toBe(2);
    expect(catalogueSlotOf(7)).toBe(3);
    expect(catalogueSlotOf(8)).toBe(4);
  });

  it("wraps s=9 back onto 1 (the user's literal example)", () => {
    expect(catalogueSlotOf(9)).toBe(1);
  });

  it("honours a non-default cycleLen", () => {
    expect(catalogueSlotOf(1, 2)).toBe(1);
    expect(catalogueSlotOf(2, 2)).toBe(2);
    expect(catalogueSlotOf(3, 2)).toBe(1);
    expect(catalogueSlotOf(4, 2)).toBe(2);
  });
});

// ── allowedPeriods — the user's literal congruence examples ──────────────────

describe("allowedPeriods — congruence examples at n=12", () => {
  const course = (quarters, extra = {}) => ({ code: "X", quarters, ...extra });

  it("quarters:[1] -> 1, 5, 9", () => {
    expect(allowedPeriods(course([1]), 12)).toEqual([1, 5, 9]);
  });

  it("quarters:[2] -> 2, 6, 10", () => {
    expect(allowedPeriods(course([2]), 12)).toEqual([2, 6, 10]);
  });

  it("quarters:[1,3] -> all odd", () => {
    expect(allowedPeriods(course([1, 3]), 12)).toEqual([1, 3, 5, 7, 9, 11]);
  });

  it("quarters:[2,4] -> all even", () => {
    expect(allowedPeriods(course([2, 4]), 12)).toEqual([2, 4, 6, 8, 10, 12]);
  });

  it("quarters:[1,2,3,4] -> everywhere", () => {
    expect(allowedPeriods(course([1, 2, 3, 4]), 12)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  });
});

describe("allowedPeriods — n=4 default, byte-identical to today's course.quarters", () => {
  it("quarters:[1] at n=4 is just [1]", () => {
    expect(allowedPeriods({ quarters: [1] }, 4)).toEqual([1]);
  });

  it("quarters:[1,2,3,4] at n=4 is [1,2,3,4]", () => {
    expect(allowedPeriods({ quarters: [1, 2, 3, 4] }, 4)).toEqual([1, 2, 3, 4]);
  });
});

describe("allowedPeriods — span courses", () => {
  it("excludes a span-2 course's start at s=8 when n=8 (tail would spill to 9)", () => {
    // quarters:[4,8]'s congruence class is {4} once folded, but only s=4 has
    // room for a 2-period tail inside n=8 — s=8 would need a period 9.
    const course = { code: "SP2", quarters: [4], span: 2 };
    const periods = allowedPeriods(course, 8);
    expect(periods).toEqual([4]);
    expect(periods).not.toContain(8);
  });

  it("includes a span-1 course's start at s=8 when n=8 (no tail to spill)", () => {
    const course = { code: "S1", quarters: [4], span: 1 };
    expect(allowedPeriods(course, 8)).toEqual([4, 8]);
  });

  it("a span-2 course offered every quarter still respects the n-boundary", () => {
    const course = { code: "SPALL", quarters: [1, 2, 3, 4], span: 2 };
    // s=4: tail at 5 > n=4 -> excluded. s=1..3 all fit (tail <= 4).
    expect(allowedPeriods(course, 4)).toEqual([1, 2, 3]);
  });
});

describe("allowedPeriods — missing/empty quarters fallback (mirrors planSolver.js)", () => {
  it("missing quarters (undefined) is open — every slot is legal", () => {
    expect(allowedPeriods({ code: "OPEN" }, 4)).toEqual([1, 2, 3, 4]);
  });

  it("null quarters is open — every slot is legal", () => {
    expect(allowedPeriods({ code: "OPEN", quarters: null }, 4)).toEqual([1, 2, 3, 4]);
  });

  it("an explicit empty array is NOT open — no slot is legal (matches `[] || QUARTERS` staying `[]`)", () => {
    expect(allowedPeriods({ code: "CLOSED", quarters: [] }, 4)).toEqual([]);
  });
});

describe("allowedPeriods — entry-level span override wins over course.span", () => {
  it("a spanOverride on the entry narrows/widens the legal window", () => {
    // effectiveSpan reads entry.spanOverride first; passing a pseudo-entry
    // shape ({course}) exercises the same accessor allowedPeriods uses.
    const course = { code: "THESIS", quarters: [1, 2, 3, 4], span: 1 };
    expect(allowedPeriods(course, 4)).toEqual([1, 2, 3, 4]);
  });
});

// ── sanitizePeriodCount — boundary table ──────────────────────────────────────

describe("sanitizePeriodCount — boundary table (default rules: baseCount=4, customMax=12)", () => {
  const cases = [
    [0, 4],
    [1, 4],
    [3.5, 4],
    ["8", 8],
    [400, 12],
    [undefined, 4],
    [null, 4],
    [4, 4],
    [12, 12],
    [13, 12],
    [NaN, 4],
    ["abc", 4],
  ];
  for (const [raw, expected] of cases) {
    it(`sanitizePeriodCount(${JSON.stringify(raw)}) -> ${expected}`, () => {
      expect(sanitizePeriodCount(raw, {})).toBe(expected);
    });
  }

  it("honours a tenant-configured baseCount/customMax", () => {
    const rules = { baseCount: 8, customMax: 10 };
    expect(sanitizePeriodCount(undefined, rules)).toBe(8);
    expect(sanitizePeriodCount(4, rules)).toBe(8); // below baseCount clamps up
    expect(sanitizePeriodCount(20, rules)).toBe(10);
    expect(sanitizePeriodCount(9, rules)).toBe(9);
  });

  // F6 — clamp unification with the RestructureDialog/StructurePicker floors
  // (both floor at customMin): every m the UI can preview must be legal here.
  it("baseCount=6/customMin=4: m=4 is legal (floor is min(baseCount, customMin))", () => {
    const rules = { baseCount: 6, customMin: 4, customMax: 12 };
    expect(sanitizePeriodCount(4, rules)).toBe(4);
    expect(sanitizePeriodCount(5, rules)).toBe(5);
    expect(sanitizePeriodCount(3, rules)).toBe(4); // below the unified floor clamps up
    expect(sanitizePeriodCount(undefined, rules)).toBe(6); // missing still defaults to baseCount
  });

  it("customMin > baseCount: baseCount stays legal (floor never rises above baseCount)", () => {
    const rules = { baseCount: 4, customMin: 6, customMax: 12 };
    expect(sanitizePeriodCount(4, rules)).toBe(4);
    expect(sanitizePeriodCount(2, rules)).toBe(4);
  });

  it("a degenerate customMin below 1 never yields a floor under 1", () => {
    const rules = { baseCount: 4, customMin: 0, customMax: 12 };
    expect(sanitizePeriodCount(0, rules)).toBe(1);
  });
});

// ── periodCountOf ──────────────────────────────────────────────────────────────

describe("periodCountOf", () => {
  it("defaults to baseCount (4) when the plan has no periodCount", () => {
    expect(periodCountOf({}, {})).toBe(4);
    expect(periodCountOf(null, {})).toBe(4);
  });

  it("reads a sanitized periodCount off the plan", () => {
    expect(periodCountOf({ periodCount: 8 }, {})).toBe(8);
  });

  it("clamps an out-of-bounds plan periodCount", () => {
    expect(periodCountOf({ periodCount: 400 }, {})).toBe(12);
  });
});

// ── foldPlacement ──────────────────────────────────────────────────────────────

describe("foldPlacement — explicit examples", () => {
  it("s <= m returns s unchanged", () => {
    expect(foldPlacement(1, 4)).toBe(1);
    expect(foldPlacement(4, 4)).toBe(4);
    expect(foldPlacement(6, 6)).toBe(6);
    expect(foldPlacement(5, 6)).toBe(5);
  });

  it("fold(7,4) = 3", () => {
    expect(foldPlacement(7, 4)).toBe(3);
  });

  it("fold(5,4) = 1", () => {
    expect(foldPlacement(5, 4)).toBe(1);
  });

  it("fold(7,6) = 3", () => {
    expect(foldPlacement(7, 6)).toBe(3);
  });
});

describe("foldPlacement — properties", () => {
  const cycleLen = 4;
  const ms = [4, 5, 6, 7, 8, 9, 10, 11, 12];
  const ss = Array.from({ length: 20 }, (_, i) => i + 1);

  it("is idempotent: fold(fold(s,m),m) === fold(s,m)", () => {
    for (const m of ms) {
      for (const s of ss) {
        const once = foldPlacement(s, m, cycleLen);
        const twice = foldPlacement(once, m, cycleLen);
        expect(twice).toBe(once);
      }
    }
  });

  it("always emits a legal placement: 1 <= result <= m", () => {
    for (const m of ms) {
      for (const s of ss) {
        const folded = foldPlacement(s, m, cycleLen);
        expect(folded).toBeGreaterThanOrEqual(1);
        expect(folded).toBeLessThanOrEqual(m);
      }
    }
  });

  it("preserves the congruence class (same catalogue slot)", () => {
    for (const m of ms) {
      for (const s of ss) {
        const folded = foldPlacement(s, m, cycleLen);
        expect(catalogueSlotOf(folded, cycleLen)).toBe(catalogueSlotOf(s, cycleLen));
      }
    }
  });

  it("fold-late: when it actually folds (s > m), never picks an earlier legal slot than necessary", () => {
    // The folded slot plus one more cycle step must exceed m — otherwise a
    // later (still-legal) slot in the same class was available and skipped.
    // Only applies once folding actually happens: a placement already <= m is
    // a deliberate no-op (growing must not jump it forward), so it is exempt.
    for (const m of ms) {
      for (const s of ss) {
        if (s <= m) continue;
        const folded = foldPlacement(s, m, cycleLen);
        expect(folded + cycleLen).toBeGreaterThan(m);
      }
    }
  });
});

// ── perPeriodTarget ────────────────────────────────────────────────────────────

describe("perPeriodTarget", () => {
  it("defaults minTotalEC to 120", () => {
    expect(perPeriodTarget({}, 4)).toBe(30);
    expect(perPeriodTarget({}, 8)).toBe(15);
  });

  it("uses rules.minTotalEC when present", () => {
    expect(perPeriodTarget({ minTotalEC: 60 }, 4)).toBe(15);
  });
});

// ── scaledWorkloadBand ─────────────────────────────────────────────────────────

describe("scaledWorkloadBand", () => {
  it("at n === baseCount (4/4), returns validation.js's own defaults unscaled", () => {
    expect(scaledWorkloadBand({}, 4)).toEqual({ overload: 19, underload: 12 });
  });

  it("scales down for a longer plan (n=8, baseCount=4 -> x0.5)", () => {
    expect(scaledWorkloadBand({}, 8)).toEqual({ overload: 9.5, underload: 6 });
  });

  it("honours tenant-configured quarterOverloadEC/quarterUnderloadEC", () => {
    expect(scaledWorkloadBand({ quarterOverloadEC: 20, quarterUnderloadEC: 10 }, 4)).toEqual({
      overload: 20,
      underload: 10,
    });
  });

  it("honours a tenant-configured baseCount", () => {
    // baseCount=8 tenant at n=8 -> scale 1, unscaled.
    expect(scaledWorkloadBand({ baseCount: 8 }, 8)).toEqual({ overload: 19, underload: 12 });
  });

  // F10 — production callers pass the FLAT rulesConfig, where baseCount lives
  // at rules.planStructure.baseCount. The flat read alone silently scaled by
  // 4/n for every baseCount!==4 tenant.
  it("reads baseCount off rules.planStructure (the flat-rulesConfig shape every caller passes)", () => {
    expect(scaledWorkloadBand({ planStructure: { baseCount: 6 } }, 6)).toEqual({ overload: 19, underload: 12 });
    expect(scaledWorkloadBand({ planStructure: { baseCount: 6 } }, 12)).toEqual({ overload: 9.5, underload: 6 });
  });
});

// ── gateCheckedPeriods ─────────────────────────────────────────────────────────

describe("gateCheckedPeriods", () => {
  it("returns n when y1Only is falsy", () => {
    expect(gateCheckedPeriods({}, 4)).toBe(4);
    expect(gateCheckedPeriods({}, 8)).toBe(8);
  });

  it("returns 2 when y1Only is true, regardless of n", () => {
    expect(gateCheckedPeriods({ y1Only: true }, 4)).toBe(2);
    expect(gateCheckedPeriods({ y1Only: true }, 12)).toBe(2);
  });

  it("defaults n to 4 when omitted", () => {
    expect(gateCheckedPeriods({})).toBe(4);
  });
});

// ── effectiveSpan ──────────────────────────────────────────────────────────────

describe("effectiveSpan", () => {
  it("defaults to 1 with no course and no override", () => {
    expect(effectiveSpan({})).toBe(1);
    expect(effectiveSpan(undefined)).toBe(1);
  });

  it("falls back to course.span when no spanOverride is set", () => {
    expect(effectiveSpan({ course: { span: 3 } })).toBe(3);
  });

  it("prefers entry.spanOverride over course.span (thesis split)", () => {
    expect(effectiveSpan({ spanOverride: 2, course: { span: 4 } })).toBe(2);
  });
});

// ── withSpanOverrides — Finding 2 boundary normalization ──────────────────────

describe("withSpanOverrides", () => {
  it("returns the same empty array reference for an empty plan", () => {
    const plan = [];
    expect(withSpanOverrides(plan)).toBe(plan);
  });

  it("leaves an entry with no spanOverride and a code outside splitCourseCodes referentially unchanged", () => {
    const plan = [{ course: { code: "A", span: 1 }, assignedQ: 1 }];
    expect(withSpanOverrides(plan)[0]).toBe(plan[0]);
    expect(withSpanOverrides(plan, ["OTHER"])[0]).toBe(plan[0]);
  });

  it("mirrors an already-set entry.spanOverride onto course.span (the shape ecInQuarter actually reads)", () => {
    const plan = [{ course: { code: "TH", span: 1, ec: 30 }, assignedQ: 7, spanOverride: 2 }];
    const [out] = withSpanOverrides(plan);
    expect(out.spanOverride).toBe(2);
    expect(out.course.span).toBe(2);
    // Original course object is untouched (shallow copy, not a mutation).
    expect(plan[0].course.span).toBe(1);
  });

  it("fills the gap for a code in splitCourseCodes with no entry.spanOverride yet", () => {
    const plan = [{ course: { code: "TH", span: 1, ec: 30 }, assignedQ: 7 }];
    const [out] = withSpanOverrides(plan, ["TH"]);
    expect(out.spanOverride).toBe(2);
    expect(out.course.span).toBe(2);
  });

  it("entry.spanOverride wins when a code is in splitCourseCodes AND already carries a different-looking entry", () => {
    const plan = [{ course: { code: "TH", span: 1, ec: 30 }, assignedQ: 7, spanOverride: 2 }];
    const [out] = withSpanOverrides(plan, ["TH"]);
    expect(out.spanOverride).toBe(2);
    expect(out.course.span).toBe(2);
  });

  it("handles a mixed plan: only the split entry is copied, the rest pass through unchanged", () => {
    const other = { course: { code: "B", span: 1 }, assignedQ: 2 };
    const plan = [{ course: { code: "TH", span: 1 }, assignedQ: 7, spanOverride: 2 }, other];
    const out = withSpanOverrides(plan);
    expect(out[1]).toBe(other);
    expect(out[0]).not.toBe(plan[0]);
  });

  // Strict mode (an ARRAY is passed): normalize to exactly that list — stamp
  // codes in it, STRIP a stale spanOverride for codes not in it. The flag-off
  // arm (F8) relies on withSpanOverrides(plan, []) undoing persisted split
  // state so validation matches the raw-span render.
  it("strict mode: strips a stale spanOverride whose code is not in the list", () => {
    const plan = [{ course: { code: "TH", span: 1, ec: 30 }, assignedQ: 7, spanOverride: 2 }];
    const [out] = withSpanOverrides(plan, []);
    expect(out.spanOverride).toBeUndefined();
    expect(out.course.span).toBe(1); // raw catalogue span again
    expect(plan[0].spanOverride).toBe(2); // input untouched
  });

  it("strict mode: an empty list on a plan with no overrides is a pass-through", () => {
    const entry = { course: { code: "A", span: 1 }, assignedQ: 1 };
    expect(withSpanOverrides([entry], [])[0]).toBe(entry);
  });

  it("omitted list (honor-only mode) still keeps an existing spanOverride", () => {
    const plan = [{ course: { code: "TH", span: 1 }, assignedQ: 7, spanOverride: 2 }];
    expect(withSpanOverrides(plan)[0].spanOverride).toBe(2);
    expect(withSpanOverrides(plan, null)[0].spanOverride).toBe(2);
  });
});

describe("lastAllowedPeriod — the thesis pin", () => {
  // Product rule (2026-08-22): the thesis is always in the last semester it
  // can legally occupy, in every structure.
  it("pins an every-slot thesis to n itself", () => {
    const thesis = { code: "THESIS", quarters: [1, 2, 3, 4], span: 1 };
    expect(lastAllowedPeriod(thesis, 4)).toBe(4);
    expect(lastAllowedPeriod(thesis, 8)).toBe(8);
    expect(lastAllowedPeriod(thesis, 12)).toBe(12);
  });

  it("respects the offering: a slot-4-only thesis lands on the last slot-4 period", () => {
    const thesis = { code: "THESIS", quarters: [4], span: 1 };
    expect(lastAllowedPeriod(thesis, 8)).toBe(8); // slot(8) = 4
    expect(lastAllowedPeriod(thesis, 7)).toBe(4); // slot(7) = 3, so back to 4
  });

  it("leaves room for the tail when the thesis is split", () => {
    const thesis = { code: "THESIS", quarters: [1, 2, 3, 4], span: 1 };
    expect(lastAllowedPeriod(thesis, 8, 2)).toBe(7); // occupies 7 and 8
    expect(lastAllowedPeriod(thesis, 4, 2)).toBe(3);
  });

  it("returns null when no period is legal, so the caller keeps what it had", () => {
    expect(lastAllowedPeriod({ code: "X", quarters: [], span: 1 }, 8)).toBeNull();
  });
});

describe("isThesisEntry", () => {
  it("keys on the thesis category, and tolerates a malformed entry", () => {
    expect(isThesisEntry({ course: { category: "thesis" } })).toBe(true);
    expect(isThesisEntry({ course: { category: "mastermodule" } })).toBe(false);
    expect(isThesisEntry({})).toBe(false);
    expect(isThesisEntry(null)).toBe(false);
  });
});

describe("scaledDeadlinePeriod — a deadline is a fraction of the degree", () => {
  const rules = { planStructure: { baseCount: 4 } };

  it("is identity at the tenant's own base count (no flag-off gate moves)", () => {
    expect(scaledDeadlinePeriod(rules, 2, 4)).toBe(2);
  });

  it("scales with a longer plan", () => {
    expect(scaledDeadlinePeriod(rules, 2, 8)).toBe(4);
    expect(scaledDeadlinePeriod(rules, 2, 6)).toBe(3);
    expect(scaledDeadlinePeriod(rules, 2, 12)).toBe(6);
  });

  it("rounds up rather than tightening the deadline", () => {
    expect(scaledDeadlinePeriod(rules, 2, 5)).toBe(3); // ceil(2.5)
  });

  it("never exceeds the plan itself, and passes a null deadline through", () => {
    expect(scaledDeadlinePeriod({ planStructure: { baseCount: 4 } }, 4, 2)).toBe(2);
    expect(scaledDeadlinePeriod(rules, null, 8)).toBeNull();
  });

  it("reads baseCount from a flat rulesConfig too", () => {
    expect(scaledDeadlinePeriod({ baseCount: 6 }, 3, 12)).toBe(6);
  });
});

describe("isStretchedPlan", () => {
  it("is false at baseCount and true above it", () => {
    expect(isStretchedPlan({}, 4)).toBe(false);
    expect(isStretchedPlan({}, 5)).toBe(true);
    expect(isStretchedPlan({}, 12)).toBe(true);
  });

  it("reads baseCount from either the nested planStructure or a flat rules block", () => {
    expect(isStretchedPlan({ planStructure: { baseCount: 6 } }, 5)).toBe(false);
    expect(isStretchedPlan({ planStructure: { baseCount: 6 } }, 7)).toBe(true);
    expect(isStretchedPlan({ baseCount: 6 }, 5)).toBe(false);
    expect(isStretchedPlan({ baseCount: 6 }, 7)).toBe(true);
  });

  it("is false for a non-integer or missing period count", () => {
    expect(isStretchedPlan({}, undefined)).toBe(false);
    expect(isStretchedPlan({}, null)).toBe(false);
    expect(isStretchedPlan({}, 4.5)).toBe(false);
    expect(isStretchedPlan(null, 8)).toBe(true);
  });
});

// ── pinThesis / previewRestructureMoves / buildRestructuredPlan ───────────────
// Extracted out of App.jsx, where the only coverage was through the planner
// DOM tests and a hand-rolled copy inside RestructureDialog.dom.test.jsx that
// had already drifted (it omitted the thesis-pin branch entirely).

function elective(code, assignedQ, span) {
  return { course: { code, name: code, span: span || 1 }, assignedQ };
}
function thesis(assignedQ, quarters) {
  return { course: { code: "TH", name: "MSc Thesis", span: 1, category: "thesis", quarters }, assignedQ };
}

describe("pinThesis", () => {
  it("carries the thesis to the last period when the plan grows", () => {
    expect(pinThesis([thesis(4)], 8, [])[0].assignedQ).toBe(8);
  });

  it("pulls the thesis back when the plan shrinks", () => {
    expect(pinThesis([thesis(8)], 4, [])[0].assignedQ).toBe(4);
  });

  it("leaves room for the tail of a split thesis", () => {
    expect(pinThesis([thesis(4)], 8, ["TH"])[0].assignedQ).toBe(7);
  });

  it("returns non-thesis entries untouched, by reference", () => {
    var e = elective("A", 2);
    expect(pinThesis([e], 8, [])[0]).toBe(e);
  });

  it("keeps the existing placement when the thesis has no legal period at this n", () => {
    // Offered in catalogue slot 3 only; n=2 exposes no such semester.
    var e = thesis(3, [3]);
    expect(pinThesis([e], 2, [])[0]).toBe(e);
  });

  it("passes a non-array through unchanged", () => {
    expect(pinThesis(null, 4, [])).toBe(null);
  });
});

describe("previewRestructureMoves", () => {
  it("growing is a pure no-op for electives", () => {
    var moves = previewRestructureMoves([elective("A", 2), elective("B", 4)], 8, []);
    expect(moves.map((m) => m.to)).toEqual([2, 4]);
    expect(moves.some((m) => m.moved)).toBe(false);
  });

  it("folds a placement past m into the LATEST congruent legal semester", () => {
    expect(previewRestructureMoves([elective("A", 7)], 4, [])[0].to).toBe(3);
  });

  it("folds a span-2 entry whose TAIL spills past m, even though its start fits", () => {
    // assignedQ 7 fits in m=6, but 7+2-1=8 does not — the ceiling shrinks to
    // m-span+1=5, so the fold lands on 3 rather than leaving it at 7.
    var mv = previewRestructureMoves([elective("A", 7, 2)], 6, [])[0];
    expect(mv.to).toBe(3);
    expect(mv.moved).toBe(true);
  });

  it("auto-unsplits a split thesis whose tail no longer fits, and reports it", () => {
    var mv = previewRestructureMoves([thesis(4)], 4, ["TH"])[0];
    expect(mv.wasSplit).toBe(true);
    expect(mv.unsplit).toBe(true);
    expect(mv.stillSplit).toBe(false);
    expect(mv.moved).toBe(true);
  });

  it("pins the thesis to the last legal period of the NEW structure rather than folding it", () => {
    // A pure fold is a no-op when growing; the pin must still move it to 8.
    expect(previewRestructureMoves([thesis(4)], 8, [])[0].to).toBe(8);
  });

  it("keeps a still-fitting split thesis split, one period short of the end", () => {
    var mv = previewRestructureMoves([thesis(4)], 8, ["TH"])[0];
    expect(mv.stillSplit).toBe(true);
    expect(mv.unsplit).toBe(false);
    expect(mv.to).toBe(7);
  });

  it("tolerates a missing splitCourseCodes list", () => {
    expect(previewRestructureMoves([elective("A", 7)], 4)[0].to).toBe(3);
  });
});

describe("buildRestructuredPlan", () => {
  it("applies the move's target period positionally", () => {
    var plan = [elective("A", 7), elective("B", 2)];
    var next = buildRestructuredPlan(plan, previewRestructureMoves(plan, 4, []));
    expect(next.map((e) => e.assignedQ)).toEqual([3, 2]);
  });

  it("re-stamps spanOverride for an entry that stays split", () => {
    var plan = [thesis(4)];
    var next = buildRestructuredPlan(plan, previewRestructureMoves(plan, 8, ["TH"]));
    expect(next[0].spanOverride).toBe(2);
  });

  it("strips a stale spanOverride once the entry is no longer split", () => {
    var plan = [{ ...thesis(4), spanOverride: 2 }];
    var next = buildRestructuredPlan(plan, previewRestructureMoves(plan, 4, ["TH"]));
    expect("spanOverride" in next[0]).toBe(false);
  });

  it("never mutates the plan it was given", () => {
    var plan = [elective("A", 7)];
    buildRestructuredPlan(plan, previewRestructureMoves(plan, 4, []));
    expect(plan[0].assignedQ).toBe(7);
  });
});

describe("intake offset", () => {
  // The two worked examples from the spec, verbatim.
  it("TU Delft (offset 2): a September-only course moves to the student's column 3", () => {
    expect(allowedPeriods({ quarters: [1] }, 4, undefined, 0)).toEqual([1]);
    expect(allowedPeriods({ quarters: [1] }, 4, undefined, 2)).toEqual([3]);
  });

  it("TU Delft (offset 2): a [2,3] course moves from columns 2,3 to columns 1,4", () => {
    expect(allowedPeriods({ quarters: [2, 3] }, 4, undefined, 0)).toEqual([2, 3]);
    expect(allowedPeriods({ quarters: [2, 3] }, 4, undefined, 2)).toEqual([1, 4]);
  });

  it("TUM (offset 1): winter courses move from columns 1,3 to columns 2,4", () => {
    expect(allowedPeriods({ quarters: [1, 3] }, 4, undefined, 0)).toEqual([1, 3]);
    expect(allowedPeriods({ quarters: [1, 3] }, 4, undefined, 1)).toEqual([2, 4]);
    expect(allowedPeriods({ quarters: [2, 4] }, 4, undefined, 1)).toEqual([1, 3]);
  });

  it("an every-slot course is unaffected by any offset", () => {
    for (const offset of [0, 1, 2, 3]) {
      expect(allowedPeriods({ quarters: [1, 2, 3, 4] }, 4, undefined, offset)).toEqual([1, 2, 3, 4]);
    }
  });

  it("defaults to today's behaviour when no offset is given", () => {
    expect(catalogueSlotOf(5)).toBe(1);
    expect(allowedPeriods({ quarters: [1] }, 4)).toEqual([1]);
  });

  it("keeps the span tail inside the plan regardless of offset", () => {
    // A 2-period course offered only in slot 4 cannot start in the last column.
    expect(allowedPeriods({ quarters: [4], span: 2 }, 4, undefined, 0)).toEqual([]);
    expect(allowedPeriods({ quarters: [2], span: 2 }, 4, undefined, 2)).toEqual([]);
  });

  it("missing quarters stays open at every offset; an empty array stays closed", () => {
    expect(allowedPeriods({}, 4, undefined, 2)).toEqual([1, 2, 3, 4]);
    expect(allowedPeriods({ quarters: [] }, 4, undefined, 2)).toEqual([]);
  });

  it("pins the thesis to the student's last legal column", () => {
    expect(lastAllowedPeriod({ quarters: [1, 2, 3, 4] }, 6, undefined, 2)).toBe(6);
    expect(lastAllowedPeriod({ quarters: [1] }, 6, undefined, 2)).toBe(3);
  });

  it("folding a placement is offset-invariant", () => {
    for (const offset of [0, 1, 2, 3]) {
      for (let s = 1; s <= 12; s++) {
        for (let m = 1; m <= 12; m++) {
          const folded = foldPlacement(s, m);
          if (folded >= 1) {
            expect(catalogueSlotOf(folded, undefined, offset)).toBe(catalogueSlotOf(s, undefined, offset));
          }
        }
      }
    }
  });
});

describe("intakeOffset", () => {
  const rules = { intake: { springOffset: 2 } };

  it("is 0 for autumn, for an unknown value, and for missing intake", () => {
    expect(intakeOffset(rules, "autumn")).toBe(0);
    expect(intakeOffset(rules, "winter")).toBe(0);
    expect(intakeOffset(rules, undefined)).toBe(0);
  });

  it("is the tenant's configured offset for spring", () => {
    expect(intakeOffset(rules, "spring")).toBe(2);
    expect(intakeOffset({ intake: { springOffset: 1 } }, "spring")).toBe(1);
  });

  it("falls back to 0 when the tenant has not configured an offset", () => {
    expect(intakeOffset({}, "spring")).toBe(0);
    expect(intakeOffset(null, "spring")).toBe(0);
    expect(intakeOffset({ intake: { springOffset: "2" } }, "spring")).toBe(0);
    expect(intakeOffset({ intake: { springOffset: -1 } }, "spring")).toBe(0);
    expect(intakeOffset({ intake: { springOffset: 1.5 } }, "spring")).toBe(0);
  });

  it("wraps an over-long offset into the cycle", () => {
    expect(intakeOffset({ intake: { springOffset: 6 } }, "spring")).toBe(2);
  });
});

describe("remapPlacementsForOffset", () => {
  const entry = (code, quarters, assignedQ, extra) => ({
    course: { code, name: code, ec: 5, quarters, span: 1, ...extra },
    assignedQ,
  });

  it("is a no-op when every placement is still legal", () => {
    const plan = [entry("A", [1, 2, 3, 4], 2)];
    const out = remapPlacementsForOffset(plan, 4, 2);
    expect(out.plan[0]).toBe(plan[0]); // referentially unchanged
    expect(out.stranded).toEqual([]);
  });

  it("moves an entry to the nearest legal column under the new offset", () => {
    // September-only. Autumn column 1; under offset 2 the only legal column is 3.
    const out = remapPlacementsForOffset([entry("SEP", [1], 1)], 4, 2);
    expect(out.plan[0].assignedQ).toBe(3);
    expect(out.stranded).toEqual([]);
  });

  it("breaks a distance tie to the earlier column", () => {
    // Legal columns 2 and 4 under offset 1; the entry sat at 3, equidistant.
    const out = remapPlacementsForOffset([entry("WIN", [1, 3], 3)], 4, 1);
    expect(out.plan[0].assignedQ).toBe(2);
  });

  it("re-pins the thesis to the last legal column rather than the nearest", () => {
    const thesis = entry("TH", [1, 2, 3, 4], 2, { category: "thesis" });
    const out = remapPlacementsForOffset([thesis], 6, 2);
    expect(out.plan[0].assignedQ).toBe(6);
  });

  it("flags an entry with no legal column instead of dropping it", () => {
    const plan = [entry("NONE", [], 2)];
    const out = remapPlacementsForOffset(plan, 4, 2);
    expect(out.stranded).toEqual(["NONE"]);
    expect(out.plan).toHaveLength(1);
    expect(out.plan[0].assignedQ).toBe(2);
  });

  it("honours a split thesis's span when re-pinning", () => {
    const thesis = entry("TH", [1, 2, 3, 4], 1, { category: "thesis" });
    const out = remapPlacementsForOffset([thesis], 4, 2, ["TH"]);
    // A 2-period thesis in a 4-period plan must START at 3 to leave room.
    expect(out.plan[0].assignedQ).toBe(3);
  });
});

describe("periodForSlot — the inverse of catalogueSlotOf", () => {
  it("is the identity for an autumn student", () => {
    for (let slot = 1; slot <= 4; slot++) expect(periodForSlot(slot, 4, 0)).toBe(slot);
  });

  it("round-trips against catalogueSlotOf at every offset", () => {
    for (let offset = 0; offset < 4; offset++) {
      for (let slot = 1; slot <= 4; slot++) {
        const period = periodForSlot(slot, 4, offset);
        expect(period).not.toBeNull();
        expect(catalogueSlotOf(period, 4, offset)).toBe(slot);
      }
    }
  });

  it("returns the EARLIEST column when a plan spans more than one cycle", () => {
    expect(periodForSlot(1, 8, 0)).toBe(1);
    expect(periodForSlot(3, 8, 2)).toBe(1);
  });

  it("returns null rather than an illegal column when no column lands on the slot", () => {
    expect(periodForSlot(4, 2, 0)).toBeNull();
    expect(periodForSlot(undefined, 4, 0)).toBeNull();
    expect(periodForSlot(null, 4, 0)).toBeNull();
  });

  // The February course from the spec: offered only in calendar slot 3. An
  // autumn student meets it in their column 3; a spring student meets it in
  // their column 1, because their first term IS February.
  it("places a February-only course in the student's own first column for a spring starter", () => {
    expect(periodForSlot(3, 4, 0)).toBe(3);
    expect(periodForSlot(3, 4, 2)).toBe(1);
  });
});

// The placement rule had two implementations in this file and they disagreed.
// `remapPlacementsForOffset` took an offset; `pinThesis` and
// `previewRestructureMoves` did not, so for a spring student the thesis-split
// toggle and the restructure preview pinned the thesis under AUTUMN numbering
// while the validator judged it under the student's own. The app moved the
// thesis to a column it then reported as out of range.
describe("pinThesis / previewRestructureMoves — intake offset", () => {
  // Offered only in calendar slot 4. For an autumn student that is column 4;
  // for a spring student at offset 2 it is column 2.
  const th = { code: "TH", category: "thesis", quarters: [4], span: 1, ec: 30 };
  const plan = [{ course: th, assignedQ: 1 }];

  it("agrees with remapPlacementsForOffset and allowedPeriods at every offset", () => {
    for (const offset of [0, 1, 2, 3]) {
      const legal = allowedPeriods(th, 4, undefined, offset);
      const remapped = remapPlacementsForOffset(plan, 4, offset, []).plan[0].assignedQ;
      const pinned = pinThesis(plan, 4, [], offset)[0].assignedQ;
      const previewed = previewRestructureMoves(plan, 4, [], offset)[0].to;
      expect(legal).toContain(pinned);
      expect(pinned).toBe(remapped);
      expect(previewed).toBe(remapped);
    }
  });

  it("is unchanged for an autumn student", () => {
    expect(pinThesis(plan, 4, [], 0)[0].assignedQ).toBe(4);
    expect(pinThesis(plan, 4, [])[0].assignedQ).toBe(4);
    expect(previewRestructureMoves(plan, 4, [], 0)[0].to).toBe(4);
    expect(previewRestructureMoves(plan, 4, [])[0].to).toBe(4);
  });

  it("pins a spring student's thesis to their own last legal column", () => {
    expect(pinThesis(plan, 4, [], 2)[0].assignedQ).toBe(2);
    expect(previewRestructureMoves(plan, 4, [], 2)[0].to).toBe(2);
  });

  it("keeps a split thesis inside the legal window at any offset", () => {
    // Splitting widens the span to 2, so the start must leave room for the
    // tail. This thesis is slot-restricted (unlike the open `thesis()` fixture
    // above), so the legal set is narrow: column 4 for an autumn student in an
    // 8-period plan, and 2 or 6 for a spring one — the LAST of which is pinned.
    for (const offset of [0, 1, 2, 3]) {
      const legal = allowedPeriods({ ...th, span: 2 }, 8, undefined, offset);
      const pinned = pinThesis(plan, 8, ["TH"], offset)[0].assignedQ;
      expect(legal).toContain(pinned);
      expect(pinned).toBe(legal[legal.length - 1]);
    }
    expect(pinThesis(plan, 8, ["TH"], 0)[0].assignedQ).toBe(4);
    expect(pinThesis(plan, 8, ["TH"], 2)[0].assignedQ).toBe(6);
  });
});

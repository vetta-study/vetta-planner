// src/lib/quarterBands.js — the one call pattern behind every period column's
// EC band, and the one place the EC chip is spelled
// (docs/plans/2026-09-22-w12-browse-keeps-grid.md §3).
//
// The boundaries below are DERIVED BY HAND from TUM's real rulesConfig rather
// than copied off bandFor, because Stage 0 replaced a hardcoded second
// implementation of them (App.jsx's TUM Year-2 grid: `ok = ec>=20 && ec<=35,
// heavy = ec>=33`) with a call into bandFor. If those two ever stopped
// agreeing, a test that asks bandFor what bandFor thinks would not notice.
//
//   scripts/catalogues/tum.config.json: quarterOverloadEC = 35, and NO
//   rulesConfig.planStructure block, so planStructure.js's DEFAULT_BASE_COUNT
//   (4) applies.
//   bandFor (tenantFlags.js:650): scale = scaledWorkloadBand(rules, n).overload
//                                       / scaledWorkloadBand(rules, 4).overload
//   scaledWorkloadBand(rules, n).overload = 35 * (4 / n)
//   n = 4  ->  scale = (35 * 4/4) / (35 * 4/4) = 35 / 35   = 1
//              okLo = 20 * 1   = 20
//              okHi = 35 * 1   = 35
//              heavyAt = 33*1  = 33      <- byte-identical to the literals removed
//   n = 8  ->  scale = (35 * 4/8) / (35 * 4/4) = 17.5 / 35 = 0.5
//              okLo = 10, okHi = 17.5, heavyAt = 16.5
//   TUM never sets overCap: bandFor gates it on `!_isTUM`.
import { beforeEach, describe, expect, it } from "vitest";
import { ecChipLabel, overCapLabel, quarterBands } from "./quarterBands.js";
import * as tenantFlags from "./tenantFlags.js";
import { hydrateTenantConfig } from "./tenantFlags.js";

// The two figures bandFor actually reads out of TUM's config. The rest of the
// file is irrelevant to the band, and pinning only these keeps the derivation
// above checkable line by line.
const TUM_RULES = { quarterOverloadEC: 35, quarterUnderloadEC: 25 };

const TUM_OK_LO = 20;
const TUM_OK_HI = 35;
const TUM_HEAVY_AT = 33;

function asTUM() {
  hydrateTenantConfig({ slug: "tum", rulesConfig: TUM_RULES, displayConfig: {}, featureFlags: {} });
  expect(tenantFlags._isTUM).toBe(true);
}

// One entry carrying `ec` credits, sitting in period `q`, shaped like a real
// catalogue row (`quarters` included, though EC math does not read it).
function entry(code, ec, q, type) {
  return { course: { code, ec, quarters: [q], span: 1, type: type || "elective" }, assignedQ: q };
}

function bandAt(ec, q, opts) {
  const rows = quarterBands({
    plan: [entry(`X${q}`, ec, q)],
    quarters: [q],
    rules: TUM_RULES,
    n: 4,
    ...(opts || {}),
  });
  expect(rows).toHaveLength(1);
  expect(rows[0].q).toBe(q);
  expect(rows[0].ec).toBeCloseTo(ec, 5);
  return rows[0].band;
}

beforeEach(asTUM);

describe("quarterBands — shape", () => {
  it("returns one row per requested period, in the order asked for", () => {
    const rows = quarterBands({
      plan: [entry("A", 5, 3), entry("B", 10, 4)],
      quarters: [4, 3],
      rules: TUM_RULES,
      n: 4,
    });
    expect(rows.map((r) => r.q)).toEqual([4, 3]);
    expect(rows.map((r) => r.ec)).toEqual([10, 5]);
  });

  it("splits a spanning course's EC across the periods it covers, like totEcQ", () => {
    const span2 = { course: { code: "TH", ec: 30, quarters: [3], span: 2 }, assignedQ: 3 };
    const rows = quarterBands({ plan: [span2], quarters: [3, 4], rules: TUM_RULES, n: 4 });
    expect(rows.map((r) => r.ec)).toEqual([15, 15]);
  });

  it("survives a missing plan or period list rather than throwing into the grid", () => {
    expect(quarterBands({ quarters: [1], rules: TUM_RULES, n: 4 })[0].ec).toBe(0);
    expect(quarterBands({ plan: [entry("A", 5, 1)], rules: TUM_RULES, n: 4 })).toEqual([]);
    expect(quarterBands()).toEqual([]);
  });
});

// The boundary table, both sides of each edge. These are the numbers App.jsx's
// TUM Year-2 grid used to hardcode.
describe("quarterBands — TUM boundaries at n=4 (okLo 20, okHi 35, heavyAt 33)", () => {
  it(`is not ok just below okLo (${TUM_OK_LO}) and is ok at it`, () => {
    expect(bandAt(19.9, 3)).toMatchObject({ ok: false, warn: true });
    expect(bandAt(TUM_OK_LO, 3)).toMatchObject({ ok: true, warn: false });
  });

  it(`is ok at okHi (${TUM_OK_HI}) and not ok just above it`, () => {
    expect(bandAt(TUM_OK_HI, 4)).toMatchObject({ ok: true, warn: false });
    expect(bandAt(35.1, 4)).toMatchObject({ ok: false, warn: true });
  });

  it(`is not heavy just below heavyAt (${TUM_HEAVY_AT}) and is heavy at it`, () => {
    expect(bandAt(32.9, 3).heavy).toBe(false);
    expect(bandAt(TUM_HEAVY_AT, 3).heavy).toBe(true);
  });

  it("an empty period is neither ok nor warn — warn needs ec > 0", () => {
    expect(bandAt(0, 3)).toMatchObject({ ok: false, warn: false, heavy: false });
  });

  it("never raises the red cap flag on TUM — overCap is gated on !_isTUM", () => {
    for (const ec of [0, 20, 35, 35.1, 60]) expect(bandAt(ec, 3).overCap).toBe(false);
  });

  it("halves every boundary at n=8, the part-time structure (scale 0.5)", () => {
    const at = (ec) => quarterBands({ plan: [entry("A", ec, 5)], quarters: [5], rules: TUM_RULES, n: 8 })[0].band;
    expect(at(9.9).ok).toBe(false);
    expect(at(10).ok).toBe(true); // okLo 20 * 0.5
    expect(at(17.5).ok).toBe(true); // okHi 35 * 0.5
    expect(at(17.6).ok).toBe(false);
    expect(at(16.4).heavy).toBe(false);
    expect(at(16.5).heavy).toBe(true); // heavyAt 33 * 0.5
  });
});

// tenantFlags.js:667 — `heavy = ec >= heavyAt && pinned < heavyAt`. The amber
// nudge is withheld when compulsory courses alone already reach the threshold,
// because the student has no move against it (owner decision 2026-08-22).
// App.jsx's TUM Year-2 grid never passed this argument before Stage 0.
describe("quarterBands — the pinned >= heavyAt suppression", () => {
  it("withholds the heavy nudge when the caller's pinned map reaches heavyAt", () => {
    expect(bandAt(TUM_HEAVY_AT, 3, { pinnedEcByQuarter: { 3: TUM_HEAVY_AT } }).heavy).toBe(false);
    expect(bandAt(TUM_HEAVY_AT, 3, { pinnedEcByQuarter: { 3: 32.9 } }).heavy).toBe(true);
    // The EC figure itself is untouched — only the alarm is withheld.
    expect(bandAt(TUM_HEAVY_AT, 3, { pinnedEcByQuarter: { 3: TUM_HEAVY_AT } }).ok).toBe(true);
  });

  it("reads a period absent from the map as 0 pinned, not as undefined", () => {
    expect(bandAt(TUM_HEAVY_AT, 4, { pinnedEcByQuarter: { 3: TUM_HEAVY_AT } }).heavy).toBe(true);
  });

  // No map means "I have not memoized one", NOT "there is no pinned EC" — the
  // fallback is immovableEcInQuarter over the very plan the caller passed,
  // which is what SemesterGrid.jsx used to compute inline. A silent 0 here
  // would turn the suppression back off for every call site that omits it.
  it("falls back to the plan's own immovable EC when no map is supplied", () => {
    const compulsory = [entry("C1", 20, 3, "core"), entry("C2", 13, 3, "profile")];
    const rows = quarterBands({ plan: compulsory, quarters: [3], rules: TUM_RULES, n: 4 });
    expect(rows[0].ec).toBe(33);
    expect(rows[0].band.heavy).toBe(false); // 33 pinned >= heavyAt 33
  });

  it("still nags when the pinned floor is below heavyAt and electives caused the load", () => {
    const mixed = [entry("C1", 20, 3, "core"), entry("E1", 13, 3, "elective")];
    const rows = quarterBands({ plan: mixed, quarters: [3], rules: TUM_RULES, n: 4 });
    expect(rows[0].ec).toBe(33);
    expect(rows[0].band.heavy).toBe(true); // only 20 pinned
  });
});

// planStructure.js isStretchedPlan / owner decision 2026-08-22: a student who
// is not full-time gets NO per-period target at all, so the card shows the
// plain EC sum. The caller decides — quarterBands does not re-derive it,
// because only the multi-semester grid suppresses today and deriving it here
// would silently start blanking the Year-1 grid too.
describe("quarterBands — the stretched override", () => {
  it("blanks every flag while keeping the EC figure honest", () => {
    const rows = quarterBands({
      plan: [entry("A", 60, 3)],
      quarters: [3],
      rules: TUM_RULES,
      n: 8,
      stretched: true,
    });
    expect(rows[0].ec).toBe(60);
    expect(rows[0].band).toEqual({ ok: false, warn: false, heavy: false, overCap: false });
  });

  it("hands each period its own band object, never one shared instance", () => {
    const rows = quarterBands({ plan: [], quarters: [1, 2], rules: TUM_RULES, n: 4, stretched: true });
    expect(rows[0].band).not.toBe(rows[1].band);
  });
});

describe("ecChipLabel — the chip string, spelled once", () => {
  it("prefixes ✓ when ok, ⚠ when warn, nothing otherwise", () => {
    expect(ecChipLabel(25, { ok: true, warn: false })).toBe("✓ 25.0 EC");
    expect(ecChipLabel(9, { ok: false, warn: true })).toBe("⚠ 9.0 EC");
    expect(ecChipLabel(0, { ok: false, warn: false })).toBe("0.0 EC");
  });

  it("always renders one decimal, as every column header did before", () => {
    expect(ecChipLabel(7.5, {})).toBe("7.5 EC");
    expect(ecChipLabel(7.25, {})).toBe("7.3 EC");
  });

  it("does not throw on a missing band", () => {
    expect(ecChipLabel(12)).toBe("12.0 EC");
  });

  it("agrees with the band quarterBands just computed — the drift this module exists to prevent", () => {
    const rows = quarterBands({ plan: [entry("A", 25, 3)], quarters: [3], rules: TUM_RULES, n: 4 });
    expect(ecChipLabel(rows[0].ec, rows[0].band)).toBe("✓ 25.0 EC");
  });
});

// IDE spec S7: the cap chip names the tenant's own cap, read off the band.
describe("overCapLabel", () => {
  it("prints a whole cap as an integer", () => {
    expect(overCapLabel({ okHi: 19 })).toBe("Exceeds 19 EC cap");
    expect(overCapLabel({ okHi: 20 })).toBe("Exceeds 20 EC cap");
  });

  it("prints a scaled fractional cap to one decimal", () => {
    expect(overCapLabel({ okHi: 9.5 })).toBe("Exceeds 9.5 EC cap");
  });
});

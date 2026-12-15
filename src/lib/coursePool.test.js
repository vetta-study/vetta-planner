// Tests for the candidate-pool predicates.
//
// The load-bearing assertion in this file is not "the feature works" — it is
// "with the feature switched off, every pool is byte-identical to what the
// hand-written filters produced". Three earlier designs of this feature were
// measured no-ops; the fourth risk was the opposite, silently NARROWING the
// pool for TUM by adding an eligibility gate at a site that never had one.
//
// Run with: npx vitest run src/lib/coursePool.test.js

import { describe, expect, it } from "vitest";
import { COURSES as tudelftCourses } from "../data/courses.js";
import { isDiscontinued } from "./courseLifecycle.js";
import { isInElectivePool, isInRankingPool, isSelectableByStudent, poolOptionsFrom } from "./coursePool.js";
import { isEligibleForStudent } from "./validation.js";

const TUD_RULES = { quarterLabel: "Q" };
const TUM_RULES = { quarterLabel: "Sem" };

// Minimal fixtures mirroring the three catalogue shapes.
const elecOpen = { code: "E0", type: "elective" };
const elecASM = { code: "E1", type: "elective", tracks: ["ASM"] };
const elecSpSe = { code: "E2", type: "elective", tracks: ["SP"], profiles: ["SE"] };
const coreASM = { code: "C1", type: "core", tracks: ["ASM"] };
const profAsmDss = { code: "P1", type: "profile", tracks: ["ASM"], profiles: ["DSS"] };

describe("poolOptionsFrom", () => {
  it("derives enforceTracks from quarterLabel and defaults both axes to null", () => {
    expect(poolOptionsFrom(TUD_RULES, "ASM", "MM", false)).toEqual({
      trackCode: "ASM",
      profileCode: "MM",
      enforceTracks: true,
      borrowedElectives: false,
    });
    expect(poolOptionsFrom(TUM_RULES, undefined, undefined, false)).toEqual({
      trackCode: null,
      profileCode: null,
      enforceTracks: false,
      borrowedElectives: false,
    });
  });

  it("treats any non-true borrowedElectives as off", () => {
    for (const v of [undefined, null, false, 0, "", "true"]) {
      expect(poolOptionsFrom(TUD_RULES, "ASM", "MM", v).borrowedElectives).toBe(false);
    }
    expect(poolOptionsFrom(TUD_RULES, "ASM", "MM", true).borrowedElectives).toBe(true);
  });

  it("missing rulesConfig enforces tracks (the safe direction)", () => {
    expect(poolOptionsFrom(undefined, "ASM", null, false).enforceTracks).toBe(true);
  });
});

describe("isInElectivePool — flag OFF is today's behaviour", () => {
  const opts = poolOptionsFrom(TUD_RULES, "ASM", "MM", false);

  it("admits an unrestricted elective", () => {
    expect(isInElectivePool(elecOpen, opts)).toBe(true);
  });

  it("keeps an elective's own track restriction", () => {
    expect(isInElectivePool(elecASM, opts)).toBe(true);
    expect(isInElectivePool(elecSpSe, opts)).toBe(false);
  });

  it("excludes core and profile courses entirely", () => {
    expect(isInElectivePool(coreASM, opts)).toBe(false);
    expect(isInElectivePool(profAsmDss, opts)).toBe(false);
    // ...including ones this student could never be required to take.
    expect(isInElectivePool({ code: "C2", type: "core", tracks: ["SP"] }, opts)).toBe(false);
  });

  it("rejects a null course", () => {
    expect(isInElectivePool(null, opts)).toBe(false);
  });
});

describe("isInElectivePool — flag ON borrows what is not compulsory for me", () => {
  const asmMm = poolOptionsFrom(TUD_RULES, "ASM", "MM", true);
  const spSe = poolOptionsFrom(TUD_RULES, "SP", "SE", true);

  it("a core course compulsory FOR ME stays out of the add pool", () => {
    expect(isInElectivePool(coreASM, asmMm)).toBe(false);
  });

  it("the same core course is borrowable by another track", () => {
    expect(isInElectivePool(coreASM, spSe)).toBe(true);
  });

  it("a profile course is borrowable by the same track on another profile", () => {
    // Compulsory only for ASM/DSS; ASM/MM may borrow it.
    expect(isInElectivePool(profAsmDss, asmMm)).toBe(true);
    expect(isInElectivePool(profAsmDss, poolOptionsFrom(TUD_RULES, "ASM", "DSS", true))).toBe(false);
  });

  it("a borrowed course is exempt from BOTH the track and the profile axis", () => {
    // This is the whole feature: isEligibleForStudent would reject it.
    expect(isEligibleForStudent(profAsmDss, spSe)).toBe(false);
    expect(isInElectivePool(profAsmDss, spSe)).toBe(true);
  });

  it("elective-type courses keep their restrictions even with the flag on", () => {
    expect(isInElectivePool(elecSpSe, asmMm)).toBe(false);
    expect(isInElectivePool(elecASM, spSe)).toBe(false);
  });
});

describe("isSelectableByStudent — eligibility axis only", () => {
  it("flag off, it is exactly isEligibleForStudent", () => {
    const opts = poolOptionsFrom(TUD_RULES, "ASM", "MM", false);
    for (const c of [elecOpen, elecASM, elecSpSe, coreASM, profAsmDss]) {
      expect(isSelectableByStudent(c, opts)).toBe(isEligibleForStudent(c, opts));
    }
  });

  it("flag on, any non-elective course passes regardless of tags", () => {
    const spSe = poolOptionsFrom(TUD_RULES, "SP", "SE", true);
    expect(isSelectableByStudent(coreASM, spSe)).toBe(true);
    expect(isSelectableByStudent(profAsmDss, spSe)).toBe(true);
    expect(isSelectableByStudent(elecASM, spSe)).toBe(false);
  });

  it("rejects a null course", () => {
    expect(isSelectableByStudent(null, poolOptionsFrom(TUD_RULES, "ASM", "MM", true))).toBe(false);
  });
});

describe("isInRankingPool — type axis only, no eligibility gate", () => {
  const asmMm = poolOptionsFrom(TUD_RULES, "ASM", "MM", false);

  it("flag off, it ignores track/profile restrictions entirely", () => {
    // The sites this serves have no eligibility gate today. Adding one would
    // narrow the pool for every tenant with the feature switched off.
    expect(isInRankingPool(elecSpSe, asmMm)).toBe(true);
    expect(isEligibleForStudent(elecSpSe, asmMm)).toBe(false);
  });

  it("flag off, it still excludes core and profile courses", () => {
    expect(isInRankingPool(coreASM, asmMm)).toBe(false);
    expect(isInRankingPool(profAsmDss, asmMm)).toBe(false);
  });

  it("flag on, it admits borrowed courses but not ones compulsory for me", () => {
    const on = poolOptionsFrom(TUD_RULES, "ASM", "MM", true);
    expect(isInRankingPool(coreASM, on)).toBe(false); // compulsory for ASM
    expect(isInRankingPool(profAsmDss, on)).toBe(true); // ASM/DSS only, I am ASM/MM
  });
});

// ── The inertness guarantee, against the real catalogue ──────────────────────
//
// Every pool below is computed twice: once with the predicate and once with the
// hand-written filter the call site used before this module existed. They must
// agree exactly whenever the feature is off. A failure here means a tenant that
// never opted in had its catalogue narrowed.
//
// The hand-written baselines carry `!isDiscontinued(c)` since migration 0039.
// That is not the guarantee weakening: the lifecycle gate is a deliberate,
// tenant-independent narrowing (a course TU Delft no longer offers is a
// candidate for nobody), while this file's subject is the borrowedElectives
// flag. Folding it into the baseline is what keeps the two separable — without
// it these tests would fail for a reason that has nothing to do with the flag.

const TRACK_PROFILES = [
  ["ASM", "MM"],
  ["ASM", "DSS"],
  ["ASM", "SFS"],
  ["AWE", "AERO"],
  ["AWE", "WE"],
  ["CO", "CS"],
  ["CO", "OE"],
  ["FPP", "AD"],
  ["FPP", "PS"],
  ["SP", "SE"],
  ["SP", "SF"],
  ["SP", "PE"],
];

describe("flag OFF is byte-identical to the pre-existing filters", () => {
  it.each(TRACK_PROFILES)("type+eligibility pool is unchanged for %s/%s", (track, profile) => {
    const opts = poolOptionsFrom(TUD_RULES, track, profile, false);
    const before = tudelftCourses.filter(
      (c) => !isDiscontinued(c) && c.type === "elective" && isEligibleForStudent(c, opts)
    );
    const after = tudelftCourses.filter((c) => isInElectivePool(c, opts));
    expect(after.map((c) => c.code)).toEqual(before.map((c) => c.code));
  });

  it.each(TRACK_PROFILES)("type-only ranking pool is unchanged for %s/%s", (track, profile) => {
    const opts = poolOptionsFrom(TUD_RULES, track, profile, false);
    const before = tudelftCourses.filter((c) => !isDiscontinued(c) && c.type === "elective");
    const after = tudelftCourses.filter((c) => isInRankingPool(c, opts));
    expect(after.map((c) => c.code)).toEqual(before.map((c) => c.code));
    // Pinned literally: the ranking pool is the whole elective catalogue.
    // 200 -> 199 when AE4ASM526 stopped being listed twice (it is an SFS
    // profile course in 2026-2027, and the stale elective copy was dropped),
    // then -> 197 when migration 0036 removed AE4138-18 and AE4W30, which
    // TU Delft no longer publishes and which no saved plan held, then -> 187
    // when 0039 marked the ten retired 2026-2027 courses. Those ten rows are
    // still in the catalogue (saved plans hold them and must keep their EC) —
    // they are simply no longer offered. 187 -> 188 when 0068 added AE4ASM528.
    expect(after).toHaveLength(188);
  });

  it("eligibility-only gate is unchanged", () => {
    for (const [track, profile] of TRACK_PROFILES) {
      const opts = poolOptionsFrom(TUD_RULES, track, profile, false);
      for (const c of tudelftCourses) {
        expect(isSelectableByStudent(c, opts)).toBe(!isDiscontinued(c) && isEligibleForStudent(c, opts));
      }
    }
  });

  it("is unchanged for a TUM-shaped tenant (enforceTracks false)", () => {
    const opts = poolOptionsFrom(TUM_RULES, "ASM", null, false);
    const before = tudelftCourses.filter(
      (c) => !isDiscontinued(c) && c.type === "elective" && isEligibleForStudent(c, opts)
    );
    const after = tudelftCourses.filter((c) => isInElectivePool(c, opts));
    expect(after.map((c) => c.code)).toEqual(before.map((c) => c.code));
  });

  it("is unchanged when no track has been chosen yet", () => {
    const opts = poolOptionsFrom(TUD_RULES, null, null, false);
    const before = tudelftCourses.filter(
      (c) => !isDiscontinued(c) && c.type === "elective" && isEligibleForStudent(c, opts)
    );
    const after = tudelftCourses.filter((c) => isInElectivePool(c, opts));
    expect(after.map((c) => c.code)).toEqual(before.map((c) => c.code));
    expect(after).toHaveLength(188);
  });

  it("a retired course is out of all three pools, on every flag setting", () => {
    // The gate that answers "an ASM student can still add AE4ASM002 on top of
    // the 15 EC AE4ASM010 that absorbed it". isInRankingPool is the one worth
    // pinning: it has no eligibility axis at all, so nothing else in it would
    // have stopped the agent's top-up pool re-proposing a retired course.
    const retired = { code: "AE4ASM002", type: "elective", tracks: ["ASM"], discontinued: true };
    const retiredCore = { code: "R2", type: "core", tracks: ["SP"], discontinued: true };
    for (const flag of [false, true]) {
      const opts = poolOptionsFrom(TUD_RULES, "ASM", "MM", flag);
      expect(isInElectivePool(retired, opts)).toBe(false);
      expect(isInRankingPool(retired, opts)).toBe(false);
      expect(isSelectableByStudent(retired, opts)).toBe(false);
      // borrowedElectives waves any non-compulsory core/profile course
      // through the track axis — it must not wave a retired one through too.
      expect(isSelectableByStudent(retiredCore, opts)).toBe(false);
      expect(isInRankingPool(retiredCore, opts)).toBe(false);
    }
  });
});

describe("flag ON widens the pool by the predicted amount", () => {
  // Measured from the catalogue and pinned so a future catalogue edit that
  // changes the blast radius shows up as a test failure, not a surprise in
  // production. Ranges come from docs/plans/2026-09-11-borrowed-electives.md.
  it.each(TRACK_PROFILES)("%s/%s gains between 51 and 57 courses", (track, profile) => {
    const off = poolOptionsFrom(TUD_RULES, track, profile, false);
    const on = poolOptionsFrom(TUD_RULES, track, profile, true);
    const before = tudelftCourses.filter((c) => isInElectivePool(c, off)).length;
    const after = tudelftCourses.filter((c) => isInElectivePool(c, on)).length;
    const gained = after - before;
    expect(gained).toBeGreaterThanOrEqual(51);
    expect(gained).toBeLessThanOrEqual(57);
    // The absolute gain is unchanged by the 2026-2027 work — only the
    // denominator moved, because migration 0036 removed two electives the
    // guide no longer lists. Same numerator over a smaller `before` is a
    // slightly higher percentage (43.2 for FPP/AD), not a wider blast radius.
    const pct = (gained / before) * 100;
    expect(pct).toBeGreaterThanOrEqual(34);
    // 44 -> 45: migration 0039 took ten retired electives out of `before`
    // without touching the numerator, so the ratio rose to 44.5 for ASM/MM.
    expect(pct).toBeLessThanOrEqual(45);
  });

  it("with no track chosen, the pool is every course still offered", () => {
    // Guard rail, not a feature: the TU Delft wizard sets a track at step 2, so
    // no production path should reach a pool builder with a null track. If one
    // ever does, it hands the AI the whole catalogue — minus the ten courses
    // TU Delft retired, which is the one narrowing that is not track-dependent.
    const on = poolOptionsFrom(TUD_RULES, null, null, true);
    const offered = tudelftCourses.filter((c) => !isDiscontinued(c));
    expect(offered).toHaveLength(tudelftCourses.length - 10);
    expect(tudelftCourses.filter((c) => isInElectivePool(c, on))).toHaveLength(offered.length);
  });

  it("no borrowable course carries a category, so PPD floors stay untouchable", () => {
    // ppdEcTotal/categoryMinimums key off course.category. Today 0 of the 63
    // borrowable core/profile courses has one, which is why this feature cannot
    // satisfy or breach a category floor. This test fails loudly the day
    // someone adds a category to a core course.
    const borrowable = tudelftCourses.filter((c) => c.type === "core" || c.type === "profile");
    expect(borrowable).toHaveLength(63);
    expect(borrowable.filter((c) => c.category !== undefined)).toEqual([]);
  });
});

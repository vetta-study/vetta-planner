// Tests for the curriculum-year lifecycle helpers, and for the two properties
// of the real TU Delft catalogue that the 2026-2027 reform has to satisfy:
// nothing the university still offers is marked retired, and the merge that
// produced the 15 EC ASM core is recorded in exactly one direction.
//
// Run with: npx vitest run src/lib/courseLifecycle.test.js

import { describe, expect, it } from "vitest";
import { COURSES as tudelftCourses } from "../data/courses.js";
import { isDiscontinued, mergedParts, replacedCodes, successorOf } from "./courseLifecycle.js";

describe("isDiscontinued", () => {
  it("is false for everything that does not say otherwise", () => {
    // The default has to be false for null, for a bare object and for the
    // string "false" a JSON round-trip could produce — every caller gates on
    // it, so a truthy accident would empty a tenant's Browse list.
    expect(isDiscontinued(null)).toBe(false);
    expect(isDiscontinued(undefined)).toBe(false);
    expect(isDiscontinued({ code: "X" })).toBe(false);
    expect(isDiscontinued({ code: "X", discontinued: false })).toBe(false);
    expect(isDiscontinued({ code: "X", discontinued: "false" })).toBe(false);
  });

  it("is true only for a strict boolean true", () => {
    expect(isDiscontinued({ code: "X", discontinued: true })).toBe(true);
  });
});

describe("replacedCodes", () => {
  it("always returns an array", () => {
    expect(replacedCodes(null)).toEqual([]);
    expect(replacedCodes({ code: "X" })).toEqual([]);
    expect(replacedCodes({ code: "X", replaces: "AE4ASM002" })).toEqual([]);
    expect(replacedCodes({ code: "X", replaces: ["A", "B"] })).toEqual(["A", "B"]);
  });
});

describe("successorOf", () => {
  const catalogue = [{ code: "NEW", replaces: ["OLD1", "OLD2"] }, { code: "OTHER" }];

  it("finds the course that names this code", () => {
    expect(successorOf("OLD2", catalogue).code).toBe("NEW");
  });

  it("returns null when the university dropped the course outright", () => {
    expect(successorOf("GONE", catalogue)).toBe(null);
  });

  it("returns null rather than throwing on a missing code or catalogue", () => {
    expect(successorOf(null, catalogue)).toBe(null);
    expect(successorOf("OLD1", undefined)).toBe(null);
  });
});

// These pin the catalogue itself, not the helpers. Migration 0039 wrote the
// same values into the `courses` table; if the two ever disagree, the fixture
// is what every unit test in this repo reasons about, so it is worth a guard.
describe("TU Delft 2026-2027 catalogue", () => {
  const byCode = new Map(tudelftCourses.map((c) => [c.code, c]));
  const retired = tudelftCourses.filter(isDiscontinued);

  it("marks the ten courses TU Delft retired for 2026-2027", () => {
    expect(retired.map((c) => c.code).sort()).toEqual(
      [
        "AE4185",
        "AE4261",
        "AE4870B",
        "AE4ASM001",
        "AE4ASM002",
        "AE4ASM004",
        "AE4ASM101TU-22",
        "AE4ASM521",
        "AE4W13",
        "ET4378",
      ].sort()
    );
  });

  it("never marks a compulsory course retired", () => {
    // A retired core or profile course would be demanded by isCompulsory and
    // refused by every pool at the same time — an unsatisfiable plan.
    expect(retired.filter((c) => c.type !== "elective")).toEqual([]);
  });

  it("keeps AE4ASM003 offered — it survives for FPP and Space", () => {
    // The single most tempting wrong edit here. AE4ASM010 merges it for ASM
    // students, but the study guide still lists it under FPP Preferred
    // Electives and Electives Space, so it must stay addable.
    expect(isDiscontinued(byCode.get("AE4ASM003"))).toBe(false);
    expect(byCode.get("AE4ASM003").tracks).toContain("FPP");
  });

  it("records the ASM core merge that turned three courses into one 15 EC box", () => {
    const core = byCode.get("AE4ASM010");
    expect(core.ec).toBe(15);
    expect(core.type).toBe("core");
    expect(replacedCodes(core)).toEqual(["AE4ASM002", "AE4ASM003", "AE4ASM004"]);
  });

  it("gives every retired course with a successor a reachable one", () => {
    // The inverse lookup is derived, not stored, so this is the only thing
    // standing between a typo in `replaces` and a silently missing note.
    for (const code of ["AE4ASM002", "AE4ASM004", "AE4ASM521", "AE4W13", "AE4261"]) {
      const s = successorOf(code, tudelftCourses);
      expect(s, `no successor found for ${code}`).toBeTruthy();
      expect(isDiscontinued(s)).toBe(false);
    }
  });

  it("never names a live course as replaced by a retired one", () => {
    for (const c of tudelftCourses) {
      for (const old of replacedCodes(c)) {
        expect(byCode.has(old), `${c.code} replaces unknown ${old}`).toBe(true);
        expect(isDiscontinued(c), `${c.code} is retired but claims to replace ${old}`).toBe(false);
      }
    }
  });

  it("corrects AE4ASM517 to a one-quarter course offered twice", () => {
    // Guide duration 1, start periods 1 and 3. span 2 drew it across Q1-Q2 or
    // Q3-Q4 and blocked a quarter the student actually has free.
    const c = byCode.get("AE4ASM517");
    expect(c.span).toBe(1);
    expect(c.quarters).toEqual([1, 3]);
  });
});

// ── mergedParts ──────────────────────────────────────────────────────────────
// The founder asked for the 15 EC ASM box to be "each course with its own box".
// It cannot be separate PLAN boxes — AE4ASM010 is one code, one registration,
// one combined assessment — but it can show its real parts. These pin that the
// parts are resolved from real catalogue rows and never invented.
describe("mergedParts", () => {
  const catalogue = [
    { code: "NEW", replaces: ["OLD1", "OLD2"] },
    { code: "OLD1", name: "First part", desc: "d1" },
    { code: "OLD2", name: "Second part", desc: "d2" },
    { code: "RENAMED", replaces: ["GONE"] },
    { code: "GONE", name: "Old name" },
    { code: "HALF", replaces: ["OLD1", "MISSING"] },
  ];

  it("resolves a merge to the real predecessor rows, in the stored order", () => {
    const parts = mergedParts(catalogue[0], catalogue);
    expect(parts.map((p) => p.code)).toEqual(["OLD1", "OLD2"]);
    expect(parts[0].name).toBe("First part");
  });

  it("returns nothing for a single-predecessor rename", () => {
    // AE4W13 -> AE4W32 and AE4261 -> AE4261-26 are reissues, not merges.
    // Showing the old description as "what is inside" would be a plain lie.
    expect(mergedParts(catalogue[3], catalogue)).toEqual([]);
  });

  it("returns nothing rather than a partial list", () => {
    // Two of three sprints presented as the whole course is worse than the
    // plain "replaces A, B, C" fallback.
    expect(mergedParts(catalogue[5], catalogue)).toEqual([]);
  });

  it("returns nothing for an ordinary course or a missing catalogue", () => {
    expect(mergedParts({ code: "X" }, catalogue)).toEqual([]);
    expect(mergedParts(catalogue[0], undefined)).toEqual([]);
    expect(mergedParts(null, catalogue)).toEqual([]);
  });

  it("gives the real ASM core three named, described parts", () => {
    const core = tudelftCourses.find((c) => c.code === "AE4ASM010");
    const parts = mergedParts(core, tudelftCourses);
    expect(parts.map((p) => p.code)).toEqual(["AE4ASM002", "AE4ASM003", "AE4ASM004"]);
    for (const p of parts) {
      expect(p.name, `${p.code} has no name`).toBeTruthy();
      expect(p.desc, `${p.code} has no description to show`).toBeTruthy();
    }
  });

  it("is the only merged course in the TU Delft catalogue", () => {
    // The other three `replaces` entries are single-predecessor reissues. If a
    // future curriculum year adds a second merge, this failing tells us to
    // look at whether the parts box reads well for it too.
    const merged = tudelftCourses.filter((c) => mergedParts(c, tudelftCourses).length > 0);
    expect(merged.map((c) => c.code)).toEqual(["AE4ASM010"]);
  });
});

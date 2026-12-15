// @vitest-environment jsdom
// docs/course-search-plan.md §6.4, §7, §9, §13, §14.
//
// Against the REAL engine, not a mock. The three claims this hook exists to
// keep — a synchronous result, one ranked query per query, and a search box
// that still works before the index does — are all claims about how the hook
// and engine.js behave together, and a stubbed engine would assert none of
// them. The index is built once in beforeAll and every scenario that needs a
// cold index simply passes a different array reference, because getIndex()
// memoises on identity.
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { getIndex } from "../lib/search/engine.js";
import { EMPTY_STATE_VERDICT } from "../lib/search/rank.js";
import { useCourseSearch } from "./useCourseSearch.js";

// Small, but shaped like the real catalogues: descriptions that carry terms
// the title does not, curated tags, and one course whose German block is the
// only place a term appears.
const CATALOGUE = [
  {
    code: "AE1000",
    name: "Aerodynamics of Aircraft",
    tags: ["aerodynamics", "aerospace"],
    desc: "Potential flow, airfoil theory and the integral equation for lifting surfaces.",
    assessment: "Written exam of ninety minutes.",
    expectedKnowledge: "Fluid Mechanics I",
    i18n: { de: { name: "Flugzeugaerodynamik", desc: "Potentialströmung und Profiltheorie." } },
  },
  {
    code: "AE2000",
    name: "Rocket Propulsion",
    tags: ["propulsion"],
    desc: "Chemical rocket engines, nozzle design and specific impulse.",
    assessment: "Oral exam.",
  },
  {
    code: "AE3000",
    name: "Structures and Materials",
    tags: ["structures"],
    desc: "Load paths in thin-walled structures and composite laminates.",
  },
  {
    code: "AE4000",
    name: "Unmanned Aerial Systems",
    tags: ["uav"],
    desc: "Design and operation of unmanned aerial vehicles for urban missions.",
  },
  {
    code: "AE5000",
    name: "Flight Dynamics",
    tags: ["control"],
    desc: "Stability and control of fixed-wing aircraft.",
  },
  {
    code: "AE6000",
    name: "Spacecraft Attitude Control",
    tags: ["space", "control"],
    desc: "Attitude determination and control for satellites.",
  },
];

const ON = { enabled: true };
const codesOf = (courses) => courses.map((c) => c.code);
const byCode = (code) => CATALOGUE.find((c) => c.code === code);

function mount(props) {
  return renderHook((p) => useCourseSearch(p.courses, p.query, p.config), { initialProps: props });
}

// A cold catalogue: same rows, a new array identity, so getIndex() has never
// seen it and its handle is not ready during a synchronous test body.
const cold = () => CATALOGUE.slice();

let index;
beforeAll(async () => {
  index = getIndex(CATALOGUE);
  await index.whenReady();
  expect(index.buildError).toBeNull();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("useCourseSearch — returns synchronously (§9)", () => {
  it("has ranked results on the very first render, with nothing awaited", () => {
    // §9's whole reason: BrowseElectives writes latestRef every render and the
    // browse_searched debounce reads it at fire time. A result that arrived a
    // tick later would let that timer log a substring count as a ranked one.
    const { result } = mount({ courses: CATALOGUE, query: "nozzle", config: ON });
    expect(result.current.ready).toBe(true);
    expect(result.current.mode).toBe("strict");
    expect(codesOf(result.current.results)).toEqual(["AE2000"]);
    expect(result.current.matchCount).toBe(1);
  });

  it("has a legacy result on the very first render while the index is cold", () => {
    const { result } = mount({ courses: cold(), query: "aero", config: ON });
    expect(result.current.ready).toBe(false);
    expect(result.current.mode).toBe("legacy");
    expect(codesOf(result.current.results)).toEqual(["AE1000"]);
  });
});

describe("useCourseSearch — the legacy substring fallback (§13, §14)", () => {
  it("uses the same name/code/tags predicate BrowseElectives has today", () => {
    const { result } = mount({ courses: cold(), query: "AERO", config: ON });
    // Case-insensitive, and matching on the tag "aerospace" as well as the name.
    expect(codesOf(result.current.results)).toEqual(["AE1000"]);
  });

  it("does NOT read descriptions while it is the fallback", () => {
    // "nozzle" lives only in AE2000's description — the exact defect the
    // ranked index fixes, and the exact thing the fallback must not pretend
    // to do, or the result list would change under the student when the
    // index lands.
    const { result } = mount({ courses: cold(), query: "nozzle", config: ON });
    expect(result.current.results).toEqual([]);
    expect(result.current.matchCount).toBe(0);
    expect(result.current.mode).toBe("legacy");
  });

  it("takes the identical path when the tenant has ranked search off", () => {
    // Same array as the ready case, so the ONLY difference is the config.
    const { result } = mount({ courses: CATALOGUE, query: "nozzle", config: { enabled: false } });
    expect(result.current.ready).toBe(false);
    expect(result.current.mode).toBe("legacy");
    expect(result.current.results).toEqual([]);
  });

  it("treats a missing config block as off", () => {
    const { result } = mount({ courses: CATALOGUE, query: "nozzle", config: undefined });
    expect(result.current.mode).toBe("legacy");
    expect(result.current.results).toEqual([]);
  });

  it("never consults the index for a disabled tenant", () => {
    const spy = vi.spyOn(index, "searchStrict");
    mount({ courses: CATALOGUE, query: "nozzle", config: { enabled: false } });
    expect(spy).not.toHaveBeenCalled();
  });
});

describe("useCourseSearch — an empty box is not a search (§6.4)", () => {
  it("passes the catalogue array through by identity", () => {
    const { result } = mount({ courses: CATALOGUE, query: "", config: ON });
    expect(result.current.results).toBe(CATALOGUE);
    expect(result.current.matchCount).toBe(CATALOGUE.length);
    expect(result.current.verdict).toBe(EMPTY_STATE_VERDICT.HAS_RESULTS);
  });

  it("passes the filtered candidates through by identity, in their order", () => {
    const filtered = [byCode("AE3000"), byCode("AE1000")];
    const { result } = mount({ courses: CATALOGUE, query: "", config: { ...ON, filtered } });
    expect(result.current.results).toBe(filtered);
  });
});

describe("useCourseSearch — the ranked query runs once per query, not per render (§13)", () => {
  it("does not re-run the engine when only the filter candidates change", async () => {
    const spy = vi.spyOn(index, "searchStrict");
    const { result, rerender } = mount({
      courses: CATALOGUE,
      query: "propulsion",
      config: { ...ON, filtered: CATALOGUE.slice() },
    });
    // Flushed before counting, on purpose: the readiness effect resolves a
    // promise, so a synchronous count would pass even if mounting against an
    // already-built index ran the query a second time when that effect landed.
    await act(async () => {});
    expect(spy).toHaveBeenCalledTimes(1);
    expect(codesOf(result.current.results)).toEqual(["AE2000"]);

    // BrowseElectives recomputes `filt` unmemoised on every render, so this
    // is what every filter click, plan mutation and progress fetch looks
    // like from in here: a brand-new candidate array, the same query.
    for (let i = 0; i < 5; i++) {
      rerender({ courses: CATALOGUE, query: "propulsion", config: { ...ON, filtered: CATALOGUE.slice() } });
    }
    await act(async () => {});
    expect(spy).toHaveBeenCalledTimes(1);
    expect(codesOf(result.current.results)).toEqual(["AE2000"]);

    // A new query is the one thing that must run it again.
    rerender({ courses: CATALOGUE, query: "nozzle", config: { ...ON, filtered: CATALOGUE.slice() } });
    await act(async () => {});
    expect(spy).toHaveBeenCalledTimes(2);
    expect(codesOf(result.current.results)).toEqual(["AE2000"]);
  });

  it("still reflects a filter change on the render it happens", () => {
    // The engine result is cached; the intersection is not. §6.4's filters
    // must keep their exact meaning on every render.
    const { result, rerender } = mount({
      courses: CATALOGUE,
      query: "control",
      config: { ...ON, filtered: CATALOGUE.slice() },
    });
    expect(codesOf(result.current.results).length).toBeGreaterThan(1);

    rerender({ courses: CATALOGUE, query: "control", config: { ...ON, filtered: [byCode("AE6000")] } });
    expect(codesOf(result.current.results)).toEqual(["AE6000"]);
  });
});

describe("useCourseSearch — match_count is measured before the filters (§9)", () => {
  it("reports the catalogue-wide hit count while the rendered list is empty", () => {
    const { result } = mount({
      courses: CATALOGUE,
      query: "control",
      config: { ...ON, filtered: [byCode("AE2000")] },
    });
    expect(result.current.results).toEqual([]);
    expect(result.current.matchCount).toBeGreaterThan(0);
  });
});

describe("useCourseSearch — empty-state verdicts (§7)", () => {
  it("HAS_RESULTS when the query matched and the filters kept something", () => {
    const { result } = mount({ courses: CATALOGUE, query: "nozzle", config: { ...ON, filtered: CATALOGUE.slice() } });
    expect(result.current.verdict).toBe(EMPTY_STATE_VERDICT.HAS_RESULTS);
  });

  it("FILTERED_OUT when the query matched and the filters hid every one", () => {
    // The row worth building: today this is indistinguishable from "this
    // course does not exist", and its fix is one click the student already has.
    const { result } = mount({
      courses: CATALOGUE,
      query: "nozzle",
      config: { ...ON, filtered: [byCode("AE1000")] },
    });
    expect(result.current.results).toEqual([]);
    expect(result.current.matchCount).toBe(1);
    expect(result.current.verdict).toBe(EMPTY_STATE_VERDICT.FILTERED_OUT);
  });

  // 07 §5 S1.3: two words no single course carries used to go straight to
  // rescue; soft AND now drops one and keeps the answer a ranked match.
  it("relaxes a two-word query no course fully satisfies instead of rescuing it", () => {
    const { result } = mount({ courses: CATALOGUE, query: "aerodynamics propulsion", config: ON });
    expect(result.current.mode).toBe("relaxed");
    expect(result.current.results.length).toBeGreaterThan(0);
    expect(result.current.matchCount).toBe(result.current.results.length);
    expect(result.current.verdict).toBe(EMPTY_STATE_VERDICT.HAS_RESULTS);
  });

  it("RESCUE_RESULTS when nothing matched strictly but near misses exist", () => {
    // No course carries all three terms, so the AND pass is empty; the number
    // switches soft AND off (a digit marks a code or quantity), and the OR
    // rescue pass finds the two that carry one word each.
    const { result } = mount({ courses: CATALOGUE, query: "aerodynamics propulsion 2099", config: ON });
    expect(result.current.results).toEqual([]);
    expect(result.current.matchCount).toBe(0);
    expect(result.current.mode).toBe("rescue");
    expect(result.current.verdict).toBe(EMPTY_STATE_VERDICT.RESCUE_RESULTS);
    expect(result.current.rescueResults.length).toBeGreaterThan(0);
    expect(result.current.rescueResults.length).toBeLessThanOrEqual(5);
  });

  it("keeps the rescue offer inside the student's own filters", () => {
    const { result } = mount({
      courses: CATALOGUE,
      query: "aerodynamics propulsion 2099",
      config: { ...ON, filtered: [byCode("AE2000")] },
    });
    expect(codesOf(result.current.rescueResults)).toEqual(["AE2000"]);
  });

  // 07 §5 S1.8: the population facet pills count over while a query is typed.
  it("hands back the pre-filter matched courses for facet counts, and null without a match", () => {
    const typed = mount({ courses: CATALOGUE, query: "control", config: { ...ON, filtered: [] } });
    expect(codesOf(typed.result.current.matchedCourses)).toEqual(expect.arrayContaining(["AE5000", "AE6000"]));
    expect(typed.result.current.results).toEqual([]);
    cleanup();
    expect(mount({ courses: CATALOGUE, query: "", config: ON }).result.current.matchedCourses).toBeNull();
    cleanup();
    expect(mount({ courses: CATALOGUE, query: "zzzzqqqq", config: ON }).result.current.matchedCourses).toBeNull();
  });

  it("RESCUE_EMPTY when the relaxed pass finds nothing either", () => {
    const { result } = mount({ courses: CATALOGUE, query: "zzzzqqqq", config: ON });
    expect(result.current.results).toEqual([]);
    expect(result.current.rescueResults).toEqual([]);
    expect(result.current.matchCount).toBe(0);
    expect(result.current.verdict).toBe(EMPTY_STATE_VERDICT.RESCUE_EMPTY);
  });

  it("NO_QUERY_FILTERED when there is no query and the filters exclude everything", () => {
    const { result } = mount({ courses: CATALOGUE, query: "", config: { ...ON, filtered: [] } });
    expect(result.current.verdict).toBe(EMPTY_STATE_VERDICT.NO_QUERY_FILTERED);
  });

  it("NO_QUERY_FILTERED on the legacy path too, so the off-branch says the same thing", () => {
    const { result } = mount({ courses: CATALOGUE, query: "", config: { enabled: false, filtered: [] } });
    expect(result.current.verdict).toBe(EMPTY_STATE_VERDICT.NO_QUERY_FILTERED);
  });

  it("FILTERED_OUT on the legacy path, so the off-branch keeps the new empty state honest", () => {
    const { result } = mount({
      courses: CATALOGUE,
      query: "aero",
      config: { enabled: false, filtered: [byCode("AE2000")] },
    });
    expect(result.current.matchCount).toBe(1);
    expect(result.current.verdict).toBe(EMPTY_STATE_VERDICT.FILTERED_OUT);
  });
});

describe("useCourseSearch — snippetFor (§8)", () => {
  it("returns a description snippet for a course matched on its description", () => {
    const { result } = mount({ courses: CATALOGUE, query: "nozzle", config: ON });
    const snippet = result.current.snippetFor(byCode("AE2000"));
    expect(snippet.field).toBe("desc");
    expect(snippet.text).toContain("nozzle");
    expect(snippet.ranges.length).toBeGreaterThan(0);
  });

  it("returns null for a title match and for a course that never matched", () => {
    // "flight" is in AE5000's title and in none of its other fields, so this
    // is the title-only case — the line would be noise and §8 suppresses it.
    // AE1000 never matched at all, which is the other way to get null.
    const { result } = mount({ courses: CATALOGUE, query: "flight", config: ON });
    expect(codesOf(result.current.results)).toContain("AE5000");
    expect(result.current.snippetFor(byCode("AE5000"))).toBeNull();
    expect(result.current.snippetFor(byCode("AE1000"))).toBeNull();
  });

  it("returns null on the legacy path, which has no per-field match data", () => {
    const { result } = mount({ courses: cold(), query: "aero", config: ON });
    expect(result.current.snippetFor(byCode("AE1000"))).toBeNull();
  });

  it("survives a course object with no code", () => {
    const { result } = mount({ courses: CATALOGUE, query: "nozzle", config: ON });
    expect(result.current.snippetFor(undefined)).toBeNull();
    expect(result.current.snippetFor({})).toBeNull();
  });
});

describe("useCourseSearch — the index lands and the hook upgrades itself", () => {
  it("goes from legacy to strict once the idle build finishes, with no query change", async () => {
    const courses = cold();
    const { result, rerender } = mount({ courses, query: "nozzle", config: ON });
    expect(result.current.mode).toBe("legacy");
    expect(result.current.results).toEqual([]);

    await act(async () => {
      await getIndex(courses).whenReady();
    });
    rerender({ courses, query: "nozzle", config: ON });

    expect(result.current.ready).toBe(true);
    expect(result.current.mode).toBe("strict");
    expect(codesOf(result.current.results)).toEqual(["AE2000"]);
  });
});

describe("useCourseSearch — bilingual reach (§5)", () => {
  it("finds a course by a term that only its German block carries", () => {
    const { result } = mount({ courses: CATALOGUE, query: "Profiltheorie", config: ON });
    expect(codesOf(result.current.results)).toEqual(["AE1000"]);
  });

  it("names the field but quotes nothing when the match was in the other language", () => {
    // §8: never show German prose to a reader of the English card.
    const { result } = mount({ courses: CATALOGUE, query: "Profiltheorie", config: ON });
    const snippet = result.current.snippetFor(byCode("AE1000"));
    expect(snippet).toEqual({ field: "desc", text: null, ranges: [] });
  });
});

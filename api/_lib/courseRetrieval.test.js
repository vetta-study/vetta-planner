import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { excludeDismissedIfNarrow, scoreCoursesForContext, tokenize } from "./courseRetrieval.js";

function course(code, extra) {
  return { code, name: code, tags: [], ...extra };
}

describe("tokenize", () => {
  it("lowercases, splits on non-alphanumeric, and drops 1-char tokens", () => {
    // "dynamics" folds to "dynamic" (H2 suffix-fold); "cfd" is itself a
    // domain acronym (H2) so its spelled-out expansion is appended too.
    expect(tokenize("CFD & Aero-dynamics!")).toEqual(["cfd", "aero", "dynamic", "computational", "fluid", "dynamic"]);
  });
  // (expansion words are folded too — "dynamics" -> "dynamic" — so the
  // acronym and spelled-out forms always converge on the same tokens.)

  it("keeps short technical acronyms (ML, AI, FEA) that extractKeywords would drop, and expands them (H2)", () => {
    // "analysis" is folded to "analysi" by the light suffix-fold (it's a
    // known, accepted imprecision of a cheap non-Porter stemmer — see
    // foldSuffix's doc comment); applied consistently to both queries and
    // documents, so match quality is unaffected even though the token looks odd.
    expect(tokenize("ML AI FEA")).toEqual([
      "ml",
      "ai",
      "fea",
      "machine",
      "learning",
      "artificial",
      "intelligence",
      "finite",
      "element",
      "analysi",
    ]);
  });

  it("returns [] for empty/nullish input", () => {
    expect(tokenize("")).toEqual([]);
    expect(tokenize(null)).toEqual([]);
    expect(tokenize(undefined)).toEqual([]);
  });

  describe("synonym/acronym expansion (H2)", () => {
    it("expands an acronym into its spelled-out phrase", () => {
      expect(tokenize("ML")).toEqual(["ml", "machine", "learning"]);
    });

    it("expands a spelled-out phrase into its acronym", () => {
      expect(tokenize("machine learning")).toEqual(["machine", "learning", "ml"]);
    });

    it("expands a 3-word phrase (CFD) in both directions", () => {
      expect(tokenize("computational fluid dynamics")).toContain("cfd");
      expect(tokenize("cfd")).toEqual(expect.arrayContaining(["computational", "fluid", "dynamic"]));
    });
  });

  describe("suffix-fold / light stemming (H2)", () => {
    it("folds a plural to its singular stem when the stem is long enough", () => {
      expect(tokenize("aerodynamics")).toEqual(["aerodynamic"]);
    });

    it("does not fold short words or words ending in double-s", () => {
      expect(tokenize("class")).toEqual(["class"]);
    });
  });

  describe("UK/US spelling normalization (H2)", () => {
    it("normalizes a UK spelling to its US canonical form", () => {
      expect(tokenize("optimisation")).toEqual(["optimization"]);
      expect(tokenize("colour")).toEqual(["color"]);
    });

    it("matches regardless of which spelling was used", () => {
      expect(tokenize("optimisation")).toEqual(tokenize("optimization"));
    });
  });

  describe("German stopwords (H2)", () => {
    it("drops German function words the same way English ones are dropped", () => {
      expect(tokenize("die Masterarbeit und das Semesterarbeit")).toEqual(["masterarbeit", "semesterarbeit"]);
    });
  });
});

describe("scoreCoursesForContext", () => {
  it("ranks a clearly-relevant course above an irrelevant one", () => {
    const courses = [
      course("AE_IRRELEVANT", { name: "Underwater Basket Weaving", tags: ["crafts"] }),
      course("AE_RELEVANT", { name: "Aerodynamics and CFD", tags: ["aerodynamics", "cfd"] }),
    ];
    const ranked = scoreCoursesForContext(courses, "aerodynamics CFD engineer");
    expect(ranked[0].course.code).toBe("AE_RELEVANT");
    expect(ranked[0].score).toBeGreaterThan(ranked[1].score);
  });

  it("scores a tag match higher than a description-only match for the same term", () => {
    const tagMatch = course("TAG", { name: "Course A", tags: ["propulsion"], description: "" });
    const descOnlyMatch = course("DESC", { name: "Course B", tags: [], description: "propulsion systems overview" });
    const ranked = scoreCoursesForContext([tagMatch, descOnlyMatch], "propulsion");
    const tagScore = ranked.find((r) => r.course.code === "TAG").score;
    const descScore = ranked.find((r) => r.course.code === "DESC").score;
    expect(tagScore).toBeGreaterThan(descScore);
  });

  it("does not apply the accept-rate boost when sampleSize < 5", () => {
    const c = course("AE1", { name: "Aerodynamics", tags: ["aerodynamics"] });
    const withoutStats = scoreCoursesForContext([c], "aerodynamics")[0].score;
    const withLowSample = scoreCoursesForContext([c], "aerodynamics", {
      aiCourseStats: { AE1: { acceptanceRate: 95, sampleSize: 4 } },
    })[0].score;
    expect(withLowSample).toBeCloseTo(withoutStats, 10);
  });

  it("applies a boost within [0.85x, 1.15x] scaled by acceptance rate once sampleSize >= 5", () => {
    const c = course("AE1", { name: "Aerodynamics", tags: ["aerodynamics"] });
    const base = scoreCoursesForContext([c], "aerodynamics")[0].score;

    const highAccept = scoreCoursesForContext([c], "aerodynamics", {
      aiCourseStats: { AE1: { acceptanceRate: 100, sampleSize: 10 } },
    })[0].score;
    const lowAccept = scoreCoursesForContext([c], "aerodynamics", {
      aiCourseStats: { AE1: { acceptanceRate: 0, sampleSize: 10 } },
    })[0].score;

    expect(highAccept).toBeCloseTo(base * 1.15, 10);
    expect(lowAccept).toBeCloseTo(base * 0.85, 10);
  });

  it("never lets the accept-rate boost create a nonzero score out of zero relevance (non-cold-start: another course has positive raw score)", () => {
    // A second, genuinely relevant course keeps this out of the cold-start
    // branch (which only fires when EVERY candidate's raw score is 0) — this
    // test now describes only the ordinary "some signal, some not" case; the
    // all-zero case is covered by the cold-start tests below.
    const zero = course("AE1", { name: "Unrelated", tags: ["unrelated"] });
    const relevant = course("AE2", { name: "Aerodynamics", tags: ["aerodynamics"] });
    const scored = scoreCoursesForContext([zero, relevant], "aerodynamics", {
      aiCourseStats: { AE1: { acceptanceRate: 100, sampleSize: 50 } },
    });
    expect(scored.find((r) => r.course.code === "AE1").score).toBe(0);
  });

  it("is a stable sort — ties keep original order when there is no signal", () => {
    const courses = [course("A"), course("B"), course("C")];
    const ranked = scoreCoursesForContext(courses, "");
    expect(ranked.map((r) => r.course.code)).toEqual(["A", "B", "C"]);
  });

  describe("cold-start fallback (H1)", () => {
    it("ranks by accept-rate descending when the query is empty and some courses have a reliable sample", () => {
      const courses = [course("A"), course("B"), course("C"), course("D")];
      const ranked = scoreCoursesForContext(courses, "", {
        aiCourseStats: {
          A: { acceptanceRate: 40, sampleSize: 10 },
          C: { acceptanceRate: 90, sampleSize: 10 },
        },
      });
      // C (90%) and A (40%) have a reliable sample and are ranked by rate
      // descending, first; B and D (no reliable sample) keep their original
      // catalogue order after them.
      expect(ranked.map((r) => r.course.code)).toEqual(["C", "A", "B", "D"]);
    });

    it("ranks by accept-rate descending when every candidate's raw lexical score is 0, even with a non-empty query", () => {
      const courses = [
        course("A", { name: "Unrelated One", tags: ["unrelated"] }),
        course("B", { name: "Unrelated Two", tags: ["unrelated"] }),
      ];
      const ranked = scoreCoursesForContext(courses, "aerodynamics", {
        aiCourseStats: { B: { acceptanceRate: 80, sampleSize: 10 } },
      });
      expect(ranked.map((r) => r.course.code)).toEqual(["B", "A"]);
    });

    it("preserves catalogue order among courses without a reliable sample, even when their acceptanceRate field exists but sampleSize is too low", () => {
      const courses = [course("A"), course("B"), course("C")];
      const ranked = scoreCoursesForContext(courses, "", {
        aiCourseStats: { A: { acceptanceRate: 99, sampleSize: 2 } },
      });
      expect(ranked.map((r) => r.course.code)).toEqual(["A", "B", "C"]);
    });
  });

  describe("retrieval language upgrade (H2)", () => {
    it('query "machine learning" matches a course tagged "ML"', () => {
      const courses = [
        course("IRRELEVANT", { name: "Underwater Basket Weaving", tags: ["crafts"] }),
        course("ML1", { name: "Intro to ML", tags: ["ML"] }),
      ];
      const ranked = scoreCoursesForContext(courses, "machine learning");
      expect(ranked[0].course.code).toBe("ML1");
      expect(ranked[0].score).toBeGreaterThan(0);
    });

    it('query "aerodynamics" matches a course tagged/named "aerodynamic"', () => {
      const courses = [
        course("IRRELEVANT", { name: "Underwater Basket Weaving", tags: ["crafts"] }),
        course("AE1", { name: "Aerodynamic Design", tags: ["aerodynamic"] }),
      ];
      const ranked = scoreCoursesForContext(courses, "aerodynamics");
      expect(ranked[0].course.code).toBe("AE1");
      expect(ranked[0].score).toBeGreaterThan(0);
    });

    it("does not let German stopwords inflate docLen / distort length normalization", () => {
      const germanHeavy = course("DE1", {
        name: "Aerodynamik",
        tags: ["aerodynamik"],
        description:
          "Die und das Semesterarbeit für den Studenten mit von im des eine einen zur zum oder ist sich auch sind Aerodynamik.",
      });
      const scoreWithGerman = scoreCoursesForContext([germanHeavy], "aerodynamik")[0].score;

      const sameWithoutFiller = course("DE2", {
        name: "Aerodynamik",
        tags: ["aerodynamik"],
        description: "Semesterarbeit Studenten Aerodynamik.",
      });
      const scoreWithoutFiller = scoreCoursesForContext([sameWithoutFiller], "aerodynamik")[0].score;

      // Both descriptions contribute the same non-stopword content tokens
      // (Semesterarbeit, Studenten, Aerodynamik) — the German function words
      // in the first must not count toward docLen, so the two scores match.
      expect(scoreWithGerman).toBeCloseTo(scoreWithoutFiller, 10);
    });
  });

  describe("dismissed-course retrieval penalty (H5)", () => {
    it("halves the score of a dismissed course rather than removing it", () => {
      const c = course("AE1", { name: "Aerodynamics", tags: ["aerodynamics"] });
      const base = scoreCoursesForContext([c], "aerodynamics")[0].score;
      const penalized = scoreCoursesForContext([c], "aerodynamics", { dismissedCodes: ["AE1"] })[0].score;
      expect(penalized).toBeCloseTo(base * 0.5, 10);
    });

    it("does not penalize a course that isn't in dismissedCodes", () => {
      const c = course("AE1", { name: "Aerodynamics", tags: ["aerodynamics"] });
      const base = scoreCoursesForContext([c], "aerodynamics")[0].score;
      const notDismissed = scoreCoursesForContext([c], "aerodynamics", { dismissedCodes: ["AE_OTHER"] })[0].score;
      expect(notDismissed).toBeCloseTo(base, 10);
    });

    it("does not crash or drop the dismissed course in the cold-start branch (raw score is 0 for every candidate there, so the penalty is a no-op multiplier on 0)", () => {
      const courses = [course("A"), course("B")];
      const ranked = scoreCoursesForContext(courses, "", {
        aiCourseStats: { A: { acceptanceRate: 90, sampleSize: 10 }, B: { acceptanceRate: 80, sampleSize: 10 } },
        dismissedCodes: ["A"],
      });
      expect(ranked.map((r) => r.course.code).sort()).toEqual(["A", "B"]);
    });

    it("accepts a Set for dismissedCodes as well as an array", () => {
      const c = course("AE1", { name: "Aerodynamics", tags: ["aerodynamics"] });
      const base = scoreCoursesForContext([c], "aerodynamics")[0].score;
      const penalized = scoreCoursesForContext([c], "aerodynamics", { dismissedCodes: new Set(["AE1"]) })[0].score;
      expect(penalized).toBeCloseTo(base * 0.5, 10);
    });
  });
});

// Real catalogue rows, not hand fixtures: the fixtures above pass
// `description`, which is exactly how the `course.description` read hid for
// months that no catalogue row has that field — rows carry `desc`
// (scripts/catalogues/*.json, api/_lib/tenantCatalogueCache.js). Studyguide
// 07 §2.4 / S1.7.
describe("scoreCoursesForContext on real catalogue rows", () => {
  const tum = JSON.parse(readFileSync(new URL("../../scripts/catalogues/tum.json", import.meta.url), "utf8"));
  const rows = ["MW1628", "MW0007", "LRG0100", "MW0357"].map((code) => tum.courses.find((c) => c.code === code));

  it("uses rows that carry `desc` and no `description`", () => {
    for (const row of rows) {
      expect(typeof row.desc).toBe("string");
      expect(row.description).toBeUndefined();
    }
  });

  it("scores a term that only a row's description contains", () => {
    const cfd = rows[0];
    // "numerical" is in Applied CFD's description, not its name or tags.
    expect(cfd.desc.toLowerCase()).toContain("numerical");
    expect(`${cfd.name} ${cfd.tags.join(" ")}`.toLowerCase()).not.toContain("numerical");
    const ranked = scoreCoursesForContext(rows, "numerical");
    const scoreOf = (code) => ranked.find((r) => r.course.code === code).score;
    expect(scoreOf("MW1628")).toBeGreaterThan(0);
    expect(ranked[0].course.code).toBe("MW1628");
  });
});

describe("excludeDismissedIfNarrow", () => {
  function scoredList(codes) {
    return codes.map((code) => ({ course: course(code), score: 1 }));
  }

  it("hard-excludes dismissed codes when they're a small slice of the candidate pool (<20%)", () => {
    // 10-course pool, 1 dismissed (10%) — below the 20% threshold.
    const scored = scoredList(["A", "B", "C", "D", "E", "F", "G", "H", "I", "J"]);
    const result = excludeDismissedIfNarrow(scored, ["A"], 10);
    expect(result.map((r) => r.course.code)).not.toContain("A");
    expect(result).toHaveLength(9);
  });

  it("keeps dismissed codes in the pool (already penalized, not excluded) when they're a large slice of the pool (>=20%)", () => {
    // 5-course pool, 2 dismissed (40%) — at/above the 20% threshold: hard
    // excluding would self-starve an already-narrow catalogue.
    const scored = scoredList(["A", "B", "C", "D", "E"]);
    const result = excludeDismissedIfNarrow(scored, ["A", "B"], 5);
    expect(result.map((r) => r.course.code)).toContain("A");
    expect(result.map((r) => r.course.code)).toContain("B");
    expect(result).toHaveLength(5);
  });

  it("is a no-op when there are no dismissed codes", () => {
    const scored = scoredList(["A", "B", "C"]);
    expect(excludeDismissedIfNarrow(scored, [], 3)).toEqual(scored);
    expect(excludeDismissedIfNarrow(scored, undefined, 3)).toEqual(scored);
  });

  it("accepts a Set for dismissedCodes", () => {
    const scored = scoredList(["A", "B", "C", "D", "E", "F", "G", "H", "I", "J"]);
    const result = excludeDismissedIfNarrow(scored, new Set(["A"]), 10);
    expect(result.map((r) => r.course.code)).not.toContain("A");
  });
});

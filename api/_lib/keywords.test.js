import { describe, expect, it } from "vitest";
import { extractKeywordFrequencies, extractKeywords } from "./keywords.js";

describe("extractKeywords", () => {
  it("returns an empty array for empty input", () => {
    expect(extractKeywords()).toEqual([]);
    expect(extractKeywords("")).toEqual([]);
    expect(extractKeywords(null, undefined, "")).toEqual([]);
  });

  it("lowercases and deduplicates tokens", () => {
    const result = extractKeywords("Aerodynamics AERODYNAMICS aerodynamics");
    expect(result).toEqual(["aerodynamics"]);
  });

  it("strips stop-words", () => {
    const result = extractKeywords("i want to study aerodynamics");
    expect(result).not.toContain("want");
    expect(result).not.toContain("study");
    expect(result).toContain("aerodynamics");
  });

  it("removes tokens shorter than 4 characters", () => {
    const result = extractKeywords("CFD composites");
    // 'cfd' is 3 chars → filtered out; 'composites' is kept
    expect(result).not.toContain("cfd");
    expect(result).toContain("composites");
  });

  it("joins multiple fields with a space", () => {
    const result = extractKeywords("propulsion", "autonomous systems", "python");
    expect(result).toContain("propulsion");
    expect(result).toContain("autonomous");
    expect(result).toContain("systems");
    expect(result).toContain("python");
  });

  it("caps output at 30 keywords", () => {
    // Build a string with 40 distinct 5-letter words
    const words = Array.from({ length: 40 }, (_, i) => `word${String(i).padStart(2, "0")}`);
    const result = extractKeywords(words.join(" "));
    expect(result.length).toBeLessThanOrEqual(30);
  });

  it("strips non-alphabetic characters", () => {
    const result = extractKeywords("aerospace-engineering! composites@2025");
    expect(result).toContain("composites");
    // digits stripped: "2025" → filtered; "aerospace" kept after hyphen split
    expect(result.every((w) => /^[a-z-]+$/.test(w))).toBe(true);
  });

  it("ignores null and undefined parts gracefully", () => {
    expect(() => extractKeywords(null, "aerodynamics", undefined)).not.toThrow();
    const result = extractKeywords(null, "aerodynamics", undefined);
    expect(result).toContain("aerodynamics");
  });

  it("drops words longer than course_keyword_affinity.keyword varchar(64)", () => {
    const long = "aerospace-structures-and-materials-for-reusable-launch-vehicle-systems";
    const result = extractKeywords(`${long} propulsion`);
    expect(result).toEqual(["propulsion"]);
  });
});

describe("extractKeywordFrequencies", () => {
  it("returns empty array for empty rows", () => {
    expect(extractKeywordFrequencies([])).toEqual([]);
  });

  it("counts keyword occurrences across rows", () => {
    const rows = [
      { interests: "aerodynamics composites", ambitions: null, skills: null },
      { interests: "aerodynamics propulsion", ambitions: null, skills: null },
    ];
    const result = extractKeywordFrequencies(rows);
    const aero = result.find((r) => r.word === "aerodynamics");
    expect(aero).toBeDefined();
    expect(aero.count).toBe(2);
  });

  it("ranks by frequency descending", () => {
    // extractKeywords deduplicates within a single row, so repeat across rows
    const rows = [
      { interests: "propulsion composites", ambitions: null, skills: null },
      { interests: "propulsion structures", ambitions: null, skills: null },
      { interests: "aerodynamics", ambitions: null, skills: null },
    ];
    const result = extractKeywordFrequencies(rows);
    // propulsion appears in 2 rows; aerodynamics in 1
    expect(result[0].word).toBe("propulsion");
    expect(result[0].count).toBe(2);
    const aero = result.find((r) => r.word === "aerodynamics");
    expect(aero?.count).toBe(1);
  });

  it("returns at most 20 keywords", () => {
    // Each row has many unique words
    const rows = Array.from({ length: 5 }, (_, i) => ({
      interests: Array.from({ length: 10 }, (__, j) => `keyword${i * 10 + j}`).join(" "),
      ambitions: null,
      skills: null,
    }));
    const result = extractKeywordFrequencies(rows);
    expect(result.length).toBeLessThanOrEqual(20);
  });

  it("combines interests, ambitions, and skills fields", () => {
    const rows = [{ interests: "aerodynamics", ambitions: "spacecraft", skills: "simulation" }];
    const result = extractKeywordFrequencies(rows);
    const words = result.map((r) => r.word);
    expect(words).toContain("aerodynamics");
    expect(words).toContain("spacecraft");
    expect(words).toContain("simulation");
  });
});

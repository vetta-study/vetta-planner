// Real Browse searches that came back empty during the TUM pilot (8–11 Oct
// 2026), replayed against the checked-in TUM catalogue through the same
// pipeline Browse renders. Each one below SHOULD have found the course named:
// a word still being typed ("research pr"), a German article that is also the
// start of a word ("Des"), a swapped pair of letters ("fligth"), a typo inside
// the unfinished last word ("Aircraft design advn"), two words run together
// ("stabilityand"), or a module code typed with one character too many.
//
// The noise queries at the bottom stayed empty before and must stay empty:
// a repair that finds something for "fulda" is guessing, not correcting.
import { beforeAll, describe, expect, it } from "vitest";
import { loadTenant } from "../../../scripts/lib/search-eval.mjs";
import { getIndex } from "./engine.js";
import { searchPipeline } from "./pipeline.js";

const tum = loadTenant("tum");
const search = (q) => searchPipeline(tum.courses, q, tum.config);
const top = (q, n) =>
  search(q)
    .results.slice(0, n)
    .map((course) => course.code);

describe("TUM pilot zero-result queries", () => {
  beforeAll(async () => {
    await getIndex(tum.courses).whenReady();
  }, 30_000);

  it("prefix-matches a two-letter last word after complete words", () => {
    expect(top("research pr", 3)).toContain("LRG0004");
    expect(top("term pr", 3)).toContain("LRG0002");
    expect(top("life su", 3)).toContain("ED110123");
    expect(top("Aircraft design ad", 3)).toContain("ED110177");
    for (const q of ["space ex", "cfd au", "landing sy", "conservation la", "selected topics in li", "design and pa"]) {
      expect(search(q).results.length, q).toBeGreaterThan(0);
    }
  });

  it("prefix-matches a two-letter code start that is no word of its own", () => {
    const codes = top("LR", 5);
    expect(codes.length).toBeGreaterThan(0);
    for (const code of codes) expect(code.startsWith("LRG")).toBe(true);
  });

  it("keeps a German article typed on its own as the start of a word", () => {
    for (const q of ["Des", "des"]) {
      const first = search(q).results[0];
      expect(first?.name, q).toMatch(/design/i);
    }
  });

  // Review of #252: as prefixes these listed 450–600 courses on every pause.
  it("does not prefix a common stopword typed on its own", () => {
    for (const q of ["die", "the", "for", "und"]) {
      expect(search(q).results, q).toEqual([]);
    }
  });

  // Review of #252: "KI" is a word (the AI courses), never the start of
  // Kinematics — 07 §5 S1.4. Codes as on main.
  it("keeps a two-letter word the lexicon knows exact", () => {
    expect(top("KI", 6)).toEqual(["MW2455", "ED140005", "MW2146", "MCTS9002", "WI001180", "ED110177"]);
    expect(search("KI").results.length).toBe(7);
  });

  // Review of #252: a repaired or two-letter word that leads nowhere must not
  // reach relax(), which would drop the real word and keep the guess. The
  // "Closest courses" list is exactly main's.
  it("leaves the rescue list alone when the last word is noise", () => {
    const rescueOnMain = {
      "flight zzz": ["MW2084", "MW1450", "MW2237", "MW0838", "MW0837"],
      "orbit vvv": ["ED110186", "ED110050", "MW1860", "ED110185", "MW2261"],
      "thermo xy": ["MW2134", "MW2133", "MW1277", "MW0964", "ED110072"],
    };
    for (const [q, codes] of Object.entries(rescueOnMain)) {
      const out = search(q);
      expect(out.results, q).toEqual([]);
      expect(
        out.rescueResults.map((course) => course.code),
        q
      ).toEqual(codes);
    }
  });

  it("forgives an adjacent transposition", () => {
    expect(search("fligth").results[0]?.name).toMatch(/flight/i);
    expect(search("ligth").results.length).toBeGreaterThan(0);
    const python = search("Pyhton").results[0];
    expect(`${python?.name} ${python?.desc}`).toMatch(/python/i);
  });

  it("forgives a typo inside the unfinished last word", () => {
    expect(top("Aircraft design advn", 1)).toEqual(["ED110177"]);
    expect(top("safety and cirt", 3)).toContain("MW2282");
    for (const q of ["flight dynama", "unsteady aerodyni", "aerospace comby", "CFD Auske", "seyste", "intrdo"]) {
      expect(search(q).results.length, q).toBeGreaterThan(0);
    }
  });

  it("splits two words typed without the space", () => {
    expect(search("stabilityand").results.length).toBeGreaterThan(0);
  });

  it("finds a code from its number alone, or with one character too many", () => {
    expect(top("1000", 1)).toEqual(["LRG1000"]);
    expect(top("ed1101113", 1)).toEqual(["ED110113"]);
    // No ED11002x exists; the one code a single deletion reaches is the answer.
    expect(top("ed1100250", 5)).toEqual(["ED110050"]);
  });

  it("leaves noise and absent content empty", () => {
    for (const q of ["=", "1000+ç", "0249940249", "Domingo", "fulda"]) {
      expect(search(q).results, q).toEqual([]);
    }
  });

  it("does not widen what already matched", () => {
    // Counts on 2026-10-11 before this change. Neither query is a real hit
    // (no language courses in the catalogue), so neither may grow.
    expect(search("english").results.length).toBeLessThanOrEqual(22);
    expect(search("germ").results.length).toBeLessThanOrEqual(57);
  });
});

// Review of #252: "AR" reads as augmented reality through the lexicon, so it
// is a word, not the start of "Argumentation…". Same two courses as main.
describe("TU Delft two-letter acronym", () => {
  const tudelft = loadTenant("tudelft");

  beforeAll(async () => {
    await getIndex(tudelft.courses).whenReady();
  }, 30_000);

  it("keeps AR exact", () => {
    const out = searchPipeline(tudelft.courses, "AR", tudelft.config);
    expect(out.results.map((course) => course.code)).toEqual(["ME46085-23", "SEN1622"]);
  });
});

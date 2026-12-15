import { describe, expect, it } from "vitest";

import {
  ACRONYM_EXPANSIONS,
  baseTokens,
  expandSynonyms,
  foldGermanDigraphs,
  foldSuffix,
  PHRASE_TO_ACRONYM,
  SPELLING_TO_CANONICAL,
  STOPWORDS,
  tokenize,
  tokenizeInterests,
} from "./lexicon.js";

// These lock the shared vocabulary itself (docs/course-search-plan.md §3).
// api/_lib/courseRetrieval.test.js covers the same tokenizer through the
// scorer; this file covers it directly, because the client-side course search
// will consume these exports without ever touching the scorer — and the whole
// point of one lexicon is that both surfaces agree on what a word means.

describe("foldSuffix", () => {
  it("folds a plural to its singular stem when the stem stays unambiguous", () => {
    expect(foldSuffix("dynamics")).toBe("dynamic");
    expect(foldSuffix("aerodynamics")).toBe("aerodynamic");
    expect(foldSuffix("processes")).toBe("process");
  });

  it("leaves short words and double-s endings alone", () => {
    // "class" must not become "clas", and a 3-char acronym must not be touched.
    expect(foldSuffix("class")).toBe("class");
    expect(foldSuffix("cfd")).toBe("cfd");
    expect(foldSuffix("ml")).toBe("ml");
  });

  it("keeps the documented imprecision of a non-Porter stemmer", () => {
    // Accepted, deliberate: "analysis" -> "analysi". Harmless because the same
    // fold is applied to every query and every document, so both sides land on
    // the same token — but it must not be silently "fixed" here, or the server
    // and client lexicons would diverge.
    expect(foldSuffix("analysis")).toBe("analysi");
  });
});

describe("tokenize", () => {
  it("keeps tokens of three characters or fewer", () => {
    // The reason this module exists rather than reusing tokenizeInterests
    // (src/lib/validation.js) or extractKeywords (api/_lib/keywords.js): both
    // drop tokens of length <= 3, which is exactly the domain's acronyms.
    const tokens = tokenize("cfd ml cae");
    expect(tokens).toContain("cfd");
    expect(tokens).toContain("ml");
    expect(tokens).toContain("cae"); // survives even with no expansion entry
    expect(tokens).toEqual(["cfd", "ml", "cae", "computational", "fluid", "dynamic", "machine", "learning"]);
  });

  it("drops 1-char tokens and returns [] for nullish input", () => {
    expect(tokenize("a b c")).toEqual([]);
    expect(tokenize("")).toEqual([]);
    expect(tokenize(null)).toEqual([]);
    expect(tokenize(undefined)).toEqual([]);
  });

  it("lowercases and splits on any non-alphanumeric run", () => {
    expect(tokenize("Aero-Dynamics!")).toEqual(["aero", "dynamic"]);
  });

  // Regression: the [^a-z0-9] split used to cut every accented letter out of
  // a word — "Strömungsmechanik" became "str" + "mungsmechanik" — so a German
  // course name never matched the same word typed without the umlaut.
  it("keeps accented words whole and matches them typed without accents", () => {
    expect(tokenize("Strömungsmechanik")).toEqual(["stromungsmechanik"]);
    expect(tokenize("Stromungsmechanik")).toEqual(tokenize("Strömungsmechanik"));
    expect(tokenize("Aeroelastizität")).toEqual(["aeroelastizitat"]);
    expect(tokenize("Straße")).toEqual(["strasse"]);
    expect(tokenize("STRASSE")).toEqual(tokenize("Straße"));
  });

  it("still drops für as a stopword once accents are folded", () => {
    expect(tokenize("Grundlagen für Luftfahrt")).toEqual(["grundlagen", "luftfahrt"]);
  });
});

describe("baseTokens", () => {
  it("is tokenize() without the acronym expansion step", () => {
    expect(baseTokens("Applied CFD")).toEqual(["applied", "cfd"]);
    expect(tokenize("Applied CFD")).toEqual(expandSynonyms(baseTokens("Applied CFD")));
    expect(tokenize("Applied CFD")).toEqual(["applied", "cfd", "computational", "fluid", "dynamic"]);
  });

  // 07 §5 S1.9: the index build passes one cache per reading for the whole
  // catalogue; the output must be exactly the uncached output.
  it("gives the same tokens with a caller-owned word cache, and fills it", () => {
    const text = "Strömungsmechanik für Ingenieure: Stroemung, Optimisation and CFD analyses, again analyses";
    const cache = new Map();
    expect(baseTokens(text, { lang: "de", cache })).toEqual(baseTokens(text, { lang: "de" }));
    expect(baseTokens(text, { lang: "de", cache })).toEqual(baseTokens(text, { lang: "de" }));
    expect(cache.get("stroemung")).toBe("stromung");
    expect(cache.get("fur")).toBe("");
  });
});

describe("German digraph folding (07 §5 S1.1)", () => {
  it("folds ae/oe/ue the way German2 does, keeping ue after a vowel or q", () => {
    expect(foldGermanDigraphs("stroemung")).toBe("stromung");
    expect(foldGermanDigraphs("uebung")).toBe("ubung");
    expect(foldGermanDigraphs("aerodynamik")).toBe("arodynamik");
    expect(foldGermanDigraphs("steuerung")).toBe("steuerung");
    expect(foldGermanDigraphs("quelle")).toBe("quelle");
    expect(foldGermanDigraphs("neue")).toBe("neue");
  });

  it("makes Strömung, Stromung and Stroemung one German token", () => {
    const german = { lang: "de" };
    expect(tokenize("Strömung", german)).toEqual(["stromung"]);
    expect(tokenize("Stroemung", german)).toEqual(["stromung"]);
    expect(tokenize("Stromung", german)).toEqual(["stromung"]);
  });

  it("drops the ASCII spelling of a German stopword", () => {
    expect(tokenize("Grundlagen fuer Luftfahrt", { lang: "de" })).toEqual(["grundlagen", "luftfahrt"]);
  });

  // The server AI ranker calls tokenize() without options; English words with
  // a digraph must come out exactly as before, or its retrieval shifts.
  it("never touches text tokenized without the German option", () => {
    expect(tokenize("blue queue true aerospace")).toEqual(["blue", "queue", "true", "aerospace"]);
    expect(tokenize("Stroemung")).toEqual(["stroemung"]);
  });
});

describe("acronym expansion", () => {
  it("expands an acronym to its spelled-out phrase (uav -> unmanned aerial vehicle)", () => {
    expect(tokenize("uav")).toEqual(["uav", "unmanned", "aerial", "vehicle"]);
  });

  it("expands the spelled-out phrase back to its acronym (unmanned aerial vehicle -> uav)", () => {
    expect(tokenize("unmanned aerial vehicle")).toEqual(["unmanned", "aerial", "vehicle", "uav"]);
  });

  it("round-trips every entry in both directions", () => {
    for (const [acronym, words] of ACRONYM_EXPANSIONS) {
      // acronym -> phrase (expansion words are folded the same way tokenize
      // folds everything else, so both forms converge on identical tokens)
      expect(tokenize(acronym)).toEqual([acronym, ...words.map((w) => foldSuffix(w))]);
      // phrase -> acronym
      expect(tokenize(words.join(" "))).toContain(acronym);
    }
  });

  it("keys the inverse map on the folded phrase, not the raw one", () => {
    // "dynamics" folds to "dynamic" before the phrase lookup happens, so the
    // key must be the folded form or the phrase would never hit.
    expect(PHRASE_TO_ACRONYM.get("computational fluid dynamic")).toBe("cfd");
    expect(PHRASE_TO_ACRONYM.get("computational fluid dynamics")).toBeUndefined();
    expect(PHRASE_TO_ACRONYM.get("finite element analysi")).toBe("fea");
  });
});

describe("expandSynonyms", () => {
  it("is additive — it appends, never replaces", () => {
    expect(expandSynonyms(["machine", "learning"])).toEqual(["machine", "learning", "ml"]);
    expect(expandSynonyms(["ml"])).toEqual(["ml", "machine", "learning"]);
  });

  it("does not mutate the array it is given", () => {
    const input = ["ml"];
    expandSynonyms(input);
    expect(input).toEqual(["ml"]);
  });

  it("returns the input unchanged when nothing matches", () => {
    expect(expandSynonyms(["basket", "weaving"])).toEqual(["basket", "weaving"]);
    expect(expandSynonyms([])).toEqual([]);
  });
});

describe("UK/US spelling normalisation", () => {
  it("normalises every UK form to its US canonical", () => {
    for (const [uk, us] of SPELLING_TO_CANONICAL) {
      expect(tokenize(uk)).toEqual([us]);
    }
  });

  it("makes either spelling match the other", () => {
    expect(tokenize("optimisation")).toEqual(tokenize("optimization"));
    expect(tokenize("modelling")).toEqual(tokenize("modeling"));
    expect(tokenize("behaviour")).toEqual(["behavior"]);
  });
});

describe("stopwords", () => {
  it("drops German function words the same way English ones are dropped", () => {
    expect(tokenize("das Praktikum und die Vorlesung")).toEqual(["praktikum", "vorlesung"]);
    expect(tokenize("the design of the aircraft")).toEqual(["design", "of", "aircraft"]);
  });

  it("holds both language sets", () => {
    expect(STOPWORDS.has("und")).toBe(true);
    expect(STOPWORDS.has("die")).toBe(true);
    expect(STOPWORDS.has("with")).toBe(true);
    expect(STOPWORDS.has("aerospace")).toBe(false);
  });

  it("never sees the umlaut entries, because the ASCII split runs first", () => {
    // "für" splits to ["f","r"] on /[^a-z0-9]+/ and both halves are dropped by
    // the 1-char filter, so the STOPWORDS entry for it is unreachable. Recorded
    // as current behaviour, not endorsed — a client-side search that starts
    // matching non-ASCII text has to change this deliberately, on both surfaces.
    expect(STOPWORDS.has("für")).toBe(true);
    expect(tokenize("für")).toEqual([]);
  });
});

describe("tokenizeInterests", () => {
  it("lowercases and drops tokens of length <= 3 (incidentally filters common stopwords)", () => {
    expect(tokenizeInterests("Robotics and AI Systems")).toEqual(["robotics", "systems"]);
  });

  it("keeps hyphenated words intact as a single token", () => {
    expect(tokenizeInterests("state-of-the-art propulsion")).toEqual(["state-of-the-art", "propulsion"]);
  });

  it("strips digits and punctuation before tokenizing", () => {
    expect(tokenizeInterests("AE2111 rocket-fuel!!")).toEqual(["rocket-fuel"]);
  });

  it("joins multiple parts and dedupes shared tokens, preserving first-seen order", () => {
    expect(tokenizeInterests("space missions", "space exploration")).toEqual(["space", "missions", "exploration"]);
  });

  it("filters out falsy parts (null/undefined) before joining", () => {
    expect(tokenizeInterests(null, undefined, "Aerospace")).toEqual(["aerospace"]);
  });

  it("returns [] when given no truthy parts", () => {
    expect(tokenizeInterests()).toEqual([]);
    expect(tokenizeInterests(null, undefined, "")).toEqual([]);
  });
});

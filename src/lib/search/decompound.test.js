import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { tokenize } from "../lexicon.js";
import { buildPartVocabulary, compoundParts, splitCompound } from "./decompound.js";

const GERMAN = { lang: "de" };
const de = (text) => tokenize(text, GERMAN);
const word = (text) => de(text)[0];

// Each part twice — the vocabulary keeps only words seen at least twice.
const VOCAB = buildPartVocabulary([
  de("Flug Flug System System Dynamik Dynamik Struktur Struktur Mechanik Mechanik"),
  de("Strömung Strömung Leichtbau Leichtbau Strukturen Strukturen"),
]);

// Twenty other words, repeated ten times by the tests below, so that being an
// "established" part (a frequency rank within the vocabulary) means something.
const FILLER = Array.from({ length: 20 }, (_, i) => `wort${"abcdefghijklmnopqrst"[i]}`).join(" ");

describe("splitCompound (07 §5 S1.2)", () => {
  it("splits the four compounds 07 names into their catalogue parts", () => {
    expect(splitCompound(word("Flugsystemdynamik"), VOCAB)).toEqual(["flug", "system", "dynamik"]);
    expect(splitCompound(word("Strukturmechanik"), VOCAB)).toEqual(["struktur", "mechanik"]);
    // -s- linking element, and the umlaut already folded by the lexicon
    expect(splitCompound(word("Strömungsmechanik"), VOCAB)).toEqual(["stromung", "mechanik"]);
    expect(splitCompound(word("Leichtbaustrukturen"), VOCAB)).toEqual(["leichtbau", "strukturen"]);
  });

  it("leaves a word whole when it is more frequent than any split (Koehn & Knight)", () => {
    const vocab = buildPartVocabulary([de("Masterarbeit Masterarbeit Masterarbeit Masterarbeit Master Master Arbeit")]);
    expect(splitCompound("masterarbeit", vocab)).toBeNull();
  });

  // #245: more German text raised "Strömungsmechanik" past the geometric mean
  // of its parts and the splitter quietly stopped splitting it. How often the
  // whole word appears must not decide whether two common words are its parts.
  it("still splits a compound of established words however often the compound itself appears", () => {
    for (const times of [1, 30, 100, 1000]) {
      const vocab = buildPartVocabulary([
        de(`${FILLER} `.repeat(10)),
        de("Strömung ".repeat(20)),
        de("Mechanik ".repeat(30)),
        de("Strömungsmechanik ".repeat(times)),
      ]);
      expect(splitCompound(word("Strömungsmechanik"), vocab)).toEqual(["stromung", "mechanik"]);
    }
  });

  it("keeps the whole-word veto against a split into an uncommon fragment", () => {
    // "lagen" is a word only by accident: rare, while "Grundlagen" is common.
    const vocab = buildPartVocabulary([
      de(`${FILLER} `.repeat(10)),
      de("Grund ".repeat(30)),
      de("Lagen Lagen"),
      de("Grundlagen ".repeat(50)),
    ]);
    expect(splitCompound("grundlagen", vocab)).toBeNull();
  });

  it("never cuts a part shorter than four letters, and ignores short or non-alphabetic words", () => {
    const vocab = buildPartVocabulary([de("Bau Bau Stahlbeton Stahlbeton Stahl Stahl Beton Beton")]);
    expect(splitCompound("stahlbetonbau", vocab)).toBeNull();
    expect(splitCompound("stahlbeton", vocab)).toBeNull();
    expect(splitCompound("mw0007mw0097", vocab)).toBeNull();
    expect(splitCompound("fluglehre", VOCAB)).toBeNull();
  });

  it("needs a part to occur twice before it counts as a word", () => {
    const vocab = buildPartVocabulary([de("Kontroll Theorie Theorie")]);
    expect(splitCompound("kontrolltheorie", vocab)).toBeNull();
  });

  it("lists every part of every splittable token, memoising per word", () => {
    const cache = new Map();
    const tokens = de("Grundlagen der Strukturmechanik und Strömungsmechanik");
    expect(compoundParts(tokens, VOCAB, cache)).toEqual(["struktur", "mechanik", "stromung", "mechanik"]);
    expect(cache.get("strukturmechanik")).toEqual(["struktur", "mechanik"]);
  });

  // Against the real TUM German text, not a hand-picked vocabulary: the
  // vocabulary the index actually builds has to know these parts.
  it("splits Strömungsmechanik with the vocabulary of the real TUM catalogue", () => {
    const tum = JSON.parse(readFileSync(new URL("../../../scripts/catalogues/tum.json", import.meta.url), "utf8"));
    const vocab = buildPartVocabulary(
      tum.courses.flatMap((c) => [de(c.i18n?.de?.name), de(c.i18n?.de?.desc), de((c.i18n?.de?.tags || []).join(" "))])
    );
    expect(splitCompound(word("Strömungsmechanik"), vocab)).toEqual(["stromung", "mechanik"]);
    // ...and keeps splitting it as the catalogue keeps writing it.
    const grown = new Map(vocab).set("stromungsmechanik", vocab.get("stromungsmechanik") * 10);
    expect(splitCompound("stromungsmechanik", grown)).toEqual(["stromung", "mechanik"]);
    // The catalogue writes "Verbundwerkstoffe" often enough to be one part.
    expect(splitCompound(word("Faserverbundwerkstoffe"), vocab)).toEqual(["faser", "verbundwerkstoffe"]);
  });
});

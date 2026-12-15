// Review round 4, item 3 (PR #215): user text is cut on code points and made
// well-formed, so no lone surrogate reaches a varchar column or a jsonb diff
// (Postgres jsonb refuses one — the whole batch would fail).
import { describe, expect, it } from "vitest";
import { cutCodePoints, cutUnits, wellFormed, wellFormedDeep } from "./textCut.js";

const LONE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

describe("cutCodePoints", () => {
  it("never splits an astral character straddling the cut", () => {
    const s = `${"a".repeat(31)}\u{1F600}tail`;
    expect(s.slice(0, 32)).toMatch(LONE); // what .slice(0, 32) did
    const cut = cutCodePoints(s, 32);
    expect(cut).toBe(`${"a".repeat(31)}\u{1F600}`);
    expect(Array.from(cut)).toHaveLength(32); // varchar(32) counts characters
    expect(LONE.test(cut)).toBe(false);
  });
  it("keeps short strings and repairs a lone surrogate already in the text", () => {
    expect(cutCodePoints("abc", 32)).toBe("abc");
    expect(cutCodePoints("x\ud83dy", 32)).toBe("x�y");
  });
});

describe("wellFormed / wellFormedDeep", () => {
  it("replaces lone surrogates, keeps pairs", () => {
    expect(wellFormed("\u{1F600}")).toBe("\u{1F600}");
    expect(wellFormed("a\udc00b\ud83d")).toBe("a�b�");
  });
  it("walks arrays and objects, leaves other values alone", () => {
    expect(wellFormedDeep({ a: ["x\ud83d", 3, null], b: { c: "\udc00" }, d: true })).toEqual({
      a: ["x�", 3, null],
      b: { c: "�" },
      d: true,
    });
  });
});

// Review round 5, item 1: stored data and content hashes must not change, so
// the existing caps stay UTF-16 unit caps — only a split pair is dropped.
describe("cutUnits", () => {
  it("keeps the unit cap (identical to .slice for well-formed text that is not split)", () => {
    const s = `${"\u{1F600}".repeat(10)}${"a".repeat(100)}`;
    expect(cutUnits(s, 64)).toBe(s.slice(0, 64));
    expect(cutUnits("abc", 64)).toBe("abc");
  });
  it("drops the high surrogate of a pair the cut would split", () => {
    expect(cutUnits(`${"a".repeat(31)}\u{1F600}zz`, 32)).toBe("a".repeat(31));
    expect(LONE.test(cutUnits(`${"a".repeat(31)}\u{1F600}zz`, 32))).toBe(false);
  });
  it("repairs a lone surrogate already in the text", () => {
    expect(cutUnits("x\ud83dy", 32)).toBe("x\ufffdy");
  });
});

describe("wellFormedDeep keys (round 5, item 2)", () => {
  it("well-forms object keys too", () => {
    expect(wellFormedDeep({ "k\ud83d": "v" })).toEqual({ "k\ufffd": "v" });
  });
});

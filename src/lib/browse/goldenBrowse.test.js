// Structural check on the Browse relevance golden files (browse-relevance
// spec §5, P0.4). Deliberately NOT a score gate: the spec keeps the eval out
// of the merge path (`npm run eval:browse` reports, it never fails on a lower
// score). This only proves the files still describe live courses and real
// roles, and that the profile assembly matches src/App.jsx, so a catalogue
// change cannot silently turn the eval into a measurement of nothing.
import { describe, expect, it } from "vitest";
import {
  BROWSE_TENANTS,
  loadProfiles,
  ndcgAt,
  precisionAt,
  profileInput,
  validateProfiles,
} from "../../../scripts/lib/browse-eval.mjs";
import { loadTenant } from "../../../scripts/lib/search-eval.mjs";

describe("golden browse profiles", () => {
  for (const slug of BROWSE_TENANTS) {
    it(`${slug}: every judged code is live, every role exists`, () => {
      expect(validateProfiles(loadTenant(slug), loadProfiles(slug))).toEqual([]);
    });
  }
});

describe("profileInput — assembled like src/App.jsx", () => {
  it("puts the typed lines first, counts them, and appends the role's skills", () => {
    const { text, typedLineCount } = profileInput({ typed: ["rockets", "", "CFD"], role: "PROPULSION" });
    const lines = text.split("\n");
    expect(typedLineCount).toBe(2);
    expect(lines.slice(0, 2)).toEqual(["rockets", "CFD"]);
    expect(lines.length).toBeGreaterThan(2);
  });
});

describe("metrics", () => {
  const judgements = { A: 3, B: 2, C: 1 };
  it("precision@k counts grade >= 2 over k", () => {
    expect(precisionAt(["A", "C", "B", "X", "Y"], judgements, 5)).toBe(0.4);
  });
  it("nDCG@k is 1 for the ideal order and lower otherwise", () => {
    expect(ndcgAt(["A", "B", "C"], judgements, 10)).toBe(1);
    expect(ndcgAt(["C", "B", "A"], judgements, 10)).toBeLessThan(1);
  });
});

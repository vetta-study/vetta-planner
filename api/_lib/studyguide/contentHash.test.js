import { describe, expect, it } from "vitest";
import { computeContentHash } from "./contentHash.js";

const COURSE = {
  code: "IDEM305",
  name: "Designing Responsible AI",
  ec: 5,
  quarters: [1],
  span: 1,
  desc: "About AI.",
  assessment: "Project",
  expectedKnowledge: null,
  i18n: null,
};
const DETAILS = {
  objectives: "Learn",
  lecturers: [{ name: "Dr. S. Colombo", role: null }],
  blocks: { description: [{ type: "p", c: [{ t: "text", v: "About AI." }] }] },
};

describe("computeContentHash", () => {
  it("is a 64-char hex sha256", () => {
    expect(computeContentHash(COURSE, DETAILS)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("is independent of key order and of fields outside the hashed set", () => {
    const reordered = Object.fromEntries(Object.entries(COURSE).reverse());
    expect(computeContentHash({ ...reordered, id: 7, tenantId: 3, tags: ["x"] }, DETAILS)).toBe(
      computeContentHash(COURSE, DETAILS)
    );
  });

  it("treats missing details like an empty details row", () => {
    expect(computeContentHash(COURSE, null)).toBe(computeContentHash(COURSE, {}));
  });

  it.each([
    ["name", { name: "Other" }, null],
    ["ec", { ec: 6 }, null],
    ["desc", { desc: "Changed" }, null],
    ["i18n", { i18n: { de: { name: "KI" } } }, null],
    ["objectives", null, { objectives: "Other" }],
    ["lecturers", null, { lecturers: [{ name: "Dr. R. Bendor", role: null }] }],
    ["blocks", null, { blocks: {} }],
  ])("changes when %s changes", (_label, courseDelta, detailsDelta) => {
    const before = computeContentHash(COURSE, DETAILS);
    const after = computeContentHash({ ...COURSE, ...(courseDelta || {}) }, { ...DETAILS, ...(detailsDelta || {}) });
    expect(after).not.toBe(before);
  });

  it("keeps array order significant", () => {
    const a = computeContentHash({ ...COURSE, quarters: [1, 3] }, DETAILS);
    const b = computeContentHash({ ...COURSE, quarters: [3, 1] }, DETAILS);
    expect(a).not.toBe(b);
  });
});

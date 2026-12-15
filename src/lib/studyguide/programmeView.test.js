// studyguide-next spec §8.2: the S2 view helpers.
import { describe, expect, it } from "vitest";
import { distinctProgrammes, intakeText, roleLabel } from "./programmeView.js";

const tr = (s, p) => (p ? Object.entries(p).reduce((a, [k, v]) => a.replace(`{${k}}`, v), s) : s);

describe("intakeText", () => {
  it("open-ended, bounded, and no start", () => {
    expect(intakeText({ from: { label: "WiSe 2026/27" }, to: null }, tr)).toBe(
      "For students starting in WiSe 2026/27 or later"
    );
    expect(intakeText({ from: { label: "2024-25" }, to: { label: "2025-26" } }, tr)).toBe(
      "For students starting 2024-25 – 2025-26"
    );
    expect(intakeText({ from: null, to: { label: "2025-26" } }, tr)).toBeNull();
    expect(intakeText(undefined, tr)).toBeNull();
  });
});

describe("roleLabel", () => {
  it("maps the three roles; passes anything else through", () => {
    expect(["core", "profile", "elective"].map((r) => roleLabel(r, tr))).toEqual([
      "Compulsory",
      "Profile module",
      "Elective",
    ]);
    expect(roleLabel("other", tr)).toBe("other");
    expect(roleLabel(null, tr)).toBe("");
  });
});

describe("distinctProgrammes", () => {
  it("keeps each programme once, in order", () => {
    const a = { slug: "a", name: "A" };
    const b = { slug: "b", name: "B" };
    expect(distinctProgrammes([{ programme: a }, { programme: b }, { programme: a }, {}])).toEqual([a, b]);
    expect(distinctProgrammes(undefined)).toEqual([]);
  });
});

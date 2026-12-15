import { describe, expect, it } from "vitest";
import { IDE_PROFESSION_FAMILIES, IDE_PROFESSIONS } from "./professions-ide.js";
import { PROFESSION_FAMILIES, PROFESSIONS } from "./professions.js";
import { professionFamiliesFor, professionsFor } from "./professionSets.js";

// IDE pilot spec S9.
describe("professionSets", () => {
  it("zero change: unset or unknown returns the Aerospace arrays themselves", () => {
    for (const name of [undefined, null, "", "aerospace", "constructor", "nope"]) {
      expect(professionsFor(name)).toBe(PROFESSIONS);
      expect(professionFamiliesFor(name)).toBe(PROFESSION_FAMILIES);
    }
  });

  it("ide returns the IDE list: 12 roles in 3 families, codes distinct from Aerospace", () => {
    expect(professionsFor("ide")).toBe(IDE_PROFESSIONS);
    expect(professionFamiliesFor("ide")).toBe(IDE_PROFESSION_FAMILIES);
    expect(IDE_PROFESSIONS).toHaveLength(12);
    const families = new Set(IDE_PROFESSION_FAMILIES.map((f) => f.key));
    expect(families.size).toBe(3);
    for (const p of IDE_PROFESSIONS) {
      expect(families.has(p.family)).toBe(true);
      expect(p.skills.length).toBeGreaterThan(0);
    }
    const aero = new Set(PROFESSIONS.map((p) => p.code));
    expect(IDE_PROFESSIONS.some((p) => aero.has(p.code))).toBe(false);
    expect(new Set(IDE_PROFESSIONS.map((p) => p.code)).size).toBe(12);
  });
});

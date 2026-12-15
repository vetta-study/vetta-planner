// Migration 0065: BGU41021's German desc says "Strömungsmechanik" again.
// Pins the catalogue wording and the per-row classification.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CODE, classify, SLUGS, wording } from "./migrations/0065-tum-bgu41021-stromungsmechanik.js";

const catalogue = (slug) => JSON.parse(readFileSync(new URL(`./catalogues/${slug}.json`, import.meta.url), "utf8"));

describe("migration 0065 wording", () => {
  for (const slug of SLUGS) {
    it(`${slug}.json writes Strömungsmechanik three times, and the old text round-trips`, () => {
      const w = wording(slug, catalogue(slug));
      expect(w.next.match(/Strömungsmechanik/g)).toHaveLength(3);
      expect(w.prev.match(/Fluidmechanik/g)).toHaveLength(3);
      expect(w.prev).not.toContain("Strömungsmechanik");
    });
  }

  it("refuses a catalogue whose desc has nothing to swap", () => {
    const cat = { courses: [{ code: CODE, i18n: { de: { desc: "Grundlagen der Fluidmechanik" } } }] };
    expect(() => wording("tum", cat)).toThrow(/round-trip/);
  });
});

describe("migration 0065 classification", () => {
  const w = { slug: "tum", prev: "alt", next: "neu" };

  it("sorts rows into done, to update, not yet filled by 0064, and foreign", () => {
    expect(classify([w], [{ slug: "tum", desc: "neu" }]).done).toEqual([w]);
    expect(classify([w], [{ slug: "tum", desc: "alt" }]).toUpdate).toEqual([w]);
    expect(classify([w], [{ slug: "tum", desc: null }]).unfilled).toEqual([w]);
    expect(classify([w], [{ slug: "tum", desc: "edited by hand" }]).foreign).toHaveLength(1);
    expect(classify([w], [])).toEqual({ done: [], toUpdate: [], unfilled: [], foreign: [] });
  });
});

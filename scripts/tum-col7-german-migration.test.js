// Migration 0064: German desc/assessment for the 87 column-7 modules.
// Pins the catalogue German blocks and the fill-only classification.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CODES, SLUGS } from "./migrations/0063-tum-col7-interdisciplinary.js";
import { classifyLive, sameJson, wantedRows } from "./migrations/0064-tum-col7-german.js";

const catalogue = (slug) => JSON.parse(readFileSync(new URL(`./catalogues/${slug}.json`, import.meta.url), "utf8"));

describe("migration 0064 German blocks", () => {
  for (const slug of SLUGS) {
    it(`${slug}.json carries a full German block for every column-7 code`, () => {
      const cat = catalogue(slug);
      const rows = wantedRows(slug, cat);
      expect(rows).toHaveLength(CODES.length);
      for (const r of rows) {
        const en = cat.courses.find((c) => c.code === r.code);
        const de = r.i18n.de;
        // Not asserted to differ from the English field: seven Modulhandbuch
        // entries (e.g. EI7310, CH3094) only exist in German, so both match.
        expect(de.desc?.trim(), r.code).toBeTruthy();
        expect(de.assessment?.trim(), r.code).toBeTruthy();
        // expectedKnowledge is translated exactly where the English row has one.
        expect(Boolean(de.expectedKnowledge), r.code).toBe(Boolean(en.expectedKnowledge));
        expect(r.prev).toEqual({ de: { name: de.name } });
      }
    });
  }

  it("tum and tum-sandbox German blocks are identical", () => {
    const strip = (rows) => rows.map(({ slug: _s, ...r }) => r);
    expect(strip(wantedRows("tum-sandbox", catalogue("tum-sandbox")))).toEqual(
      strip(wantedRows("tum", catalogue("tum")))
    );
  });
});

describe("classifyLive", () => {
  const full = { de: { name: "N", desc: "D", assessment: "A" } };
  const prev = { de: { name: "N" } };
  const wanted = ["A", "B", "C", "D"].map((code) => ({ slug: "tum", code, i18n: full, prev }));

  it("fills name-only rows, skips done and missing, flags anything else as foreign", () => {
    const live = [
      { slug: "tum", code: "A", i18n: { de: { assessment: "A", desc: "D", name: "N" } } }, // key order differs
      { slug: "tum", code: "B", i18n: prev },
      { slug: "tum", code: "C", i18n: { de: { name: "Other" } } },
    ];
    const r = classifyLive(wanted, live);
    expect(r.done.map((w) => w.code)).toEqual(["A"]);
    expect(r.toUpdate.map((w) => w.code)).toEqual(["B"]);
    expect(r.foreign.map((w) => w.code)).toEqual(["C"]);
    expect(r.missing.map((w) => w.code)).toEqual(["D"]);
  });

  it("treats a null i18n as foreign, never as fillable", () => {
    const r = classifyLive(wanted.slice(0, 1), [{ slug: "tum", code: "A", i18n: null }]);
    expect(r.foreign).toHaveLength(1);
  });

  it("sameJson ignores key order only", () => {
    expect(sameJson({ a: 1, b: { c: 2, d: 3 } }, { b: { d: 3, c: 2 }, a: 1 })).toBe(true);
    expect(sameJson({ a: 1 }, { a: 1, b: 2 })).toBe(false);
  });
});

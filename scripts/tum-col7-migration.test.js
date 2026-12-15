// Migration 0063 (was 0047; renumbered past the stacked import-runs branches): the 87 Interdisciplinary Master Modules of TUM column 7.
// Pins the code list against both catalogue files and the column mapping the
// app applies to them (track-less mastermodule -> FLEX).

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { courseModuleColumn } from "../src/lib/ecTotals.js";
import { TUM_MODULE_COLUMNS } from "../src/lib/tenantFlags.js";
import { CODES, classifyLive, rowsFor, SLUGS } from "./migrations/0063-tum-col7-interdisciplinary.js";

const catalogue = (slug) => JSON.parse(readFileSync(new URL(`./catalogues/${slug}.json`, import.meta.url), "utf8"));

describe("migration 0063 code list", () => {
  it("has 87 unique codes", () => {
    expect(CODES).toHaveLength(87);
    expect(new Set(CODES).size).toBe(87);
  });

  it("skips ME522 (already present) and CH0215 (no data in the Modulhandbuch)", () => {
    expect(CODES).not.toContain("ME522");
    expect(CODES).not.toContain("CH0215");
  });

  for (const slug of SLUGS) {
    it(`${slug}.json carries every code as a column-7 (FLEX) module with the same values`, () => {
      const rows = rowsFor(slug, catalogue(slug));
      expect(rows).toHaveLength(87);
      for (const r of rows) {
        const col = courseModuleColumn({ category: r.category, tracks: r.tracks }, TUM_MODULE_COLUMNS);
        expect(col?.key, r.code).toBe("FLEX");
        expect(r.type).toBe("elective");
        expect(r.ec).toBeGreaterThan(0);
        expect(r.quarters.length).toBeGreaterThan(0);
        expect(r.i18n?.de?.name, r.code).toBeTruthy();
      }
    });
  }

  it("tum and tum-sandbox rows are identical", () => {
    const strip = (rows) => rows.map(({ slug: _s, ...r }) => r);
    expect(strip(rowsFor("tum-sandbox", catalogue("tum-sandbox")))).toEqual(strip(rowsFor("tum", catalogue("tum"))));
  });
});

describe("classifyLive", () => {
  const wanted = [
    { slug: "tum", code: "A", name: "Alpha", ec: 5, category: "mastermodule" },
    { slug: "tum", code: "B", name: "Beta", ec: 6, category: "mastermodule" },
  ];

  it("inserts only codes with no row", () => {
    const r = classifyLive(wanted, [{ slug: "tum", code: "A", name: "Alpha", ec: "5", category: "mastermodule" }]);
    expect(r.toInsert.map((w) => w.code)).toEqual(["B"]);
    expect(r.own).toHaveLength(1);
    expect(r.foreign).toHaveLength(0);
  });

  it("flags a pre-existing row that differs as foreign", () => {
    const r = classifyLive(wanted, [{ slug: "tum", code: "A", name: "Alpha", ec: 5, category: "ergaenzungen" }]);
    expect(r.foreign).toHaveLength(1);
  });
});

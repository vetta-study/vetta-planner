// Migration 0046 (Phase 0, docs/plans/2026-10-04-phase1-modules-plan.md §3):
// TUM modules TUMonline teaches in WiSe 2026/27 that the catalogue marked
// SoSe-only. TUM `quarters` are plan semesters: 1/3 = WiSe, 2/4 = SoSe
// (scripts/extract-tum-modulhandbuch.js FREQUENCY_TO_QUARTERS). The checks
// here pin the value table the migration writes against itself (up/down are
// exact inverses) and against both catalogue files (tum + its sandbox clone).

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CHANGES, classifyRows, planFor, SLUGS } from "./migrations/0046-tum-wise-quarters.js";

const catalogue = (slug) =>
  new Map(
    JSON.parse(readFileSync(new URL(`./catalogues/${slug}.json`, import.meta.url), "utf8")).courses.map((c) => [
      c.code,
      c,
    ])
  );

const WISE = [1, 3];
const SOSE = [2, 4];

describe("0046 value table", () => {
  it("lists each code once", () => {
    const codes = CHANGES.map((c) => c.code);
    expect(new Set(codes).size).toBe(codes.length);
    expect(codes.length).toBeGreaterThan(0);
  });

  it("only adds the WiSe semesters and keeps every SoSe slot (never invalidates a saved plan)", () => {
    for (const { code, from, to } of CHANGES) {
      expect(from, code).toEqual(SOSE);
      for (const q of from) expect(to, code).toContain(q);
      for (const q of WISE) expect(to, code).toContain(q);
      expect(
        [...to].sort((a, b) => a - b),
        code
      ).toEqual(to);
    }
  });

  it("down is the exact inverse of up", () => {
    const up = planFor("up");
    const down = planFor("down");
    expect(down).toHaveLength(up.length);
    for (let i = 0; i < up.length; i++) {
      expect(down[i]).toEqual({ code: up[i].code, from: up[i].to, to: up[i].from });
    }
    const roundTrip = planFor("down").map(({ code, to }) => ({ code, quarters: to }));
    expect(roundTrip).toEqual(CHANGES.map(({ code, from }) => ({ code, quarters: from })));
  });

  it("covers the 3 journal modules plus the 12 taken from the 2026-10-06 --season-audit", () => {
    expect(CHANGES.map((c) => c.code).sort()).toEqual(
      [
        "ED110112",
        "MW0305",
        "MW1381",
        "CLA20221",
        "ED110180",
        "ED130009",
        "ED150013",
        "ED150044",
        "ED150046",
        "MW0207",
        "MW1814",
        "MW1869",
        "MW2323",
        "MW2349",
        "MW2414",
      ].sort()
    );
  });

  // MW1628 (Applied CFD): the audit matched only its exercise (Übung), not the
  // lecture, so it stays SoSe-only until the founder decides otherwise.
  it.each(SLUGS)("leaves MW1628 out of the migration and SoSe-only in %s.json", (slug) => {
    expect(CHANGES.map((c) => c.code)).not.toContain("MW1628");
    expect(catalogue(slug).get("MW1628").quarters).toEqual(SOSE);
  });

  it("targets tum and its sandbox clone only", () => {
    expect(SLUGS).toEqual(["tum", "tum-sandbox"]);
  });

  it.each(SLUGS)("every code exists in %s.json and already carries the new value", (slug) => {
    const bySlug = catalogue(slug);
    for (const { code, to } of CHANGES) {
      const row = bySlug.get(code);
      expect(row, `${code} missing from ${slug}.json`).toBeTruthy();
      expect(row.quarters, code).toEqual(to);
    }
  });

  it("keeps tum.json and tum-sandbox.json in step for these codes", () => {
    const tum = catalogue("tum");
    const sandbox = catalogue("tum-sandbox");
    for (const { code } of CHANGES) expect(sandbox.get(code).quarters, code).toEqual(tum.get(code).quarters);
  });
});

describe("classifyRows", () => {
  const plan = planFor("up");
  const [first, second] = plan;
  const row = (slug, code, quarters) => ({ slug, code, quarters });

  it("updates rows at the old value and skips rows already at the new value (idempotent)", () => {
    const res = classifyRows(plan, [row("tum", first.code, first.from), row("tum", second.code, second.to)]);
    expect(res.toUpdate.map((r) => r.code)).toEqual([first.code]);
    expect(res.alreadyDone.map((r) => r.code)).toEqual([second.code]);
    expect(res.unexpected).toEqual([]);
  });

  it("refuses a row edited to some third value instead of overwriting it", () => {
    const res = classifyRows(plan, [row("tum", first.code, [1])]);
    expect(res.toUpdate).toEqual([]);
    expect(res.unexpected).toEqual([row("tum", first.code, [1])]);
  });

  it("works the same way in the down direction", () => {
    const down = planFor("down");
    const res = classifyRows(down, [row("tum-sandbox", first.code, first.to)]);
    expect(res.toUpdate).toEqual([row("tum-sandbox", first.code, first.to)]);
  });

  it("names codes with no row for a present tenant", () => {
    const res = classifyRows(plan, [row("tum", first.code, first.from)], ["tum"]);
    expect(res.missing).toEqual(plan.slice(1).map((p) => `tum:${p.code}`));
  });
});

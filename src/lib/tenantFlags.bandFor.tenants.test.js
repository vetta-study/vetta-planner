// bandFor now takes its unscaled band from scaledWorkloadBand instead of
// re-reading quarterOverloadEC/quarterUnderloadEC/baseCount itself. This pins
// that the refactor is bit-identical for every real tenant config: the oracle
// below is the pre-refactor bandFor body, verbatim, compared with Object.is
// (toEqual) across periodCounts, EC values and pinned loads.
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { scaledWorkloadBand } from "./planStructure.js";
import { bandFor, hydrateTenantConfig } from "./tenantFlags.js";

// tudelft-ide.config.json lands with IDE PR-A; on a branch cut before it, the
// fallback is that file's rulesConfig as merged to main.
const IDE_FALLBACK = {
  rulesConfig: {
    quarterLabel: "Q",
    quarterOverloadEC: 20,
    quarterUnderloadEC: 10,
    planStructure: { modes: ["fullTime"], baseCount: 8, customMin: 8, customMax: 8, periodsPerYear: 4 },
  },
  featureFlags: { multiSemester: true },
  displayConfig: {},
};

function loadTenant(slug) {
  const path = `scripts/catalogues/${slug}.config.json`;
  const cfg = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : IDE_FALLBACK;
  return { slug, ...cfg };
}

function oracle(isTUM, ec, rules, n, pinnedEc) {
  var period = Number.isInteger(n) && n > 0 ? n : 4;
  var pinned = Number.isFinite(pinnedEc) && pinnedEc > 0 ? pinnedEc : 0;
  var ps = rules?.planStructure || rules;
  var baseCount = Number.isInteger(ps?.baseCount) ? ps.baseCount : 4;
  var atBase = scaledWorkloadBand(rules, baseCount).overload;
  var atN = scaledWorkloadBand(rules, period).overload;
  var scale = atBase > 0 ? atN / atBase : 1;
  var hi = isTUM ? 35 : (rules?.quarterOverloadEC ?? 19);
  var lo = isTUM ? 20 : (rules?.quarterUnderloadEC ?? 12);
  var okLo = lo * scale;
  var okHi = hi * scale;
  var heavyAt = (isTUM ? 33 : hi - 2) * scale;
  var ok = ec >= okLo && ec <= okHi;
  var warn = ec > 0 && !ok;
  var heavy = ec >= heavyAt && pinned < heavyAt;
  var overCap = !isTUM && ec > okHi && pinned <= okHi;
  return { ok, warn, heavy, overCap, okLo, okHi };
}

const TENANTS = [
  ["tum", true],
  ["tudelft", false],
  ["tum-sandbox", true],
  ["tudelft-ide", false],
];
const PERIOD_COUNTS = [undefined, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 16];
const PINNED = [undefined, 0, 5, 12, 17, 19, 33, 40];

describe("bandFor — bit-identical to the pre-refactor formula per tenant", () => {
  it.each(TENANTS)("%s", (slug, isTUM) => {
    const tenant = loadTenant(slug);
    hydrateTenantConfig(tenant);
    const rules = tenant.rulesConfig;
    let checked = 0;
    for (const n of PERIOD_COUNTS) {
      for (let ec = 0; ec <= 60; ec += 0.5) {
        for (const pinned of PINNED) {
          expect(bandFor(ec, rules, n, pinned)).toEqual(oracle(isTUM, ec, rules, n, pinned));
          checked++;
        }
      }
    }
    expect(checked).toBe(PERIOD_COUNTS.length * 121 * PINNED.length);
  });
});

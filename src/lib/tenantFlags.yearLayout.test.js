// IDE pilot spec S3.1, S3.4 and S7 (docs/plans/2026-09-23-ide-tenant.md):
// the "year layout" check, its labels, and the configurable quarter cap.
// Every behaviour is keyed to config on an inline IDE-shaped fixture (8
// periods, 4 per year, not TUM); the TUM / TU Delft cases pin zero change.
import { afterEach, describe, expect, it } from "vitest";
import { resetLocaleToEnglish, setLocale } from "./i18n.js";
import {
  bandFor,
  getPlanStructureConfig,
  hydrateTenantConfig,
  isYearLayout,
  labelForPeriod,
  periodDisplayLabel,
  periodInYearOf,
  periodLabelFor,
  periodRangeLabel,
  periodSubLabelFor,
  qLabel,
  subLabelForPeriod,
  usesYearTabs,
  yearSlotLabel,
  yearSlotSubLabel,
} from "./tenantFlags.js";

const IDE_PLAN_STRUCTURE = { modes: ["fullTime"], baseCount: 8, customMin: 8, customMax: 8, periodsPerYear: 4 };
const IDE_RULES = {
  quarterLabel: "Q",
  quarterOverloadEC: 20,
  quarterUnderloadEC: 10,
  planStructure: IDE_PLAN_STRUCTURE,
};
const IDE_TENANT = {
  slug: "ide-fixture",
  rulesConfig: IDE_RULES,
  featureFlags: { multiSemester: true },
  displayConfig: { termScheme: { count: 4, labels: ["Sep-Nov", "Nov-Jan", "Feb-Apr", "Apr-Jun"] } },
};

afterEach(() => {
  resetLocaleToEnglish();
});

describe("getPlanStructureConfig — periodsPerYear", () => {
  it("passes an integer periodsPerYear through", () => {
    hydrateTenantConfig(IDE_TENANT);
    expect(getPlanStructureConfig().periodsPerYear).toBe(4);
  });

  it("omits the key entirely when the tenant does not set it (tum-sandbox shape unchanged)", () => {
    hydrateTenantConfig({
      slug: "tum-sandbox",
      rulesConfig: { planStructure: { modes: ["fullTime", "partTime", "custom"] } },
      featureFlags: { multiSemester: true },
      displayConfig: {},
    });
    expect("periodsPerYear" in getPlanStructureConfig()).toBe(false);
  });
});

describe("isYearLayout / usesYearTabs", () => {
  it("is on for a non-TUM multi-semester tenant with periodsPerYear", () => {
    hydrateTenantConfig(IDE_TENANT);
    expect(isYearLayout()).toBe(true);
    expect(usesYearTabs()).toBe(true);
  });

  it("is off when the flag is off, even with periodsPerYear", () => {
    hydrateTenantConfig({ ...IDE_TENANT, featureFlags: {} });
    expect(isYearLayout()).toBe(false);
    expect(usesYearTabs()).toBe(false);
  });

  it("is off without periodsPerYear", () => {
    hydrateTenantConfig({ ...IDE_TENANT, rulesConfig: { planStructure: { baseCount: 4 } } });
    expect(isYearLayout()).toBe(false);
  });

  it("zero change: off for tum, tum-sandbox and tudelft; year tabs stay TUM-only among them", () => {
    for (const slug of ["tum", "tum-sandbox", "tudelft"]) {
      // Even a TUM row carrying periodsPerYear stays on the TUM path.
      hydrateTenantConfig({ ...IDE_TENANT, slug, featureFlags: { multiSemester: slug === "tum-sandbox" } });
      expect(isYearLayout()).toBe(false);
      expect(usesYearTabs()).toBe(slug !== "tudelft");
    }
  });
});

describe("year-layout labels", () => {
  it("periodDisplayLabel names year and slot", () => {
    hydrateTenantConfig(IDE_TENANT);
    expect(periodDisplayLabel(1)).toBe("Y1 Q1");
    expect(periodDisplayLabel(4)).toBe("Y1 Q4");
    expect(periodDisplayLabel(5)).toBe("Y2 Q1");
    expect(periodDisplayLabel(7)).toBe("Y2 Q3");
  });

  it("periodRangeLabel collapses a range inside one year", () => {
    hydrateTenantConfig(IDE_TENANT);
    expect(periodRangeLabel(7, 8)).toBe("Y2 Q3-4");
    expect(periodRangeLabel(4, 5)).toBe("Y1 Q4-Y2 Q1");
  });

  it("periodInYearOf keeps a slot in the anchor period's year", () => {
    hydrateTenantConfig(IDE_TENANT);
    expect(periodInYearOf(6, 1)).toBe(5);
    expect(periodInYearOf(3, 4)).toBe(4);
    expect(periodInYearOf(undefined, 2)).toBe(2);
  });

  it("slot label and sub-label inside a year tab", () => {
    hydrateTenantConfig(IDE_TENANT);
    expect(yearSlotLabel(7)).toBe("Q3");
    expect(yearSlotSubLabel(7)).toBe("Feb-Apr");
    expect(yearSlotLabel(1)).toBe("Q1");
    expect(yearSlotSubLabel(1)).toBe("Sep-Nov");
  });

  it("periodLabelFor / periodSubLabelFor pick the year-layout label, else labelForPeriod", () => {
    hydrateTenantConfig(IDE_TENANT);
    expect(periodLabelFor(7, 8)).toBe("Y2 Q3");
    expect(periodLabelFor(7, 8, 0, { inYearTab: true })).toBe("Q3");
    expect(periodLabelFor(7, 8, 0, { inYearTab: true, withTerm: true })).toBe("Q3 · Feb-Apr");
    expect(periodSubLabelFor(7, 8, 4)).toBe("Feb-Apr");
    hydrateTenantConfig({ slug: "tum", rulesConfig: {}, featureFlags: {}, displayConfig: {} });
    expect(periodLabelFor(3, 4, 0, { inYearTab: true, withTerm: true })).toBe(labelForPeriod(3, 4, 0));
    expect(periodSubLabelFor(3, 4, 2)).toBe(subLabelForPeriod(3, 4, 2));
    expect(periodRangeLabel(3, 4)).toBe(`${qLabel(3)}-4`);
  });

  it("translates the year prefix at locale de", () => {
    hydrateTenantConfig({ ...IDE_TENANT, featureFlags: { multiSemester: true, bilingualDe: true } });
    setLocale("de");
    expect(periodDisplayLabel(6)).toBe("J2 Q2");
  });
});

describe("bandFor — configurable non-TUM quarter cap (S7)", () => {
  it("IDE: 20 EC cap and 10 EC floor from rulesConfig", () => {
    hydrateTenantConfig(IDE_TENANT);
    const at20 = bandFor(20, IDE_RULES, 8);
    expect(at20).toMatchObject({ ok: true, overCap: false, okLo: 10, okHi: 20 });
    expect(bandFor(18, IDE_RULES, 8).heavy).toBe(true);
    expect(bandFor(17, IDE_RULES, 8).heavy).toBe(false);
    expect(bandFor(25, IDE_RULES, 8).overCap).toBe(true);
    expect(bandFor(9, IDE_RULES, 8)).toMatchObject({ ok: false, warn: true });
  });

  it("IDE: half-point loads at n=8 — under-cap below 10, over-cap starts at 20.5", () => {
    hydrateTenantConfig(IDE_TENANT);
    expect(bandFor(9.5, IDE_RULES, 8)).toMatchObject({ ok: false, warn: true, overCap: false, okLo: 10, okHi: 20 });
    expect(bandFor(10, IDE_RULES, 8)).toMatchObject({ ok: true, warn: false, overCap: false, okLo: 10, okHi: 20 });
    expect(bandFor(20, IDE_RULES, 8)).toMatchObject({ ok: true, warn: false, overCap: false, okLo: 10, okHi: 20 });
    expect(bandFor(20.5, IDE_RULES, 8)).toMatchObject({ ok: false, warn: true, overCap: true, okLo: 10, okHi: 20 });
  });

  it("zero change: a non-TUM tenant that sets neither key keeps 12-19, heavy >= 17", () => {
    hydrateTenantConfig({ slug: "tudelft", rulesConfig: {}, featureFlags: {}, displayConfig: {} });
    expect(bandFor(19, {}, 4)).toMatchObject({ ok: true, overCap: false, okLo: 12, okHi: 19 });
    expect(bandFor(17, {}, 4).heavy).toBe(true);
    expect(bandFor(16, {}, 4).heavy).toBe(false);
    expect(bandFor(20, {}, 4).overCap).toBe(true);
  });

  it("zero change: TUM ignores its configured 25/35 and keeps the 20-35 literals", () => {
    const tumRules = { quarterOverloadEC: 35, quarterUnderloadEC: 25 };
    hydrateTenantConfig({ slug: "tum", rulesConfig: tumRules, featureFlags: {}, displayConfig: {} });
    expect(bandFor(20, tumRules, 4)).toMatchObject({ ok: true, okLo: 20, okHi: 35, overCap: false });
    expect(bandFor(33, tumRules, 4).heavy).toBe(true);
    expect(bandFor(32, tumRules, 4).heavy).toBe(false);
  });
});

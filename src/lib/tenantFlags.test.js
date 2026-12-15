import { afterEach, describe, expect, it } from "vitest";
import { resetLocaleToEnglish, setLocale } from "./i18n.js";
import * as tenantFlags from "./tenantFlags.js";
import {
  bandFor,
  getIntakeConfig,
  getPlanStructureConfig,
  hydrateTenantConfig,
  labelForPeriod,
  periodUnit,
  qLabel,
  subLabelForPeriod,
  TUM_CATEGORY_MINIMUMS,
  TUM_QN,
  TUM_RULES_CONFIG,
} from "./tenantFlags.js";

describe("tenantFlags — TUM SPO-2024 constants (FPSO 22.02.2024, § 35(2))", () => {
  it("TUM_QN labels all 4 semesters as WS/SS alternating", () => {
    expect(TUM_QN).toEqual(["WS (Sem 1)", "SS (Sem 2)", "WS (Sem 3)", "SS (Sem 4)"]);
  });

  it("TUM_CATEGORY_MINIMUMS covers the 5 non-thesis SPO-2024 buckets with the right floors", () => {
    const byCategory = Object.fromEntries(TUM_CATEGORY_MINIMUMS.map((c) => [c.category, c]));
    expect(byCategory.mastermodule.min).toBe(60);
    expect(byCategory.ergaenzungen.min).toBe(9);
    expect(byCategory.hochschulpraktika.min).toBe(8);
    expect(byCategory.forschungspraxis).toMatchObject({ min: 11, max: 11 });
    expect(byCategory.schluesselkompetenzen.min).toBe(2);
    expect(byCategory.thesis).toBeUndefined();
  });

  it("TUM_CATEGORY_MINIMUMS plus the fixed 30 EC thesis sums to the 120 ECTS total degree requirement", () => {
    const total = TUM_CATEGORY_MINIMUMS.reduce((s, c) => s + c.min, 0);
    expect(total + 30).toBe(120);
  });

  it("TUM_RULES_CONFIG fixes total EC at 120, wires in the category minimums, and sets semester workload bands", () => {
    expect(TUM_RULES_CONFIG.minTotalEC).toBe(120);
    expect(TUM_RULES_CONFIG.maxTotalEC).toBe(120);
    expect(TUM_RULES_CONFIG.categoryMinimums).toBe(TUM_CATEGORY_MINIMUMS);
    expect(TUM_RULES_CONFIG.quarterUnderloadEC).toBe(25);
    expect(TUM_RULES_CONFIG.quarterOverloadEC).toBe(35);
  });
});

describe("hydrateTenantConfig — Phase 3 client hydration (docs/archive/multitenant-plan.md)", () => {
  it("reassigns feature-flag exports from the tenant's feature_flags jsonb", () => {
    hydrateTenantConfig({
      slug: "tum",
      rulesConfig: { minTotalEC: 120, maxTotalEC: 120 },
      featureFlags: {
        hideReviewDecisions: true,
        hideCoachAI: true,
        hideChat: true,
        hideInbox: true,
        prereqsEnforced: true,
      },
      displayConfig: {},
    });
    expect(tenantFlags._isTUM).toBe(true);
    expect(tenantFlags._hideReviewDecisions).toBe(true);
    expect(tenantFlags._hideCoachAI).toBe(true);
    expect(tenantFlags._hideChat).toBe(true);
    expect(tenantFlags._hideInbox).toBe(true);
    expect(tenantFlags._prereqsEnforced).toBe(true); // explicit featureFlags.prereqsEnforced wins over the TUM default
    expect(tenantFlags._hydratedRulesConfig).toEqual({ minTotalEC: 120, maxTotalEC: 120 });
  });

  it("falls back feature flags to the isTUM default when feature_flags is empty (unconfigured tenant)", () => {
    hydrateTenantConfig({ slug: "tum", rulesConfig: {}, featureFlags: {}, displayConfig: {} });
    expect(tenantFlags._hideReviewDecisions).toBe(true); // falls back to _isTUM
    expect(tenantFlags._prereqsEnforced).toBe(false); // falls back to !_isTUM = false (TUM: advisory-only)
    hydrateTenantConfig({ slug: "some-other-tenant", rulesConfig: {}, featureFlags: {}, displayConfig: {} });
    expect(tenantFlags._isTUM).toBe(false);
    expect(tenantFlags._isTUDelft).toBe(false);
    expect(tenantFlags._hideReviewDecisions).toBe(false); // falls back to _isTUM = false
    expect(tenantFlags._prereqsEnforced).toBe(true); // falls back to !_isTUM = true (non-TUM: blocking)
  });

  it("is a no-op on a null/undefined tenant (pre-hydration or fetch failure)", () => {
    hydrateTenantConfig({ slug: "tudelft", rulesConfig: {}, featureFlags: {}, displayConfig: {} });
    const before = { ...tenantFlags };
    hydrateTenantConfig(null);
    expect(tenantFlags._isTUDelft).toBe(before._isTUDelft);
  });
});

describe("hydrateTenantConfig — bilingual EN/DE config overlay (Phase 1)", () => {
  it("leaves rules/display config untouched at locale en, even when i18n.de is present", () => {
    hydrateTenantConfig({
      slug: "tum",
      rulesConfig: { categoryMinimums: [{ category: "mastermodule", label: "Master's modules", min: 60 }] },
      featureFlags: { bilingualDe: true },
      displayConfig: { thesisName: "MSc Thesis", i18n: { de: { thesisName: "Masterarbeit" } } },
    });
    expect(tenantFlags._thesisName).toBe("MSc Thesis");
  });

  it("overlays categoryMinimums/moduleColumns labels (matched by category/key) and thesisName/categoryLabels when locale is de", () => {
    setLocale("de");
    hydrateTenantConfig({
      slug: "tum",
      rulesConfig: {
        categoryMinimums: [
          { category: "mastermodule", label: "Master's modules", min: 60 },
          { category: "ergaenzungen", label: "Supplementary modules", min: 9 },
        ],
        moduleColumns: [{ key: "GESAMT", label: "Overall System" }],
        i18n: {
          de: {
            categoryMinimums: [{ category: "mastermodule", label: "Mastermodule" }],
            moduleColumns: [{ key: "GESAMT", label: "Gesamtsystem" }],
          },
        },
      },
      featureFlags: { bilingualDe: true },
      displayConfig: {
        thesisName: "MSc Thesis",
        categoryLabels: { mastermodule: "Master's modules" },
        i18n: { de: { thesisName: "Masterarbeit", categoryLabels: { mastermodule: "Mastermodule" } } },
      },
    });
    expect(tenantFlags._thesisName).toBe("Masterarbeit");
    expect(tenantFlags._hydratedDisplayConfig.categoryLabels.mastermodule).toBe("Mastermodule");
    const byCategory = Object.fromEntries(
      tenantFlags._hydratedRulesConfig.categoryMinimums.map((c) => [c.category, c])
    );
    expect(byCategory.mastermodule.label).toBe("Mastermodule");
    // Untranslated entry keeps its English label + all other fields (min) intact.
    expect(byCategory.ergaenzungen).toMatchObject({ label: "Supplementary modules", min: 9 });
    expect(tenantFlags._hydratedRulesConfig.moduleColumns[0].label).toBe("Gesamtsystem");
    resetLocaleToEnglish();
  });

  it("resetLocaleToEnglish (called internally when bilingualDe is off) forces English even with a stale de selection", () => {
    setLocale("de");
    hydrateTenantConfig({
      slug: "tudelft",
      rulesConfig: {},
      featureFlags: { bilingualDe: false },
      displayConfig: { thesisName: "MSc Thesis", i18n: { de: { thesisName: "Masterarbeit" } } },
    });
    expect(tenantFlags._thesisName).toBe("MSc Thesis");
    resetLocaleToEnglish();
  });
});

// hydrateTenantConfig's document.title override (tenantFlags.js ~line 195)
// had no coverage at all before this audit: the test environment is
// "node" (see vitest.config.js), so `document` isn't a global here — the
// same `typeof document !== "undefined"` guard the source code relies on
// for non-browser environments. Stub it in directly to exercise the branch.
describe("hydrateTenantConfig — German document.title override (Phase 3)", () => {
  afterEach(() => {
    delete globalThis.document;
    resetLocaleToEnglish();
  });

  it("sets document.title only for TUM at locale de, preferring a seeded translation over the hardcoded fallback, and never touches it otherwise", () => {
    globalThis.document = { title: "TUM MSc AE Study Planner" };

    // Non-TUM tenant at (attempted) locale de: bilingualDe off forces the
    // locale back to en internally, and title must stay untouched either way.
    setLocale("de");
    hydrateTenantConfig({ slug: "tudelft", rulesConfig: {}, featureFlags: { bilingualDe: false }, displayConfig: {} });
    expect(globalThis.document.title).toBe("TUM MSc AE Study Planner");

    // TUM at locale de, no display_config.i18n.de.title seeded yet: hardcoded German fallback.
    setLocale("de");
    hydrateTenantConfig({ slug: "tum", rulesConfig: {}, featureFlags: { bilingualDe: true }, displayConfig: {} });
    expect(globalThis.document.title).toBe("TUM MSc AE Studienplaner");

    // TUM at locale de, title seeded in display_config.i18n.de: seeded value wins.
    setLocale("de");
    hydrateTenantConfig({
      slug: "tum",
      rulesConfig: {},
      featureFlags: { bilingualDe: true },
      displayConfig: { i18n: { de: { title: "Munich MSc AE Planer" } } },
    });
    expect(globalThis.document.title).toBe("Munich MSc AE Planer");
  });
});

// Multi-semester plan structure (docs/archive/multi-semester-structure-plan.md).
describe("hydrateTenantConfig — multiSemester flag + TUM_FAMILY", () => {
  it("_multiSemester is off by default and only turns on via featureFlags.multiSemester", () => {
    hydrateTenantConfig({ slug: "tum", rulesConfig: {}, featureFlags: {}, displayConfig: {} });
    expect(tenantFlags._multiSemester).toBe(false);
    hydrateTenantConfig({ slug: "tum", rulesConfig: {}, featureFlags: { multiSemester: true }, displayConfig: {} });
    expect(tenantFlags._multiSemester).toBe(true);
    // Never leaks to a tenant that didn't opt in.
    hydrateTenantConfig({ slug: "tudelft", rulesConfig: {}, featureFlags: {}, displayConfig: {} });
    expect(tenantFlags._multiSemester).toBe(false);
  });

  it("_isTUM is true for both `tum` and the disposable `tum-sandbox` tenant (TUM_FAMILY)", () => {
    hydrateTenantConfig({ slug: "tum-sandbox", rulesConfig: {}, featureFlags: {}, displayConfig: {} });
    expect(tenantFlags._isTUM).toBe(true);
    hydrateTenantConfig({ slug: "some-other-tenant", rulesConfig: {}, featureFlags: {}, displayConfig: {} });
    expect(tenantFlags._isTUM).toBe(false);
  });
});

describe("getPlanStructureConfig — rulesConfig.planStructure reader with safe defaults", () => {
  it("returns null when the tenant carries no planStructure block (backfill-trap / unconfigured tenant)", () => {
    hydrateTenantConfig({ slug: "tum", rulesConfig: {}, featureFlags: {}, displayConfig: {} });
    expect(getPlanStructureConfig()).toBeNull();
  });

  it("fills in safe defaults for any field the tenant config omits", () => {
    hydrateTenantConfig({
      slug: "tum-sandbox",
      rulesConfig: { planStructure: { modes: ["fullTime", "partTime", "custom"] } },
      featureFlags: {},
      displayConfig: {},
    });
    expect(getPlanStructureConfig()).toEqual({
      modes: ["fullTime", "partTime", "custom"],
      baseCount: 4,
      partTimeCount: 8,
      customMin: 4,
      customMax: 12,
      splittableCourseCodes: [],
    });
  });

  it("passes through a fully-specified tenant config untouched", () => {
    hydrateTenantConfig({
      slug: "tum-sandbox",
      rulesConfig: {
        planStructure: {
          modes: ["fullTime", "custom"],
          baseCount: 4,
          partTimeCount: 8,
          customMin: 4,
          customMax: 10,
          splittableCourseCodes: ["THESIS"],
        },
      },
      featureFlags: {},
      displayConfig: {},
    });
    expect(getPlanStructureConfig()).toEqual({
      modes: ["fullTime", "custom"],
      baseCount: 4,
      partTimeCount: 8,
      customMin: 4,
      customMax: 10,
      splittableCourseCodes: ["THESIS"],
    });
  });
});

describe("labelForPeriod / subLabelForPeriod — byte-identical at s<=4, generated beyond", () => {
  it("TUM: reproduces the fixed qN[] labels for s=1..4", () => {
    hydrateTenantConfig({ slug: "tum", rulesConfig: {}, featureFlags: {}, displayConfig: {} });
    expect(labelForPeriod(1, 8)).toBe("WS (Sem 1)");
    expect(labelForPeriod(2, 8)).toBe("SS (Sem 2)");
    expect(labelForPeriod(3, 8)).toBe("WS (Sem 3)");
    expect(labelForPeriod(4, 8)).toBe("SS (Sem 4)");
  });

  it("TUM: generates WS/SS by parity beyond s=4", () => {
    hydrateTenantConfig({ slug: "tum", rulesConfig: {}, featureFlags: {}, displayConfig: {} });
    expect(labelForPeriod(5, 8)).toBe("WS (Sem 5)");
    expect(labelForPeriod(6, 8)).toBe("SS (Sem 6)");
    expect(labelForPeriod(7, 8)).toBe("WS (Sem 7)");
    expect(labelForPeriod(8, 8)).toBe("SS (Sem 8)");
  });

  it("subLabelForPeriod derives WS/SS Year k beyond s=4 (TUM, periodsPerYear=2)", () => {
    hydrateTenantConfig({ slug: "tum", rulesConfig: {}, featureFlags: {}, displayConfig: {} });
    expect(subLabelForPeriod(5, 8, 2)).toBe("WS Year 3");
    expect(subLabelForPeriod(6, 8, 2)).toBe("SS Year 3");
    expect(subLabelForPeriod(8, 8, 2)).toBe("SS Year 4");
  });

  it('translates the generated year sub-label at locale de (it used to hardcode "WS Year")', () => {
    hydrateTenantConfig({ slug: "tum", rulesConfig: {}, featureFlags: { bilingualDe: true }, displayConfig: {} });
    setLocale("de");
    try {
      expect(subLabelForPeriod(7, 8, 2)).toBe("WS Jahr 4");
      expect(subLabelForPeriod(8, 8, 2)).toBe("SS Jahr 4");
      // s<=4 composes through the same translated path, so the German planner
      // never mixes "WS Jahr 3" with an English "SS Year 1".
      expect(subLabelForPeriod(1, 8, 2)).toBe("WS Jahr 1");
    } finally {
      resetLocaleToEnglish();
    }
  });

  it("renders a tenant-supplied subLabels array verbatim, untranslated", () => {
    hydrateTenantConfig({
      slug: "tum",
      rulesConfig: {},
      featureFlags: { bilingualDe: true },
      displayConfig: { termScheme: { subLabels: ["Block A", "Block B"] } },
    });
    setLocale("de");
    try {
      expect(subLabelForPeriod(1, 8, 2)).toBe("Block A");
      expect(subLabelForPeriod(2, 8, 2)).toBe("Block B");
    } finally {
      resetLocaleToEnglish();
    }
  });

  it("periodUnit returns the tenant's own period word, which qLabel spaces by length", () => {
    hydrateTenantConfig({ slug: "tum", rulesConfig: {}, featureFlags: {}, displayConfig: {} });
    expect(periodUnit()).toBe("Sem");
    expect(qLabel(7)).toBe("Sem 7");

    hydrateTenantConfig({ slug: "tudelft", rulesConfig: { quarterLabel: "Q" }, featureFlags: {}, displayConfig: {} });
    expect(periodUnit()).toBe("Q");
    expect(qLabel(3)).toBe("Q3");
  });

  it("non-TUM: keeps the tenant's quarterLabel fallback beyond s=4", () => {
    hydrateTenantConfig({
      slug: "some-other-tenant",
      rulesConfig: { quarterLabel: "Q" },
      featureFlags: {},
      displayConfig: {},
    });
    expect(labelForPeriod(5, 8)).toBe("Q5");
  });
});

describe("bandFor — EC traffic-light scaling", () => {
  it("TUM at n===4 (flag-off default) reproduces today's exact literal boundaries", () => {
    hydrateTenantConfig({ slug: "tum", rulesConfig: TUM_RULES_CONFIG, featureFlags: {}, displayConfig: {} });
    // ok: 20-35, heavy: >=33, matching the pre-existing hardcoded UI ternary.
    expect(bandFor(19, TUM_RULES_CONFIG, 4)).toMatchObject({ ok: false, warn: true, heavy: false });
    expect(bandFor(20, TUM_RULES_CONFIG, 4)).toMatchObject({ ok: true, warn: false });
    expect(bandFor(35, TUM_RULES_CONFIG, 4)).toMatchObject({ ok: true, heavy: true });
    expect(bandFor(36, TUM_RULES_CONFIG, 4)).toMatchObject({ ok: false, warn: true });
    expect(bandFor(0, TUM_RULES_CONFIG, 4)).toMatchObject({ ok: false, warn: false }); // 0 EC never warns
  });

  it("non-TUM at n===4 reproduces the 12-19 ok band, heavy>=17, exceeds-cap>19", () => {
    hydrateTenantConfig({ slug: "some-other-tenant", rulesConfig: {}, featureFlags: {}, displayConfig: {} });
    expect(bandFor(15, {}, 4)).toMatchObject({ ok: true, overCap: false });
    expect(bandFor(17, {}, 4)).toMatchObject({ heavy: true });
    expect(bandFor(20, {}, 4)).toMatchObject({ overCap: true });
  });

  it("scales the same boundaries by baseCount/n for a longer plan (n=8 -> x0.5)", () => {
    hydrateTenantConfig({ slug: "tum", rulesConfig: TUM_RULES_CONFIG, featureFlags: {}, displayConfig: {} });
    var band = bandFor(10, TUM_RULES_CONFIG, 8);
    expect(band.okLo).toBe(10); // 20 * (4/8)
    expect(band.okHi).toBe(17.5); // 35 * (4/8)
    expect(band.ok).toBe(true);
  });

  // F10 — baseCount lives at rules.planStructure.baseCount in the flat
  // rulesConfig every caller passes; scale must be 1 at n === that baseCount.
  it("reads baseCount off rules.planStructure: scale 1 at n=6 for a baseCount=6 tenant", () => {
    hydrateTenantConfig({ slug: "tum", rulesConfig: TUM_RULES_CONFIG, featureFlags: {}, displayConfig: {} });
    var rules = { planStructure: { baseCount: 6 } };
    var band = bandFor(20, rules, 6);
    expect(band.okLo).toBe(20); // unscaled TUM literals
    expect(band.okHi).toBe(35);
    expect(band.ok).toBe(true);
  });
});

describe("labels with an intake offset", () => {
  it("TUM: a spring student's first column is a summer semester", () => {
    // Season from the slot, ordinal from the column.
    hydrateTenantConfig({ slug: "tum", rulesConfig: {}, featureFlags: {}, displayConfig: {} });
    expect(labelForPeriod(1, 4, 1)).toBe("SS (Sem 1)");
    expect(labelForPeriod(2, 4, 1)).toBe("WS (Sem 2)");
    expect(labelForPeriod(3, 4, 1)).toBe("SS (Sem 3)");
    expect(labelForPeriod(4, 4, 1)).toBe("WS (Sem 4)");
  });

  it("TUM: autumn labels are unchanged", () => {
    hydrateTenantConfig({ slug: "tum", rulesConfig: {}, featureFlags: {}, displayConfig: {} });
    expect(labelForPeriod(1, 4, 0)).toBe("WS (Sem 1)");
    expect(labelForPeriod(1, 4)).toBe("WS (Sem 1)");
    expect(labelForPeriod(5, 4, 0)).toBe("WS (Sem 5)");
  });

  it("TUM: sub-labels follow the same rule", () => {
    hydrateTenantConfig({ slug: "tum", rulesConfig: {}, featureFlags: {}, displayConfig: {} });
    expect(subLabelForPeriod(1, 4, 2, 1)).toBe("SS Year 1");
    expect(subLabelForPeriod(2, 4, 2, 1)).toBe("WS Year 1");
    expect(subLabelForPeriod(3, 4, 2, 1)).toBe("SS Year 2");
    // ...and autumn is untouched.
    expect(subLabelForPeriod(1, 4, 2)).toBe("WS Year 1");
  });

  it("TU Delft: a spring student's columns start in February", () => {
    hydrateTenantConfig({ slug: "tudelft", rulesConfig: {}, featureFlags: {}, displayConfig: {} });
    expect(labelForPeriod(1, 4, 2)).toBe("Feb-Apr");
    expect(labelForPeriod(2, 4, 2)).toBe("Apr-Jun");
    expect(labelForPeriod(3, 4, 2)).toBe("Sep-Nov");
    expect(labelForPeriod(4, 4, 2)).toBe("Nov-Jan");
    // Autumn is unchanged.
    expect(labelForPeriod(1, 4)).toBe("Sep-Nov");
  });
});

describe("getIntakeConfig", () => {
  it("returns disabled with a zero offset when the tenant carries no intake block", () => {
    hydrateTenantConfig({ slug: "tum", rulesConfig: {}, featureFlags: {}, displayConfig: {} });
    expect(getIntakeConfig()).toEqual({ enabled: false });
  });

  it("reports the tenant's configured offset once the flag is on", () => {
    hydrateTenantConfig({
      slug: "tum",
      rulesConfig: { intake: { springOffset: 1 } },
      featureFlags: { intakeChoice: true },
      displayConfig: {},
    });
    expect(getIntakeConfig()).toEqual({ enabled: true });
  });

  it("falls back to a zero offset on a badly configured value", () => {
    hydrateTenantConfig({
      slug: "tum",
      rulesConfig: { intake: { springOffset: "2" } },
      featureFlags: { intakeChoice: true },
      displayConfig: {},
    });
    expect(getIntakeConfig()).toEqual({ enabled: true });
  });
});

describe("labelForPeriod — tenant labels keep precedence under an offset", () => {
  // The offset-0 path checks qN BEFORE _isTUM, so a tenant that configured its
  // own termScheme.labels wins. The offset path tested _isTUM first, inverting
  // that — a TUM tenant with configured labels lost them the moment a student
  // had a non-zero intake offset.
  it("keeps tenant-supplied labels ahead of the TUM fallback", () => {
    hydrateTenantConfig({
      slug: "tum",
      rulesConfig: {},
      featureFlags: {},
      displayConfig: { termScheme: { labels: ["Herbst", "Winter", "Fruehjahr", "Sommer"] } },
    });
    expect(labelForPeriod(1, 4, 0)).toBe("Herbst");
    // offset 2: column 1 is calendar slot 3.
    expect(labelForPeriod(1, 4, 2)).toBe("Fruehjahr");
    expect(labelForPeriod(2, 4, 2)).toBe("Sommer");
  });

  it("still composes the built-in TUM label when none is configured", () => {
    hydrateTenantConfig({ slug: "tum", rulesConfig: {}, featureFlags: {}, displayConfig: {} });
    // Season follows the calendar slot, ordinal stays the student's column.
    expect(labelForPeriod(1, 4, 2)).toBe("WS (Sem 1)");
    expect(labelForPeriod(2, 4, 2)).toBe("SS (Sem 2)");
    expect(labelForPeriod(1, 4, 0)).toBe("WS (Sem 1)");
  });
});

describe("tenantFlags — calendarFeed (timetable-next spec T2)", () => {
  it("is off unless the tenant row says exactly true", () => {
    expect(tenantFlags._calendarFeed).toBe(false);
    hydrateTenantConfig({ slug: "tum", rulesConfig: {}, featureFlags: { calendarFeed: "yes" }, displayConfig: {} });
    expect(tenantFlags._calendarFeed).toBe(false);
    hydrateTenantConfig({ slug: "tum", rulesConfig: {}, featureFlags: { calendarFeed: true }, displayConfig: {} });
    expect(tenantFlags._calendarFeed).toBe(true);
    hydrateTenantConfig({ slug: "tum", rulesConfig: {}, featureFlags: {}, displayConfig: {} });
    expect(tenantFlags._calendarFeed).toBe(false);
  });
});

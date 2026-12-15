import { afterEach, describe, expect, it, vi } from "vitest";
import {
  formatDateTime,
  getLocale,
  localizeEntity,
  resetLocaleToEnglish,
  setCopyOverrides,
  setLocale,
  t,
} from "./i18n.js";

// localizeEntity is the Phase 1 choke point App.jsx's useCatalogue wiring
// (applyCourses/applyTracks) and src/pages/Timetable.jsx call on every
// course/track fetched from the server — these tests pin its EN-identity
// default and its per-field German overlay+fallback behavior directly,
// since App.jsx itself has no unit tests to exercise the call site.

afterEach(() => {
  resetLocaleToEnglish();
});

describe("localizeEntity", () => {
  it("is a no-op at locale en, even when the entity carries an i18n.de block", () => {
    const course = { code: "AE1", name: "Aerodynamics", desc: "d", i18n: { de: { name: "Aerodynamik", desc: "b" } } };
    const result = localizeEntity(course, ["name", "desc"]);
    expect(result).toEqual(course);
  });

  it("is a no-op for a null/undefined entity", () => {
    expect(localizeEntity(null, ["name"])).toBe(null);
    expect(localizeEntity(undefined, ["name"])).toBe(undefined);
  });

  it("overlays only the listed fields present in i18n.de at locale de, per-field EN fallback for the rest", () => {
    setLocale("de");
    const course = {
      code: "AE1",
      name: "Aerodynamics",
      desc: "English description",
      assessment: "Written exam",
      i18n: { de: { name: "Aerodynamik", assessment: "Schriftliche Pruefung" } }, // desc gap
    };
    const result = localizeEntity(course, ["name", "desc", "assessment"]);
    expect(result.name).toBe("Aerodynamik");
    expect(result.assessment).toBe("Schriftliche Pruefung");
    expect(result.desc).toBe("English description"); // gap falls back to English, never blank
    expect(result.code).toBe("AE1"); // untouched fields pass through
  });

  it("is a no-op at locale de when the entity has no i18n block at all (tudelft rows)", () => {
    setLocale("de");
    const course = { code: "AE1", name: "Aerodynamics" };
    expect(localizeEntity(course, ["name"])).toEqual(course);
  });

  it("does not mutate the original object", () => {
    setLocale("de");
    const course = { code: "AE1", name: "Aerodynamics", i18n: { de: { name: "Aerodynamik" } } };
    const result = localizeEntity(course, ["name"]);
    expect(course.name).toBe("Aerodynamics");
    expect(result).not.toBe(course);
  });
});

describe("t / getLocale / setLocale", () => {
  it("t() is identity at locale en", () => {
    expect(getLocale()).toBe("en");
    expect(t("Save plan")).toBe("Save plan");
  });

  it("setLocale + resetLocaleToEnglish round-trip", () => {
    setLocale("de");
    expect(getLocale()).toBe("de");
    resetLocaleToEnglish();
    expect(getLocale()).toBe("en");
  });

  // Regression test for a Phase 0 bug found while wiring up Phase 2's bulk
  // t() call sites: t() used to short-circuit to `return str` at locale
  // "en" *before* ever applying `{param}` interpolation, so every
  // parameterized call (e.g. t("{label}: {ec} / {range} EC", {...})) — the
  // majority of App.jsx/PlanChecklist.jsx's call sites — rendered literal
  // "{param}" placeholders in English, the app's default locale. Fixed in
  // src/lib/i18n.js so interpolation runs on the en-identity string too.
  it("t() interpolates {param} placeholders at locale en (not just locale de)", () => {
    expect(getLocale()).toBe("en");
    expect(t("{label}: {ec} / {range} EC", { label: "Thesis", ec: 35, range: "≤30" })).toBe("Thesis: 35 / ≤30 EC");
    expect(t("Step {n} of {total}", { n: 2, total: 5 })).toBe("Step 2 of 5");
  });

  it("t() interpolates {param} placeholders on the German translation at locale de", () => {
    setLocale("de");
    expect(t("Step {n} of {total}", { n: 2, total: 5 })).toBe("Schritt 2 von 5");
  });

  // Regression test: Array.prototype.join(undefined) falls back to its
  // default "," separator (not the string "undefined"), so an un-coerced
  // undefined param used to turn "{error}" into a stray comma — reachable
  // from real error-toast call sites (e.g. a caught non-Error's .message
  // being undefined). Found by adversarial review before this branch shipped.
  it("t() renders an undefined or null param as empty string, never a stray comma", () => {
    expect(t("Could not delete account: {error}", { error: undefined })).toBe("Could not delete account: ");
    expect(t("Could not delete account: {error}", { error: null })).toBe("Could not delete account: ");
  });

  // Spot-check a handful of real Phase 2 catalog entries end-to-end: the
  // English default renders unmodified, and forcing locale "de" renders the
  // human-translated German text.
  describe("de.js catalog spot-checks", () => {
    var samples = [
      ["Export PDF", "PDF exportieren"],
      ["Cancel", "Abbrechen"],
      ["Sign out", "Abmelden"],
      ["Submit for Review", "Zur Prüfung einreichen"],
      ["Loading…", "Wird geladen …"],
      ["+ Add", "+ Hinzufügen"],
      ["not in catalogue", "nicht im Katalog"],
    ];

    it.each(samples)("t(%j) is identity at locale en", (en) => {
      expect(getLocale()).toBe("en");
      expect(t(en)).toBe(en);
    });

    it.each(samples)("t(%j) returns the German translation at locale de", (en, de) => {
      setLocale("de");
      expect(t(en)).toBe(de);
    });

    // "Prereq: {list}" is parameterized (unlike the other spot-checks above),
    // so it needs its own {list} substitution check on both locales.
    it("t('Prereq: {list}') interpolates {list} and is identity at locale en", () => {
      expect(getLocale()).toBe("en");
      expect(t("Prereq: {list}", { list: "AE1, AE2" })).toBe("Prereq: AE1, AE2");
    });

    it("t('Prereq: {list}') returns the German translation with {list} substituted at locale de", () => {
      setLocale("de");
      expect(t("Prereq: {list}", { list: "AE1, AE2" })).toBe("Voraussetzung: AE1, AE2");
    });
  });
});

// formatDateTime had no coverage at all before this audit — it's the
// InboxPanel.jsx date-formatting choke point (replaces every inline
// try/catch fmtDate helper) and shares the same LOCALE_BCP47 mapping the
// rest of this module resolves against.
describe("formatDateTime", () => {
  it("returns '' for a falsy input (null/undefined/empty string), never throws", () => {
    expect(formatDateTime(null)).toBe("");
    expect(formatDateTime(undefined)).toBe("");
    expect(formatDateTime("")).toBe("");
  });

  it("formats using en-GB at locale en (default)", () => {
    expect(getLocale()).toBe("en");
    const out = formatDateTime("2026-03-15T14:30:00Z", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });
    expect(out).toBe("15 Mar 2026, 14:30");
  });

  it("formats using de-DE at locale de (same instant, German date order/separators)", () => {
    setLocale("de");
    const out = formatDateTime("2026-03-15T14:30:00Z", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });
    expect(out).toBe("15.03.2026, 14:30");
  });

  it("swallows an Intl formatting error on an invalid date and returns '' instead of throwing", () => {
    expect(formatDateTime("not-a-real-date")).toBe("");
  });
});

// Dev-only pseudo-locale walkthrough tool (?lang=xx): `_pseudo` is computed
// once at module load (same as `_locale`), so exercising the URL-detection
// branch needs a fresh module instance per case — stub `window` before each
// dynamic import, matching the module-load-time nature of the flag itself.
describe("t() pseudo-locale (?lang=xx dev walkthrough tool)", () => {
  afterEach(() => {
    delete globalThis.window;
    vi.resetModules();
  });

  it("wraps every t() output in ⟦brackets⟧ when ?lang=xx is present, so an unwrapped string in a walkthrough means a missed call site", async () => {
    vi.resetModules(); // bust the cache left by this file's own static top-level import
    globalThis.window = { location: { search: "?lang=xx" } };
    const mod = await import("./i18n.js");
    expect(mod.t("Save plan")).toBe("⟦Save plan⟧");
    expect(mod.t("{n} courses", { n: 3 })).toBe("⟦3 courses⟧"); // wraps after interpolation, not before
  });

  it("does not wrap when ?lang=xx is absent — normal en/de rendering is unaffected", async () => {
    vi.resetModules();
    globalThis.window = { location: { search: "?lang=de" } };
    const mod = await import("./i18n.js");
    expect(mod.t("Save plan")).toBe("Save plan"); // locale still resolves to "en" (no persisted "de"); no brackets either way
  });
});

// IDE pilot spec S8.1: per-tenant English wording via displayConfig.copy.
describe("setCopyOverrides", () => {
  afterEach(() => {
    setCopyOverrides({});
  });

  it("replaces an English source string", () => {
    setCopyOverrides({ "Select your Track": "Select your programme" });
    expect(t("Select your Track")).toBe("Select your programme");
  });

  it("is the identity without an override, and for a key the map lacks", () => {
    expect(t("Select your Track")).toBe("Select your Track");
    setCopyOverrides({ "Other key": "x" });
    expect(t("Select your Track")).toBe("Select your Track");
    expect(t("toString")).toBe("toString");
  });

  it("interpolates params into the override", () => {
    setCopyOverrides({ "Generated by AE Planner ({url}).": "Generated by Study Planner ({url})." });
    expect(t("Generated by AE Planner ({url}).", { url: "vetta.study" })).toBe(
      "Generated by Study Planner (vetta.study)."
    );
  });

  it("ignores a non-object map", () => {
    setCopyOverrides(["a"]);
    expect(t("a")).toBe("a");
    setCopyOverrides(null);
    expect(t("a")).toBe("a");
  });
});

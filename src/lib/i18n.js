// Locale resolution + lookup for the bilingual EN/DE toggle (TUM-only
// feature, gated by tenantFlags.js's _bilingualDe / feature_flags.bilingualDe).
//
// Mirrors tenantFlags.js's live-binding pattern: `_locale` is computed once
// at module load from localStorage / `?lang=` as a safe pre-hydration
// default, then hard-confirmed by tenantFlags.js's hydrateTenantConfig()
// once `/api/tenants` resolves — before first paint, since App.jsx gates all
// rendering behind `catalogueLoading` (see src/hooks/useCatalogue.js). The
// toggle itself (ChromeBar.jsx) calls setLocale() then `location.reload()`,
// so no reactive re-render machinery (context/provider) is needed — matches
// this app's existing "tenant config hydrated once pre-render, never
// reactively" architecture.
//
// See docs plan "Bilingual EN/DE Toggle — TUM Tenant", Phase 0.

import { de } from "../i18n/de.js";
import { storage } from "./storage.js";
import { getActiveTenantSlug } from "./tenant.js";

function storageKey() {
  return `aePlanner.${getActiveTenantSlug()}.lang.v1`;
}

function readStoredLocale() {
  var v;
  try {
    v = storage.get(storageKey());
  } catch (_e) {
    // storageKey() reads window.location — absent outside the browser.
    return null;
  }
  return v === "de" || v === "en" ? v : null;
}

function writeStoredLocale(lang) {
  try {
    storage.set(storageKey(), lang);
  } catch (_e) {
    /* non-fatal: locale just won't persist across reloads */
  }
}

function readUrlLocale() {
  if (typeof window === "undefined") return null;
  var v = new URLSearchParams(window.location.search).get("lang");
  return v === "de" || v === "en" ? v : null;
}

// Dev-only pseudo-locale (`?lang=xx`): wraps every t() output in ⟦brackets⟧
// so a visual walkthrough of the app immediately shows any unwrapped
// (untranslated call site) string as plain, unbracketed text. Deliberately
// NOT persisted to localStorage (readUrlLocale/writeStoredLocale only know
// "de"/"en") — it's a transient per-URL dev flag, not a selectable locale,
// so it can never leak into a real user's session.
var _pseudo = typeof window !== "undefined" && new URLSearchParams(window.location.search).get("lang") === "xx";

// Pre-hydration default: localStorage wins over `?lang=` (an explicit prior
// toggle choice shouldn't be clobbered by a stale shared link), and a
// `?lang=` deep link persists to localStorage on read so it "sticks" across
// the reload the toggle itself triggers. Default "en" when neither is set.
var _urlLocale = readUrlLocale();
if (_urlLocale) writeStoredLocale(_urlLocale);
var _locale = readStoredLocale() || _urlLocale || "en";

export function getLocale() {
  return _locale;
}

// Toggle entry point (ChromeBar.jsx): persist + update the live binding.
// Caller is responsible for `location.reload()` — this module never
// reloads on its own.
export function setLocale(lang) {
  var next = lang === "de" ? "de" : "en";
  _locale = next;
  writeStoredLocale(next);
}

// Hard-reset back to "en" without touching the persisted localStorage
// intent. Called from tenantFlags.js's hydrateTenantConfig whenever
// featureFlags.bilingualDe is off, so a stale `de` selection (leftover from
// before the flag was disabled, or from a different bilingual tenant) can
// never render German chrome on a tenant that doesn't support it. Does NOT
// clear localStorage: if the flag comes back on later, the user's prior
// choice is restored automatically.
export function resetLocaleToEnglish() {
  _locale = "en";
}

// English-string-as-key lookup. Identity (returns `str` unchanged, modulo
// `{n}`-param interpolation below) at locale "en" and for any key missing
// from the German catalog — this is the intentional fallback described in
// the plan, not a bug: a translation gap degrades to English, never to a
// blank string or a thrown error.
// `{n}`-style params are a simple string replace, no ICU pluralization.
// IMPORTANT: interpolation must run on both the "en" identity string and
// the German entry — `str` itself is the `{param}`-templated English
// source text (e.g. "{label}: {ec} / {range} EC"), so even the en-locale
// no-translation path still needs its params substituted, or every
// parameterized call site would render literal "{param}" placeholders in
// English (the app's default locale).
// Per-tenant English wording (displayConfig.copy, IDE spec S8.1): English
// source string -> replacement. Set by src/lib/tenantFlags.js's
// hydrateTenantConfig through setCopyOverrides, a setter rather than an
// import, so this module never depends on tenantFlags.js (which imports it).
// Empty for every tenant that sets no copy, so t() is unchanged for them.
// A null-prototype copy, so a key like "toString" never resolves to a builtin.
var _copyOverrides = Object.create(null);

export function setCopyOverrides(map) {
  _copyOverrides = Object.assign(Object.create(null), map && typeof map === "object" && !Array.isArray(map) ? map : {});
}

export function t(str, params) {
  // The override replaces the English SOURCE, so the German lookup and the
  // {param} interpolation below run on it exactly as they do on any string.
  var override = _copyOverrides[str];
  var src = typeof override === "string" ? override : str;
  var entry = _locale === "de" ? de[src] : undefined;
  var base = entry !== undefined ? entry : src;
  // params[key] must be coerced to a string before .join() — Array.prototype.join
  // falls back to its default "," separator (not the string "undefined") when
  // given `undefined`, so an un-coerced undefined param (e.g. a caught
  // non-Error's .message) would silently turn "{error}" into a stray comma.
  var out = !params
    ? base
    : Object.keys(params).reduce((acc, key) => acc.split(`{${key}}`).join(String(params[key] ?? "")), base);
  return _pseudo ? `⟦${out}⟧` : out;
}

// Shallow-copies `obj`, overriding each field in `fields` with
// `obj.i18n?.[locale]?.[field]` when present, else leaving the original
// (English) value. Single helper for courses/tracks/profiles/professions
// and tenant display-label bundles (Phase 1). No-op at locale "en" or when
// `obj` carries no i18n overrides for the current locale.
export function localizeEntity(obj, fields) {
  if (!obj || _locale === "en") return obj;
  var overrides = obj.i18n?.[_locale];
  if (!overrides) return obj;
  var out = { ...obj };
  fields.forEach((field) => {
    if (overrides[field] !== undefined) out[field] = overrides[field];
  });
  return out;
}

// Locale -> BCP-47 tag for Intl formatters. Centralized here so every
// Intl.DateTimeFormat (etc.) call site shares the same locale mapping
// instead of re-deriving "de" -> "de-DE" inline.
var LOCALE_BCP47 = { de: "de-DE", en: "en-GB" };

// Locale-aware date/time formatting, e.g. formatDateTime(d, { dateStyle:
// "medium", timeStyle: "short" }). Swallows Intl/invalid-date errors and
// returns "" (matches every existing inline try/catch fmtDate helper this
// replaces) rather than throwing during render.
export function formatDateTime(d, opts) {
  if (!d) return "";
  try {
    return new Intl.DateTimeFormat(LOCALE_BCP47[_locale] || LOCALE_BCP47.en, opts).format(new Date(d));
  } catch {
    return "";
  }
}

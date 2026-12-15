// Pure helpers that work on course objects.
// None of these depend on mutable catalogue state (C / TRACKS) — they only
// look at the course object that is passed in, or at static data maps.
// Safe to import from any component file.

import { courseModuleColumn } from "./ecTotals.js";
import { t } from "./i18n.js";
import { _hydratedDisplayConfig, _hydratedRulesConfig, TUM_MODULE_COLUMNS } from "./tenantFlags.js";
import { P } from "./theme.js";

export function isPickOne(c) {
  return c.span === 1 && c.quarters.length > 1;
}

// TUM SPO-2024 credit buckets (src/lib/validation.js categoryMinimums) — shown
// as the pill label so the catalogue's category structure is visible on each
// course card, not just in the plan-health ledger. Kept as the fallback
// default for pillLabel/pillBg below (matches scripts/catalogues/tum.config.json's
// display_config.categoryLabels/categoryColors byte-for-byte); a hydrated
// tenant's own display_config takes precedence once loaded — see
// hydrateTenantConfig in ./tenantFlags.js (Phase 4 of docs/archive/multitenant-plan.md).
export const TUM_CATEGORY_LABELS = {
  mastermodule: "Master's modules",
  ergaenzungen: "Supplementary modules",
  hochschulpraktika: "Lab courses",
  forschungspraxis: "Research practice",
  schluesselkompetenzen: "Key skills",
  thesis: "Thesis",
};

export const TUM_CATEGORY_COLOR_TOKENS = {
  mastermodule: "cyan",
  ergaenzungen: "purple",
  hochschulpraktika: "warn",
  forschungspraxis: "me",
  schluesselkompetenzen: "custom",
  thesis: "ppd",
};

// Each bucket gets its own hue so the pill/left-border actually distinguishes
// categories on the card — otherwise everything falls through to the generic
// P.green default because c.type is "elective" for every non-core course.
// Read P's properties lazily (not snapshotted into a const) so tenant
// branding applied later via applyBranding() still takes effect.
function categoryColor(category) {
  if (!category) return null;
  const colorTokens = _hydratedDisplayConfig.categoryColors || TUM_CATEGORY_COLOR_TOKENS;
  const token = colorTokens[category];
  return token && P[token] ? P[token] : null;
}

export function categoryLabel(category) {
  if (!category) return null;
  const labels = _hydratedDisplayConfig.categoryLabels || TUM_CATEGORY_LABELS;
  return labels[category] || null;
}

// Returns the SPO Appendix-1 elective master's-module column a course
// belongs to (config-driven: rulesConfig.moduleColumns, falling back to the
// pre-hydration TUM_MODULE_COLUMNS constant), or null if the course isn't a
// mastermodule / no column config exists for this tenant. Courses with no
// matching `tracks[]` entry fall into the track:null column (pillar 7 —
// Engineering Flexibilization).
// The mapping itself is ecTotals.js's courseModuleColumn; this only supplies
// the hydrated tenant columns.
export function moduleColumn(c) {
  if (!c || c.category !== "mastermodule") return null;
  return courseModuleColumn(c, _hydratedRulesConfig.moduleColumns || TUM_MODULE_COLUMNS);
}

export function pillBg(c, inPlan, compulsory) {
  if (c.category === "ppd") return P.ppd;
  if (c.category === "custom") return P.custom;
  if (c.category === "me") return P.me;
  // All 7 columns share one color (the existing mastermodule token) so the
  // column split reads as one family, not a rainbow of unrelated hues.
  const color = categoryColor(c.category);
  if (color) return color;
  // Provenance (how the course got into the plan) is ONE brand hue told apart
  // by weight — see pillVariant() below and Pill.jsx. This return value is
  // only the representative swatch/stripe colour now (legend rows, the
  // flat-variant left stripe); the actual pill background/border/text for
  // these three comes from the `variant` the caller also passes to <Pill>.
  if (inPlan && compulsory) return c.type === "core" ? P.brandFill : P.cyanDk;
  return P.cyanDk;
}

// The provenance-pill weight (DESIGN.md → "Module card — three signals"):
// core = filled, profile = outlined, elective = plain tint, all one brand
// hue. Returns null for every category-based pill (PPD, ME, CUSTOM, TUM's
// mastermodule/category buckets) — those keep their own distinct hue via the
// legacy bg-derived Pill styling, so a caller must pass this alongside
// pillBg() and NOT pass it when overriding with a raw hex (e.g. Plan-B accent).
export function pillVariant(c, inPlan, compulsory) {
  if (!c || c.category) return null;
  if (inPlan && compulsory) return c.type === "core" ? "filled" : "outline";
  return "tint";
}

export function pillLabel(c, inPlan, compulsory) {
  if (c.category === "ppd") return "PPD";
  if (c.category === "custom") return "CUSTOM";
  if (c.category === "me") return "ME";
  const col = moduleColumn(c);
  if (col) return t("Column {n} · {label}", { n: col.n, label: col.label });
  const label = categoryLabel(c.category);
  if (label) return label;
  if (inPlan && compulsory) return c.type === "core" ? "core" : "profile";
  return "elective";
}

// Managed tag vocabulary per placement, matching scripts/catalogues/tum.json's
// existing conventions (see courseHelpers exploration in
// docs/archive/tum-module-columns-plan.md). Only these tags are added/removed when an
// admin changes a course's placement — any other tag on the course (AI-added,
// hand-authored) is left untouched.
const PLACEMENT_MANAGED_TAGS = [
  "core-module",
  "free-elective",
  "aerospace",
  "supplementary",
  "lab-course",
  "research-practice",
  "key-skills",
  "thesis",
  "systems",
  "propulsion",
  "aerodynamics",
  "structures",
  "dynamics-control",
  "programme-specific",
];

const COLUMN_TAG_BY_TRACK = {
  GESAMT: "systems",
  ANTRIEB: "propulsion",
  FLUID: "aerodynamics",
  STRUKTUR: "structures",
  DYNAMIK: "dynamics-control",
  STUDSPEZ: "programme-specific",
};

const CATEGORY_TAGS = {
  ergaenzungen: ["supplementary"],
  hochschulpraktika: ["lab-course"],
  forschungspraxis: ["research-practice"],
  schluesselkompetenzen: ["key-skills"],
  thesis: ["thesis", "aerospace"],
};

// One dropdown option per pill a student can actually see on a TUM course
// card: the 7 SPO Appendix-1 columns (mastermodule split by track — no bare
// "Master's modules" option, per the unify-admin-pills request) plus the
// non-mastermodule categories. Falls back to a plain type/category list for
// tenants without moduleColumns configured (e.g. tudelft).
export function placementOptions(rulesConfig, displayConfig) {
  const rc = rulesConfig || _hydratedRulesConfig;
  const dc = displayConfig || _hydratedDisplayConfig;
  const columns = rc.moduleColumns;
  const categoryLabels = dc.categoryLabels || {};

  if (columns?.length) {
    const options = columns.map((col) => ({
      value: `mastermodule:${col.track || "FLEX"}`,
      label: `Column ${col.n} · ${col.label}`,
      type: "elective",
      category: "mastermodule",
      tracks: col.track ? [col.track] : [],
    }));
    for (const [category, label] of Object.entries(categoryLabels)) {
      if (category === "mastermodule") continue;
      options.push({ value: `category:${category}`, label, type: "elective", category, tracks: [] });
    }
    return options;
  }

  // Non-TUM fallback: plain type/category list (ppd/custom must write to
  // `category`, never `type` — course_type enum only has core/profile/elective).
  const options = [
    { value: "type:core", label: "core", type: "core", category: null, tracks: [] },
    { value: "type:profile", label: "profile", type: "profile", category: null, tracks: [] },
    { value: "type:elective", label: "elective", type: "elective", category: null, tracks: [] },
  ];
  for (const [category, label] of Object.entries(categoryLabels)) {
    options.push({ value: `category:${category}`, label, type: "elective", category, tracks: [] });
  }
  return options;
}

// Resolves an existing course to the `value` of the placementOptions() entry
// that describes it, so the admin edit modal preselects the right pill.
export function placementValueOf(c) {
  if (c.category === "mastermodule") {
    const col = moduleColumn(c);
    return `mastermodule:${col?.track || "FLEX"}`;
  }
  if (c.category) return `category:${c.category}`;
  return `type:${c.type || "elective"}`;
}

// The managed tag set a placement option should carry, e.g. for tagging a
// course after a placement change (see PLACEMENT_MANAGED_TAGS above for the
// tags this replaces on save).
function placementTags(option) {
  if (option.category === "mastermodule") {
    const track = option.tracks?.[0];
    if (!track) return ["core-module", "free-elective"];
    return ["core-module", COLUMN_TAG_BY_TRACK[track], "aerospace"].filter(Boolean);
  }
  return CATEGORY_TAGS[option.category] || [];
}

export function withPlacementTags(existingTags, option) {
  const kept = (existingTags || []).filter((tg) => !PLACEMENT_MANAGED_TAGS.includes(tg));
  const managed = placementTags(option);
  return [...new Set([...kept, ...managed])];
}

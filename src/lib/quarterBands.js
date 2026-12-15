// One call pattern for the per-period EC band painted on every semester
// column — and one place that spells the EC chip.
//
// This is deliberately NOT an extraction of the computation. `totEcQ`
// (validation.js) and `bandFor` (tenantFlags.js) are already single, pure,
// tested sources and neither moves here. What was duplicated five times over
// was the CALL PATTERN around them — which plan to sum, which `n` to scale
// by, whether `pinnedEcByQuarter` is passed at all, and whether a stretched
// plan blanks the band — plus the chip string itself, which existed verbatim
// in five files. A sixth copy written next to the column headers (the Stage A
// strip, docs/plans/2026-09-22-w12-browse-keeps-grid.md §4) would have been
// visibly wrong in a single screenshot the first time any of those arguments
// drifted.
//
// Pure: no React, no DOM, no tenant hydration of its own. `bandFor`'s refusal
// to import validation.js (tenantFlags.js:648-649) still holds — the join
// between the two lives here instead.
import { t } from "./i18n.js";
import { bandFor } from "./tenantFlags.js";
import { immovableEcInQuarter, totEcQ } from "./validation.js";

// A stretched plan has no per-period EC target at all (owner decision
// 2026-08-22, planStructure.js isStretchedPlan), so the caller asks for a
// blank band and the card shows the plain EC sum: no colour, no "high
// workload" nudge. Byte-identical to the literal App.jsx used inline.
// A fresh object per call — a shared frozen one would be handed to five
// renderers that are free to read `.okLo` off it and find nothing.
function blankBand() {
  return { ok: false, warn: false, heavy: false, overCap: false };
}

// `pinnedEcByQuarter` is OPTIONAL and means "I already memoized this map".
// App.jsx does (App.jsx:1299-1303, over displayPlan, handed to the grid AND
// to useAnalyticsSession so the paint and the friction metric cannot
// disagree). SemesterGrid does not, and computing it here from the plan it
// passed reproduces exactly what it used to do inline. The default is
// therefore the CORRECT pinned floor, never a silent 0 — omitting the map
// must not quietly turn the "you cannot act on this" suppression back off.
function pinnedEcOf(plan, q, pinnedEcByQuarter) {
  if (pinnedEcByQuarter && typeof pinnedEcByQuarter === "object") return pinnedEcByQuarter[q] || 0;
  return immovableEcInQuarter(plan, q);
}

// `plan` is whichever list the CALLER renders — displayPlan for the
// multi-semester grid (a toggled split only lives in splitCourseCodes until
// the next restructure stamps spanOverride, so the raw entries would show 30
// EC in one card while validation counts 15/15), the raw plan everywhere
// else. Deciding that here would silently change one of the two.
export function quarterBands({ plan, quarters, rules, n, pinnedEcByQuarter, stretched } = {}) {
  var entries = Array.isArray(plan) ? plan : [];
  var qs = Array.isArray(quarters) ? quarters : [];
  return qs.map((q) => {
    var ec = totEcQ(entries, q);
    return {
      q: q,
      ec: ec,
      band: stretched ? blankBand() : bandFor(ec, rules, n, pinnedEcOf(entries, q, pinnedEcByQuarter)),
    };
  });
}

// The EC chip, spelled once. `⚠` and `✓` are status glyphs, not translatable
// copy; the number and its unit go through t() exactly as they always did.
export function ecChipLabel(ec, band) {
  var prefix = band?.warn ? "⚠ " : band?.ok ? "✓ " : "";
  return prefix + t("{ec} EC", { ec: Number(ec).toFixed(1) });
}

// The red "Exceeds N EC cap" chip, spelled once. N is the band's own ceiling
// (bandFor's okHi), so a tenant with its own quarterOverloadEC (IDE: 20) says
// its own number; every tenant without one still reads "Exceeds 19 EC cap".
export function overCapLabel(band) {
  var n = band.okHi;
  return t("Exceeds {n} EC cap", { n: Number.isInteger(n) ? String(n) : n.toFixed(1) });
}

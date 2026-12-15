// "Show what I still need" — turns the student's REAL remaining degree
// requirements into ready-to-apply Browse filter states (GitHub issue #124 W5).
//
// THE ONE RULE THIS MODULE EXISTS TO ENFORCE: no EC or gate math happens here.
// Every number below is read straight off `computePlanConstraints()` (via
// `computeCategoryTargets()` for the category buckets and `columnHeadroom` for
// the SPO module columns), which is the same object the AI coach, the
// suggestion pipeline and the validation rail already plan against. A second,
// hand-rolled copy of "how much EC is still missing" that drifts from
// src/lib/validation.js is a far worse outcome than no feature at all — it
// would tell a student they are done when the submission gate says otherwise.
//
// Pure: no React, no DOM, no tenantFlags.js import. Everything tenant-shaped
// (which categories/columns are actually browsable) arrives as an argument,
// exactly like facetCounts.js — which is what keeps this module free of any
// knowledge of TUM or TU Delft.

import { computeCategoryTargets } from "../validation.js";

// Every key matchesFilters() reads, at its "nothing selected" value.
//
// Applying a gap CLEARS the other facets on purpose: the student asked to see
// the courses that close this specific requirement, and a leftover quarter or
// EC pill silently hiding two thirds of them is the failure this feature is
// meant to remove. `filterProfile` is deliberately absent — it is the
// student's own "hide what I cannot take" preference, it is not a facet, and
// FilterBar has no setter for an explicit value (only a toggle). Callers keep
// whatever the student had.
const NEUTRAL_FILTERS = {
  fQ: 0,
  fEC: 0,
  fCat: "",
  fCol: "",
  fAssess: "",
  filterPPD: false,
  filterME: false,
  filterAerospace: false,
};

// A bucket is only offered when the student can actually browse into it.
// `available` is the tenant's own option list as BrowseElectives already
// derives it (categoryOptions / _columns) — undefined means "no list given,
// do not gate". This is what keeps TUM's thesis bucket (30 EC, auto-added at
// plan creation, never browsable) and the mastermodule bucket (picked on the
// dedicated Columns page whenever that flow is enabled) from showing up as
// rows that filter down to nothing.
function isBrowsable(value, available) {
  return available == null ? true : available.indexOf(value) >= 0;
}

/**
 * @param {object|null} constraints  a `computePlanConstraints()` result
 * @param {object} [options]
 * @param {string[]} [options.categoryOptions]  browsable category values
 * @param {{key: string}[]} [options.columns]   browsable module columns
 * @param {string} [options.ppdLabel="PPD"]     localised label for the PPD band
 * @param {string} [options.totalLabel="Your plan"]  localised label for the
 *                    whole-plan EC minimum. Both labels are passed in rather
 *                    than translated here so this module stays free of i18n,
 *                    the same reason it takes the option lists.
 * @param {number} [options.limit]  max rows to return. Unset = every gap: this
 *                    list is what the student still OWES, and silently
 *                    truncating a requirement is the exact failure mode the
 *                    feature exists to prevent. Sorted largest-first, so a
 *                    caller that must cap keeps the ones that matter.
 * @returns {{id: string, kind: string, label: string, ec: number, filterState: object}[]}
 *          `ec` is the EC still missing (already rounded to 1 dp upstream);
 *          `filterState` is a complete matchesFilters()-shaped filters object.
 *          Empty array when the plan is complete, empty, or unknown.
 */
export function buildGapOptions(constraints, options = {}) {
  if (!constraints) return [];
  const { categoryOptions, columns, ppdLabel = "PPD", totalLabel = "Your plan", limit } = options;
  const columnKeys = Array.isArray(columns) ? columns.map((c) => c?.key) : undefined;
  const gaps = [];

  // ── Category minimums (TUM's six SPO-2024 buckets; empty for tenants that
  // configure none). computeCategoryTargets is the validation layer's own
  // normalisation of categoryHeadroom — used rather than re-reading
  // `ecRemainingToMin` here so there is one derivation, not two.
  for (const c of computeCategoryTargets(constraints)) {
    if (!(c.ecRemainingToMin > 0)) continue;
    if (!isBrowsable(c.category, categoryOptions)) continue;
    gaps.push({
      id: `category:${c.category}`,
      kind: "category",
      label: c.label || c.category,
      ec: c.ecRemainingToMin,
      filterState: { ...NEUTRAL_FILTERS, fCat: c.category },
    });
  }

  // ── SPO Appendix-1 module columns. Same headroom shape, one level finer
  // than the mastermodule category above; the two never both fire, because
  // the tenant that has columns hides `mastermodule` from categoryOptions.
  for (const col of constraints.columnHeadroom || []) {
    if (!(col.ecRemainingToMin > 0)) continue;
    if (!isBrowsable(col.key, columnKeys)) continue;
    gaps.push({
      id: `column:${col.key}`,
      kind: "column",
      label: col.label || col.key,
      ec: col.ecRemainingToMin,
      filterState: { ...NEUTRAL_FILTERS, fCol: col.key },
    });
  }

  // ── The PPD credit band (TU Delft's ppdMin/ppdMax). `ppdTarget` is null for
  // any tenant that configures neither, so this is rules-driven, not a tenant
  // branch. Maps onto the PPD toggle rather than `fCat: "ppd"` — both produce
  // the identical result set through matchesFilters, but the toggle is a
  // control the student can see is on, and fCat's pill row is not rendered on
  // the tenant that has a PPD band.
  const ppdMin = constraints.ppdTarget?.min;
  const ppdEC = constraints.ppdEC;
  if (ppdMin != null && Number.isFinite(ppdEC) && ppdEC < ppdMin) {
    gaps.push({
      id: "ppd",
      kind: "ppd",
      label: ppdLabel,
      ec: Math.round((ppdMin - ppdEC) * 10) / 10,
      filterState: { ...NEUTRAL_FILTERS, filterPPD: true },
    });
  }

  // Biggest hole first — the most useful thing to close, and the row a capped
  // caller must not lose. Ties keep declaration order (categories, then
  // columns, then PPD) so the list does not reshuffle between renders.
  gaps.sort((a, b) => b.ec - a.ec);

  // ── The whole-plan EC minimum, always LAST because it is the one row that
  // narrows nothing (its filter state is the neutral one) — it clears the
  // facets and shows everything still addable. Without it the control would
  // be invisible to a tenant that configures no per-bucket minimums at all
  // (TU Delft: ppdMin only) the moment its PPD band is satisfied, even with
  // the student 10 EC short of the degree.
  if (constraints.ecRemainingToMin > 0) {
    gaps.push({
      id: "total",
      kind: "total",
      label: totalLabel,
      ec: constraints.ecRemainingToMin,
      filterState: { ...NEUTRAL_FILTERS },
    });
  }

  return limit == null ? gaps : gaps.slice(0, limit);
}

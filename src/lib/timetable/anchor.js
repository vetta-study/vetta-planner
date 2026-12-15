// Which plan column (period) a published term lands in. The student fixes
// one point, the anchor "column p is term (year y, slot s)", and every
// other term follows: period = p + (y' - y) * slotsPerYear + (s' - s).
// slotsPerYear (TUM 2, TU Delft 4) and the intake offset are always
// arguments, never module state: api/ modules run per-request in warm
// serverless instances.

import { catalogueSlotOf } from "../planStructure.js";

export function periodForTerm(term, anchor, slotsPerYear) {
  return anchor.period + (term.academicYear - anchor.academicYear) * slotsPerYear + (term.catalogueSlot - anchor.slot);
}

// Columns a term may be anchored to: the ones whose calendar slot IS that
// term's slot. A TUM student cannot put WiSe onto a summer column.
export function anchorColumns(term, { slotsPerYear, offset, periodCount }) {
  const out = [];
  for (let p = 1; p <= periodCount; p++) {
    if (catalogueSlotOf(p, slotsPerYear, offset) === term.catalogueSlot) out.push(p);
  }
  return out;
}

// The term the anchor prompt asks about: the earliest published term whose
// lectures are not over yet; if every term is over, the latest published one.
export function defaultTerm(terms, today) {
  if (!terms.length) return null;
  const published = terms.filter((t) => t.status === "published");
  if (!published.length) return null;
  const byStart = published.sort((a, b) => a.academicYear - b.academicYear || a.catalogueSlot - b.catalogueSlot);
  return byStart.find((t) => t.lectureEnd >= today) || byStart[byStart.length - 1];
}

export function termsInPlan(terms, anchor, slotsPerYear, periodCount) {
  return terms
    .map((term) => ({ term, period: periodForTerm(term, anchor, slotsPerYear) }))
    .filter((x) => x.period >= 1 && x.period <= periodCount)
    .sort((a, b) => a.period - b.period);
}

// A stored anchor is only meaningful under the intake it was picked with: a
// changed intake offset puts a different slot in that column, and every term
// would land one season off. Such an anchor reads as unset, so the student is
// asked again.
export function validAnchor(anchor, { slotsPerYear, offset }) {
  if (!anchor) return null;
  return catalogueSlotOf(anchor.period, slotsPerYear, offset) === anchor.slot ? anchor : null;
}

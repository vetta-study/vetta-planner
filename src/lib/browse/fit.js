// "Will it count?" for Browse cards (browse-relevance spec §6.2, P1.1).
//
// For each candidate course: would adding it, where the real Add would put it,
// close an open requirement (green), raise a warning (amber/grey), or neither?
//
// THREE RULES:
//   1. NO EC MATH HERE. Every number comes from validation.js whatIfAdd, which
//      runs the same runValidation the sidebar runs (spec invariant 2).
//   2. SAME PLACEMENT AS THE REAL ADD. The entry comes from `ctx.makeEntry`,
//      which is usePlanEdits.js previewAddEntry: the very function addToPlan
//      builds its own entry with (preferQ3 from the year tab, year layout,
//      the semester filter as targetQ). A card that says "Sem 2 would be 36
//      EC" is talking about the semester the course will actually land in.
//   3. SAME RULES AND "BEFORE" AS THE SIDEBAR. `ctx.before` is App.jsx's
//      liveValidation and `ctx.rulesConfig` its getRulesConfig(), so a delta
//      is the sidebar's own numbers moving.
//   4. IT ANNOTATES, NEVER HIDES OR BLOCKS (spec invariant 1). Nothing here
//      disables Add; the Best-fit order lives in sort.js and keeps members.
//
// Pure: no React, no DOM, no tenant state — everything arrives in `ctx`.

import { withSpanOverrides } from "../planStructure.js";
import { runValidation, whatIfAdd } from "../validation.js";

const NEUTRAL = Object.freeze({ status: "neutral", lines: Object.freeze([]), ecClosed: 0, closes: 0, gap: 0 });

// One whatIfAdd delta -> the card's fit. Lines in display order, most
// important first: a rule the add breaks, then load, then full, then the
// prerequisite note, then (if any) what it counts toward.
function fitFromDelta(delta, entry) {
  const warnings = [];
  for (const finding of delta.newFindings) {
    if (finding.type === "total_ec_high") {
      warnings.push({ kind: "total_high", ec: finding.data.total, max: finding.data.max });
    }
  }
  for (const finding of delta.newFindings) {
    if (finding.type !== "workload_overload") continue;
    // Every period the course occupies, not only its first: a span-2 course
    // can overload the second one.
    const last = entry.assignedQ + (entry.spanOverride || entry.course.span || 1) - 1;
    const item = (finding.items || []).find((it) => it.quarter >= entry.assignedQ && it.quarter <= last);
    if (item) warnings.push({ kind: "load", period: item.quarter, ec: item.ec });
  }
  for (const req of delta.full) warnings.push({ kind: "full", label: req.label });
  for (const finding of delta.newFindings) {
    if (finding.type !== "prerequisite") continue;
    const item = (finding.items || []).find((it) => it.code === entry.course.code);
    const codes = (item?.unmet || []).map((u) => u.req);
    if (codes.length) warnings.push({ kind: "prereq", codes });
  }

  const counts = delta.reduces.map((r) => ({ kind: "counts", label: r.label, ec: r.ecLeftAfter }));
  if (!warnings.length && !counts.length) return NEUTRAL;
  return {
    status: warnings.length ? "warn" : "counts",
    lines: [...warnings, ...counts],
    ecClosed: delta.reduces.reduce((max, r) => Math.max(max, r.ecClosed), 0),
    // How many open requirements it moves (a module column AND its category
    // beats the category alone), then how large the largest was before the
    // add: the Best-fit tie-breaks.
    closes: delta.reduces.length,
    // How large the open requirement was before the add: the Best-fit
    // tie-break, so of two courses closing 5 EC the one toward the bigger gap
    // leads (spec §6.3).
    gap: delta.reduces.reduce((max, r) => Math.max(max, r.gapBefore), 0),
  };
}

/**
 * Fits for a list of candidate courses against one plan.
 *
 * @param {Array} courses candidate courses (not in the plan)
 * @param {object} ctx { plan, before, rulesConfig, completedCredits,
 *   completedCodes, periodCount, offset, makeEntry(course, targetQ),
 *   targetQ, splitCodes }. `plan` and `before` are the sidebar's
 *   (split-wrapped displayPlan and liveValidation); `before` is recomputed
 *   when absent.
 * @returns {Map<string, {status: "counts"|"warn"|"neutral", lines: object[], ecClosed: number, closes: number, gap: number}>}
 */
export function computeFits(courses, ctx) {
  const { plan, rulesConfig, completedCredits = [], completedCodes = new Set(), periodCount = 4, offset = 0 } = ctx;
  const before = ctx.before || runValidation(plan, rulesConfig, completedCredits, completedCodes, periodCount, offset);
  const out = new Map();
  for (const course of courses || []) {
    if (!course?.code || out.has(course.code)) continue;
    // Split-wrapped like displayPlan, so a thesis re-added under the split
    // flag carries the same spanOverride the real add would render with.
    const entry = withSpanOverrides([ctx.makeEntry(course, ctx.targetQ)], ctx.splitCodes)[0];
    const delta = whatIfAdd(plan, entry, rulesConfig, completedCredits, completedCodes, periodCount, offset, before);
    out.set(course.code, fitFromDelta(delta, entry));
  }
  return out;
}

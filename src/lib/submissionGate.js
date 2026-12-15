// Maps a runValidation() result to ok / acknowledge / blocked for plan
// submission. Split out of validation.js (behaviour-preserving move).

import { ORDERING_ISSUE_RE } from "./ecTotals.js";

export const SUBMISSION_BLOCKING_TYPES = Object.freeze([
  "total_ec_low",
  "total_ec_high",
  "ppd_low",
  "ppd_high",
  "category_low",
  "category_high",
  "column_low",
  // column_high is deliberately absent: EC above a column's max only do
  // not count (FPSO Anlage 1), they do not make the plan invalid. The
  // shortfall they leave is caught by column_total_low / total_ec_low,
  // which runValidation computes on counted EC (founder, 2026-10-09).
  "column_total_low",
  "column_deadline_missed",
]);

// What refuses the student's PDF export. Too many credits is not on it: a plan
// over the hard cap (TUM: 124 counted EC) is a remark the student confirms,
// then exports (founder, 2026-10-11 — six pilot students were stuck at export
// on that finding alone). The default list above stays as it is, because the
// AI coach and the pacing check read it as "what still has to be fixed".
export const EXPORT_BLOCKING_TYPES = Object.freeze(
  SUBMISSION_BLOCKING_TYPES.filter((type) => type !== "total_ec_high")
);

// The list the export gate uses on a given tenant. Shared by the export button
// (src/App.jsx), the exit analytics and the admin "Plans blocked" figure, so
// all three count the same plans. On an exportAdvisoryOnly tenant (TU Delft)
// export never refuses anyway — the gate only decides whether the PDF carries
// the DRAFT banner — so there an over-cap plan keeps reading as not yet
// meeting the programme requirements, as it did before.
export function exportBlockingTypes(advisoryOnly) {
  return advisoryOnly ? SUBMISSION_BLOCKING_TYPES : EXPORT_BLOCKING_TYPES;
}

/**
 * Classify a validation result into a submission gate.
 *
 * Layer 1 of the advisor-load-reduction structure: only objectively-impossible
 * plan states block submission. Everything debatable is "acknowledge" — the
 * student may still share after explicitly confirming they understand, so we
 * never wrongly block a legitimate plan (e.g. a prior-year mandatory course
 * that lives outside the elective plan).
 *
 * @param {object} result   the object returned by runValidation()
 * @param {object} gateConfig
 *   { blockingTypes?: string[], blockPrereqOrdering?: boolean }
 * @returns {{ status: "ok"|"acknowledge"|"blocked", blocking: object[], acknowledge: object[] }}
 */
export function getSubmissionGate(result, gateConfig = {}) {
  const { blockingTypes = SUBMISSION_BLOCKING_TYPES, blockPrereqOrdering = true } = gateConfig;

  const findings = result?.findings || [];
  const blocking = [];
  const acknowledge = [];

  for (const f of findings) {
    if (f.type === "ec_summary") continue;

    if (f.type === "prerequisite") {
      // Split three ways. A mis-sequencing the student can actually act on —
      // by moving a course, or by swapping out an elective — blocks. One that
      // is stranded, because the catalogue never offers the prerequisite
      // before its dependent AND both courses are compulsory, is downgraded to
      // advisory: blocking there leaves the student with no action available,
      // which is a bug in us, not an error in their plan (see
      // orderingViolations' `remediable`). "missing from plan" stays advisory.
      //
      // BOTH ordering buckets sit behind blockPrereqOrdering. Tenants that
      // turn it off (TUM, prereqsEnforced:false) want ordering silent; leaking
      // only the unactionable half through would make the problem the student
      // can do nothing about the LOUDER of the two.
      const allOrdering = blockPrereqOrdering ? result.orderingViolations || [] : [];
      const ordering = allOrdering.filter((it) => it.remediable !== false);
      const strandedOrdering = allOrdering.filter((it) => it.remediable === false);
      const missingOnly = f.items
        .map((it) => ({
          code: it.code,
          name: it.name,
          issues: (it.issues || []).filter((s) => !ORDERING_ISSUE_RE.test(s)),
        }))
        .filter((it) => it.issues.length > 0);

      if (ordering.length > 0) {
        blocking.push({ type: "prerequisite_ordering", severity: "error", items: ordering });
      }
      if (strandedOrdering.length > 0) {
        acknowledge.push({
          type: "prerequisite_ordering_unschedulable",
          severity: "warning",
          items: strandedOrdering,
        });
      }
      if (missingOnly.length > 0) {
        acknowledge.push({ type: "prerequisite_missing", severity: "warning", items: missingOnly });
      }
      continue;
    }

    if (blockingTypes.includes(f.type)) {
      blocking.push(f);
    } else {
      acknowledge.push(f);
    }
  }

  const status = blocking.length > 0 ? "blocked" : acknowledge.length > 0 ? "acknowledge" : "ok";
  return { status, blocking, acknowledge };
}

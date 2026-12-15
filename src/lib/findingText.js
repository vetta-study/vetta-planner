// Student-facing wording for validation findings, shared by the planner
// sidebar (PlanChecklist.jsx) and the findings list in the Submit / export
// gate modals (ValidationReport.jsx), so the two never describe the same
// broken rule in different words.
//
// Pure text only: every number comes from the finding's own data, nothing here
// recomputes a rule or a threshold. The English summary runValidation()
// returns (validation.js `summary`) stays for logs and tests; what a student
// reads is built here from t() strings, because TUM ships German and that
// summary has no translation.

import { t } from "./i18n.js";
import { ecRangeLabel } from "./planHelpers.js";

const oneDecimal = (n) => (typeof n === "number" ? n.toFixed(1) : "?");

/** "Column 7 · Engineering Flexibilization" */
export function columnName(c) {
  return t("Column {n} · {label}", { n: c.n, label: c.label });
}

/** "Column 7 · Engineering Flexibilization: 20.0 / ≤15 EC" */
export function columnRangeText(c) {
  return t("Column {n} · {label}: {ec} / {range} EC", {
    n: c.n,
    label: c.label,
    ec: oneDecimal(c.ec),
    range: ecRangeLabel(c.min, c.max),
  });
}

/**
 * "Column 7 · Engineering Flexibilization: 20.0 EC planned, only 15 EC count
 * towards the degree" — the column_high warning. Advisory, not blocking: the
 * FPSO caps what a column counts, it does not forbid taking more.
 */
export function columnOverMaxText(c) {
  return t("{column}: {ec} EC planned, only {max} EC count towards the degree", {
    column: columnName(c),
    ec: oneDecimal(c.ec),
    max: capLabel(c.max),
  });
}

// A configured EC cap as the FPSO writes it: "15", not "15.0" — but a
// fractional cap keeps one decimal like every planned figure.
const capLabel = (n) => (typeof n !== "number" ? "?" : Number.isInteger(n) ? String(n) : n.toFixed(1));

/** "No column 1-6 exam by Sem2" — FPSO §38(2) deadline finding. */
export function columnDeadlineText(d) {
  return t("No column 1-6 exam by {label}{q}", { label: d?.quarterLabel || t("Sem"), q: d?.deadlineQuarter });
}

/** True when a column/category bucket sits outside its min/max. */
export function bucketOutOfRange(c) {
  return (c.min != null && c.ec < c.min) || (c.max != null && c.ec > c.max);
}

const sameShortfall = (a, b) => Math.abs(a.ec - b.ec) < 0.05 && Number(a.min) === Number(b.min);

/**
 * Drops a category_low row that describes the exact gap a column_total_low
 * row already names. On TUM the "Master's modules" category and the SPO
 * column total are both 60 EC over the same courses, so one missing module
 * produced two red rows for one problem. The column-total row says how much
 * to add, so it is the one kept. Display only: the gate still counts both.
 */
export function collapseDuplicateShortfalls(findings) {
  const totals = findings.filter((f) => f.type === "column_total_low" && f.data);
  if (totals.length === 0) return findings;
  return findings.filter(
    (f) => !(f.type === "category_low" && f.data && totals.some((tot) => sameShortfall(f.data, tot.data)))
  );
}

// Advisory finding type -> short phrase for the "advisory remarks" summary.
// Same set validation.js lists in its English summary.
const ADVISORY_PHRASES = {
  prerequisite: () => t("prerequisite sequence violations"),
  missing_compulsory: () => t("compulsory course omissions"),
  superseded_course: () => t("superseded courses counted twice"),
  workload_overload: () => t("workload above the recommended maximum"),
  workload_underload: () => t("workload below the recommended minimum"),
  placement_out_of_range: () => t("out-of-range course placement"),
  not_open_to_track: () => t("courses from another programme"),
  column_high: () => t("EC above a column maximum that do not count"),
  // Only reaches this list when the gate acknowledged it (export at TUM);
  // anywhere it blocks, the summary takes the blocked branch instead.
  total_ec_high: () => t("credits above the permitted maximum"),
};

// Every other finding type runValidation() can emit, as a short phrase. The
// types above already have one (ADVISORY_PHRASES); these are the rest, so the
// AI apply-guard toast never has to show a student a raw id.
const BLOCKER_PHRASES = {
  ...ADVISORY_PHRASES,
  // The advisory wording ("EC above a column maximum that do not count") does
  // not read after "It would create:", so a blocked add gets its own.
  column_high: () => t("credits above a column maximum that would not count"),
  total_ec_low: () => t("total credits below the required minimum"),
  total_ec_over_soft: () => t("credits above the recommended maximum"),
  ppd_low: () => t("PPD credits below the required minimum"),
  ppd_high: () => t("PPD credits above the permitted maximum"),
  category_low: () => t("a credit category below its minimum"),
  category_high: () => t("a credit category above its maximum"),
  column_low: () => t("a master's-module column below its minimum"),
  column_total_low: () => t("master's-module credits below the required total"),
  column_deadline_missed: () => t("no column 1-6 exam before the deadline"),
};

/**
 * What an AI change would break, in the student's language, for the apply-guard
 * toast ("It would create: {reason}"). Takes the guard's finding objects (or
 * bare type strings), names each distinct problem once, and never returns a
 * raw id. A type with no phrase (ec_summary, or one added to validation.js
 * later) is named as a generic problem, once, beside the known reasons so a
 * known one never hides it; an empty list is the generic problem too.
 *
 * A category and the column total that describe the same gap are one problem,
 * collapsed the way the findings list collapses them (collapseDuplicateShortfalls
 * reads the findings' own data, so it applies to objects, not bare strings).
 *
 * @param {Array<{type?: string}|string>} findings
 * @returns {string}
 */
export function findingReasonText(findings) {
  const list = collapseDuplicateShortfalls(
    (findings || []).filter(Boolean).map((f) => (typeof f === "string" ? { type: f } : f))
  );
  const phrases = [];
  let unknown = list.length === 0;
  for (const f of list) {
    if (!Object.hasOwn(BLOCKER_PHRASES, f.type)) {
      unknown = true;
      continue;
    }
    const phrase = BLOCKER_PHRASES[f.type]();
    if (!phrases.includes(phrase)) phrases.push(phrase);
  }
  if (unknown) phrases.push(t("a problem with your plan's requirements"));
  return phrases.join(", ");
}

/**
 * The one-line status under the red/amber bar of the findings list, in the
 * student's language. When blocked it counts what must be fixed instead of
 * listing it: the specific reasons are rendered as rows right below it.
 *
 * @param {object} validation  runValidation() result, optionally with `.gate`
 * @param {boolean} blocked
 * @returns {string}
 */
export function localizedSummary(validation, blocked) {
  const findings = validation?.findings || [];
  if (blocked) {
    // Count the rows the student will actually see below, not the raw findings.
    const count =
      collapseDuplicateShortfalls(validation?.gate?.blocking || []).length ||
      collapseDuplicateShortfalls(findings.filter((f) => f.blocking && f.severity === "error")).length ||
      1;
    return count === 1
      ? t("1 mandatory requirement is not met. Fix it below.")
      : t("{count} mandatory requirements are not met. Fix them below.", { count });
  }
  const phrases = [];
  for (const f of findings) {
    const phrase = ADVISORY_PHRASES[f.type];
    if (phrase && !phrases.includes(phrase())) phrases.push(phrase());
  }
  if (phrases.length > 0) {
    return t("Mandatory requirements satisfied. Advisory remarks: {list}.", { list: phrases.join("; ") });
  }
  if (findings.some((f) => f.severity === "warning")) {
    return t("Mandatory requirements satisfied. Please read the remarks below.");
  }
  return t("The study plan satisfies all programme requirements and is ready for submission.");
}

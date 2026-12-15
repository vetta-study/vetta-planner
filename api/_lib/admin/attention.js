// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.
//
// "Needs attention" rows for the admin Overview (docs/design/admin-overview-contract.md).
// Pure: no db, no clock — overview.js does the counting and hands the numbers in.
// Counts here are exact (admins already see every student by name), so no k floor.

const MAX_ROWS = 5;

const plural = (n, one, many) => (n === 1 ? one : many);

function ageLabel(days) {
  if (days == null) return "";
  if (days < 1) return ", oldest under 1 day";
  return `, oldest ${days} ${plural(days, "day", "days")}`;
}

/**
 * @param {{
 *   pendingReviews?: {count: number, oldestDays: number|null}|null,
 *   belowMinimum?: number|null,
 *   overMaximum?: number|null,
 *   inactive?: number|null,
 *   noPlan?: number|null,
 * }} stats  a null/undefined count means "could not compute" and is skipped like a 0
 * @param {{slug: string, hideSubmit?: boolean}} opts
 */
export function buildAttention(stats = {}, { slug, hideSubmit = false } = {}) {
  const students = `/admin/${slug}/students`;
  // Each count row opens the Cohort table pre-filtered to the same group
  // (?filter= ids are ADMIN_COHORT_FILTERS in src/lib/adminMetrics.js).
  const filtered = (id) => `${students}?filter=${id}`;
  const rows = [];
  const push = (id, count, label, href, tone) => {
    if (!(Number(count) > 0)) return;
    rows.push({ id, count, label, href, tone });
  };

  if (!hideSubmit && stats.pendingReviews) {
    const { count, oldestDays } = stats.pendingReviews;
    push(
      "pending-reviews",
      count,
      `${plural(count, "plan", "plans")} waiting for review${ageLabel(oldestDays)}`,
      `${students}/review`,
      "neutral"
    );
  }
  const b = stats.belowMinimum;
  push(
    "below-minimum",
    b,
    `${plural(b, "plan is", "plans are")} below the credit minimum`,
    filtered("below-minimum"),
    "warn"
  );
  const o = stats.overMaximum;
  push(
    "over-maximum",
    o,
    `${plural(o, "plan is", "plans are")} over the credit maximum`,
    filtered("over-maximum"),
    "warn"
  );
  const i = stats.inactive;
  push("inactive", i, `${plural(i, "student", "students")} inactive for 14+ days`, filtered("inactive"), "neutral");
  const n = stats.noPlan;
  push("no-plan", n, `${plural(n, "student has", "students have")} no plan yet`, filtered("no-plan"), "neutral");

  return rows.slice(0, MAX_ROWS);
}

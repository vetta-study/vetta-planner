import { describe, expect, it } from "vitest";
import { buildAttention } from "./attention.js";

const opts = { slug: "tudelft" };
const all = {
  pendingReviews: { count: 3, oldestDays: 6 },
  belowMinimum: 48,
  overMaximum: 2,
  inactive: 9,
  noPlan: 5,
};

describe("buildAttention", () => {
  it("returns every rule in priority order with contract labels, hrefs and tones", () => {
    expect(buildAttention(all, opts)).toEqual([
      {
        id: "pending-reviews",
        count: 3,
        label: "plans waiting for review, oldest 6 days",
        href: "/admin/tudelft/students/review",
        tone: "neutral",
      },
      {
        id: "below-minimum",
        count: 48,
        label: "plans are below the credit minimum",
        href: "/admin/tudelft/students?filter=below-minimum",
        tone: "warn",
      },
      {
        id: "over-maximum",
        count: 2,
        label: "plans are over the credit maximum",
        href: "/admin/tudelft/students?filter=over-maximum",
        tone: "warn",
      },
      {
        id: "inactive",
        count: 9,
        label: "students inactive for 14+ days",
        href: "/admin/tudelft/students?filter=inactive",
        tone: "neutral",
      },
      {
        id: "no-plan",
        count: 5,
        label: "students have no plan yet",
        href: "/admin/tudelft/students?filter=no-plan",
        tone: "neutral",
      },
    ]);
  });

  it("never returns more than 5 rows", () => {
    expect(buildAttention(all, opts).length).toBeLessThanOrEqual(5);
  });

  it("omits zero, null and missing counts", () => {
    const rows = buildAttention(
      { pendingReviews: { count: 0, oldestDays: null }, belowMinimum: 0, inactive: null },
      opts
    );
    expect(rows).toEqual([]);
    expect(buildAttention({}, opts)).toEqual([]);
  });

  it("keeps priority order when only some rules fire", () => {
    const rows = buildAttention({ noPlan: 1, overMaximum: 4, pendingReviews: { count: 1, oldestDays: 0 } }, opts);
    expect(rows.map((r) => r.id)).toEqual(["pending-reviews", "over-maximum", "no-plan"]);
  });

  it("skips pending reviews when hideSubmit is on", () => {
    const rows = buildAttention(all, { slug: "tum", hideSubmit: true });
    expect(rows.map((r) => r.id)).toEqual(["below-minimum", "over-maximum", "inactive", "no-plan"]);
    expect(rows[0].href).toBe("/admin/tum/students?filter=below-minimum");
  });

  it("pluralises every label for a count of 1", () => {
    const rows = buildAttention(
      { pendingReviews: { count: 1, oldestDays: 1 }, belowMinimum: 1, overMaximum: 1, inactive: 1, noPlan: 1 },
      opts
    );
    expect(rows.map((r) => r.label)).toEqual([
      "plan waiting for review, oldest 1 day",
      "plan is below the credit minimum",
      "plan is over the credit maximum",
      "student inactive for 14+ days",
      "student has no plan yet",
    ]);
  });

  it("describes a review submitted today without a zero-day age", () => {
    const [row] = buildAttention({ pendingReviews: { count: 2, oldestDays: 0 } }, opts);
    expect(row.label).toBe("plans waiting for review, oldest under 1 day");
  });
});

import { describe, expect, it } from "vitest";
import { buildAttention } from "../../../api/_lib/admin/attention.js";
import { ADMIN_COHORT_FILTERS } from "../../lib/adminMetrics.js";
import { COHORT_CHIPS, cohortFilterFor, filterRoster, lastActiveLabel, studentStatus } from "./filters.js";

const student = (name, over = {}) => ({
  userId: name,
  name,
  hasPlan: true,
  complete: false,
  belowMinimum: false,
  overMaximum: false,
  blocked: false,
  inactive: false,
  ...over,
});
const ROSTER = [
  student("Zed", { complete: true }),
  student("amy", { belowMinimum: true, blocked: true }),
  student("Bob", { overMaximum: true, blocked: true, inactive: true }),
  student("Cat", { blocked: true }),
  student("Dan", { hasPlan: false, complete: null, belowMinimum: null, overMaximum: null, blocked: null }),
];
const names = (id, opts) => filterRoster(ROSTER, cohortFilterFor(id), opts).map((s) => s.name);

describe("cohort filters", () => {
  it("offers the five chips in order, each with a count field", () => {
    expect(COHORT_CHIPS.map((f) => f.label)).toEqual(["All", "Blocked", "Not started", "Inactive", "Complete"]);
    for (const f of ADMIN_COHORT_FILTERS) expect(f.countKey).toBeTruthy();
  });

  it("falls back to All for a missing or unknown filter", () => {
    expect(cohortFilterFor(null).id).toBe("all");
    expect(cohortFilterFor("nonsense").id).toBe("all");
  });

  it("sorts blocked students first, then by name ignoring case", () => {
    expect(names("all")).toEqual(["amy", "Bob", "Cat", "Dan", "Zed"]);
  });

  it("matches the server's verdicts for every filter", () => {
    expect(names("blocked")).toEqual(["amy", "Bob", "Cat"]);
    expect(names("below-minimum")).toEqual(["amy"]);
    expect(names("over-maximum")).toEqual(["Bob"]);
    expect(names("complete")).toEqual(["Zed"]);
    expect(names("no-plan")).toEqual(["Dan"]);
    expect(names("inactive")).toEqual(["Bob"]);
  });

  it("lists everyone for a status filter while plan checks are unavailable", () => {
    expect(names("blocked", { verdictsAvailable: false })).toHaveLength(5);
    expect(names("inactive", { verdictsAvailable: false })).toEqual(["Bob"]);
  });

  it("words each status plainly", () => {
    expect(ROSTER.map((s) => studentStatus(s).label)).toEqual([
      "Complete",
      "Below minimum",
      "Over maximum",
      "Blocked (other rule)",
      "No plan",
    ]);
    expect(studentStatus(student("x", { blocked: null })).label).toBe("Not checked");
  });

  it("says when a student was last active", () => {
    const now = new Date("2026-09-29T12:00:00Z");
    expect(lastActiveLabel(null, now)).toBe("never");
    expect(lastActiveLabel("2026-09-29T08:00:00Z", now)).toBe("today");
    expect(lastActiveLabel("2026-09-28T08:00:00Z", now)).toBe("yesterday");
    expect(lastActiveLabel("2026-09-26T08:00:00Z", now)).toBe("3 days ago");
    expect(lastActiveLabel("2026-08-25T08:00:00Z", now)).toBe("5 weeks ago");
    expect(lastActiveLabel("2026-05-29T08:00:00Z", now)).toBe("4 months ago");
  });

  it("has a filter for every Needs attention link into the Cohort table", () => {
    const rows = buildAttention(
      { pendingReviews: { count: 1, oldestDays: 1 }, belowMinimum: 1, overMaximum: 1, inactive: 1, noPlan: 1 },
      { slug: "tudelft" }
    );
    const linked = rows.filter((x) => x.href.includes("?filter="));
    expect(linked).toHaveLength(4);
    const filterIds = new Set(ADMIN_COHORT_FILTERS.map((f) => f.id));
    for (const r of linked) {
      expect(filterIds.has(new URL(r.href, "https://x").searchParams.get("filter"))).toBe(true);
    }
  });
});

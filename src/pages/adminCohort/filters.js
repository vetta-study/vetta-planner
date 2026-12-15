// Students → Cohort: filters (?filter=<id>), status wording and sort order for
// the roster GET /api/admin/students returns. Definitions and wording live in
// ADMIN_COHORT_FILTERS (src/lib/adminMetrics.js); the per-student verdicts are
// the server's (the same classifyPlans the Overview counts), never recomputed here.

import { ADMIN_COHORT_FILTERS } from "../../lib/adminMetrics.js";

const BY_ID = new Map(ADMIN_COHORT_FILTERS.map((f) => [f.id, f]));

// The chips: every filter that is not a link-only narrowing of another.
export const COHORT_CHIPS = ADMIN_COHORT_FILTERS.filter((f) => !f.parent);

// Unknown or missing ?filter= → "all", so a mistyped link still shows the table.
export function cohortFilterFor(param) {
  return BY_ID.get(param) || BY_ID.get("all");
}

const MATCH = {
  all: () => true,
  blocked: (s) => s.blocked === true,
  "below-minimum": (s) => s.belowMinimum === true,
  "over-maximum": (s) => s.overMaximum === true,
  complete: (s) => s.complete === true,
  "no-plan": (s) => !s.hasPlan,
  inactive: (s) => s.inactive === true,
};

// Blocked students first (they are the ones to act on), then by name.
function byBlockedThenName(a, b) {
  if (Boolean(a.blocked) !== Boolean(b.blocked)) return a.blocked ? -1 : 1;
  return String(a.name ?? "").localeCompare(String(b.name ?? ""), undefined, { sensitivity: "base" });
}

// Without plan verdicts a status filter cannot be answered; the page then
// lists everyone under a note rather than an empty or wrong list.
export function filterRoster(students, filter, { verdictsAvailable = true } = {}) {
  const f = filter.needsVerdicts && !verdictsAvailable ? BY_ID.get("all") : filter;
  return students.filter(MATCH[f.id] || MATCH.all).sort(byBlockedThenName);
}

// Plain-word status for one student. `tone` is only a secondary colour cue.
export function studentStatus(s) {
  if (!s.hasPlan) return { label: "No plan", tone: "neutral" };
  if (s.blocked == null) return { label: "Not checked", tone: "neutral" };
  if (s.belowMinimum) return { label: "Below minimum", tone: "warn" };
  if (s.overMaximum) return { label: "Over maximum", tone: "warn" };
  if (s.blocked) return { label: "Blocked (other rule)", tone: "warn" };
  if (s.complete) return { label: "Complete", tone: "ok" };
  return { label: "In progress", tone: "neutral" };
}

const DAY_MS = 24 * 60 * 60 * 1000;

// "today", "3 days ago", "5 weeks ago", "never".
export function lastActiveLabel(iso, now = new Date()) {
  if (!iso) return "never";
  const days = Math.floor((now.getTime() - new Date(iso).getTime()) / DAY_MS);
  if (!(days >= 1)) return "today";
  if (days === 1) return "yesterday";
  if (days < 14) return `${days} days ago`;
  if (days < 60) return `${Math.floor(days / 7)} weeks ago`;
  return `${Math.floor(days / 30)} months ago`;
}

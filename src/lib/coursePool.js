// Candidate-pool membership: which catalogue courses may be offered to THIS
// student as an elective. Split out of validation.js (which owns plan *health*)
// so there is exactly one place that decides pool membership and exactly one
// place that derives the two per-tenant switches it depends on.
//
// Background — three designs failed before this module existed, each because a
// second gate on the next line silently undid the first (see
// docs/plans/2026-09-11-borrowed-electives.md, "Three ways this has already
// failed"). Hence: one options object, built once by poolOptionsFrom(), and
// three *named* predicates rather than one predicate with a boolean option —
// a caller must pick the right name, it cannot forget an argument and get the
// restrictive behaviour by default.
//
// The three predicates map to the three gate shapes that exist in the codebase:
//   isInElectivePool     — sites that gate on BOTH type and eligibility
//   isInRankingPool      — sites that gate on type ONLY (ranking/top-up pools)
//   isSelectableByStudent — sites that gate on eligibility ONLY
// Using the wrong one silently changes behaviour for tenants with the borrowed
// -electives feature switched off, which is the one thing that must not happen.
//
// All three additionally reject a discontinued course (src/lib/courseLifecycle.js).
// That is not a fourth axis to pick between — it is the one gate every pool
// shares, because a course the university has retired is a candidate for
// nobody. Browse has its own copy of the same gate in
// src/lib/browse/filterPredicate.js: it does not route through this module.
import { isDiscontinued } from "./courseLifecycle.js";
import { isCompulsory, isEligibleForStudent } from "./validation.js";

// Build the options every pool predicate takes. One derivation site for both
// switches.
//
// `enforceTracks` is false for TUM-like tenants (rulesConfig.quarterLabel ===
// "Sem"), which have no student-chosen track and reuse tracks[] for SPO column
// mapping. It used to be hand-derived at five separate call sites and was
// already missing at a sixth (api/_lib/pacingRisk.js).
//
// `borrowedElectives` is an ARGUMENT, not read off rulesConfig, because the two
// halves of the app learn it from different places: the server surfaces it into
// rulesConfig (api/_lib/rulesConfig.js), while the client reads it from
// src/lib/tenantFlags.js — /api/tenants ships the raw rules_config column, so a
// featureFlags value surfaced server-side never appears on the client's
// rulesConfig. Passing it explicitly is what makes that impossible to forget.
export function poolOptionsFrom(rulesConfig, trackCode, profileCode, borrowedElectives) {
  return {
    // `|| null` not `?? null`: every call site this replaced normalized an
    // empty string to null, and an empty track must never be treated as a real
    // track code by isCompulsory.
    trackCode: trackCode || null,
    profileCode: profileCode || null,
    enforceTracks: rulesConfig?.quarterLabel !== "Sem",
    borrowedElectives: borrowedElectives === true,
  };
}

// Eligibility axis only — for gates that check eligibility and nothing else.
//
// With borrowedElectives on, a core/profile course that is NOT compulsory for
// this student is exempt from BOTH the track and the profile axis: its own tags
// describe its role in its home track, not a restriction on outsiders. That
// exemption is the entire feature; applying isEligibleForStudent to a borrowed
// course is what made the first design a measured no-op.
//
// Deliberately does NOT check isCompulsory. At the eligibility-only gates that
// is a no-op today, because a course that is compulsory for this student
// already passes isEligibleForStudent. Do not reuse this as a pool predicate —
// use isInElectivePool.
export function isSelectableByStudent(course, opts) {
  if (!course) return false;
  // Retired by the university (migration 0039) — never offered as new, on any
  // axis and for any tenant switch. Checked BEFORE the borrowedElectives
  // early return, which would otherwise wave a retired core/profile course
  // straight through: that branch exists to relax the *track* axis, and a
  // course that no longer exists is not a track question.
  if (isDiscontinued(course)) return false;
  if (opts.borrowedElectives && (course.type === "core" || course.type === "profile")) return true;
  return isEligibleForStudent(course, opts);
}

// Full pool membership — for gates that today check BOTH `type === "elective"`
// and isEligibleForStudent.
export function isInElectivePool(course, opts) {
  if (!course) return false;
  // Already in the plan by force; never a candidate to *add*.
  if (isCompulsory(course, opts.trackCode, opts.profileCode)) return false;
  if (course.type !== "elective" && !opts.borrowedElectives) return false;
  return isSelectableByStudent(course, opts);
}

// Type axis only — for the ranking/top-up pools that have NO eligibility gate
// today. Substituting isInElectivePool at those sites would ADD a restriction
// that does not exist, shrinking the pool for every tenant with the feature
// switched off. A separate named export rather than a boolean option, because
// the unsafe value would otherwise be the default.
export function isInRankingPool(course, opts) {
  if (!course) return false;
  // The one gate this predicate shares with the other two. It is NOT the
  // eligibility axis it deliberately omits: a retired course is not a
  // candidate for anybody, so leaving it out here would let the agent's
  // top-up pool re-propose exactly what Browse just stopped offering.
  if (isDiscontinued(course)) return false;
  if (isCompulsory(course, opts.trackCode, opts.profileCode)) return false;
  if (course.type !== "elective" && !opts.borrowedElectives) return false;
  return true;
}

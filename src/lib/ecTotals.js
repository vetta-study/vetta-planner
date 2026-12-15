// EC building blocks shared by validation, plan constraints, the removal /
// deterministic-fix pickers and the plan solver: per-period and per-bucket EC
// sums, compulsory/eligibility checks, prerequisite conflicts, and the total-EC
// ceilings. Split out of validation.js (behaviour-preserving move).

import { allowedPeriods, gateCheckedPeriods } from "./planStructure.js";

// EC a course contributes to period `q` when placed at `assignedQ`: a span
// course lays ec/span on each of periods assignedQ..assignedQ+span-1. The one
// per-period EC formula — validation, plan constraints and planSolver.js all
// read it (validation used to have its own ecInQ; cleanup decision 3 in
// docs/qa/2026-09-24-cleanup-test-plan.md). It does not look at
// `course.quarters` — offering legality is allowedPeriods' job — so a course
// object without `quarters` counts in full, as gateTotalEcOf counts it.
export function ecInQuarter(course, assignedQ, q) {
  const span = course?.span || 1;
  const per = (course?.ec || 0) / span;
  return q >= assignedQ && q < assignedQ + span ? per : 0;
}

export function totEcQ(plan, q) {
  return plan.reduce((s, p) => s + ecInQuarter(p.course, p.assignedQ, q), 0);
}

// The EC floor a student CANNOT get a period below: credits that are both
// compulsory (core/profile — not droppable) and pinned to this one period by
// the catalogue (offered nowhere else, so not movable either). Everything else
// in the period is elective, re-placeable, or both.
//
// Pairs with the `remediable` flag on `workload_overload` the same way
// `orderingIsSchedulable` pairs with the prerequisite one: a warning the
// student has no move against is an explanation, not an instruction.
//
// Fails SAFE toward "movable" — a course with an unknown/multi-period offering
// is excluded, so the floor is under-counted and the warning stays actionable
// rather than being silently excused. Span courses are excluded too: a
// multi-period course can be shifted so its load lands elsewhere, and its
// per-period share is already what `ecInQuarter` contributes here.
export function immovableEcInQuarter(plan, q) {
  return plan.reduce((s, p) => {
    if (!isCompulsoryEntry(p)) return s;
    const quarters = p.course?.quarters || [];
    if (quarters.length !== 1 || (p.course?.span || 1) !== 1) return s;
    return s + ecInQuarter(p.course, p.assignedQ, q);
  }, 0);
}

/**
 * EC a course lays on each single period it occupies. A span course spreads its
 * credits evenly, exactly as ecInQuarter above divides by `span` — single source of
 * truth for that formula, which had drifted into three hand-rolled copies
 * (ecInQuarter, pickDeterministicFixCourses' period budget, and
 * api/_lib/suggestionVerifier.js's pickCoursePlacementQuarter).
 *
 * @param {{ec?: number, span?: number}} course
 * @returns {number}
 */
export function perPeriodEcOf(course) {
  return (course?.ec || 0) / (course?.span || 1);
}

// `completedCredits` (imported-progress reader, docs/archive/imported-progress-reader-scope.md
// §3/§8): catalogue-course objects for passed-but-not-in-plan courses. Their
// full EC counts toward the same category bucket as an in-plan course would —
// no quarter/placement to filter on, so every completed credit always counts.
export function categoryEcTotal(plan, category, completedCredits = [], periodCount = 4) {
  // Filter once, then sum each matching course's per-quarter EC inline.
  // Equivalent to the prior per-quarter re-filter (same terms, reordered sum)
  // but O(n) instead of O(4·n). Loops to periodCount (not a hardcoded 4) so a
  // span course whose placement spills past Q4 at n>4 is counted in full,
  // matching ecInQuarter's own per-period split rather than silently truncating it.
  let total = 0;
  for (const p of plan) {
    if (p.course.category !== category) continue;
    for (let q = 1; q <= periodCount; q++) total += ecInQuarter(p.course, p.assignedQ, q);
  }
  for (const c of completedCredits) {
    if (c?.category === category) total += c.ec || 0;
  }
  return total;
}

// Is `course` compulsory for this track+profile? core courses are compulsory
// for any track they're tagged with; profile courses additionally require a
// matching profile. Shared by src/App.jsx (client, in-memory catalogue) and
// api/_lib/rulesConfig.js (server, DB rows reshaped to the same
// {tracks, profiles} field names). Not to be confused with
// isCompulsoryEntry below, which checks a *plan entry's* displayType.
export function isCompulsory(course, track, profile) {
  if (course.type === "core") return (course.tracks || []).includes(track);
  if (course.type === "profile") {
    return (course.tracks || []).includes(track) && (course.profiles || []).includes(profile);
  }
  return false;
}

/**
 * The restore rule for a SAVED plan entry, next to isCompulsory (one
 * definition): a course compulsory for this track/profile takes its catalogue
 * type; otherwise the saved displayType stands unless it claims core/profile,
 * which falls back to "elective". isCompulsoryEntry reads displayType first,
 * so every place a saved entry is rebuilt against the catalogue — App's
 * buildVariant and the server's saved-plan hydrator (api/_lib/hydratePlan.js)
 * — must derive it the same way, or after a track change the two sides pin
 * different courses. Same name and shape as archive A5's helper, so that
 * branch merges onto this one.
 *
 * @param {{type?: string, tracks?: string[], profiles?: string[]}} course  the catalogue course
 * @param {string|undefined|null} saved  the entry's saved displayType
 */
export function restoredDisplayType(course, saved, track, profile) {
  return restoredEntryFlags(course, saved, track, profile).displayType;
}

/** restoredDisplayType plus the matching `compulsory` flag, from ONE isCompulsory call. */
export function restoredEntryFlags(course, saved, track, profile) {
  const compulsory = isCompulsory(course, track, profile);
  if (compulsory) return { displayType: course.type, compulsory };
  return { displayType: saved && saved !== "core" && saved !== "profile" ? saved : "elective", compulsory };
}

// Is `course` eligible to be offered to a student on this track/profile? Unlike
// isCompulsory (which asks "must this course be present"), this asks "is this
// course allowed to appear in this student's candidate pool at all" — the gate
// the AI suggestion pipeline and the Browse "My profile" toggle both apply so
// an elective tagged for a track/profile the student isn't on never gets
// suggested (real user complaint, docs/ideas_from_feedbacks.txt:3).
//
// Semantics: a missing/empty tracks[] (or profiles[]) means "open to all" — the
// course carries no restriction on that axis, so it passes. A non-empty array
// restricts to its members. `trackCode`/`profileCode` of null skip that axis'
// gate entirely (no known student value to enforce against).
//
// `enforceTracks:false` for TUM-like tenants (rulesConfig.quarterLabel ===
// "Sem"): TUM has no student-chosen track and reuses tracks[] purely for SPO
// module-column mapping (see src/lib/browseFilter.js's doc comment), so the
// track axis must NOT be enforced there — but the profile axis still applies.
export function isEligibleForStudent(course, { trackCode = null, profileCode = null, enforceTracks = true } = {}) {
  if (!course) return false;
  if (enforceTracks && trackCode && (course.tracks || []).length > 0 && !course.tracks.includes(trackCode))
    return false;
  if (profileCode && (course.profiles || []).length > 0 && !course.profiles.includes(profileCode)) return false;
  return true;
}

// A plan entry is compulsory (never a removal candidate for the AI) when its
// displayType is "core" or "profile" — the same signal api/plans.js's
// affinity pipeline and api/_lib/peerElectives.js already key off. Mode A
// (live client plan) carries displayType at the entry level; Mode B
// (hydrated saved plan, api/_lib/hydratePlan.js) carries it on the enriched
// `course` object instead (mirrors the plan_courses DB row) — check both,
// falling back to the catalogue's own `type` (core/profile courses are
// tagged the same way there) so a stripped-down ctx.plan payload still works.
// track/profile are an optional fallback for entries whose displayType is
// missing/stale (api/_lib/suggestionVerifier.js's server-side removal gate) —
// most callers only ever check the entry's own displayType.
export function isCompulsoryEntry(p, track, profile) {
  const dt = p.displayType || p.course?.displayType || p.course?.type;
  if (dt === "core" || dt === "profile") return true;
  if (track && profile && p.course) return isCompulsory(p.course, track, profile);
  return false;
}

export function ppdEcTotal(plan, completedCredits = [], periodCount = 4) {
  return categoryEcTotal(plan, "ppd", completedCredits, periodCount);
}

// Maps a mastermodule course to its SPO Appendix-1 elective column (config
// object from rulesConfig.moduleColumns), by matching course.tracks[] against
// each column's `track` code. A course with no matching track falls into the
// column whose `track` is null (pillar 7 / Engineering Flexibilization).
// Returns null for non-mastermodule courses or when no columns are configured
// (generic tenants). Pure — the caller passes the columns. The single source
// for this mapping: courseHelpers.js's moduleColumn() and planSolver.js's
// columnKeyOf() are thin wrappers over it.
export function courseModuleColumn(course, columns) {
  if (!course || course.category !== "mastermodule" || !columns?.length) return null;
  const tr = course.tracks || [];
  for (const col of columns) {
    if (col.track && tr.includes(col.track)) return col;
  }
  return columns.find((c) => c.track == null) || null;
}

// `completedCredits` — see categoryEcTotal's doc comment; same treatment,
// routed through courseModuleColumn instead of a plain category match.
export function moduleColumnEcTotal(plan, colKey, columns, completedCredits = [], periodCount = 4) {
  // Resolve each entry's column once (was O(col²·4·n) via per-quarter re-filter),
  // then sum its per-quarter EC inline. Same terms, reordered sum. Loops to
  // periodCount so a span course spilling past Q4 at n>4 counts in full —
  // see categoryEcTotal's doc comment.
  let total = 0;
  for (const p of plan) {
    if (courseModuleColumn(p.course, columns)?.key !== colKey) continue;
    for (let q = 1; q <= periodCount; q++) total += ecInQuarter(p.course, p.assignedQ, q);
  }
  for (const c of completedCredits) {
    if (courseModuleColumn(c, columns)?.key === colKey) total += c.ec || 0;
  }
  return total;
}

// `completedCodes` (imported-progress reader §8 amendment 1): a Set of course
// codes the student has ALREADY PASSED — the UNION of completedInPlanCodes
// (passed courses currently placed in the plan, possibly a retake at a LATER
// quarter than a course that requires them) and completedCredits' codes
// (passed courses not in the plan at all). A prerequisite satisfied by either
// clears both the "missing from plan" AND the "must be scheduled earlier"
// branches below — the student already has the credit, regardless of where
// (or whether) it's placed in the current plan.
// Could a student EVER sequence these two, given the periods the catalogue
// actually offers them in? Only if the prerequisite runs in some period
// strictly before one the dependent runs in.
//
// Compares legal PERIODS, not raw catalogue slots. The raw-slot comparison
// this replaced was only correct at offset 0: under an intake shift the slot
// numbering wraps relative to the student's own columns, so a prerequisite in
// slot 3 and a dependent in slot 1 (unschedulable for an autumn student) is
// perfectly schedulable for a spring student, whose columns are 1 and 3
// respectively. See the spec, §5.
//
// Pairs with the ordering rule below (`placement[req] >= p.assignedQ`), which
// is already in period space — the two are a pair and must change together.
//
// It DOES look at `span`, via allowedPeriods, and that is deliberate: a course
// whose tail would run past period n cannot start there, so a span-2 course
// offered only in slot 4 of a 4-period plan has no legal start at all. Two
// consequences, both pinned by tests below and both differing from the
// pre-offset version, which was span-blind:
//   - the course has no legal period → treated as unknown, fails SAFE (true);
//   - a dependent's LAST legal period shrinks → a pair the slot comparison
//     called schedulable can be genuinely unschedulable (false).
// The same applies to n > 4: with the slot cycle repeating, a prerequisite in
// slot 3 CAN precede a dependent in slot 1 (periods 3 then 5), which the raw
// slot comparison could never express. The equivalence oracle in the tests is
// therefore scoped to what it actually proves — span 1 at n = 4.
//
// Unknown periods (empty OR missing `quarters`) fail SAFE: assume schedulable,
// so a data gap never silently excuses a real ordering violation.
//
// The guard below is NOT redundant with the `length === 0` check that follows.
// `allowedPeriods` deliberately treats a MISSING `quarters` as OPEN — it
// returns every period, not none — so routing a missing `quarters` through it
// would compare a real period against an invented full range and report
// `false` (a conflict) for a prerequisite whose periods are simply unknown.
// An EMPTY array is the one `allowedPeriods` closes. Both must fail safe here,
// which is what the pre-offset version did via `reqCourse?.quarters || []`.
export function orderingIsSchedulable(reqCourse, depCourse, n = 4, offset = 0) {
  if (!reqCourse?.quarters?.length || !depCourse?.quarters?.length) return true;
  const reqPeriods = allowedPeriods(reqCourse, n, undefined, offset);
  const depPeriods = allowedPeriods(depCourse, n, undefined, offset);
  if (reqPeriods.length === 0 || depPeriods.length === 0) return true;
  return Math.min(...reqPeriods) < Math.max(...depPeriods);
}

// Marks an ORDERING issue inside a conflict's human-readable `issues` strings.
// getSubmissionGate splits the ordering buckets from "missing from plan" on
// this, so every ordering phrasing getConflicts can emit must match here or it
// is silently reclassified as a missing-prerequisite warning.
export const ORDERING_ISSUE_RE = /scheduled earlier|cannot fit in the same year/i;

export function getConflicts(plan, completedCodes = new Set(), periodCount = 4, offset = 0) {
  const placement = {};
  const courseByCode = {};
  const entryByCode = {};
  plan.forEach((p) => {
    placement[p.course.code] = p.assignedQ;
    courseByCode[p.course.code] = p.course;
    entryByCode[p.course.code] = p;
  });
  // Can the student do ANYTHING about this ordering violation? Two remedies
  // exist, and only when BOTH are unavailable is the violation a property of
  // the curriculum rather than of this student's choices (see the `remediable`
  // flag's use in getSubmissionGate below):
  //   1. re-sequence — available whenever the catalogue permits it;
  //   2. substitute — available whenever either course is an elective the
  //      student may drop. A compulsory (core/profile) course cannot be
  //      dropped, so a pair of compulsory courses strands them.
  const isRemediable = (reqCode, p) => {
    if (orderingIsSchedulable(courseByCode[reqCode], p.course, periodCount, offset)) return true;
    const reqEntry = entryByCode[reqCode];
    const bothCompulsory = !!reqEntry && isCompulsoryEntry(reqEntry) && isCompulsoryEntry(p);
    return !bothCompulsory;
  };
  const out = [];
  plan.forEach((p) => {
    const missing = [];
    const unmet = [];
    (p.course.prereqs || []).forEach((req) => {
      if (completedCodes.has(req)) return;
      if (placement[req] === undefined) {
        missing.push(`${req} (missing from plan)`);
        unmet.push({ req, reason: "missing" });
        return;
      }
      if (placement[req] >= p.assignedQ) {
        // "Schedule it earlier" is only honest advice when the catalogue
        // actually allows it. When the two courses cannot be ordered at all —
        // a Q3-only prerequisite of a Q2/Q3 course, in a single-year cycle —
        // the only real remedy is to drop one of them, and telling the student
        // to re-sequence sends them after something that does not exist.
        //
        // This became reachable on the default path with borrowed electives:
        // before, such a pair was either both-compulsory (forgiven as stranded,
        // advisory only) or impossible to assemble, because the prerequisite
        // was not in the student's pool at all.
        //
        // No TU Delft pair reaches this branch any more — migration 0034
        // removed the four fabricated AE4ASM003 prerequisites that created the
        // only instances. The branch stays because TUM and any future
        // catalogue can still produce one; borrowedElectives.test.js covers it
        // synthetically and pins that the real catalogue has none.
        missing.push(
          orderingIsSchedulable(courseByCode[req], p.course, periodCount, offset)
            ? `${req} (must be scheduled earlier)`
            : `${req} (cannot fit in the same year, remove one of the two)`
        );
        unmet.push({
          req,
          reason: "ordering",
          satisfiable: orderingIsSchedulable(courseByCode[req], p.course, periodCount, offset),
          remediable: isRemediable(req, p),
        });
      }
    });
    if (missing.length) {
      out.push({ code: p.course.code, name: p.course.name, missing, unmet });
    }
  });
  return out;
}

// Single source for the hard total-EC ceiling: prefer `maxTotalECHard` when it
// is a finite number (some tenants, e.g. TUM, pair a soft maxTotalEC target
// with a separate hard cap), falling back to `maxTotalEC` otherwise — a
// null/absent/non-numeric hard value never masks the soft max. Used by
// runValidation/computePlanConstraints here and by the api-side consumers
// (suggestionVerifier.deriveEcTarget, atRiskFlags.getRulesForTenant) so the
// preference rule lives in exactly one place.
export function hardMaxOf(rulesConfig = {}) {
  const hard = rulesConfig?.maxTotalECHard == null ? NaN : Number(rulesConfig.maxTotalECHard);
  return Number.isFinite(hard) ? hard : rulesConfig?.maxTotalEC;
}

// The ceiling the ADVICE side plans to, which is deliberately allowed to sit
// below the hard ceiling the submission gate enforces. TUM submits up to 124 EC
// (maxTotalECHard) but should be advised to stop at 122 (maxTotalECAdvice):
// planning right up against a hard cap leaves a student no room to swap a
// module later without breaching it, and the discrete 5/10/11 EC module sizes
// make the last few EC the hardest to land exactly.
//
// Only the AI band (suggestionVerifier.deriveEcTarget, computeEcTarget) and the
// prompt prose read this. runValidation's total_ec_high gate, computePlanConstraints'
// ecOverHardMax and the submission gate all keep using hardMaxOf — a plan the
// student built to 124 themselves stays valid and submittable.
// Clamped to hardMaxOf so a mis-set config can never advise ABOVE the hard cap.
export function adviceMaxOf(rulesConfig = {}) {
  const hard = hardMaxOf(rulesConfig);
  const advice = rulesConfig?.maxTotalECAdvice == null ? NaN : Number(rulesConfig.maxTotalECAdvice);
  if (!Number.isFinite(advice)) return hard;
  return Number.isFinite(Number(hard)) ? Math.min(advice, Number(hard)) : advice;
}

// Total-EC completion-gate basis for a plan: the FULL EC of every course whose
// placement STARTS within the checked quarter range (Q1-Q2 for y1Only tenants,
// Q1-Q4 otherwise). This is the exact sum runValidation's total_ec_low/high
// gate and computePlanConstraints' gateTotalEC compare against
// minTotalEC/maxTotalEC/hardMax — use it (never a naive whole-plan sum)
// whenever a total is checked against those gate thresholds.
// `completedCredits` — full EC, no quarter/y1Only gating: a completed-but-
// unplaced course has no quarter to filter on, so (unlike an in-plan course)
// it always counts toward the gate total regardless of y1Only.
//
// COUNTED EC only: EC above an SPO module column's max (rulesConfig.
// moduleColumns, TUM FPSO Anlage 1 "maximal 15/35 Credits") do not count
// towards the degree, so columnSurplusEc is subtracted here — once, so the
// gate, the AI context (planConstraints), the suggestion verifier and the
// pacing tier all see the same total (founder decision 2026-10-09). Pass the
// FULL rulesConfig: a caller passing only `{ y1Only }` would silently get the
// planned total back.
export function gateTotalEcOf(plan, rulesConfig = {}, completedCredits = [], periodCount = 4) {
  const maxCheckedQ = gateCheckedPeriods(rulesConfig, periodCount);
  const planTotal = (plan || []).reduce((s, p) => (p.assignedQ <= maxCheckedQ ? s + (p.course?.ec || 0) : s), 0);
  const completedTotal = (completedCredits || []).reduce((s, c) => s + (c?.ec || 0), 0);
  return planTotal + completedTotal - columnSurplusEc(plan, rulesConfig, completedCredits, periodCount);
}

/**
 * EC planned above SPO module-column maxima: Σ max(0, column EC − column max).
 * Same window and basis as gateTotalEcOf (full EC of each course STARTING in
 * the checked periods, plus completed credits), so subtracting it can never
 * remove EC the total never counted — e.g. a Q3 course on a y1Only tenant.
 * 0 for any tenant without a column max (TU Delft and every generic tenant).
 */
export function columnSurplusEc(plan, rulesConfig = {}, completedCredits = [], periodCount = 4) {
  const columns = rulesConfig?.moduleColumns || [];
  if (!columns.some((c) => c.max != null)) return 0;
  const maxCheckedQ = gateCheckedPeriods(rulesConfig, periodCount);
  const byColumn = new Map();
  const add = (course, ec) => {
    const col = courseModuleColumn(course, columns);
    if (col) byColumn.set(col.key, (byColumn.get(col.key) || 0) + ec);
  };
  for (const p of plan || []) if (p.assignedQ <= maxCheckedQ) add(p.course, p.course?.ec || 0);
  for (const c of completedCredits || []) add(c, c?.ec || 0);
  let surplus = 0;
  for (const col of columns) {
    if (col.max != null) surplus += Math.max(0, (byColumn.get(col.key) || 0) - col.max);
  }
  // Strip float noise so 5 never reads 4.999999 at the 120 boundary.
  return Math.round(surplus * 1e6) / 1e6;
}

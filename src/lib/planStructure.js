/**
 * Single source of truth for multi-semester plan structure — congruence-based
 * placement legality, period-count sanitization, and the shrink-fold rule.
 * Imported by both validation.js and planSolver.js so client and server never
 * disagree on which periods a course may legally occupy.
 *
 * See docs/archive/multi-semester-structure-plan.md "Placement rule" + §3.
 */

const DEFAULT_BASE_COUNT = 4;
const DEFAULT_CUSTOM_MAX = 12;
const DEFAULT_CYCLE_LEN = 4;

// Semester `s` (1-indexed) folds onto the catalogue's fixed 1..cycleLen
// quarter numbering. `((s-1) % cycleLen) + 1` keeps the result 1-indexed
// instead of the 0-indexed remainder `%` alone would give.
// `offset` re-anchors that numbering to a student who did not start in the
// first term of the academic year: a spring starter's period 1 is the
// calendar slot `1 + offset`. See
// docs/superpowers/specs/2026-09-08-intake-autumn-spring-design.md §2.
// offset 0 (autumn, and every tenant with intakeChoice off) is the identity.
export function catalogueSlotOf(s, cycleLen = DEFAULT_CYCLE_LEN, offset = 0) {
  return ((s - 1 + offset) % cycleLen) + 1;
}

// The ONLY place the intake offset is computed. Everything else receives it as
// an argument — never as module state, because api/ modules run per-request in
// warm serverless instances where module state leaks between users.
// A tenant that has not configured `rulesConfig.intake.springOffset`, or has
// configured it badly, behaves exactly like today rather than half-shifting.
export function intakeOffset(rules, intake) {
  if (intake !== "spring") return 0;
  const raw = rules?.intake?.springOffset;
  if (!Number.isInteger(raw) || raw < 0) return 0;
  return raw % DEFAULT_CYCLE_LEN;
}

// The inverse of `catalogueSlotOf`: the student's earliest COLUMN that lands on
// a given calendar `slot`. Course data speaks in slots ("offered in February"),
// but a placement is a column, and the two numbering systems only coincide at
// offset 0 — which is precisely why placement code could treat a slot as a
// column until intakes existed.
// Returns null when no column in 1..n lands on that slot, so callers can keep
// whatever default they already had rather than place a course illegally.
// Takes NO cycleLen, deliberately. `allowedPeriods` above is
// `(course, n, cycleLen, offset)`; giving this one a trailing cycleLen too
// would leave two sibling exports whose last two parameters are the same kind
// of small integer in the OPPOSITE order, so a caller copying one signature
// onto the other would silently pass an intake offset as a cycle length and
// nothing would throw. No caller has ever needed a non-default cycle here.
export function periodForSlot(slot, n = DEFAULT_CYCLE_LEN, offset = 0) {
  if (!Number.isInteger(slot)) return null;
  for (let s = 1; s <= n; s++) {
    if (catalogueSlotOf(s, DEFAULT_CYCLE_LEN, offset) === slot) return s;
  }
  return null;
}

// The student's EARLIEST column that lands on any of `quarters` (calendar
// slots). `periodForSlot` answers that for a single slot; this answers it for
// a course's whole offering, which is what a placement default actually needs.
//
// Ignores `span` deliberately: a caller that also needs the tail to fit wants
// `allowedPeriods`. This is the "where would it even start" fallback used
// precisely when `allowedPeriods` came back EMPTY — see
// suggestionVerifier.js's pickCoursePlacementQuarter.
//
// Returns null when no column in 1..periodCount lands on any of the slots, so
// callers keep whatever default they already had.
//
// Lives here rather than in planHelpers.js (where it started) because the
// server needs it too, and a second copy on that side would drift from the
// column arithmetic in this file.
export function earliestPeriodForSlots(quarters, periodCount, offset) {
  let best = null;
  (quarters || []).forEach((slot) => {
    const period = periodForSlot(slot, periodCount, offset);
    if (period != null && (best == null || period < best)) best = period;
  });
  return best;
}

// entry.spanOverride (thesis split) beats course.span; a course with neither
// is single-period. The one accessor every span read site uses.
export function effectiveSpan(entry) {
  return entry?.spanOverride ?? entry?.course?.span ?? 1;
}

// Every `s` in 1..n whose catalogue slot is offered, and whose tail (for a
// span course) still fits inside n. Missing `quarters` (undefined/null) is
// "open" — offered every slot — mirroring planSolver.js's
// `course.quarters || QUARTERS` fallback exactly: an explicit empty array is
// truthy, so that fallback (and this one) never fires for it, leaving zero
// legal periods rather than all of them.
//
// `course.earliestPeriod` (IDE spec S6: a graduation project starts in
// semester 4 at the earliest, TER Art. 12d.5) drops every period before it.
// Only tudelft-ide's graduation rows carry it (from courses.meta); for every
// other course it is undefined and the loop is unchanged.
export function allowedPeriods(course, n, cycleLen = DEFAULT_CYCLE_LEN, offset = 0) {
  const quarters = course?.quarters;
  const open = !quarters;
  const span = effectiveSpan({ course });
  const earliest = course?.earliestPeriod || 1;
  const periods = [];
  for (let s = 1; s <= n; s++) {
    if (s < earliest) continue;
    if (s + span - 1 > n) continue;
    if (open || quarters.includes(catalogueSlotOf(s, cycleLen, offset))) periods.push(s);
  }
  return periods;
}

// The thesis is the last thing a student does, so it is PINNED to the latest
// period its own offering allows rather than folded like an elective — the
// product rule set on 2026-08-22, after live QA showed a part-time student
// starting with a 30 EC thesis stranded in Sem 4 and four empty semesters
// after it. `spanOverride` covers the split thesis, whose START must leave
// room for its tail (a 2-period thesis in an 8-period plan starts at 7).
// Returns null when the course has no legal period at all at this n, in which
// case the caller keeps the placement it already had.
export function lastAllowedPeriod(course, n, spanOverride, offset = 0) {
  var periods = allowedPeriods(spanOverride ? { ...course, span: spanOverride } : course, n, DEFAULT_CYCLE_LEN, offset);
  return periods.length ? periods[periods.length - 1] : null;
}

// Re-places a plan after its owner's intake changed (spec §7.3 — the admin
// correction). Each entry moves to the NEAREST legal column under the new
// offset, ties breaking to the earlier column, so the result is deterministic
// and front-loaded — the same tie-break pickBalancedQuarter already uses. The
// pinned thesis re-pins via lastAllowedPeriod instead of moving nearest, since
// it is the last thing a student does regardless of what it was before.
//
// An entry with NO legal column at this plan length is returned UNMOVED and
// reported in `stranded`, never silently dropped: per the spec's catalogue
// audit no such course exists in either current catalogue, but the branch is
// written and tested rather than assumed away.
//
// Pure — the caller decides what to persist.
export function remapPlacementsForOffset(plan, n, offset, splitCourseCodes) {
  const stranded = [];
  if (!Array.isArray(plan)) return { plan, stranded };
  const splitCodes = splitCourseCodes || [];
  const next = plan.map((entry) => {
    const isSplit = splitCodes.indexOf(entry?.course?.code) >= 0;
    if (isThesisEntry(entry)) {
      const pinned = lastAllowedPeriod(entry.course, n, isSplit ? 2 : undefined, offset);
      if (pinned == null) {
        stranded.push(entry.course.code);
        return entry;
      }
      return pinned === entry.assignedQ ? entry : { ...entry, assignedQ: pinned };
    }
    const legal = allowedPeriods(isSplit ? { ...entry.course, span: 2 } : entry.course, n, DEFAULT_CYCLE_LEN, offset);
    if (legal.length === 0) {
      stranded.push(entry?.course?.code);
      return entry;
    }
    if (legal.includes(entry.assignedQ)) return entry;
    // Strictly-less keeps the EARLIER column on a tie, because `legal` is
    // ascending — the same rule pickBalancedQuarter relies on.
    const to = legal.reduce((best, p) => (Math.abs(p - entry.assignedQ) < Math.abs(best - entry.assignedQ) ? p : best));
    return { ...entry, assignedQ: to };
  });
  return { plan: next, stranded };
}

// Whether an entry is the pinned-to-last thesis. One predicate so the pin, the
// restructure preview and the card UI can never disagree about what counts.
export function isThesisEntry(entry) {
  return entry?.course?.category === "thesis";
}

// Scales a period-indexed deadline (rulesConfig.moduleColumnDeadlineQuarter —
// "one pillar-column exam by period 2") to a plan of length n. A part-time
// student has not broken a rule by reaching an exam in period 4 of 8 at the
// same fraction of the degree as period 2 of 4; leaving it unscaled made the
// gate fail on day one of every part-time plan. Identity at n === baseCount,
// so no flag-off tenant's gate moves.
export function scaledDeadlinePeriod(rules, deadline, n) {
  if (deadline == null) return null;
  var baseCount = baseCountOf(rules);
  if (!Number.isInteger(n) || n <= 0 || n === baseCount || baseCount <= 0) return deadline;
  return Math.min(n, Math.ceil((deadline * n) / baseCount));
}

// Missing/NaN/non-integer -> baseCount (never a rounded guess at the caller's
// intent). An in-range integer passes through untouched; an out-of-range one
// clamps to the nearer bound. The LOWER clamp is min(baseCount, customMin):
// the restructure dialog / structure picker floor their steppers at customMin,
// so with a legal config like baseCount=6/customMin=4 the UI can preview and
// confirm m=4 — clamping low at baseCount alone would let the server (and the
// local n) silently re-clamp that already-folded plan back to 6, relocating
// courses for a structure that never exists. Every UI-previewable m must also
// be legal here.
export function sanitizePeriodCount(raw, rules) {
  const baseCount = Number.isInteger(rules?.baseCount) ? rules.baseCount : DEFAULT_BASE_COUNT;
  const customMax = Number.isInteger(rules?.customMax) ? rules.customMax : DEFAULT_CUSTOM_MAX;
  const customMin = Number.isInteger(rules?.customMin) ? rules.customMin : baseCount;
  const floor = Math.max(1, Math.min(baseCount, customMin));
  if (raw == null) return baseCount;
  const n = Number(raw);
  if (!Number.isInteger(n)) return baseCount;
  return Math.min(customMax, Math.max(floor, n));
}

export function periodCountOf(plan, rules) {
  return sanitizePeriodCount(plan?.periodCount, rules);
}

// [1..n], the period numbers of a plan of length n. Was a module-private helper
// in App.jsx until useAnalyticsSession.js needed the same list; it belongs next
// to periodCountOf and gateCheckedPeriods rather than being copied into a second
// module. Defaults to 4 for the same reason sanitizePeriodCount does.
export function periodsOf(n) {
  return Array.from({ length: n || DEFAULT_BASE_COUNT }, (_, i) => i + 1);
}

// Largest legal s' <= m congruent to s (mod cycleLen) — folds INTO the latest
// cycle rather than the earliest, so e.g. a Sem-7 course lands in the last
// winter slot on shrink, not the first. A placement already <= m never moves,
// even when a later slot in its own congruence class would also still fit —
// growing (m > n) must be a pure no-op.
export function foldPlacement(s, m, cycleLen = DEFAULT_CYCLE_LEN) {
  if (s <= m) return s;
  const k = Math.ceil((s - m) / cycleLen);
  return s - k * cycleLen;
}

// The tenant's full-time period count. Every production caller passes the FLAT
// rulesConfig, where it lives at rules.planStructure.baseCount — a flat
// rules.baseCount read would silently scale by 4/n for every baseCount!==4
// tenant. Accepts both the nested (full rulesConfig) and flat (planStructure
// block) shapes.
export function baseCountOf(rules) {
  const ps = rules?.planStructure || rules;
  return Number.isInteger(ps?.baseCount) ? ps.baseCount : DEFAULT_BASE_COUNT;
}

export function perPeriodTarget(rules, n) {
  return (rules?.minTotalEC ?? 120) / n;
}

// Existing per-period workload guidelines, scaled by baseCount/n so a longer
// plan gets proportionally lighter bands instead of the same absolute EC
// ceiling stretched over more periods.
export function scaledWorkloadBand(rules, n) {
  const overloadEC = rules?.quarterOverloadEC ?? 19;
  const underloadEC = rules?.quarterUnderloadEC ?? 12;
  const scale = baseCountOf(rules) / n;
  return { overload: overloadEC * scale, underload: underloadEC * scale };
}

// Is this plan longer than a full-time degree? Owner decision 2026-08-22: a
// student who is not full-time gets NO per-semester EC target at all —
// complete freedom, less drag in the tool. Uneven pacing is the whole point of
// stretching a plan, so the equal-load 120/n guideline stops being advice and
// starts being nagging. What this switches off:
//   - the workload_overload / workload_underload findings (validation.js)
//   - the "Target ~N EC" line and the band colour on the semester card
//   - the solver's scaled overload ceiling, which is replaced by the absolute
//     unscaled one so it still refuses to pile 60 EC into one semester
// The 120/n figure survives ONLY as the AI's advisory target
// (assembleContext's narrative), so suggestions still aim at a sensible load.
// Keyed on periodCount, never structureMode: the server re-derives the former
// and does not trust the latter. n === baseCount (including a custom plan of
// exactly baseCount, and every flag-OFF tenant) is unchanged.
export function isStretchedPlan(rules, n) {
  const baseCount = baseCountOf(rules);
  return Number.isInteger(n) && n > baseCount;
}

// Replaces the thrice-duplicated `y1Only ? 2 : 4` ternary: y1Only tenants
// only ever count year 1 (semesters 1-2) toward the degree total, regardless
// of how many periods the plan actually has.
export function gateCheckedPeriods(rules, n = DEFAULT_BASE_COUNT) {
  return rules?.y1Only ? 2 : n;
}

// Boundary normalization for the thesis-split shape (docs/plans/
// multi-semester-structure-plan.md — split-thesis). `effectiveSpan` already
// reads `entry.spanOverride` ahead of `course.span` for PLACEMENT legality
// (allowedPeriods et al.), but the EC/workload math in validation.js
// (ecInQuarter/totEcQ/categoryEcTotal/perPeriodEcOf) and planSolver.js
// read `course.span` directly — a course with span override 2
// whose nested `course.span` is still 1 (or missing) is undercounted there.
//
// Two sources feed the override: `entry.spanOverride` itself (already set by
// api/_lib/hydratePlan.js and App.jsx's buildRestructuredPlan), and the
// plan-level `splitCourseCodes` list — the gap between a student toggling the
// split (which only flips `splitCourseCodes` state) and the NEXT restructure
// re-stamping every entry's `spanOverride` from it. A course matching either
// gets a shallow-copied `course` with `span` forced to the override value (2)
// and `spanOverride` set on the entry; every other entry is returned as-is
// (referentially unchanged), so callers with no split courses at all pay
// nothing beyond one array map.
//
// Two modes, keyed on whether `splitCourseCodes` is passed at all:
// - OMITTED (undefined/null): honor-only. An already-set entry.spanOverride is
//   mirrored onto course.span; nothing is added or removed. This is the mode
//   runValidation/computePlanConstraints/planSolver use internally — they have
//   no splitCourseCodes and must not second-guess a stamped entry.
// - AN ARRAY (including []): strict normalization to that list. Codes in the
//   list are stamped as above; an entry whose code is NOT in the list has any
//   stale spanOverride STRIPPED, so it validates/renders at its raw catalogue
//   span again. This is what makes `withSpanOverrides(plan, [])` the correct
//   flag-off / un-split reset: persisted spanOverride state from a previous
//   flag-on session (or a toggled-off split) stops leaking into EC math.
export function withSpanOverrides(plan, splitCourseCodes) {
  if (!Array.isArray(plan) || plan.length === 0) return plan;
  const strict = splitCourseCodes != null;
  const splitSet = new Set(strict ? splitCourseCodes : []);
  return plan.map((p) => {
    const code = p?.course?.code;
    const inSet = code != null && splitSet.has(code);
    const hasOverride = p?.spanOverride != null;
    if (strict && !inSet) {
      if (!hasOverride) return p;
      const { spanOverride: _stale, ...rest } = p;
      return rest;
    }
    if (!hasOverride && !inSet) return p;
    const override = p?.spanOverride ?? 2;
    return {
      ...p,
      spanOverride: override,
      course: p.course ? { ...p.course, span: override } : p.course,
    };
  });
}

// The thesis always sits in the last semester the catalogue allows (product
// rule, 2026-08-22). Re-applied on every structure change instead of folded
// like an elective: growing a plan is otherwise a no-op, which left a
// part-time student staring at a 30 EC thesis in Sem 4 with four empty
// semesters behind it. A non-thesis entry is returned untouched, and so is a
// thesis with no legal period at this n.
export function pinThesis(plan, n, splitCourseCodes, offset = 0) {
  if (!Array.isArray(plan)) return plan;
  return plan.map((entry) => {
    if (!isThesisEntry(entry)) return entry;
    const split = (splitCourseCodes || []).indexOf(entry.course.code) >= 0;
    const to = lastAllowedPeriod(entry.course, n, split ? 2 : undefined, offset);
    if (to == null || to === entry.assignedQ) return entry;
    return { ...entry, assignedQ: to };
  });
}

// Per-entry fold preview for a target period count `m`: span-tail rule
// (an entry whose tail spills past m folds even when its own assignedQ
// fits), thesis auto-unsplit-then-fold, and the plain "assignedQ > m"
// case — all three unify into one formula: shrink the fold ceiling by
// (span-1) so the folded start always leaves room for the full tail.
export function previewRestructureMoves(plan, m, splitCourseCodes, offset = 0) {
  const splitCodes = splitCourseCodes || [];
  return (plan || []).map((entry) => {
    const code = entry.course.code;
    const wasSplit = splitCodes.indexOf(code) >= 0;
    const baseSpan = entry.course.span || 1;
    const willUnsplit = wasSplit && entry.assignedQ + 2 - 1 > m;
    const span = wasSplit && !willUnsplit ? 2 : baseSpan;
    const ceiling = Math.max(1, m - span + 1);
    const needsFold = entry.assignedQ + span - 1 > m;
    let to = needsFold ? foldPlacement(entry.assignedQ, ceiling) : entry.assignedQ;
    // The thesis is pinned to the last legal period of the NEW structure,
    // never folded into a congruent earlier one — growing 4->8 has to carry
    // it to Sem 8, which a pure fold (a no-op when growing) would not do.
    if (isThesisEntry(entry)) {
      const pinned = lastAllowedPeriod(entry.course, m, wasSplit && !willUnsplit ? 2 : undefined, offset);
      if (pinned != null) to = pinned;
    }
    return {
      code: code,
      name: entry.course.name,
      from: entry.assignedQ,
      to: to,
      wasSplit: wasSplit,
      stillSplit: wasSplit && !willUnsplit,
      unsplit: willUnsplit,
      moved: to !== entry.assignedQ || willUnsplit,
    };
  });
}

// Applies a previewRestructureMoves() result back onto the plan it was
// derived from — positional, so the moves array must be the one produced for
// THIS plan. `stillSplit` re-stamps spanOverride; anything else drops a stale
// one so the entry validates at its raw catalogue span again.
export function buildRestructuredPlan(plan, moves) {
  return (plan || []).map((entry, i) => {
    const mv = moves[i];
    const next = { ...entry, assignedQ: mv.to };
    if (mv.stillSplit) next.spanOverride = 2;
    else delete next.spanOverride;
    return next;
  });
}

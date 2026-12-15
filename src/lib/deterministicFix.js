// Deterministic (no-model) course picker for the "Ask AI to fix" flow. Split
// out of validation.js (behaviour-preserving move). Deliberately does not
// import validation.js, so planConstraints.js can use it and validation.js can
// re-export it without an import cycle.

import { courseModuleColumn, perPeriodEcOf } from "./ecTotals.js";
import { allowedPeriods } from "./planStructure.js";

/**
 * Deterministic fallback for the "Ask AI to fix" flow: picks real, addable
 * courses from an already-scoped elective pool without calling the model.
 * Used when the AI response has usable reasoning text but zero resolvable
 * course codes (e.g. TUM's small per-pillar pools, or an oversized prompt
 * burying the relevant courses) — see src/App.jsx `_applySuggestions`.
 * Never depends on the model's output, so it always produces cards when the
 * pool itself has eligible courses.
 *
 * Accumulates highest-scored courses until their combined EC reaches
 * `ecTarget.min` (the EC still needed), then stops — so the returned set's
 * EC sum lands in `[ecTarget.min, ecTarget.max]` for typical course sizes,
 * instead of always returning a fixed number of courses.
 *
 * When `categoryTargets` is given, a category whose own `ecRemainingToMin` is
 * already met is skipped in favor of a still-deficient sibling category, so
 * one category (e.g. "key skills") can't absorb the whole EC band while
 * another (e.g. "supplementary modules") stays untouched. Once every category
 * in `categoryTargets` is satisfied, picking falls back to the plain
 * highest-score-first behavior to fill the remaining overall EC band.
 *
 * @param {Array}  pool    scoped elective pool (e.g. `avFiltered` in App.jsx)
 * @param {object} hc      computePlanConstraints() result for the same plan
 * @param {object} [opts]
 * @param {number[]} [opts.lightQNums]      quarter numbers that need filling; courses
 *                                          covering one of these are ranked first
 * @param {string[]} [opts.targetCategories] deficient category codes; courses in
 *                                          one of these are ranked first
 * @param {{min: number, max: number}} [opts.ecTarget] EC band to accumulate toward
 *                                          (see computeEcTarget); defaults to no
 *                                          minimum, i.e. the single top-scored course
 * @param {{category: string, ecRemainingToMin: number}[]} [opts.categoryTargets]
 *                                          per-category EC targets (see
 *                                          computeCategoryTargets); when set, balances
 *                                          picks across deficient categories
 * @param {{key: string, ecRemainingToMin: number}[]} [opts.columnTargets]
 *                                          per-column (SPO Appendix-1 elective
 *                                          column, e.g. TUM's track pillars) EC
 *                                          targets; when set alongside
 *                                          `moduleColumns`, balances picks
 *                                          across deficient columns the same
 *                                          way categoryTargets balances
 *                                          categories — without this, EC can
 *                                          land in-band while a column_low
 *                                          finding still blocks the plan
 * @param {object[]} [opts.moduleColumns]  rulesConfig.moduleColumns, needed to
 *                                          map a course to its column via
 *                                          courseModuleColumn(); no-op without it
 * @param {Array<object>|Array<{course:object}>} [opts.rankedPool]  W3-2/H4 — an optional
 *                                          externally-ranked ordering (e.g.
 *                                          api/_lib/courseRetrieval.js's
 *                                          scoreCoursesForContext output, or a plain array of
 *                                          courses already sorted by relevance) used to break
 *                                          ties among candidates with an equal
 *                                          quarter/category/column score, instead of the
 *                                          catalogue-order-independent but interest-blind
 *                                          `code.localeCompare` fallback. A course missing from
 *                                          `rankedPool` sorts after every course present in it
 *                                          (rather than throwing or being dropped), so a caller
 *                                          can pass a ranking scoped to a subset of `pool`
 *                                          without breaking coverage of the rest.
 * @param {number} [opts.periodCount=4]  plan length (planStructure.js) — placement legality
 *                                          is checked via allowedPeriods(course, periodCount),
 *                                          the congruence rule, so a fix can target semester 5+
 */
export function pickDeterministicFixCourses(pool, hc, opts = {}) {
  const {
    lightQNums = [],
    targetCategories = [],
    ecTarget,
    categoryTargets: callerCategoryTargets = [],
    columnTargets = [],
    moduleColumns = [],
    rankedPool = null,
    periodCount = 4,
    offset = 0,
  } = opts;
  // PPD is the one credit bucket TU Delft expresses as rulesConfig.ppdMin/
  // ppdMax rather than as a categoryMinimums entry, so hc.categoryHeadroom —
  // and therefore every caller's computeCategoryTargets output — is EMPTY on
  // that tenant. Without this, `unmetBuckets` below is identically 0 there, the
  // "never let the period budget cost a blocking minimum" escape hatch can
  // never fire, and a plan whose only PPD course is stuck in a full period
  // comes back with ppd_low still blocking. api/_lib/suggestionVerifier.js's
  // repairSuggestions already synthesises this entry for its own top-up call;
  // doing it here covers every other caller (reconcileToBand, the client
  // fallback in src/hooks/usePlanAI.js) from one place.
  const ppdTarget = hc?.ppdTarget;
  const categoryTargets =
    ppdTarget?.min != null && !callerCategoryTargets.some((c) => c.category === "ppd")
      ? [
          ...callerCategoryTargets,
          {
            category: "ppd",
            label: "PPD",
            ecRemainingToMin: Math.max(0, Math.round((ppdTarget.min - (hc?.ppdEC || 0)) * 10) / 10),
            ecRemainingToMax:
              ppdTarget.max != null ? Math.max(0, Math.round((ppdTarget.max - (hc?.ppdEC || 0)) * 10) / 10) : null,
          },
        ]
      : callerCategoryTargets;
  const blockedCodes = new Set((hc?.electivesWithUnmetPrereqs || []).map((e) => e.code));
  const targetCatSet = new Set(targetCategories);
  const lightQSet = new Set(lightQNums);
  const { min = 0, max = Infinity } = ecTarget || {};

  const eligible = (pool || []).filter((c) => c && !blockedCodes.has(c.code));

  const colKeyOf = (c) => (moduleColumns.length > 0 ? courseModuleColumn(c, moduleColumns)?.key : undefined);

  // W3-2/H4 — rankedPool entries may be either plain course objects or
  // scoreCoursesForContext()'s {course, score} shape; normalize to a
  // code -> rank index map either way.
  const rankIndex = rankedPool
    ? new Map(rankedPool.map((entry, i) => [(entry.course ?? entry)?.code, i]).filter(([code]) => code))
    : null;

  const scored = eligible.map((c) => {
    // `lightQSet` holds PERIOD numbers (the student's own columns) while
    // `c.quarters` holds catalogue SLOTS. Compare in period space so an intake
    // offset cannot silently match the wrong term.
    const legal = allowedPeriods(c, periodCount, undefined, offset);
    const matchesQuarter = lightQSet.size > 0 && legal.some((p) => lightQSet.has(p));
    const matchesCategory = targetCatSet.size > 0 && targetCatSet.has(c.category);
    const matchesCategoryMinimum = categoryTargets.some(
      (target) => target.category === c.category && target.ecRemainingToMin > 0
    );
    const matchesColumn = colDeficient(colKeyOf(c), columnTargets);
    const score =
      (matchesQuarter ? 2 : 0) + (matchesCategory ? 1 : 0) + (matchesCategoryMinimum ? 2 : 0) + (matchesColumn ? 2 : 0);
    return { course: c, score };
  });

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (rankIndex) {
      const ra = rankIndex.has(a.course.code) ? rankIndex.get(a.course.code) : Infinity;
      const rb = rankIndex.has(b.course.code) ? rankIndex.get(b.course.code) : Infinity;
      if (ra !== rb) return ra - rb;
    }
    return a.course.code.localeCompare(b.course.code);
  });

  const catMinByCode = new Map(categoryTargets.map((c) => [c.category, c.ecRemainingToMin]));
  const catPicked = new Map();
  const isDeficient = (category) => {
    const need = catMinByCode.get(category);
    return need != null && need > (catPicked.get(category) || 0);
  };
  const anyOtherDeficient = (category) =>
    categoryTargets.some((c) => c.category !== category && isDeficient(c.category));

  // Remaining room before each category's own EC ceiling. Only categories that
  // actually declare a max appear here; everything else stays unbounded.
  const catMaxByCode = new Map(
    categoryTargets.filter((c) => c.ecRemainingToMax != null).map((c) => [c.category, c.ecRemainingToMax])
  );
  const wouldExceedCatMax = (course) => {
    const room = catMaxByCode.get(course.category);
    if (room == null) return false;
    return (catPicked.get(course.category) || 0) + (course.ec || 0) > room;
  };

  const colMinByKey = new Map(columnTargets.map((c) => [c.key, c.ecRemainingToMin]));
  const colPicked = new Map();
  const isColDeficient = (key) => {
    const need = colMinByKey.get(key);
    return need != null && need > (colPicked.get(key) || 0);
  };
  const anyOtherColDeficient = (key) => columnTargets.some((c) => c.key !== key && isColDeficient(c.key));

  // Same ceiling treatment for module columns. column_high only warns now, but
  // EC above a column's max do not count, so a fix must never plan them.
  const colMaxByKey = new Map(
    columnTargets.filter((c) => c.ecRemainingToMax != null).map((c) => [c.key, c.ecRemainingToMax])
  );
  const wouldExceedColMax = (key, course) => {
    if (!key) return false;
    const room = colMaxByKey.get(key);
    if (room == null) return false;
    return (colPicked.get(key) || 0) + (course.ec || 0) > room;
  };

  // Stop only once BOTH the overall EC target is met AND every category/column
  // target is satisfied — checking sum>=min alone can stop the loop after the
  // aggregate lands in-band while one deficient bucket (e.g. whichever sorts
  // last) was never reached, silently leaving its own minimum unmet.
  const anyBucketStillDeficient = () =>
    categoryTargets.some((c) => isDeficient(c.category)) || columnTargets.some((c) => isColDeficient(c.key));

  // Per-PERIOD EC budget — the quarter/semester equivalent of the category and
  // column budgets above, and the one dimension this picker used to ignore.
  // `matchesQuarter` only ever scored "is this course offered in ANY light
  // period", so a run could pick five Q4-only courses, land the aggregate EC
  // neatly in band, and still hand back a set that cannot be PLACED: Q4 over
  // its ceiling, Q3 still empty. That is both the "AI overloads one quarter and
  // underloads another" complaint and — because src/App.jsx's aiApplyBlocked
  // treats a new workload_overload as fatal — the "the AI suggests a course it
  // won't let me add" one. It bites TU Delft hardest because 164 of its 188
  // electives run in exactly one quarter (TUM: 0 of 567), so placement cannot
  // rebalance afterwards.
  //
  // Room comes from hc.quarterHeadroom, which is already tenant-aware
  // (headroomTo19 = rulesConfig.quarterOverloadEC - period EC). Absent (older /
  // hand-built hc objects in tests) => unbounded, i.e. previous behavior.
  const periodRoom = new Map((hc?.quarterHeadroom || []).map((q) => [q.quarter, Math.max(0, q.headroomTo19 ?? 0)]));
  const budgetPeriods = periodRoom.size > 0;
  // A period OUTSIDE the tracked range (quarterHeadroom spans 1..periodCount,
  // whatever hc was built with — every genuinely in-range period is tracked,
  // never falls through to this fallback) is unbounded, not full. `?? 0` would
  // have made every period past the last one infinitely tight, so a span-2
  // course whose only offered start is the last tracked period could never be
  // placed — even on a completely empty plan — while ecInQuarter happily
  // places it and simply drops the half that spills past the range.
  const roomAt = (q) => periodRoom.get(q) ?? Number.POSITIVE_INFINITY;
  const spanFits = (course, startQ) => {
    const per = perPeriodEcOf(course);
    for (let i = 0; i < (course.span || 1); i++) {
      if (roomAt(startQ + i) + 1e-9 < per) return false;
    }
    return true;
  };
  // Which period this pick is expected to land in downstream
  // (api/_lib/suggestionVerifier.js's pickCoursePlacementQuarter, then
  // src/lib/planHelpers.js's mkPlanEntry): most room first. An APPROXIMATION of
  // that function, not a mirror of it — the verifier additionally prefers an
  // under-min ("belowMin") period among the ones that fit. The two can
  // therefore disagree on which period a course lands in; they cannot disagree
  // on whether it fits at all, which is the only thing this budget rides on.
  const mostRoom = (qs) => qs.reduce((best, q) => (roomAt(q) > roomAt(best) ? q : best), qs[0]);
  const placementFor = (course, enforce = true) => {
    const offered = allowedPeriods(course, periodCount, undefined, offset);
    if (!budgetPeriods || offered.length === 0) return offered[0] ?? null;
    const fitting = offered.filter((q) => spanFits(course, q));
    if (fitting.length === 0) return enforce ? null : mostRoom(offered);
    return mostRoom(fitting);
  };
  const bookPeriods = (course, startQ) => {
    if (!budgetPeriods || startQ == null) return;
    const per = perPeriodEcOf(course);
    for (let i = 0; i < (course.span || 1); i++) {
      const q = startQ + i;
      if (periodRoom.has(q)) periodRoom.set(q, Math.max(0, periodRoom.get(q) - per));
    }
  };

  // Two ATTEMPTS, each from a clean slate. Attempt 1 honours the per-period
  // budget, so a normal run spreads its picks across periods instead of
  // stacking them into whichever one sorts first. Attempt 2 runs only if the
  // first leaves a BLOCKING minimum unmet (overall EC floor, a category or a
  // column) and then ignores the budget entirely — a workload_overload warning
  // the student can rebalance by hand must never cost them a category_low /
  // total_ec_low that blocks the plan outright. It restarts rather than
  // continuing because attempt 1 may have spent the EC band on a
  // period-friendly pick, leaving no room for the one course that actually
  // closes a bucket. This also keeps tenants whose rulesConfig omits
  // quarterOverloadEC (default 19, far below what a 120 EC / 4-period
  // programme needs) from having the budget starve their top-up.
  const initialRoom = [...periodRoom.entries()];
  let picked = [];
  let sum = 0;
  const attempt = (enforcePeriods) => {
    picked = [];
    sum = 0;
    catPicked.clear();
    colPicked.clear();
    periodRoom.clear();
    for (const [q, room] of initialRoom) periodRoom.set(q, room);
    // Courses whose bucket is already satisfied, held back until the main
    // sweep is done (see the deferral rule below). Replayed afterwards with
    // the rule off, so nothing is ever lost — only reordered.
    const deferred = [];
    const consider = (s, allowSatisfiedBucket) => {
      if (picked.length > 0 && sum >= min && !anyBucketStillDeficient()) return true;
      // Hard ceiling: if a category/column can never be satisfied by the pool
      // (no matching courses left, or all matching ones already excluded), the
      // deficiency check above never clears and the loop would otherwise keep
      // pulling in every remaining eligible course trying to close a gap that
      // can't close — silently dumping the rest of the pool into the plan.
      // `max` (when the caller passes one) bounds that: stop adding once
      // another course would push the total over it, even with a bucket still
      // unmet — the remaining deficiency then surfaces as a normal blocking
      // finding instead of an unbounded overshoot.
      if (sum + (s.course.ec || 0) > max) return false;
      // Category/column CEILINGS. Without these the loop tracks minimums only:
      // once no bucket is deficient but the overall EC target is still short, it
      // keeps pulling whatever sorts next, which on TU Delft filled a 64 EC
      // deficit entirely with PPD courses against a 12 EC ppdMax. The resulting
      // set then failed verification with a ppd_high blocking finding, which the
      // agent surfaced to the student as "the AI could not produce a fully
      // verified repair". Skipping an over-cap course leaves the remaining
      // deficit to surface as a normal finding instead of an invalid suggestion.
      if (wouldExceedCatMax(s.course)) return false;
      const colKey = colKeyOf(s.course);
      if (wouldExceedColMax(colKey, s.course)) return false;
      if (catMinByCode.size > 0 && !isDeficient(s.course.category) && anyOtherDeficient(s.course.category)) {
        return false;
      }
      if (colMinByKey.size > 0 && colKey && !isColDeficient(colKey) && anyOtherColDeficient(colKey)) {
        return false;
      }
      // DEFERRAL — a bucket that has already met its own minimum must not keep
      // absorbing picks ahead of unbucketed candidates while the overall EC
      // floor is still short. Generalises the sibling-deficiency rule above,
      // which only fires when ANOTHER bucket is still hungry. Concrete TU Delft
      // case: ppdMin is 4 EC and both PPD courses sort first, so the picker
      // took 8 EC of PPD, 4 of it into an already-contended Q1, and the plain
      // elective that would have closed the 60 EC floor no longer fit that
      // quarter — 59/60 with a blocking total_ec_low. Deferring the second PPD
      // course to the replay below lands the same plan at exactly 60.
      if (allowSatisfiedBucket !== true && catMinByCode.has(s.course.category) && !isDeficient(s.course.category)) {
        deferred.push(s);
        return false;
      }
      // No period left with room for it — skip (budgeted attempt only) rather
      // than hand back a pick the student can't accept. A genuinely full plan
      // needs a REMOVAL, not an add, and that path (computeRemovalPlan) is
      // deliberately separate.
      const startQ = placementFor(s.course, enforcePeriods);
      if (enforcePeriods && budgetPeriods && startQ == null) return false;
      picked.push(s.course);
      sum += s.course.ec || 0;
      bookPeriods(s.course, startQ);
      catPicked.set(s.course.category, (catPicked.get(s.course.category) || 0) + (s.course.ec || 0));
      if (colKey) colPicked.set(colKey, (colPicked.get(colKey) || 0) + (s.course.ec || 0));
      return false;
    };
    for (const s of scored) if (consider(s, false)) break;
    for (const s of deferred) if (consider(s, true)) break;
    // Lower is better. Counts only BLOCKING bucket minimums (category_low /
    // column_low). Deliberately NOT "sum < min": one suggestion pass is not
    // expected to finish a degree (see verifySuggestions' planComplete doc), so
    // an EC floor that stays short is a normal state and must never be the
    // reason to overload a period.
    const unmetBuckets =
      categoryTargets.filter((c) => isDeficient(c.category)).length +
      columnTargets.filter((c) => isColDeficient(c.key)).length;
    return { picked, sum, unmetBuckets };
  };
  const budgeted = attempt(true);
  if (!budgetPeriods) return budgeted.picked;
  // Retry without the budget only when it cost something: a bucket left unmet,
  // or nothing picked at all while EC was still wanted (every candidate is
  // larger than any period's remaining room — returning an empty set there
  // would silently strand the student with no cards).
  if (budgeted.unmetBuckets === 0 && (budgeted.picked.length > 0 || min <= 0)) return budgeted.picked;
  const unbudgeted = attempt(false);
  if (unbudgeted.unmetBuckets < budgeted.unmetBuckets) return unbudgeted.picked;
  return budgeted.picked.length > 0 ? budgeted.picked : unbudgeted.picked;
}

// True when `key` names a column that hasn't met its own EC minimum yet
// (used for scoring only — the hard skip/balance logic above is separate).
function colDeficient(key, columnTargets) {
  if (!key || !columnTargets?.length) return false;
  const t = columnTargets.find((c) => c.key === key);
  return !!t && t.ecRemainingToMin > 0;
}

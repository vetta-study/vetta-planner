// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

// Deterministic plan solver — the single component that answers "what has to
// change for this plan to become valid?".
//
// Why it exists: the previous backstop (repairSuggestions' overshoot-trim +
// undershoot-top-up) could only ADD courses within the leftover total-EC
// headroom, and only REMOVE when the plan was already over the total ceiling.
// That is not enough to reach a valid plan in the two cases students actually
// hit:
//
//   1. One bucket is over-subscribed at the expense of the others. A TUM plan
//      with 70 EC of Master's modules (min 60) leaves 130 EC of mandatory
//      minimums against a 124 EC ceiling — reachable ONLY by removing a
//      Master's module. The old code never generated that removal, so it
//      shipped a plan still carrying three `category_low` errors.
//   2. A small deficit in a bucket with no total-EC headroom left. "Key skills
//      is 1 EC short" needs a 2 EC key-skills course AND, if the total is at
//      the cap, something else dropped to pay for it — a swap, which the old
//      code could not express at all.
//
// The solver is a bounded best-improvement local search over three operators —
// add a course, remove an entry, move an entry to another period — plus a
// remove+add swap pass for when no single operator makes progress. It scores a
// candidate plan by how far every rule bucket is from its own floor/ceiling,
// so it optimises all of them at once instead of chasing the total-EC number
// and hoping the buckets follow.
//
// It never proposes anything the student cannot act on: compulsory entries and
// the thesis are never removed, an entry another planned course depends on is
// never removed, an add must be eligible for the student's track/profile and
// have its prerequisites met, and a move only ever targets a period the
// catalogue actually offers that course in.

import { isInElectivePool, isSelectableByStudent, poolOptionsFrom } from "./coursePool.js";
import {
  adviceMaxOf,
  columnSurplusEc,
  courseModuleColumn,
  ecInQuarter,
  hardMaxOf,
  isCompulsoryEntry,
} from "./ecTotals.js";
import {
  allowedPeriods,
  gateCheckedPeriods,
  isStretchedPlan,
  isThesisEntry,
  scaledWorkloadBand,
  withSpanOverrides,
} from "./planStructure.js";

// Fallback used only when a caller builds `rules` by hand (bypassing
// normalizeRules) with no periodCount — every real entry point normalizes it.
const DEFAULT_PERIOD_COUNT = 4;

function periodsOf(n) {
  return Array.from({ length: n }, (_, i) => i + 1);
}

// Cost weights. Blocking (a real `error`/`blocking` finding in runValidation)
// dominates everything else, so the search always trades a soft overshoot or a
// heavy period for clearing a hard rule. Period overload outranks the soft
// total ceiling because the client's accept-time guard refuses an add that
// overloads a period, while a soft total overshoot is only a warning.
const W_BLOCKING = 100;
const W_OVERLOAD = 4;
// EC above the tenant's ADVICE ceiling (adviceMaxOf — TUM: 122, below the 124
// the submission gate still accepts). Weighted well above the period-overload
// and nominal-total terms so the solver treats the advice ceiling as a wall it
// does not cross for convenience: it will swap a bigger module for a smaller
// one, or leave the plan a little lighter, before it advises the student past
// it. Still below W_BLOCKING, so clearing a real blocking rule (a category
// floor, a column minimum, the total-EC minimum) that no swap can close
// without the extra EC still wins — the alternative would be advising a plan
// that cannot be submitted at all. Only the overshoot a change is RESPONSIBLE
// for counts (see `adviceOverBase` in costOf): a plan the student hand-built
// to 124 is not churned back down to 122 against their will.
const W_ADVICE_OVER = 25;
// EC above the tenant's nominal degree total but still under the advice
// ceiling. Only a `total_ec_over_soft` warning, and one the AI-apply guard
// explicitly tolerates — but discrete module sizes mean landing exactly on the
// nominal total is often possible, so nudge toward it.
const W_OVER_TARGET = 0.5;
// Rank assigned to a course nothing prefers. Finite (not Infinity) so it can
// still be compared and negated in the removal tiebreak below.
const UNRANKED = 1e6;
// A missed early-column exam deadline has no EC magnitude — give it a fixed
// weight in the same units the EC-magnitude terms use.
const DEADLINE_PENALTY = 5;

function round1(n) {
  return Math.round(n * 10) / 10;
}

// Key of the SPO column a course belongs to (ecTotals.js's courseModuleColumn).
// Returns the key exactly as the former inline copy did: a track-matched
// column's key as-is, the catch-all (`track: null`) column's key or null.
// The two only differ for a column config with no `key`, which this keeps
// byte-identical rather than normalising.
function columnKeyOf(course, columns) {
  const col = courseModuleColumn(course, columns);
  if (!col) return null;
  return col.track ? col.key : (col.key ?? null);
}

// ── State ──────────────────────────────────────────────────────────────────
// A plan under consideration: the entry list plus the bucket totals every rule
// is scored against. Totals are recomputed from scratch on each candidate
// (plans are tens of entries, so this is cheaper than maintaining deltas and
// impossible to desynchronise).

function bucketsOf(entries, rules, completedCredits) {
  const periodCount = rules.periodCount || DEFAULT_PERIOD_COUNT;
  const maxCheckedQ = gateCheckedPeriods(rules, periodCount);
  const byCategory = new Map();
  const byColumn = new Map();
  const byPeriod = new Array(periodCount).fill(0);
  let total = 0;

  for (const e of entries) {
    const { course, q } = e;
    const ec = course.ec || 0;
    if (q <= maxCheckedQ) total += ec;
    const cat = course.category || null;
    if (cat) byCategory.set(cat, (byCategory.get(cat) || 0) + ec);
    const col = columnKeyOf(course, rules.moduleColumns);
    if (col) byColumn.set(col, (byColumn.get(col) || 0) + ec);
    for (const p of periodsOf(periodCount)) byPeriod[p - 1] += ecInQuarter(course, q, p);
  }
  for (const c of completedCredits || []) {
    total += c?.ec || 0;
    if (c?.category) byCategory.set(c.category, (byCategory.get(c.category) || 0) + (c.ec || 0));
    const col = columnKeyOf(c, rules.moduleColumns);
    if (col) byColumn.set(col, (byColumn.get(col) || 0) + (c.ec || 0));
  }
  // EC above a column's max do not count towards the degree (founder decision
  // 2026-10-09): the total is the COUNTED total. Same shared rule (and period
  // window) as gateTotalEcOf, so the solver can never disagree with the gate.
  total -= columnSurplusEc(
    entries.map((e) => ({ course: e.course, assignedQ: e.q })),
    rules,
    completedCredits,
    periodCount
  );
  return { total, byCategory, byColumn, byPeriod };
}

// True when at least one pillar-column (track != null) course sits at or before
// the configured deadline period, or was already completed — mirrors
// runValidation §4d exactly.
function deadlineSatisfied(entries, rules, completedCredits) {
  if (rules.moduleColumnDeadlineQuarter == null || !rules.moduleColumns?.length) return true;
  const pillars = new Set(rules.moduleColumns.filter((c) => c.track != null).map((c) => c.key));
  if (pillars.size === 0) return true;
  if ((completedCredits || []).some((c) => pillars.has(columnKeyOf(c, rules.moduleColumns)))) return true;
  return entries.some(
    (e) => pillars.has(columnKeyOf(e.course, rules.moduleColumns)) && e.q <= rules.moduleColumnDeadlineQuarter
  );
}

/**
 * Distance of a candidate plan from validity, in EC.
 *
 * `blocking` sums every EC a bucket is below its floor or above its ceiling —
 * exactly the set of conditions runValidation reports as blocking errors, so
 * `blocking === 0` means "no blocking finding". `overload`, `surplus` and
 * `softOver` are the non-blocking-but-still-bad terms. `score` is the single
 * number the search minimises.
 *
 * `surplus` is EC above SPO module-column maxima (column_high, a WARNING since
 * 2026-10-09: the surplus does not count, the plan is still submittable). Like
 * `overload`, only the surplus a change is RESPONSIBLE for costs anything
 * (`surplusBase` = what the plan already carried): the client's apply guard
 * refuses an add that raises a new column_high (it is not in
 * AI_ADD_TOLERATED_FINDINGS), so the solver must not propose one — but a
 * student who chose 20 Flex EC keeps them; they are never a reason to strip a
 * course from a plan the gate accepts.
 */
function costOf(entries, rules, completedCredits = [], overloadBase = 0, adviceOverBase = 0, surplusBase = 0) {
  const b = bucketsOf(entries, rules, completedCredits);
  let blocking = 0;
  let overload = 0;
  let softOver = 0;
  let surplus = 0;

  blocking += Math.max(0, rules.minTotalEC - b.total);
  blocking += Math.max(0, b.total - rules.hardMax);
  softOver += Math.max(0, b.total - rules.adviceMax);
  const overTarget = Math.max(0, b.total - rules.targetTotalEC);

  for (const rule of rules.categoryMinimums || []) {
    const ec = b.byCategory.get(rule.category) || 0;
    if (rule.min != null) blocking += Math.max(0, rule.min - ec);
    if (rule.max != null) blocking += Math.max(0, ec - rule.max);
  }
  if (rules.ppdMin != null || rules.ppdMax != null) {
    const ec = b.byCategory.get("ppd") || 0;
    if (rules.ppdMin != null) blocking += Math.max(0, rules.ppdMin - ec);
    if (rules.ppdMax != null) blocking += Math.max(0, ec - rules.ppdMax);
  }
  let columnTotal = 0;
  for (const col of rules.moduleColumns || []) {
    const ec = b.byColumn.get(col.key) || 0;
    // Counted EC only: a column's surplus above its max cannot fill the total.
    columnTotal += col.max != null ? Math.min(ec, col.max) : ec;
    if (col.min != null) blocking += Math.max(0, col.min - ec);
    // Over a column's max only WARNS in runValidation — not `blocking` (see the
    // doc comment). Its effect on the totals is already in b.total / columnTotal.
    if (col.max != null) surplus += Math.max(0, ec - col.max);
  }
  if (rules.moduleColumnMinTotal != null) {
    blocking += Math.max(0, rules.moduleColumnMinTotal - columnTotal);
  }
  if (!deadlineSatisfied(entries, rules, completedCredits)) blocking += DEADLINE_PENALTY;

  // Period ceilings are warnings in runValidation, but the client's accept-time
  // guard refuses an add that breaches one — a suggestion that overloads a
  // period is a suggestion the student cannot apply. Scaled the same way
  // runValidation displays it (scaledWorkloadBand — baseCount/n) so the two
  // never disagree on whether a given period is over its guideline.
  const periodCount = rules.periodCount || DEFAULT_PERIOD_COUNT;
  // On a stretched plan runValidation emits no workload finding at all
  // (isStretchedPlan — the student has no per-semester target), so the scaled
  // band would have the solver shuffling courses to relieve a constraint
  // nobody can see. It falls back to the ABSOLUTE unscaled ceiling: still a
  // guardrail against piling 60 EC into one semester, no longer a pacing
  // opinion. This also removes the model-free route into the pinned-thesis
  // bug: at n=8 the scaled band is ~17.5 EC, so a 30 EC thesis was
  // permanently "overloaded" and Pass-2 always had a reason to relocate it.
  const overloadCeiling = isStretchedPlan(rules, periodCount)
    ? rules.quarterOverloadEC // normalizeRules always sets it (default 19)
    : scaledWorkloadBand(rules, periodCount).overload;
  for (const p of periodsOf(periodCount)) overload += Math.max(0, b.byPeriod[p - 1] - overloadCeiling);
  // Tiebreaker only (see the return below): among equally good changes, prefer
  // the one that leaves the flattest term load.
  const active = b.byPeriod.filter((ec) => ec > 0);
  const mean = active.length > 0 ? active.reduce((s, ec) => s + ec, 0) / active.length : 0;
  const spread = active.reduce((s, ec) => s + Math.abs(ec - mean), 0);

  // `score` is what a change has to improve to be worth making. `spread` is
  // deliberately NOT part of it — it only breaks ties between changes that are
  // otherwise equally good, so the solver never rewrites a plan just to flatten
  // it by an EC.
  // Only the overload a change is RESPONSIBLE for counts against it:
  // `overloadBase` is what the plan already carried. Otherwise a period the
  // student packed themselves turns every unrelated repair into a licence to
  // start deleting their courses — relieving it is pass 2's job, using moves.
  const overloadExcess = Math.max(0, overload - overloadBase);
  // Same "only what this change is responsible for" rule for the advice
  // ceiling: `adviceOverBase` is how far past it the plan already sat before
  // anything was suggested. A student who hand-built 124 EC keeps it — the
  // ceiling binds what the ADVICE adds, not what the student already chose.
  const adviceOverExcess = Math.max(0, softOver - adviceOverBase);
  // Column surplus this change added (see the doc comment). Folded into
  // `excess` because it is the same kind of thing as proposal-made overload:
  // a warning the client's apply guard refuses, so pass 1 keeps working until
  // the proposal stops causing it.
  const surplusExcess = Math.max(0, surplus - surplusBase);
  return {
    blocking: round1(blocking),
    overload: round1(overload),
    surplus: round1(surplus),
    excess: round1(overloadExcess + surplusExcess),
    softOver: round1(softOver),
    adviceOverExcess: round1(adviceOverExcess),
    spread: round1(spread),
    score:
      W_BLOCKING * blocking +
      W_OVERLOAD * (overloadExcess + surplusExcess) +
      W_ADVICE_OVER * adviceOverExcess +
      W_OVER_TARGET * overTarget,
  };
}

// Normalised, defaulted view of the tenant rules the solver reads. Keeps every
// `rules.x` lookup below total, and resolves the two total-EC ceilings once.
// `ecTarget` (optional) overrides the tenant's own total-EC band — some callers
// plan to a narrower band than rulesConfig states. `periodCount` is PLAN-level
// (not part of rulesConfig — see planStructure.js), so it is threaded in here
// as its own argument rather than read off rulesConfig.
function normalizeRules(rulesConfig = {}, ecTarget, periodCount = DEFAULT_PERIOD_COUNT, offset = 0) {
  const min = Number(ecTarget?.min ?? rulesConfig.minTotalEC ?? 60);
  const hardMax = Number(hardMaxOf(rulesConfig) ?? rulesConfig.maxTotalEC ?? 65);
  const ceiling = Math.min(hardMax, Number(ecTarget?.max ?? adviceMaxOf(rulesConfig) ?? rulesConfig.maxTotalEC ?? 65));
  return {
    minTotalEC: min,
    targetTotalEC: Math.min(Number(rulesConfig.maxTotalEC ?? min), ceiling),
    hardMax,
    adviceMax: ceiling,
    y1Only: !!rulesConfig.y1Only,
    ppdMin: rulesConfig.ppdMin ?? null,
    ppdMax: rulesConfig.ppdMax ?? null,
    categoryMinimums: rulesConfig.categoryMinimums || [],
    moduleColumns: rulesConfig.moduleColumns || [],
    moduleColumnMinTotal: rulesConfig.moduleColumnMinTotal ?? null,
    moduleColumnDeadlineQuarter: rulesConfig.moduleColumnDeadlineQuarter ?? null,
    quarterOverloadEC: Number(rulesConfig.quarterOverloadEC ?? 19),
    // Carried through so isStretchedPlan and scaledWorkloadBand can read the
    // tenant baseCount here. Without it both fall back to DEFAULT_BASE_COUNT
    // and the solver would disagree with runValidation about whether a plan is
    // stretched at all — a continuous scale error before v0.23.0.0, a
    // discontinuous boolean flip after it. No tenant has baseCount !== 4 today.
    planStructure: rulesConfig.planStructure || null,
    periodCount,
    // The student's intake offset, carried on this per-call normalized object
    // rather than read from module scope — the solver also runs server-side,
    // where module state leaks between requests. 0 is autumn, today's rule.
    offset: Number.isInteger(offset) ? offset : 0,
  };
}

// ── Candidate operators ────────────────────────────────────────────────────

// Periods an add may legally start in: offered by the catalogue (congruence
// rule, planStructure.js), inside the counted range, and late enough that
// every prerequisite already in the plan finishes first.
function legalQuartersForAdd(course, entries, rules, completedCodes) {
  const maxCheckedQ = gateCheckedPeriods(rules, rules.periodCount || DEFAULT_PERIOD_COUNT);
  const placement = new Map(entries.map((e) => [e.course.code, e.q]));
  let earliest = 1;
  for (const req of course.prereqs || []) {
    if (completedCodes.has(req)) continue;
    const reqQ = placement.get(req);
    if (reqQ != null) earliest = Math.max(earliest, reqQ + 1);
  }
  return allowedPeriods(course, maxCheckedQ, undefined, rules.offset || 0).filter((q) => q >= earliest);
}

// Periods an existing entry may be moved to without breaking a prerequisite
// chain in either direction.
function legalQuartersForMove(entry, entries, rules, completedCodes) {
  // The thesis is pinned to the last period its own offering allows (product
  // rule, 2026-08-22 — planStructure.js lastAllowedPeriod). It is therefore
  // never a move candidate: not for the search in bestStep, not for Pass-2
  // overload relief, and not for a seeded move replayed from a model
  // suggestion. suggestionVerifier rejects an AI thesis move, so a solver that
  // produced one emitted a package its own verifier would refuse — a 422 that
  // discarded the valid adds along with it.
  if (isThesisEntry(entry)) return [];
  const maxCheckedQ = gateCheckedPeriods(rules, rules.periodCount || DEFAULT_PERIOD_COUNT);
  const placement = new Map(entries.map((e) => [e.course.code, e.q]));
  let earliest = 1;
  for (const req of entry.course.prereqs || []) {
    if (completedCodes.has(req)) continue;
    const reqQ = placement.get(req);
    if (reqQ != null) earliest = Math.max(earliest, reqQ + 1);
  }
  let latest = maxCheckedQ;
  for (const other of entries) {
    if (other.course.code === entry.course.code) continue;
    if ((other.course.prereqs || []).includes(entry.course.code)) latest = Math.min(latest, other.q - 1);
  }
  return allowedPeriods(entry.course, maxCheckedQ, undefined, rules.offset || 0).filter(
    (q) => q !== entry.q && q >= earliest && q <= latest
  );
}

// An entry may be removed when it is elective, not the thesis, and nothing
// still in the plan lists it as a prerequisite. Bucket floors are NOT checked
// here — the cost function already penalises dropping a bucket below its
// minimum, and letting the search see those candidates is what makes a swap
// (drop here, add there) reachable.
function isRemovable(entry, entries, track, profile) {
  if (entry.course.category === "thesis") return false;
  if (isCompulsoryEntry({ course: entry.course, displayType: entry.displayType }, track, profile)) return false;
  return !entries.some(
    (o) => o.course.code !== entry.course.code && (o.course.prereqs || []).includes(entry.course.code)
  );
}

function withAdd(entries, course, q) {
  return entries.concat([{ course, q, displayType: "elective", added: true }]);
}
function without(entries, code) {
  return entries.filter((e) => e.course.code !== code);
}
function withMove(entries, code, q) {
  return entries.map((e) => (e.course.code === code ? { ...e, q } : e));
}

// Best legal period for a course, judged by the same cost function the search
// uses — so placement is never a separate heuristic that can disagree with it.
function bestPlacement(
  entries,
  course,
  rules,
  completedCredits,
  completedCodes,
  overloadBase = 0,
  adviceOverBase = 0,
  surplusBase = 0
) {
  const options = legalQuartersForAdd(course, entries, rules, completedCodes);
  if (options.length === 0) return null;
  let best = null;
  for (const q of options) {
    const score = costOf(
      withAdd(entries, course, q),
      rules,
      completedCredits,
      overloadBase,
      adviceOverBase,
      surplusBase
    ).score;
    if (!best || score < best.score) best = { q, score };
  }
  return best;
}

// ── Solver ─────────────────────────────────────────────────────────────────

/**
 * Find the changes that make `plan` valid.
 *
 * @param {object}   params
 * @param {Array}    params.plan            current plan entries `{course, assignedQ, displayType?}`
 * @param {object}   params.rulesConfig     tenant rules (same shape runValidation takes)
 * @param {Array}    params.allCourses      the catalogue the student may pick from
 * @param {string}   [params.track]
 * @param {string}   [params.profile]
 * @param {Array}    [params.completedCredits]
 * @param {Set}      [params.completedCodes]
 * @param {string[]} [params.excludeCodes]  codes the student dismissed
 * @param {string[]} [params.preferredCodes] codes the AI asked for, highest priority first —
 *                   used only to break ties between equally good candidates
 * @param {Array}    [params.rankedPool]    course objects in relevance order, same tiebreak role
 * @param {Array}    [params.seedAdds]      `{code, assignedQ?}` the model proposed — applied before
 *                   the search runs, so the solver refines the model's answer instead of ignoring
 *                   it. A seed that makes the plan worse is undone like any other change.
 * @param {string[]} [params.seedRemoves]   codes the model proposed removing, same treatment
 * @param {Array}    [params.seedMoves]     `{code, to}` re-placements the model proposed
 * @param {{min:number,max:number}} [params.ecTarget]  overrides the tenant's total-EC band
 * @param {boolean}  [params.allowMoves=true]
 * @param {number}   [params.maxSteps=80]
 * @param {number}   [params.periodCount=4]  plan-level semester count (planStructure.js) —
 *                   NOT part of rulesConfig; defaulting to 4 reduces to today's fixed-4-quarter plan
 * @returns {{adds:{code,reason,assignedQ}[], removes:{code,reason}[],
 *   moves:{code,from,to,reason}[], feasible:boolean, cost:object}}
 *   `feasible` is true when the returned changes leave zero blocking findings.
 */
function solveOnce({
  plan = [],
  rulesConfig = {},
  allCourses = [],
  track = null,
  profile = null,
  completedCredits = [],
  completedCodes = new Set(),
  excludeCodes = [],
  preferredCodes = [],
  rankedPool = [],
  seedAdds = [],
  seedRemoves = [],
  seedMoves = [],
  ecTarget,
  allowMoves = true,
  maxSteps = 80,
  periodCount = DEFAULT_PERIOD_COUNT,
  offset = 0,
  // Language of the `reason` strings the diff below emits. repairSuggestions
  // passes the request's sanitized locale, the same value that picks the
  // German prompt instruction. Anything but "de" is English.
  locale = "en",
} = {}) {
  const rules = normalizeRules(rulesConfig, ecTarget, periodCount, offset);
  const text = reasonText(locale);
  // Server-only module (preship-guard blocks it from the client bundle), so the
  // borrowed-electives switch is readable straight off the server rulesConfig.
  const eligOpts = poolOptionsFrom(rulesConfig, track, profile, rulesConfig?.borrowedElectives);

  // Boundary normalization (planStructure.js's withSpanOverrides) — see
  // validation.js's identical comment. `entries` below carries `course`
  // straight through (dropping the entry's own spanOverride field), and
  // ecInQuarter/legalQuartersForAdd/legalQuartersForMove all read
  // course.span directly, so this has to happen before entries is built. No
  // splitCourseCodes here — honors an already-set entry.spanOverride only,
  // same as the validation.js entry points.
  plan = withSpanOverrides(plan);

  const original = new Map((plan || []).map((p) => [p.course.code, p.assignedQ]));
  let entries = (plan || []).map((p) => ({
    course: p.course,
    q: p.assignedQ,
    displayType: p.displayType || p.course?.displayType || p.course?.type,
  }));

  // Preference order for tiebreaks: what the AI asked for first, then the
  // interest-ranked pool, then catalogue order.
  const rank = new Map();
  const seedCodes = (seedAdds || []).map((a) => (typeof a === "string" ? a : a?.code)).filter(Boolean);
  [...seedCodes, ...preferredCodes].forEach((code, i) => {
    if (!rank.has(code)) rank.set(code, i);
  });
  const rankBase = seedCodes.length + preferredCodes.length;
  rankedPool.forEach((c, i) => {
    const code = c?.code || c;
    if (!rank.has(code)) rank.set(code, rankBase + i);
  });
  const rankOf = (code) => (rank.has(code) ? rank.get(code) : UNRANKED);
  const seedSet = new Set(seedCodes);
  // What to give up first, lowest value first: this batch's own additions
  // before anything the student already had, and within each group the
  // least-preferred course.
  const removalTie = (entry) => (seedSet.has(entry.course.code) ? -2 * UNRANKED : 0) - rankOf(entry.course.code);

  const excluded = new Set(excludeCodes || []);
  const catalogue = (allCourses || []).filter(
    (c) => c && isInElectivePool(c, eligOpts) && !excluded.has(c.code) && !completedCodes.has(c.code)
  );

  // Candidate adds, grouped so each search step only looks at courses that can
  // actually help: a course whose category and column are both already at their
  // ceiling is never worth scoring.
  const addPool = [...catalogue].sort((a, b) => rankOf(a.code) - rankOf(b.code) || a.code.localeCompare(b.code));

  const inPlan = () => new Set(entries.map((e) => e.course.code));

  function addCandidates() {
    const present = inPlan();
    const out = [];
    for (const course of addPool) {
      if (present.has(course.code)) continue;
      if (!(course.prereqs || []).every((req) => present.has(req) || completedCodes.has(req))) continue;
      out.push(course);
    }
    return out;
  }

  // Apply the model's own answer before searching, so the search starts from
  // what the student was offered and only corrects it. Anything unusable (a
  // code that doesn't resolve, a course already planned, a compulsory removal)
  // is skipped here; anything merely unhelpful is left for the search to undo.
  {
    const removeSet = new Set(seedRemoves || []);
    entries = entries.filter((e) => !removeSet.has(e.course.code) || !isRemovable(e, entries, track, profile));
    const catalogueByCode = new Map((allCourses || []).map((c) => [c.code, c]));
    for (const seed of seedAdds || []) {
      const code = typeof seed === "string" ? seed : seed?.code;
      const course = catalogueByCode.get(code);
      if (!course || entries.some((e) => e.course.code === code)) continue;
      if (excluded.has(code) || completedCodes.has(code)) continue;
      if (!isSelectableByStudent(course, eligOpts)) continue;
      // Same prerequisite bar the search itself applies: a prereq must already
      // be in the plan (or passed), not merely scheduled later. Seeding a
      // course the student cannot yet take would smuggle it past the gate.
      const planned = new Set(entries.map((e) => e.course.code));
      if (!(course.prereqs || []).every((req) => planned.has(req) || completedCodes.has(req))) continue;
      const wanted = typeof seed === "object" ? (seed.assignedQ ?? seed.q) : null;
      const legal = legalQuartersForAdd(course, entries, rules, completedCodes);
      if (legal.length === 0) continue;
      const placed =
        wanted != null && legal.includes(wanted)
          ? wanted
          : bestPlacement(entries, course, rules, completedCredits, completedCodes)?.q;
      if (placed == null) continue;
      entries = withAdd(entries, course, placed);
    }
    for (const m of seedMoves || []) {
      const code = typeof m === "string" ? m : m?.code;
      const to = Number(m?.to ?? m?.assignedQ ?? m?.q);
      const entry = entries.find((e) => e.course.code === code);
      if (!entry || !Number.isFinite(to)) continue;
      if (!legalQuartersForMove(entry, entries, rules, completedCodes).includes(to)) continue;
      entries = withMove(entries, code, to);
    }
  }

  // Overload the plan already carried before anything was suggested — see
  // costOf's `overloadBase`. Same baseline for the advice ceiling
  // (`adviceOverBase`): EC the student was already over it by is not this
  // suggestion's doing, so the solver neither pays for it nor tries to claw it
  // back by deleting the student's own courses.
  const baseCost = costOf(
    (plan || []).map((p) => ({ course: p.course, q: p.assignedQ })),
    rules,
    completedCredits
  );
  const baseOverload = baseCost.overload;
  const adviceOverBase = baseCost.softOver;
  const surplusBase = baseCost.surplus;

  let overloadBase = baseOverload;
  let cost = costOf(entries, rules, completedCredits, overloadBase, adviceOverBase, surplusBase);

  // Best-improvement step. `tie` orders equally-good changes: lower wins. The
  // flatter term load only settles a tie that `tie` itself leaves open, so the
  // solver never makes a change for balance alone.
  // Changes are ranked by how much they improve the plan PER EC they spend,
  // not by raw improvement. The total-EC ceiling is a budget, and every bucket
  // floor competes for it: a 5 EC course that closes a category deficit AND an
  // empty column is worth more than a 10 EC course that only closes twice as
  // much of the total-EC gap. Ranking by raw improvement picks the big course
  // first and then has no budget left for the column — the exact dead end that
  // shipped plans still carrying `column_low`.
  function bestStep({ moveOnly = false, removals = "all" } = {}) {
    let best = null;
    const consider = (next, tie, ecSpent) => {
      const c = costOf(next, rules, completedCredits, overloadBase, adviceOverBase, surplusBase);
      const gain = cost.score - c.score;
      if (gain <= 1e-9) return;
      const density = gain / Math.max(1, ecSpent);
      const better =
        !best ||
        density > best.density + 1e-9 ||
        (Math.abs(density - best.density) < 1e-9 &&
          (tie < best.tie || (tie === best.tie && c.spread < best.cost.spread)));
      if (better) best = { next, cost: c, tie, density };
    };

    if (!moveOnly) {
      for (const course of addCandidates()) {
        const placement = bestPlacement(
          entries,
          course,
          rules,
          completedCredits,
          completedCodes,
          overloadBase,
          adviceOverBase,
          surplusBase
        );
        if (placement) consider(withAdd(entries, course, placement.q), rankOf(course.code), course.ec || 0);
      }
      for (const entry of entries) {
        if (removals === "seeded" && !seedSet.has(entry.course.code)) continue;
        if (!isRemovable(entry, entries, track, profile)) continue;
        consider(without(entries, entry.course.code), removalTie(entry), entry.course.ec || 0);
      }
    }
    if (allowMoves) {
      // A move spends no credits, so it is compared on raw improvement.
      for (const entry of entries) {
        for (const q of legalQuartersForMove(entry, entries, rules, completedCodes)) {
          consider(withMove(entries, entry.course.code, q), 0, 0);
        }
      }
    }
    return best;
  }

  // Pass 1 — clear every blocking rule. Adds, removals and re-placements are
  // all on the table, because some deficits are only reachable by trading.
  // Runs while a rule is broken OR while the proposal itself has overloaded a
  // period — the client refuses an add that does that, so an unappliable card
  // is as much a failure as an invalid one.
  for (let step = 0; step < maxSteps && (cost.blocking > 0 || cost.excess > 0); step++) {
    // Trim the proposal before touching the plan. An over-large suggestion must
    // cost the student their own courses only when dropping the suggestion's
    // own excess cannot fix it — otherwise the "you asked for too much" case
    // would be answered by deleting whatever the student had picked, simply
    // because those courses happened to be bigger.
    let best = bestStep({ removals: "seeded" }) || bestStep({ removals: "all" });

    // No single change helps but the plan is still blocked — try a swap. This
    // is the "key skills is 1 EC short and the total is already at the cap"
    // case: neither the add nor the removal improves the score alone, only the
    // pair does.
    if (!best) {
      const candidates = addCandidates();
      // Same give-up order the single-step removals use: this batch's own
      // additions first, then the student's least-preferred courses. The loop
      // takes the first swap that helps, so the order IS the preference.
      const donors = [...entries].sort((a, b) => removalTie(a) - removalTie(b));
      outer: for (const entry of donors) {
        if (!isRemovable(entry, entries, track, profile)) continue;
        const pruned = without(entries, entry.course.code);
        // `candidates` was computed against the plan WITH this donor still in
        // it. Dropping the donor can strip a prerequisite out from under a
        // candidate, so re-check against the pruned plan — otherwise the swap
        // is free to add a course the student cannot yet take, which is exactly
        // what the prerequisite gate exists to prevent.
        const prunedCodes = new Set(pruned.map((e) => e.course.code));
        for (const course of candidates) {
          if (!(course.prereqs || []).every((req) => prunedCodes.has(req) || completedCodes.has(req))) continue;
          const placement = bestPlacement(
            pruned,
            course,
            rules,
            completedCredits,
            completedCodes,
            overloadBase,
            adviceOverBase,
            surplusBase
          );
          if (!placement) continue;
          const next = withAdd(pruned, course, placement.q);
          const c = costOf(next, rules, completedCredits, overloadBase, adviceOverBase, surplusBase);
          if (c.score < cost.score - 1e-9) {
            best = { next, cost: c, tie: rankOf(course.code) };
            break outer;
          }
        }
      }
    }

    if (!best) break;
    entries = best.next;
    cost = best.cost;
  }

  // Pass 2 — relieve overloaded periods using re-placements ONLY. This is
  // advice the student can take without giving anything up, and it is the
  // answer to "all my modules landed in the first two semesters". Removing or
  // swapping courses to flatten the load would be a much bigger intervention
  // than the problem warrants, so it stays out of this pass.
  if (allowMoves) {
    // Pass 2 judges overload in absolute terms: a period over the ceiling is
    // worth relieving whether or not the student put it there.
    overloadBase = 0;
    cost = costOf(entries, rules, completedCredits, overloadBase, adviceOverBase, surplusBase);
    for (let step = 0; step < maxSteps && cost.overload > 0; step++) {
      const best = bestStep({ moveOnly: true });
      if (!best || best.cost.blocking > cost.blocking) break;
      entries = best.next;
      cost = best.cost;
    }
  }

  // ── Diff against the plan we started from ────────────────────────────────
  const finalByCode = new Map(entries.map((e) => [e.course.code, e]));
  const adds = [];
  const removes = [];
  const moves = [];
  for (const [code, entry] of finalByCode) {
    if (!original.has(code)) {
      adds.push({ code, assignedQ: entry.q, reason: addReason(entry.course, rules, text) });
    } else if (original.get(code) !== entry.q) {
      moves.push({ code, from: original.get(code), to: entry.q, reason: text.move });
    }
  }
  for (const [code] of original) {
    if (!finalByCode.has(code)) removes.push({ code, reason: text.remove });
  }

  return { adds, removes, moves, feasible: cost.blocking === 0, cost };
}

/**
 * The advice ceiling is a wall, not a preference: whenever a fully valid plan
 * exists at or below it, that is the plan the student is advised to build.
 *
 * Pass 1 runs the solver with the advice ceiling (adviceMaxOf — TUM: 122)
 * standing in as the HARD ceiling, so every EC above it is a blocking cost the
 * search has to design around: it will swap a bigger module for a smaller one,
 * or re-place courses, rather than advise past it. Pass 2 (the real hard
 * ceiling — TUM: 124) only runs when pass 1 cannot produce a valid plan at all,
 * because advising a plan that clears every rule at 123 EC beats advising one
 * that stays at 122 and cannot be submitted.
 *
 * Skipped entirely when the student's own plan is ALREADY above the advice
 * ceiling — the ceiling binds what the advice adds, not what the student chose
 * by hand, and a tightened pass there would just propose deleting their
 * courses. Same rule `adviceOverBase` applies inside costOf.
 */
export function solvePlan(params = {}) {
  const rules = normalizeRules(params.rulesConfig || {}, params.ecTarget, params.periodCount, params.offset);
  // Boundary normalization (planStructure.js's withSpanOverrides) — see
  // solveOnce's identical comment. Needed independently here: baseEntries/
  // baseTotal below are computed directly against params.plan, not via
  // solveOnce (which re-normalizes its own copy regardless).
  const normalizedPlan = withSpanOverrides(params.plan || []);
  const baseEntries = normalizedPlan.map((p) => ({ course: p.course, q: p.assignedQ }));
  const baseTotal = bucketsOf(baseEntries, rules, params.completedCredits || []).total;

  if (rules.adviceMax < rules.hardMax && baseTotal <= rules.adviceMax) {
    const strict = solveOnce({
      ...params,
      plan: normalizedPlan,
      rulesConfig: { ...(params.rulesConfig || {}), maxTotalECHard: rules.adviceMax },
    });
    if (strict.feasible) return strict;
  }
  return solveOnce({ ...params, plan: normalizedPlan });
}

// Student-facing reasons, one set per locale. The card shows them verbatim
// whenever the solver (not the model) added, dropped or moved a course, and
// the client cannot translate them: the English literals are the markers
// scripts/preship-guard.mjs searches the client bundle for, so they must never
// appear in src/i18n/de.js (planSolver.markers.test.js). Translation therefore
// happens here, server-side. Keep the English values as plain quoted literals.
const REASON_TEXT = {
  en: {
    move: "moved to balance the workload",
    remove: "removed to make room for a required course",
    credits: "needed to reach the required credits",
    category: (label) => `covers the ${label} requirement`,
    column: (label) => `covers the ${label} column`,
  },
  de: {
    move: "verschoben, um die Arbeitsbelastung auszugleichen",
    remove: "entfernt, um Platz für einen Pflichtkurs zu schaffen",
    credits: "nötig, um die erforderlichen EC zu erreichen",
    category: (label) => `deckt die Anforderung ${label} ab`,
    column: (label) => `deckt die Spalte ${label} ab`,
  },
};

function reasonText(locale) {
  return locale === "de" ? REASON_TEXT.de : REASON_TEXT.en;
}

// Short, honest explanation of why the solver picked a course — the bucket it
// fills. Callers may overwrite it with the model's own wording.
function addReason(course, rules, text) {
  const cat = (rules.categoryMinimums || []).find((r) => r.category === course.category);
  if (cat?.label) return text.category(cat.label);
  const col = (rules.moduleColumns || []).find((c) => c.key === columnKeyOf(course, rules.moduleColumns));
  if (col?.label) return text.column(col.label);
  return text.credits;
}

// Plan constraints (headroom per period / category / column, removal
// candidates), the AI EC target, and band trimming of suggestions. Split out
// of validation.js (behaviour-preserving move).

// courseLifecycle.js has no imports of its own, so this cannot create a cycle
// — which is the reason the scan pool below can share the gate with
// coursePool.js without reversing the one-way dependency between the two.
import { isDiscontinued } from "./courseLifecycle.js";
import { pickDeterministicFixCourses } from "./deterministicFix.js";
import {
  adviceMaxOf,
  categoryEcTotal,
  courseModuleColumn,
  ecInQuarter,
  gateTotalEcOf,
  hardMaxOf,
  isCompulsory,
  isCompulsoryEntry,
  moduleColumnEcTotal,
  ppdEcTotal,
  totEcQ,
} from "./ecTotals.js";
import { gateCheckedPeriods, scaledWorkloadBand, withSpanOverrides } from "./planStructure.js";
import { GENERIC_RULES_DEFAULTS } from "./rulesDefaults.js";

/**
 * Compute the structured constraints for the AI coach (Layer 2, HARD
 * CONSTRAINTS). Deterministic — derived from the current plan, the tenant rules
 * and the full course catalogue. Lets the AI suggest only courses that fit
 * (right EC headroom, prereqs already satisfiable).
 *
 * @param {Array}  plan         the active plan variant (array of {course, assignedQ})
 * @param {object} rulesConfig  same shape runValidation accepts
 * @param {Array}  allCourses   the tenant course catalogue (the `C` array)
 * @param {Array}  completedCredits  imported-progress reader — passed-but-not-in-plan
 *                                    catalogue courses (see categoryEcTotal's doc comment)
 * @param {Set}    completedCodes    imported-progress reader — completedInPlanCodes ∪
 *                                    completedCredits' codes (see getConflicts' doc comment)
 * @param {object} [poolOpts]   candidate-pool options from src/lib/coursePool.js's
 *                              poolOptionsFrom. Optional and trailing so no existing
 *                              caller changes. Only `electivesWithUnmetPrereqs` reads it,
 *                              and only to widen the scan to borrowed courses — see the
 *                              comment there for why that list is NOT cosmetic.
 */
export function computePlanConstraints(
  plan,
  rulesConfig = {},
  allCourses = [],
  completedCredits = [],
  completedCodes = new Set(),
  periodCount = 4,
  poolOpts = null
) {
  // See runValidation's identical boundary-normalization comment.
  const safePlan = withSpanOverrides(Array.isArray(plan) ? plan : []);
  const {
    minTotalEC = 60,
    maxTotalEC = 65,
    maxTotalECHard = null,
    maxTotalECAdvice = null,
    ppdMin = null,
    ppdMax = null,
    expectedCompulsoryCodes = [],
    categoryMinimums = [],
    moduleColumns = [],
  } = rulesConfig;
  const { overload: overloadEC, underload: underloadEC } = scaledWorkloadBand(rulesConfig, periodCount);

  const ecPerQuarter = Array.from({ length: periodCount }, (_, i) => i + 1).map((q) => ({
    quarter: q,
    ec: totEcQ(safePlan, q),
  }));
  const checked = ecPerQuarter.slice(0, gateCheckedPeriods(rulesConfig, periodCount));
  const totalEC = checked.reduce((s, q) => s + q.ec, 0);
  // Same hard ceiling runValidation's total_ec_high gate uses — the soft max
  // (maxTotalEC) is advisory, the hard max is what blocks the plan.
  const hardMax = hardMaxOf({ maxTotalECHard, maxTotalEC });
  // Advice-side ceiling (adviceMaxOf) — never blocks anything here, it only
  // travels to computeEcTarget and the prompt prose so the AI stops short of
  // the hard cap. Equals hardMax when the tenant configures no advice value.
  const adviceMax = adviceMaxOf({ maxTotalECAdvice, maxTotalECHard, maxTotalEC });
  // runValidation's total_ec_low/high gate counts the FULL EC of every course
  // whose start quarter is inside the checked range (span spill included) —
  // same gateTotalEcOf basis, so ecOverHardMax can never disagree with the
  // blocking finding on a y1Only plan with span courses.
  const maxCheckedQ = gateCheckedPeriods(rulesConfig, periodCount);
  // Full rulesConfig, not `{ y1Only }`: gateTotalEcOf subtracts EC above a
  // module column's max (they do not count), and needs moduleColumns for it.
  const gateTotalEC = gateTotalEcOf(safePlan, rulesConfig, completedCredits, periodCount);
  const ppdEC = ppdEcTotal(safePlan, completedCredits, periodCount);

  const planCodes = new Set(safePlan.map((p) => p.course.code));
  const missingCompulsory = expectedCompulsoryCodes.filter((c) => !planCodes.has(c));

  const quarterHeadroom = ecPerQuarter.map((q) => ({
    quarter: q.quarter,
    ec: Math.round(q.ec * 10) / 10,
    headroomTo19: Math.max(0, overloadEC - q.ec),
    overBy: Math.max(0, Math.round((q.ec - overloadEC) * 10) / 10),
    belowMin: q.ec > 0 && q.ec < underloadEC,
  }));

  // This list is NOT advisory: three consumers treat it as a hard constraint —
  // agentTools.js's blockedElectiveCodes ("do not suggest these" in the tool
  // description), assembleContext.js's rendered-pool filter, and
  // pickDeterministicFixCourses below, which repairSuggestions and the client
  // fallback both use. A course missing from this scan is one the model is
  // never warned about, suggests, and then has dropped downstream — which
  // surfaces to the student as a degraded 422.
  //
  // The membership test is deliberately the same one as coursePool.js's
  // isInRankingPool (type axis only, compulsory-for-me excluded). It is
  // written out here rather than imported to keep the dependency one-way:
  // coursePool.js imports this module. coursePool.test.js pins the two
  // against each other so they cannot drift.
  const borrowedElectives = poolOpts?.borrowedElectives === true;
  // The !isDiscontinued term mirrors the one isInRankingPool gained with
  // migration 0039. Without it a course the university has retired is listed
  // as an elective with unmet prerequisites and burns a line of the model's
  // "do not suggest these" list describing something it was never offered.
  const inScanPool = (c) =>
    !isDiscontinued(c) &&
    (borrowedElectives ? !isCompulsory(c, poolOpts.trackCode, poolOpts.profileCode) : c.type === "elective");
  const electivesWithUnmetPrereqs = (allCourses || [])
    .filter((c) => inScanPool(c) && !planCodes.has(c.code) && !completedCodes.has(c.code))
    .map((c) => ({
      code: c.code,
      unmetPrereqs: (c.prereqs || []).filter((req) => !planCodes.has(req) && !completedCodes.has(req)),
    }))
    .filter((e) => e.unmetPrereqs.length > 0);

  // Shared headroom-entry builder for the per-bucket EC minimum/maximum
  // tracking below: `identityFor` supplies the bucket's identity fields
  // (category vs key/n + label), `ecTotalFn` its EC total in the plan; the
  // min/max/deficit arithmetic is identical for both bucket kinds.
  const buildHeadroom = (rules, ecTotalFn, identityFor) =>
    (rules || []).map((rule) => {
      const ec = ecTotalFn(rule);
      return {
        ...identityFor(rule),
        ec: Math.round(ec * 10) / 10,
        min: rule.min ?? null,
        max: rule.max ?? null,
        ecRemainingToMin: rule.min != null ? Math.max(0, Math.round((rule.min - ec) * 10) / 10) : 0,
        ecOverMax: rule.max != null ? Math.max(0, Math.round((ec - rule.max) * 10) / 10) : 0,
      };
    });

  const categoryHeadroom = buildHeadroom(
    categoryMinimums,
    (rule) => categoryEcTotal(safePlan, rule.category, completedCredits, periodCount),
    (rule) => ({ category: rule.category, label: rule.label || rule.category })
  );

  // SPO Appendix-1 module-column headroom — same shape as categoryHeadroom,
  // but per elective column (rulesConfig.moduleColumns, e.g. TUM's 7 track
  // pillars). Empty for generic tenants with no columns configured. Without
  // this, column_low findings (runValidation §4c) are invisible to the whole
  // planning-context pipeline: the aggregate EC band can be met while a
  // specific column stays under its own minimum.
  const columnHeadroom = buildHeadroom(
    moduleColumns,
    (col) => moduleColumnEcTotal(safePlan, col.key, moduleColumns, completedCredits, periodCount),
    (col) => ({ key: col.key, n: col.n ?? null, label: col.label || col.key })
  );

  // Non-compulsory plan entries the AI is allowed to suggest removing when a
  // quarter or category is over its limit (see isCompulsoryEntry above) —
  // core/profile-locked courses are never offered up for removal. Each
  // candidate is annotated with the cross-constraint checks a "surgical"
  // removal needs: does taking it out break a prerequisite chain for another
  // course still in the plan, or silently drop a *different* category below
  // its own minimum while fixing this one? `safeToRemove` is false if any of
  // those trip — see computeRemovalPlan below, which is the only thing that
  // should ever surface a removal suggestion.
  //
  // `dropsTotalBelowMin` is reported but deliberately NOT part of
  // `safeToRemove`. A plan normally sits at or just above the minimum total,
  // so removing ANY course dips below it on its own — folding it in made every
  // candidate unsafe and the AI was told nothing was removable. Such a removal
  // is a swap instead: it must be paired with an add that restores the total
  // (removalNeedsSwap / findSwapBlockingFindings in validation.js decide it).
  const removableEntries = safePlan
    .filter((p) => !isCompulsoryEntry(p))
    .map((p) => {
      const ec = p.course.ec || 0;
      const contributionToChecked = checked.reduce((s, q) => s + ecInQuarter(p.course, p.assignedQ, q.quarter), 0);
      const catRule = categoryHeadroom.find((c) => c.category === p.course.category);
      const dropsCategoryBelowMin = !!(catRule && catRule.min != null && catRule.ec - ec < catRule.min);
      const colKey = courseModuleColumn(p.course, moduleColumns)?.key ?? null;
      const colRule = colKey != null ? columnHeadroom.find((c) => c.key === colKey) : null;
      const dropsColumnBelowMin = !!(colRule && colRule.min != null && colRule.ec - ec < colRule.min);
      // Full EC on the total_ec gate basis (see gateTotalEC above): what the
      // blocking-finding total actually drops by if this entry is removed.
      const gateEc = p.assignedQ <= maxCheckedQ ? ec : 0;
      const dropsTotalBelowMin = gateTotalEC - gateEc < minTotalEC;
      const prereqForInPlan = safePlan
        .filter((q) => q.course.code !== p.course.code && (q.course.prereqs || []).includes(p.course.code))
        .map((q) => q.course.code);
      return {
        code: p.course.code,
        name: p.course.name || p.course.code,
        tags: p.course.tags || [],
        ec,
        ecInAssignedQ: Math.round(ecInQuarter(p.course, p.assignedQ, p.assignedQ) * 10) / 10,
        contributionToChecked: Math.round(contributionToChecked * 10) / 10,
        gateEc,
        quarter: p.assignedQ,
        category: p.course.category || null,
        column: colKey,
        prereqForInPlan,
        dropsCategoryBelowMin,
        dropsColumnBelowMin,
        dropsTotalBelowMin,
        safeToRemove: prereqForInPlan.length === 0 && !dropsCategoryBelowMin && !dropsColumnBelowMin,
      };
    });

  return {
    totalEC: Math.round(totalEC * 10) / 10,
    targetTotal: { min: minTotalEC, max: maxTotalEC, hardMax, adviceMax },
    ecRemainingToMin: Math.max(0, Math.round((minTotalEC - gateTotalEC) * 10) / 10),
    ecRemainingToMax: Math.max(0, Math.round((maxTotalEC - gateTotalEC) * 10) / 10),
    gateTotalEC: Math.round(gateTotalEC * 10) / 10,
    ecOverHardMax: Math.max(0, Math.round((gateTotalEC - hardMax) * 10) / 10),
    ppdEC: Math.round(ppdEC * 10) / 10,
    ppdTarget: ppdMin !== null || ppdMax !== null ? { min: ppdMin, max: ppdMax } : null,
    missingCompulsory,
    quarterHeadroom,
    categoryHeadroom,
    columnHeadroom,
    electivesWithUnmetPrereqs,
    removableEntries,
  };
}

/**
 * Converts an EC deficit into a target band `[n, n+buffer]` for how much EC
 * the AI's suggested courses should sum to — replaces a fixed course count
 * (which over/under-shoots depending on course size) with the actual amount
 * of EC still needed, plus a small buffer.
 *
 * @param {object} hc  computePlanConstraints() result for the plan
 * @param {object} [opts]
 * @param {string[]} [opts.targetCategories] when set, use the summed deficit of
 *                                          just these categories (from
 *                                          hc.categoryHeadroom) instead of the
 *                                          overall ecRemainingToMin
 * @param {number}   [opts.overrideMin]     use this EC figure as `n` directly
 *                                          (e.g. TUM's ad hoc Sem-3 deficit,
 *                                          which isn't in categoryMinimums)
 * @param {number}   [opts.buffer=8]
 * @returns {{min: number, max: number}}
 *
 * The band is capped at the plan's remaining headroom to the ADVISORY total-EC
 * ceiling (adviceMaxOf — the hard maximum unless the tenant sets a lower
 * maxTotalECAdvice). Without that cap the widened floor (computeSuggestionFloorDeficit
 * sums per-period/category/column deficits, which can far exceed the total-EC
 * gap) routinely produced an unsatisfiable instruction: a TU Delft plan at
 * 54/65 EC with three light quarters was told "add courses whose combined EC
 * totals between 20 and 28 EC", so ANY compliant answer breached the 65 EC hard
 * maximum and earned a blocking `total_ec_high` finding. Observed live — the
 * model complied, landed at 72 EC, and the deterministic repair then had to trim
 * its own suggestion back. Capping here rather than at each call site keeps the
 * client hook (src/hooks/usePlanAI.js) and both server prompts consistent, since
 * every band in the product funnels through this one function.
 */
// Which quarters still need more EC — including a still-empty quarter (0 EC
// is very much "below the floor"). NOT the same as computePlanConstraints'
// quarterHeadroom.belowMin (which requires ec > 0 and is used for the
// workload_underload *warning*, a different, deliberately less eager, concern).
//
// Single source of truth for the period narrowing on BOTH sides: the server
// applies it to `availableElectives` and to the agent's search_courses tool
// (api/_lib/assembleContext.js re-exports this; agentTools.js reads it via
// agentCtx.lightQuarters), and the client scopes its own elective pool with it
// (src/lib/suggestionRequest.js). The client used to hand-roll a second copy
// from raw totEcQ sums, which could drift from this one silently.
export function computeLightQuarters(constraints, rulesConfig) {
  const aiH = { ...GENERIC_RULES_DEFAULTS.aiHeuristics, ...(rulesConfig?.aiHeuristics || {}) };
  const quarters = constraints?.quarterHeadroom || [];
  if (aiH.targetPeriod) {
    const q = quarters.find((qq) => qq.quarter === aiH.targetPeriod);
    return q && q.ec < aiH.targetPeriodFloorEc ? [aiH.targetPeriod] : [];
  }
  return quarters.filter((q) => q.ec < aiH.defaultPeriodEc).map((q) => q.quarter);
}

export function computeEcTarget(hc, opts = {}) {
  const { targetCategories = [], overrideMin, buffer = 8 } = opts;
  let min = overrideMin != null ? overrideMin : hc?.ecRemainingToMin || 0;
  if (overrideMin == null && targetCategories.length > 0 && Array.isArray(hc?.categoryHeadroom)) {
    const sum = hc.categoryHeadroom
      .filter((c) => targetCategories.includes(c.category))
      .reduce((s, c) => s + (c.ecRemainingToMin || 0), 0);
    if (sum > 0) min = sum;
  }
  min = Math.max(0, Math.round(min * 10) / 10);
  let max = Math.round((min + buffer) * 10) / 10;
  // Headroom to the ceiling the ADVICE side plans to (adviceMaxOf — TUM: 122,
  // below the 124 EC the submission gate still accepts), on the same gate basis
  // runValidation's total_ec_high check uses. Falls back to the hard ceiling
  // when the tenant configures no advice value, or on older/partial hc objects.
  const ceiling = hc?.targetTotal?.adviceMax ?? hc?.targetTotal?.hardMax;
  const gateTotal = hc?.gateTotalEC;
  if (Number.isFinite(ceiling) && Number.isFinite(gateTotal)) {
    const headroom = Math.max(0, Math.round((ceiling - gateTotal) * 10) / 10);
    max = Math.min(max, headroom);
    min = Math.min(min, max);
  }
  return { min, max };
}

// True when the plan has no EC room left under the advice ceiling (ecTarget.max
// from computeEcTarget is 0) and nothing is over a limit. An add-only AI call
// can then only end in total_ec_high (TUM pilot: 14 such 422s from one student
// at 123/122 EC), so callers answer locally instead. Anything over a limit is
// left to the removal machinery, which does have something to suggest.
export function isAtEcCeiling(hc, ecTarget) {
  if (!hc || !ecTarget) return false;
  if ((hc.ecOverHardMax || 0) > 0) return false;
  if ((hc.quarterHeadroom || []).some((q) => q.overBy > 0)) return false;
  if ((hc.categoryHeadroom || []).some((c) => c.ecOverMax > 0)) return false;
  return ecTarget.max <= 0;
}

/**
 * The EC-floor-widening formula shared by the server prompt assembly
 * (api/_lib/assembleContext.js's computeSuggestionEcTarget) and the client
 * hook (src/hooks/usePlanAI.js's `_overrideMin`) — single source of truth,
 * replacing two hand-rolled copies that were synced only by comments.
 *
 * Whole-plan `ecRemainingToMin` can be 0 while one specific bucket is still
 * deficient: a quarter below its floor (aggregate met by the other quarters),
 * a category below its minimum, or an SPO module column below its minimum.
 * Widen the suggestion floor to whichever deficit is largest so the suggested
 * set always carries enough EC to close every bucket.
 *
 * Per-quarter floors: `aiHeuristics.targetPeriod` (e.g. TUM: Sem 3 only)
 * narrows the check to a single period with its own floor
 * (`targetPeriodFloorEc`); otherwise every quarter is checked against
 * `quarterUnderloadEC`/`defaultPeriodEc`.
 *
 * @param {object} hc  computePlanConstraints() result for the plan
 * @param {object} [rulesConfig]  tenant rules (for quarterUnderloadEC + aiHeuristics)
 * @param {object} [opts]
 * @param {string[]} [opts.targetCategories]  category-scoped fix flow — the
 *                     scoped deficit is computeEcTarget's job, so no widening
 *                     here (returns undefined)
 * @param {number}   [opts.overrideMin]  caller-supplied floor, passed through
 *                     untouched when set
 * @returns {number|undefined} the widened floor, or undefined when nothing
 *                     applies (lets computeEcTarget fall back to its own logic)
 */
export function computeSuggestionFloorDeficit(hc, rulesConfig = {}, opts = {}) {
  const { targetCategories = [], overrideMin } = opts;
  if (overrideMin != null) return overrideMin;
  if (targetCategories.length > 0) return undefined;
  const aiH = { ...GENERIC_RULES_DEFAULTS.aiHeuristics, ...(rulesConfig?.aiHeuristics || {}) };
  const quarterFloorFor = (quarter) => {
    if (aiH.targetPeriod) return quarter === aiH.targetPeriod ? aiH.targetPeriodFloorEc : 0;
    return rulesConfig?.quarterUnderloadEC || aiH.defaultPeriodEc;
  };
  const quarterDeficit = (hc?.quarterHeadroom || []).reduce(
    (acc, q) => acc + Math.max(0, quarterFloorFor(q.quarter) - q.ec),
    0
  );
  const categoryDeficit = (hc?.categoryHeadroom || []).reduce((acc, c) => acc + (c.ecRemainingToMin || 0), 0);
  const columnDeficit = (hc?.columnHeadroom || []).reduce((acc, c) => acc + (c.ecRemainingToMin || 0), 0);
  return Math.max(hc?.ecRemainingToMin || 0, quarterDeficit, categoryDeficit, columnDeficit) || undefined;
}

/**
 * Per-category EC targets derived from `hc.categoryHeadroom`, for balancing
 * suggestions across categories instead of only tracking one aggregate band.
 * `ecRemainingToMax` is `null` when the category has no ceiling (most TUM
 * categories only define a `min`) — those categories can absorb overflow once
 * every deficient category's `ecRemainingToMin` is met.
 *
 * @param {object} hc  computePlanConstraints() result for the plan
 * @returns {{category: string, label: string, ecRemainingToMin: number, ecRemainingToMax: number|null}[]}
 */
export function computeCategoryTargets(hc) {
  return (hc?.categoryHeadroom || []).map((c) => ({
    category: c.category,
    label: c.label,
    ecRemainingToMin: c.ecRemainingToMin || 0,
    ecRemainingToMax: c.max != null ? Math.max(0, Math.round((c.max - c.ec) * 10) / 10) : null,
  }));
}

/**
 * Enforce each category's hard EC ceiling against a set of AI suggestions,
 * independent of the sibling-category balancing usePlanAI.js's _reconcileEcBand
 * does with `ecRemainingToMin`. A category that has already met its minimum
 * (`ecRemainingToMin` drops to 0) is invisible to that min-based balancing —
 * so without this, a category with min===max (e.g. TUM forschungspraxis,
 * exactly one 11-EC research practice required) can silently double its EC by
 * adding a second course once the first satisfies the bucket. This trims the
 * lowest-priority (last) suggestion(s) from any category whose *new*
 * suggestions alone exceed `ecRemainingToMax` (the room left in that
 * category), regardless of whether any sibling category is still deficient.
 *
 * @param {{course: object}[]} sugs             suggestions, ordered highest-priority first
 * @param {{category: string, ecRemainingToMax: number|null}[]} categoryTargets
 * @returns {{course: object}[]} a new array with over-cap entries removed
 */
export function trimOverCapSuggestions(sugs, categoryTargets) {
  const result = sugs.slice();
  (categoryTargets || []).forEach((catT) => {
    if (catT.ecRemainingToMax == null) return;
    for (;;) {
      const sumNow = result.reduce((s, x) => (x.course.category === catT.category ? s + (x.course.ec || 0) : s), 0);
      if (sumNow <= catT.ecRemainingToMax) break;
      let dropIdx = -1;
      for (let i = result.length - 1; i >= 0; i--) {
        if (result[i].course.category === catT.category) {
          dropIdx = i;
          break;
        }
      }
      if (dropIdx === -1) break;
      result.splice(dropIdx, 1);
    }
  });
  return result;
}

/**
 * Category-aware trim step for reconcileToBand: repeatedly drops the
 * lowest-priority (last) suggestion until `sum <= ecTarget.max`, but never
 * drops an entry whose category would fall below that category's own EC
 * minimum (`hc.categoryHeadroom[].min`, checked against the category's
 * baseline plan EC plus whatever of `sugs` remains in it) while a *sibling*
 * category still has slack above its own minimum to give up instead.
 * Categories with no configured minimum (or no `categoryHeadroom` entry at
 * all, e.g. TU Delft's ppd-only/no-category tenants) have unlimited slack, so
 * behaviour there is identical to the old category-blind pop loop.
 *
 * Falls back to trimming from whichever category has the least-negative
 * slack when every remaining entry would violate some category's minimum —
 * the EC ceiling in `ecTarget.max` must still be respected.
 *
 * @param {{course: object}[]} sugs
 * @param {object} hc  computePlanConstraints() result (for categoryHeadroom baselines)
 * @param {{min:number,max:number}} ecTarget
 * @returns {{course: object}[]} new array, trimmed to respect ecTarget.max
 */
function trimToBandCategoryAware(sugs, hc, ecTarget) {
  const result = sugs.slice();
  const catMin = new Map();
  (hc?.categoryHeadroom || []).forEach((c) => {
    catMin.set(c.category, { min: c.min ?? null, baseEc: c.ec || 0 });
  });
  let sum = result.reduce((s, x) => s + (x.course.ec || 0), 0);

  while (result.length > 1 && sum > ecTarget.max) {
    const catSums = {};
    result.forEach((s) => {
      const cat = s.course.category;
      catSums[cat] = (catSums[cat] || 0) + (s.course.ec || 0);
    });
    const catSlack = {};
    Object.keys(catSums).forEach((cat) => {
      const info = catMin.get(cat);
      catSlack[cat] = !info || info.min == null ? Infinity : info.baseEc + catSums[cat] - info.min;
    });
    // Candidates whose removal keeps their category at/above its minimum
    // (or the category has no minimum at all).
    const safe = [];
    result.forEach((s, i) => {
      const cat = s.course.category;
      const slack = catSlack[cat];
      const ec = s.course.ec || 0;
      if (slack === Infinity || slack - ec >= 0) safe.push(i);
    });
    const candidates = safe.length > 0 ? safe : result.map((_, i) => i);
    // Prefer the category with the most slack (biggest cushion above its
    // minimum); among ties, prefer the lowest-priority (latest) entry.
    let bestIdx = candidates[0];
    let bestSlack = catSlack[result[bestIdx].course.category];
    for (const i of candidates) {
      const s = catSlack[result[i].course.category];
      const sNorm = s === Infinity ? Number.MAX_SAFE_INTEGER : s;
      const bestNorm = bestSlack === Infinity ? Number.MAX_SAFE_INTEGER : bestSlack;
      if (sNorm > bestNorm || (sNorm === bestNorm && i > bestIdx)) {
        bestIdx = i;
        bestSlack = s;
      }
    }
    sum -= result[bestIdx].course.ec || 0;
    result.splice(bestIdx, 1);
  }
  return result;
}

/**
 * Reconciles a set of AI-suggested add courses against the EC band and
 * per-category minimums for the current plan — extracted from usePlanAI.js's
 * `_reconcileEcBand` so it's a pure, testable function shared by the initial
 * suggestion pipeline and any later re-reconciliation pass (e.g. after a
 * single card is accepted and the plan/targets shift).
 *
 * Three passes, in order:
 *   1. Category swap: for every category over its own `ecRemainingToMin`
 *      while a sibling is still under, swap its lowest-priority entry for a
 *      pick scoped to the deficient sibling (via `pickDeterministicFixCourses`
 *      against `opts.pool`); also enforces each category's hard ceiling via
 *      `trimOverCapSuggestions`.
 *   2. Top-up: if the total is under `opts.ecTarget.min`, add more picks from
 *      `opts.pool`.
 *   3. Trim: if the total is over `opts.ecTarget.max`, drop entries via
 *      `trimToBandCategoryAware` (category-aware — see above), never
 *      preferring a category-minimum violation over trimming a sibling with
 *      slack.
 *
 * @param {{course: object, reason?: string}[]} sugs  AI-suggested add courses
 * @param {object} hc  computePlanConstraints() result for the (possibly
 *                      updated) plan these suggestions are being reconciled
 *                      against
 * @param {object} [opts]
 * @param {{min:number,max:number}} [opts.ecTarget]        EC band to land in
 * @param {{category:string,label:string,ecRemainingToMin:number,ecRemainingToMax:number|null}[]} [opts.categoryTargets]
 *                                                          per-category targets (computeCategoryTargets)
 * @param {Array} [opts.pool]           elective pool to top up / swap from (e.g. avFiltered)
 * @param {number[]} [opts.lightQNums]  quarters needing more EC (ranking hint for pool picks)
 * @param {string[]} [opts.targetCategories] deficient category codes (ranking hint for pool picks)
 * @returns {{course: object, reason?: string}[]} adjusted suggestions array
 */
export function reconcileToBand(sugs, hc, opts = {}) {
  const {
    ecTarget = { min: 0, max: Infinity },
    categoryTargets = [],
    pool = [],
    lightQNums = [],
    targetCategories = [],
    // Forwarded to pickDeterministicFixCourses below. Without these the two
    // internal top-up/swap paths rank candidates under autumn numbering while
    // the caller ranks under the student's own — the `offset` opt was accepted
    // and then dropped, which is worse than not accepting it.
    periodCount = 4,
    offset = 0,
  } = opts;
  let out = sugs.slice();

  if (categoryTargets.length > 0) {
    out = trimOverCapSuggestions(out, categoryTargets);

    const catSums = {};
    out.forEach((s) => {
      const cat = s.course.category;
      catSums[cat] = (catSums[cat] || 0) + (s.course.ec || 0);
    });
    const deficient = categoryTargets.filter((c) => c.ecRemainingToMin > (catSums[c.category] || 0));
    const overfilled = categoryTargets.filter(
      (c) => c.ecRemainingToMin > 0 && (catSums[c.category] || 0) > c.ecRemainingToMin
    );
    overfilled.forEach((overCat) => {
      while (
        deficient.some((d) => d.ecRemainingToMin > (catSums[d.category] || 0)) &&
        (catSums[overCat.category] || 0) > overCat.ecRemainingToMin
      ) {
        let idx = -1;
        for (let i = out.length - 1; i >= 0; i--) {
          if (out[i].course.category === overCat.category) {
            idx = i;
            break;
          }
        }
        if (idx === -1) break;
        const removed = out[idx];
        const have2 = new Set(out.map((s) => s.course.code));
        const need = deficient.find((d) => d.ecRemainingToMin > (catSums[d.category] || 0));
        const swapIn = pickDeterministicFixCourses(
          pool.filter((c) => !have2.has(c.code) && c.category === need.category),
          hc,
          {
            lightQNums,
            ecTarget: {
              min: need.ecRemainingToMin - (catSums[need.category] || 0),
              max: need.ecRemainingToMin - (catSums[need.category] || 0) + 8,
            },
            periodCount,
            offset,
          }
        );
        // Only remove the over-cap entry once we have a replacement. An empty
        // sibling pool must not leave the band short with nothing swapped in.
        if (swapIn.length === 0) break;
        out.splice(idx, 1);
        catSums[overCat.category] -= removed.course.ec || 0;
        swapIn.forEach((c) => {
          out.push({ course: c, reason: `Added to satisfy ${need.label}` });
          catSums[c.category] = (catSums[c.category] || 0) + (c.ec || 0);
        });
      }
    });
  }

  let sum = out.reduce((s, x) => s + (x.course.ec || 0), 0);
  if (sum < ecTarget.min && pool.length > 0) {
    const have = new Set(out.map((s) => s.course.code));
    const topUp = pickDeterministicFixCourses(
      pool.filter((c) => !have.has(c.code)),
      hc,
      {
        lightQNums,
        targetCategories,
        ecTarget: { min: ecTarget.min - sum, max: ecTarget.max },
        categoryTargets,
        periodCount,
        offset,
      }
    );
    topUp.forEach((c) => {
      out.push({ course: c, reason: "Added to reach the required EC" });
      sum += c.ec || 0;
    });
  }

  out = trimToBandCategoryAware(out, hc, ecTarget);
  return out;
}

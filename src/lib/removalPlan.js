// Which plan entries to remove, and in what order, when a plan is over a
// quarter / category / total ceiling. Split out of validation.js
// (behaviour-preserving move). Imports runValidation, so validation.js must NOT
// re-export anything from here — that would be an import cycle.

import { tokenizeInterests } from "./lexicon.js";
import { runValidation } from "./validation.js";

/**
 * Turns `hc.removableEntries` (already safety-annotated by
 * computePlanConstraints) into a concrete, surgical removal plan: for every
 * overloaded quarter or over-max category, the *fewest* EC of the *least
 * interest-aligned* safe courses needed to clear the deficit — never a course
 * that would break a prerequisite chain or drop a sibling category/the total
 * below its own minimum (those are excluded via `safeToRemove`, but still
 * surfaced as off-limits candidates with a reason, so the AI prompt can
 * explain why they're not offered). A candidate whose removal takes the plan
 * TOTAL below the minimum is safe but `needsSwap`: the prompt offers it only
 * paired with an add, and it is never a deterministic (unpaired) removal.
 *
 * This is the single source of truth for "what to remove" — both prompt
 * builders (src/App.jsx, api/_lib/assembleContext.js) render its `scopes`,
 * and src/App.jsx's deterministic fallback picks straight from
 * `deterministicRemovals` when the model returns nothing usable — mirroring
 * how computeEcTarget/pickDeterministicFixCourses split "what's needed" from
 * "what to pick" for the add path.
 *
 * @param {object} hc  computePlanConstraints() result for the plan
 * @param {object} [opts]
 * @param {string[]} [opts.interestKeywords] student's ambitions/skills keywords
 *                                          (e.g. api/_lib/keywords.js's
 *                                          extractKeywords server-side, or the
 *                                          local _tokenize output client-side)
 * @param {Array}  [opts.plan]        the live plan — when given (with
 *                                    opts.rulesConfig) the total-over scope
 *                                    verifies its picks with runValidation and
 *                                    re-picks if a removal would introduce a
 *                                    new blocking finding
 * @param {object} [opts.rulesConfig] same shape runValidation accepts
 * @returns {{scopes: Array<{kind:"quarter"|"category"|"total", id:number|string,
 *   label:string, ecToRemove:number, candidates:Array<{code:string,ec:number,
 *   alignmentScore:number,safe:boolean,needsSwap:boolean,reason:string}>}>,
 *   deterministicRemovals: Array<{code:string,ec:number,reason:string,scope:string}>}}
 */
export function computeRemovalPlan(hc, opts = {}) {
  const interestKeywords = new Set((opts.interestKeywords || []).map((k) => k.toLowerCase()));
  const removable = hc?.removableEntries || [];

  function rank(entries) {
    return entries
      .map((e) => {
        const tokens = new Set([...tokenizeInterests(e.name), ...(e.tags || []).map((t) => String(t).toLowerCase())]);
        let alignmentScore = 0;
        for (const t of tokens) if (interestKeywords.has(t)) alignmentScore++;
        const reason = e.safeToRemove
          ? undefined
          : e.prereqForInPlan.length > 0
            ? `keep: prerequisite for ${e.prereqForInPlan.join(", ")}`
            : e.dropsCategoryBelowMin
              ? "keep: removing it would drop its category below the minimum"
              : "keep: removing it would drop its module column below the minimum";
        // A removal that takes the plan total below the minimum is still
        // offered, but only as a swap: paired with an add that restores the
        // total (see computePlanConstraints' dropsTotalBelowMin comment).
        const needsSwap = !!e.dropsTotalBelowMin;
        return { code: e.code, ec: e.ec, alignmentScore, safe: e.safeToRemove, needsSwap, reason, _entry: e };
      })
      .sort((a, b) => a.alignmentScore - b.alignmentScore || b.ec - a.ec || a.code.localeCompare(b.code));
  }

  function pickMinimal(candidates, ecToRemove, ecOf) {
    const picks = [];
    let sum = 0;
    for (const c of candidates) {
      // Deterministic removals are applied unpaired, so a swap-only candidate
      // would leave the plan short of the minimum total — never pick one here.
      if (!c.safe || c.needsSwap) continue;
      if (sum >= ecToRemove) break;
      picks.push(c);
      sum += ecOf(c);
    }
    return picks;
  }

  const scopes = [];
  const deterministicRemovals = [];
  const pickedCodes = new Set();

  (hc?.quarterHeadroom || [])
    .filter((q) => q.overBy > 0)
    .forEach((q) => {
      const candidates = rank(removable.filter((e) => e.quarter === q.quarter));
      const picks = pickMinimal(candidates, q.overBy, (c) => c._entry.ecInAssignedQ);
      scopes.push({
        kind: "quarter",
        id: q.quarter,
        label: `Q${q.quarter}`,
        ecToRemove: q.overBy,
        candidates: candidates.map(({ _entry, ...c }) => c),
      });
      picks.forEach((c) => {
        if (pickedCodes.has(c.code)) return;
        pickedCodes.add(c.code);
        deterministicRemovals.push({
          code: c.code,
          ec: c.ec,
          reason: "Over the per-quarter EC ceiling",
          scope: `quarter:${q.quarter}`,
        });
      });
    });

  (hc?.categoryHeadroom || [])
    .filter((c) => c.ecOverMax > 0)
    .forEach((cat) => {
      const candidates = rank(removable.filter((e) => e.category === cat.category));
      const picks = pickMinimal(candidates, cat.ecOverMax, (c) => c.ec);
      scopes.push({
        kind: "category",
        id: cat.category,
        label: cat.label,
        ecToRemove: cat.ecOverMax,
        candidates: candidates.map(({ _entry, ...c }) => c),
      });
      picks.forEach((c) => {
        if (pickedCodes.has(c.code)) return;
        pickedCodes.add(c.code);
        deterministicRemovals.push({
          code: c.code,
          ec: c.ec,
          reason: `Over the ${cat.label} maximum`,
          scope: `category:${cat.category}`,
        });
      });
    });

  // ── Whole-plan total over the hard max (total_ec_high) ──────────────────
  // MUST run last: EC already freed by the quarter/category scopes above is
  // credited against the overshoot, and pickedCodes prevents double-removal.
  const r1 = (x) => Math.round(x * 10) / 10;
  const ecOverHardMax = hc?.ecOverHardMax || 0;
  if (ecOverHardMax > 0) {
    // Gate basis (see computePlanConstraints' gateTotalEC): the EC that
    // runValidation's total_ec_low/high finding actually moves by when this
    // entry leaves the plan — falls back for hand-built hc objects in tests.
    const checkedEcOf = (e) => e.gateEc ?? e.contributionToChecked ?? e.ec;
    const alreadyRemovedEc = removable.filter((e) => pickedCodes.has(e.code)).reduce((s, e) => s + checkedEcOf(e), 0);
    const overshoot = r1(ecOverHardMax - alreadyRemovedEc);
    const minTotal = hc?.targetTotal?.min ?? 0;
    // Upper bound on removable EC — never let the total drop below the minimum.
    const slack = r1((hc?.gateTotalEC ?? hc?.totalEC ?? 0) - alreadyRemovedEc - minTotal);
    const candidates = rank(removable.filter((e) => !pickedCodes.has(e.code)));

    // Greedy within the [overshoot, slack] band with CUMULATIVE per-category /
    // per-column tracking: the per-entry dropsCategoryBelowMin/dropsColumnBelowMin
    // flags only cover the first removal per bucket. Oversized candidates are
    // skipped (not stopped at) so discrete EC sizes still converge.
    const pickWithinBand = (excluded) => {
      const picks = [];
      const removedInCat = new Map();
      const removedInCol = new Map();
      let removed = 0;
      for (const c of candidates) {
        if (removed >= overshoot) break;
        // needsSwap too: an unpaired removal must never cost the minimum total,
        // and that should not hang on the slack arithmetic alone.
        if (!c.safe || c.needsSwap || excluded.has(c.code)) continue;
        const ecc = checkedEcOf(c._entry);
        // A course outside the checked range (e.g. Q3/Q4 on a y1Only tenant)
        // frees no gate EC — removing it would be pure loss for the student.
        if (ecc <= 0) continue;
        if (r1(removed + ecc) > slack) continue;
        const cat = c._entry.category;
        const catRule = cat != null ? (hc?.categoryHeadroom || []).find((h) => h.category === cat) : null;
        if (catRule && catRule.min != null && catRule.ec - (removedInCat.get(cat) || 0) - c.ec < catRule.min) continue;
        const col = c._entry.column;
        const colRule = col != null ? (hc?.columnHeadroom || []).find((h) => h.key === col) : null;
        if (colRule && colRule.min != null && colRule.ec - (removedInCol.get(col) || 0) - c.ec < colRule.min) continue;
        picks.push(c);
        removed = r1(removed + ecc);
        if (cat != null) removedInCat.set(cat, r1((removedInCat.get(cat) || 0) + c.ec));
        if (col != null) removedInCol.set(col, r1((removedInCol.get(col) || 0) + c.ec));
      }
      return { picks, removed };
    };

    const excluded = new Set();
    let { picks, removed } = overshoot > 0 ? pickWithinBand(excluded) : { picks: [], removed: 0 };

    // Guarantee pass: when the caller supplies the plan + rules, prove the
    // combined removals introduce no NEW blocking finding (a pick can still
    // trip a constraint the per-bucket bookkeeping approximates, e.g. span
    // course EC counted on a different basis). Drop the offending pick and
    // re-pick; bounded by the candidate count.
    if (opts.plan && opts.rulesConfig && picks.length > 0) {
      // opts.periodCount: the plan's real period count (callers thread it from
      // the same n they built `hc` with) — without it the guarantee pass
      // re-validates an n>4 plan against the default 4-period window and can
      // veto perfectly safe picks on a phantom total_ec_low.
      //
      // No offset here, and that is deliberate rather than the same oversight
      // fixed elsewhere on 2026-09-08 — both callers have one in scope
      // (src/lib/suggestionRequest.js, api/_lib/assembleContext.js) and it is
      // still correct not to pass it. This pass compares a BEFORE key set
      // against an AFTER key set, and it only ever REMOVES courses: a removal
      // cannot move a remaining course, so every offset-sensitive placement
      // finding appears identically on both sides and cancels. The one
      // near-miss, `column_deadline_missed`, compares `assignedQ` against a
      // deadline period — both already in student-period space, so it does not
      // depend on the offset either.
      //
      // Threading an offset here today would be dead weight. But the argument
      // above is load-bearing: the day a removal can produce an
      // offset-sensitive finding that is NOT present before the removal, this
      // pass starts vetoing picks for the wrong reason, silently. Re-read this
      // comment before adding such a finding type.
      const guaranteePeriodCount = Number.isInteger(opts.periodCount) ? opts.periodCount : 4;
      const baselineKeys = (p) =>
        new Set(
          runValidation(p, opts.rulesConfig, [], new Set(), guaranteePeriodCount)
            .findings.filter((f) => f.blocking)
            .map((f) => `${f.type}:${f.data?.category ?? f.data?.key ?? ""}`)
        );
      const before = baselineKeys(opts.plan);
      for (let guard = 0; guard < candidates.length; guard++) {
        const allRemoved = new Set([...pickedCodes, ...picks.map((c) => c.code)]);
        const sim = opts.plan.filter((p) => !allRemoved.has(p.course.code));
        // ANY fresh blocking finding disqualifies the pick set — removals only
        // ever take EC away, so whatever newly blocks (a *_low deficit, a
        // column deadline, …) was caused by a removal. The finding may trace to
        // a quarter/category-scope pick (those have no guarantee pass), in
        // which case evicting total-scope picks here degrades to the
        // unsatisfiable flag rather than fixing the true offender.
        const fresh = [...baselineKeys(sim)].filter((k) => !before.has(k));
        if (fresh.length === 0) break;
        const [type, bucket] = fresh[0].split(":");
        const offender =
          picks.find((c) => {
            if (bucket) return c._entry.category === bucket || c._entry.column === bucket;
            if (type === "ppd_low" || type === "ppd_high") return c._entry.category === "ppd";
            return true;
          }) || picks[picks.length - 1];
        if (!offender) break;
        excluded.add(offender.code);
        ({ picks, removed } = pickWithinBand(excluded));
        if (picks.length === 0) break;
      }
    }

    // Fully credited by the quarter/category picks above → no extra scope
    // (rendering "0 EC over" in the prompt would only confuse the model).
    if (overshoot > 0) {
      const scope = {
        kind: "total",
        id: "total",
        label: "Plan total",
        ecToRemove: overshoot,
        candidates: candidates.map(({ _entry, ...c }) => c),
      };
      if (removed < overshoot) {
        scope.unsatisfiable = true;
        scope.ecShortBy = r1(overshoot - removed);
      }
      scopes.push(scope);
    }
    picks.forEach((c) => {
      if (pickedCodes.has(c.code)) return;
      pickedCodes.add(c.code);
      deterministicRemovals.push({
        code: c.code,
        ec: c.ec,
        reason: "Plan total is over the maximum EC",
        scope: "total",
      });
    });
  }

  return { scopes, deterministicRemovals };
}

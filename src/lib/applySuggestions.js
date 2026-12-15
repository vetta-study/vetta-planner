// Turns one /api/agent answer into the AI-suggestion panel state: resolves
// codes against the pool/catalogue, guards moves/removals against the live
// plan, runs the client EC-band backstop when the server did not verify the
// set, and writes everything through the hook's setters. Extracted from the
// `_applySuggestions` closure in src/hooks/usePlanAI.js's askAI; every value
// the closure used to read from the hook scope now arrives in `ctx`.

import { isSelectableByStudent } from "./coursePool.js";
import { t } from "./i18n.js";
import { allowedPeriods } from "./planStructure.js";
import { pickDeterministicFixCourses, reconcileToBand } from "./validation.js";

/**
 * Build the still-pending suggestion list for the post-accept band pass.
 *
 * Exported for tests (`_` prefix, same convention as `_callAgent` /
 * `_classifyAgentError`): the whole bug below lives in the ORDER of two
 * operations, and `reconcileAfterAccept` is stubbed out in every DOM test that
 * exercises accepting, so nothing else can catch a regression here.
 *
 * ── The bug this ordering fixes ─────────────────────────────────────────────
 * `reconcileAfterAccept` derives its headroom from `updatedPlan`, which ALREADY
 * contains the course the student just accepted, so `ecTarget.max` has that EC
 * deducted. `aiSug` is the render-closure value and STILL lists that course —
 * App.jsx's `setAiSug(pv => pv.filter(...))` is a queued React updater and is
 * structurally invisible from here.
 *
 * Feeding both into `reconcileToBand` counted the accepted course twice: once
 * inside the headroom, once inside the list being trimmed against that
 * headroom. `trimToBandCategoryAware` pops entries while `sum > ecTarget.max`,
 * so it over-fired by exactly one card and destroyed a genuine sibling
 * suggestion. The old code filtered the accepted entry out AFTER the trim,
 * which is too late — a real suggestion had already been popped.
 *
 * Reported 2026-08-29: "recommended the right amount of ec but once i accepted
 * one the other suggested course disappeared making the plan novalid".
 * Reproduced at every shortfall size; a 120 EC plan converged to 115 every
 * time. Affected both Plan A and Plan B (App.jsx routes both through
 * `reconcileAfterAccept`), and had been present since that function was added.
 *
 * Filtering here also preserves the original reason the filter existed at all:
 * a suggestion accepted through a different control (Browse Electives) while
 * the card was still showing is stale and must be dropped.
 *
 * @param {Array} aiSug        pending suggestion courses, from the render closure
 * @param {Set<string>} planCodes  course codes present in the UPDATED plan
 * @param {{aiReasonings:object, aiProvenance:object, aiQuality:object}} meta
 * @returns {Array} `{course, reason, provenance, quality}`, accepted course removed
 */
export function _pendingAfterAccept(aiSug, planCodes, meta) {
  var m = meta || {};
  var reasonings = m.aiReasonings || {};
  var provenance = m.aiProvenance || {};
  var quality = m.aiQuality || {};
  return (aiSug || [])
    .filter((c) => !planCodes.has(c.code))
    .map((c) => ({
      course: c,
      reason: reasonings[c.code] || "",
      provenance: provenance[c.code],
      quality: quality[c.code] || null,
    }));
}

/**
 * The open swap a pending removal belongs to: the pending add it is paired
 * with (`swapFor` — removals become swaps, see api/_lib/suggestionVerifier.js),
 * or null when there is no swap to apply. Null when the removal has no
 * partner, names itself, its course left the plan or is compulsory, or its
 * partner is already planned (only the removal is left) or no longer pending.
 *
 * The ONE rule for this: usePlanEdits.js applies the pair through it, and
 * AiSuggestionsBlock.jsx and PlanBOverlay.jsx render the swap row through it.
 *
 * @param {{code:string, swapFor?:string}} removal
 * @param {Array} plan         plan entries the removal applies to
 * @param {Array} pendingAdds  pending AI add suggestions (course objects)
 * @returns {object|null} the partner course
 */
export function swapPartnerFor(removal, plan, pendingAdds) {
  if (!removal?.swapFor || removal.swapFor === removal.code) return null;
  var entry = (plan || []).find((p) => p.course.code === removal.code);
  if (!entry || entry.compulsory) return null;
  if ((plan || []).some((p) => p.course.code === removal.swapFor)) return null;
  return (pendingAdds || []).find((c) => c.code === removal.swapFor) || null;
}

/**
 * The swap row's text: both courses with their EC and the period the add
 * lands in, so the trade can be judged from the row alone. `periodLabel` is
 * the caller's label for the add's target period (null when unknown).
 */
export function swapLabel(outCourse, inCourse, periodLabel) {
  var params = {
    out: `${outCourse.code} · ${outCourse.name}`,
    outEc: outCourse.ec,
    in: `${inCourse.code} · ${inCourse.name}`,
    inEc: inCourse.ec,
    period: periodLabel,
  };
  return periodLabel
    ? t("Swap {out} ({outEc} EC) for {in} ({inEc} EC, {period})", params)
    : t("Swap {out} ({outEc} EC) for {in} ({inEc} EC)", params);
}

/** Codes of every pending add that is currently the partner of an open swap. */
export function swapPartnerCodes(removals, plan, pendingAdds) {
  return new Set(
    (removals || [])
      .map((r) => swapPartnerFor(r, plan, pendingAdds))
      .filter(Boolean)
      .map((c) => c.code)
  );
}

/**
 * Which pending removal cards survive the post-accept pass. Exported for tests
 * (`_` prefix, as `_pendingAfterAccept` above).
 *
 * A removal is dropped once its course has left the plan or turned compulsory.
 * An unpaired removal also goes once nothing is overloaded any more — that is
 * all it was for. A SWAP (a removal carrying `swapFor`) is kept while its
 * partner is still a pending suggestion or already in the plan, overloaded or
 * not: it is how a plan sitting at the minimum total trades a course. Once the
 * partner is gone it goes too — on its own it is a Remove row the guard
 * always refuses.
 *
 * @param {Array} aiRemoveSug   pending `{code, reason, swapFor?}` removals
 * @param {Array} updatedPlan   plan entries after the accept
 * @param {boolean} stillOverloaded  any quarter/category still over its limit
 * @param {Set<string>} pendingAddCodes  add codes still pending after the pass
 * @returns {Array} the removals that stay on screen
 */
export function _pendingRemovalsAfterAccept(aiRemoveSug, updatedPlan, stillOverloaded, pendingAddCodes) {
  var plan = updatedPlan || [];
  return (aiRemoveSug || []).filter((r) => {
    var entry = plan.find((p) => p.course.code === r.code);
    if (!entry) return false;
    var dt = entry.displayType || entry.course.type;
    if (dt === "core" || dt === "profile") return false;
    if (!r.swapFor) return stillOverloaded;
    return (pendingAddCodes || new Set()).has(r.swapFor) || plan.some((p) => p.course.code === r.swapFor);
  });
}

/**
 * @param {object} ctx  request-scoped values + the hook's state setters:
 *   basePlan, C (full catalogue), periodCount, offset, targetCategories,
 *   the buildSuggestionRequest fields (eligOpts, av, avFiltered, lightQNums,
 *   hc, ecTarget, categoryTargets, removalPlan, overloadedQuarters,
 *   overMaxCategories, totalOverHardMax), and setAiMoveSug, setAiRemoveSug,
 *   setAiSug, setAiReasonings, setAiTargetQ, setAiProvenance, setAiQuality,
 *   setAiR, setAiError, setAiNotice.
 * The remaining arguments are the answer's fields, in the order askAI has
 * always passed them (data.reasoning, courses, remove, verification,
 * _courseQuality, move).
 */
// Mirrors suggestionVerifier.js SWAP_MINIMUM_TYPES: only these findings are a
// bucket falling short, so only these may be worded "below {min} EC".
var SWAP_MINIMUM_TYPES = ["category_low", "column_low", "column_total_low"];

// The note that goes ahead of the model's reasoning when the server dropped a
// swap it proposed (verification.droppedSwaps, suggestionVerifier.js
// describeDroppedSwaps). The bucket label comes from the live rules (hc), which
// carry the German labels when the student reads the planner in German; the
// server's English label is only the fallback. "" when nothing was dropped.
function droppedSwapNote(droppedSwaps, hc) {
  if (!Array.isArray(droppedSwaps) || droppedSwaps.length === 0) return "";
  return droppedSwaps.map((s) => droppedSwapSentences(s, hc)).join(" ");
}

function droppedSwapSentences(s, hc) {
  var b = s.broken || null;
  var isMinimum = !!b && SWAP_MINIMUM_TYPES.includes(b.type) && b.min != null;
  var live = !isMinimum
    ? null
    : b.category != null
      ? (hc?.categoryHeadroom || []).find((c) => c.category === b.category)
      : b.key != null
        ? (hc?.columnHeadroom || []).find((c) => c.key === b.key)
        : null;
  var label = isMinimum ? live?.label || b.label || "" : "";
  var why =
    isMinimum && label
      ? t("The replacement the AI picked ({code}) would take {label} below {min} EC, so it was not offered.", {
          code: s.swapFor,
          label: label,
          min: b.min,
        })
      : b
        ? t("The replacement the AI picked ({code}) would break a degree requirement, so it was not offered.", {
            code: s.swapFor,
          })
        : t("The replacement the AI picked ({code}) could not be used, so it was not offered.", { code: s.swapFor });
  // What the student sees next to it decides the second sentence: a swap card
  // with another partner, a plain removal card, or nothing.
  var next = s.replacement
    ? t("{code} keeps the plan valid and is offered instead.", { code: s.replacement })
    : s.removedAlone
      ? t("{code} can still be removed on its own; the plan stays valid without a replacement.", { code: s.code })
      : label
        ? t("Try again, or ask for a course that counts toward {label}.", { label: label })
        : t("Try again, or ask for a different course.");
  return `${why} ${next}`;
}

export function applySuggestions(ctx, reasoning, courses, removeItems, verification, courseQuality, moveItems) {
  var {
    basePlan,
    C,
    periodCount,
    offset,
    targetCategories,
    eligOpts,
    av,
    avFiltered,
    lightQNums,
    hc,
    ecTarget,
    categoryTargets,
    removalPlan,
    overloadedQuarters,
    overMaxCategories,
    totalOverHardMax,
    yearAware,
    setAiMoveSug,
    setAiRemoveSug,
    setAiSug,
    setAiReasonings,
    setAiTargetQ,
    setAiProvenance,
    setAiQuality,
    setAiR,
    setAiError,
    setAiNotice,
  } = ctx;
  // Deterministic backstop for the EC-band instruction: tops up from the
  // scoped elective pool if the model's returned set falls short of
  // ecTarget.min, and trims trailing (lowest-priority) entries if it
  // overshoots ecTarget.max. Runs on every response, not just the
  // zero-suggestion fallback below, so the band holds whether or not the
  // model actually followed the prose instruction.
  // Category-aware EC-band reconciliation (validation.js's reconcileToBand,
  // extracted so it's pure/testable and reusable for the post-acceptance
  // re-reconciliation pass below). Same three passes as before: category
  // swap (+ hard-cap trim), EC top-up from the scoped pool, and a
  // category-aware trim that never sacrifices a category's minimum in favor
  // of a sibling that still has slack.
  function _reconcileEcBand(sugs) {
    return reconcileToBand(sugs, hc, {
      ecTarget: ecTarget,
      categoryTargets: categoryTargets,
      pool: avFiltered,
      lightQNums: lightQNums,
      targetCategories: targetCategories || [],
      periodCount: periodCount != null ? periodCount : 4,
      offset: offset,
    });
  }
  // Resolves a suggested {code,reason} removal against the actual plan
  // (not the catalogue): a code only counts if it's really in basePlan
  // right now, and — belt-and-suspenders alongside the prompt's own
  // REMOVAL CANDIDATES guard — never if it's compulsory
  // (isCompulsoryEntry's displayType check, mirrored here since this runs
  // client-side). Shared by both the model-returned removals and the
  // deterministic fallback below, so both paths get the same safety net.
  // `swapFor` (a swap's paired add, verified server-side) rides along so the
  // card can apply the pair as one change; see usePlanEdits.js applyAiSwap.
  function resolveLiveRemoval(code, reason, swapFor) {
    var entry = basePlan.find((p) => p.course.code === code);
    if (!entry) return null;
    var dt = entry.displayType || entry.course.type;
    if (dt === "core" || dt === "profile") return null;
    return typeof swapFor === "string" && swapFor
      ? { code: code, reason: reason || "", swapFor: swapFor }
      : { code: code, reason: reason || "" };
  }
  // A move only counts if the course is really in the plan right now and
  // the target period is one the catalogue offers it in — same live-plan
  // bar resolveLiveRemoval applies to removals.
  setAiMoveSug(
    (moveItems || [])
      .map((item) => {
        var entry = basePlan.find((p) => p.course.code === item.code);
        if (!entry) return null;
        var to = Number(item.to);
        // Congruence-aware, NOT a raw course.quarters lookup: quarters is always
        // the catalogue's 1-4 slots, so on a plan with periodCount > 4 a legal move
        // to e.g. period 6 (slot 2) failed literal membership and the card was
        // dropped here by .filter(Boolean) — no error, no event, the suggestion just
        // never rendered. Matches suggestionVerifier's own test so the card the
        // server approved is the card the student sees.
        if (!to || to === entry.assignedQ) return null;
        if (!allowedPeriods(entry.course, periodCount != null ? periodCount : 4, undefined, offset).includes(to))
          return null;
        return { code: item.code, from: entry.assignedQ, to: to, reason: item.reason || "" };
      })
      .filter(Boolean)
  );
  // The server runs the deterministic solver (src/lib/planSolver.js) over
  // its own answer and only returns a package it has verified against the
  // real rules engine, reporting the outcome in `verification`. When that
  // is present, re-deriving the set here can only make it worse: the
  // client's band reconciliation and deterministic fallbacks were written
  // for an unchecked model response, and trimming a course the solver
  // added to close a category minimum turns a valid package into an
  // invalid one. They stay as the backstop for a response with no
  // verification attached.
  var serverVerified = !!verification;
  var removeSugs = (removeItems || [])
    .map((item) => {
      var code = item.code || item;
      return resolveLiveRemoval(code, item.reason, item.swapFor);
    })
    .filter(Boolean);
  // The model can return usable reasoning but zero resolvable removal
  // codes (e.g. it ignored the REMOVAL CANDIDATES list) — fall back to
  // removalPlan.deterministicRemovals, the same safety-filtered,
  // interest-ranked, minimal-EC set the prompt itself was built from, so
  // the fallback is exactly as surgical as a good model response would
  // have been, not "remove the first non-core course found."
  if (
    !serverVerified &&
    removeSugs.length === 0 &&
    (overloadedQuarters.length > 0 || overMaxCategories.length > 0 || totalOverHardMax)
  ) {
    removeSugs = removalPlan.deterministicRemovals.map((r) => resolveLiveRemoval(r.code, r.reason)).filter(Boolean);
  }
  setAiRemoveSug(removeSugs);
  // Resolve against the pre-filtered elective pool `av` first (covers the
  // common case), then fall back to the full catalogue `C` — a suggested
  // course already in-plan, a non-elective (e.g. PPD), or filtered out of
  // `av` by the light-quarter guard would otherwise be silently dropped,
  // leaving only the reasoning text with no addable card (BrowseCard
  // already guards `inPlan` and addToPlan no-ops duplicates).
  // Codes the model returned that don't resolve against the pool/catalogue
  // (hallucinated/placeholder codes) — tracked so the student gets a
  // visible signal instead of the card silently vanishing (see the
  // aiNotice merge with server-reported verification.droppedCodes below).
  var unresolvedCount = 0;
  var sugs = (courses || [])
    .map((item) => {
      var code = item.code || item;
      // Fall back to the full catalogue `C`, but keep the P0 eligibility
      // gate applied there too — a suggested code that resolves only via
      // the un-filtered catalogue must still not be an ineligible
      // track/profile course (belt-and-suspenders behind the server gate).
      var course =
        av.find((c) => c.code === code) || C.find((c) => c.code === code && isSelectableByStudent(c, eligOpts));
      if (!course) {
        unresolvedCount++;
        return null;
      }
      // Only trust the model's "q" when the course actually runs in that
      // column — otherwise fall back to mkPlanEntry's own default placement
      // (see targetQ in planHelpers.js) rather than mis-place it.
      //
      // The model is prompted in the STUDENT's column numbering, and at a
      // non-zero offset those columns are not the catalogue's slots: at
      // offset 2 a February course is column 1, so the raw
      // `course.quarters.indexOf(q)` below rejected essentially every column
      // the model proposed and silently discarded its placement for every
      // add a spring student made. Mirrors the move-path guard above.
      //
      // Offset 0 deliberately keeps the raw slot comparison rather than
      // routing through allowedPeriods: the two differ for span > 1 courses
      // and for periodCount > 4 plans, and correcting THAT is a separate
      // change that needs its own eval run (see the eval note in
      // docs/superpowers/plans/INTAKE-HANDOFF.md). Autumn students are
      // byte-identical here.
      var q = Number(item.q);
      // Year layout (IDE spec S3.3): the server stamps a PERIOD, and at n=8 a
      // year-2 period 6 is not a raw catalogue slot, so it needs the same
      // congruence-aware check as a non-zero offset. yearAware is false for
      // every TUM/TU Delft call, which keeps their offset-0 path.
      var legalQs =
        offset || yearAware
          ? allowedPeriods(course, periodCount != null ? periodCount : 4, undefined, offset)
          : course.quarters || [];
      var validQ = q && legalQs.indexOf(q) >= 0 ? q : null;
      // W2-1 (C5) — server-tagged provenance ("ai" for a model-sourced
      // add, "auto" for suggestionVerifier.js's repair top-up) carried
      // through as-is; anything else (missing, older cached response
      // written before this shipped) defaults to "ai" since it's still a
      // raw model-returned item at this point in the pipeline.
      return {
        course: course,
        reason: item.reason || "",
        q: validQ,
        provenance: item.provenance === "auto" ? "auto" : "ai",
        quality: courseQuality?.[code] || null,
      };
    })
    .filter(Boolean);
  // The EC-band instruction in the prompt is advisory — the model may not
  // follow it. Reconcile the actual returned set against ecTarget so the
  // displayed suggestions always land in [min,max] regardless of model
  // compliance: top up from the same scoped pool if under min, trim from
  // the end (lowest-priority per the model's own ordering) if over max.
  // Anything reconcileToBand adds itself (category swap-in/EC top-up) is
  // a deterministic pick with no provenance of its own — default those to
  // "auto"; a surviving original item keeps whatever it already had.
  if (!serverVerified) sugs = _reconcileEcBand(sugs).map((s) => (s.provenance ? s : { ...s, provenance: "auto" }));
  // The model can return usable reasoning text but zero resolvable course
  // codes (small/oversized scoped pools, a placeholder code echoed back,
  // etc.) — that used to leave the explanation on screen with no addable
  // cards. Fall back to a deterministic pick from the same scoped pool so
  // the student always gets boxes, not just prose.
  var usedFallback = false;
  // Never fall back to a deterministic ADD when this request is actually
  // a removal problem (the AI returned removals, or the plan itself is
  // overloaded/over-max right now) — pickDeterministicFixCourses always
  // returns at least the single top-scored course even with ecTarget.min
  // 0, which would silently pile another course onto an already-full
  // semester/category the moment the model came back with zero add
  // suggestions.
  var isRemovalScenario = removeSugs.length > 0 || overloadedQuarters.length > 0 || overMaxCategories.length > 0;
  if (!serverVerified && sugs.length === 0 && !isRemovalScenario && avFiltered.length > 0) {
    const fallbackCourses = pickDeterministicFixCourses(avFiltered, hc, {
      lightQNums: lightQNums,
      targetCategories: targetCategories || [],
      ecTarget: ecTarget,
      categoryTargets: categoryTargets,
      // Same n the request bag (`hc`) was computed with — placementFor
      // inside uses allowedPeriods(course, n), so without this an n>4
      // plan's fallback could never place anything past period 4.
      periodCount: periodCount != null ? periodCount : 4,
      offset: offset,
    });
    if (fallbackCourses.length > 0) {
      usedFallback = true;
      // W2-1 (C5) — the empty-model fallback is entirely deterministic,
      // never model-endorsed; tag every card "auto" so it renders with
      // the same "added automatically" badge as the server repair top-up.
      sugs = fallbackCourses.map((c) => ({
        course: c,
        reason: "Auto-selected to help close the gap",
        provenance: "auto",
      }));
    }
  }
  setAiSug(sugs.map((s) => s.course));
  var rm2 = {};
  var tq2 = {};
  var pv2 = {};
  var quality2 = {};
  sugs.forEach((s) => {
    rm2[s.course.code] = s.reason;
    if (s.q) tq2[s.course.code] = s.q;
    pv2[s.course.code] = s.provenance || "auto";
    quality2[s.course.code] = s.quality || null;
  });
  setAiReasonings(rm2);
  setAiTargetQ(tq2);
  setAiProvenance(pv2);
  setAiQuality(quality2);
  // W3-1/H6 — verification.degraded means the model produced nothing
  // usable on either its first attempt OR the one corrective retry (see
  // api/agent.js's doc comment on the flag) — whatever cards are showing
  // are entirely the deterministic repair's own top-up (already tagged
  // "auto" via provenance above), not a tailored AI response. Say so
  // explicitly instead of the generic "couldn't get a tailored
  // explanation" copy, which reads as if the AI at least tried.
  // `degraded` now covers two server cases: (a) the model produced
  // nothing usable on either attempt (agent.js's original meaning — no
  // reasoning either, so the "default picks" copy below applies), and
  // (b) the deterministic repair itself couldn't close every gap on
  // re-verify (chat.js/agent.js post-repair check — the model DID
  // contribute reasoning, so keep it and surface the shortfall via
  // aiNotice instead).
  var degraded = !!verification?.degraded;
  // Prefer the server's structural reason ("no_model_output" |
  // "repair_incomplete") over re-deriving the cause from reasoning
  // text — empty reasoning is a coincidental proxy, not a signal (a
  // model CAN return valid content with blank reasoning). The
  // empty-reasoning heuristic survives only as a fallback for
  // responses that predate degradedReason (older cached suggestion
  // responses / legacy paths).
  var degradedReason =
    verification?.degradedReason ??
    (degraded && !reasoning?.trim() ? "no_model_output" : degraded ? "repair_incomplete" : null);
  // The model's reasoning announces the swap it proposed; when the server did
  // not keep that swap, say so first. The reasoning stays after it, since it
  // may also explain adds that did survive.
  var swapNote = droppedSwapNote(verification?.droppedSwaps, hc);
  setAiR(
    degraded && degradedReason === "no_model_output"
      ? t("Couldn't generate tailored suggestions this time. Showing default picks instead.")
      : swapNote
        ? reasoning?.trim()
          ? `${swapNote} ${reasoning.trim()}`
          : swapNote
        : reasoning?.trim()
          ? reasoning
          : usedFallback
            ? "Couldn't get a tailored explanation, so here are courses that fit your plan's gaps."
            : ""
  );
  // A technically-successful call can still return no usable suggestions
  // (e.g. the tool-calling agent's search step coming up empty, or the
  // deterministic fallback above also finding nothing). Without this,
  // aiSug/aiR/aiError all stay falsy and the whole panel silently unmounts
  // (src/App.jsx render gate above). Surface it via aiError so the panel —
  // and its Regenerate/New request controls — stays open.
  if (sugs.length === 0 && removeSugs.length === 0 && !reasoning?.trim()) {
    setAiError(t('The AI couldn\'t find any suggestions for this — try "Regenerate" or refine your request below.'));
  }
  // Merge client-side unresolvable-code drops with server-reported
  // verification (api/agent.js suggest mode + api/chat.js both attach a
  // `verification` object when the suggestion set needed repair) into one
  // notice, so the student gets a signal whether the drop/adjustment
  // happened client-side or server-side.
  var serverDropped = verification?.droppedCodes?.length || 0;
  var serverAdjusted = verification?.adjustedRemovals?.length || 0;
  var totalAdjusted = unresolvedCount + serverDropped + serverAdjusted;
  var noticeParts = [];
  if (totalAdjusted > 0) {
    noticeParts.push(t("{n} suggestion(s) were adjusted or removed to keep your plan valid.", { n: totalAdjusted }));
  }
  if (degraded) {
    noticeParts.push(t("Some requirements may still need manual attention."));
  }
  // Advisory, not an error: the suggestions are valid, the plan just isn't
  // finished yet (normal on a new plan — one pass doesn't complete a
  // degree). Tell the student how far off they are instead of leaving the
  // panel looking like everything is settled.
  var _ecShort =
    verification?.planIncomplete?.band &&
    verification.planIncomplete.band.min != null &&
    verification.planIncomplete.band.sum < verification.planIncomplete.band.min
      ? Math.round((verification.planIncomplete.band.min - verification.planIncomplete.band.sum) * 10) / 10
      : 0;
  if (_ecShort > 0) {
    noticeParts.push(
      t("Your plan is still {n} EC short of the minimum. Add more courses to finish it.", { n: _ecShort })
    );
  }
  // Honest failure for the over-max case: the plan is over the hard EC
  // maximum but no removal card could be produced (or the deterministic
  // picks don't cover the whole overshoot — the "total" scope marks that
  // with unsatisfiable). Without this, the student sees reasoning text
  // and no way to know the one-click fix couldn't fully fix the plan.
  if (totalOverHardMax) {
    const _totalScope = (removalPlan.scopes || []).find((s) => s.kind === "total");
    if (removeSugs.length === 0 || _totalScope?.unsatisfiable) {
      noticeParts.push(
        t(
          "The plan is over the EC maximum, but the remaining courses are compulsory and can't be removed automatically. Remove or swap a compulsory choice manually."
        )
      );
    }
  }
  setAiNotice(noticeParts.join(" "));
}

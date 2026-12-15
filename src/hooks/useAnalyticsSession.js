// Session-exit and friction instrumentation (docs/archive/analytics-coverage-plan.md
// W2 and W5).
//
// Extracted from App.jsx, which had grown to ~2600 lines while every comparable
// concern in this app already lives here (usePlanAI, usePlanSync, useSubmissions,
// useStepNav, useUrlParam, useCatalogue). Nothing that was
// inside the block leaked out of it: all four locals it owned — the exit
// snapshot ref, the over-cap memo, and the two friction refs — were read only by
// the two effects below.
//
// HOOK ORDER IS LOAD-BEARING. This module calls, in this fixed order:
//   useRef, useEffect, useEffect, useMemo, useRef, useRef, useEffect
// — the same seven calls in the same order as the inline code it replaces, and
// the call site sits at exactly the spot the block used to occupy. App.jsx
// carries an incident note (2026-07-24) about React #310 "Rendered more hooks
// than during the previous render", caused by hook calls that did not run on
// every render. Do not make any call below conditional, and do not early-return
// above one.

import { useEffect, useMemo, useRef } from "react";
import { setBeforeTeardown } from "../lib/eventQueue.js";
import { activeFrictionStates, reconcileFriction } from "../lib/friction.js";
import { isStretchedPlan, periodsOf } from "../lib/planStructure.js";
import { takeSessionEnd } from "../lib/sessionId.js";
import { _exportAdvisoryOnly, bandFor } from "../lib/tenantFlags.js";
import { trackEvent } from "../lib/track.js";
import { exportBlockingTypes, getSubmissionGate, totEcQ } from "../lib/validation.js";

/**
 * Wire up session_ended (W2) and friction_encountered (W5). Returns nothing —
 * this hook is pure instrumentation and must never influence what renders.
 *
 * @param {object}   o
 * @param {number}   o.step             current wizard step
 * @param {Array}    o.plan             the displayed plan (planA)
 * @param {number}   o.totEC            total EC across the plan
 * @param {object}   o.liveValidation   latest runValidation result, or null
 * @param {Array}    o.conflicts        getConflicts output for the plan
 * @param {number}   o.n                period count
 * @param {Function} o.getRulesConfig   tenant rules accessor
 * @param {boolean}  o.prereqsEnforced  tenant flag for the submission gate
 * @param {Object<number,number>} [o.pinnedEcByQuarter] App's per-quarter EC pinned by
 *   compulsory courses (immovableEcInQuarter over displayPlan); the grid reads
 *   the same map, so an ec_cap episode is counted only where red is painted
 */
export function useAnalyticsSession({
  step,
  plan,
  totEC,
  liveValidation,
  conflicts,
  n,
  getRulesConfig,
  prereqsEnforced,
  pinnedEcByQuarter,
}) {
  // ── Abandonment: session_ended (W2) ───────────────────────────────────────
  // Where a student gives up is the single most valuable signal a pilot can
  // produce, and none of it was captured. All counts and enums — no plan text,
  // no course codes.
  //
  // Registered as eventQueue's before-teardown hook rather than as another
  // visibilitychange/pagehide listener. The queue already listens on both
  // (lib/eventQueue.js listen()), and its teardown() splices the queue
  // synchronously — so a second listener would be racing it on registration
  // order, and losing that race means the batch goes out without this event
  // and it is stranded in a queue nothing will flush again. The hook is
  // invoked from inside teardown() before the splice, so the ordering is
  // structural rather than incidental. Fires at most once per session id per
  // page load (see takeSessionEnd).
  //
  // The snapshot is refreshed after every commit, in the same shape
  // planARef/latestPlanContextRef use: the hook runs long after the last
  // render and cannot read live state. It stores liveValidation rather than a
  // derived gate because getSubmissionGate is not memoised anywhere (it is
  // called ad-hoc at handlePrint and in useSubmissions) — deriving it once at
  // teardown is cheaper than a standing useMemo recomputed on every plan edit
  // for a value only the exit needs.
  const exitSnapshotRef = useRef({ step: 0, courseCount: 0, totEC: 0, validation: null });
  // `(plan||[])` because planA is seeded from localStorage (_g), and this
  // effect runs on every commit — analytics must not be the thing that breaks
  // a render for a student with a mangled stored blob.
  useEffect(() => {
    exitSnapshotRef.current = {
      step: step,
      courseCount: (plan || []).length,
      totEC: totEC,
      validation: liveValidation,
    };
  });
  // The teardown callback reads plan state through exitSnapshotRef, so this
  // registers once rather than on every change — re-registering would only
  // churn the single slot setBeforeTeardown holds.
  //
  // prereqsEnforced is the sole dep. Inline in App.jsx it was the module-scope
  // `_prereqsEnforced` import, which needs no dep; as a parameter it is a real
  // one. Listing it is behaviour-identical — it is a build-time tenant flag,
  // constant for the life of the page — and it keeps this honest if that ever
  // becomes a runtime value.
  useEffect(() => {
    setBeforeTeardown(() => {
      const ended = takeSessionEnd();
      if (!ended) return; // already fired for this session id on this page
      const snap = exitSnapshotRef.current;
      const gate = getSubmissionGate(snap.validation, {
        blockPrereqOrdering: prereqsEnforced,
        blockingTypes: exportBlockingTypes(_exportAdvisoryOnly),
      });
      trackEvent(
        "session_ended",
        Object.assign({}, ended, {
          last_step: snap.step,
          plan_ec_at_exit: snap.totEC,
          course_count: snap.courseCount,
          blocking_gate_active: gate.status === "blocked",
        })
      );
    });
  }, [prereqsEnforced]);

  // ── Friction instrumentation: friction_encountered (W5) ───────────────────
  // Two of W5's kinds — ec_cap and prereq_conflict — are RENDER-DERIVED STATES,
  // not user actions. Firing where they render would emit one event per render
  // per quarter and blow through the identity rate limit (api/analytics.js,
  // 772 events / 10 min), evicting session_ended and course_added. So they are
  // counted as EPISODES instead: one event on the transition INTO the state,
  // one on the transition out with resolved_within_s, and nothing at all in
  // between however many times React re-renders. All of that bookkeeping lives
  // in src/lib/friction.js (pure, tested); this effect only feeds it and emits.
  //
  // The over-cap derivation mirrors the render at the multi-semester grid in
  // App.jsx, INCLUDING isStretchedPlan: a stretched plan deliberately shows no
  // band and no cap warning (owner decision 2026-08-22), so counting friction
  // there would be measuring the rule rather than the student's experience.
  // bandFor is the canonical source and already returns overCap:false on TUM,
  // which has no per-semester cap.
  const overCapQuarters = useMemo(() => {
    if (isStretchedPlan(getRulesConfig(), n)) return [];
    return (
      periodsOf(n)
        .map((q) => ({ quarter: q, ec: totEcQ(plan, q) }))
        // Same pinned-EC excuse the grid applies, from the same map App passes
        // to the grid, so an ec_cap episode is only counted where the student
        // actually sees red.
        .filter((x) => bandFor(x.ec, getRulesConfig(), n, pinnedEcByQuarter?.[x.quarter] || 0).overCap)
    );
  }, [plan, n, getRulesConfig, pinnedEcByQuarter]);
  const frictionRef = useRef(new Map());
  // planA rehydrates from localStorage synchronously, so whatever is already
  // broken on the first pass was inherited from an earlier session rather than
  // caused in this one. Flagged (at_load) instead of dropped — "arrived with a
  // broken plan" and "broke the plan just now" are different signals and both
  // are worth having; what must not happen is counting the former as a fresh
  // encounter once per page load.
  const frictionPrimedRef = useRef(false);
  useEffect(() => {
    const atLoad = !frictionPrimedRef.current;
    frictionPrimedRef.current = true;
    const r = reconcileFriction(
      frictionRef.current,
      activeFrictionStates({ overCapQuarters: overCapQuarters, conflicts: conflicts })
    );
    frictionRef.current = r.next;
    r.entered.forEach((e) => {
      trackEvent("friction_encountered", {
        kind: e.kind,
        phase: "encountered",
        at_load: atLoad,
        context: e.context,
      });
    });
    r.resolved.forEach((e) => {
      trackEvent(
        "friction_encountered",
        Object.assign(
          { kind: e.kind, phase: "resolved", context: e.context },
          e.resolved_within_s == null ? {} : { resolved_within_s: e.resolved_within_s }
        )
      );
    });
  }, [overCapQuarters, conflicts]);
}

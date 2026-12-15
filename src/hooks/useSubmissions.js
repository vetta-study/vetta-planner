// Submit-for-review + message-inbox hook.
// Owns the submission-status, submit-modal, inbox and approved-plans state, the
// two clerkUser-keyed effects (initial fetch on sign-in + 75s poll/visibility
// refresh), and the refreshInbox/doCreateSubmission/handleSubmit handlers.
//
// Dependency-injected (plan/track/profile/getRulesConfig/_remoteId/setToast
// are passed in) so the hook never re-derives plan state — App remains the
// single source of truth for everything except this submissions/inbox cluster
// it returns. trackEvent is NOT injected: it is a module import (src/lib/track.js),
// and threading a module binding through as an option only adds a call site
// that can forget it.

import { useCallback, useEffect, useState } from "react";
import { api } from "../lib/api.js";
import { t } from "../lib/i18n.js";
import { selectActivePlan } from "../lib/planHelpers.js";
import { withSpanOverrides } from "../lib/planStructure.js";
import { getActiveTenantSlug } from "../lib/tenant.js";
import { _hideInbox, _hideReviewDecisions, _hideSubmit, _prereqsEnforced } from "../lib/tenantFlags.js";
import { trackEvent } from "../lib/track.js";
import { getSubmissionGate, runValidation } from "../lib/validation.js";

export function useSubmissions({
  clerkUser,
  _remoteId,
  planA,
  planB,
  activePlan,
  track,
  profile,
  getRulesConfig,
  setToast,
  // Multi-semester structure: the sanitized period count (App.jsx's `n`) and
  // the flag-gated effective split list — the submit gate must validate the
  // SAME window/normalization the live plan-health strip does (App.jsx ~901),
  // or an 8-semester plan with courses in Sem 5-8 gets a false blocking
  // total_ec_low at submit while the live strip shows clean.
  periodCount = 4,
  splitCourseCodes = [],
  // The student's intake offset. Same reason as periodCount above: the gate
  // must judge the plan in the SAME column numbering the live strip does, or a
  // spring student is blocked on a period_illegal the strip never showed them.
  // 0 for every autumn student and whenever featureFlags.intakeChoice is off.
  offset = 0,
}) {
  var [pendingSubmission, setPendingSubmission] = useState(null); // current pending submission row, or null
  var [submitModalOpen, setSubmitModalOpen] = useState(false);
  var [submitLoading, setSubmitLoading] = useState(false);
  var [submitValidation, setSubmitValidation] = useState(null);
  var [justSubmitted, setJustSubmitted] = useState(false);
  var [resubmitConfirmPending, setResubmitConfirmPending] = useState(false);
  var [inboxOpen, setInboxOpen] = useState(false);
  var [inboxMessages, setInboxMessages] = useState([]);
  var [unreadCount, setUnreadCount] = useState(0);
  var [approvedSubmissions, setApprovedSubmissions] = useState([]);

  // Refresh inbox + approved-plans windows. Called on sign-in and after a submit.
  var refreshInbox = useCallback(async () => {
    var slug = getActiveTenantSlug();
    if (!api.backendEnabled || !slug || _hideInbox) return;
    try {
      const [inboxResp, listResp] = await Promise.all([api.inbox(slug), api.mySubmissions(slug)]);
      setInboxMessages(inboxResp?.messages || []);
      setUnreadCount(inboxResp?.unreadCount || 0);
      setApprovedSubmissions((listResp?.submissions || []).filter((s) => s.status === "approved"));
    } catch (err) {
      console.warn("[App] inbox refresh failed:", err.message);
    }
  }, []);

  // Fetch submission/inbox state once signed in — drives the submit-button
  // lock, the inbox unread badge, and the approved-plans window.
  // biome-ignore lint/correctness/useExhaustiveDependencies: fires once per sign-in (null → user); refreshInbox is stable, by design
  useEffect(() => {
    if (!api.backendEnabled || !clerkUser) return;
    var slug = getActiveTenantSlug();
    if (!slug) return;
    api
      .submissionStatus(slug)
      .then((r) => {
        setPendingSubmission(r?.pending || null);
      })
      .catch(() => {});
    refreshInbox();
  }, [clerkUser]);

  // Poll inbox + submission status every 75 s while signed in, and refresh
  // immediately when the tab regains focus so the student sees the admin's
  // decision without a manual reload.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-armed per sign-in only; refreshInbox is stable, by design
  useEffect(() => {
    if (!api.backendEnabled || !clerkUser) return;
    var slug = getActiveTenantSlug();
    if (!slug) return;
    // Nothing to poll FOR on a tenant with both surfaces hidden, so don't arm
    // the timer at all.
    //
    // refreshInbox already self-skips on _hideInbox (see its guard above), but
    // the submissionStatus call below never had a guard, so TUM — where both
    // flags are on — kept every signed-in student sending one uncacheable,
    // DB-hitting request every 75 s for a button they cannot see. At the
    // October pilot's ~300 students that is a steady ~4 req/s of pure waste
    // against a Neon compute pinned at 1 CU.
    //
    // Deliberately NOT gating the sign-in fetch in the effect above: it
    // populates pendingSubmission, which still drives the "Plan submitted"
    // prompt at src/App.jsx:2532 — that one is NOT behind _hideSubmit, so
    // skipping the initial read would silently remove a panel from any student
    // holding a submission row from before the flag existed. Polling it is
    // what is useless here: with the submit button hidden the value cannot
    // change during a session, since the student has no way to create or
    // withdraw a submission.
    if (_hideSubmit && _hideInbox) return;
    var POLL_MS = 75000;
    const refresh = () => {
      // Skip the tick in a background tab. The visibilitychange listener below
      // refreshes the moment the student comes back, so nothing they can see
      // goes stale — but a planner abandoned in a background tab all day stops
      // costing us a request every 75 s. At pilot scale the steady-state floor
      // was being set by forgotten tabs rather than by students working.
      if (document.visibilityState === "hidden") return;
      api
        .submissionStatus(slug)
        .then((r) => {
          setPendingSubmission(r?.pending || null);
        })
        .catch(() => {});
      refreshInbox();
    };
    var id = setInterval(refresh, POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [clerkUser]);

  // Submit the active plan for review on the server and surface it in state.
  // Extracted so both the "ok" gate path (handleSubmit) and the acknowledge
  // path (SubmitModal confirm) can submit from the same place.
  // biome-ignore lint/correctness/useExhaustiveDependencies: _remoteId is a ref, read at call time; stable by design
  var doCreateSubmission = useCallback(async () => {
    var slug = getActiveTenantSlug();
    var result = await api.createSubmission(slug, _remoteId.current);
    setPendingSubmission(result.submission);
    setJustSubmitted(true);
    setResubmitConfirmPending(false);
    return result.submission;
  }, []);

  // Submit plan handler — validates first, then submits only if plan is approvable.
  // biome-ignore lint/correctness/useExhaustiveDependencies: track/profile/setToast/_remoteId read at call time, intentionally out of deps
  var handleSubmit = useCallback(async () => {
    if (submitLoading) return;
    setSubmitLoading(true);
    trackEvent("submission_submit_clicked", { had_remote_id: !!_remoteId.current });
    try {
      if (!_remoteId.current) {
        setToast(t("Sign in and make sure the plan is saved to submit it."));
        return;
      }
      if (pendingSubmission && !_hideReviewDecisions) {
        setSubmitValidation(null);
        setJustSubmitted(false);
        setSubmitModalOpen(true);
        return;
      }

      const rulesConfig = getRulesConfig();

      // Validate the active plan variant — same wrap + trailing periodCount
      // AND offset as App.jsx's liveValidation call. Dropping either one makes
      // them disagree silently.
      //
      // Passes [] and new Set() for completed credits/codes. That is full
      // parity with the live strip since the grade import was removed
      // (2026-09-23): nothing produces completed credits any more (CTL-22).
      const activePlanArr = selectActivePlan(activePlan, planA, planB);
      const validationResult = runValidation(
        withSpanOverrides(activePlanArr, splitCourseCodes),
        rulesConfig,
        [],
        new Set(),
        periodCount,
        offset
      );
      // Submission gate: blocking (impossible) vs acknowledge (advisory) findings.
      const gate = getSubmissionGate(validationResult, { blockPrereqOrdering: _prereqsEnforced });
      validationResult.gate = gate;
      setSubmitValidation(validationResult);
      setJustSubmitted(false);

      // Fire-and-forget conflict analytics — does not block the modal.
      // Routes through trackEvent()/api.logEvent (one analytics path) — same payload.
      const _vf = validationResult.findings || [];
      trackEvent("plan_validation", {
        trackCode: track,
        profileCode: profile,
        variant: activePlan,
        hasBlockingErrors: validationResult.hasBlockingErrors || false,
        hasWarnings: validationResult.hasWarnings || false,
        findingTypes: _vf.map((f) => f.type),
        prerequisiteConflicts: _vf
          .filter((f) => f.type === "prerequisite")
          .flatMap((f) => (f.items || []).map((i) => i.code)),
        missingCompulsory: _vf.filter((f) => f.type === "missing_compulsory").flatMap((f) => f.items || []),
        workloadIssues: _vf
          .filter((f) => f.type === "workload_overload" || f.type === "workload_underload")
          .flatMap((f) => f.items || []),
        ecTotal: (_vf.find((f) => f.type === "ec_summary") || { data: {} }).data.total ?? null,
        resultedInShare: gate.status !== "blocked",
      });

      // Gate: blocked → open modal in blocked state, never submit.
      if (gate.status === "blocked") {
        setSubmitModalOpen(true);
        return;
      }

      // Gate: acknowledge → open modal, let the student confirm advisory
      // warnings before submitting (SubmitModal calls doCreateSubmission).
      if (gate.status === "acknowledge") {
        setSubmitModalOpen(true);
        return;
      }

      // Gate: ok → plan is clean. First-time submission goes through
      // immediately; a resubmit (pendingSubmission already exists) requires
      // an explicit Submit/Cancel confirmation so the student isn't left
      // unsure whether re-pressing the button actually resubmitted the plan.
      if (pendingSubmission) {
        setResubmitConfirmPending(true);
        setSubmitModalOpen(true);
        return;
      }
      await doCreateSubmission();
      setSubmitModalOpen(true);
    } catch (err) {
      setToast(t("Could not submit plan: {message}", { message: err.message }));
    } finally {
      setSubmitLoading(false);
    }
  }, [
    submitLoading,
    pendingSubmission,
    planA,
    planB,
    activePlan,
    getRulesConfig,
    doCreateSubmission,
    periodCount,
    splitCourseCodes,
    offset,
  ]);

  return {
    // state
    pendingSubmission,
    submitModalOpen,
    submitLoading,
    submitValidation,
    justSubmitted,
    resubmitConfirmPending,
    inboxOpen,
    inboxMessages,
    unreadCount,
    approvedSubmissions,
    // setters consumed directly by App (handleClearPlan reset, JSX open/close)
    setPendingSubmission,
    setSubmitModalOpen,
    setSubmitValidation,
    setJustSubmitted,
    setResubmitConfirmPending,
    setInboxOpen,
    // handlers
    refreshInbox,
    doCreateSubmission,
    handleSubmit,
  };
}

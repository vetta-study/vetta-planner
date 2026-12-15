// AI-suggestion state + logic for the planner.
// Owns the "Ask AI" concern extracted from App.jsx: suggestion/removal/reasoning
// state, the loading + progress + error + monthly-quota badges, the AI-Coach
// column tags, and the handlers that call /api/agent (askAI,
// fetchColumnSuggestions) and mutate that state.
//
// Deliberately kept dependency-injected (plan/track/profile/catalogue/rules are
// passed in) so the hook never re-derives plan state — App remains the single
// source of truth for everything except the AI-suggestion cluster it returns.

import { useRef, useState } from "react";
import { _aiErrorEvent, _classifyAgentError, agentStepLabel, callAgent } from "../lib/agentClient.js";
import {
  _decaySoftExclusions,
  _softExcludeCodes,
  loadDismissedCodes,
  loadSoftExclusions,
  saveDismissedCodes,
  saveSoftExclusions,
} from "../lib/aiExclusions.js";
import { AI_MONTHLY_CAP, SUGGEST_BATCH_SIZE } from "../lib/aiLimits.js";
import { apiFetch } from "../lib/apiFetch.js";
import {
  _pendingAfterAccept,
  _pendingRemovalsAfterAccept,
  applySuggestions,
  swapPartnerCodes,
} from "../lib/applySuggestions.js";
import { validateColumnSuggestions } from "../lib/columnSuggestions.js";
import { getLocale, t } from "../lib/i18n.js";
import { withSpanOverrides } from "../lib/planStructure.js";
import { isPublicVisitor } from "../lib/publicPlanner.js";
import { buildSuggestionRequest, planRequestSignature } from "../lib/suggestionRequest.js";
import { getActiveTenantSlug } from "../lib/tenant.js";
import { _borrowedElectives, isYearLayout } from "../lib/tenantFlags.js";
import { msSince, now as timingNow } from "../lib/timing.js";
import { trackEvent } from "../lib/track.js";
import { computeCategoryTargets, computeEcTarget, computePlanConstraints, reconcileToBand } from "../lib/validation.js";

// App.jsx and AiSuggestionsBlock.jsx read the cap from here (and the App DOM
// tests mock it here), so it stays re-exported from the hook.
export { AI_MONTHLY_CAP };

export function usePlanAI({
  planA,
  planB,
  track,
  profile,
  trackB,
  profileB,
  skills,
  ambitions,
  ambitionDetail,
  ambitionCode,
  tenantName,
  C,
  TRACKS,
  getRulesConfig,
  findProfession,
  initialColSug,
  initialAiSug,
  initialAiR,
  initialAiReasonings,
  initialAiRemoveSug,
  initialAiTargetQ = {},
  initialAiProvenance = {},
  initialAiQuality = {},
  initialAiPromptVersion = null,
  initialAiMoveSug = [],
  // Multi-semester structure (docs/archive/multi-semester-structure-plan.md §2/§4):
  // threaded verbatim into every /api/agent request body — agentHandler.js's
  // parseAgentRequest reads these exact top-level field names
  // (periodCount/splitCourseCodes) and re-sanitizes them against the
  // tenant's own featureFlags.multiSemester + rulesConfig.planStructure, so
  // this hook never has to trust or validate them itself. App.jsx wires them
  // in (periodCount is the sanitized `n`, splitCourseCodes the flag-gated
  // effective list); they also feed the CLIENT-side mirrors below
  // (buildSuggestionRequest, reconcileAfterAccept, the deterministic
  // fallback) so client and server EC math never disagree on the window.
  periodCount,
  splitCourseCodes,
  // The student's intake offset (0 = autumn = today's behaviour). App.jsx
  // wires it in from useIntake; the client apply-guard below must use the SAME
  // offset the server's suggestionVerifier does, or the student sees
  // "couldn't be added at that quarter" on a move the AI was told was fine.
  offset = 0,
  // Whether `offset` above is the server's answer or just useIntake's usable
  // fallback. Only the stale-tab guard reads it — see the `_offset` check.
  // Defaults FALSE so a caller that does not wire it never blocks an answer.
  offsetKnown = false,
}) {
  var [colSug, setColSug] = useState(initialColSug); // {[code]: reason} — AI Coach tags on the Columns page
  var [colSugLoading, setColSugLoading] = useState(false);
  // W3-5/M6 (F5.2) — fetchColumnSuggestions used to catch-and-clear every
  // failure silently: on a TUM SPO tenant, the AI-coach column tagging could
  // vanish with zero feedback. Transient/display-only note, cleared on the
  // next fetch attempt; App.jsx renders it near the "AI coach thinking…" line.
  var [colSugError, setColSugError] = useState("");
  var [aiSug, setAiSug] = useState(initialAiSug);
  var [aiR, setAiR] = useState(initialAiR);
  var [aiReasonings, setAiReasonings] = useState(initialAiReasonings);
  var [aiTargetQ, setAiTargetQ] = useState(initialAiTargetQ); // {[code]: quarter} — AI's intended placement semester per suggestion; user can override before adding
  // W2-1 (C5) provenance tagging: {[code]: "ai"|"auto"} — "ai" for a course
  // that came from the model's own courses array (server-tagged, see
  // api/_lib/suggestionVerifier.js), "auto" for one injected client-side by
  // _reconcileEcBand/pickDeterministicFixCourses in src/lib/applySuggestions.js, or server-side by
  // suggestionVerifier.js's repair top-up. App.jsx renders a small badge for
  // "auto" entries so a deterministic pick is never shown indistinguishable
  // from a real model suggestion.
  var [aiProvenance, setAiProvenance] = useState(initialAiProvenance);
  var [aiQuality, setAiQuality] = useState(initialAiQuality);
  var [aiRemoveSug, setAiRemoveSug] = useState(initialAiRemoveSug); // [{code,reason}] — AI-suggested removals when a quarter/category is overloaded
  // [{code,from,to,reason}] — re-placements: keep the course, put it in another
  // period it is also offered in. The answer to a plan whose modules all landed
  // in the first two terms, and the one repair that costs the student nothing.
  var [aiMoveSug, setAiMoveSug] = useState(initialAiMoveSug);
  // H5 — codes this student has explicitly dismissed (✕ on a suggestion
  // card), accumulated across askAI calls so "Regenerate"/refine never
  // re-surfaces one. Lazily hydrated from localStorage (see
  // dismissedStorageKey above); the server independently enforces the same
  // signal from ai_dismissed_courses, so this list is a same-device
  // convenience mirror.
  var [dismissedCodes, setDismissedCodes] = useState(() => loadDismissedCodes(getActiveTenantSlug()));
  // Declined-suggestion memory — the decaying "shown and not taken" ledger (see
  // _decaySoftExclusions above). A ref, not state: nothing renders it, so making
  // it state would only buy an extra render per AI request.
  var softExcludedRef = useRef(loadSoftExclusions(getActiveTenantSlug()));
  var [loading, setLoading] = useState(false);
  // AI-ASKAI-DOUBLE-FIRE-GUARD — synchronous in-flight flag for askAI.
  // `loading` is React state, so a double-click/key-repeat before the next
  // re-render reads a stale `false` and can fire two concurrent AI calls
  // (duplicate spend against the tenant rate limit + a response-ordering race
  // where the older call's response clobbers the newer one's state). A ref is
  // read/written synchronously, so the second call bails before any state
  // update or network work. Lives here in the hook — never at App.jsx call
  // sites — so every current and future caller gets the guard structurally.
  var askingRef = useRef(false);
  var requestEpochRef = useRef(0);
  var columnRequestEpochRef = useRef(0);
  var latestPlanContextRef = useRef(null);
  latestPlanContextRef.current = {
    planA,
    planB,
    track,
    profile,
    trackB,
    profileB,
    ambitions,
    ambitionDetail,
    skills,
    ambitionCode,
    profession: findProfession(ambitionCode),
  };
  var [aiProgress, setAiProgress] = useState("");
  var [aiError, setAiError] = useState("");
  var [refinePrompt, setRefinePrompt] = useState("");
  var [aiCallsLeft, setAiCallsLeft] = useState(null); // null = unknown (not signed in / first load)
  var [aiCourseStats, setAiCourseStats] = useState({});
  // Which server prompt version produced the current aiSug batch (see C4 —
  // api/_lib/assembleContext.js's PROMPT_VERSION) — echoed back on accept so
  // ai_accepted events are joinable to the ai_call event that produced them.
  var [aiPromptVersion, setAiPromptVersion] = useState(initialAiPromptVersion);
  // Transient UI-facing note: unresolvable/hallucinated suggestion codes
  // dropped client-side, server-reported verification repairs, or pending
  // suggestions dropped/adjusted after a card was accepted (see
  // reconcileAfterAccept below). App.jsx renders this near the AI panel.
  var [aiNotice, setAiNotice] = useState("");

  // Clears every piece of state that belongs to ONE answer. Extracted from
  // askAI (which has always started this way) and exported, because there is a
  // second caller now: App.jsx drops the suggestions when the student changes
  // their start term, since every card was reasoned in the old calendar.
  //
  // It must live here rather than being spelled out at the call site. Four of
  // these setters — setAiPromptVersion, setAiCourseStats, setAiProgress,
  // setRefinePrompt — are deliberately NOT in this hook's returned setter list,
  // so an App-side copy of the list is not merely duplicated, it is impossible
  // to complete. aiPromptVersion is the one that bites: App.jsx persists it to
  // localStorage, so a partial clear leaves a prompt version stamped on a
  // student who has no suggestions at all.
  //
  // Deliberately does NOT touch `loading` — askAI turns that ON around this
  // call, and the intake caller is not starting a request.
  function resetSuggestions() {
    setAiSug([]);
    setAiR("");
    setAiReasonings({});
    setAiTargetQ({});
    setAiProvenance({});
    setAiQuality({});
    setAiRemoveSug([]);
    setAiMoveSug([]);
    setAiError("");
    setRefinePrompt("");
    setAiCourseStats({});
    setAiProgress("");
    setAiNotice("");
    setAiPromptVersion(null);
  }

  function askAI(extra, planBMode, trackOverride, profileOverride, agentMode, targetCategories, planOverride, source) {
    // In-flight guard (see askingRef above): drop re-entrant calls while a
    // previous askAI is still running; cleared by _askAIStart on every exit
    // path (promise .finally on both transports + the sync-throw catch here),
    // so a genuine follow-up call after the previous one settles still works.
    if (askingRef.current) return;
    askingRef.current = true;
    try {
      _askAIStart(extra, planBMode, trackOverride, profileOverride, agentMode, targetCategories, planOverride, source);
    } catch (err) {
      // A synchronous throw before either transport call was reached would
      // otherwise leave the guard stuck true and permanently disable askAI
      // for the session.
      askingRef.current = false;
      throw err;
    }
  }

  function _askAIStart(
    extra,
    planBMode,
    trackOverride,
    profileOverride,
    agentMode,
    targetCategories,
    planOverride,
    source
  ) {
    // W4 latency. ai_suggested stays HERE, at the start, because it is the
    // funnel's denominator: moving it to completion would silently drop every
    // request that failed, timed out or was abandoned, and the acceptance rate
    // computed against it would quietly inflate. So the clock starts alongside
    // it and a matching ai_completed carries the timings. t0 is the click, not
    // the network call ~400 lines below, so duration_ms is the wait the
    // student actually experiences, prompt assembly included.
    var aiMode = planBMode ? "planB" : "planA";
    var aiRefined = !!extra;
    var aiT0 = timingNow();
    var aiFirstFrameMs = null;
    var aiOutcome = "error";
    var aiStatus = null;
    // Declined-suggestion memory — age the ledger by one request and fold in
    // whatever the PREVIOUS round left on screen. Must run before
    // resetSuggestions() below clears `aiSug`. Codes already in either plan are
    // filtered out inside _decaySoftExclusions: those were taken, not ignored.
    softExcludedRef.current = _decaySoftExclusions(
      softExcludedRef.current,
      (aiSug || []).map((c) => c?.code),
      [...(planA || []), ...(planB || [])].map((p) => p?.course?.code)
    );
    saveSoftExclusions(getActiveTenantSlug(), softExcludedRef.current);
    var _softExclude = _softExcludeCodes(softExcludedRef.current);
    // prompt_len rather than a separate ai_refine_requested type: `refined`
    // already answers "do students iterate with AI?", and a second event for
    // the same click would double-count AI adoption against §8's thresholds.
    // The length is the only thing that type would have added. Length, not the
    // prompt — free text belongs in the request body, not in an events row an
    // admin page renders.
    trackEvent("ai_suggested", {
      mode: aiMode,
      refined: aiRefined,
      prompt_len: typeof extra === "string" ? extra.length : 0,
      // Where the student asked from: "browse" once featureFlags.aiInBrowse is on,
      // "panel" for the accordion and every other caller (Plan B, the coach fix
      // buttons). Not a new event name — accept rate per surface is a breakdown
      // of the same funnel.
      source: source || "panel",
      // Declined-suggestion memory: how many codes this request asked the
      // server to skip because an earlier round already showed them. A count,
      // never the codes — an events row an admin page renders is the wrong
      // place for a student's course list.
      soft_excluded: _softExclude.length,
    });
    setLoading(true);
    resetSuggestions();
    var activeTrack = planBMode ? trackOverride || trackB || track : track;
    var activeProfile = planBMode ? profileOverride || profileB || profile : profile;
    var basePlan = planOverride || (planBMode ? planB || [] : planA);
    var requestEpoch = ++requestEpochRef.current;
    var requestSignature;
    var _selProf = findProfession(ambitionCode);
    // Everything derived from the live plan/catalogue/rules — the elective
    // pool the model may see, the EC band, the removal plan and the structured
    // context sent to the server. Pure, and unit-tested in
    // src/lib/suggestionRequest.test.js.
    var _req = buildSuggestionRequest({
      basePlan: basePlan,
      activeTrack: activeTrack,
      activeProfile: activeProfile,
      allCourses: C,
      tracks: TRACKS,
      rulesConfig: getRulesConfig(),
      extra: extra,
      targetCategories: targetCategories || [],
      intent: {
        skills: skills,
        ambitions: ambitions,
        ambitionDetail: ambitionDetail,
        // Career ambition, kept structured (never rendered to prose here):
        // the rich profession profile if one was selected, else the plain
        // free-text ambitions field.
        profession: _selProf,
      },
      periodCount: periodCount != null ? periodCount : 4,
      splitCourseCodes: splitCourseCodes,
      offset: offset,
      // Read from tenantFlags, NOT from rulesConfig: /api/tenants ships the raw
      // rules_config column, so the client never sees a key the server surfaces
      // into rulesConfig. See src/lib/tenantFlags.js's _borrowedElectives.
      borrowedElectives: _borrowedElectives,
    });
    var {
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
      ctxPlan,
      ctxIntent,
    } = _req;
    // At the EC ceiling an add-only request can only come back 422
    // total_ec_high. A typed request (e.g. "replace X with Y") and coach mode
    // still go through; a Browse search term is only a topic, so it is still
    // add-only. ai_suggested above has already fired for this click, so close
    // it with ai_completed to keep the funnel's denominator matched.
    var typedRequest = typeof extra === "string" && extra.trim() && source !== "browse";
    if (_req.atEcCeiling && !agentMode && !typedRequest) {
      setLoading(false);
      setAiError(
        t(
          "Your plan is at the EC limit, so the AI can't add more courses. Remove a course to make room, then ask again."
        )
      );
      askingRef.current = false;
      trackEvent("ai_completed", {
        mode: aiMode,
        refined: aiRefined,
        outcome: "at_ceiling",
        duration_ms: msSince(aiT0),
        time_to_first_frame_ms: null,
        http_status: null,
      });
      return;
    }
    var planACodes = planBMode ? planA.map((p) => p.course.code) : [];
    // The signature exists to detect STUDENT EDITS between sending a request
    // and applying its answer — it is not prompt input. Feeding `ctxIntent`
    // in directly leaked a prompt-shaping decision into it: `ctxIntent`
    // blanks `ambitions` when a profession is selected (the prelude renders
    // the profession instead), while the response side below compares against
    // the raw `latest.ambitions`. With a profession selected and any ambitions
    // text present, the two could never match, so every answer was discarded
    // as "Your plan changed while the AI was working" even when nothing had.
    // Both sides now read the same raw fields.
    requestSignature = planRequestSignature(basePlan, activeTrack, activeProfile, {
      ambitions,
      ambitionDetail,
      skills,
      profession: _selProf,
      request: extra,
      targetCategories,
    });

    function _onAskAiError(err) {
      setLoading(false);
      setAiProgress("");
      if (err.message?.includes(`all ${AI_MONTHLY_CAP} AI suggestions`)) setAiCallsLeft(0);
      var em = err.message || "";
      var isTechnical =
        em.startsWith("Invalid API response") ||
        em.startsWith("No JSON object") ||
        em.startsWith("Malformed JSON") ||
        em.startsWith("Unexpected response");
      // W3-5/M6 — distinguish 429/503/timeout/connectivity buckets (see
      // _classifyAgentError's doc comment) before falling back to the generic
      // technical vs. raw-message behavior.
      var specific = _classifyAgentError(err);
      setAiError(
        specific
          ? t(specific)
          : isTechnical
            ? t("Something went wrong. Please try again in a moment.")
            : em || t("Could not reach AI. Please try again.")
      );
    }

    // Plan B mode: codes already used in Plan A that the AI should avoid
    // repeating. Sent as plain data (never prose) — api/_lib/assembleContext.js's
    // buildSuggestionPrelude renders the actual "PLAN B: Suggest DIFFERENT
    // courses from: …" prompt line server-side. H5 — union'd with this
    // student's accumulated dismissedCodes (any mode, not just Plan B) so a
    // "Regenerate"/refine call never re-surfaces a card they explicitly ✕'d;
    // the server merges this with its own ai_dismissed_courses read and
    // applies the retrieval penalty/hard-exclude (api/_lib/courseRetrieval.js).
    var _excludeCodes = Array.from(
      new Set([...(planBMode && planACodes.length > 0 ? planACodes : []), ...dismissedCodes])
    );

    // Phase 2 + this change: the tool-calling agent (api/agent.js) builds
    // its entire suggest-mode system prompt — track/profile/ambitions/
    // skills/EC-status framing AND the HARD CONSTRAINTS/etc. block Phase 1
    // already assembled server-side — from the same structured
    // plan/rulesConfig/allCourses/intent sent below (see
    // api/_lib/assembleContext.js's buildSuggestionPrelude). `message` is
    // now just the student's free-text request, if any: for suggest mode
    // that's `extra` verbatim (or "", meaning "no specific request"); for
    // coach mode (agentMode === "coach", from App.jsx's fixConflicts flow)
    // `extra` IS the actual coaching instruction and is still sent verbatim
    // — api/agent.js only rebuilds the message for suggest mode.
    callAgent(
      {
        mode: agentMode || "suggest",
        message: extra || "",
        tenantName: tenantName || "",
        plan: ctxPlan,
        intent: ctxIntent,
        ecTargetMin: ecTarget.min,
        excludeCodes: _excludeCodes,
        // Declined-suggestion memory — codes only, capped, and kept SEPARATE
        // from excludeCodes on purpose: excludeCodes renders the "PLAN B:
        // Suggest DIFFERENT courses from…" prose server-side, and these are not
        // Plan A codes. api/_lib/agentHandler.js merges the two (plus this
        // student's server-recorded dismissals) into one exclusion set.
        ...(_softExclude.length ? { softExcludeCodes: _softExclude } : {}),
        targetCategories: targetCategories || [],
        ...(getLocale() === "de" ? { locale: "de" } : {}),
        ...(periodCount != null ? { periodCount } : {}),
        ...(Array.isArray(splitCourseCodes) && splitCourseCodes.length ? { splitCourseCodes } : {}),
        // "Suggest for me" shows SUGGEST_BATCH_SIZE cards per click; the next
        // click brings the next batch. Plan B, coach mode and the column
        // suggestions need the whole package, so they send nothing.
        ...(source === "browse" && !planBMode && !agentMode ? { maxAdds: SUGGEST_BATCH_SIZE } : {}),
      },
      (evt) => {
        setAiProgress(agentStepLabel(evt));
      },
      () => {
        aiFirstFrameMs = msSince(aiT0);
      }
    )
      .then((data) => {
        const latest = latestPlanContextRef.current;
        // Track/profile mirror the request side's override precedence (see
        // activeTrack/activeProfile above): those overrides are derived values
        // with no live state behind them, and reading trackB/profileB here made
        // a Plan B generation report a phantom edit. The PLAN is different:
        // every planOverride caller also setPlanB()s that same array first, so
        // the live plan is the override unless the student edited it while the
        // AI worked. Comparing the override with itself would hide that edit.
        const latestPlan = planBMode ? latest.planB || [] : latest.planA;
        const latestTrack = planBMode ? trackOverride || latest.trackB || latest.track : latest.track;
        const latestProfile = planBMode ? profileOverride || latest.profileB || latest.profile : latest.profile;
        if (
          requestEpoch !== requestEpochRef.current ||
          requestSignature !==
            planRequestSignature(latestPlan, latestTrack, latestProfile, {
              ambitions: latest.ambitions,
              ambitionDetail: latest.ambitionDetail,
              skills: latest.skills,
              profession: latest.profession,
              request: extra,
              targetCategories,
            })
        ) {
          setLoading(false);
          setAiProgress("");
          setAiError(t("Your plan changed while the AI was working. Please generate fresh suggestions."));
          aiOutcome = "discarded";
          return;
        }
        // The server resolves the intake offset from the membership row on
        // every request and never trusts the one we sent, so a browser tab
        // left open while the student changed their start term elsewhere gets
        // a CORRECT answer expressed in columns this tab would draw under the
        // wrong calendar headings — and applySuggestions' own legality checks
        // would silently discard most of it. Refuse instead of half-rendering.
        //
        // `!= null` deliberately: a response predating this field (a cache
        // entry written by the previous deploy) means "cannot tell", and the
        // old behaviour is the right fallback there. 0 is a real value.
        //
        // `offsetKnown` is what keeps this from firing on a DISAGREEMENT THAT
        // IS NOT ONE. useIntake resolves to offset 0 whenever its read fails or
        // has not landed yet — deliberately, since the planner is fully usable
        // there — so a spring student whose intake read 500s, or who clicks Ask
        // AI before it resolves, has 0 client-side while the server correctly
        // resolves 2. Without this gate every such call would die on "your
        // start term changed in another tab", which never happened and which
        // reloading does not fix: the AI would be hard-blocked for as long as
        // the read keeps failing. When the offset is merely a fallback we apply
        // the answer as before rather than blocking on it.
        if (offsetKnown && data._offset != null && data._offset !== offset) {
          setLoading(false);
          setAiProgress("");
          setAiError(t("Your start term changed in another tab. Reload the page before asking AI again."));
          aiOutcome = "discarded";
          return;
        }
        applySuggestions(
          {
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
            // IDE spec S3.3: keep a server-stamped year-2 period at offset 0.
            yearAware: isYearLayout(),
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
          },
          data.reasoning,
          data.courses,
          data.remove,
          data.verification,
          data._courseQuality,
          data.move
        );
        if (data._aiRemaining != null) setAiCallsLeft(data._aiRemaining);
        if (data._courseStats) setAiCourseStats(data._courseStats);
        setAiPromptVersion(data.promptVersion || null);
        setLoading(false);
        setAiProgress("");
        // A 200-OK response the server itself flagged degraded (the model
        // contributed nothing usable, or even the deterministic repair
        // couldn't produce a valid/complete suggestion — see agentHandler.js's
        // verificationMeta.degraded) is not a success: it applied cleanly but
        // gave the student nothing worth having. Distinct from "error"
        // (reserved for a thrown/never-resolved request) so analytics can
        // tell "the call failed" apart from "the call worked but the AI had
        // nothing to offer" — docs/analytics-spec.md §5.5.
        aiOutcome = data.verification?.degraded ? "degraded" : "success";
      })
      .catch((err) => {
        // Numeric status only, and only on the pre-stream branch that has a
        // real one — a mid-stream error frame arrives on an already-committed
        // 200 (see callAgent). Never the message: it is model/server prose.
        var errEvent = _aiErrorEvent(err, aiMode);
        aiStatus = errEvent.status_code;
        // docs/analytics-spec.md §10 tile 15 (AI error rate). See _aiErrorEvent
        // above for why this is not a duplicate of quality_api_error.
        trackEvent("quality_ai_error", errEvent);
        _onAskAiError(err);
      })
      .finally(() => {
        askingRef.current = false;
        // In .finally, so it fires exactly once per askAI on all three exits —
        // success, discarded-because-the-plan-changed, and error. aiOutcome
        // starts at "error" so an exception thrown inside .then is classified
        // by what happened rather than by where it was caught.
        trackEvent("ai_completed", {
          mode: aiMode,
          refined: aiRefined,
          outcome: aiOutcome,
          duration_ms: msSince(aiT0),
          time_to_first_frame_ms: aiFirstFrameMs,
          http_status: aiStatus,
        });
      });
    return;
  }

  // H5 (reject signal) — student explicitly dismissed a suggestion card (✕),
  // as opposed to just not clicking Add. Optimistic: the card is removed from
  // every pending-suggestion piece of state immediately, before the network
  // call settles. Persisted to dismissedCodes (localStorage, see above) so
  // every subsequent askAI call in this session already excludes it; a
  // signed-in student's dismissal is ALSO written server-side
  // (POST /api/ai-feedback) so it survives across devices/sessions via
  // api/_lib/assembleContext.js's dismissedCodes read.
  function dismissSuggestion(code, source) {
    trackEvent("ai_dismissed", {
      code,
      qualityScore: aiQuality[code]?.score || null,
      promptVersion: aiPromptVersion,
      // Same "browse" | "panel" breakdown ai_accepted and ai_suggested carry,
      // so dismiss rate per surface divides by the right denominator. Without
      // it, a ✕ from the Browse block and one from the accordion were
      // indistinguishable.
      source: source || "panel",
    });
    // An explicit ✕ supersedes the soft "already shown" memory — drop it so the
    // same code is not counted twice in ai_suggested's soft_excluded.
    var _hadSoft = softExcludedRef.current[code] !== undefined;
    var _nextLedger = { ...softExcludedRef.current };
    delete _nextLedger[code];
    if (_hadSoft) {
      softExcludedRef.current = _nextLedger;
      saveSoftExclusions(getActiveTenantSlug(), _nextLedger);
    }
    setAiSug((prev) => prev.filter((c) => c.code !== code));
    setAiReasonings((prev) => {
      var next = { ...prev };
      delete next[code];
      return next;
    });
    setAiTargetQ((prev) => {
      var next = { ...prev };
      delete next[code];
      return next;
    });
    setAiProvenance((prev) => {
      var next = { ...prev };
      delete next[code];
      return next;
    });
    setDismissedCodes((prev) => {
      if (prev.indexOf(code) >= 0) return prev;
      var next = [...prev, code];
      saveDismissedCodes(getActiveTenantSlug(), next);
      return next;
    });
    try {
      if (!isPublicVisitor() && typeof window !== "undefined" && window.Clerk?.session) {
        window.Clerk.session
          .getToken()
          .then((token) => {
            if (!token) return null;
            return apiFetch("/api/ai-feedback", {
              method: "POST",
              headers: { Authorization: `Bearer ${token}` },
              body: { tenant: getActiveTenantSlug(), action: "dismiss", courseCode: code },
            });
          })
          .catch(() => {
            // Best-effort — the localStorage list above already has this
            // dismissal for the rest of the session regardless of whether
            // the server write succeeded.
          });
      }
    } catch (_) {}
  }

  // Fired (fire-and-forget) when "About You" is continued on module-columns
  // tenants: asks the AI to pick a rule-compliant set of mastermodule courses
  // across the SPO columns, then tags those courses "Suggested by AI Coach" on the
  // Columns page with a hover reason. Silent on any failure — no tags shown,
  // no error banner (see plan doc for the fallback contract).
  function fetchColumnSuggestions() {
    const requestEpoch = ++columnRequestEpochRef.current;
    const columnRequest = "Suggest a rule-compliant set of master-module courses across the required module columns.";
    const requestSignature = planRequestSignature(planA, track, profile, {
      ambitions,
      ambitionDetail,
      skills,
      profession: findProfession(ambitionCode),
      request: columnRequest,
      targetCategories: ["mastermodule"],
    });
    setColSugLoading(true);
    setColSugError("");
    var rc = getRulesConfig();
    var columns = rc.moduleColumns || [];
    var mmCourses = C.filter((c) => c.category === "mastermodule");
    if (columns.length === 0 || mmCourses.length === 0) {
      setColSug({});
      setColSugLoading(false);
      return;
    }
    // No EC room left: this call only ever reads added courses, so the agent
    // can only answer 422 total_ec_high (TUM pilot: 14 of these from one
    // student's Continue presses). Unlike the Suggest path there is no removal
    // answer to wait for, so an over-limit plan is blocked too. Same plan
    // basis as reconcileAfterAccept below.
    var colHc = computePlanConstraints(
      withSpanOverrides(planA, splitCourseCodes != null ? splitCourseCodes : []),
      rc,
      C,
      [],
      new Set(),
      periodCount != null ? periodCount : 4
    );
    if (computeEcTarget(colHc, { targetCategories: ["mastermodule"] }).max <= 0) {
      setColSug({});
      setColSugLoading(false);
      setColSugError(
        "Your plan is at the EC limit, so the AI can't add more courses. Remove a course to make room, then ask again."
      );
      return;
    }
    var _selProf = findProfession(ambitionCode);
    callAgent({
      mode: "suggest",
      message: columnRequest,
      tenantName: tenantName || "",
      plan: planA,
      intent: {
        trackCode: track || null,
        profileCode: profile || null,
        ambitions,
        ambitionDetail,
        skills,
        profession: _selProf ? { name: _selProf.name, desc: _selProf.desc || "", skills: _selProf.skills || [] } : null,
      },
      excludeCodes: planA.map((entry) => entry.course.code),
      targetCategories: ["mastermodule"],
      ...(getLocale() === "de" ? { locale: "de" } : {}),
      ...(periodCount != null ? { periodCount } : {}),
      ...(Array.isArray(splitCourseCodes) && splitCourseCodes.length ? { splitCourseCodes } : {}),
    })
      .then((data) => {
        const latest = latestPlanContextRef.current;
        if (
          requestEpoch !== columnRequestEpochRef.current ||
          requestSignature !==
            planRequestSignature(latest.planA, latest.track, latest.profile, {
              ambitions: latest.ambitions,
              ambitionDetail: latest.ambitionDetail,
              skills: latest.skills,
              profession: latest.profession,
              request: columnRequest,
              targetCategories: ["mastermodule"],
            })
        ) {
          setColSugError("Your plan changed while the AI was working. Generate module suggestions again.");
          return;
        }
        var raw = Array.isArray(data.courses) ? data.courses : [];
        setColSug(validateColumnSuggestions(raw, mmCourses, columns));
      })
      .catch((err) => {
        if (requestEpoch !== columnRequestEpochRef.current) return;
        // W3-5/M6 (F5.2) — used to silently set {} with zero visible
        // feedback; the columns page previously just showed no "Suggested by
        // AI Coach" tags at all, indistinguishable from "the AI genuinely
        // had nothing to suggest." A rate-limit/circuit-breaker/network
        // failure here is common on TUM SPO tenants (this call is still fired
        // automatically from the module-columns Continue, competing for the
        // same budget as the main suggest/coach calls) and deserves the same
        // visible-error treatment as the main AI panel gets.
        setColSug({});
        setColSugError(
          _classifyAgentError(err) || t("Couldn't get AI module suggestions — you can still pick manually.")
        );
      })
      .finally(() => {
        if (requestEpoch === columnRequestEpochRef.current) setColSugLoading(false);
      });
  }

  // Called by App.jsx's addToPlan/tryRemove (Plan A) right after a single AI
  // suggestion card is accepted (add or remove) and the plan has already been
  // updated — `updatedPlan` is the new plan array, computed synchronously by
  // the caller since React state setters are async. Re-derives the hard
  // constraints for the NEW plan state and re-runs reconcileToBand over the
  // still-pending suggestion cards (aiSug), so a pending suggestion that would
  // now overshoot the EC band or whose category is already satisfied by what
  // was just accepted gets dropped/adjusted instead of staying stale on
  // screen. Also drops any pending removal suggestion that no longer applies
  // (already removed, or the plan is no longer overloaded). No-op when there
  // are no pending suggestions to reconcile.
  //
  // opts.acceptedCodes: removals the caller has just applied (a swap, or the
  // paired removal of an add) — dropped silently, they are not "changes".
  // opts.notice: the caller's own confirmation ("Swapped X for Y."). Passed in
  // rather than set beforehand, which this function then overwrote; when the
  // pass does change something the two are shown together.
  function reconcileAfterAccept(updatedPlan, opts) {
    var acceptedCodes = new Set(opts?.acceptedCodes || []);
    var callerNotice = opts?.notice || "";
    if (aiSug.length === 0 && aiRemoveSug.length === 0 && aiMoveSug.length === 0) {
      if (callerNotice) setAiNotice(callerNotice);
      return;
    }
    var rulesConfig = getRulesConfig();
    // Same normalization + n-window as buildSuggestionRequest above: wrap the
    // raw plan with the live split list and thread periodCount, so the
    // post-accept reconciliation never truncates an n>4 plan's EC math to the
    // default 4-period window (client/server apply-guard parity).
    var hc = computePlanConstraints(
      withSpanOverrides(updatedPlan, splitCourseCodes != null ? splitCourseCodes : []),
      rulesConfig,
      C,
      [],
      new Set(),
      periodCount != null ? periodCount : 4
    );
    var categoryTargets = computeCategoryTargets(hc);
    var ecTarget = computeEcTarget(hc, {});
    var noticeNeeded = false;
    var planCodes = new Set(updatedPlan.map((p) => p.course.code));
    var rm2 = {};
    var tq2 = {};
    var pv2 = {};
    var quality2 = {};
    // Still-pending add suggestions, re-reconciled against the updated plan.
    // No pool (`[]`) passed to reconcileToBand — this pass only trims/
    // rebalances what's already pending, it never pulls in fresh courses the
    // student hasn't seen.
    var pendingSugs = _pendingAfterAccept(aiSug, planCodes, {
      aiReasonings: aiReasonings,
      aiProvenance: aiProvenance,
      aiQuality: aiQuality,
    });
    // A swap's add is not a pure addition: its removal pays for it. At the
    // minimum total the band leaves only a few EC for additions (2 on TUM, 5 on
    // TU Delft), so trimming swap adds against it deleted them on the next
    // unrelated accept. They go through untouched.
    var swapAdds = swapPartnerCodes(
      aiRemoveSug,
      updatedPlan,
      pendingSugs.map((s) => s.course)
    );
    var bandSugs = pendingSugs.filter((s) => !swapAdds.has(s.course.code));
    var reconciledBand = reconcileToBand(bandSugs, hc, {
      ecTarget: ecTarget,
      categoryTargets: categoryTargets,
      pool: [],
      periodCount: periodCount != null ? periodCount : 4,
      offset: offset,
    });
    var reconciled = reconciledBand.concat(pendingSugs.filter((s) => swapAdds.has(s.course.code)));
    var stillOverloaded =
      (hc.quarterHeadroom || []).some((q) => q.overBy > 0) || (hc.categoryHeadroom || []).some((c) => c.ecOverMax > 0);
    // A swap removal survives while its add is still pending or planned — see
    // _pendingRemovalsAfterAccept.
    var filteredRemovals = _pendingRemovalsAfterAccept(
      aiRemoveSug,
      updatedPlan,
      stillOverloaded,
      new Set(reconciled.map((s) => s.course.code))
    );

    // Compared against the band pass's own input, not aiSug: pendingSugs is
    // aiSug minus the course just accepted, so `!== aiSug.length` was true on
    // every single accept and fired "Suggestions updated to match your plan."
    // every time, even when the band pass changed nothing. The notice means
    // "the band pass altered what was pending", so it must measure that pass.
    if (bandSugs.length > 0 && reconciledBand.length !== bandSugs.length) {
      noticeNeeded = true;
    }
    if (aiSug.length > 0) {
      setAiSug(reconciled.map((s) => s.course));
      reconciled.forEach((s) => {
        rm2[s.course.code] = s.reason;
        if (aiTargetQ[s.course.code]) tq2[s.course.code] = aiTargetQ[s.course.code];
        // Preserve whatever the card already had; anything reconcileToBand
        // swapped/topped up itself has no provenance of its own — default
        // those to "auto" (same rule applySuggestions uses).
        pv2[s.course.code] = s.provenance || "auto";
        quality2[s.course.code] = s.quality || null;
      });
      setAiReasonings(rm2);
      setAiTargetQ(tq2);
      setAiProvenance(pv2);
      setAiQuality(quality2);
    }
    if (aiRemoveSug.length > 0 && filteredRemovals.length !== aiRemoveSug.length) {
      setAiRemoveSug(filteredRemovals);
      // A removal the caller just applied is not a change worth announcing.
      if (aiRemoveSug.some((r) => !filteredRemovals.includes(r) && !acceptedCodes.has(r.code))) noticeNeeded = true;
    }
    // A pending move is stale once its course has left the plan or already
    // sits where the card wanted it.
    var filteredMoves = aiMoveSug.filter((m) => {
      var entry = updatedPlan.find((p) => p.course.code === m.code);
      return !!entry && entry.assignedQ !== m.to;
    });
    if (aiMoveSug.length > 0 && filteredMoves.length !== aiMoveSug.length) {
      setAiMoveSug(filteredMoves);
      noticeNeeded = true;
    }
    var updatedNotice = noticeNeeded ? t("Suggestions updated to match your plan.") : "";
    var notice = [callerNotice, updatedNotice].filter(Boolean).join(" ");
    if (notice) setAiNotice(notice);
  }

  return {
    // state
    colSug,
    colSugLoading,
    colSugError,
    aiSug,
    aiR,
    aiReasonings,
    aiTargetQ,
    aiProvenance,
    aiQuality,
    aiRemoveSug,
    aiMoveSug,
    dismissedCodes,
    loading,
    aiProgress,
    aiError,
    refinePrompt,
    aiCallsLeft,
    aiCourseStats,
    aiNotice,
    aiPromptVersion,
    // setters consumed directly by App (plan clear, add-to-plan, configure/close, Plan B regen)
    setColSug,
    setColSugError,
    setAiSug,
    setAiR,
    setAiReasonings,
    setAiTargetQ,
    setAiProvenance,
    setAiQuality,
    setAiRemoveSug,
    setAiMoveSug,
    setAiError,
    setRefinePrompt,
    setAiNotice,
    // handlers
    resetSuggestions,
    askAI,
    fetchColumnSuggestions,
    reconcileAfterAccept,
    dismissSuggestion,
  };
}

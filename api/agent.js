// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

// /api/agent — the tool-calling AI coach (default path since 2026-06-30).
// Where api/chat.js sends one prompt and gets one shot back, this endpoint
// lets Gemini iterate — validate the plan, search the catalogue, check a
// prerequisite, re-validate — via api/_lib/agentLoop.js + api/_lib/agentTools.js,
// using the same unified context (api/_lib/assembleContext.js) Phase 1 built.
//
// Shares its auth/rate-limit/tenant-resolution/event-logging with api/chat.js
// via api/_lib/aiRequestGuard.js so the two endpoints can never drift: one
// agent run (however many internal tool hops) is metered as exactly one
// ai_call event, same limits as a chat.js call: 50/hour + 50/month per
// signed-in user (both enforced concurrently). Signed-out callers get 401.
//
// Mode A (the path src/App.jsx exercises for chat.js): the client sends the
// live `plan`/`rulesConfig`/`allCourses`/`intent` in the request body.
// Mode B: the client sends `planId` instead — api/_lib/hydratePlan.js loads
// and tenant/owner-checks the saved plan, enriches its courses, and derives
// the same shape Mode A would have sent, for advisor/coordinator surfaces
// that coach a stored plan without holding its live state in the browser.
//
// Phase 3: when the request body sets `stream:true`, this endpoint switches
// to Server-Sent Events — one `{type:"tool",name,status}` frame per agent
// hop (via runAgent's onToolStep hook) so the client can show a progress line
// ("Checking prerequisites…") during multi-hop coach/review runs, followed by
// a terminal `{type:"result",...}` frame carrying the exact same payload the
// non-streaming path returns. Everything before the first `res.write` (auth,
// rate limit, validation) still answers with a plain JSON error response —
// streaming only starts once we know the agent run is actually proceeding.
//
// The handler below is a thin orchestrator over api/_lib/agentHandler.js,
// which holds the actual request-validation / tenant-resolution / prompt-
// assembly+agent-loop / verify-repair / persistence logic (extracted,
// behavior-preserving split — see that file's doc comment).

import {
  buildAndRunAgent,
  MODE_CONFIG,
  parseAgentRequest,
  persistAgentResult,
  probeAgentSuggestCache,
  resolveAgentPlanAndTenant,
  sendSseEvent,
  verifyAndRepairAgentSuggestions,
} from "./_lib/agentHandler.js";
import {
  checkAiRateLimit,
  computeAiRemaining,
  guardTenantBudget,
  logGuardRejection,
  logRateLimitedEvent,
} from "./_lib/aiRequestGuard.js";
import { PROMPT_VERSION } from "./_lib/assembleContext.js";
import { getOrCreateUser, handleCorsAndMethod } from "./_lib/auth.js";
import { captureServerError } from "./_lib/sentry.js";
import { attachSuggestionQuality } from "./_lib/suggestionQuality.js";
import { withErrorHandler } from "./_lib/withErrorHandler.js";

// Vercel Functions config — a multi-hop sonnet/opus loop is comfortably
// <30s in practice, but the default timeout is tight for 5-6 DB-backed tool
// round-trips, so raise the ceiling as a guard (still far under the 300s max).
// Literal on purpose (Vercel reads it statically); must not exceed
// AI_ROUTE_MAX_DURATION_S in aiRequestGuard.js — agent.test.js asserts it.
export const config = { maxDuration: 60 };

async function handler(req, res) {
  // Captured before auth/rate-limit so durationMs on the eventual ai_call
  // event reflects the whole request, not just the agent run itself (C4 —
  // quality signal was computed but never logged; see PROMPT_VERSION above).
  const startedAt = Date.now();
  // W3-3/H7 — absolute run-level deadline, 5s under Vercel's own maxDuration
  // (60s, see `export const config` above) so there's headroom for the
  // platform to actually deliver the response after we're done. A coach run
  // can make several model calls (tool hops + forced-final + the corrective
  // verification retry below) each with their own ~55s AbortController
  // (aiProvider.js) — without a shared ceiling, worst case comfortably
  // exceeds maxDuration even though every individual call "succeeded" within
  // its own budget, and the function gets killed mid-stream with no terminal
  // SSE frame. Threaded into runAgent (agentLoop.js) and the corrective retry
  // call below; see their doc comments for exactly how the remaining budget
  // is spent.
  const deadlineMs = startedAt + 55_000;
  if (handleCorsAndMethod(req, res, ["POST", "OPTIONS"])) return;

  // 1. Auth + rate limit — identical gate to api/chat.js (api/_lib/aiRequestGuard.js).
  // Sign-in is mandatory. Auth errors propagate to withErrorHandler (500 + incident).
  const user = await getOrCreateUser(req);
  if (!user) return res.status(401).json({ error: "Sign-in required" });

  const guard = await checkAiRateLimit(req, user);
  if (!guard.ok) {
    await logGuardRejection(req, user, guard, req.body?.mode);
    return res.status(guard.status).json({ error: guard.error });
  }
  const { monthCount } = guard;
  // The guard reserved an in-flight slot (OPEN-32). Released explicitly the
  // moment this run's ai_call row exists (after persistAgentResult) or when no
  // row will be written (cache hit, every early return), BEFORE the response
  // goes out — a release queued after res.end can be dropped when the instance
  // freezes. The `finally` below is the backstop; the slot TTL is the backstop
  // for that.
  const releaseSlot = guard.release ?? (async () => {});

  try {
    // 2. Request validation/parsing.
    const parsed = parseAgentRequest(req);
    if (!parsed.ok) {
      await releaseSlot();
      return res.status(parsed.status).json({ error: parsed.error });
    }
    const {
      body,
      mode,
      message,
      planId,
      ecTargetMin,
      maxAdds,
      wantsStream,
      locale,
      excludeCodes,
      softExcludeCodes,
      targetCategories,
      rawPeriodCount,
      rawSplitCourseCodes,
    } = parsed;
    let { safePlan, safeRulesConfig, safeAllCourses, rawIntent } = parsed;

    // 3. Tenant + plan resolution (Mode A vs Mode B).
    const resolved = await resolveAgentPlanAndTenant({
      req,
      user,
      planId,
      safePlan,
      safeRulesConfig,
      rawIntent,
      body,
      rawPeriodCount,
      rawSplitCourseCodes,
    });
    if (!resolved.ok) {
      await releaseSlot();
      return res.status(resolved.status).json({ error: resolved.error });
    }
    const tenantId = resolved.tenantId;
    safePlan = resolved.safePlan;
    safeRulesConfig = resolved.safeRulesConfig;
    safeAllCourses = resolved.safeAllCourses;
    rawIntent = resolved.rawIntent;
    // Imported-progress reader (docs/archive/imported-progress-reader-scope.md §8
    // amendment 4) — [] / new Set() for Mode A, hydratePlanRow's split for
    // Mode B (see resolveAgentPlanAndTenant).
    const completedCredits = resolved.completedCredits;
    const completedCodes = resolved.completedCodes;
    // Multi-semester structure (docs/archive/multi-semester-structure-plan.md
    // §2) — already sanitized against the tenant's config by
    // resolveAgentPlanAndTenant (flag-OFF tenants always get periodCount=4,
    // splitCourseCodes=[]). Flows into the cache key, assembleContext,
    // agentCtx, and suggestionVerifier.
    const periodCount = resolved.periodCount;
    const splitCourseCodes = resolved.splitCourseCodes;
    // The PLAN OWNER's intake offset, resolved per request by hydratePlan.js
    // (0 for every tenant with featureFlags.intakeChoice off — today's rule).
    // Flows into the cache key, assembleContext, agentCtx and the verifier.
    const offset = resolved.offset || 0;

    const modeConfig = MODE_CONFIG[mode];
    const { model, finalTemperature, verify: shouldVerify } = modeConfig;

    // 4. Suggest-mode early cache probe.
    const cacheProbe = await probeAgentSuggestCache({
      mode,
      tenantId,
      user,
      monthCount,
      body,
      safePlan,
      safeRulesConfig,
      safeAllCourses,
      rawIntent,
      message,
      ecTargetMin,
      maxAdds,
      excludeCodes,
      softExcludeCodes,
      targetCategories,
      locale,
      model,
      finalTemperature,
      completedCredits,
      completedCodes,
      periodCount,
      splitCourseCodes,
      offset,
    });
    if (cacheProbe.hit) {
      await releaseSlot();
      if (wantsStream) {
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
        });
        sendSseEvent(res, { type: "result", ...cacheProbe.cached, _aiRemaining: cacheProbe.aiRemaining });
        return res.end();
      }
      return res.status(200).json({ ...cacheProbe.cached, _aiRemaining: cacheProbe.aiRemaining });
    }
    const suggestKey = cacheProbe.suggestKey;

    const budgetBlock = await guardTenantBudget(tenantId);
    if (budgetBlock) {
      await logRateLimitedEvent({
        tenantId,
        userId: user?.id || null,
        reason: budgetBlock.reason || "tenant_token_budget",
        mode: `agent:${mode}`,
        authed: !!user,
      });
      await releaseSlot();
      return res.status(budgetBlock.status).json({ error: budgetBlock.error });
    }

    // Headers go out now, right before the (potentially slow) agent run
    // starts — every earlier failure (bad mode, missing message, rate limit)
    // still answers with a plain JSON error above this line.
    if (wantsStream) {
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
      });
    }

    // 5. Prompt assembly + AI loop invocation.
    const runResult = await buildAndRunAgent({
      res,
      wantsStream,
      mode,
      message,
      body,
      user,
      tenantId,
      safePlan,
      safeRulesConfig,
      safeAllCourses,
      rawIntent,
      ecTargetMin,
      maxAdds,
      excludeCodes,
      softExcludeCodes,
      targetCategories,
      locale,
      deadlineMs,
      modeConfig,
      completedCredits,
      completedCodes,
      // Reuse the dismissal list the cache probe already fetched.
      preDismissedCodes: cacheProbe.preDismissedCodes,
      periodCount,
      splitCourseCodes,
      offset,
    });
    const { ok, status, data, hops, assembled, agentCtx, rankedTopUpPool, system, userTurnContent } = runResult;

    // 6. Verify / corrective-retry / deterministic repair.
    const verified = await verifyAndRepairAgentSuggestions({
      res,
      wantsStream,
      ok,
      data,
      shouldVerify,
      safePlan,
      safeRulesConfig,
      safeAllCourses,
      assembled,
      system,
      userTurnContent,
      model,
      finalTemperature,
      max_tokens: runResult.max_tokens,
      deadlineMs,
      tenantId,
      rankedTopUpPool,
      maxAdds,
      completedCredits,
      completedCodes,
      // The exact union buildAndRunAgent told the model to avoid (dismissals ∪
      // Plan-B codes ∪ the codes an earlier round already showed this student)
      // — computed there, never re-derived here, so the prompt, this hard
      // post-filter and the deterministic top-up's own exclude set in
      // src/lib/planSolver.js can never disagree about what was declined.
      excludeCodes: runResult.effectiveExcludeCodes || agentCtx.dismissedCodes || [],
      // Headroom-capped format the first call already used — see
      // buildSuggestionResponseFormat in api/_lib/aiSchemas.js.
      responseFormat: runResult.responseFormat,
      outputInstruction: runResult.outputInstruction,
      requestedSwapCodes: runResult.requestedSwapCodes,
      periodCount,
      offset,
      locale,
    });
    const {
      parsed: parsedFinal,
      courses: verifiedCourses,
      remove,
      move,
      finalUsage,
      verifyStatus,
      verificationMeta,
      repairDefects,
    } = verified;
    const scoredCourses = attachSuggestionQuality({
      suggestions: verifiedCourses,
      allCourses: safeAllCourses,
      plan: safePlan,
      intent: rawIntent,
      rulesConfig: safeRulesConfig,
      completedCodes,
    });
    const courses = scoredCourses.map(({ quality: _quality, ...course }) => course);
    const courseQuality = Object.fromEntries(scoredCourses.map((course) => [course.code, course.quality]));
    // Three different degraded reasons, only one of which is ever hard-blocked:
    //
    //   "repair_incomplete" — the final SET is defective (an add that doesn't
    //     exist / isn't eligible / violates a prereq, or a blocking finding the
    //     adds introduce). Serving it would put a misleading plan in front of
    //     the student, so it stays a hard failure.
    //   "no_model_output"  — the set is valid; only its provenance is degraded
    //     (deterministic picks rather than a tailored answer). Withholding a
    //     valid suggestion helps nobody: serve it with the flag attached and
    //     let the client caption it, which it already does.
    //   "plan_incomplete"  — the repair changed NOTHING and the plan is still
    //     incomplete for a reason that predates this call (an EC band it was
    //     already outside of, a pre-existing category/column gap, etc — see
    //     agentHandler.js's repairEmptyIncomplete doc comment). NOT the same
    //     as "repair_incomplete": nothing the AI did is defective, there was
    //     simply nothing left to safely add. Served the same as
    //     "no_model_output" — this used to share "repair_incomplete" and its
    //     hard block, which is exactly the dead end ("The AI could not
    //     produce a fully verified repair. Manual review is required.") the
    //     2026-08-07/2026-09-07 tudelft incidents traced back here.
    //
    // Plus the genuinely empty-handed case, which fails closed either way.
    // Gating on `degraded` alone also 422'd coach mode, whose deliverable IS
    // the reasoning: advice with no course changes is a normal coach answer.
    const nothingToServe =
      courses.length === 0 && remove.length === 0 && move.length === 0 && !(parsedFinal.reasoning || "").trim();
    const suggestionInvalid = verificationMeta?.degradedReason === "repair_incomplete";
    const verificationBlocked = shouldVerify && verificationMeta?.degraded && (suggestionInvalid || nothingToServe);

    // 7. DB persistence + response caching + analytics logging.
    const { courseStats } = await persistAgentResult({
      ok,
      status,
      hops,
      courses: verificationBlocked ? [] : courses,
      remove: verificationBlocked ? [] : remove,
      move: verificationBlocked ? [] : move,
      courseQuality: verificationBlocked ? {} : courseQuality,
      parsed: parsedFinal,
      finalUsage,
      verifyStatus,
      verificationMeta,
      repairDefects,
      shouldVerify,
      mode,
      tenantId,
      user,
      model,
      startedAt,
      offset,
      suggestKey: verificationBlocked ? null : suggestKey,
      safePlan,
      safeAllCourses,
      assembled,
      agentCtx,
    });
    await releaseSlot();

    if (!ok) {
      // `data` is runAgent's internal result object ({text, usage, stopReason}),
      // not a message. Sending it as `error` put the run's token counts on the
      // wire and rendered as "[object Object]" in any UI that treats `error` as
      // text — every other error response on this route sends a string.
      const errorText =
        data?.stopReason === "deadline_exceeded"
          ? "The AI took too long to respond. Please try again."
          : data?.stopReason === "circuit_open"
            ? "The AI is temporarily unavailable. Please try again shortly."
            : "The AI request failed. Please try again.";
      const payload = { error: errorText, stopReason: data?.stopReason };
      if (wantsStream) {
        sendSseEvent(res, { type: "error", ...payload });
        return res.end();
      }
      return res.status(status).json(payload);
    }

    if (verificationBlocked) {
      const error = "The AI could not produce a fully verified repair. Manual review is required.";
      const payload = { error, verification: verificationMeta };
      if (wantsStream) {
        sendSseEvent(res, { type: "error", ...payload });
        return res.end();
      }
      return res.status(422).json(payload);
    }

    const aiRemaining = computeAiRemaining({ user, monthCount });
    const result = {
      reasoning: parsedFinal.reasoning || "",
      courses,
      remove,
      move,
      _aiRemaining: aiRemaining,
      _courseStats: courseStats ?? undefined,
      _courseQuality: courseQuality,
      _hops: hops,
      // The intake offset this answer was actually computed at, resolved from
      // the plan owner's membership row (never from the request body). The
      // client compares it against its own and refuses to render a mismatch:
      // a browser tab left open while the student changed their start term
      // elsewhere would otherwise draw a correct answer under column headings
      // that mean different calendar terms. Always present, 0 included, so
      // "absent" unambiguously means "server too old to tell us".
      _offset: offset,
      promptVersion: PROMPT_VERSION,
      ...(shouldVerify ? { verification: verificationMeta } : {}),
    };
    if (wantsStream) {
      sendSseEvent(res, { type: "result", ...result });
      return res.end();
    }
    return res.status(200).json(result);
  } catch (err) {
    await releaseSlot();
    console.error("[agent]", err);
    await captureServerError(err, { route: "/api/agent", userId: user?.id });
    // If SSE headers already went out, a JSON error body would be invalid —
    // surface the failure as a terminal error frame on the open stream instead.
    if (res.headersSent) {
      sendSseEvent(res, { type: "error", error: "Internal server error" });
      return res.end();
    }
    return res.status(500).json({ error: "Internal server error" });
  } finally {
    await releaseSlot();
  }
}

export default withErrorHandler(handler, { scope: "ai" });

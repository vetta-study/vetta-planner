// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

// /api/chat — one-shot Gemini proxy for signed-in users, with DB-backed rate limits.
//
// Behaviour:
//   - Requires a Clerk session: 401 before any rate-limit or DB work otherwise.
//   - Applies per-user hourly AND monthly limits (see api/_lib/aiRequestGuard.js).
//   - Always proxies to Gemini via api/_lib/aiProvider.js and returns JSON.
//   - Optionally accepts `tenant` (slug) in the request body for analytics
//     attribution to a tenant.
//
// The handler below is a thin orchestrator over api/_lib/chatHandler.js,
// which holds the actual request-validation / tenant-resolution / prompt-
// assembly+model-call / verify-repair / persistence logic (extracted,
// behavior-preserving split — see that file's doc comment).

import { checkAiRateLimit, computeAiRemaining, logGuardRejection } from "./_lib/aiRequestGuard.js";
import { getOrCreateUser, handleCorsAndMethod } from "./_lib/auth.js";
import {
  buildChatPrompt,
  persistChatResult,
  resolveChatTenantAndBudget,
  respondWithCachedSuggestion,
  runChatModel,
  validateChatRequest,
  verifyAndRepairChatSuggestion,
} from "./_lib/chatHandler.js";
import { captureServerError } from "./_lib/sentry.js";
import { withErrorHandler } from "./_lib/withErrorHandler.js";

// Explicit so the in-flight slot TTL (aiRequestGuard.js AI_INFLIGHT_TTL_MS)
// provably outlives a run: one model call with a 55 s abort plus verify. Literal
// on purpose (Vercel reads it statically); chat.test.js asserts it never
// exceeds AI_ROUTE_MAX_DURATION_S.
// callModel's own abort is 55 s and chat has setup before it; 70 keeps the
// app's 504/degraded path ahead of the platform kill (and under the slot TTL).
export const config = { maxDuration: 70 };

async function handler(req, res) {
  // Captured before auth/rate-limit so durationMs on the eventual ai_call
  // event reflects the whole request (C4 — quality signal computed but
  // never logged; see PROMPT_VERSION in assembleContext.js).
  const startedAt = Date.now();
  if (handleCorsAndMethod(req, res, ["POST", "OPTIONS"])) return;

  // 1. Auth + rate limit (shared with api/agent.js — see api/_lib/aiRequestGuard.js)
  // Sign-in is mandatory. Auth errors propagate to withErrorHandler (500 + incident).
  const user = await getOrCreateUser(req);
  if (!user) return res.status(401).json({ error: "Sign-in required" });

  const guard = await checkAiRateLimit(req, user);
  if (!guard.ok) {
    await logGuardRejection(req, user, guard);
    return res.status(guard.status).json({ error: guard.error });
  }
  const { monthCount } = guard;
  // In-flight slot reserved by the guard (OPEN-32) — released as soon as no
  // further ai_call row can come from this request, before the response goes
  // out (every early return too); the `finally` is the backstop (see
  // api/agent.js for why).
  const releaseSlot = guard.release ?? (async () => {});

  try {
    // 2. Request validation/parsing.
    const validated = validateChatRequest(req);
    if (!validated.ok) {
      await releaseSlot();
      return res.status(validated.status).json({ error: validated.error });
    }
    const { messages, rawMaxTokens } = validated;

    // 3. Tenant resolution + tenant token-budget guard.
    const tenantResolved = await resolveChatTenantAndBudget({ req, user });
    if (!tenantResolved.ok) {
      await releaseSlot();
      return res.status(tenantResolved.status).json({ error: tenantResolved.error });
    }
    const { tenantId } = tenantResolved;

    // P1 — German AI reasoning: sanitize to exactly "de" or "en".
    const locale = req.body?.locale === "de" ? "de" : "en";

    // 4. Suggest-mode prompt assembly (incl. its own early cache probe).
    const promptResult = await buildChatPrompt({
      req,
      messages,
      rawMaxTokens,
      tenantId,
      user,
      locale,
    });
    if (promptResult.cacheHit) {
      await releaseSlot();
      return respondWithCachedSuggestion(res, promptResult.cached, { tenantId, user, monthCount });
    }
    const {
      chatMode,
      safeModel,
      temperature,
      max_tokens,
      promptKeywords,
      promptFields,
      system,
      electivesPool,
      fullCatalogue,
      isSuggestFlow,
      finalMessages,
      suggestKey,
      periodCount,
      offset,
      completedCredits,
      completedCodes,
      borrowedElectives,
    } = promptResult;

    // 5. Model call.
    const modelResult = await runChatModel({
      res,
      safeModel,
      system,
      finalMessages,
      max_tokens,
      temperature,
      chatMode,
      isSuggestFlow,
      suggestKey,
      tenantId,
      user,
      monthCount,
      beforeRespond: releaseSlot,
    });
    if (modelResult.degradedServed) return;
    const { callResult } = modelResult;
    let { data } = modelResult;

    // 6. Server-side verification (one-shot path — no corrective model call).
    // periodCount is buildChatPrompt's TENANT-GATED value (featureFlags.
    // multiSemester + the tenant row's own planStructure bounds) — the
    // verifier must never re-derive it from the client-controlled body.
    data = await verifyAndRepairChatSuggestion({
      isSuggestFlow,
      callResult,
      data,
      req,
      promptFields,
      electivesPool,
      fullCatalogue,
      tenantId,
      periodCount,
      offset,
      completedCredits,
      completedCodes,
      borrowedElectives,
      locale,
    });

    // 7. DB persistence + response caching + analytics logging.
    const { courseStats } = await persistChatResult({
      isSuggestFlow,
      callResult,
      data,
      tenantId,
      user,
      promptFields,
      promptKeywords,
      safeModel,
      chatMode,
      suggestKey,
      startedAt,
    });
    await releaseSlot();

    if (!callResult.ok) {
      return res.status(callResult.status).json({ error: callResult.raw });
    }
    // Attach remaining monthly calls so the UI can show a live counter.
    // Attach course acceptance stats when available (suggestion requests only).
    const aiRemaining = computeAiRemaining({ user, monthCount });
    return res.status(200).json({ ...data, _aiRemaining: aiRemaining, _courseStats: courseStats ?? undefined });
  } catch (err) {
    await releaseSlot();
    console.error("[chat]", err);
    await captureServerError(err, { route: "/api/chat", userId: user?.id });
    return res.status(500).json({ error: "Internal server error" });
  } finally {
    await releaseSlot();
  }
}

export default withErrorHandler(handler, { scope: "ai" });

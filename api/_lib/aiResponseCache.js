// Short-TTL response cache for repeat AI suggestion requests. Keyed by a
// SHA-256 hash of {tenantId, model, system, message/messages} so identical
// inputs hit the same cache entry regardless of which handler fires them.
// On a cache hit the caller skips the AI call entirely — no quota
// consumed, no ai_call event logged, no cost.
//
// Storage: ai_response_cache table (db/migrations/0010_ai_response_cache.sql).
// TTL default 15 min, env-tunable via AI_SUGGEST_CACHE_TTL_MS.

import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { getDb } from "../../db/client.js";

const CACHE_TTL_MS = Number(process.env.AI_SUGGEST_CACHE_TTL_MS) || 15 * 60 * 1000;

export function cacheKey(parts) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

// W4-2 (M2) — cheap pre-assembly cache key for the suggest flow. The
// original suggest-mode cache key (both api/chat.js and api/agent.js) was
// derived from the FULLY ASSEMBLED prompt (system/message text) — meaning
// the entire top-K ranking + token-trim + parallel DB calls in
// assembleContext.js ran even on a guaranteed cache hit. This key is
// computable from the RAW structured request inputs instead, before
// assembleContext() is ever called: assembleContext/buildSuggestionPrompt/
// buildAgentTaskMessage are pure functions of these same inputs (plus the
// DB-derived affinity/pitfalls/peers/coordinator/aiCourseStats signals,
// which are informational-only community context, not per-request state —
// see assembleContext.js's COMMUNITY SIGNAL block), so two requests with
// identical raw inputs always assemble an identical prompt. Both `plan` and
// `allCourses` are reduced to sorted code lists rather than hashed whole —
// cheap to compute, and stable against key-order/whitespace differences in
// the client payload that don't actually change the assembled prompt.
export function cheapSuggestCacheKey({
  tenantId,
  model,
  temperature,
  mode,
  // Which handler is asking. api/_lib/agentHandler.js (tool-calling) and
  // api/_lib/chatHandler.js (one-shot) both key suggest-mode requests through
  // this function with the same tenant/plan/intent inputs, and they build
  // materially different prompts — so an entry written by one must never be
  // served to the other. Today they happen not to collide only because their
  // version strings differ ("v15" vs "v2"); the moment either is bumped to the
  // other's value the collision is silent and serves a wrong-shaped answer.
  // Keying the route explicitly makes that structural instead of incidental.
  route,
  plan,
  rulesConfig,
  allCourses,
  intent,
  dismissedCodes,
  completedCredits,
  completedCodes,
  // P1 — German AI reasoning: reasoning/reason text language depends on this,
  // so it must be part of the key — otherwise a German request could be
  // served an English-keyed cache entry (or vice versa). Defaults to "en" so
  // every existing call site that doesn't pass it explicitly still gets a
  // stable, deterministic key.
  locale,
  // Multi-semester structure (docs/archive/multi-semester-structure-plan.md §2):
  // an empty n=4 plan and an empty n=8 plan render materially different
  // prompts (different EC/semester target, different TUM narrative, different
  // quarterHeadroom length) but would otherwise collide on identical
  // plan/rulesConfig/allCourses signatures. splitCourseCodes changes the
  // per-entry span the prompt's EC-per-period math sees, so it needs the same
  // treatment. Adding these keys changes every hash regardless of default —
  // intentional, alongside the SUGGEST_CACHE_VERSION/CHAT_SUGGEST_CACHE_VERSION
  // bump in the two callers, so no pre-change entry survives to be replayed.
  periodCount = 4,
  splitCourseCodes,
  // The plan owner's intake offset. api/_lib/agentHandler.js:517 has always
  // PASSED this, with a comment stating it is part of the key -- but this
  // destructure did not name it and has no rest, so it was silently eaten and
  // the comment was simply false.
  //
  // Two students in one tenant with the same track, profile, plan and intent
  // but different intakes hashed to the SAME row, so whichever asked first
  // decided what the other one saw: a spring student served a suggestion
  // computed in autumn columns, or the reverse. SUGGEST_CACHE_VERSION does not
  // help -- it separates deployments, not two students who are concurrent.
  //
  // Adding a key component rehashes every entry, so no pre-change row can be
  // replayed and no version bump is needed.
  offset = 0,
  v,
}) {
  // F2 — plan entries carry `assignedQ` (see hydratePlan.js / the client's
  // plan shape), not `quarter`; keying on `quarter` alone made the key blind
  // to placement, so moving a course between quarters replayed a stale entry.
  const planSig = (plan || [])
    .map((p) => `${p?.course?.code || ""}:${p?.assignedQ ?? p?.quarter ?? ""}`)
    .sort()
    .join(",");
  const coursesSig = (allCourses || [])
    .map((course) => ({
      code: course?.code || "",
      name: course?.name || "",
      desc: course?.desc || "",
      ec: Number(course?.ec) || 0,
      quarters: [...(course?.quarters || [])].map(Number).sort((a, b) => a - b),
      span: Number(course?.span) || 1,
      type: course?.type || "",
      category: course?.category || "",
      prereqs: [...(course?.prereqs || [])].sort(),
      // Advisory prior-knowledge hint (see assembleContext.js's
      // renderElectiveEntries) — an admin editing only this field on a course
      // must not replay a pre-edit cached response for the rest of the TTL.
      expectedKnowledge: course?.expectedKnowledge || "",
      tags: [...(course?.tags || [])].sort(),
      tracks: [...(course?.tracks || [])].sort(),
      profiles: [...(course?.profiles || [])].sort(),
    }))
    .sort((a, b) => a.code.localeCompare(b.code))
    .map((course) => JSON.stringify(course))
    .filter(Boolean)
    .join(",");
  const dismissedSig = [...new Set(dismissedCodes || [])].sort().join(",");
  const completedCreditsSig = (completedCredits || [])
    .map((course) => `${course?.code || ""}:${Number(course?.ec) || 0}:${course?.category || ""}`)
    .sort()
    .join(",");
  const completedCodesSig = [...new Set(completedCodes || [])].sort().join(",");
  const splitCourseCodesSig = [...new Set(splitCourseCodes || [])].sort().join(",");
  return cacheKey({
    tenantId,
    model,
    temperature,
    mode,
    route: route || "unknown",
    planSig,
    rulesConfig: rulesConfig || {},
    coursesSig,
    intent: intent || {},
    dismissedSig,
    completedCreditsSig,
    completedCodesSig,
    locale: locale === "de" ? "de" : "en",
    periodCount,
    splitCourseCodesSig,
    offset,
    v,
  });
}

export async function getCached(key, tenantId) {
  if (!tenantId) return null;
  try {
    const db = getDb();
    const cutoff = new Date(Date.now() - CACHE_TTL_MS);
    const rows = await db.execute(
      sql`select response from ai_response_cache where cache_key = ${key} and tenant_id = ${tenantId} and created_at >= ${cutoff}`
    );
    return rows.rows[0]?.response ?? null;
  } catch {
    return null;
  }
}

// F4 — async so callers can await the insert before the serverless handler
// responds (an unawaited insert is silently dropped when the instance
// freezes right after res.end). Failures are still swallowed — only the
// ordering guarantee changed, never the error semantics.
export async function putCached(key, tenantId, response) {
  let db;
  try {
    db = getDb();
  } catch {
    return;
  }
  try {
    await db.execute(sql`
      insert into ai_response_cache (cache_key, tenant_id, response)
      values (${key}, ${tenantId}, ${JSON.stringify(response)})
      on conflict (cache_key) do update
      set response = excluded.response, created_at = now()
      where ai_response_cache.tenant_id = excluded.tenant_id
    `);
  } catch {}
  // Probabilistic stale-entry cleanup — ~1% of writes, bounds table growth without
  // adding a DB round-trip on every hot-path suggest response.
  if (Math.random() < 0.01) {
    try {
      await db.execute(
        sql`delete from ai_response_cache where tenant_id = ${tenantId} and created_at < ${new Date(Date.now() - CACHE_TTL_MS)}`
      );
    } catch {}
  }
}

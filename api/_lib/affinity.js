// Self-improving suggestion engine.
//
// Three operations, all fire-and-forget DB writes (errors are logged, never
// thrown — the app must keep working if affinity tables are missing or slow):
//
//   1. logSuggestion(tenantId, userId, track, profile, keywords, suggestedCodes)
//      Called from /api/chat after the AI returns suggestions.
//
//   2. recordPlanAffinity(tenantId, userId, keywords, electiveCodes)
//      Called from /api/plans on every plan save (POST). Updates the
//      aggregated keyword↔course matrix with +1 plan_count for every
//      (keyword, elective) pair in the saved plan.
//
//   3. recordAcceptance(tenantId, userId, keywords, electiveCodes)
//      Also called from /api/plans on save. Looks at the user's last 24h of
//      AI suggestions and increments accepted_count for any suggested course
//      that ended up in the saved plan, alongside the relevant keywords.
//
//   4. getTopCoursesForKeywords(tenantId, keywords, limit)
//      Called from /api/chat BEFORE the Claude call. Returns the highest-
//      scoring courses for the given keywords so we can inject them into
//      the prompt as "social proof" hints.

import { and, eq, gte, inArray, sql } from "drizzle-orm";
import { getDb, schema } from "../../db/client.js";

const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;

/**
 * Log an AI suggestion batch (raw, append-only).
 * Fire-and-forget — never throws.
 */
export async function logSuggestion({ tenantId, userId, trackCode, profileCode, keywords, suggestedCodes }) {
  if (!tenantId || !Array.isArray(suggestedCodes) || suggestedCodes.length === 0) return;
  try {
    const db = getDb();
    await db.insert(schema.aiSuggestions).values({
      tenantId,
      userId: userId || null,
      trackCode: trackCode || null,
      profileCode: profileCode || null,
      keywords: keywords || [],
      suggestedCodes,
    });
  } catch (err) {
    console.warn("[affinity.logSuggestion] failed (non-fatal):", err.message);
  }
}

/**
 * For every (keyword, elective_course) pair in the saved plan, +1 plan_count.
 * Uses ON CONFLICT DO UPDATE for upsert semantics.
 */
export async function recordPlanAffinity({ tenantId, keywords, electiveCodes }) {
  if (!tenantId || !Array.isArray(keywords) || keywords.length === 0) return;
  if (!Array.isArray(electiveCodes) || electiveCodes.length === 0) return;
  try {
    const db = getDb();
    // Build all (course, keyword) pairs. Dedupe electiveCodes first so we never
    // emit two rows with the same (tenantId, courseCode, keyword) — ON CONFLICT
    // DO UPDATE cannot affect the same row twice in one statement.
    const rows = [];
    for (const code of [...new Set(electiveCodes)]) {
      for (const kw of keywords) {
        rows.push({ tenantId, courseCode: code, keyword: kw, planCount: 1 });
      }
    }
    if (rows.length === 0) return;
    // Upsert: increment plan_count on conflict.
    await db
      .insert(schema.courseKeywordAffinity)
      .values(rows)
      .onConflictDoUpdate({
        target: [
          schema.courseKeywordAffinity.tenantId,
          schema.courseKeywordAffinity.courseCode,
          schema.courseKeywordAffinity.keyword,
        ],
        set: {
          planCount: sql`${schema.courseKeywordAffinity.planCount} + 1`,
          updatedAt: new Date(),
        },
      });
  } catch (err) {
    console.warn("[affinity.recordPlanAffinity] failed (non-fatal):", err.message);
  }
}

/**
 * Look at this user's AI suggestions from the last 24h. For each suggested
 * course that is now in their plan, +1 accepted_count for every (course,
 * keyword) pair. This is the learning signal: which suggestions stuck.
 */
export async function recordAcceptance({ tenantId, userId, keywords, electiveCodes }) {
  if (!tenantId || !userId || !Array.isArray(electiveCodes) || electiveCodes.length === 0) return;
  try {
    const db = getDb();
    const since = new Date(Date.now() - TWENTY_FOUR_HOURS_MS);
    const recent = await db
      .select()
      .from(schema.aiSuggestions)
      .where(
        and(
          eq(schema.aiSuggestions.tenantId, tenantId),
          eq(schema.aiSuggestions.userId, userId),
          gte(schema.aiSuggestions.createdAt, since)
        )
      );

    if (recent.length === 0) return;

    // For every (course, keyword) combination where the course was suggested
    // AND now appears in the plan, +1 accepted_count AND +1 suggested_count.
    // Course must be in electiveCodes; keyword can come from either the
    // current plan or the historical batch.
    const electiveSet = new Set(electiveCodes);
    const allKeywords = new Set(keywords || []);
    for (const batch of recent) {
      for (const k of batch.keywords || []) allKeywords.add(k);
    }
    if (allKeywords.size === 0) return;

    // Pre-aggregate into a Map keyed by `code|keyword` so the same
    // (tenantId, courseCode, keyword) never appears twice in the INSERT.
    // Postgres ON CONFLICT DO UPDATE throws "cannot affect row a second time"
    // if a single statement targets the same conflict row more than once —
    // which happens whenever a course was suggested in multiple recent batches
    // (or the same keyword repeats within a batch).
    const agg = new Map();
    for (const batch of recent) {
      for (const code of batch.suggestedCodes || []) {
        const accepted = electiveSet.has(code) ? 1 : 0;
        for (const kw of batch.keywords || []) {
          const key = `${code}|${kw}`;
          const prev = agg.get(key);
          if (prev) {
            prev.suggestedCount += 1;
            prev.acceptedCount += accepted;
          } else {
            agg.set(key, {
              tenantId,
              courseCode: code,
              keyword: kw,
              suggestedCount: 1,
              acceptedCount: accepted,
            });
          }
        }
      }
    }
    const rows = [...agg.values()];
    if (rows.length === 0) return;

    await db
      .insert(schema.courseKeywordAffinity)
      .values(rows)
      .onConflictDoUpdate({
        target: [
          schema.courseKeywordAffinity.tenantId,
          schema.courseKeywordAffinity.courseCode,
          schema.courseKeywordAffinity.keyword,
        ],
        set: {
          suggestedCount: sql`${schema.courseKeywordAffinity.suggestedCount} + EXCLUDED.suggested_count`,
          acceptedCount: sql`${schema.courseKeywordAffinity.acceptedCount} + EXCLUDED.accepted_count`,
          updatedAt: new Date(),
        },
      });
  } catch (err) {
    console.warn("[affinity.recordAcceptance] failed (non-fatal):", err.message);
  }
}

/**
 * Return per-course acceptance rates for a given set of course codes.
 * Used to annotate AI suggestions with community acceptance signal.
 *
 * @param {number} tenantId
 * @param {string[]} codes
 * @returns {Promise<Record<string, {acceptanceRate: number, sampleSize: number}>>}
 */
export async function getCourseAcceptanceRates(tenantId, codes) {
  if (!tenantId || !Array.isArray(codes) || codes.length === 0) return {};
  try {
    const db = getDb();
    const rows = await db
      .select()
      .from(schema.courseKeywordAffinity)
      .where(
        and(
          eq(schema.courseKeywordAffinity.tenantId, tenantId),
          inArray(schema.courseKeywordAffinity.courseCode, codes)
        )
      );
    if (rows.length === 0) return {};
    const agg = {};
    for (const r of rows) {
      const c = agg[r.courseCode] || { acceptedCount: 0, suggestedCount: 0 };
      c.acceptedCount += r.acceptedCount;
      c.suggestedCount += r.suggestedCount;
      agg[r.courseCode] = c;
    }
    const result = {};
    for (const [code, { acceptedCount, suggestedCount }] of Object.entries(agg)) {
      if (suggestedCount > 0) {
        result[code] = {
          acceptanceRate: Math.round((acceptedCount / suggestedCount) * 100),
          sampleSize: suggestedCount,
        };
      }
    }
    return result;
  } catch (err) {
    console.warn("[affinity.getCourseAcceptanceRates] failed (non-fatal):", err.message);
    return {};
  }
}

/**
 * For a given set of keywords, return the top N courses ranked by a blended
 * score: planCount + 2 * acceptedCount. Acceptance is weighted more because
 * it's a stronger signal than co-occurrence.
 *
 * @param {number} tenantId
 * @param {string[]} keywords
 * @param {number} limit
 * @returns {Promise<Array<{courseCode:string,score:number,planCount:number,acceptedCount:number,matchedKeywords:string[]}>>}
 */
export async function getTopCoursesForKeywords(tenantId, keywords, limit = 8) {
  if (!tenantId || !Array.isArray(keywords) || keywords.length === 0) return [];
  try {
    const db = getDb();
    const rows = await db
      .select()
      .from(schema.courseKeywordAffinity)
      .where(
        and(
          eq(schema.courseKeywordAffinity.tenantId, tenantId),
          inArray(schema.courseKeywordAffinity.keyword, keywords)
        )
      );

    if (rows.length === 0) return [];

    // Aggregate by course code.
    const agg = {};
    for (const r of rows) {
      const c = agg[r.courseCode] || {
        courseCode: r.courseCode,
        planCount: 0,
        acceptedCount: 0,
        suggestedCount: 0,
        matchedKeywords: new Set(),
      };
      c.planCount += r.planCount;
      c.acceptedCount += r.acceptedCount;
      c.suggestedCount += r.suggestedCount;
      c.matchedKeywords.add(r.keyword);
      agg[r.courseCode] = c;
    }
    return Object.values(agg)
      .map((c) => ({
        ...c,
        score: c.planCount + 2 * c.acceptedCount,
        matchedKeywords: Array.from(c.matchedKeywords),
      }))
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
  } catch (err) {
    console.warn("[affinity.getTopCoursesForKeywords] failed (non-fatal):", err.message);
    return [];
  }
}

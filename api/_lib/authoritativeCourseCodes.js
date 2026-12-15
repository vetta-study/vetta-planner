// CATALOGUE-TRUST-HARDENING — DB-backed authority for "does this course code
// actually exist in this tenant's catalogue?".
//
// Background: the suggest pipeline's `allCourses` is CLIENT-supplied
// (req.body.allCourses, via resolveTenantCourses in tenantCatalogueCache.js —
// an intentional performance pattern, not the bug). verifySuggestions/
// repairSuggestions treat that array as the "known codes" universe, so a
// malicious or buggy client could fabricate course objects and have the
// server return them as *verified* AI suggestions. This module closes that
// gap at the cheapest possible point: a codes-only SELECT against the
// tenant's real `courses` table, cached per lambda instance with the same
// Map + TTL + LRU-eviction pattern tenantCatalogueCache.js already uses, and
// applied as a final filter on the adds the student actually sees
// (api/agent.js and api/chat.js, right before quarter-stamping).
//
// Fail-open policy (deliberate, narrow): `null` means "no authority
// available" — tenant-less requests (agent.js explicitly continues
// tenant-less on tenant-resolution failure) and DB errors (an attacker
// cannot force either). Callers skip the filter on `null` rather than
// nuking every suggestion during a transient DB blip. An EMPTY result set
// from a healthy DB, by contrast, IS authoritative: a tenant with no courses
// in the DB has no valid codes, whatever the client claims.

import { eq } from "drizzle-orm";
import { getDb, schema } from "../../db/client.js";

const MAX_ENTRIES = 200;
const TTL_MS = 30 * 60_000; // same rationale as tenantCatalogueCache.js — catalogues change rarely

const _codeSets = new Map(); // tenantId -> { codes: Set<string>, cachedAt }

/**
 * Authoritative set of course codes for a tenant, from the DB (codes only —
 * cheap, single indexed SELECT), cached per instance for TTL_MS.
 *
 * @param {number|null} tenantId
 * @returns {Promise<Set<string>|null>} null = no authority available
 *   (tenant-less or DB error with no cached copy) — caller must skip the
 *   cross-check, not treat it as "no codes are valid".
 */
export async function getAuthoritativeCodeSet(tenantId) {
  if (!tenantId) return null;
  const entry = _codeSets.get(tenantId);
  if (entry && Date.now() - entry.cachedAt <= TTL_MS) return entry.codes;
  try {
    const rows = await getDb()
      .select({ code: schema.courses.code })
      .from(schema.courses)
      .where(eq(schema.courses.tenantId, tenantId));
    const codes = new Set(rows.map((r) => r.code));
    if (!_codeSets.has(tenantId) && _codeSets.size >= MAX_ENTRIES) {
      const oldestKey = _codeSets.keys().next().value;
      if (oldestKey !== undefined) _codeSets.delete(oldestKey);
    }
    // delete+set keeps Map insertion order LRU-ish, same trick as
    // tenantCatalogueCache.js's putCachedCatalogue.
    _codeSets.delete(tenantId);
    _codeSets.set(tenantId, { codes, cachedAt: Date.now() });
    return codes;
  } catch (e) {
    console.warn("[authoritativeCourseCodes] DB fetch failed, skipping catalogue cross-check:", e?.message);
    // Stale-if-error: an expired cached copy is still DB truth from <=TTL ago
    // and strictly better than no check at all.
    return entry ? entry.codes : null;
  }
}

/**
 * Splits suggested adds into {adds: kept, dropped: codes} against the
 * authoritative code set. Pure; passthrough when codeSet is null (no
 * authority available — see getAuthoritativeCodeSet).
 *
 * @param {Array<string|{code?:string}>} adds
 * @param {Set<string>|null} codeSet
 * @returns {{adds: Array, dropped: string[]}}
 */
export function filterAddsToAuthoritative(adds, codeSet) {
  const list = Array.isArray(adds) ? adds : [];
  if (!codeSet) return { adds: list, dropped: [] };
  const kept = [];
  const dropped = [];
  for (const item of list) {
    const code = typeof item === "string" ? item : item?.code;
    if (code && codeSet.has(code)) kept.push(item);
    else dropped.push(code || String(item));
  }
  return { adds: kept, dropped };
}

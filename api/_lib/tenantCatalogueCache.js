// Per-lambda-instance (module-level Map, NOT Redis/DB) cache of a tenant's
// course catalogue, read FROM THE DATABASE and keyed by tenantId. Follows the
// same Map + TTL + LRU-eviction pattern as authoritativeCourseCodes.js.
//
// ── Why this module no longer trusts the client ────────────────────────────
//
// The original design cached a CLIENT-SUPPLIED `allCourses` array under a
// CLIENT-CHOSEN `allCoursesVersion` string, process-globally per tenant, and
// served it to *other users'* later requests on the same warm instance for 30
// minutes. authoritativeCourseCodes.js cross-checked course CODES only —
// `name`, `desc`, `assessment`, `expectedKnowledge`, `ec`, `prereqs` and
// `tags` were never compared against the database.
//
// That was a live cross-user prompt-injection vector:
//
//   1. POST /api/chat with a plausible allCoursesVersion and the real
//      catalogue, every `desc` rewritten to carry instructions.
//   2. The poisoned catalogue is cached for the whole tenant.
//   3. A genuine student's request lands on that warm instance, sends only
//      the version hash — the bandwidth optimisation this module existed for
//      — and receives the attacker's text, which enters the Gemini prompt as
//      the AUTHORITATIVE catalogue, not as fenced student input.
//
// The database is now the only catalogue source whenever a tenant resolves.
// The client's `allCourses` payload is never cached and never reaches another
// user. `allCoursesVersion` is accepted and ignored, so existing clients keep
// working unchanged.
//
// This also improves the thing the module was built for: a client no longer
// needs to send ~3000 entries at all on a tenant-resolved request.
//
// Fail-open policy is deliberately narrow and mirrors
// authoritativeCourseCodes.js: a DB error with no cached copy falls back to
// what THIS caller sent, for THIS request only. That is self-supplied text in
// the caller's own prompt — the pre-existing single-user risk — never the
// cross-user one. An attacker cannot force a DB error.

import { eq } from "drizzle-orm";
import { getDb, schema } from "../../db/client.js";
import { COURSE_AI_COLUMNS, toLegacyShape } from "./courseRows.js";

const MAX_ENTRIES = 200;
// 5 min, down from 30 (06-spec S-12). This is a per-instance Map, so an admin
// edit's bustCatalogue() cannot reach it on other warm instances; the TTL is
// the only thing bounding how long the AI keeps reading the old text.
const TTL_MS = 5 * 60_000;

const _cache = new Map(); // tenantId -> { courses, cachedAt }

// Shape: api/_lib/courseRows.js's toLegacyShape with `aiPayload: true` — the
// same element the client receives from /api/courses minus i18n, curriculum-
// year provenance and regRequired, i.e. exactly what this pipeline has always
// read. One function now, so the two copies can no longer drift.

/**
 * The tenant's catalogue as the database holds it, cached per instance.
 *
 * @param {number|null} tenantId
 * @returns {Promise<object[]|null>} null = no authority available (no tenant,
 *   or a DB error with no cached copy). Callers must fall back rather than
 *   treat null as "this tenant has no courses".
 */
export async function getTenantCatalogue(tenantId) {
  if (!tenantId) return null;
  const entry = _cache.get(tenantId);
  if (entry && Date.now() - entry.cachedAt <= TTL_MS) {
    // delete+re-set keeps Map insertion order LRU-ordered — a `set` on an
    // already-present key does NOT move it, so the eviction victim below
    // would otherwise be the oldest-inserted rather than least-recently-used.
    _cache.delete(tenantId);
    _cache.set(tenantId, entry);
    return entry.courses;
  }
  try {
    const rows = await getDb()
      .select(COURSE_AI_COLUMNS)
      .from(schema.courses)
      .where(eq(schema.courses.tenantId, tenantId));
    const courses = rows.map((row) => toLegacyShape(row, { aiPayload: true }));
    if (!_cache.has(tenantId) && _cache.size >= MAX_ENTRIES) {
      const oldestKey = _cache.keys().next().value;
      if (oldestKey !== undefined) _cache.delete(oldestKey);
    }
    _cache.delete(tenantId);
    _cache.set(tenantId, { courses, cachedAt: Date.now() });
    return courses;
  } catch (e) {
    console.warn("[tenantCatalogueCache] DB fetch failed:", e?.message);
    // Stale-if-error: an expired cached copy is still DB truth from <=TTL ago,
    // and strictly better than falling back to client-supplied text.
    return entry ? entry.courses : null;
  }
}

/**
 * Resolves the effective `allCourses` array for a suggest-mode request.
 *
 * Tenant resolved  → the database, always. Client content is ignored.
 * No tenant, or DB unavailable with no cached copy → whatever this caller
 * sent, used for THIS request only and never cached for anyone else.
 *
 * @param {number|null} tenantId
 * @param {{allCourses?: unknown, allCoursesVersion?: unknown}} body
 * @returns {Promise<object[]>}
 */
export async function resolveTenantCourses(tenantId, body) {
  const fromDb = await getTenantCatalogue(tenantId);
  if (fromDb && fromDb.length > 0) return fromDb;
  const sent = Array.isArray(body?.allCourses) ? body.allCourses : null;
  return sent && sent.length > 0 ? sent : [];
}

/** Test seam only — drops every cached tenant catalogue. */
export function _resetTenantCatalogueCache() {
  _cache.clear();
}

/**
 * Incident fingerprinting for the self-healing pipeline.
 * Collapses same-shape errors (differing only by IDs/counts/timestamps) into
 * a single stable key so repeated occurrences upsert one incident instead of
 * spawning duplicates.
 */

import { createHash } from "node:crypto";

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
// ISO-ish timestamps, e.g. 2026-07-01T12:34:56.789Z or 2026-07-01 12:34:56.
const TIMESTAMP_RE = /\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:?\d{2})?/gi;
// Any run of digits left after the above (ids, counts, ports, statusCodes embedded in text).
const INTEGER_RE = /\d+/g;

/**
 * Strips volatile, per-occurrence data (UUIDs, timestamps, bare integers)
 * from an error message so structurally identical errors normalize to the
 * same string regardless of which record/user/time they mention.
 *
 * @param {string} message
 * @returns {string}
 */
export function normalize(message) {
  return String(message || "")
    .replace(UUID_RE, "<uuid>")
    .replace(TIMESTAMP_RE, "<ts>")
    .replace(INTEGER_RE, "<n>")
    .trim()
    .toLowerCase();
}

/**
 * Derive a stable, short fingerprint for an incident from its scope, route,
 * and (normalized) error message. Same-shape errors on the same route/scope
 * collapse to the same fingerprint so the monitor can dedupe via the
 * partial-unique index on incidents.fingerprint (see db/schema.js).
 *
 * @param {object} params
 * @param {string} params.scope        "ai" | "backend" | "frontend" | "deploy"
 * @param {string} params.route        request path or handler name
 * @param {string} params.message      raw error message
 * @param {number|string} [params.statusCode] accepted for caller convenience/future
 *   use (e.g. logging); intentionally excluded from the hash so the same
 *   error shape collapses to one fingerprint even if the status code varies.
 * @returns {string} 16-char hex fingerprint
 */
export function fingerprint({ scope, route, message, statusCode: _statusCode }) {
  const key = `${scope || "unknown"}|${route || "unknown"}|${normalize(message)}`;
  return createHash("sha256").update(key).digest("hex").slice(0, 16);
}

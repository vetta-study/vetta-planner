/**
 * IP pseudonymisation for rate-limit keys and crash-report grouping.
 * (The X-Anon-Id validator that used to live here went with anonymous
 * access, 2026-09-23.)
 */

import { createHash } from "node:crypto";

// Salt for IP pseudonymisation. A real salt (set IP_HASH_SALT in env) prevents
// reversing the stored hash back to an IP via a precomputed table. The default
// still works for rate-limiting (we only need a stable key), it's just weaker
// for privacy — set the env var in production.
const IP_HASH_SALT = process.env.IP_HASH_SALT || "ae-planner-ip-salt-v1";

/**
 * Derive a stable, non-reversible key from a client IP for rate-limiting.
 * The IP is observed by the platform and cannot be reset by the caller.
 * Returns 32 hex chars (128 bits).
 *
 * @param {string|null|undefined} ip
 * @returns {string}
 */
export function hashClientIp(ip) {
  return createHash("sha256")
    .update(`${IP_HASH_SALT}:${ip || "unknown"}`)
    .digest("hex")
    .slice(0, 32);
}

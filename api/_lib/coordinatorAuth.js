// Coordinator dashboard token auth.
//
// Tokens are random, shown to the admin once, and only the sha256 hash is
// stored (same pattern as anonId.js's IP hashing — never store the secret
// itself). Rotation keeps the previous token valid for a short grace window
// so a coordinator's already-open dashboard tab doesn't break mid-rotation.

import { hexDigestsMatch, randomToken, sha256Hex } from "./bearerToken.js";

// Applies to NEWLY issued tokens only — verifyCoordinatorToken() below always
// reads the expiry stored on the tenant row, so shortening this can never
// retroactively revoke a link already in a coordinator's hands. 30 days (was
// 180) because this token is a bearer capability over student PII that
// identifies no individual and cannot be revoked per holder: the shorter the
// window, the less a link that was forwarded, bookmarked, screenshotted, or
// captured in a referrer/proxy log is worth. Env-overridable so a long pilot
// can widen it deliberately rather than by editing this constant.
export const COORDINATOR_TOKEN_TTL_DAYS = Number(process.env.COORDINATOR_TOKEN_TTL_DAYS) || 30;
export const COORDINATOR_TOKEN_GRACE_HOURS = 24;

export function generateCoordinatorToken() {
  return randomToken();
}

export function hashToken(token) {
  return sha256Hex(token);
}

/**
 * Short, non-reversible label for a presented token, safe to write to the
 * events table. Deliberately a TRUNCATED digest: the full sha256 is exactly
 * what is stored in tenants.coordinator_token_hash, so logging it whole would
 * copy the verifier into a table far more people can read. 12 hex chars
 * (48 bits) is enough to correlate one coordinator's requests over time and
 * far too little to walk back to a 256-bit random token.
 *
 * @param {string} token
 * @returns {string}
 */
export function tokenFingerprint(token) {
  return hashToken(token).slice(0, 12);
}

// Case-insensitive on purpose: the behaviour before the bearerToken.js
// extraction, kept byte-for-byte.
const hashesMatch = (a, b) => hexDigestsMatch(a, b, { ignoreCase: true });

/**
 * Verify a presented coordinator token against a tenant row's current and
 * (if still within its grace window) previous token hash.
 *
 * @param {{coordinatorTokenHash?: string|null, coordinatorTokenExpiresAt?: Date|string|null, coordinatorTokenPrevHash?: string|null, coordinatorTokenPrevExpiresAt?: Date|string|null}} tenant
 * @param {string} token
 * @returns {boolean}
 */
export function verifyCoordinatorToken(tenant, token) {
  if (!token || typeof token !== "string" || !tenant) return false;
  const hash = hashToken(token);
  const now = Date.now();

  if (
    tenant.coordinatorTokenHash &&
    tenant.coordinatorTokenExpiresAt &&
    new Date(tenant.coordinatorTokenExpiresAt).getTime() > now &&
    hashesMatch(hash, tenant.coordinatorTokenHash)
  ) {
    return true;
  }

  if (
    tenant.coordinatorTokenPrevHash &&
    tenant.coordinatorTokenPrevExpiresAt &&
    new Date(tenant.coordinatorTokenPrevExpiresAt).getTime() > now &&
    hashesMatch(hash, tenant.coordinatorTokenPrevHash)
  ) {
    return true;
  }

  return false;
}

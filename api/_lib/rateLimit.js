/**
 * Pure rate-limit helpers extracted from api/chat.js for testability.
 * All functions are stateless and have no side effects.
 */

/**
 * Return true when a tenant slug is safe to use in a DB lookup.
 * Rejects anything that isn't lowercase alphanumeric + hyphens, 1–64 chars.
 * ENG-003 invariant: malformed slugs must never reach the database.
 *
 * @param {string|null|undefined} slug
 * @returns {boolean}
 */
export function isValidTenantSlug(slug) {
  if (!slug) return false;
  return /^[a-z0-9-]{1,64}$/.test(slug);
}

/**
 * Compute the number of AI calls the user has left this month, accounting for
 * the current in-flight call (-1). Result is clamped to zero.
 *
 * @param {number|null|undefined} monthCount  calls already logged this month
 * @param {number}                limit       monthly cap (RATE_LIMIT_PER_MONTH)
 * @returns {number}
 */
export function aiRemaining(monthCount, limit) {
  return Math.max(0, limit - (monthCount ?? 0) - 1);
}

/**
 * Return true when the user has hit or exceeded their monthly cap and should
 * receive a 429. Boundary: the (limit+1)th call is blocked; the limit-th is
 * the last allowed call.
 *
 * @param {number} monthCount  calls already logged this month
 * @param {number} limit       monthly cap (RATE_LIMIT_PER_MONTH)
 * @returns {boolean}
 */
export function isMonthlyLimited(monthCount, limit) {
  return monthCount >= limit;
}

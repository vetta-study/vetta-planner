// The Clerk backend client and the ONE trustworthy "which email does this
// Clerk user actually own" primitive.
//
// Extracted from ownerAuth.js so BOTH the owner gate and getOrCreateUser
// (auth.js) can use it. It cannot live in either of those files: ownerAuth.js
// already imports getOrCreateUser from auth.js, so auth.js importing ownerAuth.js
// would close an import cycle.
//
// Why a separate primitive from fetchClerkUserProfile (auth.js): that one does
// NOT check verification.status and falls back to emailAddresses[0], so it
// reports any unverified address a user has attached to their profile. It is
// fine for populating a display column and catastrophic as an identity claim —
// anyone able to attach victim@university.edu unverified would inherit whatever
// that email unlocks. Everything that treats an email as identity must come
// through getVerifiedClerkEmail instead, which requires PRIMARY *and* VERIFIED.
import { createClerkClient } from "@clerk/backend";
import { withBreaker } from "./circuitBreaker.js";

const CLERK_SECRET_KEY = process.env.CLERK_SECRET_KEY;

let _clerkClient = null;
/** Shared Clerk backend client, or null when no secret key is configured. */
export function getClerkClient() {
  if (_clerkClient) return _clerkClient;
  if (!CLERK_SECRET_KEY) return null;
  _clerkClient = createClerkClient({ secretKey: CLERK_SECRET_KEY });
  return _clerkClient;
}

/** Thrown when the Clerk backend user-fetch is unavailable (breaker open, or
 * the underlying call failed) — callers must treat this as "deny", never as
 * "not an owner" and never as "no match". */
export class OwnerAuthUnavailableError extends Error {
  constructor(cause) {
    super(`owner auth dependency unavailable: ${cause?.message || cause}`);
    this.name = "OwnerAuthUnavailableError";
    this.cause = cause;
  }
}

// clerkId -> { email: string|null, fetchedAt: number }. Per-warm-instance
// memoization so a burst of requests from the same owner (or a prober
// re-hitting /api/owner) costs at most one Clerk round-trip per TTL window,
// not one per request. Max-size eviction (mirrors aiRequestGuard.js's
// _rateLimitedDedup) keeps a long-lived instance from growing this Map
// unbounded under a prober cycling through many distinct clerkIds.
const VERIFIED_EMAIL_TTL_MS = 5 * 60_000;
const VERIFIED_EMAIL_CACHE_MAX_KEYS = 1000;
const _verifiedEmailCache = new Map();

// Verification strategies by which the user proved an address by RECEIVING
// mail at it (a code, a link, a password-reset code), or by which our own
// backend / an invitation ticket vouched for it. An OAuth- or SSO-derived
// address (from_oauth_*, enterprise_sso, saml) only repeats what a third party
// asserted, so it never proves a SECONDARY address. Names per Clerk's
// EmailCodeStrategy / EmailLinkStrategy / ResetPasswordEmailCodeStrategy /
// TicketStrategy types (@clerk/shared) plus "admin" (verified via the Backend API).
const MAIL_PROVEN_STRATEGIES = new Set(["email_code", "email_link", "reset_password_email_code", "ticket", "admin"]);

// The Clerk read behind the `ownerAuth` breaker; any failure is OwnerAuthUnavailableError.
// withBreaker's `fallback` only fires when the breaker is already open — a
// `fn()` failure while closed/half-open re-throws the RAW error instead (see
// circuitBreaker.js), so both paths are normalized here.
async function guardedFetch(fn) {
  try {
    return await withBreaker("ownerAuth", fn, {
      fallback: (err) => {
        throw new OwnerAuthUnavailableError(err);
      },
    });
  } catch (err) {
    if (err instanceof OwnerAuthUnavailableError) throw err;
    throw new OwnerAuthUnavailableError(err);
  }
}

/**
 * The one Clerk read both lookups share, parsed once:
 * { addresses: [{ address, primary, verified, strategy }] }, or null when
 * Clerk is not configured. Throws OwnerAuthUnavailableError on any failure.
 */
async function fetchClerkUser(clerkId) {
  return guardedFetch(async () => {
    const clerk = getClerkClient();
    if (!clerk) return null;
    const user = await clerk.users.getUser(clerkId);
    const addresses = (user.emailAddresses ?? [])
      .filter((e) => typeof e?.emailAddress === "string" && e.emailAddress)
      .map((e) => ({
        address: e.emailAddress,
        primary: e.id === user.primaryEmailAddressId,
        verified: e.verification?.status === "verified",
        strategy: typeof e.verification?.strategy === "string" ? e.verification.strategy : null,
      }));
    return { addresses };
  });
}

/**
 * The verified addresses that prove this account owns a given address (SSO
 * complete-link, register CTL-35), where a student's university address is
 * often a SECONDARY one: the primary address if verified (any strategy, as
 * getVerifiedClerkEmail), plus each secondary address verified by a
 * mail-proven strategy (MAIL_PROVEN_STRATEGIES) — never an OAuth-derived one.
 * Never an identity claim on its own: "which address is this user" stays
 * getVerifiedClerkEmail. Always read live (no cache): it decides identity.
 * @param {string} clerkId
 * @returns {Promise<string[]>}
 */
export async function getVerifiedClerkEmails(clerkId) {
  const user = await fetchClerkUser(clerkId);
  if (!user) return [];
  return user.addresses
    .filter((a) => a.verified && (a.primary || MAIL_PROVEN_STRATEGIES.has(a.strategy)))
    .map((a) => a.address);
}

/**
 * Resolve the Clerk-verified primary email for `clerkId`, or null if the
 * user has no verified primary email. Memoized per warm instance for
 * VERIFIED_EMAIL_TTL_MS. Wrapped in the `ownerAuth` circuit breaker (kept
 * separate from the `auth` breaker used by session-token verification — see
 * circuitBreaker.js's DEPENDENCIES comment) with fallback = throw
 * OwnerAuthUnavailableError, so a Clerk outage or breaker trip always denies
 * rather than silently resolving null (which a caller could misread as
 * "verified-but-not-owner" and continue past the gate).
 * `fresh: true` skips the cached value (the result still refreshes the cache):
 * for identity decisions such as the SSO auto-link, where an address removed
 * in Clerk a minute ago must not still count.
 * @param {string} clerkId
 * @param {{ fresh?: boolean }} [opts]
 * @returns {Promise<string|null>}
 */
export async function getVerifiedClerkEmail(clerkId, { fresh = false } = {}) {
  const cached = fresh ? null : _verifiedEmailCache.get(clerkId);
  if (cached && Date.now() - cached.fetchedAt < VERIFIED_EMAIL_TTL_MS) {
    return cached.email;
  }
  const user = await fetchClerkUser(clerkId);
  const primary = user?.addresses.find((a) => a.primary);
  const email = primary?.verified ? primary.address : null;
  if (_verifiedEmailCache.size >= VERIFIED_EMAIL_CACHE_MAX_KEYS && !_verifiedEmailCache.has(clerkId)) {
    // Evict the oldest entry rather than let the Map grow without bound.
    const oldestKey = _verifiedEmailCache.keys().next().value;
    if (oldestKey !== undefined) _verifiedEmailCache.delete(oldestKey);
  }
  _verifiedEmailCache.set(clerkId, { email, fetchedAt: Date.now() });
  return email;
}

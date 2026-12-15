// Clerk session verification for Vercel Functions.
// Uses @clerk/backend's verifyToken() for proper JWT signature verification
// via the JWKS endpoint. Falls back gracefully when Clerk is not configured.

import { verifyToken } from "@clerk/backend";
// Error classes live on the ./errors subpath — the main entry exports only
// createClerkClient/verifyToken as runtime values.
import { TokenVerificationError, TokenVerificationErrorReason } from "@clerk/backend/errors";
import { and, eq, getTableColumns, sql } from "drizzle-orm";
import { getDb, schema } from "../../db/client.js";
import { MEMBERSHIP_COLUMNS } from "../../db/columns.js";
import { isPseudonymousEmail, isPseudonymousTenant } from "../../src/lib/pseudonymous.js";
import { withBreaker } from "./circuitBreaker.js";
import { getClerkClient, getVerifiedClerkEmail, OwnerAuthUnavailableError } from "./clerkVerifiedEmail.js";
import { logServerEvent } from "./logServerEvent.js";
import { isPseudonymousTenantError, PseudonymousTenantError } from "./pseudonymous.js";
import { resolveTenant } from "./tenant.js";

const CLERK_SECRET_KEY = process.env.CLERK_SECRET_KEY;

// Optional: Clerk's JWKS public key (PEM). When set, verifyToken() verifies
// fully offline — no JWKS network fetch at all — making auth immune to Clerk
// API outages (otherwise JWKS is fetched and cached ~5 min per warm instance).
const CLERK_JWT_KEY = process.env.CLERK_JWT_KEY;

// Optional hardening: restrict accepted tokens to those minted for our own
// origins (Clerk `azp` claim). Set CLERK_AUTHORIZED_PARTIES to a comma-separated
// origin list (e.g. "https://ae-planner-proxy.vercel.app"). Left unset, any
// token from this Clerk instance is accepted — the current behaviour — so
// enabling this never breaks a correctly-configured frontend.
const CLERK_AUTHORIZED_PARTIES = (process.env.CLERK_AUTHORIZED_PARTIES || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

// The client itself now lives in clerkVerifiedEmail.js (so that module can be
// imported by ownerAuth.js without an import cycle through this file).
// Re-exported here because several callers already import it from auth.js.
export { getClerkClient };

// verifyToken() failure reasons that mean "this token is bad" — all of these
// are producible by the CLIENT (expired/garbled/forged JWTs), so they must
// map to plain "unauthenticated" and must NEVER count as an auth-dependency
// failure: with CB_FAIL_THRESHOLD=5, letting client-craftable errors feed the
// breaker would let five garbage tokens open it and force fail-fast 401s for
// everyone. JWKKidMismatch is deliberately in this set for the same reason —
// the `kid` header of a forged token is attacker-chosen. A genuine Clerk key
// rotation surfaces as mass 401s with or without a tripped breaker.
const INVALID_TOKEN_REASONS = new Set([
  TokenVerificationErrorReason.TokenExpired,
  TokenVerificationErrorReason.TokenInvalid,
  TokenVerificationErrorReason.TokenInvalidAlgorithm,
  TokenVerificationErrorReason.TokenInvalidAuthorizedParties,
  TokenVerificationErrorReason.TokenInvalidSignature,
  TokenVerificationErrorReason.TokenNotActiveYet,
  TokenVerificationErrorReason.TokenIatInTheFuture,
  TokenVerificationErrorReason.TokenVerificationFailed,
  TokenVerificationErrorReason.JWKKidMismatch,
]);

/** True when a verifyToken() error means "bad token", not "Clerk is down". */
export function isInvalidTokenError(err) {
  return err instanceof TokenVerificationError && INVALID_TOKEN_REASONS.has(err.reason);
}

/**
 * Thrown when Clerk token verification failed for a reason that is NOT the
 * token's fault: JWKS fetch failures (network error, non-2xx), a rejected
 * secret key, or any unrecognised error. Routes let this bubble into their
 * withErrorHandler wrapper / top-level catch, so a Clerk outage becomes a
 * 500 + auto-opened incident instead of a silent 401 "logged out".
 */
export class AuthServiceUnavailableError extends Error {
  constructor(cause) {
    super(`auth dependency unavailable: ${cause?.message || cause}`);
    this.name = "AuthServiceUnavailableError";
    this.statusCode = 503; // consumed by reportIncident's fingerprint, not the HTTP response
    this.cause = cause;
  }
}

/**
 * True for any error meaning "the auth dependency is unhealthy", as opposed to
 * "this request is unauthenticated".
 *
 * Any route that wraps getOrCreateUser in a catch (e.g. api/plans.js) must
 * re-throw these so an outage becomes a loud 500 + incident instead of a
 * silent downgrade. (The AI routes used to continue anonymously; since
 * 2026-09-23 they require sign-in and let auth errors propagate.) They used to test one error class by
 * hand, which meant the re-link path's OwnerAuthUnavailableError was swallowed
 * the moment it was introduced. One predicate so a new dependency error can
 * never again be added without every such route inheriting it.
 */
export function isAuthDependencyError(err) {
  return err instanceof AuthServiceUnavailableError || err instanceof OwnerAuthUnavailableError;
}

/**
 * Verify an extracted bearer token (no-token/unconfigured cases are handled
 * BEFORE the breaker, in verifyClerkSession below). Returns { clerkId }, or
 * null when the token is invalid. Throws AuthServiceUnavailableError when
 * verification failed because the auth dependency itself is unhealthy — that
 * throw is what feeds the "auth" circuit breaker. Unknown failure reasons
 * default to the throw side: a hypothetical new client-driven reason would
 * 500 loudly (visible, fixable) instead of silently re-blinding the breaker.
 */
async function verifyClerkSessionInner(token) {
  try {
    const opts = { secretKey: CLERK_SECRET_KEY };
    if (CLERK_AUTHORIZED_PARTIES.length) opts.authorizedParties = CLERK_AUTHORIZED_PARTIES;
    if (CLERK_JWT_KEY) opts.jwtKey = CLERK_JWT_KEY;
    const payload = await verifyToken(token, opts);
    return { clerkId: payload.sub };
  } catch (err) {
    // Invalid or expired token — not a server error, just unauthorized.
    if (isInvalidTokenError(err)) {
      // The reason name ("token-expired", "jwk-kid-mismatch", …) is not
      // secret, and it is the ONLY thing separating "this student's token
      // aged out" from "CLERK_SECRET_KEY belongs to a different Clerk
      // instance than the publishable key this frontend was built with".
      // Without it both land in the log as a bare 401: the preview
      // deployment served silent 401s on every authed route from the
      // 2026-09-12 production cutover to 2026-09-22 because nothing ever
      // said why. The token itself is never logged.
      console.warn("[auth] token rejected:", err.reason);
      return null;
    }
    // Everything else (JWKS fetch/network failures, secret-key rejection,
    // unknown reasons) is a service failure the breaker must see.
    throw new AuthServiceUnavailableError(err);
  }
}

/**
 * Circuit-breaker-wrapped entry point for Clerk session verification (dep
 * "auth" — see api/_lib/circuitBreaker.js). Contract:
 *   - resolves { clerkId } for a valid session;
 *   - resolves null for "unauthenticated" (no/invalid token, Clerk not
 *     configured) AND when the breaker is open (fallback: null = fail-fast
 *     401s while Clerk is known-down, no per-request Clerk round-trips);
 *   - throws AuthServiceUnavailableError when verification hits a service
 *     failure while the breaker is closed/half-open — withBreaker records
 *     the failure (this is what trips the breaker) and rethrows, and the
 *     route's withErrorHandler turns it into a 500 + incident.
 * The `auth` breaker deliberately never fail-opens on a breaker-store error —
 * a broken Redis/Map store denies (fallback: null, i.e. "unauthenticated"),
 * same outcome every existing caller already applies for a missing session
 * (requireAdvisorOrAdmin -> 401, getOrCreateUser -> null user).
 */
export async function verifyClerkSession(req) {
  // No-token / not-configured requests resolve null BEFORE the breaker:
  // recordSuccess() resets the rolling failure window, so if anonymous
  // traffic ran inside withBreaker, every no-token request would wipe the
  // failure count mid-outage and the breaker could never reach
  // CB_FAIL_THRESHOLD. Only real token verifications may feed the breaker.
  const auth = req.headers.authorization || req.headers.Authorization;
  if (!auth?.startsWith("Bearer ")) return null;
  const token = auth.slice(7);
  if (!token) return null;
  if (!CLERK_SECRET_KEY) return null;

  return withBreaker("auth", () => verifyClerkSessionInner(token), { fallback: null });
}

// Clerk answered "no such user": the account was deleted while its JWT still
// verifies (they live about a minute). Distinct from null, which means "could
// not ask" and keeps the old create-with-blank-email fallback.
const CLERK_USER_GONE = Symbol("clerk-user-gone");

/**
 * Fetch user email + name from Clerk's API (cached via Clerk's SDK).
 * Returns { email, name }, CLERK_USER_GONE, or null if not available.
 */
async function fetchClerkUserProfile(clerkId) {
  const clerk = getClerkClient();
  if (!clerk) return null;
  try {
    const user = await clerk.users.getUser(clerkId);
    const primaryEmail = user.emailAddresses?.find((e) => e.id === user.primaryEmailAddressId)?.emailAddress;
    const fallbackEmail = user.emailAddresses?.[0]?.emailAddress;
    return {
      email: primaryEmail || fallbackEmail || "",
      name: [user.firstName, user.lastName].filter(Boolean).join(" ") || null,
    };
  } catch (err) {
    if (err?.status === 404 || err?.errors?.[0]?.code === "resource_not_found") return CLERK_USER_GONE;
    console.warn("[auth] failed to fetch Clerk user profile:", err.message);
    return null;
  }
}

// Opt-in, because it is only correct during a Clerk instance migration.
// Left on permanently it would also re-link a recycled university address to
// the previous holder's plans, so it is a window, not a feature. Unset = off,
// and every other code path behaves exactly as before.
const CLERK_EMAIL_RELINK = process.env.CLERK_EMAIL_RELINK === "1";

/**
 * A returning user arriving with a new Clerk id: adopt their existing users
 * row instead of creating a second one.
 *
 * Safety properties, each load-bearing:
 *  - Identity comes from getVerifiedClerkEmail (PRIMARY *and* verified), never
 *    from fetchClerkUserProfile, which reports unverified addresses and would
 *    turn this into account takeover by attaching victim@university.edu.
 *  - Exactly one candidate row, or nothing happens. users.email has no unique
 *    constraint, so two rows can share an address; adopting an arbitrary one
 *    would hand a stranger's plan to the wrong student.
 *  - Empty emails never match, however many rows hold "".
 *  - A Clerk outage throws rather than falling through to the insert. A 503 is
 *    visible and retryable; a duplicate account is silent and permanent.
 *  - The claim is conditional on the row still holding the OLD clerk_id, so two
 *    concurrent requests cannot both adopt it.
 *
 * @returns {Promise<object|null>} the adopted row, or null to continue to insert
 */
async function relinkByVerifiedEmail(db, clerkId) {
  if (!CLERK_EMAIL_RELINK) return null;

  // Deliberately NOT caught: OwnerAuthUnavailableError must reach the caller.
  const verifiedEmail = await getVerifiedClerkEmail(clerkId);
  if (!verifiedEmail) return null;

  const candidates = await db.select().from(schema.users).where(eq(schema.users.email, verifiedEmail)).limit(2);
  if (candidates.length !== 1) return null;

  const prior = candidates[0];
  if (prior.clerkId === clerkId) return prior;

  const [adopted] = await db
    .update(schema.users)
    .set({ clerkId })
    .where(and(eq(schema.users.id, prior.id), eq(schema.users.clerkId, prior.clerkId)))
    .returning();
  if (!adopted) return null;

  try {
    logServerEvent({
      db,
      type: "auth_relink",
      tenantId: null,
      userId: adopted.id,
      clerkId,
      // Behaviour, not content — no email, no name, and never the old clerk_id
      // in the payload (it is the join key of an account that still exists).
      payload: { reason: "clerk_instance_migration" },
    });
  } catch (logErr) {
    console.warn("[auth] auth_relink log failed:", logErr.message);
  }
  return adopted;
}

/**
 * Resolve the existing users row for a verified Clerk id — by clerk_id, or by
 * adopting the row of the same human under a previous Clerk id. NEVER creates.
 *
 * Every path that resolves a signed-in user must go through this, not a bare
 * `where(eq(users.clerkId, ...))`: a raw lookup silently returns nothing after
 * a Clerk instance migration, and callers read that as "no data for this user"
 * rather than "wrong key". That is how api/delete-account.js came to delete a
 * Clerk account while leaving every database row in place.
 *
 * @returns {Promise<object|null>} the row, or null if this is genuinely new
 */
export async function resolveUserByClerkId(db, clerkId) {
  const existing = await db.select().from(schema.users).where(eq(schema.users.clerkId, clerkId)).limit(1);
  if (existing.length) return existing[0];
  return await relinkByVerifiedEmail(db, clerkId);
}

/**
 * Resolve or create the local users row for the verified Clerk session.
 * Returns the users row, or null if no valid session.
 * On first creation, populates email + name from Clerk so admin tooling
 * (make-admin, admin dashboard) can identify the user.
 */
export async function getOrCreateUser(req) {
  const session = await verifyClerkSession(req);
  if (!session?.clerkId) return null;
  const db = getDb();
  // Resolves by clerk_id, falling back to adopting this human's existing row
  // when they arrive under a NEW Clerk id — which is what a development ->
  // production instance migration does to every user, since the two instances
  // do not share a user store. See docs/security/register.md OPEN-15.
  const existing = await resolveUserByClerkId(db, session.clerkId);

  if (existing) {
    // Backfill email if it's empty (older users created before this fix).
    if (!existing.email) {
      const profile = await fetchClerkUserProfile(session.clerkId);
      if (profile?.email) {
        const [updated] = await db
          .update(schema.users)
          .set({ email: profile.email, name: profile.name })
          .where(eq(schema.users.id, existing.id))
          .returning();
        return updated;
      }
    }
    return existing;
  }

  // New user: fetch Clerk profile first so the row has a real email.
  // Use onConflictDoUpdate to handle the race where two concurrent requests
  // both try to insert the same Clerk user on first sign-in.
  const profile = await fetchClerkUserProfile(session.clerkId);
  // A just-deleted account's last requests (the page's closing analytics
  // flush) must not bring it back as a blank-email row and a fake sign-up.
  if (profile === CLERK_USER_GONE) return null;
  // `_inserted` distinguishes a real INSERT from the conflict-update below:
  // Postgres leaves xmax at 0 on a freshly inserted tuple and sets it to the
  // locking transaction id when ON CONFLICT took the update path. Reaching
  // this branch is NOT proof of an insert — two concurrent first requests both
  // get here and one of them updates — and a sign-up metric that counts
  // returning logins is worse than no metric.
  // Caveat, deliberately accepted: `xmax = 0` is the standard idiom, not a
  // guarantee; it can misreport under subtransaction rollback. The failure
  // mode is one uncounted sign-up, never a wrong user row.
  const [created] = await db
    .insert(schema.users)
    .values({
      clerkId: session.clerkId,
      email: profile?.email || "",
      name: profile?.name || null,
    })
    .onConflictDoUpdate({
      target: schema.users.clerkId,
      set: {
        // Only update email/name if we have new values — don't blank out existing data
        email: profile?.email || "",
        name: profile?.name || null,
      },
    })
    .returning({ ...getTableColumns(schema.users), _inserted: sql`(xmax = 0)` });

  // The neon-http driver decodes bool to a real boolean, but a raw `sql` escape
  // hatch has no drizzle type mapping behind it, so accept the wire form `"t"`
  // too rather than silently counting zero sign-ups if a driver ever changes.
  const wasInserted = created?._inserted === true || created?._inserted === "t";
  if (created) delete created._inserted;

  if (wasInserted) {
    // docs/analytics-spec.md F1 step 2. auth_sign_up was allowlisted from the
    // start and fired from nowhere, so the funnel's second step has never had
    // data. It is logged HERE, on the server, because no client signal can
    // tell a new account from a returning login: createdAt freshness
    // miscounts a returning login after cleared storage, and misses a sign-up
    // completed while the tab was backgrounded. This branch knows for certain.
    //
    // No tenant: a user row is created before any membership exists, so
    // tenantId is genuinely null rather than unknown. Join through memberships
    // if you need to attribute a sign-up to a university.
    //
    // Behaviour, not content — no email, no name. clerkId is passed only as
    // PostHog's distinct_id, exactly as every other logServerEvent call does,
    // and is not written into the payload.
    try {
      logServerEvent({
        db,
        type: "auth_sign_up",
        tenantId: null,
        userId: created.id,
        clerkId: session.clerkId,
        payload: { has_email: Boolean(profile?.email), has_name: Boolean(profile?.name) },
      });
    } catch (logErr) {
      // Never let an analytics write break account creation.
      console.warn("[auth] auth_sign_up log failed:", logErr.message);
    }
  }

  return created;
}

// Fixed sentinel identity for Cortex's local-dev auth bypass (see
// getLocalOrClerkUser below). Not a real Clerk id — no Clerk session can
// ever verify to this value, so it can't collide with a genuine user.
const LOCAL_DEV_CLERK_ID = "local-dev-cortex-user";

/**
 * Resolves a user for Cortex's "clerk" tier without requiring a real Clerk
 * session, for use ONLY behind the router's local-host + local-data-available
 * double-gate (api/cortex/[action].js — same gate as the "local"/"clerk+local"
 * tiers) and ONLY for read-only (GET) actions. A real Clerk session still
 * takes priority when present, so a signed-in dev sees their own data; absent
 * one, this falls back to a fixed local-dev user row so reads work without
 * signing in on a personal dev machine. Never wire this into a write action
 * or skip the caller's host/local-data gate — the host header alone doesn't
 * stop CSRF (see mirror.sync's tier "clerk+local" comment in the router).
 */
export async function getLocalOrClerkUser(req) {
  const clerkUser = await getOrCreateUser(req);
  if (clerkUser) return clerkUser;

  const db = getDb();
  const existing = await db.select().from(schema.users).where(eq(schema.users.clerkId, LOCAL_DEV_CLERK_ID)).limit(1);
  if (existing.length) return existing[0];

  await db
    .insert(schema.users)
    .values({ clerkId: LOCAL_DEV_CLERK_ID, email: "", name: "Local Dev" })
    .onConflictDoNothing({
      target: schema.users.clerkId,
    });
  const [row] = await db.select().from(schema.users).where(eq(schema.users.clerkId, LOCAL_DEV_CLERK_ID)).limit(1);
  return row;
}

// Route files take the error check from here, so they keep one auth import.
export { isPseudonymousTenantError };

/**
 * Ensure a membership row exists for this user in this tenant, defaulting
 * to the "student" role. No-op if a membership already exists (e.g. an
 * admin granted via make-admin) — never downgrades an existing role.
 *
 * ID-account boundary (docs/plans/2026-09-23-pseudonymous-pilot-accounts.md
 * S4). Both refusals need a flagged tenant or an @anon.vetta.study user, so
 * every other user/tenant pair takes the unchanged insert at the bottom:
 *   - a tenant with featureFlags.pseudonymousStudents never self-enrols
 *     anyone. Students join through api/pseudonymous.js, the founder through
 *     make-admin. No membership row → PseudonymousTenantError("join_required").
 *   - an ID account is never enrolled anywhere else → "wrong_tenant".
 *
 * Takes the rows, not their ids: the guard reads user.email and
 * tenant.featureFlags, and every caller already holds both rows.
 */
export async function ensureMembership(db, user, tenant) {
  if (!user?.id || !tenant || typeof tenant !== "object" || !tenant.id) {
    throw new TypeError("ensureMembership(db, user, tenant) expects the user and tenant rows");
  }
  if (isPseudonymousTenant(tenant)) {
    const [row] = await db
      .select({ userId: schema.memberships.userId })
      .from(schema.memberships)
      .where(and(eq(schema.memberships.userId, user.id), eq(schema.memberships.tenantId, tenant.id)))
      .limit(1);
    if (!row) throw new PseudonymousTenantError("join_required");
    return;
  }
  if (isPseudonymousEmail(user.email)) throw new PseudonymousTenantError("wrong_tenant");
  await db
    .insert(schema.memberships)
    .values({ userId: user.id, tenantId: tenant.id })
    .onConflictDoNothing({ target: [schema.memberships.userId, schema.memberships.tenantId] });
}

// CORS allowlist: compiled once per cold-start so regexes aren't rebuilt on
// every request. VERCEL_URL is set at runtime startup and doesn't change.
const _CORS_ORIGINS = [
  "https://ae-planner-proxy.vercel.app",
  "https://ae-planner-proxy-git-backend-v2-*.vercel.app",
  "http://localhost:5173",
  "http://localhost:3000",
];
if (process.env.VERCEL_URL) _CORS_ORIGINS.push(`https://${process.env.VERCEL_URL}`);

// Escape regex metacharacters in literal segments (e.g. "." in ".vercel.app"
// must match a literal dot) — otherwise the allowlist silently accepts more
// origins than intended.
const _CORS_PATTERNS = _CORS_ORIGINS.map((o) => {
  if (o.includes("*")) {
    // Replace "*" with a single-label matcher, NOT ".*". A Vercel preview host
    // label is only [a-z0-9-], and crucially this excludes ".", so the wildcard
    // cannot span into an attacker-controlled subdomain
    // (e.g. ...-v2-evil.attacker.vercel.app no longer matches).
    const pat = o
      .split("*")
      .map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join("[a-z0-9-]+");
    return { regex: new RegExp(`^${pat}$`) };
  }
  return { exact: o };
});

/**
 * Verify the request belongs to a user with at least advisor-level access.
 * Returns { user, tenant, slug, db, role, trackCode } or null (already responded).
 *
 * `opts.isOwner(user)` is the platform-owner check requireAdmin already
 * honours (api/admin/[action].js). Without it the owner, who holds no
 * membership row, could open every admin page but the cohort one, which
 * answered 403 "Advisor or admin access required". The owner gets the
 * admin view: whole cohort, no track filter.
 */
export async function requireAdvisorOrAdmin(req, res, opts = {}) {
  const user = await getOrCreateUser(req);
  if (!user) {
    res.status(401).json({ error: "Sign-in required" });
    return null;
  }
  const tenant = await resolveTenant(req);
  if (!tenant) {
    res.status(400).json({ error: "Missing or unknown tenant" });
    return null;
  }
  const db = getDb();
  const [membership] = await db
    .select(MEMBERSHIP_COLUMNS)
    .from(schema.memberships)
    .where(and(eq(schema.memberships.userId, user.id), eq(schema.memberships.tenantId, tenant.id)))
    .limit(1);
  if (!membership || !["admin", "advisor"].includes(membership.role)) {
    if (opts.isOwner && (await opts.isOwner(user))) {
      return { user, tenant, slug: tenant.slug, db, role: "admin", trackCode: null, isOwner: true };
    }
    res.status(403).json({ error: "Advisor or admin access required" });
    return null;
  }
  return { user, tenant, slug: tenant.slug, db, role: membership.role, trackCode: membership.trackCode || null };
}

export function guardAdvisorTrack(ctx) {
  if (ctx.role === "advisor" && ctx.trackCode === null) return { status: 403, error: "Advisor track not configured" };
  return null;
}

/**
 * Common CORS + method guard helper.
 * Returns true if the request was already handled (e.g. OPTIONS preflight).
 */
export function handleCorsAndMethod(req, res, allowedMethods = ["GET", "POST", "OPTIONS"]) {
  const origin = req.headers.origin || req.headers.Origin;
  const isAllowed = _CORS_PATTERNS.some((p) => (p.regex ? p.regex.test(origin || "") : p.exact === origin));

  // Set to the matched origin or omit (empty string) when denied.
  // CORS is a browser-only mechanism; non-browser clients are not gated here.
  // Vercel prepends the real client IP to x-forwarded-for, so split(",")[0]
  // in rate-limit code gives the actual client IP and cannot be spoofed.
  res.setHeader("Access-Control-Allow-Origin", isAllowed ? origin || "" : "");
  // ACAO varies per request origin — without Vary, a shared cache could serve
  // one origin's ACAO value to another.
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Methods", allowedMethods.join(", "));
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  // CTL-54: with no header, Vercel answers `public, max-age=0, must-revalidate`,
  // which lets a shared cache store personal data. Default to private/no-store.
  // A header set before this call is kept; one set after it (tenants, courses,
  // studyguide) overwrites this, since setHeader replaces.
  if (!res.getHeader?.("Cache-Control")) res.setHeader("Cache-Control", "private, no-store");
  if (req.method === "OPTIONS") {
    res.status(200).end();
    return true;
  }
  if (!allowedMethods.includes(req.method)) {
    res.status(405).json({ error: "Method not allowed" });
    return true;
  }
  return false;
}

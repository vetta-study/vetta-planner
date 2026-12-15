// Regression test for the CORS origin-allowlist wildcard matcher in
// handleCorsAndMethod. The matcher is not exported, so we mirror the exact
// pattern-building logic under test in isolation.
//
// Bug: `allowed.replace("*", ".*")` left literal "." characters in the
// allowlist (e.g. ".vercel.app") as regex metacharacters, so they matched
// ANY character instead of a literal dot — silently widening the allowlist
// beyond the intended Vercel preview-deploy subdomains.
//
// Run with: npx vitest run api/_lib/auth.test.js

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// ── Module mocks for the verifyClerkSession breaker-classification suite ────
// The TokenVerificationError class is defined INSIDE the factory and the tests
// construct thrown errors via the mocked import, so `instanceof` checks in
// auth.js match across the mock boundary.
vi.mock("@clerk/backend", () => ({
  verifyToken: vi.fn(),
  createClerkClient: vi.fn(() => null),
}));
vi.mock("@clerk/backend/errors", () => {
  class TokenVerificationError extends Error {
    constructor({ message, reason } = {}) {
      super(message || reason);
      this.reason = reason;
    }
  }
  return {
    TokenVerificationError,
    TokenVerificationErrorReason: {
      TokenExpired: "token-expired",
      TokenInvalid: "token-invalid",
      TokenInvalidAlgorithm: "token-invalid-algorithm",
      TokenInvalidAuthorizedParties: "token-invalid-authorized-parties",
      TokenInvalidSignature: "token-invalid-signature",
      TokenNotActiveYet: "token-not-active-yet",
      TokenIatInTheFuture: "token-iat-in-the-future",
      TokenVerificationFailed: "token-verification-failed",
      InvalidSecretKey: "secret-key-invalid",
      LocalJWKMissing: "jwk-local-missing",
      RemoteJWKFailedToLoad: "jwk-remote-failed-to-load",
      RemoteJWKInvalid: "jwk-remote-invalid",
      RemoteJWKMissing: "jwk-remote-missing",
      JWKFailedToResolve: "jwk-failed-to-resolve",
      JWKKidMismatch: "jwk-kid-mismatch",
    },
  };
});
vi.mock("../../db/client.js", () => ({
  getDb: vi.fn(),
  // email + id are needed by resolveUserByClerkId's re-link path, which looks a
  // returning user up by verified email and claims their row conditionally.
  schema: {
    users: { clerkId: "users.clerk_id", email: "users.email", id: "users.id" },
    memberships: { userId: "memberships.user_id", tenantId: "memberships.tenant_id" },
  },
}));
vi.mock("../../db/redis.js", () => ({ getRedis: () => null })); // breaker falls back to in-memory Map
vi.mock("./tenant.js", () => ({ resolveTenant: vi.fn() }));
// getOrCreateUser/getLocalOrClerkUser build queries with eq() — a real
// column-aware eq() would choke on the plain-string schema stand-in above, so
// it's mocked to a transparent wrapper (the getLocalOrClerkUser suite below
// never asserts on its shape, only on the db chain's own return values).
vi.mock("drizzle-orm", () => ({
  eq: (a, b) => ({ op: "eq", a, b }),
  and: (...conditions) => ({ op: "and", conditions }),
  // getOrCreateUser asks for every user column plus a raw `(xmax = 0)` flag so
  // it can tell a genuine INSERT from the ON CONFLICT update path.
  getTableColumns: (table) => ({ ...table }),
  sql: (strings, ...values) => ({ op: "sql", strings: [...strings], values }),
}));

const mockLogServerEvent = vi.fn();
vi.mock("./logServerEvent.js", () => ({ logServerEvent: (...a) => mockLogServerEvent(...a) }));

const ALLOWED = "https://ae-planner-proxy-git-backend-v2-*.vercel.app";

function isOriginAllowed(origin, allowed = ALLOWED) {
  const pattern = allowed
    .split("*")
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("[a-z0-9-]+");
  return new RegExp(`^${pattern}$`).test(origin || "");
}

describe("CORS wildcard origin matcher — literal dots must not act as regex wildcards", () => {
  it("allows a legitimate preview-deploy origin", () => {
    expect(isOriginAllowed("https://ae-planner-proxy-git-backend-v2-abc123.vercel.app")).toBe(true);
  });

  it("rejects an origin that swaps the literal dot before 'vercel' for another character", () => {
    // Pre-fix, "." in the pattern matched any character, so this passed.
    expect(isOriginAllowed("https://ae-planner-proxy-git-backend-v2-abc123Xvercel.app")).toBe(false);
  });

  it("rejects an origin that swaps the literal dot before 'app' for another character", () => {
    expect(isOriginAllowed("https://ae-planner-proxy-git-backend-v2-abc123.vercelXapp")).toBe(false);
  });

  it("rejects a different top-level domain entirely", () => {
    expect(isOriginAllowed("https://ae-planner-proxy-git-backend-v2-abc123.vercel.app.evil.com")).toBe(false);
  });

  it("rejects an attacker subdomain smuggled through the wildcard", () => {
    // The wildcard is a single [a-z0-9-]+ label and must not span dots, so an
    // attacker-controlled sub-subdomain under vercel.app cannot match.
    expect(isOriginAllowed("https://ae-planner-proxy-git-backend-v2-x.evil.vercel.app")).toBe(false);
  });

  it("rejects an unrelated origin", () => {
    expect(isOriginAllowed("https://evil.example.com")).toBe(false);
  });
});

// ── verifyClerkSession: error classification feeds the "auth" breaker ───────
// Invalid tokens (client-craftable) resolve null and never count as breaker
// failures; service failures (JWKS fetch, secret-key rejection, unknown
// errors) throw AuthServiceUnavailableError so withBreaker records them.
describe("verifyClerkSession breaker classification", () => {
  const ENV_KEYS = ["CLERK_SECRET_KEY", "CLERK_JWT_KEY", "CLERK_AUTHORIZED_PARTIES", "CB_FAIL_THRESHOLD"];
  const savedEnv = {};

  beforeEach(() => {
    for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
  });
  afterEach(() => {
    for (const k of ENV_KEYS) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
  });

  // auth.js and circuitBreaker.js read env at module load; reset the registry
  // per scenario so each test gets a fresh breaker Map + env snapshot, then
  // import both from the SAME registry generation so they share breaker state.
  async function loadAuth(env = {}) {
    vi.resetModules();
    process.env.CLERK_SECRET_KEY = "sk_test_x";
    delete process.env.CLERK_JWT_KEY;
    delete process.env.CLERK_AUTHORIZED_PARTIES;
    process.env.CB_FAIL_THRESHOLD = "5";
    for (const [k, v] of Object.entries(env)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    const { verifyToken } = await import("@clerk/backend");
    verifyToken.mockReset();
    const errors = await import("@clerk/backend/errors");
    const auth = await import("./auth.js");
    const breaker = await import("./circuitBreaker.js");
    return { verifyToken, errors, auth, breaker };
  }

  const reqWithToken = { headers: { authorization: "Bearer some-jwt" } };

  it("returns null without calling verifyToken when no bearer token is present", async () => {
    const { verifyToken, auth } = await loadAuth();
    expect(await auth.verifyClerkSession({ headers: {} })).toBeNull();
    expect(verifyToken).not.toHaveBeenCalled();
  });

  it("anonymous (no-token) requests do not reset the breaker's failure window", async () => {
    // Regression: the no-token early-return used to run INSIDE withBreaker,
    // so every anonymous request recorded a success and zeroed the failure
    // count — interleaved anonymous traffic could keep the breaker closed
    // through an entire Clerk outage.
    const { verifyToken, auth, breaker } = await loadAuth({ CB_FAIL_THRESHOLD: "2" });
    verifyToken.mockRejectedValue(new TypeError("fetch failed"));
    await expect(auth.verifyClerkSession(reqWithToken)).rejects.toThrow(auth.AuthServiceUnavailableError);
    // Interleave an anonymous request between the two failures.
    expect(await auth.verifyClerkSession({ headers: {} })).toBeNull();
    await expect(auth.verifyClerkSession(reqWithToken)).rejects.toThrow(auth.AuthServiceUnavailableError);
    expect(await breaker.getBreakerState("auth")).toBe("open");
  });

  it("invalid tokens resolve null and never trip the breaker (token-expired ×5)", async () => {
    const { verifyToken, errors, auth, breaker } = await loadAuth();
    verifyToken.mockRejectedValue(
      new errors.TokenVerificationError({
        message: "expired",
        reason: errors.TokenVerificationErrorReason.TokenExpired,
      })
    );
    for (let i = 0; i < 5; i++) {
      expect(await auth.verifyClerkSession(reqWithToken)).toBeNull();
    }
    expect(await breaker.getBreakerState("auth")).toBe("closed");
  });

  it("a forged-kid token (jwk-kid-mismatch) is treated as invalid, not a service failure", async () => {
    const { verifyToken, errors, auth, breaker } = await loadAuth({ CB_FAIL_THRESHOLD: "1" });
    verifyToken.mockRejectedValue(
      new errors.TokenVerificationError({ message: "kid", reason: errors.TokenVerificationErrorReason.JWKKidMismatch })
    );
    expect(await auth.verifyClerkSession(reqWithToken)).toBeNull();
    expect(await breaker.getBreakerState("auth")).toBe("closed");
  });

  it("logs the rejection reason, and never the token, so a key mismatch is diagnosable", async () => {
    const { verifyToken, errors, auth } = await loadAuth({ CB_FAIL_THRESHOLD: "1" });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    verifyToken.mockRejectedValue(
      new errors.TokenVerificationError({ message: "kid", reason: errors.TokenVerificationErrorReason.JWKKidMismatch })
    );

    expect(await auth.verifyClerkSession(reqWithToken)).toBeNull();

    // "jwk-kid-mismatch" is what a CLERK_SECRET_KEY from the wrong Clerk
    // instance looks like; a bare 401 in the log looks identical to an
    // ordinary expiry, which is how a preview deployment stayed broken for
    // ten days.
    expect(warn).toHaveBeenCalledWith("[auth] token rejected:", "jwk-kid-mismatch");
    const logged = warn.mock.calls.flat().join(" ");
    expect(logged).not.toContain(reqWithToken.headers.authorization.slice(7));
    warn.mockRestore();
  });

  it("a JWKS fetch failure throws AuthServiceUnavailableError and trips the breaker", async () => {
    const { verifyToken, errors, auth, breaker } = await loadAuth({ CB_FAIL_THRESHOLD: "1" });
    verifyToken.mockRejectedValue(
      new errors.TokenVerificationError({
        message: "jwks down",
        reason: errors.TokenVerificationErrorReason.RemoteJWKFailedToLoad,
      })
    );
    await expect(auth.verifyClerkSession(reqWithToken)).rejects.toMatchObject({
      name: "AuthServiceUnavailableError",
      statusCode: 503,
      cause: { reason: "jwk-remote-failed-to-load" },
    });
    expect(await breaker.getBreakerState("auth")).toBe("open");
    // Breaker now open: fail-fast null, no Clerk round-trip.
    verifyToken.mockClear();
    expect(await auth.verifyClerkSession(reqWithToken)).toBeNull();
    expect(verifyToken).not.toHaveBeenCalled();
  });

  it("a raw network error (non-TokenVerificationError) counts as a service failure", async () => {
    const { verifyToken, auth, breaker } = await loadAuth({ CB_FAIL_THRESHOLD: "1" });
    verifyToken.mockRejectedValue(new TypeError("fetch failed"));
    await expect(auth.verifyClerkSession(reqWithToken)).rejects.toMatchObject({
      name: "AuthServiceUnavailableError",
    });
    expect(await breaker.getBreakerState("auth")).toBe("open");
  });

  it("a rejected secret key counts as a service failure (operator-actionable outage)", async () => {
    const { verifyToken, errors, auth } = await loadAuth();
    verifyToken.mockRejectedValue(
      new errors.TokenVerificationError({
        message: "bad key",
        reason: errors.TokenVerificationErrorReason.InvalidSecretKey,
      })
    );
    await expect(auth.verifyClerkSession(reqWithToken)).rejects.toMatchObject({
      name: "AuthServiceUnavailableError",
    });
  });

  it("passes jwtKey to verifyToken when CLERK_JWT_KEY is set (networkless verification)", async () => {
    const { verifyToken, auth } = await loadAuth({ CLERK_JWT_KEY: "-----BEGIN PUBLIC KEY-----abc" });
    verifyToken.mockResolvedValue({ sub: "user_1" });
    expect(await auth.verifyClerkSession(reqWithToken)).toEqual({ clerkId: "user_1" });
    expect(verifyToken).toHaveBeenCalledWith(
      "some-jwt",
      expect.objectContaining({ jwtKey: "-----BEGIN PUBLIC KEY-----abc" })
    );
  });
});

// ── getLocalOrClerkUser: Cortex's local-dev bypass fallback user ───────────
// Real Clerk verification stays wired (via getOrCreateUser), so a signed-in
// dev still resolves their own user row; only the no-session path falls back
// to the fixed local-dev sentinel row. Callers (api/cortex/[action].js) are
// responsible for only invoking this behind the local-host + local-data gate
// — that gate itself is exercised in api/cortex/[action].test.js.
describe("getLocalOrClerkUser — Cortex local-dev bypass fallback user", () => {
  const ENV_KEYS = ["CLERK_SECRET_KEY", "CLERK_JWT_KEY", "CLERK_AUTHORIZED_PARTIES"];
  const savedEnv = {};

  beforeEach(() => {
    for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
  });
  afterEach(() => {
    for (const k of ENV_KEYS) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
  });

  function makeSelectChain(rows) {
    return { from: vi.fn().mockReturnThis(), where: vi.fn().mockReturnThis(), limit: vi.fn().mockResolvedValue(rows) };
  }
  function makeInsertChain() {
    return { values: vi.fn().mockReturnThis(), onConflictDoNothing: vi.fn().mockResolvedValue(undefined) };
  }

  // Fresh module registry per test (same convention as loadAuth above) so
  // each test controls its own getDb()/verifyToken() mock instances.
  async function loadAuthWithDb() {
    vi.resetModules();
    process.env.CLERK_SECRET_KEY = "sk_test_x";
    delete process.env.CLERK_JWT_KEY;
    delete process.env.CLERK_AUTHORIZED_PARTIES;
    const { verifyToken } = await import("@clerk/backend");
    verifyToken.mockReset();
    const { getDb } = await import("../../db/client.js");
    const auth = await import("./auth.js");
    return { verifyToken, getDb, auth };
  }

  it("creates the fixed local-dev user row when none exists yet and no Clerk session is present", async () => {
    const { getDb, auth } = await loadAuthWithDb();
    const selectNoneChain = makeSelectChain([]);
    const insertChain = makeInsertChain();
    const selectCreatedChain = makeSelectChain([{ id: "local-1", clerkId: "local-dev-cortex-user" }]);
    let selectCalls = 0;
    const fakeDb = {
      select: vi.fn(() => (selectCalls++ === 0 ? selectNoneChain : selectCreatedChain)),
      insert: vi.fn(() => insertChain),
    };
    getDb.mockReturnValue(fakeDb);

    const user = await auth.getLocalOrClerkUser({ headers: {} });

    expect(user).toEqual({ id: "local-1", clerkId: "local-dev-cortex-user" });
    expect(insertChain.onConflictDoNothing).toHaveBeenCalled();
  });

  it("reuses the existing local-dev user row without inserting again", async () => {
    const { getDb, auth } = await loadAuthWithDb();
    const selectChain = makeSelectChain([{ id: "local-1", clerkId: "local-dev-cortex-user" }]);
    const fakeDb = { select: vi.fn(() => selectChain), insert: vi.fn() };
    getDb.mockReturnValue(fakeDb);

    const user = await auth.getLocalOrClerkUser({ headers: {} });

    expect(user).toEqual({ id: "local-1", clerkId: "local-dev-cortex-user" });
    expect(fakeDb.insert).not.toHaveBeenCalled();
  });

  it("prefers a real Clerk session over the local-dev fallback", async () => {
    const { verifyToken, getDb, auth } = await loadAuthWithDb();
    verifyToken.mockResolvedValue({ sub: "clerk-user-1" });
    const existingChain = makeSelectChain([{ id: "real-1", clerkId: "clerk-user-1", email: "a@b.com" }]);
    const fakeDb = { select: vi.fn(() => existingChain), insert: vi.fn() };
    getDb.mockReturnValue(fakeDb);

    const user = await auth.getLocalOrClerkUser({ headers: { authorization: "Bearer some-jwt" } });

    expect(user).toEqual({ id: "real-1", clerkId: "clerk-user-1", email: "a@b.com" });
    expect(fakeDb.insert).not.toHaveBeenCalled();
  });
});

// ── getOrCreateUser: the auth_sign_up event ────────────────────────────────
// auth_sign_up is F1's second funnel step and was allowlisted from day one
// while being fired from nowhere, so "invite → account" conversion had no
// data. It has to be emitted here rather than from the browser: no client
// signal can distinguish a brand-new account from a returning login (a cleared
// storage key looks identical, and a sign-up finished in a backgrounded tab is
// missed entirely).
//
// The subtlety these tests exist for: reaching the "new user" branch does NOT
// prove a row was inserted. The insert is an upsert, so two concurrent
// first-requests both land here and one of them takes the update path. Only
// the `(xmax = 0)` flag separates them, and a sign-up metric that counts
// returning logins is worse than no metric at all.
describe("getOrCreateUser — auth_sign_up", () => {
  const ENV_KEYS = ["CLERK_SECRET_KEY", "CLERK_JWT_KEY", "CLERK_AUTHORIZED_PARTIES"];
  const savedEnv = {};

  beforeEach(() => {
    for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
    mockLogServerEvent.mockReset();
  });
  afterEach(() => {
    for (const k of ENV_KEYS) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
  });

  function makeSelectChain(rows) {
    return { from: vi.fn().mockReturnThis(), where: vi.fn().mockReturnThis(), limit: vi.fn().mockResolvedValue(rows) };
  }
  function makeUpsertChain(rows) {
    return {
      values: vi.fn().mockReturnThis(),
      onConflictDoUpdate: vi.fn().mockReturnThis(),
      returning: vi.fn().mockResolvedValue(rows),
    };
  }

  async function load({ existingRows = [], upsertRows = [], clerkGetUser = null } = {}) {
    vi.resetModules();
    process.env.CLERK_SECRET_KEY = "sk_test_x";
    delete process.env.CLERK_JWT_KEY;
    delete process.env.CLERK_AUTHORIZED_PARTIES;
    const { verifyToken, createClerkClient } = await import("@clerk/backend");
    verifyToken.mockReset();
    verifyToken.mockResolvedValue({ sub: "clerk-new-1" });
    createClerkClient.mockReturnValue(clerkGetUser ? { users: { getUser: clerkGetUser } } : null);
    const { getDb } = await import("../../db/client.js");
    const selectChain = makeSelectChain(existingRows);
    const upsertChain = makeUpsertChain(upsertRows);
    const fakeDb = { select: vi.fn(() => selectChain), insert: vi.fn(() => upsertChain), update: vi.fn() };
    getDb.mockReturnValue(fakeDb);
    const auth = await import("./auth.js");
    return { auth, fakeDb, upsertChain };
  }

  const req = { headers: { authorization: "Bearer some-jwt" } };

  it("logs auth_sign_up when the row was genuinely inserted", async () => {
    const { auth, upsertChain } = await load({
      upsertRows: [{ id: "u-1", clerkId: "clerk-new-1", email: "", name: null, _inserted: true }],
    });

    const user = await auth.getOrCreateUser(req);

    expect(mockLogServerEvent).toHaveBeenCalledTimes(1);
    const logged = mockLogServerEvent.mock.calls[0][0];
    expect(logged.type).toBe("auth_sign_up");
    expect(logged.userId).toBe("u-1");
    expect(logged.clerkId).toBe("clerk-new-1");
    // A users row exists before any membership does, so there is genuinely no
    // tenant to attribute yet — null, not a guess. Attribution comes from
    // joining memberships later.
    expect(logged.tenantId).toBeNull();
    expect(user.id).toBe("u-1");
    // The flag is an internal detail of the detection, not part of the row
    // every caller of getOrCreateUser receives.
    expect(user).not.toHaveProperty("_inserted");
    expect(upsertChain.returning).toHaveBeenCalledWith(expect.objectContaining({ _inserted: expect.anything() }));
  });

  it("does NOT log auth_sign_up when the upsert took the conflict-update path", async () => {
    // Two concurrent first requests both reach this branch; exactly one of
    // them actually inserted. Logging both would inflate sign-ups by counting
    // a race, and inflate them most on the busiest days.
    const { auth } = await load({
      upsertRows: [{ id: "u-2", clerkId: "clerk-new-1", email: "a@b.com", name: "A", _inserted: false }],
    });

    const user = await auth.getOrCreateUser(req);

    expect(mockLogServerEvent).not.toHaveBeenCalled();
    expect(user.id).toBe("u-2");
    expect(user).not.toHaveProperty("_inserted");
  });

  it("treats the raw wire form 't' as an insert", async () => {
    // `(xmax = 0)` is a raw SQL escape hatch with no drizzle type mapping
    // behind it. The neon-http driver decodes it to a boolean today; if a
    // driver ever hands back Postgres' text form instead, silently counting
    // zero sign-ups would look exactly like nobody signing up.
    const { auth } = await load({
      upsertRows: [{ id: "u-3", clerkId: "clerk-new-1", _inserted: "t" }],
    });

    await auth.getOrCreateUser(req);

    expect(mockLogServerEvent).toHaveBeenCalledTimes(1);
    expect(mockLogServerEvent.mock.calls[0][0].type).toBe("auth_sign_up");
  });

  it("does not log for a user who already had a row", async () => {
    const { auth, fakeDb } = await load({
      existingRows: [{ id: "u-old", clerkId: "clerk-new-1", email: "a@b.com" }],
    });

    const user = await auth.getOrCreateUser(req);

    expect(user.id).toBe("u-old");
    expect(fakeDb.insert).not.toHaveBeenCalled();
    expect(mockLogServerEvent).not.toHaveBeenCalled();
  });

  it("records behaviour, not content — no email or name in the payload", async () => {
    const { auth } = await load({
      upsertRows: [{ id: "u-4", clerkId: "clerk-new-1", email: "student@tum.de", name: "A Student", _inserted: true }],
    });

    await auth.getOrCreateUser(req);

    const logged = mockLogServerEvent.mock.calls[0][0];
    expect(logged.payload).toEqual({ has_email: false, has_name: false });
    const serialized = JSON.stringify(logged.payload);
    expect(serialized).not.toContain("student@tum.de");
    expect(serialized).not.toContain("A Student");
  });

  it("still returns the created user when the analytics write throws", async () => {
    const { auth } = await load({
      upsertRows: [{ id: "u-5", clerkId: "clerk-new-1", _inserted: true }],
    });
    mockLogServerEvent.mockImplementationOnce(() => {
      throw new Error("events table unreachable");
    });

    const user = await auth.getOrCreateUser(req);

    // Account creation must never fail because a metric could not be written.
    expect(user.id).toBe("u-5");
  });

  // "Delete account" removes the row and the Clerk user, but the page's closing
  // analytics flush still carries a JWT that verifies for a few seconds. That
  // request used to re-create the row with a blank email and log a fake
  // auth_sign_up (prod, 2026-09-27: one ghost row per deleted account).
  it("does not re-create a user whose Clerk account is gone", async () => {
    const gone = Object.assign(new Error("Not Found"), { status: 404, errors: [{ code: "resource_not_found" }] });
    const { auth, fakeDb } = await load({ clerkGetUser: vi.fn().mockRejectedValue(gone) });

    const user = await auth.getOrCreateUser(req);

    expect(user).toBeNull();
    expect(fakeDb.insert).not.toHaveBeenCalled();
    expect(mockLogServerEvent).not.toHaveBeenCalled();
  });

  it("still creates the user when Clerk only fails transiently", async () => {
    const outage = Object.assign(new Error("Service Unavailable"), { status: 503 });
    const { auth, fakeDb } = await load({
      clerkGetUser: vi.fn().mockRejectedValue(outage),
      upsertRows: [{ id: "u-6", clerkId: "clerk-new-1", email: "", name: null, _inserted: true }],
    });

    const user = await auth.getOrCreateUser(req);

    expect(user.id).toBe("u-6");
    expect(fakeDb.insert).toHaveBeenCalledTimes(1);
  });
});

describe("handleCorsAndMethod — Vary header", () => {
  function makeRes() {
    const res = { headers: {}, statusCode: null };
    res.setHeader = vi.fn((k, v) => {
      res.headers[k] = v;
    });
    res.status = vi.fn((c) => {
      res.statusCode = c;
      return res;
    });
    res.json = vi.fn(() => res);
    res.end = vi.fn(() => res);
    return res;
  }

  it("sets Vary: Origin alongside the per-request Access-Control-Allow-Origin", async () => {
    vi.resetModules();
    const auth = await import("./auth.js");
    const res = makeRes();
    auth.handleCorsAndMethod({ method: "POST", headers: { origin: "http://localhost:5173" } }, res, [
      "POST",
      "OPTIONS",
    ]);
    expect(res.headers.Vary).toBe("Origin");
    expect(res.headers["Access-Control-Allow-Origin"]).toBe("http://localhost:5173");
  });

  it("sets Vary: Origin even when the origin is denied", async () => {
    vi.resetModules();
    const auth = await import("./auth.js");
    const res = makeRes();
    auth.handleCorsAndMethod({ method: "POST", headers: { origin: "https://evil.example" } }, res, ["POST", "OPTIONS"]);
    expect(res.headers.Vary).toBe("Origin");
    expect(res.headers["Access-Control-Allow-Origin"]).toBe("");
  });
});

describe("handleCorsAndMethod — default Cache-Control (CTL-54)", () => {
  // Node's ServerResponse: header names are case-insensitive, setHeader replaces.
  function makeRes() {
    const h = {};
    return {
      setHeader: (k, v) => {
        h[k.toLowerCase()] = v;
      },
      getHeader: (k) => h[k.toLowerCase()],
      status() {
        return this;
      },
      json() {
        return this;
      },
      end() {
        return this;
      },
    };
  }
  const req = { method: "GET", headers: { origin: "http://localhost:5173" } };

  it("defaults to private, no-store so a shared cache never stores personal data", async () => {
    vi.resetModules();
    const auth = await import("./auth.js");
    const res = makeRes();
    expect(auth.handleCorsAndMethod(req, res)).toBe(false);
    expect(res.getHeader("Cache-Control")).toBe("private, no-store");
  });

  it("keeps a Cache-Control the handler set before calling it", async () => {
    vi.resetModules();
    const auth = await import("./auth.js");
    const res = makeRes();
    res.setHeader("Cache-Control", "private, max-age=60");
    auth.handleCorsAndMethod(req, res);
    expect(res.getHeader("Cache-Control")).toBe("private, max-age=60");
  });

  it("is overwritten by a Cache-Control the handler sets after it (edge-cached /api/tenants)", async () => {
    vi.resetModules();
    const auth = await import("./auth.js");
    const res = makeRes();
    auth.handleCorsAndMethod(req, res);
    res.setHeader("Cache-Control", "public, max-age=300, stale-while-revalidate=900");
    expect(res.getHeader("Cache-Control")).toBe("public, max-age=300, stale-while-revalidate=900");
  });

  it("also applies to the OPTIONS preflight and the 405 refusal", async () => {
    vi.resetModules();
    const auth = await import("./auth.js");
    for (const method of ["OPTIONS", "DELETE"]) {
      const res = makeRes();
      expect(auth.handleCorsAndMethod({ ...req, method }, res)).toBe(true);
      expect(res.getHeader("Cache-Control")).toBe("private, no-store");
    }
  });
});

// ── getOrCreateUser / resolveUserByClerkId — re-link after a Clerk instance
// migration ───────────────────────────────────────────────────────────────────
//
// Clerk development and production instances do not share a user store, so
// creating the production instance mints a NEW clerk_id for every existing
// human. Without re-linking, each returning student silently gets a fresh empty
// row and their memberships, plans, submissions and SIS records stay attached
// to a row nothing can reach. See docs/security/register.md OPEN-15.

describe("getOrCreateUser — re-link by verified email", () => {
  const ENV_KEYS = ["CLERK_SECRET_KEY", "CLERK_JWT_KEY", "CLERK_AUTHORIZED_PARTIES", "CLERK_EMAIL_RELINK"];
  const savedEnv = {};

  beforeEach(() => {
    for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
    mockLogServerEvent.mockReset();
  });
  afterEach(() => {
    for (const k of ENV_KEYS) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
  });

  const NEW_CLERK_ID = "clerk-prod-new";
  const PRIOR_ROW = { id: "u-existing", clerkId: "clerk-dev-old", email: "student@tudelft.nl", name: "A Student" };

  // select() is called twice on the re-link path — by clerk_id, then by email —
  // so results come off a queue rather than a single fixed chain.
  function makeSelectChain(rows) {
    return { from: vi.fn().mockReturnThis(), where: vi.fn().mockReturnThis(), limit: vi.fn().mockResolvedValue(rows) };
  }

  async function load({ relink = "1", byClerkId = [], byEmail = [], verifiedEmail = "student@tudelft.nl" } = {}) {
    vi.resetModules();
    process.env.CLERK_SECRET_KEY = "sk_test_x";
    delete process.env.CLERK_JWT_KEY;
    delete process.env.CLERK_AUTHORIZED_PARTIES;
    if (relink === null) delete process.env.CLERK_EMAIL_RELINK;
    else process.env.CLERK_EMAIL_RELINK = relink;

    const mockGetVerifiedClerkEmail = vi.fn();
    if (verifiedEmail instanceof Error) mockGetVerifiedClerkEmail.mockRejectedValue(verifiedEmail);
    else mockGetVerifiedClerkEmail.mockResolvedValue(verifiedEmail);
    vi.doMock("./clerkVerifiedEmail.js", () => ({
      getClerkClient: () => null,
      getVerifiedClerkEmail: (...a) => mockGetVerifiedClerkEmail(...a),
      OwnerAuthUnavailableError: class extends Error {},
    }));

    const { verifyToken } = await import("@clerk/backend");
    verifyToken.mockReset();
    verifyToken.mockResolvedValue({ sub: NEW_CLERK_ID });

    const { getDb } = await import("../../db/client.js");
    const selectQueue = [byClerkId, byEmail];
    const updateChain = {
      set: vi.fn().mockReturnThis(),
      where: vi.fn().mockReturnThis(),
      returning: vi.fn().mockResolvedValue([{ ...PRIOR_ROW, clerkId: NEW_CLERK_ID }]),
    };
    const upsertChain = {
      values: vi.fn().mockReturnThis(),
      onConflictDoUpdate: vi.fn().mockReturnThis(),
      returning: vi.fn().mockResolvedValue([{ id: "u-fresh", clerkId: NEW_CLERK_ID, email: "", name: null }]),
    };
    const fakeDb = {
      select: vi.fn(() => makeSelectChain(selectQueue.shift() ?? [])),
      update: vi.fn(() => updateChain),
      insert: vi.fn(() => upsertChain),
    };
    getDb.mockReturnValue(fakeDb);

    const auth = await import("./auth.js");
    return { auth, fakeDb, updateChain, upsertChain, mockGetVerifiedClerkEmail };
  }

  const req = { headers: { authorization: "Bearer some-jwt" } };

  it("adopts the existing row instead of creating a second one", async () => {
    const { auth, fakeDb, updateChain } = await load({ byEmail: [PRIOR_ROW] });

    const user = await auth.getOrCreateUser(req);

    expect(user.id).toBe("u-existing");
    expect(user.clerkId).toBe(NEW_CLERK_ID);
    expect(updateChain.set).toHaveBeenCalledWith({ clerkId: NEW_CLERK_ID });
    expect(fakeDb.insert).not.toHaveBeenCalled();
  });

  it("logs auth_relink, not auth_sign_up — a returning user is not a sign-up", async () => {
    const { auth } = await load({ byEmail: [PRIOR_ROW] });

    await auth.getOrCreateUser(req);

    expect(mockLogServerEvent).toHaveBeenCalledTimes(1);
    const logged = mockLogServerEvent.mock.calls[0][0];
    expect(logged.type).toBe("auth_relink");
    expect(logged.userId).toBe("u-existing");
    // Behaviour, not content: no email, and never the old clerk_id.
    expect(JSON.stringify(logged.payload)).not.toContain("@");
    expect(JSON.stringify(logged.payload)).not.toContain("clerk-dev-old");
  });

  it("is OFF unless CLERK_EMAIL_RELINK=1 — a recycled address must not inherit a stranger's plans", async () => {
    const { auth, fakeDb, mockGetVerifiedClerkEmail } = await load({ relink: null, byEmail: [PRIOR_ROW] });

    const user = await auth.getOrCreateUser(req);

    expect(mockGetVerifiedClerkEmail).not.toHaveBeenCalled();
    expect(fakeDb.update).not.toHaveBeenCalled();
    expect(user.id).toBe("u-fresh");
  });

  it("refuses to adopt when two rows share the email — users.email has no unique constraint", async () => {
    const { auth, fakeDb } = await load({
      byEmail: [PRIOR_ROW, { ...PRIOR_ROW, id: "u-other", clerkId: "clerk-dev-other" }],
    });

    const user = await auth.getOrCreateUser(req);

    expect(fakeDb.update).not.toHaveBeenCalled();
    expect(user.id).toBe("u-fresh");
  });

  it("creates a genuinely new user normally when no row matches the email", async () => {
    const { auth, fakeDb } = await load({ byEmail: [] });

    const user = await auth.getOrCreateUser(req);

    expect(fakeDb.update).not.toHaveBeenCalled();
    expect(user.id).toBe("u-fresh");
  });

  it("never adopts on an unverified email — getVerifiedClerkEmail resolving null stops it", async () => {
    const { auth, fakeDb } = await load({ verifiedEmail: null, byEmail: [PRIOR_ROW] });

    const user = await auth.getOrCreateUser(req);

    expect(fakeDb.update).not.toHaveBeenCalled();
    expect(user.id).toBe("u-fresh");
  });

  it("throws on a Clerk outage rather than forking the account", async () => {
    // A 503 is visible and retryable; a duplicate account is silent and
    // permanent. This must NOT fall through to the insert.
    const { auth, fakeDb } = await load({ verifiedEmail: new Error("clerk down") });

    await expect(auth.getOrCreateUser(req)).rejects.toThrow("clerk down");
    expect(fakeDb.insert).not.toHaveBeenCalled();
  });

  it("skips the re-link entirely when the clerk_id already resolves", async () => {
    const existing = { ...PRIOR_ROW, clerkId: NEW_CLERK_ID };
    const { auth, fakeDb, mockGetVerifiedClerkEmail } = await load({ byClerkId: [existing] });

    const user = await auth.getOrCreateUser(req);

    expect(user).toEqual(existing);
    expect(mockGetVerifiedClerkEmail).not.toHaveBeenCalled();
    expect(fakeDb.update).not.toHaveBeenCalled();
    expect(fakeDb.insert).not.toHaveBeenCalled();
  });
});

// ── isAuthDependencyError ────────────────────────────────────────────────────
// api/chat.js, api/agent.js and api/professions-lookup.js each tolerate an
// anonymous user and must re-throw a dependency outage rather than silently
// downgrading a signed-in student. They tested ONE error class by hand, so the
// re-link path's OwnerAuthUnavailableError was swallowed the day it was added —
// during exactly the Clerk cutover window where flakiness is most likely.

describe("isAuthDependencyError", () => {
  async function load() {
    vi.resetModules();
    process.env.CLERK_SECRET_KEY = "sk_test_x";
    return await import("./auth.js");
  }

  it("is true for AuthServiceUnavailableError", async () => {
    const auth = await load();
    expect(auth.isAuthDependencyError(new auth.AuthServiceUnavailableError(new Error("jwks down")))).toBe(true);
  });

  it("is true for OwnerAuthUnavailableError — the one the re-link path raises", async () => {
    const auth = await load();
    const { OwnerAuthUnavailableError } = await import("./clerkVerifiedEmail.js");
    expect(auth.isAuthDependencyError(new OwnerAuthUnavailableError(new Error("clerk down")))).toBe(true);
  });

  it("is false for an ordinary error, so 'DB not configured' still degrades to anonymous", async () => {
    const auth = await load();
    expect(auth.isAuthDependencyError(new Error('relation "users" does not exist'))).toBe(false);
    expect(auth.isAuthDependencyError(null)).toBe(false);
    expect(auth.isAuthDependencyError(undefined)).toBe(false);
  });
});

// ── requireAdvisorOrAdmin — platform-owner fallback ──────────────────────────
// The owner holds no membership row; without opts.isOwner they got a 403 on
// every advisor-gated admin action.

describe("requireAdvisorOrAdmin — opts.isOwner", () => {
  async function load(membershipRows) {
    vi.resetModules();
    process.env.CLERK_SECRET_KEY = "sk_test_x";
    delete process.env.CLERK_JWT_KEY;
    delete process.env.CLERK_AUTHORIZED_PARTIES;
    const { verifyToken, createClerkClient } = await import("@clerk/backend");
    verifyToken.mockReset();
    verifyToken.mockResolvedValue({ sub: "clerk-1" });
    createClerkClient.mockReturnValue(null);
    const chain = (rows) => ({
      from: vi.fn().mockReturnThis(),
      where: vi.fn().mockReturnThis(),
      limit: vi.fn().mockResolvedValue(rows),
    });
    const user = { id: "u-1", clerkId: "clerk-1", email: "o@x.io" };
    const fakeDb = {
      select: vi
        .fn()
        .mockReturnValueOnce(chain([user]))
        .mockReturnValueOnce(chain(membershipRows)),
    };
    const { getDb } = await import("../../db/client.js");
    getDb.mockReturnValue(fakeDb);
    const { resolveTenant } = await import("./tenant.js");
    resolveTenant.mockResolvedValue({ id: 7, slug: "tudelft" });
    return await import("./auth.js");
  }
  const req = { headers: { authorization: "Bearer some-jwt" } };
  const makeRes = () => {
    const res = {};
    res.status = vi.fn(() => res);
    res.json = vi.fn(() => res);
    return res;
  };

  it("no membership + isOwner true: returns the admin view, no 403", async () => {
    const auth = await load([]);
    const res = makeRes();
    const isOwner = vi.fn().mockResolvedValue(true);
    const ctx = await auth.requireAdvisorOrAdmin(req, res, { isOwner });
    expect(ctx).toMatchObject({ role: "admin", trackCode: null, isOwner: true, slug: "tudelft" });
    expect(isOwner).toHaveBeenCalledWith(expect.objectContaining({ id: "u-1" }));
    expect(res.status).not.toHaveBeenCalled();
  });

  it("no membership + isOwner false: 403 unchanged", async () => {
    const auth = await load([]);
    const res = makeRes();
    const ctx = await auth.requireAdvisorOrAdmin(req, res, { isOwner: vi.fn().mockResolvedValue(false) });
    expect(ctx).toBeNull();
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith({ error: "Advisor or admin access required" });
  });

  it("no membership and no opts: 403 unchanged", async () => {
    const auth = await load([]);
    const res = makeRes();
    const ctx = await auth.requireAdvisorOrAdmin(req, res);
    expect(ctx).toBeNull();
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith({ error: "Advisor or admin access required" });
  });

  it("advisor membership: keeps role advisor and never consults isOwner", async () => {
    const auth = await load([{ role: "advisor", trackCode: "ASM" }]);
    const res = makeRes();
    const isOwner = vi.fn().mockResolvedValue(true);
    const ctx = await auth.requireAdvisorOrAdmin(req, res, { isOwner });
    expect(ctx).toMatchObject({ role: "advisor", trackCode: "ASM" });
    expect(ctx.isOwner).toBeUndefined();
    expect(isOwner).not.toHaveBeenCalled();
    expect(res.status).not.toHaveBeenCalled();
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

// withBreaker is mocked to just call fn() (and route thrown errors through
// opts.fallback exactly like the real implementation does on a `fn()`
// failure while the breaker is closed) — breaker state-machine behavior
// itself is covered by circuitBreaker.test.js; these tests only need to
// verify ownerAuth.js's own logic (email verification, memoization, error
// normalization).
vi.mock("./circuitBreaker.js", () => ({
  withBreaker: async (_dep, fn, opts) => {
    try {
      return await fn();
    } catch (err) {
      if (opts?.fallback !== undefined) {
        return typeof opts.fallback === "function" ? opts.fallback(err) : opts.fallback;
      }
      throw err;
    }
  },
}));

const mockGetOrCreateUser = vi.fn();
vi.mock("./auth.js", () => ({
  getOrCreateUser: (...a) => mockGetOrCreateUser(...a),
}));

// getVerifiedClerkEmail and its own error class moved to clerkVerifiedEmail.js
// (auth.js needs them too, and importing ownerAuth.js from auth.js would close
// a cycle). ownerAuth.js re-exports both, so the gate's contract is unchanged;
// the primitive's own behaviour is covered by clerkVerifiedEmail.test.js.
// vi.hoisted because vi.mock factories are lifted above this file's top-level
// declarations — the same reason auth.test.js hoists its own error class.
const { MockOwnerAuthUnavailableError, mockGetVerifiedClerkEmail } = vi.hoisted(() => ({
  MockOwnerAuthUnavailableError: class extends Error {
    constructor(cause) {
      super(`owner auth dependency unavailable: ${cause?.message || cause}`);
      this.name = "OwnerAuthUnavailableError";
      this.cause = cause;
    }
  },
  mockGetVerifiedClerkEmail: vi.fn(),
}));
vi.mock("./clerkVerifiedEmail.js", () => ({
  getClerkClient: () => null,
  getVerifiedClerkEmail: (...a) => mockGetVerifiedClerkEmail(...a),
  OwnerAuthUnavailableError: MockOwnerAuthUnavailableError,
}));

const mockDb = { marker: "owner-auth-db" };
vi.mock("../../db/client.js", () => ({
  getDb: () => mockDb,
}));

import { isPlatformOwner, parseOwnerEmails, requireOwner } from "./ownerAuth.js";

beforeEach(() => {
  vi.clearAllMocks();
});

function makeRes() {
  const res = { statusCode: null, body: null };
  res.status = vi.fn((c) => {
    res.statusCode = c;
    return res;
  });
  res.json = vi.fn((b) => {
    res.body = b;
    return res;
  });
  return res;
}

// ── parseOwnerEmails ──────────────────────────────────────────────────────────

describe("parseOwnerEmails", () => {
  it("splits, trims, and lowercases a CSV list", () => {
    expect(parseOwnerEmails(" Alice@Example.com , bob@example.com ")).toEqual(["alice@example.com", "bob@example.com"]);
  });

  it("drops empty entries", () => {
    expect(parseOwnerEmails("a@x.com,,  ,b@x.com")).toEqual(["a@x.com", "b@x.com"]);
  });

  it("de-dupes case-insensitively", () => {
    expect(parseOwnerEmails("a@x.com,A@X.com")).toEqual(["a@x.com"]);
  });

  it("returns an empty array for undefined/null/empty input", () => {
    expect(parseOwnerEmails(undefined)).toEqual([]);
    expect(parseOwnerEmails(null)).toEqual([]);
    expect(parseOwnerEmails("")).toEqual([]);
  });
});

// ── isPlatformOwner ───────────────────────────────────────────────────────────

describe("isPlatformOwner", () => {
  it("matches case-insensitively", () => {
    expect(isPlatformOwner("Alice@Example.com", ["alice@example.com"])).toBe(true);
  });

  it("returns false for a non-matching email", () => {
    expect(isPlatformOwner("eve@example.com", ["alice@example.com"])).toBe(false);
  });

  it("hard-false for an empty-string email, even against an empty list", () => {
    expect(isPlatformOwner("", [])).toBe(false);
  });

  it("hard-false for null/undefined email", () => {
    expect(isPlatformOwner(null, ["alice@example.com"])).toBe(false);
    expect(isPlatformOwner(undefined, ["alice@example.com"])).toBe(false);
  });

  it("returns false when the allowlist is empty (env unset)", () => {
    expect(isPlatformOwner("alice@example.com", [])).toBe(false);
  });
});

// ── requireOwner ──────────────────────────────────────────────────────────

describe("requireOwner", () => {
  const OWNER_EMAILS = ["owner@example.com"];

  // requireOwner is driven through the mocked getVerifiedClerkEmail rather than
  // a fake Clerk client: the gate contracts on what that primitive RETURNS or
  // THROWS, and the primitive itself is covered in clerkVerifiedEmail.test.js.
  function ownerUser(clerkId) {
    mockGetOrCreateUser.mockResolvedValue({ id: "u1", clerkId });
  }

  it("401s when there is no signed-in user", async () => {
    mockGetOrCreateUser.mockResolvedValue(null);
    const res = makeRes();
    const ctx = await requireOwner({}, res, OWNER_EMAILS);
    expect(ctx).toBeNull();
    expect(res.statusCode).toBe(401);
  });

  it("403s when the owner allowlist is empty, even for a verified Clerk user", async () => {
    ownerUser("clerk-req-empty-allowlist");
    const res = makeRes();
    const ctx = await requireOwner({}, res, []);
    expect(ctx).toBeNull();
    expect(res.statusCode).toBe(403);
    expect(mockGetVerifiedClerkEmail).not.toHaveBeenCalled(); // short-circuits before the Clerk round-trip
  });

  it("503s when the verified-email lookup is unavailable", async () => {
    ownerUser("clerk-req-unavailable");
    mockGetVerifiedClerkEmail.mockRejectedValue(new MockOwnerAuthUnavailableError(new Error("clerk down")));
    const res = makeRes();
    const ctx = await requireOwner({}, res, OWNER_EMAILS);
    expect(ctx).toBeNull();
    expect(res.statusCode).toBe(503);
  });

  it("403s when the verified email is not on the allowlist", async () => {
    ownerUser("clerk-req-non-owner");
    mockGetVerifiedClerkEmail.mockResolvedValue("eve@example.com");
    const res = makeRes();
    const ctx = await requireOwner({}, res, OWNER_EMAILS);
    expect(ctx).toBeNull();
    expect(res.statusCode).toBe(403);
  });

  it("returns { user, db } for a verified owner", async () => {
    ownerUser("clerk-req-verified-owner");
    mockGetVerifiedClerkEmail.mockResolvedValue("owner@example.com");
    const res = makeRes();
    const ctx = await requireOwner({}, res, OWNER_EMAILS);
    expect(ctx).toEqual({ user: { id: "u1", clerkId: "clerk-req-verified-owner" }, db: mockDb });
    expect(res.status).not.toHaveBeenCalled();
  });

  it("propagates a getOrCreateUser failure instead of resolving null/403", async () => {
    // getVerifiedClerkEmail always normalizes its own failures to
    // OwnerAuthUnavailableError (clerkVerifiedEmail.test.js), so the only way an
    // "unexpected error" reaches a caller is from outside that call — a
    // getOrCreateUser failure (e.g. a DB outage) is a real bug/outage and
    // must propagate to the caller's own error handler
    // (api/owner/[action].js's top-level try/catch → reportIncident → 500),
    // not be swallowed into a 401/403.
    mockGetOrCreateUser.mockRejectedValue(new Error("db down"));
    const res = makeRes();
    await expect(requireOwner({}, res, OWNER_EMAILS)).rejects.toThrow("db down");
    expect(res.status).not.toHaveBeenCalled();
  });
});

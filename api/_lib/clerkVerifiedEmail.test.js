import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// ── api/_lib/clerkVerifiedEmail.js ───────────────────────────────────────────
// These cases moved here verbatim from ownerAuth.test.js when the primitive was
// extracted so auth.js could use it too (getOrCreateUser's re-link path) without
// closing an import cycle. The behaviour under test is unchanged: PRIMARY *and*
// verified only, memoized per warm instance, bounded cache, and a Clerk outage
// that throws rather than resolving a misleading null.

// withBreaker is mocked to just call fn() (and route thrown errors through
// opts.fallback exactly like the real implementation does on a `fn()` failure
// while the breaker is closed) — breaker state-machine behavior itself is
// covered by circuitBreaker.test.js.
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

const mockGetUser = vi.fn();
vi.mock("@clerk/backend", () => ({
  createClerkClient: () => ({ users: { getUser: (...a) => mockGetUser(...a) } }),
}));

// The module reads CLERK_SECRET_KEY at import time and memoizes the client, so
// every group re-imports after setting env — the convention auth.test.js uses.
async function load({ secretKey = "sk_test_fixture" } = {}) {
  vi.resetModules();
  if (secretKey === null) delete process.env.CLERK_SECRET_KEY;
  else process.env.CLERK_SECRET_KEY = secretKey;
  return await import("./clerkVerifiedEmail.js");
}

function verifiedUser(email = "owner@example.com") {
  return {
    primaryEmailAddressId: "e1",
    emailAddresses: [{ id: "e1", emailAddress: email, verification: { status: "verified" } }],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-07-13T00:00:00Z"));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("getVerifiedClerkEmail", () => {
  it("returns the verified primary email", async () => {
    const { getVerifiedClerkEmail } = await load();
    mockGetUser.mockResolvedValue(verifiedUser());
    await expect(getVerifiedClerkEmail("clerk-1")).resolves.toBe("owner@example.com");
  });

  it("returns null when the primary email is unverified", async () => {
    const { getVerifiedClerkEmail } = await load();
    mockGetUser.mockResolvedValue({
      primaryEmailAddressId: "e1",
      emailAddresses: [{ id: "e1", emailAddress: "owner@example.com", verification: { status: "unverified" } }],
    });
    await expect(getVerifiedClerkEmail("clerk-2")).resolves.toBeNull();
  });

  it("returns null when the verified address is not the PRIMARY one", async () => {
    // The exact shape fetchClerkUserProfile would happily return an email for.
    // Anyone can attach an address to their own Clerk profile, so a non-primary
    // match must never establish identity.
    const { getVerifiedClerkEmail } = await load();
    mockGetUser.mockResolvedValue({
      primaryEmailAddressId: "e1",
      emailAddresses: [
        { id: "e1", emailAddress: "mine@example.com", verification: { status: "unverified" } },
        { id: "e2", emailAddress: "victim@university.edu", verification: { status: "verified" } },
      ],
    });
    await expect(getVerifiedClerkEmail("clerk-2b")).resolves.toBeNull();
  });

  it("returns null when there is no primary email at all", async () => {
    const { getVerifiedClerkEmail } = await load();
    mockGetUser.mockResolvedValue({ primaryEmailAddressId: "missing", emailAddresses: [] });
    await expect(getVerifiedClerkEmail("clerk-3")).resolves.toBeNull();
  });

  it("returns null when Clerk is not configured", async () => {
    const { getVerifiedClerkEmail } = await load({ secretKey: null });
    await expect(getVerifiedClerkEmail("clerk-4")).resolves.toBeNull();
    expect(mockGetUser).not.toHaveBeenCalled();
  });

  it("throws OwnerAuthUnavailableError when the Clerk fetch fails", async () => {
    const { getVerifiedClerkEmail, OwnerAuthUnavailableError } = await load();
    mockGetUser.mockRejectedValue(new Error("clerk down"));
    await expect(getVerifiedClerkEmail("clerk-5")).rejects.toBeInstanceOf(OwnerAuthUnavailableError);
  });

  it("memoizes per clerkId within the TTL window (one Clerk call for repeated lookups)", async () => {
    const { getVerifiedClerkEmail } = await load();
    mockGetUser.mockResolvedValue(verifiedUser());
    await getVerifiedClerkEmail("clerk-6");
    await getVerifiedClerkEmail("clerk-6");
    await getVerifiedClerkEmail("clerk-6");
    expect(mockGetUser).toHaveBeenCalledTimes(1);
  });

  it("re-fetches once the TTL window has elapsed", async () => {
    const { getVerifiedClerkEmail } = await load();
    mockGetUser.mockResolvedValue(verifiedUser());
    await getVerifiedClerkEmail("clerk-7");
    vi.advanceTimersByTime(6 * 60_000);
    await getVerifiedClerkEmail("clerk-7");
    expect(mockGetUser).toHaveBeenCalledTimes(2);
  });

  it("fresh: true bypasses the per-instance cache (identity decisions read Clerk live)", async () => {
    const { getVerifiedClerkEmail } = await load();
    mockGetUser.mockResolvedValue(verifiedUser("old@example.com"));
    await getVerifiedClerkEmail("clerk-fresh");
    mockGetUser.mockResolvedValue(verifiedUser("new@example.com"));
    expect(await getVerifiedClerkEmail("clerk-fresh")).toBe("old@example.com"); // cached
    expect(await getVerifiedClerkEmail("clerk-fresh", { fresh: true })).toBe("new@example.com");
    expect(await getVerifiedClerkEmail("clerk-fresh", { fresh: true })).toBe("new@example.com");
    expect(mockGetUser).toHaveBeenCalledTimes(3);
  });

  it("evicts the oldest cache entry once the max key count is reached", async () => {
    const { getVerifiedClerkEmail } = await load();
    mockGetUser.mockResolvedValue(verifiedUser());
    // Fill the cache past its 1000-key bound with distinct clerkIds, then
    // confirm the very first one was evicted (re-fetches) while a recent one
    // is still memoized (no re-fetch).
    for (let i = 0; i < 1001; i++) {
      await getVerifiedClerkEmail(`evict-clerk-${i}`);
    }
    mockGetUser.mockClear();
    await getVerifiedClerkEmail("evict-clerk-0");
    expect(mockGetUser).toHaveBeenCalledTimes(1); // evicted — had to re-fetch
    mockGetUser.mockClear();
    await getVerifiedClerkEmail("evict-clerk-1000");
    expect(mockGetUser).not.toHaveBeenCalled(); // still cached
  });
});

describe("getVerifiedClerkEmails (every verified address, read live)", () => {
  it("returns every verified address, primary or not, and no unverified one", async () => {
    const { getVerifiedClerkEmails } = await load();
    mockGetUser.mockResolvedValue({
      primaryEmailAddressId: "e1",
      emailAddresses: [
        { id: "e1", emailAddress: "max.private@gmail.com", verification: { status: "verified" } },
        { id: "e2", emailAddress: "max@tum.de", verification: { status: "verified", strategy: "email_code" } },
        { id: "e3", emailAddress: "victim@tum.de", verification: { status: "unverified" } },
      ],
    });
    expect(await getVerifiedClerkEmails("clerk-all")).toEqual(["max.private@gmail.com", "max@tum.de"]);
    await getVerifiedClerkEmails("clerk-all");
    expect(mockGetUser).toHaveBeenCalledTimes(2); // never cached
  });

  it("a secondary address counts only if the user proved it by receiving mail — never an OAuth-derived one", async () => {
    const { getVerifiedClerkEmails } = await load();
    const v = (strategy) => ({ status: "verified", strategy });
    mockGetUser.mockResolvedValue({
      primaryEmailAddressId: "e1",
      emailAddresses: [
        { id: "e1", emailAddress: "max@gmail.com", verification: v("from_oauth_google") }, // primary: any strategy
        { id: "e2", emailAddress: "max@tum.de", verification: v("email_code") },
        { id: "e3", emailAddress: "m@tum.de", verification: v("email_link") },
        { id: "e4", emailAddress: "max@student.tum.de", verification: v("from_oauth_microsoft") },
        { id: "e5", emailAddress: "staff@tum.de", verification: v("admin") },
        { id: "e6", emailAddress: "x@tum.de", verification: v("enterprise_sso") },
        { id: "e7", emailAddress: "y@tum.de", verification: { status: "verified" } }, // no strategy
      ],
    });
    expect(await getVerifiedClerkEmails("clerk-strat")).toEqual([
      "max@gmail.com",
      "max@tum.de",
      "m@tum.de",
      "staff@tum.de",
    ]);
  });

  it("returns [] when Clerk is not configured, and throws OwnerAuthUnavailableError on an outage", async () => {
    let mod = await load({ secretKey: null });
    expect(await mod.getVerifiedClerkEmails("clerk-x")).toEqual([]);
    mod = await load();
    mockGetUser.mockRejectedValue(new Error("clerk down"));
    await expect(mod.getVerifiedClerkEmails("clerk-x")).rejects.toBeInstanceOf(mod.OwnerAuthUnavailableError);
  });
});

// Additional tests for coordinatorAuth.js — covers edge cases not in
// coordinatorAuth.test.js: hashToken's own output shape, malformed/legacy
// tenant rows (missing expiry alongside a set hash), and current-vs-previous
// token disambiguation when both are concurrently valid.
// Run with: npx vitest run api/_lib/coordinatorAuth.extra.test.js

import { describe, expect, it } from "vitest";
import { generateCoordinatorToken, hashToken, verifyCoordinatorToken } from "./coordinatorAuth.js";

function tenantWithToken(token, { expired = false, prevToken = null, prevExpired = false } = {}) {
  const future = new Date(Date.now() + 60 * 60 * 1000);
  const past = new Date(Date.now() - 60 * 60 * 1000);
  return {
    coordinatorTokenHash: hashToken(token),
    coordinatorTokenExpiresAt: expired ? past : future,
    coordinatorTokenPrevHash: prevToken ? hashToken(prevToken) : null,
    coordinatorTokenPrevExpiresAt: prevToken ? (prevExpired ? past : future) : null,
  };
}

describe("hashToken — output shape", () => {
  it("returns a 64-char lowercase hex sha256 digest", () => {
    const hash = hashToken("some-token-value");
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("is deterministic for the same input", () => {
    expect(hashToken("abc")).toBe(hashToken("abc"));
  });

  it("produces different hashes for different inputs", () => {
    expect(hashToken("abc")).not.toBe(hashToken("abd"));
  });
});

describe("verifyCoordinatorToken — malformed/legacy tenant rows", () => {
  it("rejects when coordinatorTokenHash is set but coordinatorTokenExpiresAt is null (pre-rotation/migration default)", () => {
    const token = generateCoordinatorToken();
    const tenant = {
      coordinatorTokenHash: hashToken(token),
      coordinatorTokenExpiresAt: null,
      coordinatorTokenPrevHash: null,
      coordinatorTokenPrevExpiresAt: null,
    };
    expect(verifyCoordinatorToken(tenant, token)).toBe(false);
  });

  it("does not throw and returns false when stored hash has an unexpected length (corrupted row)", () => {
    const token = generateCoordinatorToken();
    const tenant = {
      coordinatorTokenHash: "not-a-real-sha256-hash",
      coordinatorTokenExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
      coordinatorTokenPrevHash: null,
      coordinatorTokenPrevExpiresAt: null,
    };
    expect(() => verifyCoordinatorToken(tenant, token)).not.toThrow();
    expect(verifyCoordinatorToken(tenant, token)).toBe(false);
  });

  it("does not throw when stored hash has the correct length but invalid hex characters (corrupted write)", () => {
    const token = generateCoordinatorToken();
    const tenant = {
      coordinatorTokenHash: "z".repeat(64), // 64 chars, but not valid hex
      coordinatorTokenExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
      coordinatorTokenPrevHash: null,
      coordinatorTokenPrevExpiresAt: null,
    };
    expect(() => verifyCoordinatorToken(tenant, token)).not.toThrow();
    expect(verifyCoordinatorToken(tenant, token)).toBe(false);
  });
});

describe("verifyCoordinatorToken — current vs. previous disambiguation", () => {
  it("accepts the current token even while a still-valid previous token also exists", () => {
    const currentToken = generateCoordinatorToken();
    const prevToken = generateCoordinatorToken();
    const tenant = tenantWithToken(currentToken, { prevToken });
    expect(verifyCoordinatorToken(tenant, currentToken)).toBe(true);
  });

  it("rejects a token that matches neither current nor previous hash, even with both present and valid", () => {
    const currentToken = generateCoordinatorToken();
    const prevToken = generateCoordinatorToken();
    const tenant = tenantWithToken(currentToken, { prevToken });
    expect(verifyCoordinatorToken(tenant, generateCoordinatorToken())).toBe(false);
  });
});

// Tests for coordinatorAuth.js — coordinator dashboard token verification.
// Run with: npx vitest run api/_lib/coordinatorAuth.test.js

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

describe("generateCoordinatorToken", () => {
  it("returns a non-empty url-safe string", () => {
    const token = generateCoordinatorToken();
    expect(typeof token).toBe("string");
    expect(token.length).toBeGreaterThan(20);
    expect(token).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it("returns a different token on each call", () => {
    expect(generateCoordinatorToken()).not.toBe(generateCoordinatorToken());
  });
});

describe("verifyCoordinatorToken — valid cases", () => {
  it("accepts the current token", () => {
    const token = generateCoordinatorToken();
    expect(verifyCoordinatorToken(tenantWithToken(token), token)).toBe(true);
  });

  it("accepts the previous token within its grace window", () => {
    const prevToken = generateCoordinatorToken();
    const currentToken = generateCoordinatorToken();
    const tenant = tenantWithToken(currentToken, { prevToken });
    expect(verifyCoordinatorToken(tenant, prevToken)).toBe(true);
  });
});

describe("verifyCoordinatorToken — invalid cases", () => {
  it("rejects a wrong token", () => {
    const token = generateCoordinatorToken();
    expect(verifyCoordinatorToken(tenantWithToken(token), generateCoordinatorToken())).toBe(false);
  });

  it("rejects the current token once expired", () => {
    const token = generateCoordinatorToken();
    expect(verifyCoordinatorToken(tenantWithToken(token, { expired: true }), token)).toBe(false);
  });

  it("rejects the previous token once its grace window has expired", () => {
    const prevToken = generateCoordinatorToken();
    const currentToken = generateCoordinatorToken();
    const tenant = tenantWithToken(currentToken, { prevToken, prevExpired: true });
    expect(verifyCoordinatorToken(tenant, prevToken)).toBe(false);
  });

  it("rejects when tenant has no token configured", () => {
    expect(
      verifyCoordinatorToken(
        { coordinatorTokenHash: null, coordinatorTokenExpiresAt: null, coordinatorTokenPrevHash: null },
        generateCoordinatorToken()
      )
    ).toBe(false);
  });

  it("rejects empty/missing token input", () => {
    const tenant = tenantWithToken(generateCoordinatorToken());
    expect(verifyCoordinatorToken(tenant, "")).toBe(false);
    expect(verifyCoordinatorToken(tenant, null)).toBe(false);
    expect(verifyCoordinatorToken(tenant, undefined)).toBe(false);
  });

  it("rejects a null tenant", () => {
    expect(verifyCoordinatorToken(null, generateCoordinatorToken())).toBe(false);
  });
});

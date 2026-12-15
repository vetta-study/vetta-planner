// Regression tests for rateLimit.js pure exports.
// Covers three gaps from TODOS.md:
//   - isValidTenantSlug: ENG-003 slug guard before DB lookup
//   - aiRemaining: _aiRemaining counter returned in /api/chat response
//   - isMonthlyLimited: 10th call blocks, 9th does not
//
// Run with: npx vitest run api/_lib/rateLimit.test.js

import { describe, expect, it } from "vitest";
import { aiRemaining, isMonthlyLimited, isValidTenantSlug } from "./rateLimit.js";

// ── isValidTenantSlug (ENG-003 regression) ───────────────────────────────────

describe("isValidTenantSlug — ENG-003: tenant slug must be safe before DB lookup", () => {
  it("accepts a valid lowercase slug", () => {
    expect(isValidTenantSlug("tu-delft")).toBe(true);
  });

  it("accepts a slug with digits", () => {
    expect(isValidTenantSlug("uni-2024")).toBe(true);
  });

  it("accepts a single character slug", () => {
    expect(isValidTenantSlug("a")).toBe(true);
  });

  it("accepts a 64-character slug (max length)", () => {
    const slug = "a".repeat(64);
    expect(isValidTenantSlug(slug)).toBe(true);
  });

  it("rejects a 65-character slug (over max length)", () => {
    const slug = "a".repeat(65);
    expect(isValidTenantSlug(slug)).toBe(false);
  });

  it("rejects uppercase letters", () => {
    expect(isValidTenantSlug("TU-Delft")).toBe(false);
    expect(isValidTenantSlug("UPPER")).toBe(false);
  });

  it("rejects slugs with spaces", () => {
    expect(isValidTenantSlug("tu delft")).toBe(false);
  });

  it("rejects SQL injection attempt", () => {
    expect(isValidTenantSlug(";DROP TABLE tenants;--")).toBe(false);
  });

  it("rejects slugs with underscores", () => {
    expect(isValidTenantSlug("tu_delft")).toBe(false);
  });

  it("rejects an empty string", () => {
    expect(isValidTenantSlug("")).toBe(false);
  });

  it("rejects null", () => {
    expect(isValidTenantSlug(null)).toBe(false);
  });

  it("rejects undefined", () => {
    expect(isValidTenantSlug(undefined)).toBe(false);
  });
});

// ── aiRemaining ───────────────────────────────────────────────────────────────

describe("aiRemaining — _aiRemaining counter in /api/chat response", () => {
  const LIMIT = 10;

  it("returns LIMIT-1 when monthCount is 0 (first call)", () => {
    expect(aiRemaining(0, LIMIT)).toBe(9);
  });

  it("returns 0 when monthCount is 9 (last allowed call)", () => {
    // The 10th call (-1 for in-flight) = 10-9-1 = 0
    expect(aiRemaining(9, LIMIT)).toBe(0);
  });

  it("returns 0 (clamped) when monthCount is 10 (already at cap)", () => {
    // This call is blocked by isMonthlyLimited, but if it somehow reached here:
    expect(aiRemaining(10, LIMIT)).toBe(0);
  });

  it("never returns a negative value even when monthCount exceeds LIMIT", () => {
    expect(aiRemaining(15, LIMIT)).toBe(0);
    expect(aiRemaining(100, LIMIT)).toBe(0);
  });

  it("treats null monthCount as 0 (first call, DB not yet populated)", () => {
    expect(aiRemaining(null, LIMIT)).toBe(9);
  });

  it("treats undefined monthCount as 0", () => {
    expect(aiRemaining(undefined, LIMIT)).toBe(9);
  });

  it("works correctly for a different LIMIT value", () => {
    expect(aiRemaining(0, 50)).toBe(49);
    expect(aiRemaining(49, 50)).toBe(0);
  });
});

// ── isMonthlyLimited ──────────────────────────────────────────────────────────

describe("isMonthlyLimited — monthly 429 boundary (RATE_LIMIT_PER_MONTH = 10)", () => {
  const LIMIT = 10;

  it("allows the 1st call (monthCount = 0)", () => {
    expect(isMonthlyLimited(0, LIMIT)).toBe(false);
  });

  it("allows the 9th call (monthCount = 8)", () => {
    expect(isMonthlyLimited(8, LIMIT)).toBe(false);
  });

  it("allows the 10th call — monthCount 9 (the last permitted call)", () => {
    // monthCount is the count of calls ALREADY logged. 9 logged → 10th call is allowed.
    expect(isMonthlyLimited(9, LIMIT)).toBe(false);
  });

  it("blocks the 11th call — monthCount 10 (limit reached)", () => {
    expect(isMonthlyLimited(10, LIMIT)).toBe(true);
  });

  it("blocks when monthCount exceeds LIMIT", () => {
    expect(isMonthlyLimited(11, LIMIT)).toBe(true);
    expect(isMonthlyLimited(100, LIMIT)).toBe(true);
  });
});

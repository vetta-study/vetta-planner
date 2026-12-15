// Unit tests for the `since` date-filter logic added to handleActivity.
// The handler is not exported, so we test the exact same pure logic
// (sinceParam → sinceDate → NaN guard) in isolation.
//
// Covers three new branches from the diff:
//   1. sinceParam absent            → sinceDate is null    → gte NOT added
//   2. sinceParam is a valid date   → sinceDate is valid   → gte IS added
//   3. sinceParam is an invalid str → sinceDate.getTime() is NaN → gte NOT added
//
// Run with: npx vitest run api/admin/activity-since.test.js

import { describe, expect, it } from "vitest";

// Mirror the exact handler logic under test
function parseSinceDate(sinceParam) {
  return sinceParam ? new Date(sinceParam) : null;
}

function shouldAddGte(sinceDate) {
  return sinceDate !== null && !Number.isNaN(sinceDate.getTime());
}

// URL builder logic from AdminActivity.jsx fetchActivity
function buildActivityUrl(slug, type, lim, sinceDate) {
  let url = `/api/admin/activity?tenant=${slug}&type=${type}&limit=${lim}`;
  if (sinceDate) url += `&since=${encodeURIComponent(sinceDate)}`;
  return url;
}

// ── parseSinceDate ─────────────────────────────────────────────────────────────

describe("parseSinceDate — sinceParam → sinceDate", () => {
  it("returns null when sinceParam is undefined (no filter)", () => {
    expect(parseSinceDate(undefined)).toBeNull();
  });

  it("returns null when sinceParam is empty string", () => {
    expect(parseSinceDate("")).toBeNull();
  });

  it("returns a valid Date for a well-formed ISO date string", () => {
    const d = parseSinceDate("2025-01-15");
    expect(d).not.toBeNull();
    expect(d instanceof Date).toBe(true);
    expect(Number.isNaN(d.getTime())).toBe(false);
    expect(d.getFullYear()).toBe(2025);
    expect(d.getMonth()).toBe(0); // January
    expect(d.getDate()).toBe(15);
  });

  it("returns a Date for a full ISO-8601 datetime string", () => {
    const d = parseSinceDate("2025-06-01T00:00:00Z");
    expect(d instanceof Date).toBe(true);
    expect(Number.isNaN(d.getTime())).toBe(false);
  });

  it("returns an invalid (NaN) Date for a garbage string", () => {
    const d = parseSinceDate("not-a-date");
    expect(d instanceof Date).toBe(true);
    expect(Number.isNaN(d.getTime())).toBe(true);
  });
});

// ── shouldAddGte — NaN guard ──────────────────────────────────────────────────

describe("shouldAddGte — NaN guard controls whether gte condition is appended", () => {
  it("returns false for null (sinceParam absent)", () => {
    expect(shouldAddGte(null)).toBe(false);
  });

  it("returns false for an invalid Date (NaN guard fires)", () => {
    expect(shouldAddGte(new Date("not-a-date"))).toBe(false);
  });

  it("returns true for a valid Date", () => {
    expect(shouldAddGte(new Date("2025-01-01"))).toBe(true);
  });
});

// ── buildActivityUrl — AdminActivity.jsx URL builder ─────────────────────────

describe("buildActivityUrl — since param is appended only when sinceDate is truthy", () => {
  it("omits &since when sinceDate is empty string (default state)", () => {
    const url = buildActivityUrl("tu-delft", "all", 100, "");
    expect(url).toBe("/api/admin/activity?tenant=tu-delft&type=all&limit=100");
    expect(url).not.toContain("since");
  });

  it("appends encoded &since when sinceDate is a non-empty string", () => {
    const url = buildActivityUrl("tu-delft", "all", 100, "2025-03-01");
    expect(url).toContain("since=2025-03-01");
  });

  it("URL-encodes sinceDate with special characters (e.g. spaces/colons)", () => {
    const url = buildActivityUrl("tu-delft", "all", 100, "2025-03-01T12:00:00");
    expect(url).toContain("since=");
    // colons must be encoded
    expect(url).not.toContain("since=2025-03-01T12:00:00");
    expect(decodeURIComponent(url.split("since=")[1])).toBe("2025-03-01T12:00:00");
  });

  it("includes type and limit alongside since", () => {
    const url = buildActivityUrl("tu-delft", "ai_call", 500, "2025-06-01");
    expect(url).toContain("type=ai_call");
    expect(url).toContain("limit=500");
    expect(url).toContain("since=2025-06-01");
  });
});

import { describe, expect, it, vi } from "vitest";
import { ecOutOfRange, getRulesForTenant, noProfileCourseFlag, noSubmissionFlag } from "./atRiskFlags.js";

// ── getRulesForTenant ────────────────────────────────────────────────────────
// docs/archive/multitenant-plan.md Phase 2: takes the already-resolved tenant row
// (rules_config jsonb) instead of a hardcoded per-slug table.
describe("getRulesForTenant", () => {
  it("prefers maxTotalECHard over maxTotalEC for TUM (fixes the 124-vs-120 divergence)", () => {
    const tenant = { slug: "tum", rulesConfig: { minTotalEC: 120, maxTotalEC: 120, maxTotalECHard: 124 } };
    const r = getRulesForTenant(tenant);
    expect(r).toEqual({ minTotalEC: 120, maxTotalEC: 124 });
  });

  it("falls back to maxTotalEC when maxTotalECHard is non-finite (hardMaxOf's Number.isFinite guard)", () => {
    const tenant = { slug: "tum", rulesConfig: { minTotalEC: 120, maxTotalEC: 120, maxTotalECHard: NaN } };
    expect(getRulesForTenant(tenant)).toEqual({ minTotalEC: 120, maxTotalEC: 120 });
  });

  it("returns tudelft rules from rules_config (no maxTotalECHard override)", () => {
    const tenant = { slug: "tudelft", rulesConfig: { minTotalEC: 60, maxTotalEC: 65 } };
    const r = getRulesForTenant(tenant);
    expect(r).toEqual({ minTotalEC: 60, maxTotalEC: 65 });
  });

  it("falls back to default (60-65) for a tenant with empty rules_config", () => {
    const r = getRulesForTenant({ slug: "unknown-uni", rulesConfig: {} });
    expect(r).toEqual({ minTotalEC: 60, maxTotalEC: 65 });
  });

  it("falls back to default (60-65) for a null tenant", () => {
    expect(getRulesForTenant(null)).toEqual({ minTotalEC: 60, maxTotalEC: 65 });
  });

  it("falls back to default and warns when rules_config fails validation", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const r = getRulesForTenant({ slug: "broken-uni", rulesConfig: { minTotalEC: "sixty" } });
    expect(r).toEqual({ minTotalEC: 60, maxTotalEC: 65 });
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
  });
});

// ── ecOutOfRange ─────────────────────────────────────────────────────────────
describe("ecOutOfRange", () => {
  const tudelft = { minTotalEC: 60, maxTotalEC: 65 };
  const tum = { minTotalEC: 120, maxTotalEC: 124 };

  it("returns null when EC is null", () => {
    expect(ecOutOfRange(null, tudelft)).toBeNull();
  });

  it("returns null when EC is undefined", () => {
    expect(ecOutOfRange(undefined, tudelft)).toBeNull();
  });

  it("returns false when EC is exactly at minimum boundary", () => {
    expect(ecOutOfRange(60, tudelft)).toBe(false);
  });

  it("returns false when EC is exactly at maximum boundary", () => {
    expect(ecOutOfRange(65, tudelft)).toBe(false);
  });

  it("returns false when EC is within range", () => {
    expect(ecOutOfRange(62, tudelft)).toBe(false);
  });

  it("returns true when EC is below minimum", () => {
    expect(ecOutOfRange(59, tudelft)).toBe(true);
  });

  it("returns true when EC is above maximum", () => {
    expect(ecOutOfRange(66, tudelft)).toBe(true);
  });

  it("returns false when EC exactly matches TUM fixed target (120)", () => {
    expect(ecOutOfRange(120, tum)).toBe(false);
  });

  it("returns true for TUM when EC is 119", () => {
    expect(ecOutOfRange(119, tum)).toBe(true);
  });

  it("returns false for TUM when EC is 121 (within soft overage band)", () => {
    expect(ecOutOfRange(121, tum)).toBe(false);
  });

  it("returns true for TUM when EC is 125 (above hard ceiling)", () => {
    expect(ecOutOfRange(125, tum)).toBe(true);
  });

  it("returns true when EC is 0", () => {
    expect(ecOutOfRange(0, tudelft)).toBe(true);
  });
});

// ── noSubmissionFlag ─────────────────────────────────────────────────────────
describe("noSubmissionFlag", () => {
  const farPast = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000).toISOString(); // 40 days ago
  const recentStart = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString(); // 10 days ago

  it("returns null when semesterStartAt is null", () => {
    expect(noSubmissionFlag(null, null)).toBeNull();
  });

  it("returns null when semesterStartAt is undefined", () => {
    expect(noSubmissionFlag(undefined, null)).toBeNull();
  });

  it("returns false when student has submitted (regardless of timing)", () => {
    expect(noSubmissionFlag(farPast, new Date().toISOString())).toBe(false);
  });

  it("returns true when no submission and semester started >28 days ago", () => {
    expect(noSubmissionFlag(farPast, null)).toBe(true);
  });

  it("returns false when no submission but semester started <28 days ago", () => {
    expect(noSubmissionFlag(recentStart, null)).toBe(false);
  });

  it("returns false when submitted even if semester is old", () => {
    const oldStart = new Date(Date.now() - 100 * 24 * 60 * 60 * 1000).toISOString();
    const recentSubmit = new Date().toISOString();
    expect(noSubmissionFlag(oldStart, recentSubmit)).toBe(false);
  });
});

// ── noProfileCourseFlag ──────────────────────────────────────────────────────
describe("noProfileCourseFlag", () => {
  it("returns null when profileCode is null", () => {
    expect(noProfileCourseFlag(null, 0)).toBeNull();
  });

  it("returns null when profileCode is undefined", () => {
    expect(noProfileCourseFlag(undefined, 0)).toBeNull();
  });

  it("returns null when profileCode is empty string", () => {
    expect(noProfileCourseFlag("", 0)).toBeNull();
  });

  it("returns true when profileCode is set and profileCount is 0", () => {
    expect(noProfileCourseFlag("SAE", 0)).toBe(true);
  });

  it("returns false when profileCode is set and profileCount > 0", () => {
    expect(noProfileCourseFlag("SAE", 1)).toBe(false);
  });

  it("returns false when profileCount is 3", () => {
    expect(noProfileCourseFlag("FPP", 3)).toBe(false);
  });
});

import fs from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

// getServerRulesConfig now resolves the tenant row (rules_config jsonb) via
// the cached getTenant instead of branching on tenantSlug === "tum"/"tudelft"
// (docs/archive/multitenant-plan.md Phase 2) — mock getTenant to return the same
// shapes the real DB rows carry post-backfill.
const mockGetTenant = vi.fn();
vi.mock("./tenant.js", () => ({
  getTenant: (...a) => mockGetTenant(...a),
}));

const { getServerRulesConfig } = await import("./rulesConfig.js");

const compulsoryCore = { code: "AE1", type: "core", tracks: ["ASM"] };
const compulsoryProfile = { code: "AE2", type: "profile", tracks: ["ASM"], profiles: ["MM"] };
const elective = { code: "AE3", type: "elective", tracks: ["ASM"], profiles: ["MM"] };
const otherTrackCore = { code: "AE4", type: "core", tracks: ["CSE"] };
const allCourses = [compulsoryCore, compulsoryProfile, elective, otherTrackCore];

const TUM_RULES_CONFIG_ROW = {
  slug: "tum",
  rulesConfig: {
    configVersion: 1,
    minTotalEC: 120,
    maxTotalEC: 120,
    maxTotalECHard: 124,
    quarterLabel: "Sem",
    categoryMinimums: [{ category: "mastermodule", label: "Master's modules", min: 60 }],
  },
};

const TUDELFT_RULES_CONFIG_ROW = {
  slug: "tudelft",
  rulesConfig: {
    configVersion: 1,
    minTotalEC: 60,
    maxTotalEC: 65,
    ppdMin: 4,
    ppdMax: 12,
    quarterLabel: "Q",
  },
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("getServerRulesConfig", () => {
  it("returns the full TUM rulesConfig (with categoryMinimums) for tenantSlug 'tum'", async () => {
    mockGetTenant.mockResolvedValue(TUM_RULES_CONFIG_ROW);
    const cfg = await getServerRulesConfig({ tenantSlug: "tum" });
    expect(cfg.minTotalEC).toBe(120);
    expect(cfg.maxTotalEC).toBe(120);
    expect(cfg.quarterLabel).toBe("Sem");
    expect(Array.isArray(cfg.categoryMinimums)).toBe(true);
    expect(cfg.categoryMinimums.length).toBeGreaterThan(0);
    // configVersion is an internal bookkeeping field, not part of the shape
    // consumers (src/lib/validation.js) expect.
    expect(cfg.configVersion).toBeUndefined();
  });

  it("derives expectedCompulsoryCodes from allCourses for tenantSlug 'tudelft'", async () => {
    mockGetTenant.mockResolvedValue(TUDELFT_RULES_CONFIG_ROW);
    const cfg = await getServerRulesConfig({ tenantSlug: "tudelft", trackCode: "ASM", profileCode: "MM", allCourses });
    expect(cfg.minTotalEC).toBe(60);
    expect(cfg.maxTotalEC).toBe(65);
    expect(cfg.quarterLabel).toBe("Q");
    // core (matching track) + profile (matching track+profile) — not the elective, not the other track's core.
    expect(cfg.expectedCompulsoryCodes.sort()).toEqual(["AE1", "AE2"]);
  });

  it("excludes a profile-type course when the profileCode doesn't match", async () => {
    mockGetTenant.mockResolvedValue(TUDELFT_RULES_CONFIG_ROW);
    const cfg = await getServerRulesConfig({
      tenantSlug: "tudelft",
      trackCode: "ASM",
      profileCode: "OTHER",
      allCourses,
    });
    expect(cfg.expectedCompulsoryCodes).toEqual(["AE1"]);
  });

  it("falls back to a bare 60/65 EC default for an unknown tenant slug", async () => {
    mockGetTenant.mockResolvedValue(null);
    const cfg = await getServerRulesConfig({ tenantSlug: "some-other-tenant" });
    expect(cfg).toEqual({
      minTotalEC: 60,
      maxTotalEC: 65,
      quarterLabel: "Q",
      aiHeuristics: { targetPeriod: null, targetPeriodFloorEc: null, defaultPeriodEc: 12, ecBandBufferEc: 8 },
    });
  });

  it("falls back to the bare default when tenantSlug is null", async () => {
    const cfg = await getServerRulesConfig({});
    expect(cfg).toEqual({
      minTotalEC: 60,
      maxTotalEC: 65,
      quarterLabel: "Q",
      aiHeuristics: { targetPeriod: null, targetPeriodFloorEc: null, defaultPeriodEc: 12, ecBandBufferEc: 8 },
    });
    expect(mockGetTenant).not.toHaveBeenCalled();
  });

  it("falls back to generic defaults when rules_config is an empty object (unconfigured tenant)", async () => {
    mockGetTenant.mockResolvedValue({ slug: "new-uni", rulesConfig: {} });
    const cfg = await getServerRulesConfig({ tenantSlug: "new-uni" });
    expect(cfg).toEqual({
      minTotalEC: 60,
      maxTotalEC: 65,
      quarterLabel: "Q",
      aiHeuristics: { targetPeriod: null, targetPeriodFloorEc: null, defaultPeriodEc: 12, ecBandBufferEc: 8 },
    });
  });

  it("falls back to generic defaults and warns when rules_config fails validation", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockGetTenant.mockResolvedValue({ slug: "broken-uni", rulesConfig: { minTotalEC: "sixty" } });
    const cfg = await getServerRulesConfig({ tenantSlug: "broken-uni" });
    expect(cfg).toEqual({
      minTotalEC: 60,
      maxTotalEC: 65,
      quarterLabel: "Q",
      aiHeuristics: { targetPeriod: null, targetPeriodFloorEc: null, defaultPeriodEc: 12, ecBandBufferEc: 8 },
    });
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it("backfills a default aiHeuristics block for a tenant config that predates it", async () => {
    mockGetTenant.mockResolvedValue(TUDELFT_RULES_CONFIG_ROW);
    const cfg = await getServerRulesConfig({ tenantSlug: "tudelft", trackCode: "ASM", profileCode: "MM", allCourses });
    expect(cfg.aiHeuristics).toEqual({
      targetPeriod: null,
      targetPeriodFloorEc: null,
      defaultPeriodEc: 12,
      ecBandBufferEc: 8,
    });
  });

  it("preserves a tenant-configured aiHeuristics block (TUM shape)", async () => {
    mockGetTenant.mockResolvedValue({
      slug: "tum",
      rulesConfig: {
        ...TUM_RULES_CONFIG_ROW.rulesConfig,
        aiHeuristics: { targetPeriod: 3, targetPeriodFloorEc: 30, defaultPeriodEc: 12, ecBandBufferEc: 8 },
      },
    });
    const cfg = await getServerRulesConfig({ tenantSlug: "tum" });
    expect(cfg.aiHeuristics).toEqual({
      targetPeriod: 3,
      targetPeriodFloorEc: 30,
      defaultPeriodEc: 12,
      ecBandBufferEc: 8,
    });
  });
});

// IDE pilot spec S4 (docs/plans/2026-09-23-ide-tenant.md): track-scoped
// categoryMinimums and checkCompulsoryCodes, read from the committed configs.
describe("getServerRulesConfig — IDE track scoping and checkCompulsoryCodes (S4)", () => {
  const readCfg = (slug) => JSON.parse(fs.readFileSync(`scripts/catalogues/${slug}.config.json`, "utf8"));
  const ideCourses = [
    { code: "IDEM4101", type: "core", tracks: ["IPD", "DFI", "SPD", "SPD24"] },
    { code: "IDEM2101", type: "core", tracks: ["IPD"] },
    { code: "IDEM1101", type: "core", tracks: ["DFI"] },
    { code: "IDEM2001", type: "core", tracks: ["IPD"], category: "thesis" },
    { code: "IDEM2211", type: "elective", tracks: [], category: "theme_ipd" },
  ];

  it("keeps only the DfI minimums, stamps trackCode, and computes the compulsory codes", async () => {
    mockGetTenant.mockResolvedValue({ slug: "tudelft-ide", ...readCfg("tudelft-ide") });
    const rc = await getServerRulesConfig({ tenantSlug: "tudelft-ide", trackCode: "DFI", allCourses: ideCourses });
    expect(rc.trackCode).toBe("DFI");
    expect(rc.categoryMinimums.map((r) => r.category)).toEqual(["theme_dfi", "elective_studio", "thesis"]);
    expect(rc.expectedCompulsoryCodes).toEqual(["IDEM4101", "IDEM1101"]);
    expect(rc.aiHeuristics.codePrefix).toBe("IDEM");
    expect(rc.borrowedElectives).toBe(false);
  });

  it("gives SPD and SPD24 their own theme minimum", async () => {
    mockGetTenant.mockResolvedValue({ slug: "tudelft-ide", ...readCfg("tudelft-ide") });
    const spd = await getServerRulesConfig({ tenantSlug: "tudelft-ide", trackCode: "SPD", allCourses: [] });
    const spd24 = await getServerRulesConfig({ tenantSlug: "tudelft-ide", trackCode: "SPD24", allCourses: [] });
    expect(spd.categoryMinimums.find((r) => r.category === "theme_spd").min).toBe(10);
    expect(spd24.categoryMinimums.find((r) => r.category === "theme_spd").min).toBe(15);
  });

  it.each([
    "tum",
    "tum-sandbox",
    "tudelft",
  ])("zero change: %s gets its committed categoryMinimums, no trackCode, and today's compulsory-code decision", async (slug) => {
    const cfg = readCfg(slug);
    mockGetTenant.mockResolvedValue({ slug, ...cfg });
    const rc = await getServerRulesConfig({ tenantSlug: slug, trackCode: "ASM", allCourses });
    expect(rc).not.toHaveProperty("trackCode");
    expect(rc.categoryMinimums).toEqual(cfg.rulesConfig.categoryMinimums);
    const hasMinimums = (cfg.rulesConfig.categoryMinimums || []).length > 0;
    expect("expectedCompulsoryCodes" in rc).toBe(!hasMinimums);
  });
});

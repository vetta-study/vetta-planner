// TU Delft smoothing flags (docs/plans/2026-09-18-tudelft-smoothing.md, A1)
// and the pinned-EC argument to bandFor (A4).
//
// The first block pins the contract that made the rollout safe: every new key
// hydrates from feature_flags, and an ABSENT key reproduces the behaviour the
// tenant had before the key existed — so the flags could go live in prod
// before this code shipped without changing anything.
import { beforeEach, describe, expect, it } from "vitest";
import * as tenantFlags from "./tenantFlags.js";
import { bandFor, hydrateTenantConfig } from "./tenantFlags.js";

const BASE = { slug: "some-other-tenant", rulesConfig: {}, displayConfig: {} };

describe("hydrateTenantConfig — TU Delft smoothing flags", () => {
  it("reads all six new booleans from feature_flags", () => {
    hydrateTenantConfig({
      ...BASE,
      featureFlags: {
        exportAdvisoryOnly: true,
        hidePlanB: true,
        hidePrereqStrip: true,
        guideAutoOpen: false,
        hideProfileFilter: true,
        browseDefaultOpen: true,
      },
    });
    expect(tenantFlags._exportAdvisoryOnly).toBe(true);
    expect(tenantFlags._hidePlanB).toBe(true);
    expect(tenantFlags._hidePrereqStrip).toBe(true);
    expect(tenantFlags._guideAutoOpen).toBe(false);
    expect(tenantFlags._hideProfileFilter).toBe(true);
    expect(tenantFlags._browseDefaultOpen).toBe(true);
  });

  it("reads aiInBrowse from feature_flags", () => {
    hydrateTenantConfig({ ...BASE, featureFlags: { aiInBrowse: true } });
    expect(tenantFlags._aiInBrowse).toBe(true);
  });

  it("reads browseAlwaysOpen from feature_flags", () => {
    hydrateTenantConfig({ ...BASE, featureFlags: { browseAlwaysOpen: true } });
    expect(tenantFlags._browseAlwaysOpen).toBe(true);
  });

  it("reads resumeAtPlanner from feature_flags", () => {
    hydrateTenantConfig({ ...BASE, featureFlags: { resumeAtPlanner: true } });
    expect(tenantFlags._resumeAtPlanner).toBe(true);
  });

  it("absent keys mean today's behaviour: nothing hidden, guide auto-opens, export gated", () => {
    hydrateTenantConfig({ ...BASE, featureFlags: {} });
    expect(tenantFlags._exportAdvisoryOnly).toBe(false);
    expect(tenantFlags._hidePlanB).toBe(false);
    expect(tenantFlags._hidePrereqStrip).toBe(false);
    expect(tenantFlags._guideAutoOpen).toBe(true);
    expect(tenantFlags._hideProfileFilter).toBe(false);
    expect(tenantFlags._browseDefaultOpen).toBe(false);
    expect(tenantFlags._resumeAtPlanner).toBe(false);
    expect(tenantFlags._browseAlwaysOpen).toBe(false);
  });

  it("treats non-boolean truthy junk as off for the hide/advisory flags (booleans only)", () => {
    hydrateTenantConfig({
      ...BASE,
      featureFlags: {
        hidePlanB: "yes",
        exportAdvisoryOnly: 1,
        resumeAtPlanner: 1,
        browseAlwaysOpen: "yes",
      },
    });
    expect(tenantFlags._hidePlanB).toBe(false);
    expect(tenantFlags._exportAdvisoryOnly).toBe(false);
    expect(tenantFlags._resumeAtPlanner).toBe(false);
    expect(tenantFlags._browseAlwaysOpen).toBe(false);
  });
});

// aiInBrowse is the one flag in this file whose default is ON, and it is
// deliberately inverted from every other flag here. Before 2026-09-22, off fell
// back to the "AI Recommendations" accordion; that component is deleted, so off
// now means a tenant has NO AI surface at all. A tenant row that never mentions
// the key — the next university we add — must not land there silently, so only
// an explicit boolean `false` turns it off.
describe("hydrateTenantConfig — aiInBrowse fails safe (absence means ON)", () => {
  it("is on when the key is absent entirely", () => {
    hydrateTenantConfig({ ...BASE, featureFlags: {} });
    expect(tenantFlags._aiInBrowse).toBe(true);
  });

  it("is on for junk values, rather than dropping the tenant's only AI surface", () => {
    hydrateTenantConfig({ ...BASE, featureFlags: { aiInBrowse: "false" } });
    expect(tenantFlags._aiInBrowse).toBe(true);
    hydrateTenantConfig({ ...BASE, featureFlags: { aiInBrowse: 0 } });
    expect(tenantFlags._aiInBrowse).toBe(true);
    hydrateTenantConfig({ ...BASE, featureFlags: { aiInBrowse: null } });
    expect(tenantFlags._aiInBrowse).toBe(true);
  });

  it("is off only for a literal boolean false", () => {
    hydrateTenantConfig({ ...BASE, featureFlags: { aiInBrowse: false } });
    expect(tenantFlags._aiInBrowse).toBe(false);
  });
});

describe("hydrateTenantConfig — hideFeedback flag", () => {
  it("reads hideFeedback:true from feature_flags", () => {
    hydrateTenantConfig({ ...BASE, featureFlags: { hideFeedback: true } });
    expect(tenantFlags._hideFeedback).toBe(true);
  });

  it("absent key means today's behaviour: feedback link stays visible", () => {
    hydrateTenantConfig({ ...BASE, featureFlags: {} });
    expect(tenantFlags._hideFeedback).toBe(false);
  });

  it("treats non-boolean truthy junk as off (booleans only)", () => {
    hydrateTenantConfig({ ...BASE, featureFlags: { hideFeedback: "yes" } });
    expect(tenantFlags._hideFeedback).toBe(false);
    hydrateTenantConfig({ ...BASE, featureFlags: { hideFeedback: 1 } });
    expect(tenantFlags._hideFeedback).toBe(false);
  });
});

describe("bandFor — pinnedEc withholds red and amber the student cannot act on", () => {
  beforeEach(() => {
    // Non-TUM: 12–19 OK band, heavy from 17, cap at 19. The numbers below only
    // hold because the default slug is not TUM — assert it rather than rely on
    // src/lib/tenant.js's ambient default.
    hydrateTenantConfig({ ...BASE, featureFlags: {} });
    expect(tenantFlags._isTUM).toBe(false);
  });

  it("is byte-identical when pinnedEc is omitted", () => {
    expect(bandFor(21, {}, 4)).toMatchObject({ overCap: true, heavy: true });
    expect(bandFor(18, {}, 4)).toMatchObject({ overCap: false, heavy: true, ok: true });
    expect(bandFor(15, {}, 4)).toMatchObject({ overCap: false, heavy: false, ok: true });
  });

  it("drops the red cap flag when compulsory courses alone exceed the cap", () => {
    const b = bandFor(21, {}, 4, 21);
    expect(b.overCap).toBe(false);
    expect(b.heavy).toBe(false);
    // The EC figure itself still reads as over the band — the number is true,
    // only the alarm is withheld.
    expect(b.ok).toBe(false);
    expect(b.okHi).toBe(19);
  });

  it("keeps the red flag when the pinned load is under the cap (the electives caused it)", () => {
    expect(bandFor(21, {}, 4, 12).overCap).toBe(true);
    expect(bandFor(21, {}, 4, 19).overCap).toBe(true); // pinned == cap: student added the rest
  });

  it("keeps the amber nudge when the pinned load is below the heavy threshold", () => {
    expect(bandFor(18, {}, 4, 16).heavy).toBe(true);
    expect(bandFor(18, {}, 4, 17).heavy).toBe(false);
  });

  it("ignores garbage pinnedEc values", () => {
    expect(bandFor(21, {}, 4, Number.NaN).overCap).toBe(true);
    expect(bandFor(21, {}, 4, -5).overCap).toBe(true);
    expect(bandFor(21, {}, 4, undefined).overCap).toBe(true);
  });
});

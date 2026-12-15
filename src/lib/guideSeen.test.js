// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { guideSeenKey, hasSeenGuide, markGuideSeen } from "./guideSeen.js";

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe("guideSeen", () => {
  it("reports not-seen on a fresh browser", () => {
    expect(hasSeenGuide()).toBe(false);
  });

  it("reports seen after marking, and stores a parseable timestamp", () => {
    markGuideSeen();
    expect(hasSeenGuide()).toBe(true);
    const raw = localStorage.getItem(guideSeenKey());
    expect(Number.isNaN(Date.parse(raw))).toBe(false);
  });

  it("scopes the flag per tenant, so one tenant's guide does not suppress another's", () => {
    // jsdom serves "/" here, so getActiveTenantSlug() resolves to the tudelft
    // default — mark under that, then assert the tum key is untouched.
    markGuideSeen();
    expect(hasSeenGuide()).toBe(true);
    expect(localStorage.getItem(guideSeenKey("tum"))).toBeNull();
    expect(guideSeenKey("tum")).not.toBe(guideSeenKey("tudelft"));
  });

  // Migration off the pre-tenant-scoping key. Only TUM had a guide while that
  // key was live, so the old value means "dismissed the TUM guide" and is
  // adopted onto the tum key alone.
  describe("legacy unscoped key", () => {
    const LEGACY = "aePlanner.guideSeen.v1";
    const at = (path) => window.history.replaceState({}, "", path);

    afterEach(() => at("/"));

    it("adopts it for a returning TUM student instead of re-showing the guide", () => {
      localStorage.setItem(LEGACY, "2026-08-01T00:00:00.000Z");
      at("/tum");
      expect(hasSeenGuide()).toBe(true);
      // Moved, not copied — a lingering legacy key would re-adopt after a
      // deliberate version bump and defeat the next forced re-show.
      expect(localStorage.getItem(guideSeenKey("tum"))).toBe("2026-08-01T00:00:00.000Z");
      expect(localStorage.getItem(LEGACY)).toBeNull();
    });

    it("leaves it alone on TU Delft, which never wrote it", () => {
      localStorage.setItem(LEGACY, "2026-08-01T00:00:00.000Z");
      at("/tudelft");
      // A TU Delft visit must neither inherit the TUM flag nor consume it
      // before the student's next visit to /tum.
      expect(hasSeenGuide()).toBe(false);
      expect(localStorage.getItem(LEGACY)).toBe("2026-08-01T00:00:00.000Z");
    });

    it("does not resurrect a seen flag once the legacy key is gone", () => {
      at("/tum");
      expect(hasSeenGuide()).toBe(false);
    });
  });

  it("degrades to not-seen when storage is blocked rather than throwing", () => {
    // Private-browsing / blocked-storage contexts: lib/storage.js swallows the
    // throw, so the guide simply auto-opens again next session. That is the
    // intended failure mode — an exception here would break the planner render.
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(() => markGuideSeen()).not.toThrow();
    expect(hasSeenGuide()).toBe(false);
  });
});

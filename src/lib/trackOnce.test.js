// @vitest-environment jsdom
// The once-per-session guard behind admin_logged_in and admin_plan_viewed.
//
// Both are PAGE VIEWS on components that remount far more often than the thing
// they measure happens (admin nav clicks, route param changes, StrictMode's
// double mount). The component tests prove the wiring; this file proves the
// algebra underneath it, including the two environments a jsdom render test
// cannot reach: a session that rolls mid-page, and a browser that refuses
// storage entirely.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { peekSessionId } from "./sessionId.js";
import { trackEvent } from "./track.js";
import { resetTrackOnce, trackOncePerSession } from "./trackOnce.js";

vi.mock("./track.js", () => ({ trackEvent: vi.fn() }));
vi.mock("./sessionId.js", () => ({ peekSessionId: vi.fn() }));

beforeEach(() => {
  sessionStorage.clear();
  resetTrackOnce();
  vi.clearAllMocks();
});

afterEach(() => {
  sessionStorage.clear();
  resetTrackOnce();
});

describe("trackOncePerSession", () => {
  it("fires the first time", () => {
    vi.mocked(peekSessionId).mockReturnValue("s1");
    expect(trackOncePerSession("k", "admin_logged_in", { tenant: "tum" })).toBe(true);
    expect(trackEvent).toHaveBeenCalledTimes(1);
    expect(trackEvent).toHaveBeenCalledWith("admin_logged_in", { tenant: "tum" });
  });

  it("suppresses every repeat within the same session", () => {
    vi.mocked(peekSessionId).mockReturnValue("s1");
    trackOncePerSession("k", "admin_logged_in", { tenant: "tum" });
    for (let i = 0; i < 5; i++) trackOncePerSession("k", "admin_logged_in", { tenant: "tum" });
    expect(trackEvent).toHaveBeenCalledTimes(1);
  });

  it("returns false when it suppresses", () => {
    vi.mocked(peekSessionId).mockReturnValue("s1");
    trackOncePerSession("k", "admin_logged_in");
    expect(trackOncePerSession("k", "admin_logged_in")).toBe(false);
  });

  it("keeps distinct keys independent", () => {
    vi.mocked(peekSessionId).mockReturnValue("s1");
    trackOncePerSession("admin_plan:p1", "admin_plan_viewed", { plan_id: "p1" });
    trackOncePerSession("admin_plan:p2", "admin_plan_viewed", { plan_id: "p2" });
    trackOncePerSession("admin_plan:p1", "admin_plan_viewed", { plan_id: "p1" });
    expect(trackEvent).toHaveBeenCalledTimes(2);
  });

  it("fires again once the session rolls", () => {
    vi.mocked(peekSessionId).mockReturnValue("s1");
    trackOncePerSession("k", "admin_logged_in");
    vi.mocked(peekSessionId).mockReturnValue("s2");
    trackOncePerSession("k", "admin_logged_in");
    expect(trackEvent).toHaveBeenCalledTimes(2);
  });

  it("survives a reload — the stamp is read back out of sessionStorage", () => {
    vi.mocked(peekSessionId).mockReturnValue("s1");
    trackOncePerSession("k", "admin_logged_in");
    // A reload drops the module's in-memory mirror but not sessionStorage.
    resetTrackOnceMemoryOnly();
    trackOncePerSession("k", "admin_logged_in");
    expect(trackEvent).toHaveBeenCalledTimes(1);
  });

  // The first tracked event of a page load runs BEFORE any session exists —
  // trackEvent is what mints one. Stamping the pre-event null would let the
  // StrictMode remount straight through, which is the whole bug this guards.
  it("stamps the session trackEvent minted, not the null that preceded it", () => {
    vi.mocked(peekSessionId).mockReturnValueOnce(null).mockReturnValue("s1");
    expect(trackOncePerSession("k", "admin_logged_in")).toBe(true);
    expect(trackOncePerSession("k", "admin_logged_in")).toBe(false);
    expect(trackEvent).toHaveBeenCalledTimes(1);
  });

  // Private mode / blocked storage: peekSessionId can never return an id. The
  // guard must still collapse the StrictMode double-mount rather than
  // double-counting in the one environment we cannot observe in production.
  it("still fires exactly once when the browser yields no session id at all", () => {
    vi.mocked(peekSessionId).mockReturnValue(null);
    trackOncePerSession("k", "admin_logged_in");
    trackOncePerSession("k", "admin_logged_in");
    trackOncePerSession("k", "admin_logged_in");
    expect(trackEvent).toHaveBeenCalledTimes(1);
  });

  it("does not throw when sessionStorage itself throws", () => {
    vi.mocked(peekSessionId).mockReturnValue("s1");
    const spy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(() => trackOncePerSession("k", "admin_logged_in")).not.toThrow();
    expect(trackEvent).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });
});

// Clears only the in-memory mirror, simulating a page reload (sessionStorage
// survives one, the module's Map does not).
function resetTrackOnceMemoryOnly() {
  const saved = { ...sessionStorage };
  resetTrackOnce();
  for (const [k, v] of Object.entries(saved)) sessionStorage.setItem(k, v);
}

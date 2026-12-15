import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  _resetForTests,
  installUnloadTracker,
  isClerkChunkLoadError,
  isNavigationAbortNoise,
  isPageUnloading,
} from "./clerkChunkNoise.js";
import { sentryBeforeSend } from "./sentry.js";
import { reloadOnceForStaleChunk, _resetForTests as resetStaleReload } from "./staleChunkReload.js";

const CLERK_URL =
  "https://clerk.vetta.study/npm/@clerk/clerk-js@5.128.0/dist/ui-common_clerk.browser_70f75e_5.128.0.js";

// Same shape webpack's chunk loader builds inside clerk.browser.js.
function clerkChunkError(id = 9573, type = "error") {
  const e = new Error(`Loading chunk ${id} failed.\n(${type}: ${CLERK_URL})`);
  e.name = "ChunkLoadError";
  e.type = type;
  e.request = CLERK_URL;
  return e;
}

function fakeTarget() {
  const listeners = {};
  return {
    addEventListener: (name, fn) => {
      listeners[name] = fn;
    },
    fire: (name) => listeners[name]?.(),
  };
}

function trackerWithManualTimer() {
  const target = fakeTarget();
  let pending = null;
  installUnloadTracker(target, {
    setTimer: (fn) => {
      pending = fn;
      return 1;
    },
  });
  return { target, runTimer: () => pending?.() };
}

beforeEach(() => {
  _resetForTests();
  resetStaleReload();
});

describe("isClerkChunkLoadError", () => {
  it("matches a Clerk ChunkLoadError", () => {
    expect(isClerkChunkLoadError(clerkChunkError())).toBe(true);
  });

  it("matches on the message alone when name/request were lost", () => {
    expect(isClerkChunkLoadError(new Error(`Loading chunk 344 failed.\n(error: ${CLERK_URL})`))).toBe(true);
  });

  it("ignores our own app chunks", () => {
    const e = new Error("Loading chunk 1 failed.\n(error: https://www.vetta.study/assets/App-x.js)");
    e.name = "ChunkLoadError";
    expect(isClerkChunkLoadError(e)).toBe(false);
  });

  it("ignores other errors and non-objects", () => {
    expect(isClerkChunkLoadError(new Error(`Failed to load Clerk ${CLERK_URL}`))).toBe(false);
    expect(isClerkChunkLoadError("Loading chunk 1 failed")).toBe(false);
    expect(isClerkChunkLoadError(null)).toBe(false);
  });
});

describe("isNavigationAbortNoise", () => {
  it("still reports a Clerk chunk failure while the page stays (CSP regression must stay visible)", () => {
    trackerWithManualTimer();
    expect(isNavigationAbortNoise(clerkChunkError())).toBe(false);
  });

  it("drops a Clerk chunk failure once the page is leaving", () => {
    const { target } = trackerWithManualTimer();
    target.fire("beforeunload");
    expect(isPageUnloading()).toBe(true);
    expect(isNavigationAbortNoise(clerkChunkError())).toBe(true);
  });

  it("drops it on pagehide too (iOS Safari skips beforeunload)", () => {
    const { target } = trackerWithManualTimer();
    target.fire("pagehide");
    expect(isNavigationAbortNoise(clerkChunkError(344))).toBe(true);
  });

  it("drops it while our own stale-chunk reload is in flight", () => {
    reloadOnceForStaleChunk({ storage: { getItem: () => null, setItem: () => {} }, reload: vi.fn() });
    expect(isNavigationAbortNoise(clerkChunkError(1192))).toBe(true);
  });

  it("never drops a non-Clerk error, even while leaving", () => {
    const { target } = trackerWithManualTimer();
    target.fire("beforeunload");
    expect(isNavigationAbortNoise(new TypeError("x is undefined"))).toBe(false);
  });

  it("re-arms after a beforeunload that did not leave (download, cancelled navigation)", () => {
    const { target, runTimer } = trackerWithManualTimer();
    target.fire("beforeunload");
    runTimer();
    expect(isNavigationAbortNoise(clerkChunkError())).toBe(false);
  });

  it("re-arms on a back/forward-cache restore", () => {
    const { target } = trackerWithManualTimer();
    target.fire("pagehide");
    target.fire("pageshow");
    expect(isNavigationAbortNoise(clerkChunkError())).toBe(false);
  });
});

describe("sentryBeforeSend", () => {
  it("drops navigation-abort Clerk chunk noise", () => {
    const { target } = trackerWithManualTimer();
    target.fire("pagehide");
    expect(sentryBeforeSend({}, { originalException: clerkChunkError() })).toBeNull();
  });

  it("keeps a genuine Clerk chunk failure and still strips the auth header", () => {
    trackerWithManualTimer();
    const event = { request: { headers: { authorization: "Bearer x", accept: "*/*" } } };
    const out = sentryBeforeSend(event, { originalException: clerkChunkError() });
    expect(out).toBe(event);
    expect(out.request.headers.authorization).toBeUndefined();
  });

  it("handles a missing hint", () => {
    expect(sentryBeforeSend({ message: "m" })).toEqual({ message: "m" });
  });
});

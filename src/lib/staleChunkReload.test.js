import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  _resetForTests,
  installStaleChunkReload,
  isReloadPending,
  reloadOnceForStaleChunk,
} from "./staleChunkReload.js";

function memoryStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
  };
}

describe("reloadOnceForStaleChunk", () => {
  beforeEach(() => _resetForTests());

  it("reloads once on the first stale-chunk failure", () => {
    const reload = vi.fn();
    expect(reloadOnceForStaleChunk({ storage: memoryStorage(), now: 1_000_000, reload })).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(isReloadPending()).toBe(true);
  });

  it("refuses a second reload within the window (no reload loop)", () => {
    const storage = memoryStorage();
    const reload = vi.fn();
    reloadOnceForStaleChunk({ storage, now: 1_000_000, reload });
    // Simulate the fresh page after reload: module state is new, storage persists.
    _resetForTests();
    expect(reloadOnceForStaleChunk({ storage, now: 1_000_000 + 5_000, reload })).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("allows another reload once the window has passed (a later deploy)", () => {
    const storage = memoryStorage();
    const reload = vi.fn();
    reloadOnceForStaleChunk({ storage, now: 1_000_000, reload });
    _resetForTests();
    expect(reloadOnceForStaleChunk({ storage, now: 1_000_000 + 120_000, reload })).toBe(true);
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it("does not reload when storage is unavailable (cannot guard the loop)", () => {
    const reload = vi.fn();
    expect(reloadOnceForStaleChunk({ storage: null, reload })).toBe(false);
    const throwing = {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {},
    };
    expect(reloadOnceForStaleChunk({ storage: throwing, reload })).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });

  it("several failing chunks on one page trigger a single reload", () => {
    const reload = vi.fn();
    const storage = memoryStorage();
    reloadOnceForStaleChunk({ storage, now: 1, reload });
    reloadOnceForStaleChunk({ storage, now: 2, reload });
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe("installStaleChunkReload", () => {
  beforeEach(() => _resetForTests());

  it("reloads when Vite dispatches vite:preloadError, without swallowing the error", () => {
    const target = new EventTarget();
    const reload = vi.fn();
    installStaleChunkReload(target, { storage: memoryStorage(), now: 1_000_000, reload });
    const evt = new Event("vite:preloadError", { cancelable: true });
    target.dispatchEvent(evt);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(evt.defaultPrevented).toBe(false);
  });
});

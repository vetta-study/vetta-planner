// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { animateScrollTo, easeInOutCubic } from "./animateScroll.js";

describe("easeInOutCubic", () => {
  it("is the identity at the endpoints and the midpoint", () => {
    expect(easeInOutCubic(0)).toBe(0);
    expect(easeInOutCubic(1)).toBe(1);
    expect(easeInOutCubic(0.5)).toBe(0.5);
  });

  it("eases in slower than linear, then out faster than linear", () => {
    expect(easeInOutCubic(0.25)).toBeLessThan(0.25);
    expect(easeInOutCubic(0.75)).toBeGreaterThan(0.75);
  });
});

// Fake window: no real rAF/scroll — the test drives frames by hand so the
// glide's timing math is asserted deterministically instead of by wall clock.
function createWin({ scrollHeight = 2000, innerHeight = 600, reducedMotion = false } = {}) {
  const listeners = {};
  const queue = [];
  let nextId = 1;
  const cancelled = [];
  const win = {
    scrollY: 0,
    innerHeight,
    document: { scrollingElement: { scrollHeight } },
    matchMedia: vi.fn(() => ({ matches: reducedMotion })),
    scrollTo: vi.fn((opts) => {
      win.scrollY = opts.top;
    }),
    addEventListener: vi.fn((type, fn) => {
      if (!listeners[type]) listeners[type] = [];
      listeners[type].push(fn);
    }),
    removeEventListener: vi.fn((type, fn) => {
      listeners[type] = (listeners[type] || []).filter((f) => f !== fn);
    }),
    requestAnimationFrame: vi.fn((cb) => {
      const id = nextId++;
      queue.push({ id, cb });
      return id;
    }),
    cancelAnimationFrame: vi.fn((id) => {
      cancelled.push(id);
      const idx = queue.findIndex((f) => f.id === id);
      if (idx !== -1) queue.splice(idx, 1);
    }),
  };
  return {
    win,
    listeners,
    cancelled,
    // Runs the oldest still-queued frame at the given timestamp.
    runFrame(now) {
      const next = queue.shift();
      if (!next) throw new Error("no frame queued");
      next.cb(now);
    },
    pendingFrames() {
      return queue.length;
    },
  };
}

describe("animateScrollTo", () => {
  it("reaches the target exactly at duration and calls onDone(done)", () => {
    const { win, runFrame } = createWin();
    const onDone = vi.fn();
    animateScrollTo(() => 500, { duration: 1000, onDone, win });
    runFrame(0); // p=0
    runFrame(1000); // p=1 -> finish
    expect(win.scrollTo).toHaveBeenLastCalledWith({ top: 500, behavior: "auto" });
    expect(onDone).toHaveBeenCalledWith("done");
  });

  it("clamps the target to scrollHeight - innerHeight", () => {
    const { win, runFrame } = createWin({ scrollHeight: 800, innerHeight: 600 });
    const onDone = vi.fn();
    animateScrollTo(() => 5000, { duration: 1000, onDone, win });
    runFrame(0);
    runFrame(1000);
    expect(win.scrollTo).toHaveBeenLastCalledWith({ top: 200, behavior: "auto" });
    expect(onDone).toHaveBeenCalledWith("done");
  });

  it("a wheel event mid-glide cancels: no further frames, onDone(cancelled), listeners removed", () => {
    const { win, listeners, runFrame, pendingFrames } = createWin();
    const onDone = vi.fn();
    animateScrollTo(() => 500, { duration: 1000, onDone, win });
    runFrame(0); // schedules the next frame, listeners attached
    expect(listeners.wheel.length).toBe(1);
    const callsBeforeCancel = win.scrollTo.mock.calls.length;
    listeners.wheel[0](); // student scrolls mid-glide
    expect(onDone).toHaveBeenCalledWith("cancelled");
    expect(win.cancelAnimationFrame).toHaveBeenCalled();
    expect(listeners.wheel.length).toBe(0);
    expect(listeners.touchstart.length).toBe(0);
    expect(listeners.keydown.length).toBe(0);
    expect(win.scrollTo.mock.calls.length).toBe(callsBeforeCancel);
    expect(pendingFrames()).toBe(0);
  });

  it("reduced motion: a single instant scrollTo, no rAF", () => {
    const { win } = createWin({ reducedMotion: true });
    const onDone = vi.fn();
    animateScrollTo(() => 300, { duration: 1000, onDone, win });
    expect(win.requestAnimationFrame).not.toHaveBeenCalled();
    expect(win.scrollTo).toHaveBeenCalledTimes(1);
    expect(win.scrollTo).toHaveBeenCalledWith({ top: 300, behavior: "auto" });
    expect(onDone).toHaveBeenCalledWith("done");
  });

  it("re-measures the target every frame, so a later, larger value wins", () => {
    const { win, runFrame } = createWin();
    const onDone = vi.fn();
    let target = 100;
    animateScrollTo(() => target, { duration: 1000, onDone, win });
    runFrame(0); // measures 100
    target = 300; // content above the panel grew mid-glide
    runFrame(1000); // measures 300, finishes there
    expect(win.scrollTo).toHaveBeenLastCalledWith({ top: 300, behavior: "auto" });
    expect(onDone).toHaveBeenCalledWith("done");
  });
});

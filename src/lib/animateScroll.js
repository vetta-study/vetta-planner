// Timed window scroll for the planner-arrival glide
// (docs/plans/2026-09-18-browse-arrival-scroll.md).
//
// `window.scrollTo({behavior:"smooth"})` runs at a browser-chosen speed
// (~300-500 ms in Chrome) that cannot be tuned, so the student never sees the
// plan before Browse fills the viewport. This drives the scroll by hand so the
// duration is ours. Deliberately outside DESIGN.md's 400 ms motion band —
// founder-approved 2026-09-18 (option A, 1000 ms) as the one named exception.
//
// Pure DOM, no React: testable with a fake rAF and a fake scrollingElement.

var GLIDE_MS = 1000;

export function easeInOutCubic(x) {
  return x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2;
}

function prefersReducedMotion(win) {
  return win.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches === true;
}

// The furthest the document can scroll; a target below it would stall the
// animation short of its end and never fire onDone.
function maxScrollTop(win) {
  var doc = win.document;
  var root = doc.scrollingElement || doc.documentElement || doc.body;
  if (!root) return Number.POSITIVE_INFINITY;
  var max = root.scrollHeight - win.innerHeight;
  return max > 0 ? max : 0;
}

var CANCEL_EVENTS = ["wheel", "touchstart", "keydown"];

/**
 * Scroll the window to `getTargetTop()` over `duration` ms.
 *
 * @param {() => number} getTargetTop  Measured every frame — content mounting
 *   above the target (AI panel, course list) moves it while we glide, and a
 *   one-shot measurement would leave the scroll short.
 * @param {{duration?: number, onDone?: (reason: "done"|"cancelled") => void, win?: Window}} [opts]
 * @returns {() => void} cancel — safe to call more than once.
 */
export function animateScrollTo(getTargetTop, opts) {
  var o = opts || {};
  var win = o.win || window;
  var duration = typeof o.duration === "number" && o.duration > 0 ? o.duration : GLIDE_MS;
  var onDone = typeof o.onDone === "function" ? o.onDone : () => {};

  function clampTarget() {
    var t = Number(getTargetTop());
    if (!Number.isFinite(t) || t < 0) t = 0;
    return Math.min(t, maxScrollTop(win));
  }

  if (prefersReducedMotion(win) || typeof win.requestAnimationFrame !== "function") {
    win.scrollTo({ top: clampTarget(), behavior: "auto" });
    onDone("done");
    return () => {};
  }

  var startY = win.scrollY || 0;
  var startedAt = null;
  var frame = 0;
  var finished = false;

  function detach() {
    for (let i = 0; i < CANCEL_EVENTS.length; i++) {
      win.removeEventListener(CANCEL_EVENTS[i], cancel);
    }
  }

  function finish(reason) {
    if (finished) return;
    finished = true;
    if (frame) win.cancelAnimationFrame?.(frame);
    detach();
    onDone(reason);
  }

  // Any student input during the glide wins — never fight the person.
  function cancel() {
    finish("cancelled");
  }

  function step(now) {
    if (finished) return;
    if (startedAt === null) startedAt = now;
    var p = Math.min(1, (now - startedAt) / duration);
    var target = clampTarget();
    win.scrollTo({ top: startY + (target - startY) * easeInOutCubic(p), behavior: "auto" });
    if (p >= 1) {
      finish("done");
      return;
    }
    frame = win.requestAnimationFrame(step);
  }

  for (let i = 0; i < CANCEL_EVENTS.length; i++) {
    win.addEventListener(CANCEL_EVENTS[i], cancel, { passive: true });
  }
  frame = win.requestAnimationFrame(step);
  return cancel;
}

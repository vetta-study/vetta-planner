// Latency instrumentation helpers (docs/archive/analytics-coverage-plan.md W4).
// There was zero `performance.now()` in src/ before this.
//
// Everything here is best-effort and total: no call throws, and a clock that
// is unavailable or behaving strangely yields `null` rather than a number the
// analytics table would be wrong about. A timing failure must never break the
// AI request or the page render it is measuring.
//
// `performance.now()` is preferred over `Date.now()` for durations because it
// is monotonic — a system clock adjustment (NTP step, a laptop waking up) mid
// AI request can otherwise produce a negative or wildly inflated duration_ms.

// Only used by the Date.now() fallback path. Captured at module evaluation,
// which is later than the real navigation start — see msSincePageLoad.
const MODULE_LOADED_AT = Date.now();

function perfNow() {
  try {
    if (typeof performance !== "undefined" && typeof performance.now === "function") {
      const t = performance.now();
      if (typeof t === "number" && Number.isFinite(t)) return t;
    }
  } catch {}
  return null;
}

/**
 * Monotonic-if-possible timestamp for measuring a duration. Only ever
 * meaningful when subtracted from another `now()` from the same page — the two
 * clocks have different origins, so a value from here must not be stored or
 * compared against an epoch timestamp.
 */
export function now() {
  const t = perfNow();
  return t === null ? Date.now() : t;
}

/**
 * Whole milliseconds elapsed since a `now()` reading.
 *
 * @returns {number|null} null when `start` is not a number, or when the clocks
 *   disagree enough to produce a negative or non-finite result (which happens
 *   if a caller mixes a performance.now() start with a Date.now() end after
 *   `performance` disappears mid-page). A missing number is honest; a negative
 *   duration_ms in the events table is not.
 */
export function msSince(start) {
  if (typeof start !== "number" || !Number.isFinite(start)) return null;
  const d = now() - start;
  if (!Number.isFinite(d) || d < 0) return null;
  return Math.round(d);
}

/**
 * Whole milliseconds from the start of the page load to now — what
 * `render_ms` on `page_view` reports.
 *
 * NOTE ON THE NAME: `render_ms` is the plan's name for it, but this measures
 * navigation start → the caller (App's mount effect, i.e. React's first
 * commit). It is time-to-first-usable-screen, not the duration of a React
 * render pass. `performance.now()` is exactly this by definition, since its
 * time origin IS the navigation start.
 *
 * @returns {number|null} On the fallback path the baseline is module
 *   evaluation rather than navigation start, so the number UNDER-reports by
 *   however long the bundle took to download and parse. Fallback only —
 *   `performance.now()` exists in every browser this app supports.
 */
export function msSincePageLoad() {
  const t = perfNow();
  if (t !== null) return Math.round(t);
  const d = Date.now() - MODULE_LOADED_AT;
  return Number.isFinite(d) && d >= 0 ? Math.round(d) : null;
}

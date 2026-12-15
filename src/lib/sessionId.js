// Client session manager — gives the `events` table a session concept so
// SQL-side funnels, drop-off and session-duration queries become possible
// (docs/archive/analytics-coverage-plan.md W1).
//
// One storage key, everything wrapped so a blocked storage API (private
// browsing, blocked cookies) degrades instead of throwing. A null session id
// would make every call look like a fresh session and re-fire
// `session_started` forever, so this module keeps an in-memory fallback
// session for the life of the page instead.
//
// Rollover rules are the GA4 / Amplitude / Mixpanel / PostHog standard:
//   * 30 minutes of inactivity ends the session (rolling — every tracked event
//     refreshes the stamp).
//   * 24 hours since the session started ends it regardless of activity.
//
// Storage is `sessionStorage`, per the plan. That makes a session tab-scoped:
// a second tab starts its own session, and closing the tab ends the current
// one earlier than the 30-minute rule alone would. That is the intended
// trade-off here — the app's only `target="_blank"` links point at external
// origins (marketing site, feedback form, course catalogues) and the PDF export
// is `window.print()` in the same tab, so nothing in the app fragments its own
// sessions across tabs.

import { getDemoRef } from "./publicPlanner.js";
import { INACTIVITY_MS, MAX_SESSION_MS } from "./sessionWindow.js";

const KEY = "aePlanner.session";
// Separate key, separate store on purpose: "has this browser ever started a
// session before" has to outlive the tab, so it cannot live in sessionStorage.
const SEEN_KEY = "aePlanner.seenBefore";

// Re-exported so every existing importer (and the test file) keeps reading them
// from here. The definitions themselves live in a DOM-free module because the
// admin API re-derives the same window in SQL — see src/lib/sessionWindow.js.
export { INACTIVITY_MS, MAX_SESSION_MS };

// Referrers are logged origin+path only (see safeReferrer) and then capped, so
// one pathological URL cannot eat the 4 KB payload budget in api/analytics.js.
const MAX_REFERRER_CHARS = 200;

// Fallback session, only ever populated when a write to sessionStorage fails
// (private browsing, blocked cookies). A stored session always wins over it, so
// a stale value can never resurrect once storage starts working again.
let _memory = null;

// Session id that has already had its `session_ended` claimed. See
// takeSessionEnd for the exact scope of the guard.
let _endedId = null;

function read() {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return null;
    const s = JSON.parse(raw);
    if (typeof s?.id !== "string" || typeof s.startedAt !== "number" || typeof s.lastAt !== "number") return null;
    return s;
  } catch {
    return null;
  }
}

// id + startedAt + lastAt are written as one JSON blob under one key: split
// across three keys, a partial write would strand a session with a fresh
// activity stamp and someone else's id.
function write(s) {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(s));
    return true;
  } catch {
    return false;
  }
}

// Persist, falling back to memory so the session survives the page even when
// storage refuses writes.
function persist(s) {
  if (!write(s)) _memory = s;
}

function newId() {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  } catch {
    // Falls through to null — crypto.randomUUID is secure-context only.
  }
  return null;
}

/**
 * Current session, minting one when there is none or the previous one expired.
 * Refreshes the inactivity stamp on every call, so calling this on every
 * tracked event is what implements the *rolling* 30-minute window.
 *
 * @returns {{id: string|null, isNew: boolean}} `isNew` is true exactly once per
 *   session — the call that minted it. Callers use it to fire `session_started`
 *   without firing it again on the next mount. It is never true when `id` is
 *   null, so a browser that cannot mint an id never loops on that signal.
 */
export function getSession() {
  try {
    const prev = read() || _memory;
    const now = Date.now();
    const expired = !prev || now - prev.lastAt >= INACTIVITY_MS || now - prev.startedAt >= MAX_SESSION_MS;

    if (!expired) {
      persist({ id: prev.id, startedAt: prev.startedAt, lastAt: now, n: eventsOf(prev) + 1 });
      return { id: prev.id, isNew: false };
    }

    const id = newId();
    if (!id) return { id: null, isNew: false };
    persist({ id, startedAt: now, lastAt: now, n: 1 });
    return { id, isNew: true };
  } catch {
    return { id: null, isNew: false };
  }
}

/**
 * The current session id, or null when there is none / it has expired.
 *
 * Deliberately SIDE-EFFECT FREE, which is the whole reason it exists next to
 * getSession(): getSession() refreshes `lastAt` and increments `n`, so a
 * once-per-session guard built on it would both keep a dead session alive and
 * inflate `session_ended.event_count` by one per suppressed call — the guard
 * would corrupt the very counter it is meant to leave alone. This reads the
 * same blob and mints nothing.
 *
 * @returns {string|null}
 */
export function peekSessionId() {
  try {
    const s = read() || _memory;
    if (!s) return null;
    const now = Date.now();
    if (now - s.lastAt >= INACTIVITY_MS || now - s.startedAt >= MAX_SESSION_MS) return null;
    return s.id;
  } catch {
    return null;
  }
}

// Events counted so far in a stored session. Absent on a blob written before
// the counter existed (or by an older tab), which reads as zero rather than
// discarding the session — an undercount is better than a rollover.
function eventsOf(s) {
  return typeof s?.n === "number" && s.n >= 0 ? s.n : 0;
}

/**
 * Claims the right to fire `session_ended` for the current session, returning
 * the session-owned half of its payload — or null when it must not fire.
 *
 * Read-only with respect to the session itself: it deliberately does NOT go
 * through getSession(), because getSession() refreshes the activity stamp and
 * would mint a brand-new session if the tab had been hidden past the
 * 30-minute window — stamping the exit of session A with session B's id.
 *
 * SCOPE OF THE GUARD: at most one claim per session id per page load. That is
 * what `visibilitychange`→hidden firing on every tab switch needs, and
 * `pagehide` firing alongside it. Two consequences worth knowing:
 *   * A session that expires and is replaced mints a new id, so the NEW
 *     session can be ended in its turn — the guard is per id, not per page.
 *   * A reload starts a new page inside the same session, so a reloaded
 *     session can produce a second row. Both rows are cumulative from the same
 *     `startedAt`, so aggregate `duration_s`/`event_count` per session with
 *     MAX, never SUM. Keeping the second row is deliberate: the alternative
 *     (a guard in sessionStorage) would silence the real abandonment for every
 *     student who ever refreshes, which is the one row this event exists for.
 *
 * @returns {{session_id: string, duration_s: number, event_count: number}|null}
 *   `event_count` counts trackEvent calls in this session — across reloads,
 *   including `session_started`, excluding this `session_ended` itself (the
 *   count is read before the event is fired). `duration_s` runs from the
 *   session's `startedAt`, not from page mount, so it survives reloads too.
 */
export function takeSessionEnd() {
  try {
    const s = read() || _memory;
    if (!s?.id || _endedId === s.id) return null;
    _endedId = s.id;
    const elapsed = Date.now() - s.startedAt;
    return {
      session_id: s.id,
      duration_s: Math.max(0, Math.round(elapsed / 1000)),
      event_count: eventsOf(s),
    };
  } catch {
    return null;
  }
}

/** Test-only: re-arm the once-per-session-id guard between cases. */
export function resetSessionEndGuard() {
  _endedId = null;
  _memory = null;
}

// document.referrer keeps the full URL, and an external referrer can carry
// personal data in its query string (a portal link with a student number, a
// search URL with the query terms). Origin + path only, then capped.
function safeReferrer() {
  try {
    const raw = document.referrer;
    if (!raw) return null;
    const u = new URL(raw);
    return (u.origin + u.pathname).slice(0, MAX_REFERRER_CHARS);
  } catch {
    return null;
  }
}

// Reads the cross-session "been here before" flag and sets it. Deliberately
// read-then-write: the first session of a browser reports is_returning false,
// every later one true.
function takeIsReturning() {
  try {
    const seen = localStorage.getItem(SEEN_KEY) === "1";
    if (!seen) localStorage.setItem(SEEN_KEY, "1");
    return seen;
  } catch {
    return false;
  }
}

/**
 * Payload for the `session_started` event — the three properties
 * docs/analytics-spec.md already specifies. All behaviour/metadata, no content:
 * `entry_path` is the pathname only (never the query string, which can carry a
 * plan or share id), and `referrer` is stripped to origin + path.
 */
export function sessionStartProps() {
  let entryPath = null;
  try {
    entryPath = window.location.pathname;
  } catch {
    entryPath = null;
  }
  const props = { entry_path: entryPath, referrer: safeReferrer(), is_returning: takeIsReturning() };
  // Only present on a visit that arrived through an outreach link (publicPlanner.js).
  const demoRef = getDemoRef();
  if (demoRef) props.demo_ref = demoRef;
  return props;
}

// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

// Once-per-session event guard.
//
// Several of the events wired in this pass are PAGE VIEWS on surfaces whose
// component remounts far more often than the thing being measured happens:
//   * AdminShell wraps every /admin/:slug/* page, so it unmounts and remounts
//     on every click in the admin nav — but "an advisor showed up" is one
//     event per visit, not one per page.
//   * AdminPlanDetail remounts whenever its route params change.
//   * React.StrictMode (src/main.jsx) mounts every component TWICE in dev, so
//     a bare mount effect double-counts before it ever reaches a user.
//
// This is the same problem src/lib/friction.js solves for render-derived
// state, one step simpler: there the unit is an EPISODE keyed by what it is
// about; here the unit is a SESSION keyed by what was viewed.
//
// ── Why the session and not the mount ────────────────────────────────────────
// A module-level Set alone would be page-lifetime scoped: it survives SPA
// navigation (good) but resets on every reload (bad — an advisor who reloads
// five times would look like five visits). Stamping the SESSION ID instead
// makes the guard survive reloads and expire on its own when the 30-minute
// rolling window rolls, which is exactly the unit every other event in the
// funnel is joined on.
//
// ── Why sessionStorage and not lib/storage.js ────────────────────────────────
// lib/storage.js wraps localStorage, which is shared across tabs; the session
// itself lives in sessionStorage and is per-tab. Storing a per-tab session id
// in a cross-tab bucket makes two open admin tabs overwrite each other's
// stamp, and the loser re-fires on its next reload. Same storage class as the
// thing being stamped, so the marker cannot outlive or outscope it.

import { peekSessionId } from "./sessionId.js";
import { trackEvent } from "./track.js";

const PREFIX = "aePlanner.once.";

// Stamp used when the browser will not give us a session id at all (private
// mode with storage blocked, or a non-secure context where crypto.randomUUID
// is unavailable). Without it the guard would compare null to null, never
// suppress, and re-fire on every StrictMode remount — the exact failure this
// module exists to prevent, in the one environment we cannot observe.
const NO_SESSION = "no-session";

// In-memory mirror of the stamps. Authoritative over the stored copy WITHIN a
// page: it is written by this tab and cannot be clobbered by another one.
const _memo = new Map();

function readStamp(key) {
  if (_memo.has(key)) return _memo.get(key);
  try {
    return sessionStorage.getItem(PREFIX + key);
  } catch {
    return null;
  }
}

function writeStamp(key, stamp) {
  _memo.set(key, stamp);
  try {
    sessionStorage.setItem(PREFIX + key, stamp);
  } catch {}
}

/**
 * Fire `type` at most once per analytics session for a given `key`.
 *
 * The session is read BEFORE and again AFTER the event, because trackEvent is
 * what mints a session when there is none: on the first tracked event of a
 * page load `peekSessionId()` is still null, and stamping that null would let
 * the immediately-following StrictMode remount through. Reading again once
 * trackEvent has minted one stamps the session the event actually landed in.
 *
 * @param {string} key   Stable identity of the thing being viewed, e.g.
 *   "admin_console:tum" or "admin_plan:<planId>". Include every id that makes
 *   the view a different view, or two plans will share one stamp.
 * @param {string} type  Event type, as allowlisted in api/analytics.js.
 * @param {object} [payload]
 * @returns {boolean} true when the event was fired, false when suppressed.
 */
export function trackOncePerSession(key, type, payload) {
  const before = peekSessionId();
  const seen = readStamp(key);
  if (seen && seen === (before || NO_SESSION)) return false;

  trackEvent(type, payload);

  writeStamp(key, peekSessionId() || before || NO_SESSION);
  return true;
}

/** Test-only: drop every stamp so cases cannot leak state into each other. */
export function resetTrackOnce() {
  _memo.clear();
  try {
    for (const k of Object.keys(sessionStorage)) {
      if (k.startsWith(PREFIX)) sessionStorage.removeItem(k);
    }
  } catch {}
}

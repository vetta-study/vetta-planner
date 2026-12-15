// Client-side memory of what the AI should stop suggesting: the hard
// dismiss list (explicit ✕) and the decaying soft-exclude ledger (shown and
// not taken). Moved out of src/hooks/usePlanAI.js; storage keys unchanged.

import { SOFT_EXCLUDE_MAX } from "./aiLimits.js";
import { storage } from "./storage.js";

// H5 (per-student reject signal) — client-side dismiss memory, keyed per
// tenant so a student who switches tenants doesn't inherit another tenant's
// dismiss list. It is a same-device convenience mirror of the authoritative server-side
// ai_dismissed_courses table (api/_lib/dismissedCourses.js), which is what
// actually protects them across devices/sessions via
// api/_lib/assembleContext.js's dismissedCodes merge.
function dismissedStorageKey(slug) {
  return `aePlanner.${slug || "default"}.dismissedCourses`;
}
export function loadDismissedCodes(slug) {
  var raw, parsed;
  try {
    raw = storage.get(dismissedStorageKey(slug));
    parsed = raw ? JSON.parse(raw) : [];
  } catch (_) {
    return [];
  }
  return Array.isArray(parsed) ? parsed : [];
}
export function saveDismissedCodes(slug, codes) {
  storage.set(dismissedStorageKey(slug), JSON.stringify(codes));
}

// ── Declined-suggestion memory (docs/plans/2026-09-18-ai-declined-memory.md) ──
// The SOFT half of "stop suggesting what I don't take". `dismissedCodes` above
// is the hard half: an explicit ✕, permanent, mirrored server-side. This one
// covers the far more common case — the AI showed three courses, the student
// added none, pressed Regenerate, and got the same three back.
//
// A decaying ledger `{ code: roundsLeft }`, not a list: the student may change
// their mind, so a code they merely ignored comes back after
// SOFT_EXCLUDE_ROUNDS further requests rather than never.
//
// Client-owned on purpose. The server stays stateless about it (it just
// enforces whatever arrives in `softExcludeCodes` for that one request), which
// is the only shape that works on Fluid Compute — no instance memory survives
// between requests. It is NOT written to the plan row: api/plans.js caps the
// serialized free-form `state` at 4096 chars and silently drops the whole rest
// on overflow.
var SOFT_EXCLUDE_ROUNDS = 3;

function softExcludeStorageKey(slug) {
  return `aePlanner.${slug || "default"}.aiShownNotTaken`;
}
export function loadSoftExclusions(slug) {
  var raw, parsed;
  try {
    raw = storage.get(softExcludeStorageKey(slug));
    parsed = raw ? JSON.parse(raw) : null;
  } catch (_) {
    return {};
  }
  return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
}
export function saveSoftExclusions(slug, ledger) {
  try {
    storage.set(softExcludeStorageKey(slug), JSON.stringify(ledger));
  } catch (_) {}
}

/**
 * One request's worth of ageing: decay every remembered code by a round, drop
 * the expired ones, then remember whatever the previous round put on screen
 * and the student did not take.
 *
 * Deliberately NOT reset when the plan changes. The dominant flow is "shown
 * three, add one, ask again" — which IS a plan change, so resetting there
 * would re-surface exactly the two cards the student just skipped, i.e. the
 * complaint this whole feature exists to fix. Codes that made it into the plan
 * drop out instead (they were taken, not ignored), and the decay alone bounds
 * the ledger.
 *
 * @param {Record<string, number>} ledger  previous ledger
 * @param {string[]} shownCodes  codes still on screen from the previous round
 * @param {string[]} plannedCodes  every code currently in Plan A or Plan B
 * @param {{rounds?: number, max?: number}} [opts]
 * @returns {Record<string, number>} the new ledger
 */
export function _decaySoftExclusions(ledger, shownCodes, plannedCodes, opts) {
  var rounds = opts?.rounds || SOFT_EXCLUDE_ROUNDS;
  var max = opts?.max || SOFT_EXCLUDE_MAX;
  var planned = new Set(plannedCodes || []);
  var next = {};
  Object.keys(ledger || {}).forEach((code) => {
    var left = Number(ledger[code]) - 1;
    if (left > 0 && !planned.has(code)) next[code] = left;
  });
  (shownCodes || []).forEach((code) => {
    if (typeof code !== "string" || !code || planned.has(code)) return;
    next[code] = rounds;
  });
  var codes = Object.keys(next);
  if (codes.length > max) {
    // Drop the closest to expiry first — they are the oldest, and the student
    // has already had the most chances to reconsider them.
    codes.sort((a, b) => next[a] - next[b] || (a < b ? -1 : 1));
    codes.slice(0, codes.length - max).forEach((code) => {
      delete next[code];
    });
  }
  return next;
}

/**
 * The wire form: codes only, ordered closest-to-expiry first so that when the
 * server has to truncate (MAX_SOFT_EXCLUDE_CODES) it keeps the tail — the
 * codes shown most recently, which are the ones the student just declined.
 * @param {Record<string, number>} ledger
 * @returns {string[]}
 */
export function _softExcludeCodes(ledger) {
  return Object.keys(ledger || {}).sort((a, b) => ledger[a] - ledger[b] || (a < b ? -1 : 1));
}

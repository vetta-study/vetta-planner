// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

// Safe localStorage wrapper — every access is try/catch-guarded so private
// browsing / storage-blocked environments degrade to no-ops instead of
// throwing (Safari private mode, blocked third-party contexts, SSR).
// String-only: JSON stringify/parse stays at the call sites, keys unchanged.

// A tenant's plan blob is always "aePlanner.<slug>.v1" (see App.jsx's
// STORAGE_KEY). Matched by pattern, not by an enumerated slug list, because a
// shared browser can hold more than one tenant's plan (e.g. a student who
// visited both /tudelft and /tum) and clearExcept() must keep all of them,
// not just whichever tenant is active when the reset is clicked.
const PLAN_BLOB_PATTERN = /^aePlanner\.[a-z0-9-]+\.v1$/;

// An ID account's personal key ("aePlanner.pseudoKey.<slug>") and its "Keep
// me signed in" unticked marker ("aePlanner.pseudoEphemeral.<slug>"), written
// by src/lib/pseudonymous.js and pseudonymousSession.js. A reset must never
// drop the key: nobody can recover it (spec S6). Literals, not imports, for
// the same no-cycle reason as CONSENT_KEYS below. The uppercase K/E and the
// missing ".v1" keep both disjoint from PLAN_BLOB_PATTERN.
const PSEUDO_KEY_PATTERN = /^aePlanner\.pseudoKey\.[a-z0-9-]+$/;
const PSEUDO_EPHEMERAL_PATTERN = /^aePlanner\.pseudoEphemeral\.[a-z0-9-]+$/;

// Consent/acknowledgement decisions a "reset stale state" control must never
// erase — losing one just re-shows a banner, but silently discarding a
// recorded decision is its own small trust violation. Copied here as literals
// (not imported) to avoid a cycle: posthog.js and UnofficialDisclaimer.jsx
// import storage.js already.
export const CONSENT_KEYS = [
  "aePlanner.consent.v2", // src/lib/posthog.js CONSENT_KEY — cookie/analytics consent
  "aePlanner.tumConsent.v2", // TUM grade-import consent; the feature was removed 2026-09-23, the key is inert
  "aePlanner.disclaimerAcknowledged.v1", // src/components/UnofficialDisclaimer.jsx STORAGE_KEY
];

export const storage = {
  get(key) {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(key, value);
    } catch {}
  },
  remove(key) {
    try {
      localStorage.removeItem(key);
    } catch {}
  },
  clear() {
    try {
      localStorage.clear();
    } catch {}
  },
  // Removes every key matching `pattern`. Same no-op-safe contract as clearExcept.
  removeMatching(pattern) {
    let allKeys;
    try {
      allKeys = [];
      for (let i = 0; i < localStorage.length; i++) allKeys.push(localStorage.key(i));
    } catch {
      return;
    }
    for (const key of allKeys) {
      if (!key || !pattern.test(key)) continue;
      try {
        localStorage.removeItem(key);
      } catch {}
    }
  },
  // Wipes every "aePlanner.*" key EXCEPT a tenant plan blob (any slug) and the
  // keys named in `keys`. Used by the "help" resets that exist to clear stale
  // feature flags / corrupt caches — never the plan itself, which may hold
  // edits not yet synced to the server (see src/hooks/usePlanSync.js).
  //
  // No-op-safe end to end: localStorage.length/.key()/.removeItem() are each
  // reachable from private-mode/blocked-storage environments where they throw,
  // and this must degrade to doing nothing rather than throwing through the UI.
  clearExcept(keys = CONSENT_KEYS) {
    let allKeys;
    try {
      allKeys = [];
      for (let i = 0; i < localStorage.length; i++) {
        allKeys.push(localStorage.key(i));
      }
    } catch {
      return;
    }
    for (const key of allKeys) {
      if (!key?.startsWith("aePlanner.")) continue;
      if (
        PLAN_BLOB_PATTERN.test(key) ||
        PSEUDO_KEY_PATTERN.test(key) ||
        PSEUDO_EPHEMERAL_PATTERN.test(key) ||
        keys.includes(key)
      )
        continue;
      try {
        localStorage.removeItem(key);
      } catch {}
    }
  },
};

// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
//
// PostHog EU Cloud analytics wrapper.
//
// Mirrors the deferred-init pattern from src/lib/sentry.js:
//   - Loads posthog-js dynamically so the chunk stays off the critical path.
//   - Gated on VITE_POSTHOG_KEY — no-ops cleanly if the key is absent.
//   - Gated on user consent (aePlanner.consent.v1 localStorage key).
//     PostHog must NEVER init before consent; first-party events
//     (events table via api.logEvent) are NOT consent-gated because they
//     are technically necessary (AI rate-limiting, admin dashboard).
//   - Deferred until first user interaction or 10s — keeps PostHog off
//     the Lighthouse critical path and out of synthetic audits.
//
// To enable:
//   1. npm install posthog-js
//   2. Set VITE_POSTHOG_KEY in .env.local and Vercel env
//   3. Set VITE_POSTHOG_HOST=https://eu.i.posthog.com (EU residency)

import { COMMIT_SHA, DEV, POSTHOG_HOST, POSTHOG_KEY } from "./env.js";
import { stripSensitiveParams } from "./sensitiveParams.js";
import { storage } from "./storage.js";

// Bumped v1 → v2 on 2026-09-10, deliberately re-asking everyone who already
// decided. Two reasons, and the second is the binding one:
//
//   1. Practically, v1 answers are worthless. The old prompt only appeared at
//      planner step 3 plus another 8 s, so a stored "denied" is more likely a
//      browser that dismissed a prompt nobody understood than a considered no.
//      The founder's own browser held `denied` while PostHog had received zero
//      events in its lifetime — that is what this bump was found by.
//   2. Legally, the PURPOSES changed in the same release: course codes are now
//      disclosed as being sent (ACC-07 in docs/security/register.md) and the
//      wording changed with them. Consent collected against the old wording does
//      not cover the new purpose, so carrying v1 forward would be the actual
//      compliance problem, not re-asking.
//
// Bump this key whenever the disclosed purposes change. Never bump it to farm a
// second answer out of someone who declined under wording that still applies.
const CONSENT_KEY = "aePlanner.consent.v2";

// Properties that must never reach the analytics processor, stripped at the one
// choke point every event passes through rather than at ~50 call sites.
//
// This exists because the same event payload feeds two sinks with different
// rules: our own `events` table is technically necessary and legitimately holds
// things like the university a student typed (api/analytics.js:869 REJECTS that
// event without it), while PostHog is consent-based and the consent dialog
// promises we send neither identifying data nor plan contents. Enforcing that
// promise here means a future contributor cannot break it by adding a field.
//
// `code` is deliberately absent: course codes DO go to PostHog. Founder
// decision, 2026-09-10 — it answers the most valuable product question, the
// consent copy discloses it, and after the App.jsx identify fix the distinct id
// is pseudonymous. Recorded in docs/security/register.md with a review date.
const DENY_KEYS = [
  "email",
  "name",
  "full_name",
  "student_name",
  "student_id",
  "tum_id",
  "grade",
  "grades",
  "university",
  "programme",
  "ambition",
  "skills",
  "note",
  "comment",
  "query",
  "text",
  "password",
];
// NOT "token": posthog-js carries the project API key in `properties.token`.
// Deleting it makes every capture arrive without an api_key and PostHog 401s it
// (this silenced all browser events from 2026-09-10). Replay and flags use other
// paths, which is why they kept working and hid the fault.

// posthog-js fills these itself from window.location / document.referrer, so
// stripping our own pageview argument is not enough (register OPEN-39).
const URL_KEYS = ["$current_url", "$referrer", "$initial_current_url", "$initial_referrer"];

export function scrubProperties(props) {
  if (!props || typeof props !== "object") return props;
  for (const key of DENY_KEYS) {
    delete props[key];
    if (props.$set) delete props.$set[key];
  }
  for (const key of URL_KEYS) {
    if (typeof props[key] === "string") props[key] = stripSensitiveParams(props[key]);
    if (typeof props.$set?.[key] === "string") props.$set[key] = stripSensitiveParams(props.$set[key]);
    if (typeof props.$set_once?.[key] === "string") props.$set_once[key] = stripSensitiveParams(props.$set_once[key]);
  }
  return props;
}

let _initStarted = false;
let _posthog = null; // resolved PostHog instance once loaded
const _pendingCaptures = []; // queued before init, bounded
const MAX_QUEUE = 100;

export function hasDecided() {
  const v = storage.get(CONSENT_KEY);
  return v === "granted" || v === "denied";
}

function hasConsent() {
  return storage.get(CONSENT_KEY) === "granted";
}

export function saveConsent(granted) {
  storage.set(CONSENT_KEY, granted ? "granted" : "denied");
}

async function initPostHog() {
  if (_initStarted) return;
  _initStarted = true;
  if (!POSTHOG_KEY) return;
  if (!hasConsent()) return; // consent check — do not remove

  try {
    const posthog = await import("posthog-js");
    const ph = posthog.default || posthog;
    ph.init(POSTHOG_KEY, {
      api_host: POSTHOG_HOST,
      autocapture: true,
      capture_pageview: false, // we fire $pageview manually on route change
      capture_pageleave: true,
      // W0 of docs/archive/analytics-coverage-plan.md §4. PostHog masks form
      // inputs by default but NOT rendered DOM text, and this app renders plan
      // contents and studentRecords grades as ordinary page text — replay was
      // recording academic records live.
      //
      // maskTextSelector:"*" is default-deny: every text node is masked.
      // posthog-js 1.395 has no `maskAllText` flag ("*" is its documented
      // equivalent) and — the reason this is not a narrower selector — no
      // `unmaskTextSelector` either, so masking is opt-IN only, with no way to
      // carve exceptions back out. The sensitive regions are the whole planner
      // (grid, cards, checklist, browse, import, compare, submit, inbox),
      // every /admin page (student emails, other students' plans) and /owner
      // (prospect contacts): ~20 regions across 3 route trees, and no test can
      // catch a missed one. A selector that cannot be forgotten beats an
      // enumeration that can.
      //
      // If this is ever narrowed, narrow it to an explicit marker attribute
      // ("[data-ph-mask], [data-ph-mask] *") and tag the containers — never to
      // a class name, which a redesign can silently rename.
      //
      // Replay keeps working for what it is for: layout, cursor path, scroll,
      // rage-clicks and hesitation all survive text masking.
      session_recording: { maskAllInputs: true, maskTextSelector: "*" },
      // Same exposure, different sink: autocapture puts an element's
      // textContent into $el_text, so a click on a course card or an admin
      // user row would ship the course name / student email as an event
      // property. Replay masking does not cover this path.
      mask_all_text: true,
      // And element ATTRIBUTES (aria-label, title, data-*…; an <a>'s href is
      // still captured on its own path, so never put personal data in one): an admin roster row
      // carries the student email in its aria-label, the account menu the
      // user's own email in its title (register CTL-53).
      mask_all_element_attributes: true,
      persistence: "localStorage+cookie",
      sanitize_properties: scrubProperties,
    });
    _posthog = ph;
    // Register super-properties on every event.
    ph.register({
      tenant: (() => {
        try {
          // Read slug from URL — same logic as src/lib/tenant.js
          const params = new URLSearchParams(window.location.search);
          if (params.get("tenant")) return params.get("tenant");
          // Any resolved slug is reported — no per-tenant allowlist (new
          // tenants shouldn't need a code change here to show up in
          // analytics). See docs/archive/multitenant-plan.md Phase 4.
          const sub = window.location.hostname.split(".")[0];
          return sub || "unknown";
        } catch {
          return "unknown";
        }
      })(),
      app_version: COMMIT_SHA || "dev",
      consent_granted: true,
    });
    // Flush pending calls. phIdentify queues a different shape than a capture;
    // replaying it through capture() sent an event named `undefined` and the
    // user was never identified.
    while (_pendingCaptures.length) {
      const item = _pendingCaptures.shift();
      try {
        if (item.__identify) ph.identify(item.distinctId, item.traits);
        else ph.capture(item.event, item.props);
      } catch {}
    }
    if (DEV) console.info("[posthog] initialized ✓");
  } catch (err) {
    // Package not installed or network blocked — silently no-op.
    if (DEV) console.warn("[posthog] init skipped:", err.message);
  }
}

/**
 * Schedule PostHog init deferred to first interaction (mirrors scheduleSentryInit).
 * Call this once from src/main.jsx beside scheduleSentryInit().
 * Safe to call even if consent hasn't been granted yet — initPostHog() checks
 * consent at call time, so it becomes a no-op until the user clicks "Allow."
 */
export function schedulePostHogInit() {
  if (typeof window === "undefined" || !POSTHOG_KEY) return;
  let fired = false;
  const triggerEvents = ["pointerdown", "keydown", "scroll", "touchstart"];
  const start = () => {
    if (fired) return;
    fired = true;
    triggerEvents.forEach((e) => {
      window.removeEventListener(e, start, { capture: true });
    });
    if (fallbackId) clearTimeout(fallbackId);
    initPostHog();
  };
  triggerEvents.forEach((e) => {
    window.addEventListener(e, start, { capture: true, passive: true });
  });
  const fallbackId = setTimeout(start, 10000);
}

/**
 * Re-init PostHog after the user grants consent mid-session.
 * Call from the consent banner's "Allow" handler.
 */
export function onConsentGranted() {
  saveConsent(true);
  _initStarted = false; // allow re-init
  initPostHog();
}

/**
 * Capture a product event. Dual-sinks:
 *   - If PostHog is ready → ph.capture()
 *   - If not yet loaded → queue (bounded, flushed on init)
 *   - Always returns synchronously (fire-and-forget)
 *
 * In src/App.jsx, call this from trackEvent() alongside api.logEvent().
 */
export function phCapture(event, props) {
  if (!POSTHOG_KEY || !hasConsent()) return;
  if (_posthog) {
    try {
      _posthog.capture(event, props);
    } catch {}
  } else {
    if (_pendingCaptures.length >= MAX_QUEUE) _pendingCaptures.shift();
    _pendingCaptures.push({ event, props });
    // Trigger init on first capture attempt — handles the case where consent
    // was granted before the interaction-listener fired.
    if (!_initStarted) initPostHog();
  }
}

/**
 * Identify the signed-in user with PostHog.
 * Call once after clerkUser becomes non-null.
 *
 * @param {string} distinctId  Clerk user id
 * @param {object} traits       User properties
 */
export function phIdentify(distinctId, traits) {
  if (!POSTHOG_KEY || !hasConsent()) return;
  const identify = () => {
    try {
      _posthog.identify(distinctId, traits);
    } catch {}
  };
  if (_posthog) {
    identify();
  } else {
    // Queue as a special capture that runs as the first flush action.
    _pendingCaptures.unshift({ __identify: true, distinctId, traits });
    if (!_initStarted) initPostHog();
  }
}

/**
 * Fire a $pageview for SPA route changes.
 * Call from the route-change effect in AppRouter (src/main.jsx).
 */
export function phPageview(path) {
  if (!POSTHOG_KEY || !hasConsent()) return;
  if (_posthog) {
    try {
      _posthog.capture("$pageview", { $current_url: window.location.origin + path });
    } catch {}
  } else {
    if (_pendingCaptures.length >= MAX_QUEUE) _pendingCaptures.shift();
    _pendingCaptures.push({ event: "$pageview", props: { $current_url: window.location.origin + path } });
  }
}

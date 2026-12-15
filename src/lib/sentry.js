// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
//
// Frontend Sentry init — opt-in via env.
//
// @sentry/react IS installed (package.json). To activate:
//   1. Set VITE_SENTRY_DSN in .env.local and Vercel env vars.
//      See .env.example for the variable name.
//
// Dynamic import keeps the ~50KB @sentry/react chunk off the critical
// path. Errors raised before init are queued and flushed once it loads.

import { isNavigationAbortNoise } from "./clerkChunkNoise.js";
import { COMMIT_SHA, DEV, MODE, SENTRY_DSN } from "./env.js";
import { stripSensitiveParams } from "./sensitiveParams.js";
import { isBrowserNoise } from "./sentryFilter.js";

// In-memory queue for errors captured before Sentry finishes loading.
// Bounded to avoid leaks if init never completes (e.g. DSN missing, network blocked).
const _pendingErrors = [];
const _MAX_QUEUE = 50;
let _initStarted = false;

// Exported for tests. Drops Clerk chunks aborted by a page navigation (see
// clerkChunkNoise.js), browser/extension-injected noise (sentryFilter.js),
// and strips the auth header.
export function sentryBeforeSend(event, hint) {
  if (isNavigationAbortNoise(hint?.originalException)) return null;
  if (isBrowserNoise(event)) return null;
  // Don't ship Clerk session tokens or PII to Sentry.
  if (event.request?.headers) delete event.request.headers.authorization;
  // Nor a capability carried in the URL (the coordinator token, OPEN-39).
  if (event.request) {
    event.request.url = stripSensitiveParams(event.request.url);
    if (typeof event.request.query_string === "string")
      event.request.query_string = stripSensitiveParams(`?${event.request.query_string}`).replace(/^\?/, "");
  }
  for (const crumb of event.breadcrumbs || []) sentryBeforeBreadcrumb(crumb);
  return event;
}

// Pageload/navigation transactions and their http spans record full URLs.
export function sentryBeforeSendTransaction(event) {
  if (event?.request) event.request.url = stripSensitiveParams(event.request.url);
  for (const crumb of event?.breadcrumbs || []) sentryBeforeBreadcrumb(crumb);
  for (const span of event?.spans || []) {
    if (typeof span.description === "string") span.description = stripSensitiveParams(span.description);
    for (const k of ["url", "http.url", "http.query"]) {
      if (typeof span.data?.[k] === "string") span.data[k] = stripSensitiveParams(span.data[k]);
    }
  }
  return event;
}

// Navigation and fetch breadcrumbs record full URLs.
export function sentryBeforeBreadcrumb(breadcrumb) {
  const data = breadcrumb?.data;
  if (data) for (const k of ["url", "from", "to"]) data[k] = stripSensitiveParams(data[k]);
  return breadcrumb;
}

async function initSentry() {
  if (_initStarted) return null;
  _initStarted = true;
  const dsn = SENTRY_DSN;
  if (!dsn) return null;

  try {
    const Sentry = await import("@sentry/react");
    Sentry.init({
      dsn,
      environment: MODE,
      release: COMMIT_SHA || undefined,
      tracesSampleRate: 0.1,
      replaysSessionSampleRate: 0,
      replaysOnErrorSampleRate: 1.0,
      integrations: [Sentry.browserTracingIntegration()],
      beforeSend: sentryBeforeSend,
      beforeBreadcrumb: sentryBeforeBreadcrumb,
      beforeSendTransaction: sentryBeforeSendTransaction,
    });
    // Expose on window so captureError() and console testing work.
    window.Sentry = Sentry;
    // Flush any errors queued before init completed.
    while (_pendingErrors.length) {
      const item = _pendingErrors.shift();
      try {
        Sentry.captureException(item.err, item.context ? { extra: item.context } : undefined);
      } catch (_) {}
    }
    if (DEV) console.info("[sentry] initialized ✓");
    return Sentry;
  } catch (err) {
    // Init failed (missing DSN, network block, etc.) — silently no-op so dev never breaks.
    if (DEV) console.warn("[sentry] init skipped:", err.message);
    return null;
  }
}

/**
 * Deferred Sentry init — kicks off on first user interaction (click, keydown,
 * scroll, pointerdown) so the @sentry/react chunk never blocks first paint
 * AND doesn't get pulled in by Lighthouse / synthetic audits that never
 * interact with the page. Fallback timer fires after 10s in case the user
 * sits perfectly still.
 */
export function scheduleSentryInit() {
  if (typeof window === "undefined") return;
  let fired = false;
  const events = ["pointerdown", "keydown", "scroll", "touchstart"];
  const start = () => {
    if (fired) return;
    fired = true;
    events.forEach((e) => {
      window.removeEventListener(e, start, { capture: true });
    });
    if (fallbackId) clearTimeout(fallbackId);
    initSentry();
  };
  events.forEach((e) => {
    window.addEventListener(e, start, { capture: true, passive: true, once: true });
  });
  // Safety net: load after 10s of total idle so anonymous landing visits
  // still get monitored if they sit reading without clicking.
  const fallbackId = setTimeout(start, 10000);
}

/**
 * Manual capture helper. Queues errors if Sentry isn't loaded yet, then
 * flushes them once init completes. Bounded to MAX_QUEUE entries.
 */
export function captureError(err, context) {
  if (typeof window === "undefined") return;
  if (window.Sentry?.captureException) {
    window.Sentry.captureException(err, context ? { extra: context } : undefined);
  } else {
    if (_pendingErrors.length >= _MAX_QUEUE) _pendingErrors.shift();
    _pendingErrors.push({ err, context });
  }
  // Always echo to console so the dev sees it locally.
  if (DEV) console.error("[captureError]", err, context);
}

// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

// Shared fetch+error-handling helper — the single HTTP client for the app.
// Admin/owner pages get their auth token from Clerk's useAuth().getToken()
// (a hook, so it can't be called in here) and pass it through per request;
// student-side callers (lib/api.js) pass `getToken: getClerkToken` instead.
// quality_api_error events are captured here (fire-and-forget) so every
// API failure is tracked in PostHog + the events table automatically.

import { phCapture } from "./posthog.js";

export class HTTPError extends Error {
  // retryAfterMs: the server's Retry-After, in ms, when it sent one (429/503);
  // null otherwise.
  constructor(message, status, { retryAfterMs = null } = {}) {
    super(message);
    this.name = "HTTPError";
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

// Retry-After is either delta-seconds or an HTTP date (RFC 9110 §10.2.3).
// Anything unparseable or in the past is treated as absent.
export function parseRetryAfter(value, now = Date.now()) {
  if (value == null || value === "") return null;
  const str = String(value).trim();
  if (/^\d+$/.test(str)) return Number(str) * 1000;
  const at = Date.parse(str);
  if (Number.isNaN(at)) return null;
  const ms = at - now;
  return ms > 0 ? ms : null;
}

// Resolves a Clerk Bearer token via window.Clerk (populated by ClerkProvider).
// No-op when Clerk isn't set up (returns null, request goes unauthenticated).
export async function getClerkToken() {
  try {
    if (typeof window !== "undefined" && window.Clerk) {
      // Requests fired on first mount race Clerk hydration; wait briefly for
      // the session to appear so auth-required reads don't 401 spuriously.
      for (let i = 0; i < 20 && !window.Clerk.session && !window.Clerk.loaded; i++) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      if (window.Clerk.session) {
        const token = await window.Clerk.session.getToken();
        if (token) return token;
      }
    }
  } catch {}
  return null;
}

// Capture API errors for product-quality monitoring (PostHog + events table).
// Fire-and-forget; swallow all failures so error tracking never causes errors.
function captureApiError(path, status) {
  try {
    const slug =
      new URLSearchParams(window.location.search).get("tenant") || window.location.hostname.split(".")[0] || "unknown";
    phCapture("quality_api_error", { route: path.split("?")[0], status_code: status, tenant: slug });
    // Mirror to events table via analytics endpoint (skip on localhost — api.logEvent skips it there too).
    if (window.location.hostname !== "localhost" && window.location.hostname !== "127.0.0.1") {
      fetch("/api/analytics", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenant: slug,
          type: "quality_api_error",
          payload: { route: path.split("?")[0], status_code: status },
        }),
      }).catch(() => {});
    }
  } catch {}
}

// getToken: the Clerk `getToken` function from useAuth() (or getClerkToken
// above), called here so call sites don't have to await it themselves before
// every request.
// body: a plain object, JSON-stringified and sent with a JSON content-type.
export async function apiFetch(path, { getToken, method, body, headers, ...rest } = {}) {
  const token = getToken ? await getToken() : null;
  const res = await fetch(path, {
    method,
    headers: {
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    ...rest,
  });
  if (!res.ok) {
    let message;
    try {
      const data = await res.json();
      message = data.error;
    } catch {}
    // The ID-account refusal (api/_lib/studentContext.js) is an expected
    // state App renders as a notice, not a quality failure; every other
    // error is captured exactly as before. The body is read first only so
    // this one case can be told apart.
    // Same for api/plans.js's 409 stale_client: the client re-hydrates on it.
    // And the professions-lookup GET 404: a cache miss App.jsx falls back from
    // on every built-in career with no DB row — it was ~98% of all
    // quality_api_error volume and drowned the real failures.
    // And api/studyguide's 400 invalid_year: a hand-edited ?year= link; the page renders "bad year".
    const expected =
      (res.status === 403 && message === "pseudonymous_tenant") ||
      (res.status === 409 && message === "stale_client") ||
      (res.status === 404 && path.startsWith("/api/professions-lookup?")) ||
      (res.status === 400 && message === "invalid_year");
    if (!expected) captureApiError(path, res.status);
    const retryAfterMs = parseRetryAfter(res.headers?.get?.("Retry-After"));
    throw new HTTPError(message || `HTTP ${res.status}`, res.status, { retryAfterMs });
  }
  if (res.status === 204) return null; // No Content — don't call res.json() on an empty body
  return res.json();
}

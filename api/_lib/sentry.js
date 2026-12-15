// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
//
// Server-side Sentry init for Vercel Functions.
//
// Same opt-in pattern as src/lib/sentry.js: dynamic import keeps the
// build green before @sentry/node is installed. To activate:
//
//   1. npm install @sentry/node
//   2. Set SENTRY_DSN in Vercel env vars
//   3. Uncomment the dynamic import block in initServerSentry()
//   4. Call captureServerError(err) inside catch blocks in api/*.js

import { stripQueryParams } from "./redactQueryParams.js";

// The calendar feed's URL path IS its bearer token (timetable-next spec §6.2
// step 12). Any event field that can carry a request URL is rewritten to the
// route label before it leaves the process.
const FEED_PATH = /\/api\/calendar\/[^\s"'?#]*(?:\?[^\s"'#]*)?/g;
const FEED_LABEL = "/api/calendar/:token";
const scrubFeed = (v) => (typeof v === "string" ? v.replace(FEED_PATH, FEED_LABEL) : v);

/** Pure: rewrites calendar-feed paths in the fields Sentry puts URLs in. */
export function redactFeedPaths(event) {
  if (!event) return event;
  if (event.request) {
    event.request.url = scrubFeed(event.request.url);
    if (typeof event.request.url === "string" && event.request.url.includes(FEED_LABEL))
      delete event.request.query_string;
  }
  event.transaction = scrubFeed(event.transaction);
  event.message = scrubFeed(event.message);
  for (const ex of event.exception?.values || []) ex.value = scrubFeed(ex.value);
  for (const b of event.breadcrumbs || []) {
    b.message = scrubFeed(b.message);
    if (b.data) b.data.url = scrubFeed(b.data.url);
  }
  return event;
}

/**
 * Pure: a performance transaction that touches the feed route is dropped whole
 * (returns null). Transactions skip beforeSend, and Sentry's HTTP integration
 * names them `GET /api/calendar/<token>.ics` and copies the full URL into
 * span data (http.url, url.full, http.target) — rewriting every field is
 * fragile, dropping the event is not. Other transactions pass unchanged.
 */
export function dropFeedTransaction(event) {
  if (!event) return event;
  const fields = [event.transaction, event.request?.url, JSON.stringify(event.contexts?.trace?.data ?? {})];
  for (const span of event.spans || []) fields.push(span.description, JSON.stringify(span.data ?? {}));
  // /api/lti/: login initiation carries login_hint / lti_message_hint (platform
  // user references) in its query, which spans record (register CTL-46).
  return fields.some((f) => typeof f === "string" && (f.includes("/api/calendar/") || f.includes("/api/lti/")))
    ? null
    : event;
}

// Outbound connector requests (integrations spec "Shared server pieces"): a
// feed URL's path or query can be its credential (TUMonline `pToken`), and
// Sentry's HTTP integration copies the full URL into http.client breadcrumbs
// and spans. Everything after the origin is cut.
const URL_IN_TEXT = /\bhttps?:\/\/[^\s/"'?#]+[^\s"']*/g;
const toOrigin = (v) =>
  typeof v === "string" ? v.replace(URL_IN_TEXT, (u) => u.match(/^https?:\/\/[^\s/"'?#]+/)[0]) : v;
const ORIGIN_KEYS = ["url", "http.url", "url.full"];
const DROP_KEYS = ["url.path", "url.query", "http.query", "http.target"];

function scrubSpanLike(item) {
  item.description = toOrigin(item.description);
  if (!item.data) return;
  for (const key of ORIGIN_KEYS) if (key in item.data) item.data[key] = toOrigin(item.data[key]);
  for (const key of DROP_KEYS) delete item.data[key];
}

/** Pure: http.client breadcrumbs and spans keep only the origin of the URL they name. */
export function redactOutboundUrls(event) {
  if (!event) return event;
  for (const b of event.breadcrumbs || []) if (b.category === "http" || b.type === "http") scrubSpanLike(b);
  for (const span of event.spans || []) if (String(span.op || "").startsWith("http.client")) scrubSpanLike(span);
  return event;
}

let _initialized = false;
let _Sentry = null;

/**
 * Pure: an event from /api/personal-calendar loses its request body. The
 * connect POST carries the student's TUMonline feed link (a bearer secret),
 * and @sentry/node's http integration attaches incoming request bodies to
 * events by default.
 */
export function dropPersonalCalendarBody(event) {
  if (typeof event?.request?.url === "string" && event.request.url.includes("/api/personal-calendar"))
    delete event.request.data;
  return event;
}

// Routes whose request URL or body carries a credential or personal data:
// SSO (SAML responses), LTI (id_tokens, login hints) and the coordinator
// dashboard (a 30-day bearer token to a per-student list, register OPEN-39 —
// old links still send it as ?token=).
const SENSITIVE_REQUEST_RE = /\/api\/(sso\/|lti\/|coordinator(\?|\/|$))/;

function dropSensitiveRequest(event) {
  if (typeof event?.request?.url === "string" && SENSITIVE_REQUEST_RE.test(event.request.url)) {
    delete event.request.data;
    delete event.request.query_string;
    event.request.url = event.request.url.split("?")[0];
  }
}

// Transactions carry request.url too: an old ?token= coordinator link would
// otherwise reach Sentry through performance traces (OPEN-39).
// The http server span also records the URL, query included, in its data.
const SPAN_URL_KEYS = ["url.full", "http.url", "http.target", "url.query"];

function dropSensitiveSpanUrls(data) {
  if (!data || typeof data !== "object") return;
  const sensitive = SPAN_URL_KEYS.some((k) => typeof data[k] === "string" && SENSITIVE_REQUEST_RE.test(data[k]));
  if (!sensitive) return;
  for (const k of SPAN_URL_KEYS) {
    if (typeof data[k] !== "string") continue;
    if (k === "url.query") delete data[k];
    else data[k] = data[k].split("?")[0];
  }
}

export function serverBeforeSendTransaction(event) {
  if (event) {
    dropSensitiveRequest(event);
    dropSensitiveSpanUrls(event.contexts?.trace?.data);
    for (const span of event.spans || []) dropSensitiveSpanUrls(span.data);
  }
  return redactOutboundUrls(dropFeedTransaction(dropPersonalCalendarBody(event)));
}

export function serverBeforeSend(event) {
  // Strip Clerk bearer tokens and cookies before shipping.
  if (event.request?.headers) {
    delete event.request.headers.authorization;
    delete event.request.headers.cookie;
  }
  // Bound query values (user ids, plan data, tokens) ride along in
  // drizzle error messages — see redactQueryParams.js.
  for (const ex of event.exception?.values || []) ex.value = stripQueryParams(ex.value);
  if (event.message) event.message = stripQueryParams(event.message);
  // SSO request bodies are SAML responses (NameID, mail): never ship them
  // (register CTL-34). LTI bodies are id_tokens (sub, email) and hand-off
  // values: same rule. LTI login initiation is a GET whose query carries
  // login_hint / lti_message_hint (platform user references): dropped too.
  dropSensitiveRequest(event);
  // The platform may forward the route value in a header: on a feed
  // error, ship no request headers at all.
  if (typeof event.request?.url === "string" && event.request.url.includes("/api/calendar/"))
    delete event.request.headers;
  for (const crumb of event.breadcrumbs || []) serverBeforeBreadcrumb(crumb);
  return redactOutboundUrls(redactFeedPaths(dropPersonalCalendarBody(event)));
}

// `console.error("…", err)` with a drizzle error becomes a console breadcrumb
// whose message and arguments carry the same `params:` values beforeSend strips
// from the exception (register CTL-50). Mutates and returns the breadcrumb.
export function serverBeforeBreadcrumb(breadcrumb) {
  if (!breadcrumb) return breadcrumb;
  if (typeof breadcrumb.message === "string") breadcrumb.message = stripQueryParams(breadcrumb.message);
  if (Array.isArray(breadcrumb.data?.arguments)) {
    breadcrumb.data.arguments = breadcrumb.data.arguments.map((arg) => {
      if (typeof arg === "string") return stripQueryParams(arg);
      // Rebuilt, never spread: DrizzleQueryError keeps query/params/cause as
      // own enumerable fields, so a spread shipped the bound values anyway.
      if (arg && typeof arg === "object" && typeof arg.message === "string")
        return { name: arg.name, message: stripQueryParams(arg.message) };
      return arg;
    });
  }
  return breadcrumb;
}

export async function initServerSentry() {
  if (_initialized) return _Sentry;
  _initialized = true;

  const dsn = process.env.SENTRY_DSN;
  if (!dsn) return null;

  try {
    _Sentry = await import("@sentry/node");
    _Sentry.init({
      dsn,
      environment: process.env.VERCEL_ENV || "development",
      release: process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7),
      tracesSampleRate: 0.05,
      beforeSend: serverBeforeSend,
      beforeBreadcrumb: serverBeforeBreadcrumb,
      beforeSendTransaction: serverBeforeSendTransaction,
    });
    return _Sentry;
  } catch (err) {
    console.warn("[sentry-node] init skipped:", err.message);
    return null;
  }
}

/**
 * Safe to call in any catch block. No-ops if Sentry isn't wired in.
 * Always also logs to console so Vercel logs retain the error.
 */
export async function captureServerError(err, context) {
  console.error("[server-error]", err?.message || err, context || "");
  try {
    const Sentry = await initServerSentry();
    if (Sentry?.captureException) {
      Sentry.captureException(err, context ? { extra: context } : undefined);
    }
  } catch (_e) {
    // never let monitoring throw
  }
}

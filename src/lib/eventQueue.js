// Client analytics batching — one HTTP request per ~10 events instead of one
// request per event (docs/archive/analytics-coverage-plan.md W6). W3 and W5
// roughly double event volume, so the queue lands before them rather than
// after.
//
// Mirrors lib/sessionId.js: one module, and every touch of a browser API is
// wrapped so a blocked or absent global degrades instead of throwing. Nothing
// in here may throw into a caller — trackEvent is fire-and-forget and an
// analytics failure must never reach the UI.
//
// TRANSPORT — why the teardown flush is not sendBeacon by default
// ---------------------------------------------------------------
// POST /api/analytics authenticates from the `Authorization: Bearer` header
// and nothing else (api/_lib/auth.js:129 reads req.headers.authorization; there
// is no cookie fallback).
// navigator.sendBeacon cannot set request headers at all. A beacon-only flush
// would therefore arrive unauthenticated: every type outside
// PREAUTH_CLIENT_EVENTS would 403.
//
// So the teardown transport is `fetch(..., { keepalive: true })` — it outlives
// page teardown the same way a beacon does, but keeps the headers — and
// sendBeacon is the fallback for an engine without `fetch`. When the fallback
// is used the batch still carries `session_id` on every event, so the rows stay
// joinable to the rest of the session.

import { getClerkToken } from "./apiFetch.js";
import { isPublicVisitor } from "./publicPlanner.js";

const ENDPOINT = "/api/analytics";

export const FLUSH_AT = 10; // flush as soon as this many events are queued
export const FLUSH_MS = 3000; // posthog-js's own interval — matching it keeps behaviour predictable
// Must not exceed api/analytics.js's MAX_BATCH_EVENTS — a deeper queue could
// only ever produce a batch the server is obliged to reject. That cap is now
// min(one identity's 10-min event budget, a 512 KB body) = 128, so 30 sits well
// under it. Kept at 30 deliberately rather than raised to match: a deeper queue
// means more events sitting undelivered in a tab that may be closed before the
// next flush, and the queue's job is to batch, not to buffer.
export const MAX_QUEUE = 30;
export const MAX_TRIES = 3; // attempts per event before it is dropped

// A cached token older than this is treated as absent. Clerk session tokens are
// short-lived, and sending an expired one is strictly worse than sending none:
// verifyToken rejects it and the caller degrades to anonymous either way, but
// the expired path also burns a Clerk verification.
const TOKEN_MAX_AGE_MS = 60 * 1000;
// fetch({keepalive:true}) and sendBeacon share a 64 KiB per-origin budget
// during unload. Realistic payloads are ~300 B so 30 events is ~10 KB, but a
// queue full of plan_validation payloads could approach the cap.
const TEARDOWN_MAX_BYTES = 60 * 1024;

let _queue = []; // [{ event, tries }]
let _timer = null;
let _inFlight = false;
let _listening = false;
let _token = null; // { value, at }
let _tokenPending = false;
let _beforeTeardown = null;
let _tearingDown = false;
// The batch currently spliced out of _queue and awaiting its response. It is
// held here so a teardown landing mid-flight can still send it: those events
// are no longer in _queue, and flush()'s own catch would requeue them into a
// queue that, on a page going away, nothing will ever flush again.
let _inFlightBatch = null;

// api.logEvent skips localhost, and so must this — otherwise a dev session
// POSTs real events at the production schema.
function onLocalhost() {
  try {
    const host = window.location.hostname;
    return host === "localhost" || host === "127.0.0.1";
  } catch {
    return false;
  }
}

// Keeps a token warm so the teardown flush, which cannot await anything, has
// one to use. Refreshed on enqueue rather than only on flush: an idle tab that
// queues one event and is then hidden would otherwise fall back to whatever
// token the last successful flush left behind, which may be minutes old.
function warmToken() {
  if (_tokenPending) return;
  if (_token && Date.now() - _token.at < TOKEN_MAX_AGE_MS / 2) return;
  _tokenPending = true;
  Promise.resolve()
    .then(() => getClerkToken())
    .then((value) => {
      _token = { value, at: Date.now() };
    })
    .catch(() => {})
    .finally(() => {
      _tokenPending = false;
    });
}

function cachedToken() {
  if (!_token?.value) return null;
  return Date.now() - _token.at > TOKEN_MAX_AGE_MS ? null : _token.value;
}

function requestHeaders(rawToken) {
  // A signed-in normal account on the public demo is a local-only visitor
  // (src/routeGuards.jsx); its events go in the signed-out way, or the server
  // would refuse them as a non-member of an ID-account tenant.
  const token = isPublicVisitor() ? null : rawToken;
  return {
    "Content-Type": "application/json",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

function startTimer() {
  if (_timer !== null) return;
  try {
    _timer = setTimeout(() => {
      _timer = null;
      flush();
    }, FLUSH_MS);
  } catch {
    _timer = null;
  }
}

function stopTimer() {
  if (_timer === null) return;
  try {
    clearTimeout(_timer);
  } catch {}
  _timer = null;
}

// Drops the OLDEST events when the queue overflows. A full queue means flushes
// are failing; the events nearest the student's current position are the ones
// worth keeping.
function trim() {
  if (_queue.length > MAX_QUEUE) _queue.splice(0, _queue.length - MAX_QUEUE);
}

// A failed flush must lose neither the whole queue nor its bound on retries.
// Failed events go back to the FRONT (they are older than anything still
// waiting) with their attempt count incremented, and are dropped once they have
// been tried MAX_TRIES times. Nothing re-sends immediately — the caller
// restarts the FLUSH_MS timer — so the worst case is 3 attempts >=3 s apart,
// not a loop.
function requeue(batch) {
  const retryable = [];
  for (const item of batch) {
    item.tries += 1;
    if (item.tries < MAX_TRIES) retryable.push(item);
  }
  _queue = retryable.concat(_queue);
  trim();
}

async function flush() {
  if (_inFlight || _queue.length === 0) return;
  stopTimer();
  _inFlight = true;
  const batch = _queue.splice(0, FLUSH_AT);
  _inFlightBatch = batch;
  try {
    // Prefer the warm token over a fresh derivation. getClerkToken() can block
    // for up to 2 s while Clerk hydrates (apiFetch.js loops 20 x 100 ms), and
    // _inFlight is true for that whole time, so every other flush no-ops
    // meanwhile. The cache exists for exactly this and had only one reader.
    // Only a cache MISS re-stamps `at` — refreshing the timestamp on a cache
    // hit would keep one token alive past TOKEN_MAX_AGE_MS forever.
    let token = cachedToken();
    if (!token) {
      token = await getClerkToken();
      if (token) _token = { value: token, at: Date.now() };
    }
    const res = await fetch(ENDPOINT, {
      method: "POST",
      headers: requestHeaders(token),
      body: JSON.stringify(batch.map((item) => item.event)),
    });
    // A 4xx is not retryable. 400/403 will be exactly as malformed or as
    // unauthorised next time, and a 429 means the 10-minute per-IP budget is
    // already spent, so retrying inside MAX_TRIES x FLUSH_MS can only burn more
    // of it. Only 5xx and network failures re-queue.
    if (!res?.ok && (!res?.status || res.status >= 500)) throw new Error(`analytics ${res?.status}`);
  } catch {
    // Only requeue if teardown has not already taken this batch. If it has,
    // the events are on the keepalive request and putting them back would
    // either duplicate them or strand them in a queue nothing flushes.
    if (_inFlightBatch === batch) requeue(batch);
  } finally {
    if (_inFlightBatch === batch) _inFlightBatch = null;
    _inFlight = false;
  }
  if (_queue.length > 0) startTimer();
}

// Best-effort single shot: there is no "later" once the page is going away, so
// nothing is re-queued and nothing is retried.
function sendOnTeardown(events) {
  let batch = events;
  let body = JSON.stringify(batch);
  while (batch.length > 1 && body.length > TEARDOWN_MAX_BYTES) {
    batch = batch.slice(1); // drop oldest first — see trim()
    body = JSON.stringify(batch);
  }
  try {
    if (typeof fetch === "function") {
      const p = fetch(ENDPOINT, {
        method: "POST",
        keepalive: true,
        headers: requestHeaders(cachedToken()),
        body,
      });
      // Deliberately NOT chained into a sendBeacon retry: on a real teardown a
      // rejected promise usually means the page is already gone, and a second
      // transport would duplicate rows on every case where it is not.
      p?.catch?.(() => {});
      return;
    }
  } catch {}
  try {
    navigator.sendBeacon(ENDPOINT, new Blob([body], { type: "application/json" }));
  } catch {}
}

// The hook runs BEFORE the splice, which is the whole point: an event enqueued
// from it is in _queue by the time the batch is taken, so it rides the same
// keepalive request. A caller that instead registered its own
// visibilitychange/pagehide listener would be racing this one — teardown()
// splices synchronously, so losing the race sends the batch without the event
// and strands it in a queue that is never flushed again.
function teardown() {
  // Suppresses the immediate flush() in enqueue(): a hook that pushes the 10th
  // event would otherwise start an ordinary non-keepalive fetch on a page that
  // is already going away. During teardown everything waits for the batch.
  _tearingDown = true;
  try {
    _beforeTeardown?.();
  } catch {}
  _tearingDown = false;
  stopTimer();
  // An in-flight batch is OLDER than anything still queued, so it goes first —
  // same ordering rule requeue() uses. Claiming it here is what tells flush()'s
  // catch to leave it alone.
  const pending = _inFlightBatch || [];
  _inFlightBatch = null;
  if (pending.length === 0 && _queue.length === 0) return;
  const batch = pending.concat(_queue.splice(0, _queue.length));
  sendOnTeardown(batch.map((item) => item.event));
}

/**
 * Register the one callback invoked at the start of every teardown flush,
 * before the queue is drained. Used by src/App.jsx for `session_ended`
 * (docs/archive/analytics-coverage-plan.md W2).
 *
 * Single slot, last writer wins — there is exactly one consumer, and a silent
 * append would be the worse surprise if that ever stopped being true.
 */
export function setBeforeTeardown(fn) {
  _beforeTeardown = typeof fn === "function" ? fn : null;
}

// Installed on first enqueue rather than at import time: no listeners until
// there is something to lose, and no import-time side effect for callers that
// only want the constants.
function listen() {
  if (_listening) return;
  _listening = true;
  try {
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") teardown();
    });
  } catch {}
  // pagehide covers the mobile-Safari and bfcache paths where visibilitychange
  // is not guaranteed to fire. Not `unload` — plan §W2 rules that out because
  // it is unreliable on exactly those engines. Firing both is safe: teardown
  // drains the queue, so the second call finds it empty and no-ops.
  try {
    window.addEventListener("pagehide", teardown);
  } catch {}
}

/**
 * Queue one analytics event. Flushes immediately at FLUSH_AT events, otherwise
 * within FLUSH_MS, otherwise when the page is hidden or unloaded.
 *
 * @param {string|null} tenant  tenant slug, as api.logEvent takes it
 * @param {string} type         allowlisted event type (api/analytics.js)
 * @param {object} payload      behaviour/metadata only — never plan content
 */
export function enqueue(tenant, type, payload) {
  try {
    if (onLocalhost()) return;
    listen();
    warmToken();
    _queue.push({ event: { tenant, type, payload: payload || {} }, tries: 0 });
    trim();
    if (_queue.length >= FLUSH_AT && !_tearingDown) {
      flush();
      return;
    }
    startTimer();
  } catch {}
}

/** Current queue depth. Exposed for tests and for debugging a stuck queue. */
export function queueDepth() {
  return _queue.length;
}

/** Test-only: drop all queued events and timers so cases cannot leak state. */
export function resetQueue() {
  stopTimer();
  _queue = [];
  _inFlight = false;
  _inFlightBatch = null;
  _listening = false;
  _token = null;
  _tokenPending = false;
  _beforeTeardown = null;
  _tearingDown = false;
}

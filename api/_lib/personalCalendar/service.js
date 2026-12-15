// The personal-calendar flows behind /api/personal-calendar (integrations spec
// §I3.3): connect, refresh (explicit and lazy), status. Composition only —
// URL checks and the GET live in fetch.js, matching in match.js, SQL in
// store.js. Refreshes happen only while the student uses Vetta (F5): on
// connect, on "refresh", and on a status read whose last success is older than
// 6 h. There is no background fetch.
//
// The plaintext URL exists only inside connect() and refreshNow(): it is
// sealed before it is stored, opened right before the GET, and never logged,
// returned or put into an error.

import { IcsError } from "../../../src/lib/timetable/icsParse.js";
import { sha256Hex } from "../bearerToken.js";
import { currentKeyVersion, open, SecretBoxError, seal } from "../secretBox.js";
import { feedEvents } from "./events.js";
import { checkFeedUrl, FeedError, fetchFeed, fingerprintUrl, personalCalendarConfig } from "./fetch.js";
import { buildMatcher } from "./match.js";
import * as store from "./store.js";

const PURPOSE = "PERSONAL_FEED";
// Stored last_error codes for a link that cannot be opened: the student reconnects.
const UNOPENABLE = new Set(["auth_failed", "bad_format"]);
const DAY_MS = 86_400_000;
export const LAZY_REFRESH_MS = 6 * 3600 * 1000;
export const LAZY_BUDGET_MS = 10_000;

function sealUrl(url, tenantId, userId, env) {
  try {
    const keyVersion = currentKeyVersion(PURPOSE, env);
    const sealed = seal(url, { purpose: PURPOSE, aad: store.personalFeedAad(tenantId, userId), env });
    return { sealed, keyVersion };
  } catch (err) {
    if (err instanceof SecretBoxError) throw new FeedError("key_missing");
    throw err;
  }
}

// Opening a stored link fails for different reasons, and only one is the
// server's: a missing key (key_missing — an operator problem, the row is left
// alone) versus a row that cannot be opened with the key we have (auth_failed:
// copied, re-keyed or tampered; bad_format: not a sealed value at all — the
// student has to paste the link again).
function openUrl(sealed, tenantId, userId, env) {
  try {
    return open(sealed, { purpose: PURPOSE, aad: store.personalFeedAad(tenantId, userId), env });
  } catch (err) {
    if (err instanceof SecretBoxError) throw new FeedError(err.code);
    throw err;
  }
}

async function matcherFor(db, tenantId, events) {
  const lvIds = [...new Set(events.flatMap((e) => e.refs.lvIds))].slice(0, 1000);
  const [courses, offerings] = await Promise.all([
    store.tenantCourseNames(db, tenantId),
    store.offeringCodes(db, tenantId, lvIds),
  ]);
  return buildMatcher({ courses, offerings });
}

function toRows(events, match) {
  return events.map((e) => {
    const m = match(e);
    return {
      uidHash: sha256Hex(e.key),
      startsAt: e.startsAt,
      endsAt: e.endsAt,
      allDay: e.allDay,
      title: e.title,
      location: e.location,
      status: e.status,
      kind: e.kind,
      courseCode: m?.courseCode ?? null,
      matchKind: m?.matchKind ?? null,
    };
  });
}

const feedCode = (err) => (err instanceof FeedError || err instanceof IcsError ? err.code : null);

/** GET → parse → match → store for a source. → { status: "ok", eventCount, matched } or { status: "error", error }. */
export async function refreshNow(db, { tenant, source, url, send, now = Date.now() }) {
  const cfg = personalCalendarConfig(tenant);
  try {
    if (!cfg?.hosts.includes(source.host)) throw new FeedError("host_refused");
    const res = await fetchFeed(url, { hosts: cfg.hosts, etag: source.etag, lastModified: source.lastModified, send });
    if (res.notModified) {
      const eventCount = await store.markNotModified(db, source);
      if (eventCount === null) return { status: "superseded" };
      return { status: "ok", eventCount, matched: null };
    }
    const window = { windowStart: new Date(now - 180 * DAY_MS), windowEnd: new Date(now + 365 * DAY_MS) };
    const events = feedEvents(res.body, { maxEvents: cfg.maxEvents, ...window });
    const rows = toRows(events, await matcherFor(db, tenant.id, events));
    const eventCount = await store.saveEvents(db, source, rows, { etag: res.etag, lastModified: res.lastModified });
    // Another link was pasted (or the source disconnected) while this one was fetching: its result is not wanted.
    if (eventCount === null) return { status: "superseded" };
    return { status: "ok", eventCount, matched: new Set(rows.map((r) => r.courseCode).filter(Boolean)).size };
  } catch (err) {
    const code = feedCode(err);
    if (!code || code === "key_missing") throw err;
    await store.markError(db, source, code);
    return { status: "error", error: code };
  }
}

/**
 * A pasted link → validated, sealed, stored (replacing any earlier one) and
 * fetched. Throws FeedError invalid_url / host_refused / key_missing before
 * anything is stored.
 */
export async function connect(db, { tenant, user, rawUrl, env = process.env, send }) {
  const cfg = personalCalendarConfig(tenant);
  const { url, host } = checkFeedUrl(rawUrl, cfg?.hosts || []);
  const fingerprint = fingerprintUrl(url, env);
  const { sealed, keyVersion } = sealUrl(url, tenant.id, user.id, env);
  const source = await store.upsertSource(db, {
    tenantId: tenant.id,
    userId: user.id,
    sealed,
    keyVersion,
    fingerprint,
    host,
  });
  return refreshNow(db, { tenant, source, url, send });
}

/** Re-fetch when the last fetch is older than 15 min; else the stored state. → the source row after, or null. */
export async function refresh(db, { tenant, user, env = process.env, send }) {
  const claimed = await store.claimRefresh(db, tenant.id, user.id);
  if (claimed) {
    const sealed = await store.readSealedUrl(db, tenant.id, user.id);
    // Disconnected between the claim and the read: nothing left to refresh.
    if (sealed == null) return store.readSource(db, tenant.id, user.id);
    try {
      await refreshNow(db, { tenant, source: claimed, url: openUrl(sealed, tenant.id, user.id, env), send });
    } catch (err) {
      if (!(err instanceof FeedError) || !UNOPENABLE.has(err.code)) throw err;
      await store.markError(db, claimed, err.code);
    }
  }
  return store.readSource(db, tenant.id, user.id);
}

const isStale = (source, now) =>
  !source.lastSuccessAt || now - new Date(source.lastSuccessAt).getTime() > LAZY_REFRESH_MS;

/**
 * Status read with the lazy refresh: a last success older than 6 h triggers a
 * fetch inside this request, given LAZY_BUDGET_MS; past that (or on failure)
 * the cached data is served with stale: true.
 */
export async function status(db, { tenant, user, env = process.env, send, now = Date.now() }) {
  let source = await store.touchSource(db, tenant.id, user.id);
  if (!source) return { connected: false };
  if (isStale(source, now)) {
    let timer;
    const budget = new Promise((resolve) => {
      timer = setTimeout(() => resolve(null), LAZY_BUDGET_MS);
    });
    const work = refresh(db, { tenant, user, env, send }).catch((err) => {
      // Never the message (a driver error can quote bound values): the code or name only.
      console.error("[personal-calendar] lazy refresh failed:", err?.code || err?.name || "Error");
      return null;
    });
    source = (await Promise.race([work, budget])) || source;
    clearTimeout(timer);
  }
  return statusOut(source, now);
}

/** The only shape a source leaves the server in: no URL, fingerprint or ciphertext. */
export function statusOut(source, now = Date.now()) {
  return {
    connected: true,
    host: source.host,
    status: source.status,
    lastSuccessAt: source.lastSuccessAt,
    lastError: source.lastError,
    eventCount: source.eventCount,
    stale: isStale(source, now),
  };
}

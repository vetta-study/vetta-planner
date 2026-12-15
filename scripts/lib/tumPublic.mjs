// Shared client for TUM's PUBLIC, no-login sources. Read-only: GET only, one
// request per 1.5 s, identified by User-Agent, and only the two hosts below -
// get() throws on any other host before a request is made, and follows a
// redirect only to one of those hosts (manually, never by fetch). Never logs in.
// Used by scripts/tum-timetable-fetch.mjs; the archive importer shares it.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ALLOWED_HOSTS, NAT, PAUSE_MS, TUMONLINE } from "../../api/_lib/integrations/providers/campusonline/ee.js";

// Defined once, in the connector's ee.js (the public transport reads the same endpoints).
export { ALLOWED_HOSTS, NAT, PAUSE_MS, TUMONLINE };
export const HEADERS = {
  Accept: "application/json",
  "Accept-Language": "en",
  "User-Agent": "vetta.study timetable research (contact contact@example.com)",
};

const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function assertAllowedUrl(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    throw new Error(`tumPublic: not a URL: ${url}`);
  }
  if (u.protocol !== "https:" || !ALLOWED_HOSTS.includes(u.hostname)) {
    throw new Error(`tumPublic: host not allowed: ${u.protocol}//${u.hostname}`);
  }
}

// `fetchImpl` and `sleep` are injectable so tests never touch a network or a clock.
const MAX_REDIRECTS = 5;

// An unread body keeps its connection busy; release it before moving on.
async function discard(r) {
  try {
    await r.body?.cancel?.();
  } catch {
    // Already consumed or closed: nothing to release.
  }
}

// One GET with redirects followed by hand: each Location is resolved against the
// current URL and must pass assertAllowedUrl, so a redirect can never reach
// another host (fetch would otherwise follow up to 20 hops anywhere). Every hop is
// a request, so every hop is followed by the 1.5 s pause. An unparseable Location
// is a hard stop like a foreign host.
async function fetchAllowed(fetchImpl, sleep, url) {
  let current = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const r = await fetchImpl(current, { headers: HEADERS, redirect: "manual" });
    await sleep(PAUSE_MS);
    const location = r.status >= 300 && r.status < 400 ? r.headers?.get?.("location") : null;
    if (!location) return r;
    await discard(r);
    try {
      current = new URL(location, current).href;
    } catch {
      throw new Error(`tumPublic: not a URL: redirect Location ${location}`);
    }
    assertAllowedUrl(current);
  }
  throw new Error(`tumPublic: too many redirects from ${url}`);
}

export function createClient({ fetchImpl = (...a) => fetch(...a), sleep = defaultSleep } = {}) {
  async function get(url) {
    assertAllowedUrl(url);
    for (let i = 0; i < 3; i++) {
      try {
        const r = await fetchAllowed(fetchImpl, sleep, url);
        if (r.ok) return await r.json();
        await discard(r);
        if (r.status === 404) return null;
      } catch (e) {
        // A redirect off the allowlist is a hard stop, never a retry.
        if (/host not allowed|not a URL/.test(e?.message)) throw e;
      }
      await sleep(5000 * (i + 1));
    }
    throw new Error(`failed ${url}`);
  }
  return { get };
}

// JSON cache in one directory, so an interrupted run resumes.
export function createCache(dir) {
  const path = (name) => join(dir, name);
  return {
    dir,
    ensure: () => mkdirSync(dir, { recursive: true }),
    load: (name, fallback) => (existsSync(path(name)) ? JSON.parse(readFileSync(path(name), "utf8")) : fallback),
    save: (name, data) => writeFileSync(path(name), JSON.stringify(data)),
  };
}

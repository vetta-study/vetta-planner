// Clerk chunk-load errors that only mean "the page was leaving".
//
// clerk-js (served from clerk.vetta.study/npm/@clerk/clerk-js@5.x) lazy-loads
// its own UI chunks — 344 "framework", 1192 "vendors", 9573 "ui-common" — in
// the background right after it boots, and does not catch the rejection. When
// the page navigates away while those are in flight (the signed-out redirect
// to sign-in on / and /tum, our own stale-chunk reload after a deploy, the
// user closing or reloading the tab) the browser aborts the script and webpack
// rejects with "Loading chunk N failed". On 2026-10-08 that was ~60 rows in
// client_crash / Sentry, none of them a broken page.
//
// Only that case is dropped. A Clerk chunk failing while the page stays put is
// still reported: a CSP or Clerk-domain regression (the 2026-09-11 outages)
// looks exactly like this and must never go quiet.

import { isReloadPending } from "./staleChunkReload.js";

const CLERK_JS_PATH = "/npm/@clerk/clerk-js@";
const CHUNK_FAILED = /Loading chunk \S+ failed/;
// beforeunload also fires for downloads and cancelled navigations, where the
// page then stays alive. Clear the flag afterwards so a later, real failure
// is not swallowed.
const UNLOAD_FLAG_TTL_MS = 5_000;

let _unloading = false;
let _clearTimer = null;

export function isPageUnloading() {
  return _unloading;
}

function markUnloading(setTimer) {
  _unloading = true;
  if (_clearTimer) clearTimeout(_clearTimer);
  _clearTimer = setTimer(() => {
    _unloading = false;
    _clearTimer = null;
  }, UNLOAD_FLAG_TTL_MS);
}

export function installUnloadTracker(target = window, { setTimer = setTimeout } = {}) {
  target.addEventListener("beforeunload", () => markUnloading(setTimer));
  target.addEventListener("pagehide", () => markUnloading(setTimer));
  // Back/forward cache restore: the page is alive again.
  target.addEventListener("pageshow", () => {
    _unloading = false;
  });
}

export function isClerkChunkLoadError(err) {
  if (!err || typeof err !== "object") return false;
  const message = String(err.message || "");
  const looksLikeChunk = err.name === "ChunkLoadError" || CHUNK_FAILED.test(message);
  if (!looksLikeChunk) return false;
  return String(err.request || "").includes(CLERK_JS_PATH) || message.includes(CLERK_JS_PATH);
}

// True when the error is a Clerk chunk the browser abandoned because the page
// was navigating away — not worth a crash report.
export function isNavigationAbortNoise(err) {
  return isClerkChunkLoadError(err) && (_unloading || isReloadPending());
}

export function _resetForTests() {
  _unloading = false;
  if (_clearTimer) clearTimeout(_clearTimer);
  _clearTimer = null;
}

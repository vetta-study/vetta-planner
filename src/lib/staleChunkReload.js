// Stale-chunk recovery after a deploy.
//
// Every deploy renames the hashed files under /assets/. A tab opened on the
// previous build still points at the old names, so the first lazy import it
// needs (a modal, a page) 404s and React shows the crash screen — Sentry
// JAVASCRIPT-REACT-T, 2026-10-08, ExportGateModal-*.js right after a deploy.
// Vite's preload helper fires `vite:preloadError` for exactly this case; a
// single reload fetches the new index.html and the new chunk names.
//
// The sessionStorage timestamp is the loop guard: if the chunk is genuinely
// broken (not just stale), the reloaded page fails again within the window
// and we let the error through instead of reloading forever. No storage
// (private mode, blocked) means no guard, so we do not reload at all.

const RELOAD_KEY = "vetta.staleChunkReloadAt";
const RELOAD_WINDOW_MS = 60_000;

let _reloadPending = false;

export function isReloadPending() {
  return _reloadPending;
}

function defaultStorage() {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

// Returns true when it triggered a reload, false when the guard refused.
export function reloadOnceForStaleChunk({
  storage = defaultStorage(),
  now = Date.now(),
  reload = () => window.location.reload(),
} = {}) {
  if (_reloadPending) return true;
  if (!storage) return false;
  try {
    const last = Number(storage.getItem(RELOAD_KEY));
    if (last && now - last < RELOAD_WINDOW_MS) return false;
    storage.setItem(RELOAD_KEY, String(now));
  } catch {
    return false;
  }
  _reloadPending = true;
  reload();
  return true;
}

export function installStaleChunkReload(target = window, options) {
  target.addEventListener("vite:preloadError", () => {
    // Not preventDefault(): if the guard refuses, the original error must
    // still reach the ErrorBoundary and Sentry.
    reloadOnceForStaleChunk(options);
  });
}

export function _resetForTests() {
  _reloadPending = false;
}

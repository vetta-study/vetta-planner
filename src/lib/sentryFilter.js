// Decides whether a Sentry event is browser/extension noise rather than a bug
// in our code. Pure, so it can be tested without loading @sentry/react.
//
// Our CSP forbids inline scripts and eval, so a stack whose every frame sits
// in the HTML document itself (`/tum:189:70`) or in an extension was injected
// by the browser or an add-on — JAVASCRIPT-REACT-S ("Maximum call stack size
// exceeded" on Chrome iOS) was exactly that. Anything with a frame in our
// `/assets/` bundle, or with no stack at all (captureError from our own
// handlers, chunk-load failures), is kept.

const EXTENSION_SCHEME = /^(chrome|moz|safari(-web)?|ms-browser)-extension:\/\//i;
const CHUNK_LOAD = /dynamically imported module|Importing a module script failed|ChunkLoadError|Loading chunk/i;
const THIRD_PARTY_MESSAGE = /window\.ethereum|ethereum\.selectedAddress/i;
// Cross-origin script failure: the browser hides everything, nothing to act on.
const SCRIPT_ERROR = /^Script error\.?$/i;

function framesOf(event) {
  const values = event?.exception?.values || [];
  return values.flatMap((v) => v?.stacktrace?.frames || []);
}

function messageOf(event) {
  const first = event?.exception?.values?.[0];
  return String(first?.value || event?.message || "").trim();
}

// "/tum", "https://www.vetta.study/tudelft/browse", "/index.html": a page, not a script file.
function isHtmlDocument(filename) {
  let path = filename;
  try {
    path = new URL(filename, "https://x.invalid").pathname;
  } catch (_) {}
  const last = path.split("/").pop() || "";
  return /\.html?$/i.test(last) || !/\.[a-z0-9]+$/i.test(last);
}

const isOwnBundle = (filename) => filename.includes("/assets/");
const isForeign = (filename) => EXTENSION_SCHEME.test(filename) || isHtmlDocument(filename);

/** True when the event should be dropped before it reaches Sentry. */
export function isBrowserNoise(event) {
  const filenames = framesOf(event)
    .map((f) => f?.filename || f?.abs_path || "")
    .filter((f) => f && f !== "<anonymous>" && f !== "[native code]");
  if (filenames.some(isOwnBundle)) return false;

  const message = messageOf(event);
  if (CHUNK_LOAD.test(message)) return false;
  if (THIRD_PARTY_MESSAGE.test(message) || SCRIPT_ERROR.test(message)) return true;

  // No usable stack: could be our own captureException — keep it.
  if (filenames.length === 0) return false;
  return filenames.every(isForeign);
}

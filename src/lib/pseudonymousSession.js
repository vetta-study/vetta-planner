// ID accounts — the browser-only half: "Keep me signed in" unticked, the
// device clean-up on sign-out, and reading the server's ID-account refusal.
// Spec: docs/plans/2026-09-23-pseudonymous-pilot-accounts.md S6.
//
// Shared definitions (the key storage prefix, PSEUDONYMOUS_SLUGS, the email
// test) stay in ./pseudonymous.js, which api/ also imports; nothing here is
// ever loaded server-side.
//
// Nothing in this file runs for a TUM or TU Delft student: every entry point
// is reached only for an @anon.vetta.study account, a pilot slug, or the
// server's pseudonymous_tenant 403, none of which a normal account produces.

import { forgetPlannerData } from "./plannerStorage.js";
import { forgetAllStoredKeys, isPseudonymousEmail, KEY_STORAGE_PREFIX, PSEUDONYMOUS_SLUGS } from "./pseudonymous.js";

const EPHEMERAL_PREFIX = "aePlanner.pseudoEphemeral.";
const ALIVE_COOKIE = "ae_pseudo_alive";

function store() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function keysWithPrefix(prefix) {
  const out = [];
  try {
    const s = store();
    if (!s) return out;
    for (let i = 0; i < s.length; i++) {
      const k = s.key(i);
      if (typeof k === "string" && k.startsWith(prefix)) out.push(k);
    }
  } catch {
    /* storage unreachable: nothing to find */
  }
  return out;
}

function hasAliveCookie() {
  try {
    return document.cookie.split(";").some((c) => c.trim().startsWith(`${ALIVE_COOKIE}=`));
  } catch {
    return false;
  }
}

/**
 * "Keep me signed in" unticked: a marker in storage plus a session cookie (no
 * Expires). A browser that drops session cookies at restart loses the cookie
 * but keeps the marker, and the route guard signs that student out.
 */
export function markEphemeral(slug) {
  try {
    store()?.setItem(EPHEMERAL_PREFIX + slug, "1");
  } catch {
    /* storage blocked: the session simply lasts as long as Clerk's */
  }
  try {
    // biome-ignore lint/suspicious/noDocumentCookie: a session cookie (no Expires) is the whole mechanism; the Cookie Store API is not in every browser students use.
    document.cookie = `${ALIVE_COOKIE}=1; Path=/; SameSite=Lax`;
  } catch {
    /* no cookie jar */
  }
}

/** Box ticked on a later sign-in: this device stops being ephemeral. */
export function clearEphemeral(slug) {
  try {
    store()?.removeItem(EPHEMERAL_PREFIX + slug);
  } catch {
    /* nothing to clear */
  }
}

/** True when the student unticked the box and the browser has since restarted. */
export function isEphemeralSessionOver(slug) {
  let marked = false;
  try {
    marked = store()?.getItem(EPHEMERAL_PREFIX + slug) === "1";
  } catch {
    return false;
  }
  return marked && !hasAliveCookie();
}

/** Forget every stored key, every ephemeral marker, the session cookie and the planner data. */
function forgetPseudonymousDevice() {
  forgetAllStoredKeys();
  forgetPlannerData();
  for (const k of keysWithPrefix(EPHEMERAL_PREFIX)) {
    try {
      store()?.removeItem(k);
    } catch {
      /* best effort */
    }
  }
  try {
    // biome-ignore lint/suspicious/noDocumentCookie: clears the session cookie set above.
    document.cookie = `${ALIVE_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax`;
  } catch {
    /* no cookie jar */
  }
}

/**
 * Clean the device, then sign out straight to `redirectUrl`. No reload after
 * it: ClerkProvider's afterSignOutUrl="/" lands on tudelft, and a reload
 * racing the redirect can put the student back on the planner.
 */
export function signOutIdAccount(redirectUrl) {
  forgetPseudonymousDevice();
  return window.Clerk?.signOut?.({ redirectUrl });
}

/** The pilot slug this browser belongs to: a stored key names it, else a lone listed slug. */
export function findOwnPseudonymousSlug() {
  const fromKey = keysWithPrefix(KEY_STORAGE_PREFIX)
    .map((k) => k.slice(KEY_STORAGE_PREFIX.length))
    .find((s) => /^[a-z0-9-]+$/.test(s));
  if (fromKey) return fromKey;
  return PSEUDONYMOUS_SLUGS.length === 1 ? PSEUDONYMOUS_SLUGS[0] : null;
}

/** The server's ID-account refusal (api/_lib/studentContext.js), as apiFetch surfaces it. */
export function isPseudonymousTenantBlock(err) {
  return err?.status === 403 && err?.message === "pseudonymous_tenant";
}

/** Worked out on the client: an ID account is on the wrong tenant; anyone else must join. */
export function pseudoBlockReason(email) {
  return isPseudonymousEmail(email) ? "wrong_tenant" : "join_required";
}

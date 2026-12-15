// ID accounts (no name, no email) — the single owner of every definition the
// browser and the server share. Spec: docs/plans/2026-09-23-pseudonymous-pilot-accounts.md S2.
//
// Pure and dependency-free on purpose: api/ imports it (the same pattern as
// api/analytics.js and api/plans.js importing src/lib modules), so it must
// never pull in node:crypto or anything browser-only at module load. The
// Node-only parts (key generation, hashing, the DB helper) live in
// api/_lib/pseudonymous.js.
//
// Wording rule: these are "ID accounts" or "accounts without name or email",
// never "anonymous". The data is pseudonymous, which is still personal data.

export const PSEUDONYMOUS_EMAIL_DOMAIN = "anon.vetta.study";

// Client-side list of ID-account tenants, like MIST_SLUGS in src/lib/tenant.js.
// It lets the route guard send a signed-out visitor to /<slug>/join without a
// network call. The server flag (featureFlags.pseudonymousStudents) is the
// only authority: api/pseudonymous.js answers 404 unless the tenant is
// flagged, whatever this list says. The pilot runbook
// (docs/ops/pseudonymous-pilot-runbook.md) added the IDE pilot at go-live, 2026-09-26.
export const PSEUDONYMOUS_SLUGS = ["tudelft-ide"];

// Crockford base32: no I, L, O or U, so a key read aloud or retyped from paper
// cannot be misread. normalizeSecret folds the look-alikes back.
export const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export const KEY_LENGTH = 20; // 100 bits
export const CODE_LENGTH = 10; // 50 bits
export const KEY_STORAGE_PREFIX = "aePlanner.pseudoKey.";

const DOMAIN_SUFFIX = `@${PSEUDONYMOUS_EMAIL_DOMAIN}`;

export function isPseudonymousEmail(email) {
  return typeof email === "string" && email.toLowerCase().endsWith(DOMAIN_SUFFIX);
}

/** "s-7kq4m9xp@anon.vetta.study" -> "s-7kq4m9xp"; null for any other address. */
export function pseudonymLabel(email) {
  if (!isPseudonymousEmail(email)) return null;
  return email.slice(0, email.length - DOMAIN_SUFFIX.length);
}

export function isPseudonymousTenant(tenant) {
  return tenant?.featureFlags?.pseudonymousStudents === true;
}

export function isPseudonymousSlug(slug) {
  return PSEUDONYMOUS_SLUGS.includes(slug);
}

/**
 * Canonical form of a typed key or cohort code: uppercase, look-alikes folded
 * (I, L -> 1; O -> 0), every other non-alphanumeric dropped. Returns null when
 * the result is the wrong length or holds a U (the one letter Crockford drops
 * without a fold), so a malformed secret never reaches the hash lookup.
 */
export function normalizeSecret(input, length) {
  if (typeof input !== "string") return null;
  const folded = input
    .toUpperCase()
    .replace(/[IL]/g, "1")
    .replace(/O/g, "0")
    .replace(/[^0-9A-Z]/g, "");
  if (folded.includes("U") || folded.length !== length) return null;
  return folded;
}

/** Key: 4-character groups; code: 5-character groups; joined by "-". */
export function groupSecret(normalized) {
  if (typeof normalized !== "string") return null;
  const size = normalized.length === KEY_LENGTH ? 4 : normalized.length === CODE_LENGTH ? 5 : 0;
  if (!size) return normalized;
  const groups = [];
  for (let i = 0; i < normalized.length; i += size) groups.push(normalized.slice(i, i + size));
  return groups.join("-");
}

// Every storage access is wrapped: private windows, blocked site data and
// Safari's storage cap all throw or come back empty, and a missing stored key
// only means the student types it.
function storageOrNull() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export function readStoredKey(slug) {
  try {
    const value = storageOrNull()?.getItem(KEY_STORAGE_PREFIX + slug);
    return normalizeSecret(value, KEY_LENGTH) ? value : null;
  } catch {
    return null;
  }
}

export function writeStoredKey(slug, groupedKey) {
  try {
    const store = storageOrNull();
    if (!store) return false;
    store.setItem(KEY_STORAGE_PREFIX + slug, groupedKey);
    return true;
  } catch {
    return false;
  }
}

export function forgetAllStoredKeys() {
  try {
    const store = storageOrNull();
    if (!store) return;
    const doomed = [];
    for (let i = 0; i < store.length; i++) {
      const k = store.key(i);
      if (typeof k === "string" && k.startsWith(KEY_STORAGE_PREFIX)) doomed.push(k);
    }
    for (const k of doomed) store.removeItem(k);
  } catch {
    /* nothing stored we can reach */
  }
}

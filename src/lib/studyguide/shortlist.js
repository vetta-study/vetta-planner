// Device-local shortlist (06-spec S-17; a server copy is v2, D13). One key per
// tenant. Every storage access is in try/catch: private windows, blocked site
// data and quota errors throw, and the shortlist must keep working in memory
// with a visible "Not saved on this device" instead of breaking the page.

const CODE_RE = /^[A-Za-z0-9._-]{2,64}$/;
export const SHORTLIST_MAX = 20;

export function shortlistKey(slug) {
  return `aePlanner.shortlist.${slug}`;
}

/** @returns {{ codes: string[], persisted: boolean }} */
export function readShortlist(slug, storage = globalThis.localStorage) {
  try {
    const raw = storage?.getItem(shortlistKey(slug));
    const parsed = raw ? JSON.parse(raw) : [];
    const codes = Array.isArray(parsed) ? parsed.filter((c) => typeof c === "string" && CODE_RE.test(c)) : [];
    return { codes: [...new Set(codes)].slice(0, SHORTLIST_MAX), persisted: !!storage };
  } catch {
    return { codes: [], persisted: false };
  }
}

/** @returns {boolean} whether the write reached storage */
export function writeShortlist(slug, codes, storage = globalThis.localStorage) {
  try {
    if (!storage) return false;
    storage.setItem(shortlistKey(slug), JSON.stringify(codes.slice(0, SHORTLIST_MAX)));
    return true;
  } catch {
    return false;
  }
}

export function toggleCode(codes, code) {
  if (!CODE_RE.test(code || "")) return codes;
  if (codes.includes(code)) return codes.filter((c) => c !== code);
  return codes.length >= SHORTLIST_MAX ? codes : [...codes, code];
}

/** Splits a shortlist into codes still in the catalogue and stale ones. */
export function partitionShortlist(codes, rowsByCode) {
  const live = [];
  const stale = [];
  for (const c of codes) (rowsByCode.has(c) ? live : stale).push(c);
  return { live, stale };
}

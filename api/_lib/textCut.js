// Text that reaches Postgres must be well-formed UTF-16: a lone surrogate
// becomes an invalid `\udXXX` escape in a jsonb parameter (Postgres refuses
// it, failing the whole batch) and has no UTF-8 encoding for a text column.
// Existing caps keep their UTF-16 unit length (cutUnits: stored data and
// content hashes must not move) and only never split a pair; new caps may cut
// on code points (cutCodePoints). Any lone surrogate already in the text
// becomes U+FFFD.

const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

/** `s` with every lone surrogate replaced by U+FFFD (String#toWellFormed where
 * the runtime has it — Node >= 20 — else the same by regex). */
export function wellFormed(s) {
  if (typeof s !== "string") return s;
  return typeof s.toWellFormed === "function" ? s.toWellFormed() : s.replace(LONE_SURROGATE, "�");
}

/** The first `max` code points of `s`, well-formed. */
export function cutCodePoints(s, max) {
  const str = wellFormed(String(s));
  // UTF-16 length >= code points, so a string this short needs no cut.
  if (str.length <= max) return str;
  return Array.from(str.slice(0, max * 2))
    .slice(0, max)
    .join("");
}

/** `s.slice(0, max)` — the same UTF-16 unit cap, so well-formed text cuts
 * exactly as before — except that a surrogate pair the cut would split loses
 * its high half instead of leaving it alone; well-formed. */
export function cutUnits(s, max) {
  const str = wellFormed(String(s));
  if (str.length <= max) return str;
  const cut = str.slice(0, max);
  const last = cut.charCodeAt(cut.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
}

/** A copy of a JSON-like value with wellFormed applied to every string in it,
 * object keys included. */
export function wellFormedDeep(value) {
  if (typeof value === "string") return wellFormed(value);
  if (Array.isArray(value)) return value.map(wellFormedDeep);
  if (value && typeof value === "object" && !(value instanceof Date)) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [wellFormed(k), wellFormedDeep(v)]));
  }
  return value;
}

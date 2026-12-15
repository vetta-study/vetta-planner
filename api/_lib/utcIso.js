// Most timestamp columns are `timestamp without time zone` holding UTC
// wall-clock values (db/schema.js). drizzle's db.select() turns them into
// Dates correctly, but raw db.execute(sql`...`) hands back the bare string
// ("2026-10-09 07:29:29.35"), which a browser parses as LOCAL time — an
// incident looks 2h older in Italy. Anything from db.execute that reaches the
// browser goes through utcIso() first.

const HAS_ZONE = /(?:Z|[+-]\d{2}(?::?\d{2})?)$/i;

/**
 * Normalise a DB timestamp to an ISO-8601 UTC string ending in "Z".
 * Naive strings are read as UTC; Dates and zoned strings keep their instant.
 * null/undefined/"" → null. Anything unparseable is returned unchanged, so a
 * surprise format degrades to today's behaviour instead of vanishing.
 * @param {unknown} v
 * @returns {string | null | unknown}
 */
export function utcIso(v) {
  if (v == null || v === "") return null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString();
  if (typeof v !== "string") return v;
  let s = v.trim().replace(" ", "T");
  // Date-only ("2026-10-09"): its trailing "-09" would read as an offset.
  if (!s.includes("T")) s = `${s}T00:00:00`;
  if (HAS_ZONE.test(s.slice(s.indexOf("T")))) {
    // Postgres prints "+00" / "+0530"; Date.parse wants "+00:00" / "+05:30".
    s = s.replace(/([+-]\d{2})(\d{2})?$/, (_, h, m) => `${h}:${m ?? "00"}`);
  } else {
    s = `${s}Z`;
  }
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? v : d.toISOString();
}

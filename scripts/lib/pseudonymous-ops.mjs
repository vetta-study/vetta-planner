// Shared helpers for the ID-account ops scripts (scripts/cohort-codes.mjs,
// scripts/pilot-cohort-report.mjs). Pure except the DB accessors at the end,
// which take the db as a parameter so the scripts' tests can pass a fake.

import { isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import { toRows } from "../../api/_lib/admin/shared.js";

export const REPO_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
export const PILOT_TIME_ZONE = "Europe/Amsterdam";

/** True when `target` resolves to `dir` itself or anything under it. */
export function isInsideDir(target, dir = REPO_ROOT) {
  const fold = (p) => (process.platform === "win32" ? p.toLowerCase() : p);
  const rel = relative(fold(resolve(dir)), fold(resolve(target)));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/** "YYYY-MM-DD" that names a real calendar day. */
export function isValidDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

// Minutes the zone is ahead of UTC at a given instant.
function zoneOffsetMinutes(utcMs, timeZone) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(utcMs));
  const p = Object.fromEntries(parts.map((x) => [x.type, x.value]));
  const wallAsUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return Math.round((wallAsUtc - utcMs) / 60000);
}

/**
 * The instant a code dated `YYYY-MM-DD` stops working: the end of that day in
 * Europe/Amsterdam, i.e. the next day's 00:00 there, as a UTC Date. The
 * claim's `expires_at > now()` makes that bound exclusive. Two passes settle
 * the DST-transition days.
 */
export function amsterdamEndOfDayUtc(dateStr) {
  const [y, m, d] = dateStr.split("-").map(Number);
  const wall = Date.UTC(y, m - 1, d + 1, 0, 0, 0);
  let utc = wall - zoneOffsetMinutes(wall, PILOT_TIME_ZONE) * 60000;
  utc = wall - zoneOffsetMinutes(utc, PILOT_TIME_ZONE) * 60000;
  return new Date(utc);
}

/** Date -> "YYYY-MM-DD HH:MM:SS" (UTC wall clock) for a `timestamp without time zone`. */
export function toUtcTimestampText(date) {
  return date
    .toISOString()
    .replace("T", " ")
    .replace(/\.\d{3}Z$/, "");
}

/** A `timestamp without time zone` read back (Date or text) -> Date, read as UTC. */
export function parseUtcTimestamp(value) {
  if (value == null) return null;
  if (value instanceof Date) return value;
  const text = String(value).trim().replace(" ", "T");
  return new Date(/[zZ]|[+-]\d{2}:?\d{2}$/.test(text) ? text : `${text}Z`);
}

// ── DB accessors ─────────────────────────────────────────────────────────────

export async function currentDatabase(db) {
  const res = await db.execute(sql`select current_database() as name`);
  return toRows(res)[0]?.name ?? null;
}

export async function tenantBySlug(db, slug) {
  const res = await db.execute(sql`
    select id, slug, feature_flags as "featureFlags" from tenants where slug = ${slug} limit 1
  `);
  return toRows(res)[0] || null;
}

// Date-only arithmetic on "YYYY-MM-DD" strings. Everything runs in UTC day
// numbers, so no timezone or DST change can move a date by a day. Times of
// day are kept separately as minutes after midnight (startMin/endMin).

const DAY_MS = 86400000;

// English weekday keys by isoWeekday (index 0 unused); callers pass them
// through t() for display.
export const WEEKDAYS = ["", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function toDayNumber(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  return Date.UTC(y, m - 1, d) / DAY_MS;
}

function fromDayNumber(n) {
  return new Date(n * DAY_MS).toISOString().slice(0, 10);
}

export function addDays(iso, k) {
  return fromDayNumber(toDayNumber(iso) + k);
}

// 1 = Monday ... 7 = Sunday.
export function isoWeekday(iso) {
  const w = new Date(toDayNumber(iso) * DAY_MS).getUTCDay();
  return w === 0 ? 7 : w;
}

export function mondayOf(iso) {
  return addDays(iso, 1 - isoWeekday(iso));
}

export function isIsoDate(s) {
  return typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && fromDayNumber(toDayNumber(s)) === s;
}

export function fmtMin(min) {
  return `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
}

// "10 Feb" (en) / "10. Feb." (de). Formatted in UTC, where the day number
// lives, so the device timezone can never shift the day.
export function fmtDayMonth(iso, locale) {
  const fmt = new Intl.DateTimeFormat(locale === "de" ? "de-DE" : "en-GB", {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
  return fmt.format(new Date(toDayNumber(iso) * DAY_MS));
}

// The local calendar date (the student's device), as "YYYY-MM-DD".
export function todayIso() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

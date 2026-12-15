// "09:30" <-> 570 minutes. Returns null for anything that is not HH:MM in 00:00..24:00.
export function parseHm(s) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || "").trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 24 || min > 59 || (h === 24 && min > 0)) return null;
  return h * 60 + min;
}
export { fmtMin as formatHm } from "../../lib/timetable/dates.js";

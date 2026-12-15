// TUM room codes as they appear in timetable_sessions.room / timetable_exams.room
// (docs/integrations/03-spec.md §I2b). The NavigaTUM id of a room is
// "<building>.<floor>.<room>", e.g. 5606.EG.011. Pure, shared by the NavigaTUM
// connector (input set) and the student timetable read (roomInfo lookup), so
// both agree on which free-text rooms are looked up.

const CODE = "\\d{4}\\.[A-Z0-9]{1,3}\\.[A-Z0-9.]*[A-Z0-9]";
const WHOLE = new RegExp(`^${CODE}$`);
const EMBEDDED = new RegExp(`(?<![A-Z0-9.])${CODE}(?![A-Z0-9.])`);

/**
 * The room code a free-text room names, or null. Trimmed and upper-cased; a
 * trailing "@<building>" suffix is dropped; a code inside longer text
 * ("Hörsaal MW 0001 (5606.EG.011)") is found. Text with no code → null.
 */
export function normaliseRoomCode(text) {
  if (typeof text !== "string") return null;
  const s = text
    .trim()
    .toUpperCase()
    .replace(/@[A-Z0-9.]*$/, "");
  if (WHOLE.test(s)) return s;
  return s.match(EMBEDDED)?.[0] ?? null;
}

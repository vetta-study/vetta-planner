// "Lecturer: …" line on a result row (06-spec §4.2): when the query's words
// appear in a lecturer's name, the row shows those names instead of a
// description snippet. Pure; accent- and case-insensitive.

function fold(s) {
  return (s || "").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
}

/** Lecturer names the query's words (3+ chars) appear in, joined; else null. */
export function lecturerMatchFor(row, query) {
  if (!query || !Array.isArray(row?.lecturers)) return null;
  const words = fold(query)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 3);
  if (!words.length) return null;
  const hits = row.lecturers.filter((name) => words.some((w) => fold(name).includes(w)));
  return hits.length ? hits.join(", ") : null;
}

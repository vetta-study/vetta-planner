// "Offered" on a course page (studyguide-next spec §8.2, S2): one row per
// offering in the coming terms — "{term} · {status} · Taught in {language} ·
// Lecturers: {names}" (names only). None → "No offering recorded for the
// coming terms." Rendered only when the server sent `offerings`. In a past
// year (S3) the rows are that year's, and an empty list says "Not offered in
// {year}." or, where no offering of the year is on record at all, "Offerings
// for {year} were not recorded."

import { t } from "../../lib/i18n.js";
import { LANGUAGE_LABELS } from "../../lib/studyguide/courseView.js";
import { OFFERING_STATUS_LABELS } from "../../lib/studyguide/programmeView.js";
import { blockHeadingStyle, blockListStyle } from "./CoursePartOf.jsx";

function offeringText(o) {
  const parts = [o.term?.label];
  if (OFFERING_STATUS_LABELS[o.status]) parts.push(t(OFFERING_STATUS_LABELS[o.status]));
  if (o.language) parts.push(t("Taught in {language}", { language: t(LANGUAGE_LABELS[o.language] || o.language) }));
  const names = Array.isArray(o.lecturers) ? o.lecturers : [];
  if (names.length) parts.push(`${t(names.length === 1 ? "Lecturer" : "Lecturers")}: ${names.join(", ")}`);
  return parts.filter(Boolean).join(" · ");
}

// The empty line: the coming terms (current year) or the year looked at (S3).
function emptyText(asOf) {
  if (!asOf || asOf.status === "current") return t("No offering recorded for the coming terms.");
  const key = asOf.coverage?.offerings ? "Not offered in {year}." : "Offerings for {year} were not recorded.";
  return t(key, { year: asOf.year });
}

export function CourseOfferings({ offerings, asOf = null }) {
  if (!Array.isArray(offerings)) return null;
  return (
    <section aria-labelledby="sg-offered" style={{ marginTop: 16 }}>
      <h2 id="sg-offered" style={blockHeadingStyle}>
        {t("Offered")}
      </h2>
      {offerings.length === 0 ? (
        <p style={{ ...blockListStyle, display: "block" }}>{emptyText(asOf)}</p>
      ) : (
        <ul style={blockListStyle}>
          {offerings.map((o) => (
            <li key={`${o.term?.academicYear}:${o.term?.slot}`}>{offeringText(o)}</li>
          ))}
        </ul>
      )}
    </section>
  );
}

// "Academic year 2026-27" on every guide page (06-spec §4.6, founder decision
// D5). A tenant can pin the year its catalogue describes with
// displayConfig.studyguide.academicYear ("2026-27"); otherwise the planner's
// clock rule applies.

import { academicYearLabel } from "../academicYear.js";

const YEAR_RE = /^\d{4}-\d{2}$/;

export function guideAcademicYear(displayConfig, now = new Date()) {
  const configured = displayConfig?.studyguide?.academicYear;
  if (typeof configured === "string" && YEAR_RE.test(configured)) return configured;
  return academicYearLabel(now, { short: true });
}

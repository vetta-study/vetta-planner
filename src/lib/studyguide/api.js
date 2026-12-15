// Client for /api/studyguide/* (06-spec §4.2). Always with the student's Clerk
// token: every guide route sits behind SignInGuard. HTTP failures become a
// small closed set of states the pages render.

import { apiFetch, getClerkToken, HTTPError } from "../apiFetch.js";

/** @returns {"session_expired"|"not_member"|"not_found"|"bad_year"|"too_many"|"error"} */
export function errorKind(err) {
  const status = err instanceof HTTPError ? err.status : 0;
  if (status === 401) return "session_expired";
  if (status === 403) return "not_member";
  if (status === 400 && err.message === "invalid_year") return "bad_year";
  if (status === 404) return "not_found";
  if (status === 429) return "too_many";
  return "error";
}

function get(action, params) {
  const qs = new URLSearchParams(params).toString();
  return apiFetch(`/api/studyguide/${action}?${qs}`, { getToken: getClerkToken });
}

export function fetchGuideIndex(slug) {
  return get("index", { tenant: slug });
}

// S3 (studyguide-next §6.3): `year` ("2025-26") only when the page asks for one.
// The server ignores it unless the tenant has studyguideYears on.
const yearParam = (year) => (year ? { year } : {});

export function fetchGuideCourse(slug, code, year) {
  return get("course", { tenant: slug, code, ...yearParam(year) });
}

export function fetchGuideTrack(slug, trackCode) {
  return get("track", { tenant: slug, trackCode });
}

// S2 (studyguide-next §6.2): 404 unless the tenant has studyguideProgrammes on.
export function fetchGuideProgramme(slug, programme, year) {
  return get("programme", { tenant: slug, programme, ...yearParam(year) });
}

export function fetchGuideRegulation(slug, programme, regulation, year) {
  return get("regulation", { tenant: slug, programme, regulation, ...yearParam(year) });
}

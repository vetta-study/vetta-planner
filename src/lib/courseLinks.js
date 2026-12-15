// Links from a course to its pages (moved out of PlanCard.jsx,
// docs/studyguide/06-spec.md §4.4). DetailsBox and the timetable's
// BlockDetailSheet render them, so there is one href rule for every surface.

import { isPublicVisitor } from "./publicPlanner.js";
import { getActiveTenantSlug } from "./tenant.js";
import { _hydratedDisplayConfig, _isTUDelft, _studyguide } from "./tenantFlags.js";

// The university's own page, in priority order:
//   1. an admin-added custom link (any tenant);
//   2. the tenant's `displayConfig.officialCourseUrl` template
//      ("https://…/{externalId}") filled with the course's external id — the
//      same key the guide API reads (api/_lib/studyguide/guideData.js), so the
//      whole TU Delft family gets a link without a slug check;
//   3. today's TU Delft fallback (by external id, else a code search).
// Null when none applies.
export function officialHref(course) {
  if (course.customLink) return course.customLink;
  const template = _hydratedDisplayConfig?.officialCourseUrl;
  if (typeof template === "string" && /^https:\/\//.test(template) && template.includes("{externalId}") && course.id) {
    return template.replace("{externalId}", encodeURIComponent(course.id));
  }
  if (!_isTUDelft) return null;
  return course.id
    ? `https://studyguide.tudelft.nl/courses/study-guide/educations/${course.id}`
    : `https://studyguide.tudelft.nl/courses/study-guide?q=${encodeURIComponent(course.code)}&lang=en`;
}

// The in-app study guide page for a course when the tenant has the guide on
// (featureFlags.studyguide), else null. `?from=planner` is what makes the
// guide show "Back to my plan". Null for a signed-out public-planner visitor:
// the guide stays behind sign-in, so the official page is the link instead.
export function guideCourseHref(course, { slug = getActiveTenantSlug(), studyguideOn = _studyguide } = {}) {
  if (!studyguideOn || isPublicVisitor() || !course?.code || !/^[a-z0-9-]+$/.test(slug || "")) return null;
  // A student-made course (CustomCourseDialog) has no catalogue row, so the
  // guide page would 404; studyGuideHref then falls back to its customLink.
  if (course.category === "custom") return null;
  return `/${slug}/guide/course/${encodeURIComponent(course.code)}?from=planner`;
}

// 06-spec §4.4: the guide page when the flag is on, else the official page.
export function studyGuideHref(course, opts) {
  return guideCourseHref(course, opts) ?? officialHref(course);
}

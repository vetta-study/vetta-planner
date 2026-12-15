// Absolute guide URLs. Relative links inside the /:tenant/guide/* splat
// resolve against the CURRENT sub-route ("course/X" from "courses" would land
// on /…/guide/courses/course/X), so every guide link is built absolute.

export function guideHref(slug, sub = "") {
  return `/${slug}/guide${sub ? `/${sub}` : ""}`;
}

export function courseHref(slug, code) {
  return guideHref(slug, `course/${encodeURIComponent(code)}`);
}

export function trackHref(slug, trackCode) {
  return guideHref(slug, `track/${encodeURIComponent(trackCode)}`);
}

export function programmeHref(slug, programme) {
  return guideHref(slug, `programme/${encodeURIComponent(programme)}`);
}

export function regulationHref(slug, programme, regulation) {
  return guideHref(slug, `programme/${encodeURIComponent(programme)}/regulation/${encodeURIComponent(regulation)}`);
}

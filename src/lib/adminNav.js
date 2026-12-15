// Admin console information architecture (docs/design/admin-redesign-plan-2026-09-29.md §4).
// Plain data + pure helpers, no React: AdminShell reads it for the rail and the
// section sub-tabs, src/adminRoutes.jsx reads it for the legacy redirects, and
// both stay testable without a router.

// Paths are relative to /admin/:slug. `tabs` render as the section's sub-tab
// strip; the longest matching tab path wins, so "students" (Cohort) is not
// active on "students/review/…".
export const ADMIN_SECTIONS = [
  { id: "overview", label: "Overview", path: "", icon: "overview" },
  {
    id: "students",
    label: "Students",
    path: "students",
    icon: "students",
    tabs: [
      { label: "Cohort", path: "students" },
      // The submit-for-review queue. Hidden (not disabled) on a tenant without
      // the workflow — featureFlags.hideSubmit — where it could only be empty.
      { label: "Review queue", path: "students/review", requiresSubmit: true },
      // The pacing-risk roster. Only for tenants with featureFlags.advisorRecovery.
      { label: "At risk", path: "students/at-risk", requiresFlag: "advisorRecovery" },
    ],
  },
  { id: "courses", label: "Courses", path: "courses", icon: "courses" },
  {
    id: "settings",
    label: "Settings",
    path: "settings",
    icon: "settings",
    dividerBefore: true,
    tabs: [
      { label: "People & access", path: "settings" },
      { label: "Course catalogue", path: "settings/catalogue" },
      { label: "Timetable", path: "settings/timetable" },
      // Connections to university systems (docs/integrations/03-spec.md §I1.6).
      { label: "Integrations", path: "settings/integrations", requiresFlag: "integrations" },
      { label: "Activity log", path: "settings/activity" },
    ],
  },
  // Platform-wide incident data (monitor-incidents) is owner-only server-side.
  { id: "health", label: "Health", path: "health", icon: "health", ownerOnly: true },
];

// Pre-2026-09-29 URLs → their new home. Bookmarks, emailed links and pages not
// yet migrated keep working. `/courses` is deliberately absent: it used to
// redirect to the catalogue and is now the Courses section itself.
export const ADMIN_LEGACY_REDIRECTS = [
  ["curriculum", "courses"],
  ["plans", "students/review"],
  ["plans/:planId", "students/review/:planId"],
  ["coordinator", "students"],
  ["users", "settings"],
  ["rate-limits", "settings"],
  ["courses-catalog", "settings/catalogue"],
  ["timetable", "settings/timetable"],
  ["activity", "settings/activity"],
];

export function adminPath(slug, sub) {
  return sub ? `/admin/${slug}/${sub}` : `/admin/${slug}`;
}

// "/admin/tum/students/review/p1" → "students/review/p1"; "" for the overview.
export function adminSubPath(pathname) {
  const segs = String(pathname || "")
    .split("/")
    .filter(Boolean);
  return segs[0] === "admin" ? segs.slice(2).join("/") : "";
}

const startsWithPath = (sub, path) => sub === path || sub.startsWith(`${path}/`);

export function adminSectionFor(sub) {
  if (!sub) return ADMIN_SECTIONS[0];
  return ADMIN_SECTIONS.find((s) => s.path && startsWithPath(sub, s.path)) || null;
}

export function visibleTabs(section, { hideSubmit, featureFlags } = {}) {
  return (section?.tabs || []).filter(
    (t) => !(t.requiresSubmit && hideSubmit) && !(t.requiresFlag && !featureFlags?.[t.requiresFlag])
  );
}

export function activeTabFor(tabs, sub) {
  let best = null;
  for (const t of tabs) {
    if (startsWithPath(sub, t.path) && (!best || t.path.length > best.path.length)) best = t;
  }
  return best;
}

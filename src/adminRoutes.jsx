// The /admin/:slug/* route table, split out of main.jsx so it can be tested
// without main.jsx's render-on-import. main.jsx nests the result under the
// unchanged <Route element={<AdminGuard />}>. Pages are passed in so the test
// can supply stubs instead of the lazy page modules.

import { Navigate, Route, useLocation, useParams } from "react-router-dom";
import { ADMIN_LEGACY_REDIRECTS } from "./lib/adminNav.js";

// Absolute target built from :slug (and any other params), never a "../x"
// relative string — relative Navigate resolves against the route hierarchy,
// which silently changes meaning when the route nesting does.
function LegacyAdminRedirect({ to }) {
  const params = useParams();
  const { search, hash } = useLocation();
  const sub = to.replace(/:(\w+)/g, (_, k) => encodeURIComponent(params[k] ?? ""));
  return <Navigate to={`/admin/${encodeURIComponent(params.slug)}/${sub}${search}${hash}`} replace />;
}

export function adminRoutes(pages) {
  const {
    Admin,
    AdminCohort,
    AdminAtRisk,
    AdminPlans,
    AdminPlanDetail,
    AdminCurriculum,
    AdminUsers,
    AdminCoursesCatalog,
    AdminTimetable,
    AdminIntegrations,
    AdminActivity,
    AdminHealth,
    AdminReport,
  } = pages;
  const pageRoutes = [
    ["", Admin],
    ["students", AdminCohort],
    ["students/at-risk", AdminAtRisk],
    // Rendered even when hideSubmit hides its tab: reached directly it still
    // explains itself (hidden is not disabled).
    ["students/review", AdminPlans],
    ["students/review/:planId", AdminPlanDetail],
    ["courses", AdminCurriculum],
    ["settings", AdminUsers],
    ["settings/catalogue", AdminCoursesCatalog],
    ["settings/timetable", AdminTimetable],
    ["settings/integrations", AdminIntegrations],
    ["settings/activity", AdminActivity],
    ["health", AdminHealth],
    // Printable report (plan §6); renders without AdminShell.
    ["report", AdminReport],
  ];
  const toPath = (sub) => (sub ? `/admin/:slug/${sub}` : "/admin/:slug");
  return [
    ...pageRoutes.map(([sub, Page]) => <Route key={sub || "overview"} path={toPath(sub)} element={<Page />} />),
    ...ADMIN_LEGACY_REDIRECTS.map(([from, to]) => (
      <Route key={`legacy:${from}`} path={toPath(from)} element={<LegacyAdminRedirect to={to} />} />
    )),
  ];
}

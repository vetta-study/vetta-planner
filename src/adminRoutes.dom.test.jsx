// @vitest-environment jsdom
// The admin route table (./adminRoutes.jsx) with stub pages: every section URL
// reaches its page, and every pre-2026-09-29 URL lands on its new home.
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter, Routes, useLocation } from "react-router-dom";
import { afterEach, describe, expect, it } from "vitest";
import { adminRoutes } from "./adminRoutes.jsx";

afterEach(cleanup);

const PAGE_NAMES = [
  "Admin",
  "AdminCohort",
  "AdminAtRisk",
  "AdminPlans",
  "AdminPlanDetail",
  "AdminCurriculum",
  "AdminUsers",
  "AdminCoursesCatalog",
  "AdminTimetable",
  "AdminIntegrations",
  "AdminActivity",
  "AdminHealth",
  "AdminReport",
];
const stubs = Object.fromEntries(PAGE_NAMES.map((name) => [name, () => <div data-testid="page">{name}</div>]));

function Where() {
  const { pathname, search } = useLocation();
  return <div data-testid="where">{pathname + search}</div>;
}

function renderAt(url) {
  render(
    <MemoryRouter initialEntries={[url]}>
      <Routes>{adminRoutes(stubs)}</Routes>
      <Where />
    </MemoryRouter>
  );
  return {
    where: () => screen.getByTestId("where").textContent,
    page: () => screen.getByTestId("page").textContent,
  };
}

describe("admin section routes", () => {
  it.each([
    ["/admin/tum", "Admin"],
    ["/admin/tum/students", "AdminCohort"],
    ["/admin/tum/students/at-risk", "AdminAtRisk"],
    ["/admin/tum/students/review", "AdminPlans"],
    ["/admin/tum/students/review/plan-1", "AdminPlanDetail"],
    // /courses used to redirect to the catalogue; it is now the Courses page.
    ["/admin/tum/courses", "AdminCurriculum"],
    ["/admin/tum/settings", "AdminUsers"],
    ["/admin/tum/settings/catalogue", "AdminCoursesCatalog"],
    ["/admin/tum/settings/timetable", "AdminTimetable"],
    ["/admin/tum/settings/integrations", "AdminIntegrations"],
    ["/admin/tum/settings/activity", "AdminActivity"],
    ["/admin/tum/health", "AdminHealth"],
    ["/admin/tum/report", "AdminReport"],
  ])("%s renders %s", (url, name) => {
    const r = renderAt(url);
    expect(r.page()).toBe(name);
    expect(r.where()).toBe(url);
  });
});

describe("legacy admin URLs redirect", () => {
  it.each([
    ["/admin/tum/curriculum", "/admin/tum/courses", "AdminCurriculum"],
    ["/admin/tum/plans", "/admin/tum/students/review", "AdminPlans"],
    ["/admin/tum/plans/plan-1", "/admin/tum/students/review/plan-1", "AdminPlanDetail"],
    ["/admin/tum/coordinator", "/admin/tum/students", "AdminCohort"],
    ["/admin/tum/users", "/admin/tum/settings", "AdminUsers"],
    ["/admin/tum/rate-limits", "/admin/tum/settings", "AdminUsers"],
    ["/admin/tum/courses-catalog", "/admin/tum/settings/catalogue", "AdminCoursesCatalog"],
    ["/admin/tum/timetable", "/admin/tum/settings/timetable", "AdminTimetable"],
    ["/admin/tum/activity", "/admin/tum/settings/activity", "AdminActivity"],
  ])("%s → %s", (from, to, name) => {
    const r = renderAt(from);
    expect(r.where()).toBe(to);
    expect(r.page()).toBe(name);
  });

  // AdminPlans links a plan with ?submission=<id>; the redirect must not drop it.
  it("keeps the query string", () => {
    const r = renderAt("/admin/tudelft/plans/p9?submission=s1");
    expect(r.where()).toBe("/admin/tudelft/students/review/p9?submission=s1");
  });
});

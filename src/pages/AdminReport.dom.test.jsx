// @vitest-environment jsdom
// Printable admin report (/admin/:slug/report): composes the Overview and
// Courses payloads, names no student, prints "<5" for floored groups, and
// shows the k = 5 note instead of numbers for a small cohort.

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiFetch } from "../lib/apiFetch.js";
import AdminReport from "./AdminReport.jsx";
import { FLOOR_NOTE } from "./adminCurriculum/questions.jsx";

vi.mock("@clerk/clerk-react", () => {
  const auth = { getToken: async () => "token", isLoaded: true, isSignedIn: true };
  return { useAuth: () => auth };
});
vi.mock("../lib/apiFetch.js", () => ({ apiFetch: vi.fn() }));

const OVERVIEW = {
  rangeDays: 30,
  computedAt: "2026-09-29T12:00:00Z",
  cohort: {
    studentAccounts: 70,
    studentsWithPlan: 65,
    completeStudents: 17,
    pctComplete: 24,
    ecMin: 60,
    ecMax: 65,
    suppressed: false,
  },
  tiles: {
    activeStudents: 41,
    blockedStudents: 49,
    topModule: { code: "AE4903", name: "Space Propulsion", students: 12 },
    modulesInDemand: 22,
    aiStudents: 36,
  },
  weeklyActive: [
    { week: "2026-09-14", students: 30 },
    { week: "2026-09-21", students: null },
  ],
  attention: [
    {
      id: "below-minimum",
      count: 42,
      label: "plans are below the credit minimum",
      href: "/admin/tudelft/students?filter=below-minimum",
      tone: "warn",
    },
  ],
};

const INSTITUTION = {
  tenant: { name: "TU Delft", slug: "tudelft" },
  labels: { termLabels: ["Q1", "Q2", "Q3", "Q4"], termWord: null },
  demand: {
    terms: [
      {
        term: 1,
        moduleCount: 1,
        seatCount: 12,
        truncated: 0,
        hiddenModules: 3,
        courses: [
          { code: "AE4903", name: "Space Propulsion", ec: 4, students: 12, electiveStudents: 12, requiredStudents: 0 },
        ],
      },
    ],
  },
  electiveDemand: {
    modulesInDemand: 22,
    topModule: { code: "AE4903", name: "Space Propulsion", students: 12 },
    topModules: [{ code: "AE4903", name: "Space Propulsion", students: 12 }],
  },
  cohortProgress: {
    planCount: 65,
    target: 60,
    avgEc: 51.8,
    medianEc: 46,
    completePlans: 17,
    pctComplete: 26,
    buckets: [],
  },
  categoryCoverage: null,
  catalogue: null,
  advising: null,
};

function renderAt(url) {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <Routes>
        <Route path="/admin/:slug/report" element={<AdminReport />} />
      </Routes>
    </MemoryRouter>
  );
}

const EXTRAS = {
  hideSubmit: true,
  reviewTurnaround: { avgHours: null, studentsReviewed: 0, oldestPendingHours: null, pendingStudents: 0 },
  activityByType: [{ type: "plan_updated", actions: 1254 }],
  cohortCodes: { codes: [], total: null },
};

function mockPayloads(overview, institution, extras = EXTRAS) {
  apiFetch.mockImplementation(async (url) => {
    if (url.startsWith("/api/admin/overview")) return overview;
    if (url.startsWith("/api/admin/report")) {
      if (extras instanceof Error) throw extras;
      return extras;
    }
    return institution;
  });
}

// Braces matter: a function returned from beforeEach runs as its teardown.
beforeEach(() => {
  apiFetch.mockReset();
});
afterEach(cleanup);

describe("AdminReport", () => {
  it("renders the at-a-glance figures from both payloads", async () => {
    mockPayloads(OVERVIEW, INSTITUTION);
    renderAt("/admin/tudelft/report");
    await screen.findByText("TU Delft: admin report");
    expect(screen.getByText("17 of 70 students (24%)")).toBeTruthy();
    expect(screen.getByText(/22 electives have 5 or more students/)).toBeTruthy();
    // A floored week prints "<5", never 0.
    expect(screen.getAllByText("<5").length).toBeGreaterThan(0);
    expect(screen.getByText(/3 modules planned by fewer than 5 students/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save as PDF" }).disabled).toBe(false);
  });

  it("carries no links to per-student lists", async () => {
    mockPayloads(OVERVIEW, INSTITUTION);
    const { container } = renderAt("/admin/tudelft/report");
    await screen.findByText("TU Delft: admin report");
    const report = container.querySelector("#print-report");
    expect(report.querySelector("a[href*='students']")).toBeNull();
    expect(report.textContent).toContain("42 plans are below the credit minimum");
  });

  it("shows the 5-student note instead of figures for a small cohort", async () => {
    mockPayloads(
      { ...OVERVIEW, cohort: { ...OVERVIEW.cohort, suppressed: true, pctComplete: null }, attention: [] },
      { ...INSTITUTION, electiveDemand: { modulesInDemand: 0, topModule: null, topModules: [] } }
    );
    renderAt("/admin/tum/report");
    await screen.findByText("TU Delft: admin report");
    expect(screen.getAllByText(FLOOR_NOTE).length).toBeGreaterThan(0);
    expect(screen.queryByText("Students active")).toBeNull();
  });

  it("prints <5 for any group of 1-4 students, since the PDF is forwarded", async () => {
    mockPayloads(
      {
        ...OVERVIEW,
        cohort: { ...OVERVIEW.cohort, completeStudents: 2, pctComplete: 3 },
        attention: [{ id: "over-maximum", count: 3, label: "plans are over the credit maximum", tone: "warn" }],
      },
      INSTITUTION
    );
    const { container } = renderAt("/admin/tudelft/report");
    await screen.findByText("TU Delft: admin report");
    const text = container.querySelector("#print-report").textContent;
    expect(screen.getByText("<5 of 70 students")).toBeTruthy();
    expect(text).not.toContain("(3%)");
    expect(text).toContain("<5 plans are over the credit maximum");
    expect(text).not.toContain(" 3 plans");
  });

  it("hides the funnel and attention counts entirely for a cohort under the floor", async () => {
    mockPayloads(
      {
        ...OVERVIEW,
        cohort: { ...OVERVIEW.cohort, studentAccounts: 6, studentsWithPlan: 3, completeStudents: 2, suppressed: true },
      },
      INSTITUTION
    );
    const { container } = renderAt("/admin/tum/report");
    await screen.findByText("TU Delft: admin report");
    const text = container.querySelector("#print-report").textContent;
    expect(text).not.toContain("Complete plans:");
    expect(text).not.toContain("plans are below the credit minimum");
    expect(text).not.toContain("Started a plan");
  });

  it("prints every elective-uptake row, not the on-screen first 15", async () => {
    const rows = Array.from({ length: 20 }, (_, i) => ({
      trackCode: "ASM",
      code: `M${String(i).padStart(2, "0")}`,
      name: `Module ${i}`,
      category: "me",
      trackPlans: 9,
      plansPicked: 5,
      pctUptake: 55,
    }));
    mockPayloads(OVERVIEW, { ...INSTITUTION, electiveUptakeByTrack: { electiveCategories: ["me"], rows } });
    const { container } = renderAt("/admin/tudelft/report");
    await screen.findByText("TU Delft: admin report");
    const text = container.querySelector("#print-report").textContent;
    expect(text).toContain("M00");
    expect(text).toContain("M19");
  });

  it("refetches the overview for the chosen window", async () => {
    mockPayloads(OVERVIEW, INSTITUTION);
    renderAt("/admin/tudelft/report?range=90");
    await screen.findByText("TU Delft: admin report");
    expect(apiFetch).toHaveBeenCalledWith(expect.stringContaining("range=90"), expect.anything());
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "all" } });
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith(expect.stringContaining("range=all"), expect.anything()));
  });

  it("lists activity by type as actions, and hides review and cohort codes when unused", async () => {
    mockPayloads(OVERVIEW, INSTITUTION);
    const { container } = renderAt("/admin/tudelft/report");
    await screen.findByText("Activity in the planner");
    expect(screen.getByText("Plan updated")).toBeTruthy();
    expect(screen.getByText("1254")).toBeTruthy();
    expect(screen.queryByText("Advising and review")).toBeNull();
    expect(screen.queryByText("ID accounts by cohort code")).toBeNull();
    expect(container.querySelector("#print-report").textContent).toMatch(
      /6Activity in the planner.*7Privacy and method/s
    );
  });

  it("shows review turnaround and floored cohort codes when the tenant uses them", async () => {
    mockPayloads(OVERVIEW, INSTITUTION, {
      ...EXTRAS,
      hideSubmit: false,
      reviewTurnaround: { avgHours: 50, studentsReviewed: 6, oldestPendingHours: 30, pendingStudents: null },
      cohortCodes: {
        codes: [
          {
            label: "IPD 2026",
            startsOn: "2026-09-01",
            maxUses: 210,
            closed: false,
            joined: 12,
            withPlan: null,
            active: 12,
          },
          {
            label: "DfI 2026",
            startsOn: "2026-09-01",
            maxUses: 110,
            closed: true,
            joined: null,
            withPlan: null,
            active: null,
            suppressed: true,
          },
        ],
        total: { joined: null, withPlan: null, active: null },
      },
    });
    renderAt("/admin/tudelft/report");
    await screen.findByText("Advising and review");
    expect(screen.getByText("2 days")).toBeTruthy();
    // The review figures are always 90 days, whatever window the report uses.
    expect(screen.getByText("Average time to a decision, last 90 days")).toBeTruthy();
    expect(screen.getByText("Students whose plan was reviewed, last 90 days")).toBeTruthy();
    expect(screen.getByText("ID accounts by cohort code")).toBeTruthy();
    expect(screen.getByText("IPD 2026")).toBeTruthy();
    expect(screen.getByText("Closed")).toBeTruthy();
  });

  it("keeps the report when only the report-only blocks fail", async () => {
    mockPayloads(OVERVIEW, INSTITUTION, new Error("500"));
    renderAt("/admin/tudelft/report");
    await screen.findByText("17 of 70 students (24%)");
    expect(screen.getAllByText(/Not available in this report/).length).toBeGreaterThan(0);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says so when a payload fails", async () => {
    apiFetch.mockRejectedValue(new Error("403 Forbidden"));
    renderAt("/admin/tudelft/report");
    expect((await screen.findByRole("alert")).textContent).toContain("403 Forbidden");
  });
});

// @vitest-environment jsdom
// Courses page: question-led order, collapsed deep-analysis disclosure, and the
// suppressed-vs-empty demand copy (TUM shows "No plans yet" for 3 students).
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { apiFetch } from "../../lib/apiFetch.js";
import AdminCurriculum from "../AdminCurriculum.jsx";
import { DemandForecast } from "./DemandForecast.jsx";
import { demandAnswer, FLOOR_NOTE, NO_MINIMUMS_NOTE, regulationAnswer } from "./questions.jsx";

vi.mock("@clerk/clerk-react", () => ({
  useAuth: () => ({ getToken: async () => "t", isLoaded: true, isSignedIn: true }),
}));
vi.mock("../../lib/apiFetch.js", () => ({ apiFetch: vi.fn() }));
vi.mock("../../components/AdminShell.jsx", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, AdminShell: ({ children }) => <div>{children}</div> };
});

afterEach(cleanup);

const label = (n) => `Term ${n}`;
const demand = {
  terms: [
    {
      term: 1,
      moduleCount: 2,
      seatCount: 11,
      studentEc: 55,
      courses: [
        { code: "A1", name: "Alpha", ec: 5, students: 7, electiveStudents: 7, requiredStudents: 0, columns: [] },
        { code: "B1", name: "Beta", ec: 5, students: 5, electiveStudents: 5, requiredStudents: 0, columns: [] },
      ],
      truncated: 0,
      hiddenModules: 0,
    },
  ],
};

describe("demand copy", () => {
  it("says the 5-student floor when plans exist but demand is suppressed", () => {
    render(<DemandForecast demand={{ terms: [] }} termLabel={label} onExport={() => {}} hasPlans />);
    expect(screen.getByText(FLOOR_NOTE)).toBeTruthy();
    expect(screen.queryByText(/No plans yet/)).toBeNull();
  });
  it("says No plans yet only when there are none", () => {
    render(<DemandForecast demand={{ terms: [] }} termLabel={label} onExport={() => {}} hasPlans={false} />);
    expect(screen.getByText(/No plans yet/)).toBeTruthy();
  });
});

describe("answer templates", () => {
  it("says the elective figures failed rather than counting them a second way", () => {
    expect(demandAnswer(demand, true, null)).toBe(
      "Elective figures could not be loaded. Reload the page to try again."
    );
  });
  it("uses the Overview figures (electives across terms) when the payload carries them", () => {
    const electiveDemand = { modulesInDemand: 22, topModule: { code: "AE4903", name: "X", students: 12 } };
    expect(demandAnswer(demand, true, electiveDemand)).toBe(
      "22 electives have 5 or more students planning to take them. The most chosen is AE4903 with 12 students."
    );
  });
  it("says so when no elective reaches the floor", () => {
    expect(demandAnswer(demand, true, { modulesInDemand: 0, topModule: null })).toBe(
      "No elective has 5 or more students planning to take it yet."
    );
  });
  it("names the category furthest from its minimum", () => {
    const cov = {
      categories: [
        { label: "Core", pctMeetingMin: 90 },
        { label: "Elective", pctMeetingMin: 40 },
      ],
    };
    expect(regulationAnswer(cov, true)).toContain("Elective");
  });
  it("says no minimums are configured instead of blaming the privacy floor", () => {
    // TU Delft: no categoryMinimums, so the server sends categoryCoverage: null.
    expect(regulationAnswer(null, true)).toBe(NO_MINIMUMS_NOTE);
    expect(regulationAnswer({ planCount: 9, categories: [] }, true)).toBe(NO_MINIMUMS_NOTE);
  });
  it("keeps the floor note when every category is suppressed", () => {
    const cov = { planCount: 3, categories: [{ label: "Core", pctMeetingMin: null, suppressed: true }] };
    expect(regulationAnswer(cov, true)).toBe(FLOOR_NOTE);
  });
});

describe("Courses page layout", () => {
  it("orders sections by question and keeps deep analysis collapsed until opened", async () => {
    apiFetch.mockResolvedValue({
      demand,
      cohortProgress: { planCount: 9, pctComplete: 50, target: 120, buckets: [] },
      catalogue: { total: 10, neverChosenCount: 2, neverChosenPct: 20, neverChosen: [], fields: [] },
      categoryCoverage: { planCount: 9, categories: [], unmappedCategories: [] },
      moduleAffinity: { pairs: [{ module_a: "AFF-A", module_b: "AFF-B", plans: 6 }] },
      labels: {},
    });
    render(
      <MemoryRouter initialEntries={["/admin/x/courses"]}>
        <Routes>
          <Route path="/admin/:slug/courses" element={<AdminCurriculum />} />
        </Routes>
      </MemoryRouter>
    );
    const headings = (await screen.findAllByRole("heading", { level: 2 })).map((h) => h.textContent);
    expect(headings).toEqual([
      "What will be demanded next term?",
      "Which courses are under pressure or unused?",
      "Are students meeting the regulation?",
    ]);
    expect(screen.queryByText("Staff hours saved")).toBeNull();
    expect(screen.queryByText("AFF-A")).toBeNull();
    const toggle = screen.getByRole("button", { name: /Elective patterns/ });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("Module affinity")).toBeTruthy();
  });
});

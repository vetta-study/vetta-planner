// @vitest-environment jsdom
// Fix round 1 (Task 11 review): the page owns `selectedCode`/the selected
// term and must gate a switch behind an unsaved-changes confirm BEFORE
// changing it — cancelling must leave the original course both highlighted
// in CourseList and still loaded in CourseEditor, not mid-switch.

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { apiFetch } from "../lib/apiFetch.js";
import AdminTimetable from "./AdminTimetable.jsx";

vi.mock("@clerk/clerk-react", () => ({
  useAuth: () => ({ getToken: async () => "token" }),
}));
vi.mock("../lib/apiFetch.js", () => ({ apiFetch: vi.fn() }));
const tenantHook = vi.hoisted(() => ({ featureFlags: {} }));
vi.mock("../hooks/useAdminTenant.js", () => ({
  useAdminTenant: () => ({ featureFlags: tenantHook.featureFlags, rulesConfig: {}, displayConfig: {} }),
}));
vi.mock("../components/AdminShell.jsx", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, AdminShell: ({ children }) => <div>{children}</div> };
});
vi.mock("../hooks/useAdminFetch.js", () => ({
  useAdminFetch: () => ({
    data: {
      slotsPerYear: 4,
      terms: [
        {
          id: 1,
          label: "WiSe 2026/27",
          academicYear: 2026,
          catalogueSlot: 1,
          lectureStart: "2026-10-12",
          lectureEnd: "2026-11-06",
          holidays: [],
          timezone: "Europe/Berlin",
          status: "draft",
          courseCount: 1,
        },
      ],
    },
    loading: false,
    error: null,
    reload: () => {},
  }),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  tenantHook.featureFlags = {};
});

const COURSES = [
  { code: "AE1200", name: "Flight Mechanics", quarters: [1] },
  { code: "AE1300", name: "Aerodynamics", quarters: [1] },
];
const AE1200_SESSION = {
  id: 1,
  termId: 1,
  courseCode: "AE1200",
  kind: "lecture",
  groupLabel: null,
  weekday: 1,
  startMin: 540,
  endMin: 630,
  weeks: null,
  room: "A1",
  note: null,
  revision: 0,
};

function mockApi() {
  apiFetch.mockImplementation((path) => {
    if (path.startsWith("/api/courses")) return Promise.resolve({ courses: COURSES });
    if (path.includes("/api/admin/timetable-catalogue?")) {
      return Promise.resolve({
        term: { id: 1, label: "WiSe 2026/27", status: "draft", academicYear: 2026, slot: 1 },
        courses: [
          {
            code: "AE1200",
            name: "Flight Mechanics",
            category: null,
            columns: [],
            ec: 5,
            sessions: [AE1200_SESSION],
            exams: [],
          },
        ],
        uncovered: [{ code: "AE1300", name: "Aerodynamics", category: null }],
        load: [{ weekday: 1, hour: 9, sessions: 1 }],
      });
    }
    if (path.includes("/api/admin/timetable-course?")) {
      if (path.includes("code=AE1200")) return Promise.resolve({ sessions: [AE1200_SESSION], exams: [] });
      return Promise.resolve({ sessions: [], exams: [] });
    }
    return Promise.resolve({});
  });
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={["/admin/tum/timetable"]}>
      <Routes>
        <Route path="/admin/:slug/timetable" element={<AdminTimetable />} />
      </Routes>
    </MemoryRouter>
  );
}

describe("AdminTimetable — course-switch confirm", () => {
  it("cancelling a switch keeps the original course highlighted and loaded", async () => {
    mockApi();
    renderPage();

    await waitFor(() => expect(screen.getByRole("button", { name: /AE1200/ })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: /AE1200/ }));

    await waitFor(() => expect(screen.getByDisplayValue("A1")).toBeTruthy());
    fireEvent.change(screen.getByDisplayValue("A1"), { target: { value: "B1" } });
    await waitFor(() => expect(screen.getByDisplayValue("B1")).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: /AE1300/ }));
    await waitFor(() => expect(screen.getByText("Discard unsaved changes?")).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByText("Discard unsaved changes?")).toBeNull());

    // Still loaded: the edited value survived (no reload happened) and the
    // heading still names the original course.
    expect(screen.getByDisplayValue("B1")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 2 }).textContent).toContain("AE1200");

    // Still highlighted: AE1200's row carries the active background, AE1300's doesn't.
    expect(screen.getByRole("button", { name: /AE1200/ }).style.background).not.toBe("transparent");
    expect(screen.getByRole("button", { name: /AE1300/ }).style.background).toBe("transparent");

    // Never switched: AE1300 was never fetched.
    expect(apiFetch.mock.calls.some(([path]) => path.includes("code=AE1300"))).toBe(false);
  });
});

// T6 v0 (timetable spec 2026-10-04 §8): the "All courses" tab exists only
// with featureFlags.timetableCatalogue, and switching to it never drops
// unsaved editor edits.
describe("AdminTimetable — All courses tab", () => {
  it("flag off: no tabs and the catalogue endpoint is never called", async () => {
    mockApi();
    renderPage();
    await waitFor(() => expect(screen.getByRole("button", { name: /AE1200/ })).toBeTruthy());
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.queryByRole("tab", { name: "All courses" })).toBeNull();
    expect(apiFetch.mock.calls.some(([path]) => path.includes("timetable-catalogue"))).toBe(false);
  });

  it("flag on: All courses shows the term's table; back on Editor the unsaved edit is still there", async () => {
    tenantHook.featureFlags = { timetableCatalogue: true };
    mockApi();
    renderPage();
    await waitFor(() => expect(screen.getByRole("button", { name: /AE1200/ })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: /AE1200/ }));
    await waitFor(() => expect(screen.getByDisplayValue("A1")).toBeTruthy());
    fireEvent.change(screen.getByDisplayValue("A1"), { target: { value: "B1" } });

    fireEvent.click(screen.getByRole("tab", { name: "All courses" }));
    await waitFor(() => expect(screen.getByText("Download CSV (import format)")).toBeTruthy());
    expect(apiFetch.mock.calls.some(([path]) => path === "/api/admin/timetable-catalogue?tenant=tum&termId=1")).toBe(
      true
    );
    expect(screen.getByText(/No times yet \(1\)/)).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: "Editor" }));
    expect(screen.getByDisplayValue("B1")).toBeTruthy();
    expect(screen.queryByText("Download CSV (import format)")).toBeNull();
  });
});

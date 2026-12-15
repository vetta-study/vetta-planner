// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiFetch } from "../../lib/apiFetch.js";
import AllCourses from "./AllCourses.jsx";

vi.mock("../../lib/apiFetch.js", () => ({ apiFetch: vi.fn() }));

const TERM = { id: 3, label: "WiSe 2026/27", status: "draft" };
const S = (id, over) => ({
  id,
  termId: 3,
  kind: "lecture",
  groupLabel: null,
  weekday: 1,
  startMin: 600,
  endMin: 690,
  weeks: null,
  room: null,
  note: null,
  revision: 0,
  ...over,
});
const DATA = {
  term: { id: 3, label: "WiSe 2026/27", status: "draft", academicYear: 2026, slot: 1 },
  courses: [
    {
      code: "MW1420",
      name: "Fluid Mechanics",
      category: "mastermodule",
      columns: ["FLUID"],
      ec: 5,
      sessions: [
        S(1, { courseCode: "MW1420", room: "MW 0001" }),
        S(2, { courseCode: "MW1420", kind: "tutorial", groupLabel: "A", weekday: 3, weeks: [1, 3] }),
      ],
      exams: [],
    },
    {
      code: "MW0007",
      name: "Structures",
      category: "core",
      columns: [],
      ec: 6,
      sessions: [S(3, { courseCode: "MW0007", weekday: 2, startMin: 480, endMin: 570 })],
      exams: [],
    },
  ],
  uncovered: [{ code: "MW0305", name: "Lab practical", category: "core" }],
  load: [
    { weekday: 1, hour: 10, sessions: 1 },
    { weekday: 1, hour: 11, sessions: 1 },
    { weekday: 2, hour: 8, sessions: 1 },
    { weekday: 2, hour: 9, sessions: 1 },
    { weekday: 3, hour: 10, sessions: 1 },
    { weekday: 3, hour: 11, sessions: 1 },
  ],
};
const getToken = vi.fn(async () => "tok");

function renderTab(props = {}) {
  return render(
    <AllCourses
      slug="tum"
      term={TERM}
      getToken={getToken}
      moduleColumns={[{ key: "FLUID", track: "FLUID", label: "Fluid dynamics" }]}
      categoryLabels={{ core: "Core modules" }}
      {...props}
    />
  );
}

beforeEach(() => {
  apiFetch.mockResolvedValue(DATA);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("AllCourses", () => {
  it("asks for the selected term and lists every session with labels", async () => {
    renderTab();
    await waitFor(() => expect(screen.getAllByText("Fluid Mechanics").length).toBeGreaterThan(0));
    expect(apiFetch).toHaveBeenCalledWith("/api/admin/timetable-catalogue?tenant=tum&termId=3", { getToken });
    const table = screen.getByText("Category / column").closest("table");
    expect(within(table).getAllByText("MW1420")).toHaveLength(2);
    expect(within(table).getAllByText("mastermodule · Fluid dynamics")).toHaveLength(2);
    expect(within(table).getByText("Core modules")).toBeTruthy();
    expect(within(table).getAllByText("10:00–11:30")).toHaveLength(2);
    expect(within(table).getByText("1, 3")).toBeTruthy();
    expect(screen.getByText(/draft, not visible to students/)).toBeTruthy();
  });

  it("filters by text, column, kind and day", async () => {
    renderTab();
    await waitFor(() => expect(screen.getAllByText("Fluid Mechanics").length).toBeGreaterThan(0));
    const table = () => screen.getByText("Category / column").closest("table");
    const count = () => within(table()).getAllByRole("row").length - 1;
    expect(count()).toBe(3);

    fireEvent.change(screen.getByLabelText("Column"), { target: { value: "FLUID" } });
    expect(count()).toBe(2);
    fireEvent.change(screen.getByLabelText("Kind"), { target: { value: "tutorial" } });
    expect(count()).toBe(1);
    fireEvent.change(screen.getByLabelText("Day"), { target: { value: "1" } });
    expect(screen.getByText("No sessions match these filters.")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Column"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Kind"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Day"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Search"), { target: { value: "struct" } });
    expect(count()).toBe(1);
    expect(within(table()).getByText("MW0007")).toBeTruthy();
  });

  it("shows the no-times list and the load strip with numbers in the cells", async () => {
    renderTab();
    await waitFor(() => expect(screen.getByText("No times yet (1)")).toBeTruthy());
    expect(screen.getByText("MW0305")).toBeTruthy();
    const strip = screen.getByRole("table", { name: "Sessions per day and hour" });
    // Mon..Fri always; hours 08..11 from the data
    expect(
      within(strip)
        .getAllByRole("rowheader")
        .map((h) => h.textContent)
    ).toEqual(["Mon", "Tue", "Wed", "Thu", "Fri"]);
    expect(
      within(strip)
        .getAllByRole("columnheader")
        .map((h) => h.textContent)
    ).toEqual(["", "08", "09", "10", "11"]);
  });

  it("downloads the CSV with the bearer token and the column filter", async () => {
    const blob = new Blob(["module_code\n"]);
    const fetchMock = vi.fn(async () => ({ ok: true, blob: async () => blob }));
    vi.stubGlobal("fetch", fetchMock);
    URL.createObjectURL = vi.fn(() => "blob:x");
    URL.revokeObjectURL = vi.fn();
    renderTab();
    await waitFor(() => expect(screen.getAllByText("Fluid Mechanics").length).toBeGreaterThan(0));
    fireEvent.change(screen.getByLabelText("Column"), { target: { value: "FLUID" } });
    fireEvent.click(screen.getByRole("button", { name: "Download CSV (import format)" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const [url, opts] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/admin/timetable-catalogue?tenant=tum&termId=3&format=csv&column=FLUID");
    expect(opts.headers.Authorization).toBe("Bearer tok");
    await waitFor(() => expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:x"));
  });

  it("a failed download shows the error, the table stays", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: false, status: 404 }))
    );
    renderTab();
    await waitFor(() => expect(screen.getAllByText("Fluid Mechanics").length).toBeGreaterThan(0));
    fireEvent.click(screen.getByRole("button", { name: "Download CSV (import format)" }));
    await waitFor(() => expect(screen.getByText("Download failed (404)")).toBeTruthy());
    expect(screen.getAllByText("Fluid Mechanics").length).toBeGreaterThan(0);
  });

  it("a failed load says so", async () => {
    apiFetch.mockRejectedValue(new Error("Not found"));
    renderTab();
    await waitFor(() => expect(screen.getByText("Could not load the timetable: Not found")).toBeTruthy());
  });

  it("hides the column filter for a tenant whose courses carry no columns", async () => {
    apiFetch.mockResolvedValue({ ...DATA, courses: [DATA.courses[1]] });
    renderTab();
    await waitFor(() => expect(screen.getByText("Structures")).toBeTruthy());
    expect(screen.queryByLabelText("Column")).toBeNull();
    expect(screen.getByText("Structures").closest("tr")).toBeTruthy();
  });
});

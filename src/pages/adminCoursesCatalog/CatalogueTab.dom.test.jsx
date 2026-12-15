// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { apiFetch } from "../../lib/apiFetch.js";
import CatalogueTab from "./CatalogueTab.jsx";

vi.mock("../../lib/apiFetch.js", () => ({ apiFetch: vi.fn() }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const course = {
  id: "c1",
  code: "AE1200",
  name: "Flight Mechanics",
  ec: 5,
  type: "elective",
  category: "ergaenzungen",
  tracksCodes: [],
  tags: ["supplementary"],
  quarters: [1, 2],
  desc: "Intro to flight dynamics",
};

const TUM_TENANT_CONFIG = {
  rulesConfig: {
    moduleColumns: [
      { key: "GESAMT", n: 1, track: "GESAMT", label: "Overall System" },
      { key: "ANTRIEB", n: 2, track: "ANTRIEB", label: "Propulsion Systems" },
      { key: "FLUID", n: 3, track: "FLUID", label: "Fluid Dynamics & Aerodynamics" },
      { key: "STRUKTUR", n: 4, track: "STRUKTUR", label: "Structure" },
      { key: "DYNAMIK", n: 5, track: "DYNAMIK", label: "Dynamics and Control" },
      { key: "STUDSPEZ", n: 6, track: "STUDSPEZ", label: "Degree Program-specific Selection" },
      { key: "FLEX", n: 7, track: null, label: "Engineering Flexibilization" },
    ],
  },
  displayConfig: {
    categoryLabels: {
      mastermodule: "Master's modules",
      ergaenzungen: "Supplementary modules",
      hochschulpraktika: "Lab courses",
      forschungspraxis: "Research practice",
      schluesselkompetenzen: "Key skills",
      thesis: "Thesis",
    },
  },
};

async function renderTab(courses = [course], tenantConfig = TUM_TENANT_CONFIG) {
  apiFetch.mockResolvedValueOnce({ courses });
  apiFetch.mockResolvedValueOnce(tenantConfig);
  render(<CatalogueTab slug="tum" getToken={vi.fn()} />);
  await waitFor(() => expect(screen.getByText("AE1200")).toBeTruthy());
}

describe("CatalogueTab — Modify", () => {
  it("renders a Modify button per course row", async () => {
    await renderTab();
    expect(screen.getByRole("button", { name: "Modify" })).toBeTruthy();
  });

  it("opens a modal prefilled with the course's current values, including description", async () => {
    await renderTab();
    fireEvent.click(screen.getByRole("button", { name: "Modify" }));
    expect(screen.getByRole("dialog", { name: "Modify course" })).toBeTruthy();
    expect(screen.getByDisplayValue("AE1200")).toBeTruthy();
    expect(screen.getByDisplayValue("Flight Mechanics")).toBeTruthy();
    expect(screen.getByDisplayValue("5")).toBeTruthy();
    expect(screen.getByDisplayValue("1,2")).toBeTruthy();
    expect(screen.getByDisplayValue("Intro to flight dynamics")).toBeTruthy();
    expect(screen.getByDisplayValue("Supplementary modules")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
  });

  it("Cancel closes the modal without saving", async () => {
    await renderTab();
    fireEvent.click(screen.getByRole("button", { name: "Modify" }));
    fireEvent.change(screen.getByDisplayValue("Flight Mechanics"), { target: { value: "Renamed" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog", { name: "Modify course" })).toBeNull();
    expect(screen.getByText("Flight Mechanics")).toBeTruthy();
    expect(apiFetch).toHaveBeenCalledTimes(2); // initial GET (courses + tenant config), no PATCH fired
  });

  it("blocks save and shows an error when quarters has no valid 1-4 entries", async () => {
    await renderTab();
    fireEvent.click(screen.getByRole("button", { name: "Modify" }));
    fireEvent.change(screen.getByDisplayValue("1,2"), { target: { value: "9" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText(/at least one valid quarter/i)).toBeTruthy();
    expect(apiFetch).toHaveBeenCalledTimes(2); // initial GET (courses + tenant config), no PATCH fired
  });

  it("saves via PATCH /api/admin/courses (including description and placement) and reflects the row", async () => {
    await renderTab();
    apiFetch.mockResolvedValueOnce({ success: true });
    fireEvent.click(screen.getByRole("button", { name: "Modify" }));
    fireEvent.change(screen.getByDisplayValue("Flight Mechanics"), { target: { value: "Advanced Flight Mechanics" } });
    fireEvent.change(screen.getByDisplayValue("Intro to flight dynamics"), {
      target: { value: "Updated course description" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(screen.getByText("Advanced Flight Mechanics")).toBeTruthy());
    expect(apiFetch).toHaveBeenLastCalledWith(
      "/api/admin/courses?tenant=tum",
      expect.objectContaining({
        method: "PATCH",
        body: expect.objectContaining({
          courseId: "c1",
          name: "Advanced Flight Mechanics",
          desc: "Updated course description",
        }),
      })
    );
    // The pill was not touched, so the placement-derived columns must be absent
    // from the PATCH entirely rather than restated. objectContaining cannot
    // assert absence, so check the body directly.
    const body = apiFetch.mock.calls.at(-1)[1].body;
    for (const field of ["type", "category", "tracksCodes", "tags"]) {
      expect(body).not.toHaveProperty(field);
    }
    expect(screen.queryByRole("dialog", { name: "Modify course" })).toBeNull();
  });

  it("does not demote a type:core course when an unrelated field is saved", async () => {
    // TUM's thesis is its only type "core" row, and every TUM placement option
    // carries type "elective" — so restating the placement on every save would
    // silently flip it. isCompulsoryEntry() in src/lib/validation.js keys off
    // exactly that, which would make the thesis an AI removal candidate.
    const thesis = { ...course, code: "AE1200", type: "core", category: "thesis", tags: ["thesis", "aerospace"] };
    await renderTab([thesis]);
    apiFetch.mockResolvedValueOnce({ success: true });
    fireEvent.click(screen.getByRole("button", { name: "Modify" }));
    fireEvent.change(screen.getByDisplayValue("5"), { target: { value: "30" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(3));
    const body = apiFetch.mock.calls.at(-1)[1].body;
    expect(body.ec).toBe(30);
    expect(body).not.toHaveProperty("type");
    expect(body).not.toHaveProperty("category");
  });

  it("renders and saves a course whose placement the tenant config does not enumerate", async () => {
    // tudelft ships categoryLabels:{} with no moduleColumns, yet 110 of its
    // courses carry category "ppd"/"me". placementValueOf returns
    // "category:ppd", which matches no option — the select fell back to
    // displaying "core", and optionByValue.get() returned undefined, so
    // pressing Save threw a TypeError on `option.type`.
    const ppd = { ...course, code: "AE1200", type: "elective", category: "ppd", tags: [] };
    await renderTab([ppd], { rulesConfig: {}, displayConfig: { categoryLabels: {} } });
    apiFetch.mockResolvedValueOnce({ success: true });
    fireEvent.click(screen.getByRole("button", { name: "Modify" }));

    // The real placement is shown, not a silently-substituted "core".
    expect(screen.getByDisplayValue("ppd (current)")).toBeTruthy();

    fireEvent.change(screen.getByDisplayValue("Flight Mechanics"), { target: { value: "PPD Course" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(3));
    const body = apiFetch.mock.calls.at(-1)[1].body;
    expect(body.name).toBe("PPD Course");
    expect(body).not.toHaveProperty("type");
    expect(body).not.toHaveProperty("category");
    expect(screen.queryByRole("dialog", { name: "Modify course" })).toBeNull();
  });

  it("changing the Planner pill to a column sends the matching category/tracks/tags", async () => {
    await renderTab();
    apiFetch.mockResolvedValueOnce({ success: true });
    fireEvent.click(screen.getByRole("button", { name: "Modify" }));
    fireEvent.change(screen.getByDisplayValue("Supplementary modules"), {
      target: { value: "mastermodule:FLUID" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(3));
    expect(apiFetch).toHaveBeenLastCalledWith(
      "/api/admin/courses?tenant=tum",
      expect.objectContaining({
        method: "PATCH",
        body: expect.objectContaining({
          category: "mastermodule",
          tracksCodes: ["FLUID"],
          tags: expect.arrayContaining(["core-module", "aerodynamics", "aerospace"]),
        }),
      })
    );
  });

  it("shows the server error and keeps the modal open when the PATCH fails", async () => {
    await renderTab();
    apiFetch.mockRejectedValueOnce(new Error("Course code AE1200 already exists"));
    fireEvent.click(screen.getByRole("button", { name: "Modify" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(await screen.findByText("Course code AE1200 already exists")).toBeTruthy();
    expect(screen.getByRole("dialog", { name: "Modify course" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save" })).toBeTruthy();
  });
});

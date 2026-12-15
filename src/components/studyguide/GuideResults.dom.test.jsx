// @vitest-environment jsdom
//
// Results page (06-spec §4.2, §5.3-5.4, §10.2): facets, chips, the status
// count, the zero-result card per verdict, the code short-circuit and the
// "Lecturer: …" line. Search runs through the real shared engine.

import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ trackEvent: vi.fn() }));
vi.mock("../../lib/track.js", () => ({ trackEvent: h.trackEvent }));

import { hydrateTenantConfig } from "../../lib/tenantFlags.js";
import { GuideResults } from "./GuideResults.jsx";
import { renderGuide, SLUG, TENANT } from "./guideTestUtils.jsx";

beforeAll(() => {
  hydrateTenantConfig(TENANT);
});

afterEach(() => {
  cleanup();
  h.trackEvent.mockClear();
});

const at = (search = "") => renderGuide(<GuideResults />, { path: `/${SLUG}/guide/courses${search}` });
const where = () => screen.getByTestId("where").textContent;
const courseLinks = () => screen.queryAllByRole("link").filter((a) => a.getAttribute("href")?.includes("/course/"));

describe("GuideResults", () => {
  it("lists every course in programme order with no query, and says how many", () => {
    at();
    expect(screen.getByRole("status").textContent).toBe("3 courses");
    expect(courseLinks().map((a) => a.getAttribute("href"))).toEqual([
      `/${SLUG}/guide/course/IDEM305`,
      `/${SLUG}/guide/course/IDEM101`,
      `/${SLUG}/guide/course/IDEM210`,
    ]);
  });

  it("toggling a facet writes the URL, adds a chip, and the status count follows", async () => {
    at();
    // Facet checkboxes render twice only when the sheet is open; here once.
    fireEvent.click(screen.getByLabelText(/^Q3/));
    expect(where()).toContain("period=3");
    expect(screen.getByRole("button", { name: "Remove filter: Q3" })).toBeTruthy();
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("1 course"), { timeout: 1500 });
    expect(h.trackEvent).toHaveBeenCalledWith("studyguide_filter_changed", { facet: "period", action: "add" });
  });

  it("counts ignore their own facet; a zero-count value is aria-disabled, not removed", () => {
    at("?period=3");
    const english = screen.getByLabelText(/^English/);
    expect(english.getAttribute("aria-disabled")).toBe("true");
    // The period facet ignores its own selection: Q1 still counts two courses.
    expect(screen.getByLabelText(/^Q1/).closest("label").textContent).toMatch(/2$/);
  });

  it("removing a chip drops that value from the URL", () => {
    at("?period=3");
    fireEvent.click(screen.getByRole("button", { name: "Remove filter: Q3" }));
    expect(where()).not.toContain("period=");
  });

  it("filtered out: offers the removals that bring courses back, largest first, and Clear all", () => {
    at("?period=3&lang=en");
    expect(screen.getByText("No courses match these filters")).toBeTruthy();
    const removals = screen.getAllByRole("button").filter((b) => b.textContent.startsWith("Remove '"));
    expect(removals.map((b) => b.textContent)).toEqual(["Remove 'Q3' · 2 courses", "Remove 'English' · 1 courses"]);
    fireEvent.click(screen.getByRole("button", { name: "Clear all filters" }));
    expect(where()).toBe(`/${SLUG}/guide/courses`);
  });

  it("filtered out fires studyguide_zero_results once the result settles", async () => {
    at("?period=3&lang=en");
    await waitFor(
      () =>
        expect(h.trackEvent).toHaveBeenCalledWith("studyguide_zero_results", {
          verdict: "filtered_out",
          has_filters: true,
        }),
      { timeout: 2000 }
    );
  });

  it("no match: 'Nothing found' with Browse by track back to the landing page", async () => {
    at("?q=qqqqzzzz");
    await waitFor(() => expect(screen.getByText("Nothing found for 'qqqqzzzz'")).toBeTruthy(), { timeout: 3000 });
    expect(screen.getByRole("link", { name: "Browse by track" }).getAttribute("href")).toBe(`/${SLUG}/guide`);
  });

  it("a lecturer match shows 'Lecturer: …' instead of a snippet", async () => {
    at("?q=colombo");
    await waitFor(() => expect(screen.getByText("Lecturer: Dr. S. Colombo")).toBeTruthy(), { timeout: 3000 });
  });

  it("submitting an exact code goes straight to that course (R17)", () => {
    at();
    const box = screen.getByRole("searchbox");
    fireEvent.change(box, { target: { value: " idem305 " } });
    fireEvent.submit(box.closest("form"));
    expect(where()).toBe(`/${SLUG}/guide/course/IDEM305`);
  });

  it("submitting a word goes to the results page with ?q=", () => {
    at();
    const box = screen.getByRole("searchbox");
    fireEvent.change(box, { target: { value: "studio" } });
    fireEvent.submit(box.closest("form"));
    expect(where()).toBe(`/${SLUG}/guide/courses?q=studio`);
  });
});

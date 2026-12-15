// @vitest-environment jsdom
// Admin Overview (/admin/:slug) against the GET /api/admin/overview contract
// (docs/design/admin-overview-contract.md): full cohort, the k = 5 suppressed
// state, the "Needs attention" links, and the time-window refetch.

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiFetch } from "../lib/apiFetch.js";
import Admin from "./Admin.jsx";

// One stable object: a fresh getToken per render would re-run the fetch effect.
vi.mock("@clerk/clerk-react", () => {
  const auth = { getToken: async () => "token", isLoaded: true, isSignedIn: true };
  return { useAuth: () => auth };
});
vi.mock("../lib/apiFetch.js", () => ({ apiFetch: vi.fn() }));
vi.mock("../hooks/useAdminTenant.js", () => ({
  useAdminTenant: () => ({ hideSubmit: false, tenant: { name: "TU Delft" }, featureFlags: {}, rulesConfig: {} }),
}));
vi.mock("../lib/track.js", () => ({ trackEvent: vi.fn() }));

const WEEKS = [12, 14, 13, null, 18, 17, 22, 26, 29, 33, 37, 41].map((students, i) => ({
  week: new Date(Date.UTC(2026, 6, 6 + i * 7)).toISOString().slice(0, 10),
  students,
}));

const FULL = {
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
    blockedStudents: 48,
    topModule: { code: "AE4202", name: "CFD for Aerospace Engineers", students: 22 },
    modulesInDemand: 19,
    aiStudents: 37,
  },
  weeklyActive: WEEKS,
  attention: [
    {
      id: "pending-reviews",
      count: 3,
      label: "plans waiting for review, oldest 6 days",
      href: "/admin/tudelft/students/review",
      tone: "neutral",
    },
    {
      id: "below-minimum",
      count: 48,
      label: "plans are below the credit minimum",
      href: "/admin/tudelft/students?filter=below-minimum",
      tone: "warn",
    },
  ],
};

const SUPPRESSED = {
  rangeDays: 30,
  computedAt: "2026-09-29T12:00:00Z",
  cohort: {
    studentAccounts: 6,
    studentsWithPlan: 3,
    completeStudents: 1,
    pctComplete: null,
    ecMin: 60,
    ecMax: 65,
    suppressed: true,
  },
  tiles: { activeStudents: null, blockedStudents: null, topModule: null, modulesInDemand: null, aiStudents: null },
  weeklyActive: WEEKS.map((w) => ({ ...w, students: null })),
  attention: [],
};

function serve(payload) {
  apiFetch.mockImplementation(async (url) => {
    if (url.startsWith("/api/admin/overview")) {
      return typeof payload === "function" ? payload(url) : payload;
    }
    throw new Error(`unexpected ${url}`);
  });
}

function mount() {
  return render(
    <MemoryRouter initialEntries={["/admin/tudelft"]}>
      <Routes>
        <Route path="/admin/:slug" element={<Admin />} />
      </Routes>
    </MemoryRouter>
  );
}

const overviewCalls = () => apiFetch.mock.calls.map(([url]) => url).filter((u) => u.startsWith("/api/admin/overview"));

beforeEach(() => vi.clearAllMocks());
afterEach(() => cleanup());

describe("Admin Overview — full cohort", () => {
  it("shows the headline percentage and the complete-of-accounts count", async () => {
    serve(FULL);
    mount();
    await screen.findByText("24%");
    const headline = screen.getByRole("heading", { name: "Complete plans" }).parentElement.parentElement;
    expect(headline.textContent).toContain("17 of 70 students");
    expect(headline.textContent).toContain("Complete = 60–65 EC on the student's current plan");
    // Three-part bar: 17 complete, 65 − 17 = 48 started, 70 − 65 = 5 with no plan.
    const legend = within(headline).getByRole("list", { name: "Students by plan status" });
    expect(
      within(legend)
        .getAllByRole("listitem")
        .map((li) => li.textContent)
    ).toEqual(["Complete 17", "Started, not complete 48", "No plan yet 5"]);
    expect(overviewCalls()).toEqual(["/api/admin/overview?tenant=tudelft&range=30"]);
  });

  it("renders every attention row as a link to its href, in API order", async () => {
    serve(FULL);
    mount();
    const card = (await screen.findByRole("heading", { name: "Needs attention" })).parentElement;
    const links = within(card).getAllByRole("link");
    expect(links.map((a) => a.getAttribute("href"))).toEqual([
      "/admin/tudelft/students/review",
      "/admin/tudelft/students?filter=below-minimum",
    ]);
    expect(links[1].textContent).toContain("48");
    expect(links[1].textContent).toContain("plans are below the credit minimum");
    expect(within(card).queryByText("Nothing needs you today.")).toBeNull();
  });

  it("links each tile to its section and shows the top module", async () => {
    serve(FULL);
    mount();
    const tiles = await screen.findByRole("region", { name: "Cohort figures" });
    const hrefs = within(tiles)
      .getAllByRole("link")
      .map((a) => a.getAttribute("href"));
    expect(hrefs).toEqual([
      "/admin/tudelft/students",
      "/admin/tudelft/students",
      "/admin/tudelft/courses",
      "/admin/tudelft/courses",
    ]);
    expect(tiles.textContent).toContain("AE4202");
    expect(tiles.textContent).toContain("CFD for Aerospace Engineers · 19 modules in demand");
    // The sparkline was dropped: the full weekly chart sits right below.
    expect(tiles.querySelector("svg")).toBeNull();
  });

  it("draws one labelled column per week, with a placeholder for the hidden week", async () => {
    serve(FULL);
    mount();
    const chart = await screen.findByRole("img", { name: /Weekly active students over the last 12 weeks/ });
    expect(chart.getAttribute("aria-label")).toContain("to 41");
    expect(chart.getAttribute("aria-label")).toContain("1 week had fewer than 5 students and is hidden");
    expect(chart.querySelectorAll('[data-week="value"]')).toHaveLength(11);
    const hidden = chart.querySelectorAll('[data-week="hidden"]');
    expect(hidden).toHaveLength(1);
    expect(hidden[0].textContent).toBe("<5");
    // Every real week carries its number, so the chart reads in greyscale.
    const labels = [...chart.querySelectorAll('[data-week="value"] text')].map((t) => t.textContent);
    expect(labels).toEqual(["12", "14", "13", "18", "17", "22", "26", "29", "33", "37", "41"]);
    expect(screen.getByText(/hidden for privacy/)).toBeTruthy();
  });

  it("draws a zero week as a baseline tick and shows no privacy note when nothing is hidden", async () => {
    const weeks = [0, 0, 0, 5, 0, 0, 0, 0, 38, 11, 28, 6].map((students, i) => ({ ...WEEKS[i], students }));
    serve({ ...FULL, weeklyActive: weeks });
    mount();
    const chart = await screen.findByRole("img", { name: /Weekly active students/ });
    expect(chart.querySelectorAll('[data-week="zero"]')).toHaveLength(7);
    expect(chart.querySelectorAll('[data-week="value"]')).toHaveLength(5);
    expect(screen.queryByText(/hidden for privacy/)).toBeNull();
  });

  it("explains the headline from the metric definitions", async () => {
    serve(FULL);
    mount();
    const help = await screen.findByRole("button", { name: "What counts as a complete plan?" });
    expect(help.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(help);
    expect(help.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText(/credit minimum and its hard maximum/)).toBeTruthy();
  });

  it("refetches with range=90 when the time window changes", async () => {
    serve((url) => (url.includes("range=90") ? { ...FULL, rangeDays: 90 } : FULL));
    mount();
    await screen.findByText("24%");
    const ninety = screen.getByRole("button", { name: "90 days" });
    fireEvent.click(ninety);
    await waitFor(() => expect(overviewCalls()).toContain("/api/admin/overview?tenant=tudelft&range=90"));
    expect(ninety.getAttribute("aria-pressed")).toBe("true");
    await screen.findByText("asked the AI at least once · last 90 days");
  });
});

describe("Admin Overview — empty and suppressed", () => {
  it("says nothing needs attention when the list is empty", async () => {
    serve({ ...FULL, attention: [] });
    mount();
    const card = (await screen.findByRole("heading", { name: "Needs attention" })).parentElement;
    expect(within(card).getByText("Nothing needs you today.")).toBeTruthy();
    expect(within(card).queryAllByRole("link")).toHaveLength(0);
  });

  it("hides every cohort number below k = 5 and explains why", async () => {
    serve(SUPPRESSED);
    mount();
    const banner = await screen.findByRole("status");
    expect(banner.textContent).toContain("Figures appear once at least 5 students have a plan.");
    expect(banner.textContent).toContain("Smaller groups stay hidden to protect individual students.");
    expect(screen.queryByText(/%$/)).toBeNull();
    expect(screen.getByText("Shown from 5 students with a plan")).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Students by plan status" })).toBeNull();
    const tiles = screen.getByRole("region", { name: "Cohort figures" });
    expect(within(tiles).queryAllByRole("link")).toHaveLength(0);
    expect(within(tiles).getAllByText("fewer than 5")).toHaveLength(4);
    expect(tiles.textContent.replaceAll("fewer than 5", "")).not.toMatch(/\d/);
    expect(screen.queryByText(/1 of 6/)).toBeNull();
    expect(screen.queryByRole("img", { name: /Weekly active/ })).toBeNull();
    expect(screen.getByText("The chart starts after the first full week with 5 or more active students.")).toBeTruthy();
  });
});

describe("Admin Overview — loading and errors", () => {
  it("shows the error banner when the overview request fails", async () => {
    apiFetch.mockRejectedValue(new Error("500 Internal Server Error"));
    mount();
    expect(await screen.findByText(/500 Internal Server Error/)).toBeTruthy();
    expect(screen.queryByText("Complete plans")).toBeNull();
  });

  it("keeps the AI panels collapsed and unfetched on load", async () => {
    serve(FULL);
    mount();
    await screen.findByText("24%");
    for (const name of [/Cohort brief/, /Ask about this cohort/]) {
      expect(screen.getByRole("button", { name }).getAttribute("aria-expanded")).toBe("false");
    }
    expect(overviewCalls()).toHaveLength(apiFetch.mock.calls.length);
  });
});

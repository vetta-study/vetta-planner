// @vitest-environment jsdom
// Students → Cohort (/admin/:slug/students): the full roster from
// GET /api/admin/students, the ?filter= chips the Overview's "Needs attention"
// rows link to, and the summary strip.

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiFetch } from "../lib/apiFetch.js";
import AdminCohort from "./AdminCohort.jsx";

// One getToken for every render, like Clerk's: a new one each render refetches forever.
const getToken = async () => "token";
vi.mock("@clerk/clerk-react", () => ({ useAuth: () => ({ getToken }) }));
vi.mock("../lib/apiFetch.js", async (importOriginal) => ({ ...(await importOriginal()), apiFetch: vi.fn() }));
vi.mock("../lib/api.js", () => ({ api: { logEvent: vi.fn(() => Promise.resolve()) } }));
vi.mock("../lib/posthog.js", () => ({ phCapture: vi.fn() }));
const tenant = { hideSubmit: true, featureFlags: {}, trackWord: "track" };
vi.mock("../hooks/useAdminTenant.js", () => ({ useAdminTenant: () => tenant }));
vi.mock("../components/AdminShell.jsx", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, AdminShell: ({ title, children }) => <main aria-label={title}>{children}</main> };
});

const DAY = 24 * 60 * 60 * 1000;
const ago = (days) => new Date(Date.now() - days * DAY).toISOString();

const student = (name, over = {}) => ({
  userId: `u-${name}`,
  name,
  email: `${name.toLowerCase()}@uni.nl`,
  planId: `p-${name}`,
  trackCode: "ASM",
  profileCode: null,
  totalEc: 62,
  hasPlan: true,
  complete: true,
  belowMinimum: false,
  overMaximum: false,
  blocked: false,
  lastActiveAt: ago(3),
  inactive: false,
  submission: null,
  ...over,
});

const ROSTER = {
  computedAt: new Date().toISOString(),
  ecMin: 60,
  ecMax: 65,
  verdictsAvailable: true,
  counts: { all: 4, blocked: 1, belowMinimum: 1, overMaximum: 0, complete: 1, noPlan: 1, inactive: 1 },
  students: [
    student("Zoe", { submission: { id: "s-9", status: "pending" } }),
    student("Ann", {
      totalEc: 40,
      complete: false,
      belowMinimum: true,
      blocked: true,
      lastActiveAt: ago(20),
      inactive: true,
    }),
    // An ID account: the generated ID stands in for the name, no email.
    student("K7M2-QX9P", {
      email: null,
      planId: null,
      totalEc: null,
      hasPlan: false,
      complete: null,
      belowMinimum: null,
      overMaximum: null,
      blocked: null,
      lastActiveAt: null,
    }),
    student("Ben"),
  ],
};

function Where() {
  const { pathname, search } = useLocation();
  return <div data-testid="where">{pathname + search}</div>;
}

function mount(url) {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <Routes>
        <Route path="/admin/:slug/students" element={<AdminCohort />} />
      </Routes>
      <Where />
    </MemoryRouter>
  );
}

let payload;
const bodyRows = () => within(screen.getByRole("table")).getAllByRole("row").slice(1);
const names = () => bodyRows().map((tr) => tr.querySelector("td div").textContent);
const chip = (label) => screen.getByRole("button", { name: new RegExp(`^${label}`) });

beforeEach(() => {
  payload = ROSTER;
  apiFetch.mockImplementation(async (url) => {
    if (url.startsWith("/api/admin/students")) return payload;
    throw new Error(`unexpected ${url}`);
  });
  tenant.hideSubmit = true;
  tenant.featureFlags = {};
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("Students → Cohort", () => {
  it("lists every student account, blocked first, from the admin roster", async () => {
    mount("/admin/tudelft/students");
    await screen.findByText("Ann");
    expect(apiFetch.mock.calls.map(([u]) => u)).toEqual(["/api/admin/students?tenant=tudelft"]);
    expect(names()).toEqual(["Ann", "Ben", "K7M2-QX9P", "Zoe"]);

    const [ann, , idRow, zoe] = bodyRows();
    expect(ann.textContent).toContain("ann@uni.nl");
    expect(ann.textContent).toContain("40 of 60–65");
    expect(ann.textContent).toContain("Below minimum");
    expect(ann.textContent).toContain("2 weeks ago");
    // The ID account shows only its ID: no email, no credits, never active.
    expect(idRow.querySelectorAll("td")[0].textContent).toBe("K7M2-QX9P");
    expect(idRow.textContent).toContain("No plan");
    expect(idRow.textContent).toContain("never");
    // A review link only where a submission exists.
    expect(within(ann).queryByRole("link")).toBeNull();
    expect(within(zoe).getByRole("link", { name: "Review" }).getAttribute("href")).toBe(
      "/admin/tudelft/students/review/p-Zoe?submission=s-9"
    );
  });

  it("shows each chip's count and filters by chip, keeping the choice in the URL", async () => {
    mount("/admin/tudelft/students");
    await screen.findByText("Ann");
    expect(chip("Blocked").textContent).toBe("Blocked1");
    expect(chip("Not started").textContent).toBe("Not started1");

    fireEvent.click(chip("Not started"));
    expect(names()).toEqual(["K7M2-QX9P"]);
    expect(screen.getByTestId("where").textContent).toBe("/admin/tudelft/students?filter=no-plan");
    expect(screen.getByText("1 of 4 students")).toBeTruthy();

    fireEvent.click(chip("Complete"));
    expect(names()).toEqual(["Ben", "Zoe"]);

    fireEvent.click(chip("All"));
    expect(names()).toHaveLength(4);
    expect(screen.getByTestId("where").textContent).toBe("/admin/tudelft/students");
  });

  it("opens the Overview's inactive link pre-filtered", async () => {
    mount("/admin/tudelft/students?filter=inactive");
    await screen.findByText("Ann");
    expect(names()).toEqual(["Ann"]);
    expect(chip("Inactive").getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByRole("note")).toBeNull();
  });

  it("opens a below-minimum link under the Blocked chip", async () => {
    mount("/admin/tudelft/students?filter=below-minimum");
    await screen.findByText("Ann");
    expect(names()).toEqual(["Ann"]);
    expect(chip("Blocked").getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Show all blocked" }));
    expect(screen.getByTestId("where").textContent).toBe("/admin/tudelft/students?filter=blocked");
  });

  it("keeps the list but disables status chips when plan checks are unavailable", async () => {
    payload = { ...ROSTER, verdictsAvailable: false };
    mount("/admin/tudelft/students?filter=blocked");
    await screen.findByText("Ann");
    expect(screen.getByRole("note").textContent).toBe("Plan checks are temporarily unavailable.");
    expect(names()).toHaveLength(4);
    expect(chip("Blocked").disabled).toBe(true);
    expect(chip("Complete").disabled).toBe(true);
    expect(chip("Inactive").disabled).toBe(false);
  });

  it("hides the summary strip where there is no submit step", async () => {
    mount("/admin/tudelft/students");
    await screen.findByText("Ann");
    expect(screen.queryByRole("region", { name: "Students summary" })).toBeNull();
  });

  it("counts submitted and not-submitted students where there is a submit step", async () => {
    tenant.hideSubmit = false;
    mount("/admin/tudelft/students");
    await screen.findByText("Ann");
    const strip = screen.getByRole("region", { name: "Students summary" });
    expect(within(strip).getByText("Submitted").nextElementSibling.textContent).toBe("1");
    // Ann and Ben have a plan and never submitted; the ID account has no plan.
    expect(within(strip).getByText("Not submitted").nextElementSibling.textContent).toBe("2");
  });

  it("does not show the pacing panel on the Cohort tab", async () => {
    tenant.featureFlags = { advisorRecovery: true };
    mount("/admin/tudelft/students");
    await screen.findByText("Ann");
    expect(screen.queryByText("Pacing Risk")).toBeNull();
  });
});

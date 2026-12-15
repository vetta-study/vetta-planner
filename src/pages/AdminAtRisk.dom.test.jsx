// @vitest-environment jsdom
// Students → At risk (/admin/:slug/students/at-risk): the pacing panel, shown
// only where the tenant has the advisorRecovery flag.

import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiFetch } from "../lib/apiFetch.js";
import AdminAtRisk from "./AdminAtRisk.jsx";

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

function mount(url) {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <Routes>
        <Route path="/admin/:slug/students/at-risk" element={<AdminAtRisk />} />
      </Routes>
    </MemoryRouter>
  );
}

beforeEach(() => {
  apiFetch.mockImplementation(async (url) => {
    if (url.startsWith("/api/admin/pacing-risk")) return { rows: [], rosterMode: "all" };
    throw new Error(`unexpected ${url}`);
  });
  tenant.featureFlags = {};
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("Students → At risk", () => {
  it("shows the pacing panel when the tenant has it", async () => {
    tenant.featureFlags = { advisorRecovery: true };
    mount("/admin/tudelft/students/at-risk");
    expect(await screen.findByText("No students in this roster yet.")).toBeTruthy();
    expect(apiFetch.mock.calls.map(([u]) => u).some((u) => u.startsWith("/api/admin/students"))).toBe(false);
  });

  it("explains itself when the tenant does not have it", async () => {
    mount("/admin/tudelft/students/at-risk");
    expect(screen.getByRole("note").textContent).toBe("The pacing check is not turned on for this programme.");
    expect(apiFetch).not.toHaveBeenCalled();
  });
});

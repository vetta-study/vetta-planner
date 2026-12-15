// @vitest-environment jsdom
// The review queue's bulk approve.
//
// After a bulk decision the page drops the decided rows locally instead of
// refetching. The copy from the fetch into local state must run once per fetch,
// or the decided rows come straight back on the next render.

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { apiFetch } from "../lib/apiFetch.js";
import AdminPlans from "./AdminPlans.jsx";

// One getToken for every render, like Clerk's: a new one each render refetches forever.
const getToken = async () => "token";
vi.mock("@clerk/clerk-react", () => ({
  useAuth: () => ({ getToken, userId: "me" }),
}));
vi.mock("../lib/apiFetch.js", () => ({ apiFetch: vi.fn() }));
vi.mock("../lib/api.js", () => ({ api: { logEvent: vi.fn(() => Promise.resolve()) } }));
vi.mock("../lib/posthog.js", () => ({ phCapture: vi.fn() }));
vi.mock("../hooks/useAdminTenant.js", () => ({
  useAdminTenant: () => ({ hideSubmit: false, trackWord: "track" }),
}));
// The review workflow is off on TUM; this is a tenant that runs it.
vi.mock("../lib/tenantFlags.js", async (importOriginal) => ({
  ...(await importOriginal()),
  _hideReviewDecisions: false,
}));
vi.mock("../components/AdminShell.jsx", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, AdminShell: ({ children }) => <div>{children}</div> };
});

const SUBMISSIONS = [
  {
    id: "s1",
    planId: "p1",
    planName: "Plan One",
    studentEmail: "one@x.com",
    status: "pending",
    submittedAt: "2026-09-01",
  },
  {
    id: "s2",
    planId: "p2",
    planName: "Plan Two",
    studentEmail: "two@x.com",
    status: "pending",
    submittedAt: "2026-09-02",
  },
];

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("AdminPlans bulk approve", () => {
  it("keeps an approved row out of the list", async () => {
    apiFetch.mockImplementation(async (path) =>
      path.startsWith("/api/admin/submissions") ? { submissions: SUBMISSIONS } : { ok: true }
    );
    render(
      <MemoryRouter initialEntries={["/admin/tudelft/students/review"]}>
        <Routes>
          <Route path="/admin/:slug/students/review" element={<AdminPlans />} />
        </Routes>
      </MemoryRouter>
    );

    fireEvent.click(await screen.findByLabelText("Select one@x.com"));
    fireEvent.click(screen.getByText("Approve all"));

    await waitFor(() => expect(screen.queryByText("Plan One")).toBeNull());
    expect(screen.getByText("Plan Two")).toBeTruthy();
    expect(apiFetch).toHaveBeenCalledWith(
      "/api/admin/review?tenant=tudelft",
      expect.objectContaining({ method: "POST", body: { submissionId: "s1", decision: "approved" } })
    );
  });
});

// @vitest-environment jsdom
// admin_plan_viewed — F4 step 3 (docs/analytics-spec.md §6).
//
// The risk this file guards is not "does it fire" but "does it fire for things
// the advisor never actually saw". This route renders on a 404 and on a
// permission failure exactly as it does on a real plan, and it remounts on
// every route-param change, so a naive mount effect would count all of that as
// advisor attention.

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiFetch } from "../lib/apiFetch.js";
import { trackEvent } from "../lib/track.js";
import { resetTrackOnce } from "../lib/trackOnce.js";
import AdminPlanDetail from "./AdminPlanDetail.jsx";

vi.mock("@clerk/clerk-react", () => ({
  useAuth: () => ({ getToken: async () => "token" }),
}));
vi.mock("../lib/apiFetch.js", () => ({ apiFetch: vi.fn() }));
vi.mock("../hooks/useAdminTenant.js", () => ({
  useAdminTenant: () => ({ trackWord: "track", hideSubmit: false, featureFlags: {}, rulesConfig: {} }),
}));
// Only the sink is mocked — the real once-per-session guard runs.
vi.mock("../lib/track.js", () => ({ trackEvent: vi.fn() }));

const PLAN = { id: "plan-1", name: "Alice's plan", trackCode: "ASM" };

beforeEach(() => {
  sessionStorage.clear();
  resetTrackOnce();
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  sessionStorage.clear();
  resetTrackOnce();
});

function mount(planId = "plan-1", search = "") {
  return render(
    <MemoryRouter initialEntries={[`/admin/tum/students/review/${planId}${search}`]}>
      <Routes>
        <Route path="/admin/:slug/students/review/:planId" element={<AdminPlanDetail />} />
      </Routes>
    </MemoryRouter>
  );
}

const viewed = () =>
  vi
    .mocked(trackEvent)
    .mock.calls.filter((c) => c[0] === "admin_plan_viewed")
    .map((c) => c[1]);

describe("admin_plan_viewed", () => {
  it("fires once when a plan loads, carrying the plan id", async () => {
    apiFetch.mockResolvedValue({ plan: PLAN, courses: [] });
    mount();
    await waitFor(() => expect(viewed()).toHaveLength(1));
    expect(viewed()[0]).toEqual({ plan_id: "plan-1", from: "direct" });
  });

  // The difference between this event and admin_submission_opened
  // (src/pages/AdminPlans.jsx:82) is precisely which of these two paths the
  // advisor took; without it the two events are the same number twice.
  // The bug this catches shipped as an intermittent red: the load effect had no
  // cleanup, so a run that resumed after unmount still fired. In the suite it
  // showed up as this file's LATER cases seeing an extra event from an earlier
  // one; in production it means an advisor who clicks a plan and navigates away
  // before it loads is counted as having viewed it.
  it("does not fire when the advisor leaves before the plan loads", async () => {
    let release;
    apiFetch.mockImplementation(
      () =>
        new Promise((r) => {
          release = () => r({ plan: PLAN, courses: [] });
        })
    );
    const { unmount } = mount();
    unmount();
    release();
    await new Promise((r) => setTimeout(r, 0));
    expect(viewed()).toEqual([]);
  });

  it("tags a view reached from the review queue as 'queue'", async () => {
    apiFetch.mockResolvedValue({ plan: PLAN, courses: [], submission: { id: "s1", status: "pending" } });
    mount("plan-1", "?submission=s1");
    await waitFor(() => expect(viewed()).toHaveLength(1));
    expect(viewed()[0]).toEqual({ plan_id: "plan-1", from: "queue" });
  });

  it("does not fire again on re-render", async () => {
    apiFetch.mockResolvedValue({ plan: PLAN, courses: [] });
    const { rerender } = mount();
    await waitFor(() => expect(viewed()).toHaveLength(1));
    for (let i = 0; i < 3; i++) {
      rerender(
        <MemoryRouter initialEntries={["/admin/tum/students/review/plan-1"]}>
          <Routes>
            <Route path="/admin/:slug/students/review/:planId" element={<AdminPlanDetail />} />
          </Routes>
        </MemoryRouter>
      );
    }
    expect(viewed()).toHaveLength(1);
  });

  it("fires once under StrictMode's double mount", async () => {
    apiFetch.mockResolvedValue({ plan: PLAN, courses: [] });
    const { StrictMode } = await import("react");
    render(
      <StrictMode>
        <MemoryRouter initialEntries={["/admin/tum/students/review/plan-1"]}>
          <Routes>
            <Route path="/admin/:slug/students/review/:planId" element={<AdminPlanDetail />} />
          </Routes>
        </MemoryRouter>
      </StrictMode>
    );
    await waitFor(() => expect(viewed()).toHaveLength(1));
  });

  it("does not fire again when the advisor returns to the same plan in one session", async () => {
    apiFetch.mockResolvedValue({ plan: PLAN, courses: [] });
    mount();
    await waitFor(() => expect(viewed()).toHaveLength(1));
    cleanup();
    mount();
    await waitFor(() => expect(screen.queryByText("Loading plan…")).toBeNull());
    expect(viewed()).toHaveLength(1);
  });

  it("counts a different plan as a different view", async () => {
    apiFetch.mockResolvedValue({ plan: PLAN, courses: [] });
    mount("plan-1");
    await waitFor(() => expect(viewed()).toHaveLength(1));
    cleanup();
    apiFetch.mockResolvedValue({ plan: { ...PLAN, id: "plan-2" }, courses: [] });
    mount("plan-2");
    await waitFor(() => expect(viewed()).toHaveLength(2));
    expect(viewed().map((p) => p.plan_id)).toEqual(["plan-1", "plan-2"]);
  });

  // A 404 renders this route too. Counting it would put plans that do not
  // exist into a metric whose whole purpose is advisor attention per student.
  it("does not fire when the fetch fails", async () => {
    apiFetch.mockRejectedValue(new Error("403 Access denied"));
    mount();
    await waitFor(() => expect(screen.queryByText("Loading plan…")).toBeNull());
    expect(viewed()).toHaveLength(0);
  });

  it("does not fire when the plan comes back empty", async () => {
    apiFetch.mockResolvedValue({ plan: null, courses: [] });
    mount();
    await waitFor(() => expect(screen.getByText("Plan not found.")).toBeTruthy());
    expect(viewed()).toHaveLength(0);
  });

  // The advisor is looking at a named student's coursework. The event may
  // record which plan, never whose or what is in it.
  it("carries no student identity and no plan contents", async () => {
    apiFetch.mockResolvedValue({
      plan: { ...PLAN, name: "Alice Smith" },
      courses: [{ code: "AE1110", name: "Aerospace Design" }],
      submission: { id: "s1", studentEmail: "alice@tudelft.nl" },
    });
    mount("plan-1", "?submission=s1");
    await waitFor(() => expect(viewed()).toHaveLength(1));
    expect(Object.keys(viewed()[0]).sort()).toEqual(["from", "plan_id"]);
    const serialised = JSON.stringify(viewed()[0]);
    expect(serialised).not.toContain("alice");
    expect(serialised).not.toContain("Alice");
    expect(serialised).not.toContain("AE1110");
  });
});

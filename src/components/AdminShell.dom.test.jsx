// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AdminAccessContext } from "../hooks/useAdminAccess.js";
import { apiFetch } from "../lib/apiFetch.js";
import { trackEvent } from "../lib/track.js";
import { resetTrackOnce } from "../lib/trackOnce.js";
import { AdminShell } from "./AdminShell.jsx";

vi.mock("../lib/apiFetch.js", () => ({ apiFetch: vi.fn() }));
// Only the sink is mocked — lib/trackOnce.js runs for real, so these cases
// exercise the actual dedupe rather than a stub of it.
vi.mock("../lib/track.js", () => ({ trackEvent: vi.fn() }));

beforeEach(() => {
  sessionStorage.clear();
  resetTrackOnce();
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.resetModules();
  sessionStorage.clear();
  resetTrackOnce();
});

function renderShell(slug = "tenant", { isOwner, path = `/admin/${slug}`, ...props } = {}) {
  const shell = (
    <MemoryRouter initialEntries={[path]}>
      <AdminShell slug={slug} title="Dashboard" {...props}>
        <div>content</div>
      </AdminShell>
    </MemoryRouter>
  );
  return render(
    isOwner === undefined ? (
      shell
    ) : (
      <AdminAccessContext.Provider value={{ isOwner }}>{shell}</AdminAccessContext.Provider>
    )
  );
}

const eventsOf = (type) =>
  vi
    .mocked(trackEvent)
    .mock.calls.filter((c) => c[0] === type)
    .map((c) => c[1]);

describe("AdminShell navigation", () => {
  const railNames = () =>
    Array.from(screen.getByRole("navigation", { name: "Admin navigation" }).querySelectorAll("a")).map((a) =>
      a.getAttribute("aria-label")
    );

  it("offers the four sections, Settings last, then the way back", async () => {
    apiFetch.mockResolvedValue({ slug: "tenant", featureFlags: {} });
    renderShell("tenant", { isOwner: false });
    expect(railNames()).toEqual(["Overview", "Students", "Courses", "Settings", "Back to planner"]);
    expect(screen.getByRole("link", { name: "Courses" }).getAttribute("href")).toBe("/admin/tenant/courses");
    expect(screen.getByRole("link", { name: "Settings" }).getAttribute("href")).toBe("/admin/tenant/settings");
  });

  it("hides Health from a tenant admin (monitor-incidents is owner-only)", async () => {
    apiFetch.mockResolvedValue({ slug: "tenant", featureFlags: {} });
    renderShell("tenant", { isOwner: false });
    expect(screen.queryByRole("link", { name: "Health" })).toBeNull();
  });

  it("hides Health when rendered outside AdminGuard's access context (fails closed)", async () => {
    apiFetch.mockResolvedValue({ slug: "tenant", featureFlags: {} });
    renderShell("tenant");
    expect(screen.queryByRole("link", { name: "Health" })).toBeNull();
  });

  it("shows Health to the platform owner, after Settings", async () => {
    apiFetch.mockResolvedValue({ slug: "tenant", featureFlags: {} });
    renderShell("tenant", { isOwner: true });
    expect(screen.getByRole("link", { name: "Health" }).getAttribute("href")).toBe("/admin/tenant/health");
    expect(railNames().slice(3, 5)).toEqual(["Settings", "Health"]);
  });

  it("names the page after its section and marks the rail item current", async () => {
    apiFetch.mockResolvedValue({ slug: "tenant", featureFlags: {} });
    renderShell("tenant", { path: "/admin/tenant/settings/timetable", title: "Timetable" });
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Settings");
    expect(screen.getByRole("link", { name: "Settings" }).getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("link", { name: "Overview" }).getAttribute("aria-current")).toBeNull();
  });

  it("shows the Settings sub-tabs with the current one marked", async () => {
    apiFetch.mockResolvedValue({ slug: "tenant", featureFlags: {} });
    renderShell("tenant", { path: "/admin/tenant/settings/catalogue" });
    const links = Array.from(screen.getByRole("navigation", { name: "Settings pages" }).querySelectorAll("a"));
    expect(links.map((a) => a.textContent)).toEqual([
      "People & access",
      "Course catalogue",
      "Timetable",
      "Activity log",
    ]);
    expect(links.find((a) => a.getAttribute("aria-current") === "page").textContent).toBe("Course catalogue");
  });

  it("shows the review queue on a tenant that runs the submit workflow", async () => {
    apiFetch.mockResolvedValue({ slug: "delft-like", featureFlags: { hideSubmit: false } });
    renderShell("delft-like", { path: "/admin/delft-like/students/review/p1", title: "Plan p1" });
    await waitFor(() => expect(screen.getByRole("link", { name: "Review queue" })).toBeTruthy());
    // Longest match wins: Cohort (/students) is not current on a review sub-page.
    expect(screen.getByRole("link", { name: "Review queue" }).getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("link", { name: "Cohort" }).getAttribute("aria-current")).toBeNull();
  });

  it("drops the review queue when the tenant has no submit workflow", async () => {
    // The queue can only ever be empty on such a tenant — a nav entry to a
    // permanently empty page reads as a broken product to a stakeholder
    // clicking around unsupervised.
    apiFetch.mockResolvedValue({ slug: "no-submit", featureFlags: { hideSubmit: true } });
    renderShell("no-submit", { path: "/admin/no-submit/students" });
    await waitFor(() => expect(screen.queryByRole("link", { name: "Review queue" })).toBeNull());
    // A single remaining tab is no choice at all, so there is no strip.
    expect(screen.queryByRole("navigation", { name: "Students pages" })).toBeNull();
    expect(screen.getByRole("link", { name: "Students" })).toBeTruthy();
  });

  it("links the breadcrumb to parentPath and names it after the sub-tab", async () => {
    apiFetch.mockResolvedValue({ slug: "crumb", featureFlags: { hideSubmit: false } });
    renderShell("crumb", {
      path: "/admin/crumb/students/review/p1",
      title: "Plan of student 7",
      parentPath: "/admin/crumb/students/review",
      parentLabel: "Review queue",
    });
    const crumb = await screen.findByRole("link", { name: "‹ Review queue" });
    expect(crumb.getAttribute("href")).toBe("/admin/crumb/students/review");
    expect(screen.getByText("Plan of student 7")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Students");
  });

  it("falls back to the page title outside a known section", async () => {
    apiFetch.mockResolvedValue({ slug: "tenant", featureFlags: {} });
    renderShell("tenant", { path: "/admin/tenant/unknown", title: "Something" });
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Something");
  });

  it("keeps the console usable when the tenant fetch fails", async () => {
    apiFetch.mockRejectedValue(new Error("network down"));
    renderShell("offline-tenant");
    await waitFor(() => expect(screen.getByRole("link", { name: "Overview" })).toBeTruthy());
    expect(screen.getByText("content")).toBeTruthy();
  });
});

// F4 step 1 (docs/analytics-spec.md §6). The shell is where "an advisor showed
// up" is observable, and also the component most at risk of counting it wrong:
// it remounts on every admin nav click and twice more under StrictMode.
describe("admin_logged_in", () => {
  it("fires once on arrival, with the tenant", async () => {
    apiFetch.mockResolvedValue({ slug: "tum", featureFlags: {} });
    renderShell("tum");
    await waitFor(() => expect(eventsOf("admin_logged_in")).toHaveLength(1));
    expect(eventsOf("admin_logged_in")[0]).toEqual({ tenant: "tum" });
  });

  it("does not fire again when the shell re-renders", async () => {
    apiFetch.mockResolvedValue({ slug: "tum", featureFlags: {} });
    const { rerender } = renderShell("tum");
    await waitFor(() => expect(eventsOf("admin_logged_in")).toHaveLength(1));
    for (let i = 0; i < 3; i++) {
      rerender(
        <MemoryRouter initialEntries={["/admin/tum"]}>
          <AdminShell slug="tum" title={`Dashboard ${i}`} count={i}>
            <div>content</div>
          </AdminShell>
        </MemoryRouter>
      );
    }
    expect(eventsOf("admin_logged_in")).toHaveLength(1);
  });

  // Clicking through Dashboard → Students → Courses unmounts and remounts this
  // shell each time. Three page views is still one visit.
  it("does not fire again when the admin navigates to another admin page", async () => {
    apiFetch.mockResolvedValue({ slug: "tum", featureFlags: {} });
    renderShell("tum");
    await waitFor(() => expect(eventsOf("admin_logged_in")).toHaveLength(1));
    cleanup();
    renderShell("tum");
    cleanup();
    renderShell("tum");
    expect(eventsOf("admin_logged_in")).toHaveLength(1);
  });

  // StrictMode mounts every component twice. A bare mount effect double-counts
  // every advisor visit before the code ever reaches a user.
  it("fires once under StrictMode's double mount", async () => {
    apiFetch.mockResolvedValue({ slug: "tum", featureFlags: {} });
    const { StrictMode } = await import("react");
    render(
      <StrictMode>
        <MemoryRouter initialEntries={["/admin/tum"]}>
          <AdminShell slug="tum" title="Dashboard">
            <div>content</div>
          </AdminShell>
        </MemoryRouter>
      </StrictMode>
    );
    await waitFor(() => expect(eventsOf("admin_logged_in")).toHaveLength(1));
  });

  // An owner who administers two tenants is a separate engagement signal for
  // each — the per-tenant metric would otherwise silently drop the second.
  it("counts each tenant separately", async () => {
    apiFetch.mockResolvedValue({ slug: "tum", featureFlags: {} });
    renderShell("tum");
    await waitFor(() => expect(eventsOf("admin_logged_in")).toHaveLength(1));
    cleanup();
    renderShell("tudelft");
    await waitFor(() => expect(eventsOf("admin_logged_in")).toHaveLength(2));
    expect(eventsOf("admin_logged_in").map((p) => p.tenant)).toEqual(["tum", "tudelft"]);
  });

  it("carries no student or advisor identity", async () => {
    apiFetch.mockResolvedValue({ slug: "tum", featureFlags: {} });
    renderShell("tum");
    await waitFor(() => expect(eventsOf("admin_logged_in")).toHaveLength(1));
    expect(Object.keys(eventsOf("admin_logged_in")[0])).toEqual(["tenant"]);
  });
});

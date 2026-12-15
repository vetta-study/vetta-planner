// @vitest-environment jsdom
//
// The guide's page shell (06-spec §4.2, §10.2; AC-32): flag off or unknown
// slug → NotFound; index 403 → NonMemberCard; 401 → session-expired card;
// otherwise the landing page inside the chrome with Shortlist (n).

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ tenant: null, tenantStatus: 200, indexStatus: 200, apiFetch: null }));

vi.mock("../lib/track.js", () => ({ trackEvent: vi.fn() }));
vi.mock("@clerk/clerk-react", () => ({
  useUser: () => ({ user: { primaryEmailAddress: { emailAddress: "s-7kq4m9xp@anon.vetta.study" } } }),
  useClerk: () => ({ signOut: vi.fn() }),
}));
vi.mock("../lib/apiFetch.js", async (importOriginal) => {
  const actual = await importOriginal();
  h.apiFetch = vi.fn(async (url) => {
    if (url.startsWith("/api/tenants")) {
      if (h.tenantStatus !== 200) throw new actual.HTTPError("x", h.tenantStatus);
      return h.tenant;
    }
    if (url.startsWith("/api/studyguide/index")) {
      if (h.indexStatus !== 200) throw new actual.HTTPError("x", h.indexStatus);
      return { v: "1", tenant: "tudelft-ide", courses: [] };
    }
    throw new Error(`unexpected ${url}`);
  });
  return { ...actual, apiFetch: (...args) => h.apiFetch(...args) };
});

import Studyguide from "./Studyguide.jsx";

const TENANT = {
  slug: "tudelft-ide",
  name: "TU Delft IDE",
  featureFlags: { studyguide: true, softTheme: true },
  displayConfig: { termScheme: { count: 4 }, studyguide: { academicYear: "2026-27" } },
  rulesConfig: { minTotalEC: 120 },
  tracks: [{ code: "DFI", name: "MSc Design for Interaction" }],
};

function open(path = "/tudelft-ide/guide") {
  window.history.pushState({}, "", path);
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/:tenant/guide/*" element={<Studyguide />} />
      </Routes>
    </MemoryRouter>
  );
}

beforeEach(() => {
  h.tenant = structuredClone(TENANT);
  h.tenantStatus = 200;
  h.indexStatus = 200;
  h.apiFetch.mockClear();
});

afterEach(cleanup);

describe("Studyguide page", () => {
  it("renders the landing page in the chrome, with the skip link and Shortlist (0)", async () => {
    open();
    expect((await screen.findByRole("heading", { level: 1 })).textContent).toBe("Study guide");
    expect(screen.getByRole("link", { name: "Skip to main content" }).getAttribute("href")).toBe("#main");
    expect(screen.getByRole("button", { name: /Shortlist \(0\)/ })).toBeTruthy();
    expect(screen.getByRole("link", { name: /MSc Design for Interaction/ })).toBeTruthy();
    expect(screen.getByText("Academic year 2026-27")).toBeTruthy();
    await waitFor(() => expect(document.title).toContain("study guide"));
  });

  it("featureFlags.studyguide off → NotFound (AC-32)", async () => {
    h.tenant.featureFlags.studyguide = false;
    open();
    expect(await screen.findByText("Page not found")).toBeTruthy();
    expect(h.apiFetch.mock.calls.some(([url]) => url.startsWith("/api/studyguide"))).toBe(false);
  });

  it("a junk flag value is not 'on': only a literal true enables the guide", async () => {
    h.tenant.featureFlags.studyguide = "yes";
    open();
    expect(await screen.findByText("Page not found")).toBeTruthy();
  });

  it("unknown slug (404 from /api/tenants) → NotFound", async () => {
    h.tenantStatus = 404;
    open("/nowhere/guide");
    expect(await screen.findByText("Page not found")).toBeTruthy();
  });

  it("index 403 → NonMemberCard naming the ID account by its pseudonym", async () => {
    h.indexStatus = 403;
    open();
    expect(await screen.findByText("You're signed in as s-7kq4m9xp, which isn't part of TU Delft IDE.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Switch account" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Shortlist \(/ })).toBeNull();
  });

  it("index 401 → the session-expired card with Reload", async () => {
    h.indexStatus = 401;
    open();
    expect(await screen.findByText("Your session has expired. Reload the page.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Reload" })).toBeTruthy();
  });

  it("an unknown sub-route inside the guide → the guide's own not-found card", async () => {
    open("/tudelft-ide/guide/nothing-here");
    expect(await screen.findByText("Page not found")).toBeTruthy();
    expect(screen.getByRole("searchbox")).toBeTruthy();
  });
});

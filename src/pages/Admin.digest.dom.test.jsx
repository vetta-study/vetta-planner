// @vitest-environment jsdom
// admin_ai_digest_viewed — the one admin-AI surface a server-side event cannot
// see (docs/analytics-spec.md §5.7).
//
// The other two admin AI actions always reach the model, so
// api/_lib/admin/ai.js's logAiCallEvent already records each of them as an
// `ai_call` row — which is why admin_ai_assistant_asked and admin_ai_coach_run
// were left unwired rather than duplicated here. The digest is the exception:
// its cache-hit early-returns (api/_lib/admin/ai.js:184, 190, 209) serve the
// stored text without calling the model and therefore write nothing at all, so
// every view served from the 1-hour cache is invisible server-side.
//
// `cache_hit` is the whole point of the event, so these cases pin that it
// reports what the SERVER said rather than what the button did.

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiFetch } from "../lib/apiFetch.js";
import { trackEvent } from "../lib/track.js";
import Admin from "./Admin.jsx";

// One stable object: a fresh getToken per render would re-run the fetch effect.
vi.mock("@clerk/clerk-react", () => {
  const auth = { getToken: async () => "token", isLoaded: true, isSignedIn: true };
  return { useAuth: () => auth };
});
vi.mock("../lib/apiFetch.js", () => ({ apiFetch: vi.fn() }));
vi.mock("../hooks/useAdminTenant.js", () => ({
  useAdminTenant: () => ({
    hideSubmit: false,
    termLabel: "Quarter",
    trackWord: "track",
    featureFlags: {},
    rulesConfig: {},
  }),
}));
vi.mock("../lib/track.js", () => ({ trackEvent: vi.fn() }));

// A minimal Overview payload (docs/design/admin-overview-contract.md).
const OVERVIEW = {
  rangeDays: 30,
  cohort: {
    studentAccounts: 2,
    studentsWithPlan: 2,
    completeStudents: 0,
    pctComplete: null,
    ecMin: 60,
    ecMax: 65,
    suppressed: true,
  },
  tiles: null,
  weeklyActive: [],
  attention: [],
};

function routeApiFetch({ cached, digest = "Brief text", fail = false }) {
  apiFetch.mockImplementation(async (url) => {
    if (url.includes("/api/admin/digest")) {
      if (fail) throw new Error("502 upstream");
      return { digest, cachedAt: "2026-08-29T09:00:00Z", cached };
    }
    return OVERVIEW;
  });
}

beforeEach(() => {
  sessionStorage.clear();
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  sessionStorage.clear();
});

async function mountAdmin() {
  render(
    <MemoryRouter initialEntries={["/admin/tum"]}>
      <Routes>
        <Route path="/admin/:slug" element={<Admin />} />
      </Routes>
    </MemoryRouter>
  );
  // The brief sits behind a collapsed disclosure; opening it must not fetch.
  const toggle = await screen.findByRole("button", { name: /Cohort brief/ });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  await waitFor(() => expect(screen.getByRole("button", { name: "Generate brief" })).toBeTruthy());
  expect(apiFetch.mock.calls.some(([url]) => url.includes("/api/admin/digest"))).toBe(false);
}

const digestViews = () =>
  vi
    .mocked(trackEvent)
    .mock.calls.filter((c) => c[0] === "admin_ai_digest_viewed")
    .map((c) => c[1]);

describe("admin_ai_digest_viewed", () => {
  it("does not fire on page load — the brief is not shown until asked for", async () => {
    routeApiFetch({ cached: false });
    await mountAdmin();
    expect(digestViews()).toHaveLength(0);
  });

  it("fires once when the brief is generated fresh, with cache_hit false", async () => {
    routeApiFetch({ cached: false });
    await mountAdmin();
    fireEvent.click(screen.getByRole("button", { name: "Generate brief" }));
    await waitFor(() => expect(digestViews()).toHaveLength(1));
    expect(digestViews()[0]).toEqual({ cache_hit: false, tenant: "tum" });
  });

  // The case that exists nowhere else: no ai_call row is written on this path,
  // so without this event a cached view leaves no trace anywhere.
  it("fires with cache_hit true when the server served the cached brief", async () => {
    routeApiFetch({ cached: true });
    await mountAdmin();
    fireEvent.click(screen.getByRole("button", { name: "Generate brief" }));
    await waitFor(() => expect(digestViews()).toHaveLength(1));
    expect(digestViews()[0]).toEqual({ cache_hit: true, tenant: "tum" });
  });

  it("does not fire when the digest request fails", async () => {
    routeApiFetch({ cached: false, fail: true });
    await mountAdmin();
    fireEvent.click(screen.getByRole("button", { name: "Generate brief" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Generate brief" })).toBeTruthy());
    expect(digestViews()).toHaveLength(0);
  });

  it("carries only the cache flag and the tenant — never the brief text", async () => {
    routeApiFetch({ cached: true, digest: "Enrolment in AE4130 is collapsing" });
    await mountAdmin();
    fireEvent.click(screen.getByRole("button", { name: "Generate brief" }));
    await waitFor(() => expect(digestViews()).toHaveLength(1));
    expect(Object.keys(digestViews()[0]).sort()).toEqual(["cache_hit", "tenant"]);
    expect(JSON.stringify(digestViews()[0])).not.toContain("AE4130");
  });
});

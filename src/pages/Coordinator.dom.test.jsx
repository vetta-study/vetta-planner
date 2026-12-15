// @vitest-environment jsdom
// /coordinator/:slug?token=... — token-gated aggregate view. Pins the shared
// KPICard / Section rendering and the error states.

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiFetch } from "../lib/apiFetch.js";
import Coordinator from "./Coordinator.jsx";

vi.mock("../lib/apiFetch.js", async (importOriginal) => ({ ...(await importOriginal()), apiFetch: vi.fn() }));
vi.mock("../components/ChromeBar.jsx", () => ({ ChromeBar: () => null }));
vi.mock("../hooks/useAdminTenant.js", () => ({ useAdminTenant: () => ({ trackWord: "track" }) }));

const PAYLOAD = {
  tenant: { name: "TU Delft" },
  stats: {
    avgEc: 62,
    completionRate: 26,
    newVsReturning: { new: 3, returning: 9 },
    trackDistribution: [{ trackCode: "ASM", count: 7 }],
    topElectives: [{ courseCode: "AE4903", count: 12 }],
    wauTrend: [{ week: "2026-09-21", wau: 5 }],
  },
};

function renderAt(url) {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <Routes>
        <Route path="/coordinator/:slug" element={<Coordinator />} />
      </Routes>
    </MemoryRouter>
  );
}

beforeEach(() => {
  apiFetch.mockReset();
  sessionStorage.clear();
});
afterEach(cleanup);

describe("Coordinator", () => {
  it("renders KPI tiles and sections from the aggregate payload", async () => {
    apiFetch.mockResolvedValue(PAYLOAD);
    renderAt("/coordinator/tudelft?token=abc");
    expect(await screen.findByText("Avg. EC per plan")).toBeTruthy();
    expect(screen.getByText("62")).toBeTruthy();
    expect(screen.getByText("26%")).toBeTruthy();
    expect(screen.getByText("Track distribution")).toBeTruthy();
    expect(screen.getByText("Top electives")).toBeTruthy();
    expect(screen.getByText("AE4903")).toBeTruthy();
    expect(screen.getByText("Weekly active students (last 8 weeks)")).toBeTruthy();
  });

  it("shows the missing-token message without calling the API", async () => {
    renderAt("/coordinator/tudelft");
    expect(await screen.findByText(/Missing access token/)).toBeTruthy();
    expect(apiFetch).not.toHaveBeenCalled();
  });

  // OPEN-39: the token must leave the address bar and never ride in a request URL.
  it("sends the token as a Bearer header, never in the request URL, and drops it from the address bar", async () => {
    apiFetch.mockResolvedValue(PAYLOAD);
    let seen;
    function Spy() {
      seen = useLocation();
      return null;
    }
    render(
      <MemoryRouter initialEntries={["/coordinator/tudelft?token=secret-abc&x=1"]}>
        <Routes>
          <Route
            path="/coordinator/:slug"
            element={
              <>
                <Coordinator />
                <Spy />
              </>
            }
          />
        </Routes>
      </MemoryRouter>
    );
    await screen.findByText("Avg. EC per plan");
    const [url, opts] = apiFetch.mock.calls[0];
    expect(url).not.toMatch(/secret-abc|token=/);
    expect(opts.headers.Authorization).toBe("Bearer secret-abc");
    await waitFor(() => expect(seen.search).toBe("?x=1"));
  });

  it("keeps working after a reload in the same tab (token kept per tab)", async () => {
    apiFetch.mockResolvedValue(PAYLOAD);
    renderAt("/coordinator/tudelft?token=keep-me");
    await screen.findByText("Avg. EC per plan");
    cleanup();
    apiFetch.mockClear();
    renderAt("/coordinator/tudelft");
    await screen.findByText("Avg. EC per plan");
    expect(apiFetch.mock.calls[0][1].headers.Authorization).toBe("Bearer keep-me");
  });

  it("shows the expired-link message", async () => {
    apiFetch.mockRejectedValue(new Error("Invalid or expired token"));
    renderAt("/coordinator/tudelft?token=old");
    expect(await screen.findByText("Access link expired")).toBeTruthy();
  });
});

// @vitest-environment jsdom
// Admin › Settings › Integrations (docs/integrations/03-spec.md §I1.6): flag
// gate, disabled-with-reason run buttons, a dry run opening the Changes table,
// "Apply selected" sending exactly the ticked fields, the stale notice, and
// the stacked phone layout.

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiFetch } from "../lib/apiFetch.js";
import AdminIntegrations from "./AdminIntegrations.jsx";

// A stable getToken, as Clerk's is: useAdminFetch refetches when it changes.
const auth = vi.hoisted(() => ({ getToken: async () => "token" }));
vi.mock("@clerk/clerk-react", () => ({ useAuth: () => auth }));
vi.mock("../lib/apiFetch.js", () => ({ apiFetch: vi.fn() }));
const tenantHook = vi.hoisted(() => ({ featureFlags: { integrations: true } }));
vi.mock("../hooks/useAdminTenant.js", () => ({
  useAdminTenant: () => ({ featureFlags: tenantHook.featureFlags, ready: true, rulesConfig: {}, displayConfig: {} }),
}));
vi.mock("../components/AdminShell.jsx", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, AdminShell: ({ children }) => <div>{children}</div> };
});

const CONNECTION = {
  slug: "fx",
  label: "Sandbox fixture",
  provider: "fixture",
  status: "dry_run",
  schedule: "manual",
  nextRunAt: null,
  hasSecret: false,
  requiresSecret: false,
  serverSafe: true,
  entities: ["session"],
  lastRun: null,
};
const RUN = {
  id: 5,
  dryRun: true,
  status: "succeeded",
  counts: { session: { fetched: 2, created: 1, conflicts: 1 } },
  errors: [],
  preview: {
    truncated: false,
    items: [
      {
        entity: "session",
        externalId: "950|A|lecture|1",
        local: { table: "timetable_sessions", id: 7, code: "MW1420" },
        action: "conflict",
        fields: {
          room: { local: "ADMIN ROOM", remote: "MW 0009", policy: "overwrite", outcome: "conflict", localHash: "h" },
        },
      },
      {
        entity: "course",
        externalId: "M-1",
        local: { table: "courses", id: 1, code: "MW1420" },
        action: "conflict",
        fields: {
          name: { local: "Fluid Mechanics", remote: "Other", policy: "propose", outcome: "conflict", localHash: "h" },
        },
      },
    ],
  },
};

const KEY_ROW = {
  id: 3,
  label: "Timetabling office",
  keyPrefix: "vk_live_abcdefghij",
  scopes: ["catalogue:read"],
  createdAt: "2026-10-01T00:00:00Z",
  lastUsedAt: null,
  expiresAt: null,
  revokedAt: null,
  requestsToday: 12,
  status: "active",
};
const NEW_KEY = `vk_live_abcdefghij_${"k".repeat(43)}`;

function route(path) {
  if (path.startsWith("/api/admin/integrations-api-keys")) return { keys: [KEY_ROW] };
  if (path === "/api/admin/integrations-api-key-create") return { key: NEW_KEY, apiKey: KEY_ROW };
  if (path === "/api/admin/integrations-api-key-revoke") return { apiKey: { ...KEY_ROW, status: "revoked" } };
  if (path.startsWith("/api/admin/integrations-list")) return { connections: [CONNECTION] };
  if (path.startsWith("/api/admin/integrations-runs")) return { runs: [] };
  if (path === "/api/admin/integrations-start") return { run: RUN };
  if (path === "/api/admin/integrations-accept")
    return { applied: 0, stale: [{ entity: "session", externalId: "x" }], refused: [] };
  throw new Error(`unexpected ${path}`);
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={["/admin/tum-sandbox/settings/integrations"]}>
      <Routes>
        <Route path="/admin/:slug/settings/integrations" element={<AdminIntegrations />} />
      </Routes>
    </MemoryRouter>
  );
}

beforeEach(() => {
  apiFetch.mockImplementation(async (path) => route(path));
  window.innerWidth = 1280;
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  tenantHook.featureFlags = { integrations: true };
});

describe("AdminIntegrations", () => {
  it("shows a note and fetches nothing while the flag is off", async () => {
    tenantHook.featureFlags = {};
    renderPage();
    expect(await screen.findByText("Integrations are not enabled for this institution.")).toBeTruthy();
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it("lists connections; a dry-run-only connection cannot Run now, and says why", async () => {
    renderPage();
    expect(await screen.findByText("Sandbox fixture")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Run now" }).disabled).toBe(true);
    expect(screen.getByRole("button", { name: "Dry run" }).disabled).toBe(false);
    expect(screen.getAllByText("Dry run only").length).toBeGreaterThan(0);
  });

  it("starts a dry run, shows the Changes, and applies exactly the ticked fields", async () => {
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Dry run" }));
    await waitFor(() =>
      expect(apiFetch).toHaveBeenCalledWith(
        "/api/admin/integrations-start",
        expect.objectContaining({ method: "POST", body: { tenant: "tum-sandbox", connection: "fx", dryRun: true } })
      )
    );
    const panel = await screen.findByRole("region", { name: "Run details" });
    expect(within(panel).getAllByText("Admin edit kept").length).toBeGreaterThan(0);
    // Course rows are shown but cannot be selected in I1.
    expect(within(panel).getAllByRole("checkbox")).toHaveLength(1);
    fireEvent.click(within(panel).getByRole("checkbox"));
    fireEvent.click(within(panel).getByRole("button", { name: "Apply selected" }));
    await waitFor(() =>
      expect(apiFetch).toHaveBeenCalledWith(
        "/api/admin/integrations-accept",
        expect.objectContaining({
          body: {
            tenant: "tum-sandbox",
            runId: 5,
            items: [{ entity: "session", externalId: "950|A|lecture|1", field: "room" }],
          },
        })
      )
    );
    expect(await screen.findByText("1 changes were made since this preview. Run the dry run again.")).toBeTruthy();
  });

  it("stacks connections as cards at phone width", async () => {
    window.innerWidth = 390;
    renderPage();
    await screen.findByText("Sandbox fixture");
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.getByRole("button", { name: "Dry run" }).style.minHeight).toBe("44px");
  });

  it("hides the API keys tab without publicApi", async () => {
    renderPage();
    await screen.findByText("Sandbox fixture");
    expect(screen.queryByRole("tab", { name: "API keys" })).toBeNull();
  });

  it("creates a key, shows it once, and forgets it on Done", async () => {
    tenantHook.featureFlags = { integrations: true, publicApi: true };
    renderPage();
    fireEvent.click(await screen.findByRole("tab", { name: "API keys" }));
    expect(await screen.findByText("Timetabling office")).toBeTruthy();
    const form = screen.getByRole("form", { name: "Create API key" });
    fireEvent.change(within(form).getByLabelText("Label"), { target: { value: "Office" } });
    fireEvent.click(within(form).getByRole("checkbox", { name: /Rooms/ }));
    fireEvent.click(within(form).getByRole("button", { name: "Create key" }));
    await waitFor(() =>
      expect(apiFetch).toHaveBeenCalledWith(
        "/api/admin/integrations-api-key-create",
        expect.objectContaining({
          body: { tenant: "tum-sandbox", label: "Office", scopes: ["catalogue:read", "rooms:read"], expiresAt: null },
        })
      )
    );
    const notice = await screen.findByRole("region", { name: "New API key" });
    expect(within(notice).getByText("This key is shown only once. Store it in your password manager.")).toBeTruthy();
    expect(within(notice).getByRole("textbox").value).toBe(NEW_KEY);
    fireEvent.click(within(notice).getByRole("button", { name: "Done" }));
    expect(screen.queryByDisplayValue(NEW_KEY)).toBeNull();
    expect(screen.getByRole("form", { name: "Create API key" })).toBeTruthy();
  });

  it("revokes a key after confirmation", async () => {
    tenantHook.featureFlags = { integrations: true, publicApi: true };
    vi.spyOn(window, "confirm").mockReturnValue(true);
    renderPage();
    fireEvent.click(await screen.findByRole("tab", { name: "API keys" }));
    fireEvent.click(await screen.findByRole("button", { name: "Revoke" }));
    await waitFor(() =>
      expect(apiFetch).toHaveBeenCalledWith(
        "/api/admin/integrations-api-key-revoke",
        expect.objectContaining({ body: { tenant: "tum-sandbox", id: 3 } })
      )
    );
  });

  // /api/v1 answers on publicApi alone: with integrations off a leaked key must
  // still be revocable here, though no new key can be created.
  it("with integrations off but publicApi on, lists and revokes keys but offers no create", async () => {
    tenantHook.featureFlags = { publicApi: true };
    vi.spyOn(window, "confirm").mockReturnValue(true);
    renderPage();
    fireEvent.click(await screen.findByRole("tab", { name: "API keys" }));
    expect(await screen.findByText("Timetabling office")).toBeTruthy();
    expect(screen.queryByRole("form", { name: "Create API key" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Revoke" }));
    await waitFor(() =>
      expect(apiFetch).toHaveBeenCalledWith(
        "/api/admin/integrations-api-key-revoke",
        expect.objectContaining({ body: { tenant: "tum-sandbox", id: 3 } })
      )
    );
  });

  it("closes the run panel on Escape", async () => {
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Dry run" }));
    await screen.findByRole("region", { name: "Run details" });
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("region", { name: "Run details" })).toBeNull());
  });
});

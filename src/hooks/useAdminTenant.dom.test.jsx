// @vitest-environment jsdom
// The admin console never runs the student boot path (hydrateTenantConfig), so
// every tenant check here has to come off the fetched tenant row. The intake
// kill switch was the case that got this wrong: AdminUsers read
// tenantFlags.getIntakeConfig(), whose module-level value nothing in /admin
// ever sets, so it was permanently false and the coordinator
// intake-correction column could not render for any tenant.
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiFetch } from "../lib/apiFetch.js";
import { useAdminTenant } from "./useAdminTenant.js";

vi.mock("../lib/apiFetch.js", () => ({ apiFetch: vi.fn() }));

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(cleanup);

describe("useAdminTenant — intakeEnabled", () => {
  it("is true when the tenant row carries the flag", async () => {
    apiFetch.mockResolvedValue({ featureFlags: { intakeChoice: true }, rulesConfig: {}, displayConfig: {} });
    // A fresh slug per test — the hook keeps a module-level per-slug cache.
    const { result } = renderHook(() => useAdminTenant("tenant-on"));
    await waitFor(() => expect(result.current.intakeEnabled).toBe(true));
  });

  it("is false when the tenant row does not carry it", async () => {
    apiFetch.mockResolvedValue({ featureFlags: {}, rulesConfig: {}, displayConfig: {} });
    const { result } = renderHook(() => useAdminTenant("tenant-off"));
    await waitFor(() => expect(result.current.featureFlags).toEqual({}));
    expect(result.current.intakeEnabled).toBe(false);
  });

  it("is false before the row arrives, and stays false if the fetch fails", async () => {
    apiFetch.mockRejectedValue(new Error("500"));
    const { result } = renderHook(() => useAdminTenant("tenant-broken"));
    expect(result.current.intakeEnabled).toBe(false);
    await waitFor(() => expect(apiFetch).toHaveBeenCalled());
    expect(result.current.intakeEnabled).toBe(false);
  });

  it("treats a non-boolean flag value as off", async () => {
    apiFetch.mockResolvedValue({ featureFlags: { intakeChoice: "true" }, rulesConfig: {}, displayConfig: {} });
    const { result } = renderHook(() => useAdminTenant("tenant-stringy"));
    await waitFor(() => expect(result.current.featureFlags.intakeChoice).toBe("true"));
    expect(result.current.intakeEnabled).toBe(false);
  });
});

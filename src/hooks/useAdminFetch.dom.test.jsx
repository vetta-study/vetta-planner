// @vitest-environment jsdom
// Tests for useAdminFetch — shared "load a JSON path with Clerk auth" hook for
// admin pages, built on apiFetch(). The cancellation case matters: a stale
// response from a request superseded by a dep change (e.g. tenant slug
// switched mid-flight) must never overwrite state for the request that
// replaced it — see src/pages/AdminCurriculum.jsx's ~1164 version, which this
// hook generalizes.
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiFetch } from "../lib/apiFetch.js";
import { useAdminFetch } from "./useAdminFetch.js";

vi.mock("../lib/apiFetch.js", () => ({ apiFetch: vi.fn() }));

// Stable across renders, the way Clerk's useAuth().getToken() is in practice —
// AdminCurriculum.jsx's own effect deps include getToken (line ~1183), which
// only works because Clerk memoizes it. A fresh arrow function per render
// would never let the effect settle, same as any other unstable dep.
const getToken = async () => "t";

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(cleanup);

describe("useAdminFetch", () => {
  it("starts loading, then resolves with data", async () => {
    apiFetch.mockResolvedValue({ rows: [1, 2, 3] });
    const { result } = renderHook(() => useAdminFetch("/api/admin/x", { getToken }));
    expect(result.current.loading).toBe(true);
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.data).toEqual({ rows: [1, 2, 3] });
    expect(result.current.error).toBe(null);
  });

  it("surfaces the error message on a rejected fetch", async () => {
    apiFetch.mockRejectedValue(new Error("HTTP 500"));
    const { result } = renderHook(() => useAdminFetch("/api/admin/x", { getToken }));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.error).toBe("HTTP 500");
    expect(result.current.data).toBe(null);
  });

  it("does not fetch when disabled", () => {
    renderHook(() => useAdminFetch("/api/admin/x", { getToken, enabled: false }));
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it("re-fetches when reload() is called", async () => {
    apiFetch.mockResolvedValue({ rows: [] });
    const { result } = renderHook(() => useAdminFetch("/api/admin/x", { getToken }));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(apiFetch).toHaveBeenCalledTimes(1);
    result.current.reload();
    await waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(2));
  });

  it("ignores a stale response after the path changes mid-flight", async () => {
    let resolveFirst;
    apiFetch.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFirst = resolve;
        })
    );
    apiFetch.mockImplementation(async (path) => {
      if (path === "/api/admin/second") return { rows: ["second"] };
      return { rows: ["first"] };
    });

    const { result, rerender } = renderHook(({ path }) => useAdminFetch(path, { getToken }), {
      initialProps: { path: "/api/admin/first" },
    });

    // Switch to a new path before the first request resolves.
    rerender({ path: "/api/admin/second" });
    await waitFor(() => expect(result.current.data).toEqual({ rows: ["second"] }));

    // The stale first response arrives late — it must not clobber state.
    resolveFirst({ rows: ["first"] });
    await new Promise((r) => setTimeout(r, 0));
    expect(result.current.data).toEqual({ rows: ["second"] });
  });
});

// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockGetIntake = vi.fn();
const mockSetIntake = vi.fn();
vi.mock("../lib/api.js", () => ({
  api: {
    backendEnabled: true,
    getIntake: (...a) => mockGetIntake(...a),
    setIntake: (...a) => mockSetIntake(...a),
  },
}));

import { hydrateTenantConfig } from "../lib/tenantFlags.js";
import { useIntake } from "./useIntake.js";

beforeEach(() => {
  vi.clearAllMocks();
  // The hook now asks only when the TENANT config says the feature exists —
  // see the comment in useIntake.js. Without this every case below would
  // correctly skip the fetch and assert nothing.
  hydrateTenantConfig({ slug: "tudelft", rulesConfig: {}, featureFlags: { intakeChoice: true }, displayConfig: {} });
  mockGetIntake.mockResolvedValue({ intake: "autumn", intakeSetAt: null, springOffset: 0, enabled: false });
  mockSetIntake.mockResolvedValue({ intake: "spring", intakeSetAt: "2026-09-08T00:00:00.000Z" });
});

afterEach(cleanup);

describe("useIntake", () => {
  it("never fetches, and stays at offset 0, while signed out", async () => {
    const { result } = renderHook(() => useIntake("tudelft", false, true));
    expect(mockGetIntake).not.toHaveBeenCalled();
    expect(result.current.offset).toBe(0);
    expect(result.current.needsChoice).toBe(false);
  });

  it("is offset 0 for a flag-off tenant even when the row says spring", async () => {
    mockGetIntake.mockResolvedValue({ intake: "spring", intakeSetAt: null, springOffset: 2, enabled: false });
    const { result } = renderHook(() => useIntake("tudelft", true, true));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.offset).toBe(0);
    // ...and the picker never opens either: the flag is the kill switch.
    expect(result.current.needsChoice).toBe(false);
  });

  it("derives the tenant's spring offset once the flag is on", async () => {
    mockGetIntake.mockResolvedValue({ intake: "spring", intakeSetAt: null, springOffset: 2, enabled: true });
    const { result } = renderHook(() => useIntake("tudelft", true, true));
    await waitFor(() => expect(result.current.offset).toBe(2));
    expect(result.current.needsChoice).toBe(true);
  });

  it("keeps an autumn student at offset 0 on a configured tenant", async () => {
    mockGetIntake.mockResolvedValue({
      intake: "autumn",
      intakeSetAt: "2026-09-08T00:00:00.000Z",
      springOffset: 2,
      enabled: true,
    });
    const { result } = renderHook(() => useIntake("tudelft", true, true));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.offset).toBe(0);
    expect(result.current.needsChoice).toBe(false);
  });

  it("falls back to today's behaviour when the read fails", async () => {
    mockGetIntake.mockRejectedValue(new Error("offline"));
    const { result } = renderHook(() => useIntake("tudelft", true, true));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.offset).toBe(0);
    expect(result.current.needsChoice).toBe(false);
    // A guess, so not "known" — but settled, so nothing waits on it forever.
    expect(result.current.offsetKnown).toBe(false);
    expect(result.current.offsetSettled).toBe(true);
  });

  it("is settled only once the read has answered", async () => {
    let answer;
    mockGetIntake.mockReturnValue(
      new Promise((r) => {
        answer = r;
      })
    );
    const { result } = renderHook(() => useIntake("tudelft", true, true));
    expect(result.current.offsetSettled).toBe(false);
    await act(async () => answer({ intake: "autumn", intakeSetAt: null, springOffset: 0, enabled: true }));
    expect(result.current.offsetKnown).toBe(true);
    expect(result.current.offsetSettled).toBe(true);
  });

  it("writes the answer and stops asking, applying the new offset", async () => {
    mockGetIntake.mockResolvedValue({ intake: "autumn", intakeSetAt: null, springOffset: 1, enabled: true });
    const { result } = renderHook(() => useIntake("tum", true, true));
    await waitFor(() => expect(result.current.needsChoice).toBe(true));
    await act(async () => {
      await result.current.setIntake("spring");
    });
    expect(mockSetIntake).toHaveBeenCalledWith("tum", "spring");
    expect(result.current.intake).toBe("spring");
    expect(result.current.offset).toBe(1);
    expect(result.current.needsChoice).toBe(false);
  });

  it("does not re-open the modal when the write fails", async () => {
    mockGetIntake.mockResolvedValue({ intake: "autumn", intakeSetAt: null, springOffset: 1, enabled: true });
    mockSetIntake.mockRejectedValue(new Error("409"));
    const { result } = renderHook(() => useIntake("tum", true, true));
    await waitFor(() => expect(result.current.needsChoice).toBe(true));
    await act(async () => {
      await result.current.setIntake("spring");
    });
    // Re-asking would put the student in a modal loop they cannot escape.
    expect(result.current.needsChoice).toBe(false);
  });

  // Switching is allowed since 2026-09-08, so a rejected write is a REAL
  // divergence now, not a harmless one: the planner would lay out columns at an
  // offset the saved plan was never moved to. It has to roll back.
  it("rolls the value back to the last read when a change is rejected", async () => {
    mockGetIntake.mockResolvedValue({
      intake: "spring",
      intakeSetAt: "2026-09-01T00:00:00.000Z",
      springOffset: 2,
      enabled: true,
    });
    mockSetIntake.mockRejectedValue(new Error("409"));
    const { result } = renderHook(() => useIntake("tudelft", true, true));
    await waitFor(() => expect(result.current.offset).toBe(2));
    let r;
    await act(async () => {
      r = await result.current.setIntake("autumn");
    });
    expect(r.ok).toBe(false);
    expect(result.current.intake).toBe("spring");
    expect(result.current.offset).toBe(2);
    // ...but the student is not thrown back into the blocking first-run modal.
    expect(result.current.needsChoice).toBe(false);
  });

  it("reports ok and the moved count on a successful change", async () => {
    mockGetIntake.mockResolvedValue({
      intake: "autumn",
      intakeSetAt: "2026-09-01T00:00:00.000Z",
      springOffset: 2,
      enabled: true,
    });
    mockSetIntake.mockResolvedValue({
      intake: "spring",
      intakeSetAt: "2026-09-08T00:00:00.000Z",
      moved: 3,
      stranded: ["ODD-101"],
    });
    const { result } = renderHook(() => useIntake("tudelft", true, true));
    await waitFor(() => expect(result.current.loading).toBe(false));
    let r;
    await act(async () => {
      r = await result.current.setIntake("spring");
    });
    // `offset` rides along so the caller can re-place its own plan: App.jsx's
    // `.then` closure still holds the PRE-click offset, and without this the
    // local plan keeps its old columns while the server has already moved the
    // saved one — which the next debounced save then overwrites.
    expect(r).toEqual({ moved: 3, stranded: ["ODD-101"], ok: true, offset: 2 });
    expect(result.current.offset).toBe(2);
  });

  it("reports offset 0 for an autumn answer and null when the write fails", async () => {
    mockGetIntake.mockResolvedValue({
      intake: "spring",
      intakeSetAt: "2026-09-01T00:00:00.000Z",
      springOffset: 2,
      enabled: true,
    });
    mockSetIntake.mockResolvedValue({ intake: "autumn", intakeSetAt: "2026-09-08T00:00:00.000Z" });
    const { result } = renderHook(() => useIntake("tudelft", true, true));
    await waitFor(() => expect(result.current.loading).toBe(false));
    let r;
    await act(async () => {
      r = await result.current.setIntake("autumn");
    });
    expect(r.offset).toBe(0);

    // A failed write must report null, not 0 — 0 is a real offset the caller
    // would act on; null means "nothing landed, do not touch the plan".
    mockSetIntake.mockRejectedValue(new Error("500"));
    const second = renderHook(() => useIntake("tudelft", true, true));
    await waitFor(() => expect(second.result.current.loading).toBe(false));
    let failed;
    await act(async () => {
      failed = await second.result.current.setIntake("spring");
    });
    expect(failed.offset).toBeNull();
  });

  it("reports offset 0 when the tenant kill switch is off", async () => {
    mockGetIntake.mockResolvedValue({ intake: "autumn", intakeSetAt: null, springOffset: 2, enabled: false });
    mockSetIntake.mockResolvedValue({ intake: "spring", intakeSetAt: "2026-09-08T00:00:00.000Z" });
    const { result } = renderHook(() => useIntake("tudelft", true, true));
    await waitFor(() => expect(result.current.loading).toBe(false));
    let r;
    await act(async () => {
      r = await result.current.setIntake("spring");
    });
    expect(r.offset).toBe(0);
  });

  it("coerces an unknown server value to autumn", async () => {
    mockGetIntake.mockResolvedValue({ intake: "winter", intakeSetAt: null, springOffset: 2, enabled: true });
    const { result } = renderHook(() => useIntake("tudelft", true, true));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.intake).toBe("autumn");
    expect(result.current.offset).toBe(0);
  });

  // One uncacheable, DB-hitting request per page load per signed-in student,
  // on every tenant, to learn something the client had already been told by
  // the tenants row it fetched anyway. On the October TUM pilot that is the
  // whole cohort.
  it("never asks the server on a tenant without the feature", async () => {
    hydrateTenantConfig({ slug: "tum", rulesConfig: {}, featureFlags: { intakeChoice: false }, displayConfig: {} });
    const { result } = renderHook(() => useIntake("tum", true, true));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(mockGetIntake).not.toHaveBeenCalled();
    // ...and the student is on today's behaviour, not a guess.
    expect(result.current.offset).toBe(0);
    expect(result.current.needsChoice).toBe(false);
  });

  // _intakeChoice is false until hydrateTenantConfig() runs. Checking it before
  // then would skip the fetch on a tenant that DOES have the feature, and the
  // student would never be asked at all — a silent, permanent failure.
  it("waits for the tenant config instead of assuming the feature is off", async () => {
    mockGetIntake.mockResolvedValue({ intake: "spring", intakeSetAt: null, springOffset: 2, enabled: true });
    const { result, rerender } = renderHook(({ ready }) => useIntake("tudelft", true, ready), {
      initialProps: { ready: false },
    });
    expect(mockGetIntake).not.toHaveBeenCalled();
    expect(result.current.offset).toBe(0);
    rerender({ ready: true });
    await waitFor(() => expect(mockGetIntake).toHaveBeenCalledWith("tudelft"));
    await waitFor(() => expect(result.current.offset).toBe(2));
  });
});

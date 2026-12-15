// @vitest-environment jsdom
// usePersonalCalendar: no request with the flag off; status, then the events of
// the term on screen (capped at 180 days); the layer toggle; connect re-reads
// the status; disconnect clears everything; a failed status hides the feature.

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockApi = vi.hoisted(() => ({
  backendEnabled: true,
  personalCalendarStatus: vi.fn(),
  personalCalendarEvents: vi.fn(),
  personalCalendarCourses: vi.fn(),
  personalCalendarAction: vi.fn(),
}));
vi.mock("../lib/api.js", () => ({ api: mockApi }));
vi.mock("../lib/track.js", () => ({ trackEvent: vi.fn() }));

import { usePersonalCalendar } from "./usePersonalCalendar.js";

const TERM = { id: 7, lectureStart: "2026-10-12", lectureEnd: "2027-07-25", timezone: "Europe/Berlin" };
const TODAY = "2026-10-20";
const EVENT = { id: 1, startsAt: "2026-10-12T08:00:00Z", endsAt: "2026-10-12T09:00:00Z", title: "X" };

beforeEach(() => {
  mockApi.personalCalendarStatus.mockResolvedValue({ connected: true, status: "ok", lastSuccessAt: "a" });
  mockApi.personalCalendarEvents.mockResolvedValue({ events: [EVENT] });
  mockApi.personalCalendarAction.mockResolvedValue({ status: "ok", eventCount: 1, matched: 1 });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("usePersonalCalendar", () => {
  it("makes no request while the feature is off", async () => {
    const { result } = renderHook(() =>
      usePersonalCalendar({ enabled: false, slug: "tum", terms: [TERM], today: TODAY })
    );
    await act(async () => {});
    expect(mockApi.personalCalendarStatus).not.toHaveBeenCalled();
    expect(result.current.available).toBe(false);
    expect(result.current.events).toEqual([]);
  });

  it("reads the status, then the term's events within 180 days, and filters them by the layer", async () => {
    const { result } = renderHook(() =>
      usePersonalCalendar({ enabled: true, slug: "tum", terms: [TERM], today: TODAY })
    );
    await waitFor(() => expect(result.current.events).toEqual([EVENT]));
    expect(result.current.available).toBe(true);
    expect(mockApi.personalCalendarEvents).toHaveBeenCalledWith("tum", "2026-10-12", "2027-04-09");
    act(() => result.current.setLayerOn(false));
    expect(result.current.events).toEqual([]);
  });

  it("reads the events of every plan term, so plan-wide clashes do not depend on the tab on screen", async () => {
    const WS = { id: 1, lectureStart: "2026-10-19", lectureEnd: "2027-02-12" };
    const SS = { id: 2, lectureStart: "2027-04-19", lectureEnd: "2027-07-23" };
    const PAST = { id: 3, lectureStart: "2024-10-14", lectureEnd: "2025-02-07" }; // nothing is kept that old
    const FAR = { id: 4, lectureStart: "2028-04-17", lectureEnd: "2028-07-21" }; // nor that far ahead
    const ws = { ...EVENT, id: 1 };
    const ss = { ...EVENT, id: 2, startsAt: "2027-05-03T08:00:00Z", endsAt: "2027-05-03T09:00:00Z" };
    mockApi.personalCalendarEvents.mockImplementation(async (_slug, from) => ({
      events: from === WS.lectureStart ? [ws] : [ss, ws],
    }));
    const { result } = renderHook(() =>
      usePersonalCalendar({ enabled: true, slug: "tum", terms: [WS, SS, PAST, FAR], today: TODAY })
    );
    await waitFor(() => expect(result.current.events.map((e) => e.id).sort()).toEqual([1, 2]));
    expect(mockApi.personalCalendarEvents.mock.calls.map((c) => [c[1], c[2]])).toEqual([
      ["2026-10-19", "2027-02-12"],
      ["2027-04-19", "2027-07-23"],
    ]);
  });

  it("keeps the terms that loaded when one term's read fails", async () => {
    const WS = { id: 1, lectureStart: "2026-10-19", lectureEnd: "2027-02-12" };
    const SS = { id: 2, lectureStart: "2027-04-19", lectureEnd: "2027-07-23" };
    mockApi.personalCalendarEvents.mockImplementation(async (_slug, from) => {
      if (from === SS.lectureStart) throw Object.assign(new Error("Too many requests"), { status: 429 });
      return { events: [EVENT] };
    });
    const { result } = renderHook(() =>
      usePersonalCalendar({ enabled: true, slug: "tum", terms: [WS, SS], today: TODAY })
    );
    await waitFor(() => expect(mockApi.personalCalendarEvents).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(result.current.events).toEqual([EVENT]));
  });

  it("hides the feature when the status read fails (404 flag off server-side)", async () => {
    mockApi.personalCalendarStatus.mockRejectedValueOnce(Object.assign(new Error("Not found"), { status: 404 }));
    const { result } = renderHook(() =>
      usePersonalCalendar({ enabled: true, slug: "tum", terms: [TERM], today: TODAY })
    );
    await act(async () => {});
    expect(result.current.available).toBe(false);
    expect(mockApi.personalCalendarEvents).not.toHaveBeenCalled();
  });

  it("connect sends the link once and re-reads the status; disconnect clears", async () => {
    const { result } = renderHook(() =>
      usePersonalCalendar({ enabled: true, slug: "tum", terms: [TERM], today: TODAY })
    );
    await waitFor(() => expect(result.current.events).toHaveLength(1));
    await act(async () => {
      await result.current.connect("https://campus.tum.de/x");
    });
    expect(mockApi.personalCalendarAction).toHaveBeenCalledWith("tum", {
      action: "connect",
      url: "https://campus.tum.de/x",
    });
    expect(mockApi.personalCalendarStatus).toHaveBeenCalledTimes(2);
    await act(async () => {
      await result.current.disconnect();
    });
    expect(mockApi.personalCalendarAction).toHaveBeenLastCalledWith("tum", { action: "disconnect" });
    expect(result.current.status).toEqual({ connected: false });
    expect(result.current.events).toEqual([]);
  });
});

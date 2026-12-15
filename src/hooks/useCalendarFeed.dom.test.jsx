// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../lib/api.js";
import { trackEvent } from "../lib/track.js";
import { useCalendarFeed } from "./useCalendarFeed.js";

vi.mock("../lib/track.js", () => ({ trackEvent: vi.fn() }));
vi.mock("../lib/api.js", () => ({ api: { timetableFeed: vi.fn() } }));

const A = "11111111-1111-1111-1111-111111111111";
const B = "22222222-2222-2222-2222-222222222222";
const OFF = { active: false, createdAt: null, lastFetchedAt: null };
const ON = { active: true, createdAt: "2026-10-04T10:00:00.000Z", lastFetchedAt: null };

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("useCalendarFeed", () => {
  it("creates for the current plan, returns the path once, and tracks with no payload", async () => {
    api.timetableFeed.mockResolvedValue({ feed: ON, path: "/api/calendar/x.ics?lang=de" });
    const { result } = renderHook(() => useCalendarFeed({ slug: "tum", planId: A, initial: OFF }));
    expect(result.current.feed).toEqual(OFF);
    let path;
    await act(async () => {
      path = await result.current.createFeed("de");
    });
    expect(path).toBe("/api/calendar/x.ics?lang=de");
    expect(api.timetableFeed).toHaveBeenCalledWith({ tenant: "tum", action: "feed-create", planId: A, lang: "de" });
    expect(result.current.feed).toEqual(ON);
    expect(trackEvent).toHaveBeenCalledWith("timetable_feed_created", {});
  });

  it("never carries plan A's status over to plan B", async () => {
    api.timetableFeed.mockResolvedValue({ feed: ON, path: "/p" });
    const { result, rerender } = renderHook((p) => useCalendarFeed(p), {
      initialProps: { slug: "tum", planId: A, initial: OFF },
    });
    await act(async () => {
      await result.current.createFeed("en");
    });
    rerender({ slug: "tum", planId: B, initial: OFF });
    expect(result.current.feed).toEqual(OFF);
  });

  it("revokes and tracks; a failure rejects so the sheet can show its error", async () => {
    api.timetableFeed.mockResolvedValueOnce({ feed: OFF });
    const { result } = renderHook(() => useCalendarFeed({ slug: "tum", planId: A, initial: ON }));
    await act(async () => {
      await result.current.revokeFeed();
    });
    expect(api.timetableFeed).toHaveBeenCalledWith({ tenant: "tum", action: "feed-revoke", planId: A });
    expect(result.current.feed).toEqual(OFF);
    expect(trackEvent).toHaveBeenCalledWith("timetable_feed_revoked", {});
    api.timetableFeed.mockRejectedValueOnce(new Error("500"));
    await expect(result.current.revokeFeed()).rejects.toThrow("500");
  });
});

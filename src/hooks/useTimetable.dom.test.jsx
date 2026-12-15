// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getTimetable = vi.fn();
const saveTimetableSettings = vi.fn();
vi.mock("../lib/api.js", () => ({
  api: {
    backendEnabled: true,
    getTimetable: (...a) => getTimetable(...a),
    saveTimetableSettings: (...a) => saveTimetableSettings(...a),
  },
}));
vi.mock("../lib/track.js", () => ({ trackEvent: vi.fn() }));

import { useTimetable } from "./useTimetable.js";

const TERM = {
  id: 7,
  label: "WiSe 2026/27",
  academicYear: 2026,
  catalogueSlot: 1,
  lectureStart: "2026-10-12",
  lectureEnd: "2099-02-05",
  holidays: [],
  timezone: "Europe/Berlin",
  status: "published",
};
const DATA = {
  slotsPerYear: 2,
  terms: [TERM],
  sessions: [
    {
      id: 1,
      termId: 7,
      courseCode: "AAA",
      kind: "lecture",
      groupLabel: null,
      weekday: 1,
      startMin: 600,
      endMin: 720,
      weeks: null,
      room: null,
      note: null,
      revision: 0,
    },
    {
      id: 2,
      termId: 7,
      courseCode: "BBB",
      kind: "lecture",
      groupLabel: null,
      weekday: 1,
      startMin: 660,
      endMin: 780,
      weeks: null,
      room: null,
      note: null,
      revision: 0,
    },
  ],
  exams: [],
  settings: null,
};
const ID_A = "11111111-1111-1111-1111-111111111111";
const ID_B = "22222222-2222-2222-2222-222222222222";
const PLAN = [
  { course: { code: "AAA", name: "A", ec: 5, span: 1 }, assignedQ: 1 },
  { course: { code: "BBB", name: "B", ec: 5, span: 1 }, assignedQ: 1 },
];

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  getTimetable.mockResolvedValue(DATA);
  saveTimetableSettings.mockResolvedValue({});
});
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("useTimetable", () => {
  it("does nothing when the flag is off", () => {
    const { result } = renderHook(() =>
      useTimetable({ enabled: false, slug: "tum", planId: null, plan: PLAN, n: 4, offset: 0 })
    );
    expect(result.current.available).toBe(false);
    expect(getTimetable).not.toHaveBeenCalled();
  });

  it("offers only legal anchor columns, then finds the clash after the anchor is set", async () => {
    const { result } = renderHook(() =>
      useTimetable({ enabled: true, slug: "tum", planId: null, plan: PLAN, n: 4, offset: 0 })
    );
    await waitFor(() => expect(result.current.available).toBe(true));
    expect(result.current.anchorChoices).toEqual([1, 3]);
    expect(result.current.anchor).toBeNull();
    act(() => result.current.setAnchorColumn(1));
    expect(result.current.anchor).toEqual({ academicYear: 2026, slot: 1, period: 1 });
    expect([...result.current.clashCodes.keys()].sort()).toEqual(["AAA", "BBB"]);
  });

  it("without a server plan id nothing is saved; with one, saving is debounced", async () => {
    const { result, rerender } = renderHook((p) => useTimetable(p), {
      initialProps: { enabled: true, slug: "tum", planId: null, plan: PLAN, n: 4, offset: 0 },
    });
    await waitFor(() => expect(result.current.available).toBe(true));
    act(() => result.current.setAnchorColumn(1));
    await act(async () => vi.advanceTimersByTime(1000));
    expect(saveTimetableSettings).not.toHaveBeenCalled();

    rerender({
      enabled: true,
      slug: "tum",
      planId: "11111111-1111-1111-1111-111111111111",
      plan: PLAN,
      n: 4,
      offset: 0,
    });
    await waitFor(() => expect(getTimetable).toHaveBeenCalledTimes(2));
    act(() => result.current.setGroup("AAA", "tutorial", "A"));
    await act(async () => vi.advanceTimersByTime(1000));
    expect(saveTimetableSettings).toHaveBeenCalledTimes(1);
    expect(saveTimetableSettings.mock.calls[0][0]).toMatchObject({
      tenant: "tum",
      action: "settings-save",
      planId: "11111111-1111-1111-1111-111111111111",
    });
  });

  it("keeps the same empty lists across renders when disabled (PlanChecklist memo)", () => {
    const { result, rerender } = renderHook((p) => useTimetable(p), {
      initialProps: { enabled: false, slug: "tum", planId: null, plan: PLAN, n: 4, offset: 0 },
    });
    const first = result.current;
    rerender({ enabled: false, slug: "tum", planId: null, plan: [...PLAN], n: 4, offset: 0 });
    expect(result.current.clashList).toBe(first.clashList);
    expect(result.current.views).toBe(first.views);
    expect(result.current.clashCodes).toBe(first.clashCodes);
  });

  it("saves an anchor picked before the plan had a server id once the id arrives", async () => {
    const { result, rerender } = renderHook((p) => useTimetable(p), {
      initialProps: { enabled: true, slug: "tum", planId: null, plan: PLAN, n: 4, offset: 0 },
    });
    await waitFor(() => expect(result.current.available).toBe(true));
    act(() => result.current.setAnchorColumn(3));
    rerender({ enabled: true, slug: "tum", planId: ID_A, plan: PLAN, n: 4, offset: 0 });
    await waitFor(() => expect(getTimetable).toHaveBeenCalledTimes(2));
    await act(async () => vi.advanceTimersByTime(1000));
    expect(saveTimetableSettings).toHaveBeenCalledTimes(1);
    expect(saveTimetableSettings.mock.calls[0][0]).toMatchObject({
      planId: ID_A,
      anchor: { academicYear: 2026, slot: 1, period: 3 },
    });
    expect(result.current.anchor).toEqual({ academicYear: 2026, slot: 1, period: 3 });
  });

  // A group picked less than SAVE_DELAY_MS before leaving the page used to be
  // dropped: cleanup cleared the timer instead of sending the save.
  it("flushes a pending save on unmount instead of dropping it", async () => {
    const { result, unmount } = renderHook(() =>
      useTimetable({ enabled: true, slug: "tum", planId: ID_A, plan: PLAN, n: 4, offset: 0 })
    );
    await waitFor(() => expect(result.current.available).toBe(true));
    act(() => result.current.setGroup("AAA", "tutorial", "A"));
    await act(async () => vi.advanceTimersByTime(300));
    expect(saveTimetableSettings).not.toHaveBeenCalled();

    unmount();
    expect(saveTimetableSettings).toHaveBeenCalledTimes(1);
    expect(saveTimetableSettings.mock.calls[0][0]).toMatchObject({
      planId: ID_A,
      groups: { AAA: { tutorial: "A" } },
    });
    await act(async () => vi.advanceTimersByTime(1000));
    expect(saveTimetableSettings).toHaveBeenCalledTimes(1);
  });

  it("flushes a pending save to the old plan when the plan id changes", async () => {
    const { result, rerender } = renderHook((p) => useTimetable(p), {
      initialProps: { enabled: true, slug: "tum", planId: ID_A, plan: PLAN, n: 4, offset: 0 },
    });
    await waitFor(() => expect(result.current.available).toBe(true));
    act(() => result.current.setGroup("AAA", "tutorial", "A"));
    rerender({ enabled: true, slug: "tum", planId: ID_B, plan: PLAN, n: 4, offset: 0 });
    expect(saveTimetableSettings).toHaveBeenCalledTimes(1);
    expect(saveTimetableSettings.mock.calls[0][0]).toMatchObject({ planId: ID_A });
    await act(async () => vi.advanceTimersByTime(1000));
    expect(saveTimetableSettings).toHaveBeenCalledTimes(1);
  });

  it("switching to a different saved plan drops the previous plan's anchor and groups", async () => {
    const { result, rerender } = renderHook((p) => useTimetable(p), {
      initialProps: { enabled: true, slug: "tum", planId: ID_A, plan: PLAN, n: 4, offset: 0 },
    });
    await waitFor(() => expect(result.current.available).toBe(true));
    act(() => result.current.setAnchorColumn(1));
    act(() => result.current.setGroup("AAA", "tutorial", "A"));
    expect(result.current.anchor).not.toBeNull();

    getTimetable.mockResolvedValue({ ...DATA, settings: { anchor: null, groups: { BBB: { lab: "2" } } } });
    rerender({ enabled: true, slug: "tum", planId: ID_B, plan: PLAN, n: 4, offset: 0 });
    await waitFor(() => expect(result.current.groups).toEqual({ BBB: { lab: "2" } }));
    expect(result.current.anchor).toBeNull();
  });

  // handleClearPlan goes A -> null -> B. The null step used to keep A's
  // settings, and B then "carried over" A's anchor and groups as if they had
  // been picked on a new unsaved plan.
  it("A -> null -> B writes nothing of A's into B", async () => {
    const { result, rerender } = renderHook((p) => useTimetable(p), {
      initialProps: { enabled: true, slug: "tum", planId: ID_A, plan: PLAN, n: 4, offset: 0 },
    });
    await waitFor(() => expect(result.current.available).toBe(true));
    act(() => result.current.setAnchorColumn(1));
    act(() => result.current.setGroup("AAA", "tutorial", "A"));
    await act(async () => vi.advanceTimersByTime(1000));
    expect(saveTimetableSettings).toHaveBeenCalledTimes(1);

    rerender({ enabled: true, slug: "tum", planId: null, plan: PLAN, n: 4, offset: 0 });
    expect(result.current.anchor).toBeNull();
    await waitFor(() => expect(getTimetable).toHaveBeenCalledTimes(2));
    rerender({ enabled: true, slug: "tum", planId: ID_B, plan: PLAN, n: 4, offset: 0 });
    await waitFor(() => expect(getTimetable).toHaveBeenCalledTimes(3));
    await act(async () => vi.advanceTimersByTime(1000));
    expect(saveTimetableSettings.mock.calls.filter((c) => c[0].planId === ID_B)).toEqual([]);
    expect(result.current.anchor).toBeNull();
    expect(result.current.groups).toEqual({});
  });

  // Switches from a loaded plan A to B, with B's GET held until resolveB().
  async function onPlanBBeforeItLoads() {
    const hook = renderHook((p) => useTimetable(p), {
      initialProps: { enabled: true, slug: "tum", planId: ID_A, plan: PLAN, n: 4, offset: 0 },
    });
    await waitFor(() => expect(hook.result.current.available).toBe(true));
    act(() => hook.result.current.setAnchorColumn(1));
    act(() => hook.result.current.setGroup("AAA", "tutorial", "A"));
    await act(async () => vi.advanceTimersByTime(1000));
    saveTimetableSettings.mockClear();
    let resolveB;
    getTimetable.mockReturnValueOnce(
      new Promise((r) => {
        resolveB = r;
      })
    );
    hook.rerender({ enabled: true, slug: "tum", planId: ID_B, plan: PLAN, n: 4, offset: 0 });
    return { ...hook, resolveB: (d) => resolveB(d) };
  }

  // settings-save replaces the whole row: a pick sent before B's settings
  // loaded would wipe B's stored anchor and groups.
  it("A -> B: a pick made before B loads is held, then merged over B's server settings and saved once", async () => {
    const { result, resolveB } = await onPlanBBeforeItLoads();
    act(() => result.current.setGroup("BBB", "lab", "2"));
    await act(async () => vi.advanceTimersByTime(1000));
    expect(saveTimetableSettings).not.toHaveBeenCalled();

    const serverAnchor = { academicYear: 2026, slot: 1, period: 3 };
    await act(async () =>
      resolveB({ ...DATA, settings: { anchor: serverAnchor, groups: { AAA: { tutorial: "X" } } } })
    );
    await act(async () => vi.advanceTimersByTime(1000));
    expect(saveTimetableSettings).toHaveBeenCalledTimes(1);
    expect(saveTimetableSettings.mock.calls[0][0]).toEqual({
      tenant: "tum",
      action: "settings-save",
      planId: ID_B,
      anchor: serverAnchor,
      groups: { AAA: { tutorial: "X" }, BBB: { lab: "2" } },
    });
    expect(result.current.anchor).toEqual(serverAnchor);
    expect(result.current.groups).toEqual({ AAA: { tutorial: "X" }, BBB: { lab: "2" } });
  });

  it("the unmount flush sends nothing for a plan whose settings never loaded", async () => {
    const { result, unmount } = await onPlanBBeforeItLoads();
    act(() => result.current.setGroup("BBB", "lab", "2"));
    unmount();
    await act(async () => vi.advanceTimersByTime(1000));
    expect(saveTimetableSettings).not.toHaveBeenCalled();
  });

  it("an intake change that moves the anchor's slot drops the anchor so the prompt re-appears", async () => {
    getTimetable.mockResolvedValue({
      ...DATA,
      settings: { anchor: { academicYear: 2026, slot: 1, period: 1 }, groups: {} },
    });
    const { result, rerender } = renderHook((p) => useTimetable(p), {
      initialProps: { enabled: true, slug: "tum", planId: ID_A, plan: PLAN, n: 4, offset: 0 },
    });
    await waitFor(() => expect(result.current.anchor).not.toBeNull());
    expect(result.current.views).toHaveLength(1);

    rerender({ enabled: true, slug: "tum", planId: ID_A, plan: PLAN, n: 4, offset: 1 });
    expect(result.current.anchor).toBeNull();
    expect(result.current.views).toEqual([]);
  });

  it("clears the save error when the plan changes", async () => {
    saveTimetableSettings.mockRejectedValue(new Error("down"));
    const { result, rerender } = renderHook((p) => useTimetable(p), {
      initialProps: { enabled: true, slug: "tum", planId: ID_A, plan: PLAN, n: 4, offset: 0 },
    });
    await waitFor(() => expect(result.current.available).toBe(true));
    act(() => result.current.setGroup("AAA", "tutorial", "A"));
    await act(async () => vi.advanceTimersByTime(1000));
    await waitFor(() => expect(result.current.saveError).toBe(true));

    rerender({ enabled: true, slug: "tum", planId: ID_B, plan: PLAN, n: 4, offset: 0 });
    expect(result.current.saveError).toBe(false);
  });

  it("keeps the same clashCodes Map and clashList across plan edits that leave the clashes unchanged", async () => {
    const { result, rerender } = renderHook((p) => useTimetable(p), {
      initialProps: { enabled: true, slug: "tum", planId: null, plan: PLAN, n: 4, offset: 0 },
    });
    await waitFor(() => expect(result.current.available).toBe(true));
    act(() => result.current.setAnchorColumn(1));
    const first = result.current.clashCodes;
    const firstList = result.current.clashList;
    expect(first.size).toBe(2);
    expect(firstList).toHaveLength(1);

    rerender({ enabled: true, slug: "tum", planId: null, plan: [...PLAN], n: 4, offset: 0 });
    expect(result.current.clashCodes).toBe(first);
    expect(result.current.clashList).toBe(firstList);

    rerender({ enabled: true, slug: "tum", planId: null, plan: [PLAN[0]], n: 4, offset: 0 });
    expect(result.current.clashCodes).not.toBe(first);
    expect(result.current.clashCodes.size).toBe(0);
    expect(result.current.clashList).not.toBe(firstList);
    expect(result.current.clashList).toEqual([]);
  });
  // T0a: a failed GET retries after 1 s and 3 s; a held pick is saved once
  // after the load that finally lands.
  it("GET fails twice then succeeds: the grid loads and a held pick is saved once", async () => {
    getTimetable.mockReset();
    getTimetable.mockRejectedValueOnce(new Error("down")).mockRejectedValueOnce(new Error("down"));
    getTimetable.mockResolvedValue(DATA);
    const { result } = renderHook(() =>
      useTimetable({ enabled: true, slug: "tum", planId: ID_A, plan: PLAN, n: 4, offset: 0 })
    );
    await act(async () => {});
    expect(getTimetable).toHaveBeenCalledTimes(1);
    expect(result.current.available).toBe(false);
    expect(result.current.loadFailed).toBe(false);
    act(() => result.current.setGroup("AAA", "tutorial", "A"));

    await act(async () => vi.advanceTimersByTime(999));
    expect(getTimetable).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTime(1));
    expect(getTimetable).toHaveBeenCalledTimes(2);
    await act(async () => vi.advanceTimersByTime(2999));
    expect(getTimetable).toHaveBeenCalledTimes(2);
    await act(async () => vi.advanceTimersByTime(1));
    expect(getTimetable).toHaveBeenCalledTimes(3);

    await waitFor(() => expect(result.current.available).toBe(true));
    expect(result.current.loadFailed).toBe(false);
    await act(async () => vi.advanceTimersByTime(1000));
    expect(saveTimetableSettings).toHaveBeenCalledTimes(1);
    expect(saveTimetableSettings.mock.calls[0][0]).toMatchObject({
      planId: ID_A,
      groups: { AAA: { tutorial: "A" } },
    });
  });

  it("three failures: loadFailed is set, nothing more is fetched, and retry() fetches again", async () => {
    getTimetable.mockReset();
    getTimetable.mockRejectedValue(new Error("down"));
    const { result } = renderHook(() =>
      useTimetable({ enabled: true, slug: "tum", planId: ID_A, plan: PLAN, n: 4, offset: 0 })
    );
    await act(async () => {});
    await act(async () => vi.advanceTimersByTime(1000));
    await act(async () => vi.advanceTimersByTime(3000));
    expect(getTimetable).toHaveBeenCalledTimes(3);
    await waitFor(() => expect(result.current.loadFailed).toBe(true));
    expect(result.current.loading).toBe(false);
    expect(result.current.available).toBe(false);
    await act(async () => vi.advanceTimersByTime(10000));
    expect(getTimetable).toHaveBeenCalledTimes(3);

    getTimetable.mockResolvedValue(DATA);
    act(() => result.current.retry());
    await waitFor(() => expect(result.current.available).toBe(true));
    expect(getTimetable).toHaveBeenCalledTimes(4);
    expect(result.current.loadFailed).toBe(false);
  });

  it.each([401, 403, 404, 429])("a %i is final and silent: one request, no retry, no error line", async (status) => {
    getTimetable.mockReset();
    getTimetable.mockRejectedValue(Object.assign(new Error("no"), { status }));
    const { result } = renderHook(() =>
      useTimetable({ enabled: true, slug: "tum", planId: ID_A, plan: PLAN, n: 4, offset: 0 })
    );
    await act(async () => {});
    await act(async () => vi.advanceTimersByTime(10000));
    expect(getTimetable).toHaveBeenCalledTimes(1);
    expect(result.current.loadFailed).toBe(false);
    expect(result.current.loading).toBe(false);
    expect(result.current.available).toBe(false);
  });

  it("unmounting cancels a pending retry", async () => {
    getTimetable.mockReset();
    getTimetable.mockRejectedValue(new Error("down"));
    const { unmount } = renderHook(() =>
      useTimetable({ enabled: true, slug: "tum", planId: ID_A, plan: PLAN, n: 4, offset: 0 })
    );
    await act(async () => {});
    unmount();
    await act(async () => vi.advanceTimersByTime(5000));
    expect(getTimetable).toHaveBeenCalledTimes(1);
  });

  // T0a: with the intake offset not yet known (0 is only the fallback), a
  // spring student's stored anchor reads as invalid and the prompt flashed.
  it("offsetKnown=false: anchorPending, then a stored spring anchor resolves once the offset is known", async () => {
    getTimetable.mockResolvedValue({
      ...DATA,
      settings: { anchor: { academicYear: 2026, slot: 2, period: 1 }, groups: {} },
      terms: [
        TERM,
        { ...TERM, id: 8, label: "SoSe 2027", academicYear: 2026, catalogueSlot: 2, lectureStart: "2027-04-12" },
      ],
    });
    const base = { enabled: true, slug: "tum", planId: ID_A, plan: PLAN, n: 4 };
    const { result, rerender } = renderHook((p) => useTimetable(p), {
      initialProps: { ...base, offset: 0, offsetKnown: false },
    });
    await waitFor(() => expect(result.current.available).toBe(true));
    expect(result.current.anchorPending).toBe(true);
    expect(result.current.anchor).toBeNull();

    rerender({ ...base, offset: 1, offsetKnown: true });
    expect(result.current.anchorPending).toBe(false);
    expect(result.current.anchor).toEqual({ academicYear: 2026, slot: 2, period: 1 });
  });

  it("a caller that does not pass offsetKnown is never pending", async () => {
    const { result } = renderHook(() =>
      useTimetable({ enabled: true, slug: "tum", planId: null, plan: PLAN, n: 4, offset: 0 })
    );
    await waitFor(() => expect(result.current.available).toBe(true));
    expect(result.current.anchorPending).toBe(false);
  });
});

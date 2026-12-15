// @vitest-environment jsdom
// useBrowseFit (browse-relevance spec §6.2): the first page synchronously, the
// rest in chunks, nothing at all when the flag's context is absent.
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import tumConfig from "../../scripts/catalogues/tum.config.json";
import { mkPlanEntry } from "../lib/planHelpers.js";
import { FIT_CHUNK, FIT_FIRST_PAGE, useBrowseFit } from "./useBrowseFit.js";

const TUM = tumConfig.rulesConfig;

function course(i) {
  return {
    code: `C${i}`,
    name: `Course ${i}`,
    ec: 5,
    quarters: [1, 3],
    span: 1,
    category: "mastermodule",
    tracks: ["GESAMT"],
    prereqs: [],
  };
}
const COURSES = Array.from({ length: FIT_FIRST_PAGE + FIT_CHUNK + 7 }, (_, i) => course(i));
const makeEntry = (c, targetQ) => mkPlanEntry(c, { isTUM: true, targetQ });
const CONTEXT = { plan: [], rulesConfig: TUM, makeEntry };

function run(props) {
  return renderHook((p) => useBrowseFit(p), {
    initialProps: {
      courses: COURSES,
      context: CONTEXT,
      completedCredits: [],
      completedCodes: new Set(),
      periodCount: 4,
      offset: 0,
      ...props,
    },
  });
}

describe("useBrowseFit", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("returns null when the flag's context is absent (flag off renders nothing)", () => {
    const { result } = run({ context: null });
    expect(result.current).toBeNull();
  });

  it("has the first page on the first render, then completes in chunks", () => {
    const { result } = run();
    expect(result.current.fits.size).toBe(FIT_FIRST_PAGE);
    expect(result.current.complete).toBe(false);
    act(() => vi.runAllTimers());
    expect(result.current.fits.size).toBe(COURSES.length);
    expect(result.current.complete).toBe(true);
  });

  it("computes the requested first codes first", () => {
    const last = COURSES[COURSES.length - 1].code;
    const { result } = run({ firstCodes: [last] });
    expect(result.current.fits.has(last)).toBe(true);
  });

  it("starts over when the plan changes", () => {
    const { result, rerender } = run();
    act(() => vi.runAllTimers());
    const plan = [{ course: course(999), assignedQ: 1, displayType: "elective", compulsory: false }];
    rerender({
      courses: COURSES,
      context: { ...CONTEXT, plan },
      completedCredits: [],
      completedCodes: new Set(),
      periodCount: 4,
      offset: 0,
    });
    expect(result.current.complete).toBe(false);
    act(() => vi.runAllTimers());
    expect(result.current.complete).toBe(true);
  });

  it("keeps the last complete map for ordering while a new plan's fits fill in (no jump on Add)", () => {
    const { result, rerender } = run();
    act(() => vi.runAllTimers());
    const complete = result.current.fits;
    expect(result.current.orderFits).toBe(complete);
    const plan = [{ course: course(999), assignedQ: 1, displayType: "elective", compulsory: false }];
    rerender({
      courses: COURSES,
      context: { ...CONTEXT, plan },
      completedCredits: [],
      completedCodes: new Set(),
      periodCount: 4,
      offset: 0,
    });
    expect(result.current.complete).toBe(false);
    expect(result.current.orderFits).toBe(complete);
    act(() => vi.runAllTimers());
    expect(result.current.orderFits).toBe(result.current.fits);
  });

  it("is stable across re-renders when the optional props are omitted (no render loop)", () => {
    const { result, rerender } = renderHook((p) => useBrowseFit(p), {
      initialProps: { courses: COURSES, context: CONTEXT },
    });
    act(() => vi.runAllTimers());
    const fits = result.current.fits;
    rerender({ courses: COURSES, context: CONTEXT });
    act(() => vi.runAllTimers());
    expect(result.current.fits).toBe(fits);
    expect(vi.getTimerCount()).toBe(0);
  });
});

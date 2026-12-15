// @vitest-environment jsdom
// useGuideHandoff: the ?view=timetable hand-off. With a course it opens the
// timetable and rings that course; alone (an LTI "timetable" target lands on
// /<slug>?view=timetable) it opens the timetable with nothing ringed.
import { renderHook } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { useGuideHandoff } from "./useGuideHandoff.js";

const COURSES = [{ code: "AE4130" }, { code: "MW0007" }];

function run(search, { timetableAvailable = true } = {}) {
  const setPlannerView = vi.fn();
  const wrapper = ({ children }) => <MemoryRouter initialEntries={[`/tum${search}`]}>{children}</MemoryRouter>;
  const hook = renderHook(
    () => ({
      handoff: useGuideHandoff({
        catalogueReady: true,
        step: 1,
        courses: COURSES,
        timetableAvailable,
        setBrowse: vi.fn(),
        setSearchSeed: vi.fn(),
        setPlannerView,
      }),
      search: useLocation().search,
    }),
    { wrapper }
  );
  return { ...hook, setPlannerView };
}

describe("useGuideHandoff — ?view=timetable", () => {
  it("with a known course: timetable view, that course ringed, params stripped", () => {
    const { result, setPlannerView } = run("?view=timetable&course=AE4130");
    expect(setPlannerView).toHaveBeenCalledWith("timetable");
    expect(result.current.handoff.highlightCode).toBe("AE4130");
    expect(result.current.search).toBe("");
  });

  it("alone: the timetable view opens, nothing is ringed, the param is stripped", () => {
    const { result, setPlannerView } = run("?view=timetable");
    expect(setPlannerView).toHaveBeenCalledWith("timetable");
    expect(result.current.handoff.highlightCode).toBeNull();
    expect(result.current.search).toBe("");
  });

  it("with an unknown course: the timetable view still opens, nothing is ringed", () => {
    const { result, setPlannerView } = run("?view=timetable&course=NOPE99");
    expect(setPlannerView).toHaveBeenCalledWith("timetable");
    expect(result.current.handoff.highlightCode).toBeNull();
  });

  it("waits until the tenant's timetable is available", () => {
    const { setPlannerView } = run("?view=timetable", { timetableAvailable: false });
    expect(setPlannerView).not.toHaveBeenCalled();
  });

  it("another view never switches the planner", () => {
    const { setPlannerView } = run("?view=plan&course=AE4130");
    expect(setPlannerView).not.toHaveBeenCalled();
  });
});

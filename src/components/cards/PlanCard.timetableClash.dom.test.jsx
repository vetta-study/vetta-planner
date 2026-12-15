// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TimetableClashContext } from "../timetable/clashContext.js";
import { PlanCard } from "./PlanCard.jsx";

vi.mock("../../lib/track.js", () => ({ trackEvent: vi.fn() }));
afterEach(cleanup);

const ENTRY = {
  course: { code: "AAA", name: "Alpha", ec: 5, category: "elective", quarters: [1], tags: [], type: "elective" },
  assignedQ: 1,
  displayType: "elective",
};

describe("PlanCard timetable clash", () => {
  it("shows a Time clash chip from the context without adding a prerequisite conflict", () => {
    render(
      <TimetableClashContext.Provider
        value={new Map([["AAA", [{ kind: "session", a: "AAA", b: "BBB", weekday: 1, startMin: 600, endMin: 660 }]]])}
      >
        <PlanCard entry={ENTRY} conflicts={[]} onRemove={() => {}} onChangeQ={() => {}} />
      </TimetableClashContext.Provider>
    );
    expect(screen.getByText("Time clash")).toBeTruthy();
    expect(screen.queryByText("Conflict")).toBeNull();
  });
  it("shows nothing without a clash", () => {
    render(<PlanCard entry={ENTRY} conflicts={[]} onRemove={() => {}} onChangeQ={() => {}} />);
    expect(screen.queryByText("Time clash")).toBeNull();
  });
});

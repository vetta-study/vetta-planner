// @vitest-environment jsdom
// Fix round 1 (Task 11 review): sessionCounts used to be keyed by course code
// alone, so a count recorded while term A was selected kept showing after
// switching to term B. The Map is now keyed `${termId}|${code}`.

import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import CourseList from "./CourseList.jsx";

afterEach(cleanup);

const COURSES = [{ code: "AE1200", name: "Flight Mechanics", quarters: [1] }];
const TERM_A = { id: 1, catalogueSlot: 1, courseCount: 1 };
const TERM_B = { id: 2, catalogueSlot: 1, courseCount: 1 };

describe("CourseList — per-term session counts", () => {
  it("a count recorded for term A does not show for term B", () => {
    const sessionCounts = new Map([["1|AE1200", 3]]);

    const { rerender } = render(
      <CourseList
        courses={COURSES}
        term={TERM_A}
        slotsPerYear={4}
        sessionCounts={sessionCounts}
        selectedCode={null}
        onSelect={vi.fn()}
      />
    );
    expect(screen.getByText("3")).toBeTruthy();

    rerender(
      <CourseList
        courses={COURSES}
        term={TERM_B}
        slotsPerYear={4}
        sessionCounts={sessionCounts}
        selectedCode={null}
        onSelect={vi.fn()}
      />
    );
    expect(screen.queryByText("3")).toBeNull();
    expect(screen.getByText("–")).toBeTruthy();
  });
});

// Timetable-next T5 (spec §6.5): the `offered` marker. The term carries
// `offerings` only with featureFlags.archiveOfferings on (server-side).
describe("CourseList — offered marker (archiveOfferings)", () => {
  const CATALOGUE = [
    { code: "IN1", name: "Winter one", quarters: [1] },
    { code: "IN2", name: "Winter two", quarters: [1] },
    { code: "IN3", name: "Winter three", quarters: [1] },
    { code: "IN4", name: "Winter four", quarters: [1] },
    { code: "SU1", name: "Summer pattern, confirmed in winter", quarters: [2] },
    { code: "SU2", name: "Summer only", quarters: [2] },
  ];
  const TERM = { id: 1, catalogueSlot: 1, courseCount: 1 };
  const MARKERS = /^(Offered|Planned|Cancelled|Not offered)$/;
  const renderList = (term) =>
    render(
      <CourseList
        courses={CATALOGUE}
        term={term}
        slotsPerYear={2}
        sessionCounts={new Map()}
        selectedCode={null}
        onSelect={vi.fn()}
      />
    );

  it("no `offerings` on the term (flag off): today's list, no marker", () => {
    renderList(TERM);
    expect(screen.queryAllByText(MARKERS)).toHaveLength(0);
    expect(screen.queryByText("SU1")).toBeNull();
    expect(screen.getAllByRole("button")).toHaveLength(4);
  });

  it("an unlinked term (offerings null): no marker, the pattern list unchanged", () => {
    renderList({ ...TERM, offerings: null });
    expect(screen.queryAllByText(MARKERS)).toHaveLength(0);
    expect(screen.getAllByRole("button")).toHaveLength(4);
  });

  it("each course shows its offering status; a pattern course without one is 'Not offered'", () => {
    renderList({ ...TERM, offerings: { IN1: "confirmed", IN2: "planned", IN3: "cancelled" } });
    const row = (code) => screen.getByText(code).closest("button");
    expect(within(row("IN1")).getByText("Offered")).toBeTruthy();
    expect(within(row("IN2")).getByText("Planned")).toBeTruthy();
    expect(within(row("IN3")).getByText("Cancelled")).toBeTruthy();
    expect(within(row("IN4")).getByText("Not offered")).toBeTruthy();
    // status is named in text and in the accessible title, never colour only
    expect(within(row("IN3")).getByTitle("Offering cancelled in this term")).toBeTruthy();
  });

  it("a course offered in the term outside its catalogue pattern is listed too", () => {
    renderList({ ...TERM, offerings: { SU1: "confirmed" } });
    const su1 = screen.getByText("SU1").closest("button");
    expect(within(su1).getByText("Offered")).toBeTruthy();
    expect(screen.queryByText("SU2")).toBeNull();
  });
});

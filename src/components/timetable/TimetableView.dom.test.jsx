// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { periodLabelFor } from "../../lib/tenantFlags.js";
import { buildTermView } from "../../lib/timetable/view.js";
import { TimetableLoadError, TimetableView } from "./TimetableView.jsx";

vi.mock("../../lib/track.js", () => ({ trackEvent: vi.fn() }));
const flags = vi.hoisted(() => ({ catalogue: false }));
vi.mock("../../lib/tenantFlags.js", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    get _timetableCatalogue() {
      return flags.catalogue;
    },
  };
});
afterEach(() => {
  cleanup();
  flags.catalogue = false;
});

const TERM = {
  id: 7,
  label: "WiSe 2026/27",
  academicYear: 2026,
  catalogueSlot: 1,
  lectureStart: "2026-10-12",
  lectureEnd: "2026-10-25",
  holidays: [],
  timezone: "Europe/Berlin",
  status: "published",
};
const S = (id, code, kind, g, wd, s, e) => ({
  id,
  termId: 7,
  courseCode: code,
  kind,
  groupLabel: g,
  weekday: wd,
  startMin: s,
  endMin: e,
  weeks: null,
  room: null,
  note: null,
  revision: 0,
});
const PLAN = [
  { course: { code: "AAA", name: "Alpha", ec: 5, span: 1 }, assignedQ: 1 },
  { course: { code: "BBB", name: "Beta", ec: 5, span: 1 }, assignedQ: 1 },
];
function tt(extra = {}) {
  const view = buildTermView({
    term: TERM,
    period: 1,
    planEntries: PLAN,
    groups: {},
    exams: [],
    sessions: [
      S(1, "AAA", "lecture", null, 1, 600, 720),
      S(2, "BBB", "lecture", null, 1, 660, 780),
      S(3, "BBB", "tutorial", "A", 2, 600, 660),
      S(4, "BBB", "tutorial", "B", 3, 600, 660),
    ],
  });
  return {
    available: true,
    loading: false,
    anchorTerm: TERM,
    anchorChoices: [1, 3],
    anchor: { academicYear: 2026, slot: 1, period: 1 },
    setAnchorColumn: vi.fn(),
    views: [view],
    selectedView: view,
    selectTerm: vi.fn(),
    groups: {},
    setGroup: vi.fn(),
    clashCodes: new Map(),
    clashList: [],
    saveError: false,
    ...extra,
  };
}

describe("TimetableView", () => {
  // T0a: offset unknown -> never the prompt (it flashed for spring students).
  it("while the intake offset is unknown shows the loading line, never the anchor prompt", () => {
    const h = tt({ anchor: null, views: [], selectedView: null, periodCount: 4, anchorPending: true });
    const { rerender } = render(<TimetableView tt={h} planName="My plan" tenantName="TUM" />);
    expect(screen.queryByText(/Which column/)).toBeNull();
    expect(screen.getByText("Loading…")).toBeTruthy();

    rerender(<TimetableView tt={tt({ anchorPending: false })} planName="My plan" tenantName="TUM" />);
    expect(screen.queryByText(/Which column/)).toBeNull();
    expect(screen.queryByText("Loading…")).toBeNull();
    expect(screen.getByLabelText("Timetable")).toBeTruthy();
  });

  it("once the offset is known and there is no anchor, the prompt appears", () => {
    const h = tt({ anchor: null, views: [], selectedView: null, periodCount: 4, anchorPending: false });
    render(<TimetableView tt={h} planName="My plan" tenantName="TUM" />);
    expect(screen.getByText(/Which column of your plan is/)).toBeTruthy();
  });

  it("asks for the anchor with only the legal columns, labelled as the plan labels them", () => {
    const h = tt({ anchor: null, views: [], selectedView: null, periodCount: 4, offset: 2 });
    render(<TimetableView tt={h} planName="My plan" tenantName="TUM" />);
    expect(screen.getByText(/Which column of your plan is WiSe 2026\/27\?/)).toBeTruthy();
    const labels = [periodLabelFor(1, 4, 2), periodLabelFor(3, 4, 2)];
    expect(labels).toEqual(["Feb-Apr", "Sep-Nov"]);
    const chips = screen.getByText(/Which column/).parentElement.querySelectorAll("button");
    expect([...chips].map((b) => b.textContent)).toEqual(labels);
    fireEvent.click(screen.getByRole("button", { name: labels[1] }));
    expect(h.setAnchorColumn).toHaveBeenCalledWith(3);
  });

  it("an exam in a looked-up room shows its building, a Map link and the ODbL attribution", () => {
    const roomInfo = {
      code: "5606.EG.012",
      buildingName: "MW Gebäude",
      navUrl: "https://nav.tum.de/room/5606.EG.012",
      attribution: "NavigaTUM contributors, ODbL 1.0",
    };
    const view = buildTermView({
      term: TERM,
      period: 1,
      planEntries: PLAN,
      groups: {},
      sessions: [S(1, "AAA", "lecture", null, 1, 600, 720)],
      exams: [
        {
          id: 9,
          termId: 7,
          courseCode: "AAA",
          date: "2026-11-30",
          startMin: 480,
          endMin: 600,
          room: "5606.EG.012",
          roomInfo,
        },
      ],
    });
    render(<TimetableView tt={tt({ views: [view], selectedView: view })} planName="My plan" tenantName="TUM" />);
    expect(screen.getByRole("link", { name: "Map" }).getAttribute("href")).toBe("https://nav.tum.de/room/5606.EG.012");
    expect(screen.getByText("Building MW Gebäude")).toBeTruthy();
    expect(screen.getByText("Room data © NavigaTUM contributors (ODbL 1.0)")).toBeTruthy();
  });

  it("an exam without a room lookup shows neither a map link nor an attribution", () => {
    const view = buildTermView({
      term: TERM,
      period: 1,
      planEntries: PLAN,
      groups: {},
      sessions: [S(1, "AAA", "lecture", null, 1, 600, 720)],
      exams: [{ id: 9, termId: 7, courseCode: "AAA", date: "2026-11-30", startMin: 480, endMin: 600, room: "MW 0001" }],
    });
    render(<TimetableView tt={tt({ views: [view], selectedView: view })} planName="My plan" tenantName="TUM" />);
    expect(screen.getByText("MW 0001")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Map" })).toBeNull();
    expect(screen.queryByText(/NavigaTUM/)).toBeNull();
  });

  it("marks clashing blocks with a visible text cue, not colour alone", () => {
    render(<TimetableView tt={tt()} planName="My plan" tenantName="TUM" />);
    // The grid uses the short cue: a clash always shares its column.
    expect(screen.getAllByText("⚠ Clash").length).toBe(2);
    // The aria-label replaces the button text, so the clash must be in it.
    expect(screen.getAllByRole("button", { name: /Mon 1\d:00–1\d:00, Time clash$/ }).length).toBe(2);
    expect(screen.getByRole("button", { name: /BBB Tutorial Tue 10:00–11:00$/ })).toBeTruthy();
  });

  it("widens a day with side-by-side blocks instead of squeezing them", () => {
    const { container } = render(<TimetableView tt={tt()} planName="My plan" tenantName="TUM" />);
    const mon = container.querySelector('[data-day="1"]');
    const tue = container.querySelector('[data-day="2"]');
    expect(Number.parseInt(mon.style.minWidth, 10)).toBeGreaterThanOrEqual(2 * 112);
    expect(tue.style.minWidth).toBe("120px");
  });

  // A 60-min block is 54px tall; three stacked lines (code, kind, pill) need
  // ~62px and the pill was clipped. jsdom has no layout, so this pins the
  // structure: code + kind on one ellipsised line, pill still in the block.
  it("a 60-min block with the group pill puts code and kind on one line", () => {
    const { container } = render(<TimetableView tt={tt()} planName="My plan" tenantName="TUM" />);
    const block = container.querySelector('[data-day="2"] button[data-code="BBB"]');
    expect(Number.parseFloat(block.style.height)).toBeLessThan(60);
    const line = block.querySelector("[data-block-line]");
    expect(line.textContent).toBe("BBB · Tutorial · A");
    expect(line.style.whiteSpace).toBe("nowrap");
    expect(line.style.textOverflow).toBe("ellipsis");
    expect(block.textContent).toContain("Choose group");
    // A tall block keeps its separate lines.
    const tall = container.querySelector('[data-day="1"] button[data-code="AAA"]');
    expect(tall.querySelector("[data-block-line]")).toBeNull();
  });

  // The live case: a 90-min block (81px) with a two-line room name pushed the
  // "⚠ Clash" pill out of the block. A cue block under 100px drops the room.
  it("a 90-min clashing block with a long room keeps its pill and drops the room line", () => {
    const room = "0534, Kleiner Hörsaal (0505.EG.534)";
    const view = buildTermView({
      term: TERM,
      period: 1,
      planEntries: PLAN,
      groups: {},
      exams: [],
      sessions: [
        { ...S(1, "AAA", "lecture", null, 1, 585, 675), room },
        { ...S(2, "BBB", "lecture", null, 1, 600, 720), room },
      ],
    });
    const { container } = render(
      <TimetableView tt={tt({ views: [view], selectedView: view })} planName="My plan" tenantName="TUM" />
    );
    const ninety = container.querySelector('[data-day="1"] button[data-code="AAA"]');
    expect(Number.parseFloat(ninety.style.height)).toBeCloseTo(81, 0);
    expect(ninety.querySelector("[data-block-line]")).not.toBeNull();
    expect(ninety.textContent).toContain("⚠ Clash");
    expect(ninety.textContent).not.toContain(room);
    // The 120-min block has height for everything: room and pill, separate lines.
    const tall = container.querySelector('[data-day="1"] button[data-code="BBB"]');
    expect(tall.querySelector("[data-block-line]")).toBeNull();
    expect(tall.textContent).toContain(room);
    expect(tall.textContent).toContain("⚠ Clash");
    // ...with the room on one ellipsised line, so a narrow lane cannot push the pill out.
    const roomLine = [...tall.querySelectorAll("span")].find((e) => e.textContent === room);
    expect(roomLine.style.whiteSpace).toBe("nowrap");
    expect(roomLine.style.textOverflow).toBe("ellipsis");
  });

  it("shows the longest day as a duration, not a clock time", () => {
    render(<TimetableView tt={tt()} planName="My plan" tenantName="TUM" />);
    expect(screen.getByText("Mon · 3 h")).toBeTruthy();
  });

  it("choosing a group calls setGroup", () => {
    const h = tt();
    render(<TimetableView tt={h} planName="My plan" tenantName="TUM" />);
    fireEvent.click(screen.getAllByRole("button", { name: /BBB Tutorial/ })[0]);
    fireEvent.click(screen.getByRole("button", { name: "Group B" }));
    expect(h.setGroup).toHaveBeenCalledWith("BBB", "tutorial", "B");
  });

  it("after a group is chosen, focus lands on the timetable, not the replaced block", () => {
    render(<TimetableView tt={tt()} planName="My plan" tenantName="TUM" />);
    const block = screen.getAllByRole("button", { name: /BBB Tutorial/ })[0];
    block.focus();
    fireEvent.click(block);
    fireEvent.click(screen.getByRole("button", { name: "Group A" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("region", { name: "Timetable" }));
  });

  // Not in the brief: jsdom is 1024px wide, so the tests above only ever see
  // the week grid. This one covers the <640px day list.
  it("on a phone shows one day at a time with the same cues", () => {
    const width = window.innerWidth;
    window.innerWidth = 390;
    try {
      render(<TimetableView tt={tt()} planName="My plan" tenantName="TUM" />);
      fireEvent.click(screen.getByRole("button", { name: "Mon" }));
      expect(screen.getAllByText("⚠ Time clash").length).toBe(2);
      expect(screen.queryByRole("button", { name: /BBB Tutorial/ })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Tue" }));
      expect(screen.getByRole("button", { name: /BBB Tutorial Tue 10:00–11:00/ })).toBeTruthy();
      expect(screen.getByText("Choose group")).toBeTruthy();
    } finally {
      window.innerWidth = width;
    }
  });

  // T6 (timetable spec 2026-10-04 §8): the "All courses" toggle exists only
  // with featureFlags.timetableCatalogue.
  describe("All courses toggle", () => {
    const published = {
      terms: [TERM],
      sessions: [S(9, "CCC", "lecture", null, 4, 600, 660)],
      exams: [],
    };
    const courses = [{ code: "CCC", name: "Gamma", category: "core", tracks: [] }];

    it("flag off: no toggle, the timetable renders as before", () => {
      render(
        <TimetableView
          tt={tt({ published, planCodes: new Set() })}
          courses={courses}
          planName="My plan"
          tenantName="TUM"
        />
      );
      expect(screen.queryByRole("button", { name: "All courses" })).toBeNull();
      expect(screen.queryByRole("group", { name: "Timetable view" })).toBeNull();
    });

    it("flag on: switches to the whole catalogue and back", () => {
      flags.catalogue = true;
      render(
        <TimetableView
          tt={tt({ published, planCodes: new Set(["AAA", "BBB"]) })}
          courses={courses}
          planName="My plan"
          tenantName="TUM"
        />
      );
      expect(screen.getByRole("button", { name: "My timetable" }).getAttribute("aria-pressed")).toBe("true");
      fireEvent.click(screen.getByRole("button", { name: "All courses" }));
      expect(screen.getByText("Gamma")).toBeTruthy();
      expect(screen.queryByText("Add to calendar")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "My timetable" }));
      expect(screen.getByText("Add to calendar")).toBeTruthy();
      expect(screen.queryByText("Gamma")).toBeNull();
    });

    it("flag on but no published data yet: no toggle", () => {
      flags.catalogue = true;
      render(<TimetableView tt={tt()} courses={courses} planName="My plan" tenantName="TUM" />);
      expect(screen.queryByRole("button", { name: "All courses" })).toBeNull();
    });
  });
});

describe("TimetableLoadError", () => {
  it("shows a muted line and a Retry button that calls onRetry", () => {
    const onRetry = vi.fn();
    render(<TimetableLoadError onRetry={onRetry} />);
    expect(screen.getByText("Could not load the timetable.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});

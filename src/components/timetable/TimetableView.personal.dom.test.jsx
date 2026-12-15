// @vitest-environment jsdom
// The TUMonline layer inside the timetable (integrations spec §I3.4/§I3.5):
// outlined blocks labelled with their own title, the layer toggle, a clash
// with a planned session, cancelled = struck through, and the way into the
// connect sheet from "Add to calendar".

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { withPersonalOverlay } from "../../lib/timetable/personal.js";
import { buildTimetableModel } from "../../lib/timetable/view.js";
import { TimetableView } from "./TimetableView.jsx";

vi.mock("../../lib/track.js", () => ({ trackEvent: vi.fn() }));
afterEach(cleanup);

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
const SESSION = {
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
};
const EVENTS = [
  {
    id: 11,
    startsAt: "2026-10-12T08:30:00Z",
    endsAt: "2026-10-12T10:00:00Z",
    allDay: false,
    title: "Thermodynamik VO",
    location: "MW 0001",
    status: "confirmed",
    kind: "lecture",
    courseCode: null,
  },
  {
    id: 12,
    startsAt: "2026-10-14T08:00:00Z",
    endsAt: "2026-10-14T09:00:00Z",
    allDay: false,
    title: "Seminar X",
    location: null,
    status: "cancelled",
    kind: "other",
    courseCode: null,
  },
];

function tt(pc) {
  const plan = buildTimetableModel({
    data: { terms: [TERM], sessions: [SESSION], exams: [] },
    anchor: { academicYear: 2026, slot: 1, period: 1 },
    groups: {},
    planEntries: [{ course: { code: "AAA", name: "Alpha", ec: 5, span: 1 }, assignedQ: 1 }],
    slotsPerYear: 2,
    periodCount: 4,
  });
  const model = withPersonalOverlay(plan, pc.events);
  return {
    available: true,
    anchorTerm: TERM,
    anchorChoices: [1, 3],
    anchor: { academicYear: 2026, slot: 1, period: 1 },
    setAnchorColumn: vi.fn(),
    views: model.views,
    selectedView: model.views[0],
    selectTerm: vi.fn(),
    groups: {},
    setGroup: vi.fn(),
    clashCodes: model.clashCodes,
    clashList: model.clashList,
    saveError: false,
    planCodes: new Set(["AAA"]),
    periodCount: 4,
    published: { slotsPerYear: 2 },
    personalCalendar: pc,
  };
}

const pcFor = (over = {}) => ({
  available: true,
  status: { connected: true, status: "ok", lastSuccessAt: "2026-10-12T07:00:00Z", lastError: null, eventCount: 2 },
  events: EVENTS,
  layerOn: true,
  setLayerOn: vi.fn(),
  connect: vi.fn(),
  disconnect: vi.fn(),
  loadCourses: vi.fn(async () => ({ courses: [], unmatched: [] })),
  ...over,
});

describe("TimetableView — TUMonline layer", () => {
  it("draws outlined TUMonline blocks with their titles, and their clash with a planned session", () => {
    render(<TimetableView tt={tt(pcFor())} planName="My plan" tenantName="TUM" onAddCourses={vi.fn()} />);
    const block = screen.getByRole("button", { name: /^TUMonline: Thermodynamik VO Mon 10:30–12:00, Time clash$/ });
    expect(block.style.border).toContain("dashed");
    expect(block.textContent).toContain("Thermodynamik VO");
    const cancelled = screen.getByRole("button", { name: /^TUMonline: Seminar X Wed 10:00–11:00, Cancelled$/ });
    expect(cancelled.querySelector("span").style.textDecoration).toBe("line-through");
    // A TUMonline block is not a plan session: no detail sheet.
    fireEvent.click(block);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("toggles the layer", () => {
    const pc = pcFor();
    render(<TimetableView tt={tt(pc)} planName="My plan" tenantName="TUM" onAddCourses={vi.fn()} />);
    const toggle = screen.getByRole("button", { name: "TUMonline", pressed: true });
    fireEvent.click(toggle);
    expect(pc.setLayerOn).toHaveBeenCalledWith(false);
  });

  it("opens the connect sheet from Add to calendar", async () => {
    render(
      <TimetableView
        tt={tt(pcFor({ status: { connected: false }, events: [] }))}
        planName="My plan"
        tenantName="TUM"
        onAddCourses={vi.fn()}
      />
    );
    expect(screen.queryByRole("button", { name: "TUMonline" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Add to calendar" }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Connect your TUMonline calendar" })));
    expect(screen.getByRole("dialog", { name: "Connect your TUMonline calendar" })).toBeTruthy();
    expect(screen.getByLabelText("Paste the link here")).toBeTruthy();
  });

  it("offers no connect entry without the feature", () => {
    render(<TimetableView tt={tt(pcFor({ available: false, events: [] }))} planName="My plan" tenantName="TUM" />);
    fireEvent.click(screen.getByRole("button", { name: "Add to calendar" }));
    expect(screen.queryByRole("button", { name: "Connect your TUMonline calendar" })).toBeNull();
  });
});

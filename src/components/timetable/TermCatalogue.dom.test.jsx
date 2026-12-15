// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../../lib/i18n.js";
import { toEntry } from "../../lib/timetable/view.js";
import { TermCatalogue } from "./TermCatalogue.jsx";

vi.mock("../../lib/track.js", () => ({ trackEvent: vi.fn() }));
afterEach(() => {
  cleanup();
  setLocale("en");
});

const term = (id, label, slot) => ({
  id,
  label,
  academicYear: 2026,
  catalogueSlot: slot,
  lectureStart: "2026-10-12",
  lectureEnd: "2026-11-08",
  holidays: [],
  timezone: "Europe/Berlin",
  status: "published",
});
const WISE = term(7, "WiSe 2026/27", 1);
const SOSE = term(8, "SoSe 2027", 2);
let id = 1;
const S = (code, kind, g, wd, s, e, termId = 7) => ({
  id: id++,
  termId,
  courseCode: code,
  kind,
  groupLabel: g,
  weekday: wd,
  startMin: s,
  endMin: e,
  weeks: null,
  room: "MW 0001",
  note: null,
  revision: 0,
});
const SESSIONS = [
  S("MW1420", "lecture", null, 1, 600, 720), // in the plan
  S("MW0007", "lecture", null, 1, 660, 760), // clashes with MW1420
  S("MW0099", "lecture", null, 2, 600, 720),
  S("MW0099", "tutorial", "A", 3, 600, 660),
  S("MW0099", "tutorial", "B", 4, 600, 660),
  S("SS0001", "lecture", null, 5, 600, 720, 8),
];
const COURSES = [
  { code: "MW1420", name: "Fluid Mechanics", category: "mastermodule", tracks: ["FLUID"] },
  { code: "MW0007", name: "Structures", category: "mastermodule", tracks: ["STRUKTUR"] },
  { code: "MW0099", name: "Flexible", category: "mastermodule", tracks: [] },
  { code: "SS0001", name: "Summer", category: "mastermodule", tracks: ["FLUID"] },
];

function tt(extra = {}) {
  const attended = [toEntry(SESSIONS[0], "Fluid Mechanics", WISE)];
  return {
    published: {
      terms: [SOSE, WISE],
      sessions: SESSIONS,
      exams: [{ id: 1, termId: 7, courseCode: "MW0099", date: "2027-02-10", startMin: 540, endMin: 660, room: "Hall" }],
    },
    planCodes: new Set(["MW1420"]),
    views: [{ term: WISE, entries: attended }],
    selectedView: { term: WISE, entries: attended },
    ...extra,
  };
}

const codes = () => screen.queryAllByRole("listitem").map((li) => li.textContent.match(/^[A-Z]{2}\d{4}/)[0]);

describe("TermCatalogue", () => {
  it("opens on the plan's selected term and lists every course with times there", () => {
    render(<TermCatalogue tt={tt()} courses={COURSES} />);
    expect(screen.getByRole("button", { name: "WiSe 2026/27" }).getAttribute("aria-pressed")).toBe("true");
    expect(codes()).toEqual(["MW0007", "MW0099", "MW1420"]);
    expect(screen.getByText("3 courses")).toBeTruthy();
    expect(within(screen.getAllByRole("listitem")[2]).getByText("In your plan")).toBeTruthy();
  });

  it("switches term with the chips", () => {
    render(<TermCatalogue tt={tt()} courses={COURSES} />);
    fireEvent.click(screen.getByRole("button", { name: "SoSe 2027" }));
    expect(codes()).toEqual(["SS0001"]);
    expect(screen.getByText("1 course")).toBeTruthy();
  });

  it("filters by column, by day, and by 'Fits my timetable'", () => {
    render(<TermCatalogue tt={tt()} courses={COURSES} />);
    const column = screen.getByLabelText("Column or category");
    const fluid = [...column.querySelectorAll("option")].find((o) => o.textContent.startsWith("Fluid"));
    fireEvent.change(column, { target: { value: fluid.value } });
    expect(codes()).toEqual(["MW1420"]);
    fireEvent.change(column, { target: { value: "" } });

    fireEvent.change(screen.getByLabelText("Day"), { target: { value: "3" } });
    expect(codes()).toEqual(["MW0099"]);
    fireEvent.change(screen.getByLabelText("Day"), { target: { value: "" } });

    // MW0007 clashes with the plan's MW1420; plan courses are never "fits".
    fireEvent.click(screen.getByLabelText("Fits my timetable"));
    expect(codes()).toEqual(["MW0099"]);
  });

  it("says so when nothing matches", () => {
    render(<TermCatalogue tt={tt()} courses={COURSES} />);
    fireEvent.click(screen.getByLabelText("Fits my timetable"));
    fireEvent.change(screen.getByLabelText("Day"), { target: { value: "6" } });
    expect(screen.getByText("No courses match these filters")).toBeTruthy();
  });

  it("tapping a time opens the detail sheet with the course's exams and no group picker", () => {
    render(<TermCatalogue tt={tt()} courses={COURSES} />);
    fireEvent.click(screen.getByRole("button", { name: /^MW0099 Tutorial Wed 10:00–11:00 · Group A$/ }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("Flexible")).toBeTruthy();
    expect(within(dialog).getByText("Hall", { exact: false })).toBeTruthy();
    expect(within(dialog).queryByText("Choose group")).toBeNull();
    expect(within(dialog).queryByText("Add to plan")).toBeNull();
  });

  it("speaks German (Sie form) on a bilingual tenant", () => {
    setLocale("de");
    render(<TermCatalogue tt={tt()} courses={COURSES} />);
    expect(screen.getByText("Passt in meinen Stundenplan")).toBeTruthy();
    expect(screen.getByLabelText("Tag")).toBeTruthy();
    expect(screen.getByText("In Ihrem Plan")).toBeTruthy();
    expect(screen.getByText("3 Kurse")).toBeTruthy();
  });

  it("no published term: the empty line, no crash", () => {
    render(<TermCatalogue tt={tt({ published: { terms: [], sessions: [], exams: [] } })} courses={COURSES} />);
    expect(screen.getByText("No courses in this term yet.")).toBeTruthy();
  });
});

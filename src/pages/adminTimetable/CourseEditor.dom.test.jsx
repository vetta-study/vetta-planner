// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { apiFetch } from "../../lib/apiFetch.js";
import CourseEditor from "./CourseEditor.jsx";

vi.mock("../../lib/apiFetch.js", () => ({ apiFetch: vi.fn() }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const TERM = { id: 7, lectureStart: "2026-10-12", lectureEnd: "2026-11-06", holidays: [] };

const SESSION = {
  id: 1,
  termId: 7,
  courseCode: "AE1200",
  kind: "lecture",
  groupLabel: null,
  weekday: 1,
  startMin: 540,
  endMin: 630,
  weeks: null,
  room: "A1",
  note: null,
  revision: 0,
};

describe("CourseEditor — Save", () => {
  it("POSTs the same session id, dropping the client-only _key", async () => {
    apiFetch.mockResolvedValueOnce({ sessions: [SESSION], exams: [] });
    apiFetch.mockResolvedValueOnce({
      sessions: [{ ...SESSION, room: "B2", revision: 1 }],
      exams: [],
      changed: { inserted: 0, updated: 1, deleted: 0 },
    });

    render(
      <CourseEditor
        term={TERM}
        courseCode="AE1200"
        courseName="Flight Mechanics"
        getToken={vi.fn()}
        slug="tum"
        onSaved={vi.fn()}
      />
    );

    await waitFor(() => expect(screen.getByDisplayValue("A1")).toBeTruthy());
    fireEvent.change(screen.getByDisplayValue("A1"), { target: { value: "B2" } });

    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(2));
    const [path, options] = apiFetch.mock.calls[1];
    expect(path).toBe("/api/admin/timetable-course-save");
    expect(options.method).toBe("POST");
    expect(options.body.sessions).toHaveLength(1);
    const posted = options.body.sessions[0];
    expect(posted.id).toBe(SESSION.id);
    expect(posted.room).toBe("B2");
    expect(posted).not.toHaveProperty("_key");

    await waitFor(() => expect(screen.getByText("Saved: 0 added, 1 changed, 0 removed.")).toBeTruthy());
  });

  // archive A3: a save can confirm/demote/remove the course's offering, so the
  // page re-reads the offered markers — after a save only, never on a load.
  it("reports the count on load without `saved`, and with { saved: true } after a save", async () => {
    apiFetch.mockResolvedValueOnce({ sessions: [SESSION], exams: [] });
    apiFetch.mockResolvedValueOnce({ sessions: [], exams: [], changed: { inserted: 0, updated: 0, deleted: 1 } });
    const onSaved = vi.fn();
    render(
      <CourseEditor
        term={TERM}
        courseCode="AE1200"
        courseName="Flight Mechanics"
        getToken={vi.fn()}
        slug="tum"
        onSaved={onSaved}
      />
    );
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(onSaved.mock.calls[0]).toEqual([1]);
    fireEvent.change(screen.getByDisplayValue("A1"), { target: { value: "B2" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(2));
    expect(onSaved.mock.calls[1]).toEqual([0, { saved: true }]);
  });
});

describe("CourseEditor — session selects", () => {
  // The Kind and Day selects were ~25 px wide (CELL_INPUT is width:100% with no
  // minimum) and truncated "Lecture" / "Mon" at desktop widths.
  it("gives the Kind and Day selects a minimum width", async () => {
    apiFetch.mockResolvedValueOnce({ sessions: [SESSION], exams: [] });
    render(
      <CourseEditor
        term={TERM}
        courseCode="AE1200"
        courseName="Flight Mechanics"
        getToken={vi.fn()}
        slug="tum"
        onSaved={vi.fn()}
      />
    );
    await waitFor(() => expect(screen.getByDisplayValue("A1")).toBeTruthy());
    expect(screen.getByDisplayValue("Lecture").style.minWidth).toBe("96px");
    expect(screen.getByDisplayValue("Mon").style.minWidth).toBe("64px");
  });
});

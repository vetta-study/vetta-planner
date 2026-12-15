// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { PlanChecklist } from "./PlanChecklist.jsx";

afterEach(cleanup);

describe("PlanChecklist timetable clashes", () => {
  it("adds an informational row per clash", () => {
    render(
      <PlanChecklist
        liveValidation={{ findings: [] }}
        loading={false}
        onFixConflicts={() => {}}
        onFocusCourse={() => {}}
        timetableClashes={[
          { kind: "session", a: "AAA", b: "BBB", weekday: 2, startMin: 600, endMin: 660, termLabel: "WiSe 2026/27" },
        ]}
      />
    );
    expect(screen.getByText("Time clash: AAA & BBB (Tue 10:00)")).toBeTruthy();
  });

  it("dates an exam clash as D Mon with its term, and names terms when clashes span several", () => {
    render(
      <PlanChecklist
        liveValidation={{ findings: [] }}
        loading={false}
        onFixConflicts={() => {}}
        onFocusCourse={() => {}}
        timetableClashes={[
          {
            kind: "exam",
            a: "AAA",
            b: "CCC",
            date: "2027-02-10",
            startMin: 540,
            endMin: 660,
            termLabel: "WiSe 2026/27",
          },
          { kind: "session", a: "AAA", b: "BBB", weekday: 2, startMin: 600, endMin: 660, termLabel: "WiSe 2026/27" },
          { kind: "session", a: "DDD", b: "EEE", weekday: 4, startMin: 840, endMin: 900, termLabel: "SoSe 2027" },
        ]}
      />
    );
    expect(screen.getByText("Time clash: AAA & CCC (10 Feb, WiSe 2026/27)")).toBeTruthy();
    expect(screen.getByText("Time clash: AAA & BBB (Tue 10:00, WiSe 2026/27)")).toBeTruthy();
    expect(screen.getByText("Time clash: DDD & EEE (Thu 14:00, SoSe 2027)")).toBeTruthy();
  });

  it("keeps the All requirements met signal next to a clash (a clash is a warning, not a requirement)", () => {
    render(
      <PlanChecklist
        liveValidation={{ findings: [] }}
        loading={false}
        onFixConflicts={() => {}}
        onFocusCourse={() => {}}
        timetableClashes={[
          { kind: "session", a: "AAA", b: "BBB", weekday: 2, startMin: 600, endMin: 660, termLabel: "WiSe 2026/27" },
        ]}
      />
    );
    expect(screen.getByText("All requirements met")).toBeTruthy();
    expect(screen.getByText("Time clash: AAA & BBB (Tue 10:00)")).toBeTruthy();
  });
});

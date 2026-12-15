import { describe, expect, it } from "vitest";
import { parseImportCsv } from "../../../scripts/timetable-import.mjs";
import { csvCell, neutraliseFormula, SESSION_CSV_HEADER, sessionCsvFields, sessionsToCsv } from "./csv.js";

const S = (over) => ({
  id: 1,
  termId: 3,
  courseCode: "MW1420",
  kind: "lecture",
  groupLabel: null,
  weekday: 2,
  startMin: 585,
  endMin: 675,
  weeks: null,
  room: null,
  note: "admin note, never exported",
  revision: 4,
  ...over,
});

describe("csvCell", () => {
  it("quotes only a quote or a comma, doubling quotes", () => {
    expect(csvCell("R1")).toBe("R1");
    expect(csvCell("0534, Hörsaal")).toBe('"0534, Hörsaal"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell(null)).toBe("");
    expect(csvCell(3)).toBe("3");
  });
  it("puts an apostrophe in front of a cell a spreadsheet would run as a formula", () => {
    expect(csvCell('=HYPERLINK("http://x")')).toBe('"\'=HYPERLINK(""http://x"")"');
    expect(csvCell("+1")).toBe("'+1");
    expect(csvCell("-2")).toBe("'-2");
    expect(csvCell("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(csvCell("R=1")).toBe("R=1");
    expect(csvCell("09:45")).toBe("09:45");
  });
  it("turns a line break into a space so one row stays one line", () => {
    expect(csvCell("a\nb\r\nc")).toBe("a b c");
  });
});

describe("neutraliseFormula", () => {
  it("guards a value starting with a CR, OWASP's 0x0D trigger", () => {
    expect(neutraliseFormula("\r=1+1")).toBe("'\r'=1+1");
  });
  // German Excel (TUM) opens a .csv split on ';' and honours a quote only at
  // the start of a ';' field, so text after a ';' or a line break inside a
  // quoted cell is a cell start of its own there.
  it("guards a trigger right after a ';' or a line break inside the value", () => {
    expect(neutraliseFormula('HS1;=HYPERLINK("http://x","y")')).toBe('HS1;\'=HYPERLINK("http://x","y")');
    expect(neutraliseFormula("a\n@SUM(A1)")).toBe("a\n'@SUM(A1)");
    expect(neutraliseFormula("a;;+1")).toBe("a;;'+1");
    expect(neutraliseFormula("=x;-y")).toBe("'=x;'-y");
  });
  it("sees through a quote or spaces between the ';' and the trigger", () => {
    expect(neutraliseFormula('HS1;"=HYPERLINK(1)')).toBe("HS1;'\"=HYPERLINK(1)");
    expect(neutraliseFormula("HS1; =1+1")).toBe("HS1;' =1+1");
  });
  it("leaves ordinary text alone, line breaks included", () => {
    for (const v of ["1;2;3", "Raum 1; x-2", "R=1", "a - b", "MW1420", "Intro\r\nPart 2", "a\n\nb", "\nx"])
      expect(neutraliseFormula(v)).toBe(v);
  });
  it("guards a pipe (DDE) and the full-width ＝ ＋ － ＠, at the start and after ';' or a line break", () => {
    expect(neutraliseFormula("|cmd")).toBe("'|cmd");
    expect(neutraliseFormula("＝1+1")).toBe("'＝1+1");
    expect(neutraliseFormula("＋1")).toBe("'＋1");
    expect(neutraliseFormula("－1")).toBe("'－1");
    expect(neutraliseFormula("＠SUM(A1)")).toBe("'＠SUM(A1)");
    expect(neutraliseFormula('HS1;"|x')).toBe("HS1;'\"|x");
    expect(neutraliseFormula("a\n＝1")).toBe("a\n'＝1");
    expect(neutraliseFormula("a|b")).toBe("a|b");
  });
  it("round-trips the new triggers through the importer too", () => {
    for (const room of ["|cmd", "＝1+1", "HS1;＋1", "HS1; ＠x"]) {
      const line = ["MW1420", "lecture", "", 2, "09:45", "11:15", "all", room].map(csvCell).join(",");
      const { rows, errors } = parseImportCsv(`${SESSION_CSV_HEADER}\n${line}\n`);
      expect(errors).toEqual([]);
      expect(rows[0].session.room).toBe(room);
    }
  });
  it("keeps the timetable cell a German Excel opens as one safe cell", () => {
    expect(csvCell("HS1;=1+1")).toBe("HS1;'=1+1");
  });
  it("round-trips through the importer, which removes every guard it added", () => {
    const csv = `${SESSION_CSV_HEADER}\n${["MW1420", "lecture", "", 2, "09:45", "11:15", "all", "HS1;=1+1"].map(csvCell).join(",")}\n`;
    const { rows, errors } = parseImportCsv(csv);
    expect(errors).toEqual([]);
    expect(rows[0].session.room).toBe("HS1;=1+1");
  });
});

describe("sessionCsvFields", () => {
  it("formats times as HH:MM, all weeks as 'all', listed weeks with ';'", () => {
    expect(sessionCsvFields("MW1420", S())).toEqual({
      code: "MW1420",
      kind: "lecture",
      group: "",
      weekday: 2,
      start: "09:45",
      end: "11:15",
      weeks: "all",
      room: "",
    });
    expect(sessionCsvFields("X", S({ weeks: [1, 3, 17], groupLabel: "A", room: "R" })).weeks).toBe("1;3;17");
  });
});

describe("export -> importer round trip (timetable spec §10 T6)", () => {
  const sessions = [
    S({ id: 1 }),
    S({
      id: 2,
      kind: "tutorial",
      groupLabel: "A",
      weekday: 3,
      startMin: 600,
      endMin: 690,
      weeks: [1, 3, 5],
      room: 'MW 0001, "Hörsaal"',
    }),
    S({
      id: 3,
      kind: "tutorial",
      groupLabel: "B",
      weekday: 4,
      startMin: 600,
      endMin: 690,
      weeks: [2, 4],
      room: "MW 0002",
    }),
    S({ id: 4, courseCode: "AB0001", kind: "lab", weekday: 6, startMin: 0, endMin: 1440, weeks: [17], room: "Lab" }),
  ];
  it("parses back to the same rows, note excluded", () => {
    const csv = sessionsToCsv(sessions.map((s) => ({ code: s.courseCode, session: s })));
    expect(csv.startsWith(`${SESSION_CSV_HEADER}\n`)).toBe(true);
    expect(csv.endsWith("\n")).toBe(true);
    const { rows, errors } = parseImportCsv(csv);
    expect(errors).toEqual([]);
    expect(rows).toEqual(
      sessions.map((s) => ({
        code: s.courseCode,
        session: {
          kind: s.kind,
          groupLabel: s.groupLabel,
          weekday: s.weekday,
          startMin: s.startMin,
          endMin: s.endMin,
          weeks: s.weeks,
          room: s.room,
          note: null,
        },
      }))
    );
  });
  it("a room or group that starts like a formula survives the round trip", () => {
    const s = S({ kind: "tutorial", groupLabel: "-1", room: "=cmd|' /C calc'!A0" });
    const { rows, errors } = parseImportCsv(sessionsToCsv([{ code: "MW1420", session: s }]));
    expect(errors).toEqual([]);
    expect(rows[0].session).toMatchObject({ groupLabel: "-1", room: "=cmd|' /C calc'!A0" });
  });
  it("an empty term is a header-only file", () => {
    expect(sessionsToCsv([])).toBe(`${SESSION_CSV_HEADER}\n`);
  });
});

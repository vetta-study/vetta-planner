// The personal-calendar feed reader (integrations spec §I3.3 "Parsing", §I3.7
// tests) on top of the shared ICS parser: RRULE / EXDATE / TZID / DST / all-day /
// cancelled, data minimisation, and hostile input (huge line, 100k events, CRLF
// injection in SUMMARY). Moved here from I3's own parser when it adopted the
// shared one; the parser's own bounds are tested in src/lib/timetable/icsParse.test.js.

import { describe, expect, it } from "vitest";
import { IcsError } from "../../../src/lib/timetable/icsParse.js";
import { feedEvents, kindOf, refsOf } from "./events.js";

const cal = (...events) => ["BEGIN:VCALENDAR", "VERSION:2.0", ...events.flat(), "END:VCALENDAR"].join("\r\n");
const ev = (...lines) => ["BEGIN:VEVENT", ...lines, "END:VEVENT"];
const iso = (d) => d.toISOString();
const one = (...lines) => feedEvents(cal(ev("UID:t", "DTSTART:20261019T080000Z", ...lines)))[0];

describe("text", () => {
  it("unfolds continuation lines and accepts LF-only feeds", () => {
    const text = ["BEGIN:VCALENDAR", "BEGIN:VEVENT", "UID:f", "DTSTART:20261019T080000Z"].join("\n");
    expect(feedEvents(`${text}\nSUMMARY:Advanced\r\n  Fluid\nLOCATION:x\nEND:VEVENT\nEND:VCALENDAR`)[0]).toMatchObject({
      title: "Advanced Fluid",
      location: "x",
    });
  });
  it("cleans text: unescapes, turns control characters into spaces, cuts by characters", () => {
    expect(one("SUMMARY:A\\, B\\; C\\nD").title).toBe("A, B; C D");
    expect(one("SUMMARY:x\u0000y\u001b").title).toBe("x y");
    expect(Array.from(one(`SUMMARY:${"ü".repeat(300)}`).title)).toHaveLength(200);
  });
});

describe("dates and time zones", () => {
  it("reads UTC, TZID and floating (Europe/Berlin) start times", () => {
    expect(iso(one().startsAt)).toBe("2026-10-19T08:00:00.000Z");
    const tz = feedEvents(cal(ev("UID:z", "DTSTART;TZID=Europe/Berlin:20261019T100000")))[0];
    expect(iso(tz.startsAt)).toBe("2026-10-19T08:00:00.000Z");
    const floating = feedEvents(cal(ev("UID:f", "DTSTART:20261102T100000")))[0];
    expect(iso(floating.startsAt)).toBe("2026-11-02T09:00:00.000Z");
  });
  it("refuses malformed dates", () => {
    expect(feedEvents(cal(ev("UID:a", "DTSTART:2026-10-19")))).toEqual([]);
    expect(feedEvents(cal(ev("UID:b", "DTSTART:20261319T100000")))).toEqual([]);
  });
  it("takes the end from DURATION", () => {
    const e = one("DURATION:PT1H30M");
    expect(e.endsAt - e.startsAt).toBe(5_400_000);
    const d = one("DURATION:P1D");
    expect(d.endsAt - d.startsAt).toBe(86_400_000);
  });
});

describe("feedEvents", () => {
  it("refuses a body that is not a calendar", () => {
    expect(() => feedEvents("<html>login</html>")).toThrow(IcsError);
    try {
      feedEvents("nope");
    } catch (err) {
      expect(err.code).toBe("not_ical");
    }
  });

  it("expands a weekly RRULE in wall-clock time, with EXDATE and UNTIL, across DST", () => {
    const text = cal(
      ev(
        "UID:lv-1@tum",
        "DTSTART;TZID=Europe/Berlin:20261019T100000",
        "DTEND;TZID=Europe/Berlin:20261019T120000",
        "RRULE:FREQ=WEEKLY;UNTIL=20261109T235959Z",
        "EXDATE;TZID=Europe/Berlin:20261026T100000",
        "SUMMARY:Fluid Mechanics (MW1420) VO"
      )
    );
    const out = feedEvents(text);
    expect(out.map((e) => iso(e.startsAt))).toEqual([
      "2026-10-19T08:00:00.000Z",
      "2026-11-02T09:00:00.000Z",
      "2026-11-09T09:00:00.000Z",
    ]);
    expect(out[1].endsAt.getTime() - out[1].startsAt.getTime()).toBe(7_200_000);
    expect(out[0]).toMatchObject({ kind: "lecture", title: "Fluid Mechanics (MW1420) VO", status: "confirmed" });
    expect(out[0].refs.codes).toEqual(["MW1420"]);
    // Instance keys are stable: UID|original start.
    expect(out[0].key).toBe(`lv-1@tum|${Date.parse("2026-10-19T08:00:00Z")}`);
  });

  it("honours COUNT, INTERVAL and BYDAY", () => {
    const text = cal(
      ev(
        "UID:u2",
        "DTSTART:20261019T080000Z",
        "DURATION:PT1H",
        "RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;COUNT=3",
        "SUMMARY:Übung"
      )
    );
    const out = feedEvents(text);
    expect(out.map((e) => iso(e.startsAt).slice(0, 10))).toEqual(["2026-10-19", "2026-10-21", "2026-11-02"]);
    expect(out[0].kind).toBe("tutorial");
  });

  it("replaces an instance with its RECURRENCE-ID override and keeps cancelled events as cancelled", () => {
    const text = cal(
      ev("UID:u3", "DTSTART:20261019T080000Z", "DTEND:20261019T090000Z", "RRULE:FREQ=WEEKLY;COUNT=2", "SUMMARY:X"),
      ev(
        "UID:u3",
        "RECURRENCE-ID:20261026T080000Z",
        "DTSTART:20261026T120000Z",
        "DTEND:20261026T130000Z",
        "STATUS:CANCELLED",
        "SUMMARY:X"
      )
    );
    const out = feedEvents(text);
    expect(out).toHaveLength(2);
    expect(iso(out[1].startsAt)).toBe("2026-10-26T12:00:00.000Z");
    expect(out[1].status).toBe("cancelled");
    expect(out[1].key).toBe(`u3|${Date.parse("2026-10-26T08:00:00Z")}`);
  });

  it("keeps all-day events as all-day", () => {
    const out = feedEvents(
      cal(ev("UID:d", "DTSTART;VALUE=DATE:20261103", "DTEND;VALUE=DATE:20261104", "SUMMARY:Holiday"))
    );
    expect(out[0].allDay).toBe(true);
    expect(out[0].endsAt.getTime() - out[0].startsAt.getTime()).toBe(86_400_000);
  });

  it("drops DESCRIPTION, ATTENDEE, ORGANIZER, VALARM and ATTACH, keeping only references", () => {
    const text = cal(
      ev(
        "UID:p",
        "DTSTART:20261019T080000Z",
        "SUMMARY:Seminar",
        "DESCRIPTION:Secret note for Alice LV 950712345 see IN2346",
        "ATTENDEE;CN=Alice:mailto:alice@tum.de",
        "ORGANIZER;CN=Prof:mailto:prof@tum.de",
        "ATTACH:https://example.com/file",
        "BEGIN:VALARM",
        "SUMMARY:alarm text",
        "END:VALARM"
      )
    );
    const [e] = feedEvents(text);
    expect(e.refs).toEqual({ codes: ["IN2346"], lvIds: ["950712345"] });
    const dumped = JSON.stringify(e);
    for (const leaked of ["Secret", "alice", "prof@", "example.com", "alarm text"])
      expect(dumped).not.toContain(leaked);
    expect(Object.keys(e).sort()).toEqual(
      ["allDay", "endsAt", "key", "kind", "location", "refs", "startsAt", "status", "title"].sort()
    );
  });

  it("neutralises CRLF injection in SUMMARY", () => {
    const [e] = feedEvents(cal(ev("UID:i", "DTSTART:20261019T080000Z", "SUMMARY:Hi\\r\\nX-EVIL:1\\nBEGIN:VEVENT")));
    expect(e.title).not.toMatch(/[\r\n]/);
    expect(feedEvents(cal(ev("UID:i", "DTSTART:20261019T080000Z", "SUMMARY:A\\nB")))).toHaveLength(1);
  });

  it("survives a 10 MB line and cuts the title to 200 characters", () => {
    const [e] = feedEvents(cal(ev("UID:big", "DTSTART:20261019T080000Z", `SUMMARY:${"A".repeat(10 * 1024 * 1024)}`)));
    expect(e.title).toHaveLength(200);
  });

  it("refuses 100k events with too_many_events", () => {
    const many = [];
    for (let i = 0; i < 100_000; i++) many.push(...ev(`UID:${i}`, "DTSTART:20261019T080000Z"));
    expect(() => feedEvents(cal(many), { maxEvents: 3000 })).toThrow(/too_many_events/);
  });

  it("bounds the CPU of thousands of open-ended rules (feed-wide expansion budget)", () => {
    const rules = [];
    for (let i = 0; i < 2000; i++) rules.push(...ev(`r${i}`, "DTSTART:20000101T080000Z", "RRULE:FREQ=DAILY"));
    const t0 = Date.now();
    expect(() => feedEvents(cal(rules), { maxEvents: 3000 })).toThrow(/too_many_events/);
    expect(Date.now() - t0).toBeLessThan(5000);
  });

  it("splits a 2 MB line of parameter separators in linear time", () => {
    const hostile = `X-JUNK${";".repeat(2 * 1024 * 1024)}:v`;
    const t0 = Date.now();
    const out = feedEvents(cal(ev("UID:q", "DTSTART:20261019T080000Z", hostile, 'SUMMARY;X="a;b:c";LANGUAGE=de:Kurs')));
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(out.map((e) => e.title)).toEqual(["Kurs"]);
  });

  it("limits a DAILY rule to its BYDAY days and ends one whose BYDAY can never match", () => {
    const daily = (rule) =>
      feedEvents(cal(ev("UID:d1", "DTSTART:20261019T080000Z", "DURATION:PT1H", `RRULE:${rule}`, "SUMMARY:X")));
    expect(daily("FREQ=DAILY;BYDAY=MO,WE;COUNT=3").map((e) => iso(e.startsAt).slice(0, 10))).toEqual([
      "2026-10-19",
      "2026-10-21",
      "2026-10-26",
    ]);
    // 2026-10-19 is a Monday: every 7th day is a Monday, never a Tuesday.
    expect(daily("FREQ=DAILY;INTERVAL=7;BYDAY=TU")).toEqual([]);
  });

  it("filters to the window and counts only in-window instances", () => {
    const text = cal(
      ev("UID:old", "DTSTART:20200101T080000Z", "DTEND:20200101T090000Z"),
      ev("UID:new", "DTSTART:20261019T080000Z", "DTEND:20261019T090000Z")
    );
    const out = feedEvents(text, {
      maxEvents: 1,
      windowStart: new Date("2026-01-01T00:00:00Z"),
      windowEnd: new Date("2027-01-01T00:00:00Z"),
    });
    expect(out.map((e) => e.key)).toEqual(["new"]);
  });
});

describe("kind and references", () => {
  it("classifies TUMonline type suffixes", () => {
    expect(kindOf("Thermodynamik VO")).toBe("lecture");
    expect(kindOf("Thermodynamik UE Gruppe 3")).toBe("tutorial");
    expect(kindOf("Praktikum CFD")).toBe("lab");
    expect(kindOf("Klausur Thermodynamik")).toBe("exam");
    expect(kindOf("Something")).toBeNull();
  });
  it("caps references", () => {
    const text = Array.from({ length: 30 }, (_, i) => `MW${1000 + i} ${100000 + i}`).join(" ");
    const r = refsOf(text);
    expect(r.codes).toHaveLength(10);
    expect(r.lvIds).toHaveLength(10);
  });
  it("lists labelled LV numbers and URL parameters before generic digit runs", () => {
    const desc = "Raum 0123456 Stand 20261019 LV-Nr. 950712345";
    expect(refsOf(desc).lvIds[0]).toBe("950712345");
    expect(refsOf("see 123456789 then LV 950712345").lvIds[0]).toBe("950712345");
    expect(
      refsOf("", "", "https://campus.tum.de/tumonline/ee/ui/ca2/app/desktop/#/slc.tm.cp/student/courses/950712345")
        .lvIds
    ).toContain("950712345");
    expect(refsOf("", "", "https://x.example/lv?foo=111111111&LvNr=950712345").lvIds[0]).toBe("950712345");
    // Labels across texts win over a generic run in an earlier text.
    expect(refsOf("room 111111", "Nr.: 950712345").lvIds[0]).toBe("950712345");
  });
  it("ignores 8-digit dates and phone-like numbers", () => {
    expect(refsOf("Stand 20261019, 20260101").lvIds).toEqual([]);
    expect(refsOf("Tel. +49 89 28912345 or 089 28912345 or +4989289123").lvIds).toEqual([]);
    expect(refsOf("Call 0049 89 289 12345").lvIds).toEqual([]);
    expect(refsOf("Lecture 950712345 on 20261019").lvIds).toEqual(["950712345"]);
  });
});

describe("window", () => {
  it("drops single events outside the window, in both directions", () => {
    const text = cal(
      ev("UID:past", "DTSTART:20200101T080000Z", "DTEND:20200101T090000Z"),
      ev("UID:now", "DTSTART:20261019T080000Z", "DTEND:20261019T090000Z"),
      ev("UID:future", "DTSTART:20300101T080000Z", "DTEND:20300101T090000Z")
    );
    const out = feedEvents(text, {
      windowStart: new Date("2026-01-01T00:00:00Z"),
      windowEnd: new Date("2027-01-01T00:00:00Z"),
    });
    expect(out.map((e) => e.key)).toEqual(["now"]);
  });
});

// The shared parser now reads Windows/Outlook zone names and MONTHLY/YEARLY rules, and reports
// tz_fallback / rrule_first_only under `notes`. feedEvents keeps only the events: an approximated
// event is a normal event here, never an error or a dropped one.
describe("shared-parser diagnostics (tz_fallback, rrule_first_only)", () => {
  it("reads a Windows zone name and an Outlook label in that zone", () => {
    const win = feedEvents(cal(ev("UID:w", "DTSTART;TZID=W. Europe Standard Time:20261019T100000")))[0];
    expect(iso(win.startsAt)).toBe("2026-10-19T08:00:00.000Z");
    const outlook = feedEvents(
      cal(ev("UID:o", 'DTSTART;TZID="(UTC+01:00) Amsterdam, Berlin, Bern, Rome, Stockholm, Vienna":20261102T100000'))
    )[0];
    expect(iso(outlook.startsAt)).toBe("2026-11-02T09:00:00.000Z");
  });

  it("keeps an event with an unknown TZID, read in Europe/Berlin", () => {
    const out = feedEvents(cal(ev("UID:u", "DTSTART;TZID=Mars/Olympus:20261019T100000", "SUMMARY:Unknown zone")));
    expect(out.map((e) => [e.title, iso(e.startsAt)])).toEqual([["Unknown zone", "2026-10-19T08:00:00.000Z"]]);
  });

  it("expands a MONTHLY series with a UID|start key per instance", () => {
    const out = feedEvents(
      cal(ev("UID:m", "DTSTART:20261015T080000Z", "RRULE:FREQ=MONTHLY;BYMONTHDAY=15;COUNT=2", "SUMMARY:Monthly"))
    );
    expect(out.map((e) => iso(e.startsAt))).toEqual(["2026-10-15T08:00:00.000Z", "2026-11-15T08:00:00.000Z"]);
    expect(out[0].key).toBe(`m|${Date.parse("2026-10-15T08:00:00Z")}`);
  });

  it("keeps the first instance of a rule it cannot expand", () => {
    const out = feedEvents(cal(ev("UID:h", "DTSTART:20261015T080000Z", "RRULE:FREQ=HOURLY", "SUMMARY:Hourly")));
    expect(out.map((e) => iso(e.startsAt))).toEqual(["2026-10-15T08:00:00.000Z"]);
  });
});

import { describe, expect, it } from "vitest";
import { IcsError, MAX_EVENTS, parseIcs, utcToWall, wallToUtc } from "./icsParse.js";

const TZ = "Europe/Berlin";
const WINDOW = { to: "2027-02-12" };
const cal = (...events) =>
  `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//test//EN\r\n${events.join("\r\n")}\r\nEND:VCALENDAR\r\n`;
const vevent = (...lines) => ["BEGIN:VEVENT", ...lines, "END:VEVENT"].join("\r\n");
const parse = (text, opts = {}) => parseIcs(text, { tz: TZ, window: WINDOW, ...opts });
const starts = (r) => r.events.map((e) => e.from);

describe("time zones", () => {
  it("converts wall time to UTC and back across the DST change", () => {
    expect(new Date(wallToUtc("2026-10-19", 600, TZ)).toISOString()).toBe("2026-10-19T08:00:00.000Z"); // CEST
    expect(new Date(wallToUtc("2026-10-26", 600, TZ)).toISOString()).toBe("2026-10-26T09:00:00.000Z"); // CET
    expect(utcToWall(Date.parse("2026-10-26T09:00:00Z"), TZ)).toBe("2026-10-26T10:00");
  });
});

describe("single events", () => {
  it("reads floating, TZID and UTC times into the term's wall time", () => {
    const r = parse(
      cal(
        vevent("UID:a", "DTSTART:20261013T100000", "DTEND:20261013T113000", "SUMMARY:A"),
        vevent(
          "UID:b",
          "DTSTART;TZID=Europe/Berlin:20261014T140000",
          "DTEND;TZID=Europe/Berlin:20261014T153000",
          "SUMMARY:B"
        ),
        vevent("UID:c", "DTSTART:20261015T080000Z", "DTEND:20261015T093000Z", "SUMMARY:C", "LOCATION:Raum\\, 1")
      )
    );
    expect(r.events).toEqual([
      { summary: "A", location: "", from: "2026-10-13T10:00", to: "2026-10-13T11:30" },
      { summary: "B", location: "", from: "2026-10-14T14:00", to: "2026-10-14T15:30" },
      { summary: "C", location: "Raum, 1", from: "2026-10-15T10:00", to: "2026-10-15T11:30" },
    ]);
  });

  it("unfolds long lines and skips what a timetable cannot use, counting it", () => {
    const r = parse(
      cal(
        vevent("UID:fold", "DTSTART:20261013T100000", "DTEND:20261013T110000", "SUMMARY:Very long", "  title"),
        vevent("UID:day", "DTSTART;VALUE=DATE:20261014", "DTEND;VALUE=DATE:20261015", "SUMMARY:Holiday"),
        vevent("UID:cx", "DTSTART:20261015T100000", "DTEND:20261015T110000", "STATUS:CANCELLED", "SUMMARY:Gone"),
        vevent("UID:noend", "DTSTART:20261016T100000", "SUMMARY:No end"),
        vevent("UID:two", "DTSTART:20261016T230000", "DTEND:20261017T010000", "SUMMARY:Overnight"),
        vevent("UID:bad", "DTSTART:20261016T100000Z", "DTEND:20261016T090000Z", "SUMMARY:Ends first")
      )
    );
    expect(r.events.map((e) => e.summary)).toEqual(["Very long title"]);
    expect(r.skipped).toEqual({
      all_day: 1,
      cancelled: 1,
      no_end: 1,
      multi_day: 1,
      bad_date: 1,
    });
    expect(r.notes).toEqual({});
  });
});

describe("weekly recurrence", () => {
  const weekly = (extra = []) =>
    vevent(
      "UID:lec",
      "DTSTART;TZID=Europe/Berlin:20261012T094500",
      "DTEND;TZID=Europe/Berlin:20261012T111500",
      "RRULE:FREQ=WEEKLY;UNTIL=20270205T000000Z",
      "SUMMARY:Fluid Mechanics VO",
      ...extra
    );

  it("expands to every Monday until UNTIL, stopping at the window", () => {
    const r = parse(cal(weekly()));
    expect(r.events).toHaveLength(17); // 12 Oct … 1 Feb
    expect(starts(r)[0]).toBe("2026-10-12T09:45");
    expect(starts(r).at(-1)).toBe("2027-02-01T09:45");
    expect(parse(cal(weekly()), { window: { to: "2026-10-26" } }).events).toHaveLength(3);
  });

  it("EXDATE removes the Christmas-break weeks", () => {
    const r = parse(
      cal(
        weekly([
          "EXDATE;TZID=Europe/Berlin:20261221T094500,20261228T094500",
          "EXDATE;TZID=Europe/Berlin:20270104T094500",
        ])
      )
    );
    expect(r.events).toHaveLength(14);
    for (const d of ["2026-12-21", "2026-12-28", "2027-01-04"])
      expect(starts(r).some((s) => s.startsWith(d))).toBe(false);
    expect(starts(r)).toContain("2026-12-14T09:45");
    expect(starts(r)).toContain("2027-01-11T09:45");
  });

  it("COUNT, INTERVAL and BYDAY", () => {
    const r = parse(
      cal(
        vevent(
          "UID:x",
          "DTSTART:20261013T100000",
          "DTEND:20261013T113000",
          "RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,TH;COUNT=5"
        )
      )
    );
    expect(starts(r).map((s) => s.slice(0, 10))).toEqual([
      "2026-10-13",
      "2026-10-15",
      "2026-10-27",
      "2026-10-29",
      "2026-11-10",
    ]);
  });

  it("keeps the wall time across the DST change for a TZID event, and the UTC time for a UTC one", () => {
    const berlin = parse(cal(weekly()));
    expect(starts(berlin).filter((s) => ["2026-10-19", "2026-10-26"].includes(s.slice(0, 10)))).toEqual([
      "2026-10-19T09:45",
      "2026-10-26T09:45",
    ]);
    const utc = parse(
      cal(vevent("UID:u", "DTSTART:20261019T080000Z", "DTEND:20261019T093000Z", "RRULE:FREQ=WEEKLY;COUNT=2"))
    );
    expect(starts(utc)).toEqual(["2026-10-19T10:00", "2026-10-26T09:00"]);
  });

  it("a RECURRENCE-ID instance replaces the master's: cancelled is dropped, moved is moved", () => {
    const r = parse(
      cal(
        weekly(),
        vevent(
          "UID:lec",
          "RECURRENCE-ID;TZID=Europe/Berlin:20261019T094500",
          "DTSTART;TZID=Europe/Berlin:20261019T094500",
          "DTEND;TZID=Europe/Berlin:20261019T111500",
          "STATUS:CANCELLED"
        ),
        vevent(
          "UID:lec",
          "RECURRENCE-ID;TZID=Europe/Berlin:20261026T094500",
          "DTSTART;TZID=Europe/Berlin:20261027T140000",
          "DTEND;TZID=Europe/Berlin:20261027T153000",
          "SUMMARY:Fluid Mechanics VO (moved)"
        )
      )
    );
    expect(r.events).toHaveLength(16); // 17 - cancelled - moved-away + moved-to
    expect(starts(r)).not.toContain("2026-10-19T09:45");
    expect(starts(r)).not.toContain("2026-10-26T09:45");
    expect(r.events.find((e) => e.from === "2026-10-27T14:00").summary).toBe("Fluid Mechanics VO (moved)");
    expect(r.skipped.cancelled).toBe(1);
  });
});

describe("hostile or broken input", () => {
  it("refuses a non-calendar body", () => {
    expect(() => parse("<html>login</html>")).toThrow(IcsError);
    expect(() => parse("<html>login</html>")).toThrow("not_ical");
  });

  it("refuses more than MAX_EVENTS events", () => {
    const one = vevent("UID:1", "DTSTART:20261013T100000", "DTEND:20261013T110000");
    expect(() => parse(cal(...Array(MAX_EVENTS + 1).fill(one)))).toThrow("too_many_events");
    expect(parse(cal(...Array(MAX_EVENTS).fill(one))).events).toHaveLength(MAX_EVENTS);
  });

  it("an endless rule is bounded by the window", () => {
    const r = parse(cal(vevent("UID:e", "DTSTART:20261012T100000", "DTEND:20261012T110000", "RRULE:FREQ=WEEKLY")));
    expect(r.events).toHaveLength(18);
  });
});

// Ported from I3's parser review (personal-calendar import): the same hostile
// inputs must stay bounded in the shared parser.
describe("denial-of-service bounds", () => {
  it("survives a 10 MB line and cuts the summary", () => {
    const r = parse(
      cal(
        vevent(
          "UID:big",
          "DTSTART:20261019T080000Z",
          "DTEND:20261019T090000Z",
          `SUMMARY:${"A".repeat(10 * 1024 * 1024)}`
        )
      )
    );
    expect(r.events).toHaveLength(1);
    expect(r.events[0].summary.length).toBeLessThanOrEqual(1000);
  });

  it("refuses 100k events with too_many_events", () => {
    const one = vevent("UID:1", "DTSTART:20261019T080000Z", "DTEND:20261019T090000Z");
    expect(() => parse(cal(...Array(100_000).fill(one)))).toThrow("too_many_events");
  });

  it("bounds the CPU of thousands of open-ended rules (feed-wide expansion budget)", () => {
    const rules = Array.from({ length: 2000 }, (_, i) =>
      vevent(`UID:r${i}`, "DTSTART:20000101T080000Z", "DTEND:20000101T090000Z", "RRULE:FREQ=DAILY")
    );
    const t0 = Date.now();
    expect(() => parse(cal(...rules), { maxEvents: 3000 })).toThrow("too_many_events");
    expect(Date.now() - t0).toBeLessThan(5000);
  });

  it("caps the occurrences returned at maxEvents", () => {
    const rule = vevent("UID:w", "DTSTART:20261012T100000", "DTEND:20261012T110000", "RRULE:FREQ=WEEKLY");
    expect(() => parse(cal(rule), { maxEvents: 10 })).toThrow("too_many_events");
    expect(parse(cal(rule), { maxEvents: 18 }).events).toHaveLength(18);
  });

  it("charges EXDATE values to the budget", () => {
    const exdates = `EXDATE:${Array(50_000).fill("20261019T080000Z").join(",")}`;
    const r = vevent("UID:x", "DTSTART:20261012T080000Z", "DTEND:20261012T090000Z", "RRULE:FREQ=WEEKLY", exdates);
    expect(() => parse(cal(r), { maxEvents: 100 })).toThrow("too_many_events");
  });

  it("splits a 2 MB line of parameter separators in linear time, quotes respected", () => {
    const hostile = `X-JUNK${";".repeat(2 * 1024 * 1024)}:v`;
    const t0 = Date.now();
    const r = parse(
      cal(
        vevent(
          "UID:q",
          "DTSTART:20261019T080000Z",
          "DTEND:20261019T090000Z",
          hostile,
          'SUMMARY;X="a;b:c";LANGUAGE=de:Kurs'
        )
      )
    );
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(r.events.map((e) => e.summary)).toEqual(["Kurs"]);
  });

  it("limits a DAILY rule to its BYDAY days and ends one whose BYDAY can never match", () => {
    const daily = (rule) =>
      starts(parse(cal(vevent("UID:d1", "DTSTART:20261019T080000Z", "DURATION:PT1H", `RRULE:${rule}`))));
    expect(daily("FREQ=DAILY;BYDAY=MO,WE;COUNT=3").map((s) => s.slice(0, 10))).toEqual([
      "2026-10-19",
      "2026-10-21",
      "2026-10-26",
    ]);
    // 2026-10-19 is a Monday: every 7th day is a Monday, never a Tuesday.
    const t0 = Date.now();
    expect(daily("FREQ=DAILY;INTERVAL=7;BYDAY=TU")).toEqual([]);
    expect(Date.now() - t0).toBeLessThan(1000);
  });

  it("neutralises CRLF injection and control characters in SUMMARY", () => {
    const r = parse(
      cal(
        vevent(
          "UID:i",
          "DTSTART:20261019T080000Z",
          "DTEND:20261019T090000Z",
          "SUMMARY:Hi\\r\\nX-EVIL:1\\nBEGIN:VEVENT\u0007"
        )
      )
    );
    expect(r.events).toHaveLength(1);
    expect(r.events[0].summary).not.toMatch(/[\r\n]/);
    expect(r.events[0].summary).not.toContain(String.fromCharCode(7));
  });

  it("refuses impossible dates", () => {
    const r = parse(cal(vevent("UID:m", "DTSTART:20261319T100000", "DTEND:20261319T110000")));
    expect(r.skipped).toEqual({ bad_date: 1 });
  });
});

describe("DURATION, nested components, window.from", () => {
  it("takes the end from DURATION when there is no DTEND", () => {
    const r = parse(cal(vevent("UID:d", "DTSTART:20261013T100000", "DURATION:PT1H30M", "SUMMARY:D")));
    expect(r.events).toEqual([{ summary: "D", location: "", from: "2026-10-13T10:00", to: "2026-10-13T11:30" }]);
  });

  it("never reads a VALARM's lines as the event's", () => {
    const r = parse(
      cal(
        vevent(
          "UID:a",
          "DTSTART:20261013T100000",
          "DTEND:20261013T110000",
          "BEGIN:VALARM",
          "SUMMARY:alarm text",
          "END:VALARM"
        )
      )
    );
    expect(r.events[0].summary).toBe("");
  });

  it("drops single events that start after window.to, before counting them against maxEvents", () => {
    const at = (uid, day) => vevent(`UID:${uid}`, `DTSTART:${day}T100000`, `DTEND:${day}T110000`);
    const text = cal(at("a", "20261012"), at("b", "20261013"), at("c", "20280601"), at("d", "20280602"));
    const r = parse(text, { window: { to: "2027-02-12" }, maxEvents: 2 });
    expect(starts(r)).toEqual(["2026-10-12T10:00", "2026-10-13T10:00"]);
  });

  it("drops occurrences that end before window.from", () => {
    const rule = vevent("UID:w", "DTSTART:20261012T100000", "DTEND:20261012T110000", "RRULE:FREQ=WEEKLY");
    const r = parse(cal(rule), { window: { from: "2027-01-25", to: "2027-02-12" } });
    expect(starts(r)).toEqual(["2027-01-25T10:00", "2027-02-01T10:00", "2027-02-08T10:00"]);
  });
});

describe("detail mode (personal calendar)", () => {
  const detail = (text, opts = {}) => parse(text, { detail: true, ...opts }).events;

  it("keys instances UID|original start and keeps cancelled overrides as cancelled", () => {
    const out = detail(
      cal(
        vevent(
          "UID:u3",
          "DTSTART:20261019T080000Z",
          "DTEND:20261019T090000Z",
          "RRULE:FREQ=WEEKLY;COUNT=2",
          "SUMMARY:X"
        ),
        vevent(
          "UID:u3",
          "RECURRENCE-ID:20261026T080000Z",
          "DTSTART:20261026T120000Z",
          "DTEND:20261026T130000Z",
          "STATUS:CANCELLED",
          "SUMMARY:X"
        ),
        vevent("UID:single", "DTSTART:20261020T080000Z", "SUMMARY:Y")
      )
    );
    expect(out.map((e) => [e.key, e.status])).toEqual([
      [`u3|${Date.parse("2026-10-19T08:00:00Z")}`, "confirmed"],
      ["single", "confirmed"],
      [`u3|${Date.parse("2026-10-26T08:00:00Z")}`, "cancelled"],
    ]);
    expect(out[1].end - out[1].start).toBe(0); // no DTEND, no DURATION: ends at its start
    expect(out[2].start).toBe(Date.parse("2026-10-26T12:00:00Z"));
  });

  it("keeps all-day events as all-day, one day long", () => {
    const [e] = detail(cal(vevent("UID:d", "DTSTART;VALUE=DATE:20261103", "SUMMARY:Holiday")));
    expect(e).toMatchObject({ allDay: true, from: "2026-11-03T00:00", to: "2026-11-04T00:00" });
  });

  it("passes DESCRIPTION, URL and CATEGORIES text on, never ATTENDEE, ORGANIZER, ATTACH or VALARM", () => {
    const [e] = detail(
      cal(
        vevent(
          "UID:p",
          "DTSTART:20261019T080000Z",
          "SUMMARY:Seminar",
          "DESCRIPTION:see IN2346",
          "URL:https://campus.tum.de/x?lv=950712345",
          "CATEGORIES:SE",
          "ATTENDEE;CN=Alice:mailto:alice@tum.de",
          "ORGANIZER;CN=Prof:mailto:prof@tum.de",
          "ATTACH:https://example.com/file",
          "BEGIN:VALARM",
          "SUMMARY:alarm text",
          "END:VALARM"
        )
      )
    );
    expect(e).toMatchObject({ description: "see IN2346", categories: "SE" });
    const dumped = JSON.stringify(e);
    for (const leaked of ["alice", "prof@", "example.com", "alarm text"]) expect(dumped).not.toContain(leaked);
  });
});

// ---- Windows time zone names, Outlook labels, unknown zones ----------------

describe("Windows and Outlook time zone names", () => {
  const at = (tzid, { date = "20270112", tz = "UTC", extra = [] } = {}) =>
    parse(
      cal(
        vevent(
          "UID:z",
          `DTSTART;TZID=${tzid}:${date}T100000`,
          `DTEND;TZID=${tzid}:${date}T110000`,
          "SUMMARY:Z",
          ...extra
        )
      ),
      { tz, window: { to: "2030-01-01" } }
    );

  // 10:00 on a January day, read back as a UTC wall time: the offset of the zone.
  it.each([
    ["W. Europe Standard Time", "09:00"],
    ["Central Europe Standard Time", "09:00"],
    ["Central European Standard Time", "09:00"],
    ["Romance Standard Time", "09:00"],
    ["GMT Standard Time", "10:00"],
    ["Greenwich Standard Time", "10:00"],
    ["E. Europe Standard Time", "08:00"],
    ["FLE Standard Time", "08:00"],
    ["GTB Standard Time", "08:00"],
    ["UTC", "10:00"],
    ["Eastern Standard Time", "15:00"],
    ["Central Standard Time", "16:00"],
    ["Mountain Standard Time", "17:00"],
    ["Pacific Standard Time", "18:00"],
    ["Tokyo Standard Time", "01:00"],
    ["China Standard Time", "02:00"],
    ["India Standard Time", "04:30"],
  ])("maps %s to its IANA zone", (name, utcTime) => {
    const r = at(name);
    expect(r.events[0].from.slice(11)).toBe(utcTime);
    expect(r.notes).toEqual({});
    expect(r.skipped).toEqual({});
  });

  it("strips quotes, spaces and case, and keeps the wall time across DST", () => {
    const r = at('"  w. europe standard time "', {
      date: "20261019",
      extra: ["RRULE:FREQ=WEEKLY;COUNT=2"],
    });
    expect(r.events.map((e) => e.from)).toEqual(["2026-10-19T08:00", "2026-10-26T09:00"]);
  });

  it("reads an Outlook '(UTC+01:00) Amsterdam, Berlin, …' label by its offset and city", () => {
    const label = '"(UTC+01:00) Amsterdam, Berlin, Bern, Rome, Stockholm, Vienna"';
    expect(at(label).events[0].from.slice(11)).toBe("09:00");
    expect(at(label).notes).toEqual({});
    // commas escaped as TEXT, as some exporters write them
    expect(at('"(UTC+01:00) Brussels\\, Copenhagen\\, Madrid\\, Paris"').events[0].from.slice(11)).toBe("09:00");
    expect(at('"(UTC+00:00) Dublin, Edinburgh, Lisbon, London"').events[0].from.slice(11)).toBe("10:00");
    expect(at('"(GMT-05:00) Eastern Time (US & Canada)"').events[0].from.slice(11)).toBe("15:00");
    expect(at('"(UTC+09:00) Osaka, Sapporo, Tokyo"').events[0].from.slice(11)).toBe("01:00");
  });

  it("falls back when an Outlook label's offset and city disagree or it names no known city", () => {
    for (const label of ['"(UTC+05:00) Amsterdam, Berlin"', '"(UTC+01:00)"', '"(UTC+01:00) Atlantis"']) {
      const r = at(label, { tz: "America/New_York" });
      expect(r.notes).toEqual({ tz_fallback: 1 });
      expect(r.events[0].from.slice(11)).toBe("10:00");
    }
  });

  it("an unknown TZID falls back to the caller's tz and is counted in notes, not skipped", () => {
    const r = at("Mars/Olympus", { tz: "Europe/Berlin" });
    expect(r.events).toEqual([{ summary: "Z", location: "", from: "2027-01-12T10:00", to: "2027-01-12T11:00" }]);
    expect(r.notes).toEqual({ tz_fallback: 1 });
    expect(r.skipped).toEqual({});
  });

  it("counts a fallback once per event, not once per DTSTART, DTEND and EXDATE", () => {
    const r = at("Mars/Olympus", {
      date: "20261019",
      extra: ["RRULE:FREQ=WEEKLY;COUNT=3", "EXDATE;TZID=Mars/Olympus:20261026T100000"],
    });
    expect(r.events.map((e) => e.from)).toEqual(["2026-10-19T10:00", "2026-11-02T10:00"]);
    expect(r.notes).toEqual({ tz_fallback: 1 });
  });

  it("does not count a fallback for an event that is skipped anyway", () => {
    const r = parse(
      cal(
        vevent(
          "UID:c",
          "DTSTART;TZID=Mars/Olympus:20261019T100000",
          "DTEND;TZID=Mars/Olympus:20261019T110000",
          "STATUS:CANCELLED"
        )
      )
    );
    expect(r.notes).toEqual({});
  });

  it("treats an absurdly long TZID as unknown, without throwing", () => {
    const r = at("X".repeat(100_000), { tz: "Europe/Berlin" });
    expect(r.notes).toEqual({ tz_fallback: 1 });
    expect(r.events).toHaveLength(1);
  });

  it("still skips an event when the caller's own fallback zone is invalid", () => {
    const r = at("Mars/Olympus", { tz: "Nowhere/Land" });
    expect(r.events).toEqual([]);
    expect(r.skipped).toEqual({ bad_tz: 1 });
  });
});

// ---- MONTHLY, YEARLY, and first-instance-only ------------------------------

describe("monthly and yearly recurrence", () => {
  const rule = (dtstart, rrule, extra = [], opts = {}) =>
    starts(
      parse(
        cal(vevent("UID:m", `DTSTART:${dtstart}T100000`, `DTEND:${dtstart}T110000`, `RRULE:${rrule}`, ...extra)),
        opts
      )
    );
  const days = (list) => list.map((s) => s.slice(0, 10));

  it("MONTHLY;BYMONTHDAY stops at the window", () => {
    expect(days(rule("20261015", "FREQ=MONTHLY;BYMONTHDAY=15"))).toEqual([
      "2026-10-15",
      "2026-11-15",
      "2026-12-15",
      "2027-01-15",
    ]);
  });

  it("MONTHLY without BY parts repeats the DTSTART day and skips months that lack it", () => {
    expect(days(rule("20261031", "FREQ=MONTHLY"))).toEqual(["2026-10-31", "2026-12-31", "2027-01-31"]);
  });

  it("MONTHLY;BYMONTHDAY=-1 is the last day of each month", () => {
    expect(days(rule("20261031", "FREQ=MONTHLY;BYMONTHDAY=-1"))).toEqual([
      "2026-10-31",
      "2026-11-30",
      "2026-12-31",
      "2027-01-31",
    ]);
  });

  it("MONTHLY;BYDAY with an ordinal: 2TU and -1FR", () => {
    expect(days(rule("20261013", "FREQ=MONTHLY;BYDAY=2TU"))).toEqual([
      "2026-10-13",
      "2026-11-10",
      "2026-12-08",
      "2027-01-12",
      "2027-02-09",
    ]);
    expect(days(rule("20261030", "FREQ=MONTHLY;BYDAY=-1FR"))).toEqual([
      "2026-10-30",
      "2026-11-27",
      "2026-12-25",
      "2027-01-29",
    ]);
  });

  it("MONTHLY;BYDAY without an ordinal is every such weekday of the month", () => {
    expect(days(rule("20261005", "FREQ=MONTHLY;BYDAY=MO;COUNT=6"))).toEqual([
      "2026-10-05",
      "2026-10-12",
      "2026-10-19",
      "2026-10-26",
      "2026-11-02",
      "2026-11-09",
    ]);
  });

  it("MONTHLY BYSETPOS picks within the month's set (last weekday)", () => {
    expect(days(rule("20261030", "FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1"))).toEqual([
      "2026-10-30",
      "2026-11-30",
      "2026-12-31",
      "2027-01-29",
    ]);
  });

  it("MONTHLY with BYMONTHDAY and BYDAY together is their intersection (Friday the 13th)", () => {
    expect(days(rule("20261113", "FREQ=MONTHLY;BYMONTHDAY=13;BYDAY=FR", [], { window: { to: "2027-12-31" } }))).toEqual(
      ["2026-11-13", "2027-08-13"]
    );
  });

  it("honours INTERVAL, COUNT, UNTIL and EXDATE", () => {
    expect(days(rule("20261005", "FREQ=MONTHLY;INTERVAL=2;BYMONTHDAY=5"))).toEqual([
      "2026-10-05",
      "2026-12-05",
      "2027-02-05",
    ]);
    expect(days(rule("20261015", "FREQ=MONTHLY;BYMONTHDAY=15;COUNT=2"))).toEqual(["2026-10-15", "2026-11-15"]);
    expect(days(rule("20261015", "FREQ=MONTHLY;BYMONTHDAY=15;UNTIL=20261201T000000Z"))).toEqual([
      "2026-10-15",
      "2026-11-15",
    ]);
    expect(days(rule("20261015", "FREQ=MONTHLY;BYMONTHDAY=15", ["EXDATE:20261115T100000"]))).toEqual([
      "2026-10-15",
      "2026-12-15",
      "2027-01-15",
    ]);
  });

  it("YEARLY repeats month and day, skipping a 29 February that does not exist", () => {
    const y = (dtstart, extra, to) => days(rule(dtstart, `FREQ=YEARLY${extra}`, [], { window: { to } }));
    expect(y("20261019", "", "2029-12-31")).toEqual(["2026-10-19", "2027-10-19", "2028-10-19", "2029-10-19"]);
    expect(y("20280229", "", "2036-12-31")).toEqual(["2028-02-29", "2032-02-29", "2036-02-29"]);
    expect(y("20261019", ";COUNT=2", "2040-01-01")).toEqual(["2026-10-19", "2027-10-19"]);
  });

  it("YEARLY;BYMONTH;BYDAY is the Nth weekday of that month", () => {
    expect(days(rule("20261019", "FREQ=YEARLY;BYMONTH=10;BYDAY=3MO", [], { window: { to: "2028-01-01" } }))).toEqual([
      "2026-10-19",
      "2027-10-18",
    ]);
  });

  it("keeps the wall time across DST for a TZID monthly rule", () => {
    const r = parse(
      cal(
        vevent(
          "UID:t",
          "DTSTART;TZID=W. Europe Standard Time:20261015T100000",
          "DTEND;TZID=W. Europe Standard Time:20261015T110000",
          "RRULE:FREQ=MONTHLY;BYMONTHDAY=15;COUNT=2"
        )
      ),
      { tz: "UTC", window: WINDOW }
    );
    expect(r.events.map((e) => e.from)).toEqual(["2026-10-15T08:00", "2026-11-15T09:00"]);
  });

  it("keys the instances of a monthly series by UID|start in detail mode", () => {
    const out = parse(
      cal(vevent("UID:k", "DTSTART:20261015T080000Z", "DTEND:20261015T090000Z", "RRULE:FREQ=MONTHLY;COUNT=2")),
      { detail: true }
    ).events;
    expect(out.map((e) => e.key)).toEqual([
      `k|${Date.parse("2026-10-15T08:00:00Z")}`,
      `k|${Date.parse("2026-11-15T08:00:00Z")}`,
    ]);
  });
});

describe("rules that cannot be expanded emit their first instance only", () => {
  const first = (rrule, extra = []) =>
    parse(
      cal(vevent("UID:f", "DTSTART:20261015T100000", "DTEND:20261015T110000", "SUMMARY:F", `RRULE:${rrule}`, ...extra))
    );

  it.each([
    "FREQ=HOURLY",
    "FREQ=SECONDLY;COUNT=5",
    "FREQ=FORTNIGHTLY",
    "COUNT=3",
    "garbage",
    "FREQ=MONTHLY;BYMONTHDAY=abc",
    "FREQ=MONTHLY;BYMONTHDAY=0",
    "FREQ=MONTHLY;BYDAY=XX",
    "FREQ=MONTHLY;BYYEARDAY=100",
    "FREQ=YEARLY;BYWEEKNO=20",
    "FREQ=YEARLY;BYDAY=2TU",
  ])("%s", (rrule) => {
    const r = first(rrule);
    expect(r.events).toEqual([{ summary: "F", location: "", from: "2026-10-15T10:00", to: "2026-10-15T11:00" }]);
    expect(r.notes).toEqual({ rrule_first_only: 1 });
    expect(r.skipped).toEqual({});
  });

  it("still lets EXDATE remove the first instance", () => {
    expect(first("FREQ=HOURLY", ["EXDATE:20261015T100000"]).events).toEqual([]);
  });

  it("a supported rule is not counted", () => {
    expect(first("FREQ=MONTHLY;BYMONTHDAY=15;COUNT=1").notes).toEqual({});
  });

  it("keeps the series key in detail mode, so the first instance keeps its identity", () => {
    const [e] = parse(cal(vevent("UID:f", "DTSTART:20261015T080000Z", "DTEND:20261015T090000Z", "RRULE:FREQ=HOURLY")), {
      detail: true,
    }).events;
    expect(e.key).toBe(`f|${Date.parse("2026-10-15T08:00:00Z")}`);
  });
});

describe("monthly and yearly denial-of-service bounds", () => {
  it("bounds thousands of open-ended monthly and yearly rules with the feed-wide budget", () => {
    const rules = Array.from({ length: 2000 }, (_, i) =>
      vevent(
        `UID:r${i}`,
        "DTSTART:20000131T080000Z",
        "DTEND:20000131T090000Z",
        `RRULE:FREQ=${i % 2 ? "MONTHLY" : "YEARLY"};BYMONTHDAY=-1`
      )
    );
    const t0 = Date.now();
    expect(() => parse(cal(...rules), { window: {}, maxEvents: 3000 })).toThrow("too_many_events");
    expect(Date.now() - t0).toBeLessThan(5000);
  });

  it("ends a rule that can never match instead of spinning", () => {
    const t0 = Date.now();
    const r = parse(
      cal(
        vevent(
          "UID:n",
          "DTSTART:20261031T080000Z",
          "DTEND:20261031T090000Z",
          "RRULE:FREQ=MONTHLY;INTERVAL=12;BYMONTHDAY=31"
        )
      ),
      { window: {} }
    );
    expect(r.events.length).toBeLessThanOrEqual(200);
    expect(Date.now() - t0).toBeLessThan(1000);
  });

  it("an open-ended monthly rule stops at the step cap with no window", () => {
    const r = parse(cal(vevent("UID:o", "DTSTART:20261015T080000Z", "DTEND:20261015T090000Z", "RRULE:FREQ=MONTHLY")), {
      window: {},
    });
    expect(r.events.length).toBeGreaterThan(100);
    expect(r.events.length).toBeLessThanOrEqual(200);
  });
});

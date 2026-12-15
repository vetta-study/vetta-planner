import { describe, expect, it } from "vitest";
import { eventsToSlotRows } from "./eventSlots.js";

// SoSe-like term: 14 Apr – 17 Jul 2027 (Wed start), a holiday week at Pentecost.
const TERM = {
  lectureStart: "2027-04-14",
  lectureEnd: "2027-07-16",
  holidays: [{ from: "2027-05-17", to: "2027-05-21" }],
};
const ev = (code, from, to, extra = {}) => ({ code, kind: "lecture", group: "", from, to, room: "", ...extra });

describe("eventsToSlotRows", () => {
  it("collapses one weekly event into a slot and says 'all' when every teaching week has it", () => {
    const events = [];
    for (let d = new Date("2027-04-14T00:00Z"); d <= new Date("2027-07-16T00:00Z"); d.setUTCDate(d.getUTCDate() + 7)) {
      const day = d.toISOString().slice(0, 10);
      if (day >= "2027-05-17" && day <= "2027-05-21") continue; // holiday week: no class, and not a teaching week
      events.push(ev("AB1234", `${day}T10:00`, `${day}T11:30`, { room: "H1" }));
    }
    const { rows, codes } = eventsToSlotRows(events, TERM);
    expect(rows).toEqual([
      {
        code: "AB1234",
        kind: "lecture",
        group: "",
        weekday: 3,
        start: "10:00",
        end: "11:30",
        weeks: "all",
        room: "H1",
      },
    ]);
    expect([...codes]).toEqual(["AB1234"]);
  });

  it("lists the weeks when the slot misses a teaching week, and drops Sundays and dates outside the lecture weeks", () => {
    const { rows } = eventsToSlotRows(
      [
        ev("AB1234", "2027-04-14T10:00", "2027-04-14T11:00"), // week 1
        ev("AB1234", "2027-04-28T10:00", "2027-04-28T11:00"), // week 3
        ev("AB1234", "2027-04-18T10:00", "2027-04-18T11:00"), // Sunday
        ev("AB1234", "2027-09-01T10:00", "2027-09-01T11:00"), // after the term
        ev("AB1234", "2027-03-31T10:00", "2027-03-31T11:00"), // before week 1
      ],
      TERM
    );
    expect(rows.map((r) => r.weeks)).toEqual(["1;3"]);
  });

  it("bounds events and teaching days by the lecture period, not the week index (fetch eventsToCsv parity)", () => {
    // Week 1 starts on Wed 14 Apr: Mon 12 / Tue 13 Apr are before the term, Sat 17 Jul after it.
    const events = [];
    for (let d = new Date("2027-04-19T00:00Z"); d <= new Date("2027-07-12T00:00Z"); d.setUTCDate(d.getUTCDate() + 7)) {
      const day = d.toISOString().slice(0, 10);
      if (day >= "2027-05-17" && day <= "2027-05-21") continue;
      events.push(ev("AB1234", `${day}T10:00`, `${day}T11:00`));
    }
    events.push(ev("CD5678", "2027-04-12T10:00", "2027-04-12T11:00")); // Monday of week 1, before lectureStart
    events.push(ev("CD5678", "2027-07-17T10:00", "2027-07-17T11:00")); // Saturday of the last week, after lectureEnd
    const { rows, codes } = eventsToSlotRows(events, TERM);
    // every Monday from week 2 on is every teaching Monday, so the slot is "all"
    expect(rows.map((r) => [r.code, r.weekday, r.weeks])).toEqual([["AB1234", 1, "all"]]);
    expect([...codes]).toEqual(["AB1234"]);
  });

  it("an ungrouped slot beside grouped ones of the same kind is 'Std'; the commonest room wins, cut to 128", () => {
    const { rows } = eventsToSlotRows(
      [
        ev("AB1234", "2027-04-14T08:00", "2027-04-14T09:00", { kind: "tutorial", group: "A", room: "R1" }),
        ev("AB1234", "2027-04-14T10:00", "2027-04-14T11:00", { kind: "tutorial", room: "R2" }),
        ev("AB1234", "2027-04-21T10:00", "2027-04-21T11:00", { kind: "tutorial", room: "R3" }),
        ev("AB1234", "2027-04-28T10:00", "2027-04-28T11:00", { kind: "tutorial", room: "R3" }),
        ev("ZZ0001", "2027-04-14T08:00", "2027-04-14T09:00", { room: "x".repeat(200) }),
      ],
      TERM
    );
    expect(rows.map((r) => [r.code, r.group, r.room.length > 100 ? r.room.length : r.room])).toEqual([
      ["AB1234", "A", "R1"],
      ["AB1234", "Std", "R3"],
      ["ZZ0001", "", 128],
    ]);
  });
});

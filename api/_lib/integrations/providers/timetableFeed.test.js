// timetable-feed connector (docs/integrations/03-spec.md §I2c): config, the
// CSV and ICS plans on fixtures, and runs end to end against the in-memory db
// with a fake http client — no network. Tenant 2 holds the same codes and a
// term of its own, so every scenario also proves it is never read or written.

import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("drizzle-orm", async () => {
  const { drizzleOps } = await import("../../../../tests/helpers/memoryDb.js");
  return drizzleOps(await vi.importActual("drizzle-orm"));
});
vi.mock("../../../../db/client.js", async () => ({
  schema: await vi.importActual("../../../../db/schema.js"),
  getDb: () => {
    throw new Error("no real db in tests");
  },
}));
vi.mock("../../cache.js", () => ({ cacheGet: vi.fn(async () => null), cacheSet: vi.fn(), cacheDel: vi.fn() }));

let http;
vi.mock("../safeHttp.js", async () => ({
  ...(await vi.importActual("../safeHttp.js")),
  createSafeHttp: () => http,
}));

import { getTableColumns, getTableName, is } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import * as schema from "../../../../db/schema.js";
import { makeMemoryDb } from "../../../../tests/helpers/memoryDb.js";
import { connectionAad, seal } from "../../secretBox.js";
import { getConnector, validateConnectorConfig } from "../registry.js";
import { runSlice } from "../runner.js";
import { SafeHttpError } from "../safeHttp.js";
import { createRun } from "../store.js";
import { feedToRecords } from "./feedPlan.js";
import timetableFeed, { FeedError } from "./timetableFeed.js";

const fixture = (name) => readFileSync(new URL(`./__fixtures__/feed/${name}`, import.meta.url), "utf8");
const SESSIONS_CSV = fixture("sessions.csv");
const LECTURES_ICS = fixture("lectures.ics");
const FEED_URL = "https://feed.example/tt/secret-path-123/wise.csv?token=abc";

const T1 = { id: 1, slug: "tum", featureFlags: { integrations: true }, rulesConfig: {} };
const T2 = { id: 2, slug: "other", featureFlags: { integrations: true }, rulesConfig: {} };
const TERM = {
  id: 10,
  tenantId: 1,
  label: "WiSe 2026/27",
  academicYear: 2026,
  catalogueSlot: 1,
  lectureStart: "2026-10-12",
  lectureEnd: "2027-02-05",
  holidays: [{ from: "2026-12-24", to: "2027-01-06" }],
  timezone: "Europe/Berlin",
  status: "draft",
};
const KNOWN = new Set(["MW1420", "MW9999"]);
const CONFIG = { format: "csv", timetableTermId: 10, hosts: ["feed.example"] };

let clock;
let db;
let body;
let calls;

function fakeHttp() {
  calls = [];
  return {
    stats: { requests: 0, bytes: 0 },
    async getText(url) {
      calls.push(url);
      this.stats.requests += 1;
      if (body instanceof Error) throw body;
      return body;
    },
  };
}

function seed() {
  db.seed("tenants", [
    { ...T1, name: "TUM", branding: {}, displayConfig: {} },
    { ...T2, name: "Other", branding: {}, displayConfig: {} },
  ]);
  db.seed("timetable_terms", [
    TERM,
    {
      ...TERM,
      id: 11,
      catalogueSlot: 2,
      label: "SoSe 2027",
      status: "published",
      lectureStart: "2027-04-12",
      lectureEnd: "2027-07-16",
      holidays: [],
    },
    { ...TERM, id: 20, tenantId: 2 },
  ]);
  for (const tenantId of [1, 2])
    db.seed(
      "courses",
      ["MW1420", "MW9999"].map((code) => ({ tenantId, code, name: code, ec: 5, discontinued: false, i18n: {} }))
    );
}

function connection(tenantId, config = CONFIG, over = {}) {
  const sealed = seal(FEED_URL, { purpose: "INTEGRATIONS_SECRET", aad: connectionAad(tenantId, "main") });
  db.seed("integration_connections", [
    {
      tenantId,
      provider: "timetable-feed",
      slug: "main",
      label: "Feed",
      status: "dry_run",
      config,
      secretCiphertext: sealed,
      secretKeyVersion: 1,
      schedule: "daily",
      nextRunAt: null,
      leaseUntil: null,
      consecutiveFailures: 0,
      ...over,
    },
  ]);
  return db.tables.integration_connections.at(-1);
}

async function runToEnd(tenant, conn, dryRun) {
  const run = await createRun(db, {
    tenantId: tenant.id,
    connectionId: conn.id,
    trigger: "admin",
    actor: "u1",
    dryRun,
    entities: ["session"],
  });
  for (let i = 0; i < 50; i++) {
    const r = await runSlice(db, { tenant, runId: run.id, budgetMs: 50_000, now: () => clock });
    if (!["queued", "running", "paused"].includes(r.run.status)) return r.run;
  }
  throw new Error("run did not finish");
}

const sessions = (tenantId, termId = 10) =>
  db.tables.timetable_sessions
    .filter((s) => s.tenantId === tenantId && s.termId === termId)
    .sort((a, b) => a.id - b.id);
const links = () => db.tables.external_ids.filter((l) => l.entity === "session");

beforeEach(() => {
  clock = Date.parse("2026-10-19T10:00:00Z");
  process.env.INTEGRATIONS_SECRET_KEY_V1 = randomBytes(32).toString("base64");
  process.env.INTEGRATIONS_SECRET_KEY_CURRENT = "1";
  db = makeMemoryDb({ schema, getTableName, getTableColumns, is, PgTable, now: () => clock });
  body = SESSIONS_CSV;
  http = fakeHttp();
  seed();
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  delete process.env.INTEGRATIONS_SECRET_KEY_V1;
  delete process.env.INTEGRATIONS_SECRET_KEY_CURRENT;
});

describe("connector definition", () => {
  it("is registered, server-safe, needs its secret (the URL) and is bound to the configured hosts", () => {
    expect(getConnector("timetable-feed")).toBe(timetableFeed);
    expect(timetableFeed).toMatchObject({ provider: "timetable-feed", serverSafe: true, requiresSecret: true });
    expect(timetableFeed.entities).toEqual(["session"]);
    expect(timetableFeed.hosts(CONFIG)).toEqual(["feed.example"]);
  });

  it("namespaces links by connection id: unique per connection, never truncated into a collision", () => {
    const ns = (id, slug) => timetableFeed.namespace({}, { id, slug });
    expect(ns(7, "main")).toBe("feed:7");
    // two 48-char slugs that share their first 43 chars used to cut to one namespace
    const a = ns(1, `${"x".repeat(43)}aaaaa`);
    const b = ns(2, `${"x".repeat(43)}bbbbb`);
    expect(a).not.toBe(b);
    expect(ns(2 ** 31 - 1, "x".repeat(48)).length).toBeLessThanOrEqual(48);
    expect(() => ns(undefined, "main")).toThrow(/connection id/);
  });

  it("declares its configured term as the retirement scope", () => {
    expect(timetableFeed.retireScope({ ...CONFIG, timetableTermId: 7 }, "session")).toEqual({ termIds: [7] });
  });

  it("validates its config", () => {
    const check = (c) => validateConnectorConfig(timetableFeed, c);
    expect(check(CONFIG)).toBeNull();
    expect(
      check({
        ...CONFIG,
        format: "ics",
        icsCodePattern: "tum",
        icsCodePrefix: "Modul ",
        icsKindMap: { VO: "lecture" },
        minIntervalMs: 2000,
      })
    ).toBeNull();
    for (const pattern of ["generic", "tum", "tudelft"])
      expect(check({ ...CONFIG, icsCodePattern: pattern })).toBeNull();
    expect(check({ ...CONFIG, format: "xml" })).toMatch(/format/);
    expect(check({ ...CONFIG, timetableTermId: 0 })).toMatch(/timetableTermId/);
    expect(check({ ...CONFIG, hosts: [] })).toMatch(/hosts/);
    expect(check({ ...CONFIG, hosts: ["127.0.0.1"] })).toMatch(/hosts/);
    expect(check({ ...CONFIG, hosts: ["localhost"] })).toMatch(/hosts/);
    expect(check({ ...CONFIG, hosts: ["https://feed.example/x"] })).toMatch(/hosts/);
    expect(check({ ...CONFIG, icsCodePattern: "\\b([A-Z]{2}\\d{4})\\b" })).toMatch(/icsCodePattern must be one of/);
    expect(check({ ...CONFIG, icsCodePattern: "constructor" })).toMatch(/icsCodePattern must be one of/);
    for (const prefix of ["", "x".repeat(21), 7, "Modul\n", "(a+)+"])
      expect(check({ ...CONFIG, icsCodePrefix: prefix })).toMatch(/icsCodePrefix/);
    expect(check({ ...CONFIG, icsKindMap: { VO: "seminar" } })).toMatch(/kind/);
    expect(check({ ...CONFIG, minIntervalMs: 10 })).toMatch(/minIntervalMs/);
    expect(check({ ...CONFIG, url: "https://feed.example/x" })).toMatch(/unknown config key/);
    expect(check({ ...CONFIG, apiKey: "x" })).toMatch(/secrets/);
  });

  it("refuses a free regular expression: no heuristic can make admin-supplied regex safe", () => {
    const check = (c) => validateConnectorConfig(timetableFeed, c);
    // adjacent unbounded quantifiers backtrack polynomially and slipped past the old guard
    for (const source of ["(\\w*\\w*\\w*X)", "\\b([A-Z]{2,4}\\d{3,6})\\b", "(a+)+$"])
      expect(check({ ...CONFIG, icsCodeRegex: source })).toMatch(/icsCodeRegex is not supported.*icsCodePattern/);
  });

  it("reports every config problem at once, not just the first", () => {
    const out = validateConnectorConfig(timetableFeed, {
      ...CONFIG,
      format: "xml",
      hosts: [],
      icsCodePattern: "x",
      icsCodePrefix: "",
      icsKindMap: { VO: "seminar" },
      minIntervalMs: 10,
      extra: 1,
    });
    for (const want of [
      /format/,
      /hosts/,
      /icsCodePattern/,
      /icsCodePrefix/,
      /icsKindMap VO/,
      /minIntervalMs/,
      /unknown config key extra/,
    ])
      expect(out).toMatch(want);
  });

  it("the host allowlist is enforced by safeHttp: another host is refused before any request", async () => {
    const { createSafeHttp } = await vi.importActual("../safeHttp.js");
    const real = createSafeHttp({ hosts: timetableFeed.hosts(CONFIG), send: vi.fn() });
    await expect(real.getText("https://evil.example/feed.csv")).rejects.toMatchObject({ code: "host_not_allowed" });
    await expect(real.getText("http://feed.example/feed.csv")).rejects.toMatchObject({ code: "host_not_allowed" });
  });
});

describe("csv plan", () => {
  const plan = (text, over = {}) => feedToRecords(text, { format: "csv", term: TERM, knownCodes: KNOWN, ...over });

  it("turns the CSV contract into canonical session records with slot-ordinal ids", () => {
    const { records, errors } = plan(SESSIONS_CSV);
    expect(errors).toEqual([]);
    expect(records.map((r) => r.externalId)).toEqual([
      "MW1420||lecture|1",
      "MW1420|A|tutorial|1",
      "MW1420|B|tutorial|1",
      "MW9999||lab|1",
    ]);
    expect(records[0]).toEqual({
      externalId: "MW1420||lecture|1",
      term: { year: 2026, slot: 1 },
      courseCode: "MW1420",
      kind: "lecture",
      groupLabel: null,
      weekday: 1,
      startMin: 585,
      endMin: 675,
      weeks: null,
      room: 'Hörsaal "A", 1st floor',
    });
    expect(records[1].weeks).toEqual([1, 3, 5]);
  });

  it("numbers the slots of one series in file order", () => {
    const csv = `${SESSIONS_CSV}MW9999,lab,,5,10:00,12:00,all,Lab 4\n`;
    expect(
      plan(csv)
        .records.filter((r) => r.courseCode === "MW9999")
        .map((r) => r.externalId)
    ).toEqual(["MW9999||lab|1", "MW9999||lab|2"]);
  });

  it("rejects the whole feed on any parse or plan problem, with no records", () => {
    const bad = `${SESSIONS_CSV}XX0001,lecture,,1,09:00,10:00,all,R\nMW1420,lecture,,9,09:00,10:00,all,R\nMW9999,lab,,2,09:00,10:00,18,R\n`;
    const { records, errors } = plan(bad);
    expect(records).toEqual([]);
    expect(errors.join("\n")).toMatch(/XX0001: not in the catalogue/);
    expect(errors.join("\n")).toMatch(/weekday|line/);
    expect(errors.join("\n")).toMatch(/weeks beyond 17/);
  });

  it("rejects a file that lacks the contract's columns", () => {
    expect(plan("code,when\nMW1420,monday\n").errors[0]).toMatch(/missing columns/);
  });
});

describe("ics plan", () => {
  const plan = (text = LECTURES_ICS, over = {}) =>
    feedToRecords(text, { format: "ics", term: TERM, knownCodes: KNOWN, ...over });
  // One-off 10:00-11:30 events in October 2026 (Mon 12 Oct is lecture week 1).
  const ics = (events) =>
    [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      ...events.flatMap(({ summary, day = 12 }, i) => {
        const date = `202610${String(day).padStart(2, "0")}`;
        return [
          "BEGIN:VEVENT",
          `UID:e${i}@feed.example`,
          `DTSTART;TZID=Europe/Berlin:${date}T100000`,
          `DTEND;TZID=Europe/Berlin:${date}T113000`,
          `SUMMARY:${summary}`,
          "END:VEVENT",
        ];
      }),
      "END:VCALENDAR",
    ].join("\r\n");

  it("collapses weekly events into slots: EXDATE over the break keeps 'all', a cancelled instance leaves a gap", () => {
    const { records, errors } = plan();
    expect(errors).toEqual([]);
    const lecture = records.find((r) => r.kind === "lecture");
    expect(lecture).toMatchObject({ courseCode: "MW1420", weekday: 1, startMin: 585, endMin: 675, room: "Hörsaal 1" });
    // week 4 (2 Nov) cancelled; 28 Dec and 4 Jan (weeks 12, 13) are holiday weeks, not teaching weeks
    expect(lecture.weeks).toEqual([1, 2, 3, 5, 6, 7, 8, 9, 10, 11, 14, 15, 16, 17]);
  });

  it("keeps a UTC-defined series at its UTC time, so the DST change splits it into two slots", () => {
    const tutorials = plan().records.filter((r) => r.kind === "tutorial");
    expect(tutorials.map((t) => [t.startMin, t.weeks])).toEqual([
      [840, [1, 2]], // 14:00 CEST on 13 and 20 Oct
      [780, [3]], // 13:00 CET on 27 Oct, after the clocks went back
    ]);
    expect(tutorials.map((t) => t.externalId)).toEqual(["MW1420||tutorial|1", "MW1420||tutorial|2"]);
  });

  it("maps kinds with the default and a custom map; skips other catalogues' events and codeless ones, counting them", () => {
    const { records, skipped } = plan();
    expect(records.find((r) => r.courseCode === "MW9999").kind).toBe("lab"); // "PR"
    expect(skipped).toMatchObject({ unknown_course: 1, no_code: 1, all_day: 1, cancelled: 1 });
    const custom = plan(LECTURES_ICS, { kindMap: { UE: "lab", VO: "lecture" } });
    expect(custom.records.filter((r) => r.courseCode === "MW1420").every((r) => r.kind !== "tutorial")).toBe(true);
    const prefixed = plan(LECTURES_ICS, { codePrefix: "PR " });
    expect(prefixed.records.map((r) => r.courseCode)).toEqual(["MW9999"]);
  });

  it("reads codes with a vetted pattern; the default is the generic one", () => {
    const codes = (summaries, over) => {
      const known = new Set(["MW1420", "BV640007", "AE4010", "IDE1234-10", "CIT4230000"]);
      return plan(ics(summaries.map((s) => ({ summary: s }))), { knownCodes: known, ...over }).records.map(
        (r) => r.courseCode
      );
    };
    const all = ["Fluids MW1420", "NDT BV640007", "Delft AE4010", "IDE1234-10 studio", "CIT4230000 seminar"];
    expect(codes(all)).toEqual(["AE4010", "BV640007", "MW1420"]); // \b([A-Z]{2,4}\d{3,6})\b
    expect(codes(all, { codePattern: "tum" })).toEqual(["AE4010", "BV640007", "CIT4230000", "MW1420"]);
    expect(codes(all, { codePattern: "tudelft" })).toEqual(["AE4010", "IDE1234-10", "MW1420"]);
    expect(() => codes(all, { codePattern: "(a+)+" })).toThrow(/code pattern/);
  });

  it("picks the earliest kind word in a summary, case-insensitively, whole words only", () => {
    const kinds = (summaries, kindMap) =>
      plan(
        ics(summaries.map((s, i) => ({ summary: `MW1420 ${s}`, day: 12 + i }))),
        kindMap ? { kindMap } : {}
      ).records.map((r) => [r.weekday, r.kind]);
    expect(kinds(["Übung zur Vorlesung", "Tutorial for Lecture", "praktikum", "vorlesung"])).toEqual([
      [1, "tutorial"],
      [2, "tutorial"],
      [3, "lab"],
      [4, "lecture"],
    ]);
    expect(kinds(["Lab Laboratory"], { Lab: "tutorial", Laboratory: "lab" })).toEqual([[1, "tutorial"]]);
    expect(kinds(["Exercise"], { Ex: "lab", Exercise: "tutorial" })).toEqual([[1, "tutorial"]]);
  });

  it("collapses identical slots to one record, as the hand-run importer's planCourse does", () => {
    const csv = `${SESSIONS_CSV}MW9999,lab,,4,10:00,12:00,2;4,Lab 3\nMW1420,tutorial,A,2,14:00,15:30,1;3;5,R1\n`;
    const { records } = feedToRecords(csv, { format: "csv", term: TERM, knownCodes: KNOWN });
    expect(records.map((r) => r.externalId)).toEqual([
      "MW1420||lecture|1",
      "MW1420|A|tutorial|1",
      "MW1420|B|tutorial|1",
      "MW9999||lab|1",
    ]);
  });

  it("reads no event that ends before the lecture start (window.from)", () => {
    const { skipped, records } = plan(
      ics([
        { summary: "Orientation XX0001", day: 1 },
        { summary: "Pre-course MW1420", day: 5 },
        { summary: "MW1420 VO", day: 12 },
      ])
    );
    expect(skipped.unknown_course).toBeUndefined();
    expect(records).toHaveLength(1);
  });

  it("reads parallel group labels from summaries, so groups stay alternatives", () => {
    const { records, errors } = plan(
      ics([
        { summary: "MW1420 UE Gruppe 1", day: 13 },
        { summary: "MW1420 UE Group 2", day: 14 },
        { summary: "MW1420 Übung Gr. 3", day: 15 },
        { summary: "MW1420 VO Grundlagen", day: 12 },
      ])
    );
    expect(errors).toEqual([]);
    expect(records.map((r) => [r.kind, r.groupLabel])).toEqual([
      ["lecture", null],
      ["tutorial", "G1"],
      ["tutorial", "G2"],
      ["tutorial", "G3"],
    ]);
  });

  it("runs the code regex on the first 300 chars of a summary only (a hostile summary cannot stall it)", () => {
    const long = (summary) =>
      [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "BEGIN:VEVENT",
        "UID:long@feed.example",
        "DTSTART;TZID=Europe/Berlin:20261012T094500",
        "DTEND;TZID=Europe/Berlin:20261012T111500",
        `SUMMARY:${summary}`,
        "END:VEVENT",
        "END:VCALENDAR",
      ].join("\r\n");
    const code = (summary) => plan(long(summary)).skipped.no_code;
    expect(code(`${"x ".repeat(200)} MW1420`)).toBe(1);
    expect(plan(long(`${"x ".repeat(100)} MW1420`)).records).toHaveLength(1);
  });

  it("throws on a body that is not a calendar", () => {
    expect(() => plan("<html>login required</html>")).toThrow("not_ical");
  });
});

describe("runs (csv)", () => {
  it("a dry run previews the creates and writes nothing but its run row", async () => {
    const run = await runToEnd(T1, connection(1), true);
    expect(run.status).toBe("succeeded");
    expect(sessions(1)).toHaveLength(0);
    expect(links()).toHaveLength(0);
    expect(run.preview.items.map((p) => `${p.action}:${p.externalId}`).sort()).toEqual([
      "create:MW1420|A|tutorial|1",
      "create:MW1420|B|tutorial|1",
      "create:MW1420||lecture|1",
      "create:MW9999||lab|1",
    ]);
    expect(run.counts.session).toMatchObject({ fetched: 4, created: 4 });
    expect(calls).toEqual([FEED_URL]); // one download for the whole run
  });

  it("an applying run writes this tenant's term only, links under feed:<connection id>, and a second run is all unchanged", async () => {
    const other = sessions(2, 20).length;
    const conn = connection(1);
    const run = await runToEnd(T1, conn, false);
    expect(run.status).toBe("succeeded");
    expect(sessions(1).map((s) => `${s.courseCode}|${s.kind}|${s.groupLabel ?? ""}`)).toEqual([
      "MW1420|lecture|",
      "MW1420|tutorial|A",
      "MW1420|tutorial|B",
      "MW9999|lab|",
    ]);
    expect(sessions(2, 20)).toHaveLength(other);
    expect(links().every((l) => l.tenantId === 1 && l.namespace === `feed:${conn.id}`)).toBe(true);
    expect(links()).toHaveLength(4);
    const ids = sessions(1).map((s) => s.id);

    const again = await runToEnd(T1, db.tables.integration_connections[0], false);
    expect(again.counts.session).toMatchObject({ created: 0, updated: 0, unchanged: 4 });
    expect(sessions(1).map((s) => s.id)).toEqual(ids);
  });

  it("a moved slot is an update of the same row (calendar UID kept), an admin note survives", async () => {
    const conn = connection(1);
    await runToEnd(T1, conn, false);
    const lecture = sessions(1).find((s) => s.kind === "lecture");
    lecture.note = "bring laptop";
    body = SESSIONS_CSV.replace("MW1420,lecture,,1,09:45,11:15", "MW1420,lecture,,3,10:00,11:30");
    const run = await runToEnd(T1, conn, false);
    expect(run.counts.session).toMatchObject({ updated: 1, created: 0 });
    const moved = sessions(1).find((s) => s.kind === "lecture");
    expect(moved).toMatchObject({ id: lecture.id, weekday: 3, startMin: 600, note: "bring laptop" });
  });

  it("a slot dropped from the feed is deleted on a draft term and only proposed on a published one", async () => {
    const conn = connection(1);
    await runToEnd(T1, conn, false);
    body = SESSIONS_CSV.replace(/MW9999.*\n/, "");
    const dry = await runToEnd(T1, conn, true);
    expect(dry.preview.items.find((p) => p.action === "retire")?.externalId).toBe("MW9999||lab|1");
    expect(sessions(1)).toHaveLength(4);
    await runToEnd(T1, conn, false);
    expect(sessions(1).map((s) => s.courseCode)).not.toContain("MW9999");

    db.tables.integration_connections[0].config = { ...CONFIG, timetableTermId: 11 };
    body = SESSIONS_CSV;
    await runToEnd(T1, conn, false);
    expect(sessions(1, 11)).toHaveLength(4);
    body = SESSIONS_CSV.replace(/MW9999.*\n/, "");
    const published = await runToEnd(T1, conn, false);
    expect(sessions(1, 11)).toHaveLength(4); // published: held back
    expect(published.preview.items.find((p) => p.action === "retire")).toMatchObject({ entity: "session" });
  });
});

describe("runs (ics)", () => {
  it("imports an ICS feed through the same adapters", async () => {
    body = LECTURES_ICS;
    const conn = connection(1, { ...CONFIG, format: "ics" });
    const run = await runToEnd(T1, conn, false);
    expect(run.status).toBe("succeeded");
    expect(run.counts.session.skipped).toMatchObject({ unknown_course: 1, no_code: 1 });
    expect(
      sessions(1)
        .map((s) => `${s.courseCode}|${s.kind}`)
        .sort()
    ).toEqual(["MW1420|lecture", "MW1420|tutorial", "MW1420|tutorial", "MW9999|lab"]);
  });
});

describe("a bad feed writes nothing", () => {
  const rejected = async (feed, code, conn = connection(1)) => {
    body = feed;
    const run = await runToEnd(T1, conn, false);
    expect(run.status).toBe("failed");
    expect(run.errors.some((e) => e.code === code)).toBe(true);
    expect(sessions(1)).toHaveLength(0);
    expect(links()).toHaveLength(0);
    expect(JSON.stringify(run)).not.toContain("secret-path-123");
    return run;
  };

  it("rejects an invalid CSV at once (no retries), listing the problems", async () => {
    const run = await rejected(`${SESSIONS_CSV}XX0001,lecture,,1,09:00,10:00,all,R\n`, "feed_invalid");
    expect(run.errors.some((e) => /XX0001: not in the catalogue/.test(e.message))).toBe(true);
    expect(calls).toHaveLength(1);
  });

  it("rejects an empty feed instead of reading it as 'everything was cancelled'", async () => {
    await rejected("module_code,kind,group,weekday,start,end,weeks,room\n", "feed_empty");
  });

  it("rejects an HTML login page served as an ICS feed", async () => {
    await rejected("<html>sign in</html>", "not_ical", connection(1, { ...CONFIG, format: "ics" }));
  });

  it("does not retire anything when the feed is rejected after a good run", async () => {
    const conn = connection(1);
    await runToEnd(T1, conn, false);
    body = "module_code,kind,group,weekday,start,end,weeks,room\n";
    const run = await runToEnd(T1, conn, false);
    expect(run.status).toBe("failed");
    expect(sessions(1)).toHaveLength(4);
  });

  it("fails on a missing term of this tenant (another tenant's term id is not found)", async () => {
    const conn = connection(1, { ...CONFIG, timetableTermId: 20 });
    const run = await runToEnd(T1, conn, false);
    expect(run.status).toBe("failed");
    expect(run.errors.some((e) => e.code === "term_missing")).toBe(true);
    expect(sessions(2, 20)).toHaveLength(0);
  });

  it("fails without the feed URL secret, and on a transport error with no URL in the record", async () => {
    const noSecret = await runToEnd(
      T1,
      connection(1, CONFIG, { secretCiphertext: null, secretKeyVersion: null }),
      true
    );
    expect(noSecret.errors.some((e) => e.code === "secret_missing")).toBe(true);
    expect(calls).toHaveLength(0);

    db.tables.integration_connections.length = 0;
    body = new SafeHttpError("http_status", { status: 403, host: "feed.example" });
    const run = await runToEnd(T1, connection(1), true);
    expect(run.status).toBe("failed");
    expect(JSON.stringify(run)).not.toMatch(/secret-path|token=abc/);
  });
});

describe("pages", () => {
  it("splits a large feed into chunks of courses and processes every page", async () => {
    const codes = Array.from({ length: 60 }, (_, i) => `AA${String(i + 1).padStart(4, "0")}`);
    db.seed(
      "courses",
      codes.map((code) => ({ tenantId: 1, code, name: code, ec: 5, discontinued: false, i18n: {} }))
    );
    body = `module_code,kind,group,weekday,start,end,weeks,room\n${codes.map((c) => `${c},lecture,,1,09:45,11:15,all,R`).join("\n")}\n`;
    const run = await runToEnd(T1, connection(1), false);
    expect(run.status).toBe("succeeded");
    expect(run.counts.session).toMatchObject({ fetched: 60, created: 60 });
    expect(sessions(1)).toHaveLength(60);
    expect(calls).toHaveLength(1); // one download, even across pages of one slice
  });

  it("fetchPage hands out each course's sessions together, in code order, with an opaque cursor", async () => {
    const ctx = {
      db,
      tenant: T1,
      config: CONFIG,
      secret: async () => FEED_URL,
      http,
      now: () => clock,
    };
    const page = await timetableFeed.fetchPage(ctx, "session", null);
    expect(page.next).toBeNull();
    expect(page.records.map((r) => r.courseCode)).toEqual(["MW1420", "MW1420", "MW1420", "MW9999"]);
    await expect(
      timetableFeed.fetchPage({ ...ctx, config: { ...CONFIG, timetableTermId: 99 } }, "session", null)
    ).rejects.toBeInstanceOf(FeedError);
  });
});

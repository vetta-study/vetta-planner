import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it, vi } from "vitest";
import { validAnchor } from "../../src/lib/timetable/anchor.js";
import { buildPlanIcs } from "../../src/lib/timetable/ics.js";
import { buildTimetableModel } from "../../src/lib/timetable/view.js";
import {
  buildFeedIcs,
  createFeed,
  etagMatches,
  feedEtag,
  feedLabels,
  feedLanguage,
  feedOffset,
  feedPath,
  feedPlanKey,
  feedStatusOut,
  findFeedByHash,
  hashesMatch,
  hashFeedToken,
  isUniqueViolation,
  loadFeedPlanEntries,
  loadFeedSettings,
  mintFeedToken,
  parseFeedToken,
  readFeedStatus,
  revokeFeed,
  touchFeed,
} from "./timetableFeed.js";

const dialect = new PgDialect();
const text = (q) => dialect.sqlToQuery(q).sql.replace(/\s+/g, " ").trim().toLowerCase();
const params = (q) => dialect.sqlToQuery(q).params;

function captureDb(rows = []) {
  const seen = [];
  return {
    seen,
    execute: vi.fn(async (q) => {
      seen.push(q);
      return { rows };
    }),
  };
}

describe("tokens", () => {
  it("mints 43-char base64url tokens and keeps only their sha256 hex", () => {
    const a = mintFeedToken();
    const b = mintFeedToken();
    expect(a.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(a.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(a.hash).toBe(hashFeedToken(a.token));
    expect(a.token).not.toBe(b.token);
  });
  it("parses '<token>.ics' and the bare token; refuses every other shape", () => {
    const { token } = mintFeedToken();
    expect(parseFeedToken(`${token}.ics`)).toBe(token);
    expect(parseFeedToken(token)).toBe(token);
    for (const bad of [
      undefined,
      null,
      ["x"],
      "",
      "short.ics",
      `${token}x.ics`,
      `${token.slice(1)}!.ics`,
      `${token}.ICS`,
    ])
      expect(parseFeedToken(bad)).toBeNull();
  });
  it("compares hashes in constant time and refuses non-hex input", () => {
    const h = hashFeedToken("x");
    expect(hashesMatch(h, h)).toBe(true);
    expect(hashesMatch(h, hashFeedToken("y"))).toBe(false);
    expect(hashesMatch(h, null)).toBe(false);
    expect(hashesMatch("zz", "zz")).toBe(false);
  });
  it("builds the path once, with a closed lang value", () => {
    expect(feedPath("T", "de")).toBe("/api/calendar/T.ics?lang=de");
    expect(feedPath("T", "fr")).toBe("/api/calendar/T.ics?lang=en");
  });
});

describe("SQL scoping (spec §9: every query carries an explicit tenant_id)", () => {
  it("findFeedByHash: tenant from the feed row, owner membership required, revoked excluded", async () => {
    const hash = hashFeedToken("t");
    const db = captureDb([
      {
        id: 4,
        plan_id: "p",
        tenant_id: 3,
        token_hash: hash,
        active_variant: "A",
        intake: "autumn",
        tenant_name: "TUM",
        rules_config: { a: 1 },
        feature_flags: { calendarFeed: true },
      },
    ]);
    const feed = await findFeedByHash(db, hash);
    const q = text(db.seen[0]);
    expect(q).toContain("from calendar_feeds f");
    expect(q).toContain("join plans p on p.id = f.plan_id and p.tenant_id = f.tenant_id");
    expect(q).toContain("join memberships m on m.user_id = p.user_id and m.tenant_id = p.tenant_id");
    expect(q).toContain("join tenants t on t.id = f.tenant_id");
    expect(q).toContain("where f.token_hash = $1 and f.revoked_at is null");
    expect(q).not.toContain("select *");
    expect(params(db.seen[0])).toEqual([hash]);
    expect(feed).toEqual({
      id: 4,
      planId: "p",
      tenantId: 3,
      activeVariant: "A",
      intake: "autumn",
      tenant: { id: 3, name: "TUM", rulesConfig: { a: 1 }, featureFlags: { calendarFeed: true } },
    });
  });
  it("findFeedByHash: no row → null; a row whose hash does not match → null", async () => {
    expect(await findFeedByHash(captureDb([]), hashFeedToken("t"))).toBeNull();
    const other = captureDb([{ token_hash: hashFeedToken("other") }]);
    expect(await findFeedByHash(other, hashFeedToken("t"))).toBeNull();
  });
  it("loadFeedSettings scopes by plan and tenant", async () => {
    const db = captureDb([{ anchor: { period: 1 }, groups: null }]);
    expect(await loadFeedSettings(db, 3, "p")).toEqual({ anchor: { period: 1 }, groups: {} });
    expect(text(db.seen[0])).toContain("where plan_id = $1 and tenant_id = $2");
    expect(params(db.seen[0])).toEqual(["p", 3]);
  });
  it("loadFeedPlanEntries: plan_courses scoped through the plan join, every courses/aliases read tenant-scoped", async () => {
    const db = captureDb([
      {
        assigned_q: 2,
        code: "IN1",
        name: "Deep Learning",
        ec: "6",
        span: null,
        i18n: { de: { name: "Tiefes Lernen" } },
      },
      { assigned_q: 1, code: "IN2", name: "Robotics", ec: 5, span: 2, i18n: null },
    ]);
    const en = await loadFeedPlanEntries(db, 3, "p", "en");
    const q = text(db.seen[0]);
    expect(q).toContain("from plan_courses pc join plans p on p.id = pc.plan_id and p.tenant_id = $1");
    expect(q).toContain("join courses c on c.tenant_id = $2");
    expect(q).toContain("from course_code_aliases a where a.tenant_id = $3");
    expect(q).toContain("c0.tenant_id = $4");
    expect(q).toContain("where pc.plan_id = $5 and pc.variant = p.active_variant and pc.display_type <> 'custom'");
    expect(params(db.seen[0])).toEqual([3, 3, 3, 3, "p"]);
    expect(en).toEqual([
      { course: { code: "IN1", name: "Deep Learning", ec: 6, span: 1 }, assignedQ: 2 },
      { course: { code: "IN2", name: "Robotics", ec: 5, span: 2 }, assignedQ: 1 },
    ]);
    const deEntries = await loadFeedPlanEntries(db, 3, "p", "de");
    expect(deEntries.map((e) => e.course.name)).toEqual(["Tiefes Lernen", "Robotics"]);
  });
  it("touchFeed writes at most once an hour, scoped by id and tenant", async () => {
    const db = captureDb();
    await touchFeed(db, { id: 4, tenantId: 3 });
    const q = text(db.seen[0]);
    expect(q).toContain("update calendar_feeds set last_fetched_at = now() where id = $1 and tenant_id = $2");
    expect(q).toContain("last_fetched_at is null or last_fetched_at < now() - interval '1 hour'");
    expect(params(db.seen[0])).toEqual([4, 3]);
  });
});

describe("language, offset, labels", () => {
  it("serves German only where the tenant is bilingual", () => {
    expect(feedLanguage({ featureFlags: { bilingualDe: true } }, "de")).toBe("de");
    expect(feedLanguage({ featureFlags: {} }, "de")).toBe("en");
    expect(feedLanguage({ featureFlags: { bilingualDe: true } }, "xx")).toBe("en");
  });
  it("counts the intake offset only with intakeChoice on, like the client", () => {
    const rulesConfig = { intake: { springOffset: 1 } };
    expect(feedOffset({ rulesConfig, featureFlags: { intakeChoice: true } }, "spring")).toBe(1);
    expect(feedOffset({ rulesConfig, featureFlags: {} }, "spring")).toBe(0);
    expect(feedOffset({ rulesConfig, featureFlags: { intakeChoice: true } }, "autumn")).toBe(0);
  });
  it("takes German labels from src/i18n/de.js", () => {
    expect(feedLabels("de")).toEqual({
      lecture: "Vorlesung",
      tutorial: "Übung",
      lab: "Praktikum",
      exam: "Prüfung",
      group: "Gruppe",
      via: "über vetta.study",
    });
    expect(feedLabels("en").lecture).toBe("Lecture");
  });
});

// ── Parity with the client download (spec §10 T2 "Parity") ─────────────────
const WISE = {
  id: 7,
  label: "WiSe 2026/27",
  academicYear: 2026,
  catalogueSlot: 1,
  lectureStart: "2026-10-12",
  lectureEnd: "2026-11-06",
  holidays: [],
  timezone: "Europe/Berlin",
  status: "published",
};
const SOSE = {
  ...WISE,
  id: 8,
  label: "SoSe 2027",
  academicYear: 2026,
  catalogueSlot: 2,
  lectureStart: "2027-04-19",
  lectureEnd: "2027-05-14",
};
const session = (id, termId, courseCode, extra) => ({
  id,
  termId,
  courseCode,
  kind: "lecture",
  groupLabel: null,
  weekday: 1,
  startMin: 600,
  endMin: 720,
  weeks: null,
  room: "MI HS 1",
  note: null,
  revision: 1,
  ...extra,
});
const DATA = {
  terms: [WISE, SOSE],
  sessions: [
    session(1, 7, "AAA"),
    session(2, 7, "AAA", { kind: "tutorial", groupLabel: "A", weekday: 2 }),
    session(3, 7, "AAA", { kind: "tutorial", groupLabel: "B", weekday: 3 }),
    session(4, 7, "SPAN", { weekday: 4 }),
    session(5, 8, "SPAN", { weekday: 4 }),
    session(6, 8, "BBB", { weekday: 5 }),
  ],
  exams: [
    {
      id: 9,
      termId: 7,
      courseCode: "AAA",
      date: "2027-02-10",
      startMin: 480,
      endMin: 600,
      room: null,
      label: null,
      revision: 0,
    },
  ],
};
const ENTRIES = [
  { course: { code: "AAA", name: "Alpha", ec: 6, span: 1 }, assignedQ: 1 },
  { course: { code: "SPAN", name: "Two-semester project", ec: 10, span: 2 }, assignedQ: 1 },
  { course: { code: "BBB", name: "Beta", ec: 5, span: 1 }, assignedQ: 2 },
];
const NOW = new Date(Date.UTC(2026, 9, 4, 12, 0, 0));
const PLAN_ID = "11111111-1111-1111-1111-111111111111";

function clientIcs({ anchor, groups, offset, n = 4, entries = ENTRIES }) {
  const valid = validAnchor(anchor, { slotsPerYear: 2, offset });
  const views = valid
    ? buildTimetableModel({ data: DATA, anchor: valid, groups, planEntries: entries, slotsPerYear: 2, periodCount: n })
        .views
    : [];
  return buildPlanIcs({ calName: "TUM · My plan", views, planKey: `p${PLAN_ID}`, now: NOW, labels: feedLabels("en") });
}
function serverIcs({ anchor, groups, offset, entries = ENTRIES }) {
  return buildFeedIcs({
    tenantName: "TUM",
    data: DATA,
    settings: { anchor, groups },
    planEntries: entries,
    slotsPerYear: 2,
    offset,
    planId: PLAN_ID,
    labels: feedLabels("en"),
    now: NOW,
  });
}
const stripHeader = (s) =>
  s
    .split("\r\n")
    .filter((l) => !/^(X-WR-CALNAME|REFRESH-INTERVAL|X-PUBLISHED-TTL)[:;]/.test(l))
    // The client file keys UIDs with the plan id, the feed with feedPlanKey().
    .map((l) => l.replace(/^(UID:[se]\d+)-[^@]+@/, "$1-KEY@"))
    .join("\r\n");

describe("buildFeedIcs ≡ the client download", () => {
  it("autumn: same events (span-2 course in both terms, chosen group, exam) except the header lines", () => {
    const anchor = { academicYear: 2026, slot: 1, period: 1 };
    const groups = { AAA: { tutorial: "B" } };
    const server = serverIcs({ anchor, groups, offset: 0 });
    expect(stripHeader(server)).toBe(stripHeader(clientIcs({ anchor, groups, offset: 0 })));
    expect(server).toContain("X-WR-CALNAME:Vetta · TUM\r\n");
    expect(server).not.toContain("My plan");
    expect(server).toContain("REFRESH-INTERVAL;VALUE=DURATION:PT1H\r\n");
    expect(server).toContain(`UID:s3-${feedPlanKey(PLAN_ID)}@vetta.study`);
    expect(server).not.toContain(`UID:s2-${feedPlanKey(PLAN_ID)}@vetta.study`);
    expect(server).toContain(`UID:s4-${feedPlanKey(PLAN_ID)}@vetta.study`);
    expect(server).toContain(`UID:s5-${feedPlanKey(PLAN_ID)}@vetta.study`);
    expect(server).toContain(`UID:s6-${feedPlanKey(PLAN_ID)}@vetta.study`);
    expect(server).toContain(`UID:e9-${feedPlanKey(PLAN_ID)}@vetta.study`);
  });
  it("spring intake: column 1 is SoSe, and the result still equals the client", () => {
    const anchor = { academicYear: 2026, slot: 2, period: 1 };
    const server = serverIcs({ anchor, groups: {}, offset: 1 });
    expect(stripHeader(server)).toBe(stripHeader(clientIcs({ anchor, groups: {}, offset: 1 })));
    // Column 1 = SoSe 2027: AAA (col 1) has no SoSe sessions; SPAN's SoSe session shows.
    expect(server).toContain(`UID:s5-${feedPlanKey(PLAN_ID)}@vetta.study`);
    expect(server).not.toContain(`UID:s1-${feedPlanKey(PLAN_ID)}@vetta.study`);
  });
  it("an anchor picked under another intake is invalid → a valid, empty calendar", () => {
    const out = serverIcs({ anchor: { academicYear: 2026, slot: 1, period: 1 }, groups: {}, offset: 1 });
    expect(out.startsWith("BEGIN:VCALENDAR\r\n")).toBe(true);
    expect(out.endsWith("END:VCALENDAR\r\n")).toBe(true);
    expect(out).not.toContain("BEGIN:VEVENT");
  });
  it("no anchor, or no catalogue courses → empty calendar, never an error", () => {
    expect(serverIcs({ anchor: null, groups: {}, offset: 0 })).not.toContain("BEGIN:VEVENT");
    expect(
      serverIcs({ anchor: { academicYear: 2026, slot: 1, period: 1 }, groups: {}, offset: 0, entries: [] })
    ).not.toContain("BEGIN:VEVENT");
  });
  it("the last occupied column bounds the terms: a larger client column count adds no events", () => {
    const anchor = { academicYear: 2026, slot: 1, period: 1 };
    const only = [ENTRIES[0]];
    const server = serverIcs({ anchor, groups: {}, offset: 0, entries: only });
    expect(stripHeader(server)).toBe(stripHeader(clientIcs({ anchor, groups: {}, offset: 0, entries: only, n: 1 })));
    const events = (s) =>
      s
        .split("\r\n")
        .filter((l) => l.startsWith("UID:"))
        .map((l) => l.replace(/^(UID:[se]\d+)-[^@]+@/, "$1-KEY@"));
    expect(events(server)).toEqual(events(clientIcs({ anchor, groups: {}, offset: 0, entries: only, n: 4 })));
  });
});

describe("feed UIDs never carry the plan id", () => {
  it("the public file has no plan id, and the key is stable per plan and different between plans", () => {
    const anchor = { academicYear: 2026, slot: 1, period: 1 };
    const out = serverIcs({ anchor, groups: {}, offset: 0 });
    expect(out).toContain("UID:");
    expect(out).not.toContain(PLAN_ID);
    expect(feedPlanKey(PLAN_ID)).toBe(feedPlanKey(PLAN_ID));
    expect(feedPlanKey(PLAN_ID)).not.toBe(feedPlanKey("22222222-2222-2222-2222-222222222222"));
    expect(feedPlanKey(PLAN_ID)).toMatch(/^f[0-9a-f]{24}$/);
  });
});

describe("ETag and status", () => {
  it("ignores DTSTAMP, so an unchanged calendar keeps its ETag", () => {
    const a = "BEGIN:VCALENDAR\r\nDTSTAMP:20261004T120000Z\r\nEND:VCALENDAR\r\n";
    const b = a.replace("120000Z", "130000Z");
    expect(feedEtag(a)).toBe(feedEtag(b));
    expect(feedEtag(a)).not.toBe(feedEtag(a.replace("END:VCALENDAR", "X:1\r\nEND:VCALENDAR")));
    expect(feedEtag(a)).toMatch(/^"[0-9a-f]{64}"$/);
  });
  it("matches If-None-Match lists, weak validators and *", () => {
    const e = '"abc"';
    expect(etagMatches('"x", W/"abc"', e)).toBe(true);
    expect(etagMatches("*", e)).toBe(true);
    expect(etagMatches('"x"', e)).toBe(false);
    expect(etagMatches(undefined, e)).toBe(false);
  });
  it("never exposes the hash", () => {
    const out = feedStatusOut({ createdAt: new Date(0), lastFetchedAt: null, tokenHash: "h" });
    expect(out).toEqual({ active: true, createdAt: "1970-01-01T00:00:00.000Z", lastFetchedAt: null });
    expect(feedStatusOut(undefined)).toEqual({ active: false, createdAt: null, lastFetchedAt: null });
  });
  it("recognises a unique violation wrapped by drizzle", () => {
    expect(isUniqueViolation({ cause: { code: "23505" } })).toBe(true);
    expect(isUniqueViolation({ code: "23505" })).toBe(true);
    expect(isUniqueViolation(new Error("x"))).toBe(false);
  });
});

// ── Student-side writes (spec §10 T2 "API": stores a 64-hex hash, revokes the
// previous link in the SAME batch, revoke is idempotent, reads are scoped) ──
describe("createFeed / revokeFeed / readFeedStatus", () => {
  function stubDb({ statusRows = [] } = {}) {
    const calls = { batches: [], updates: [], inserts: [], selects: [] };
    const db = {
      calls,
      update: (table) => ({
        set: (set) => ({
          where: (where) => {
            const q = { kind: "update", table, set, where };
            calls.updates.push(q);
            // thenable: awaited alone (revokeFeed) or collected by batch()
            // biome-ignore lint/suspicious/noThenProperty: thenable query mock
            q.then = (ok) => Promise.resolve([]).then(ok);
            return q;
          },
        }),
      }),
      insert: (table) => ({
        values: (values) => ({
          returning: (cols) => {
            const q = { kind: "insert", table, values, cols };
            calls.inserts.push(q);
            return q;
          },
        }),
      }),
      select: (cols) => ({
        from: (table) => ({
          where: (where) => ({
            limit: async () => {
              calls.selects.push({ cols, table, where });
              return statusRows;
            },
          }),
        }),
      }),
      batch: vi.fn(async (qs) => {
        calls.batches.push(qs);
        return [[], [{ createdAt: new Date("2026-10-04T10:00:00Z") }]];
      }),
    };
    return db;
  }
  const where = (w) => text(w);

  it("createFeed: revoke-then-insert in ONE batch, stores only a 64-hex hash, returns the token once", async () => {
    const db = stubDb();
    const out = await createFeed(db, 3, "plan-1");
    expect(db.batch).toHaveBeenCalledTimes(1);
    const [revoke, insert] = db.calls.batches[0];
    expect(revoke.kind).toBe("update");
    expect(Object.keys(revoke.set)).toEqual(["revokedAt"]);
    expect(where(revoke.where)).toBe(
      '("calendar_feeds"."plan_id" = $1 and "calendar_feeds"."tenant_id" = $2 and "calendar_feeds"."revoked_at" is null)'
    );
    expect(params(revoke.where)).toEqual(["plan-1", 3]);
    expect(insert.kind).toBe("insert");
    expect(Object.keys(insert.values).sort()).toEqual(["planId", "tenantId", "tokenHash"]);
    expect(insert.values).toMatchObject({ tenantId: 3, planId: "plan-1" });
    expect(insert.values.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(out.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(insert.values.tokenHash).toBe(hashFeedToken(out.token));
    expect(JSON.stringify(insert.values)).not.toContain(out.token);
    expect(out.feed).toEqual({ active: true, createdAt: "2026-10-04T10:00:00.000Z", lastFetchedAt: null });
  });

  it("revokeFeed: the same scoped UPDATE, idempotent, never a delete", async () => {
    const db = stubDb();
    expect(await revokeFeed(db, 3, "plan-1")).toEqual({ active: false, createdAt: null, lastFetchedAt: null });
    expect(await revokeFeed(db, 3, "plan-1")).toEqual({ active: false, createdAt: null, lastFetchedAt: null });
    expect(db.calls.updates).toHaveLength(2);
    expect(where(db.calls.updates[0].where)).toContain('"calendar_feeds"."tenant_id" = $2');
    expect(where(db.calls.updates[0].where)).toContain('"calendar_feeds"."revoked_at" is null');
  });

  it("readFeedStatus: explicit columns (no hash), scoped by plan, tenant and active", async () => {
    const db = stubDb({ statusRows: [{ createdAt: new Date(0), lastFetchedAt: new Date(3600000) }] });
    expect(await readFeedStatus(db, 3, "plan-1")).toEqual({
      active: true,
      createdAt: "1970-01-01T00:00:00.000Z",
      lastFetchedAt: "1970-01-01T01:00:00.000Z",
    });
    const sel = db.calls.selects[0];
    expect(Object.keys(sel.cols)).toEqual(["createdAt", "lastFetchedAt"]);
    expect(where(sel.where)).toBe(
      '("calendar_feeds"."plan_id" = $1 and "calendar_feeds"."tenant_id" = $2 and "calendar_feeds"."revoked_at" is null)'
    );
  });
});

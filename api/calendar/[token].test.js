import { PgDialect } from "drizzle-orm/pg-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// ── DB: routed by SQL text, so the real feed module runs ────────────────────
const dialect = new PgDialect();
let feedRows = [];
let settingsRows = [];
let entryRows = [];
let throwOn = null;
const executed = [];
const mockDb = {
  execute: vi.fn(async (q) => {
    const text = dialect.sqlToQuery(q).sql.replace(/\s+/g, " ").trim().toLowerCase();
    executed.push(text);
    if (throwOn && text.includes(throwOn)) throw new Error("db down");
    if (text.includes("from calendar_feeds f")) return { rows: feedRows };
    if (text.includes("from timetable_plan_settings")) return { rows: settingsRows };
    if (text.includes("from plan_courses")) return { rows: entryRows };
    return { rows: [] };
  }),
};
vi.mock("../../db/client.js", () => ({ getDb: () => mockDb, schema: {} }));
vi.mock("../../db/redis.js", () => ({ getRateLimiter: () => null }));

const mockLoad = vi.fn();
vi.mock("../_lib/timetableData.js", async () => {
  const actual = await vi.importActual("../_lib/timetableData.js");
  return { ...actual, loadPublishedTimetable: (...a) => mockLoad(...a) };
});

// The wrapper's own behaviour is tested in withErrorHandler.test.js; here we
// only need the options this route hands it and a 500 on a throw.
const { wrapperOpts } = vi.hoisted(() => ({ wrapperOpts: [] }));
vi.mock("../_lib/withErrorHandler.js", () => ({
  withErrorHandler: (h, opts) => {
    wrapperOpts.push(opts);
    return async (req, res) => {
      try {
        return await h(req, res);
      } catch {
        res.status(500).json({ error: "Internal server error" });
      }
    };
  },
}));

import { _resetIpRateLimitState } from "../_lib/ipRateLimit.js";
import { feedPlanKey, hashFeedToken, mintFeedToken } from "../_lib/timetableFeed.js";
import handler from "./[token].js";

const { token: TOKEN, hash: HASH } = mintFeedToken();
const PLAN_ID = "11111111-1111-1111-1111-111111111111";
const TERM = {
  id: 7,
  label: "WiSe 2026/27",
  academicYear: 2026,
  catalogueSlot: 1,
  lectureStart: "2026-10-12",
  lectureEnd: "2026-10-30",
  holidays: [],
  timezone: "Europe/Berlin",
  status: "published",
};
const DATA = {
  terms: [TERM],
  sessions: [
    {
      id: 1,
      termId: 7,
      courseCode: "IN2346",
      kind: "lecture",
      groupLabel: null,
      weekday: 1,
      startMin: 600,
      endMin: 720,
      weeks: null,
      room: "MI HS 1",
      note: null,
      revision: 0,
    },
  ],
  exams: [],
};
const FLAGS_ON = { timetable: true, calendarFeed: true, bilingualDe: true };
const feedRow = (flags = FLAGS_ON, rules = { timetable: { slotsPerYear: 2 } }) => ({
  id: 4,
  plan_id: PLAN_ID,
  tenant_id: 3,
  token_hash: HASH,
  active_variant: "A",
  intake: "autumn",
  tenant_name: "TUM",
  rules_config: rules,
  feature_flags: flags,
});

function makeRes() {
  const res = { statusCode: null, headers: {}, body: undefined, ended: false };
  res.status = vi.fn((c) => {
    res.statusCode = c;
    return res;
  });
  res.setHeader = vi.fn((k, v) => {
    res.headers[k.toLowerCase()] = v;
    return res;
  });
  res.json = vi.fn((b) => {
    res.body = b;
    res.ended = true;
    return res;
  });
  res.end = vi.fn((b) => {
    res.body = b;
    res.ended = true;
    return res;
  });
  return res;
}
const req = (extra = {}) => ({
  method: "GET",
  url: `/api/calendar/${TOKEN}.ics?lang=en`,
  headers: { "x-forwarded-for": "203.0.113.9" },
  query: { token: `${TOKEN}.ics`, lang: "en" },
  ...extra,
});
async function call(r) {
  const res = makeRes();
  await handler(r, res);
  return res;
}

let consoleSpies = [];
beforeEach(() => {
  vi.clearAllMocks();
  _resetIpRateLimitState();
  executed.length = 0;
  feedRows = [feedRow()];
  settingsRows = [{ anchor: { academicYear: 2026, slot: 1, period: 1 }, groups: {} }];
  entryRows = [{ assigned_q: 1, code: "IN2346", name: "Introduction to Deep Learning", ec: 6, span: 1, i18n: null }];
  throwOn = null;
  mockLoad.mockResolvedValue(DATA);
  consoleSpies = ["log", "info", "warn", "error", "debug"].map((m) =>
    vi.spyOn(console, m).mockImplementation(() => {})
  );
});
afterEach(() => {
  // The token must never reach any console line (Vercel keeps those).
  for (const spy of consoleSpies) expect(JSON.stringify(spy.mock.calls)).not.toContain(TOKEN);
  for (const spy of consoleSpies) spy.mockRestore();
});

describe("GET /api/calendar/<token>.ics", () => {
  it("reports errors under the route label, never the raw path", () => {
    expect(wrapperOpts).toContainEqual({ scope: "backend", route: "/api/calendar/:token" });
  });

  it("serves the calendar with private caching, noindex, no-referrer and no CORS", async () => {
    const res = await call(req());
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("text/calendar; charset=utf-8");
    expect(res.headers["cache-control"]).toBe("private, max-age=900");
    expect(res.headers["x-robots-tag"]).toBe("noindex, nofollow");
    expect(res.headers["referrer-policy"]).toBe("no-referrer");
    expect(res.headers.etag).toMatch(/^"[0-9a-f]{64}"$/);
    expect(Object.keys(res.headers).some((h) => h.startsWith("access-control-"))).toBe(false);
    expect(res.body).toContain("X-WR-CALNAME:Vetta · TUM\r\n");
    expect(res.body).toContain("REFRESH-INTERVAL;VALUE=DURATION:PT1H\r\n");
    expect(res.body).toContain(`UID:s1-${feedPlanKey(PLAN_ID)}@vetta.study\r\n`);
    expect(res.body).not.toContain(PLAN_ID);
    expect(res.body).toContain("SUMMARY:IN2346 Lecture · Introduction to Deep Learning\r\n");
    expect(mockLoad).toHaveBeenCalledWith(mockDb, 3);
  });

  it("never looks rooms up, even with integrations on: the ICS has no use for room facts", async () => {
    feedRows = [feedRow({ ...FLAGS_ON, integrations: true })];
    await call(req());
    expect(mockLoad).toHaveBeenCalledWith(mockDb, 3);
    expect(mockLoad.mock.calls.every((c) => c.length === 2)).toBe(true);
  });

  it("uses German labels for ?lang=de on a bilingual tenant", async () => {
    const res = await call(req({ query: { token: `${TOKEN}.ics`, lang: "de" } }));
    expect(res.body).toContain("SUMMARY:IN2346 Vorlesung · Introduction to Deep Learning\r\n");
  });

  it("an unset anchor is a valid empty calendar (200), never an error", async () => {
    settingsRows = [];
    const res = await call(req());
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain("BEGIN:VCALENDAR");
    expect(res.body).not.toContain("BEGIN:VEVENT");
  });

  it("answers HEAD with headers only", async () => {
    const res = await call(req({ method: "HEAD" }));
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("text/calendar; charset=utf-8");
    expect(res.body).toBeUndefined();
  });

  it("answers 304 when If-None-Match carries the current ETag", async () => {
    const first = await call(req());
    const res = await call(req({ headers: { "x-forwarded-for": "203.0.113.9", "if-none-match": first.headers.etag } }));
    expect(res.statusCode).toBe(304);
    expect(res.body).toBeUndefined();
    expect(res.headers.etag).toBe(first.headers.etag);
  });

  it("touches last_fetched_at with the hourly guard, scoped by id and tenant", async () => {
    await call(req());
    const touch = executed.find((t) => t.startsWith("update calendar_feeds"));
    expect(touch).toContain("where id = $1 and tenant_id = $2");
    expect(touch).toContain("last_fetched_at < now() - interval '1 hour'");
  });

  it("still serves the calendar when the last_fetched_at write fails", async () => {
    throwOn = "update calendar_feeds";
    const res = await call(req());
    expect(res.statusCode).toBe(200);
  });

  it("scopes every query after the lookup by the feed row's tenant", async () => {
    await call(req());
    const after = executed.filter((t) => !t.includes("from calendar_feeds f"));
    expect(after.length).toBeGreaterThanOrEqual(3);
    for (const t of after) expect(t).toMatch(/tenant_id = \$\d/);
  });
});

describe("refusals", () => {
  it("405s other methods without touching the database", async () => {
    const res = await call(req({ method: "POST" }));
    expect(res.statusCode).toBe(405);
    expect(res.headers.allow).toBe("GET, HEAD");
    expect(mockDb.execute).not.toHaveBeenCalled();
  });

  it.each([
    ["too short", "abc.ics"],
    ["bad characters", `${"!".repeat(43)}.ics`],
    ["an array", [`${TOKEN}.ics`]],
    ["missing", undefined],
  ])("404s a malformed token (%s) without touching the database", async (_l, token) => {
    const res = await call(req({ query: { token } }));
    expect(res.statusCode).toBe(404);
    expect(mockDb.execute).not.toHaveBeenCalled();
  });

  async function notFoundResponse(setup) {
    setup();
    const res = await call(req());
    return { status: res.statusCode, headers: res.headers, body: res.body };
  }

  it("unknown, revoked, owner-gone, flag-off, timetable-off and malformed are byte-identical 404s", async () => {
    const unknown = await notFoundResponse(() => {
      feedRows = [];
    });
    expect(unknown.status).toBe(404);
    const flagOff = await notFoundResponse(() => {
      feedRows = [feedRow({ timetable: true })];
    });
    const flagFalse = await notFoundResponse(() => {
      feedRows = [feedRow({ timetable: true, calendarFeed: false })];
    });
    const timetableOff = await notFoundResponse(() => {
      feedRows = [feedRow({ calendarFeed: true })];
    });
    const noSlots = await notFoundResponse(() => {
      feedRows = [feedRow(FLAGS_ON, {})];
    });
    const malformed = await call(req({ query: { token: "nope" } }));
    for (const r of [flagOff, flagFalse, timetableOff, noSlots]) expect(r).toEqual(unknown);
    expect({ status: malformed.statusCode, headers: malformed.headers, body: malformed.body }).toEqual(unknown);
    expect(unknown.headers["cache-control"]).toBe("no-store");
    expect(mockLoad).not.toHaveBeenCalled();
    // Revoked and owner-gone rows never come back from the lookup: the SQL
    // filters revoked_at and joins the owner's membership.
    const lookup = executed.find((t) => t.includes("from calendar_feeds f"));
    expect(lookup).toContain("f.revoked_at is null");
    expect(lookup).toContain("join memberships m on m.user_id = p.user_id and m.tenant_id = p.tenant_id");
  });

  it("limits each token to 20 requests per 10 minutes (the 21st is a 429)", async () => {
    for (let i = 0; i < 20; i++) {
      const ip = `198.51.100.${i}`; // different IPs: the per-token limit, not the per-IP one
      const res = await call(req({ headers: { "x-forwarded-for": ip } }));
      expect(res.statusCode).toBe(200);
    }
    const res = await call(req({ headers: { "x-forwarded-for": "198.51.100.99" } }));
    expect(res.statusCode).toBe(429);
  });

  it("limits each IP to 300 requests per 10 minutes before any lookup", async () => {
    const other = () => req({ query: { token: `${mintFeedToken().token}.ics` } });
    feedRows = [];
    for (let i = 0; i < 300; i++) expect((await call(other())).statusCode).toBe(404);
    const before = mockDb.execute.mock.calls.length;
    expect((await call(other())).statusCode).toBe(429);
    expect(mockDb.execute.mock.calls.length).toBe(before);
  });

  it("a thrown error answers 500 (reported under the route label by the wrapper)", async () => {
    throwOn = "from plan_courses";
    const res = await call(req());
    expect(res.statusCode).toBe(500);
  });

  it("looks the token up by its hash only", async () => {
    await call(req());
    const lookup = mockDb.execute.mock.calls[0][0];
    expect(dialect.sqlToQuery(lookup).params).toEqual([hashFeedToken(TOKEN)]);
    expect(JSON.stringify(dialect.sqlToQuery(lookup))).not.toContain(TOKEN);
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

// ── Boundary mocks for api/my-data.js ────────────────────────────────────────
// GDPR Art. 15/20 export. Focus: auth is required, every query is scoped to
// the AUTHED user's id (directly, or through plans.user_id for the tables that
// hang off a plan), and no hash/secret column can reach the downloaded file.

// Schema mock: every column reads back as "table.column", so a where() filter
// can be asserted by name. `__name` identifies the table a query reads from.
const { schemaMock } = vi.hoisted(() => {
  const table = (name) => new Proxy({}, { get: (_t, col) => (col === "__name" ? name : `${name}.${String(col)}`) });
  const TABLES = [
    "users",
    "tenants",
    "memberships",
    "plans",
    "planCourses",
    "shares",
    "timetablePlanSettings",
    "calendarFeeds",
    "submissions",
    "messages",
    "studentRecords",
    "aiSuggestions",
    "aiDismissedCourses",
    "events",
    "pseudonymousCredentials",
    "ltiIdentities",
    "ltiPlatforms",
    "pseudonymousCohortCodes",
    "ssoIdentities",
    "ssoProviders",
    "personalCalendarSources",
    "personalCalendarEvents",
  ];
  return { schemaMock: Object.fromEntries(TABLES.map((n) => [n, table(n)])) };
});

let fixtures = {};
let failures = {};
let queries = [];

// Select chain: records the table, the selected fields and the where() filter.
function selectChain(fields) {
  const q = { fields, from: null, where: null };
  queries.push(q);
  const obj = {
    from: (t) => {
      q.from = t.__name;
      return obj;
    },
    innerJoin: () => obj,
    leftJoin: () => obj,
    where: (w) => {
      q.where = w;
      return obj;
    },
    orderBy: () => obj,
    // biome-ignore lint/suspicious/noThenProperty: intentional thenable mock.
    then: (resolve, reject) => {
      const f = failures[q.from] || fixtures[q.from];
      return (failures[q.from] || f instanceof Error ? Promise.reject(f) : Promise.resolve(f || [])).then(
        resolve,
        reject
      );
    },
  };
  return obj;
}

const mockDb = { select: vi.fn((fields) => selectChain(fields)) };

vi.mock("../db/client.js", () => ({
  getDb: () => mockDb,
  schema: schemaMock,
}));

vi.mock("drizzle-orm", () => ({
  eq: (a, b) => ({ eq: [a, b] }),
  asc: (c) => c,
}));

const mockHandleCors = vi.fn();
const mockVerifySession = vi.fn();
const mockResolveUser = vi.fn();
vi.mock("./_lib/auth.js", () => ({
  handleCorsAndMethod: (...a) => mockHandleCors(...a),
  verifyClerkSession: (...a) => mockVerifySession(...a),
  resolveUserByClerkId: (...a) => mockResolveUser(...a),
}));

const mockRateLimit = vi.fn();
vi.mock("./_lib/ipRateLimit.js", () => ({
  enforceIpRateLimit: (...a) => mockRateLimit(...a),
}));

vi.mock("./_lib/withErrorHandler.js", () => ({ withErrorHandler: (h) => h }));

import handler from "./my-data.js";

function makeRes() {
  const res = {
    statusCode: null,
    headers: {},
    body: undefined,
    setHeader(k, v) {
      res.headers[k.toLowerCase()] = v;
    },
    status(c) {
      res.statusCode = c;
      return res;
    },
    json(b) {
      res.body = b;
      return res;
    },
    send(b) {
      res.body = b;
      return res;
    },
    end() {
      return res;
    },
  };
  return res;
}

const USER = {
  id: "user-9",
  clerkId: "clerk_123",
  email: "alice@tum.de",
  name: "Alice",
  createdAt: "2026-09-01T00:00:00.000Z",
};

beforeEach(() => {
  vi.clearAllMocks();
  queries = [];
  fixtures = {};
  failures = {};
  // Real handleCorsAndMethod semantics, minus the CORS headers.
  mockHandleCors.mockImplementation((req, res, allowed) => {
    if (req.method === "OPTIONS") {
      res.status(200).end();
      return true;
    }
    if (!allowed.includes(req.method)) {
      res.status(405).json({ error: "Method not allowed" });
      return true;
    }
    return false;
  });
  mockRateLimit.mockResolvedValue(false);
});

it("405s a POST without touching auth or the db", async () => {
  const res = makeRes();
  await handler({ method: "POST" }, res);
  expect(res.statusCode).toBe(405);
  expect(mockHandleCors.mock.calls[0][2]).toEqual(["GET", "OPTIONS"]);
  expect(mockVerifySession).not.toHaveBeenCalled();
  expect(mockDb.select).not.toHaveBeenCalled();
});

it("429s when the IP rate limit trips, before checking the session", async () => {
  mockRateLimit.mockImplementationOnce(async (_req, res) => {
    res.status(429).json({ error: "Too many requests" });
    return true;
  });
  const res = makeRes();
  await handler({ method: "GET" }, res);
  expect(res.statusCode).toBe(429);
  expect(mockRateLimit.mock.calls[0][2]).toBe("my-data-burst");
  expect(mockVerifySession).not.toHaveBeenCalled();
  expect(mockDb.select).not.toHaveBeenCalled();
});

it("401s an unauthenticated request without touching the db", async () => {
  mockVerifySession.mockResolvedValueOnce(null);
  const res = makeRes();
  await handler({ method: "GET" }, res);
  expect(res.statusCode).toBe(401);
  expect(res.body).toEqual({ error: "Unauthorized" });
  expect(mockResolveUser).not.toHaveBeenCalled();
  expect(mockDb.select).not.toHaveBeenCalled();
});

it("returns an attachment with the user's rows, every query scoped to the authed user", async () => {
  mockVerifySession.mockResolvedValueOnce({ clerkId: "clerk_123" });
  mockResolveUser.mockResolvedValueOnce(USER);
  fixtures = {
    memberships: [{ tenantSlug: "tum", role: "student", trackCode: "AE", intake: "autumn" }],
    plans: [{ id: "plan-1", name: "My plan", tenantSlug: "tum" }],
    planCourses: [{ planId: "plan-1", courseCode: "MW0001", variant: "A", assignedQ: 1 }],
    shares: [{ planId: "plan-1", advisorEmail: "prof@tum.de" }],
    timetablePlanSettings: [{ planId: "plan-1", groups: {} }],
    calendarFeeds: [{ planId: "plan-1", createdAt: "2026-10-04T10:00:00.000Z", revokedAt: null, lastFetchedAt: null }],
    submissions: [{ id: "sub-1", planId: "plan-1", status: "pending" }],
    messages: [{ id: "msg-1", title: "Approved" }],
    studentRecords: [{ courseCode: "MW0001", grade: "1.3" }],
    aiSuggestions: [{ id: 1, suggestedCodes: ["MW0002"] }],
    aiDismissedCourses: [{ courseCode: "MW0003" }],
    events: [{ id: 7, type: "plan_saved" }],
    pseudonymousCredentials: [{ cohortLabel: "IDE 2026", createdAt: "2026-09-02T00:00:00.000Z" }],
    ltiIdentities: [
      { platform: "tum-moodle", tenantSlug: "tum", linkedVia: "email", createdAt: "2026-10-19T00:00:00.000Z" },
    ],
    ssoIdentities: [
      {
        tenantSlug: "tum",
        providerSlug: "tum-id",
        linkedVia: "email",
        affiliations: ["student"],
        createdAt: "2026-10-20T08:00:00.000Z",
        lastLoginAt: "2026-10-20T09:00:00.000Z",
      },
    ],
    personalCalendarSources: [{ tenantSlug: "tum", host: "campus.tum.de", status: "ok", eventCount: 2 }],
    personalCalendarEvents: [{ id: 1, tenantSlug: "tum", title: "Fluid Mechanics VO", courseCode: "MW1420" }],
  };
  const res = makeRes();
  await handler({ method: "GET" }, res);

  expect(res.statusCode).toBe(200);
  expect(mockResolveUser).toHaveBeenCalledWith(mockDb, "clerk_123");
  expect(res.headers["cache-control"]).toBe("no-store");
  expect(res.headers["content-type"]).toBe("application/json; charset=utf-8");
  expect(res.headers["content-disposition"]).toMatch(/^attachment; filename="vetta-my-data-\d{4}-\d{2}-\d{2}\.json"$/);

  const body = JSON.parse(res.body);
  expect(body.format).toBe("vetta-my-data/1");
  expect(Number.isNaN(Date.parse(body.exportedAt))).toBe(false);
  expect(body.user).toEqual(USER);
  expect(body.memberships).toEqual(fixtures.memberships);
  // plan_courses are nested under their plan, not returned flat.
  expect(body.plans).toEqual([{ ...fixtures.plans[0], planCourses: fixtures.planCourses }]);
  expect(body.shares).toEqual(fixtures.shares);
  expect(body.timetablePlanSettings).toEqual(fixtures.timetablePlanSettings);
  expect(body.calendarFeeds).toEqual(fixtures.calendarFeeds);
  expect(body.submissions).toEqual(fixtures.submissions);
  expect(body.messages).toEqual(fixtures.messages);
  expect(body.studentRecords).toEqual(fixtures.studentRecords);
  expect(body.aiSuggestions).toEqual(fixtures.aiSuggestions);
  expect(body.aiDismissedCourses).toEqual(fixtures.aiDismissedCourses);
  expect(body.events).toEqual(fixtures.events);
  expect(body.pseudonymousCredentials).toEqual(fixtures.pseudonymousCredentials);
  expect(body.ltiIdentities).toEqual(fixtures.ltiIdentities);
  // LTI links (GDPR Art. 15): which platform, how it was linked, when — never subject_hash.
  const lti = queries.find((q) => q.from === "ltiIdentities");
  expect(Object.keys(lti.fields).sort()).toEqual(["createdAt", "lastLaunchAt", "linkedVia", "platform", "tenantSlug"]);
  // University logins (GDPR Art. 15): which login, how it was linked, when — never subject_hash.
  expect(body.ssoIdentities).toEqual(fixtures.ssoIdentities);
  const sso = queries.find((q) => q.from === "ssoIdentities");
  expect(Object.keys(sso.fields).sort()).toEqual(
    ["affiliations", "createdAt", "lastLoginAt", "linkedVia", "providerSlug", "tenantSlug"].sort()
  );
  expect(sso.fields.providerSlug).toBe("ssoProviders.slug");
  expect(body.personalCalendarSources).toEqual(fixtures.personalCalendarSources);
  expect(body.personalCalendarEvents).toEqual(fixtures.personalCalendarEvents);
  expect(body.heldElsewhere.length).toBeGreaterThan(0);
  expect(body.heldElsewhere.join(" ")).toMatch(/Clerk/);
  expect(body.heldElsewhere.join(" ")).toMatch(/Sentry/);
  expect(body.heldElsewhere.join(" ")).toMatch(/PostHog/);
  expect(body.howToDelete).toMatch(/Delete account/);

  // Every table is read, and every read is filtered on the authed user's id —
  // its own user_id column, or plans.user_id for the plan-child tables.
  const byTable = Object.fromEntries(queries.map((q) => [q.from, q.where]));
  expect(Object.keys(byTable).sort()).toEqual(
    [
      "memberships",
      "plans",
      "planCourses",
      "shares",
      "timetablePlanSettings",
      "calendarFeeds",
      "submissions",
      "messages",
      "studentRecords",
      "aiSuggestions",
      "aiDismissedCourses",
      "events",
      "pseudonymousCredentials",
      "ltiIdentities",
      "ssoIdentities",
      "personalCalendarSources",
      "personalCalendarEvents",
    ].sort()
  );
  const ownCol = {
    memberships: "memberships.userId",
    plans: "plans.userId",
    planCourses: "plans.userId",
    shares: "plans.userId",
    timetablePlanSettings: "plans.userId",
    calendarFeeds: "plans.userId",
    submissions: "submissions.userId",
    messages: "messages.userId",
    studentRecords: "studentRecords.userId",
    aiSuggestions: "aiSuggestions.userId",
    aiDismissedCourses: "aiDismissedCourses.userId",
    events: "events.userId",
    pseudonymousCredentials: "pseudonymousCredentials.userId",
    ltiIdentities: "ltiIdentities.userId",
    ssoIdentities: "ssoIdentities.userId",
    personalCalendarSources: "personalCalendarSources.userId",
    personalCalendarEvents: "personalCalendarEvents.userId",
  };
  for (const [t, where] of Object.entries(byTable)) {
    expect(where, t).toEqual({ eq: [ownCol[t], "user-9"] });
  }
});

it("never selects or returns a hash, token or secret column", async () => {
  mockVerifySession.mockResolvedValueOnce({ clerkId: "clerk_123" });
  // Even if the resolver hands back extra internal fields, the user block is a whitelist.
  mockResolveUser.mockResolvedValueOnce({ ...USER, keyHash: "deadbeef", secret: "s3cr3t" });
  const res = makeRes();
  await handler({ method: "GET" }, res);
  expect(res.statusCode).toBe(200);

  const selected = queries.flatMap((q) => Object.values(q.fields || {}));
  expect(selected.length).toBeGreaterThan(0);
  for (const col of selected) {
    // cipher|fingerprint: the sealed TUMonline feed link (a bearer secret) and its HMAC.
    expect(String(col)).not.toMatch(/hash|token|secret|cipher|fingerprint/i);
  }
  // No select-all: every query names its columns, so nothing unlisted can leak.
  for (const q of queries) expect(q.fields, q.from).toBeTruthy();

  expect(res.body).not.toMatch(/hash|token|secret|deadbeef|s3cr3t/i);
});

it("returns a valid empty export when the signed-in user has no db row", async () => {
  mockVerifySession.mockResolvedValueOnce({ clerkId: "clerk_ghost" });
  mockResolveUser.mockResolvedValueOnce(null);
  const res = makeRes();
  await handler({ method: "GET" }, res);
  expect(res.statusCode).toBe(200);
  expect(res.headers["content-disposition"]).toMatch(/^attachment;/);
  const body = JSON.parse(res.body);
  expect(body.user).toBeNull();
  for (const k of [
    "memberships",
    "plans",
    "shares",
    "timetablePlanSettings",
    "calendarFeeds",
    "submissions",
    "messages",
    "studentRecords",
    "aiSuggestions",
    "aiDismissedCourses",
    "events",
    "pseudonymousCredentials",
    "ltiIdentities",
    "ssoIdentities",
    "personalCalendarSources",
    "personalCalendarEvents",
  ]) {
    expect(body[k], k).toEqual([]);
  }
  expect(mockDb.select).not.toHaveBeenCalled();
});

it("exports every other table when sso_identities does not exist yet (migration 0051 pending)", async () => {
  for (const err of [
    Object.assign(new Error("relation does not exist"), { code: "42P01" }),
    Object.assign(new Error("Failed query"), { cause: { code: "42P01" } }),
  ]) {
    queries = [];
    mockVerifySession.mockResolvedValueOnce({ clerkId: "clerk_123" });
    mockResolveUser.mockResolvedValueOnce(USER);
    fixtures = { memberships: [{ tenantSlug: "tum", role: "student" }], ssoIdentities: err };
    const res = makeRes();
    await handler({ method: "GET" }, res);
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.ssoIdentities).toEqual([]);
    expect(body.memberships).toEqual(fixtures.memberships);
  }
});

it("exports every other table when lti_identities does not exist yet (migration 0072 pending)", async () => {
  for (const err of [
    Object.assign(new Error("relation does not exist"), { code: "42P01" }),
    Object.assign(new Error("Failed query"), { cause: { code: "42P01" } }),
  ]) {
    queries = [];
    mockVerifySession.mockResolvedValueOnce({ clerkId: "clerk_123" });
    mockResolveUser.mockResolvedValueOnce(USER);
    fixtures = { memberships: [{ tenantSlug: "tum", role: "student" }], ltiIdentities: err };
    const res = makeRes();
    await handler({ method: "GET" }, res);
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.ltiIdentities).toEqual([]);
    expect(body.memberships).toEqual(fixtures.memberships);
  }
});

it("any other lti_identities failure is still a 500, never a silently short export", async () => {
  mockVerifySession.mockResolvedValueOnce({ clerkId: "clerk_123" });
  mockResolveUser.mockResolvedValueOnce(USER);
  fixtures = { ltiIdentities: Object.assign(new Error("permission denied"), { code: "42501" }) };
  vi.spyOn(console, "error").mockImplementation(() => {});
  const res = makeRes();
  await handler({ method: "GET" }, res);
  expect(res.statusCode).toBe(500);
  console.error.mockRestore();
});

it("any other sso_identities failure is still a 500, never a silently short export", async () => {
  mockVerifySession.mockResolvedValueOnce({ clerkId: "clerk_123" });
  mockResolveUser.mockResolvedValueOnce(USER);
  fixtures = { ssoIdentities: Object.assign(new Error("permission denied"), { code: "42501" }) };
  vi.spyOn(console, "error").mockImplementation(() => {});
  const res = makeRes();
  await handler({ method: "GET" }, res);
  expect(res.statusCode).toBe(500);
  console.error.mockRestore();
});

it("500s with a generic error when a query fails", async () => {
  mockVerifySession.mockResolvedValueOnce({ clerkId: "clerk_123" });
  mockResolveUser.mockRejectedValueOnce(new Error("db down"));
  const res = makeRes();
  await handler({ method: "GET" }, res);
  expect(res.statusCode).toBe(500);
  expect(res.body).toEqual({ error: "Internal server error" });
});

// The personal-calendar tables arrive with migration 0070: code that ships first
// must not turn the whole export (a GDPR duty) into a 500.
describe("before migration 0070 is applied", () => {
  const undefinedTable = (name) => Object.assign(new Error(`relation "${name}" does not exist`), { code: "42P01" });

  it("exports everything else, with empty personal-calendar lists, when those tables do not exist", async () => {
    mockVerifySession.mockResolvedValueOnce({ clerkId: "clerk_123" });
    mockResolveUser.mockResolvedValueOnce(USER);
    fixtures = { memberships: [{ tenantSlug: "tum", role: "student" }] };
    failures = {
      personalCalendarSources: undefinedTable("personal_calendar_sources"),
      personalCalendarEvents: Object.assign(new Error("Failed query"), {
        cause: undefinedTable("personal_calendar_events"),
      }),
    };
    const res = makeRes();
    await handler({ method: "GET" }, res);
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.memberships).toEqual(fixtures.memberships);
    expect(body.personalCalendarSources).toEqual([]);
    expect(body.personalCalendarEvents).toEqual([]);
  });

  it("still 500s on any other failure of those queries", async () => {
    mockVerifySession.mockResolvedValueOnce({ clerkId: "clerk_123" });
    mockResolveUser.mockResolvedValueOnce(USER);
    failures = { personalCalendarEvents: Object.assign(new Error("connection reset"), { code: "08006" }) };
    const res = makeRes();
    await handler({ method: "GET" }, res);
    expect(res.statusCode).toBe(500);
  });
});

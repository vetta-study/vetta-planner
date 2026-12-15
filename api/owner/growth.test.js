import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// api/owner/growth.js computes OWNER_EMAILS = parseOwnerEmails(...) at its own
// MODULE TOP LEVEL, so the mock must be hoisted early enough to exist before
// the module import runs (see the identical comment in [action].test.js).
const { mockParseOwnerEmails, mockRequireOwner } = vi.hoisted(() => ({
  mockParseOwnerEmails: vi.fn(() => ["owner@example.com"]),
  mockRequireOwner: vi.fn(),
}));
vi.mock("../_lib/ownerAuth.js", () => ({
  parseOwnerEmails: (...a) => mockParseOwnerEmails(...a),
  requireOwner: (...a) => mockRequireOwner(...a),
}));

const mockHandleCorsAndMethod = vi.fn();
vi.mock("../_lib/auth.js", () => ({
  handleCorsAndMethod: (...a) => mockHandleCorsAndMethod(...a),
}));

const mockNotInArray = vi.fn((col, val) => ({ notInArray: [col, val] }));
vi.mock("drizzle-orm", () => ({
  desc: (col) => ({ desc: col }),
  asc: (col) => ({ asc: col }),
  eq: (col, val) => ({ eq: [col, val] }),
  and: (...conds) => ({ and: conds }),
  isNotNull: (col) => ({ isNotNull: col }),
  lte: (col, val) => ({ lte: [col, val] }),
  notInArray: (...a) => mockNotInArray(...a),
  sql: (strings, ...values) => ({ sql: strings.join("?"), values }),
}));

const mockGetDb = vi.fn();
vi.mock("../../db/client.js", () => ({
  getDb: (...a) => mockGetDb(...a),
  schema: {
    leads: { org: "leads.org", stage: "leads.stage", email: "leads.email" },
    growthDrafts: "growthDrafts",
    growthReports: "growthReports",
    prospectScouts: { id: "prospectScouts.id", status: "prospectScouts.status" },
    prospectPeople: {
      id: "prospectPeople.id",
      status: "prospectPeople.status",
      roleTier: "prospectPeople.roleTier",
      foundAt: "prospectPeople.foundAt",
    },
  },
}));

const mockPickGrowthTools = vi.fn(() => ({ tools: [], toolImpls: {} }));
vi.mock("../_lib/growthTools.js", () => ({
  pickGrowthTools: (...a) => mockPickGrowthTools(...a),
  GROWTH_TOOL_NAMES: ["funnel_stats"],
}));

const mockPickScoutTools = vi.fn(() => ({ tools: [], toolImpls: {} }));
const mockPickResearchTools = vi.fn(() => ({ tools: [], toolImpls: {} }));
vi.mock("../_lib/prospectScoutTools.js", () => ({
  pickScoutTools: (...a) => mockPickScoutTools(...a),
  pickResearchTools: (...a) => mockPickResearchTools(...a),
  SCOUT_TOOL_NAMES: ["search_tracks"],
  RESEARCH_TOOL_NAMES: ["list_unresearched_scouts"],
}));

const mockRunAgent = vi.fn();
vi.mock("../_lib/agentLoop.js", () => ({
  runAgent: (...a) => mockRunAgent(...a),
}));

vi.mock("../_lib/aiProvider.js", () => ({
  GEMINI_MODELS: { coach: "gemini-3.6-flash" },
}));

const mockLogAiCallEvent = vi.fn();
vi.mock("../_lib/aiRequestGuard.js", () => ({
  logAiCallEvent: (...a) => mockLogAiCallEvent(...a),
}));

const mockReportIncident = vi.fn().mockResolvedValue(undefined);
vi.mock("../_lib/withErrorHandler.js", () => ({
  reportIncident: (...a) => mockReportIncident(...a),
}));

const mockNotify = vi.fn().mockResolvedValue(undefined);
vi.mock("../_lib/notify.js", () => ({
  notify: (...a) => mockNotify(...a),
}));

const mockLogServerEvent = vi.fn();
vi.mock("../_lib/logServerEvent.js", () => ({
  logServerEvent: (...a) => mockLogServerEvent(...a),
}));

import { schema } from "../../db/client.js";
import handler, { linkedinComposeUrl } from "./growth.js";

function makeRes() {
  const res = { statusCode: null, body: null };
  res.status = vi.fn((c) => {
    res.statusCode = c;
    return res;
  });
  res.json = vi.fn((b) => {
    res.body = b;
    return res;
  });
  return res;
}

function makeReq({ action, method = "GET", body, headers = {} }) {
  return { method, query: { action }, body, headers };
}

// Chainable mock covering select/insert/update shapes used by growth.js's handlers.
function makeDb({ selectRows = [], insertRows = [], updateRows = [], insertError = null } = {}) {
  const selectQueue = [...selectRows];
  const insertQueue = [...insertRows];
  const updateQueue = [...updateRows];
  const insertedValues = [];
  const updatedValues = [];
  const selectChain = {
    from: () => selectChain,
    where: () => selectChain,
    orderBy: () => selectChain,
    limit: () => Promise.resolve(selectQueue.shift() ?? []),
    // biome-ignore lint/suspicious/noThenProperty: intentional thenable mock, mirrors remediate.test.js's makeDb.
    then: (resolve) => resolve(selectQueue.shift() ?? []),
  };
  return {
    _insertedValues: insertedValues,
    _updatedValues: updatedValues,
    select: () => selectChain,
    insert: () => ({
      values: (v) => {
        insertedValues.push(v);
        if (insertError) return { returning: () => Promise.reject(insertError) };
        return {
          returning: () => Promise.resolve([insertQueue.shift() ?? { id: 1 }]),
          onConflictDoUpdate: () => ({
            returning: () => Promise.resolve([insertQueue.shift() ?? { id: 1 }]),
          }),
        };
      },
    }),
    update: () => ({
      set: (v) => {
        updatedValues.push(v);
        return {
          where: () => ({
            returning: () => Promise.resolve([updateQueue.shift() ?? null].filter(Boolean)),
          }),
        };
      },
    }),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockHandleCorsAndMethod.mockReturnValue(false);
  mockRequireOwner.mockResolvedValue({ user: { id: "owner-1" }, db: makeDb() });
  delete process.env.CRON_SECRET;
});

afterEach(() => {
  vi.useRealTimers();
});

// ── owner gate ────────────────────────────────────────────────────────────────

describe("owner gate", () => {
  it("404s for an unknown action", async () => {
    const res = makeRes();
    await handler(makeReq({ action: "not-real" }), res);
    expect(res.statusCode).toBe(404);
  });

  it("short-circuits without touching the DB when requireOwner denies (null ctx)", async () => {
    mockRequireOwner.mockResolvedValue(null);
    const res = makeRes();
    await handler(makeReq({ action: "leads" }), res);
    expect(res.statusCode).toBeNull(); // requireOwner itself already wrote the response, not asserted here
  });

  it("routes leads through requireOwner, not the cron path", async () => {
    const res = makeRes();
    await handler(makeReq({ action: "leads" }), res);
    expect(mockRequireOwner).toHaveBeenCalled();
    expect(res.statusCode).toBe(200);
  });
});

// ── growth-scan (CRON_SECRET machine action) ─────────────────────────────────

describe("POST /api/owner/growth?action=growth-scan", () => {
  it("401s without a valid CRON_SECRET bearer", async () => {
    process.env.CRON_SECRET = "s3cret";
    const res = makeRes();
    await handler(makeReq({ action: "growth-scan", method: "POST", headers: {} }), res);
    expect(res.statusCode).toBe(401);
    expect(mockRunAgent).not.toHaveBeenCalled();
  });

  it("never checks requireOwner for the machine action", async () => {
    process.env.CRON_SECRET = "s3cret";
    const res = makeRes();
    await handler(makeReq({ action: "growth-scan", method: "POST", headers: { authorization: "Bearer s3cret" } }), res);
    expect(mockRequireOwner).not.toHaveBeenCalled();
  });

  it("runs the agent, logs owner:growth, and upserts the weekly report on success", async () => {
    process.env.CRON_SECRET = "s3cret";
    mockGetDb.mockReturnValue(makeDb({ insertRows: [{ id: 9, weekStart: "2026-07-12" }] }));
    mockRunAgent.mockResolvedValue({
      ok: true,
      status: 200,
      data: { text: "- did stuff", usage: { input_tokens: 1 } },
      hops: 2,
    });
    const res = makeRes();
    await handler(makeReq({ action: "growth-scan", method: "POST", headers: { authorization: "Bearer s3cret" } }), res);
    expect(res.statusCode).toBe(200);
    expect(mockLogAiCallEvent).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: null, mode: "owner:growth", model: "gemini-3.6-flash" })
    );
    expect(res.body.report).toEqual({ id: 9, weekStart: "2026-07-12" });
  });

  it("passes an empty ctx (no prospect-tool budgets — that's the scout pipeline's job now) and a deadlineMs to runAgent", async () => {
    process.env.CRON_SECRET = "s3cret";
    mockGetDb.mockReturnValue(makeDb({ insertRows: [{ id: 9, weekStart: "2026-07-12" }] }));
    mockRunAgent.mockResolvedValue({ ok: true, status: 200, data: { text: "- did stuff", usage: {} }, hops: 1 });
    const res = makeRes();
    await handler(makeReq({ action: "growth-scan", method: "POST", headers: { authorization: "Bearer s3cret" } }), res);
    expect(res.statusCode).toBe(200);
    const call = mockRunAgent.mock.calls[0][0];
    expect(call.ctx).toEqual({});
    expect(typeof call.deadlineMs).toBe("number");
  });

  it("500s when the agent run fails", async () => {
    process.env.CRON_SECRET = "s3cret";
    mockGetDb.mockReturnValue(makeDb());
    mockRunAgent.mockResolvedValue({ ok: false, status: 500, data: {}, hops: 0 });
    const res = makeRes();
    await handler(makeReq({ action: "growth-scan", method: "POST", headers: { authorization: "Bearer s3cret" } }), res);
    expect(res.statusCode).toBe(500);
  });
});

// ── nudge-scan (CRON_SECRET machine action) ──────────────────────────────────

describe("POST /api/owner/growth?action=nudge-scan", () => {
  it("401s without a valid CRON_SECRET bearer", async () => {
    process.env.CRON_SECRET = "s3cret";
    const res = makeRes();
    await handler(makeReq({ action: "nudge-scan", method: "POST", headers: {} }), res);
    expect(res.statusCode).toBe(401);
    expect(mockNotify).not.toHaveBeenCalled();
  });

  it("never checks requireOwner for the machine action", async () => {
    process.env.CRON_SECRET = "s3cret";
    mockGetDb.mockReturnValue(makeDb({ selectRows: [[]] }));
    const res = makeRes();
    await handler(makeReq({ action: "nudge-scan", method: "POST", headers: { authorization: "Bearer s3cret" } }), res);
    expect(mockRequireOwner).not.toHaveBeenCalled();
  });

  it("returns {nudged:0} and never calls notify when nothing is due", async () => {
    process.env.CRON_SECRET = "s3cret";
    mockGetDb.mockReturnValue(makeDb({ selectRows: [[]] }));
    const res = makeRes();
    await handler(makeReq({ action: "nudge-scan", method: "POST", headers: { authorization: "Bearer s3cret" } }), res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ nudged: 0, overdue: 0 });
    expect(mockNotify).not.toHaveBeenCalled();
    expect(mockLogServerEvent).not.toHaveBeenCalled();
  });

  it("calls notify once with overdue/due-today counts and one bullet per lead", async () => {
    process.env.CRON_SECRET = "s3cret";
    const yesterday = new Date(Date.now() - 2 * 86_400_000).toISOString();
    const today = new Date().toISOString();
    mockGetDb.mockReturnValue(
      makeDb({
        selectRows: [
          [
            { id: 1, org: "TUM", stage: "contacted", nextAction: "follow up", nextActionDue: yesterday },
            { id: 2, org: "TU Delft", stage: "demo", nextAction: "send deck", nextActionDue: today },
          ],
        ],
      })
    );
    const res = makeRes();
    await handler(makeReq({ action: "nudge-scan", method: "POST", headers: { authorization: "Bearer s3cret" } }), res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ nudged: 2, overdue: 1 });
    expect(mockNotify).toHaveBeenCalledTimes(1);
    const call = mockNotify.mock.calls[0][0];
    expect(call.subject).toContain("1 overdue");
    expect(call.subject).toContain("1 due today");
    expect(call.markdown).toContain("TUM");
    expect(call.markdown).toContain("TU Delft");
    expect(mockLogServerEvent).toHaveBeenCalledWith(expect.objectContaining({ type: "growth_nudge_digest" }));
  });

  it("excludes won/lost leads via notInArray", async () => {
    process.env.CRON_SECRET = "s3cret";
    mockGetDb.mockReturnValue(makeDb({ selectRows: [[]] }));
    const res = makeRes();
    await handler(makeReq({ action: "nudge-scan", method: "POST", headers: { authorization: "Bearer s3cret" } }), res);
    expect(res.statusCode).toBe(200);
    expect(mockNotInArray).toHaveBeenCalledWith(schema.leads.stage, ["won", "lost"]);
  });
});

// ── leads ─────────────────────────────────────────────────────────────────────

describe("lead-save / lead-stage", () => {
  it("400s lead-save without an org", async () => {
    mockRequireOwner.mockResolvedValue({ user: {}, db: makeDb() });
    const res = makeRes();
    await handler(makeReq({ action: "lead-save", method: "POST", body: {} }), res);
    expect(res.statusCode).toBe(400);
  });

  it("201s a new lead on insert", async () => {
    mockRequireOwner.mockResolvedValue({ user: {}, db: makeDb({ insertRows: [{ id: 1, org: "TUM" }] }) });
    const res = makeRes();
    await handler(makeReq({ action: "lead-save", method: "POST", body: { org: "TUM" } }), res);
    expect(res.statusCode).toBe(201);
  });

  it("400s lead-stage with an invalid stage", async () => {
    mockRequireOwner.mockResolvedValue({ user: {}, db: makeDb() });
    const res = makeRes();
    await handler(makeReq({ action: "lead-stage", method: "POST", body: { id: 1, stage: "bogus" } }), res);
    expect(res.statusCode).toBe(400);
  });

  it("200s and bumps lastTouchAt on a valid lead-stage transition", async () => {
    mockRequireOwner.mockResolvedValue({
      user: {},
      db: makeDb({ updateRows: [{ id: 1, stage: "contacted" }] }),
    });
    const res = makeRes();
    await handler(makeReq({ action: "lead-stage", method: "POST", body: { id: 1, stage: "contacted" } }), res);
    expect(res.statusCode).toBe(200);
    expect(res.body.lead).toEqual({ id: 1, stage: "contacted" });
  });

  it.each([
    ["abc"],
    ["1.5"],
    ["NaN"],
  ])("400s lead-stage with non-integer id %s before it reaches the DB", async (id) => {
    const db = makeDb({ updateRows: [{ id: 1, stage: "won" }] });
    mockRequireOwner.mockResolvedValue({ user: {}, db });
    const res = makeRes();
    await handler(makeReq({ action: "lead-stage", method: "POST", body: { id, stage: "won" } }), res);
    expect(res.statusCode).toBe(400);
  });

  it("sets lastTouchAt on lead-save only when logTouch is passed", async () => {
    const withTouch = makeDb({ insertRows: [{ id: 1, org: "TUM" }] });
    mockRequireOwner.mockResolvedValue({ user: {}, db: withTouch });
    await handler(makeReq({ action: "lead-save", method: "POST", body: { org: "TUM", logTouch: true } }), makeRes());
    expect(withTouch._insertedValues[0].lastTouchAt).toBeInstanceOf(Date);

    const withoutTouch = makeDb({ insertRows: [{ id: 2, org: "TUM" }] });
    mockRequireOwner.mockResolvedValue({ user: {}, db: withoutTouch });
    await handler(makeReq({ action: "lead-save", method: "POST", body: { org: "TUM" } }), makeRes());
    expect(withoutTouch._insertedValues[0].lastTouchAt).toBeUndefined();
  });

  it("409s lead-save on a duplicate email (23505) and includes the existing leadId", async () => {
    const db = makeDb({
      insertError: Object.assign(new Error("duplicate key"), { code: "23505" }),
      selectRows: [[{ id: 42 }]],
    });
    mockRequireOwner.mockResolvedValue({ user: {}, db });
    const res = makeRes();
    await handler(makeReq({ action: "lead-save", method: "POST", body: { org: "TUM", email: "a@b.de" } }), res);
    expect(res.statusCode).toBe(409);
    expect(res.body).toEqual({ error: "A lead with that email already exists", leadId: 42 });
  });

  it("lowercases email before writing (leads_email_unique_idx is case-sensitive)", async () => {
    const db = makeDb({ insertRows: [{ id: 1, org: "TUM" }] });
    mockRequireOwner.mockResolvedValue({ user: {}, db });
    const res = makeRes();
    await handler(makeReq({ action: "lead-save", method: "POST", body: { org: "TUM", email: "Jane@TUM.de" } }), res);
    expect(res.statusCode).toBe(201);
    expect(db._insertedValues[0].email).toBe("jane@tum.de");
  });

  it("400s lead-save with a non-integer id instead of passing NaN to Postgres", async () => {
    mockRequireOwner.mockResolvedValue({ user: {}, db: makeDb() });
    const res = makeRes();
    await handler(makeReq({ action: "lead-save", method: "POST", body: { org: "TUM", id: "abc" } }), res);
    expect(res.statusCode).toBe(400);
  });

  it("404s lead-stage for an unknown lead", async () => {
    mockRequireOwner.mockResolvedValue({ user: {}, db: makeDb({ updateRows: [] }) });
    const res = makeRes();
    await handler(makeReq({ action: "lead-stage", method: "POST", body: { id: 999, stage: "won" } }), res);
    expect(res.statusCode).toBe(404);
  });
});

// ── draft-decide ──────────────────────────────────────────────────────────────

describe("draft-decide", () => {
  it("404s for an unknown draft", async () => {
    mockRequireOwner.mockResolvedValue({ user: {}, db: makeDb({ selectRows: [[]] }) });
    const res = makeRes();
    await handler(makeReq({ action: "draft-decide", method: "POST", body: { id: 1, decision: "approve" } }), res);
    expect(res.statusCode).toBe(404);
  });

  it("400s a non-integer draft id before any DB lookup", async () => {
    mockRequireOwner.mockResolvedValue({ user: {}, db: makeDb() });
    const res = makeRes();
    await handler(makeReq({ action: "draft-decide", method: "POST", body: { id: "abc", decision: "approve" } }), res);
    expect(res.statusCode).toBe(400);
  });

  it("409s when the draft was already decided", async () => {
    mockRequireOwner.mockResolvedValue({
      user: {},
      db: makeDb({ selectRows: [[{ id: 1, status: "approved" }]] }),
    });
    const res = makeRes();
    await handler(makeReq({ action: "draft-decide", method: "POST", body: { id: 1, decision: "approve" } }), res);
    expect(res.statusCode).toBe(409);
  });

  it("dismiss never returns a gmailUrl", async () => {
    mockRequireOwner.mockResolvedValue({
      user: {},
      db: makeDb({
        selectRows: [[{ id: 1, status: "proposed" }]],
        updateRows: [{ id: 1, status: "dismissed", kind: "email" }],
      }),
    });
    const res = makeRes();
    await handler(makeReq({ action: "draft-decide", method: "POST", body: { id: 1, decision: "dismiss" } }), res);
    expect(res.statusCode).toBe(200);
    expect(res.body.gmailUrl).toBeNull();
  });

  it("approve of an email draft with no linked lead builds a Gmail compose URL without a recipient", async () => {
    mockRequireOwner.mockResolvedValue({
      user: {},
      db: makeDb({
        selectRows: [[{ id: 1, status: "proposed", kind: "email", leadId: null }]],
        updateRows: [{ id: 1, status: "approved", kind: "email", leadId: null, subject: "Hi", body: "Body" }],
      }),
    });
    const res = makeRes();
    await handler(makeReq({ action: "draft-decide", method: "POST", body: { id: 1, decision: "approve" } }), res);
    expect(res.statusCode).toBe(200);
    expect(res.body.gmailUrl).toContain("https://mail.google.com/mail/?");
    expect(res.body.gmailUrl).not.toContain("to=");
  });

  it("approve of a linkedin draft builds a composer deep-link, not a Gmail one", async () => {
    mockRequireOwner.mockResolvedValue({
      user: {},
      db: makeDb({
        selectRows: [[{ id: 2, status: "proposed", kind: "linkedin", leadId: null }]],
        updateRows: [
          { id: 2, status: "approved", kind: "linkedin", leadId: null, subject: null, body: "Week in review" },
        ],
      }),
    });
    const res = makeRes();
    await handler(makeReq({ action: "draft-decide", method: "POST", body: { id: 2, decision: "approve" } }), res);
    expect(res.statusCode).toBe(200);
    expect(res.body.gmailUrl).toBeNull();
    expect(res.body.linkedinUrl).toContain("https://www.linkedin.com/feed/?shareActive=true&text=");
    expect(res.body.linkedinUrl).toContain(encodeURIComponent("Week in review"));
  });

  it("dismiss of a linkedin draft returns no composer link", async () => {
    mockRequireOwner.mockResolvedValue({
      user: {},
      db: makeDb({
        selectRows: [[{ id: 3, status: "proposed", kind: "linkedin" }]],
        updateRows: [{ id: 3, status: "dismissed", kind: "linkedin", body: "nope" }],
      }),
    });
    const res = makeRes();
    await handler(makeReq({ action: "draft-decide", method: "POST", body: { id: 3, decision: "dismiss" } }), res);
    expect(res.body.linkedinUrl).toBeNull();
  });
});

describe("draft-decide — prospect approval", () => {
  it("approving a prospect draft inserts a lead, backfills leadId, and returns no compose URL", async () => {
    const db = makeDb({
      selectRows: [
        [
          {
            id: 4,
            status: "proposed",
            kind: "prospect",
            meta: {
              org: "TU Graz",
              role: "Programme office",
              rationale: "Strong aerospace MSc",
              sourceUrls: ["https://tugraz.at"],
              confidence: "high",
            },
          },
        ],
        [],
      ],
      insertRows: [{ id: 42, org: "TU Graz" }],
      updateRows: [{ id: 4, status: "approved", kind: "prospect", leadId: 42 }],
    });
    mockRequireOwner.mockResolvedValue({ user: {}, db });
    const res = makeRes();
    await handler(makeReq({ action: "draft-decide", method: "POST", body: { id: 4, decision: "approve" } }), res);
    expect(res.statusCode).toBe(200);
    expect(res.body.leadId).toBe(42);
    expect(res.body.gmailUrl).toBeNull();
    expect(res.body.linkedinUrl).toBeNull();
    expect(db._insertedValues[0]).toMatchObject({ org: "TU Graz", source: "agent", stage: "prospect" });
    expect(db._updatedValues[0]).toMatchObject({ status: "approved", leadId: 42 });
  });

  it("400s a prospect draft whose meta has no organisation", async () => {
    mockRequireOwner.mockResolvedValue({
      user: {},
      db: makeDb({ selectRows: [[{ id: 5, status: "proposed", kind: "prospect", meta: {} }]] }),
    });
    const res = makeRes();
    await handler(makeReq({ action: "draft-decide", method: "POST", body: { id: 5, decision: "approve" } }), res);
    expect(res.statusCode).toBe(400);
  });

  it("clamps hostile meta (oversized org, non-https/script-injected source URLs) before inserting the lead", async () => {
    const db = makeDb({
      selectRows: [
        [
          {
            id: 6,
            status: "proposed",
            kind: "prospect",
            meta: {
              org: "X".repeat(10_000),
              role: "y".repeat(10_000),
              rationale: "z".repeat(10_000),
              sourceUrls: [
                "javascript:alert(1)",
                "not-a-url",
                ...Array.from({ length: 8 }, (_, i) => `https://example.com/${i}`),
              ],
            },
          },
        ],
        [],
      ],
      insertRows: [{ id: 43 }],
      updateRows: [{ id: 6, status: "approved", kind: "prospect", leadId: 43 }],
    });
    mockRequireOwner.mockResolvedValue({ user: {}, db });
    const res = makeRes();
    await handler(makeReq({ action: "draft-decide", method: "POST", body: { id: 6, decision: "approve" } }), res);
    expect(res.statusCode).toBe(200);
    const inserted = db._insertedValues[0];
    expect(inserted.org.length).toBe(255);
    expect(inserted.role.length).toBe(255);
    expect(inserted.notes).not.toContain("javascript:alert");
    expect(inserted.notes).not.toContain("not-a-url");
  });

  it("409s (draft still approvable) when approving a prospect whose org already has a lead", async () => {
    const db = makeDb({
      selectRows: [
        [{ id: 8, status: "proposed", kind: "prospect", meta: { org: "TU Delft", rationale: "fit" } }],
        [{ id: 99 }],
      ],
    });
    mockRequireOwner.mockResolvedValue({ user: {}, db });
    const res = makeRes();
    await handler(makeReq({ action: "draft-decide", method: "POST", body: { id: 8, decision: "approve" } }), res);
    expect(res.statusCode).toBe(409);
    expect(res.body.leadId).toBe(99);
    expect(db._insertedValues).toHaveLength(0);
    expect(db._updatedValues).toHaveLength(0);
  });

  it("dismissing a prospect draft does not insert a lead", async () => {
    const db = makeDb({
      selectRows: [[{ id: 7, status: "proposed", kind: "prospect", meta: { org: "TU Graz", rationale: "fit" } }]],
      updateRows: [{ id: 7, status: "dismissed", kind: "prospect" }],
    });
    mockRequireOwner.mockResolvedValue({ user: {}, db });
    const res = makeRes();
    await handler(makeReq({ action: "draft-decide", method: "POST", body: { id: 7, decision: "dismiss" } }), res);
    expect(res.statusCode).toBe(200);
    expect(res.body.leadId).toBeNull();
    expect(db._insertedValues).toHaveLength(0);
  });
});

// ── Global Prospect Scout (owner-triggered, on-demand) ───────────────────────

describe("GET /api/owner/growth?action=scouts", () => {
  it("routes through requireOwner, not the cron path", async () => {
    mockRequireOwner.mockResolvedValue({ user: {}, db: makeDb({ selectRows: [[]] }) });
    const res = makeRes();
    await handler(makeReq({ action: "scouts" }), res);
    expect(mockRequireOwner).toHaveBeenCalled();
    expect(res.statusCode).toBe(200);
    expect(res.body.scouts).toEqual([]);
  });

  it("filters by status when a status query param is present", async () => {
    const db = makeDb({ selectRows: [[{ id: 1, status: "researched" }]] });
    mockRequireOwner.mockResolvedValue({ user: {}, db });
    const res = makeRes();
    await handler({ method: "GET", query: { action: "scouts", status: "researched" }, headers: {} }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.scouts).toEqual([{ id: 1, status: "researched" }]);
  });

  it("400s an invalid status filter instead of letting a bad enum value hit the DB", async () => {
    mockRequireOwner.mockResolvedValue({ user: {}, db: makeDb() });
    const res = makeRes();
    await handler({ method: "GET", query: { action: "scouts", status: "bogus" }, headers: {} }, res);
    expect(res.statusCode).toBe(400);
  });
});

describe("POST /api/owner/growth?action=scout-scan", () => {
  it("routes through requireOwner (not a MACHINE_ACTION — no CRON_SECRET check)", async () => {
    mockRequireOwner.mockResolvedValue({ user: {}, db: makeDb() });
    mockRunAgent.mockResolvedValue({ ok: true, status: 200, data: { text: "found 3", usage: {} }, hops: 4 });
    const res = makeRes();
    await handler(makeReq({ action: "scout-scan", method: "POST", body: {} }), res);
    expect(mockRequireOwner).toHaveBeenCalled();
    expect(res.statusCode).toBe(200);
    expect(res.body.summary).toBe("found 3");
    expect(res.body.spotted).toBe(0);
  });

  it("500s when the agent run fails", async () => {
    mockRequireOwner.mockResolvedValue({ user: {}, db: makeDb() });
    mockRunAgent.mockResolvedValue({ ok: false, status: 500, data: {}, hops: 0 });
    const res = makeRes();
    await handler(makeReq({ action: "scout-scan", method: "POST", body: {} }), res);
    expect(res.statusCode).toBe(500);
  });

  it("passes db + budgeted ctx (grounded, scouts) to runAgent", async () => {
    const db = makeDb();
    mockRequireOwner.mockResolvedValue({ user: {}, db });
    mockRunAgent.mockResolvedValue({ ok: true, status: 200, data: { text: "", usage: {} }, hops: 0 });
    const res = makeRes();
    await handler(makeReq({ action: "scout-scan", method: "POST", body: { region: "Asia" } }), res);
    expect(res.statusCode).toBe(200);
    const call = mockRunAgent.mock.calls[0][0];
    expect(call.ctx.db).toBe(db);
    expect(call.ctx).toMatchObject({ spent: { grounded: 0, scouts: 0 }, budgets: { grounded: 10, scouts: 20 } });
    expect(call.messages[0].content).toContain("Asia");
  });
});

describe("POST /api/owner/growth?action=scout-research", () => {
  it("routes through requireOwner and passes db + budgeted ctx to runAgent", async () => {
    const db = makeDb();
    mockRequireOwner.mockResolvedValue({ user: {}, db });
    mockRunAgent.mockResolvedValue({ ok: true, status: 200, data: { text: "researched 2", usage: {} }, hops: 6 });
    const res = makeRes();
    await handler(makeReq({ action: "scout-research", method: "POST", body: {} }), res);
    expect(mockRequireOwner).toHaveBeenCalled();
    expect(res.statusCode).toBe(200);
    expect(res.body.summary).toBe("researched 2");
    const call = mockRunAgent.mock.calls[0][0];
    expect(call.ctx.db).toBe(db);
    expect(call.ctx).toMatchObject({ spent: { grounded: 0 }, budgets: { grounded: 15 } });
  });

  it("500s when the agent run fails", async () => {
    mockRequireOwner.mockResolvedValue({ user: {}, db: makeDb() });
    mockRunAgent.mockResolvedValue({ ok: false, status: 503, data: {}, hops: 0 });
    const res = makeRes();
    await handler(makeReq({ action: "scout-research", method: "POST", body: {} }), res);
    expect(res.statusCode).toBe(503);
  });
});

describe("POST /api/owner/growth?action=scout-decide", () => {
  it("404s for an unknown scout", async () => {
    mockRequireOwner.mockResolvedValue({ user: {}, db: makeDb({ selectRows: [[]] }) });
    const res = makeRes();
    await handler(makeReq({ action: "scout-decide", method: "POST", body: { id: 1, decision: "approve" } }), res);
    expect(res.statusCode).toBe(404);
  });

  it("400s a non-integer id before any DB lookup", async () => {
    mockRequireOwner.mockResolvedValue({ user: {}, db: makeDb() });
    const res = makeRes();
    await handler(makeReq({ action: "scout-decide", method: "POST", body: { id: "abc", decision: "approve" } }), res);
    expect(res.statusCode).toBe(400);
  });

  it("400s an invalid decision value", async () => {
    mockRequireOwner.mockResolvedValue({ user: {}, db: makeDb() });
    const res = makeRes();
    await handler(makeReq({ action: "scout-decide", method: "POST", body: { id: 1, decision: "maybe" } }), res);
    expect(res.statusCode).toBe(400);
  });

  it("409s a decision on a scout still in 'spotted' (not yet researched)", async () => {
    mockRequireOwner.mockResolvedValue({
      user: {},
      db: makeDb({ selectRows: [[{ id: 1, status: "spotted" }]] }),
    });
    const res = makeRes();
    await handler(makeReq({ action: "scout-decide", method: "POST", body: { id: 1, decision: "approve" } }), res);
    expect(res.statusCode).toBe(409);
  });

  it("dismiss sets status=dismissed and never touches leads", async () => {
    const db = makeDb({
      selectRows: [[{ id: 1, status: "researched", org: "TU Graz" }]],
      updateRows: [{ id: 1, status: "dismissed" }],
    });
    mockRequireOwner.mockResolvedValue({ user: {}, db });
    const res = makeRes();
    await handler(makeReq({ action: "scout-decide", method: "POST", body: { id: 1, decision: "dismiss" } }), res);
    expect(res.statusCode).toBe(200);
    expect(db._insertedValues).toHaveLength(0);
  });

  it("approve for a brand-new org inserts a lead with source=agent, stage=prospect, and contact fields", async () => {
    const db = makeDb({
      selectRows: [
        [
          {
            id: 1,
            status: "researched",
            org: "TU Graz",
            track: "MSc Finance",
            contactName: "Jane Doe",
            contactRole: "Programme coordinator",
            contactEmail: "Jane@TUGraz.at",
            contactSourceUrl: "https://tugraz.at/staff/jane-doe",
            electiveRationale: "high elective share",
          },
        ],
        [], // dupe-org select — no existing lead
      ],
      insertRows: [{ id: 55, org: "TU Graz" }],
      updateRows: [{ id: 1, status: "approved", leadId: 55 }],
    });
    mockRequireOwner.mockResolvedValue({ user: {}, db });
    const res = makeRes();
    await handler(makeReq({ action: "scout-decide", method: "POST", body: { id: 1, decision: "approve" } }), res);
    expect(res.statusCode).toBe(200);
    expect(res.body.leadId).toBe(55);
    expect(db._insertedValues[0]).toMatchObject({
      org: "TU Graz",
      source: "agent",
      stage: "prospect",
      contactName: "Jane Doe",
      email: "jane@tugraz.at", // lowercased, same discipline as handleLeadSave
    });
    expect(db._updatedValues.at(-1)).toMatchObject({ status: "approved", leadId: 55 });
  });

  it("approve for an org that already has a lead appends a note instead of inserting a duplicate", async () => {
    const db = makeDb({
      selectRows: [
        [
          {
            id: 2,
            status: "researched",
            org: "TU Delft",
            track: "MSc Aerospace — new track",
            electiveRationale: "fit",
          },
        ],
        [{ id: 99, contactName: "Existing Contact", email: "existing@tudelft.nl", notes: "old note" }],
      ],
      updateRows: [{ id: 2, status: "approved", leadId: 99 }],
    });
    mockRequireOwner.mockResolvedValue({ user: {}, db });
    const res = makeRes();
    await handler(makeReq({ action: "scout-decide", method: "POST", body: { id: 2, decision: "approve" } }), res);
    expect(res.statusCode).toBe(200);
    expect(res.body.leadId).toBe(99);
    expect(db._insertedValues).toHaveLength(0);
    const leadUpdate = db._updatedValues.find((v) => "notes" in v);
    expect(leadUpdate.notes).toContain("old note");
    expect(leadUpdate.notes).toContain("MSc Aerospace — new track");
    // Never clobbers an existing contact.
    expect(leadUpdate.contactName).toBeUndefined();
    expect(leadUpdate.email).toBeUndefined();
  });

  it("409s when the insert races a leads.email unique-index conflict (23505), scout stays re-approvable", async () => {
    const db = makeDb({
      selectRows: [
        [
          {
            id: 3,
            status: "researched",
            org: "New Org",
            track: "MSc X",
            contactEmail: "dup@x.com",
            electiveRationale: "fit",
          },
        ],
        [],
      ],
      insertError: Object.assign(new Error("duplicate key"), { code: "23505" }),
    });
    mockRequireOwner.mockResolvedValue({ user: {}, db });
    const res = makeRes();
    await handler(makeReq({ action: "scout-decide", method: "POST", body: { id: 3, decision: "approve" } }), res);
    expect(res.statusCode).toBe(409);
    expect(db._updatedValues).toHaveLength(0); // scout status was never flipped to "approved"
  });

  it("409s an approve on a scout with a contactEmail but no contactSourceUrl, and never touches leads", async () => {
    // Defense-in-depth: write_report_and_draft already enforces this, but the
    // DB isn't a trust boundary, so approval re-checks it too.
    const db = makeDb({
      selectRows: [
        [
          {
            id: 4,
            status: "researched",
            org: "Untrusted Org",
            track: "MSc Y",
            contactEmail: "someone@untrusted.example",
            contactSourceUrl: null,
            electiveRationale: "fit",
          },
        ],
      ],
    });
    mockRequireOwner.mockResolvedValue({ user: {}, db });
    const res = makeRes();
    await handler(makeReq({ action: "scout-decide", method: "POST", body: { id: 4, decision: "approve" } }), res);
    expect(res.statusCode).toBe(409);
    expect(db._insertedValues).toHaveLength(0);
    expect(db._updatedValues).toHaveLength(0);
  });
});

// ── prospect people (stage 3) ────────────────────────────────────────────────

describe("GET /api/owner/growth?action=people", () => {
  it("returns the rows behind an owner gate", async () => {
    const db = makeDb({ selectRows: [[{ id: 1, fullName: "A. Coordinator", roleTier: "B" }]] });
    mockRequireOwner.mockResolvedValue({ user: {}, db });
    const res = makeRes();
    await handler(makeReq({ action: "people" }), res);
    expect(res.statusCode).toBe(200);
    expect(res.body.people).toHaveLength(1);
    expect(mockRequireOwner).toHaveBeenCalled();
  });

  it("405s on POST — this action is read-only", async () => {
    const res = makeRes();
    await handler(makeReq({ action: "people", method: "POST", body: {} }), res);
    expect(res.statusCode).toBe(405);
  });
});

describe("POST /api/owner/growth?action=person-decide", () => {
  it("rejects an unknown decision", async () => {
    const res = makeRes();
    await handler(makeReq({ action: "person-decide", method: "POST", body: { id: 1, decision: "email" } }), res);
    expect(res.statusCode).toBe(400);
  });

  it("409s when the person was already decided", async () => {
    const db = makeDb({ selectRows: [[{ id: 1, status: "approved", sourceUrl: "https://x.example" }]] });
    mockRequireOwner.mockResolvedValue({ user: {}, db });
    const res = makeRes();
    await handler(makeReq({ action: "person-decide", method: "POST", body: { id: 1, decision: "approve" } }), res);
    expect(res.statusCode).toBe(409);
    expect(db._updatedValues).toHaveLength(0);
  });

  it("refuses to approve a contact email with no source URL", async () => {
    const db = makeDb({
      selectRows: [[{ id: 2, status: "found", email: "someone@untrusted.example", sourceUrl: null }]],
    });
    mockRequireOwner.mockResolvedValue({ user: {}, db });
    const res = makeRes();
    await handler(makeReq({ action: "person-decide", method: "POST", body: { id: 2, decision: "approve" } }), res);
    expect(res.statusCode).toBe(409);
    expect(db._updatedValues).toHaveLength(0);
  });

  it("approves a sourced person", async () => {
    const db = makeDb({
      selectRows: [[{ id: 3, status: "found", email: "c@uni.example", sourceUrl: "https://uni.example/staff" }]],
      updateRows: [{ id: 3, status: "approved" }],
    });
    mockRequireOwner.mockResolvedValue({ user: {}, db });
    const res = makeRes();
    await handler(makeReq({ action: "person-decide", method: "POST", body: { id: 3, decision: "approve" } }), res);
    expect(res.statusCode).toBe(200);
    expect(db._updatedValues[0].status).toBe("approved");
  });
});

// ── linkedin scheduling ──────────────────────────────────────────────────────

describe("POST /api/owner/growth?action=draft-schedule", () => {
  it("rejects a non-linkedin draft", async () => {
    const db = makeDb({ selectRows: [[{ id: 1, kind: "email" }]] });
    mockRequireOwner.mockResolvedValue({ user: {}, db });
    const res = makeRes();
    await handler(
      makeReq({ action: "draft-schedule", method: "POST", body: { id: 1, scheduledFor: "2026-09-01T09:00:00Z" } }),
      res
    );
    expect(res.statusCode).toBe(409);
    expect(db._updatedValues).toHaveLength(0);
  });

  it("refuses to reschedule an already-published post", async () => {
    const db = makeDb({ selectRows: [[{ id: 2, kind: "linkedin", status: "approved", publishedAt: new Date() }]] });
    mockRequireOwner.mockResolvedValue({ user: {}, db });
    const res = makeRes();
    await handler(
      makeReq({ action: "draft-schedule", method: "POST", body: { id: 2, scheduledFor: "2026-09-01T09:00:00Z" } }),
      res
    );
    expect(res.statusCode).toBe(409);
    expect(db._updatedValues).toHaveLength(0);
  });

  it("rejects an unparseable date rather than storing null silently", async () => {
    const res = makeRes();
    await handler(makeReq({ action: "draft-schedule", method: "POST", body: { id: 3, scheduledFor: "soon" } }), res);
    expect(res.statusCode).toBe(400);
  });

  it("stores the schedule but never a publish state — publishing is local-only", async () => {
    const db = makeDb({
      selectRows: [[{ id: 4, kind: "linkedin", status: "approved", publishedAt: null }]],
      updateRows: [{ id: 4, scheduledFor: "2026-09-01T09:00:00.000Z" }],
    });
    mockRequireOwner.mockResolvedValue({ user: {}, db });
    const res = makeRes();
    await handler(
      makeReq({ action: "draft-schedule", method: "POST", body: { id: 4, scheduledFor: "2026-09-01T09:00:00Z" } }),
      res
    );
    expect(res.statusCode).toBe(200);
    expect(db._updatedValues[0]).toEqual({ scheduledFor: new Date("2026-09-01T09:00:00Z") });
    expect(db._updatedValues[0]).not.toHaveProperty("publishedAt");
    expect(db._updatedValues[0]).not.toHaveProperty("externalId");
  });

  it("clears the schedule when scheduledFor is omitted", async () => {
    const db = makeDb({
      selectRows: [[{ id: 5, kind: "linkedin", status: "approved", publishedAt: null }]],
      updateRows: [{ id: 5, scheduledFor: null }],
    });
    mockRequireOwner.mockResolvedValue({ user: {}, db });
    const res = makeRes();
    await handler(makeReq({ action: "draft-schedule", method: "POST", body: { id: 5 } }), res);
    expect(res.statusCode).toBe(200);
    expect(db._updatedValues[0].scheduledFor).toBeNull();
  });
});

describe("GET /api/owner/growth?action=drafts", () => {
  const rows = [
    { id: 1, kind: "linkedin", status: "approved", publishedAt: null, subject: "Hook", body: "Body" },
    { id: 2, kind: "linkedin", status: "proposed", publishedAt: null, subject: "Hook", body: "Body" },
    { id: 3, kind: "linkedin", status: "approved", publishedAt: new Date(), subject: "Hook", body: "Body" },
    { id: 4, kind: "email", status: "approved", publishedAt: null, subject: "Hook", body: "Body" },
  ];

  async function listDrafts() {
    const db = makeDb({ selectRows: [rows] });
    mockRequireOwner.mockResolvedValue({ user: {}, db });
    const res = makeRes();
    await handler(makeReq({ action: "drafts", method: "GET" }), res);
    expect(res.statusCode).toBe(200);
    return Object.fromEntries(res.body.drafts.map((d) => [d.id, d]));
  }

  it("gives an approved, unpublished LinkedIn post its composer link", async () => {
    const byId = await listDrafts();
    expect(byId[1].composeUrl).toContain("linkedin.com/feed/?shareActive=true");
    expect(byId[1].composeUrl).toContain(encodeURIComponent("Hook"));
  });

  // A proposed draft that arrived already navigable would make the approval
  // gate cosmetic — the same reason draft-decide only mints a URL on approval.
  it("never hands a composer link to a draft nobody approved", async () => {
    const byId = await listDrafts();
    expect(byId[2].composeUrl).toBeUndefined();
  });

  it("stops offering the link once the post is published", async () => {
    const byId = await listDrafts();
    expect(byId[3].composeUrl).toBeUndefined();
  });

  it("leaves non-LinkedIn drafts alone", async () => {
    const byId = await listDrafts();
    expect(byId[4].composeUrl).toBeUndefined();
  });
});

// ── manual publish bookkeeping ───────────────────────────────────────────────
// scripts/social.mjs cannot reach a Company Page (Community Management API
// needs a registered company), so page posts are pasted into LinkedIn's
// composer by hand and published_at has to be recorded here instead.

describe("POST /api/owner/growth?action=draft-published", () => {
  it("rejects a non-linkedin draft", async () => {
    const db = makeDb({ selectRows: [[{ id: 1, kind: "email", status: "approved" }]] });
    mockRequireOwner.mockResolvedValue({ user: {}, db });
    const res = makeRes();
    await handler(makeReq({ action: "draft-published", method: "POST", body: { id: 1 } }), res);
    expect(res.statusCode).toBe(409);
    expect(db._updatedValues).toHaveLength(0);
  });

  it("refuses a draft that was never approved — approval stays the gate", async () => {
    const db = makeDb({ selectRows: [[{ id: 2, kind: "linkedin", status: "proposed", publishedAt: null }]] });
    mockRequireOwner.mockResolvedValue({ user: {}, db });
    const res = makeRes();
    await handler(makeReq({ action: "draft-published", method: "POST", body: { id: 2 } }), res);
    expect(res.statusCode).toBe(409);
    expect(db._updatedValues).toHaveLength(0);
  });

  it("refuses to publish twice", async () => {
    const db = makeDb({ selectRows: [[{ id: 3, kind: "linkedin", status: "approved", publishedAt: new Date() }]] });
    mockRequireOwner.mockResolvedValue({ user: {}, db });
    const res = makeRes();
    await handler(makeReq({ action: "draft-published", method: "POST", body: { id: 3 } }), res);
    expect(res.statusCode).toBe(409);
    expect(db._updatedValues).toHaveLength(0);
  });

  it("stamps published_at and clears any stale publish error", async () => {
    const db = makeDb({
      selectRows: [[{ id: 4, kind: "linkedin", status: "approved", publishedAt: null }]],
      updateRows: [{ id: 4 }],
    });
    mockRequireOwner.mockResolvedValue({ user: {}, db });
    const res = makeRes();
    await handler(makeReq({ action: "draft-published", method: "POST", body: { id: 4 } }), res);
    expect(res.statusCode).toBe(200);
    expect(db._updatedValues[0].publishedAt).toBeInstanceOf(Date);
    expect(db._updatedValues[0].externalId).toBeNull();
    expect(db._updatedValues[0].publishError).toBeNull();
  });

  it("stores a supplied post URL so a manual publish is traceable", async () => {
    const db = makeDb({
      selectRows: [[{ id: 5, kind: "linkedin", status: "approved", publishedAt: null }]],
      updateRows: [{ id: 5 }],
    });
    mockRequireOwner.mockResolvedValue({ user: {}, db });
    const res = makeRes();
    await handler(
      makeReq({
        action: "draft-published",
        method: "POST",
        body: { id: 5, externalId: "https://www.linkedin.com/feed/update/urn:li:share:1/" },
      }),
      res
    );
    expect(res.statusCode).toBe(200);
    expect(db._updatedValues[0].externalId).toBe("https://www.linkedin.com/feed/update/urn:li:share:1/");
  });

  // The button hides the post from the queue, so a mis-click must be
  // recoverable without a database session.
  it("undoes a mis-click by clearing published_at", async () => {
    const db = makeDb({
      selectRows: [[{ id: 6, kind: "linkedin", status: "approved", publishedAt: new Date() }]],
      updateRows: [{ id: 6 }],
    });
    mockRequireOwner.mockResolvedValue({ user: {}, db });
    const res = makeRes();
    await handler(makeReq({ action: "draft-published", method: "POST", body: { id: 6, published: false } }), res);
    expect(res.statusCode).toBe(200);
    expect(db._updatedValues[0].publishedAt).toBeNull();
    expect(db._updatedValues[0].externalId).toBeNull();
  });

  it("refuses to undo a post that was never published", async () => {
    const db = makeDb({ selectRows: [[{ id: 7, kind: "linkedin", status: "approved", publishedAt: null }]] });
    mockRequireOwner.mockResolvedValue({ user: {}, db });
    const res = makeRes();
    await handler(makeReq({ action: "draft-published", method: "POST", body: { id: 7, published: false } }), res);
    expect(res.statusCode).toBe(409);
    expect(db._updatedValues).toHaveLength(0);
  });

  it("rejects a non-boolean published flag rather than coercing it", async () => {
    const res = makeRes();
    await handler(makeReq({ action: "draft-published", method: "POST", body: { id: 8, published: "yes" } }), res);
    expect(res.statusCode).toBe(400);
  });

  it("rejects an oversized externalId", async () => {
    const res = makeRes();
    await handler(
      makeReq({ action: "draft-published", method: "POST", body: { id: 9, externalId: "x".repeat(501) } }),
      res
    );
    expect(res.statusCode).toBe(400);
  });
});

describe("new owner actions — gate and input validation", () => {
  it.each([
    ["people", "GET"],
    ["person-decide", "POST"],
    ["draft-schedule", "POST"],
    ["draft-published", "POST"],
  ])("%s never touches the DB when requireOwner denies", async (action, method) => {
    mockRequireOwner.mockResolvedValue(null);
    const res = makeRes();
    await handler(makeReq({ action, method, body: { id: 1, decision: "approve" } }), res);
    expect(mockGetDb).not.toHaveBeenCalled();
  });

  it("404s for an unknown person", async () => {
    const db = makeDb({ selectRows: [[]] });
    mockRequireOwner.mockResolvedValue({ user: {}, db });
    const res = makeRes();
    await handler(makeReq({ action: "person-decide", method: "POST", body: { id: 999, decision: "approve" } }), res);
    expect(res.statusCode).toBe(404);
    expect(db._updatedValues).toHaveLength(0);
  });

  it("404s for an unknown draft", async () => {
    const db = makeDb({ selectRows: [[]] });
    mockRequireOwner.mockResolvedValue({ user: {}, db });
    const res = makeRes();
    await handler(makeReq({ action: "draft-schedule", method: "POST", body: { id: 999 } }), res);
    expect(res.statusCode).toBe(404);
    expect(db._updatedValues).toHaveLength(0);
  });

  it.each([
    ["person-decide", { id: 1.5, decision: "approve" }],
    ["person-decide", { id: "abc", decision: "approve" }],
    ["draft-schedule", { id: 1.5 }],
    ["draft-schedule", {}],
  ])("%s 400s on a malformed id", async (action, body) => {
    const res = makeRes();
    await handler(makeReq({ action, method: "POST", body }), res);
    expect(res.statusCode).toBe(400);
  });

  it("rejecting an unsourced person is allowed — the source gate only guards approval", async () => {
    const db = makeDb({
      selectRows: [[{ id: 7, status: "found", email: "x@untrusted.example", sourceUrl: null }]],
      updateRows: [{ id: 7, status: "rejected" }],
    });
    mockRequireOwner.mockResolvedValue({ user: {}, db });
    const res = makeRes();
    await handler(makeReq({ action: "person-decide", method: "POST", body: { id: 7, decision: "reject" } }), res);
    expect(res.statusCode).toBe(200);
    expect(db._updatedValues[0].status).toBe("rejected");
  });

  it("refuses to schedule a draft that is not approved yet", async () => {
    const db = makeDb({ selectRows: [[{ id: 8, kind: "linkedin", status: "proposed", publishedAt: null }]] });
    mockRequireOwner.mockResolvedValue({ user: {}, db });
    const res = makeRes();
    await handler(
      makeReq({ action: "draft-schedule", method: "POST", body: { id: 8, scheduledFor: "2026-09-01T09:00:00Z" } }),
      res
    );
    expect(res.statusCode).toBe(409);
    expect(db._updatedValues).toHaveLength(0);
  });

  it("reports truncation so a dropped tail can't read as 'that's everyone'", async () => {
    const db = makeDb({ selectRows: [[{ id: 1 }, { id: 2 }]] });
    mockRequireOwner.mockResolvedValue({ user: {}, db });
    const res = makeRes();
    await handler(makeReq({ action: "people" }), res);
    // Two rows against the 500 default is not a full page, so this must be false
    // rather than absent — an undefined flag reads as "not truncated" by accident.
    expect(res.body.truncated).toBe(false);
  });
});

describe("linkedinComposeUrl", () => {
  it("returns null for empty text so the UI opens nothing", () => {
    expect(linkedinComposeUrl("")).toBeNull();
    expect(linkedinComposeUrl(null)).toBeNull();
  });

  it("percent-encodes newlines and specials", () => {
    expect(linkedinComposeUrl("a&b\nc")).toBe("https://www.linkedin.com/feed/?shareActive=true&text=a%26b%0Ac");
  });
});

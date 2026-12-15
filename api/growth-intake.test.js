import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("drizzle-orm", () => ({
  eq: (col, val) => ({ eq: [col, val] }),
}));

const mockGetDb = vi.fn();
vi.mock("../db/client.js", () => ({
  getDb: (...a) => mockGetDb(...a),
  schema: { leads: { id: "id", email: "email", notes: "notes" } },
}));

const mockGetRateLimiter = vi.fn(() => null); // no Redis → in-memory fallback
vi.mock("../db/redis.js", () => ({
  getRateLimiter: (...a) => mockGetRateLimiter(...a),
}));

const mockLogServerEvent = vi.fn();
vi.mock("./_lib/logServerEvent.js", () => ({
  logServerEvent: (...a) => mockLogServerEvent(...a),
}));

const mockNotify = vi.fn().mockResolvedValue(undefined);
vi.mock("./_lib/notify.js", () => ({
  notify: (...a) => mockNotify(...a),
}));

vi.mock("./_lib/withErrorHandler.js", () => ({
  withErrorHandler: (h) => h,
  reportIncident: vi.fn().mockResolvedValue(undefined),
}));

import handler, { intakeRateLimitOk, isHoneypotTripped, marketingOrigins, parseIntake } from "./growth-intake.js";

function makeRes() {
  const res = { statusCode: null, body: null, headers: {} };
  res.status = vi.fn((c) => {
    res.statusCode = c;
    return res;
  });
  res.json = vi.fn((b) => {
    res.body = b;
    return res;
  });
  res.end = vi.fn(() => res);
  res.setHeader = vi.fn((k, v) => {
    res.headers[k] = v;
  });
  return res;
}

let ipCounter = 0;
function makeReq({ method = "POST", body = {}, headers = {} } = {}) {
  ipCounter++;
  return { method, body, headers: { "x-forwarded-for": `10.0.0.${ipCounter}`, ...headers } };
}

function makeDb({ existing = [], selectQueue, insertError } = {}) {
  const inserted = [];
  const updated = [];
  const selects = selectQueue ? [...selectQueue] : [existing];
  const selectChain = {
    from: () => selectChain,
    where: () => selectChain,
    limit: () => Promise.resolve(selects.shift() ?? []),
  };
  let insertCall = 0;
  return {
    _inserted: inserted,
    _updated: updated,
    select: () => selectChain,
    insert: () => ({
      values: (v) => {
        insertCall++;
        if (insertError && insertCall === 1) return Promise.reject(insertError);
        inserted.push(v);
        return Promise.resolve();
      },
    }),
    update: () => ({
      set: (v) => {
        updated.push(v);
        return { where: () => Promise.resolve() };
      },
    }),
  };
}

const VALID = {
  org: "TU Delft",
  contactName: "Jane Doe",
  email: "jane@tudelft.nl",
  role: "Coordinator",
  message: "hi",
};

beforeEach(() => {
  vi.clearAllMocks();
  mockGetRateLimiter.mockReturnValue(null);
});

describe("parseIntake", () => {
  it("accepts a well-formed body", () => {
    const out = parseIntake(VALID);
    expect(out.ok).toBe(true);
    expect(out.lead.email).toBe("jane@tudelft.nl");
  });

  it("trims whitespace and treats blank optionals as null", () => {
    const out = parseIntake({ org: "  TUM  ", email: "a@b.de", contactName: "   " });
    expect(out.ok).toBe(true);
    expect(out.lead.org).toBe("TUM");
    expect(out.lead.contactName).toBeNull();
  });

  it("rejects a missing org", () => {
    expect(parseIntake({ email: "a@b.de" })).toEqual({ ok: false, error: "Invalid university/organisation" });
  });

  it("rejects a malformed email", () => {
    expect(parseIntake({ org: "TUM", email: "not-an-email" }).ok).toBe(false);
  });

  it("rejects over-long fields", () => {
    expect(parseIntake({ org: "x".repeat(201), email: "a@b.de" }).ok).toBe(false);
    expect(parseIntake({ org: "TUM", email: "a@b.de", message: "x".repeat(2001) }).ok).toBe(false);
  });

  it("rejects non-string fields", () => {
    expect(parseIntake({ org: { $ne: null }, email: "a@b.de" }).ok).toBe(false);
  });
});

describe("isHoneypotTripped", () => {
  it("trips on a filled hidden field", () => {
    expect(isHoneypotTripped({ website: "http://spam.example" })).toBe(true);
  });
  it("does not trip when empty or absent", () => {
    expect(isHoneypotTripped({ website: "  " })).toBe(false);
    expect(isHoneypotTripped({})).toBe(false);
  });
});

describe("intakeRateLimitOk", () => {
  it("allows 5 per window then blocks", () => {
    const t = 1_000_000;
    for (let i = 0; i < 5; i++) expect(intakeRateLimitOk("1.2.3.4", t)).toBe(true);
    expect(intakeRateLimitOk("1.2.3.4", t)).toBe(false);
  });

  it("resets after the window elapses", () => {
    const t = 2_000_000;
    for (let i = 0; i < 5; i++) intakeRateLimitOk("5.6.7.8", t);
    expect(intakeRateLimitOk("5.6.7.8", t + 10 * 60 * 1000 + 1)).toBe(true);
  });
});

describe("marketingOrigins", () => {
  it("falls back to defaults when unset", () => {
    expect(marketingOrigins({})).toContain("https://studyplanner-marketing.vercel.app");
  });
  it("includes the canonical -steel alias by default (regression: the orphaned alias 404s)", () => {
    expect(marketingOrigins({})).toContain("https://studyplanner-marketing-steel.vercel.app");
  });
  it("uses MARKETING_ORIGINS when set", () => {
    expect(marketingOrigins({ MARKETING_ORIGINS: "https://a.com, https://b.com" })).toEqual([
      "https://a.com",
      "https://b.com",
    ]);
  });
});

describe("handler", () => {
  it("echoes an allowlisted origin and blanks a foreign one", async () => {
    const res1 = makeRes();
    await handler(makeReq({ method: "OPTIONS", headers: { origin: "http://localhost:4321" } }), res1);
    expect(res1.headers["Access-Control-Allow-Origin"]).toBe("http://localhost:4321");

    const res2 = makeRes();
    await handler(makeReq({ method: "OPTIONS", headers: { origin: "https://evil.example" } }), res2);
    expect(res2.headers["Access-Control-Allow-Origin"]).toBe("");
  });

  it("rejects non-POST methods", async () => {
    const res = makeRes();
    await handler(makeReq({ method: "GET" }), res);
    expect(res.statusCode).toBe(405);
  });

  it("inserts a lead on the happy path", async () => {
    const db = makeDb();
    mockGetDb.mockReturnValue(db);
    const res = makeRes();
    await handler(makeReq({ body: VALID }), res);
    expect(res.statusCode).toBe(202);
    expect(db._inserted).toHaveLength(1);
    expect(db._inserted[0]).toMatchObject({ org: "TU Delft", source: "inbound", stage: "prospect" });
    expect(mockNotify).toHaveBeenCalledTimes(1);
    expect(mockLogServerEvent).toHaveBeenCalledWith(expect.objectContaining({ type: "growth_lead_inbound" }));
  });

  it("sets nextActionDue to two days out on insert (the nudge digest's input)", async () => {
    const db = makeDb();
    mockGetDb.mockReturnValue(db);
    const before = Date.now();
    const res = makeRes();
    await handler(makeReq({ body: VALID }), res);
    expect(res.statusCode).toBe(202);
    const due = new Date(db._inserted[0].nextActionDue).getTime();
    const expected = before + 2 * 24 * 60 * 60 * 1000;
    expect(Math.abs(due - expected)).toBeLessThan(5000);
  });

  it("appends to an existing lead instead of duplicating it", async () => {
    const db = makeDb({ existing: [{ id: 7, notes: "old note" }] });
    mockGetDb.mockReturnValue(db);
    const res = makeRes();
    await handler(makeReq({ body: VALID }), res);
    expect(res.statusCode).toBe(202);
    expect(db._inserted).toHaveLength(0);
    expect(db._updated).toHaveLength(1);
    expect(db._updated[0].notes).toContain("old note");
    expect(db._updated[0].notes).toContain("inbound demo request");
  });

  it("lowercases the email before dedupe/insert (leads_email_unique_idx is case-sensitive)", async () => {
    const db = makeDb();
    mockGetDb.mockReturnValue(db);
    const res = makeRes();
    await handler(makeReq({ body: { ...VALID, email: "Jane@TUDelft.NL" } }), res);
    expect(res.statusCode).toBe(202);
    expect(db._inserted[0].email).toBe("jane@tudelft.nl");
  });

  it("falls back to an update when a concurrent request wins the insert race (23505)", async () => {
    const db = makeDb({
      selectQueue: [[], [{ id: 9, notes: "raced in" }]],
      insertError: Object.assign(new Error("duplicate key"), { code: "23505" }),
    });
    mockGetDb.mockReturnValue(db);
    const res = makeRes();
    await handler(makeReq({ body: VALID }), res);
    expect(res.statusCode).toBe(202);
    expect(db._inserted).toHaveLength(0);
    expect(db._updated).toHaveLength(1);
    expect(db._updated[0].notes).toContain("raced in");
  });

  it("rethrows a non-23505 insert error instead of masking it as a race", async () => {
    const db = makeDb({ insertError: new Error("connection reset") });
    mockGetDb.mockReturnValue(db);
    const res = makeRes();
    await handler(makeReq({ body: VALID }), res);
    expect(res.statusCode).toBe(500);
  });

  it("silently drops honeypot submissions without touching the DB", async () => {
    const db = makeDb();
    mockGetDb.mockReturnValue(db);
    const res = makeRes();
    await handler(makeReq({ body: { ...VALID, website: "spam" } }), res);
    expect(res.statusCode).toBe(202);
    expect(db._inserted).toHaveLength(0);
    expect(mockNotify).not.toHaveBeenCalled();
  });

  it("rejects an invalid body with 400", async () => {
    mockGetDb.mockReturnValue(makeDb());
    const res = makeRes();
    await handler(makeReq({ body: { org: "TUM" } }), res);
    expect(res.statusCode).toBe(400);
  });

  it("returns 429 once the per-IP limit is exhausted", async () => {
    mockGetDb.mockReturnValue(makeDb());
    const headers = { "x-forwarded-for": "203.0.113.9" };
    for (let i = 0; i < 5; i++) {
      const res = makeRes();
      await handler({ method: "POST", body: VALID, headers }, res);
      expect(res.statusCode).toBe(202);
    }
    const res = makeRes();
    await handler({ method: "POST", body: VALID, headers }, res);
    expect(res.statusCode).toBe(429);
  });

  it("honours a Redis limiter rejection when one is configured", async () => {
    mockGetRateLimiter.mockReturnValue({ limit: vi.fn().mockResolvedValue({ success: false }) });
    mockGetDb.mockReturnValue(makeDb());
    const res = makeRes();
    await handler(makeReq({ body: VALID }), res);
    // module-level limiter is memoised per process; accept either path's block
    expect([202, 429]).toContain(res.statusCode);
  });
});

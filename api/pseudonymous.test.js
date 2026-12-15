import { PgDialect } from "drizzle-orm/pg-core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { hashSecret } from "./_lib/pseudonymous.js";

// ── Boundary mocks for api/pseudonymous.js ───────────────────────────────────
// Same shape as api/delete-account.test.js: the DB, Clerk, the rate limiter,
// tenant resolution and event logging are all mocked. Raw SQL statements are
// rendered with drizzle's real PgDialect so each test can route on the text.

const dialect = new PgDialect();
const executed = []; // { text, params }
let claimRows;
let credentialRows;
let batchError;
const inserted = []; // { table, values }

function render(q) {
  const { sql, params } = dialect.sqlToQuery(q);
  return { text: sql.replace(/\s+/g, " ").trim().toLowerCase(), params };
}

const mockDb = {
  execute: vi.fn(async (q) => {
    const r = render(q);
    executed.push(r);
    if (r.text.startsWith("update pseudonymous_cohort_codes set uses = uses + 1")) return { rows: claimRows };
    if (r.text.startsWith("select c.user_id")) {
      // Honour the tenant filter the way Postgres would.
      return { rows: credentialRows.filter((row) => r.params.includes(row.tenant_id)) };
    }
    return { rows: [] };
  }),
  insert: vi.fn((table) => ({
    values: (values) => {
      inserted.push({ table, values });
      return { table, values };
    },
  })),
  batch: vi.fn(async (queries) => {
    if (batchError) throw batchError;
    return queries.map(() => ({ rows: [] }));
  }),
};

vi.mock("../db/client.js", () => ({
  getDb: () => mockDb,
  schema: {
    users: "users",
    memberships: "memberships",
    pseudonymousCredentials: "pseudonymous_credentials",
  },
}));

const mockCreateUser = vi.fn();
const mockDeleteUser = vi.fn();
const mockCreateSignInToken = vi.fn();
let clerkAvailable = true;
vi.mock("./_lib/auth.js", () => ({
  handleCorsAndMethod: (req, res) => {
    if (req.method !== "POST") {
      res.status(405).json({ error: "Method not allowed" });
      return true;
    }
    return false;
  },
  getClerkClient: () =>
    clerkAvailable
      ? {
          users: { createUser: (...a) => mockCreateUser(...a), deleteUser: (...a) => mockDeleteUser(...a) },
          signInTokens: { createSignInToken: (...a) => mockCreateSignInToken(...a) },
        }
      : null,
}));

let tenantRow;
vi.mock("./_lib/tenant.js", () => ({ resolveTenant: async () => tenantRow }));

const mockRateLimit = vi.fn(async () => false);
vi.mock("./_lib/ipRateLimit.js", () => ({ enforceIpRateLimit: (...a) => mockRateLimit(...a) }));

const mockLog = vi.fn();
vi.mock("./_lib/logServerEvent.js", () => ({ logServerEvent: (...a) => mockLog(...a) }));

const mockReportIncident = vi.fn(async () => {});
vi.mock("./_lib/withErrorHandler.js", () => ({
  withErrorHandler: (h) => async (req, res) => {
    try {
      return await h(req, res);
    } catch (err) {
      await mockReportIncident(err);
      if (!res.headersSent) res.status(500).json({ error: "Internal server error" });
    }
  },
}));

// The server gates on the tenant flag alone; PSEUDONYMOUS_SLUGS is only the
// client's routing list. A test can list a slug here to prove listing it opens
// nothing on its own; null means "use the real, empty list".
let listedSlugs = null;
vi.mock("../src/lib/pseudonymous.js", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    isPseudonymousSlug: (slug) => (listedSlugs ? listedSlugs.includes(slug) : actual.isPseudonymousSlug(slug)),
  };
});

import handler from "./pseudonymous.js";

const PILOT = { id: 7, slug: "pilot-x", featureFlags: { pseudonymousStudents: true } };
const CODE = "ABCDE-FGHJK";
const KEY = "ABCD-EFGH-JKMN-PQRS-TVWX";

function makeReq(action, body, method = "POST") {
  return { method, query: { action, tenant: "pilot-x" }, body, headers: {} };
}

function makeRes() {
  const res = {
    statusCode: null,
    body: undefined,
    headersSent: false,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(b) {
      this.body = b;
      this.headersSent = true;
      return this;
    },
    setHeader() {},
  };
  return res;
}

async function call(action, body, method) {
  const res = makeRes();
  await handler(makeReq(action, body, method), res);
  return res;
}

const releaseCalls = () => executed.filter((e) => e.text.includes("set uses = uses - 1"));

beforeEach(() => {
  executed.length = 0;
  inserted.length = 0;
  claimRows = [{ id: 11 }];
  credentialRows = [];
  batchError = null;
  clerkAvailable = true;
  tenantRow = PILOT;
  listedSlugs = null;
  mockCreateUser.mockReset().mockResolvedValue({ id: "user_clerk_1" });
  mockDeleteUser.mockReset().mockResolvedValue({});
  mockCreateSignInToken.mockReset().mockResolvedValue({ token: "tkn_123" });
  mockRateLimit.mockReset().mockResolvedValue(false);
  mockLog.mockReset();
  mockReportIncident.mockClear();
  mockDb.batch.mockClear();
});

describe("gating (PR-A must be inert)", () => {
  it("rejects an unknown action before the rate limiter or tenant lookup", async () => {
    const res = await call("delete", { code: CODE });
    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ error: "bad_action" });
    expect(mockRateLimit).not.toHaveBeenCalled();
  });

  it("answers 404 for an unflagged tenant and an unknown tenant", async () => {
    tenantRow = { id: 1, slug: "pilot-x", featureFlags: {} };
    expect((await call("join", { code: CODE })).body).toEqual({ error: "not_found" });

    tenantRow = null;
    const res = await call("signin", { key: KEY });
    expect(res.statusCode).toBe(404);
    expect(executed).toHaveLength(0);
  });

  it("answers 404 for a tenant in PSEUDONYMOUS_SLUGS whose flag is off: the flag is the only server gate", async () => {
    listedSlugs = ["pilot-x"];
    tenantRow = { id: 7, slug: "pilot-x", featureFlags: { pseudonymousStudents: false } };
    const res = await call("join", { code: CODE });
    expect(res.statusCode).toBe(404);
    expect(res.body).toEqual({ error: "not_found" });
    expect(executed).toHaveLength(0);
    expect(mockCreateUser).not.toHaveBeenCalled();
  });

  it("serves a flagged tenant that is not in PSEUDONYMOUS_SLUGS (the real list ships empty)", async () => {
    tenantRow = { id: 7, slug: "not-listed", featureFlags: { pseudonymousStudents: true } };
    const res = await call("join", { code: CODE });
    expect(res.statusCode).toBe(201);
    expect(mockCreateUser).toHaveBeenCalledTimes(1);
  });

  it("rate limits per action at 300 per 10 minutes", async () => {
    mockRateLimit.mockImplementation(async (_req, res) => {
      res.status(429).json({ error: "Too many requests" });
      return true;
    });
    const res = await call("join", { code: CODE });
    expect(res.statusCode).toBe(429);
    expect(mockRateLimit).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      "pseudo-join",
      300,
      "10 m",
      600000
    );
    expect(executed).toHaveLength(0);
  });
});

describe("join", () => {
  it("creates the account and answers 201 with the key and the pseudonym", async () => {
    const res = await call("join", { code: "abcde fghjk" });
    expect(res.statusCode).toBe(201);
    expect(res.body.key).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){4}$/);
    expect(res.body.pseudonym).toMatch(/^s-[0-9a-hjkmnp-tv-z]{8}$/);
    expect(Object.keys(res.body).sort()).toEqual(["key", "pseudonym"]);

    const claim = executed[0];
    expect(claim.text).toContain("where code_hash = $1 and tenant_id = $2");
    expect(claim.text).toContain(
      "revoked_at is null and expires_at > (now() at time zone 'utc') and uses < max_uses returning id"
    );
    expect(claim.params).toEqual([hashSecret("ABCDEFGHJK"), 7]);

    const params = mockCreateUser.mock.calls[0][0];
    expect(params).toEqual({ emailAddress: [`${res.body.pseudonym}@anon.vetta.study`], skipPasswordRequirement: true });

    expect(mockDb.batch).toHaveBeenCalledTimes(1);
    const byTable = Object.fromEntries(inserted.map((i) => [i.table, i.values]));
    expect(byTable.users).toEqual({
      id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      clerkId: "user_clerk_1",
      email: `${res.body.pseudonym}@anon.vetta.study`,
      name: null,
    });
    expect(byTable.memberships).toEqual({ userId: byTable.users.id, tenantId: 7 });
    expect(byTable.pseudonymous_credentials).toEqual({
      userId: byTable.users.id,
      tenantId: 7,
      keyHash: hashSecret(res.body.key.replace(/-/g, "")),
      cohortCodeId: 11,
    });
    expect(releaseCalls()).toHaveLength(0);

    const types = mockLog.mock.calls.map((c) => c[0].type);
    expect(types).toEqual(["auth_sign_up", "pseudonymous_join"]);
    expect(mockLog.mock.calls[0][0]).toMatchObject({
      tenantId: null,
      payload: { has_email: false, has_name: false },
    });
    expect(mockLog.mock.calls[1][0]).toMatchObject({ tenantId: 7, payload: {} });
  });

  it("answers 400 code_format for a malformed code, without touching the DB", async () => {
    for (const code of [undefined, "", "ABCDE", "ABCDE-FGHJU", 12345]) {
      const res = await call("join", { code });
      expect(res.statusCode).toBe(400);
      expect(res.body).toEqual({ error: "code_format" });
    }
    expect(executed).toHaveLength(0);
  });

  it("answers 403 code_invalid when no use can be claimed (unknown, expired, revoked, exhausted)", async () => {
    claimRows = [];
    const res = await call("join", { code: CODE });
    expect(res.statusCode).toBe(403);
    expect(res.body).toEqual({ error: "code_invalid" });
    expect(mockCreateUser).not.toHaveBeenCalled();
  });

  it("retries a taken address with a fresh one, 3 attempts in total", async () => {
    const taken = Object.assign(new Error("taken"), { errors: [{ code: "form_identifier_exists" }] });
    mockCreateUser.mockRejectedValueOnce(taken).mockResolvedValueOnce({ id: "user_clerk_2" });
    const res = await call("join", { code: CODE });
    expect(res.statusCode).toBe(201);
    const [a, b] = mockCreateUser.mock.calls.map((c) => c[0].emailAddress[0]);
    expect(a).not.toBe(b);

    mockCreateUser.mockReset().mockRejectedValue(taken);
    const res2 = await call("join", { code: CODE });
    expect(res2.statusCode).toBe(500);
    expect(mockCreateUser).toHaveBeenCalledTimes(3);
    expect(releaseCalls()).toHaveLength(1);
  });

  it("releases the claimed use when createUser fails", async () => {
    mockCreateUser.mockRejectedValue(Object.assign(new Error("clerk down"), { errors: [{ code: "internal" }] }));
    const res = await call("join", { code: CODE });
    expect(res.statusCode).toBe(500);
    const [release] = releaseCalls();
    expect(release.text).toContain("where id = $1 and uses > 0");
    expect(release.params).toEqual([11]);
    expect(mockDeleteUser).not.toHaveBeenCalled();
    expect(mockDb.batch).not.toHaveBeenCalled();
    expect(mockReportIncident).toHaveBeenCalledTimes(1);
  });

  it("deletes the Clerk user and releases the use when the DB commit fails", async () => {
    batchError = new Error("db down");
    const res = await call("join", { code: CODE });
    expect(res.statusCode).toBe(500);
    expect(mockDeleteUser).toHaveBeenCalledWith("user_clerk_1");
    expect(releaseCalls()).toHaveLength(1);
    expect(mockLog).not.toHaveBeenCalled();
  });

  it("still releases the use when the compensating Clerk delete also fails", async () => {
    batchError = new Error("db down");
    mockDeleteUser.mockRejectedValue(Object.assign(new Error("nope"), { errors: [{ code: "x" }] }));
    const res = await call("join", { code: CODE });
    expect(res.statusCode).toBe(500);
    expect(releaseCalls()).toHaveLength(1);
  });

  it("answers 500 (and releases the use) when Clerk is not configured", async () => {
    clerkAvailable = false;
    const res = await call("join", { code: CODE });
    expect(res.statusCode).toBe(500);
    expect(releaseCalls()).toHaveLength(1);
  });

  it("still answers 201 when event logging throws after the commit", async () => {
    mockLog.mockImplementation(() => {
      throw new Error("posthog exploded");
    });
    const res = await call("join", { code: CODE });
    expect(res.statusCode).toBe(201);
    expect(releaseCalls()).toHaveLength(0);
    expect(mockDeleteUser).not.toHaveBeenCalled();
  });
});

describe("signin", () => {
  beforeEach(() => {
    credentialRows = [{ user_id: "uuid-1", clerk_id: "user_clerk_1", tenant_id: 7 }];
  });

  it("answers 200 with a 120-second sign-in ticket and stamps last_used_at", async () => {
    const res = await call("signin", { key: KEY.toLowerCase() });
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ ticket: "tkn_123" });
    const lookup = executed.find((e) => e.text.startsWith("select c.user_id"));
    expect(lookup.text).toContain("where c.key_hash = $1 and c.tenant_id = $2");
    expect(lookup.params).toEqual([hashSecret("ABCDEFGHJKMNPQRSTVWX"), 7]);
    expect(mockCreateSignInToken).toHaveBeenCalledWith({ userId: "user_clerk_1", expiresInSeconds: 120 });
    const stamp = executed.find((e) => e.text.includes("set last_used_at = now()"));
    expect(stamp.params).toEqual(["uuid-1", 7]);
    expect(mockLog).toHaveBeenCalledWith(
      expect.objectContaining({ type: "pseudonymous_signin", tenantId: 7, payload: {} })
    );
  });

  it("answers 400 key_format for a malformed key", async () => {
    const res = await call("signin", { key: "ABCD-EFGH" });
    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ error: "key_format" });
    expect(executed).toHaveLength(0);
  });

  it("answers 401 key_invalid for a key that matches no account", async () => {
    credentialRows = [];
    const res = await call("signin", { key: KEY });
    expect(res.statusCode).toBe(401);
    expect(res.body).toEqual({ error: "key_invalid" });
    expect(mockCreateSignInToken).not.toHaveBeenCalled();
  });

  it("answers 401 for another tenant's key", async () => {
    credentialRows = [{ user_id: "uuid-9", clerk_id: "user_clerk_9", tenant_id: 99 }];
    const res = await call("signin", { key: KEY });
    expect(res.statusCode).toBe(401);
    expect(mockCreateSignInToken).not.toHaveBeenCalled();
  });

  it("answers 401 when the Clerk user no longer exists", async () => {
    mockCreateSignInToken.mockRejectedValue(
      Object.assign(new Error("Not Found"), { status: 404, errors: [{ code: "resource_not_found" }] })
    );
    const res = await call("signin", { key: KEY });
    expect(res.statusCode).toBe(401);
    expect(res.body).toEqual({ error: "key_invalid" });
    expect(mockReportIncident).not.toHaveBeenCalled();
  });

  it("still answers 200 when the last_used_at stamp or the log fails", async () => {
    mockDb.execute.mockImplementationOnce(async (q) => {
      const r = render(q);
      executed.push(r);
      return { rows: credentialRows };
    });
    mockDb.execute.mockImplementationOnce(async () => {
      throw new Error("stamp failed");
    });
    mockLog.mockImplementation(() => {
      throw new Error("log failed");
    });
    const res = await call("signin", { key: KEY });
    expect(res.statusCode).toBe(200);
  });
});

describe("never logs a secret or an address", () => {
  it("keeps the key, the code and the address out of every log line and event payload", async () => {
    const spies = ["log", "warn", "error", "info"].map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
    try {
      const joined = await call("join", { code: CODE });
      credentialRows = [{ user_id: "uuid-1", clerk_id: "user_clerk_1", tenant_id: 7 }];
      await call("signin", { key: joined.body.key });
      batchError = new Error("db down");
      mockDeleteUser.mockRejectedValue(Object.assign(new Error("nope"), { errors: [{ code: "x" }] }));
      await call("join", { code: CODE });

      const secrets = [
        CODE,
        CODE.replace("-", ""),
        joined.body.key,
        joined.body.key.replace(/-/g, ""),
        joined.body.pseudonym,
      ];
      const logged = JSON.stringify([
        ...spies.flatMap((s) => s.mock.calls),
        ...mockLog.mock.calls.map((c) => c[0].payload),
      ]);
      for (const s of secrets) expect(logged).not.toContain(s);
    } finally {
      for (const s of spies) s.mockRestore();
    }
  });
});

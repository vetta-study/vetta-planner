// Router for university login (spec §8.1, §12.2 "Router" and "Tenant isolation").
// Real modules end to end — router, providers, transactions, SAML validation
// (node-saml), identity resolution — over an in-memory fake of the SSO SQL and
// an in-process fixture IdP. Mocked: the DB client, Clerk, tenant lookup, the
// rate limiter, event logging and the Clerk session check.

import { inflateRawSync } from "node:zlib";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeFakeDb, providerFixture } from "../_lib/sso/testing/fakeDb.js";
import { makeKeyPair, makeSamlResponse } from "../_lib/sso/testing/fixtureIdp.js";

let db;
vi.mock("../../db/client.js", () => ({ getDb: () => db, schema: {} }));

const mockVerifiedEmail = vi.fn();
const mockVerifiedEmails = vi.fn();
vi.mock("../_lib/clerkVerifiedEmail.js", () => {
  class OwnerAuthUnavailableError extends Error {}
  return {
    getVerifiedClerkEmail: (...a) => mockVerifiedEmail(...a),
    getVerifiedClerkEmails: (...a) => mockVerifiedEmails(...a),
    getClerkClient: () => null,
    OwnerAuthUnavailableError,
  };
});

let clerk;
const mockSession = vi.fn();
const mockEnsureMembership = vi.fn();
vi.mock("../_lib/auth.js", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    getClerkClient: () => clerk,
    verifyClerkSession: (...a) => mockSession(...a),
    resolveUserByClerkId: async (_db, clerkId) => db.state.users.find((u) => u.clerk_id === clerkId) ?? null,
    ensureMembership: (...a) => mockEnsureMembership(...a),
  };
});

const tenants = {
  tum: { id: 3, slug: "tum", featureFlags: {} },
  other: { id: 4, slug: "other", featureFlags: {} },
  ide: { id: 5, slug: "ide", featureFlags: { pseudonymousStudents: true } },
};
vi.mock("../_lib/tenant.js", () => ({
  resolveTenant: async (req) => tenants[req.query?.tenant ?? req.body?.tenant] ?? null,
  getTenant: async (slug) => tenants[slug] ?? null,
}));

const mockRateLimit = vi.fn(async () => false);
vi.mock("../_lib/ipRateLimit.js", () => ({ enforceIpRateLimit: (...a) => mockRateLimit(...a) }));

const mockLog = vi.fn();
vi.mock("../_lib/logServerEvent.js", () => ({ logServerEvent: (...a) => mockLog(...a) }));

const mockReportIncident = vi.fn(async () => {});
vi.mock("../_lib/withErrorHandler.js", () => ({
  reportIncident: (...a) => mockReportIncident(...a),
  withErrorHandler: (h) => async (req, res) => {
    try {
      return await h(req, res);
    } catch (err) {
      res.status(500).json({ error: "Internal server error", message: err.message });
    }
  },
}));

import handler from "./[action].js";

const IDP = "https://idp.fixture.example.test/idp/shibboleth";
const ACS = "https://www.vetta.study/api/sso/acs";
const SP_ENTITY = "https://www.vetta.study/sso/test";

let idpKeys;
let spKeys;
let savedEnv;

beforeAll(() => {
  idpKeys = makeKeyPair("router-idp");
  spKeys = makeKeyPair("router-sp");
});

function provider(over = {}) {
  return providerFixture({
    idp_entity_id: IDP,
    idp_metadata: {
      ssoUrl: "https://idp.fixture.example.test/idp/profile/SAML2/Redirect/SSO",
      signingCerts: [idpKeys.certBase64],
      scopes: ["tum.de", "mytum.de"],
      wantAuthnRequestsSigned: true,
    },
    ...over,
  });
}

beforeEach(() => {
  savedEnv = { ...process.env };
  process.env.VERCEL_ENV = "preview";
  process.env.SSO_SUBJECT_KEY_V1 = "router-test-hmac-key";
  process.env.SSO_SP_TEST_KEY = spKeys.privateKeyPem;
  db = makeFakeDb();
  db.state.tenants.push(tenants.tum, tenants.other, tenants.ide);
  mockRateLimit.mockClear();
  mockLog.mockClear();
  mockReportIncident.mockClear();
  mockSession.mockReset();
  mockEnsureMembership.mockReset();
  mockVerifiedEmail.mockReset();
  // By default the account's only verified address is its primary one.
  mockVerifiedEmails.mockReset();
  mockVerifiedEmails.mockImplementation(async (id) => {
    const e = await mockVerifiedEmail(id);
    return e ? [e] : [];
  });
  let n = 0;
  clerk = {
    users: {
      createUser: vi.fn(async () => ({ id: `user_new_${++n}` })),
      deleteUser: vi.fn(async () => ({})),
    },
    signInTokens: { createSignInToken: vi.fn(async () => ({ token: "ticket-abc" })) },
  };
});

afterEach(() => {
  process.env = savedEnv;
});

// ── request / response doubles ───────────────────────────────────────────────

function makeRes() {
  const res = {
    statusCode: null,
    headers: {},
    body: undefined,
    headersSent: false,
    setHeader(k, v) {
      this.headers[k.toLowerCase()] = v;
    },
    getHeader(k) {
      return this.headers[k.toLowerCase()];
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(b) {
      this.body = b;
      this.headersSent = true;
      return this;
    },
    end() {
      this.headersSent = true;
      return this;
    },
  };
  return res;
}

async function call(action, { method = "GET", query = {}, headers = {}, body } = {}) {
  const req = {
    method,
    url: `/api/sso/${action}`,
    query: { action, ...query },
    headers: { host: "www.vetta.study", ...headers },
    body,
  };
  const res = makeRes();
  await handler(req, res);
  return res;
}

const cookiesOf = (res) => [].concat(res.headers["set-cookie"] ?? []);
function cookieValue(res, name) {
  const c = cookiesOf(res).find((x) => x.startsWith(`${name}=`));
  return c ? c.slice(name.length + 1).split(";")[0] : null;
}
const json = { "content-type": "application/json" };

function samlRequestOf(location) {
  const url = new URL(location);
  return inflateRawSync(Buffer.from(url.searchParams.get("SAMLRequest"), "base64")).toString("utf8");
}

async function startLogin(query = { tenant: "tum", provider: "fixture" }) {
  const res = await call("start", { query });
  expect(res.statusCode).toBe(302);
  const nonce = cookieValue(res, "__Host-vetta_sso");
  const requestId = /ID="([^"]+)"/.exec(samlRequestOf(res.headers.location))[1];
  return { res, nonce, requestId };
}

function postAcs(nonce, b64, extraHeaders = {}) {
  return call("acs", {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      ...(nonce ? { cookie: `__Host-vetta_sso=${nonce}` } : {}),
      ...extraHeaders,
    },
    body: { SAMLResponse: b64, RelayState: "whatever" },
  });
}

function response(requestId, over = {}) {
  return makeSamlResponse({
    issuer: IDP,
    acsUrl: ACS,
    audience: SP_ENTITY,
    inResponseTo: requestId,
    sign: "response",
    idpKeys,
    nameId: "persistent-router-1",
    attributes: { mail: "max@tum.de", scopedAffiliation: "student@tum.de" },
    ...over,
  }).b64;
}

// ── tests ────────────────────────────────────────────────────────────────────

describe("every action: method, CORS, rate limit", () => {
  const table = [
    ["providers", "GET"],
    ["start", "GET"],
    ["acs", "POST"],
    ["redeem", "POST"],
    ["prepare-link", "POST"],
    ["complete-link", "POST"],
    ["create-from-pending", "POST"],
  ];
  for (const [action, method] of table) {
    it(`${action}: wrong method → 405, OPTIONS → 200, rate-limited per action at 300 / 10 m`, async () => {
      const wrong = await call(action, { method: method === "GET" ? "POST" : "GET" });
      expect(wrong.statusCode).toBe(405);
      const pre = await call(action, { method: "OPTIONS", headers: { origin: "http://localhost:5173" } });
      expect(pre.statusCode).toBe(200);
      expect(pre.headers["access-control-allow-origin"]).toBe("http://localhost:5173");
      const evil = await call(action, { method: "OPTIONS", headers: { origin: "https://evil.example" } });
      expect(evil.headers["access-control-allow-origin"]).toBe("");

      mockRateLimit.mockResolvedValueOnce(true);
      const limited = await call(action, { method });
      expect(mockRateLimit).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.anything(),
        `sso-${action}`,
        300,
        "10 m",
        600_000
      );
      expect(limited.statusCode).toBe(null); // the limiter wrote its own 429
    });
  }

  for (const action of ["metadata", "oidc-callback", "__proto__", "constructor", undefined]) {
    it(`unbuilt or unknown action ${String(action)} → 404`, async () => {
      const res = await call(action, { method: "GET" });
      expect(res.statusCode).toBe(404);
      expect(mockRateLimit).not.toHaveBeenCalled();
    });
  }
});

describe("shipped dark: no live provider", () => {
  it("providers answers [] for a known tenant, an unknown tenant and an off provider", async () => {
    db.state.providers.push(provider({ status: "off" }));
    for (const tenant of ["tum", "nope"]) {
      const res = await call("providers", { query: { tenant } });
      expect(res.statusCode).toBe(200);
      expect(res.body).toEqual([]);
    }
  });

  it("start: unknown tenant, tenant without provider and provider off answer the same 404", async () => {
    const a = await call("start", { query: { tenant: "nope", provider: "fixture" } });
    const b = await call("start", { query: { tenant: "tum", provider: "fixture" } });
    db.state.providers.push(provider({ status: "off" }));
    const c = await call("start", { query: { tenant: "tum", provider: "fixture" } });
    for (const r of [a, b, c]) {
      expect(r.statusCode).toBe(404);
      expect(r.body).toEqual({ error: "not_found" });
      expect(cookiesOf(r)).toEqual([]);
    }
    expect(db.state.transactions).toHaveLength(0);
  });

  it("test-IdP guard: a live test IdP is refused in production, offered on a preview", async () => {
    db.state.providers.push(provider({ is_test_idp: true, sp_key: "dfn" }));
    process.env.SSO_SP_DFN_KEY = spKeys.privateKeyPem;
    process.env.CLERK_SECRET_KEY = "sk_test_fixture";
    expect((await call("providers", { query: { tenant: "tum" } })).body).toHaveLength(1);
    // A preview wired to the production Clerk instance never offers a test IdP (CTL-33).
    process.env.CLERK_SECRET_KEY = "sk_live_fixture";
    expect((await call("providers", { query: { tenant: "tum" } })).body).toEqual([]);
    process.env.CLERK_SECRET_KEY = "sk_test_fixture";
    process.env.VERCEL_ENV = "production";
    expect((await call("providers", { query: { tenant: "tum" } })).body).toEqual([]);
    expect((await call("start", { query: { tenant: "tum", provider: "fixture" } })).statusCode).toBe(404);
  });

  it("expired metadata counts as off", async () => {
    db.state.providers.push(provider({ metadata_valid_until: new Date(Date.now() - 1000).toISOString() }));
    expect((await call("providers", { query: { tenant: "tum" } })).body).toEqual([]);
    expect((await call("start", { query: { tenant: "tum", provider: "fixture" } })).statusCode).toBe(404);
  });
});

describe("providers", () => {
  it("returns labels only — no entity ID, metadata or configuration", async () => {
    db.state.providers.push(provider());
    const res = await call("providers", { query: { tenant: "tum" } });
    expect(res.body).toEqual([{ slug: "fixture", label: { en: "TUM ID", de: "TUM-Kennung" } }]);
  });
});

describe("start", () => {
  beforeEach(() => db.state.providers.push(provider()));

  it("stores a login transaction, sets the SameSite=None cookie and redirects with a signed AuthnRequest", async () => {
    const { res, nonce, requestId } = await startLogin();
    const url = new URL(res.headers.location);
    expect(url.origin).toBe("https://idp.fixture.example.test");
    expect(url.searchParams.get("Signature")).toBeTruthy();
    expect(url.searchParams.get("RelayState")).not.toBe(nonce);
    expect(cookiesOf(res)[0]).toMatch(
      /^__Host-vetta_sso=[A-Za-z0-9_-]{43}; Path=\/; Secure; HttpOnly; SameSite=None; Max-Age=600$/
    );
    expect(requestId).toMatch(/^_[0-9a-f]{32}$/);
    expect(db.state.transactions).toEqual([
      expect.objectContaining({
        kind: "login",
        tenant_id: 3,
        provider_id: 11,
        request_id: requestId,
        return_to: "/tum",
      }),
    ]);
  });

  it("return_to keeps only a safe in-tenant path (safeNext), else /<slug>", async () => {
    await startLogin({ tenant: "tum", provider: "fixture", next: "/tum/guide/MW1234" });
    await startLogin({ tenant: "tum", provider: "fixture", next: "https://evil.example/x" });
    await startLogin({ tenant: "tum", provider: "fixture", next: "/other/guide" });
    expect(db.state.transactions.map((t) => t.return_to)).toEqual(["/tum/guide/MW1234", "/tum", "/tum"]);
  });

  it("purges expired transactions first (bounded)", async () => {
    await startLogin();
    expect(db.state.log.some((l) => l.text.startsWith("delete from sso_transactions"))).toBe(true);
  });

  it("link=1 without a matching link_intent cookie goes to the error page, never to the IdP", async () => {
    const res = await call("start", { query: { tenant: "tum", provider: "fixture", link: "1" } });
    expect(res.statusCode).toBe(303);
    expect(res.headers.location).toBe("/tum/sso/complete?error=state_invalid");
  });
});

describe("acs → redeem: email mode end to end", () => {
  beforeEach(() => db.state.providers.push(provider()));

  it("creates the account, hands off through a 2-minute cookie, and redeem mints a 60 s ticket once", async () => {
    const { nonce, requestId } = await startLogin();
    const acs = await postAcs(nonce, response(requestId));
    expect(acs.statusCode).toBe(303);
    expect(acs.headers.location).toBe("/tum/sso/complete");
    expect(cookiesOf(acs)).toContain("__Host-vetta_sso=; Path=/; Secure; HttpOnly; SameSite=None; Max-Age=0");
    const done = cookieValue(acs, "__Host-vetta_sso_done");
    expect(cookiesOf(acs).find((c) => c.startsWith("__Host-vetta_sso_done="))).toContain("SameSite=Lax; Max-Age=120");
    expect(clerk.users.createUser).toHaveBeenCalledWith({
      emailAddress: ["max@tum.de"],
      skipPasswordRequirement: true,
    });
    expect(db.state.memberships).toEqual([expect.objectContaining({ tenant_id: 3, role: "student" })]);

    const redeem = await call("redeem", {
      method: "POST",
      headers: { ...json, cookie: `__Host-vetta_sso_done=${done}` },
    });
    expect(redeem.statusCode).toBe(200);
    expect(redeem.body).toEqual({ status: "ok", ticket: "ticket-abc", next: "/tum" });
    expect(clerk.signInTokens.createSignInToken).toHaveBeenCalledWith({ userId: "user_new_1", expiresInSeconds: 60 });

    const again = await call("redeem", {
      method: "POST",
      headers: { ...json, cookie: `__Host-vetta_sso_done=${done}` },
    });
    expect(again.statusCode).toBe(410);
    expect(again.body).toEqual({ status: "error", error: "state_invalid" });
  });

  it("rollback: an identity re-keyed under a HIGHER configured version is still found by code whose CURRENT is lower", async () => {
    const { subjectHash } = await import("../_lib/sso/subjectHash.js");
    process.env.SSO_SUBJECT_KEY_V2 = "router-test-hmac-key-v2";
    db.state.users.push({ id: "u-v2", clerk_id: "user_v2", email: "max@tum.de", name: null });
    db.state.memberships.push({ user_id: "u-v2", tenant_id: 3, role: "student" });
    db.state.identities.push({
      id: 900,
      tenant_id: 3,
      provider_id: 11,
      user_id: "u-v2",
      subject_hash: subjectHash({
        providerId: 11,
        subjectSource: "persistent-nameid",
        subject: "persistent-router-1",
        version: 2,
      }),
      subject_key_version: 2,
      linked_via: "created",
      affiliations: [],
      last_login_at: null,
    });
    const { nonce, requestId } = await startLogin();
    const acs = await postAcs(nonce, response(requestId));
    expect(acs.headers.location).toBe("/tum/sso/complete");
    expect(cookieValue(acs, "__Host-vetta_sso_done")).toBeTruthy(); // signed in as that identity
    expect(clerk.users.createUser).not.toHaveBeenCalled(); // no second account
    expect(db.state.identities).toHaveLength(1);
    // Never re-keyed DOWNWARD on an instance whose CURRENT is lower: the row stays under V2.
    expect(db.state.identities[0]).toMatchObject({ user_id: "u-v2", subject_key_version: 2 });
    expect(db.state.identities[0].subject_hash).toBe(
      subjectHash({ providerId: 11, subjectSource: "persistent-nameid", subject: "persistent-router-1", version: 2 })
    );
  });

  it("the ACS pending row carries the subject's hash under every configured key version", async () => {
    const { subjectHash } = await import("../_lib/sso/subjectHash.js");
    process.env.SSO_SUBJECT_KEY_V2 = "router-test-hmac-key-v2";
    db.state.providers[0].link_by_email = false;
    db.state.users.push({ id: "pilot-x", clerk_id: "user_px", email: "max@tum.de", name: null });
    const { nonce, requestId } = await startLogin();
    await postAcs(nonce, response(requestId));
    const row = db.state.transactions.find((t) => t.kind === "pending_link");
    const h = (version) =>
      subjectHash({ providerId: 11, subjectSource: "persistent-nameid", subject: "persistent-router-1", version });
    expect(row.pending_subject_hashes).toEqual([h(1), h(2)]);
  });

  it("a second login reuses the identity (no second account)", async () => {
    for (let i = 0; i < 2; i++) {
      const { nonce, requestId } = await startLogin();
      expect((await postAcs(nonce, response(requestId))).headers.location).toBe("/tum/sso/complete");
    }
    expect(clerk.users.createUser).toHaveBeenCalledTimes(1);
    expect(db.state.identities).toHaveLength(1);
  });

  it("replaying the same SAML response with the same cookie is refused (single use)", async () => {
    const { nonce, requestId } = await startLogin();
    const b64 = response(requestId);
    await postAcs(nonce, b64);
    const replay = await postAcs(nonce, b64);
    expect(replay.headers.location).toBe("/tum/sso/complete?error=state_invalid");
    expect(mockLog).toHaveBeenCalledWith(
      expect.objectContaining({ type: "sso_reject", payload: { code: "state_invalid" } })
    );
  });

  it("IdP-initiated / no cookie → state_invalid on the root page; nothing created", async () => {
    const res = await postAcs(null, response("_00000000000000000000000000000000"));
    expect(res.statusCode).toBe(303);
    expect(res.headers.location).toBe("/");
    expect(db.state.users).toHaveLength(0);
  });

  it("a response for another login's request id is refused", async () => {
    const first = await startLogin();
    const second = await startLogin();
    const res = await postAcs(second.nonce, response(first.requestId));
    expect(res.headers.location).toBe("/tum/sso/complete?error=response_invalid");
  });

  it("an invalid signature → response_invalid, and the reject event carries the code only", async () => {
    const { nonce, requestId } = await startLogin();
    const res = await postAcs(nonce, response(requestId, { idpKeys: makeKeyPair("attacker") }));
    expect(res.headers.location).toBe("/tum/sso/complete?error=response_invalid");
    const event = mockLog.mock.calls.find(([e]) => e.type === "sso_reject")[0];
    expect(event.payload).toEqual({ code: "response_invalid" });
    expect(JSON.stringify(event)).not.toContain("max@tum.de");
  });

  it("a mail outside the allowed domains → attribute_missing", async () => {
    const { nonce, requestId } = await startLogin();
    const res = await postAcs(nonce, response(requestId, { attributes: { mail: "x@gmail.com" } }));
    expect(res.headers.location).toBe("/tum/sso/complete?error=attribute_missing");
  });

  it("a provider switched off between start and acs → not_available", async () => {
    const { nonce, requestId } = await startLogin();
    db.state.providers[0].status = "off";
    const res = await postAcs(nonce, response(requestId));
    expect(res.headers.location).toBe("/tum/sso/complete?error=not_available");
  });

  it("an oversized form body is refused before the transaction is spent", async () => {
    const { nonce } = await startLogin();
    const res = await postAcs(nonce, "A".repeat(300 * 1024));
    expect(res.headers.location).toBe("/tum/sso/complete?error=response_invalid");
    expect(db.state.transactions[0].consumed_at).toBeNull();
  });

  it("accepts the urlencoded body as a raw string too (Vercel body parsing, spec §18.14)", async () => {
    const { nonce, requestId } = await startLogin();
    const res = await call("acs", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", cookie: `__Host-vetta_sso=${nonce}` },
      body: `SAMLResponse=${encodeURIComponent(response(requestId))}&RelayState=x`,
    });
    expect(res.headers.location).toBe("/tum/sso/complete");
  });

  it("redeem: Clerk no longer knows the user → account_gone", async () => {
    const { nonce, requestId } = await startLogin();
    const done = cookieValue(await postAcs(nonce, response(requestId)), "__Host-vetta_sso_done");
    clerk.signInTokens.createSignInToken.mockRejectedValueOnce({ status: 404 });
    const res = await call("redeem", { method: "POST", headers: { ...json, cookie: `__Host-vetta_sso_done=${done}` } });
    expect(res.body).toEqual({ status: "error", error: "account_gone" });
  });

  it("redeem refuses a non-JSON (form) POST", async () => {
    const res = await call("redeem", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
    });
    expect(res.statusCode).toBe(415);
  });
});

describe("pending_link → redeem / complete-link / create-from-pending", () => {
  beforeEach(() => {
    db.state.providers.push(provider({ link_by_email: false }));
    // A pilot account already holds the address.
    db.state.users.push({ id: "pilot-1", clerk_id: "user_pilot", email: "max@tum.de", name: null });
    db.state.memberships.push({ user_id: "pilot-1", tenant_id: 3, role: "student" });
  });

  async function reachPending() {
    const { nonce, requestId } = await startLogin();
    const acs = await postAcs(nonce, response(requestId));
    expect(acs.headers.location).toBe("/tum/sso/complete");
    return cookieValue(acs, "__Host-vetta_sso_pending");
  }

  it("redeem answers needs_link with the provider label and canCreate false", async () => {
    const pending = await reachPending();
    const res = await call("redeem", {
      method: "POST",
      headers: { ...json, cookie: `__Host-vetta_sso_pending=${pending}` },
    });
    expect(res.body).toEqual({ status: "needs_link", provider: { en: "TUM ID", de: "TUM-Kennung" }, canCreate: false });
    expect(clerk.users.createUser).not.toHaveBeenCalled();
  });

  it("complete-link attaches the identity to the signed-in user of the transaction's tenant", async () => {
    const pending = await reachPending();
    mockSession.mockResolvedValue({ clerkId: "user_pilot" });
    mockVerifiedEmail.mockResolvedValue(" Max@TUM.de "); // compared trimmed and lower-cased
    const res = await call("complete-link", {
      method: "POST",
      query: { tenant: "other" }, // ignored: the tenant comes from the transaction
      headers: { ...json, cookie: `__Host-vetta_sso_pending=${pending}` },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ status: "ok", next: "/tum" });
    expect(mockEnsureMembership).toHaveBeenCalledWith(db, expect.objectContaining({ id: "pilot-1" }), tenants.tum);
    expect(db.state.identities).toEqual([expect.objectContaining({ tenant_id: 3, user_id: "pilot-1" })]);
  });

  it("complete-link needs a Clerk session", async () => {
    const pending = await reachPending();
    mockSession.mockResolvedValue(null);
    const res = await call("complete-link", {
      method: "POST",
      headers: { ...json, cookie: `__Host-vetta_sso_pending=${pending}` },
    });
    expect(res.statusCode).toBe(401);
    expect(db.state.identities).toHaveLength(0);
  });

  it("complete-link across tenants is refused: the ID-account boundary holds", async () => {
    const pending = await reachPending();
    db.state.users.push({ id: "other-1", clerk_id: "user_other", email: "x@example.com", name: null });
    mockSession.mockResolvedValue({ clerkId: "user_other" });
    mockVerifiedEmail.mockResolvedValue("max@tum.de"); // the address matches; the tenant boundary still holds
    const { PseudonymousTenantError } = await import("../_lib/pseudonymous.js");
    mockEnsureMembership.mockRejectedValueOnce(new PseudonymousTenantError("join_required"));
    const res = await call("complete-link", {
      method: "POST",
      headers: { ...json, cookie: `__Host-vetta_sso_pending=${pending}` },
    });
    expect(res.statusCode).toBe(403);
    expect(db.state.identities).toHaveLength(0);
  });

  it("the pending row binds the address the university sent as a keyed hash, never the address", async () => {
    await reachPending();
    const row = db.state.transactions.find((t) => t.kind === "pending_link");
    expect(row.pending_email_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(row)).not.toContain("max@tum.de");
  });

  it("SECURITY: another signed-in account on this browser cannot take the pending identity; nothing is consumed", async () => {
    const pending = await reachPending();
    db.state.users.push({ id: "bea", clerk_id: "user_bea", email: "bea@tum.de", name: null });
    db.state.memberships.push({ user_id: "bea", tenant_id: 3, role: "student" });
    mockSession.mockResolvedValue({ clerkId: "user_bea" });
    mockVerifiedEmail.mockResolvedValue("bea@tum.de");
    const cookie = `__Host-vetta_sso_pending=${pending}`;
    const res = await call("complete-link", { method: "POST", headers: { ...json, cookie } });
    expect(res.statusCode).toBe(409);
    expect(res.body).toEqual({ status: "error", error: "wrong_account" });
    expect(db.state.identities).toHaveLength(0);
    expect(mockEnsureMembership).not.toHaveBeenCalled();
    expect(cookiesOf(res)).toEqual([]);

    // No verified address at all is refused the same way.
    mockVerifiedEmail.mockResolvedValue(null);
    expect((await call("complete-link", { method: "POST", headers: { ...json, cookie } })).statusCode).toBe(409);

    // The account that holds the address still completes with the same cookie.
    mockSession.mockResolvedValue({ clerkId: "user_pilot" });
    mockVerifiedEmail.mockResolvedValue("max@tum.de");
    const ok = await call("complete-link", { method: "POST", headers: { ...json, cookie } });
    expect(ok.statusCode).toBe(200);
    expect(db.state.identities).toEqual([expect.objectContaining({ user_id: "pilot-1" })]);
  });

  it("the pending row records the key version its hashes were made with", async () => {
    await reachPending();
    expect(db.state.transactions.find((t) => t.kind === "pending_link").pending_key_version).toBe(1);
  });

  it("complete-link uses exactly the row's key version: compares under it and writes it on the identity", async () => {
    const { insertTransaction } = await import("../_lib/sso/transactions.js");
    const { pendingEmailHash } = await import("../_lib/sso/subjectHash.js");
    process.env.SSO_SUBJECT_KEY_V2 = "router-test-hmac-key-v2";
    const row = (version, hashVersion) =>
      insertTransaction(db, "pending_link", {
        tenantId: 3,
        providerId: 11,
        pendingSubjectHash: String(version).repeat(64).slice(0, 64),
        pendingAffiliations: [],
        pendingEmailTaken: true,
        pendingEmailHash: pendingEmailHash("max@tum.de", { version: hashVersion }),
        pendingKeyVersion: version,
      });
    mockSession.mockResolvedValue({ clerkId: "user_pilot" });
    mockVerifiedEmail.mockResolvedValue("max@tum.de");
    const post = (nonce) =>
      call("complete-link", { method: "POST", headers: { ...json, cookie: `__Host-vetta_sso_pending=${nonce}` } });

    // A row that says V1 but carries a V2 hash matches nothing: no scan across versions.
    const mismatched = await post(await row(1, 2));
    expect(mismatched.statusCode).toBe(409);
    expect(mismatched.body.error).toBe("wrong_account");

    const ok = await post(await row(2, 2));
    expect(ok.statusCode).toBe(200);
    expect(db.state.identities).toEqual([expect.objectContaining({ user_id: "pilot-1", subject_key_version: 2 })]);
  });

  it("rollback inside the TTL, two users, two versions: the subject linked under V2 is never linked again under V1", async () => {
    const { insertTransaction } = await import("../_lib/sso/transactions.js");
    const { pendingEmailHash, subjectHash } = await import("../_lib/sso/subjectHash.js");
    process.env.SSO_SUBJECT_KEY_V2 = "router-test-hmac-key-v2";
    const h = (version) => subjectHash({ providerId: 11, subjectSource: "persistent-nameid", subject: "S-1", version });
    // An instance on CURRENT = 2 linked subject S-1 to another user …
    db.state.users.push({ id: "other-v2", clerk_id: "user_ov2", email: "o@tum.de", name: null });
    db.state.identities.push({
      id: 901,
      tenant_id: 3,
      provider_id: 11,
      user_id: "other-v2",
      subject_hash: h(2),
      subject_key_version: 2,
      linked_via: "created",
      affiliations: [],
      last_login_at: null,
    });
    // … while an instance on CURRENT = 1 had already written a pending row for the pilot.
    const nonce = await insertTransaction(db, "pending_link", {
      tenantId: 3,
      providerId: 11,
      pendingSubjectHash: h(1),
      pendingSubjectHashes: [h(1), h(2)],
      pendingAffiliations: [],
      pendingEmailTaken: true,
      pendingEmailHash: pendingEmailHash("max@tum.de", { version: 1 }),
      pendingKeyVersion: 1,
    });
    mockSession.mockResolvedValue({ clerkId: "user_pilot" });
    mockVerifiedEmail.mockResolvedValue("max@tum.de");
    const res = await call("complete-link", {
      method: "POST",
      headers: { ...json, cookie: `__Host-vetta_sso_pending=${nonce}` },
    });
    expect(res.statusCode).toBe(409);
    expect(res.body.error).toBe("already_linked");
    expect(db.state.identities).toHaveLength(1);
  });

  it("rollback inside the TTL, same user: the identity under V2 is confirmed, no second row", async () => {
    const { insertTransaction } = await import("../_lib/sso/transactions.js");
    const { pendingEmailHash, subjectHash } = await import("../_lib/sso/subjectHash.js");
    process.env.SSO_SUBJECT_KEY_V2 = "router-test-hmac-key-v2";
    const h = (version) => subjectHash({ providerId: 11, subjectSource: "persistent-nameid", subject: "S-2", version });
    db.state.identities.push({
      id: 902,
      tenant_id: 3,
      provider_id: 11,
      user_id: "pilot-1",
      subject_hash: h(2),
      subject_key_version: 2,
      linked_via: "email",
      affiliations: [],
      last_login_at: null,
    });
    const nonce = await insertTransaction(db, "pending_link", {
      tenantId: 3,
      providerId: 11,
      pendingSubjectHash: h(1),
      pendingSubjectHashes: [h(1), h(2)],
      pendingAffiliations: [],
      pendingEmailTaken: true,
      pendingEmailHash: pendingEmailHash("max@tum.de", { version: 1 }),
      pendingKeyVersion: 1,
    });
    mockSession.mockResolvedValue({ clerkId: "user_pilot" });
    mockVerifiedEmail.mockResolvedValue("max@tum.de");
    const res = await call("complete-link", {
      method: "POST",
      headers: { ...json, cookie: `__Host-vetta_sso_pending=${nonce}` },
    });
    expect(res.statusCode).toBe(200);
    expect(db.state.identities).toEqual([
      expect.objectContaining({ id: 902, user_id: "pilot-1", linked_via: "signin" }),
    ]);
  });

  it("LOCKOUT: a university address that is a verified SECONDARY address of the account still links", async () => {
    const pending = await reachPending();
    mockSession.mockResolvedValue({ clerkId: "user_pilot" });
    mockVerifiedEmail.mockResolvedValue("max.private@gmail.com"); // primary
    mockVerifiedEmails.mockResolvedValue(["max.private@gmail.com", "Max@tum.de"]);
    const res = await call("complete-link", {
      method: "POST",
      headers: { ...json, cookie: `__Host-vetta_sso_pending=${pending}` },
    });
    expect(res.statusCode).toBe(200);
    expect(mockVerifiedEmails).toHaveBeenCalledWith("user_pilot");
    expect(db.state.identities).toEqual([expect.objectContaining({ user_id: "pilot-1" })]);
  });

  it("key rotation inside the pending lifetime: a row bound under any configured key version still completes", async () => {
    const { insertTransaction } = await import("../_lib/sso/transactions.js");
    const { pendingEmailHash } = await import("../_lib/sso/subjectHash.js");
    // Written by an instance already on V2 while this one still runs V1 (a rolling rotation).
    process.env.SSO_SUBJECT_KEY_V2 = "router-test-hmac-key-v2";
    const nonce = await insertTransaction(db, "pending_link", {
      tenantId: 3,
      providerId: 11,
      pendingSubjectHash: "e".repeat(64),
      pendingAffiliations: [],
      pendingEmailTaken: true,
      pendingEmailHash: pendingEmailHash("max@tum.de", { version: 2 }),
    });
    mockSession.mockResolvedValue({ clerkId: "user_pilot" });
    mockVerifiedEmail.mockResolvedValue("max@tum.de");
    const cookie = `__Host-vetta_sso_pending=${nonce}`;
    delete process.env.SSO_SUBJECT_KEY_V2; // that key gone: nothing can match
    expect((await call("complete-link", { method: "POST", headers: { ...json, cookie } })).statusCode).toBe(409);
    process.env.SSO_SUBJECT_KEY_V2 = "router-test-hmac-key-v2";
    const ok = await call("complete-link", { method: "POST", headers: { ...json, cookie } });
    expect(ok.statusCode).toBe(200);
  });

  it("a pending row without an address binding only confirms an identity the signed-in user already holds", async () => {
    const { insertTransaction } = await import("../_lib/sso/transactions.js");
    const nonce = await insertTransaction(db, "pending_link", {
      tenantId: 3,
      providerId: 11,
      pendingSubjectHash: "f".repeat(64),
      pendingAffiliations: [],
      pendingEmailTaken: true,
    });
    mockSession.mockResolvedValue({ clerkId: "user_pilot" });
    mockVerifiedEmail.mockResolvedValue("max@tum.de");
    const res = await call("complete-link", {
      method: "POST",
      headers: { ...json, cookie: `__Host-vetta_sso_pending=${nonce}` },
    });
    expect(res.statusCode).toBe(409);
    expect(db.state.identities).toHaveLength(0);
  });

  it("create-from-pending is refused in email mode (DECISION PENDING L-S1-1)", async () => {
    const pending = await reachPending();
    const res = await call("create-from-pending", {
      method: "POST",
      headers: { ...json, cookie: `__Host-vetta_sso_pending=${pending}` },
    });
    expect(res.statusCode).toBe(409);
    expect(clerk.users.createUser).not.toHaveBeenCalled();
  });

  it("create-from-pending creates an ID account when the row allows it (pseudonymous, email not taken)", async () => {
    db.state.providers.push(provider({ id: 21, tenant_id: 5, slug: "surf", identity_mode: "pseudonymous" }));
    db.state.tenants.push(tenants.ide);
    const { insertTransaction } = await import("../_lib/sso/transactions.js");
    const nonce = await insertTransaction(db, "pending_link", {
      tenantId: 5,
      providerId: 21,
      pendingSubjectHash: "p".repeat(64),
      pendingAffiliations: [],
      pendingEmailTaken: false,
    });
    const res = await call("create-from-pending", {
      method: "POST",
      headers: { ...json, cookie: `__Host-vetta_sso_pending=${nonce}` },
    });
    expect(res.body).toEqual({ status: "ok", ticket: "ticket-abc", next: "/ide" });
    expect(clerk.users.createUser.mock.calls[0][0].emailAddress[0]).toMatch(/@anon\.vetta\.study$/);
    expect(db.state.memberships).toContainEqual(expect.objectContaining({ tenant_id: 5 }));
  });
});

describe("email-made links: privileged accounts need one interactive sign-in", () => {
  beforeEach(() => {
    db.state.providers.push(provider()); // link_by_email on
    db.state.users.push({ id: "anna", clerk_id: "user_anna", email: "max@tum.de", name: null });
    db.state.memberships.push({ user_id: "anna", tenant_id: 3, role: "student" });
    mockVerifiedEmail.mockResolvedValue("max@tum.de");
  });

  async function login() {
    const { nonce, requestId } = await startLogin();
    const acs = await postAcs(nonce, response(requestId));
    expect(acs.headers.location).toBe("/tum/sso/complete");
    return acs;
  }
  const redeemWith = (cookie) => call("redeem", { method: "POST", headers: { ...json, cookie } });

  it("the auto-link decision reads Clerk live, never the 5-minute cache", async () => {
    await login();
    expect(mockVerifiedEmail).toHaveBeenCalledWith("user_anna", { fresh: true });
  });

  it("an advisor's address is never auto-linked: acs answers pending, no identity, no ticket", async () => {
    db.state.memberships[0].role = "advisor";
    const acs = await login();
    expect(cookieValue(acs, "__Host-vetta_sso_done")).toBe(""); // cleared, never set
    expect(cookieValue(acs, "__Host-vetta_sso_pending")).toBeTruthy();
    expect(db.state.identities).toHaveLength(0);
    expect(clerk.users.createUser).not.toHaveBeenCalled();
  });

  it("promoted between acs and redeem: no ticket for the email-made link; one sign-in confirms it", async () => {
    const acs = await login();
    expect(db.state.identities).toEqual([expect.objectContaining({ user_id: "anna", linked_via: "email" })]);
    db.state.memberships.push({ user_id: "anna", tenant_id: 4, role: "admin" }); // any tenant counts

    const redeem = await redeemWith(`__Host-vetta_sso_done=${cookieValue(acs, "__Host-vetta_sso_done")}`);
    expect(redeem.statusCode).toBe(200);
    expect(redeem.body).toEqual({
      status: "needs_link",
      provider: { en: "TUM ID", de: "TUM-Kennung" },
      canCreate: false,
    });
    expect(clerk.signInTokens.createSignInToken).not.toHaveBeenCalled();
    const pending = cookieValue(redeem, "__Host-vetta_sso_pending");
    expect(pending).not.toBeNull();

    mockSession.mockResolvedValue({ clerkId: "user_anna" });
    const done = await call("complete-link", {
      method: "POST",
      headers: { ...json, cookie: `__Host-vetta_sso_pending=${pending}` },
    });
    expect(done.statusCode).toBe(200);
    expect(db.state.identities).toEqual([expect.objectContaining({ user_id: "anna", linked_via: "signin" })]);

    const again = await login();
    const ok = await redeemWith(`__Host-vetta_sso_done=${cookieValue(again, "__Host-vetta_sso_done")}`);
    expect(ok.body).toEqual({ status: "ok", ticket: "ticket-abc", next: "/tum" });
  });

  it("rollback: an email-made link under a HIGHER version, account now privileged, is still confirmed by its owner", async () => {
    const { subjectHash } = await import("../_lib/sso/subjectHash.js");
    process.env.SSO_SUBJECT_KEY_V2 = "router-test-hmac-key-v2";
    const v2 = subjectHash({
      providerId: 11,
      subjectSource: "persistent-nameid",
      subject: "persistent-router-1",
      version: 2,
    });
    db.state.identities.push({
      id: 903,
      tenant_id: 3,
      provider_id: 11,
      user_id: "anna",
      subject_hash: v2,
      subject_key_version: 2,
      linked_via: "email",
      affiliations: [],
      last_login_at: null,
    });
    db.state.memberships[0].role = "advisor";
    const acs = await login();
    const pending = cookieValue(acs, "__Host-vetta_sso_pending");
    expect(pending).toBeTruthy();
    expect(db.state.transactions.find((t) => t.kind === "pending_link")).toMatchObject({
      pending_subject_hash: v2,
      pending_key_version: 2,
    });
    mockSession.mockResolvedValue({ clerkId: "user_anna" });
    const done = await call("complete-link", {
      method: "POST",
      headers: { ...json, cookie: `__Host-vetta_sso_pending=${pending}` },
    });
    expect(done.statusCode).toBe(200);
    expect(db.state.identities).toEqual([
      expect.objectContaining({ id: 903, user_id: "anna", linked_via: "signin", subject_key_version: 2 }),
    ]);
  });

  it("someone else's session cannot confirm the link", async () => {
    const acs = await login();
    db.state.memberships[0].role = "advisor";
    const redeem = await redeemWith(`__Host-vetta_sso_done=${cookieValue(acs, "__Host-vetta_sso_done")}`);
    db.state.users.push({ id: "eve", clerk_id: "user_eve", email: "eve@tum.de", name: null });
    mockSession.mockResolvedValue({ clerkId: "user_eve" });
    const res = await call("complete-link", {
      method: "POST",
      headers: { ...json, cookie: `__Host-vetta_sso_pending=${cookieValue(redeem, "__Host-vetta_sso_pending")}` },
    });
    expect(res.statusCode).toBe(409);
    expect(db.state.identities).toEqual([expect.objectContaining({ user_id: "anna", linked_via: "email" })]);
  });
});

describe("OPEN-26: a platform owner is never signed in through a university login", () => {
  const OWNER = "boss@tum.de";
  beforeEach(() => {
    process.env.PLATFORM_OWNER_EMAILS = OWNER;
    db.state.providers.push(provider());
  });

  // An identity linked by an interactive sign-in (or made by this login) mints
  // a ticket with no address re-check — the case that must still stop owners.
  function linkedSignin(user, { email, role = "student" } = {}) {
    db.state.users.push({ id: user, clerk_id: `user_${user}`, email, name: null });
    db.state.memberships.push({ user_id: user, tenant_id: 3, role });
  }
  async function loginAs(userId) {
    const { subjectHash } = await import("../_lib/sso/subjectHash.js");
    db.state.identities.push({
      id: 990,
      tenant_id: 3,
      provider_id: 11,
      user_id: userId,
      subject_hash: subjectHash({ providerId: 11, subjectSource: "persistent-nameid", subject: "persistent-router-1" }),
      subject_key_version: 1,
      linked_via: "signin",
      affiliations: [],
      last_login_at: null,
    });
    const { nonce, requestId } = await startLogin();
    const acs = await postAcs(nonce, response(requestId));
    const done = cookieValue(acs, "__Host-vetta_sso_done");
    expect(done).toBeTruthy();
    return call("redeem", { method: "POST", headers: { ...json, cookie: `__Host-vetta_sso_done=${done}` } });
  }

  it("users.email on the owner allowlist → 403 vetta_sign_in_required, no ticket", async () => {
    linkedSignin("boss", { email: OWNER });
    const res = await loginAs("boss");
    expect(res.statusCode).toBe(403);
    expect(res.body).toEqual({ status: "error", error: "vetta_sign_in_required" });
    expect(clerk.signInTokens.createSignInToken).not.toHaveBeenCalled();
    expect(cookiesOf(res)).toContain("__Host-vetta_sso_done=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0");
  });

  it("an owner by Clerk-verified address (read live) is refused the same way", async () => {
    linkedSignin("boss2", { email: "someone.else@tum.de" });
    mockVerifiedEmail.mockResolvedValue("Boss@TUM.de");
    const res = await loginAs("boss2");
    expect(res.statusCode).toBe(403);
    expect(mockVerifiedEmail).toHaveBeenCalledWith("user_boss2", { fresh: true });
    expect(clerk.signInTokens.createSignInToken).not.toHaveBeenCalled();
  });

  it("a tenant admin linked by sign-in still signs in (documented design)", async () => {
    linkedSignin("admin1", { email: "admin@tum.de", role: "admin" });
    mockVerifiedEmail.mockResolvedValue("admin@tum.de");
    const res = await loginAs("admin1");
    expect(res.statusCode).toBe(200);
    expect(res.body.ticket).toBe("ticket-abc");
  });
});

describe("tenant isolation", () => {
  it("a login transaction of tenant A naming tenant B's provider is refused", async () => {
    db.state.providers.push(provider({ id: 31, tenant_id: 4, slug: "fixture" }));
    db.state.providers.push(provider({ id: 11, tenant_id: 3 }));
    const { nonce, requestId } = await startLogin();
    // Simulate a row the composite FK would never allow: tenant 3, provider 31.
    db.state.transactions[0].provider_id = 31;
    const res = await postAcs(nonce, response(requestId));
    expect(res.headers.location).toBe("/tum/sso/complete?error=not_available");
    expect(db.state.users).toHaveLength(0);
  });

  it("an identity is always written on the transaction's tenant", async () => {
    db.state.providers.push(provider());
    const { nonce, requestId } = await startLogin();
    await call("acs", {
      method: "POST",
      query: { tenant: "other" },
      headers: { "content-type": "application/x-www-form-urlencoded", cookie: `__Host-vetta_sso=${nonce}` },
      body: { SAMLResponse: response(requestId), tenant: "other" },
    });
    expect(db.state.identities).toEqual([expect.objectContaining({ tenant_id: 3 })]);
    expect(db.state.memberships).toEqual([expect.objectContaining({ tenant_id: 3 })]);
  });

  it("prepare-link requires a session and a membership on that tenant, and keeps the nonce out of the URL", async () => {
    db.state.providers.push(provider());
    db.state.users.push({ id: "u1", clerk_id: "user_1", email: "a@tum.de", name: null });
    mockSession.mockResolvedValue({ clerkId: "user_1" });
    const refused = await call("prepare-link", {
      method: "POST",
      query: { tenant: "tum" },
      headers: json,
      body: { provider: "fixture" },
    });
    expect(refused.statusCode).toBe(403);
    db.state.memberships.push({ user_id: "u1", tenant_id: 3, role: "student" });
    const ok = await call("prepare-link", {
      method: "POST",
      query: { tenant: "tum" },
      headers: json,
      body: { provider: "fixture" },
    });
    expect(ok.body).toEqual({ url: "/api/sso/start?tenant=tum&provider=fixture&link=1" });
    const linkNonce = cookieValue(ok, "__Host-vetta_sso_link");
    expect(ok.body.url).not.toContain(linkNonce);

    const start = await call("start", {
      query: { tenant: "tum", provider: "fixture", link: "1" },
      headers: { cookie: `__Host-vetta_sso_link=${linkNonce}` },
    });
    expect(start.statusCode).toBe(302);
    expect(db.state.transactions.find((t) => t.kind === "login").link_user_id).toBe("u1");
  });
});

// A minimal browser cookie jar: applies Set-Cookie (Max-Age=0 deletes) and
// sends back every cookie it holds — the shared-browser cases below.
function makeJar() {
  const jar = new Map();
  return {
    apply(res) {
      for (const c of cookiesOf(res)) {
        const [pair, ...attrs] = c.split(";");
        const i = pair.indexOf("=");
        const name = pair.slice(0, i).trim();
        if (attrs.some((a) => a.trim() === "Max-Age=0")) jar.delete(name);
        else jar.set(name, pair.slice(i + 1).trim());
      }
      return res;
    },
    header: () => [...jar].map(([k, v]) => `${k}=${v}`).join("; "),
    has: (name) => jar.has(name),
  };
}

describe("shared browser: redeem follows the most recent ACS outcome", () => {
  beforeEach(() => {
    db.state.providers.push(provider({ link_by_email: false }));
    // Student B's address is already held by a pilot account → B lands in pending_link.
    db.state.users.push({ id: "pilot-b", clerk_id: "user_pilot_b", email: "bea@tum.de", name: null });
    db.state.memberships.push({ user_id: "pilot-b", tenant_id: 3, role: "student" });
  });

  async function acsIn(jar, over) {
    const start = jar.apply(await call("start", { query: { tenant: "tum", provider: "fixture" } }));
    const requestId = /ID="([^"]+)"/.exec(samlRequestOf(start.headers.location))[1];
    return jar.apply(
      await call("acs", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", cookie: jar.header() },
        body: { SAMLResponse: response(requestId, over) },
      })
    );
  }
  const studentA = { nameId: "persistent-anna", attributes: { mail: "anna@tum.de" } };
  const studentB = { nameId: "persistent-bea", attributes: { mail: "bea@tum.de" } };

  it("B's pending_link ACS clears A's unredeemed hand-off: B never gets A's ticket", async () => {
    const jar = makeJar();
    await acsIn(jar, studentA); // A walks away before the completion page redeems
    expect(jar.has("__Host-vetta_sso_done")).toBe(true);

    const acsB = await acsIn(jar, studentB);
    const redeem = await call("redeem", { method: "POST", headers: { ...json, cookie: jar.header() } });
    expect(redeem.body.status).toBe("needs_link");
    expect(clerk.signInTokens.createSignInToken).not.toHaveBeenCalled();
    expect(cookiesOf(acsB)).toContain("__Host-vetta_sso_done=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0");
  });

  it("an ok ACS clears an earlier pending cookie, and a rejected ACS clears both", async () => {
    const jar = makeJar();
    await acsIn(jar, studentB);
    expect(jar.has("__Host-vetta_sso_pending")).toBe(true);
    const acsA = await acsIn(jar, studentA);
    expect(cookiesOf(acsA)).toContain("__Host-vetta_sso_pending=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0");
    expect(jar.has("__Host-vetta_sso_done")).toBe(true);

    await acsIn(jar, { ...studentB, attributes: { mail: "x@gmail.com" } }); // attribute_missing
    expect(jar.has("__Host-vetta_sso_done")).toBe(false);
    expect(jar.has("__Host-vetta_sso_pending")).toBe(false);
  });

  it("redeem holding both a hand-off and a pending cookie refuses both, mints nothing", async () => {
    const jarA = makeJar();
    await acsIn(jarA, studentA);
    const jarB = makeJar();
    await acsIn(jarB, studentB);
    const cookie = `${jarA.header()}; ${jarB.header()}`;
    const res = await call("redeem", { method: "POST", headers: { ...json, cookie } });
    expect(res.statusCode).toBe(410);
    expect(res.body).toEqual({ status: "error", error: "state_invalid" });
    expect(cookiesOf(res)).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^__Host-vetta_sso_done=; .*Max-Age=0$/),
        expect.stringMatching(/^__Host-vetta_sso_pending=; .*Max-Age=0$/),
      ])
    );
    expect(clerk.signInTokens.createSignInToken).not.toHaveBeenCalled();
    // Both rows are spent: neither cookie works on its own afterwards.
    const again = await call("redeem", { method: "POST", headers: { ...json, cookie: jarA.header() } });
    expect(again.statusCode).toBe(410);
  });
});

describe("misconfiguration never surfaces as a raw 500", () => {
  it("a live provider without SSO_SUBJECT_KEY_V1 is inert: providers [], start 404", async () => {
    db.state.providers.push(provider());
    delete process.env.SSO_SUBJECT_KEY_V1;
    expect((await call("providers", { query: { tenant: "tum" } })).body).toEqual([]);
    const start = await call("start", { query: { tenant: "tum", provider: "fixture" } });
    expect(start.statusCode).toBe(404);
    expect(db.state.transactions).toHaveLength(0);
  });

  it("the subject key removed between start and acs → not_available redirect, not a 500", async () => {
    db.state.providers.push(provider());
    const { nonce, requestId } = await startLogin();
    delete process.env.SSO_SUBJECT_KEY_V1;
    const res = await postAcs(nonce, response(requestId));
    expect(res.statusCode).toBe(303);
    expect(res.headers.location).toBe("/tum/sso/complete?error=not_available");
  });

  it("an IdP that does not want signed requests is still inert without our SP key (it cannot decrypt)", async () => {
    db.state.providers.push(provider({ idp_metadata: { ...provider().idp_metadata, wantAuthnRequestsSigned: false } }));
    delete process.env.SSO_SP_TEST_KEY;
    expect((await call("providers", { query: { tenant: "tum" } })).body).toEqual([]);
    expect((await call("start", { query: { tenant: "tum", provider: "fixture" } })).statusCode).toBe(404);
  });

  it("an IdP that wants signed requests without our SP signing key is inert", async () => {
    db.state.providers.push(provider());
    delete process.env.SSO_SP_TEST_KEY;
    expect((await call("providers", { query: { tenant: "tum" } })).body).toEqual([]);
    expect((await call("start", { query: { tenant: "tum", provider: "fixture" } })).statusCode).toBe(404);
  });

  it("an unexpected failure inside the ACS → server_error redirect and an incident", async () => {
    db.state.providers.push(provider());
    const { nonce, requestId } = await startLogin();
    clerk = null; // getClerkClient() unconfigured: createAccount throws a plain Error
    const res = await postAcs(nonce, response(requestId));
    expect(res.statusCode).toBe(303);
    expect(res.headers.location).toBe("/tum/sso/complete?error=server_error");
    expect(mockReportIncident).toHaveBeenCalledTimes(1);
    expect(mockReportIncident.mock.calls[0][2]).toBe("backend");
  });
});

describe("unauthenticated ACS noise", () => {
  it("a POST with no transaction cookie writes no sso_reject event row (log line only)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const res = await postAcs(null, response("_00000000000000000000000000000000"));
      expect(res.headers.location).toBe("/");
      const noBody = await call("acs", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: {},
      });
      expect(noBody.headers.location).toBe("/");
      expect(mockLog).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("state_invalid"));
    } finally {
      warn.mockRestore();
    }
  });

  it("a cross-site POST with no transaction cookie never wipes this browser's hand-off or pending cookie", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const res = await call("acs", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: {},
    });
    const set = cookiesOf(res).join("\n");
    expect(set).not.toContain("__Host-vetta_sso_done=");
    expect(set).not.toContain("__Host-vetta_sso_pending=");
    console.warn.mockRestore();
  });

  it("a well-formed login cookie with no row (purged, or never ours): no events row, but earlier outcomes are cleared", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const unknown = "A".repeat(43);
    const res = await postAcs(unknown, response("_00000000000000000000000000000000"));
    expect(res.headers.location).toBe("/");
    expect(mockLog).not.toHaveBeenCalled();
    // Only this browser can hold a __Host- cookie for our origin: it did start a login.
    const set = cookiesOf(res).join("\n");
    expect(set).toContain("__Host-vetta_sso_done=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0");
    expect(set).toContain("__Host-vetta_sso_pending=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0");
    console.warn.mockRestore();
  });

  it("a POST with a cookie whose transaction is spent still records the reject", async () => {
    db.state.providers.push(provider());
    const { nonce, requestId } = await startLogin();
    await postAcs(nonce, response(requestId));
    await postAcs(nonce, response(requestId));
    expect(mockLog).toHaveBeenCalledWith(
      expect.objectContaining({ type: "sso_reject", payload: { code: "state_invalid" } })
    );
  });
});

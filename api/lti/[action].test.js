// Router for the LTI 1.3 tool (integrations spec §I5.3–§I5.10). Real modules
// end to end — router, platforms, transactions, JWT validation, identity
// mapping, pages — over an in-memory fake of the LTI SQL and an in-process
// fixture platform. Mocked: the DB client, Clerk, the platform JWKS fetch,
// the rate limiter, event logging and the Clerk session check.

import { createHash, createHmac, createPublicKey, verify as cryptoVerify } from "node:crypto";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CLAIM, decodeJws, MESSAGE } from "../_lib/lti/jwt.js";
import { makeFakeLtiDb, platformFixture } from "../_lib/lti/testing/fakeDb.js";
import { baseClaims, makePlatformKeys, mintIdToken, toolKeyPem } from "../_lib/lti/testing/fixturePlatform.js";
import { ltiLoginCookieName } from "../_lib/lti/transactions.js";
import { subjectHash } from "../_lib/sso/subjectHash.js";

let db;
vi.mock("../../db/client.js", () => ({ getDb: () => db, schema: {} }));

const mockVerifiedEmail = vi.fn();
// Every verified address (live read); by default the primary one alone.
const mockVerifiedEmails = vi.fn();
const { OwnerAuthUnavailableError } = vi.hoisted(() => ({ OwnerAuthUnavailableError: class extends Error {} }));
vi.mock("../_lib/clerkVerifiedEmail.js", () => ({
  getVerifiedClerkEmail: (...a) => mockVerifiedEmail(...a),
  getVerifiedClerkEmails: (...a) => mockVerifiedEmails(...a),
  getClerkClient: () => null,
  OwnerAuthUnavailableError,
}));

let clerk;
const mockSession = vi.fn();
vi.mock("../_lib/auth.js", () => ({
  getClerkClient: () => clerk,
  verifyClerkSession: (...a) => mockSession(...a),
  resolveUserByClerkId: async (_db, clerkId) => db.state.users.find((u) => u.clerk_id === clerkId) ?? null,
}));

// Platform id → fixture keys; a kid the platform does not hold resolves to null.
const platformKeys = new Map();
vi.mock("../_lib/lti/platformKeys.js", () => ({
  getPlatformKey: async (platform, kid) => {
    const k = platformKeys.get(platform.id);
    return k && k.kid === kid ? k.publicKey : null;
  },
}));

const mockRateLimit = vi.fn(async () => false);
vi.mock("../_lib/ipRateLimit.js", () => ({ enforceIpRateLimit: (...a) => mockRateLimit(...a) }));

const mockLog = vi.fn();
vi.mock("../_lib/logServerEvent.js", () => ({ logServerEvent: (...a) => mockLog(...a) }));

const mockIncident = vi.fn(async () => {});
vi.mock("../_lib/withErrorHandler.js", () => ({
  reportIncident: (...a) => mockIncident(...a),
  withErrorHandler: (h) => async (req, res) => {
    try {
      return await h(req, res);
    } catch (err) {
      res.status(500).json({ error: "Internal server error", message: err.message });
    }
  },
}));

import handler from "./[action].js";

const ORIGIN = "https://www.vetta.study";
const LAUNCH = `${ORIGIN}/api/lti/launch`;
const ISS_A = "https://moodle.fixture.example.test";
const ISS_B = "https://moodle.other-uni.example.test";

let keysA;
let keysB;
let toolPem;
let savedEnv;

beforeAll(() => {
  keysA = makePlatformKeys();
  keysB = makePlatformKeys();
  toolPem = toolKeyPem();
});

beforeEach(() => {
  savedEnv = { ...process.env };
  process.env.VERCEL_ENV = "production";
  process.env.LTI_SUBJECT_KEY_V1 = "test-lti-subject-key";
  process.env.LTI_TOOL_KEY_CURRENT = toolPem;
  process.env.CLERK_SECRET_KEY = "sk_live_x";
  db = makeFakeLtiDb();
  db.state.tenants.push(
    {
      id: 3,
      slug: "tum",
      feature_flags: { lti: true, softTheme: true, studyguide: true },
      branding: { primary: "#0065bd" },
    },
    { id: 4, slug: "other", feature_flags: { lti: true }, branding: {} }
  );
  db.state.platforms.push(
    platformFixture({ id: 1, tenant_id: 3, issuer: ISS_A }),
    platformFixture({ id: 2, tenant_id: 4, slug: "other-moodle", issuer: ISS_B, frame_origins: [ISS_B] })
  );
  db.state.users.push(
    { id: "u-anna", clerk_id: "clerk_anna", email: "anna@tum.de" },
    { id: "u-bob", clerk_id: "clerk_bob", email: "bob@tum.de" }
  );
  db.state.memberships.push({ user_id: "u-anna", tenant_id: 3 }, { user_id: "u-bob", tenant_id: 3 });
  db.state.courses.push(
    { tenant_id: 3, code: "MW0007", name: "Thermodynamics" },
    { tenant_id: 3, code: "IN2001", name: "Algorithms" },
    { tenant_id: 4, code: "SECRET1", name: "Other tenant course" }
  );
  platformKeys.clear();
  platformKeys.set(1, keysA);
  platformKeys.set(2, keysB);
  clerk = { signInTokens: { createSignInToken: vi.fn(async ({ userId }) => ({ token: `ticket-for-${userId}` })) } };
  mockSession.mockReset();
  mockVerifiedEmail.mockReset();
  mockVerifiedEmails.mockReset();
  mockVerifiedEmails.mockImplementation(async (id) => {
    const primary = await mockVerifiedEmail(id);
    return primary ? [primary] : [];
  });
  mockLog.mockReset();
  mockRateLimit.mockClear();
  mockIncident.mockClear();
});

afterEach(() => {
  process.env = savedEnv;
});

// ── request helpers ──────────────────────────────────────────────────────────

function makeRes() {
  const res = {
    statusCode: 200,
    headers: {},
    body: undefined,
    setHeader(k, v) {
      this.headers[k.toLowerCase()] = v;
    },
    removeHeader(k) {
      delete this.headers[k.toLowerCase()];
    },
    status(c) {
      this.statusCode = c;
      return this;
    },
    json(b) {
      this.body = b;
      return this;
    },
    send(b) {
      this.body = b;
      return this;
    },
    end() {
      return this;
    },
  };
  return res;
}

async function call(action, { method = "POST", query = {}, body, headers = {} } = {}) {
  const req = { method, query: { action, ...query }, body, headers: { host: "www.vetta.study", ...headers } };
  const res = makeRes();
  await handler(req, res);
  return res;
}

const cookiesOf = (res) => [res.headers["set-cookie"] ?? []].flat();
function cookieValue(res, name) {
  const c = cookiesOf(res).find((x) => x.startsWith(`${name}=`));
  return c ? c.slice(name.length + 1).split(";")[0] : null;
}

async function login(over = {}) {
  const res = await call("login", {
    method: "GET",
    query: {
      iss: ISS_A,
      client_id: "client-abc",
      login_hint: "hint-1",
      target_link_uri: LAUNCH,
      lti_message_hint: "msg-1",
      ...over,
    },
  });
  if (res.statusCode !== 302) return { res };
  const loc = new URL(res.headers.location);
  const state = loc.searchParams.get("state");
  return { res, state, cookie: cookieValue(res, ltiLoginCookieName(state)), nonce: loc.searchParams.get("nonce"), loc };
}

function token(nonce, over = {}, keys = keysA) {
  return mintIdToken(keys, baseClaims({ nonce, iss: ISS_A, ...over }));
}

// `cookie`: the login state this browser holds (default: this launch's own);
// `cookieHeader`: a raw Cookie header instead (several logins in one browser).
function launch({ state, idToken, cookie = state, cookieHeader, dest = "document" }) {
  const headers = { "sec-fetch-dest": dest };
  if (cookieHeader) headers.cookie = cookieHeader;
  else if (cookie) headers.cookie = `${ltiLoginCookieName(cookie)}=${cookie}`;
  return call("launch", { body: { state, id_token: idToken }, headers });
}

const json = { "content-type": "application/json" };

// ── login ────────────────────────────────────────────────────────────────────

describe("login", () => {
  it("302s to the platform's auth URL with OIDC params and sets a partitioned state cookie", async () => {
    const { res, state, cookie: cookieState, nonce, loc } = await login();
    expect(cookieState).toBe(state);
    expect(res.statusCode).toBe(302);
    expect(loc.origin + loc.pathname).toBe(`${ISS_A}/mod/lti/auth.php`);
    expect(Object.fromEntries(loc.searchParams)).toMatchObject({
      scope: "openid",
      response_type: "id_token",
      response_mode: "form_post",
      prompt: "none",
      client_id: "client-abc",
      redirect_uri: LAUNCH,
      login_hint: "hint-1",
      lti_message_hint: "msg-1",
      state,
    });
    const cookie = cookiesOf(res)[0];
    expect(cookie).toMatch(
      /^__Host-vetta_lti_s_[0-9a-f]{16}=[A-Za-z0-9_-]{43}; Path=\/; Secure; HttpOnly; SameSite=None; Partitioned; Max-Age=600$/
    );
    expect(cookie.startsWith(`${ltiLoginCookieName(state)}=${state};`)).toBe(true);
    // Only hashes are stored: neither the state nor the nonce appears in the row.
    const row = db.state.transactions[0];
    expect(row).toMatchObject({ kind: "login", tenant_id: 3, platform_id: 1 });
    expect(JSON.stringify(row)).not.toContain(state);
    expect(JSON.stringify(row)).not.toContain(nonce);
    expect(row.nonce_hash).toBe(createHash("sha256").update(nonce).digest("hex"));
  });

  it.each([
    ["an unknown issuer", { iss: "https://nobody.example.test" }],
    ["an unknown client_id", { client_id: "nope" }],
    ["an unregistered deployment", { lti_deployment_id: "99" }],
  ])("answers 404 for %s", async (_l, over) => {
    expect((await login(over)).res.statusCode).toBe(404);
    expect(db.state.transactions).toHaveLength(0);
  });

  it("answers the SAME 404 when the platform is off, the flag is off, the tenant is pseudonymous or a test platform runs in production", async () => {
    const variants = [
      () => (db.state.platforms[0].status = "off"),
      () => (db.state.tenants[0].feature_flags = { lti: false }),
      () => (db.state.tenants[0].feature_flags = { lti: true, pseudonymousStudents: true }),
      () => (db.state.platforms[0].is_test = true),
    ];
    for (const apply of variants) {
      const before = JSON.stringify({ p: db.state.platforms, t: db.state.tenants });
      apply();
      const { res } = await login();
      expect(res.statusCode).toBe(404);
      expect(res.body).toEqual({ error: "not_found" });
      const restored = JSON.parse(before);
      db.state.platforms = restored.p;
      db.state.tenants = restored.t;
    }
  });

  it("a test platform works on a preview deployment with a Clerk dev key", async () => {
    process.env.VERCEL_ENV = "preview";
    process.env.CLERK_SECRET_KEY = "sk_test_x";
    db.state.platforms[0].is_test = true;
    const { res } = await login({ target_link_uri: "https://www.vetta.study/api/lti/launch" });
    expect(res.statusCode).toBe(302);
  });

  it("400s on a foreign target_link_uri and on an ambiguous issuer without client_id", async () => {
    expect((await login({ target_link_uri: "https://evil.example/launch" })).res.statusCode).toBe(400);
    db.state.platforms.push(
      platformFixture({ id: 3, tenant_id: 3, slug: "tum-moodle-2", issuer: ISS_A, client_id: "c2" })
    );
    const { res } = await login({ client_id: undefined });
    expect(res.statusCode).toBe(400);
    expect(res.body.error).toBe("client_id_required");
  });

  it("an off platform on the same issuer neither blocks the live one nor reveals itself", async () => {
    db.state.platforms.push(
      platformFixture({ id: 3, tenant_id: 4, slug: "dark", issuer: ISS_A, client_id: "c2", status: "off" })
    );
    expect((await login({ client_id: undefined })).res.statusCode).toBe(302);
    db.state.platforms[0].status = "off";
    const { res } = await login({ client_id: undefined });
    expect(res.statusCode).toBe(404);
    expect(res.body).toEqual({ error: "not_found" });
  });
});

// ── launch: resource link ────────────────────────────────────────────────────

function linkAnna() {
  // Anna launched before: her identity row exists.
  return login().then(async ({ state, nonce }) => {
    db.state.users.find((u) => u.id === "u-anna").email = "anna@tum.de";
    mockVerifiedEmail.mockResolvedValueOnce("anna@tum.de");
    const res = await launch({ state, idToken: token(nonce, { sub: "anna-sub", email: "anna@tum.de" }) });
    expect(res.statusCode).toBe(303);
    return cookieValue(res, "__Host-vetta_lti_done");
  });
}

async function launchAndRedeem(sub) {
  const { state, nonce } = await login();
  const res = await launch({ state, idToken: token(nonce, { sub }) });
  const cookie = `__Host-vetta_lti_done=${cookieValue(res, "__Host-vetta_lti_done")}`;
  return call("redeem", { body: {}, headers: { ...json, cookie } });
}

function completeLink(redeemed) {
  const cookie = `__Host-vetta_lti_pending=${cookieValue(redeemed, "__Host-vetta_lti_pending")}`;
  return call("complete-link", { body: {}, headers: { ...json, cookie } });
}

describe("launch — resource link", () => {
  it("top-level: auto-links by verified email, 303s to the completion page, and redeem mints a 60 s ticket once", async () => {
    const { state, nonce } = await login();
    mockVerifiedEmail.mockResolvedValueOnce("anna@tum.de");
    const res = await launch({ state, idToken: token(nonce, { sub: "anna-sub", email: "Anna@TUM.de" }) });
    expect(res.statusCode).toBe(303);
    expect(res.headers.location).toBe("/tum/lti/complete");
    const done = cookieValue(res, "__Host-vetta_lti_done");
    expect(cookiesOf(res).find((c) => c.startsWith("__Host-vetta_lti_done="))).toContain("SameSite=Lax; Max-Age=120");
    expect(db.state.identities).toHaveLength(1);
    expect(db.state.identities[0]).toMatchObject({ tenant_id: 3, platform_id: 1, user_id: "u-anna" });
    expect(JSON.stringify(db.state.identities)).not.toContain("anna-sub");
    expect(mockLog).toHaveBeenCalledWith(expect.objectContaining({ type: "lti_link", payload: { reason: "email" } }));

    const r1 = await call("redeem", { body: {}, headers: { ...json, cookie: `__Host-vetta_lti_done=${done}` } });
    expect(r1.statusCode).toBe(200);
    expect(r1.body).toEqual({ status: "ok", ticket: "ticket-for-clerk_anna", next: "/tum" });
    expect(clerk.signInTokens.createSignInToken).toHaveBeenCalledWith({ userId: "clerk_anna", expiresInSeconds: 60 });
    const r2 = await call("redeem", { body: {}, headers: { ...json, cookie: `__Host-vetta_lti_done=${done}` } });
    expect(r2.statusCode).toBe(401);
  });

  it("a later launch by the same sub signs in the linked user, never anyone else", async () => {
    await linkAnna();
    const { state, nonce } = await login();
    // Same sub, but the email claim now names Bob: the linked identity wins.
    const res = await launch({ state, idToken: token(nonce, { sub: "anna-sub", email: "bob@tum.de" }) });
    const done = cookieValue(res, "__Host-vetta_lti_done");
    const r = await call("redeem", { body: {}, headers: { ...json, cookie: `__Host-vetta_lti_done=${done}` } });
    expect(r.body.ticket).toBe("ticket-for-clerk_anna");
    expect(mockVerifiedEmail).toHaveBeenCalledTimes(1);
  });

  // The no-staff-by-email rule holds for the link's whole life, not just its creation.
  it("an email-asserted link is re-checked each launch: promoted to advisor → no ticket until one sign-in confirms it", async () => {
    await linkAnna();
    expect(db.state.identities[0].linked_via).toBe("email");
    db.state.memberships.push({ user_id: "u-anna", tenant_id: 4, role: "advisor" });
    const r = await launchAndRedeem("anna-sub");
    expect(r.body.status).toBe("needs_link");
    expect(r.body.ticket).toBeUndefined();
    expect(clerk.signInTokens.createSignInToken).not.toHaveBeenCalled();

    // Someone else signed in cannot take the link over.
    mockSession.mockResolvedValue({ clerkId: "clerk_bob" });
    const stolen = await completeLink(r);
    expect(stolen.statusCode).toBe(409);
    expect(stolen.body.error).toBe("wrong_account");
    expect(db.state.identities[0].linked_via).toBe("email");

    // Anna signs in once: the link becomes user-confirmed and auto-redeems again.
    mockSession.mockResolvedValue({ clerkId: "clerk_anna" });
    const ok = await completeLink(await launchAndRedeem("anna-sub"));
    expect(ok.body).toEqual({ status: "ok", next: "/tum" });
    expect(db.state.identities).toEqual([expect.objectContaining({ user_id: "u-anna", linked_via: "signin" })]);
    expect(mockLog).toHaveBeenCalledWith(
      expect.objectContaining({ type: "lti_link", payload: { reason: "confirmed" } })
    );
    expect((await launchAndRedeem("anna-sub")).body.ticket).toBe("ticket-for-clerk_anna");
  });

  it("an email-asserted link of a platform owner is re-checked each launch (Clerk-verified address on the allowlist)", async () => {
    await linkAnna();
    // users.email no longer matches the allowlist: the Clerk-verified address alone decides.
    db.state.users.find((u) => u.id === "u-anna").email = "anna-old@tum.de";
    process.env.PLATFORM_OWNER_EMAILS = "anna@tum.de";
    mockVerifiedEmail.mockResolvedValue("anna@tum.de");
    const r = await launchAndRedeem("anna-sub");
    expect(r.body.status).toBe("needs_link");
    expect(clerk.signInTokens.createSignInToken).not.toHaveBeenCalled();
  });

  it("made a platform owner between launch and redeem: no ticket for the email-asserted link", async () => {
    const done = await linkAnna();
    process.env.PLATFORM_OWNER_EMAILS = "anna@tum.de";
    const r = await call("redeem", { body: {}, headers: { ...json, cookie: `__Host-vetta_lti_done=${done}` } });
    expect(r.body.status).toBe("needs_link");
    expect(r.body.ticket).toBeUndefined();
    expect(clerk.signInTokens.createSignInToken).not.toHaveBeenCalled();
  });

  it("owner check unavailable (Clerk outage) on an email-asserted link: needs a sign-in, never a ticket", async () => {
    const done = await linkAnna();
    db.state.users.find((u) => u.id === "u-anna").email = "anna-old@tum.de";
    process.env.PLATFORM_OWNER_EMAILS = "ops@x.org";
    mockVerifiedEmail.mockRejectedValue(new OwnerAuthUnavailableError(new Error("clerk down")));
    const r = await call("redeem", { body: {}, headers: { ...json, cookie: `__Host-vetta_lti_done=${done}` } });
    expect(r.body.status).toBe("needs_link");
    expect(clerk.signInTokens.createSignInToken).not.toHaveBeenCalled();
  });

  it("promoted between launch and redeem: the email-asserted link mints no ticket, one sign-in confirms it", async () => {
    const done = await linkAnna(); // handoff already carries u-anna
    db.state.memberships.find((m) => m.user_id === "u-anna").role = "advisor";
    const r = await call("redeem", { body: {}, headers: { ...json, cookie: `__Host-vetta_lti_done=${done}` } });
    expect(r.body.status).toBe("needs_link");
    expect(r.body.ticket).toBeUndefined();
    expect(clerk.signInTokens.createSignInToken).not.toHaveBeenCalled();
    mockSession.mockResolvedValue({ clerkId: "clerk_anna" });
    expect((await completeLink(r)).body).toEqual({ status: "ok", next: "/tum" });
    expect(db.state.identities[0].linked_via).toBe("signin");
  });

  it("framed: renders the card with frame-ancestors = the platform origins and no X-Frame-Options; open → cookie → redeem", async () => {
    const { state, nonce } = await login();
    mockVerifiedEmail.mockResolvedValueOnce("anna@tum.de");
    const res = await launch({
      state,
      idToken: token(nonce, {
        sub: "anna-sub",
        email: "anna@tum.de",
        [CLAIM.custom]: { vetta_target: "guide:MW0007" },
      }),
      dest: "iframe",
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers["x-frame-options"]).toBeUndefined();
    const csp = res.headers["content-security-policy"];
    expect(csp).toContain(`frame-ancestors ${ISS_A}`);
    expect(csp).toContain("default-src 'none'");
    expect(csp).toMatch(/script-src 'nonce-[A-Za-z0-9+/=]+'/);
    expect(res.body).toContain("Thermodynamics");
    expect(res.body).toContain('action="/api/lti/open" target="_blank"');
    const h = /name="h" value="([A-Za-z0-9_-]{43})"/.exec(res.body)[1];

    // Redeem before open: no cookie yet.
    expect((await call("redeem", { body: {}, headers: json })).statusCode).toBe(401);
    // A cross-site page cannot plant the value (login CSRF).
    const evil = await call("open", { body: { h }, headers: { origin: "https://evil.example" } });
    expect(evil.statusCode).toBe(403);
    const noOrigin = await call("open", { body: { h } });
    expect(noOrigin.statusCode).toBe(403);

    const opened = await call("open", { body: { h }, headers: { origin: ORIGIN } });
    expect(opened.statusCode).toBe(303);
    expect(opened.headers.location).toBe("/tum/lti/complete");
    expect(opened.headers["x-frame-options"]).toBe("DENY");
    const done = cookieValue(opened, "__Host-vetta_lti_done");
    expect(done).toBe(h);
    const r = await call("redeem", { body: {}, headers: { ...json, cookie: `__Host-vetta_lti_done=${done}` } });
    expect(r.body).toMatchObject({ status: "ok", next: "/tum/guide/course/MW0007" });
  });

  it("framed: the card still works 10 minutes later (15 min), the top-level hand-off lasts 2 min", async () => {
    const framed = await login();
    const card = await launch({ state: framed.state, idToken: token(framed.nonce), dest: "iframe" });
    const h = /name="h" value="([A-Za-z0-9_-]{43})"/.exec(card.body)[1];
    const top = await login();
    const topRes = await launch({ state: top.state, idToken: token(top.nonce) });
    const done = cookieValue(topRes, "__Host-vetta_lti_done");
    db.state.now += 10 * 60 * 1000;
    expect((await call("open", { body: { h }, headers: { origin: ORIGIN } })).statusCode).toBe(303);
    const late = await call("redeem", { body: {}, headers: { ...json, cookie: `__Host-vetta_lti_done=${done}` } });
    expect(late.statusCode).toBe(401);
  });

  it("framed with the state cookie blocked (third-party cookies): the blocked notice, no hand-off", async () => {
    const { state, nonce } = await login();
    const res = await launch({ state, idToken: token(nonce), cookie: null, dest: "iframe" });
    expect(res.statusCode).toBe(403);
    expect(res.body).toContain("Your browser blocked this sign-in");
    expect(res.headers["content-security-policy"]).toContain(`frame-ancestors ${ISS_A}`);
    expect(db.state.transactions.some((t) => t.kind === "handoff")).toBe(false);
  });

  it("a state cookie from another login (different browser) is refused like a missing one", async () => {
    const a = await login();
    const b = await login();
    const res = await launch({ state: a.state, idToken: token(a.nonce), cookie: b.state });
    expect(res.statusCode).toBe(403);
  });

  it("two launches started in one browser (two tabs) each keep their own state cookie", async () => {
    const a = await login();
    const b = await login();
    const both = `${ltiLoginCookieName(a.state)}=${a.state}; ${ltiLoginCookieName(b.state)}=${b.state}`;
    const ra = await launch({ state: a.state, idToken: token(a.nonce), cookieHeader: both });
    const rb = await launch({ state: b.state, idToken: token(b.nonce), cookieHeader: both });
    expect(ra.statusCode).toBe(303);
    expect(rb.statusCode).toBe(303);
    // Each launch clears only its own state cookie.
    expect(cookiesOf(ra)).toContainEqual(
      expect.stringMatching(new RegExp(`^${ltiLoginCookieName(a.state)}=;.*Max-Age=0$`))
    );
    expect(cookiesOf(ra).some((c) => c.startsWith(`${ltiLoginCookieName(b.state)}=`))).toBe(false);
  });

  it("login keeps the number of state cookies bounded: the oldest ones are cleared", async () => {
    const held = [];
    for (let i = 0; i < 6; i++) held.push((await login()).state);
    const header = held.map((st) => `${ltiLoginCookieName(st)}=${st}`).join("; ");
    const res = await call("login", {
      method: "GET",
      query: { iss: ISS_A, client_id: "client-abc", login_hint: "h", target_link_uri: LAUNCH },
      headers: { cookie: header },
    });
    const set = cookiesOf(res);
    const cleared = set.filter((c) => c.includes("Max-Age=0"));
    // 6 held + 1 new, at most 4 kept: the 3 listed first (oldest) are cleared.
    expect(cleared.map((c) => c.split("=")[0])).toEqual(held.slice(0, 3).map(ltiLoginCookieName));
    expect(set.filter((c) => c.includes("Max-Age=600"))).toHaveLength(1);
  });

  it("German locale claim → German card", async () => {
    const { state, nonce } = await login();
    const res = await launch({
      state,
      idToken: token(nonce, { [CLAIM.launchPresentation]: { locale: "de-DE" } }),
      dest: "iframe",
    });
    expect(res.body).toContain("In Vetta öffnen");
    expect(res.body).toContain("Öffnet sich in einem neuen Tab.");
    expect(res.body).toContain('lang="de"');
  });

  it("timetable target ends on the planner's timetable view", async () => {
    const { state, nonce } = await login();
    mockVerifiedEmail.mockResolvedValueOnce("anna@tum.de");
    const res = await launch({
      state,
      idToken: token(nonce, { sub: "anna-sub", email: "anna@tum.de", [CLAIM.custom]: { vetta_target: "timetable" } }),
    });
    const done = cookieValue(res, "__Host-vetta_lti_done");
    const r = await call("redeem", { body: {}, headers: { ...json, cookie: `__Host-vetta_lti_done=${done}` } });
    expect(r.body.next).toBe("/tum?view=timetable");
  });

  it("with the study guide off for the tenant, a guide target falls back to the planner (no course on the card)", async () => {
    db.state.tenants[0].feature_flags = { lti: true };
    const { state, nonce } = await login();
    mockVerifiedEmail.mockResolvedValueOnce("anna@tum.de");
    const card = await launch({
      state,
      idToken: token(nonce, {
        sub: "anna-sub",
        email: "anna@tum.de",
        [CLAIM.custom]: { vetta_target: "guide:MW0007" },
      }),
      dest: "iframe",
    });
    expect(card.body).not.toContain("Thermodynamics");
    const h = /name="h" value="([A-Za-z0-9_-]{43})"/.exec(card.body)[1];
    const opened = await call("open", { body: { h }, headers: { origin: ORIGIN } });
    const done = cookieValue(opened, "__Host-vetta_lti_done");
    const r = await call("redeem", { body: {}, headers: { ...json, cookie: `__Host-vetta_lti_done=${done}` } });
    expect(r.body.next).toBe("/tum");
  });

  it("a guide target is resolved in the platform's tenant only; unknown codes fall back to the planner", async () => {
    for (const target of ["guide:SECRET1", "guide:../owner", "javascript:alert(1)"]) {
      const { state, nonce } = await login();
      mockVerifiedEmail.mockResolvedValueOnce("anna@tum.de");
      const res = await launch({
        state,
        idToken: token(nonce, { sub: "anna-sub", email: "anna@tum.de", [CLAIM.custom]: { vetta_target: target } }),
      });
      const done = cookieValue(res, "__Host-vetta_lti_done");
      const r = await call("redeem", { body: {}, headers: { ...json, cookie: `__Host-vetta_lti_done=${done}` } });
      expect(r.body.next).toBe("/tum");
    }
  });
});

// ── launch: rejections ───────────────────────────────────────────────────────

describe("launch — rejections never yield a hand-off", () => {
  const noHandoff = () => expect(db.state.transactions.some((t) => t.kind === "handoff")).toBe(false);

  it("a replayed state (second POST of the same launch) is refused", async () => {
    const { state, nonce } = await login();
    const idToken = token(nonce);
    await launch({ state, idToken });
    const again = await launch({ state, idToken });
    expect(again.statusCode).toBe(401);
    // Still inside the LMS iframe: the notice must be framable there, or the student sees nothing.
    expect(again.headers["content-security-policy"]).toContain(`frame-ancestors ${ISS_A}`);
    expect(again.headers["x-frame-options"]).toBeUndefined();
    expect(again.body).toContain("This link has expired");
  });

  it("an expired state still names its platform: the notice is framable by that platform only", async () => {
    const { state, nonce } = await login();
    db.state.now += 11 * 60 * 1000;
    const res = await launch({ state, idToken: token(nonce), dest: "iframe" });
    expect(res.statusCode).toBe(401);
    expect(res.headers["content-security-policy"]).toContain(`frame-ancestors ${ISS_A}`);
    expect(res.headers["content-security-policy"]).not.toContain(ISS_B);
  });

  it("a state no platform can be found for gets a minimal framable notice with nothing in it but the message", async () => {
    const res = await launch({ state: "x".repeat(43), idToken: "a.b.c", dest: "iframe" });
    expect(res.statusCode).toBe(401);
    expect(res.headers["x-frame-options"]).toBeUndefined();
    const csp = res.headers["content-security-policy"];
    expect(csp).toContain("frame-ancestors https:");
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("form-action 'none'");
    expect(csp).not.toContain("script-src");
    expect(res.body).toContain("This link has expired");
    expect(res.body).not.toMatch(/<form|<script|<a /);
  });

  it("a replayed id_token against a fresh state fails the nonce check", async () => {
    const first = await login();
    const idToken = token(first.nonce);
    await launch({ state: first.state, idToken });
    db.state.transactions = db.state.transactions.filter((t) => t.kind !== "handoff");
    const second = await login();
    const res = await launch({ state: second.state, idToken });
    expect(res.statusCode).toBe(401);
    expect(mockLog).toHaveBeenCalledWith(
      expect.objectContaining({ type: "lti_reject", payload: { code: "nonce_invalid" } })
    );
    noHandoff();
  });

  it("an expired login transaction is refused", async () => {
    const { state, nonce } = await login();
    db.state.now += 11 * 60 * 1000;
    expect((await launch({ state, idToken: token(nonce) })).statusCode).toBe(401);
    noHandoff();
  });

  it.each([
    [
      "a bad signature (another key under our kid)",
      (n) => mintIdToken({ ...keysB, kid: keysA.kid }, baseClaims({ nonce: n, iss: ISS_A })),
      "signature_invalid",
    ],
    ["an unknown kid", (n) => token(n, {}, keysB), "unknown_kid"],
    ["a wrong aud", (n) => token(n, { aud: "someone-else" }), "claims_invalid"],
    ["an expired token", (n) => token(n, { exp: Math.floor(Date.now() / 1000) - 120 }), "token_expired"],
    ["an unknown deployment", (n) => token(n, { [CLAIM.deploymentId]: "99" }), "deployment_unknown"],
    ["a missing id_token", () => undefined, "token_invalid"],
  ])("refuses %s, logging the code only", async (_l, mint, code) => {
    const { state, nonce } = await login();
    const res = await launch({ state, idToken: mint(nonce) });
    expect(res.statusCode).toBe(401);
    expect(res.body).toContain("Vetta could not verify this launch.");
    expect(mockLog).toHaveBeenCalledWith({ db, type: "lti_reject", tenantId: 3, userId: null, payload: { code } });
    noHandoff();
  });

  it("cross-tenant: a token from tenant B's platform cannot complete a login begun at tenant A", async () => {
    const { state, nonce } = await login();
    // Signed by B's real key, B's issuer: A's keyset does not hold that kid.
    const signedByB = mintIdToken(keysB, baseClaims({ nonce, iss: ISS_B }));
    expect((await launch({ state, idToken: signedByB })).statusCode).toBe(401);
    // Even with A's key, naming B's issuer fails the iss check.
    const second = await login();
    const wrongIss = mintIdToken(keysA, baseClaims({ nonce: second.nonce, iss: ISS_B }));
    expect((await launch({ state: second.state, idToken: wrongIss })).statusCode).toBe(401);
    noHandoff();
    expect(db.state.identities).toHaveLength(0);
  });

  it("the platform switched off between login and launch → 404", async () => {
    const { state, nonce } = await login();
    db.state.platforms[0].status = "off";
    expect((await launch({ state, idToken: token(nonce) })).statusCode).toBe(404);
  });

  it("LTI_SUBJECT_KEY_V1 removed mid-login → the platform is dark (404), never an unkeyed subject", async () => {
    const { state, nonce } = await login();
    delete process.env.LTI_SUBJECT_KEY_V1;
    expect((await launch({ state, idToken: token(nonce) })).statusCode).toBe(404);
    noHandoff();
    expect(db.state.identities).toHaveLength(0);
  });
});

// ── a half-configured tool stays dark (parity with sso isUsable) ────────────

describe("missing secrets", () => {
  it.each([
    ["LTI_SUBJECT_KEY_V1 unset", () => delete process.env.LTI_SUBJECT_KEY_V1],
    ["LTI_TOOL_KEY_CURRENT unset", () => delete process.env.LTI_TOOL_KEY_CURRENT],
    ["LTI_TOOL_KEY_CURRENT unparsable", () => (process.env.LTI_TOOL_KEY_CURRENT = "not a pem")],
  ])("%s: login answers the SAME 404 as an unknown platform, before any redirect", async (_l, apply) => {
    apply();
    const { res } = await login();
    expect(res.statusCode).toBe(404);
    expect(res.body).toEqual({ error: "not_found" });
    expect(db.state.transactions).toHaveLength(0);
  });
});

// ── one browser, two students (cookie supersession, parity with the sso ACS) ─

const PENDING_CLEAR = /^__Host-vetta_lti_pending=; .*Max-Age=0$/;
const DONE_CLEAR = /^__Host-vetta_lti_done=; .*Max-Age=0$/;

describe("superseded cookies", () => {
  it("a top-level launch clears a pending link an earlier launch left in this browser", async () => {
    const { pending } = await pendingFlow();
    expect(pending).toBeTruthy();
    const { state, nonce } = await login();
    const res = await launch({ state, idToken: token(nonce, { sub: "other-sub" }) });
    expect(res.statusCode).toBe(303);
    expect(cookiesOf(res).some((c) => PENDING_CLEAR.test(c))).toBe(true);
  });

  it("the framed card's open clears a pending link too", async () => {
    await pendingFlow();
    const { state, nonce } = await login();
    const card = await launch({ state, idToken: token(nonce, { sub: "other-sub" }), dest: "iframe" });
    const h = /name="h" value="([A-Za-z0-9_-]{43})"/.exec(card.body)[1];
    const opened = await call("open", { body: { h }, headers: { origin: ORIGIN } });
    expect(opened.statusCode).toBe(303);
    expect(cookiesOf(opened).some((c) => PENDING_CLEAR.test(c))).toBe(true);
  });

  it("a hand-off that signs in clears any pending link", async () => {
    const { pending } = await pendingFlow();
    const done = await linkAnna();
    const r = await call("redeem", { body: {}, headers: { ...json, cookie: `__Host-vetta_lti_done=${done}` } });
    expect(r.body.status).toBe("ok");
    expect(cookiesOf(r).some((c) => PENDING_CLEAR.test(c))).toBe(true);
    expect(pending).toBeTruthy();
  });

  it("redeem holding BOTH a hand-off and a pending cookie honours neither and spends both", async () => {
    const { pending } = await pendingFlow();
    const done = await linkAnna();
    const both = `__Host-vetta_lti_done=${done}; __Host-vetta_lti_pending=${pending}`;
    for (const body of [{}, { peek: true }]) {
      const r = await call("redeem", { body, headers: { ...json, cookie: both } });
      expect(r.statusCode).toBe(401);
      expect(r.body).toEqual({ status: "error", error: "state_invalid" });
      expect(cookiesOf(r).some((c) => PENDING_CLEAR.test(c))).toBe(true);
      expect(cookiesOf(r).some((c) => DONE_CLEAR.test(c))).toBe(true);
    }
    expect(clerk.signInTokens.createSignInToken).not.toHaveBeenCalled();
    // Both spent: neither cookie alone works afterwards, and the pending one links nobody.
    const onlyDone = await call("redeem", { body: {}, headers: { ...json, cookie: `__Host-vetta_lti_done=${done}` } });
    expect(onlyDone.statusCode).toBe(401);
    mockSession.mockResolvedValue({ clerkId: "clerk_bob" });
    const link = await call("complete-link", {
      body: {},
      headers: { ...json, cookie: `__Host-vetta_lti_pending=${pending}` },
    });
    expect(link.statusCode).toBe(401);
    expect(db.state.identities.map((i) => i.user_id)).toEqual(["u-anna"]);
  });
});

describe("launch failures the student sees", () => {
  it("a Clerk outage during the email check answers inside the LMS frame (503), never a bare 500", async () => {
    mockVerifiedEmail.mockRejectedValueOnce(new OwnerAuthUnavailableError("clerk down"));
    const { state, nonce } = await login();
    const res = await launch({
      state,
      idToken: token(nonce, { sub: "anna-sub", email: "anna@tum.de" }),
      dest: "iframe",
    });
    expect(res.statusCode).toBe(503);
    expect(res.headers["content-security-policy"]).toContain(`frame-ancestors ${ISS_A}`);
    expect(res.body).toContain("Vetta is temporarily unavailable");
    expect(mockIncident).toHaveBeenCalledTimes(1);
    expect(db.state.transactions.some((t) => t.kind === "handoff")).toBe(false);
    expect(db.state.identities).toHaveLength(0);
  });

  it("the switch question's peek gives the hand-off 15 minutes, so a slow Continue still signs in", async () => {
    const done = await linkAnna();
    const cookie = `__Host-vetta_lti_done=${done}`;
    const peek = await call("redeem", { body: { peek: true }, headers: { ...json, cookie } });
    expect(peek.body.status).toBe("handoff");
    expect(cookiesOf(peek).find((c) => c.startsWith("__Host-vetta_lti_done="))).toMatch(
      new RegExp(`^__Host-vetta_lti_done=${done}; .*SameSite=Lax; Max-Age=900$`)
    );
    db.state.now += 5 * 60 * 1000;
    const r = await call("redeem", { body: {}, headers: { ...json, cookie } });
    expect(r.body.status).toBe("ok");
  });

  it("the peek extends a hand-off ONCE: repeated peeks never keep it alive past 15 minutes", async () => {
    const done = await linkAnna();
    const cookie = `__Host-vetta_lti_done=${done}`;
    const row = () => db.state.transactions.find((t) => t.kind === "handoff");
    await call("redeem", { body: { peek: true }, headers: { ...json, cookie } });
    const firstExpiry = row().expires_at;
    for (let i = 0; i < 3; i++) {
      db.state.now += 10 * 60 * 1000;
      const again = await call("redeem", { body: { peek: true }, headers: { ...json, cookie } });
      if (i === 0) expect(cookiesOf(again).some((c) => c.includes("Max-Age=900"))).toBe(false);
    }
    expect(row().expires_at).toBe(firstExpiry);
    expect((await call("redeem", { body: {}, headers: { ...json, cookie } })).statusCode).toBe(401);
  });
});

// ── platform owners never sign in through an LMS (register OPEN-26) ─────────

describe("platform owners", () => {
  const ownerHash = (sub) =>
    subjectHash({ providerId: 1, subjectSource: "lti-sub", subject: sub, keyPrefix: "LTI_SUBJECT_KEY_V" });
  beforeEach(() => {
    // Anna proved her account by signing in once: a sign-in-confirmed link, never re-checked as email-made.
    db.state.identities.push({
      id: 950,
      tenant_id: 3,
      platform_id: 1,
      user_id: "u-anna",
      subject_hash: ownerHash("anna-sub"),
      subject_key_version: 1,
      linked_via: "signin",
    });
  });

  it("a linked owner gets 403 vetta_sign_in_required, never a ticket; the hand-off is spent", async () => {
    db.state.users.find((u) => u.id === "u-anna").email = "anna@tum.de";
    process.env.PLATFORM_OWNER_EMAILS = "anna@tum.de";
    const r = await launchAndRedeem("anna-sub");
    expect(r.statusCode).toBe(403);
    expect(r.body).toEqual({ status: "error", error: "vetta_sign_in_required" });
    expect(clerk.signInTokens.createSignInToken).not.toHaveBeenCalled();
    expect(cookiesOf(r).some((c) => /^__Host-vetta_lti_done=; .*Max-Age=0$/.test(c))).toBe(true);
  });

  it("decided on a fresh Clerk read of the verified address, not users.email or a cached value", async () => {
    db.state.users.find((u) => u.id === "u-anna").email = "anna-old@tum.de";
    process.env.PLATFORM_OWNER_EMAILS = "anna@tum.de";
    mockVerifiedEmail.mockResolvedValue("anna@tum.de");
    const r = await launchAndRedeem("anna-sub");
    expect(r.body.error).toBe("vetta_sign_in_required");
    expect(mockVerifiedEmail).toHaveBeenCalledWith("clerk_anna", { fresh: true });
  });

  it("a Clerk outage during the owner check refuses too (fail closed)", async () => {
    db.state.users.find((u) => u.id === "u-anna").email = "anna-old@tum.de";
    process.env.PLATFORM_OWNER_EMAILS = "ops@x.org";
    mockVerifiedEmail.mockRejectedValue(new OwnerAuthUnavailableError(new Error("clerk down")));
    const r = await launchAndRedeem("anna-sub");
    expect(r.statusCode).toBe(403);
    expect(clerk.signInTokens.createSignInToken).not.toHaveBeenCalled();
  });

  it("a non-owner student with the same link still signs in", async () => {
    process.env.PLATFORM_OWNER_EMAILS = "ops@x.org";
    mockVerifiedEmail.mockResolvedValue("anna@tum.de");
    expect((await launchAndRedeem("anna-sub")).body.ticket).toBe("ticket-for-clerk_anna");
  });
});

// ── pending link (F3: no account creation) ──────────────────────────────────

async function pendingFlow(over = {}) {
  const { state, nonce } = await login();
  const res = await launch({ state, idToken: token(nonce, { sub: "new-sub", email: "carla@tum.de", ...over }) });
  const done = cookieValue(res, "__Host-vetta_lti_done");
  const r = await call("redeem", { body: {}, headers: { ...json, cookie: `__Host-vetta_lti_done=${done}` } });
  return { r, pending: cookieValue(r, "__Host-vetta_lti_pending") };
}

// The pending link is bound to the person (parity with sso CTL-35): never
// attached to whatever account happens to be signed in on this browser.
describe("pending link binding", () => {
  const signIn = (clerkId, verified) => {
    mockSession.mockResolvedValue({ clerkId });
    mockVerifiedEmail.mockImplementation(async (id) => (id === clerkId ? verified : null));
  };
  const finish = (pending) =>
    call("complete-link", { body: {}, headers: { ...json, cookie: `__Host-vetta_lti_pending=${pending}` } });

  beforeEach(() => {
    db.state.users.push({ id: "u-carla", clerk_id: "clerk_carla", email: "carla.private@gmail.com" });
    db.state.memberships.push({ user_id: "u-carla", tenant_id: 3 });
  });

  it("bound to the launch's email: another signed-in student is refused, nothing spent, the owner of the address finishes", async () => {
    const { pending } = await pendingFlow(); // email claim carla@tum.de, no Vetta account holds it
    expect(db.state.transactions.find((t) => t.kind === "pending").pending_email_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(db.state.transactions)).not.toContain("carla@tum.de");

    signIn("clerk_bob", "bob@tum.de");
    const stolen = await finish(pending);
    expect(stolen.statusCode).toBe(409);
    expect(stolen.body).toEqual({ status: "error", error: "wrong_account" });
    expect(db.state.identities).toHaveLength(0);

    // Carla's Vetta account uses a private address, but Clerk has verified carla@tum.de as primary.
    signIn("clerk_carla", "Carla@TUM.de");
    const ok = await finish(pending);
    expect(ok.body).toEqual({ status: "ok", next: "/tum" });
    expect(db.state.identities).toEqual([expect.objectContaining({ user_id: "u-carla", linked_via: "signin" })]);
  });

  it("an unverified or missing Clerk email never matches", async () => {
    const { pending } = await pendingFlow();
    signIn("clerk_carla", null);
    expect((await finish(pending)).body.error).toBe("wrong_account");
    expect(db.state.identities).toHaveLength(0);
  });

  it("a verified SECONDARY address proves it too, read live from Clerk", async () => {
    const { pending } = await pendingFlow();
    signIn("clerk_carla", "carla.private@gmail.com");
    mockVerifiedEmails.mockImplementation(async (id) =>
      id === "clerk_carla" ? ["carla.private@gmail.com", "carla@tum.de"] : []
    );
    expect((await finish(pending)).body).toEqual({ status: "ok", next: "/tum" });
    expect(mockVerifiedEmails).toHaveBeenCalledWith("clerk_carla");
  });

  it("a key rotation inside the pending lifetime: a binding written under LTI_SUBJECT_KEY_V2 still matches", async () => {
    const { pending } = await pendingFlow();
    process.env.LTI_SUBJECT_KEY_V2 = "test-lti-subject-key-2";
    // An instance already on V2 wrote this row: its binding and its key version say so.
    db.state.transactions.find((t) => t.kind === "pending").pending_key_version = 2;
    db.state.transactions.find((t) => t.kind === "pending").pending_email_hash = createHmac(
      "sha256",
      "test-lti-subject-key-2"
    )
      .update("email\ncarla@tum.de", "utf8")
      .digest("hex");
    signIn("clerk_carla", "carla@tum.de");
    expect((await finish(pending)).body).toEqual({ status: "ok", next: "/tum" });
  });

  it("identity decisions read Clerk live: the email auto-link and the owner check skip the 5-minute cache", async () => {
    await linkAnna();
    expect(mockVerifiedEmail).toHaveBeenCalledWith("clerk_anna", { fresh: true });
    mockVerifiedEmail.mockClear();
    db.state.users.find((u) => u.id === "u-anna").email = "anna-old@tum.de";
    process.env.PLATFORM_OWNER_EMAILS = "ops@x.org";
    mockVerifiedEmail.mockResolvedValue("anna@tum.de");
    await launchAndRedeem("anna-sub");
    expect(mockVerifiedEmail).toHaveBeenCalledWith("clerk_anna", { fresh: true });
    expect(mockVerifiedEmail.mock.calls.every((c) => c[1]?.fresh === true)).toBe(true);
  });

  const v2Hash = (email) =>
    createHmac("sha256", "test-lti-subject-key-2").update(`email\n${email}`, "utf8").digest("hex");
  const pendingRow = () => db.state.transactions.find((t) => t.kind === "pending");

  it("the pending row records the key version its hashes were made with", async () => {
    await pendingFlow();
    expect(pendingRow().pending_key_version).toBe(1);
    expect(db.state.transactions.find((t) => t.kind === "handoff").pending_key_version).toBe(1);
  });

  it("complete-link compares under exactly the row's key version and writes the identity under it", async () => {
    const { pending } = await pendingFlow();
    process.env.LTI_SUBJECT_KEY_V2 = "test-lti-subject-key-2";
    // A V1 row whose binding happens to be a V2 hash: no scan of other versions.
    pendingRow().pending_email_hash = v2Hash("carla@tum.de");
    signIn("clerk_carla", "carla@tum.de");
    expect((await finish(pending)).body.error).toBe("wrong_account");
    // Written by an instance on V2: both hashes and the version say so.
    pendingRow().pending_key_version = 2;
    expect((await finish(pending)).body).toEqual({ status: "ok", next: "/tum" });
    expect(db.state.identities[0]).toMatchObject({ user_id: "u-carla", subject_key_version: 2 });
  });

  it("a row with no key version (written before the column existed) falls back to every configured version", async () => {
    const { pending } = await pendingFlow();
    process.env.LTI_SUBJECT_KEY_V2 = "test-lti-subject-key-2";
    pendingRow().pending_key_version = null;
    pendingRow().pending_email_hash = v2Hash("carla@tum.de");
    signIn("clerk_carla", "carla@tum.de");
    expect((await finish(pending)).body).toEqual({ status: "ok", next: "/tum" });
  });

  it("redeem's re-confirmation carries the identity's own key version", async () => {
    const done = await linkAnna();
    db.state.identities[0].subject_key_version = 2;
    db.state.memberships.find((m) => m.user_id === "u-anna").role = "advisor";
    const r = await call("redeem", { body: {}, headers: { ...json, cookie: `__Host-vetta_lti_done=${done}` } });
    expect(r.body.status).toBe("needs_link");
    expect(pendingRow().pending_key_version).toBe(2);
  });

  // The LTI hash of a platform `sub` under one key version, as an instance on that version stores it.
  const ltiHash = (sub, version) =>
    subjectHash({ providerId: 1, subjectSource: "lti-sub", subject: sub, version, keyPrefix: "LTI_SUBJECT_KEY_V" });

  it("the pending row carries the subject's hash under every configured key version", async () => {
    process.env.LTI_SUBJECT_KEY_V2 = "test-lti-subject-key-2";
    await pendingFlow();
    expect(pendingRow().pending_subject_hashes).toEqual([ltiHash("new-sub", 1), ltiHash("new-sub", 2)]);
    expect(pendingRow().pending_subject_hash).toBe(ltiHash("new-sub", 1));
  });

  it("linked meanwhile under ANOTHER key version: another user's link wins (409), never a second identity", async () => {
    process.env.LTI_SUBJECT_KEY_V2 = "test-lti-subject-key-2";
    const { pending } = await pendingFlow();
    // An instance on V2 linked the same platform user to Bob in the meantime.
    db.state.identities.push({
      id: 900,
      tenant_id: 3,
      platform_id: 1,
      user_id: "u-bob",
      subject_hash: ltiHash("new-sub", 2),
      subject_key_version: 2,
      linked_via: "signin",
    });
    signIn("clerk_carla", "carla@tum.de");
    const r = await finish(pending);
    expect(r.statusCode).toBe(409);
    expect(r.body.error).toBe("already_linked");
    expect(db.state.identities).toHaveLength(1);
  });

  it("linked meanwhile under another key version to the SAME user: confirmed in place, still one row", async () => {
    process.env.LTI_SUBJECT_KEY_V2 = "test-lti-subject-key-2";
    const { pending } = await pendingFlow();
    db.state.identities.push({
      id: 901,
      tenant_id: 3,
      platform_id: 1,
      user_id: "u-carla",
      subject_hash: ltiHash("new-sub", 2),
      subject_key_version: 2,
      linked_via: "email",
    });
    signIn("clerk_carla", "carla@tum.de");
    expect((await finish(pending)).body).toEqual({ status: "ok", next: "/tum" });
    expect(db.state.identities).toEqual([
      expect.objectContaining({ id: 901, user_id: "u-carla", subject_key_version: 2, linked_via: "signin" }),
    ]);
  });

  it("a launch never re-keys a row DOWN (rollback: the row is on V2, current is 1)", async () => {
    process.env.LTI_SUBJECT_KEY_V2 = "test-lti-subject-key-2";
    db.state.identities.push({
      id: 902,
      tenant_id: 3,
      platform_id: 1,
      user_id: "u-anna",
      subject_hash: ltiHash("anna-sub", 2),
      subject_key_version: 2,
      linked_via: "signin",
    });
    expect((await launchAndRedeem("anna-sub")).body.ticket).toBe("ticket-for-clerk_anna");
    expect(db.state.identities[0]).toMatchObject({ subject_hash: ltiHash("anna-sub", 2), subject_key_version: 2 });
  });

  it("a re-confirmation at launch names the hash and version the row is actually stored under", async () => {
    process.env.LTI_SUBJECT_KEY_V2 = "test-lti-subject-key-2";
    db.state.identities.push({
      id: 903,
      tenant_id: 3,
      platform_id: 1,
      user_id: "u-anna",
      subject_hash: ltiHash("anna-sub", 2),
      subject_key_version: 2,
      linked_via: "email",
    });
    db.state.memberships.find((m) => m.user_id === "u-anna").role = "advisor";
    const r = await launchAndRedeem("anna-sub");
    expect(r.body.status).toBe("needs_link");
    expect(pendingRow()).toMatchObject({ pending_subject_hash: ltiHash("anna-sub", 2), pending_key_version: 2 });
    signIn("clerk_anna", "anna@tum.de");
    expect((await finish(cookieValue(r, "__Host-vetta_lti_pending"))).body).toEqual({ status: "ok", next: "/tum" });
    expect(db.state.identities).toEqual([expect.objectContaining({ id: 903, linked_via: "signin" })]);
  });

  it("email auto-link: a link made meanwhile under ANOTHER key version stops the insert (no second identity)", async () => {
    process.env.LTI_SUBJECT_KEY_V2 = "test-lti-subject-key-2";
    db.state.users.find((u) => u.id === "u-anna").email = "anna@tum.de";
    // The race: between the launch's lookup and the insert, an instance on V2
    // links this platform user to Bob (the Clerk check runs in that window).
    mockVerifiedEmail.mockImplementationOnce(async () => {
      db.state.identities.push({
        id: 904,
        tenant_id: 3,
        platform_id: 1,
        user_id: "u-bob",
        subject_hash: ltiHash("raced-sub", 2),
        subject_key_version: 2,
        linked_via: "signin",
      });
      return "anna@tum.de";
    });
    const { state, nonce } = await login();
    const res = await launch({ state, idToken: token(nonce, { sub: "raced-sub", email: "anna@tum.de" }) });
    expect(res.statusCode).toBe(303);
    expect(db.state.identities).toEqual([expect.objectContaining({ id: 904, user_id: "u-bob" })]);
    expect(db.state.transactions.find((t) => t.kind === "handoff").user_id).toBeNull();
  });

  it("a launch without an email claim cannot be linked by signing in: redeem says email_required, no pending cookie", async () => {
    const { r, pending } = await pendingFlow({ email: undefined });
    expect(r.statusCode).toBe(409);
    expect(r.body).toEqual({ status: "error", error: "email_required" });
    expect(pending).toBeNull();
    expect(db.state.transactions.some((t) => t.kind === "pending")).toBe(false);
  });

  it("a re-confirmation (email-made link, owner now staff) finishes only for its owner, and a refusal spends nothing", async () => {
    await linkAnna();
    db.state.memberships.find((m) => m.user_id === "u-anna").role = "advisor";
    const r = await launchAndRedeem("anna-sub");
    const pending = cookieValue(r, "__Host-vetta_lti_pending");
    signIn("clerk_bob", "anna@tum.de"); // even Bob holding Anna's address: the identity names Anna
    const stolen = await finish(pending);
    expect(stolen.statusCode).toBe(409);
    expect(stolen.body.error).toBe("wrong_account");
    signIn("clerk_anna", "anna@tum.de");
    expect((await finish(pending)).body).toEqual({ status: "ok", next: "/tum" });
    expect(db.state.identities[0]).toMatchObject({ user_id: "u-anna", linked_via: "signin" });
  });
});

describe("pending link", () => {
  it("no identity and no email match: needs_link, never a new account", async () => {
    const { r, pending } = await pendingFlow();
    expect(r.body).toEqual({
      status: "needs_link",
      provider: { en: "TUM Moodle", de: "TUM-Moodle" },
      canCreate: false,
    });
    expect(pending).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(db.state.users).toHaveLength(2);
    // Reload of the completion page: still needs_link from the pending cookie.
    const again = await call("redeem", {
      body: {},
      headers: { ...json, cookie: `__Host-vetta_lti_pending=${pending}` },
    });
    expect(again.body.status).toBe("needs_link");
  });

  it("complete-link needs a Clerk session, JSON and membership of the platform's tenant", async () => {
    const { pending } = await pendingFlow();
    const cookie = `__Host-vetta_lti_pending=${pending}`;
    mockSession.mockResolvedValue(null);
    expect((await call("complete-link", { body: {}, headers: { ...json, cookie } })).statusCode).toBe(401);
    expect((await call("complete-link", { body: "x", headers: { cookie } })).statusCode).toBe(415);

    mockSession.mockResolvedValue({ clerkId: "clerk_bob" });
    mockVerifiedEmail.mockResolvedValue("carla@tum.de"); // Bob's Clerk-verified primary is the launch's address
    const ok = await call("complete-link", { body: {}, headers: { ...json, cookie } });
    expect(ok.body).toEqual({ status: "ok", next: "/tum" });
    expect(db.state.identities).toEqual([expect.objectContaining({ tenant_id: 3, platform_id: 1, user_id: "u-bob" })]);
    // Single use.
    expect((await call("complete-link", { body: {}, headers: { ...json, cookie } })).statusCode).toBe(401);
  });

  it("a sign-in-confirmed link is not re-checked: staff who linked by signing in keep auto-redeem", async () => {
    mockSession.mockResolvedValue({ clerkId: "clerk_bob" });
    mockVerifiedEmail.mockResolvedValue("carla@tum.de");
    await completeLink((await pendingFlow()).r);
    expect(db.state.identities[0].linked_via).toBe("signin");
    db.state.memberships.find((m) => m.user_id === "u-bob").role = "admin";
    expect((await launchAndRedeem("new-sub")).body.ticket).toBe("ticket-for-clerk_bob");
  });

  it("a non-member of the tenant cannot attach the identity", async () => {
    db.state.users.push({ id: "u-eve", clerk_id: "clerk_eve", email: "eve@x.org" });
    db.state.memberships.push({ user_id: "u-eve", tenant_id: 4 });
    const { pending } = await pendingFlow();
    mockSession.mockResolvedValue({ clerkId: "clerk_eve" });
    const res = await call("complete-link", {
      body: {},
      headers: { ...json, cookie: `__Host-vetta_lti_pending=${pending}` },
    });
    expect(res.statusCode).toBe(403);
    expect(res.body.error).toBe("not_member");
    expect(db.state.identities).toHaveLength(0);
  });

  it("a user who already holds an identity on this platform cannot take a second one", async () => {
    await linkAnna();
    const { pending } = await pendingFlow();
    mockSession.mockResolvedValue({ clerkId: "clerk_anna" });
    mockVerifiedEmail.mockResolvedValue("carla@tum.de");
    const res = await call("complete-link", {
      body: {},
      headers: { ...json, cookie: `__Host-vetta_lti_pending=${pending}` },
    });
    expect(res.statusCode).toBe(409);
    expect(res.body.error).toBe("user_has_identity");
  });

  it.each([
    ["Clerk's verified address differs", () => mockVerifiedEmail.mockResolvedValueOnce("other@tum.de")],
    ["the address's domain is not allowed", () => (db.state.platforms[0].allowed_email_domains = ["mytum.de"])],
    ["link_by_email is off", () => (db.state.platforms[0].link_by_email = false)],
    [
      "the email holder is not a member of this tenant",
      () => (db.state.memberships = db.state.memberships.filter((m) => m.user_id !== "u-anna")),
    ],
    // The email claim is the platform profile's word: never enough for a staff session.
    [
      "the email holder is an admin of this tenant",
      () => {
        db.state.memberships.find((m) => m.user_id === "u-anna").role = "admin";
      },
    ],
    [
      "the email holder is an advisor on another tenant",
      () => db.state.memberships.push({ user_id: "u-anna", tenant_id: 4, role: "advisor" }),
    ],
    // A platform owner holds no staff membership — often a plain student one — yet
    // passes requireOwner/isOwner everywhere: the email claim must never reach that session.
    ["the email holder is a platform owner", () => (process.env.PLATFORM_OWNER_EMAILS = "ops@x.org, ANNA@tum.de")],
  ])("no auto-link when %s", async (_l, arrange) => {
    arrange();
    mockVerifiedEmail.mockResolvedValue("anna@tum.de");
    const { r } = await pendingFlow({ sub: "anna-sub", email: "anna@tum.de" });
    expect(r.body.status).toBe("needs_link");
    expect(db.state.identities).toHaveLength(0);
  });
});

// ── deep linking ─────────────────────────────────────────────────────────────

async function deepLinkLaunch({ cookie, ...over } = {}) {
  const { state, nonce } = await login();
  return launch({
    state,
    idToken: token(nonce, { ...baseClaims({ nonce, messageType: MESSAGE.deepLinking, iss: ISS_A }), ...over }),
    cookie: cookie === undefined ? state : cookie,
    dest: "iframe",
  });
}

describe("deep linking", () => {
  it("an instructor gets the picker with this tenant's courses only", async () => {
    const res = await deepLinkLaunch();
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain("Choose what to add");
    expect(res.body).toContain("MW0007");
    expect(res.body).not.toContain("SECRET1");
    expect(res.headers["content-security-policy"]).toContain(`frame-ancestors ${ISS_A}`);
  });

  it("the same browser binding as a resource link: no state cookie, or another login's, gets the blocked notice", async () => {
    for (const cookie of [null, "y".repeat(43)]) {
      const res = await deepLinkLaunch({ cookie });
      expect(res.statusCode).toBe(403);
      expect(res.body).toContain("Your browser blocked this sign-in");
      expect(res.headers["content-security-policy"]).toContain(`frame-ancestors ${ISS_A}`);
    }
    expect(db.state.transactions.some((t) => t.kind === "deeplink")).toBe(false);
  });

  it("an expired picker answers inside the platform's frame", async () => {
    const picker = await deepLinkLaunch();
    const t = /name="t" value="([A-Za-z0-9_-]{43})"/.exec(picker.body)[1];
    db.state.now += 16 * 60 * 1000;
    const res = await call("deeplink-submit", { body: { t, target: "planner" }, headers: { origin: ORIGIN } });
    expect(res.statusCode).toBe(401);
    expect(res.headers["content-security-policy"]).toContain(`frame-ancestors ${ISS_A}`);
  });

  it("with the study guide off, the picker offers the planner only and refuses a guide target", async () => {
    db.state.tenants[0].feature_flags = { lti: true };
    const picker = await deepLinkLaunch();
    expect(picker.statusCode).toBe(200);
    expect(picker.body).toContain('value="planner"');
    expect(picker.body).not.toContain("guide:");
    expect(picker.body).not.toContain("MW0007");
    const t = /name="t" value="([A-Za-z0-9_-]{43})"/.exec(picker.body)[1];
    const res = await call("deeplink-submit", { body: { t, target: "guide:MW0007" }, headers: { origin: ORIGIN } });
    expect(res.statusCode).toBe(400);
  });

  it("a learner is refused", async () => {
    const res = await deepLinkLaunch({ [CLAIM.roles]: ["http://purl.imsglobal.org/vocab/lis/v2/membership#Learner"] });
    expect(res.statusCode).toBe(403);
    expect(db.state.transactions.some((t) => t.kind === "deeplink")).toBe(false);
  });

  it("a return URL outside the platform's origins is refused", async () => {
    const res = await deepLinkLaunch({
      [CLAIM.deepLinkingSettings]: {
        deep_link_return_url: "https://evil.example/return",
        accept_types: ["ltiResourceLink"],
      },
    });
    expect(res.statusCode).toBe(400);
  });

  it("submit signs an LtiDeepLinkingResponse verifiable against our JWKS and auto-posts it to the platform", async () => {
    const picker = await deepLinkLaunch();
    const t = /name="t" value="([A-Za-z0-9_-]{43})"/.exec(picker.body)[1];
    const res = await call("deeplink-submit", { body: { t, target: "guide:MW0007" }, headers: { origin: ORIGIN } });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-security-policy"]).toContain(`form-action 'self' ${ISS_A}`);
    expect(res.body).toContain(`action="${ISS_A}/mod/lti/contentitem_return.php"`);
    const jwt = /name="JWT" value="([^"]+)"/.exec(res.body)[1];

    const jwks = await call("jwks", { method: "GET" });
    const pub = createPublicKey({ key: jwks.body.keys[0], format: "jwk" });
    const jws = decodeJws(jwt);
    expect(jws.header.kid).toBe(jwks.body.keys[0].kid);
    expect(cryptoVerify("RSA-SHA256", Buffer.from(jws.signingInput), pub, jws.signature)).toBe(true);
    expect(jws.payload).toMatchObject({
      iss: "client-abc",
      aud: ISS_A,
      [CLAIM.messageType]: "LtiDeepLinkingResponse",
      [CLAIM.version]: "1.3.0",
      [CLAIM.deploymentId]: "1",
      [CLAIM.deepLinkData]: "opaque-platform-data",
      [CLAIM.contentItems]: [
        {
          type: "ltiResourceLink",
          title: "MW0007 Thermodynamics",
          url: LAUNCH,
          custom: { vetta_target: "guide:MW0007" },
        },
      ],
    });
    expect(jws.payload.exp - jws.payload.iat).toBe(300);

    // Single use, and same-origin only.
    expect(
      (await call("deeplink-submit", { body: { t, target: "planner" }, headers: { origin: ORIGIN } })).statusCode
    ).toBe(401);
    expect(
      (await call("deeplink-submit", { body: { t, target: "planner" }, headers: { origin: ISS_A } })).statusCode
    ).toBe(403);
  });

  it("submit refuses another tenant's course code", async () => {
    const picker = await deepLinkLaunch();
    const t = /name="t" value="([A-Za-z0-9_-]{43})"/.exec(picker.body)[1];
    const res = await call("deeplink-submit", { body: { t, target: "guide:SECRET1" }, headers: { origin: ORIGIN } });
    expect(res.statusCode).toBe(400);
  });

  it("a refused target does not spend the picker: the teacher can pick again", async () => {
    const picker = await deepLinkLaunch();
    const t = /name="t" value="([A-Za-z0-9_-]{43})"/.exec(picker.body)[1];
    const bad = await call("deeplink-submit", { body: { t, target: "guide:SECRET1" }, headers: { origin: ORIGIN } });
    expect(bad.statusCode).toBe(400);
    const ok = await call("deeplink-submit", { body: { t, target: "planner" }, headers: { origin: ORIGIN } });
    expect(ok.statusCode).toBe(200);
    expect(ok.body).toContain('name="JWT"');
  });

  it("an empty-string data value is echoed back unchanged, not dropped", async () => {
    const picker = await deepLinkLaunch({
      [CLAIM.deepLinkingSettings]: {
        deep_link_return_url: `${ISS_A}/mod/lti/contentitem_return.php`,
        accept_types: ["ltiResourceLink"],
        data: "",
      },
    });
    const t = /name="t" value="([A-Za-z0-9_-]{43})"/.exec(picker.body)[1];
    const res = await call("deeplink-submit", { body: { t, target: "planner" }, headers: { origin: ORIGIN } });
    const jws = decodeJws(/name="JWT" value="([^"]+)"/.exec(res.body)[1]);
    expect(jws.payload[CLAIM.deepLinkData]).toBe("");
  });

  it("a placement that does not accept ltiResourceLink is refused up front, before the picker", async () => {
    const res = await deepLinkLaunch({
      [CLAIM.deepLinkingSettings]: {
        deep_link_return_url: `${ISS_A}/mod/lti/contentitem_return.php`,
        accept_types: ["link", "html"],
      },
    });
    expect(res.statusCode).toBe(401);
    expect(res.body).toContain("Vetta could not verify this launch.");
    expect(db.state.transactions.some((t) => t.kind === "deeplink")).toBe(false);
  });

  it("submit without a tool key answers 503 lti_key_missing", async () => {
    delete process.env.LTI_TOOL_KEY_CURRENT;
    const res = await call("deeplink-submit", {
      body: { t: "x".repeat(43), target: "planner" },
      headers: { origin: ORIGIN },
    });
    expect(res.statusCode).toBe(503);
    expect(res.body).toEqual({ error: "lti_key_missing" });
  });
});

// ── jwks / config / router ───────────────────────────────────────────────────

describe("jwks, config and the router", () => {
  it("jwks publishes public RSA keys with a 1 h cache and 503s without a key", async () => {
    const res = await call("jwks", { method: "GET" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("public, max-age=3600");
    expect(res.body.keys[0]).not.toHaveProperty("d");
    expect(res.body.keys[0]).toMatchObject({ kty: "RSA", alg: "RS256", use: "sig" });
    delete process.env.LTI_TOOL_KEY_CURRENT;
    expect((await call("jwks", { method: "GET" })).statusCode).toBe(503);
  });

  it("config lists the URLs a Moodle admin enters", async () => {
    const res = await call("config", { method: "GET", query: { platform: "moodle" } });
    expect(res.body).toMatchObject({
      toolUrl: LAUNCH,
      initiateLoginUrl: `${ORIGIN}/api/lti/login`,
      redirectionUris: [LAUNCH],
      publicKeysetUrl: `${ORIGIN}/api/lti/jwks`,
      defaultLaunchContainer: "New window",
    });
    expect((await call("config", { method: "GET", query: { platform: "canvas" } })).statusCode).toBe(404);
  });

  it("unknown actions and prototype keys 404; wrong methods 405; every JSON answer is unframable", async () => {
    for (const action of ["nope", "__proto__", "constructor"]) {
      const res = await call(action);
      expect(res.statusCode).toBe(404);
      expect(res.headers["x-frame-options"]).toBe("DENY");
      expect(res.headers["content-security-policy"]).toContain("frame-ancestors 'none'");
    }
    expect((await call("launch", { method: "GET" })).statusCode).toBe(405);
    expect((await call("jwks", { method: "POST" })).statusCode).toBe(405);
  });

  it("rate-limits per action and stops when the limiter says so", async () => {
    await call("jwks", { method: "GET" });
    expect(mockRateLimit).toHaveBeenCalledWith(expect.anything(), expect.anything(), "lti-jwks", 300, "10 m", 600000);
    mockRateLimit.mockResolvedValueOnce(true);
    const res = await call("login", { method: "GET" });
    expect(db.state.transactions).toHaveLength(0);
    expect(res.headers.location).toBeUndefined();
  });

  it("redeem { peek: true } names the platform without spending the hand-off", async () => {
    const { state, nonce } = await login();
    const res = await launch({ state, idToken: token(nonce) });
    const cookie = `__Host-vetta_lti_done=${cookieValue(res, "__Host-vetta_lti_done")}`;
    const peek = await call("redeem", { body: { peek: true }, headers: { ...json, cookie } });
    expect(peek.statusCode).toBe(200);
    expect(peek.body).toEqual({ status: "handoff", provider: { en: "TUM Moodle", de: "TUM-Moodle" } });
    // Nothing spent; the only cookie is the same hand-off with a longer life.
    expect(cookiesOf(peek)).toEqual([
      expect.stringMatching(/^__Host-vetta_lti_done=[A-Za-z0-9_-]{43}; .*Max-Age=900$/),
    ]);
    expect(cookieValue(peek, "__Host-vetta_lti_done")).toBe(cookie.split("=")[1]);
    // Still redeemable afterwards.
    expect((await call("redeem", { body: {}, headers: { ...json, cookie } })).body.status).toBe("needs_link");
    expect((await call("redeem", { body: { peek: true }, headers: { ...json, cookie } })).statusCode).toBe(401);
  });

  it("redeem requires JSON", async () => {
    expect((await call("redeem", { body: "a=1" })).statusCode).toBe(415);
  });
});

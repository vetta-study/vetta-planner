// Identity resolution (university-login spec §8.5, §12.2 "Identity"): every
// row of the table in both modes, two concurrent first logins → one identity,
// Clerk form_identifier_exists → pending_link, compensating Clerk delete.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockVerifiedEmail = vi.fn();
const { OwnerAuthUnavailableError } = vi.hoisted(() => ({ OwnerAuthUnavailableError: class extends Error {} }));
vi.mock("../clerkVerifiedEmail.js", () => ({
  getVerifiedClerkEmail: (...a) => mockVerifiedEmail(...a),
  getClerkClient: () => null,
  OwnerAuthUnavailableError,
}));
const mockLog = vi.fn();
vi.mock("../logServerEvent.js", () => ({ logServerEvent: (...a) => mockLog(...a) }));

import { attachPendingIdentity, emailLinkNeedsConfirmation, resolveIdentity } from "./identity.js";
import { SsoReject } from "./saml.js";
import { subjectHash } from "./subjectHash.js";
import { makeFakeDb, providerFixture } from "./testing/fakeDb.js";

const env = { SSO_SUBJECT_KEY_V1: "identity-test-key" };
const TENANT = 3;
const OTHER_TENANT = 4;

let db;
let clerk;
let clerkSeq;

function emailProvider(over = {}) {
  return {
    id: 11,
    tenantId: TENANT,
    subjectSource: "persistent-nameid",
    identityMode: "email",
    linkByEmail: true,
    ...over,
  };
}
const pseudoProvider = (over = {}) =>
  emailProvider({ id: 12, identityMode: "pseudonymous", linkByEmail: false, ...over });

const ident = (over = {}) => ({ subject: "nameid-1", mail: "max@tum.de", affiliations: ["student"], ...over });
const hashOf = (subject, providerId = 11) =>
  subjectHash({ providerId, subjectSource: "persistent-nameid", subject, env });

function addUser(id, { email = "", clerkId = `user_${id}`, tenant = TENANT, role = "student" } = {}) {
  db.state.users.push({ id, clerk_id: clerkId, email, name: null });
  if (tenant != null) db.state.memberships.push({ user_id: id, tenant_id: tenant, role });
}

function addIdentity(userId, { linkedVia = "email", providerId = 11, subject = "nameid-1" } = {}) {
  db.state.identities.push({
    id: db.state.identities.length + 1,
    tenant_id: TENANT,
    provider_id: providerId,
    user_id: userId,
    subject_hash: hashOf(subject, providerId),
    subject_key_version: 1,
    linked_via: linkedVia,
    affiliations: [],
    last_login_at: 0,
  });
}

function resolve(over = {}) {
  return resolveIdentity({ db, clerk, tenantId: TENANT, provider: emailProvider(), identity: ident(), env, ...over });
}

async function rejection(promise) {
  return promise.then(
    () => null,
    (e) => e
  );
}

let savedOwners;
beforeEach(() => {
  savedOwners = process.env.PLATFORM_OWNER_EMAILS;
  delete process.env.PLATFORM_OWNER_EMAILS;
  mockVerifiedEmail.mockReset();
  mockLog.mockReset();
  db = makeFakeDb();
  db.state.tenants.push({ id: TENANT, slug: "tum" }, { id: OTHER_TENANT, slug: "other" });
  db.state.providers.push(
    providerFixture({ id: 11, tenant_id: TENANT }),
    providerFixture({ id: 12, tenant_id: TENANT, slug: "pseudo", identity_mode: "pseudonymous" }),
    providerFixture({ id: 13, tenant_id: OTHER_TENANT, slug: "fixture" })
  );
  clerkSeq = 0;
  clerk = {
    users: {
      createUser: vi.fn(async () => {
        await Promise.resolve();
        clerkSeq += 1;
        return { id: `user_new_${clerkSeq}` };
      }),
      deleteUser: vi.fn(async () => ({})),
    },
  };
});

afterEach(() => {
  if (savedOwners === undefined) delete process.env.PLATFORM_OWNER_EMAILS;
  else process.env.PLATFORM_OWNER_EMAILS = savedOwners;
});

describe("row 1 — an identity exists for (provider, subject)", () => {
  for (const [mode, provider] of [
    ["email", () => emailProvider()],
    ["pseudonymous", () => pseudoProvider()],
  ]) {
    it(`${mode}: signs in as its user and refreshes last_login_at and affiliations`, async () => {
      addUser("u1");
      const p = provider();
      db.state.identities.push({
        id: 1,
        tenant_id: TENANT,
        provider_id: p.id,
        user_id: "u1",
        subject_hash: hashOf("nameid-1", p.id),
        subject_key_version: 1,
        affiliations: [],
        last_login_at: 0,
      });
      const out = await resolve({ provider: p, identity: ident({ affiliations: ["student", "member"] }) });
      expect(out).toEqual({ status: "ok", userId: "u1", reason: "existing" });
      expect(db.state.identities[0]).toMatchObject({
        affiliations: ["student", "member"],
        last_login_at: db.state.now,
      });
      expect(clerk.users.createUser).not.toHaveBeenCalled();
    });
  }

  // An email-asserted link never outlives the account being a plain student:
  // promoted (on ANY tenant) or made a platform owner → one interactive sign-in.
  const privileged = [
    ["promoted to advisor on this tenant", () => (db.state.memberships[0].role = "advisor")],
    [
      "admin on another tenant",
      () => db.state.memberships.push({ user_id: "u1", tenant_id: OTHER_TENANT, role: "admin" }),
    ],
    ["a platform owner by users.email", () => (process.env.PLATFORM_OWNER_EMAILS = "ops@x.org, MAX@tum.de")],
    [
      "a platform owner by Clerk-verified email",
      () => {
        process.env.PLATFORM_OWNER_EMAILS = "boss@vetta.study";
        mockVerifiedEmail.mockResolvedValue("boss@vetta.study");
      },
    ],
    [
      "the owner check is unavailable (Clerk outage)",
      () => {
        process.env.PLATFORM_OWNER_EMAILS = "ops@x.org";
        mockVerifiedEmail.mockRejectedValue(new OwnerAuthUnavailableError("down"));
      },
    ],
  ];
  for (const [label, seed] of privileged) {
    it(`an email-made link whose user is now ${label} → pending_link, never a session`, async () => {
      addUser("u1", { email: "max@tum.de" });
      addIdentity("u1", { linkedVia: "email" });
      seed();
      const out = await resolve();
      expect(out).toMatchObject({ status: "pending_link", emailTaken: true, hash: hashOf("nameid-1") });
      expect(db.state.identities).toHaveLength(1);
      expect(db.state.identities[0].linked_via).toBe("email");
    });
  }

  for (const linkedVia of ["signin", "created"]) {
    it(`a '${linkedVia}' link keeps signing in a privileged user (it never rested on an email claim)`, async () => {
      addUser("u1", { email: "max@tum.de", role: "admin" });
      addIdentity("u1", { linkedVia });
      process.env.PLATFORM_OWNER_EMAILS = "max@tum.de";
      expect(await resolve()).toEqual({ status: "ok", userId: "u1", reason: "existing" });
    });
  }

  it("an email-made link of a plain student keeps signing in", async () => {
    addUser("u1", { email: "max@tum.de" });
    db.state.memberships.push({ user_id: "u1", tenant_id: OTHER_TENANT, role: "student" });
    addIdentity("u1", { linkedVia: "email" });
    process.env.PLATFORM_OWNER_EMAILS = "ops@x.org";
    mockVerifiedEmail.mockResolvedValue("max@tum.de");
    expect(await resolve()).toEqual({ status: "ok", userId: "u1", reason: "existing" });
  });

  it("an identity of another tenant's provider is never found", async () => {
    addUser("u9", { tenant: OTHER_TENANT });
    db.state.identities.push({
      id: 9,
      tenant_id: OTHER_TENANT,
      provider_id: 13,
      user_id: "u9",
      subject_hash: hashOf("nameid-1", 11),
      subject_key_version: 1,
      affiliations: [],
    });
    const out = await resolve({ provider: emailProvider({ linkByEmail: false }) });
    expect(out.reason).toBe("created");
    expect(db.state.log.find((l) => l.text.startsWith("select i.id")).params.slice(0, 2)).toEqual([TENANT, 11]);
  });
});

describe("row 2 — the flow started from 'Connect university login'", () => {
  for (const [mode, provider] of [
    ["email", () => emailProvider()],
    ["pseudonymous", () => pseudoProvider()],
  ]) {
    it(`${mode}: attaches to that user when they are a member here and have no identity yet`, async () => {
      addUser("u1", { email: mode === "email" ? "private@gmail.com" : "s-abcdefgh@anon.vetta.study" });
      const out = await resolve({ provider: provider(), linkUserId: "u1" });
      expect(out).toEqual({ status: "ok", userId: "u1", reason: "link_intent" });
      expect(db.state.identities).toHaveLength(1);
      expect(db.state.identities[0].linked_via).toBe("signin");
      expect(clerk.users.createUser).not.toHaveBeenCalled();
    });
  }

  it("the signed-in owner of an email-made link reconnecting confirms it (linked_via → signin)", async () => {
    addUser("u1", { email: "max@tum.de", role: "advisor" });
    addIdentity("u1", { linkedVia: "email" });
    expect(await resolve({ linkUserId: "u1" })).toEqual({ status: "ok", userId: "u1", reason: "existing" });
    expect(db.state.identities[0].linked_via).toBe("signin");
    expect(await resolve()).toEqual({ status: "ok", userId: "u1", reason: "existing" });
  });

  it("refuses a link target that is not a member of this tenant", async () => {
    addUser("u1", { tenant: OTHER_TENANT });
    const err = await rejection(resolve({ linkUserId: "u1" }));
    expect(err).toBeInstanceOf(SsoReject);
    expect(err.code).toBe("not_available");
    expect(db.state.identities).toHaveLength(0);
  });

  it("refuses when the user already has an identity for this provider", async () => {
    addUser("u1");
    db.state.identities.push({
      id: 1,
      tenant_id: TENANT,
      provider_id: 11,
      user_id: "u1",
      subject_hash: hashOf("other"),
      subject_key_version: 1,
    });
    const err = await rejection(resolve({ linkUserId: "u1" }));
    expect(err.code).toBe("already_linked");
  });

  it("row 6: refuses when this subject is linked to another user", async () => {
    addUser("u1");
    addUser("u2");
    db.state.identities.push({
      id: 1,
      tenant_id: TENANT,
      provider_id: 11,
      user_id: "u2",
      subject_hash: hashOf("nameid-1"),
      subject_key_version: 1,
    });
    const err = await rejection(resolve({ linkUserId: "u1" }));
    expect(err.code).toBe("already_linked");
  });
});

describe("row 3 — auto-link by verified email (email mode)", () => {
  it("links the one users row whose Clerk primary verified email matches and who is a member here", async () => {
    addUser("u1", { email: "Max@TUM.de" });
    mockVerifiedEmail.mockResolvedValue("max@tum.de");
    const out = await resolve();
    expect(out).toEqual({ status: "ok", userId: "u1", reason: "email" });
    expect(db.state.identities).toEqual([expect.objectContaining({ user_id: "u1", linked_via: "email" })]);
    expect(mockVerifiedEmail).toHaveBeenCalledWith("user_u1", { fresh: true }); // live: it decides identity;
    expect(mockLog).toHaveBeenCalledWith(expect.objectContaining({ type: "sso_link", payload: { reason: "email" } }));
    expect(clerk.users.createUser).not.toHaveBeenCalled();
  });

  const pendingCases = [
    [
      "link_by_email is off",
      () => emailProvider({ linkByEmail: false }),
      "max@tum.de",
      () => addUser("u1", { email: "max@tum.de" }),
    ],
    ["the Clerk address is not verified", () => emailProvider(), null, () => addUser("u1", { email: "max@tum.de" })],
    [
      "the Clerk primary address differs",
      () => emailProvider(),
      "other@tum.de",
      () => addUser("u1", { email: "max@tum.de" }),
    ],
    [
      "the user is not a member of this tenant",
      () => emailProvider(),
      "max@tum.de",
      () => addUser("u1", { email: "max@tum.de", tenant: OTHER_TENANT }),
    ],
    [
      "the holder is an advisor on this tenant",
      () => emailProvider(),
      "max@tum.de",
      () => addUser("u1", { email: "max@tum.de", role: "advisor" }),
    ],
    [
      "the holder is an admin on another tenant (a Clerk session is global)",
      () => emailProvider(),
      "max@tum.de",
      () => {
        addUser("u1", { email: "max@tum.de" });
        db.state.memberships.push({ user_id: "u1", tenant_id: OTHER_TENANT, role: "admin" });
      },
    ],
    [
      // An owner holds no staff membership — often a plain student one — yet passes every owner gate.
      "the holder is a platform owner",
      () => {
        process.env.PLATFORM_OWNER_EMAILS = "ops@x.org, MAX@tum.de";
        return emailProvider();
      },
      "max@tum.de",
      () => addUser("u1", { email: "max@tum.de" }),
    ],
    [
      "two users rows hold the address",
      () => emailProvider(),
      "max@tum.de",
      () => {
        addUser("u1", { email: "max@tum.de" });
        addUser("u2", { email: "max@tum.de" });
      },
    ],
  ];
  for (const [label, provider, verified, seed] of pendingCases) {
    it(`row 4: ${label} → pending_link, nothing written`, async () => {
      seed();
      mockVerifiedEmail.mockResolvedValue(verified);
      const out = await resolve({ provider: provider() });
      expect(out).toMatchObject({ status: "pending_link", emailTaken: true, hash: hashOf("nameid-1") });
      expect(db.state.identities).toHaveLength(0);
      expect(clerk.users.createUser).not.toHaveBeenCalled();
    });
  }

  it("a Clerk outage throws — never falls through to creating a second account", async () => {
    addUser("u1", { email: "max@tum.de" });
    mockVerifiedEmail.mockRejectedValue(new Error("owner auth dependency unavailable"));
    await expect(resolve()).rejects.toThrow(/unavailable/);
    expect(clerk.users.createUser).not.toHaveBeenCalled();
  });
});

describe("row 5 — nothing matches: create", () => {
  it("email mode: Clerk user with the university mail and no password → users (no name) → student membership → identity", async () => {
    const out = await resolve();
    expect(out).toEqual({ status: "ok", userId: expect.any(String), reason: "created" });
    expect(clerk.users.createUser).toHaveBeenCalledWith({
      emailAddress: ["max@tum.de"],
      skipPasswordRequirement: true,
    });
    expect(db.state.users).toEqual([{ id: out.userId, clerk_id: "user_new_1", email: "max@tum.de", name: null }]);
    expect(db.state.memberships).toEqual([{ user_id: out.userId, tenant_id: TENANT, role: "student" }]);
    expect(db.state.identities).toEqual([
      expect.objectContaining({ tenant_id: TENANT, provider_id: 11, user_id: out.userId, linked_via: "created" }),
    ]);
    expect(mockLog).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "auth_sign_up",
        payload: expect.objectContaining({ has_email: true, has_name: false }),
      })
    );
  });

  it("pseudonymous mode: a synthetic @anon.vetta.study Clerk user, no mail anywhere, no key row", async () => {
    const out = await resolve({ provider: pseudoProvider(), identity: ident({ mail: "leaked@tudelft.nl" }) });
    expect(out.reason).toBe("created");
    const [params] = clerk.users.createUser.mock.calls[0];
    expect(params.emailAddress[0]).toMatch(/^s-[0-9a-z]{8}@anon\.vetta\.study$/);
    expect(JSON.stringify(db.state)).not.toContain("leaked@tudelft.nl");
    expect(db.state.users[0]).toMatchObject({ name: null });
    expect(db.state.log.some((l) => l.text.includes("pseudonymous_credentials"))).toBe(false);
  });

  it("pseudonymous mode retries a colliding synthetic address", async () => {
    clerk.users.createUser
      .mockRejectedValueOnce({ errors: [{ code: "form_identifier_exists" }] })
      .mockResolvedValueOnce({ id: "user_retry" });
    const out = await resolve({ provider: pseudoProvider() });
    expect(out.reason).toBe("created");
    expect(clerk.users.createUser).toHaveBeenCalledTimes(2);
  });

  it("email mode: Clerk form_identifier_exists → pending_link, nothing written", async () => {
    clerk.users.createUser.mockRejectedValueOnce({ errors: [{ code: "form_identifier_exists" }] });
    const out = await resolve();
    expect(out).toMatchObject({ status: "pending_link", emailTaken: true });
    expect(clerk.users.createUser).toHaveBeenCalledTimes(1);
    expect(db.state.users).toHaveLength(0);
  });

  it("a failed batch deletes the Clerk user again and writes nothing", async () => {
    db.state.failNextBatch = new Error("neon down");
    await expect(resolve()).rejects.toThrow(/neon down/);
    expect(clerk.users.deleteUser).toHaveBeenCalledWith("user_new_1");
    expect(db.state.users).toHaveLength(0);
    expect(db.state.memberships).toHaveLength(0);
    expect(db.state.identities).toHaveLength(0);
  });

  it("two concurrent first logins → one identity, one user; the loser's Clerk user is deleted", async () => {
    const [a, b] = await Promise.all([
      resolve({ provider: pseudoProvider() }),
      resolve({ provider: pseudoProvider() }),
    ]);
    expect(a.userId).toBe(b.userId);
    expect(db.state.identities).toHaveLength(1);
    expect(db.state.users).toHaveLength(1);
    expect(clerk.users.createUser).toHaveBeenCalledTimes(2);
    expect(clerk.users.deleteUser).toHaveBeenCalledTimes(1);
    expect(new Set([a.reason, b.reason])).toEqual(new Set(["created", "existing"]));
  });
});

describe("attachPendingIdentity (complete-link)", () => {
  const pending = { tenantId: TENANT, providerId: 11, hash: "h".repeat(64), affiliations: ["student"] };

  it("attaches, and a second identical finish is a no-op", async () => {
    addUser("u1");
    await attachPendingIdentity(db, { ...pending, userId: "u1" });
    await attachPendingIdentity(db, { ...pending, userId: "u1" });
    expect(db.state.identities).toHaveLength(1);
    expect(db.state.identities[0].linked_via).toBe("signin");
  });

  it("the owner's sign-in confirms their own email-made link (linked_via → signin)", async () => {
    addUser("u1", { role: "admin" });
    addIdentity("u1", { linkedVia: "email" });
    await attachPendingIdentity(db, { ...pending, hash: hashOf("nameid-1"), userId: "u1" });
    expect(db.state.identities[0].linked_via).toBe("signin");
    expect(mockLog).toHaveBeenCalledWith(
      expect.objectContaining({ type: "sso_link", payload: { reason: "confirmed" } })
    );
  });

  it("refuses when the subject belongs to another user, or the user already has one", async () => {
    addUser("u1");
    addUser("u2");
    await attachPendingIdentity(db, { ...pending, userId: "u2" });
    expect((await rejection(attachPendingIdentity(db, { ...pending, userId: "u1" }))).code).toBe("already_linked");
    expect((await rejection(attachPendingIdentity(db, { ...pending, hash: "z".repeat(64), userId: "u2" }))).code).toBe(
      "already_linked"
    );
  });
});

describe("emailLinkNeedsConfirmation (redeem re-check)", () => {
  const at = { tenantId: TENANT, providerId: 11, userId: "u1" };

  it("returns the subject hash of an email-made link once the user is privileged", async () => {
    addUser("u1", { email: "max@tum.de" });
    addIdentity("u1", { linkedVia: "email" });
    expect(await emailLinkNeedsConfirmation(db, at)).toBeNull();
    db.state.memberships.push({ user_id: "u1", tenant_id: OTHER_TENANT, role: "advisor" });
    expect(await emailLinkNeedsConfirmation(db, at)).toEqual({ hash: hashOf("nameid-1"), version: 1 });
  });

  it("is null for signin and created links, and for a user without an identity", async () => {
    addUser("u1", { role: "admin" });
    expect(await emailLinkNeedsConfirmation(db, at)).toBeNull();
    for (const linkedVia of ["signin", "created"]) {
      db.state.identities = [];
      addIdentity("u1", { linkedVia });
      expect(await emailLinkNeedsConfirmation(db, at)).toBeNull();
    }
  });
});

// sso_transactions (university-login spec §12.2 "Transactions"): single use,
// expiry, wrong kind, missing cookie, purge. The fake DB applies the same
// WHERE conditions the SQL carries; the SQL text itself is asserted too.

import { beforeEach, describe, expect, it } from "vitest";
import { makeFakeDb, providerFixture } from "./testing/fakeDb.js";
import {
  clearCookieHeader,
  consumeTransaction,
  cookieHeader,
  hashNonce,
  insertTransaction,
  KINDS,
  newRequestId,
  peekTransaction,
  purgeExpired,
  readNonce,
  tenantSlugForNonce,
} from "./transactions.js";

let db;
beforeEach(() => {
  db = makeFakeDb();
  db.state.tenants.push({ id: 3, slug: "tum" }, { id: 4, slug: "other" });
  db.state.providers.push(providerFixture());
});

const login = (over = {}) =>
  insertTransaction(db, "login", { tenantId: 3, providerId: 11, requestId: newRequestId(), returnTo: "/tum", ...over });

describe("insert", () => {
  it("stores only sha256(nonce), never the nonce, with the kind's lifetime", async () => {
    const nonce = await login();
    expect(nonce).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const [row] = db.state.transactions;
    expect(row.state_hash).toBe(hashNonce(nonce));
    expect(JSON.stringify(db.state.transactions)).not.toContain(nonce);
    expect(row.expires_at - db.state.now).toBe(600_000);
    expect(db.state.log.at(-1).text).toContain("now() + make_interval(secs => $15)");
  });

  it("cannot point at another tenant's provider (composite FK)", async () => {
    await expect(insertTransaction(db, "login", { tenantId: 4, providerId: 11 })).rejects.toThrow(/provider_fk/);
  });

  it("request ids are '_' + 32 hex", () => {
    expect(newRequestId()).toMatch(/^_[0-9a-f]{32}$/);
  });
});

describe("consume", () => {
  it("is single use", async () => {
    const nonce = await login();
    expect(await consumeTransaction(db, nonce, "login")).toMatchObject({
      tenantId: 3,
      providerId: 11,
      returnTo: "/tum",
    });
    expect(await consumeTransaction(db, nonce, "login")).toBeNull();
  });

  it("refuses an expired row", async () => {
    const nonce = await login();
    db.state.now += KINDS.login.ttlSeconds * 1000 + 1;
    expect(await consumeTransaction(db, nonce, "login")).toBeNull();
  });

  it("refuses the wrong kind (a hand-off cookie cannot finish a login, and vice versa)", async () => {
    const nonce = await login();
    expect(await consumeTransaction(db, nonce, "handoff")).toBeNull();
    expect(await consumeTransaction(db, nonce, "login")).not.toBeNull();
  });

  it("a missing or malformed cookie consumes nothing and never queries", async () => {
    const before = db.state.log.length;
    expect(await consumeTransaction(db, null, "login")).toBeNull();
    expect(await consumeTransaction(db, "short", "login")).toBeNull();
    expect(db.state.log.length).toBe(before);
  });

  it("is one atomic UPDATE carrying every validity rule", async () => {
    await consumeTransaction(db, await login(), "login");
    expect(db.state.log.at(-1).text).toMatch(
      /^update sso_transactions set consumed_at = now\(\) where state_hash = \$1 and kind = \$2 and consumed_at is null and expires_at > now\(\) returning/
    );
  });

  it("peek reads a live row without consuming it", async () => {
    const nonce = await insertTransaction(db, "pending_link", {
      tenantId: 3,
      providerId: 11,
      pendingSubjectHash: "a".repeat(64),
      pendingAffiliations: ["student"],
      pendingEmailTaken: true,
    });
    expect(await peekTransaction(db, nonce, "pending_link")).toMatchObject({
      pendingEmailTaken: true,
      pendingAffiliations: ["student"],
    });
    expect(await consumeTransaction(db, nonce, "pending_link")).not.toBeNull();
    expect(await peekTransaction(db, nonce, "pending_link")).toBeNull();
  });

  it("tenantSlugForNonce finds the tenant of a spent row, for the error page only", async () => {
    const nonce = await login();
    await consumeTransaction(db, nonce, "login");
    expect(await tenantSlugForNonce(db, nonce, "login")).toBe("tum");
    expect(await tenantSlugForNonce(db, "x".repeat(43), "login")).toBeNull();
  });
});

describe("purge", () => {
  it("deletes only rows more than a day past expiry, bounded", async () => {
    await login();
    db.state.now += 600_000 + 86_400_000 + 1;
    await login();
    await purgeExpired(db);
    expect(db.state.transactions).toHaveLength(1);
    expect(db.state.log.at(-1).text).toContain("limit 500");
  });
});

describe("cookies", () => {
  it("are __Host-, Secure, HttpOnly, Path=/; login is SameSite=None 10 min, hand-off Lax 2 min", () => {
    expect(cookieHeader("login", "n")).toBe("__Host-vetta_sso=n; Path=/; Secure; HttpOnly; SameSite=None; Max-Age=600");
    expect(cookieHeader("handoff", "n")).toBe(
      "__Host-vetta_sso_done=n; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=120"
    );
    expect(clearCookieHeader("login")).toContain("Max-Age=0");
  });

  it("reads only a well-formed nonce from its own cookie", () => {
    const n = "A".repeat(43);
    expect(readNonce({ headers: { cookie: `a=b; __Host-vetta_sso=${n}; c=d` } }, "login")).toBe(n);
    expect(readNonce({ headers: { cookie: `__Host-vetta_sso_done=${n}` } }, "login")).toBeNull();
    expect(readNonce({ headers: { cookie: "__Host-vetta_sso=bad value" } }, "login")).toBeNull();
    expect(readNonce({ headers: {} }, "login")).toBeNull();
  });
});

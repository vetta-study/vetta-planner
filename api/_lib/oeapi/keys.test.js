// API key format, parsing and issue validation (docs/integrations/03-spec.md
// §I4.2), the bearer check on top of bearerToken, and the outbound ids (§1.8).

import { describe, expect, it, vi } from "vitest";
import { sha256Hex } from "../bearerToken.js";
import { authenticate, secondsToUtcMidnight } from "./auth.js";
import { ids, isUuid, uuidv5 } from "./ids.js";
import { keyOut, keyStatus, listApiKeys, mintApiKey, parseBearerKey, validateKeyInput } from "./keys.js";

describe("mintApiKey / parseBearerKey", () => {
  it("mints vk_live_<10 base32>_<43 base64url>, keeping only the prefix and sha256 of the whole key", () => {
    const { key, keyPrefix, keyHash } = mintApiKey();
    expect(key).toMatch(/^vk_live_[a-z2-7]{10}_[A-Za-z0-9_-]{43}$/);
    expect(key.startsWith(`${keyPrefix}_`)).toBe(true);
    expect(keyPrefix).toMatch(/^vk_(live|test)_[a-z2-7]{10}$/); // the 0071 CHECK
    expect(keyHash).toBe(sha256Hex(key));
    expect(mintApiKey().keyPrefix).not.toBe(keyPrefix);
  });

  it("parses only a well-formed Bearer key", () => {
    const { key, keyPrefix } = mintApiKey();
    expect(parseBearerKey(`Bearer ${key}`)).toEqual({ key, keyPrefix });
    expect(parseBearerKey(`bearer  ${key}`)).toEqual({ key, keyPrefix });
    for (const bad of [
      undefined,
      "",
      key,
      `Basic ${key}`,
      `Bearer ${key}x`,
      `Bearer ${key} extra`,
      "Bearer vk_live_abc",
    ]) {
      expect(parseBearerKey(bad), String(bad)).toBeNull();
    }
  });
});

describe("validateKeyInput", () => {
  const now = new Date("2026-10-19T00:00:00Z");
  it("accepts a label, a scope subset and an optional future expiry", () => {
    expect(validateKeyInput({ label: " Timetabling ", scopes: ["rooms:read", "rooms:read"] }, now)).toEqual({
      value: { label: "Timetabling", scopes: ["rooms:read"], expiresAt: null },
    });
    expect(
      validateKeyInput({ label: "x", scopes: ["catalogue:read"], expiresAt: "2027-01-01" }, now).value.expiresAt
    ).toEqual(new Date("2027-01-01T23:59:59.999Z"));
  });

  it.each([
    [{ label: "", scopes: ["catalogue:read"] }, /label/],
    [{ label: "x".repeat(81), scopes: ["catalogue:read"] }, /label/],
    [{ label: "x", scopes: [] }, /scopes/],
    [{ label: "x", scopes: ["admin:write"] }, /scopes/],
    [{ label: "x", scopes: "catalogue:read" }, /scopes/],
    [{ label: "x", scopes: ["catalogue:read"], expiresAt: "2026-01-01" }, /expiresAt/],
    [{ label: "x", scopes: ["catalogue:read"], expiresAt: "2031-01-01" }, /expiresAt/],
    [{ label: "x", scopes: ["catalogue:read"], expiresAt: "soon" }, /expiresAt/],
  ])("refuses %j", (input, re) => {
    expect(validateKeyInput(input, now).error).toMatch(re);
  });
});

describe("keyStatus / keyOut", () => {
  it("is revoked, expired or active, and never carries the hash", () => {
    const now = new Date("2026-10-19T00:00:00Z");
    expect(keyStatus({ revokedAt: "2026-01-01" }, now)).toBe("revoked");
    expect(keyStatus({ expiresAt: "2026-10-18" }, now)).toBe("expired");
    expect(keyStatus({ expiresAt: "2026-10-20" }, now)).toBe("active");
    const out = keyOut(
      { id: 1, label: "L", keyPrefix: "vk_live_aaaaaaaaaa", keyHash: "h", scopes: ["rooms:read"] },
      now
    );
    expect(out).not.toHaveProperty("keyHash");
    expect(out.status).toBe("active");
  });
});

describe("authenticate", () => {
  const { key, keyPrefix, keyHash } = mintApiKey();
  const row = { id: 9, tenant_id: 4, key_hash: keyHash, scopes: ["rooms:read"], rate_per_min: 60, daily_cap: 10 };
  const dbWith = (r) => ({ execute: vi.fn(async () => ({ rows: r ? [r] : [] })) });

  it("returns the key and its tenant for the right secret, looked up by prefix", async () => {
    const db = dbWith({ ...row, slug: "tum", feature_flags: { publicApi: true } });
    const out = await authenticate(db, `Bearer ${key}`);
    expect(out.key).toMatchObject({ id: 9, tenantId: 4, scopes: ["rooms:read"] });
    expect(out.tenant).toMatchObject({ id: 4, slug: "tum", featureFlags: { publicApi: true } });
    expect(db.execute).toHaveBeenCalledTimes(1);
  });

  it("is null for a malformed header without touching the db", async () => {
    const db = dbWith(row);
    expect(await authenticate(db, "Bearer nope")).toBeNull();
    expect(db.execute).not.toHaveBeenCalled();
  });

  it.each([
    ["wrong secret", { key_hash: sha256Hex(`${keyPrefix}_${"x".repeat(43)}`) }],
    ["revoked", { revoked_at: "2026-01-01T00:00:00Z" }],
    ["expired", { expires_at: "2020-01-01T00:00:00Z" }],
    ["corrupt stored hash", { key_hash: "not-hex" }],
  ])("is null when %s", async (_n, over) => {
    expect(await authenticate(dbWith({ ...row, ...over }), `Bearer ${key}`)).toBeNull();
  });

  it("counts seconds to the next UTC midnight", () => {
    expect(secondsToUtcMidnight(new Date("2026-10-19T23:59:30Z"))).toBe(30);
  });
});

describe("outbound ids (UUIDv5)", () => {
  it("matches the RFC 9562 test vector", () => {
    expect(uuidv5("www.example.com", "6ba7b810-9dad-11d1-80b4-00c04fd430c8")).toBe(
      "2ed6657d-e927-568b-95e1-2665a8aea6a2"
    );
  });

  it("is stable per (tenant, local key): a rename keeps the id, another tenant never shares it", () => {
    const id = ids.course("tum", 42);
    expect(isUuid(id)).toBe(true);
    expect(ids.course("tum", 42)).toBe(id); // the key is courses.id, not the code
    expect(ids.course("tum-sandbox", 42)).not.toBe(id);
    expect(ids.term("tum", 2026, 1)).not.toBe(ids.offering("tum", 42, 2026, 1));
    expect(isUuid("not-a-uuid")).toBe(false);
  });
});

describe("listApiKeys", () => {
  it("reads the keys and today's usage concurrently", async () => {
    const started = [];
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const run = (name, rows) => {
      started.push(name);
      return gate.then(() => rows);
    };
    const db = {
      select: (cols) =>
        "requests" in cols
          ? { from: () => ({ where: () => run("usage", [{ keyId: 1, requests: 4 }]) }) }
          : { from: () => ({ where: () => ({ orderBy: () => run("keys", [{ id: 1, label: "a" }]) }) }) },
    };
    const pending = listApiKeys(db, 1);
    expect(started.sort()).toEqual(["keys", "usage"]);
    release();
    expect(await pending).toEqual([{ id: 1, label: "a", requestsToday: 4 }]);
  });
});

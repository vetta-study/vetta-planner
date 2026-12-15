// Admin API-key actions (docs/integrations/03-spec.md §I4.6) against the
// in-memory db: both flags gate before any read, the key appears exactly once
// (create response) and its hash never, every read/revoke stays inside
// ctx.tenant, and input validation.

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("drizzle-orm", async () => {
  const { drizzleOps } = await import("../../../tests/helpers/memoryDb.js");
  return drizzleOps(await vi.importActual("drizzle-orm"));
});
vi.mock("../../../db/client.js", async () => ({
  schema: await vi.importActual("../../../db/schema.js"),
  getDb: () => {
    throw new Error("no real db in tests");
  },
}));
const mockRateLimited = vi.fn(async () => false);
vi.mock("../ipRateLimit.js", () => ({ enforceIpRateLimit: (...a) => mockRateLimited(...a) }));

import { getTableColumns, getTableName, is } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import * as schema from "../../../db/schema.js";
import { makeMemoryDb } from "../../../tests/helpers/memoryDb.js";
import { sha256Hex } from "../bearerToken.js";
import { handleApiKeyCreate, handleApiKeyRevoke, handleApiKeys } from "./apiKeys.js";

let db;
const FLAGS = { integrations: true, publicApi: true };
const T1 = { id: 1, slug: "tum-sandbox", featureFlags: FLAGS };
const T2 = { id: 2, slug: "tum", featureFlags: FLAGS };
const USER = { id: "11111111-1111-1111-1111-111111111111" };

function res() {
  const r = { statusCode: null, body: null, headers: {} };
  r.setHeader = (k, v) => {
    r.headers[k] = v;
  };
  r.status = (c) => {
    r.statusCode = c;
    return r;
  };
  r.json = (b) => {
    r.body = b;
    return r;
  };
  return r;
}
const call = async (fn, tenant, { method = "POST", body = {} } = {}) => {
  const out = res();
  await fn({ method, body, query: {}, headers: {} }, out, { tenant, db, user: USER, slug: tenant.slug });
  return out;
};
const create = (tenant, body = {}) =>
  call(handleApiKeyCreate, tenant, { body: { label: "Timetabling office", scopes: ["catalogue:read"], ...body } });

beforeEach(() => {
  db = makeMemoryDb({ schema, getTableName, getTableColumns, is, PgTable });
  mockRateLimited.mockClear();
});

describe("flag gate", () => {
  it.each([
    ["publicApi off", { integrations: true }],
    ["integrations off", { publicApi: true }],
    ["publicApi not exactly true", { integrations: true, publicApi: "true" }],
  ])("create 404s with %s, before any read or write", async (_n, featureFlags) => {
    const tenant = { ...T1, featureFlags };
    expect((await create(tenant)).statusCode).toBe(404);
    expect(db.log).toEqual([]);
    expect(mockRateLimited).not.toHaveBeenCalled();
  });

  // /api/v1 answers on publicApi alone, and a flag can be switched off while keys
  // are live (and back on later): a leaked key must stay listable and revocable
  // whatever the flags say, or switching integrations off would strand it.
  it.each([
    ["publicApi off", { integrations: true }],
    ["integrations off", { publicApi: true }],
    ["both off", {}],
  ])("still lists and revokes the tenant's keys with %s", async (_n, featureFlags) => {
    const { apiKey } = (await create(T1)).body;
    const tenant = { ...T1, featureFlags };
    const list = await call(handleApiKeys, tenant, { method: "GET" });
    expect(list.statusCode).toBe(200);
    expect(list.body.keys.map((k) => k.id)).toEqual([apiKey.id]);
    const out = await call(handleApiKeyRevoke, tenant, { body: { id: apiKey.id } });
    expect(out.statusCode).toBe(200);
    expect(out.body.apiKey.status).toBe("revoked");
  });

  it("405s the wrong method", async () => {
    expect((await call(handleApiKeys, T1, { method: "POST" })).statusCode).toBe(405);
    expect((await call(handleApiKeyCreate, T1, { method: "GET" })).statusCode).toBe(405);
  });
});

describe("rate-limit buckets", () => {
  const bucketsOf = () => mockRateLimited.mock.calls.map(([, , prefix, limit]) => ({ prefix, limit }));

  it("keeps key actions out of the integrations run-tick bucket", async () => {
    const { apiKey } = (await create(T1)).body;
    await call(handleApiKeys, T1, { method: "GET" });
    await call(handleApiKeyRevoke, T1, { body: { id: apiKey.id } });
    expect(bucketsOf().map((b) => b.prefix)).not.toContain("integrations");
  });

  it("revokes while every other bucket is exhausted (a running sync cannot block revocation)", async () => {
    const { apiKey } = (await create(T1)).body;
    await call(handleApiKeyRevoke, T1, { body: { id: 999 } });
    const revokeBucket = bucketsOf().at(-1);
    mockRateLimited.mockImplementation(async (_req, res, prefix) => {
      if (prefix === revokeBucket.prefix) return false;
      res.status(429).json({ error: "Too many requests" });
      return true;
    });
    expect((await call(handleApiKeys, T1, { method: "GET" })).statusCode).toBe(429);
    expect((await create(T1)).statusCode).toBe(429);
    const out = await call(handleApiKeyRevoke, T1, { body: { id: apiKey.id } });
    expect(out.statusCode).toBe(200);
    mockRateLimited.mockImplementation(async () => false);
  });

  it("gives revoke its own, more generous bucket", async () => {
    await create(T1);
    await call(handleApiKeyRevoke, T1, { body: { id: 1 } });
    const [create_, revoke] = bucketsOf();
    expect(revoke.prefix).not.toBe(create_.prefix);
    expect(revoke.limit).toBeGreaterThan(create_.limit);
  });
});

describe("create / list / revoke", () => {
  it("shows the key once, stores only prefix + sha256, and lists without it", async () => {
    const out = await create(T1);
    expect(out.statusCode).toBe(201);
    expect(out.headers["Cache-Control"]).toBe("no-store");
    const { key, apiKey } = out.body;
    expect(key).toMatch(/^vk_live_[a-z2-7]{10}_[A-Za-z0-9_-]{43}$/);
    expect(apiKey).toMatchObject({ label: "Timetabling office", scopes: ["catalogue:read"], status: "active" });
    const [row] = db.tables.api_keys;
    expect(row).toMatchObject({
      tenantId: 1,
      keyPrefix: apiKey.keyPrefix,
      keyHash: sha256Hex(key),
      createdBy: USER.id,
    });
    expect(JSON.stringify(db.tables)).not.toContain(key);

    const list = await call(handleApiKeys, T1, { method: "GET" });
    expect(list.body.keys).toHaveLength(1);
    expect(JSON.stringify(list.body)).not.toMatch(new RegExp(`${key}|${row.keyHash}|keyHash`));
    expect(db.tables.events.map((e) => e.type)).toEqual(["api_key_create"]);
  });

  it("never lists or revokes another tenant's key", async () => {
    await create(T2);
    const other = db.tables.api_keys[0];
    expect((await call(handleApiKeys, T1, { method: "GET" })).body.keys).toEqual([]);
    expect((await call(handleApiKeyRevoke, T1, { body: { id: other.id } })).statusCode).toBe(404);
    expect(db.tables.api_keys[0].revokedAt ?? null).toBeNull();
  });

  it("revokes once, then answers 404", async () => {
    const { apiKey } = (await create(T1)).body;
    const out = await call(handleApiKeyRevoke, T1, { body: { id: apiKey.id } });
    expect(out.statusCode).toBe(200);
    expect(out.body.apiKey.status).toBe("revoked");
    expect((await call(handleApiKeyRevoke, T1, { body: { id: apiKey.id } })).statusCode).toBe(404);
  });

  it("400s bad input and ignores any tenant in the body", async () => {
    expect((await create(T1, { scopes: ["admin:write"] })).statusCode).toBe(400);
    expect((await create(T1, { label: "" })).statusCode).toBe(400);
    expect((await call(handleApiKeyRevoke, T1, { body: { id: "x" } })).statusCode).toBe(400);
    // keys.id is a serial int4: anything above 2147483647 would make Postgres throw (a 500), not miss.
    db.log.length = 0;
    expect((await call(handleApiKeyRevoke, T1, { body: { id: 2147483648 } })).statusCode).toBe(400);
    expect((await call(handleApiKeyRevoke, T1, { body: { id: 1e21 } })).statusCode).toBe(400);
    expect(db.log).toEqual([]);
    expect((await call(handleApiKeyRevoke, T1, { body: { id: 2147483647 } })).statusCode).toBe(404);
    await create(T1, { tenantId: 2, tenant: "tum" });
    expect(db.tables.api_keys.map((k) => k.tenantId)).toEqual([1]);
  });
});

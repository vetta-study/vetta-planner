// Admin integrations actions (docs/integrations/03-spec.md §I1.5, §I1.9) against
// the in-memory db: flag gate, tenant isolation, every refusal code, and that
// no response ever carries a secret or the connection config.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
vi.mock("../cache.js", () => ({ cacheGet: vi.fn(async () => null), cacheSet: vi.fn(), cacheDel: vi.fn() }));
const mockRateLimited = vi.fn(async () => false);
const mockLtiPurge = vi.fn(async () => {});
vi.mock("../lti/transactions.js", () => ({ purgeExpiredLti: (...a) => mockLtiPurge(...a) }));
vi.mock("../ipRateLimit.js", () => ({ enforceIpRateLimit: (...a) => mockRateLimited(...a) }));

import { getTableColumns, getTableName, is } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import * as schema from "../../../db/schema.js";
import { makeMemoryDb } from "../../../tests/helpers/memoryDb.js";
import fixture from "../integrations/providers/fixture.js";
import {
  handleIntegrationsAbort,
  handleIntegrationsAccept,
  handleIntegrationsCron,
  handleIntegrationsList,
  handleIntegrationsRun,
  handleIntegrationsRuns,
  handleIntegrationsStart,
  handleIntegrationsStatus,
  handleIntegrationsTick,
} from "./integrations.js";

let db;
const T1 = { id: 1, slug: "tum-sandbox", featureFlags: { integrations: true }, rulesConfig: {} };
const T2 = { id: 2, slug: "other", featureFlags: { integrations: true }, rulesConfig: {} };
const ctxFor = (tenant) => ({ tenant, db, user: { id: "11111111-1111-1111-1111-111111111111" }, slug: tenant.slug });
const ROOM = { externalId: "R1", code: "R1", name: "Room one" };

function res() {
  const r = { statusCode: null, body: null };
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
const call = async (fn, tenant, { method = "POST", body = {}, query = {} } = {}) => {
  const out = res();
  await fn({ method, body, query, headers: {} }, out, ctxFor(tenant));
  return out;
};

function connection(tenantId, over = {}) {
  db.seed("integration_connections", [
    {
      tenantId,
      provider: "fixture",
      slug: "fx",
      label: "Fixture",
      status: "dry_run",
      config: { records: { room: [ROOM] } },
      secretCiphertext: null,
      secretKeyVersion: null,
      schedule: "manual",
      nextRunAt: null,
      leaseUntil: null,
      consecutiveFailures: 0,
      ...over,
    },
  ]);
  return db.tables.integration_connections.at(-1);
}

beforeEach(() => {
  db = makeMemoryDb({ schema, getTableName, getTableColumns, is, PgTable });
  db.seed("tenants", [
    { ...T1, name: "S", branding: {}, displayConfig: {} },
    { ...T2, name: "O", branding: {}, displayConfig: {} },
  ]);
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  fixture.serverSafe = true;
  delete process.env.INTEGRATIONS_SECRET_KEY_V1;
});

describe("flag gate", () => {
  it.each([
    [handleIntegrationsList, "GET"],
    [handleIntegrationsRuns, "GET"],
    [handleIntegrationsRun, "GET"],
    [handleIntegrationsStart, "POST"],
    [handleIntegrationsTick, "POST"],
    [handleIntegrationsAbort, "POST"],
    [handleIntegrationsAccept, "POST"],
    [handleIntegrationsStatus, "POST"],
  ])("%o answers 404 unless featureFlags.integrations === true", async (fn, method) => {
    const off = { ...T1, featureFlags: { integrations: "true" } };
    const out = await call(fn, off, { method });
    expect(out.statusCode).toBe(404);
    expect(out.body).toEqual({ error: "Not found" });
  });

  it("is rate-limited per IP under the integrations bucket", async () => {
    await call(handleIntegrationsList, T1, { method: "GET" });
    expect(mockRateLimited).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      "integrations",
      120,
      "10 m",
      600_000
    );
  });
});

describe("list / runs / run", () => {
  it("lists the tenant's connections with hasSecret only — no config, no ciphertext", async () => {
    connection(1, { secretCiphertext: "v1.aaaa.bbbb.cccc", secretKeyVersion: 1, config: { records: {}, note: "x" } });
    connection(2, { slug: "theirs" });
    const out = await call(handleIntegrationsList, T1, { method: "GET" });
    expect(out.statusCode).toBe(200);
    expect(out.body.connections.map((c) => c.slug)).toEqual(["fx"]);
    expect(out.body.connections[0]).toMatchObject({ hasSecret: true, serverSafe: true, provider: "fixture" });
    const text = JSON.stringify(out.body);
    expect(text).not.toContain("v1.aaaa");
    expect(text).not.toContain("config");
  });

  it("gives each connection its own last run, even behind a busy connection's history", async () => {
    const busy = connection(1, { slug: "busy" });
    const quiet = connection(1, { slug: "quiet" });
    const at = (h) => new Date(Date.parse("2026-10-01T00:00:00Z") + h * 3_600_000);
    const cronRun = (connectionId, startedAt) => ({
      tenantId: 1,
      connectionId,
      trigger: "cron",
      actor: "cron",
      dryRun: true,
      status: "succeeded",
      startedAt,
    });
    db.seed("integration_runs", [
      cronRun(quiet.id, at(0)),
      ...Array.from({ length: 205 }, (_, i) => cronRun(busy.id, at(i + 1))),
    ]);
    const out = await call(handleIntegrationsList, T1, { method: "GET" });
    const bySlug = Object.fromEntries(out.body.connections.map((c) => [c.slug, c]));
    expect(bySlug.quiet.lastRun).toMatchObject({ id: 1, status: "succeeded" });
    expect(bySlug.busy.lastRun.id).toBe(206);
  });

  it('never shows a tenant admin the CLI operator\'s git user.name (actor is just "cli")', async () => {
    const c = connection(1);
    db.seed("integration_runs", [
      { tenantId: 1, connectionId: c.id, trigger: "cli", actor: "cli:Jane Doe", dryRun: true, status: "succeeded" },
    ]);
    const runs = await call(handleIntegrationsRuns, T1, { method: "GET", query: { connection: "fx" } });
    const run = await call(handleIntegrationsRun, T1, { method: "GET", query: { id: "1" } });
    const list = await call(handleIntegrationsList, T1, { method: "GET" });
    expect(runs.body.runs[0].actor).toBe("cli");
    expect(run.body.run.actor).toBe("cli");
    expect(list.body.connections[0].lastRun.actor).toBe("cli");
    expect(JSON.stringify([runs.body, run.body, list.body])).not.toContain("Jane");
    expect(db.tables.integration_runs[0].actor).toBe("cli:Jane Doe"); // kept server-side
  });

  it("run detail shows the run's progress cursor but never the connector's internal page state", async () => {
    const c = connection(1);
    const page = { step: "list", offset: 200, staged: { MW1420: { name: "x".repeat(1000) } } };
    db.seed("integration_runs", [
      {
        tenantId: 1,
        connectionId: c.id,
        trigger: "admin",
        actor: "u",
        dryRun: true,
        status: "paused",
        cursor: { phase: "fetch", entityIndex: 1, page, complete: { room: true } },
      },
    ]);
    const run = await call(handleIntegrationsRun, T1, { method: "GET", query: { id: "1" } });
    expect(run.body.run.cursor).toEqual({ phase: "fetch", entityIndex: 1, complete: { room: true } });
    expect(db.tables.integration_runs[0].cursor.page).toEqual(page); // the runner still has it
  });

  it("answers 404 for another tenant's run and connection", async () => {
    const c2 = connection(2);
    db.seed("integration_runs", [
      { tenantId: 2, connectionId: c2.id, trigger: "admin", actor: "x", dryRun: true, status: "succeeded" },
    ]);
    const run = await call(handleIntegrationsRun, T1, { method: "GET", query: { id: "1" } });
    expect(run.statusCode).toBe(404);
    const runs = await call(handleIntegrationsRuns, T1, { method: "GET", query: { connection: "fx" } });
    expect(runs.statusCode).toBe(404);
    const own = await call(handleIntegrationsRun, T2, { method: "GET", query: { id: "1" } });
    expect(own.statusCode).toBe(200);
  });
});

describe("start", () => {
  it("runs one slice and answers 201 with the preview", async () => {
    connection(1);
    const out = await call(handleIntegrationsStart, T1, { body: { connection: "fx", dryRun: true } });
    expect(out.statusCode).toBe(201);
    expect(out.body.run).toMatchObject({ status: "succeeded", dryRun: true, trigger: "admin" });
    expect(out.body.run.preview.items).toHaveLength(1);
    expect(db.tables.integration_runs[0].actor).toBe("11111111-1111-1111-1111-111111111111");
  });

  it.each([
    ["connection_off", { status: "off" }, { dryRun: true }, 409],
    ["dry_run_only", {}, { dryRun: false }, 409],
    ["bad_entities", {}, { dryRun: true, entities: ["programme"] }, 422],
    ["integrations_key_missing", { secretCiphertext: "v1.a.b.c", secretKeyVersion: 1 }, { dryRun: true }, 503],
  ])("refuses with %s", async (code, over, body, status) => {
    connection(1, over);
    const out = await call(handleIntegrationsStart, T1, { body: { connection: "fx", ...body } });
    expect(out.statusCode).toBe(status);
    expect(out.body).toEqual({ error: code });
    expect(db.tables.integration_runs).toHaveLength(0);
  });

  it("refuses cli_only connectors and a second open run", async () => {
    const c = connection(1);
    fixture.serverSafe = false;
    expect((await call(handleIntegrationsStart, T1, { body: { connection: "fx" } })).body).toEqual({
      error: "cli_only",
    });
    fixture.serverSafe = true;
    db.seed("integration_runs", [
      { tenantId: 1, connectionId: c.id, trigger: "cli", actor: "cli:x", dryRun: true, status: "paused" },
    ]);
    const out = await call(handleIntegrationsStart, T1, { body: { connection: "fx" } });
    expect(out.statusCode).toBe(409);
    expect(out.body).toEqual({ error: "run_open" });
  });

  it("cannot start another tenant's connection by slug", async () => {
    connection(2);
    const out = await call(handleIntegrationsStart, T1, { body: { connection: "fx" } });
    expect(out.statusCode).toBe(404);
  });
});

describe("tick / abort", () => {
  it("aborts an open run once, then answers not_open", async () => {
    const c = connection(1);
    db.seed("integration_runs", [
      { tenantId: 1, connectionId: c.id, trigger: "admin", actor: "u", dryRun: true, status: "paused" },
    ]);
    const first = await call(handleIntegrationsAbort, T1, { body: { runId: 1 } });
    expect(first.body.run.status).toBe("aborted");
    expect((await call(handleIntegrationsAbort, T1, { body: { runId: 1 } })).statusCode).toBe(409);
    expect((await call(handleIntegrationsTick, T1, { body: { runId: 1 } })).body).toEqual({ error: "not_open" });
  });

  it.each([
    ["paused", true, "connection_off"],
    ["off", true, "connection_off"],
    ["dry_run", false, "dry_run_only"],
  ])("a Continue on a %s connection (dry run %s) parks the run instead of slicing it", async (status, dryRun, error) => {
    const c = connection(1, { status });
    db.seed("integration_runs", [
      { tenantId: 1, connectionId: c.id, trigger: "admin", actor: "u", dryRun, status: "running", entities: ["room"] },
    ]);
    const out = await call(handleIntegrationsTick, T1, { body: { runId: 1 } });
    expect(out.statusCode).toBe(409);
    expect(out.body).toEqual({ error });
    expect(db.tables.integration_runs[0]).toMatchObject({ status: "paused", ticks: 0 });
    expect(db.tables.campus_rooms).toHaveLength(0);
  });

  it("another tenant cannot abort or tick a run", async () => {
    const c = connection(1);
    db.seed("integration_runs", [
      { tenantId: 1, connectionId: c.id, trigger: "admin", actor: "u", dryRun: true, status: "paused" },
    ]);
    expect((await call(handleIntegrationsAbort, T2, { body: { runId: 1 } })).statusCode).toBe(404);
    expect((await call(handleIntegrationsTick, T2, { body: { runId: 1 } })).statusCode).toBe(404);
    expect(db.tables.integration_runs[0].status).toBe("paused");
  });
});

describe("status", () => {
  it("refuses active before a succeeded dry run, then allows it", async () => {
    connection(1, { schedule: "daily" });
    const refused = await call(handleIntegrationsStatus, T1, { body: { connection: "fx", status: "active" } });
    expect(refused.statusCode).toBe(409);
    expect(refused.body).toEqual({ error: "never_dry_run" });
    await call(handleIntegrationsStart, T1, { body: { connection: "fx", dryRun: true } });
    const ok = await call(handleIntegrationsStatus, T1, { body: { connection: "fx", status: "active" } });
    expect(ok.statusCode).toBe(200);
    expect(ok.body.connection).toMatchObject({ status: "active", slug: "fx" });
    expect(ok.body.connection.nextRunAt).not.toBeNull();
    expect(JSON.stringify(ok.body)).not.toContain("records");
  });

  it("rejects statuses an admin may not set", async () => {
    connection(1);
    const out = await call(handleIntegrationsStatus, T1, { body: { connection: "fx", status: "error" } });
    expect(out.statusCode).toBe(400);
  });
});

describe("accept", () => {
  it("validates items, requires a finished run, and audits without field values", async () => {
    connection(1);
    const bad = await call(handleIntegrationsAccept, T1, { body: { runId: 1, items: [] } });
    expect(bad.statusCode).toBe(400);
    const started = await call(handleIntegrationsStart, T1, { body: { connection: "fx", dryRun: true } });
    const runId = started.body.run.id;
    const out = await call(handleIntegrationsAccept, T1, {
      body: { runId, items: [{ entity: "room", externalId: "R1", field: "name" }] },
    });
    expect(out.statusCode).toBe(200);
    // A create is not a held change: nothing to accept.
    expect(out.body).toMatchObject({ applied: 0, refused: [{ reason: "not_held" }] });
    const event = db.tables.events.at(-1);
    expect(event).toMatchObject({ tenantId: 1, type: "integration_accept" });
    expect(JSON.stringify(event.payload)).not.toContain("Room one");
  });

  it("refuses course items with 409 course_apply_unavailable (spec §I1.10) and writes nothing", async () => {
    connection(1, { config: { records: { course: [{ externalId: "M-1", code: "MW1420", name: "New" }] } } });
    const started = await call(handleIntegrationsStart, T1, { body: { connection: "fx", dryRun: true } });
    const out = await call(handleIntegrationsAccept, T1, {
      body: { runId: started.body.run.id, items: [{ entity: "course", externalId: "M-1", field: "*" }] },
    });
    expect(out.statusCode).toBe(409);
    expect(out.body).toEqual({ error: "course_apply_unavailable" });
    expect(db.tables.events).toHaveLength(0);
  });

  it("refuses on a paused or off connection, and while a slice holds the lease; releases the lease it took", async () => {
    const c = connection(1);
    const started = await call(handleIntegrationsStart, T1, { body: { connection: "fx", dryRun: true } });
    const body = { runId: started.body.run.id, items: [{ entity: "room", externalId: "R1", field: "name" }] };
    for (const status of ["paused", "off"]) {
      c.status = status;
      const out = await call(handleIntegrationsAccept, T1, { body });
      expect(out.statusCode).toBe(409);
      expect(out.body).toEqual({ error: "connection_off" });
    }
    c.status = "dry_run";
    c.leaseUntil = new Date(Date.now() + 60_000); // a run's slice is mid-flight
    const leased = await call(handleIntegrationsAccept, T1, { body });
    expect(leased.statusCode).toBe(409);
    expect(leased.body).toEqual({ error: "run_open" });
    c.leaseUntil = null;
    const ok = await call(handleIntegrationsAccept, T1, { body });
    expect(ok.statusCode).toBe(200);
    expect(db.tables.integration_connections[0].leaseUntil).toBeNull();
    expect(db.tables.events).toHaveLength(1);
  });

  it("answers 404 for another tenant's run", async () => {
    const c2 = connection(2);
    db.seed("integration_runs", [
      {
        tenantId: 2,
        connectionId: c2.id,
        trigger: "admin",
        actor: "x",
        dryRun: true,
        status: "succeeded",
        preview: { items: [] },
      },
    ]);
    const out = await call(handleIntegrationsAccept, T1, {
      body: { runId: 1, items: [{ entity: "room", externalId: "R1", field: "name" }] },
    });
    expect(out.statusCode).toBe(404);
  });
});

describe("cron handler", () => {
  it("answers 200 with the ticked runs", async () => {
    const out = res();
    await handleIntegrationsCron({ method: "GET", headers: {} }, out, { db });
    expect(out.statusCode).toBe(200);
    expect(out.body).toEqual({ ticked: [], personalCalendarsPurged: 0 });
  });

  it("deletes personal calendar links unused for 180 days, with their events, on every tenant (F5)", async () => {
    const day = 86_400_000;
    const at = (daysAgo) => new Date(Date.now() - daysAgo * day);
    const source = (id, tenantId, userId, daysAgo) => ({
      id,
      tenantId,
      userId,
      urlCiphertext: "v1.a.b.c",
      urlKeyVersion: 1,
      urlFingerprint: "0".repeat(64),
      host: "campus.tum.de",
      lastUsedAt: at(daysAgo),
    });
    db.seed("personal_calendar_sources", [source(1, 1, "u1", 181), source(2, 2, "u2", 200), source(3, 1, "u3", 179)]);
    db.seed(
      "personal_calendar_events",
      [
        [1, 1, "u1"],
        [2, 2, "u2"],
        [3, 1, "u3"],
      ].map(([sourceId, tenantId, userId]) => ({ sourceId, tenantId, userId, uidHash: `h${sourceId}`, title: "x" }))
    );
    const out = res();
    await handleIntegrationsCron({ method: "GET", headers: {} }, out, { db });
    expect(out.body.personalCalendarsPurged).toBe(2);
    expect(db.tables.personal_calendar_sources.map((s) => s.id)).toEqual([3]);
    expect(db.tables.personal_calendar_events.map((e) => e.sourceId)).toEqual([3]);
  });

  it("keeps a link used between the purge's read and its delete", async () => {
    db.seed("personal_calendar_sources", [
      {
        id: 1,
        tenantId: 1,
        userId: "u1",
        urlCiphertext: "v1.a.b.c",
        urlKeyVersion: 1,
        urlFingerprint: "0".repeat(64),
        host: "campus.tum.de",
        lastUsedAt: new Date(Date.now() - 181 * 86_400_000),
      },
    ]);
    db.seed("personal_calendar_events", [{ sourceId: 1, tenantId: 1, userId: "u1", uidHash: "h1", title: "x" }]);
    const realSelect = db.select.bind(db);
    // The student opens the timetable right after the purge selected the row.
    const spy = vi.spyOn(db, "select").mockImplementationOnce((...a) => {
      const q = realSelect(...a);
      const then = q.then;
      return Object.assign(q, {
        // biome-ignore lint/suspicious/noThenProperty: wraps the builder's own thenable
        then: (ok, ko) =>
          then((rows) => {
            db.tables.personal_calendar_sources[0].lastUsedAt = new Date();
            return rows;
          }).then(ok, ko),
      });
    });
    const out = res();
    await handleIntegrationsCron({ method: "GET", headers: {} }, out, { db });
    spy.mockRestore();
    expect(out.body.personalCalendarsPurged).toBe(0);
    expect(db.tables.personal_calendar_sources).toHaveLength(1);
    expect(db.tables.personal_calendar_events).toHaveLength(1);
  });

  it("before migration 0070 the purge is a quiet no-op: no table, nothing to retain, no error logged each tick", async () => {
    const spy = vi.spyOn(db, "select").mockImplementationOnce(() => {
      throw Object.assign(new Error("relation personal_calendar_sources does not exist"), { code: "42P01" });
    });
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const out = res();
    await handleIntegrationsCron({ method: "GET", headers: {} }, out, { db });
    expect(out.statusCode).toBe(200);
    expect(out.body).toEqual({ ticked: [], personalCalendarsPurged: 0 });
    expect(errors).not.toHaveBeenCalled();
    spy.mockRestore();
    errors.mockRestore();
  });

  it("purges expired LTI launch records on every tick, and a failed LTI purge stops nothing", async () => {
    mockLtiPurge.mockClear();
    const out = res();
    await handleIntegrationsCron({ method: "GET", headers: {} }, out, { db });
    expect(mockLtiPurge).toHaveBeenCalledWith(db);
    mockLtiPurge.mockRejectedValueOnce(Object.assign(new Error("lti_transactions id 7"), { name: "NeonDbError" }));
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const again = res();
    await handleIntegrationsCron({ method: "GET", headers: {} }, again, { db });
    expect(again.statusCode).toBe(200);
    expect(again.body).toEqual({ ticked: [], personalCalendarsPurged: 0 });
    expect(errors.mock.calls.flat().join(" ")).not.toContain("id 7");
    errors.mockRestore();
  });

  it("a failed purge does not stop the connectors' tick", async () => {
    const realSelect = db.select.bind(db);
    let first = true;
    const spy = vi.spyOn(db, "select").mockImplementation((...a) => {
      if (first) {
        first = false;
        throw new Error("relation personal_calendar_sources does not exist");
      }
      return realSelect(...a);
    });
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const out = res();
    await handleIntegrationsCron({ method: "GET", headers: {} }, out, { db });
    spy.mockRestore();
    expect(out.statusCode).toBe(200);
    expect(out.body).toEqual({ ticked: [], personalCalendarsPurged: null });
    expect(errors.mock.calls.flat().join(" ")).not.toContain("relation");
    errors.mockRestore();
  });
});

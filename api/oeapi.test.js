// /api/v1 (api/oeapi.js, docs/integrations/03-spec.md §I4.3–I4.7) end to end
// over a fake db: key auth (401), scope (403), flag (404), tenant derived only
// from the key, cross-tenant ids impossible, the k-floor on demand, the CSV
// formula guard, both rate limits with Retry-After, and ETag/304.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fixtureDb, makeCall, PREFIX, TIMETABLE } from "../tests/helpers/oeapiFixtures.js";
import { _resetIpRateLimitState } from "./_lib/ipRateLimit.js";
import { _resetCourseIdIndex } from "./_lib/oeapi/courseIds.js";
import { ids } from "./_lib/oeapi/ids.js";
import { _resetDemandMemo } from "./_lib/oeapi/scheduling.js";

const dbRef = vi.hoisted(() => ({ db: null }));
const redis = vi.hoisted(() => ({ limiterFor: (_prefix) => null }));
vi.mock("../db/redis.js", () => ({ getRateLimiter: (prefix) => redis.limiterFor(prefix), getRedis: () => null }));
vi.mock("../db/client.js", async (importOriginal) => ({ ...(await importOriginal()), getDb: () => dbRef.db }));
vi.mock("./_lib/timetableData.js", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, loadPublishedTimetable: vi.fn(async (_db, tenantId) => TIMETABLE[tenantId]) };
});

const { default: handler } = await import("./oeapi.js");

const call = makeCall(handler);

beforeEach(() => {
  dbRef.db = fixtureDb();
  _resetIpRateLimitState();
  _resetDemandMemo();
  _resetCourseIdIndex();
  redis.limiterFor = () => null;
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("authentication → 401", () => {
  it.each([
    ["no Authorization header", null],
    ["a malformed key", "not-a-key"],
    ["an unknown prefix", `vk_live_zzzzzzzzzz_${"A".repeat(43)}`],
    ["a known prefix with the wrong secret", `${PREFIX.a}_${"B".repeat(43)}`],
    ["a revoked key", PREFIX.revoked],
    ["an expired key", PREFIX.expired],
  ])("%s", async (_name, key) => {
    const { status, body, res } = await call("/api/v1/courses", { key });
    expect(status).toBe(401);
    expect(res.headers["content-type"]).toBe("application/problem+json");
    expect(res.headers["www-authenticate"]).toMatch(/^Bearer/);
    expect(body).toEqual({
      type: "https://www.vetta.study/api/problems/unauthorized",
      title: "Unauthorized",
      status: 401,
      detail: "Missing, unknown, revoked or expired API key",
    });
  });

  it("answers non-GET with 405 before touching the db", async () => {
    const { status, res } = await call("/api/v1/courses", { method: "POST" });
    expect(status).toBe(405);
    expect(res.headers.allow).toBe("GET");
    expect(dbRef.db.log).toEqual([]);
  });

  it("sends no CORS headers", async () => {
    const { res } = await call("/api/v1/courses", { headers: { origin: "https://evil.example" } });
    expect(Object.keys(res.headers).filter((h) => h.startsWith("access-control"))).toEqual([]);
  });
});

describe("flag, scope and routing", () => {
  it("404s every resource for a key whose tenant has publicApi off", async () => {
    const { status, body } = await call("/api/v1/courses", { key: PREFIX.off });
    expect(status).toBe(404);
    expect(body.type).toMatch(/not_found$/);
  });

  it("403s a resource outside the key's scopes", async () => {
    const { status, body } = await call("/api/v1/scheduling/demand", { key: PREFIX.catalogueOnly });
    expect(status).toBe(403);
    expect(body.type).toMatch(/insufficient_scope$/);
    expect((await call("/api/v1/courses", { key: PREFIX.catalogueOnly })).status).toBe(200);
  });

  it("404s an unknown path and answers resource_unavailable for programmes and clashes", async () => {
    expect((await call("/api/v1/nope")).status).toBe(404);
    // "service" names the bare /api/v1 only; it is no prefix alias of the real resources.
    expect((await call("/api/v1/service/courses")).status).toBe(404);
    for (const p of ["/api/v1/programmes", "/api/v1/scheduling/clashes?term=4052"]) {
      const { status, body } = await call(p);
      expect(status).toBe(404);
      expect(body.type).toMatch(/resource_unavailable$/);
    }
  });

  it("serves the service document with the key's tenant and scopes", async () => {
    const { status, body, res } = await call("/api/v1");
    expect(status).toBe(200);
    expect(res.headers["content-type"]).toBe("application/vnd.oeapi+json; charset=utf-8");
    expect(body).toMatchObject({
      contactEmail: "contact@example.com",
      ext: { vetta: { tenant: "tum-sandbox" } },
    });
    expect(body.specification).toMatch(
      /^https:\/\/raw\.githubusercontent\.com\/open-education-api\/specification\/[0-9a-f]{40}\/oeapi-6\.0-rc\.3\.yaml$/
    );
  });

  it("serves the OEAPI v6 paths, not the pre-F9 draft names", async () => {
    const course = ids.course("tum-sandbox", 101);
    expect((await call("/api/v1/organisations")).status).toBe(200);
    expect((await call(`/api/v1/courses/${course}/course-offerings`)).status).toBe(200);
    for (const p of ["/api/v1/organizations", "/api/v1/programs", `/api/v1/courses/${course}/offerings`]) {
      const { status, body } = await call(p);
      expect(status, p).toBe(404);
      expect(body.type, p).toMatch(/not_found$/);
    }
  });
});

describe("tenant isolation", () => {
  it("derives the tenant from the key only: a tenant query parameter is ignored", async () => {
    const { body } = await call("/api/v1/courses?tenant=tum&tenantId=2");
    expect(body.items.map((c) => c.primaryCode.code)).toEqual(["=CMD", "MW1"]);
    const scoped = dbRef.db.log.filter((q) => !/FROM api_keys k/.test(q.text));
    for (const q of scoped) expect(q.params).not.toContain(2);
  });

  it("never resolves another tenant's course, offering or room id", async () => {
    const other = ids.course("tum", 201);
    expect((await call(`/api/v1/courses/${other}`)).status).toBe(404);
    expect((await call(`/api/v1/courses/${other}/course-offerings`)).status).toBe(404);
    expect((await call(`/api/v1/rooms/${ids.room("tum", "0101.01.100")}`)).status).toBe(404);
    // The same local id under the key's own slug is a different id altogether.
    expect(ids.course("tum-sandbox", 201)).not.toBe(other);
    expect((await call(`/api/v1/courses/${other}`, { key: PREFIX.b })).status).toBe(200);
  });

  it("carries the key's tenant id in every tenant-scoped query, over every resource", async () => {
    const course = ids.course("tum-sandbox", 101);
    for (const p of [
      "/api/v1/courses",
      `/api/v1/courses/${course}`,
      `/api/v1/courses/${course}/course-offerings`,
      "/api/v1/rooms",
      "/api/v1/organisations",
      "/api/v1/academic-sessions",
      "/api/v1/scheduling/demand",
    ]) {
      dbRef.db.log.length = 0;
      expect((await call(p)).status, p).toBe(200);
      for (const q of dbRef.db.log.filter((x) => !/FROM api_keys k/.test(x.text))) {
        expect(q.params[0] === 1 || q.params[1] === 1, `${p}: ${q.text.slice(0, 60)}`).toBe(true);
        expect(q.params.slice(0, 2)).not.toContain(2);
      }
    }
  });
});

describe("resources", () => {
  it("lists courses with en/de names only, names-only coordinators, and no discontinued by default", async () => {
    const { body } = await call("/api/v1/courses?pageSize=1");
    expect(body).toMatchObject({
      pageSize: 1,
      pageNumber: 1,
      hasPreviousPage: false,
      hasNextPage: true,
      totalPages: 2,
    });
    const mw1 = (await call(`/api/v1/courses/${ids.course("tum-sandbox", 101)}`)).body;
    expect(mw1.name).toEqual([
      { language: "en-GB", value: "Course MW1" },
      { language: "de-DE", value: "Kurs MW1" },
    ]);
    expect(mw1.ext.vetta.coordinators).toEqual([{ displayName: "Prof. A" }]);
    expect(mw1.teachingLanguages).toEqual(["en", "de"]);
    expect(mw1.studyLoad).toEqual([{ studyLoadUnit: "ects", value: 5 }]);
    expect(mw1.organisationId).toBe(ids.org("tum-sandbox", "51897"));
    expect(mw1.link).toBe("https://www.vetta.study/tum-sandbox/guide/course/MW1");
    expect(mw1.ext.vetta.learningObjectives).toEqual([{ language: "en-GB", value: "Learn things." }]);
    // OEAPI arrays with minItems 1 are null when there is nothing to send.
    expect(mw1.admissionRequirements).toBeNull();
    expect(JSON.stringify(mw1)).not.toMatch(/jamais|x@y\.z/);
    const all = (await call("/api/v1/courses?includeDiscontinued=true")).body;
    expect(all.items.map((c) => c.primaryCode.code)).toContain("OLD1");
  });

  it("keeps totalPages past the last page", async () => {
    const { body } = await call("/api/v1/courses?pageSize=1&pageNumber=9");
    expect(body).toMatchObject({ items: [], hasPreviousPage: true, hasNextPage: false, totalPages: 2 });
  });

  it("varies the cached body by key and Accept", async () => {
    expect((await call("/api/v1")).res.headers.vary).toBe("Authorization, Accept");
  });

  it("400s bad paging and filters", async () => {
    for (const q of ["pageSize=0", "pageSize=251", "pageNumber=0", "pageSize=x", "q=a", "includeDiscontinued=yes"]) {
      expect((await call(`/api/v1/courses?${q}`)).status, q).toBe(400);
    }
  });

  it("serves offerings with sessions and exams but never the admin session note", async () => {
    const { body } = await call(`/api/v1/courses/${ids.course("tum-sandbox", 101)}/course-offerings`);
    expect(body.items).toHaveLength(1);
    const [offering] = body.items;
    expect(offering).toMatchObject({
      courseOfferingId: ids.offering("tum-sandbox", 101, 2026, 1),
      primaryCode: { codeType: "offering_code", code: "MW1-2026-1" },
      name: [
        { language: "en-GB", value: "Course MW1" },
        { language: "de-DE", value: "Kurs MW1" },
      ],
      academicSessionId: ids.term("tum-sandbox", 2026, 1),
      courseId: ids.course("tum-sandbox", 101),
      startDateTime: "2026-10-14T00:00:00+02:00",
      endDateTime: "2027-02-07T23:59:59+01:00",
    });
    expect(offering.ext.vetta.sessions).toEqual([
      {
        kind: "lecture",
        group: null,
        weekday: 1,
        startTime: "10:00",
        endTime: "11:30",
        weeks: null,
        room: "Hörsaal MW 0001 (5606.EG.011)",
        roomId: ids.room("tum-sandbox", "5606.EG.011"),
      },
      {
        kind: "tutorial",
        group: "G1",
        weekday: 3,
        startTime: "14:00",
        endTime: "15:30",
        weeks: null,
        room: "5606.EG.011@5606",
        roomId: ids.room("tum-sandbox", "5606.EG.011"),
      },
    ]);
    expect(JSON.stringify(body)).not.toContain("ADMIN NOTE");
  });

  it("reads only the room codes for offerings, not whole campus_rooms rows", async () => {
    const { status } = await call(`/api/v1/courses/${ids.course("tum-sandbox", 101)}/course-offerings`);
    expect(status).toBe(200);
    const roomReads = dbRef.db.log.filter((q) => /FROM campus_rooms/.test(q.text));
    expect(roomReads).toHaveLength(1);
    expect(roomReads[0].text.replace(/\s+/g, " ").trim()).toMatch(
      /^SELECT code FROM campus_rooms WHERE tenant_id = \$1/
    );
  });

  it("lists only rooms the published timetable uses, with the ODbL licence on NavigaTUM rows", async () => {
    const { body } = await call("/api/v1/rooms");
    // Both free-text session rooms name 5606.EG.011; unused and non-code rooms are not listed.
    expect(body.items.map((r) => r.primaryCode.code)).toEqual(["5606.EG.011"]);
    expect(body.items[0].ext.vetta).toMatchObject({ source: "navigatum", license: "ODbL-1.0" });
    expect(body.items[0].geolocation).toEqual({ latitude: 48.265, longitude: 11.67 });
    expect(body.items[0]).toMatchObject({
      primaryCode: { codeType: "room_code", code: "5606.EG.011" },
      roomType: "lecture_room",
      name: [{ language: "und", value: "Hörsaal" }],
    });
  });

  it("filters offerings by the OEAPI since/until moments and 400s a malformed one", async () => {
    const url = `/api/v1/courses/${ids.course("tum-sandbox", 101)}/course-offerings`;
    expect((await call(`${url}?since=2026-10-01`)).body.items).toHaveLength(1);
    expect((await call(`${url}?since=2026-10-15T00:00:00Z`)).body.items).toEqual([]);
    expect((await call(`${url}?until=2027-03-01`)).body.items).toHaveLength(1);
    expect((await call(`${url}?until=2027-02-01`)).body.items).toEqual([]);
    // A full-date bound is the term's own lecture date, not UTC midnight: its first and last day are in.
    expect((await call(`${url}?since=2026-10-14&until=2027-02-07`)).body.items).toHaveLength(1);
    expect((await call(`${url}?since=2026-10-15`)).body.items).toEqual([]);
    // A date-time bound is an instant: 00:00 Berlin on the first day is 22:00 UTC the day before.
    expect((await call(`${url}?since=2026-10-13T22:00:00Z`)).body.items).toHaveLength(1);
    expect((await call(`${url}?since=2026-10-13T22:00:01Z`)).body.items).toEqual([]);
    for (const q of ["since=yesterday", "until=2027-13", "pageSize=0"])
      expect((await call(`${url}?${q}`)).status, q).toBe(400);
  });

  it("lists organisations with an OEAPI organisationType", async () => {
    const { body } = await call("/api/v1/organisations");
    expect(body.items).toEqual([
      {
        organisationId: ids.org("tum-sandbox", "51897"),
        primaryCode: { codeType: "identifier", code: "TUS1000" },
        organisationType: "department",
        name: [
          { language: "en-GB", value: "School of Engineering" },
          { language: "de-DE", value: "Fakultät" },
        ],
      },
    ]);
  });

  it("answers an upstream academicSessionType it never emits with an empty page, not a 400", async () => {
    const { status, body } = await call("/api/v1/academic-sessions?academicSessionType=testing_period");
    expect(status).toBe(200);
    expect(body.items).toEqual([]);
    expect((await call("/api/v1/academic-sessions?academicSessionType=exam_week")).status).toBe(400);
  });

  it("lists academic sessions: the synthesised year, then its semesters", async () => {
    const { body } = await call("/api/v1/academic-sessions");
    expect(body.items.map((s) => s.academicSessionType)).toEqual(["academic_year", "semester"]);
    expect(body.items[1].parentId).toBe(body.items[0].academicSessionId);
    expect(body.items[1].yearId).toBe(body.items[0].academicSessionId);
    expect(body.items[1]).toMatchObject({
      primaryCode: { codeType: "identifier", code: "2026-1" },
      startDateTime: "2026-10-14T00:00:00+02:00",
      endDateTime: "2027-02-07T23:59:59+01:00",
    });
    expect(body.items[0]).toMatchObject({ parentId: null, primaryCode: { code: "2026" } });
    expect(body.items[1].ext.vetta).toMatchObject({ academicYear: 2026, slot: 1, termIndex: 4052 });
    expect((await call("/api/v1/academic-sessions?academicSessionType=quarter")).body.items).toEqual([]);
    expect((await call("/api/v1/academic-sessions?academicSessionType=academic_year")).body.items).toHaveLength(1);
    expect((await call("/api/v1/academic-sessions?academicSessionType=academic%20year")).status).toBe(400);
  });
});

describe("featureFlags.timetable gates the timetable resources", () => {
  const key = PREFIX.noTimetable;
  const offeringsOf = (tenantSlug, code) => `/api/v1/courses/${ids.course(tenantSlug, code)}/course-offerings`;

  it.each([
    "/api/v1/academic-sessions",
    `/api/v1/academic-sessions/${ids.academicYear("tum-notimetable", 2026)}`,
    "/api/v1/rooms",
    `/api/v1/rooms/${ids.room("tum-notimetable", "5606.EG.011")}`,
    `/api/v1/courses/${ids.course("tum-notimetable", 401)}/course-offerings`,
  ])("404 resource_unavailable for %s when the tenant's timetable is off", async (path) => {
    const { status, body } = await call(path, { key });
    expect(status).toBe(404);
    expect(body.type).toMatch(/resource_unavailable$/);
    expect(dbRef.db.log.filter((q) => /campus_rooms|FROM courses/.test(q.text) && q.params[0] === 4)).toEqual([]);
  });

  it("keeps serving the catalogue and demand for that tenant", async () => {
    expect((await call("/api/v1/courses", { key })).status).toBe(200);
    expect((await call("/api/v1/scheduling/demand", { key })).status).toBe(200);
  });

  it("serves them when the flag is on", async () => {
    expect((await call("/api/v1/academic-sessions")).status).toBe(200);
    expect((await call("/api/v1/rooms")).status).toBe(200);
    expect((await call(offeringsOf("tum-sandbox", 101))).status).toBe(200);
  });
});

describe("course id lookup", () => {
  it("builds the tenant's id table once, not once per request", async () => {
    const course = ids.course("tum-sandbox", 101);
    for (let i = 0; i < 3; i++) expect((await call(`/api/v1/courses/${course}`)).status).toBe(200);
    expect((await call(`/api/v1/courses/${course}/course-offerings`)).status).toBe(200);
    expect(dbRef.db.log.filter((q) => /SELECT id, code FROM courses/.test(q.text))).toHaveLength(1);
  });

  it("keeps tenants apart", async () => {
    await call(`/api/v1/courses/${ids.course("tum", 201)}`, { key: PREFIX.b });
    expect((await call(`/api/v1/courses/${ids.course("tum", 201)}`)).status).toBe(404);
  });
});

describe("scheduling demand (aggregate, k ≥ 5)", () => {
  it("drops any cell under 5 students, counts it as hidden, and withholds a split with a small half", async () => {
    const { status, body, res } = await call("/api/v1/scheduling/demand");
    expect(status).toBe(200);
    // A Vetta extension, not an OEAPI resource: plain JSON.
    expect(res.headers["content-type"]).toBe("application/json; charset=utf-8");
    expect(body.minStudents).toBe(5);
    const t1 = body.terms.find((t) => t.programmeTerm === 1);
    expect(t1.courses.map((c) => c.code)).toEqual(["MW1", "=CMD"]);
    expect(t1.hiddenModules).toBe(3); // 2 from SQL + the 4-student cell
    const cmd = t1.courses.find((c) => c.code === "=CMD");
    expect(cmd).toMatchObject({ students: 7, electiveStudents: null, requiredStudents: null });
    expect(t1.courses[0].courseId).toBe(ids.course("tum-sandbox", 101));
    expect(JSON.stringify(body)).not.toMatch(/SMALL|TUMONLY|user|plan/i);
  });

  it("filters by programmeTerm and refuses academicSession (not available yet)", async () => {
    expect((await call("/api/v1/scheduling/demand?programmeTerm=2")).body.terms.map((t) => t.programmeTerm)).toEqual([
      2,
    ]);
    const { status, body } = await call(
      `/api/v1/scheduling/demand?academicSession=${ids.term("tum-sandbox", 2026, 1)}`
    );
    expect(status).toBe(400);
    expect(body.type).toMatch(/unsupported_parameter$/);
    expect((await call("/api/v1/scheduling/demand?programmeTerm=13")).status).toBe(400);
  });

  it("exports CSV with the formula guard (format=csv or Accept: text/csv)", async () => {
    const { status, res, body } = await call("/api/v1/scheduling/demand?format=csv");
    expect(status).toBe(200);
    expect(res.headers["content-type"]).toBe("text/csv; charset=utf-8");
    expect(res.headers["content-disposition"]).toMatch(/attachment; filename="demand-tum-sandbox-/);
    const lines = body.trim().split("\n");
    expect(lines[0]).toBe(
      "programme_term,programme_term_label,module_code,module_name,ec,category,columns,students,elective_students,compulsory_students,student_ec"
    );
    expect(lines).toContain("1,Term 1,'=CMD,'+SUM(A1),5,elective,,7,,,35");
    expect(body).not.toContain("SMALL");
    const viaAccept = await call("/api/v1/scheduling/demand", { headers: { accept: "text/csv" } });
    expect(viaAccept.body).toBe(body);
    expect((await call("/api/v1/scheduling/demand?format=xml")).status).toBe(400);
  });

  it("aggregates once per tenant within the cache window", async () => {
    await call("/api/v1/scheduling/demand");
    await call("/api/v1/scheduling/demand?programmeTerm=1");
    expect(dbRef.db.log.filter((q) => /per_course AS/.test(q.text))).toHaveLength(1);
  });
});

describe("limits and caching", () => {
  it("429s past the per-minute rate with Retry-After", async () => {
    expect((await call("/api/v1/courses", { key: PREFIX.slow })).status).toBe(200);
    expect((await call("/api/v1/courses", { key: PREFIX.slow })).status).toBe(200);
    const { status, res, body } = await call("/api/v1/courses", { key: PREFIX.slow });
    expect(status).toBe(429);
    expect(res.headers["retry-after"]).toBe("60");
    expect(body.type).toMatch(/rate_limited$/);
  });

  it("429s past the daily cap, counts the denial, and names the reset in Retry-After", async () => {
    const key = { ...dbRef.db.state.keys.find((k) => k.id === 7), ratePerMin: 100 };
    dbRef.db.state.keys = dbRef.db.state.keys.map((k) => (k.id === 7 ? key : k));
    for (let i = 0; i < 3; i++) expect((await call("/api/v1/courses", { key: PREFIX.slow })).status).toBe(200);
    const { status, res, body } = await call("/api/v1/courses", { key: PREFIX.slow });
    expect(status).toBe(429);
    expect(body.type).toMatch(/daily_cap$/);
    expect(Number(res.headers["retry-after"])).toBeGreaterThan(0);
    expect([...dbRef.db.state.usage.values()][0]).toMatchObject({ requests: 3, denied: 1 });
  });

  it("meters each request with ONE atomic upsert: no separate over-cap UPDATE", async () => {
    dbRef.db.state.keys = dbRef.db.state.keys.map((k) => (k.id === 7 ? { ...k, ratePerMin: 100 } : k));
    for (let i = 0; i < 4; i++) await call("/api/v1", { key: PREFIX.slow });
    const usage = dbRef.db.log.filter((q) => /api_key_usage_daily/.test(q.text));
    expect(usage).toHaveLength(4);
    for (const q of usage) expect(q.text).toMatch(/^\s*INSERT INTO api_key_usage_daily[\s\S]*CASE/);
  });

  it("refuses with 503 when the per-key limiter store is down, instead of limiting per instance", async () => {
    redis.limiterFor = (prefix) =>
      prefix.startsWith("pubapi-key") ? { limit: () => Promise.reject(new Error("upstash down")) } : null;
    const { status, res, body } = await call("/api/v1/courses");
    expect(status).toBe(503);
    expect(body.type).toMatch(/rate_limit_unavailable$/);
    expect(body.title).toBe("Service unavailable");
    expect(Number(res.headers["retry-after"])).toBeGreaterThan(0);
    expect(dbRef.db.log.filter((q) => /api_key_usage_daily|FROM courses/.test(q.text))).toEqual([]);
  });

  it("finishes the last_used_at write before the response ends, concurrently with the resource query", async () => {
    const order = [];
    const execute = dbRef.db.execute.bind(dbRef.db);
    dbRef.db.execute = async (q) => {
      const text = JSON.stringify(q);
      const tag = /UPDATE api_keys SET last_used_at/.test(text)
        ? "touch"
        : /FROM courses/.test(text)
          ? "courses"
          : null;
      if (tag) order.push(`${tag}:start`);
      const out = await execute(q);
      if (tag) order.push(`${tag}:end`);
      return out;
    };
    const { status } = await call("/api/v1/courses");
    expect(status).toBe(200);
    expect(order).toContain("touch:end");
    // Started before the resource query finished: parallel, not sequential.
    expect(order.indexOf("touch:start")).toBeLessThan(order.indexOf("courses:end"));
  });

  it("429s an address past the per-IP limit before any key lookup", async () => {
    for (let i = 0; i < 6000; i++) await call("/api/v1", { key: null, ip: "9.9.9.9" });
    dbRef.db.log.length = 0;
    const { status, res } = await call("/api/v1", { ip: "9.9.9.9" });
    expect(status).toBe(429);
    expect(res.headers["retry-after"]).toBe("600");
    expect(dbRef.db.log).toEqual([]);
  });

  it("sends a strong ETag and answers If-None-Match with 304", async () => {
    const first = await call("/api/v1/courses");
    expect(first.res.headers.etag).toMatch(/^"[0-9a-f]{64}"$/);
    expect(first.res.headers["cache-control"]).toBe("private, max-age=300");
    const again = await call("/api/v1/courses", { headers: { "if-none-match": first.res.headers.etag } });
    expect(again.status).toBe(304);
    expect(again.res.body).toBeUndefined();
  });
});

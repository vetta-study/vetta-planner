import { beforeEach, expect, it, vi } from "vitest";

const mockCallGroundedSearchGuarded = vi.fn();
vi.mock("./aiProvider.js", () => ({
  callGroundedSearchGuarded: (...a) => mockCallGroundedSearchGuarded(...a),
  GEMINI_MODELS: { suggest: "gemini-suggest", coach: "gemini-coach" },
}));

const mockScoreCoursesForContext = vi.fn(() => []);
vi.mock("./courseRetrieval.js", () => ({
  scoreCoursesForContext: (...a) => mockScoreCoursesForContext(...a),
}));

vi.mock("../../db/client.js", () => ({
  schema: { courses: { tenantId: "courses.tenantId" } },
}));

vi.mock("drizzle-orm", () => ({ eq: (a, b) => ({ eq: [a, b] }) }));

import { ALL_PROFESSION_TOOLS, base64UrlPad, pickProfessionTools } from "./professionTools.js";

function toolByName(name) {
  return ALL_PROFESSION_TOOLS.find((t) => t.schema.name === name).impl;
}

function baseCtx(overrides) {
  return {
    tenantId: null,
    db: null,
    locale: "en",
    deadlineMs: Date.now() + 60_000,
    budgets: { grounded: 1, external: 10 },
    spent: { grounded: 0, external: 0 },
    evidence: {
      escoSkills: new Set(),
      escoUris: new Set(),
      escoFetchedUris: new Set(),
      escoOccupations: new Map(),
      postingText: "",
      postingCounts: new Map(),
      sources: [],
    },
    groundedUsage: null,
    _courses: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.restoreAllMocks();
  vi.stubGlobal("fetch", vi.fn());
});

// ── base64UrlPad — regression-locks the 403-vs-200 discovery ───────────────
it("base64UrlPad keeps padding and swaps to URL-safe characters", () => {
  const encoded = base64UrlPad("12727-IN1382706-S");
  expect(encoded).not.toMatch(/[+/]/);
  // Must NOT strip trailing "=" — that's exactly what causes a 403.
  expect(Buffer.from(encoded.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8")).toBe(
    "12727-IN1382706-S"
  );
});

// ── esco_search_occupation ──────────────────────────────────────────────────
it("esco_search_occupation maps results and records uris in evidence", async () => {
  fetch.mockResolvedValueOnce({
    ok: true,
    json: () =>
      Promise.resolve({
        _embedded: {
          results: [{ title: "aerospace engineer", uri: "http://esco/x", preferredLabel: { de: "Ingenieur" } }],
        },
      }),
  });
  const ctx = baseCtx();
  const out = await toolByName("esco_search_occupation")({ query: "aerospace engineer" }, ctx);
  expect(out.results[0]).toEqual(
    expect.objectContaining({ title: "aerospace engineer", uri: "http://esco/x", titleDe: "Ingenieur" })
  );
  expect(ctx.evidence.escoUris.has("http://esco/x")).toBe(true);
});

it("esco_search_occupation returns {error} on a non-200 without throwing", async () => {
  fetch.mockResolvedValueOnce({ ok: false, status: 500 });
  const out = await toolByName("esco_search_occupation")({ query: "x" }, baseCtx());
  expect(out.error).toMatch(/http_500/);
});

it("esco_search_occupation returns {error} on malformed JSON", async () => {
  fetch.mockResolvedValueOnce({ ok: true, json: () => Promise.reject(new Error("bad")) });
  const out = await toolByName("esco_search_occupation")({ query: "x" }, baseCtx());
  expect(out.error).toMatch(/bad_json/);
});

it("issues no fetch when the deadline has already passed", async () => {
  const ctx = baseCtx({ deadlineMs: Date.now() - 1000 });
  const out = await toolByName("esco_search_occupation")({ query: "x" }, ctx);
  expect(out.error).toMatch(/deadline/);
  expect(fetch).not.toHaveBeenCalled();
});

// ── esco_get_occupation ──────────────────────────────────────────────────────
it("esco_get_occupation rejects a uri not returned by esco_search_occupation this run", async () => {
  const out = await toolByName("esco_get_occupation")({ uri: "http://esco/unseen" }, baseCtx());
  expect(out.error).toMatch(/not returned by esco_search_occupation/);
  expect(fetch).not.toHaveBeenCalled();
});

it("esco_get_occupation fetches EN+DE in parallel and records skill evidence", async () => {
  const ctx = baseCtx({
    locale: "de",
    evidence: {
      escoSkills: new Set(),
      escoUris: new Set(["http://esco/x"]),
      escoFetchedUris: new Set(),
      escoOccupations: new Map(),
      postingText: "",
      postingCounts: new Map(),
      sources: [],
    },
  });
  fetch
    .mockResolvedValueOnce({
      ok: true,
      json: () =>
        Promise.resolve({
          title: "aerospace engineer",
          description: { en: { literal: "desc" } },
          _links: { hasEssentialSkill: [{ title: "orbital mechanics" }], hasOptionalSkill: [] },
        }),
    })
    .mockResolvedValueOnce({
      ok: true,
      json: () =>
        Promise.resolve({
          title: "Ingenieur",
          description: { de: { literal: "Beschreibung" } },
          _links: { hasEssentialSkill: [{ title: "Bahnmechanik" }], hasOptionalSkill: [] },
        }),
    });
  const out = await toolByName("esco_get_occupation")({ uri: "http://esco/x" }, ctx);
  expect(out.title).toBe("aerospace engineer");
  expect(out.titleDe).toBe("Ingenieur");
  expect(ctx.evidence.escoSkills.has("orbital mechanics")).toBe(true);
  expect(ctx.evidence.escoSkills.has("bahnmechanik")).toBe(true);
  expect(ctx.evidence.escoFetchedUris.has("http://esco/x")).toBe(true);
  expect(ctx.evidence.escoOccupations.get("http://esco/x").skills.has("orbital mechanics")).toBe(true);
  expect(ctx.evidence.sources.some((s) => s.type === "esco")).toBe(true);
});

// ── job_postings_search ──────────────────────────────────────────────────────
it("job_postings_search records the total count and clamps size to 10", async () => {
  fetch.mockResolvedValueOnce({
    ok: true,
    json: () =>
      Promise.resolve({ maxErgebnisse: 686, stellenangebote: [{ refnr: "r1", titel: "t", beruf: "Ingenieur" }] }),
  });
  const ctx = baseCtx();
  const out = await toolByName("job_postings_search")({ query: "Luft- und Raumfahrt Ingenieur", size: 999 }, ctx);
  expect(out.totalCount).toBe(686);
  expect(ctx.evidence.postingCounts.get("Luft- und Raumfahrt Ingenieur")).toBe(686);
  const url = fetch.mock.calls[0][0];
  expect(url).toContain("size=10");
});

// ── job_posting_details ──────────────────────────────────────────────────────
it("job_posting_details caps at 5 refs and uses padded URL-safe base64 in the request URL", async () => {
  fetch.mockResolvedValue({
    ok: true,
    json: () => Promise.resolve({ stellenangebotsBeschreibung: "Body text here", titel: "Job", arbeitgeber: "Firma" }),
  });
  const ctx = baseCtx();
  const refs = ["r1", "r2", "r3", "r4", "r5", "r6"];
  const out = await toolByName("job_posting_details")({ refs }, ctx);
  expect(out.results).toHaveLength(5);
  expect(fetch).toHaveBeenCalledTimes(5);
  const requestedUrl = fetch.mock.calls[0][0];
  expect(requestedUrl).toContain(base64UrlPad("r1"));
  expect(ctx.evidence.postingText).toContain("Body text here");
  expect(ctx.evidence.sources.some((s) => s.type === "arbeitsagentur")).toBe(true);
});

// ── web_search_role ──────────────────────────────────────────────────────────
it("web_search_role refuses a second call once the grounded budget is spent", async () => {
  mockCallGroundedSearchGuarded.mockResolvedValue({
    ok: true,
    text: "t",
    citationTitles: [],
    citationUrls: [],
    usage: null,
  });
  const ctx = baseCtx();
  const first = await toolByName("web_search_role")({ query: "x" }, ctx);
  expect(first.error).toBeUndefined();
  const second = await toolByName("web_search_role")({ query: "x" }, ctx);
  expect(second.error).toMatch(/budget exhausted/);
  expect(mockCallGroundedSearchGuarded).toHaveBeenCalledTimes(1);
});

// ── tenant_catalogue_overlap ──────────────────────────────────────────────────
it("tenant_catalogue_overlap returns no courses when tenantId is absent (tenant isolation)", async () => {
  const out = await toolByName("tenant_catalogue_overlap")({ skills: ["x"] }, baseCtx({ tenantId: null }));
  expect(out).toEqual({ courses: [] });
});

// ── registry ──────────────────────────────────────────────────────────────────
it("pickProfessionTools returns matching {tools, toolImpls} pairs", () => {
  const { tools, toolImpls } = pickProfessionTools(["esco_search_occupation", "web_search_role"]);
  expect(tools.map((t) => t.name).sort()).toEqual(["esco_search_occupation", "web_search_role"]);
  expect(typeof toolImpls.esco_search_occupation).toBe("function");
});

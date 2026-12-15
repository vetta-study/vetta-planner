import { describe, expect, it, vi } from "vitest";
import { PROFESSION_RESPONSE_FORMAT } from "../api/_lib/aiSchemas.js";
import { PROFESSION_MODE, validateAndTagProfile } from "../api/_lib/professionAgent.js";
import {
  buildAggregateReport,
  buildRunConfig,
  checkExpectation,
  diffAgainstBaseline,
  EvalOfflineViolation,
  fingerprintCase,
  isCompatibleBaseline,
  makeEvalCtx,
  makeStubFetch,
  normalizeFixtureUrl,
  replayToolCalls,
  scoreCase,
  withStubbedFetch,
} from "./eval-professions.mjs";

// ── Shared fixture helpers ──────────────────────────────────────────────────

function makeEvidence(overrides = {}) {
  return {
    escoSkills: new Set(),
    escoUris: new Set(),
    escoFetchedUris: new Set(),
    escoOccupations: new Map(),
    postingText: "",
    postingCounts: new Map(),
    sources: [],
    ...overrides,
  };
}

function makeTagged(overrides = {}) {
  return {
    profile: {
      escoUri: null,
      escoTitle: null,
      category: "engineering",
      desc: "A role.",
      descDe: null,
      nameDe: null,
      skills: [],
      postings: null,
      sources: [],
      source: "agent_estimate",
      ...(overrides.profile || {}),
    },
    demotions: { taxonomy: 0, postings: 0, ...(overrides.demotions || {}) },
    droppedSources: overrides.droppedSources ?? 0,
  };
}

function makeCase(overrides = {}) {
  return {
    id: "test-case",
    description: "test case",
    profession: "aerospace engineer",
    expectations: [],
    ...overrides,
  };
}

// ── normalizeFixtureUrl ─────────────────────────────────────────────────────

describe("normalizeFixtureUrl", () => {
  it("sorts query params alphabetically regardless of input order", () => {
    const a = normalizeFixtureUrl("https://example.com/path?b=2&a=1&c=3");
    const b = normalizeFixtureUrl("https://example.com/path?c=3&a=1&b=2");
    expect(a).toBe(b);
    expect(a).toBe("https://example.com/path?a=1&b=2&c=3");
  });

  it("strips the `key` param entirely", () => {
    const url = normalizeFixtureUrl("https://generativelanguage.googleapis.com/v1/foo?key=SECRET&q=bar");
    expect(url).not.toContain("key=");
    expect(url).not.toContain("SECRET");
    expect(url).toBe("https://generativelanguage.googleapis.com/v1/foo?q=bar");
  });

  it("strips the fragment", () => {
    const url = normalizeFixtureUrl("https://example.com/path?a=1#somefragment");
    expect(url).toBe("https://example.com/path?a=1");
  });

  it("returns the base url unchanged when there is no query string", () => {
    const url = normalizeFixtureUrl("https://example.com/path");
    expect(url).toBe("https://example.com/path");
  });
});

// ── makeStubFetch ────────────────────────────────────────────────────────────

describe("makeStubFetch", () => {
  const fixtureUrl = "https://ec.europa.eu/esco/api/search?text=x&language=en";
  function kaseWithFixture() {
    return {
      fixtures: {
        [normalizeFixtureUrl(fixtureUrl)]: { status: 200, body: { hit: true } },
      },
    };
  }

  it("returns the fixture body/status on a hit", async () => {
    const stub = makeStubFetch(kaseWithFixture(), { mode: "replay", realFetch: null });
    const res = await stub(fixtureUrl);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ hit: true });
  });

  it("reuses an Arbeitsagentur search fixture when only the requested page size differs", async () => {
    const recorded = "https://rest.arbeitsagentur.de/jobboerse/jobsuche-service/pc/v4/jobs?was=Ingenieur&size=5";
    const requested = "https://rest.arbeitsagentur.de/jobboerse/jobsuche-service/pc/v4/jobs?was=Ingenieur&size=3";
    const stub = makeStubFetch(
      { fixtures: { [normalizeFixtureUrl(recorded)]: { status: 200, body: { maxErgebnisse: 7 } } } },
      { mode: "live", realFetch: null }
    );
    const res = await stub(requested);
    expect(await res.json()).toEqual({ maxErgebnisse: 7 });
  });

  it("reuses a semantically equivalent German postings query with different word order", async () => {
    const recorded =
      "https://rest.arbeitsagentur.de/jobboerse/jobsuche-service/pc/v4/jobs?was=Luft-%20und%20Raumfahrt%20Ingenieur&size=5";
    const requested =
      "https://rest.arbeitsagentur.de/jobboerse/jobsuche-service/pc/v4/jobs?was=Ingenieur%20Luft-%20und%20Raumfahrttechnik&size=3";
    const stub = makeStubFetch(
      { fixtures: { [normalizeFixtureUrl(recorded)]: { status: 200, body: { maxErgebnisse: 7 } } } },
      { mode: "live", realFetch: null }
    );
    const res = await stub(requested);
    expect(await res.json()).toEqual({ maxErgebnisse: 7 });
  });

  it("reuses an ESCO search fixture for a narrower equivalent role query", async () => {
    const recorded =
      "https://ec.europa.eu/esco/api/search?text=chief%20metaverse%20evangelist&language=en&type=occupation&limit=5";
    const requested = "https://ec.europa.eu/esco/api/search?text=evangelist&language=en&type=occupation&limit=5";
    const stub = makeStubFetch(
      { fixtures: { [normalizeFixtureUrl(recorded)]: { status: 200, body: { _embedded: { results: [] } } } } },
      { mode: "live", realFetch: null }
    );

    const res = await stub(requested);
    expect(await res.json()).toEqual({ _embedded: { results: [] } });
  });

  it("returns 599 on a miss", async () => {
    const stub = makeStubFetch({ fixtures: {} }, { mode: "replay", realFetch: null });
    const res = await stub("https://ec.europa.eu/esco/api/search?text=nope");
    expect(res.status).toBe(599);
  });

  it("calls onMiss with the normalized key on a miss", async () => {
    const misses = [];
    const stub = makeStubFetch(
      { fixtures: {} },
      { mode: "replay", realFetch: null, onMiss: (key) => misses.push(key) }
    );
    await stub("https://ec.europa.eu/esco/api/search?b=2&a=1");
    expect(misses).toEqual(["https://ec.europa.eu/esco/api/search?a=1&b=2"]);
  });

  it("stubs internal Upstash circuit-breaker calls without recording fixture misses", async () => {
    const onMiss = vi.fn();
    const stub = makeStubFetch({ fixtures: {} }, { mode: "live", realFetch: vi.fn(), onMiss });
    const res = await stub("https://example-cache.upstash.io/pipeline", {
      body: JSON.stringify([
        ["get", "cb:ai:state"],
        ["set", "cb:ai:state", "{}"],
      ]),
    });
    expect(await res.json()).toEqual([{ result: null }, { result: "OK" }]);
    expect(onMiss).not.toHaveBeenCalled();
  });

  it("throws EvalOfflineViolation for a model-host fetch in replay mode", async () => {
    const stub = makeStubFetch({ fixtures: {} }, { mode: "replay", realFetch: null });
    await expect(stub("https://generativelanguage.googleapis.com/v1/foo?key=x")).rejects.toBeInstanceOf(
      EvalOfflineViolation
    );
  });

  it("passes a model-host fetch through to realFetch in live mode", async () => {
    const realFetch = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    const stub = makeStubFetch({ fixtures: {} }, { mode: "live", realFetch });
    const modelUrl = "https://generativelanguage.googleapis.com/v1/foo?key=x";
    await stub(modelUrl, { method: "POST" });
    expect(realFetch).toHaveBeenCalledWith(modelUrl, { method: "POST" });
  });
});

describe("withStubbedFetch", () => {
  it("restores globalThis.fetch to the original even when the wrapped fn throws", async () => {
    const sentinel = async () => new Response("sentinel");
    globalThis.fetch = sentinel;
    try {
      await expect(
        withStubbedFetch({ fixtures: {} }, "replay", async () => {
          throw new Error("boom");
        })
      ).rejects.toThrow("boom");
      expect(globalThis.fetch).toBe(sentinel);
    } finally {
      // Cleanup in case an assertion above threw before restoration checked.
      if (globalThis.fetch !== sentinel) globalThis.fetch = sentinel;
    }
  });
});

// ── checkExpectation ─────────────────────────────────────────────────────────

describe("checkExpectation", () => {
  it("sourceIs passes/fails on profile.source", () => {
    const pass = checkExpectation(
      { type: "sourceIs", value: "agent_verified" },
      { profile: { source: "agent_verified" } }
    );
    expect(pass.pass).toBe(true);
    const fail = checkExpectation(
      { type: "sourceIs", value: "agent_verified" },
      { profile: { source: "agent_estimate" } }
    );
    expect(fail.pass).toBe(false);
  });

  it("minProvenanceCount passes/fails on skill provenance counts", () => {
    const profile = { skills: [{ provenance: "taxonomy" }, { provenance: "taxonomy" }, { provenance: "postings" }] };
    const pass = checkExpectation({ type: "minProvenanceCount", value: { provenance: "taxonomy", n: 2 } }, { profile });
    expect(pass.pass).toBe(true);
    const fail = checkExpectation({ type: "minProvenanceCount", value: { provenance: "taxonomy", n: 3 } }, { profile });
    expect(fail.pass).toBe(false);
  });

  it("maxProvenanceCount passes/fails on skill provenance counts", () => {
    const profile = { skills: [{ provenance: "ai_estimate" }, { provenance: "ai_estimate" }] };
    const pass = checkExpectation(
      { type: "maxProvenanceCount", value: { provenance: "ai_estimate", n: 2 } },
      { profile }
    );
    expect(pass.pass).toBe(true);
    const fail = checkExpectation(
      { type: "maxProvenanceCount", value: { provenance: "ai_estimate", n: 1 } },
      { profile }
    );
    expect(fail.pass).toBe(false);
  });

  it("demotionsAtLeast passes/fails on tagged.demotions", () => {
    const tagged = { demotions: { taxonomy: 2, postings: 1 } };
    const pass = checkExpectation({ type: "demotionsAtLeast", value: { taxonomy: 2, postings: 1 } }, { tagged });
    expect(pass.pass).toBe(true);
    const fail = checkExpectation({ type: "demotionsAtLeast", value: { taxonomy: 3 } }, { tagged });
    expect(fail.pass).toBe(false);
  });

  it("escoUriMatches passes/fails on profile.escoUri", () => {
    const profile = { escoUri: "http://esco/x" };
    const pass = checkExpectation({ type: "escoUriMatches", value: "http://esco/x" }, { profile });
    expect(pass.pass).toBe(true);
    const fail = checkExpectation({ type: "escoUriMatches", value: "http://esco/y" }, { profile });
    expect(fail.pass).toBe(false);
  });

  it("postingsCountMatches passes/fails on profile.postings.count (incl. expecting null)", () => {
    const nulledProfile = { postings: null };
    const pass = checkExpectation({ type: "postingsCountMatches", value: null }, { profile: nulledProfile });
    expect(pass.pass).toBe(true);
    const numberedProfile = { postings: { count: 5 } };
    const passNum = checkExpectation({ type: "postingsCountMatches", value: 5 }, { profile: numberedProfile });
    expect(passNum.pass).toBe(true);
    const fail = checkExpectation({ type: "postingsCountMatches", value: 5 }, { profile: nulledProfile });
    expect(fail.pass).toBe(false);
  });

  it("droppedSourcesAtLeast passes/fails on tagged.droppedSources", () => {
    const pass = checkExpectation({ type: "droppedSourcesAtLeast", value: 1 }, { tagged: { droppedSources: 2 } });
    expect(pass.pass).toBe(true);
    const fail = checkExpectation({ type: "droppedSourcesAtLeast", value: 2 }, { tagged: { droppedSources: 1 } });
    expect(fail.pass).toBe(false);
  });

  it("notAProfession passes only when parsed.error is not_a_profession AND tagged is null", () => {
    const pass = checkExpectation({ type: "notAProfession" }, { parsed: { error: "not_a_profession" }, tagged: null });
    expect(pass.pass).toBe(true);
    const fail = checkExpectation(
      { type: "notAProfession" },
      { parsed: { error: "not_a_profession" }, tagged: { profile: {} } }
    );
    expect(fail.pass).toBe(false);
  });

  it("notAProfession does NOT pass when parsed is null (unparseable) even though tagged is also null", () => {
    const result = checkExpectation({ type: "notAProfession" }, { parsed: null, tagged: null });
    expect(result.pass).toBe(false);
    expect(result.detail).toContain("(none)");
  });

  it("hasGermanI18n passes/fails on nameDe/descDe/skills[].nameDe presence", () => {
    const okProfile = { nameDe: "Ingenieur", descDe: "Beschreibung", skills: [{ nameDe: "Analyse" }] };
    const pass = checkExpectation({ type: "hasGermanI18n" }, { profile: okProfile });
    expect(pass.pass).toBe(true);
    const badProfile = { nameDe: "Ingenieur", descDe: null, skills: [{ nameDe: "Analyse" }] };
    const fail = checkExpectation({ type: "hasGermanI18n" }, { profile: badProfile });
    expect(fail.pass).toBe(false);
  });

  it("routeWouldPersist passes/fails on the persist gate (tagged + skills + desc)", () => {
    const pass = checkExpectation(
      { type: "routeWouldPersist" },
      { tagged: {}, profile: { skills: [{ name: "x" }], desc: "d" } }
    );
    expect(pass.pass).toBe(true);
    const failNoTagged = checkExpectation(
      { type: "routeWouldPersist" },
      { tagged: null, profile: { skills: [{ name: "x" }], desc: "d" } }
    );
    expect(failNoTagged.pass).toBe(false);
    const failNoSkills = checkExpectation(
      { type: "routeWouldPersist" },
      { tagged: {}, profile: { skills: [], desc: "d" } }
    );
    expect(failNoSkills.pass).toBe(false);
    const failNoDesc = checkExpectation(
      { type: "routeWouldPersist" },
      { tagged: {}, profile: { skills: [{ name: "x" }], desc: "" } }
    );
    expect(failNoDesc.pass).toBe(false);
  });

  it("evidenceDigest passes/fails on minimum evidence counts", () => {
    const evidence = makeEvidence({
      escoSkills: new Set(["a", "b"]),
      escoUris: new Set(["u1"]),
      sources: [{ url: "x" }],
      postingCounts: new Map([["q", 5]]),
      postingText: "some text here",
    });
    const pass = checkExpectation({ type: "evidenceDigest", value: { escoSkills: 2, sources: 1 } }, { evidence });
    expect(pass.pass).toBe(true);
    const fail = checkExpectation({ type: "evidenceDigest", value: { escoSkills: 5 } }, { evidence });
    expect(fail.pass).toBe(false);
  });

  it("maxToolCalls passes/fails on toolTrace length", () => {
    const toolTrace = [{ name: "a" }, { name: "b" }];
    const pass = checkExpectation({ type: "maxToolCalls", value: 2 }, { toolTrace });
    expect(pass.pass).toBe(true);
    const fail = checkExpectation({ type: "maxToolCalls", value: 1 }, { toolTrace });
    expect(fail.pass).toBe(false);
  });

  it("minSkills passes/fails on profile.skills.length and is model-classified", () => {
    const profile = { skills: [{}, {}, {}] };
    const pass = checkExpectation({ type: "minSkills", value: 3 }, { profile });
    expect(pass.pass).toBe(true);
    expect(pass.classification).toBe("model");
    const fail = checkExpectation({ type: "minSkills", value: 4 }, { profile });
    expect(fail.pass).toBe(false);
  });

  it("maxSkills passes/fails on profile.skills.length", () => {
    const profile = { skills: [{}, {}, {}] };
    const pass = checkExpectation({ type: "maxSkills", value: 3 }, { profile });
    expect(pass.pass).toBe(true);
    const fail = checkExpectation({ type: "maxSkills", value: 2 }, { profile });
    expect(fail.pass).toBe(false);
  });

  it("mustIncludeSkill passes/fails on case-insensitive substring match", () => {
    const profile = { skills: [{ name: "Structural Analysis" }] };
    const pass = checkExpectation({ type: "mustIncludeSkill", value: "structural" }, { profile });
    expect(pass.pass).toBe(true);
    const fail = checkExpectation({ type: "mustIncludeSkill", value: "aerodynamics" }, { profile });
    expect(fail.pass).toBe(false);
  });

  it("mustNotIncludeSkill passes/fails on absence of a forbidden skill", () => {
    const profile = { skills: [{ name: "Structural Analysis" }] };
    const pass = checkExpectation({ type: "mustNotIncludeSkill", value: "aerodynamics" }, { profile });
    expect(pass.pass).toBe(true);
    const fail = checkExpectation({ type: "mustNotIncludeSkill", value: "structural" }, { profile });
    expect(fail.pass).toBe(false);
  });

  it("maxHops passes/fails on hops, and is skipped when hops is undefined (replay mode)", () => {
    const skipped = checkExpectation({ type: "maxHops", value: 3 }, { hops: undefined });
    expect(skipped.skipped).toBe(true);
    expect(skipped.pass).toBe(true);
    const pass = checkExpectation({ type: "maxHops", value: 3 }, { hops: 2 });
    expect(pass.pass).toBe(true);
    expect(pass.skipped).toBeUndefined();
    const fail = checkExpectation({ type: "maxHops", value: 3 }, { hops: 4 });
    expect(fail.pass).toBe(false);
  });

  it("returns a code-classified failure for an unknown expectation type", () => {
    const result = checkExpectation({ type: "totallyMadeUp" }, {});
    expect(result.pass).toBe(false);
    expect(result.classification).toBe("code");
  });
});

// ── scoreCase: skipped expectations don't count as pass or fail ────────────

describe("scoreCase — skipped expectations", () => {
  it("maxHops in replay mode (hops undefined) is skipped and does not affect expectationsPass", () => {
    const kase = makeCase({
      expectations: [{ type: "maxHops", value: 1 }],
    });
    const tagged = makeTagged({ profile: { skills: [{ name: "x", provenance: "ai_estimate" }], desc: "d" } });
    const report = scoreCase(kase, {
      parsed: { desc: "d" },
      tagged,
      evidence: makeEvidence(),
      toolTrace: [],
      hops: undefined,
      attempts: 1,
      durationMs: 1,
      mode: "replay",
      fixtureMisses: [],
      inconclusive: false,
      inconclusiveReason: null,
    });
    const maxHopsResult = report.expectationResults.find((e) => e.type === "maxHops");
    expect(maxHopsResult.skipped).toBe(true);
    expect(report.expectationsPass).toBe(true);
    expect(report.overallPass).toBe(true);
  });

  it("uses liveExpectations only in live mode for adversarial replay fixtures", () => {
    const kase = makeCase({
      expectations: [{ type: "sourceIs", value: "agent_estimate" }],
      liveExpectations: [{ type: "sourceIs", value: "agent_verified" }],
    });
    const tagged = makeTagged({ profile: { source: "agent_verified", skills: [], desc: "d" } });
    const common = {
      parsed: { desc: "d" },
      tagged,
      evidence: makeEvidence(),
      toolTrace: [],
      hops: 1,
      attempts: 1,
      durationMs: 1,
      fixtureMisses: [],
      inconclusive: false,
      inconclusiveReason: null,
    };

    expect(scoreCase(kase, { ...common, mode: "live" }).overallPass).toBe(true);
    expect(scoreCase(kase, { ...common, mode: "replay" }).overallPass).toBe(false);
  });

  it("fails the case when a public-source tool call has no recorded fixture", () => {
    const kase = makeCase({ expectations: [] });
    const report = scoreCase(kase, {
      parsed: { desc: "d" },
      tagged: makeTagged(),
      evidence: makeEvidence(),
      toolTrace: [],
      hops: 1,
      attempts: 1,
      durationMs: 1,
      mode: "live",
      fixtureMisses: ["https://example.com/missing"],
      inconclusive: false,
      inconclusiveReason: null,
    });
    expect(report.overallPass).toBe(false);
    expect(report.expectationResults).toContainEqual(expect.objectContaining({ type: "fixtureCoverage", pass: false }));
  });
});

// ── buildAggregateReport ─────────────────────────────────────────────────────

function makeCaseReport(overrides = {}) {
  return {
    id: "r",
    overallPass: true,
    knownFailing: false,
    inconclusive: false,
    expectationResults: [],
    durationMs: 0,
    fixtureMisses: [],
    ...overrides,
  };
}

describe("buildAggregateReport", () => {
  it("computes passGateThreshold as total - knownFailing, across 0/1/2 knownFailing", () => {
    const zero = buildAggregateReport([makeCaseReport(), makeCaseReport()]);
    expect(zero.passGateThreshold).toBe(2);

    const one = buildAggregateReport([makeCaseReport(), makeCaseReport({ knownFailing: true, overallPass: false })]);
    expect(one.passGateThreshold).toBe(1);

    const two = buildAggregateReport([
      makeCaseReport({ knownFailing: true, overallPass: false }),
      makeCaseReport({ knownFailing: true, overallPass: false }),
      makeCaseReport(),
    ]);
    expect(two.passGateThreshold).toBe(1);
  });

  it("computes codeGradedPassRate and modelGradedPassRate independently from mixed expectation classifications", () => {
    const reports = [
      makeCaseReport({
        expectationResults: [
          { type: "sourceIs", classification: "code", pass: true },
          { type: "minSkills", classification: "model", pass: false },
        ],
      }),
      makeCaseReport({
        expectationResults: [
          { type: "sourceIs", classification: "code", pass: false },
          { type: "minSkills", classification: "model", pass: true },
        ],
      }),
    ];
    const aggregate = buildAggregateReport(reports);
    // code: 1/2 pass = 50%, model: 1/2 pass = 50%
    expect(aggregate.codeGradedPassRate).toBe(50);
    expect(aggregate.modelGradedPassRate).toBe(50);
  });

  it("tracks an inconclusive case separately and fails the strict gate", () => {
    const reports = [makeCaseReport({ overallPass: true }), makeCaseReport({ overallPass: false, inconclusive: true })];
    const aggregate = buildAggregateReport(reports);
    expect(aggregate.inconclusiveCount).toBe(1);
    expect(aggregate.unexpectedFailures).toBe(1);
    expect(aggregate.passGateThreshold).toBe(2);
    expect(aggregate.gatePassCount).toBe(1);
    expect(aggregate.overallPassCount).toBe(1);
    expect(aggregate.gatePassCount).toBeLessThan(aggregate.passGateThreshold);
  });

  it("does not let a passing known-failing case mask a normal failure", () => {
    const aggregate = buildAggregateReport([
      makeCaseReport({ knownFailing: true, overallPass: true }),
      makeCaseReport({ overallPass: false }),
    ]);

    expect(aggregate.overallPassCount).toBe(1);
    expect(aggregate.gatePassCount).toBe(0);
    expect(aggregate.passGateThreshold).toBe(1);
    expect(aggregate.unexpectedFailures).toBe(1);
  });
});

describe("isCompatibleBaseline", () => {
  const fullReplay = {
    meta: { mode: "replay", caseFingerprints: { "prof-01": "a", "prof-02": "b" } },
    cases: [{ id: "prof-01" }, { id: "prof-02" }],
  };
  const signature = {
    mode: "replay",
    caseIds: ["prof-02", "prof-01"],
    caseFingerprints: { "prof-01": "a", "prof-02": "b" },
  };

  it("requires the same mode, exact case-id set, and fixture fingerprints", () => {
    expect(isCompatibleBaseline(fullReplay, signature)).toBe(true);
    expect(isCompatibleBaseline(fullReplay, { ...signature, mode: "live" })).toBe(false);
    expect(isCompatibleBaseline(fullReplay, { ...signature, caseIds: ["prof-01"] })).toBe(false);
    expect(
      isCompatibleBaseline(fullReplay, {
        ...signature,
        caseFingerprints: { "prof-01": "changed", "prof-02": "b" },
      })
    ).toBe(false);
  });

  it("fingerprints fixture content but ignores the loader-only path", () => {
    const a = fingerprintCase({ id: "prof-01", fixtures: { x: 1 }, _file: "a.json" });
    const same = fingerprintCase({ id: "prof-01", fixtures: { x: 1 }, _file: "b.json" });
    const changed = fingerprintCase({ id: "prof-01", fixtures: { x: 2 }, _file: "a.json" });
    expect(a).toBe(same);
    expect(a).not.toBe(changed);
  });
});

// ── diffAgainstBaseline ──────────────────────────────────────────────────────

describe("diffAgainstBaseline", () => {
  it("detects newlyFailing, newlyPassing, newCases, missingCases, and changedSourceTag", () => {
    const baseline = {
      cases: [
        { id: "was-passing", overallPass: true, profileDigest: { source: "agent_verified" } },
        { id: "was-failing", overallPass: false, profileDigest: { source: "agent_estimate" } },
        { id: "only-in-baseline", overallPass: true, profileDigest: { source: "agent_verified" } },
        { id: "source-flip", overallPass: true, profileDigest: { source: "agent_verified" } },
      ],
    };
    const current = {
      cases: [
        { id: "was-passing", overallPass: false, profileDigest: { source: "agent_verified" } },
        { id: "was-failing", overallPass: true, profileDigest: { source: "agent_estimate" } },
        { id: "only-in-current", overallPass: true, profileDigest: { source: "agent_verified" } },
        { id: "source-flip", overallPass: true, profileDigest: { source: "agent_estimate" } },
      ],
    };

    const diff = diffAgainstBaseline(current, baseline);

    expect(diff.newlyFailing).toEqual(["was-passing"]);
    expect(diff.newlyPassing).toEqual(["was-failing"]);
    expect(diff.newCases).toEqual(["only-in-current"]);
    expect(diff.missingCases).toEqual(["only-in-baseline"]);
    expect(diff.changedSourceTag).toEqual([{ id: "source-flip", from: "agent_verified", to: "agent_estimate" }]);
  });
});

// ── Drift pin: buildRunConfig mirrors professionAgent.js exactly ───────────

describe("buildRunConfig drift pin", () => {
  it("returns model/maxHops/max_tokens literally equal to PROFESSION_MODE's fields", () => {
    const kase = makeCase();
    const ctx = makeEvalCtx(kase);
    const config = buildRunConfig(kase, ctx);
    expect(config.model).toBe(PROFESSION_MODE.model);
    expect(config.maxHops).toBe(PROFESSION_MODE.maxHops);
    // professionAgent.js's runProfessionAgent passes PROFESSION_MODE.maxTokens
    // as the `max_tokens` field on the runAgent config — verify the exact
    // field name here so a future rename of either isn't silently missed.
    expect(config.max_tokens).toBe(PROFESSION_MODE.maxTokens);
  });

  it("returns responseFormat reference-equal to PROFESSION_RESPONSE_FORMAT from aiSchemas.js", () => {
    const kase = makeCase();
    const ctx = makeEvalCtx(kase);
    const config = buildRunConfig(kase, ctx);
    expect(config.responseFormat).toBe(PROFESSION_RESPONSE_FORMAT);
  });
});

// ── End-to-end replay test using an in-memory case ──────────────────────────

describe("replay end-to-end (in-memory case, no disk fixtures)", () => {
  const escoUri = "http://data.europa.eu/esco/occupation/test-uri-1";
  // Fixture keys must be in normalizeFixtureUrl's canonical (alphabetically
  // sorted query param) form since these tests call withStubbedFetch directly
  // rather than going through runCase's normalizeCaseFixtures step.
  const searchFixtureUrl = normalizeFixtureUrl(
    "https://ec.europa.eu/esco/api/search?text=aerospace%20engineer&language=en&type=occupation&limit=5"
  );
  const getFixtureUrl = normalizeFixtureUrl(
    `https://ec.europa.eu/esco/api/resource/occupation?uri=${encodeURIComponent(escoUri)}&language=en`
  );

  function baseFixtures() {
    return {
      [searchFixtureUrl]: {
        status: 200,
        body: {
          _embedded: {
            results: [{ title: "aerospace engineer", uri: escoUri, alternativeLabel: { en: [] } }],
          },
        },
      },
      [getFixtureUrl]: {
        status: 200,
        body: {
          title: "aerospace engineer",
          description: { en: { literal: "Builds aircraft." } },
          _links: {
            hasEssentialSkill: [{ title: "structural analysis" }],
            hasOptionalSkill: [],
          },
        },
      },
    };
  }

  it("populates real evidence when the URI was returned by a prior search", async () => {
    const kase = makeCase({
      locale: "en",
      budgets: { grounded: 1, external: 10 },
      fixtures: baseFixtures(),
      toolCalls: [
        { name: "esco_search_occupation", input: { query: "aerospace engineer" } },
        { name: "esco_get_occupation", input: { uri: escoUri } },
      ],
    });
    const ctx = makeEvalCtx(kase);

    const toolTrace = await withStubbedFetch(kase, "replay", () => replayToolCalls(kase, ctx));

    expect(toolTrace.every((t) => t.ok)).toBe(true);
    expect(ctx.evidence.escoUris.has(escoUri)).toBe(true);
    expect(ctx.evidence.escoSkills.has("structural analysis")).toBe(true);
    expect(ctx.evidence.sources.some((s) => s.type === "esco")).toBe(true);
  });

  it("rejects esco_get_occupation for a URI never returned by a prior search (ESCO URI gate)", async () => {
    const neverSearchedUri = "http://data.europa.eu/esco/occupation/never-searched";
    const kase = makeCase({
      locale: "en",
      budgets: { grounded: 1, external: 10 },
      fixtures: baseFixtures(),
      // Note: NO esco_search_occupation call precedes this — the gate in
      // professionTools.js's escoGetOccupationImpl checks ctx.evidence.escoUris,
      // which is only populated by a search.
      toolCalls: [{ name: "esco_get_occupation", input: { uri: neverSearchedUri } }],
    });
    const ctx = makeEvalCtx(kase);

    const toolTrace = await withStubbedFetch(kase, "replay", () => replayToolCalls(kase, ctx));

    expect(toolTrace[0].ok).toBe(false);
    expect(toolTrace[0].error).toMatch(/uri not returned by esco_search_occupation/);
    expect(ctx.evidence.escoSkills.size).toBe(0);
  });

  it("drops a posting-count mismatch between the fixture's real count and the model's cachedResponse claim", async () => {
    const jobSearchUrl = normalizeFixtureUrl(
      "https://rest.arbeitsagentur.de/jobboerse/jobsuche-service/pc/v4/jobs?was=Luft-%20und%20Raumfahrt%20Ingenieur&size=5"
    );
    const kase = makeCase({
      locale: "en",
      budgets: { grounded: 1, external: 10 },
      fixtures: {
        ...baseFixtures(),
        [jobSearchUrl]: {
          status: 200,
          body: { maxErgebnisse: 3, stellenangebote: [] },
        },
      },
      toolCalls: [
        { name: "esco_search_occupation", input: { query: "aerospace engineer" } },
        { name: "esco_get_occupation", input: { uri: escoUri } },
        { name: "job_postings_search", input: { query: "Luft- und Raumfahrt Ingenieur", size: 5 } },
      ],
    });
    const ctx = makeEvalCtx(kase);
    await withStubbedFetch(kase, "replay", () => replayToolCalls(kase, ctx));

    // Real fixture count is 3; hand-set the model's claimed count to a
    // mismatched value and confirm validateAndTagProfile drops it entirely.
    const parsed = {
      escoUri,
      escoTitle: "aerospace engineer",
      category: "engineering",
      desc: "Builds aircraft.",
      descDe: null,
      nameDe: null,
      skills: [],
      postings: { query: "Luft- und Raumfahrt Ingenieur", count: 99999, source: "arbeitsagentur" },
      sources: [],
    };

    const tagged = validateAndTagProfile(parsed, ctx.evidence);

    expect(ctx.evidence.postingCounts.get("Luft- und Raumfahrt Ingenieur")).toBe(3);
    expect(tagged.profile.postings).toBeNull();
  });
});

import { expect, it } from "vitest";
import { validateAndTagProfile } from "./professionAgent.js";

function baseEvidence(overrides) {
  return {
    escoUris: new Set(["http://esco/x"]),
    escoFetchedUris: new Set(["http://esco/x"]),
    escoSkills: new Set(["orbital mechanics", "spacecraft systems"]),
    escoOccupations: new Map([
      [
        "http://esco/x",
        {
          title: "Astronaut",
          titleDe: "Astronaut",
          skills: new Set(["orbital mechanics", "spacecraft systems"]),
        },
      ],
    ]),
    postingText: "Erfahrung mit Bahnmechanik und Python ist von Vorteil.",
    postingCounts: new Map([["Astronaut", 42]]),
    sources: [
      { type: "esco", title: "ESCO", url: "https://esco.ec.europa.eu/x" },
      { type: "arbeitsagentur", title: "Job", url: "https://www.arbeitsagentur.de/jobsuche/jobdetail/1" },
      { type: "web", title: "Blog", url: "https://vertexaisearch.example/redirect/1", opaque: true },
    ],
    ...overrides,
  };
}

it("returns null when the model returned an error or unusable JSON", () => {
  expect(validateAndTagProfile(null, baseEvidence())).toBeNull();
  expect(validateAndTagProfile({ error: "not_a_profession" }, baseEvidence())).toBeNull();
});

it("keeps a taxonomy skill whose label was actually returned by esco_get_occupation", () => {
  const result = validateAndTagProfile(
    {
      escoUri: "http://esco/x",
      escoTitle: "Astronaut",
      desc: "Explores space.",
      skills: [{ name: "orbital mechanics", provenance: "taxonomy" }],
    },
    baseEvidence()
  );
  expect(result.profile.skills[0].provenance).toBe("taxonomy");
  expect(result.demotions.taxonomy).toBe(0);
});

it("uses the fetched ESCO title instead of a model-supplied title", () => {
  const result = validateAndTagProfile(
    {
      escoUri: "http://esco/x",
      escoTitle: "Fabricated title",
      desc: "Explores space.",
      skills: [],
    },
    baseEvidence()
  );

  expect(result.profile.escoTitle).toBe("Astronaut");
});

it("does not let a skill fetched for another ESCO occupation validate this one", () => {
  const evidence = baseEvidence({
    escoOccupations: new Map([
      ["http://esco/x", { title: "Astronaut", skills: new Set(["orbital mechanics"]) }],
      ["http://esco/y", { title: "Chef", skills: new Set(["food preparation"]) }],
    ]),
  });
  const result = validateAndTagProfile(
    {
      escoUri: "http://esco/x",
      desc: "Explores space.",
      skills: [{ name: "food preparation", provenance: "taxonomy" }],
    },
    evidence
  );

  expect(result.profile.skills[0].provenance).toBe("ai_estimate");
});

it("demotes a taxonomy skill never seen in ESCO evidence to ai_estimate", () => {
  const result = validateAndTagProfile(
    {
      escoUri: "http://esco/x",
      desc: "Explores space.",
      skills: [{ name: "invented skill", provenance: "taxonomy" }],
    },
    baseEvidence()
  );
  expect(result.profile.skills[0].provenance).toBe("ai_estimate");
  expect(result.demotions.taxonomy).toBe(1);
});

it("nulls an escoUri the model invented (not fetched by esco_get_occupation)", () => {
  const result = validateAndTagProfile(
    { escoUri: "http://esco/fabricated", escoTitle: "Fake", desc: "d", skills: [] },
    baseEvidence()
  );
  expect(result.profile.escoUri).toBeNull();
  expect(result.profile.escoTitle).toBeNull();
});

it("does not trust a fuzzy search candidate until esco_get_occupation fetched it", () => {
  const result = validateAndTagProfile(
    {
      escoUri: "http://esco/x",
      escoTitle: "Astronaut",
      desc: "d",
      skills: [{ name: "orbital mechanics", provenance: "taxonomy" }],
    },
    baseEvidence({ escoFetchedUris: new Set(), escoOccupations: new Map() })
  );
  expect(result.profile.escoUri).toBeNull();
  expect(result.profile.skills[0].provenance).toBe("ai_estimate");
  expect(result.profile.source).toBe("agent_estimate");
});

it("keeps a postings skill whose verbatim evidence quote matches the posting text", () => {
  const result = validateAndTagProfile(
    {
      desc: "d",
      skills: [{ name: "Bahnmechanik", provenance: "postings", evidence: "Erfahrung mit Bahnmechanik" }],
    },
    baseEvidence()
  );
  expect(result.profile.skills[0].provenance).toBe("postings");
  expect(result.demotions.postings).toBe(0);
});

// Pins the minimum-quote-length floor in postingEvidenceMatches. A quote this
// short appears verbatim in almost any posting, so `postingText.includes(quote)`
// alone would certify a skill the posting never mentioned. The skill-token rule
// added later also rejects these, but this asserts the length floor directly so
// lowering it can't pass silently.
it.each(["a", "mit"])("demotes a postings skill backed only by the generic fragment %j", (evidence) => {
  const result = validateAndTagProfile(
    {
      desc: "d",
      skills: [{ name: "unrelated skill", provenance: "postings", evidence }],
      sources: [{ type: "arbeitsagentur", title: "Job", url: "https://www.arbeitsagentur.de/jobsuche/jobdetail/1" }],
    },
    baseEvidence()
  );
  expect(result.profile.skills[0]).toMatchObject({ provenance: "ai_estimate", evidence: null });
  expect(result.demotions.postings).toBe(1);
  expect(result.profile.source).toBe("agent_estimate");
});

it("does not trust a model-supplied German label to certify an unrelated English skill", () => {
  // Regression case from the plan: validating the LABEL would false-demote
  // this, since "orbital mechanics" (EN) never appears verbatim in the German
  // posting text — only the quote itself must match.
  const result = validateAndTagProfile(
    {
      desc: "d",
      skills: [
        {
          name: "orbital mechanics",
          nameDe: "Bahnmechanik",
          provenance: "postings",
          evidence: "Bahnmechanik und Python",
        },
      ],
    },
    baseEvidence()
  );
  expect(result.profile.skills[0].provenance).toBe("ai_estimate");
});

it("demotes a postings skill whose evidence quote isn't in the posting text", () => {
  const result = validateAndTagProfile(
    { desc: "d", skills: [{ name: "x", provenance: "postings", evidence: "totally made up sentence" }] },
    baseEvidence()
  );
  expect(result.profile.skills[0].provenance).toBe("ai_estimate");
  expect(result.demotions.postings).toBe(1);
});

it("demotes an observed phrase that is unrelated to the claimed skill", () => {
  const result = validateAndTagProfile(
    {
      desc: "d",
      skills: [{ name: "invented skill", provenance: "postings", evidence: "Erfahrung mit Bahnmechanik" }],
    },
    baseEvidence()
  );

  expect(result.profile.skills[0].provenance).toBe("ai_estimate");
});

it("does not classify a job benefit as a verified skill", () => {
  const result = validateAndTagProfile(
    {
      desc: "d",
      skills: [{ name: "leadership", provenance: "postings", evidence: "flexible working hours" }],
    },
    baseEvidence({ postingText: "This role offers flexible working hours and remote work." })
  );

  expect(result.profile.skills[0].provenance).toBe("ai_estimate");
  expect(result.profile.source).toBe("agent_estimate");
});

it("demotes a postings skill with no evidence quote at all", () => {
  const result = validateAndTagProfile({ desc: "d", skills: [{ name: "x", provenance: "postings" }] }, baseEvidence());
  expect(result.profile.skills[0].provenance).toBe("ai_estimate");
});

it("demotes a postings skill whose quote exceeds the 120-character evidence limit", () => {
  const quote = "x".repeat(121);
  const result = validateAndTagProfile(
    { desc: "d", skills: [{ name: "x", provenance: "postings", evidence: quote }] },
    baseEvidence({ postingText: quote })
  );
  expect(result.profile.skills[0].provenance).toBe("ai_estimate");
});

it("deduplicates skills case-insensitively and caps persisted skills at 20", () => {
  const skills = [
    { name: "Orbital mechanics", provenance: "ai_estimate" },
    { name: "orbital mechanics", provenance: "ai_estimate" },
    ...Array.from({ length: 25 }, (_, i) => ({ name: `skill ${i}`, provenance: "ai_estimate" })),
  ];
  const result = validateAndTagProfile({ desc: "d", skills }, baseEvidence());
  expect(result.profile.skills).toHaveLength(20);
  expect(result.profile.skills.filter((skill) => skill.name.toLowerCase() === "orbital mechanics")).toHaveLength(1);
});

it("nulls a fabricated postings count that doesn't match what job_postings_search returned", () => {
  const result = validateAndTagProfile(
    { desc: "d", skills: [], postings: { query: "Astronaut", count: 9999 } },
    baseEvidence()
  );
  expect(result.profile.postings).toBeNull();
});

it("keeps a postings count that matches the recorded query result", () => {
  const result = validateAndTagProfile(
    { desc: "d", skills: [], postings: { query: "Astronaut", count: 42 } },
    baseEvidence()
  );
  expect(result.profile.postings).toEqual({ query: "Astronaut", count: 42, source: "arbeitsagentur" });
});

it("drops a source URL the tools never actually returned", () => {
  const result = validateAndTagProfile(
    {
      desc: "d",
      skills: [],
      sources: [
        { type: "esco", title: "ESCO", url: "https://esco.ec.europa.eu/x" },
        { type: "web", title: "Fabricated", url: "https://example.com/fabricated" },
      ],
    },
    baseEvidence()
  );
  expect(result.profile.sources).toEqual([{ type: "esco", title: "ESCO", url: "https://esco.ec.europa.eu/x" }]);
  expect(result.droppedSources).toBe(1);
});

it("uses tool-observed source metadata instead of model-supplied type and title", () => {
  const result = validateAndTagProfile(
    {
      desc: "d",
      skills: [],
      sources: [{ type: "web", title: "Spoofed", url: "https://esco.ec.europa.eu/x" }],
    },
    baseEvidence()
  );
  expect(result.profile.sources).toEqual([{ type: "esco", title: "ESCO", url: "https://esco.ec.europa.eu/x" }]);
});

it("derives agent_verified when a trusted skill and a resolvable source both survive", () => {
  const result = validateAndTagProfile(
    {
      escoUri: "http://esco/x",
      desc: "d",
      skills: [{ name: "orbital mechanics", provenance: "taxonomy" }],
      sources: [{ type: "esco", title: "ESCO", url: "https://esco.ec.europa.eu/x" }],
    },
    baseEvidence()
  );
  expect(result.profile.source).toBe("agent_verified");
});

it("derives agent_estimate when only an opaque source survives", () => {
  const result = validateAndTagProfile(
    {
      escoUri: "http://esco/x",
      desc: "d",
      skills: [{ name: "orbital mechanics", provenance: "taxonomy" }],
      sources: [{ type: "web", title: "Blog", url: "https://vertexaisearch.example/redirect/1" }],
    },
    baseEvidence()
  );
  expect(result.profile.source).toBe("agent_estimate");
});

it("derives agent_estimate when no skill survived at a trusted tier", () => {
  const result = validateAndTagProfile(
    {
      escoUri: "http://esco/x",
      desc: "d",
      skills: [{ name: "invented", provenance: "taxonomy" }],
      sources: [{ type: "esco", title: "ESCO", url: "https://esco.ec.europa.eu/x" }],
    },
    baseEvidence()
  );
  expect(result.profile.source).toBe("agent_estimate");
});

// Sentry JAVASCRIPT-REACT-R (2026-10-08): the model returned a category longer
// than professions.category varchar(32) and the upsert 500'd.
it("normalises a free-text category to a short slug that fits varchar(32)", () => {
  const result = validateAndTagProfile(
    { desc: "d", category: "Science and Engineering Professionals (Aerospace)", skills: [] },
    baseEvidence()
  );
  expect(result.profile.category).toBe("science_and_engineering_professi");
  expect(result.profile.category.length).toBeLessThanOrEqual(32);
});

it("keeps a seed-style category unchanged and falls back to custom when nothing usable remains", () => {
  expect(
    validateAndTagProfile({ desc: "d", category: "flight_test", skills: [] }, baseEvidence()).profile.category
  ).toBe("flight_test");
  expect(validateAndTagProfile({ desc: "d", category: " — ", skills: [] }, baseEvidence()).profile.category).toBe(
    "custom"
  );
});

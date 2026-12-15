// Profession-lookup agent runner. Replaces the old single-shot "ask Gemini to
// search LinkedIn" call in api/professions-lookup.js with a tool-calling
// agent (api/_lib/agentLoop.js's runAgent) over api/_lib/professionTools.js's
// six tools, then enforces per-skill provenance IN CODE via
// validateAndTagProfile() below — the model's claims are checked against
// ctx.evidence (what its tools actually returned), not trusted at face value.
//
// Mirrors the api/agent.js <-> api/_lib/agentHandler.js split: this module
// owns prompt-building, run configuration, and output validation; the route
// (api/professions-lookup.js) stays thin — guards, caching, persistence.

import { runAgent } from "./agentLoop.js";
import { GEMINI_MODELS, GEMINI_TEMPERATURES } from "./aiProvider.js";
import { PROFESSION_RESPONSE_FORMAT } from "./aiSchemas.js";
import { fenceStudentText } from "./assembleContext.js";
import { PROFESSION_TOOL_NAMES, pickProfessionTools } from "./professionTools.js";

export const PROFESSION_MODE = {
  model: GEMINI_MODELS.coach, // gemini-2.5-flash — multi-hop tool-calling
  temperature: GEMINI_TEMPERATURES.suggest, // 0.2 — accuracy over variety
  finalTemperature: GEMINI_TEMPERATURES.suggest,
  toolNames: PROFESSION_TOOL_NAMES,
  maxHops: Number(process.env.AI_PROFESSION_MAX_HOPS) || 5,
  // Some ESCO occupations list 60+ essential+optional skills; uncapped, the model's
  // final JSON array can exceed the token budget mid-string and fail to parse.
  maxTokens: 4096,
};

export function buildProfessionSystemPrompt({ tenantName, locale } = {}) {
  return [
    "You build one career profile for a student's off-list career ambition, for the study-planner tool" +
      (tenantName ? ` at ${tenantName}` : "") +
      ".",
    "If the student's input does not itself name a real job/career (gibberish, a joke, an insult, an object, a " +
      "product, or something unrelated), respond with ONLY " +
      '{"error":"not_a_profession"} and nothing else. Do not reinterpret a non-role noun as the person who makes ' +
      'or uses it merely because a fuzzy taxonomy result exists (for example, "pizza" is not "pizzaiolo"; ' +
      '"pizza maker" is a role).',
    "",
    "Strategy, in order:",
    "1. Call esco_search_occupation, then esco_get_occupation on the best genuine match (an authoritative EU " +
      "occupation taxonomy). If no candidate genuinely describes the role, set escoUri to null and say so.",
    "2. Call job_postings_search (in German) for a market signal, then job_posting_details on a few results.",
    "3. Only if ESCO returned nothing usable, call web_search_role as a fallback.",
    "4. Optionally call tenant_catalogue_overlap with your chosen skills.",
    "",
    "Return at most the 20 most relevant skills, even if esco_get_occupation listed more — pick the ones " +
      "most central to the role. Never truncate the JSON itself; a shorter skills array is required, not optional.",
    "",
    "Provenance contract — tag EVERY skill with exactly one value:",
    '- "taxonomy": the skill label came verbatim from esco_get_occupation. Copy it exactly, do not paraphrase.',
    '- "postings": the skill appears in text returned by job_posting_details. You MUST set `evidence` to a ' +
      "verbatim quote (<=120 chars) from that text — no quote, no postings tag.",
    '- "ai_estimate": anything else. This is allowed and honest — never disguise an estimate as the other two.',
    "",
    "Anti-fabrication rules, absolute:",
    "- Never state a job-posting count you did not receive from job_postings_search in this conversation.",
    "- Never cite a URL a tool did not return to you.",
    "- If you could not check postings at all, set the postings field to null rather than guessing.",
    "",
    locale === "de"
      ? "This student's tenant uses German. When esco_get_occupation returned German labels, fill nameDe/descDe/" +
        "skills[].nameDe from them verbatim — never translate yourself."
      : "Leave nameDe/descDe/skills[].nameDe null unless esco_get_occupation happened to return German labels.",
    "",
    "Finish with ONLY compact JSON, no prose, no markdown fences, using EXACTLY these top-level keys " +
      "(no others, no renaming): " +
      '{"escoUri": string|null, "escoTitle": string|null, "category": string, "desc": string, ' +
      '"descDe": string|null, "nameDe": string|null, ' +
      '"skills": [{"name": string, "nameDe": string|null, "provenance": "taxonomy"|"postings"|"ai_estimate", ' +
      '"evidence": string|null}], ' +
      '"postings": {"query": string, "count": number, "source": "arbeitsagentur"} | null, ' +
      '"sources": [{"type": "esco"|"arbeitsagentur"|"web", "title": string, "url": string}]}. ' +
      '"desc" is required and must never be empty — it is the English profile description.',
  ].join("\n");
}

export function buildProfessionTaskMessage(rawName) {
  return (
    "Build a career profile for this student-supplied role:\n" +
    fenceStudentText(rawName, "the student-supplied role/ambition name")
  );
}

export async function runProfessionAgent({ rawName, ctx, deadlineMs, onToolStep, tenantName }) {
  const { tools, toolImpls } = pickProfessionTools(PROFESSION_MODE.toolNames);
  const system = buildProfessionSystemPrompt({ tenantName, locale: ctx.locale });
  const messages = [{ role: "user", content: buildProfessionTaskMessage(rawName) }];
  return runAgent({
    model: PROFESSION_MODE.model,
    system,
    messages,
    tools,
    toolImpls,
    ctx,
    maxHops: PROFESSION_MODE.maxHops,
    max_tokens: PROFESSION_MODE.maxTokens,
    temperature: PROFESSION_MODE.temperature,
    finalTemperature: PROFESSION_MODE.finalTemperature,
    responseFormat: PROFESSION_RESPONSE_FORMAT,
    onToolStep,
    deadlineMs,
  });
}

function normalize(s) {
  return String(s || "")
    .trim()
    .toLowerCase();
}

function postingEvidenceMatches(skillName, rawQuote, postingText) {
  const quote = normalize(rawQuote);
  if (quote.length < 8 || rawQuote.length > 120 || !postingText.includes(quote)) return false;
  const skillTokens = normalize(skillName)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((token) => token.length >= 3);
  return skillTokens.some((token) => quote.includes(token));
}

/**
 * Enforce the provenance contract in code. `parsed` is the model's final
 * JSON (already run through parseModelJson — may be null/garbage, callers
 * check that before calling this). `evidence` is the ctx.evidence object
 * accumulated by professionTools.js's tool impls during this run.
 *
 * @returns {{profile: object|null, demotions:{taxonomy:number,postings:number}, droppedSources:number} | null}
 *   null when `parsed` itself is unusable (not an object, or the model
 *   returned {error:"not_a_profession"}).
 */
export function validateAndTagProfile(parsed, evidence) {
  if (!parsed || typeof parsed !== "object" || parsed.error) return null;

  // A search result is only a candidate. Trust an ESCO URI after the agent
  // actually opened that occupation record, otherwise a fuzzy top hit could be
  // persisted as verified without its description/skills ever being checked.
  const fetchedOccupation = parsed.escoUri ? evidence.escoOccupations?.get(parsed.escoUri) : null;
  const escoUriValid = !!fetchedOccupation;
  const escoUri = escoUriValid ? parsed.escoUri : null;
  const escoTitle = escoUriValid ? fetchedOccupation.title : null;

  let demotedTaxonomy = 0;
  let demotedPostings = 0;
  const postingText = normalize(evidence.postingText || "");

  const seenSkills = new Set();
  const skills = (Array.isArray(parsed.skills) ? parsed.skills : [])
    .filter((s) => s && typeof s.name === "string" && s.name.trim())
    .map((s) => {
      let provenance = s.provenance;
      if (provenance === "taxonomy") {
        const known = escoUriValid && fetchedOccupation.skills?.has(normalize(s.name));
        if (!known) {
          provenance = "ai_estimate";
          demotedTaxonomy++;
        }
      } else if (provenance === "postings") {
        const rawQuote = typeof s.evidence === "string" ? s.evidence.trim() : "";
        const matched = postingEvidenceMatches(s.name, rawQuote, postingText);
        if (!matched) {
          provenance = "ai_estimate";
          demotedPostings++;
        }
      } else {
        provenance = "ai_estimate";
      }
      return {
        name: s.name.trim(),
        nameDe: typeof s.nameDe === "string" && s.nameDe.trim() ? s.nameDe.trim() : null,
        provenance,
        evidence: provenance === "postings" ? s.evidence : null,
      };
    })
    .filter((skill) => {
      const key = normalize(skill.name);
      if (seenSkills.has(key)) return false;
      seenSkills.add(key);
      return true;
    })
    .slice(0, 20);

  let postings = null;
  if (parsed.postings && typeof parsed.postings === "object") {
    const expectedCount = evidence.postingCounts?.get(parsed.postings.query);
    if (expectedCount !== undefined && Number(parsed.postings.count) === expectedCount) {
      postings = { query: parsed.postings.query, count: expectedCount, source: "arbeitsagentur" };
    }
  }

  const observedSources = new Map((evidence.sources || []).filter((s) => s.url).map((s) => [s.url, s]));
  const rawSources = Array.isArray(parsed.sources) ? parsed.sources : [];
  const seenSourceUrls = new Set();
  const sources = rawSources
    .map((source) => observedSources.get(source?.url))
    .filter((source) => {
      if (!source?.url || seenSourceUrls.has(source.url)) return false;
      seenSourceUrls.add(source.url);
      return true;
    })
    .map((source) => ({ type: source.type, title: source.title, url: source.url }));
  const droppedSources = rawSources.length - sources.length;

  const survivingTrusted = skills.some((s) => s.provenance === "taxonomy" || s.provenance === "postings");
  const hasResolvableSource = sources.some((s) => {
    const src = observedSources.get(s.url);
    return src && !src.opaque;
  });
  const source = survivingTrusted && hasResolvableSource ? "agent_verified" : "agent_estimate";

  const desc = typeof parsed.desc === "string" ? parsed.desc.trim() : "";
  const descDe = typeof parsed.descDe === "string" && parsed.descDe.trim() ? parsed.descDe.trim() : null;
  const nameDe = typeof parsed.nameDe === "string" && parsed.nameDe.trim() ? parsed.nameDe.trim() : null;
  // The model's category is free text ("Science and Engineering Professionals…");
  // professions.category is varchar(32), so slug it like the seed rows or the upsert 500s.
  const categorySlug =
    typeof parsed.category === "string"
      ? parsed.category
          .normalize("NFD")
          .replace(/\p{M}/gu, "")
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "_")
          .replace(/^_+|_+$/g, "")
          .slice(0, 32)
          .replace(/_+$/, "")
      : "";
  const category = categorySlug || "custom";

  return {
    profile: { escoUri, escoTitle, category, desc, descDe, nameDe, skills, postings, sources, source },
    demotions: { taxonomy: demotedTaxonomy, postings: demotedPostings },
    droppedSources,
  };
}

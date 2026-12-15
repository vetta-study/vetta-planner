// Tool schemas + implementations for the profession-lookup agent
// (api/professions-lookup.js / api/_lib/professionAgent.js). Replaces the old
// single-shot "ask Gemini to search LinkedIn" call with a tool-calling agent
// over two free, no-auth, authoritative sources:
//   - ESCO (EU Commission occupation/skill taxonomy, ec.europa.eu/esco/api)
//   - Arbeitsagentur Jobsuche (German federal job board,
//     rest.arbeitsagentur.de/jobboerse/jobsuche-service, public static key
//     "jobboerse-jobsuche")
// plus a Gemini google_search fallback and a tenant-catalogue overlap tool.
//
// `ctx` contract (server-resolved, NEVER model-supplied — same invariant as
// api/_lib/agentTools.js's ctx.tenantId/ctx.plan): { tenantId, db, locale,
// deadlineMs, budgets:{grounded,external}, spent:{grounded,external},
// evidence:{escoSkills:Set, escoUris:Set, escoFetchedUris:Set, escoOccupations:Map, postingText, postingCounts:Map,
// sources:[]}, groundedUsage, _courses }. `evidence` is mutated in place by
// every tool impl and is what api/_lib/professionAgent.js's
// validateAndTagProfile() checks the model's final answer against — this is
// what makes the anti-fabrication rule enforceable in code, not just prompt.

import { eq } from "drizzle-orm";
import { schema } from "../../db/client.js";
import { addUsage } from "./agentLoop.js";
import { pickFrom } from "./agentTools.js";
import { callGroundedSearchGuarded, GEMINI_MODELS } from "./aiProvider.js";
import { scoreCoursesForContext } from "./courseRetrieval.js";

const ESCO_BASE = "https://ec.europa.eu/esco/api";
const ARBEITSAGENTUR_BASE = "https://rest.arbeitsagentur.de/jobboerse/jobsuche-service/pc/v4";
// Public, static key documented by the Arbeitsagentur Jobsuche API — not a
// secret, the same value every integration uses (no per-caller credential).
const ARBEITSAGENTUR_API_KEY = "jobboerse-jobsuche";

// ── Shared fetch helper ───────────────────────────────────────────────────
// Every tool impl routes through this so the anti-fabrication/deadline/budget
// rules live in one place instead of being re-implemented per tool. Never
// throws — returns {error} so a single flaky external API can't crash the
// agent run (runAgent's safeRun would catch a throw anyway, but an explicit
// {error} string gives the model a routable signal instead of an opaque one).
async function fetchJson(url, { headers, capMs, ctx, label }) {
  if (ctx.spent.external >= ctx.budgets.external) {
    return { error: `${label}: external call budget exhausted for this run` };
  }
  const remaining = ctx.deadlineMs != null ? ctx.deadlineMs - Date.now() - 5_000 : capMs;
  const timeout = Math.max(0, Math.min(capMs, remaining));
  if (timeout < 500) return { error: `${label}: deadline` };

  ctx.spent.external++;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const res = await fetch(url, { headers, signal: controller.signal });
    if (!res.ok) return { error: `${label}: http_${res.status}` };
    try {
      return { ok: true, json: await res.json() };
    } catch {
      return { error: `${label}: bad_json` };
    }
  } catch (err) {
    return { error: `${label}: ${err?.name === "AbortError" ? "timeout" : "network"}` };
  } finally {
    clearTimeout(timer);
  }
}

function normalizeSkill(s) {
  return String(s || "")
    .trim()
    .toLowerCase();
}

// ── 1. esco_search_occupation ─────────────────────────────────────────────
const escoSearchSchema = {
  name: "esco_search_occupation",
  description:
    "Search the EU ESCO occupation taxonomy for candidate matches to a role name. Returns up to 5 candidates, NOT a confirmed match — you must judge from title/altLabels whether one genuinely describes the student's role, and treat escoUri as null if none does.",
  parameters: {
    type: "object",
    properties: { query: { type: "string", description: "Role name in English, e.g. 'aerospace engineer'" } },
    required: ["query"],
  },
};
async function escoSearchOccupationImpl({ query } = {}, ctx) {
  if (!query || !String(query).trim()) return { error: "missing query" };
  const url = `${ESCO_BASE}/search?text=${encodeURIComponent(query)}&language=en&type=occupation&limit=5`;
  const r = await fetchJson(url, { capMs: 6_000, ctx, label: "esco_search_occupation" });
  if (r.error) return { error: r.error };
  const results = (r.json?._embedded?.results || []).map((x) => ({
    title: x.title,
    uri: x.uri,
    searchHit: x.title,
    altLabels: Array.isArray(x.alternativeLabel?.en) ? x.alternativeLabel.en.slice(0, 5) : [],
    titleDe: x.preferredLabel?.de || null,
  }));
  for (const x of results) ctx.evidence.escoUris.add(x.uri);
  return { results };
}

// ── 2. esco_get_occupation ────────────────────────────────────────────────
const escoGetSchema = {
  name: "esco_get_occupation",
  description:
    "Fetch the full ESCO occupation record for a URI returned by esco_search_occupation (essential/optional skills, description, German labels when available). Copy skill labels verbatim — do not paraphrase.",
  parameters: {
    type: "object",
    properties: {
      uri: { type: "string", description: "An ESCO occupation URI from esco_search_occupation's results" },
    },
    required: ["uri"],
  },
};
async function escoGetOccupationImpl({ uri } = {}, ctx) {
  if (!uri) return { error: "missing uri" };
  if (!ctx.evidence.escoUris.has(uri)) {
    return { error: "uri not returned by esco_search_occupation this run" };
  }
  const [en, de] = await Promise.all([
    fetchJson(`${ESCO_BASE}/resource/occupation?uri=${encodeURIComponent(uri)}&language=en`, {
      capMs: 8_000,
      ctx,
      label: "esco_get_occupation(en)",
    }),
    ctx.locale === "de"
      ? fetchJson(`${ESCO_BASE}/resource/occupation?uri=${encodeURIComponent(uri)}&language=de`, {
          capMs: 8_000,
          ctx,
          label: "esco_get_occupation(de)",
        })
      : Promise.resolve(null),
  ]);
  if (en.error) return { error: en.error };

  const essential = (en.json?._links?.hasEssentialSkill || []).map((s) => s.title).filter(Boolean);
  const optional = (en.json?._links?.hasOptionalSkill || []).map((s) => s.title).filter(Boolean);
  for (const s of [...essential, ...optional]) ctx.evidence.escoSkills.add(normalizeSkill(s));
  if (!ctx.evidence.escoFetchedUris) ctx.evidence.escoFetchedUris = new Set();
  ctx.evidence.escoFetchedUris.add(uri);

  const essentialDe =
    de && !de.error ? (de.json?._links?.hasEssentialSkill || []).map((s) => s.title).filter(Boolean) : [];
  const optionalDe =
    de && !de.error ? (de.json?._links?.hasOptionalSkill || []).map((s) => s.title).filter(Boolean) : [];
  for (const s of [...essentialDe, ...optionalDe]) ctx.evidence.escoSkills.add(normalizeSkill(s));
  if (!ctx.evidence.escoOccupations) ctx.evidence.escoOccupations = new Map();
  ctx.evidence.escoOccupations.set(uri, {
    title: en.json?.title || null,
    titleDe: de && !de.error ? de.json?.title || null : null,
    skills: new Set([...essential, ...optional, ...essentialDe, ...optionalDe].map(normalizeSkill)),
  });

  const sourceUrl = `https://esco.ec.europa.eu/en/classification/occupation?uri=${encodeURIComponent(uri)}`;
  ctx.evidence.sources.push({ type: "esco", title: en.json?.title || "ESCO occupation", url: sourceUrl });

  return {
    title: en.json?.title || null,
    titleDe: de && !de.error ? de.json?.title || null : null,
    description: en.json?.description?.en?.literal || null,
    descriptionDe: de && !de.error ? de.json?.description?.de?.literal || null : null,
    essentialSkills: essential,
    optionalSkills: optional,
    essentialSkillsDe: essentialDe,
    optionalSkillsDe: optionalDe,
    sourceUrl,
  };
}

// ── 3. job_postings_search ────────────────────────────────────────────────
const jobPostingsSearchSchema = {
  name: "job_postings_search",
  description:
    "Search live job postings on Germany's federal employment agency job board (Arbeitsagentur Jobsuche). Germany-only, German-language board — query in German for meaningful results (e.g. 'Luft- und Raumfahrt Ingenieur', not 'aerospace engineer'). Returns a real total posting count you may cite, plus up to `size` postings with refnr you can pass to job_posting_details.",
  parameters: {
    type: "object",
    properties: {
      query: { type: "string", description: "German-language search term" },
      size: { type: "integer", description: "Max postings to return, default 5, max 10" },
    },
    required: ["query"],
  },
};
async function jobPostingsSearchImpl({ query, size } = {}, ctx) {
  if (!query || !String(query).trim()) return { error: "missing query" };
  const clampedSize = Math.max(1, Math.min(10, Number(size) || 5));
  const url = `${ARBEITSAGENTUR_BASE}/jobs?was=${encodeURIComponent(query)}&size=${clampedSize}`;
  const r = await fetchJson(url, {
    headers: { "X-API-Key": ARBEITSAGENTUR_API_KEY },
    capMs: 6_000,
    ctx,
    label: "job_postings_search",
  });
  if (r.error) return { error: r.error };
  const totalCount = r.json?.maxErgebnisse ?? 0;
  ctx.evidence.postingCounts.set(query, totalCount);

  const berufCounts = new Map();
  for (const p of r.json?.stellenangebote || []) {
    if (p.beruf) berufCounts.set(p.beruf, (berufCounts.get(p.beruf) || 0) + 1);
  }
  const topOccupations = [...berufCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([beruf, count]) => ({ beruf, count }));
  const occupationFields = (r.json?.facetten?.berufsfeld?.counts || [])
    .slice(0, 6)
    .map((c) => ({ label: c.label, count: c.count }));

  return {
    query,
    totalCount,
    topOccupations,
    occupationFields,
    postings: (r.json?.stellenangebote || []).map((p) => ({
      refnr: p.refnr,
      titel: p.titel,
      arbeitgeber: p.arbeitgeber,
      ort: p.arbeitsort?.ort || null,
    })),
  };
}

// ── 4. job_posting_details ────────────────────────────────────────────────
function base64UrlPad(refnr) {
  // Arbeitsagentur's v4 jobdetails endpoint requires URL-safe base64 WITH
  // padding kept — stripping the trailing "=" gives a 403, discovered while
  // building this tool. See db/migrations/0022's plan doc / the profession
  // agent implementation plan for the full write-up of this behavior.
  return Buffer.from(refnr, "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_");
}
const jobPostingDetailsSchema = {
  name: "job_posting_details",
  description:
    "Fetch the full description text of up to 5 job postings by refnr (from job_postings_search results). This is the ONLY source that can justify provenance:'postings' — you must quote a verbatim snippet (<=120 chars) from the returned requirementsText as `evidence` for any skill you tag 'postings'.",
  parameters: {
    type: "object",
    properties: {
      refs: { type: "array", items: { type: "string" }, description: "refnr values from job_postings_search" },
    },
    required: ["refs"],
  },
};
async function jobPostingDetailsImpl({ refs } = {}, ctx) {
  if (!Array.isArray(refs) || refs.length === 0) return { error: "missing refs" };
  const clamped = refs.slice(0, 5);
  const results = await Promise.all(
    clamped.map(async (refnr) => {
      const url = `${ARBEITSAGENTUR_BASE}/jobdetails/${base64UrlPad(refnr)}`;
      const r = await fetchJson(url, {
        headers: { "X-API-Key": ARBEITSAGENTUR_API_KEY },
        capMs: 9_000,
        ctx,
        label: "job_posting_details",
      });
      if (r.error) return { refnr, error: r.error };
      const text = (r.json?.stellenangebotsBeschreibung || "").slice(0, 1200);
      const jobUrl = `https://www.arbeitsagentur.de/jobsuche/jobdetail/${refnr}`;
      return {
        refnr,
        title: r.json?.titel || r.json?.hauptberuf || null,
        employer: r.json?.arbeitgeber || null,
        url: jobUrl,
        requirementsText: text,
      };
    })
  );
  for (const r of results) {
    if (r.error) continue;
    ctx.evidence.postingText += `\n${r.requirementsText}`;
    ctx.evidence.sources.push({ type: "arbeitsagentur", title: r.title || r.employer || "Job posting", url: r.url });
  }
  return { results };
}

// ── 5. web_search_role ────────────────────────────────────────────────────
const webSearchRoleSchema = {
  name: "web_search_role",
  description:
    "Fall back to a general grounded web search ONLY if ESCO returned nothing usable for this role. Budgeted to one call per lookup. Citations from this tool may be opaque redirect links — cite them anyway but do not fabricate a title.",
  parameters: {
    type: "object",
    properties: { query: { type: "string" } },
    required: ["query"],
  },
};
async function webSearchRoleImpl({ query } = {}, ctx) {
  if (!query || !String(query).trim()) return { error: "missing query" };
  if (ctx.spent.grounded >= ctx.budgets.grounded) {
    return { error: "grounded search budget exhausted for this run" };
  }
  ctx.spent.grounded++;
  const prompt =
    `Search for the career/role "${query}" and summarize what it typically involves and the most commonly ` +
    "requested skills for it, based on real job postings if you can find them.";
  const remaining = ctx.deadlineMs != null ? ctx.deadlineMs - Date.now() - 5_000 : undefined;
  const result = await callGroundedSearchGuarded({
    model: GEMINI_MODELS.suggest,
    prompt,
    timeoutMs: remaining != null ? Math.max(0, remaining) : undefined,
  });
  ctx.groundedUsage = addUsage(ctx.groundedUsage, result.usage);
  if (!result.ok) return { error: `web_search_role: status ${result.status}` };
  const titles = result.citationTitles || [];
  const urls = result.citationUrls || [];
  for (let i = 0; i < Math.max(titles.length, urls.length); i++) {
    ctx.evidence.sources.push({ type: "web", title: titles[i] || "Web result", url: urls[i] || null, opaque: true });
  }
  return { text: result.text, citationTitles: titles };
}

// ── 6. tenant_catalogue_overlap ───────────────────────────────────────────
const tenantCatalogueOverlapSchema = {
  name: "tenant_catalogue_overlap",
  description:
    "Find this tenant's catalogue courses most relevant to a list of skills (for reference only, not required).",
  parameters: {
    type: "object",
    properties: { skills: { type: "array", items: { type: "string" } } },
    required: ["skills"],
  },
};
async function tenantCatalogueOverlapImpl({ skills } = {}, ctx) {
  if (!ctx.tenantId || !ctx.db) return { courses: [] };
  if (!Array.isArray(skills) || skills.length === 0) return { courses: [] };
  if (!ctx._courses) {
    // Only the four columns the overlap scorer reads (H1.3: no bare select on courses).
    const C = schema.courses;
    const rows = await ctx.db
      .select({ code: C.code, name: C.name, tags: C.tags, desc: C.desc })
      .from(C)
      .where(eq(C.tenantId, ctx.tenantId));
    ctx._courses = rows.map((r) => ({ code: r.code, name: r.name, tags: r.tags || [], description: r.desc || "" }));
  }
  const scored = scoreCoursesForContext(ctx._courses, skills.join(" "));
  return { courses: scored.slice(0, 6).map((s) => ({ code: s.course.code, name: s.course.name })) };
}

// ── Registry ───────────────────────────────────────────────────────────────
export const ALL_PROFESSION_TOOLS = [
  { schema: escoSearchSchema, impl: escoSearchOccupationImpl },
  { schema: escoGetSchema, impl: escoGetOccupationImpl },
  { schema: jobPostingsSearchSchema, impl: jobPostingsSearchImpl },
  { schema: jobPostingDetailsSchema, impl: jobPostingDetailsImpl },
  { schema: webSearchRoleSchema, impl: webSearchRoleImpl },
  { schema: tenantCatalogueOverlapSchema, impl: tenantCatalogueOverlapImpl },
];

export function pickProfessionTools(names) {
  return pickFrom(ALL_PROFESSION_TOOLS, names);
}

export const PROFESSION_TOOL_NAMES = ALL_PROFESSION_TOOLS.map((t) => t.schema.name);

// Exported for professionTools.test.js only.
export { base64UrlPad };

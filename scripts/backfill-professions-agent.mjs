// Backfill the professions DB table's built-in rows (src/data/professions.js,
// currently inserted with source:'seed' + hardcoded skills by seed-tudelft.js)
// so they carry the SAME agent-verified skills/provenance/sourceUrls as an
// off-list ambition typed into "About You" — see api/professions-lookup.js's
// POST path, which this script's per-profession loop mirrors exactly (same
// runProfessionAgent + validateAndTagProfile pipeline over ESCO + Arbeitsagentur).
// Without this, a built-in profession's skill chips render with no provenance
// badge (skillsMeta/source are null) while a custom one shows "ESCO" / "In
// job ads" tags — this script is what makes the two consistent.
//
// Idempotent: re-running re-verifies every profession and upserts again.
// Costs real AI/API quota (one agent run per profession, ~1-5 tool hops each)
// — this is a deliberate one-off/occasional maintenance script, not something
// wired into request-time code or a cron.
//
// Usage:
//   vercel env pull .env.local   # if not already done, for DATABASE_URL + GEMINI key
//   node scripts/backfill-professions-agent.mjs [tenantSlug]   # default: tudelft
//   node scripts/backfill-professions-agent.mjs tudelft STRESS,AERO_CFD   # subset, comma-separated codes
//   node scripts/backfill-professions-agent.mjs tum --seed   # no AI: insert the static rows a tenant lacks
//
// --seed is for tenants never seeded with the built-in list (tum, tum-sandbox): without a row the
// planner's GET-by-code answers 404. It never overwrites an existing row (onConflictDoNothing); run
// the AI pass afterwards to add provenance.

import { config } from "dotenv";

config({ path: ".env.local" });
config({ path: ".env" });

import { parseModelJson } from "../api/_lib/aiProvider.js";
import { runProfessionAgent, validateAndTagProfile } from "../api/_lib/professionAgent.js";
import { getTenant } from "../api/_lib/tenant.js";
import { getDb, schema } from "../db/client.js";
import { PROFESSIONS } from "../src/data/index.js";

const MAX_ATTEMPTS = 3;

function createAttemptContext({ tenantId, db, locale, deadlineMs }) {
  return {
    tenantId,
    db,
    locale,
    deadlineMs,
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
  };
}

async function backfillOne({ db, tenant, prof }) {
  const startedAt = Date.now();
  const deadlineMs = startedAt + 50_000;
  let agentResult;
  let parsed;
  let ctx = null;

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    ctx = createAttemptContext({ tenantId: tenant.id, db, locale: "en", deadlineMs });
    try {
      agentResult = await runProfessionAgent({ rawName: prof.name, ctx, deadlineMs, tenantName: tenant.name });
    } catch (err) {
      console.error(`[backfill:${prof.code}] agent run threw:`, err);
      agentResult = null;
    }
    if (!agentResult?.ok) break;
    parsed = parseModelJson(agentResult.data.text);
    if (parsed) break;
  }

  if (!agentResult?.ok) {
    console.warn(`[backfill:${prof.code}] agent run failed (status ${agentResult?.status ?? 0}) — leaving row as-is`);
    return { ok: false };
  }

  const tagged = validateAndTagProfile(parsed, ctx.evidence);
  const skills = tagged?.profile?.skills || [];
  const desc = tagged?.profile?.desc || "";
  if (!tagged || skills.length === 0 || !desc) {
    console.warn(`[backfill:${prof.code}] agent produced no usable profile — leaving row as-is`);
    return { ok: false };
  }

  const { profile } = tagged;
  const skillNames = skills.map((s) => s.name);
  const skillNamesDe = skills.every((s) => s.nameDe) ? skills.map((s) => s.nameDe) : null;
  const i18n =
    profile.nameDe || profile.descDe || skillNamesDe
      ? { de: { name: profile.nameDe || prof.name, desc: profile.descDe || desc, skills: skillNamesDe || skillNames } }
      : null;

  // Keep the curated engineering-discipline category from the static list —
  // it's display/grouping metadata the agent has no authoritative opinion on
  // (its own `category` guess is meant for genuinely off-list ambitions).
  // Upsert, not update: tenants never seeded with the built-in list (tum,
  // tum-sandbox) have no row yet, and the planner's GET-by-code answers 404.
  const verified = {
    desc,
    skills: skillNames,
    source: profile.source,
    sourceUrls: profile.sources,
    skillsMeta: skills,
    escoUri: profile.escoUri,
    postingsCount: profile.postings?.count ?? null,
    postingsCheckedAt: profile.postings ? new Date() : null,
    i18n,
  };
  await db
    .insert(schema.professions)
    .values({ tenantId: tenant.id, code: prof.code, name: prof.name, category: prof.category || null, ...verified })
    .onConflictDoUpdate({
      target: [schema.professions.tenantId, schema.professions.code],
      set: verified,
    });

  console.log(
    `[backfill:${prof.code}] ok — source=${profile.source} skills=${skillNames.length} ` +
      `(taxonomy=${skills.filter((s) => s.provenance === "taxonomy").length}, ` +
      `postings=${skills.filter((s) => s.provenance === "postings").length}, ` +
      `ai_estimate=${skills.filter((s) => s.provenance === "ai_estimate").length})`
  );
  return { ok: true };
}

async function main() {
  const args = process.argv.slice(2);
  const seedOnly = args.includes("--seed");
  const [slug = "tudelft", codesArg] = args.filter((a) => a !== "--seed");
  const wantedCodes = codesArg ? new Set(codesArg.split(",").map((c) => c.trim().toUpperCase())) : null;

  const db = getDb();
  const tenant = await getTenant(slug);
  if (!tenant) {
    console.error(`[backfill] unknown tenant slug=${slug}`);
    process.exit(1);
  }
  console.log(`[backfill] target tenant slug=${slug} id=${tenant.id}`);

  const targets = wantedCodes ? PROFESSIONS.filter((p) => wantedCodes.has(p.code)) : PROFESSIONS;
  console.log(`[backfill] ${targets.length} profession(s) to process`);

  if (seedOnly) {
    const rows = targets.map((p) => ({
      tenantId: tenant.id,
      code: p.code,
      name: p.name,
      category: p.category || null,
      desc: p.desc || null,
      skills: p.skills || [],
    }));
    const inserted = await db
      .insert(schema.professions)
      .values(rows)
      .onConflictDoNothing()
      .returning({ code: schema.professions.code });
    console.log(`[backfill] seeded ${inserted.length} of ${rows.length} (rest already present)`);
    return;
  }

  let okCount = 0;
  let failCount = 0;
  for (const prof of targets) {
    const result = await backfillOne({ db, tenant, prof });
    if (result.ok) okCount++;
    else failCount++;
  }

  console.log(`[backfill] done — ok=${okCount} failed=${failCount}`);
  if (failCount > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error("[backfill] fatal:", err);
  process.exit(1);
});

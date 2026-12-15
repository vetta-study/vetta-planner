// Seed the TU Delft tenant with its full course catalogue.
// Idempotent: re-running upserts on (tenant_id, code) unique constraints.
//
// Usage:
//   1. vercel env pull .env.local            # populate DATABASE_URL
//   2. npm run db:push                       # ensure schema is migrated
//   3. npm run db:seed                       # this script
//
// Reads from src/data/index.js — same source of truth used by the frontend.

import { config } from "dotenv";

config({ path: ".env.local" });
config({ path: ".env" });

import { sql } from "drizzle-orm";
import { getDb, schema } from "../db/client.js";
import { TENANT_COLUMNS, TRACK_COLUMNS } from "../db/columns.js";
import { ASSESSMENTS, COURSES, EK, PROFESSIONS, REG_REQUIRED, TENANT_SLUG, TRACKS } from "../src/data/index.js";
import { loadTudelftDescriptions } from "./tudelft-descriptions.js";

async function seed() {
  const db = getDb();
  const slug = TENANT_SLUG;

  console.log(`[seed] target tenant slug=${slug}`);

  // 1. Tenant
  const [tenant] = await db
    .insert(schema.tenants)
    .values({
      slug,
      name: "TU Delft — MSc Aerospace Engineering",
      branding: { primary: "#00A6D6", navy: "#0C2340" },
    })
    .onConflictDoUpdate({
      target: schema.tenants.slug,
      set: { name: "TU Delft — MSc Aerospace Engineering" },
    })
    .returning(TENANT_COLUMNS);
  console.log(`[seed] tenant id=${tenant.id}`);

  // 2. Tracks + profiles
  for (const [trackCode, t] of Object.entries(TRACKS)) {
    const [track] = await db
      .insert(schema.tracks)
      .values({ tenantId: tenant.id, code: trackCode, name: t.name })
      .onConflictDoUpdate({
        target: [schema.tracks.tenantId, schema.tracks.code],
        set: { name: t.name },
      })
      .returning(TRACK_COLUMNS);

    for (const [profCode, profName] of Object.entries(t.profiles || {})) {
      await db
        .insert(schema.profiles)
        .values({ trackId: track.id, code: profCode, name: profName })
        .onConflictDoUpdate({
          target: [schema.profiles.trackId, schema.profiles.code],
          set: { name: profName },
        });
    }
  }
  console.log(`[seed] tracks/profiles upserted: ${Object.keys(TRACKS).length} tracks`);

  // 3. Professions
  for (const p of PROFESSIONS) {
    await db
      .insert(schema.professions)
      .values({
        tenantId: tenant.id,
        code: p.code,
        name: p.name,
        category: p.category || null,
        desc: p.desc || null,
        skills: p.skills || [],
      })
      .onConflictDoUpdate({
        target: [schema.professions.tenantId, schema.professions.code],
        set: { name: p.name, category: p.category || null, desc: p.desc || null, skills: p.skills || [] },
      });
  }
  console.log(`[seed] professions upserted: ${PROFESSIONS.length}`);

  // 4. Courses (220 rows)
  //
  // src/data/courses.js carries short hand-written summaries because that file
  // is bundled to the client. The official study-guide text lives in
  // scripts/catalogues/tudelft-descriptions.json and wins here, so a re-seed
  // cannot silently revert production to the summaries.
  const official = loadTudelftDescriptions();
  let inserted = 0;
  let officialDescs = 0;
  for (const c of COURSES) {
    const desc = official.courses[c.code]?.desc || c.desc || null;
    if (official.courses[c.code]?.desc) officialDescs++;
    await db
      .insert(schema.courses)
      .values({
        tenantId: tenant.id,
        code: c.code,
        name: c.name,
        ec: c.ec,
        quarters: c.quarters,
        span: c.span || 1,
        type: c.type,
        category: c.category || null,
        tracksCodes: c.tracks || [],
        profileCodes: c.profiles || [],
        tags: c.tags || [],
        prereqs: c.prereqs || [],
        externalId: c.id ?? null,
        desc,
        assessment: ASSESSMENTS[c.code] || null,
        expectedKnowledge: EK[c.code] || null,
        regRequired: !!REG_REQUIRED[c.code],
        meta: {},
      })
      .onConflictDoUpdate({
        target: [schema.courses.tenantId, schema.courses.code],
        set: {
          name: c.name,
          ec: c.ec,
          quarters: c.quarters,
          span: c.span || 1,
          type: c.type,
          category: c.category || null,
          tracksCodes: c.tracks || [],
          profileCodes: c.profiles || [],
          tags: c.tags || [],
          prereqs: c.prereqs || [],
          desc,
          assessment: ASSESSMENTS[c.code] || null,
          expectedKnowledge: EK[c.code] || null,
          regRequired: !!REG_REQUIRED[c.code],
        },
      });
    inserted++;
  }
  console.log(`[seed] courses upserted: ${inserted} (${officialDescs} with official study-guide descriptions)`);

  // 5. Sanity check
  const countResult = await db.execute(sql`select count(*)::int as count from courses where tenant_id = ${tenant.id}`);
  const count = countResult.rows[0]?.count ?? 0;
  console.log(`[seed] verified courses row count = ${count}`);
}

seed()
  .then(() => {
    console.log("[seed] done");
    process.exit(0);
  })
  .catch((err) => {
    console.error("[seed] failed:", err);
    process.exit(1);
  });

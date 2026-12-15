// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

// GET /api/tenants?slug=tudelft
// Returns tenant config + tracks + profiles. Used by the planner on load.

import { eq, inArray } from "drizzle-orm";
import { getDb, schema } from "../db/client.js";
import { handleCorsAndMethod } from "./_lib/auth.js";
import { enforceIpRateLimit } from "./_lib/ipRateLimit.js";
import { getTenant, tenantSlugFrom } from "./_lib/tenant.js";
import { reportIncident, withErrorHandler } from "./_lib/withErrorHandler.js";

// Anonymous, unauthenticated read hit on every planner load. Security register OPEN-06.
const TENANTS_RATE_LIMIT = 120;
const TENANTS_RATE_WINDOW_MS = 10 * 60 * 1000;

async function handler(req, res) {
  if (handleCorsAndMethod(req, res, ["GET", "OPTIONS"])) return;
  if (await enforceIpRateLimit(req, res, "tenants-burst", TENANTS_RATE_LIMIT, "10 m", TENANTS_RATE_WINDOW_MS)) return;
  try {
    const slug = tenantSlugFrom(req);
    if (!slug) return res.status(400).json({ error: "Missing ?slug=" });
    const tenant = await getTenant(slug);
    if (!tenant) return res.status(404).json({ error: "Unknown tenant" });

    const db = getDb();
    const trackRows = await db
      .select({
        id: schema.tracks.id,
        code: schema.tracks.code,
        name: schema.tracks.name,
        // Bilingual EN/DE toggle (docs plan "Bilingual EN/DE Toggle — TUM
        // Tenant" Phase 1) — same conditional-omit-when-null convention as
        // api/courses.js/enrichPlanCourses.js, so tenants without a
        // translation (tudelft) get a tracks payload byte-identical to before
        // this column existed.
        i18n: schema.tracks.i18n,
      })
      .from(schema.tracks)
      .where(eq(schema.tracks.tenantId, tenant.id));

    // Single query for all profiles instead of one per track (N+1 → 2 queries).
    const trackIds = trackRows.map((t) => t.id);
    const allProfRows = trackIds.length
      ? await db
          .select({
            trackId: schema.profiles.trackId,
            code: schema.profiles.code,
            name: schema.profiles.name,
            i18n: schema.profiles.i18n,
          })
          .from(schema.profiles)
          .where(inArray(schema.profiles.trackId, trackIds))
      : [];

    // Group profiles by their track id. `profiles` stays a flat {code: name}
    // string map (every consumer — App.jsx, PlanBSetup.jsx, usePlanAI.js —
    // reads it as a bare string, e.g. TRACKS[track].profiles[code] rendered
    // directly), so per-profile translations can't be nested inline without
    // breaking that shape. Instead they're collected into a sibling
    // `profilesI18n:{code:{de:{name}}}` map per track (same key name as the
    // catalogue-authoring/seed-script concept, scripts/seed-tenant.js), only
    // added when at least one profile under that track actually has i18n
    // data — so tudelft (no i18n anywhere) never gets the key at all.
    const profsByTrack = {};
    const profsI18nByTrack = {};
    allProfRows.forEach((p) => {
      if (!profsByTrack[p.trackId]) profsByTrack[p.trackId] = {};
      profsByTrack[p.trackId][p.code] = p.name;
      if (p.i18n) {
        if (!profsI18nByTrack[p.trackId]) profsI18nByTrack[p.trackId] = {};
        profsI18nByTrack[p.trackId][p.code] = p.i18n;
      }
    });

    const tracks = {};
    for (const t of trackRows) {
      tracks[t.code] = {
        name: t.name,
        abbr: t.code,
        profiles: profsByTrack[t.id] || {},
        ...(t.i18n ? { i18n: t.i18n } : {}),
        ...(profsI18nByTrack[t.id] ? { profilesI18n: profsI18nByTrack[t.id] } : {}),
      };
    }

    res.setHeader("Cache-Control", "public, max-age=300, stale-while-revalidate=900");
    return res.status(200).json({
      slug: tenant.slug,
      name: tenant.name,
      branding: tenant.branding,
      tracks,
      rulesConfig: tenant.rulesConfig,
      featureFlags: tenant.featureFlags,
      displayConfig: tenant.displayConfig,
    });
  } catch (err) {
    console.error("[/api/tenants]", err);
    await reportIncident(err, req, "backend").catch(() => {});
    return res.status(500).json({ error: "Internal server error" });
  }
}

export default withErrorHandler(handler, { scope: "backend" });

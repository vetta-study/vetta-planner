// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

// GET /api/studyguide/{index|course|track|programme|regulation}?tenant=<slug>
//     [&code=|&trackCode=|&programme=[&regulation=]]
// The private study guide's data (docs/studyguide/06-spec.md §2.3-2.6;
// programme/regulation: docs/plans/2026-10-04-studyguide-next-spec.md §6.2).
// An unknown action 404s first, before the flood guard, the tenant and auth.
// programme/regulation are known actions: they run the whole prelude below,
// so a signed-out caller gets 401 like on every guide action, and only a
// signed-in member of a tenant with programmesOn off gets the unknown-action
// 404 body.
//
// S3 (docs/plans/2026-10-04-studyguide-next-spec.md §6.3): `course`,
// `programme` and `regulation` accept `&year=YYYY-YY` while
// featureFlags.studyguideYears (and archiveOfferings) is on; otherwise the
// parameter is ignored and the response is byte-identical to before S3.
//
// Signed-in members only, on every action: there is no anonymous path (public
// mode is Appendix A, deferred). Order of the prelude is load-bearing:
//   1. CORS/method   2. per-IP flood guard (429 past its cap; in-memory if Redis is down)
//   3. query validation   4. unknown tenant → 404 (negative-cached)
//   5. canReadCatalogue: 401 before the flag is read → 404 flag off → 403
//   6. per-USER limit (a campus NAT must not starve students)
//   7. load with explicit columns, tenant-scoped; redact emails; respond.
// For a signed-in caller, a flag-off tenant and an unknown slug answer the
// same bytes (AC-14). Never `s-maxage`: every body is private.

import { createHash } from "node:crypto";
import { getDb } from "../../db/client.js";
import { handleCorsAndMethod } from "../_lib/auth.js";
import { cacheGet, cacheSet } from "../_lib/cache.js";
import { canReadCatalogue } from "../_lib/courseRows.js";
import { enforceIpRateLimit, ipRateLimitOk } from "../_lib/ipRateLimit.js";
import { isValidTenantSlug } from "../_lib/rateLimit.js";
import { loadCourse, loadIndex, loadTrack, slotCountOf } from "../_lib/studyguide/guideData.js";
import { loadProgramme, loadRegulation, programmesOn } from "../_lib/studyguide/programmeData.js";
import { redactEmailsDeep } from "../_lib/studyguide/richText.js";
import { parseYearParam, withProgrammeYear, withRegulationYear } from "../_lib/studyguide/yearData.js";
import { getTenant } from "../_lib/tenant.js";
import { reportIncident } from "../_lib/withErrorHandler.js";

const TEN_MIN_MS = 10 * 60 * 1000;
const INDEX_TTL = 300;
const MISSING_TTL = 60;
const CODE_RE = /^[A-Za-z0-9._-]{2,64}$/;
const TRACK_RE = /^[A-Za-z0-9_-]{1,32}$/;
const PROGRAMME_RE = /^[a-z0-9-]{1,64}$/;
const REGULATION_RE = /^(?!\.\.?$)[A-Za-z0-9._-]{1,64}$/; // never "." or ".." (a path step on the client)

const NOT_FOUND = { error: "not_found" };

function deployId() {
  return process.env.VERCEL_DEPLOYMENT_ID || process.env.VERCEL_GIT_COMMIT_SHA || "dev";
}

// 8 hex of a list's JSON: part of an ETag key where rows carry no timestamp
// or can be deleted (neither moves `v`).
const digestOf = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 8);

function fail(res, status, body) {
  res.setHeader("Cache-Control", "no-store");
  return res.status(status).json(body);
}

// S3 (studyguide-next §6.3): the `year` parameter. Flag off → ignored (sel null).
// A malformed value answers 400 invalid_year, after the other parameters.
function readYear(tenant, query) {
  const ys = parseYearParam(tenant, query.year);
  if (!ys.on) return { sel: null };
  return ys.ok ? { sel: ys.sel } : { bad: true };
}

// The ETag suffix of a year view: the year, plus a digest of everything the
// year changes (coverage, cutoff, status), so a baseline appearing moves it.
function yearKey(body) {
  if (!body.asOf) return "";
  return `~${body.asOf.year}-${digestOf([body.asOf, body.years])}`;
}

// 200 (or 304 on a matching If-None-Match) with the private headers.
function respond(req, res, { action, key, v, body }) {
  const epoch = v ? new Date(v).getTime() : 0;
  const etag = `"${deployId()}-${epoch}-${action}-${key}"`;
  res.setHeader("Cache-Control", "private, max-age=60");
  res.setHeader("Vary", "Origin, Authorization");
  res.setHeader("X-Robots-Tag", "noindex");
  res.setHeader("ETag", etag);
  const inm = req.headers?.["if-none-match"];
  if (inm && inm === etag) return res.status(304).end();
  return res.status(200).json(redactEmailsDeep(body));
}

async function handleIndex(req, res, { tenant, db }) {
  const cacheKey = `studyguide:index:${tenant.id}`;
  let data = await cacheGet(cacheKey);
  if (!data) {
    data = await loadIndex(db, tenant);
    await cacheSet(cacheKey, data, INDEX_TTL);
  }
  // S2 on: a programme that leaves the list moves no updated_at (digest in the key).
  const key = data.programmes ? `${tenant.slug}-${digestOf(data.programmes)}` : tenant.slug;
  return respond(req, res, { action: "index", key, v: data.v, body: data });
}

async function handleCourse(req, res, { tenant, db, query }) {
  const code = query.code;
  if (typeof code !== "string" || !CODE_RE.test(code)) return fail(res, 400, { error: "invalid_code" });
  const year = readYear(tenant, query);
  if (year.bad) return fail(res, 400, { error: "invalid_year" });
  const data = await loadCourse(db, tenant, code, { year: year.sel });
  if (!data) return fail(res, 404, NOT_FOUND);
  if (data.redirect) return respond(req, res, { action: "course", key: code, v: null, body: data });
  // S2 on: "Part of" / "Offered" rows can disappear (archive A3 deletes a
  // timetable offering left without rows), which moves no remaining
  // updated_at, so a digest of both lists joins the key (a past year's
  // offerings too). Flag off: the key is the code alone, as before S2.
  const { course, asOf, years } = data;
  const body = asOf ? { v: data.v, course, asOf, years } : { v: data.v, course };
  const listed = "offerings" in course ? `-${digestOf([course.partOf, course.offerings])}` : "";
  return respond(req, res, { action: "course", key: `${code}${listed}${yearKey(body)}`, v: data.v, body });
}

async function handleTrack(req, res, { tenant, db, query }) {
  const trackCode = query.trackCode;
  if (typeof trackCode !== "string" || !TRACK_RE.test(trackCode)) return fail(res, 400, { error: "invalid_track" });
  const data = await loadTrack(db, tenant, trackCode);
  if (!data) return fail(res, 404, NOT_FOUND);
  // A legacy redirect (S2 only) has no row behind it: its path keys the ETag.
  const key = data.redirect ? `${trackCode}-${digestOf(data.redirect.path)}` : trackCode;
  return respond(req, res, { action: "track", key, v: data.v, body: data });
}

// S2. Flag off → the unknown-action 404 (before any parameter is read), so a
// signed-in caller cannot tell the new actions exist.
async function handleProgramme(req, res, { tenant, db, query }) {
  if (!programmesOn(tenant)) return fail(res, 404, NOT_FOUND);
  const slug = query.programme;
  if (typeof slug !== "string" || !PROGRAMME_RE.test(slug)) return fail(res, 400, { error: "invalid_programme" });
  const year = readYear(tenant, query);
  if (year.bad) return fail(res, 400, { error: "invalid_year" });
  const loaded = await loadProgramme(db, tenant, slug);
  if (!loaded) return fail(res, 404, NOT_FOUND);
  const data = year.sel ? await withProgrammeYear(db, tenant, loaded, year.sel) : loaded;
  // tracks carry no updated_at; a regulation that goes, or the academic year
  // rolling over (a new currentRegulation), moves none either: all in the key.
  const shown = [data.tracks, data.currentRegulation, data.regulations];
  return respond(req, res, {
    action: "programme",
    key: `${slug}-${digestOf(shown)}${yearKey(data)}`,
    v: data.v,
    body: data,
  });
}

async function handleRegulation(req, res, { tenant, db, query }) {
  if (!programmesOn(tenant)) return fail(res, 404, NOT_FOUND);
  const { programme, regulation } = query;
  if (typeof programme !== "string" || !PROGRAMME_RE.test(programme)) {
    return fail(res, 400, { error: "invalid_programme" });
  }
  if (typeof regulation !== "string" || !REGULATION_RE.test(regulation)) {
    return fail(res, 400, { error: "invalid_regulation" });
  }
  const year = readYear(tenant, query);
  if (year.bad) return fail(res, 400, { error: "invalid_year" });
  const loaded = await loadRegulation(db, tenant, programme, regulation, { slotCount: slotCountOf(tenant) });
  if (!loaded) return fail(res, 404, NOT_FOUND);
  const data = year.sel ? await withRegulationYear(db, tenant, loaded, year.sel) : loaded;
  // A course that leaves the regulation (row deleted, or discontinued and so
  // filtered out) moves no updated_at the page still reads: groups in the key.
  const key = `${programme}:${regulation}-${digestOf(data.groups)}${yearKey(data)}`;
  return respond(req, res, { action: "regulation", key, v: data.v, body: data });
}

const HANDLERS = {
  index: handleIndex,
  course: handleCourse,
  track: handleTrack,
  programme: handleProgramme,
  regulation: handleRegulation,
};

export default async function handler(req, res) {
  if (handleCorsAndMethod(req, res, ["GET", "OPTIONS"])) return;
  // Default for every early exit below; a 200 overwrites it.
  res.setHeader("Cache-Control", "no-store");
  try {
    const query = req.query || {};
    // Own keys only: "__proto__" or "constructor" must 404, not reach Object.prototype.
    const fn = Object.hasOwn(HANDLERS, query.action) ? HANDLERS[query.action] : null;
    if (!fn) return fail(res, 404, NOT_FOUND);
    if (await enforceIpRateLimit(req, res, "studyguide-burst", 600, "10 m", TEN_MIN_MS)) return;

    const slug = query.tenant;
    if (!isValidTenantSlug(slug)) return fail(res, 400, { error: "invalid_tenant" });

    if (await cacheGet(`studyguide:missing:${slug}`)) return fail(res, 404, NOT_FOUND);
    const tenant = await getTenant(slug);
    if (!tenant) {
      await cacheSet(`studyguide:missing:${slug}`, 1, MISSING_TTL);
      return fail(res, 404, NOT_FOUND);
    }

    const access = await canReadCatalogue(tenant, req, { surface: "studyguide" });
    if (!access.ok) return fail(res, access.status, access.body);

    if (!(await ipRateLimitOk("studyguide-member", 120, "10 m", TEN_MIN_MS, access.rateKey))) {
      return fail(res, 429, { error: "too_many_requests" });
    }

    return await fn(req, res, { tenant, db: getDb(), query });
  } catch (err) {
    console.error("[/api/studyguide/[action]]", err);
    await reportIncident(err, req, "backend").catch(() => {});
    return fail(res, 500, { error: "Internal server error" });
  }
}

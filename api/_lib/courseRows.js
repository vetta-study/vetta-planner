// One module for reading course rows (docs/studyguide/06-spec.md §2.1, S-05).
//
//   COURSE_COLUMNS    explicit drizzle select map. A bare select() enumerates
//                     every DECLARED column, so one declared-but-unpushed
//                     column 500s every catalogue read (AGENTS.md DB section);
//                     an explicit list only reads what the shape needs.
//   toLegacyShape     the `C[]` element /api/courses has always served. Used by
//                     api/courses.js AND tenantCatalogueCache.js, which each
//                     used to carry their own drifting copy.
//   canReadCatalogue  the read gate for /api/courses (and later the study
//                     guide): signed-in members only, decided WITHOUT writes.
//   bustCatalogue     drops the Redis copies after an admin catalogue write.

import { and, eq } from "drizzle-orm";
import { getDb, schema } from "../../db/client.js";
import { isPseudonymousEmail, isPseudonymousTenant } from "../../src/lib/pseudonymous.js";
import { resolveUserByClerkId, verifyClerkSession } from "./auth.js";
import { cacheDel } from "./cache.js";
import { clientIpFrom } from "./ipRateLimit.js";
import { redactEmails } from "./studyguide/richText.js";

const c = schema.courses;

// The explicit map lives in db/columns.js beside the other tables' maps (H1.3);
// re-exported here so its importers keep one import.
export { COURSE_COLUMNS } from "../../db/columns.js";

// The columns the chat/agent pipeline reads (toLegacyShape aiPayload): no
// i18n, provenance, regRequired or timestamps, so the AI path never selects
// what it would discard.
export const COURSE_AI_COLUMNS = {
  code: c.code,
  name: c.name,
  ec: c.ec,
  quarters: c.quarters,
  span: c.span,
  type: c.type,
  category: c.category,
  tracksCodes: c.tracksCodes,
  profileCodes: c.profileCodes,
  tags: c.tags,
  prereqs: c.prereqs,
  externalId: c.externalId,
  desc: c.desc,
  assessment: c.assessment,
  expectedKnowledge: c.expectedKnowledge,
  meta: c.meta,
};

/**
 * The legacy `C[]` element. Every optional key is omitted (not sent as
 * false/[]/null) unless set, so a tenant without the data gets a payload
 * byte-identical to before the column existed — and the 5-minute Redis
 * entries stay the same size.
 *
 * `aiPayload: true` is the shape the chat/agent pipeline has always read
 * (tenantCatalogueCache.js): no i18n, no curriculum-year provenance, no
 * regRequired. Adding `discontinued` there would change the AI's candidate
 * pools (assembleContext → isInElectivePool rejects discontinued courses), an
 * AI-pipeline change this module must not make as a side effect.
 */
export function toLegacyShape(row, { aiPayload = false } = {}) {
  const out = {
    code: row.code,
    name: row.name,
    ec: row.ec,
    quarters: row.quarters,
    span: row.span,
    tracks: row.tracksCodes,
    profiles: row.profileCodes,
    type: row.type,
    category: row.category || undefined,
    tags: row.tags,
    id: row.externalId,
    prereqs: row.prereqs,
    desc: row.desc,
    assessment: row.assessment,
    expectedKnowledge: row.expectedKnowledge,
  };
  if (!aiPayload) {
    if (row.regRequired === true) out.regRequired = true;
    // Curriculum-year provenance (migration 0039).
    if (row.discontinued) out.discontinued = true;
    if (Array.isArray(row.replaces) && row.replaces.length > 0) out.replaces = row.replaces;
  }
  // Graduation-project placement floor (IDE spec S6), from courses.meta.
  if (row.meta?.earliestPeriod) out.earliestPeriod = row.meta.earliestPeriod;
  // Bilingual EN/DE: resolved client-side by src/lib/i18n.js's localizeEntity().
  if (!aiPayload && row.i18n) out.i18n = row.i18n;
  return out;
}

/**
 * Can this request read the tenant's catalogue? Signed-in members only, with
 * one exception: a public planner tenant (featureFlags.publicPlanner) serves its
 * planner catalogue to anyone, signed in or not — never its study guide.
 *
 * Reproduces ensureMembership's DECISION (api/_lib/auth.js) without its
 * insert, and resolves the user without getOrCreateUser's row creation, so a
 * GET writes nothing. That matters because useCatalogue fires /api/courses on
 * mount in parallel with the endpoints that create the users/membership rows:
 * an "existing membership" rule would 401 every first visit of a new student.
 *   - ID-account tenant (featureFlags.pseudonymousStudents): an existing
 *     membership row is required — the closed group.
 *   - an ID account (@anon.vetta.study) is never a member anywhere else.
 *   - everyone else signed in is admitted (Clerk tenants self-enrol: D14).
 * The session check runs BEFORE the studyguide flag check, so an anonymous
 * caller cannot tell a guide-on tenant from a guide-off one. publicPlanner is
 * the deliberate exception: it is public by definition.
 *
 * @param {object} tenant  tenants row (getTenant)
 * @param {object} req
 * @param {{surface: "courses"|"studyguide"}} opts
 * @returns {Promise<{ok:true, rateKey:string} | {ok:false, status:number, body:{error:string}}>}
 */
export async function canReadCatalogue(tenant, req, { surface }) {
  const session = await verifyClerkSession(req);
  if (surface === "courses" && tenant?.featureFlags?.publicPlanner === true) {
    // Public planner: no membership check, so a signed-in non-member of an
    // ID-account tenant is admitted too. Anonymous callers share a per-IP key.
    return { ok: true, rateKey: session?.clerkId ? `c:${session.clerkId}` : `ip:${clientIpFrom(req)}` };
  }
  if (!session?.clerkId) return { ok: false, status: 401, body: { error: "sign_in_required" } };
  if (surface === "studyguide" && tenant?.featureFlags?.studyguide !== true) {
    return { ok: false, status: 404, body: { error: "not_found" } };
  }
  const db = getDb();
  const user = await resolveUserByClerkId(db, session.clerkId);
  if (isPseudonymousTenant(tenant)) {
    if (!user) return { ok: false, status: 403, body: { error: "not_member" } };
    const [row] = await db
      .select({ userId: schema.memberships.userId })
      .from(schema.memberships)
      .where(and(eq(schema.memberships.userId, user.id), eq(schema.memberships.tenantId, tenant.id)))
      .limit(1);
    return row ? { ok: true, rateKey: `u:${user.id}` } : { ok: false, status: 403, body: { error: "not_member" } };
  }
  if (user && isPseudonymousEmail(user.email)) return { ok: false, status: 403, body: { error: "not_member" } };
  return { ok: true, rateKey: `u:${user?.id ?? session.clerkId}` };
}

/** Drops the Redis copies of a tenant's catalogue after an admin write. */
export function bustCatalogue(tenantId) {
  return Promise.all([cacheDel(`courses:tenant:${tenantId}`), cacheDel(`studyguide:index:${tenantId}`)]);
}

// ── Study-guide index row (06-spec §5.1) ─────────────────────────────────────

const SUMMARY_CHARS = 300;

/** Whitespace collapsed, cut at the last space at or before `max`, then "…". */
export function summarize(text, max = SUMMARY_CHARS) {
  const s = (text || "").replace(/\s+/g, " ").trim();
  if (s.length <= max) return { text: s, truncated: false };
  const cut = s.slice(0, max + 1).lastIndexOf(" ");
  return { text: `${s.slice(0, cut > 0 ? cut : max).trimEnd()}…`, truncated: true };
}

/** "Runs in", not "starts in" (01 §5): every slot the course occupies, clamped. */
export function runsIn(quarters, span, slotCount) {
  const out = new Set();
  const width = Math.max(1, Number(span) || 1);
  for (const q of Array.isArray(quarters) ? quarters : []) {
    for (let k = 0; k < width; k++) {
      const slot = q + k;
      if (!slotCount || slot <= slotCount) out.add(slot);
    }
  }
  return [...out].sort((a, b) => a - b);
}

/**
 * One slim row per course for the guide's client-side search and facets.
 * Optional keys are omitted when empty. `details` is the course_details row
 * (or null); `hasBlocks` says whether it carries any structured text.
 */
export function toGuideIndexRow(row, details, { slotCount, derivedAssessment } = {}) {
  const desc = summarize(redactEmails(row.desc || ""));
  const out = {
    code: row.code,
    name: row.name,
    ec: row.ec,
    quarters: row.quarters,
    span: row.span,
    runsIn: runsIn(row.quarters, row.span, slotCount),
    type: row.type,
    tracks: row.tracksCodes || [],
    tags: row.tags || [],
    desc: desc.text,
    hasText: Boolean(desc.text) || Boolean(details?.hasBlocks),
  };
  if (row.category) out.category = row.category;
  if (desc.truncated) out.descTruncated = true;
  if (details?.languages?.length) out.languages = details.languages;
  if (details?.assessmentTypes?.length) out.assessmentTypes = details.assessmentTypes;
  else if (derivedAssessment?.length) {
    // Derived from the assessment text (never stored, flagged as derived):
    // index rows carry no assessment text, so the client cannot derive it.
    out.assessmentTypes = derivedAssessment;
    out.assessmentDerived = true;
  }
  if (details?.lecturers?.length) out.lecturers = details.lecturers.map((l) => l.name);
  if (row.regRequired === true) out.regRequired = true;
  const de = row.i18n?.de;
  if (de && (de.name || de.desc)) {
    out.i18n = { de: {} };
    if (de.name) out.i18n.de.name = de.name;
    if (de.desc) out.i18n.de.desc = summarize(redactEmails(de.desc)).text;
  }
  return out;
}

// What a launch opens and what a teacher may add (integrations spec §I5.4).
//
// custom.vetta_target is `planner` | `timetable` | `guide:<course code>`. A
// guide code is resolved in the platform's tenant ONLY; an unknown code (or
// anything else) falls back to the planner, so a crafted claim can never point
// a student at another tenant or outside the app. Guide targets exist only
// while the tenant's `studyguide` flag is on: off, the picker offers none and
// a launch naming one opens the planner (the guide routes would 404).

import { sql } from "drizzle-orm";
import { toRows } from "../admin/shared.js";
import { CLAIM, MESSAGE } from "./jwt.js";

const CODE_RE = /^[A-Za-z0-9 ._/-]{1,64}$/;
const PICKER_LIMIT = 2000;

export function parseTarget(raw) {
  if (raw === "planner" || raw === "timetable") return { kind: raw };
  if (typeof raw === "string" && raw.startsWith("guide:")) {
    const code = raw.slice("guide:".length);
    if (CODE_RE.test(code)) return { kind: "guide", code };
  }
  return { kind: "planner" };
}

/** Does this tenant serve the study guide (featureFlags.studyguide)? */
export const guidesEnabled = (tenant) => tenant?.flags?.studyguide === true;

/** The course of this tenant with exactly this code, or null. */
export async function findTenantCourse(db, tenantId, code) {
  const res = await db.execute(sql`
    select code, name from courses where tenant_id = ${tenantId} and code = ${code} limit 1
  `);
  const r = toRows(res)[0];
  return r ? { code: r.code, name: r.name } : null;
}

/** { returnTo, course } — the same-origin path the hand-off ends on. */
export async function resolveReturnTo(db, tenant, rawTarget) {
  const target = parseTarget(rawTarget);
  if (target.kind === "timetable") return { returnTo: `/${tenant.slug}?view=timetable`, course: null };
  if (target.kind === "guide" && guidesEnabled(tenant)) {
    const course = await findTenantCourse(db, tenant.id, target.code);
    if (course) return { returnTo: `/${tenant.slug}/guide/course/${encodeURIComponent(course.code)}`, course };
  }
  return { returnTo: `/${tenant.slug}`, course: null };
}

/** Courses for the deep-link picker: code + name, this tenant only; none while the guide is off. */
export async function listPickerCourses(db, tenant) {
  if (!guidesEnabled(tenant)) return [];
  const tenantId = tenant.id;
  const res = await db.execute(sql`
    select code, name from courses where tenant_id = ${tenantId} order by code limit ${PICKER_LIMIT}
  `);
  return toRows(res).map((r) => ({ code: r.code, name: r.name }));
}

const TEACHING_ROLE_RE =
  /^http:\/\/purl\.imsglobal\.org\/vocab\/lis\/v2\/(membership#(Instructor|ContentDeveloper|Administrator)|institution\/person#(Instructor|Administrator))$/;

/** Deep linking is for teachers: Instructor, ContentDeveloper or Administrator (context or institution URI). */
export function hasTeachingRole(roles) {
  return roles.some((r) => TEACHING_ROLE_RE.test(r));
}

/** https and an origin the platform registered (frame origins or the issuer's own). */
export function isAllowedReturnUrl(platform, raw) {
  let u;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" || u.username || u.password) return false;
  const allowed = new Set([...platform.frameOrigins, new URL(platform.issuer).origin]);
  return allowed.has(u.origin);
}

/** The LtiDeepLinkingResponse claims (§I5.4 step 3), signed by the caller. */
export function deepLinkResponseClaims({ platform, tx, item, launchUrl, nonce, now = Date.now() }) {
  const iat = Math.floor(now / 1000);
  const claims = {
    iss: platform.clientId,
    aud: platform.issuer,
    iat,
    exp: iat + 300,
    nonce,
    [CLAIM.messageType]: MESSAGE.deepLinkingResponse,
    [CLAIM.version]: "1.3.0",
    [CLAIM.deploymentId]: tx.deploymentId,
    [CLAIM.contentItems]: [
      { type: "ltiResourceLink", title: item.title, url: launchUrl, custom: { vetta_target: item.target } },
    ],
  };
  // Echoed unchanged whenever the platform sent it — "" included.
  if (tx.deepLinkData != null) claims[CLAIM.deepLinkData] = tx.deepLinkData;
  return claims;
}

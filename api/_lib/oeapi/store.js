// Reads behind /api/v1 (docs/integrations/03-spec.md §I4.3–I4.4). Every query
// takes the tenant id of the authenticated KEY as its first argument and
// filters on it; there is no other way in. Explicit columns, raw SQL, no
// bare select(). The published timetable comes from loadPublishedTimetable
// (api/_lib/timetableData.js, Redis-cached for 300 s).

import { sql } from "drizzle-orm";
import { toRows } from "../admin/shared.js";

const COURSE_FIELDS = sql`
  c.id, c.code, c.name, c.ec, c.quarters, c.span, c.discontinued, c.replaces, c."desc",
  c.assessment, c.expected_knowledge, c.i18n, c.meta->>'level' AS meta_level,
  c.meta->'orgUnit' AS org_unit, c.updated_at,
  d.objectives, d.languages, d.lecturers, d.source_url, d.i18n AS details_i18n
`;
const COURSE_FROM = sql`
  FROM courses c
  LEFT JOIN course_details d ON d.course_id = c.id AND d.tenant_id = c.tenant_id
`;

const likePrefix = (q) => `${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;

function courseFilterSql({ includeDiscontinued, primaryCode, q }) {
  return sql`
    ${includeDiscontinued ? sql`` : sql`AND NOT c.discontinued`}
    ${primaryCode ? sql`AND c.code = ${primaryCode}` : sql``}
    ${q ? sql`AND (c.code ILIKE ${likePrefix(q)} ESCAPE '\\' OR c.name ILIKE ${likePrefix(q)} ESCAPE '\\')` : sql``}
  `;
}

/**
 * One page of the tenant's catalogue, ordered by code, with the total match
 * count. Filters: includeDiscontinued, primaryCode (exact), q (code/name
 * prefix, case-insensitive).
 */
export async function loadCoursePage(db, tenantId, { includeDiscontinued, primaryCode, q, pageSize, pageNumber }) {
  const res = await db.execute(sql`
    SELECT ${COURSE_FIELDS}, count(*) OVER ()::int AS total
    ${COURSE_FROM}
    WHERE c.tenant_id = ${tenantId} ${courseFilterSql({ includeDiscontinued, primaryCode, q })}
    ORDER BY c.code
    LIMIT ${pageSize} OFFSET ${(pageNumber - 1) * pageSize}
  `);
  const rows = toRows(res);
  if (rows.length || pageNumber === 1) return { rows, total: rows.length ? Number(rows[0].total) : 0 };
  // Past the last page the window count has no row to ride on: count once.
  const count = await db.execute(sql`
    SELECT count(*)::int AS total FROM courses c
    WHERE c.tenant_id = ${tenantId} ${courseFilterSql({ includeDiscontinued, primaryCode, q })}
  `);
  return { rows, total: Number(toRows(count)[0]?.total ?? 0) };
}

/** One course by its local id, within the tenant, or null. */
export async function loadCourse(db, tenantId, courseId) {
  const res = await db.execute(
    sql`SELECT ${COURSE_FIELDS} ${COURSE_FROM} WHERE c.tenant_id = ${tenantId} AND c.id = ${courseId} LIMIT 1`
  );
  return toRows(res)[0] ?? null;
}

/** Every course id and code of the tenant (outbound-id lookup, demand course ids). */
export async function loadCourseIndex(db, tenantId) {
  const res = await db.execute(sql`SELECT id, code FROM courses WHERE tenant_id = ${tenantId} ORDER BY code`);
  return toRows(res).map((r) => ({ id: Number(r.id), code: r.code }));
}

/** The tenant's campus_rooms rows, ordered by code. */
export async function loadRooms(db, tenantId) {
  const res = await db.execute(sql`
    SELECT code, name, building_code, building_name, address, floor, lat, lng, seats, usage, nav_url,
           source, attribution, fetched_at
    FROM campus_rooms WHERE tenant_id = ${tenantId} ORDER BY code
  `);
  return toRows(res);
}

/** The tenant's campus_rooms codes only (offerings map a session's room to a room id). */
export async function loadRoomCodes(db, tenantId) {
  const res = await db.execute(sql`SELECT code FROM campus_rooms WHERE tenant_id = ${tenantId} ORDER BY code`);
  return toRows(res).map((r) => r.code);
}

/** Distinct courses.meta.orgUnit objects (with an externalId) of the tenant. */
export async function loadOrgUnits(db, tenantId) {
  const res = await db.execute(sql`
    SELECT DISTINCT ON (c.meta->'orgUnit'->>'externalId') c.meta->'orgUnit' AS org
    FROM courses c
    WHERE c.tenant_id = ${tenantId} AND jsonb_typeof(c.meta->'orgUnit') = 'object'
      AND coalesce(c.meta->'orgUnit'->>'externalId', '') <> ''
    ORDER BY c.meta->'orgUnit'->>'externalId'
  `);
  return toRows(res).map((r) => (typeof r.org === "string" ? JSON.parse(r.org) : r.org));
}

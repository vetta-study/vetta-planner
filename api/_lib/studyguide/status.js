// Studyguide status line (docs/studyguide/06-spec.md §11.1, S-22):
//
//   tudelft-ide · flag on · descriptions 81% · lecturers 76% · last import 2026-09-29 · zero-result top5: "ux research"(4) "robot"(3)
//
// Read-only. Used by the admin action `studyguide-status` (the admin's own
// tenant only) and by scripts/studyguide-status.mjs. Every query is scoped by
// tenant_id, including the course_details side of the join.

import { sql } from "drizzle-orm";
import { redactEmails } from "./richText.js";

const TOP_TERMS = 5;

// Whole percent, rounded DOWN so "100%" only ever means complete. null when
// the tenant has no live courses (a percentage of nothing is not 0%).
function percent(part, total) {
  return total > 0 ? Math.floor((100 * part) / total) : null;
}

/**
 * @param {object} db     drizzle db (neon-http)
 * @param {{ id: number, slug: string, featureFlags?: object }} tenant
 * @returns {Promise<{ slug: string, flag: "on"|"off", descriptionsPct: number|null,
 *   lecturersPct: number|null, lastImport: string|null,
 *   zeroResultTop5: { term: string, count: number }[] }>}
 */
export async function getStudyguideStatus(db, tenant) {
  if (!Number.isInteger(tenant?.id)) throw new TypeError("getStudyguideStatus: tenant.id is required");
  const tenantId = tenant.id;

  const [coverage, imported, zero] = await Promise.all([
    // Non-discontinued courses; details left-joined on course AND tenant.
    db.execute(sql`
      select count(*)::int as total,
             count(*) filter (where c."desc" is not null and c."desc" <> '')::int as with_desc,
             count(*) filter (where jsonb_array_length(d.lecturers) > 0)::int as with_lecturers
      from courses c
      left join course_details d on d.course_id = c.id and d.tenant_id = ${tenantId}
      where c.tenant_id = ${tenantId} and c.discontinued = false
    `),
    // greatest() skips nulls; to_char keeps the driver's timestamp parsing out of it.
    db.execute(sql`
      select to_char(greatest(
        (select max(retrieved_at) from course_details where tenant_id = ${tenantId}),
        (select max(created_at) from events where tenant_id = ${tenantId} and type = 'courses_imported')
      ), 'YYYY-MM-DD') as last_import
    `),
    // A filters-only zero result carries no q_norm; it is not a search term.
    db.execute(sql`
      select payload->>'q_norm' as term, count(*)::int as count
      from events
      where tenant_id = ${tenantId}
        and type = 'studyguide_zero_results'
        and created_at > now() - interval '30 days'
        and coalesce(payload->>'q_norm', '') <> ''
      group by 1
      order by 2 desc, 1
      limit ${TOP_TERMS}
    `),
  ]);

  const c = coverage.rows[0] ?? {};
  const total = Number(c.total ?? 0);
  return {
    slug: tenant.slug,
    flag: tenant.featureFlags?.studyguide === true ? "on" : "off",
    descriptionsPct: percent(Number(c.with_desc ?? 0), total),
    lecturersPct: percent(Number(c.with_lecturers ?? 0), total),
    lastImport: imported.rows[0]?.last_import ?? null,
    zeroResultTop5: zero.rows.map((r) => ({ term: redactEmails(r.term), count: Number(r.count) })),
  };
}

const pct = (n) => (n === null || n === undefined ? "n/a" : `${n}%`);

/** One line for a terminal or an admin tooltip. Terms are JSON-quoted. */
export function formatStatusLine(status) {
  const terms = status.zeroResultTop5?.length
    ? status.zeroResultTop5.map(({ term, count }) => `${JSON.stringify(term)}(${count})`).join(" ")
    : "none";
  return [
    status.slug,
    `flag ${status.flag}`,
    `descriptions ${pct(status.descriptionsPct)}`,
    `lecturers ${pct(status.lecturersPct)}`,
    `last import ${status.lastImport ?? "never"}`,
    `zero-result top5: ${terms}`,
  ].join(" · ");
}

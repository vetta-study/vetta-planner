// Reads of the connection's OWN tenant that more than one connector needs
// (every query carries ctx.tenant.id). Connectors never write; ctx.db is select-only.

import { and, eq } from "drizzle-orm";
import { schema } from "../../../../db/client.js";
import { TIMETABLE_TERM_COLUMNS } from "../../../../db/columns.js";

/** One timetable term of this tenant by id, or null (another tenant's id is not found). */
export async function loadTermById(ctx, termId) {
  const T = schema.timetableTerms;
  const [term] = await ctx.db
    .select(TIMETABLE_TERM_COLUMNS)
    .from(T)
    .where(and(eq(T.id, termId), eq(T.tenantId, ctx.tenant.id)))
    .limit(1);
  return term || null;
}

/** The tenant's course codes plus the old codes of renamed ones (resolved by the adapter). */
export async function loadKnownCodes(ctx) {
  const C = schema.courses;
  const A = schema.courseCodeAliases;
  const courses = await ctx.db.select({ code: C.code }).from(C).where(eq(C.tenantId, ctx.tenant.id));
  const aliases = await ctx.db.select({ code: A.oldCode }).from(A).where(eq(A.tenantId, ctx.tenant.id));
  return new Set([...courses, ...aliases].map((r) => r.code));
}

// Test-only connector (docs/integrations/03-spec.md §I1.9): serves canonical
// records straight from its own config, paginated, so the core can be proven
// end to end — in the suite with a mocked db, and live on `tum-sandbox` only
// (scripts/integration-connection.mjs refuses it on any other tenant).
//
// config: { pageSize?: 1..500, records: { course?: [], room?: [], session?: [], exam?: [] },
//           retireTermIds?: [timetable_terms.id] }  (the declared retirement scope, as a
//           real connector derives it from its term config)

const ENTITIES = ["course", "room", "session", "exam"];
const MAX_RECORDS = 2000;

function configSchema(config) {
  if (!config || typeof config !== "object" || Array.isArray(config)) return "config must be an object";
  const { pageSize, records } = config;
  if (pageSize !== undefined && !(Number.isInteger(pageSize) && pageSize >= 1 && pageSize <= 500))
    return "pageSize must be an integer 1..500";
  if (!records || typeof records !== "object") return "records must be an object of entity arrays";
  const ids = config.retireTermIds;
  if (ids !== undefined && !(Array.isArray(ids) && ids.every(Number.isInteger)))
    return "retireTermIds must be a list of timetable term ids";
  for (const [entity, list] of Object.entries(records)) {
    if (!ENTITIES.includes(entity)) return `unknown entity ${entity}`;
    if (!Array.isArray(list) || list.length > MAX_RECORDS)
      return `records.${entity} must be an array of at most ${MAX_RECORDS}`;
  }
  return null;
}

export default {
  provider: "fixture",
  namespace: (_config, connection) => `fixture:${connection.slug}`,
  entities: ENTITIES,
  serverSafe: true,
  requiresSecret: false,
  configSchema,
  hosts: () => [],
  retireScope: (config) => (config.retireTermIds ? { termIds: config.retireTermIds } : undefined),
  async fetchPage(ctx, entity, cursor) {
    const all = ctx.config.records?.[entity] || [];
    const at = Number.isInteger(cursor?.offset) ? cursor.offset : 0;
    const size = ctx.config.pageSize || 50;
    const next = at + size < all.length ? { offset: at + size } : null;
    return { records: all.slice(at, at + size), next };
  },
  normalise(_ctx, _entity, raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, reason: "not_an_object" };
    return { ok: true, record: raw };
  },
};

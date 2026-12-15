// Row builders for scripts/seed-tenant.js's course upsert, split out so they can
// be unit-tested without a database (scripts/seed-tenant.test.js).
//
// `discontinued` and `replaces` (migration 0039) and, on the update path,
// `externalId`/`regRequired`/`meta` are written ONLY when the catalogue row
// carries the field. A re-seed from a catalogue that omits one therefore keeps
// whatever a migration wrote to that column — 0039 wrote discontinued/replaces
// for TU Delft, and an import can write meta. Same omit-when-undefined
// convention as `i18n` below. docs/plans/2026-09-23-ide-tenant.md S11.

function lifecycleFields(c) {
  return {
    ...(c.discontinued !== undefined ? { discontinued: !!c.discontinued } : {}),
    ...(c.replaces !== undefined ? { replaces: c.replaces || [] } : {}),
  };
}

// Fields shared by the insert values and the conflict update set.
function sharedFields(c) {
  return {
    name: c.name,
    ec: Number(c.ec) || 0,
    quarters: c.quarters || [1],
    span: c.span || 1,
    type: c.type || "elective",
    category: c.category || null,
    tracksCodes: c.tracks || [],
    profileCodes: c.profiles || [],
    tags: c.tags || [],
    prereqs: c.prereqs || [],
  };
}

export function courseInsertValues(c, tenantId) {
  return {
    tenantId,
    code: c.code,
    ...sharedFields(c),
    externalId: c.id || null,
    desc: c.desc || null,
    assessment: c.assessment || null,
    expectedKnowledge: c.expectedKnowledge || null,
    regRequired: !!c.regRequired,
    meta: c.meta || {},
    ...lifecycleFields(c),
    ...(c.i18n !== undefined ? { i18n: c.i18n } : {}),
  };
}

export function courseUpdateSet(c) {
  return {
    ...sharedFields(c),
    desc: c.desc || null,
    assessment: c.assessment || null,
    expectedKnowledge: c.expectedKnowledge || null,
    ...(c.id !== undefined ? { externalId: c.id || null } : {}),
    ...(c.regRequired !== undefined ? { regRequired: !!c.regRequired } : {}),
    ...(c.meta !== undefined ? { meta: c.meta || {} } : {}),
    ...lifecycleFields(c),
    ...(c.i18n !== undefined ? { i18n: c.i18n } : {}),
  };
}

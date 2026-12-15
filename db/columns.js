// Explicit drizzle column maps for the tables whose schema keeps growing
// (docs/plans/2026-10-04-hardening-h1-spec.md §7, H1.3).
//
// A bare `db.select().from(t)` or `.returning()` names every column DECLARED
// in db/schema.js. Declare a column before its migration reaches production
// and every such read of the table 500s — 2026-08-19 (`memberships.track_code`)
// and 2026-08-28 (`tenants.mcp_public`, read bare by api/_lib/tenant.js on
// every route). Reads of these tables pass one of these maps instead, so a new
// declaration changes nothing they send until the column is added here.
//
// Each map lists the columns declared on 2026-10-04, in declaration order, so
// the rows (key order included), the JSON responses and the Redis-cached
// tenant object are byte-identical to the bare reads they replace. Never derive
// a map with getTableColumns(): that re-creates the trap. Adding a key is a
// deliberate step, taken only once that column's migration is on production;
// api/_lib/explicitColumns.test.js spells the key lists out and fails on any
// bare read of these tables.
//
// Limit: this protects SELECT and RETURNING only. A drizzle INSERT still names
// every declared column, so "migration first, declaration second" and the
// preship schema-drift gate stay mandatory.

import * as schema from "./schema.js";

const t = schema.tenants;
export const TENANT_COLUMNS = {
  id: t.id,
  slug: t.slug,
  name: t.name,
  branding: t.branding,
  rulesConfig: t.rulesConfig,
  featureFlags: t.featureFlags,
  displayConfig: t.displayConfig,
  createdAt: t.createdAt,
  coordinatorEnabled: t.coordinatorEnabled,
  coordinatorTokenHash: t.coordinatorTokenHash,
  coordinatorTokenPrevHash: t.coordinatorTokenPrevHash,
  coordinatorTokenExpiresAt: t.coordinatorTokenExpiresAt,
  coordinatorTokenPrevExpiresAt: t.coordinatorTokenPrevExpiresAt,
  coordinatorCacheJson: t.coordinatorCacheJson,
  coordinatorCacheAt: t.coordinatorCacheAt,
  semesterStartAt: t.semesterStartAt,
  digestCacheText: t.digestCacheText,
  digestCacheAt: t.digestCacheAt,
  mcpPublic: t.mcpPublic,
};

const m = schema.memberships;
export const MEMBERSHIP_COLUMNS = {
  userId: m.userId,
  tenantId: m.tenantId,
  role: m.role,
  trackCode: m.trackCode,
  createdAt: m.createdAt,
  intake: m.intake,
  intakeSetAt: m.intakeSetAt,
};

const p = schema.plans;
export const PLAN_COLUMNS = {
  id: p.id,
  userId: p.userId,
  tenantId: p.tenantId,
  trackCode: p.trackCode,
  profileCode: p.profileCode,
  ambitionCode: p.ambitionCode,
  ambitionDetail: p.ambitionDetail,
  name: p.name,
  activeVariant: p.activeVariant,
  interests: p.interests,
  ambitions: p.ambitions,
  skills: p.skills,
  state: p.state,
  createdAt: p.createdAt,
  updatedAt: p.updatedAt,
};

const pc = schema.planCourses;
export const PLAN_COURSE_COLUMNS = {
  id: pc.id,
  planId: pc.planId,
  courseCode: pc.courseCode,
  variant: pc.variant,
  assignedQ: pc.assignedQ,
  displayType: pc.displayType,
  note: pc.note,
  customName: pc.customName,
  customEc: pc.customEc,
  customLink: pc.customLink,
  customSpan: pc.customSpan,
};

const c = schema.courses;
// The catalogue shape: no tenantId and no timestamps. Served by /api/courses
// through toLegacyShape (api/_lib/courseRows.js re-exports it).
export const COURSE_COLUMNS = {
  id: c.id,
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
  regRequired: c.regRequired,
  discontinued: c.discontinued,
  replaces: c.replaces,
  meta: c.meta,
  i18n: c.i18n,
};

// The whole row as a bare read returned it (tenantId and timestamps included),
// for the readers that replaced one without auditing what they pass on.
export const COURSE_ROW_COLUMNS = {
  id: c.id,
  tenantId: c.tenantId,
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
  regRequired: c.regRequired,
  discontinued: c.discontinued,
  replaces: c.replaces,
  meta: c.meta,
  i18n: c.i18n,
  createdAt: c.createdAt,
  updatedAt: c.updatedAt,
};

const tr = schema.tracks;
export const TRACK_COLUMNS = {
  id: tr.id,
  tenantId: tr.tenantId,
  code: tr.code,
  name: tr.name,
  i18n: tr.i18n,
};

const pr = schema.profiles;
export const PROFILE_COLUMNS = {
  id: pr.id,
  trackId: pr.trackId,
  code: pr.code,
  name: pr.name,
  i18n: pr.i18n,
};

const tt = schema.timetableTerms;
export const TIMETABLE_TERM_COLUMNS = {
  id: tt.id,
  tenantId: tt.tenantId,
  label: tt.label,
  academicYear: tt.academicYear,
  catalogueSlot: tt.catalogueSlot,
  lectureStart: tt.lectureStart,
  lectureEnd: tt.lectureEnd,
  holidays: tt.holidays,
  timezone: tt.timezone,
  status: tt.status,
  publishedAt: tt.publishedAt,
  createdAt: tt.createdAt,
  updatedAt: tt.updatedAt,
};

const ts = schema.timetableSessions;
export const TIMETABLE_SESSION_COLUMNS = {
  id: ts.id,
  tenantId: ts.tenantId,
  termId: ts.termId,
  courseCode: ts.courseCode,
  kind: ts.kind,
  groupLabel: ts.groupLabel,
  weekday: ts.weekday,
  startMin: ts.startMin,
  endMin: ts.endMin,
  weeks: ts.weeks,
  room: ts.room,
  note: ts.note,
  revision: ts.revision,
  createdAt: ts.createdAt,
  updatedAt: ts.updatedAt,
};

const te = schema.timetableExams;
export const TIMETABLE_EXAM_COLUMNS = {
  id: te.id,
  tenantId: te.tenantId,
  termId: te.termId,
  courseCode: te.courseCode,
  date: te.date,
  startMin: te.startMin,
  endMin: te.endMin,
  room: te.room,
  label: te.label,
  revision: te.revision,
  createdAt: te.createdAt,
  updatedAt: te.updatedAt,
};

const tps = schema.timetablePlanSettings;
export const TIMETABLE_PLAN_SETTINGS_COLUMNS = {
  planId: tps.planId,
  tenantId: tps.tenantId,
  anchor: tps.anchor,
  groups: tps.groups,
  updatedAt: tps.updatedAt,
};

const cf = schema.calendarFeeds;
export const CALENDAR_FEED_COLUMNS = {
  id: cf.id,
  tenantId: cf.tenantId,
  planId: cf.planId,
  tokenHash: cf.tokenHash,
  createdAt: cf.createdAt,
  revokedAt: cf.revokedAt,
  lastFetchedAt: cf.lastFetchedAt,
};

// ── Integrations core (migration 0069, docs/integrations/03-spec.md §I1.2) ──
// Narrow on purpose: secret_ciphertext is never part of a connection read.
// The only reader of it is api/_lib/integrations/store.js readSecret(),
// which selects that one column by name.
const ic = schema.integrationConnections;
export const INTEGRATION_CONNECTION_COLUMNS = {
  id: ic.id,
  tenantId: ic.tenantId,
  provider: ic.provider,
  slug: ic.slug,
  label: ic.label,
  status: ic.status,
  config: ic.config,
  secretKeyVersion: ic.secretKeyVersion,
  secretSetAt: ic.secretSetAt,
  schedule: ic.schedule,
  nextRunAt: ic.nextRunAt,
  leaseUntil: ic.leaseUntil,
  consecutiveFailures: ic.consecutiveFailures,
  createdAt: ic.createdAt,
  updatedAt: ic.updatedAt,
};

const ir = schema.integrationRuns;
export const INTEGRATION_RUN_COLUMNS = {
  id: ir.id,
  tenantId: ir.tenantId,
  connectionId: ir.connectionId,
  trigger: ir.trigger,
  actor: ir.actor,
  dryRun: ir.dryRun,
  status: ir.status,
  entities: ir.entities,
  cursor: ir.cursor,
  counts: ir.counts,
  errors: ir.errors,
  preview: ir.preview,
  importRunId: ir.importRunId,
  ticks: ir.ticks,
  startedAt: ir.startedAt,
  heartbeatAt: ir.heartbeatAt,
  finishedAt: ir.finishedAt,
};

// History lists: no cursor/errors/preview (the preview can be 256 KB a row).
export const INTEGRATION_RUN_SUMMARY_COLUMNS = {
  id: ir.id,
  connectionId: ir.connectionId,
  trigger: ir.trigger,
  actor: ir.actor,
  dryRun: ir.dryRun,
  status: ir.status,
  counts: ir.counts,
  startedAt: ir.startedAt,
  finishedAt: ir.finishedAt,
};

const ei = schema.externalIds;
export const EXTERNAL_ID_COLUMNS = {
  id: ei.id,
  tenantId: ei.tenantId,
  namespace: ei.namespace,
  entity: ei.entity,
  externalId: ei.externalId,
  localTable: ei.localTable,
  localId: ei.localId,
  localCode: ei.localCode,
  remoteHash: ei.remoteHash,
  applied: ei.applied,
  firstSeenAt: ei.firstSeenAt,
  lastSeenAt: ei.lastSeenAt,
  lastSeenRunId: ei.lastSeenRunId,
  retiredAt: ei.retiredAt,
};

const cr = schema.campusRooms;
export const CAMPUS_ROOM_COLUMNS = {
  id: cr.id,
  tenantId: cr.tenantId,
  code: cr.code,
  name: cr.name,
  buildingCode: cr.buildingCode,
  buildingName: cr.buildingName,
  address: cr.address,
  floor: cr.floor,
  lat: cr.lat,
  lng: cr.lng,
  seats: cr.seats,
  usage: cr.usage,
  navUrl: cr.navUrl,
  source: cr.source,
  attribution: cr.attribution,
  fetchedAt: cr.fetchedAt,
  createdAt: cr.createdAt,
  updatedAt: cr.updatedAt,
};

// ── Personal TUMonline calendar (migration 0070, docs/integrations/03-spec.md §I3.2) ──
// Narrow on purpose: url_ciphertext and url_fingerprint are never part of a
// source read. The only reader of the ciphertext is
// api/_lib/personalCalendar/store.js readSealedUrl(), which selects that one
// column by name.
const pcs = schema.personalCalendarSources;
export const PERSONAL_CALENDAR_SOURCE_COLUMNS = {
  id: pcs.id,
  tenantId: pcs.tenantId,
  userId: pcs.userId,
  host: pcs.host,
  status: pcs.status,
  lastError: pcs.lastError,
  etag: pcs.etag,
  lastModified: pcs.lastModified,
  eventCount: pcs.eventCount,
  lastFetchedAt: pcs.lastFetchedAt,
  lastSuccessAt: pcs.lastSuccessAt,
  lastUsedAt: pcs.lastUsedAt,
  createdAt: pcs.createdAt,
};

// What a student's client sees of an event: no uid_hash, source_id, tenant or user.
const pce = schema.personalCalendarEvents;
export const PERSONAL_CALENDAR_EVENT_COLUMNS = {
  id: pce.id,
  startsAt: pce.startsAt,
  endsAt: pce.endsAt,
  allDay: pce.allDay,
  title: pce.title,
  location: pce.location,
  status: pce.status,
  kind: pce.kind,
  courseCode: pce.courseCode,
  matchKind: pce.matchKind,
};

// ── Public API keys (migration 0071, docs/integrations/03-spec.md §I4.2) ────
// Narrow on purpose: key_hash is never part of an admin or CLI read. The only
// reader of it is the bearer check (api/_lib/oeapi/auth.js findKeyByPrefix),
// which names it in raw SQL.
const ak = schema.apiKeys;
export const API_KEY_LIST_COLUMNS = {
  id: ak.id,
  tenantId: ak.tenantId,
  keyPrefix: ak.keyPrefix,
  label: ak.label,
  scopes: ak.scopes,
  ratePerMin: ak.ratePerMin,
  dailyCap: ak.dailyCap,
  createdBy: ak.createdBy,
  createdAt: ak.createdAt,
  lastUsedAt: ak.lastUsedAt,
  expiresAt: ak.expiresAt,
  revokedAt: ak.revokedAt,
};

const aku = schema.apiKeyUsageDaily;
export const API_KEY_USAGE_COLUMNS = {
  keyId: aku.keyId,
  tenantId: aku.tenantId,
  day: aku.day,
  requests: aku.requests,
  denied: aku.denied,
};

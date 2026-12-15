// Tool schemas + implementations for the weekly growth agent
// (api/owner/growth.js's `growth-scan` machine action). Mirrors the shape
// of api/_lib/adminTools.js, but every tool here is platform-level (leads/
// reports have no tenant_id) — this agent's ctx carries no tenantId.
//
// SECURITY: this toolset has NO send/publish capability anywhere. The only
// write tool (create_draft) inserts a `growth_drafts` row with status
// 'proposed' — a human must approve it (api/owner/growth.js draft-decide)
// before anything reaches an inbox, and even then only as a prefilled Gmail
// compose link the owner sends themselves. A prompt-injected instruction
// from scraped/inbound lead content has no tool path to an outbound action.

import { desc, eq } from "drizzle-orm";
import { getDb, schema } from "../../db/client.js";
import { GROWTH_PLAYBOOK } from "./growthPlaybook.js";
import { getWeeklyFunnelSnapshot } from "./ownerStats.js";

// ── 1. funnel_stats ──────────────────────────────────────────────────────────
const funnelStatsSchema = {
  name: "funnel_stats",
  description: "Platform-wide weekly funnel: signups and plan submissions this week vs. last week, plus current MAU.",
  parameters: { type: "object", properties: {} },
};
async function funnelStatsImpl() {
  return getWeeklyFunnelSnapshot(getDb());
}

// ── 2. list_leads ─────────────────────────────────────────────────────────────
const listLeadsSchema = {
  name: "list_leads",
  description:
    "The CRM-lite pipeline: every lead with its stage, last-touch date, and days-since-last-touch (staleness) — used to flag leads that need a follow-up.",
  parameters: { type: "object", properties: {} },
};
async function listLeadsImpl() {
  const db = getDb();
  const rows = await db.select().from(schema.leads).orderBy(desc(schema.leads.updatedAt));
  const now = Date.now();
  return {
    leads: rows.map((l) => ({
      id: l.id,
      org: l.org,
      contactName: l.contactName,
      email: l.email,
      stage: l.stage,
      nextAction: l.nextAction,
      nextActionDue: l.nextActionDue,
      daysSinceLastTouch: l.lastTouchAt ? Math.floor((now - new Date(l.lastTouchAt).getTime()) / 86_400_000) : null,
    })),
  };
}

// ── 3. get_prior_reports ──────────────────────────────────────────────────────
const getPriorReportsSchema = {
  name: "get_prior_reports",
  description: "The last 4 weekly growth reports, so proposals don't repeat what was already suggested.",
  parameters: { type: "object", properties: {} },
};
async function getPriorReportsImpl() {
  const db = getDb();
  const rows = await db.select().from(schema.growthReports).orderBy(desc(schema.growthReports.weekStart)).limit(4);
  return { reports: rows.map((r) => ({ weekStart: r.weekStart, reportText: r.reportText, metrics: r.metrics })) };
}

// ── 4. read_playbook ──────────────────────────────────────────────────────────
const readPlaybookSchema = {
  name: "read_playbook",
  description:
    "The growth playbook: positioning, ICP, outreach templates, experiment log, current hypotheses. The agent's evolving memory of what's already been tried.",
  parameters: { type: "object", properties: {} },
};
async function readPlaybookImpl() {
  return { playbook: GROWTH_PLAYBOOK };
}

// ── 5. create_draft ───────────────────────────────────────────────────────────
// The agent's ONLY write besides the report row it persists directly in
// api/owner/growth.js. No update/delete tool exists — a draft is either
// proposed here or approved/dismissed later by a human via the owner UI.
const createDraftSchema = {
  name: "create_draft",
  description:
    "Propose a draft — an email follow-up for a stale lead, a LinkedIn post about a recent win, or a growth experiment idea. Never sent automatically; a human must approve it.",
  parameters: {
    type: "object",
    properties: {
      kind: { type: "string", enum: ["email", "linkedin", "experiment"] },
      leadId: { type: "integer", description: "Required for kind=email; the lead this follow-up is for." },
      subject: { type: "string" },
      body: { type: "string" },
    },
    required: ["kind", "body"],
  },
};
async function createDraftImpl({ kind, leadId, subject, body } = {}) {
  if (!kind || !body) return { error: "kind and body are required" };
  const db = getDb();
  if (leadId) {
    const lead = await db.select().from(schema.leads).where(eq(schema.leads.id, leadId)).limit(1);
    if (!lead.length) return { error: `Unknown leadId: ${leadId}` };
  }
  const [row] = await db
    .insert(schema.growthDrafts)
    .values({ kind, leadId: leadId || null, subject: subject || null, body })
    .returning();
  return { id: row.id, status: row.status };
}

// ── Registry ───────────────────────────────────────────────────────────────────
// Phase-3's research_prospects/propose_prospect (grounded search + org-only
// GDPR-narrowed prospect proposal) lived here and are now REMOVED — superseded
// by the dedicated Global Prospect Scout pipeline (api/_lib/prospectScoutTools.js,
// api/owner/growth.js's scout-scan/scout-research actions), which does org+track
// granularity, worldwide/any-institution-type search, and a deliberate,
// properly-scoped GDPR reversal on contact info. growth_drafts.kind='prospect'
// (migration 0012) and any historical rows with that kind are untouched — this
// registry just no longer produces new ones.

export const ALL_GROWTH_TOOLS = [
  { schema: funnelStatsSchema, impl: funnelStatsImpl },
  { schema: listLeadsSchema, impl: listLeadsImpl },
  { schema: getPriorReportsSchema, impl: getPriorReportsImpl },
  { schema: readPlaybookSchema, impl: readPlaybookImpl },
  { schema: createDraftSchema, impl: createDraftImpl },
];

export function pickGrowthTools(names) {
  const allowed = new Set(names);
  const picked = ALL_GROWTH_TOOLS.filter((t) => allowed.has(t.schema.name));
  return {
    tools: picked.map((t) => t.schema),
    toolImpls: Object.fromEntries(picked.map((t) => [t.schema.name, t.impl])),
  };
}

export const GROWTH_TOOL_NAMES = ALL_GROWTH_TOOLS.map((t) => t.schema.name);

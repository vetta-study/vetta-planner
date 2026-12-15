/**
 * 0022 — tenants.mcp_public (recovery of db/migrations/0024_tenants_mcp_public.sql)
 *
 * PR #88 (4b419ba) added `mcpPublic: boolean("mcp_public")` to db/schema.js and
 * wrote db/migrations/0024_tenants_mcp_public.sql, but that SQL file was never
 * applied to prod. Drizzle's `select()` in api/_lib/tenant.js's resolveTenant()
 * enumerates every column declared in the schema, so from that deploy onward
 * EVERY tenant-scoped route 500'd with:
 *
 *   Failed query: select "id","slug",...,"mcp_public" from "tenants" where slug = $1
 *
 * Visible symptom: /admin/<slug> bounced signed-in admins back to /<slug>,
 * because AdminGuard (src/routeGuards.jsx) treats any non-2xx from
 * /api/admin/dashboard as "denied" and fails closed.
 *
 * Semantics are unchanged from 0024: NOT NULL DEFAULT false, so every existing
 * tenant is opted out of agent-facing (MCP) exposure until deliberately flipped.
 * Idempotent. Down drops the column — safe only while no row has been flipped
 * true, which the down step asserts before dropping.
 */

import { neon } from "@neondatabase/serverless";
import { config } from "dotenv";

config({ path: ".env.local" });
config();

const sql = neon(process.env.DATABASE_URL);

async function up() {
  const [{ current_database: dbName }] = await sql`select current_database()`;
  console.log(`[0022] database: ${dbName}`);

  await sql`alter table tenants add column if not exists mcp_public boolean not null default false`;

  const cols = await sql`
    select column_name, data_type, is_nullable, column_default
    from information_schema.columns
    where table_name = 'tenants' and column_name = 'mcp_public'
  `;
  const rows = await sql`select slug, mcp_public from tenants order by id`;
  console.log("[0022] up complete:", JSON.stringify(cols), JSON.stringify(rows));
}

async function down() {
  const [{ current_database: dbName }] = await sql`select current_database()`;
  console.log(`[0022] database: ${dbName}`);

  // Refuse to drop a column somebody has deliberately turned on — that flag is
  // the kill switch for agent-facing exposure, and silently losing a `true`
  // would re-expose a tenant on the next re-apply.
  const [{ n }] = await sql`select count(*)::int as n from tenants where mcp_public = true`;
  if (n > 0) throw new Error(`[0022] refusing to drop mcp_public: ${n} tenant(s) have it set to true`);

  await sql`alter table tenants drop column if exists mcp_public`;
  console.log("[0022] down complete");
}

const isDown = process.argv.includes("--down");
await (isDown ? down() : up());

#!/usr/bin/env node
// Read-only schema-drift check: compares tables/columns declared in
// db/schema.js against what's actually in the connected Postgres database
// (information_schema). Never mutates.
//
// Motivated by the 2026-07-27 incident: `leads`/`growth_drafts`/
// `growth_reports` were declared in schema.js but never pushed to prod via
// `npm run db:push`, so the Owner Growth panel 500'd silently until someone
// noticed while screenshotting. This surfaces that class of drift before it
// reaches a user-facing page.
//
// Usage: node scripts/schema-drift.mjs
//
// Exit codes (deliberately distinct, matching scripts/security-scan.mjs's
// convention — "could not check" is not "checked and clean", and a ship gate
// that cannot tell them apart is worthless):
//   0 CLEAN     no drift
//   1 DRIFT     declared tables/columns missing from the connected database
//   2 DEGRADED  the check could not run at all (no DATABASE_URL, DB unreachable)
// Always prints the diff; never modifies schema or DB.

import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const EXIT_CLEAN = 0;
export const EXIT_DRIFT = 1;
export const EXIT_DEGRADED = 2;

/**
 * Pure comparison, no I/O. declaredTables: [{ name, columns: [{name}] }].
 * liveByTable: Map<tableName, Set<columnName>>.
 */
export function computeDrift(declaredTables, liveByTable) {
  const missingTables = [];
  const missingColumns = [];

  for (const table of declaredTables) {
    if (!liveByTable.has(table.name)) {
      missingTables.push(table.name);
      continue;
    }
    const liveCols = liveByTable.get(table.name);
    for (const col of table.columns) {
      if (!liveCols.has(col.name)) missingColumns.push(`${table.name}.${col.name}`);
    }
  }

  const declaredNames = new Set(declaredTables.map((t) => t.name));
  const extraTables = [...liveByTable.keys()].filter(
    (t) => !declaredNames.has(t) && !t.startsWith("drizzle_") && !t.startsWith("pg_")
  );

  return { missingTables, missingColumns, extraTables, drift: missingTables.length + missingColumns.length };
}

/**
 * Interpret this script's exit code on behalf of a caller that shells out to it
 * (scripts/preship-guard.mjs). Pure, so the three-way distinction that matters —
 * clean / drift / never-ran — is testable without a database.
 *
 * DEGRADED blocks. A ship gate that treats "I could not check" as "fine" is the
 * exact failure this check exists to prevent, and the deliberate escape hatch is
 * --skip-schema-drift, which says so in the output.
 *
 * @param {number|null} code exit status, or null if the process was signalled
 * @returns {{ok: boolean, label: "CLEAN"|"DRIFT"|"DEGRADED", advice: string}}
 */
export function interpretSchemaDriftExit(code) {
  if (code === EXIT_CLEAN) {
    return { ok: true, label: "CLEAN", advice: "" };
  }
  if (code === EXIT_DRIFT) {
    return {
      ok: false,
      label: "DRIFT",
      advice:
        "db/schema.js declares something the connected database does not have.\n" +
        "drizzle's select() enumerates every declared column, so this 500s EVERY\n" +
        "query against that table once deployed — not just the new feature.\n" +
        "Fix: write a migration under scripts/migrations/ (with a down-step) and\n" +
        "apply it BEFORE shipping the code that reads the column.",
    };
  }
  return {
    ok: false,
    label: "DEGRADED",
    advice:
      "The drift check could not run, so nothing was compared. That is not a\n" +
      "clean result. Usually a missing DATABASE_URL — see docs/env-map.md.\n" +
      "To ship anyway, re-run with --skip-schema-drift and say so in your report.",
  };
}

async function main() {
  const { config } = await import("dotenv");
  config({ path: ".env.local" });
  config({ path: ".env" });

  const { sql } = await import("drizzle-orm");
  const { getTableConfig } = await import("drizzle-orm/pg-core");
  const { getDb, schema } = await import("../db/client.js");

  // Separated from the query below so "you have no credentials" reports as
  // DEGRADED rather than surfacing as a confusing connection error.
  if (!process.env.DATABASE_URL) {
    console.error("[schema-drift] DEGRADED — DATABASE_URL is not set, so nothing was compared.");
    console.error("This is NOT a clean bill of health. See docs/env-map.md for where to get it.");
    process.exit(EXIT_DEGRADED);
  }

  const db = getDb();

  const dbNameRows = await db.execute(sql`select current_database()`);
  console.log("[schema-drift] current_database():", dbNameRows.rows[0]);

  const declaredTableObjs = Object.values(schema).filter(
    (v) => v && typeof v === "object" && typeof v.getSQL === "function" && v[Symbol.for("drizzle:Name")]
  );
  const declaredTables = declaredTableObjs.map((t) => {
    const cfg = getTableConfig(t);
    return { name: cfg.name, columns: cfg.columns.map((c) => ({ name: c.name })) };
  });

  const liveTablesRes = await db.execute(
    sql`select table_name, column_name from information_schema.columns where table_schema = 'public' order by table_name, ordinal_position`
  );
  const liveByTable = new Map();
  for (const row of liveTablesRes.rows) {
    if (!liveByTable.has(row.table_name)) liveByTable.set(row.table_name, new Set());
    liveByTable.get(row.table_name).add(row.column_name);
  }

  const { missingTables, missingColumns, extraTables, drift } = computeDrift(declaredTables, liveByTable);

  if (missingTables.length) console.log(`[schema-drift] TABLES IN CODE BUT NOT IN DB: ${missingTables.join(", ")}`);
  if (missingColumns.length) console.log(`[schema-drift] COLUMNS IN CODE BUT NOT IN DB: ${missingColumns.join(", ")}`);
  if (extraTables.length)
    console.log(
      `[schema-drift] TABLES IN DB BUT NOT IN CODE (informational, may be intentional): ${extraTables.join(", ")}`
    );

  if (drift) {
    console.log(
      `\n[schema-drift] ${drift} drift item(s) found. Suggested fix: npm run db:push (review the prompt before confirming).`
    );
    process.exit(EXIT_DRIFT);
  }

  console.log("[schema-drift] no drift — every declared table/column exists in the connected database.");
  process.exit(EXIT_CLEAN);
}

const isMain = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  main().catch((err) => {
    // Reaching here means the comparison never happened — a failed connection,
    // a bad URL, an unreadable information_schema. That is DEGRADED, not
    // "clean" and not "drift": the caller must be able to tell "I looked and
    // found nothing wrong" from "I never got to look".
    console.error("[schema-drift] DEGRADED — the check could not run:", err.message || err);
    console.error("Nothing was compared. This is NOT a clean bill of health.");
    process.exit(EXIT_DEGRADED);
  });
}

// Shared by the founder-run integrations scripts (docs/integrations/03-spec.md
// §I1.7): argv parsing, the database banner, tenant lookup, the CLI actor.

import { execFileSync } from "node:child_process";
import { eq, sql } from "drizzle-orm";
import { schema } from "../../db/client.js";
import { TENANT_COLUMNS } from "../../db/columns.js";

/** "--key value" and bare "--flag" → { key: value | true }. */
export function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith("--")) {
      out[key] = next;
      i++;
    } else out[key] = true;
  }
  return out;
}

export async function printDatabase(db, tag) {
  const rows = await db.execute(sql`select current_database()`);
  console.log(`${tag} current_database():`, rows.rows[0]);
}

export async function loadTenantBySlug(db, slug) {
  const T = schema.tenants;
  const [t] = await db
    .select(TENANT_COLUMNS)
    .from(T)
    .where(eq(T.slug, String(slug || "")))
    .limit(1);
  return t || null;
}

/** "cli:<git user.name>" — who ran it, for integration_runs.actor (≤ 64 chars). */
export function cliActor() {
  let name = "unknown";
  try {
    name = execFileSync("git", ["config", "user.name"], { encoding: "utf8" }).trim() || name;
  } catch {}
  return `cli:${name}`.slice(0, 64);
}

/** Reads all of stdin as UTF-8, trailing newline removed (for --secret-stdin). */
export async function readStdin() {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  return Buffer.concat(chunks)
    .toString("utf8")
    .replace(/\r?\n$/, "");
}

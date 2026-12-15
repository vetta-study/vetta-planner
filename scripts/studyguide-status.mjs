#!/usr/bin/env node
// Prints one tenant's studyguide status line (docs/studyguide/06-spec.md
// §11.1, S-22), the same line the admin action `studyguide-status` returns:
//
//   tudelft-ide · flag on · descriptions 81% · lecturers 76% · last import 2026-09-29 · zero-result top5: "ux research"(4) "robot"(3)
//
// READ-ONLY: select statements only, no writes, no cache. Prints
// current_database() first so a line from the wrong database is never
// mistaken for production. The tenant row is read with raw SQL for exactly the
// three columns needed, not getTenant() (which writes to the Redis cache) and
// not a bare drizzle select() (which enumerates every declared column).
//
// Exit codes: 0 printed | 1 failed | 2 bad arguments or unknown slug.
//
// Usage: node scripts/studyguide-status.mjs <slug>

import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { isValidTenantSlug } from "../api/_lib/rateLimit.js";

const TAG = "[studyguide-status]";
const USAGE = "Usage: node scripts/studyguide-status.mjs <slug>";

// Pure, so bad arguments exit before any env or database is touched. The slug
// rule is the API's own, so no query is ever built from a slug it would refuse.
export function parseStatusArgs(argv) {
  if (argv.length !== 1 || argv[0].startsWith("-")) return { error: USAGE, exitCode: 2 };
  const [slug] = argv;
  if (!isValidTenantSlug(slug)) {
    return { error: `${TAG} invalid slug "${slug}": lowercase letters, digits and -`, exitCode: 2 };
  }
  return { slug };
}

async function main() {
  const args = parseStatusArgs(process.argv.slice(2));
  if (args.error) {
    console.error(args.error);
    return args.exitCode;
  }
  const { config } = await import("dotenv");
  config({ path: ".env.local" });
  config({ path: ".env" });
  const { sql } = await import("drizzle-orm");
  const { getDb } = await import("../db/client.js");
  const { formatStatusLine, getStudyguideStatus } = await import("../api/_lib/studyguide/status.js");

  const db = getDb();
  const dbName = await db.execute(sql`select current_database()`);
  console.log(`${TAG} current_database(): ${dbName.rows[0]?.current_database}`);

  const found = await db.execute(sql`
    select id, slug, feature_flags as "featureFlags" from tenants where slug = ${args.slug} limit 1
  `);
  const tenant = found.rows[0];
  if (!tenant) {
    console.error(`${TAG} unknown tenant "${args.slug}"`);
    return 2;
  }

  console.log(formatStatusLine(await getStudyguideStatus(db, tenant)));
  return 0;
}

const isMain = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;

if (isMain) {
  main()
    .then((code) => process.exit(code))
    .catch((err) => {
      console.error(`${TAG} failed:`, err);
      process.exit(1);
    });
}

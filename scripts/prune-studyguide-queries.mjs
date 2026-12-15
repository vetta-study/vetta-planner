#!/usr/bin/env node
// 90-day retention for the studyguide's zero-result queries
// (docs/studyguide/06-spec.md §8, S-19; founder decision D6).
//
// studyguide_zero_results is the one guide event that carries free text: the
// normalised query a signed-in student typed (payload.q_norm, at most 64
// chars) when the guide found nothing. The text is kept for 90 days, then the
// KEY is removed. The row itself stays, so zero-result counts survive and only
// the words go. api/analytics.js refuses q_norm on every other event type, so
// this one type is the whole retention surface.
//
// Scope: every tenant, on purpose. This is one retention policy, not an edit
// to a tenant's data; the where clause names the event type, the age and the
// key, and nothing else is touched.
//
// Dry run is the default: prints current_database() and how many rows WOULD be
// pruned. --live runs the update as ONE statement (a CTE that updates and
// counts in the same round trip) and prints how many rows it changed.
// Idempotent: a re-run finds nothing, because the key is already gone.
//
// No down-step: removing the text is the point, and nothing is kept to put it
// back. Runs weekly from .github/workflows/studyguide-prune-cron.yml (Monday
// 03:30 UTC); run it by hand the same way.
//
// Usage:
//   node scripts/prune-studyguide-queries.mjs          # dry run (default)
//   node scripts/prune-studyguide-queries.mjs --live   # strip q_norm

import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { config } from "dotenv";

config({ path: ".env.local" });
config({ path: ".env" });

import { sql } from "drizzle-orm";
import { getDb } from "../db/client.js";

const TAG = "[prune-studyguide-queries]";
const USAGE = "Usage: node scripts/prune-studyguide-queries.mjs [--live]";

/**
 * Counts, and with `live` strips, q_norm from studyguide_zero_results rows
 * older than 90 days. Prints current_database() before anything else.
 * @returns {Promise<{ live: boolean, eligible: number, pruned: number }>}
 */
export async function pruneStudyguideQueries(db, { live = false, log = console.log } = {}) {
  const dbName = await db.execute(sql`select current_database()`);
  log(`${TAG} current_database(): ${dbName.rows[0]?.current_database}`);

  const counted = await db.execute(sql`
    select count(*)::int as n from events
    where type = 'studyguide_zero_results'
      and created_at < now() - interval '90 days'
      and payload ? 'q_norm'
  `);
  const eligible = Number(counted.rows[0]?.n ?? 0);
  log(`${TAG} rows older than 90 days still carrying q_norm: ${eligible}`);

  if (!live) {
    log(`${TAG} dry run, nothing changed. Re-run with --live to strip q_norm.`);
    return { live, eligible, pruned: 0 };
  }

  const updated = await db.execute(sql`
    with pruned as (
      update events set payload = payload - 'q_norm'
      where type = 'studyguide_zero_results'
        and created_at < now() - interval '90 days'
        and payload ? 'q_norm'
      returning 1
    )
    select count(*)::int as n from pruned
  `);
  const pruned = Number(updated.rows[0]?.n ?? 0);
  log(`${TAG} rows updated (q_norm removed): ${pruned}`);
  return { live, eligible, pruned };
}

function parseArgs(argv) {
  const unknown = argv.filter((a) => a !== "--live");
  return { live: argv.includes("--live"), unknown };
}

const isMain = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;

if (isMain) {
  const { live, unknown } = parseArgs(process.argv.slice(2));
  if (unknown.length) {
    console.error(`${TAG} unknown argument(s): ${unknown.join(" ")}\n${USAGE}`);
    process.exit(2);
  }
  pruneStudyguideQueries(getDb(), { live })
    .then(() => process.exit(0))
    .catch((err) => {
      console.error(`${TAG} failed:`, err);
      process.exit(1);
    });
}

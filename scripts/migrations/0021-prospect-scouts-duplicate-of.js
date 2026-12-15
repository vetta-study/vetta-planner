/**
 * 0021 — prospect_scouts.duplicate_of_scout_id
 *
 * Stage 2 has always produced this fact: two scout rows whose contacts resolve to
 * the same inbox, where only one may be sent and the other is a reserve angle for
 * a second touch. scripts/research-write.mjs validated it, printed it, and then
 * dropped it on the floor, because there was no column to put it in.
 *
 * The consequence was not theoretical. On 2026-08-26 twelve rows across five
 * shared inboxes were written as researched — five of them resolving to one
 * NTNU programme leader — and /owner would have offered all twelve as
 * independently approvable. The only surviving warning was prose inside report_md.
 *
 * Additive, nullable, idempotent. No reader depends on it yet, so the down step
 * is safe.
 */

import { neon } from "@neondatabase/serverless";
import { config } from "dotenv";

config({ path: ".env.local" });
config();

const sql = neon(process.env.DATABASE_URL);

async function up() {
  const [{ current_database: dbName }] = await sql`select current_database()`;
  console.log(`[0021] database: ${dbName}`);

  await sql`
    do $$
    begin
      if not exists (
        select 1 from information_schema.columns
        where table_name = 'prospect_scouts' and column_name = 'duplicate_of_scout_id'
      ) then
        alter table prospect_scouts add column duplicate_of_scout_id integer;
      end if;
    end $$;
  `;

  // Partial: duplicates are the rare case, and the only query that matters is
  // "show me the rows I must not send".
  await sql`
    create index if not exists prospect_scouts_duplicate_of_idx
      on prospect_scouts (duplicate_of_scout_id)
      where duplicate_of_scout_id is not null
  `;

  const cols = await sql`
    select column_name, data_type, is_nullable
    from information_schema.columns
    where table_name = 'prospect_scouts' and column_name = 'duplicate_of_scout_id'
  `;
  console.log("[0021] up complete:", JSON.stringify(cols));
}

async function down() {
  const [{ current_database: dbName }] = await sql`select current_database()`;
  console.log(`[0021] database: ${dbName}`);
  await sql`drop index if exists prospect_scouts_duplicate_of_idx`;
  await sql`alter table prospect_scouts drop column if exists duplicate_of_scout_id`;
  console.log("[0021] down complete");
}

const isDown = process.argv.includes("--down");
await (isDown ? down() : up());

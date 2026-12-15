#!/usr/bin/env node
// Issue, list or revoke a tenant's public API keys from the command line
// (docs/integrations/03-spec.md §I4.2/§I4.6). Same writer as the admin page
// (api/_lib/oeapi/keys.js); created_by is "cli:<git user.name>".
//
// Usage:
//   node scripts/api-key.mjs list   --tenant <slug>
//   node scripts/api-key.mjs issue  --tenant <slug> --university "<tenants.name>" --label "<l>"
//                                   --scopes catalogue:read,timetable:read [--expires YYYY-MM-DD] [--live]
//   node scripts/api-key.mjs revoke --tenant <slug> --id <key id> [--live]
//
// Dry run by default; --live writes. Founder decision F6: a key goes only to the
// tenant's own university, so `issue` refuses unless --university repeats the
// tenant's name exactly and featureFlags.publicApi is already on (the flag
// needs the university's written OK). The key is printed ONCE, on --live, to
// stdout: run it in your own terminal and move the key straight into a
// password manager. An agent session must never run `issue --live` — the key
// would land in its transcript — so `issue --live` refuses when stdout is not a
// terminal (agent shells, pipes, CI). `--allow-non-tty` overrides that: HUMAN
// USE ONLY, for an operator deliberately piping the key into a password manager.

import { config } from "dotenv";

config({ path: ".env.local" });
config({ path: ".env" });

import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { publicApiEnabled } from "../api/_lib/oeapi/auth.js";
import { createApiKey, isKeyId, keyOut, listApiKeys, revokeApiKey, validateKeyInput } from "../api/_lib/oeapi/keys.js";
import { getDb } from "../db/client.js";
import { cliActor, loadTenantBySlug, parseArgs, printDatabase } from "./lib/integrationsCli.mjs";

const TAG = "[api-key]";
const COMMANDS = ["list", "issue", "revoke"];

/** Pure checks of an `issue` request → { value } or { error }. */
export function planIssue(args, tenant, now = new Date()) {
  if (!publicApiEnabled(tenant))
    return { error: `featureFlags.publicApi is off for ${tenant?.slug} — flip it with /tenant-flag first` };
  if (typeof args.university !== "string" || args.university !== tenant.name)
    return {
      error: `--university must repeat the tenant's name exactly ("${tenant.name}"): keys go to that university only`,
    };
  const scopes = typeof args.scopes === "string" ? args.scopes.split(",").map((s) => s.trim()) : null;
  if (args.expires !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(String(args.expires)))
    return { error: "--expires must be YYYY-MM-DD" };
  const expiresAt = args.expires || null;
  return validateKeyInput({ label: args.label, scopes, expiresAt }, now);
}

/**
 * Pure: the transcript guard (CTL-55). A live key printed to a non-terminal
 * stdout is being captured by something — usually an agent. → error or null.
 */
export function nonTtyIssueRefusal(command, args, stdoutIsTTY) {
  if (command !== "issue" || !args.live || stdoutIsTTY || args["allow-non-tty"]) return null;
  return (
    "REFUSING `issue --live`: stdout is not a terminal, so the one-time key would be captured " +
    "(agent transcript, pipe or log). Run it yourself in an interactive terminal. " +
    "--allow-non-tty overrides this and is for a human operator only — never pass it from an agent session."
  );
}

/** Pure checks of a `revoke` request → { id } or { error }. */
export function planRevoke(args) {
  const id = typeof args.id === "string" && /^[1-9]\d{0,9}$/.test(args.id) ? Number(args.id) : null;
  return isKeyId(id) ? { id } : { error: "--id must be a key id (see `list`)" };
}

async function issue(db, tenant, args) {
  const plan = planIssue(args, tenant);
  if (plan.error) throw new Error(plan.error);
  if (!args.live) return console.log(`${TAG} DRY RUN — would issue:`, { tenant: tenant.slug, ...plan.value });
  const created = await createApiKey(db, tenant.id, { ...plan.value, createdBy: cliActor() });
  if (created.error) throw new Error(created.error);
  console.log(`${TAG} issued:`, keyOut(created.row));
  console.log(`${TAG} KEY (shown once — store it in a password manager now):\n${created.key}`);
}

async function revoke(db, tenant, args) {
  const plan = planRevoke(args);
  if (plan.error) throw new Error(plan.error);
  if (!args.live) return console.log(`${TAG} DRY RUN — would revoke key ${plan.id} of ${tenant.slug}`);
  const row = await revokeApiKey(db, tenant.id, plan.id);
  if (!row) throw new Error(`no active key ${plan.id} on ${tenant.slug}`);
  console.log(`${TAG} revoked:`, keyOut(row));
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  if (!COMMANDS.includes(command)) throw new Error(`usage: api-key.mjs ${COMMANDS.join("|")} --tenant <slug> …`);
  const args = parseArgs(rest);
  // Before any DB work, so a refused run creates no key at all.
  const refusal = nonTtyIssueRefusal(command, args, Boolean(process.stdout.isTTY));
  if (refusal) throw new Error(refusal);
  const db = getDb();
  await printDatabase(db, TAG);
  const tenant = await loadTenantBySlug(db, args.tenant);
  if (!tenant) throw new Error(`unknown tenant "${args.tenant}"`);
  if (command === "list") return console.table((await listApiKeys(db, tenant.id)).map((k) => keyOut(k)));
  return command === "issue" ? issue(db, tenant, args) : revoke(db, tenant, args);
}

const isMain = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  main()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error(`${TAG} failed:`, err.message);
      process.exit(1);
    });
}

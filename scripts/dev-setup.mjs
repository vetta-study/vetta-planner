#!/usr/bin/env node
import { execSync } from "node:child_process";
// Idempotent collaborator bootstrap. Safe to run repeatedly (npm install -> "prepare",
// or manually via `npm run setup`). Writes no secrets, performs no network auth.
//
// --quiet: only the idempotent wiring (used by the "prepare" lifecycle script).
// (no flag): also prints the doctor report + manual access checklist.
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const root = process.cwd();
const quiet = process.argv.includes("--quiet");
const isCI = process.env.CI === "1" || process.env.CI === "true";

function log(msg) {
  if (!quiet) process.stdout.write(`${msg}\n`);
}

function sh(cmd) {
  try {
    execSync(cmd, { cwd: root, stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

if (isCI) {
  log("CI environment detected — skipping local dev-setup wiring.");
  process.exit(0);
}

// 1. Wire the gitleaks pre-commit secret scan.
if (existsSync(path.join(root, ".githooks"))) {
  const wired = sh("git config core.hooksPath .githooks");
  log(
    wired
      ? "git core.hooksPath -> .githooks (gitleaks pre-commit active)"
      : "could not set git core.hooksPath (not a git repo?)"
  );
}

// 2. Create gitignored dirs the hooks write to, so first-run doesn't fail.
for (const dir of [".claude/self-improve", ".claude/self-improve/quarantine", ".claude/worktrees"]) {
  const p = path.join(root, dir);
  if (!existsSync(p)) mkdirSync(p, { recursive: true });
}

// 3. Seed .env.local from .env.example if absent — never overwrite existing.
const envLocal = path.join(root, ".env.local");
const envExample = path.join(root, ".env.example");
if (!existsSync(envLocal) && existsSync(envExample)) {
  copyFileSync(envExample, envLocal);
  log(".env.local created from .env.example — fill in values (see docs/env-map.md).");
} else if (existsSync(envLocal)) {
  log(".env.local already exists — left untouched.");
}

// 4. Marker so session-start.mjs stops nudging once setup has run.
writeFileSync(path.join(root, ".claude", ".setup-ok"), `${new Date().toISOString()}\n`);

if (quiet) process.exit(0);

log("");
log("Running doctor report:");
log("");
try {
  execSync(`${process.execPath} scripts/dev-doctor.mjs`, { cwd: root, stdio: "inherit" });
} catch {
  // doctor is advisory-only and exits 0; ignore any spawn error here
}

log("");
log("  - [ ] Secrets handoff via secure channel (docs/env-map.md) — never git/chat/email");
log("  - [ ] gh CLI authenticated (`gh auth login`)");

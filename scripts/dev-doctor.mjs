#!/usr/bin/env node
import { execSync } from "node:child_process";
// Read-only environment check for collaborators. Advisory only — always exits 0.
// Never prints secret values, only presence/absence of key names.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const root = process.cwd();
const lines = [];
const ok = (msg) => lines.push(`  [ok]   ${msg}`);
const warn = (msg) => lines.push(`  [warn] ${msg}`);
const info = (msg) => lines.push(`  [info] ${msg}`);

function sh(cmd) {
  try {
    return execSync(cmd, { cwd: root, stdio: ["ignore", "pipe", "ignore"] })
      .toString()
      .trim();
  } catch {
    return null;
  }
}

lines.push("ae-planner-proxy — dev doctor");
lines.push("");

// Node version
const nodeMajor = Number(process.versions.node.split(".")[0]);
if (nodeMajor >= 20) ok(`Node ${process.versions.node}`);
else warn(`Node ${process.versions.node} — repo expects >= 20`);

// .env.local presence + which required keys are blank
const envLocalPath = path.join(root, ".env.local");
const envExamplePath = path.join(root, ".env.example");
if (existsSync(envLocalPath)) {
  ok(".env.local exists");
  if (existsSync(envExamplePath)) {
    const exampleKeys = readFileSync(envExamplePath, "utf8")
      .split("\n")
      .map((l) => l.match(/^([A-Z0-9_]+)=/)?.[1])
      .filter(Boolean);
    const required = ["GEMINI_API_KEY", "DATABASE_URL", "VITE_CLERK_PUBLISHABLE_KEY", "CLERK_SECRET_KEY"];
    const localRaw = readFileSync(envLocalPath, "utf8");
    const blank = required.filter((k) => {
      const m = localRaw.match(new RegExp(`^${k}=(.*)$`, "m"));
      return !m?.[1].trim();
    });
    if (blank.length) warn(`.env.local missing values for: ${blank.join(", ")} (see docs/env-map.md)`);
    else ok("core required env vars present in .env.local (values not checked)");
    void exampleKeys;
  }
} else {
  warn(".env.local missing — copy .env.example and fill in values (see docs/env-map.md)");
}

// git hooksPath
const hooksPath = sh("git config core.hooksPath");
if (hooksPath === ".githooks") ok("git core.hooksPath = .githooks (gitleaks pre-commit active)");
else warn(`git core.hooksPath = "${hooksPath || "(unset)"}" — run npm run setup to wire .githooks`);

const gitleaksVersion = sh("gitleaks version");
if (gitleaksVersion) ok(`gitleaks on PATH (${gitleaksVersion.split("\n")[0]})`);
else
  warn(
    "gitleaks not on PATH — pre-commit secret scan soft-passes without it, install: https://github.com/gitleaks/gitleaks"
  );

// optional tools
const graphify = sh("graphify --version") || sh("where graphify") || sh("which graphify");
if (graphify) ok("graphify on PATH (powers the PostToolUse knowledge-graph hook)");
else info("graphify not on PATH — optional; the PostToolUse hook no-ops silently without it");

const ghAuth = sh("gh auth status");
if (ghAuth) ok("gh CLI authenticated");
else warn("gh CLI not authenticated — run `gh auth login` (used by deploy polling / PR skills)");

const vercelVersion = sh("vercel --version");
if (vercelVersion) ok(`vercel CLI installed (${vercelVersion})`);
else
  info(
    "vercel CLI not installed — optional, run `npm i -g vercel` for `vercel env pull`/`vercel deploy`/`vercel logs`"
  );

// .mcp.json sanity
const mcpPath = path.join(root, ".mcp.json");
if (existsSync(mcpPath)) {
  try {
    const mcp = JSON.parse(readFileSync(mcpPath, "utf8"));
    const names = Object.keys(mcp.mcpServers || {});
    ok(`.mcp.json parses — servers: ${names.join(", ") || "(none)"}`);
  } catch (e) {
    warn(`.mcp.json failed to parse: ${e.message}`);
  }
} else {
  warn(".mcp.json missing");
}

// agents drift check between .claude and .codex mirrors
const claudeAgentsDir = path.join(root, ".claude", "agents");
const codexAgentsDir = path.join(root, ".codex", "agents");
if (existsSync(claudeAgentsDir) && existsSync(codexAgentsDir)) {
  const claudeCount = readdirSync(claudeAgentsDir).filter((f) => f.endsWith(".md")).length;
  const codexCount = readdirSync(codexAgentsDir).filter((f) => f.endsWith(".toml")).length;
  if (claudeCount === codexCount) ok(`.claude/agents (${claudeCount}) and .codex/agents (${codexCount}) in sync`);
  else warn(`.claude/agents (${claudeCount}) and .codex/agents (${codexCount}) out of sync — check the mirrors`);
}

lines.push("");
info("Reminder: `npm test` runs vitest in WATCH mode — use `npm run test:run` for a one-shot, terminating run.");
info("Local vs Vercel-production env parity: run `npm run env:diff` (key names only, never values).");
info("Schema vs prod DB drift: run `npm run schema:drift` (read-only, catches undeployed migrations).");

process.stdout.write(`${lines.join("\n")}\n`);
process.exit(0);

// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// GET /api/healthz
//
// Lightweight liveness + DB ping endpoint for uptime monitors
// (Better Stack, UptimeRobot, Vercel Status Checks).
//
// Returns 200 with { ok: true, ... } when the database round-trips,
// 503 when the DB is unreachable. Always JSON, no auth required.
//
// Designed to be cheap: a single `SELECT 1` round-trip. Do not add
// expensive queries here — every monitor ping costs a Neon compute
// second.

import { sql } from "drizzle-orm";
import { getDb } from "../db/client.js";
import { limiterBackend } from "../db/redis.js";
import { verifyCronSecret } from "./_lib/cronAuth.js";

// Which Clerk INSTANCE a key belongs to, from its prefix alone — `test` keys
// are the development instance, `live` keys the production one. Never returns
// or logs any part of the key itself.
function clerkInstanceKind(key) {
  if (/^(pk|sk)_test_/.test(key)) return "development";
  if (/^(pk|sk)_live_/.test(key)) return "production";
  return null;
}

// "ok (production)" | "mismatch (frontend=…, backend=…)" | "unset".
//
// When the frontend's publishable key and the backend's secret key come from
// different Clerk instances, every signed-in request fails verifyToken() with
// a kid mismatch and 401s, while every unauthenticated probe stays green —
// precisely the outage the canary cannot otherwise see (it happened to
// production on 2026-09-12, and to every preview deployment until 2026-09-22).
export function clerkKeyParity(env = process.env) {
  const frontend = clerkInstanceKind(env.VITE_CLERK_PUBLISHABLE_KEY || "");
  const backend = clerkInstanceKind(env.CLERK_SECRET_KEY || "");
  if (!frontend || !backend) return "unset";
  if (frontend !== backend) return `mismatch (frontend=${frontend}, backend=${backend})`;
  return `ok (${frontend})`;
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store, max-age=0");
  res.setHeader("Access-Control-Allow-Origin", "*");

  // Public endpoint — do not leak deploy-fingerprint info that helps an attacker
  // correlate code version to known vulns (git commit, region, error details).
  // The endpoint is only here to answer "is the service up?" for uptime monitors.
  const startedAt = Date.now();
  const payload = {
    ok: false,
    service: "ae-planner-proxy",
    ts: new Date().toISOString(),
    db: "unknown",
    latencyMs: 0,
  };

  // Operational diagnostics for machine callers only (scripts/canary.mjs, the
  // monitor cron) behind the same constant-time CRON_SECRET bearer the admin
  // machine actions use. Deliberately NOT public: "the rate limiter is running
  // per-instance" and "nothing is capturing server errors" are precisely the
  // facts an attacker would want before probing, and this endpoint's whole
  // design rule (above) is to leak no operational fingerprint. Adds no database
  // work, so the endpoint stays cheap for the every-5-minutes monitor.
  if (verifyCronSecret(req)) {
    payload.diagnostics = {
      limiterBackend: limiterBackend(),
      errorTracking: process.env.SENTRY_DSN ? "on" : "off",
      clerkKeys: clerkKeyParity(),
    };
  }

  try {
    const db = getDb();
    await db.execute(sql`SELECT 1`);
    payload.ok = true;
    payload.db = "ok";
    payload.latencyMs = Date.now() - startedAt;
    return res.status(200).json(payload);
  } catch (err) {
    // Log full error server-side but only return a generic indicator to the client.
    console.error("[/api/healthz] DB ping failed:", err?.message);
    payload.db = "down";
    payload.latencyMs = Date.now() - startedAt;
    return res.status(503).json(payload);
  }
}

// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

// POST /api/growth-intake
// Body: { org, contactName?, email, role?, message?, website? }
// Public, unauthenticated inbound-lead intake for the marketing site's contact
// form. Writes a `leads` row (source 'inbound') so the Owner Growth pipeline —
// and the weekly growth agent — sees demo requests without manual re-entry.
//
// Security posture (see docs/archive/growth-engine-plan.md § Security constraints):
//   - only new unauthenticated endpoint; write-only, never reads back leads
//   - own CORS allowlist (marketing site origin, not the app origin allowlist)
//   - per-IP rate limit, honeypot field, hard field caps
//   - no send/publish capability; nothing here can trigger outbound mail to the
//     submitter (the ALERT_EMAIL notify is owner-only)

import { eq } from "drizzle-orm";
import { getDb, schema } from "../db/client.js";
import { getRateLimiter } from "../db/redis.js";
import { logServerEvent } from "./_lib/logServerEvent.js";
import { notify } from "./_lib/notify.js";
import { reportIncident, withErrorHandler } from "./_lib/withErrorHandler.js";

// ── CORS ─────────────────────────────────────────────────────────────────────
// Marketing site lives in a separate repo/Vercel project, so its origin is not
// in api/_lib/auth.js's app allowlist. Configurable because the site's domain
// is still moving (default *.vercel.app URL today, custom domain later).
// All four are live and owned by us (verified 2026-08-09) — see the note in
// docs/archive/growth-engine-plan.md about which becomes canonical.
const DEFAULT_MARKETING_ORIGINS = [
  "https://mscplanner.com", // branded domain (redirects to www)
  "https://www.mscplanner.com", // branded domain, serves the "MSc Study Planner" build
  "https://studyplanner-marketing-steel.vercel.app", // studyplanner-astro production alias
  "https://studyplanner-marketing.vercel.app", // older alias, kept until confirmed dead
  "http://localhost:4321", // astro dev
];

export function marketingOrigins(env = process.env) {
  const configured = (env.MARKETING_ORIGINS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return configured.length > 0 ? configured : DEFAULT_MARKETING_ORIGINS;
}

function applyCors(req, res) {
  const origin = req.headers.origin || req.headers.Origin || "";
  const allowed = marketingOrigins().includes(origin);
  res.setHeader("Access-Control-Allow-Origin", allowed ? origin : "");
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
}

// ── Rate limit ───────────────────────────────────────────────────────────────
// 5 submissions per IP per 10 minutes. Redis-backed when available, in-memory
// Map otherwise (resets on cold start — acceptable for a contact form).
const INTAKE_WINDOW_MS = 10 * 60 * 1000;
const INTAKE_LIMIT = 5;
const _intakeRateMap = new Map(); // ip -> { count, resetAt }

let _intakeLimiter;
function getIntakeLimiter() {
  if (_intakeLimiter !== undefined) return _intakeLimiter;
  _intakeLimiter = getRateLimiter("growth-intake", INTAKE_LIMIT, "10 m");
  return _intakeLimiter;
}

export function intakeRateLimitOk(ip, now = Date.now()) {
  for (const [key, b] of _intakeRateMap) {
    if (b.resetAt < now) _intakeRateMap.delete(key);
  }
  const bucket = _intakeRateMap.get(ip);
  if (!bucket || bucket.resetAt < now) {
    _intakeRateMap.set(ip, { count: 1, resetAt: now + INTAKE_WINDOW_MS });
    return true;
  }
  if (bucket.count >= INTAKE_LIMIT) return false;
  bucket.count++;
  return true;
}

// ── Validation ───────────────────────────────────────────────────────────────
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const MAX = { org: 200, contactName: 120, email: 255, role: 120, message: 2000 };

function str(v, max) {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string") return undefined; // undefined = invalid type
  const t = v.trim();
  if (t.length === 0) return null;
  if (t.length > max) return undefined;
  return t;
}

/**
 * Validate + normalise an intake body.
 * @returns {{ok: true, lead: object} | {ok: false, error: string}}
 */
export function parseIntake(body = {}) {
  const org = str(body.org, MAX.org);
  const email = str(body.email, MAX.email);
  const contactName = str(body.contactName, MAX.contactName);
  const role = str(body.role, MAX.role);
  const message = str(body.message, MAX.message);

  if (org === undefined || !org) return { ok: false, error: "Invalid university/organisation" };
  if (email === undefined || !email || !EMAIL_RE.test(email)) return { ok: false, error: "Invalid email" };
  if (contactName === undefined) return { ok: false, error: "Invalid name" };
  if (role === undefined) return { ok: false, error: "Invalid role" };
  if (message === undefined) return { ok: false, error: "Invalid message" };

  // leads_email_unique_idx (migration 0011) is case-sensitive — lowercase so
  // "Jane@X.com" and "jane@x.com" dedupe to the same lead.
  return { ok: true, lead: { org, email: email.toLowerCase(), contactName, role, message } };
}

/** Honeypot: bots fill hidden fields; humans never do. */
export function isHoneypotTripped(body = {}) {
  return typeof body.website === "string" && body.website.trim().length > 0;
}

const FOLLOW_UP_DAYS = 2;

function noteBlock(lead, at) {
  const stamp = at.toISOString().slice(0, 10);
  const bits = [`[${stamp}] inbound demo request`];
  if (lead.role) bits.push(`role: ${lead.role}`);
  if (lead.message) bits.push(`message: ${lead.message}`);
  return bits.join("\n");
}

async function handler(req, res) {
  applyCors(req, res);
  if (req.method === "OPTIONS") return res.status(200).end();
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  try {
    const body = req.body || {};

    // Honeypot trips look successful to the bot so it doesn't retry variants.
    if (isHoneypotTripped(body)) return res.status(202).json({ ok: true });

    const ip = req.headers["x-forwarded-for"]?.split(",")[0].trim() || req.socket?.remoteAddress || "unknown";
    const limiter = getIntakeLimiter();
    if (limiter) {
      const { success } = await limiter.limit(ip);
      if (!success) return res.status(429).json({ error: "Too many requests" });
    } else if (!intakeRateLimitOk(ip)) {
      return res.status(429).json({ error: "Too many requests" });
    }

    const parsed = parseIntake(body);
    if (!parsed.ok) return res.status(400).json({ error: parsed.error });
    const lead = parsed.lead;

    const db = getDb();
    const now = new Date();
    const due = new Date(now.getTime() + FOLLOW_UP_DAYS * 24 * 60 * 60 * 1000);

    // Repeat submitters append to their existing lead rather than duplicating
    // the pipeline row (stage/owner notes are preserved).
    const [existing] = await db
      .select({ id: schema.leads.id, notes: schema.leads.notes })
      .from(schema.leads)
      .where(eq(schema.leads.email, lead.email))
      .limit(1);

    if (existing) {
      await db
        .update(schema.leads)
        .set({
          notes: [existing.notes, noteBlock(lead, now)].filter(Boolean).join("\n\n"),
          nextAction: "Reply to repeat inbound demo request",
          nextActionDue: due,
          updatedAt: now,
        })
        .where(eq(schema.leads.id, existing.id));
    } else {
      try {
        await db.insert(schema.leads).values({
          org: lead.org,
          contactName: lead.contactName,
          email: lead.email,
          role: lead.role,
          source: "inbound",
          stage: "prospect",
          notes: noteBlock(lead, now),
          nextAction: "Reply to inbound demo request",
          nextActionDue: due,
        });
      } catch (err) {
        // leads_email_unique_idx (migration 0011) — another request inserted
        // this email between our select above and this insert. Fall back to
        // an update instead of 500ing or dropping the submission.
        if (err?.code !== "23505") throw err;
        const [raced] = await db
          .select({ id: schema.leads.id, notes: schema.leads.notes })
          .from(schema.leads)
          .where(eq(schema.leads.email, lead.email))
          .limit(1);
        if (raced) {
          await db
            .update(schema.leads)
            .set({
              notes: [raced.notes, noteBlock(lead, now)].filter(Boolean).join("\n\n"),
              nextAction: "Reply to repeat inbound demo request",
              nextActionDue: due,
              updatedAt: now,
            })
            .where(eq(schema.leads.id, raced.id));
        }
      }
    }

    logServerEvent({
      db,
      type: "growth_lead_inbound",
      tenantId: null,
      userId: null,
      payload: { org: lead.org, repeat: Boolean(existing) },
    });

    // Owner-only alert. Never mails the submitter.
    notify({
      kind: "opened",
      subject: `[ae-planner-proxy] New demo request — ${lead.org}`,
      markdown: [
        "# New inbound demo request",
        `- Organisation: ${lead.org}`,
        `- Contact: ${lead.contactName || "(not given)"} <${lead.email}>`,
        `- Role: ${lead.role || "(not given)"}`,
        "",
        lead.message || "(no message)",
        "",
        "Open the pipeline: /owner → Growth.",
      ].join("\n"),
    }).catch(() => {});

    return res.status(202).json({ ok: true });
  } catch (err) {
    console.error("[/api/growth-intake]", err);
    await reportIncident(err, req, "backend").catch(() => {});
    return res.status(500).json({ error: "Internal server error" });
  }
}

export default withErrorHandler(handler, { scope: "backend" });

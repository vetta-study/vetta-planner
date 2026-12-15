// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
//
// Shared server-side event logger — dual-sinks to:
//   1. events table (append-only, SQL-queryable, system of record)
//   2. PostHog node SDK (critical events for funnel completeness in PostHog)
//
// Modeled on logAiCallEvent() in api/_lib/aiRequestGuard.js.
// All calls are fire-and-forget — a failed write MUST NOT break the HTTP response.
//
// Usage:
//   import { logServerEvent } from "./_lib/logServerEvent.js";
//   logServerEvent({ db, type: "plan_submitted", tenantId, userId, payload: { ... } });
//
// PostHog node integration:
//   npm install posthog-node
//   Set POSTHOG_KEY (server-side — no VITE_ prefix) in Vercel env.
//   Set POSTHOG_HOST=https://eu.i.posthog.com  (EU residency)
//
// If POSTHOG_KEY is unset, the PostHog fan-out is silently skipped;
// the events table write still happens.

import { getDb, schema } from "../../db/client.js";

const POSTHOG_KEY = process.env.POSTHOG_KEY;
const POSTHOG_HOST = process.env.POSTHOG_HOST || "https://eu.i.posthog.com";

// Lazy-init PostHog node client (module-level singleton so it's reused across
// warm Vercel function instances — PostHog client maintains an internal flush queue).
let _ph = null;
async function getPostHog() {
  if (!POSTHOG_KEY) return null;
  if (_ph) return _ph;
  try {
    const { PostHog } = await import("posthog-node");
    _ph = new PostHog(POSTHOG_KEY, {
      host: POSTHOG_HOST,
      flushAt: 1, // flush immediately — serverless, no persistent process
      flushInterval: 0,
    });
    return _ph;
  } catch {
    return null;
  }
}

/**
 * Fire-and-forget server event — writes to events table and mirrors to PostHog.
 *
 * @param {object}      opts
 * @param {object}      [opts.db]        Drizzle db instance — if omitted, getDb() is used
 * @param {string}      opts.type        Event type (e.g. "plan_submitted")
 * @param {number|null} opts.tenantId
 * @param {string|null} opts.userId      Internal DB user id (uuid)
 * @param {string|null} [opts.clerkId]   Clerk user id — used as PostHog distinct_id
 * @param {object}      [opts.payload]   Arbitrary event payload
 */
export function logServerEvent({ db: _db, type, tenantId, userId, clerkId, payload = {} }) {
  const db = _db || getDb();

  // 1. Write to events table (system of record — always, no consent required).
  db.insert(schema.events)
    .values({
      tenantId: tenantId || null,
      userId: userId || null,
      type,
      payload,
    })
    .catch((e) => console.warn(`[logServerEvent] events insert failed (${type}):`, e.message));

  // 2. Mirror to PostHog node (consent-model note: server-side events are
  //    identity-keyed on clerkId — no browser cookie consent is
  //    required for server-to-server capture under GDPR Article 6(1)(f)
  //    legitimate interest for fraud/abuse prevention and product analytics
  //    when used in aggregate; however, you should document this in your
  //    privacy policy and DPA with PostHog EU).
  const distinctId = clerkId || `server-${userId || "unknown"}`;
  getPostHog()
    .then((ph) => {
      if (!ph) return;
      ph.capture({ distinctId, event: type, properties: { ...payload, tenant_id: tenantId } });
    })
    .catch(() => {});
}

// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
//
// Shared CRON_SECRET bearer check for machine callers (the external monitor
// cron, the post-deploy canary) that have no Clerk session.
//
// Extracted from api/admin/[action].js so /api/healthz can gate its
// diagnostics fields on exactly the same check rather than growing a second,
// subtly different one. Behaviour is unchanged from the original.

import { createHash, timingSafeEqual } from "node:crypto";

/**
 * Constant-time bearer check for machine callers.
 *
 * Both sides are hashed to a fixed-length digest before comparing —
 * timingSafeEqual() throws on a raw length mismatch, and a naive length-check
 * short-circuit before it would itself leak the secret's length via timing, so
 * hashing first sidesteps both problems.
 *
 * @param {{headers?: Record<string, string|undefined>}} req
 * @returns {boolean}
 */
export function verifyCronSecret(req) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false; // never authorize a machine caller if unconfigured
  const header = req?.headers?.authorization || "";
  const expectedHash = createHash("sha256").update(`Bearer ${secret}`).digest();
  const presentedHash = createHash("sha256").update(header).digest();
  return timingSafeEqual(presentedHash, expectedHash);
}

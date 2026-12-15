// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.
//
// Coordinator/cohort admin handlers for api/admin/[action].js: cohort-view
// and coordinator-token. (advisor-stats was removed 2026-09-30: no caller
// after the Nudge button went.)

import { eq } from "drizzle-orm";
import { schema } from "../../../db/client.js";
import {
  COORDINATOR_TOKEN_GRACE_HOURS,
  COORDINATOR_TOKEN_TTL_DAYS,
  generateCoordinatorToken,
  hashToken,
} from "../coordinatorAuth.js";
import { computeCohortStats } from "../coordinatorStats.js";
import { getTenantUncached } from "../tenant.js";

// ---------- cohort-view ----------
// Admin-scoped per-student cohort data. Uses Clerk JWT auth (not public token),
// so it can be called from the admin panel without leaking the coordinator URL.
export async function handleCohortView(req, res, ctx) {
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });
  const { tenant, db } = ctx;
  const cohort = await computeCohortStats(db, tenant);
  return res.status(200).json(cohort);
}

// ---------- coordinator token ----------
// Rotates the per-tenant coordinator dashboard token. The plaintext token is
// returned exactly once — only its sha256 hash is persisted. The previous
// token (if any) stays valid for COORDINATOR_TOKEN_GRACE_HOURS so an
// already-open coordinator tab doesn't break mid-rotation.
export async function handleCoordinatorToken(req, res, ctx) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  const { user, tenant, db } = ctx;

  const token = generateCoordinatorToken();
  const hash = hashToken(token);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + COORDINATOR_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000);
  // Not on the cached tenant row (register OPEN-31).
  const prevHash = (await getTenantUncached(tenant.id, db)).coordinatorTokenHash || null;
  const prevExpiresAt = prevHash ? new Date(now.getTime() + COORDINATOR_TOKEN_GRACE_HOURS * 60 * 60 * 1000) : null;

  await db
    .update(schema.tenants)
    .set({
      coordinatorEnabled: true,
      coordinatorTokenHash: hash,
      coordinatorTokenExpiresAt: expiresAt,
      coordinatorTokenPrevHash: prevHash,
      coordinatorTokenPrevExpiresAt: prevExpiresAt,
    })
    .where(eq(schema.tenants.id, tenant.id));

  try {
    await db.insert(schema.events).values({
      tenantId: tenant.id,
      userId: user.id,
      type: "coordinator_token_rotated",
      payload: { rotation: prevHash ? "rotate" : "initial" },
    });
  } catch (e) {
    console.warn("[admin/coordinator-token] event log failed:", e.message);
  }

  return res.status(200).json({
    token,
    dashboardUrl: `/coordinator/${tenant.slug}?token=${token}`,
    expiresAt,
  });
}

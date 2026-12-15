// GET /api/peer-stats?tenant=<slug>&track=<track>&profile=<profile>
//
// Returns the most popular elective courses among students with the same
// track and profile at this tenant. Only courses chosen by ≥3 students are
// returned to prevent de-anonymisation of small cohorts.

import { and, eq } from "drizzle-orm";
import { getDb, schema } from "../db/client.js";
import { getOrCreateUser, handleCorsAndMethod } from "./_lib/auth.js";
import { enforceIpRateLimit, ipRateLimitOk } from "./_lib/ipRateLimit.js";
import { getPeerElectives } from "./_lib/peerElectives.js";
import { isValidTenantSlug } from "./_lib/rateLimit.js";
import { getTenant } from "./_lib/tenant.js";
import { reportIncident, withErrorHandler } from "./_lib/withErrorHandler.js";

// CTL-50: every call aggregates the tenant's whole cohort, so it gets the
// api/plans.js two-tier shape — a NAT-sized pre-auth cap per IP (a lecture
// hall shares one address), then the real cap per verified user.
const IP_RATE_LIMIT = 2000;
const USER_RATE_LIMIT = 60;
const RATE_WINDOW_MS = 10 * 60 * 1000;

async function handler(req, res) {
  if (handleCorsAndMethod(req, res, ["GET", "OPTIONS"])) return;
  if (await enforceIpRateLimit(req, res, "peer-stats-burst", IP_RATE_LIMIT, "10 m", RATE_WINDOW_MS)) return;
  try {
    const user = await getOrCreateUser(req);
    if (!user) return res.status(401).json({ error: "Sign-in required" });
    if (!(await ipRateLimitOk("peer-stats-user", USER_RATE_LIMIT, "10 m", RATE_WINDOW_MS, `u:${user.id}`))) {
      return res.status(429).json({ error: "Too many requests" });
    }

    const { tenant: slug, track, profile } = req.query || {};

    if (!isValidTenantSlug(slug)) {
      return res.status(400).json({ error: "Invalid tenant" });
    }
    if (!track) {
      return res.status(400).json({ error: "Missing track" });
    }

    const tenant = await getTenant(slug);
    if (!tenant) return res.status(404).json({ error: "Tenant not found" });

    // Authorization, not just authentication. OPEN-05 was closed by adding
    // getOrCreateUser above — which proves A session exists, not that it
    // belongs to THIS tenant. Without the check below any signed-in student
    // at any tenant reads any other tenant's cohort aggregates by passing a
    // different slug. The k≥3 floor in peerElectives.js limits the privacy
    // impact but not the contractual one: this is one university's data
    // being served to another university's students.
    //
    // Deliberately NOT ensureMembership() here, unlike api/analytics.js:295.
    // That call WRITES a membership row, so using it would let an agent or a
    // loop enrol the caller into every tenant it can name — self-granting the
    // very authorization this check exists to enforce. api/plans.js:43 already
    // bootstraps membership on the planner's own hydration path, which runs
    // long before App.jsx:743 fires this request at step 3, so a legitimate
    // student always has the row by the time they get here.
    //
    // **Be honest about what that means (OPEN-20, settled 2026-09-12).** The
    // bootstrap this relies on is itself unguarded: `api/plans.js:43` calls
    // ensureMembership on any slug the caller names, and so does
    // `aiRequestGuard.js:218`, whose comment states open self-enrolment is
    // intentional. So the check below gates CASUAL cross-tenant browsing, not a
    // determined caller — one `POST /api/plans?tenant=<other>` first and this
    // 403 becomes a 200. Restraining this one handler does not create an
    // isolation boundary while two other handlers hand out the row on request.
    // What still holds: role is always `student` (no escalation), and
    // everything downstream is aggregate behind the k>=3 floor, so the exposure
    // is contractual rather than a student-privacy breach. Closing it for real
    // is a product decision about whether open self-enrolment is wanted at all
    // — not a patch here.
    const db = getDb();
    const [membership] = await db
      .select({ userId: schema.memberships.userId })
      .from(schema.memberships)
      .where(and(eq(schema.memberships.userId, user.id), eq(schema.memberships.tenantId, tenant.id)))
      .limit(1);
    if (!membership) {
      return res.status(403).json({ error: "Not a member of this tenant" });
    }

    const filtered = await getPeerElectives(tenant.id, track, profile || null);

    return res.status(200).json({ courses: filtered, total: filtered.length });
  } catch (err) {
    console.error("[peer-stats]", err);
    await reportIncident(err, req, "backend").catch(() => {});
    return res.status(500).json({ error: "Internal server error" });
  }
}

export default withErrorHandler(handler, { scope: "backend" });

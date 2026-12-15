// The student-route prelude that api/plans.js, api/intake.js and
// api/submissions/[action].js each spelled out by hand: signed-in user →
// tenant → membership. Spec: docs/plans/2026-09-23-pseudonymous-pilot-accounts.md S4.
//
// Its own file rather than a function in auth.js on purpose: the three route
// tests replace the whole auth.js module with a mock factory, and a call made
// from inside auth.js itself would bypass that mock. Living here, this helper
// goes through the (mocked or real) auth.js exports like any route does.
//
// The 401 and 400 bodies are byte-identical to the three preludes it replaces.
// The 403 is new and only ever sent across the ID-account boundary (a flagged
// tenant, or an @anon.vetta.study user elsewhere), so no TUM or TU Delft
// response changes.

import { getDb } from "../../db/client.js";
import { ensureMembership, getOrCreateUser, isPseudonymousTenantError } from "./auth.js";
import { resolveTenant } from "./tenant.js";

/** Returns { user, tenant, db }, or null once it has written the response. */
export async function resolveStudentContext(req, res) {
  const user = await getOrCreateUser(req);
  if (!user) {
    res.status(401).json({ error: "Sign-in required" });
    return null;
  }
  const tenant = await resolveTenant(req);
  if (!tenant) {
    res.status(400).json({ error: "Missing or unknown tenant" });
    return null;
  }
  const db = getDb();
  try {
    await ensureMembership(db, user, tenant);
  } catch (err) {
    if (!isPseudonymousTenantError(err)) throw err;
    res.status(403).json({ error: "pseudonymous_tenant", reason: err.reason });
    return null;
  }
  return { user, tenant, db };
}

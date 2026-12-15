// Single entry point for course catalogue + programme metadata.
// FALLBACK-ONLY (docs/archive/multitenant-plan.md Phase 4): every tenant's live data
// comes from the DB via /api/courses + /api/tenants (see App.jsx's boot
// effect). This static TU Delft catalogue is kept only as the offline/error
// fallback for the tudelft tenant specifically — it is not a template for
// new tenants, which are seeded via scripts/seed-tenant.js instead. Left
// out of scope for generalization; deliberately not touched further.
// Used by:
//   - src/App.jsx (frontend, today: imports here; tomorrow: API-backed)
//   - scripts/seed-tudelft.ts (DB seed)
export {TRACKS, REG_REQUIRED} from "./tracks.js";
export {ASSESSMENTS, EK} from "./assessments.js";
export {Y2Q1_OPTIONS} from "./options.js";
export {COURSES} from "./courses.js";
export {PROFESSIONS, PROFESSION_FAMILIES, defaultProfessionFor} from "./professions.js";

// Tenant slug for the TU Delft deployment.
export const TENANT_SLUG = "tudelft";

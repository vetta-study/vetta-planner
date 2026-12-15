// Public planner tenants: the planner opens without sign-in, as the demo we
// link from cold outreach (founder decision 2026-10-21; the IDE pilot was
// cancelled). Not to be confused with `?demo=1` pitch mode (_isDemo).
//
// Client-side routing list, same pattern as PSEUDONYMOUS_SLUGS: it lets
// SignInGuard render the planner for a signed-out visitor without a network
// call. The server flag (featureFlags.publicPlanner) is the only authority —
// /api/courses answers 401 to a signed-out caller unless the tenant is
// flagged, whatever this list says. The study guide, AI, plan saving and peer
// stats stay sign-in only.
const PUBLIC_PLANNER_SLUGS = ["tudelft-ide"];

export function isPublicPlannerSlug(slug) {
  return PUBLIC_PLANNER_SLUGS.includes(slug);
}

// The one answer to "is this a signed-out public-planner visitor?". Set by
// SignInGate on every render (true on the public branch, false once signed
// in), read by the AI client and the course links — same module-variable
// pattern as tenantFlags.js.
var _publicVisitor = false;

export function setPublicVisitor(value) {
  _publicVisitor = value === true;
}

export function isPublicVisitor() {
  return _publicVisitor;
}

export const PUBLIC_VISITOR_AI_MESSAGE = "AI suggestions aren't available in this public demo.";

// Outreach link code: each cold email links /tudelft-ide?r=<code>, so a visit
// can be matched to the email that brought it. Read once at module load,
// before any route redirect can drop the query string, and kept for the tab.
// Same shape the server accepts (api/analytics.js DEMO_REF_RE).
export const DEMO_REF_RE = /^[0-9a-z]{4,16}$/;
const DEMO_REF_KEY = "aePlanner.demoRef";

function readDemoRef() {
  try {
    const fromUrl = new URLSearchParams(window.location.search).get("r");
    if (fromUrl && DEMO_REF_RE.test(fromUrl)) {
      sessionStorage.setItem(DEMO_REF_KEY, fromUrl);
      return fromUrl;
    }
    const kept = sessionStorage.getItem(DEMO_REF_KEY);
    return kept && DEMO_REF_RE.test(kept) ? kept : null;
  } catch {
    return null;
  }
}

const _demoRef = typeof window === "undefined" ? null : readDemoRef();

export function getDemoRef() {
  return _demoRef;
}

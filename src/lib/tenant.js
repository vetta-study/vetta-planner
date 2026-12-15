// Resolve the active tenant slug from the URL path.
// Default: "tudelft" (matches the existing prod app).

const DEFAULT_TENANT = "tudelft";
const NON_TENANT_SEGMENTS = new Set([
  "shared",
  "admin",
  "legal",
  "security",
  "changelog",
  "tracks",
  "advisor",
  // Owner-only Command Center (/owner) — reserved so no tenant can ever be
  // slugged "owner" and collide with it.
  "owner",
]);

export function getActiveTenantSlug() {
  if (typeof window === "undefined") return DEFAULT_TENANT;
  // Admin routes carry the tenant as the segment after /admin/, e.g.
  // /admin/tum/plans — check this first so admin pages resolve the real
  // tenant instead of falling through to the tudelft default.
  const adminMatch = window.location.pathname.match(/^\/admin\/([a-z0-9-]+)(?:\/|$)/);
  if (adminMatch?.[1]) return adminMatch[1];
  // Path-based: /tudelft/... or /polimi/... → first segment is the slug
  const match = window.location.pathname.match(/^\/([a-z0-9-]+)(?:\/|$)/);
  if (match?.[1] && !NON_TENANT_SEGMENTS.has(match[1])) {
    return match[1];
  }
  return DEFAULT_TENANT;
}

// Returns true only when a tenant slug is explicitly present in the URL.
// At the root "/" the default kicks in but the user is on a generic page.
export function isExplicitTenant() {
  if (typeof window === "undefined") return false;
  if (/^\/admin\/[a-z0-9-]+(?:\/|$)/.test(window.location.pathname)) return true;
  const match = window.location.pathname.match(/^\/([a-z0-9-]+)(?:\/|$)/);
  return !!(match?.[1] && !NON_TENANT_SEGMENTS.has(match[1]));
}

// Tenants that render the "Cool mist" theme variant (DESIGN.md). The
// pre-hydration guess in main.jsx reads this list; the tenant's
// `feature_flags.softTheme` (hydrateTenantConfig) is the authority, which is
// what makes turning mist OFF a flag flip rather than a deploy.
//
// "tum" joined on 2026-09-11. Three things had to move with it, because the
// flat treatment is enforced by !important rules that would otherwise cancel
// mist outright: tum-theme.css is now guarded with :not([data-theme="mist"])
// (mirroring legacy-flat.css), main.jsx loads DM Sans instead of Arimo on a
// mist route, and tum.config.json carries an explicit softTheme so the flag
// exists to be flipped off. "tum-sandbox" maps to the "tum" theme slug in
// main.jsx but reaches this list by its own slug, so it is named here too.
export const MIST_SLUGS = ["tudelft", "tum", "tum-sandbox", "tudelft-ide"];

// Which theme variant the URL alone entitles a page to, before the tenant row
// has been fetched. "mist" for a student-facing route of a mist tenant —
// `/tudelft`, `/tudelft/timetable`, and the bare `/`, which mounts the very
// same planner for DEFAULT_TENANT and would otherwise render the mist
// components under the frozen flat stylesheet. The admin console
// (`/admin/<slug>/*`) follows its tenant the same way; the tenant-neutral
// pages (`/owner`, `/legal`, `/changelog`, `/security`, `/shared/*`) return
// null and keep the neutral look. Pure — takes the pathname so it is testable without a DOM.
export function mistThemeVariant(pathname) {
  const path = pathname ?? (typeof window === "undefined" ? "/" : window.location.pathname);
  // The admin console follows its tenant's variant (admin redesign, 2026-09-29):
  // /admin/<slug>/* is mist when <slug> is. Bare /admin stays neutral.
  const admin = path.match(/^\/admin(?:\/([a-z0-9-]+))?(?:\/|$)/);
  if (admin) return admin[1] && MIST_SLUGS.includes(admin[1]) ? "mist" : null;
  const match = path.match(/^\/([a-z0-9-]+)(?:\/|$)/);
  if (!match?.[1]) return MIST_SLUGS.includes(DEFAULT_TENANT) ? "mist" : null;
  if (NON_TENANT_SEGMENTS.has(match[1])) return null;
  return MIST_SLUGS.includes(match[1]) ? "mist" : null;
}

// The one place that writes <html data-theme>. tokens.css keys every mist rule
// off this attribute; removing it returns the page to the neutral tokens.
//
// It also owns the root element's inline background, which exists only to stop
// a white flash before the CSS bundle parses. That has to be CLEARED here, not
// just set: an inline background on <html> propagates to the canvas, so it
// would otherwise follow the session onto /legal and /owner, and print grey
// behind the PDF export (index.html's print block resets `body`, but a
// visibility:hidden body paints nothing of its own).
export function setThemeVariantAttribute(variant) {
  if (typeof document === "undefined" || !document.documentElement) return;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (variant === "mist") {
    document.documentElement.setAttribute("data-theme", "mist");
    document.documentElement.style.background = MIST_PAGE_BG;
    if (meta) meta.content = "#FFFFFF";
  } else {
    document.documentElement.removeAttribute("data-theme");
    document.documentElement.style.background = "";
    // Back to whatever index.html shipped, not a hardcoded guess — TUM's IIFE
    // sets its own value and must keep it.
    if (meta && DEFAULT_THEME_COLOR !== null) meta.content = DEFAULT_THEME_COLOR;
  }
}

// Mirrors --page-bg in src/styles/tokens.css. Duplicated deliberately: this is
// written before any stylesheet has parsed, which is the whole point of it.
const MIST_PAGE_BG = "#F2F4F8";

// The document's own theme-color, read once at module load — before anything
// has overwritten it — so leaving a mist route can put the phone's browser
// chrome back instead of leaving it white for the rest of the session.
const DEFAULT_THEME_COLOR =
  typeof document === "undefined" ? null : (document.querySelector('meta[name="theme-color"]')?.content ?? null);

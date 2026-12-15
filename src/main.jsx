// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

// Sole entry point — there is no separate anonymous/Clerk file split. Clerk
// is wired in conditionally at runtime instead: CLERK_KEY (from
// CLERK_PUBLISHABLE_KEY, see src/lib/env.js) gates both <ClerkProvider> at
// the bottom of this file and the sign-in-required guards above (SignInGuard,
// AdminGuard/OwnerGuard in ./routeGuards.jsx). Leave VITE_CLERK_PUBLISHABLE_KEY
// unset and the whole app renders unauthenticated with no code changes.

// Inter, self-hosted. It used to come from fonts.googleapis.com via a <link> in
// index.html, but the production CSP sends `style-src 'self' 'unsafe-inline'`
// and `font-src 'self' data:`, so the browser refused both the stylesheet and
// the font file and every real visitor got the Segoe UI fallback. There is no
// CSP header in dev, which is why it looked correct on every local machine.
// Bundling it keeps the CSP closed and stops leaking visitor IPs to Google —
// the Munich Google-Fonts ruling (LG München I, 3 O 17493/20) makes that a
// GDPR problem for the German and Dutch universities this is sold to.
// Latin subset only: covers EN/DE/NL, including umlauts and ß.
import "@fontsource/inter/latin-400.css";
import "@fontsource/inter/latin-500.css";
import "@fontsource/inter/latin-600.css";
import "@fontsource/inter/latin-700.css";
import "@fontsource/inter/latin-800.css";

import React, { Component, lazy, Suspense } from "react";
import { CLERK_PUBLISHABLE_KEY } from "./lib/env.js";
import { getLocale, t } from "./lib/i18n.js";
import { storage } from "./lib/storage.js";
import { getActiveTenantSlug, mistThemeVariant, setThemeVariantAttribute } from "./lib/tenant.js";
import { syncThemeAttribute } from "./lib/tenantFlags.js";
import { applyThemePalette, bd, P } from "./lib/theme.js";
// tokens.css first: it defines the :root defaults every later sheet overrides.
import "./styles/tokens.css";
import "./styles/columns-layout.css";
import "./styles/tum-theme.css";
import "./styles/legacy-flat.css";

import { installUnloadTracker, isNavigationAbortNoise } from "./lib/clerkChunkNoise.js";
import { phPageview, schedulePostHogInit } from "./lib/posthog.js";
import { stripSensitiveParams } from "./lib/sensitiveParams.js";
import { captureError, scheduleSentryInit } from "./lib/sentry.js";
import { installStaleChunkReload, isReloadPending } from "./lib/staleChunkReload.js";

// Tenant-scoped theming hook. Tags <html data-tenant="…"> so per-tenant design
// systems can apply via CSS, and <html data-theme="…"> for the theme variant
// that tenant's student surface renders in (DESIGN.md): TUM gets the flat
// institutional Corporate Design (Helvetica, flat, square — styles/tum-theme.css),
// TU Delft gets "Cool mist" (DM Sans, soft radii, real shadows — tokens.css),
// every other tenant the neutral defaults. Each variant's webfonts load on
// demand here so no tenant pays for a font it does not render.
(function applyTenantChrome() {
  try {
    const slug = getActiveTenantSlug();
    // `tum-sandbox` (docs/archive/multi-semester-structure-plan.md §8) is a
    // clone of TUM used to QA multi-semester structures. It must render in
    // TUM's chrome — theme, title, corporate fonts, `lang` — or
    // sandbox QA judges the feature against a look no real tenant has.
    // tenantFlags.js's TUM_FAMILY does the same for the JS-side flag
    // fallbacks; this IIFE runs before that hydration, so it needs its own
    // check. The true slug stays available as `data-tenant-slug`.
    const themeSlug = slug === "tum-sandbox" ? "tum" : slug;
    document.documentElement.setAttribute("data-tenant", themeSlug);
    document.documentElement.setAttribute("data-tenant-slug", slug);
    // Bilingual EN/DE toggle (Phase 0): tag <html lang> for the current
    // locale so assistive tech / browser features (spellcheck, translate
    // prompts) match the rendered language. Scoped to "tum" only — the sole
    // tenant that can ever resolve to "de" (see hydrateTenantConfig's
    // resetLocaleToEnglish()) — so a stray `?lang=de` on a non-bilingual
    // tenant (e.g. tudelft) can never mistag <html lang>. getLocale() is the
    // same pre-hydration-optimistic + hydrateTenantConfig-hard-confirmed
    // value ChromeBar's toggle reads — see src/lib/i18n.js.
    document.documentElement.lang = themeSlug === "tum" ? getLocale() : "en";
    if (themeSlug === "tum") {
      // English/pre-hydration default. The German override (from
      // display_config.i18n.de.title, once seeded, else a hardcoded
      // "TUM MSc AE Studienplaner" fallback) can't live here: this IIFE runs
      // before the tenant fetch resolves, so display_config isn't available
      // yet. It's applied post-hydration instead, in tenantFlags.js's
      // hydrateTenantConfig() — see the comment there (Phase 3 of the
      // bilingual EN/DE toggle plan). That call happens before the
      // catalogueLoading gate lifts (useCatalogue.js), so there's no
      // English-title flash for `de`-locale sessions.
      document.title = "TUM MSc AE Study Planner";
      const meta = document.querySelector('meta[name="theme-color"]');
      if (meta) meta.content = "#072140";
    }
    // Theme variant (DESIGN.md): "mist" for a mist tenant's student surface and admin console.
    // Optimistic, from the URL — hydrateTenantConfig() hard-confirms it against
    // the tenant row's `softTheme` flag, exactly like `lang`/bilingualDe above.
    // Turning the flag off therefore costs one reverse flash (mist → default)
    // on the next load until the tenant fetch resolves; that is the accepted
    // trade for a first paint that is not the wrong background.
    const themeVariant = mistThemeVariant();
    if (themeVariant === "mist") {
      // setThemeVariantAttribute also paints the root background and the
      // phone's browser chrome, which the stylesheet cannot do until the CSS
      // bundle has parsed — that is what stops a white → mist flash on a cold
      // load. It puts both back on any route that is not mist, so neither can
      // follow the session onto a page that never asked for them.
      setThemeVariantAttribute("mist");
      applyThemePalette("mist");
      import("./styles/mistFonts.js").catch(() => {
        /* non-fatal: the system-ui fallback stack is close in metrics */
      });
    }
    if (themeVariant !== "mist" && (themeSlug === "tum" || themeSlug === "tudelft")) {
      // Self-hosted Arimo + IBM Plex Mono. This used to inject a
      // fonts.googleapis.com <link>, which production's CSP refused outright —
      // both corporate tenants had been rendering in the fallback stack ever
      // since. See src/styles/corporateFonts.js. TU Delft still needs these on
      // its non-mist routes (/legal, /owner) — see legacy-flat.css —
      // but not on the mist surfaces (student planner, admin), which are DM Sans.
      //
      // The dynamic import keeps the original property that non-corporate
      // tenants pay no font cost: Vite splits it into its own chunk, fetched
      // only on this branch, and off the critical path exactly like the
      // media="print" trick it replaces.
      import("./styles/corporateFonts.js").catch(() => {
        /* non-fatal: the fallback stack is metric-compatible */
      });
    }
  } catch (_e) {
    /* non-fatal: theming is progressive enhancement */
  }
})();

// The random device id the planner stored before sign-in became mandatory
// (2026-09-23). Nothing reads it any more and the privacy policy no longer
// describes it, so existing browsers drop it on their next visit.
storage.remove("aePlanner.anonId");

// Defer Sentry init until browser is idle — keeps the ~50KB @sentry/react
// chunk off the critical path so it doesn't compete with first paint.
// Errors raised before init are queued and flushed once Sentry loads.
scheduleSentryInit();

// A tab left open across a deploy asks for chunk names that no longer exist;
// reload once onto the new build instead of showing the crash screen.
installStaleChunkReload();
// Lets the crash reporters tell a Clerk chunk aborted by leaving the page
// from one that genuinely failed (see lib/clerkChunkNoise.js).
installUnloadTracker();

// Defer PostHog init similarly. Both are consent-gated (posthog.js checks
// aePlanner.consent.v2 before initing). Safe to schedule before consent is
// granted — schedulePostHogInit() fires on first interaction but initPostHog()
// is a no-op until the user clicks "Allow analytics" in CookieBanner.
schedulePostHogInit();

// Report a render crash, an uncaught exception, or an unhandled promise
// rejection to the events table so monitor-scan can aggregate client_crash
// events into a scope:'frontend' incident (which now flows into the same
// diagnose/autofix pipeline as other scopes — see admin/[action].js).
// Deliberately a raw fetch, NOT request() from lib/api.js: that helper
// throws on !ok and fires its own quality_api_error mirror, and crash
// reporting must never recurse or throw.
//
// Dedup is per distinct failure (route + message signature), not a single
// global fire, so several different broken buttons in one session are each
// reported once — but a hard session cap backstops a tight repeating-error
// loop (e.g. a timer callback throwing every tick) from flooding the
// endpoint, on top of analytics' own IP rate limit.
const _reportedCrashSignatures = new Set();
let _crashReportCount = 0;
const MAX_CLIENT_CRASH_REPORTS_PER_SESSION = 10;
function reportClientCrash(e, { source } = {}) {
  // A Clerk chunk the browser dropped because the page was leaving.
  if (isNavigationAbortNoise(e)) return;
  const message = String(e?.message || e).slice(0, 300);
  const route = window.location.pathname;
  const signature = `${route}|${message}`;
  if (_reportedCrashSignatures.has(signature)) return;
  if (_crashReportCount >= MAX_CLIENT_CRASH_REPORTS_PER_SESSION) return;
  _reportedCrashSignatures.add(signature);
  _crashReportCount++;
  // Skip localhost, mirroring lib/api.js's quality_api_error mirror.
  if (window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1") return;
  // Deliberately raw fetch (not lib/apiFetch.js): the crash reporter must not
  // depend on the API client, whose own error capture could re-enter here.
  try {
    fetch("/api/analytics", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        tenant: getActiveTenantSlug(),
        type: "client_crash",
        payload: { route, message, source: source || "unknown" },
      }),
    }).catch(() => {});
  } catch {}
}

// Neither ErrorBoundary (render errors only) nor lib/api.js's request()
// (failed fetches only) catches an exception thrown directly inside an
// event handler (e.g. a button's onClick) or an unhandled promise
// rejection — these global listeners close that gap.
window.addEventListener("error", (e) => {
  reportClientCrash(e.error || e.message, { source: "window.onerror" });
});
window.addEventListener("unhandledrejection", (e) => {
  reportClientCrash(e.reason, { source: "unhandledrejection" });
});

class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }
  static getDerivedStateFromError(e) {
    return { error: e };
  }
  componentDidCatch(e, info) {
    // The stale-chunk reload is already under way: not a bug worth reporting.
    if (isReloadPending()) return;
    console.error("[ErrorBoundary]", e, info);
    captureError(e, { componentStack: info?.componentStack });
    reportClientCrash(e, { source: "errorboundary" });
  }
  render() {
    if (this.state.error && isReloadPending()) return null;
    if (this.state.error) {
      return (
        <main
          id="main"
          style={{
            minHeight: "100vh",
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            fontFamily: "Inter,sans-serif",
            background: P.bg,
            gap: 16,
            padding: 32,
          }}
        >
          <div style={{ fontSize: 22, fontWeight: 700, color: P.navy }}>{t("Something went wrong.")}</div>
          <div style={{ fontSize: 13, color: P.text2, maxWidth: 400, textAlign: "center" }}>
            {String(this.state.error.message || this.state.error)}
          </div>
          <button
            type="button"
            onClick={() => {
              storage.clearExcept();
              window.location.reload();
            }}
            style={{
              marginTop: 8,
              padding: "10px 28px",
              background: P.navy,
              color: "#fff",
              border: "none",
              borderRadius: 6,
              fontSize: 14,
              fontWeight: 600,
              cursor: "pointer",
              fontFamily: "inherit",
            }}
          >
            {t("Clear cache & reload")}
          </button>
        </main>
      );
    }
    return this.props.children;
  }
}

import { ClerkProvider, SignedIn } from "@clerk/clerk-react";
import ReactDOM from "react-dom/client";
import { BrowserRouter, Route, Routes, useLocation } from "react-router-dom";
import { adminRoutes } from "./adminRoutes.jsx";
import CookieBanner from "./components/CookieBanner.jsx";
import { DisclaimerFooter } from "./components/UnofficialDisclaimer.jsx";
import { AdminGuard, OwnerGuard, SignInGuard } from "./routeGuards.jsx";

// The planner is lazy too (06-spec S-07): the entry chunk no longer carries
// App.jsx and its catalogue/validation graph, so a route that is not the
// planner (the study guide, /legal, the join page) loads only what it renders.
const App = lazy(() => import("./App.jsx"));
const Admin = lazy(() => import("./pages/Admin.jsx"));
const Owner = lazy(() => import("./pages/Owner.jsx"));
const AdminCurriculum = lazy(() => import("./pages/AdminCurriculum.jsx"));
const AdminPlans = lazy(() => import("./pages/AdminPlans.jsx"));
const AdminPlanDetail = lazy(() => import("./pages/AdminPlanDetail.jsx"));
const AdminCoursesCatalog = lazy(() => import("./pages/AdminCoursesCatalog.jsx"));
const AdminTimetable = lazy(() => import("./pages/AdminTimetable.jsx"));
const AdminIntegrations = lazy(() => import("./pages/AdminIntegrations.jsx"));
const AdminUsers = lazy(() => import("./pages/AdminUsers.jsx"));
const AdminCohort = lazy(() => import("./pages/AdminCohort.jsx"));
const AdminAtRisk = lazy(() => import("./pages/AdminAtRisk.jsx"));
const AdminActivity = lazy(() => import("./pages/AdminActivity.jsx"));
const AdminHealth = lazy(() => import("./pages/AdminHealth.jsx"));
const AdminReport = lazy(() => import("./pages/AdminReport.jsx"));
const ADMIN_PAGES = {
  Admin,
  AdminCurriculum,
  AdminPlans,
  AdminPlanDetail,
  AdminCoursesCatalog,
  AdminTimetable,
  AdminIntegrations,
  AdminUsers,
  AdminCohort,
  AdminAtRisk,
  AdminActivity,
  AdminHealth,
  AdminReport,
};
const Coordinator = lazy(() => import("./pages/Coordinator.jsx"));
const Legal = lazy(() => import("./pages/Legal.jsx"));
const Security = lazy(() => import("./pages/Security.jsx"));
const Changelog = lazy(() => import("./pages/Changelog.jsx"));
const NotFound = lazy(() => import("./pages/NotFound.jsx"));
// ID-account join page (docs/plans/2026-09-23-pseudonymous-pilot-accounts.md S6).
// Lazy: only a pilot student ever loads it.
const PseudonymousJoin = lazy(() => import("./pages/PseudonymousJoin.jsx"));
// University login (docs/plans/2026-10-04-university-login-spec.md §9): the
// login page and the page the IdP's answer lands on. Both outside every
// SignInGuard, both inert until a provider row is live (the API 404s).
const UniversityLogin = lazy(() => import("./pages/UniversityLogin.jsx"));
const SsoComplete = lazy(() => import("./pages/SsoComplete.jsx"));
// LTI 1.3 launch landing (docs/integrations/03-spec.md §I5.4): outside every
// SignInGuard, inert until a platform row is live (the API 404s).
const LtiComplete = lazy(() => import("./pages/LtiComplete.jsx"));
// Private study guide (docs/studyguide/06-spec.md §4.1). Its own chunk: the
// planner never loads it, and it never loads the planner.
const Studyguide = lazy(() => import("./pages/Studyguide.jsx"));

const CLERK_KEY = CLERK_PUBLISHABLE_KEY;

// SignInGuard and AdminGuard/OwnerGuard live in ./routeGuards.jsx —
// extracted so they're importable/testable without pulling in this file's
// unconditional ReactDOM.createRoot(...).render(...) at the bottom.

// Fire a PostHog $pageview on every SPA route change.
// The current page_view in App.jsx only fires once on mount — this covers
// all subsequent client-side navigations (admin pages, coordinator, legal, etc.).
function RoutePageview() {
  const location = useLocation();
  // One $pageview per route (pathname) change only. Depending on the whole
  // `location` object also re-fired on every ?search change — after the
  // wizard URL work (?step=, ?track=, ?profile=) every in-wizard navigation
  // was double-counting a pageview. location.search stays in the payload so
  // $current_url is accurate; it's just not a re-fire trigger.
  // Theme variant is route-scoped (DESIGN.md): a student who navigates from
  // /tudelft to /owner, /legal or /admin/tudelft inside the same SPA session
  // must shed the mist attribute the first paint set, and get it back on the
  // way home. This component already owns "the pathname changed".
  //
  // Deliberately in the render body, not an effect. The palette it swaps is a
  // mutable module singleton that components read as inline style values at
  // render time — an effect runs AFTER the destination has painted, so the
  // destination's first frame would carry the departing route's inks with no
  // re-render scheduled to correct them. RoutePageview renders above <Routes>,
  // so doing it here puts the palette right before anything reads it. Safe to
  // repeat: syncThemeAttribute is idempotent and touches no React state.
  syncThemeAttribute();
  // biome-ignore lint/correctness/useExhaustiveDependencies: search must stay out of the pageview trigger — see comment above
  React.useEffect(() => {
    phPageview(location.pathname + stripSensitiveParams(location.search));
  }, [location.pathname]);
  return null;
}

function AppRouter() {
  return (
    <BrowserRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      {/* The cookie banner lives outside the route ErrorBoundary so a crashed
          page component cannot unmount it or wipe the consent decision. */}
      <RoutePageview />
      {/* W6 part 1 (2026-09-22): <FirstRunDisclaimer/> used to mount here, a
          full-screen z-9999 overlay on the first signed-in visit, stacked on
          top of the landing hero's own disclaimer box. The wording and its
          one-time acknowledge control now live in that box
          (<HeroDisclaimer/>, rendered by App.jsx's step-0 hero). Every route
          still carries <DisclaimerFooter/> below. */}
      {/* Consent is asked as soon as a student is signed in — mounting IS the
          trigger now (see CookieBanner.jsx). The no-Clerk branch keeps the dialog
          reachable in local dev, where VITE_CLERK_PUBLISHABLE_KEY is unset and
          <SignedIn> would never render. */}
      {CLERK_KEY ? (
        <SignedIn>
          <CookieBanner />
        </SignedIn>
      ) : (
        <CookieBanner />
      )}
      <ErrorBoundary>
        <Suspense
          fallback={<div style={{ padding: 32, fontFamily: "Inter,sans-serif", color: P.slate2 }}>{t("Loading…")}</div>}
        >
          <Routes>
            <Route path="/coordinator/:slug" element={<Coordinator />} />
            <Route path="/admin" element={<NotFound />} />
            {/* Section routes + legacy-URL redirects: ./adminRoutes.jsx. */}
            <Route element={<AdminGuard />}>{adminRoutes(ADMIN_PAGES)}</Route>
            {/* Outside every SignInGuard: a signed-out pilot student lands here. The
                static "join" segment outranks /:tenant/* below. */}
            <Route path="/:slug/join" element={<PseudonymousJoin />} />
            <Route path="/:slug/login" element={<UniversityLogin />} />
            <Route path="/:slug/sso/complete" element={<SsoComplete />} />
            <Route path="/:slug/lti/complete" element={<LtiComplete />} />
            <Route path="/legal" element={<Legal />} />
            <Route path="/privacy" element={<Legal />} />
            <Route path="/security" element={<Security />} />
            <Route path="/changelog" element={<Changelog />} />
            {/* Client gate (OwnerGuard, ./routeGuards.jsx) is UX-only — it asks
                api/owner/overview and redirects a non-owner before <Owner/> ever
                mounts, so no owner chrome renders for them, but
                api/owner/[action].js's PLATFORM_OWNER_EMAILS allowlist +
                verified-email check remains the sole authority. Reachable by
                direct URL only; intentionally not linked from any nav. */}
            <Route element={<OwnerGuard />}>
              <Route path="/owner" element={<Owner />} />
            </Route>
            <Route element={<SignInGuard />}>
              <Route path="/" element={<App />} />
              {/* Private-first: the guide sits behind the same guard as the planner.
                  The static "guide" segment outranks the /:tenant/* splat, and
                  /coordinator/:slug and /:slug/join still outrank this route. */}
              <Route path="/:tenant/guide/*" element={<Studyguide />} />
              <Route path="/:tenant/*" element={<App />} />
            </Route>
            <Route path="*" element={<NotFound />} />
          </Routes>
          <RoutedDisclaimerFooter />
        </Suspense>
      </ErrorBoundary>
    </BrowserRouter>
  );
}

function RoutedDisclaimerFooter() {
  const { pathname } = useLocation();
  return <DisclaimerFooter pathname={pathname} />;
}

const routerTree = <AppRouter />;

// Bilingual EN/DE toggle Phase 3: Clerk's sign-in/sign-up widgets (used by
// AdminGuard/SignInGuard above) render English-only chrome ("Sign in",
// "Continue", password-strength copy, etc.) regardless of getLocale(). Clerk
// supports localizing that chrome via `localization={deDE}` from the
// first-party `@clerk/localizations` package — but that package is NOT
// currently installed (`node_modules/@clerk/localizations` absent, and it's
// not in package.json's @clerk/clerk-react@^5.15.0 dependency tree either;
// confirmed by inspection, not just package.json). Wiring
// `import { deDE } from "@clerk/localizations"` without the package present
// would break the build for every tenant, not just TUM, so this is
// deliberately left unwired rather than guessed at.
//
// Manual follow-up to unblock: `npm install @clerk/localizations`, then pass
// `localization={getLocale() === "de" ? deDE : undefined}` to the
// <ClerkProvider> below (student-facing auth screens only touch tudelft too,
// so gate strictly on getLocale(), not on tenant slug).
// Clerk's hosted sign-in card is the first screen a TU Delft student sees, so
// under Cool mist it carries the tenant's own type, brand colour and radius
// rather than Clerk's defaults. Read once at module scope, after the theming
// IIFE above has already applied the variant's palette and font stack.
// `undefined` for every other tenant: TUM's sign-in screen must stay
// byte-identical this pass, and P.cyan is still the pre-hydration default here
// (applyBranding() runs later, in useCatalogue), so passing it would paint
// TUM's card in TU Delft's cyan.
const clerkAppearance =
  mistThemeVariant() === "mist"
    ? { variables: { colorPrimary: P.cyan, fontFamily: bd, borderRadius: "10px" } }
    : undefined;

ReactDOM.createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <ErrorBoundary>
      {CLERK_KEY ? (
        <ClerkProvider publishableKey={CLERK_KEY} afterSignOutUrl="/" appearance={clerkAppearance}>
          {routerTree}
        </ClerkProvider>
      ) : (
        routerTree
      )}
    </ErrorBoundary>
  </React.StrictMode>
);

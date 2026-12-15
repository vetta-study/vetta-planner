// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

// Route guards for /admin/:slug and /owner. Extracted out of main.jsx so they
// can be unit-tested in isolation: main.jsx unconditionally calls
// ReactDOM.createRoot(document.getElementById("root")).render(...) at import
// time, which makes importing main.jsx itself unsafe outside the real app
// shell (there's no #root element in a test DOM).
//
// Role is never read from a client-visible claim (there isn't one — no
// publicMetadata, no JWT role claim). The server is the sole source of
// truth, so these guards ask it directly, via the same endpoints
// Admin.jsx/Owner.jsx already call for their own data, rather than inventing
// a new signal:
//   - admin: api/admin/[action].js's requireAdmin() — a tenant `memberships`
//     row with role==="admin" for this slug, or the PLATFORM_OWNER_EMAILS
//     bypass (both DB-backed, resolved server-side only).
//   - owner: api/_lib/ownerAuth.js's requireOwner() — a Clerk-VERIFIED email
//     on the PLATFORM_OWNER_EMAILS allowlist. Deliberately NOT a DB role, so
//     it can never be granted via any tenant's admin UI.
// A signed-in-but-wrong-role user is redirected before the Outlet ever
// mounts, so no admin/owner chrome renders for them at all — only a brief
// "Loading…" while the check is in flight.
import { RedirectToSignIn, useAuth, useUser } from "@clerk/clerk-react";
import React from "react";
import { Navigate, Outlet, useLocation, useParams } from "react-router-dom";
import { AdminAccessContext } from "./hooks/useAdminAccess.js";
import { apiFetch } from "./lib/apiFetch.js";
import { CLERK_PUBLISHABLE_KEY } from "./lib/env.js";
import { t } from "./lib/i18n.js";
import { claimStoredPlanner } from "./lib/plannerStorage.js";
import { isPseudonymousEmail, isPseudonymousSlug } from "./lib/pseudonymous.js";
import { isEphemeralSessionOver, signOutIdAccount } from "./lib/pseudonymousSession.js";
import { isPublicPlannerSlug, setPublicVisitor } from "./lib/publicPlanner.js";
import { isSsoSlug } from "./lib/sso.js";
import { safeNext } from "./lib/studyguide/safeNext.js";
import { getActiveTenantSlug } from "./lib/tenant.js";
import { P } from "./lib/theme.js";

const CLERK_KEY = CLERK_PUBLISHABLE_KEY;

function Loading() {
  return (
    <main id="main" style={{ padding: 32, fontFamily: "Inter,sans-serif", color: P.slate2 }}>
      {t("Loading…")}
    </main>
  );
}

// Sign-in-required guard for the planner routes (`/`, `/:tenant/*`,
// `/:slug/timetable`). Moved here from main.jsx so it can be tested.
//
// Makes NO network call on any path. Signed out on a slug listed in
// SSO_SLUGS (src/lib/sso.js, empty until a university login goes live) →
// /<slug>/login; on a slug listed in PSEUDONYMOUS_SLUGS → the ID-account join
// page; on a PUBLIC_PLANNER_SLUGS planner path → the planner itself, signed out
// (and local-only for a signed-in normal account too);
// every other signed-out visitor → Clerk sign-in, exactly as before. Signed in → always the Outlet: a wrong-tenant mismatch
// is the server's call (the pseudonymous_tenant 403, rendered by App), never
// this list's, which can go stale.
export function SignInGuard() {
  if (!CLERK_KEY) {
    return (
      <main id="main" style={{ padding: 32, fontFamily: "Inter,sans-serif", color: P.slate2 }}>
        {t("Sign-in required: set VITE_CLERK_PUBLISHABLE_KEY in .env.local.")}
      </main>
    );
  }
  return <SignInGate />;
}

function isGuidePath(pathname, slug) {
  const prefix = `/${slug}/guide`;
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

function SignInGate() {
  const { isSignedIn, isLoaded } = useAuth();
  const { user } = useUser();
  const location = useLocation();
  const slug = getActiveTenantSlug();
  // Only an ID account can be ephemeral; a normal account never reads storage here.
  const endSession =
    isLoaded &&
    isSignedIn &&
    isPseudonymousEmail(user?.primaryEmailAddress?.emailAddress) &&
    isEphemeralSessionOver(slug);

  React.useEffect(() => {
    // "Keep me signed in" was unticked and the browser has restarted since.
    if (endSession) signOutIdAccount(`/${slug}/join`);
  }, [endSession, slug]);

  if (!isLoaded || endSession) return <Loading />;
  if (!isSignedIn) {
    // Public planner (src/lib/publicPlanner.js): opens signed out and keeps the
    // plan in this browser only. The study guide stays private. The blob is
    // stamped "public" so a later sign-in on this device treats it as foreign
    // and wipes it, instead of adopting a stranger's plan.
    if (isPublicPlannerSlug(slug) && !isGuidePath(location.pathname, slug)) {
      setPublicVisitor(true);
      claimStoredPlanner("public");
      return <Outlet key="public" />;
    }
    // University login (spec §9): a slug on SSO_SLUGS (empty until a go-live)
    // goes to its own login page first; the join page is one link away there.
    const page = isSsoSlug(slug) ? "login" : isPseudonymousSlug(slug) ? "join" : null;
    if (!page) return <RedirectToSignIn />;
    // A study-guide link carries its destination through the join page
    // (06-spec S-15). safeNext only passes this tenant's /guide paths, so a
    // planner URL gets no `next` and lands on the join page exactly as before.
    const next = safeNext(location.pathname + location.search, slug);
    return <Navigate to={`/${slug}/${page}${next ? `?next=${encodeURIComponent(next)}` : ""}`} replace />;
  }
  // Before the planner reads a byte of local state: a plan another account left
  // on this device is wiped, never shown. Idempotent, so safe on every render.
  // The key remounts the planner if Clerk ever switches accounts in place.
  // useAuth and useUser are separate hooks: never mount the planner before
  // the user (and so the check) is there.
  if (!user?.id) return <Loading />;
  // A normal account on a public planner gets the demo too, local-only: the
  // server would refuse it (ID-account tenant, pseudonymous_tenant 403) and App
  // would show the "uses ID accounts" notice instead of the planner. An ID
  // account keeps the normal signed-in path.
  setPublicVisitor(
    isPublicPlannerSlug(slug) &&
      !isGuidePath(location.pathname, slug) &&
      !isPseudonymousEmail(user.primaryEmailAddress?.emailAddress)
  );
  claimStoredPlanner(user.id);
  return <Outlet key={user.id} />;
}

// Shared "ask the server, then gate the Outlet" state machine. `check` does
// the actual fetch and resolves true (allowed) / false (denied); network or
// auth failures resolve to denied — an unavailable check must never fall
// open. `redirectTo` is where a denied user lands.
function useRoleGate(check, deps) {
  const { isSignedIn, isLoaded } = useAuth();
  const [status, setStatus] = React.useState("checking"); // "checking" | "allowed" | "denied"

  // biome-ignore lint/correctness/useExhaustiveDependencies: `check` and `deps` are the caller-supplied dependency list, spread deliberately below.
  React.useEffect(() => {
    if (!isLoaded || !isSignedIn) return;
    let cancelled = false;
    setStatus("checking");
    check()
      .then((allowed) => {
        if (!cancelled) setStatus(allowed ? "allowed" : "denied");
      })
      .catch(() => {
        if (!cancelled) setStatus("denied");
      });
    return () => {
      cancelled = true;
    };
  }, [isLoaded, isSignedIn, ...deps]);

  return { isLoaded, isSignedIn, status };
}

export function AdminGuard() {
  if (!CLERK_KEY) {
    return (
      <main id="main" style={{ padding: 32, fontFamily: "Inter,sans-serif", color: P.slate2 }}>
        Admin requires VITE_CLERK_PUBLISHABLE_KEY in .env.local.
      </main>
    );
  }
  const { getToken } = useAuth();
  const { slug } = useParams();

  const [isOwner, setIsOwner] = React.useState(false);

  const check = React.useCallback(async () => {
    // HTTP or network failure rejects into useRoleGate's .catch → denied.
    const me = await apiFetch(`/api/admin/whoami?tenant=${encodeURIComponent(slug)}`, { getToken });
    setIsOwner(me?.isOwner === true);
    return true;
  }, [getToken, slug]);

  const { isLoaded, isSignedIn, status } = useRoleGate(check, [check]);

  if (!isLoaded) return <Loading />;
  if (!isSignedIn) return <RedirectToSignIn />;
  // Security register OPEN-12: `slug` is a raw URL path segment. A crafted
  // value like "\evil.example" is treated by react-router's <Navigate> (and
  // by the browser after it) as protocol-relative, sending an already
  // signed-in admin off-site. Only ever bounce to a same-shape tenant slug
  // (matches src/lib/tenant.js's own [a-z0-9-]+ pattern); anything else goes
  // to a fixed, safe fallback instead of being interpolated.
  if (status === "denied") return <Navigate to={/^[a-z0-9-]+$/.test(slug || "") ? `/${slug}` : "/"} replace />;
  if (status !== "allowed") return <Loading />;
  return (
    <AdminAccessContext.Provider value={{ isOwner }}>
      <Outlet />
    </AdminAccessContext.Provider>
  );
}

export function OwnerGuard() {
  if (!CLERK_KEY) {
    return (
      <main id="main" style={{ padding: 32, fontFamily: "Inter,sans-serif", color: P.slate2 }}>
        {t("Sign-in required: set VITE_CLERK_PUBLISHABLE_KEY in .env.local.")}
      </main>
    );
  }
  const { getToken } = useAuth();

  const check = React.useCallback(async () => {
    // HTTP or network failure rejects into useRoleGate's .catch → denied.
    await apiFetch("/api/owner/overview", { getToken });
    return true;
  }, [getToken]);

  const { isLoaded, isSignedIn, status } = useRoleGate(check, [check]);

  if (!isLoaded) return <Loading />;
  if (!isSignedIn) return <RedirectToSignIn />;
  if (status === "denied") return <Navigate to="/" replace />;
  if (status !== "allowed") return <Loading />;
  return <Outlet />;
}

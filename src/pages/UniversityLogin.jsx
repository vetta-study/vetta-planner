// /<slug>/login — sign in with the university account
// (docs/plans/2026-10-04-university-login-spec.md §9, stage S1).
//
// Lazy-loaded from main.jsx, outside every SignInGuard. Reached by a signed-out
// visitor on a slug in SSO_SLUGS (src/lib/sso.js — empty until a go-live) or by
// direct URL. The server is the only authority: /api/sso/providers lists only
// usable providers and /api/sso/start 404s for anything else, so with no live
// provider this page shows "not available" plus the unchanged email sign-in.
//
// Each provider button is a plain link to /api/sso/start — a GET navigation,
// never a <form>, so the CSP's form-action 'self' never meets a cross-origin
// redirect (spec §8.2, §10.2). Talks to the API with plain fetch (no analytics),
// like PseudonymousJoin.jsx.
//
// The tenant is named, not pictured: no tenant logo exists in config, and a
// logo keyed on _isTUM would add a tenant branch (tests/tenant-coupling-guard).
// A logo needs a display_config key first (/tenant-config-key-change).

import { useAuth } from "@clerk/clerk-react";
import React from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { primaryLinkStyle, SsoCard, textLinkStyle } from "../components/SsoCard.jsx";
import { CLERK_PUBLISHABLE_KEY } from "../lib/env.js";
import { getLocale, t } from "../lib/i18n.js";
import { isPseudonymousSlug } from "../lib/pseudonymous.js";
import { providerDisplayName, ssoStartUrl } from "../lib/sso.js";
import { safeNext } from "../lib/studyguide/safeNext.js";
import { P } from "../lib/theme.js";

const FETCH_TIMEOUT_MS = 4000;

async function fetchJson(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) return { status: res.status, data: null };
    return { status: res.status, data: await res.json() };
  } catch {
    return { status: 0, data: null };
  } finally {
    clearTimeout(timer);
  }
}

export default function UniversityLogin() {
  if (!CLERK_PUBLISHABLE_KEY) {
    return (
      <main id="main" style={{ padding: 32, fontFamily: "Inter,sans-serif", color: P.slate2 }}>
        {t("Sign-in required: set VITE_CLERK_PUBLISHABLE_KEY in .env.local.")}
      </main>
    );
  }
  return <LoginPage />;
}

function LoginPage() {
  const { slug: rawSlug } = useParams();
  const slug = /^[a-z0-9-]+$/.test(rawSlug || "") ? rawSlug : "";
  const navigate = useNavigate();
  const { isLoaded, isSignedIn } = useAuth();
  const [searchParams] = useSearchParams();
  const next = safeNext(searchParams.get("next"), slug);
  const [providers, setProviders] = React.useState(null); // null = loading
  const [programme, setProgramme] = React.useState("");

  // Already signed in: nothing to do here.
  React.useEffect(() => {
    if (isLoaded && isSignedIn && slug) navigate(next ?? `/${slug}`, { replace: true });
  }, [isLoaded, isSignedIn, slug, next, navigate]);

  React.useEffect(() => {
    if (!slug) return setProviders([]);
    let cancelled = false;
    (async () => {
      const [list, tenant] = await Promise.all([
        fetchJson(`/api/sso/providers?tenant=${encodeURIComponent(slug)}`),
        fetchJson(`/api/tenants?slug=${encodeURIComponent(slug)}`),
      ]);
      if (cancelled) return;
      setProviders(Array.isArray(list.data) ? list.data.filter((p) => p && typeof p.slug === "string") : []);
      if (typeof tenant.data?.name === "string") setProgramme(tenant.data.name);
    })();
    return () => {
      cancelled = true;
    };
  }, [slug]);

  const locale = getLocale();

  return (
    <SsoCard>
      <header>
        {programme && <p style={{ fontSize: 14, color: P.text2, margin: "0 0 4px" }}>{programme}</p>}
        <h1 style={{ fontSize: 24, fontWeight: 700, color: P.ink, margin: 0, lineHeight: 1.2 }}>
          {t("Sign in with your university account")}
        </h1>
      </header>

      {providers === null ? (
        <p role="status" style={{ color: P.text2, fontSize: 15, margin: 0 }}>
          {t("Loading…")}
        </p>
      ) : providers.length === 0 ? (
        <p role="status" style={{ color: P.text2, fontSize: 15, margin: 0, lineHeight: 1.5 }}>
          {t("University sign-in is not available for this programme.")}
        </p>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          {providers.map((p) => (
            <a key={p.slug} href={ssoStartUrl(slug, p.slug, next)} style={primaryLinkStyle}>
              {t("Sign in with {provider}", { provider: providerDisplayName(p.label, locale) || p.slug })}
            </a>
          ))}
        </div>
      )}

      <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-start" }}>
        <button type="button" style={textLinkStyle} onClick={() => window.Clerk?.openSignIn?.()}>
          {t("Sign in with email instead")}
        </button>
        {slug && isPseudonymousSlug(slug) && (
          <a href={`/${slug}/join`} style={textLinkStyle}>
            {t("Use your personal key")}
          </a>
        )}
      </div>

      {providers?.length > 0 && (
        <p style={{ fontSize: 13, color: P.text3, margin: 0, lineHeight: 1.5 }}>
          {t(
            "Signing out of Vetta does not sign you out of your university account. Close the browser to end that session."
          )}
        </p>
      )}
    </SsoCard>
  );
}

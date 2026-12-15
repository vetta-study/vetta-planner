// The guide's tenant boot (06-spec §4.2 Studyguide): GET /api/tenants?slug
// (the same public endpoint useCatalogue reads), then hydrate the tenant
// flags and branding BEFORE any guide component renders, because those read
// the live bindings in tenantFlags.js / theme.js at render time.
//
// status: "loading" | "ready" | "missing" (unknown slug or flag off) | "error"

import { useCallback, useEffect, useState } from "react";
import { apiFetch, HTTPError } from "../../lib/apiFetch.js";
import { hydrateTenantConfig } from "../../lib/tenantFlags.js";
import { applyBranding, P } from "../../lib/theme.js";

function isGuideEnabled(tenant) {
  return tenant?.featureFlags?.studyguide === true;
}

function applyTenant(tenant) {
  hydrateTenantConfig(tenant);
  if (tenant.branding) applyBranding(tenant.branding);
  // Same bridge as useCatalogue: the focus ring and glow read var(--brand).
  if (typeof document !== "undefined") document.documentElement.style.setProperty("--brand", P.cyan);
}

export function useGuideTenant(slug) {
  const [state, setState] = useState({ status: "loading", tenant: null });
  const [attempt, setAttempt] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` is the retry trigger, not read in the body
  useEffect(() => {
    let alive = true;
    if (!slug) {
      setState({ status: "missing", tenant: null });
      return undefined;
    }
    setState({ status: "loading", tenant: null });
    apiFetch(`/api/tenants?slug=${encodeURIComponent(slug)}`)
      .then((tenant) => {
        if (!alive) return;
        if (!isGuideEnabled(tenant)) return setState({ status: "missing", tenant: null });
        applyTenant(tenant);
        setState({ status: "ready", tenant });
      })
      .catch((err) => {
        if (!alive) return;
        const missing = err instanceof HTTPError && err.status === 404;
        setState({ status: missing ? "missing" : "error", tenant: null });
      });
    return () => {
      alive = false;
    };
  }, [slug, attempt]);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return { ...state, retry };
}

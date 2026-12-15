// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.
//
// Tenant config for the ADMIN console.
//
// The student app hydrates src/lib/tenantFlags.js from /api/tenants on boot
// (useCatalogue.js). Admin pages never run that boot path, so until now every
// admin-side tenant check fell back to tenantFlags' pre-hydration defaults,
// which are keyed off the URL slug (`_isTUM`) rather than off the tenant row —
// a DB feature-flag override was silently ignored inside /admin.
//
// This hook closes that gap WITHOUT calling hydrateTenantConfig(): that
// function reassigns module-global bindings the student surface reads (locale,
// document.title, qN, category minimums), and an admin page has no business
// mutating them. It just fetches the row and hands the caller its
// featureFlags/rulesConfig/displayConfig, with the URL-derived defaults as the
// pre-fetch value so the first paint is already correct in the common case.

import { useEffect, useState } from "react";
import { apiFetch } from "../lib/apiFetch.js";
import { _hideSubmit as HIDE_SUBMIT_DEFAULT } from "../lib/tenantFlags.js";

// Module-level cache: the admin shell mounts on every page, and the tenant row
// is small and effectively static across a session. One fetch per slug.
const cache = new Map();

export function useAdminTenant(slug) {
  const [tenant, setTenant] = useState(() => cache.get(slug) || null);

  useEffect(() => {
    if (!slug) return;
    const cached = cache.get(slug);
    if (cached) {
      setTenant(cached);
      return;
    }
    let cancelled = false;
    apiFetch(`/api/tenants?slug=${encodeURIComponent(slug)}`)
      .then((data) => {
        if (!data) return;
        cache.set(slug, data);
        if (!cancelled) setTenant(data);
      })
      // A failed tenant fetch must never break the admin console — the
      // URL-derived defaults below stay in force.
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [slug]);

  const featureFlags = tenant?.featureFlags || {};
  const rulesConfig = tenant?.rulesConfig || {};
  const displayConfig = tenant?.displayConfig || {};

  return {
    tenant,
    featureFlags,
    rulesConfig,
    displayConfig,
    // Whether this tenant runs the submit-for-review workflow at all. When it
    // does not, the whole admin review surface (submissions queue, decisions,
    // advisor replies) is dead weight and is hidden — see AdminShell's nav.
    hideSubmit: featureFlags.hideSubmit ?? HIDE_SUBMIT_DEFAULT,
    // Autumn/spring intake kill switch. Admin routes deliberately never call
    // hydrateTenantConfig(), so tenantFlags' module-level getIntakeConfig()
    // reads a value nothing ever sets and is always false there — which left
    // the whole coordinator intake-correction path unreachable from the UI.
    intakeEnabled: featureFlags.intakeChoice === true,
    // Term display labels ("WS (Sem 1)" …), 1-indexed by term number.
    termLabel: (n) => displayConfig.termScheme?.labels?.[n - 1] || `${rulesConfig.quarterLabel || "Q"}${n}`,
    // What this institution calls the grouping a plan belongs to. A tenant that
    // organises its electives into module *columns* (rules_config.moduleColumns —
    // TUM) never runs the track/profile onboarding step, so "track" is a word its
    // advisors don't use; the admin console must speak the department's own term.
    // Config-driven, not a slug check, so a new column-based tenant inherits it.
    trackWord: rulesConfig.moduleColumns?.length ? "column" : "track",
    // True once the real row has landed; lets callers avoid flashing a section
    // that config might turn off.
    ready: !!tenant,
  };
}

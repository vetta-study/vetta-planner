// Catalogue + tenant-config hydration hook.
// Owns the loading/ready/error gate + tenantName state and the one-shot mount
// effect that fetches /api/courses + /api/tenants, swaps in the live catalogue
// and tracks, applies branding, and reassigns tenantFlags.js's exported flags
// from the real DB row before the loading gate lifts.
//
// The live course catalogue (C) and tracks (TRACKS) are module-level vars in
// App.jsx that getComp/mkPlan and the render read directly — a hook can't own
// them without changing every reader. So they stay in App and this hook writes
// them back through injected applyCourses/applyTracks closures (same DI spirit
// as usePlanAI: the hook never re-derives App-owned state).

import { useEffect, useState } from "react";
import { apiFetch, getClerkToken, HTTPError } from "../lib/apiFetch.js";
import { getActiveTenantSlug } from "../lib/tenant.js";
import { hydrateTenantConfig } from "../lib/tenantFlags.js";
import { applyBranding, P } from "../lib/theme.js";

export function useCatalogue({ applyCourses, applyTracks }) {
  // Trigger re-render when the tenant catalogue loads.
  var [catalogueReady, setCatalogueReady] = useState(false);
  var [catalogueLoading, setCatalogueLoading] = useState(true);
  var [catalogueError, setCatalogueError] = useState(false);
  var [tenantName, setTenantName] = useState("");

  // biome-ignore lint/correctness/useExhaustiveDependencies: mount-once catalogue fetch; applyCourses/applyTracks are stable module-var writers, by design
  useEffect(() => {
    var slug = getActiveTenantSlug();
    setCatalogueError(false);
    // HTTP errors map to null (missing data path below); network errors still
    // reject into the outer .catch — same split raw fetch's `r.ok ? … : null` had.
    var asNullOnHttpError = (err) => {
      if (err instanceof HTTPError) return null;
      throw err;
    };
    Promise.all([
      // Members-only since 06-spec S-06: App renders behind SignInGuard, so a
      // Clerk session exists. A 401/403 lands in the retry state below like
      // any other HTTP error, never as a blank app.
      apiFetch(`/api/courses?tenant=${encodeURIComponent(slug)}`, { getToken: getClerkToken }).catch(asNullOnHttpError),
      apiFetch(`/api/tenants?slug=${encodeURIComponent(slug)}`).catch(asNullOnHttpError),
    ])
      .then((results) => {
        var coursesData = results[0];
        var tenantData = results[1];
        var gotCourses = coursesData?.courses && coursesData.courses.length > 0;
        var gotTracks = tenantData?.tracks;
        if (!gotCourses || !gotTracks) {
          // No tenant falls through to the static src/data catalogue/tracks
          // below — surface a retry state instead (#125).
          //
          // This is the door that actually gets used. The two apiFetch calls
          // above swallow HTTP errors into `null` via asNullOnHttpError, so a
          // 429 from the /api/courses rate limit, or any 5xx, arrives HERE
          // rather than in the .catch() below. TU Delft used to be exempt,
          // which meant a rate-limited student silently got the stale seed
          // bundle: applyCourses never runs (it is guarded on gotCourses), so
          // `C` stays the src/data import, and setCatalogueReady(true) at the
          // end of this block renders it as though it were live.
          setCatalogueError(true);
          return;
        }
        // Reassign tenantFlags.js's exported flags from the real DB row —
        // including the bilingual locale hard-confirm/reset — BEFORE
        // applyCourses/applyTracks run. Those closures localize via
        // src/lib/i18n.js's localizeEntity(), which reads the module-level
        // locale; running them first would bake German content into the
        // module-level C/TRACKS vars from a stale ?lang=de/localStorage
        // value even when the tenant's real bilingualDe flag is off (the
        // locale reset happening AFTER localization is a no-op for data
        // already baked in — App.jsx never re-localizes once these run).
        // Render is gated behind catalogueLoading below, so this still
        // always completes before the first meaningful paint.
        if (tenantData) hydrateTenantConfig(tenantData);
        // Update module-level vars so getComp/mkPlan pick up live data.
        if (gotCourses) applyCourses(coursesData.courses);
        if (gotTracks) applyTracks(tenantData.tracks);
        if (tenantData?.name) setTenantName(tenantData.name);
        if (tenantData?.branding) applyBranding(tenantData.branding);
        // Bridge the resolved brand colour into CSS. src/styles/tokens.css
        // derives the focus ring and the mist primary-button glow from
        // var(--brand), so rules that have no inline-style equivalent still
        // follow the tenant palette instead of forking a second source of
        // truth. Kept here rather than inside applyBranding() so theme.js
        // stays DOM-free (a Node script imports it).
        if (typeof document !== "undefined" && document.documentElement) {
          document.documentElement.style.setProperty("--brand", P.cyan);
        }
        setCatalogueReady(true);
      })
      // Every tenant fails the same way (#125). TU Delft used to be the
      // exception: a failed /api/courses left it rendering from the static
      // src/data/courses.js bundle with no indication anything was wrong.
      // That bundle is the hand-maintained SEED for the database, and
      // migrations 0028 and 0031-0034 have edited the live rows since, so it
      // had drifted on 8 courses' prereqs (AE4ASM109 lost both of its), 14
      // courses' type (AE4ASM001/AE4ASM004 are core, it said elective), 15
      // names (ME46007 is Microfluidics and Lab-on-Chip, it said Measurement
      // Technology) and 11 profiles. validation.js reads `type` for the
      // category minimums and `prereqs` for the ordering conflicts, so the
      // fallback let a student build a plan that broke its own prerequisites
      // and under-counted a compulsory category while the app called it
      // valid. Wrong data that looks right is worse than an error screen.
      .catch(() => {
        setCatalogueError(true);
      })
      .finally(() => {
        setCatalogueLoading(false);
      });
  }, []);

  return { catalogueReady, catalogueLoading, catalogueError, tenantName };
}

// The private study guide (docs/studyguide/06-spec.md §4.1-4.2). Route
// element of /:tenant/guide/* inside SignInGuard: every viewer is signed in.
// Its own lazy chunk — it must never import App.jsx, validation.js,
// planSolver.js, the static seed data or the planner's Browse components
// (src/components/studyguide/chunkIsolation.test.js enforces it).
//
//   unknown slug / featureFlags.studyguide !== true → NotFound
//   index 403 → NonMemberCard (replaces the routes)
//   index 401 → session-expired card

import { lazy, Suspense, useCallback, useMemo, useState } from "react";
import { Route, Routes, useParams } from "react-router-dom";
import { GuideCoursePage } from "../components/studyguide/GuideCoursePage.jsx";
import { GuideLanding } from "../components/studyguide/GuideLanding.jsx";
import { GuideNotFound } from "../components/studyguide/GuideNotFound.jsx";
import {
  GuideContext,
  GuideErrorState,
  GuideSpinner,
  ghostButtonStyle,
  StateCard,
} from "../components/studyguide/GuideParts.jsx";
import { GuideProgrammePage } from "../components/studyguide/GuideProgrammePage.jsx";
import { GuideRegulationPage } from "../components/studyguide/GuideRegulationPage.jsx";
import { GuideResults } from "../components/studyguide/GuideResults.jsx";
import { GuideShell } from "../components/studyguide/GuideShell.jsx";
import { GuideTrackPage } from "../components/studyguide/GuideTrackPage.jsx";
import { NonMemberCard } from "../components/studyguide/NonMemberCard.jsx";
import { Toast } from "../components/studyguide/Toast.jsx";
import { useGuideIndex } from "../hooks/studyguide/useGuideData.js";
import { useGuideTenant } from "../hooks/studyguide/useGuideTenant.js";
import { useShortlist } from "../hooks/studyguide/useShortlist.js";
import { t } from "../lib/i18n.js";
import { trackGuideAction } from "../lib/studyguide/analytics.js";

const NotFound = lazy(() => import("./NotFound.jsx"));

const SLUG_RE = /^[a-z0-9-]+$/;

// The shortlist as the pages use it: toggling also confirms with a toast and
// records studyguide_action (shortlist | unshortlist).
function useGuideShortlist(slug, showToast) {
  const base = useShortlist(slug);
  const { codes, toggle: baseToggle } = base;
  const toggle = useCallback(
    (code) => {
      const on = codes.includes(code);
      baseToggle(code);
      trackGuideAction(on ? "unshortlist" : "shortlist", code);
      showToast(on ? t("Removed from shortlist") : t("Added to shortlist"));
    },
    [codes, baseToggle, showToast]
  );
  return useMemo(() => ({ ...base, toggle }), [base, toggle]);
}

function GuideRoutes({ index, tenant }) {
  if (index.status === "not_member") return <NonMemberCard tenantName={tenant.name} />;
  if (index.status === "session_expired") return <GuideErrorState status="session_expired" />;
  return (
    <Routes>
      <Route index element={<GuideLanding />} />
      <Route path="courses" element={<GuideResults />} />
      <Route path="course/:code" element={<GuideCoursePage />} />
      <Route path="track/:trackCode" element={<GuideTrackPage />} />
      {/* S2 (studyguide-next §8.2): the API 404s these unless studyguideProgrammes is on. */}
      <Route path="programme/:programme" element={<GuideProgrammePage />} />
      <Route path="programme/:programme/regulation/:regulation" element={<GuideRegulationPage />} />
      <Route path="*" element={<GuideNotFound />} />
    </Routes>
  );
}

function GuideApp({ slug, tenant }) {
  const index = useGuideIndex(slug);
  const [toast, setToast] = useState("");
  const clearToast = useCallback(() => setToast(""), []);
  const shortlist = useGuideShortlist(slug, setToast);
  const ctx = useMemo(
    () => ({ slug, tenant, index, shortlist, showToast: setToast }),
    [slug, tenant, index, shortlist]
  );
  const denied = index.status === "not_member" || index.status === "session_expired";
  return (
    <GuideContext.Provider value={ctx}>
      <GuideShell slug={slug} tenant={tenant} showShortlist={!denied}>
        <GuideRoutes index={index} tenant={tenant} />
      </GuideShell>
      <Toast message={toast} onDone={clearToast} />
    </GuideContext.Provider>
  );
}

export default function Studyguide() {
  const { tenant: raw } = useParams();
  const slug = SLUG_RE.test(raw || "") ? raw : "";
  const boot = useGuideTenant(slug);
  if (boot.status === "loading") {
    return (
      <main id="main" className="sg-main">
        <GuideSpinner />
      </main>
    );
  }
  if (boot.status === "missing") {
    return (
      <Suspense fallback={null}>
        <NotFound />
      </Suspense>
    );
  }
  if (boot.status === "error") {
    return (
      <main id="main" className="sg-main">
        <StateCard
          title={t("The course list could not load.")}
          action={
            <button type="button" style={ghostButtonStyle()} onClick={boot.retry}>
              {t("Retry")}
            </button>
          }
        />
      </main>
    );
  }
  return <GuideApp slug={slug} tenant={boot.tenant} />;
}

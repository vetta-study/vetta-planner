// 404 inside the guide (06-spec §4.2): an unknown sub-route, course or
// track. A white card with the search box, so the student has a way on.

import { useGuideView } from "../../hooks/studyguide/useGuideView.js";
import { t } from "../../lib/i18n.js";
import { hd, P } from "../../lib/theme.js";
import { StateCard, useGuide } from "./GuideParts.jsx";
import { GuideSearchBox } from "./GuideSearchBox.jsx";

export function GuideNotFound({ title, message }) {
  const { slug, index } = useGuide();
  useGuideView("not_found");
  const rows = index?.status === "ready" ? index.data.courses : null;
  return (
    <>
      <h1 tabIndex={-1} style={{ margin: 0, fontFamily: hd, fontSize: 22, fontWeight: 700, color: P.ink }}>
        {title || t("Page not found")}
      </h1>
      <StateCard>{message || null}</StateCard>
      <GuideSearchBox rows={rows} slug={slug} />
    </>
  );
}

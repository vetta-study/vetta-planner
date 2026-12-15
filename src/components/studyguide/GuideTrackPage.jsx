// A track/programme page (06-spec §2.6, §4.2 GuideTrackPage). The server
// groups the courses (trackGroups.js); every group is expanded. A min/max
// badge only when the rule has a number. Rows reuse GuideResultRow.
// An old IDE track code may answer with a redirect (studyguide-next §6.2).

import { useEffect } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useGuideTrack } from "../../hooks/studyguide/useGuideData.js";
import { useGuideView } from "../../hooks/studyguide/useGuideView.js";
import { localizeEntity, t } from "../../lib/i18n.js";
import { guideHref } from "../../lib/studyguide/paths.js";
import { _hydratedDisplayConfig } from "../../lib/tenantFlags.js";
import { bd, hd, P, T } from "../../lib/theme.js";
import { Breadcrumb } from "./CourseHeader.jsx";
import { countsTowardLabel } from "./facetLabels.js";
import { GuideNotFound } from "./GuideNotFound.jsx";
import { AcademicYearLine, GuideErrorState, GuideSpinner, useGuide } from "./GuideParts.jsx";
import { GuideResultRow } from "./GuideResultRow.jsx";
import { NonMemberCard } from "./NonMemberCard.jsx";

const badgeStyle = {
  display: "inline-flex",
  alignItems: "center",
  padding: "2px 10px",
  borderRadius: T.rPill,
  border: `1px solid ${P.border}`,
  fontSize: 12,
  fontWeight: 600,
  color: P.text2,
};

function groupBadge(group) {
  if (Number.isFinite(group.minEc)) return t("min {ec} EC", { ec: group.minEc });
  if (Number.isFinite(group.maxEc)) return t("max {ec} EC", { ec: group.maxEc });
  return null;
}

// Also the regulation page's group (GuideRegulationPage): `rowPill(row)` gives
// a row a static pill (its role there) in place of the "Counts toward" text.
export function GroupSection({ group, shortlist, slots, rowPill }) {
  const badge = groupBadge(group);
  const id = `sg-group-${group.key}`;
  return (
    <section aria-labelledby={id} style={{ marginTop: 24 }}>
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, marginBottom: 8 }}>
        <h2
          id={id}
          style={{ margin: 0, fontFamily: hd, fontSize: 18, fontWeight: 700, color: P.ink, flex: "1 1 auto" }}
        >
          {t(group.label)}
        </h2>
        {badge ? <span style={badgeStyle}>{badge}</span> : null}
        <span style={{ fontFamily: bd, fontSize: 12, color: P.text3 }}>
          {group.kind === "compulsory" ? t("Compulsory") : t("Elective")}
        </span>
      </div>
      <ul style={{ margin: 0, padding: 0 }}>
        {group.courses.map((row) => (
          <GuideResultRow
            key={row.code}
            row={row}
            name={localizeEntity(row, ["name"]).name}
            countsToward={rowPill ? null : countsTowardLabel(row)}
            pill={rowPill ? rowPill(row) : null}
            slots={slots}
            shortlisted={shortlist.codes.includes(row.code)}
            onToggleShortlist={shortlist.toggle}
          />
        ))}
      </ul>
    </section>
  );
}

function TrackBody({ data, slug, tenant, shortlist }) {
  const track = localizeEntity(data.track, ["name"]);
  const slots = _hydratedDisplayConfig?.termScheme?.count || 4;
  return (
    <article>
      <Breadcrumb items={[{ label: tenant.name, href: guideHref(slug) }, { label: track.name }]} />
      <p style={{ margin: 0, fontFamily: bd, fontSize: 13, fontWeight: 600, color: P.text3 }}>{t("Track")}</p>
      <h1 tabIndex={-1} style={{ margin: "2px 0 0", fontFamily: hd, fontSize: 28, fontWeight: 700, color: P.ink }}>
        {track.name}
      </h1>
      {Number.isFinite(data.track.totalEc) ? (
        <p style={{ margin: "4px 0 0", fontFamily: bd, fontSize: 14, color: P.text2 }}>
          {t("{ec} EC in total", { ec: data.track.totalEc })}
        </p>
      ) : null}
      <AcademicYearLine />
      {(data.groups || []).map((g) => (
        <GroupSection key={g.key} group={g} shortlist={shortlist} slots={slots} />
      ))}
    </article>
  );
}

export function GuideTrackPage() {
  const { trackCode = "" } = useParams();
  const { slug, tenant, shortlist } = useGuide();
  const navigate = useNavigate();
  const res = useGuideTrack(slug, trackCode);
  // S2: an old track URL answers { redirect: { path } } (a programme or
  // regulation page, validated server-side); replace the URL.
  const redirectTo = res.status === "ready" ? res.data?.redirect?.path : null;
  useGuideView(res.status === "ready" && !redirectTo ? "track" : null);

  useEffect(() => {
    if (redirectTo) navigate(guideHref(slug, redirectTo), { replace: true });
  }, [redirectTo, slug, navigate]);

  if (res.status === "loading" || redirectTo) return <GuideSpinner />;
  if (res.status === "not_found") return <GuideNotFound title={t("Track not found")} />;
  if (res.status === "not_member") return <NonMemberCard tenantName={tenant.name} />;
  if (res.status !== "ready" || !res.data?.track) return <GuideErrorState status={res.status} onRetry={res.retry} />;
  return <TrackBody data={res.data} slug={slug} tenant={tenant} shortlist={shortlist} />;
}

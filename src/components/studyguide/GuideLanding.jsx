// Landing (06-spec §2.4, §4.2): the search box first, then the tracks as list
// rows (full name · course count · EC). Track rows render from /api/tenants
// immediately; counts appear once the index has loaded. No explainer line.
// S2 (studyguide-next §8.2): when the index carries `programmes`
// (studyguideProgrammes on), a "Programmes" list (name · degree · EC) sits
// above the tracks, and tracks whose old URL redirects to one of those pages
// are left out of the Tracks list.

import { useMemo } from "react";
import { Link } from "react-router-dom";
import { useGuideView } from "../../hooks/studyguide/useGuideView.js";
import { localizeEntity, t } from "../../lib/i18n.js";
import { programmeHref, trackHref } from "../../lib/studyguide/paths.js";
import { _hydratedRulesConfig } from "../../lib/tenantFlags.js";
import { bd, hd, P } from "../../lib/theme.js";
import { AcademicYearLine, GuideErrorState, GuideSpinner, useGuide } from "./GuideParts.jsx";
import { GuideSearchBox } from "./GuideSearchBox.jsx";

const rowLinkStyle = {
  display: "flex",
  alignItems: "center",
  gap: 12,
  minHeight: 48,
  padding: "8px 4px",
  textDecoration: "none",
  color: P.ink,
  fontFamily: bd,
};
const listStyle = { listStyle: "none", margin: 0, padding: 0, borderTop: `1px solid ${P.borderMd}` };
const h2Style = { fontFamily: hd, fontSize: 18, fontWeight: 700, color: P.ink, margin: "0 0 8px" };

function ProgrammeRow({ slug, programme }) {
  const loc = localizeEntity(programme, ["name"]);
  const meta = [
    programme.degree,
    Number.isFinite(programme.ectsTotal) ? t("{ec} EC", { ec: programme.ectsTotal }) : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <li style={{ borderBottom: `1px solid ${P.borderMd}` }}>
      <Link to={programmeHref(slug, programme.slug)} style={rowLinkStyle}>
        <span style={{ flex: "1 1 auto", fontSize: 15, fontWeight: 600 }}>{loc.name || programme.name}</span>
        {meta ? (
          <span style={{ fontSize: 13, color: P.text3 }} className="tum-num">
            {meta}
          </span>
        ) : null}
        <span aria-hidden="true" style={{ color: P.text3 }}>
          ›
        </span>
      </Link>
    </li>
  );
}

function TrackRow({ slug, track, count, totalEc }) {
  const loc = localizeEntity(track, ["name"]);
  return (
    <li style={{ borderBottom: `1px solid ${P.borderMd}` }}>
      <Link to={trackHref(slug, track.code)} style={rowLinkStyle}>
        <span style={{ flex: "1 1 auto", fontSize: 15, fontWeight: 600 }}>{loc.name || track.name}</span>
        <span style={{ fontSize: 13, color: P.text3 }} className="tum-num">
          {count !== undefined ? (count === 1 ? t("1 course") : t("{n} courses", { n: count })) : null}
          {count !== undefined && Number.isFinite(totalEc) ? " · " : null}
          {Number.isFinite(totalEc) ? t("{ec} EC", { ec: totalEc }) : null}
        </span>
        <span aria-hidden="true" style={{ color: P.text3 }}>
          ›
        </span>
      </Link>
    </li>
  );
}

export function GuideLanding() {
  const { slug, tenant, index } = useGuide();
  useGuideView("landing");
  const rows = index.status === "ready" ? index.data.courses : null;
  const counts = useMemo(() => {
    const m = new Map();
    for (const r of rows || []) for (const code of r.tracks || []) m.set(code, (m.get(code) || 0) + 1);
    return m;
  }, [rows]);
  const programmes = index.status === "ready" && Array.isArray(index.data.programmes) ? index.data.programmes : [];
  // With S2 on (the index carries `programmes`), a track whose old URL
  // redirects (legacyTrackRedirects) only leads to a page the Programmes list
  // already links: it is not listed twice. S2 off: every track, as before.
  const redirected = programmes.length > 0 ? tenant.displayConfig?.studyguide?.legacyTrackRedirects : null;
  const tracks = (Array.isArray(tenant.tracks) ? tenant.tracks : []).filter(
    (tr) => !(redirected && typeof redirected === "object" && Object.hasOwn(redirected, tr.code))
  );
  const totalEc = _hydratedRulesConfig?.minTotalEC;
  return (
    <>
      <h1 tabIndex={-1} style={{ margin: 0, fontFamily: hd, fontSize: 28, fontWeight: 700, color: P.ink }}>
        {t("Study guide")}
      </h1>
      <GuideSearchBox rows={rows} slug={slug} />
      <AcademicYearLine />
      {index.status === "loading" ? <GuideSpinner /> : null}
      {index.status !== "loading" && index.status !== "ready" ? (
        <GuideErrorState status={index.status} onRetry={index.retry} />
      ) : null}
      {programmes.length > 0 ? (
        <section aria-labelledby="sg-programmes" style={{ marginTop: 24 }}>
          <h2 id="sg-programmes" style={h2Style}>
            {t("Programmes")}
          </h2>
          <ul style={listStyle}>
            {programmes.map((p) => (
              <ProgrammeRow key={p.slug} slug={slug} programme={p} />
            ))}
          </ul>
        </section>
      ) : null}
      {tracks.length > 0 ? (
        <section aria-labelledby="sg-tracks" style={{ marginTop: 24 }}>
          <h2 id="sg-tracks" style={h2Style}>
            {t("Tracks")}
          </h2>
          <ul style={listStyle}>
            {tracks.map((track) => (
              <TrackRow key={track.code} slug={slug} track={track} count={counts.get(track.code)} totalEc={totalEc} />
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}

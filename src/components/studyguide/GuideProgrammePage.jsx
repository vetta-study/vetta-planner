// A programme page (studyguide-next spec §8.2, S2): h1 name, academic year,
// "{ec} EC in total", the current regulation card, "All regulations" (one row
// each with its intake window, retired ones marked), then the programme's
// tracks. Rows, never a grid: it stacks the same at 390 px. The server 404s
// unless the tenant has studyguideProgrammes on.

import { Link, useLocation, useParams } from "react-router-dom";
import { useGuideProgramme } from "../../hooks/studyguide/useGuideData.js";
import { localizeEntity, t } from "../../lib/i18n.js";
import { guideHref, regulationHref, trackHref } from "../../lib/studyguide/paths.js";
import { intakeText } from "../../lib/studyguide/programmeView.js";
import { readYearParam } from "../../lib/studyguide/urlState.js";
import { bd, hd, P, T } from "../../lib/theme.js";
import { Breadcrumb } from "./CourseHeader.jsx";
import { GuideNotFound } from "./GuideNotFound.jsx";
import { GuideErrorState, GuideSpinner, useGuide } from "./GuideParts.jsx";
import { NonMemberCard } from "./NonMemberCard.jsx";
import { isPastYear, PastYearBanner, YearNotice } from "./PastYearBanner.jsx";
import { YearControls } from "./YearSwitcher.jsx";

const rowListStyle = { listStyle: "none", margin: 0, padding: 0, borderTop: `1px solid ${P.borderMd}` };
const h2Style = { fontFamily: hd, fontSize: 18, fontWeight: 700, color: P.ink, margin: "0 0 8px" };
const mutedStyle = { margin: "4px 0 0", fontFamily: bd, fontSize: 13, color: P.text3 };

/** "Official regulation ↗" and the verification line, shared with the regulation page. */
export function RegulationSource({ regulation }) {
  return (
    <>
      {regulation.sourceUrl ? (
        <p style={{ margin: "8px 0 0", fontFamily: bd, fontSize: 14 }}>
          <a href={regulation.sourceUrl} target="_blank" rel="noopener noreferrer" style={{ color: P.cyanDk }}>
            {t("Official regulation")} <span aria-hidden="true">↗</span>
          </a>
        </p>
      ) : null}
      {regulation.verifiedAt ? (
        <p style={mutedStyle}>
          {t("Checked against the official regulation on {date}", { date: regulation.verifiedAt })}
        </p>
      ) : null}
    </>
  );
}

function CurrentRegulation({ regulation, slug, programme, past }) {
  if (!regulation) return null;
  const intake = intakeText(regulation.intakes, t);
  const code = (
    <Link to={regulationHref(slug, programme, regulation.code)} style={{ color: P.ink }}>
      <span className="tum-num">{regulation.code}</span>
    </Link>
  );
  return (
    <section
      aria-labelledby="sg-current-regulation"
      style={{
        marginTop: 16,
        background: P.card,
        borderRadius: T.rCard,
        boxShadow: T.shadowCard,
        padding: "14px 16px",
      }}
    >
      {past ? (
        // S3: the regulation for students starting in the year shown, headed by its code.
        <h2 id="sg-current-regulation" style={{ ...h2Style, fontSize: 15, margin: 0 }}>
          {code}
        </h2>
      ) : (
        <>
          <h2 id="sg-current-regulation" style={{ ...h2Style, fontSize: 15, margin: 0 }}>
            {t("Current regulation")}
          </h2>
          <p style={{ margin: "6px 0 0", fontFamily: bd, fontSize: 15, fontWeight: 600 }}>{code}</p>
        </>
      )}
      {intake ? <p style={{ margin: "2px 0 0", fontFamily: bd, fontSize: 14, color: P.text2 }}>{intake}</p> : null}
      <RegulationSource regulation={regulation} />
    </section>
  );
}

function RegulationRow({ regulation, slug, programme }) {
  const intake = intakeText(regulation.intakes, t);
  return (
    <li style={{ borderBottom: `1px solid ${P.borderMd}` }}>
      <Link
        to={regulationHref(slug, programme, regulation.code)}
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          gap: "2px 12px",
          minHeight: 48,
          padding: "8px 4px",
          textDecoration: "none",
          color: P.ink,
          fontFamily: bd,
        }}
      >
        <span style={{ flex: "1 1 auto", fontSize: 15, fontWeight: 600 }} className="tum-num">
          {regulation.code}
        </span>
        {regulation.status === "retired" ? (
          <span style={{ fontSize: 12, fontWeight: 600, color: P.text3 }}>{t("Retired")}</span>
        ) : null}
        {intake ? <span style={{ flexBasis: "100%", fontSize: 13, color: P.text2 }}>{intake}</span> : null}
      </Link>
    </li>
  );
}

function TrackLinks({ tracks, slug }) {
  if (!tracks.length) return null;
  return (
    <section aria-labelledby="sg-programme-tracks" style={{ marginTop: 24 }}>
      <h2 id="sg-programme-tracks" style={h2Style}>
        {t("Tracks")}
      </h2>
      <ul style={rowListStyle}>
        {tracks.map((tr) => (
          <li key={tr.code} style={{ borderBottom: `1px solid ${P.borderMd}` }}>
            <Link
              to={trackHref(slug, tr.code)}
              style={{ display: "flex", alignItems: "center", minHeight: 48, padding: "8px 4px", color: P.ink }}
            >
              {localizeEntity(tr, ["name"]).name || tr.name}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

function ProgrammeBody({ data, slug, tenant }) {
  const programme = localizeEntity(data.programme, ["name"]);
  const regulations = Array.isArray(data.regulations) ? data.regulations : [];
  const current = regulations.find((r) => r.code === data.currentRegulation) || null;
  const { asOf } = data;
  return (
    <article>
      <Breadcrumb items={[{ label: tenant.name, href: guideHref(slug) }, { label: programme.name }]} />
      <p style={{ margin: 0, fontFamily: bd, fontSize: 13, fontWeight: 600, color: P.text3 }}>{t("Programme")}</p>
      <h1 tabIndex={-1} style={{ margin: "2px 0 0", fontFamily: hd, fontSize: 28, fontWeight: 700, color: P.ink }}>
        {programme.name}
      </h1>
      <YearControls asOf={asOf} years={data.years} />
      <PastYearBanner asOf={asOf} />
      {asOf?.status === "no_record" ? (
        <YearNotice>{t("No regulation on record for students starting in {year}.", { year: asOf.year })}</YearNotice>
      ) : null}
      {Number.isFinite(data.programme.ectsTotal) ? (
        <p style={{ margin: "4px 0 0", fontFamily: bd, fontSize: 14, color: P.text2 }}>
          {t("{ec} EC in total", { ec: data.programme.ectsTotal })}
        </p>
      ) : null}
      <CurrentRegulation regulation={current} slug={slug} programme={data.programme.slug} past={isPastYear(asOf)} />
      {regulations.length ? (
        <section aria-labelledby="sg-all-regulations" style={{ marginTop: 24 }}>
          <h2 id="sg-all-regulations" style={h2Style}>
            {t("All regulations")}
          </h2>
          <ul style={rowListStyle}>
            {regulations.map((r) => (
              <RegulationRow key={r.code} regulation={r} slug={slug} programme={data.programme.slug} />
            ))}
          </ul>
        </section>
      ) : null}
      <TrackLinks tracks={Array.isArray(data.tracks) ? data.tracks : []} slug={slug} />
    </article>
  );
}

export function GuideProgrammePage() {
  const { programme = "" } = useParams();
  const { slug, tenant } = useGuide();
  const { search } = useLocation();
  const res = useGuideProgramme(slug, programme, readYearParam(search));

  if (res.status === "loading") return <GuideSpinner />;
  if (res.status === "not_found") return <GuideNotFound title={t("Programme not found")} />;
  if (res.status === "not_member") return <NonMemberCard tenantName={tenant.name} />;
  if (res.status !== "ready" || !res.data?.programme) {
    return <GuideErrorState status={res.status} onRetry={res.retry} />;
  }
  return <ProgrammeBody data={res.data} slug={slug} tenant={tenant} />;
}

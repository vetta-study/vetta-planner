// A regulation page (studyguide-next spec §8.2, S2): the header as on the
// programme page (programme, code, intake window, official link, checked-on
// line, EC total, academic year), then the regulation's groups expanded with
// their min/max badges — the track page's GroupSection — and each row a
// static role pill ("Compulsory" / "Profile module" / "Elective").

import { useLocation, useParams } from "react-router-dom";
import { useGuideRegulation } from "../../hooks/studyguide/useGuideData.js";
import { localizeEntity, t } from "../../lib/i18n.js";
import { guideHref, programmeHref } from "../../lib/studyguide/paths.js";
import { intakeText, roleLabel } from "../../lib/studyguide/programmeView.js";
import { readYearParam } from "../../lib/studyguide/urlState.js";
import { _hydratedDisplayConfig } from "../../lib/tenantFlags.js";
import { bd, hd, P } from "../../lib/theme.js";
import { Breadcrumb } from "./CourseHeader.jsx";
import { GuideNotFound } from "./GuideNotFound.jsx";
import { GuideErrorState, GuideSpinner, useGuide } from "./GuideParts.jsx";
import { RegulationSource } from "./GuideProgrammePage.jsx";
import { GroupSection } from "./GuideTrackPage.jsx";
import { NonMemberCard } from "./NonMemberCard.jsx";
import { isPastYear, PastYearBanner, YearNotice } from "./PastYearBanner.jsx";
import { YearControls } from "./YearSwitcher.jsx";

const rolePill = (row) => roleLabel(row.role, t);

function RegulationBody({ data, slug, tenant, shortlist }) {
  const programme = localizeEntity(data.programme, ["name"]);
  const { regulation } = data;
  const intake = intakeText(regulation.intakes, t);
  const slots = _hydratedDisplayConfig?.termScheme?.count || 4;
  return (
    <article>
      <Breadcrumb
        items={[
          { label: tenant.name, href: guideHref(slug) },
          { label: programme.name, href: programmeHref(slug, data.programme.slug) },
          { label: regulation.code },
        ]}
      />
      <p style={{ margin: 0, fontFamily: bd, fontSize: 13, fontWeight: 600, color: P.text3 }}>{programme.name}</p>
      <h1
        tabIndex={-1}
        className="tum-num"
        style={{
          margin: "2px 0 0",
          fontFamily: hd,
          fontSize: 28,
          fontWeight: 700,
          color: P.ink,
          overflowWrap: "anywhere",
        }}
      >
        {regulation.code}
      </h1>
      {intake ? <p style={{ margin: "4px 0 0", fontFamily: bd, fontSize: 14, color: P.text2 }}>{intake}</p> : null}
      {Number.isFinite(regulation.totalEc) ? (
        <p style={{ margin: "4px 0 0", fontFamily: bd, fontSize: 14, color: P.text2 }}>
          {t("{ec} EC in total", { ec: regulation.totalEc })}
        </p>
      ) : null}
      <YearControls asOf={data.asOf} years={data.years} />
      <PastYearBanner asOf={data.asOf} />
      {data.asOf?.status === "no_record" ? (
        <YearNotice>
          {t("This regulation did not apply to students starting in {year}.", { year: data.asOf.year })}
        </YearNotice>
      ) : isPastYear(data.asOf) && data.asOf.coverage?.regulations === false ? (
        <YearNotice>{t("Course list as recorded now; changes to this list are not tracked by year.")}</YearNotice>
      ) : null}
      <RegulationSource regulation={regulation} />
      {(data.groups || []).map((g) => (
        <GroupSection key={g.key} group={g} shortlist={shortlist} slots={slots} rowPill={rolePill} />
      ))}
    </article>
  );
}

export function GuideRegulationPage() {
  const { programme = "", regulation = "" } = useParams();
  const { slug, tenant, shortlist } = useGuide();
  const { search } = useLocation();
  const res = useGuideRegulation(slug, programme, regulation, readYearParam(search));

  if (res.status === "loading") return <GuideSpinner />;
  if (res.status === "not_found") return <GuideNotFound title={t("Regulation not found")} />;
  if (res.status === "not_member") return <NonMemberCard tenantName={tenant.name} />;
  if (res.status !== "ready" || !res.data?.regulation) {
    return <GuideErrorState status={res.status} onRetry={res.retry} />;
  }
  return <RegulationBody data={res.data} slug={slug} tenant={tenant} shortlist={shortlist} />;
}

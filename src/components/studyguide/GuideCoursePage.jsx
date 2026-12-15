// A course page (06-spec §2.3, §4.2-4.3). The view model is courseView.js
// (pure); this file is the layout. Phone: one column with At a glance
// inline and a sticky bottom action bar. ≥1024px: main column + a 300px
// sticky rail with the actions and At a glance (.sg-course/.sg-rail in
// index.html — CSS breakpoints, not a JS one).
//
// An old code answers with { redirect: { code } } (alias after a rename);
// the page replaces the URL with the current code.

import { useEffect } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { useGuideCourse } from "../../hooks/studyguide/useGuideData.js";
import { useGuideView } from "../../hooks/studyguide/useGuideView.js";
import { getLocale, t } from "../../lib/i18n.js";
import { guideAcademicYear } from "../../lib/studyguide/academicYear.js";
import { trackGuideAction } from "../../lib/studyguide/analytics.js";
import { buildCourseView } from "../../lib/studyguide/courseView.js";
import { courseHref, guideHref, trackHref } from "../../lib/studyguide/paths.js";
import { readYearParam } from "../../lib/studyguide/urlState.js";
import { _hydratedDisplayConfig } from "../../lib/tenantFlags.js";
import { bd, hd, P, T } from "../../lib/theme.js";
import { AtAGlance, AtAGlanceInline } from "./AtAGlance.jsx";
import { CourseActions } from "./CourseActions.jsx";
import { CourseHeader, OfficialLink } from "./CourseHeader.jsx";
import { CourseOfferings } from "./CourseOfferings.jsx";
import { CoursePartOf } from "./CoursePartOf.jsx";
import { GuideNotFound } from "./GuideNotFound.jsx";
import { GuideErrorState, GuideSpinner, StateCard, useGuide } from "./GuideParts.jsx";
import { NonMemberCard } from "./NonMemberCard.jsx";
import { isPastYear, PastYearBanner, YearNotice } from "./PastYearBanner.jsx";
import { RichText } from "./RichText.jsx";

function universityNameOf(tenant) {
  return _hydratedDisplayConfig?.universityName || tenant?.name || "";
}

function crumbsFor(view, slug) {
  return view.breadcrumb.map((c, i) => {
    const last = i === view.breadcrumb.length - 1;
    if (last) return { label: c.label };
    return { label: c.label, href: c.to ? guideHref(slug, c.to) : guideHref(slug) };
  });
}

function Sections({ view }) {
  return view.sections.map((s) => (
    <section key={s.key} aria-labelledby={s.anchor} style={{ marginTop: 24 }}>
      <h2 id={s.anchor} style={{ margin: "0 0 8px", fontFamily: hd, fontSize: 20, fontWeight: 700, color: P.ink }}>
        {s.heading}
      </h2>
      <RichText blocks={s.blocks} lang={s.lang} />
    </section>
  ));
}

function Discontinued({ view, slug }) {
  if (!view.discontinued) return null;
  const codes = view.replacedBy.map((r, i) => (
    <span key={r.code}>
      {i > 0 ? ", " : null}
      <Link to={courseHref(slug, r.code)}>{r.code}</Link>
    </span>
  ));
  // Split the translated sentence at its placeholder so the codes can be links.
  const [before, after = ""] = t("Replaced by {codes}").split("{codes}");
  return (
    <p style={{ margin: "16px 0 0", fontFamily: bd, fontSize: 14, color: P.text2 }}>
      <strong>{t("No longer offered")}</strong>
      {codes.length ? (
        <>
          {" · "}
          {before}
          {codes}
          {after}
        </>
      ) : null}
    </p>
  );
}

function NoText({ view, university, onOfficial }) {
  return (
    <p style={{ margin: "24px 0 0", fontFamily: bd, fontSize: 16, lineHeight: 1.55, color: P.text2, maxWidth: "68ch" }}>
      {t("{university} has not published a description for this course yet.", { university })}{" "}
      <OfficialLink href={view.official} onClick={onOfficial} />
    </p>
  );
}

function AlsoIn({ tracks, slug }) {
  if (!tracks.length) return null;
  return (
    <p style={{ margin: "24px 0 0", fontFamily: bd, fontSize: 14, color: P.text2 }}>
      {t("Also in")}:{" "}
      {tracks.map((tr, i) => (
        <span key={tr.code}>
          {i > 0 ? " · " : null}
          <Link to={trackHref(slug, tr.code)}>{tr.name || tr.code}</Link>
        </span>
      ))}
    </p>
  );
}

// S3 (studyguide-next §8.3): what a past year says when there is nothing to show.
function pastYearNotice(view) {
  const { asOf } = view;
  if (asOf?.status === "not_in_catalogue")
    return t("{code} was not in the catalogue in {year}.", { code: view.code, year: asOf.year });
  if (view.noText && isPastYear(asOf)) {
    return t("We have no record of how this course was described in {year}.", { year: asOf.year });
  }
  return null;
}

// The text column: sections, or the one notice that explains why there are none.
function CourseText({ view, tenant, onOfficial }) {
  const notice = pastYearNotice(view);
  if (notice) return <YearNotice>{notice}</YearNotice>;
  if (view.noText) return <NoText view={view} university={universityNameOf(tenant)} onOfficial={onOfficial} />;
  return <Sections view={view} />;
}

function CourseBody({ view, slug, tenant }) {
  const slots = _hydratedDisplayConfig?.termScheme?.count || 4;
  const onOfficial = () => trackGuideAction("official", view.code);
  const folded = view.atAGlanceFolded ? <AtAGlanceInline rows={view.atAGlance} slug={slug} /> : null;
  // A past year never offers "Add to my plan": the planner plans the future.
  const past = isPastYear(view.asOf);
  return (
    <article>
      <CourseHeader view={view} crumbs={crumbsFor(view, slug)} slots={slots} onOfficial={onOfficial} folded={folded} />
      <PastYearBanner asOf={view.asOf} />
      <Discontinued view={view} slug={slug} />
      <CoursePartOf partOf={view.partOf} slug={slug} />
      <CourseOfferings offerings={view.offerings} asOf={view.asOf} />
      <div className="sg-course" style={{ marginTop: 16 }}>
        {/* Rail first in the DOM so phone order is header → At a glance → text;
            the grid placement puts it in the right column on desktop. */}
        <aside className="sg-rail" style={{ gridColumn: 2, gridRow: 1, display: "grid", gap: 16 }}>
          {past ? null : (
            <div className="sg-desktop-only">
              <CourseActions code={view.code} />
            </div>
          )}
          {view.atAGlanceFolded ? null : <AtAGlance rows={view.atAGlance} slug={slug} />}
        </aside>
        <div style={{ gridColumn: 1, gridRow: 1, minWidth: 0 }}>
          <CourseText view={view} tenant={tenant} onOfficial={onOfficial} />
          <AlsoIn tracks={view.alsoIn} slug={slug} />
        </div>
      </div>
      {past ? null : (
        <div
          className="sg-mobile-bar sg-course-mobile-only"
          style={{ background: T.chromeBg, borderTop: `1px solid ${P.borderMd}` }}
        >
          <CourseActions code={view.code} layout="bar" />
        </div>
      )}
    </article>
  );
}

export function GuideCoursePage() {
  const { code = "" } = useParams();
  const { slug, tenant } = useGuide();
  const navigate = useNavigate();
  const { search } = useLocation();
  const year = readYearParam(search);
  const course = useGuideCourse(slug, code, year);
  const redirectTo = course.status === "ready" ? course.data?.redirect?.code : null;
  useGuideView(course.status === "ready" && !redirectTo ? "course" : null, code);

  useEffect(() => {
    if (redirectTo) navigate(`${courseHref(slug, redirectTo)}${search}`, { replace: true });
  }, [redirectTo, slug, search, navigate]);

  if (course.status === "loading" || redirectTo) return <GuideSpinner />;
  if (course.status === "not_found") {
    return (
      <GuideNotFound
        title={t("Course not found")}
        message={t("No course with code {code} in this study guide.", { code })}
      />
    );
  }
  if (course.status === "not_member") return <NonMemberCard tenantName={tenant.name} />;
  if (course.status !== "ready") return <GuideErrorState status={course.status} onRetry={course.retry} what="course" />;
  if (!course.data?.course) return <StateCard title={t("The course could not load.")} />;

  const view = buildCourseView(course.data.course, {
    tr: t,
    locale: getLocale(),
    tenantName: tenant.name,
    universityName: universityNameOf(tenant),
    academicYear: guideAcademicYear(_hydratedDisplayConfig),
    asOf: course.data.asOf,
    years: course.data.years,
  });
  return <CourseBody view={view} slug={slug} tenant={tenant} />;
}

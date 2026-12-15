// The student timetable: a VIEW of the live plan (useTimetable), shown in
// place of the period grid. Anchor prompt first; then term chips, stats, the
// week grid (or the day list on a phone), exams and the two sheets.
// With featureFlags.timetableCatalogue, a "My timetable | All courses" toggle
// on top switches to TermCatalogue (timetable spec 2026-10-04 T6); flag off,
// nothing here changes.

import { useEffect, useRef, useState } from "react";
import { t } from "../../lib/i18n.js";
import { _timetableCatalogue } from "../../lib/tenantFlags.js";
import { bd, hd, P, T } from "../../lib/theme.js";
import { fmtMin } from "../../lib/timetable/dates.js";
import { trackEvent } from "../../lib/track.js";
import { useIsMobile } from "../../lib/useIsMobile.js";
import { AnchorPrompt } from "./AnchorPrompt.jsx";
import { BlockDetailSheet } from "./BlockDetailSheet.jsx";
import { CalendarSheet } from "./CalendarSheet.jsx";
import { DayList } from "./DayList.jsx";
import { Cue, chipStyle, fmtDate, ghostBtnStyle, isExamClashing, RoomAttribution, RoomPlace } from "./parts.jsx";
import { StatsBar } from "./StatsBar.jsx";
import { TermCatalogue } from "./TermCatalogue.jsx";
import { TimetableToggle } from "./TimetableToggle.jsx";
import { TumonlineCalendarSheet } from "./TumonlineCalendarSheet.jsx";
import { WeekGrid } from "./WeekGrid.jsx";

const muted = () => ({ margin: 0, fontSize: 12, color: P.text2 });

function ExamList({ view }) {
  if (!view.exams.length) return null;
  const exams = [...view.exams].sort((a, b) => a.date.localeCompare(b.date) || a.startMin - b.startMin);
  return (
    <section style={{ background: P.card, borderRadius: T.rCard, boxShadow: T.shadowCard, padding: "14px 18px" }}>
      <h3 style={{ margin: "0 0 8px", fontFamily: hd, fontSize: 14, fontWeight: 700, color: P.ink }}>{t("Exams")}</h3>
      <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 8 }}>
        {exams.map((x) => {
          const clash = isExamClashing(view, x);
          return (
            <li
              key={x.id}
              style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "4px 10px", fontSize: 13 }}
            >
              <span className="tum-num" style={{ fontWeight: 600, color: clash ? P.red : P.ink }}>
                {fmtDate(x.date)} {fmtMin(x.startMin)}–{fmtMin(x.endMin)}
              </span>
              <span style={{ color: P.text }}>
                {x.code}
                {x.label ? ` (${x.label})` : ""}
              </span>
              {x.room ? <span style={{ color: P.text2 }}>{x.room}</span> : null}
              <RoomPlace info={x.roomInfo} />
              {clash ? <Cue tone="clash">{t("⚠ Time clash")}</Cue> : null}
            </li>
          );
        })}
      </ul>
      <RoomAttribution attribution={exams.find((x) => x.roomInfo)?.roomInfo.attribution} />
    </section>
  );
}

// `highlightCode` (study guide "See in timetable", 06-spec §4.4): scroll the
// first rendered block of that course into view and ring it for 2 s. The
// sheet does not open. A course with no block on screen is a silent no-op.
function useHighlightBlock(containerRef, code, view) {
  const done = useRef(null);
  useEffect(() => {
    if (!code || !/^[A-Za-z0-9._-]+$/.test(code) || !view || done.current === code) return;
    const el = containerRef.current?.querySelector(`[data-code="${code}"]`);
    if (!el) return;
    done.current = code;
    el.scrollIntoView?.({ behavior: "smooth", block: "center" });
    el.style.outline = `1.5px solid ${P.cyan}`;
    el.style.outlineOffset = "2px";
    setTimeout(() => {
      el.style.outline = "";
      el.style.outlineOffset = "";
    }, 2000);
  }, [containerRef, code, view]);
}

// Shown by the planner (App.jsx) when the timetable GET failed on every
// attempt: a muted line and a retry, in place of the Plan | Timetable toggle.
export function TimetableLoadError({ onRetry }) {
  return (
    <span style={{ display: "inline-flex", flexWrap: "wrap", alignItems: "center", gap: 8, minWidth: 0 }}>
      <p role="status" style={muted()}>
        {t("Could not load the timetable.")}
      </p>
      <button type="button" onClick={onRetry} style={ghostBtnStyle()}>
        {t("Retry")}
      </button>
    </span>
  );
}

// The "TUMonline" layer toggle (integrations spec §I3.4): shown once the
// student has connected their calendar, on by default.
function PersonalLayerToggle({ pc }) {
  if (!pc?.status?.connected) return null;
  return (
    <button
      type="button"
      aria-pressed={pc.layerOn}
      onClick={() => pc.setLayerOn(!pc.layerOn)}
      style={chipStyle(pc.layerOn)}
    >
      {t("TUMonline")}
    </button>
  );
}

// The TUMonline sheet, opened from the calendar sheet (§I3.5).
function TumonlineSheet({ tt, onAddCourses, onClose }) {
  return (
    <TumonlineCalendarSheet
      ctl={tt.personalCalendar}
      anchor={tt.anchor}
      slotsPerYear={tt.published?.slotsPerYear ?? null}
      periodCount={tt.periodCount}
      planCodes={tt.planCodes}
      onAddCourses={onAddCourses}
      onClose={onClose}
    />
  );
}

// `onAddCourses` (App): the TUMonline sheet's "Add to my plan", routed through
// the planner's own addManyToPlan. Without it the sheet is not offered.
export function TimetableView({ tt, planName, tenantName, highlightCode = null, courses = null, onAddCourses = null }) {
  const mobile = useIsMobile();
  const [mode, setMode] = useState("mine");
  const [openBlock, setOpenBlock] = useState(null);
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [tumonlineOpen, setTumonlineOpen] = useState(false);
  const pc = tt.personalCalendar;
  const canConnect = !!(onAddCourses && pc?.available);
  // A TUMonline block opens no detail sheet: it is not a plan session.
  const openPlanBlock = (b) => (b.personal ? null : setOpenBlock(b));
  const [changingAnchor, setChangingAnchor] = useState(false);
  const viewed = useRef(false);
  const containerRef = useRef(null);
  // Choosing a group re-keys the block that opened the sheet (pending ->
  // attended), so focus has nowhere to go back to: land it on the view.
  const focusViewOnClose = useRef(false);
  const termCount = tt.views.length;
  useHighlightBlock(containerRef, highlightCode, tt.anchor ? tt.selectedView : null);

  useEffect(() => {
    if (viewed.current) return;
    viewed.current = true;
    trackEvent("timetable_viewed", { terms: termCount });
  }, [termCount]);

  useEffect(() => {
    if (openBlock || !focusViewOnClose.current) return;
    focusViewOnClose.current = false;
    containerRef.current?.focus();
  }, [openBlock]);

  // The intake offset is still unknown: a spring student's stored anchor reads
  // as invalid under the fallback offset 0, so wait instead of flashing the
  // prompt (or a grid in the wrong columns).
  if (tt.anchorPending) {
    return (
      <p role="status" style={{ ...muted(), fontSize: 14 }}>
        {t("Loading…")}
      </p>
    );
  }

  if (!tt.anchor) {
    return (
      <AnchorPrompt
        term={tt.anchorTerm}
        choices={tt.anchorChoices}
        onPick={tt.setAnchorColumn}
        n={tt.periodCount}
        offset={tt.offset}
      />
    );
  }

  // Read at render time: a live binding that tenant hydration reassigns.
  const modeToggle =
    _timetableCatalogue && tt.published ? (
      <TimetableToggle
        value={mode}
        onChange={setMode}
        label={t("Timetable view")}
        options={[
          { value: "mine", label: t("My timetable") },
          { value: "all", label: t("All courses") },
        ]}
      />
    ) : null;
  if (modeToggle && mode === "all") {
    return (
      <section
        aria-label={t("All courses")}
        style={{ display: "flex", flexDirection: "column", gap: 14, fontFamily: bd, minWidth: 0 }}
      >
        <div>{modeToggle}</div>
        <TermCatalogue tt={tt} courses={courses} />
      </section>
    );
  }

  const view = tt.selectedView;
  // The column the anchor term sits in now, so the inline prompt can mark it.
  const anchorPeriod = tt.views.find((v) => v.term.id === tt.anchorTerm?.id)?.period ?? null;

  return (
    <section
      ref={containerRef}
      tabIndex={-1}
      aria-label={t("Timetable")}
      style={{ display: "flex", flexDirection: "column", gap: 14, fontFamily: bd, minWidth: 0 }}
    >
      {modeToggle ? <div>{modeToggle}</div> : null}
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        <div style={{ display: "flex", gap: 8, overflowX: "auto", flex: "1 1 auto", minWidth: 0 }}>
          {tt.views.map((v) => (
            <button
              key={v.term.id}
              type="button"
              aria-pressed={view?.term.id === v.term.id}
              onClick={() => tt.selectTerm(v.term.id)}
              style={chipStyle(view?.term.id === v.term.id)}
            >
              {v.term.label}
            </button>
          ))}
        </div>
        <button
          type="button"
          aria-expanded={changingAnchor}
          onClick={() => setChangingAnchor((o) => !o)}
          style={ghostBtnStyle()}
        >
          {t("Change")}
        </button>
        {termCount ? (
          <button type="button" onClick={() => setCalendarOpen(true)} style={ghostBtnStyle()}>
            {t("Add to calendar")}
          </button>
        ) : null}
        <PersonalLayerToggle pc={pc} />
      </div>

      {changingAnchor ? (
        <AnchorPrompt
          term={tt.anchorTerm}
          choices={tt.anchorChoices}
          current={anchorPeriod}
          n={tt.periodCount}
          offset={tt.offset}
          onPick={(p) => {
            tt.setAnchorColumn(p);
            setChangingAnchor(false);
          }}
        />
      ) : null}

      {tt.saveError ? (
        <p role="alert" style={{ ...muted(), color: P.red, fontWeight: 600 }}>
          {t("Could not save timetable settings")}
        </p>
      ) : null}

      {!view ? (
        <p style={{ ...muted(), fontSize: 14 }}>{t("No courses in this term yet.")}</p>
      ) : (
        <>
          <StatsBar stats={view.stats} />
          {mobile ? <DayList view={view} onOpen={openPlanBlock} /> : <WeekGrid view={view} onOpen={openPlanBlock} />}
          <ExamList view={view} />
          {view.missing.length ? (
            <p style={muted()}>{t("No published times: {codes}", { codes: view.missing.join(", ") })}</p>
          ) : null}
        </>
      )}

      {openBlock && view ? (
        <BlockDetailSheet
          block={openBlock}
          view={view}
          groups={tt.groups}
          onChooseGroup={(code, kind, label) => {
            focusViewOnClose.current = true;
            tt.setGroup(code, kind, label);
          }}
          onClose={() => setOpenBlock(null)}
        />
      ) : null}
      {calendarOpen ? (
        <CalendarSheet
          views={tt.views}
          planId={tt.planId}
          planName={planName}
          tenantName={tenantName}
          feed={tt.calendarFeed}
          onClose={() => setCalendarOpen(false)}
          onConnectTumonline={
            canConnect
              ? () => {
                  setCalendarOpen(false);
                  setTumonlineOpen(true);
                }
              : null
          }
        />
      ) : null}
      {tumonlineOpen && canConnect ? (
        <TumonlineSheet tt={tt} onAddCourses={onAddCourses} onClose={() => setTumonlineOpen(false)} />
      ) : null}
    </section>
  );
}

// One-shot .ics export of every term in the plan. A snapshot, not a feed:
// the student downloads again after changing the plan. Below it, only with
// the tenant's calendarFeed flag, the subscription link (CalendarSubscribe).

import { t } from "../../lib/i18n.js";
import { _calendarFeed } from "../../lib/tenantFlags.js";
import { bd, P, T } from "../../lib/theme.js";
import { buildPlanIcs, icsFileName } from "../../lib/timetable/ics.js";
import { trackEvent } from "../../lib/track.js";
import { Sheet } from "../Sheet.jsx";
import { CalendarSubscribe } from "./CalendarSubscribe.jsx";

// The words written into each event, in the student's language. Spelled out
// as literal t("…") calls (not ics.js icsLabels(t)) so the i18n extractor
// (scripts/extract-i18n-strings.js) still audits their German; the keys must
// match DEFAULT_LABELS in src/lib/timetable/ics.js.
const icsLabels = () => ({
  lecture: t("Lecture"),
  tutorial: t("Tutorial"),
  lab: t("Lab"),
  exam: t("Exam"),
  group: t("Group"),
  via: t("via vetta.study"),
});

// `onConnectTumonline` (integrations spec §I3.5): set only when the tenant's
// personalCalendarImport flag is on and the server answered; opens the
// TUMonline sheet in place of this one.
export function CalendarSheet({
  views,
  planId,
  planName,
  tenantName,
  onClose,
  feed = null,
  onConnectTumonline = null,
}) {
  function download() {
    const ics = buildPlanIcs({
      calName: `${tenantName} · ${planName}`,
      views,
      // Spec §9: a saved plan's UIDs are stable across downloads, so a
      // re-import updates events instead of duplicating them.
      planKey: planId ? `p${planId}` : "local",
      now: new Date(),
      labels: icsLabels(),
    });
    const url = URL.createObjectURL(new Blob([ics], { type: "text/calendar;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = icsFileName(planName);
    document.body.appendChild(a);
    a.click();
    a.remove();
    // Revoked a moment later: Safari and Firefox can drop a download whose
    // blob URL is revoked in the same tick as the click.
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    trackEvent("timetable_ics_downloaded", { terms: views.length });
  }
  const line = { margin: "8px 0 0", fontSize: 13, color: P.text, lineHeight: 1.5 };
  return (
    <Sheet title={t("Add to calendar")} onClose={onClose}>
      <button
        type="button"
        onClick={download}
        style={{
          marginTop: 14,
          width: "100%",
          minHeight: 44,
          border: "none",
          borderRadius: T.rBtn,
          background: P.brandFill,
          color: "#fff",
          boxShadow: T.shadowPrimary,
          fontFamily: bd,
          fontSize: 14,
          fontWeight: 600,
          cursor: "pointer",
        }}
      >
        {t("Download .ics")}
      </button>
      <p style={{ ...line, marginTop: 16 }}>{t("iPhone: open the downloaded file and tap Add All.")}</p>
      <p style={line}>{t("Google Calendar: Settings → Import & export → Import.")}</p>
      <p style={{ margin: "14px 0 0", fontSize: 12, color: P.text2 }}>
        {t("This is a snapshot. Download again after changes.")}
      </p>
      {/* `feed.feed` is undefined when the server has the feature off. */}
      {_calendarFeed && feed && feed.feed !== undefined ? <CalendarSubscribe ctl={feed} /> : null}
      {onConnectTumonline ? (
        <section style={{ marginTop: 20, paddingTop: 16, borderTop: `1px solid ${P.border}`, minWidth: 0 }}>
          <p style={{ ...line, marginTop: 0 }}>{t("See your registered courses and real session times in Vetta.")}</p>
          <button
            type="button"
            onClick={onConnectTumonline}
            style={{
              marginTop: 12,
              width: "100%",
              minHeight: 44,
              padding: "8px 16px",
              borderRadius: T.rBtn,
              border: `1px solid ${P.border}`,
              background: "transparent",
              color: P.text,
              fontFamily: bd,
              fontSize: 14,
              fontWeight: 600,
              cursor: "pointer",
              whiteSpace: "normal",
            }}
          >
            {t("Connect your TUMonline calendar")}
          </button>
        </section>
      ) : null}
    </Sheet>
  );
}

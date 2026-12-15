// Six summary figures for the selected term, wrapping on narrow screens.

import { t } from "../../lib/i18n.js";
import { bd, P, T } from "../../lib/theme.js";
import { WEEKDAYS } from "../../lib/timetable/dates.js";

// A duration, not a clock time: "Mon 2:00" read as two o'clock. "h" and "min"
// are the same in German, so no i18n key.
const fmtDuration = (m) => {
  const h = Math.floor(m / 60);
  const min = m % 60;
  if (!h) return `${min} min`;
  return min ? `${h} h ${min} min` : `${h} h`;
};

function Figure({ label, value, color }) {
  return (
    <div style={{ minWidth: 96, flex: "1 1 96px" }}>
      <div className="tum-num" style={{ fontSize: 16, fontWeight: 700, color: color || P.ink, lineHeight: 1.2 }}>
        {value}
      </div>
      <div style={{ fontSize: 12, color: P.text2, marginTop: 2 }}>{label}</div>
    </div>
  );
}

export function StatsBar({ stats }) {
  const free = stats.freeWeekdays.length ? stats.freeWeekdays.map((d) => t(WEEKDAYS[d])).join(", ") : "–";
  const longest = stats.longestDay
    ? `${t(WEEKDAYS[stats.longestDay.weekday])} · ${fmtDuration(stats.longestDay.minutes)}`
    : "–";
  const clashes = stats.clashCount > 0;
  return (
    <div
      style={{
        display: "flex",
        flexWrap: "wrap",
        gap: "12px 20px",
        background: P.card,
        borderRadius: T.rCard,
        boxShadow: T.shadowCard,
        padding: "14px 18px",
        fontFamily: bd,
      }}
    >
      <Figure label={t("Hours per week")} value={stats.hoursPerWeek} />
      <Figure label={t("Sessions per week")} value={stats.sessionsPerWeek} />
      <Figure label={t("Free days")} value={free} />
      <Figure label={t("Longest day")} value={longest} />
      <Figure
        label={t("Clashes")}
        value={clashes ? `⚠ ${stats.clashCount}` : stats.clashCount}
        color={clashes ? P.red : undefined}
      />
      <Figure label={t("EC")} value={stats.ec} />
    </div>
  );
}

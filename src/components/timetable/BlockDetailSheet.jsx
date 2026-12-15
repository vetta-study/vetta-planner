// Detail for one block: what, when, which weeks, where, the course's exams,
// and, when the course has several groups of this kind, the group picker.

import { guideCourseHref } from "../../lib/courseLinks.js";
import { t } from "../../lib/i18n.js";
import { trackGuideLink } from "../../lib/studyguide/analytics.js";
import { P } from "../../lib/theme.js";
import { fmtMin, WEEKDAYS } from "../../lib/timetable/dates.js";
import { Sheet } from "../Sheet.jsx";
import { chipStyle, fmtDate, kindLabel, RoomAttribution, RoomPlace } from "./parts.jsx";

function datesText(dates) {
  if (dates.length <= 8) return dates.map(fmtDate).join(", ");
  return `${dates.slice(0, 3).map(fmtDate).join(", ")} ${t("+{n} more", { n: dates.length - 3 })}`;
}

function Row({ label, children }) {
  return (
    <div style={{ display: "flex", gap: 12, padding: "8px 0", borderTop: `1px solid ${P.borderLt}` }}>
      <dt style={{ width: 72, flexShrink: 0, fontSize: 12, color: P.text2 }}>{label}</dt>
      <dd style={{ margin: 0, fontSize: 14, color: P.text, minWidth: 0 }}>{children}</dd>
    </div>
  );
}

export function BlockDetailSheet({ block, view, groups, onChooseGroup, onClose }) {
  const labels = view.groupOptions[block.code]?.[block.kind] || [];
  const chosen = groups?.[block.code]?.[block.kind];
  const exams = view.exams.filter((x) => x.code === block.code);
  // The in-app study guide page; null (no link) unless the tenant has it on.
  const guideHref = guideCourseHref({ code: block.code });
  return (
    <Sheet title={block.code} onClose={onClose}>
      <p style={{ margin: guideHref ? "2px 0 0" : "2px 0 12px", fontSize: 14, color: P.text2 }}>{block.name}</p>
      {guideHref ? (
        <a
          href={guideHref}
          onClick={() => trackGuideLink("timetable", "guide")}
          style={{
            display: "inline-flex",
            alignItems: "center",
            minHeight: 44,
            marginBottom: 4,
            fontSize: 14,
            fontWeight: 600,
            color: P.link,
          }}
        >
          {t("Course info")}
        </a>
      ) : null}
      <dl style={{ margin: 0 }}>
        <Row label={kindLabel(block.kind)}>
          <span className="tum-num">
            {t(WEEKDAYS[block.weekday])} {fmtMin(block.startMin)}–{fmtMin(block.endMin)}
          </span>
          {block.groupLabel ? ` · ${t("Group {g}", { g: block.groupLabel })}` : ""}
        </Row>
        <Row label={t("Weeks")}>{block.dates.length ? datesText(block.dates) : "–"}</Row>
        {block.room ? (
          <Row label={t("Room")}>
            {block.room}
            <RoomPlace info={block.roomInfo} />
          </Row>
        ) : null}
        {exams.length ? (
          <Row label={t("Exams")}>
            {exams.map((x) => (
              <div key={x.id} className="tum-num">
                {fmtDate(x.date)} {fmtMin(x.startMin)}–{fmtMin(x.endMin)}
                {x.room ? ` · ${x.room}` : ""}
                <RoomPlace info={x.roomInfo} />
              </div>
            ))}
          </Row>
        ) : null}
      </dl>
      <RoomAttribution
        attribution={block.roomInfo?.attribution || exams.find((x) => x.roomInfo)?.roomInfo.attribution}
      />
      {labels.length >= 2 ? (
        <div style={{ marginTop: 16 }}>
          <div style={{ fontSize: 13, fontWeight: 600, color: P.ink, marginBottom: 8 }}>{t("Choose group")}</div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            {labels.map((g) => (
              <button
                key={g}
                type="button"
                aria-pressed={chosen === g}
                onClick={() => {
                  onChooseGroup(block.code, block.kind, g);
                  onClose();
                }}
                style={chipStyle(chosen === g)}
              >
                {t("Group {g}", { g })}
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </Sheet>
  );
}

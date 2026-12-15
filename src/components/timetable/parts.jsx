// Small pieces shared by the week grid, the phone day list and the sheets:
// block helpers (label, clash test, content) and the two control styles.

import { getLocale, t } from "../../lib/i18n.js";
import { _isCorporate } from "../../lib/tenantFlags.js";
import { bd, P, T } from "../../lib/theme.js";
import { fmtDayMonth, fmtMin, WEEKDAYS } from "../../lib/timetable/dates.js";
import { KIND_STYLE } from "./kindStyle.js";

// Where the room is (docs/integrations/03-spec.md §I2b): the building and a map
// link, only when a campus_rooms row exists for it (block.roomInfo).
export function RoomPlace({ info }) {
  const mapHref = typeof info?.navUrl === "string" && info.navUrl.startsWith("https://") ? info.navUrl : null;
  if (!info || (!info.buildingName && !mapHref)) return null;
  return (
    <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", columnGap: 12 }}>
      {info.buildingName ? (
        <span style={{ fontSize: 13, color: P.text2 }}>{t("Building {name}", { name: info.buildingName })}</span>
      ) : null}
      {mapHref ? (
        <a
          href={mapHref}
          target="_blank"
          rel="noopener noreferrer"
          style={{
            display: "inline-flex",
            alignItems: "center",
            minHeight: 44,
            fontSize: 14,
            fontWeight: 600,
            color: P.link,
          }}
        >
          {t("Map")}
        </a>
      ) : null}
    </div>
  );
}

// ODbL: the attribution travels with every surface that shows NavigaTUM fields.
export function RoomAttribution({ attribution }) {
  if (!attribution) return null;
  const text = /navigatum/i.test(attribution) ? t("Room data © NavigaTUM contributors (ODbL 1.0)") : attribution;
  return <p style={{ margin: "12px 0 0", fontSize: 11, color: P.text2 }}>{text}</p>;
}

// Attended entries plus the "choose a group" placeholders, one list — and,
// when the student connected TUMonline (integrations spec §I3.4), their own
// calendar's blocks (view.personal, see src/lib/timetable/personal.js).
export function planBlocks(view) {
  return [
    ...view.entries.map((b) => ({ ...b, pending: false })),
    ...view.pending.map((b) => ({ ...b, pending: true })),
    ...(view.personal || []).map((b) => ({ ...b, pending: false })),
  ];
}

export function isClashing(view, b) {
  if (b.cancelled) return false;
  return view.clashes.some(
    (c) =>
      (c.a === b.code || c.b === b.code) && c.weekday === b.weekday && b.startMin < c.endMin && c.startMin < b.endMin
  );
}

export function isExamClashing(view, x) {
  return view.examClashes.some(
    (c) => (c.a === x.code || c.b === x.code) && c.date === x.date && x.startMin < c.endMin && c.startMin < x.endMin
  );
}

export function kindLabel(kind) {
  return t(KIND_STYLE[kind]?.label || kind);
}

// The aria-label replaces the button's text, so the clash has to be in it too.
export function blockAriaLabel(b, clash = false) {
  const what = b.personal ? `${t("TUMonline")}: ${b.title}` : `${b.code} ${kindLabel(b.kind)}`;
  const base = `${what} ${t(WEEKDAYS[b.weekday])} ${fmtMin(b.startMin)}–${fmtMin(b.endMin)}`;
  const flags = [b.cancelled ? t("Cancelled") : null, clash ? t("Time clash") : null].filter(Boolean);
  return flags.length ? `${base}, ${flags.join(", ")}` : base;
}

// "12 Oct" / "12. Okt." in the student's language.
export function fmtDate(iso) {
  return fmtDayMonth(iso, getLocale());
}

export function Cue({ tone, children }) {
  const warn = tone === "clash";
  return (
    <span
      style={{
        display: "inline-flex",
        alignSelf: "flex-start",
        fontSize: 11,
        fontWeight: 700,
        fontFamily: bd,
        lineHeight: "16px",
        padding: "1px 8px",
        borderRadius: T.rPill,
        whiteSpace: "nowrap",
        background: warn ? P.redLt : P.card,
        color: warn ? P.red : P.text2,
        border: warn ? "none" : `1px dashed ${P.border}`,
      }}
    >
      {children}
    </span>
  );
}

// What a block says, wherever it is drawn. `compact` drops the room line for
// short grid blocks (the grid also sets it for a block with a pill that is under
// CUE_FULL_HEIGHT tall, see WeekGrid.jsx). `shortCue` is for grid lanes: "⚠ Zeitüberschneidung" is
// 137px and a clashing block always shares its day column with another one.
//
// A 60-min grid block is 54px tall (0.9px/min) and clips (overflow hidden):
// code + kind + cue on three lines need ~62px, so the "Gruppe wählen" /
// "⚠ Clash" pill was cut off. A compact block that carries a cue puts code and
// kind on ONE line (ellipsis when the lane is narrow); the full kind stays in
// the aria-label and the detail sheet.
// A TUMonline block (b.personal) is labelled with its own title and carries no
// kind colour (DESIGN.md: one signal per channel); a cancelled one is struck through.
export function BlockContent({ b, clash, compact, shortCue }) {
  const ks = KIND_STYLE[b.kind] || KIND_STYLE.lecture;
  const strike = b.cancelled ? { textDecoration: "line-through" } : null;
  const code = (
    <span style={{ fontSize: 12, fontWeight: 700, color: P.ink, lineHeight: 1.3, ...strike }}>
      {b.personal ? b.title : b.code}
    </span>
  );
  const kind = b.personal ? t("TUMonline") : `${kindLabel(b.kind)}${b.groupLabel ? ` · ${b.groupLabel}` : ""}`;
  const kindStyle = { fontSize: 11, fontWeight: 600, color: b.personal ? P.text2 : ks.ink, lineHeight: 1.3 };
  return (
    <>
      {compact && (clash || b.pending) ? (
        <span
          data-block-line=""
          style={{
            display: "block",
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
            lineHeight: 1.3,
          }}
        >
          {code}
          <span style={kindStyle}> · {kind}</span>
        </span>
      ) : (
        <>
          {code}
          <span style={kindStyle}>{kind}</span>
        </>
      )}
      {!compact && b.room ? (
        <span
          style={{
            fontSize: 11,
            color: P.text2,
            lineHeight: 1.3,
            // In the grid, with a pill below it, the room stays on one line, so a long room
            // name in a narrow lane cannot push the pill out of the block.
            ...(shortCue && (clash || b.pending)
              ? { whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }
              : null),
          }}
        >
          {b.room}
        </span>
      ) : null}
      {clash ? <Cue tone="clash">{t(shortCue ? "⚠ Clash" : "⚠ Time clash")}</Cue> : null}
      {b.pending ? <Cue tone="pending">{t("Choose group")}</Cue> : null}
    </>
  );
}

// The block surface itself: white card with the kind tint laid over it. No
// coloured edge: Cool mist carries the kind in tint + label, never a stripe.
// The clash ring is a box-shadow, not an outline: an inline outline would
// override the global :focus-visible outline and hide the keyboard focus.
// Flat themes strip box-shadow with !important, so there the ring is also a
// real border. (Pending blocks never clash: they are not attended.)
export function blockSurface(b, clash) {
  if (b.personal) return personalSurface(clash);
  const ks = KIND_STYLE[b.kind] || KIND_STYLE.lecture;
  return {
    backgroundColor: P.card,
    backgroundImage: `linear-gradient(${ks.bg}, ${ks.bg})`,
    border: clash && _isCorporate ? `1.5px solid ${P.red}` : b.pending ? `1px dashed ${P.border}` : "none",
    borderRadius: T.rSm,
    boxShadow: clash ? `0 0 0 1.5px ${P.red}, ${T.shadowCard}` : T.shadowCard,
    fontFamily: bd,
    textAlign: "left",
    cursor: "pointer",
    display: "flex",
    flexDirection: "column",
    gap: 2,
  };
}

// A TUMonline block: outlined, not filled — 1.5px dashed P.border on P.card,
// no kind tint (integrations spec §I3.4). It opens no detail sheet.
function personalSurface(clash) {
  return {
    backgroundColor: P.card,
    border: `1.5px dashed ${clash ? P.red : P.border}`,
    borderRadius: T.rSm,
    boxShadow: "none",
    fontFamily: bd,
    textAlign: "left",
    cursor: "default",
    display: "flex",
    flexDirection: "column",
    gap: 2,
  };
}

// Selectable chip (term, column, group, day): brand fill when on, ghost off.
export function chipStyle(on) {
  return {
    minHeight: 44,
    padding: "0 16px",
    borderRadius: T.rPill,
    border: on ? "1px solid transparent" : `1px solid ${P.border}`,
    background: on ? P.brandFill : P.card,
    color: on ? "#fff" : P.text,
    fontFamily: bd,
    fontSize: 13,
    fontWeight: 600,
    cursor: "pointer",
    whiteSpace: "nowrap",
    flexShrink: 0,
  };
}

// A function, like everything here that reads P: P is re-coloured at runtime.
export function ghostBtnStyle() {
  return {
    minHeight: 44,
    padding: "0 16px",
    borderRadius: T.rBtn,
    border: `1px solid ${P.border}`,
    background: "transparent",
    color: P.text,
    fontFamily: bd,
    fontSize: 13,
    fontWeight: 600,
    cursor: "pointer",
    whiteSpace: "nowrap",
  };
}

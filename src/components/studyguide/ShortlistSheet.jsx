// The shortlist (06-spec §4.2, S-17). Built on the shared Sheet: a bottom
// sheet on phone, a centred dialog on desktop. Codes no longer in the index
// are struck through with their own Remove. One filled button, "Send to
// planner" → /<slug>?shortlist=<codes> (live codes only).

import { Link, useNavigate } from "react-router-dom";
import { localizeEntity, t } from "../../lib/i18n.js";
import { trackGuideAction } from "../../lib/studyguide/analytics.js";
import { courseHref } from "../../lib/studyguide/paths.js";
import { partitionShortlist } from "../../lib/studyguide/shortlist.js";
import { bd, P } from "../../lib/theme.js";
import { Sheet } from "../Sheet.jsx";
import { filledButtonStyle, ghostButtonStyle } from "./GuideParts.jsx";

const rowStyle = {
  display: "flex",
  alignItems: "center",
  gap: 10,
  padding: "6px 0",
  borderBottom: `1px solid ${P.borderLt}`,
  fontFamily: bd,
  fontSize: 14,
};

function RemoveButton({ code, onRemove }) {
  return (
    <button
      type="button"
      onClick={() => onRemove(code)}
      aria-label={`${t("Remove")} ${code}`}
      style={{ ...ghostButtonStyle(), border: "none", background: "transparent", color: P.cyanDk, flexShrink: 0 }}
    >
      {t("Remove")}
    </button>
  );
}

function LiveRow({ slug, code, row, onRemove, onNavigate }) {
  return (
    <li style={rowStyle}>
      <Link
        to={courseHref(slug, code)}
        onClick={onNavigate}
        style={{ flex: "1 1 auto", minWidth: 0, color: P.ink, textDecoration: "none" }}
      >
        <span className="tum-num" style={{ color: P.text2, fontWeight: 700, marginRight: 8 }}>
          {code}
        </span>
        {row ? localizeEntity(row, ["name"]).name : null}
      </Link>
      <RemoveButton code={code} onRemove={onRemove} />
    </li>
  );
}

function StaleRow({ code, onRemove }) {
  return (
    <li style={rowStyle}>
      <span style={{ flex: "1 1 auto", minWidth: 0, color: P.text3 }}>
        <s className="tum-num">{code}</s> <span style={{ fontSize: 13 }}>{t("No longer in the catalogue")}</span>
      </span>
      <RemoveButton code={code} onRemove={onRemove} />
    </li>
  );
}

/**
 * @param rowsByCode Map<code,row> of the loaded index, or null while it loads
 *                   (then nothing is marked stale).
 */
export function ShortlistSheet({ slug, shortlist, rowsByCode, onClose }) {
  const navigate = useNavigate();
  // Until the index has loaded nothing can be called stale.
  const { live, stale } = rowsByCode
    ? partitionShortlist(shortlist.codes, rowsByCode)
    : { live: shortlist.codes, stale: [] };
  const empty = shortlist.codes.length === 0;
  const send = () => {
    trackGuideAction("send_to_planner");
    onClose();
    navigate(`/${slug}?shortlist=${live.map(encodeURIComponent).join(",")}`);
  };
  return (
    <Sheet
      title={t("Shortlist")}
      onClose={onClose}
      footer={
        live.length ? (
          <button type="button" style={{ ...filledButtonStyle(), marginLeft: "auto" }} onClick={send}>
            {t("Send to planner")}
          </button>
        ) : null
      }
    >
      {empty ? (
        <p style={{ margin: "12px 0 0", fontSize: 14, color: P.text2 }}>
          {t("Nothing shortlisted yet. Tap ☆ on any course.")}
        </p>
      ) : (
        <ul aria-label={t("Shortlisted courses")} style={{ listStyle: "none", margin: "12px 0 0", padding: 0 }}>
          {live.map((code) => (
            <LiveRow
              key={code}
              slug={slug}
              code={code}
              row={rowsByCode?.get(code)}
              onRemove={shortlist.remove}
              onNavigate={onClose}
            />
          ))}
          {stale.map((code) => (
            <StaleRow key={code} code={code} onRemove={shortlist.remove} />
          ))}
        </ul>
      )}
      <p style={{ margin: "12px 0 0", fontSize: 13, color: P.text3 }}>
        {shortlist.persisted ? t("Saved on this device only.") : t("Not saved on this device")}
      </p>
    </Sheet>
  );
}

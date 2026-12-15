// "Shortlist (n)" in the ChromeBar actions slot (06-spec §4.2). Ghost button
// (the chrome's one filled button is not this); opens ShortlistSheet. Focus
// returns here when the sheet closes (the Sheet restores it).

import { useMemo, useState } from "react";
import { t } from "../../lib/i18n.js";
import { P } from "../../lib/theme.js";
import { ghostButtonStyle, useGuide } from "./GuideParts.jsx";
import { ShortlistSheet } from "./ShortlistSheet.jsx";

export function ShortlistButton() {
  const { slug, index, shortlist } = useGuide();
  const [open, setOpen] = useState(false);
  const rows = index.status === "ready" ? index.data.courses : null;
  const rowsByCode = useMemo(() => (rows ? new Map(rows.map((r) => [r.code, r])) : null), [rows]);
  const n = shortlist.codes.length;
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        style={{ ...ghostButtonStyle(), flexShrink: 0, padding: "0 12px", whiteSpace: "nowrap" }}
      >
        <span aria-hidden="true" style={{ color: n ? P.cyanDk : P.text2, marginRight: 6 }}>
          {n ? "★" : "☆"}
        </span>
        {t("Shortlist ({n})", { n })}
      </button>
      {open ? (
        <ShortlistSheet slug={slug} shortlist={shortlist} rowsByCode={rowsByCode} onClose={() => setOpen(false)} />
      ) : null}
    </>
  );
}

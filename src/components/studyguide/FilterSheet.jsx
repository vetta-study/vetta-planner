// The phone filter sheet (06-spec §4.2, R36): the shared Sheet primitive
// (focus trap, Escape, focus return) with a sticky footer —
// [Reset] ghost · [Show {n} courses] filled.

import { t } from "../../lib/i18n.js";
import { Sheet } from "../Sheet.jsx";
import { filledButtonStyle, ghostButtonStyle } from "./GuideParts.jsx";

export function FilterSheet({ onClose, onReset, resultCount, children }) {
  return (
    <Sheet
      title={t("Filter")}
      onClose={onClose}
      footer={
        <>
          <button type="button" style={ghostButtonStyle()} onClick={onReset}>
            {t("Reset")}
          </button>
          <button type="button" style={filledButtonStyle()} onClick={onClose}>
            {t("Show {n} courses", { n: resultCount })}
          </button>
        </>
      }
    >
      <div style={{ marginTop: 12 }}>{children}</div>
    </Sheet>
  );
}

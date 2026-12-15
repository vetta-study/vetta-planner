import { t } from "../../lib/i18n.js";
import { bd, P } from "../../lib/theme.js";

export function PrereqTree({ prereqs, catalogue, depth = 0 }) {
  if (!prereqs || prereqs.length === 0) return null;
  return (
    <div style={{ paddingLeft: depth * 14 }}>
      {prereqs.map((code) => {
        const course = catalogue?.find((c) => c.code === code) ?? null;
        const childPrereqs = depth < 1 && course?.prereqs?.length > 0 ? course.prereqs : [];
        return (
          <div key={code} style={{ marginBottom: 2 }}>
            <div
              style={{ display: "flex", alignItems: "baseline", gap: 4, fontSize: 10, fontFamily: bd, color: P.text2 }}
            >
              {depth > 0 && <span style={{ color: P.text3, flexShrink: 0 }}>└</span>}
              <span style={{ fontFamily: "monospace", color: P.ink, fontWeight: 700 }}>{code}</span>
              {course && <span style={{ color: P.text2 }}>{course.name}</span>}
              {!course && <span style={{ color: P.text3, fontStyle: "italic" }}>{t("not in catalogue")}</span>}
            </div>
            {childPrereqs.length > 0 && <PrereqTree prereqs={childPrereqs} catalogue={catalogue} depth={depth + 1} />}
          </div>
        );
      })}
    </div>
  );
}

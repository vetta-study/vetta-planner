// Side-by-side Plan A / Plan B comparison overlay — replaces the old
// single-column tab view with delta-aware grids (diffPlans) and an EC
// comparison strip (per-column on TUM, per-category elsewhere).
import { memo, useEffect, useRef, useState } from "react";
import { t } from "../lib/i18n.js";
import { diffPlans, ecBuckets, ecRangeLabel, ecSummaryData, quartersForYear } from "../lib/planHelpers.js";
import { _isTUM, qLabel } from "../lib/tenantFlags.js";
import { bd, hd, P, T, Z } from "../lib/theme.js";
import { SemesterGrid } from "./SemesterGrid.jsx";

export const ComparePlans = memo(function ComparePlans({
  planA,
  planB,
  totECA,
  totECB,
  trackName,
  profileName,
  catalogue,
  liveValidation,
  validationB,
  onClose,
  onChooseA,
  onChooseB,
  embedded = false,
}) {
  var [yvC, setYvC] = useState(1);
  var closeBtnRef = useRef(null);
  useEffect(() => {
    if (!embedded) closeBtnRef.current?.focus();
  }, [embedded]);
  var delta = diffPlans(planA, planB || []);
  var onlyACodes = new Set(delta.onlyA.map((p) => p.course.code));
  var onlyBCodes = new Set(delta.onlyB.map((p) => p.course.code));
  var movedCodes = delta.movedQ.map((m) => m.code);
  var movedByCode = {};
  delta.movedQ.forEach((m) => {
    movedByCode[m.code] = `${qLabel(m.qA)} → ${qLabel(m.qB)}`;
  });
  function deltaLabelA(code) {
    if (movedByCode[code]) return movedByCode[code];
    if (onlyACodes.has(code)) return t("A only");
    return null;
  }
  function deltaLabelB(code) {
    if (movedByCode[code]) return movedByCode[code];
    if (onlyBCodes.has(code)) return t("B only");
    return null;
  }

  var qNums = quartersForYear(_isTUM, yvC);
  var summaryA = ecSummaryData(liveValidation);
  var summaryB = ecSummaryData(validationB);
  var hasColumns = !!(summaryA?.columns && summaryA.columns.length > 0);
  var bucketsA = ecBuckets(summaryA, { columns: hasColumns });
  var bucketsB = ecBuckets(summaryB, { columns: hasColumns });

  var body = (
    <>
      {!embedded && (
        <div
          style={{
            background: P.card,
            borderBottom: `1px solid ${P.border}`,
            padding: "0 20px",
            height: 56,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            position: "sticky",
            top: 0,
            zIndex: Z.sticky,
            flexShrink: 0,
          }}
        >
          <div style={{ fontSize: 15, fontWeight: 700, color: P.navy, fontFamily: hd }}>{t("Compare plans")}</div>
          <button
            type="button"
            ref={closeBtnRef}
            onClick={onClose}
            style={{
              padding: "6px 14px",
              borderRadius: T.rMd,
              background: "none",
              border: `1.5px solid ${P.border}`,
              color: P.text2,
              fontSize: 12,
              fontWeight: 700,
              cursor: "pointer",
              fontFamily: bd,
            }}
          >
            {t("Close ×")}
          </button>
        </div>
      )}

      <div
        style={{
          maxWidth: 1400,
          margin: "0 auto",
          padding: embedded ? "0" : "18px 16px",
          width: "100%",
          boxSizing: "border-box",
        }}
      >
        {_isTUM && (
          <div
            role="tablist"
            aria-label={t("Compare year")}
            className="year-tabs"
            style={{
              display: "inline-flex",
              marginBottom: 16,
              background: P.card,
              borderRadius: T.rMd,
              border: `1px solid ${P.borderLt}`,
              overflow: "hidden",
              width: "100%",
              maxWidth: 380,
            }}
          >
            {[
              { y: 1, l: t("Year 1") },
              { y: 2, l: t("Year 2") },
            ].map((item) => (
              <button
                key={item.y}
                type="button"
                role="tab"
                aria-selected={yvC === item.y}
                onClick={() => setYvC(item.y)}
                style={{
                  flex: 1,
                  padding: "10px 16px",
                  fontSize: 13,
                  fontWeight: 700,
                  cursor: "pointer",
                  border: "none",
                  fontFamily: bd,
                  background: yvC === item.y ? P.navy : P.card,
                  color: yvC === item.y ? "#fff" : P.text2,
                }}
              >
                {item.l}
              </button>
            ))}
          </div>
        )}

        {/* EC comparison strip */}
        <div
          aria-live="polite"
          style={{
            background: P.card,
            borderRadius: T.rCard,
            padding: 14,
            border: `1px solid ${P.borderLt}`,
            marginBottom: 16,
            overflowX: "auto",
          }}
        >
          <div
            className="cmp-ec-row"
            style={{
              display: "flex",
              fontSize: 10,
              fontWeight: 800,
              color: P.text3,
              fontFamily: bd,
              textTransform: "uppercase",
              letterSpacing: 0.5,
              marginBottom: 8,
              minWidth: 480,
            }}
          >
            <div style={{ flex: 2 }}>{t("Category")}</div>
            <div style={{ flex: 1, textAlign: "right" }}>{t("Plan A")}</div>
            <div style={{ flex: 1, textAlign: "right" }}>{t("Plan B")}</div>
            <div style={{ flex: 1, textAlign: "right" }}>{t("Range")}</div>
          </div>
          <div
            className="cmp-ec-row"
            style={{
              display: "flex",
              fontSize: 13,
              fontWeight: 700,
              color: P.ink,
              fontFamily: bd,
              padding: "6px 0",
              borderTop: `1px solid ${P.borderLt}`,
              minWidth: 480,
            }}
          >
            <div style={{ flex: 2 }}>{t("Total EC")}</div>
            <div className="tum-num" style={{ flex: 1, textAlign: "right", color: P.navy }}>
              {(totECA || 0).toFixed(1)}
            </div>
            <div className="tum-num" style={{ flex: 1, textAlign: "right", color: P.planB }}>
              {(totECB || 0).toFixed(1)}
            </div>
            <div style={{ flex: 1, textAlign: "right", color: P.text3 }}>—</div>
          </div>
          {bucketsA.map((bucket) => {
            var bucketB = bucketsB.find((b) => b.id === bucket.id);
            return (
              <div
                key={bucket.id}
                className="cmp-ec-row"
                style={{
                  display: "flex",
                  fontSize: 12,
                  color: P.text2,
                  fontFamily: bd,
                  padding: "5px 0",
                  borderTop: `1px solid ${P.borderLt}`,
                  minWidth: 480,
                }}
              >
                <div style={{ flex: 2 }}>{bucket.label}</div>
                <div className="tum-num" style={{ flex: 1, textAlign: "right" }}>
                  {bucket.ec.toFixed(1)}
                </div>
                <div className="tum-num" style={{ flex: 1, textAlign: "right" }}>
                  {(bucketB ? bucketB.ec : 0).toFixed(1)}
                </div>
                <div style={{ flex: 1, textAlign: "right", color: P.text3 }}>
                  {ecRangeLabel(bucket.min, bucket.max)}
                </div>
              </div>
            );
          })}
        </div>

        <div className="grid2" style={{ gap: 24, alignItems: "start" }}>
          <div>
            <div
              style={{
                background: P.navy,
                borderRadius: T.rMd,
                padding: "10px 16px",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                marginBottom: 12,
              }}
            >
              <div>
                <div style={{ fontSize: 14, fontWeight: 800, color: "#fff", fontFamily: hd }}>{t("Plan A")}</div>
                <div style={{ fontSize: 11, color: "rgba(255,255,255,.6)", fontFamily: bd, marginTop: 1 }}>
                  {t("{count} courses · {ec} EC", { count: planA.length, ec: totECA.toFixed(1) }) +
                    (trackName ? ` · ${trackName}` : "") +
                    (profileName ? ` · ${profileName}` : "")}
                </div>
              </div>
              <div style={{ fontSize: 24, fontWeight: 900, color: P.cyanDk, fontFamily: hd }}>{totECA.toFixed(0)}</div>
            </div>
            <SemesterGrid
              plan={planA}
              qNums={qNums}
              readOnly
              accent={P.navy}
              catalogue={catalogue}
              emptyLabel={t("No courses")}
              deltaLabel={deltaLabelA}
              highlightCodes={movedCodes}
            />
          </div>

          <div>
            {planB ? (
              <>
                <div
                  style={{
                    background: P.planB,
                    borderRadius: T.rMd,
                    padding: "10px 16px",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    marginBottom: 12,
                  }}
                >
                  <div>
                    <div style={{ fontSize: 14, fontWeight: 800, color: "#fff", fontFamily: hd }}>{t("Plan B")}</div>
                    <div style={{ fontSize: 11, color: "rgba(255,255,255,.6)", fontFamily: bd, marginTop: 1 }}>
                      {t("{count} courses · {ec} EC", { count: planB.length, ec: totECB.toFixed(1) })}
                    </div>
                  </div>
                  <div style={{ fontSize: 24, fontWeight: 900, color: "rgba(255,255,255,.8)", fontFamily: hd }}>
                    {totECB.toFixed(0)}
                  </div>
                </div>
                <SemesterGrid
                  plan={planB}
                  qNums={qNums}
                  readOnly
                  accent={P.planB}
                  catalogue={catalogue}
                  emptyLabel={t("No courses")}
                  deltaLabel={deltaLabelB}
                  highlightCodes={movedCodes}
                />
              </>
            ) : (
              <div style={{ fontSize: 13, color: P.text3, fontFamily: bd, textAlign: "center", padding: "40px 0" }}>
                {t("Plan B not set up yet")}
              </div>
            )}
          </div>
        </div>
      </div>

      {!embedded && planB && planB.length > 0 && (
        <div
          style={{
            borderTop: `2px solid ${P.border}`,
            background: P.card,
            padding: "18px 24px",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 20,
            flexWrap: "wrap",
            flexShrink: 0,
          }}
        >
          <span style={{ fontSize: 13, fontWeight: 700, color: P.text3, fontFamily: bd }}>
            {t("Which plan do you want to keep?")}
          </span>
          <button
            type="button"
            onClick={onChooseA}
            style={{
              padding: "11px 28px",
              borderRadius: T.rMd,
              border: `2px solid ${P.navy}`,
              background: P.bg,
              color: P.navy,
              fontSize: 14,
              fontWeight: 700,
              cursor: "pointer",
              fontFamily: bd,
              minWidth: 160,
            }}
          >
            {t("Choose Plan A")}
          </button>
          <button
            type="button"
            onClick={onChooseB}
            style={{
              padding: "11px 28px",
              borderRadius: T.rMd,
              border: "none",
              background: P.planB,
              color: "#fff",
              fontSize: 14,
              fontWeight: 700,
              cursor: "pointer",
              fontFamily: bd,
              minWidth: 160,
            }}
          >
            {t("Choose Plan B")}
          </button>
        </div>
      )}
    </>
  );

  if (embedded) return body;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t("Compare plans")}
      style={{
        position: "fixed",
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        background: P.bg,
        zIndex: Z.overlay,
        overflowY: "auto",
        display: "flex",
        flexDirection: "column",
      }}
    >
      {body}
    </div>
  );
});

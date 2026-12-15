import { useState } from "react";
import { FEEDBACK_URL } from "../lib/env.js";
import { t } from "../lib/i18n.js";
import { _hydratedDisplayConfig } from "../lib/tenantFlags.js";
import { bd, hd, P, T } from "../lib/theme.js";
import { dvh } from "../lib/viewportUnits.js";
import { ValidationReport } from "./ValidationReport.jsx";

// ─── SVG icons ────────────────────────────────────────────────────────────────
export function IconBlocked({ size = 20, color = "white" }) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <circle cx="10" cy="10" r="8.5" stroke={color} strokeWidth="1.5" opacity="0.9" />
      <path d="M6.5 6.5l7 7M13.5 6.5l-7 7" stroke={color} strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

function IconSend({ size = 20, color = "white" }) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <path
        d="M17 3L2.5 9l5 2 2 5L17 3z"
        stroke={color}
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

// ─── Main modal ───────────────────────────────────────────────────────────────
export var SubmitModal = ({ submitted, confirmResubmit, hideReview, onClose, validation, onConfirmSubmit }) => {
  var [acked, setAcked] = useState(false);
  var [submitting, setSubmitting] = useState(false);
  var [submitErr, setSubmitErr] = useState("");

  // Submission gate drives the modal state.
  const gate = validation?.gate;
  const blocked = gate ? gate.status === "blocked" : validation?.hasBlockingErrors;
  // Acknowledge: advisory warnings the student must confirm before submitting.
  // Once submitted, the confirmation screen takes over.
  const needsAck = gate && gate.status === "acknowledge" && !submitted;
  // Resubmit: student already has a submitted plan and the current plan is
  // clean (no advisory warnings) — still require an explicit Submit/Cancel
  // so re-pressing the header button can never silently resubmit.
  const needsResubmitConfirm = !blocked && !needsAck && !!confirmResubmit;

  function handleConfirm() {
    if (submitting || !onConfirmSubmit) return;
    if (needsAck && !acked) return;
    setSubmitting(true);
    setSubmitErr("");
    Promise.resolve(onConfirmSubmit())
      .catch((e) =>
        setSubmitErr(
          t("Could not submit plan: {message}", {
            message: e?.message ? e.message : t("Unknown error"),
          })
        )
      )
      .finally(() => setSubmitting(false));
  }

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: modal backdrop
    <div
      role="presentation"
      onClick={onClose}
      onKeyDown={(e) => {
        if (e.key === "Escape") onClose();
      }}
      style={{
        position: "fixed",
        inset: 0,
        background: "rgba(12,35,64,0.5)",
        zIndex: 1200,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "20px 16px",
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={hideReview ? t("Submit study plan") : t("Submit study plan for review")}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
        style={{
          background: P.card,
          borderRadius: T.rModal,
          width: "100%",
          maxWidth: 540,
          // Flex column, body scrolls: a subtracted body height guessed the
          // header at 100px when it is ~150px with its description, which cut
          // the buttons off on a phone. dvh, not vh: iOS vh ignores the toolbars.
          maxHeight: dvh(90),
          display: "flex",
          flexDirection: "column",
          boxShadow: T.shadowModal,
          overflow: "hidden",
        }}
      >
        {/* Header */}
        <div style={{ background: blocked ? P.red : P.navy, padding: "24px 28px 20px", flexShrink: 0 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 14, marginBottom: blocked ? 0 : 10 }}>
            <div
              style={{
                width: 38,
                height: 38,
                borderRadius: T.rMd,
                background: "rgba(255,255,255,0.15)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                flexShrink: 0,
              }}
            >
              {blocked ? <IconBlocked size={20} /> : <IconSend size={20} />}
            </div>
            <h2 style={{ fontSize: 17, fontWeight: 700, color: "#fff", fontFamily: hd, margin: 0 }}>
              {blocked
                ? t("Submission Requirements Not Met")
                : needsAck
                  ? t("Review Advisory Remarks")
                  : needsResubmitConfirm
                    ? t("Submit Plan Again?")
                    : submitted
                      ? hideReview
                        ? t("Plan Submitted")
                        : t("Submitted for Review")
                      : t("Submit Your Study Plan")}
            </h2>
          </div>
          {!blocked && !needsAck && !needsResubmitConfirm && !submitted && (
            <p
              style={{
                fontSize: 12,
                color: "rgba(255,255,255,0.75)",
                fontFamily: bd,
                lineHeight: 1.6,
                margin: "10px 0 0",
              }}
            >
              {hideReview
                ? t("This records your final study plan. You can keep editing and submit again to update it.")
                : t(
                    "Your plan will be sent to your programme's admin team for review. You'll be notified in your inbox once they make a decision."
                  )}
            </p>
          )}
        </div>

        {/* Body */}
        <div
          style={{
            padding: "20px 28px 24px",
            overflowY: "auto",
            flex: "1 1 auto",
            minHeight: 0,
            overscrollBehavior: "contain",
          }}
        >
          {/* Validation report */}
          {validation && <ValidationReport validation={validation} />}

          {/* Blocked state — cannot submit */}
          {blocked && (
            <p style={{ fontSize: 13, color: P.text2, fontFamily: bd, lineHeight: 1.6, margin: "0 0 16px" }}>
              {t(
                "Please address all mandatory items listed above before submitting your plan. The study plan must satisfy all programme requirements before it can be submitted for review."
              )}
            </p>
          )}

          {/* Acknowledge state — advisory warnings, confirm before submitting */}
          {needsAck && (
            <>
              <p style={{ fontSize: 13, color: P.text2, fontFamily: bd, lineHeight: 1.6, margin: "0 0 14px" }}>
                {t(
                  "Your plan meets all mandatory requirements but has the advisory remarks listed above. You can still submit it for review. Please confirm you have read them."
                )}
              </p>
              <label
                style={{
                  display: "flex",
                  alignItems: "flex-start",
                  gap: 10,
                  background: P.bg,
                  border: `1.5px solid ${acked ? P.cyanMd : P.border}`,
                  borderRadius: T.rMd,
                  padding: "12px 14px",
                  marginBottom: 14,
                  cursor: "pointer",
                }}
              >
                <input
                  type="checkbox"
                  checked={acked}
                  onChange={(e) => setAcked(e.target.checked)}
                  style={{ marginTop: 2, width: 16, height: 16, cursor: "pointer", flexShrink: 0 }}
                />
                <span style={{ fontSize: 12.5, color: P.text2, fontFamily: bd, lineHeight: 1.55 }}>
                  {hideReview
                    ? t("I have read the advisory remarks above.")
                    : t(
                        "I have read the advisory remarks above and understand my plan may need adjustment before final approval."
                      )}
                </span>
              </label>

              {submitErr && (
                <p style={{ fontSize: 12, color: P.red, fontFamily: bd, margin: "0 0 12px" }}>{submitErr}</p>
              )}

              <button
                type="button"
                onClick={handleConfirm}
                disabled={!acked || submitting}
                style={{
                  width: "100%",
                  height: 42,
                  borderRadius: T.rMd,
                  border: "none",
                  background: !acked || submitting ? P.border : P.navy,
                  color: !acked || submitting ? P.text3 : "#fff",
                  fontSize: 13,
                  fontWeight: 700,
                  cursor: !acked || submitting ? "not-allowed" : "pointer",
                  fontFamily: bd,
                  marginBottom: 12,
                }}
              >
                {submitting ? t("Submitting…") : hideReview ? t("Submit the Plan") : t("Submit for Review")}
              </button>
            </>
          )}

          {/* Resubmit confirmation — plan already submitted once, ask before overwriting it */}
          {needsResubmitConfirm && (
            <>
              <p style={{ fontSize: 13, color: P.text2, fontFamily: bd, lineHeight: 1.6, margin: "0 0 16px" }}>
                {t(
                  "You already submitted a plan. Submitting again will replace it with your current plan. Do you want to continue?"
                )}
              </p>

              {submitErr && (
                <p style={{ fontSize: 12, color: P.red, fontFamily: bd, margin: "0 0 12px" }}>{submitErr}</p>
              )}

              <div style={{ display: "flex", gap: 10, marginBottom: 12 }}>
                <button
                  type="button"
                  onClick={onClose}
                  disabled={submitting}
                  style={{
                    flex: 1,
                    height: 42,
                    borderRadius: T.rMd,
                    border: `1px solid ${P.border}`,
                    background: P.card,
                    color: P.text2,
                    fontSize: 13,
                    fontWeight: 600,
                    cursor: submitting ? "not-allowed" : "pointer",
                    fontFamily: bd,
                  }}
                >
                  {t("Cancel")}
                </button>
                <button
                  type="button"
                  onClick={handleConfirm}
                  disabled={submitting}
                  style={{
                    flex: 1,
                    height: 42,
                    borderRadius: T.rMd,
                    border: "none",
                    background: submitting ? P.border : P.navy,
                    color: submitting ? P.text3 : "#fff",
                    fontSize: 13,
                    fontWeight: 700,
                    cursor: submitting ? "not-allowed" : "pointer",
                    fontFamily: bd,
                  }}
                >
                  {submitting ? t("Submitting…") : t("Submit Again")}
                </button>
              </div>
            </>
          )}

          {/* Submitted confirmation (only if not blocked) */}
          {!blocked && !needsResubmitConfirm && submitted && (
            <div
              style={{
                background: P.greenLt,
                border: `1.5px solid ${P.greenBd}`,
                borderRadius: T.rMd,
                padding: "14px 16px",
                marginBottom: 16,
              }}
            >
              <div style={{ fontSize: 13, fontWeight: 700, color: P.green, marginBottom: 4, fontFamily: bd }}>
                {hideReview ? t("Plan submitted") : t("Your plan is in the review queue")}
              </div>
              <p style={{ fontSize: 12, color: P.text2, fontFamily: bd, margin: 0, lineHeight: 1.6 }}>
                {hideReview
                  ? t("You can keep editing your plan and submit again to update it.")
                  : t(
                      "You can keep editing your plan while it's pending. We'll let you know the decision in your inbox. You won't be able to submit again until this review is complete."
                    )}
              </p>
            </div>
          )}

          {(_hydratedDisplayConfig.feedbackUrl || FEEDBACK_URL) && (
            <a
              href={_hydratedDisplayConfig.feedbackUrl || FEEDBACK_URL}
              target="_blank"
              rel="noopener noreferrer"
              style={{
                display: "block",
                textAlign: "center",
                fontSize: 11,
                color: P.text3,
                fontFamily: bd,
                textDecoration: "none",
                marginBottom: 10,
              }}
            >
              {t("Help improve AE Planner: share your feedback →")}
            </a>
          )}

          {/* Close (Cancel/Submit Again above already covers this in the resubmit-confirm state) */}
          {!needsResubmitConfirm && (
            <button
              type="button"
              onClick={onClose}
              style={{
                width: "100%",
                height: 40,
                borderRadius: T.rMd,
                border: `1px solid ${P.border}`,
                background: P.card,
                color: P.text2,
                fontSize: 13,
                fontWeight: 600,
                cursor: "pointer",
                fontFamily: bd,
              }}
            >
              {blocked ? t("Return to Plan") : t("Close")}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

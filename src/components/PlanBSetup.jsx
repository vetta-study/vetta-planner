// Plan B setup form — shown in the Configure overlay when planB is null.
// TUM's pillar is auto-assigned (no student choice, mirrors Plan A's own
// onboarding) so track/profile pickers are hidden there; only the three CTAs
// (AI generate / clone A / blank) render. Non-TUM tenants keep the pickers.
import { TRACKS as TRACKS_STATIC } from "../data/index.js";
import { t } from "../lib/i18n.js";
import { _isTUM } from "../lib/tenantFlags.js";
import { bd, hd, P, T } from "../lib/theme.js";
import { trackEvent } from "../lib/track.js";
import { Btn } from "./ui/Btn.jsx";

var TRACKS = TRACKS_STATIC;

export function PlanBSetup({
  effectiveTrackB,
  effectiveProfileB,
  setTrackB,
  setProfileB,
  setPlanB,
  planA,
  mkPlan,
  askAI,
  n,
  intakeOffset,
}) {
  var ready = _isTUM || (!!effectiveTrackB && !!effectiveProfileB);
  return (
    <div
      style={{ background: P.planBLt, borderRadius: T.rCard, padding: "22px 24px", border: `1.5px solid ${P.planBBd}` }}
    >
      <div style={{ fontSize: 15, fontWeight: 700, color: P.planB, fontFamily: hd, marginBottom: 4 }}>
        {t("Set up Plan B")}
      </div>
      <p style={{ fontSize: 13, color: P.text2, fontFamily: bd, marginBottom: 18, lineHeight: 1.6 }}>
        {_isTUM
          ? t("Generate an alternative plan to compare with Plan A.")
          : t("Pick a track and profile to compare with Plan A.")}
      </p>

      {!_isTUM && (
        <>
          <div style={{ marginBottom: 14 }}>
            <div
              style={{
                fontSize: 11,
                fontWeight: 700,
                color: P.text3,
                fontFamily: bd,
                letterSpacing: 1,
                textTransform: "uppercase",
                marginBottom: 8,
              }}
            >
              {t("Track")}
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {Object.entries(TRACKS).map(([k, v]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => {
                    setTrackB(k);
                    var keys = Object.keys(TRACKS[k]?.profiles || {});
                    if (keys.length) setProfileB(keys[0]);
                  }}
                  style={{
                    background: effectiveTrackB === k ? P.planB : P.card,
                    color: effectiveTrackB === k ? "#fff" : P.ink,
                    border: `1.5px solid ${effectiveTrackB === k ? P.planB : P.border}`,
                    borderRadius: T.rMd,
                    padding: "10px 14px",
                    cursor: "pointer",
                    textAlign: "left",
                    fontFamily: bd,
                    fontSize: 13,
                    fontWeight: effectiveTrackB === k ? 700 : 500,
                  }}
                >
                  {v.name}
                </button>
              ))}
            </div>
          </div>

          {effectiveTrackB && TRACKS[effectiveTrackB] && (
            <div style={{ marginBottom: 20 }}>
              <div
                style={{
                  fontSize: 11,
                  fontWeight: 700,
                  color: P.text3,
                  fontFamily: bd,
                  letterSpacing: 1,
                  textTransform: "uppercase",
                  marginBottom: 8,
                }}
              >
                {t("Profile")}
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {Object.entries(TRACKS[effectiveTrackB].profiles).map(([k, v]) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setProfileB(k)}
                    style={{
                      background: effectiveProfileB === k ? P.planB : P.card,
                      color: effectiveProfileB === k ? "#fff" : P.text,
                      border: `1.5px solid ${effectiveProfileB === k ? P.planB : P.borderLt}`,
                      borderRadius: T.rMd,
                      padding: "10px 14px",
                      cursor: "pointer",
                      textAlign: "left",
                      fontFamily: bd,
                      fontSize: 13,
                      fontWeight: effectiveProfileB === k ? 700 : 500,
                    }}
                  >
                    {v}
                  </button>
                ))}
              </div>
            </div>
          )}
        </>
      )}

      {/* plan_b_generated — the denominator plan_b_compared has never had
          (docs/analytics-spec.md §16.5). The spec left it unfired because "the
          correct trigger is ambiguous (Plan B can arrive by AI, clone or
          blank)"; it is not ambiguous in the code — those three arrivals are
          these three buttons, one each, and they are the exact `method` enum
          §5.4 specifies. Fired from the click rather than from a `planB !== null`
          effect because planB is rehydrated from localStorage on every page
          load, so an effect would re-report yesterday's Plan B as generated
          today, once per reload.

          Deliberately NOT once-per-session: every discard path resets planB to
          null (src/App.jsx:1393 deletePlanB, :1460/:1465 chooseA/chooseB), so a
          student can genuinely generate more than one Plan B in a session and
          each is a real generation. */}
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <Btn
          primary
          onClick={() => {
            trackEvent("plan_b_generated", { method: "ai" });
            // Build the skeleton once and hand the SAME array to askAI as its
            // plan override. Without it the request was built from the
            // pre-click Plan B (null), the reply's stale-answer guard saw the
            // freshly seeded plan, and the answer was discarded as "Your plan
            // changed" — 10 of 11 first generations, 8-11 Oct 2026. Mirrors the
            // Regenerate button in PlanBOverlay.jsx.
            var nextPlan = mkPlan(effectiveTrackB, effectiveProfileB, n, intakeOffset);
            setPlanB(nextPlan);
            askAI("", true, effectiveTrackB, effectiveProfileB, undefined, undefined, nextPlan);
          }}
          disabled={!ready}
          style={{ padding: 12, fontSize: 14, fontWeight: 700, borderRadius: T.rMd, opacity: ready ? 1 : 0.5 }}
        >
          {t("Generate Plan B with AI")}
        </Btn>
        <button
          type="button"
          onClick={() => {
            trackEvent("plan_b_generated", { method: "clone" });
            setTrackB(null);
            setProfileB(null);
            setPlanB([...planA]);
          }}
          style={{
            padding: 12,
            fontSize: 13,
            fontWeight: 600,
            borderRadius: T.rMd,
            background: P.planBLt,
            color: P.planB,
            border: `1.5px solid ${P.planBBd}`,
            cursor: "pointer",
            fontFamily: bd,
          }}
        >
          {t("Clone Plan A")}
        </button>
        <button
          type="button"
          onClick={() => {
            trackEvent("plan_b_generated", { method: "blank" });
            setPlanB(mkPlan(effectiveTrackB, effectiveProfileB));
          }}
          disabled={!ready}
          style={{
            padding: 12,
            fontSize: 13,
            fontWeight: 600,
            borderRadius: T.rMd,
            background: P.card,
            color: P.text2,
            border: `1.5px solid ${P.border}`,
            cursor: ready ? "pointer" : "not-allowed",
            fontFamily: bd,
            opacity: ready ? 1 : 0.5,
          }}
        >
          {t("Start blank (mandatory courses only)")}
        </button>
      </div>
    </div>
  );
}

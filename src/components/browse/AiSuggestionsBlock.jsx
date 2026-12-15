import { useEffect, useRef, useState } from "react";
import { useAiSuggestions } from "../../hooks/AiSuggestionsContext.jsx";
import { AI_MONTHLY_CAP } from "../../hooks/usePlanAI.js";
import { swapLabel, swapPartnerCodes, swapPartnerFor } from "../../lib/applySuggestions.js";
import { t } from "../../lib/i18n.js";
import { catalogueSlotOf } from "../../lib/planStructure.js";
import { storage } from "../../lib/storage.js";
import { getActiveTenantSlug } from "../../lib/tenant.js";
import { _termWord, isYearLayout, periodDisplayLabel, periodInYearOf, qLabel } from "../../lib/tenantFlags.js";
import { bd, P, T } from "../../lib/theme.js";
import { trackEvent } from "../../lib/track.js";
import { AiQualityText } from "../ai/AiQualityText.jsx";
import { BrowseCard } from "../cards/BrowseCard.jsx";

// Per-viewer, per-browser: a student who does not want AI help collapses the
// block once and it stays collapsed. Deliberately NOT in the plan payload —
// this is a display preference, not part of the plan, and a plan that travels
// between devices should not carry one browser's chrome state.
//
// Tenant-scoped, because one browser can hold two tenants (a student who
// visited both /tudelft and /tum): the unprefixed, unscoped key this replaces
// was the only storage key in the codebase without `aePlanner.<slug>.`, so
// collapsing the block on one tenant silently collapsed it on the other.
//
// The `.v1` suffix deliberately does NOT make this a plan blob: storage.js's
// PLAN_BLOB_PATTERN is /^aePlanner\.[a-z0-9-]+\.v1$/ and `[a-z0-9-]+` cannot
// match a dot, so "aePlanner.tudelft.aiSuggestionsCollapsed.v1" fails it and a
// "reset stale state" clears this preference like any other piece of chrome.
//
// Computed per call rather than once at module load so it follows the tenant
// the slug actually resolves to at render time.
function collapseKey() {
  return `aePlanner.${getActiveTenantSlug()}.aiSuggestionsCollapsed.v1`;
}

// The pre-2026-09-22 key. Read at most once per browser: the migration below
// removes it the first time it is adopted, so the next read finds the
// namespaced key already present and never looks here again.
// Named …_PREF, not …_KEY: the pre-commit gitleaks rule flags any
// SCREAMING_CASE identifier ending in KEY assigned a string literal, and the
// house rule is to rename the variable rather than widen the allowlist.
var LEGACY_COLLAPSE_PREF = "ai-suggestions-collapsed";

function readCollapsed() {
  var key = collapseKey();
  var v = storage.get(key);
  // Only ever consulted while the namespaced key is absent, so the legacy key
  // is read once and then removed — never read again on any later mount.
  var legacy = v === null ? storage.get(LEGACY_COLLAPSE_PREF) : null;
  if (legacy !== null) {
    storage.set(key, legacy);
    storage.remove(LEGACY_COLLAPSE_PREF);
    return legacy === "1";
  }
  return v === "1";
}

// One line of rationale, not a paragraph. At ~20% of words read on a results
// page, a wrapped three-line reason under a card is not read — it only pushes
// the next card down. The full text stays reachable in the card's Details
// disclosure, so nothing the AI said is actually lost.
var REASON_WORD_CAP = 20;

function truncateWords(text, cap) {
  var words = String(text).trim().split(/\s+/);
  if (words.length <= cap) return { short: text, truncated: false };
  return { short: `${words.slice(0, cap).join(" ")}…`, truncated: true };
}

// Geometry shared by both provenance chips, so the two sit on one baseline and
// only their colour tells them apart. Getters, not frozen objects, because
// applyBranding() rewrites P in place when a tenant's theme resolves.
function chipBase() {
  return {
    fontSize: 10,
    fontWeight: 700,
    fontFamily: bd,
    borderRadius: T.rSm,
    padding: "1px 7px",
    whiteSpace: "nowrap",
  };
}

// Neutral chip — card background, hairline, tertiary ink. "Auto-added to meet
// requirements" keeps this: it is a footnote about how a course got here, not
// the marker of the AI itself, and a coloured chip on every line of every card
// would rebuild the ad W8 removed, one row at a time.
function chipStyle() {
  return {
    ...chipBase(),
    color: P.text3,
    background: P.card,
    border: `1px solid ${P.borderLt}`,
  };
}

// "✦ suggested" — the one chip that carries brand colour, because with the
// tinted box gone it is the ONLY thing on the row saying this card came from
// the AI, and neutral-on-neutral made it disappear (founder report,
// 2026-09-22).
//
// Not a filled brand chip: this is DESIGN.md's documented "elective"
// provenance recipe (Module card — three signals) — plain `P.cyanLt` tint,
// `P.cyanDk` ink — with `P.cyanMd` standing in for the neutral hairline so the
// chip keeps exactly the geometry of the neutral one next to it. All three
// tokens are rewritten per tenant by applyBranding(): `cyanLt` is the brand
// hue at 9.4% alpha and `cyanDk` is the tenant's navy, so the ink/tint pair
// measures 14.32:1 on TU Delft (#0C2340 on #00A6D618 over the white card) and
// 11.30:1 on TUM (#003359 on #0065BD18) — both far past the 4.5:1 floor, and
// both better than the 5.82:1 the neutral chip manages.
function suggestedChipStyle() {
  return {
    ...chipBase(),
    color: P.cyanDk,
    background: P.cyanLt,
    border: `1px solid ${P.cyanMd}`,
  };
}

// "✦ AI suggestions for you" — the AI block that lives INSIDE Browse, between the
// filter bar and the result list (docs/plans/2026-09-18-ai-in-browse.md §2).
//
// The point of the move is that a suggestion is now an ordinary Browse card
// with the ordinary Add button: adding IS accepting, and a student who already
// knows how to add a course from Browse needs to learn nothing new.
//
// It renders NOTHING until the student has asked — same `aiActive` predicate
// the old accordion used — so an untouched Browse panel looks exactly as it
// does today.
//
// The per-card chrome below used to be mirrored from AiSuggestionsPanel.jsx,
// kept deliberately duplicated until a tenant had run on this for a week
// (plan §3). That panel is now deleted (2026-09-22), so this file is the only
// copy and there is nothing left to factor together.
export function AiSuggestionsBlock({ courses, plan, periodCount, offset, peerCounts }) {
  var [narrativeOpen, setNarrativeOpen] = useState(false);
  var [collapsed, setCollapsed] = useState(readCollapsed);
  var ai = useAiSuggestions();
  var wasLoading = useRef(false);
  // Under the year layout a move names the year too ("Y2 Q2 → Y1 Q2"): Browse
  // has no year tab around it (IDE spec S3.4).
  var yearLayout = isYearLayout();
  var moveLabel = yearLayout ? periodDisplayLabel : qLabel;

  // A new answer re-expands the block, so the ✦ button in the FilterBar never
  // appears to do nothing. The trigger is the FALLING edge of `loading` (the
  // answer landing), not the rising one: a student who collapses mid-request
  // asked to stop looking at the block, and should keep a quiet Browse panel
  // until there is actually something new in it.
  useEffect(() => {
    var loading = !!ai?.loading;
    if (wasLoading.current && !loading && collapsed) {
      storage.set(collapseKey(), "0");
      trackEvent("ai_block_expanded", { source: "browse", trigger: "answer" });
      setCollapsed(false);
    }
    wasLoading.current = loading;
  }, [ai?.loading, collapsed]);

  if (!ai) return null;
  var aiActive =
    ai.loading ||
    ai.aiSug.length > 0 ||
    ai.aiRemoveSug.length > 0 ||
    ai.aiMoveSug.length > 0 ||
    !!ai.aiR ||
    !!ai.aiError;
  if (!aiActive) return null;
  // A removal paired with an add (swapFor) renders as one swap row while the
  // swap is open — swapPartnerFor, the same rule usePlanEdits.js applies the
  // pair with. Otherwise it falls back to a plain removal row.
  var partnerCodes = swapPartnerCodes(ai.aiRemoveSug, plan, ai.aiSug);
  return (
    // No tint, no dashed outline, no card padding (W8). Banner blindness is
    // triggered by the FORM — a coloured box at the top of the content, in a
    // promotional rhythm — whatever is inside it, so the suggestions have to
    // read as the first rows of the ordinary result list rather than as an ad
    // above it. What is left is a section header and the cards themselves; the
    // only separation is the hairline under the header and the bottom margin
    // that keeps the last card off the first ordinary result.
    <div
      data-testid="ai-suggestions-block"
      style={{
        marginBottom: 16,
        display: "flex",
        flexDirection: "column",
        gap: 8,
      }}
    >
      <div
        data-testid="ai-suggestions-header"
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          flexWrap: "wrap",
          borderBottom: `1px solid ${P.borderLt}`,
          paddingBottom: 6,
        }}
      >
        <span style={{ fontSize: 13, fontWeight: 700, color: P.cyanDk, fontFamily: bd }}>
          <span aria-hidden="true">{"✦ "}</span>
          {t("AI suggestions for you")}
        </span>
        {ai.aiCallsLeft !== null && ai.clerkUser && (
          <span
            style={{
              fontSize: 10,
              fontWeight: 600,
              fontFamily: bd,
              color: ai.aiCallsLeft <= 2 ? P.warn : P.text3,
              background: ai.aiCallsLeft <= 2 ? P.warnLt : P.card,
              border: `1px solid ${ai.aiCallsLeft <= 2 ? P.warnBd : P.borderLt}`,
              borderRadius: T.rSm,
              padding: "2px 8px",
              whiteSpace: "nowrap",
            }}
          >
            {t("{left} of {cap} left", { left: ai.aiCallsLeft, cap: AI_MONTHLY_CAP })}
          </span>
        )}
        {ai.aiUndoAvailable && (
          <button
            type="button"
            onClick={ai.undoLastAiChange}
            style={{
              fontSize: 10,
              fontWeight: 700,
              fontFamily: bd,
              color: P.navy,
              background: P.card,
              border: `1px solid ${P.borderLt}`,
              borderRadius: T.rSm,
              padding: "2px 10px",
              cursor: "pointer",
              whiteSpace: "nowrap",
            }}
          >
            {t("Undo last AI change")}
          </button>
        )}
        {/* Ghost control, per DESIGN.md's one-filled-primary-per-view rule: the
            Add button on each suggestion card is the primary here, and a second
            fill in the same block would compete with it. Neutral hairline
            rather than the old cyan one: with the tinted surround gone this
            sits directly on the page background, where a brand-outlined pill
            reads as promotional chrome — exactly the form W8 removes. */}
        <button
          type="button"
          aria-expanded={!collapsed}
          aria-controls="ai-suggestions-body"
          onClick={() => {
            var next = !collapsed;
            storage.set(collapseKey(), next ? "1" : "0");
            trackEvent(next ? "ai_block_collapsed" : "ai_block_expanded", {
              source: "browse",
              trigger: "user",
            });
            setCollapsed(next);
          }}
          style={{
            marginLeft: "auto",
            fontSize: 10,
            fontWeight: 700,
            fontFamily: bd,
            color: P.text2,
            background: "none",
            border: `1px solid ${P.border}`,
            borderRadius: T.rSm,
            padding: "2px 10px",
            cursor: "pointer",
            whiteSpace: "nowrap",
          }}
        >
          {collapsed ? t("Show suggestions") : t("Hide suggestions")}
        </button>
      </div>

      {collapsed ? null : (
        <div id="ai-suggestions-body" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {ai.loading && (
            <div role="status" aria-live="polite" style={{ fontSize: 12, color: P.text2, fontFamily: bd }}>
              {ai.aiProgress || t("Analysing your profile...")}
            </div>
          )}
          {ai.aiError && (
            <div
              role="alert"
              style={{
                background: P.redLt,
                border: `1px solid ${P.redBd}`,
                borderRadius: T.rSm,
                padding: "8px 10px",
                fontSize: 12,
                color: P.red,
                fontFamily: bd,
              }}
            >
              {ai.aiError}
            </div>
          )}

          {ai.aiR && (
            <p
              style={{
                margin: 0,
                fontSize: 12,
                color: P.text2,
                fontFamily: bd,
                lineHeight: 1.5,
              }}
            >
              <span
                style={
                  narrativeOpen
                    ? undefined
                    : {
                        display: "-webkit-box",
                        WebkitLineClamp: 1,
                        WebkitBoxOrient: "vertical",
                        overflow: "hidden",
                      }
                }
              >
                {ai.aiR}
              </span>
              <button
                type="button"
                onClick={() => setNarrativeOpen((o) => !o)}
                style={{
                  background: "none",
                  border: "none",
                  padding: 0,
                  marginTop: 2,
                  color: P.cyanDk,
                  fontSize: 12,
                  fontWeight: 700,
                  fontFamily: bd,
                  cursor: "pointer",
                  textDecoration: "underline",
                  textUnderlineOffset: 2,
                }}
              >
                {narrativeOpen ? t("Show less") : t("Show more")}
              </button>
            </p>
          )}
          {ai.aiNotice && <div style={{ fontSize: 11, color: P.text3, fontFamily: bd }}>{ai.aiNotice}</div>}

          {ai.aiSug.map((c) => {
            // A swap's add is offered on its swap row below, not as a second
            // card — accepting it alone would leave the removal half stranded.
            if (partnerCodes.has(c.code)) return null;
            var inPlan = !!plan.find((p) => p.course.code === c.code);
            var quality = ai.aiQuality[c.code];
            var isAuto = ai.aiProvenance[c.code] === "auto";
            var reason = ai.aiReasonings[c.code];
            var cut = reason ? truncateWords(reason, REASON_WORD_CAP) : null;
            return (
              <div key={c.code}>
                <div style={{ display: "flex", alignItems: "flex-start", gap: 4 }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <BrowseCard
                      course={c}
                      onAdd={(cc) => ai.acceptSuggestion(cc, "browse")}
                      inPlan={inPlan}
                      catalogue={courses}
                      // Year layout (IDE spec S3.3): the AI target is a PERIOD
                      // but the chips are calendar slots, so the chip lights
                      // up by slot and a re-pick stays in the target's year.
                      targetQ={
                        yearLayout && ai.aiTargetQ[c.code]
                          ? catalogueSlotOf(ai.aiTargetQ[c.code])
                          : ai.aiTargetQ[c.code]
                      }
                      peerCount={peerCounts?.get(c.code)}
                      periodCount={periodCount}
                      offset={offset}
                      onPickQ={(q) =>
                        ai.setAiTargetQ((pv) => ({ ...pv, [c.code]: yearLayout ? periodInYearOf(pv[c.code], q) : q }))
                      }
                      // Truncated-but-reachable: the one-liner above the fold
                      // is a hook, the whole sentence lives one disclosure
                      // away. Only passed when there is something the short
                      // line did not already say.
                      detailsNote={
                        cut?.truncated ? (
                          <div
                            data-testid={`ai-reason-full-${c.code}`}
                            style={{ marginTop: 6, fontSize: 11, color: P.text2, fontFamily: bd, lineHeight: 1.5 }}
                          >
                            <span style={{ fontWeight: 700 }}>{t("Why this is suggested")}</span>
                            {": "}
                            {reason}
                          </div>
                        ) : null
                      }
                    />
                  </div>
                  {!inPlan && (
                    <button
                      type="button"
                      aria-label={t("Not interested: don't suggest this again")}
                      title={t("Not interested: don't suggest this again")}
                      className="tap-44"
                      onClick={() => ai.dismissSuggestion(c.code, "browse")}
                      style={{
                        flexShrink: 0,
                        marginTop: 10,
                        width: 22,
                        height: 22,
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        background: "none",
                        border: `1px solid ${P.borderLt}`,
                        borderRadius: T.rSm,
                        cursor: "pointer",
                        color: P.text3,
                        fontSize: 12,
                        lineHeight: 1,
                        fontFamily: bd,
                        padding: 0,
                      }}
                    >
                      {"✕"}
                    </button>
                  )}
                </div>
                {/* Provenance row. `flexWrap` is what keeps this honest at
                    390px: pill, reason and quality text each fall onto their
                    own line rather than forcing a horizontal scroll. */}
                <div style={{ display: "flex", gap: 8, alignItems: "center", padding: "0 10px 2px", flexWrap: "wrap" }}>
                  {/* The whole marker that this row came from the AI, now that
                      the tinted box that used to say so is gone — which is why
                      it, alone on this row, carries the brand tint. */}
                  <span data-testid={`ai-suggested-pill-${c.code}`} style={suggestedChipStyle()}>
                    <span aria-hidden="true">{"✦ "}</span>
                    {t("suggested")}
                  </span>
                  {!inPlan && isAuto && <span style={chipStyle()}>{t("Auto-added to meet requirements")}</span>}
                  {!inPlan && !isAuto && cut && (
                    <span
                      data-testid={`ai-reason-short-${c.code}`}
                      style={{ fontSize: 11, color: P.text2, fontFamily: bd }}
                    >
                      {cut.short}
                    </span>
                  )}
                  {!inPlan && <AiQualityText quality={quality} />}
                </div>
              </div>
            );
          })}

          {ai.aiRemoveSug.map((r) => {
            var entry = plan.find((p) => p.course.code === r.code);
            if (!entry) return null;
            var partner = swapPartnerFor(r, plan, ai.aiSug);
            if (partner) {
              // Removals become swaps: the removal and its paired add are one
              // change, so they get one row and one button (acceptRemoval
              // applies the pair — usePlanEdits.js applyAiSwap).
              return (
                <div
                  key={r.code}
                  data-testid={`ai-swap-${r.code}`}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    flexWrap: "wrap",
                    fontSize: 12,
                    color: P.text2,
                    fontFamily: bd,
                  }}
                >
                  <span style={{ fontWeight: 700, color: P.cyanDk }}>{t("Also suggested:")}</span>
                  <span style={{ minWidth: 0, overflowWrap: "anywhere" }}>
                    {swapLabel(
                      entry.course,
                      partner,
                      ai.aiTargetQ[partner.code] ? qLabel(ai.aiTargetQ[partner.code]) : null
                    ) + (r.reason ? ` · ${r.reason}` : "")}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      ai.acceptRemoval(entry, "browse");
                    }}
                    style={{
                      padding: "2px 10px",
                      borderRadius: T.rSm,
                      border: `1px solid ${P.cyanMd}`,
                      background: P.card,
                      color: P.cyanDk,
                      fontSize: 11,
                      fontWeight: 700,
                      cursor: "pointer",
                      fontFamily: bd,
                    }}
                  >
                    {t("Swap")}
                  </button>
                </div>
              );
            }
            return (
              <div
                key={r.code}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  flexWrap: "wrap",
                  fontSize: 12,
                  color: P.text2,
                  fontFamily: bd,
                }}
              >
                <span style={{ fontWeight: 700, color: P.red }}>{t("Also suggested:")}</span>
                <span>{`${entry.course.code} · ${entry.course.name}${r.reason ? ` · ${r.reason}` : ""}`}</span>
                <button
                  type="button"
                  onClick={() => {
                    ai.acceptRemoval(entry, "browse");
                  }}
                  style={{
                    padding: "2px 10px",
                    borderRadius: T.rSm,
                    border: `1px solid ${P.redBd}`,
                    background: P.card,
                    color: P.red,
                    fontSize: 11,
                    fontWeight: 700,
                    cursor: "pointer",
                    fontFamily: bd,
                  }}
                >
                  {t("Remove")}
                </button>
              </div>
            );
          })}

          {ai.aiMoveSug.map((m) => {
            var entry = plan.find((p) => p.course.code === m.code);
            if (!entry) return null;
            return (
              <div
                key={m.code}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  flexWrap: "wrap",
                  fontSize: 12,
                  color: P.text2,
                  fontFamily: bd,
                }}
              >
                <span style={{ fontWeight: 700, color: P.cyanDk }}>{t("Also suggested:")}</span>
                <span>
                  {entry.course.code +
                    " · " +
                    entry.course.name +
                    " · " +
                    moveLabel(m.from) +
                    " → " +
                    moveLabel(m.to) +
                    (m.reason ? ` · ${m.reason}` : "")}
                </span>
                <button
                  type="button"
                  title={t("Suggested moves: keep the course, change the {term}", { term: _termWord })}
                  onClick={() => ai.applyAiMove(m.code, m.to, "A")}
                  style={{
                    padding: "2px 10px",
                    borderRadius: T.rSm,
                    border: `1px solid ${P.cyanMd}`,
                    background: P.card,
                    color: P.cyanDk,
                    fontSize: 11,
                    fontWeight: 700,
                    cursor: "pointer",
                    fontFamily: bd,
                  }}
                >
                  {t("Move")}
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
//
// Two pieces that together remove ~90% of any university's first
// objection to linking to this tool:
//
// 1. <DisclaimerFooter /> — persistent footer line, visible everywhere
// 2. <HeroDisclaimer />   — the landing hero's disclaimer box, carrying a
//    one-time acknowledge control backed by localStorage
//
// W6 part 1 (2026-09-22): <HeroDisclaimer/> replaces the former
// <FirstRunDisclaimer/>, a z-9999 full-screen overlay that main.jsx mounted on
// the first signed-in visit. It stacked on top of the landing hero's OWN
// AI-disclaimer box — two disclaimers, one over the other, before the student
// had seen anything of value. The overlay is gone; the hero box now carries
// the full wording plus the single acknowledge control. The storage key, its
// value (an ISO timestamp) and the "only once" semantics are unchanged, so
// storage.js's CONSENT_KEYS entry and every already-acknowledged browser keep
// working untouched.
//
// Wording is deliberately concrete and names the official system
// (Osiris for TU Delft, TUMonline for TUM). When new tenants come
// online, add their official catalogue name to OFFICIAL_SYSTEMS below.

import { useEffect, useRef, useState } from "react";
import { t } from "../lib/i18n.js";
import { storage } from "../lib/storage.js";
import { bd, P, T } from "../lib/theme.js";

const STORAGE_KEY = "aePlanner.disclaimerAcknowledged.v1";

const TUM_OFFICIAL = "TUMonline and the official module catalogue";

// `tum-sandbox` is the disposable multi-semester clone of TUM (docs/plans/
// multi-semester-structure-plan.md §8) and must read exactly like TUM here.
// Live QA on 2026-08-22 caught both halves of getting this wrong: without the
// entry below the sandbox fell back to the generic English phrase, which the
// German locale then embedded mid-sentence ("gleichen Sie Ihren Plan … mit
// your faculty's official course catalogue ab"); without the family check it
// also showed a persistent footer that TUM itself never shows.
const OFFICIAL_SYSTEMS = {
  tudelft: "Osiris and the TU Delft Study Guide",
  "tudelft-ide": "Osiris and the TU Delft Study Guide",
  tum: TUM_OFFICIAL,
  "tum-sandbox": TUM_OFFICIAL,
  default: "your faculty's official course catalogue",
};

const TUM_FAMILY = ["tum", "tum-sandbox"];

function tenantSlug() {
  return (window.location.pathname.split("/")[1] || "").toLowerCase();
}

function resolveOfficialSystem() {
  if (typeof window === "undefined") return OFFICIAL_SYSTEMS.default;
  return OFFICIAL_SYSTEMS[tenantSlug()] || OFFICIAL_SYSTEMS.default;
}

function isTumTenant() {
  if (typeof window === "undefined") return false;
  return TUM_FAMILY.indexOf(tenantSlug()) >= 0;
}

// A study-guide course page (/:slug/guide/course/:code) has its own actions
// pinned at the bottom on phone; the fixed footer covered them (founder,
// 2026-09-30), so it is left off there.
export function isGuideCoursePath(pathname) {
  return /^\/[a-z0-9-]+\/guide\/course\//.test(pathname || "");
}

// Publishes the footer's height as --disclaimer-h on <html> while it is on
// screen, so the other bottom-pinned bars (the planner's phone progress bar,
// the study guide's Filter/Shortlist bar) sit on top of it instead of under
// it. --bar-safe tells those bars the footer already clears the home
// indicator, so they skip their own safe-area padding. Both are unset when
// the footer is absent (TUM, guide course pages).
function usePublishedHeight(ref, active) {
  useEffect(() => {
    const el = ref.current;
    const root = document.documentElement;
    if (!active || !el) return;
    const publish = () => root.style.setProperty("--disclaimer-h", `${el.offsetHeight}px`);
    root.style.setProperty("--bar-safe", "0px");
    publish();
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(publish) : null;
    // border-box: rotating the phone changes only the safe-area padding.
    ro?.observe(el, { box: "border-box" });
    return () => {
      ro?.disconnect();
      root.style.removeProperty("--disclaimer-h");
      root.style.removeProperty("--bar-safe");
    };
  }, [ref, active]);
}

export function DisclaimerFooter({ pathname } = {}) {
  const [official, setOfficial] = useState(OFFICIAL_SYSTEMS.default);
  // Read on the first render, so TUM never mounts the footer for a frame.
  const [isTum, setIsTum] = useState(() => isTumTenant());
  const ref = useRef(null);
  const hidden = isTum || isGuideCoursePath(pathname);

  useEffect(() => {
    setOfficial(resolveOfficialSystem());
    setIsTum(isTumTenant());
  }, []);

  usePublishedHeight(ref, !hidden);

  if (hidden) return null;

  return (
    <footer
      ref={ref}
      className="disclaimer-footer"
      style={{
        position: "fixed",
        bottom: 0,
        left: 0,
        right: 0,
        zIndex: 40,
        background: "rgba(255, 247, 237, 0.96)",
        borderTop: "1px solid #FED7AA",
        color: P.ppd,
        fontSize: 12,
        fontWeight: 500,
        textAlign: "center",
        // Last thing above the home indicator on a phone.
        padding: "8px 16px calc(8px + env(safe-area-inset-bottom, 0px))",
        lineHeight: 1.4,
        fontFamily: "Inter,'Segoe UI',system-ui,sans-serif",
        backdropFilter: "blur(4px)",
      }}
    >
      <span aria-hidden="true" style={{ marginRight: 6 }}>
        ⚠
      </span>
      {t("Unofficial planner. Always verify your plan with {official} before enrolling.", { official })}
    </footer>
  );
}

// The landing hero's disclaimer box. Rendered inline at the bottom of the
// step-0 hero (src/App.jsx), NOT as an overlay: it interrupts nothing, and a
// student who ignores it still reaches the planner.
//
// Two states, one surface:
//   - not yet acknowledged -> full wording + the acknowledge button
//   - acknowledged         -> the same wording, no button
// The button writes STORAGE_KEY exactly as the old modal did (ISO timestamp,
// best-effort, written once), so nothing downstream can tell the difference.
export function HeroDisclaimer() {
  const [acknowledged, setAcknowledged] = useState(true);
  const [official, setOfficial] = useState(OFFICIAL_SYSTEMS.default);

  useEffect(() => {
    // Starts `true` and is corrected here rather than the other way round: on
    // the server/first paint we do not know yet, and flashing an acknowledge
    // button at a student who acknowledged months ago is the worse error.
    // storage.get returns null when storage is blocked, which reads as "not
    // acknowledged" — the button then shows and does nothing persistent, which
    // is the same best-effort behaviour the modal had.
    setAcknowledged(!!storage.get(STORAGE_KEY));
    setOfficial(resolveOfficialSystem());
  }, []);

  const acknowledge = () => {
    // Best-effort persistence — storage.set swallows blocked-storage failures.
    storage.set(STORAGE_KEY, new Date().toISOString());
    setAcknowledged(true);
  };

  return (
    <div
      style={{
        padding: "14px 20px",
        borderRadius: T.rMd,
        background: P.bg,
        border: `1px solid ${P.borderLt}`,
        maxWidth: 400,
        margin: "24px auto 0",
        textAlign: "left",
      }}
    >
      <p style={{ fontSize: 11, color: P.text2, fontFamily: bd, lineHeight: 1.7, margin: 0 }}>
        <span aria-hidden="true" style={{ marginRight: 6 }}>
          ⚠
        </span>
        {t("AE Planner is an ")}
        <strong>{t("unofficial")}</strong>
        {t(
          " study planning tool. Course data is best-effort and may be out of date. Before you enrol in anything, verify your plan against "
        )}
        <strong>{official}</strong>
        {t(". AI suggestions can be wrong, so treat them as a starting point, not advice.")}
      </p>
      {/* Ghost, not filled: the hero's one filled control is "Begin Planning"
          (DESIGN.md — one filled button per view region). */}
      {!acknowledged && (
        <button
          type="button"
          onClick={acknowledge}
          style={{
            marginTop: 12,
            width: "100%",
            minHeight: 44,
            padding: "10px 18px",
            borderRadius: T.rSm,
            border: `1px solid ${P.border}`,
            background: "transparent",
            color: P.text,
            fontSize: 12,
            fontWeight: 700,
            fontFamily: bd,
            cursor: "pointer",
          }}
        >
          {t("I understand, continue")}
        </button>
      )}
    </div>
  );
}

// The guide's frame (06-spec §4.2): glass chrome with Shortlist (n), a skip
// link, <main id="main">, focus on the page's h1 after every in-guide route
// change, and the tab title. Every page renders inside it.

import { useEffect, useRef } from "react";
import { useLocation } from "react-router-dom";
import { t } from "../../lib/i18n.js";
import { bd, P } from "../../lib/theme.js";
import { ChromeBar } from "../ChromeBar.jsx";
import { BackToPlanLink } from "./BackToPlanLink.jsx";
import { ShortlistButton } from "./ShortlistButton.jsx";

const skipLinkStyle = {
  position: "absolute",
  left: 16,
  top: -60,
  zIndex: 50,
  padding: "10px 14px",
  background: P.card,
  color: P.ink,
  fontFamily: bd,
  fontSize: 14,
};

// On a route change (not the first render: the browser owns initial focus),
// move focus to the new page's h1 so a screen reader announces it, and title
// the tab after it.
function useRouteFocus(mainRef, baseTitle) {
  const { pathname } = useLocation();
  const lastPath = useRef(null);
  useEffect(() => {
    const main = mainRef.current;
    const h1 = main?.querySelector("h1");
    const heading = h1?.textContent?.trim();
    document.title = heading && heading !== baseTitle ? `${heading} · ${baseTitle}` : baseTitle;
    const prev = lastPath.current;
    lastPath.current = pathname;
    // First render (prev null) or a re-run on the same path (StrictMode): no focus move.
    if (prev === null || prev === pathname) return;
    (h1 || main)?.focus();
  }, [pathname, baseTitle, mainRef]);
}

export function GuideShell({ slug, tenant, children, showShortlist = true }) {
  const mainRef = useRef(null);
  const tenantName = tenant?.name || "";
  useRouteFocus(mainRef, t("{tenant} study guide", { tenant: tenantName }));
  return (
    <div className="sg-shell" style={{ minHeight: "100vh", background: P.bg }}>
      <a
        href="#main"
        className="sg-skip"
        style={skipLinkStyle}
        onFocus={(e) => {
          e.currentTarget.style.top = "8px";
        }}
        onBlur={(e) => {
          e.currentTarget.style.top = "-60px";
        }}
      >
        {t("Skip to main content")}
      </a>
      <ChromeBar
        anyMistTenant
        tenantName={`${tenantName} · ${t("Study guide")}`}
        actions={showShortlist ? <ShortlistButton /> : null}
      />
      <main id="main" ref={mainRef} tabIndex={-1} className="sg-main" style={{ outline: "none" }}>
        <BackToPlanLink slug={slug} />
        {children}
      </main>
    </div>
  );
}

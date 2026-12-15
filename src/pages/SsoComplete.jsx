// /<slug>/sso/complete — where the university login lands
// (docs/plans/2026-10-04-university-login-spec.md §8.6, §9, stage S1).
//
// The ACS answered 303 here with an HttpOnly cookie (or ?error=<code>). This
// page never sees an assertion or an address: it POSTs /api/sso/redeem, gets a
// 60-second Clerk ticket and signs in with the `ticket` strategy exactly as
// PseudonymousJoin.jsx does, then goes to the stored destination; SignInGate
// runs claimStoredPlanner as for every sign-in. States: signing in; needs_link
// (connect an existing account, or create one when the server allows it) —
// connecting is never automatic: once signed in, the student confirms the
// account by its address before complete-link is sent; another account
// signed in; errors — never IdP text.
//
// The LTI 1.3 launch (/<slug>/lti/complete, docs/integrations/03-spec.md §I5.4
// step 5, via LtiComplete.jsx) runs this same flow against /api/lti/*: the
// same 60-second ticket, the same explicit "Link accounts" confirmation, never
// an account creation (decision F3), and a "Continue as the <platform>
// account?" question before a different session is signed out (the label
// comes from a non-consuming redeem peek).

import { useAuth, useSession, useSignIn } from "@clerk/clerk-react";
import React from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { primaryLinkStyle, SsoCard, textLinkStyle } from "../components/SsoCard.jsx";
import { CLERK_PUBLISHABLE_KEY } from "../lib/env.js";
import { getLocale, t } from "../lib/i18n.js";
import { providerDisplayName, SSO_ERROR_CODES } from "../lib/sso.js";
import { P } from "../lib/theme.js";

// Clerk's Frontend API allows 5 sign-ins per 10 s per IP (a lecture hall on one
// eduroam address): three spaced retries, as on the join page.
const CLERK_RETRY_DELAYS_MS = [2000, 4000, 8000];
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const isClerkRateLimit = (err) => err?.status === 429 || err?.errors?.[0]?.code === "too_many_requests";

// "This tab asked to sign in by email to connect" — set when the student presses
// "Sign in with email" on the needs_link card. A Clerk sign-in that ends in a
// full reload (a redirect-based strategy) lands back here signed in; the mark,
// read once and consumed, lets that session reach the confirmation card instead
// of being signed out — and only a session created AFTER the mark counts.
// Without it a live session is someone else's and is signed out first. Per
// tab, per flow (variant.linkingKey), slug-bound, at most as old as the
// pending row (15 min, api/_lib/sso/transactions.js and
// api/_lib/lti/transactions.js), and cleared on every terminal path.
const LINKING_TTL_MS = 15 * 60 * 1000;

function markLinking(key, slug) {
  try {
    window.sessionStorage.setItem(key, JSON.stringify({ slug, at: Date.now() }));
  } catch {
    /* storage blocked: a redirect-based sign-in then asks to start again */
  }
}

function clearLinking(key) {
  try {
    window.sessionStorage.removeItem(key);
  } catch {
    /* storage blocked */
  }
}

/** Read AND consume the mark; true only for this slug, within its lifetime, for a session made after it. */
function takeLinking(key, slug, session) {
  let mark = null;
  try {
    mark = JSON.parse(window.sessionStorage.getItem(key) || "null");
  } catch {
    mark = null;
  }
  clearLinking(key);
  if (mark?.slug !== slug || typeof mark.at !== "number" || Date.now() - mark.at >= LINKING_TTL_MS) return false;
  // createdAt missing (an older Clerk): the explicit confirmation still guards the link.
  const createdAt = session?.createdAt ? new Date(session.createdAt).getTime() : null;
  return createdAt == null || Number.isNaN(createdAt) || createdAt >= mark.at;
}

const ERROR_TEXT = {
  state_invalid: () => t("This sign-in has expired. Please start again."),
  attribute_missing: () => t("Your university did not send the information Vetta needs to sign you in."),
  already_linked: () => t("This university login is already connected to another Vetta account."),
  not_available: () => t("University sign-in is not available for this programme."),
  account_gone: () => t("This account no longer exists."),
  vetta_sign_in_required: () => t("Sign in to Vetta directly with your account."),
  generic: () => t("Something went wrong. Please try again in a moment."),
};

// `provider`: the platform's display name, or "learning platform" while unknown.
const LTI_ERROR_TEXT = {
  ...ERROR_TEXT,
  already_linked: (provider) =>
    t("This {provider} account is already connected to another Vetta account.", { provider }),
  not_available: () => t("Vetta is not available from this course right now."),
  not_member: () => t("This Vetta account is not part of this programme."),
  user_has_identity: (provider) =>
    t("Your Vetta account is already connected to another {provider} account.", { provider }),
  email_required: (provider) =>
    t(
      "Your {provider} account did not share an email address, so it cannot be connected here. Ask your teacher to check the Vetta tool settings.",
      { provider }
    ),
};

const VARIANTS = {
  sso: {
    api: "/api/sso",
    linkingKey: "vetta_sso_linking",
    errors: ERROR_TEXT,
    codes: SSO_ERROR_CODES,
    confirmSwitch: false,
    backTo: (slug) => `/${slug}/login`,
    linkText: () => t("Sign in with email once to connect it. Your plans stay where they are."),
    confirmLinkTitle: ({ name, email }) => confirmHeading(name, email),
    confirmLinkNote: () => t("Continue only if both the university login and this Vetta account are yours."),
    wrongAccountText: () => t("Sign in with the Vetta account that uses your university address."),
    otherSessionText: () =>
      t("Another account is signed in on this browser. Sign out, then sign in with your university again."),
  },
  lti: {
    api: "/api/lti",
    linkingKey: "vetta_lti_linking",
    errors: LTI_ERROR_TEXT,
    codes: [
      "state_invalid",
      "already_linked",
      "not_available",
      "account_gone",
      "not_member",
      "user_has_identity",
      "email_required",
      "vetta_sign_in_required",
    ],
    confirmSwitch: true,
    backTo: (slug) => `/${slug}`,
    linkText: (provider) => t("Sign in once to connect your {provider} account with Vetta.", { provider }),
    confirmLinkTitle: ({ providerName: provider, email }) =>
      email
        ? t("Link your {provider} account to {email}?", { provider, email })
        : t("Link your {provider} account to this Vetta account?", { provider }),
    confirmLinkNote: (provider) =>
      t("Continue only if both the {provider} account and this Vetta account are yours.", { provider }),
    wrongAccountText: (provider) =>
      t("Sign in with the Vetta account that uses the email address of your {provider} account.", { provider }),
    otherSessionText: () =>
      t("Another account is signed in on this browser. Sign out, then open Vetta from your course again."),
  },
};

function errorText(variant, code, provider) {
  return (variant.codes.includes(code) ? variant.errors[code] : variant.errors.generic)(provider);
}

async function postJson(api, action, { token, body = {} } = {}) {
  const headers = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  try {
    const res = await fetch(`${api}/${action}`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      credentials: "same-origin",
    });
    let data = {};
    try {
      data = (await res.json()) || {};
    } catch {
      /* empty or non-JSON body */
    }
    return { status: res.status, data };
  } catch {
    return { status: 0, data: {} };
  }
}

export default function SsoComplete({ variant = "sso" }) {
  if (!CLERK_PUBLISHABLE_KEY) {
    return (
      <main id="main" style={{ padding: 32, fontFamily: "Inter,sans-serif", color: P.slate2 }}>
        {t("Sign-in required: set VITE_CLERK_PUBLISHABLE_KEY in .env.local.")}
      </main>
    );
  }
  return <CompleteFlow variant={VARIANTS[variant] ?? VARIANTS.sso} />;
}

// Names both sides of the link: which university login (the provider's own
// label — the address it sent is never shown here: the page has none, and its
// domain is one of the provider's own, so the label already identifies it) and
// which Vetta account (the signed-in session's primary address).
function confirmHeading(provider, email) {
  if (provider && email) return t("Link {provider} to {email}?", { provider, email });
  if (provider) return t("Link {provider} to this Vetta account?", { provider });
  if (email) return t("Link your university login to {email}?", { email });
  return t("Link your university login to this Vetta account?");
}

function CompleteFlow({ variant }) {
  const { slug: rawSlug } = useParams();
  const slug = /^[a-z0-9-]+$/.test(rawSlug || "") ? rawSlug : "";
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const urlError = searchParams.get("error");
  const { isLoaded: authLoaded, isSignedIn, getToken, signOut } = useAuth();
  const { session } = useSession();
  const { isLoaded: signInLoaded, signIn, setActive } = useSignIn();
  // working | confirm_switch (LTI) | needs_link | other_session | wrong_account | error
  const [phase, setPhase] = React.useState(urlError ? "error" : "working");
  const [error, setError] = React.useState(urlError || "");
  const [pending, setPending] = React.useState(null); // { provider, canCreate }
  const [busy, setBusy] = React.useState(false);
  const started = React.useRef(false);
  const { api, linkingKey } = variant;

  const fail = React.useCallback(
    (code) => {
      clearLinking(linkingKey);
      setError(code || "generic");
      setPhase("error");
    },
    [linkingKey]
  );

  // Only same-origin paths from our own server ever arrive here; refuse anything else.
  const go = React.useCallback(
    (next) => {
      clearLinking(linkingKey);
      navigate(typeof next === "string" && next.startsWith(`/${slug}`) ? next : `/${slug}`, { replace: true });
    },
    [navigate, slug, linkingKey]
  );

  const signOutTo = React.useCallback(
    (redirectUrl) => {
      clearLinking(linkingKey);
      signOut({ redirectUrl });
    },
    [signOut, linkingKey]
  );

  const signInWithTicket = React.useCallback(
    async (ticket, next) => {
      for (let attempt = 0; ; attempt++) {
        try {
          const result = await signIn.create({ strategy: "ticket", ticket });
          if (result.status !== "complete") return fail("generic");
          await setActive({ session: result.createdSessionId });
          return go(next);
        } catch (err) {
          if (!isClerkRateLimit(err) || attempt >= CLERK_RETRY_DELAYS_MS.length) return fail("generic");
          await wait(CLERK_RETRY_DELAYS_MS[attempt]);
        }
      }
    },
    [signIn, setActive, go, fail]
  );

  const redeem = React.useCallback(
    async ({ signedIn = false } = {}) => {
      const { data } = await postJson(api, "redeem");
      if (data.status === "ok" && data.ticket) {
        // A ticket cannot be redeemed over a live session, and the live one
        // is not swapped silently: the student signs out and starts again.
        if (signedIn) {
          clearLinking(linkingKey);
          return setPhase("other_session");
        }
        return signInWithTicket(data.ticket, data.next);
      }
      if (data.status === "needs_link") {
        setPending({ provider: data.provider, canCreate: data.canCreate === true });
        return setPhase("needs_link");
      }
      return fail(data.error);
    },
    [api, linkingKey, signInWithTicket, fail]
  );

  // Signed in on arrival, LTI: ask before signing out, naming the platform the
  // launch came from. The peek reads the hand-off without spending it.
  const confirmSwitch = React.useCallback(async () => {
    setPhase("confirm_switch");
    const { data } = await postJson(api, "redeem", { body: { peek: true } });
    if (data.provider) return setPending((p) => ({ canCreate: false, ...p, provider: data.provider }));
    if (data.status === "error") return fail(data.error);
  }, [api, fail]);

  // Mount: Clerk loaded → (sign out a different session first) → redeem once.
  React.useEffect(() => {
    if (urlError || !authLoaded || !signInLoaded || started.current) return;
    started.current = true;
    if (isSignedIn && takeLinking(linkingKey, slug, session)) {
      // Back from "Sign in with email" after a full reload: redeem only peeks
      // the pending row; the student then confirms on the needs_link card.
      redeem({ signedIn: true });
      return;
    }
    if (isSignedIn) {
      // A ticket cannot be redeemed over a live session. Sign out and come back
      // to this same page; the hand-off cookie survives the reload. LTI asks first.
      if (variant.confirmSwitch) return void confirmSwitch();
      signOutTo(window.location.href);
      return;
    }
    redeem();
  }, [
    urlError,
    authLoaded,
    signInLoaded,
    isSignedIn,
    session,
    signOutTo,
    redeem,
    confirmSwitch,
    variant,
    linkingKey,
    slug,
  ]);

  // complete-link only ever follows the student's click on the confirmation,
  // never a session that appears (another tab, a reload); busy makes it once.
  async function confirmLink() {
    if (busy || !isSignedIn) return;
    setBusy(true);
    const { data } = await postJson(api, "complete-link", { token: await getToken() });
    if (data.status === "ok") return go(data.next);
    setBusy(false);
    if (data.error === "wrong_account") {
      // Nothing was consumed: signing out and back in with the right account
      // finds the same pending login. The mark is spent either way.
      clearLinking(linkingKey);
      return setPhase("wrong_account");
    }
    return fail(data.error);
  }

  function openEmailSignIn() {
    markLinking(linkingKey, slug);
    // A redirect-based sign-in returns here, not to the app's default page.
    window.Clerk?.openSignIn?.({ forceRedirectUrl: window.location.href });
  }

  async function createAccount() {
    if (busy) return;
    setBusy(true);
    clearLinking(linkingKey);
    const { data } = await postJson(api, "create-from-pending");
    if (data.status === "ok" && data.ticket) return signInWithTicket(data.ticket, data.next);
    setBusy(false);
    return fail(data.error);
  }

  // The platform's own name once a redeem told us; a neutral word until then (LTI copy only).
  const providerName = providerDisplayName(pending?.provider, getLocale()) || t("learning platform");

  if (phase === "error") {
    return (
      <SsoCard>
        <p role="alert" style={{ fontSize: 16, color: P.ink, margin: 0, lineHeight: 1.5 }}>
          {errorText(variant, error, providerName)}
        </p>
        {slug && (
          <a href={variant.backTo(slug)} style={textLinkStyle}>
            {t("Back to sign-in")}
          </a>
        )}
      </SsoCard>
    );
  }

  if (phase === "confirm_switch") {
    return (
      <ConfirmSwitch
        provider={providerName}
        onContinue={() => signOutTo(window.location.href)}
        onCancel={() => go(`/${slug}`)}
      />
    );
  }

  if (phase === "wrong_account") {
    return (
      <SsoCard>
        <p role="alert" style={{ fontSize: 16, color: P.ink, margin: 0, lineHeight: 1.5 }}>
          {variant.wrongAccountText(providerName)}
        </p>
        <button type="button" style={primaryLinkStyle} onClick={() => signOutTo(window.location.href)}>
          {t("Sign out and try again")}
        </button>
      </SsoCard>
    );
  }

  if (phase === "other_session") {
    return (
      <SsoCard>
        <p role="alert" style={{ fontSize: 16, color: P.ink, margin: 0, lineHeight: 1.5 }}>
          {variant.otherSessionText()}
        </p>
        <button type="button" style={primaryLinkStyle} onClick={() => signOutTo(variant.backTo(slug))}>
          {t("Sign out and start again")}
        </button>
      </SsoCard>
    );
  }

  if (phase === "needs_link") {
    const name = providerDisplayName(pending?.provider, getLocale());
    if (isSignedIn) {
      const email = session?.user?.primaryEmailAddress?.emailAddress || "";
      return (
        <SsoCard>
          {name && <p style={{ fontSize: 14, color: P.text2, margin: 0 }}>{name}</p>}
          <h1
            style={{
              fontSize: 24,
              fontWeight: 700,
              color: P.ink,
              margin: 0,
              lineHeight: 1.2,
              overflowWrap: "anywhere",
            }}
          >
            {variant.confirmLinkTitle({ name, providerName, email })}
          </h1>
          <p style={{ fontSize: 15, color: P.text2, margin: 0, lineHeight: 1.5 }}>
            {variant.confirmLinkNote(providerName)}
          </p>
          <button type="button" style={primaryLinkStyle} disabled={busy} onClick={confirmLink}>
            {t("Link accounts")}
          </button>
          <button type="button" style={textLinkStyle} disabled={busy} onClick={() => signOutTo(window.location.href)}>
            {t("Not you? Sign out")}
          </button>
        </SsoCard>
      );
    }
    return (
      <SsoCard>
        {name && <p style={{ fontSize: 14, color: P.text2, margin: 0 }}>{name}</p>}
        <h1 style={{ fontSize: 24, fontWeight: 700, color: P.ink, margin: 0, lineHeight: 1.2 }}>
          {t("Do you already have a Vetta account?")}
        </h1>
        <p style={{ fontSize: 15, color: P.text2, margin: 0, lineHeight: 1.5 }}>{variant.linkText(providerName)}</p>
        <button type="button" style={primaryLinkStyle} disabled={busy} onClick={openEmailSignIn}>
          {t("Sign in with email")}
        </button>
        {pending?.canCreate && (
          <button type="button" style={textLinkStyle} disabled={busy} onClick={createAccount}>
            {t("I'm new to Vetta — create my account")}
          </button>
        )}
      </SsoCard>
    );
  }

  return (
    <SsoCard>
      <p role="status" style={{ fontSize: 16, color: P.text2, margin: 0 }}>
        {t("Signing you in…")}
      </p>
    </SsoCard>
  );
}

// LTI: another Vetta account is signed in in this browser. Sign it out only on yes.
function ConfirmSwitch({ provider, onContinue, onCancel }) {
  return (
    <SsoCard>
      <h1 style={{ fontSize: 24, fontWeight: 700, color: P.ink, margin: 0, lineHeight: 1.2 }}>
        {t("Continue as the {provider} account?", { provider })}
      </h1>
      <button type="button" style={primaryLinkStyle} onClick={onContinue}>
        {t("Continue")}
      </button>
      <button type="button" style={textLinkStyle} onClick={onCancel}>
        {t("Cancel")}
      </button>
    </SsoCard>
  );
}

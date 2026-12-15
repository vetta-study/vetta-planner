// /<slug>/join — create or open an ID account (no name, no email).
// Spec: docs/plans/2026-09-23-pseudonymous-pilot-accounts.md S6.
//
// Lazy-loaded from main.jsx and mounted outside every SignInGuard; only a
// pilot student ever reaches it. Talks to api/pseudonymous.js with plain
// fetch, not apiFetch: apiFetch reports every non-2xx as quality_api_error,
// and this page fires no analytics of its own. The key and the cohort code
// travel only in POST bodies, never in the URL, because the global
// RoutePageview still sends consented browsers' URLs to PostHog.

import { useAuth, useSignIn } from "@clerk/clerk-react";
import React from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { PersonalKey } from "../components/PersonalKey.jsx";
import { Btn } from "../components/ui/Btn.jsx";
import { VettaMark } from "../components/VettaMark.jsx";
import { CLERK_PUBLISHABLE_KEY } from "../lib/env.js";
import { t } from "../lib/i18n.js";
import {
  CODE_LENGTH,
  forgetAllStoredKeys,
  groupSecret,
  isPseudonymousSlug,
  isPseudonymousTenant,
  KEY_LENGTH,
  normalizeSecret,
  readStoredKey,
  writeStoredKey,
} from "../lib/pseudonymous.js";
import { clearEphemeral, markEphemeral } from "../lib/pseudonymousSession.js";
import { safeNext } from "../lib/studyguide/safeNext.js";
import { bd, P, T } from "../lib/theme.js";

const TENANT_TIMEOUT_MS = 3000;
// Clerk's Frontend API allows 5 sign-ins per 10 s per IP; a lecture hall on
// one eduroam address hits that. Three spaced retries, then a message.
const CLERK_RETRY_DELAYS_MS = [2000, 4000, 8000];
const MONO = 'ui-monospace,"IBM Plex Mono",SFMono-Regular,Menlo,Consolas,monospace';

const TEXT = {
  code: () => t("That code doesn't work. Check it on your course page."),
  key: () => t("That key doesn't match an account."),
  tooMany: () => t("Too many attempts from this network. Wait a few minutes."),
  failed: () => t("Something went wrong. Your key is safe; try again."),
  clerkBusy: () => t("Many people are signing in from this network. Wait a minute, then press Continue again."),
};

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const isClerkRateLimit = (err) => err?.status === 429 || err?.errors?.[0]?.code === "too_many_requests";

async function postPseudonymous(action, slug, body) {
  const res = await fetch(`/api/pseudonymous?action=${action}&tenant=${encodeURIComponent(slug)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* empty or non-JSON body */
  }
  return { status: res.status, data: data || {} };
}

// Maps our endpoint's answer to the page's error text (S6 table). `kind` is
// "code" or "key", for the two 4xx families.
function errorFor(status, kind) {
  if (status === 429) return TEXT.tooMany();
  if (status === 400 || status === 403 || status === 401) return kind === "code" ? TEXT.code() : TEXT.key();
  return TEXT.failed();
}

async function fetchTenant(slug) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TENANT_TIMEOUT_MS);
  try {
    const res = await fetch(`/api/tenants?slug=${encodeURIComponent(slug)}`, { signal: ctrl.signal });
    if (res.status === 404) return { enabled: false, name: "" };
    if (!res.ok) return null;
    const data = await res.json();
    return { enabled: isPseudonymousTenant(data), name: data?.name || "" };
  } catch {
    return null; // network or timeout: the endpoint stays the authority
  } finally {
    clearTimeout(timer);
  }
}

export default function PseudonymousJoin() {
  if (!CLERK_PUBLISHABLE_KEY) {
    return (
      <main id="main" style={{ padding: 32, fontFamily: "Inter,sans-serif", color: P.slate2 }}>
        {t("Sign-in required: set VITE_CLERK_PUBLISHABLE_KEY in .env.local.")}
      </main>
    );
  }
  return <JoinFlow />;
}

function JoinFlow() {
  const { slug: rawSlug } = useParams();
  const slug = /^[a-z0-9-]+$/.test(rawSlug || "") ? rawSlug : "";
  const navigate = useNavigate();
  const { isLoaded: authLoaded, isSignedIn } = useAuth();
  const { isLoaded: signInLoaded, signIn, setActive } = useSignIn();
  const [phase, setPhase] = React.useState("checking"); // checking | form | key | signing_in | disabled
  const [programme, setProgramme] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [status, setStatus] = React.useState("");
  const [errors, setErrors] = React.useState({ code: "", key: "", continue: "" });
  const [typedKey, setTypedKey] = React.useState("");
  const [account, setAccount] = React.useState(null); // { key, pseudonym, remember } after a join
  const inFlight = React.useRef(false);
  const started = React.useRef(false);

  // `?next=` (06-spec S-15): a study-guide link that sent the student here
  // lands back on the guide. safeNext passes only this tenant's /guide paths;
  // anything else (absolute, //host, encoded slashes, another tenant) → planner.
  const [searchParams] = useSearchParams();
  const next = safeNext(searchParams.get("next"), slug);
  const goToDestination = React.useCallback(
    () => navigate(next ?? `/${slug}`, { replace: true }),
    [navigate, next, slug]
  );

  // Signed in (a live session, or another tab) → straight to the destination,
  // except while a new key is on screen: it must stay visible until saved.
  React.useEffect(() => {
    if (authLoaded && isSignedIn && phase !== "key") goToDestination();
  }, [authLoaded, isSignedIn, phase, goToDestination]);

  // Redeems a personal key: our ticket, then Clerk's ticket sign-in.
  // `from` is where a failure lands: "form" (typed or stored key) or "key"
  // (Continue after joining, so the new key never leaves the screen).
  const signInWithKey = React.useCallback(
    async (key, { remember, fromStorage = false, from = "form" }) => {
      const field = from === "key" ? "continue" : "key";
      const fail = (text) => {
        setStatus("");
        setErrors((e) => ({ ...e, [field]: text }));
        setPhase(from);
      };
      let answer;
      try {
        answer = await postPseudonymous("signin", slug, { key });
      } catch {
        return fail(TEXT.failed());
      }
      if (answer.status === 404) return setPhase("disabled");
      if (answer.status === 401 && fromStorage) {
        // The stored key no longer opens anything: forget it, ask for one.
        forgetAllStoredKeys();
        setTypedKey("");
        setStatus("");
        return setPhase("form");
      }
      if (answer.status !== 200 || !answer.data.ticket) return fail(errorFor(answer.status, "key"));

      for (let attempt = 0; ; attempt++) {
        try {
          const result = await signIn.create({ strategy: "ticket", ticket: answer.data.ticket });
          if (result.status !== "complete") return fail(TEXT.failed());
          if (remember) {
            writeStoredKey(slug, groupSecret(normalizeSecret(key, KEY_LENGTH)));
            clearEphemeral(slug);
          } else {
            markEphemeral(slug);
          }
          await setActive({ session: result.createdSessionId });
          return goToDestination();
        } catch (err) {
          if (!isClerkRateLimit(err)) return fail(TEXT.failed());
          if (attempt >= CLERK_RETRY_DELAYS_MS.length) return fail(TEXT.clerkBusy());
          setStatus(t("Signing you in…"));
          await wait(CLERK_RETRY_DELAYS_MS[attempt]);
        }
      }
    },
    [slug, signIn, setActive, goToDestination]
  );

  // Mount order (S6): Clerk loaded → tenant check → stored key or the form.
  React.useEffect(() => {
    if (!authLoaded || !signInLoaded || isSignedIn || started.current) return;
    started.current = true;
    (async () => {
      const tenant = slug ? await fetchTenant(slug) : { enabled: false, name: "" };
      if (tenant && !tenant.enabled) return setPhase("disabled");
      if (tenant?.name) setProgramme(tenant.name);
      const stored = readStoredKey(slug);
      if (!stored) return setPhase("form");
      setTypedKey(stored);
      setPhase("signing_in");
      await signInWithKey(stored, { remember: true, fromStorage: true });
    })();
  }, [authLoaded, signInLoaded, isSignedIn, slug, signInWithKey]);

  // One request at a time, whatever the number of clicks.
  async function guarded(fn) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      await fn();
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  function onJoin(rawCode, remember) {
    return guarded(async () => {
      setErrors({ code: "", key: "", continue: "" });
      const code = normalizeSecret(rawCode, CODE_LENGTH);
      if (!code) return setErrors((e) => ({ ...e, code: TEXT.code() }));
      let answer;
      try {
        answer = await postPseudonymous("join", slug, { code });
      } catch {
        return setErrors((e) => ({ ...e, code: TEXT.failed() }));
      }
      if (answer.status === 404) return setPhase("disabled");
      if (answer.status !== 201 || !answer.data.key) {
        return setErrors((e) => ({ ...e, code: errorFor(answer.status, "code") }));
      }
      if (remember) writeStoredKey(slug, answer.data.key);
      setAccount({ key: answer.data.key, pseudonym: answer.data.pseudonym || "", remember });
      setPhase("key");
    });
  }

  function onSignIn(rawKey, remember) {
    return guarded(async () => {
      setErrors({ code: "", key: "", continue: "" });
      setTypedKey(rawKey);
      const key = normalizeSecret(rawKey, KEY_LENGTH);
      if (!key) return setErrors((e) => ({ ...e, key: TEXT.key() }));
      await signInWithKey(key, { remember });
    });
  }

  function onContinue() {
    return guarded(async () => {
      setErrors((e) => ({ ...e, continue: "" }));
      await signInWithKey(normalizeSecret(account.key, KEY_LENGTH), { remember: account.remember, from: "key" });
    });
  }

  return (
    <main id="main" style={{ minHeight: "100vh", background: P.bg, fontFamily: bd, color: P.text }}>
      <div style={{ maxWidth: 880, margin: "0 auto", padding: "32px 16px 48px" }}>
        {phase === "checking" || phase === "signing_in" ? (
          <p role="status" style={{ color: P.text2, fontSize: 15 }}>
            {phase === "signing_in" ? status || t("Signing you in…") : t("Loading…")}
          </p>
        ) : phase === "disabled" ? (
          <DisabledNotice slug={slug} />
        ) : phase === "key" ? (
          <KeyScreen account={account} busy={busy} status={status} error={errors.continue} onContinue={onContinue} />
        ) : (
          <JoinForm
            programme={programme}
            busy={busy}
            status={status}
            errors={errors}
            initialKey={typedKey}
            onJoin={onJoin}
            onSignIn={onSignIn}
          />
        )}
      </div>
    </main>
  );
}

function StaffSignIn() {
  return (
    <button
      type="button"
      onClick={() => window.Clerk?.openSignIn?.()}
      style={{
        background: "none",
        border: "none",
        padding: "12px 0",
        minHeight: 44,
        color: P.link,
        textDecoration: "underline",
        cursor: "pointer",
        fontFamily: bd,
        fontSize: 14,
      }}
    >
      {t("Staff sign in")}
    </button>
  );
}

function DisabledNotice({ slug }) {
  // On a listed slug the guard sends a signed-out visitor straight back here,
  // so a link to the planner would only loop.
  const loops = isPseudonymousSlug(slug);
  return (
    <section>
      <h1 style={{ fontSize: 24, fontWeight: 700, color: P.ink, margin: "0 0 12px" }}>
        {t("ID accounts aren't enabled for this programme")}
      </h1>
      {loops || !slug ? (
        <StaffSignIn />
      ) : (
        <a href={`/${slug}`} style={{ color: P.link, fontSize: 14 }}>
          {t("Go to the planner")}
        </a>
      )}
    </section>
  );
}

const panelStyle = {
  flex: "1 1 300px",
  minWidth: 0,
  background: P.card,
  border: `1px solid ${P.border}`,
  borderRadius: T.rCard,
  boxShadow: T.shadowCard,
  padding: 24,
  display: "flex",
  flexDirection: "column",
  gap: 12,
};

const inputStyle = {
  fontSize: 16,
  fontFamily: MONO,
  letterSpacing: 1,
  padding: "10px 12px",
  minHeight: 44,
  border: `1px solid ${P.border}`,
  borderRadius: T.rMd,
  background: P.card,
  color: P.ink,
  width: "100%",
  boxSizing: "border-box",
};

function JoinForm({ programme, busy, status, errors, initialKey, onJoin, onSignIn }) {
  return (
    <>
      <header style={{ marginBottom: 24 }}>
        <div style={{ marginBottom: 16 }}>
          <VettaMark size={36} />
        </div>
        <h1 style={{ fontSize: 28, fontWeight: 700, color: P.ink, margin: "0 0 8px", lineHeight: 1.15 }}>
          {programme ? t("Vetta for {name}", { name: programme }) : "Vetta"}
        </h1>
        <p style={{ fontSize: 16, color: P.text2, margin: "0 0 4px", lineHeight: 1.5 }}>
          {t("Accounts here have no name or email. You get a personal key instead.")}
        </p>
        <p style={{ fontSize: 15, color: P.text2, margin: 0, lineHeight: 1.5 }}>
          {t("Only you will have the key. Nobody, including us, can recover it.")}
        </p>
      </header>
      {status && (
        <p role="status" style={{ color: P.text2, fontSize: 14 }}>
          {status}
        </p>
      )}
      <div style={{ display: "flex", flexWrap: "wrap", gap: 16 }}>
        <SecretPanel
          id="join-code"
          title={t("New here?")}
          label={t("Cohort code")}
          button={t("Create my account")}
          busy={busy}
          error={errors.code}
          onSubmit={onJoin}
        />
        <SecretPanel
          id="join-key"
          title={t("Already have a key?")}
          label={t("Personal key")}
          button={t("Sign in")}
          busy={busy}
          error={errors.key}
          initialValue={initialKey}
          onSubmit={onSignIn}
        />
      </div>
      <StaffSignIn />
    </>
  );
}

function SecretPanel({ id, title, label, button, busy, error, initialValue = "", onSubmit }) {
  const [value, setValue] = React.useState(initialValue);
  const [remember, setRemember] = React.useState(true);
  const errorId = `${id}-error`;
  return (
    <form
      style={panelStyle}
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit(value, remember);
      }}
    >
      <h2 style={{ fontSize: 18, fontWeight: 700, color: P.ink, margin: 0 }}>{title}</h2>
      <label htmlFor={`${id}-input`} style={{ fontSize: 14, color: P.text2 }}>
        {label}
      </label>
      <input
        id={`${id}-input`}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        autoCapitalize="characters"
        autoComplete="off"
        spellCheck={false}
        aria-describedby={errorId}
        aria-invalid={error ? true : undefined}
        style={inputStyle}
      />
      <p id={errorId} role="alert" style={{ color: P.red, fontSize: 14, margin: 0, minHeight: 20 }}>
        {error}
      </p>
      <label style={{ display: "flex", gap: 8, alignItems: "flex-start", fontSize: 14, color: P.text, minHeight: 44 }}>
        <input
          type="checkbox"
          checked={remember}
          onChange={(e) => setRemember(e.target.checked)}
          style={{ width: 20, height: 20, marginTop: 1 }}
        />
        <span>
          {t("Keep me signed in on this device")}
          <br />
          <span style={{ color: P.text3, fontSize: 13 }}>{t("Untick on a shared computer.")}</span>
        </span>
      </label>
      <Btn primary type="submit" disabled={busy}>
        {button}
      </Btn>
    </form>
  );
}

function downloadKey(key, pseudonym) {
  try {
    const text = `${t("Your personal key for Vetta")}\n\n${key}\n\n${pseudonym}\n`;
    const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "vetta-personal-key.txt";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  } catch {
    /* no download support: Copy and the password manager remain */
  }
}

function KeyScreen({ account, busy, status, error, onContinue }) {
  const headingRef = React.useRef(null);
  const [saved, setSaved] = React.useState(false);
  const [shown, setShown] = React.useState(false);
  const [announce, setAnnounce] = React.useState("");
  const canShare =
    typeof navigator !== "undefined" &&
    typeof navigator.share === "function" &&
    window.matchMedia?.("(max-width: 700px)")?.matches;

  React.useEffect(() => {
    headingRef.current?.focus();
  }, []);

  function copy() {
    navigator.clipboard
      ?.writeText(account.key)
      .then(() => setAnnounce(t("Copied")))
      .catch(() => {});
  }

  return (
    <section style={{ ...panelStyle, maxWidth: 560 }}>
      <h1 ref={headingRef} tabIndex={-1} style={{ fontSize: 24, fontWeight: 700, color: P.ink, margin: 0 }}>
        {t("Save your personal key")}
      </h1>
      <p style={{ fontSize: 15, color: P.text2, margin: 0, lineHeight: 1.5 }}>
        {t("Only you will have the key. Nobody, including us, can recover it.")}
      </p>
      <PersonalKey value={account.key} />
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
        <Btn small onClick={copy}>
          {t("Copy")}
        </Btn>
        <Btn small onClick={() => downloadKey(account.key, account.pseudonym)}>
          {t("Download as .txt")}
        </Btn>
        {canShare && (
          <Btn small onClick={() => navigator.share({ text: account.key }).catch(() => {})}>
            {t("Share")}
          </Btn>
        )}
      </div>
      <p aria-live="polite" style={{ fontSize: 13, color: P.text2, margin: 0, minHeight: 18 }}>
        {announce}
      </p>
      <form
        style={{ display: "flex", flexDirection: "column", gap: 12 }}
        onSubmit={(e) => {
          e.preventDefault();
          if (saved) onContinue();
        }}
      >
        {/* So a password manager offers to save the key against the label. */}
        <label style={{ fontSize: 13, color: P.text2 }}>
          {t("Account")}
          <input readOnly autoComplete="username" value={account.pseudonym} style={inputStyle} />
        </label>
        <label style={{ fontSize: 13, color: P.text2 }}>
          {t("Personal key")}
          <span style={{ display: "flex", gap: 8 }}>
            <input
              readOnly
              type={shown ? "text" : "password"}
              autoComplete="new-password"
              value={account.key}
              style={inputStyle}
            />
            <Btn small onClick={() => setShown((s) => !s)}>
              {shown ? t("Hide") : t("Show")}
            </Btn>
          </span>
        </label>
        <label style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 15, color: P.text, minHeight: 44 }}>
          <input
            type="checkbox"
            required
            checked={saved}
            onChange={(e) => setSaved(e.target.checked)}
            style={{ width: 20, height: 20 }}
          />
          {t("I have saved my key")}
        </label>
        {status && (
          <p role="status" style={{ color: P.text2, fontSize: 14, margin: 0 }}>
            {status}
          </p>
        )}
        <p id="join-continue-error" role="alert" style={{ color: P.red, fontSize: 14, margin: 0, minHeight: 20 }}>
          {error}
        </p>
        <Btn primary type="submit" disabled={!saved || busy} aria-describedby="join-continue-error">
          {t("Continue to the planner")}
        </Btn>
      </form>
    </section>
  );
}

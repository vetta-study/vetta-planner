// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

import React from "react";
import { CONTACT_EMAIL } from "../lib/contact.js";
import { P } from "../lib/theme.js";

const LAST_UPDATED = "22 October 2026";
const SERVICE_URL = "www.vetta.study";

const styles = {
  page: {
    fontFamily: "Inter,'Segoe UI',system-ui,sans-serif",
    background: P.bg,
    minHeight: "100vh",
    color: P.text,
    letterSpacing: "-0.01em",
  },
  wrap: { maxWidth: 780, margin: "0 auto", padding: "48px 24px 80px" },
  nav: { display: "flex", gap: 24, marginBottom: 40, borderBottom: "1px solid #E2E8F0", paddingBottom: 16 },
  navLink: { fontSize: 14, fontWeight: 600, color: P.link, textDecoration: "none", cursor: "pointer" },
  badge: {
    display: "inline-block",
    background: "#EFF6FF",
    color: P.link,
    fontSize: 11,
    fontWeight: 700,
    padding: "2px 8px",
    borderRadius: 4,
    marginBottom: 8,
  },
  h1: { fontSize: 28, fontWeight: 800, color: P.navyLt, letterSpacing: "-0.03em", marginBottom: 6 },
  meta: { fontSize: 12, color: P.text3, marginBottom: 40 },
  h2: {
    fontSize: 16,
    fontWeight: 700,
    color: P.navyLt,
    marginTop: 36,
    marginBottom: 10,
    paddingBottom: 6,
    borderBottom: "2px solid #EFF6FF",
  },
  p: { fontSize: 14, color: P.textSub, lineHeight: 1.8, marginBottom: 12 },
  ul: { fontSize: 14, color: P.textSub, lineHeight: 1.8, marginBottom: 12, paddingLeft: 20 },
  li: { marginBottom: 4 },
  divider: { borderTop: "2px solid #E2E8F0", margin: "56px 0" },
  table: { width: "100%", borderCollapse: "collapse", fontSize: 13, marginBottom: 16 },
  th: {
    textAlign: "left",
    padding: "8px 12px",
    background: P.borderLt,
    fontWeight: 700,
    color: P.navyLt,
    borderBottom: "2px solid #E2E8F0",
  },
  td: { padding: "8px 12px", borderBottom: "1px solid #F1F5F9", color: P.textSub, verticalAlign: "top" },
  highlight: {
    background: P.ppdLt,
    border: "1px solid #FED7AA",
    borderRadius: 8,
    padding: "14px 18px",
    fontSize: 13,
    color: P.ppd,
    marginBottom: 20,
  },
};

function Section({ id, title, children }) {
  return (
    <div id={id}>
      <h2 style={styles.h2}>{title}</h2>
      {children}
    </div>
  );
}

function PrivacyPolicy() {
  return (
    <div>
      <div style={styles.badge}>Privacy Policy</div>
      <h1 style={styles.h1}>Privacy Policy</h1>
      <p style={styles.meta}>
        Last updated: {LAST_UPDATED} &nbsp;·&nbsp; Applies to {SERVICE_URL}
      </p>

      <Section title="1. Who we are">
        <p style={styles.p}>
          The data controller for this service is <strong>Alessandro Miccolo</strong>, an individual developer based in
          Germany (Bavaria). Contact:{" "}
          <a href={`mailto:${CONTACT_EMAIL}`} style={{ color: P.link }}>
            {CONTACT_EMAIL}
          </a>
          .
        </p>
        <p style={styles.p}>
          This Privacy Policy explains how we collect, use, and protect personal data when you use the AE Planner study
          planning tool (the "Service").
        </p>
        <p style={styles.p}>
          <strong>When this policy applies.</strong> This policy governs your use of AE Planner as an individual. Where
          your university has contracted AE Planner for its own students,{" "}
          <strong>that university is the data controller</strong> for the data processed under that arrangement, we act
          as its processor on its instructions, and its own privacy notice applies to that processing. If you are unsure
          which applies to you, ask us at {CONTACT_EMAIL}.
        </p>
        <p style={styles.p}>
          If you used AE Planner on your own before joining a university that has contracted us, the data you created
          beforehand stays under this policy — joining does not move it retroactively into your university’s
          arrangement. Everything you do from the point you join is covered by that arrangement instead.
        </p>
      </Section>

      <Section title="2. What data we collect">
        <table style={styles.table}>
          <thead>
            <tr>
              <th style={styles.th}>Data</th>
              <th style={styles.th}>Source</th>
              <th style={styles.th}>Purpose</th>
              <th style={styles.th}>Legal basis</th>
            </tr>
          </thead>
          <tbody>
            {[
              ["Email address, name", "Clerk (sign-in)", "Account identification, support", "Contract (Art. 6(1)(b))"],
              [
                "Study plan choices (courses, track, profile)",
                "Your inputs",
                "Core service functionality",
                "Contract (Art. 6(1)(b))",
              ],
              [
                "AI query text (interests, ambitions)",
                "Your inputs",
                "AI course suggestions",
                "Contract (Art. 6(1)(b))",
              ],
              [
                "Usage events (AI calls, plan saves)",
                "Automatic",
                "Rate limiting, analytics",
                "Legitimate interests (Art. 6(1)(f))",
              ],
              ["IP address", "Server logs", "Security, abuse prevention", "Legitimate interests (Art. 6(1)(f))"],
              [
                "ID accounts (programmes that use them): no name and no email; a random account label; a one-way hash of your personal key; the shared cohort code you joined with; sign-in session IP address and browser (held by Clerk); server usage events keyed to the account id (sent to PostHog)",
                "Account creation, Clerk (sign-in), automatic",
                "Signing you in with a personal key instead of a name or email; security; analytics",
                "Contract (Art. 6(1)(b)); legitimate interests (Art. 6(1)(f)) for security and analytics",
              ],
              [
                "Personal TUMonline calendar (only if you connect it): your private TUMonline calendar link, stored encrypted; a reduced copy of your events — title, start and end time, room, event type and the course it matches",
                "You paste the link; we read the calendar from TUMonline",
                "Showing your own TUMonline events beside your plan and checking for clashes",
                "Contract (Art. 6(1)(b))",
              ],
              [
                "Course platform launch (Moodle or similar, only where your university connects it): a one-way code derived from your course-platform user id, and when you last opened Vetta from it",
                "Your university's course platform",
                "Opening Vetta from inside a course without signing in again",
                "Contract (Art. 6(1)(b))",
              ],
            ].map(([d, s, p, l]) => (
              <tr key={d}>
                <td style={styles.td}>{d}</td>
                <td style={styles.td}>{s}</td>
                <td style={styles.td}>{p}</td>
                <td style={styles.td}>{l}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p style={styles.p}>
          <strong>Personal TUMonline calendar.</strong> Your calendar link works like a password to your TUMonline
          calendar, so we store it encrypted and never show it again, log it or send it anywhere but TUMonline. We read
          the calendar only while you use Vetta: when you connect it, when you press refresh, and when Vetta next shows
          your calendar more than 6 hours after the last successful read. There is no background download. From each
          event we keep only the title, times, room, type and matching course, for the past 180 days and the next 12
          months; descriptions, attendees and organisers are never stored. Only you see these events — not your
          university's staff, and not us in any dashboard. Our usage statistics record that you connected or
          disconnected the calendar, and when you add a course from it, but never what is in it.
        </p>
        <p style={styles.p}>
          <strong>Course platform launch.</strong> When you open Vetta from your university's course platform (for
          example Moodle), the platform sends us your platform user id, your email address, your role and the course you
          came from (and often your name, which we ignore). We store a one-way code made from the user id, so the next
          launch finds your account, and our usage records note that you opened Vetta this way and when. Your email
          address is used at that moment to find your existing Vetta account and is not stored; if you are asked to sign
          in to confirm, a one-way code of it is used for about 15 minutes and then deleted with the launch record (see
          section 4). Your role is used only to show teachers the page for adding a Vetta link to their course and never
          gives you any role in Vetta. A launch never creates a Vetta account.
        </p>
        <p style={styles.p}>
          We do not collect special categories of personal data (health, race, religion, etc.) and do not knowingly
          collect data from persons under 16.
        </p>
      </Section>

      <Section title="3. Sub-processors">
        <p style={styles.p}>We share data with the following processors to deliver the Service:</p>
        <table style={styles.table}>
          <thead>
            <tr>
              <th style={styles.th}>Processor</th>
              <th style={styles.th}>Role</th>
              <th style={styles.th}>Location</th>
              <th style={styles.th}>Safeguard</th>
            </tr>
          </thead>
          <tbody>
            {[
              [
                "Clerk Inc.",
                "Authentication & session management",
                "USA",
                "EU-US Data Privacy Framework; SCCs + DPA, SOC 2 Type II",
              ],
              ["Neon Inc.", "Database storage (Postgres)", "EU (eu-central-1, Frankfurt)", "SCCs + DPA"],
              [
                "Google LLC",
                "AI language model (Gemini API, paid tier)",
                "USA / global (no EU-only guarantee)",
                "SCCs + Google Cloud Data Processing Addendum",
              ],
              [
                "Vercel Inc.",
                "Hosting & CDN",
                "USA (server functions in EU, Frankfurt; static files from global CDN)",
                "SCCs + DPA",
              ],
              ["Upstash Inc.", "Rate limiting & caching (Redis)", "EU (Frankfurt)", "SCCs + DPA"],
              ["Functional Software, Inc. (Sentry)", "Error monitoring", "EU (Frankfurt)", "SCCs + DPA"],
              ["PostHog Inc.", "Product analytics", "EU (Frankfurt)", "SCCs + DPA"],
              ["Resend Inc.", "Transactional email delivery", "USA", "SCCs + DPA"],
              [
                "GitHub, Inc. (Microsoft)",
                "Source code hosting & scheduled maintenance jobs",
                "USA",
                "EU-US Data Privacy Framework; SCCs via GitHub Data Protection Agreement",
              ],
            ].map(([n, r, l, s]) => (
              <tr key={n}>
                <td style={styles.td}>
                  <strong>{n}</strong>
                </td>
                <td style={styles.td}>{r}</td>
                <td style={styles.td}>{l}</td>
                <td style={styles.td}>{s}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p style={styles.p}>
          We use the Gemini API on Google's paid tier. Under Google's paid-service terms, prompts and responses are not
          used to train Google's models, and processing is governed by the Google Cloud Data Processing Addendum. The
          text sent to Gemini is what you typed (interests, ambitions, skills), your programme track and profile, and
          your course selections; it does not include your name or email address. Gemini processing takes place in the
          USA or globally, with no EU-only guarantee.
        </p>
        <p style={styles.p}>
          <strong>Career ambitions not on our list.</strong> When you add a career ambition that is not in the built-in
          list, the job title you typed (or a search term our AI derives from it) is sent to three public sources so we
          can describe that profession: the ESCO occupation database of the European Commission (EU), the Jobsuche
          job-board API of the German Federal Employment Agency (Bundesagentur für Arbeit, Germany), and Google Search
          through the Gemini API's search grounding (Google LLC, USA / global). Our server makes these requests, so they
          never receive your IP address, name, email address or any other account data, only the job title. Each source
          handles its request logs under its own terms. The title you typed is also saved in our database (Neon), so the
          same profession is not looked up twice, and recorded in our product analytics (PostHog).
        </p>
      </Section>

      <Section title="4. Data retention">
        <ul style={styles.ul}>
          <li style={styles.li}>
            <strong>Account and plan data</strong>: deleted immediately when you delete your account (via the in-app
            "Delete account" button), at the end of our agreement with your university if it asks us to delete it, and
            otherwise after 2 years of inactivity (2 years after your last active session), whichever is sooner.
          </li>
          <li style={styles.li}>
            <strong>Anonymised analytics events</strong>: retained indefinitely for aggregate reporting.
          </li>
          <li style={styles.li}>
            <strong>Server logs (IP address)</strong>: deleted after 30 days.
          </li>
          <li style={styles.li}>
            <strong>Personal TUMonline calendar</strong>: the link and every stored event are deleted when you
            disconnect the calendar, when you delete your account, and automatically after 180 days without use.
          </li>
          <li style={styles.li}>
            <strong>Course platform link</strong>: deleted when you delete your account. The short-lived records a
            launch needs stop working after about 15 minutes and are deleted automatically about a day after that.
          </li>
        </ul>
        <p style={styles.p}>
          When you delete your account, <strong>all data identifying you</strong> is permanently erased within 24 hours
          from our database and from Clerk — your account, plans, submissions, messages and activity events.
        </p>
        <p style={styles.p}>
          <strong>What remains, and why.</strong> Three things survive account deletion, none of which identifies you:
        </p>
        <ul style={styles.ul}>
          <li style={styles.li}>
            <strong>Aggregate course counters</strong> — how often a course was chosen across all students. No longer
            linked to you or to any individual.
          </li>
          <li style={styles.li}>
            <strong>Cached AI responses</strong> — stored against a content hash with no user reference, and expire on
            their own.
          </li>
          <li style={styles.li}>
            <strong>Error and analytics records</strong> held by our monitoring providers (Sentry, PostHog). We are
            extending account deletion to reach these; until then, you can ask us to remove them directly.
          </li>
        </ul>
      </Section>

      <Section title="5. Your rights (GDPR)">
        <p style={styles.p}>As an EU/EEA data subject, you have the following rights:</p>
        <ul style={styles.ul}>
          <li style={styles.li}>
            <strong>Access</strong> — request a copy of your personal data. You can also download it yourself at any
            time: open the account menu in the planner and choose "Download my data" to get your account, plans,
            activity and any university-login, course-platform and personal-calendar links as one JSON file (never the
            calendar link itself or the one-way codes).
          </li>
          <li style={styles.li}>
            <strong>Rectification</strong> — correct inaccurate data.
          </li>
          <li style={styles.li}>
            <strong>Erasure</strong> — delete your account and all data via Settings → Delete account, or by emailing
            us.
          </li>
          <li style={styles.li}>
            <strong>Portability</strong> — request your plan data in a machine-readable format.
          </li>
          <li style={styles.li}>
            <strong>Restriction / Objection</strong> — limit or object to processing based on legitimate interests.
          </li>
          <li style={styles.li}>
            <strong>Lodge a complaint</strong> — with your national data protection authority (in Bavaria, where the
            controller is based:{" "}
            <a href="https://www.lda.bayern.de" style={{ color: P.link }} target="_blank" rel="noopener noreferrer">
              Bayerisches Landesamt für Datenschutzaufsicht (BayLDA)
            </a>
            ).
          </li>
        </ul>
        <p style={styles.p}>
          To exercise any right, email{" "}
          <a href={`mailto:${CONTACT_EMAIL}`} style={{ color: P.link }}>
            {CONTACT_EMAIL}
          </a>
          . We respond within 30 days.
        </p>
      </Section>

      <Section title="6. Business contacts (B2B outreach)">
        <p style={styles.p}>
          Separately from the Service's own users, we maintain a small internal list of professional contacts at
          universities and other educational institutions for B2B sales outreach — e.g. a programme coordinator's
          publicly-listed work email found on an official staff-directory page. This is processed under{" "}
          <strong>legitimate interests (Art. 6(1)(f))</strong>: using a person's publicly-available professional contact
          details for a purpose relevant to their professional role. We collect only a name, professional role/title,
          department, work email address, the public professional profile URL (e.g. LinkedIn) where one appears in
          public search results, and the source page each detail came from — never a phone number, private email,
          personal social account, or home address. We may hold more than one contact per institution where several
          people share responsibility for a programme's curriculum. We never contact anyone automatically; every
          outreach draft is reviewed and sent manually by a human.
        </p>
        <p style={styles.p}>
          If you are one of these contacts and would like your information corrected or removed, email{" "}
          <a href={`mailto:${CONTACT_EMAIL}`} style={{ color: P.link }}>
            {CONTACT_EMAIL}
          </a>{" "}
          — we will remove it within 30 days.
        </p>
      </Section>

      <Section title="7. Cookies and local storage">
        <p style={styles.p}>We use only essential cookies and storage:</p>
        <ul style={styles.ul}>
          <li style={styles.li}>
            <strong>Clerk session cookie</strong> — required to keep you signed in.
          </li>
          <li style={styles.li}>
            <strong>localStorage (plan data)</strong> — caches your plan in your browser so it loads instantly and works
            offline. Also stores small flags (your analytics choice, first-run disclaimer acknowledged).
          </li>
          <li style={styles.li}>
            <strong>localStorage (ID accounts: personal key)</strong> — only on programmes that use ID accounts, and
            only if “Keep me signed in on this device” is ticked: your personal key, so this device can sign you back
            in. If you untick the box, we store only a small marker that the session should end when the browser closes.
            Signing out or deleting your account removes both. Essential.
          </li>
          <li style={styles.li}>
            <strong>ae_pseudo_alive session cookie</strong> — only on programmes that use ID accounts, and only if “Keep
            me signed in on this device” is unticked. It has no expiry date, so the browser drops it when it closes, and
            we then sign you out. Some browsers restore session cookies after a restart, so on those you may stay signed
            in. Essential.
          </li>
          <li style={styles.li}>
            <strong>PostHog analytics cookie and localStorage</strong> — only if you click Accept in the analytics
            consent dialog. Used for product analytics and session replay with all text and inputs masked. If you
            decline, PostHog is never loaded and nothing is stored.
          </li>
        </ul>
        <p style={styles.p}>
          We do not use advertising or cross-site tracking cookies. Separately, we record basic usage events (for
          example, that a plan was saved) in our own database to run the service; these do not use cookies.
        </p>
      </Section>

      <Section title="8. Changes to this policy">
        <p style={styles.p}>
          We will notify signed-in users of material changes via email. The current version is always published at this
          URL. Continued use after 30 days of a change notification constitutes acceptance.
        </p>
      </Section>
    </div>
  );
}

function TermsOfService() {
  return (
    <div>
      <div style={styles.badge}>Terms of Service</div>
      <h1 style={styles.h1}>Terms of Service</h1>
      <p style={styles.meta}>
        Last updated: {LAST_UPDATED} &nbsp;·&nbsp; Applies to {SERVICE_URL}
      </p>

      <div style={styles.highlight}>
        <strong>Plain English summary:</strong> AE Planner is a study planning tool for MSc Aerospace Engineering
        students. It helps you organise your courses and get AI suggestions. It is not an official academic advisory
        service. Always verify your plan with your faculty's official study guide and advisor.
      </div>

      <Section title="1. The Service">
        <p style={styles.p}>
          AE Planner ("Service") is a web application operated by Alessandro Miccolo ("we", "us") that helps students at
          participating universities plan their MSc Aerospace Engineering programme. The Service provides course
          catalogue access, plan management, AI-powered suggestions, and advisor sharing tools.
        </p>
      </Section>

      <Section title="2. Eligibility and accounts">
        <p style={styles.p}>
          The Service is available to anyone who creates an account. Institutional access (course catalogue, AI
          features) is provided at the discretion of the relevant university. You must be at least 16 years old to
          create an account.
        </p>
        <p style={styles.p}>
          You are responsible for maintaining the security of your account. You must not share your account credentials
          or allow others to use your account.
        </p>
      </Section>

      <Section title="3. Permitted use">
        <p style={styles.p}>You may use the Service for personal, non-commercial academic planning. You must not:</p>
        <ul style={styles.ul}>
          <li style={styles.li}>Scrape, copy, or redistribute the Service or its course data;</li>
          <li style={styles.li}>Attempt to access another user's data;</li>
          <li style={styles.li}>Use the AI features to generate content unrelated to study planning;</li>
          <li style={styles.li}>Circumvent rate limits or other technical restrictions;</li>
          <li style={styles.li}>Use the Service in any unlawful manner.</li>
        </ul>
      </Section>

      <Section title="4. AI-generated content">
        <p style={styles.p}>
          <strong>Important:</strong> AI suggestions (course recommendations, plan feedback) are generated by a language
          model and may be inaccurate, outdated, or incomplete. They do not constitute official academic advice and are
          not a substitute for your faculty's study guide, official programme regulations, or an advisor's opinion.
        </p>
        <p style={styles.p}>
          You are solely responsible for verifying that your plan satisfies your programme's requirements. We accept no
          liability for academic consequences arising from reliance on AI-generated content.
        </p>
      </Section>

      <Section title="5. Intellectual property">
        <p style={styles.p}>
          All software, design, and content of the Service is owned by Alessandro Miccolo and protected by copyright
          law. Course catalogue data is sourced from publicly available university materials and is reproduced for
          informational purposes.
        </p>
        <p style={styles.p}>
          You retain ownership of the plan data you create. By using the Service, you grant us a limited licence to
          store and process your plan data solely for the purpose of providing the Service.
        </p>
      </Section>

      <Section title="6. Service availability and changes">
        <p style={styles.p}>
          We aim for continuous availability but do not guarantee it. The Service is provided on an "as is" and "as
          available" basis. We may modify, suspend, or discontinue any part of the Service at any time with reasonable
          notice to active users where possible.
        </p>
        <p style={styles.p}>
          Course data may not be current. Always cross-reference with your university's official course catalogue.
        </p>
      </Section>

      <Section title="7. Limitation of liability">
        <p style={styles.p}>
          To the fullest extent permitted by applicable law, Alessandro Miccolo's total liability to you for any claim
          arising from use of the Service is limited to the amount you paid for the Service in the 12 months preceding
          the claim. We are not liable for indirect, incidental, consequential, or punitive damages.
        </p>
        <p style={styles.p}>
          Nothing in these Terms limits liability for death or personal injury caused by negligence, fraud, or any
          liability that cannot be excluded under applicable law.
        </p>
      </Section>

      <Section title="8. Termination">
        <p style={styles.p}>
          You may delete your account at any time via the in-app Delete Account option. We may suspend or terminate your
          access if you violate these Terms, with or without notice depending on the severity of the violation.
        </p>
      </Section>

      <Section title="9. Governing law">
        <p style={styles.p}>
          These Terms are governed by the laws of Italy. Any dispute arising from or related to these Terms shall be
          subject to the exclusive jurisdiction of the courts of Italy, without prejudice to your rights as a consumer
          under the law of your country of residence.
        </p>
      </Section>

      <Section title="10. Contact">
        <p style={styles.p}>
          Questions about these Terms:{" "}
          <a href={`mailto:${CONTACT_EMAIL}`} style={{ color: P.link }}>
            {CONTACT_EMAIL}
          </a>
          .
        </p>
      </Section>
    </div>
  );
}

export default function Legal() {
  const [tab, setTab] = React.useState("privacy");

  return (
    <div style={styles.page}>
      <div style={styles.wrap}>
        <div style={styles.nav}>
          <button
            type="button"
            style={{
              ...styles.navLink,
              color: tab === "privacy" ? P.link : P.text2,
              paddingBottom: 8,
              background: "none",
              border: "none",
              borderBottom: tab === "privacy" ? "2px solid #2563EB" : "2px solid transparent",
              cursor: "pointer",
            }}
            onClick={() => setTab("privacy")}
          >
            Privacy Policy
          </button>
          <button
            type="button"
            style={{
              ...styles.navLink,
              color: tab === "tos" ? P.link : P.text2,
              paddingBottom: 8,
              background: "none",
              border: "none",
              borderBottom: tab === "tos" ? "2px solid #2563EB" : "2px solid transparent",
              cursor: "pointer",
            }}
            onClick={() => setTab("tos")}
          >
            Terms of Service
          </button>
          <span style={{ marginLeft: "auto", fontSize: 12, color: P.text3, alignSelf: "center" }}>
            <a href="/" style={{ color: P.text3 }}>
              ← Back to planner
            </a>
          </span>
        </div>

        {tab === "privacy" ? <PrivacyPolicy /> : <TermsOfService />}

        <div
          style={{
            marginTop: 48,
            paddingTop: 24,
            borderTop: "1px solid #E2E8F0",
            fontSize: 12,
            color: P.text3,
            display: "flex",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: 8,
          }}
        >
          <span>© 2025 Alessandro Miccolo — All rights reserved</span>
          <span>
            Contact:{" "}
            <a href={`mailto:${CONTACT_EMAIL}`} style={{ color: P.text2 }}>
              {CONTACT_EMAIL}
            </a>
          </span>
        </div>
      </div>
    </div>
  );
}

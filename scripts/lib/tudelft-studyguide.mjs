// tudelft-studyguide.mjs — shared plumbing for talking to the TU Delft public
// study-guide API (curriculum.tudelft.nl). Extracted from
// fetch-tudelft-descriptions.mjs so audit-tudelft-fields.mjs doesn't duplicate
// the sweep/match logic. See that script's header comment for the API shape.

import { normalizeRichText } from "../../api/_lib/studyguide/richText.js";

const API = "https://curriculum.tudelft.nl/publisher/api/v0/opleidingen";
const PAGE = 100;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A full-year sweep is ~55 requests of ~1 MB each and the API starts 503-ing
// partway through if they arrive back to back. Retry on 5xx/429 with backoff,
// and pace the sweep so a re-run does not look like an attack.
export async function api(path, { method = "GET", body = null, attempt = 0 } = {}) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      Accept: "application/json",
      ...(body ? { "Content-Type": "application/json" } : {}),
      // The API is public, but a bare fetch UA gets throttled harder.
      "User-Agent": "ae-planner catalogue sync (github.com/ae-planner)",
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (!res.ok) {
    const retryable = res.status === 429 || res.status >= 500;
    if (retryable && attempt < 5) {
      const wait = 2000 * 2 ** attempt;
      console.log(`[retry] ${method} ${path} -> HTTP ${res.status}, waiting ${wait}ms`);
      await sleep(wait);
      return api(path, { method, body, attempt: attempt + 1 });
    }
    throw new Error(`${method} ${path} -> HTTP ${res.status}`);
  }
  return res.json();
}

/** Published academic years, newest first. */
export async function listYears() {
  const j = await api("/filters");
  const jaar = (j.data || []).find((d) => d.attributes?.name === "jaar");
  const opts = jaar?.attributes?.settings?.options?.en || [];
  return opts
    .map((o) => o.value)
    .sort()
    .reverse();
}

/**
 * Every course of one academic year, keeping only codes the caller still wants.
 * `wanted` is consulted per page so we never hold the whole university in memory.
 *
 * By default a course code keeps only its first-seen row (`kept: Map<code, {id,data}>`)
 * — descriptions are byte-identical across a code's duplicate rows (one per programme
 * that lists it), so first-wins is fine for that. Pass `{ keepAll: true }` when the
 * caller needs fields that DO differ per duplicate row (e.g. `programmaonderdelen`,
 * which encodes which curriculum page/track/profile that specific row was listed
 * under) — then `kept` maps code -> array of every `{id, data}` row seen.
 */
export async function sweepYear(year, wanted, { keepAll = false } = {}) {
  const kept = new Map();
  let offset = 0;
  let total = null;
  let seen = 0;
  while (total === null || seen < total) {
    const j = await api(`/items/search?type_canonical_name=modules&size=${PAGE}&offset=${offset}`, {
      method: "POST",
      body: { query: "", filters: { jaar: [year] }, language: "en" },
    });
    total = j.meta?.total ?? 0;
    const page = j.data || [];
    if (page.length === 0) break;
    for (const item of page) {
      const d = item.attributes?.data;
      if (!d?.code) continue;
      if (!wanted.has(d.code)) continue;
      if (keepAll) {
        if (!kept.has(d.code)) kept.set(d.code, []);
        kept.get(d.code).push({ id: item.id, data: d });
      } else if (!kept.has(d.code)) {
        kept.set(d.code, { id: item.id, data: d });
      }
    }
    seen += page.length;
    offset = seen;
    await sleep(250);
  }
  return { kept, total };
}

// ── Code matching ────────────────────────────────────────────────────────────

// Our catalogue and the study guide disagree on suffixes: local codes carry the
// year a course was last revised (`AE4261-26`), a quarter split (`AE4ASM105-Q3`)
// or a `TU` service-teaching marker, and the study guide sometimes spaces a
// roman numeral (`AE4874 I` vs `AE4874-I`). Each rule is recorded on the match
// so a wrong one is auditable rather than silent.
export const MATCH_RULES = [
  ["exact", (c) => c],
  ["strip-year-suffix", (c) => c.replace(/-\d{2}$/, "")],
  ["strip-quarter-suffix", (c) => c.replace(/-Q\d$/i, "")],
  ["dash-to-space", (c) => c.replace(/-/, " ")],
  ["add-tu-suffix", (c) => `${c}TU`],
  ["strip-tu-suffix", (c) => c.replace(/TU$/, "")],
];

export function buildIndex(codes) {
  const loose = new Map();
  for (const code of codes) {
    const key = code.replace(/[\s-]/g, "").toUpperCase();
    if (!loose.has(key)) loose.set(key, code);
  }
  return loose;
}

export function matchCode(code, available, looseIndex) {
  for (const [rule, transform] of MATCH_RULES) {
    const candidate = transform(code);
    if (available.has(candidate)) return { rule, sgCode: candidate };
  }
  const hit = looseIndex.get(code.replace(/[\s-]/g, "").toUpperCase());
  if (hit) return { rule: "punctuation-insensitive", sgCode: hit };
  return null;
}

// ── Lecturer names ───────────────────────────────────────────────────────────

// docs/studyguide/06-spec.md §3.7. sqill publishes lecturers in four slots,
// `verantwoordelijk_docent_1..4`, each "", an HTML string or a string[] of
// them, and every entry fuses a name with an address:
//   <a href="mailto:s.colombo@…">Dr. S. Colombo  ✉</a>
// We keep the NAME only (D3: emails are never stored or shown; the
// course_details_lecturers_no_email check refuses any "@" anyway). The shared
// parser does the HTML work: it keeps an anchor's label, never a mailto href,
// decodes entities and redacts addresses.
export const MAX_LECTURERS = 12;
export const MAX_LECTURER_NAME_CHARS = 120;

// U+2709 ENVELOPE, the glyph sqill appends to every name, and the variation
// selectors (U+FE00–U+FE0F) that can ride along with it.
const LECTURER_GLYPHS_RE = /\u2709|[\uFE00-\uFE0F]/g;

const inlineText = (c) => c.map((r) => (r.t === "br" ? " " : r.v)).join("");

// Every visible string in the blocks; link hrefs are never read.
function blocksText(blocks) {
  const parts = [];
  for (const b of blocks) {
    if (b.c) parts.push(inlineText(b.c));
    for (const item of b.items ?? []) parts.push(inlineText(item));
    for (const row of [...(b.head ? [b.head] : []), ...(b.rows ?? [])]) parts.push(...row.map(inlineText));
  }
  return parts.join(" ");
}

function lecturerName(html) {
  const { blocks } = normalizeRichText(html, { from: "html" });
  return blocksText(blocks).replace(LECTURER_GLYPHS_RE, "").replace(/\s+/g, " ").trim();
}

function truncateName(name) {
  let cut = name.slice(0, MAX_LECTURER_NAME_CHARS);
  // Never leave half a surrogate pair at the cut.
  if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1);
  return cut.trimEnd();
}

/**
 * Lecturer names from sqill's four `verantwoordelijk_docent_*` slots.
 * Pure. Slot order is kept; the first spelling of a name wins.
 *
 * @param {Array<string|string[]|null|undefined>} slots  the slot values, 1→4
 * @returns {{ name: string, role: null }[]}  at most 12, names ≤120 chars.
 *   `role` is always null: which slot sqill labels "responsible" is not
 *   verified (06-spec §14), so a later fill-only run sets it.
 */
export function parseLecturers(slots) {
  if (!Array.isArray(slots)) return [];
  const entries = slots.flatMap((slot) => (Array.isArray(slot) ? slot : [slot])).filter((s) => typeof s === "string");
  const seen = new Set();
  const out = [];
  for (const entry of entries) {
    const name = lecturerName(entry);
    if (!name || name.includes("@")) continue;
    const key = name.toLocaleLowerCase("en");
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ name: truncateName(name), role: null });
    if (out.length === MAX_LECTURERS) break;
  }
  return out;
}

// ── Known code collisions ────────────────────────────────────────────────────

// Codes whose study-guide record is real text, but for a DIFFERENT course than
// ours — applying it would put the wrong subject under the name our students
// see. Both caught by `catalogue-guard` on 2026-09-10. `fetch-tudelft-descriptions.mjs`
// uses this to hold the description (keeping the existing summary); any other
// script diffing structured fields (EC/quarters/prereqs/tracks) against the
// study guide MUST also skip these two codes, or it will "diff" our data
// against a record that was never the same course to begin with.
export const HOLD = {
  ME46007:
    'our catalogue calls this "Microfluidics and Lab-on-Chip"; the study guide publishes "Measurement Technology" under the same code — one of the two records is stale',
  ME46055:
    'our catalogue calls this "Experimental Dynamics" (measurement practice); the study guide publishes "Engineering Dynamics" (Lagrange/Hamilton theory) under the same code',
};

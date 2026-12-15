// Structured rich text for course fields (docs/studyguide/06-spec.md §3).
//
// Course text arrives as HTML (the TU Delft study guide) or as plain text (an
// admin textarea, TUM). Neither is ever stored or rendered as HTML: every
// writer turns it into BLOCKS, a closed JSON shape the client renders as React
// text nodes only (never dangerouslySetInnerHTML — house rule, see
// src/components/cards/MatchWhy.jsx). No sanitiser library: a small tag/text
// tokeniser keeps a short allowlist of structure and drops everything else.
//
//   Inline = { t:"text", v, b?, i? } | { t:"link", href, v } | { t:"br" }
//   Block  = { type:"p", c:Inline[] } | { type:"h", level:3|4, c:Inline[] }
//          | { type:"ul"|"ol", items:Inline[][] } | { type:"table", head?, rows }
//
// Email addresses are removed everywhere (D3: emails are never stored or
// shown). redactEmails() runs inside normalizeRichText (every writer) and again
// as the output pass of every /api/studyguide/* body, which catches rows
// written before this parser existed.
//
// Pure: no I/O, no dependency. Server-side (api/) by convention: no production
// src/ file imports from api/. A constant the client needs (e.g. the section
// keys) belongs in src/lib/studyguide/ and is imported from there.

// Unicode-aware (06-spec §3.2 wrote the ASCII form): a local part or domain
// with letters like é or ü is still an address.
export const EMAIL_RE = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.\p{L}{2,}/gu;
// What redaction removes: an address, the same address percent-encoded
// (`a%40b.nl`, e.g. inside a stored URL), and a literal `mailto:` in front of
// either (plain columns holding raw HTML) — removing only the address would
// leave the scheme behind (AC-13).
const ADDRESS_RE = /(?:mailto:)?[\p{L}\p{N}._%+-]+(?:@|%40)[\p{L}\p{N}.-]+\.\p{L}{2,}/giu;

import { cutUnits } from "../textCut.js";

export const RICH_TEXT_LIMITS = {
  blocks: 200,
  plainChars: 20_000,
  tableRows: 50,
  tableCols: 12,
  href: 2048,
  inline: 5000,
};

// Field keys double as API keys and DOM anchors (06-spec §3.1).
export const RICH_TEXT_FIELDS = [
  "description",
  "objectives",
  "assessment",
  "teaching",
  "priorKnowledge",
  "literature",
  "exclusions",
  "registration",
];

// Tags dropped together with everything inside them.
const DROP_WITH_CONTENT = new Set([
  "script",
  "style",
  "iframe",
  "object",
  "embed",
  "noscript",
  "template",
  "svg",
  "math",
  "head",
  "title",
  "form",
  "button",
  "input",
  "select",
  "textarea",
]);
// Raw-text elements: their content is not markup, so the tokeniser jumps to
// the matching close tag instead of reading tags inside them.
const RAW_TEXT = new Set(["script", "style", "textarea", "title", "noscript", "iframe", "xmp", "noembed", "noframes"]);
// Void elements never have content or a close tag.
const VOID = new Set(["br", "img", "input", "hr", "meta", "link", "area", "base", "col", "embed", "source", "wbr"]);
// Block boundaries whose tag is dropped but whose text is kept.
const UNWRAP_BLOCK = new Set([
  "div",
  "section",
  "center",
  "article",
  "header",
  "footer",
  "main",
  "aside",
  "blockquote",
]);

const NAMED_ENTITIES = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

export function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|[A-Za-z]+);/g, (whole, body) => {
    if (body[0] === "#") {
      const code =
        body[1] === "x" || body[1] === "X" ? Number.parseInt(body.slice(2), 16) : Number.parseInt(body.slice(1), 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return "";
      return String.fromCodePoint(code);
    }
    const named = NAMED_ENTITIES[body.toLowerCase()];
    return named ?? whole;
  });
}

/** Removes every email address, then re-collapses the spaces it leaves. */
export function redactEmails(s) {
  return redactCounted(s).text;
}

function redactCounted(s) {
  if (typeof s !== "string" || !(s.includes("@") || /%40/i.test(s))) return { text: s, removed: 0 };
  let removed = 0;
  const text = s
    .replace(ADDRESS_RE, () => {
      removed++;
      return "";
    })
    .replace(/[ \t]{2,}/g, " ")
    .replace(/ +([,.;:)])/g, "$1")
    .replace(/[ \t]+(\n|$)/g, "$1");
  return { text, removed };
}

// ── Tokeniser ────────────────────────────────────────────────────────────────

function readAttr(attrs, name) {
  const re = new RegExp(`(?:^|\\s)${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s"'>]+))`, "i");
  const m = re.exec(attrs);
  if (!m) return null;
  return m[2] ?? m[3] ?? m[4] ?? "";
}

function tokenize(html) {
  const tokens = [];
  const n = html.length;
  let i = 0;
  while (i < n) {
    const lt = html.indexOf("<", i);
    if (lt === -1) {
      tokens.push({ kind: "text", v: html.slice(i) });
      break;
    }
    if (lt > i) tokens.push({ kind: "text", v: html.slice(i, lt) });
    if (html.startsWith("<!--", lt)) {
      const end = html.indexOf("-->", lt + 4);
      i = end === -1 ? n : end + 3;
      continue;
    }
    const m = /^<(\/?)([A-Za-z][A-Za-z0-9-]*)/.exec(html.slice(lt, lt + 80));
    if (!m) {
      if (html[lt + 1] === "!" || html[lt + 1] === "?") {
        const end = html.indexOf(">", lt);
        i = end === -1 ? n : end + 1;
        continue;
      }
      tokens.push({ kind: "text", v: "<" });
      i = lt + 1;
      continue;
    }
    let j = lt + m[0].length;
    let quote = null;
    while (j < n) {
      const ch = html[j];
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === ">") break;
      j++;
    }
    const name = m[2].toLowerCase();
    const attrs = html.slice(lt + m[0].length, j);
    const closing = m[1] === "/";
    i = j + 1;
    if (!closing && RAW_TEXT.has(name)) {
      const close = html.toLowerCase().indexOf(`</${name}`, i);
      const rawEnd = close === -1 ? n : close;
      if (!DROP_WITH_CONTENT.has(name)) tokens.push({ kind: "text", v: html.slice(i, rawEnd) });
      const gt = close === -1 ? -1 : html.indexOf(">", close);
      i = gt === -1 ? n : gt + 1;
      continue;
    }
    tokens.push({ kind: closing ? "close" : "open", name, attrs, selfClosing: /\/\s*$/.test(attrs) });
  }
  return tokens;
}

// ── Links ────────────────────────────────────────────────────────────────────

function safeHttpsHref(raw) {
  if (typeof raw !== "string") return null;
  const href = decodeEntities(raw).trim();
  if (!href || href.length > RICH_TEXT_LIMITS.href) return null;
  let url;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  // An address inside a URL is still an address, percent-encoded or not.
  let decoded = url.href;
  try {
    decoded = decodeURIComponent(url.href);
  } catch {}
  if ([url.href, decoded].some((h) => h.match(EMAIL_RE))) return null;
  return url.href;
}

// ── Inline normalisation ─────────────────────────────────────────────────────

function sameFlags(a, b) {
  return !!a.b === !!b.b && !!a.i === !!b.i;
}

// Collapses whitespace across run boundaries, trims around block edges and
// line breaks, merges adjacent runs with the same flags, drops empty runs.
function normaliseInlines(runs) {
  const out = [];
  for (const r of runs) {
    if (r.t === "br") {
      out.push({ t: "br" });
      continue;
    }
    let v = r.v.replace(/\s+/g, " ");
    const prev = out[out.length - 1];
    const prevEndsSpace = !prev || prev.t === "br" || prev.v?.endsWith(" ");
    if (prevEndsSpace) v = v.replace(/^ /, "");
    if (!v) continue;
    if (r.t === "text" && prev && prev.t === "text" && sameFlags(prev, r)) {
      prev.v += v;
      continue;
    }
    out.push(r.t === "link" ? { t: "link", href: r.href, v } : { ...r, v });
  }
  // Trim trailing spaces before a br and at the end; drop leading/trailing br.
  for (let k = 0; k < out.length; k++) {
    const next = out[k + 1];
    if (out[k].v !== undefined && (!next || next.t === "br")) out[k].v = out[k].v.replace(/ $/, "");
  }
  const cleaned = out.filter((r) => r.t === "br" || r.v);
  while (cleaned.length && cleaned[0].t === "br") cleaned.shift();
  while (cleaned.length && cleaned[cleaned.length - 1].t === "br") cleaned.pop();
  for (const r of cleaned) {
    // 5000 UTF-16 units as always (stored blocks and hashes unchanged), never half a pair (../textCut.js)
    if (r.v !== undefined && r.v.length > RICH_TEXT_LIMITS.inline) r.v = cutUnits(r.v, RICH_TEXT_LIMITS.inline);
    if (r.t === "text") {
      if (!r.b) delete r.b;
      if (!r.i) delete r.i;
    }
  }
  return cleaned;
}

// ── HTML → blocks ────────────────────────────────────────────────────────────

function htmlToBlocks(html) {
  const tokens = tokenize(html);
  const blocks = [];
  let para = []; // inline runs of the paragraph being built
  let heading = null; // { level, runs }
  const lists = []; // stack of { type, items }
  let item = null; // inline runs of the current list item
  let table = null; // { head, rows, inHead }
  let row = null;
  let cell = null;
  let bold = 0;
  let italic = 0;
  let link = null; // { href, runs } — href null means "render the label as text"
  let dropDepth = 0;
  let dropName = null;

  const sink = () => {
    if (link) return link.runs;
    if (cell) return cell;
    if (item) return item;
    if (heading) return heading.runs;
    return para;
  };
  const flushPara = () => {
    const c = normaliseInlines(para);
    if (c.length) blocks.push({ type: "p", c });
    para = [];
  };
  const flushItem = () => {
    if (!item) return;
    const c = normaliseInlines(item);
    if (c.length && lists.length) lists[0].items.push(c);
    item = null;
  };
  const closeLink = () => {
    if (!link) return;
    const { target, runs } = link;
    link = null;
    const label = runs
      .map((r) => (r.t === "br" ? " " : r.v))
      .join("")
      .replace(/\s+/g, " ")
      .trim();
    const out = sink();
    // mailto:, javascript:, data:, http:, relative or unparsable: the label
    // survives as plain text, the href never does.
    if (target) out.push({ t: "link", href: target, v: label || new URL(target).host });
    else if (label) out.push({ t: "text", v: label, b: bold > 0, i: italic > 0 });
  };
  const closeTable = () => {
    if (!table) return;
    if (cell && row) row.push(normaliseInlines(cell));
    if (row?.length) (table.inHead ? table.head : table.rows).push(row);
    const cap = (r) => r.slice(0, RICH_TEXT_LIMITS.tableCols);
    const rows = table.rows.slice(0, RICH_TEXT_LIMITS.tableRows).map(cap);
    const head = table.head.slice(0, 1).map(cap)[0];
    if (rows.length || head?.length)
      blocks.push(head?.length ? { type: "table", head, rows } : { type: "table", rows });
    table = null;
    row = null;
    cell = null;
  };

  for (const tok of tokens) {
    if (dropDepth > 0) {
      if (tok.kind === "open" && tok.name === dropName && !tok.selfClosing && !VOID.has(tok.name)) dropDepth++;
      else if (tok.kind === "close" && tok.name === dropName) dropDepth--;
      continue;
    }
    if (tok.kind === "text") {
      const v = decodeEntities(tok.v);
      if (v) sink().push({ t: "text", v, b: bold > 0, i: italic > 0 });
      continue;
    }
    const { name } = tok;
    if (tok.kind === "open") {
      if (DROP_WITH_CONTENT.has(name)) {
        if (!VOID.has(name) && !tok.selfClosing) {
          dropDepth = 1;
          dropName = name;
        }
        continue;
      }
      switch (name) {
        case "br":
          sink().push({ t: "br" });
          break;
        case "p":
          if (!item && !cell && !heading) flushPara();
          else if (item || cell) sink().push({ t: "br" });
          break;
        case "strong":
        case "b":
          bold++;
          break;
        case "em":
        case "i":
          italic++;
          break;
        case "a":
          closeLink();
          link = { target: safeHttpsHref(readAttr(tok.attrs, "href")), runs: [] };
          break;
        case "h1":
        case "h2":
        case "h3":
        case "h4":
        case "h5":
        case "h6":
          if (table || lists.length) break;
          flushPara();
          heading = { level: name === "h1" || name === "h2" ? 3 : 4, runs: [] };
          break;
        case "ul":
        case "ol":
          if (table) break;
          if (lists.length === 0) {
            flushPara();
            lists.push({ type: name, items: [] });
          } else {
            // Nested lists flatten one level into the outer list.
            flushItem();
            lists.push({ type: name, items: lists[0].items });
          }
          break;
        case "li":
          // A stray <li> outside any list is only a paragraph break.
          if (!lists.length) {
            if (!cell && !heading) flushPara();
            break;
          }
          flushItem();
          item = [];
          break;
        case "table":
          if (table) break; // nested tables flatten into the outer one
          flushPara();
          table = { head: [], rows: [], inHead: false };
          break;
        case "thead":
          if (table) table.inHead = true;
          break;
        case "tbody":
        case "tfoot":
          if (table) table.inHead = false;
          break;
        case "tr":
          if (!table) break;
          if (cell && row) row.push(normaliseInlines(cell));
          if (row?.length) (table.inHead ? table.head : table.rows).push(row);
          row = [];
          cell = null;
          break;
        case "th":
        case "td":
          if (!table) break;
          if (!row) row = [];
          if (cell) row.push(normaliseInlines(cell));
          cell = [];
          break;
        default:
          if (UNWRAP_BLOCK.has(name) && !item && !cell && !heading && !link) flushPara();
          break;
      }
      continue;
    }
    // close tags
    switch (name) {
      case "strong":
      case "b":
        bold = Math.max(0, bold - 1);
        break;
      case "em":
      case "i":
        italic = Math.max(0, italic - 1);
        break;
      case "a":
        closeLink();
        break;
      case "p":
        if (!item && !cell && !heading) flushPara();
        break;
      case "h1":
      case "h2":
      case "h3":
      case "h4":
      case "h5":
      case "h6":
        if (heading) {
          closeLink();
          const c = normaliseInlines(heading.runs);
          if (c.length) blocks.push({ type: "h", level: heading.level, c });
          heading = null;
        }
        break;
      case "li":
        closeLink();
        flushItem();
        break;
      case "ul":
      case "ol":
        if (!lists.length) break;
        closeLink();
        flushItem();
        if (lists.length === 1) {
          const list = lists.pop();
          if (list.items.length) blocks.push({ type: list.type, items: list.items });
        } else lists.pop();
        break;
      case "td":
      case "th":
        if (cell && row) {
          closeLink();
          row.push(normaliseInlines(cell));
          cell = null;
        }
        break;
      case "tr":
        if (table && row) {
          if (cell) row.push(normaliseInlines(cell));
          if (row.length) (table.inHead ? table.head : table.rows).push(row);
          row = null;
          cell = null;
        }
        break;
      case "thead":
        if (table) table.inHead = false;
        break;
      case "table":
        closeLink();
        closeTable();
        break;
      default:
        if (UNWRAP_BLOCK.has(name) && !item && !cell && !heading && !link) flushPara();
        break;
    }
  }
  // Close anything left open by malformed input.
  closeLink();
  if (heading) {
    const c = normaliseInlines(heading.runs);
    if (c.length) blocks.push({ type: "h", level: heading.level, c });
    heading = null;
  }
  flushItem();
  if (lists.length) {
    const list = lists[0];
    if (list.items.length) blocks.push({ type: list.type, items: list.items });
  }
  closeTable();
  flushPara();
  return blocks;
}

// ── Plain text → blocks ──────────────────────────────────────────────────────

const LIST_LINE = /^\s*(?:- |• |\* )/;

export function fromPlainText(s) {
  if (typeof s !== "string") return [];
  const blocks = [];
  for (const chunk of s.replace(/\r\n?/g, "\n").split(/\n{2,}/)) {
    const lines = chunk.split("\n");
    let textLines = [];
    let items = [];
    const flushText = () => {
      if (!textLines.length) return;
      const runs = [];
      textLines.forEach((line, k) => {
        if (k > 0) runs.push({ t: "br" });
        runs.push({ t: "text", v: line });
      });
      const c = normaliseInlines(runs);
      if (c.length) blocks.push({ type: "p", c });
      textLines = [];
    };
    const flushItems = () => {
      if (!items.length) return;
      const list = items.map((v) => normaliseInlines([{ t: "text", v }])).filter((c) => c.length);
      if (list.length) blocks.push({ type: "ul", items: list });
      items = [];
    };
    for (const line of lines) {
      if (LIST_LINE.test(line)) {
        flushText();
        items.push(line.replace(LIST_LINE, ""));
      } else {
        flushItems();
        textLines.push(line);
      }
    }
    flushText();
    flushItems();
  }
  return blocks;
}

// ── Blocks → plain text ──────────────────────────────────────────────────────

function inlineText(c) {
  return c.map((r) => (r.t === "br" ? "\n" : r.t === "link" ? `${r.v} (${r.href})` : r.v)).join("");
}

export function toPlainText(blocks) {
  if (!Array.isArray(blocks)) return "";
  const parts = blocks.map((b) => {
    if (b.type === "p" || b.type === "h") return inlineText(b.c);
    if (b.type === "ul") return b.items.map((c) => `- ${inlineText(c)}`).join("\n");
    if (b.type === "ol") return b.items.map((c, k) => `${k + 1}. ${inlineText(c)}`).join("\n");
    if (b.type === "table") {
      const rows = [...(b.head ? [b.head] : []), ...b.rows];
      return rows.map((r) => r.map(inlineText).join(" | ")).join("\n");
    }
    return "";
  });
  return parts.filter(Boolean).join("\n\n").trim();
}

// ── Redaction over blocks ────────────────────────────────────────────────────

// Matches run on the JOINED text of the inline sequence, because an address
// can straddle runs (`<b>j.doe</b>@tudelft.nl` is two runs, neither of which
// is an address on its own). Every character inside a match is removed from
// whichever run holds it.
function redactInlines(c, counter) {
  const joined = c.map((r) => (r.t === "br" ? "\n" : r.v)).join("");
  const ranges = [...joined.matchAll(ADDRESS_RE)].map((m) => [m.index, m.index + m[0].length]);
  counter.removed += ranges.length;
  if (ranges.length === 0) return normaliseInlines(c.map((r) => ({ ...r })));
  const out = [];
  let offset = 0;
  for (const r of c) {
    if (r.t === "br") {
      out.push(r);
      offset += 1;
      continue;
    }
    let v = "";
    for (let i = 0; i < r.v.length; i++) {
      const pos = offset + i;
      if (!ranges.some(([a, b]) => pos >= a && pos < b)) v += r.v[i];
    }
    offset += r.v.length;
    out.push({ ...r, v: v.replace(/ +([,.;:)])/g, "$1") });
  }
  return normaliseInlines(out);
}

function redactBlocks(blocks, counter) {
  const out = [];
  for (const b of blocks) {
    if (b.type === "p" || b.type === "h") {
      const c = redactInlines(b.c, counter);
      if (c.length) out.push({ ...b, c });
    } else if (b.type === "ul" || b.type === "ol") {
      const items = b.items.map((c) => redactInlines(c, counter)).filter((c) => c.length);
      if (items.length) out.push({ type: b.type, items });
    } else if (b.type === "table") {
      const cells = (r) => r.map((c) => redactInlines(c, counter));
      const t = { type: "table", rows: b.rows.map(cells) };
      if (b.head) t.head = cells(b.head);
      out.push(t);
    }
  }
  return out;
}

// ── Limits ───────────────────────────────────────────────────────────────────

function applyLimits(blocks) {
  let truncated = false;
  let kept = blocks;
  if (kept.length > RICH_TEXT_LIMITS.blocks) {
    kept = kept.slice(0, RICH_TEXT_LIMITS.blocks);
    truncated = true;
  }
  const out = [];
  let chars = 0;
  for (const b of kept) {
    const len = toPlainText([b]).length;
    if (chars + len > RICH_TEXT_LIMITS.plainChars) {
      truncated = true;
      break;
    }
    chars += len + 2;
    out.push(b);
  }
  return { blocks: out, truncated };
}

/**
 * The one entry point every writer uses (admin PATCH, import, migrations 0043+,
 * a future study-guide refresh).
 *
 * @param {unknown} input  HTML or plain text; null/undefined/"" → empty.
 * @param {{from: "html"|"plain"}} opts
 * @returns {{ blocks: object[], plain: string|null, truncated: boolean, emailsRemoved: number }}
 *   `plain` is the derivation written to the plain columns (null when empty),
 *   so the planner, search and the AI keep reading plain text.
 */
export function normalizeRichText(input, { from }) {
  if (typeof input !== "string" || !input.trim())
    return { blocks: [], plain: null, truncated: false, emailsRemoved: 0 };
  const parsed = from === "html" ? htmlToBlocks(input) : fromPlainText(input);
  const counter = { removed: 0 };
  const redacted = redactBlocks(parsed, counter);
  const { blocks, truncated } = applyLimits(redacted);
  const plain = toPlainText(blocks);
  return { blocks, plain: plain || null, truncated, emailsRemoved: counter.removed };
}

const RUN_TYPES = new Set(["text", "link", "br"]);

function isInlineRuns(value) {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((r) => r && typeof r === "object" && RUN_TYPES.has(r.t) && (r.t === "br" || typeof r.v === "string"))
  );
}

// A stored Inline[] gets the writer's treatment, not just a per-string pass:
// an address split across runs (`j.doe` + `@tudelft.nl`) matches no single
// string, and a `mailto:` (or otherwise unsafe) href must become its label.
function redactStoredInlines(runs) {
  const safe = runs.map((r) => (r.t === "link" && !safeHttpsHref(r.href) ? { t: "text", v: r.v } : r));
  const joined = safe.map((r) => (r.t === "br" ? "\n" : r.v)).join("");
  return joined.match(ADDRESS_RE) ? redactInlines(safe, { removed: 0 }) : safe;
}

/**
 * Output pass: redacts every string in a JSON-able value (response bodies).
 * Returns a new value; the input is not mutated.
 */
export function redactEmailsDeep(value) {
  if (typeof value === "string") return redactEmails(value);
  if (isInlineRuns(value)) return redactStoredInlines(value).map(redactEmailsDeep);
  if (Array.isArray(value)) return value.map(redactEmailsDeep);
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = redactEmailsDeep(v);
    return out;
  }
  return value;
}

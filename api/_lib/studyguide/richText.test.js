import { describe, expect, it } from "vitest";
import {
  decodeEntities,
  EMAIL_RE,
  fromPlainText,
  normalizeRichText,
  RICH_TEXT_LIMITS,
  redactEmails,
  redactEmailsDeep,
  toPlainText,
} from "./richText.js";

const html = (s) => normalizeRichText(s, { from: "html" });
const json = (v) => JSON.stringify(v);

// Every href the parser can emit, anywhere in a block tree.
function hrefs(blocks) {
  const out = [];
  const walk = (v) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") {
      if (v.t === "link") out.push(v.href);
      Object.values(v).forEach(walk);
    }
  };
  walk(blocks);
  return out;
}

describe("normalizeRichText from HTML — structure", () => {
  it("unwraps sqill's document wrapper and keeps paragraphs, bold, italic and https links", () => {
    const r = html(
      '<div class="document attr-fam-id-12"><p>Hello <strong>bold</strong> and <em>it</em>, see <a href="https://tudelft.nl/x">the page</a>.</p></div>'
    );
    expect(r.blocks).toEqual([
      {
        type: "p",
        c: [
          { t: "text", v: "Hello " },
          { t: "text", v: "bold", b: true },
          { t: "text", v: " and " },
          { t: "text", v: "it", i: true },
          { t: "text", v: ", see " },
          { t: "link", href: "https://tudelft.nl/x", v: "the page" },
          { t: "text", v: "." },
        ],
      },
    ]);
  });

  it("drops empty paragraphs, &nbsp;-only paragraphs, and leading/trailing <br>", () => {
    const r = html("<p></p><p>&nbsp;</p><p><br>Text<br></p><p> </p>");
    expect(r.blocks).toEqual([{ type: "p", c: [{ t: "text", v: "Text" }] }]);
  });

  it("flattens nested lists one level and keeps ordered lists", () => {
    const r = html("<ul><li>One</li><li>Two<ul><li>Nested</li></ul></li></ul><ol><li>a</li><li>b</li></ol>");
    expect(r.blocks).toEqual([
      { type: "ul", items: [[{ t: "text", v: "One" }], [{ t: "text", v: "Two" }], [{ t: "text", v: "Nested" }]] },
      { type: "ol", items: [[{ t: "text", v: "a" }], [{ t: "text", v: "b" }]] },
    ]);
  });

  it("maps h1/h2 to level 3 and h3-h6 to level 4", () => {
    const r = html("<h1>A</h1><h2>B</h2><h3>C</h3><h6>D</h6>");
    expect(r.blocks.map((b) => [b.type, b.level])).toEqual([
      ["h", 3],
      ["h", 3],
      ["h", 4],
      ["h", 4],
    ]);
  });

  it("keeps tables with a head row, capped at 50 rows x 12 columns", () => {
    const cells = Array.from({ length: 15 }, (_, k) => `<td>${k}</td>`).join("");
    const rows = Array.from({ length: 60 }, () => `<tr>${cells}</tr>`).join("");
    const r = html(`<table><thead><tr><th>H</th></tr></thead><tbody>${rows}</tbody></table>`);
    const [t] = r.blocks;
    expect(t.type).toBe("table");
    expect(t.head).toEqual([[{ t: "text", v: "H" }]]);
    expect(t.rows).toHaveLength(RICH_TEXT_LIMITS.tableRows);
    expect(t.rows[0]).toHaveLength(RICH_TEXT_LIMITS.tableCols);
  });

  it("decodes the named and numeric entities and leaves unknown named ones alone", () => {
    expect(decodeEntities("a&nbsp;b &amp; &lt;x&gt; &quot;q&quot; &#39;s&apos; &#233; &#xE9; &eacute;")).toBe(
      "a b & <x> \"q\" 's' é é &eacute;"
    );
  });

  it("drops images without alt text", () => {
    expect(html('<p>Before<img src="x.png" alt="secret">After</p>').plain).toBe("BeforeAfter");
  });
});

describe("normalizeRichText — XSS fixture (AC-18)", () => {
  const FIXTURE = [
    "<script>alert(1)</script>",
    "<img src=x onerror=alert(1)>",
    '<a href="javascript:alert(1)">js</a>',
    '<a href=" JaVaScRiPt:alert(1)">js2</a>',
    '<a href="data:text/html,<script>alert(1)</script>">data</a>',
    "<svg onload=alert(1)><circle/></svg>",
    '<iframe src="https://evil.example"></iframe>',
    "<p>text with </script> inside</p>",
    "<p>line separator</p>",
    '<a href="http://insecure.example">http</a>',
    '<a href="/relative">rel</a>',
    '<form action="https://evil"><input value="x"><button>go</button></form>',
    '<style>body{display:none}</style><p onclick="steal()">click</p>',
  ].join("");
  const r = html(FIXTURE);
  const serialized = json(r.blocks);

  it("emits no script, no on* handler, no dangerous scheme", () => {
    expect(serialized).not.toMatch(/<script/i);
    expect(serialized).not.toMatch(/on(error|load|click)=/i);
    expect(serialized).not.toMatch(/javascript:/i);
    expect(serialized).not.toMatch(/data:text/i);
    expect(serialized).not.toMatch(/mailto:/i);
  });

  it("emits links only for https", () => {
    expect(hrefs(r.blocks).every((h) => h.startsWith("https://"))).toBe(true);
    expect(hrefs(r.blocks)).toEqual([]);
  });

  it("keeps link labels of refused hrefs as plain text", () => {
    expect(r.plain).toContain("js");
    expect(r.plain).toContain("http");
    expect(r.plain).toContain("rel");
  });

  it("keeps an escaped <script> as literal text (rendered as a text node, never markup)", () => {
    // Escaped markup is text: RichText renders it through React text nodes, so
    // the browser shows the characters and never parses them.
    const escaped = html("&lt;script&gt;alert(2)&lt;/script&gt;");
    expect(escaped.blocks).toEqual([{ type: "p", c: [{ t: "text", v: "<script>alert(2)</script>" }] }]);
  });

  it("drops the content of script, style, svg, iframe and form", () => {
    expect(r.plain).not.toContain("alert(1)");
    expect(r.plain).not.toContain("display:none");
    expect(r.plain).not.toContain("go");
  });

  it("treats U+2028 as whitespace", () => {
    expect(r.plain).toContain("line separator");
  });
});

describe("email redaction (D3, AC-13)", () => {
  const FIXTURE =
    'Course responsible: Jane Doe. Contact: j.doe@tudelft.nl. <a href="mailto:x.y@tudelft.nl">x.y@tudelft.nl</a> ' +
    '<a href="mailto:s.colombo@tudelft.nl">Dr. S. Colombo ✉</a> <a href="https://x.nl/?m=a@b.nl">site</a>';

  it("removes addresses from prose, link labels and hrefs, and counts them", () => {
    const r = html(FIXTURE);
    const serialized = json(r.blocks) + r.plain;
    EMAIL_RE.lastIndex = 0;
    expect(EMAIL_RE.test(serialized)).toBe(false);
    expect(serialized).not.toContain("mailto:");
    expect(r.plain).toContain("Jane Doe");
    expect(r.plain).toContain("Dr. S. Colombo");
    expect(r.emailsRemoved).toBe(2);
  });

  it("redacts plain input too", () => {
    const r = normalizeRichText("Mail me at a.b@c.nl please", { from: "plain" });
    expect(r.plain).toBe("Mail me at please");
    expect(r.emailsRemoved).toBe(1);
  });

  it("redactEmails and redactEmailsDeep clean every string of a response body", () => {
    expect(redactEmails("x a@b.nl, y")).toBe("x, y");
    const body = { course: { desc: "see a@b.nl", lecturers: [{ name: "Dr. C" }], n: 3, list: ["c@d.de"] } };
    expect(redactEmailsDeep(body)).toEqual({
      course: { desc: "see", lecturers: [{ name: "Dr. C" }], n: 3, list: [""] },
    });
  });
});

describe("plain text", () => {
  it("fromPlainText: blank lines split paragraphs, bullet lines become a list, single newlines become br", () => {
    expect(fromPlainText("Intro\nsecond\n\n- a\n• b\n* c\n\nEnd")).toEqual([
      { type: "p", c: [{ t: "text", v: "Intro" }, { t: "br" }, { t: "text", v: "second" }] },
      { type: "ul", items: [[{ t: "text", v: "a" }], [{ t: "text", v: "b" }], [{ t: "text", v: "c" }]] },
      { type: "p", c: [{ t: "text", v: "End" }] },
    ]);
  });

  it("round-trips toPlainText(fromPlainText(s)) for normalised text", () => {
    const s = "Intro line\nsecond line\n\n- a\n- b\n\nEnd";
    expect(toPlainText(fromPlainText(s))).toBe(s);
  });

  it("derives links as `label (href)` and tables as `cell | cell`", () => {
    const r = html('<p><a href="https://a.nl/">A</a></p><table><tr><td>1</td><td>2</td></tr></table>');
    expect(r.plain).toBe("A (https://a.nl/)\n\n1 | 2");
  });

  it("returns null plain and no blocks for empty input", () => {
    expect(normalizeRichText("", { from: "plain" })).toEqual({
      blocks: [],
      plain: null,
      truncated: false,
      emailsRemoved: 0,
    });
    expect(normalizeRichText(null, { from: "html" }).plain).toBeNull();
    expect(normalizeRichText("<p> </p>", { from: "html" }).plain).toBeNull();
  });
});

describe("limits", () => {
  it("caps a field at 200 blocks and flags it truncated", () => {
    const r = html("<p>x</p>".repeat(250));
    expect(r.blocks).toHaveLength(RICH_TEXT_LIMITS.blocks);
    expect(r.truncated).toBe(true);
  });

  it("caps a field at 20,000 plain characters", () => {
    const para = `<p>${"a".repeat(4000)}</p>`;
    const r = html(para.repeat(8));
    expect(r.plain.length).toBeLessThanOrEqual(RICH_TEXT_LIMITS.plainChars);
    expect(r.truncated).toBe(true);
  });

  it("caps one inline at 5000 characters and refuses hrefs over 2048", () => {
    const r = html(`<p>${"b".repeat(6000)}</p><a href="https://a.nl/${"p".repeat(2100)}">long</a>`);
    expect(r.blocks[0].c[0].v).toHaveLength(RICH_TEXT_LIMITS.inline);
    expect(hrefs(r.blocks)).toEqual([]);
  });
});

// tenant-guard finding 4 on PR 2.
describe("redaction across runs and scripts", () => {
  it("removes an address split across bold/plain runs", () => {
    const r = normalizeRichText("<p>Mail <b>j.doe</b>@tudelft.nl today</p>", { from: "html" });
    expect(r.plain).toBe("Mail today");
    expect(r.emailsRemoved).toBe(1);
  });

  it("removes an address with non-ASCII letters", () => {
    expect(redactEmails("Contact josé.müller@uni-köln.de now")).toBe("Contact now");
  });

  it("refuses an https href carrying a percent-encoded address", () => {
    const r = normalizeRichText('<a href="https://x.nl/?to=a%40b.nl">site</a>', { from: "html" });
    expect(r.blocks).toEqual([{ type: "p", c: [{ t: "text", v: "site" }] }]);
  });
});

// The output pass must catch what a per-string pass cannot (AC-13): stored
// blocks written by anything other than normalizeRichText.
describe("redactEmailsDeep over stored blocks", () => {
  it("removes an address split across inline runs", () => {
    const blocks = [
      {
        type: "p",
        c: [
          { t: "text", v: "Ask " },
          { t: "text", v: "j.doe", b: true },
          { t: "text", v: "@tudelft.nl today" },
        ],
      },
    ];
    const out = redactEmailsDeep(blocks);
    expect(out).toEqual([{ type: "p", c: [{ t: "text", v: "Ask today" }] }]);
    expect(JSON.stringify(out)).not.toMatch(/j\.doe|tudelft\.nl/);
  });

  it("turns a mailto: or percent-encoded-address link into its label", () => {
    const out = redactEmailsDeep({
      items: [
        [{ t: "link", v: "Mail the coordinator", href: "mailto:coord@tudelft.nl" }],
        [{ t: "link", v: "form", href: "https://x.nl/?to=a%40b.nl" }],
        [{ t: "link", v: "site", href: "https://studyguide.tudelft.nl/" }],
      ],
    });
    expect(out.items).toEqual([
      [{ t: "text", v: "Mail the coordinator" }],
      [{ t: "text", v: "form" }],
      [{ t: "link", v: "site", href: "https://studyguide.tudelft.nl/" }],
    ]);
  });

  it("strips a percent-encoded address from a plain string", () => {
    expect(redactEmails("https://x.nl/?to=a%40b.nl")).toBe("https://x.nl/?to=");
    expect(redactEmails("write to J.Doe%40TUDelft.NL now")).toBe("write to now");
    expect(redactEmails("100%40 off")).toBe("100%40 off");
  });

  it("drops a literal mailto: along with the address it prefixes", () => {
    expect(redactEmails('<a href="mailto:help@tudelft.nl">Mail us</a>')).toBe('<a href="">Mail us</a>');
    expect(redactEmails("MAILTO:a%40b.nl")).toBe("");
    expect(redactEmails("the mailto: scheme")).toBe("the mailto: scheme");
  });

  it("leaves non-run arrays alone (lecturers stay names)", () => {
    const lecturers = [{ name: "Dr. S. Colombo", role: "responsible" }];
    expect(redactEmailsDeep(lecturers)).toEqual(lecturers);
  });
});

// Review round 5, item 1 (PR #215): the inline cap stays 5000 UTF-16 units, so
// an existing long run with astral characters normalizes exactly as on main
// (and its content hash does not move); only a split surrogate pair is dropped.
describe("inline cap: 5000 units, never half a pair", () => {
  it("an existing 5000+-unit run with emoji normalizes byte-identically to main (.slice(0, 5000))", () => {
    const text = `${"\u{1F600}".repeat(100)}${"a".repeat(5000)}`;
    expect(normalizeRichText(text, { from: "plain" }).plain).toBe(text.slice(0, 5000));
  });
  it("a cut landing inside a pair drops the high surrogate", () => {
    const text = `${"a".repeat(4999)}\u{1F600}${"b".repeat(10)}`;
    expect(normalizeRichText(text, { from: "plain" }).plain).toBe("a".repeat(4999));
  });
});

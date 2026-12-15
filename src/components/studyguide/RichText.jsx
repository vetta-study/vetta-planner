// Renders structured blocks (api/_lib/studyguide/richText.js) as React
// elements. Text only ever reaches the DOM as React text nodes: there is no
// dangerouslySetInnerHTML anywhere in the guide (house rule, MatchWhy.jsx).
// Links are https-only by construction of the blocks; they open in a new tab.

import { getLocale } from "../../lib/i18n.js";
import { P } from "../../lib/theme.js";

function Inlines({ c }) {
  return (c || []).map((r, k) => {
    // biome-ignore lint/suspicious/noArrayIndexKey: runs have no identity beyond their position
    if (r.t === "br") return <br key={k} />;
    if (r.t === "link") {
      return (
        // biome-ignore lint/suspicious/noArrayIndexKey: positional runs
        <a key={k} href={r.href} target="_blank" rel="noopener noreferrer" style={{ color: P.link || P.cyanDk }}>
          {r.v}
        </a>
      );
    }
    let node = r.v;
    if (r.i) node = <em>{node}</em>;
    if (r.b) node = <strong>{node}</strong>;
    // biome-ignore lint/suspicious/noArrayIndexKey: positional runs
    return <span key={k}>{node}</span>;
  });
}

function Block({ b }) {
  if (b.type === "p")
    return (
      <p style={{ margin: "0 0 12px" }}>
        <Inlines c={b.c} />
      </p>
    );
  if (b.type === "h") {
    const Tag = b.level === 3 ? "h3" : "h4";
    return (
      <Tag style={{ margin: "16px 0 8px", fontSize: b.level === 3 ? 16 : 15, fontWeight: 700, color: P.ink }}>
        <Inlines c={b.c} />
      </Tag>
    );
  }
  if (b.type === "ul" || b.type === "ol") {
    const Tag = b.type;
    return (
      <Tag style={{ margin: "0 0 12px", paddingLeft: 22 }}>
        {b.items.map((c, k) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: list items are positional
          <li key={k} style={{ marginBottom: 4 }}>
            <Inlines c={c} />
          </li>
        ))}
      </Tag>
    );
  }
  if (b.type === "table") {
    const cell = { border: `1px solid ${P.borderMd || P.border}`, padding: "6px 8px", verticalAlign: "top" };
    return (
      // WCAG 1.4.10 exception: a data table may scroll horizontally.
      <div className="sg-table-wrap" style={{ margin: "0 0 12px" }}>
        <table style={{ borderCollapse: "collapse", fontSize: 14 }}>
          {b.head ? (
            <thead>
              <tr>
                {b.head.map((c, k) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: positional cells
                  <th key={k} style={{ ...cell, textAlign: "left" }}>
                    <Inlines c={c} />
                  </th>
                ))}
              </tr>
            </thead>
          ) : null}
          <tbody>
            {b.rows.map((row, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: positional rows
              <tr key={i}>
                {row.map((c, k) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: positional cells
                  <td key={k} style={cell}>
                    <Inlines c={c} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }
  return null;
}

/** `lang` is set only when the text's language differs from the UI's. */
export function RichText({ blocks, lang }) {
  const differs = lang && lang !== getLocale();
  return (
    <div className="sg-prose" lang={differs ? lang : undefined} style={{ color: P.text }}>
      {(blocks || []).map((b, k) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: blocks are positional
        <Block key={k} b={b} />
      ))}
    </div>
  );
}

import { P } from "../lib/theme.js";

const MONO = 'ui-monospace,"IBM Plex Mono",SFMono-Regular,Menlo,Consolas,monospace';

// An ID account's personal key, "ABCD-EFGH-…", in a monospace block. One
// nowrap span per group, so a line can only break after a dash and the key
// fits a 390 px screen without splitting a group. Shared by the join page and
// the account menu's "Show my key" dialog.
export function PersonalKey({ value, fontSize = 22 }) {
  return (
    <p style={{ fontFamily: MONO, fontSize, fontWeight: 600, color: P.ink, margin: 0 }}>
      {value.split("-").map((group, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a fixed split of an immutable string; groups can repeat, positions cannot.
        <span key={i} style={{ whiteSpace: "nowrap" }}>
          {i > 0 && "-"}
          {group}
        </span>
      ))}
    </p>
  );
}

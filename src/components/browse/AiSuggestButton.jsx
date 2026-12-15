import { useAiSuggestions } from "../../hooks/AiSuggestionsContext.jsx";
import { t } from "../../lib/i18n.js";
import { _aiInBrowse } from "../../lib/tenantFlags.js";
import { bd, P, T } from "../../lib/theme.js";

// The one new control in the Browse filter bar: "✦ Suggest for me", sitting
// immediately after the search input (docs/plans/2026-09-18-ai-in-browse.md §2).
//
// The search text IS the prompt — typing and pressing ✦ again is how a student
// refines, which is why the old panel's separate "New request" box and
// Regenerate button do not come along.
//
// It reads the AI bundle from context rather than taking props, so FilterBar
// gains none: FilterBar already carries 10 and BrowseElectives, which renders
// it, is memo'd on 18.
export function AiSuggestButton({ search }) {
  var ai = useAiSuggestions();
  // Flag read at render time — never copied into a module const, because
  // tenant flags are live bindings hydrated after mount.
  if (!_aiInBrowse || !ai) return null;
  var outOfQuota = ai.aiCallsLeft === 0;
  var disabled = ai.loading || outOfQuota;
  var title = outOfQuota
    ? t("Out of AI suggestions this month")
    : ai.loading
      ? t("Analysing your profile...")
      : t("Ask the AI for electives that fit your plan. Type first to steer it.");
  return (
    <button
      type="button"
      disabled={disabled}
      title={title}
      onClick={() => {
        ai.askAI(search, false, undefined, undefined, undefined, undefined, undefined, "browse");
      }}
      style={{
        padding: "0 14px",
        height: 36,
        borderRadius: T.rSm,
        border: `1.5px solid ${disabled ? P.borderLt : P.cyan}`,
        background: disabled ? P.bg : P.cyanLt,
        color: disabled ? P.text3 : P.cyanDk,
        fontSize: 11,
        fontWeight: 700,
        cursor: disabled ? "not-allowed" : "pointer",
        fontFamily: bd,
        display: "flex",
        alignItems: "center",
        gap: 6,
        whiteSpace: "nowrap",
      }}
    >
      <span aria-hidden="true" style={{ fontSize: 13 }}>
        ✦
      </span>
      {t("Suggest for me")}
    </button>
  );
}

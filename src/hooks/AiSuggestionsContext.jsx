// The AI-suggestion bundle, shared with whatever renders it.
//
// The first React Context in src/ (docs/plans/2026-09-18-ai-in-browse.md §1).
// Context and not props because the AI block moves INSIDE Browse
// (src/components/BrowseElectives.jsx), which is `memo`'d with 18 props — a
// twenty-value AI bundle threaded through it would break that memo on every
// App render, and BrowseElectives itself never reads any of it.
//
// What is NOT in here: `courses` and `plan`. BrowseElectives already owns both
// and passes them down as props, and a second path to the same two values is
// exactly how the two copies drift apart.
import { createContext, useContext } from "react";

const Ctx = createContext(null);

export function AiSuggestionsProvider({ value, children }) {
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

// Returns `null` outside a provider rather than throwing: FilterBar renders in
// tests and in surfaces that have no AI at all, and a missing provider there
// should mean "no AI controls", not a crash.
export function useAiSuggestions() {
  return useContext(Ctx);
}

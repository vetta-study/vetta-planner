// AI usage limits shared by the client (src/hooks/usePlanAI.js) and the
// server (api/_lib/aiRequestGuard.js, api/_lib/agentHandler.js). One source
// for each number, so the two sides cannot drift.

// Monthly AI-suggestion cap for authed users. The server's
// RATE_LIMIT_PER_MONTH defaults to this (an env var can still override it
// per deployment); the client uses it in the "used all N" copy.
export const AI_MONTHLY_CAP = 50;

// Max codes in one request's softExcludeCodes (declined-suggestion memory).
// Every excluded code is one the deterministic top-up may no longer use to
// close an EC undershoot, so this stays small. api/_lib/agentHandler.js's
// MAX_SOFT_EXCLUDE_CODES enforces the same number server-side.
export const SOFT_EXCLUDE_MAX = 30;

// Cards "Suggest for me" shows per click (founder, 2026-09-27); the next click
// brings the next batch. Sent as `maxAdds` (src/hooks/usePlanAI.js) and capped
// server-side by api/_lib/suggestionVerifier.js capSuggestionBatch.
export const SUGGEST_BATCH_SIZE = 5;

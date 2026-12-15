// Study-guide limits shared by the client and the server (api/analytics.js
// imports this; it must stay dependency-free so the server never pulls in
// browser modules).

// studyguide_zero_results.q_norm cap (06-spec §8): the client truncates to it,
// the server rejects anything longer.
export const STUDYGUIDE_QUERY_MAX_CHARS = 64;

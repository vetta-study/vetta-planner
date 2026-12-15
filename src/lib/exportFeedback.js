// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

// One-time bookkeeping for the post-export feedback prompt.
//
// Same shape and rationale as lib/guideSeen.js: App.jsx needs the "have we
// already asked?" check on the export path, but ExportFeedbackPrompt.jsx is
// React.lazy'd — exporting the key from the component would make App.jsx
// import it eagerly and defeat the code split.
//
// The prompt is asked at most once per browser, ever. A student who exports
// five drafts sees it after the first one and never again, whichever way they
// answered — a second ask reads as nagging and costs more goodwill than the
// extra response is worth.

import { storage } from "./storage.js";

// Bump the version suffix to re-ask every existing student — only worth doing
// when the feedback form itself changes enough that old answers no longer
// cover what you need. Not exported (unlike guideSeen.js's GUIDE_SEEN_KEY,
// which App.jsx reads directly): nothing outside this module needs the raw key,
// and exporting it unused trips knip.
const EXPORT_FEEDBACK_ASKED_KEY = "aePlanner.exportFeedbackAsked.v1";

export function hasAskedExportFeedback() {
  return !!storage.get(EXPORT_FEEDBACK_ASKED_KEY);
}

export function markExportFeedbackAsked() {
  storage.set(EXPORT_FEEDBACK_ASKED_KEY, new Date().toISOString());
}

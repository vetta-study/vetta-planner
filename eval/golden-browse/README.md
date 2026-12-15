# Golden profiles for Browse "For me" ranking

Used by `npm run eval:browse` (`scripts/eval-browse.mjs`, core in `scripts/lib/browse-eval.mjs`).
Spec: `docs/plans/2026-10-01-browse-relevance-spec.md` §5 (P0.4). **Not a merge gate** — it is the
yardstick for Phases 1-3: run it before and after a ranking change and read the deltas.

- `<tenant>.json` — `{ profiles: [{ id, typed, role, judgements }] }`. `typed` = the About-You
  lines the student wrote; `role` = a `src/data/professions.js` code whose skills become the
  derived lines (exactly how `src/App.jsx` builds `preferenceText`). `judgements` grade course
  codes 0-3 with the same scale as `eval/golden-search/README.md`.
- Queries are NOT duplicated here: the report re-scores `eval/golden-search/<tenant>/queries.json`
  with precision@5, nDCG@10 and the zero-result count.
- `baseline.json` — the summary recorded with `node scripts/eval-browse.mjs --write-baseline`.
  Reports go to `eval/reports-browse/` (gitignored).
- tudelft-ide has no profile file: the profession list is aerospace-only.

**Provenance:** profiles and grades written by Claude on 2026-10-02 from course names only, not
human-verified. Labels written by the team measure agreement with the team, not with students.
Production may serve DB-backfilled role skills (`App.jsx` `findProfession`); the eval uses the
static `PROFESSIONS` table.

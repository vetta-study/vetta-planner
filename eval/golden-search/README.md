# Golden query sets for Browse course search

Per-tenant query sets with graded relevance judgements, used by
`npm run eval:search` (`scripts/eval-search.mjs`) and by the regression gate
`src/lib/search/golden.test.js`. Design: `docs/studyguide/07-planner-search-sota.md`
§5 S2 and §6 (on the `plan/studyguide` branch).

## Layout

```
eval/golden-search/
  baseline.json              committed per-tenant, per-bucket metrics the gate compares against
  tum/queries.json           TUM (scripts/catalogues/tum.json, 655 courses, EN + DE)
  tudelft/queries.json       TU Delft AE (snapshot below, 260 rows, English only)
  tudelft-ide/queries.json   TU Delft IDE (scripts/catalogues/tudelft-ide.json, 97 rows, titles only)
```

One file per tenant, holding an array of queries:

```json
{ "id": "tum-typo-01-turbulant-flows", "query": "turbulant flows", "lang": "en",
  "type": "typo", "judgements": { "MW0595": 3, "MW0470": 1 }, "notes": "..." }
```

- `type` is one of `exact | title | topic | typo | compound | crosslingual | nl | constraint`
  and is the reporting bucket.
- `judgements` maps a course code to a grade 0–3. Unjudged codes count as 0.
  - **3** — the course is about exactly this (the title says it, or it is the course's subject);
    for known-item queries, the item itself.
  - **2** — the topic is a substantial part of the course, or a closely related subfield.
  - **1** — the topic is mentioned or tangential; a student might still want to see it.
- Only live rows may be judged: `validateGolden()` rejects unknown and `discontinued` codes
  (a retired course can never be shown, so judging it would only lower the ideal DCG).
- Two TUM rows from 07 §2.4 (`übung`, `Größe für`) are tokenizer probes with no topical intent.
  They carry empty judgements and count only toward the zero-result rate.

## Provenance of the judgements

Queries and judgements were written and graded **by Claude (Opus 5.5) on 2026-09-29, from the
catalogue text** (course names in EN/DE, tags and descriptions), and are **not human-verified**.
There was no LLM judge or network access. Candidate pools were built per query from the current
engine's top results **plus** independent substring searches over names and descriptions, and every
candidate was labelled on its text, not on its engine rank. The founder or a student should
spot-check ~20% (07 §6 step 5) before these numbers are quoted outside the team.

Every row of 07 §2.4 is a TUM query (ids `tum-sota-*`).

## Catalogue snapshots

- **tum** — `scripts/catalogues/tum.json`; search config from `tum.config.json` (`search.weights.tags: 3`).
- **tudelft** — TU Delft AE lives only in the database. The snapshot mirrors what
  `scripts/seed-tudelft.js` writes: `src/data/courses.js` rows, `desc` from
  `scripts/catalogues/tudelft-descriptions.json` (migration 0028), `assessment` /
  `expectedKnowledge` from the `src/data/assessments.js` side maps, falling back to the study-guide
  fields migration 0030 fills. Config from `tudelft.config.json` (`search.weights.tags: 6`).
- **tudelft-ide** — `scripts/catalogues/tudelft-ide.json` (no descriptions on main, so the set is
  mostly code/title/typo queries). `tudelft-ide.config.json` has **no `search` block**, so IDE Browse
  runs the legacy substring scan in production; the eval forces the ranked engine on (with default
  weights) because that is what the studyguide and any future enablement would use.

What is ranked is what a student with an empty plan and no filters sees: the whole catalogue is
indexed, results are intersected with the non-discontinued rows, and when the strict pass matches
nothing the capped rescue list ("Closest courses", max 5) is scored instead.

## Metrics (per bucket, per tenant)

| Metric | Buckets | Definition |
|---|---|---|
| Success@1 | exact, title | top result has the maximum judged grade |
| MRR@10 | exact, title, typo | 1 / rank of the first max-grade result within the top 10 |
| nDCG@10 | topic, compound, crosslingual, nl, constraint | gain 2^g − 1, log2 discount; queries with no relevant course are skipped |
| Recall@20 | topic, compound, crosslingual, nl | share of grade ≥ 2 courses in the top 20 |
| zero-result rate | all | strict (and relaxed) pass returned nothing — rescue or empty |
| wrong-top-1 (code) | exact queries containing a digit | count answered with a non-target course first |
| latency p95 | all | per-query wall time in Node, after one warm-up pass (report only, not gated) |

## The gate

`src/lib/search/golden.test.js` fails `npm run test:run` when, for any tenant and bucket in
`baseline.json`, a higher-is-better metric drops by more than 0.02, the zero-result rate rises by
more than 0.02, or the wrong-code count rises at all. The `constraint` bucket is reported but not
gated (it needs the S4a facet parser).

A change that improves search re-records the baseline in the same commit:

```
node scripts/eval-search.mjs --write-baseline
```

Changing a judgement or adding a query also changes the numbers — re-record the baseline in that
commit and say so in the message, so metric movements stay attributable.

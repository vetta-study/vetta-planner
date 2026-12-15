# Vetta Planner

AI-assisted MSc study planning for universities. Students build a valid, balanced degree plan; programme staff see demand and capacity. Multi-tenant: one codebase serves several institutions (TU Delft, TUM, and others).

> **About this repository.** This is a cleaned public copy of a private production repository. The original is not public because its history contains operational data, internal documents and credentials from earlier development. This copy was exported from the latest commit as a single snapshot, with internal documents, outreach and prospect tooling, deployment automation and private business content removed, and was scanned for secrets before publication. Some scripts and tests that depended on removed files may not run as-is.

**Case study:** how it was built, evaluated and piloted with 250 students at TU Munich: [vetta-case-study](https://github.com/alessandromiccolo-tech/vetta-case-study).

## What it does

- **Guided setup:** pick a track and profile; mandatory courses pre-load.
- **Real-time validation:** EC totals, quarter workload, prerequisites and programme rules, checked by a rules engine (`src/lib/validation.js`).
- **AI suggestions:** describe interests and goals, get elective recommendations. Every AI package is checked against the same rules engine before it reaches the student, so accepting every card leaves a valid plan.
- **Plan A/B comparison, advisor share links and comments.**
- **Admin dashboard** for programme staff: cohort demand, course capacity, submissions.
- **Multi-tenant** by design: per-tenant catalogue, rules and feature flags.
- **Bilingual EN/DE** student surface.

## Architecture

```
React + Vite frontend (Vercel)
  -> /api/*   Vercel serverless functions (Node)
       agent / chat   Gemini tool-calling loop + one-shot review
       courses        per-tenant catalogue
       plans, share   persistence, advisor links
       admin          dashboard (role-gated)
  -> Drizzle ORM -> Neon Postgres
  -> Clerk auth
```

| Path | Contents |
|---|---|
| `src/` | React app, rules engine, plan solver |
| `api/` | Serverless handlers and shared libraries (`api/_lib/`) |
| `db/` | Drizzle schema and SQL migrations |
| `scripts/` | Catalogue tooling, seeding, migrations, evaluation harnesses |
| `eval/` | Golden cases for the AI suggestion pipeline |
| `tests/` | Cross-cutting tests (the rest sit next to their code) |

## Stack

React 18, Vite, Vercel Functions, Neon Postgres, Drizzle ORM, Clerk, Google Gemini, Vitest, Biome.

## Running locally

```bash
npm install
cp .env.example .env.local   # fill in your own database, auth and AI keys
npm run db:push
npm run dev                  # frontend only; use `npx vercel dev` for the API
npm run test:run
```

No credentials are included in this repository.

## Status

Developed in 2025-2026 and piloted with real students at a technical university. The hosted product has since been retired; the code is kept here as a record of the work.

## License

All rights reserved; published for evaluation. See `LICENSE`.

# Working agreement for agents

This file is read by every coding agent that works in this repository (Claude, Gemini, Muse, Codex and
others). `CLAUDE.md` only includes it. It describes the repository as it is on `main`; when something
here disagrees with the code, the code wins, and the file should be fixed in the same PR.

The product is **Renoda** (package names still use the earlier working name `keyif`, e.g. `@keyif/api`).
The owner is Ulaş. His current instructions in the conversation take precedence over this file. Verify
live state instead of trusting old summaries, handoff notes or earlier agents' reports.

## Communication and decisions

- Talk to Ulaş in Turkish, briefly and concretely. Code, comments, commit messages, specs and task docs
  are in English.
- Surface critical product, architecture, privacy, licence, cost and destructive decisions before acting.
  Carry out already-authorised routine work without asking again.
- Report outcomes with evidence. Never claim a test, deploy or manual check passed without it, and say
  plainly what you could not run.
- Do not post to ClickUp or contact teammates unless Ulaş asks for it.

## Repository layout

pnpm workspace (`pnpm-workspace.yaml`: `apps/*`, `packages/*`), Node 22+, pnpm 12 (`corepack enable`).

```
apps/
  api/        NestJS REST API, Prisma 7 (migrations under apps/api/prisma), BullMQ producer, OpenAPI at /docs
  web/        React 19 + Vite: end-user app, vendor portal (/vendor), admin (/admin), 3D editor (/editor/:id)
  mobile/     Expo + React Native: iOS, Android and web client
  worker/     BullMQ consumer: 3D asset conversion, validation, Blender jobs, catalogue import
  landing/    Static marketing pages (Vite)
  gpu-sf3d/   Python GPU image-to-3D service (Docker), not a pnpm package
packages/
  api-client/       Generated OpenAPI contract and typed client (regenerate, never hand-edit)
  scene-schema/     Room & Scene JSON contract (zod)
  scene-engine/     Pure-TS geometry, placement validation, cost summary
  jobs/             Queue names and job payload contracts shared by API and worker
  catalog-manifest/ Catalogue manifest contract and admission gate
  legal/            Versioned legal texts shared by web, API and mobile
infra/   docker-compose.yml (local stack), docker-compose.ci.yml, prod/tunnel compose files, deploy.sh, docker images, k6
docs/    tasks/ (specs, one file per work item), ops/ (deploy and runbooks), adr/, architecture/, handoffs/
seed/    Development-only demo catalogue; never in a production image
```

## Local setup

```bash
cp .env.example .env                    # never commit .env; set RATE_LIMIT_ENABLED=false for browser suites
pnpm install
pnpm infra:up                           # postgres(PostGIS+pgvector):5432, valkey:6379, mailpit:1025/8025, s3:9000/9001
pnpm --filter './packages/*' build      # apps import the shared packages from their built dist/
pnpm db:generate && pnpm db:deploy      # Prisma client + migrations
pnpm seed                               # plans, admin, demo catalogue (seed passwords: README "Signing in locally")
pnpm dev                                # api :3000, web :5173, worker
```

A new environment variable goes into `.env.example` too; CI fails when a variable in its env is missing
there. Feature flags in `.env.example` say when they may be turned on; keep a flag's documented default
unless the task is about that flag.

## Checks

Run these before you report a change as done:

| Command                                         | What it covers                                                                                                                        |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm lint`                                     | ESLint, whole repo, zero warnings                                                                                                     |
| `pnpm typecheck`                                | All packages and apps (apps/web may need `NODE_OPTIONS=--max-old-space-size=4096`)                                                    |
| `pnpm test`                                     | Unit tests (vitest; mobile uses jest). Set `pnpm_config_workspace_concurrency=1` on a loaded machine                                  |
| `pnpm --filter @keyif/api test:e2e`             | API integration suites; needs the local stack, `pnpm db:deploy`, `pnpm seed` and a running worker (`pnpm --filter @keyif/worker dev`) |
| `pnpm --filter @keyif/api-client check`         | Generated API client matches the OpenAPI document; after an API contract change regenerate it and commit the result                   |
| `pnpm --filter @keyif/api test:migration-chain` | Migration chain (empty to head, base to head, drift); run it when you add a migration                                                 |

Browser suites (Playwright) are not part of CI and are run by hand:

- `pnpm --filter @keyif/web test:e2e` runs `apps/web/playwright.config.ts` against the running dev stack
  (`pnpm dev`, seeded database, `RATE_LIMIT_ENABLED=false`). It skips the specs that have their own config.
- Feature suites have their own configs in `apps/web/playwright.*.config.ts`, e.g.
  `pnpm --filter @keyif/web exec playwright test -c playwright.light-bake.config.ts --workers=1`.
  Run Playwright with `--workers=1`: the suites share one database and the seed accounts.
- Database-backed specs sign in as the seed accounts and read `ADMIN_PASSWORD` / `SEED_VENDOR_PASSWORD`
  from the shell or `.env`. Before calling a failure yours, run the same spec on `main`; some suites also
  fail there.
- Mobile web: `pnpm --filter @keyif/mobile test:e2e:web`.

Never run migrations, seeds or e2e suites against a database you did not set up for the job, and never
against production. Inspect any script before it writes to a database or storage.

## Branches, commits and pull requests

- Never push to `main`. Work on a branch from current `main`, named `feat/…`, `fix/…`, `docs/…`,
  `test/…` or `chore/…` (agent tools may add their own prefix, e.g. `claude/…`).
- Commit messages follow Conventional Commits (`feat(api): …`, `fix(pro-v1-3): …`) and reference the task
  or requirement id they implement (spec file name, ClickUp id or SRS id such as `FR-ACC-01`).
- Push and open a PR only for work Ulaş has asked for; one PR per task unless he says otherwise.
- CI (`.github/workflows/ci.yml`) runs on every PR: lint, typecheck and unit tests; API integration tests
  on a live stack with the migration chain and the API client check; a mobile bundle export. A classifier
  (`.github/scripts/classify-changes.sh`) skips jobs a change cannot affect; doc-only changes skip them all.
  Jobs run on a self-hosted runner unless the `CI_RUNS_ON` repository variable says otherwise.
- Smoke tests run **before merge, on the PR branch**, in a disposable environment: start the stack from
  the PR branch, exercise the changed flows in a browser, keep screenshots as evidence, and fix what the
  smoke test finds on the same branch.
- Merge only when Ulaş says so, and only with green CI.

## Deploy and live data

- Nothing deploys automatically. The live demo (renoda.app) is updated only from `main` with
  `infra/deploy.sh` on the ai-server, by Ulaş or with his explicit go (`docs/ops/deploy-ai-server.md`).
  Agents do not deploy.
- Live database or object-storage changes happen only through code merged to `main` and a deploy, after a
  manual backup, and only with Ulaş's go.
- On the ai-server: never use sudo, never unlock the encrypted container, and never view training videos
  or frames under `~/renoda-veri`.

## Secrets, licences and paid services

- No secrets in the repository, chat, logs or commits. Seed passwords come from the environment.
- Paid external APIs (e.g. fal.ai): only the endpoints Ulaş has named; ask before any other paid call.
- No GPL/AGPL dependencies in the shipped app. Record the licence of every third-party asset in
  `THIRD_PARTY_NOTICES.md`.
- Every user-facing string lives in the locale files (`apps/web/src/i18n/locales/{tr,en}.json`,
  `apps/mobile/src/i18n/locales/{tr,en}.json`). README "Conventions" covers units, tenant isolation and
  the error shape.

## Task specs

Substantive work gets a spec in `docs/tasks/` (area folders such as `pro/`, `catalog/`, `mobile/`): goal,
inputs, files, acceptance criteria, what not to touch. The flow for a substantive change: check the code,
write the spec, have it reviewed independently (an architect review), implement, have the diff reviewed
independently (code, web/editor, API or security as fits), fix, run the checks. Split large tasks into
reviewable parts. Keep the spec's status and decisions current;
decisions that are Ulaş's to make stay listed in the spec until he signs them off.

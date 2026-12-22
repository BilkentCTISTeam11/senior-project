# RENODA

Multi-Vendor 3D Room Design and Furniture Commerce Platform — CTIS 411 / 456, Team 11.

Users place accurately scaled products from independent local vendors into a 3D model of their own room, see the combined cost, and contact each vendor directly. The platform is a discovery and visualization layer, **not** a sales channel: no cart, no checkout (SRS 1.2.3).

## What is implemented (First Increment, SRS §10.1)

| Area | Status | Where |
| --- | --- | --- |
| Accounts, roles, tenant isolation, plans/quotas, admin vendor approval | ✅ | `apps/api/src/{auth,tenancy,entitlements,admin}` |
| Public catalog, Turkish-tolerant search, filters, vendor profile, map | ✅ | `apps/api/src/catalog`, `apps/web/src/pages/{Discover,Search,Product,Vendor,Map}Page.tsx` |
| Vendor portal: listings, photos, variants, publish with quota | ✅ | `apps/web/src/pages/vendor`, `apps/web/src/vendor` |
| 3D asset pipeline: upload → convert → validate (CON-06) → GLB; parametric placeholder | ✅ | `apps/api/src/assets`, `apps/worker`, `packages/jobs` |
| Rooms: rectangle, freeform polygon, templates; versioned designs | ✅ | `apps/api/src/rooms`, `packages/scene-schema`, `apps/web/src/rooms` |
| Placement validation (FR-DSN-26), clearances, cost summary | ✅ | `packages/scene-engine` |
| 3D editor: place/move/rotate, camera modes, materials, lighting, undo/redo, autosave, floor plan | ✅ | `apps/web/src/editor` |
| Inquiry messaging with design attachment, vendor inbox | ✅ | `apps/api/src/messaging`, `apps/web/src/pages/messages` |
| Room capture (LiDAR), AI assistant, visual search, reviews, favourites | ⏳ Second Increment | — |

## Repository layout

```
apps/
  api/        NestJS REST API (Prisma 7, BullMQ producer, OpenAPI at /docs)
  mobile/     Expo SDK 57 + React Native: iOS, Android, and web client
  worker/     BullMQ consumer: 3D asset conversion (obj2gltf, Blender), validation, placeholders
  web/        React 19 + Vite: end-user app, vendor portal (/vendor), admin (/admin), 3D editor (/editor/:id)
packages/
  api-client/    Generated OpenAPI contract and typed REST client for mobile and web
  scene-schema/  Room & Scene JSON contract v1 (zod) — frozen, client-independent (OI-02)
  scene-engine/  Pure-TS geometry, extrusion, placement validation, walkway search, cost summary
  jobs/          Queue names and job payload contracts shared by API and worker
infra/
  docker-compose.yml        Local Postgres (PostGIS + pgvector), Valkey, Mailpit, S3 (RustFS)
  docker-compose.prod.yml   Single-VPS production stack incl. Caddy TLS and nightly backups
  docker-compose.tunnel.yml Demo on the ai-server behind a Cloudflare Tunnel (with Caddyfile.tunnel)
  deploy.sh                 Builds and restarts the demo stack for a tag or commit
  docker/                   postgres / api+worker / web / blender images
  k6/                       Load test for NFR-PERF-01
docs/
  ops/deploy-ai-server.md   The running demo (renoda.app): Cloudflare, server setup, deploy, seed
  ops/deploy.md             Planned VPS setup, secrets, backups and restore
  tasks/                    Specs for work delegated to a second agent (Codex)
seed/           Development-only demo catalog (3 vendors, 29 products, CC0 models); never in a production image
```

## Prerequisites

- Node 22+ (`corepack enable` gives you pnpm 12)
- Docker with Compose v2

## Getting started

```bash
cp .env.example .env                    # set RATE_LIMIT_ENABLED=false locally if you run the browser suites
pnpm install
pnpm infra:up                           # postgres:5432, valkey:6379, mailpit:8025, s3:9000
pnpm --filter './packages/*' build      # shared packages (or `pnpm -r dev` for watch)
pnpm db:generate && pnpm db:deploy      # prisma client + apply migrations (Turkish FTS + PostGIS triggers)
pnpm seed                               # plans, admin, demo catalog with 3D models, room templates
pnpm dev                                # api :3000, web :5173, worker
```

- Web: http://localhost:5173 (Discover is guest-browsable)
- API docs: http://localhost:3000/docs
- Mail (dev inbox): http://localhost:8025 · S3 console: http://localhost:9001

### Signing in locally

The repository holds no passwords: not in `seed/catalog.json`, not in the code, not in `.env.example`. Pick one of:

1. **Your own values.** In your own `.env` (never committed) set `ADMIN_PASSWORD` and `SEED_VENDOR_PASSWORD` to values you
   choose (16+ characters), then run `pnpm seed`. Sign in as `admin@keyif.local` with the first, and as any demo vendor
   (`lal-ev@vendor.keyif.local`, `mera-form@vendor.keyif.local`, `odak-nesne@vendor.keyif.local`) with the second.
2. **Random values.** Leave both blank: `pnpm seed` makes random ones for that run and prints them once on your console.
   Copy them then; the next `pnpm seed` replaces them.
3. **A normal account.** Sign up in the web app (http://localhost:5173) like any user; the verification mail lands in the
   dev inbox (http://localhost:8025). This needs no seed password at all.

Every `pnpm seed` writes the seed passwords again, so re-run it after changing them. Web and mobile e2e that sign in as
these accounts read the same two variables from the shell or `.env`; Maestro flows take them as `-e PASSWORD=...` /
`-e VENDOR_PASSWORD=...` (see the comment at the top of each flow).

The demo vendors are a development fixture only. With `NODE_ENV=production` (what the API image sets) they cannot sign
in and their stores and products never appear in the public catalogue (`apps/api/src/common/demo-vendors.ts`), and the
production images carry neither `seed/` nor any `.env` / `*.example` file.

## Verification

| Command | What it checks |
| --- | --- |
| `pnpm lint` · `pnpm typecheck` · `pnpm test` | Whole repo; unit tests incl. scene-engine (validation, cost, geometry) and worker (GLB pipeline) |
| `pnpm --filter @keyif/api test:e2e` | API integration suites against the live stack: auth, tenant isolation, catalog, assets (needs the worker running), rooms/designs, messaging |
| `pnpm --filter @keyif/web test:e2e` | Playwright, phone + desktop: guest launch, registration, admin approval, discovery, vendor portal, rooms, editor (§10.1 flow), messaging |
| `k6 run infra/k6/catalog-search.js` | NFR-PERF-01: 20 VUs, p95 < 1 s |

CI (`.github/workflows/ci.yml`) runs the first two groups, the generated API client check and an iOS/Android/web bundle of the mobile app on every pull request and on every push to `main`; the browser suites, Maestro and the k6 test are run by hand. Nothing deploys automatically: the demo is updated with `infra/deploy.sh <tag>` on the ai-server (`docs/ops/deploy-ai-server.md`).

### Worker: scan repair (AI-08)

With `BLENDER_MODE=local|docker|runner` (the live composition uses `runner`: a locked-down Blender container connected to the worker's socket, OC-02; its runner's unit tests run with `pnpm --filter @keyif/worker test` when Python 3.9+ is on PATH, and `infra/docker/blender-runner-it.sh` is the opt-in container check) the worker analyses vendor scans and may create a repaired, non-current version for admin review. Before/after
review PNGs are written to a **private** bucket named by `S3_REVIEW_BUCKET` (worker and API; create it yourself, never the public asset bucket).
Without it the repair still runs but no previews exist; the worker logs a warning at start-up and per job. Timeouts: `REPAIR_TASK_TIMEOUT_MS`,
`SCAN_CHECKPOINT_TIMEOUT_MS` (see `.env.example`). The Blender scripts are verified on synthetic fixtures with a real Blender:
`RUN_BLENDER_REPAIR_INTEGRATION=1 BLENDER_MODE=local pnpm --filter @keyif/worker test src/repair/repair.integration.test.ts`.

## Conventions

- Units: metres; Y-up, right-handed (CON-07). Room/scene documents validate against `@keyif/scene-schema`; the same `@keyif/scene-engine` runs in the browser on every drag and on the server at every save.
- Tenant isolation (FR-ACC-13): every vendor-owned row reaches `vendor_profiles` by one FK path; `TenantGuard` + `TenantService.assertOwned` enforce it, cross-tenant attempts are logged (NFR-SEC-09).
- Errors: `{ statusCode, code, message, details? }` everywhere (NFR-USE-04).
- Every user-facing string lives in `apps/web/src/i18n/locales/{tr,en}.json` (NFR-LOC-01).
- Commit/PR titles reference the SRS ids they implement (e.g. `FR-ACC-01`). Trunk-based, PR + 1 review.

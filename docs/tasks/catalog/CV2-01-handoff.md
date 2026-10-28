# CV2-01 — Handoff to the catalog-v2 window (2026-10-22)

## Goal

Everything a user can place in the editor or reach through a vendor is a vendor product with a
realistic 3D model and ≥2 photos, in one category tree. Toy-like (Kenney) products leave the catalogue.

## State of the code (verified 2026-10-22 on `main` e1190a9)

- Floor (10) and wall (12) materials are hard-coded in `apps/web/src/editor/materials.ts`; no vendor,
  no price.
- The editor rail opens "Dekorasyon" locked to one category (`CatalogSheet` `category` prop); doors,
  windows, curtains and wallpaper exist both as product categories and as editor tools.
- Seed (`seed/catalog.json` on main): 32 categories, 45 products, 1 photo each, Kenney CC0 models.
  M8 (unpushed) grows the tree to 77 categories with capture keys — keep the catalog-v2 tree
  compatible so M8 can map its capture keys onto it after merge.
- Asset budget: `ASSET_MAX_TRIANGLES=50000`, `ASSET_MAX_FILE_BYTES`, `ASSET_MAX_TEXTURE_PX=2048`
  (`apps/api/src/config/env.schema.ts`); the worker validates and builds mobile derivatives with
  gltf-transform (`apps/worker/src/glb.ts`).
- Product listing is paginated (`pageSize` ≤60, infinite query in the editor) — 7,500 products are
  fine for the API.
- Blender headless does not work in the live composition (`docs/ops/deploy-ai-server.md`, Known
  limitations). The image `renoda/blender:4.2.3` was built on the ai-server from
  `infra/docker/blender.Dockerfile` on 2026-10-22 and runs.

## Environment for this worktree

1. `pnpm install` (done by the setup if `node_modules` exists).
2. `.env` is a copy of the M7 dev env with: `API_PORT=3100`, `API_PUBLIC_URL=http://localhost:3100`,
   `WEB_PUBLIC_URL=http://localhost:5273`, `CORS_ORIGINS=http://localhost:5273`,
   `REDIS_URL=redis://localhost:6379/3`, `DATABASE_URL` → `keyif_catalog`, `S3_BUCKET=keyif-catalog`.
3. **First small change before starting the web dev server:** `apps/web/vite.config.ts` hard-codes
   `port: 5173` and proxies `/api` and `/docs` to `http://localhost:3000` — that is the M8 API. Make
   port and proxy target configurable by env (defaults unchanged), then run web on 5273 → 3100.
4. Owner authorised (2026-10-22, "B için ayrı bir windowda … ortamı kur") creating and migrating the
   local databases `keyif_catalog` and `keyif_catalog_e2e` in the existing Postgres container
   (`keyif-postgres-1`) and creating the MinIO bucket `keyif-catalog`. Nothing else.
5. Docker: `keyif-postgres-1` and `keyif-s3-1` are running; `keyif-valkey-1` may need `docker start`.

## Decisions already taken (owner)

- ABO (Amazon Berkeley Objects, CC BY 4.0) is the main source; vendor "Renoda Açık Katalog" (no
  Amazon name/logo), credit line "Model ve fotoğraflar: Amazon.com — Amazon Berkeley Objects,
  CC BY 4.0, düzenlendi". Generated products under "Renoda Stüdyo" (CC0, ours).
- Seed = ~266 curated products; the full ABO set (~7,500, colour/size duplicates grouped as variants)
  goes only to the live DB through an idempotent importer that never overwrites admin/vendor edits.
- Gate for seed and import: ≥2 photos, real-scale GLB within budget, licence record, no brand names.
- Skirting is an editor property, not a product (presets in subtask 7).
- Radiators etc. must stretch: end caps + repeated middle slice (subtask 8); until then standard
  sizes as variants.
- Prices are indicative (ABO has none).

## What the main window delivers to this window

- Generated fixture GLBs + 2 photos each + manifest (36 so far: radiators, towel radiators, boiler,
  water heaters, doors, windows, showers, hoods, oven, hobs, kitchen units) — on the ai-server under
  `~/seed-fixtures/` and the Mac scratchpad.
- SAM 3D models for appliances/bathroom (toilets, basins, washer, fridge, dishwasher, microwave, AC,
  TV, bathtub, small appliances), logos removed.
- ABO mapping (7,515 listings → category slugs) and the optimised ABO assets on the ai-server.
- The curated ~266 list for the seed.

## Suggested order here

1. Vite env config (above), local DB + bucket, baseline checks green.
2. Subtask 1 (category tree) spec → architect → implement — everything else depends on it.
3. Subtask 2 (finishes as products) and 3 (openings) specs.
4. Subtask 4 repo code (seed gate + importer) when the main window hands over the manifest.
5. Subtasks 5–8.

> **Update 2026-10-28 (CV2-03r):** the 03a/03c migrations and the `vendor|admin/surface-products` routes were replaced; DBs built from the old PR #27 need `prisma migrate reset`. CI now runs `test:migration-chain` (empty to head, base to head, row contract, drift, immutability). See [CV2-03r](CV2-03r-surface-rebase-on-main.md).

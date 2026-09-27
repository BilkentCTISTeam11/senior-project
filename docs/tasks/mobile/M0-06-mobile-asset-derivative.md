# M0-06 — Mobile asset derivative (textures ≤1024, simplified mesh) served to touch devices

Status: done (M0-06 commit)

## Why (spike 1 result, iPhone 17 Pro, 12 products in the room, orbit/drag in the WebView editor)

| model | tris | textures | p50 fps | p10 fps |
|---|---|---|---|---|
| seed (tiny) | small | none | 60 | 51 |
| sofa-1024 | 45k | 4× 1024² | 59 | 31–36 |
| sofa-2048 | 45k | 4× 2048² | ~5 | ~4 |

Textures, not triangles, are the bottleneck. CON-06 allows 2048² — unusable on phones. Decision (product
owner): keep the WebView editor and add a **mobile derivative** per validated asset; touch devices load it.
Desktop keeps the full asset unchanged.

## Today (verified — read these first)

- Worker: `apps/worker/src/pipeline.ts` (validated GLB uploaded to `products/<productId>/assets/<assetId>.glb`,
  `updateAsset(... status: 'VALIDATED', glbUrl ...)`), `glb.ts` (gltf-transform `NodeIO` + `ALL_EXTENSIONS`,
  `dedup/flatten/prune/resample`, `sharp`), `storage.ts` (`putObject`), `db.ts` (`updateAsset` column map),
  `config.ts` (env). Worker deps already include `@gltf-transform/{core,extensions,functions}` 4.5.0 and `sharp`.
- Prisma: `apps/api/prisma/schema.prisma` `Asset3D` (`glbUrl` → `glb_url`, `usdzUrl`, …).
- API: `GET /products/batch` and `GET /products/:slug` return `asset{…glbUrl…}` and `assetVersions[]`
  (`apps/api/src/catalog/products.service.ts`, response DTOs in `catalog/dto/product.response.ts`), OpenAPI
  export `pnpm --filter @keyif/api openapi:export` + `pnpm --filter @keyif/api-client generate`.
- Web editor loads models through `apps/web/src/editor/editor.api.ts` (batch) → `PlacedItemMesh.tsx:33-34`
  (`assetVersions[].glbUrl ?? asset.glbUrl`). Device tier: `apps/web/src/lib/device.ts` `deviceTier()`.
  drei `useGLTF` already enables the meshopt decoder.
- Seed models are uploaded directly by `apps/api/prisma/seed/catalog.ts` (no worker job).

## What to build

1. **Schema:** `Asset3D.mobileGlbUrl String? @map("mobile_glb_url")` + migration (additive, nullable).
2. **Worker — `buildMobileDerivative(doc, budget)` in `glb.ts`** (pure, unit-tested): clone the validated
   document; `simplify` with meshoptimizer (add dependency `meshoptimizer`, `MeshoptSimplifier`) only when
   triangles > `MOBILE_MAX_TRIANGLES` (env, default 25000), targeting that count with a small error bound, never
   destroying UVs; resize every texture so the longest edge ≤ `MOBILE_MAX_TEXTURE_PX` (default 1024) with sharp,
   re-encode as WebP (quality ~80; keep normal/ORM maps lossless-ish or quality 90); `dedup`, `prune`; meshopt
   compression (`EXT_meshopt_compression` + quantization via `@gltf-transform/functions` `meshopt`) — the
   decoder is already in the web editor. Return the buffer + a report (tris, max texture px, bytes).
3. **Worker pipeline:** after an asset is VALIDATED, build the derivative, upload
   `products/<productId>/assets/<assetId>.mobile.glb` (`model/gltf-binary`, same immutable cache header) and set
   `mobile_glb_url`. A derivative failure must NOT reject the asset — log a warning and leave the column null.
4. **Backfill command** `pnpm --filter @keyif/worker mobile:backfill` (dev/ops script, refuses nothing in prod
   but is idempotent): for every current VALIDATED asset with `mobile_glb_url IS NULL`, download the GLB from
   storage, build + upload the derivative, update the row. Prints a table (asset id, tris before/after, max px
   before/after, bytes before/after). Document it in `docs/ops/mobile.md` ("run after `pnpm seed`").
5. **API:** include `mobileGlbUrl` (nullable) next to `glbUrl` in `asset` and in each `assetVersions[]` of
   `/products/batch`, and in `asset` of `/products/:slug`. Update response DTO classes, re-export OpenAPI,
   regenerate the api-client (`check` must be clean).
6. **Web editor (minimal, no component changes):** in `apps/web/src/editor/editor.api.ts`, when
   `deviceTier() === 'touch'` map each product's `asset.glbUrl` and every `assetVersions[].glbUrl` to the
   `mobileGlbUrl` when it is present (fallback: the full URL). Unit test the mapping (touch vs desktop, missing
   derivative). Do not touch `PlacedItemMesh.tsx` or other editor components.
7. `packages/jobs`: nothing unless you need a type there.

## Tests / Verify

- Worker vitest: derivative of a synthetic doc with a 2048² texture + > budget triangles → ≤1024 px, ≤ budget
  tris, meshopt extension present, UVs kept; failure path leaves the asset VALIDATED.
- Run the backfill against the worktree stack (Docker infra, API, worker are running; DB `keyif_mobile`,
  bucket `keyif-mobile`) and paste its table. The spike assets "Spike sofa-2048 model" and "Spike sofa-1024
  model" must get derivatives.
- `pnpm test`, `pnpm --filter @keyif/api test:e2e`, scoped eslint on changed packages, api/worker/web/mobile
  typecheck (known web `favorites.api.ts` errors only), `pnpm --filter @keyif/api-client check`,
  `cd apps/web && npx playwright test e2e/editor.spec.ts --project=mobile --reporter=line` and `--project=desktop`.
- Do not stop or restart servers in the tmux `servers` window except the **worker** (you may restart it to load
  the new code: it runs `pnpm --filter @keyif/worker dev` in tmux window `keyif:servers` pane 2 — ask me instead
  if unsure). Do not commit. Report files changed and the backfill table.

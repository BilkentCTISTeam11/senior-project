# 46b — Surface products in the editor: implementation report

Implemented `docs/tasks/46b-surface-products-in-editor.md` on top of commit `85237bd`. No commit was made. The changes apply vendor surface materials to floors, individual/all walls and ceilings, retain library fallbacks, and include surface costs in the editor summary.

## Verification result

| Required check | Result |
| --- | --- |
| Package and web builds | PASS, exit 0 |
| `pnpm lint && pnpm typecheck && pnpm test` | PASS, exit 0; 530 unit tests |
| API e2e with the fixed command | PASS, exit 0; 7 suites / 50 tests |
| Playwright, both projects, one worker | SKIPPED as instructed; 3000 and 5173 are occupied |
| Curl smoke on :3001 | PASS; seeded parquet saved/read with an 11.52 m² floor line and 2073.60 TRY total |
| Store replay of that exact smoke response | PASS, exit 0; 1 additional unit test |
| Manual test steps | Provided below; browser/visual walkthrough remains for the reviewer |
| `git diff --check` | PASS |

Work stayed in the `catalog-surfaces` worktree. Task services used the configured `keyif_surfaces` database and Valkey database 1. No migration, seed, schema, migration metadata/checksum, or other worktree change was made. The API on :3001 and task worker are stopped. Other listeners were not stopped or modified.

## Implementation

### Store, loading and fallback resolution

`setFloor`, `setWall` and `setCeiling` accept either the existing string key or a `MaterialRef`. Each pick still calls `commit` once. String/library picks store only `{ key }`; product picks retain the target's current fallback key and add `productId` and optional `variantId`. Per-wall updates preserve every other wall; all-wall picks retain the existing behavior of updating `defaultWall` and clearing overrides. Undo/redo restores the complete ref.

`EditorProduct` now includes the 46a kind, surface and opening read fields. These additions are optional in the TypeScript interface for compatibility with older callers/fixtures; the current API supplies them. The surface spec mirrors the API fields, including product ID, targets, unit, repeats, map URLs, paint metadata, coverage and coats. Opening data is carried without adding door/window product UI (46c).

The new `surfaceProducts.ts` helper resolves floor/ceiling and effective per-wall refs, checks kind/availability/target, and falls back to the saved key when a product is missing or unavailable. `EditorPage` loads item and effective surface product IDs together through the existing batch path. IDs are deduplicated, and `fetchProductsBatch` splits requests at the API's 100-ID limit, so larger designs/catalog pages do not silently lose references. Out-of-range wall refs do not affect rendering/cost resolution.

### Catalog controls

The new `SurfaceCatalog.tsx` provides the shared picker around existing floor, wall and ceiling libraries. It has a keyboard-operated tablist with Kütüphane / Katalog, associated tabpanel, arrow/Home/End navigation and roving tab focus. Existing swatches remain the library UI.

Catalog requests use `kind=SURFACE`, the target's `surfaceTarget`, `q`, and 24-item pages through `useInfiniteProducts`; Daha fazla göster loads additional pages. Cards hydrate their full specs/variants through `/products/batch`. Only available products with the correct target are selectable. Cards show the colour map or paint swatch, name, vendor and unit price; available variant chips select their variant. Card/chip buttons expose `aria-pressed`. Selecting data updates the existing product map before the single material commit.

Kütüphaneye dön clears the product/variant and switches back to the fallback library. Missing/unavailable references show Ürün artık satışta değil in the surface panel. A library swatch does not show as selected while a product ref is active.

### Texture rendering

The new `three/productSurfaceTextures.ts` loads TextureLoader sources once per URL. Source caching is bounded to 32 source URL entries when possible; active consumers are retained until release. Least-recently-used inactive sources are disposed on eviction. Per-material clones prevent one product's repeat size or colour-space setting from affecting another product using the same URL, and clones are disposed on replacement/unmount.

Colour maps use SRGBColorSpace; normal/roughness maps use NoColorSpace. All product map clones use RepeatWrapping, anisotropy 8 and independent repeats `[1 / repeatWidth, 1 / repeatHeight]` in metre UVs. Valid COLOUR hex/named CSS values tint an M2 map. MATERIAL values that are HTTP(S) or root-relative texture URLs replace the colour map; other values/types are ignored. A failed or pending map load keeps the library fallback visible.

`SurfaceMaterial` receives the resolved product/variant. M2 uses its maps, preserving the existing library bump map when no normal map is supplied and the library roughness default when no roughness map is supplied. LITRE uses a flat `paintHex`, no texture/bump maps, the library paint roughness, and zero metalness. Missing/unavailable products render their library keys.

The floor, each effective wall, the ceiling, raised-floor tops/risers, dropped-ceiling tops/risers and ceiling-frame surfaces receive the relevant product. Structural sides that already use `defaultWall` also use that wall product. Baseboards remain library-only. Existing flat exterior/slab colour conventions and library transition overlays are retained.

Library texture repeats are initialized when their cached textures are created, preserving the prior scale while avoiding pierced `map-repeat`/`bumpMap-repeat` props when a paint material has null maps. The old flat default ceiling branch remains unchanged for designs without a surface product.

### Costs and compatibility

`useCostSummary` passes the room document to the shared engine and supplies specs only for available SURFACE products. Stale unavailable refs therefore become unpriced while retaining their fallback appearance. The running total, vendor subtotals and grand total include surface costs without changing placed-item counts.

`SurfaceCostLines.tsx` renders a separate Zemin, duvar ve tavan group inside each vendor section. It shows the target/wall numbers, name and variant, quantity (two decimals for m², one for litres), unit price and line total. Quantities use tr-TR formatting and prices use the existing `formatPrice` helper. That helper retains the existing whole-lira display rounding; server/engine totals retain their exact cents.

`CostSheet` still accepts the same `{ onClose }` props, and the new line group handles absent surface lines defensively. The read-only share page is on another branch and was not opened or changed; its current CostSheet call signature remains compatible. Legacy scene refs still use their original keys and retain an unchanged cost.

New strings are under `editor.surfaceProducts` in tr/en with identical key order.

## Tests added

17 permanent unit tests across four files:

- `surfaceProducts.test.ts`: product/library picks each add one undo entry; fallback and variant retention; undo/redo; per-wall isolation and all-wall override clearing; ceiling/library behavior; combined/deduplicated reference loading; 100-ID batching; save/reload batch resolution; missing/unavailable/wrong-target fallback.
- `productSurfaceTextures.test.tsx`: repeat scales and four repeats over four metres; colour/material variants; URL caching, clone isolation, sRGB vs linear maps, wrapping/anisotropy; pending/error/paint map behavior; clone/source disposal and eviction.
- `SurfaceCostSheet.test.tsx`: the actual CostSheet renders surface groups, variants, Turkish m²/litre quantities, unit prices, wall numbers and line/vendor/grand totals; legacy zero costs and unavailable/unpriced refs.
- `SurfaceCatalog.test.tsx`: keyboard tabs, query target/kind, card/unit/vendor display, product/variant picks, return-to-library and unavailable notice.

The new `e2e/surface-products.spec.ts` runs under both existing Playwright projects. It opens a legacy empty design, applies `surface-demo-oak-parquet` to a 320 × 360 cm floor, checks the 11.52 m² cost, saves/reloads and checks `floor.productId`, applies paint to wall 1 with a 1.6 L cost, and returns the floor to its library. It verifies the saved API scene/cost after each relevant save. The spec is present but was not run because the required ports are occupied.

## Verify outputs

### 1. Builds — PASS

```sh
pnpm --filter './packages/*' build && pnpm --filter @keyif/web build
```

Final run exited 0. Representative output:

```text
packages/jobs build: ESM/CJS/DTS build success
packages/api-client build: ESM/CJS/DTS build success
packages/scene-schema build: ESM/CJS/DTS build success
packages/scene-engine build: ESM/CJS/DTS build success
web: tsc -b && vite build
✓ 2766 modules transformed.
✓ built in 7.96s
```

The existing warning about chunks larger than 1500 kB remains. Web output is in `/tmp/46b-web-build-final.log`; package output was captured by the command runner. No API build was required by the 46b Verify section; the task API compiled/started successfully for smoke testing.

### 2. Static checks and units — PASS

```sh
pnpm lint && pnpm typecheck && pnpm test
```

Final run exited 0. Lint and all package/app typechecks passed. Test output is in `/tmp/46b-tests-final.log`:

```text
jobs:          1 file / 13 tests passed
scene-schema:  2 files / 19 tests passed
worker:        2 files / 8 tests passed
scene-engine: 16 files / 235 tests passed
API unit:      1 file / 3 tests passed
web:          23 files / 205 tests passed
mobile:        8 suites / 47 tests passed
Total: 530 unit tests passed
```

The focused four-file run also passed all 17 new tests (`/tmp/46b-focused-tests.log`). During implementation, initial checks caught a missing web dependency in a type-only API-client import, generic Texture test typings and a test probe assigning during render. These were fixed with local API-shape types, image texture generics and an effect-based probe; final checks passed without lint-rule changes.

### 3. API e2e — PASS

Started this worktree's worker with the fixed command and confirmed worker ready:

```sh
pnpm --filter @keyif/worker dev > /tmp/46a-worker.log 2>&1
pnpm --filter @keyif/api test:e2e > /tmp/46a-e2e.log 2>&1
```

The e2e command was executed exactly as shown, with nothing chained to it. Exit 0:

```text
Test Files  7 passed (7)
Tests       50 passed (50)
```

The worker was stopped afterward. Existing pg deprecation warnings remain; no suite failed.

### 4. Playwright — SKIPPED at the port gate

```sh
lsof -nP -iTCP:5173 -iTCP:3000 -sTCP:LISTEN
```

Both ports were occupied when checked before browser testing and remained occupied at the final check:

```text
node 36700  [::1]:5173 (LISTEN)
node 36728  *:3000 (LISTEN)
```

These are other work's listeners; none was stopped. Therefore the new surface-products spec and ceiling/baseboard/wall-selection regressions were not run, and no browser-baseline claims are made. The task notes the existing editor/walkthrough baseline failures; those were not investigated here.

When the shared ports are free and this worktree's API is running on :3000, run:

```sh
pnpm --filter @keyif/web test:e2e e2e/surface-products.spec.ts e2e/ceiling.spec.ts e2e/baseboard.spec.ts e2e/wall-selection.spec.ts --workers=1
```

This uses both configured mobile/desktop projects. The other existing editor/walkthrough specs can then be compared against the documented baseline with the same one-worker setting.

### 5. Curl smoke and exact store replay — PASS

Started the API with the required fixed command:

```sh
API_PORT=3001 pnpm --filter @keyif/api dev > /tmp/46a-api.log 2>&1
python3 tmp/46b-smoke.py
```

The scratch harness executes curl, fetches the existing seeded parquet through detail/batch, creates a fresh end-user/room/design, saves the floor product ref and reads its cost. No vendor plan or seeded product was modified. Every request succeeded:

| Step | Method | Path | Status |
| --- | --- | --- | --- |
| seeded-parquet | GET | `/products/surface-demo-oak-parquet` | 200 |
| batch | GET | `/products/batch?ids=01a12c12-f8b0-716f-8ab6-9129bbe8c498` | 200 |
| register-user | POST | `/auth/register` | 201 |
| room | POST | `/rooms/rect` | 201 |
| design | POST | `/designs` | 201 |
| save | PUT | `/designs/01a12c83-6289-747b-a40c-2ad21f2588d3` | 200 |
| read-design | GET | `/designs/01a12c83-6289-747b-a40c-2ad21f2588d3` | 200 |
| read-room | GET | `/rooms/01a12c83-622e-775b-b0e9-f58541955161` | 200 |

Equivalent curl commands (tokens are placeholders; no authentication responses are printed here):

```sh
BASE=http://localhost:3001/api/v1
curl -sS -o /tmp/46b-smoke/seeded-parquet.json -w '%{http_code}' "$BASE/products/surface-demo-oak-parquet" # 200
curl -sS -o /tmp/46b-smoke/batch.json -w '%{http_code}' "$BASE/products/batch?ids=$PRODUCT_ID" # 200
curl -sS -o /tmp/46b-smoke/register-user.json -w '%{http_code}' -X POST "$BASE/auth/register" \
  -H 'Content-Type: application/json' --data '{"name":"46b Smoke User","email":"<unique-email>","password":"password123","privacyConsent":true}' # 201
curl -sS -o /tmp/46b-smoke/room.json -w '%{http_code}' -X POST "$BASE/rooms/rect" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  --data '{"name":"46b Smoke Room","width":3.2,"depth":3.6,"ceilingHeight":2.5}' # 201
curl -sS -o /tmp/46b-smoke/design.json -w '%{http_code}' -X POST "$BASE/designs" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  --data "{\"roomId\":\"$ROOM_ID\",\"name\":\"46b Smoke Design\"}" # 201
# save-body.json contains the returned scene, baseVersion 1, and
# floor: {"key":"floor/oak-light","productId":"01a12c12-f8b0-716f-8ab6-9129bbe8c498"}.
curl -sS -o /tmp/46b-smoke/save.json -w '%{http_code}' -X PUT "$BASE/designs/$DESIGN_ID" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' --data @/tmp/46b-smoke/save-body.json # 200
curl -sS -o /tmp/46b-smoke/read-design.json -w '%{http_code}' "$BASE/designs/$DESIGN_ID" -H "Authorization: Bearer $TOKEN" # 200
curl -sS -o /tmp/46b-smoke/read-room.json -w '%{http_code}' "$BASE/rooms/$ROOM_ID" -H "Authorization: Bearer $TOKEN" # 200
```

The saved/read surface line:

```json
{
  "target": "FLOOR",
  "wallIndexes": [],
  "productId": "01a12c12-f8b0-716f-8ab6-9129bbe8c498",
  "name": "Meşe parke",
  "variantName": null,
  "area": 11.520000000000001,
  "quantity": 11.52,
  "unit": "M2",
  "unitPrice": 180,
  "total": 2073.6,
  "vendorId": "01a12bfa-8a85-768d-ae1f-ed9e9fa14910"
}
```

The area contains normal floating-point noise (`11.520000000000001`); the rounded quantity is exactly 11.52 and the total exactly 2073.60 TRY. The retained design is `01a12c83-6289-747b-a40c-2ad21f2588d3`, with room `01a12c83-622e-775b-b0e9-f58541955161` and seeded product `01a12c12-f8b0-716f-8ab6-9129bbe8c498`.

The smoke's exact public product/room/saved-design responses were replayed through a temporary unit test:

```sh
pnpm --filter @keyif/web exec vitest run src/editor/46b-live-smoke.test.ts
```

```text
Test Files  1 passed (1)
Tests       1 passed (1)
```

It parsed the actual room/scene, collected the same batch product ID, loaded the store, resolved the exact `surface-demo-oak-parquet` product, preserved the saved fallback, and compared client engine surface lines/grand total with the live server response. Output: `/tmp/46b-store-replay.log`. The temporary test was removed from the source tree afterward; its source is retained at `/tmp/46b-store-replay.test.ts`, and replay data at `/tmp/46b-smoke/store-replay.json`. The permanent batch/store resolution regression remains in `surfaceProducts.test.ts` without any live-DB dependency.

The API and worker were stopped after verification; :3001 has no listener. Curl response artifacts (including private registration response) remain under `/tmp/46b-smoke`, outside the repo. `tmp/46b-smoke.py` is a scratch verification harness, not a file to commit.

## Manual test steps for the reviewer

1. When 3000/5173 are free, start this worktree's web/API stack and open a design at desktop and phone width. Start with an old design without product refs: floor/walls/default ceiling should look as before and cost should be unchanged. Use a 320 × 360 cm room for the floor quantity check, and a 4 m wall for visual repeat checking.
2. Floor → Katalog: find Meşe parke (`surface-demo-oak-parquet`), confirm its colour-map thumbnail, vendor and ₺180/m² price, and select it. Confirm selection, fallback key retention and a floor cost line of 11,52 m² / 2073.60 TRY in a 3.2 × 3.6 m empty room. The displayed whole-lira price follows the existing formatter.
3. Check the catalog search and Daha fazla göster with enough target-compatible products. Use Tab and arrow/Home/End keys on the source tabs, then activate a product with the keyboard. Cards and chips should announce pressed state.
4. Wall → Duvar 1 → Katalog: apply a paint product, then an M2 tile/stone product. Only that wall should change and its cost group should identify Duvar 1. White paint on a 3.2 × 2.5 m wall with no openings should show 1,6 L (coats 2, coverage 10) and 528 TRY. Other walls retain their refs/appearance.
5. Wall → Tüm duvarlar: apply paint, then an eligible M2 product. All walls should update, per-wall overrides should clear, and the wall group should show the affected wall numbers. Compare opening-subtracted area with the room. Undo should restore the previous per-wall overrides in one step.
6. Ceiling → Katalog: apply a seeded paint and confirm the flat colour/litre cost. To test ceiling M2, prepare a separate approved vendor M2 listing with CEILING checked and a colour map; the seed paints are CEILING-compatible, while the seed M2 products target floor/wall. Likewise, to test paint on the floor, create an approved LITRE listing with FLOOR checked. Confirm target-incompatible products are excluded. Raised-floor and dropped-ceiling/frame surfaces that use the selected floor/ceiling material should follow it.
7. If the selected surface has no variants, add COLOUR and MATERIAL variants to a QA vendor listing through the existing vendor form. Pick a colour variant and verify tint plus price delta; pick a MATERIAL variant with a texture URL and verify its map replaces the colour map. Unsupported values/types should leave the appearance unchanged. The cost should show the chosen variant.
8. Set an M2 product's repeat width/height to 1 m, apply it to a 4 m wall, and verify four complete image repeats along that wall. Check a rectangular repeat (for example 1 × 0.5 m) so U/V scale differs. Verify colour, normal and roughness textures, then simulate a missing texture URL: the saved library key remains visible during loading/on error.
9. Choose Kütüphaneye dön: the product and variant refs should clear and the surface cost line disappear. Pick a library swatch after a product and confirm the same behavior. One undo should restore the product; redo should restore the library. Repeat undo/redo for floor, ceiling and a single-wall pick.
10. Save, reload, and reopen each surface panel. Product/variant selection, scale and costs should persist. GET `/designs/:id` should have matching refs and authoritative `cost.surfaceLines`. Also open an existing design containing only library keys.
11. Save a product ref, deactivate that product through its vendor portal, and reload the design. The surface should render its fallback key and the panel should say Ürün artık satışta değil. Cost should mark it unpriced, and saving an unrelated edit without changing that stale ref should still succeed. Changing to a new stale ref should be rejected by the 46a API validation.
12. At phone width, check all source tabs, two-column catalog cards, wrapping variant chips and scrolling to the last product/load-more button. Close the sheet before using the underlying save/undo/redo controls. Confirm baseboards continue to use their library swatches.
13. In the share branch, open a read-only shared design and confirm its existing CostSheet call still renders; this branch preserves the props but the share page itself was not available here.

## File inventory

| File | Change |
| --- | --- |
| `apps/web/src/catalog/catalog.api.ts` | Add kind/surfaceTarget query fields |
| `apps/web/src/editor/EditorPage.tsx` | Collect surface/item IDs together on load |
| `apps/web/src/editor/editor.api.ts` | Read types and deduplicated 100-ID batch chunks |
| `apps/web/src/editor/editor.store.ts` | MaterialRef/string surface picks |
| `apps/web/src/editor/sheets/StyleSheets.tsx` | Wrap existing floor/wall/ceiling libraries |
| `apps/web/src/editor/sheets/CostSheet.tsx` | Room-aware costs and per-vendor surface group |
| `apps/web/src/editor/three/RoomShell.tsx` | Resolve and render product inputs on surfaces |
| `apps/web/src/editor/three/surfaceTextures.ts` | Initialize existing library repeat scales safely |
| `apps/web/src/i18n/locales/tr.json` | New strings |
| `apps/web/src/i18n/locales/en.json` | Same keys/order in English |
| `apps/web/src/editor/surfaceProducts.ts` | New read shapes/reference helpers |
| `apps/web/src/editor/surfaceProducts.fixtures.ts` | New shared test fixtures |
| `apps/web/src/editor/surfaceProducts.test.ts` | New store/loading/resolution tests |
| `apps/web/src/editor/sheets/SurfaceCatalog.tsx` | New catalog picker |
| `apps/web/src/editor/sheets/SurfaceCatalog.test.tsx` | New picker DOM tests |
| `apps/web/src/editor/sheets/SurfaceCostLines.tsx` | New cost group UI |
| `apps/web/src/editor/sheets/SurfaceCostSheet.test.tsx` | New CostSheet DOM tests |
| `apps/web/src/editor/three/productSurfaceTextures.ts` | New texture loader/cache/variant handling |
| `apps/web/src/editor/three/productSurfaceTextures.test.tsx` | New texture tests |
| `apps/web/e2e/surface-products.spec.ts` | New two-project browser scenario |
| `docs/tasks/46b-surface-products-in-editor.report.md` | This report |

The input task brief was not edited. Pre-existing source files received functional changes only; no whole-file formatting was run on them. New files were formatted individually. No API, mobile, seed or migration source was changed.

Tracked-file diff relative to `85237bd` (untracked new files excluded):

```text
 apps/web/src/catalog/catalog.api.ts          |  2 ++
 apps/web/src/editor/EditorPage.tsx           |  3 +-
 apps/web/src/editor/editor.api.ts            | 12 +++++--
 apps/web/src/editor/editor.store.ts          | 17 +++++-----
 apps/web/src/editor/sheets/CostSheet.tsx     |  8 +++--
 apps/web/src/editor/sheets/StyleSheets.tsx   | 31 +++++++++--------
 apps/web/src/editor/three/RoomShell.tsx      | 50 +++++++++++++++++++---------
 apps/web/src/editor/three/surfaceTextures.ts |  2 ++
 apps/web/src/i18n/locales/en.json            | 11 ++++++
 apps/web/src/i18n/locales/tr.json            | 11 ++++++
 10 files changed, 104 insertions(+), 43 deletions(-)
```

No commit was made. Browser/visual testing and the unavailable share-branch page remain explicitly unverified; all runnable required checks passed.

## Reviewer notes (Claude)

- Playwright, run by the reviewer on this worktree's stack (`--workers=1`, desktop + mobile): `surface-products`,
  `vendor-surface-product` (46a), `vendor-products`, `catalog`, `curtain`, `ceiling`, `baseboard` — 27/28 passed on the
  first run. The only failure was `surface-products` on mobile, timing out at different steps in two runs (all steps
  before the timeout passed): the long scenario exceeds 120 s with software WebGL. The reviewer raised its
  `test.setTimeout` to 240 s; rerun on mobile: 1 passed (2.9 min).
- Reviewer re-ran `pnpm lint && pnpm typecheck && pnpm test`: pass.

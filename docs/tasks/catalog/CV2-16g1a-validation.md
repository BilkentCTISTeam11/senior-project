# CV2-16g1a validation (door import through the opening delta)

Branch `feat/cv2-16g1a-import`, worktree `wt-16g1a-imp`. Spec: `CV2-16g1a-door-import.md` rev 2 §7. Evidence for the implementation step; the frozen
GLB pins and the live wave are the freeze step (below).

## What was built

1. Engine mirror: `apps/web/src/editor/three/RoomShell.tsx` `OpeningProduct` wraps the product GLB in `scale=[-1,1,1]` when `opening.swing` ends in `RIGHT`; the hinge pivot
   stays at `hingeX` (`openingProductPose`). Glass bounds reported for the sun-shadow stand-in are flipped with it.
2. Delta repointed at the 15 G1a assets (`kapi-<look>-<leaf>`, hand `L`): `OPENING_FIXTURE_SET`, sources file `opening-sources-g1a.json` (+ sha), canary
   `kapi-duz-mese-86`, `OPENING_DELTA_OBJECT_COUNT` 60, price overlay and its pin, worker fixtures and tests. The legacy `fixture-sources-openings.json` is deleted.
3. `opening-sources-g1a.json` is generated (`packages/catalog-manifest/scripts/generate-opening-sources-g1a.mjs --receipts DIR`) from the generator receipts;
   `g1aSourcesDrift` recomputes it from the reviewed tables and `verifyOpeningDelta` refuses any drift (`opening_sources_drift`).
4. SIZE families written by the delta apply (5 × 3, default 86, provenance `catalog_source_families` source `renoda-fixture`), family rollback, migration
   `20261108120000_catalog_family_fixture_source`.
5. Prices (TRY, 76/86/96): amerikan6 beyaz 5250/5500/5900; düz meşe 4300/4500/4850; fugalı antrasit 4900/5150/5500; lake beyaz 9000/9500/10000; yarım camlı 6750/7000/7400.
6. Names without Sol/Sağ; descriptions carry kanat ölçüsü, kasa 10-13, pervaz 7,5 cm, hardware, glass (yarımcam) and "Açılım yönü editörde seçilir." (written through the
   new `ApplyInput.descriptions`; the seed path wrote none).
7. `EDITOR_ONLY_FAMILY_CATEGORIES` += `kapi`, `pencere`, `perde`.
8. `infra/catalog-import.sh --delta openings --hidden --only --after-canary --freeze`, rehearsal kind `opening-delta`, runbook §12.

## Known limitation (accepted for G1a, spec §7.1)

The stops are modelled for INWARD swings. An OUTWARD swing shows the leaf against the wrong face. The mirrored model of a RIGHT swing is exact only for the
rendered geometry; it is not a different asset, so the hand never reaches the product table.

## Review-round changes

- `db-check` and migration chain: `catalog-family-provenance.db-check.ts` now expects `renoda-fixture` accepted on its own anchor and `renoda-paint`/`ambientcg`/`polyhaven`/`renoda-sam3d` refused. It is NOT run here: its reviewed runner works on `keyif_catalog_e2e` and a `cv2_05v6a_` scratch DB, which this task may not use. `apps/api/test/run-migration-chain.cjs` (S3, throw-away `chain_<hex>` databases, dropped by the script) gained accept/refuse cases and a name/conkey assertion for `20261108120000`: all 7 stages PASS, S3 182 cases.
- Live safety: outside `--rehearsal`, `apply --delta openings` needs `--hidden` and exactly one of `--only` (must equal the canary `kapi-duz-mese-86`) and `--after-canary`; enforced in `infra/catalog-import.sh` and in the importer CLI.
- Receipts: `inputGlbSha256` is `null` for a generated asset (explicit marker in `OpeningReceiptSchema`); `image` is `renoda/blender:<blender version of the receipt>`; a dry-run receipt (`dryRun` or `imageDigest` `local-dry-run`) is refused.
- Only door products are mirrored (windows never); the glass bounds flip is tested.
- Rollback of a delta family refuses (`opening_family_foreign_member`) when a member has no `renoda-fixture` source product, instead of detaching it. The keep branch is tested with a favourite on a member (a scene reference goes through the same scan).

## Renderers of opening products checked

- `RoomShell.tsx` is the only place an opening product GLB is placed on a wall (two call sites, both `OpeningProduct`).
- The mobile WebView loads the same editor bundle, so it mirrors the same way.
- `ProductViewerCanvas` (catalogue/product page viewer) shows the unmirrored (hinge-left) model on purpose; there is no opening there.
- The native mobile capture screens (`OpeningCorrections`, `openingEdits`) edit opening geometry only, they draw no product GLB.
- No plan/thumbnail renderer of opening products exists in `apps/web/src`.

## Evidence (commands and counts)

Run in `/Users/ulasctmac/projects/wt-16g1a-imp` after `pnpm install --offline`, `pnpm --filter @keyif/catalog-manifest build`, `prisma generate`, `api-client build`.

| package | command | result |
|---|---|---|
| catalog-manifest | `pnpm exec vitest run` + `tsc --noEmit` | 28 files, 840+ tests passed (new: `opening-g1a.test.ts` 30+, rewritten `opening.test.ts` section); typecheck clean |
| worker | `pnpm exec vitest run` + `tsc --noEmit` | all pass except `pipeline.test.ts` and `usdz.integration.test.ts` (environment: they need a worker env / native binary; they fail identically without this change) |
| worker scratch DB | `CV216_SCRATCH_DB=1 CV216_SCRATCH_ENV=/private/tmp/claude-501/ci.env pnpm exec vitest run src/catalog-import/opening-delta-db.test.ts` (run after the review fixes; each test creates `keyif_cv216_scratch_<hex>`, applies all migrations, drops it; none left afterwards) | 2 tests passed on `keyif_cv216_scratch_<hex>` (dropped afterwards): canary 1 hidden, rest 14 hidden, 5 `product_families` / 15 members / 5 `catalog_source_families` (renoda-fixture), re-apply writes nothing, 15 NOOP, rollback rest-first leaves 0 family rows (**roll back the rest batch first**; canary first only retains the canary product), a foreign family member makes the rollback refuse (`opening_family_foreign_member`), a favourite on a member keeps that family whole (3 products retained, the other 12 removed) and the retried rollback then removes the rest, a single 15-product run writes the 5 families itself |
| worker wrapper | `vitest run src/catalog-import/wrapper.test.ts` | 84 tests passed (new `--delta openings` block) |
| api | `vitest run src/catalog/product-families src/catalog/catalog-seed` | 62 passed |
| web | `vitest run src/editor/three/openingProductMirror.test.tsx src/pages/ProductPage.family.test.tsx` | 3 + 6 passed |
| mobile | `jest src/__tests__/productFamilyScreen.test.tsx family.test.ts productCardFamily.test.tsx` | 46 passed |

The API response shapes did not change, so the OpenAPI export and `@keyif/api-client` were not regenerated.

## Left for the freeze step

- Frozen receipts of the final generator run: `generate-opening-sources-g1a.mjs --receipts DIR --receipts-out fix-openings-receipts.json` (must reproduce the committed
  `opening-sources-g1a.json` byte for byte, otherwise the leaf table in `opening-g1a-core.ts` and the sha constant change in the same commit).
- `convert-openings` with `--image-dir` files named `<assetId>-studio.webp` / `<assetId>-room.webp` (the generator writes `studio.webp` / `room.webp` per folder: copy/rename).
- Fill `OPENING_DELTA_PINS` (all `null` now), run the dry-run test with `G1A_OUT` (15 assets), then the live sequence of runbook §12.
- Canary gates (spec §7.6): frosted glass on a physical phone; oblique pervaz/hole gap.

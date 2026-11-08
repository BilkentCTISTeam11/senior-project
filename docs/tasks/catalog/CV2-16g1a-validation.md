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

## Freeze evidence (Mac, 2026-11-08)

Generator output: pinned image `renoda/blender:4.2.3`, `imageDigest` `sha256:4747ba54bfa368706eb50f062e91326ad2f4e9e31d1646cd6e0187e36ab8b163` in all 15 receipts. Double run byte-identical: 60 files equal
(`/private/tmp/claude-501/g1a-run1.sha`, verified with `shasum -a 256 -c`: 60 OK). Params `render.px` 1024 (768 px renders failed the gate with `images_not_distinct`, minImageShortEdge 800), `paramsSha256`
`3309b4b42167260c1aa479d5cd575f1293163c621d31f1732d487e30616de61c`, `scriptSha256` `7193456d8631ebfba6b5bc2a40630921dffbc9c75afaedc9b7b7b9223b99c433` (= sha256 of gen_opening.py + gen_common.py as `script_sha()`).

1. Receipts: 15 of 15 blender 4.2.3, `dryRun` false, one imageDigest, scriptSha256 and paramsSha256 equal to the committed files; every output sha and byte count equals its receipt.
2. `node scripts/generate-opening-sources-g1a.mjs --receipts <frozen-src> --out ... --receipts-out ...`: byte-identical to the committed `opening-sources-g1a.json` (sha `d76738031fffb232fc933ce0d56ff727245adc9b6b179756bcb6cdb5aec72420`); receipts file sha `8300eb50c2f2c5756313ae9a6c4dd646c56ed2e503f7641e66c16ee880859f0c`.
3. `convert-openings --root /private/tmp/claude-501/g1a-freeze --openings in/opening-sources-g1a.json --glb-dir in/glb --image-dir in/img --receipts in/fix-openings-receipts.json --handoff in/handoff.md --roles in/roles.json --leaves in/leaves.json --out-dir out --revision cv2-16g1a-doors-1`
   (no `--mobile-dir`: mobile GLBs derived with `buildMobileDerivative`): admissible, 0 blockers, 60 objects, **uploadBytes 24,242,262** (primary 19.4 MB class, mobile, 30 WebP at 1024 px).
   Handoff `CV2-03-assets-handoff.md` (untracked, read-only copy) sha `e789b7ad066cd7026bfead76fa665e8d3db91fcab7fad263eb84087c54ef90ea`.
4. `verify --delta openings --freeze` printed `uploadPlan` `60110f7f522d9f228deb6767bb55e838e5e0b8469fe679ee743eac43e335a5db` (60 objects, each key with sha256 and bytes). Pins filled in `OPENING_DELTA_PINS`:
   selection `c1fedef9d6ad45b0410076113cf25ed67e6bbd5189747098dd4bbebc58c9f6e9`, manifest `9bf1b1d4e7bfefec9281e9314f3e505770f0df219ee9a8955032295c62a36507`,
   freezeReport `b4076145c50c89db55948093ee0253f62d0816ee2e40f169fa9c5b124ecb9590`, plus the sources, receipts, handoff and uploadPlan shas above. `verify --delta openings` without `--freeze` now passes (no `opening_delta_unpinned`).
5. Tests: `G1A_OUT=<frozen-src>` dry-run 16 passed; catalog-manifest 843 passed (4 skipped), tsc clean; worker 931 passed (14 skipped), tsc clean, only `pipeline.test.ts` and `usdz.integration.test.ts` fail (environment, as before).
   The three "default pins are unfilled" tests now assert the pins are filled and non-frozen data fails with `input_pin_mismatch:*`.
6. The frozen working directory `/private/tmp/claude-501/g1a-freeze/out` (with `objects/<sha256>`, the 60 files to upload) is kept for the R2 upload step.

## Left after the freeze

- PR/merge, then the live sequence of runbook section 12 (each gate an owner go).
- Canary gates (spec 7.6): frosted glass on a physical phone; oblique pervaz/hole gap.

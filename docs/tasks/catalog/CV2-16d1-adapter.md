# CV2-16d1 adapter — the descriptor/adapter step for the live wave of the 8 openings

Status: SPEC rev 2, 2026-11-08 (rev 1 got REVISE FIRST: the architect measured the real GLBs; section 10 lists what changed). Spec only: no code, no database, no server, no R2, no push.
Base: `origin/main` (16d0a/b/c and 16d1-lite are on it). Owner decisions 2026-11-08: the 8 products publish ACTIVE; prices are ours (proposed in section 4, owner confirms).
Inputs: `CV2-16d0-openings-rebase.md` §2.1, §2.6, §4.1 (implementation notes), §4.2; `CV2-16d0-validation.md` ("Open before any live wave"); `CV2-05h-ops-runbook.md`; `CV2-16c1-spot-product.md` §4, §7; `CV2-04g-recessed-ceiling-spot.md` §10.3.

## 0. What is already there and what is missing

There on main (verified by reading `origin/main`):
- `packages/catalog-manifest/data/selection-r2-sources/fixture-sources-openings.json` (8 rows, raw sha pinned as `OPENING_FIXTURE_SOURCES_SHA256` in `fixture-policy.ts`), `OPENING_FIXTURE_SET`, `validateOpeningFixtureRows` (called by **no production code**, tests only).
- `opening.ts` (`openingBlockViolations`, `openingSpecOf`), `OpeningBlockSchema` (`schema.ts:256`: `type`, `operation`, `nominal`, `glazed`, `glassMeshes`, `materialNames`), the gate block (`gate.ts:288`, `:412`), the spec writer in `apply.ts` `insertRecord` (`:541`, columns `product_id, opening_type, operation` only), rollback handling of `product_opening_specs` (`rollback.ts:59`, `:236`).
- 16d0a columns on `product_opening_specs` (`clear_width`, `clear_height`, `sill_height`, `slide_depth`, `stack_hint`; migration `20261107140000`, CHECKs `opening_spec_ranges`, `opening_spec_door_sill`, `opening_spec_sliding_only`, `opening_spec_stack_hint`), engine `effectiveFit`, picker.

Missing (this spec): (1) a loader that turns openings file + GLBs into `renoda-fixture` records with the `opening` block; (2) `validateOpeningFixtureRows` enforced in that path; (3) regenerated GLBs (the originals fail the gate: section 1) and `kapi`/`pencere` price defaults (neither leaf is in `seed-import-defaults.json`'s 88 leaves nor in the CV2-16 overlay, so `seedProductDefaults` throws `defaults_category_missing` and `verifySeedInputs` fails `defaults_category_missing`); (4) writing the 16d0a columns; (5) a hidden-first apply with a one-product canary; (6) the live runbook.

## 1. Where the GLBs are and what they really contain

Mac copy (no room renders): `~/catalog-gen/cv216-16d1/` holds the 8 `<name>.glb`, 8 `<name>-studio.png`, `manifest.jsonl`, `manifest-fix.jsonl`. The `-room.png` files exist only on ai-server at `~/seed-fixtures/out/<name>-room.png` (owner scp needed). Measurement scripts: `m.mjs`, `p.mjs` in the session scratchpad (not in the repo).

Measured by the architect (the inputs are NOT as the openings file or `manifest.jsonl` declare; all 8 fail `primary_dimensions_mismatch`):
- Every GLB is one mesh `Cube`; glass is a separate primitive with material `Glass`. **Glazed models (4):** `door-glazed-white-900x2100`, `window-pvc-balcony-900x2200`, `window-pvc-double-1200x1300`, `window-pvc-single-600x1300`. The other four doors have no glass.
- Doors (5): 0.98 x 2.17 x 0.181 (leaf +-0.062, handle reaches z -0.065..+0.116); declared 1.04 x 2.17 x 0.13.
- Balcony: 0.90 x 2.20 x 0.106; declared 1.00 x 2.20 x 0.25.
- Single/double windows: 0.70 / 1.30 x 1.30 x 0.27. Origin sits at the OUTER face (z from 0), and the Marble sill reaches z +0.265, which fails the z gate (+0.175 incl. 5 mm epsilon).
- Wall centre convention: z = 0 is the wall centre (T = 0.1); gate window is [-0.205, +0.175].

Consequence: the existing GLBs cannot be imported as they are, and the openings file's `declaredDimensions` are wrong. Section 2.0 regenerates, section 2.1 re-derives sizes from measurement.

## 2. The loader (new)

### 2.0 Regenerate the GLBs (ai-server, deterministic post-process)

New file `tools/catalog-cv216/blender/fix_openings.py` (+ `params-16d1.json`, + `test_fix_openings.py` runnable without `bpy` for the pure table/hash checks), run in the pinned image `renoda/blender:4.2.3` (digest as `OBJECT_GENERATOR_IMAGE_DIGEST`, `object-import.ts:90`) on ai-server, in the owner's SSH pane. Pattern: CV2-04g / `gen_light.py` receipts (`ObjectReceiptSchema`): per asset a `receipt.json` with `{assetId, inputGlbSha256, outputGlbSha256, scriptSha256, paramsSha256, image, imageDigest, blender, transform}`; `receiptSha256 = sha256(stableJson(receipt))`. The script refuses an input whose sha256 differs from `params-16d1.json` (`input_sha_mismatch`), so it can only transform the 8 reviewed files. Output goes to a new directory `~/seed-fixtures/out-16d1/`; the originals are never overwritten.

Transform per class (deterministic; no randomness; node/material names kept, glass stays material `Glass`):
- **Doors (5):** geometry untouched. The script only measures and asserts bottom at y = 0, x-centre within 5 mm of 0, z inside [-0.205, +0.175]; output is byte-for-byte a re-export only if Blender re-export is needed for the glTF normalisation, otherwise the input is copied and the receipt records `transform: "none"` (decide at implementation; sha of the output is what is pinned either way).
- **Windows (2) and balcony (1):** (a) translate the whole mesh by z = -0.05 (outer face -> wall centre; value read from the params table, asserted against the measured input min z = 0 +- 1 mm for the two windows; for the balcony the script prints the measured z range first and the table value is set from it, not guessed); (b) keep x centred and y min = 0 (bottom-centre on the sill line); (c) **trim the Marble sill** (the inward part of the sill primitive) so its max z <= +0.165 (inward reach `WINDOW_SILL_INWARD_REACH = 0.12` + T/2 = 0.17, minus a 5 mm margin). Trimming = bisect the sill box at that z in object space and delete the far part (no new vertices outside the original hull); everything else is unchanged. Gate constants (`OPENING_OUTER_REACH`, `OPENING_FRAME_DEPTH`, `WINDOW_SILL_INWARD_REACH`) are NOT widened.
- Post-conditions asserted by the script and re-asserted by the Mac loader from the output GLB: one mesh, glass primitive material named `Glass` on the 4 glazed models and absent on the 4 others, bounds inside the gate window.

Images: **re-render studio and room with the same Blender run** (not reuse). Reason: the studio PNG on the Mac and the room PNG on the server were rendered from the old geometry and origin; the sill trim and shift are small but the room render places the model in a wall context where a shifted origin and a shortened sill are visible, and reusing them would make the listing images disagree with the pinned GLB. Cost is one more render of 16 PNGs (the generator already renders them); the receipt records the image shas. Converted to WebP by the existing importer path.

Run order (server): `fix_openings.py --check-params` (no bpy) -> run -> `sha256sum` manifest -> owner scp of `out-16d1/` back to `~/catalog-gen/cv216-16d1-fixed/` on the Mac.

### 2.1 Loader files
- `apps/worker/src/catalog/opening-descriptors.ts` (+ test): `convertOpeningFixtures(openingsBytes, fixedGlbs, handoff, roles)` modelled on `convertFixtures` (`descriptors.ts:289`), openings only:
  1. `sha256(openingsBytes) === OPENING_FIXTURE_SOURCES_SHA256` else `opening_sources_pin_mismatch`; strict parse.
  2. **`validateOpeningFixtureRows(rows)`** called here first (`opening_fixture_selection_mismatch`). Not re-implemented. Mutation tests: dropped/extra/changed row, `exclusion`, wrong kind.
  3. Kind to category via new `OPENING_KIND_CATEGORY = { door: 'kapi', window: 'pencere' }`; role row must be `opening` with `renoda-fixture: opening-bottom-centre` else `fixture_opening_role_mismatch`. Balcony arrives as `kind: door`, `originalKind: window` kept as source metadata.
  4. `mount = wall`, `anchorType = WALL`; vendor `renoda-studyo`.
  5. **Outer dimensions come from the measured bounds of the regenerated GLBs** (not from the file's `declaredDimensions`, which are wrong). The opening outer size must equal the model bounds: `record.dimensions` = bounds extents (width x height x depth), and the scale basis (`generator_params` evidence) is rebuilt from them with provenance "fix_openings.py measured bounds (receipt <sha>)". This closes the ~3 cm-per-side gap (doors: file said 1.04, model is 0.98; the 50-A fit resizes the opening to the product, so a wrong outer size would leave a visible gap or clip). The openings file is **re-pinned**: `declaredDimensions` rewritten to the measured values, `OPENING_FIXTURE_SOURCES_SHA256` and `OPENING_FIXTURE_SET` (nominal unchanged: 0.9 x 2.1 doors, 0.9 x 2.2 balcony, 1.2 x 1.3, 0.6 x 1.3) updated in the same commit, test recomputes the sha. Nominal vs outer must still pass `opening_nominal_invalid` (nominal <= outer + 5 mm, outer - nominal <= 0.20): doors 0.90 vs 0.98 ok; balcony 0.90 vs 0.90 ok; single 0.60 vs 0.70 ok; double 1.20 vs 1.30 ok. If measured outer < nominal by more than 5 mm the nominal in the name is wrong and the row fails (Q2).
- `apps/worker/src/catalog/inspect-core.ts`: `AssetFacts` gains `materialNames: string[]` and `glassPrimitiveCount`/`primitiveMaterialNames` (per primitive material name, sorted, deduped) - measured from the GLB, never from the file. Strict schema, consumers and tests updated.
- `apps/worker/src/catalog/opening-record.ts` (pure, tested) `buildOpeningBlock(row, facts, bounds)`:
  - `type`, `operation`, `nominal` as before.
  - **Glass contract (gate change by review):** the gate currently requires mesh names starting `Glass` (`opening.ts:96`); the real GLBs have one mesh `Cube` and glass is a primitive with material `Glass`. The contract becomes: `glassMeshes` is the sorted list of **material names of glass primitives**, a glass primitive being one whose material name starts with `Glass` (case-sensitive, matching web `glassMaterial.ts`). `opening_glass_name` therefore tests material names; field name `glassMeshes` is kept for schema stability (documented in `schema.ts`; renaming is a separate change). `glazed` = at least one such primitive; expected per `OPENING_FIXTURE_SET` (new field `glazed`): true for the 4 models listed in section 1, false for the other 4, else `opening_glass_expectation`. `materialNames` = all material names (>= 1).
  - z extents: gate measures `record.primary.bounds` (z = 0 wall centre) against [-0.205, +0.175] (`OPENING_OUTER_REACH` 0.15 unchanged, now confirmed by measurement of the regenerated files: they must pass without widening). Freeze report prints min/max z, x-centre, y-min per record.
  - Origin receipt: role row rule `opening-bottom-centre`; no `originPolicy` on the record (gate fails `opening_origin_rule` otherwise). The evidence is the `fix_openings.py` receipt (`receiptSha256`, input sha, output sha) plus measured bounds, stored in the record's `modifications[]` (`{kind: 'reorigin_trim', receipt, note}`) and in the freeze report, whose sha is pinned.
- Names/descriptions Turkish from `params` and `nominal`, no brands (`hasBrandToken`), nominal in the name (e.g. "Beyaz Lake 2 Panel Oda Kapısı 90x210").
- CLI: `apps/worker/src/catalog/cli.ts` mode `convert-openings` (offline, Mac or ai-server): input fixed GLBs + images + receipts, output `out/openings/{descriptors.jsonl, openings-manifest.json, openings-freeze-report.json}`.

### 2.2 How the records reach the importer: seed-delta with its own verifier

Decision (orchestrator): **seed-delta with its own verifier and pins; no edit to any shared pin** (`SEED_IMPORT_PINS`, `seed-import-defaults*.json`, `fixture-sources.json`, `category-roles*.json` stay byte-identical). New `packages/catalog-manifest/src/opening-delta.ts` exports `verifyOpeningDelta(bytes, OPENING_DELTA_PINS)` which composes the reusable pure parts (strict parse, `evaluateGate` over the 8 records with the pinned roles, `seedIds`, `planIdentity`, licence/image checks, `openingSpecOf`) instead of calling `verifySeedInputs` with injected pins; it does not require a base-selection chain, a 266-sized selection, `registry` ABO members, ABO-only registry checks or `defaults.vendors.length(2)` (that risk is dropped: the delta names vendor `renoda-studyo` itself, created by the existing `createImporterVendor` path only if absent; it exists on live from the seed). Identity: familyKey `renoda-fixture:family:<sha256(modelId)[:32]>` (formula check as `verifySeedInputs`), productKey = `planIdentity(record).productKey` (do not hand-build it).
The plan/apply/upload/report/rollback functions are the existing seed ones (`planSeedImport`, `apply.ts`, `upload.ts`, `report.ts`, `rollback.ts`) fed the delta's verified input; the batch kind stays `SEED` (rollback accepts only `SEED`, 16d0 §4 / CV2-04 §7.4) and `selection_sha256` identifies the wave.

**Spike (half a day, before any other code), exit criterion.** Done = a unit test builds the delta from synthetic GLBs for the 8 rows, `verifyOpeningDelta` -> `planSeedImport` -> 8 CREATE -> `insertRecord` in the scratch DB inserts products, 8 spec rows with the columns, assets, images, source rows; a second plan is 8 NOOP; `rollback --batch` removes all; with **zero** edits to shared pins and `verifySeedInputs` untouched. If this cannot be reached without editing a shared pin or `verifySeedInputs`, the spike fails and we fall back to the object path.
**Fallback (object path):** extend `--kind object` (`object.ts`, `object-import.ts`) with a wall/opening variant (chunks, `--after-canary`, `--wave` rollback for free). It is coupled to `gen_light.py` receipts (`ObjectReceiptSchema` is reusable for `fix_openings.py`), `setId` literal and source list, and needs one **additive CHECK migration**: `catalog_source_products`/`catalog_source_models` source CHECK accepting the opening source key, with `--|` inverse and `lock_timeout`, rehearsed on the restored copy. Only then.

### 2.3 Prices (delta defaults)
- New `packages/catalog-manifest/data/seed-import-defaults-openings.json` (canonical JSON, own pin in `OPENING_DELTA_PINS`): `leaves.kapi = {fixtureType: NONE, priceUnit: PIECE, priceTry: {min: 4000, max: 12000}}`, `leaves.pencere = {..., min: 3000, max: 9000}`, and **`productPrices` keyed by modelId (the file `name`, e.g. `door-flat-oak-900x2100`)**, not by product key (product keys are derived: `renoda-fixture:family:<sha256(modelId)[:32]>`). The delta looks the price up by `record.modelId`, requires it inside the leaf band and a multiple of 50, refuses a missing or extra key (`opening_price_missing` / `opening_price_unknown`).
- Prices as section 4 (accepted). Unit PIECE (`openingLinePrice`, 16d0 §2.6).

### 2.4 Pinned wave identity
`OPENING_DELTA_PINS = { openingsSourcesSha256 (re-pinned), defaultsSha256, selectionSha256, manifestSha256, freezeReportSha256, fixReceiptsSha256 }` plus the object hashes: **8 primary GLBs, 8 mobile GLBs (derived on the Mac by `buildMobileDerivative` and frozen there, not derived on the server), 16 images (8 studio + 8 room, WebP)** = 32 objects. Each is pinned by sha256 and byte size; keys by sha as the seed uploader does. Total upload size is estimated at more than 15 MB (renders dominate) and must be read from the freeze report, not assumed; the runbook prints it before `upload`.

## 3. Spec writer: the 16d0a columns

Data source: the opening block, extended (additive, optional, strict):
- `OpeningBlockSchema` gains `sillHeight?: number >= 0`, `slideDepth?: number in (0, 0.30]`, `stackHint?: 'LEFT' | 'RIGHT'`. Clear width/height are **`nominal.width/height`** (no second field, one source of truth).
- `openingBlockViolations` gains: `opening_sill_invalid` (DOOR with `sillHeight` not 0/undefined), `opening_slide_only` (`slideDepth`/`stackHint` with `operation != SLIDING`), `opening_sliding_incomplete` (SLIDING without `slideDepth`; none of the 8 are sliding, so this is future-proofing and costs one line). `clear <= outer` is already `opening_nominal_invalid`.
- `openingSpecOf` returns `{openingType, operation, clearWidth, clearHeight, sillHeight|null, slideDepth|null, stackHint|null}`; `apply.ts` `insertRecord` writes them; the column list `'product_opening_specs:seed'` (`apply.ts:238`) becomes `['product_id','opening_type','operation','clear_width','clear_height','sill_height','slide_depth','stack_hint']`. The DB CHECKs are the second line of defence (a violating row aborts the whole transaction).
- Values for the 8: `clear_width/height` = nominal (0.9 x 2.1 five doors, 0.9 x 2.2 balcony, 1.2 x 1.3, 0.6 x 1.3); `sill_height`: **0** for the five doors and the balcony door, **0.90** for both windows (16d0 §2.1 table: "window 0.9"; matches the 1.3 m high windows under a 2.6 m storey, see Q4); `slide_depth` and `stack_hint` NULL (no SLIDING product).
- What changes now that 16d0a/b/c are live (16d1-lite assumed they were not):
  1. 16d1-lite wrote only type + operation and said "show the nominal in the name until 16d0a lands": the columns now exist, so the card/picker shows `clear_*` and the fit tier is computed from `sill_height`; a window with NULL sill would silently fall back to the engine default, so the loader never writes NULL sill for a window.
  2. `effectiveFit`, `OPENING_PRODUCT_AS_ITEM` and the atomic pick endpoint are live: the 8 products are the only opening-spec products on live (G2 count: 0 rows), so the picker will show exactly 8 cards; anything wrong in the data is visible to users at once. Hence the hidden-first apply (section 5).
  3. The migration-chain / `chain-head.sql` fixtures already include the columns; the importer scratch test (`opening-db.test.ts`) must be extended to insert with the columns and to prove the CHECKs fire (door sill 0.3 refused, non-sliding `slide_depth` refused).
  4. No migration, no API/OpenAPI change, no web change in this step.
  5. A product with a spec row is refused as a free `PlacedItem` for new refs (`OPENING_PRODUCT_AS_ITEM`): a smoke step in the runbook tries to place one by the old path and expects the 422.

## 4. Proposed prices (TRY, per piece, incl. frame; for the owner to confirm)

Bands: kapi 4,000-12,000; pencere 3,000-9,000. All multiples of 50.

| Product (productKey `renoda-fixture:<name>`) | Price | One-line rationale |
|---|---:|---|
| door-flat-oak-900x2100 | 5,500 | Flat laminate (melamine) oak-look door with frame: entry of the range, the common builder-grade interior door set. |
| door-flat-anthracite-900x2100 | 5,750 | Same flat laminate construction; modern dark finish carries a small premium over oak. |
| door-panel2-white-900x2100 | 8,000 | White lacquer 2-panel (profiled) door with frame: lacquered, milled panels cost clearly more than flat laminate. |
| door-panel6-white-900x2100 | 9,500 | White lacquer 6-panel (classic) door with frame: most milling and lacquer work, top of the standard interior range. |
| door-glazed-white-900x2100 | 9,000 | White lacquer door with a glass insert and frame: lacquer plus glass and glazing beads. |
| window-pvc-balcony-900x2200 | 8,500 | PVC balcony door with double glazing, 0.9 x 2.2 m, threshold and hardware: the biggest PVC unit in the set. |
| window-pvc-double-1200x1300 | 6,500 | 2-leaf PVC window 1.2 x 1.3 m, double glazing, standard profile: mid-size, mid-band. |
| window-pvc-single-600x1300 | 3,500 | Small 1-leaf PVC window 0.6 x 1.3 m: smallest unit, bottom of the window band. |

Sanity: sums to 54,250 TRY for one of each. Prices are "tahmini" like the rest of the seed (indicative); they enter design totals and vendor inquiry lines (`opening:<id>`), so they are user-visible. These are proposals, not market data checked against current vendor price lists (Q3).

## 5. DRAFT batch, canary, ACTIVE flip

Statuses: `ProductStatus` has `DRAFT | ACTIVE | INACTIVE | DELETED`; tooling flips only `ACTIVE <-> INACTIVE` (`rollback.ts:677-683`); public lists show ACTIVE only. "Draft" = **INACTIVE** (accepted).
- `ApplyInput` gains `initialStatus: 'ACTIVE' | 'INACTIVE'` (default `ACTIVE`: the live seed and all existing tests unchanged) and `only?: string[]` (explicit **modelIds**; only those CREATE rows are applied, the rest stay planned). `insertRecord` writes `status: input.initialStatus`.
- CLI (seed delta only; plain `--kind seed` keeps refusing `--wave`/`--max-chunks`): `apply --delta openings --hidden --only door-flat-oak-900x2100,window-pvc-double-1200x1300`, then `apply --delta openings --hidden --after-canary BATCHID` (verifies the canary batch is APPLIED with exactly those 2 products, then creates the other 6). **The plan sha is recomputed after the canary** (the plan now shows 2 NOOP + 6 CREATE) and the second apply takes that new sha; the canary's own sha is not reused. `reactivate|deactivate|rollback --delta openings --batch ID`. Same ack discipline through `infra/catalog-import.sh` (`--plan-sha256`, `--ack`, `--yes`).
- **Canary = 2 products by explicit key: one door (`door-flat-oak-900x2100`) and one window (`window-pvc-double-1200x1300`)** (balcony is a DOOR-type product, so the double window is the window canary; the balcony and glazed models follow in batch 2). Canary batch stays INACTIVE through the DB verification (section 6.6), then `reactivate --batch <canary>`; owner checks in a real editor session (desktop + phone): picker shows both cards with nominal size, pick on a wall opening resizes it to the outer size, window sits at sill 0.90 and its sill does not protrude inward past 0.12 m, glass transparent, price in cost sheet, and a legacy `mera-form` door still places as a plain item (smoke 6.8).
- Then batch 2 (6 products, hidden), verification again, `reactivate --batch <batch2>` = **the ACTIVE flip** for the remaining 6 (owner: all 8 end ACTIVE).

## 6. Live runbook

Each gate is an owner go. No live write without a backup. Code reaches live only via PR merged to `main` + `infra/deploy.sh origin/main`. ai-server steps run in the owner's SSH pane (no sudo, encrypted container and `~/renoda-veri` never touched). No migration (primary path), so there is no schema step.

1. **Regenerate (ai-server)** section 2.0, scp `out-16d1/` to the Mac. **Freeze (Mac)**: `convert-openings`, mobile derivation, WebP images, freeze report (z extents, dims, sha table, total upload bytes). Owner reviews the 8 studio + 8 room renders (photo review gate). Commit data + pins.
2. **PR + independent reviews** (architect, code, API, security) then merge, then `infra/deploy.sh origin/main` (owner go for push/PR/deploy). Rows: `CV2-16d1-validation.md` collects evidence.
3. **G-D1 backup** (CV2-05h §1.3) -> restore into `keyif_restore_rehearsal` (§1.4). **The backup and the restore rehearsal come before any R2 upload.**
4. **Rehearsal on the restored copy** (`--rehearsal` profile, add the delta to `REHEARSAL_KINDS`: plan, apply, report, deactivate, reactivate, rollback, snapshot): plan 8 CREATE; apply canary `--only` (2 hidden); queries 6.6; reactivate; deactivate; rollback canary (nothing left); apply canary again, `--after-canary` rest; re-plan = 8 NOOP; rollback all. Uses the R2 objects only through the scratch bucket/MinIO; no live R2.
5. **G-R1 R2 upload** (after 3 and 4 passed): 32 hash-pinned objects, > 15 MB total (printed from the freeze report first). Resumable; an equal object is skipped, a different one is `object_exists_different` = STOP. Public HEAD preflight of the first key before apply (`apply.ts:343`). Verification after upload: every plan key HEAD 200, Content-Length = pinned bytes, and a sample (all 8 primary GLBs) re-hashed through the public URL equals the pin.
6. **Verification SQL** (read only; run after the canary and after batch 2; `$B` = batch id; counts are cumulative deltas against the pre-run snapshot saved with `snapshot`):
```sql
-- A. products of the batch (2 after canary, 8 after batch 2)
SELECT p.slug, p.status, p.kind, p.anchor_type, p.fixture_type, p.price, p.currency,
       p.width, p.height, p.depth, c.slug AS category, v.slug AS vendor
FROM catalog_source_models m
JOIN products p ON p.id = m.product_id
JOIN categories c ON c.id = p.category_id
JOIN vendor_profiles vp ON vp.id = p.vendor_id
JOIN catalog_import_vendors v ON v.vendor_profile_id = vp.id
WHERE m.batch_id = :'B' ORDER BY p.slug;
-- expect: kind OBJECT, anchor_type WALL, fixture_type NONE, currency TRY, category kapi/pencere, vendor renoda-studyo,
--         status INACTIVE until reactivate, prices = section 4, width/height/depth = measured bounds of the regenerated GLB (1 mm)
-- B. spec rows with the 16d0a columns
SELECT p.slug, s.opening_type, s.operation, s.clear_width, s.clear_height, s.sill_height, s.slide_depth, s.stack_hint
FROM product_opening_specs s JOIN products p ON p.id = s.product_id
JOIN catalog_source_models m ON m.product_id = p.id WHERE m.batch_id = :'B' ORDER BY p.slug;
-- expect: DOOR+SINGLE_LEAF for the 5 doors and the balcony, WINDOW SINGLE_LEAF/DOUBLE_LEAF for the 2 windows;
--         clear = nominal; sill 0 doors/balcony, 0.9 windows; slide_depth and stack_hint NULL
SELECT count(*) FROM product_opening_specs;                 -- 2 after canary, 8 after batch 2 (live before: 0)
-- C. artifacts per product: key, url, bounds, sha
SELECT p.slug, a.raw_object_key, a.glb_object_key, a.glb_url, a.mobile_glb_url, a.triangle_count, a.file_size,
       a.bounds_width, a.bounds_height, a.bounds_depth, m.record_sha256, m.licence_id, m.attribution
FROM assets_3d a JOIN products p ON p.id = a.product_id
JOIN catalog_source_models m ON m.product_id = p.id WHERE m.batch_id = :'B' ORDER BY p.slug;
-- expect: raw_object_key = glb_object_key = the pinned primary key (sha-named); file_size = pinned bytes;
--         bounds = freeze report; record_sha256 = the delta manifest's record sha (compare with report output); CC0-1.0
SELECT p.slug, count(*) FROM product_images i JOIN products p ON p.id = i.product_id
JOIN catalog_source_models m ON m.product_id = p.id WHERE m.batch_id = :'B' GROUP BY p.slug HAVING count(*) <> 2;  -- expect 0 rows
-- D. row deltas (compare snapshot before/after batch 2 = +8 / +8 / +8 / +16 / +8)
SELECT (SELECT count(*) FROM products)                       AS products,        -- +8
       (SELECT count(*) FROM product_opening_specs)           AS specs,           -- +8
       (SELECT count(*) FROM assets_3d)                       AS assets,          -- +8
       (SELECT count(*) FROM product_images)                  AS images,          -- +16
       (SELECT count(*) FROM catalog_source_models)           AS source_models,   -- +8
       (SELECT count(*) FROM catalog_source_products)         AS source_products, -- +8
       (SELECT count(*) FROM catalog_source_images)           AS source_images;   -- +16
-- E. nothing else touched
SELECT count(*) FROM products WHERE status='ACTIVE';          -- unchanged while hidden; +2 after canary reactivate; +8 total after flip
SELECT count(*) FROM catalog_import_batches WHERE kind='SEED'; -- +1 per apply (canary, batch 2)
```
   Table and column names above follow the schema read on `origin/main`; the implementation PR confirms each name against `schema.prisma` and the report mode before the runbook is frozen. Artifact asserts outside SQL: R2 HEAD + sha per key (step 5), `record_sha256` equals the report, public `GET /products?category=kapi|pencere` lists exactly the ACTIVE ones, `GET /products/batch?ids=` returns the `opening` block with the five fields.
7. **Canary** (section 5), owner editor check, **batch 2 + ACTIVE flip**.
8. **Smoke: legacy doors unaffected.** After the flip, place a legacy `mera-form` door/window (no opening spec) as a plain `PlacedItem` through the editor and via API: it must still be accepted (the `OPENING_PRODUCT_AS_ITEM` rule applies only to products with a spec); and an attempt to place one of the 8 as a free item is refused 422 `OPENING_PRODUCT_AS_ITEM`.
9. **Rollback.**
   - Before reactivate (INACTIVE): `rollback --batch ID` deletes spec, images, assets, source rows, products in the existing model order; R2 objects stay (exact key list in CV2-05h §6.3 if the owner wants them removed).
   - After ACTIVE with no design referencing them: `deactivate` (kill switch: they vanish from the picker, saved designs keep resolving), then `rollback`.
   - After ACTIVE **and referenced by designs** (an opening finish `productId` in a saved scene): `rollback` refuses and retains that product (`scenesReferencing` check, exit 3) because deleting it would orphan the finish; the state to leave it in is `deactivate` (INACTIVE, still resolves) - the product is then retained-but-hidden, and removing it later needs an owner-approved scene rewrite (04f T2-style), never a silent delete. For this reason the rollback and `deactivate` rehearsal in step 4 and the canary acceptance (before the 6 others) matter: a design only references the canary after the owner's own test, which is deleted or kept knowingly.
   - Last resort: CV2-05h §6.2 restore from the step-3 dump (restore first, swap after). No schema change to undo.

## 7. Tests

`packages/catalog-manifest`: `opening-delta.test.ts` (pins recompute incl. re-pinned openings file; `validateOpeningFixtureRows` enforced by the loader with mutations; `productPrices` keyed by modelId: in band, multiples of 50, missing/extra refused; zero shared-pin edits asserted by comparing the shas of `seed-import-defaults.json`, `seed-import-defaults-cv216.json`, `fixture-sources.json`, `category-roles.json` to their existing pins); `opening.test.ts` (glass-by-material contract: material `Glass` and `GlassFrosted` ok, `glass` (lower case) refused, DOOR sill != 0, SLIDING-only fields, `clear <= outer`, z outside [-0.205, 0.175] -> `opening_z_extent`; glazed expectation per name); gate fixtures for origin rule/`originPolicy`.
`apps/worker`: `opening-descriptors.test.ts`/`opening-record.test.ts` with synthetic GLBs (glTF-Transform: one mesh `Cube` with a `Glass` primitive; without glass; origin at outer face -> z fail; sill reaching +0.265 -> fail; trimmed -> ok); inspector returns primitive material names; `fix_openings` pure checks via `tools/catalog-cv216/blender/test_fix_openings.py` (params table, input sha refusal, trim arithmetic); `opening-db.test.ts` on a scratch DB (canary `--only` of 2 hidden, `--after-canary` with a recomputed plan sha, reactivate, 8 NOOP, door sill / non-sliding `slide_depth` CHECK refusals, rollback leaves nothing, referenced product retained, `cam-bolme` no spec); `wrapper.test.ts`/CLI flags; plain `--kind seed` still refuses `--wave`/`--max-chunks`.
API e2e (3101, Redis 6, not `keyif_catalog_e2e`): list, batch `opening` fields, `OPENING_PRODUCT_AS_ITEM` 422 for the 8, a spec-less door accepted as item. Playwright (web 5274 -> 3101, desktop + phone): picker, pick, fit, sill 0.90 window, glass transparency, price line.

## 8. Exact files to change

New: `tools/catalog-cv216/blender/fix_openings.py`, `params-16d1.json`, `test_fix_openings.py`; `apps/worker/src/catalog/opening-descriptors.ts`, `opening-record.ts` (+ tests); `packages/catalog-manifest/src/opening-delta.ts` (+ test); `data/seed-import-defaults-openings.json`; `data/selection-r3-openings.json` or the delta's own selection file; frozen delta manifest/report data and its embedded-bytes module (pattern of `generate-seed-data.mjs`); `docs/tasks/catalog/CV2-16d1-validation.md`.
Changed: `packages/catalog-manifest/data/selection-r2-sources/fixture-sources-openings.json` (measured `declaredDimensions`; new sha), `src/fixture-policy.ts` (`OPENING_FIXTURE_SOURCES_SHA256`, `OPENING_FIXTURE_SET` gains `glazed`, `OPENING_KIND_CATEGORY`), `src/schema.ts` (optional `sillHeight`, `slideDepth`, `stackHint`; comment that `glassMeshes` holds glass material names), `src/opening.ts` (glass-by-material contract, sill/slide rules, `openingSpecOf` columns), `src/index.ts`; `apps/worker/src/catalog/inspect-core.ts` (+ schema/tests), `catalog/cli.ts` (`convert-openings`); `apps/worker/src/catalog-import/apply.ts` (`initialStatus`, `only`, spec columns), `cli.ts` (`--delta openings`, `--hidden`, `--only`, `--after-canary`), `profile.ts`/`REHEARSAL_KINDS`, `rollback.ts` only if `--batch` binding for SEED needs it; `infra/catalog-import.sh` (+ `wrapper.test.ts`); `docs/tasks/catalog/CV2-05h-ops-runbook.md` (new section), `CV2-16d0-openings-rebase.md` §4.1 notes.
Untouched: all shared pinned data files listed in 2.2, migrations (primary path), API, web, mobile, `docs/tasks/catalog/assets/`, `CV2-03-assets-handoff.md`.

## 9. Open questions

1. Spike outcome (2.2): does the delta verifier reach the exit criterion without editing a shared pin? If not, object path + additive CHECK migration.
2. Measured outer vs nominal: if a regenerated model's measured outer is below its nominal by more than 5 mm, rename the product (e.g. 88 instead of 90) or regenerate; the balcony (0.90 outer vs 0.90 nominal) has zero frame allowance, confirm that is acceptable for the 50-A fit.
3. Balcony z range after the shift is not known (only depth 0.106 and a declared origin); `fix_openings.py` prints it first and the table value is set from that print.
4. Door handle reaches z +0.116 (inside 0.175) and -0.065; fine. Doors are not transformed unless Blender re-export is needed for glTF normalisation: decide at implementation, pins follow the output sha.
5. Renaming the schema field `glassMeshes` to a material-based name is deferred (documented instead).
6. Bytes: the > 15 MB upload is a pin-time number from the freeze report; if renders are heavier than expected, re-encode WebP quality (reviewed) before freeze, not after.
7. Licence text "CC0 1.0 (generated by Renoda, no third-party assets)" used verbatim; the receipt adds the post-process step as `modifications[]`.
8. Legacy `mera-form` kapi/pencere stay visible until 04f T1; the picker lists spec products only.

## 10. What changed in rev 2 (against rev 1)

GLB location and real content (section 1, measured, all 8 failed the gate); new 2.0 regeneration via hash-pinned `fix_openings.py` with receipts and re-rendered images; glass contract by material name; outer dims and scale basis from measured bounds and the openings file re-pinned; pins cover 8 + 8 + 16; seed-delta with its own verifier, spike exit criterion, object path + additive CHECK migration as fallback; prices keyed by modelId; vendor `renoda-studyo` and the `.length(2)` risk removed; canary of 2 products by explicit key with a recomputed plan sha; runbook reordered (backup/restore before R2), SQL written out, artifact asserts and row deltas, rollback of a referenced ACTIVE batch, legacy-door smoke; sill 0.90 and INACTIVE-first confirmed.

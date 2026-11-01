# CV2-05f3: bulk importer for the wave-1 ABO anchors (`BULK_ABO`)

Status: spec rev 2 (2026-10-30): architect review APPROVE WITH CHANGES folded in (B1-B11); owner answers and technical decisions recorded in section 9. Parent: `CV2-05f-bulk-abo-pipeline.md` §4.4, §5, §6 (row "05f3"), architect review `CV2-05f-architect-review.md`;
run log `CV2-05f2-server-run.md` (bundle-v3, S6 dry run, "Correction after review"); wave 2: `CV2-05v-2-6-wave2-spec.md` (§3, §7, §9, AS-1) and its 6a/6c
validations; seed importer: `CV2-05b-seed-import-plan.md`, `CV2-05h-ops-runbook.md`; live placement prerequisite: `CV2-05f3a-live-placement-roles.md`. ClickUp z8tj1hpghp.

## 1. Goal

Import the **wave-1 anchors** of the bulk ABO run (one product per family with at least one admitted model and no seeded anchor; **4,306** by the
bundle-v3 preview rule, the exact number comes from the frozen r4) as ordinary OBJECT products of the existing vendor **"Renoda Açık Katalog"**
(`renoda-acik-katalog`), with their GLB, mobile GLB and photos in R2, provenance rows that wave 2 (`--kind attach`) can bind siblings to, and the same
safety properties as the live seed import (pinned inputs, plan sha + `--ack`, create-only, NOOP rerun, rollback, kill switch), at about 16x the seed's size
(~10-12 GB, ~17-26k objects, versus 267 products / 1,068 objects).

## 2. Non-goals

- Wave 2 (siblings as variants, `FAMILY_ATTACH`, 05f3b / 05v-6c): only its inputs are touched (section 5.0).
- No `product_families`, `product_family_members` or `catalog_source_families` row in wave 1: a family row exists only for sets of two or more products and is
  created by the first attach (`schema.prisma` `ProductFamily` doc comment; `20261030090000_catalog_family_provenance` §3). Wave 1 only **binds** each anchor in
  `catalog_source_products` + `catalog_source_models` under the r4 family `productKey`, which is what attach looks up.
- No change to the 267 live seed products, to `seed-v2-metadata.json`, `SEED_IMPORT_PINS` or the seed path of the CLI. The 19 seeded items of the later "live
  seed correction" and the kirlent default (FLOOR live) are a separate owner task.
- No new vendor, no price model change, no Turkish copy, no new API/web/mobile code (05f4 verifies; 05b2 attribution surface already exists).
- No live R2 delete (section 4.9, decided). No change to `catalog_import_batches_kind_check` (already `SEED, BULK_ABO, FAMILY_ATTACH, DEACTIVATE, REACTIVATE`,
  `20261030090000:11-13`; review N3 of `CV2-05v-6a-review.md`: do not re-issue it).
- The perde wall-art items, image recovery (05f5), the 459 quarantined additions.

## 3. Current code facts (origin/main 023a855)

**Importer.**
1. `--kind` accepts only `seed` and `attach` (`apps/worker/src/catalog-import/cli.ts:219-220`; wrapper `infra/catalog-import.sh:138` "--kind must be seed or
   attach"). There is **no `BULK_ABO` path**: `apply` always writes `kind: 'SEED'` (`apply.ts:263`) in **one** transaction for the whole plan
   (`apply.ts:176-205` `transaction`, advisory lock `hashtext('catalog-import')`, `lock_timeout 10s`, `statement_timeout 300s`). Rollback already admits
   `BULK_ABO` (`rollback.ts:17` `SEED_BATCH_KINDS = ['SEED','BULK_ABO']`, `:289`).
2. The seed planner is bound to the 267: `verifySeedInputs` checks the three S-run files against `SEED_IMPORT_PINS` (`seed-import.ts:353-361`), recomputes the
   gate with the **repository** role table and default (strict) options (`:404-413`), loads selection r3, rejects multi-model families
   (`multi_model_family_unsupported`, `:487-491`); the metadata schema fixes **exactly 2 images** (`seed-import.ts:152`, `:631`, `:672`); the committed
   metadata path has a 1.5 MB cap (`SEED_METADATA_MAX_BYTES`, `:933`); defaults allow exactly two vendors (`:142-152`).
3. `planSeedImport` (`seed-import.ts:1363-1476`): per record `category_unusable`, `plan_vendor_free_missing`, `placement_rule_missing`,
   `placement_anchor_not_allowed` (DB rule lists the anchor **or** the reviewed role table lists the mount, `:1398-1405`), `mobile_derivation_pending`, then
   NOOP/CONFLICT (`family_has_unseen_child`, `binding_inconsistent`, `source_revision_changed`, `id_taken`, `slug_taken`, `vendor_unbound`) or CREATE.
   Ids: `productKey = record.familyKey`, `modelKey = <source>:model:<id>` (`identity.ts:94-100`), `productId = uuid5(productKey)`,
   `assetId = uuid5(modelKey:asset:1)`, `imageId = uuid5(modelKey:image:<sha>)` (`seed-import.ts:180-189`); keys
   `products/<productId>/assets/<assetId>.glb|.mobile.glb`, `products/<productId>/images/<imageId>.<ext>` (`:232-240`).
4. `insertRecord` (`apply.ts:356-479`) writes `products` (ACTIVE), `assets_3d` (VALIDATED, current, height map), `catalog_source_products`,
   `catalog_source_models` (with `product_id`, 6a), `product_images` + `catalog_source_images` per image, then marks the product moderated
   (`:475`). Column sets are pinned in `INSERT_COLUMNS` (`apply.ts:51-140`).
5. Bundle reader: one `seed-export.tar`, caps `TOTAL_CAP` 2 GiB and `MEMBER_CAP` 20,000 (`bundle.ts:19-22`), streamed and hashed; producer
   `tools/catalog-cv2/export-cv2-05b.py` (267 records). Stage derives pending mobiles and height maps (`stage.ts`).
6. Upload: HEAD-classify every key **sequentially** (`upload.ts:46-52`), then PUT with `If-None-Match: *` (or `head-then-put`) at concurrency ≤ 8
   (`:139`), HEAD-verify every key again; never overwrites (`object_exists_different`), never deletes. `probe` writes `_probe/if-none-match`.
7. Attach (wave 2) already has the chunk machinery this spec reuses: approved plan with chunks of ≤ 500 products (`family-attach-types.ts:21`
   `CHUNK_MAX_PRODUCTS`), per-chunk re-plan under the lock with slice equality, HEAD preflight of the chunk's objects before BEGIN, canary chunk and
   `--after-canary`, halt latch (`attach.ts:9-14`, `:173-264`, `attach-latch.ts`).
8. Profiles: `e2e`, `local-catalog`, `live` only (`profile.ts:2`, `:44`); `live` = database `keyif` on host `postgres`, bucket `renoda-demo`,
   `https://assets.renoda.app`, `CATALOG_IMPORT_LIVE=1`, `--ack` = first 12 hex of `--plan-sha256` (`:56-80`).

**Bulk inputs.**
9. `BULK_REVIEWED_PINS` (`packages/catalog-manifest/src/a09-additions.ts:67-81`): policy v3 `974ce569...`, candidates-v3 `5264511d...`, sibling_of_seeded
   `3fc9c2ff...`, additions manifest (bundle-v3) `6a3f7b82...`, count 7,299, **`selectionR4BulkSha256: null`, `selectionR4FamiliesSha256: null`** (r4 not
   frozen), `familiesSha256` (amended families) `bb3419e5...`, `publicNameOverridesSha256` `6bd8f5ed...`, `categoryOverridesBulkSha256` `08c23558...`.
   `FAMILY_ATTACH_PINS` are all null (`family-attach-types.ts:92-101`).
10. The S6 dry run of bundle-v3 (run 1, selection r3) is admissible: 7,107 admitted / 477 blocked, all 6,840 accepted additions admitted, the 267 selected
    base records admitted, `category_override_unreviewed` 0; it ran with the **widened** role table (`--roles control/roles-widened.json`, raw sha
    `4adf8758...`), the amended `--families`, `--public-name-overrides` and `--category-overrides-bulk` (`CV2-05f2-server-run.md` "Round 2" and "Correction").
    Run 2 (selection r4) is the import authority (`CV2-05f-bulk-abo-pipeline.md` §4.4.4) and does not exist yet.
11. The gate output carries `categoryRolesSha256 = sha256(stableJson(roles))` (`gate.ts:551`). `verifyAttachInputs` recomputes the gate with the
    **embedded repository roles** (`family-attach-inputs.ts:243`, used at `:322-345`). Against a run-2 report produced with the widened table that recompute
    can never be byte-equal (`gate_recompute_mismatch`): **a latent defect of the attach path**, fixed in 05f3-0.
12. The report's `adapter.bulk` block (`a09-additions.ts` `bulkReportBlock`) names policy, manifest, completed, candidates and sibling shas. *(Amended 05f2d: at the time of
    the first run-1 report it did not name the amended families sha nor the public-name overrides sha; since 05f3-0b it writes `familiesSha256` and
    `publicNameOverridesSha256`, which is why the run-1 dry run is repeated as run 1b.)* `adapter.bulkCategoryOverrides` names the bulk list (`a09-adapter.ts:1060-1066`).
13. *(Amended 05f2d: `SelectionR4FamiliesSchema.derivation` is now `{ dryRunReportSha256, candidatesSha256, familiesSha256 }` (05f3-0c, `selection-r4.ts`); the text below is the finding that led to it.)* Before 05f3-0c the schema had **no families-file binding**. The r4
    draft (`cv2-05f-run-20261029/helpers/r4_draft.py.txt`) groups by the run-1 report's `familyKey`, which already reflects the amended families (Dalton
    models B072C8Q9JB, B072FVHP11 in `abo:family:40cae941...`, the real ottomans in `abo:family:aefd0085...`, run log "Round 2"). Nothing in code stops a freeze
    or a variant-labels build from a report made with the **original** families file, which would put the two Dalton sofa models back into the ottoman family.
14. Licence in the bulk records: every image and model licence is `CC-BY-4.0`, author `Amazon.com`, attribution `Amazon.com — CC-BY-4.0`,
    `changes` = policy `changeNotice` ("origin translation (A-04), optimisation (...), mobile derivative (A-01) and texture re-encoding; no manual edits;
    numeric gates only, not reviewed") (`tools/catalog-cv2/build-cv2-05f-manifest.py:262-263`). Image count per record = the candidate's image list
    (`build-cv2-05f-manifest.py:255-273`); the seed has exactly 2.
15. Prices/fixtures: `seed-import-defaults.json` (raw sha `e0b074d6...` = `SEED_IMPORT_PINS.defaultsSha256`) has rows for all 44 bundle-v3 anchor
    categories (checked: 0 missing; e.g. `lambader` FLOOR_LAMP 1,000-6,000 TRY); no new price file is needed. Its `categoryRemap` holds 5 seed keys only.
16. Vendor: `renoda-acik-katalog`, description "Model ve fotoğraflar: Amazon.com — Amazon Berkeley Objects, CC BY 4.0, düzenlendi", created and bound live by
    the seed batch `aa4acbf8` (212 ABO products of the 267). The 212 ABO seed records = 491,019,297 bytes, 424 images (2.32 MB per product).
17. Live: renoda.app on 5db35a3 (45 migrations = main), 267 products, R2 1,068 objects.
18. Profile guard sites that today test `profile === 'live'` (each must be decided for a new live-class profile, B1): `profile.ts:46` (allowed list),
    `:54` (database name), `:56` (bucket), `:63` (host `postgres` vs loopback), `:75` (live URL/ack rule); `target.ts:59` (S3 endpoint must be https for live);
    `rollback.ts:285` (`purge_local_only`); `report.ts:111` and `attach-report.ts:226` (R2 vs local HTTP policy); `public-http.ts:105` (`publicVerifier`
    profile union).
19. Asset ids are not content-addressed: `assetId = uuid5(modelKey:asset:1)` (`seed-import.ts:183-187`), so a primary/mobile key is fixed per model; with
    immutable uploads a bad GLB byte under that key cannot be replaced (B5).


## 4. Design

### 4.1 Inputs (all sha-pinned, read from the scratch directory, mounted read-only)

| input | source | pin |
|---|---|---|
| run-2 `manifests.json`, `registry.json`, `report.json` | `a09-dry-run` with `--selection-r4*` (05f2d) | new `BULK_RUN2_PINS` (shared by `BULK_IMPORT_PINS` and `FAMILY_ATTACH_PINS`) |
| run-1 `report.json` (r4 derivation) | the run-1 dry run **repeated at G-0 with the 05f3-0b code** (section 5.0, B4) | `BULK_RUN2_PINS.dryRunReportSha256` |
| `selection-r4-bulk.json`, `selection-r4-families.json` | 05f2d freeze (committed) | `BULK_REVIEWED_PINS.selectionR4*Sha256` |
| `sibling_of_seeded.json` | bundle-v3 input | `BULK_REVIEWED_PINS.siblingOfSeededSha256` |
| widened role table | `packages/catalog-manifest/data/category-roles-bulk-r1.json`, committed and pinned by **05f3a** | `BULK_REVIEWED_PINS.bulkRolesSha256` = `4adf8758...` |
| amended families, public names, bulk overrides | named by the run-1 and run-2 reports (05f3-0b) | existing `familiesSha256`, `publicNameOverridesSha256`, `categoryOverridesBulkSha256` |
| asset revisions (B5) | `packages/catalog-manifest/data/bulk-asset-revisions-r1.json` (empty list at first) | `BULK_IMPORT_PINS.assetRevisionsSha256` |
| defaults, canonical leaves, r3 | embedded (seed bytes) | `SEED_IMPORT_PINS` (unchanged) |
| export shards `bulk-export-NNN.tar` + `.sha256`, `bulk-export-index.json` | `export-cv2-05f3.py` on the server | index sha printed by `verify`, bound into the plan |
| stage output `out/stage.json` (height maps, measured bounds) | `stage --kind bulk` | sha bound into the plan (`metadata_sha256`) |

Unset pins fail closed (`bulk_pins_unset`), exactly like `selection-r4.ts` and attach. Large files are read with the large read cap the a09 CLI uses
(`A09_LARGE_READ_CAP`, `apps/worker/src/catalog/a09-io.ts:42`), never with the 64 MiB default.

### 4.2 Verification (`verifyBulkImportInputs`, pure, `packages/catalog-manifest/src/bulk-import.ts`)

1. Three run-2 file shas; report `adapter.bulk` present (else `bulk_report_missing`) and naming exactly the pinned policy, candidates, sibling, families and
   public-names shas; `adapter.bulkCategoryOverrides.sha256` = pin; `adapter.categoryOverrides.sha256` = the r3 K1 pin `7729cfe7...`
   (`SEED_IMPORT_PINS.categoryOverridesSha256`).
2. Roles: **no separate roles key in the report** (B4); instead `report.gate.categoryRolesSha256` must equal `sha256(stableJson(bulkRoles))` of the committed
   bulk table (`bulk_roles_mismatch`), and the gate recompute
   `evaluateGate(manifests, r4bulk, DEFAULT_LIMITS, bulkRoles, leaves, manifestSha256, bulkGateOptions(report.adapter.bulk))` must be stableJson-equal to
   `report.gate` (`gate_recompute_mismatch`); `seedAdmissible`.
3. `loadSelectionR4Bulk` / `loadSelectionR4Families` with the pins and the run-1 report sha (existing loaders) plus the new `derivation.familiesSha256`
   check (5.0c).
4. **Anchor set** = r4 bulk records minus r3 records; each must be (a) admitted in the gate, (b) the `anchor` of its r4 family, (c) an ABO record of the
   additions bundle, (d) not a sibling of a seeded family, (e) one model per `productKey` (`multi_model_family_unsupported`). Count tripwire = the count
   frozen with r4 (`bulk_anchor_count_mismatch`).
5. Per anchor record: `primary`, `mobile` (concrete; `mobile_derivation_pending` must be empty for bulk), `dimensions`, `familyKey` matches the r4
   `productKey`; licence checks of 4.6; category is a canonical leaf with a defaults row; mount ∈ `bulkRoles[category].mounts`; images (4.5).
6. The 267: their run-2 base rows must be gate-identical to the S run (proven by S6 for run 1); the importer does not plan them, but `plan` reports, read-only,
   how many of the 267 are bound live with an equal `record_sha256` (information line `seedBound`, never a BLOCK).

### 4.3 Bulk metadata record

A new `BulkMetadataRecordSchema` (strict) = `SeedMetadataRecordSchema` with `images` 2..4 and `ids.imageIds` of the same length, `vendorSlug` literal
`renoda-acik-katalog`, `source` literal `abo`, `assetRevision` (integer ≥ 1, from 4.12) and a `provenance` block `{ profile: 'bulk-abo-1', policySha256,
front: 'numeric_front_screen_v1', appearance: 'not_reviewed', frontUnscreened: boolean }`. Values: `slug = seedSlug(publicName, productKey)`; `publicName` from
the record (already includes the reviewed public-name overrides); `categorySlug` from the record (bulk overrides already applied by the adapter; a bulk key in
`defaults.categoryRemap` is `bulk_remap_unexpected`); `mount`/`anchorType` from the record; `fixtureType`/`price` from
`seedProductDefaults(productKey, category, defaults)`; `recordSha256 = sha256(stableJson(record))`. The bulk metadata is **not committed** (≈ 4.1 kB per record,
~18 MB); it is derived from pinned inputs and the stage, and its sha is the plan's `metadata_sha256`.

### 4.4 Plan (`planBulkImport`, pure)

Classes and codes as `planSeedImport` with these differences:
- Only anchors are planned (no vendor creation: vendor must be `bound`, else BLOCK `bulk_vendor_not_bound`).
- **Strict placement**: BLOCK `placement_anchor_not_allowed` unless the **live** rule lists the record's anchor (no role-table fallback). Before 05f3a is live
  the widening-dependent anchors BLOCK and nothing is written; after it, 0 are expected (proven before G-M0 by the pure check `CV2-05f3a` 7.0, B8).
- `plan` prints `placementMigration: present|absent` (whether `20261031090000_catalog_mount_widening_bulk` is a finished row of `_prisma_migrations`) as an
  **information message only** (B8); the strict per-record anchor check is the guard.
- **Duplicate slugs within the plan**: two anchors with the same derived slug BLOCK the plan (`slug_duplicate_in_plan`, B10), before any live comparison.
- **Chunks (B3)**: assigned by a **pure function of the full frozen anchor set only** (never of the live snapshot or of the classes): chunk 0 = the canary
  (4.4.1), then the remaining anchors in `productKey` byte order in chunks of `BULK_CHUNK_PRODUCTS` = 500 (`CHUNK_MAX_PRODUCTS`). A record keeps its chunk on
  every rerun: NOOP records stay in their chunk; a chunk whose records are all NOOP writes nothing (no batch row). The chunk index is part of the plan body.
- `planSha256` over `{inputs, vendor, records, chunks, counts, uploadPlan sha}`; `uploadPlan` sorted by key, with a per-chunk key list sha.
- Output (`plan --kind bulk`): counts by class and code, per category (CREATE/NOOP/BLOCK), per chunk (products, objects, bytes), total objects and bytes,
  canary composition (4.4.1), `seedBound`, `placementMigration`, `planSha256`, `uploadPlanSha256`; exit 2 on BLOCK, 3 on CONFLICT.

#### 4.4.1 Canary composition (B9, decided)

Deterministic, at most **100** anchors, picked in this order (each step in `productKey` byte order, skipping anchors already picked):
1. every anchor whose mount needed the 05f3a widening (klima floor, dolap wall, vantilator surface, vazo-obje floor/wall; at most 19);
2. at least 2 anchors with 4 images and at least 2 with `frontUnscreened = true`;
3. at least one anchor of each mount type (floor, wall, ceiling, surface);
4. one anchor per anchor category not yet covered (44 categories);
5. a second anchor per category until 100.
If steps 1-4 alone exceed 100, the plan BLOCKs `canary_too_large` (not expected: ≤ 19 + 4 + 4 + 44 = 71).

### 4.5 Images (owner decision Q1: up to 4)

Every admitted record has ≥ 2 perceptually distinct catalogue photos (policy `minDistinct` 2). The bulk record keeps the first **up to 4** images in record
order whose sha256 are distinct; fewer than 2 = BLOCK `image_set_insufficient`. Image format from magic bytes (`imageFormatFromMagic`), cross-checked with
sharp in `stage` (as 05b-3). `product_images.sort_order` = record order.

### 4.6 Licence, attribution and provenance

- Assert per record: `licence.model.id = 'CC-BY-4.0'`, `author = 'Amazon.com'`, `changes = BULK_CHANGE_NOTICE` (a compiled constant; a test asserts it equals
  `changeNotice` of the policy file whose sha is `BULK_REVIEWED_PINS.policySha256`), `licence.appearance = null`, the gate row carries the information
  `numeric_gate_only`; every image licence the same id/author/changes (`licence_*` codes on failure).
- `catalog_source_models.licence/attribution/licence_id/licence_url/author/changes` from the record (as the seed); `derivation` JSON =
  `{ mobile, assetRevision, gate: { profile, policySha256, front, appearance, frontUnscreened } }` so credits views and audits never read "reviewed".
- Moderation (owner decision Q5): bulk products are marked moderated exactly like the seed (`apply.ts:475`); the provenance keeps "numeric gates only, not
  reviewed".
- The vendor description already carries the dataset credit; the per-product credit line, licence link and change notice come from the existing 05b2 surface
  (verified on 20 products in 05f4).

### 4.7 Apply (`apply --kind bulk`, worker)

Mirrors attach (`attach.ts`), not the seed's single transaction:
1. Inputs verified and the plan recomputed outside any transaction; `planSha256` must equal `--plan-sha256` (`plan_stale`), no BLOCK.
2. `--max-chunks N`; more than one chunk in a run requires `--after-canary <batchId>` naming a committed, not rolled back `BULK_ABO` batch with
   `counts.canary = true` and the same wave identity (B2: `selection_sha256` = r4 bulk sha and `report_sha256` = run-2 report sha) (`canary_required`,
   `canary_unacknowledged`).
3. Per chunk: skip if all its records are NOOP; HEAD every object of the chunk's CREATE records through the public URL (length; sha256 metadata via the
   store) before BEGIN (`public_object_preflight_failed`; transient HEAD failures (timeout, dropped connection, 429, 5xx) are retried up to 3 attempts
   with 1 s then 3 s backoff, a definitive non-200 or length mismatch still fails at once, one pathological object can add up to ~64 s to `preflightMs`); an early halt-latch read may stop here; then one `transaction()` (advisory lock,
   `lock_timeout 10s`, `statement_timeout 300s`, database re-asserted) in which, **after the advisory lock**, the halt latch is checked (`bulk_halted`, B2), the
   chunk's slice is re-planned with `FOR SHARE` and compared with the approved slice (`plan_stale`: the chunk writes nothing; earlier chunks stay committed),
   one `catalog_import_batches` row `kind = 'BULK_ABO'` is written (`plan_sha256`, `upload_plan_sha256`, the run-2 shas, `selection_sha256` = r4 bulk sha,
   `metadata_sha256`, `counts = {CREATE, NOOP, chunk, chunks, canary}`) and `insertRecord` runs per CREATE (unchanged column contract, image count 2..4,
   asset id from 4.12), moderation marked as in the seed.
4. Rerun after a stop: `plan` again (committed records are now NOOP in their unchanged chunks, so the sha differs), the owner checks the counts, `apply` with
   the new sha (create-only).
5. Exit codes as the seed: 0, 2 BLOCK/stable error, 3 CONFLICT, 4 `plan_stale`, 5 `unexpected_target`.

**Transaction sizing (Q6, decided).** Per product ≈ 6 + 2k statements (products, assets_3d with a ~2.8 kB height map, 2 provenance rows, k images x 2, the
moderation update; k = 2..4), so a 500-product chunk is ≈ 5,000-7,000 single-row statements. Default 500 per chunk; acceptance: ≤ 60 s per chunk on the local
e2e Postgres and in the G-B1 rehearsal; if the rehearsal measures more, the chunk size is lowered (plan option `--chunk-products`, re-plan, new sha), because
the chunk holds `FOR SHARE` on category/rule/vendor rows for its duration.

### 4.8 Upload (`upload --kind bulk`, B11)

- Same key and immutability rules as the seed (deterministic uuid5 keys, `If-None-Match: *`, never overwrite, never delete).
- `--chunk K` (or all chunks in order); per chunk: HEAD-classify **in parallel** (new; the seed's sequential `classifyObjects` stays for the seed path), PUT the
  missing objects, HEAD-verify, write `out/upload-KKK.json` (keys, states, bytes, durations). One concurrency cap (≤ 8, as `upload.ts:139`) bounds HEADs and
  PUTs; no request-rate bucket. Resume = rerun (equal objects are skipped). `object_exists_different` stops the run.
- **Size**: objects = Σ(1 primary + 1 mobile + k images), k ≤ 4. From the seed's measured ABO average (2.32 MB per product with 2 images) 4,306 anchors are ≈ 10
  GB / ≈ 17,200 objects with 2 images and up to ≈ 12 GB / ≈ 25,800 objects with 4; `plan` prints the exact numbers (G-R1).
- **R2 inventory** before and after (runbook 1.6 method, read-only listing): before = 1,068 seed objects (+ `_probe/if-none-match` if present); after = before
  + the plan's object count; every plan key present with the planned length (`report` re-checks by HEAD).
- **Cost note** (R2 public price list, re-checked at G-R1): storage ≈ $0.015 per GB-month above the 10 GB free tier (≤ $0.05 per month); ≈ 17-26k PUTs
  (Class A, $4.50 per million, free tier 1M per month) and ≈ 70-110k HEADs (Class B, $0.36 per million, free tier 10M); egress free. Effectively free; no
  fal or other paid endpoint is involved.

### 4.9 Report, rollback, kill switch (B2)

- **Wave identity** = (`selection_sha256` of `selection-r4-bulk.json`, `report_sha256` of the run-2 report), both columns of every `BULK_ABO` batch row. It,
  not the plan sha (which changes on every rerun), scopes the latch and every whole-wave operation.
- `report --kind bulk [--sample N]`: plan vs database vs bucket, as the seed `report` (`report.ts`), scaled: every plan key HEAD (parallel), N primaries fetched
  through the public URL and re-hashed; per-category product counts; `ok` only when everything matches.
- `rollback --kind bulk --batch <id> --plan-sha256 <that batch's plan sha>`: the existing `rollback.ts` path (`SEED_BATCH_KINDS` includes `BULK_ABO`), per
  chunk batch; `rollback --kind bulk --wave` = every not-rolled-back `BULK_ABO` batch of the wave identity, newest first, one transaction each, idempotent. An
  anchor with siblings or a `catalog_source_families` row is retained (`anchor_has_siblings`, 6a); any referenced product (favorite, design, inquiry) is
  retained and reported.
- Kill switch: `deactivate|reactivate --kind bulk [--batch <id> | --wave]` → products `INACTIVE`/`ACTIVE` (reversible, `changeStatus`), scoped by the wave
  identity; and the halt latch `bulk-halt.<selectionSha256>.<run2ReportSha256>` (attach-latch pattern), set by `deactivate --wave`, read inside every chunk
  transaction after the advisory lock (4.7 step 3), so a running `apply` stops before its next chunk commits.
- R2 after a rollback (Q4, decided): objects stay (immutable, unreferenced, cents per month); no live purge.

### 4.10 Capability and environment probes

- In `plan`: vendor bound; `vendor_free` plan exists; every anchor category exists, is a leaf, ACTIVE, with a rule; `placementMigration` message (4.4).
- Wrapper (`infra/catalog-import.sh`, `--kind bulk`): same image checks as today; before `apply --kind bulk` the running `api` must be on this checkout's image
  (the `attach_capability_probe` image check). Family capabilities (`family-read@1`, `family-collapse@1`) are **not** required for wave 1 (anchors are
  standalone); they remain required for wave 2.

### 4.11 Rehearsal profile `live-rehearsal` (B1)

- **One predicate** `isLiveClass(profile)` (`live` or `live-rehearsal`) in `profile.ts`; every site of fact 18 is changed to an explicit decision:

  | site | `live` | `live-rehearsal` |
  |---|---|---|
  | `profile.ts:46` allowed profiles | yes | yes |
  | `profile.ts:54` database | `keyif` | `keyif_restore_rehearsal` |
  | `profile.ts:56` bucket | `renoda-demo` | `renoda-demo` (read-only use, below) |
  | `profile.ts:63` host | `postgres` | `postgres` (isLiveClass) |
  | `profile.ts:75` env/URL/ack | `CATALOG_IMPORT_LIVE=1`, `https://assets.renoda.app`, ack | **`CATALOG_IMPORT_REHEARSAL=1` and `CATALOG_IMPORT_LIVE` unset** (set → `unexpected_target`), same URL, same ack rule |
  | `target.ts:59` S3 endpoint https | yes | yes (isLiveClass) |
  | `rollback.ts:285` `purge_local_only` | refused | refused (isLiveClass) |
  | `report.ts:111`, `attach-report.ts:226` HTTP policy | R2 | R2 (isLiveClass) |
  | `public-http.ts:105` `publicVerifier` | R2 HEAD | R2 HEAD (union widened); both retry transient failures (timeout, dropped connection, 429, 5xx) up to 3 attempts, 1 s then 3 s backoff (CV2-05f3) |

- **Mode and flag allowlist** for `live-rehearsal` (checked in `cli.ts` before any input is read): `plan`, `report`, `apply`, `rollback` (without
  `--purge-objects`), `deactivate`, `reactivate`, `snapshot`, with `--kind bulk` or `--kind attach`. Refused (`unexpected_target`): `upload`, `probe`,
  `local-seed`, `generate`, `stage`, `cleanup-demo-objects`, `--purge-objects`, `--assets`, `--metadata embedded`.
- Wrapper: builds the URL from the live URL by replacing only the database name, refuses if the result equals the live URL, exports
  `CATALOG_IMPORT_REHEARSAL=1` and unsets `CATALOG_IMPORT_LIVE` for this container only.
- R2 credentials: the rehearsal should run with a **read-only R2 API token** (owner action, open item); until it exists the mode allowlist is the only write
  barrier on R2 for this profile.
- Purpose: canary + all-chunks apply, report, rollback and the kill switch against a restored live copy with the real (already uploaded) objects, without
  touching the live database.

### 4.12 Asset revisions: recovery from a bad GLB byte (B5)

Because the asset key is `uuid5(modelKey:asset:1)` and uploads are immutable, a GLB (or mobile GLB) found bad after G-R1 cannot be replaced under its key.
**Chosen recovery path: a reviewed asset-revision input.** `packages/catalog-manifest/data/bulk-asset-revisions-r1.json` (strict schema
`{schemaVersion, revision, assets: [{modelKey, rev, reason, primarySha256, mobileSha256}]}`, `rev ≥ 2`, sorted, pinned by
`BULK_IMPORT_PINS.assetRevisionsSha256`) sets `assetId = uuid5(modelKey:asset:<rev>)` for the listed models (rev 1 for every other model, so no existing key
changes). The listed shas must equal the record's primary/mobile in the corrected run-2 bundle (`asset_revision_sha_mismatch`). The corrected bytes are
uploaded under the new keys; the old objects stay orphaned (Q4).
- Before the model's product exists (found at G-B1 or the canary phone check of a not-yet-applied chunk): commit a revision entry, re-plan, re-approve.
- After the product exists live: take it down with the existing admin takedown (per product, reversible), then a separate reviewed change replaces the
  asset (out of 05f3); create-only apply never rewrites a live asset.

Why not the alternative (run the rehearsal before the upload with the public-object preflight skipped): it weakens the rehearsal (no real HEAD preflight,
no real report), and a bad byte found later (canary phone check, after the upload) would still have no recovery path.

## 5. Parts

### 5.0 05f3-0 prerequisites (repo, pure; must land **before** the G-0 run-1 re-run, the r4 freeze and run 2 of 05f2d)

a. `BULK_REVIEWED_PINS.bulkRolesSha256` = `4adf8758...` (the file itself is committed by 05f3a); the a09 CLI refuses a bulk run whose `--roles` sha
   differs (`bulk_roles_pin_mismatch`); **`verifyAttachInputs` recomputes the gate with the bulk roles** (fix for fact 11) and so does
   `verifyBulkImportInputs`. No new roles key in the report: the existing `gate.categoryRolesSha256` is compared with `sha256(stableJson(bulkRoles))`.
b. `bulkReportBlock` gains `familiesSha256` and `publicNameOverridesSha256` (bulk reports only; seed and strict report bytes unchanged, tested: the strict S
   run report sha `7c15cbcd...` still reproduces).
c. **Families follow-up (reviewer) and B4.** The existing run-1 report of bundle-v3 has no `familiesSha256`. **Chosen option: re-run the run-1 dry run at G-0
   with the 05f3-0 code** (same bundle-v3, same inspection facts, same flags incl. the amended `--families`; about 2 minutes, as the "Correction after
   review" re-run, because the facts bind only to the descriptors). The new run-1 report names `familiesSha256 = bb3419e5...`; r4 is derived from it, so
   `selection-r4-families.json` `derivation.dryRunReportSha256` = the new run-1 sha. `SelectionR4FamiliesSchema.derivation` gains `familiesSha256`, which
   `loadSelectionR4Families` requires to equal `BULK_REVIEWED_PINS.familiesSha256` and the run-1 report's `adapter.bulk.familiesSha256`
   (`selection_r4_families_source_mismatch`); the freeze tool takes families only from the run-1 report registry; `variant-labels` is built from that
   families file (`derivation.familiesSha256` = r4 families file sha, existing check `family-attach-inputs.ts:148`); `verifyAttachInputs` and
   `verifyBulkImportInputs` require `report.adapter.bulk.familiesSha256 === BULK_REVIEWED_PINS.familiesSha256` (`*_families_pin_mismatch`). Tripwire tests on
   a fixture with both families: B072C8Q9JB and B072FVHP11 are members of the kanepe family `abo:family:40cae941...` and of no `puf|...ottoman` family; a report
   without `familiesSha256` or with the original families sha is refused.
   *Why not the alternative* (bind run-1 to the families file through an existing field, e.g. `adapter.bulk.completedSha256` → `COMPLETED.json` →
   `INPUTS.json` `bulk_families`): it would make the freeze, attach and bulk verify read three more bundle files and follow a hash chain, while the re-run
   costs two minutes, happens at G-0 anyway (run 2 must be produced then), and leaves one direct, testable field.
d. `BULK_RUN2_PINS` (`manifests`, `registry`, `report`, `dryRunReport`) as one constant that `FAMILY_ATTACH_PINS` and `BULK_IMPORT_PINS` reference (Q8,
   decided).

Size S-M. Acceptance: manifest vitest, worker `src/catalog` tests, strict-proof test unchanged, typecheck/lint/prettier.

### 5.1 05f3-1 pure planner (`packages/catalog-manifest/src/bulk-import.ts`)

`verifyBulkImportInputs`, `BulkMetadataRecordSchema`, `deriveBulkMetadata`, `planBulkImport` (4.2-4.6, 4.4.1, 4.12), `BULK_IMPORT_PINS`,
`BULK_CHANGE_NOTICE`, the asset-revision loader, the pure post-05f3a placement check used by `CV2-05f3a` 7.0 (`expectedLiveRules()`, `anchorsOutside()`),
synthetic fixtures (reuse `packages/catalog-manifest/src/testing/bulk-synthetic.ts`). Tests in 7.1. Size M.

### 5.2 05f3-2 export, bundle shards, stage

`tools/catalog-cv2/export-cv2-05f3.py` (generalises `export-cv2-05b.py`: same refusals, streaming re-hash, deterministic ustar; input = run-2 manifests +
report + the anchor list, sha-pinned on the command line; output **size-bounded shards** `bulk-export-NNN.tar` (each ≤ 2 GiB and ≤ 20,000 members, files in
sha order, **not chunk-aligned**, B3) plus `bulk-export-index.json` mapping every file sha to its shard and offset); `bundle.ts` opens the shard list and
resolves every member through the index (`bundle_shard_*` codes; per-shard caps unchanged; a sha in two shards is refused); `stage --kind bulk` (height
maps and measured bounds for every anchor, sharp image check; refuses any pending mobile). Size M.

### 5.3 05f3-3 worker apply, upload at scale, CLI, wrapper, profile (05f3-4 merged here, B11)

`--kind bulk` for `verify`, `stage`, `plan`, `upload`, `apply`, `report`, `rollback`, `deactivate`, `reactivate` (4.7-4.11); parallel classify and
per-chunk upload summaries; wave-scoped latch and whole-wave rollback/deactivate; `live-rehearsal` profile with `isLiveClass` and the allowlist; wrapper
modes and help text; `cliFailure` prefixes (`bulk_`, `canary_`, `slug_`, `asset_`). Size L.

### 5.4 05f3-4 runbook and operation

`CV2-05h-ops-runbook.md` section 9 "Wave 1 bulk" (order of events, every command, expected outputs, the operational rules of section 8 incl. "no deploy and
no worker or api restart during G-A1/G-A2"), then the server and live steps of section 8 under the owner gates. Size S (docs) + operation.

## 6. Failure modes

| failure | detection | effect / handling |
|---|---|---|
| a pin is unset or differs | `bulk_pins_unset`, `input_pin_mismatch:*` | nothing read beyond the pin check, nothing written |
| run-2 report made with the repo roles or the original families | `bulk_roles_mismatch`, `gate_recompute_mismatch`, `*_families_pin_mismatch` | refused before plan |
| Dalton sofas in the ottoman family | 05f3-0c tripwire and derivation check | refused at freeze, attach and bulk verify |
| 05f3a not live | `placementMigration: absent` message, widening-dependent anchors BLOCK `placement_anchor_not_allowed` | nothing written; deploy 05f3a first |
| an anchor outside the post-05f3a live rules (incl. narrowings) | `CV2-05f3a` 7.0 pure check before G-M0 | stop for a decision before the migration ships |
| two anchors derive the same slug | BLOCK `slug_duplicate_in_plan` | reviewed slug rule, re-plan |
| slug collision with a live product | CONFLICT `slug_taken` | record skipped, exit 3, reported; resolution is a reviewed slug rule (not automatic) |
| object at a key with other bytes | `object_exists_different` | upload stops; investigate; never overwritten |
| a bad GLB found after upload | rehearsal, report or canary phone check | asset-revision entry (4.12), re-plan; live product: admin takedown first |
| R2 upload interrupted | per-chunk summaries | rerun resumes (equal objects skipped) |
| chunk transaction too slow / lock timeout | `lock_timeout` / `statement_timeout` codes, chunk rolled back | earlier chunks stay; lower chunk size, re-plan |
| admin edits a category or rule during a run | per-chunk re-plan `plan_stale` | that chunk writes nothing; re-plan and re-approve |
| deploy or container restart during a run | the importer container dies mid-chunk | the chunk transaction rolls back; forbidden by the runbook during G-A1/G-A2 |
| wrong data at the canary phone check | owner | `deactivate --kind bulk --batch <canary>` then `rollback`; fix inputs, new plan |
| a later chunk shows a systematic defect | owner / report | `deactivate --kind bulk --wave` (sets the latch, a running apply stops at its next chunk), then rollback per chunk or `--wave` |
| wave 2 attached siblings and wave 1 must be rolled back | `anchor_has_siblings` retain | roll back the attach batches first (05v-6c) |
| rehearsal profile pointed at live | `isLiveClass` table, `CATALOG_IMPORT_LIVE` refusal, wrapper URL check | `unexpected_target`, nothing opened |
| listing/search slow at ~17x rows | G-B1 EXPLAIN ANALYZE and latency gate (8.6) | stop before G-A1; index or query fix as its own change |
| stale Redis caches after apply | G-B1 cache check | documented flush/TTL step before the phone check |
| the 267 seed records drift in run 2 | `seedBound` information line | reported to the owner; no write to the seed |
| server disk (export ~12 GB + stage + dump + restore) | `df` before export and before each restore | base had 87 GiB free; STOP below 30 GiB free after the expected sizes |

## 7. Test plan

### 7.1 Pure (05f3-0, 05f3-1)

Pins unset/mismatch per input; gate recompute equal with the bulk roles and refused with the repo roles (and `gate.categoryRolesSha256` compare); attach
recompute fixed (regression for fact 11); report without `familiesSha256` refused; anchor-set rules (non-anchor, sibling of seeded, two models per key, r3
record, blocked record) each refused with its code; count tripwire; licence checks (wrong id, author, changes, appearance present, `numeric_gate_only`
missing, image licence differs); images 1 (refused), 2, 4, 5 (first 4 kept), duplicate sha; `categoryRemap` with a bulk key; strict placement (DB rule
without the anchor BLOCKs even when the bulk roles allow it); `placementMigration` is only a message; duplicate slug BLOCK; asset revisions (rev 1 keys
unchanged, rev 2 changes only the listed asset keys, sha mismatch refused); chunking is a pure function of the anchor set (same chunks with any snapshot;
NOOP records keep their chunk; all-NOOP chunk has no write); canary composition (all widened-mount anchors, 4-image and frontUnscreened records, every mount
type, every category, ≤ 100, `canary_too_large` on a synthetic overflow); plan sha stable under input reordering; 05f3-0b strict report bytes unchanged;
05f3-0c Dalton tripwires; `anchorsOutside()` over a synthetic set incl. a yatak-basligi WALL and a televizyon FLOOR anchor; synthetic **5,000-anchor** scale
test (time, RSS, plan JSON size recorded).

### 7.2 Worker unit (05f3-2, 05f3-3)

Shard reader (index resolution, caps per shard, a sha in two shards refused, sidecar per shard, shards not chunk-aligned); stage on a 3-shard synthetic
bundle; upload: parallel classify under the concurrency cap, resume skips equal, `different` stops, request log has no DELETE/LIST; apply chunk logic with a
fake client (canary rule, `--after-canary` by wave identity, latch read inside the transaction after the lock, slice drift aborts only that chunk, all-NOOP
chunk writes nothing); **`live-rehearsal` matrix**: every guard site of fact 18 for the four profiles; every mode and flag of the allowlist accepted or
refused; `CATALOG_IMPORT_LIVE=1` with the rehearsal profile refused; rehearsal URL equal to the live URL refused; database name other than
`keyif_restore_rehearsal` refused; `--purge-objects` refused; wrapper tests (`wrapper.test.ts`) for `--kind bulk` and the rehearsal argument rules.

### 7.3 Database check (`apps/worker/test/catalog-import.db-check.ts` extended, `keyif_catalog_e2e`, local MinIO bucket `keyif-catalog`)

Synthetic 1,200-anchor bundle (canary + 3 chunks): exact rows per table; NOOP rerun writes no batch; a manual edit (name, price) survives a rerun; a
conflicting slug is CONFLICT; two concurrent applies serialise on the advisory lock and the second gets `plan_stale` or NOOP; chunk 2 drift aborts chunk 2
only; the latch set by a concurrent `deactivate --wave` stops the next chunk; rollback of the last chunk and `--wave` rollback remove exactly their rows and
keep a product referenced by a favorite; deactivate/reactivate; a synthetic attach on one anchor then rollback of its BULK chunk retains that anchor; time per
500-product chunk recorded (≤ 60 s). Fingerprints of unrelated tables equal before/after (pattern `product-family.db-check.ts`).

### 7.4 Local operation and rehearsals

`keyif_catalog` local with a real subset (one shard copied from the server, about 250 anchors, owner scp) through plan, upload to local MinIO, apply,
report, phone check on the LAN (`ulass-macbook-pro.local`); listing latency with the synthetic 5,000-anchor set loaded locally (baseline for 8.6). Then the
server rehearsal on the restored live copy (section 8 step 6).

### 7.5 Checks per part

Package/worker vitest, `tsc --noEmit`, eslint, prettier, Python `python3 -I -B -m unittest` for the exporter, `git diff --check`. No API/web/mobile e2e
unless a part changes them (none planned).

## 8. Rollout with owner gates (each gate is a separate owner "go"; no gate is permission for the next)

0. **G-0 r4 freeze (05f2d)**: 05f3-0 merged first; the run-1 dry run of bundle-v3 is **re-run with the 05f3-0 code** (B4, about 2 minutes, inspection facts
   kept) and its sha recorded; r4 frozen from that report with the amended families; run 2 admissible; pins filled; the owner releases r4 with counts per
   category and the anchor total.
1. **G-M**: `CV2-05f3a` live (its own gates; its 7.0 pure check runs on the frozen r4 before its G-M0). 05f3a ships first and alone (Q7, decided).
2. **G-D1 deploy** of the importer image (`main`, `infra/deploy.sh origin/main`), the runbook 1.5 rehearsal of `migrate deploy` as usual (05f3 adds no
   migration).
3. Server: `export-cv2-05f3.py` writes the shards (`df` first); `verify --kind bulk` and `stage --kind bulk` (no network, no DB).
4. **G-P plan (read-only, live)**: the owner checks: CREATE = r4 anchor count (expected 4,306 if r4 equals the preview), BLOCK 0, CONFLICT 0, NOOP 0;
   per-category counts equal the r4 table (e.g. kanepe 387, koltuk 386, sehpa 302, hali 269 ... yazi-tahtasi 2, ranza 1); canary composition (≤ 100) and
   chunks (n x ≤ 500); objects and bytes; `seedBound` = 267; `placementMigration: present`; vendor bound.
5. **G-R1 upload**: owner go with the plan's upload sha, object count, bytes and the cost line; `probe` repeated if more than a day passed; upload; R2
   inventory after = before + plan objects; `report` (bucket part) ok.
6. **G-B1 backup, rehearsal and performance gate**:
   - fresh manual dump (named, size and sha256 shown); `df` check (free space ≥ 3x the dump size); restore into `keyif_restore_rehearsal` **off-peak**;
   - `apply --kind bulk --profile live-rehearsal` canary then all chunks (preferably with the read-only R2 token), `report` ok, timings per chunk (≤ 60 s),
     rollback of the last chunk and re-apply, `deactivate --wave`/`reactivate --wave` round trip with the latch;
   - **performance (B6)** on the restored copy after the apply (~17x products, 267 → ~4,573): `EXPLAIN (ANALYZE, BUFFERS)` of the SQL behind the
     catalogue list, category page, search (`search_vector`) and count endpoints (the queries captured from the API's query log for the same requests), and
     request latency of those endpoints from an API container pointed at the scratch database (or, if that is not possible on the server, the 7.4 local
     baseline at the same row count); acceptance: no plan regression to a sequential scan of `products` on a filtered path, p95 ≤ 300 ms per endpoint;
     the Redis caches those endpoints use (module, key pattern, TTL, invalidation) are listed and checked after the apply (stale counts or lists → a flush/TTL
     step is written into the runbook before G-A1);
   - owner sees: products 267 → 267 + N, `renoda-acik-katalog` 212 → 212 + N, batches = chunks with CREATEs, `product_families` unchanged (0 new), placement
     rules unchanged during the import; scratch database dropped afterwards.
7. **G-A1 canary live**: a **fresh named dump right before** (B7); no deploy and no worker/api restart until G-A2 ends (runbook); `apply --kind bulk
   --max-chunks 1`; `report` ok; cache step if 6 requires it; **owner phone check** (catalogue lists per category, 10 product pages with credit line,
   editor placement of one floor, wall, ceiling and surface item incl. a widened-mount item, a 4-image card, mobile viewer).
8. **G-A2 rest**: if G-A2 is on another session than G-A1, another fresh named dump first (B7); `apply --kind bulk --after-canary <batchId>`; `report` ok;
   counts as in step 6 on live.
9. 05f4 verification (read-only), ClickUp note on z8tj1hpghp; then wave 2 (05f3b / 05v-6c runbook section 8) may start.

## 9. Decisions (2026-10-30) and what remains open

Owner answers:
- **Q1 Images per product: up to 4** distinct images in record order (4.5).
- **Q5 Moderation: bulk products are marked moderated**, as the seed; provenance keeps "numeric gates only, not reviewed" (4.6).

Technical decisions (coordinator, after the architect review):
- **Q2 Canary**: the B9 composition of 4.4.1 (≤ 100).
- **Q3 Rehearsal**: `live-rehearsal` profile with the B1 safety rules (4.11).
- **Q4 R2 after a rollback**: objects stay; no live purge.
- **Q6 Chunk size**: 500, lowered only if the rehearsal measures more than 60 s per chunk.
- **Q7 Order**: 05f3a first and alone, then wave 1; the live seed correction (19 items + kirlent default) is its own task, never inside 05f3.
- **Q8**: one shared `BULK_RUN2_PINS` for wave 1 and wave 2.
- **B4**: re-run run 1 at G-0 with the 05f3-0 code (5.0c). **B5**: reviewed asset-revision input (4.12).

Open for the owner:
- **A read-only R2 API token for the `live-rehearsal` profile** (create it in the Cloudflare dashboard and place it in the rehearsal environment only).
  Until then the rehearsal relies on the mode allowlist alone as its R2 write barrier.

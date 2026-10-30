# CV2-05f3: bulk importer for the wave-1 ABO anchors (`BULK_ABO`)

Status: spec rev 1 (2026-10-30), not reviewed. Parent: `CV2-05f-bulk-abo-pipeline.md` §4.4, §5, §6 (row "05f3"), architect review `CV2-05f-architect-review.md`;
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
- No live R2 delete (section 9.3). No change to `catalog_import_batches_kind_check` (already `SEED, BULK_ABO, FAMILY_ATTACH, DEACTIVATE, REACTIVATE`,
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
12. The report's `adapter.bulk` block (`a09-additions.ts:307-334` `bulkReportBlock`) names policy, manifest, completed, candidates and sibling shas but
    **not** the amended families sha nor the public-name overrides sha; `adapter.bulkCategoryOverrides` names the bulk list (`a09-adapter.ts:1060-1066`).
13. `SelectionR4FamiliesSchema.derivation` is `{ dryRunReportSha256, candidatesSha256 }` (`selection-r4.ts:34`): **no families-file binding**. The r4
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

## 4. Design

### 4.1 Inputs (all sha-pinned, read from the scratch directory, mounted read-only)

| input | source | pin |
|---|---|---|
| run-2 `manifests.json`, `registry.json`, `report.json` | `a09-dry-run` with `--selection-r4*` (05f2d) | new `BULK_RUN2_PINS` (shared by `BULK_IMPORT_PINS` and `FAMILY_ATTACH_PINS`) |
| run-1 `report.json` (r4 derivation) | the bundle-v3 dry run of the correction | `BULK_RUN2_PINS.dryRunReportSha256` |
| `selection-r4-bulk.json`, `selection-r4-families.json` | 05f2d freeze (committed) | `BULK_REVIEWED_PINS.selectionR4*Sha256` |
| `sibling_of_seeded.json` | bundle-v3 input | `BULK_REVIEWED_PINS.siblingOfSeededSha256` |
| widened role table | `packages/catalog-manifest/data/category-roles-bulk-r1.json` (05f3-0) | new `BULK_REVIEWED_PINS.bulkRolesSha256` = `4adf8758...` |
| amended families, public names, bulk overrides | named by the run-2 report (05f3-0) | existing `familiesSha256`, `publicNameOverridesSha256`, `categoryOverridesBulkSha256` |
| defaults, canonical leaves, r3 | embedded (seed bytes) | `SEED_IMPORT_PINS` (unchanged) |
| export shards `bulk-export-NNN.tar` + `.sha256`, `bulk-export-index.json` | `export-cv2-05f3.py` on the server | index sha printed by `verify`, bound into the plan |
| stage output `out/stage.json` (height maps, measured bounds) | `stage --kind bulk` | sha bound into the plan (`metadata_sha256`) |

Unset pins fail closed (`bulk_pins_unset`), exactly like `selection-r4.ts` and attach. Large files are read with the large read cap the a09 CLI uses
(`A09_LARGE_READ_CAP`, `apps/worker/src/catalog/a09-io.ts:42`), never with the 64 MiB default.

### 4.2 Verification (`verifyBulkImportInputs`, pure, `packages/catalog-manifest/src/bulk-import.ts`)

1. Three run-2 file shas; report `adapter.bulk` present (else `bulk_report_missing`) and naming exactly the pinned policy, candidates, sibling, families,
   public-names, roles; `adapter.bulkCategoryOverrides.sha256` = pin; `adapter.categoryOverrides.sha256` = the r3 K1 pin `7729cfe7...` (`SEED_IMPORT_PINS.categoryOverridesSha256`).
2. Gate recompute: `evaluateGate(manifests, r4bulk, DEFAULT_LIMITS, bulkRoles, leaves, manifestSha256, bulkGateOptions(report.adapter.bulk))`, stableJson-equal
   to `report.gate` (`gate_recompute_mismatch`); `seedAdmissible`; `gate.categoryRolesSha256 = sha256(stableJson(bulkRoles))`.
3. `loadSelectionR4Bulk` / `loadSelectionR4Families` with the pins and the run-1 report sha (existing loaders) plus the new `derivation.familiesSha256`
   check (5.0c).
4. **Anchor set** = r4 bulk records minus r3 records; each must be (a) admitted in the gate, (b) the `anchor` of its r4 family, (c) an ABO record of the
   additions bundle, (d) not a sibling of a seeded family, (e) one model per `productKey` (`multi_model_family_unsupported`). Count tripwire = the count
   frozen with r4 (`bulk_anchor_count_mismatch`).
5. Per anchor record: `primary`, `mobile` (concrete; `mobile_derivation_pending` must be empty for bulk), `dimensions`, `familyKey` matches the r4
   `productKey`; licence checks of 4.6; category is a canonical leaf with a defaults row; mount ∈ `bulkRoles[category].mounts`; images 2..4 distinct
   sha256 (4.5).
6. The 267: their run-2 base rows must be gate-identical to the S run (already proven by S6 for run 1); the importer does not plan them (out of scope) but
   `plan` reports, read-only, how many of the 267 are bound live with an equal `record_sha256` (information line `seedBound`, never a BLOCK).

### 4.3 Bulk metadata record

A new `BulkMetadataRecordSchema` (strict) = `SeedMetadataRecordSchema` with `images` 2..4 and `ids.imageIds` of the same length, `vendorSlug` literal
`renoda-acik-katalog`, `source` literal `abo`, and a `provenance` block `{ profile: 'bulk-abo-1', policySha256, front: 'numeric_front_screen_v1',
appearance: 'not_reviewed', frontUnscreened: boolean }`. Values: `slug = seedSlug(publicName, productKey)`; `publicName` from the record (already includes the
reviewed public-name overrides); `categorySlug` from the record (bulk overrides already applied by the adapter; a bulk key in `defaults.categoryRemap` is
`bulk_remap_unexpected`); `mount`/`anchorType` from the record; `fixtureType`/`price` from `seedProductDefaults(productKey, category, defaults)`;
`recordSha256 = sha256(stableJson(record))`. The bulk metadata is **not committed** (≈ 4.1 kB per record, ~18 MB); it is derived from pinned inputs and the
stage and its sha is the plan's `metadata_sha256`.

### 4.4 Plan (`planBulkImport`, pure)

Classes and codes as `planSeedImport` with these differences:
- Only anchors are planned (no vendor creation: vendor must be `bound`, else BLOCK `bulk_vendor_not_bound`).
- **Strict placement**: BLOCK `placement_anchor_not_allowed` unless the **live** rule lists the record's anchor (no role-table fallback). Before 05f3a is live the
  19 widening-dependent records BLOCK and nothing is written; after it, 0 are expected.
- Read-only preflight in `plan`: `_prisma_migrations` contains `20261031090000_catalog_mount_widening_bulk` finished (else BLOCK
  `bulk_placement_migration_missing` on the whole plan).
- **Chunks**: chunk 0 = the canary: per anchor category the first 2 anchors in `productKey` byte order (≤ 88 products; categories with one anchor give one),
  then the rest in `productKey` order in chunks of `BULK_CHUNK_PRODUCTS` (default 500, maximum `CHUNK_MAX_PRODUCTS`). The chunk index of a record is part of
  the plan body, so the plan sha binds the chunking.
- `planSha256` over `{inputs, vendor, records, chunks, counts, uploadPlan sha}`; `uploadPlan` sorted by key, with a per-chunk key list sha.
- Output (`plan --kind bulk`): counts by class and code, per category (CREATE/NOOP/BLOCK), per chunk (products, objects, bytes), total objects and bytes,
  `seedBound`, `planSha256`, `uploadPlanSha256`; exit 2 on BLOCK, 3 on CONFLICT.

### 4.5 Images

Every admitted record has ≥ 2 perceptually distinct catalogue photos (policy `minDistinct` 2). The bulk record keeps the first **up to 4** images in record
order whose sha256 are distinct (Q1); fewer than 2 = BLOCK `image_set_insufficient`. Image format from magic bytes (`imageFormatFromMagic`), cross-checked with
sharp in `stage` (as 05b-3). `product_images.sort_order` = record order.

### 4.6 Licence, attribution and provenance

- Assert per record: `licence.model.id = 'CC-BY-4.0'`, `author = 'Amazon.com'`, `changes = BULK_CHANGE_NOTICE` (a compiled constant; a test asserts it equals
  `changeNotice` of the policy file whose sha is `BULK_REVIEWED_PINS.policySha256`), `licence.appearance = null`, the gate row carries the information
  `numeric_gate_only`; every image licence the same id/author/changes (`licence_*` codes on failure).
- `catalog_source_models.licence/attribution/licence_id/licence_url/author/changes` from the record (as the seed); `derivation` JSON =
  `{ mobile, gate: { profile, policySha256, front, appearance, frontUnscreened } }` so the credits view and audits can never read "reviewed".
- The vendor description already carries the dataset credit; the per-product credit line, licence link and change notice come from the existing 05b2 surface
  (verified on 20 products in 05f4).

### 4.7 Apply (`apply --kind bulk`, worker)

Mirrors attach (`attach.ts`), not the seed's single transaction:
1. Inputs verified and the plan recomputed outside any transaction; `planSha256` must equal `--plan-sha256` (`plan_stale`), no BLOCK.
2. `--max-chunks N`; more than one chunk in a run requires `--after-canary <batchId>` naming a committed, not rolled back `BULK_ABO` batch with
   `counts.canary = true` and the same `selection_sha256` (`canary_required`, `canary_unacknowledged`).
3. Per chunk: HEAD every object of the chunk's CREATE records through the public URL (length; sha256 metadata via the store) before BEGIN
   (`public_object_preflight_failed`); then one `transaction()` (advisory lock, `lock_timeout 10s`, `statement_timeout 300s`, database re-asserted),
   halt latch checked (`bulk_halted`), the chunk's slice re-planned with `FOR SHARE` and compared with the approved slice (`plan_stale`, the chunk writes
   nothing; earlier chunks stay committed), one `catalog_import_batches` row `kind = 'BULK_ABO'` per chunk (`plan_sha256`, `upload_plan_sha256`, the run-2
   shas, `selection_sha256` = r4 bulk sha, `metadata_sha256`, `counts = {CREATE, NOOP, chunk, chunks, canary}`), `insertRecord` per CREATE (unchanged
   column contract, image count 2..4), moderation marked as in the seed.
4. Rerun after a stop: `plan` again (the committed records are now NOOP, so the sha differs), owner checks the counts, `apply` with the new sha (create-only,
   a NOOP chunk writes no batch row).
5. Exit codes as the seed: 0, 2 BLOCK/stable error, 3 CONFLICT, 4 `plan_stale`, 5 `unexpected_target`.

**Transaction sizing.** Per product ≈ 6 + 2k statements (products, assets_3d with a ~2.8 kB height map, 2 provenance rows, k images x 2, the moderation
update; k = 2..4), so a 500-product chunk is ≈ 5,000-7,000 single-row statements. Acceptance (DB check, 7.3): a 500-product chunk commits in ≤ 60 s on the
local e2e Postgres; if the server rehearsal (8, G-B1) measures more than 60 s, the chunk size is lowered (plan option `--chunk-products`, re-plan, new sha)
because the chunk holds `FOR SHARE` on category/rule/vendor rows for its duration (admin edits of those rows wait).

### 4.8 Upload (`upload --kind bulk`)

- Same object keys and immutability rules as the seed (deterministic uuid5 keys; `If-None-Match: *`; never overwrite; never delete).
- `--chunk K` (or all chunks in order); per chunk: HEAD-classify **in parallel** (concurrency ≤ 8, new; the seed's sequential `classifyObjects` stays for the
  seed path), PUT missing at concurrency ≤ 8 under a global token-bucket cap of 50 requests/s, HEAD-verify, write `out/upload-KKK.json` (keys, states,
  bytes, durations). Resume = rerun (equal objects are skipped). `object_exists_different` stops the run.
- **Size**: objects = Σ(1 primary + 1 mobile + k images). From the seed's measured ABO average (2.32 MB per product with 2 images) 4,306 anchors are ≈ 10.0
  GB with 2 images and ≈ 17,200 objects; with up to 4 images up to ≈ 25,800 objects and ≈ 12 GB. `plan` prints the exact numbers (G-R1).
- **R2 inventory** before and after (runbook 1.6 method, read-only listing): before = 1,068 seed objects (+ `_probe/if-none-match` if present); after = before +
  the plan's object count; every plan key present with the planned length (the importer `report` re-checks by HEAD).
- **Cost note** (R2 public price list, to be re-checked at G-R1): storage ≈ $0.015 per GB-month above the 10 GB free tier (≈ 1-3 GB over it: ≤ $0.05 per month);
  ≈ 17-26k PUTs (Class A, $4.50 per million, free tier 1M per month) and ≈ 70-110k HEADs (Class B, $0.36 per million, free tier 10M); egress is free. Net:
  effectively free; no fal or other paid endpoint is involved.

### 4.9 Report, rollback, kill switch

- `report --kind bulk [--sample N]`: plan vs database vs bucket, as the seed `report` (`report.ts`), scaled: every plan key HEAD (parallel), N primaries
  fetched through the public URL and re-hashed; per-category product counts; `ok` only when everything matches.
- `rollback --kind bulk --batch <id> --plan-sha256 <batch plan sha>`: the existing `rollback.ts` path (`SEED_BATCH_KINDS` includes `BULK_ABO`), per chunk,
  newest first; an anchor with siblings or `catalog_source_families` is retained (`anchor_has_siblings`, 6a), any referenced product (favorite, design,
  inquiry) is retained and reported.
- Kill switch: `deactivate|reactivate --kind bulk --plan-sha256 <sha> [--batch <id>]` → products `INACTIVE`/`ACTIVE` (reversible, `changeStatus`), and a halt
  latch (`bulk-halt.<planSha>`, attach-latch pattern) that stops a running `apply` before its next chunk.
- R2 after a rollback: the objects stay (immutable, unreferenced); deletion is out of scope (Q4).

### 4.10 Capability and environment probes

- In `plan`: the 05f3a migration is applied (4.4); vendor bound; `vendor_free` plan exists; every anchor category exists, is a leaf, ACTIVE, with a rule.
- Wrapper (`infra/catalog-import.sh`, `--kind bulk`): same image checks as today; before `apply --kind bulk` the running `api` must be on this checkout's image
  (the `attach_capability_probe` image check). Family capabilities (`family-read@1`, `family-collapse@1`) are **not** required for wave 1 (anchors are standalone);
  they remain required for wave 2.

### 4.11 Rehearsal profile

New profile `live-rehearsal`: database `keyif_restore_rehearsal` on compose host `postgres` (the runbook 1.4 scratch name), bucket `renoda-demo` but only
read modes and `apply/report/rollback/deactivate/reactivate` (no `upload`, no `probe`: `unexpected_store`), public URL `https://assets.renoda.app`, `--ack`
rule as `live`, `CATALOG_IMPORT_REHEARSAL=1`. The wrapper builds its URL from the live URL by replacing only the database name and refuses if the result
equals the live URL. This lets the full canary + all-chunks apply, report, rollback and kill switch run against a restored live copy with the real (already
uploaded) objects, without touching the live database.

## 5. Parts

### 5.0 05f3-0 prerequisites (repo, pure; must land **before** the r4 freeze and run 2 of 05f2d)

a. `packages/catalog-manifest/data/category-roles-bulk-r1.json` = the widened table (raw sha `4adf8758...`), `BULK_REVIEWED_PINS.bulkRolesSha256`; the
   a09 CLI refuses a bulk run whose `--roles` sha differs (`bulk_roles_pin_mismatch`); **`verifyAttachInputs` recomputes the gate with the bulk roles**
   (fix for fact 11) and so does `verifyBulkImportInputs`.
b. `bulkReportBlock` gains `familiesSha256`, `publicNameOverridesSha256`, `rolesSha256` (only in bulk reports; seed and strict report bytes unchanged,
   tested: strict S run report sha `7c15cbcd...` still reproduces).
c. **Families follow-up (reviewer):** `SelectionR4FamiliesSchema.derivation` gains `familiesSha256`, which `loadSelectionR4Families` requires to equal
   `BULK_REVIEWED_PINS.familiesSha256` (`bb3419e5...`) and the run-1 report's `adapter.bulk.familiesSha256` (`selection_r4_families_source_mismatch`); the freeze
   tool takes families only from the run-1 report registry (never from `abo-families.json` directly); `variant-labels` is built from that families file
   (`derivation.familiesSha256` = r4 families file sha, existing check `family-attach-inputs.ts:148`); `verifyAttachInputs` additionally requires
   `report.adapter.bulk.familiesSha256 === BULK_REVIEWED_PINS.familiesSha256` (`attach_families_pin_mismatch`). Tripwire tests on a fixture with both families:
   B072C8Q9JB and B072FVHP11 are members of the kanepe family `abo:family:40cae941...` and of no `puf|...ottoman` family; a report built with the original families
   file is refused.
d. `BULK_RUN2_PINS` (`manifests`, `registry`, `report`, `dryRunReport`) as one constant that `FAMILY_ATTACH_PINS` and `BULK_IMPORT_PINS` reference.

Size S-M. Acceptance: manifest vitest, worker `src/catalog` tests, strict-proof test unchanged, typecheck/lint/prettier.

### 5.1 05f3-1 pure planner (`packages/catalog-manifest/src/bulk-import.ts`)

`verifyBulkImportInputs`, `BulkMetadataRecordSchema`, `deriveBulkMetadata`, `planBulkImport` (4.2-4.6), `BULK_IMPORT_PINS`, `BULK_CHANGE_NOTICE`,
synthetic fixture generator (reuse `packages/catalog-manifest/src/testing/bulk-synthetic.ts`). Tests in 7.1. Size M.

### 5.2 05f3-2 export, bundle shards, stage

`tools/catalog-cv2/export-cv2-05f3.py` (generalises `export-cv2-05b.py`: same refusals, streaming re-hash, deterministic ustar; input = run-2 manifests +
report + the anchor list, sha-pinned on the command line; output `bulk-export-NNN.tar` aligned with plan chunks, each ≤ 2 GiB and ≤ 20,000 members, plus
`bulk-export-index.json`); `bundle.ts` opens a list of shards (`bundle_shard_*` codes; per-shard caps unchanged); `stage --kind bulk` (height maps and
measured bounds for every anchor, sharp image check; refuses any pending mobile). Size M.

### 5.3 05f3-3 worker apply, CLI, wrapper, profile

`--kind bulk` for `verify`, `stage`, `plan`, `upload`, `apply`, `report`, `rollback`, `deactivate`, `reactivate` (4.7-4.11); `live-rehearsal` profile;
wrapper modes and help text; `cliFailure` prefixes (`bulk_`, existing). Size M-L.

### 5.4 05f3-4 upload at scale

Parallel classify, per-chunk upload with rate cap and summaries, parallel `report` HEADs (4.8). Size S-M (can merge into 5.3 if the architect prefers).

### 5.5 05f3-5 runbook and operation

`CV2-05h-ops-runbook.md` section 9 "Wave 1 bulk" (order of events, every command, expected outputs), then the server and live steps of section 8 under the
owner gates. Size S (docs) + operation.

## 6. Failure modes

| failure | detection | effect / handling |
|---|---|---|
| a pin is unset or differs | `bulk_pins_unset`, `input_pin_mismatch:*` | nothing read beyond the pin check, nothing written |
| run-2 report made with the repo roles or original families | `gate_recompute_mismatch`, `bulk_roles_pin_mismatch`, `selection_r4_families_source_mismatch` | refused before plan |
| Dalton sofas in the ottoman family | 05f3-0c tripwire and derivation check | refused at freeze, attach and bulk verify |
| 05f3a not live | `bulk_placement_migration_missing`, 19 `placement_anchor_not_allowed` | plan BLOCK, nothing written |
| slug collision with a live product | CONFLICT `slug_taken` | record skipped, exit 3, reported; resolution is a reviewed slug suffix rule (not automatic) |
| object at a key with other bytes | `object_exists_different` | upload stops; investigate; never overwritten |
| R2 upload interrupted | per-chunk summaries | rerun resumes (equal objects skipped) |
| chunk transaction too slow / lock timeout | `lock_timeout` / `statement_timeout` codes, chunk rolled back | earlier chunks stay; lower chunk size, re-plan |
| admin edits a category or rule during a run | per-chunk re-plan `plan_stale` | that chunk writes nothing; re-plan and re-approve |
| wrong data seen at the canary phone check | owner | `deactivate --kind bulk --batch <canary>` then `rollback`; fix inputs, new plan |
| a later chunk shows a systematic defect | owner / report | halt latch, `deactivate` the whole plan (all chunks), then decide rollback per chunk |
| wave 2 attached siblings and wave 1 must be rolled back | `anchor_has_siblings` retain | roll back the attach batches first (05v-6c) |
| the 267 seed records drift in run 2 | `seedBound` information line | reported to the owner; no write to the seed |
| disk on the server (export ~12 GB + stage) | `df` before export | base has 87 GiB free (run log); STOP below 30 GiB |

## 7. Test plan

### 7.1 Pure (05f3-0, 05f3-1)

Pins unset/mismatch per input; gate recompute equal with the bulk roles and refused with the repo roles; attach recompute fixed (regression for fact 11);
anchor-set rules (non-anchor, sibling of seeded, two models per key, r3 record, blocked record) each refused with its code; count tripwire; licence checks
(wrong id, author, changes, appearance present, `numeric_gate_only` missing, image licence differs); images 1 (refused), 2, 4, 5 (first 4 kept), duplicate sha;
`categoryRemap` with a bulk key; strict placement (DB rule without the anchor BLOCKs even when the bulk roles allow it); migration-missing BLOCK; chunking
deterministic (canary = 2 per category, ≤ 500 per chunk, plan sha changes with chunk size); plan sha stable under input reordering; 05f3-0b strict report
bytes unchanged; 05f3-0c Dalton tripwires; synthetic **5,000-anchor** scale test (time, RSS, plan JSON size recorded).

### 7.2 Worker unit (05f3-2..4)

Shard reader (caps per shard, cross-shard duplicate member refused, sidecar per shard); stage on a 3-shard synthetic bundle; upload: parallel classify,
rate cap honoured (fake clock), resume skips equal, `different` stops, request log has no DELETE/LIST; apply chunk logic with a fake client (canary rule,
`--after-canary`, halt latch, slice drift aborts only that chunk); profile `live-rehearsal` accept/refuse matrix (live URL refused, upload refused); wrapper
tests (`wrapper.test.ts`) for `--kind bulk` argument rules.

### 7.3 Database check (`apps/worker/test/catalog-import.db-check.ts` extended, `keyif_catalog_e2e`, local MinIO bucket `keyif-catalog`)

Synthetic 1,200-anchor bundle (3 chunks + canary): exact rows per table; NOOP rerun writes no batch; a manual edit (name, price) survives a rerun; a
conflicting slug is CONFLICT; two concurrent applies serialise on the advisory lock and the second gets `plan_stale` or NOOP; chunk 2 drift aborts chunk 2
only; rollback of the last chunk removes exactly its rows and keeps a product referenced by a favorite; deactivate/reactivate; a synthetic attach on one
anchor then rollback of its BULK chunk retains that anchor; time per 500-product chunk recorded (≤ 60 s). Fingerprints of unrelated tables equal before/after
(pattern `product-family.db-check.ts`).

### 7.4 Local operation and rehearsals

`keyif_catalog` local with a real subset (one shard copied from the server, about 250 anchors, owner scp) through plan, upload to local MinIO, apply,
report, phone check on the LAN (`ulass-macbook-pro.local`). Then the server rehearsal on the restored live copy (section 8 step 6).

### 7.5 Checks per part

Package/worker vitest, `tsc --noEmit`, eslint, prettier, Python `python3 -I -B -m unittest` for the exporter, `git diff --check`. No API/web/mobile e2e
unless a part changes them (none planned).

## 8. Rollout with owner gates (each gate is a separate owner "go"; no gate is permission for the next)

0. **G-0 r4 freeze (05f2d)**: 05f3-0 merged first; r4 frozen from the run-1 report with the amended families; run 2 admissible; pins filled; owner releases
   r4 with counts per category and the anchor total.
1. **G-M**: `CV2-05f3a` live (its own gates).
2. **G-D1 deploy** of the importer image (`main`, `infra/deploy.sh origin/main`), the runbook 1.5 rehearsal of `migrate deploy` as usual (no new migration in
   05f3 itself).
3. Server: owner scp of nothing new except the r4 files (in the image); `export-cv2-05f3.py` on the server writes the shards; `verify --kind bulk` and
   `stage --kind bulk` (no network, no DB).
4. **G-P plan (read-only, live)**: the owner checks: CREATE = r4 anchor count (expected 4,306 if r4 equals the preview), BLOCK 0, CONFLICT 0, NOOP 0;
   per-category counts equal the r4 table (e.g. kanepe 387, koltuk 386, sehpa 302, hali 269 ... yazi-tahtasi 2, ranza 1); chunks (canary ≤ 88 + n x ≤ 500);
   objects and bytes; `seedBound` = 267; vendor bound.
5. **G-R1 upload**: owner go with the plan's upload sha, object count, bytes and the cost line; `probe` repeated if more than a day passed; upload; R2
   inventory after = before + plan objects; `report` (bucket part) ok.
6. **G-B1 backup and rehearsal**: fresh manual dump (named, size and sha256 shown), restore into `keyif_restore_rehearsal`, `apply --kind bulk --profile
   live-rehearsal` canary then all chunks, `report` ok, timings per chunk, rollback of the last chunk and re-apply, kill switch round trip; scratch dropped.
   Owner sees: products 267 → 267 + N, `renoda-acik-katalog` 212 → 212 + N, batches = chunk count, `product_families` unchanged (0 new), placement rules
   unchanged during the import.
7. **G-A1 canary live**: `apply --kind bulk --max-chunks 1`; `report` ok; **owner phone check** (catalogue lists per category, 10 product pages with credit
   line, editor placement of one floor, wall, ceiling and surface item, mobile viewer).
8. **G-A2 rest**: `apply --kind bulk --after-canary <batchId>`; `report` ok; counts as in step 6 on live.
9. 05f4 verification (read-only), ClickUp note on z8tj1hpghp; then wave 2 (05f3b / 05v-6c runbook section 8) may start.

## 9. Open questions (with recommendation)

- **Q1 Images per product.** Seed: exactly 2. Bulk records carry the whole candidate image list. **Recommendation: up to 4 distinct images in record order**
  (more product photos per card, the 05f spec's "images 2-4"; ~+20% bytes). Alternative: exactly 2 like the seed (simpler schema, ~10 GB).
- **Q2 Canary composition.** **Recommendation: 2 anchors per category (≤ 88)**, so the phone check sees every category once; alternative: first 100 by key.
- **Q3 Rehearsal on a restored live copy with a `live-rehearsal` profile.** **Recommendation: yes** (it is the only way to measure chunk times and exercise
  rollback/kill switch on live-shaped data without touching live); alternative: `plan` only on the copy.
- **Q4 R2 objects after a rollback.** **Recommendation: leave them** (immutable, unreferenced, cents per month); a reviewed `purge-objects --profile live`
  is a separate decision if ever needed.
- **Q5 Moderation state.** Seed imports are marked moderated (not queued). **Recommendation: same for bulk** (numeric gates + owner sample sheets; the queue
  would otherwise hold ~4,300 items); provenance keeps "not reviewed".
- **Q6 Chunk size.** **Recommendation: 500 default**, lowered only if the rehearsal measures > 60 s per chunk.
- **Q7 Order with 05f3a and the live seed correction.** **Recommendation:** 05f3a first (alone), then wave 1, then the seed correction (19 items + kirlent
  default) as its own owner task before or after wave 2, never inside 05f3.
- **Q8 One shared run-2 pin set for wave 1 and wave 2.** **Recommendation: yes** (`BULK_RUN2_PINS`), so the two waves can never import from different
  run-2 reports.

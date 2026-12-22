# CV2-05b — Seed import: split of 05b–05h and the concrete spec of 05b

ClickUp z8tj1hpghp (subtask 4). Date 2026-10-27, base `5795212` (05a7d step S PASS). Revision 3: the independent architect review
(`CV2-05b-architect-review.md`, APPROVE WITH CLARIFICATIONS, F1–F24), the owner's answers to Q1–Q6 and the re-review of revision 2 (R2-1…R2-9) are folded in; the mapping table is at the end.
Status: **spec, approved by the re-review with clarifications now applied (R2-1…R2-5 here, R2-7…R2-9 as 05L requirements); 05b-1 is ready for dispatch. Nothing here has run, nothing is committed.** Docs only.
It does not touch `apps/api/src/products`/catalog surface work (CV2-03c is in progress), `CV2-03-assets-handoff.md` or `docs/tasks/catalog/assets/`.

Reads: `CV2-05-seed-import.md` (umbrella), `CV2-05-architect-review.md`, `CV2-05a-manifest-gate.md`, `CV2-05a-ai-server-runbook.md` §6,
`CV2-05a5-final-manifest-adapter.md`, `CV2-05a7d-selection-freeze-dry-run.md` §3, `CV2-05a7d-validation.md` (S PASS), AGENTS.md "Owner decisions
2026-10-27", plus the code named in the Appendix (names checked against the tree).

## 0. What the S result is, and what it changes

The S report (`7c15cbcd…dde9`, re-hashed from the scp copy): 285 records, **267 selected and admitted** (abo 212, renoda-fixture 27, renoda-sam3d 28),
`seedAdmissible` true, `seedBlockers` [], 66 distinct selected categories, 3 selected records whose mobile derivative is deferred to the worker
(`renoda-sam3d:basin-pedestal`, `…:coffee-machine-espresso`, `…:toilet-close-coupled`). Confirmed by the architect from `gate.records[].identity`:

- **267 selected records = 267 distinct families, one model each, exactly 2 images each** (534 image refs, 532 unique sha256; two ABO images are
  shared by two records each: `B073P5KN5N`/`B073P6HGMH`, `B073P5QKNH`/`B073P5YXDV`). The seed needs **no variants and no per-variant assets**:
  one Product + one Asset3D (version 1, current) + two ProductImage per record, a shape every consumer already supports (products without variants,
  nullable `variantId` in scenes; F23). The importer refuses any plan in which a family has more than one selected model
  (`multi_model_family_unsupported`); any sibling of a bound family is `family_has_unseen_child` until the variant contract (05v) exists. **The full
  ~7,500 import (05f) cannot extend these 267 products with their siblings until 05v is done**; this is stated in the 05b validation doc.
- Scale evidence: 212 ABO `dataset-attested-not-real-world-size`, 55 `owner-approved-measured-not-independent`, recorded verbatim per model.
- Public names are unique English debranded names; no Turkish copy, no description, **no price** (`indicativePrice` empty). Price and fixture type are
  B-side defaults (§2.6; owner Q1: the table needs no owner approval).
- 11 ceiling items (avize-sarkit 5, plafonyer 3, tavan-vantilatoru 2, davlumbaz 1), 54 wall, 26 anchor-SURFACE guests, 176 floor.
- `byteTotals` (all 285 records): primary 433,281,592 + mobile 82,770,116 + images 217,856,045 B, about 0.7 GB unique. **Not git-able**: the binaries are
  never committed; the importer metadata (no binaries) is (§2.15, owner Q5).

Deploy-path facts (verified by the architect; F3, F5):

1. `infra/deploy.sh` builds the images, runs `up -d`, waits for health. The only DB write it causes is `prisma migrate deploy` (the `migrate` service). It
   **never runs a seed or importer**. A live import is a separate operator step: a one-off container of the image `deploy.sh` built (profile `ops`),
   run through a wrapper (05h). Not a migration (no go-gate, no R2/bundle there), not part of `migrate`.
2. **Correction of revision 1:** the api image **builds today** (the architect ran `docker build -f infra/docker/api.Dockerfile` on a `git archive HEAD`, exit 0,
   arm64) and ships `@keyif/catalog-manifest` with `data/` (the package `files` field). The missing `COPY packages/catalog-manifest/package.json` is a latent
   hygiene gap (devDependencies resolved by hoisting luck), not a build failure. The real runtime gaps are: no `seed/catalog.json` in the image, `data/*` not in
   the package `exports` map (`ERR_PACKAGE_PATH_NOT_EXPORTED`), uid `app` (10001) vs a `0700` export directory owned by the operator, unset `IMAGE_TAG` for a
   hand-typed compose run, and no commit id in the image. Section 2.4/05h address each.

## 1. Split

Letters: 05b–05e keep the owner's letters; 05e is folded into 05d (F7). 05f is the owner-approved bulk ABO import (separate spec in progress). The two
parts that revision 1 called 05b2/05b3 are renamed **05g** (attribution) and **05h** (deploy readiness) to avoid colliding with the 05b sub-parts. Each part:
concrete spec, independent architect, Codex pane, reviewers (code; API-security where API/SQL/credentials; web/mobile where UI), fixes, scoped checks,
local commit. No part authorises the next.

| part | scope | writes | where | gate to start |
|---|---|---|---|---|
| **05b-1** pure plan | `seed-import.ts` + its own subpath export/tsup entry (R2-3), pins, `canonical-leaves.json`, embedded `seed-data.ts` (selection, roles, leaves, defaults; **no metadata**), defaults file, `verifySeedInputs`, `planSeedImport`, the **pure manifest-derived part** `deriveSeedMetadata` (R2-2), `assetFactsViolations` extraction in `gate.ts`, the Python export tool + tests | none (no DB, no storage, no bundle) | dev Mac; export tool run in the owner's server pane (read-only on assets) | spec re-reviewed (done, R2 applied) |
| **05b-2** schema, apply, rollback | migration `catalog_import_provenance`, profile guard, `snapshot`, `apply`, `rollback`, `deactivate`/`reactivate`, e2e DB-check on a synthetic 3-family bundle | local Postgres (`keyif_catalog_e2e` tests) | local | 05b-1 committed **and CV2-03c committed** (F12) |
| **05b-3** bundle, stage, generate, upload, local seed | strict tar reader, `measure`, `derive-mobile`, **`generate`: the bundle-dependent step that adds `height_map` and the 3 derived-mobile records and writes the committed `seed-v2-metadata.json` plus its pin (R2-2)**, upload, `report`, `local-seed` (metadata in git + R2 URLs/mirror, §2.15), local operation on `keyif_catalog` | local Postgres + local RustFS bucket | local | 05b-2 committed |
| **05g** attribution surface | API credit lines from provenance, web + mobile read-only licence views, contact CTA hidden when `inquiry=false` (F15); no editing | API/web/mobile code | local | 05b-2 committed and 03c committed (both edit `products.service.ts`; F12). **Required before any live publication** |
| **05h** deploy readiness | `infra/catalog-import.sh`, `importer` service in both compose files (profile `ops`), `ARG GIT_SHA`, Dockerfile `COPY` hygiene, in-image `verify --self-check` and `verify --smoke` (R2-5, §2.4), ops runbook incl. backup/restore commands, green `docker build` | infra + worker config | local | 05b-3 committed (and therefore 05b-2: the smoke and the `importer` service exercise its profile guard and apply code); owner confirmed run location (Q4, answered) |
| **05c** R2 upload | exactly the planned 1,068 objects (§3.1), `If-None-Match: *`, sha verified | R2 `renoda-demo` | **ai-server, owner pane, one-off container of the deployed image** | main deployed (G-D1), 05g and 05h done, owner go G-R1 |
| **05d** live DB import + verification (05e folded in) | read-only live plan/diff, manual backup + restore rehearsal, apply in one transaction, mandatory verification and ClickUp notes (§3.2) | live Postgres | same container/pane | R2 verified, G-B1, G-A1 |
| **05L** legacy replacement | reviewed mapping of the 45 Kenney products to v2 products, rewrite of every reference, then delete; legacy seed guard and the three legacy vendors (§3.3) | live + local Postgres, storage objects | importer container | 05d applied and verified, own spec + architect, G-L |
| **05f** remaining ABO (~7,500) | A's reviewed pipeline in bulk on the ai-server, numeric gates, admit/upload/publish ACTIVE, quarantine report, owner phone sample; **own spec** | out of scope here | | owner approved 2026-10-27; needs 05v for sibling variants of the 267 families |
| **05v** variant/sibling contract | same-parent variant assets/consumers/version contract (old umbrella 05c) | schema + consumers | local | not needed for the 267; needed for siblings in 05f |

Owner gates in order: **G-P1** push/PR/merge (owner's timing) → **G-D1** `infra/deploy.sh origin/main` (applies all pending catalog-v2 migrations to
live) → **G-R1** R2 upload → **G-B1** backup accepted → **G-A1** live apply → **G-L** legacy replacement/delete (§3.4).

## 2. CV2-05b in full

### 2.1 Exact inputs and pins

| artifact | sha256 | origin / how verified |
|---|---|---|
| S `dry-run/report.json` | `7c15cbcd527a3d01d014ae2b2e13e7e1c50f864bb08304829ee0b8e01d01dde9` | 05a7d-validation; re-hashed from the scp copy |
| S `dry-run/manifests.json` | `2d1b38d1ba0c937a4b6d85bb49b8de68f2b9465c77da8a24b3e168c8ce2eb749` | server `S-summary.txt`; **not yet in any committed doc**, no local copy; re-hash after scp; the architect saw it in the same summary |
| S `dry-run/registry.json` | `caa0e1c074bc0a1d872929a4c34a91f61f8b59170486e885a1d3b4ff8b05a5dd` | same |
| run | `A09_RUN=20261027T153706Z`; server `/home/ulas/catalog-inspect/a09-20261027T153706Z/dry-run/` | S-summary |
| inspector bundle | `f5c6a8c816b14df126b73bcf58f7e5b8d5de470288457d8dbe64c5ad953b78f7`, commit `7756073bd5e0ba6a46c7794b1b03072e2a3ed2df` | S-summary |
| selection r3 | `7e78ed6c3c40a8099bcc819c6781084a37376637a0f4fd3210faaa17b05dc9fc` | repo `packages/catalog-manifest/data/selection-r3.json`, re-hashed |
| selection r2 (base) | `036484754440a8826fe5ac442d4b50b7e6a0d5481b6bc2f057f012bbae779c2f` | repo `data/selection-r2.json` |
| K1 overrides | `7729cfe7fdfade471894a494fdf8a42dda877c28f2e3343041bd2d69c2242eba` | repo `data/category-overrides-r3.json` |
| SAM equivalents (pin only; the importer needs its sha, not its content; it lives in `docs/`, not `data/`) | `bdc60dc99891c6875c6ed635b4883bc503f983d9abd6898dc12cb2268f3063c2` | repo `docs/tasks/catalog/CV2-05a6-sam-equivalents.json` |
| role table, raw bytes | `2eb2704c4fe0034d3fdfdc045b5fbd83af5c1a390a3560d6dd557d0b2dff6fd9` | repo `data/category-roles.json` (= S input from `de7a812`) |
| role table, `stableJson(parsed)` (= `gate.categoryRolesSha256`) | `1972e8eafcfe00bcf485d264de3f998cb65dfb032161732161237a92336b6ca7` | recomputed locally |
| A final-v1 manifest / COMPLETED | `0ae2cb32d36c4c13d545fe93c4d0ad3b6dbcdf42bbe85e955fa74c14427a1f0f` / `acd6ee7d81de7fb25fb6a209883c452bcd7368256191c3e42cf724e23f3e379b` | report `adapter` |
| supplement manifest / COMPLETED | `d9395105692e775d785671fd2a57dd9c60773100041810987cdd8ff675a81f6f` / `4484829456ba153dbe70f625d0f70fe31b85f43e7262560e83791d7992eae6d9` | report `adapter.supplement` |
| `seed/catalog.json` | `462385fdc50af587a824499572eb18b575832ea20f4f2082a0c13158f8d30cc3` | repo; **not shipped in the image**: its leaf list becomes `data/canonical-leaves.json` (F4) |

**Chain of trust (goes into the validation doc):** manifests/registry/report hashes are server-computed (trust on first use of the owner's pane), then
re-computed locally after scp; the three are bound to each other by the pure recomputation below. Pins live in code as `SEED_IMPORT_PINS` (frozen,
next to `A09_REVIEWED_PINS`; same seam: a defaulted parameter, tests inject synthetic pins, no CLI flag changes it). The pins also include the sha256 of
`canonical-leaves.json`, `seed-import-defaults.json`, `selection-r2.json`, `category-roles.json` and, from the 05b-3 commit that adds it, the committed seed metadata (§2.15).

**`verifySeedInputs` (pure after the reads; runs in `verify`, in `generate` (05b-3) and in live `plan` when the run directory is mounted):**

1. sha256 of `manifests.json`, `registry.json`, `report.json` equal the pins (`input_pin_mismatch`).
2. Strict parse (`parseStrictJson`); `ManifestSchema` ×3; `RegistrySchema`; `SelectionSchema` + `loadPinnedSelectionRevision3` over the embedded r3/r2 bytes.
3. **Gate recompute:** `evaluateGate(manifests, selection, DEFAULT_LIMITS, roles, leaves, report.adapter.manifestSha256)` (call shape verified against
   `a09-cli.ts`; the last argument is the final-manifest sha, as in the CLI) must equal `report.gate` by `stableJson`; require `seedAdmissible`,
   `selectedCount === 267`, `seedBlockers === []`, `mobileDerivationPending === 3` with the three ids, `gate.selectionSha256` = pin.
   `inputPins.categoryRolesMatchesA` is `false` by design and is **not** checked. Failure = `gate_recompute_mismatch` (forces a new S run).
   `leaves` come from the embedded `canonical-leaves.json`.
4. **Identity check (F1; the registry covers ABO only):**
   - for each selected `abo` record: `familyKey` is a registry family, `modelId` is in its `members`, and `indexRegistry` passes (no model in two families);
   - for each selected `renoda-fixture`/`renoda-sam3d` record: recompute `` `${source}:family:${sha256(modelId).slice(0,32)}` `` (the formula of
     `a09-adapter.ts:514` / `adapters.ts:169`) and require equality with `record.familyKey`; require that **no registry row carries a non-`abo` source**;
   - synthetic-bundle tests cover each branch (registry member missing, wrong member, fixture key mismatch, registry row with a fixture source).
   - Naming: `familyKey` is the manifest-record field, `productKey` the `planIdentity` field. **The plan and the DB use `productKey`** (value = the
     record's `familyKey`; they are equal by `planIdentity`); the DB column is `product_key`. The registry's `originalKey` is stored as `family_original_key`
     for ABO only (NULL for fixtures/SAM).
5. Plan invariants: exactly one selected model per `productKey` (`multi_model_family_unsupported`); exactly two images per selected record with distinct
   sha256 and an allowed format (§2.4, F10); every `categorySlug` has a row in `seed-import-defaults.json`.

### 2.2 How the files reach the local machine

The manifests carry paths, hashes and measured facts, not bytes. The bytes live under the A roots on the ai-server (`~/catalog-assets`, `~/seed-abo`,
`~/seed-fixtures`, `~/seed-sam3d`, aliases `a09/catalog|abo|fixtures|sam`, runbook §6.0). Two transfers, both **owner scp**, sha-verified:

**A. Small inputs** (`manifests.json` 5.3 MB, `registry.json` 1.3 MB, `report.json` 1.6 MB):

```bash
export CV2_05B="$HOME/catalog-scratch/cv2-05b-20261027T153706Z"        # outside the repo, never in git
mkdir -m 700 -p "$CV2_05B"/in "$CV2_05B"/bundle "$CV2_05B"/out
scp "$INSPECT_HOST:catalog-inspect/a09-20261027T153706Z/dry-run/manifests.json" \
    "$INSPECT_HOST:catalog-inspect/a09-20261027T153706Z/dry-run/registry.json" \
    "$INSPECT_HOST:catalog-inspect/a09-20261027T153706Z/dry-run/report.json" "$CV2_05B/in/"
shasum -a 256 "$CV2_05B"/in/*.json      # must print the three pins of §2.1 before anything runs
```

**B. The asset bundle (about 0.7 GB) from `tools/catalog-cv2/export-cv2-05b.py`** (python3 stdlib, `python3 -I -B`, same hygiene as
`pack-cv2-05a7c.py`/`stage-cv2-05a7c.py`; scp'd with `cv2-05b-tools.sha256` and read in full by the orchestrator before it runs):

- Inputs: `--run-dir ~/catalog-inspect/a09-20261027T153706Z`, `--manifests-sha256`, `--report-sha256`, `--out` (a fresh `mkdir -m 700` directory; refuses an existing one).
- Selects `records[].selectedSeed == true`, collects the unique `{path, sha256, bytes}` of `primary`, `mobile` (skipping `{derivation:'worker'}`) and `images[]`.
- Maps `a09/<alias>/…` to host roots from a fixed allowlist; refuses `renoda-veri`, `..`, symlink components (`lstat` every component, `O_NOFOLLOW`); re-hashes every
  file while streaming and requires sha256 and size to equal the manifest (any mismatch aborts before writing). Never writes into the asset roots, never deletes,
  no network, no sudo.
- Output: `seed-export.tar` and `seed-export.tar.sha256`. Layout (F9): regular-file entries only, sorted, mtime 0, uid/gid 0, names `index.json` and
  `files/<sha256>`; content-addressed and de-duplicated; `index.json` maps sha256 → bytes → citing record ids/roles and the **image format** read from magic bytes.
- Owner scp of the tar into `$CV2_05B/bundle/`. The tar also stays on the server for 05c/05d.

No fal call, no re-inspection, no conversion on the server. The 3 derived mobile files (stage output) are produced on the Mac and travel to the server by owner scp
with an sha256 list; server-side `upload` re-hashes them against the plan's pinned sha256 (F8).

### 2.3 Design decisions (trade-offs named)

| # | decision | alternative and why not |
|---|---|---|
| D1 | **Deterministic ids**: Product/Asset/Image/Vendor ids are UUIDv5 of stable keys (`productKey`, `abo:model:<id>` + `:asset:1`, `<modelKey>:image:<sha256>`, `vendor:<slug>`) under one fixed namespace constant (about 15 lines on `node:crypto`). Ids are `TEXT` with no DB default; the architect found no UUIDv7-pinned validation anywhere, so v5 is safe. Gives object keys known before any DB, idempotent replanning, identical ids local/live. Gives up v7 time ordering of these 267 ids (nobody orders by id). | DB-minted v7 ids: a second mapping artefact between upload and import. |
| D2 | Importer in **`apps/worker/src/catalog-import/`**, plain `pg` + `@aws-sdk/client-s3`, compiled JS in the image. | `apps/api/prisma/*.ts`: not shipped in the image, no `tsx`. `apps/worker/src/catalog/**`: ESLint forbids `pg`, `@aws-sdk/*`, `dotenv`, `**/db*`, `**/storage*`, `**/config*`, `fetch` there; that rule is not weakened. Reverse rule added (inspector must never import the importer). The importer may import `catalog/inspect-core.ts` (F8). |
| D3 | One DB transaction per apply (about 1.1k rows), serialised by `pg_advisory_xact_lock`; all-or-nothing, no half-applied state. Objects upload before, separately. | Per-family transactions: resumable but partial seeds. |
| D4 | **Create-only.** Existing source-owned rows are never updated, deleted or resurrected (umbrella §4). Re-run = no-op (an all-NOOP apply inserts **no** batch row; F22). | Upsert/refresh: needs a baseline and re-moderation contract. |
| D5 | Object keys: `products/<productId>/assets/<assetId>.glb`, `…/<assetId>.mobile.glb`, `products/<productId>/images/<imageId>.<ext>` (repo convention). Immutability: `sha256` object metadata + `If-None-Match: *`; HEAD comparison on every rerun (`object_exists_different` = STOP, never overwrite). All under `products/` so the local bucket policy keeps working; no policy/CORS change. | Content-addressed shared keys: two ABO images are shared by two products and `StorageService.delete(key)` is key-based, so one product's removal would break the sibling. Cost: 4 shared-image refs stored twice. |
| D6 | **Provenance in new tables**, not columns on `products`. | `products` is hot and 03c is editing around it; licence JSON does not belong there. |
| D7 | The 3 pending mobile files are derived and measured **before** apply and gate it (05a3 §6). | `mobile:backfill` after apply cannot block or pin. |
| D8 | Imported products are created `ACTIVE` and pre-moderated (`moderated_version = content_version`, `moderated_at = now()`, `moderated_by_id` NULL). **Plain reading (F14):** visibility is `status = ACTIVE`, not deleted, not taken down and vendor `APPROVED`; `moderated_version` only silences the admin post-publication queue. So the owner's "ACTIVE immediately" **publishes all 267 at once**; a batch **kill switch** exists (`deactivate`, §2.4). | DRAFT + manual activation: no bulk admin action; the owner chose ACTIVE. |

### 2.4 Code to add or change (real paths, dependency order)

**Packages (pure)** `packages/catalog-manifest`

- `src/gate.ts`: export `dimsMatch` (private at line 68) and a pure **`assetFactsViolations(facts, role, originRule, limits)`** factored out of `inspectAsset`
  (no behaviour change; gate recompute test stays green) (F8). It covers bytes ≤ `maxFileBytes`, non-zero geometry, triangles/texture per role,
  `unreadableTexture` false, PBR (`everyPrimitiveHasMaterial`, not unlit, material/primitive counts), origin within `originEpsilonM` of the declared rule, and
  mobile bounds vs primary via `dimsMatch`.
- Move the pure `canonicalLeaves(categories, roles)` out of `apps/worker/src/catalog/a09-cli.ts` into the package (a09-cli imports it from there) so
  `catalog-import` never imports `a09-cli` (F4).
- `data/canonical-leaves.json` (new): the sorted leaf slug list. A package test asserts it equals `canonicalLeaves(seed/catalog.json, roles)` in the repo, so
  `seed/` need not ship. Sha pinned in `SEED_IMPORT_PINS`.
- `src/seed-data.ts` (generated, new): TS module **embedding the byte-pinned JSON** (`selection-r3.json`, `selection-r2.json`, `category-roles.json`,
  `canonical-leaves.json`, `seed-import-defaults.json`; in 05b-3 also `seed-v2-metadata.json`, §2.15) as string constants; the code hashes the embedded bytes against the pins, so
  there is **no runtime path resolution** (the `exports` map only exposes `"."`, and the existing repo-root-relative readers break under `/app/worker/dist`).
  A generator script and a test that fails if the module differs from `data/*` keep it honest.
- **Own subpath export (R2-3).** `seed-data.ts` and `seed-import.ts` are **not** exported from `src/index.ts` (the API and web builds also load `@keyif/catalog-manifest`
  and must not parse megabytes of embedded constants, duplicated in the ESM and CJS bundles). `package.json` gains `"./seed-import"` in `exports` (types/import/require), and
  `tsup.config` gains a second entry for it; the worker imports `@keyif/catalog-manifest/seed-import`. Tests: `dist/index.js` and `dist/index.cjs` contain none of the embedded
  constants and stay under their current size (assert a cap); the `seed-import` entry has a size cap too. **Hard cap for the committed `seed-v2-metadata.json`: 1.5 MB** (asserted
  in the 05b-3 test); only if it breaks the cap, `height_map` moves into a separate embedded entry. The embedded modules are never imported by the inspector bundle (`bundle-entry.ts`).
- `src/seed-import.ts` (new): `SEED_IMPORT_PINS`, `verifySeedInputs` (§2.1), `seedIds`, `seedSlug`, `seedObjectKeys`, `seedProductDefaults`, `deriveSeedMetadata`
  (pure, **manifest-derived part only**, §2.15; it cannot contain `height_map` or the derived-mobile records, which come from the bundle), `SeedMetadataSchema`,
  `SeedImportPlanSchema`, `planSeedImport({verified|metadata, snapshot})` (pure; per-record classification and a deterministic `planSha256`). Exported only through the
  `seed-import` subpath (R2-3). **The pin of the committed metadata file is added to `SEED_IMPORT_PINS` in the 05b-3 commit that adds the file, never earlier** (R2-2).
- **The plan carries keys only: no URLs and no environment-specific numbers; `planSha256` excludes URLs** (F6). The upload plan is `{key, sha256, bytes,
  contentType}` per object; `upload_plan_sha256` covers exactly that (F10).
- **Image format (F10):** derived from the verified bytes (sharp metadata `format`), allowed only `jpeg → image/jpeg, .jpg`, `png → image/png, .png`,
  `webp → image/webp, .webp`; anything else `image_format_unsupported`. Never from the manifest `path`. GLB content type `model/gltf-binary` (as `storage.ts`).
- `data/seed-import-defaults.json` (new, strict schema, sha pinned): per canonical leaf `{ fixtureType, priceTry: {min, max} }` for every leaf used by the 267 (66),
  plus the two vendor definitions. Price `= round(min + (max-min)*h, to 50 TRY)`, `h` = first 32 bits of `sha256(productKey)` / 2^32 (deterministic).
  Fixture map: `avize-sarkit → CHANDELIER`, `lambader → FLOOR_LAMP`, `masa-lambasi → TABLE_LAMP`, `duvar-aplik → SCONCE`, **`plafonyer → NONE`** (F13), all others NONE.
  Rationale (architect): `isHeightAdjustable` (`scene-engine/src/mountRules.ts`) pins a ceiling item only for `SPOT`/`LED_STRIP`; `PENDANT` is semantically wrong for a
  flush light and `NONE` is equally unpinned. **Follow-up outside 05b (recorded, not done here):** add a flush-category set to `mountRules.ts` (like
  `CEILING_HUNG_CATEGORIES` for `perde`) covering `plafonyer` and `tavan-vantilatoru`; until then those 5 products can be lowered in the editor, a known limitation,
  not an importer fault.
- Tests `src/seed-import.test.ts` (and gate tests for the extraction): per-input pin tamper, gate recompute mismatch, F1 identity branches, multi-model family,
  deterministic ids/keys/slugs/prices (golden values for 3 records), every §2.7 class, `planSha256` stability, URL-free plan, image-format derivation, embedded
  data equals `data/*`, canonical-leaves equals `seed/catalog.json`. Synthetic manifests from `src/testing/a09-synthetic.ts`.

**Schema and migration** `apps/api/prisma` (05b-2; only after CV2-03c commits; take a timestamp greater than the last committed migration, today `20261027213000`; never
edit 03c files; rebase `schema.prisma` onto the 03c commit and rerun the DB-check; F12. No DDL dependency exists, only textual and test-DB ordering.)

| table (`@@map`) | columns (ids `TEXT`) | constraints |
|---|---|---|
| `catalog_import_batches` | id, kind (`SEED`/`DEACTIVATE`/`REACTIVATE`), status (`APPLIED`/`ROLLED_BACK`), profile, tool_commit (from `GIT_SHA`, F5), plan_sha256, upload_plan_sha256, manifests_sha256, registry_sha256, report_sha256, selection_sha256, metadata_sha256, counts jsonb, ref_batch_id NULL, created_at, rolled_back_at | CHECK sha columns `^[a-f0-9]{64}$` (nullable where not applicable); CHECK kind/status |
| **`catalog_import_vendors`** (F2) | id, batch_id → `catalog_import_batches` **RESTRICT** (R2-1), slug UNIQUE, user_id UNIQUE → `users` RESTRICT, vendor_profile_id UNIQUE → `vendor_profiles` RESTRICT, created_at | a vendor is **bound** iff its slug is here with matching `user_id` and `vendor_profile_id`. Every `batch_id` is a RESTRICT FK and the batch row is kept after `ROLLED_BACK`. A real person bound later through the vendor flow (Q6) does not change this row |
| `catalog_source_products` | id, batch_id → batches RESTRICT, source, **product_key**, family_original_key NULL (ABO only), product_id | UNIQUE (source, product_key); UNIQUE product_id → `products(id)` **RESTRICT**; CHECK source in the 3, product_key `^<source>:family:[a-f0-9]{32}$` |
| `catalog_source_models` | id, batch_id → batches RESTRICT, source_product_id, model_key, upstream_item_id, asset_id, category_slug, mount, record_sha256, **private_name NULLABLE (R2-4; NULL for every row written by 05b)**, licence jsonb, attribution, licence_id, licence_url, author, changes, photo_provenance jsonb NULL, scale_evidence, derivation jsonb | UNIQUE model_key; UNIQUE asset_id → `assets_3d(id)` **RESTRICT** |
| `catalog_source_images` | id, source_model_id, sha256, role, product_image_id, licence jsonb, author, source_url, changes | UNIQUE (source_model_id, sha256); UNIQUE product_image_id → `product_images(id)` **ON DELETE CASCADE** (F16: vendor-products deletes `product_images` rows; the provenance row dies with the image and a re-apply classifies the record NOOP because the product is bound; RESTRICT stays on `product_id` and `asset_id`) |

Raw-SQL pitfalls: ids have no DB default, every `@updatedAt` column (`products`, `assets_3d`, `vendor_profiles`, `users`, …) is NOT NULL **without** a DB default, each
`product_images` insert fires `product_images_content_touch_trg` (bumps `products.content_version`; set `moderated_version` **after** the images), `price` is `NUMERIC(12,2)`,
`products_kind_shape` needs positive finite dimensions for OBJECT (met by the gate), and `search_vector` is trigger-maintained. **Schema-drift guard (F11):** the DB-check
introspects `information_schema.columns` for `users`, `vendor_profiles`, `products`, `assets_3d`, `product_images` and fails if any NOT NULL column without a DB default
is missing from the importer's `INSERT` column list; it also asserts the trigger-maintained values (`content_version`, `search_vector` non-null) after insert. It runs in
CI, so a future migration breaks CI, not the live apply.

**Worker (I/O)** `apps/worker/src/catalog-import/` (outside the restricted `src/catalog/**` glob)

- `profile.ts`: `resolveProfile(env, flags)`: profiles `local-catalog` (DB `keyif_catalog`, host localhost/127.0.0.1/`::1`, bucket `keyif-catalog`, `ASSET_PUBLIC_URL`
  ending in `/keyif-catalog`), `e2e` (`keyif_catalog_e2e`, same bucket) and `live` (DB name `keyif` read from `DATABASE_URL` in the container env, compose service host
  `postgres`, bucket `renoda-demo`, **`ASSET_PUBLIC_URL === 'https://assets.renoda.app'`**, `CATALOG_IMPORT_LIVE=1`, `--ack <first 12 hex of the plan sha>`). Mismatch = exit 5.
  Refuses `keyif_mobile`, `keyif_mobile_e2e`, `keyif_editor` and any unlisted DB name under every profile. **The importer refuses `live` unless the DB host is the compose
  service `postgres`** (prevents a tunnelled live connection from a laptop). After connecting it asserts `SELECT current_database(), current_schema(), inet_server_port()`
  equals the resolved profile (the URL parse is not trusted alone; local Postgres also serves the M7/M8 databases) and prints the three values and the bucket (never
  credentials) before the first write (F17).
- **URL construction (F6):** `url = ASSET_PUBLIC_URL.replace(/\/$/, '') + '/' + key` (the function `storage.ts#publicUrl` uses), at apply only. **Apply refuses to start unless a
  HEAD of one planned primary key through the public URL returns 200 with the expected length** (local and live; the local run needs the legacy bucket policy). The DB-check
  asserts every written URL equals `base + '/' + object_key`.
- `target.ts`: builds `pg.Pool`/`S3Client` from the resolved profile only; never imports `../config.js`, `../db.js`, `../storage.js`; no `.env` loading (the operator passes
  `node --env-file`).
- `bundle.ts`: strict ustar reader, **hand-written, no new dependency** (F9; `minimumReleaseAge` and the allow-list make a new dependency its own vetting): accepts only
  regular-file entries named `index.json` or `files/<64-hex>`, size caps, refuses PAX/GNU long names, links, devices, absolute paths, `..`, non-zero uid/gid/mtime and duplicate
  members; streams through sha256 (never buffers 0.7 GB); verifies every member against the manifests (`bundle_file_missing`, `bundle_file_extra`, `bundle_hash_mismatch`).
- `measure.ts` (F8, F18): measurement reuses `inspectModelInProcess`/`inspectImageInProcess` from `catalog/inspect-core.ts` (importing from `catalog/` is allowed). Integer facts
  (triangles, bytes, image width/height) must equal the manifest exactly, else `facts_mismatch`; float bounds within `1e-6`; the **manifest value is what is stored**; the
  re-measurement only detects a swapped file. `height_map` (not in the manifest) is stored from `computeHeightMap`; if it throws, `stage` fails `height_map_failed:<modelId>`
  (no silent NULL).
- `derive-mobile.ts` (`stage`): for the 3 `{derivation:'worker'}` records run `buildMobileDerivative(readGlb(primary), {maxTriangles: 25000, maxTexturePx: 1024}, bytes)` (as
  `tryBuildMobileDerivative`/`mobile-backfill.ts`), then apply `assetFactsViolations(facts, 'mobile', originRule, DEFAULT_LIMITS)`: bytes, geometry, triangles ≤ 25,000, texture ≤ 1,024
  and readable, PBR, origin, bounds vs primary. Failure = `mobile_derivation_failed:<modelId>:<code>`; output files get a recorded sha256.
- `snapshot.ts` (read-only target snapshot), `apply.ts` (§2.7), `upload.ts` (§2.12), `rollback.ts` (§2.12), `report.ts`, `mirror.ts` (§2.15), `cli.ts` (modes
  `generate`, `verify`, `stage`, `plan`, `upload`, `apply`, `rollback`, `deactivate`, `reactivate`, `report`, `local-seed`).
- **In-image smoke inputs (R2-5).** The `a09-synthetic` fixture of the package is not in any tsup entry, but `apps/worker` builds with plain `tsc` over `src/**`, so a worker-owned synthetic fixture ships:
  `apps/worker/src/catalog-import/testing/smoke-fixture.ts` (compiled to `dist/catalog-import/testing/smoke-fixture.js`; a 3-family synthetic manifests/registry/report/metadata set, with **synthetic pins injected** through the
  defaulted `pins` parameter; never part of any `exports` surface and never reachable from `catalog/` or `bundle-entry.ts`). Two DB-free modes: `verify --smoke` runs `verifySeedInputs` + `planSeedImport` on that fixture inside the built image,
  and `verify --self-check` hashes the **embedded** `seed-data` bytes against the real `SEED_IMPORT_PINS` (proves the image carries the reviewed data). 05h runs both in the built image.
- `apps/worker/package.json`: `"catalog:import": "node --import tsx src/catalog-import/cli.ts"`; DB probe via `vitest.catalog-import.config.ts` (pattern of
  `vitest.asset-target.config.ts`, explicit include `test/catalog-import.db-check.ts`, `fileParallelism: false`), outside default `vitest run`.
- `apps/worker/eslint.config.mjs`: add `**/catalog-import*` to the `src/catalog/**` restricted patterns; a block for `src/catalog-import/**` forbidding `dotenv`, `**/config*`,
  `**/db*`, `**/storage*`, `bullmq`, `ioredis`, Prisma and `fetch`, **except** `mirror.ts` (§2.15): a single reviewed file allowed to `fetch` only `https://assets.renoda.app/…`
  (https only, no redirects, size caps, sha-verified). The `bundle.test.ts` offline boundary stays green (the importer is not reachable from `bundle-entry.ts`).

**Tools** `tools/catalog-cv2/export-cv2-05b.py` + `test_export_cv2_05b.py` + `cv2-05b-tools.sha256` (§2.2).

**Not changed in 05b:** `apps/api/src/**` (no API behaviour; attribution is 05g), `packages/catalog-manifest/src/a09-*`, gate logic (extraction only), the legacy seed, `infra/` (05h).

### 2.5 Identity, keys and the vendor rows

- Namespace UUID: one literal constant in `seed-import.ts`, never changed.
- `productId = uuid5(NS, productKey)`, `assetId = uuid5(NS, modelKey + ':asset:1')`, `imageId = uuid5(NS, modelKey + ':image:' + sha256)`, vendor ids from `vendor:<slug>`.
- Slug: `slugify(publicName)` (ASCII, lower, ≤60) + `-` + 8 hex of `sha256(productKey)`; stable after creation; the provenance row, not the slug, is the identity.
- Vendors (CV2-00 §5b-3): `renoda-acik-katalog` ("Renoda Açık Katalog", ABO, description with "Model ve fotoğraflar: Amazon.com — Amazon Berkeley Objects, CC BY 4.0, düzenlendi") and
  `renoda-studyo` ("Renoda Stüdyo", fixtures + SAM, generated 3D). Each = one `users` row (`VENDOR_USER`, email `…@renoda.invalid`, `email_verified` true, a **valid**
  argon2id hash of a random secret that exists only inside `apply` (32 bytes from `crypto.randomBytes`, one fresh hash per vendor per apply, never stored or logged; 05b-3 review m9), so **until a person is bound nobody can log in**; an API test proves login returns 401, not 500), one `vendor_profiles` row (`APPROVED`, plan `vendor_free`,
  placeholder `tax_id`, **`contact_prefs = {"inquiry": false}`** until a person is bound, F15), no locations, plus one `catalog_import_vendors` row. **Owner Q6 (2026-10-27):** these are real vendor
  accounts that people will operate. `vendor_profiles.user_id` is required and unique, so the placeholder user stays the profile owner and a real person joins through the existing vendor membership flow
  (`vendor_members` / `vendor_invites`; the exact mechanism is fixed in the 05g/05d ops step, outside 05b). Binding a person is an ops step, not an importer mode. Product Q&A and reviews stay **open and visible**;
  the contact button follows the vendor setting: off until a person is bound, then the vendor turns it on.
- **Binding rules (F2):** bound iff slug present in `catalog_import_vendors` with matching ids. A same-slug/same-email user or profile without a binding = `CONFLICT vendor_unbound`;
  credentials and presentation of an existing account are never reset (the legacy seed resets them; the importer does not). A re-apply with vendors bound and products absent
  (after a rollback) re-creates products against the bound vendors. **A vendor that has a real person bound (any `vendor_members` row, a changed credential or any non-import activity) is never deleted or
  reset by `rollback`, re-apply or any importer mode** (Q6).

### 2.6 Mapping of each record to rows

Naming trap: `ProductKind.SURFACE` (finishes per m², 03c, publication closed) is **not used**; every import is `kind OBJECT`. "Surface" below is `AnchorType.SURFACE` (an object
standing on a host).

| manifest field | row field |
|---|---|
| `publicName` | `products.name` (debranded; empty `description`; `brand`/`sku`/`external_url` NULL; arrays empty; `currency` TRY; `is_bundle` false; `status` ACTIVE; `stock` NULL) |
| `categorySlug` | `products.category_id` via the target's `categories.slug` (must exist, be a leaf, `ACTIVE`) |
| `dimensions` | `products.width/depth/height` |
| `mount` | `products.anchor_type` (floor→FLOOR, wall→WALL, ceiling→CEILING, surface→SURFACE; the manifest `mount` already includes A's anchor and B's `mount_overridden`, e.g. the two microwaves floor→surface) |
| defaults | `products.fixture_type`, `products.price` (§2.4) |
| `primary` | `assets_3d`: `tier TIER1_TEAM` (as `admin-model-requests.controller.ts`), `source_format GLB`, `raw_object_key = glb_object_key`, `glb_url`, `triangle_count`, `file_size`, `bounds_*` (manifest values), `height_map` (measured), `version 1`, `status VALIDATED`, `is_current true`, `recess_depth`/`recess_shape` NULL |
| `mobile` | `assets_3d.mobile_glb_url` (264 from A, 3 from the derived files). **A missing mobile file blocks (default); a NULL `mobile_glb_url` is not authorised by the owner and is not an option in this spec** (F8) |
| `images[]` in manifest order | `product_images`: `sort_order` = index, `width/height` from the manifest (equal to measurement), `object_key`, `url`, `thumbnail_url` NULL |

Placement data (CV2-07/08/09a1):

- **Rule parity preflight (read-only):** every planned `anchor_type` must be in the `allowed_anchors` of the target's `category_placement_rules` row for its category. The architect
  verified `mounts ⊆ allowed_anchors` for every object leaf against `20261024100000_catalog_placement_rules` + `20261027200000_catalog_mount_widening`. A target without them gets
  `placement_rule_missing` and zero writes (CV2-12 F4: `placement_anchor_not_allowed` is no longer produced; the effective set is the rule UNION the record's own anchor). The importer never writes `category_placement_rules`.
- **Anchor-SURFACE guests (4 `ocak`, `lavabo`, `batarya`, lamps, microwaves, …):** ordinary CV2-08 guests. **Recessed mounting stays CV2-09 and inert** (`RECESS_ENABLED=false`):
  `recess_depth`/`recess_shape` NULL = inherit the category default (NULL for every leaf, verified) = ordinary. No manifest field carries recess data; none is invented. The DB-check
  asserts both NULL for all rows.
- **Wall (54) and ceiling (11):** anchor from `mount`; origin policy was gated. The importer does **not** run `normalizeGlb` (bytes are sha-pinned and final).
- Support capability (08a1) and recess hosts (09a1) are category-level and already migrated.

### 2.7 Idempotency and conflicts with existing rows

Plan phase classifies each record against the snapshot; **BLOCK** classes abort with zero writes, **CONFLICT** classes skip that record and make the run exit 3.

| situation | class | action |
|---|---|---|
| no provenance row, planned ids/slug free, preflights ok | CREATE | insert |
| provenance row exists, `record_sha256` equal, product/asset/images present | NOOP | nothing |
| provenance row exists, `record_sha256` differs | CONFLICT `source_revision_changed` | report only |
| family bound but the model unbound | CONFLICT `family_has_unseen_child` | report only |
| planned product id or slug taken by a row without provenance (legacy product, vendor product) | CONFLICT `id_taken`/`slug_taken` | never adopt |
| product deleted, INACTIVE, taken down, edited, re-priced after import | NOOP | admin/vendor edits, moderation, content versions are never touched; nothing resurrected |
| vendor/user with the planned slug/email without a binding row | CONFLICT `vendor_unbound` | never reset |
| category absent/not leaf/not ACTIVE; `vendor_free` plan absent | BLOCK | zero writes |
| rule row missing or anchor not allowed | BLOCK | zero writes |
| object exists with different sha256 (upload) | BLOCK `object_exists_different` | never overwrite |

Concurrency and isolation (F22): `pg_advisory_xact_lock(hashtext('catalog-import'))` serialises two imports; unique constraints are the backstop. The snapshot is taken before the
transaction, so **inside the transaction, after the lock, the importer re-reads the `categories`, `category_placement_rules` and `plan_definitions` rows used by the plan with
`FOR SHARE`** and recomputes the plan; a digest drift = `plan_stale`, no writes. An **all-NOOP apply inserts no batch row**, so "second apply = zero changes" holds on every table. The legacy
`prisma/seed.ts` re-run touches only its own 45 slugs and leaves importer rows byte-identical (DB-checked).

### 2.8 Mobile derivatives and the 3 `mobileDerivationPending` items

`stage` derives and measures the 3 files (D7, F8), writes them to `$CV2_05B/out/derived/`, records `{modelId, sha256, bytes, triangles, maxTexturePx, bounds}` in the plan and their keys in
the upload plan. A failure blocks the stage with the reason and **the owner decides**; the options are (a) drop that record by the equivalence rule (new selection revision and a new S
run), (b) A re-derives. (A third option, accepting a NULL mobile URL, is **not authorised** and is not offered until the owner confirms it.) `mobile-backfill.ts` is not used (it cannot gate).

### 2.9 Licence and provenance recording

Per model, unmodified except canonical JSON ordering: the model licence (`id`, `termsUrl`, `attribution`, `changes`, `author`, `sourceUrl`), the generator record (SAM endpoint
`fal-ai/sam-3/3d-objects`, terms URL, `LicenseRef-Meta-SAM`; fixtures CC0), the appearance attestation, SAM `photoProvenance` (CC-BY-4.0/2.0 source photo, author, changes,
`paintedInputRetained: false`; the photo is never published), per-image licence/role/sha256, the scale evidence label and the receipt hashes (inside
`record_sha256`'s JSON). **`private_name` is not stored (R2-4):** the un-debranded source name can carry brand tokens, so it stays out of git and the column is NULL; it remains in A's manifests on the server. CC0 of fixtures is never copied onto SAM or ABO rows. A record with an empty licence id, terms URL or attribution is refused (`licence_incomplete`; second line after
the gate). Receipts and any `private_name` are never selected by any public API (a contract test greps the DTO selects). **Nothing is exposed publicly by 05b; 05g adds the credit lines, and no live
publication happens before 05g.**

### 2.10 Local-only safety

Targets: `keyif_catalog` (operation) and `keyif_catalog_e2e` (tests), bucket `keyif-catalog` (local store is **RustFS**, `infra/docker-compose.yml`, not MinIO; F20), Redis not used. The guard of
§2.4 refuses everything else. Default of every mode is read-only (`generate`, `verify`, `plan`, `report`); `upload`, `apply`, `rollback`, `deactivate`, `reactivate`, `local-seed` need `--yes` and
the plan digest. Tests use synthetic families and test ids, clean up via `rollback --purge-objects` (local profiles only), never reset/reseed/truncate and never touch real A data.
**All fingerprints are scoped to the run's own ids or slug prefix, never whole tables, and DB-checks run one at a time** (advisory lock on the e2e DB, or the documented rule of
`asset-target.db-check.ts`'s `runId`), because 03c's `surface-admission.db-check.ts` uses the same database (F12). Real-data local application is an operation after reviews, not a test:
pre-apply `pg_dump` of `keyif_catalog` into scratch, `plan` read by the orchestrator, `apply`, §2.13 evidence. Scratch lives in `~/catalog-scratch/…` (0700, outside the repo); outputs `wx` 0600.

### 2.11 Operator sequence (local, bundle path)

```bash
cd /Users/ulasctmac/projects/keyif-catalog-v2/apps/worker
C="node --env-file=../../.env --import tsx src/catalog-import/cli.ts"
$C verify  --scratch "$CV2_05B"                                  # pins, gate recompute, F1 identity, bundle hashes; read-only
$C stage   --scratch "$CV2_05B"                                  # measure, derive 3 mobiles, write plan inputs
$C generate --scratch "$CV2_05B"                                 # height maps + derived-mobile records -> seed-v2-metadata.json (05b-3, committed after review)
$C plan    --scratch "$CV2_05B" --profile local-catalog          # snapshot of keyif_catalog; counts + planSha256
$C upload  --scratch "$CV2_05B" --profile local-catalog --yes    # local RustFS, HEAD-verified
$C apply   --scratch "$CV2_05B" --profile local-catalog --plan-sha256 <sha> --yes
$C report  --scratch "$CV2_05B" --profile local-catalog          # re-read DB + bucket, compare with the plan
```

Exit codes: 0 ok, 2 gate/pin/bundle failure (no writes), 3 conflicts, 4 stale plan, 5 unexpected target. Stdout: counts and stable error codes only.

### 2.12 Upload, rollback, deactivate

- **Upload:** `PutObject` with `ContentType`, `CacheControl: public, max-age=31536000, immutable` (as `storage.ts#putObject`), metadata `sha256`, `IfNoneMatch: '*'`; HEAD classification
  `missing | equal | different`, post-upload HEAD verification (length + metadata sha), no delete, no policy/CORS call, no bucket create. If RustFS rejects `If-None-Match`, the fallback is
  HEAD-then-Put with the documented race, decided by a probe test (F20: the probe targets RustFS locally and real R2 in 05c).
- **`rollback --batch <id>`** (single transaction, lock first): per batch product, count references in `designs.scene` (text search for the product id in the scene JSON), `favorites`,
  `inquiry_threads`, `interaction_events`, `product_reviews`, `product_questions`, `campaign_products`, `bundle_members` and **`model_requests`** (F19). Unreferenced products are deleted in
  dependency order (provenance rows, images, assets, products); the batch row becomes `ROLLED_BACK`. A referenced product is **kept and reported**. **Vendor rows (F2/F19):** `users`/`vendor_profiles`
  are deleted only if bound **and** with no remaining products, `inquiry_threads`, `store_reviews`, `vendor_members`, `campaigns` or `vendor_documents`, and never when a real person is bound (Q6). **Delete order for the
  RESTRICT FKs (R2-1), all in the one transaction:** `catalog_source_images` (also cascades with images), `catalog_source_models`, `catalog_source_products`, then `product_images`, `assets_3d`, `products`; for an eligible vendor
  `catalog_import_vendors` first, then `vendor_profiles`, then `users`. The `catalog_import_batches` row is never deleted (it becomes `ROLLED_BACK`). Objects are never deleted by `rollback`;
  `--purge-objects` exists for local profiles only and deletes exactly the keys of the batch's upload plan.
- **`deactivate --batch <id>` / `reactivate --batch <id>`** (F14): one transaction each, setting `status` INACTIVE/ACTIVE for exactly the batch's provenance-bound products; never touches
  `deleted_at`, moderation or content columns; recorded as a `catalog_import_batches` row (kind `DEACTIVATE`/`REACTIVATE`, `ref_batch_id`). This is the kill switch for a bad live batch (the admin UI
  has no bulk action). `deactivate --legacy-slugs` is **not** part of the plan any more (the legacy products are replaced and deleted, 05L).
- Full restore from the dump is the last resort (stop api/worker, restore, loses writes since the dump), so a live apply is followed at once by the §3.2 verification.

### 2.13 Acceptance tests (records go to `CV2-05b-validation.md`; split by sub-part)

**05b-1 (pure, vitest + python):** pin tamper per artifact (three files, selection, overrides, equivalents, role table, canonical-leaves, defaults); recomputed gate equals the
report on the synthetic bundle and differs when one record changes; F1 branches (ABO member missing/wrong, fixture/SAM key formula, registry row with a fixture source); multi-model family
refused; deterministic ids/keys/slugs/prices/fixtures (golden for 3 records, `plafonyer → NONE`); URL-free plan and byte-stable `planSha256`; image format derivation and `image_format_unsupported`;
`assetFactsViolations` parity with the gate on the existing gate fixtures; embedded `seed-data.ts` equals `data/*`; canonical-leaves equals `seed/catalog.json`; `deriveSeedMetadata` is deterministic and contains no `height_map`/derived-mobile/`private_name`; `dist/index.*` free of embedded data and size caps (R2-3); `dimsMatch` unchanged; export tool
tests (hash mismatch aborts without writing, symlink/`..`/`renoda-veri` refused, deterministic tar). `lint`/`typecheck`/`build`/`prettier`.

**05b-2 (DB-check on `keyif_catalog_e2e`, scoped fingerprints):** constraints (uniques, RESTRICT, the CASCADE of F16, CHECKs); the F11 column-introspection guard and trigger-maintained values;
apply of a synthetic 3-family bundle creates exactly the planned rows with the §2.6 mapping, `recess_*` NULL, `moderated_version = content_version`, `contact_prefs = {"inquiry": false}`, **every URL = base + '/' + object_key**;
second apply = zero changes and no new batch row; **apply → rollback → re-apply** with bound vendors and an **unbound same-slug vendor** (CONFLICT); manually edited/INACTIVE/soft-deleted product survives re-apply;
slug taken by an unbound product = CONFLICT; missing category = BLOCK with zero writes; two concurrent applies = one row set; rollback removes an unreferenced batch, keeps a referenced product (design, `model_requests`);
`deactivate`/`reactivate` change only `status`; image delete cascades its provenance row; legacy `prisma/seed.ts` re-run leaves importer rows identical; an existing `designs.scene` survives; login as an importer
vendor returns 401; profile guard accepts only the two local DB names and the resolved `current_database()/schema/port` check (F17), refuses `live` from a non-`postgres` host and a wrong `ASSET_PUBLIC_URL`/bucket (F6).

**05b-3:** `generate` is deterministic, the committed `seed-v2-metadata.json` equals its output for the real bundle, ≤ 1.5 MB, contains no `private_name`, server path, receipt or URL, and its pin is in `SEED_IMPORT_PINS`; a `local-seed` row has the same `record_sha256` as the live value; tar reader (flipped byte, symlink member, oversize, duplicate, `..`, PAX/GNU long name); measurement exactness (F18); mobile derivation pass/fail with a synthetic over-budget GLB and each
`assetFactsViolations` code; upload classifier without any delete call; the `If-None-Match` probe on RustFS (recorded); `mirror.ts` against a local fake HTTP server (sha mismatch, redirect refused,
non-allowlisted host refused, resume); lint boundary tests. **Operation evidence (real S data, local `keyif_catalog` only):** `verify` prints the three pins and the recomputation; export counts/bytes;
`stage` derived files with measurements; `plan` (267 CREATE on a DB without importer rows); `apply`; `report`: 267 products (212/27/28), 2 vendors, 267 assets (current, VALIDATED), 534 images, 267 provenance
models, 264+3 mobile URLs, every object HEAD-verified, 20 GLBs fetched through `ASSET_PUBLIC_URL` and re-hashed (preflight: a legacy object under `products/` is anonymously fetchable, F20); editor smoke of
one floor, one wall, one ceiling item, **one `plafonyer` (state the observed lower-ability behaviour, F13)** and one hob on a `tezgah` host; target print in the log; scratch not in git.

Scoped checks: `pnpm --filter @keyif/catalog-manifest test`, `pnpm --filter @keyif/worker test` plus the DB-check config, `prisma validate`, the migration applied on `keyif_catalog_e2e` with before/after
fingerprints of every existing table (preservation proof, never `keyif_mobile*`/`keyif_editor`), `pnpm lint`, `pnpm typecheck`, `pnpm build`, `prettier --check`, Python tests.

Reviews: architect on this spec (done, plus re-review of F1/F2/F4/F6); Code Reviewer per sub-part; API-security reviewer on the migration, RESTRICT/CASCADE, unusable credentials, DTO leak, profile guard (05b-2);
no web/mobile review in 05b (UI is 05g).

### 2.14 What 05b does not do

No R2, no live DB, no deploy, no push/PR, no fal call, no A regeneration, no variant/sibling import, no API behaviour or DTO change, no bucket policy/CORS change, no account/room seeding, no edit of the
legacy seed, no `category_placement_rules` change, no recess data, no attribution UI (05g), no legacy deletion (05L).

### 2.15 Local seed design (owner Q5: metadata in git, assets by public R2 URL)

Goal: a developer who clones the repo reaches the 267 seed products without a 0.7 GB repo and without a bundle.

**What is committed (no binaries).** `packages/catalog-manifest/data/seed-v2-metadata.json`, produced in **05b-3** by `cli generate` = the pure manifest-derived part `deriveSeedMetadata(verified)` (05b-1) **plus** the
bundle-dependent additions (`height_map` from `computeHeightMap`, and the three derived-mobile records from `stage`), and sha-pinned in `SEED_IMPORT_PINS` in the same commit (R2-2). Per record: `productKey`, ids (`productId`, `assetId`, `imageIds`), slug, `publicName`, category slug, dimensions, `anchor_type`, `fixture_type`, price, scale evidence, mount, object
**keys** (primary, mobile, images), per object `{sha256, bytes, contentType}`, measured asset facts (triangles, file size, bounds), `height_map`, image width/height, the licence/attribution block of §2.9
and `record_sha256`; plus the three input shas, `gate.report` sha and `selection` sha it was derived from. **Excluded (R2-4):** `private_name` (the un-debranded source name, which for ABO can carry brand tokens, would be published with the repo), server paths, receipts, A-internal evidence, URLs (F6). Only `publicName` and the licence/attribution
block are committed. **Size:** hard cap 1.5 MB (asserted in the test; measured size recorded in the validation doc; `manifests.json` is 5.3 MB for 285 records mainly because of receipts and artifact lists). Byte-stable (`stableJson`, prettier-stable).
**`record_sha256` (R2-4):** computed at generation from the full manifest record (which includes the private name and receipts, so the hash discloses nothing) and carried unchanged into every row, local or live, so a later live diff is meaningful;
the provenance JSON of a `local-seed` row is the **reduced form** (licence/attribution, no receipts, `private_name` NULL).
**Re-derivation (R2-2):** the file carries `derivedFrom.manifestPartSha256`, the sha of the pure manifest-derived part. A live `plan` with only the run directory mounted re-derives that part and compares **only this sub-hash** (and each `record_sha256`);
the full-file comparison needs the bundle mounted as well. The derived mobile files are **shipped artefacts pinned by sha256** (sharp/meshopt output can differ between arm64 and x86, so nothing may re-derive them on another machine); they travel Mac → server by owner scp
and are re-hashed against the metadata before upload. The metadata is therefore not a pure function of the manifests; it is the reviewed, pinned output of `generate`.

**How a clean checkout uses it.** New mode `cli local-seed` (script `pnpm --filter @keyif/worker catalog:import local-seed`, wrapped by a root script `pnpm seed:v2`); the ordinary `pnpm seed` stays the legacy seed
and CI keeps it. `local-seed` runs `plan` and `apply` from the **embedded metadata only** (no manifests, no bundle) with the same guard, create-only semantics and provenance tables (private name NULL, reduced provenance, same `record_sha256`), then makes the assets reachable
in one of two modes:

1. **`--assets mirror` (default).** `mirror.ts` downloads each object from `https://assets.renoda.app/<key>` (public R2, no credentials), verifies length and sha256 against the metadata, and writes it to the
   local RustFS bucket `keyif-catalog` under the **same key** with `If-None-Match: *` (resume = rerun; equal objects skipped). URLs in rows are then local (`ASSET_PUBLIC_URL` of the dev env), so the dev web/mobile
   apps work with no cross-origin setup. Optional `--only mobile` (mobile GLBs + images, about 0.3 GB) and `--limit <n>` for a small subset. The only network access is this file, allowlisted to that one host, https,
   no redirects, size caps (`ASSET_MAX_FILE_BYTES` + margin for GLB, a fixed image cap), streaming hash.
2. **`--assets remote`.** Rows carry `https://assets.renoda.app/<key>` directly; nothing is downloaded. **Constraint:** the R2 CORS rule only allows `https://renoda.app` and `https://m.renoda.app`
   (`docs/ops/deploy-ai-server.md` §2), so a browser on `localhost` cannot load GLBs via three.js loaders in this mode. Using it for local web development needs a live CORS change (an owner decision,
   FYI below); it is intended for API-only checks or an already-allowed origin. Not the default.

**Dependencies and order.** Mirror/remote modes need 05c done (the objects must exist on R2); until then the first local application uses the bundle path (§2.11) from 05b-3. The profile guard has a
`local-seed` variant: DB `keyif_catalog` only, never `e2e` with real data (tests use a fake HTTP server), and in `remote` mode the `ASSET_PUBLIC_URL` pin for the dev env is `https://assets.renoda.app`.
The metadata and the importer ship in the image too, so the live `apply` (05d) uses the same code path with `--assets none` (objects already uploaded by 05c).

**Interaction with the legacy seed (R2-4).** `pnpm seed:v2` followed by the legacy `pnpm seed` is safe today (the legacy seed touches only its own 45 slugs and its three vendors). After 05L deletes the Kenney products that stops being true; the guard that fixes it is a 05L requirement (§3.3, R2-7). `local-seed` is not documented as working until the `If-None-Match` probe on RustFS (§2.12) has run (R2-6). `--assets remote` stays out of every default script.

## 3. 05c–05d, 05L: scope, boundaries, gates, backup and rollback

### 3.1 05c — R2 upload of exactly the admitted files

- **Scope:** the objects of the 05b upload plan only: 267 primaries, 264 A mobiles + 3 derived mobiles, 534 images = **1,068 objects**, about 0.75 GB at most, key layout D5, bucket `renoda-demo`
  behind `assets.renoda.app`. `upload-plan.json` (`{key, sha256, bytes, contentType}` per object) is environment-independent; its sha256 is what the owner approves. Nothing else is listed, deleted,
  overwritten or reconfigured (no bucket policy/CORS/lifecycle, no other prefix).
- **Ordering note (F24):** objects become publicly reachable at their deterministic URL as soon as 05c runs, before 05g's credit surface is deployed. They are unlinked (no product row) until 05d, so the
  "notices before publication" rule is met at product activation, not at upload.
- **Where:** the ai-server in the owner's pane, through `infra/catalog-import.sh upload …` (05h wrapper; one-off container of the image `deploy.sh` built, `--profile ops`, env from
  `infra/.env.production` read by compose, never echoed, bundle and plan mounted read-only, `--user "$(id -u):$(id -g)"` so the `0700` export directory is readable). The Mac never holds the R2 token and
  never uploads 0.7 GB. The plan files and the 3 derived GLBs move Mac → server by owner scp with an sha256 list; the server-side `upload` re-hashes the derived files against the plan.
- **Procedure:** (1) read-only `plan`: HEAD classification of all 1,068 keys (expect `missing`; `different` = STOP), count under `products/` before; **`If-None-Match` probe on real R2** with a throwaway
  key under a dedicated prefix (`_probe/`), part of the G-R1 approval and listed in the 05c report; the first HEAD's status on R2 is logged before the batch starts (F20); (2) owner go **G-R1** with
  upload-plan sha, object count, bytes, bucket; (3) `upload --yes`: `PutObject` + `IfNoneMatch '*'`, small fixed concurrency, resume = rerun; (4) post-verify: HEAD every key (length + `sha256` metadata),
  GET all objects server-side with sha256 re-check, unauthenticated HEAD through `https://assets.renoda.app/<key>` for all and GET for a sample of 25; (5) report.
- **Cost/limits:** about 1.1k write operations and 0.75 GB stored, expected inside R2's free allowance (re-check the current limits when requesting G-R1); the R2 token is scoped to `renoda-demo` write.
- **Rollback:** none needed for correctness (immutable orphans, nothing references them before 05d). Deleting is a separate list-driven owner-approved `purge` of exactly the plan's keys; the default is to
  leave them. A key that exists with other bytes is quarantined by name in the report, never overwritten.

### 3.2 05d — live DB import and verification (05e folded in)

- **Scope:** the catalog-v2 migrations are already live (G-D1). The apply writes: 2 users, 2 vendor profiles, the `catalog_import_vendors` rows, 267 products, 267 assets, 534 images, the provenance
  rows and one batch row. No category, plan, placement-rule, credential, room, bundle or design write. Existing live rows are never updated.
- **Family key and the live path (05b-3 review m10):** `local-seed` rows carry `family_original_key = NULL` (the registry's original key is never committed). The live apply must therefore run the **bundle path** (run directory and export tar mounted, where the key exists) or the owner must accept committing that key; `--assets none` with the embedded metadata alone would leave NULL family keys that 05v needs.
- **Prerequisites:** 05c verified; 05g deployed (credits visible, contact CTA hidden); 05h done; the live DB has the catalog-v2 migrations (preflight checks the tables, the 66 category leaves, rule parity,
  `vendor_free`); the importer vendor copy and the defaults-file sha in the go text.
- **Procedure:** (1) live read-only `plan` via the wrapper with the run directory mounted (re-derives the manifest-derived part and compares its sub-hash and every `record_sha256`, §2.15; add the bundle to compare the whole file): counts by class (expect 267 CREATE, 0 CONFLICT), planned ids/slugs,
  preflights, `planSha256`; (2) **manual backup (G-B1), a new procedure documented by 05h in `docs/ops/deploy-ai-server.md` (F21)**: `docker compose … exec -T postgres pg_dump -U keyif -Fc keyif > ~/backups/pre-05d-<UTC>.dump`,
  size and `pg_restore --list` check, and a **restore rehearsal into a scratch database** with `vector`/`postgis` available; the existing doc §5 describes only the daily `backup` service (plain SQL, `psql` restore),
  so `-Fc` is new; plus confirmation that the daily `backup` service uploaded within 24 h; (3) owner go **G-A1** quoting the plan sha, counts, backup file name+sha, the defaults-file sha and the sentence
  **"the 267 products become publicly visible immediately"**; (4) `apply --yes --plan-sha256 <sha> --ack <12 hex>` with `CATALOG_IMPORT_LIVE=1`, one transaction; (5) **closing verification (was 05e)**, mandatory
  and by an independent verifier: public API counts (products by vendor/category/status; 267 new; 66 categories populated), a product detail per source with credits, every one of the 534 image URLs and 267 primary
  GLB URLs HEAD 200 with the expected length, a 25-object GET re-hash, the 3 derived mobile URLs, `catalog_*` counts equal the plan, no CONFLICT, `moderated_version = content_version` for all 267, one placement check
  per anchor (floor/wall/ceiling/guest on a carrying host) in the web editor and one product on the mobile viewer, legacy seed products unchanged, `pg_dump` size before/after. Evidence in `CV2-05d-validation.md`;
  ClickUp status notes on the catalog-v2 subtask z8tj1hpghp only (AGENTS 2026-10-27).
- **Rollback:** (a) `deactivate --batch` immediately hides all 267 (reversible, `reactivate`); (b) `rollback --batch` while nothing references the new products removes unreferenced rows and keeps referenced ones;
  (c) a failed transaction wrote nothing; (d) last resort: restore the manual dump, accepting loss of writes since it. No apply during a demo (`docs/ops/deploy-ai-server.md` §5).
- **Refused states:** any CONFLICT or BLOCK; a stale plan; profile/ack mismatch; a live DB name other than `keyif`; a DB host other than `postgres`.

### 3.3 05L — legacy replacement (owner follow-up: replace the 45 Kenney products with similar v2 products, then delete)

Own concrete spec, architect review and gate (**G-L**); this section fixes the contract. Runs after 05d is applied and verified.

1. **Reviewed mapping, committed:** each of the 45 legacy products (slugs in `seed/catalog.json`) → the closest v2 seed product: same leaf category first, then nearest footprint/height, anchor-compatible
   (effective anchors, `packages/scene-engine/src/anchors.ts`). The table is committed (`packages/catalog-manifest/data/legacy-replacement-v1.json`, sha pinned) with a per-row reason, listed in the
   validation record, and reviewed (architect + orchestrator; the owner sees the list of rows with no good same-category match). A legacy product with **no acceptable target is reported and not deleted**.
2. **Reference inventory (read-only, per target DB):** every table/JSON holding a legacy product id: `designs.scene` items (`productId`, nullable `variantId`, `assetVersion`), `bundle_members`
   (legacy bundles and members), `favorites`, `inquiry_threads` (and any product snapshots stored with inquiries), `interaction_events`, `product_reviews`, `product_questions`, `campaign_products`,
   `model_requests`, `product_images`/`assets_3d` objects. A dry-run diff report is the input of the go.
3. **Rewrite:** saved-design items, bundle members and inquiry lines are rewritten to the mapped v2 product, keeping pose; `variantId` set to NULL (legacy variants are deleted), `assetVersion` to the v2 asset
   version (1); the scene is re-validated and re-supported/re-levelled through the engine; **a placement that becomes invalid is reported, not silently moved**; `designs.version`/`itemCount` handled through the
   same server rules as an edit. Reviews/questions/favorites on a legacy product follow the mapping or, where that is semantically wrong (a review of a different object), are reported for the owner instead of moved.
4. **Delete:** only after every reference is rewritten or the owner has accepted the report: legacy products, their variants/images/assets and their storage objects (`products/<slug>/<file>` legacy keys,
   deleted through a list of exactly those keys). A referenced row never disappears silently.
5. **Safety:** manual backup + restore rehearsal first (local: `pg_dump` of `keyif_catalog`); the same importer profile guards; a rollback is the dump restore, so rewrite and delete are separate transactions with
   a verification step between them. Local first (`keyif_catalog`), live only with G-L.
6. **Legacy seed is the re-creation vector (R2-7).** `pnpm seed` upserts the 45 slugs and resets the credentials of its three vendors to the former public dev vendor password; `docs/ops/deploy.md` documents it for first deploy and CI runs it. After 05L
   deletes the Kenney products, any rerun would resurrect them. The 05L spec must (a) make the legacy seed **refuse the live profile** (and any database that already has a `SEED` batch row in `catalog_import_batches`, unless an explicit
   legacy-acknowledge flag is given) or remove the Kenney products from the legacy seed for non-CI use, keeping CI green or migrating the CI tests that depend on them, and (b) decide the fate of the **three legacy vendors** (`lal-ev`, `mera-form`,
   `odak-nesne`): kept untouched, retired or deleted, and what happens to their public password. Default until the owner decides: kept, never reset by anything new; this is one of the points the 05L owner question will ask. The importer vendors of
   Q6 are unaffected.
7. **Inventory additions (R2-8).** The inventory also lists `product_variants` explicitly (scenes carry `variantId`, which the rewrite sets to NULL) and any **cached product snapshots** in saved designs or inquiries (name, price, size), not only ids; a
   rewrite refreshes or flags them. The **aggregates** on the mapped v2 product (`average_score`, `review_count`, `place_count`) must not absorb a legacy product's counts: they stay the v2 product's own.
8. **Size compatibility (R2-9).** "Nearest footprint" is not enough: a larger footprint at the same pose can collide. The 05L spec fixes a numeric rule (suggested: mapped width, depth and height each within 25 percent of the legacy product; otherwise the row
   is "no acceptable target"), so the "reported and not deleted" set is deterministic and reproducible from the committed mapping.
9. **Q6 consistency.** Saved designs, bundle members and inquiries that reference a legacy product are rewritten to the mapped v2 product; that product belongs to an importer vendor, which now may have a real person bound. Reviews and questions on a legacy
   product are not moved onto it unless the mapping marks them semantically equal; Q&A and reviews on the v2 products stay open as decided by the owner.

### 3.4 Owner gates and where push/PR timing is confirmed

| gate | decision | timing |
|---|---|---|
| G-P1 | push `feature/catalog-v2`, open the PR to `main`, merge | **owner's timing (confirmed 2026-10-27).** About 98 commits on `origin/main` `e1190a9`; independent of the unpushed M7/M8 branches. Before the PR: 05b-1/-2/-3, 05g, 05h committed and reviewed; CV2-03c state decided. Ask again when 05h is committed |
| G-D1 | `infra/deploy.sh origin/main` | itself a **live DB write**: `migrate deploy` applies every pending catalog-v2 migration (`20261022101000_catalog_v2_tree` is 647 lines, 405 of them UPDATE/DELETE on `categories`; plus support/recess/mount-widening/surface-draft/provenance); forward-only. Manual backup + restore rehearsal before, including a `migrate deploy` rehearsal on a restored scratch copy of the live dump; no deploy during a demo |
| G-R1 | R2 upload | owner go with upload-plan sha256, 1,068 objects, bytes, bucket, the `_probe/` key |
| G-B1 | backup accepted | before 05d apply |
| G-A1 | live apply | plan sha, counts, backup name, defaults sha, "publicly visible immediately" |
| G-L | legacy replace and delete | mapping, diff report, backup |

Local work (05b, 05g, 05h) needs no gate. Nothing here pushes, opens a PR, deploys, uploads to R2 or writes the live DB by itself.

## 4. Risks

| # | risk | mitigation / owner |
|---|---|---|
| R1 | api image lacks `COPY packages/catalog-manifest/package.json` (build passes today by hoisting luck; the architect's `docker build` exited 0 on arm64, the ai-server is likely x86_64) | 05h adds the `COPY`, shows a green `docker build`, ships the in-image smoke `verify` (F3/F4); `data/` already ships via `files` |
| R2 | G-D1 migrates live with ~98 commits before any import; forward-only | backup + restore rehearsal + `migrate deploy` rehearsal on a restored scratch copy (05h runbook) |
| R3 | ESLint boundary forbids the importer under `src/catalog/**` | D2 separate directory + reverse rule; `mirror.ts` the single reviewed `fetch` exception |
| R4 | price table is invented indicative data (visible in cards) | owner Q1: no approval needed; defaults sha in the G-A1 text; app copy already says prices are vendor-supplied and indicative |
| R5 | the 3 derived mobile files may fail measurement again (A's derivation failed) | stage blocks; owner decides (§2.8); NULL mobile URL is not authorised |
| R6 | manifests/registry shas exist only as server-printed values | record in the 05b validation doc at first scp; re-hash locally |
| R7 | role table or gate change after S invalidates the recomputation | intended (`gate_recompute_mismatch` forces a new S run); 03c must not edit `category-roles.json` |
| R8 | 03c edits `schema.prisma`/migrations/`products.service.ts` concurrently; both DB-checks use `keyif_catalog_e2e` | 05b-2 and 05g start after the 03c commit; scoped fingerprints; one DB-check at a time (F12) |
| R9 | `If-None-Match` unproven on RustFS and R2 | probes (§2.12, §3.1); fallback documented |
| R10 | near-duplicate images not detected; 2 images shared by two ABO products | stored per product (D5); reported, not blocking |
| R11 | scale of 212 ABO is dataset-attested, not real-world | recorded per model; no claim |
| R12 | SAM model terms and CC-BY credits must be visible before publication | 05g is a hard prerequisite of 05d; F24 ordering note |
| R13 | unusable-credential vendors could 500 the login path | fixed valid argon2id hash + API test |
| R14 | rollback cannot delete a product already placed in a design | by design (kept, reported); `deactivate` is the kill switch; immediate verification |
| R15 | pre-moderation hides these from the moderation queue; the 267 are public at once | D8/F14; go text states it; `deactivate` |
| R16 | no `AdminAuditLog` row (no actor) | the batch row (pins, counts, commit via `GIT_SHA`, profile) is the audit record; the architect may ask for an audit entry with a system actor |
| R17 (F15, Q6) | the two public vendor accounts are served by nobody until a person is bound | owner Q6: real vendor users are bound later through the vendor membership flow (ops step, 05g/05d); until then `contact_prefs = {"inquiry": false}` and no login; Q&A and reviews stay open and visible; 05g verifies web/mobile hide the contact CTA when `inquiry` is false; rollback/re-apply never touch a vendor with a bound person |
| R18 (F5) | live wrapper traps: unset `IMAGE_TAG`, tunnel overlay without `importer`, uid vs `0700` directory, no commit id, DB name source | 05h `infra/catalog-import.sh` (derives `IMAGE_TAG`, refuses a dirty tree or missing image, prints the image id, runs with `--user`), `importer` in both compose files, `ARG GIT_SHA`, live profile pins (§2.4) |
| R19 | local `remote` asset mode fails in a browser on localhost (R2 CORS allows only the two live origins) | default `mirror`; changing CORS is a live config change, not made here |
| R20 | the Kenney replacement rewrites user data | 05L own spec, reviewed mapping, dry-run diff, backup, report-not-move, G-L |
| R21 | 05f needs 05v for siblings of the 267 families | stated in §0; 05f is its own spec |

## 5. Owner questions

Q1–Q5 are **answered** (recorded below and in "Owner decisions"); nothing is re-asked. Applied: price table needs no approval (defaults sha still in the go text); Kenney products are replaced by a reviewed v2
mapping and then deleted (05L); the 267 go ACTIVE immediately and the rest of ABO is 05f (own spec); push/PR/deploy timing is the owner's and R2 + live import run from a one-off container in the owner's pane;
no dev bundle, metadata in git, assets by public R2 URL (§2.15). The owner did **not** authorise a NULL mobile URL; the default stays "block, owner decides".

**Q6 is answered** (2026-10-27, recorded at the end): the importer vendors are real vendor accounts to which a vendor user will be bound later; Q&A and reviews stay open and visible; the contact button is off until a person is bound
(§2.5, R17). Applied in §2.5, §2.12 and §3.3 (the 05L vendor rules). Nothing is open for 05b.

Open for the **05L spec** only (not now): what to do with the three legacy vendors and their public password, and with legacy products that have no acceptable v2 target (§3.3 items 1, 6).

FYI, no answer needed unless you disagree: (a) yerel `pnpm seed:v2` varsayılan olarak varlıkları R2'den indirip yerel depoya yazar (R2 CORS'u localhost'a izin vermediği için doğrudan URL modu tarayıcıda çalışmaz; CORS'u
genişletmek canlı bir ayar değişikliği olurdu, yapmıyoruz); (b) `plafonyer`/`tavan-vantilatoru` tavan ürünleri editörde şimdilik aşağı indirilebilir, ayrı küçük bir editör işi önerildi; (c) `docker build` ai-server (x86_64)
üzerinde 05h'de ayrıca doğrulanacak.

## Appendix — names verified against the tree (2026-10-27)

- `packages/catalog-manifest`: `src/schema.ts` (`ManifestSchema`, `RecordSchema`, `ImageFactsSchema`, `CategoryRolesSchema`, `SelectionSchema`), `src/identity.ts` (`stableJson`, `sha256`, `planIdentity` → `productKey`/`modelKey`/`imageKeys`,
  `indexRegistry`, `createAboRegistry` ABO only, `RegistrySchema`), `src/gate.ts` (`evaluateGate`, `DEFAULT_LIMITS`, `MOBILE_BUDGET`, `boundsSize` exported, `dimsMatch` private at line 68, `inspectAsset`), `src/selection-r3.ts`
  (`A09_REVIEWED_PINS`, `loadPinnedSelectionRevision3`), `src/strict-json.ts`, `src/names.ts`, `src/a09-adapter.ts:514` (non-ABO family key formula), `src/testing/a09-synthetic.ts`, `data/*`; `package.json` exports only `"."`.
- `apps/worker/src/catalog/a09-cli.ts` (`runA09Mode`, `canonicalLeaves`; outputs `manifests.json` = array of 3 manifests, `registry.json`, `report.json` = `{gate, adapter, inputPins, processedFacts}`), `inspect.ts`/`inspect-core.ts`
  (`readUnderRoot`, `writeExclusive`, `writeOutputs`, in-process inspectors), `bundle-entry.ts`, `apps/worker/eslint.config.mjs`.
- `apps/worker/src/glb.ts` (`readGlb`, `writeGlb`, `inspectGlb`, `computeBounds`, `computeHeightMap`, `buildMobileDerivative`, `normalizeGlb`, `buildParametricBox`), `pipeline.ts`, `mobile-backfill.ts`, `storage.ts#putObject/publicUrl`,
  `test/asset-target.db-check.ts` + `vitest.asset-target.config.ts`.
- `apps/api/prisma/schema.prisma` (`Product`, `ProductVariant`, `ProductImage`, `Asset3D`, `CategoryPlacementRule`, `VendorProfile.contactPrefs`, `Design.scene`), migrations `20261003180000_moderation_placement_proxy_meshes`,
  `20261024100000_catalog_placement_rules`, `20261027200000_catalog_mount_widening`; `apps/api/prisma/seed/catalog.ts`, `seed.ts`; `apps/api/src/vendor/vendor-profile.controller.ts` (`contactPrefs`), `catalog/vendor-products.controller.ts`
  (image delete), `assets/object-promotion.ts`, `admin/admin-model-requests.controller.ts` (TIER1_TEAM), `storage/storage.service.ts`, `auth/password.ts`.
- `packages/scene-engine/src/anchors.ts`, `mountRules.ts` (`FLUSH_FIXTURES`, `CEILING_HUNG_CATEGORIES`); `apps/mobile/src/product/viewer.ts`.
- `infra/deploy.sh`, `infra/docker-compose.prod.yml`, `infra/docker-compose.tunnel.yml`, `infra/docker-compose.yml` (RustFS), `infra/docker/api.Dockerfile`, `docs/ops/deploy-ai-server.md`, `docs/ops/deploy.md`.
- `tools/catalog-cv2/pack-cv2-05a7c.py`, `stage-cv2-05a7c.py`, `cv2-05a7-tools.sha256`.

## Architect findings → section

| finding | summary | where applied |
|---|---|---|
| F1 | registry covers ABO only; check ABO via registry, fixture/SAM via formula; use `productKey` | §2.1 step 4, §2.4 (`product_key`), §2.13 |
| F2 | vendor binding table | §2.4 `catalog_import_vendors`, §2.5, §2.7, §2.12, §2.13 |
| F3 | Dockerfile builds today; add `COPY` hygiene, drop `data/` item | §0, §2.4/§1 05h, R1 |
| F4 | in-image inputs: canonical-leaves, embedded `seed-data.ts`, move `canonicalLeaves`, smoke `verify` | §2.1, §2.4, §1 05h, R1 |
| F5 | live wrapper script, `GIT_SHA`, compose in both files, uid, host check | §1 05h, §2.4 profile, §3.1, R18 |
| F6 | keys-only plan, live URL/bucket pins, public HEAD preflight, DB-check url == base/key | §2.4 profile + URL construction, §2.13 |
| F7 | split 05b into -1/-2/-3, fold 05e into 05d, rename 05b2/05b3 → 05g/05h | §1 |
| F8 | `assetFactsViolations`, reuse `inspect-core`, NULL mobile not offered, server re-hash | §2.4, §2.6, §2.8 |
| F9 | hand-written strict ustar reader | §2.2, §2.4 `bundle.ts`, §2.13 |
| F10 | image format from bytes, pinned in the upload plan | §2.4 |
| F11 | schema-drift guard in the DB-check | §2.4, §2.13 |
| F12 | wait for 03c, scoped fingerprints, serialised DB-checks, 05g after 03c | §1, §2.4, §2.10, R8 |
| F13 | `plafonyer → NONE`, flush-category follow-up, smoke includes a plafonyer | §2.4, §2.13 |
| F14 | `deactivate`/`reactivate`, go-text wording | §2.12, §3.2, §3.4, D8 |
| F15 | `contact_prefs.inquiry=false`, 05g CTA check, Q&A/reviews (answered by Q6) | §2.5, R17, §5 |
| F16 | CASCADE on image provenance FK | §2.4 table, §2.13 |
| F17 | `current_database()/schema/port` assertion | §2.4 profile |
| F18 | exact integer facts, manifest values stored, height-map failure fails stage | §2.4 `measure.ts` |
| F19 | `model_requests` in reference scan; vendor deletion conditions | §2.12 |
| F20 | RustFS, `_probe/` R2 probe, first HEAD log, public-fetch preflight | §2.10, §2.12, §3.1, §2.13 |
| F21 | `pg_dump -Fc` is a new procedure; 05h adds exact commands | §3.2 |
| F22 | all-NOOP apply writes no batch row; `FOR SHARE` re-read in the transaction | §2.7 |
| F23 | one model per family reading, siblings wait for 05v | §0 |
| F24 | R2 objects reachable before credits; unlinked until 05d | §3.1 |
| R2-1 | vendor rollback delete order, `batch_id` FKs | §2.4 tables, §2.12 |
| R2-2 | metadata is not a pure function of the manifests; `generate` and the pin move to 05b-3 | §1, §2.4, §2.11, §2.13, §2.15 |
| R2-3 | own subpath export + tsup entry, size caps (1.5 MB metadata) | §2.4, §2.13 |
| R2-4 | `private_name` out of git, nullable, `record_sha256` equal, reduced provenance, legacy-seed interaction | §2.4 table, §2.9, §2.15 |
| R2-5 | named in-image smoke fixture and `verify --smoke`/`--self-check` | §2.4, §1 05h |
| R2-6 | `If-None-Match` probe before `local-seed` is documented; `remote` not a default | §2.15 |
| R2-7, R2-8, R2-9 | legacy-seed guard and legacy vendors; variants/snapshots/aggregates; numeric size rule | §3.3 items 6–8 |
| Owner Q6 | real vendor users bound later, Q&A/reviews open, contact off until bound | §2.5, §2.12, §3.3 item 9, R17, §5 |
| Owner Q1–Q5 + follow-up | price no approval; Kenney replaced then deleted; ACTIVE immediately, rest of ABO = 05f; timing + one-off container; metadata in git, assets by R2 URL | §1, §2.15, §3.3, §3.4, §5 |

## Owner decisions 2026-10-27 (answers to Q1–Q5)

- **Q1 price:** draft per-category TL min/max table with a deterministic per-product pick; the owner does **not** need to approve the table before live.
- **Q2 legacy 45 Kenney products:** **delete** them when the v2 seed lands (owner: "sil"). First list every reference (placed items in saved designs, bundles, inquiries, images, assets); rows without references
  are deleted with their storage objects; any referenced row is reported to the owner before deletion instead of breaking saved designs. Backup before the live run.
- **Q3 status:** the 267 go live **ACTIVE immediately**. The owner added "hatta diğer bütün ürünleri de al": read as the full ABO catalogue import (ClickUp z8tj1hpghp, ~7,500). A's final manifest holds only 285
  records, so the remaining ABO items need A's asset pipeline first; scoped as a follow-up (05f).
- **Q4:** yes. Push/PR/deploy timing is the owner's; R2 upload and the live import run in the owner's SSH pane from a one-off container of the deployed image (R2 key never on the Mac, 0.7 GB never round-trips).
- **Q5:** no separate dev bundle. Commit the small import plan / product metadata (JSON, no binaries) and let the local seed reference the assets by their public R2 URLs (download-on-demand or URL references).

### Owner follow-up 2026-10-27

- **Q2 refined:** the 45 legacy Kenney products are **replaced** by similar v2 seed products, then deleted. Build a reviewed mapping Kenney product → closest v2 seed product (same leaf category first, then nearest
  footprint/height, anchor-compatible). Every saved-design placed item, bundle member and cart/inquiry line that references a Kenney product is rewritten to its mapped v2 product (keeping pose; re-support/relevel
  via the engine; a placement that becomes invalid is reported, not silently moved). Only then are the Kenney rows and their storage objects deleted. The mapping table is committed and listed in the validation
  record; backup first.
- **Q3 confirmed:** the remaining ABO catalogue (~7,500) goes into the Cloudflare R2 bucket and the live catalogue (05f). Pipeline question answered to the owner; plan pending the owner's choice.
- **Q5 confirmed:** metadata in git, assets by public R2 URL.
- **05f approved (owner 2026-10-27: "evet, bu planla ilerle"):** run A's reviewed pipeline in bulk and automated on the ai-server for the remaining ABO catalogue (~7,500): numeric gates only (scale/origin/front,
  triangle/texture/size limits, mobile derivative, category mapping, images); passing items are admitted, uploaded to R2 and published ACTIVE; failing items stay quarantined and are reported; a random sample of
  admitted items goes on a private phone contact sheet for the owner to catch systematic errors. No paid API; server time only.

### Owner answer to Q6 (2026-10-27)

"Bakan o ürünlerin vendorleri vendor hesaplarından yapılacak. Onlara bir de vendor hesabı bağlayacağız. Soru cevap ve
yorumları kapatmayalım, o özellikleri de göstereceğiz."

- The two importer vendors ("Renoda Açık Katalog", "Renoda Stüdyo") are real vendor accounts that will be operated
  by people: the design must allow binding a vendor user to them later (login/credential and membership through the
  normal vendor account flow), not permanently non-loginable accounts. Until a person is bound, the account cannot
  log in; binding is an ops step outside 05b, recorded in 05g/05d.
- Product Q&A and reviews stay **open** and visible. The contact/inquiry button follows the normal vendor setting:
  off (`contact_prefs.inquiry=false`) until a vendor user is bound, then the vendor turns it on.
- `catalog_import_vendors` keeps the import binding; binding a person must not break rollback/re-apply rules
  (rollback never deletes a vendor that has a bound user or any non-import activity).

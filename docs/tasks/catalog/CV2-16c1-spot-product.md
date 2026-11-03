# CV2-16c1 — Renoda Stüdyo ceiling spots (Blender, CC0) and the object import kind

Status: SPEC rev 3 (2026-11-03), docs only; architect re-review approved (no further 16c1 changes). Rev 1 + architect review (APPROVE WITH CHANGES; every point re-checked against the code,
review log §10) + owner answers of 2026-11-03 (§0). Base `origin/main` f0fbe09a (PR #60, 16b1a merged).
ClickUp z8tj1hu4d0 (default spots), z8tj1hu16n (ceiling lighting); z8tj1hrf0t (recessed spot) is **not** in this slice.
Slice 1 of track 16c (`CV2-16-catalogue-completion-plan.md` §16c, origin paragraph amended by this spec). Size M. Prerequisite of 16c2.
Result: 2 sellable SPOT products of Renoda Stüdyo in `spot`, priced "tahmini", in the design cost, lit with a `Glow` mesh.

## 0. Decisions in force
- Owner 2026-11-03 (z8tj1hu4d0): spots Blender-generated CC0 on the ai-server, sold as Renoda Stüdyo, price "tahmini"; the 16c2 default
  is the **slim Ø100 surface spot**; 16c2's count comes from a lux target; no ambient-light increase.
- Plan 0a/0b/0c: Blender only as a build tool on the ai-server; spot = PIECE; ≤50k tris/2048 px primary, ≤25k/1024 mobile; `Glow`
  mesh for SPOT; recessed items wait for 04g. Live writes only via `main` + `infra/deploy.sh origin/main`, backup first, owner go per gate.

## 1. Verified facts (f0fbe09a)
| Fact | Where |
|---|---|
| `spot`: object, ceiling only, `originRules.ceiling` null for the three legacy sources (pinned) | `packages/catalog-manifest/data/category-roles.json:428` |
| `spot` defaults: SPOT, band 100–800 TRY | `packages/catalog-manifest/data/seed-import-defaults.json:490-496` |
| `renoda-blender` is an allowed CV2-16 source (CC0, generated, `renoda-studyo`) | `packages/catalog-manifest/data/sources-cv216.json:16` |
| A-09 gate: `role_unsupported` `:281`; brand/name checks `:284-291`; origin via A-04-receipt-bound `originPolicy` else role rule `:393-402` | `packages/catalog-manifest/src/gate.ts` |
| `assetFactsViolations` (bytes, tris, texture px, PBR, origin) is reusable | `gate.ts:83-125` |
| Product has no lumen/beam column | `apps/api/prisma/schema.prisma:589-650` |
| Renderer ignores lumens: every SPOT = 6 cd × gain 0.9, 50° half-angle, penumbra 0.25; colour from `colorTemp` override or `#fff2d6` | `packages/scene-engine/src/lighting.ts:62-69,154,159,173-174,440-458` |
| SPOT is flush-pinned; 54-B slab recess ≤ min(0.1 m, height − 2 mm) — no hole | `packages/scene-engine/src/mountRules.ts:30,41,55-59,76-100` |
| `Glow` mesh keeps the 1/0 emissive convention, no map glow, no proxy | `apps/web/src/editor/three/fixtureEmission.ts:28,48-51`; `PlacedItemMesh.tsx:101-116` |
| Dev-seed precedent `buildSpot` (open cylinder + `Glow` disk, bottom-centre) | `apps/api/prisma/seed/generateFixtureModels.ts:50-52,146-166` |
| Worker GLB path keeps node names (`dedup`, `prune`; `simplify` only over budget) | `apps/worker/src/glb.ts:7,104,148`; `catalog-import/derive-mobile.ts:20-37` |
| Insert contracts: `assets_3d`, `product_images`, `catalog_source_models` (19 columns), `catalog_source_images` (bulk pattern); per-kind `catalog_source_products:surface` | `apps/worker/src/catalog-import/apply.ts:70-209`; `bulk.ts:465-482,525-545` |
| `catalog_source_models`: `licence`, `attribution`, `licence_id`, `licence_url`, `author`, `changes`, `scale_evidence`, `derivation` NOT NULL; models/images/assets FKs ON DELETE RESTRICT | `apps/api/prisma/migrations/20261028090000_catalog_import_provenance/migration.sql:24-38` |
| Rollback: surface branch deletes only textures/source product/images/product (`:205-216`); the model-bound branch deletes source images → models → source product → images → assets → product, retaining referenced products (`:196-233`); `changeStatus` binds via `catalog_source_models` unless `isSurfaceKinds` (`:412-416`); `isSurfaceKinds` = includes `BULK_SURFACE` (`:26`) | `apps/worker/src/catalog-import/rollback.ts` |
| A product referenced from any saved design scene is retained by rollback | `rollback.ts:196-204,260-283` (`scenesReferencing`) |
| Model credits only for `abo`, `renoda-fixture`, `renoda-sam3d` (Renoda's own CC0 output is not credited) | `apps/api/src/catalog/credits.ts:20` |
| `priceIndicative` for importer-bound vendors ("Tahmini") | 16b1a §8; `apps/api/src/catalog/price-indicative.spec.ts` |
| 04g (ceiling recess host) behind `RECESS_ENABLED` (off), not started | `CV2-04-openings-and-legacy-products.md:185-192`; `products.service.ts:341` |
| Live `spot` holds 0 products | owner, z8tj1hu4d0 |

## 2. Products (2, surface-mounted; recessed waits for 04g)
A recessed spot needs 04g's ceiling cut-out (CV2-04 §6); 54-B only sinks a body into the slab, so it cannot back a "gömme spot".
**Surface spots go first**; L4 stays with 04g → 16e5.

| key (`renoda-blender:<assetId>`) | name (TR) | size | build | photometry (internal) |
|---|---|---|---|---|
| `spot-slim-100` (**16c2 default**) | Sıva Üstü İnce LED Spot Ø100 | Ø 100 × H 35 mm | low disc, 4 mm chamfer, opal `Glow` disc Ø 84 at y = 0.5 mm, facing −Y | 12 W, 1000 lm, 3000 K, 100° |
| `spot-cyl-90` | Sıva Üstü Silindir LED Spot Ø90 | Ø 90 × H 100 mm | open cylinder, inner reflector, `Glow` disc Ø 60, 10 mm inside the mouth | 9 W, 800 lm, 3000 K, 60° |

- Common: matte white housing (base 0.92, roughness 0.5, metallic 0); `Glow` emissive `[1, 0.93, 0.82]`, factor 1; factor-only PBR,
  no textures; Y-up, metres, front +Z, origin bottom-centre; 32 segments; ≤ 2,000 triangles.
- Listing (owner 2026-11-03: dimensions + "tahmini" only; photometrics internal): description "Sıva üstü LED spot, Ø 100 × 35 mm, beyaz. Renoda Stüdyo
  tasarımıdır. Fiyat tahminidir; kesin fiyat için teklif isteyin." No photometrics shown. Materials `["alüminyum"]`, colours `["beyaz"]`,
  style tags `["modern","minimal"]`; `spot`, CEILING, SPOT, PIECE; price by the CV2-16 band rule over 100–800 (`bulk-import.ts:719`),
  shown on the signed sample sheet. Black colourway later as a COLOUR variant.
- `DEFAULT_SPOT_PHOTOMETRY = {lumen: 1000, colorTemp: 3000}` in `object-import.ts` is the lux input of 16c2 (§2 there). With UF 0.5,
  MF 0.8 one spot gives 400 effective lm, i.e. 1 spot per 2 m² at 200 lx (≈ 1.41 m pitch, inside the owner's 1.2–1.5 m grid). **The
  renderer does not read lumens** (`lighting.ts:62-69`): the render keeps the fixed SPOT profile; 16c2 only sets `colorTemp 3000` on
  default spots so the light colour matches.

## 3. Generator — `tools/catalog-cv216/blender/gen_light.py` (repo, reviewed; run on the ai-server)
- One script for all of 16c; this slice implements kind `spot_surface` with the two profiles. Input `params-16c1.json` (strict); output
  per asset `<assetId>.glb`, `studio.webp`, `lit.webp` (1024², Cycles CPU, fixed seed/samples, procedural world) and `receipt.json`
  `{assetId, paramsSha256, scriptSha256, blender "4.2.3", imageDigest, outputs[{path, sha256, bytes}]}`.
- Run in the owner's SSH pane, no sudo: `docker run --rm --network none -v ~/catalog-gen/cv216-16c1:/work renoda/blender:4.2.3 blender -b
  --factory-startup -P /work/gen_light.py -- --params /work/params-16c1.json --out /work/out`; scp `out/` to the Mac and compare
  `shasum -a 256` on both sides (runbook §10.3 pattern). Bytes are pinned, never regenerated elsewhere.
- Licence: output CC0-1.0, author "Renoda", generator `gen_light.py (renoda/blender:4.2.3)`; no third-party inputs; Blender stays a
  build tool (plan 0c).

## 4. Import: `--kind object` (sibling of `surface`, model-bound like seed/bulk)
**Why a new kind.** Seed (05b) would re-pin the A-09 chain and needs an A-04 receipt (`gate.ts:395`); `bulk`/`attach` are ABO-only;
`surface` writes SURFACE specs and has no model rows. Later 16c waves reuse this kind.

**Manifest (`packages/catalog-manifest/src/object-import.ts`, subpath `./object-import`).**
- `ObjectSetSchema` (strict) `{schemaVersion 1, setId "cv216-16c1-spots", vendorSlug "renoda-studyo", records[]}`; frozen
  `data/object-set-cv216-16c1.json`, pinned `OBJECT_SET_PINS.c1 = {setSha256, verifyReportSha256}`.
- `ObjectRecordSchema` (strict): `source` (generated row of `sources-cv216.json`), `assetId`, `productKey`, `categorySlug`, `mount`,
  `nameTr` (≤ 120), `descriptionTr` (≤ 600), `materials`, `colours`, `styleTags`, `anchorType`, `fixtureType` (must equal the leaf
  default), `dims`, `price`, `primary`/`mobile` `{sha256, bytes, triangles}`, `images[2]` `{role studio_render|room_render, sha256,
  bytes, 1024, 1024, webp}`, `generator {script, scriptSha256, paramsSha256, image, receiptSha256}`, `licence`. **No origin field.**
- `OBJECT_ORIGIN_RULES = {'renoda-blender': {ceiling: 'bottom-centre'}}` — a reviewed code constant, part of the pinned set's verify
  report (changing it changes `verifyReportSha256`). Plan §16c origin paragraph amended (ADR, 2026-11-03).
- `DEFAULT_SPOT_ASSET_ID = 'spot-slim-100'`, `DEFAULT_SPOT_PRODUCT_ID = objectIds(<that record>).productId`
  (`uuid5("object:renoda-blender:spot-slim-100:product")`), `DEFAULT_SPOT_PHOTOMETRY`; 16c2 consumes them (mirror rule there §2.3).
- Ids `uuid5("object:<productKey>:…")` (product, asset, source product, model, images, source images); slug `seedSlug`; keys
  `catalog/objects/<source>/<assetId>/<sha256>.<ext>`.
- `verify` (offline) per record: bytes/shas; `inspectModelBuffer` facts; `assetFactsViolations(facts, role, OBJECT_ORIGIN_RULES[source][mount],
  DEFAULT_LIMITS)` (missing rule → `origin_rule_missing`); `dimsMatch(bounds, dims)`; mobile = `buildMobileDerivative(primary)` re-derived
  and sha-compared; **Glow rule** for SPOT/PANEL/LINEAR/LED_STRIP: node and mesh `Glow`, emissive ≥ 0.8, in both GLBs (`glow_missing`);
  **names**: `hasBrandToken(nameTr|descriptionTr)` → `brand_name`, lengths (as `gate.ts:284-291`).
- `planObjectImport` (pure): NOOP / CONFLICT / BLOCK / CREATE as 16b1a §4 (NOOP by `record_sha256`, live columns never compared;
  CONFLICT `id_taken`, `slug_taken`, `source_revision_changed`, `binding_inconsistent`); BLOCK adds `fixture_type_mismatch`,
  `mount_not_allowed`, `category_hidden`.

**Migration M5 `2026110312xxxx_catalog_object_provenance`** (additive, `lock_timeout 10s`, `--|` inverse, M4 pattern): batch kind
`BULK_OBJECT` (+ exactly-one assertion); `catalog_source_products` source CHECK += `renoda-blender` and key branch
`^renoda-blender:[a-z0-9-]{1,64}$` (lookup by name + `conkey`, RAISE otherwise, postcondition). Inverse refuses while object rows exist.

**Worker `object.ts` + `object-cli.ts`** — modes `verify`, `snapshot`, `plan`, `upload`, `apply`, `report`, `deactivate|reactivate|rollback
--wave|--batch`, and Mac-only `freeze` (writes the frozen set from `out/`; refuses live-class profiles).
- Apply, per CREATE record, in a chunk transaction (latch, locked re-plan, `plan_stale`; chunk 0 = canary; HEAD preflight before BEGIN):
  `products` (ACTIVE, OBJECT, TRY, CEILING, SPOT, dims, stock/lead NULL, `moderated_version = content_version` after the signed sheet);
  `assets_3d` (TIER1_TEAM, GLB, VALIDATED, current, v1, both URLs, bounds, `height_map` NULL, `recess_depth` NULL); 2 `product_images`;
  `catalog_source_products` through a new sibling contract `catalog_source_products:object` (same columns as `:surface`, which stays);
  one `catalog_source_models` row with **all 19 contract columns**: `model_key = productKey`, `upstream_item_id` NULL, `asset_id`,
  `category_slug`, `mount ceiling`, `record_sha256`, `private_name` NULL, `licence` JSON, `attribution "Renoda — CC0-1.0"`,
  `licence_id CC0-1.0`, `licence_url` CC0 deed, `author Renoda`, `changes "generated with gen_light.py"`, `photo_provenance` NULL,
  `scale_evidence "generator_params:<paramsSha256>"`, `derivation {generator, originRule, measuredBounds, receiptSha256}`; one
  `catalog_source_images` row per render (bulk.ts:534-545 pattern; licence CC0, author Renoda, `source_url` = `https://renoda.app/credits`).
- Rollback/kill switch use the **model-bound branches**: `OBJECT_BATCH_KINDS = ['BULK_OBJECT']`; `isSurfaceKinds` stays BULK_SURFACE-only,
  so `changeStatus` binds via `catalog_source_models` (`rollback.ts:412-416`) and `rollback` takes the seed delete order with retain
  (`:196-233`). Mixed `BULK_OBJECT`+`BULK_SURFACE` kinds → `invalid_arguments` (as `:167`). `--purge-objects` refused.
- Reused unchanged: `transaction`, `insert`, `uploadObjects`/`putVerified`, `preflightObjects`, latch prefix
  `catalog_import.object_halted.<set>.<report>`, `scratch` profile; `REHEARSAL_KINDS` + `object`. Wrapper: `--kind object` with surface rules.

## 5. Changes by file
| File | Change |
|---|---|
| `tools/catalog-cv216/blender/gen_light.py`, `params-16c1.json` | generator (`spot_surface`) |
| `packages/catalog-manifest/src/object-import.ts` (+ test), `data/object-set-cv216-16c1.json`, `package.json`/tsup subpath | §4 manifest, constants, pins |
| `apps/api/prisma/migrations/<M5>/migration.sql`, `schema.prisma` | M5 |
| `apps/worker/src/catalog-import/{object,object-cli}.ts` (+ tests), `cli.ts`, `apply.ts` (`:object` contract), `rollback.ts` (`OBJECT_BATCH_KINDS`, mixed-kind refusal), `profile.ts` | §4 |
| `apps/worker/test/run-catalog-object.cjs` | scratch runner (pattern `run-catalog-surface.cjs`) |
| `infra/catalog-import.sh`, `wrapper.test.ts` | `--kind object` |
| `apps/api/test/fixtures/chain-head.sql` / S3 row contract | `renoda-blender:x` accepted, `renoda-blender:family:…` refused |
| `docs/tasks/catalog/CV2-05h-ops-runbook.md` §11; `CV2-16-catalogue-completion-plan.md` §16c origin (done in this rev) | wave, ADR |

## 6. Tests (writes only to `keyif_cv216_scratch_<hex>`)
1. Unit: schema, ids, pins, `OBJECT_ORIGIN_RULES` in the verify report; plan classes incl. CONFLICT on a manually created product with
   the same slug and on a foreign `catalog_source_products` key; NOOP with an edited live price; BLOCK codes; `verify` fixtures: origin
   off 5 mm → `primary_origin`; no `Glow` → `glow_missing`; brand token → `brand_name`; over-long name; mobile sha / dims mismatch.
   `rollback`/`changeStatus` with `['BULK_OBJECT']` take the model branch; mixed kinds refused. `gen_light.py --check-params` (no `bpy`).
2. Runner (scratch DB, MinIO `keyif-catalog`, seed + bulk + family batch present): verify → plan (2 CREATE) → upload → canary (chunk size 1)
   → `--after-canary` → report (rows incl. 2 `catalog_source_images` per product, 19 model columns non-null where required) → plan
   (2 NOOP) → deactivate/reactivate `--wave` → rollback canary: deleted in model order, no FK RESTRICT error; a design-referenced
   product retained (exit 3) → re-apply. Faults: unknown source (CHECK), latch mid-run, hidden `spot`.
3. M5 on a restored copy: pre-existing rows' fingerprint unchanged; inverse refused while object rows exist; succeeds after rollback.
4. API e2e (3101, Redis 6, DB ≠ `keyif_catalog_e2e`): list/detail SPOT, CEILING, `priceIndicative`; asset URLs; model credits unchanged.
5. Playwright (web 5274 → 3101, desktop + mobile): place each spot; flush under the ceiling; lamp row; off → `Glow` emissive 0
   (uniform assertion); evening luminance rises when on; cost line "Tahmini" + price.

## 7. Rollout (runbook §11, each gate an owner go) and rollback
1. Server `gen_light.py` → scp → Mac `freeze`, `verify`; owner signs the sample sheet; frozen set and pins go into the PR.
2. G-D1: PR (M5, worker, wrapper, data) after 16b1a M4 is live; backup, restore and `migrate deploy` rehearsal with M5 fingerprint check.
3. Server `verify`, `plan` (2 CREATE); G-R1 `upload` (≈ 8 objects, < 2 MB) + public HEAD; G-B1 rehearsal on `keyif_restore_rehearsal`
   (plan, canary, after-canary, report, deactivate/reactivate/**rollback** `--wave`); G-A1 live canary, phone check, after-canary,
   report (2 NOOP); 16-0 audit `spot` ≥ 2.
- **Rollback window.** Once 16c2 ships, every new room's saved scene references the default spot, so `rollback` retains it
  (`scenesReferencing`, `rollback.ts:260-283`) — effectively retain-only. Therefore: rollback is rehearsed (G-B1) and the wave is
  accepted (G-A1 report + phone check) **before 16c2 deploys**; afterwards the kill switch is `deactivate` (and 16c2's own off switch,
  16c2 §5). R2 objects stay; code rollback deactivates first, M5 stays.

## 8. Acceptance
Two ACTIVE OBJECT products by Renoda Stüdyo in `spot` (SPOT, CEILING, "tahmini"), each with primary + mobile GLB carrying `Glow`, two WebP
images, source product, model and source-image rows; they place flush, light the room, glow when on, add to the cost; re-plan NOOP;
kill switch and rollback proven on the rehearsal copy; `CV2-16c1-validation.md` with day and evening screenshots.

## 9. Open questions for the owner
None. (Photometrics decided 2026-11-03: listing shows dimensions + "tahmini" only; W/lm/K/CRI are an internal note in the generator
params and `DEFAULT_SPOT_PHOTOMETRY`, and the lumen still feeds 16c2's placement count and low-light estimate.)

## 10. Review log
| # | Source | Finding | Resolution |
|---|---|---|---|
| 1 | Architect (B) | Object kind must use model-bound rollback/changeStatus; images provenance; 19 model columns | §4 worker; §1 rows verified (`rollback.ts:26,196-233,412-416`, migration `:24-38`); tests §6.1-2 |
| 2 | Architect (B) | No record-declared origin; code constant; derivation; ADR; brand/length checks | §4 manifest; plan §16c amended; `verify` names check |
| 3 | Architect (B) | Rollback retain-only after 16c2 | §7 rollback window |
| 10 | Architect | Keep `:surface`, add `:object` | §4 |
| 11 | Architect | `DEFAULT_SPOT_PRODUCT_ID` in `object-import` | §4; web cannot import `@keyif/catalog-manifest` (not a web dependency), so 16c2 mirrors it with a cross-package test |
| 12 | Architect | Realistic UF, renderer ignores lumens, colorTemp | UF 0.5, 1000 lm for the default, §2; 16c2 sets `colorTemp 3000` |
| 13 | Architect | Extra tests | §6 |
| — | Owner 2026-11-03 | Default = slim Ø100 | §0, §2, §4 constants |
| — | Owner 2026-11-03 | Listing = dimensions + "tahmini"; photometrics internal (still feed the lux estimate) | §2, §9 |

# CV2-16c1 — Renoda Stüdyo ceiling spots (Blender, CC0) and the object import kind

Status: SPEC rev 5 (2026-11-03): architect re-review of rev 4 (APPROVE WITH CHANGES) folded in, review log R5 (§11.10 is normative where
it differs from §11.1–11.8). Rev 4: owner amendment — standard sizes as family variants, §11 (supersedes the 2-product scope of §2/§8 and
the band price rule). Rev 3: architect re-review approved. Rev 1 + architect review (APPROVE WITH CHANGES; every point re-checked against the code,
review log §10) + owner answers of 2026-11-03 (§0). Base `origin/main` f0fbe09a (PR #60, 16b1a merged).
ClickUp z8tj1hu4d0 (default spots), z8tj1hu16n (ceiling lighting); z8tj1hrf0t (recessed spot) is **not** in this slice.
Slice 1 of track 16c (`CV2-16-catalogue-completion-plan.md` §16c, origin paragraph amended by this spec). Size M. Prerequisite of 16c2.
Result (rev 4): 9 sellable SPOT products of Renoda Stüdyo in `spot` shown as **2 catalogue cards** (slim Ø80–200, cylinder Ø60–110) with
a size picker, each size priced "tahmini", in the design cost, lit with a `Glow` mesh.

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

## 2. Products (surface-mounted; recessed waits for 04g; rev 4 sizes and prices in §11)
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
- **Rev 5 (R5.4): families.** Once 16c2 ships, the **slim family is retain-only** (every new room references `spot-slim-100`, and a family
  rollback is all-or-nothing). Rollback in practice = remove the cylinder family (its own batch) + `deactivate` the slim family's batch. The
  runbook runs `deactivate` first: a retained family's members otherwise stay ACTIVE.

## 8. Acceptance
(Rev 4: nine products in two families, §11.8.) Two ACTIVE OBJECT products by Renoda Stüdyo in `spot` (SPOT, CEILING, "tahmini"), each with primary + mobile GLB carrying `Glow`, two WebP
images, source product, model and source-image rows; they place flush, light the room, glow when on, add to the cost; re-plan NOOP;
kill switch and rollback proven on the rehearsal copy; `CV2-16c1-validation.md` with day and evening screenshots.

## 9. Open questions for the owner
None for rev 3; rev 4 questions are in §11.9. (Photometrics decided 2026-11-03: listing shows dimensions + "tahmini" only; W/lm/K/CRI are an internal note in the generator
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
| R5 | Architect re-review of rev 4 (APPROVE WITH CHANGES) | 1 family CREATE only if every member CREATE in its chunk; family rollback deletes only this batch's products, detaches a family with foreign members; 2 fold the `catalog_source_families` source widening into M5 (M5 only ever ran on dropped scratch DBs), no M5b; 3 family step before `anchorsWithSiblings`, handled ids excluded, attach ignore list; 4 slim family retain-only after 16c2, deactivate first; 5 one batch per family, slim = canary; 6 price constants + full table pinned; 7 per-size lumen map exported; 8 INACTIVE member is not drift; fresh scratch DB; 9 extra tests | §11.10 (normative), §7, runbook §11 |
| R4 | Owner 2026-11-03 | Standard sizes (slim 5, cylinder 4) as variants of one card per family; recessed stays 04g | §11: families via 05v tables (not `ProductVariant`, which shares dims), M5b widens `catalog_source_families` source, family-first all-or-nothing rollback, `spot-slim-100` id kept for 16c2 |

## 11. Rev 4 amendment (owner, 2026-11-03): standard sizes as size variants of one card per family

### 11.1 Decisions
- Standard sizes, not free-form: slim surface spot Ø80/100/120/150/200; cylinder spot Ø60/75/90/110. Each size has its own price
  ("tahmini") and internal lumen. Sizes are **variants of one card per family** (2 cards); the owner chose to add family support to
  `--kind object` first rather than ship separate cards. Recessed spot stays with 04g.
- **`spot-slim-100` keeps its assetId, productKey and id** (`uuid5("object:renoda-blender:spot-slim-100:product")`,
  `object-import.ts:108-113`), 1000 lm: 16c2's `DEFAULT_SPOT_PRODUCT_ID`, cap and lux formula stay valid. `spot-cyl-90` also keeps its key.

### 11.2 Verified facts (wt-16c1 at 1f0588c3; main unchanged for these files)
| Fact | Where |
|---|---|
| Size options cannot be `ProductVariant`s: variants share the product's fixed dims and asset (FR-VND-06; types MATERIAL/COLOUR/FINISH only) | `apps/api/prisma/schema.prisma:598-603,743-747,776-798` |
| Families (05v-1): each member an ordinary Product (own asset, images, dims, price); `product_family_members` PK = product, `axis` (incl. `SIZE`), unique `(family_id, label)`, one default (partial unique index), sort order; DB triggers: OBJECT-only, no bundle, same vendor | `schema.prisma:687-741`; `migrations/20261029110000_product_families/migration.sql:59-68,111-141` |
| Catalogue cards collapse a family to its default member (`DISTINCT ON (gid) … is_default DESC, member_order`); picker axes incl. SIZE; >40 visible members → treated as no family | `apps/api/src/catalog/product-families.query.ts:395-470`; `product-families.ts:16-25,113` |
| Import provenance of a family: `catalog_source_families` `{batch_id, source, product_key, family_id, anchor_product_id}`, composite FK to the anchor's `catalog_source_products(source, product_key, product_id)`, all RESTRICT; **source CHECK = `('abo')` only** | `migrations/20261030090000_catalog_family_provenance/migration.sql:41-64` |
| ABO pattern (attach): `product_families` + anchor member (default, sort 0) + `catalog_source_families` in one transaction | `apps/worker/src/catalog-import/attach.ts:345-370`; insert contracts `apply.ts:150-160` |
| Attach rollback removes members then the family in this order: members' source images → models → images → assets → products; `catalog_source_families` → `product_family_members` → `product_families` | `attach-rollback.ts:68-135` |
| The seed/object rollback retains every anchor that has a `catalog_source_families` row (`anchorsWithSiblings`), and family membership is a non-ignored FK, so the current `BULK_OBJECT` rollback would **retain all family members** | `rollback.ts:155-170,195-230` |
| `changeStatus` for `BULK_OBJECT` binds every model row of the batch → all members switch together | `rollback.ts:426-432` |
| Editor size swap: `swapFamilyMember` → in-place `replaceItem`, which re-pins CEILING items with `pinnedHeight` (new height) | `apps/web/src/editor/editor.store.ts:823-830,2274-2290,2209-2217` |
| Current price rule is hash-based per key (not monotone in size) | `packages/catalog-manifest/src/object-import.ts:295-300,352` |

### 11.3 Sizes, heights, lumen, price (internal photometry; listing = dimensions + "tahmini")
| assetId | Ø × H mm | Glow Ø mm | W / lm (3000 K) | price TRY | default |
|---|---|---|---|---|---|
| `spot-slim-80` | 80 × 30 | 66 | 8 / 700 | 200 | |
| `spot-slim-100` | 100 × 35 | 84 | 12 / 1000 | 250 | ✓ (16c2 default) |
| `spot-slim-120` | 120 × 35 | 102 | 16 / 1400 | 350 | |
| `spot-slim-150` | 150 × 40 | 130 | 22 / 2000 | 550 | |
| `spot-slim-200` | 200 × 45 | 176 | 30 / 3000 | 800 | |
| `spot-cyl-60` | 60 × 80 | 40 | 5 / 400 | 100 | |
| `spot-cyl-75` | 75 × 90 | 50 | 7 / 600 | 150 | |
| `spot-cyl-90` | 90 × 100 | 60 | 9 / 800 | 200 | ✓ |
| `spot-cyl-110` | 110 × 120 | 75 | 13 / 1200 | 300 | |
Heights follow common surface downlight / cylinder ranges (Appendix D: Ø 55–100 × H 80–200 for cylinders; slim panels 30–45 mm).
Price rule replaces the hash rule: `objectPrice = round50(100 + 700·(lumen − 400)/(3000 − 400))`, clamped to the `spot` band 100–800
(pinned constants; monotone in size). Names per member: "Sıva Üstü İnce LED Spot Ø<D>" / "Sıva Üstü Silindir LED Spot Ø<D>" (unique slugs);
description states that size. Labels `Ø<D> mm`, axis `SIZE`, sort by diameter.

### 11.4 Manifest and plan (`object-import.ts`)
- Records stay **one per size** (unchanged schema, `price` from the new rule, `photometry` internal in params only). New set block
  `families: [{familyKey, axis: 'SIZE', anchorAssetId, members: [{assetId, label, sortOrder}]}]` (strict): `renoda-blender:spot-slim`
  (anchor `spot-slim-100`) and `renoda-blender:spot-cyl` (anchor `spot-cyl-90`). Ids: `familyId = uuid5("object-family:<familyKey>")`,
  `catalog_source_families.id = uuid5("object-family:<familyKey>:source")`; the family row's `product_key` is the **anchor's** product key
  (composite FK). The family block is part of `setSha256`.
- `verify` per variant: as today (origin, `Glow`, dims vs record, mobile, names). Per family: every member a record of the set; labels
  unique, ≤ 40 chars; exactly one anchor = default; same category, anchor type, fixture type, vendor, source; ≤ `FAMILY_MAX_MEMBERS`;
  axis `SIZE`, no colour hex; diameters strictly increasing with `sortOrder`; prices non-decreasing.
- `planObjectImport`: records as today. Families: NOOP when the `catalog_source_families` row for `(source, anchor key)` exists with the
  expected family id and the family's members equal the expected `{product_id, label, axis, is_default, sort_order}` set; CREATE when
  no such row and none of the member products is in any family; else CONFLICT `family_drift` (owner/admin edits win; reported, skipped).
  A family CREATE requires all its members CREATE or NOOP-bound; a CONFLICT/BLOCK member blocks its family (`family_member_blocked`).
  Adding a size later = new set + `family_drift` today; a later "attach to object family" mode is out of scope.

### 11.5 Worker (`object.ts`)
- Chunking by family: a family and all its member records are in one chunk transaction; chunk 0 (canary) = the slim family (5 products).
- Apply order per family: member records as today (products, assets, images, source products, models, source images), then
  `product_families` (vendor `renoda-studyo`), `product_family_members` (anchor default), `catalog_source_families` (attach.ts pattern).
- **Rollback** (`--kind object`): a new family-first step in `rollbackObject` before the generic loop: per `catalog_source_families` row of
  the batch, **all-or-nothing**: if any member is referenced (scene, favourite, inquiry, variant, review, bundle, or any FK other than the
  importer's own rows and its family rows), retain the whole family (reported `familyRetained`); else delete, in order: source images →
  models → `catalog_source_families` → `product_family_members` → `product_families` → source products → product images → assets →
  products. Standalone records keep the existing model branch. The batch is `ROLLED_BACK` only when nothing is left.
- `changeStatus`: unchanged (all members of the batch switch together); report counts per family.
- (Superseded by §11.10 item 2: folded into M5.) Migration **M5b** `20261103180000_catalog_object_families` (new, not an edit of M5, so DBs that already ran M5 keep a valid checksum):
  `catalog_source_families_source_check` → `source IN ('abo','renoda-blender')` (found by name + `conkey`, RAISE otherwise, postcondition);
  inverse refuses while a `renoda-blender` family row exists. No other schema change (families, members, provenance tables exist).

### 11.6 Generator, listing, credits, editor
- `params-16c1.json`: one asset per size (9), each with `build` (bodyDiameter, bodyHeight, glowDiameter, chamfer/reflector per profile)
  and internal `photometry`; `gen_light.py` unchanged apart from param validation (`--check-params` asserts the size table). The earlier
  server run is discarded; nothing was frozen. 18 renders (studio + room per size).
- Listing: one card per family (default member's images and price "tahmini"), size chips on the product page and card picker via the
  05v family read; search and category counts follow the collapse. Credits: unchanged (Renoda CC0 not credited).
- Editor: the size picker swaps in place; the spot re-pins to the new height (`replaceItem`); a default spot swapped to another size
  leaves `defaultSpotIds` (16c2 §2.4) and becomes an ordinary counted item — intended.

### 11.7 Changes by file (rev 4)
| File | Change |
|---|---|
| `packages/catalog-manifest/src/object-import.ts` (+ test) | families block, ids, size price rule, family verify/plan |
| `tools/catalog-cv216/blender/params-16c1.json`, `gen_light.py` (`--check-params`), `test_gen_light.py` | 9 sizes |
| `apps/worker/src/catalog-import/object.ts` (+ tests), `rollback.ts` | family chunking, inserts, family rollback |
| `apps/api/prisma/migrations/20261103180000_catalog_object_families/migration.sql`, S3 row contract | M5b |
| `docs/tasks/catalog/CV2-05h-ops-runbook.md` §11 | counts (9 products, 2 families, 36 objects), family checks |

### 11.8 Tests and acceptance
- Unit: size table and price rule pinned; family schema/verify refusals (two defaults, duplicate label, mixed category, unsorted sizes);
  plan: family CREATE, NOOP, `family_drift` after a label edit / removed member, `family_member_blocked`; `DEFAULT_SPOT_PRODUCT_ID`
  unchanged; per-size GLB verify (origin, `Glow`, dims) for all 9.
- Runner (scratch DB with seed + bulk + ABO family present): plan 9 CREATE + 2 families → canary (slim family) → after-canary → report →
  plan all NOOP → deactivate/reactivate `--wave` (9 switch) → rollback with one member in a saved design → whole family retained,
  other family removed completely (no FK RESTRICT) → re-apply. M5b: inverse refused with a family row; ABO family rows untouched.
- API e2e: listing shows 2 cards; family read returns 5/4 SIZE members with labels; detail per member own dims and price.
- Playwright (desktop + mobile): pick Ø150 on the card picker → place → flush under the ceiling; swap to Ø80 in the editor → re-pinned,
  cost changes to the new price.
- Acceptance: 9 ACTIVE products in two SIZE families, 2 cards with pickers, prices per §11.3, re-plan NOOP, family rollback rehearsed.

### 11.9 Open questions for the owner
1. Prices per size (§11.3, 100–800 TRY by lumen) — confirm on the signed sample sheet (recommended: as listed).
2. Default sizes shown on the cards: slim Ø100 (fixed by 16c2) and cylinder Ø90 (recommended) — or Ø75 for the cylinder?

### 11.10 Rev 5 decisions (architect re-review of rev 4, 2026-11-03; normative where §11.1–11.8 differ)
1. **Family CREATE is all-or-nothing in the plan.** A family is CREATE only when there is no family row, none of its member products is in any
   family, and **every** member record is CREATE in the same chunk; otherwise the family is CONFLICT `family_member_blocked` and its CREATE
   members are CONFLICT `family_blocked` (nothing of that family is written). A family whose source row exists with the expected id and the
   expected member set `{product_id, label, axis, is_default, sort_order}` is NOOP; any other existing state is CONFLICT `family_drift` (members
   skipped as `family_blocked`). A member's `status` is never compared: an INACTIVE member (kill switch) is **not** drift.
2. **No M5b.** M5 has only ever run on dropped scratch databases (no other database carries it), so the `catalog_source_families` source
   widening is **folded into M5**: `catalog_source_families_source_check` (found by name and `conkey = {source}`, RAISE otherwise) becomes
   `source IN ('abo','renoda-blender')`, with a postcondition that every existing row still satisfies it (the ABO rows) and its inverse in
   M5's inverse (refused while a `renoda-blender` family row exists; the inverse postcondition re-asserts `('abo')`).
3. **Family-first rollback** (in `rollback.ts`, object kinds only) runs **before** `anchorsWithSiblings`. Per `catalog_source_families` row of
   the batch: its "own" members are the members whose `catalog_source_products.batch_id` is this batch; foreign members are never deleted.
   If any own member is referenced (scene, or any FK other than `catalog_source_families`, `product_family_members`, `catalog_source_models`,
   `assets_3d`, `product_images` — the `attach-rollback.ts` ignore list — or a child reference of its asset/images), the whole family is
   retained (`familyRetained`). Otherwise: source images → models → `catalog_source_families` → `product_family_members` (all members, so a
   foreign member is detached) → `product_families` → source products → images → assets → products, for own members only. Every member id
   the step handled is excluded from the generic loop. The batch becomes `ROLLED_BACK` only when nothing is left.
4. See §7 (rev 5): slim family retain-only once 16c2 ships; deactivate first.
5. **One batch per family.** Chunk k = family k in set order (chunk 0, the canary, is the slim family, 5 products); records outside any family
   follow in chunks of 25. A family can be deactivated or rolled back alone (`--batch`).
6. **Pinned price constants.** `OBJECT_PRICE_RULE = {base: 100, span: 700, lumenMin: 400, lumenMax: 3000, step: 50, min: 100, max: 800}` and the
   full size table `OBJECT_SIZE_TABLE` (§11.3) are code constants; a test pins every row and checks `price = objectPrice(lumen)`. A later
   price change (owner sample sheet) is one edit of the table/rule plus its test. Prices and the cylinder default Ø90 stay pending owner
   confirmation (§11.9).
7. `OBJECT_LUMEN_BY_ASSET` (assetId → lumen) is exported from `object-import` for 16c2's `lumenOf` later.
8. The runner starts from a fresh scratch database (as before).
9. Tests added: an unreferenced family rollback → `ROLLED_BACK`; a referenced family retained, then rolled back after the design reference is
   removed; a family batch rolled back while an earlier batch owns one member (that product survives, the family is detached); per-size
   Glow/origin/dims for all 9 GLBs × primary + mobile; API: 2 cards, family reads with 5 and 4 SIZE members; Playwright: pick Ø150 on the
   card, place, swap to Ø80 in the editor (re-pinned flush, cost follows the new price).
- **Family ids and set block** as §11.4; the families block is derived by `freeze` from `OBJECT_SIZE_TABLE` (members sorted by diameter,
  labels `Ø<D> mm`, anchor = the table's default), and `freeze` refuses params whose asset ids, dimensions or lumens differ from the table.


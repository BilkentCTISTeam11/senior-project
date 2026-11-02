# CV2-16b1a — Surface apply path, minimal provenance and credits, generic paint palette

Status: SPEC rev 1 (2026-11-02), awaiting the independent architect review. Docs only.
Slice 1a of track 16b plus the minimal 16h of `CV2-16-catalogue-completion-plan.md` (rev 2, 0b/0b2). ClickUp z8tj1hu16q, z8tj1hpghm.
Base `origin/main` dee0643a. **Depends on CV2-16a** (overlays, `boya` placement rule, `renoda-studyo` sources). Wave W1 part 1 of 16i.
Size M. Result: ~60 paint colours sold by Renoda Stüdyo, listed with a "tahmini" price per litre, priced in the design cost.

## 0. Decisions in force
- Owner 0a/0b: paint is a generic HEX palette on one shared CC0 plaster map; brand colour codes need the brand's permission (none used);
  "sellable" = listing + quote request, price shown as "tahmini" and included in the design cost; no cart, no payment.
- Plan 16b: a separate SURFACE record schema and apply module reusing the 05f primitives; the API's `surfaceSpecSchema` and
  `surfaceReadiness` move to a shared package; one transaction writes product + spec + images + provenance; R2 keys
  `catalog/surfaces/<source>/<assetId>/<sha256>.<ext>`, URL from the target's public base; the 05f strict-profile report sha is untouched.

## 1. Verified facts (dee0643a)
| Fact | Where |
|---|---|
| `surfaceSpecSchema` (zod 4.6.1): targets 1–3 unique, `priceUnit` M2/LITRE, repeat 0.05–5 m, LITRE needs `paintHex` `#rrggbb` and `coverageM2PerLitre` 1–30 and no map URL; `paintCode` ≤ 40; `coats` 1–3, default 2 | `apps/api/src/catalog/surface-spec.ts:11-60` |
| `surfaceReadiness` (spec, price > 0, ACTIVE leaf under an ACTIVE `yuzey-malzemeleri` chain) is pure; the category verdict is one SQL fragment built with `Prisma.sql` | `apps/api/src/catalog/surface-readiness.ts` |
| API, worker and catalog-manifest all depend on zod 4.6.1; API and worker depend on `@keyif/catalog-manifest` (subpath exports via tsup) | `package.json` files |
| DB guards: deferred spec-consistency trigger (SURFACE needs one spec at COMMIT), `products_surface_commercial` (TRY, price ≥ 0, stock/min/lead NULL), `products_surface_not_bundle`, `surface_spec_paint_shape`, `surface_spec_ranges`, assets/model requests/bundles refuse a SURFACE parent | `20261027213000_surface_integrity_on_specs` |
| Batch kinds CHECK: `SEED, BULK_ABO, FAMILY_ATTACH, DEACTIVATE, REACTIVATE`; batch columns `plan/upload_plan/manifests/registry/report/selection_sha256` NOT NULL | `20261030090000_catalog_family_provenance:11-13`, `schema.prisma:1673` |
| 05f primitives: `transaction()` (advisory lock `catalog-import`, target DB re-asserted), `insert()` with per-table column contracts, `uploadObjects`/`putVerified` (`CACHE_CONTROL` immutable, if-none-match), `preflightBulkChunk` (public HEAD before BEGIN), halt latch in `system_settings`, `changeStatus` and `rollback` | `apps/worker/src/catalog-import/{apply,upload,bulk,bulk-latch,rollback}.ts` |
| `changeStatus` finds bound products through `catalog_source_models`; `rollback` keeps a product that any FK outside its ignore list references; `catalog_source_images` needs a `source_model_id` | `rollback.ts:148-245, 364-450`, `schema.prisma:1792` |
| A SURFACE product has no model row (assets forbidden), so neither path works for surfaces unchanged | same |
| Profiles: `e2e` is fixed to `keyif_catalog_e2e`, `local-catalog` to `keyif_catalog`; no scratch profile | `profile.ts:44-128` |
| Importer vendors are created with `contact_prefs {"inquiry": false}`; inquiries to such a vendor are refused | `apply.ts:330-336`, `messaging.service.ts:91`, `designs.service.ts:128-130` |
| Paint render today: LITRE → `color = paintHex`, no map, no bump, roughness of `wall/paint-white`; card swatch = `paintHex` | `apps/web/src/editor/three/RoomShell.tsx:88-104`, `sheets/SurfaceCatalog.tsx:178` |
| Paint cost: litres = ⌈area × coats / coverage, 0.1 L⌉ × price | `packages/scene-engine/src/cost.ts:162` |
| Credits read only `catalog_source_models`/`catalog_source_images`; `CREDIT_SOURCES = abo, renoda-fixture, renoda-sam3d` | `apps/api/src/catalog/credits{,.service}.ts` |
| Vocabulary in use (lower-case Turkish): colours `beyaz, kırık beyaz, krem, bej, antrasit, siyah, yeşil, hardal, kiremit, …`; styles `modern, minimal, doğal, endüstriyel, sıcak, iskandinav, çağdaş`; no "tahmini" price label exists | `seed/catalog.json`, `web/src/i18n/locales/tr.json` |

## 2. Scope
In: shared surface rules; surface record schema and plan; migration M4 (batch kind, texture provenance); worker `--kind surface`
(verify, generate, snapshot, plan, upload, apply, report, deactivate, reactivate, rollback); `scratch` profile; minimal 16h (allow-list,
texture provenance, credits); the paint palette and its thumbnails; shared plaster map in the renderer; "tahmini" label; wrapper support.
Out: textured maps and the encoding decision (1b), variants/colourways (1b), 16f hide/search, `sku`/`paint_code` search (16f), NVIDIA
and Poly Haven records (16c/1c), the 16-0 audit script (own spec), quote-request routing (Q1).

## 3. Shared surface rules — `packages/catalog-manifest/src/surface-spec.ts` (subpath `./surface-spec`)
- Moved verbatim from the API: `surfaceSpecSchema`, `surfaceSpecProblem`, `surfaceReadiness`, `SurfaceFailure`, `SurfaceReadinessInput`,
  `SURFACE_ROOT_SLUG`. New: `SURFACE_CATEGORY_ELIGIBLE_SQL_PARTS` (three strings around the two category-id slots of today's fragment).
- API: `surface-spec.ts` and `surface-readiness.ts` re-export these and keep only the Nest/Prisma parts (`assertSurfaceSpec`,
  `assertSurfaceReady`, `assertKindUnchanged`, `assertProductSpecs`, `surfaceUpdateData`, and `surfaceCategoryEligibleSql` =
  `Prisma.sql(PARTS, id, id)`). Behaviour unchanged: the existing `surface-readiness.spec.ts`, `surface-spec.spec.ts` and
  `surface-parity.e2e.ts` stay green without edits; a new test asserts the API exports are the shared objects (`===`).
- Worker: the same parts joined with `$1`; the readiness verdict for each record is computed inside the apply transaction.

## 4. Surface records — `packages/catalog-manifest/src/surface-import.ts` (subpath `./surface-import`)
`SurfaceSetSchema` (strict): `{schemaVersion: 1, setId: "cv216-w1a-paint", source, vendorSlug: "renoda-studyo", records[]}`.
`SurfaceRecordSchema` (strict), one per product:
- `source` (in `sources-cv216.json`), `assetId` (`^[a-z0-9-]{1,64}$`), `productKey = <source>:<assetId>`, `categorySlug` (a canonical
  leaf of `mergedCanonicalLeaves()` with role `material`), `nameTr` (≤ 120), `descriptionTr` (≤ 600), `materials`, `colours`, `styleTags`
  (each ≤ 8 lower-case Turkish words from the fixed lists of §7), `spec` (input of the shared `surfaceSpecSchema`), `price` (TRY,
  integer, multiple of 50), `images` (1: `{role: "thumbnail", sha256, bytes, width: 512, height: 512, ext: "webp"}`), `textures`
  (`{slot: color|normal|roughness|thumbnail, shared, sha256, bytes?, ext?, source, assetId, licence}`), `licence` (`LicenceSchema`).
- Identity (deterministic, `uuid5` of `seed-import`): product `surface:<productKey>:product`, image `surface:<productKey>:image:<sha>`,
  texture rows `surface:<productKey>:texture:<slot>`, source product `surface:<productKey>:source`; slug `seedSlug(nameTr, productKey)`.
- Object keys: `catalog/surfaces/<source>/<assetId>/<sha256>.<ext>`; URL = `target.publicUrl + "/" + key`.
- `planSurfaceImport(snapshot, set)` (pure): per record CREATE, NOOP (all stored fields equal, by a field fingerprint) or BLOCK with a code:
  `source_not_allowed`, `licence_mismatch`, `category_not_material_leaf`, `category_ineligible` (from the snapshot's eligibility verdict),
  `spec_invalid:<field>`, `price_invalid`, `vendor_unbound` (vendor exists but is not an importer-bound vendor), `id_taken`,
  `slug_taken`, `drift` (the product exists with other content: never updated in 1a). `planSha256 = sha256(stableJson(plan))`.
- Allow-list `packages/catalog-manifest/data/sources-cv216.json` (16h-min, pinned like the overlays): `renoda-paint` (Renoda-generated
  palette, `LicenseRef-Renoda`) and `ambientcg` (`CC0-1.0`, https://docs.ambientcg.com/license/, attribution "ambientCG (CC0)"). 1b/1c/16c
  add rows. Forbidden sources (plan Appendix A) are never listed; a test asserts it.

## 5. Migration M4 `20261102130000_catalog_surface_provenance` (forward only, inverse in `--|` lines)
1. `catalog_import_batches_kind_check` dropped and re-added with `'BULK_SURFACE'` added.
2. Table:
```sql
CREATE TABLE catalog_source_textures (
  id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL REFERENCES catalog_import_batches(id) ON DELETE RESTRICT,
  source_product_id TEXT NOT NULL REFERENCES catalog_source_products(id) ON DELETE RESTRICT,
  slot TEXT NOT NULL CHECK (slot IN ('color','normal','roughness','thumbnail')),
  variant_key TEXT,                       -- NULL in 1a; colourway variants in 1b
  shared BOOLEAN NOT NULL DEFAULT false,  -- true: a renderer constant shipped with the web app, no object
  sha256 TEXT NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  object_key TEXT,
  product_image_id TEXT UNIQUE REFERENCES product_images(id) ON DELETE CASCADE,
  source TEXT NOT NULL, asset_id TEXT NOT NULL,
  licence_id TEXT NOT NULL, licence_url TEXT NOT NULL, author TEXT NOT NULL, source_url TEXT NOT NULL, changes TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT catalog_source_textures_object CHECK (shared = (object_key IS NULL)),
  CONSTRAINT catalog_source_textures_thumbnail CHECK (slot <> 'thumbnail' OR product_image_id IS NOT NULL)
);
CREATE UNIQUE INDEX catalog_source_textures_slot_idx ON catalog_source_textures (source_product_id, slot, COALESCE(variant_key, ''));
CREATE INDEX catalog_source_textures_batch_idx ON catalog_source_textures (batch_id);
```
Prisma model `CatalogSourceTexture` (relations to batch, source product, image). Inverse: drop the table; re-add the old CHECK (only when
no `BULK_SURFACE` row exists). No existing row changes (runner check, §9).

## 6. Worker: `apps/worker/src/catalog-import/surface.ts` + `surface-cli.ts` (`--kind surface`)
- **Modes** (as `bulk-cli.ts`): `generate` (offline, paint only: palette → set + thumbnails into `--scratch`), `verify` (offline: schema,
  allow-list, byte shas of every object, palette rules), `snapshot`, `plan`, `upload`, `apply`, `report`, `deactivate | reactivate |
  rollback (--batch ID | --wave)`. Flags not belonging to a mode are refused.
- **Batch row** (`kind 'BULK_SURFACE'`): `selection_sha256` = set file sha (the wave identity with `report_sha256`),
  `report_sha256` = `sources-cv216.json` sha, `manifests_sha256` = palette file sha, `registry_sha256` = `seed-import-defaults-cv216.json`
  sha, `upload_plan_sha256` = sha of the object list, `metadata_sha256` = NULL, `counts` = `{create, noop, canary}`. Nothing of the 05f
  inputs is read or written.
- **Reuse, generalised not copied**: `transaction`, `insert` (new column contracts `product_surface_specs`, `catalog_source_textures`;
  `products` contract unchanged, `kind 'SURFACE'`), `uploadObjects` and the conditional-put probe, the public HEAD preflight (extract
  `preflightObjects(keys)` from `preflightBulkChunk`), the latch (`bulk-latch.ts` takes a prefix; surface key
  `catalog_import.surface_halted.<selection>.<report>`), the vendor creation of `apply.ts` (extracted helper, used only when the vendor
  is absent, e.g. a scratch DB).
- **Apply**: `--yes`, plan sha, tool commit; chunks of 25 records, chunk 0 is the canary, later chunks need `--after-canary <batchId>`
  of an APPLIED canary batch of the same wave; HEAD preflight before BEGIN; inside each chunk transaction: latch check, plan re-run
  locked for the chunk keys (stale → `plan_stale`), then per record in this order: `products` (ACTIVE, kind SURFACE, TRY, price,
  width 1, depth 1, height 0.01, anchor = first target, fixture NONE, stock/min/lead NULL), `product_surface_specs`, `product_images`,
  `catalog_source_products` (`source`, `product_key`), `catalog_source_textures`, readiness via the shared `surfaceReadiness` with the
  eligibility SQL (fails → whole chunk rolls back, `surface_not_ready`), `moderated_version = content_version` (pre-reviewed by the owner
  sample, as `apply.ts:497`). The deferred trigger checks product+spec at COMMIT.
- **Kill switch and rollback** (`rollback.ts`): `SURFACE_BATCH_KINDS = ['BULK_SURFACE']`; `changeStatus` takes the bound products from
  `catalog_source_products` for this kind (models for the others, unchanged). `rollback` for this kind ignores its own
  `product_surface_specs`, `catalog_source_textures` and `product_images` references, deletes texture rows, the source product, images,
  then the product; any other reference (design scene, favourite, inquiry, variant) retains the product and keeps the batch APPLIED, as
  today. `MINIMUM_REFERENCES` gains `catalog_source_products: ['catalog_source_textures']` and `product_images` +
  `catalog_source_textures`. `--purge-objects` stays local-only.
- **Profile `scratch`** (`profile.ts`): database name from `CATALOG_IMPORT_SCRATCH_DB`, must match `^keyif_cv216_scratch_[a-f0-9]{8}$`,
  loopback host, port 5432, bucket `keyif-catalog`, local public URL rules of `local-catalog`; not live-class. Every other profile is unchanged.
- **Wrapper** `infra/catalog-import.sh`: `--kind surface` with the bulk rules (write modes need `--yes`, `--ack`, `--plan-sha256`;
  `generate` refused on the server; `--rehearsal` allowed for plan, apply, report, rollback, deactivate, reactivate, snapshot).

## 7. Paint palette (data + generate)
- `packages/catalog-manifest/data/paint-palette-cv216.json` (pinned): `{schemaVersion: 1, revision, sharedMap: {source: "ambientcg",
  assetId, normalSha256, roughnessSha256, licence}, colours: [{key, hex, nameTr, family, styleTags}]}`. 60 colours: whites and off-whites
  10, beige/earth 10, greys 10, blues 8, greens 8, warm (yellow, orange, red, pink) 10, deep 4. Rules (tested): unique key and hex;
  CIEDE2000 ΔE ≥ 4 between any two; generic Turkish names ("Kırık Beyaz", "Kum Beji", "Adaçayı Yeşili"), `hasBrandToken` false, no
  brand colour code or name; `family` from: beyaz, kırık beyaz, krem, bej, kahverengi, gri, antrasit, siyah, mavi, lacivert, yeşil, haki,
  sarı, hardal, turuncu, kiremit, kırmızı, bordo, pembe, mor.
- Shared map: one ambientCG `PaintedPlaster*` asset, picked in step 0, downloaded by hand (1K), normal + roughness converted to PNG
  ≤ 1024 px; shas pinned here; files committed to `apps/web/public/textures/paint/` with a licence note.
- Record per colour (`source renoda-paint`, `assetId = key`): name `İç Cephe Boyası – <nameTr>`; description "Su bazlı, mat iç cephe
  boyası. Yaklaşık 10 m²/L, 2 kat. Fiyat tahminidir; kesin fiyat için teklif isteyin."; `materials ["boya", "su bazlı boya"]`;
  `colours [family]`; `styleTags` (≤ 3 of: modern, minimal, iskandinav, sıcak, doğal, klasik, çağdaş, endüstriyel); spec `{targets [WALL,
  CEILING], priceUnit LITRE, repeatWidth 1, repeatHeight 1, paintHex, paintCode "RS-<NNN>" (our own palette code, Q5),
  coverageM2PerLitre 10, coats 2}`; category `boya`.
- Price (deterministic, band from `unitBands.boya` of the 16a overlay, LITRE 250–550 TRY): `round50(min + (max − min) · (1 − L*/100))`,
  clamped to the band, L* = CIELAB lightness of the hex (deep tints cost more, like real tinting). Owner sample sheet: all 60 swatches,
  names, codes and prices on one page before G-R1.
- Thumbnail: 512 × 512 WebP q85 by `sharp` (worker dependency): the hex shaded by the shared normal map under a fixed light,
  `rgb · (0.85 + 0.15 · max(0, n·l))`; one object per colour (~60 objects, < 3 MB). The record pins its sha; `verify` checks bytes.
- Texture rows per product: `normal` and `roughness` (`shared true`, `source ambientcg`, CC0, changes "resized to 1024 px"),
  `thumbnail` (`object_key`, `product_image_id`, `source renoda-paint`, `LicenseRef-Renoda`, changes "rendered from the hex and the shared map").

## 8. API, web and mobile
- **Renderer** (`RoomShell.tsx`): a LITRE product uses the shared normal (normalScale 0.15) and roughness maps from
  `/textures/paint/`, repeated per metre; colour stays `paintHex`. Applies to every LITRE product, vendor paints too (Q3).
- **Credits (16h-min)**: `credits.ts` gets `TextureCredit` and `TEXTURE_CREDIT_SOURCES = ['ambientcg']` (Renoda's own `renoda-*` rows
  are not credited); `credits.service.forProduct` returns `textures` (rows of `catalog_source_textures` → `catalog_source_products` →
  public product, distinct by source + asset); `catalog()` adds texture groups with `kind: 'texture'` (product count). DTOs
  (`dto/credits.response.ts`) and api-client regenerated; web credits page (`credits.api.ts` consumer) and mobile `app/credits.tsx` list
  the texture groups ("Dokular ve malzemeler"). Same safe-URL and whitelist rules as models.
- **"Tahmini"**: product list and detail responses gain `priceIndicative: boolean` = the vendor is importer-bound
  (`EXISTS catalog_import_vendors WHERE vendor_profile_id = p.vendor_id`, joined once per query). Web product card, product page and
  the editor cost lines, and the mobile product card and page, show "Tahmini" next to the price; SURFACE prices show their unit
  ("/L", "/m²") where a view lacks it today (check each view first; 46b cards already show it).
- **Quote request**: unchanged code. Renoda Stüdyo keeps `inquiry: false` until Q1 is answered; then the person is bound through the
  existing vendor flow and the preference is switched on by the admin (no code).

## 9. Tests (scratch databases only; never `keyif_catalog_e2e`, `keyif_catalog`, `keyif_mobile*`, `keyif_editor` as write targets)
1. Unit: shared rules parity (`===` re-exports; API specs unchanged); record schema, identity determinism, allow-list (forbidden sources
   absent), plan codes (one fixture per BLOCK code), palette rules (count, ΔE, brand tokens, price formula, multiples of 50, band
   clamp), thumbnail determinism on the pinned `sharp` version; worker: `scratch` profile accept/refuse cases, insert contracts, latch
   prefix, `changeStatus`/`rollback` per kind (existing seed/bulk/attach tests unchanged).
2. Runner `apps/worker/test/run-catalog-surface.cjs` (pattern `run-catalog-bulk.cjs`): creates `keyif_cv216_scratch_<hex>` with
   `prisma migrate deploy` (head incl. 16a + M4) and the bootstrap (plans, templates), MinIO bucket `keyif-catalog` (content-addressed
   keys, nothing overwritten), drops the DB at the end. Phases: generate → verify → plan (60 CREATE) → upload → apply canary → apply
   `--after-canary` → report (HEAD + sample re-hash) → plan again (60 NOOP) → `deactivate --wave` (60 INACTIVE, apply refused
   `surface_halted`) → `reactivate --wave` → `rollback --batch` canary (its rows, specs, images, source and texture rows gone; a product
   referenced by a saved design retained) → re-apply restores. Fault cases in rolled-back transactions: spec insert skipped (COMMIT
   refused by the trigger), `boya` HIDDEN (`surface_not_ready`), edited price (`drift` BLOCK), latch thrown mid-run.
   M4 check: fingerprint of every pre-existing table row before/after M4 is equal on a read-only clone of `keyif_catalog`.
3. API e2e on the scratch DB (`DATABASE_URL` of the scratch DB, port 3101, Redis DB 6): list/detail carry `kind SURFACE`, `priceUnit
   LITRE`, `priceIndicative true`; credits return the ambientCG texture group and per-product texture lines; `catalog-credits.e2e.ts`
   extended; an INACTIVE paint is absent from list, search and credits.
4. Playwright on web 5274 → API 3101 (desktop and mobile viewport): the Catalog tab of the wall `SurfacePicker` lists the paints with
   swatch, "/L" and "Tahmini"; applying one to a wall renders the colour with the plaster relief; the cost panel shows litres =
   ⌈area × 2 / 10, 0.1⌉ × price; after `deactivate` a saved design falls back to its library preset. Screenshots in the validation doc.
5. Mobile: unit tests of the card/page label; a phone check on the LAN dev build against the scratch API.

## 10. Live wave W1a (16i, with `CV2-05h-ops-runbook.md`)
1. G-D1: this PR (M4, API, web, worker image) merged to `main` after 16a; backup, restore rehearsal, `migrate deploy` rehearsal
   (05h 1.3–1.5), M4 fingerprint check on the restored copy; owner go; `infra/deploy.sh origin/main`.
2. Read-only facts: `renoda-studyo` bound in `catalog_import_vendors`, `boya` ACTIVE with its rule, no collision of the 60 ids/slugs.
3. On the Mac: `generate`, `verify`; owner sample sheet approved. scp the scratch directory through the owner's SSH pane (sha-verified).
4. Server: `verify`, `plan --kind surface` (60 CREATE; plan sha). Rehearsal on `keyif_restore_rehearsal` (`--rehearsal`): plan, apply,
   report, `deactivate --wave`, `rollback`; drop the copy.
5. G-R1: `upload` (~60 thumbnails) to R2; report HEAD check.
6. G-B1/G-A1: fresh dump; canary `apply --max-chunks 1`; phone check; `apply --after-canary <id>`; `report`; 16-0 audit re-run.
- **Rollback**: `deactivate --kind surface --wave` (all paints INACTIVE, latch set; designs fall back to library or neutral presets),
  verify, then `rollback --wave` only if the rows must go. R2 objects stay (content-addressed); they are listed and deleted only on the
  owner's go. INACTIVE products leave `/credits`. Code rollback below this release: deactivate first; M4 stays (forward-only).

## 11. Acceptance
- On live: 60 ACTIVE SURFACE products in `boya` by Renoda Stüdyo, each with one LITRE spec (hex, coverage 10, coats 2, no maps), one
  512 px WebP image under `catalog/surfaces/renoda-paint/…`, a `catalog_source_products` row and three texture rows, in BULK_SURFACE
  batches; prices are multiples of 50 inside 250–550 TRY/L and match the formula.
- Listing, search by name/colour, the wall/ceiling picker, the design cost (litres) and "Tahmini" work on web and mobile; `/credits`
  shows the ambientCG texture group; the plaster relief renders on desktop and touch.
- Re-plan is all NOOP; the kill switch and rollback work as in §9; no 05b/05f/attach row or input changed.
- Evidence (runner output, screenshots, plan/report shas) in `CV2-16b1a-validation.md`.

## 12. Open questions
- Q1. Who answers Renoda Stüdyo quote requests? The vendor has no bound person and `inquiry: false`. Until a person is bound, paints are
  listed and priced in designs but the quote button is off, so they are not yet "sellable" in the 0b sense.
- Q2. "Tahmini" for every importer-bound vendor, i.e. also the ABO products of Renoda Açık Katalog (their prices are bands too). Default: yes.
- Q3. The shared plaster relief applies to all LITRE products, vendor paints included. Default: yes.
- Q4. Paint band 250–550 TRY/L with deeper colours dearer; the owner checks the sample sheet.
- Q5. Our own palette codes `RS-001…RS-060` as `paint_code` (searchable from 16f). OK, or no code?

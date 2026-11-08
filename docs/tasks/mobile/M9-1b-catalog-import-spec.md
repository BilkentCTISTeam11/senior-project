# M9-1b-0: Live catalogue copy for local matching (`keyif_m9_catalog`)

Status: spec draft 2026-11-08, not reviewed. Branch `feature/m9-1a-detector` (main `ec53a45a` merged). Nothing in this spec has been
run: no DB write, no migration, no network call to the assets host.

Purpose. M9-1b matches each detected object box (key such as `decor.plant`, measured w/h/d in metres) to a real catalogue product and
places it. It needs the live catalogue locally. The owner approved a local DB `keyif_m9_catalog` holding a copy. The live catalogue was
fetched read-only from the public API into a snapshot outside the repo (not committed):

`/private/tmp/claude-501/-Users-ulasctmac-projects-renoda-m9/ee6e8038-d4aa-4d4a-a48a-bec803cfa856/scratchpad/catalog-snapshot/`
(`list.jsonl`, `categories.json`, `detail.jsonl` = one `{slug, detail, credits}` per line, `catalog-crawl.py` one level up).

Snapshot facts (verified by streaming the files): 4718 products = 4575 OBJECT (all have a GLB, tier `TIER1_TEAM`) + 143 SURFACE (87
material variants on 37 of them); 2 vendors; 76 leaf categories used out of 119 in the public tree (17 roots); 2 size families; no
bundles; no door/window/opening products; all prices TRY and "indicative"; 145 products carry description/styleTags/materials/colours
(the Renoda Studio set), the 4518 ABO products carry none. Licences: `CC-BY-4.0` 4518 (source `abo`), `LicenseRef-Meta-SAM` 28
(`renoda-sam3d`), `CC0-1.0` 27 (`renoda-fixture`); 2 further objects (`renoda-blender` spots) have no credit record; 456 surface textures
(`ambientcg`, `polyhaven`, CC0).

## 1. DTO to schema mapping

Schema: `apps/api/prisma/schema.prisma` (models `Product`, `ProductImage`, `Asset3D`, `ProductVariant`, `ProductSurfaceSpec`,
`ProductFamily`, `ProductFamilyMember`, `Category`, `VendorProfile`, `CatalogSource*`). IDs: live ids are deterministic uuid5 values
for imported rows, so **keep the live id as primary key** for products, images, assets, variants, families, vendors. Only categories
are matched by slug (see below).

| DTO (`detail`) | Column | Note |
|---|---|---|
| `id`, `slug`, `name`, `description` | `products.id/slug/name/description` | upsert key id; slug unique |
| `kind` | `products.kind` | immutable after insert (trigger `products_kind_immutable`) |
| `price`, `currency` | `price`, `currency` | |
| `width`, `depth`, `height` | same, metres | CHECK `products_dims_positive_finite`; all 4718 pass. SURFACE rows hold placeholder dims, the real tile size is the spec |
| `anchorType`, `fixtureType` | `anchor_type`, `fixture_type` | |
| `materials`, `colours`, `styleTags` | `materials`, `colours`, `style_tags` | text arrays; empty for ABO |
| `externalUrl` | `external_url` | always null |
| `averageScore`, `reviewCount` | `average_score`, `review_count` | both 0 |
| `isBundle` (+`bundleMembers`) | `is_bundle` | none in snapshot: refuse a row with members (fail loud) |
| `vendor.id` | `products.vendor_id` | placeholder vendors, section 4 |
| `categorySlug` | `products.category_id` | resolved by slug in the target DB |
| `images[]` {id,url,width,height} | `product_images` id,url,width,height; `object_key` = URL path without host and leading slash; `sort_order` = array index | `embedding`, `embedding_model_version` stay NULL |
| `asset` {id,version,tier,glbUrl,mobileGlbUrl,usdzUrl,thumbnailUrl,triangleCount,boundsWidth/Depth/Height,heightMap,recessDepth,recessShape} | `assets_3d` same columns | constants: `source_format='GLB'`, `status='VALIDATED'`, `is_current=true`; `glb_object_key` from the URL path |
| `variants[]` | `product_variants` id,name,type,value,price_delta,available,sort_order,sku,stock,min_stock,lead_time_days | `value` is a remote texture URL for SURFACE `MATERIAL` variants |
| `surface` | `product_surface_specs` (targets, price_unit, repeat_width/height, *_map_url, paint_hex/code, coverage, coats, waste_pct, pack_m2) | deferred consistency trigger: a SURFACE product and its spec must be in the same transaction |
| `family` {id,axis,members[]} | `product_families` (id, vendor_id) + `product_family_members` (product_id, family_id, label, axis, colour_hex, sort_order) | only if every member product is in the snapshot, else skip and report. `is_default` is not in the DTO: first member by order |
| `credits` | provenance tables, section 3 | |

Not stored, recomputed by the API on read (verify parity, section 7): `priceIndicative` (true when the vendor has a
`catalog_import_vendors` row, `apps/api/src/catalog/price-indicative.ts`), `allowedAnchors`, `mountable`, `carriesItems`,
`acceptsRecessed`, `resolvedRecessDepth`, `recessEligible`, `recessPlacementReason` (from `category_placement_rules`, seeded by
migrations), `thumbnailUrl`/`has3d`, `otherFromVendor`, `category.parent`, `currentValidatedAsset`.

Fields the DTO lacks, and what we do:
- `brand`, `sku`, `stock`, `min_stock`, `lead_time_days`, `moderated_*`, `taken_down_*`: NULL.
- `status`: constant `ACTIVE` (the public API only lists active, non-taken-down, approved-vendor rows, `public-where.ts`).
- `view_count`, `place_count`: 0. `created_at/updated_at`: import time (live timestamps are not public). `search_vector`: filled by the
  existing trigger (`products_search_vector_trg`), nothing to do.
- Asset: `source_format`, `file_size`, `raw_object_key`, `processing_ms`, `reviewed_*`, repair columns: constant/NULL.
- Cannot be represented: live reviews, questions, favourites, campaigns, interaction counters, live creation dates, vendor documents
  and the original private model names. None is needed for matching.
- Categories: `categories.json` gives id, slug, name, nameEn, depth, roomTypes, children. `sort_order` = position among siblings;
  `status` ACTIVE. Migrations already create most of the tree (`20261022101000_catalog_v2_tree`, `..._cv216_tree`, capture categories)
  with their own random ids, so **match by slug**: reuse the local row (report name/roomTypes drift, do not overwrite) and create only
  missing slugs, parent first. Category ids therefore differ from live; nothing downstream may depend on them. Placement rules come
  from the migrations; the importer never writes `category_placement_rules`.

## 2. Assets and URLs

All GLBs, mobile GLBs and images stay at `https://assets.renoda.app/...` (keys `products/<productId>/assets/<assetId>.glb`,
`.mobile.glb`, `products/<productId>/images/<imageId>.jpg`, surface maps under `catalog/surfaces/<source>/<slug>/<sha>.webp`, studio
objects under `catalog/objects/renoda-blender/...`). Nothing is downloaded into the repo or MinIO.

How URLs are resolved: the API stores and returns **full URLs from the columns** (`product_images.url`, `assets_3d.glb_url`,
`mobile_glb_url`, `thumbnail_url`, `variants.value`, `*_map_url`); `StorageService.publicUrlFor(key)` (`ASSET_PUBLIC_URL`) is used only
for new uploads and proxy meshes (`apps/api/src/storage/storage.service.ts`, `proxy-meshes.controller.ts`). So the imported rows already
point to the remote host and **no env change is needed for reads**. For a dev API on `keyif_m9_catalog` keep `ASSET_PUBLIC_URL` pointing
to its own bucket (`http://ulass-macbook-pro.local:9000/keyif-m9`, current value) so uploads in tests never go to the live host.

Risk to verify, not fetched: R2 CORS for `assets.renoda.app` allows only `https://renoda.app` and `https://m.renoda.app`
(`docs/ops/deploy-ai-server.md` section 1 step 3, `docs/tasks/catalog/CV2-05b-seed-import-plan.md` R19). The dev web
(`http://ulass-macbook-pro.local:5573`, also the page origin inside the phone WebView editor) therefore very likely cannot load the GLBs
with three.js loaders, while `<img>` thumbnails work. Options, cheapest first:
1. **Rewrite base at import** (`--asset-base <url>`, default `https://assets.renoda.app`) plus a tiny read-only caching reverse proxy
   outside the repo (cache dir in scratchpad) that forwards `GET` to `assets.renoda.app` and adds `Access-Control-Allow-Origin` for the
   dev origins. Original host stays in provenance (`source_url`), only display URLs are rewritten. No live change.
2. Ask the owner to add the dev origins to the R2 CORS rule (live config change, owner decision).
3. Mirror needed GLBs into the local bucket (existing `local-seed --assets mirror` pattern); needs an owner go (downloads) and is only
   worth it for the matched subset.
Recommendation: option 1; confirm the CORS failure with one browser request before building the proxy (`curl -sI -H 'Origin: ...'` on a
single GLB is a public HEAD and is allowed by the live-class tooling, but is not run by this spec).

## 3. Licence and provenance

The public credits endpoint (`apps/api/src/catalog/credits.service.ts`, `GET /products/:slug/credits`, `/catalog/credits`) reads
`catalog_source_models`, `catalog_source_images`, `catalog_source_textures` joined to `catalog_source_products`; there is no licence column
on `products`. To keep CC BY attribution displayable with the unchanged API, the importer writes minimal synthetic provenance:

- one `catalog_import_batches` row: id `m9-live-mirror-<date>`, `kind='BULK_ABO'`, `status='APPLIED'`, `profile='local-catalog'`, all
  `*_sha256` columns = sha256 of the snapshot file they describe (CHECK `^[a-f0-9]{64}$`), `counts` JSON.
- per product with a credit record: `catalog_source_products` (`source` from credit, `product_key` =
  `<source>:family:<md5(productId)>` to satisfy the key CHECK, `product_id`), `catalog_source_models` (`licence_id`, `licence_url`,
  `author`, `attribution`, `changes` verbatim; `licence` JSON `{model:{sourceUrl},generator:{name,termsUrl}}`; `photo_provenance` JSON
  `{author,licenceId,sourceUrl,changes}` for SAM3D; `model_key='live-mirror:'||productId`; `mount` from anchor type lower-case;
  `record_sha256` = sha256 of the canonical credit JSON; `private_name` NULL; `scale_evidence`/`derivation` constants), and one
  `catalog_source_images` per image (credit `images[i]` pairs with DTO `images[i]`: counts equal on all 4573, verified). `role`,
  `author`, `source_url`, `changes` verbatim, `licence` JSON `{id,termsUrl,attribution}`; `sha256` (not in DTO) = sha256 of the URL string.
- SURFACE: `catalog_source_textures` from `credits.textures[]` (source `ambientcg`/`polyhaven`, slot, licence, author, `source_url`);
  `shared=true`, `object_key` NULL, `asset_id` parsed from the source URL, `sha256` = sha256 of the map URL.
- The 2 `renoda-blender` objects have no credit record (own work, not a credited source): no provenance rows, listed in the report.
- Check after apply: a SQL join gives zero ACTIVE products with a `CC-BY-4.0` model row missing, and `/products/<slug>/credits` of a
  random sample equals the snapshot `credits` (author, licence id and URL, attribution line).

Licence meaning for the app: ABO objects need on-screen attribution (author "Amazon.com", CC BY 4.0, changes statement). SAM3D rows keep
`LicenseRef-Meta-SAM` and the generator terms URL. The UI that shows a matched product must show the credit line (existing component for
the product page; reuse `creditLine`).

## 4. Importer design

Location: `apps/worker/src/catalog-import/live-mirror.ts` (+ `live-mirror.test.ts`), using `pg` like the neighbouring importers. Run:
`pnpm --filter @keyif/worker exec node --import tsx src/catalog-import/live-mirror.ts --snapshot <dir> [--target keyif_m9_catalog]
[--asset-base URL] [--apply]`. Default is **dry-run** (read-only: connects, counts what would be created/updated, validates every
DTO). `--apply` writes.

Guards (fail closed, before any connection):
1. Target DB name comes from `--target` (default `keyif_m9_catalog`) and must be in the allowlist `['keyif_m9_catalog']`. A second
   allowlisted name, `keyif_m9`, is accepted only with `--allow-room-db keyif_m9` (section 6) and a printed row-count preview.
2. The connection URL is built by the script from host `localhost` port 5432 and the validated name, never from ambient `DATABASE_URL`;
   verify with `SELECT current_database()` before each transaction and abort on mismatch.
3. Refuse any URL host other than loopback; refuse names matching live/rehearsal/`keyif`, `keyif_catalog*`, `keyif_mobile*`,
   `keyif_editor`; refuse when `NODE_ENV=production`. No R2/S3 client is imported.
4. `--snapshot` must contain `list.done`; a sha256 of the three files is recorded in the batch row and re-checked on rerun.

Database creation (separate, explicit script step, not part of the importer): `createdb keyif_m9_catalog` (owner), then
`DATABASE_URL=<keyif_m9_catalog url> pnpm --filter @keyif/api prisma:deploy` (`apps/api/package.json` `prisma:deploy`,
`prisma.config.ts` reads `DATABASE_URL`). The wrapper script `apps/api/prisma/scripts/m9-catalog-db.sh` checks the name equals
`keyif_m9_catalog` before running either command. Migrations create extensions (`vector`, `postgis`, `pg_trgm`, `unaccent`), so the
local Postgres must have them (they are already there for `keyif_m9`).

Order, one transaction per step, all idempotent (`INSERT ... ON CONFLICT (id) DO UPDATE`, categories by slug):
1. plan: platform plan row exists (`plan_definitions.code='vendor_free'`, from migrations); abort if missing.
2. vendors: for each distinct `vendor.id` (2: `renoda-acik-katalog`, `renoda-studyo`) create a `users` row (role `VENDOR_USER`, unusable
   random password hash, email `<slug>@catalog.invalid`), `vendor_profiles` (status `APPROVED`, `tax_id='import-<id>'`, plan
   `vendor_free`, `description`, `contact_prefs` from DTO) and a `catalog_import_vendors` row (needed for `priceIndicative`). Same shape
   as `insertVendor` in `apps/worker/src/catalog-import/apply.ts`. Live vendors are never real users locally; there are only these 2.
3. categories (slug match, parent first).
4. products in chunks of 200 (product, images, asset, variants, surface spec in the same chunk transaction); then families; then
   provenance. Reruns update in place; rows missing from the snapshot are never deleted (report only).
5. report: counts per table, created/updated/unchanged, skipped (with reasons), and the validation queries of section 7. Exit code 1
   on any skipped OBJECT without an asset.

Never touches: `users`/`rooms`/`designs` other than the 2 vendor users, any bucket, any other DB.

## 5. What M9-1b matching needs from this DB

Per product (all present after import): category leaf via `products.category_id`; width/depth/height in metres (`products.*`, plus
measured `assets_3d.bounds_*`); `anchor_type`, `fixture_type`; text for tags/style (`style_tags`, `materials`, `colours`, `name`,
`description`; only the 145 Renoda Studio products have tags, ABO relies on category + name); thumbnail (`product_images` sort_order 0,
or `assets_3d.thumbnail_url`); GLB + mobile GLB; licence (section 3).

Capture key to category: `CAPTURE_CATEGORY_SLUG` in `packages/scene-schema/src/taxonomy/catalog.ts` (soft contract, `null` stops
parent fallback) with `captureKeyAncestors`. Matching must query the mapped category **and its descendants** (e.g. `oturma-grubu` has
no direct products but 1168 below it). Coverage in the snapshot: `decor.plant` -> `bitki` 72 products; `lighting.chandelier` and
`lighting.pendant` -> `avize-sarkit` 72; `decor.mirror` -> `ayna` 74; `decor.wall_art` -> `tablo` 362; `textiles.rug` -> `hali` 278;
`seating.sofa` -> `kanepe` 398. **Zero live products** for 17 mapped keys: `textiles.curtain`, `textiles.curtain_rod`, `textiles.blind`,
`lighting.track`, `lighting.led_strip`, `openings.*` (door, window, balcony/glass/sliding/entrance door, roof window), `kids.bed`,
`kids.crib`, `appliances.dryer`, `bathroom.mirror_cabinet`, `utilities.water_dispenser`. Curtain boxes will always fall through to
generation (M9-1c) with this data; the test for `textiles.curtain` must expect "no candidate".

Embeddings: the only vector column is `product_images.embedding vector(512)` + `embedding_model_version` (schema comment: visual
search, second increment); no code on this branch reads or writes it and no vector index exists (init migration only). The DTO has
none, so all rows import with NULL. M9-1b v1 needs none: filter by category + size tolerance (hard gates in `M9-00-plan.md` section
"Thresholds": +/-10-15 %), rank by size fit then name/tag text. Embeddings, if wanted later (M9-A on-device vector), are computed by a
separate worker job from the remote thumbnails with the model chosen in M7-04b and stored with its `modelVersion`; that needs an owner
decision on fetching ~4.5k public images. Suggested indexes now (additive migration only if profiling needs them): none beyond the
existing `products(category_id, status)`; the candidate set per category is <= 400 rows, so a size filter is a sequential scan of a
few hundred rows. Re-evaluate only if candidates are loaded without a category.

## 6. API options and recommendation

(a) Second dev API instance on `keyif_m9_catalog`. Pro: the main M9 DB stays untouched, easy to drop. Con: rooms, the test user and
scan documents live in `keyif_m9`; M9-1b needs rooms and catalogue in one request (`RoomsService` reads the room document, the match
reads products, the accept writes `capturedEdits` with a product id). Cross-DB joins do not exist, the phone would talk to two APIs
with two JWT secrets/users, and the AI candidate code (`apps/api/src/ai/candidate-query.service.ts`) uses the same Prisma client.

(b) Import into `keyif_m9` itself. Pro: one API (port 3500, `apps/api/.env`), same user, same rooms, real end-to-end test from the
phone. Con: pollutes the dev DB (reversible: all rows are keyed by the live ids and the batch id; delete by vendor).

**Recommendation: both, in sequence.** `keyif_m9_catalog` is the verification target: run the importer there first, run the parity checks
(section 7) and the API/vitest db-checks against it with a throwaway API instance if needed. Once green, run the same importer once
against `keyif_m9` with `--target keyif_m9 --allow-room-db keyif_m9` and the printed preview (it only inserts catalogue tables and the
2 vendor users, never rooms). The M9 API then serves both. Before that run, a read-only count of `products`/`vendor_profiles` in
`keyif_m9` is needed (legacy seed rows share no slugs with the hashed live slugs, but the check is part of the dry-run output).
Keep `keyif_m9_catalog` afterwards as the clean reference copy and the rollback source.

## 7. Verification (acceptance for the implementation task)

1. Dry-run prints expected counts: 4718 products, 4575 assets, about 18k images, 2 vendors, 2 families, 4573 model-provenance rows
   (+ 456 texture rows), 0 skipped; second `--apply` reports 0 created.
2. SQL assertions: every ACTIVE OBJECT has exactly one `assets_3d` with `is_current AND status='VALIDATED'`; no URL column contains a
   host other than the configured asset base; dims positive; each SURFACE has one spec.
3. Parity: start a dev API on the copy and compare `GET /products/:slug` and `/products?pageSize=60` (list) with the snapshot for a
   sample of 200 slugs plus all SURFACE and all family products: `allowedAnchors`, `mountable`, `carriesItems`, `acceptsRecessed`,
   `recess*`, `priceIndicative`, `has3d`, `thumbnailUrl`, `category`. Any difference means a placement rule or migration is missing
   locally and is reported, not patched in the importer.
4. Credits: `/products/<slug>/credits` equals the snapshot record for the same sample.
5. Browser check (manual): one GLB loads in the web editor through the chosen asset-base option (section 2).

## 8. Risks and open questions for the owner

1. **CORS (risk):** local web/WebView probably cannot load GLBs from `assets.renoda.app`. Recommended fix is a local read-only caching
   proxy; the alternative is a live R2 CORS change. Which one? (Public reads of ~tens of MB for tests are assumed fine.)
2. Two-step plan: verify in `keyif_m9_catalog`, then import into `keyif_m9` for the end-to-end phone run. OK?
3. No curtains, doors or windows exist in the live catalogue; M9-1b can only match them after import work in the catalogue track.
4. ABO products have no tags or descriptions; matching quality for style rests on category + size + name. Accept for v1?
5. Synthetic provenance rows are marked batch `m9-live-mirror-*`; they must never be copied to live (the script is local-only by guard).
6. The snapshot is a point-in-time copy (2026-11-07); live catalogue changes after that are not reflected until the crawler is rerun
   (read-only, 0.35 s between requests, resumable).
7. Category ids differ from live (slug match). Any M9 data that stores a live category id would not resolve locally; use slugs.

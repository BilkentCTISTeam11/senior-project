# M9-1b-0: Live catalogue copy for local matching (`keyif_m9_catalog`)

Status: spec rev 2, 2026-11-08, after architect review (rev 1 = commit 8e0f9c67). Branch `feature/m9-1a-detector` (main `ec53a45a`
merged). Nothing in this spec has been run: no DB write, no migration, no network call.

## Review changes (rev 2)

1. Textures: unique `(source_product_id, slot, COALESCE(variant_key,''))` handled with a positional `variant_key` (approximation, section 3).
2. SURFACE products get `catalog_source_products` rows too, with the surface key shape `^source:[a-z0-9-]{1,64}$` (section 3).
3. Every NOT NULL provenance/batch column has a stated source; batch row is created before the vendor binding (sections 3, 4).
4. Idempotency: uuid5 ids, batch id from the snapshot digest, `DO UPDATE ... WHERE IS DISTINCT FROM`, never SET `kind`/`vendor_id` (section 4).
5. Families: only 1 of 5 and 1 of 4 members are in the snapshot, so both are skipped; the 7 missing slugs are a follow-up crawl item (sections 1, 7, 8).
6. Guards: explicit credential source, hard-coded wrapper URL, reuse of `connectTarget`, ack of the dry-run digest, migration preflight,
   rollback order, demo-product exclusion, boundary-test rules (sections 4, 6). Also added: parent-mismatch hard fail, sorted-set credit compare,
   `inet_server_addr` check.

Purpose. M9-1b matches each detected object box (key such as `decor.plant`, measured w/h/d in metres) to a real catalogue product and
places it. It needs the live catalogue locally. The owner approved a local DB `keyif_m9_catalog` holding a copy. The live catalogue was
fetched read-only from the public API into a snapshot outside the repo (not committed):

`/private/tmp/claude-501/-Users-ulasctmac-projects-renoda-m9/ee6e8038-d4aa-4d4a-a48a-bec803cfa856/scratchpad/catalog-snapshot/`
(`list.jsonl`, `categories.json`, `detail.jsonl` = one `{slug, detail, credits}` per line, `catalog-crawl.py` one level up).

Snapshot facts (verified by streaming the files): 4718 products = 4575 OBJECT (all have a GLB, tier `TIER1_TEAM`) + 143 SURFACE (60 are
paints with `paintHex`; 87 material variants on 37 of the others); 2 vendors; 76 leaf categories used out of 119 in the public tree (17
roots); no bundles; no door/window/opening products; all prices TRY and "indicative"; 145 products carry description/styleTags/materials/
colours (the Renoda Studio set), the 4518 ABO products carry none. Licences: `CC-BY-4.0` 4518 (source `abo`), `LicenseRef-Meta-SAM` 28
(`renoda-sam3d`), `CC0-1.0` 27 (`renoda-fixture`); 2 objects (`renoda-blender` spots) have no credit record; 456 surface texture credits
(`ambientcg`, `polyhaven`, CC0). Families: 2 families seen in the DTOs, 9 members in total, but only 2 of them are in the snapshot.

## 1. DTO to schema mapping

Schema: `apps/api/prisma/schema.prisma` (models `Product`, `ProductImage`, `Asset3D`, `ProductVariant`, `ProductSurfaceSpec`,
`ProductFamily`, `ProductFamilyMember`, `Category`, `VendorProfile`, `CatalogSource*`). Live ids of imported rows are deterministic uuid5
values, so **keep the live id as primary key** for products, images, assets, variants, vendors. Categories are matched by slug.

| DTO (`detail`) | Column | Note |
|---|---|---|
| `id`, `slug`, `name`, `description` | `products.id/slug/name/description` | upsert key id; slug unique |
| `kind` | `products.kind` | set on INSERT only (trigger `products_kind_immutable`) |
| `price`, `currency` | `price`, `currency` | |
| `width`, `depth`, `height` | same, metres | CHECK `products_dims_positive_finite`; all 4718 pass. SURFACE rows hold placeholder dims, the real tile size is the spec |
| `anchorType`, `fixtureType` | `anchor_type`, `fixture_type` | |
| `materials`, `colours`, `styleTags` | `materials`, `colours`, `style_tags` | text arrays; empty for ABO |
| `externalUrl` | `external_url` | always null |
| `averageScore`, `reviewCount` | `average_score`, `review_count` | both 0 |
| `isBundle` (+`bundleMembers`) | `is_bundle` | none in snapshot: refuse a row with members (fail loud) |
| `vendor.id` | `products.vendor_id` | set on INSERT only (trigger `products_vendor_immutable_trg`); placeholder vendors, section 4 |
| `categorySlug` | `products.category_id` | resolved by slug in the target DB |
| `images[]` {id,url,width,height} | `product_images` id,url,width,height; `object_key` = URL path without host and leading slash; `sort_order` = array index | `embedding`, `embedding_model_version` stay NULL |
| `asset` {id,version,tier,glbUrl,mobileGlbUrl,usdzUrl,thumbnailUrl,triangleCount,boundsWidth/Depth/Height,heightMap,recessDepth,recessShape} | `assets_3d` same columns | constants: `source_format='GLB'`, `status='VALIDATED'`, `is_current=true`; `glb_object_key` from the URL path |
| `variants[]` | `product_variants` id,name,type,value,price_delta,available,sort_order,sku,stock,min_stock,lead_time_days | `value` is a remote texture URL for SURFACE `MATERIAL` variants |
| `surface` | `product_surface_specs` (targets, price_unit, repeat_width/height, *_map_url, paint_hex/code, coverage, coats, waste_pct, pack_m2) | deferred consistency trigger: SURFACE product and spec in the same transaction |
| `family` {id,axis,members[]} | `product_families` (id, vendor_id) + `product_family_members` (product_id, family_id, label, axis, colour_hex, sort_order) | **only when every member is in the snapshot**; else skip and report. `is_default` not in DTO: first member by order. Today both families are skipped (below) |
| `credits` | provenance tables, section 3 | |

Families (rev 2). Family `b65e7b84-...` lists 5 members, `975258e6-...` lists 4; the snapshot holds 1 and 1 of them (list.jsonl does not
contain the others either; the public list probably shows one card per family). The two present products import as standalone products.
Follow-up crawl item (not done here; polite crawl `GET /products/<slug>` and `/credits`, 0.35 s apart, owner go as for the first crawl):
`siva-ustu-ince-led-spot-80-f47be935`, `siva-ustu-ince-led-spot-120-90d4d9af`, `siva-ustu-ince-led-spot-150-8b17e004`,
`siva-ustu-ince-led-spot-200-f0dde9ed`, `siva-ustu-silindir-led-spot-60-9d6ef85e`, `siva-ustu-silindir-led-spot-75-5f9c4dda`,
`siva-ustu-silindir-led-spot-110-af3f1e48`. After they are in `detail.jsonl` the rerun creates the 2 families (9 members) and 7 more
objects. These are `renoda-blender` spots (no credit record).

Not stored, recomputed by the API on read (verify parity, section 7): `priceIndicative` (true when the vendor has a
`catalog_import_vendors` row, `apps/api/src/catalog/price-indicative.ts`), `allowedAnchors`, `mountable`, `carriesItems`,
`acceptsRecessed`, `resolvedRecessDepth`, `recessEligible`, `recessPlacementReason` (from `category_placement_rules`, seeded by
migrations), `thumbnailUrl`/`has3d`, `otherFromVendor`, `category.parent`, `currentValidatedAsset`.

Fields the DTO lacks, and what we do:
- `brand`, `sku`, `stock`, `min_stock`, `lead_time_days`, `moderated_*`, `taken_down_*`: NULL.
- `status`: constant `ACTIVE` (the public API only lists active, non-taken-down, approved-vendor rows, `public-where.ts`).
- `view_count`, `place_count`: 0. `created_at/updated_at`: import time. `search_vector`: filled by the existing trigger.
- Asset: `source_format`, `file_size`, `raw_object_key`, `processing_ms`, `reviewed_*`, repair columns: constant/NULL.
- Cannot be represented: live reviews, questions, favourites, campaigns, interaction counters, live creation dates, vendor documents and
  the original private model names. None is needed for matching.
- Categories: `categories.json` gives id, slug, name, nameEn, depth, roomTypes, children. `sort_order` = position among siblings; `status`
  ACTIVE. Migrations already create most of the tree with their own random ids, so **match by slug**: reuse the local row (report
  name/roomTypes drift, do not overwrite) and create only missing slugs, parent first. **Hard fail** when a local row with that slug has a
  different parent slug than the snapshot. Category ids differ from live; nothing downstream may depend on them. Placement rules come from
  the migrations; the importer never writes `category_placement_rules`.

## 2. Assets and URLs

All GLBs, mobile GLBs and images stay at `https://assets.renoda.app/...` (keys `products/<productId>/assets/<assetId>.glb`,
`.mobile.glb`, `products/<productId>/images/<imageId>.jpg`, surface maps under `catalog/surfaces/<source>/<slug>/<sha>.webp`, studio
objects under `catalog/objects/renoda-blender/...`). Nothing is downloaded into the repo or MinIO.

The API stores and returns **full URLs from the columns** (`product_images.url`, `assets_3d.glb_url`, `mobile_glb_url`, `thumbnail_url`,
`variants.value`, `*_map_url`); `StorageService.publicUrlFor(key)` (`ASSET_PUBLIC_URL`) is used only for new uploads and proxy meshes
(`apps/api/src/storage/storage.service.ts`, `proxy-meshes.controller.ts`). So imported rows point at the remote host and **no env change
is needed for reads**. A dev API on the copy keeps `ASSET_PUBLIC_URL=http://ulass-macbook-pro.local:9000/keyif-m9` so test uploads never
go to the live host.

Risk to verify, not fetched: R2 CORS for `assets.renoda.app` allows only `https://renoda.app` and `https://m.renoda.app`
(`docs/ops/deploy-ai-server.md` section 1 step 3; `docs/tasks/catalog/CV2-05b-seed-import-plan.md` R19). The dev web
(`http://ulass-macbook-pro.local:5573`, also the page origin of the phone WebView editor) therefore very likely cannot load GLBs or
textures through `GLTFLoader`/`TextureLoader` (both need `Access-Control-Allow-Origin`; `apps/web` sets no CSP that would change this),
while plain `<img>` thumbnails work. Options:
1. **Recommended: rewrite base at import** (`--asset-base <url>`, default `https://assets.renoda.app`) plus a small read-only caching
   reverse proxy outside the repo (cache dir in scratchpad) that forwards `GET` to `assets.renoda.app` and adds
   `Access-Control-Allow-Origin` for the dev origins. Original host stays in provenance `source_url`; only display URLs are rewritten.
2. Ask the owner to add the dev origins to the R2 CORS rule (live config change).
3. Mirror the matched GLBs into the local bucket (existing `local-seed --assets mirror` pattern); needs an owner go.
Confirm the CORS failure with one browser request before building the proxy.

## 3. Licence and provenance

The credits endpoint (`apps/api/src/catalog/credits.service.ts`: `forProduct`, `catalog`) reads `catalog_source_models`,
`catalog_source_images`, `catalog_source_textures`, all joined through `catalog_source_products` (`sp.id = sm.source_product_id`,
`sp.id = st.source_product_id`, then `sp.product_id`/`sm.product_id`). `products` has no licence column. So the importer writes minimal
synthetic provenance. Ids are uuid5 over a fixed namespace constant and the natural key (`m9-live-mirror:<table>:<key>`).

- **`catalog_import_batches`** (one row, created first). `id = 'm9-live-mirror-' + first 12 hex of the snapshot digest` (digest =
  sha256 of the three per-file sha256 lines in fixed order list, categories, detail). `kind='BULK_ABO'` (allowed by the kind CHECK; the kind
  is not interpreted by credits), `status='APPLIED'`, `profile='m9-live-mirror'`. NOT NULL columns, none left to chance:
  `tool_commit` = `git rev-parse HEAD` passed by the wrapper as `--tool-commit`; `manifests_sha256` = snapshot digest; `registry_sha256` =
  sha256 of `categories.json`; `selection_sha256` = sha256 of the sorted product ids joined by newline; `plan_sha256` = sha256 of the
  canonical dry-run plan JSON (also the ack digest, section 4); `report_sha256` = sha256 of the dry-run report JSON (planned counts);
  `upload_plan_sha256` = sha256 of the constant string `m9-live-mirror:no-upload` (nothing is uploaded); `metadata_sha256` NULL;
  `counts` JSON. All hashes satisfy `^[a-f0-9]{64}$`. `ref_batch_id`, `rolled_back_at` NULL.
- **`catalog_source_products`**, one per product with a credit record or a surface (4716 rows). OBJECT: `source` = credit source
  (`abo`, `renoda-fixture`, `renoda-sam3d`), `product_key = source || ':family:' || md5(productId)` (CHECK key shape). **SURFACE**:
  paints (`paintHex` set) use `source='renoda-paint'`; others use the colour credit's source (`ambientcg`/`polyhaven`); the key is
  `source || ':' || md5(productId)`, matching `^source:[a-z0-9-]{1,64}$` (migration 20261102130000, lines 54-55). `record_sha256` = sha256
  of the canonical credit-plus-surface JSON; `family_original_key` NULL. Needed by the textures FK and the credits join.
- **`catalog_source_models`** (OBJECT, 4573 rows): `source_product_id`, `product_id`, `asset_id` (= DTO `asset.id`), `model_key =
  'live-mirror:' || productId`, `category_slug` = DTO `categorySlug` (was missing in rev 1), `mount` = `anchorType` lower-case,
  `licence_id/licence_url/author/attribution/changes` verbatim from the credit, `licence` JSON `{model:{sourceUrl},generator:{name,termsUrl}}`,
  `photo_provenance` JSON `{author,licenceId,sourceUrl,changes}` for SAM3D (else NULL), `record_sha256` = sha256 of canonical credit JSON,
  `upstream_item_id` and `private_name` NULL, `scale_evidence = 'live-mirror: not recorded in the public DTO'`, `derivation = '{}'`.
- **`catalog_source_images`** (17,598 rows): credit `images[i]` pairs with DTO `images[i]` (counts equal for all 4573 objects, verified).
  `role`, `author`, `source_url`, `changes` verbatim; `licence` JSON `{id, termsUrl, attribution}`; `sha256` (not in DTO) = sha256 of the
  image URL; `product_image_id` = DTO image id.
- **`catalog_source_textures`** (456 rows), one per `credits.textures[]` entry, `source_product_id` = the surface's source product. Fields:
  `source`, `slot`, `licence_id/url`, `author`, `source_url`, `changes` verbatim; `shared=true`, `object_key` NULL (CHECK
  `shared = (object_key IS NULL)`); `asset_id` = the `id=` value of `source_url`; `sha256` = sha256 of the matching map URL
  (`colorMapUrl`/`normalMapUrl`/`roughnessMapUrl`, or of `source_url` when the surface has none, as for paints). `product_image_id` NULL.
  **Unique key `(source_product_id, slot, COALESCE(variant_key,''))`**: 37 surfaces carry 2-8 `color` credits (and repeated `normal`/
  `roughness`) with no `variantKey` in the DTO. We define `variant_key` positionally: the first credit of a slot gets NULL, the i-th (i >= 1)
  gets `'v' || i`, in DTO order. This is an **approximation**: it only keeps rows distinct and credited; it does not prove that credit i
  belongs to variant i. Evidence for the guess: of the 83 non-paint surfaces, all satisfy `#colour credits = 1 + #variants`; the other 60
  are paints, which by design have 0 colour credits (colour comes from `paintHex`, only shared normal/roughness are credited). Credits
  display per source/slot, so a mispairing changes no attribution text.
- The 2 `renoda-blender` objects have no credit record (own work, not a credited source): no model rows; they still get a
  `catalog_source_products` row only if a source value allowed by the CHECK applies (`renoda-blender` is allowed after migration
  20261103120000); otherwise none. Listed in the report.
- Check after apply: no ACTIVE `abo` product without a `CC-BY-4.0` model row; credits endpoint output equals the snapshot `credits` for a
  sample, comparing `models`, `images` and `textures` as **sorted sets** (the API orders by `model_key`, `pi.sort_order`, `st.source, st.slot, st.id`,
  which differs from the DTO array order).

Licence meaning: ABO objects need on-screen attribution (author "Amazon.com", CC BY 4.0, changes statement). SAM3D rows keep
`LicenseRef-Meta-SAM` and the generator terms URL. The UI that shows a matched product must show the credit line (reuse `creditLine`).

## 4. Importer design

Location: `apps/worker/src/catalog-import/live-mirror.ts` (+ `live-mirror.test.ts`). It must satisfy `boundary.test.ts` in the same folder:
no `fetch`/network imports, and no import of `config`, `db`, `storage`, `dotenv`, `prisma*`, queues. It reads the snapshot with `node:fs`
and talks to Postgres only through `connectTarget` from `target.ts` (lines 6-28: checks `current_database()`, `current_schema()='public'`,
`inet_server_port()` against the resolved target; `readOnly` sets the whole session read-only). Add a profile `m9-catalog` to
`profile.ts` (`ImportProfile` union, `resolveProfile` branch, its tests) that accepts only the allowlisted names and returns an
`ImportTarget` with inert bucket/publicUrl fields (no S3 client is ever created). Extra check in the importer after connect:
`inet_server_addr()` is NULL (unix socket) or loopback.

Run: `pnpm --filter @keyif/worker exec node --import tsx src/catalog-import/live-mirror.ts --snapshot <dir> --tool-commit <sha>
[--target keyif_m9_catalog] [--asset-base URL] [--apply --ack <12hex>] [--rollback --batch <id>]`. **Dry-run is the default** and runs in a
read-only session: validates every DTO offline (also when the DB does not exist yet), prints created/updated/unchanged/skipped counts, the
plan sha256 and its first 12 hex (the ack). `--apply` requires `--ack` equal to that digest for the target, so apply cannot run without
the same dry-run having been read.

Credentials, explicitly: the importer reads only `M9_CATALOG_DATABASE_URL` and never `DATABASE_URL` or any `.env`. The wrapper
`apps/api/prisma/scripts/m9-catalog-db.sh` hard-codes `postgresql://keyif:keyif@localhost:5432/keyif_m9_catalog?schema=public` (the same local
dev role as `apps/api/.env`, no secret) and exports both `M9_CATALOG_DATABASE_URL` and `DATABASE_URL` to it. This matters because
`apps/api/prisma.config.ts` line 5 loads `apps/api/.env`, which points at `keyif_m9`; dotenv does not override variables already
set, so the exported value wins, and the wrapper additionally verifies `SELECT current_database()` (via `psql`/`pg`) equals
`keyif_m9_catalog` immediately before `prisma migrate deploy`, and refuses if it does not. Database creation (`createdb keyif_m9_catalog`)
is an explicit owner-run step in the wrapper, not part of the importer. Migrations create the extensions (`vector`, `postgis`, `pg_trgm`,
`unaccent`), already available for `keyif_m9`.

Guards (before any connection): the name must be in the allowlist `['keyif_m9_catalog']`; `keyif_m9` only with `--allow-room-db keyif_m9`
(section 6); loopback host only; refuse live/rehearsal names, `keyif`, `keyif_catalog*`, `keyif_mobile*`, `keyif_editor`; refuse
`NODE_ENV=production`. `--snapshot` must contain `list.done`; the three file hashes are recorded in the batch and re-checked on rerun.

Order (each step one transaction; chunks of 200 products):
1. preflight: `plan_definitions` row `code='vendor_free'` exists; `_prisma_migrations` has all 67 directories of
   `apps/api/prisma/migrations` finished and none failed (exit with "run migrate deploy" otherwise).
2. **batch row first** (`ON CONFLICT (id) DO NOTHING`); `catalog_import_vendors.batch_id` is a NOT NULL FK to it.
3. vendors (2): find by `vendor_profiles.slug`; if absent create `users` (role `VENDOR_USER`, unusable random hash, email
   `<slug>@catalog.invalid`), `vendor_profiles` (id = live id, status `APPROVED`, `tax_id='import-<id>'`, plan `vendor_free`, DTO description
   and `contact_prefs`), `catalog_import_vendors` (as `insertVendor` in `apply.ts`). If present, reuse its id for `vendor_id` and report it.
4. categories (slug match, parent first, parent-mismatch hard fail).
5. products with images, asset, variants, surface spec per chunk; then families (only complete ones); then provenance.

Idempotency rules. All inserts are `ON CONFLICT (<real unique>) DO UPDATE SET ... WHERE (cols) IS DISTINCT FROM (EXCLUDED.cols)`. This is
required because `products_content_touch_trg` and `product_images_content_touch_trg` bump `content_version` on any UPDATE of content, so a
no-op rewrite must not happen. The SET list never contains `kind` or `vendor_id` (immutability triggers); an existing row with a different
kind or vendor aborts the row with a report line. Real unique keys (schema.prisma ~1970-2030): `catalog_source_products` `source_product`
`(source, product_key)` and `product_id`; `catalog_source_models` `product_id`, `model_key`, `asset_id`; `catalog_source_images`
`(source_model_id, sha256)` and `product_image_id`; `catalog_source_textures` the COALESCE index and `product_image_id`. Because ids are
uuid5 of the natural key, a rerun addresses the same rows. A new snapshot gives a new batch id; existing provenance rows move to the new
batch via the same DO UPDATE (`batch_id` differs), the old batch row stays. Rows missing from a newer snapshot are reported, never deleted.

Rollback (`--rollback --batch <id>`, same guards and ack): all provenance FKs are RESTRICT, so delete in this order: `catalog_source_images`,
`catalog_source_textures`, `catalog_source_models`, `catalog_source_families`, `catalog_source_products` (by `batch_id`); then products of
the batch (cascades images, assets, variants, specs, family members), then families, then `catalog_import_vendors`, vendor profiles and users
that this importer created (not reused ones), last the batch row. Do not use `rollback.ts` of the real importer.

Never touches: users other than the 2 vendor users, rooms, designs, any bucket, any other DB.

## 5. What M9-1b matching needs from this DB

Per product (all present after import): category leaf via `products.category_id`; width/depth/height in metres (`products.*`, plus
measured `assets_3d.bounds_*`); `anchor_type`, `fixture_type`; text (`style_tags`, `materials`, `colours`, `name`, `description`; only the
145 Renoda Studio products have tags, ABO relies on category + name); thumbnail (`product_images` sort_order 0, or
`assets_3d.thumbnail_url`); GLB + mobile GLB; licence (section 3).

Capture key to category: `CAPTURE_CATEGORY_SLUG` in `packages/scene-schema/src/taxonomy/catalog.ts` (soft contract, `null` stops parent
fallback) with `captureKeyAncestors`. Query the mapped category **and its descendants** (`oturma-grubu` has no direct products but 1168
below it). Snapshot coverage: `decor.plant` -> `bitki` 72; `lighting.chandelier` and `lighting.pendant` -> `avize-sarkit` 72;
`decor.mirror` -> `ayna` 74; `decor.wall_art` -> `tablo` 362; `textiles.rug` -> `hali` 278; `seating.sofa` -> `kanepe` 398. **Zero live
products** for 17 mapped keys: `textiles.curtain`, `textiles.curtain_rod`, `textiles.blind`, `lighting.track`, `lighting.led_strip`,
`openings.*` (door, window, balcony/glass/sliding/entrance door, roof window), `kids.bed`, `kids.crib`, `appliances.dryer`,
`bathroom.mirror_cabinet`, `utilities.water_dispenser`. Curtain boxes always fall through to generation (M9-1c); the test for
`textiles.curtain` must expect "no candidate".

Imported catalogue only. `keyif_m9` also holds the 45 legacy demo seed products (vendors `lal-ev`, `mera-form`, `odak-nesne`), which stay
matchable by default. M9-1b candidate queries must restrict to imported-catalogue vendors: `EXISTS (SELECT 1 FROM catalog_import_vendors
civ WHERE civ.vendor_profile_id = p.vendor_id)` (the same predicate that drives `priceIndicative`). This keeps results identical in
`keyif_m9_catalog` and `keyif_m9`.

Embeddings: the only vector column is `product_images.embedding vector(512)` + `embedding_model_version`; no code on this branch reads or
writes it and no vector index exists. All rows import NULL. M9-1b v1 needs none: filter by category + size tolerance (hard gates in
`M9-00-plan.md`, +/-10-15 %), rank by size fit, then name/tag text. Embeddings, if wanted later, are computed by a separate worker job from
the remote thumbnails with the model chosen in M7-04b and stored with its `modelVersion` (needs an owner decision on fetching ~4.5k public
images). Indexes: none needed now; candidate sets per category are <= 400 rows (existing `products(category_id, status)`).

## 6. API options and recommendation

(a) Second dev API instance on `keyif_m9_catalog`. Pro: `keyif_m9` untouched. Con: rooms, the test user and scan documents live in
`keyif_m9`; M9-1b needs rooms and catalogue in one request, there are no cross-DB joins, and the phone would talk to two APIs with two
JWT secrets/users.

(b) Import into `keyif_m9` itself. Pro: one API (port 3500, `apps/api/.env`), same user and rooms, real end-to-end test. Con: pollutes the
dev DB (reversible by batch, section 4).

**Recommendation: both in sequence.** `keyif_m9_catalog` is the verification target: import, run section 7. Then run the same importer once
with `--target keyif_m9 --allow-room-db keyif_m9`. Extra requirements for that second step:
- dry-run first against `keyif_m9` (read-only session); `--apply` needs `--ack` of that dry-run's 12-hex digest (as in `profile.ts`);
- migration preflight (step 1 above): `keyif_m9` may be behind the 67 migration directories; if so stop, the owner decides on
  `migrate deploy` for `keyif_m9` as a separate step;
- vendors found or reused by slug; provenance is skipped for any product that already has a real provenance row from another batch;
- the preview prints existing `products`/`vendor_profiles` counts and any slug collision (none expected: live slugs carry a hash suffix);
- rollback as in section 4. `keyif_m9_catalog` stays as the clean reference copy.

## 7. Verification (acceptance for the implementation task)

1. Dry-run prints, for the current snapshot: 4718 products, 4575 `assets_3d`, 17,832 `product_images`, 2 vendors, **0 families created, 2
   skipped (7 members absent)**, provenance 4716 `catalog_source_products` (4573 object + 143 surface; 4571 if the 2 `renoda-blender`
   objects get none), 4573 models, 17,598 source images, 456 textures, 0 other skips. After the follow-up crawl of the 7 slugs: 4725
   products, 2 families, 9 members. A second `--apply` reports 0 created, 0 updated, and `content_version` unchanged on every product.
2. SQL assertions: each ACTIVE OBJECT has exactly one `assets_3d` with `is_current AND status='VALIDATED'`; no URL column has a host other
   than the configured asset base; dims positive; each SURFACE has one spec and one `catalog_source_products` row.
3. Parity: start a dev API on the copy and compare `GET /products/:slug` and the list with the snapshot for 200 sampled slugs plus all
   SURFACE and all family products: `allowedAnchors`, `mountable`, `carriesItems`, `acceptsRecessed`, `recess*`, `priceIndicative`,
   `has3d`, `thumbnailUrl`, `category`. A difference means a placement rule or migration is missing locally; report, do not patch.
4. Credits equal the snapshot for the same sample (sorted sets, section 3).
5. Guard tests (unit, no DB): wrong name, non-loopback host, missing ack, `boundary.test.ts` still green.
6. Browser check (manual): one GLB loads in the web editor through the chosen asset-base option.

## 8. Risks and open questions for the owner

1. **CORS (risk):** local web/WebView probably cannot load GLBs from `assets.renoda.app`. Recommended fix is the local read-only caching
   proxy; alternative is a live R2 CORS change. Which one?
2. Two-step plan: verify in `keyif_m9_catalog`, then import into `keyif_m9` for the phone run. OK?
3. Follow-up crawl of the 7 missing family-member slugs (read-only, polite, 0.35 s). Approve, or leave the families out?
4. No curtains, doors or windows exist in the live catalogue; M9-1b can only match them after catalogue-track work.
5. ABO products have no tags or descriptions; style matching rests on category + size + name. Accept for v1?
6. Texture `variant_key` is an approximation; the legacy demo products are excluded from matching by the imported-vendor predicate.
7. Synthetic provenance rows live in batch `m9-live-mirror-*`; they must never be copied to live (local-only guard).
8. The snapshot is point-in-time (2026-11-07); live changes are not reflected until the crawler is rerun.
9. Category ids differ from live (slug match). Any M9 data that stores a live category id would not resolve locally; use slugs.

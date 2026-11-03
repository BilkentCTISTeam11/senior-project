# CV2-16b1b — Textured surfaces wave 1 (ambientCG / Poly Haven CC0): parquet, tile, stone, wallpaper, carpet, concrete

Status: SPEC rev 4.2 (2026-11-03): owner keeps both compare candidates; colour quality step-down to q70 (§3.3, §3.4, §13). Rev 4.1: §3.2 tileability is a band-mean test plus a step test after review. Rev 4: screens recalibrated from the step-0 evidence (orchestrator decision). Rev 3: owner accepted all recommendations (§12). Rev 2: architect review (APPROVE WITH CHANGES) folded in, log §13. Docs only. Base `origin/main` 8fc13a6b (PR #63; 16b1a, 16c1, 16c2 merged).
Slice 1b of track 16b in `CV2-16-catalogue-completion-plan.md` (rev 2, §0a/0b/0b2, §16b, §16h, §16i). ClickUp z8tj1hu16q, z8tj1hpghm.
Builds on `CV2-16b1a-surface-apply-paint.md` (`--kind surface`, frozen pinned set, `BULK_SURFACE`, `catalog_source_textures`, M4).
Size L. Result: ~90 textured SURFACE products (and ~120 colourway variants) sold by Renoda Stüdyo. Each is priced per m² as "tahmini",
included in the design cost, open to quote requests, rendered at the true tile scale on floors and walls, and credited on `/credits`.

## 0. Decisions in force
- **Owner 0a/0b/0b2.**
  - Every product is sellable and sold as Renoda Stüdyo (`renoda-studyo`). Sellable means a listing plus a quote request; the price
    shows as "tahmini" and counts in the design cost.
  - Sources: ambientCG and Poly Haven (both CC0), downloaded one item at a time. Poly Haven is fetched by hand or throttled, never scraped.
  - We take **all** the relevant materials. Waves stage the rollout; the end state is about 700 surfaces (1c finishes it).
  - Colourways become **variants** when they share the normal and roughness maps. Distinct materials are separate products.
  - Where an ambientCG and a Poly Haven material compete, compare them at equal size and pixel budget and keep the better (§3.4).
  - New categories stay hidden until they hold ≥2 cards (16a §3, automatic).
  - Archibase, BlenderKit, ShareTextures, NC sets and manufacturer BIM are FORBIDDEN. No GPL/AGPL code in the shipped app.
- **Plan §16b.** 1024 px primary (high-res later); ≤512 px WebP thumbnails rendered by us; content-addressed keys
  `catalog/surfaces/<source>/<assetId>/<sha256>.<ext>`; screens (repeat 0.05–5 m, aspect vs stated size, tileability, bytes, allow-listed
  licence); importer and vendor upload converge on **one encoding**, decided here (§3.3).
- **Live gates.** Only `main` + `infra/deploy.sh origin/main`, after a backup, owner go at G-D1, G-R1, G-A1.

## 1. Verified facts (8fc13a6b)
| Fact | Where |
|---|---|
| Spec schema: targets 1–3, `M2`/`LITRE`, repeat 0.05–5 m. An ACTIVE M2 product needs `colorMapUrl` (`surfaceSpecProblem(spec, true)`). There is no AO slot. | `packages/catalog-manifest/src/surface-spec.ts:10-33,52-66` |
| Record schema is paint-only: `setId` literal `cv216-w1a-paint`; `materials` enum = `PAINT_MATERIALS`; one 512² WebP image; textures max 4; no variants | `surface-import.ts:56,63,142-169` |
| The static planner calls `surfaceSpecProblem(record.spec, true)`. With no URL in the record, an M2 record would BLOCK `spec_invalid:colorMapUrl`. | `surface-import.ts:636-637` |
| Price check: integer, multiple of 50, inside the leaf band, unit = band unit | `surface-import.ts:638-652` |
| Ids: uuid5 `surface:<productKey>:{product,source,image:<sha>,texture:<slot>}`. Non-shared textures are uploaded under the record prefix. | `surface-import.ts:193-233` |
| Apply inserts products (1×1×0.01, anchor = first target), spec, one image, source product (`record_sha256`) and texture rows (`variant_key` NULL), then sets `moderated_version`. There are no variants. | `apps/worker/src/catalog-import/surface.ts:666-790` |
| `generate --kind surface` is paint-only and writes `surface-set-cv216-w1a.json` (`generate_exists` guard) | `surface.ts:170-228` |
| `catalog_source_textures`: slot CHECK `color/normal/roughness/thumbnail`; source CHECK = `renoda-paint/ambientcg/polyhaven`; `variant_key` column; unique `(source_product_id, slot, COALESCE(variant_key,''))` | `migrations/20261102130000_catalog_surface_provenance/migration.sql:82-110` |
| `catalog_source_products` key CHECK already accepts `ambientcg:<[a-z0-9-]{1,64}>` and `polyhaven:…` | same migration `:52-55` |
| Families (05v) are **OBJECT-only** (DB trigger) | `migrations/20261029110000_product_families/migration.sql:134-135` |
| `ProductVariant {name, type MATERIAL/COLOUR/FINISH, value, priceDelta, available, sortOrder, sku}`. Nothing has an FK to it; designs store `variantId` in the scene JSON. | `schema.prisma:743-747,776-798`; `MaterialRef.variantId` in `surfaceProducts.ts:75-81` |
| The renderer takes a `MATERIAL` variant whose `value` is an http(s) or root URL as the colour map, and keeps the spec's normal and roughness maps | `apps/web/src/editor/three/productSurfaceTextures.ts:70-84,97-101` |
| UVs are metres; repeat = 1/repeatWidth, 1/repeatHeight; anisotropy 8; LRU cache of 32 URLs; colour map sRGB, others linear | `productSurfaceTextures.ts:13,22-27,114-121` |
| The M2 material uses `map`, `normalMap` (scale 1) and `roughnessMap`; the library bump map is off once a normal map exists | `RoomShell.tsx:88-110` |
| The surface card thumbnail is the **full colour map**; variants show as text chips | `apps/web/src/editor/sheets/SurfaceCatalog.tsx:168-171,192-214` |
| Cost: M2 quantity = area rounded up to 0.01 m² (no waste factor); unit price = price + variant `priceDelta`; one line per (product, variant, target) | `packages/scene-engine/src/cost.ts:118-162` |
| Vendor upload: colour JPEG q90, normal/roughness PNG, ≤2048 px | `apps/api/src/catalog/vendor-surface-textures.controller.ts:72-80` |
| Bands (`unitBands` / `leaves`, TRY/m²): parke 900–3500, fayans 500–2500, duvar-kagidi 300–1500, hali-kaplama 400–1800, tas 1500–6000, beton-mikrocement 1000–3500, duvar-kaplama 800–4000, tavan-kaplama 500–2500, zemin-kaplama 400–1500 | `packages/catalog-manifest/data/seed-import-defaults-cv216.json` |
| Live placement rules: parke FLOOR; fayans FLOOR+WALL; tas FLOOR+WALL; beton-mikrocement F+W+C; duvar-kagidi, duvar-kaplama WALL; hali-kaplama, zemin-kaplama FLOOR; tavan-kaplama CEILING. Note: pinned `category-roles.json:1284-1287` says `fayans` mounts `floor` only. | `migrations/20261102120100_catalog_cv216_tree/migration.sql:195-204` |
| Texture credits are `TEXTURE_CREDIT_SOURCES` = `ambientcg` only; its comment says Poly Haven joins in "16b1c"; a spec test pins the key list `['ambientcg']`; texture groups are read under `PUBLIC_WHERE` (INACTIVE leaves `/credits`) | `apps/api/src/catalog/credits.ts:185-203`; `credits.spec.ts:213-222`; `credits.service.ts:77-78,185` |
| Surface rollback deletes textures → source product → images → product. Any other FK reference (`product_variants` included) or a design reference retains the product. | `apps/worker/src/catalog-import/rollback.ts:44-61,205-245,445-465` |
| three.js `roughnessMap` samples the **green** channel; a greyscale image decodes to R = G = B | three `roughnessmap_fragment` |
| No KTX2 loader in the web editor | `grep -ri ktx2 apps/web/src` → admin page text only |

## 2. Scope and counts (wave W1b)
- **In:** record schema and set generalised for textures and variants; Mac download/verify pipeline; encoding decision; card
  thumbnails; variant import and rollback; price tiers; Poly Haven credit; editor card thumbnail and tile scale; live W1b.
- **Out (1c or later):** fabric/leather wall textile; laminate, vinyl, SPC (`zemin-kaplama`); cork, rubber; acoustic panels; generated
  wallpaper patterns (Q2); 2K/KTX2 tier; plank rotation per room; 16f hide/search.

| Leaf | Targets | W1b products | Colourway variants | Sources (first look) |
|---|---|---|---|---|
| `parke` | FLOOR | 16 | ~20 (stain tones) | ambientCG WoodFloor (74), Poly Haven wood floor |
| `fayans` | FLOOR, WALL | 16 | ~40 (glaze or grout colours) | ambientCG Tiles (164), Poly Haven tiles |
| `tas` | FLOOR, WALL | 12 | ~10 | Marble 4, Travertine 3, Terrazzo 3, Granite 2 |
| `duvar-kagidi` | WALL | 8 | ~30 (recolours) | ambientCG Wallpaper (6), Poly Haven (1) |
| `hali-kaplama` | FLOOR | 8 | ~12 | ambientCG Carpet (16), Poly Haven (1) |
| `beton-mikrocement` | FLOOR, WALL, CEILING | 8 | ~8 | ambientCG Concrete/Plaster smooth, Poly Haven plaster |
| `duvar-kaplama` | WALL | 8 | 0 | ambientCG Bricks (whitewashed, red, grey) |
| `tavan-kaplama` | CEILING | 4 | 0 | ambientCG OfficeCeiling |
| **Total** | | **~80–90** | **~120** | All leaves reach ≥2 cards (visible) |

**Selection criteria.** These are pinned in `surface-selection-w1b.json`, and a test re-checks every rule.
1. **Interior-plausible.** Reject weathered, dirty, damaged, moss, outdoor-paving or decal assets, as tagged or by name.
2. **Stated physical size.** The ambientCG `dimension*` data or the Poly Haven `dimensions` (to be confirmed in step 0) must exist. If it
   does not, the size is measured from a known module (plank width, tile pitch) and recorded with `scaleEvidence: "measured"`.
3. **Tileable.** The edge-difference metric must be ≤ threshold (§3.2). Source resolution must be ≥2K, so the 1K output is a clean downscale.
4. **Spread over the market.** Pinned buckets: parquet light/medium/dark × plank, herringbone, chevron; tile 20×20, 30×60, 60×60,
   60×120, hex, subway, mosaic, patterned/cement; stone by kind.
5. **No near-duplicates.** Mean-colour ΔE2000 ≥ 6 **or** perceptual-hash distance ≥ 10 against already-picked items in the same leaf.
6. **No `*Substance` (`.sbsar`) assets and no atlases.** Assets on the forbidden list never enter.
7. **No recognisable commercial pattern or logo** (branded wallpaper/carpet designs, trademarked motifs). The reviewer and verdict are
   recorded per item in the selection file (`review {by, verdict, note}`).

## 3. Asset pipeline (Mac, offline; the server only verifies)
### 3.1 Fetch (`tools/catalog-cv216/surfaces/fetch.mjs`, run by hand)
- **Allow-list.** The script reads only the pinned selection file; it never lists or crawls a site.
- **ambientCG.** Per selected id: one API metadata call and one `2K-PNG` zip (`2K-JPG` if no PNG); ≥2 s between items; a Renoda `User-Agent`.
- **Poly Haven.** One item per run, by hand or with a ≥10 s throttle, through the public file endpoint of that one asset (owner 0b).
  The API README "Powered by" rule applies only to live API use; we self-host and credit anyway (§6).
- **Storage.** Each download in its own new empty directory `~/renoda-cv216/surfaces/<source>/<id>/`. A Node extractor refuses path
  traversal, symlinks and any file other than images and licence/metadata. Downloads are data only; nothing from them is executed.
- **Receipt.** Each item gets `receipt.json`: `{source, upstreamId, url, fetchedAt, zipSha256, files[{name, sha256, bytes, px}],
  licence: "CC0-1.0", termsUrl, termsPageSha256, physicalSize{x, y, unit, evidence}, upstreamMeta}`. `upstreamMeta` = the ambientCG
  API/zip metadata (its dimension fields are the size evidence) or the Poly Haven asset JSON (its licence field and `dimensions`), stored
  verbatim with its sha. The licence id comes from `sources-cv216.json`; the terms page is fetched once per wave and its sha recorded.
- **Maps.** Normal: OpenGL convention only (ambientCG `NormalGL`, Poly Haven `nor_gl`); `NormalDX` refused (three.js expects +Y).
  AO **baked into colour** as `colour × (1 − 0.5·(1 − AO))`, no schema or renderer change (Q3). Displacement and metalness dropped.

### 3.2 Derive and screen (`surface-derive.ts` in the worker, `sharp`, deterministic on one machine)
- **Resize.** Each map is reduced to **1024 px** on its long side (Lanczos3). Non-square maps keep their aspect.
  `repeatWidth/Height` = the stated physical size in metres; the aspect must agree within 3%.
- **Screens** (a failure drops the item, reported): repeat 0.05–5 m; tileability (below); equal px across slots; normal mean blue > 0.5;
  bytes within §3.3 caps; allow-listed source.
- **Tileability (rev 4.1).** Measured on the derived colour map in linear luminance, on both axes, against the same map (an absolute
  threshold measured texture contrast, not seams: §13 rev 4). An axis is a seam only if BOTH tests say seam; either axis being a seam
  fails the item (`not_tileable`).
  (1) **Band:** |mean of the 32 columns (rows) before the seam − mean of the 32 after it|, divided by the 95th percentile of the same
  quantity over every cut whose bands do not overlap the seam; that reference has an absolute floor of 0.002 (about 2/3 of one 8-bit
  level at mid grey), so flat or near-flat maps never divide by ~0. A ratio above 2 says seam. Uneven light or a cropped photo shifts
  the band means across the seam; a plank end or grout joint that ambientCG aligns with the map edge does not.
  (2) **Step:** the mean |Δ| across the seam against 1.5 × max(the mean |Δ| of the 16 neighbouring column/row boundaries beside it, the
  95th percentile over every boundary), with an absolute floor of 0.005.
  A map under 2 px on a side fails closed (`map_too_small`). The prepare report logs every number per item and axis.
- **Known limit (rev 4.1).** The both-agree rule cannot catch a pattern that is misaligned at the edge while the brightness stays even:
  the step test sees it, the band test does not. Reviewer probes: bricks with misaligned courses (step 0.207 vs a reference of ~0.043,
  band ratio 0.004) and diagonal stripes (step 0.159 vs ~0.011, band ratio 0.03) both pass. Mitigations: the sources publish seamless
  maps; derive only resizes and never crops; the owner checks every item visually on the sample sheet before freeze. A step-only override
  was considered and rejected, because joint-on-edge maps also have large step ratios. A unit test pins this behaviour as a documented
  limit.
- **Colourways (variants).**
  - **Upstream colourways.** Separate upstream ids whose normal and roughness maps are byte-identical after derive (sha equal) are merged
    as variants of the first id.
  - **Recolours.** Our derivatives of one colour map (Lab hue/chroma shift, lightness kept), so normal and roughness are shared by
    construction; for tile glaze, wallpaper and carpet. ΔE2000 ≥ 8 between siblings; `changes: "recoloured (Lab hue/chroma shift)"`.
  - **Limit.** At most 8 variants per product (card and picker width).
- **Thumbnail.** 512² WebP q85 showing a 1.2 m × 1.2 m patch: the colour map tiled at its true repeat and shaded by the normal map under a
  fixed light. This generalises `renderPaintThumbnail` (`surface.ts:118`). Each variant gets its own thumbnail.

### 3.3 Encoding (one decision for the importer; vendor upload follows in 16f)
- **Proposal.** Colour **WebP lossy q85** (sRGB); normal **WebP lossless** RGB; roughness **WebP lossless** greyscale. Caps: colour
  ≤ 400 KiB, normal ≤ 2.75 MiB (2816 KiB), roughness ≤ 800 KiB (rev 4; were 1.5 MiB / 600 KiB; GPU memory is unchanged, only the
  download grows). All caps are binary units: 1 KiB = 1024 bytes; a map exactly at the cap passes, one byte more fails.
- **Colour step-down (rev 4.2).** A colour map (product or colourway) over the 400 KiB cap at q85 is re-encoded at q80, q75 and q70 in
  that order and the first that fits is kept; only a map still over the cap at the q70 floor fails `bytes_over_cap:color`. A map that
  fits at q85 is byte-identical to the plain q85 encode. The cap is not raised. The prepare report lists every stepped-down map and its
  quality (`colorStepDown`).
- **Step 0 measurement** on 10 samples (2 per group) against JPEG q90 + PNG: byte totals, colour SSIM against the source, and the
  lit-render difference with a lossy normal (WebP q95).
- **Rule pinned in advance.** If the q95-normal lit render (sharp `smartSubsample` + `nearLossless` variants both measured) has SSIM ≥
  0.995 against the lossless lit render on every sample, normals go lossy; otherwise they stay lossless. SSIM is measured on **lit
  renders**, never on the raw normal map. Roughness stays 1-channel lossless; a test loads it through `TextureLoader` and checks the
  sampled channel (three reads `.g`; R = G = B after decode). The result is written into the validation doc and into `SURFACE_ENCODING` (constant + test).
- **Budget.** ~1.0–1.8 MB per product + ~0.3 MB per variant (W1b ≈ 200 MB in R2); GPU ≈ 17 MB per visible product (3 × 1024² + mips).
- **Upgrade path.** WebP loads through `TextureLoader` everywhere; KTX2/Basis and 2K are a later slice (CV2-15 pattern); no column now.

### 3.4 Compare and pick (16g-lite for surfaces)
- **Pairing.** Wherever both sources offer the same look (oak plank, herringbone, white marble, terrazzo, concrete), both candidates are
  derived at the same 1024 px, the same repeat and the same thumbnail light.
- **Render.** Each pair on a 4 × 3 m floor or wall in the app viewer (headless Playwright, 16g camera), by day, on one contact sheet.
- **Owner decision (rev 4.2).** For the W1b groups oak-plank, herringbone, terrazzo and concrete the owner keeps BOTH candidates as
  separate products (2026-11-03, "hem alternatifler hem de diğeri olsun"); each record carries `outcome` with the verbatim quote. The
  rule below stays the default for later waves.
- **Decision rule.** A screen failure loses. Otherwise the owner picks. On a tie, the smaller bytes win, then ambientCG (richer metadata).
- **Record.** `docs/tasks/catalog/cv2-16g/compare-surface-<group>.json`; only the winner enters (a loser returns in 1c only if distinct).

## 4. Licence and credits (16h)
- **Rows.** Every non-shared texture row gets `licence_id` CC0-1.0, the source `termsUrl`, `author` (ambientCG; for Poly Haven the
    artist named on the asset page plus "Poly Haven" — decided), `source_url` = the asset page, and `changes` (e.g. "resized to 1024 px, AO baked into colour,
    WebP"; recolours add their own text). The thumbnail rows keep the 16b1a `LicenseRef-Renoda` shape. Their source is the asset's source, because the source CHECK has no
    generic Renoda value. Their `changes` reads "rendered by Renoda from the CC0 maps".
- **Credits.** `TEXTURE_CREDIT_SOURCES` gains `polyhaven` (`credits.ts:191`), attribution from `sources-cv216.json`; the equality test
  (`credits.spec.ts:222`) becomes `['ambientcg','polyhaven']`; the comment's "16b1c" becomes "16b1b". The per-product line names the
  artist and the site. DTO, api-client, web and mobile credits stay unchanged (the group list is data-driven).
- **Product page.** One short line: "Doku: ambientCG, CC0" or "Doku: Poly Haven, CC0".
- **Test.** Every ACTIVE ambientCG or Poly Haven surface has ≥1 credited texture row; an INACTIVE one leaves `/credits` (the existing
  `PUBLIC_WHERE` filter on texture groups, asserted in the API e2e).

## 5. Schema and migration
- **Migration: none.** Source/key CHECKs, `variant_key`, slot list and batch kind suffice (§1); AO is baked, so no slot.
- **Wallpaper patterns.** Only generated patterns (Q2, 1c) need a small M6 adding a `renoda-pattern` source (M4/M5 conkey pattern).

## 6. Importer changes (catalog-manifest + worker)
**Record schema (`surface-import.ts`).** Rule: every new field is `.optional()` with **no `.default()`** (a default would add keys on
re-parse and move the record sha); `setId` becomes a literal union; `PAINT_MATERIALS` is unchanged. Hence `surface-set-cv216-w1a.json` re-parses byte-identically and
`SURFACE_SET_PINS.w1a` stays valid. A test proves the pins are unchanged and that a w1a re-plan is all NOOP.
- **Sets.** `SURFACE_SET_PINS` gains `w1b`; `setId` becomes `cv216-w1a-paint | cv216-w1b-textured`; `loadSurfaceSet(bytes, pin)` takes a
  set name; CLI `--set w1a|w1b` (default `w1a`), passed through by the wrapper.
- **`materials`.** A per-leaf Turkish vocabulary `SURFACE_MATERIALS` (parke: ahşap, meşe, ceviz, dişbudak, lamine görünüm; fayans:
  seramik, porselen, mozaik, çimento karo; tas: mermer, traverten, granit, terrazzo, oniks; duvar-kagidi: duvar kağıdı, vinil;
  hali-kaplama: halı, karo halı; beton-mikrocement: beton, mikrobeton, sıva; duvar-kaplama: tuğla; tavan-kaplama: asma tavan, taşyünü).
  Paint keeps `PAINT_MATERIALS`; a test checks materials belong to the record's leaf.
- **`images`.** One or more 512² WebP images: index 0 is the product thumbnail; then one per variant in variant order.
- **`textures`.** Each row gains `variantKey?` (`^[a-z0-9-]{1,32}$`). The maximum becomes 4 + 2·variants.
- **`variants?`.** Up to 8 entries `{key, nameTr ≤40, colours[1..3], sortOrder}`. A variant's colour map and thumbnail are its texture
  rows with that `variantKey`. `priceDelta` is always 0 (Q4).
- **`upstream?`.** `{id, url, zipSha256, physicalSize{x, y, unit, evidence}}`.
- **`spec`.** Holds no URLs. Instead the spec maps get their URLs from the texture rows: colour, normal and roughness without a
  `variantKey`. `specWithUrls(record, base)` builds the spec with `base + key`:
  - the static planner validates it with the fixed placeholder base `https://assets.invalid/`, which fixes the false
    `spec_invalid:colorMapUrl` (§1);
  - apply uses the target profile's public base.
- **New BLOCKs.** `targets_outside_leaf`: spec targets must be ⊆ the leaf's placement rule. Offline (`verify`, static plan) it checks a
  pinned copy `SURFACE_LEAF_TARGETS` of the 8 rules (`20261102120100_catalog_cv216_tree/migration.sql:195-204`, a test compares the copy
  with the migration text); the snapshot re-checks `category_placement_rules.allowed_anchors` on the target. The stale `fayans` mounts
  in `category-roles.json:1287` are left for a later re-pin (noted, not edited); `variant_maps_not_shared` (a
  variant carries only `color` and `thumbnail` rows); `repeat_aspect_mismatch`.
- **Ids.** Variant `uuid5("surface:<productKey>:variant:<key>")`; variant texture `…:texture:<slot>:<key>`; variant image `…:image:<sha>`.
  Base ids unchanged, so the w1a ids are stable.

**Generate (`surface.ts`).** `generate --kind surface --set w1b --input <derive dir>` reads the derived files and receipts and writes `surface-set-cv216-w1b.json` (with the `generate_exists` guard), rewrites the `w1b` pin line, and writes a sample sheet with
  thumbnail, name, leaf, size, tier, price and variant chips. `verify` re-hashes every object; `render` re-derives thumbnails offline
  and compares (as in 16b1a, the wave uses the Mac copy, never a re-render on another machine).

**Apply.** Same chunks and canary (25 per chunk). Per CREATE record: products → spec (URLs from the target base) → images (product and
variants) → `product_variants` (`MATERIAL`, `value` = the variant colour-map URL, `priceDelta` 0, `available` true, `sku` `RS-<leaf>-<n>-<key>`,
stock/min/lead NULL; new per-kind contract `product_variants:surface` in `KIND_INSERT_COLUMNS`, `apply.ts:200`) → source product →
texture rows (with `variant_key`) → readiness → moderated.

**Report.** Adds the variant count per product and HEADs every texture object and every variant `value` URL (not only thumbnails).
Optionally the batch `counts` also lists the own variant ids (audit only; rollback never reads them).

**Rollback / kill switch (`rollback.ts`). Decide first, delete second.**
- **Own variant ids come from the DB**, never the set file: `uuid5("surface:" || sp.product_key || ":variant:" || t.variant_key)` over
  `DISTINCT t.variant_key FROM catalog_source_textures t JOIN catalog_source_products sp ON sp.id = t.source_product_id WHERE
  t.variant_key IS NOT NULL AND sp.id = $1`. A unit test asserts this derivation equals the set's variant ids.
- **Decision per product** (no write yet): retained if `scenesReferencing` hits it (a variant reference sits in the same scene JSON);
  or the FK scan of `products` (ignore list + `product_variants`) finds another reference; or `SELECT 1 FROM product_variants WHERE
  product_id = $1 AND id <> ALL($own)` finds a foreign (owner/admin) variant; or the image child scan does.
- **Only if removing:** texture rows → own variants → source product → images → product (spec by cascade). A retained product keeps
  **all** its variants.
- `--purge-objects` stays refused for this kind. Values are absolute URLs of the target's public base: a CDN host change later needs a
  data rewrite of `product_surface_specs` URLs and variant `value`s (runbook note), not a re-import.

**Wrapper and profile.** No change beyond `--set`. Tests write only to `keyif_cv216_scratch_<hex>`.

## 7. Pricing (TRY/m², "tahmini")
- **Formula.** `price = round50(min + (max − min)·t)`, clamped to the leaf band (§1); `t` = the fraction of the record's tier in the pinned
  `surface-price-tiers-cv216.json` (the tier is set in the selection file at review time). Proposed tiers:

| Leaf | Tiers → t | Example prices (TRY/m²) |
|---|---|---|
| parke (900–3500) | lamine görünüm 0.1, meşe plank 0.4, balıksırtı/chevron 0.7, ceviz/egzotik 0.9 | 1150 · 1950 · 2700 · 3250 |
| fayans (500–2500) | seramik 0.1, porselen 0.35, büyük format 0.6, mozaik/desenli 0.8 | 700 · 1200 · 1700 · 2100 |
| tas (1500–6000) | terrazzo 0.2, traverten 0.35, granit 0.45, mermer 0.65, oniks 0.95 | 2400 · 3100 · 3550 · 4450 · 5800 |
| duvar-kagidi (300–1500) | düz/doku 0.2, desenli 0.5, premium 0.8 | 550 · 900 · 1250 |
| hali-kaplama (400–1800) | karo halı 0.3, bukle 0.5, yün görünüm 0.8 | 800 · 1100 · 1500 |
| beton-mikrocement (1000–3500) | beton görünüm sıva 0.3, mikrobeton 0.6 | 1750 · 2500 |
| duvar-kaplama (800–4000) | tuğla görünüm 0.3, gerçek tuğla 0.6 | 1750 · 2700 |
| tavan-kaplama (500–2500) | taşyünü 60×60 0.2, ahşap/akustik 0.6 | 900 · 1700 |

- **Units and cost.** Area × price with no waste factor (`cost.ts:160-161`). Waste stays out of 1b (Q5).
- **Sample sheet.** The owner signs one sample sheet with all products, their prices and variants before G-R1.

## 8. Listing, search, editor
- **Listing.** Unchanged: `kind=OBJECT` stays the default grid; surfaces via Yüzey Malzemeleri → leaf, the floor/wall/ceiling picker
  (`surfaceTarget`) and search; leaves become visible automatically at ≥2 cards.
- **Search metadata.** Turkish name pattern `<Malzeme> <Desen/Ton> – <Format>`, e.g. "Meşe Parke Balıksırtı – Doğal",
  "Porselen Karo 60×120 – Kum Bej"; a material word only where Renoda Stüdyo would quote it, else "… görünüm" (§12 QA). `materials`, `colours` (`SURFACE_COLOUR_FAMILIES`) and `styleTags` are filled. Variant names are not
  searchable until 16f (SKU in `search_vector`).
- **Editor.** `SurfaceCatalog.tsx:168` uses `product.thumbnailUrl` (512 WebP), falling back to `colorMapUrl`, so the 1K map is no longer
  downloaded per card. Texture cache (`productSurfaceTextures.ts:13`): cap 12 URLs on the touch tier (32 on desktop) and release the
  previous colour map on a chip change; re-downloads on touch are accepted for stability (decided). Variant chips stay text (`min-h-11`); a chip re-renders with the variant colour map, normal and roughness shared
  (`productSurfaceTextures.ts:70-101`). Tile scale is true metres; floors use the room's X axis for plank direction (no rotation in 1b);
  walls repeat horizontally by width.
- **Product page.** Variant chips as today (`ProductPage.tsx:137-162`); gallery = product and variant thumbnails; "/m²" and "Tahmini".
- **Mobile.** Card and page show "/m²" (`apps/mobile/src/catalog/catalog.ts:36-37`). The editor is the WebView, unchanged.

## 9. Tests (scratch DB `keyif_cv216_scratch_<hex>` only)
1. **Unit (catalog-manifest):** w1a set and pins byte-unchanged and a w1a plan all NOOP; w1b schema (variants, `variantKey`, per-leaf
   materials, `specWithUrls`); every new BLOCK; stable ids incl. variants; tiers within bands, multiples of 50, full table pinned;
   selection criteria 1–6; encoding constant.
2. **Unit (worker):** derive screens on fixture maps (seam, aspect, DX normal refused, bytes); AO bake and recolour ΔE; thumbnail
   double-run identical; extractor refuses traversal and symlinks; contract `product_variants:surface`; rollback deletes only the
   importer's variants (ids derived from the DB, equal to the set ids) and retains a product with a foreign variant; product and
   variant thumbnail shas never collide in one set; the whole §7 price table (leaf, tier, t, price) is pinned in a test.
3. **Runner `run-catalog-surface.cjs --set w1b`** (seed, bulk + family and w1a batches present): verify → plan (N CREATE) → upload →
   canary → `--after-canary` → report → plan (all NOOP) → `deactivate --wave` → `reactivate --wave` → `rollback --batch` canary (a
   design referencing a variant: product and **all** its variants survive) → re-apply. Admin-added variant case: plan stays NOOP,
   rollback retains the product. Faults: missing colour-map object (HEAD preflight refuses);
   `fayans` record with CEILING (`targets_outside_leaf`); HIDDEN leaf.
4. **API e2e (3101, asserts DB ≠ `keyif_catalog_e2e`):** `kind=SURFACE&surfaceTarget=FLOOR` lists parke, tas, hali-kaplama,
   beton-mikrocement and no duvar-kagidi; detail has variants with URL values; credits show ambientCG and Poly Haven; a 1-card leaf is
   hidden, a 2-card leaf visible.
5. **Playwright (web 5274 → API 3101), desktop and mobile viewport:** floor picker shows thumbnail cards; a parquet's planks per metre
   match the repeat (pixel probe on a 4 m floor); a variant chip changes colour and keeps the normal map; cost = ⌈area, 0.01⌉ × price; a
   deactivated product falls back to the library preset. One LAN phone check: frame time and **peak memory** with 6 textured surfaces
   while flipping variant chips, recorded.

## 10. Live wave W1b (16i, `CV2-05h-ops-runbook.md` §10 pattern)
1. **G-D1.** This PR: importer, credits (Poly Haven) and the editor card/cache change, all deployed **before G-A1**. No migration. Steps:
   backup, restore rehearsal, deploy.
2. **Read-only facts.** W1a APPLIED and NOOP; all 8 leaves ACTIVE with the §1 rules; `renoda-studyo` bound; no id or slug collision.
3. **Mac.** fetch (one by one) → derive → compare sheets (owner picks) → `generate --set w1b` → `verify`. The **owner signs the sample
   sheet** (looks, Turkish names, prices, variants). scp the objects via the owner's SSH pane, sha-verified.
4. **Server.** `verify`, then `plan --set w1b`. Plan only.
5. **G-R1.** `upload` (≈200 MB); `curl -I` on samples; the report's HEAD of all objects.
6. **G-B1.** Rehearsal on `keyif_restore_rehearsal`: canary, the rest, report, deactivate, reactivate, rollback; then drop the copy.
7. **G-A1.** Fresh dump, canary (chunk 0 holds ≥1 Poly Haven product and ≥1 product with variants; set order guarantees it, a
   test checks), phone check (parquet on floor, tile on wall, a variant swap), `--after-canary`, report, 16-0 audit
   (every W1b leaf ≥2).
- **Rollback.** `deactivate --kind surface --set w1b --wave` (designs fall back to the library key). `rollback` only if the rows must go.
  R2 objects stay until the owner says otherwise. URLs are absolute (§6): a CDN host change is a separate URL rewrite.

## 11. Acceptance
- On live: ~80–90 ACTIVE M2 SURFACE products across the 8 leaves, about 120 variants, every leaf visible (≥2 cards).
- Each product has 1K colour, normal and roughness maps under `catalog/surfaces/{ambientcg,polyhaven}/…`, 512² thumbnails, texture rows
  with CC0 provenance, and a `BULK_SURFACE` batch.
- Prices follow §7. "Tahmini" shows. Cost lines are correct. A quote request reaches the owner.
- Correct real-world scale on floor and wall. `/credits` lists both sources. A W1a re-plan is NOOP. Kill switch and rollback work as in §9.
- Evidence goes in `CV2-16b1b-validation.md`.

## 12. Owner decisions (2026-11-03, "önerilerine tamam"; no open questions)
- Q1: W1b ≈ 85 products + ≈ 120 variants; the remaining ~600 in 1c waves of ~150.
- Q2: CC0 wallpapers + recolours now; generated patterns (`renoda-pattern`, M6) in 1c.
- Q3: AO baked into the colour map. Q4: colourways at the same price (`priceDelta` 0).
- Q5: no waste factor in 1b (separate task). Q6: recolours sold as Renoda Stüdyo colours with generic names, `changes` recorded.
- QA: material words ("Meşe", "Mermer", "Porselen") only where Renoda Stüdyo would quote that material; otherwise "… görünüm".

## 13. Review log (architect, rev 1 → rev 2: APPROVE WITH CHANGES)
| # | Finding | Resolution |
|---|---|---|
| B1 | Rollback with variants: decide first, delete second; foreign-variant query; design on a variant keeps all | §6 rollback, §9.2/9.3 |
| B2 | Own variant ids derived from the DB, not the set; derivation test; optional ids in counts | §6 rollback/report, §9.2 |
| 3 | `.optional()` without `.default()`; literal union; `PAINT_MATERIALS` unchanged | §6 record-schema rule |
| 4 | Lossy normals: smartSubsample/nearLossless, SSIM on lit renders; roughness 1-channel, loader channel check | §3.3, §1 |
| 5 | Offline `targets_outside_leaf` against a pinned copy of the 8 rules; stale `fayans` mounts noted | §6 BLOCKs |
| 6 | Touch cache cap 12, release on chip change, peak memory with chip flips; thumbnail card | §8 editor, §9.5 |
| 7 | Absolute URLs/CDN note; report HEADs variant values | §6 report/rollback, §10 |
| 8 | Commercial-pattern/logo rejection with reviewer per item; terms-page sha, upstream metadata in receipts | §2 criterion 7, §3.1 |
| 9 | Credits equality test, comment fix, INACTIVE filter verified; Poly Haven artist + site | §1, §4 |
| 10 | Runner: admin-added variant NOOP + retained; thumbnail shas never collide | §9.2, §9.3 |
| 11 | Whole price table pinned | §9.2 |
| 12 | Deploy credits + card before G-A1; canary with Poly Haven and variants | §10 |
| Owner | Q3 decided (bake); new QA on material words | §12 |
| Rev 3 | Owner 2026-11-03 accepted Q1–Q6 and QA as recommended | §12 now decisions |
| Rev 4 | Screens recalibrated from step-0 evidence (orchestrator decision 2026-11-03). The absolute edge threshold 0.04 dropped 41 of 66 fetched items although every ambientCG map is published seamless: the same metric at interior cuts of the same maps was often above 0.04 (tiles071 0.16, tiles109 0.11–0.14, concrete045 0.07–0.09), and grids with a grout line split across the edge scored low inside but high at the edge (tiles107 0.012 vs 0.002). The first relative version (median of 8 cuts, 16 neighbour steps) still failed 14 visually seamless maps whose plank/tile boundaries sit on the edge (woodfloor046/047/048/049/052/053/057/032, tiles074/075/077/143/128a, concrete045; 2 × 2 tilings checked by eye), hence the 95th-percentile terms. With lossless normals 20 of 66 normals exceeded 1.5 MB (median 861 KB, max 2580 KB) and 11 roughness maps 600 KB (median 438 KB, max 744 KB). The 5 m repeat maximum stays; officeceiling005/006 (13 m, 10 m) are replaced. Evidence: `CV2-16b1b-validation.md` §1.3. | §3.2 tileability, §3.3 caps |
| Rev 4.1 | Band-mean test replaces the mirrored relative test after review (grout+ramp blind spot). Code review of rev 4 showed that on gridded maps the 4 px mirrored border is raised to grout contrast by its 95th-percentile term, so a 64 px grout grid with a 20-level brightness ramp passed (relative 0.377 vs 1.5 × 0.281; the step test alone said seam, 0.465 vs 0.058). Making the raise conditional on a joint-like seam step broke 12 of the 14 visually seamless ambientCG maps again (their edge joints are rarer than 5 % of the columns). The band-mean test (32 px, ratio > 2, reference floor 0.002, reference cuts not overlapping the seam) AND the step test now decide. Reviewer probes (1024 px, `probe2.ts`): grout grid with ramp 20/40/60 levels → band ratio 3.33/4.96/6.17, planks → 6.21/10.70/13.77, all seams; seamless noise passes. Real maps (all 97 fetched, both axes): no seam; the 14 joint-on-edge maps have band ratios 0.007–1.239 (max woodfloor057 x); the largest ratio of any passing axis is 2.909 (granite-tile y, step test clear, seamless in a 2 × 2 tiling), the largest where the step test also says seam is 1.752 (granite-tile x). | §3.2 tileability, §3.3 binary caps |
| Rev 4.2 | Owner keeps both compare candidates; colour quality step-down to q70. Owner sign-off 2026-11-03 (verbatim: "alternatifler de olsun, gördüklerimin hepsi çok güzel. terozza için image 400kb aşmış diyor o yüzden göremedim. yani hem alternatifler hem de diğeri olsun. üç konuyu da onaylıyorum. hepsi uygun"): the 20 flagged items, names, tiers, prices and colourways approved; wood-floor, herringbone-parquet, terrazzo-tiles and concrete046 join as products (83). terrazzo-tiles' colour map was 400 KiB+ at q85; it now fits at q80 (351,478 bytes). Every other map of the set is byte-identical (82 items, all colour/thumbnail shas compared). No near-duplicate was flagged, so no keep-both exemption was needed in the selection rules. | §3.3 step-down, §3.4 owner decision |

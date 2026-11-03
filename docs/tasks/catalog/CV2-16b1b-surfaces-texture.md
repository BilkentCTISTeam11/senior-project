# CV2-16b1b — Textured surfaces wave 1 (ambientCG / Poly Haven CC0): parquet, tile, stone, wallpaper, carpet, concrete

Status: SPEC rev 1 (2026-11-03), draft for the architect review. Docs only. Base `origin/main` 8fc13a6b (PR #63; 16b1a, 16c1, 16c2 merged).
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
- **Plan §16b.**
  - The primary map is 1024 px; a high-resolution tier comes later.
  - Thumbnails are ≤512 px WebP rendered by us.
  - Object keys are content-addressed: `catalog/surfaces/<source>/<assetId>/<sha256>.<ext>`.
  - Screens: repeat size 0.05–5 m, aspect agrees with the stated physical size, tileability, bytes, allow-listed licence.
  - The importer and vendor upload converge on **one encoding**, decided here (§3.3).
- **Live gates.** Live writes go only through `main` + `infra/deploy.sh origin/main`, after a backup, with the owner's go at G-D1, G-R1 and G-A1.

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
| Texture credits are `TEXTURE_CREDIT_SOURCES` = `ambientcg` only | `apps/api/src/catalog/credits.ts:191-203` |
| Surface rollback deletes textures → source product → images → product. Any other FK reference (`product_variants` included) or a design reference retains the product. | `apps/worker/src/catalog-import/rollback.ts:44-61,205-245,445-465` |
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
4. **Spread over the market.** The pinned buckets are:
   - parquet: light/medium/dark × plank, herringbone, chevron;
   - tile: 20×20, 30×60, 60×60, 60×120, hex, subway, mosaic, patterned/cement;
   - stone: by kind.
5. **No near-duplicates.** Mean-colour ΔE2000 ≥ 6 **or** perceptual-hash distance ≥ 10 against already-picked items in the same leaf.
6. **No `*Substance` (`.sbsar`) assets and no atlases.** Assets on the forbidden list never enter.

## 3. Asset pipeline (Mac, offline; the server only verifies)
### 3.1 Fetch (`tools/catalog-cv216/surfaces/fetch.mjs`, run by hand)
- **Allow-list.** The script reads only the pinned selection file; it never lists or crawls a site.
- **ambientCG.** Per selected id: one API metadata call and one `2K-PNG` zip (`2K-JPG` if no PNG); ≥2 s between items; a Renoda `User-Agent`.
- **Poly Haven.** One item per run, by hand or with a ≥10 s throttle, through the public file endpoint of that one asset (owner 0b).
  The API README "Powered by" rule applies only to live API use; we self-host and credit anyway (§6).
- **Storage.** Each download in its own new empty directory `~/renoda-cv216/surfaces/<source>/<id>/`. A Node extractor refuses path
  traversal, symlinks and any file other than images and licence/metadata. Downloads are data only; nothing from them is executed.
- **Receipt.** Each item gets `receipt.json`: `{source, upstreamId, url, fetchedAt, zipSha256, files[{name, sha256, bytes, px}],
  licence: "CC0-1.0", termsUrl, physicalSize{x, y, unit, evidence}}`.
  The licence is taken from `sources-cv216.json`; the page's stated licence is checked by hand during the selection review.
- **Maps.** Normal: OpenGL convention only (ambientCG `NormalGL`, Poly Haven `nor_gl`); `NormalDX` refused (three.js expects +Y).
  AO **baked into colour** as `colour × (1 − 0.5·(1 − AO))`, no schema or renderer change (Q3). Displacement and metalness dropped.

### 3.2 Derive and screen (`surface-derive.ts` in the worker, `sharp`, deterministic on one machine)
- **Resize.** Each map is reduced to **1024 px** on its long side (Lanczos3). Non-square maps keep their aspect.
  `repeatWidth/Height` = the stated physical size in metres; the aspect must agree within 3%.
- **Screens** (a failure drops the item, reported): repeat 0.05–5 m; edge difference (mean |left − right|, |top − bottom| on a 4 px
  border, linear luminance) ≤ 0.04; equal px across slots; normal mean blue > 0.5; bytes within §3.3 caps; allow-listed source.
- **Colourways (variants).**
  - **Upstream colourways.** Separate upstream ids whose normal and roughness maps are byte-identical after derive (sha equal) are merged
    as variants of the first id.
  - **Recolours.** Our own derivatives of one colour map use Lab shifts of hue and chroma with lightness kept, so the normal and
    roughness maps are shared by construction. They are used for tile glaze, wallpaper and carpet.
    - Each recolour must be ΔE2000 ≥ 8 from its siblings.
    - Its texture row records `changes: "recoloured (Lab hue/chroma shift)"`.
  - **Limit.** At most 8 variants per product (card and picker width).
- **Thumbnail.** 512² WebP q85 showing a 1.2 m × 1.2 m patch: the colour map tiled at its true repeat and shaded by the normal map under a
  fixed light. This generalises `renderPaintThumbnail` (`surface.ts:118`). Each variant gets its own thumbnail.

### 3.3 Encoding (one decision for the importer; vendor upload follows in 16f)
- **Proposal.** Colour **WebP lossy q85** (sRGB); normal **WebP lossless** RGB; roughness **WebP lossless** greyscale. Caps: colour
  ≤ 400 KB, normal ≤ 1.5 MB, roughness ≤ 600 KB.
- **Step 0 measurement** on 10 samples (2 per group) against JPEG q90 + PNG: byte totals, colour SSIM against the source, and the
  lit-render difference with a lossy normal (WebP q95).
- **Rule pinned in advance.** If the q95-normal lit render has SSIM ≥ 0.995 against the lossless render on every sample, normals go lossy
  q95. Otherwise they stay lossless. The result is written into the validation doc and into `SURFACE_ENCODING` (constant + test).
- **Budget.** Expect ~1.0–1.8 MB per product plus ~0.3 MB per variant colour map. The whole W1b is ≈ 200 MB in R2.
  On the GPU, three 1024² maps with mips take ≈ 17 MB per visible product.
- **Upgrade path.** WebP works in every supported browser through `TextureLoader`. KTX2/Basis and a 2K tier are a later slice (CV2-15
  pattern, extra columns or a tier map), so no column is added now.

### 3.4 Compare and pick (16g-lite for surfaces)
- **Pairing.** Wherever both sources offer the same look (oak plank, herringbone, white marble, terrazzo, concrete), both candidates are
  derived at the same 1024 px, the same repeat and the same thumbnail light.
- **Render.** Each pair is rendered on a 4 × 3 m floor or wall in the app viewer (headless Playwright, the 16g camera) by day.
  The images go on one contact sheet.
- **Decision rule.** A screen failure loses. Otherwise the owner picks. On a tie, the smaller bytes win, then ambientCG (richer metadata).
- **Record.** `docs/tasks/catalog/cv2-16g/compare-surface-<group>.json`. Only the winner enters the set; the loser can return in 1c as a
  distinct product only if it is visibly different (criterion 5).

## 4. Licence and credits (16h)
- **Rows.** Every non-shared texture row gets `licence_id` CC0-1.0, the source `termsUrl`, `author` (ambientCG / Poly Haven, plus the artist
    named on the Poly Haven page), `source_url` = the asset page, and `changes` (e.g. "resized to 1024 px, AO baked into colour,
    WebP"; recolours add their own text). The thumbnail rows keep the 16b1a `LicenseRef-Renoda` shape. Their source is the asset's source, because the source CHECK has no
    generic Renoda value. Their `changes` reads "rendered by Renoda from the CC0 maps".
- **Credits.** `TEXTURE_CREDIT_SOURCES` gains `polyhaven` (`credits.ts:191`), with its attribution from `sources-cv216.json` and the
  page line "Poly Haven (polyhaven.com), CC0". The DTO, api-client, web and mobile credits stay unchanged (the group list is data-driven).
- **Product page.** One short line: "Doku: ambientCG, CC0" or "Doku: Poly Haven, CC0".
- **Test.** Every ACTIVE ambientCG or Poly Haven surface has ≥1 credited texture row. INACTIVE products leave `/credits`.

## 5. Schema and migration
- **Migration: none.** The source and key CHECKs, `variant_key`, the slot list and the batch kind are all sufficient (§1).
  AO is baked, so no slot is needed.
- **Wallpaper patterns.** Only generated wallpaper patterns (Q2, 1c) would need a small M6 that adds a `renoda-pattern` source to both
  CHECKs, following the M4/M5 conkey pattern.

## 6. Importer changes (catalog-manifest + worker)
**Record schema (`surface-import.ts`).** All additions are **optional**, so `surface-set-cv216-w1a.json` re-parses byte-identically and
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
- **New BLOCKs.** `targets_outside_leaf`: spec targets must be ⊆ the leaf's **live placement rule** (read in the snapshot from
    `category_placement_rules.allowed_anchors`, not the pinned `mounts`; see the `fayans` note in §1); `variant_maps_not_shared` (a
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

**Report.** Adds the variant count per product and HEADs every texture object (not only thumbnails).

**Rollback / kill switch (`rollback.ts`).**
- For `BULK_SURFACE`, delete the importer's own variants (ids = the set's variant uuid5s, read from the batch's frozen set) before the
  product, after the texture rows.
- `product_variants` joins the surface ignore list **only** for those ids. Any other variant (an owner or admin edit) still retains the
  product.
- A design that references the product (its `variantId` lives in the same scene JSON) retains it (`scenesReferencing`).
- `--purge-objects` stays refused for this kind.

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
  "Porselen Karo 60×120 – Kum Bej". `materials`, `colours` (`SURFACE_COLOUR_FAMILIES`) and `styleTags` are filled. Variant names are not
  searchable until 16f (SKU in `search_vector`).
- **Editor.** `SurfaceCatalog.tsx:168` uses `product.thumbnailUrl` (512 WebP), falling back to `colorMapUrl`, so the 1K map is no longer
  downloaded per card. Variant chips stay text (`min-h-11`); a chip re-renders with the variant colour map, normal and roughness shared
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
   importer's variants and retains a product with a foreign variant.
3. **Runner `run-catalog-surface.cjs --set w1b`** (seed, bulk + family and w1a batches present): verify → plan (N CREATE) → upload →
   canary → `--after-canary` → report → plan (all NOOP) → `deactivate --wave` → `reactivate --wave` → `rollback --batch` canary (a
   design-referenced product with a `variantId` retained) → re-apply. Faults: missing colour-map object (HEAD preflight refuses);
   `fayans` record with CEILING (`targets_outside_leaf`); HIDDEN leaf.
4. **API e2e (3101, asserts DB ≠ `keyif_catalog_e2e`):** `kind=SURFACE&surfaceTarget=FLOOR` lists parke, tas, hali-kaplama,
   beton-mikrocement and no duvar-kagidi; detail has variants with URL values; credits show ambientCG and Poly Haven; a 1-card leaf is
   hidden, a 2-card leaf visible.
5. **Playwright (web 5274 → API 3101), desktop and mobile viewport:** floor picker shows thumbnail cards; a parquet's planks per metre
   match the repeat (pixel probe on a 4 m floor); a variant chip changes colour and keeps the normal map; cost = ⌈area, 0.01⌉ × price; a
   deactivated product falls back to the library preset. One LAN phone check: frame time and memory with 6 textured surfaces, recorded.

## 10. Live wave W1b (16i, `CV2-05h-ops-runbook.md` §10 pattern)
1. **G-D1.** This PR: importer, credits and editor card. There is no migration. Steps: backup, restore rehearsal, deploy.
2. **Read-only facts.** W1a APPLIED and NOOP; all 8 leaves ACTIVE with the §1 rules; `renoda-studyo` bound; no id or slug collision.
3. **Mac.** fetch (one by one) → derive → compare sheets (owner picks) → `generate --set w1b` → `verify`. The **owner signs the sample
   sheet** (looks, Turkish names, prices, variants). scp the objects via the owner's SSH pane, sha-verified.
4. **Server.** `verify`, then `plan --set w1b`. Plan only.
5. **G-R1.** `upload` (≈200 MB); `curl -I` on samples; the report's HEAD of all objects.
6. **G-B1.** Rehearsal on `keyif_restore_rehearsal`: canary, the rest, report, deactivate, reactivate, rollback; then drop the copy.
7. **G-A1.** Fresh dump, canary, phone check (parquet on floor, tile on wall, a variant swap), `--after-canary`, report, 16-0 audit
   (every W1b leaf ≥2).
- **Rollback.** `deactivate --kind surface --set w1b --wave` (designs fall back to the library key). `rollback` only if the rows must go.
  R2 objects stay until the owner says otherwise.

## 11. Acceptance
- On live: ~80–90 ACTIVE M2 SURFACE products across the 8 leaves, about 120 variants, every leaf visible (≥2 cards).
- Each product has 1K colour, normal and roughness maps under `catalog/surfaces/{ambientcg,polyhaven}/…`, 512² thumbnails, texture rows
  with CC0 provenance, and a `BULK_SURFACE` batch.
- Prices follow §7. "Tahmini" shows. Cost lines are correct. A quote request reaches the owner.
- Correct real-world scale on floor and wall. `/credits` lists both sources. A W1a re-plan is NOOP. Kill switch and rollback work as in §9.
- Evidence goes in `CV2-16b1b-validation.md`.

## 12. Open questions for the owner (real decisions only)
| # | Question | Recommendation |
|---|---|---|
| Q1 | Wave size: ~85 products (+~120 variants) in W1b, the rest (~600) in 1c waves of ~150? | Yes: W1b proves scale, encoding and variants on all 8 leaves first. |
| Q2 | Wallpaper patterns: there are only 7 CC0 wallpapers. Generate our own patterns (stripe, geometric, damask-like) with a script, as source `renoda-pattern` (needs small migration M6)? | W1b: CC0 wallpapers + recolours. Generated patterns in 1c with M6. |
| Q3 | AO baked into the colour map (no schema change), or a separate AO slot (migration + renderer `aoMap` with a second UV)? | Bake: the visual difference on flat finishes is small. |
| Q4 | Colourways at the same price (`priceDelta` 0)? | Yes. Different-cost looks become separate products. |
| Q5 | Add a waste factor to m² cost (e.g. parquet/tile +10%, herringbone +15%)? | Not in 1b: it changes every existing M2 cost line. Separate task with a cost-line note. |
| Q6 | Recoloured colourways (our Lab shifts of CC0 maps) sold as Renoda Stüdyo colours? | Yes, with `changes` recorded and the names generic ("Kum Bej", "Antrasit"). |

## 13. Review log
(Empty; filled by the architect review.)

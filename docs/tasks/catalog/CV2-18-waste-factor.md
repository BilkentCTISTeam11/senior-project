# CV2-18 — Waste factor ("fire payı") for surface materials in the design cost

Status: spec rev 2 (owner answers 2026-11-07 and architect findings applied). Base: `origin/main` 202a6d57 (live). No code in this document.
Line references are to 202a6d57; the implementer must re-verify them before editing.

## Review log
| Rev | Date | Change |
|---|---|---|
| 1 | 2026-11-07 | First spec. |
| 2 | 2026-11-07 | Owner decisions recorded (§9). Architect findings applied: content-touch trigger (§3.1), cost parity by construction (§3.3), importer column list (§3.6), 2-decimal packs and integer `packs` (§2.4), floor/wall rounding (§2.4), tree-key test (§6.1), release order (§3.4), optional snapshot fields (§3.4), nits (§4.1, §6.2). |

## 0. Goal and decisions in one paragraph

Today a tiled, parqueted or wallpapered surface is billed for exactly its net area (rounded up to 0.01 m²). A buyer must order
more (cuts, breakage, pattern matching) and usually whole boxes or rolls. This task bills **gross** quantity for M2 surfaces:
`net area × (1 + waste %)`, rounded up to whole packs when the product has a pack size. Waste % comes from a per-category
default in code, overridden per product by the vendor. Paint is not touched (it already has coats and coverage). The cost line
shows net m², waste % and billed m². Schema impact: two nullable columns on `product_surface_specs`. No scene or room
document change in the shipped part (A); an optional layout pattern is a separate part (B) that waits for an owner answer.

## 1. Verified baseline (202a6d57)

### 1.1 Net area
| Fact | Where |
|---|---|
| Floor net area = floor polygon area minus the footprint of every structure (column/interior wall; ROUND = π·w²/4) | `packages/scene-engine/src/surfaces.ts:5-14` |
| Ceiling area is the same function as floor (`ceilingArea = floorArea`), so structures are also subtracted from the ceiling | `surfaces.ts:15` |
| Wall net area = wall length × ceiling height minus the clipped opening rectangles on that wall (door/window holes) | `surfaces.ts:16-30` |
| Column / interior-wall area (faces, minus structure openings) | `surfaces.ts:50-64` |
| One reference per surface: FLOOR, optional CEILING, one WALL per polygon edge (own finish or `defaultWall`), and each structure finish | `surfaces.ts:65-87` |
| A reference carries only `{productId?, variantId?, key}`; there is no layout/pattern and no waste field | `packages/scene-schema/src/index.ts:351-357` |
| Skirting, door/window trim and ceiling cut-outs are not netted off or added; nothing in the area functions knows about layout | `surfaces.ts` (whole file) |

### 1.2 Price × area
- `summarizeCost` sums the net area of every reference with a priced SURFACE product into one `SurfaceCostLine`, grouped by
  `productId:variantId:target` (walls of the same product and variant are one line) — `packages/scene-engine/src/cost.ts:190-227`
  (key at `:202`, area accumulation at `:216-223`).
- Quantity and total: M2 → `ceil(area×100 − 1e-9)/100` (net area rounded up to 0.01 m², **no waste**); LITRE →
  `ceil(area × coats / coverage × 10 − 1e-9)/10` with defaults coats 2, coverage 10 m²/L; `total = round2(quantity × unitPrice)` —
  `cost.ts:229-236`. Unit price = product price + variant `priceDelta` (`cost.ts:212`). The vendor subtotal adds `line.total`
  (`cost.ts:237-245`).
- `SurfaceCostLine` has `area`, `quantity`, `unit`, `unitPrice`, `total`, no waste or pack field — `cost.ts:47-61`.
  `PricedProduct.surface` is `{priceUnit, coverageM2PerLitre?, coats?}` and carries no category — `cost.ts:15-27`.
- The earlier surface spec explicitly deferred waste: "no waste factor in 1b (separate task)" —
  `docs/tasks/catalog/CV2-16b1b-surfaces-texture.md:42,238,303` (Q5).

### 1.3 Paint (W1a)
Paint is a SURFACE product with `priceUnit = LITRE`, `coverageM2PerLitre` (1–30, DTO) and `coats` (1–3, default 2):
`schema.prisma:574-589`, `apps/api/src/catalog/dto/surface-spec.dto.ts:31-32`, DB check `surface_spec_ranges`
(`migrations/20261027213000_surface_integrity_on_specs/migration.sql:100`). The vendor form edits both
(`apps/web/src/vendor/SurfaceSpecFields.tsx:68-97`). So paint is already "coats and coverage instead of waste": **it needs no
new modelling** and stays outside this task except that waste fields must be rejected/ignored for LITRE (§3.5). Litres are
rounded to 0.1 L, not to cans; can sizes are out of scope (§5).

### 1.4 Pack size
There is no pack size anywhere: `ProductSurfaceSpec` has no such column (`schema.prisma:574-589`), neither does
`surfaceSpecSchema` (`packages/catalog-manifest/src/surface-spec.ts:10-33`), the DTO, or `SurfaceSpec` in the editor
(`apps/web/src/editor/surfaceProducts.ts:8-20`). `repeatWidth`/`repeatHeight` are the texture tile, not a pack. Smallest
addition: one nullable `packM2` (m² per box/roll), §3.3.

### 1.5 Consumers of the cost summary (all must keep working)
- Editor cost sheet builds `PricedProduct` from the editor catalogue and calls `summarizeCost` locally —
  `apps/web/src/editor/sheets/CostSheet.tsx:18-48` (`surface: p.surface` passes the whole spec, `:27`; `categorySlug` is
  already on the editor product, `:28`). Rendering: `SurfaceCostLines.tsx:27-63` (`quantity unit × unitPrice/unit`, total).
- API computes the authoritative cost at save/read time: `apps/api/src/rooms/designs.service.ts:568,909`; the catalogue load
  passes `surface: p.surface` (full row, `:771-780`) and already includes the category slug (`:758`,
  `PLACEMENT_CATEGORY_SELECT`, `catalog/placement.ts:9`). Editor batch also returns the full row (`products.service.ts:348,417`).
- Inquiry snapshot stores `surfaceLines` as JSON — `messaging/messaging.service.ts:20,366-374`; its type is
  `Record<string, unknown>[]` in the API schema (`rooms/dto/room.response.ts:65`, `api-client/src/schema.d.ts:5089`), so extra
  fields are legal. No web code renders snapshot `surfaceLines` (grep: only `CostSheet.tsx:108`).
- Cost is recomputed from the live scene and catalogue on every read; only inquiry snapshots and stored share costs persist.

## 2. Model

### 2.1 Waste %: where it lives
Effective waste for an M2 surface line:

```
wastePct = product.surface.wastePct   // vendor override, 0–30, nullable
        ?? CATEGORY_WASTE_DEFAULTS[product.categorySlug]   // code constant
        ?? 0                                                // unknown category: legacy behaviour
```

- **Per-category default = a constant table in `@keyif/scene-engine`** (`surfaceWaste.ts`), keyed by category slug, because the
  engine is shared by web and API and categories carry no numeric config today. This needs no category migration and no admin
  UI, is reviewable in a PR, and a tuned value ships with the next deploy. (A `categories.waste_pct` column with
  admin editing was rejected for v1, decision Q3.)
- **Per-product override**: nullable `waste_pct` on `product_surface_specs` (vendor edits it in the existing surface spec form).
  `NULL` means "use the category default". `0` is a valid explicit "no waste".
- The constant table is applied only to M2 surface products. Slugs and values: §9 (approved). The engine clamps the **effective** value (override or default) to 0–30.
- The category slug of a product is its own leaf. A product moved to another leaf changes default automatically.

### 2.2 Layout/pattern (part B, optional; owner: not now)
The scene has no layout concept (§1.1), so "herringbone/diagonal higher" cannot be derived today. If approved, part B adds an
optional `layout: 'STRAIGHT' | 'DIAGONAL' | 'HERRINGBONE'` to `MaterialRefSchema` (default absent = STRAIGHT, strict-additive,
old documents parse unchanged) and an **additive** percentage-point bump on the default only, never on a vendor override:
`DIAGONAL +5`, `HERRINGBONE +8` (table in `surfaceWaste.ts`; capped at 30). The editor needs a small selector on FLOOR/WALL
surfaces whose product is M2; because lines group by `productId:variantId:target` (`cost.ts:202`), part B must add `layout` to
the group key. Part B changes scene-schema, scene validation and the editor sheet, so it is a separate subtask (CV2-18b) and is
not required for part A to be useful. Part A is designed so B only adds one term to the formula.

### 2.3 Paint
No change. LITRE lines keep `ceil(area × coats / coverage × 10)/10`; `wastePct = 0` and `packM2` are ignored/rejected for
LITRE (§3.5). The cost line for paint keeps today's wording (`{quantity} L × price/L`) and does not show a waste row.

### 2.4 Rounding to packs
Order of operations for an M2 line (replaces `cost.ts:233-234`):

```
gross = line.area × (1 + wastePct/100)
if packM2:  packs = ceil(gross / packM2 − 1e-9)            // integer, stored on the line
            quantity = round2(packs × packM2)
else:       quantity = ceil(gross × 100 − 1e-9) / 100        // today's 0.01 m² rounding
total = round2(quantity × unitPrice)
```

- The waste applies to the **summed** area of the line (all walls of that product), then one rounding — fewer boxes than
  rounding per wall, and consistent with how lines group today (`cost.ts:202-223`).
- `unitPrice` stays "per m²" (the vendor's price unit). The customer pays `billedM2 × price`; the line also reports `packs`.
- **Floor and wall targets round separately.** The group key is `product:variant:target` (`cost.ts:202`): the same product on the
  floor and on walls gives two lines, each with its own waste and its own pack rounding (two partial boxes). This is accepted
  (the editor's model does not share a box between a floor and a wall order) and stated here so it is not "fixed" later.
  Column and interior-wall faces merge into the WALL line of the same product/variant (`cost.ts:216-225`), so they share its waste
  and rounding.
- Vendor price per box is not introduced (vendors price per m² today; changing that is out of scope).
- `packM2` is a vendor-entered optional number (0.1–50, **at most 2 decimals**, so `packs × packM2` is exact after `round2`). Without it nothing rounds to boxes, and the UI says nothing about
  boxes. Importer-created products have no `packM2`, so they get waste % only (honest: we do not invent pack sizes).

### 2.5 User override per surface in the editor
**Not in v1 (owner decision Q4).** Reasons: lines aggregate several walls under one key (`cost.ts:202`), `MaterialRef` has no room
for a number (`scene-schema:351-357`), and an editable percentage invites bypassing the vendor/category value, which then
differs between the editor and the vendor's inquiry. The line shows the percentage read-only, with the source in a tooltip.
If wanted later: `MaterialRef.wastePct` (0–30, optional) read before the default, same group-key rule as part B.

## 3. API, schema and migration (smallest possible)

### 3.1 Prisma + migration
Add to `ProductSurfaceSpec` (`schema.prisma:574`):
```
wastePct Float? @map("waste_pct")   // vendor override, percent, null = category default
packM2   Float? @map("pack_m2")     // m² per box/roll, null = not sold in packs
```
One new migration `<timestamp>_surface_waste_pack`: `ALTER TABLE product_surface_specs ADD COLUMN waste_pct DOUBLE PRECISION,
ADD COLUMN pack_m2 DOUBLE PRECISION` plus checks:
`surface_spec_waste_range CHECK (waste_pct IS NULL OR waste_pct BETWEEN 0 AND 30)`,
`surface_spec_pack_range CHECK (pack_m2 IS NULL OR (pack_m2 BETWEEN 0.1 AND 50 AND pack_m2 = round(pack_m2::numeric, 2)::double precision))`,
`surface_spec_waste_pack_m2_only CHECK (price_unit = 'M2' OR (waste_pct IS NULL AND pack_m2 IS NULL))`.
- Additive and nullable: no backfill, no data change, no table rewrite concern (metadata-only add).
- Existing rows keep NULL and therefore use the category default (§2.1). Inverse: drop the three constraints and two columns.
- **Content-touch trigger (required).** `surface_spec_content_touch` (`migrations/20261027213000…/migration.sql:161-171`) compares
  an explicit column tuple, so a change to only the new columns would not bump `content_version`/`content_updated_at`. The same
  migration must `CREATE OR REPLACE FUNCTION "surface_spec_content_touch"()` with `NEW.waste_pct, NEW.pack_m2` appended to the
  NEW tuple **and** `OLD.waste_pct, OLD.pack_m2` to the OLD tuple (trigger `surface_spec_content_touch_trg` is `AFTER UPDATE` with
  no column list, so it needs no re-creation). The inverse restores the 11-column function.
- Run only against `keyif_catalog` / `keyif_catalog_e2e` (AGENTS.md). Live apply follows the normal main + deploy flow, after a
  backup; this task does not authorise it.

### 3.2 Validation and DTOs
- `apps/api/src/catalog/dto/surface-spec.dto.ts`: `wastePct?: number` `@IsNumber @Min(0) @Max(30)`, `packM2?: number`
  `@IsNumber @Min(0.1) @Max(50)`, both optional/nullable like `coverageM2PerLitre`.
- `packages/catalog-manifest/src/surface-spec.ts` `surfaceSpecSchema`: same ranges (`packM2` also 2 decimals, float-safe, e.g. `Math.abs(v*100 − Math.round(v*100)) < 1e-9`) (`.nullable().optional()`); refine: both must be
  absent for `priceUnit = 'LITRE'` (mirrors the paint-shape rule).
- `surfaceUpdateData` (`apps/api/src/catalog/surface-spec.ts:72-75`, the unit-switch `clear` object): when switching to LITRE, clear `wastePct` and `packM2` next
  to the existing `clear` object (the LITRE branch already nulls the texture slots; the M2 branch nulls paint fields).
- `SurfaceSpecResponse` (`dto/product.response.ts:11-19`): add both as `type: Number, nullable: true`. Regenerate
  `packages/api-client/src/schema.d.ts` with the repo's generator.
- Moderation readiness SQL (`admin-product-moderation.service.ts:97`) is unchanged: waste/pack are optional, never block publishing.
- Importers (CV2-05) need no change: the columns default NULL.

### 3.3 Engine types (`packages/scene-engine/src/cost.ts`)
- `PricedProduct.surface` gains `wastePct?: number | null; packM2?: number | null; categorySlug: string` (required, see parity below;
  existing tests/fixtures that build `surface` by hand are updated).
- `SurfaceCostLine` gains `wastePct: number` (effective, 0 for LITRE), no separate billed-area field is added: `quantity` already is the
  billed quantity and `area` the net area. Add `packs?: number` (integer) and `packM2?: number` only when pack rounding applied.
- `quantity` keeps its meaning (billed quantity) and `total` keeps `quantity × unitPrice`, so every consumer that multiplies those
  stays correct.
- New pure module `surfaceWaste.ts`: `CATEGORY_WASTE_DEFAULTS`, `effectiveWastePct(surface, categorySlug)`, exported from the package.
- **Cost parity by construction (required).** Both callers build the surface part of `PricedProduct` through **one exported helper**
  `pricedSurface(row, categorySlug)` in scene-engine (returns `{priceUnit, coverageM2PerLitre, coats, wastePct, packM2,
  categorySlug}`); `PricedProduct.surface.categorySlug` is a required key (type `string`), so a caller that forgets it does not
  compile. `CostSheet.tsx:26-29` calls it with `p.categorySlug`; `designs.service.ts:771-780` calls it with `p.category.slug`.
  Neither site spreads the row by hand any more. (The `PricedProduct.categorySlug` of rev 1 is dropped in favour of this.)

### 3.4 Backward compatibility
- **Stored snapshots** (inquiry `surfaceLines`, stored share cost) lack the new fields: in the snapshot reader types `wastePct?`,
  `packs?` and `packM2?` are optional, readers use `line.wastePct ?? 0`, and the legacy line renders. Nothing rewrites them; sent
  inquiry snapshots are unchanged (owner Q5).
- **Existing designs** store no cost; they are recomputed live (§1.5). Their surface totals therefore rise on the next read by the
  category default (e.g. +10 % for tiles). Owner decision Q5: accepted, applies to all designs including saved ones. No flag.
- **Old API / new web and the reverse**: the editor computes locally from the product row; an API without the new columns returns
  no `wastePct`/`packM2` → treated as null → category default still applies in the web (the table lives in the engine). A vendor
  who set an override sees it only after both sides are deployed; **Release note (mandatory): deploy the API before the web** (put it in the PR description and the deploy checklist). The API schema keeps `surfaceLines` as open
  objects, so older clients ignore new fields.
- Mobile app: uses prices only for product cards (`apps/mobile/src/catalog/ProductCard.tsx`); it has no surface cost sheet, so
  no change (verify with grep at implementation time).

### 3.6 Importer (CV2-05)
- Add `'waste_pct'` and `'pack_m2'` to the `product_surface_specs` column list in `apps/worker/src/catalog-import/apply.ts:163-176`
  (the importer writes NULL for both). The drift guard `apps/worker/test/catalog-import.db-check.ts:467-484` compares each listed
  contract with `information_schema`: every NOT NULL no-default column must be listed and every listed column must exist. The new
  columns are nullable, so the guard passes once the migration has run on `keyif_catalog_e2e`. The implementer confirms whether the
  INSERT builder derives its columns from this array (if so, the two must match).
- The W1a/W1b pins, counts and plan NOOP are unchanged (the new columns are not part of the manifest record hash); a test proves it
  (§6.2).

### 3.5 Rules summary
- LITRE: `wastePct`, `packM2` must be NULL (DB check, zod refine, DTO clears on unit change).
- M2: `wastePct` 0–30 or NULL; `packM2` 0.1–50 or NULL.

## 4. UI (minimal)

### 4.1 Cost line (editor `SurfaceCostLines.tsx:50-62`)
For an M2 line with `wastePct > 0` the second row changes from
`8,00 m² × 450,00 ₺/m²` to two short rows (net → billed), total unchanged in position:

```
Net 8,00 m² + %10 fire payı = 8,80 m²          (no pack size)
8,80 m² × 450,00 ₺/m²                          (existing price row, now with billed quantity)
```
With a pack size:
```
Net 8,00 m² + %10 fire payı → 4 kutu (9,60 m²)
9,60 m² × 450,00 ₺/m²
```
- Lines with `wastePct = 0`, paint (LITRE) and legacy snapshot lines render exactly as today.
- Source tooltip/`title` on the percentage: "Satıcının belirlediği fire payı" (override) or "Kategori varsayılanı" (default); nothing
  else, no new control, no layout change, no new section.
- The percentage uses `Intl.NumberFormat('tr-TR', {maximumFractionDigits: 1})` with a `%` prefix: 10 → "%10", 12.5 → "%12,5".
- Quantity formatting reuses the existing `Intl.NumberFormat('tr-TR', 2 digits)` (`SurfaceCostLines.tsx:38-41`); box count is an integer.

### 4.2 Turkish copy (new keys in `apps/web/src/i18n/locales/tr.json` under `editor.surfaceProducts`, EN twin if `en.json` is kept in sync)
- `wasteNet`: "Net {{net}} m² + %{{pct}} fire payı = {{gross}} m²"
- `wastePacks_one` / `_other`: "Net {{net}} m² + %{{pct}} fire payı → {{count}} kutu ({{gross}} m²)"
- `wasteSourceVendor`: "Satıcının belirlediği fire payı"; `wasteSourceCategory`: "Kategori varsayılanı"
- Info line once per sheet, only when at least one line has waste: "Fire payı; kesim ve kırılma için gereken fazladan malzemedir." (one `<p>` under the group heading, `text-xs text-ink-500`).
- Wallpaper/roll products: the unit word is "kutu" for M2 products in v1 (vendors enter m² per box or roll); a roll-specific word
  is out of scope.

### 4.3 Vendor form (`SurfaceSpecFields.tsx`, M2 branch)
Two optional number fields next to the existing tile fields: "Fire payı (%)" (placeholder shows the category default, e.g.
"Boş bırakırsan kategori varsayılanı: %10") and "Kutu / rulo başına m²" (optional). Admin product detail shows both read-only
(`AdminProductDetailPage.tsx:175` area). Product page needs nothing.

## 5. Out of scope
- Paint can sizes (1/2.5/5/15 L), primer, thinner, and a paint waste %.
- Adhesive, grout, underlay, skirting, trim and other accessories; per-wall cut optimisation or true layout/cutting-plan
  simulation (we apply a percentage, not a nesting algorithm).
- Pricing per box (vendor price stays per m²); stock and availability by box.
- User-editable waste per surface, per-room overrides, a waste setting on the design (§2.5).
- Admin UI for category defaults; a `categories` column (Q3).
- Door/window netting rules (already netted for walls; reveals and frames are not modelled).
- Applying waste to non-surface products, runs (worktop/plinth/cornice have their own quantities, CV3-04), configured modules.
- Changing inquiry message layouts/vendor inbox UI (snapshots just carry the new fields).
- Part B (layout pattern) until the owner says go (decision Q2: not now).

## 6. Tests and acceptance

### 6.1 Unit (scene-engine)
Add `packages/scene-engine/src/surfaceWaste.test.ts` and cases next to `surfaces.test.ts` / a new `cost.waste.test.ts`:
1. Straight tile (`fayans`, no override, no pack): net 8.00 m² → wastePct 10 → quantity 8.80, total = 8.80 × price.
2. Override wins: product `wastePct = 5` on `fayans` → 8.40; override `0` → 8.00 (explicit zero is honoured, not "falsy → default").
3. Unknown category slug and no override → wastePct 0 → quantity identical to the pre-change result (regression guard).
4. Pack rounding: net 8.00, 10 %, `packM2 = 1.2` → gross 8.80 → `ceil(8.8/1.2) = ceil(7.33) = 8` boxes → 9.60 m²; boundary `gross` exactly a multiple of pack
   does not add a box (the `1e-9` epsilon), as in `cost.ts:234`.
5. Aggregation: three walls of one wallpaper (2.4 + 3.1 + 1.5 m² net) are summed before waste and one rounding, not rounded per wall.
6. Structure/opening netting is unchanged: existing `surfaces.test.ts` expectations still pass; waste applies after netting.
7. Paint (LITRE): quantity, total and `wastePct = 0` unchanged; a LITRE product carrying a stray `wastePct` is ignored by the engine.
8. Variant `priceDelta` still added to the unit price; vendor subtotal and `total` equal the sum of line totals (rounded as today).
9. Clamp: the effective value is clamped to 0–30, including a vendor override of 45 (→ 30) and −3 (→ 0).
10. Floor and wall rounding: the same product on the floor and on a wall gives two lines, each rounded separately (two pack roundings
    with `packM2`); a column face of the same product/variant joins the WALL line.
11. Every key of `CATEGORY_WASTE_DEFAULTS` is a slug of the frozen trees: read `apps/api/prisma/seed/catalog-v2-tree.json` and
    `catalog-cv216-tree-v1.json` (pattern of `catalog-v2-tree.test.ts` / `catalog-cv216-tree.test.ts`) and assert membership;
    `boya` is absent from the table.
12. `packs` is an integer and `quantity === round2(packs × packM2)` for 2-decimal pack sizes (0.33, 1.2, 2.88).
13. `pricedSurface` returns `categorySlug`; a type test (`// @ts-expect-error`) shows `PricedProduct.surface` without it does not compile.

### 6.2 API / schema
- zod: M2 accepts `wastePct 0`, `12.5`, `30`; rejects `-1`, `31`, `NaN`; `packM2` rejects 0.05 and 51; LITRE rejects either field.
- DTO create/update round-trip incl. `null` to clear; switching M2 → LITRE clears both (`surface-spec.spec.ts` style).
- Migration test on `keyif_catalog_e2e`, named cases: `surface_spec_waste_range` refuses 31 and −1; `surface_spec_pack_range` refuses
  0.05, 51 and 1.234; `surface_spec_waste_pack_m2_only` refuses a LITRE row with `waste_pct` or `pack_m2`; an M2 row with both passes;
  columns exist and are NULL for existing rows.
- **Trigger test**: `UPDATE product_surface_specs SET waste_pct = 12` (nothing else) bumps `products.content_version` and
  `content_updated_at`; so does an update of only `pack_m2`; an update to the same value does not.
- **Unit-switch path** (`surface-spec.ts:72-75`): an update M2 → LITRE with stored `waste_pct`/`pack_m2` clears both and passes the
  CHECK.
- **Importer**: the `catalog-import.db-check.ts` drift guard passes with the new columns; W1a/W1b pins, counts and plan NOOP are
  unchanged (existing apply/plan assertions re-run without edits).
- existing e2e suites that insert surface specs (`catalog-surfaces.e2e.ts:24`,
  `product-family-guards.e2e.ts:148`) pass unchanged.
- `designs.service` e2e: a saved design with a `fayans` floor returns `surfaceLines[0].wastePct = 10` and gross quantity; the same
  design with a vendor override returns the override; an inquiry snapshot contains `wastePct`.

### 6.3 Web
- `SurfaceCostSheet.test.tsx`: waste row shows "Net 8,00 m² + %10 fire payı = 8,80 m²"; pack variant shows "kutu"; paint line and a
  `wastePct = 0` line render exactly as before; legacy stored `publicCost` line without the field renders as before.
- Editor/API parity: the same fixture produces identical `surfaceLines` from `summarizeCost` with the web-built and the API-built
  `PricedProduct` (both via `pricedSurface`, §3.3). The parity test also covers the **share view**: the public share cost
  (`publicCost`, `CostSheet.tsx:21`, server-built through the same `catalogFor`) equals the editor's surface lines for the same design.
- Vendor form: fields appear only for M2; saving sends the numbers; empty input sends `null` (not 0).
- e2e (existing `surface-paint-cv216.spec.ts` pattern, `apps/web/e2e/`): apply a tile product to the floor, open the cost sheet, see net
  m², waste % and billed m² on mobile and desktop viewports.

### 6.4 Acceptance list
- [ ] An M2 surface line shows net m², waste % and billed m², and total = billed × unit price (+ variant delta).
- [ ] The category default applies with no vendor input; a vendor override replaces it; `0` is a valid override.
- [ ] A product with `packM2` bills whole boxes and shows the box count; one without never mentions boxes.
- [ ] Paint cost is byte-identical to before; no waste appears on LITRE lines.
- [ ] Unknown category: totals identical to before this task.
- [ ] Old inquiry snapshots and stored share costs still open and render.
- [ ] Editor total equals the API total and the share-view (`publicCost`) total for the same design (no drift).
- [ ] Updating only `waste_pct` or `pack_m2` bumps `content_version`.
- [ ] Importer column list and drift guard updated; W1a/W1b pins and plan NOOP unchanged.
- [ ] Release note "deploy API before web" is in the PR.
- [ ] Migration is additive, reversible, run only on dev/e2e DBs here; typecheck, lint, scene-engine, API and web tests green.
- [ ] No new UI beyond the cost-line rows, one info line and two vendor fields.

## 7. Implementation split (suggested)
- **18a**: engine (`surfaceWaste.ts`, `cost.ts`), unit tests. Pure, no DB.
- **18b**: schema, migration, DTO/zod, response, api-client, API wiring (`categorySlug`), API tests.
- **18c**: web (cost lines, vendor fields, admin read-only, i18n), web tests, e2e.
- **18d (optional, owner: not now)**: layout pattern in `MaterialRef` + editor selector + group key + bump table.

## 8. Open questions
None open. All questions of rev 1 are answered in §9.

## 9. Owner decisions (2026-11-07)
- **Q1 accepted**: category defaults `parke` 7, `zemin-kaplama` 7, `fayans` 10, `tas` 12, `duvar-kagidi` 12, `hali-kaplama` 10,
  `duvar-kaplama` 10, `tavan-kaplama` 8, `beton-mikrocement` 5, `boya` n/a (coats × coverage). Override cap 30.
  Rationale: straight lay in whole boxes; tile 5–10 % (15 % diagonal), wallpaper 10–15 % (pattern match), natural stone higher for
  breakage and shade picking, carpet by roll width and seams, microcement is an applied compound.
  Part B bumps (if ever approved): diagonal +5, herringbone +8 points.
- **Q2 / Q4**: not now. v1 shows the waste % read-only; no per-surface override; layout patterns stay part B.
- **Q3**: a code table (`surfaceWaste.ts`), tuned by PR.
- **Q5 accepted**: waste applies to all designs, including saved ones, through the live recompute; sent inquiry snapshots are unchanged.
- **Q6**: yes. Optional vendor `packM2`, rounded up to whole packs.
- **Q7**: wording stays "fire payı" and "kutu" (EN twin "waste allowance" / "box").

# CV2-11 — Customisable catalogue filters (web + mobile) — rev 2

Status: rev 2, folds the architect review (`CV2-11-architect-review.md`, 17 findings; resolution table in §14) and the
orchestrator decisions (§13). Docs only; no code changed. Owner delegated the filter choice ("decide it yourself").
Branch target: `main` (independent of M7/M8). Depends on CV2-02 (room types, merged), CV2-07/08 (placement, merged) and
CV2-05v-2 (family collapse, **not implemented yet**: only 05v-1 tables/constants exist, `product-families.ts:1-12`; sequencing in §9).
Editor note: uncommitted A6/A8 work (rail "Dekorasyon" removal, MapPage `replace`) is in the working tree; §8 and §6 are written against it.

## 1. Verified current state (local API http://localhost:3100, read-only, 307 products)

Data (`apps/api/prisma/schema.prisma`, model `Product` from :549): `price` Decimal(12,2) :557; `width/depth/height` metres `Float?` :562-564
(never NULL for OBJECT, :559-561); `anchorType`/`fixtureType` :566-567; `materials`, `colours`, `styleTags` are **free-text `String[]`** :568-570;
`brand?` :573 (no filter uses it); `isBundle` :583; `averageScore/reviewCount/viewCount/placeCount` :584-587; `Category.roomTypes` :386 (13 values :364-378).
Source (ABO / studio / SAM3D) is **not on `products`**: only `catalog_source_products.source` (`'abo'|'renoda-fixture'|'renoda-sam3d'`, migration
`20261028090000_catalog_import_provenance`; schema :1621-1636). Local vendors: `renoda-acik-katalog` 212, `renoda-studyo` 55, `mera-form` 24, `lal-ev` 16.

API (`products.service.ts`, `dto/product-query.dto.ts`):
- `list()` :59-154 filters `q` :65, `category` (subtree) :66-73, `roomType` (single) :74-87, `priceMin/Max` :88-89, `colour/material/style` exact `text[]` overlap :90-92,
  `vendor` (one slug) :93, `city` :94-98, `has3d` (bundle counts as placeable) :99-105, `mountable/allowsAnchor/anchorType` :106-110; sorts :113-125; DTO :35-137.
  With no `q`, "relevance" silently means popularity (`place_count DESC, view_count DESC`, :125).
- **`forbidNonWhitelisted: true`** (`apps/api/src/main.ts:29-35`): any unknown query param is a 400 today (checked live: `facets=none`, `maxWidthCm=100` -> 400; `priceMin=abc` -> 400).
  A new client against an API without the new params breaks on every request, so deploy order is API first (already the process). `vendor=a,b` currently returns 200 with 0 results (single-slug match), so widening it is backward compatible.
  `priceMax=1e40` returns 200 today (no 500), so the `@Max` caps below are hygiene, not a bug fix.
- Facets are plain `string[]` **without counts**, over the *current result set* (comment :44), response field `ProductPageResponse.facets` required (`dto/product.response.ts:66`).
  The facet SQL (:133-147, in the `Promise.all` :127-148) joins `unnest(colours) x unnest(materials) x unnest(style_tags) x store_locations` (:141-146): up to c*m*s*l rows per product to build four arrays.
  It runs for every request, including page 2+, the editor sheet and mobile's `pageSize=1` preview.
- Local facet data: 29 colour tokens (`meşe`, `açık meşe`, `bal meşe`, `doğal meşe`, `doğal ahşap`, `ceviz`, `kum`, `kum beji`...), 34 material tokens with case drift (`mdf`, `MDF lake`, `PVC`),
  33 style tags, 3 cities. Flat token chips will not scale to the 7,500-product import. `toArray` splits on commas (`product-query.dto.ts:13-20`), so a token containing a comma is unreachable.
- Placement: **own anchor** `anchorType` counts are FLOOR 199, WALL 66, SURFACE 26, CEILING 16; the proposed filter uses the **effective** set (`allowsAnchor`, `placement.ts:20-29`): FLOOR 209, WALL 83, SURFACE 35, CEILING 20; `mountable` 19. They overlap (do not sum to `total`).
  `has3d` is true for 303/307.
- Categories: `GET /categories` returns the tree with rolled-up `productCount` and effective `roomTypes` (`categories.controller.ts:28-45`). 6 of 17 roots carry >= 11 of 13 room types (`depolama` 11; `aydinlatma`, `dekorasyon`, `iklimlendirme`, `yapi-elemanlari`, `yuzey-malzemeleri` 13), the others 1-7: room type is a moderately useful filter at the root, strong at leaves.
- Rate limit `120/min` on `GET /products` (`products.controller.ts:25`).
- Existing indexes: `products_slug_key`, `(vendor_id,status)`, `(category_id,status)`, `(status,created_at)` (`20260910144031_init`:459-468), search vector GIN + name trigram (`20260910150000_search_and_geo`:86-87), `assets_3d(product_id,is_current)` (:477).

Web (`apps/web/src`; `@keyif/web` depends only on `scene-engine`/`scene-schema`, `package.json:17-18`, not on `@keyif/api-client`):
- `pages/SearchPage.tsx` (353 lines): URL via `useSearchParams` :33-34, `draft` + "Uygula" :39,:297-309, floating 380 px panel on `md`, full screen on phones :163; flat chip groups (:186-295). Active-filter count only inside the "Filtre" chip :43-52,:95; "Temizle" clears the draft only :171. Facets read from the current results :76. Vendor, room type, size, placement and `mountable` exist in the query type (`catalog/catalog.api.ts:37-56`) but have no UI. Result count node :154-156 is not a live region.
- `catalog.api.ts`: `fromSearchParams` :178-198 uses `Number(...)` (:180, `?priceMin=abc` -> `NaN`) and unchecked enum casts (:192-193, bad `allowsAnchor` -> API 400, page error); `toSearchParams` :169-176 comma-joins arrays; `useProducts` :200-205.
- `DiscoverPage.tsx`: category and "Montelenebilir" are local `useState` :24-26 (chips :87-110; `HomeModules` hidden by `!category && !mountable` :83), not in the URL. `MapPage.tsx`: category/city/vendor in the URL :20-24; **uncommitted WIP switches its filter changes to `setParams(next, { replace: true })`** (from PR #27 A8 manual test: Back should leave the map, not step through filters).
- `SearchBar.tsx:66-72`: submit navigates to `/search?q=` and drops every filter; the bar also renders on `/search` (`SearchPage.tsx:82`).
- `editor/sheets/CatalogSheet.tsx`: `branch`/`navigation` :40-46, `has3d: true` hard-coded :63, replace-mode `allowsAnchor` :64, `mountable` :65, **client-side only** exclusions of the replaced product and bundles in replace mode :81; mounted at `EditorPage.tsx:285-295`.
  `editor/sheets/Sheet.tsx`: moves focus in and returns it to the opener, but has no focus trap and no Esc handler of its own.

Mobile (`apps/mobile/src/app/search/*`, `catalog/`):
- `filters.tsx` (41 lines): draft :24, 300 ms debounced preview `pageSize: 1` :25,:29, facets from an **unfiltered** request (`q` only, :28; the opposite of web), reset :34, price :36, city/colour/material/style chips :37-38, has3d switch :39, apply with live count :40. `catalog/searchState.ts:8-44` re-implements parse/serialise/count; supports `q, category, city, vendor, sort, colour, material, style, priceMin/Max, has3d` only.
- `results.tsx` (53 lines): filter button with count :44, "clear" only in the empty state :37,:46. `sort.tsx` (16 lines): hides `relevance` without `q` :12 and marks `newest` selected by default :14, while the API returns popularity order: a real mismatch. `index.tsx:19` submits `{ q }` only (drops filters).
- The mobile editor is the web editor in a WebView: one editor implementation.

## 2. Principles
1. Offer a filter only if its data is complete, bounded and meaningful for placing products in 3D rooms. Everything else stays reachable through `q`. Completeness for colour/material is **measured, not assumed** (gate in 11c).
2. One filter model (parse, validate, serialise, count, label, limits) in one zero-dependency package used by web, mobile and the API; today three hand-written copies drift (§1).
3. Additive and URL-first; defaults are "no filter". **An old client's request cost, payload and behaviour must not change** (§5).
4. Counts are honest: an option shows how many display units (families collapsed once) a click would give; a control never offers an option the locks already exclude.

## 3. Proposed filter set (accepted, §13)

| # | Filter | Control | Why | Data |
|---|---|---|---|---|
| 1 | **Category** (tree, multi) | nested checkbox groups with counts | CV2-01 "one tree" goal | `category` (comma slugs) |
| 2 | **Size: fits in** W/D/H (cm) | three optional "max" inputs + helper | the filter unique to a room planner | `width/depth/height` |
| 3 | **Price** (TRY) | min/max inputs; placeholders = attainable range | universal, complete | `price` |
| 4 | **Placement** | single choice Any / Floor / Wall / Ceiling / On a surface ("can be placed on ...") + "Wall-mountable" toggle | where the item can go in a room | effective anchors (`allowsAnchor`), `mountable` |
| 5 | **Colour** (11 groups) | swatch grid, multi, counts | main visual taste filter | `colours` via dictionary (§5.4) |
| 6 | **Room type** | chips (13), single | CV2-02 data | `roomType` |
| 7 | **Material** (8 groups) | checkbox list, counts, under "More" | secondary taste | `materials` via dictionary |
| 8 | **Vendor** (multi) | searchable checkbox list, counts, under "More" | brand / local buying; also the practical "source" | `vendor` (comma slugs) |
| 9 | **Style** | chips, multi, under "More" | already in data and UI | `style_tags` |
| 10 | **City** | single, under "More" | local pickup | `city` |
| 11 | **Has 3D model** | switch under "More"; hidden when no product in the set lacks one | ~100 % true after import | `has3d` |
| S | **Sort** | Recommended (relevance with `q`; popularity without), Newest, Price low-high, Price high-low | names the popularity order, fixes the mobile mismatch | new `popular` |

Not added: **source (ABO/studio) in the customer catalogue** (internal provenance; vendors already map to it) — it is added to the **admin** product list as 11i;
**rating** (imported products have 0 reviews); **brand** (mostly null); **min-size ranges** (the "fits in" maxima cover the need); **map filters** (map shows stores; it keeps `city/category/vendor` and adopts the shared codec).
Size matches the **nominal** stored size (stretchable products, z8tj1hpgxy, at default stretch); the helper text says so. Bundles are excluded while any size bound is active (`AND NOT p.is_bundle`, decision 5; their size is informational, schema :581-582).

## 4. Placement semantics
The placement control and its counts use the **effective** anchor set (category rule + own anchor), so "Wall" returns more products (83) than products whose own anchor is WALL (66). Labels read "can be placed on the wall/floor/ceiling/a surface"; options overlap and counts are not expected to sum to the total.

## 5. API contract (additive)

### 5.1 Query params (`ProductQueryDto`)
- `category`, `vendor`: **documented and typed as `string`, comma-separated slugs, split server side** (like `colour`, "Comma-separated or repeated"), OR semantics, each category with descendants. Typing them `string[]` would change generated OpenAPI types (`string` -> `string[]`) and break mobile `ProductFilters.category?: string` and every `client.GET` call site after `pnpm generate`.
- `roomType`: stays single. `placement`: new, same `AnchorType` values; **alias of `allowsAnchor`** (both accepted; both present with different values -> 400). The web codec also keeps reading a legacy `?allowsAnchor=` URL and serialises it as `placement`.
- Sizes: `maxWidthCm`, `maxDepthCm`, `maxHeightCm`, `@IsNumber @Min(1) @Max(1000)`; comparison `p.width * 100 <= x + 0.5` (0.5 cm tolerance: stored floats such as `1.1500000000000001` come from mesh/inch conversion). `priceMin/priceMax`: add `@Max(1e9)`.
- `colourGroup`, `materialGroup`: **new separate params** with group slugs (`@IsIn(GROUP_SLUGS, { each: true })`). Legacy `colour`/`material`/`style` keep **exact-token** semantics unchanged (05v roundtrip tests, old links, old apps).
- `sort=popular`: new explicit name of today's no-`q` relevance order; `relevance` without `q` stays an alias of it. Every order still ends in `p.id` (:115-116); `products-list-order.spec.ts` is extended, not bypassed.
- Replace-mode server exclusions (editor): `excludeBundles=true`, `excludeProductId=<uuid>` (`@IsUUID`), so totals and option counts match what the sheet shows (today's exclusion is client-side, `CatalogSheet.tsx:81`).
- **`include`** (opt-in, F2): absent = **exactly today's behaviour** (legacy `facets`, no `facetCounts`, same cost). `include=facetCounts` = legacy `facets` plus `facetCounts`, from one pass (§5.3). `include=none` = count-only fast path: no facet query at all, `facets` returned as `{ colours: [], materials: [], styles: [], cities: [] }` so the required field stays valid.
  Callers: web sidebar/sheet and mobile sheet -> `facetCounts`; mobile live preview of the sheet (needs option counts) -> `include=facetCounts&pageSize=1`; Discover, infinite `page>1`, editor sheet, count-only checks -> `none` (or absent for unchanged old clients).
- Validation for every list param, including legacy `colour/material/style`: `@ArrayMaxSize(20)`, `@MaxLength(64, { each: true })`. Importer and vendor form reject commas in colour/material/style tokens.
- All new params and the response additions get `@ApiProperty`; `packages/api-client` `openapi.json`/`schema.d.ts` are regenerated (diff-gated `check`).

### 5.2 Response
`facets` stays (required; `ProductPageResponse.facets`, `product.response.ts:66`), over **members**, marked deprecated; **removal condition**: only when the minimum supported mobile build no longer reads it (`filters.tsx:30,37-38` reads it today). New optional `facetCounts` (only with `include=facetCounts`), over **display units** (families once):
```
{ category:  [{ slug, count }]        // children of the selected nodes (union), else roots; tree-visible only
  colour:    [{ group, count }]       material: [{ group, count }]
  style:     [{ tag, count }]  (top 24)          vendor: [{ slug, companyName, count }]  (all with count > 0, cap 200; client filters the list)
  city:      [{ city, count }]        roomType: [{ type, count }]      // 13 rows
  placement: { FLOOR, WALL, CEILING, SURFACE, mountable }              has3d: { yes, no }
  price: { min, max }   size: { width: {min,max}, depth: {...}, height: {...} } }   // attainable ranges
```
**Every facet that has a control ignores its own condition** (F1/F9) — multi-select (colour, material, style, vendor, category) *and* single-choice (placement, room type, city, has3d) *and* ranges (price, size). Otherwise selecting "Wall" would show Floor = 0 and trap the user. Ranges are the attainable min/max over rows that pass every other filter, not the user's own bounds.

### 5.3 One-pass disjunctive statement
A single statement per request (no 8 parallel facet queries; the Prisma pool is not consumed): scan the public set once, give each row a **failure bitmask** (one bit per controlled facet), aggregate with filters. Sketch:
```
WITH base AS MATERIALIZED (
  SELECT p.id, <groupKeySql> AS gid, p.category_id, p.colours, p.materials, p.style_tags, p.vendor_id, p.price, p.width, p.depth, p.height,
         (CASE WHEN <colour cond>   THEN 0 ELSE 1  END) | (CASE WHEN <material cond> THEN 0 ELSE 2  END) |
         (CASE WHEN <style cond>    THEN 0 ELSE 4  END) | (CASE WHEN <vendor cond>   THEN 0 ELSE 8  END) |
         (CASE WHEN <category cond> THEN 0 ELSE 16 END) | ... AS fail      -- placement, roomType, city, has3d, price, size likewise
  FROM products p JOIN vendor_profiles v ON v.id = p.vendor_id
  WHERE <PUBLIC_WHERE> AND <always-on: q, locks (excludeBundles, excludeProductId, replace allowsAnchor)>)
-- result set = fail = 0;  facet K = rows with fail IN (0, bit(K)); counts are count(DISTINCT gid)
SELECT 'colour', g.group_slug, count(DISTINCT gid) FROM base b
  CROSS JOIN LATERAL (SELECT DISTINCT t.group_slug FROM unnest(b.colours) c
                      JOIN <derived dictionary table> t ON t.token_folded = tr_fold(c)) g
  WHERE b.fail IN (0, 1) GROUP BY g.group_slug  UNION ALL ...
```
- `count(DISTINCT gid)` and the `(group, product)` DISTINCT before counting are mandatory: a product whose two tokens map to one group, or a family with several matching members, counts once. `<groupKeySql>` is `p.id` until 05v-2 (documented seam, §9).
- Category and room-type counts: `GROUP BY category_id` once, rolled up **in code** with the cached tree (as `CategoriesController.tree` does, :31-45), not recursive SQL per option; hidden (A12 HIDDEN) categories are not listed though their products stay searchable (`schema.prisma:388-390`). Room type counts roll up through the effective sets the tree already returns.
- City: `EXISTS` per product today; precompute per vendor (a few hundred rows) in the statement. `has3d`/placement `EXISTS` probes run once per row of `base` (the `assets_3d(product_id,is_current)` index exists). Legacy `facets` (members' tokens) come from `fail = 0` rows of the same pass; in default mode the legacy block is rewritten as separate per-array aggregates with **identical output** (e2e compares arrays old vs new on a fixture) — no cross product either way.
- All values are bound parameters. `object-boundaries.spec.ts:54` ("same explicit OBJECT predicate in listing ids, total and facets") is extended to the new statement and mock call count so a facet can never count SURFACE rows or taken-down products. Acceptance: `sum(fail=0) == total`, and clicking any option gives `total == its count`.

### 5.4 Colour and material groups (owned by 11c)
- Dictionary lives **in the shared package** (`packages/catalog-filters`): `{ kind, token_folded, group }[]` plus group slugs and hex; validated at API boot. The API passes it to SQL as a **derived table** (`JOIN unnest($1::text[], $2::text[]) AS t(token_folded, group_slug)`, a few hundred rows, bound parameters). No table, migration, seed or rollback story (a table only if an admin editor is wanted later). Matching is `tr_fold(token)` — `tr_fold` already lowercases after translating `ıİşŞğĞ...` (`20260910150000_search_and_geo/migration.sql:11-19`); no extra `lower()`.
- 11c is **self-contained**: it derives the dictionary from the real distinct tokens (read-only `SELECT DISTINCT unnest(colours)` on `keyif_catalog`, plus the 05f/05v seed vocabulary); it does not wait for 05v-5 (`packages/catalog-manifest/data/colour-dictionary-tr.json` does not exist yet). 05v-5 later adds a CI test "every `canonicalFacetToken` maps to a group".
- **11 colour groups** (decision 2, no wood tones): white, black, grey, beige, brown, metallic (brass/gold/silver), blue, green, red/pink, yellow/orange, multicolour (only if a real token exists). Wood-like colour tokens map **by rule** so those products do not vanish from the colour filter: dark/plain woods (`ceviz`, `meşe`, `bal meşe`) -> brown; light/natural woods (`açık meşe`, `doğal meşe`, `doğal ahşap`) -> beige. Final per-token mapping is reviewed in 11c with the coverage report. **8 material groups**: wood, metal, fabric, leather, glass/mirror, stone/marble, plastic, rattan/wicker. No catch-all: unmapped tokens belong to no group (never invented; found via `q`); a material `other` exists only if real tokens map to it.
- **Coverage gate (hard)**: measured share of active products with >= 1 mapped token, on the real ~7,500 import (`keyif_catalog`, as part of the 05v-7 / 05f verification). Below 90 % the colour or material section ships hidden behind a flag until the dictionary or data improves. Nothing in the repo yet proves ABO rows carry `colours/materials` at all (05v-5: unknown colours produce no `Product.colours` entry).
- Labels: **slugs and hex in the package; display labels in the four locale files** (web tr/en, mobile tr/en) keyed by slug, with a CI test that every slug has a label in all four.

## 6. Shared package and URL state
- New **zero-dependency package `packages/catalog-filters`** (tsup, same shape as `scene-engine`), workspace dependency of `apps/web`, `apps/mobile` and `apps/api` (11a edits the three manifests and the CI build order). It holds: `CatalogFilters` type; `parseFilters`/`serializeFilters` (total: unknown keys ignored; non-numeric/negative numbers, unknown enums, empty lists dropped); `countActive`; `activeChips(filters, { locked })`; `toApiQuery`; category canonicalisation; `keepOnSearch(currentParams, q)`; group slugs, dictionary, list caps and size/price limits (the API DTO imports the same constants). It is **not** placed in `packages/api-client` (web does not depend on it; it ships `openapi-fetch` and codegen churn).
- URL vocabulary (web `/search?...`; mobile `/search/results?...`; same **parameter** vocabulary, not a promise of universal links): `q, category, roomType, priceMin, priceMax, maxWidthCm, maxDepthCm, maxHeightCm, placement (floor|wall|ceiling|surface), mountable, colourGroup, materialGroup, colour, material, style, vendor, city, has3d, sort, page`. **Groups have their own names from day one** (`colourGroup`/`materialGroup`); legacy `colour`/`material` are still parsed and serialised untouched, so existing links never change meaning and 11d before 11c is safe. Lowercase keys, sorted list values, one URL per filter set; chips render in canonical order.
- Category canonicalisation (unit-tested in the package): parent + child collapses to the parent; while a parent is selected its descendants render checked and disabled ("included"); narrowing means unselecting the parent first. Legacy single `category` slug stays valid.
- **History policy** (aligned with the MapPage `replace` change): `push` for the **first** filter change after arriving on `/search` from another page (marked in router state), for sort and for "clear all" (Back returns to the previous page or unfiltered state); every later toggle and number typing (debounced 400 ms) uses `replace`. Any filter change drops `page`. In-flight requests are cancelled when superseded (react-query signal / `AbortController`).
- `SearchBar`: `keepOnSearch(currentParams, q)` is a pure, unit-tested function: on `/search` keep filters, drop `page`, keep `sort` unless it is `relevance`/`popular`; from other pages start clean (decision 4). Mobile `search/index.tsx:19` and the results query row (`results.tsx`) pass current filters through the same function (or the difference is documented).
- Discover moves category and "Montelenebilir" into the URL (`/?category=&mountable=`); `HomeModules` hiding (`DiscoverPage.tsx:83`) reads the URL state; scroll restoration is verified; it requests no counts (`include=none`). An "All filters" chip opens `/search` with the same params. Map keeps its three params through the codec (history already `replace`).

## 7. UX
### 7.1 Desktop (>= `lg`, 1024 px)
Persistent left sidebar (280 px) beside the grid, immediate apply (decision 3), replacing the 380 px floating panel (`SearchPage.tsx:158-311`). Collapsible groups in §3 order; "More filters" (material, vendor, style, city, 3D) collapsed by default; open/closed state in `localStorage` (try/catch; the only persisted preference). The grid stays on the previous results, dimmed, until the new ones return (`keepPreviousData`, `catalog.api.ts:204`). Above the grid: live-region result count (`role="status"`), **active-filter chips** (one per value), "Tümünü temizle" (keeps `q`, `sort` and locks), sort menu. 768-1023 px: same sheet as phones.
### 7.2 Phone and narrow web (< `lg`)
"Filtreler (n)" and sort buttons; removable active chips in a scrolling row (44 px targets). A **bottom sheet** (a new shared bottom-sheet component with focus trap, Esc and focus return — the editor `Sheet` has no trap/Esc, so it is not reused as is) with the §3 sections, sticky footer "N sonuç göster" and "Temizle". Draft state lives in the sheet; apply commits to the URL in one navigation. Live count **and per-option counts follow the draft**: `include=facetCounts&pageSize=1`, debounced 300 ms, previous request cancelled; one disjunctive pass per debounced change. Native: `search/filters.tsx` restyled as a sheet; the old `/search/filters` route keeps working for old deep links.
### 7.3 Behaviour
- Zero results names the active chips; offers "Tümünü temizle" and, when one filter alone excludes everything, "Remove <chip>".
- Count-0 options stay visible with the count **in the label text** (not `title`), `aria-disabled`; single-choice facets are rarely 0 thanks to the disjunctive rule.
- Colour swatches always carry a text label; selected = check mark + ring (never colour alone).
- Size inputs: unit label "cm" and helper; validated on blur, error text via `aria-describedby`, typed value kept, **nothing pushed to the URL until valid** (1..1000).
- Filters are not remembered between visits (decision 8).

## 8. Editor catalogue sheet (`CatalogSheet.tsx`) — against the A6/A8 working tree
- **After A6** the rail "Dekorasyon" tool, its `decor` key and the `title`-for-branch override in `EditorPage.tsx` are removed (uncommitted diff in `ToolRail.tsx`, `EditorPage.tsx`). The rail "Ürün ekle" calls `openCatalog()` with no branch (`ToolRail.tsx:140`); the only remaining branch caller is the lighting sheet's `openCatalog('aydinlatma')` (`StyleSheets.tsx:901`). The sheet therefore usually opens at the **catalogue root**, which makes its category navigation more valuable. **Re-verify this section after the A6/A8 commit** (line numbers will drift).
- Category stays the existing chip row ("Tümü/Geri", `CatalogSheet.tsx:40-59`) as the answer to category filtering (decision 7); it is navigation, not a chip in the filter model. A fuller category filter in the sheet is an open question (§13, Q9).
- **Locks are params, not user chips**: `has3d: true` (:63) and replace-mode `allowsAnchor` (:64), plus `excludeBundles`/`excludeProductId` (§5.1). `activeChips` marks them `locked` (non-removable, lock icon); "clear all" keeps locks. `has3d` is true for bundles too (`products.service.ts:99-105`), so the lock text does not promise "single 3D models only". Counts and disabled options honour the locks because they live in the always-on part of the statement.
- User filters in the sheet: **size fits-in, price, colour, vendor**, plus the existing "Montelenebilir" toggle (add mode only, :46,:65). Local component state, reset with `catalogSession` (`EditorPage.tsx:286`), never in the editor URL. Requests use `include=none` unless the filter panel is open (then `facetCounts`).
- 11f reuses the **shared web section components** built in 11d (`components/catalog/filters/{SizeSection,PriceSection,ColourSection,VendorSection,...}`, configurable by `sections` and `locks`) — no third implementation. Follow-up (not v1): prefill the size bound from the replaced item's footprint.

## 9. Variant families (CV2-05v)
- Filters apply **per member**, then the listing collapses to one representative per `coalesce(family_id, product_id)` (05v §4.2): "grey" matches a family through its grey member and the card shows that member; size and price likewise (the facet price/size ranges use the same members).
- Facet counts count **families** (`count(DISTINCT gid)` over members satisfying every other facet): "white (12)" equals the cards a click shows. `total` and category `productCount` use the same unit (05v-2 changes them). Legacy `facets` token arrays stay over members; `facetCounts` are over families.
- **Sequencing**: 05v-2 and 11a/11b both rewrite `list()`; do 05v-2 first, or have 11b build `base` with `<groupKeySql>` as the documented seam (`p.id` until 05v-2) so the two merge without conflict.
- `matches` swatch flags (05v §4.1) must use the exact same predicate including the new size/vendor/group conditions; 11g tests `colourGroup=grey&maxWidthCm=120` marks non-matching siblings `matches=false`.
- A family must carry its members' own `colours` canonical tokens (05v §8) or the colour filter cannot see it; 05v-5's CI cross-check (§5.4) is the dependency edge. Bundles never join a family and are excluded by size bounds.

## 10. Database and performance (~7,500 products)
- Budget on a local DB with the real import: `GET /products` with any filter combination + `include=facetCounts` p95 < 150 ms; `include=none` p95 < 60 ms. Realistic: one sequential scan of `products` joined to a few hundred vendors, `unnest` of ~3-token arrays and a hash join to a few hundred dictionary rows is low tens of ms.
- Benchmark script (`CV2-11-validation.md`) runs 50 requests for: (a) empty filter, (b) every facet selected, (c) `q` plus 3 filters, (d) post-05v collapse; records `EXPLAIN (ANALYZE, BUFFERS)` of the **facet statement**, not only the id query, and measures `cardsByIds` hydration (`products.service.ts:157+`, several Prisma queries — expected to dominate after the fix) separately.
- **No speculative indexes.** None of the group predicates can use a GIN on raw `colours`. 11h adds, only if measured: partial btree `products(price, id) WHERE kind='OBJECT' AND status='ACTIVE' AND deleted_at IS NULL AND taken_down_at IS NULL`; GIN on `colours/materials/style_tags` only if exact-token filters stay hot; `catalog_source_products(source)` only if 11i measures slow.
- Rate limit: `120/min` per client (`products.controller.ts:25`) vs a 300 ms preview and one request per sidebar change (~200/min in a burst; carrier NAT shares the bucket). Cancel superseded requests (§6) and give `include=facetCounts` its **own lower bucket** instead of raising the shared one; re-measure with 5 parallel users in e2e.
- Optional Redis cache (60 s, TTL only) of the empty-filter facet block keyed by `include` flags; skip if the budget is met.
- No schema migration in 11a-11g (dictionary is a derived table); 11i/11h are the only ones that may add one. Local DB `keyif_catalog` / e2e `keyif_catalog_e2e`; live apply through the normal gates.

## 11. i18n, accessibility, tests
- **i18n**: new keys under `search.f.*`, `search.chips.*` (interpolated with unit and axis, e.g. "En fazla {{value}} cm {{axis}}" — no string concatenation), `search.sorts.popular`, `colour.group.*`, `material.group.*` in web and mobile `tr/en`. TR is the source of truth. **Reuse** the existing `roomType` maps (web `tr.json:4253`, mobile `tr.json:2`). `Intl.NumberFormat` for prices and footer counts (`tr-TR`/`en-US`); sizes always cm; plural forms for counts. Vendor names, style tags and cities are shown as stored. Sort: add `popular`; `relevance` is shown only with `q` (as mobile `sort.tsx:12` already does) and the default label without `q` becomes "popular" (fixes `sort.tsx:14`).
- **Accessibility**: sidebar is `<aside aria-label="Filtreler">` containing a `<form>` (`role="search"` stays on the query form in `SearchBar`); groups are `fieldset/legend` with checkbox/radio semantics; the category tree is nested checkbox groups, not `role="tree"`; chips are buttons `aria-label="Kaldır: Gri"`; immediate apply never moves focus or scroll, count announced via a debounced polite live region; sheet traps focus, closes on Esc, returns focus to its opener; number inputs per §7.3; targets >= 44 px; swatch ring >= 3:1 against `bg-ink-50` and dark tokens; `prefers-reduced-motion`; native `accessibilityRole` (`radio`/`checkbox`), `accessibilityState={{ selected, disabled }}` and labels that include the count.
- **Tests**: package unit tests (round-trip, hostile input incl. `NaN`/negative/unknown enum/500-value lists/duplicates, canonical order, category canonicalisation, `keepOnSearch`, `countActive`, locked chips, slug -> label present in all four locale files). API e2e (isolated fixtures): each param alone and combined; OR semantics for category/vendor; size tolerance and bundle exclusion; groups via dictionary with accent/case folding ("Meşe"/"mese"); disjunctive counts for multi, single-choice and range facets; click-count == total; `include` absent == old payload exactly (regression), `include=none` shape; replace exclusions; 400s (unknown, oversized lists); `placement` vs `allowsAnchor` alias; sort order total across pages. Web unit/jsdom + Playwright (`apps/web/e2e/catalog.spec.ts` neighbours): reload/share URL, Back (first push, then replace), clear-all keeps `q/sort/locks`, sheet apply on a phone viewport, keyboard path, axe on `/search`. Mobile Jest for wrappers + Maestro (set size + colour, live count == results, clear-all). Performance: §10.

## 12. Parts (each a reviewable PR: spec -> architect -> implement -> reviewers -> local commit)
Order: **11a -> 11b -> 11c -> 11d -> (11e ‖ 11f) -> 11g**; 11i independent after 11a; 11h only if measured.
1. **11a Package + API params**: new `packages/catalog-filters` (+ web/mobile/api manifests, CI build order); DTO changes (§5.1: comma-string `category`/`vendor`, sizes, `placement` alias, `sort=popular`, `include`, `excludeBundles`/`excludeProductId`, list caps, `@Max`s); legacy facet block rewritten without the cross product (identical output); OpenAPI regen; **web `catalog.api.ts` and mobile `searchState.ts` wrappers rewritten** on the package (this is a behaviour change on existing pages: fixes `NaN`/400 parsing); tests for those files.
2. **11b Facet counts**: the one-pass bitmask statement, `facetCounts`, extended `object-boundaries.spec.ts` and `products-list-order.spec.ts`, benchmark + `CV2-11-validation.md`; coordinates with 05v-2 via `<groupKeySql>` (§9).
3. **11c Groups**: repo-owned dictionary derived from real tokens, derived-table matching, `colourGroup`/`materialGroup`, coverage report and the 90 % gate/flag, locale labels + CI check; comma rejection in importer/vendor form.
4. **11d Web search**: sidebar/sheet, chips, clear-all, history policy, `SearchBar` rule, Discover into URL, shared section components, i18n, a11y, web tests. Needs 11a-11c (counts/groups sections feature-hidden if 11b/11c are not merged).
5. **11e Mobile search**: sheet restyle, chips on results, draft-driven counts, shared package, sort-label fix, old route kept, Maestro.
6. **11f Editor sheet subset**: locks + size/price/colour/vendor via the 11d components; re-verified against the A6/A8 commit.
7. **11g Families** (after 05v-2): collapse-aware counts, `matches` test. **11h Indexes** (if measured). **11i Admin source filter**: `source` (`abo|renoda-fixture|renoda-sam3d`) on `apps/api/src/admin/admin-products.controller.ts` list by joining `catalog_source_products` on `product_id`, admin UI select, API security review (admin-only).

## 13. Decisions (orchestrator, 2026-10-28) and open questions
The owner delegated the filter design ("Sen kafana göre bir filtreleme çıkart"). Answers to the original questions:
1. The filter set is accepted as proposed. A source (ABO/studio) filter is added on the admin product list only (11i), not in the customer catalogue.
2. The colour and material groups are accepted. Wood tones stay in the material filter only; the colour filter keeps neutral/brown groups (rule for wood-like tokens in §5.4).
3. Desktop uses a persistent sidebar with immediate apply. The phone uses a bottom sheet with a live count.
4. The search bar keeps filters on `/search` and starts clean from other pages.
5. No rotation in v1. Set (bundle) products are hidden while any size bound is active.
6. "3D model" moves under "More filters".
7. The editor catalogue panel offers size, price, colour, vendor and the existing "Montelenebilir" toggle; category stays the chip row.
8. Filters are not remembered between visits.

Open for Ulaş (Türkçe), none blocking 11a-11b:
9. Editör katalog panelinde, raftaki "Dekorasyon" kısayolu kalkınca panel kök katalogla açılıyor; mevcut kategori çip satırı yeterli mi, yoksa panele tam kategori filtresi de eklensin mi?
10. Renk filtresinde ahşap tonlu renk adları (meşe, ceviz, doğal ahşap) kurala göre kahverengi/bej gruplarına gidiyor; bu kural uygun mu?
11. Renk/malzeme bölümü gerçek ~7.500 üründe %90'ın altında kapsama verirse gizli (flag arkasında) çıksın mı, yoksa kapsama düşük de olsa gösterilsin mi?

## 14. Architect findings resolution (rev 2)

| # | Sev | Resolution | Where |
|---|---|---|---|
| F1 | Blocker | Single-pass failure-bitmask statement; one statement, `count(DISTINCT gid)`; `fail IN (0, bit)` per facet | §5.3 |
| F2 | Blocker | Counts opt-in `include=facetCounts`; absent = unchanged; `include=none` fast path with empty legacy `facets`; legacy field kept + removal condition | §5.1, §5.2 |
| F3 | High | New zero-dep `packages/catalog-filters` for web, mobile, API; holds caps/enums/dictionary | §6, §12 11a |
| F4 | High | Separate `colourGroup`/`materialGroup` URL+API params; legacy token params untouched; `allowsAnchor` kept as alias of `placement` | §5.1, §6 |
| F5 | High | Repo-owned dictionary as derived table, not a table; `tr_fold(token)` only; 11c self-contained; 11 colour groups, wood rule, no catch-all; 90 % coverage gate; 05v-5 CI cross-check; comma rejection | §5.4, §12 11c |
| F6 | High | Added 11i admin source filter; bundle exclusion needs explicit `NOT p.is_bundle` + test | §3, §12, §11 |
| F7 | High | Sheet draft uses counts + `pageSize=1`; order 11a->11b->11c->11d; 11a lists wrapper rewrites and tests | §7.2, §12 |
| F8 | Medium | Comma-string `category`/`vendor` types; caps and `@Min/@Max`; deploy-order note; roomType/category roll-up in code; size tolerance; has3d facet ignores own condition; placement overlap documented; vendor facet cap 200; hidden categories; deprecation condition; OpenAPI + `object-boundaries` extension | §5.1-5.3, §4 |
| F9 | Medium | Single-choice facets and ranges ignore their own selection; attainable min/max | §5.2 |
| F10 | Medium | Real risks added: hydration cost, correlated probes, city precompute, rate-limit bucket + cancellation, benchmark scenarios, cache key | §10 |
| F11 | Medium | Push-first-then-replace history aligned with MapPage; category canonicalisation; canonical chip order; "same parameter vocabulary"; `keepOnSearch`; mobile index aligned; Discover checks | §6 |
| F12 | Medium | Server `excludeBundles`/`excludeProductId`; has3d/bundle wording; locked chips; shared section components; A6/A8 impact (re-verify) and category-filter question; replace prefill as follow-up | §8, §5.1 |
| F13 | Medium | 05v-2 sequencing via `<groupKeySql>` seam; legacy facets over members vs counts over families; `matches` test; nominal size note | §9 |
| F14 | Medium | Slugs/hex in package, labels in four locale files + CI; reuse `roomType` maps; interpolated chip keys; `popular` sort and default label | §5.4, §11 |
| F15 | Medium | `<aside>` + `<form>`; nested checkboxes; live region without focus moves; blur validation; new bottom-sheet with trap/Esc (editor `Sheet` has none); disabled-option labels; native state; swatch contrast | §7, §11 |
| F16 | Low | Corrected: `results.tsx` :44/:37/:46, `sort.tsx` :12/:14, facet SQL :133-147 / join :141-146, `brand` :573, room-type claim (6 of 17 roots, 11-13 types), placement counts own vs effective | §1, §4 |
| F17 | Low | Part amendments applied (11a package/caps/include/exclusions; 11b benchmark and specs; 11c; 11d; 11e old route; 11f after 11d; 11g; 11i) | §12 |

Verification notes: `forbidNonWhitelisted` (`main.ts:29-35`), the live 400s, the 209/83/20/35 effective placement counts, `Sheet.tsx` lacking trap/Esc, the A6 diff and `StyleSheets.tsx:901` were checked directly. One review claim was not reproduced: `priceMax=1e40` returns 200 locally, not a 500 (the `@Max` stays as hygiene). The review counts 5 roots with >= 11 room types; the live tree has 6 (one, `yuzey-malzemeleri`, has no products).

### Decisions on Q9–Q11 (orchestrator, 2026-10-28, under the owner's delegation)
- Q9: In v1 the existing category chip row in the editor sheet is enough. A full category filter is not added there.
- Q10: Yes. Wood-like colour names map to the brown and beige groups by the stated rule.
- Q11: When coverage is under 90%, the colour/material section ships hidden behind a flag and is enabled once coverage passes.

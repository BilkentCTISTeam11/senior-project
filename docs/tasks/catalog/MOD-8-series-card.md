# MOD-8 — Catalogue series card and colour selector for modular systems

- **Status:** spec rev 2, 2026-11-13 (Dilara's session). Rev 1 had an independent architect review (APPROVE WITH CHANGES); §6
  is binding and overrides §1–§4 where they differ. Owner request (Ulaş, 2026-11-11, MOD-7 §5a item 6): the modules of a
  modular series are separate catalogue cards today; they must be **shown together as one card**, with a **variant (colour)
  selector**, and calling the series into the editor brings the group. This is MOD-00 D4's "series card collapse" (Later → now).
- **Branch:** `feature/mod-8-series-card` (mod worktree, on top of `feature/mod-elvas-ottoman`); moved onto the main-based MOD-7
  branch before any PR.

## 0. Facts (verified in code, 2026-11-13)
- The public listing already collapses **product families** to one card (CV2-05v-2b): `collapsedIdsSql` / `collapsedCountSql`
  (`apps/api/src/catalog/product-families.query.ts`) group by `GID = coalesce(effective family, product id)`, filters run per
  member, then one representative per group; `total` counts groups. Cards carry family swatches (`ProductCard.tsx`
  `CardSwatches`, max 6 + "+N").
- MOD-4 gave every card `modular: { systemId, slug, name } | null` (ACTIVE system, flag `MODULAR_ENABLED`), a "Modüler" badge,
  and in the editor the "Tek ürün ekle / Yapılandır" choice. A product maps to at most one system.
- The configurator (`/configure/:systemSlug`) takes `?from=` (product); it has no finish parameter.
- Elvas maps each colour as its own product (no families); Bagley maps finishes to products too.

## 1. Scope
In:
1. **API — series collapse (opt-in):** `GET /products` gains `collapseSeries=true`. With it (and `MODULAR_ENABLED` on), the
   modules of one ACTIVE system collapse to one card exactly like a family: `GID = coalesce(series, effective family, p.id)`.
2. **API — series block:** a card whose product is in an ACTIVE system gets `modular.series` (below) on list responses.
3. **Web shop listing** (`/products` grid, category pages, search): sends `collapseSeries=true` and renders a **series card**.
4. **Web editor catalogue sheet** (`CatalogSheet`): sends `collapseSeries=true`; a series card opens the configurator
   (the group) directly.
5. **Configurator:** `?finish=<key>` preselects that colour for the whole sofa (ignored when unknown or unavailable).

Out (later or other owners): native app cards (they do not send the parameter, so nothing changes there); home rails,
"newest" rails and "other from vendor" (`newestGroupsSql`, `otherFromVendorIds` keep per-product/family groups); the product
page (a single module keeps its own page, reachable from the configurator and direct links); a per-preset "from" price.

## 2. API
### 2.1 Collapse
- `ProductQueryDto.collapseSeries?: boolean` (query `collapseSeries=true|false`, default false). Ignored (false) while
  `MODULAR_ENABLED` is off, so the SQL and response are byte-identical to today.
- `CollapseOptions.series: boolean` and `collapsedCountSql(where, { series })`. When on:
  `SERIES = (SELECT ms.system_id FROM modular_system_products ms JOIN modular_systems s ON s.id = ms.system_id
  WHERE ms.product_id = p.id AND s.status = 'ACTIVE' ORDER BY ms.created_at, ms.id LIMIT 1)` and
  `GID = coalesce(SERIES, EFFECTIVE_FAMILY, p.id)`. (A product is in at most one system — MOD-1b trigger; `LIMIT 1` only
  keeps the SQL total.) Implemented as a `LEFT JOIN LATERAL`, not a correlated subquery repeated per use.
- **Representative of a series:** the existing `repOrder` (price sorts: cheapest/dearest member; relevance: best rank), with
  the default order for a series = `place_count DESC, price ASC, id ASC` (a popular, cheap module; deterministic). Families keep
  `is_default DESC, member_order ASC, id ASC`.
- **Filters** run per member first (unchanged): a series appears when any visible member matches (category, price range,
  colour, search). The card then shows the representative among the MATCHING members.
- **Visibility:** only ACTIVE systems group; DRAFT/HIDDEN systems list their products as ordinary cards (as today).
- **Index:** `modular_system_products.product_id` is indexed (MOD-1b partial uniques); verify the plan uses it.

### 2.2 `modular.series` on cards
`ProductModularResponse` gains `series: ProductModularSeriesResponse | null`, filled on **list cards only** (`/products`,
batch and detail keep `null`; the field is documented as such):
```
ProductModularSeriesResponse {
  moduleCount: number        // distinct module keys of the current revision that have ≥1 visible mapped product
  finishes: { key, label, colourHex | null }[]   // revision order, only finishes with ≥1 visible mapped product, ≤ 6
  finishCount: number        // all such finishes (for "+N")
  priceMin: number           // min price over visible mapped products
  currency: string
}
```
- Source: one batched query per page over the page's systems: the ACTIVE system's current revision payload
  (`modules`, `finishes`, the same reader as the public `GET /modular-systems/:slug`) plus the visible mapping rows. Locale:
  `label` is the request locale's finish label (tr default, en fallback), as the configurator does.
- Filled whenever `modular` is set on a list card (also without `collapseSeries`), so a client can render the block either way.
- Cost: +1 query per page (systems ∩ page), +1 for mapping aggregates; no N+1 (test).

### 2.3 OpenAPI / api-client
Regenerate `packages/api-client` (openapi.json, schema.d.ts).

## 3. Web
### 3.1 Series card (`components/catalog/ProductCard.tsx`)
When `card.modular?.series` is set:
- **Title:** the system name (`modular.name`) instead of the module's name; **subtitle:** vendor · "Modüler seri" ·
  "{moduleCount} modül".
- **Price:** "₺{priceMin}'den başlayan" (`catalog.series.priceFrom`), using the existing price formatter.
- **Colour selector:** the finishes as colour dots (same `SwatchLink` look; `colourHex` null → a neutral dot with the label as
  text chip), "+N" when `finishCount > 6`. A dot links to `/configure/{slug}?finish={key}`; its accessible label is
  "{name}, {finish label} renginde yapılandır".
- **Card tap:** `/configure/{slug}` (not the module's product page). The "Modüler" badge stays.
- Family swatches are not shown on a series card.

### 3.2 Shop listing callers
The shop grid, category and search queries add `collapseSeries: true` to the products request (one place: the catalogue
query builder). React Query keys include it.

### 3.3 Editor catalogue (`editor/sheets/CatalogSheet.tsx`)
- Requests with `collapseSeries: true`; `renderCard` shows the series title, "{moduleCount} modül", the "from" price.
- Tap on a series card (and `modularEnabled`) → opens the configurator sheet for that system directly (the group); the
  "Tek ürün ekle / Yapılandır" choice is not shown for a series card. A non-series modular card (flag on but parameter not
  sent — not expected) keeps the MOD-4 choice.

### 3.4 Configurator `?finish=`
`ConfiguratorPage` reads `?finish=`; when it names a finish of the revision that the first preset can be built in, the
initial composition uses it (`presetToComposition(..., finish)`), else the default finish; the parameter is dropped from the
URL after use so a reload does not fight a later user choice. Same for the editor sheet's entry (`initialFinish` prop).

## 4. Tests
- API unit/e2e (`apps/api/test/*.e2e.ts`, live stack in CI):
  - `collapseSeries=true` lists one card per ACTIVE system, `total` counts it once; without the parameter the page is
    unchanged; with `MODULAR_ENABLED` off the parameter is ignored (byte-identical page).
  - DRAFT/HIDDEN system → ordinary cards; a product in a family AND a system groups by the system.
  - price filter matching one module only → the series card shows that module as representative.
  - `modular.series` content (moduleCount, finishes order/limit, finishCount, priceMin), batch/detail `series: null`,
    no N+1 (query count).
- Web: ProductCard series rendering (title, price, dots, links, a11y labels, "+N"); catalogue query sends the parameter;
  CatalogSheet series tap opens the configurator; ConfiguratorPage `?finish=` valid/invalid/unavailable.
- Manual (local test env): Elvas and Bagley each show as one card in "Modüler kanepe"; a colour dot opens the configurator in
  that colour; the editor sheet places the group.

## 5. Risks
- **Paging stability:** unchanged (every order ends in the member id).
- **Search relevance:** a series ranks by its best-matching member (same as families).
- **Mobile:** unchanged until it opts in (later spec).

## 6. Rev 2 — architect review changes (binding)
1. **`series` only with the collapse.** `modular.series` is filled only when the series collapse is actually on
   (`collapseSeries` and `MODULAR_ENABLED`), passed as an option to card hydration (`cardsByIds(ids, { where, series })`).
   Every other card path keeps `series: null`: AI `candidate-query` callers of `list()`, favorites, vendor page, home rails,
   "other from vendor", batch, detail. With the flag off the series queries are skipped entirely (byte-identical response, test).
2. **Card-only DTO.** A card-only subclass `ProductCardModularResponse extends ProductModularResponse { series }`; batch and
   detail keep `ProductModularResponse` unchanged in OpenAPI.
3. **Price = matching members.** `priceMin` is the minimum over the members that MATCH the list predicate (as the family
   block's `matches` with `where`), so it agrees with price filters and `price_asc` ordering. Copy: "Modüller ₺X'den"
   (`catalog.series.modulesFrom`), not "…'den başlayan", so a module price is not read as a sofa price.
4. **Member filter.** With series grouping on, the card-member filter is `(SERIES IS NOT NULL OR CARD_MEMBER_FILTER)` in both
   `collapsedIdsSql` and `collapsedCountSql`: a module that is a non-picker family member still belongs to its series card.
   `moduleCount` counts module keys over the same visible mapped products. Test. (Tested at SQL level only: every `FamilyAxis`
   value is a picker axis today, so a non-picker member cannot be created in the database yet.)
5. **Family split (documented).** When only some members of a family are modules, the mapped members go to the series card and
   the rest stay a family card; that family card's swatches may still link to the module products' own pages. Accepted for v1
   (no such data today); test pins the behaviour. Authoring validation is unchanged.
6. **Web opt-in per caller.** Not in the shared `toSearchParams`/`useInfiniteProducts` default: a hook option
   `collapseSeries`, passed only by DiscoverPage (shop grid/category), SearchPage (not written into the page URL) and the
   editor CatalogSheet main list. OpeningProductPicker, SurfaceCatalog, SearchBar suggestions and facet queries do not send it.
7. **Editor modes.** CatalogSheet sends `collapseSeries` only when `mode === 'add' && !addingOnTop` (where MOD-4 shows the
   choice) and not in the "similar" view; replace mode and add-on-top still list single modules.
8. **`?finish=`.** Applied through `initialDraft`'s loop (`configurator/modular.logic.ts`): the finish is tried across all
   presets in order, then the default. Precedence `compose` > `from` > `finish`. The card lists only finishes that build at least
   one preset (every chain module mapped in that finish to a visible product); `finishCount` counts the same set. The editor
   sheet's `initialFinish` follows the same rule.
9. **Labels.** `finishes[]` carry `labelTr` and `labelEn` (no request locale in the catalogue API); the web picks with the
   existing `labelOf`.
10. **Series lookup SQL (as implemented):** `LEFT JOIN LATERAL (SELECT ms.system_id FROM modular_system_products ms JOIN
    modular_systems s ON s.id = ms.system_id WHERE ms.product_id = p.id AND s.status = 'ACTIVE' LIMIT 1) sr ON true` with
    `SERIES = sr.system_id`. Not a plain join: a product mapped through its variants has one mapping row per variant
    (`modular_system_products_variant_uniq`), all of one system, so a plain join would repeat the product row. Finishes and
    modules come from the ACTIVE system's current revision through one shared public helper
    (`apps/api/src/modular-systems/active-revision.ts`; ACTIVE ⇒ publishedRev = currentRev, also used by `publicView`). The
    series mapping read uses the listing's visibility (PUBLIC_WHERE, plus the ceiling-recess gate while RECESS_ENABLED is off).
    `priceMin` uses the product's own price also for a variant-mapped row (no `priceDelta`), consistent with the listing's price
    filter and sort; when no current-module row matches (stale mapping) it is the representative card's price.
11. **Known limitations (noted, not fixed):** the series card's thumbnail is the representative module's image (may be a single
    seat); module `/p/` pages lose their listing links (no sitemap in the repo today; product pages stay reachable from the
    configurator and direct links).

## 7. Code review follow-ups (2026-11-14)
- The favourite button is hidden on a series card (a favourite is per product, so it would save one module).
- The "+N" colour count uses visually hidden text instead of an `aria-label` on a list item.
- Known limitation added to §6.11: the price-estimate ("Tahmini") badge on a series card is the representative module's.

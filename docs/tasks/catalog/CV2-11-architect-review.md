# CV2-11 architect review (customisable catalogue filters)

Reviewer: independent architect sub-agent, 2026-10-28. Spec: `docs/tasks/catalog/CV2-11-catalogue-filters.md` (branch
`feature/catalog-v2-next`). Read-only review; only read-only `curl` against `http://localhost:3100` (307 products).
Working tree note: `EditorPage.tsx`, `ToolRail.tsx`, `CatalogSheet.test.tsx`, `MapPage.tsx` and the locale files carry
uncommitted WIP (A6/A8 follow-ups), so editor line numbers below can drift.

## Verdict: APPROVE WITH CHANGES

The product model (what to offer, what to leave out, additive API, URL-first, per-member filtering with family collapse,
no speculative indexes) is sound, and the owner's Decisions section is consistent with it. The facet query design in
section 5.3 is internally inconsistent and must be rewritten before 11b, the default of `facets=counts` is unsafe for old
clients, the shared module has no home that web can import, and the 11c group design is under-specified. None of this needs a
redesign; it needs the changes below folded into the spec (and the Decisions-driven gaps closed) before 11a starts.

Verified true (spot checks): all `list()` condition/sort line ranges (:65-125); `forbidNonWhitelisted` is on
(`apps/api/src/main.ts:29-35`), so unknown params are already 400 (confirmed live: `maxWidthCm=100`, `facets=none`,
`sort=popular` all return 400 today); `priceMin=abc` and `allowsAnchor=foo` are 400 today; the cross-product facet join
exists as described; the 307 / 29 / 34 / 33 / 3 numbers are exact; `vendor=a,b` currently returns 200 with zero results
(single slug semantics), so widening it to a list is backwards compatible; the unique-id total order test exists
(`products-list-order.spec.ts`) and must be extended, not bypassed.

## Findings

Severity scale: BLOCKER (must change before 11a), HIGH (fix in spec before implementation), MEDIUM (fix in the part that
owns it), LOW (note / polish).

### F1 [BLOCKER] 5.3: one materialised match set cannot serve disjunctive facets (spec is self-contradictory)
`CV2-11-catalogue-filters.md:101-104`. 5.2 says facet K counts ignore K's own selection; 5.3 then says "the match set is a
materialised CTE of ids (`WITH m AS MATERIALIZED (...)`) reused by all facet aggregates". A CTE of the fully filtered set has
already applied K's condition, so it cannot produce K's disjunctive count. Building one CTE per facet (colour, material,
style, vendor, category, city, roomType, placement = 8 scans) would also work but wastes the budget.

Fix (single pass, one round trip): scan the public set once, compute a per-row failure bitmask, aggregate with filters.
```
WITH base AS MATERIALIZED (
  SELECT p.id, coalesce(m.family_id, p.id) AS gid, p.category_id, p.colours, p.materials, p.style_tags, p.vendor_id,
         p.price, p.width, p.depth, p.height,
         (CASE WHEN <colour cond>   THEN 0 ELSE 1 END) |
         (CASE WHEN <material cond> THEN 0 ELSE 2 END) |
         (CASE WHEN <style cond>    THEN 0 ELSE 4 END) |
         (CASE WHEN <vendor cond>   THEN 0 ELSE 8 END) |
         (CASE WHEN <category cond> THEN 0 ELSE 16 END) | ... AS fail
  FROM products p JOIN vendor_profiles v ON v.id = p.vendor_id
  -- 05v: LEFT JOIN product_family_members m ON m.product_id = p.id
  WHERE <PUBLIC_WHERE> AND <always-on conds: q, price, size, has3d, locks>
)
-- facet K = rows with fail IN (0, bit(K)); counts are count(DISTINCT gid)
SELECT 'colour', g.group_slug, count(DISTINCT gid) FROM base b
  CROSS JOIN LATERAL (SELECT DISTINCT t.group_slug FROM unnest(b.colours) c JOIN <terms> t ON ...) g
  WHERE b.fail IN (0, 1) GROUP BY g.group_slug
UNION ALL ...
```
`total`, the id page and the unfiltered-by-K counts then all derive from the same `base` (`fail = 0` is the result set).
Consequences to state in the spec: (a) facets are one statement, not 8, so the Prisma pool (default
`num_cpus*2+1`) is not consumed by 3+8 parallel queries per request; (b) `count(DISTINCT gid)` is mandatory because a
product whose two colour tokens map to one group would otherwise count twice, and a family counts once per option;
(c) the `(group, product)` DISTINCT happens before the count.

### F2 [BLOCKER] 5.1: `facets=counts` as the default for `page=1` regresses every old client
`CV2-11-catalogue-filters.md:88`. Old mobile builds send the preview request `{...debounced, page: 1, pageSize: 1}` on every
debounced keystroke (`apps/mobile/src/app/search/filters.tsx:28-29`) and the unfiltered facet request
(`filters.tsx:28`); old web and Discover/editor infinite queries also request page 1
(`apps/web/src/catalog/catalog.api.ts` `useInfiniteProducts`, `CatalogSheet.tsx:61-67`). With the spec's default every one of
these would silently compute the new disjunctive block they cannot read. The rule "an old client's cost and payload must not
change" is the real compatibility test, and the spec fails it.

Fix: make counts opt-in. Default (param absent) = exactly today's behaviour: legacy `facets` arrays, no `facetCounts`.
Suggested name: `include=facetCounts` (or `facetCounts=1`); avoid reusing the word `facets` for a query param whose
sibling response field `facets` means something else. New clients ask explicitly: sidebar/sheet yes; Discover, editor
sheet, infinite page>1, count-only previews no. Also state what the legacy `facets` field contains when counts are
requested (recommend: still present, derived from `fail = 0` rows in the same pass, so one scan serves both) and that
the OpenAPI response schema keeps `facets` required (`ProductPageResponse.facets`,
`apps/api/src/catalog/dto/product.response.ts:66`); an "omit when none" variant would break the generated type for
mobile. The count-only live preview needs a way to skip legacy facets too (it only needs `total`): add a `pageSize=1`
fast path or `include=none`, and say that legacy `facets` is `{[],[],[],[]}` there (keeps the required field valid).

### F3 [HIGH] 6: the shared module has no importable home for web
`CV2-11-catalogue-filters.md:112`. The spec puts the pure codec in `packages/api-client/src/catalog-filters.ts`. Web does not
depend on `@keyif/api-client` (`apps/web/package.json` lists only `@keyif/scene-engine`, `@keyif/scene-schema`; web defines
its own types in `catalog.api.ts`); mobile and the API do not share it either (API depends on `catalog-manifest`, `jobs`,
`scene-engine`, `scene-schema`). `api-client` also ships `openapi-fetch` and the generated `schema.d.ts` and is rebuilt by
`pnpm generate`/`check` (diff-gated), so a hand-written module in it couples a pure codec to codegen churn, and it needs a
`dist` build before web can typecheck.
Fix: new zero-dependency package `packages/catalog-filters` (same tsup shape as `scene-engine`), consumed by web, mobile
and the API. The API needs it too: the group-slug enums, list caps (<= 20 values, <= 64 chars), the colour/material group
dictionary and the size/price limits must be one definition validated by `ProductQueryDto` (`@IsIn(GROUP_SLUGS,{each:true})`,
`@ArrayMaxSize(20)`, `@MaxLength(64,{each:true})`), otherwise 11a/11c define limits three times, which is exactly the
drift 2. Principles warns about. Add the package to 11a explicitly (workspace dependency edits in web/mobile/api, CI build
order).

### F4 [HIGH] 6/5.4: URL `colour` changes meaning (token -> group); breaks existing links and makes 11d-before-11c unsafe
`CV2-11-catalogue-filters.md:113`, `:176`. Today `?colour=gri` is an exact token (web `fromSearchParams`
`catalog.api.ts:184`, mobile `searchState.ts:31`, 05v roundtrip tests `CV2-05v-product-variants.md:456`). The spec's URL list
defines `colour` as group slugs, while the API keeps `colour` as a token and adds `colourGroup`. Consequences:
1. Shared/bookmarked links and old app deep links with token values change result sets silently when 11c lands.
2. "11d can ship before 11c using raw tokens behind the same component" means the same URL param would first carry tokens
   and later groups. A URL written by the interim build means something else after 11c.
Fix: give groups their own URL names from day one (`colourGroup`, `materialGroup`, mirroring the API) and keep
`colour`/`material` as legacy token params that the codec still parses and serialises untouched. Or: make group slugs the
ASCII-folded Turkish word (`beyaz`, `siyah`, `gri`, `bej`, `kahverengi`, ...) so the common legacy tokens are a subset of
the group semantics, and have the parser route a value that is not a known group slug to the token param. Pick one and write
it down. Same for `material`. Also keep reading the legacy web URL param `allowsAnchor` (it is parsed today,
`catalog.api.ts:193`) as an alias of the new `placement` (the spec renames it without mentioning back-compat).

### F5 [HIGH] 5.4: lookup table is the wrong source of truth; data migration is unspecified
`CV2-11-catalogue-filters.md:106-109`.
- The seed file the spec depends on does not exist: `packages/catalog-manifest/data/colour-dictionary-tr.json` is only planned
  (05v-5; `ls packages/catalog-manifest/data` shows no such file). 11c must be self-contained: it owns a
  `colour-groups` / `material-groups` dictionary derived from the real distinct tokens (read-only
  `SELECT DISTINCT unnest(colours)` on `keyif_catalog`, plus the 05f/05v seed vocabulary), not wait for 05v-5. 05v-5 then
  has a CI test "every `canonicalFacetToken` maps to a group" (not just a coverage report).
- "Dictionary changes apply immediately" is false as designed: the table is seeded by a migration or SQL, so a change is a
  deploy anyway. A table adds a second source of truth (JSON in the repo vs rows) with no admin editor to justify it.
- Option B (recommended): keep the dictionary in the shared package (F3), validated at boot; the API passes the mapping to
  SQL as a derived table, `JOIN unnest($1::text[], $2::text[]) AS t(token_folded, group_slug)` (a few hundred rows, bound
  parameters, no migration, no seed order problem, no rollback story). The `EXISTS` filter and the facet join use the same
  derived table. A table remains the right choice only if an admin editor is wanted later; then add it and load from JSON.
- Folding: the spec's `tr_fold(lower(token))` double-lowers; `tr_fold` already lowercases after the Turkish translate
  (`20260910150000_search_and_geo/migration.sql:11-19`). Lowercasing first can mis-handle `İ` depending on the DB locale.
  Use `tr_fold(token)` only.
- Decision 2 (binding) removes the "wood tones" colour group, but 5.4 still lists 12 colour groups including it and 13.2
  asks the question. Amend 5.4 to 11 groups, and decide where the wood-like colour tokens that exist today (`meşe`,
  `açık meşe`, `bal meşe`, `doğal meşe`, `doğal ahşap`, `ceviz`) go: recommend `kahverengi` (brown) or `bej` by rule, otherwise
  those products silently drop out of the colour filter. Same for decision of what "other" means: an explicit mapping of
  catch-all words, or unmapped tokens? Principle "never invented" says the latter, so "other" cannot be a group; show no
  "other" colour group and no catch-all for colour, keep "other" for material only when it maps real tokens.
- Principle 1 (offer a filter only if the data is complete) is not demonstrated for the 7,500 import: nothing in the repo shows
  that ABO rows carry `colours`/`materials` at all (05v-5: "unknown colours produce no Product.colours entry",
  `CV2-05v-product-variants.md:454`). Add a hard gate to 11c: measured coverage (share of active products with >= 1 mapped
  token) on the real import; below a stated threshold (e.g. 90 percent) the colour/material sections ship hidden behind a
  flag. Today's local data: 29 colour tokens, 34 material tokens, 100 percent of seed rows presumably, unverified.
- Token with a comma: `toArray` splits on commas (`product-query.dto.ts:11-17`), so a token containing one is unreachable.
  The importer/vendor form should reject commas in tokens; note it.

### F6 [HIGH] Decisions add work that the part split does not schedule
`CV2-11-catalogue-filters.md:190-198` vs `:168-176`. Decision 1 adds an admin-only source (ABO/studio/SAM3D) filter on the
admin product list; no part 11a-11h covers it (`catalog_source_products.source` lives off `products`; the admin list is
`apps/api/src/admin/admin-products.controller.ts`). Decision 5 (hide bundles while a size bound is active) is in 5.1 but
needs an API test and an explicit `NOT p.is_bundle` clause. Add **CV2-11i admin source filter** (independent, can run any
time after 11a; join `catalog_source_products` by `product_id`, index on `(source)` only if measured).

### F7 [HIGH] 11d and 11e depend on 11b but the ordering does not say so; counts for the sheet draft are mismatched
`CV2-11-catalogue-filters.md:125`, `:176`.
- 7.2 says the sheet's live count is a `facets=none&pageSize=1` request. But the sheet shows per-option counts and disabled
  options (7.3), which must follow the *draft*, not the committed URL state; `facets=none` returns no counts, so the counts
  would be stale until Apply. The draft request must be "counts + pageSize=1" (opt-in, F2). Budget it: one disjunctive pass
  per debounced draft change.
- Order: 11d can only be fully built after 11b (counts) and 11c (groups). The spec lets 11d ship earlier "with raw tokens"; if
  so, UI sections that need counts must be feature-hidden until 11b, and F4 must be settled first. Recommend order
  11a -> 11b -> 11c -> 11d, with 11e/11f parallel after 11d; the 11c/11d "parallel" claim only holds if F4 is resolved.
- 11a "Fixes NaN/400 parsing in web and mobile wrappers" requires the wrappers to be rewritten in 11a; but 11a is declared "No
  UI change". It is a behaviour change on the existing pages; acceptable, but list the web/mobile files and tests in 11a.

### F8 [MEDIUM] 5.1/5.2 API shape details
1. `category` and `vendor` as `string[]` change the generated OpenAPI query types (`string` -> `string[]`), which breaks
   TypeScript in mobile's `ProductFilters.category?: string` and every `client.GET` call site after `pnpm generate` even
   though runtime is compatible. Keep them documented as `type: String` "comma-separated slugs" and split server side
   (like `colour`, which is already documented "Comma-separated or repeated").
2. Validation: DTO today has no array caps (`product-query.dto.ts:11-17`); add `@ArrayMaxSize(20)` and
   `@MaxLength(64,{each:true})` to every list param including the legacy `colour/material/style`, and `@Max(1000)` to the
   new numeric params (the spec says `@Min(0)` for all numbers: size must be `@Min(1)`; `priceMin/priceMax` also need `@Max`
   to avoid `numeric` overflow, `p.price` is `Decimal(12,2)` and a bound of `1e40` would error as a 500, not a 400).
3. `forbidNonWhitelisted` means a new web/mobile build talking to a not-yet-deployed API gets 400 on every new param. Say
   that deploy order is API first (already the process) and that the e2e/regression suite covers "old query shapes".
4. `roomType` is kept single but listed as a facet with counts and it is a *category-set* filter, not a product column:
   `roomType` counts must roll up through the effective room-type sets already computed in `categories.controller.ts`
   (group by `category_id`, roll up in code, 13 rows) rather than 13 recursive CTEs. Validate with an e2e: count of a room type
   equals the `total` after selecting it.
5. Size comparison in metres: `width <= x/100` is exact only if both sides come from the same arithmetic. Dimensions are
   `Float` from meshes/inches (ABO import); `1.15` and `115/100` agree, `1.1500000000000001` does not. Compare
   `p.width <= (${x}::float8 + 0.5) / 100` (0.5 cm tolerance) and say so, or `round(p.width*100)::int <= x`.
6. `has3d` facet `{yes,no}` and the "hidden when no product lacks a model" rule need the facet to be computed ignoring the
   `has3d` condition (it is also a filter); covered by F1 but list it explicitly.
7. Placement semantics: the spec cites 199/66/26/16 (these are `anchorType` of the product's own anchor, verified:
   `anchorType=FLOOR` 199, `WALL` 66, `SURFACE` 26, `CEILING` 16) but the proposed Placement filter uses the effective
   `allowsAnchor` set (live: FLOOR 209, WALL 83, SURFACE 35, CEILING 20; `mountable` 19). Options overlap, so the counts do
   not sum to `total`, and "Wall" returns 17 more products than the user may expect. State this and label the options
   "can be placed on ..." (or keep "Floor / Wall" copy but document the overlap). Single-choice facets (placement, roomType,
   city) must be computed disjunctively too (F9).
8. `facetCounts.vendor` "top 50, searchable client-side" truncates before the search; either return all vendors with
   count > 0 (small today: 4 import vendors) up to a cap and say the cap, or add server-side `vendorQ`.
9. Category counts must only list tree-visible categories (A12 HIDDEN categories keep their products searchable,
   `schema.prisma:388-390`); compute `GROUP BY category_id` once and roll up with the cached tree in code, as
   `CategoriesController.tree` already does (`categories.controller.ts:31-45`). Do not use recursive SQL per option.
   "first-level + current branch children" is undefined when several branches are selected; define it (the union of the
   selected nodes' children).
10. The `facets` legacy field is "marked deprecated" with no removal condition. Add one (e.g. removed after the minimum
    supported mobile build no longer reads it; mobile `filters.tsx:30,37-38` reads it today) and keep it until then.
11. Add `facetCounts` and every new param to `ProductPageResponse` / `ProductQueryDto` `@ApiProperty` so `openapi.json` and
    `schema.d.ts` regenerate (`api-client` `check` script is diff-gated); `object-boundaries.spec.ts:54` ("same explicit
    OBJECT predicate in listing ids, total and facets") must be extended to the new facet statement so a facet can never
    count SURFACE rows or taken-down products.

### F9 [MEDIUM] 5.2/7.3: "all other facets use the full filtered set" is wrong for single-choice facets and ranges
`CV2-11-catalogue-filters.md:101`. If `placement=WALL` is selected and its siblings are computed over the filtered set, FLOOR
shows 0 and (per 7.3) is disabled, so the user cannot switch without "Any". The same applies to `roomType`, `city`, the price
`min/max` and size `max*` ranges (their placeholders would collapse to the user's own bounds). Rule: every facet that has a
control ignores its own condition (the F1 bitmask does this uniformly). Ranges ("price: {min,max}", "size") are computed from
rows with `fail IN (0, bit(price|size))` and returned as the *attainable* min/max, not the filtered one.

### F10 [MEDIUM] 10: performance claims are plausible; add the real risks
- At 7.5k rows the budget (p95 < 150 ms, `facets=none` < 60 ms) is realistic: sequential scan of `products` joined to
  `vendor_profiles` (a few hundred rows, hash join) with `PUBLIC_WHERE`, `unnest` of ~3-token arrays (~22k tuples per
  array column), plus hash join to a few hundred lookup rows: low tens of ms for the whole disjunctive block in the F1 shape.
  The current block is worse than the spec says only in the `store_locations` multiplier; the spec is right that no
  index is justified (price/size/array columns have no useful B-tree/GIN for a 7.5k scan, and none of the new group
  predicates can use a GIN on raw `colours`).
- The dominant cost after the fix is not the facet statement but `cardsByIds` hydration (Prisma `findMany` with images,
  vendor, category, placement rule: several queries, `products.service.ts:157+`), unchanged by this work. Measure it
  separately in the benchmark.
- Correlated subplans per row: `allowsAnchorSql`/`mountableSql` (`placement.ts:24-37`) run an `EXISTS` against
  `category_placement_rules` for each candidate row and each facet that references placement; in the F1 shape they run once per
  row in `base` (7.5k probes of a PK-sized table), which is fine, but they would be 5x worse in the per-facet-CTE shape.
  Also `has3d` EXISTS on `assets_3d` (needs `assets_3d(product_id)` index; check it exists before relying on it).
  City: the `EXISTS (... tr_fold(sl.city) = tr_fold($)))` runs per product row today; precompute per vendor (a few hundred)
  in the new statement.
- Family collapse (05v-2) adds `DISTINCT ON (gid)` + `count(DISTINCT gid)`: sorts of up to 7.5k rows, still ms.
- The Redis 60 s cache for the empty-filter block is optional and agreed; key it by `include` flags and invalidate by TTL
  only.
- Rate limit: `120/min` per client (`products.controller.ts:25`) and a 300 ms preview debounce allow ~200 req/min in a burst,
  and the web sidebar now fires one request per change. Add AbortController / react-query cancel for superseded requests,
  and consider a separate lower bucket for `include=facetCounts` rather than raising the shared limit; carrier NAT shares
  the per-IP bucket across many phones, which is why "sufficient" should be re-measured on the e2e with 5 parallel users.
- Benchmark script: require the 50-request run to include (a) empty filter, (b) every facet selected, (c) `q` with 3
  filters, (d) post-05v collapse; record `EXPLAIN (ANALYZE, BUFFERS)` of the facet statement, not only the id query.

### F11 [MEDIUM] 6: URL state model decisions
1. Pushing a history entry for every chip toggle contradicts what the team just did in the working tree:
   `MapPage.tsx` (uncommitted) switched to `replace` "so Back leaves the map for the catalogue instead of stepping through
   every filter" (from the PR #27 A8 manual test). With 6 toggles the user needs 6 Backs to leave search. Recommend: `push`
   only for the first filter change after entering `/search` from elsewhere, `sort` and "clear all" (so Back returns to the
   previous page or the unfiltered state), `replace` for subsequent toggles and typing. Alternatively keep push but document
   the owner decision; the spec treats it as settled.
2. Category multi-select with "picking a parent includes descendants" needs canonicalisation rules: selecting parent + child
   collapses to the parent; deselecting a child of a selected parent is either disabled or expands the parent to remaining
   siblings. Put the rule in the shared package with unit tests; the legacy single `category` slug stays valid.
3. Sorting list values makes the order stable but also reorders user-visible chips; chips should render in canonical order,
   which is fine, state it.
4. "Deep links and web links are interchangeable" (`:117`) is only true for the param vocabulary: web is `/search?...`, mobile is
   `/search/results?...` plus app-link configuration. Say "same parameter vocabulary", and treat universal links as a
   separate item if wanted.
5. `SearchBar` rule (decision 4): the bar is rendered on every page including `/search` (`SearchPage.tsx:82`). Make the
   preserving behaviour a pure function in the codec (`keepOnSearch(currentParams, q)`), drop `page`, keep `sort` unless it is
   `relevance`/`popular` with changed `q`, and unit-test it. Mobile `search/index.tsx` submits `{q}` only
   (line 18) and drops all filters by construction: align with decision 4 or document the difference.
6. Discover moving to the URL: the page uses `useInfiniteProducts` and `HomeModules`; verify scroll restoration and that
   `HomeModules` hide logic (`!category && !mountable`) reads from the URL state. Pass `include` nothing (F2).

### F12 [MEDIUM] 8: editor sheet interaction, locks and shared components
1. Locks are applied in `where` for every query, so counts do honour `has3d` and replace-mode `allowsAnchor`. But two
   replace-mode exclusions are client-side only: `items.filter(p => p.id !== currentProductId && (mode !== 'replace' ||
   !p.isBundle))` (`CatalogSheet.tsx:~100`). Server `total` and any option count therefore include the bundle and the
   current product, contradicting "counts never offer options the locks already exclude" (`:138`). Add server params
   (`excludeBundles=true`, `excludeProductId`) to 11a, or accept and document the +/-1 mismatch (not acceptable for "0 means
   disabled").
2. `has3d` semantic: the API counts a bundle as 3D-placeable (`products.service.ts:99-105`) and the sheet filters bundles out of
   replace mode only. Document so that the lock chip text does not promise "3D models only".
3. Sheet locks are *params*, not chips in the shared codec; `activeChips` must distinguish `locked` (non-removable) from
   user filters, and `clear all` must keep locks (the spec says so for `q`/`sort`; add locks).
4. 11f says "touches `CatalogSheet.tsx` only". It will also need the section components built in 11d. Specify a shared web
   component layer (`components/catalog/filters/{SizeSection,PriceSection,ColourSection,VendorSection,...}`) configurable by
   `sections` and `locks`; 11d builds them for the sidebar, 11f reuses them. Otherwise a third implementation appears.
5. The A6/A8 WIP removes the "Dekorasyon" rail tool and the `title` prop (`EditorPage.tsx`, `ToolRail.tsx` diffs); the
   spec's description of the rail `branch` shortcut (`:135`) will be stale once that merges. Re-verify 8 after that commit;
   the sheet then opens at the catalogue root, which raises the value of the category filter in the sheet. Should the
   sheet get a category filter beyond the existing chip row? The owner's A8 note ("filtering would make it better") suggests
   yes; the Decisions list (size, price, colour, vendor, mountable) omits it. Confirm the chip row is the answer.
6. Replace mode could prefill the size bound from the replaced item's footprint (a natural "fits where the old one was");
   keep as a follow-up item, not v1.
7. Mobile uses the web editor in a WebView, so one implementation: correct.

### F13 [MEDIUM] 9: interaction with CV2-05v (families), where 05v-2 is not yet implemented
- 05v-2 refactors the same `list()` (adds `matched/reps` collapse, `matches` swatch flags computed from "the entire current
  request predicate", `CV2-05v-product-variants.md:187-203`). 11a/11b rewrite the same function and `where`. Two parts
  rewriting `list()` in parallel will conflict; sequence 05v-2 first (it is on the critical path of 05f/05v anyway) or have
  11b build the F1 `base` CTE with the family join as a documented seam (a `groupKeySql` that is `p.id` until 05v-2).
- 05v says `facets` stay "computed over matched members (unchanged query)" and `total = count(DISTINCT coalesce(family_id,id))`;
  11 changes counts to families. Consistent, but the legacy `facets` token arrays must stay over members (they are strings),
  while `facetCounts` are over families; say so.
- `matches` swatch flags must use the exact same `where` including the new size/vendor/group predicates; add a test in 11g
  that a request with `colourGroup=gri&maxWidthCm=120` marks nonmatching siblings `matches=false`.
- A family counts under option O if any member satisfying every other facet has O. That equals "cards a click would show"
  because the representative is chosen among matching members; keep the acceptance test "count == total after click" for
  families (spec has it in 11g, ok).
- Price/size shown on the card is that of the representative member (spec 9); the facet price range must use the same
  members. Fine.
- 05v-5 owns `Product.colours` canonical tokens for family members; F5's CI test (every `canonicalFacetToken` maps to a group)
  is the dependency edge that makes the two specs safe together.
- Stretchable products (z8tj1hpgxy, nominal size at default stretch) and bundles: the size filter matches nominal
  dimensions only; document in the UI helper text, and test bundles excluded.

### F14 [MEDIUM] 11: i18n details
1. 5.4 says group labels "come from the dictionary (TR + EN)" while 11 says keys `colour.group.*`/`material.group.*` live
   in `tr.json`/`en.json` and mobile locales. Pick one: slugs + hex in the shared package, labels in the four locale files
   keyed by slug, with a CI test that every slug has a label in all four files (web tr/en, mobile tr/en). That keeps the
   package free of display text and lets TR remain the source of truth.
2. Mobile has its own locale tree with a `mobile.*` namespace (`apps/mobile/src/i18n/locales/tr.json`) and the `roomType` map
   is already present in both web (`tr.json:4253`) and mobile (`tr.json:2`): reuse, do not duplicate.
3. Chip labels such as "En fazla 180 cm genişlik" need an interpolated key with unit and axis; avoid concatenating strings.
   The spec's `Intl.NumberFormat` rule applies to prices and to the count in the sheet footer.
4. Existing `search.sorts.relevance` is "İlgi"; with `popular` add the key and decide whether "relevance" is shown at all
   without `q` (the mobile sort screen already hides it, `sort.tsx:12`). Mobile's selected-sort default is `newest`
   (`sort.tsx:14`) while the API returns popularity: confirmed bug; fix via `popular` as default label.
5. Group labels in TR need folding-safe search if a "search within filters" box is added; out of scope but note.

### F15 [MEDIUM] 11: accessibility
1. "`<form role="search">`-adjacent landmark" (`:160`) is not a defined pattern. Use `<aside aria-label="Filtreler">`
   containing a `<form>`; `role="search"` belongs to the query form (the `SearchBar`).
2. The multi-select category "tree" should be nested checkbox groups (or a drill-down with breadcrumb, as the sheet chip row
   already does), not `role="tree"`, which demands full arrow-key semantics. State it.
3. Immediate apply (desktop) changes the grid under the user: keep focus on the control, announce
   "N sonuç" in a polite live region debounced to the final state, and do not move focus or scroll on result updates.
   Existing `SearchPage.tsx:155` already has a count node; make it a live region (`role="status"`).
4. Number inputs: "refuse values < 1 or > 1000" (`:131`) is silent rejection. Validate on blur, show an error with
   `aria-describedby`, keep the typed value, do not push to the URL until valid. Use `inputmode="numeric"` and `type="text"`
   or `type="number"` with explicit min/max and an associated unit label ("cm").
5. The editor `Sheet` (`editor/sheets/Sheet.tsx:20-60`) moves focus in and returns it to the opener but has no focus trap and no
   Esc handler of its own; spec 11 says "sheet traps focus and closes on Esc" and 7.2 says "reuse the editor Sheet
   pattern". Either add the trap/Esc to a new shared bottom-sheet component or correct the claim. The current search panel
   (`SearchPage.tsx:57-74`) has Esc but no trap either.
6. Disabled (count 0) options: `aria-disabled="true"` keeps them focusable and announces "0 results"; ensure the label
   includes the count as text, not `title`. For radio-type facets (placement, roomType) an `aria-disabled` radio that remains
   clickable is confusing; with F9's disjunctive rule single-choice options are rarely 0.
7. Mobile: `accessibilityRole` per control, plus `accessibilityState={{ selected, disabled }}` and an
   `accessibilityLabel` that includes the count; the Switch for 3D already has a label (`filters.tsx:39`).
8. Reduced motion for the sheet animation, 44 px targets (already stated), contrast per tokens; add colour-swatch contrast
   check (3:1 for the ring against both `bg-ink-50` and dark tokens).

### F16 [LOW] Wrong or drifted file:line references
| Spec cites | Actual | Note |
|---|---|---|
| `apps/mobile/src/app/search/results.tsx:78,85` (filter count, "clear" in empty state) | file has 53 lines; filter button `:44`, `clear` `:37`, empty state `:46` | cite wrong |
| `apps/mobile/src/app/search/sort.tsx:106-108` (default labelled "newest") | file has 16 lines; `:12` hides `relevance`, `:14` default selected = `newest` | cite wrong |
| `products.service.ts` facets `:127-152`, cross join `:140-148` | query `:133-147`, join `:141-146`, `Promise.all` `:127-148` | off by ~3 |
| `schema.prisma` `brand` `:572` | `:573` | off by one |
| `SearchPage.tsx:76` facets read | `:76` correct; `:42-52` activeFilterCount is the "count only in the chip" logic | ok |
| "Most root categories carry almost all 13 room types" (`:30`) | live: 5 of 17 roots carry >= 11 (`depolama` 11, `aydinlatma`/`dekorasyon`/`iklimlendirme`/`yapi-elemanlari` 13); others carry 1-7 | overstated; roomType is a moderately useful filter at root |
| `Placement: 199 FLOOR, 66 WALL, 26 SURFACE, 16 CEILING` (`:28`) | these are `anchorType`; the filter uses effective anchors (209/83/35/20) | see F8.7 |
Everything else spot-checked (web `catalog.api.ts:169-198`, `SearchPage.tsx:33-39,163,171,186-309`, `SearchBar.tsx:66-72`,
`DiscoverPage.tsx:24-26,87-110`, `MapPage.tsx:20-24`, `CatalogSheet.tsx:40-46,63-65`, mobile `filters.tsx:24-40`,
`searchState.ts:8-44`, migrations/indexes, `products.controller.ts:25`) matches. Remember the editor files are in flux (F12.5).

### F17 [LOW] Part split 11a-11h
Proposed split is right-sized except as noted. Concrete amendments:
1. **11a**: add the new package (F3), list caps/validation (F8.2), `include=facetCounts` opt-in param and `sort=popular`
   (F2), `excludeBundles`/`excludeProductId` (F12.1), wrapper rewrites for web+mobile (F7.3), OpenAPI regen (+ check script).
2. **11b**: the F1 single-pass statement; extend `object-boundaries.spec.ts` and `products-list-order.spec.ts`; benchmark
   script and `CV2-11-validation.md` (F10). Sequence relative to 05v-2 (F13).
3. **11c**: self-contained dictionary, coverage gate and CI cross-check with 05v-5 (F5); decide the table-vs-derived-table
   question first.
4. **11d** requires 11a-11c done (or counts/groups feature-hidden); owns the shared section components (F12.4), Discover URL
   move, SearchBar rule, a11y (F15).
5. **11e** mobile: draft-driven counts (F7), restyle as sheet, shared codec; keep `/search/filters` route working for old
   deep links.
6. **11f** after 11d: sheet subset with locks; re-verify against the A6/A8 changes (F12.5).
7. **11g** families (after 05v-2); **11h** indexes only if measured (agreed); **11i** (new) admin source filter (F6).
Order stays 11a -> 11b -> 11c -> 11d -> (11e ‖ 11f) -> 11g, with 11i independent.

## Required spec changes before implementation (checklist)
1. Rewrite 5.3 as a single-pass bitmask statement; make all controlled facets disjunctive including single-choice and ranges (F1, F9).
2. Make facet counts opt-in; define legacy `facets` behaviour and the count-only fast path (F2).
3. Create `packages/catalog-filters` (zero-dep) shared by web, mobile and API; move caps and group enums there (F3).
4. Give groups their own URL/API names or define the legacy-token fallback; keep `allowsAnchor` as an alias (F4).
5. Replace the lookup table with a repo-owned dictionary passed as a derived table (or justify the table); make 11c independent
   of 05v-5; amend 5.4 to 11 colour groups per Decision 2; add the coverage gate and CI cross-check (F5).
6. Add 11i (admin source filter) and fix the part dependencies/order (F6, F7, F17).
7. Resolve the history push/replace policy against the MapPage WIP (F11.1) and the category canonicalisation (F11.2).
8. Add server exclusions for replace mode, or relax the "counts honour locks" promise (F12.1).
9. Fix the two wrong mobile references and the placement figures (F16).
10. State the 05v-2 sequencing and the `matches`-flag test (F13).

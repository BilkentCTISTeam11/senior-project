# M1-02 — Search: entry with history, results, filter and sort sheets, state kept on back

Status: done (M1-02 commit)

Branch `feature/mobile-m1`. SRS: FR-CAT-04/05/06/14, FR-REC-08 (history/recently viewed — local for now),
NFR-USE-07/08. Wireframes (Figma `FMctAMA9lFsTpxxYcjwdst`): `134:637` search entry + history, `6:73` results,
`41:618` filters, `41:696` sorting.

## Today (verified — read these first)

- M1-01 (commit c0ee6c4): `src/catalog/` (`useCategories`, `useProductsInfinite(filters)`, `formatPrice`,
  `ProductCard`, favorites), `src/app/search.tsx` placeholder, Discover search field navigates to `/search`,
  `src/app/product/[slug].tsx` placeholder, web e2e harness `apps/mobile/e2e/web`, Maestro flows.
- API `GET /api/v1/products` query: `q, category (slug), priceMin, priceMax, colour[], material[], style[], vendor,
  city, has3d, sort (relevance|price_asc|price_desc|newest), page, pageSize` → `{items, page, pageSize, total,
  facets{colours, materials, styles, cities}}` (facets are value/count lists — check the generated types).
  Turkish-tolerant full-text search is server-side.
- Web reference: `apps/web/src/pages/SearchPage.tsx` (filter draft → Apply, facet chips, sort options, URL state),
  `components/catalog/SearchBar.tsx` (history in localStorage `keyif.searchHistory`, max 8).
- i18n groups `search`, `catalog` already copied from web (reuse keys; add `mobile.*` only for new strings).

## What to build

1. **Search entry** `src/app/search/index.tsx` (move the placeholder): autofocused search field with clear button
   and a camera slot **absent** (visual search is M7 — NFR-USE-08); recent searches (AsyncStorage
   `keyif.searchHistory`, max 8, newest first, per-item remove "×" and "Clear all"); "Recently viewed" horizontal
   strip of product cards (AsyncStorage `keyif.recentlyViewed`, max 12 product summaries, recorded when a product
   page opens — export `recordRecentlyViewed(card)` for M1-03; seed it from the placeholder product page now).
   Submitting (keyboard search / Enter) saves the term and opens results.
2. **Results** `src/app/search/results.tsx`: filters live in the route params (so back/forward and deep links keep
   them — FR-CAT-14); header = search field showing the query (tap → back to entry with the term), a row with
   "Filters (n)" and "Sort" buttons and the total count; 2-column infinite grid reusing ProductCard; empty state
   with a "Clear filters" action; restores scroll position when returning from a product page (keep the screen
   mounted in the stack — verify).
3. **Filters sheet** `src/app/search/filters.tsx` as a modal/bottom sheet (Expo Router `presentation: 'modal'` or
   `formSheet`): category (single, from `useCategories` tree — top level + children), price min/max (numeric
   fields, TL), city (single), colour/material/style (multi) from the current `facets`, "3D only" switch. Edits go to a
   draft; "Apply (n results)" shows a live count (debounced `pageSize=1` query) and applies; "Reset" clears.
4. **Sort sheet** `src/app/search/sort.tsx`: relevance / price ascending / price descending / newest (radio list);
   relevance only when `q` is set (hide it otherwise, like web). Review-score sort does not exist (FR-REC-10).
5. Discover category chip long-press is not needed; but tapping a category chip on Discover keeps working as today.
6. Tests: jest for history store (dedupe, max 8, remove, clear), recently viewed (dedupe by id, max 12), params ↔
   filters (de)serialisation round-trip; web e2e `search.spec.ts` (history add/remove; Turkish-tolerant query
   "kirmizi"→ results like web's e2e; filters apply + count; sort changes order; open product and back keeps filters
   and scroll); Maestro `search.yaml` (type a query, apply a filter, open a product, back).

## Verify

`pnpm test`; `npx eslint apps/mobile --max-warnings 0`; mobile typecheck; `expo export --platform ios|web`;
`pnpm --filter @keyif/mobile test:e2e:web`; the Maestro flow on the booted iOS simulator. Do not restart servers in
tmux window `keyif:servers`. Do not commit. Report files, test output and what to check by hand.

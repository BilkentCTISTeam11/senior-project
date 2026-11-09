# MAP-01 — Store finder: map page redesign, context-aware entry, visible entry points

Owner feedback (Ulaş, 2026-11-08, after PR #91 went live):
1. On the map page you cannot get back (no in-page Back; only the browser button).
2. The chips above the map mean nothing: cities and product categories are mixed in one unlabeled row.
3. Filtering is needed for location (all of Türkiye / only Ankara / only this store) and products.
4. Opening the map from a product must show only that vendor's stores; opening it from the general
   "store locations" entry must show all stores; filters can narrow to one city or one store.
5. The store-map entry button is in a bad, hard-to-see place.
Reference pattern: the store locators of large Turkish/global marketplaces (labelled filter controls,
store list next to the map, clear "showing X" context). Build our own UI with the existing design system
— do not copy any site's visuals or text.

## Current state (verified on main 6e0b005e)
- Web `apps/web/src/pages/MapPage.tsx` (`/map`): URL params `city`, `category`, `vendor`; one ChipRow mixing
  "Tümü", every city and every root category; floating card for the selected marker. No Back control.
  Filter changes use `setParams(..., { replace: true })` (keep this: e2e `apps/web/e2e/map-navigation.spec.ts`).
- Entry points: Discover chip at the END of the category ChipRow (`DiscoverPage.tsx` ~L126, easy to miss);
  ProductPage vendor card small pin icon → `/map?vendor=<slug>`; VendorPage link → `/map?vendor=<slug>`.
- API `GET /api/v1/map/locations?city&category&vendor` → `MapLocationResponse[]`
  `{ id, name, address, city, district, latitude, longitude, vendor: { slug, companyName, productCount, ... } }`.
  No API change is needed for this task: derive cities / vendors / counts on the client from the unfiltered list.
- Shared base map: `apps/web/src/geo/mapStyle.ts` (OpenFreeMap fallback + worker fix). Keep using it.
- Mobile `apps/mobile/src/app/map.tsx` (native) and `map.web.tsx` (Expo web): AppBar with back already,
  two ChipRows (cities, vendors), param `location` focuses one store.

## Architect review (2026-11-09) — binding corrections
Split into **MAP-01a** (sections A + D: Back, title, entry points) and **MAP-01b** (sections B + C: filters and
store list). Implement 01a first; 01b follows in a separate dispatch. Corrections that override the text below:
1. Back: do NOT use `location.key`. Reuse `apps/web/src/components/ui/PageHeader.tsx` logic
   (`window.history.state.idx > 0` → `navigate(-1)`, else `navigate(fallback, { replace: true })`); extend
   PageHeader (subtitle, text back label) or extract its logic into a hook. Test like `PageHeader.test.tsx`.
2. VendorPage has a per-store "Haritada göster" link (`map.showOnMap`): keep it per store and point it to
   `/map?vendor=<slug>&location=<storeId>`.
3. No AppLayout test exists; add a small one only for the new header link if practical.
4. Categories cannot be derived from `/map/locations` (no category data): keep `useCategoryTree`, no counts.
5. `t('map.title')` is also used by the Discover chip, ProductPage pin aria-label and the e2e heading: update all.
6. Turkish suffixes: never build "Ankara'da" with a fixed suffix; use neutral forms ("Ankara · 3 mağaza",
   "Tüm Türkiye · 12 mağaza").
7. Caching: `useAvailableCities` already fetches unfiltered `/map/locations`. Make ONE shared hook for the
   unfiltered list and derive cities via `select`; add `placeholderData: keepPreviousData` to filtered queries.
   Preferred: filter city / vendor / location on the client from the full list; hit the server only when a
   category is set.
8. Markers: selection must not rebuild markers or refit bounds. Keep `Map<id, HTMLElement>`, toggle classes for
   highlighted/dimmed; marker handlers via functional `setParams(prev => …)` or a handlers ref (see
   `vendor/components/LocationMap.tsx`). Deep link with `location` → centre on that store instead of fitBounds;
   a filter change that removes the selected store clears `location`. Do not reorder the list on click (only on
   deep link).
9. Label the vendor filter **"Satıcı"** (not "Mağaza"; "mağaza" = one store).
10. Cities: dedupe case-insensitively, sort with `'tr'` (reuse `cityWithStores` matching).
11. `{n} ürün` is the vendor total — label it as the vendor's ("Satıcının {n} ürünü") or drop it from store rows.
12. `locationForCity` on ProductPage: pass only stores with coordinates.
13. Height: page uses `h-[calc(100dvh-8.5rem)]` (mobile header + bottom tabs); new rows come out of it; respect `pb-24`.
14. Add a WebGL failure state like `LocationMap`'s `failed`.
15. MapPage tests: `vi.mock('maplibre-gl')`, `vi.mock('../geo/mapStyle')`. DiscoverPage.test mocks whole
    `catalog.api` / `geo/location.api` — extend those mocks for any new hook. e2e checks heading
    "Satıcı konumları", map "Oturma" and "Tümü" chips — update.
16. Reuse: no Popover exists. For 01b either use the native `Select` (`components/ui/Field.tsx`) or extract one
    `components/ui/Popover` from the `LocationPicker` / `SearchBar` pattern. Cut the "Liste / Harita" toggle and the
    "📍 konumun" first option.

## Scope of MAP-01 (web only; mobile is MAP-02)

### A. Header row with Back + context
- A Back button (icon + "Geri") at the top-left of the page. Behaviour: if the user arrived from inside the
  app (react-router `location.key !== 'default'`), `navigate(-1)`; otherwise navigate to `/`.
  Filter changes keep `replace: true`, so one Back always leaves the map.
- Title reflects the context (h1):
  - no vendor filter → "Mağazalar" (en "Stores")
  - vendor filter → "{companyName} mağazaları" (en "{companyName} stores")
- Subtitle: result count, e.g. "Ankara'da 3 mağaza" / "Tüm Türkiye'de 12 mağaza".

### B. Labelled filter controls (replace the mixed chip row)
Three dropdown-style controls in one row (wrap on narrow screens), each a button showing label + current value,
opening a popover list (keyboard accessible, Escape closes, outside click closes):
1. **Konum** — "Tüm Türkiye" (default) + each city that has stores, with the store count ("Ankara (3)").
   If the header location store (`useLocationStore`) has a city that has stores, show it first as
   "📍 Ankara — konumun". URL param `city`.
2. **Mağaza** — "Tüm mağazalar" + each vendor (companyName, store count). URL param `vendor`.
3. **Ürün kategorisi** — "Tüm kategoriler" + root categories with products. Helper line in the popover:
   "Bu kategoride ürün satan mağazalar". URL param `category`.
- Options are derived from the UNFILTERED `/map/locations` result (one extra query without params, like
  mobile's `all`), so the lists do not shrink to the current selection.
- Under the controls: active filters as removable chips ("Ankara ✕", "Lâl Ev Tasarım ✕") and
  "Filtreleri temizle" when any filter is active.

### C. Store list next to the map
- Desktop (≥ md): two columns — scrollable store list (≈360px) on the left, map on the right, both filling the
  page height. Mobile web (< md): map on top (≈55% height), list below it (page scrolls), or a "Liste / Harita"
  segmented toggle — choose the simpler that stays usable at 375px; no horizontal scroll.
- List item: vendor initial avatar, "{companyName} — {store name}", address line (address, district, city),
  "{n} ürün", actions: "Yol tarifi" (Google Maps directions link, as today) and "Mağaza sayfası" (`/v/<slug>`).
- Selecting a list item selects the store: map flies to it (zoom ~14), its marker is highlighted, and the
  item scrolls into view; clicking a marker selects the item. Selection is URL param `location=<storeId>`
  (replace), so a product page can deep-link to one store.
- "Sadece bu mağaza" is expressed by `location`: when set, show a context chip "Sadece bu mağaza ✕".
  The other stores stay visible on the map but dimmed; the list shows the selected store first.
- Empty state: "Bu filtrelerle mağaza bulunamadı" + "Filtreleri temizle".
- Remove the old floating card (its content moves into the list item).

### D. Entry points
- Discover: remove the map chip from the end of the category row. Add a clearly visible entry card/banner
  above the product grid (below the chips): map-pin icon, "Mağazaları haritada gör", subline
  "{n} mağaza · {m} şehir" (or "Ankara'da {k} mağaza" when the location store has a city with stores),
  linking to `/map` (with `?city=` when the user's city has stores).
- Desktop header (`apps/web/src/layouts/AppLayout.tsx`): add a "Mağazalar" link/icon next to the existing
  header actions (before "Odalarım"), linking to `/map`. Mobile web header: icon button with aria-label.
- ProductPage vendor card: replace the bare pin icon with a labelled secondary button
  "Mağazaları haritada gör" → `/map?vendor=<slug>`; when the user's city has one of this vendor's stores,
  link `/map?vendor=<slug>&location=<thatStoreId>` (use `locationForCity` from `apps/web/src/geo/locationForCity.ts`).
- VendorPage link: keep the target, label "Mağazaları haritada gör".

### E. Non-goals / constraints
- No API, schema or migration change. No new dependencies.
- Do not change the map style / worker setup in `geo/mapStyle.ts` (LOC-04).
- Product-list location filtering already exists (`/search` city filter, Discover city filter from LOC-01/05);
  not part of MAP-01.
- i18n: every string in tr + en locale files. Accessibility: buttons with names, popovers with
  `aria-expanded`, list items as buttons/links, visible focus.

## Tests / done when
- Unit (vitest, jsdom) for MapPage: title/subtitle by context; filter controls write `city`/`vendor`/`category`
  with replace; options come from the unfiltered list with counts; active-filter chips clear; selecting a list
  item sets `location`; Back calls `navigate(-1)` with in-app history and `/` without.
- Update `apps/web/e2e/map-navigation.spec.ts` to the new UI (it still must prove: entry from Discover opens the
  map, filtering keeps the page usable, one Back returns to Discover). Run it only if the local e2e stack is
  available; otherwise say so.
- DiscoverPage / ProductPage / AppLayout tests updated for the new entry points.
- `tsc`, eslint, the web vitest suite pass. Report changed files, commands and results, open questions.

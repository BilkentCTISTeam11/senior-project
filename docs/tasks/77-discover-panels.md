# 77 — Discover panels: filters closed by default, category dropdown, no store banner

ClickUp z8tj1j54dh, z8tj1j54dj, z8tj1hwxqw. Branch `feat/discover-panels`.

## Decisions

- **Filter column (web, Discover and Search, md and up).** Closed until something is filtered: a query text, a
  category, an active filter chip, or on Discover a manually chosen location that filters. A detected location and
  sorting do not open it. The "Filtrele" button now shows on md and up too and opens or collapses the column; that
  choice holds while the filters change and is forgotten when all filtering is cleared (opening and closing it by hand
  before filtering is no choice: the first filter still opens it). Phones keep the sheet.
- **Category menu.** A dropdown under "Kategoriler" (at most 44rem wide and min(60vh, 480px) high) instead of a
  full-width panel. A click on the button toggles it, except within 300 ms of a hover opening it.
- **Store banner.** Removed from web Discover. The header "Mağazalar" link is emerald and shows a store count: the
  chosen city's when that city has stores (and links to `/map?city=…`), else all stores. No count while loading, on
  error or at 0. Below xl the count is a corner badge, so the header does not get wider.
- **Mobile home.** The "Harita" chip became a map icon button (`discover-map`) in the header row. Nothing on that
  screen opens by default (filters are the separate `search/filters` screen).

- **Clearing the location.** Both location pickers got "Tüm şehirler" as the first entry, also while the city list
  loads or fails. It cancels a detection in flight and marks auto-detection as done, so it does not run again.
- **City chip.** "{{city}} mağazaları" is removed from mobile home and web Discover. The empty-city state with "show all" and the
  "no stores in this city" note stay.
- **Web phone header.** It got the location picker (`compact`): a pill with the city, green while one is chosen, icon only under
  360 px, and a list as wide as the header with 44 px rows. Only the md+ picker auto-detects (both are mounted), and a choice in
  either one beats a detection in flight.
- **Icons.** The "Mağazalar" button uses the map icon, as in the mobile app: beside the location picker, two pins looked alike.

## Checked

- Web unit tests: `FilteredListing`, `CategoryMenu`, `FilterSidebar`, `AppLayout`, `LocationPicker`, `DiscoverPage`, `SearchPage`,
  i18n. Mobile: `discoverLocation`, `tabs`, `locationPicker`, locale tests. Typecheck and ESLint on changed files.
- Browser, 375 / 768 / 1024 / 1280 / 1440 px on a seeded database: no horizontal overflow, column closed on first open and
  open after a category, a query or a chosen city, dropdown by hover, click and touch, store count and link per city.
- Playwright: `category-tree`, `catalog`, `cv216-taxonomy`, `map-navigation` (mobile and desktop projects). Two of them looked for
  the search box by its old `searchbox` role and stopped there; they now use `combobox`.
- Not run: the mobile app on a device (header at 320-375 px), the Maestro flow and the mobile web spec.

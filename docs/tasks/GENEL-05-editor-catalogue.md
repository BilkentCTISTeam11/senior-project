# GENEL-05: a usable product catalogue in the 3D editor

- Status: implemented on `fix/genel-editor-katalog`, not merged
- ClickUp: z8tj1jaqru (filtering), z8tj1j2w6q (full height, grouping), z8tj1jaqrt (card pictures), z8tj1j2w6g (host categories)
- Area: `apps/web` only

## Goal

A person who furnishes a room finds a fitting product in the editor catalogue without leaving it: narrow by category,
colour, price and size, see the whole product, and never land in a list that was empty from the start.

## Causes

1. **Filtering.** `CatalogSheet` sends only `q`, `category` and `mountable`. `GET /products` already accepts `colour`,
   `priceMin`, `priceMax`, `maxWidthCm`, `maxDepthCm` and `maxHeightCm`, applied before paging and counting, and returns the
   colours of the result (`facets`). The consumer listing (`FilteredListing`) uses the colour and price ones.
2. **Full height.** Task 60 stops every full sheet 72 px below the top so the save pill and the running total stay
   visible. For the catalogue the owner now wants the opposite: those buttons above a list look like a part of it.
3. **Grouping.** Category, subcategory, "Geri" and "Montelenebilir" are the same chip, in rows without a name; the chosen
   category is only visible as small text.
4. **Pictures.** The card crops the photo to 4:3 (`object-cover`) and is 118 px wide on a desktop (three columns in a
   420 px panel).
5. **Host categories.** The chips come from the whole category tree. The list itself asks for `allowsAnchor=SURFACE`, so
   most chips open an empty list. The list of a table also counts bedding, which only a bed takes and the client hides.

## Behaviour

- **Order of the panel:** search; "Kategori" (all top categories, the chosen one pressed); "Alt kategori" (one level below
  the choice, with "Geri"); a line; "Filtrele" and "Montelenebilir"; the active filters as removable chips with "Filtreleri
  temizle"; the result count; the products. The category path is written out only when the two rows cannot show it: the
  "Benzer ürünler" view, a third level, a category that is still too thin for the public tree.
- **Filters:** colour (options from the API's facets, asked without the colour choice), price range, maximum width, depth
  and height in cm. Typed values are sent when the form is submitted (Enter, "Sonuçları gör", or closing the panel with
  "Filtrele"), so typing causes no request. Colour applies at once.
  Numbers are read as people write them ("15.000" is fifteen thousand, "62,5" has a decimal). Removing a chip empties only
  its own field; "Filtreleri temizle" empties the whole form. Leaving the sheet with the form open drops unsent values.
- **"Fits this space"** is offered only where the editor knows the space: the product or scanned object being replaced
  (its three measures) and a host that carries items (its width and depth, plus the 2 cm per edge the placement rule
  allows). Not for a bed or a sofa: bedding hangs over. It compares sizes only: what already stands on the host and a
  product that would fit after a turn are not considered.
- **Memory:** filters belong to the entry point, like the category (task 60-D), until a reload. A host has its own per
  product, a replacement its own per replaced object, so a width set for a sofa never filters the table replaced next.
  "Benzer ürünler" has no filters (it ranks one category by size) and is not affected by them.
- **Count:** the server's `total`. In a replacement the replaced product is hidden on the client; it is subtracted once
  its page is loaded.
- **Nothing found with filters on:** each active filter is tried without it (one count request each, only then) and offered
  with the number of products the list would then show (never the replaced product). Counted once the search rests. If no
  single one helps, the text says so and offers to clear them all.
- **Host and replacement categories:** a chip is shown when its category has a product for that anchor and host. One count
  request per chip, kept for five minutes; each chip waits only for its own count and a failed count keeps it. A table's list and counts leave bedding out on the
  server (`category` with the accepted branches). A bed or sofa shows its own categories only when more than one has
  products.
- **Card:** the whole product (`object-contain`) in a square on the light `ink-50` mat, two columns at every width. No "3D"
  badge: every product in this list has a model.
- **Full height on a phone:** only the catalogue covers the whole editor; its content starts below the status bar (safe
  area) and the handle, title and X stay on top. It keeps its height while results change. Other sheets keep the 72 px gap.

## Files

`apps/web/src`: `editor/catalogFilters.ts`, `editor/sheets/CatalogFilterBar.tsx` (new); `editor/catalogMemory.ts`,
`editor/sheets/CatalogSheet.tsx`, `editor/sheets/Sheet.tsx`, `editor/sheets/sheetSnap.ts`; `catalog/catalog.api.ts` (web query type);
`components/catalog/FilterSidebar.tsx`, `components/catalog/FilteredListing.tsx` (parts exported for reuse; its
price chips now show the thousands separator); `i18n/locales/{tr,en}.json`; tests next to them. `apps/web/e2e/editor-catalogue.spec.ts` (new) and one assertion of
`e2e/mobile-editor-ux.spec.ts` (60-E: the full list shows its category in the rows, not as a path).

## Not touched

`EditorShell.tsx`, `editor.store.ts`, `editor.api.ts`, `chrome/CameraMenu.tsx`, `editor/three/**` (Pro v1-7a); API, OpenAPI,
api-client, Prisma. The door/window picker and the surface material lists have their own sheets and are not changed.

## Acceptance criteria

1. Colour, price and maximum size reach `GET /products` as query parameters; count and paging are the server's.
2. Active filters are removable one by one and all at once; a result count is shown.
3. Filters are there again after closing and reopening the sheet and absent from every other entry point.
4. An empty result names the filter to loosen and what it brings back.
5. Typing in a filter field sends nothing; a filter change does not render the 3D scene again.
6. At 390 px the fully open catalogue covers the top buttons, and closes with the X and the handle. Other sheets unchanged.
7. The card shows the whole product for photos with a dark, a white and no background.
8. On a table only categories with something for it are offered; a bed offers its categories when more than one has products.

## Left out

- Material and style: the API and the consumer listing have them; not asked for here.
- Filters in "Benzer ürünler".
- The API stores a `SEARCH` event for every signed-in request with a search term, so the counts of an empty search result add
  events of their own. Nothing reads these events yet; whoever starts to must count one event per search (they already come
  once per letter and per page today).
- `GET /products` allows 120 requests a minute per client, shared by the list and these counts.
- A category facet in `GET /products` would replace the count request per chip. It needs an API and OpenAPI change.

# Task 60 — Mobile editor UX: bottom sheets, product equivalents, catalogue memory, lighting

ClickUp parent z8tj1hu4cd. Branch `feature/editor-mobile-ux` (60-1 template rename already committed, 46381167).
Source: the owner's sister testing the live web editor on a phone. Status: **rev 2 — architect review applied (see "Architect review: resolutions"); owner questions §7 open.**

| Item | ClickUp | Summary |
|---|---|---|
| 60-2 | z8tj1hu4cg | Panels become a draggable, non-blocking bottom sheet (small / half / full); a pick drops it to small |
| 60-3 | z8tj1hu4ch | "Değiştir" opens on equivalents of the selected product, with a breadcrumb and a switch to the full catalogue |
| 60-4 | z8tj1hu4cj | Catalogue keeps scroll position and loaded pages per category/filter for the session |
| 60-5 | z8tj1hu4ck | Lighting opens at half height; the sun/moon handle, its direction and the lamps stay in view |

Scope: phones (`< 768px`, Tailwind `md`). Desktop behaviour is unchanged unless a section says otherwise.
No new dependency: the repo has no sheet/drawer library (`apps/web/package.json:16-36`, no vaul/radix); the one
`Sheet` component is extended.

## 1. Current behaviour (verified)

### 1.1 Sheet shell (60-2, 60-5)
- Every editor panel renders through one component, `Sheet` (`apps/web/src/editor/sheets/Sheet.tsx:20`). Users:
  `RoomSheet` for room/floor/wall/ceiling/openings/structures/lighting (`StyleSheets.tsx:1405-1427`), `VariantSheet`
  (`StyleSheets.tsx:1431-1486`), `CatalogSheet` (`CatalogSheet.tsx:161`), `CostSheet` (`CostSheet.tsx:42`).
- Phone layout: the root is `absolute inset-0 z-20` (`Sheet.tsx:37`), with a full-screen backdrop **button**
  (`bg-ink-950/30`, label "Vazgeç") that closes the panel on tap (`Sheet.tsx:39-44`). The canvas behind is dimmed and
  receives no pointer input, so orbit/pinch and the 58-C shell picks are impossible while a panel is open.
- The panel is `max-h-[78%]` and content-sized (`Sheet.tsx:47`); long tabs (wall, lighting) reach 78 % of the screen.
- The grab bar is decorative: `aria-hidden`, no handlers (`Sheet.tsx:51`). The close button is `size-9` = 36 px
  (`Sheet.tsx:58`), below the 44 px coarse-pointer target used by task 58.
- Desktop (`md:`): a 420 px floating card left of the rail, no backdrop (`Sheet.tsx:37`, `:43 md:hidden`).
- Focus moves into the dialog on mount and back to the opener on unmount (`Sheet.tsx:23-30`); `role="dialog"`,
  no `aria-modal` (`Sheet.tsx:35-36`). Escape closes any open sheet (`editorShortcuts.ts:76`).
- A pick does not change the panel: floor swatches call `setFloor` directly (`StyleSheets.tsx:160-167`), wall
  `apply` (`StyleSheets.tsx:212-273`), catalogue surface cards `onPick` (`SurfaceCatalog.tsx:116-119`), door/window
  products only collapse the picker list (`OpeningProductPicker.tsx:59-71`). The only auto-close is the variant swap
  on a phone (`editor.store.ts:2594-2600`, `isWideViewport` at `:987-988`) and catalogue add/replace
  (`CatalogSheet.tsx:131,138,145,151`).
- 58-C toolbars open sheets with a target (`ShellSelectionToolbar.tsx:73,79,82,106,160,192` → `openSheet(sheet,
  {target})`, `editor.store.ts:2043-2063`). Shell clicks are allowed while a sheet is open
  (`shellSelection.ts:100-102`) and move the sheet's target (`editor.store.ts:2064-2070`), but on a phone the
  backdrop swallows them. Selection toolbars hide while any sheet is open (`shellSelection.ts:105-112`).

### 1.2 Replace (60-3)
- `startReplace(itemId)` opens the catalogue with `catalogBranch: null` (`editor.store.ts:2152`), so replace starts on
  the **whole** catalogue. EditorShell passes `branch` only for captured objects (`EditorShell.tsx:264-273`) and the
  item's current anchor as `allowsAnchor` (`EditorShell.tsx:277-279`).
- CatalogSheet lists `useInfiniteProducts({q, category, kind:'OBJECT', has3d:true, allowsAnchor, mountable,
  pageSize:40})` (`CatalogSheet.tsx:63-71`) in API order (relevance), excluding the current product, bundles and the
  current family (`CatalogSheet.tsx:86-95`). No size awareness anywhere in the sheet.
- A breadcrumb already exists as plain text `a › b › c`, built from the **public** tree (`CatalogSheet.tsx:50-58,
  170-172`); its segments are not links. The public tree hides CV2-16a thin categories (`categories.api.ts:18-25`),
  so a product in a thin category gets no path. `useCategoryTree({sparse})` and `useCategoryName()` exist
  (`categories.api.ts:38-49, 55-86`). No `Breadcrumb` component exists in `apps/web/src` (grep).
- Data available on the client: `EditorProduct` has `width/depth/height`, `anchorType`, `allowedAnchors`,
  optional `categorySlug`, `familyId` (`editor.api.ts:24-40`); `ProductCard` has `width/depth/height`, `anchorType`,
  `mountable`, `category{slug}`, `price` (`catalog.api.ts:5-30`). Captured objects have `width/depth/height`
  (`packages/scene-schema/src/index.ts:107-109`).
- API listing `GET /products` (`ProductQueryDto`, `apps/api/src/catalog/dto/product-query.dto.ts:35-144`): category
  (with descendants, `products.service.ts:78-88`), kind, has3d, allowsAnchor, anchorType, mountable, price range,
  sort ∈ {relevance, price_asc, price_desc, newest}, `pageSize ≤ 60`. **There are no dimension filters and no
  size-similarity sort.** Results are one representative per family (`products.service.ts:136-139`).

### 1.3 Catalogue memory (60-4)
- `CatalogSheet` is keyed by `store.catalogSession` (`EditorShell.tsx:262`); every `openCatalog`, `openSheet('catalog')`
  and `startReplace` increments it (`editor.store.ts:2052, 2089, 2152`) by design ("explicit catalog opens reset
  navigation", `editor.store.ts:228`). Search text, sub-category and the Montelenebilir chip are component state
  (`CatalogSheet.tsx:40-48`) and are lost; the scroll container is Sheet's inner div (`Sheet.tsx:64`), not exposed.
- Pages are a react-query infinite query `['products','infinite',query]` (`catalog.api.ts:221-230`) with the global
  `staleTime: 30s` and default `gcTime` (5 min) (`main.tsx:14`). Reopening within 5 min usually hits the cache but
  starts at the top; after 30 s a remount refetches every loaded page.

### 1.4 Lighting (60-5)
- Lighting is `RoomSheet` tab `lighting` (`StyleSheets.tsx:1424`, `LightingTab` `:1027-1398`, long content), so on a
  phone it fills ~78 %. CameraRig frames the room and sun handle into the area the panel leaves free, assuming the
  phone sheet's top at 22 % of the height (`CameraRig.tsx:86-96`, `sunHandleFrame.ts:11-15`); the reframe effect
  does not depend on that window (`CameraRig.tsx:150-152, 311`). The handle renders only while the lighting sheet is
  open (`Viewport.tsx:155-158`).

## 2. Target behaviour

**60-2.** On a phone every editor panel is a bottom sheet with a top handle and three snaps: *small* (header only),
*half*, *full*. Dragging the handle (or the title row) moves it; release snaps by position and velocity. No backdrop:
the canvas around the sheet stays visible and fully interactive (orbit, pinch, shell/item taps that retarget the sheet).
After a pick (floor/wall/ceiling/structure finish, baseboard colour, door/window product) the sheet drops to *small*
so the change is visible; catalogue add/replace and phone variant swap keep closing as today. Close: X (44 px) or Esc.

**60-3.** "Değiştir" on a placed item (and on a captured object) opens a "Benzerleri" view: same category, same mount
type, ranked by size similarity (most similar first), with a clickable breadcrumb of the reference category and a
"Tüm katalog" switch that shows today's full replace list.

**60-4.** Within one browser-tab session, reopening the catalogue (rail "Katalog", a rail branch, after deleting or
adding an item) restores the last sub-category, search, Montelenebilir chip, loaded pages and scroll position for
that entry point.

**60-5.** On a phone the lighting panel opens at *half*; the camera frames the room, the sun/moon handle with its
direction line and the lamps in the area above the sheet, and reframes when the snap changes.

## 3. Design

### 3.1 Snap model (pure, `apps/web/src/editor/sheets/sheetSnap.ts`)
```ts
export type SheetSnap = 'small' | 'half' | 'full';
export const SNAP_ORDER: SheetSnap[] = ['small', 'half', 'full'];
export function snapHeights(vh: number): Record<SheetSnap, number>;
//  small = 104 (handle 20 + 44 px header row + 16 px + safe-area bottom, read from CSS env at render)
//  half  = round(vh * 0.5)
//  full  = vh - 72   (keeps the top save/total pills, EditorShell.tsx:145,166, visible)
export function resolveSnap(heightPx: number, velocityPxPerMs: number, vh: number): SheetSnap;
//  projected = height - velocity * 150   (velocity > 0 = moving down); nearest snap to projected
export function defaultSnap(sheet: Sheet): SheetSnap;
//  lighting, floor, wall, ceiling, openings, structures, room, variant → 'half'; catalog, cost → 'full'
export function lightingVisibleWindow(w: number, h: number, snap: SheetSnap | null): VisibleWindow;
//  extracted from CameraRig.tsx:89-96; phone bottom = (h - snapHeights(h)[snap]) / h, floor top + 0.1
```
`vh` = the **editor root's layout height** (`[data-testid="editor"]`, `fixed inset-0`, `EditorShell.tsx:97`), read by
one `ResizeObserver` — the same box the R3F canvas measures, so `CameraRig`'s `size.height` and the sheet agree (B1).
**Not** `visualViewport`: iOS Safari and Android Chrome ≥ 108 do not shrink the layout viewport for the soft keyboard,
so a bottom-anchored sheet sized from `visualViewport.height` would shrink and slide its top under the keyboard. The
keyboard is handled instead by: focusing the catalogue search on a phone sets the snap to `full` (the input then sits
~72 px from the top, above any keyboard); heights are not recomputed while an input inside the sheet has focus.

### 3.2 Store fields (`editor.store.ts`)
- `sheetSnap: SheetSnap` — computed by ONE pure helper `nextSheetSnap({prevSheet, prevSnap, nextSheet, newSession})`
  that every action writing `sheet` routes through (`openSheet`, `openCatalog`, `startReplace`, `startReplaceCaptured`
  `:1982`, `cancelWallPick :2121`, `finishStructurePick :2129/2139`, `finishWallPick :2144/2149`): a different sheet or a
  new catalogue session → `defaultSnap(next)`; the same sheet re-opened (rail tap, now reachable on phones) → keep the
  current snap, but `small` rises to the default (S1). `setSheetSnap(snap)`.
  It is meaningful on phones only; desktop ignores it. Add `setSheetSnap` to `VIEWER_ACTIONS` (`:1589`) so the
  read-only cost sheet can be dragged too.
- `collapseSheetAfterPick(expected: Sheet)` — `if (!isWideViewport() && sheet === expected) set({ sheetSnap: 'small' })`.
  Lives in the store so the pick handlers need no prop drilling and tests can assert it. `expected` guards async picks
  (`OpeningProductPicker.pick` awaits a resize) against a sheet that was closed or switched meanwhile (N1).

### 3.3 `Sheet` component changes (one component, all panels inherit)
- Phone root: `pointer-events-none absolute inset-x-0 bottom-0 z-20` (absolute inside the already `fixed inset-0` editor
  root, not `fixed`, so the embedded/WebView editor and the canvas box stay the reference); the panel is
  `pointer-events-auto`. Backdrop button removed (`Sheet.tsx:39-44`). Desktop classes unchanged.
- Panel `style={{height}}` from `snapHeights(vh)[sheetSnap]`, but `half`/`full` are capped at the panel's natural
  height (measured once per content change); when natural ≤ half, half and full collapse into one "open" stop (S5:
  short panels such as the variant or cost sheet must not show a blank half screen). Content stays `overflow-y-auto`
  with `overscroll-behavior: contain` so scrolling never chains to the page or reaches the canvas.
- The settled sheet height is published as a CSS variable `--editor-sheet-h` on the editor root (0 when closed or
  on md+). The bottom row (`EditorShell.tsx:317`, camera menu + undo/redo) and the surface-placement hints
  (`SurfacePlacementUI.tsx:70,79`) add it to their `bottom` **at `small`**, so undo stays one tap away right after a
  pick (B2). At half/full they stay under the sheet as today.
- Rail menus: on a phone the rail is `z-10` (`ToolRail.tsx:100`), below the sheet; now that the rail is reachable with
  a sheet open, opening a rail dropdown on a phone drops an open sheet to `small` (S2).
- Header (handle + title row) is the drag surface: `touch-action: none`; `pointerdown` (ignored when the target is a
  button) → `setPointerCapture`; `pointermove` sets a live height in a ref + rAF; `pointerup/cancel` →
  `resolveSnap` → `setSheetSnap`. A move under 6 px is not a drag.
- **Orbit conflict:** the sheet sits above the canvas in DOM/z-order; pointer capture keeps a drag that leaves the
  panel on the handle, so OrbitControls never sees it. Outside the panel, pointer-events-none lets the canvas get
  every touch. No change to `CameraRig`/OrbitControls input handling is needed.
- Motion: `transition: height 220ms ease-out` on settle, none during drag; none at all under
  `prefers-reduced-motion: reduce` (`motion-reduce:transition-none`).
- Handle a11y: a 44×44 `div role="slider"` with `aria-orientation="vertical"`, `aria-label` "Panel yüksekliği",
  `aria-valuemin=0 max=2 now=index`, `aria-valuetext` "Küçük" / "Yarım" / "Tam"; ArrowUp/ArrowDown/Home/End step;
  Enter/Space cycles small→half→full→small. Visible focus ring.
- Non-modal semantics: keep `role="dialog"` (35 e2e specs query it), add `aria-modal="false"`. Keep the existing
  focus-in / focus-restore (`Sheet.tsx:23-30`); no focus trap. At *small* the content wrapper gets `inert` so neither
  Tab nor a screen reader lands in clipped content; when `collapseSheetAfterPick` fires while focus is inside the
  content, focus moves to the handle (no focus loss). Esc keeps closing (`editorShortcuts.ts:76`).
- X button → `size-11` on coarse pointers (`pointer-coarse:size-11`), matching task 58.
- New optional prop `scrollRef?: Ref<HTMLDivElement>` on the content div (needed by 60-4).
- Desktop (`md+`): handle hidden, `sheetSnap` unused, layout identical to today.

### 3.4 Collapse after pick (60-2)
Call `collapseSheetAfterPick()` after the commit in: `Swatches` `onPick` users (floor, wall, ceiling, structure finish,
baseboard; via the `onPick` wrappers in `StyleSheets.tsx:160-375`), `SurfaceCatalog.pick` (`SurfaceCatalog.tsx:116`),
`OpeningProductPicker.pick` after success (`OpeningProductPicker.tsx:66-67`). Not on target chips, tabs, search,
sliders, toggles. Only pointer-initiated picks collapse (the handler receives the click event; keyboard activation has
`event.detail === 0`): keyboard and screen-reader users keep their place in the list (S6). The selection toolbars stay hidden while a sheet is open (unchanged, `shellSelection.ts:105`).

### 3.5 Lighting (60-5)
- `defaultSnap('lighting') = 'half'`.
- CameraRig reads `sheetSnap` and uses `lightingVisibleWindow(size.width, size.height, sheet ? sheetSnap : null)`;
  add the window (or `sheetSnap`) to the reframe dependencies (`CameraRig.tsx:311`) so a settled snap change reframes
  with the existing transition (jump under reduced motion, `CameraRig.tsx:33`). Drags do not reframe (store changes
  only on settle). A snap change reframes only while the user has not orbited/zoomed since the last lighting frame
  (a `userMovedSinceFrame` ref set by OrbitControls `start`); otherwise the user's view is kept (S4). At `small` the
  window's bottom also subtracts the lifted bottom row (B2). Lamps are room items inside `bounds`, so a frame that fits room + handle sphere keeps them visible.
- Owner choice (§7 Q2): *half* vs *small* on open.

### 3.6 Equivalents (60-3)
**Reference R:** placed item → `products[item.productId]` (`width,depth,height,categorySlug,anchorType,price,familyId`)
and the item's current anchor `A` (as passed today, `EditorShell.tsx:278`). Captured object → its box dims, category
`catalogCategoryForCaptureKey(...)` (`EditorShell.tsx:266-272`, a coarser branch), `A = effectiveAnchor(...)`.

**API calls (existing endpoint only):** `useInfiniteProducts({ category: R.categorySlug, kind:'OBJECT', has3d:true,
allowsAnchor: A, q, pageSize: 60 })`; auto-fetch page 2 when `total > 60` (cap `EQUIV_PAGES = 2`, 120 families).
The ranked list renders only once those ≤ 2 pages have settled (skeleton until then) so it never reshuffles under the
finger (S7). No "Daha fazla göster" in this view: when `total > 120` a footer says the list is the closest of the first
120 and offers "Tüm katalog" scoped to R's category. Then the existing client exclusions (own product, bundles, own
family).

**Ranking** (pure `apps/web/src/editor/equivalents.ts`, ε = 0.01 m so thin products don't explode):
```
r_i = ln(max(c_i, ε) / max(R_i, ε))  for i ∈ {width, depth, height}
size = sqrt((1.0·r_w² + 0.6·r_d² + 0.8·r_h²) / 2.4)        // scale-free, symmetric (½× and 2× equal)
score = size + (c.anchorType === A ? 0 : 0.15)   // A = the item's CURRENT anchor (N2), not R's primary one
             + 0.05 · |ln(c.price / R.price)|               // light price term; skipped when either price is 0
order: score asc, then card id asc (stable)
group "Benzer boyut": max_i |r_i| ≤ ln(1.25) (every dim within ±25 %, N3); the rest under "Aynı kategoride"
```
**UI:** in replace mode a two-segment tablist "Benzerleri | Tüm katalog" (same pattern as `SurfaceCatalog.tsx:36-66`).
"Benzerleri" is default when R has a category; otherwise (no `categorySlug`) the sheet opens on "Tüm katalog"
(today's behaviour). Empty equivalents → a note and a button to the full catalogue. "Tüm katalog" = today's list
(`CatalogSheet.tsx:63-95`), unchanged.

**Breadcrumb:** turn the existing text (`CatalogSheet.tsx:170-172`) into `<nav aria-label="Kategori yolu">` with an
`<ol>`; ancestor segments are 44 px buttons that `navigate(slug)` (and switch to "Tüm katalog" when in equivalents);
the last is `aria-current="page"`. Path lookup uses `useCategoryTree({ sparse: true })` so thin CV2-16a categories
resolve; chip navigation keeps the public tree (`CatalogSheet.tsx:50,60-61`). Two separate paths are computed:
`chipPath` (public tree; drives chips and "Geri" exactly as today) and `crumbPath` (sparse tree; display only). A crumb
segment is a button only if its slug is in the public tree, else plain text (S8). Names follow the UI language through
the existing `localize` (`categories.api.ts:29-31`). ClickUp z8tj1hu2zm was not read; if it specifies more (e.g. a
shared component for the public catalogue page), this part conforms to it.

**What the API cannot express and the smallest option.** Missing: dimension constraints and a size-similarity order.
Client ranking is exact when the category has ≤ 120 families and approximate above (the most similar could sit on
page 3+). If production categories exceed that (measure first, §7 Q4), the smallest change is **not** a new endpoint
but optional `widthMin/widthMax/depthMin/depthMax/heightMin/heightMax` (metres) on the existing `GET /products`
(`ProductQueryDto` + one `p.width BETWEEN …` condition each in `products.service.ts:108-131`); the client asks
for ±40 % of R and ranks the result. That changes a public contract → architect + API review before any code.
Not part of this task's first delivery.

### 3.7 Catalogue memory (60-4)
- Module `apps/web/src/editor/catalogMemory.ts`: in-memory `Map`s (no zustand, no sessionStorage; lost on reload,
  which matches "for the session"), with `resetCatalogMemory()` for tests.
  - `nav: Map<entryKey, { slug?: string; q: string; mountableOnly: boolean }>`, `entryKey = 'add:' + (railBranch ?? '*')`
    or `'replace-all:' + allowsAnchor`. Equivalents view is not remembered (short ranked list, reference-specific).
  - `scroll: Map<queryKey, { anchorId: string; offset: number; scrollTop: number; pages: number }>`,
    `queryKey = JSON.stringify(the exact useInfiniteProducts query)` — i.e. per category + filters + search.
- CatalogSheet: initial `q`/`navigation` from `nav.get(entryKey)` (replacing the reset-on-open semantics of
  `catalogSession`, which stays as the remount key); writes back on change. Scroll: rAF-throttled passive `onScroll`
  on `scrollRef` records the first visible card (`data-product-id`) and its offset (robust to text-height drift),
  plus `scrollTop` and `data.pages.length`; also on unmount.
- Restore: if cached pages < saved `pages`, call `fetchNextPage` until reached (cap 5 pages = 200 cards); then in a
  `useLayoutEffect`, once, scroll the anchor card to its offset (fallback `scrollTop`). Restore runs once per mount;
  a user scroll before it cancels it.
- Recording is skipped while `products.isPlaceholderData` is true (keepPreviousData shows the previous query's cards,
  which CatalogSheet already hides, `CatalogSheet.tsx:81-83`) and the unmount write uses the key of the data actually
  shown, so a chip change mid-load never stores an anchor under the wrong key (S9). A chip/search/filter change inside
  one mount scrolls the container to the top (memory restores only on mount), which is also what users expect.
- `CatalogSheet.test.tsx:100` ("a new explicit catalog session resets navigation even when the branch is unchanged")
  encodes the old contract and is intentionally rewritten to "restores per entry key"; `:203` (new rail branch resets
  the chip) stays valid (S10).
- react-query interplay: pass `{ staleTime: 5 min, gcTime: 30 min }` for the editor catalogue's infinite query
  (new optional second argument of `useInfiniteProducts`; other callers unchanged). Same cache key, so no extra
  entries; within 5 min no refetch-all-pages burst on reopen; after gc, pages refill by the restore loop above.
- Delete flow: deleting an item does not touch memory; the next "Katalog" open restores. A design switch keeps it
  (catalogue is not design-specific) — §7 Q3.

## 4. Implementation parts (order; each is one reviewable commit)

1. **60-A Sheet becomes a snap sheet** — `sheetSnap.ts` (+ tests), store `sheetSnap`/`setSheetSnap`/defaults in every
   opener, `Sheet.tsx` (no backdrop, drag, slider, inert, 44 px X, `scrollRef`). Reviewers: code, web/editor, a11y.
2. **60-B Collapse after pick** — `collapseSheetAfterPick` + calls in §3.4. Reviewers: code, web/editor.
3. **60-C Lighting half + framing** — `defaultSnap`, `lightingVisibleWindow` extraction, CameraRig deps.
   Reviewers: code, web/editor.
4. **60-D Catalogue memory** — `catalogMemory.ts`, `useInfiniteProducts` options arg, CatalogSheet nav/scroll restore.
   Reviewers: code, web/editor.
5. **60-E Equivalents + breadcrumb** — `equivalents.ts`, replace tablist, sparse-tree breadcrumb, i18n (tr/en).
   Reviewers: code, web/editor, API (only to confirm no contract change).
Parts 2–3 depend on 1; 4 and 5 both touch CatalogSheet, so 4 before 5. Implementation via Codex/implementation
agents per AGENTS.md; nothing pushed until the owner authorises.

## 5. Test plan

**Vitest (jsdom, `matchMedia` mocked per case):**
- `sheetSnap.test.ts`: `snapHeights` at 915/667 px; `resolveSnap` nearest-by-position, fling up/down overrides
  position, clamps at ends; `defaultSnap` per sheet; `lightingVisibleWindow` phone small/half/full and desktop
  identical to today's numbers (`CameraRig.tsx:93-95`).
- `Sheet.test.tsx`: phone — no backdrop button, `aria-modal="false"`, slider keys change snap and `aria-valuetext`,
  content `inert` at small, focus moves to handle when collapsed with focus inside; desktop — no slider, markup as
  before.
- Collapse: floor swatch, `SurfaceCatalog` pick (extend `SurfaceCatalog.test.tsx`), opening product pick →
  `sheetSnap === 'small'` on phone, unchanged on desktop; wall target chip does not collapse.
- `equivalents.test.ts`: identical size first; 0.5× and 2× rank equal; anchor penalty; light price term; ε for zero
  depth; missing `categorySlug` → no equivalents mode.
- `catalogMemory.test.ts` + `CatalogSheet.test.tsx`: nav restored per entry key; different rail branch starts fresh;
  replace opens on "Benzerleri" with ranked order and category request params; toggle shows full list; breadcrumb
  from sparse tree, segment click navigates; scroll anchor restored after remount (mocked query pages).
- Existing suites stay green: `CatalogSheet*.test.tsx`, `SurfaceCatalog.test.tsx`, `editor.store.test.ts`,
  `EditorPage.keyboard.test.tsx`, `editorShortcuts.test.tsx`, `ShellSelectionToolbar.test.tsx`.

**Playwright** (`apps/web/playwright.config.ts`: projects `mobile` = Pixel 7, `desktop`). New
`e2e/mobile-editor-ux.spec.ts`, mobile project:
1. Floor via 58-C shell toolbar → sheet at half; pick a swatch → sheet height ≈ small, floor colour changed in
   screenshot; drag handle up → full, down → half (assert panel `boundingBox`).
2. With the wall sheet open, swipe on the canvas above it → camera changes (existing camera test hook);
   tap another wall → wall chip target changes, sheet stays open.
3. Lighting → sheet at half; the sun handle is within the visible area (screenshot + projected handle position if the
   harness exposes it); drag to small → camera reframes.
4. Catalogue: open, "Daha fazla göster", scroll, close, reopen → same first visible card; delete an item, reopen →
   same.
5. Select item → Değiştir → "Benzerleri" selected, breadcrumb shows the item's category, first card same category;
   "Tüm katalog" shows the full list.
Desktop regression (both projects): `panels`, `lighting`, `replace-item`, `catalog`, `duplicate-and-door-arc`,
`wall-selection`, `family-variants`, `opening-products`, `layout`. `lighting.spec.ts` clicks `'Vazgeç'.last()`
(`:76,134,256,321,362`) — still valid with the backdrop gone. Plus `pnpm -F @keyif/web typecheck` and `pnpm -F @keyif/web test` (scripts at `apps/web/package.json:11-12`) and the repo lint.

**Evidence** under `docs/tasks/60-evidence/`: `sheet-half-mobile.png`, `sheet-small-after-pick-mobile.png`,
`sheet-full-mobile.png`, `canvas-orbit-with-sheet-mobile.png`, `lighting-half-mobile.png`,
`lighting-small-mobile.png`, `replace-equivalents-mobile.png`, `replace-full-catalog-mobile.png`,
`catalog-scroll-restored-mobile.png`, `panel-desktop-unchanged.png`, `lighting-desktop-unchanged.png`.
Phone check on a real device via the usual artifact link before closing the ClickUp items, as an explicit checklist
(T1): iOS Safari and Android Chrome — drag each snap, orbit/pinch beside the sheet, catalogue search with the soft
keyboard open at `full` (Playwright cannot emulate the keyboard), safe-area at `small`, reduced motion; plus one pass in
the Expo app's WebView editor (`bootstrapEmbed`, `main.tsx:10`), which ships this same `Sheet`.

**Added by the architect review (T2–T5):**
- `sheetSnap.test.ts`: `nextSheetSnap` table — different sheet → default; same sheet re-open keeps half/full, lifts
  small; new catalogue session → default; every store action that writes `sheet` is covered (one case each).
- `Sheet.test.tsx`: half/full capped at natural height (mock `scrollHeight`); `--editor-sheet-h` set at small and 0 on
  desktop/closed; keyboard-activated swatch (`detail: 0`) does not collapse.
- `catalogMemory`: placeholder pages are not recorded; chip change scrolls to top; restore loop stops at 5 pages.
- Playwright mobile: after a pick at small, the undo FAB is visible and clickable (B2); a rail dropdown opened with a
  sheet open is fully visible (S2); Tab at small skips the inert content (jsdom does not implement `inert`, so this
  check lives in Playwright).

## 6. Risks
- **Height animation cost** on low-end phones with an image grid; drags write height via rAF only, settle uses one CSS
  transition. If janky, switch drag to `transform` and commit height on release.
- **Non-modal on phone** means a tap on the canvas can select/deselect items while a panel is open — intended (58-C
  B3), but a stray tap now changes selection where the backdrop used to close the sheet. Esc/X remain the close path.
- **iOS Safari**: `visualViewport` + safe-area; the address-bar resize changes `vh` → snap heights recomputed on
  resize, not during a drag.
- **Equivalents approximate** above 120 families per category (§3.6); family collapse ranks the representative's size,
  so a family whose other size fits better can rank low.
- **Memory surprises**: a user expecting a fresh catalogue gets the old search back; "Tümü" chip and clearing the
  search remain one tap. `catalogSession` comment (`editor.store.ts:228`) must be updated.
- 35 e2e specs use `getByRole('dialog')`; keeping the role avoids churn. Specs that clicked the backdrop: none found
  (`Vazgeç` clicks target the X or other dialogs).

## 7. Open questions for the owner
1. After a pick: drop to *small* (proposed) or close the sheet entirely? Variant swap and catalogue add already close.
2. Lighting on open: *half* (proposed, controls reachable) or *small* (max scene, one drag to reach controls)?
3. Catalogue memory scope: per browser tab until reload (proposed), or reset when switching design / room?
4. Equivalents depth: ship client-side ranking over the first 120 family cards (no API change), and add the
   dimension range filters to `GET /products` only if real categories are larger — or approve that API change now?
5. Default snaps: catalogue and cost open *full*, other panels *half* — acceptable?
6. Should a downward fling from *small* close the sheet (common on iOS) or stay at small (proposed, avoids accidental
   loss)?
7. (architect) When the user has orbited while the lighting panel is open, should a later snap change keep their view
   (proposed, S4) or always reframe to the sun handle?

## Architect review: resolutions

Reviewed 2026-11-03 against `feature/editor-mobile-ux` @ 46381167. The §1 citations were spot-checked and hold
(Sheet.tsx structure, `isWideViewport`, `catalogSession` increments, `startReplace` with `catalogBranch: null`,
`lightingWindow` phone `bottom = 0.22`, `useInfiniteProducts` with `keepPreviousData`, `staleTime 30s`, the
`ProductQueryDto` filter set, family collapse, public `?sparse=1`). Gesture model verified: the sheet is a DOM sibling
of the canvas container, R3F/OrbitControls and `installClickGesture` listen on the canvas only
(`clickGesture.ts:90-93`, `Viewport.tsx:58-60`), and `PointerCaptureSafetyNet` (`Viewport.tsx:33-50`) filters by
`dragPointerId`, so a sheet drag cannot start an orbit, record a 58-C click, or clear a canvas item drag. Desktop sheets
are already non-modal, so the phone change converges on existing desktop behaviour (canvas selection with a sheet
open, retarget via `selectShell`). React 19.2 supports `inert`; Tailwind 4 has `pointer-coarse:` (already used,
`PlacedItemMesh.tsx:753`).

### Blockers
- **B1 — Wrong height source for the keyboard case.** §3.1 sized snaps from `visualViewport.height`. On iOS Safari and
  Android Chrome ≥ 108 the soft keyboard shrinks only the visual viewport; the sheet is anchored to the layout viewport
  bottom, so its top would move down by the keyboard height and the search field would end up under the keyboard.
  It would also disagree with CameraRig, which frames into the canvas `size`. *Resolution (applied, §3.1/§3.3):* heights
  from the editor root's layout height via `ResizeObserver`; sheet root `absolute`, not `fixed`; search focus on a phone
  snaps to `full`; no recompute while an input in the sheet has focus.
- **B2 — Undo is unreachable right after a pick.** The phone bottom row (camera menu, undo/redo, `EditorShell.tsx:317`,
  `z-10`, ~60 px + safe area) sits entirely under even the `small` sheet (`z-20`, 104 px). The point of "drop to small
  so the change is visible" is to judge and correct it. *Resolution (applied, §3.3/§3.5):* `--editor-sheet-h` CSS
  variable on the editor root; the bottom row and the surface-placement hints lift by it at `small`;
  `lightingVisibleWindow` at small subtracts the lifted row. Playwright asserts the undo FAB is clickable after a pick.

### Should-fix
- **S1 — Snap reset rule was per-call-site.** Seven store actions write `sheet` directly; "set defaultSnap in every
  opener" will drift. Also, now that the rail is reachable with a sheet open, re-tapping the open tool must not snap
  a full sheet back to half. *Resolution (applied, §3.2):* one pure `nextSheetSnap` used by every writer, with a
  table test.
- **S2 — Rail dropdown under the sheet.** Phone rail is `z-10` (`ToolRail.tsx:100`); its dropdown
  (`DropdownMenu.tsx:116`, `z-20` inside the rail's stacking context) renders below a half/full sheet now that it can be
  opened. *Resolution (applied, §3.3):* opening a rail dropdown on a phone drops an open sheet to `small`. (Raising the
  phone rail to `z-30` was rejected: it would cover the right 60 px of a full sheet's content.)
- **S3 — Pick handlers for the 58-C retarget path.** No change needed, recorded for the implementer: canvas taps call
  `selectShell` → `shellTargets` (`editor.store.ts:2064-2070`) and must not touch `sheetSnap`.
- **S4 — Snap-driven reframe discards the user's orbit.** Adding the window to the reframe deps (`CameraRig.tsx:311`)
  snaps the camera back whenever the sheet settles. *Resolution (applied, §3.5):* reframe on snap change only if the
  user has not moved the camera since the last lighting frame. Owner question §7 Q7.
- **S5 — Fixed snap heights leave short panels half empty.** Today the panel is content-sized (`max-h-[78%]`); variant
  and cost sheets are short. *Resolution (applied, §3.3):* half/full capped at natural height; one "open" stop when
  natural ≤ half. This also changes `defaultSnap('cost') = 'full'` into "open at natural height".
- **S6 — Collapse-after-pick hurts keyboard/screen-reader users.** Inerting the list they are in after every pick
  forces re-navigation. *Resolution (applied, §3.4):* collapse only for pointer-initiated picks (`event.detail > 0`);
  the focus-to-handle rule stays as a safety net.
- **S7 — Equivalents reshuffle when page 2 arrives, and later pages are not globally ranked.** *Resolution (applied,
  §3.6):* render after ≤ 2 pages settle; no "Daha fazla" in the equivalents view; over 120 → footer + scoped full list.
- **S8 — Breadcrumb from the sparse tree would also drive chips/Geri.** `path` currently feeds `chipNodes` and Geri
  (`CatalogSheet.tsx:58-62`, `:178`). *Resolution (applied, §3.6):* separate `chipPath` (public) and `crumbPath`
  (sparse); a crumb is clickable only when its slug is in the public tree.
- **S9 — Scroll memory vs `keepPreviousData`.** During a key change the previous query's data is shown as placeholder;
  recording then stores an anchor under the new key. *Resolution (applied, §3.7):* skip recording while
  `isPlaceholderData`; chip/search changes within one mount scroll to top.
- **S10 — Existing test encodes the old reset contract.** `CatalogSheet.test.tsx:100` must be rewritten deliberately,
  not "kept green". *Resolution (applied, §3.7).*
- **S11 — Client-side ranking on ≤ 120 families: sound as v1, measure before deciding.** Verified: `GET /products` has
  no dimension filter or size sort (`product-query.dto.ts`, `products.service.ts:78-131`); `priceMin/priceMax`,
  `anchorType` and `allowsAnchor` are the only narrowing params and none proxies size. Card family swatches carry no
  dimensions (`ProductCardFamilyResponse`, `product.response.ts:58-65`), so the representative-only risk in §6 is real
  and cannot be fixed client-side. *Resolution:* keep §3.6 as v1. Before 60-E ships, read `total` for each leaf
  OBJECT category from live with `GET /products?category=<slug>&kind=OBJECT&has3d=true&pageSize=1` (read-only, no
  approval needed beyond the normal live-read rule). If any leaf category used by placed items exceeds 120, the
  dimension-range params (additive, optional, backward-compatible) are the right follow-up as a separate API task; that
  is §7 Q4.

### Nits
- **N1** — Async `OpeningProductPicker.pick` could collapse a different sheet opened during the await. *Applied:*
  `collapseSheetAfterPick(expected)`.
- **N2** — Anchor penalty compared against `R.anchorType`; the replacement must suit the item's current anchor `A`
  (a wall-mounted TV whose product's primary anchor is SURFACE). *Applied* in the score formula.
- **N3** — A weighted RMS ≤ ln 1.25 does not mean "every dim within ±25 %". *Applied:* group uses `max_i |r_i|`.
- **N4** — `small` safe-area: compute it in CSS (`calc(104px + env(safe-area-inset-bottom))`) and read the rendered
  height for `resolveSnap`, instead of reading `env()` from JS.
- **N5** — `role="slider"` with Enter/Space cycling is non-standard but harmless; keep ArrowUp/Down/Home/End as the
  documented contract and announce the new `aria-valuetext` (already implied by the slider role).
- **N6** — The variant sheet still closes after a phone swap with the comment "it covers the viewport"
  (`editor.store.ts:2594-2597`); with a half sheet that reason is gone. Keep behaviour for this task (§7 Q1 decides),
  but update the comment.
- **N7** — Part order is fine (A → B/C in parallel → D → E). 60-A is the largest commit; if review gets heavy, split it
  into A1 (snap model, store, `nextSheetSnap`, no-backdrop layout, `--editor-sheet-h`) and A2 (drag, slider, inert,
  focus).

### Owner decisions still needed
§7 Q1, Q2, Q4, Q6 (unchanged) and the new Q7 (keep the user's orbit on snap change). Nothing in this review changes a
public API, adds a dependency, or touches data.

## Implementation notes A–C

Implemented 2026-11-03 on `feature/editor-mobile-ux` (uncommitted; owner defaults Q1 small, Q2 half, Q5 full/half,
Q6 stay at small, Q7 keep the user's view).

- **Snap model** `apps/web/src/editor/sheets/sheetSnap.ts`: `snapHeights`, `resolveSnap` (optional capped `heights`
  argument; ties go to the lower stop), `defaultSnap`, `nextSheetSnap`, `lightingVisibleWindow`
  (`LIFTED_BOTTOM_ROW_PX = 60` at small). The file lives under `sheets/`, not `editor/`.
- **Store**: `sheetSnap`, `setSheetSnap` (in `VIEWER_ACTIONS`), `collapseSheetAfterPick(expected)`. Every writer of a
  non-null `sheet` goes through one `sheetPatch(s, sheet, newSession)` → `nextSheetSnap` (openSheet, openCatalog,
  startReplace, startReplaceCaptured, cancelWallPick, finishWallPick ×2, finishStructurePick ×2). Writers that only
  close (`sheet: null`) leave the snap alone, since it is ignored while closed. N6 comment updated.
- **Sheet.tsx**: no backdrop; `aria-modal="false"`; phone root `pointer-events-none absolute inset-x-0 bottom-0`, panel
  `pointer-events-auto` with a height style. `vh` is the editor root's layout height (ResizeObserver; not re-read while a
  text field in the panel has focus). Small = `calc(104px + env(safe-area-inset-bottom))`, measured from a hidden probe
  for `resolveSnap` (N4). Half/full are capped at the natural height (header + content `scrollHeight`); natural ≤ half
  gives two stops (small, full) and a stored `half` renders as `full`. Drag lives on the handle + title row (`touch-none`,
  pointer capture, 6 px threshold, rAF writes, 100 ms velocity window). Slider handle (44×44, `role="slider"`,
  Arrow/Home/End, Enter/Space cycle). Content `inert` at small, and focus moves to the handle. Content uses
  `overscroll-contain` and a safe-area bottom padding. X is `pointer-coarse:size-11`. `scrollRef` is a **callback ref**
  (the lint rule forbids writing to a prop object). `--editor-sheet-h` = settled phone height, `0px` on desktop/unmount.
- **Deviation (B1, broader):** focusing *any* text-entry field (search, text, number…) in a phone sheet raises it to
  full, not only the catalogue search, because dimension fields get the soft keyboard too.
- **B2**: the bottom row (`LIFTED_BOTTOM` in EditorShell) and the two recess hints in SurfacePlacementUI lift by
  `--editor-sheet-h` only while `sheet !== null && sheetSnap === 'small'`.
- **S2**: `DropdownMenu` gained `onOpen`; on a phone the tool rail's menu lowers an open sheet to small.
- **60-B**: `Swatches` (floor, wall, ceiling, structure finish, baseboard), `SurfaceCatalog.pick` and
  `OpeningProductPicker.pick` (the sheet is captured before the await, N1) collapse only when `event.detail > 0` (S6).
- **60-C**: CameraRig uses `lightingVisibleWindow(w, h, sheet ? sheetSnap : null)`. A separate effect reframes when the
  phone lighting snap changes, unless `userMovedSinceFrame` is set (by OrbitControls `onStart` and the zoom buttons,
  and cleared by each lighting reset frame).
- **60-C Q7 flake, root cause (2026-11-03).** The rig never moved the camera back. The drei `OrbitControls` is three-stdlib's,
  whose damping glide (`dampingFactor` 0.12 per *rendered frame*) runs on for ~1.3 s after the test swipe on a loaded
  emulator; the old stillness poll could pass on its first, immediate read and the glide finished inside the Home
  window (the "0.963" was the glide's end, not the pre-swipe angle). Two real rig faults were found on the way and fixed:
  1. The lighting frame slides its target with the camera (`sunHandleFrame`), often below the floor (y ≈ −0.9 at half).
     The pan clamp in `onChange` pulled it to y = 0 on the first change, so the user's first touch jumped the view
     (polar 1.233 → 1.268 in one move). `clampOrbitTarget` (cameraTransition.ts, unit-tested) widens the room box to
     include the target the rig last placed.
  2. A rig frame now ends any leftover damping glide first (`stopInertia`: one undamped `update()` inside
     `applyingPose`), so a swipe's inertia is not added on top of a flight and does not move the camera, or set
     `userMovedSinceFrame`, after it lands.
  The test waits on `cameraIdle` (camera unchanged for 10 consecutive rendered frames) instead of a fixed window.
- **Tests**: `sheetSnap.test.ts` (22, including the store-action table and collapse rules), `Sheet.test.tsx` (6),
  `OpeningProductPicker.test.tsx` (2, including N1), and one new case in `SurfaceCatalog.test.tsx`. Playwright
  `e2e/mobile-editor-ux.spec.ts`: 3 mobile tests (snaps/pick/undo/Tab-inert/S2; orbit + retarget; lighting half/small/Q7)
  and 1 desktop evidence test. Evidence: `docs/tasks/60-evidence/` (A–C files). Still open: the T1 real-device checklist.
- **Checks (2026-11-03)**: `pnpm lint` and `pnpm typecheck` are clean. Web vitest: 121 files, 1236 passed, 1 skipped.
  `mobile-editor-ux`: 3/3 on mobile, plus the desktop evidence test. Desktop regression (panels, lighting, replace-item,
  catalog, duplicate-and-door-arc, wall-selection, family-variants, opening-products, layout): 22 passed, 9
  mobile-only skipped. Mobile run of the same specs plus shell-selection: 15 passed. Five failed under load:
  - lighting:105 and shell-selection:175 passed when re-run alone.
  - replace-item:48 hit its 60 s limit at the last save. Re-run alone it passed 3/3 (21–27 s), against 15–26 s on
    reverted HEAD.
  - wall-selection:59 is known to time out on HEAD.
  - The new lighting Q7 check was flaky because of damping; it now waits for the camera to settle.
  The A–C evidence screenshots are in `docs/tasks/60-evidence/`.

### Review fixes (code + accessibility review, 2026-11-03)

1. **S5 natural cap.** Natural height = header + the content-sized inner wrapper's `offsetHeight` + the scroll box's
   vertical padding. The scroll box's `scrollHeight` equals its own height inside the sized flex box, so the cap never
   applied. The ResizeObserver watches the inner wrapper. The unit test spies `offsetHeight` on `[data-sheet-content]`
   only. Playwright now checks that the cost sheet of an empty design is under 0.5 × vh, with two stops.
2. **Paused release no longer flings.** `releaseVelocity(samples, releaseT)` in `sheetSnap.ts` adds the release point,
   keeps the last 100 ms and returns 0 with fewer than two samples. Unit tests added.
3. `lostpointercapture` ends a drag as cancelled. A second pointerdown during a drag is ignored.
4. **Q7 "user moved".** The flag is set in OrbitControls `onChange` outside the rig's own pose writes
   (`applyingPose`) and flights. A tap or an unmoved pinch no longer blocks a reframe. Sun-handle drags disable the
   controls, so they never set it. Playwright checks that a tap still reframes and that a swipe keeps the view.
5. The `focusout` rAF is cancelled on unmount. `lightingVisibleWindow` documents that it uses nominal heights on purpose.
6. A tap or click on the handle cycles to the next stop. The click that ends a drag is skipped (`dragged` flag).
7. **Focus.** Focus moved to the handle on collapse returns to the picked control when the sheet leaves small (if that
   control is still connected and focus is on the handle or body). The `detail > 0` heuristic is documented on
   `collapseSheetAfterPick`; a VoiceOver/TalkBack double-tap reports 1 and does collapse.
8. **No peek at small.** Small = the measured handle + title row (fallback 84 px) + `env(safe-area-inset-bottom)`. The
   content and the tabs wrapper are `invisible` and `inert` at small.
9. A visually hidden `aria-live="polite"` node announces "Panel yüksekliği: …" for snap changes not made on the handle.
10. **Close X.** It is labelled with `common.close` ("Kapat"/"Close"). 31 e2e lines that closed sheets through the X by
    "Vazgeç" now use `{ name: 'Kapat', exact: true }`. Other "Vazgeç" buttons (wall-pick banner, admin form, reviews,
    recess) are untouched.
11. The small valuetext is "Küçük (içerik gizli)" / "Small (content hidden)".
12. Escape with focus on the handle closes the sheet (`editorShortcuts.test.tsx`).

## Implementation notes D–E

Implemented 2026-11-03 on `feature/editor-mobile-ux` on top of ad52f179 (uncommitted). Owner defaults: Q3 memory per
browser tab until reload; Q4 client-side ranking only, no API change.

- **60-D memory** `apps/web/src/editor/catalogMemory.ts`: two module `Map`s (`nav`, `scroll`) + `resetCatalogMemory()`.
  `CatalogSheet` takes its initial sub-category, search and "Montelenebilir" from `nav[entryKey]` and writes back on
  change; `catalogSession` stays the remount key (store comment unchanged in meaning: a reopen remounts, memory restores).
  Scroll memory lives in `useCatalogScrollMemory` (CatalogSheet.tsx): rAF-throttled passive `scroll` listener on the
  Sheet's `scrollRef` box records the first visible card (`data-product-id`), its offset, `scrollTop` and the page count;
  also when the page count changes and on unmount (layout cleanup, DOM still attached, key/pages from refs of the data
  actually shown). Nothing is recorded while `isPlaceholderData` (S9) or while a restore is pending. Restore runs once per
  mount: `fetchNextPage` until the saved page count (cap `MAX_RESTORE_PAGES = 5`), then the anchor card is put back at its
  offset (fallback `scrollTop`). `wheel`/`touchstart`/`pointerdown`/`keydown` on the box cancel a pending restore. Any
  query or view change inside one mount scrolls to the top. `useInfiniteProducts(query, options)` gained an optional
  second argument; the editor catalogue passes `staleTime 5 min`, `gcTime 30 min` (other callers unchanged).
- **Deviation:** the replace entry key is `replace-all:<anchor>:<branch>`, not `replace-all:<anchor>`, so a captured
  object's starting branch is never replaced by an item replace's remembered category.
- **S10:** `CatalogSheet.test.tsx:100` was rewritten to "a new catalog session restores navigation per entry key; another
  rail branch starts from its own memory". `:203` (new rail branch resets the chip) is unchanged and green.
- **60-E** `apps/web/src/editor/equivalents.ts`: `equivalenceScore` / `isSimilarSize` / `rankEquivalents` exactly as §3.6
  (ε 0.01 m, weights 1/0.6/0.8, anchor penalty against the item's current anchor with the product's primary anchor as
  fallback (N2), light price term skipped at 0, `max_i |r_i| ≤ ln 1.25` grouping (N3), id tie order). EditorShell passes a
  `reference` (placed product's dims/category/price/anchor, or the captured box with its capture branch).
  CatalogSheet in replace mode with a reference category shows the tablist "Benzerleri | Tüm katalog" (SurfaceCatalog
  pattern, arrow/Home/End keys). `EquivalentsList` queries the reference category with `allowsAnchor`, `pageSize 60`,
  auto-loads page 2, shows a skeleton until settled (S7), groups "Benzer boyut" / "Aynı kategoride", has no "Daha fazla",
  and above 120 shows a "closest of the first 120" footer with a button to the full list scoped to the category. Empty →
  note + "Tüm kataloğu göster". The equivalents search is its own (fresh each open, not remembered); chips, Geri and
  Montelenebilir show only in the full list. Without a reference category the sheet opens on today's list without tabs.
- **Breadcrumb:** `<nav aria-label="Kategori yolu"><ol>` from the sparse tree (falls back to the public tree while it
  loads); ancestors in the public tree are ≥ 44 px buttons that switch to "Tüm katalog" at that category; thin ancestors
  are text; the last segment has `aria-current="page"`. `chipPath` (public) still drives chips and Geri (S8).
- i18n: `catalog.breadcrumb`, `catalog.equivalents.*` (tr/en).
- **Category sizes (S11), local API 3610 only, read-only** (`GET /api/v1/products?category=<slug>&kind=OBJECT&has3d=true&pageSize=1`,
  129 tree nodes, 111 leaves): whole catalogue 36 OBJECT products with 3D; largest leaves `pencere` 3, `kapi` 3, `perde` 3;
  largest branches `oturma-grubu` 7, `aydinlatma` 7; no leaf above 120 (the local DB is the small seed). The live
  measurement S11 asks for (≈ 7,500 ABO import) was not done here (no live access in this task) and is still required
  before deciding Q4.
- **Tests:** `equivalents.test.ts` (6), `catalogMemory.test.ts` (3), `CatalogSheet.memory.test.tsx` (8: scroll restore
  after remount, page refill capped at 5, user scroll cancels restore, placeholder not recorded + chip change to top,
  equivalents request/order/tabs, page 2 + capped footer + scoped full list, sparse breadcrumb with public-only buttons,
  no-category fallback). `capturedEdits.ui.test.tsx` now expects the second (options) argument and resets the memory.
  Playwright `mobile-editor-ux.spec.ts`: two new mobile tests (60-D restore + add/delete + search memory; 60-E
  equivalents, breadcrumb, tabs, swap). Evidence: `replace-equivalents-mobile.png`, `replace-full-catalog-mobile.png`,
  `catalog-scroll-restored-mobile.png`.
- **Checks (2026-11-03):** `pnpm lint` and `pnpm typecheck` are clean. Web vitest: 124 files, 1256 passed, 1 skipped.
  `mobile-editor-ux` on mobile: 5/5 (3 A–C + 2 new). Desktop: catalog, catalog-shortcuts, replace-item, family-variants,
  panels and mobile-editor-ux: 8 passed, 11 mobile-only skipped, plus catalog-shortcuts:3, which timed out at its 30 s
  limit on the final "Geri" click three times in a row (in the combined run and twice alone). It then passed 4 times in a
  row (9–16 s, once with `--timeout=90000`). Not verified against HEAD; it passed in the first desktop run of this code.

### Review fixes D–E (code + web/editor review, 2026-11-03)

1. **Fetch errors.** A failed page 2 is not retried in a loop: the equivalents settle with page 1, and the scroll
   restore falls back to the saved `scrollTop` (`isFetchNextPageError` gates both). A failed first equivalents page shows
   the error text and "Tüm kataloğu göster". A failed first page clears a pending restore.
2. **Replace "Tüm katalog" scroll.** The restore is armed the first time the full list becomes active, not at mount, so
   switching to that tab restores its scroll. The switch's scroll to the top cannot overwrite the stored entry while the
   restore is pending.
3. **Focus.** After a breadcrumb ancestor or "Tüm kataloğu göster", focus moves to the "Tüm katalog" tab (in add mode,
   without tabs, to the new current crumb, `tabIndex=-1`).
4. **Announcement.** A visually hidden `role="status"` node in the equivalents view says "Yükleniyor…", then
   "Benzer boyut: N, Aynı kategoride: M ürün", the empty text or the error.
5. A search with no match says "Aramanızla eşleşen ürün yok."; the search placeholder in that tab is "Benzerlerde ara".
6. The equivalents search is debounced (250 ms, new `lib/useDebouncedValue.ts`). While a new search loads, the previous
   ranking stays visible, dimmed and `aria-busy`.
7. Breadcrumb: only the crumb buttons are 44 px tall, with 8 px side padding; the text segments are not.
8. Section heading ids come from `useId`. The new tabs and the SurfaceCatalog tabs have a `focus-visible` ring.
9. The tab label is "Benzer ürünler" ("Similar products").
10. The price part of the score is called the "light price term" (code, test, this spec): 0.05 · |ln price ratio|.
11. The scroll memory key includes the mode (`{ mode, ...query }`).
12. Desktop panels are unchanged (the floor panel has no breadcrumb), so `panel-desktop-unchanged.png` and the other
    A–C screenshots are kept as committed. The D–E screenshots were retaken.

**Stretchable items:** replace ranks against the catalogue dimensions of the placed product (`products[productId]`),
not a per-item stretched size, so a stretched radiator or worktop is compared at its catalogue size.


**Checks after the review fixes (2026-11-03):**
- `pnpm lint` and `pnpm typecheck` are clean. Web vitest: 124 files, 1262 passed, 1 skipped.
- `mobile-editor-ux` on mobile: 5/5, plus 1 desktop-only test skipped.
- Desktop (catalog, catalog-shortcuts, replace-item, family-variants, panels, mobile-editor-ux): 8 passed, 11 mobile-only skipped, and catalog-shortcuts:3 failed.
- **catalog-shortcuts:3 is pre-existing.** It times out at 30 s on a chip click, and fails on HEAD too:
  - It was run as `catalog.spec` + `catalog-shortcuts`, 3 times each.
  - Working tree: failed 3/3.
  - ad52f179: failed 2/3.
  - For the HEAD runs, only the changed `apps/web/src` files were checked out to ad52f179 for a moment, then restored from a tar backup.

## Owner decision 2026-11-03: infinite scroll

Owner: "When I scroll, it should bring more products." Applies to both catalogue lists of the editor sheet: the full
list ("Tüm katalog" and the add-mode catalogue) and the "Benzer ürünler" equivalents view. It supersedes the S7 rule
"no Daha fazla in the equivalents view" and the 120-family cap with its "closest of the first 120" footer.

**Design**
- `sheets/LoadMoreFooter.tsx`: a 1 px sentinel below the cards, observed by an `IntersectionObserver` whose root is the
  sheet's scroll box (`Sheet.scrollRef`) with `rootMargin: 0px 0px 100% 0px` (one scroll-box height ahead). An observer
  only exists while a fetch is allowed: a next page exists, nothing is fetching, the last page did not fail, and the
  list is not placeholder data (keepPreviousData during a chip/search change). Each observer instance disconnects
  itself before its single `fetchNextPage({ cancelRefetch: false })`, so a fetch is never doubled; when the fetch
  settles (or the page count changes, which also covers a batched render that never showed `isFetching`) a new observer
  re-checks, so loading continues until the sentinel is a screen out of view.
- After a failed page the auto-load stops; the footer shows "Diğer ürünler yüklenemedi." and "Tekrar dene". Otherwise a
  visible "Daha fazla göster" button stays as the keyboard / screen-reader / no-IntersectionObserver fallback; it is
  `aria-disabled` (not `disabled`) while loading so focus is not lost.
- "N ürün daha yüklendi" (`catalog.loadedMore_one/_other`) is announced in a polite status node: in the full list a new
  sr-only `role="status"`, in the equivalents view the existing status node (it replaces the summary after a load).
  The first non-zero count of a list (first page, first equivalents ranking) is not announced as an addition.

**Equivalents ranking without reshuffling** (`rankEquivalentPages` in `equivalents.ts`)
- The first batch (pages 1–2 of 60, auto-loaded as before) is ranked as a whole into "Benzer boyut" / "Aynı kategoride"
  and rendered only once settled (S7 unchanged for the first screen).
- Every later page is ranked **within itself** (its similar-size cards first, then the rest, same score) and appended
  in page order in a third section "Daha fazla sonuç", after everything already shown. A card id already shown is
  dropped (offset pagination can repeat a card if the catalogue changes between requests).
- If page 2 failed, the list settles with page 1 as its first batch (remembered per search); a successful retry appends
  page 2 as a continuation instead of reshuffling.
- **Trade-off:** ranking is exact only inside the first 120 families; a better match on page 3+ appears lower than a
  worse one from the first batch (in the continuation section, not merged into "Benzer boyut"). Appending into the
  first groups was rejected: inserting into "Benzer boyut" would push "Aynı kategoride" down under the user's finger.
  A server-side dimension filter or size sort on `GET /products` (§3.6, needs owner approval, §7 Q4) would make the
  ranking global; it remains a separate API task.

**Scroll memory (60-D) with auto-loaded pages**
- Pages added by scrolling are recorded like "Daha fazla göster" pages (the page-count effect records them).
- `MAX_RESTORE_PAGES` raised from 5 to **10** (400 cards), since scrolling reaches deeper lists; beyond it the raw
  `scrollTop` is the fallback and the sentinel loads the rest. The restore loop uses `cancelRefetch: false` too, so it
  and the sentinel share one in-flight request.
- Nothing is recorded and nothing auto-loads while the list shows placeholder data (S9 unchanged).

**Implementation notes**
- Files: `sheets/LoadMoreFooter.tsx` (new: `useAutoLoadMore`, `useLoadedMoreCount`, `LoadMoreFooter`),
  `sheets/CatalogSheet.tsx` (both lists use the footer; `useCatalogScrollMemory` returns `{ scrollRef, box }`),
  `equivalents.ts` (`rankEquivalentPages`), `catalogMemory.ts` (cap 10), tr/en keys `catalog.loadedMore_*`,
  `catalog.loadMoreError`, `catalog.equivalents.more`; `catalog.equivalents.capped` removed. No API change.
- Tests: `equivalents.test.ts` (+1: continuation order, duplicate drop, short first batch); `CatalogSheet.memory.test.tsx`
  (cap 10; the S7 test rewritten without the cap; +6: one fetch per sentinel and none while fetching, stop at end and
  after an error with retry, no auto-load on placeholder data, memory records/restores auto pages, equivalents append
  without moving shown cards, retried page 2 appended). Playwright `mobile-editor-ux.spec.ts` (mobile): the full
  catalogue's listing is route-mocked to 5 pages of 40 cloned cards; CDP touch swipes alone load page 2, no page is
  requested twice, and the status announces it. Evidence: `60-evidence/catalog-infinite-scroll-mobile.png`. The look
  of `catalog-scroll-restored-mobile.png` did not change (only a 44 px button height), so it was not refreshed.

## 60-F: customization panel restructure (z8tj1hub68)

Owner requests 2026-11-03 (parent z8tj1hu4cd). Drafted against the working tree on `feature/editor-mobile-ux`, which
still holds the uncommitted 58 Addendum D (ceiling selection) and 60 infinite-scroll work; 60-F starts only after both
are committed, because it edits the same files (`ShellSelectionToolbar.tsx`, `shellSelection.ts`, e2e specs).

### F.1 Current behaviour (verified)
- **Ceiling has its own sheet.** `Sheet` union has `'ceiling'` (`editor.store.ts:131`); the Özelleştir menu lists it as
  a tool (`chrome/ToolRail.tsx:28`); `EditorShell.tsx:317` mounts `RoomSheet` for it; `RoomTab`/`ROOM_TAB_LABEL`
  (`sheets/StyleSheets.tsx:58-69`) and `RoomSheet` (`:1419`) render `CeilingTab` (`:368-384`): material only (wall
  library + legacy ceiling swatch, `SurfacePicker target="CEILING"`). Addendum D's toolbar "Malzeme" calls
  `openSheet('ceiling', { target: selection })` (`ShellSelectionToolbar.tsx:77-82`). No keyboard shortcut opens a
  sheet (`editorShortcuts.ts` handles only Escape/Delete).
- **Ceiling height and dropped ceiling are not in the ceiling sheet**: they are in `DimensionsTab` (`sheets/DimensionsTab.tsx:134,142-144,405+`),
  saved through PATCH /rooms with "Ölçüleri kaydet" (`:596-611`). They stay there (room geometry, draft-then-save,
  validated with floor/raised areas); F does not move them.
- **Wall sheet targets.** `WallTarget = number | 'all' | 'structure:<id>'` (`editor.store.ts:115`); `WallTab`
  (`StyleSheets.tsx:218-281`) renders "Duvar seç", chips Tüm duvarlar / Duvar n / Kolon n / İç duvar n, then one
  `SurfacePicker target="WALL"` and `BaseboardSection` (`:279`). `openSheet('wall')` resets the target to `'all'`
  (`editor.store.ts:2089`) and `shellTargets` maps a wall/structure selection to it (`shellSelection.ts:53-58`);
  `setWallTarget` moves a wall/structure shell selection with the chip (`editor.store.ts:2124-2135`).
- **Baseboard** lives in the wall sheet (`StyleSheets.tsx:284-365`; scene data, live commit with undo).
- **"Odayı özelleştir"** is the menu item that opens sheet `'room'` (`ToolRail.tsx:128-139`), i.e. `DimensionsTab`, titled
  "Ölçüler" (`StyleSheets.tsx:62`). `DimensionsTab` renders nothing without `room`/`roomId` (`DimensionsTab.tsx:155`).
- **"Kütüphaneye dön"** (`sheets/SurfaceCatalog.tsx:74-85`): shown only while the *current surface* is a catalogue
  product; a click both writes the fallback `{ key }` (drops the product) and switches the tab to Kütüphane. Why it
  "works once, then disappears": after the click the surface has no `productId`, so the button is gone; going back to
  Katalog does not bring it back until another product is applied. In the wall sheet the same `SurfacePicker`
  instance is reused across chips, so the button also appears/vanishes per chip while the tab stays. It is a hidden
  "remove product" that duplicates Kütüphane tab + swatch pick (a swatch pick writes `{ key }`, `editor.store.ts:2903-2913`, `:2962`).
- **Surface catalogue memory (request 4): none.** Tab: local `useState` seeded from `current.productId`
  (`SurfaceCatalog.tsx:25-27`); search: local (`:99`); library group chip: local (`StyleSheets.tsx:186`); no category
  chips; no scroll memory (`useCatalogScrollMemory` is private to `CatalogSheet.tsx:644`); "Daha fazla" is a button,
  not `LoadMoreFooter`. A pick only drops the phone sheet to small (`SurfaceCatalog.tsx:122`, `StyleSheets.tsx:135`;
  owner confirmed: small, not close), which does not unmount, so state survives a pick; it is lost on close/reopen,
  on switching rail tools and (after F2) on switching between wall and ceiling targets.

### F.2 Target behaviour
1. The menu has no "Tavan" tool. The wall sheet's chip row is Tüm duvarlar, Duvar 1…n, **Tavan**, Kolon/İç duvar n.
   "Tavan" shows the ceiling picker (wall library + legacy swatch, Kütüphane/Katalog with `surfaceTarget=CEILING`).
   Selecting the ceiling in 3D and tapping "Malzeme" opens the wall sheet on the Tavan chip; with the wall sheet open,
   a canvas ceiling pick moves the chip to Tavan; choosing Tavan with a wall/structure selected moves the selection to
   the ceiling (and Duvar n with the ceiling selected moves it to that wall), as walls do today.
2. Baseboard (switch, height, thickness, colour) is in "Odayı özelleştir", in its own section below "Ölçüleri kaydet",
   applied live with undo as today; it is no longer in the wall sheet.
3. "Kütüphaneye dön" is gone. The Kütüphane/Katalog tabs only switch the list; picking a library swatch replaces a
   catalogue product; the "no longer for sale" note stays.
4. Per surface target (FLOOR / WALL / CEILING), for the browser-tab session like 60-D: the Kütüphane/Katalog tab,
   the catalogue search, the library group chip and the scroll position are kept after a pick and restored on reopen.

### F.3 Design
- **Store/types.** `WallTarget` gains `'ceiling'`; `'ceiling'` leaves `Sheet`, `RoomTab`, `ROOM_TAB_LABEL`, `TOOLS`
  and the `EditorShell` condition (type errors then list every leftover). `shellTargets('wall', {kind:'ceiling'})` →
  `{ wallTarget: 'ceiling' }`. `setWallTarget` follows the selection for `wall | structure | ceiling` shells
  (`'ceiling'` ↔ `{kind:'ceiling'}`; `'all'` still clears). Toolbar: `openSheet('wall', { target: selection })`.
  `startWallPick` unchanged. No scene/schema/API change; designs are unaffected. *(Review B1: `setWallTarget` gets an
  explicit `'ceiling'` branch before the `wallTarget as number` cast; `'all'` also clears a ceiling selection.)*
- **WallTab.** Extract `CeilingTab`'s body into `CeilingPicker`, rendered when `target === 'ceiling'`; otherwise the
  current wall/structure picker. Give the picker `key={surfaceTarget}` so WALL ↔ CEILING remounts it (fresh query,
  memory-restored tab). "Duvar seç" stays (it picks walls). *(Owner Q1 + review S1: sheet title and menu item use a new
  key `editor.wallsAndCeiling` "Duvar ve tavan" / "Walls and ceiling"; `editor.wall` stays for other uses. The `current`
  / `apply` computation branches on `'ceiling'` first.)*
- **Baseboard.** `RoomSheet` renders `<BaseboardSection />` after `<DimensionsTab />` for tab `'room'` (sibling, so it
  shows even when `DimensionsTab` returns null), with a top border, its heading, and a short hint that it applies at
  once (`editor.baseboardLiveHint`), so it is not read as part of the "Ölçüleri kaydet" draft. Room sheet title becomes
  "Odayı özelleştir" (`editor.customizeRoom`) since it is no longer only dimensions (Q2).
- **Return to library.** Delete `SurfaceCatalog.tsx:74-85` and `editor.surfaceProducts.returnToLibrary` (tr/en).
- **Surface memory.** `catalogMemory.ts`: `surfaceNav: Map<'surface:'+target, { segment, q, group? }>` read as initial
  state by `SurfacePicker`, `SurfaceCatalog` and `WallMaterialPicker` (group only for WALL/CEILING); remembered segment
  wins over the `productId` default. Scroll: move `useCatalogScrollMemory` to `sheets/useCatalogScrollMemory.ts`
  (unchanged logic), use it in `SurfaceCatalog` keyed by `catalogQueryKey({surface: target, q})` with
  `data-product-id` on its cards; the library tab stores raw `scrollTop` per `surface-lib:<target>:<group>`. `RoomSheet`
  passes a `scrollRef` to `Sheet` (prop exists, `Sheet.tsx:27,56`) down to the active picker. `resetCatalogMemory`
  clears the new maps. *(Superseded in part by review B2/B3/S4: the hook takes the scroll box as a parameter instead of
  owning the ref; the batch query must not blank the grid; the structures card picker opts out of scroll memory.)*
- **i18n (tr/en).** Remove `editor.surfaceProducts.returnToLibrary`; add `editor.baseboardLiveHint`
  ("Süpürgelik değişiklikleri hemen uygulanır." / "Baseboard changes apply immediately."). Chip reuses `editor.ceiling`.

### F.4 Parts (one reviewable commit each)
- **F1** Remove "Kütüphaneye dön" (+ unit/e2e migration).
- **F2** Ceiling into the wall sheet: types, store, toolbar, rail, `WallTab`/`CeilingPicker`, tests/e2e below.
- **F3** Baseboard to "Odayı özelleştir" + room sheet title.
- **F4** Surface memory (tab/search/group, then scroll via the shared hook). *(Split by review S5 into F4a nav memory,
  F4b batch fix + LoadMoreFooter auto-load (Q4), F4c scroll memory; F4b/F4c only after the 60 infinite-scroll commit.)*

### F.5 Test migration and plan
- **Migrate.** `SurfaceCatalog.test.tsx:110,124` (revert via library swatch, not the button);
  `e2e/surface-products.spec.ts:153`; `ShellSelectionToolbar.test.tsx:96` (`sheet:'wall', wallTarget:'ceiling'`);
  `sheetSnap.test.ts:76` (drop `'ceiling'`); `e2e/ceiling.spec.ts:43-52,120` and `e2e/panels.spec.ts:56` (Duvar →
  Tavan chip); `e2e/wall-selection.spec.ts:297-308` (Tavan swatch check under the chip); `e2e/shell-selection.spec.ts:349-364`
  (dialog "Duvar", Tavan chip `aria-pressed`); `e2e/baseboard.spec.ts:29-30` (open "Odayı özelleştir")
  *(line numbers wrong and list incomplete: see review S2)*;
  `e2e/ceiling-elevation.spec.ts:51,103`, `raised-floor.spec.ts:58`, `room-resize-host-pick.spec.ts:123` (title "Ölçüler"
  → "Odayı özelleştir", only if Q2 is yes).
- **Vitest new.** `shellSelection.test.ts`: `shellTargets('wall', ceiling)`; store: `setWallTarget('ceiling')` with a
  wall selected selects the ceiling and back; `openSheet('wall', {target:{kind:'ceiling'}})`; WallTab: Tavan chip shows
  the CEILING picker and `setCeiling` writes `scene.ceiling` (legacy key swatch visible), wall picks untouched;
  RoomSheet `'room'`: baseboard section renders with and without `roomId`; SurfacePicker: no return button, switching
  tabs never commits; memory: tab/search/group restored after unmount per target, WALL and CEILING independent, scroll
  anchor restored (mirrors `CatalogSheet.memory.test.tsx`).
- **Playwright (mobile 390×664 + desktop 1280 regression)**: menu has no "Tavan"; 3D ceiling → Malzeme → wall sheet on
  Tavan, catalogue pick drops the sheet to small and the ceiling changes; baseboard toggled from "Odayı özelleştir",
  undo works, wall sheet has no baseboard; surface Katalog tab + search + scroll survive a pick and a close/reopen.
  Full `apps/web` vitest, typecheck, lint, and the touched e2e files on both projects (E2E ports per AGENTS.md).
- **Evidence** under `docs/tasks/60-evidence/`: `wall-sheet-ceiling-chip-mobile.png`,
  `customize-room-baseboard-mobile.png`, `surface-memory-restored-mobile.png`, plus desktop `wall-sheet-ceiling-chip-desktop.png`.

### F.6 Risks
- Discoverability: users who look for "Tavan" in the menu. Mitigation: chip label is plain "Tavan"; Q1 offers a
  "Duvar ve tavan" title.
- Mixed save models in the room sheet (draft dims vs live baseboard): separated section + hint; reviewer to check
  that "Ölçüleri kaydet" never touches the scene and undo never touches the room.
- Remounting the picker on WALL ↔ CEILING resets in-flight search unless memory (F4) lands; F2 alone loses it (acceptable).
- Old links/state with `sheet: 'ceiling'`: none persisted (only measurement/quality prefs use localStorage,
  `editor.store.ts:294-297`), so nothing to migrate.
- Conflict with the uncommitted 58-D/60 infinite-scroll diff: start after those commits.

### F.7 Open questions for the owner
1. Wall sheet title and menu label: keep "Duvar", or rename to "Duvar ve tavan"? Chip position: after the room walls
   (proposed) or last, after columns?
2. Rename the room sheet title "Ölçüler" → "Odayı özelleştir" now that it holds baseboard too?
3. Baseboard section position: below "Ölçüleri kaydet" (proposed) or at the top of the sheet?
4. Should the surface catalogue also get infinite scroll (LoadMoreFooter) like the product catalogue, or keep its
   "Daha fazla" button?

**Review fixes (infinite scroll, 2026-11-03)**
1. **One stable button.** The footer renders a single button whose label switches ("Daha fazla göster" / "Yükleniyor…"
   / "Tekrar dene"); the error text is a sibling. After a button-triggered load, focus moves to the first new card's
   button (`[data-product-id]` at the previous card count), so focus never falls to the body when the button goes away
   on the last page.
2. **Announcements only for user loads.** `useLoadMore` (replaces `useAutoLoadMore`/`useLoadedMoreCount`) marks a
   pending load when the sentinel or the button triggers it and clears it when the new cards arrive (announce), the
   list changes, or the fetch fails. A scroll-restore refill or a background refetch is never announced.
3. The button is `aria-disabled` while anything fetches (also a background refetch, which would otherwise swallow the
   click under `cancelRefetch: false`), and its action waits.
4. The full list drops a card id repeated on a later page (`uniqueById`, the same first-wins rule as the equivalents).
5. **Equivalents placeholder.** While a new search loads, the dimmed list is the last settled view (its pages and its
   first-batch size), ranked exactly as shown; placeholder pages are not re-ranked with the new search's batch size.
6. **No auto-load at small.** On a phone, while `sheetSnap === 'small'` (content hidden and inert) no observer exists.
- Tests: `CatalogSheet.memory.test.tsx` +5 (button focus + announcement, restore refill not announced, aria-disabled
  during a background refetch, repeated card shown once, no auto-load at small, stable dimmed equivalents).

### 60-F owner decisions (2026-11-03)
- Q1: the wall sheet and its menu entry become "Duvar ve tavan" / "Walls and ceiling"; chip order Duvar 1…n, Tavan, then columns/interior walls.
- Q2: the room sheet title becomes "Odayı özelleştir" (same as the menu item); dimensions on top, skirting as its own section below "Ölçüleri kaydet".
- Q3: skirting section sits below "Ölçüleri kaydet".
- Q4: the surface catalogue (Katalog tab) also auto-loads on scroll, reusing LoadMoreFooter, with the button kept as keyboard fallback.
- After a pick the sheet drops to small (confirmed again; not close).

### 60-F architect review: resolutions

Reviewed 2026-11-03 against the working tree (uncommitted 58-D ceiling selection + 60 infinite scroll present;
`LoadMoreFooter.tsx` mid-edit, so only its exported `useLoadMore(query, root, listEnabled, listKey, shownCount)` /
`LoadMoreFooter` contract is relied on). F.1 claims verified: `editor.store.ts:115,131,2089,2124-2135`,
`ToolRail.tsx:28,128-139`, `EditorShell.tsx:317`, `StyleSheets.tsx:58-69,218-384,1419`, `ShellSelectionToolbar.tsx:77-82`,
`SurfaceCatalog.tsx:25-27,74-85,99,122`, `shellSelection.ts:53-58`, `DimensionsTab.tsx:155,596-611`, store `:2903-2913,2962`.
Entry points to sheet `'ceiling'` are exactly: `Sheet` union, `RoomTab`/`ROOM_TAB_LABEL`, `RoomSheet` switch, `TOOLS`,
`EditorShell` condition, toolbar. Not entry points (checked): deep links (`useEditorDeepLink.ts:16-17` only
`dimensions|openings|structures`), keyboard shortcuts, persisted state, sheetSnap defaults (no per-sheet table), viewer
actions (`openSheet` maps to null in read-only), analytics (none in the editor).

**Blockers**
- **B1 `setWallTarget('ceiling')` would select a wall `NaN`.** `editor.store.ts:2134` casts any non-structure target to
  `number`; with a wall selected, `'ceiling'` becomes `{kind:'wall', index:'ceiling'}`. Resolution: branch first —
  `'ceiling'` → `selectedShell: {kind:'ceiling'}` when the current shell is wall/structure/ceiling; `'all'` clears a
  wall/structure/**ceiling** selection; a number/structure target with a ceiling selected moves the selection (extend the
  `shell?.kind` guard at `:2130` with `'ceiling'`). Same in `WallTab` (`StyleSheets.tsx:235-243`): check
  `target === 'ceiling'` before `scene.walls.find(...)`/`setWall`, never fall through to `setWall(material, undefined)`
  (that would repaint every wall).
- **B2 Surface catalogue grid blanks on every page (fatal with Q4 auto-load).** `SurfaceCatalog.tsx:105-110` keys the
  batch query by *all* ids; each new page gives a new key with no placeholder, so `full` is empty, every card returns
  null, the grid collapses, the sentinel enters view and the next page loads → cascade through every page, and the
  scroll position jumps. Resolution (F4b): one batch query per page (`useQueries`, key = that page's ids) or
  `placeholderData: keepPreviousData` and render cards from the previous map; `useLoadMore` `listEnabled` also requires
  the batch for the shown pages to be settled. `shownCount` = listing card count (not the filtered count), otherwise a
  page whose products are all filtered out (unavailable / other target) leaves `pending` unresolved. Put
  `data-product-id` on the card wrapper `div` (anchor + focus-after-button need it). Replace the bare "Daha fazla" button
  (`:225-228`) with `LoadMoreFooter`; reuse `catalog.loadedMore_*`, `catalog.loadMoreError`.
- **B3 The scroll hook cannot be "moved unchanged".** `useCatalogScrollMemory` *creates* the box ref
  (`CatalogSheet.tsx:676-680`) that `CatalogSheet` passes to its own `Sheet`; a child picker cannot hand a ref up to
  `RoomSheet`'s `Sheet`. Resolution: `RoomSheet` owns `const [box, setBox] = useState<HTMLDivElement|null>(null)`, passes
  `scrollRef={setBox}` to `Sheet` and provides `box` via a small `SheetScrollBoxContext`; the moved hook takes
  `box: HTMLElement | null` as a parameter (CatalogSheet adapts the same way). Logic otherwise unchanged.

**Should-fix**
- **S1 Q1 not reflected in the body.** New i18n key `editor.wallsAndCeiling` ("Duvar ve tavan" / "Walls and ceiling")
  for `TOOLS` and `ROOM_TAB_LABEL.wall`; do not rename `editor.wall`. Every exact `'Duvar'` menu/dialog locator breaks.
- **S2 Test migration list (complete, verified by grep).** Add: `shellSelection.test.ts:125-126` (drop `shellTargets
  ('ceiling', …)`; `('wall', ceiling)` → `{wallTarget:'ceiling'}`); `e2e/editor.spec.ts:228` (keyboard order
  Zemin → "Duvar ve tavan"); `e2e/interior-walls.spec.ts:111-112`; `e2e/wall-selection.spec.ts:53-54` and `:297-308`
  (list becomes Zemin, Duvar ve tavan, Kapı & pencere, Aydınlatma; the "Sıcak beyaz" first-swatch check moves under the
  Tavan chip); `e2e/surface-products.spec.ts:128` (`openPanel(page,'Duvar')` is exact) and `:153`;
  `e2e/ceiling.spec.ts:43-52,119-121`; `e2e/panels.spec.ts:56`; `e2e/baseboard.spec.ts:58-59,106,150-151` (not 29-30;
  open "Odayı özelleştir", scope to the baseboard section); `e2e/shell-selection.spec.ts:210,363-364`;
  `e2e/mobile-editor-ux.spec.ts:241` (non-exact, passes but rename for clarity); title "Ölçüler":
  `ceiling-elevation.spec.ts:51,103`, `raised-floor.spec.ts:58`, `room-resize-host-pick.spec.ts:123` (Q2 is yes).
  Unit: `ShellSelectionToolbar.test.tsx:89-96`, `sheetSnap.test.ts:76`, `SurfaceCatalog.test.tsx:110,124`,
  `Sheet.test.tsx:175` (wall tab: chip lookup by text still works; add a Tavan chip case). `RoomGeometryGuards.test.tsx`
  tab `'room'` still finds the first `input[type=number]` (baseboard uses `range`) — keep, add no assertion change.
- **S3 Two save models in one sheet.** Keep BaseboardSection a *sibling* after `DimensionsTab` (as designed) so the dims
  draft and "Ölçüleri kaydet" never include it; it writes only `scene.baseboard` via `commit` (undo), dims write only the
  room via PATCH. Add a vitest: toggling baseboard leaves the dims draft inputs untouched and `update` not called; dims
  save leaves `past` length unchanged. Note: a baseboard colour pick goes through `Swatches` and drops the phone sheet to
  small (`StyleSheets.tsx:135`) — consistent with the owner rule; the dims draft survives because small does not unmount
  (assert in the test). Read-only: the room sheet never opens (`openSheet` → null), no extra gate needed.
- **S4 Surface memory keys.** Nav: `surface:FLOOR`, `surface:WALL`, `surface:CEILING` — one per target, shared by all
  wall chips (owner's request is per surface type; per wall would make the tab jump between chips). The structures card
  picker (`StyleSheets.tsx:1421-1428`, rendered inside one expanded card of a multi-card sheet) uses `surface:STRUCTURE`
  for nav and **no** scroll memory (restoring a sheet scroll there would move the card list). `WallMaterialPicker` gets a
  `memoryKey` prop for its group chip (it does not know its target today). Library raw `scrollTop` is recorded only by a
  component mounted with the library tab, so catalogue and library recorders never write the same key.
- **S5 Part order.** F1 (independent) → F2 → F3 (independent of F2, may swap) → F4a nav memory → F4b batch fix +
  auto-load → F4c scroll memory. F4b/F4c start only after the 60 infinite-scroll commit lands (shared `LoadMoreFooter`,
  hook move touches `CatalogSheet.tsx`).

**Nits**
- **N1** "Kütüphaneye dön" removal loses nothing: it wrote `{ key: current.key }`, the same explicit material a library
  swatch pick writes (`setFloor/setWall/setCeiling/setStructureMaterial`); structures keep their own reset
  (`StructuresTab.tsx:452`). The exact pre-product fallback is not highlighted (current is `''` while a product is
  applied) — acceptable; do not mark it pressed.
- **N2** With many walls/columns the active Tavan chip can be off-screen in the `ChipRow` after "Malzeme"; scroll the
  active chip into view on mount/target change (`block:'nearest', inline:'nearest'`), desktop and phone.
- **N3** Opening "Duvar ve tavan" from the menu while the ceiling is selected lands on Tavan (via `shellTargets`) —
  intended, matches walls; cover in the store test. Wall-pick mode cannot pick the ceiling (`shellClickAllowed`
  excludes `wallPick`); "Duvar seç" label stays correct.
- **N4** The "Review fixes (infinite scroll, 2026-11-03)" block currently sits inside 60-F after F.7; it belongs to the
  infinite-scroll section — move it when that work is committed.
- **N5** Desktop regression: add `wall-sheet-ceiling-chip-desktop.png` (already listed) and assert the floating card
  height with the extra chip and the removed baseboard on the 1280 project.

**Owner decision needed:** none blocking. Optional: whether the structures card picker should share the wall
surface's Kütüphane/Katalog tab memory (proposed: separate key, S4).

### Implementation notes F (2026-11-03)

Parts implemented in the review order F1 → F2 → F3 → F4a → F4b → F4c (uncommitted, one working tree).

- **F1** `SurfaceCatalog.tsx`: "Kütüphaneye dön" and `editor.surfaceProducts.returnToLibrary` (tr/en) removed; the tabs only
  switch the list. Unit/e2e now revert a product with a library swatch (N1: no pressed fallback).
- **F2** `WallTarget` gains `'ceiling'`; `'ceiling'` left `Sheet`, `RoomTab`, `ROOM_TAB_LABEL`, `TOOLS`, `EditorShell`.
  `shellTargets('wall', ceiling)` → `{ wallTarget: 'ceiling' }`; `setWallTarget` (B1) builds the selection with an explicit
  ceiling branch before the numeric cast, follows wall/structure/ceiling shells, and `'all'` clears a ceiling selection
  too. Toolbar "Malzeme" → `openSheet('wall', { target })`. `WallTab` checks `target === 'ceiling'` before any wall lookup
  and renders `CeilingPicker` (former `CeilingTab`); WALL ↔ CEILING remounts the picker. Chip order: Tüm duvarlar,
  Duvar 1…n, Tavan, columns/interior walls. New key `editor.wallsAndCeiling` for the menu item and title (S1). N2: the
  existing `ChipRow` already scrolls the pressed chip into view on mount and change (asserted in e2e).
- **F3** `RoomSheet` tab `'room'` renders `<BaseboardSection />` as a sibling after `DimensionsTab` (S3): its own
  `<section data-testid="baseboard-section">` with a top border, an `h3`, and `editor.baseboardLiveHint`. Title
  `editor.customizeRoom`. Removed from the wall sheet.
- **F4a** `catalogMemory.ts`: `surfaceNav` per `FLOOR | WALL | CEILING | STRUCTURE` (S4) with segment / q / group; read as
  initial state by `SurfacePicker`, `SurfaceCatalog`, `WallMaterialPicker` (`memoryKey` prop). The structures card picker
  uses `STRUCTURE` and `scrollMemory={false}`. `resetCatalogMemory` clears the new maps.
- **F4b** (B2) One batch query per listing page (`useQueries`, key = that page's ids), so a new page never blanks the
  cards shown; cards carry `data-product-id` on the wrapper; the bare button became `LoadMoreFooter` + sr-only status
  (`catalog.loadedMore_*`). *Deviation:* instead of putting "batch settled" into `listEnabled` (that would unmount the
  footer — and a focused button — while a page's products load), the query passed to `useLoadMore` reports
  `isFetching` while any batch is pending and `shownCount` is 0 until the batch settles; this blocks auto-load, keeps the
  footer mounted and announces/focuses only rendered cards. `useLoadMore`'s focus index is clamped to the rendered cards
  (a sold-out listing card renders nothing). Same cache policy as the product catalogue (5 / 30 min).
- **F4c** (B3) `useCatalogScrollMemory` moved to `sheets/useCatalogScrollMemory.ts`, taking the box as a parameter
  (CatalogSheet owns `useState` box; `RoomSheet` owns one and provides it via `SheetScrollBoxContext`). Additions: a
  `ready` flag (the surface list waits for its batch before recording/restoring) and **restore once per scroll box**
  (`WeakSet`): in the shared room-sheet box a tab or chip switch inside an open sheet keeps the place (the chip just
  tapped stays in view); only a reopen restores. Library raw `scrollTop` per `surface-lib:<key>:<group>` via
  `useLibraryScrollMemory`, mounted only with the library tab.
- **Tests.** Vitest: new `CustomizationPanels.test.tsx` (6: Tavan chip/legacy swatch/ceiling-only writes, ceiling
  catalogue pick, baseboard section + S3 isolation with/without room id, nav memory per type, B2 page load + scroll
  restore, library scroll once per box); `shellSelection.test.ts` (+1 B1/N3 case, shellTargets updated);
  `SurfaceCatalog.test.tsx`, `ShellSelectionToolbar.test.tsx`, `sheetSnap.test.ts` migrated. Playwright: S2 list migrated
  (ceiling, panels, wall-selection, surface-products, baseboard, interior-walls, shell-selection, editor,
  ceiling-elevation, raised-floor, room-resize-host-pick, mobile-editor-ux) plus 4 new tests in `mobile-editor-ux.spec.ts`
  (3D ceiling → Malzeme → Tavan → catalogue pick → small; baseboard live section + undo; surface tab/search/scroll after
  pick and reopen with route-mocked 5×24 floor pages; desktop floating card). Evidence: `60-evidence/
  wall-sheet-ceiling-chip-mobile.png`, `customize-room-baseboard-mobile.png`, `surface-memory-restored-mobile.png`,
  `wall-sheet-ceiling-chip-desktop.png`.
- N4 (moving the infinite-scroll review block) not done: docs-only, left for the commit that edits that section.
- **Checks (2026-11-03).** `pnpm lint`, `pnpm typecheck` clean; full web vitest 125 files / 1284 passed (1 skipped). Playwright on the
  migrated + touched specs (12 files): desktop 24 passed / 10 skipped; mobile 22 passed / 8 skipped / 4 failed. The four
  mobile failures fail identically on HEAD b3df1d42 (checked in a temporary detached worktree served on port 5699, no
  stash): `baseboard:49` and `ceiling:57/61` and `surface-products:73` assert `aria-pressed` on a swatch/card right after a
  pointer pick, when the 60-B small snap has made the content inert (out of the accessibility tree); `mobile-editor-ux:264`
  (lighting reframe tolerance). Not caused by 60-F; left for a separate fix.

### Review fixes F (2026-11-03)
- **Tests after a pick (60-B).** `baseboard:49`, `ceiling:61` and `surface-products:73` check that a tap-pick dropped the
  phone sheet to small (handle `aria-valuetext` "Küçük"), raise it with the handle, then read `aria-pressed`.
- **Scroll memory per tool.** `RoomSheet` keys its `Sheet` by tool, so a tool switch gets a fresh box at the top and
  restores that tool's memory. The box handed to pickers carries its tool, so a detached box is never used. A chip
  switch inside one tool still keeps the place.
- **Surface catalogue counts.** Only rendered cards count (loaded, available, matching the target). The button load
  focuses the first new rendered card and the announcement gives the rendered delta. A failed page batch counts as a
  failed page: an error, no auto-load, and "Tekrar dene" refetches only the failed batch. A page whose ids change on a
  background refetch keeps its last loaded products until the new ones arrive (`useQueries` matches by key, so
  `keepPreviousData` cannot do this).
- **Nits.** `WallTab` branches on the ceiling first; the wall/structure path uses its own `WallSurfacePicker`. The
  baseboard has no separator when the dimensions render nothing. `finishWallPick` moves a shell selection like the
  chips (a guard: `startWallPick` clears the selection). Library tab names an applied catalogue product
  (`editor.surfaceProducts.current`). Evidence: `60-evidence/ceiling-product-on-library-mobile.png`.
- **Open: `mobile-editor-ux:264` (lighting, Q7) is flaky.** It also fails at ad52f179: 3 of 10 runs, with the same
  values as on HEAD (2.73 / 2.40). The rig does not reframe: the snap effect sees `userMovedSinceFrame = true` and
  `frame()` is not called. After the test swipe, `OrbitControls.update` alone moves the polar angle back from about
  1.005 to the pre-swipe 0.963 on a damping-like curve. That sometimes starts only after the test's 400 ms stillness
  window. Replacing the mouse tap with a touch tap does not change it. *(Resolved: see "60-C Q7 flake, root cause".)*

## 60-G — owner test 60.4: a catalogue add no longer closes the phone sheet (2026-11-04)

- Owner: adding a product closed the catalogue, while surface picks only dropped the sheet to small; the add should
  behave the same. On a phone (`< 768px`) a successful add / bundle add now calls `collapseSheetAfterPick('catalog')`
  instead of `onClose`; replace and wide screens still close (`CatalogSheet.tsx` `afterAdd`).
- So the new product stays editable, `selectionToolbarVisible` also allows the toolbar while the **catalogue** sheet
  is at **small** on a phone (other sheets, other snaps and md+ unchanged), and the docked toolbar rides up by
  `--editor-sheet-h` like the bottom row (a dragged toolbar keeps its position).
- Tests: `shellSelection.test.ts` (60.4 case); e2e `60-D` asserts the add leaves the sheet at small and closes it
  with X; `60-E` and `hover-cursor` close the sheet explicitly on a phone. Evidence:
  `60-evidence/catalog-small-after-add-mobile.png`.
- Not verified here: `recessed-placement` and `surface-placement` mobile specs refuse to run outside their isolated
  runner; `mount-switch` needs the worker (not running in this window).

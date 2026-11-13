# Task 66-A: "Üzerindekiler", pick the products that sit on a selected product

Owner, 2026-11-10: "yastığı, nevresimi, yorganı bulunan bir yatakta veya üstüne ürün yerleştirilmesi elzem olan belli
ürünlerde bu ürünlerin üstündekini değiştirmek için editörde o ürün seçili iken aynı ikea kreativdeki gibi o ürünün alt
ürünlerini seçmeye bir yapı gerekiyor."

Owner decisions (same day): bedding is separate products placed on the bed (not GLB parts); undressed bed models are
added and today's dressed beds stay; the UI is an "Üzerindekiler" list on the selected product; a dressed bed can be
added as a set (bundle) whose parts stay replaceable.

Scope split:
- **66-A (this spec):** the list and its actions, web only, no schema, API or data change. It works for every guest that
  exists today (cushions on sofas and beds, objects on tables, sideboards and shelves, recessed sinks).
- 66-B (categories and soft-host rules for bedding, engine checks for overhang and layering) and 66-C (undressed beds,
  bedding models, the dressed-bed set) are catalogue work handed to the catalog-v2 orchestrator. Until they land, a bed
  lists only cushions.

Branch `feature/editor-guest-list` on top of #104 (`feature/editor-mobile-gestures`, 7f6c91e7), because #104 rewrites
the touch behaviour of `PlacedItemMesh.tsx`, where the selection toolbar lives.

## 1. Today (read from code, not run)

- A guest is an item with `anchor: 'SURFACE'` and `parentItemId` = its host (`packages/scene-schema/src/index.ts:372`).
  Hosts are FLOOR or WALL items without a parent (`surfaceHostOf`, `surfaceBindings.ts:11-35`); nesting is refused
  (`editor.surface.nested`). Recessed guests (sinks) use `parentItemId` too. Kitchen slot guests (`slot.hostItemId`),
  run members (`runId`) and modular members (`compositionId`) are other relations.
- Host moves and rotations carry guests (`carryGuests`); host replace carries them or refuses the whole replace
  (`computeReplacement`, `editor.surface.replaceRefused`); host delete deletes them after a confirm that counts them
  (`removalPlan`, `requestRemoveItem`); host duplicate copies the host alone.
- Selection is a single `selectedId`; the frontmost hit wins, so a small guest under a finger is hard to pick, and
  nothing lists what is on a product.
- The item toolbar (`SelectionToolbar`, `PlacedItemMesh.tsx`) is hidden while any sheet is open, except the catalogue
  sheet at `small` on a phone (`selectionToolbarVisible`, `shellSelection.ts:125-139`).
- Adding a guest: `startSurfacePick(guest)` lets the user tap a host for a new or existing guest.

## 2. Target behaviour

G1. **What counts.** The guests of host H are the items with `parentItemId === H.id` (surface guests and recessed
    guests), in placement order. Kitchen slot guests, run members and modular members are not listed (they have their
    own tools and locks).
G2. **Button.** When a host with at least one guest is selected, the selection toolbar shows "Üzerindekiler" with the
    count as a badge. When the host has no guest but can carry items (`hostAcceptsGuest` would accept some product:
    `carriesItems`, `acceptsRecessed` or a soft host), the button shows with count 0 and opens the list in its empty
    state. Products that can carry nothing show no button. The toolbar is already crowded on a phone (about 10
    buttons): the new button replaces nothing; check the 360 px layout and put it in the overflow position the toolbar
    already uses for wrapping, with a screenshot.
G3. **List.** A new sheet `guests` (phone: opens at half; desktop: the usual 420 px floating card), title
    "Üzerindekiler" plus the host's name. One row per guest: thumbnail, name, variant if any, price. Row actions:
    "Değiştir" (replace) and "Kaldır" (remove), each a 44 px target. Tapping the row body selects that guest and closes
    the sheet, so the guest's own toolbar appears. Hovering or focusing a row highlights the guest in 3D
    (`hoveredItemId`). The last row is "Üstüne ekle", which opens the catalogue filtered to products this host accepts
    and places the chosen product on this host (see G6). Empty state: a short line and "Üstüne ekle".
G4. **Replace from a row.** Opens the catalogue in replace mode for that guest (`startReplace`), as the guest toolbar's
    replace does; the replacement stays on the same host (same `parentItemId`) when the host accepts it, otherwise the
    replace is refused with the existing message. When the replace finishes, the list reopens on the same host.
G5. **Remove from a row.** Removes that guest only (`requestRemoveItem`, which confirms only when the guest itself
    carries something, so normally no dialog); one undo entry; the list stays open and updates.
G6. **Add on top.** Opens the catalogue with a host filter: only products `hostAcceptsGuest(host, product)` accepts.
    The chosen product is placed on this host at the first free spot `supportGuest` finds (the same as a surface pick
    with the host already chosen). If none is free, the existing "no room" notice shows and nothing is added.
G7. **Back to the host.** When a guest is selected, its toolbar shows a "Taşıyıcı" button that selects its host.
G8. **Keyboard and screen reader.** The list is a dialog with a heading, rows are buttons in a list, focus returns to
    the toolbar button on close; Escape closes it. Strings in `tr.json` (and `en.json` if the app has it).
G9. Read-only modes (walkthrough, shared view, AI preview) show the list without row actions and without "Üstüne
    ekle".

Out of scope: nested guests (a pillow on a duvet), multi-select, replacing a host while keeping guests it would refuse,
duplicating a host with its guests, 2D plan, bedding categories and models (66-B, 66-C).

## 3. Design

- Pure helpers in `apps/web/src/editor/guests.ts`: `guestsOf(scene, hostId)`, `canCarry(host, product, rules)` (wraps
  `hostAcceptsGuest`), `acceptedBy(host, products, rules)` for the catalogue filter.
- Store: `openGuestList(hostId)` opens `sheet: 'guests'` with `guestHostId`; `selectGuest(id)` selects and closes;
  replace and remove reuse `startReplace` and `requestRemoveItem`; a `replaceReturn` marker reopens the list after a
  replace from a row. `addOnTop(hostId, product)` reuses the surface-placement path used by `startSurfacePick`'s finish
  with the host fixed (find it, do not copy it).
- UI: `apps/web/src/editor/sheets/GuestListSheet.tsx`, mounted next to the other sheets; one toolbar button in
  `SelectionToolbar` plus the "Taşıyıcı" button for guests. Keep `PlacedItemMesh.tsx` changes to those two buttons.
- Catalogue filter: `CatalogSheet` gains an optional `hostFilter`; the equivalents view is not used for it.

## 4. Tests

Unit: `guestsOf` (order, recess guests included, slot/run/composition excluded); `canCarry` for a table, a sofa (soft
host, cushion only), a wardrobe (none); store: open list, select guest closes it, remove from a row (one undo entry,
list updates), replace from a row keeps `parentItemId` and reopens the list, add on top places on this host and
refuses when full, "Taşıyıcı" selects the host, read-only hides actions.

Playwright (desktop and mobile, evidence `docs/tasks/66-evidence/`): a sofa with two cushions and a table with a vase
(the task-63 e2e world has cushion and sofa products): select the sofa, open "Üzerindekiler", see 2 rows; tap a row,
the cushion is selected; back to the host; remove one cushion from the list; replace the vase on the table from the
list and check it is still on the table; add a cushion on top of the sofa from the empty-state button; phone at 360 px:
toolbar and sheet screenshots.

## 5. Decisions recorded / open

- D1 (assumed): row tap selects and closes the sheet (so the guest toolbar can show, `selectionToolbarVisible`); row
  buttons give replace and remove without leaving the list.
- D2 (assumed): the button shows with count 0 on hosts that can carry something, for "Üstüne ekle".
- Open for 66-B: duvet overhang over the mattress, sibling guests overlapping (duvet under pillows), one duvet for
  several bed widths.

## 6. Revision 2 (architect review 2026-11-10); overrides sections 2 to 4 where they differ

- **G4, bug fix included:** `computeReplacement` (editor.store.ts ~2688-2808) keeps `parentItemId` but checks a replaced
  SURFACE guest only with `supportGuestDetailed`, never `hostAcceptsGuest`. Replacing a cushion on a sofa with a vase
  commits and then raises a BLOCK (`validation.ts:1135-1146`). Add a `hostAcceptsGuest(host, anchor, newProduct)`
  refusal to the guest branch with `editor.surface.replaceRefused`, and filter the replace list for a guest the same way
  as the add-on-top list (below). Unit test both.
- **G6 add on top:** new store action `addOnTop(hostId, product)`: the same guards as a catalogue add (quota via
  `countedPlacements`, the no-3D guard, `addProducts` hydration, the recess fallback), then the host's candidate spots
  (`candidates()` / `surfaceSpot()`, recess guests via `recessSpot`), skipping any spot whose footprint overlaps an
  existing sibling guest of that host; then `supportGuestDetailed`, one `commit`. No free spot: the existing "no room"
  notice, nothing added. After the add the list stays open, updates and marks the new row. Final authority is
  `hostAcceptsGuest` after hydration, not the list.
- **Catalogue filter:** request with `allowsAnchor: 'SURFACE'` (already supported server-side; today only sent in
  replace mode, CatalogSheet.tsx:131), then on the client keep, for a soft host, only `category.slug` in the host's
  `softHostGuests`; a `carriesItems` host keeps every SURFACE product; recess fit is checked after hydration.
- **G2 placement:** the toolbar wraps (`flex-wrap`, 44 px buttons; about 10 buttons already wrap at 360 px). The button
  goes last, before the deselect X; accept the wrap; Playwright screenshots at 360 px with and without guests. Modular
  group members and kitchen-run members use other toolbars and get no button (intended for 66-A).
- **G2 test:** "can carry" on the client is `carriesItems || acceptsRecessed || softHostGuests?.length` on the editor
  product of the host.
- **G3/G7 host source:** the list derives its host from the selection (`selectedId`, as `VariantSheet` does), no
  separate `guestHostId`. If the selection changes to a non-host (canvas tap, undo, delete), the sheet closes. A row tap
  selects the guest and closes the sheet (inspect mode re-targets to the guest, agreed with the catalog-v2 orchestrator).
- **Replace from a row:** a `guestListReturn` marker set when the replace starts from a row; on replace success or
  cancel the host is selected again and `guests` reopens. Set it from the CatalogSheet success and cancel paths, since
  `openSheet(null)` clears `replaceTarget`.
- **G8 focus:** the opener is unmounted while a sheet is open; on close focus the host toolbar's "Üzerindekiler" button
  the way the duplicate button does (`focusDuplicateFor`).
- **G9 dropped:** sheets cannot open in read-only, walkthrough or AI preview (`openSheet`, EditorShell mounting). Keep
  a unit test that no button and no sheet appear when `readOnly`.
- Sheet plumbing: add `'guests'` to `type Sheet`; mount `GuestListSheet` next to `IssuesSheet` under the same gate;
  `IssuesSheet.tsx` is the template; the list reads the scene through a live selector.
- Tests added: replace refused for a host-rejected guest; add on top avoids siblings and refuses when full and over
  quota; stale host after undo or delete closes the sheet; focus return; 360 px wrap; read-only absence.
- For 66-B (open): guest-guest overlap has no validation rule; a second guest placed by tap lands on the first.

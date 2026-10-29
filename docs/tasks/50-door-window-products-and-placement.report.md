# 50 — Report: door/window products and placement fixes

Implemented by Claude (Codex was at its usage limit; the user asked to go ahead without it).
Branch `feature/catalog-surfaces`, on top of the 49 merge.

## A. "Ürünle değiştir" (46c), ClickUp z8tj1hg5rz part B

- `scene-engine/openingProducts.ts`: `OPENING_PRODUCT_TOLERANCE = 0.05` (±5 cm, frame-inclusive),
  `productFitsOpening`, `openingProductRefs`/`openingProductIds`, and `roomOpenings` (outer and
  interior-wall openings).
- Cost (`cost.ts`): an opening with an active door/window product of its own type adds one
  `CostLine` with `itemId: "opening:<openingId>"`, priced like a placed item (variant delta
  included). A product of the wrong type, or a missing or delisted one, goes to `unpriced`.
  `PricedProduct.opening` is new.
- API (`designs.service.ts`): the catalog snapshot includes opening products. On save, a
  changed `OpeningFinish.productId`/`variantId` must be ACTIVE, not deleted, of the opening's
  type, with a valid variant. Otherwise the save fails with `422 OPENING_PRODUCT_INVALID`.
  Unchanged refs still save, as for surfaces.
- Editor: `OpeningProductPicker` sits in each confirmed door/window card. It lists products from
  categories `kapi`/`pencere` (`has3d`), fitting ones first. If none fit, an empty state appears
  and the products with a different size follow. Picking one resizes the opening to the
  product (a room PATCH with the same fit/overlap checks as typing a size), then sets the
  product as one undo step (`setOpeningProduct`). "Ürünü kaldır" takes it out. A finish with
  nothing else in it is dropped. While a product is fitted, the procedural shape and colour
  choices are hidden.
- 3D (`RoomShell.OpeningProduct`): the product's GLB sits on the sill, centred in the wall's
  thickness. The procedural frame stands in while the model loads or if it fails. The wall
  cut-out still follows the opening size.
- Product ids in the scene are loaded with the design (`editorProductIds`).
- Undo covers the product pick. The resize before it is a room PATCH (room changes are outside
  the scene's undo, as before), so undoing a pick leaves the new size. The size differs by at
  most 5 cm for fitting products.

## B. Pick the wall by clicking (z8tj1hgktz)

- The store's pick mode has a purpose: `wallPickPurpose: { kind: 'material' } | { kind: 'opening', type }`.
  The wall sheet's "Duvar seç" is unchanged. The openings tab now asks for the type, then
  "Duvar seç". The prompt bar shows "Kapının/pencerenin ekleneceği duvara tıklayın", and Esc or
  Vazgeç returns to the openings tab.
- The click point is passed through (`finishWallPick(index, along)`). The new opening is centred
  there (`offsetAtPoint`), or falls back to the old free-spot rule when that spot is taken.
  When nothing fits, the openings tab shows "Bu duvarda yer yok."
- Found while typechecking: `onClick={startWallPick}` would have passed the click event as the
  purpose. It now uses `() => startWallPick()`.

## C. Drag along the whole long wall (z8tj1hgku0)

- Cause: `DraggableOpening` used `wallUnderRay` on its own wall. That returns null as soon as
  the pointer leaves the wall face (past either end, above the ceiling, or a neighbouring wall
  in front), so the drag froze. `alongWallPlane` now projects onto the wall's unbounded plane,
  and `clampOpeningOffset` keeps the opening `OPENING_END_MARGIN` (5 cm) inside the ends.
- Yeşiltepe Kat 1 hypothesis: that design is not in any local database (`keyif`,
  `keyif_surfaces`, `keyif_sharing`). It only exists on the deployed demo, so whether the open
  kitchen/living wall was captured as two collinear segments could not be checked here.
  The fix above lets a door reach both ends of whatever segment it is on. If the wall really is
  two segments, the door still stops at the joint, and that is a room-capture issue (out of scope).

## D. Opening details at the top (z8tj1hgku1)

The draft opening's card is sorted first in the openings tab. Numbering ("Kapı 2") follows
room order, not display order, so it doesn't change while the card is first.

## E. Doors/windows in interior walls and columns (z8tj1hgku9)

Data model, as decided in the brief: **`RoomDocument.structureOpenings`**, optional,
additive only (`{ id, structureId, type, width, height, sillHeight, offset, swing }`).
`offset` runs from the interior wall's local −X end: the end that meets the room wall for an
attached wall. It does not change when the wall is rotated. Finishes and products stay keyed
by `id` in `SceneDocument.openings`. **The mobile team (Ulaş) needs to be told about the new
field.** Older clients skip it. A client that rewrites the whole room document would drop it.

Case review:
- **Junctions.** `interiorWallJunctions` clips every other structure's footprint against this
  wall's footprint and projects the overlap onto the axis. An opening may not overlap such a
  span (`STRUCTURE_OPENING_JUNCTION`). A new draft is placed clear of it. Interior walls never
  cross outer walls (`STRUCTURE_OUTSIDE`), and an attached wall only touches one at its end,
  which the end margin keeps clear.
- **Both faces.** `structureMesh` cuts the hole through both long faces and lines it with jambs,
  a sill and a head (verified by area in a unit test). `RoomShell` draws a frame on each face.
  A fitted product is drawn once, centred in the wall's thickness.
- **Columns.** They are not hosts. Clicking one in pick mode keeps the mode and shows "Kolona
  kapı veya pencere eklenemez…". The API rejects a column host (`STRUCTURE_OPENING_HOST`).
- **Furniture.** `validateScene` adds each interior-wall opening's frame on both faces to the
  frame-collision check (BLOCK). Doors also get the walkway-wide clearance strip on both faces
  (WARNING). Door swing arcs are not drawn or checked for interior walls (their swing is `NONE`).
- **Removing an interior wall.** The API drops the openings it carried, unless the same request
  also sends `structureOpenings` (then they must be valid). Like every room change this is a
  PATCH, outside the scene's undo.
- **API.** `PATCH /rooms/:id` takes `structureOpenings` (DTO `StructureOpeningInputDto`). Ids
  are kept when re-sent and stay unique across both opening lists. Failures return
  `400 STRUCTURE_OPENING_INVALID` with `details[].code`.
- **Editor.** The openings tab lists both kinds ("Kapı 1 · İç duvar 1"), with resize, remove,
  confirm and products working for both. The store's draft add/move/resize/cancel/confirm
  handle both lists.

## Tests and checks

- Unit tests added:
  - scene-engine: `openingProducts.test.ts` (6), `structureOpenings.test.ts` (14), and
    `openings.test.ts` +6.
  - web: `wallDrag.test.ts` +3, and `editor.store.test.ts` +13 (pick purpose, click
    placement, opening products, interior-wall drafts).
- API e2e: `opening-products.e2e.ts` (3) and `structure-openings.e2e.ts` (3), all passing.
- Browser: `opening-products.spec.ts` (new: product replace/save/reload/remove, interior-wall
  door resize/remove).
- `opening-draft.spec.ts` changes:
  - It now picks the wall by clicking.
  - It applies sizes with "Ölçüleri uygula". The spec predated task 39, which made sizes
    apply by button or Enter, so it had been stale since then.
  - The click is retried until the pick lands: the software-rendered mobile profile can drop
    a frame-starved tap.
  - The round-trip timeout is 120 s.
- `pnpm lint`, `pnpm typecheck`: clean. scene-engine 261/261, scene-schema 19/19, web 247/247.
- Visual check (desktop screenshots): an interior wall with a door and a window cut through
  both faces, a fitted catalog door on an outer wall, and the cost showing the door's price.

Browser run (`--workers=1`, mobile + desktop, own API :3011 / Vite :5183): `opening-draft`,
`opening-products`, `editor`, `surface-products` and `wall-selection` gave 18 passed and 4 failed.
None of the failures comes from this task:
- `editor.spec:62` on both profiles is the known camera baseline ("Yakınlaştır" not disabled).
- `wall-selection.spec:59` (mobile) and `:160` (desktop) run out of their 90 s / 30 s budgets.
  They fail the same way against the unchanged task-49 build still served on :5173, so they are
  baseline on this machine too.

## Manual test steps

1. Open a design. Menu → Özelleştir → Kapı & pencere → "+ Ekle" → Kapı → "Duvar seç". Click
   near one end of a wall: the draft starts there. Drag it to both ends of the wall, then Onayla.
2. On the confirmed door, "Ürünle değiştir": the seeded doors whose size is within 5 cm come
   first. Pick one: the model replaces the frame and the cost summary shows the door. Kaydet,
   reload: it is still there. "Ürünü kaldır" brings back the shape and colour choices.
3. Add an interior wall in Kolon & duvar. Back in Kapı & pencere, "Duvar seç", click the interior
   wall: the draft door goes in it, and the hole is visible from both sides. Clicking a column
   shows the column notice. Try to drag the door onto a crossing wall and confirm: refused.
4. Put a sofa against the interior-wall door on either side: blocked or warned like an outer door.
5. Remove the interior wall: its doors/windows go with it.

## Not done / open

- The curtain/spot catalog question, door open/close animation and collision (separate tickets).
- Yeşiltepe Kat 1 could not be inspected locally (see C).
- Door swing arcs for interior-wall doors.
- The Codex-started API (:3001) and Vite (:5173) from task 49 were left running. This task ran
  its own API on :3011 and Vite on :5183 and stopped them afterwards.

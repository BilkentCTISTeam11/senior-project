# CV3-09s — Catalogue items on the lower shelves of storage items

Status: 09s-1 to 09s-4 built and reviewed; 09s-5 built (Sonnet), awaiting Opus review; 09s-6 built (Sonnet), spec green locally on desktop + iphone. ClickUp z8tj1hyzyj, owner Dilara. Branch: feature/cv3-09m.
Parents: CV2-08 (surface placement: 08a1 `carriesItems`, 08a2 support geometry, 08b editor), CV3-09 (storage systems),
CV3-09r-8 (realistic fill). Implementation: Sonnet per part, Opus review per part. Small commits per logical step.

## 1. Goal

A SURFACE product from the catalogue (vase, books, decor objects, lamps) can be placed on any shelf cell of a storage module, not
only on its top: on a bookcase, TV unit, vestiyer and the shelf zones of a wardrobe. The guest sits on the shelf top, fits under the
shelf above and inside the cell, follows the module when it moves, is re-seated or relocated (with a notice) when the module or its
interior changes, persists, and the decorative fill leaves its cell empty. Works with mouse, keyboard and on a phone.

## 2. As-is findings

Hosting today (top only):
- Host rule: `carriesItems` is a category flag (CV2-08a1 §2), true for `dolap`, `kitaplik`, `tv-unitesi`, `ayakkabilik-portmanto`, so
  storage modules already host on their top. `hostEligible` apps/web/src/editor/editor.store.ts:2799 (root FLOOR/WALL +
  `hostAcceptsGuest`); run members are eligible here.
- A configured item has no height map: `itemDims` packages/scene-engine/src/itemDims.ts:66 returns `heightMap: null`, so
  `surfaceSupport` (packages/scene-engine/src/surfaceSupport.ts) answers the bounds top `position.y + height`. There is exactly one
  support plane per host; nothing knows about shelves.
- Spots: `surfaceSpot` packages/scene-engine/src/surfacePlacement.ts:75 (one spot per host), `candidates` editor.store.ts:3069 (one
  `SurfaceCandidate` per host), ray picking `surfaceRayHit` surfacePlacement.ts:212 (top planes; `body` mode :167 `bodyEntry` maps a tap on
  a unit's front to its top spot), pick preview `previewSurface` editor.store.ts:4064, guest drag `moveSurfaceGuest` editor.store.ts:4168,
  host cycling `cycleSurfaceHost` editor.store.ts:4050 (keyboard / phone).
- "Üzerindekiler" / "Üstüne ekle" (`isHostItem` apps/web/src/editor/guests.ts:48, `addOnTop` editor.store.ts:4972) refuse run
  members (`runId`), so storage modules are reachable only through catalogue pick-and-tap and drag. `onTopSpot` guests.ts:124 is top-only.
- Persistence: a guest is `anchor: 'SURFACE'` + `parentItemId` (packages/scene-schema/src/index.ts:631); `surfaceHostOf`
  packages/scene-engine/src/surfaceBindings.ts:11. The `host` union (index.ts:592) is exclusive with `parentItemId`; not usable here.
  `PlacedItemSchema` is non-strict (index.ts:620): an older client strips unknown keys, so a new field needs a scene capability
  (`SCENE_CAPABILITIES` packages/scene-schema/src/capabilities.ts:25, `requiredSceneCapabilities` :86). The scene is one `Json` column
  (apps/api/prisma/schema.prisma:1907).
- Validation: SURFACE branch packages/scene-engine/src/validation.ts:1237-1310 (`surfaceSupport`, `base-height` BLOCK with
  `SURFACE_BASE_TOLERANCE`); same-host guest pairs warn `ITEM_OVERLAP` at :1370 on plan footprints only (two guests on different
  shelves of one host would warn today). `validateScene` already has `templates` (:426/:1131) and derives run layouts (:1135).

Storage interior:
- Interior is positional: bays left to right, zones bottom to top, `n` shelves per SHELVES zone
  (packages/scene-schema/src/storageInterior.ts). `ResolvedZone.key` is `b{bay}z{zone}`, 1-based, width independent
  (packages/scene-engine/src/storage/interior.ts:27). No shelf ids exist.
- Shelf parts: `shelvesOf` packages/scene-engine/src/storage/parts.ts:302-311 (`shelf-{zone}-{i}`, role SHELF, set back
  `SHELF_SETBACK` 2 cm from `zFront`); zone dividers parts.ts:213-216; LED strip under each shelf/hang ceiling parts.ts:238
  (`LED_STRIP` storage/constants.ts:60).
- The fill already computes the shelf cells: `runsOf` storage/fill.ts:150 (per bay: x span, back face to shelf front; sliding: track
  zone removed; corner: two legs) and `storageFill` fill.ts:364, where a SHELVES zone yields cells k = 0..n from the bottom (floors =
  zone floor + shelf tops, ceilings = shelf bottoms + zone top) with one RNG stream per cell `fillRng(seed, zone.key, 'cell'+k)`
  (fill.ts:383-389). Skipping a cell therefore leaves every other cell byte-identical.
- Web: `StorageItemMesh` apps/web/src/editor/three/StorageItemMesh.tsx:125-129 builds `StorageFill` (storageFillState.ts) from
  `layout.parts`, `input.interior`, seed = item id. Which zones show fill: `fillRule` storageFillState.ts (OPEN, clear GLASS, or
  uncovered by an open motion group; sliding panels cover all). Door open state is view-only: `useStorageView.open`
  (apps/web/src/editor/storageView.store.ts:30), `slidingPose` storage/motion.ts:121.
- Carry: run members' SURFACE guests are carried rigidly by `deriveRuns`/`applyRunPoses` packages/scene-engine/src/runs/layout.ts:221-256;
  non-run hosts by `carryGuests` surfacePlacement.ts:36 inside `carryAndRelevel` editor.store.ts:3296. No pass re-levels a guest when
  the host's height or interior changes (today's top guests of a storage module float after "Tavana kadar").
- Edits: `commitRun` apps/web/src/editor/kitchen.store.ts:353; `applyStorageRun` (height/depth/options) apps/web/src/editor/storage.ts:306;
  `applyRunInterior` storage.ts:349; module replacement re-homes SURFACE guests by `parentItemId` only (kitchen.store.ts:583-585);
  `withoutItems` kitchen.store.ts:1318 deletes guests of removed members transitively.

## 3. Design

3.1 Shelf address. A shelf guest keeps `anchor: 'SURFACE'` + `parentItemId` (all carry, delete, duplicate and guest-list code keeps
working) and adds `shelf: { zone: 'b2z1', cell: 0 }`: the SHELVES zone key and the cell index from the bottom, the same k the fill uses.
No `shelf` = the top, exactly as today. `position`/`rotationY` stay the cache; `shelf` is the intent.

3.2 Cells (engine, pure). Extract the cell computation of `runsOf`/`storageFill` into `storage/cells.ts`:
`shelfCells(parts, interior): ShelfCell[]` with `{ zone, cell, bay, front, u:[u0,u1], y:[floor,ceiling], w:[back,shelfFront] }` in module
units, and `shelfCellsWorld(item, plan, polygon)` in metres/world (the same frame `StorageItemMesh` draws in). `storageFill` consumes
`shelfCells` so the two can never disagree. Hosting cells: SHELVES zones of `STORAGE` and `STORAGE_SLIDING` modules only (not HANG,
DRAWERS, top box, corner, filler, end panel). With `led`, the ceiling is lowered by `LED_STRIP.height` (conservative, whole cell).

3.3 Fit (`shelfSupport(cell, guestFootprint, guestHeight)`):
- footprint (rotated box, host-local) inside `u` minus `SHELF_SIDE_GAP` 5 mm each side and inside `w`; an OPEN front may overhang the
  shelf front by `SURFACE_OVERHANG` (2 cm); DOOR / GLASS / sliding: no overhang (the closed front must still clear it);
- `guestHeight <= ceiling - floor - SHELF_HEADROOM` (10 mm);
- base y = world floor of the cell (`surfaceGuestBase`); reasons `shelf-missing`, `shelf-zone` (not a shelf zone / not hostable module),
  `shelf-footprint`, `shelf-height`, `base-height`. Recessed guests (CV2-09) are refused on shelves (`shelf-recess`).
- Doors, drawers and fill never collide: the cell box lies behind the carcass front, drawers are other zones, fill yields (3.6).
- Validation is independent of whether doors are open in the view.

3.4 Validation. In the SURFACE branch, a guest with `shelf` is judged by `shelfSupport` against the host's run-layout parts (already in
`validateScene`); `shelf` on a non-storage host, on a non-SURFACE item, or with `host`/`slot`/`runId` is a BLOCK `shelf-invalid`. The
`carriesItems`/`SURFACE_HOST_NO_LONGER_ALLOWED` rules stay as for the top. The pairwise same-host overlap (:1370) compares guests on the
same level only (same `shelf` key, or both top). The server runs the same `validateScene`, so it enforces this unchanged.

3.5 Re-seat (engine, pure): `reseatShelfGuests(before, after, ctx) → { scene, moved: id[], toFloor: id[] }`, run after any change to a
storage host (pose, size, options, interior, member replaced). For each guest of a changed storage host (shelf guests and, as a bonus,
top guests whose top moved):
1. same `shelf` still exists and fits → new floor y, x/z clamped into the cell;
2. else the hostable cell of the same host whose plan rect contains the guest centre (else the nearest by x) with the floor nearest
   the guest's previous world y that fits (handles zones inserted/removed and n changes, since keys are positional);
3. else the host top if it supports it (drop `shelf`);
4. else the floor in front of the host (anchor FLOOR, no parent; owner Q2).
Moves are part of the same commit (one undo step). The editor shows one notice "N ürün yeniden yerleştirildi" / "N ürün yere
indirildi". Wiring: `commitRun`/`step` (kitchen.store.ts:353) and `carryAndRelevel` (editor.store.ts:3296) call it after
`applyRunPoses`; the module-replace path (kitchen.store.ts:583) re-homes then re-seats. Deleting a module/run on purpose keeps today's
behaviour (guests go with it, undoable).

3.6 Fill yield. `storageFill(..., { reserved: Set<'b2z1:0'> })` skips reserved cells whole. `StorageItemMesh` derives the reserved set
from the scene's shelf guests of the item (a sorted key string as memo dep, so only adding/moving a guest rebuilds the fill).

3.7 Editor placement.
- Candidates: for a storage host, `candidates` returns the top spot plus one `SurfaceCandidate` per hostable cell where the guest fits
  (spot carries `shelf`; centre of the cell, then the 5 cm grid avoiding siblings on that cell, as `onTopSpot`).
- Gating by the view: OPEN and clear GLASS cells are always offered; DOOR cells only while that door group is open in the view, sliding
  cells only for the exposed bay (owner Q1). The pick hint says "Kapağı açın" when the only fitting cells are behind closed fronts.
- Ray: `surfaceRayHit` gains cell boxes: a cell is hit when the ray enters its box (front face, or from above through an open top cell);
  the hit point is projected onto the cell floor. Nearest wins among top planes, cells and body; a cell beats a body entry within 1 mm.
  In `body` mode a front tap on a divider/shelf edge picks the nearest cell in the front plane, so the whole front is the tap target.
- Drag of a placed shelf guest: `moveSurfaceGuest` uses the same hits; horizontal moves clamp inside the cell, moving the pointer over
  another cell's front moves it there; release writes `shelf`.
- Keyboard/phone: `cycleSurfaceHost` steps through every spot (top and cells); the pick sheet label names it: "Kitaplık · Bölüm 2 ·
  Raf 3" / "Üst yüzey". Phone: one-finger tap/drag as today; the ‹ › stepper (≥ 44 px) is the fallback when a cell is small on screen.
- Out of scope: "Üzerindekiler" for run members (owner Q4), shelf hosting on free-standing catalogue bookcases (they have no Part list;
  they keep top hosting).

## 4. Data / schema

- `PlacedItemShelfSchema = z.object({ zone: z.string().regex(/^b[1-6]z[1-8]$/), cell: z.number().int().min(0).max(8) }).strict()`,
  `PlacedItem.shelf` optional. Cross-item rules (host is a storage member, SURFACE, exclusivity) are `validateScene` BLOCKs, so a stored
  scene always parses.
- New capability `storage-shelf-v1` → `CUSTOM_STORAGE_ENABLED`, required when any item has `shelf`. Old clients cannot open-and-save
  such a scene (they would strip `shelf` and the guest would fail `base-height`).
- No DB migration: the scene is JSON. Deploy note for Ulaş: web and API must ship with the same scene-schema build (the API must
  know `storage-shelf-v1` before a web build sends it); regenerate OpenAPI/api-client if the scene schema is exported there.

## 5. Edge cases

- Shelf count/zone heights changed, zone kind changed to HANG/DRAWERS, bay removed → 3.5 steps 2-4. Width change keeps keys (bays by
  index), x clamped. Depth reduced below the guest depth → step 2/3/4.
- Height change or "Tavana kadar": cells move with the zones; guests re-levelled. Top box added: the top zone shrinks, re-fit.
- Bölüm count / re-span replaces members (new ids): re-home by nearest new member under the guest centre, then re-seat.
- Module type changes to corner/filler (not hostable) → host top or floor.
- Two guests in one cell: footprints must not overlap (spot search avoids siblings; validation warns as today, per level).
- A stack (guest on a shelf guest) is refused, as nesting is today (`surfaceHostOf` requires a root host).
- Glass with a tint, door closed: the guest renders behind the front like any interior; fill of that cell stays hidden.
- Undo/redo: one step per placement and per re-seat; the notice is not replayed on undo.
- Move/rotate a run: rigid carry already covers shelf guests (layout.ts:221); `shelf` is unchanged.
- Duplicate the module: guests are not duplicated (today's rule); duplicate a shelf guest → `onTopSpot`-style free spot on the same cell,
  else another cell, else refused.
- Quotes/pricing: a shelf guest is priced as any placed product; nothing changes.

## 6. Implementation parts (one Sonnet agent each, Opus review after each)

- 09s-1 Schema + capability. Files: packages/scene-schema/src/index.ts, capabilities.ts (+ tests), API capability/OpenAPI tests if they
  list keys. Done when: `shelf` parses/strips as specified, `requiredSceneCapabilities` reports `storage-shelf-v1`, flag mapping tested,
  older scenes unchanged byte for byte.
  As built (09s-1): `PlacedItemShelfSchema` + `PlacedItem.shelf` (scene-schema index.ts); `storage-shelf-v1` appended last to
  `SCENE_CAPABILITIES` → `CUSTOM_STORAGE_ENABLED`. API: `SCENE_FEATURE_CHECKS['storage-shelf-v1'] = 'assertShelfHosting'` (a new or
  changed `shelf` needs CUSTOM_STORAGE_ENABLED + CUSTOM_FURNITURE_ENABLED, 422 FEATURE_DISABLED; stored shelf guests stay saveable) and a
  share-copy refusal entry. The web does NOT declare the key yet (09s-4 does, with the editor wiring): until then a scene with `shelf`
  opens read-only in the web. Tests: capabilities.test.ts (parse/refuse/order/round trip), designs-capabilities.spec.ts.
- 09s-2 Engine cells + fit. Files: packages/scene-engine/src/storage/cells.ts (new), fill.ts (consume `shelfCells`, `reserved` option),
  index.ts exports, cells.test.ts, fill.test.ts. Done when: cells match the fill exactly for bookcase/TV/wardrobe/sliding presets,
  corner/filler give none, `shelfSupport` reasons tested, fill goldens unchanged without `reserved`, reserving one cell removes only
  its instances.
  As built (09s-2): storage/cells.ts holds `storageFrame` (was `runsOf`), `zoneCells`, `shelfCells`, `shelfCellsWorld`,
  `shelfHostOf`, `shelfFit`, `shelfSupport` (+ `SHELF_SIDE_GAP`, `SHELF_HEADROOM`, `shelfCellKey`); `storageFill` reads its cells
  from `zoneCells` and takes `reserved` (keys `b2z1:0`). The fill ignores the LED (as before); hosting cells lower the ceiling by
  `LED_STRIP.height`. Policy is left to callers (Q1/Q5 open): each cell carries `front`, `closedFront` (DOOR/GLASS or sliding
  panels), `sliding`, `moduleHasHang`; validation-style `shelfSupport` never looks at doors. `shelfSupport(host, shelf, footprint,
  height, {recessed, baseY})` gives `shelf-missing | shelf-zone | shelf-recess | shelf-footprint | shelf-height | base-height`.
  A reserved cell frees cap budget, so with a cap reached later cells may gain instances (no preset reaches the cap).
  Fill unchanged: `__golden__/fill-presets-09s.txt` was recorded before the extraction (7 presets + LED, top box, 2-panel sliding,
  4 seeds each) and still matches, as do the 09r-8 goldens.
- 09s-3 Validation + re-seat. Files: packages/scene-engine/src/validation.ts, surfacePlacement.ts or new shelfPlacement.ts
  (`reseatShelfGuests`, `shelfSpot`), tests. Done when: every reason in 3.3/3.4 has a test, per-level overlap, re-seat steps 1-4 on
  interior/size/count fixtures, idempotent, server-side `validateScene` passes a saved shelf scene.
  As built (09s-3): storage/shelfHost.ts holds `SHELF_HOSTING_POLICY` (PROVISIONAL, owner Q1/Q2/Q5: `closedFronts: 'while-open'`,
  `noFit: 'floor'`, `wardrobeShelves: true`; one constant to flip), `shelfCellHostable`, `shelfCellOffered(cell, exposed)` (for
  09s-5), `isStorageHost` and `storageShelfHost(item, templates, polygon)` (the editor's `moduleCarcassPlan` layout at the derived
  pose). `validateScene`: a SURFACE guest with `shelf` is judged by `shelfSupport` (carries rule and `SURFACE_HOST_NO_LONGER_ALLOWED`
  as for the top), BLOCK `ANCHOR_SURFACE` with `details.reason` = the support reason, `shelf-invalid` (non-storage host; non-SURFACE
  item; with `host`/`slot`/`runId`) or `host-disabled`; a closed door never matters. Without a template catalogue (AI-propose callers)
  a shelf is not judged. Same-host guest overlap is per level (top or cell key). shelfPlacement.ts: `shelfSpot` (cell centre, then a
  5 cm grid front row first, `avoid` sibling footprints) and `reseatShelfGuests(before, after, {room, products, templates, policy?})`
  → `{scene, moved, toFloor, removed}`: only guests of storage hosts that are a new object in `after`; steps 1-4 as §3.5 (top guests:
  top first, then cells, then no-fit), floor = in front of the host at the guest's x, 5 cm clear, raised-area elevation; untouched
  guests stay the same object (idempotent). Re-homing guests of replaced members stays with 09s-4. Note: a guest put on the floor
  whose product does not allow FLOOR will BLOCK `ANCHOR_SURFACE` until moved (Q2). Tests: shelfPlacement.test.ts (18).
- 09s-4 Editor wiring + fill yield. Files: apps/web/src/editor/kitchen.store.ts, editor.store.ts (`carryAndRelevel`, notice),
  storage.ts, three/StorageItemMesh.tsx, three/storageFillState.ts, i18n. Done when: store tests cover move, resize, interior edit, bölüm
  count change, undo; the fill of an occupied cell is gone and comes back when the guest leaves.
  As built (09s-4): the web declares `storage-shelf-v1` (editor.api.ts, last in `SUPPORTED_SCENE_CAPABILITIES`), so a design with
  shelf guests opens editable. Re-seat: `checkUncached` in kitchen.store.ts runs `reseatShelfGuests(start, derived)` right after
  `deriveRunPoses` for every non-transient check, so `commitRun`, the coalesced `step` and the run-drag drop all re-seat inside the
  same write (one undo entry; drag frames stay a rigid carry); the moves are part of the validated scene, so a re-seat that would add
  a BLOCK refuses the action like any other. Notice: `reseatNotice(moved, toFloor)` → `runNotice` (toast + live region)
  `editor.storage.shelf.toFloor` (wins) or `editor.storage.shelf.reseated`, `{count}`, tr/en plurals; undo posts none.
  `relevelForRoom` (editor.store.ts) re-seats after `carryAndRelevel` for room edits (no notice: a room edit cannot be refused).
  Replaced members: the only id-changing replacement is the corner change (`cornerChange`), which already re-homes the SURFACE
  guests of the removed module onto the new one before the re-seat; `changeModuleTemplate`, presets and interior edits keep the id.
  A bölüm removed on purpose still takes its guests (unchanged). Fill: `reservedShelfKey(items, hostId)` (sorted string selector)
  → `StorageFillInput.reserved` → `storageFill({reserved})`, so only a guest entering/leaving a cell rebuilds the fill.
  Tests: storage.shelf.store.test.ts (swap, run height, coalesced module height, fewer shelves, bölüm removed, module replaced by a
  filler → floor, undo/redo), storageFillState.test.ts (reserved), capability tests updated.
  Review fixes (Opus, PROVISIONAL pending owner Q2): a guest never refuses the user's storage edit. Step 4 searches the 5 cm grid
  along the host front (guest's x first) and up to `SHELF_FLOOR_REACH` (0.6 m) out for a footprint inside the room; with none, or
  a product without FLOOR in its anchors, the guest is removed (the policy's alternative). In `checkUncached`, a re-seated guest
  that still adds a BLOCK (structure, door swing, step) is removed too and the edit goes through; notice
  `editor.storage.shelf.removed` (wins over toFloor, which wins over reseated); undo restores it in the same step. The
  "reseated" notice counts only `relevelled` guests (another cell, or cell <-> top), not a y re-level or x clamp on the same level.
  Room edits (`relevelForRoom`) keep a guest the re-seat would remove where the carry put it (no silent delete; its BLOCK shows).
- 09s-5 Placement UI. Files: editor.store.ts (`candidates`, `previewSurface`, `moveSurfaceGuest`, `cycleSurfaceHost`), surfacePlacement.ts
  (`surfaceRayHit` cells), three/SurfacePicker.tsx, surfacePointer.ts, pick sheet labels, i18n. Done when: picking tests (front tap, top
  tap, divider tap → nearest cell, door closed vs open, sliding bay), drag between cells, keyboard cycle labels, phone (390 px) tap and
  stepper; axe clean on the pick sheet.
  As built (09s-5): engine `SurfaceSpot` gains `shelf` + `cell` (its `ShelfCellWorld`); `surfaceRayHit` tests a cell spot by its
  front-face entry (`shelfCellRayEntry`, projected onto the cell floor at the shelf front; the hit carries `shelf`), and in `body`
  mode a front/side body entry of a host with cell spots picks the cell nearest the entry point in the front plane within
  `SHELF_FRONT_REACH` (4 cm: dividers, shelf edges), else the host's top spot as before, else its nearest cell at any distance; a
  cell beats a body entry within 1 mm. `surfaceSpotIndex(spots, hostId, shelf?)`; `seatShelfGuest` (was the private `seatInCell`)
  is exported for the editor's clamp. Editor: `candidates` appends, after a storage host's top, one spot per hostable cell where
  `shelfSpot` fits (avoiding the siblings on that cell) and `shelfCellOffered(cell, exposed)` allows (policy read, nothing hard
  coded), with `level` = place among the bay's hostable cells bottom first; size-family (bedding) guests keep to tops.
  `supportGuestDetailed` judges a guest with `shelf` by `shelfSupport` (clamped by `seatShelfGuest`), reasons
  `editor.surface.shelf-*`; `spotGuest` sets or drops `shelf`; `previewSurface`/`moveSurfaceGuest` follow the hit's level (drag
  clamps inside a cell, crosses to another cell's front, top <-> cell); `sameSurfacePlacement` compares the level. Gating: the
  view stays out of the store (I1): `storageShelfExposure.ts` (`shelfCellExposed`: sliding = its bay exposed, clear glass always,
  a door = a hinged group over its zone open) is installed by `StorageItemMesh` through `setShelfExposure`, and an open pick re-lists
  (`refreshSurfacePick`, keeps its spot when still offered) when a front opens or closes. "Kapağı açın": `closedHosts` (fitting
  cells only behind closed fronts): no spot at all -> notice `editor.surface.openDoors`; a body tap on such a host previews its
  top with that hint. Banner: second line "Bölüm n · Raf m · i / N" or "Üst yüzey" beside shelves, ‹ › steppers (44 px, at the
  top: never under the sheet). Tests: shelfPlacement.test.ts (ray picking, 5), storage.shelfPick.store.test.ts (7),
  SurfacePlacementUI.test.tsx (label, 44 px, axe). Not run: Playwright/visual (09s-6); the phone stepper is the existing banner.
- 09s-6 E2E + visual pass. Files: apps/web/e2e/storage-shelf-hosting.spec.ts (helpers from e2e/storageEditor.ts), CV3-09-validation.md
  §6s. Done when: the spec passes on desktop and the emulated iPhone 15 project on the mirror CI, and §8 screenshots are recorded.
  As built (09s-6): apps/web/e2e/storage-shelf-hosting.spec.ts runs on `desktop` and `iphone` (the iPhone 15 project's
  `testMatch` now takes this spec too; the Pixel `mobile` project skips it). Its `beforeAll` publishes a small vase through a
  vendor with a parametric model (as guest-list.spec.ts: the worker must run; the editor catalogue lists `has3d` products only).
  Tests: (1) bookcase → "Ürün ekle" → the vase card → a lower shelf (Raf 2/3 whose cell holds fill: the fill is seeded per module)
  picked by a click (desktop) or a tap on the shelf below plus › / ‹ (phone; the steppers are hit-tested on top, ≥ 44 px) → placed
  with `shelf` and y = the cell floor, that cell's fill 0 and the total down by exactly its count; the bölüm's shelf count stepped
  down until the shelf is gone → re-seated on a lower cell, notice "1 ürün yeniden yerleştirildi", one undo step (the stepper's
  600 ms coalescing is waited out) → undo restores shelf and guest → save + reload keeps `shelf`. (2) desktop drag from Raf 2 to
  Raf 3 (one undo step, undo puts it back). (3) door gating (provisional `closedFronts: 'while-open'`): a hinged "Raflı" wardrobe
  offers only its tops while closed, the opened module's cells while open, none again when closed; a sliding "Raflı" wardrobe
  offers only the exposed bay's cells.
  Bug fixed: the in-run pick box of a storage module (its whole envelope, `useInRunPickBox`) is nearer than a guest on a shelf,
  so a shelf guest could not be clicked, selected or dragged; the box now yields a ray that meets one of its shelf guests
  (`three/shelfGuestRay.ts`, shelfGuestRay.test.ts).
  Results on 5374/3201: the first run hit 400 PLACEMENT_BLOCKED (base-height) at the save because the API was a build from
  before 09s; after `nest build` and an API restart the whole spec passes: desktop 3/3, iphone 2/2 (drag is desktop-only),
  save + reload keeps `shelf` on both.
  GPU screenshots (headed Chromium, Metal) in CV3-09s-after/: bookcase-vase-lower-shelf-desktop (two vases on lower shelves of
  two modules, resting on the shelf, only their cells empty), bookcase-occupied-shelf-closeup-desktop, wardrobe-open-inner-shelf-
  vase-desktop (opened hinged "Raflı" wardrobe, vase on an inner shelf), phone-pick-banner-shelf-stepper-390 (banner "Kitaplık /
  Bölüm 1 · Raf 2 · 14 / 22" with ‹ ›, no sheet over it). No console errors. The test vase draws as its photo proxy box (the
  parametric GLB is not shown; test data, not checked further). Not done: CV3-09-validation.md §6s, §8 items 2 and 5 (tall item
  refused, module moved/rotated) as screenshots, and the run on the mirror CI.

## 7. Test plan

Unit (targeted runs only, maxWorkers=2): cells.test.ts (geometry per preset, LED, sliding track zone), fill.test.ts (reserved),
shelf validation tests (fit, height, footprint, zone, recess, invalid, per-level overlap, base-height tolerance), reseat tests (steps
1-4, idempotent, one commit), capabilities test, web store tests (pick spots, gating, cycle labels, re-seat notice, undo), picking tests
in three/surfaceGuestPicking.test.tsx style.
Playwright (one spec, `storage-shelf-hosting.spec.ts`): create a 2-bölüm bookcase → pick a vase from the catalogue → tap the second
shelf cell front → place → assert the saved item has `shelf` and y = shelf top, and the cell's fill count dropped → change the shelf
count in the interior editor → guest re-seated, notice shown → reload, still there → drag it to another cell → undo. Phone project:
tap-place on a lower shelf plus the ‹ › stepper. Full suite only on the mirror CI.

## 8. Visual checks (done by the implementer, GPU screenshots)

1. Vase on a lower open bookcase shelf: rests on the shelf (no gap, no sink), fill gone in that cell only.
2. Tall item refused for a low cell; preview shows the reason; fits a taller cell.
3. Wardrobe with doors closed: no door cells offered; opened: offered; guest hidden again when closed, glass shows it.
4. Sliding wardrobe: only the exposed bay's cells.
5. Interior edit (fewer shelves): guest re-seated, notice; module moved/rotated: guest follows.
6. Phone 390 px: pick sheet label and stepper readable, tap on a lower shelf works.

## 9. Owner questions (Dilara)

**Decided 2026-12-01 (Dilara: "the proposals are fine"):** Q1 offered only while opened in the editor; Q2 floor in front of the
module with a notice (removed + notice when no floor spot fits, per the 09s-3/4 review fix); Q3 the whole cell is emptied; Q4
pick-and-tap is enough for v1 (no "Üzerindekiler" list for storage); Q5 every STORAGE / STORAGE_SLIDING shelf zone hosts.
`SHELF_HOSTING_POLICY` is no longer provisional.

Q1. Behind closed fronts: offer DOOR and sliding cells only while opened in the editor (proposed), never, or always?
Q2. When no shelf or top fits after an edit: put the item on the floor in front of the module with a notice (proposed), or delete it
    (undoable) with a notice?
Q3. Fill yield: empty the whole cell (proposed, deterministic) or only the stretch the guest occupies?
Q4. Should storage modules get the "Üzerindekiler / Rafa ekle" list (run members are excluded today), or is pick-and-tap enough for v1?
Q5. Wardrobe shelf zones host too (proposed: every STORAGE / STORAGE_SLIDING shelf zone), or only bookcase / TV / vestiyer presets?

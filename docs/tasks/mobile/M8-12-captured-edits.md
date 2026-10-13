# M8-12 — Captured items in the editor: per-design edits and replace

Status: open (architect-reviewed; owner decisions 2026-10-13). Branch `feature/mobile-m8` (main merged, `9f406dd`), worktree
`~/projects/keyif-mobile-m8`.

**Read first:**
- [M8-00-plan.md](M8-00-plan.md): decision 3 (scanned contents stay open to change: move, resize, hide, change type,
  recolour, replace with a catalogue product of the same kind) and plan item 8;
- [M8-20-capture-categories.md](M8-20-capture-categories.md) and its verification ("M8-12 inputs");
- [M8-08-colour-sampling.md](M8-08-colour-sampling.md): `colorHex` on captured objects;
- `M8-qa-status.md` → "Queue after M8-08", item c: the owner-approved edit model.

**Rules:**
- no new dependencies;
- **API e2e only the isolated way** (DB `keyif_mobile_e2e`, Redis db 5, through a guarded `/tmp` wrapper; never the
  dev DB; no seed). No migration is expected (scene and room documents are JSON);
- never start servers; no browser e2e (the dev servers do not serve this worktree); unit tests only for web/mobile;
- `/tmp/keyif-m8-12-*` paths;
- no `.expo` symlink or `.gitignore` edits; do not edit `M8-qa-status.md`; do not commit.

## Owner-approved model (2026-10-13; do not change)
1. Editor edits of captured objects (hide, colour, move, "replaced by product X") live **per design** in
   `SceneDocument.capturedEdits`. They are undoable and never change the room's other designs.
2. Moves are stored as a **delta from the scanned pose**.
3. Edits whose captured id no longer exists in the room are ignored.
4. One `effectiveCapturedObjects(room, scene)` in `@keyif/scene-engine` is used by client and server validation, 3D and
   2D.
5. Type corrections that state the room's truth ("this is a column") stay in the **room** document.
6. Replace uses the replace mode that PR #19 brought to main.

## Today (verified on the merged branch)
- **Rendering:** `apps/web/src/editor/three/CapturedObjectsMesh.tsx` draws visible captured objects as grey 40 %
  boxes with `raycast={() => {}}` (not selectable). `FloorPlanView.tsx` ≈ 213 draws visible ones as dashed polygons.
  Both read `room.capturedObjects` directly (`Viewport.tsx` ≈ 90).
- **Validation:** `validateScene(room, scene, products)` (`packages/scene-engine/src/validation.ts` ≈ 164) builds
  obstacles from `room.capturedObjects.filter(isCapturedFloorObstacle)` (≈ 207). It runs in the web store
  (`editor.store.ts` ≈ 361, 448, 472, 1010, 1022, 1057, 1122, 1146) and on the server (`designs.service.ts` ≈ 250).
- **Scene document:** `SceneDocumentSchema` has `items`, finishes, `openings` (per-opening style keyed by opening id),
  `lighting`. No captured-object field.
- **Selection and replace:** `selectedId` holds a placed item id; the floating toolbar in `PlacedItemMesh.tsx`
  (≈ 160–260) offers replace (`startReplace` → `CatalogSheet` in replace mode, filtered by `category` and one
  `anchorType`), rotate and height inputs. `replaceItem` (`editor.store.ts` ≈ 597) swaps a placed item's product in
  one `commit` (undo entry). `CatalogSheet` locks only to a root category (`lockedRoot`, ≈ 41–47).
- **Mapping:** `catalogCategoryForCaptureKey(key)` (M8-20) returns a category slug or undefined.
- **Mobile** has no native editor (the editor is the web app in a WebView); it needs no change here.

## Design

### 1. Schema (`@keyif/scene-schema`)
```ts
CapturedEditSchema = z.object({
  capturedId: z.string().min(1),
  hidden: z.boolean().optional(),
  colorHex: ColorHexSchema.optional(),          // overrides the scanned colour
  move: z.object({ dx: finite, dz: finite, dRotationY: finite }).optional(),  // metres / radians from the scanned pose
  replacedByItemId: z.string().min(1).optional(),  // a PlacedItem in this scene
});
SceneDocumentSchema.capturedEdits: z.array(CapturedEditSchema).max(300).optional()
```
- At most one edit per `capturedId` (superRefine). Absent = no edits; legacy scenes parse unchanged.
- An edit with no field set is dropped on write (the store never keeps empty edits).

### 2. `effectiveCapturedObjects(room, scene)` (`@keyif/scene-engine`)
Returns the room's captured objects with the design's edits applied, in room order:
- edits for unknown ids are ignored;
- `hidden: true` → `visible: false`;
- `colorHex` replaces the scanned `colorHex`;
- `move` → `position.x += dx`, `position.z += dz`, `rotationY += dRotationY` (y unchanged);
- `replacedByItemId` that names an item present in `scene.items` → the object is **removed** from the result (the
  product stands in for it). If the item no longer exists, the edit is ignored and the scanned object is back.
- Pure; memoisable by reference. Export a companion `capturedEditFor(scene, id)`.

**Callers switch to it:** `validateScene` (obstacles), `CapturedObjectsMesh`, `FloorPlanView`. The server picks it
up through `validateScene`.

### 3. Editor (web)
**Selection.** Captured objects become selectable in 3D and in the plan view. Use a separate
`selectedCapturedId` in the store (do not overload `selectedId`); selecting one clears the other. Hidden objects are
not drawn and cannot be selected, except from the restore list below.

**Toolbar** (a `CapturedObjectToolbar`, modelled on the placed-item toolbar; same drag handle, positioning and
keyboard behaviour):
- title: the type name in the app language (`captureKeyLabel`), plus "Scanned" ("Taranan") as a small badge;
- **Hide** ("Gizle");
- **Colour** ("Renk"): a small swatch palette (the scanned colour first, then 11 neutral/wood tones) and "Scanned
  colour" to clear the override;
- **Rotate**: the same degree input and ±15° buttons as items (writes `move.dRotationY`);
- **Move**: drag on the floor plane in 3D for floor objects (same pointer pattern as floor items, no wall snapping in
  v1), plus nudge buttons in the toolbar (±5 cm on x / z) for keyboard and touch. WALL/CEILING captured objects get
  no move in v1.
- **Replace** ("Ürünle değiştir"): opens `CatalogSheet` in replace mode for the captured object (see 4).
- **Reset** ("Taranana dön"): removes this object's edit.
- Every action is one `commit` (undo/redo). Escape deselects.

**Hidden items list.** The editor menu gains "Hidden scanned items (n)" ("Gizlenen taranan eşyalar"), listing hidden
captured objects with "Show" ("Göster").

**Rendering.** `CapturedObjectsMesh` uses the effective objects, the effective `colorHex` (fallback grey) at 60 %
opacity, and an outline when selected. M8-13 later swaps boxes for proxy meshes.

### 4. Replace a captured object with a product
- `startReplaceCaptured(capturedId)` opens `CatalogSheet` in replace mode with:
  - `category`: `catalogCategoryForCaptureKey(object.category)`. `CatalogSheet` must accept a **non-root** slug
    (resolve the node anywhere in the tree, show its children as chips). If the slug is missing (renamed or absent),
    open without a category;
  - `anchorType`: the object's `effectiveAnchor`, **only if** the category's placement allows it; otherwise none. The
    placement rule is not exposed to the web today: in v1 use no anchor filter when the effective anchor is not FLOOR.
- On pick, one `commit`:
  - add a `PlacedItem` for the product at the captured pose (centre x/z, `rotationY`; FLOOR → floor elevation; WALL →
    nearest wall index and the object's y; CEILING → ceiling). Use the existing add path so snapping, `assetVersion`
    and fixture lighting rules apply;
  - set the captured edit's `replacedByItemId` to the new item.
- Deleting that placed item later brings the scanned object back (the edit is then ignored; the store also drops
  edits whose `replacedByItemId` no longer exists on the next commit).
- **SURFACE products** (hob, faucet, microwave) need a host item; a captured countertop is not one. v1 **excludes**
  SURFACE products from captured replace (filter them out in the sheet) and shows a short note "Products placed on a
  counter can't replace a scanned item yet." Hosting on captured surfaces is a later task.
- The quota is not enforced in replace mode (same as PR #19), but replacing a captured object **adds** an item: count
  it against `placementsPerDesign` like an add. If the quota is full, show the existing quota message.

### 5. Room truth: retype stays in the room document
Retyping in the editor is **out of scope** for M8-12 (it needs a room-level endpoint and touches every design). It is
listed as M8-12b. The toolbar shows the type read-only.

### 6. Server
- `SceneDocumentSchema` parsing (designs create/update) accepts `capturedEdits`; nothing else changes.
- `designs.service.ts` `evaluate` gets effective obstacles through `validateScene`.
- No DTO change unless the design DTO lists scene fields explicitly (check; the scene is free-form JSON today).

### 7. i18n and accessibility
TR/EN for every new string (TR informal). Toolbar buttons have labels; the selected captured object is announced
("Selected: TV unit, scanned"); 44 px targets on touch (the editor runs in the mobile WebView).

## Tests
- **scene-schema:** `capturedEdits` optional/legacy, one edit per id, max 300, invalid hex rejected.
- **scene-engine:** `effectiveCapturedObjects` (hide, colour, move, rotation, replace present/absent, unknown id
  ignored, order kept, input not mutated); `validateScene` uses the moved pose and drops hidden/replaced obstacles.
- **web (vitest):** store actions (select, hide/show, colour/clear, rotate, nudge, drag end, reset, replace) each one
  undo step and redo; empty edits dropped; deleting the replacing item restores the object; quota on replace;
  `CatalogSheet` with a non-root slug and a missing slug; SURFACE products filtered for captured replace; toolbar and
  hidden list render and are labelled; `CapturedObjectsMesh` / `FloorPlanView` use effective objects.
- **API e2e (isolated):** a design saved with `capturedEdits` round-trips; a hidden or replaced captured object no
  longer causes its obstacle issue; edits for unknown ids are accepted and ignored; legacy designs unchanged.

## Verify
- Build `@keyif/scene-schema` and `@keyif/scene-engine` first.
- scene-schema / scene-engine tests; web typecheck, lint and unit tests; mobile typecheck and jest (shared packages
  changed); API lint, typecheck, whole isolated e2e, `api-client check`.

Write `docs/tasks/mobile/M8-12-verification.md` with the owner's phone/browser steps (select, hide, show from the list,
recolour, rotate, drag, nudge, reset, replace a scanned fridge with a catalogue fridge, delete the product to bring
the scan back, undo/redo each, open a second design of the same room and see none of the edits).

## Architect review (must follow; overrides anything above)
1. **Correction:** PR #19's replace mode filters only by `anchorType`; `EditorPage.tsx` ≈ 321–330 passes no
   `category` in replace mode. The placed-item toolbar is `SelectionToolbar`, `PlacedItemMesh.tsx` ≈ 117–265.
2. **Consumers:** only `validation.ts` ≈ 207, `Viewport.tsx` ≈ 90 (`CapturedObjectsMesh`) and `FloorPlanView.tsx`
   ≈ 213 read `room.capturedObjects` for a design. Cost, messaging, walkthrough, thumbnails and mobile do not. The hidden
   list reads the raw room objects.
3. **Schema.**
   - `.max(150)` (matches `@ArrayMaxSize(150)` on captured objects).
   - The superRefine sits on the `capturedEdits` array (keep `SceneDocumentSchema` a plain `ZodObject`): unique
     `capturedId` **and** unique `replacedByItemId`.
   - `dx`, `dz`, `dRotationY` are **world-frame**; the translation is not rotated by `dRotationY`, which turns the
     object about its own centre. `y` never changes (a moved object does not follow a raised area; accepted in v1).
   - Swatch constants are lowercase (`ColorHexSchema`).
   - Room PATCH keeps captured ids and shifts positions (`rooms.service.ts` ≈ 221, 372), so deltas stay valid; a
     re-capture makes new ids, so its edits are ignored (rule 3).
4. **What may be edited.** `item`/`fixture` roles: every action. `structure`/`opening`/`surface` roles: hide and
   colour only (no move, rotate or replace: room truth, rule 5). WALL/CEILING `effectiveAnchor`: no move and no rotate
   (like WALL items, `editor.store.ts` ≈ 716).
5. **`effectiveCapturedObjects`:** one `Map` of edits and one `Set` of item ids, O(n+m), new objects only for edited
   ones, and the **same array reference** when there are no edits. `validateScene` calls it internally (signature
   unchanged). `Viewport`/`FloorPlanView` `useMemo` on `[room, scene.capturedEdits, scene.items]`.
6. **Replace does not use `addItem`** (it commits by itself, selects, forces `wallIndex = 0`, ignores WALL `y`, sets
   `rotationY: 0`, does not snap or clamp; `editor.store.ts` ≈ 465, 527–528, 641, 666). Extract a pure
   `buildPlacedItem(room, scene, product, pose?)` that `addItem` also uses, then **one** `commit` adds the item and
   sets `replacedByItemId`. Pose:
   - FLOOR: captured x/z and `rotationY` through `clampFootprintToPolygon` (else `ROOM_BOUNDARY` BLOCK and the server
     rejects the save, `designs.service.ts` ≈ 123); `y = floorElevationAt`;
   - WALL: nearest wall by segment distance, projected onto it plus `inwardNormal * depth/2`; `y = min(object.y,
     maxY)`; rotation from the wall;
   - CEILING: `ceilingElevationAt − h`.
   - Then `selectedId` = the new item, `selectedCapturedId` cleared.
   - A vitest checks the forward axis of a FLOOR replace against a real RoomPlan sample (captured `rotationY` and
     width/depth versus the GLB front may differ by 90° or 180°).
7. **Anchor filter:** always pass `anchorType = effectiveAnchor(object)` to the server and offer replace only for
   FLOOR, WALL or CEILING. This excludes SURFACE server-side; **no client filter** (it breaks paging and
   `catalog.emptyNo3d`). Keep the "products placed on a counter later" note. Bundles stay excluded.
8. **CatalogSheet:** find the locked node anywhere in the tree (recursive); a missing slug → `category = undefined`
   (the server includes descendants, `products.service.ts` ≈ 52–57). Captured replace counts as an add: `atLimit`
   applies (`CatalogSheet.tsx` ≈ 69; the server enforces `scene.items.length`, `designs.service.ts` ≈ 121).
9. **Store.**
   - Replace `replaceItemId` with `replaceTarget: { kind: 'item' | 'captured'; id } | null`; update `openSheet`
     (≈ 400), `startReplace` (≈ 414), load (≈ 365) and `EditorPage.tsx` ≈ 321.
   - Every captured action goes through a pure `withCapturedEdit(scene, id, patch)` that drops empty edits and deletes
     `capturedEdits` when it becomes empty (legacy scenes round-trip byte-identical).
   - Prune `replacedByItemId` inside `removeItem`'s own mutate (≈ 733); no generic prune on every commit. Undo restores
     both.
   - After undo/redo, clear `selectedCapturedId` if the object is no longer selectable.
   - `select()` and load clear `selectedCapturedId`; `clickClearsSelection` and `onPointerMissed` (`Viewport.tsx`
     ≈ 197) handle both selections.
10. **Keyboard** (`EditorPage.tsx` ≈ 141–163): with `selectedCapturedId`, Delete/Backspace **hides** (never
    `removeItem`); R rotates only when allowed (item 4); Escape clears either selection; arrow keys nudge (optional).
11. **3D picking:** the captured handler acts only if `e.intersections[0]` is a captured mesh, and only when
    `editable && !dragging && !wallPick`; off in WALKTHROUGH and FLOOR_PLAN. Plan view: `onClick` like items
    (`FloorPlanView.tsx` ≈ 251).
12. **Scope:** v1 = schema, engine, select (3D and plan), hide/show + list, colour, rotate, nudge (±5 cm, ±1 cm with
    Shift), reset, replace. **3D drag moves to M8-12c** (owner decision below).
13. **Server:** no DTO change (`designs.service.ts` ≈ 106 parses the scene). `duplicate` copies scene JSON with the
    same item ids (≈ 181–193), so edits stay valid: add an e2e assertion. Payload ≈ 25 KB at 150 edits, under the
    100 KB default.
14. **Tests to add:** duplicate `replacedByItemId` rejected; Reset is one undo step; WALL/CEILING replace pose and the
    FLOOR clamp; `openSheet(null)` clears `replaceTarget`; captured replace at the quota blocked; keyboard routing
    (Delete on a captured selection leaves `items` untouched); structure roles get no move/replace buttons;
    `effectiveCapturedObjects` returns the same reference with no edits; API e2e: a duplicated design keeps its edits,
    a moved obstacle raises `CAPTURED_OVERLAP` at its new pose.
15. **i18n label:** `captureKeyLabel(toCaptureKey(o.category, undefined, o.rawCategory), locale)` (`category` may be a
    raw label, `capture.e2e.ts` ≈ 160).

## Owner decisions after the review (2026-10-13; override anything above)
1. A design may **hide and recolour** scanned structure/opening/surface objects (e.g. a false detection); no move,
   rotate or replace for them.
2. v1 moves with nudge buttons (±5 cm, ±1 cm with Shift) and rotate. **3D drag is M8-12c.**
3. Replace shows only products with the scanned object's anchor type (architect item 7).

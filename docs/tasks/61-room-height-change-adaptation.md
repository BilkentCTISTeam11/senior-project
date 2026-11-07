# 61 — Room height change: products follow the ceiling or warn

Status: spec rev 2 (architect review resolutions applied, see end) · Branch `feature/editor-mobile-ux` · Owner report 2026-11-03.

> "When I change the room via *Odayı özelleştir*, windows, rails and chandeliers don't adapt. I lowered a
> 285 cm room to 200 cm and got problems. Doors/windows, wall items and tall floor products should warn. The
> chandelier should stay on the ceiling or warn, and be lowered by dragging the orange cylinder."

**Dependency.** Task 57 (korniş/rail, `b80f4dde`, plus 57-A/B/C) is **not** in this branch: it lives only on
the local branch `fix/editor-sun-ceiling` (`git merge-base --is-ancestor b80f4dde HEAD` → false). On HEAD a
`CurtainRail` has no `mount` (`packages/scene-schema/src/index.ts:287-293`). Part E assumes 57 is merged first.

## 1. Current behaviour (verified)

Entry point: ToolRail "Odayı özelleştir" (`apps/web/src/editor/chrome/ToolRail.tsx:138`) → room tab
`DimensionsTab` (`sheets/StyleSheets.tsx:1416`). Ceiling must be 2–6 m (`DimensionsTab.tsx:191`); save is a
PATCH `/rooms/:id`, then `setRoom(result.document)` (`DimensionsTab.tsx:225-236`). No pre-save check of the
scene. `setRoom` (`editor.store.ts:3302-3351`) runs, for the scene and every undo/redo entry:
`reprojectWallItems` → `pinFixedItems` → floor relevel → `carryAndRelevel`, then re-validates.

Probe (scene-engine, 4×4 m room, 285 → 200 cm, same pipeline as `setRoom`; door 210 cm, chandelier 60 cm tall
hung with 30 cm drop at y=1.95, 240 cm wardrobe, AC at y=2.40):
`[VERTICAL_BOUNDARY BLOCK chandelier] [VERTICAL_BOUNDARY BLOCK wardrobe] [OPENING_FRAME_COLLISION BLOCK AC]`,
chandelier y stays 1.95, AC silently lowered to 1.70, door: **no issue at all**.

| Thing | Today | Where |
|---|---|---|
| Chandelier / pendant (CEILING, not flush) | Stored as absolute bottom `position.y`; not touched by `setRoom`. Lowering → pokes through ceiling → `VERTICAL_BOUNDARY` **BLOCK**; rod hidden (gap ≤ 0). Raising → rod just grows (drop length changes). | `mountRules.ts:39-43,104-123` (pin only non-adjustable), `PlacedItemMesh.tsx:1094-1112`, `validation.ts:449-479` |
| Spots, LED strips, panels (flush) | Re-pinned to the new ceiling. OK. | `mountRules.ts:28-30,82-101,107-123` |
| Wall items (TV, shelf, AC…) | Silently lowered so the top fits the lowest ceiling over the footprint; no notice. Can land in a door frame zone (probe). Taller than the room → y=0 and still BLOCK. | `wallReproject.ts:87-101,230-239` |
| Floor items taller than ceiling | Relevel to floor, then `VERTICAL_BOUNDARY` **BLOCK** → autosave fails with the misleading "overlaps a wall, a door or another product". | `editor.store.ts:3311-3323`, `EditorPage.tsx:87-88`, `api/.../designs.service.ts:250-257` |
| Room-wall doors/windows | `sillHeight+height` never re-checked on a ceiling change; server accepts; renderer clips the hole at the ceiling. Only the resize form and capture review check it. | `rooms.service.ts:536-566`, `extrude.ts:427-428`, `openings.ts:116`, `captureChecks.ts:233` |
| Interior-wall doors/windows | Server rejects the **whole room save** (`STRUCTURE_OPENING_INVALID`); the form shows a generic error. | `rooms.service.ts:685-691`, `structureOpenings.ts:156`, `DimensionsTab.tsx:304` |
| Curtain rails (HEAD) | `rail.height` stored, never clamped on a ceiling change; curtains pinned to it → top above ceiling → BLOCK. | `curtainRails.ts:29-31`, `mountRules.ts:91-96` |
| Curtain rails (57-D) | Korniş = lowest local ceiling − 4 cm; wall rail clamped to ceiling − 5 cm, not below the window head; `setRoom` re-hangs curtains. A curtain longer than the rod → y=0, still above ceiling → BLOCK. | `fix/editor-sun-ceiling:curtainRails.ts:103-113`, its `editor.store.ts:3196` |
| Columns / interior walls | Extruded floor-to-ceiling; follow automatically. | `validation.ts:279` |
| Other designs of the same room | Not relevelled; on load only flush items are re-pinned, so their chandeliers keep the old y. | `editor.store.ts:1827-1833` |

**Orange cylinder** = `VerticalHeightHandle` (`PlacedItemMesh.tsx:1114-1212`, colour `#c9643a` at `:1210`),
shown for selected WALL/CEILING items that `isHeightAdjustable` (`:193-199`) — so chandeliers **already** have
it. It sets absolute `y` via `setItemHeight` (`editor.store.ts:2817-2831`), range `[0, ceiling − height]`,
mm rounding, no snapping, ceiling taken at the item centre. One undo entry per drag (`setDragging`,
`editor.store.ts:2211-2250`). Keyboard alternative exists: toolbar `HeightInput` "Zeminden alt kenar
yüksekliği (cm)" (`PlacedItemMesh.tsx:371-374,511-575`). No touch-specific hit target.

**Surfacing.** Validation pills: first 2 BLOCKs and 2 WARNINGs (`EditorShell.tsx:69-81,246-265`); item rings
red/amber (`Viewport.tsx:128-133`, `PlacedItemMesh.tsx:1048-1058`). `ITEM_OVERLAP` is floor-vs-floor only, so
a chandelier inside a table is never reported (`validation.ts:696-697`).

## 2. Decisions (recommended)

- **D1 Drop is the invariant for hanging items.** "Drop" = local ceiling − item top. No schema change:
  `position.y` stays the stored truth (server validation, cost, API read it) and drop is derived. A stored
  `drop` field would be a second source of truth; revisit only if other designs of a room must keep exact
  drops (see Q4).
- **D2 Severity follows fixability.** Something the user can fix by moving stays BLOCK. Something a room edit
  made impossible to fit (product taller than its local headroom) becomes a WARNING, so the design still
  saves and the user decides. Doors/windows above the ceiling: WARNING (renderer already clips; a BLOCK would
  make every design of the room unsaveable).
- **D3 Wall items keep today's clamp** (consistent with move/replace, `editor.store.ts:2537-2551`), but the
  room form reports it.
- **D4 Headroom for hanging items:** keep the drop; if the new bottom would be below **1.90 m** over walkable
  floor, shorten the drop down to flush to keep 1.90 m; if flush still is below 1.90 m, stay flush and warn.
  Over furniture (dining table, island) a low pendant is normal and gets no headroom warning.
  (rev 2, B2) Shortening applies only where the item's local ceiling went **down**, and never lifts the bottom
  above its previous bottom: target bottom floor = `min(1.90, oldBottom)`. A room edit that leaves the local
  ceiling unchanged (opening/structure edits, refreshRoom) moves no hanging item.
- **D5 No new notice channel** (task 59 compatibility): everything is a `validation.issues` entry or a local
  message inside the room form. 59 can restyle/auto-dismiss pills without touching this task.

## 3. Parts (in order)

**A. scene-engine — fit helpers and issues** (`packages/scene-engine/src/ceilingFit.ts`, new; `validation.ts`)
- `localCeilingOver(room, item, dims)` = min over centre + corners (move the store's `lowestCeilingOver`,
  `editor.store.ts:705-719`, here; validator and store then share it).
- `dropOf(room, item, dims)`, `itemYForDrop(room, item, dims, drop)`; `HANG_MIN_BOTTOM = 1.0`,
  `HEADROOM_BOTTOM = 1.9`, `DROP_SNAP = 0.01`, `FLUSH_SNAP = 0.03` (metres).
- `keepHangingDrops(oldRoom, newRoom, scene, dims)`: for every adjustable CEILING item, re-place by D1/D4.
  `liftUnderCeiling(room, scene, dims)` for load (old room unknown): only items poking through go flush.
- (rev 2, B4) `roomChangeImpact` does **not** live here: the relevel pipeline (`carryAndRelevel`, 57's
  `hangCurtains`) is web-only. See Part B/C.
- Validation: split `VERTICAL_BOUNDARY` (rev 2, B1) — emit **`TOO_TALL_FOR_ROOM` WARNING** `details
  {heightCm, ceilingCm}` only when **no position in the room fits**: `height > room.ceilingHeight − localFloor`
  (dropped areas/frame only ever lower the ceiling, so `ceilingHeight` is the room maximum; for WALL/CEILING
  `localFloor = 0` as today) **and** the item rests at its lowest legal y (`|y − localFloor| ≤ 1 mm`; for a
  SURFACE guest, its host is itself TOO_TALL). Everything else stays the BLOCK, in particular an item that only
  fails under a dropped area/frame (CV2-07b D4: fixable by moving) and anything below the floor. New **`CEILING_ITEM_LOW` WARNING** (hanging bottom < 1.90 m and footprint not over a
  non-rug floor item) and **`CEILING_ITEM_CLASH` WARNING** (footprint overlaps a floor item whose top is above
  the hanging bottom). New room-level **`OPENING_ABOVE_CEILING` WARNING**, `itemIds: []`, **one aggregated issue**
  `details {count, headCm (max), ceilingCm}` (rev 2, S3/N2) for room-wall openings with
  `sillHeight + height > room.ceilingHeight` — the same rule as `isOpeningResizeSafe` (`openings.ts:116`), not
  the local ceiling, so ceiling frames do not flag every existing door.
  Server shares `validateScene`, so these reach `designs.service.ts:436` with no API change.

**B. Store — follow on room change** (`editor.store.ts`)
- (rev 2, B4) Extract `setRoom`'s inner `relevel` into an exported pure
  `relevelForRoom(oldRoom, newRoom, scene, products)` (web, `editor.store.ts` or `roomRelevel.ts`); `setRoom`
  and Part C both call it. Order (with 57): re-attach → `keepHangingDrops(s.room, room)` → pin (57: normalises
  rails) → `hangCurtains` → floor relevel → carry; same for `past`/`future`. `roomChangeImpact(oldRoom, newRoom,
  scene, products)` lives in `apps/web/src/editor/roomChangeImpact.ts`: diff of `relevelForRoom` + new issue
  codes of `validateEditorScene(..., { skipWalkway: true })`.
- (rev 2, S1) Undo: the room is not in history; `past`/`future` are relevelled with the same rule, so undo after
  a room edit never restores a longer drop and 285→200→285 does not restore the original drop (accepted, Q3). `load` adds `liftUnderCeiling` after `pinFixedItems` (`:1833`; not dirty, not undoable).
- `moveItem` of a hanging item keeps its drop when it crosses a dropped-ceiling edge (same helper). (rev 2, S2)
  During a drag the drop is read from `dragStartScene`'s item, not the previous frame, so repeated edge
  crossings do not accumulate; no D4 shortening on moves.
- (rev 2, S4) Wherever the store refuses a new BLOCK (`newIssuesFor(..., 'BLOCK')`: duplicate `:1179`,
  `moveItem` `:2623`, catalogue add/replace), also refuse a **new** `TOO_TALL_FOR_ROOM`, so a user cannot
  place a 240 cm wardrobe into a 200 cm room; existing too-tall items still move freely (issue not new).
- (rev 2, S5) `liftUnderCeiling` on load: only items whose top exceeds `localCeiling + recess + 1e-6` move,
  to `max(0, localCeiling − height)`; idempotent, no `dirty`, `past` untouched, baselines from `saved`.

**C. Room form — warn before applying** (`DimensionsTab.tsx`)
- Live `roomChangeImpact(room, draftRoom, scene, products)` while editing; an amber Alert above Save:
  "Yeni yükseklikte: 2 ürün sığmıyor · 1 kapı/pencere tavandan yüksek · 1 avize kısaltılacak · 3 duvar ürünü
  aşağı alınacak". If `tooTall` or `openings` is non-empty, the first Save turns the button into
  "Yine de kaydet" (second click saves). No blocking modal.
- Map `STRUCTURE_OPENING_INVALID` to "İç duvardaki kapı/pencere yeni tavana sığmıyor; önce yüksekliğini
  düşürün." (today it falls through at `:304`). (rev 2, B3) Also pre-check client-side with
  `validateStructureOpenings({ ...room, ceilingHeight: draft })` before the PATCH (as for ceiling areas,
  `:213-221`): if it fails, show that message and **do not** offer "Yine de kaydet" (the server would reject).
  "Yine de kaydet" only covers warnings the server accepts (`tooTall`, room-wall `openings`). The confirm state
  resets whenever the draft changes; the Alert is `role="status"`.
- (rev 2, N1) The impact is recomputed debounced (~250 ms) and only for a parseable, in-range draft.
- After save the success Alert (`:596`) appends the same counts once.

**D. Orange cylinder = drop handle for hanging items** (`PlacedItemMesh.tsx`, `editor.store.ts`)
- Same mesh, colour and drag plane; for CEILING items the store gets a new `setItemDrop(id, drop)` (WALL keeps
  `setItemHeight`). Range `drop ∈ [0, localCeiling − height − (localFloor + HANG_MIN_BOTTOM)]`; 1 cm snap,
  snap to flush within 3 cm. Drag direction unchanged (down = longer drop).
- Live readout: while dragging, a drei `Html` label next to the handle "Sarkma 30 cm" (pattern
  `DimensionLine.tsx:57`); `aria-hidden`, the toolbar field is the accessible value.
- Toolbar `HeightInput` for CEILING items edits **drop**: label "Sarkma (cm)", `min 0`, `max` as above,
  `step 1`; Enter/blur commit, Escape cancel (existing). Arrow keys via native number input. WALL items keep
  "Zeminden alt kenar yüksekliği".
- Touch: on `(pointer: coarse)` add an invisible coaxial hit cylinder r=0.14 m; the visible one unchanged.
  (rev 2, S6) Make it raycastable (`opacity 0`, `depthWrite false`, not `visible={false}`), limited to the
  handle's own length, and `stopPropagation` so it never steals the item's own select/move gesture.
- (rev 2, N3) `max` drop clamps at 0 when `localCeiling − height < HANG_MIN_BOTTOM` (tall fixture, low room).
  Pointer capture + `setDragging` already stop orbit.
- Undo/persistence unchanged: one undo entry per drag/commit; saved as `position.y`.

**E. Rails and curtains** (after 57 is merged)
- Korniş follows the ceiling; wall rail clamps per `railHeight` — tests only. A curtain longer than its rod
  gets `TOO_TALL_FOR_ROOM` (via Part A's rule), not a BLOCK. Form impact counts rails lowered.
- (rev 2) Fallback removed: Q5 merges 57 first. Note: a curtain longer than its rod but shorter than the room
  has no vertical issue (it rests at y=0); only a curtain taller than `ceilingHeight` gets TOO_TALL.

**F. Copy + markers** — i18n tr/en for the 4 new codes (`editor.issues.*`), form strings, handle label.
(rev 2, S7) Autosave `PLACEMENT_BLOCKED` (`EditorPage.tsx:87-88`) shows `issueText` of the first BLOCK in
`details.issues` instead of the generic "overlaps a wall…" text. The i18n keys land **with Part A**.
Opening issues have no item id: pills only; in floor-plan mode they are hidden like the rest
(`EditorShell.tsx:246`). Amber rings come for free (`Viewport.tsx:131-133`).

**Part order (rev 2, S8):** 0. merge `fix/editor-sun-ceiling` as its own commit (conflicts in 8 files incl.
`lighting.ts`, `Lights.tsx`, `RoomShell.tsx`, `PlacedItemMesh.tsx`, `editor.store.ts`; lighting must keep both
57-A/B and CV2-16a PANEL/LINEAR) + full scene-engine/web suites + lighting/placement e2e, reviewed → A(+F i18n)
→ B → D → C → E tests → F rest.

## 4. Test plan

- scene-engine (vitest): `ceilingFit.test.ts` — drop kept 285→200 and 200→285; D4 shorten/flush; dropped
  area and frame (corner sampling); load lift; impact counts. `validation.test.ts` — TOO_TALL vs
  VERTICAL_BOUNDARY split (floor, wall, curtain, SURFACE guest), CEILING_ITEM_LOW/CLASH with table vs
  walkway, OPENING_ABOVE_CEILING room and none for a fitting window. Re-run `mountRules`, `wallReproject`,
  `curtainRails` suites.
- web (vitest): store `setRoom` drop kept incl. undo/redo entries; `setItemDrop` clamp/snap/one undo entry;
  `HeightInput` drop label and commit; `DimensionsTab` impact Alert + "Yine de kaydet" + structure error.
- API: `designs` save with TOO_TALL_FOR_ROOM saves (200), VERTICAL_BOUNDARY still 400.
- (rev 2) Added: `setRoom` with unchanged ceiling moves no hanging item; user-chosen 1.70 m bottom kept when
  lowering; 285→200→285 drop documented; wardrobe under a dropped area with room headroom → still BLOCK;
  too tall + below floor → BLOCK; store refuses placing a new too-tall product; load twice = same scene, not
  dirty, `past` empty; `refreshRoom` path; aggregated OPENING_ABOVE_CEILING and none with a ceiling frame;
  DimensionsTab interior-opening pre-check (no "Yine de kaydet"); autosave error text; merge step re-runs
  57 + 16a lighting tests.
- Playwright (desktop + mobile 390×844, e2e ports): 285 cm room with door 210, window head 230, chandelier,
  wardrobe 240, AC, korniş → set 200 → preview shows counts → save → chandelier flush at the ceiling,
  warnings visible, design saves; drag the cylinder down 20 cm → field shows 20, undo restores; mobile uses
  touch drag on the enlarged target.
- Evidence `docs/tasks/61-evidence/`: `285-before.png`, `200-form-preview.png`, `200-after-orbit.png`,
  `200-warnings-pills.png`, `drop-handle-drag-desktop.png`, `drop-handle-drag-mobile.png`, `impact.json`.

## 5. Risks

- WARNING for TOO_TALL lets physically impossible scenes save (cost/BOM unaffected) — accepted per D2.
- Splitting VERTICAL_BOUNDARY changes server behaviour for existing designs (more saves pass): intended.
- Legacy designs of other rooms load with chandeliers flush (drop lost) where the ceiling was lowered.
- Pills show only 2 warnings each (`EditorShell.tsx:246-265`); a 200 cm room can produce many — task 59's
  status button should list all; this task does not change the cap.
- Branch order: 57 not merged; Part E rebases onto it and its `setRoom` (`hangCurtains`) conflicts with B.
- Headroom 1.90 m and min bottom 1.0 m are product guesses (Q2).

## 6. Open questions for the owner

1. Doors/windows taller than the new ceiling: warn only (recommended), or offer "kapı/pencereleri tavana
   sığdır" that trims their height on save?
2. Headroom: 1.90 m warning threshold and 1.00 m lowest pendant bottom OK?
3. Too-low chandelier after lowering the ceiling: auto-shorten the drop (recommended) or keep the drop and
   only warn?
4. Should other designs of the same room keep their exact drop (needs a stored `drop` field, schema change)
   or go flush only when they poke through (recommended, no schema change)?
5. Merge task 57 (`fix/editor-sun-ceiling`) into this branch before 61?

## Owner decisions (2026-11-03)
- Q1: doors/windows taller than the new ceiling: warning only, no auto-fit.
- Q2: headroom warning when a chandelier bottom is under 1.90 m over walkable floor; lowest allowed bottom 1.00 m.
- Q3: when the ceiling is lowered, shorten the drop automatically so the bottom stays at or above 1.90 m (still adjustable with the orange cylinder).
- Q4: other designs of the same room: an item poking through the ceiling goes flush on load; no stored drop field.
- Q5 (orchestrator): 61 runs on its own branch `feature/editor-room-height`, created from `feature/editor-mobile-ux` after 60-F is committed, with `fix/editor-sun-ceiling` (task 57) merged in first, so part E builds on the korniş/rail mount code.

## Architect review: resolutions (2026-11-03)

Verified against `feature/editor-mobile-ux` HEAD (+ 60-F WIP ignored) and `fix/editor-sun-ceiling`. Line refs
in §1 hold within a few lines (WIP drift). Body updated where marked "rev 2".

- **B1 TOO_TALL used the local ceiling.** That would downgrade the CV2-07b dropped-ceiling BLOCK (a 240 cm
  wardrobe dragged under a 230 cm soffit in a 285 cm room would save) and swallow below-floor errors. Resolution:
  TOO_TALL only if `height > ceilingHeight − localFloor` and the item rests at its lowest legal y; else BLOCK
  (Part A). Server agrees automatically: `designs.service.ts:436` runs the shared `validateScene`, refuses only on
  BLOCK (`:252`); no other consumer of `VERTICAL_BOUNDARY` exists.
- **B2 D4 would fire on every `setRoom`.** `setRoom` is also called by opening/structure edits and
  `refreshRoom` (7 callers). Shorten only where the local ceiling decreased; floor = `min(1.90, oldBottom)` (D4).
- **B3 "Yine de kaydet" cannot pass interior-wall openings.** `validateStructureOpenings` checks head vs
  `ceilingHeight` (`structureOpenings.ts:156`) and the API rejects the room. Client pre-check, no override (C).
- **B4 `roomChangeImpact` cannot be in scene-engine.** `carryAndRelevel` (`editor.store.ts:1531`) and 57's
  `hangCurtains` are web-only. Extract `relevelForRoom`; impact in web (B).
- **S1** Undo/redo: room not in history; drops shortened in all entries; not restored on raise (accepted, Q3).
- **S2** Drag keeps drop from `dragStartScene`. **S3/N2** Openings: `ceilingHeight` rule, one aggregated issue.
- **S4** Refuse a *new* TOO_TALL in store placement paths (keeps today's add-time refusal).
- **S5** Load lift idempotent, not dirty, not undoable. **S6** Touch hit mesh raycastable, no gesture theft.
- **S7** Autosave error names the real BLOCK. **S8** Merge 57 as step 0 with lighting re-test (8 conflicting
  files; `setRoom` itself auto-merges).
- **N1** Debounce impact, `skipWalkway`. **N3** Drop max clamps at 0. Task 59 spec is not in the repo; D5 holds
  (issues are data only).
- **Owner decision needed:** Q1 says doors/windows "warning only", but interior-wall openings taller than the
  new ceiling are server-rejected today. Recommended: keep that rejection (the form tells the user to lower the
  opening first); alternative: relax `STRUCTURE_OPENING_FIT` to a warning and clip like room walls.


## Implementation notes A/B/E/F (2026-11-03)

**Engine (`packages/scene-engine/src/ceilingFit.ts`, exported from the package index).**
- Constants `HANG_MIN_BOTTOM = 1.0`, `HEADROOM_BOTTOM = 1.9`, `DROP_SNAP = 0.01`, `FLUSH_SNAP = 0.03` (m).
- `localCeilingOver(room, item, size)`: min over centre + 4 corners. The validator and the store's
  `lowestCeilingOver` now both use it.
- `dropOf(room, item, size)` (≥ 0), `itemYForDrop(room, item, size, drop)` (≥ 0).
- For Part D: `dropRange(room, item, size) → { min: 0, max }` with
  `max = max(0, localCeiling − height − (localFloor + HANG_MIN_BOTTOM))` (N3), and
  `snapDrop(drop, max)` (clamp, 1 cm steps, flush within 3 cm, never rounds past `max`).
- `isHangingItem(item, product)`: a CEILING item that `isHeightAdjustable` (not SPOT/LED_STRIP/PANEL/LINEAR).
- `keepHangingDrops(oldRoom, newRoom, scene, products)`: D1/D4/B2 as specified. Shortening uses
  `floor + min(1.90, oldBottom)` and applies uniformly, including over furniture: `min(…, oldBottom)` already keeps
  a low pendant over a table at its old height, so no separate walkable-floor test is needed here.
- `liftUnderCeiling(room, scene, products)`: load fallback (S5).
- `tallerThanRoom(room, height)`: `height > ceilingHeight + 1e-6`.
- Validation: `TOO_TALL_FOR_ROOM` (WARNING, `details {heightCm, ceilingCm}`), `CEILING_ITEM_LOW` (WARNING,
  `details {bottomCm, minCm}`; bottom measured from `floorElevationAt`; skipped over any non-rug FLOOR item),
  `CEILING_ITEM_CLASH` (WARNING, `itemIds [ceilingId, floorId]`, FLOOR items only), `OPENING_ABOVE_CEILING`
  (one room-level WARNING, `itemIds []`, `details {count, headCm, ceilingCm}`). LOW/CLASH are not emitted for an item
  that already has a vertical issue. LOW/CLASH apply only to rod-hung CEILING items (`isHangingItem`, from
  `ProductDims.fixtureType`; corrected in the review fixes below: a flush fixture under a frame or over a podium can sit
  below 1.90 m).

**Web store (`apps/web/src/editor/editor.store.ts`).**
- `relevelForRoom(oldRoom | null, newRoom, scene, products)` (exported, pure): re-attach → `keepHangingDrops` →
  `pinFixedItems` → `hangCurtains` → floor relevel → `carryAndRelevel(…, false)`. `setRoom` uses it for the scene and
  for every `past`/`future` entry (S1).
- `load`: `liftUnderCeiling` after `pinFixedItems`, before `hangCurtains` (not dirty, `past` empty, baselines from the
  saved scene).
- `moveItem`: a hanging item whose x/z changes keeps its drop (mid-drag the drop is read from `dragStartScene`). A
  height-only move (same x/z, e.g. `setItemHeight`/`setItemDrop`) keeps the requested y.
- For Part D: **`setItemDrop(id, drop)`** (metres). Applies `snapDrop` with `dropRange(…).max` and goes through
  `moveItem`, so a drag gives one undo entry (`setDragging`) and a toolbar commit one entry. No-op for anything that is
  not `isHangingItem`. WALL items keep `setItemHeight`.
- S4: `addItem` and `addBundle` refuse a product that is `tallerThanRoom` (non-SURFACE members) with reason and
  `placementNotice` `editor.tooTallForRoom`. `replaceItem` refuses a too-tall replacement unless the current product
  was already too tall. `findDuplicatePlacement` skips candidates with a new `TOO_TALL_FOR_ROOM`. `swapFamilyMember`
  treats a new one as `sizeBlocked`. Existing too-tall items move freely.

**For Part C (`apps/web/src/editor/roomChangeImpact.ts`).**
`roomChangeImpact(oldRoom, newRoom, scene, products, { previousAnchors?, previousSurfaceBindings? })` returns
`{ scene, tooTall: string[], openings: string[], shortened: string[], loweredWallItems: string[],
railsLowered: string[], newIssues: PlacementIssue[], newBlocks: number }`. `tooTall` and `openings` hold only what
is **new** with this edit (an item already too tall, or a door already above the old ceiling, does not count again).
They are the "Yine de kaydet" triggers. Pass the store's `validationBaseline`/`surfaceValidationBaseline`. The impact
validates with `skipWalkway`. It does not check interior-wall openings: C pre-checks those with
`validateStructureOpenings({ ...room, ceilingHeight: draft })` (B3).

**i18n (tr/en).** `editor.issues.{TOO_TALL_FOR_ROOM, CEILING_ITEM_LOW, CEILING_ITEM_CLASH, OPENING_ABOVE_CEILING}`,
`editor.tooTallForRoom`, and ready for C/D: `editor.roomHeight.{impactTitle, impactTooTall, impactOpenings,
impactShortened, impactLowered, impactRails, saveAnyway, structureOpeningTooTall, dropLabel, dropReadout}` (counts
via `{{count}}`, readout via `{{cm}}`).

**S7.** `blockedSaveReason(t, details)` in `issues.ts`: `EditorPage` shows the first BLOCK of the
`PLACEMENT_BLOCKED` body, falling back to the generic text.

**Deviations.**
- B1: TOO_TALL uses `height > ceilingHeight` (the lowest floor in a room is always 0; raised areas are positive), not
  `ceilingHeight − localFloor`. A tall item on a podium can be fixed by moving it off the podium, so it stays a BLOCK.
  This matches B1's "no position in the room fits" and the existing raised-area test.
- S5: `liftUnderCeiling` also lowers height-adjustable **WALL** items that poke through on load, not only
  chandeliers. Otherwise a wall item in another design of a lowered room would stay a BLOCK that `setRoom` would
  have clamped.
- E: a curtain longer than its rod but shorter than `ceilingHeight` gets no issue (the spec's rev 2 note). A curtain
  under a dropped area that is taller than its local ceiling but not taller than the room stays a BLOCK.
- `Draggable.ui.test.tsx` "CEILING drag" now expects a chandelier dragged into a 0.5 m lower area to go down 0.5 m
  (S2), where it used to keep its y.


## Implementation notes C/D (2026-11-03)

**C. Room form (`apps/web/src/editor/sheets/DimensionsTab.tsx`).**
- `draftRoomOf` builds the draft room (ceiling, width/depth or wall lengths, raised/dropped area, frame). It returns
  null for an unparseable or out-of-range draft, or for one that changes nothing (N1). An unchanged outline keeps the
  room's own vertex order, so wall indices compare like for like. `roomChangeImpact` runs 250 ms after the last edit,
  with the store's validation baselines.
- `impactSummary` gives the line "Yeni yükseklikte: 1 ürün sığmıyor · 1 kapı/pencere tavandan yüksek · 1 avize
  kısaltılacak · 1 duvar ürünü aşağı alınacak · N korniş/rail …". It sits in an always-mounted `role="status"
  aria-live="polite"` region (a region mounted later is not reliably announced), with a bold text title and a warning
  icon, so it is not colour only. The width, depth and ceiling fields and the save button reference it with
  `aria-describedby`.
- "Yine de kaydet": with new `tooTall` or `openings`, the first save click arms the confirm and the second saves (the
  spec's two-step). Both the confirm and the preview are keyed to the exact draft, so any edit drops them. Save
  recomputes the impact synchronously, so a click inside the debounce window still asks. Notices alone (a shortened
  drop, a lowered wall item, a lowered rail) save in one click. After a save the success Alert appends the counts once.
- B3: `structureOpeningsTooTall` reports a `validateStructureOpenings` `STRUCTURE_OPENING_FIT` that the draft ceiling
  adds. It shows the live danger Alert "İç duvardaki kapı/pencere yeni tavana sığmıyor; önce yüksekliğini düşürün."
  (described-by), disables the save button and never offers "Yine de kaydet". `save()` checks it again. A server
  `STRUCTURE_OPENING_INVALID` maps to the same text.

**D. Drop handle (`three/PlacedItemMesh.tsx`, `three/dropHandle.ts`, `three/DropInput.tsx`).**
- `VerticalHeightHandle` keeps its mesh, colour, drag plane and screen fallback. For `isHangingItem` it converts the
  target bottom y into a drop (`dropForHandleY` = local ceiling − height − y; down = longer drop) and calls
  `setItemDrop`, which clamps, applies the 1 cm step and snaps flush within 3 cm. WALL items still call
  `setItemHeight`. One drag = one undo entry (`setDragging`).
- While dragging, a `DropReadout` drei `Html` label "Sarkma N cm" (`aria-hidden`) sits beside the handle. It is its
  own component, so the handle stays hook-light for `surfacePickGuards.test.tsx`.
- Touch (S6): on `isTouchFirst()` (`(hover: none), (pointer: coarse)`) a coaxial r = 0.14 m cylinder of the same 16 cm
  length gets the same handlers. It is raycastable (`opacity 0`, `depthWrite false`) and stops propagation only for
  presses on itself. The handle group is tagged `userData { editorInteraction: 'handle', heightHandle: id }`.
- Toolbar: a hanging item shows `DropInput` ("Sarkma (cm)", `min 0`, `max` = `dropRange().max` in cm, `step 1`;
  Enter/blur commit, Escape cancel) where wall items keep `HeightInput`.

**Tests.** `sheets/DimensionsTab.roomHeight.test.tsx` (7), `three/dropHandle.test.ts` (5), `three/DropInput.ui.test.tsx`
(4); shared fixtures `roomHeight.testFixtures.ts`. Playwright `e2e/room-height.spec.ts` (desktop + mobile; mobile drags
with CDP touch). Evidence `docs/tasks/61-evidence/{285-before,200-after,drop-handle-drag}-{desktop,mobile}.png` (the
`200-form-warning-*` PNGs were removed in 61-H: they showed the dropped "Yine de kaydet" flow).

**Deviations.**
- E2E catalogue stand-ins (dev DB): the 218 cm "Arca" wardrobe for the 240 cm one (still taller than 200 cm) and a wall
  painting (`tablo`, top at 2.70 m) for the AC. The dev DB has neither a 240 cm wardrobe nor an AC. No korniş in the
  e2e. The desktop drop drag uses the default orbit view, because the elevation camera was too close to the
  chandelier.
- `impact.json` and a separate pills screenshot were not produced: `200-after-*.png` shows the warning pills.
- The e2e's last step (server save of the 200 cm design) fails against the running API on 3610. That process started
  11:33 and still loads the scene-engine dist from before Part A (rebuilt 12:36), so it returns the old
  `VERTICAL_BOUNDARY` BLOCK for the too-tall wardrobe. Per the rules the API was not restarted. Everything before
  that step passes on both projects.


## Review fixes (2026-11-03)

**Code review.**
- **C1** `roomChangeImpact` also returns `blocked` (items of new BLOCKs). The summary shows "{{count}} ürün kaydı
  engelliyor; kaydettikten sonra taşımanız gerekecek", and `needsConfirm` arms "Yine de kaydet" for new tooTall, openings
  or BLOCKs. Tests: a 2.10 m wardrobe on a 15 cm podium, 285 → 220; an AC above the door, 285 → 235
  (`OPENING_FRAME_COLLISION`; at 240 it lands at the door head and stays legal).
- **C2** `ProductDims.fixtureType` (optional), set by the shared `productDimsOf`. The API's `catalogFor` passes the
  product row's `fixtureType`, and the web passes `EditorProduct.fixtureType`. `CEILING_ITEM_LOW`/`CLASH` are emitted
  only for `isHangingItem`, so SPOT, LED_STRIP, PANEL and LINEAR are skipped. A missing type counts as rod-hung (the
  pre-61 default). Tests cover a ceiling frame, a podium, a cabinet below, the API dims, and the mapper.
- **N1** The form clears `confirmedFor` on every draft-key change. This is done while rendering (React's "adjust state
  on change" pattern), not in each onChange, so it also covers the add/remove/mode buttons. 200 → 201 → 200 does not
  come back armed (test).
- **N2** The preview effect subscribes to `products`, `validationBaseline` and `surfaceValidationBaseline` and depends
  on them.
- **N3** `setRotation` (and so `rotateItem`) keeps a hanging item's drop with `itemYForDrop`. During a drag it reads
  the drop from `dragStartScene`. Test: a 45° turn under a dropped-area edge.
- **N4** `DropInput` sets the native `max = max(range max, shown value)`, so the field is never `rangeOverflow`. The
  hint shows the real range, and the next commit clamps (test).
- **N5** The drop handle (and its touch proxy) of a hanging item now hangs 10 cm **below** the fixture
  (`handleOffsetY`). Wall items keep it above. The editor canvas also uses `editorPointerEvents`, an R3F `filter`
  (`handleHitsFirst`) that puts hits on a `heightHandle` group first. The handle is drawn on top
  (`depthTest: false`), so it must also win the ray. Without the filter, the e2e press went to the 218 cm wardrobe in
  front of it. A three.js raycast test checks a flush chandelier against an in-room camera and the ceiling plane.
- **N6** `newIssuesFor` (severity) and `newIssuesWithCode` (code) share `newIssuesWhere`.
- **N7** New test: `swapFamilyMember` reports `sizeBlocked` for a new TOO_TALL (a wall mirror re-mounted to a 2.10 m
  floor sibling in a 2.00 m room). en uses `_one`/`_other` plurals. A comment explains `STRUCTURE_OPENING_INVALID`.

**Accessibility.**
- **A-B1** The armed message "Kaydedilmedi. {summary}. Bu değişiklikleri uygulamak için 'Yine de kaydet'e basın." sits in
  the always-mounted polite `room-status` region. The save button gets an amber outline (`data-armed`) and an
  `aria-describedby` pointing to the message. "Vazgeç" disarms and refocuses the save button. A second activation within
  400 ms of arming is ignored.
- **A-B2** New token `--color-warning-800: #7a4f10`, used for the impact-box text (the border, tint and icon stay
  amber) and for the issue pills (white on #7a4f10 is about 7:1). `warning-600` is unchanged.
- **A-B3** `focus-within` ring and border on the DropInput and HeightInput wrappers.
- **A-S1** The interior-wall error appears in `room-status`, polite and not an alert, after 800 ms. The save guard
  stays synchronous. Only the save-time error is `role="alert"`.
- **A-S2** The preview box is not live and updates at 250 ms. A visually hidden polite `room-announce` node receives
  the same line about 800 ms after the last edit.
- **A-S3** The blocked save button uses `aria-disabled` (still focusable, `aria-disabled:opacity-50`) and covers every
  disabled reason. A press, or Enter in a field, shows the interior-wall error at once and moves focus to the first
  blocking error.
- **A-S4** DropInput is a `<label>` with the visible word "Sarkma". The aria-label is "Sarkma (cm)". A visually hidden
  "0–N cm" hint is linked with aria-describedby. A polite notice reads "Sarkma en fazla N cm olabilir; N cm yapıldı",
  or "Sarkma N cm yapıldı" for a snap. The control does not render without a room. The `title` is gone.
- **A-S5** The touch proxy is rescaled every frame (`worldPerPixel` from depth, fov or ortho zoom, and canvas height)
  so it covers at least 44 CSS px across and along the handle. It never gets smaller than 14 cm × 16 cm.
- **A-S6/A-S7** The new TR/EN copy is in place (no colour or pointer-only wording). `impactTitle` is now "Bu
  değişiklikle:".
- **A-N1** The save button is `h-11`.
- **A-N2** The form is a `<form noValidate onSubmit>` with a submit button, and the other buttons are `type="button"`.
  Enter saves or arms. Editor shortcuts already ignore keys typed in inputs. Enter in a free-form wall-length field
  applies that length (as blur does) instead of saving the stale outline.

**Evidence.** Playwright desktop and mobile pass, including the final server save. The API now loads the Part A engine.
The PNGs in `61-evidence/` were refreshed (the `200-armed-*` PNGs of that step were removed in 61-H with the
"Yine de kaydet" flow).


## 61-G (owner test findings, 2026-11-03)

Three bugs from the owner's phone/desktop test. Root causes were reproduced with scripted Playwright runs.

**G1. The ceiling slab has gaps, overhangs and looks stepped.** The owner asked for the floor's behaviour.
- Root cause (geometry): `extrudeRoom`'s `roofBands` and the convex corner `roof` had a top and side faces but no
  underside, unlike `floorBands`/`CornerMesh.floor` (closed boxes). Seen from below the rim (camera under h + 0.1),
  a wall that faded away left the band's open bottom: a light gap strip between the ceiling plane and the band.
- Root cause (render): 57-C put the rim in a non-fading `shell-rim` group while the walls and corner blocks fade. Over
  a faded wall the band floated with nothing under it, and the corner square stuck out 10 cm past the faded wall's
  inner plane. The ceiling plane (at h) and the floating band top (at h + 0.1) read as two steps.
- Fix: every rim band and corner `roof` is closed with an underside at h (`floorQuad`). Each band now sits in its
  wall's fade group and each corner square in its corner group, exactly like the floor pieces. Their opacity is the
  **normalised** alpha (wall alpha ÷ the camera mode's base alpha, `userData.normalised`), so at rest in dollhouse
  they stay fully opaque (an opaque material) and only go transparent while their wall fades out. This reverses the
  57-C "the rim never fades" rule. New `RoomGeometry.ceilingEdge`: the slab's 10 cm edge along each inner wall line
  (h…h + 0.1, facing outward), the counterpart of `floorEdge`, drawn with the ceiling plane's alpha, so over a faded
  wall the ceiling reads as one 10 cm slab at one height over the main room and any stick-out. The ceiling plane,
  dropped areas, the frame, their fade and `ceilingPick`/`ceilingRaycast` (58-D) are unchanged; every new piece has
  `raycast={() => null}`. The visible rim never cast shadows: the sun is still sealed by the Task-17 stand-ins
  (`ShadowCaster`, outside every fade group), which now include the band undersides and the inner edge.

**G2. The drop handle does not snap flush at 3 cm.** `snapDrop` compared the raw value with `FLUSH_SNAP`
(`clamped < 0.03`), so a drag reading 3.0–3.4 cm (shown as "3 cm") stayed at 3 cm. Fix: round to `DROP_SNAP` (1 cm)
first and snap flush when `rounded <= FLUSH_SNAP`. `SuspensionRod` measured the gap from the ceiling at the item's
centre (`ceilingElevationAt`) while the drop uses the lowest local ceiling over the footprint
(`localCeilingOver`); next to a dropped-ceiling edge a flush chandelier showed a rod. It now uses `localCeilingOver`.

**G3. A pick in the Customise sheets must select in 3D (new owner decision).** This reverses the 58 rule "the sheet
only moves an existing selection". `setWallTarget` with a wall index, `'ceiling'` or `structure:id` always selects
that element (like a 3D click, clearing the item selection); `'all'` is unchanged. `setActiveOpening(id)` /
`setActiveStructure(id)` with an id always select it; with `null` they keep today's logic, so the sheet-close cleanup
keeps the selection. `openSheet('floor')` selects the floor. The selection is only made where the shell can be
selected at all (not read-only, not in the floor plan or the walkthrough) and only for an element that exists in the
room (`pruneShell`), so a new unsaved structure draft or a deep link to a missing id selects nothing. On a phone the
sheet stays where it is after a chip pick (no auto-collapse).

## Owner test notes — pending (2026-11-04)

- **61-H (decision change, supersedes "warning only"):** when the room height is lowered and any
  item or element would poke above the new ceiling — doors, windows, wardrobes, wall art, curtains,
  korniş, every product and room element — it is an **error**, not a warning: save is blocked.
  (Previously TOO_TALL_FOR_ROOM / OPENING_ABOVE_CEILING were warnings; only interior-wall openings
  blocked.) Not implemented yet; collect further test findings first.

## 61-I — drop handle on a real phone (owner test 61.9)

- Symptom (owner, iPhone): dragging the chandelier's orange handle moved "in the world plane" instead of
  changing the drop.
- Verified cause: the "Sarkma N cm" readout (drei `Html`, whose `pointerEvents` prop only applies in
  `transform` mode) appeared under the finger and was hit-testable; in WebKit the press's release went to
  that div instead of the canvas. Only the hanging-item handle shows the readout.
- Fix: the readout wrapper has `pointer-events: none` and sits 36 CSS px left of the handle; the handle
  tracks its own pointer at window level for the whole press (`three/handleDrag.ts`), and the drag is
  registered with its pointer id so a second finger neither takes over nor ends it (review fix).
- Not reproduced exactly in emulation; a slightly missed touch also lands on the chandelier (slides) or
  the room (orbits). If the real phone still fails, next step is a larger target / handle priority near it.
- Tests: `handleDrag.test.ts` (3); e2e `61-I: tap the chandelier, then drag its drop handle with a finger`
  (mobile). Evidence: `61-evidence/61I-drop-handle-finger-mobile.png`.

## 61-H — anything above the new ceiling blocks the save

Status: **spec rev 2** (2026-11-04: owner decisions on Q1–Q3 and the architect review applied). Supersedes D2 and owner
Q1 ("warning only") for things above the ceiling, and the 61-C "Yine de kaydet" two-step. Owner (TR): "odanın dışına
çıkan kapı, pencere, dolap, tablo gibi … bütün ürün ve elementlerde … oda boyu kısaltılırsa warning değil hata versin.
kaydetmeye izin vermesin." Verified on HEAD `34d929f5`; task 61 is not on `origin/main` (`ceilingFit.ts` absent
there), so no live design was ever saved under the TOO_TALL WARNING; on main a too-tall item is still the
`VERTICAL_BOUNDARY` BLOCK.

**Owner decisions (2026-11-04), replacing rev 1's open questions.**
- **Q1** Other designs of the same room: if any of them has an item above the new ceiling, the room save is refused.
  Checked server-side; the error names the designs.
- **Q2** Captured (scanned) objects above the new ceiling **also block** the save, like catalogue products.
- **Q3** Every room-change error blocks, including an item left outside a shrunk room (`ROOM_BOUNDARY`) and a wall item
  lowered into a door frame zone. The whole "Yine de kaydet" two-step (`needsConfirm`, the armed state, "Vazgeç", the
  400 ms double-tap guard) and its tests are removed. Any new BLOCK caused by the room change disables the save and
  lists the reasons.
- **Auto-adapt stays.** Wall items (paintings, AC units) are lowered under the ceiling, chandeliers shortened (bottom ≥
  1.90 m or flush), rails/korniş lowered, flush ceiling items follow the ceiling. These are not errors when they fit
  after adapting; the preview still names each moved item ("N duvar ürünü aşağı alınacak: …").

**Not errors (already adapted, they fit afterwards):** chandelier drop shortening (`keepHangingDrops`,
`ceilingFit.ts:108-138`), wall items lowered (`wallReproject.ts:87-101,230-239`), rails/korniş (`railHeight`
clamps the rod under the ceiling, `curtainRails.ts:108-113`), flush ceiling items (`pinFixedItems`,
`mountRules.ts:107-123`), columns/interior walls (extruded to the ceiling). The error is what still pokes out.

### H1. Rule and issue codes

**One global rule: no product may be above the ceiling, ever.** Not tied to the room change: the validator is
stateless and is the server's only design gate (`designs.service.ts:250-259`), a "room-change-only" severity would
need state, and placement in an unchanged room is already refused (S4, `editor.store.ts:1378,2933`).
- `validation.ts:500-507` `TOO_TALL_FOR_ROOM` → **BLOCK** (code and copy kept, they tell the user it cannot be
  fixed by moving). Every above-ceiling case is then a BLOCK: `VERTICAL_BOUNDARY` already is (`:509-515`). The `tooTall`
  set now only picks the message copy (a comment says so).
- `VERTICAL_BOUNDARY` gets `details.reason: 'above-ceiling' | 'below-floor'`, so the impact and the copy can tell the
  two apart.
- **One predicate** (`verticalFit(room, scene, item, dims)` in `ceilingFit.ts`, used by the validator and by every
  helper below): `belowFloor = y < localFloor − 1e-6`; `overflow = max(y, localFloor) + height − (localCeilingOver(item)
  + recess)`, where `localFloor = floorElevationAt` for FLOOR/SURFACE and 0 for WALL/CEILING (`validation.ts:482-496`),
  and `recess` is the spot's slab recess (54-B). Above the ceiling = `!belowFloor && overflow > 1e-6`.
- `CEILING_ITEM_LOW` / `CEILING_ITEM_CLASH` stay WARNING (nothing is above the ceiling).
- `OPENING_ABOVE_CEILING` stays a **WARNING in `validateScene`** (`:834-851`): it is room-level, a design cannot fix
  a door, and a BLOCK would freeze every design of a scanned room whose door was measured above the ceiling. New
  ones are refused at the **room** save instead (H4). Interior-wall openings: already refused
  (`STRUCTURE_OPENING_FIT`, `structureOpenings.ts:156`, `rooms.service.ts:684-691`); unchanged.
- **Stated exception (architect 5): openings are checked against `room.ceilingHeight` only.** Ceiling frames and
  dropped areas are ignored for doors and windows, as in `validation.ts:838` and `structureOpenings.ts:156`; a frame
  would otherwise flag every existing door.
- **Captured objects (Q2)** are room data the design cannot move vertically (only hide or replace, `capturedEdits`), so
  they are not a design-save BLOCK (a scanned object measured slightly above the ceiling would freeze every design of
  that room). They are checked at the **room** save, like openings: a visible effective captured object (per design,
  `effectiveCapturedObjects`) whose top is newly above the new local ceiling refuses the room save. Fix: hide or replace
  it in that design, or raise the ceiling.

**Engine helpers** (`packages/scene-engine/src/ceilingCheck.ts`, new, exported), shared by web and API, pure. One model,
not three (architect 1): the server check is the validator's predicate applied to the **load pipeline**.
- `resupportGuests(room, scene, dims, rootGeometry?)`: the load's guest re-support, moved from `editor.store.ts:2037-2043`
  (ordinary guests via `itemSurfaceSupport` + `surfaceGuestBase`, recess guests via `recessPlacement`; only a y change
  above `SURFACE_BASE_TOLERANCE` is applied). The store's `load` calls it, so load and server share it.
- `adaptForLoad(room, scene, dims, rootGeometry?)` = `pinFixedItems` → `liftUnderCeiling` → `resupportGuests`, the
  vertical part of the store's `load` (`hangCurtains` only moves a curtain's x/z onto its rod: its y is the same
  `rod − height` that `pinFixedItems` gives). FLOOR items keep their stored y; the predicate uses `max(y, floor)`.
- `ceilingOverflows(room, scene, dims, rootGeometry?) : Map<itemId, metres>` = `verticalFit` over
  `adaptForLoad(room, scene)`, positive entries only (below-floor items excluded).
- `capturedOverflows(room, scene) : Map<capturedId, metres>`: visible effective captured objects, top `y + height`
  against `localCeilingOver` over their footprint.
- `newCeilingOffenders(oldRoom, newRoom, scene, dims, rootGeometry?) : { items, captured }`: ids whose overflow under the
  new room is `> max(0, overflow under the old room) + 1e-6` ("new or worse").
- `openingsAboveCeiling(oldRoom, newRoom) : RoomOpening[]`: room-wall openings with `head − newCeiling > max(0, oldHead −
  oldCeiling) + 1e-6`. The old opening is matched by id, falling back to the same (wallIndex, offset, width, type) when
  the id is missing (architect 6: `buildOpenings`, `rooms.service.ts:709`, gives a fresh id to an opening re-sent
  without a known id); an unmatched opening counts from 0.

### H2. Room form (`apps/web/src/editor/sheets/DimensionsTab.tsx`, `roomChangeImpact.ts`)

- `roomChangeImpact` keeps running `relevelForRoom` (the `setRoom` pipeline) and adds:
  - `aboveCeiling: string[]` = items with `verticalFit(newRoom, next, item)` above the ceiling and new or worse against
    `verticalFit(oldRoom, scene, old)`;
  - `capturedAbove: string[]` = `newCeilingOffenders(...).captured` for the open design;
  - `openings` = `openingsAboveCeiling(oldRoom, newRoom)` ids;
  - `blocked` = items of every other new BLOCK (ROOM_BOUNDARY, OPENING_FRAME_COLLISION, …), excluding `aboveCeiling`.
  `tooTall` is folded into `aboveCeiling`.
- **Every one of these is a hard block (Q3).** `blockers(impact)` lists them; with any blocker (or the interior-wall
  pre-check) the save button is `aria-disabled`; a press (or Enter) shows the error at once and moves focus to it
  (existing A-S3 path, `focusErrorTick`). `save()` recomputes the impact synchronously and returns before the PATCH.
  **"Yine de kaydet", `needsConfirm`, the armed state, "Vazgeç", `ARM_GUARD_MS` and their tests are removed.**
- Error block: one `<div data-room-error data-testid="room-errors">` (danger style) in the always-mounted polite
  `room-status` region, shown once the draft has settled (`ANNOUNCE_DEBOUNCE_MS`, as A-S1) and immediately on a press.
  The interior-wall message is one line of it. Content (architect 9, lean v1): a title, a fix line, then one line per
  offender (max 5, then "+N"): product name + short reason; openings by type, wall number and head height; captured
  objects by category. Referenced from the fields' and the save button's `aria-describedby`. Heading text + icon, not
  colour only.
- The amber notice line keeps only adaptations (shortened chandeliers, lowered wall items, lowered rails), now with
  names: "Bu değişiklikle: 2 duvar ürünü aşağı alınacak: Tablo, Klima · …".
- **Pending design save (architect 4, no `designId`).** Before the PATCH, if the open design is dirty, the form awaits the
  editor's save (`flushDesignSave`, registered by `EditorPage`). If that save fails (another BLOCK, a version
  conflict), the room save is refused with "Önce açık tasarımı kaydedin: …" (consistent with Q3). The server then checks
  every design of the room, the open one included, from its stored (just saved) copy.
- Server errors: `ROOM_ITEMS_ABOVE_CEILING` → `otherDesignsAboveCeiling` with `details.designs[].name`;
  `OPENING_ABOVE_CEILING` → title + opening lines (also in `useOpeningsPersist`); `409 ROOM_CHANGED` → the existing
  409 path (refresh + `apiErrors.ROOM_CHANGED`, already handled by status code in both callers).
- Copy (`editor.roomHeight.*`, tr/en, en with `_one/_other` where counted): `errorsTitle` "Kaydedilemez: bu değişiklik
  tasarımda hata oluşturuyor." / "Can't save: this change causes errors in the design.", `errorsFix` "Tavanı/ölçüyü geri
  alın ya da aşağıdakileri alçaltın, taşıyın veya kaldırın.", per-line reasons `reasonAboveCeiling` "tavanın üstüne
  çıkıyor", `reasonOutside` "odanın dışında kalıyor", `reasonDoorFrame` "kapı/pencere çerçevesine giriyor", `reasonOther`
  "kaydı engelliyor", `errorOpening` "{{type}}, duvar {{wall}} (üst kenarı {{headCm}} cm)", `errorCaptured` "Taranan
  {{name}}: tavanın üstüne çıkıyor; tasarımda gizleyin", `errorsMore` "+{{count}} daha", `otherDesignsAboveCeiling`
  "Bu odanın şu tasarımlarında yeni tavana sığmayan ürün var: {{names}}. O tasarımı açıp ürünü alçaltın veya kaldırın ya
  da tavanı yükseltin.", `designSaveFirst` "Önce açık tasarım kaydedilmeli: {{reason}}". `editor.issues.TOO_TALL_FOR_ROOM`
  "… odadan ({{ceilingCm}} cm) yüksek; tasarım bu haliyle kaydedilemez. Ürünü kaldırın, daha alçak bir ürün seçin ya da
  tavanı yükseltin." New `editor.issues.VERTICAL_BOUNDARY_ABOVE` "Bu ürün tavanın üstüne çıkıyor; alçaltın veya
  taşıyın." chosen in `issueText` by `details.reason`.

### H3. Design save and existing data

- Design save: no code change; `designs.service.ts:250-259` refuses any BLOCK, now including TOO_TALL
  (`PLACEMENT_BLOCKED`; `blockedSaveReason` names it). `check` behaves the same.
- **Why "new or worse" (architect 8):** `main` lets a room be lowered without any check, so designs with items above the
  ceiling (and doors above it) can already exist live. Refusing every room save while such a legacy offender exists would
  lock the room (even a rename-free unrelated edit); "new or worse" refuses only what this edit makes worse, and still
  lets an edit improve a legacy offender without fixing it in full.
- A stored design that now validates as BLOCK loads as today: `load` lifts adjustable wall/ceiling items, what still
  pokes out shows a red ring and a BLOCK pill with the TOO_TALL/ABOVE text, autosave is refused with that reason until
  the item is lowered, moved or removed. Existing BLOCK items still move (`newIssuesFor` only refuses new ones). Shared
  and read-only views load it too (they never save). No migration.
- Store nit (architect 8): `newIssuesWithCode(..., 'TOO_TALL_FOR_ROOM')` next to `newIssuesFor(..., 'BLOCK')` is
  redundant now and is removed.

### H4. API (`apps/api/src/rooms/rooms.service.ts`)

- No `designId` (architect 4). Reason it is not needed: the form flushes the open design first; if that design cannot
  be saved, the room save is refused anyway (Q3).
- `update`, after `buildDocument`, skipped for the rename-only path:
  1. `openingsAboveCeiling(current, document)` non-empty → `400 OPENING_ABOVE_CEILING`, `details { ceilingCm,
     openings: [{ id, type, wallIndex, headCm }] }`. Every PATCH (form, openings tab, another client).
  2. If the ceiling shape (`ceilingHeight`, `ceilingAreas`, `ceilingFrame`, `floorPolygon`) or `raisedAreas` changed:
     read `max(design.updatedAt)` of the room's live designs, then load them selecting only `id, name, scene`
     (architect 2), get dims with **one** `DesignsService.catalogFor` call over the product ids of all of them
     (`productFilter` = those ids), run `newCeilingOffenders(current, document, scene, dims)` per design. Any item or
     captured offender → `400 ROOM_ITEMS_ABOVE_CEILING`, `details { count, designs: [{ id, name, itemIds, capturedIds }] }`
     (max 10 listed, `count` is the total). The room is not written.
  3. **Race (architect 3):** inside the room-update transaction, re-read `max(design.updatedAt)`; if it changed, throw
     `409 ROOM_CHANGED` (the client's 409 path refreshes and says so).
- Out of scope (architect 8): room create, template/copy (`copyDocument`), capture import (`createCapture`) and
  `retypeCapturedObject` — none of them lowers the ceiling under existing designs.
- Known gaps: other designs are checked for above-ceiling only (Q1), not for other new BLOCKs (an item outside a shrunk
  outline): their wall items would need the outline reprojection the server does not model. An outline + ceiling edit in
  one save is checked at stored x/z for other designs. A floor item stored on a raised area that the same edit removes is
  judged at its stored y (the load path does not relevel floor items).

### H5. Tests

- Engine (`ceilingFitValidation.test.ts`, `ceilingFit.test.ts`, new `ceilingCheck.test.ts`): TOO_TALL is BLOCK;
  VERTICAL_BOUNDARY `details.reason`; `ceilingOverflows` for floor, raised area, dropped area, wall item, tall
  chandelier, flush spot (never), curtain taller/shorter than the room, guest on a floor host; a SURFACE guest on a
  shelf; `newCeilingOffenders` new / worse / improved legacy; captured; `openingsAboveCeiling` new, worse, unchanged
  legacy, raised, re-ided (fallback match).
- Web: parity — for the 61 fixtures (wardrobe, painting, chandelier, AC, guest on a lowered shelf, ceiling-frame edit
  over a wall item) `ceilingOverflows(new, scene)` keys equal the above-ceiling issues of `validateEditorScene(new,
  relevelForRoom(...))` and of the store after `load(new room, scene)`; `roomChangeImpact.aboveCeiling`;
  `DimensionsTab.roomHeight`: 285→200 with wardrobe and door 210 → aria-disabled, error lists both, press focuses it, no
  PATCH; an AC lowered into the door frame zone (285→235) is a hard block too; remove the blockers → one-click save;
  pending design save is flushed first and a failed flush refuses; server `ROOM_ITEMS_ABOVE_CEILING` /
  `OPENING_ABOVE_CEILING` mapped; a legacy BLOCK design still loads (editable and read-only).
- API (`rooms-height.spec.ts`): 285→200 refused while another design has the wardrobe (names it); a raised-area podium
  under a wardrobe in another design; allowed after the wardrobe is removed; deleted designs ignored; door 210 →
  `OPENING_ABOVE_CEILING`; legacy door already above + unrelated edit passes; openings-tab PATCH making a door taller
  refused; a PATCH from another client (no form) refused the same way; one `catalogFor` call; 12 offending designs → 10
  listed, `count` 12; the 409 race; captured object above.
- Playwright `e2e/room-height.spec.ts` (desktop + mobile), 285 → 200: (1) save refused with the reasons; (2) remove the
  wardrobe and lower or remove the door → the save goes through; (3) a second design with a tall item blocks too, by
  server message. Evidence `61-evidence/61H-*-{desktop,mobile}.png`.

### Implementation notes (61-H, 2026-11-04)

**Engine.**
- `ceilingFit.ts`: `verticalFit(room, scene, item, size) → { belowFloor, overflow }` and `isAboveCeiling`. The validator's
  vertical check now calls it (no second copy of the rule). `TOO_TALL_FOR_ROOM` is a BLOCK; `VERTICAL_BOUNDARY` has
  `details.reason` (`above-ceiling` / `below-floor`) and a split English message. `recessGateOff` digest re-pinned on
  purpose: with those two changes mapped back to their old form the old digest is reproduced.
- New `ceilingCheck.ts` (exported): `resupportGuests`, `adaptForLoad`, `ceilingOverflows`, `capturedOverflow(s)`,
  `newCeilingOffenders`, `openingsAboveCeiling` as in H1. Tests `ceilingCheck.test.ts` (12).

**Web.**
- `load` now uses the engine's `resupportGuests` for the guest re-support (same rule as before, moved), so the server's
  `adaptForLoad` is the load pipeline. `newIssuesWithCode` removed (two call sites, redundant with the BLOCK check).
- `roomChangeImpact`: `aboveCeiling` (`verticalFit`, new or worse), `capturedAbove`, `openings` (`openingsAboveCeiling`),
  `blocked: {id, code}[]` (other new BLOCKs, not repeating `aboveCeiling`). `tooTall` removed.
- `DimensionsTab`: "Yine de kaydet", `needsConfirm`, the armed state, "Vazgeç" and the 400 ms guard are gone. `impactErrors`
  builds one line per offender; any line (or the interior-wall pre-check) makes the save `aria-disabled`. The error block
  (`data-testid="room-errors"`, `data-room-error`) sits in the polite `room-status` region, shows ~800 ms after the last
  edit or at once on a press, and takes focus on a press. Max 5 lines, then "+N daha". The amber preview only lists
  adaptations, with product names. Server codes `ROOM_ITEMS_ABOVE_CEILING` and `OPENING_ABOVE_CEILING` are mapped (the
  latter also in `useOpeningsPersist`, via `openingAboveCeilingText` in `issues.ts`).
- Pending design save: `EditorPage` registers `flushDesignSave` in the store (its `doSave`, now returning the error
  text or null). The form awaits it when the design is dirty; a failure refuses the room save with
  `designSaveFirst`. No `designId` in the PATCH.
- `issueText` picks `editor.issues.VERTICAL_BOUNDARY_ABOVE` for `reason: 'above-ceiling'`.

**API.** `RoomsService.update` (non-rename path): `assertOpeningsFit` on every PATCH; `assertDesignsFit` when the ceiling
or floor shape changed (aggregate `max(updatedAt)` → `findMany` selecting `id, name, scene` → one `catalogFor` with the
item product ids as `productFilter` → `newCeilingOffenders` per design); inside the transaction the stamp is re-read and
a change throws `409 ROOM_CHANGED`. Refusals are logged (`room.ceiling_check.refused`). `DesignsService` is injected
(same module, no cycle).

**Tests.** Engine: `ceilingCheck.test.ts` (12) + updated `ceilingFitValidation`/`ceilingFit`/`recessGateOff`. Web:
`ceilingCheck.parity.test.ts` (5: spec scenario, guest on a lowered wall shelf, ceiling-frame edit over wall items,
podium wardrobe — server helper = relevel = load = impact; legacy BLOCK design loads editable and read-only),
`DimensionsTab.roomHeight.test.tsx` rewritten (14), `editor.roomHeight`/`editor.family` updated. API:
`rooms-height.spec.ts` (13), `designs-placement.spec.ts` (TOO_TALL → 400), `rooms.service.spec.ts` wiring.
Playwright `room-height.spec.ts`: (1) refused with reasons, (2) wardrobe removed (store `removeItem`, the toolbar action)
and door removed (`requestRemoveOpening`, the shell toolbar's real PATCH path) → saves, then the 61-D drop steps;
(3) a second design (API) with the wardrobe → server message. Evidence `61-evidence/61H-200-{blocked,saved,other-design}-
{desktop,mobile}.png`.

**Deviations / notes.**
- The e2e's second design needs a paid plan (free plan: one design); the test switches its fresh user with the existing
  dev endpoint `POST /users/me/plan` (`user_premium_monthly`), as `prisma/dev/spike-scenes.ts` does.
- Playwright treats an `aria-disabled` button as disabled, so the e2e presses the blocked save with `force: true`.
- A room with no designs is not checked for captured objects server-side (nothing to protect; the form always has a
  design open).
- The open design's server check uses its stored (just flushed) copy through the load pipeline, while the form uses
  `relevelForRoom`; they agree on the parity fixtures. Known difference (H4): a floor item on a raised area removed in the
  same edit is judged at its stored y by the server.

### Review fixes (61-H, 2026-11-04)

1. **Race, design save vs room PATCH.** The design-save transaction now starts with `SELECT updated_at, document FROM rooms
   WHERE id = $1 FOR SHARE`. A room PATCH holds the row while it writes, so the design save waits, then sees the new room;
   if `updated_at` differs from the room it validated against, the scene is validated again against the locked room
   (same dims, same baselines) and refused with `PLACEMENT_BLOCKED` when it no longer fits. The opposite order is the room
   PATCH's design-stamp re-read after its own write. Tests: `designs-placement.spec.ts` (lock taken `FOR SHARE`; a room
   lowered after the check refuses; a changed room that still fits saves). Unit tests with mocks: a real two-connection
   race against `keyif_editor_light` was not added.
2. **Legacy too-tall design and "raise the ceiling".** When the pending design save fails, the form checks the design
   adapted to the draft room (`relevelForRoom` + `validateEditorScene`); with no BLOCK left it saves the room and the design
   autosave persists the design afterwards; otherwise the refusal stays. Tests in `DimensionsTab.roomHeight.test.tsx`.
3. **One model for floor items.** New engine `settleFloorItems(room, scene)` (FLOOR y = `floorElevationAt`). It is the floor
   step of `relevelForRoom`, of the editor's `load` (new: before the guest re-support) and of `adaptForLoad`, so a podium
   removed in the same edit as a lower ceiling is judged on the floor by the server too. Tests: engine
   `ceilingCheck.test.ts`, web parity test.
4. **Double press.** `savingRef` is set before the design flush and cleared in `finally`; `submit` ignores presses while it is
   set (one flush, one PATCH).
5. **Design-stamp conflict.** Its own code `409 ROOM_DESIGNS_CHANGED` ("Bu odanın bir tasarımı aynı anda kaydedildi; oda
   kaydedilmedi. Tekrar kaydetmeyi deneyin."), mapped in the form without a room reload. A store flag `roomSavePending` is
   set for the whole room save; `EditorPage` skips autosave (and does not arm its timer) while it is set.

### Merge notes (main c2d8d123)

Main brought CV3 (PR #66: kitchen runs and configured modules, interior-wall runs, placement limits) into the 61-H branch.
Both behaviours are kept; the judgement calls:

1. **Validator.** CV3 moved the per-item room checks into `itemIssues(p, ctx)`. The 61-H vertical check (`verticalFit`,
   TOO_TALL_FOR_ROOM / VERTICAL_BOUNDARY with `details.reason`) and the 57-D curtain rod standoff and message moved into it.
   `itemIssues` takes the too-tall flag as a third argument; `validateScene` passes it (a SURFACE guest inherits its
   host's), the geometric baseline (`runGeometryBaselineOf`) lets it default to the item's own (`selfTooTall`). The 57-D
   "curtain off the wall" BLOCK/legacy WARNING needs the anchor baseline, so it stays in `validateScene` right after
   `itemIssues` (its position in the issue list moved, nothing else).
2. **Run modules above the ceiling block.** A run member is checked like any item, at its configured size. TOO_TALL_FOR_ROOM
   joins `RUN_SOFTENED_ITEM_CODES` next to VERTICAL_BOUNDARY, so CV3's rule ("a room edit on unchanged run content only
   warns", with a stored geometric baseline) treats both copies of the same fact alike; it only applies to legacy data,
   since a room save that puts a module above the ceiling is refused (point 3).
3. **Room-save gate (`ceilingOverflows` / `newCeilingOffenders`).** Kitchen runs are derived under each room first
   (`deriveRuns` with the template catalogue, which `assertDesignsFit` now loads), so a wall run is topped under the lower
   ceiling by its own rule (CV3 O1) and a tall base column or a wall unit taller than the room is reported. Item sizes go
   through `itemDims`. A run member's overflow counts even when its run pushed it below the floor (a wall unit taller
   than the room). Tests: `ceilingCheck.runs.test.ts`.
4. **Re-placement excludes runs.** `settleFloorItems`, `resupportGuests`, `liftUnderCeiling` and `keepHangingDrops` skip run
   members and their slot guests (`runOwnedPredicate`), as `pinFixedItems` already did: their poses come only from
   `deriveRuns`. Free items use `effectiveProduct`, so a configured free module is measured at its configured size.
5. **Editor pipeline.** `relevelForRoom` takes `{ templates, runPoses }` and derives the run poses after the floor settle
   (main's order for `setRoom`); `load` derives them after `pinFixedItems`, then lifts, settles and re-supports (61-H).
   `roomChangeImpact` and the room form (preview, `fitsUnder`) pass the open design's custom-furniture baseline and
   template catalogue; `validateEditorScene` gained CV3's baseline argument (`emptyFurnitureBaseline()` where none exists).
6. **Duplicate (58-A).** A run member or slot guest is not duplicated (`RUN_LOCKED`, the toolbar button shows it as
   unavailable); `moveItem` keeps CV3's run lock in front of the 57-D curtain handling.
7. **Design save.** The 61-H `FOR SHARE` recheck runs with the same validator options as `evaluate` (templates and the run
   geometry baseline under the locked room, `validationOptions`). The stored run poses are the ones derived under the room
   validated first; the next save or load re-derives them.
8. **Autosave.** CV3's "outdated build" and "too large" stops are kept in `doSave`; it no longer clears the autosave timer
   itself (it is read by an effect through `doSaveRef`, and the React compiler lint refuses the write), an autosave after a
   too-large save returns early instead.
9. **Guards and pins.** `itemDims.guard` and `itemWalls.guard` list the 57/58/60/61 lines (curtains, effective products,
   duplicate); `recessGateOff`'s digest is re-pinned (with ITEM_DUPLICATE_ID filtered it is 61-H's f0004086…, with the two
   61-H codes mapped back it is CV3's 71844c60…).
10. **Merge review fixes.** `duplicateItem` also refuses a configured free-standing module (`CUSTOM_SWAP_REFUSED`, button
    unavailable); the save's `FOR SHARE` re-check normalises the scene again under the locked room and writes that one
    (no run pose of the older room is stored); `runGeometryBaselineOf` passes a SURFACE guest its host's too-tall flag, so
    baseline and live keys match. Tests: `editor.duplicate.test.ts`, `designs-capabilities.spec.ts`,
    `runs/tooTallGuest.test.ts`.
11. **Merge of main c9ffaa9e (CV3-04 cornice, CV2-17 slug).** Cornices and their returns are run parts, not items: CV3
    clips them to the lowest ceiling over the module (and drops one thinner than its minimum), so the 61-H gate, which
    checks items only, never blocks a room edit for a cornice. Test in `ceilingCheck.runs.test.ts`. `evaluate` keeps its
    precomputed `runParts` and `validationOptions`; the locked-room re-check lets `validateScene` compute the parts.

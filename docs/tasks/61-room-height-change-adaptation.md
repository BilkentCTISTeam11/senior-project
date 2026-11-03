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


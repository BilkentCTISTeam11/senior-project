# P3-2g-f — Interior walls in review: show, remove, add, convert an object

Status: spec **rev 2**, 2026-11-01. The architect approved rev 1 with changes; §12 applies them and overrides §3–§8 where they differ. The owner approved the extended scope on
2026-11-01 ("genişlet"). Branch: `feature/p3-0-home-model` (HEAD `dd76053d`). It extends the "2g-f (later)" row of
[P3-2g-interior-wall-openings.md](P3-2g-interior-wall-openings.md) §11. All paths are under `apps/mobile/src/` unless
stated otherwise.

## 1. Field result (home "Yeşiltepe salon", 2026-11-01, salon + American kitchen, one room)
The owner scored the scan 9.6/10. P3-2g kept two RoomPlan walls as interior structures:

| Structure | Length | Openings on it | What it really is (owner) |
|---|---|---|---|
| S1 | 2.73 m, parallel to the long wall, 1.43 m inside | DOOR 0.68, DOOR 0.72, OPENING 1.00 | The side in front of the entrance door, next to the WC, with the down stair on its left: **a passage, not a wall**. The two "doors" are the sliding door to the down stair and the sliding cover of a glass shelf |
| S2 | 1.03 m, perpendicular, joins S1 | OPENING 0.98 | The opening of the up stair: **a passage, not a wall** |

The real interior wall is in front of the fridge on its left, to the right of the entrance door. RoomPlan reported it
as an **object**, `kitchen.tall_cabinet`, because built-in shelves sit in it on both sides: one with a double-hinged
glazed door, one an open shelf.

Owner feedback:
1. The interior walls cannot be seen on the plan; only the list text names them.
   - Code: they are 10 cm `ink[950]` polygons (`rooms/FloorPlanCanvas.tsx:358`), almost fully covered by their
     openings, so they read as dashed lines.
2. Next to the WC, the side opening toward the stairs should be closeable with a wall. "Uygulamada iç duvar özelliği
   olduğu için oraya duvar koyabilmeli."
3. A passage that RoomPlan turned into an interior wall should be removable.
4. An object that is really a wall should become an interior wall.

The editor (web) already renders structures and their openings in 3D (owner screenshot 2026-11-01 20:07). This task
is mobile review only.

## 2. Scope and parts
- **f1, show:** interior walls are drawn distinctly and numbered. A list "İç duvarlar" with one row per wall; tapping
  a row highlights the wall.
- **f2, remove:** remove an interior wall ("Bu iç duvar değil, geçiş"). Remove a single interior-wall opening, and
  change its kind (the original 2g-f).
- **f3, add:** mark an interior wall on the plan with two taps.
- **f4, convert:** turn a captured object into an interior wall, and hide the object.

Order: f1 → f2 → f3 → f4. f1–f3 are mobile only. f4 needs one API addition (§6).

**Where:** the saved room's sheet in the home review (`capture/HomeRoomOpenings.tsx`). The single-room capture review
(before save) is out of scope.

## 3. f1 — Show (`rooms/FloorPlanCanvas.tsx`, `capture/InteriorOpeningList.tsx`)
**Plan drawing.** Interior walls in `structures` with kind WALL are drawn as:
- a filled bar in `ink[700]` with a 1.5 px `ink[950]` outline;
- each structure opening drawn over it in its type style (same as the outline walls since 2f8);
- a small label "İ1", "İ2"… at the bar's midpoint, offset to one side, in the fixed font size of the wall numbers
  (2f8 rule: never animate `fontSize` / `fontWeight`).

COLUMN structures are unchanged. `highlightStructureId` keeps the copper outline, with the 2f8 halo style.

**List.** `InteriorOpeningList` becomes "İç duvarlar" (TR) / "Interior walls" (EN):
- One row per WALL structure: "İ{{n}} · {{length}} · {{count}} açıklık" / "W{{n}} · {{length}} · {{count}} opening(s)",
  with the wall's openings indented beneath it, as today.
- Tapping a row selects the wall. The plan highlights it with `highlightStructureId`, and the row shows the f2/f4
  actions.
- Numbering is the order in `structures`, WALL only, 1-based, and stays stable while the sheet is open.

**VoiceOver.** The rows are buttons with label "İç duvar 1, 2,73 metre, 3 açıklık". The plan stays hidden (P3-2f §6).

## 4. f2 — Remove (draft edits, saved with the sheet's Save)
- **Remove a wall.** A selected wall row offers "Bu iç duvar değil (kaldır)" / "Not a wall (remove)". The wall and all
  its openings leave the draft. Status line: TR "İç duvar 1 ve 3 açıklığı kaldırıldı", EN "Interior wall 1 and its 3
  openings removed".
- **Remove an opening.** An interior-wall opening row offers "Kaldır" / "Remove". Only that opening leaves the draft.
- **Kind.** An interior-wall opening row offers the kind chips of the outer openings, through the same `kindAllowed`
  and `openingWithKind` rules. Type changes follow `kindType`.
- **To check.** Interior-wall openings with low or medium confidence and no explicit kind now count in
  `openingsToCheck` and appear in "Kontrol edilecek açıklıklar", tagged "iç duvar".
- **Links.** 2g-d (home door matching for interior walls) is not built yet, so no `HomeConnection` refers to a
  structure opening. If 2g-d lands first, removing a linked interior opening follows the same rule as an outer linked
  door: it is refused with the existing "linked door" text.
- **No undo** beyond discarding the whole draft, as elsewhere in the sheet.

## 5. f3 — Add an interior wall
**Start.** A button under the list, "İç duvar ekle" / "Add interior wall", starts a mark mode, like "Planda işaretle"
(2f7).
1. The plan is enlarged and zoomable (the 2f7/2f8 preview).
2. Help line: "Duvarın iki ucuna dokun" / "Tap both ends of the wall".

**Taps.**
- First tap: start point. Second tap: end point. A third tap moves the nearer end. The ends can then be dragged with
  the 2f8 handle pattern (manual activation, Race with pinch and pan).

**Snapping**, applied in this order:
1. An end within `min(0.15, max(0.05, 8·mpp))` m of an outer wall or of another interior wall snaps onto that wall
   line (perpendicular foot).
2. Within the same distance of a corner, it snaps to the corner.
3. The direction snaps to the nearest multiple of 90° relative to the longest outer wall when within 3°, the same 3°
   rule as the 2g snap.

**Fields.** Two ±5 cm steppers for length and position along the wall (P3-2f6 `syncKey` pattern). The thickness is
fixed at 0.10 m, as in 2g.

**Checks.** The Apply button stays disabled while a check fails. The reasons show in place, with TR/EN texts:
- length ≥ 0.30 m;
- both ends inside the floor polygon or on its boundary, with ≤ 2 cm slack;
- no crossing with another interior wall except at an end;
- not overlapping a column;
- `validateStructures` from scene-engine passes;
- the structure count stays within the API limit (check `validateStructures` and the DTO).

**Result.** A WALL structure, appended to the draft:
- `x, z` = midpoint;
- `width` = length;
- `depth` = 0.10;
- `rotationY` from the direction, in the same convention as `interiorWalls.ts` (verify by test);
- id = `crypto.randomUUID()`. Check that the API keeps a client id on update; if not, the id is assigned by the
  server and the draft reloads after Save.

**Openings on a new wall.** These are not part of f3. The user adds them in the editor.

**Field case.** Close the side opening next to the WC by drawing a wall from the outer corner to S1's end. Then
remove S1/S2 if they are passages (f2).

## 6. f4 — Convert an object into an interior wall
**Candidates.** Visible captured objects whose category is one of:
- `kitchen.tall_cabinet`, `storage.cabinet`, `storage.wardrobe`, `storage.shelf`, `storage.bookcase`;
- any category whose footprint is ≥ 0.6 m long, ≤ 0.8 m deep and ≥ 1.8 m tall.

Verify the category keys in the capture registry.

**Entry.** The candidates are listed under "Duvar olabilecek eşyalar" / "Objects that may be walls", one row per
object, with name and size. The row highlights the object on the plan (`highlightObjectId`). Action:
"İç duvar yap" / "Make it an interior wall".

**Result.**
- A WALL structure on the object's footprint:
  - centre = object centre;
  - `width` = the longer horizontal side;
  - `depth` = the shorter side, clamped to [0.10, 0.60]. Built-in shelves both sides make the wall thick; the editor
    can thin it.
  - rotation = the object's yaw, snapped to the outer walls within 3°.
- The object is hidden (`visible: false`). It is never deleted, so a later undo is possible.
- The built-in shelf look (owner wardrobe decisions a/b, P3-1 §3b) is not part of this task.

**API.** `PATCH /rooms/:id/captured-objects/:objectId` today only retypes. Add `PATCH
/rooms/:id/captured-objects/:objectId/visibility` with body `{ visible: boolean, baseUpdatedAt }`.
- It returns the RoomResponse and recomputes the capture report as the retype does.
- Same owner, CustomerOnly and 409 rules as the room PATCH.
- The architect decides whether a field on the existing PATCH is better.

**Save order.** Save sends:
1. the room PATCH with `structures`, `structureOpenings` and `baseUpdatedAt`;
2. then the visibility PATCH, using the returned `updatedAt`.

If step 2 fails, the sheet shows "Duvar eklendi, eşya gizlenemedi. Tekrar dene" with a retry. The wall and the object
coexist until then, and the editor shows both.

## 7. Save (`HomeRoomOpenings.tsx`)
- `Loaded` already holds `structures` and `structureOpenings`. The draft gains both.
- `dirty` compares them too.
- The PATCH body sends:
  - `openings` (as today);
  - plus `structures` and `structureOpenings`, only when either changed. Omitted fields leave the server value
    unchanged, so a plain opening edit stays identical to today.
- **Structure check.** `validateOpeningsAgainstStructures` runs against the draft structures. When a wall is
  removed, outer openings no longer conflict with it. When a wall is added and conflicts with an outer opening, Save
  is blocked with the existing STRUCTURE reason.
- **409.** Reload, as today. The draft is lost; the status says so.

## 8. Tests
- **Pure helpers** (new `capture/interiorWallEdits.ts`):
  - snap to wall, to corner and to 90°;
  - the length, inside, crossing and column checks;
  - structure from two points (rotation convention against `structureCorners`);
  - structure from an object footprint (depth clamp, yaw snap);
  - remove wall drops its openings;
  - remove opening;
  - the kind change rules.
- **FloorPlanCanvas:**
  - the WALL bar and outline;
  - the labels İn;
  - the highlight;
  - COLUMN unchanged.
- **Sheet (component):**
  - f1 list and selection;
  - f2 remove wall, remove opening and kind, with the PATCH body (structures and structureOpenings sent only when
    changed);
  - f3 add via two taps (gesture mocks from 2f8) and Apply disabled on failing checks;
  - f4 convert, then the two PATCHes in order, and the retry on a failed visibility call.
- **API:**
  - visibility endpoint: owner, 404, 409 and the report recompute;
  - DTO spec;
  - client types regenerated.
- **Field fixture.** The "Yeşiltepe salon" geometry (owner consent Q7, geometry only) as a test of f2 (remove S1 and
  S2) and f4 (tall_cabinet → wall).

## 9. Phone test (E10, later in the test artifact)
1. On the salon home, open Açıklıklar. Is İ1/İ2 clearly visible?
2. Remove S1 and S2 ("Bu iç duvar değil").
3. Turn the tall cabinet into a wall.
4. Draw the wall next to the WC.
5. Save, then check in the editor.

## 10. Out of scope
- Openings on a new wall (the editor does that).
- Built-in shelf rendering.
- The single-room capture review.
- Web editor changes.
- 2g-d / 2g-e.

## 11. Open questions for the architect
- **A1.** Client-supplied structure ids on update: kept or replaced?
- **A2.** Visibility as a separate endpoint or a field on the room PATCH (one request, atomic)?
- **A3.** Structure count limit, and whether `validateStructures` covers crossing interior walls.

## 12. Rev 2 (architect review of rev 1)
**§11 answers.**
- **A1.** Client structure ids are stored verbatim on update (`rooms.service.ts:284-289,705`). No reload is needed.
  - **Update 2026-11-10 (merge of main).** This no longer holds: the server keeps a sent structure id only when it names an
    existing structure of the room (and is not repeated); for a new structure it mints an id. The client therefore replaces
    its state from the response (`applyRoom` in `HomeRoomOpenings`) and must not rely on its own id surviving a Save.
    Interior-wall openings sent in the same PATCH are re-pointed to the minted id by the server.
  The client generates fresh UUIDs. The API gains a 400 `STRUCTURE_ID_DUPLICATE` for duplicate ids (cheap, and it
  protects `structureFinishes` keys).
  - Note (part C): the check runs on an update only when it sends `structures` (a stored room with legacy duplicates
    can still be renamed or edited), and on capture create. A capture with duplicate capture-local structure ids
    now returns 400 `STRUCTURE_ID_DUPLICATE` instead of dropping the openings that name them; mobile never sends
    duplicates.
- **A2.** Object visibility is a field on the room PATCH, not a separate endpoint:
  - `capturedObjectVisibility?: { id: string; visible: boolean }[]`, max 50; the ids must exist, else 400
    `CAPTURED_OBJECT_NOT_FOUND`;
  - applied in the update path next to `buildDocument`;
  - one transaction, one 409 guard, one fingerprint, one enqueue.

  This drops the second request, the retry UI and the partial state. Because it can set `visible: true`, the f4 list
  also offers "Eşyayı geri getir" / "Show the object again" for hidden candidates.
- **A3.** `MAX_STRUCTURES = 20` is enforced only in `validateStructures`. Crossing interior walls are allowed by the
  server (L/T junctions), so the crossing rule in §5 is client-only and is relaxed to: no crossing *through* another
  wall's interior; ends may touch.

**Required changes.**
1. **f4 geometry.**
   - Depth is clamped to [0.10, 0.50] (WALL `maxDepth` 0.50).
   - When the object's depth > width, the wall uses width = depth and `rotationY + π/2` (local X is the length axis).
   - If the footprint pokes outside the polygon, covers an outer opening or blocks a door swing, it is shifted inward
     by up to 5 cm. If that is not enough, the action is refused with the reason.
2. **f3 geometry reuses `capture/interiorWalls.ts`:**
   - `structureOf` (`rotationY = atan2(−dz, dx)`) and `trimOf` / `END_INSET` are exported, not re-derived. This
     replaces the "≤ 2 cm slack" rule; the server shrinks by 1 mm only.
   - An end attached to a square outer wall is built with `interiorWallFromAttachment`, so `wallAttachmentOf` and
     `reanchorStructures` keep it attached when the polygon is reshaped.
3. **f3 checks** run `validateStructures` *and* `validateStructureOpenings` on the draft.
   - Example: a new wall meeting S1 where S1 has an opening fails with `STRUCTURE_OPENING_JUNCTION`. This is the field
     case: the user must first remove that opening or S1.
   - `API_REASONS` gains `STRUCTURE_OPENING_INVALID`.
4. **Canvas (f3a).**
   - `FloorPlanCanvas` gains a closed-mode free-point callback `onFreePoint(point)` with no 15×12 m clamp.
   - **v1 has no drag handles**: two taps, snapping, and two steppers:
     - length, extending from the start end;
     - a perpendicular nudge, which moves the whole wall across its direction.
   - A third tap replaces the nearer end.
5. **Kind on interior openings.** A new `structureOpeningWithKind(opening, kind)` reuses `kindType` plus the swing
   rule (sliding and folding kinds → swing NONE) and the sill rule. No `wallIndex` path.
6. **"To check" scope.**
   - Interior rows are keyed by opening id.
   - They appear in the sheet's "Kontrol edilecek açıklıklar" (`OpeningList`: a separate interior group, not the
     outer index list).
   - The home-review card counter (`homeReview.ts:374-376`) now counts them too.
7. **Save body.**
   - `structures` and `structureOpenings` are sent **together** whenever either changed. Interior openings re-send
     their `id`, so finishes stay attached.
   - `validateStructures` and `validateStructureOpenings` run on the client before Save, together with
     `validateOpeningsAgainstStructures`.
8. **Capture check re-queue.**
   - Structure and visibility edits change the fingerprint and re-queue the check (PENDING). This is expected: the
     geometry changed.
   - Kind-only edits on interior openings must not re-queue. If `withoutOpeningKinds` does not strip
     structure-opening kinds, part A extends it (API change, with a test).
9. **Parts:**
   - **A** = f1 + f2 (mobile; plus the API fingerprint fix if needed);
   - **B** = f3a canvas free point + f3b geometry helpers and the add flow (mobile);
   - **C** = f4 (API field + duplicate-id 400 + mobile).

**Also.**
- Numbering ("İn") is recomputed from `structures` order on each load. Within an open sheet it stays stable. After
  Save, the numbers may shift.
- Removing a wall that has finishes in designs is safe: stale `structureFinishes` are ignored. A note says "Bu duvarın
  {{n}} tasarımda boyası var" only if that count is cheap to get; otherwise it is skipped.
- Candidate categories add `storage.built_in_wardrobe` and `storage.wall_unit`.

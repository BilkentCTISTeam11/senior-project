# M8-11 — Level change from the scan as a raised floor area

Status: open (architect-reviewed; owner decisions 2026-10-17). Branch `feature/mobile-m8`, worktree
`~/projects/keyif-mobile-m8`.

**Read first:**
- [M8-00-plan.md](M8-00-plan.md) plan item 6: low `stairs` objects (< 0.6 m) propose a level change; the user confirms
  the area and the height; it is stored with `raisedAreas` (the lowest level is the base, the rest is raised);
- `M8-qa-status.md` → "M8-10 / M8-11 re-checked against main" (no `inverted` flag on main);
- [M8-10-scan-structures.md](M8-10-scan-structures.md) and its verification (the "Building parts" card and live
  derivation this task sits next to).

**Rules:** as M8-10 (guarded `/tmp/keyif-m8-11-e2e.cjs` on `keyif_mobile_e2e` + Redis db 5 + isolated bucket; never the
dev DB or the shared bucket; no seed; no shared harness/CI change; no Metro or servers; no browser e2e;
`/tmp/keyif-m8-11-*`; no `.expo` symlink or `.gitignore` edits; do not edit `M8-qa-status.md`; do not commit). No
migration.

## Today (verified)
- **Main's model:** `RoomDocument.raisedAreas: { id, x, z (min corner), width, depth, elevation }[]`, positive
  elevation only. `validateRaisedAreas` (`scene-engine/src/raisedAreas.ts` ≈ 24): **at most one** area, inside the
  room, elevation 0.02–1.00 m, headroom ≥ 1.8 m. `validateCeilingAreas` also checks headroom where a dropped ceiling
  overlaps a raised area. The web editor edits it with numeric fields in cm (`DimensionsTab.tsx` ≈ 25–60).
- **Capture:** the normalizer uses the largest iOS 17 floor as the base (`normalizeCapture.ts` ≈ 206–215) and only warns
  `MULTIPLE_FLOORS` for the others; `capture-review.tsx` ≈ 69 sends `raisedAreas: []`; `CaptureRoomDto` has no
  `raisedAreas` and `createCapture` passes `[]`.
- **Hints:** `scanHints` emits `LEVEL_CHANGE { heightCm }` for low stairs/step objects (< 0.6 m, top above the floor).
- **Mobile** has no raised-area editor.

## Design

### 1. Candidate (pure, `apps/mobile/src/capture/levels.ts`)
`deriveLevelCandidate(input, meta)` returns at most one proposal `{ area, source, reason? }`:
- **Second RoomPlan floor** (kept memory-only in `meta.floorCandidates` at normalize time, projected with the same
  rotate/project helpers): a non-base floor overlapping the base polygon whose mean y is **higher** by 2–100 cm →
  its axis-aligned bounding box clipped to the polygon, elevation = Δy (rounded to cm). A **lower** second floor →
  no area, reason "sunken area" (no model on main).
- **Else step objects** (the `LEVEL_CHANGE` hint's objects): a 1 × 1 m square starting at the step's top face on the
  side it faces, clipped to the polygon, elevation = the step height; flagged "check the size".
- Validated with `validateRaisedAreas` and, with the room's ceiling area (M8-10), `validateCeilingAreas`; a failing
  proposal carries the reason and is not saved unless edited into a valid one.

### 2. Review screen: a "Level change" card ("Seviye farkı")
- Shown only when there is a candidate or a `LEVEL_CHANGE` hint.
- A switch "Save a raised floor area" ("Yükseltilmiş zemin olarak kaydet"), default **off** (owner decision pending),
  and numeric fields in cm like the web editor (x, z from the room's min corner, width, depth, height) prefilled from
  the candidate, with steppers (±5 cm) for touch.
- The plan draws the area (hatched) live; validation reasons show under the fields.
- Steps inside or on the area's edge stay captured objects (`structure.step`); no auto-hide.

### 3. Payload and API
- `raisedAreas` sent only when the switch is on and the area is valid (keys unchanged otherwise).
- `CaptureRoomDto` gains optional `raisedAreas` (`@Allow()` like `RoomBaseDto`); `createCapture` passes it to
  `create`; the server replaces the id with `randomUUID()`.
- M8-10's derivation must validate dropped-ceiling headroom against the chosen raised area.
- Privacy allow-lists gain `raisedAreas`; consent unchanged (room geometry).

## Tests
- Mobile: candidate from a higher second floor (rectangular and clipped), a lower second floor (reason), step-object
  fallback with clipping, invalid cases (too high, headroom, outside), switch default and payload on/off, live plan
  preview, interaction with an M8-10 ceiling area (headroom), keys unchanged without an area, TR/EN.
- API e2e (isolated): capture with a raised area round-trips with a server id; invalid → existing 400 code, nothing
  written; capture without one unchanged.

## Verify
Builds; mobile eslint, typecheck, full jest, `expo export`; API lint, typecheck, isolated e2e, `api-client check`. Write
`docs/tasks/mobile/M8-11-verification.md` with the release note (deploy the API first) and phone steps (a room with a
raised platform or a step; the card; edit; save; the editor shows the raised area).

## Architect review (must follow; overrides anything above)
1. **Corrections.** (a) `createCapture` passes `[]` for raisedAreas (`rooms.service.ts` ≈ 169); use the existing
   `captureIds(dto.raisedAreas)` (≈ 557) for id replacement. (b) `buildDocument` shifts raised areas by `minX/minZ` and
   rounds only x/z to mm (≈ 389–393), then runs `validateRaisedAreas` / `validateCeilingAreas` (≈ 463–475,
   `RAISED_AREA_INVALID`). (c) `deriveRoomStructure` validates the bulkhead with `raisedAreas: []` (`structures.ts`
   ≈ 107). (d) Neither `FloorPlanCanvas` (≈ 31–99) nor `scan-summary.tsx` (≈ 43) draws raised areas. (e) The normalizer
   ignores `floor.story` and picks the largest floor, not the lowest (`normalizeCapture.ts` ≈ 206–215).
2. **Cut the second-RoomPlan-floor path from v1** (no evidence iOS 17 reports a platform as a separate floor; a larger
   second floor would become the base and give negative object y). Keep `MULTIPLE_FLOORS`; record `floors[].y`/area in
   the DEBUG probe so a real scan can prove it; M8-11b. No `meta.floorCandidates`.
3. **Step fallback uses the object's own footprint**, not a guessed side (`rotationY` gives orientation, not which side
   is higher). Candidate = the `LEVEL_CHANGE` object (`scanHints.ts` ≈ 22–31) with the largest footprint; quarter-turn
   snap within 5°, width/depth swap, min corner = centre − half extents; extract and share the bulkhead helper
   (`structures.ts` ≈ 94–106). Footprint ≥ 0.5 m deep → the platform, flagged "check the size". Narrower (a lone step)
   → no rectangle guess: the manual default (item 6), height from the hint. No polygon clipping: outside → reason
   `outside`, the user edits.
4. **A footprint-derived area converts its object** (else every item on the platform gets `CAPTURED_OVERLAP` and walkway
   blocks, `validation.ts` ≈ 41–47, 208, 505–513, 546–549): with the switch on, add its index to `convertedIds` like
   M8-10 (`flow.ts` ≈ 52). Small edge steps stay objects.
5. **Heights and frames.** Captured `position.y` is already from the base floor (≈ 484): do not shift objects.
   `VERTICAL_BOUNDARY` applies to placed items only. Known v1 limit for the verification doc: normalize-time
   classification treats bottom ≤ 0.15 as floor-standing, so platform objects may be misclassified. Validate against the
   mm-rounded polygon (as `structures.ts` ≈ 66); round the area to whole cm, min corner up and size down.
6. **Phone UX, no raw x/z:** a wall picker (the wall highlighted on the plan), "Against wall N" (axis-aligned walls
   only), "From corner (cm)" along the wall from its start vertex, "Length (cm)", "Depth into room (cm)", "Height (cm)"
   (1 cm stepper; others 5 cm). One pure, tested conversion to the min corner. No candidate → the longest axis-aligned
   wall, 0 / min(2 m, wall) / 1 m / the hint height. Tinted fill plus a "+40 cm" label; the new `raisedAreas` prop
   defaults to empty; scan-summary draws it too.
7. **M8-10 interplay, one direction:** `deriveRoomStructure(input, meta, typeConfirmed, optOut, raisedArea?)` validates
   with `[raisedArea]`; a conflicting bulkhead falls back with `headroom` (the raised area wins). Columns/walls on the
   platform compare `position.y − floorElevationAt(...)` with the 0.10 rule (`structures.ts` ≈ 112). `RAISED_HEADROOM`
   re-runs live on ceiling edits.
8. **State:** `level: { enabled, wallIndex, along, length, depth, elevation, sourceIndex? } | null` in `store.ts`, reset
   on a new normalize (≈ 73); `sourceIndex` remapped/cleared on delete/split (like `structureOptOut`, ≈ 142–149) and
   cleared when the source is retyped away from step/stairs. The memo and save share one pure `deriveLevel`.
9. **Payload/API:** `raisedAreas: [{ id: 'r-0', … }]` only when on and valid (keys unchanged otherwise);
   `CaptureRoomDto` copies the `ApiPropertyOptional` + `@Allow()` block (`room.dto.ts` ≈ 108–117); `api-client check`;
   API first; `captureErrorRoute` (`flow.ts` ≈ 33) maps `RAISED_AREA_INVALID` like the M8-10 codes.
10. **Tests:** wall/along → min corner for each wall direction; a ≈ 90° stairs footprint (swap, snap) and > 5°
    rejection; narrow step → manual default; converted stairs absent from the payload, present when off; column on the
    platform accepted; bulkhead + platform → `headroom`; cm rounding inside an L-shaped room; index remap after
    delete/split; API: `RAISED_AREA_INVALID` writes nothing (room, consent), server id ≠ `r-0`, 1.0 m elevation with a
    2.8 m ceiling passes (exactly 1.80 m), 1.0 m with 2.7 m fails headroom.

## Owner decisions after the review (2026-10-17; override anything above)
1. The switch defaults **on** when the area comes from a large (≥ 0.5 m deep) stairs/podium footprint; **off** for a
   lone step and for the manual default.
2. On a headroom conflict the **raised area wins**; the bulkhead stays an object with the `headroom` reason.
3. **v1 = one wall-attached platform.** The second-RoomPlan-floor path, sunken areas and free-standing platforms in the
   middle of a room are **M8-11b** (after a real scan shows them).

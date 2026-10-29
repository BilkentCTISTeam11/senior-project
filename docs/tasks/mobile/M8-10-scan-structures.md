# M8-10 — Scanned columns, interior walls and bulkheads as room structure

Status: open (architect-reviewed; owner decisions 2026-10-17). Branch `feature/mobile-m8` (main merged),
worktree `~/projects/keyif-mobile-m8`.

**Read first:**
- [M8-00-plan.md](M8-00-plan.md): plan item 7 (structure from scan: interior walls, wall stubs and their thickness;
  bulkheads; columns) and decision 5 (map onto the team's columns model);
- `M8-qa-status.md` → "M8-10 / M8-11 re-checked against main";
- [M8-05b-context-classifier.md](M8-05b-context-classifier.md) (rules S2 bulkhead, S3 column) and
  [M8-06-review-object-retype.md](M8-06-review-object-retype.md) ("Building parts" retype);
- main's task 40 (`RoomDocument.structures`) and task 15 (`ceilingAreas`).

**Rules:** no new dependencies; API e2e only through a guarded `/tmp/keyif-m8-10-e2e.cjs` on `keyif_mobile_e2e` +
Redis db 5 (+ an isolated bucket if uploads run); never the dev DB or the shared bucket; no seed; no shared harness/CI
change; no servers; no browser e2e; `/tmp/keyif-m8-10-*`; no `.expo` symlink or `.gitignore` edits; do not edit
`M8-qa-status.md`; do not commit. No migration is expected (JSON documents).

## Today (verified on the merged branch)
- **Room model (main):** `RoomDocument.structures?: { id, kind: COLUMN|WALL, shape: RECT|ROUND, x, z (centre),
  width, depth, rotationY }[]`, full height, solid for collision and walkway; `validateStructures`
  (`scene-engine/src/structures.ts` ≈ 107): at most 20; COLUMN sides 0.1–3 m; WALL 0.2–30 m long, 0.05–0.5 m thick;
  inside the room; not through a door/window. `ceilingAreas` (task 15): **at most one** axis-aligned dropped
  rectangle, drop 0.02–1.0 m, headroom ≥ 1.8 m (`ceilingAreas.ts` ≈ 72).
- **API:** `RoomBaseDto` accepts `structures` and `ceilingAreas` for configurator rooms; `CaptureRoomDto` accepts
  neither. `rooms.service.ts` `create` already passes them to `buildDocument`, which validates both
  (`STRUCTURE_INVALID`, `CEILING_AREA_INVALID`); the capture call passes `[]` / `undefined` / `[]`.
- **Capture today:** RoomPlan interior walls (wall segments not on the floor polygon) are **dropped** by the
  normalizer; the polygon comes from the largest iOS 17 floor. Columns and bulkheads arrive only as captured objects:
  the classifier proposes `structure.column` (S3, low confidence) and `structure.bulkhead` (S2), and the user can
  retype to any building part on the review screen (M8-06). They stay `capturedObjects` and are drawn as boxes.
- **Editor (main):** renders `structures` as solid columns/walls with snapping, and `ceilingAreas` as a dropped
  ceiling; the structures tab edits them.

## Design

### 1. What becomes structure (at save, mobile)
A pure `deriveRoomStructure(input, meta)` in `apps/mobile/src/capture/structures.ts`, run when building the save
payload (not on every review edit), returns `{ structures, ceilingAreas, convertedIds }`:
- **Columns:** visible captured objects whose effective key is `structure.column`, height ≥ ceiling − 0.15 m, sides
  within the COLUMN limits → `{ kind: COLUMN, shape: RECT, x, z, width, depth, rotationY }`. (No round detection in
  v1.)
- **Interior walls (two sources):**
  - captured objects with key `structure.wall` and height ≥ ceiling − 0.15 m;
  - RoomPlan interior wall segments (raw walls whose centre is > 0.3 m from every polygon edge, or whose direction
    differs by > 10° from the nearest edge), length ≥ 0.2 m.
  - Thickness: the object's depth for objects; for raw walls RoomPlan reports no thickness, so use main's default
    0.1 m (`DEFAULT_INTERIOR_WALL_THICKNESS`). Measuring thickness from both faces is out of scope (M8-01b data).
- **Bulkhead → dropped ceiling:** exactly **one** captured object with key `structure.bulkhead`, rotated within 5° of
  the room axes, inside the polygon, drop = ceiling − object bottom within 0.02–1.0 m and headroom ≥ 1.8 m →
  `ceilingAreas: [{ x, z (min corner), width, depth, elevation }]`. More than one, or rotated → no ceiling area (they
  stay captured objects).
- **Half walls** (`structure.half_wall`) and anything not full height stay captured objects (no model on main).
- Each derived item is checked with main's validators (`validateStructures`, `validateCeilingAreas` on the candidate
  room). Any item that fails is **not** converted and stays a captured object; at most 20 structures (largest
  first).
- Converted captured objects are **removed** from `capturedObjects` in the payload (no double drawing).

### 2. Review screen
- A "Building parts" card ("Yapı elemanları") lists what will be saved as structure, each with a switch "Save as
  structure" ("Yapı olarak kaydet"), default on. Off → it stays a captured object.
- The plan draws structures filled (dark) and the ceiling area dashed, so the user sees the result before saving.
- Retyping on the review screen (M8-06) updates the card live.
- Interior walls from RoomPlan appear in the card as "Interior wall (scanned)" with their length.

### 3. API
- `CaptureRoomDto` gains optional `structures` and `ceilingAreas` (the same `@Allow()` + OpenAPI shapes as
  `RoomBaseDto`); `createCapture` passes them to `create`; `buildDocument` already validates and shifts them.
- Validation failures return the existing 400 codes; mobile pre-validates, so they are bugs, not user errors.
- Privacy: the payload allow-lists (`captureFlow.test.tsx`) gain `structures` and `ceilingAreas`. Consent: these are
  room geometry, already covered by every consent text version; no consent change.
- Regenerate `@keyif/api-client`.

### 4. Hints
`scanHints` already flags possible bulkheads (`POSSIBLE_BULKHEAD`). When a bulkhead is converted, that hint changes
to "Saved as a dropped ceiling" in the summary; unconverted bulkheads keep today's hint.

## Tests
- **Mobile jest:** `deriveRoomStructure` for each source; full-height and limit checks; interior wall detection on a
  rectangular and an L-shaped room (no false interior walls along the polygon); the one-bulkhead rule (zero, one, two,
  rotated); validator fallbacks keep the object; the 20 cap; converted ids removed from the payload; the review card
  switch; privacy allow-list with structures/ceiling areas.
- **API e2e (isolated):** capture with structures and a ceiling area round-trips; invalid ones return the existing
  400 codes and write nothing (consent atomicity unchanged); capture without them unchanged.
- **Editor:** none (main already renders structures); a scene-engine test that a converted column blocks a placed
  item like a configurator column.

## Verify
Builds; mobile eslint, typecheck, full jest, `expo export`; API lint, typecheck, isolated e2e, `api-client check`;
scene-engine tests if touched. Write `docs/tasks/mobile/M8-10-verification.md` with phone steps (a room with a column,
an interior wall stub and a bulkhead; review card; save; open the editor and see solid structures and a dropped
ceiling; walkway warnings).

## Architect review (must follow; overrides anything above)
1. **Corrections.** (a) `createCapture` passes `[], [], undefined, []` for raisedAreas, ceilingAreas, ceilingFrame,
   structures (`rooms.service.ts` ≈ 168–169). (b) `forbidNonWhitelisted: true` (`main.ts` ≈ 31): a new app on an old API
   gets 400 → deploy the API first, and send `structures`/`ceilingAreas` **only when non-empty** so the strict key lists
   (`captureFlow.test.tsx` ≈ 438, 1503) stay unchanged for rooms without them. (c) `FloorPlanCanvas` draws neither
   structures nor ceiling areas (≈ 31, 86): new optional props defaulting to nothing (configurator screens unchanged).
2. **Frames are compatible; make it explicit.** Captured `rotationY` (`normalizeCapture.ts` ≈ 485) follows
   `footprintCorners` (`geometry.ts` ≈ 34–45), which `structureFootprint` also uses (`structures.ts` ≈ 37): copy
   `rotationY`, x, z one to one; `position.y` is the bottom (≈ 484). `buildDocument` shifts structures, ceiling areas
   and captured objects by the same `minX/minZ` (`rooms.service.ts` ≈ 341–342, 372–374, 407–410, 442). Structures use
   the centre; a ceiling area uses the **min corner** = centre − half extents, after any width/depth swap.
3. **Live derivation.** One pure `deriveRoomStructure(input, meta, candidates, optOut)` memoised on the review screen
   (ceiling ±0.1, opening edits/splits and retypes change the outcome: `validateStructures` checks openings and door
   swings, `structures.ts` ≈ 120–174) and called again inside `saveCapture` from the same `state`. Switches lock once
   `roomId` is set (retry skips create, `flow.ts` ≈ 47).
4. **Full height** = the classifier's test: `bottom ≤ 0.10` and `top ≥ ceiling − 0.10` (`captureClassify.ts` ≈ 23,
   106, 150). MANUAL marks (owner decision below).
5. **No automatic conversion of S3.** Default the switch ON only for a user retype/confirm (`objectEdited[i]` or
   `userCorrected`) or a MANUAL mark; OFF for an unconfirmed `confidence: 'low'` classification (with the existing
   "check" badge, `ObjectCorrections.tsx` ≈ 74). S2 bulkheads (high confidence): ON. Reason: a structure hard-blocks
   placement (`STRUCTURE_COLLISION`, `validation.ts` ≈ 428) and can only be removed room-wide; an object only warns and
   can be hidden per design.
6. **Near-boundary objects:** nudge inward or clip by ≤ 3 cm, then inset 2 mm (absorbs the server's mm rounding);
   beyond that the item stays an object. The card shows the reason ("outside the room", "blocks a door",
   "headroom"), never a silent drop.
7. **Bulkhead rule:** angle modulo π/2, swap width/depth on odd quarter-turns. The normalizer aligns the longest edge
   with +x (`normalizeCapture.ts` ≈ 223–239), so orthogonal rooms' bulkheads normally qualify. Drop =
   `ceilingHeight − position.y`; validate with `validateCeilingAreas` on `{ raisedAreas: [], ceilingFrame: undefined }`.
   Bottoms between 1.6 and 1.8 m show the "headroom" reason.
8. **Raw RoomPlan interior walls: moved to M8-10b** (owner decision below). Requirements recorded for M8-10b: same
   `story` only; skip `curve`/`polygonCorners`; full height; a segment is boundary when its ends and midpoint are within
   0.15 m of the polygon; pair parallel faces ≤ 0.5 m apart with overlapping extent into one wall (thickness = gap); a
   real-scan fixture first.
9. (M8-10b) Wall candidates would be projected at normalize time into memory-only `meta.wallCandidates`; never send
   RoomPlan identifiers.
10. **Ids:** the server replaces structure and ceiling-area ids with `randomUUID()` in `createCapture` (they are
    unbounded strings, `index.ts` ≈ 162); the client uses `s-${i}` / `c-0`; "converted" is tracked by index.
11. **Index-aligned state:** the opt-out is a `boolean[]` that `removeObject` remaps with `meta`/`objectEdited`
    (`store.ts` ≈ 133–141). Converted objects are removed only in the POST body; `state.input` and the summary keep
    their alignment. Counts follow the owner decision below; test it.
12. M8-12/M8-13 are unaffected (no design exists at capture time; the proxy picker never sees converted keys).
13. API atomicity is already right (`buildDocument` throws before `tx.room.create`; consent written after create in
    the same transaction). Add `@Allow()` fields only.
14. **Cut §4** (hints are evaluated once before review edits, `scanHints.ts` ≈ 15; the card shows the result).
15. **Cap of 20:** user-confirmed/manual first, then by area; `validateStructures` is all-or-nothing, so drop failing
    items one at a time and re-validate.
16. **Tests to add:** 90°-rotated bulkhead (swap); room scanned at 30°; a ceiling ± edit flipping a column or bulkhead
    live; an opening split that makes a wall block a door; a manual-mark removal remapping opt-outs; an S3 low-confidence
    column defaulting OFF; a near-wall column nudge; empty-structure payload keys unchanged; server e2e proving client
    ids are replaced; the old-API 400 in the deploy notes.

## Owner decisions after the review (2026-10-17; override anything above)
1. **RoomPlan interior wall segments move to M8-10b** (needs a real-scan fixture). M8-10 converts only captured
   objects the user retyped/confirmed or marked as `structure.column` / `structure.wall`, plus bulkheads.
2. **Low-confidence columns:** "Save as structure" defaults OFF until the user confirms ("Correct") or picks the type
   themselves; S2 bulkheads default ON.
3. **Manual column/wall marks** count as floor-to-ceiling whatever height was entered.
4. **Two or more bulkheads:** the largest qualifying one becomes the dropped ceiling area; the rest stay objects.
   Converted items are **not** counted as objects; the review and summary show a separate "building parts" count.

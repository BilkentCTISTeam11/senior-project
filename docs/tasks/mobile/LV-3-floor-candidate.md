# LV-3 — Measured floor level: candidate and confirm card (spec)

Status: rev 2, 2026-11-13 (software-architect review applied, §11). First delivery of the LV track to the person: detect, then the person confirms (owner,
2026-10-30). Thresholds marked † come from LV-1 and LV-2a. Specs only until the owner says otherwise. Depends on LV-2
(block), LV-3s (origin, deployed first) and LV-4m (the `split` raised area, on main). Part of `LV-00-plan.md`.

## 1. Goal

After a scan of a room with a real floor step, the review screen says so with the measured height and shows where,
and one tap adds it to the room. Nothing measured is saved without that tap. A RoomPlan `stairs` box that sits on a
flat floor no longer proposes a platform.

Golden case: the owner's salon. The card proposes the raised kitchen side as one region, 30 ± 3 cm, with the step
line within ± 10 cm of the tape; the false-step room shows no card.

## 2. Current state (verified on main 59a93340)

- `apps/mobile/src/capture/levels.ts`: `deriveLevelCandidate` takes the largest low `stairs`/`step` box and proposes
  one wall-attached rectangle (`LevelState {enabled, wallIndex, along, length, depth, elevation}`); `levelArea`
  converts it to a `RaisedArea`. `LevelChangeCard.tsx` shows a switch, a wall picker and four number fields.
  `flow.ts` sends `raisedAreas: [savedArea]` when enabled. Hints `LEVEL_CHANGE` and `STAIRS` in `scanHints.ts`.
- `normalizeCapture.ts`: one floor (the largest), `floorY` = mean corner Y, rotation to the longest edge, shift to the
  min corner; objects, sills and the ceiling height are relative to that floor. `meta.frame {rotation, minX, minZ,
  floorY}`.
- Raised areas: at most one per room (`TOO_MANY_RAISED_AREAS`), a rectangle or a `split` (LV-4m: the room cut along
  a line, the server derives the polygon). A free polygon is refused (`RAISED_POLYGON_UNSUPPORTED`).
- Home capture: `homeUploader.ts` builds rooms with `raisedAreas: []`; there is no level card in the home review.
- Both of the owner's salon scans saved a 1.99 × 0.99 m rectangle (0.35 / 0.40 m) by the balcony door, made from a
  `stairs` box; the real raised side is not represented.

## 3. Candidates (normalizer, pure TypeScript, `levels.ts` and a new `floorCandidates.ts`)

Input: `result.architecture.floor` when the block's `version` and the section's `analysis` family are known and
`alignment.applied` is `live` or `processed` (`none`, or any other value, means unaligned); else today's stairs-box path alone.

1. **Transform.** Region polygons, edges, `unknown` and `boxChecks` go through the normalizer's rotation and shift,
   exactly as objects do.
2. **Shape, in this order** (the first that fits is the representation):
   - **Split**: the region has one edge against the base whose fitted line reaches two walls (each end within
     10 cm† of a wall or its extension), and the split polygon the engine derives from that line and side
     (`deriveSplitRegion` in `ceilingSplit.ts`, the function the server uses) overlaps the measured region with
     IoU ≥ 0.85†. → `{split: {a, b, side},
     elevation}`. Line ends are snapped to the wall they hit and rounded to the centimetre.
   - **Wall-attached rectangle**: the region's bounding rectangle is axis-aligned to the room (within 5°), touches
     a wall, and the region fills ≥ 0.85† of it. → today's `LevelState`.
   - **Neither**: `drawable: false`. The card shows the region and its height with "Ölçüldü, henüz çizilemiyor"
     (LV-4 adds free polygons, rings and several areas). Never snapped silently to a wrong shape.
3. **One area per room** until LV-4: the drawable candidate with the highest confidence, then the largest area, is
   the proposal. The others are listed under it as measured heights only.
4. **Elevation**: the region's elevation rounded to the centimetre, clamped to the validator's range (0.02–1.00 m);
   outside the range → not drawable, shown as measured.
5. **Validation**: the candidate must pass `validateRaisedAreas` (inside the room, headroom ≥ 1.8 m) before it is
   offered; a failure is shown with its reason, as today.
6. **Stairs boxes** (cross-plan item 4), for each low `stairs`/`step` box (under 0.5 m):
   - `boxChecks` shows its footprint observed ≥ 0.6† and flat within ± 3 cm† of the base → **vetoed**: no candidate
     and no `LEVEL_CHANGE` hint from that box. The object itself stays in the list (the person can still retype or
     hide it).
   - a depth region overlaps the box → the depth candidate replaces the box candidate, and the box is marked
     converted exactly as today's path does (`convertedIds` in `levels.ts` and `flow.ts`), so it does not stay on
     the raised area as an object.
   - the box was not observed, or there is no usable `architecture` → today's box candidate, marked LOW.
   Boxes of 0.5 m and more are stairs, not levels (LV-6).
7. **State.** `LevelState` describes a wall-attached rectangle only. It becomes a union (`kind: 'wall' | 'split'`),
   which touches `store.ts` (the candidate at capture start and `updateLevel`) and the card. `scanHints` is
   evaluated once from the objects; the veto is a new input to it, not a later patch of its output.
8. Ramps and `belowResolution` produce no candidate. A ramp adds one information line ("Zeminde eğim var, basamak
   olarak eklenmedi").

## 4. Re-basing

The extractor's base is the lowest substantial level (LV-2 §5.5). When that is below RoomPlan's floor
(`floor.baseOffset` under −3 cm†), confirming the candidate moves the room's floor down by that amount.

- It is **not** a shift of finished numbers. The normalizer clamps while it builds the room (sills against the
  ceiling height, the ceiling height itself, mark heights `wy − floorY`), so a later shift would disagree with a
  fresh normalisation, and re-running the normalizer would lose what the person edited in the review.
- `rebaseInput(input, meta, delta)` is a pure function in the normalizer's module that produces the room as if
  `floorY` had been lower by `delta`: object and mark heights, window sills and opening bottoms, structure heights,
  `ceilingHeight` (+delta) with the **same clamps**, and the stair evidence's `patches[].elevation` (LV-6; `roi`,
  `hull`, `centre` are plan coordinates and do not move). It takes the **current** input, so review edits are
  carried. The store keeps the pre-rebase input, so **Geri al** restores it exactly.
- Property test: for unedited rooms, `rebaseInput(normalize(raw))` equals `normalize(raw)` run with the lower
  floor.
- Headroom is re-checked on the candidate after the rebase.
- It applies only when the candidate is drawable **and** the person confirms it. Declining keeps RoomPlan's floor
  and today's numbers.
- **Home capture.** `homeUploader` takes a room's elevation from the layout's floor Y, which is RoomPlan's floor;
  a lowered room frame would leave `HomeSpace.elevation` wrong by `delta`. Until LV-7 defines that hand-off the
  rebase is **off in home capture**: a region below RoomPlan's floor is shown as "ölçüldü, henüz çizilemiyor"
  there.

## 5. What the person sees (tr; en alongside)

On the review screen, in place of today's card when a depth candidate exists:

- Title: "Zeminde 30 cm yükseklik farkı bulduk".
- A small plan of the room with the raised side filled and the step line drawn; unobserved parts hatched with
  "ölçülemedi".
- Three actions, 44 pt targets, no keyboard needed:
  - **Doğru**: adds the area. The card then reads "Eklendi" with **Geri al**.
  - **Düzelt**: height stepper (1 cm), **Yüksek tarafı değiştir**, the two line ends as steppers along their walls
    (5 cm), or for a rectangle today's wall picker and fields. Saving a corrected candidate is still one tap.
  - **Kaldır**: dismisses it for this scan.
- Confidence is never shown as a word. HIGH and MEDIUM look the same; LOW adds "Emin değiliz, kontrol edin" and is
  listed after the others. **No candidate is added without a tap**, whatever its confidence (this is stricter than
  LV-00 §5, which pre-selected HIGH; the owner's rule is "detect + confirm").
- An unanswered candidate does not block Kaydet. The room is saved without it and the review shows "1 kot farkı
  onaylanmadı" before saving.
- Not drawable: "Zeminde 18 cm fark ölçüldü, henüz çizilemiyor. Editörde elle ekleyebilirsiniz."
- Coverage: when a region's edge was not observed (`edges[].observed < 0.5`†) the card adds "Basamağın kenarı tam
  taranmadı. Daha doğru sonuç için odayı yeniden tarayabilirsiniz." There is no path from the review back into a
  scan today, so no new button: the person uses the screen's existing way to discard and scan again. No live
  coaching in this step.
- No technical words (ızgara, güven, derinlik) anywhere.

## 6. What is sent

- Confirmed candidate → `raisedAreas: [{id: 'r-0', x, z, width, depth, elevation, split?, origin}]` with
  `origin {source: 'SCAN', confidence, scanElevation, analysis: 'lv2-1'}` (LV-3s). When the person used **Düzelt**
  the geometry is theirs and `scanElevation` still carries the reading; the server's rule decides `source` on later
  edits.
- Bounding rectangle of a split area: computed with the engine helper, as the editors do; the server derives the
  polygon again and does not trust the client's.
- Keys are added only when non-empty; without a confirmed candidate the payload is byte-identical to today's.
- The `architecture` block itself is **not uploaded**. It stays in the raw scan on the phone.

## 7. Home capture (with the RoomPlan window)

- `homeUploader.ts` passes each room's candidate instead of `raisedAreas: []`; the home review gets the same card
  per room, collapsed to one line per room ("Salon: 30 cm kot farkı · Doğru / Düzelt / Kaldır").
- Needs LV-2c's sampler in `HomeCaptureHost` (own `ARSession`).
- Room-to-room and storey elevations are LV-7, not this spec.
- The card, the store and the uploader change are built in the RoomPlan window or agreed with it file by file
  (`homeUploader.ts`, the home review screen are theirs).

## 8. Tests

- **Jest, candidates**: split fit (straight, diagonal, a line ending 8 cm short of a wall), rectangle fit, neither;
  two regions (one proposed, one listed); elevation out of range; headroom failure; rebase (objects, sills, ceiling
  height, evidence); veto of a flat stairs box; depth replaces box; unobserved box keeps today's candidate;
  `applied: 'none'` falls back to today's path; unknown block version or section family ignored; the rebase
  property test and undo; rebase off in home capture; the converted box.
- **Jest, UI** (`captureFlow.test.tsx`, a new card test): the three actions, undo, unanswered warning, LOW wording,
  not drawable line, payload with and without a candidate, key lists.
- **API e2e**: capture with a split area and origin; reload; the editor shows the same region (round trip at 1 cm).
- **Fixtures**: synthetic `architecture` blocks only (generated from described rooms). No real scan in the repo.
- **Device acceptance** (owner): salon, three scans: card appears, height within 3 cm, line ends within 10 cm of
  the tape, Doğru saves it, the web editor and the phone plan show the raised kitchen side; false-step room, two
  scans: no card; the old 1.99 × 0.99 m rectangle is no longer proposed.

## 9. Gates before it ships

LV-1 G-R (placement) and G-F; LV-2 G2-step, G2-edge, G2-false, G2-furniture; LV-3s deployed. For anyone but the
owner: LV-2 G2-breadth. LV-00 decision 4 (consent text) is **not** a gate here: only a room area the person
confirmed is uploaded, the same data as one drawn by hand.

## 10. Out of scope

Free polygons, rings, several areas (LV-4); ceilings (LV-5a/5b/5d); stairs (LV-6); storey heights (LV-7); live
coaching during the scan; re-reading old raw scans with a newer extractor.

## 11. Review record (rev 1 → rev 2, software architect)

1. Re-basing as a post-hoc shift ignored the normalizer's clamps and the marks, had no inverse, and broke
   `HomeSpace.elevation` in home capture → `rebaseInput`, undo, off in home capture until LV-7 (§4).
2. A depth candidate replacing a box must mark it converted; `LevelState` union; `scanHints` input; the engine
   function is `deriveSplitRegion` (§3).
3. No review-to-rescan path exists → a line, not a button (§5).
4. Inputs follow LV-2 rev 2 (block `version`, section `analysis`, `baseOffset`).

## 12. Implementation split (part 1 built, part 2 open)

Part 1 (normalizer, no UI): `floorCandidates.ts`, `rebase.ts`, `architecture.floor` types, veto in `scanHints`/`levels.ts`, `meta.floor` kept by every store rebuild. Part 2 (with the card and store): the `LevelState` union (`wall | split`), the card, `rebaseInput` on confirm with Geri al, and the home-capture hand-off: `withoutRebase(meta.floor)` is wired in `homeUploader.ts` and the home review together with the card (those files are the RoomPlan window's). A positive `baseOffset` above 3 cm makes the block ignored whole (no re-base exists for it).

## 13. Part 2 record (review card, built 2026-11-21)

- `FloorStepCard.tsx` replaces the M8-11 card when `meta.floor` has candidates (otherwise the old card, unchanged). Texts: `capture.floorStep.*` (tr/en). Title "Zeminde 30 cm yükseklik farkı bulduk" / "We found a 30 cm height difference in the floor"; actions Doğru / Düzelt / Kaldır (Correct / Edit / Remove); "Eklendi" + Geri al; LOW adds "Emin değiliz, kontrol edin"; not drawable "Zeminde N cm fark ölçüldü, henüz çizilemiyor. Editörde elle ekleyebilirsiniz."; coverage and ramp lines; "1 kot farkı onaylanmadı" above Kaydet (does not block it).
- State: `floorStep` in the store (null = unanswered, `added` with optional corrected `elevation`/`flipped` and, when the floor was re-based, the pre-rebase `before`; `removed`). A wall rectangle keeps using `LevelState` (Düzelt embeds the M8-11 fields via `LevelChangeCard embedded`); a split is derived by `splitStepArea` (`floorStep.ts`) from the step line, side and height. `LevelState` was not turned into a union: the split lives in `floorStep`, `deriveLevel(…, step)` returns `savedArea` (sent, no polygon), `reviewArea` (with polygon, for the plan and structures), `added`, `preview`.
- Doğru / Düzelt (`confirmFloorStep`) re-bases with `rebaseInput` when `candidate.rebase > 0`, clears the level's own `rebase` so headroom is not shifted twice; Geri al (`undoFloorStep`) restores the pre-rebase ceiling, objects, openings and structure openings (only while their lists still line up; edits to those fields made after the confirmation are lost); Kaldır undoes first.
- Payload: confirmed area carries `origin {source:'SCAN', confidence, scanElevation, analysis}`; unanswered or removed: byte-identical to today (tested with unusable `architecture` blocks too).
- Home: `homeUploader` passes `withoutRebase(meta.floor)` to `buildCapturePayload`; the home review has no card yet (per-room collapsed line, §7, still open).
- Not built: hatching of unobserved parts, line-end steppers for splits (height and side only, as M8-11).

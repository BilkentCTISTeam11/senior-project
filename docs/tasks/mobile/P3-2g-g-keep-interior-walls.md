# P3-2g-g — Keep interior walls as RoomPlan sees them

Status: spec **rev 2**, 2026-11-04. The owner approved the direction on 2026-11-03. The architect approved rev 1 with changes; §10 applies them and overrides §3–§7 where they differ.
Branch: `feature/p3-0-home-model`. Paths are under `apps/mobile/src/` unless stated.

## 1. Problem (field data: salon, 2026-11-01 and 2026-11-03)
RoomPlan finds the interior walls, but the review plan and the web editor show only the outer outline plus the
walls that host an opening. A plain interior wall is dropped in three places:
- `capture/interiorWalls.ts:576/586`: hosts with no opening are removed;
- `capture/interiorWalls.ts:643`: `recheckInteriorWalls` drops them again on save;
- `capture/normalizeCapture.ts:617`: structures are only emitted when there are hosts.

**Field case.** The wall to the left of the fridge is 1.85 m long and 0.32 m thick. RoomPlan gives it as two
parallel faces 0.323 m apart. It disappears for two reasons:
- it has no opening;
- its faces would not pair anyway, because `PAIR_GAP` is 0.30.

A built-in tall cabinet (0.94 × 2.09 × 0.06 m) on that wall's face is then offered as "an object that may be a wall".
Converting it gives a wall of the wrong size. The fridge is offered too.

**Owner feedback (2026-11-03):**
- Tapping an interior opening row shows nothing on the plan.
- In "Add interior wall":
  - the plan cannot be zoomed;
  - the end marks are too big;
  - it is unclear whether an end snapped;
  - it is unclear which end the length stepper moves.

## 2. Goals
1. Every RoomPlan wall that is not part of the floor outline is kept as a WALL structure, with or without openings.
   Two facing sides become one wall with the real thickness.
2. Mostly-open "walls" are left out as open plan. Example: the kitchen/dining line, where 2.72 m of a 3.02 m line is
   an opening.
3. Objects built into a kept wall, and appliances, are not offered as wall candidates.
4. Interior walls and their openings can be found on the plan by tapping their row.
5. The add-wall tool can be used precisely.

## 3. Part A: capture pipeline (pure, `interiorWalls.ts`, `normalizeCapture.ts`, `flow.ts`)

**A1 Plain walls.**
- `placeInteriorOpenings` becomes `placeInteriorWalls`. It still returns the same shape, plus `openPlan: number`.
- **Spans.** Every raw wall that is not a polygon edge goes through `clipSpan`, the face pairing, the T-end passes,
  square snap and trim, and `MIN_WALL`.
  - This uses the same code path as hosts today.
  - Its parts that lie on the outline are removed.
- **No opening needed.** A span with no opening candidate is kept as a structure, with an empty opening list.
- **Order.** Hosts are validated first, then plain walls, longest first. All of them count towards `MAX_STRUCTURES`
  (20).
- **Refusals.** A plain wall is refused, silently and counted in `skippedWalls`, when it:
  - fails `validateStructures` (OUTSIDE, BLOCKS_OPENING, DOOR_SWING, SIZE);
  - creates a new `JUNCTION` with a kept opening;
  - exceeds the limit.

  Openings always win over plain walls.

**A2 Pairing.**
- `PAIR_GAP` goes from 0.30 to 0.50.
- Paired depth = `min(gap − 0.004, 0.5)`. The 4 mm keeps the wall inside the 1 mm `INSIDE_TOLERANCE` when it ends on
  an off-square outer wall.
- Unpaired walls keep `DEFAULT_DEPTH` 0.1.

**A3 Open plan.**
- A span is left out when:
  - its OPENING-type openings cover ≥ 85% of its length;
  - no solid piece is ≥ 0.30 m;
  - it carries no DOOR or WINDOW.
- Its openings are dropped as well, with the new reason `OPEN_PLAN`. The review shows one line, TR "Açık plan sınırı
  duvar sayılmadı ({{width}} m geçiş)" / EN "Open-plan boundary not kept as a wall ({{width}} m opening)", in the
  existing dropped-openings list.
- The user can still draw a wall there with "Add interior wall".

**A4 Save.**
- `recheckInteriorWalls` keeps structures with no openings.
- The API-rejection fallback (`withoutInteriorWalls`, `flow.ts:123-131`, `homeUploader.ts:188`) still removes every
  captured interior wall, plain ones included, and keeps the existing warning.

**A5 Warning.** `INTERIOR_OPENINGS` (`normalizeCapture.ts:598`) stays. A new info line counts the kept walls: TR
"{{count}} iç duvar bulundu" / EN "{{count}} interior wall(s) found", with `_one` / `_other` plural keys.

**A6 Saved rooms.** They are not re-normalised, so nothing changes for them. A rescan picks up the new rule.

## 4. Part B: wall candidates (`interiorWallEdits.ts`)
- **B1** `isWallCandidate`:
  - any `appliances.*` category is excluded;
  - the generic branch requires the short side ≤ 0.5 (WALL `maxDepth`) instead of ≤ 0.8.
- **B2 Built-in objects.** An object whose footprint lies on a kept interior wall is excluded. "Lies on" means:
  - centre lines closer than `(d1 + d2) / 2 + 0.02`;
  - within 3°;
  - overlapping by more than 2 cm along the wall.

  Such an object stays visible as an object: a cabinet in the wall.
- **B3** The same check runs against the room's current draft structures, so a wall added by the user also hides
  candidates on it.

## 5. Part C: review UI
**C1 Selecting an interior opening** (`FloorPlanCanvas.tsx:388-406`, `HomeRoomOpenings.tsx:455`).
- The opening's span on its host wall gets the same copper halo as outer openings (`:441`). The host wall stays
  lightly highlighted.
- testID `floor-plan-structure-opening-selected`.

**C2 Wall rows.** The "Interior walls" list shows all kept walls, including plain ones. Each row reads:
- `W1 · 1.85 m · 32 cm · no openings`;
- TR `İ1 · 1,85 m · 32 cm · açıklık yok`.

Tapping a row highlights the wall, as now.

**C3 Zoom.** The home openings plan becomes `zoomable` (`HomeRoomOpenings.tsx:476`), as the adder's plan is.

**C4 Single room.** `capture-review` already draws all structures. Its `InteriorOpeningList` adds the read-only wall
rows from C2 and the C1 highlight on tap. Editing stays in the home flow.

## 6. Part D: add-wall tool (`InteriorWallAdder.tsx`, `FloorPlanCanvas.tsx`)
- **D1 End marks.** The radius goes from 7 pt to 4 pt, plus a 22 pt invisible hit area for taps.
- **D2 Snap feedback.**
  - A snapped end is drawn filled; a free end is an outline.
  - A status line names the snap for each end: TR "Uç 1: duvara yapıştı · Uç 2: köşeye yapıştı" / EN "End 1: on a
    wall · End 2: on a corner".
- **D3 Live length.** The wall's length is drawn on the plan at the wall's midpoint, and repeated in the status
  line.
- **D4 Which end moves.**
  - A segmented control "Uzat: 1. uç / 2. uç" / "Extend: end 1 / end 2" chooses the end the length stepper moves.
  - The default is end 2, the current behaviour.
  - The ends are labelled "1" and "2" on the plan.
- **D5 Thickness.** A thickness stepper (±1 cm, 5–50 cm, default 10 cm) sits next to the length stepper.

## 7. Tests
**Unit (`interiorWalls.test.ts`):**
- a plain wall is kept;
- two faces 0.32 m apart give one wall with depth 0.316;
- open plan (2.72 / 3.02 m opening wall) is dropped as `OPEN_PLAN`;
- a wall that is 97% door plus opening (the W14 case) is kept;
- a plain wall refused for JUNCTION is skipped and the opening is kept;
- `MAX_STRUCTURES` order: hosts first;
- `recheckInteriorWalls` keeps an empty wall.

The existing tests that pin "host only" are updated:
- `interiorWalls.test.ts:93,133,177,144-160`;
- `captureFieldScans.test.ts:65-75`;
- `homeUploader.test.ts:674`.

**Field fixture.** A geometry-only fixture from the 2026-11-03 salon room scan. The owner consented to geometry-only
fixtures, and attributes and colours are stripped. Expected results:
- the thick wall (≈1.80 × 0.32);
- the walls by the stairs;
- the kitchen line as `OPEN_PLAN`;
- the cabinet on the thick wall not offered as a candidate;
- the fridge not offered as a candidate.

**Candidates:** the fridge, an `appliances.*` category, a built-in cabinet, a free-standing tall cabinet that is
still offered, and B3.

**UI:**
- C1 halo on an interior opening;
- C2 plain-wall row text;
- C3 zoomable;
- D1–D5: marks, snap text, live length, extend end 1 vs end 2, thickness in the payload.

**API.** Unchanged. A spec test checks that a room with a plain WALL structure and no structureOpenings saves.

## 8. Phone test (E12)
1. Rescan the salon with "Evi tara". The thick wall left of the fridge appears as İ-n, with about 32 cm thickness.
2. The kitchen line shows as an open-plan line in the dropped list.
3. The fridge and the built-in cabinet are not in "Objects that may be walls".
4. Tapping an opening row highlights it on the plan.
5. Add a wall: zoom, small marks, the snap text, extending end 1, and thickness.
6. Save and open the editor: the thick wall is in 3D.

## 9. Out of scope
- Merged 3D preview after "Finish home" (P3-2k).
- Re-normalising saved rooms.
- Curved interior walls.
- Interior walls on the web plan editor (P3-2g-e).

## 10. Rev 2 changes (architect review of rev 1)
These override §3–§7 where they differ.

**R1 Input.**
- `placeInteriorWalls` gets `walls: InteriorParent[]`. They are built in `normalizeCapture.ts` (next to the
  candidates, :396-412) with the same filters: story, not curved, and top ≥ 0.8 · ceiling.
- Railings and half walls therefore never become walls.

**R2 Clipping.**
- Plain spans are clipped with a multi-interval clip of the raw extent against the outline. Every piece that lies
  on the outline is removed, and each remaining piece ≥ `MIN_WALL` becomes a span.
- Merged spans use the midpoint of their overlap as their reference point.

**R3 Pairing.**
- `PAIR_GAP` stays 0.30 for every pair.
- A pair with a gap in (0.30, 0.50] merges only when all of these hold:
  - the overlap is ≥ 80% of the shorter span;
  - both ends line up within 0.15 m;
  - neither span carries an opening that the other does not cover.
- Depth = `min(gap, 0.5)`. The "−4 mm" from rev 1 is dropped.

**R4 Outline duplicates and stubs.**
- A plain wall within 0.30 m of an outline edge, parallel within 5° and overlapping it by ≥ 50%, is dropped as a
  duplicate face.
- A plain wall shorter than 0.5 m whose two ends are both raw (free, not T into another wall or the outline) is
  dropped as a stub.

**R5 Validation.**
- Plain walls are validated after all hosts. They are refused, never shifted: no `shiftOut` of accepted openings for
  a plain wall.
- T-end extensions or cuts made towards a plain wall that is later refused are undone. This is done by re-running
  the T passes on the kept set.
- A host that lost all its openings is not retried as a plain wall. It drops as today.

**R6 Open plan.**
- Measured on the clipped span, after the T passes.
- A span is open plan when all of these hold:
  - the OPENING coverage is ≥ 85%;
  - the longest solid piece is < 0.45 m;
  - it carries no DOOR or WINDOW.
- A test checks that the kitchen-line shape stays open plan when moved by ±5 cm.

**R7 Review gate.**
- In `capture-review.tsx:47-50`, a conflict between an outer opening and a plain wall (no structure openings) does
  not block Save.
- `recheckInteriorWalls` then drops that plain wall. It is counted in `wallsRemoved`, and the review shows TR
  "{{count}} iç duvar kapı/pencere ile çakıştığı için kaldırıldı" / EN "{{count}} interior wall(s) removed because they
  clashed with a door or window".

**R8 Persistence.**
- `OPEN_PLAN` goes into `DROP_REASONS` (`types.ts:151`) and the zod enum in `summaryStorage.ts:23`.
- The new warning codes go into `types.ts:183` and the union in `summaryStorage.ts:29-40`:
  - `INTERIOR_WALLS_FOUND`;
  - `INTERIOR_WALLS_REMOVED`.
- `warningsWithInteriorDrops` (`flow.ts:137-153`) lowers the found count after recheck and fallback drops.

**R9 API fallback in two stages.**
1. Retry without the plain walls, keeping the hosts.
2. Then retry without every captured interior wall, as today.

**R10 Zoom.**
- `zoomable` is already on in the adder (`InteriorWallAdder.tsx:94`), but the owner cannot zoom. The likely cause is
  the parent `ScrollView` taking the two-finger gesture.
- Fix it once in a shared way, used by C3 and D. For example, disable the parent scroll while two touches are down,
  or wrap the plan in a gesture handler that the scroll view waits for.
- The fix is verified on the phone. The jest test only checks the wiring.

**R11 Adder ends.**
- A tap within 22 pt of an existing end mark selects that end as the **active end**, without moving it.
- Any other tap moves the active end. With fewer than two ends, a tap adds an end.
- The D4 segmented control mirrors the active end.
- The length stepper moves only the active end; the other end stays fixed.
- After stepping, D2 shows that end as "free", since `setLength` clears its snap.

**R12 Numbering.** `InteriorOpeningList` (single room, C4) numbers all WALL structures with `interiorWallNumbers`,
so İn labels match the home sheet.

**R13 Web walkway warning.**
- `validation.ts:750-755` treats structures as solid and ignores structure openings.
- The field fixture is run through `validateDesign` in a test, and the result is recorded in the implementation
  notes.
- A fix is a follow-up (P3-2g-e) unless it is trivial.

**R14 Candidates.** B2 and B3 are one check, run against the room's draft structures, which include the loaded
walls.

**R15 Priority.** Under `MAX_STRUCTURES`, the order is:
1. hosts;
2. plain walls (longest first);
3. objects converted to structures (`structures.ts:142-155`).

**R16 Added tests:**
- walls 0.45 m apart with misaligned ends are not merged;
- an outline duplicate at 0.25 m is dropped;
- a 1.0 m railing is dropped;
- a refused T partner restores the host end;
- the gate does not block on a plain wall;
- `summaryStorage` round-trips `OPEN_PLAN` and the new warnings;
- the `captureFieldScans` expectations are updated (warnings :62, depth :69).

**R17 Commit order.**
1. D, with the shared zoom fix R10. It is independent of A.
2. A1: input, plain walls, validation, recheck, persistence, gate, fallback.
3. A2: pairing and open plan.
4. B.
5. C.

## 11. Implementation notes (2026-11-04)

**Commits**
- Part D: 6f62fca3.
- Parts A, B and C: one commit. They share the i18n files and `capture-review.tsx`.

**R10 zoom**
- Root cause: in RNGH 2.32 the plan's gestures refuse to run simultaneously with the non-RNGH `ScrollView` pan, so
  the scroll view won two-finger gestures.
- Fix: a `Gesture.Manual()` watcher reports a second finger, and `usePlanScrollLock` turns the sheet's scroll off.
- Releases:
  - the lock is released when fewer than two fingers remain, and on unmount;
  - a cancel or an end also releases it, and the scroll lock does not get stuck.
- The phone test is still needed.

**Part A, choices beyond the spec**
- **Second faces.** A plain piece is dropped as a second face only when all three hold:
  - it is shorter than 80% of a parallel wall within 0.30 m;
  - its overlap is ≥ 50% of the shorter wall;
  - its overlap is ≥ 80% of its own length.

  Otherwise it pairs with that wall.
- **L corners.** A plain wall joins at an L corner within half its thickness. Plain walls are cut first at corners, so
  a host keeps its geometry.
- **Plain walls never take a host opening.** A plain wall that would cost a host an opening is refused. This also
  covers open plan caused by a cut, which is committed only when no plain wall is involved.
- **API fallback.** When the API refuses, plain walls are dropped first. They count towards
  `INTERIOR_WALLS_REMOVED`.
- **Not handled.** If the 20-opening limit empties a host, a plain wall may keep an end that was cut to that host.
  This only happens with more than 20 interior openings.

**Changed results on the owner's own fixtures**
- **Open-plan scan, 2026-10-09:**
  - the diagonal wall that is entirely passage (1.10 m) is now `OPEN_PLAN`;
  - the kitchen line is 80% open, so it stays a wall;
  - two plain walls were added.
- **Ground floor, 2026-10-09:**
  - the corridor wall grows from 6.717 to 6.767 m;
  - a new plain wall of 1.80 m appears;
  - no opening is lost.
- **Salon, 2026-11-03:** five interior walls are kept: the thick wall (1.79 × 0.32 m), W3, W14, W16 and the W5 stub.
  The kitchen line is `OPEN_PLAN`.

**R13 walkway check**
- With all kept walls, the salon fixture gives `WALKWAY_CLEARANCE` for 2 openings, because the check ignores
  structure openings.
- This is deferred to P3-2g-e.

**B2 margin**
- The margin is 0.04 m, not 0.02. The salon cabinet sits 0.201 m from the wall's centre line, against a 0.234 m
  limit, and the fixture asserts both.

**R7 scope**
- R7 applies only to a fresh scan's `capture-review`.
  - Walls that `recheckInteriorWalls` will drop are marked "kaldırılacak" in the list and numbered after the kept
    walls.
  - The notice is announced.
- The home openings sheet never leaves a saved, added or converted wall out of its PATCH. A clash blocks Save at the
  opening.

**Checks**
- Mobile jest: 103 suites; 1911 passed, 1 todo.
- API `src/rooms`: 77 passed.
- tsc and eslint: clean.

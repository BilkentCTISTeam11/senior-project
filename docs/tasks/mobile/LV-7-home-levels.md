# LV-7 — Storey heights and room floor offsets from depth (spec)

Status: rev 2, 2026-11-13 (software-architect review and the RoomPlan window's answer applied, §9). A probe first (LV-7p), then suggestions into the home model. The home capture code is the
RoomPlan window's; this spec is agreed with it before anything is built. Thresholds marked † come from the probe.
Specs only until the owner says otherwise. Depends on LV-2c (the production sampler in home capture). Part of
`LV-00-plan.md` (row LV-7, cross-plan item 5: suggestions, never silent changes).

## 1. Goal

In a home scanned room by room, the heights between floors of rooms are measured, not inherited from RoomPlan's
floor planes: the height between storeys (which the stair's rise needs) and the offset of a room's floor from its
level (a sunken room, a split level). The person sees them as suggestions next to the present values.

Why it matters: the stair reading takes its `rise` from the home's level elevations. On the owner's home the editor
has shown a floor-to-floor of 4.2 m against 3.06 m by tape (E21), and LV-6 has to treat the home's rise as several
cm uncertain. The tape values exist: 305.5, 290.5 and 296.5 cm for the three flights.

## 2. Current state (verified on main 59a93340)

- Home capture: `HomeCaptureHost.swift` owns one `ARSession` (`RoomCaptureView(frame:arSession:)`), stops each room
  with `stop(pauseARSession: false)`, and builds a `CapturedStructure` with `StructureBuilder`. Rooms scanned in one
  run share the ARKit world, so their floor Y values are comparable.
- `HomeCaptureMath.swift` (**native** computes the storeys): each room has a placement and a `story`;
  `stories(roomFloorY:stairs:)` gives a floor Y per storey, the median floor of its non-stair rooms; a room's
  layout floor Y already includes its placement's Y translation.
- Rooms are built by `RoomBuilder` after each stop; there is no live-room mailbox, so the single-room capture's
  live → processed wall fit does not exist here and LV-1's G-R was never measured for home capture.
- JS: `homePlacement.ts` reads the layout (`layoutPlacement`, `roomHeights`; `distinctElevations` merges within
  ± 0.5 m; `SNAP = 0.05` turns a space elevation under 5 cm into 0), `homeUploader.ts` (level names,
  `levelElevation`, `elevation` of the space relative to its level).
- Room files become tombstones after upload and capture sessions are pruned after 14 days; only the layout file
  outlives a room's upload.
- A level PATCH sets `captureManaged: false` on the level and its spaces (`homes.service.ts`), and each level is
  its own request.
- Model: `HomeLevel.elevation`, `HomeSpace.elevation` (relative to its level), `ConnectionKind.STAIR` with
  `StairParams`; `home = R_y · local + (x, levelElevation + elevation, z)`.
- All of those Y values are **RoomPlan floor planes**. LV-0b found the depth floor within −0.2 to 2 cm of the
  processed floor in one room; across rooms and storeys nothing is measured. A resumed or relocalised session has no
  guarantee of a common Y.
- No depth is sampled in home capture.

## 3. What can be measured, and its limits

| Quantity | Source | Limit |
|---|---|---|
| Depth floor of each room in the session world | LV-2's base in the **session** frame: `alignment.floorYSession + floor.baseOffset` (the processed-frame value differs by the per-room fit's Y translation, the very few centimetres being measured) | per room about ± 1 cm (G-N) |
| Offset between two rooms' floors | difference of the above, same run, tracking unbroken between them | ARKit's vertical drift between the rooms, unknown: the probe measures it |
| Storey height | the same difference across a stair climb | drift over a climb, unknown; a loop back down measures closure |
| Storey height at the stair | LV-6 evidence when the top landing was seen in one scan (`counted`) | only when the person climbed while scanning the hall |
| Floor continuity through a door | both rooms' grids hold floor cells on either side of the same opening | needs both placements; ± 2 cm |

A difference across **separate runs** (the app was closed, the session restarted, relocalisation) is not measured:
those rooms keep RoomPlan's values and the suggestion says "ölçülemedi".

## 4. LV-7p probe (DEBUG, owner's home, before any product change)

- The DEBUG home capture records, per room, numbers only: depth floor Y in the session world, its MAD and cell
  count, the room's start and end time, tracking interruptions between rooms, and RoomPlan's floor Y.
- Runs (owner): (a) two adjacent rooms on one floor, back and forth twice; (b) ground floor → stair → first floor
  → back down to the starting room (closure); (c) the same over two storeys if time allows.
- Report `LV-7p-results.md`: room-to-room offsets on one floor (expected 0 where the tape says level), storey
  heights against 305.5 / 290.5 / 296.5 cm, closure error of the loop, drift against time and distance, and the
  same numbers from RoomPlan's floor planes for comparison.
- Needs the depth hook of LV-2 §6.2 in the home capture host (DEBUG is enough for the probe), so it follows
  LV-2c's first part, not the LV-1c build.
- The probe also reports the **wall registration** of each room's depth against its built walls (LV-2's G2-home):
  without it nothing can be placed in a home room.

Gates from the probe:

| Gate | Threshold | Decides |
|---|---|---|
| G7-storey | storey height within 3 cm† of the tape in every run | offering storey heights from depth |
| G7-closure | loop closure under 2 cm† per storey climbed | the same |
| G7-level | rooms on one floor agree within 2 cm† where the tape says level | offering room offsets; below this, offsets under 5 cm are not offered |
| G7-better | depth is closer to the tape than RoomPlan's floor planes in at least 2 of 3 storey heights | whether LV-7 is worth building at all |

If G7-storey fails but LV-6's counted stair evidence passes its gates, the storey height comes from the stair
evidence only.

## 5. Product behaviour (after the probe)

### 5.1 Numbers

- Per room, native writes into the **layout file** (the only file that outlives the upload): `depthFloorY` (session
  world), `depthFloorMad`, `runId` (changes at every session restart or relocalisation), `trackingBreaks` since the
  previous room. Numbers only.
- **Native** computes the depth storey floors with the function that computes today's (`stories(...)`, fed with
  the depth floors, per `runId`) and writes them next to the RoomPlan ones; JS does not redo the median.
- JS (`homePlacement.ts`, pure, tested) only compares and proposes:
  - **Storey height** = difference of consecutive depth storey floors in the same run.
  - **Room offsets**: `depthFloorY` of the room minus its storey's depth floor; offered when |offset| ≥ 5 cm† (the
    existing `SNAP` already zeroes anything smaller) and the room shares a run with at least one other room of the
    storey.
  - **Confidence**: HIGH when both ends are in one run with no tracking break between them and the probe's gates
    hold; LOW otherwise (shown, never pre-selected).
  - A storey height from LV-6's counted evidence (floor to top landing) is a second reading; when both exist and
    differ by more than 3 cm the card shows both.

### 5.2 What the person sees

In the home review after a capture, and on the home page for an existing home after a new capture run:

- "Katlar arası yükseklik ≈ 3,06 m ölçüldü. Şu an 4,20 m. **Güncelle** / **Böyle kalsın**."
- "Çalışma odasının zemini bu kattan 12 cm aşağıda ölçüldü. **Uygula** / **Böyle kalsın**."
- Not measured: "Bu iki kat ayrı taramalarda tarandı, aradaki yükseklik ölçülemedi." with the present value kept.
- Applying a storey height changes `HomeLevel.elevation` of that level and of every level above it by the same
  difference (one undo step). A stair's rise is the level difference at read time (`stairSpaceFloorY`), not a
  stored number, so **every stair that starts or ends on a moved level changes** (riser heights, per-step `steps`
  of straight stairs, the solid-conflict and footprint checks). The confirm therefore names them: "Kat yüksekliği
  3,06 m olacak. 2 merdiven etkilenir: yeniden kontrol edin." with **Uygula / Vazgeç**; no stair parameter is
  written (owner rule 2026-11-03: a stair the person edited is never changed without their press). The RoomPlan
  window adds the stair-side check and is told before this is built.
- Applying a room offset changes that `HomeSpace.elevation` only.
- **Not atomic today.** A storey height moves several levels, one PATCH each, and every level PATCH marks the
  level and its spaces as no longer capture-managed. The confirm says so in plain words ("Bu katlar artık elle
  ayarlanmış sayılır") and the build needs either one batch route for level elevations or an agreed order with a
  rollback on failure: the RoomPlan window decides which (§7).
- The cards exist while the layout file exists: right after a capture and until that session is pruned. An older
  home shows nothing.
- Nothing changes without a tap, at any confidence.

### 5.3 What is stored

- The suggestion is computed on the phone from the layout file. What is uploaded is only the value the person
  applied (`HomeLevel.elevation`, `HomeSpace.elevation`), through the existing home update routes.
- A level or space whose elevation was applied from a scan carries no new field in this step. If provenance is
  wanted later it follows LV-3s's `origin` shape.

## 6. Tests

- **Swift host tests**: per-room depth floor from synthetic grids, run ids across restart, tracking-break counting.
- **Jest** (`homePlacement`): storey medians within a run, two runs (not measured), offsets and their threshold,
  confidence, both readings differing, applying a storey height shifts the levels above, stairs untouched.
- **Home review UI**: the three lines, undo, nothing applied without a tap.
- **API e2e**: applying values through the existing routes; no new route.
- **Device (owner)**: the probe runs of §4, then the same home with the cards.

## 7. Agreement needed with the RoomPlan window

1. Where the sampler hooks into `HomeCaptureHost` (LV-2c) and the per-room reset.
2. The layout file fields of §5.1 and who writes them.
3. The home review card and the home page entry point (their screens).
4. The stair editor's reaction to a changed level elevation: every stair on a moved level changes at read time;
   they add the stair-side check and are told before this is built (their answer, 2026-11-13).
5. A batch route for level elevations, or the order and rollback of single PATCHes (§5.2).
6. The rebase of LV-3 §4 in home capture (off until this spec's hand-off of a lowered room floor to
   `HomeSpace.elevation` is agreed).

## 8. Out of scope

Exterior heights, ground level outside, roof; merging separate runs by matching door thresholds (a later item once
door continuity is measured); ceiling heights per storey (they follow from LV-5a's `mainHeight` per room).

## 9. Review record (rev 1 → rev 2)

Software architect: 1. depth floors must be read in the session frame (`floorYSession`, LV-2 §4); 2. storeys are
computed natively, JS only compares; 3. home capture has no live fit and no measured registration → gate in the
probe; 4. offsets under 5 cm are zeroed by `SNAP`; 5. applying is several PATCHes and clears `captureManaged`;
6. numbers must live in the layout file; 7. injected-session depth is already measured (LV-0b), the stop between
rooms is not. RoomPlan window: a changed level elevation changes every stair on it → explicit confirm naming the
stairs (§5.2).

## 10. Rev 3 — offline suggestion engine (2026-11-17)

The owner asked to start what is no longer blocked. Built: the pure engine `packages/scene-engine/src/homeLevelSuggest.ts`
(+ test, exported from the package index). It touches none of RoomPlan's files and needs no phone probe: it takes the
home model and optional evidence as input and returns suggestions only (`autoApply: false`, `preselect: false`, at any
confidence; nothing is written, owner rule 2026-11-03).

**API.** `homeLevelSuggest({ levels, spaces, connections?, evidence? }) → { clusters, spaceFloors, storeyHeights,
raisedAreaNotes, suggestions }`; `homeFloorClusters(levels, spaces)`. Inputs are structural subsets of `HomePlanLevel` /
`HomePlanSpace` / `HomePlanConnection`. Additive types (spec silent): `HomeLevelEvidence` (`stairs`: LV-6 `countKind`,
`riserCount`, `meanRiser`, `totalRise`; `structureGaps`; `depth { gatesPassed, storeys, spaces }` with `sameRun`;
`raisedAreas` measured by LV-2), `HomeFloorCluster`, `HomeStoreyHeight`, `HomeLevelSuggestionItem`
(`LEVEL_HEIGHT | SPACE_OFFSET | LEVEL_MISMATCH | MULTI_STOREY_SPAN | NOT_MEASURED`), `HomeRaisedAreaNote`.

**Clustering.** Floor = `level.elevation + space.elevation`. Floors within 0.45 m (anchored on the band's lowest) are one
band; a raised side or a 30 cm room offset is never a level (`raisedAreaNotes.newLevel` is always false). Bands within
2.0 m of a storey's lowest band belong to that storey: the most populated is the storey floor, the others are `SPLIT`
(split level or sunken part); a band 2 m or more away starts a new storey. Mismatches against the present levels
(rooms of two storeys in one level, two levels at one height) become `LEVEL_MISMATCH`.

**Source ranking (storey height = difference of level elevations).** 1 `STAIR_TOTAL` (measured floor-to-floor) > 2
`DEPTH_FLOOR` (only when the probe gates hold and both ends are in one run) > 3 `STAIR_COUNT_MEAN` (count x mean
riser, biased: the first riser is shorter) > 4 `STRUCTURE_BUILDER` > 5 ungated depth. A stair reading is converted to a
level difference with the spaces' present elevations held. The chosen value is the best reading, never an average;
readings differing by more than 3 cm are listed in `conflicts` and cap the confidence at MEDIUM; agreeing readings
raise it one step. Base confidence: stair total / gated depth HIGH, count x mean MEDIUM, StructureBuilder LOW; no
reading means LOW, no change, and a `NOT_MEASURED` item. Two runs are "not measured" (§3). Changes under 2 cm are not offered.

**Applying (for the UI).** `LEVEL_HEIGHT` carries `shiftsLevelIds` (the upper level and every level above, by `change`) and
`affectedStairs` (only stairs with exactly one end on a moved level: rise before/after, riser height after). Each
suggestion's `suggested` is relative to the present model, so lower suggestions are applied first and shift the rest.
Room offsets come only from depth evidence (`SPACE_OFFSET`, under 5 cm not offered), HIGH only when gated and in one run.

**Still blocked:** the LV-7p phone probe and its thresholds (†), native layout-file fields and storey floors, the review and
home screens, the batch level route, and owner device runs. Real scan numbers are not in any fixture.

**Rev 3 review fixes (2026-11-17).**
- `OUTDOOR` spaces are left out of the clustering and `spaceFloors` (a garden or terrace is no floor of the home).
- A band's floor is the median (mean of the two middle floors for an even count); the storey floor is the most populated band.
- **SPLIT_LEVEL suggestion dropped.** `SPLIT` bands stay in `clusters` as data. A split level has no clean apply path (a new
  `HomeLevel` needs the batch route and clears `captureManaged`; a room offset is already `HomeSpace.elevation`), so no card is made.
- Levels are ordered by elevation, then `sortOrder` (as `homeVoids.ts`). Only ADJACENT pairs get a storey height. A reading
  that spans several storeys (stair, gap, depth) becomes `MULTI_STOREY_SPAN` (span, levels between): reported, never split or
  used as a storey height; adjacent pairs without their own reading still get `NOT_MEASURED`. Ids are
  `level-height:<lowerId>:<upperId>` (same for `not-measured`, `multi-span`). Readings at or below zero are dropped.
- **Stair direction:** the stair evidence (`totalRise`, count x mean) is the rise measured from A's floor to B's floor in
  either direction; the engine orients by floor order, so A on the upper level gives the same reading. The reading is
  converted with the two spaces' present elevations held (a raised stair-bottom room counts).
- Equal-rank readings are ordered by connection id, then value: input order never decides.
- `suggested` is rounded to whole cm, like the card text. Each `LEVEL_HEIGHT` item has a `note`: figures are per
  suggestion against the present model, not cumulative; applying a lower one shifts the upper ones (their `change` stays).
- Thresholds: `LEVEL_TOLERANCE` / `SNAP` live inside `apps/mobile/src/capture/homePlacement.ts` (not exported, and the
  engine package cannot import from the app), so the engine has its own constants: band width 0.45 m (the app's
  `distinctElevations` merges within 0.5 m), agree tolerance 3 cm, minimum storey change 2 cm, minimum room-offset change 5 cm
  (= `SNAP`). The values are to be unified when the app wires the engine in.

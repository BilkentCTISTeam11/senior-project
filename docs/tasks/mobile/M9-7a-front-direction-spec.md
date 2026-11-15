# M9-7a: front direction of matched products ("ön yüz yönü"), spec rev 1

Status: draft for architect review. Owner request 2026-11-15. Base: `main` 320969b5. No code in this document is committed yet.
Related: `M9-4-scan-to-editor-matcher-worker.md` (risk "GLB front vs scan yaw (abc plan O7)", :429), `M9-4-P1c-editor-spec.md`,
`M9-audit-2026-11-15.md`, sibling spec `M9-7b-detector-box-accuracy-spec.md`.

## 0. Summary

The owner's worry is that a matched product can come in turned 180° (or 90°). Code reading and read-only measurements on the
local demo DB `keyif_m9` point to a different main cause:

1. **A confirmed bug, and the most frequent case: the matcher's width/depth swap is dropped at apply.** The matcher scores every
   non-wall product in both orientations and keeps the better one (`score.ts:46-49`). The proposal JSON has no field for that
   choice (`proposal.ts:26-37`), and the editor places the product at the box's yaw (`matchPlacement.ts:61`). Measured:
   **56 of 344 top candidates (16.3 %)** were scored in the swapped orientation, over the 18 distinct real scans. **40** of them
   are AUTO entries, which are placed without a tap. In the owner's 5 salon scans the figure is **35 of 197**; **15 of 31 coffee
   tables** were swapped, all of them AUTO. For a coffee table, rug or rectangular chandelier the result is a footprint turned
   90°. 19 of the 40 AUTO swaps are fronted items (chair, armchair, fridge, oven, office chair, dishwasher, shelf). Their size-AUTO
   claim ("Ölçüye göre yerleştirildi") relies on a sideways fit that is never placed.
2. **The scan's own facing is reliable where we could check it.** RoomPlan's local +Z is the object's front: across every RoomPlan
   object within 30 cm of a wall in the 18 real scans, wall-hugging categories have their back to the wall
   (140 observations, 0 with the front to the wall). Dining chairs face their table (62 of 62), armchairs face the TV, and sofas
   face the coffee table. The editor already assumes the same +Z front for products (`proxyPicker.ts:30-33`). A real 180° error
   coming from the scan's yaw was **not observed**.
3. **Where a real 180° flip can still come from:** a product GLB whose front is not +Z (the catalogue checks fronts with numbers
   only, and 3,180 of 7,299 bulk ABO models got no verdict); SAM 3D models; a detector floor box that has no facing information
   (yaw 0). None of these can be measured from the DB.

The fix:

- **S1:** a pure scene-engine function that picks one of the four yaws (box yaw + 0/90/180/270°) with a confidence. It is used
  at apply time and on manual replace. No proposal change and no `MATCHER_VERSION` bump.
- **S2:** a one-tap "Çevir 180°" button.
- **S4:** catalogue front status as a separate slice for the catalogue window.

## 1. Facts from code

### 1.1 What the scan stores

| Fact | Where |
|---|---|
| The phone serialises the **full** RoomPlan object transform (16 numbers, column-major) plus dimensions. | `apps/mobile/modules/capabilities/ios/RoomCaptureSerializer.swift:179-183` (element), `:237`, `:262` |
| RoomPlan gives no explicit "front" field; we only have the transform. Normalisation keeps **only the yaw**, read from the local X column: `rotationY = atan2(-m[2], m[0]) + rotation`. Pitch and roll are dropped. | `apps/mobile/src/capture/normalizeCapture.ts:649` |
| The stored captured object has `width, depth, height, position, rotationY` and no facing, confidence or front field. | `packages/scene-schema/src/index.ts:193-209` (`CapturedObjectSchema`, `rotationY` :203) |
| The frame convention: local +Z maps to world `(sin yaw, cos yaw)` (footprint math), the same R_y the editor uses. | `apps/worker/src/room-match/core/objects.ts:112-118` |
| **Detector** box near a wall (wall anchor, a wall-attached ceiling item, or a FLOOR item within 0.30 m + depth/2): `rotationY = atan2(inwardNormal)`, so +Z points into the room **by construction**. | `normalizeCapture.ts:542-548`, `:559-562` |
| Detector FLOOR box away from a wall: the centre moves half a depth along the viewing direction, but **`rotationY` stays 0** (axis-aligned with the room frame, so there is no facing information). Flat items (rugs) take a near wall's yaw only within 0.30 m. | `normalizeCapture.ts:541`, `:549-551`, `:563-565` |
| A user move in the editor is a per-design delta `capturedEdits.move.dRotationY`; the effective pose adds it. | `scene-schema/src/index.ts:869-880`, `scene-engine/src/capturedEdits.ts:51` |
| The curtain merge already notes that a detector curtain box's yaw can be off by π ("RoomPlan's facing ambiguity") and refuses to merge such a pair. | `apps/worker/src/room-match/core/curtains.ts:3`, `:12-15` |

### 1.2 The catalogue front convention

| Fact | Where |
|---|---|
| Product and proxy GLB fronts are +Z, and the captured yaw maps to the GLB yaw **with no offset**. | `packages/scene-engine/src/proxyPicker.ts:30-33`; test `proxyPicker.test.ts:157-158` |
| The same convention appears across the engine: the wall-mount back face is local −Z (`wallMount.ts:38`), layout frames treat front as +Z (`layout/effective.ts:577`, `layout/kinds.ts:121`), the blueprint contract (`blueprint/contracts.ts:5`) and the AI prompt (`apps/api/src/ai/propose/stages/common.ts:26`). | as cited |
| The replace path leaves the question open: "Whether scan-box yaw also describes the semantic front is an open phone-QA question; no offset is guessed." | `apps/web/src/editor/buildPlacedItem.ts:43-44` |
| The import gate requires `front.value === '+Z'` plus an attestation. For bulk ABO this is the numeric screen `numeric_front_screen_v1`, with no human review. | `packages/catalog-manifest/src/gate.ts:444-457`, `schema.ts:7`, `tools/catalog-cv2/cv2-05f-policy.json` (`frontScreen`) |
| A category with no consensus gets **no front verdict** (`front_unscreened`, information only, never quarantine). | `packages/catalog-manifest/src/a09-adapter.ts:214-220`, `bulk-import.ts:273`, `:546` |
| Bulk run numbers: 4,046 `front_screened` and 3,180 `front_unscreened` (56 % decidable, verdicts in 14 of 45 categories); 36 flagged, of which **0 of 34** reviewed flag-sheet cards were real flips; 28 flagged items accepted with the information flag. A-03's visual review of about 216 ABO models found no flip. | `docs/tasks/catalog/CV2-05f2-server-run.md:324`, `:385`, `:399`; `CV2-05f-bulk-abo-pipeline.md:217-219` |
| **The front status is not in the DB.** No `front` key appears in `catalog_source_models.derivation` or `scale_evidence` (0 of 4,654 rows, read-only query), and products have no front field. It lives only in the manifest and receipts. | DB, §2 |
| The editor has a product classification we can reuse: `layoutKinds` (wallHugging, bed, seating, focal, table, tuckingSeat, solidSeat, rug, lamp, freeStanding), keyed by catalogue slug. | `packages/scene-engine/src/layout/kinds.ts:22-66`, `:92-111` |

### 1.3 Matcher and apply

| Fact | Where |
|---|---|
| `sizeEval` tries the product as `[w,h,d]` and as `[d,h,w]`, and keeps the lower error, raw and scaled separately (`swappedRaw`, `swappedScaled`). Swapping is allowed for every non-wall-type category. | `apps/worker/src/room-match/core/score.ts:46-70`, `:237` |
| `WALL_PREFIXES` (mirror, wall art, range hood, AC, curtain, wall cabinet, blind) never swap. | `core/objects.ts:11`, `:94` |
| `Components.swapped` exists in the scorer but is **not copied into the proposal**. `ProposalCandidate` has only `sizeDeltaCm`, described as "in the orientation the score chose (a rotated product is already swapped)". | `score.ts:182`, `:281`; `proposal.ts:26-37`, `:84-95` |
| The API's apply only claims: `POST /rooms/:id/match/apply` returns `{claimed, runId, applyId}` and writes nothing to the design, so it has no yaw. Yaw lives in the editor and the editor saves it. `assertMatchBacking` does not look at rotation. | `apps/api/src/capture/room-match/room-match.controller.ts:37-44`; `room-match.service.ts:82-111`; `M9-4-P1c-editor-spec.md:161` |
| Apply builds the item with `rotationY = capturedYawToGlbFront(object.rotationY)`: the box yaw, unchanged. A FLOOR footprint is clamped and resolved with that yaw. | `apps/web/src/editor/match/matchPlacement.ts:61`, `:69-80` |
| Manual "replace this scan" does the same. | `apps/web/src/editor/editor.store.ts:4346-4358` |
| WALL items: `buildPlacedItem` snaps to the nearest wall and faces into the room, so a wall item cannot face the wall. | `buildPlacedItem.ts:46-80` |
| `MATCHER_VERSION = 'p1b.3'`. An approved photo-AUTO table applies only to its own matcher version, so a bump silently switches photo-AUTO off until the owner approves again. | `packages/jobs/src/index.ts:128`; `packages/jobs/src/room-match-population.ts:29-33`, `:97-103`; `apps/worker/src/room-match/run.ts:222` |
| Rotate controls today: the item toolbar has only **±15°** (`rotateItem(id, ±π/12)`), so 180° takes 12 taps. `setRotation` is the store action. The match sheet has no rotate control. | `apps/web/src/editor/three/PlacedItemMesh.tsx:386-395`; `editor.store.ts:5674-5678` |
| Moving or rotating a kept MATCH item keeps it MATCH (no quota): "moving, rotating, deleting it is free". | `M9-4-P1c-editor-spec.md:161` |

## 2. Measurements (read-only, `keyif_m9`)

**Method.** Read-only SELECTs exported geometry only (dimensions, positions, yaws, floor polygons, proposal ids and deltas, product
dimensions) to the session scratchpad. Python computed the derived numbers. Nothing was written to any DB, and no image, crop,
frame, name or personal field was read.

**Sample.**

- 105 CAPTURE rooms, deduplicated to 33 distinct scans. After dropping synthetic test objects (e.g. `foo.bar`, an unnamed
  `sofa`), **18 real scans** remain. 17 of them belong to one account (the owner), including **5 separate scans of the salon**.
- Counts below are observations: about N physical objects × repeat scans. Physical objects per salon scan (maximum in one scan):
  1 fridge, 1 oven, 1 dishwasher, 1 TV, 1 TV unit, 2 sofas, 2 armchairs, 8 chairs, 9 cabinets, 5 coffee/side tables,
  2 dining tables.
- So "60 storage back@wall" is roughly 9 + 31 physical-object appearances over the 18 scans, **not** 60 independent objects.

### 2.1 Which face of a RoomPlan box touches a wall

A face counts as "at a wall" when it lies within 0.30 m of a floor-polygon edge it faces, with the axis aligned within 10°.

| Category group | back (−Z) at wall | front (+Z) at wall, back free | only a side at wall | no wall |
|---|---|---|---|---|
| storage (cabinet, bookcase, shelf) | 60 | 0 | 1 | 15 |
| kitchen (tall/wall cabinet, sink) | 20 | 0 | 0 | 11 |
| appliances (oven, dishwasher, hob) + fridge | 19 + 11 | 0 | 0 | 0 |
| sofa / corner sofa | 11 | 0 | 0 | 7 |
| tv_unit + television | 6 + 2 | 0 | 0 | 5 |
| bath, entrance, office | 11 | 0 | 1 | 3 |
| chair | 4 | **1** | 2 | 64 |
| table (symmetric, informative only) | 11 | 0 | 9 | 29 |

The back gap is 0 cm at the median for every wall-hugging group, with p90 ≤ 13 cm (sofa 13, fridge and kitchen 8, storage 0).

**Wall-hugging and fronted categories: 140 observations with the back at a wall, 0 with the front at a wall.** The
only front-at-wall case is 1 chair.

### 2.2 Seats against their partner (direction from the seat centre to the partner centre, in the seat's frame)

| Seat → partner | Count | Direction in the seat's frame |
|---|---|---|
| dining chair → dining table (≤ 1.2 m) | 62 | all within ±45° of +Z |
| sofa → coffee table (≤ 1.2 m) | 8 | 0° or −45° (front half) |
| armchair, lounge chair → TV (≤ 4 m) | 12 | all −45° (front half) |
| armchair, lounge chair → coffee table | 14 | ±90° (the table is beside them) |
| sofa → TV (≤ 4 m) | 7 | +90° (L layout) |
| sofa → TV (> 4 m) | 6 | 0° |

No seat has its partner behind it (±180°) in any pairing. **The coffee table is not a reliable facing target for armchairs, and
the TV is not one for every sofa.** Use them only to raise confidence, never to turn.

### 2.3 Width/depth ambiguity

| Category | Box near-square (min/max ≥ 0.85) | Box `w < d` |
|---|---|---|
| appliances | 18 of 19 | — |
| armchair | 15 of 16 | — |
| chair | 35 of 71 | 68 of 71 |
| fridge | 8 of 11 | — |
| table | 19 of 49 | — |
| sofa | 1 of 18 | — |
| storage | 11 of 76 | — |
| tv_unit | 0 of 6 | — |

Even near-square appliances keep their back to the wall (2.1). RoomPlan's yaw follows the front, not the long axis.

### 2.4 Matcher swap against apply (latest p1b.3 run per distinct scan: 54 rooms with runs, 18 distinct scans)

A candidate counts as swapped when `box + sizeDeltaCm` equals the product's `[d, w]` within 1.5 mm, and not its `[w, d]`.

| Population | Swapped / top candidates (CHOOSE + AUTO, `replace`) |
|---|---|
| 18 distinct scans | **56 / 344**: AUTO 40 (front-less 21, fronted 19), CHOOSE 16 (front-less 9, fronted 7) |
| salon (5 distinct scans, one run each) | **35 / 197**: front-less 21 / 81, fronted 14 / 116 |

The per-category counts below are per room (54 rooms, so some scans repeat); the totals above are deduplicated. The local DB
has no `room_match_threshold_configs` rows, so every AUTO here is `autoBasis: 'size'`.

By category:

| Category | Swapped | Note |
|---|---|---|
| `tables.coffee` | 15 / 31 | all AUTO |
| `lighting.chandelier` | 10 / 24 | |
| `appliances.oven` | 5 / 8 | |
| `seating.chair` | 5 / 58 | AUTO |
| `seating.armchair` | 5 / 48 | AUTO |
| `appliances.refrigerator` | 4 / 11 | |
| `seating.lounge_chair` | 3 / 5 | |
| `tables` | 3 / 10 | |
| `office.chair` | 2 / 2 | |
| `decor.plant`, `textiles.rug`, `appliances.dishwasher`, `storage.shelf` | 1 each | |

Size error of the swapped cases, salon:

| | Box ratio (median) | Largest axis error left unrotated (median) | Rotated (median) | Spread |
|---|---|---|---|---|
| front-less | — | 15 cm | 8 cm | coffee tables up to 31 cm, one rug 54 cm |
| fronted | 0.955 (near-square) | 9.5 cm | 7.5 cm | — |

### 2.5 User corrections

The two salon designs with MATCH items hold 56 items (37 + 19), and **all are at exactly the box yaw**. There is no user rotation,
so the DB holds no ground truth on how often a flip is needed (the items may simply not have been reviewed yet).

## 3. Diagnosis (ranked by evidence)

1. **D1, swap dropped (confirmed, about 15-18 % of placements).**
   - Front-less items (coffee tables, rugs, rectangular chandeliers, plants) come in with the footprint turned 90°.
   - Fronted near-square items (fridge, oven, chairs) come in facing correctly, but the size delta the sheet shows is that of the
     sideways orientation, which is never used.
2. **D2, catalogue GLB front not +Z (possible, not measurable here).**
   - Numeric evidence says it is rare: 0 of 34 flagged items were real flips, and 0 flips in about 216 reviewed models.
   - 44 % of bulk models were never screened, the status is not stored in the DB, and SAM 3D models (7 of the 147 distinct
     matched top products) have no front check at all.
3. **D3, detector floor box without facing (structural).**
   - Today this affects mostly front-less classes (plants, rugs), plus one armchair, water dispensers and heaters.
   - It grows as the detector learns more floor furniture.
4. **D4, scan yaw wrong by 180° (not observed).**
   - 1 chair, against 140 back-at-wall observations. A chair facing a wall at a desk is legitimate, so this is not counted as
     an error.
5. **D5, 90° axis swap by RoomPlan on near-square boxes (not observed).**
   - Fronted near-square boxes keep their back to the wall, so this is not seen near walls.
   - It cannot be checked for free-standing armchairs (see 2.2).

## 4. Rule set (S1)

### 4.1 Contract

New pure module `packages/scene-engine/src/matchYaw.ts`, exported from the package index:

```ts
export type MatchTurn = 0 | 90 | 180 | 270;                       // degrees added to the box yaw
export type MatchYawReason =
  | 'WALL_SNAP' | 'USER_POSE' | 'FOOTPRINT_SWAP' | 'FOOTPRINT_DIRECT'
  | 'BACK_TO_WALL' | 'FRONT_TO_WALL' | 'SEAT_FACES_PARTNER' | 'NO_EVIDENCE' | 'NO_FACING';
export interface MatchYaw { rotationY: number; turn: MatchTurn; confidence: 'high' | 'medium' | 'low'; reason: MatchYawReason }
export function resolveMatchYaw(input: {
  box: Pick<CapturedObject, 'width' | 'depth' | 'position' | 'rotationY' | 'source' | 'category'> & { anchor: AnchorType };
  /** The user's own turn of this scan in the design (`capturedEdits.move.dRotationY`), 0 when none. */
  userTurn: number;
  product: { width: number; depth: number; categorySlug?: string; anchor: AnchorType };
  /** wallsOf(effectiveRoom.floorPolygon) plus structureFaces(room.structures) (columns and interior walls, outward normals). */
  walls: readonly WallSegment[];
  /** Other visible, effective captured boxes of the room (partners for seats). */
  neighbours: readonly Pick<CapturedObject, 'id' | 'category' | 'position' | 'width' | 'depth' | 'rotationY'>[];
}): MatchYaw;
```

- No clock, store or network access.
- `rotationY = normalise(box.rotationY + turn·π/180)`, where `box` is already the effective pose (the user move applied, as
  `planMatchApply` does today, `matchPlan.ts:150`).

### 4.2 Classes (from the **product** slug, via `layoutKinds` where possible)

Precedence: **WALL, then FRONTLESS, then SEAT, then FRONTED** (`puf` and `armut-koltuk` are both `seating` and front-less:
front-less wins). The anchor is the **scan's effective anchor** (`effectiveAnchor(object)`), because `buildMatchedItem` places
with the box's anchor (`matchPlacement.ts:60`).

- **WALL.** Anchor `WALL`: return `turn 0`, reason `WALL_SNAP`. `buildPlacedItem` owns wall items and they cannot
  face the wall.
- **FRONTLESS.** Anchor `CEILING`, or product slug in `sehpa, yan-sehpa, yemek-masasi, toplanti-masasi, hali, bitki, puf,
  armut-koltuk, bar-arabasi` (a constant `FRONTLESS_SLUGS` in `matchYaw.ts`; `productKind(...) === 'rug'` counts too).
- **SEAT.** Kinds `seating`, `tuckingSeat` or `solidSeat`.
- **FRONTED.** Every other FLOOR or SURFACE product, which is the conservative default: wallHugging, bed, focal, appliances,
  desks and unknown slugs.

### 4.3 Rules, first match wins

| # | Class | Signal and threshold | Turn | Confidence | Evidence |
|---|---|---|---|---|---|
| R0 | any | `userTurn ≠ 0` (the user turned the scan) | 0 | high, `USER_POSE` | The user's pose is truth. |
| R1 | FRONTLESS | `eD = max(|pw−bw|, |pd−bd|)` and `eS = max(|pd−bw|, |pw−bd|)`. `eS + 0.03 m < eD` gives turn 90, else turn 0. 90 not 270: the footprint is the same, and the choice is deterministic. | 90 / 0 | high, `FOOTPRINT_SWAP` / `FOOTPRINT_DIRECT` | §2.4 D1: 21 of 81 salon front-less placements are swapped; the 3 cm margin keeps near-square ties at 0 (T6). |
| R2 | FRONTED, SEAT | The box's −Z face is within **0.30 m** of a wall it faces, aligned within **10°**. | 0 | high, `BACK_TO_WALL` | §2.1: 140 of 140. |
| R3 | FRONTED, plus SEAT kind `seating` (sofa, armchair) | The +Z face is within 0.30 m of a wall it faces (10°), and **no** wall within 0.30 m of −Z. | 180 | medium, `FRONT_TO_WALL` | 0 observed; a guard for D4/D5. Chairs (`tuckingSeat`, `solidSeat`) are excluded: facing a wall at a desk is legitimate (the one observed case). |
| R4 | SEAT | Nearest partner centre: dining or work table within 1.2 m, coffee table within 1.2 m (sofa only), or TV / TV unit within 4 m (armchair, lounge chair, sofa). Partner in the front half (|angle| ≤ 90° from +Z): turn 0, high. Partner behind: turn 0, low. **Never turned.** | 0 | high / low, `SEAT_FACES_PARTNER` | §2.2: 62 of 62 chairs, 8 of 8 sofas, 12 of 12 armchairs in the front half, 0 behind. |
| R5 | FRONTED, SEAT | Box `source === 'DETECTOR'`, `rotationY === 0`, no wall within 0.30 m + depth/2: the box has no facing. | 0 | low, `NO_FACING` | `normalizeCapture.ts:541`, `:563-565` |
| R6 | FRONTED, SEAT | Otherwise. | 0 | low, `NO_EVIDENCE` | — |

- **Swap for FRONTED and SEAT.** The front decides; the size swap is never applied (R2-R6 ignore `eS`). This is owner question
  Q2: in the salon the fronted swaps are near-square boxes (median ratio 0.955), and turning would gain about 2 cm but put the
  front sideways.
- **Size-AUTO and the swap (rule R7, applied in `autoPicks`, `matchPlan.ts:187-189`).** An AUTO entry with `autoBasis: 'size'`
  whose class is FRONTED or SEAT and whose top candidate is swapped is **not auto-placed**: it stays a CHOOSE row with one tap.
  - The swap is detected with the pure helper `candidateSwapped(box, candidate, productSize)` in `matchYaw.ts`: `box +
    sizeDeltaCm` equals the product's `[d, w]` within 1.5 mm and not its `[w, d]`, the same test as §2.4.
  - The row shows the delta of the orientation that will actually be placed (unswapped), computed by the same helper.
  - `autoPicks` gains a third argument `{ room, products }` (its caller `runAutoApply`, `useMatchProposal.ts:41`, already has `store0.room`; and `store0.products`; a pick whose product is not loaded is skipped by `planMatchApply` anyway, as `noProduct`, `matchPlan.ts:158`).
  - Locally this keeps 19 fronted entries from being placed under a size claim they do not meet.
  - Front-less AUTO swaps (21) are placed and turned by R1, so their claim holds. No version bump: the proposal is read as it is
    today. Owner question Q2.
- **Geometry.** Gaps are measured from the face midpoint along the face normal to the wall segment, and the projection must fall
  within the segment. The same rule and the same `WALL_TIE_TOLERANCE` idea are used as in `nearestMountWall`
  (`wallMount.ts:50-76`), so a corner never flickers. Structure faces count as walls (`structures.ts:87`).
- **Height-independent.** No level or `resolveFloorPlacement` change: the turned yaw then goes through the existing clamp and
  level resolution (`matchPlacement.ts:69-80`).

### 4.4 Callers

| Caller | Change |
|---|---|
| `buildMatchedItem` (`matchPlacement.ts:61`) | Replace `capturedYawToGlbFront(object.rotationY)` with `resolveMatchYaw(...).rotationY`. `planMatchApply` passes `userTurn` from `capturedEditFor(scene, id)?.move?.dRotationY ?? 0`, plus the walls and the effective neighbours it already has. |
| `replaceCaptured` (`editor.store.ts:4355-4358`) | Same call, so manual replace and match agree. |
| `capturedYawToGlbFront` | Stays the identity, as the base of the frame mapping; its comment is updated to name `resolveMatchYaw`. |
| Merged curtain runs (`entry.place`) | Unchanged (WALL). |

**No proposal change and no version bump.**

- The function needs only what the editor already has: the room, the effective boxes and the product dimensions and slug.
- It works on every stored p1b.3 run (54 locally).
- Bumping `p1b.3` would switch any approved photo-AUTO table off until it is approved again (§1.3).

## 5. UI (S2)

1. **"Çevir 180°"** in the placed-item toolbar (`PlacedItemMesh.tsx:385-400`) for FLOOR and SURFACE items:
   `setRotation(id, item.rotationY + π)`, one undo step. The icon is `RefreshCw` or similar. The label (tr/en) is "Çevir 180°" /
   "Turn 180°". It is hidden for WALL items, which already snap to face the room.
2. **Match sheet.** Show a small line "Yönü doğru mu?" with a "Çevir 180°" button on a row that meets all of these:
   - the row state is `placed`;
   - its item resolves to `confidence !== 'high'` (recomputed on render; pure and cheap);
   - the item's yaw still equals the resolved yaw within 1e-6. So the hint goes away once the user flips, turns or accepts.

   A group row (several members) shows the line if any member qualifies, and its button turns exactly the qualifying members, in
   one commit.
   - Not stored anywhere: no schema change.
   - Rotating keeps the item MATCH and free (P1c :161).
   - No new decision state. A flip is a scene edit, like a move.
3. **Copy.** No numeric confidence is shown, in line with the P1c rule of no raw scores.

## 6. Catalogue side (S4, owner: the catalogue window, separate slice)

The front status exists at import but is thrown away. Proposal:

1. **Data.**
   - Add `front_status` (`SCREENED | UNSCREENED | FLAGGED_ACCEPTED | VISUAL_OK | GENERATED_UNCHECKED`) to `catalog_source_models`,
     filled by the importer from the manifest record (`attestations.front.basis`, the `front_unscreened` information flag and
     `frontFlaggedAccepted`), with the same additive migration and backfill pattern the catalogue window already uses.
   - SAM 3D and other generated models get `GENERATED_UNCHECKED`; Blender procedural models get `SCREENED` (front by
     construction).
2. **Correction without editing the GLB.** A-04 never rotates ("no rotation, no inferred yaw"), so a real flip found later gets
   a per-product `front_yaw_offset` (0/90/180/270), applied in the editor where the GLB is mounted, set from the admin panel.
3. **List for the catalogue window (read-only, generated).** The distinct products that p1b.3 runs proposed as top candidates
   with a status other than `SCREENED` or `VISUAL_OK`, so the owner can look at about 30 cards in about 10 minutes. Locally there
   are 147 distinct top products (134 ABO, 7 SAM 3D, 2 fixture, 4 without a source row). How many are unscreened **cannot be
   computed here**, because the status is not in the DB.
4. **Optional use in S1** once the column exists: `UNSCREENED` or `GENERATED_UNCHECKED` lowers a `high` to `medium`, so the
   sheet asks "Yönü doğru mu?". This waits for S4 and is not part of S1.

## 7. Test plan

### 7.1 Unit tests (`packages/scene-engine/src/matchYaw.test.ts`)

Room: the CCW rectangle `[[0,0],[5,0],[5,4],[0,4]]`. Wall 0 runs along z = 0 with its inward normal +z, so yaw 0 means +Z points
into the room from wall 0.

| # | Case | Expected |
|---|---|---|
| T1 | `kanepe` box w 2.00 d 0.90 at (2.5, 0.45), yaw 0 (back face on z = 0) | turn 0, high, BACK_TO_WALL |
| T2 | T1 with yaw π (front face on the wall, back at z 0.90 free) | turn 180, medium, FRONT_TO_WALL; result yaw 0 |
| T3 | `sandalye` 0.45 × 0.52 at (2.5, 0.26), yaw π (facing wall 0, no partner) | turn 0, low, NO_EVIDENCE (chairs are never turned) |
| T4 | `sehpa`: box 1.20 × 0.60 at (2.5, 2.0), yaw 0; product 0.60 × 1.20 | eD 0.60, eS 0: turn 90, FOOTPRINT_SWAP |
| T5 | T4 with product 1.15 × 0.62 | turn 0, FOOTPRINT_DIRECT |
| T6 | `sehpa`: box 0.60 × 0.58, product 0.58 × 0.60 | eD 0.02, eS 0; 0 + 0.03 is not < 0.02: turn 0 |
| T7 | `buzdolabi`: box 0.60 × 0.70 at (4.0, 0.35), yaw 0; product 0.70 × 0.60 | turn 0, high, BACK_TO_WALL (no swap for fronted) |
| T8 | `sandalye` at (2.5, 1.5), yaw 0; dining-table box centre (2.5, 2.2) | turn 0, high, SEAT_FACES_PARTNER |
| T9 | T8 with yaw π | turn 0, low (partner behind, never turned) |
| T10 | `berjer` at (1.0, 2.0), yaw 0; TV unit centre (3.0, 4.0) (45° front-right) | turn 0, high |
| T11 | T2 with `userTurn` 0.3 | turn 0, high, USER_POSE |
| T12 | `su-sebili` DETECTOR box at (2.5, 2.0), yaw 0 | turn 0, low, NO_FACING |
| T13 | `ayna` (WALL) | turn 0, WALL_SNAP |
| T14 | T1 with the back gap at 0.29 m: R2. At 0.31 m: not R2 (falls to R6). With the axis 9° off: R2. 11° off: not R2. | as stated |
| T15 | T2 with an interior-wall structure 0.2 m behind the back face | R2, not R3 (structure faces count) |
| T16 | `avize-sarkit` (CEILING): box 0.90 × 0.30, product 0.30 × 0.90 | turn 90 |
| T17 | Normalisation: box yaw 3.0 with turn 180 gives a result in (−π, π] | |
| T18 | Corner: a cabinet at (0.30, 0.30), w 0.60 d 0.60: back on wall 0 and left (−X) side on the x = 0 wall | R2, turn 0; stable under a 1 mm jitter |
| T19 | R7: an AUTO size entry for `buzdolabi` with box 0.60 × 0.70, product 0.70 × 0.60, delta `{w: 0, d: 0}` | `candidateSwapped` true: not in `autoPicks`; the row delta is `{w: +10, d: −10}` |
| T20 | R7: an AUTO size entry for `sehpa` with the swapped product | still in `autoPicks`, and placed with turn 90 |

### 7.2 Fixture from measured numbers only

`packages/scene-engine/src/__fixtures__/match-yaw-m97.json` is synthetic:

- One rectangular room with boxes **generated** from the §2 tuples: per group the count, the back gap (median and p90), the
  alignment and the facing label.
- Then 62 chairs around 2.2 × 1.2 dining tables with the measured ±45° spread, 8 sofa/coffee pairs, 12 armchair/TV pairs, and
  56 swap cases with the §2.4 per-category counts and box ratios.
- No coordinate or dimension from the owner's home is copied.

Assertions:

- 0 fronted boxes turned.
- All 56 swaps: front-less ones turned 90 when eS + 3 cm < eD; fronted ones untouched.
- The confidence histogram is stable (snapshot).

### 7.3 Web tests

| Test | Checks |
|---|---|
| `matchPlacement.test.ts` | A coffee-table pick with a swapped product produces an item whose footprint matches the box (yaw + π/2). A fridge keeps its yaw. |
| `matchPlan.test.ts` | `userTurn` is taken from `capturedEdits`. |
| `MatchSheet.ui.test.tsx` | A low-confidence placed row shows "Yönü doğru mu?"; its button turns the item by π in one commit; undo restores it. |
| Playwright (`match-review.spec.ts`, free port per P1c :140) | The toolbar's "Çevir 180°" on phone and desktop widths. |

## 8. Acceptance on the owner's salon

Procedure (S3, with a Turkish test artifact per the weekly-limit rule):

1. On the newest salon scan, run "Tümünü yerleştir" (and the AUTO apply) twice: on `main` (baseline) and on the S1 branch.
2. The owner marks every placed FLOOR product "doğru", "180° ters" or "90° yan".
3. The orchestrator records the counts.

Targets, proposed from the evidence:

- **≥ 95 % of placed FLOOR products need no turn.** The measured fronted reliability is 140 of 140 near walls and 100 % for seats; the
  residual risk is the unscreened GLB fronts. In a salon scan of about 25 floor placements, this allows at most 1 wrong item.
- Front-less footprints aligned in **100 %** of cases where eS + 3 cm < eD. The baseline is expected to fail about 21 of 81 here.
- A product marked "180° ters" while its scan box has its back to a wall is logged as a **catalogue** finding (D2) for the S4
  list, not as an S1 failure.

## 9. Slices

| Slice | Content | Owner | Depends |
|---|---|---|---|
| S1 | `matchYaw.ts` and tests (§7.1-7.2); `buildMatchedItem` and `replaceCaptured` use it; R7 in `autoPicks`. No schema, API, worker or version change. | this window (implementation Codex), code and web reviewers | — |
| S2 | "Çevir 180°" toolbar button; match-sheet low-confidence line; i18n tr/en; UI and Playwright tests | this window, web/UX reviewer | S1 (the sheet line), Q3 |
| S3 | Salon acceptance run, before and after, with a test artifact | orchestrator + owner | S1, S2 |
| S4 | `front_status` and `front_yaw_offset` on catalogue rows, importer backfill, admin list of matched unscreened products, editor offset | catalogue window | Q6 |
| S5 (later) | Matcher: `sizeEval(..., allowSwap = !wallType && frontless(category))`, so fronted near-square scores and deltas match what is placed; optionally an additive `candidates[i].turn` (proposal version stays 1, like P2/P3) | matcher worker, bundled with the next planned `MATCHER_VERSION` bump | Q5 |

## 10. Risks

- **Little data.** 18 real scans from one account, and the salon is counted 5 times. Bedrooms and beds were **never scanned**:
  the bed head-to-wall rule (R2/R3 for kind `bed`) is untested on real data.
- **Detector growth.** The detector will learn more fronted floor classes. Those boxes have no facing away from walls (R5), so
  confidence will often be low. Phone-side facing (for example a front-face vote from the GEN photos) is a separate spec: see
  M9-7b.
- **R3 on a real layout.** A sofa or cabinet used as a room divider with its front 25 cm from a wall and its back free is
  physically unlikely. R3 is medium confidence and leaves the one-tap flip available.
- **Deltas.** Fronted near-square swaps keep a size delta of a few cm (median 9.5 cm unrotated in the salon), and until S5 the
  sheet shows the matcher's sideways delta.
- **Unknown product meshes.** `dimsFromGlb` products: the DB dimensions may differ from the GLB bounds, so R1's eD/eS should use
  `geometricSize(product)` (as `buildMatchedItem` does, `matchPlacement.ts:66`), not the declared size.

## 11. Owner questions

1. **Q1. Which items actually came in wrong?** This is the missing ground truth.
   - (a) Name 2-3 from the last salon test (product or category, and 180° or 90°). **Recommended.**
   - (b) Run the S3 review sheet on `main` before S1.
   - (c) Skip and trust the measurements.
2. **Q2. A fronted, near-square product whose size fits better turned sideways (fridge, oven, chair).**
   - (a) Keep the front. A size-AUTO entry that relied on the swap is not auto-placed (R7: one tap, real delta shown).
     **Recommended.**
   - (b) Keep the front and auto-place anyway, with the copy "Ölçüsü yakın bir ürün yerleştirildi".
   - (c) Turn it 90° to fit the size, so the front faces sideways.
3. **Q3. Where "Çevir 180°" appears.**
   - (a) On every floor item's toolbar. **Recommended:** cheap, and useful outside matching.
   - (b) Only on MATCH items.
   - (c) Only on low-confidence MATCH items.
4. **Q4. Low-confidence fronted entries under auto-apply.**
   - (a) Place them anyway and show "Yönü doğru mu?" in the sheet. **Recommended.**
   - (b) Do not auto-apply them; they stay CHOOSE.
5. **Q5. Fixing the matcher's swap scoring (S5).**
   - (a) Bundle it into the next planned matcher version bump. **Recommended:** S1 already fixes what is visible.
   - (b) Bump now to p1b.4; any approved photo-AUTO table must be approved again.
   - (c) Never.
6. **Q6. Catalogue front status (S4).**
   - (a) Store the status plus an admin yaw offset, and have the catalogue window review the matched unscreened list.
     **Recommended.**
   - (b) Store the status only.
   - (c) Nothing until a real flip is reported.
7. **Q7. Acceptance target.**
   - (a) 95 %. **Recommended.**
   - (b) 90 %.
   - (c) 85 %.

## 12. Not verified

- Apple documentation of RoomPlan's object frame. "+Z is the front" is inferred from data (§2.1-2.2), not from a document.
- Pitch and roll: dropped at normalisation and not checked.
- Fronts of the actual catalogue GLBs that were matched (the status is not in the DB, and no GLB was opened). SAM 3D front
  orientation.
- Beds, wardrobes in bedrooms, washers and dryers: too few or no real observations.
- Whether the owner's "180°" impression was a 90° footprint (D1) or a real flip (D2): see Q1.
- The detector `yaw === 0` rows for WALL items include walls whose inward normal really is +z, so the "no facing" count for
  wall items is an upper bound. This does not matter for R5, which applies to FLOOR only.

## Owner answers (2026-11-15, question dialog)

- **Q2 fronted near-square item that fits better sideways:** (a) keep the front; a size-AUTO entry that needed the swap is not auto-placed (R7), it stays a one-tap CHOOSE row with the real size difference.
- **Q3 "Çevir 180°":** (a) on every floor item.
- **Q4 low-confidence fronted entries under auto-apply:** (a) place them and show "Yönü doğru mu?".
- **Q6 catalogue front status:** (a) store the status plus an admin yaw offset; the catalogue window reviews matched unscreened products first (S4, handed to the catalogue window).
- Orchestrator defaults (recommended options, not asked): Q5 (a) the matcher swap-scoring fix rides the next planned version bump; Q7 (a) salon target 95 % of placed floor products need no turn, to be confirmed by the S3 acceptance run. Q1 is answered by the owner's next test round (he has not reported specific wrong items; the 180° concern was the orchestrator's).

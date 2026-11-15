# M9-7a: front direction of matched products ("ön yüz yönü"), spec rev 2

Status: rev 2, architect review applied (`M9-7a-architect-review.md`); ready to implement S1a, S1b, S2. Owner request 2026-11-15.
Base: `main` 320969b5. No code in this document is committed yet.

**Rev 2 changes** (review findings in brackets):

- **R7 placement [B1].** R7 runs after the AUTO products are fetched, as `applyFrontVeto` in `runAutoApply`, not inside
  `autoPicks`.
- **R7 scope [H1].** R7 vetoes only an entry that **needed** the swap: the direct orientation must fail the same bar the worker
  used, the exact bar or the `fits` bar for `autoLoose`.
- **Product size [H2].** The worker's product size is read with `matcherDims` (declared dims unless the GLB bounds disagree by
  more than 5 %), and `candidateOrientation` returns `direct | swapped | unknown`.
- **Front-less turn [H3].** On the match path a front-less item takes the worker's own orientation. The geometric eS/eD test is
  only a fallback, for manual replace and `unknown`.
- **Wall categories [H4].** Wall-type capture keys (`WALL_PREFIXES`) are never front-less, so a CEILING hood or AC box is not
  swapped.
- **Carrier guests [H5].** Carrier guest placement handles quarter turns of the host: crossed scale ratios, and a carry by the
  residual only.
- **Stable inputs [H6].** One `matchYawContext` gives the same inputs at apply and render: raw boxes plus moves, replacement
  ignored. Yaws are compared modulo 2π.
- **Rule order [M1, M2].** R0 (user pose) no longer pre-empts the front-less swap. R5 (no facing) comes before R2-R4 and also
  covers MANUAL marks.
- **Geometry [M3].** The signed wall gap is defined as [−0.10, 0.30] m, together with the projection and alignment tests and the
  frame formulas (§4.0).
- **Group rows [M4].** The group-row flip goes through a new one-commit `turnItems`.
- **Toolbar coverage [M5].** The toolbar button is also on `GroupToolbar` and is hidden for CEILING items.
- **Displayed size [M6].** Sheet sizes, "Sığmayabilir" and the `autoLoose` copy describe the placed orientation (`placedSize`).
- **Partners [M7].** The R4 partners are named capture keys.
- **Product swap [M8].** A product swap in a row keeps the user's turn (`keepTurn`).
- **Slicing [§5 of the review].** S1 is split into S1a (engine) and S1b (web wiring). The tests are extended (T21-T34), T10 is
  corrected, and owner question Q8 (photo-basis R7) is added.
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

- **S1a and S1b:**
  - S1a is a pure scene-engine function that picks one of the four yaws (box yaw + 0/90/180/270°) with a confidence.
  - S1b wires it into apply, manual replace, the AUTO veto R7, carrier guests and the sheet's size numbers.
  - No proposal change and no `MATCHER_VERSION` bump.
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
| Rotate controls today: the item toolbar has **±15°** (`rotateItem(id, ±π/12)`) and a numeric angle input (`RotationAngleInput`, `:395`); modular groups use `GroupToolbar` (`:337-338`). A 180° turn takes 12 taps or typing an angle (rev 2 correction). `setRotation` is the store action. The match sheet has no rotate control. | `apps/web/src/editor/three/PlacedItemMesh.tsx:386-395`; `editor.store.ts:5674-5678` |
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

## 4. Rule set (S1a engine, S1b wiring)

### 4.0 Frame convention (normative)

Taken from `objects.ts:112-118`, `wallMount.ts:40` and `buildPlacedItem.ts:65`, `:93`. Every formula below uses these:

- **Front and local +X.** Front `f = (sin y, cos y)`. Local +X `r = (cos y, −sin y)`. Local +X is the item's **left** when it faces
  +Z, because the frame is Y-up.
- **Face midpoints.** Back face `c − f·d/2`, front face `c + f·d/2`, ±X sides `c ± r·w/2`. The outward normal of the back face is
  `−f`.
- **A wall's facing yaw** is `atan2(n.x, n.z)`, where `n` is the wall's `inwardNormal`. It is never `atan2(n.z, n.x)`.
- **A point in the seat frame.** Let `v = p − c`. Then `lx = v·r` and `lz = v·f`, and the angle from the front is `atan2(lx, lz)`.
- **Angles** are normalised with scene-engine's `normaliseAngle` (`compositions.ts:252`), range (−π, π]. Two yaws are equal when
  `|normaliseAngle(a − b)| < 1e-6`.

Rectangle `[[0,0],[5,0],[5,4],[0,4]]` (CCW):

| Wall | Inward normal | Facing yaw |
|---|---|---|
| wall 0 (z = 0) | (0, 1) | 0 |
| wall 1 (x = 5) | (−1, 0) | −π/2 |
| wall 3 (x = 0) | (1, 0) | +π/2 |

### 4.1 Contract

New pure module `packages/scene-engine/src/matchYaw.ts`, exported from the package index. It has no clock, store or network
access.

```ts
export type MatchTurn = 0 | 90 | 180 | 270;                       // degrees added to the box yaw
export type MatchYawReason =
  | 'WALL_SNAP' | 'USER_POSE' | 'FOOTPRINT_SWAP' | 'FOOTPRINT_DIRECT'
  | 'BACK_TO_WALL' | 'FRONT_TO_WALL' | 'SEAT_FACES_PARTNER' | 'NO_EVIDENCE' | 'NO_FACING';
export type MatchYawClass = 'WALL' | 'FRONTLESS' | 'SEAT' | 'FRONTED';
export type CandidateOrientation = 'direct' | 'swapped' | 'unknown';
export interface MatchYaw { rotationY: number; turn: MatchTurn; confidence: 'high' | 'medium' | 'low'; reason: MatchYawReason; cls: MatchYawClass }

/** A scanned box as the design has it: the raw room box plus the design's `move`, replacement IGNORED (the `boxPose` pattern). */
export interface MatchYawBox {
  id: string; category: string; rawCategory?: string; source?: CapturedObjectSource;
  width: number; depth: number; height: number;
  position: { x: number; z: number }; rotationY: number; anchor: AnchorType;   // anchor = effectiveAnchor(raw box)
}
export interface MatchYawContext {
  box: MatchYawBox;
  /** `capturedEdits.move.dRotationY` of this box, 0 when none. */
  userTurn: number;
  /** wallsOf(effectiveRoom(room, scene).floorPolygon) plus structureFaces(effectiveRoom(room, scene).structures ?? []). */
  walls: readonly WallSegment[];
  /** Every other VISIBLE box of the room, same pose rule as `box`, replaced or not (so the result is stable after a partner is replaced). */
  neighbours: readonly MatchYawBox[];
}
/** The context of one captured id; undefined when the box is not in the room or not visible in the room document. */
export function matchYawContext(room: RoomDocument, scene: SceneDocument, capturedId: string): MatchYawContext | undefined;

type YawProduct = ProductWithBounds & ProductDimsSource;           // EditorProduct satisfies both (matchPlacement.ts already uses both)
export function resolveMatchYaw(ctx: MatchYawContext, product: YawProduct, orientation: CandidateOrientation): MatchYaw;

/** The size the matcher scored: declared, unless the GLB bounds disagree by more than 5 % (port of `boundsAgree`, catalogue.ts:47-50, :122-132). */
export function matcherDims(product: ProductWithBounds): { width: number; height: number; depth: number };
/** Which orientation the worker scored, read back from `box + sizeDeltaCm` against `matcherDims` (1.5 mm). 'unknown': neither or both match. */
export function candidateOrientation(box: { width: number; depth: number }, delta: { w: number; d: number }, product: ProductWithBounds): CandidateOrientation;
/** The product as it will be placed (direct for FRONTED/SEAT, the worker's orientation for FRONTLESS) against the box: cm delta and `fits`. */
export function placedSize(cls: MatchYawClass, orientation: CandidateOrientation, box: { width: number; depth: number; height: number },
  candidate: { sizeDeltaCm: { w: number; d: number; h: number }; fits: boolean }, product: ProductWithBounds): { sizeDeltaCm: { w: number; d: number; h: number }; fits: boolean };
/** R7: true when this AUTO entry needs the swap to pass the bar the worker used and its class keeps the front. */
export function frontVeto(entry: { tier: string; autoBasis?: 'photo' | 'size'; autoLoose?: true }, cls: MatchYawClass, orientation: CandidateOrientation,
  box: { width: number; depth: number; height: number }, product: ProductWithBounds): boolean;

/** Mirrors of worker constants (parity test in apps/worker, §7.1 T27). */
export const MATCH_WALL_PREFIXES: readonly string[];               // = objects.ts WALL_PREFIXES
export const MATCH_FIT_TOL: readonly [number, number, number];     // = score.ts FIT_TOL [0.15, 0.5, 0.15], order [w, h, d]
export const MATCH_FIT_ABS: number;                                // = score.ts FIT_ABS 0.04
export const MATCH_EXACT_MAX_M: number;                            // = SIZE_AUTO_MAX_DELTA_M 0.03
export const MATCH_EXACT_MAX_REL: number;                          // = SIZE_AUTO_MAX_REL 0.05
export const MATCH_BOUNDS_AGREEMENT: number;                       // = catalogue.ts BOUNDS_AGREEMENT 0.05
```

`rotationY = normaliseAngle(box.rotationY + turn·π/180)`. Here `box.rotationY` is the effective yaw (raw + `userTurn`), the same
pose `planMatchApply` uses today (`matchPlan.ts:150`).

**Dimensions.**

- `matcherDims` is used only to read back the worker's decision (`candidateOrientation`, `placedSize`, `frontVeto`).
- `geometricSize(product)` is what is placed (`matchPlacement.ts:68`). It is also the size for the geometric R1 fallback.

**`candidateOrientation` in detail.**

- Let `pw, pd = matcherDims(product)` and `bw' = box.width + delta.w/100`, `bd' = box.depth + delta.d/100`.
- `direct` matches when `|bw' − pw| ≤ 0.0015 && |bd' − pd| ≤ 0.0015`; `swapped` matches when `|bw' − pd| ≤ 0.0015 && |bd' − pw| ≤ 0.0015`.
- Exactly one match decides. Neither or both give `unknown`. Both happens for square products, and neither for a catalogue edit
  since the run.

### 4.2 Classes (from the product slug via `layoutKinds`, and the scan's capture key)

Let `key = toCaptureKey(box.category, undefined, box.rawCategory)` and `wallKey = MATCH_WALL_PREFIXES.some((p) => key.startsWith(p))`.
The classes are tested in this order (puf and armut-koltuk are `seating` but front-less, and front-less wins):

1. **WALL:** `box.anchor === 'WALL'`.
2. **FRONTLESS:** `!wallKey`, and at least one of:
   - `box.anchor === 'CEILING'`;
   - the product slug is in `FRONTLESS_SLUGS = ['sehpa', 'yan-sehpa', 'yemek-masasi', 'toplanti-masasi', 'hali', 'bitki', 'puf',
     'armut-koltuk', 'bar-arabasi']`;
   - `productKind(productDimsOf(product), 'FLOOR') === 'rug'`.

   A CEILING box with a wall key (a range hood or AC seen near the ceiling) is FRONTED: the worker never swaps it, and it has a
   front.
3. **SEAT:** `layoutKinds` includes `seating`, `tuckingSeat` or `solidSeat`.
4. **FRONTED:** everything else (wallHugging, bed, focal, appliances, desks, unknown slugs). This is the conservative default.

### 4.3 Rules (first match wins inside each class)

**Geometry of "a face at a wall".** For a face midpoint `m` with outward normal `u`, the face is at wall segment `s` when all of
these hold:

- the face is aligned with the wall: `u·s.inwardNormal ≤ −cos 10°`;
- the signed gap `g = (m − s.start)·s.inwardNormal` lies in `[−0.10, 0.30]` m. Scan boxes poke into walls by a few cm, which is
  why the gap may be negative;
- the projection `t = (m − s.start)·s.dir` lies in `[−0.05, s.length + 0.05]`.

Structure faces count as walls. Walls behind an L-corner fail the projection test.

| # | Class | Signal | Turn | Confidence, reason |
|---|---|---|---|---|
| RW | WALL | always (`buildPlacedItem` snaps it) | 0 | high, `WALL_SNAP` |
| R1 | FRONTLESS | `orientation === 'swapped'` | 90 | high, `FOOTPRINT_SWAP` |
| | | `orientation === 'direct'` | 0 | high, `FOOTPRINT_DIRECT` |
| | | `unknown`: let `G = geometricSize(product)`, `eD = max(|G.w−bw|, |G.d−bd|)`, `eS = max(|G.d−bw|, |G.w−bd|)`. `eS + 0.03 < eD` gives turn 90 (`FOOTPRINT_SWAP`); otherwise turn 0 (`FOOTPRINT_DIRECT`) | 90 / 0 | high |
| R0 | FRONTED, SEAT | `|userTurn| > 1e-6` | 0 | high, `USER_POSE` |
| R5 | FRONTED, SEAT | `source` is `DETECTOR` or `MANUAL`, `|box.rotationY| ≤ 1e-9`, and every wall segment is farther than `0.30 + depth/2` from the box centre: the box carries no facing | 0 | low, `NO_FACING` |
| R2 | FRONTED, SEAT | back face (`m = c − f·d/2`, `u = −f`) at a wall | 0 | high, `BACK_TO_WALL` |
| R3 | FRONTED, plus SEAT with kind `seating` | front face (`m = c + f·d/2`, `u = f`) at a wall **and** the back face at no wall | 180 | medium, `FRONT_TO_WALL` |
| R4 | SEAT | the nearest partner (below) exists. In the seat frame, `lz ≥ 0` means the partner is in the front half. **Never turned.** | 0 | front half: high; behind: low; `SEAT_FACES_PARTNER` |
| R6 | FRONTED, SEAT | otherwise | 0 | low, `NO_EVIDENCE` |

Notes on the rules:

- **FRONTLESS ignores `userTurn`.** The box yaw already includes it, and the footprint swap is still needed.
- **R1 follows the worker.** On the match path it uses the worker's own orientation, which is chosen per group with a weighted
  relative error (`score.ts:47-70`). This way the placed footprint, the sheet's delta and the AUTO claim agree. The geometric
  test is a fallback only. 90 is used rather than 270 because the footprint is the same and the choice stays deterministic.
- **R4 partners.** Partners are other boxes of the context with an exact capture key (after `toCaptureKey`). The nearest centre
  wins, with ties broken by id:
  - `tuckingSeat`, `solidSeat`: `tables.dining`, `tables` or `office.desk` within 1.2 m;
  - a `seating` product on a `seating.sofa` or `seating.corner_sofa` box: `tables.coffee` within 1.2 m;
  - `seating` (sofa, armchair, lounge chair): `electronics.television` or `storage.tv_unit` within 4 m.

  §2.2 shows the coffee table is not a facing target for armchairs.
- **Fronted swap.** For FRONTED and SEAT the front decides, and the worker's swap is never applied (owner Q2a). The row then
  shows the direct-orientation size (`placedSize`, §4.5).

### 4.4 R7: no size-AUTO when a fronted item fits only sideways (owner Q2a)

- **Where.** In `runAutoApply` (`useMatchProposal.ts`), **after** `store0.addProducts(await fetchProductsBatch(...))` and
  **before** `previewMatchPicks`. `autoPicks` is unchanged: it decides what to fetch, and the products are not in the store
  before that fetch.

  ```ts
  const kept = applyFrontVeto(picks, { room, scene, products: useEditorStore.getState().products });   // matchPlan.ts, pure
  if (kept.length === 0) return 'skipped';                                                              // no claim, invariant kept
  const preview = useEditorStore.getState().previewMatchPicks(kept);  // ... the rest of runAutoApply uses `kept`
  ```

- **`applyFrontVeto`.** For each pick it builds `ctx = matchYawContext(...)`, takes `cand = entry.candidates[0]` and works out
  `cls` and `orientation` (§4.1-4.2). It drops the pick when `frontVeto(entry, cls, orientation, ctx.box, product)` is true. A
  pick whose product or context is missing is kept, and `planMatchApply` skips it as today.
- **Group-wide.** If any AUTO pick with a given `entry.groupId` is vetoed, every pick of that `groupId` is dropped.
  - Otherwise a chair group could split, because each member's box has its own noisy size.
  - `stateOf` marks the whole row `placed` once one member is MATCH (`matchPlan.ts:51-66`). The row's top candidate then shows
    "Şu anki", so the vetoed members could not be placed from the row.
  - Mixed tiers that the worker itself gives inside one group already behave like this today. That is out of scope here.
- **`frontVeto`** is true only when all of these hold:
  - `entry.tier === 'AUTO'` and `entry.autoBasis === 'size'`;
  - `cls` is FRONTED or SEAT;
  - `orientation === 'swapped'`;
  - the **direct** orientation fails the bar the worker used. With `p = matcherDims(product)`, `o = [box.width, box.height,
    box.depth]` and `q = [p.width, p.height, p.depth]`:
    - `autoLoose`: the `fits` bar, `|o_i − q_i| ≤ max(MATCH_FIT_TOL_i·q_i, MATCH_FIT_ABS) + 1e-12` on every axis;
    - no `autoLoose`: the exact bar, `|o_i − q_i| ≤ MATCH_EXACT_MAX_M + 1e-9` and `≤ MATCH_EXACT_MAX_REL·o_i + 1e-9` on every
      axis.

    In `fits` mode an entry without `autoLoose` passed the exact bar, so the exact bar is the conservative reading. The rank-2
    margin does not depend on orientation and is not re-checked.
- **Effect.**
  - The vetoed entry is an open choose row: one tap, or "Tümünü yerleştir".
  - Its "placed by itself" reason is already hidden for an open AUTO row (`MatchSheet.tsx:295`). Its size line shows the direct
    delta (§4.5).
  - The banner's auto count is the placed items (`MatchBanner.tsx:68`), so it matches.
  - The server is unaffected: a later tap is "earned", because the product is a candidate of the entry.
- **Photo basis** is not vetoed in S1. It is not live locally; see owner question Q8.

### 4.5 Callers (S1b)

| Caller | Change |
|---|---|
| `planMatchApply` (`matchPlan.ts:141-184`) | For each pick except merged curtain runs (`entry.place`, WALL): `ctx = matchYawContext(room, ctx.scene, object.id)`, `cand = entry.candidates.find((c) => c.productId === productId)`, `orientation = cand ? candidateOrientation(ctx.box, cand.sizeDeltaCm, product) : 'unknown'`, `yaw = resolveMatchYaw(ctx, product, orientation)`. Then pass `rotationY: yaw.rotationY + (keepTurn?.get(object.id) ?? 0)` to `buildMatchedItem`. The context is built on the **initial** `ctx.scene` for every pick of the batch; neighbours do not depend on replacement anyway. |
| `buildMatchedItem` (`matchPlacement.ts:53-61`) | `options.rotationY?: number`. When it is given, it replaces `capturedYawToGlbFront(object.rotationY)`. Everything after it (clamp, `resolveFloorPlacement`, the non-FLOOR `buildPlacedItem` path) already reads that variable. |
| Product swap in a row (`applyMatchPicks` with `removeItemIds`, `editor.store.ts:4374-4384`; `placeRow`) | Before the old items are removed, compute for each one `residual = normaliseAngle(old.rotationY − resolveMatchYaw(ctxOf(captured), oldProduct, orientationOf(oldCandidate)).rotationY)`, and pass it as `MatchApplyContext.keepTurn: Map<capturedId, number>`. A user flip or turn survives "Seç". The residual is 0 when the old product is not loaded, and also when the old item still sits at the box yaw (`|normaliseAngle(old.rotationY − box.rotationY)| < 1e-6`): items placed before S1b, such as the 56 salon items, must not carry the old sideways error into the new product. The old candidate is `pick.entry.candidates.find((c) => c.productId === old.productId)`, and the item maps to its captured id through `capturedEdits[].replacedByItemId`. |
| `replaceCaptured` (`editor.store.ts:4346-4358`) | `rotationY: resolveMatchYaw(matchYawContext(room, scene, id)!, product, 'unknown').rotationY`. A catalogue pick is not a proposal candidate, so R1 is geometric. |
| `runAutoApply` (`useMatchProposal.ts:41-60`) | R7 as in §4.4. |
| `planCarrierGuest` (`carrierPlacement.ts:138-156`) | Quarter-turn aware: `k = round(normaliseAngle(hostRot − box.rotationY) / (π/2))` and `res = normaliseAngle(hostRot − box.rotationY − k·π/2)`. If `|res| > 1e-6`, set `k = 0` and `res = normaliseAngle(hostRot − box.rotationY)` (today's rigid carry). Odd `k` (`Math.abs(k) % 2 === 1`, since `k` can be −1 in JavaScript) crosses the ratios: `sx = ratio(hostDims.depth, box.width)` and `sz = ratio(hostDims.width, box.depth)`. The carry rotates the world offset by `res` only. A quarter turn of the same footprint keeps a scanned guest where it was seen. |
| `MatchSheet.tsx:372`, `:381` (candidate size and "Sığmayabilir"), `matchCopy.ts:12-13` (`autoLoose` text) | Use `placedSize(cls, orientation, box, c, product)` instead of `c.sizeDeltaCm` and `c.fits`. FRONTLESS and `direct` candidates return the worker's numbers unchanged. |
| `capturedYawToGlbFront` | Stays the identity, as the base of the frame mapping. Its comment names `resolveMatchYaw`. |
| `buildPlacedItem.ts:43-44` comment | Points at `matchYaw.ts`, and the open-question wording is removed. |

**No proposal change and no version bump.**

- The function needs only what the editor already has: the room, the scene, the product with its bounds and slug (both returned
  by `editorBatch`, `products.service.ts:360`), and the proposal candidate.
- It works on every stored p1b.3 run.
- A bump would switch an approved photo-AUTO table off (§1.3).

## 5. UI (S2)

1. **"Çevir 180°" button.**
   - **Where.** In `SelectionToolbar` (`PlacedItemMesh.tsx:385-396`), directly after the angle input, inside the same
     `item.anchor !== 'WALL' && !locked` block, and **additionally** `item.anchor !== 'CEILING'`. The owner said floor items,
     and a ceiling item's 180° is not visible. FLOOR and SURFACE items get it.
   - **What it does.** `rotateItem(item.id, Math.PI)`: one `setRotation`, so one `commit` and one undo step. It inherits the
     composition branch, the run lock, SURFACE support and guest carry.
   - **Modular groups.** `GroupToolbar` gets the same button with `rotateCompositionBy(Math.PI)`, under the same gates as its
     ±15° buttons.
   - **Look and labels.** Icon `RefreshCw` (lucide). Key `editor.turn180`: tr "Çevir 180°", en "Turn 180°". The key is used as
     the button's `label` (aria) and title, like `editor.rotateLeft`.
   - **Phone width.** At 360 px the toolbar must not overflow: the Playwright check (§7.3) asserts the toolbar's bounding box
     stays inside the viewport. If it does not fit, the angle input is the element that collapses (S2 decides with the web
     reviewer).
2. **Match sheet hint.** "Yönü doğru mu?" with a "Çevir 180°" button, on a row where all of these hold:
   - the row state is `placed`;
   - for at least one member: its item still exists, the item's anchor is FLOOR or SURFACE, and the member qualifies. A member
     qualifies when `y = resolveMatchYaw(matchYawContext(room, scene, capturedId), product, orientationOf(candidate))` has
     `y.confidence !== 'high'` and the item's yaw still equals `y.rotationY` (§4.0 equality).

   The hint goes away once the user flips, turns or accepts the row (`reviewed`). It is recomputed on render; it is pure and
   cheap, and the inputs are the same as at apply (§4.1, raw boxes with moves applied, replacement ignored).

   - **The button** calls a new store action `turnItems(ids, Math.PI)` with exactly the qualifying members' item ids:
     - it runs the same steps as `setRotation` for each id, in order, on a working scene: run lock, composition branch, SURFACE
       support, hanging drop and `carryAndRelevel`;
     - it then does **one** `commit`, so one undo step restores every member;
     - it is all or nothing: if any member is refused, nothing changes and that member's notice is shown.
   - **Copy.** Keys `editor.match.facingQuestion` (tr "Yönü doğru mu?", en "Facing the right way?") and `editor.match.turn180`
     (tr "Çevir 180°", en "Turn 180°"). The button's aria label is `named('editor.match.turn180')`, the row's existing pattern.
   - **Nothing is stored:** no schema change and no new decision state. A flip is a scene edit, like a move, and keeps the item
     MATCH and free (P1c :161; `assertMatchBacking` does not read rotation).
3. **Copy rule.** No numeric confidence is shown, in line with the P1c rule of no raw scores.
4. **Embedded phone editor.** The phone's WebView renders the same toolbar and sheet components. The Playwright run covers 360 px
   and desktop. One phone manual check is in S3.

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
| T4 | `sehpa`: box 1.20 × 0.60 at (2.5, 2.0), yaw 0; product 0.60 × 1.20; orientation `unknown` (geometric fallback) | eD 0.60, eS 0: turn 90, FOOTPRINT_SWAP |
| T5 | T4 with product 1.15 × 0.62 | turn 0, FOOTPRINT_DIRECT |
| T6 | `sehpa`: box 0.60 × 0.58, product 0.58 × 0.60 | eD 0.02, eS 0; 0 + 0.03 is not < 0.02: turn 0 |
| T7 | `buzdolabi`: box 0.60 × 0.70 at (4.0, 0.35), yaw 0; product 0.70 × 0.60 | turn 0, high, BACK_TO_WALL (no swap for fronted) |
| T8 | `sandalye` at (2.5, 1.5), yaw 0; dining-table box centre (2.5, 2.2) | turn 0, high, SEAT_FACES_PARTNER |
| T9 | T8 with yaw π | turn 0, low (partner behind, never turned) |
| T10 | `berjer` at (1.0, 2.0), yaw 0; TV unit (`storage.tv_unit`) centre (3.0, 3.75): v = (2, 1.75), lx 2, lz 1.75 (front half, on the seat's left) | turn 0, high, SEAT_FACES_PARTNER |
| T11 | T2 with `userTurn` 0.3 | turn 0, high, USER_POSE |
| T12 | `su-sebili` DETECTOR box at (2.5, 2.0), yaw 0 | turn 0, low, NO_FACING |
| T13 | `ayna` (WALL) | turn 0, WALL_SNAP |
| T14 | T1 with the back gap at 0.29 m: R2. At 0.31 m: not R2 (falls to R6). With the axis 9° off: R2. 11° off: not R2. | as stated |
| T15 | T2 with an interior-wall structure 0.2 m behind the back face | R2, not R3 (structure faces count) |
| T16 | `avize-sarkit` (CEILING, key `lighting.chandelier`): box 0.90 × 0.30, product 0.30 × 0.90, orientation `swapped` | turn 90, FOOTPRINT_SWAP |
| T17 | Normalisation: box yaw 3.0 with turn 180 gives a result in (−π, π] | |
| T18 | Corner: a cabinet at (0.30, 0.30), w 0.60 d 0.60: back on wall 0 and left (−X) side on the x = 0 wall | R2, turn 0; stable under a 1 mm jitter |
| T19 | R7: AUTO size entry (no `autoLoose`) for `buzdolabi`, box 0.60 × 0.70, product 0.70 × 0.60 (bounds agree), delta `{w: 0, d: 0, h: 0}` | `candidateOrientation` = swapped; the direct delta is 10 cm > 3 cm, so `frontVeto` is true; `placedSize` gives `{w: +10, d: −10}` |
| T20 | R7: the same entry for `sehpa` (FRONTLESS) | `frontVeto` false; `resolveMatchYaw` gives turn 90 |
| T21 | R7 near-square: `buzdolabi` box 0.60 × 0.62, product 0.62 × 0.60, delta 0 | swapped; the direct delta is 2 cm ≤ min(3 cm, 5 % of 0.60) = 3 cm: `frontVeto` **false**, placed direct, turn 0 |
| T22 | R7 `autoLoose`: box 0.60 × 0.70, product 0.70 × 0.60 | direct d: 0.10 > max(0.15 × 0.60, 0.04) = 0.09: veto true. Box 0.60 × 0.66, product 0.66 × 0.60: 0.06 ≤ 0.099 and ≤ 0.09: veto false |
| T23 | R7 photo basis (`autoBasis: 'photo'`) for a swapped fridge | veto false (S1 scope, Q8) |
| T24 | `matcherDims`: declared 0.60 × 0.70, bounds 0.61 × 0.69 | declared. Bounds 0.50 × 0.70 (17 % off): the bounds. Bounds absent: declared |
| T25 | `candidateOrientation`: delta that matches neither orientation (2 cm off) | `unknown`. Square product 0.60 × 0.60: `unknown` |
| T26 | H4: `appliances.range_hood` box anchored CEILING, product swapped against the box | class FRONTED, never turned 90 |
| T27 | Parity (in `apps/worker`, which imports both): `MATCH_WALL_PREFIXES`, `MATCH_FIT_TOL`, `MATCH_FIT_ABS`, `MATCH_EXACT_MAX_M`, `MATCH_EXACT_MAX_REL` and `MATCH_BOUNDS_AGREEMENT` equal the worker's `WALL_PREFIXES`, `FIT_TOL`, `FIT_ABS`, `SIZE_AUTO_MAX_DELTA_M`, `SIZE_AUTO_MAX_REL` and `BOUNDS_AGREEMENT` | equal |
| T28 | M1: `sehpa` box with `userTurn` 0.2, orientation swapped | turn 90 (R0 does not apply to FRONTLESS) |
| T29 | M2: `sandalye` DETECTOR box, yaw 0, at (2.5, 2.0), dining table at (2.5, 1.4) (behind) or (2.5, 2.6) (front) | low, `NO_FACING` both times (R5 before R4) |
| T30 | Wall 1 (E3): `buzdolabi` 0.60 × 0.70 at (4.65, 2.0), yaw −π/2 | R2, turn 0. The same box at yaw +π/2 (front on the wall, back at x 4.30 free) gives R3, turn 180, result yaw −π/2 |
| T31 | Signed gap: T1 with the box poking 0.08 m into wall 0 (centre z 0.37) | R2. At 0.12 m into the wall: not R2 |
| T32 | L-room (concave): a cabinet back 0.2 m from the extension of a wall segment, projected outside the segment by more than 0.05 m | not R2 |
| T33 | H6 stability: chair with a dining table partner; the table box replaced by a MATCH item in the scene | same `MatchYaw` before and after (raw boxes, replacement ignored) |
| T34 | Equality: item yaw −π against resolved π | equal (§4.0) |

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
| `matchPlacement.test.ts` | `options.rotationY` is used for the clamp, `resolveFloorPlacement` and the item. A 90° turn in a room with a raised area resolves the level with the turned footprint. |
| `matchPlan.test.ts` | A coffee-table pick whose candidate delta says swapped produces an item at yaw + π/2 whose footprint matches the box. A swapped fridge keeps the box yaw. `userTurn` comes from `capturedEdits`. `keepTurn`: a row swap of an item the user flipped by π keeps the flip. `applyFrontVeto`: T19, T21, T22 at the pick level; a pick whose product is missing is kept. Group: two chairs of one `groupId`, box depths 0.62 and 0.64, product swapped against them, with the 3 cm / 5 % bar → one fails the direct bar, so **both** picks are dropped. `keepTurn` is 0 for a legacy item at the box yaw. |
| `useMatchProposal.test.ts` | `runAutoApply`: the veto runs after `fetchProductsBatch`. All picks vetoed gives `'skipped'` and **no** `claimMatchApply` call. A mixed list claims once and places only the kept picks. |
| `carrierPlacement.test.ts` | H5. Host coffee table: box 1.20 × 0.60 at (2.5, 2.0), yaw 0, product 0.60 × 1.20 at yaw π/2, guest local (0.4, 0): the guest lands at (2.9, 2.0); today's code gives (2.5, 1.8). Sofa flipped by π, guest local (0.8, 0): stays at (3.3, 2.0) and is not mirrored to (1.7, 2.0). A host at box yaw − π/2 (k = −1) also crosses the ratios. A host at a free user yaw (0.3 rad) keeps today's rigid carry. |
| `MatchSheet.ui.test.tsx` | A placed row with a low-confidence member shows "Yönü doğru mu?"; its button turns exactly the qualifying members in one commit; one undo restores all of them. The hint is gone after the flip and after "Tamam". The hint does not appear for a front-less row or after the partner table is replaced (T33). A swapped fridge candidate shows the direct delta (`+10` / `−10` → "10 cm büyük"), and "Sığmayabilir" follows `placedSize.fits`. |
| `PlacedItemMesh` toolbar test | "Çevir 180°" is present for FLOOR and SURFACE items, absent for WALL, CEILING and run-locked items, and present on `GroupToolbar`. One click gives one undo entry and yaw + π. |
| i18n | `editor.turn180`, `editor.match.facingQuestion` and `editor.match.turn180` are in both `tr.json` and `en.json`, and pass the existing key-parity check. |
| Playwright (`match-review.spec.ts`, free port per P1c :140) | At 360 × 800 and at desktop width: "Çevir 180°" turns the selected item, the toolbar's bounding box stays inside the viewport, and the sheet hint button works. |

## 8. Acceptance on the owner's salon

Procedure (S3, with a Turkish test artifact per the weekly-limit rule):

1. On the newest salon scan, run "Tümünü yerleştir" (and the AUTO apply) twice: on `main` (baseline) and on the S1b branch. One check is done in the phone's embedded editor (toolbar button and sheet hint).
2. The owner marks every placed FLOOR product "doğru", "180° ters" or "90° yan".
3. The orchestrator records the counts.

Targets, proposed from the evidence:

- **≥ 95 % of placed FLOOR products need no turn.** The measured fronted reliability is 140 of 140 near walls and 100 % for seats; the
  residual risk is the unscreened GLB fronts. In a salon scan of about 25 floor placements, this allows at most 1 wrong item.
- Front-less footprints aligned in **100 %** of the cases where the worker scored them swapped. The baseline is expected to fail about 21 of 81 here.
- A product marked "180° ters" while its scan box has its back to a wall is logged as a **catalogue** finding (D2) for the S4
  list, not as an S1 failure.

## 9. Slices

| Slice | Content | Owner | Depends |
|---|---|---|---|
| S1a | `packages/scene-engine/src/matchYaw.ts`, everything in §4.0-4.4 that is pure: `matchYawContext`, `resolveMatchYaw`, `matcherDims`, `candidateOrientation`, `placedSize`, `frontVeto` and the mirrored constants; index exports; `matchYaw.test.ts` (T1-T34 except the web ones); the §7.2 fixture; the worker parity test T27. It imports the worker's existing exports: `WALL_PREFIXES`, `FIT_TOL`, `FIT_ABS`, `SIZE_AUTO_MAX_*` and `BOUNDS_AGREEMENT` (all `export const` today). No web, schema, API or worker-logic change. | this window (implementation agent), code reviewer | — |
| S1b | Web wiring of §4.5: `planMatchApply` and `buildMatchedItem` (`options.rotationY`), `keepTurn` for row swaps, `replaceCaptured`, `applyFrontVeto` in `matchPlan.ts`, called from `runAutoApply`, the quarter-turn carrier fix, `placedSize` in `MatchSheet` and `matchCopy`, and the two comments; the web tests of §7.3 except the UI and Playwright rows. | this window, code and web reviewers | S1a |
| S2 | "Çevir 180°" in `SelectionToolbar` and `GroupToolbar`; store action `turnItems`; the sheet hint; i18n tr/en; UI, toolbar and Playwright tests (§5, §7.3) | this window, web/UX reviewer | S1a (hint), S1b (stable inputs) |
| S3 | Salon acceptance run, before and after, with a test artifact | orchestrator + owner | S1b, S2 |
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
- **Deltas.**
  - Fronted near-square swaps keep a size delta of a few cm (median 9.5 cm unrotated in the salon).
  - Since rev 2 the sheet shows the delta of the placed (direct) orientation, recomputed client-side.
  - The matcher's **score** still rewards the sideways fit until S5, so a fronted candidate can rank slightly higher than it
    deserves.
- **Product sizes.** The worker's decision is read back with `matcherDims` (its own rule). What is placed uses `geometricSize`.
  A catalogue edit after the run makes `candidateOrientation` return `unknown`, which falls back safely to the geometric R1 for
  FRONTLESS and to no veto for FRONTED.
- **Mirrored constants.** `matchYaw.ts` copies six worker constants. The T27 parity test fails the build when either side
  changes alone.
- **Carrier quarter-turn rule.** A user who turns a carrier by exactly 90° and then places a chip guest gets the scanned
  position, not a rigidly rotated one. This is accepted: the scanned position is ground truth, and the support clamp still
  applies.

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
8. **Q8 (rev 2, optional, not blocking).** Should R7 also cover **photo-basis** AUTO (an approved per-family table)? It uses the
   same "needed the swap" test, with the `fits` bar.
   - (a) Yes, when photo AUTO goes live. **Recommended.**
   - (b) No, the photo score is trusted as it is.

   Not live locally (no `room_match_threshold_configs` rows), so S1 ships size-basis only, as decided.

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

## Review fixes (second round, 2026-11-15)

- **Axis mask (composition with M9-7b).** The proposal entry carries `axisMask: [w, h, d]` when a detector box's axis was not measured. `candidateOrientation`, `placedSize`, `frontVeto` and `resolveMatchYaw` honour it: unmeasured axes are not compared; a FRONTED/SEAT box with an unmeasured width or depth is never vetoed (no swap evidence); R2/R3 do not fire on a default depth (so R3's 180 degree turn never comes from a guessed depth: low confidence, "Yönü doğru mu?"); the geometric R1 fallback ignores an unmeasured axis. Manual replace infers the mask from the box (`capturedAxisMask`). R5 ("no facing") is a named seam (`boxCarriesNoFacing`), still inferred from `rotationY == 0`; TODO(7b S2) read `captureQuality.facing`.
- **S5 shipped in matcher p1b.4** (owner Q5 (a)): the matcher swaps w/d only for a front-less product (`matchFrontless`, one predicate for the worker and for `matchYawClass`). A fronted product is scored the way it is placed. The web keeps `placedSize` for stored p1b.3 runs.
- **C1.** `keepTurns` treats an old item at the box yaw as legacy unless the resolver's own turn for that product was 180 (R3): then it is the user's flip-back and survives the swap. A 90 degree front-less turn at the box yaw stays legacy (indistinguishable from a pre-M9-7a item). A pre-M9-7a item at the box yaw where R3 would have flipped is therefore read as a flip-back and keeps its on-screen facing (accepted: a rare, medium-confidence case, one tap to undo).
- **C2.** The numeric angle field is a floating badge above the toolbar below `md` (left of the deselect badge), a slot in the row from `md` up. Measured with Playwright (Pixel 7 profile, mocked API, in-flow children): plain product, 1 row at 360, 393, 402, 412 and 430 px (it was 2 rows at 360/393 and 1 row at 402-430 before the turn button, 2 rows at 393-430 with it); widest product (variants and a mount switch), 2 rows at every width (also 2 before the turn button). Asserted in `match-review.spec.ts`. The modular `GroupToolbar` has no angle field and was not re-measured.
- **C3.** An AUTO row says "Ölçüye göre yerleştirildi" only when the automatic apply placed its item (`auto.itemIds`, kept for the session); without that memory (after a reload) the front veto decides, so a vetoed row later placed by a tap or "Tümünü yerleştir" is "Onay bekliyor". After a reload a tap-placed, non-vetoed AUTO row is still described as auto-placed (nothing stored tells them apart).
- **C5.** `matchYawContexts(room, scene)` builds the effective room, walls and every pose once; the sheet, `planMatchApply`, `applyFrontVeto`, `keepTurns` and `facingQuestionItemIds` use one batch.
- **C6 (decision kept).** A manual catalogue replace applies R1/R3 whatever the match flag says. When R3 flips the item (medium confidence), the existing placement notice says so: "Ürün duvara dönük taranmış; ters çevrildi. Geri almak için Çevir 180°." (en: "The scan had this item facing the wall, so it was turned around. Use Turn 180° to undo.").

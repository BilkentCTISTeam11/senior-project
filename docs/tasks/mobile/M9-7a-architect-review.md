# M9-7a front direction spec: independent architect review (of rev 1)

Date 2026-11-15. Reviewer: architect sub-agent (Claude). Reviewed: `docs/tasks/mobile/M9-7a-front-direction-spec.md` rev 1 together
with the owner answers. Base: `docs/m9-7-placement-specs` @ 5c3ba9e0 (code = `main` 320969b5). Read-only: no code, DB or server was touched.

**Verdict on rev 1: not ready.** It has one BLOCK and six HIGHs. The diagnosis (D1 swap dropped), the frame convention and the
rule idea are sound. The BLOCK and the HIGHs are about where and how the rules plug into the existing code. All of them are
fixed in rev 2, and **rev 2 is ready to implement** as S1a, S1b and S2.

## 1. Facts verified

| Spec claim | Result |
|---|---|
| `sizeEval` swaps for every non-wall category; `Components.swapped` is not in the proposal (`score.ts:46-70`, `:182`, `:237`, `:281`; `proposal.ts:26-37`, `:84-95`) | Correct. Production ranks `raw` (`engine.ts:104`), so `swapped = swappedRaw`, and `sizeDeltaCm` comes from `ev.rawP` (`memberSize`, `score.ts:80-85`). |
| Apply places at the box yaw (`matchPlacement.ts:61`); manual replace does too (`editor.store.ts:4346-4358`) | Correct. |
| `capturedYawToGlbFront` is the identity (`proxyPicker.ts:30-33`) | Correct. |
| Wall snap faces into the room (`buildPlacedItem.ts:46-93`) | Correct: `rotationY = atan2(n.x, n.z)` (`:65`, `:93`). |
| `assertMatchBacking` ignores rotation | Correct (`designs.service.ts:960-1047`). It checks the id, origin, product, anchor, the replacement link and the run candidates. A turn, a flip, or an R7 veto followed by a user tap all stay earned or kept. |
| Rotate controls: only ±15°, so 180° takes 12 taps | Partly wrong. `SelectionToolbar` also has a numeric `RotationAngleInput` (`PlacedItemMesh.tsx:395`). Modular groups use `GroupToolbar` (`:337-338`). |
| `setRotation` is the store action | Correct (`editor.store.ts:5678-5725`). It also handles run lock (`RUN_LOCKED`), the composition branch, SURFACE support, hanging drop and `carryAndRelevel` (guests carried), all in one `commit`. |
| `autoPicks` caller "already has `store0.products`" (§4.3) | **Wrong in effect**: see B1. |
| Detector `rotationY = 0` away from walls (`normalizeCapture.ts:541-565`) | Correct. Source literal `'DETECTOR'` (`scene-schema/src/index.ts:168`). Manual marks (`'MANUAL'`) also get yaw 0 and are not covered by R5. |
| `structureFaces` normals point out of the structure into the room | Correct (`structures.ts:99-105`, `inwardNormal: [dir.z, −dir.x]` on CCW corners). |
| `categorySlug` reaches the editor | Correct: `editorBatch` → `toEditorProduct` sets `categorySlug` (`products.service.ts:360`, `:438`), and `EditorProduct.categorySlug?` (`editor.api.ts:65`). |
| size-auto file path `apps/worker/src/room-match/size-auto.ts` | The rule lives in `core/size-auto.ts`. `size-auto.test.ts` is one level up. |

## 2. Worked examples (code conventions)

The convention, from `objects.ts:112-118`, `wallMount.ts:40` and `buildPlacedItem.ts:65`, `:93`:

- front `f = (sin y, cos y)` and local +X `r = (cos y, −sin y)`;
- back-face midpoint `c − f·d/2`, front-face midpoint `c + f·d/2`;
- a wall's facing yaw is `atan2(n.x, n.z)`.

Room `[[0,0],[5,0],[5,4],[0,4]]` (CCW). Wall 0 has n (0,1) and yaw 0. Wall 1 (x = 5) has n (−1,0) and yaw −π/2. Wall 3 (x = 0)
has n (1,0) and yaw +π/2.

| # | Case | Derivation | Rule result | Correct? |
|---|---|---|---|---|
| E1 (T1) | sofa 2.00×0.90 at (2.5, 0.45), yaw 0 | f = (0,1); back midpoint (2.5, 0) lies on wall 0; the face normal −f = (0,−1) is anti-parallel to n | R2, turn 0 | yes |
| E2 (T2) | same, yaw π | f = (0,−1); front midpoint (2.5, 0.45−0.45) = (2.5, 0) lies on wall 0; back midpoint (2.5, 0.90) is 3.10 m from wall 2 | R3, turn 180, yaw normalised 2π → 0 | yes |
| E3 | fridge 0.60×0.70 against wall 1: centre (4.65, 2.0), yaw −π/2 | f = (−1, 0), pointing into the room; back midpoint (4.65+0.35, 2.0) = (5, 2) lies on wall 1 | R2, turn 0 | yes. With the wrong `atan2(n.z, n.x)` the wall yaw would be π, and R2 would read a back gap of 0.35 at the side, so the case would fail. Rev 2 writes the formula out. |
| E4 (T4) | coffee-table box 1.20×0.60, yaw 0; product 0.60×1.20 | eD = max(0.60, 0.60) = 0.60 and eS = 0. Turn 90: product local X (0.60) lies along `r = (0,−1)` (world z), and depth 1.20 lies along `f = (1,0)` (world x), the box's 1.20 axis | turn 90 | yes |
| E5 (T8/T9) | chair at (2.5, 1.5), table centre (2.5, 2.2) | v = (0, 0.7). In the seat frame `lz = v·f`: 0.7 at yaw 0 (front), −0.7 at yaw π (behind) | high / low | yes |
| E6 (T10) | armchair at (1, 2), yaw 0, TV unit (3, 4) | v = (2, 2), lx = v·r = 2, lz = 2, angle 45° | front half, high | Rule yes, but the fixture puts the TV unit centre on the wall line z = 4. Use (3, 3.75). The +X side is the seat's *left* (Y-up, facing +Z), so "front-right" is wrong wording. |
| E7 (T3) | chair 0.45×0.52 at (2.5, 0.26), yaw π | front on wall 0; back midpoint (2.5, 0.52) is 3.48 m from wall 2; chairs are excluded from R3; no partner | R6, low | yes |

## 3. Findings

### BLOCK

**B1. R7 inside `autoPicks` cannot see product dimensions.** `useMatchProposal.ts:41-46`.

- `runAutoApply` calls `autoPicks(proposal)` first.
- Only then does it fetch the products of those picks (`fetchProductsBatch(picks…)`, `addProducts`).
- R7 needs the product's declared w/d to know whether the top candidate was swapped. In `autoPicks`, the AUTO products are
  normally **not loaded yet**.
- The result is that R7 either never fires ("unknown, keep") or vetoes everything ("unknown, drop").
- The spec's justification ("a pick whose product is not loaded is skipped by `planMatchApply` anyway", §4.3) holds for
  `noProduct` only *after* the fetch.

**Fix (rev 2):**

- Leave `autoPicks` unchanged (it still decides what to fetch).
- Add a pure `applyFrontVeto(picks, ctx)` in `matchPlan.ts`, called in `runAutoApply` after `addProducts` and before
  `previewMatchPicks`.
- If every pick is vetoed, return `'skipped'` without a claim. This keeps the "never claim unless something is placed"
  invariant (`useMatchProposal.ts:34`).

### HIGH

**H1. R7 vetoes more than the owner decided.**

- The owner said: "a size-AUTO entry **that needed** the swap is not auto-placed". Rev 1 vetoes every swapped fronted AUTO.
- With near-square boxes (median ratio 0.955) the direct orientation often passes the same bar. Example: box 0.60×0.62, product
  0.62×0.60; the direct delta is 2 cm, inside the exact bar of 3 cm / 5 %.
- The client can tell which bar the worker used (`proposal.ts:209-221`):
  - no `autoLoose`: the exact bar, `passesSizeAuto` (`core/size-auto.ts`: 0.03 m and 5 % per axis);
  - `autoLoose: true` (mode `fits`): `fits` (`score.ts:16-19`, `:39`: `FIT_TOL` 15 % w/d, 50 % h, `FIT_ABS` 4 cm).
- **Fix:**
  - Veto only when the direct orientation fails that bar.
  - Mirror the constants in `scene-engine/src/matchYaw.ts`, with a worker test that asserts equality with the worker's exports.
- The rank-2 margin does not depend on orientation, so it is not re-checked.
- An exact-bar entry in `fits` mode whose direct delta passes `fits` but fails the exact bar is vetoed. This is conservative,
  and it is accepted because the client cannot see the mode.

**H2. The swap test uses the wrong product size.**

- The worker scores **declared** dims unless the GLB bounds disagree by more than 5 %; in that case it uses the bounds
  (`dimsFromGlb`, `catalogue.ts:122-132`).
- The editor's `geometricSize` prefers the bounds whenever they exist (`geometricSize.ts:14-24`).
- So "box + delta = product [d, w] within 1.5 mm" fails in both directions on the editor's bounds:
  - for in-agreement products, the bounds can be up to 5 % off the declared dims;
  - for `dimsFromGlb` products, the declared dims are wrong.
- Rev 1 §10 tells R1 to use `geometricSize`, which contradicts §4.3.
- **Fix:** add `matcherDims(product)` in `matchYaw.ts`, a port of `boundsAgree`:
  - use the declared dims when the bounds agree within 5 % or are absent;
  - otherwise use the bounds.
- `candidateOrientation(...)` returns `'direct' | 'swapped' | 'unknown'`:
  - `unknown` when neither orientation matches within 1.5 mm, or when both do (square products);
  - `unknown` also covers a catalogue edit since the run, and a null fallback asset (`editor.api.ts:96`).
- R7 vetoes only on `'swapped'`.
- The placed footprint still uses `geometricSize`, unchanged (`matchPlacement.ts:68`).

**H3. R1 does not use the worker's metric, so placement and the sheet can disagree.**

- The worker's choice is a weighted **relative** error. It is chosen **once per group** over all members (`sizeEval`,
  `score.ts:47-70`) and cannot be reproduced from max-abs per box.
- Rev 1's R1 uses max **absolute** error plus a 3 cm margin, per box. Near ties follow the worker's swap and R1's direct:
  - the footprint is up to about 6 cm off the box while the AUTO claim said within 3 cm;
  - members of one group can split orientation;
  - the sheet's delta (the worker's) does not describe the placed item.
- **Fix:** on the match path, a FRONTLESS item takes the orientation from `candidateOrientation`, which is the worker's own
  decision (`swapped` gives turn 90, `direct` gives turn 0).
- The geometric R1 (eS + 3 cm < eD, on `geometricSize`) remains only:
  - for `unknown`;
  - for manual `replaceCaptured`, where the product is not a proposal candidate.

**H4. R1 must not swap what the worker never swaps.**

- Rev 1 makes every CEILING box FRONTLESS.
- The worker never swaps `WALL_PREFIXES` (`objects.ts:11`, `:94`) whatever the anchor. Examples: `appliances.range_hood` and
  `climate.air_conditioner` (detector CEILING marks that may also be WALL, `normalizeCapture.ts:542-543`), and curtains.
- **Fix:** the FRONTLESS rule R1 applies only when the scan's normalised capture key (`toCaptureKey(category, undefined,
  rawCategory)`) does not start with a `WALL_PREFIXES` entry.
- `WALL_PREFIXES` moves to (or is mirrored in) `scene-engine` with a parity test.
- Such a box gets turn 0, `NO_EVIDENCE`.

**H5. Surface guests land wrong on a turned carrier.** `carrierPlacement.ts:142-156`.

- A chip guest is mapped from the scanned box: scale `sx = host.width / box.width` and `sz = host.depth / box.depth`. It is
  then carried rigidly by `hostRotation − box.rotationY`.
- After an R1 turn of 90°, both steps go wrong:
  - the ratios are crossed: box 1.20×0.60, product 0.60×1.20 gives sx 0.5 and sz 2, so offsets are squashed and stretched;
  - the offset is rotated by 90° about the host.
- After an R3 or user 180° flip, a cushion seen at the left end is mirrored to the right end.
- Coffee tables are both the most-swapped category (15 of 31) and the main P3 carrier.
- **Fix:**
  - `planCarrierGuest` takes the quarter turn `k = round((hostRot − boxRot) / (π/2)) mod 4` when the residual is ≤ 1e-6, else 0.
  - Odd `k` crosses the ratios (`sx = host.depth / box.width`, `sz = host.width / box.depth`).
  - The rigid carry uses only the residual `hostRot − boxRot − k·π/2`.
  - A quarter turn of the same footprint is treated as the same object seen in a different orientation, so the scanned guest
    stays where it was seen. A free user rotation keeps today's rigid carry.
  - No resolver call and no stored turn are needed.
- Guests already placed are carried by `carryAndRelevel` on a later flip, which is unchanged and correct.

**H6. The hint's confidence is not stable after the user's next tap.**

- Rev 1 says `neighbours` are the "visible, effective captured boxes". `effectiveCapturedObjects` returns nothing for a
  replaced box (`capturedEdits.ts:33-37`).
- After "Tümünü yerleştir", the dining table box is replaced. On the next render R4 loses its partner, every chair drops from
  `high` to `low`, and "Yönü doğru mu?" floods the sheet.
- The confidence also changes between apply and render, so "the item's yaw equals the resolved yaw" is computed on different
  inputs.
- **Fix:** the box and its neighbours come from the raw `room.capturedObjects` (visible), with the design's `move` applied and
  replacement **ignored** (the `boxPose` pattern, `carrierPlacement.ts:99-111`). This gives the same inputs at apply and at
  render.
- Yaws compare as `|normalise(a − b)| < 1e-6`. Raw equality fails for π against −π.

### MEDIUM

- **M1. R0 pre-empts R1.** A user who turned a coffee-table box by 10° still needs the footprint swap. R0 applies to FRONTED and
  SEAT only. For FRONTLESS, R1 runs on the effective yaw.
- **M2. R5 must come before R4, R2 and R3 for SEAT.**
  - A detector seat with yaw 0 away from walls has no facing.
  - R4 would call a random 50 % "front half" `high`.
  - Rev 2 moves R5 (no facing) right after R0 for FRONTED and SEAT, and extends it to `source === 'MANUAL'` (same yaw-0 path).
  - For such boxes R4 only reports the partner direction and never raises confidence.
- **M3. Wall gap definition.**
  - Scan boxes poke into walls by a few cm, so the gap is signed.
  - "Within 0.30 m" becomes −0.10 ≤ s ≤ 0.30, where `s` is the face midpoint's distance along the wall's inward normal.
  - The projection must fall inside the segment, with a 0.05 m end tolerance.
  - The face normal must be anti-parallel to `inwardNormal` within 10°.
  - On concave rooms, a wall behind an L-corner is excluded by the segment test.
- **M4. Group-row "Çevir 180°" needs one commit, but no batch primitive exists.**
  - New store action `turnItems(ids, radians)`, one `commit`.
  - It applies to each id the same steps as `setRotation`: run lock, composition, SURFACE support, hanging drop and
    `carryAndRelevel`, on a working scene.
  - All or nothing: a refusal leaves the scene unchanged and shows that item's notice.
  - Undo restores all members.
- **M5. "Every floor item" (Q3a) covers more than `SelectionToolbar`.**
  - Modular groups show `GroupToolbar` (`PlacedItemMesh.tsx:337-338`): add the button there with `rotateCompositionBy(π)`.
  - The gate is the same as ±15° (`anchor !== 'WALL' && !locked`).
  - CEILING items are excluded: the owner said floor items, and a ceiling item's 180° is invisible.
  - SURFACE guests are included. This states the owner's answer precisely.
- **M6. The size, fits and copy shown for fronted swapped rows describe the sideways product.**
  - `MatchSheet.tsx:372` (the largest delta) and `:381` (`!c.fits` gives "Sığmayabilir") use the worker's swapped orientation
    for every fronted candidate, including the 16 CHOOSE rows. So does `matchCopy.ts:12-13` (the `autoLoose` text).
  - Rev 2 adds `placedDelta(...)` and `placedFits(...)` in `matchYaw.ts` and uses them in those three places.
  - A vetoed AUTO row is `open` with tier AUTO, so `:295` already hides the "placed by itself" reason (correct). It gets the
    real size line from M6 and no new copy.
- **M7. R4 partners must be named.**
  - Partners are capture keys after `toCaptureKey`:
    - chair (`tuckingSeat`, `solidSeat`) → `tables.dining`, `tables` and `office.desk`, within 1.2 m;
    - sofa → `tables.coffee` within 1.2 m;
    - sofa, armchair or lounge chair → `electronics.television` and `storage.tv_unit` within 4 m.
  - The nearest centre among the eligible partners wins, with ties broken by id.
  - These keys exist in `scene-schema`. Partners are matched by exact key after `toCaptureKey`, because the bare key `tables` would otherwise also match `tables.coffee`.
- **M8. A product swap in a row loses the user's flip.**
  - `placeRow` removes the old item and re-plans from the box (`matchActions.ts:44-55`, `editor.store.ts:4374-4384`).
  - Rev 2 carries the old item's residual over: `newYaw = resolved(new) + normalise(old.rotationY − resolved(old))`, when the
    old item still exists and has the same anchor.
- **M9. Contract inputs are ambiguous.**
  - `product.width/depth` are now two sizes: `geometric` for R1 and `matcher` for the orientation.
  - Walls come from `effectiveRoom(room, scene)`, the same room `buildPlacedItem` uses (`buildPlacedItem.ts:34`).
  - The angle normaliser is scene-engine's `normaliseAngle`, range (−π, π] (`compositions.ts:252`). The store also has a local
    `normalizeAngle`, which is not used here.
  - R4 partner keys use the existing capture keys: `tables.dining`, `tables`, `office.desk`, `tables.coffee`,
    `electronics.television` and `storage.tv_unit`.

- **M10 (added after the rev 2 self-check).**
  - The R7 veto is per member, but the AUTO tier and the row are per group. Rev 2 therefore drops every pick of a `groupId` when
    one of them is vetoed.
  - `keepTurn` ignores legacy items still at the box yaw.
  - The carrier's odd-`k` test is written with `Math.abs`.

### LOW

- **L1.** "180° takes 12 taps" ignores the numeric angle input. The button is still worth it (one tap, phone).
- **L2.** T10's TV unit is on the wall line, and the side wording is wrong (§2 E6).
- **L3.** `tabure` (stool) and `lambader` are effectively front-less but are classed SEAT/FRONTED. They are harmless, because
  R2-R6 never turn them. They are listed as a later tuning point.
- **L4.** R5 tests the box centre's wall distance, while the phone tested the mark point (front-bottom edge). On the border band
  this differs by `depth/2`; it only changes `low` against `NO_EVIDENCE` `low`, so the result is the same.
- **L5.** The fixture path `packages/scene-engine/src/__fixtures__/` exists (the stair fixtures).
- **L6.** The §2 measurement numbers could not be re-run here (read-only review, no DB access). They are taken as reported.

## 4. Interaction checks (no change needed)

| Path | Finding |
|---|---|
| `assertMatchBacking` / quota | Rotation is not checked. A vetoed AUTO entry tapped by the user is "earned" (the product is a candidate of the entry). Quota is unchanged. |
| Inherited overlap (`validation.ts:1145-1155`, `:1618-1640`) | The scan footprint is at the box yaw. R1 makes the product footprint match it, so fewer overlaps are reported. A 180° turn leaves a rectangle's footprint unchanged. |
| Raised floors (`resolveFloorPlacement`) | The turned yaw goes through the existing clamp and level resolution (`matchPlacement.ts:71-85`). A 90° turn can change the level verdict, and it is refused like any other (`BLOCKED_*`, `LEVEL_MISMATCH`). |
| Kitchen runs | `kitchen-config` entries are never placed. Run members are `locked`, and the button follows the ±15° gate. |
| Openings and curtain runs | Openings are not items. Merged curtain runs are WALL (`WALL_SNAP`). |
| "Tümünü geri al" / auto "Geri al" | They remove items and restore boxes, and store no yaw. Unaffected. |
| Banner counts | `autoApplied` counts the placed `itemIds` (`MatchBanner.tsx:68`). A vetoed entry is an open choose row and counts in `summary`. This is consistent. |
| `MATCHER_VERSION` | No bump needed, confirmed. |

## 5. Slicing

Rev 1's S1 is too large for one Sonnet-level pass: the engine, five web call sites, the carrier fix and the veto. Rev 2 splits it:

- **S1a:** the pure engine and its tests.
- **S1b:** web wiring (placement, replace, veto, carrier, sheet numbers).
- **S2:** UI.

## 6. Owner

One optional question, which does not block anything: should R7 also cover **photo-basis** AUTO (an approved table)? Today
photo AUTO is gated on `fits` in the swapped orientation as well. Recommended: yes, with the same "needed the swap" test using
`fits`. It is not live locally (no `room_match_threshold_configs` rows), so S1 ships size-basis only, as decided.

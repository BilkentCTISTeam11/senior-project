# DETECTOR-CLASSES-03 — Class expansion plan (era7 proposal)

Status: **owner-approved in full 2026-11-10** ("bütün önerilerini onaylıyorum"): Tier A, Tier B, ceiling C1, the merges, and Step 0. Step 0 is dispatched to M9 (renoda-m9-1a). A catalogue-category heads-up was sent to catalog-v2. 2026-11-10 update: the owner dropped `display_fridge` in the catalog-v2 window (CV2-22). It stays merged into `refrigerator`, so Tier B is 15 classes.

Owner request (2026-11-10): add sockets and switches, split vase from decoration, monitor, computer case, piano
and large instruments. Cover business spaces too: gym, restaurant, retail, school and others. Handle open
(exposed) ceilings: beams, ducts and pipes. Handle school fluorescent fixtures. Do comprehensive research to
grow the class count.

Inputs:
- the M9 class map, `renoda-m9/apps/mobile/src/capture/detectorClasses.ts`;
- the catalogue tree, `keyif-catalog-v2/docs/tasks/catalog/CV2-02-category-tree.md`;
- the RoomPlan serializer, `renoda-m9/apps/mobile/modules/capabilities/ios/RoomCaptureSerializer.swift`;
- the pending round-3 list, `M8-18e-pending-classes.md`;
- the owner's salon scan (`M9-1d-C4-false-marks-spec.md`);
- the public metadata on ai-server: the Open Images V7 boxable list `oi-classes.csv` (602 classes) and the
  LVIS `lvis-categories.json`, with class names verified there;
- three Sonnet research agents (business verticals, datasets and licences, exposed ceilings). Their licence
  statements came from recall, so the ones used below are restricted to what this repo already records.

## 1. Principles

1. **Coarse visual classes. Function goes in attributes or match-time context.**
   - A detector class must look different at 640 px.
   - "Kitchen sink vs wash basin vs shampoo basin" stays one `sink`. M9 decides from the room context and
     neighbouring classes.
   - The same applies to student desk vs desk and minibar vs refrigerator.
2. **Merge across verticals.** For example, one `counter` covers reception, bar, checkout, pharmacy and
   salon desks.
3. **Don't duplicate RoomPlan.** Walls, doors, openings, stairs and fireplace come from RoomPlan. `window`
   is the exception: it is added as a hard negative for the glass→mirror confusion in the salon scan, not as
   geometry.
4. **Only classes the app can act on.** Each class needs a catalogue category, an editor feature, or a
   measurable error it removes.
5. **Licence.** Public boxes come only from Open Images V7 and LVIS commercial image sets, through the
   existing pipeline. Do not use Objects365, ADE20K, ScanNet/ScanNet++, SUN RGB-D, 3D-FRONT, Matterport3D,
   Structured3D or ARKitScenes; they are research or non-commercial.
6. **Prefix-stable class order.** New classes are appended after the current 65, so shared-subset
   comparisons keep working.

## 2. Step 0 — no new class (M9 change only)

- **Map the classes that produce no suggestion.** 15 classes are mapped to null in `detectorClasses.ts`.
  These have a catalogue target and should be mapped: `kitchen_units`, `sink`, `cushion`, `glass_door`,
  `skirting_board`, `box`, `trash_can`, `vacuum_cleaner`, `security_camera`, `smoke_detector`. Decide the
  rest (`decoration`, `tv_upper_module`, `air_cooler`, `robot_vacuum`).
- **Add the 4 era6 classes** (`wall_sconce`, `linear_light`, `troffer_light`, `ceiling_light`) to the map.
- **Re-enable** `ceiling_fan` and `freezer` after the final model is accepted.

## 3. Proposed new classes

Source columns:
- **OI** = Open Images V7 boxable class name (verified in `oi-classes.csv`).
- **LVIS** = LVIS v1 name, with the instance count from `lvis-categories.json`.
- **in-house** = no usable public boxes.

Cost column:
- **new** = a new class with no existing boxes. Every frame of every video must be checked for it.
- **split** = an existing class's boxes are re-reviewed.

### 3.1 Tier A: home and office (high confidence; public data mostly available)

| # | class | covers / merges | source | cost | app use |
|---|---|---|---|---|---|
| 1 | `window` | windows, shopfront glazing | OI `Window` | new | hard negative for mirror; curtain and blind hosting |
| 2 | `roller_blind` | roller, zebra and venetian blinds | OI `Window blind` | new | `stor` category, stretch kit (16d3) |
| 3 | `desk` | office, student and nail desk | OI `Desk`, LVIS `desk` (360) | split of `table` | `calisma-masasi`; field misfires (desk read as bed or bathtub) |
| 4 | `office_chair` | swivel and task chairs | in-house (no public class) | split of `chair`/`armchair` | `calisma-koltugu` |
| 5 | `monitor` | computer monitors | OI `Computer monitor`, LVIS `monitor_(computer_equipment)` (598) | split of `television` | field misfires (monitor read as TV or microwave) |
| 6 | `computer_case` | desktop PC towers | in-house | new | `bilgisayar-yazici` |
| 7 | `printer` | printers and copiers | OI `Printer`, LVIS `printer` (59) | split of `small_appliance` | `bilgisayar-yazici` |
| 8 | `whiteboard` | whiteboards, blackboards, pinboards | OI `Whiteboard`, LVIS `blackboard`, `bulletin_board` | new | `yazi-tahtasi` |
| 9 | `filing_cabinet` | office drawer units | OI `Filing cabinet`, LVIS `file_cabinet` | split of `cabinet` | office storage |
| 10 | `nightstand` | bedside tables | OI `Nightstand` | split of `cabinet`/`table` | `komodin` |
| 11 | `side_table` | side and end tables | in-house | split of `table` | `yan-sehpa` |
| 12 | `sideboard` | sideboards, consoles, dressers | in-house (LVIS `cupboard` is ambiguous) | split of `cabinet` | `konsol-dresuar`, `sifonyer` |
| 13 | `worktop` | kitchen and lab worktops | OI `Countertop` | new | CV3 kitchen engine, stretch product |
| 14 | `faucet` | taps and mixers | OI `Tap`, LVIS `faucet` (594) | new | `batarya` |
| 15 | `towel_radiator` | ladder towel radiators | in-house (LVIS `towel_rack` is a different object) | split of `radiator` | `havlupan` |
| 16 | `socket_switch` | wall sockets, light switches, plates | OI `Light switch` and `Power plugs and sockets`, LVIS `wall_socket` (620) | new, tiny | electrical layout in renovation |
| 17 | `vase` | vases | OI `Vase`, LVIS `vase` (1055) | split of `decoration` (4,828 owner boxes to re-review) | `vazo-obje` |
| 18 | `piano` | upright and grand pianos, digital pianos | OI `Piano`, LVIS `piano` (24) | new | large object, layout |
| 19 | `musical_instrument` | guitar, drum kit, cello, harp and other large instruments | OI `Guitar`, `Drum`, LVIS `guitar`, `drum_(musical_instrument)` | new | layout, decor |
| 20 | `speaker` | hi-fi and PA speakers | LVIS `speaker_(stero_equipment)` (393) | new | `ses-sistemi` |

- `sink` stays one class. M9 picks `evye` vs `lavabo` from context.
- About 20 classes. Tiny classes such as `socket_switch` will have low recall at 640, the same problem as
  recessed spotlights (section 5).

### 3.2 Tier B: business spaces, P1 (mostly in-house data)

| # | class | covers / merges | source | cost | app use |
|---|---|---|---|---|---|
| 21 | `counter` | reception, bar, checkout, pharmacy and salon desks | in-house | new | custom joinery, fit-out |
| 22 | `display_shelving` | retail gondola, wall rail and pegboard shelving | in-house | split of `shelf` (home shelf stays) | retail fit-out |
| 23 | `display_case` | glass showcases and vitrines | in-house | new | `vitrin` |
| 24 | `display_fridge` | glass-door or open chillers and showcases | in-house | split of `refrigerator` | café, retail, pharmacy |
| 25 | `coffee_machine` | espresso and drink machines | OI `Coffeemaker`, LVIS `coffee_maker` (49) | split of `small_appliance` | café |
| 26 | `banquette` | fixed booth or wall bench seating | in-house | split of `sofa` | restaurant and hotel fit-out |
| 27 | `locker` | lockers in gyms, schools, offices and staff rooms | in-house (LVIS `locker` has 0) | split of `wardrobe`/`cabinet` | multi-vertical |
| 28 | `glass_partition` | glazed office partitions and phone pods | in-house | split of `glass_door`/`room_divider` | office fit-out |
| 29 | `cardio_machine` | treadmill, bike, elliptical, rower | OI `Treadmill`, `Stationary bicycle` | new | gym capex, layout |
| 30 | `strength_machine` | stack machines, racks, benches, dumbbell racks | OI `Training bench`, `Dumbbell` (partial) | new | gym |
| 31 | `treatment_chair` | dental, salon, barber and exam chairs | in-house | split of `armchair`/`chair` | clinic, salon |
| 32 | `treatment_bed` | exam couches, massage and beauty beds, hospital beds | in-house | split of `bed` | clinic, spa |
| 33 | `mannequin` | full and torso mannequins | in-house (not in OI or LVIS) | new | retail |
| 34 | `pallet_racking` | warehouse racking | in-house | split of `shelf` | warehouse, back of house |
| 35 | `roller_shutter` | roll-up shutters and garage doors | in-house | new | retail front, warehouse |
| 36 | `high_bay_light` | high-bay and industrial pendants | in-house | split of `pendant_light`/`ceiling_light` | gym, warehouse lighting retrofit |

### 3.3 Tier C: P2 (after A and B prove out)

| class | source | note |
|---|---|---|
| `projector` | LVIS `projector` (15) | school and office AV |
| `signage` | OI `Billboard`, `Poster`, LVIS `signboard` (1799) | brand signs and menu boards; confused with `painting_frame` |
| `acoustic_panel` | in-house | wall and ceiling felt panels and baffles |
| `fire_extinguisher` | LVIS `fire_extinguisher` (46) | compliance; small |
| `electrical_panel` | in-house | distribution boards |
| `pallet` | in-house | warehouse |
| `workbench` | in-house | workshop, lab |

### 3.4 Merges (no new class)

- clothing rail → `coat_rack`;
- minibar → `refrigerator`;
- booth screen and fitting room → `room_divider`;
- school cubbies → `shelf`;
- waiting and stacking chairs, pews → `chair`;
- shampoo basin and hand-wash basin → `sink`;
- fluorescent battens and T8 tube fittings → `linear_light` (section 4).

**Totals.** 65 + 20 (Tier A) + 16 (Tier B) = **101 classes**, and about 108 with Tier C.

**Capacity.** YOLOX-S cost is almost independent of class count; only the last conv of the class head
grows. Accuracy is limited by boxes per class, not by the number of classes.

## 4. Lighting and fluorescent fixtures

- **T8 battens and tube fittings** (schools, offices, garages) → `linear_light`. Add a `fluorescent_batten`
  class only if the confusion matrix shows `linear_light` polluted.
- **600×600 louvre fixtures in a T-bar grid** → `troffer_light`. Flat panels → `led_panel`.
- **High-bay** gets its own class (Tier B), because its look and use differ.
- **Hard negatives:** black pendants against a dark exposed ceiling.

## 5. Ceilings (exposed, suspended, slat)

- **Why not boxes.** Beams, ducts, pipes and cable trays are long and thin. Axis-aligned boxes are mostly
  background, give unstable NMS and break at occlusions. At 640 px from 3–4 m, pipes, conduit and sprinklers
  are 5–15 px wide.
- **Phase C1: ceiling-type classifier.** A separate small model (MobileNetV3 or EfficientNet-Lite,
  Apache-2.0, about 5 MB, a few ms in Core ML).
  - Labels: finished flat, suspended grid (T-bar tile), exposed/industrial, slat/baffle, coffered, sloped or
    timber beams, unknown.
  - Input: frames that look up. Vote over several frames, and the user confirms.
  - Data: image-level labels only, a few hundred to a few thousand images. Use OI (CC BY) web images found
    with ceiling queries, plus our own scans and Blender renders.
  - **App effect:**
    - exposed: no flat ceiling plane, offer ceiling paint (including black), hang lights from beams;
    - grid: 600×600 tile finishes, snap troffers and panels to the grid;
    - slat: baffle finish, linear-light layout along the slats.
- **Geometry cue.** Use the ARKit mesh `ceiling` classification:
  - plane-fit residual and hole ratio (black ceilings absorb LiDAR);
  - feed both to the classifier as features, not as the decision.
- **Phase C2: two coarse detector classes.**
  - `ceiling_duct` (round and rectangular) and `ceiling_beam` (steel and timber).
  - Add them only once C1 is in use and labelled exposed-ceiling scans exist.
  - Pipes, conduit and sprinklers are not separate classes.
- **Phase C3: segmentation and 3D lifting.**
  - Ceiling segmentation (duct, pipe, beam, tray, tile grid) with an Apache or MIT model; not
    Ultralytics, which is AGPL.
  - Masks are lifted to 3D lines and cylinders through the mesh.
  - Separate spec, after C1 and C2.

## 6. Recessed spotlights and other tiny objects

`spotlight` and `socket_switch` are 10–20 px at 640. Options, as a separate spec:

- a second high-resolution pass on ceiling and wall crops (tiling);
- a larger input size for the ceiling crop;
- more labelled downlights.

## 7. Data reality and cost

- **Store videos.** All 60 store videos are one furniture store. Tier A classes partly occur there, and
  public OI and LVIS data helps.
- **Business scans.** Tier B classes need new scans of real business spaces: gym, café or restaurant,
  retail, office, school, clinic, salon and warehouse. **At least 3–5 sites per vertical** are needed before
  the class is useful.
- **Splits.** Each split (for example `vase` from `decoration`, `desk` from `table`) needs a re-review of
  that parent's boxes in all 60 videos, the same workflow as the 65-class reinspection.
- **New classes.** Each new class needs a pass over every frame for misses.
- **Batching.** Tier A in one review round (era7) costs about the same as the 65-class round. Tier B is
  labelled as the new business scans arrive.
- **Licence.** OI and LVIS boxes come only from the commercial image sets, as now. Every in-house asset
  (scans, Blender renders) is recorded in the asset register.

## 8. Phases

1. **Step 0:** the M9 map fix. A spec for M9; no model change.
2. **era7 (Tier A, 20 classes):**
   - the class list and prompts in `classes.json`;
   - a review round over M01–M60 for the splits and new classes;
   - an OI and LVIS public mix for the new classes;
   - retrain (pretrained recipe) and fold evaluation as in FOLDS-01.
3. **Business data collection:** the owner arranges access to business sites (3–5 per vertical).
   - Collection order: café/restaurant, then office, then retail, then gym.
4. **era8 (Tier B):** label, retrain, and test on held-out sites.
5. **Ceiling C1:** the classifier and the app ceiling-type flow. This can run in parallel with era7.
6. **C2/C3, Tier C, and tiny-object tiling:** later, separate specs.

## 9. Owner decisions needed

1. Approve Tier A (20 classes) for era7, or edit the list.
2. Approve Tier B, and which verticals come first. Arrange business-site scans.
3. Approve ceiling phase C1 (classifier) as a separate track.
4. Approve the merges in section 3.4. Should shampoo basin and minibar stay merged?
5. Step 0 M9 mapping: relay it to the M9 window now?

## Data need: TV-on footage (2026-11-11)

See `DETECTOR-DATA-NEEDS-TV-ON.md`: television is under-represented (138 boxes vs mirror 2327) and TV-on screens read as mirror in the field. Owner footage is needed before the era7 trial can cover it.

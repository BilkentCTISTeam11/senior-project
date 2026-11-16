# P3-1 — multi-room probe: results (run 1, owner's home)

Run: `yesiltepe-ev-full.json`, 2026-10-30 13:17–13:50 UTC. Device: iPhone 17 Pro (`iPhone18,1`), iOS 27.0.1. Build:
roomplan 169769f plus the bundled M8-01b detector, which was **off** during the run. The file was analysed on the Mac and
is not committed, because it holds the geometry of the owner's home.

## 1. What was scanned
- **Home:** the owner's home, 4 storeys, 4+2. **One session, 17 rooms, every storey**, ended by the owner with
  "Evi bitir" (`end.reason = finished`).
- **Labels:** 4 × other, 3 × stairs, 3 × bathroom, 3 × bedroom, 1 × salon, plus 3 more other.
- **Missing, by the owner's account:**
  - the top-storey bathroom;
  - two gardens;
  - the large balcony on storey 1.
- **Labelling:** balconies (2 small glazed ones), storage and a large ground-storey area were labelled "other". The
  probe had no balcony or storage chip.
- **Not run:**
  - "İlk odayı tekrar tara", so there is no loop-closure value;
  - the second order;
  - the stress run;
  - the garden trial;
  - the tape measurements and the B5 retest, which are still pending.

## 2. Results
| Metric | Value |
|---|---|
| Session | 2000.6 s (33 min), 17 rooms, no RoomPlan error |
| Restart gate | passed, `didStartWith` after 0.03 s, `roomBuilder` mode (no fallback needed) |
| Scan time per room | 38–262 s, median 77 s; the open-plan salon took 262 s |
| Room build (`RoomBuilder`) | 0.41–1.47 s per room |
| Thermal | nominal 559 s, fair 1441 s; never serious or critical |
| Memory | peak `phys_footprint` 2122 MB; minimum available 1254 MB |
| Battery | 85 % → 70 %, unplugged |
| Tracking | 2 limited intervals, 3 s in total (initializing, insufficientFeatures); no relocalisation |
| StructureBuilder, 17 rooms | ok, 0.21 s; 4 stories, 78 walls, 30 doors, 17 windows, 4 openings, 99 objects (10 stairs) |
| StructureBuilder prefixes k = 2…17 | all ok, 0.04–0.21 s, linear |
| Storey heights from the structure | 2.74 m, 2.98 m, 2.80 m (floor y −10.15 / −7.41 / −4.43 / −1.63) |
| Footprint per storey | 7.1–7.2 m × 8.9–13.3 m; the widths agree within 0.1 m across storeys |
| Doors after merge | 10 pairs within 0.6 m; tangential \|offset\| median 8 cm, mean 10.2 cm, max 31.4 cm; 19 of 38 doors unmatched |
| Merge rotation per room | 0.05–4.8° (one room 4.76°, the rest ≤ 1.9°) |
| Wall-fit RMS per room | ≤ 13 cm for ordinary rooms; 51 / 55 / 67 cm for the three stair spaces |

**Storey assignment from the structure** (`story` 0 = lowest = the owner's storey 1):
- story 0: rooms 1–5: other, other, stairs, bathroom, other;
- story 1: rooms 6–9: bathroom, salon (sections livingRoom + diningRoom + kitchen), other, stairs;
- story 2: rooms 10–14: stairs, bathroom, bedroom, bedroom, other;
- story 3: rooms 15–17: bedroom, other (no doors, one opening: a glazed balcony), other.

## 3. Findings
1. **Each room comes back in its own frame, not in one shared world frame.**
   - Every input room has its floor at y ≈ −1.3…−1.9 m and its centre within about 1.5 m of the origin, on all four
     storeys.
   - StructureBuilder then moved the rooms by 0.2–12 m and placed them on 4 storeys.
   - So the probe's pre-merge door residuals (8 "pairs", median 5 cm) are coincidences and are discarded.
   - P3-1 §3.3 assumed a shared frame. The cause is either the `captureSession.run` restart or RoomBuilder's own
     normalisation; both lead to the same design consequence (finding 2).
2. **StructureBuilder alignment works well on this home.**
   - It found 4 storeys with plausible storey heights and consistent widths in 0.21 s.
   - Doors line up to a median of 8 cm after the merge.
   - It is the alignment source for P3-2.
3. **Capacity was not reached.**
   - 17 rooms and 33 minutes ended without an error.
   - Thermal stayed at fair, memory headroom stayed above 1.2 GB, and tracking was clean.
   - The session limit is above 17 rooms on this device.
4. **Stair spaces are the weak point.**
   - The three stair spaces span two storeys (wall height 5.3–5.5 m).
   - They fit with 51–67 cm RMS.
   - The owner also saw the corridor and stairs come out as one space.
5. **Open plan is detected.** The salon carries three sections (living, dining, kitchen): input for the P3-4 zones.
6. **No heat or stutter felt (owner).** The detector was off, which likely helps. A run with the detector on (ANE) is
   needed before the thermal policy is final.
7. **Detection gaps the owner reported:** some doors and items were missed even when shown repeatedly. RoomPlan
   limits; the detector was off.

## 3b. Tape measurements (owner, 2026-10-30) against run 1
| What | Tape | RoomPlan run 1 | Difference |
|---|---|---|---|
| Largest room, storey 1 | 650 × 288 cm | 657 × 292 cm | +7 / +4 cm (≈1 %) |
| Computer room, storey 1 (opposite the bathroom) | 240 × 360 cm | 246 × 372 cm | +6 / +12 cm (2.5–3 %) |
| Its door | leaf 66.5 × 192, frame 83–84 × 203 | 74.8 × 201 | between leaf and frame |
| Ceiling height, largest room | 275 cm | 271 cm | −4 cm (1.5 %) |
| Large glazed opening, storey 1 (whole opening) | 214 cm | widest element 167 cm | −47 cm (part of the opening missed) |
| Storey 1 → 2, floor to floor (15 risers measured one by one, 19.5–22 cm) | 305.5 cm | 274 cm (StructureBuilder story gap) | −31.5 cm (10.3 %) |
| Storey 2: salon + kitchen, balcony door → kitchen window | 980 cm | salon floor 981 cm long | +1 cm |
| Storey 2: salon ceiling | 275 cm | wall height 276 cm | +1 cm |
| Storey 2: kitchen window | 130 cm (may include part of the outer frame, owner) | window 124.6 cm | ≤ −5 cm, likely tape method |
| Storey 2: entrance door with frame | 96 × 213 cm (91 without frame) | opening 95.6–96.1 cm wide (2.41 m high) | width ≈ 0; height over-reported |
| Stair from storey 2 (15 risers measured one by one) | 290.5 cm | storey 2 → 3 gap 298 cm | +7.5 cm (2.6 %); the owner confirmed this stair connects storeys 2 → 3 |
| Storey 3 bedroom | 530 × 433 cm | room 13 floor bbox 558 × 422 cm (7-corner polygon; longest wall 422) | +28 / −11 cm; built-in wardrobes in the room |
| Storey 3 bedroom ceiling | 250 cm | wall height 252 cm | +2 cm |
| Storey 3 bedroom door (frame / no frame) | 97.5 / 80.5 × 213 cm | doors 84.5 × 203 and 78.1 × 211 cm | between leaf and frame, as on storey 1 |
| Storey 3 bedroom balcony door (frame / no frame) | 80 / 73.5 × 201 cm | door 67.9 × 204.9 cm (nearest) | about −6 cm |
| Storey 3 → 4 stair (15 risers: 18.5, 20, 19.5, 20 ×4, 20.5, 20 ×5, 19.5, 18; owner confirmed the halves) | 296 cm | storey 3 → 4 gap 280 cm | −16 cm (5.4 %) |
| Storey 4 room | 411.5 × 405 cm | room 15 floor bbox 436 × 408 cm (walls 433, 406) | +24.5 / +3 cm; built-in wardrobes, some not detected (owner) |
| Storey 4 ceiling | 266 cm | wall height 261 cm | −5 cm |
| Storey 4 entrance door with frame | 92 × 213 cm (75 without frame) | door 89.8 × 212.0 cm | −2 / −1 cm |
| Storey 4 bathroom door (frame / no frame) | 88 / 70.5 cm | door 77.8 or 72.0 cm | within leaf–frame range |

Storey 4 balcony glazing mixes frameless folding panels with thin handles, fixed glazed panels and a sliding door.
RoomPlan returns only door / window / opening (room 17: doors 213, 156, 153, 95 cm, one 141 cm window), so the glazing
type is not captured. The question went to M9 together with built-in wardrobe recognition (2026-10-31).

M9 answer (2026-10-31): neither is distinguished today. The detector has one `wardrobe` class, a RoomPlan duplicate,
with no built-in or recess split. `glass_door` is unmapped, and there is no folding, fixed-glazing or sliding class.
Owner decision (2026-10-31) on built-in wardrobes:
- (a) a user "gömülü" toggle on storage objects in review and in the editor;
- (b) a geometry rule: storage flush to a wall, floor to ceiling and filling the wall width is suggested as built-in,
  optionally as a recess behind the wall line.

Balcony glazing type is still open. M9 recommends a user choice per opening (catalogue product, Katalog v2
z8tj1hpghn) and suggestions after M9-1b.

Storey 2 kitchen: the floor is raised by 30 cm and the ceiling has a 20 cm soffit (kitchen-side clear height 247 cm). RoomPlan
uses one floor plane per room, so the step appears only as a wall height (264 cm on the kitchen side). The M8-11 raised
area handles it.

Findings:
- **Horizontal sizes are within 0–3 %, with RoomPlan slightly larger in small rooms.** The 9.8 m open-plan length is
  exact to 1 cm. Ceiling heights are within 1.5 %.
- **Openings are uneven.**
  - Wide glazed openings are split into parts, and some parts are missed (storey 1: −47 cm).
  - Door widths fall between the leaf and the frame size.
  - Heights of door openings can be over-reported.
- **Storey height is unreliable, and the error goes both ways.**
  - Both stairs were measured riser by riser.
  - Storey 1 → 2: the true height is 305.5 cm; StructureBuilder gives 274 cm, which is 31.5 cm (10 %) low.
  - Storey 2 → 3: the true height is 290.5 cm; StructureBuilder gives 298 cm, which is 7.5 cm (2.6 %) high.
  - Storey 3 → 4: 296 cm measured; StructureBuilder gives 280 cm, 16 cm (5.4 %) low.
- **Rooms with built-in wardrobes come out up to 6 % long on one axis** (storey 3: +28 cm, storey 4: +24.5 cm). The
  other axis stays within 3 %.
  - Storey 4 (room 15): RoomPlan drew a 32 cm recess in the east wall (x 0.58 → 0.90 m over 1.67 m), and a storage
    box 167 × 165 × 41 cm sits in it. Measured to the main wall line, the width is 403 cm against the tape's
    411.5 cm (−8.5 cm). The +24.5 cm comes from the wardrobe recess. The owner measured at floor level.
  - Storey 3 (room 13): the large wardrobe was detected as storage (263 × 222 × 64 cm, low confidence), flush with the
    east wall. RoomPlan put the wall behind it, so the wardrobe does not lengthen the room. The floor came out L-shaped,
    with a 2.76 m wall segment inside the polygon at x ≈ −0.5 m. The owner confirms there is a recess but no wall in the
    middle. Correction after the owner reviewed the plan artifact: the segment is the remnant of a demolished wall, a
    recess on both sides with an open passage in the middle. RoomPlan drew it as one full 2.76 m wall and missed the
    passage, which should be an opening.
  - Tape (owner, 2026-10-31): the remnant piers are 33 cm and 34 cm (door side), with a 233.5 cm passage between
    them, so 300.5 cm in total across the room at that line. RoomPlan's floor at that line spans about 300 cm
    (z −0.45 … 2.55 m), so the cross-width is right. The single 2.76 m wall covers the passage plus about one pier;
    with P3-2f3 it would become two piers and a 233.5 cm PASSAGE.
  - Built-in wardrobe depths (owner tape): 60 cm in bedroom 13 and in the other room (bedroom 12), and 68 cm for a
    third built-in wardrobe beside the door in bedroom 13. RoomPlan's storage box on the east wall of room 13 is
    64 cm deep.
- Owner, 2026-10-31: the corridors were already measured, and tape around the outside of the house is not possible.
  The exterior width check is dropped.
  - The two long "doors" between bedrooms 12 and 13 (room 12: 298.6 × 252.7 cm; room 13: 254.6 × 201.5 cm) are deep
    built-in wardrobes, flush with the wall (owner). RoomPlan reports a flush wardrobe front as a wide door and puts
    the wall line on the front. This is evidence for wardrobe rule (b): a very wide door that leads into no captured
    space suggests a built-in wardrobe.
  - The tape runs skirting to skirting, from behind the bed (west wall) to behind the big wardrobe (east wall). The bed
    and the wardrobe are flush with those walls in RoomPlan, and the walls are 560 cm apart against the tape's 530 cm:
    +30 cm (5.7 %). This is the largest plan error so far.
  - The +30 cm is still unexplained. Tracking drift through the passage is possible; run 2 rescans this room to check.
    Review needs a way to turn a wall segment into an opening (a passage); whether the editor has one is not checked
    yet.
- Storey 4 window tape values (77 and 44 cm) were taken from the balcony side and are not compared.
  - The sign differs, so the error is not a missing slab. Storey placement is only as good as RoomPlan's vertical
    tracking through the stairwell, which is the weakest-fitting space (51–67 cm wall-fit RMS).
  - Plan sizes stay within 0–3 %.
- **P3-2 / P3-6 consequence:**
  - The review screen should let the user correct a level's height.
  - P3-6 stair parameters (riser count × riser height) become the preferred source for level elevation.
- Door positions in run 1's structure use merged identifiers. The 270 cm bathroom → computer room distance is checked on
  run 2.

## 3c. Run 2 (2026-10-31, detector on, ANE)
File: `run-1793442105034.json`, 10:22–11:02 UTC. Build: 38584f25 native, JS from the branch through Metro. The file is
not committed.
| Metric | Value |
|---|---|
| Session | 2417 s (40 min), 24 entries: 22 rooms + 2 gardens counted in them, plus 1 rescan of room 1 right after room 1; no RoomPlan error |
| Labels | room 1 unlabelled (the chips are enabled only while scanning, before "Odayı bitir"); storage ×2, bathroom ×4, salon ×2, corridor ×2, stairs ×3, other, balcony ×3, bedroom ×3, garden ×2 |
| Restart gate | passed, `didStartWith` after 0.04 s |
| Detector (ANE) | 1–2 Hz effective, inference p50 17–19 ms, p95 21–23 ms, no busy skips |
| Thermal | nominal 0–421 s, fair to 1836 s, **serious 1836–2185 s** (from room 20, right after the owner's "stutter after room 19"), then fair again; never critical |
| Memory | peak footprint 2221 MB, minimum available 1155 MB |
| Battery | 70 % → 45 % (file) / 48 % (owner), unplugged, 40 min |
| Tracking | limited (insufficientFeatures) 54 s + 74 s between rooms 2 and 3, and 28 s before the gardens |
| StructureBuilder, 23 inputs | ok in 0.18 s, 4 stories; **the merged structure was not saved** (`serializationFailed`, below) |
| Merge per room | wall RMS mostly 1–8 cm; 13.5–19.8 cm for some, 39.8 cm (balcony) and 62.8 cm (corridor, room 6) |
| Doors after merge | 11 pairs, tangential median 5 cm, max 23.8 cm (run 1: 8 cm median) |
| Loop closure | only the early rescan (right after room 1): hidden-transform fit 37 cm, 3.2° yaw, 44 cm RMS; no end-of-run rescan |

Findings:
- **Detector cost.** With the detector on, the phone reached `serious` for about 6 minutes after 30 minutes of
  scanning. The owner felt a short stutter that recovered, and warmth that was not bothersome. The thermal policy
  stands: warn at `.serious` and stop at `.critical`. Consider lowering the detector rate at `.serious`.
- **Structure lost from the probe file.** `RoomCaptureSerializer.serializeStructure` produced a non-finite value, so
  `JSONSerialization` refused it. Per-room scans serialised fine. The likely cause is an element with a non-finite
  transform or dimensions after the merge, possibly from a garden. This is DEBUG probe code only: production
  `HomeCaptureHost` never serialises the structure and filters non-finite walls (`HomeCaptureMath.swift:81,87`). Fix
  before the next probe run: drop non-finite elements in `serializeStructure` and record a count. Without the
  structure, run 2 gives no storey heights or per-room placement beyond `mergeMovement`.
- **Gardens.** Garden 1 (storey 2) gave 2 walls and a 2.9 × 0.45 m floor; the owner confirms it was not captured.
  Garden 2 (under the large balcony, an open car port) gave 3 walls and a 3.7 × 5.8 m floor, with walls taken from
  the house and the balcony underside. RoomPlan does not capture open outdoor areas. Gardens need a separate method:
  drawing the boundary on the plan with the tape values, decided earlier.
- **Balconies.** All three were captured: a 3.1 × 3.6 m floor with a 3.57 m wall on the large one; the glazed ones
  have 2–3 doors and 2–3 windows (the glazing panels).
- **Doors.** The owner saw openings found without the door leaf (first room, garden door). This is expected RoomPlan
  behaviour; P3-2f2's per-opening type picker covers it.

## 3d. Owner walkthrough video (2026-10-31)
A 20-minute video of the whole home, inside and out. The orchestrator read it as contact sheets at one frame per 4 s.
The frames were deleted after the analysis. Neither the video nor the frames are in the repo, and no personal detail
is recorded here.

Layout, mapped to run 1:
- **Storey 1 (car-port level):**
  - the large tiled room (650 × 288 cm). Its barred French doors and side lights open to the car port under the
    rounded balcony: this is the 214 cm "glazed opening" that RoomPlan split and shortened;
  - the computer room (small high window);
  - a bathroom;
  - a boiler and laundry room with a water tank;
  - an under-stair store;
  - a landing with arched, glazed double doors.
- **Storey 2 (garden entrance level):**
  - a wood-framed glazed entrance porch on the garden side;
  - the entrance hall with a small WC (suspended ceiling);
  - the open salon, dining and kitchen. The kitchen sits behind a column, on the raised floor. The salon opens to the
    large rounded balcony through a French door;
  - large wall mirrors.
- **Storey 3:**
  - the hall;
  - a child's room with flush full-height built-in wardrobes;
  - the main bedroom, with an arch and pilasters (the demolished-wall passage) and a large **mirrored** sliding
    wardrobe;
  - a bathroom;
  - a wood-framed glazed balcony.
- **Storey 4 (attic):**
  - a bedroom under a **pitched timber ceiling** with built-in timber cabinets;
  - a glazed corner bay;
  - a bathroom;
  - an attic store behind a small door, with low knee walls (run 1 room 16: wall heights 0.9 and 1.79 m).

Likely causes of the scan problems seen in runs 1 and 2:
- **Winding stairs.** The stairs are helical with winders and no straight flights. This explains the poor stair-box
  fit (51–67 cm RMS), the stair–corridor merge and the storey-height error, and P3-6 must support winders.
- **Mirrors.** The mirrored wardrobe in the main bedroom is the leading hypothesis for its +30 cm length. The large
  mirrors in the salon and the bathrooms can also add phantom depth. A review hint ("mirror in room?") and a rescan
  without the mirror in view are worth testing.
- **Iron grilles over French doors and windows, and sheer curtains.** The door leaf and window frames are hidden, so
  RoomPlan reports openings, splits them, or misses them.
- **Glazed balconies and the porch.** These are wood-framed glazing on most sides, so their "walls" are windows. The
  P3-2f type picker (fixed or folding glazing) applies.
- **Attic.** RoomPlan has no sloped ceilings: knee walls come back as short walls and the slope is lost. The
  ceiling/LV track needs a sloped-ceiling element.
- **Flush built-in wardrobes** come back as wide doors, which confirms the wardrobe rule (b).

Exterior (input for P3-1c):
- The house stands on a slope. The street side is at storey 1 (car port), the garden side at storey 2. So "ground
  line" differs by side, and footprint and height checks must name the side.
- The facades mix stone cladding and green render. The rounded balcony is cantilevered over the car port on pillars,
  the glazed bays are cantilevered, the roofs are pitched with gables and eaves, and there are exterior stairs along
  the house and a retaining wall to the street.
- A full walk-around is possible (the owner did it). The garden lawns are terraced, and there is no pool.

## 3e. Run 3: production "Evi tara" (2026-10-31)
This run used the production home capture, not the probe. Build 8efcae64 native, JS from the branch. The owner scanned
9 rooms: storey 1 (6 rooms) and storey 2 (3 rooms, including the glazed porch as "Diğer"). He forgot to press "Kat
değiştir" between the storeys. The data below was read from the dev database (keyif_roomplan), home "Evim".
- **All 9 rooms were saved.** 7 are VALIDATED; Stairs and WC are NEEDS_USER (capture check).
- **Levels were created automatically:** "Ground floor" at 0 and "Floor 1" at **3.258 m**.
  - StructureBuilder found the storey change without the button.
  - Tape gives 305.5 cm for storey 1 → 2, so the elevation is **+20 cm**. Run 1 was −31.5 cm. This confirms that the
    elevation needs correcting from the stairs (P3-6) or in review.
- **Connections:** 7 CAPTURE connections, all live (none stale).
  - 6 are doors: the big room to the storage room, the big room to the corridor, the bathroom, the study and the
    corridor, the porch to the salon, and the salon to the WC.
  - 1 is a stair: Stairs to the storey 2 salon.
- **Openings before review:** no kinds yet. The big room's barred French doors came back as OPENING 1.36 m plus WINDOW
  1.94 m plus DOOR 0.79 m. The glazed porch has 4 doors and 1 window.
- **Objects:** the storey 2 salon has 34 captured objects; the other rooms have 3–6.
- **Space placement:** rotations are consistent in multiples of 90° (−1.29 / 0.29 rad).
- **Owner notes:**
  - No heating during the run. Battery went from about 60 % to 53 %.
  - The "Ev taraması" review showed "Kaydediliyor…", then "Kaydedildi", plus the opening counts.
  - There is no way back to that review after leaving it, so E3 is retested with a new 3–4 room home. The home page
    is P3-2e.

## 3f. E3 review checked against the walkthrough video (2026-11-01)
The owner's saved openings in the small test home were compared with the walkthrough video. The frames were extracted,
read and deleted; no personal detail is recorded here.

**Glazed porch ("Other"): 3 doors, 3 FIXED_GLAZING.**
- The video shows each glazed side as a timber-look panel up to about 0.9 m, glass above it to door height, and
  transoms above that. The decorative frosted strip beside the door is also fixed glazing.
- Two of the owner's fixed glazings are stored with sill 0 and height 2.1 m; the third has sill 0.9 and height 1.2.
  The faithful entry is sill ≈ 0.9 and height ≈ 1.2–1.3 for the side and front glass. Transoms are optional extra
  openings.
- This is exactly where marking on the plan and the sill stepper (P3-2f7) should help. The full-height glass doors
  stay DOOR.

**Salon (storey 2).**
- Wall 5 carries two adjacent 0.74–0.75 m DOORs, set to SLIDING_DOOR, plus a 0.90 m PASSAGE (the stair opening).
- The video shows a built-in glazed display cabinet (vitrine) in the interior wall between the hall and the dining
  area. It has glazed hinged doors and a mirrored back. The two "doors" are most likely its fronts.
- The right review action is to hide them. Once the built-in rule (b) and the "Bu ne?" options exist, they become a
  built-in cabinet (owner idea, sent to M9 2026-11-01).

**WC.**
- The door is stored as SLIDING_DOOR. The video shows hinged doors in that area, so this is probably a mis-pick;
  DOOR is the likely correct kind.

**Ground floor.**
- The video shows:
  - an arched, half-glazed double door from the stair landing into the large tiled room (Gym);
  - a plain hinged door with a threshold step into the boiler/laundry room (Storage).
- The Storage door is real. It was lost at import as NO_WALL (P3-2f7 finding: openings on interior or partition
  walls are dropped by design).

**Follow-ups.**
1. Keep doors that sit on interior or partition walls: map them to editor structures (M8-10) instead of dropping
   them.
2. Vitrine and niche fronts reported as doors: handled by the M9 built-in rule (b).
3. Glazed bays: give FIXED_GLAZING a parapet default (already in P3-2f7) and a hint that a glazed side usually sits
   above a panel.

## 3g. Ground floor and salon with P3-2g/P3-2h (2026-11-01)
**Ground floor ("yeşiltepe zemin", 5 rooms, 1 level).**
- 4 CAPTURE door connections, all live. The door centres agree within 5–10 cm.
- The storage door (0.80 m, high confidence) was kept and linked to the big room. It sits on the big room's outline,
  so the interior-wall case did not arise.
- The big room ↔ corridor 2 door was measured 0.87 m from the corridor and 1.37 m from the big room, where the glazed
  side panels were included. This mismatch led to P3-2h.
- The big room's glazed door was missing because the curtain was closed.

**Salon + American kitchen ("Yeşiltepe salon", one room, "Evi tara").** Owner score **9.6 / 10**.
- Size 973 × 572 cm. Tape: 980 cm balcony door → kitchen window, so −7 cm. Ceiling 270 cm against 275 cm, −5 cm.
- Kitchen window 1.25 m (tape 1.30 m). The balcony door 1.19 m and window 1.45 m were found.
- 36 objects, including `structure.stairs`, `structure.step` (the 30 cm kitchen platform) and `structure.bulkhead` (the
  20 cm soffit).
- P3-2g kept two RoomPlan walls as interior structures:
  - S1, 2.73 m, with doors of 0.68 m and 0.72 m and a 1.00 m opening;
  - S2, 1.03 m, with a 0.98 m opening.

  The owner says both are passages to the stairs, not walls. The doors are the down-stair sliding door and the
  sliding cover of a glass shelf.
- The real interior wall, in front of the fridge with built-in shelves on both sides, was reported as
  `kitchen.tall_cabinet`.
- The side opening next to the WC toward the stairs should be closeable by a user-drawn wall.
- This led to P3-2g-f (show, remove, add, convert an object).
- The capture check flags (corners at 95.5° and 99°) are real geometry, according to the owner. The fridge
  "crosses a wall" flag is a false positive: the fridge stands next to the wall.

## 3h. Exterior tape measurements (owner, 2026-11-10)

Given in chat, without an exterior probe run (P3-1c §9 asks for them next to a run; no run is recorded yet). Values
as dictated; the grouping and the reading in the last column are the orchestrator's and are not confirmed.

| Owner's words | Value | Reading (unconfirmed) |
|---|---|---|
| column height from the ground | 2.30 m | car-port pillar; with the next row, P3-1c §9 check 6 (car-port clear height) |
| column top to the balcony base | 39 cm | clear height to the balcony underside = 2.69 m if "base" is the underside |
| car-park floor length | 3.20 m | |
| car-park floor to the pavement | 2.3–2.5 m | |
| car-park width | 3.42 m | |
| car-park step | width 30 cm, depth 18 cm; second step depth 13 cm | street ground step (§9 check 5) if "depth" means height: 18 + 13 = 31 cm |
| left end of the car-park floor to the neighbour's wall | 2.4 m | |
| series A (14 values, cm) | 30, 19, 21, 19, 18, 18, 18, 18, 18, 19, 19, 21.5, 25, 17 | sum 280.5; looks like the riser heights of the outside stair |
| series B (14 values, cm), width 80 | 265, 60, 120, 119, 120, 120, 120, 126, 63, 60, 52, 61, 30, 182 | sum 1498; unlabelled (runs along the same stair or path?) |
| from the garden's outer gate | 253 cm + top step 90 cm | |
| step height / width there | 15 cm / 198 cm | |
| outer door, whole length | 250 cm | |
| top of the storey-1 window to the bottom of the storey-2 window | 160 cm | |
| top of the storey-1 window to the floor of the top step in front of the outer door | 210 cm | |
| reveal ("kasa") depth | about 30 cm (estimate) | §9 check 4 |
| balcony inside / outside | 60 / 150 cm | §9 check 2 (overhang), which is which is not stated |
| buttress | 77 cm | |
| garden width | about 370 cm on average, tapering | §9 check 3, one value only |
| outside of the stair to the buttress | 640 cm | |

Missing for the P3-1c gates: the ground baseline tape (§9 check 1) taken during a probe walk, and the probe run
itself. These numbers can serve as a rough reference for the exterior massing in the home view (P3-3e) until then.

## 4. Recommendations for P3-2
- **Alignment:** take room placement and storey from `StructureBuilder`. Store it per `HomeSpace` (x, z, rotationY,
  elevation) and the storey as `HomeLevel`. Do not rely on a shared AR world frame between rooms.
- **Save policy:**
  - save every room as soon as it is built (unchanged);
  - re-run StructureBuilder over all rooms after each room. It costs ≤ 0.21 s at 17 rooms, so a live home preview is
    affordable.
- **Room cap:** no hard cap up to 20 rooms. Show a soft warning at 20 until a stress run gives a real limit.
- **Thermal:** no forced pause. Warn at `.serious` and stop at `.critical`.
- **Door matching (HomeConnection):**
  - after the merge, mutual-nearest, parallel, ≤ 35 cm tangential, ≤ 0.6 m centre distance;
  - an unmatched door stays a door on one space, with no connection.
- **Stairs:**
  - a stair space spans two levels. Model it as `STAIR_HALL` with a void on the upper level (P3-6).
  - Let the user split "corridor + stairs" when RoomPlan merges them (P3-4 "separate room?").
- **Chips:** add "Balkon", "Depo" and "Bahçe" (`OUTDOOR`) to the labels.
- **Probe fixes before run 2:** drop or recompute the pre-merge residuals in the structure frame, and record which frame
  each room uses.

## 5. Still open
- Loop closure (rescan of room 1), a second order, the stress run.
- Garden trial (RoomPlan outdoors).
- Tape measurements (P3 test list, section F): needed for absolute accuracy, since this run gives only internal
  consistency.
- B5 retest (section A2).

# M8-01b — field results, 2026-10-21 (two rooms)

**Sources:**
- Raw scans `study-room-kat-1-21-oct-10.23.json` and `leyla-hoca-room-21-oct-10.35.json`, numbers only. The videos
  were not viewed.
- Model `yolox-second-2026-10-all-full`: 150 epochs, 61 classes, Neural Engine, overlay threshold 0.7.
- Tools: `ml/detector-train/tools/analyze_raw_scan.py` on the m7 branch, the mobile `normalizeCapture`, and
  `seed/catalog.json`.

## 1. Speed and heat (good)

| | Study room | Advisor room |
|---|---|---|
| Inference p50 / p95 | 17 / 22 ms | 17 / 22 ms |
| Preprocess p50 | 2 ms | 2 ms |
| Post-process p50 | 89 ms | 89 ms (one 2.7 s spike) |
| Frames inferred / skipped | 279 / 1 | 274 / 2 |
| Scan length | 150 s | 270 s |
| Thermal | 129 s nominal, 30 s fair | 276 s fair (scanned right after the first room) |
| Model load | 3.3 s (first ANE compile) | 0.09 s (cached) |

- Post-processing was the bottleneck. It is fixed in `c11aa9c` (vImage/vDSP decode, 1.4 ms on the Mac at -Onone)
  and still needs a device check.

## 2. Placement: no floor or ceiling hits (code bug, fix pending device check)
- **Every placed detection was a wall hit:** 234 of 234 in the study room, 273 of 273 in the advisor room.
- FLOOR- and CEILING-anchored classes (table, chair, bed, sofa, cabinet, ceiling fan, chandelier) were never
  placed.
- **Box positions are plausible, so orientation is correct:**
  - ceiling items at upright top 0.00–0.14;
  - tables and chairs with upright bottom 0.78–0.99;
  - curtains from the top down to mid-frame.
- **The processed floor polygon is valid:** 4 corners, consistent with the walls.
- **Suspect:** the live room's floor polygon, through `PlacementRoom.contains`.
- **Fixed in `c11aa9c`:**
  - fall back to the wall polygon, and accept hits within a 0.30 m margin;
  - new `placementDebug` counters and live-room samples to confirm the cause on the next scan.
- The same path serves M8-19 manual floor and ceiling marks.
- **Consequence:** no RoomPlan alignment pairs could be measured. RoomPlan found 14 chairs and 4 tables (study),
  and 5 chairs, 4 tables, 2 sofas and 2 storage units (advisor), but no detector chair or table cluster existed to
  pair with them.

## 3. Why the model reported objects that are not in an office or study room

**Detections with score ≥ 0.7, both rooms (frames):**
- painting_frame 195, chair 177, table 146, **bed 144**, cabinet 128, mirror 118;
- **bathtub 100**, potted_plant 99, curtain 93, armchair 89;
- **refrigerator 85**, wardrobe 63, **toilet 59**, ceiling_fan 48, **sink 46**, **microwave 33**;
- television 32, air_conditioner 26.

**Overlap evidence, numbers only.** For each implausible detection with score ≥ 0.5, I looked at the best other
box in the same frame and counted it when IoU was ≥ 0.5:

| Implausible class | n | Same object also called |
|---|---|---|
| bed | 194 | bathtub 60, table 18, sink 17 (30 overlap nothing) |
| bathtub | 136 | bed 53, refrigerator 11, table 7 |
| refrigerator | 133 | wardrobe 30, bathtub 13, mirror 12 |
| toilet | 87 | chair 13, table 12, armchair 7 |
| sink | 76 | bed 17, toilet 8 |
| microwave | 42 | mirror 10, painting_frame 3 |
| television | 42 | painting_frame 10, chair 5 (likely computer monitors; there is no monitor class) |

**Reading:**
1. **Domain shift.**
   - Training was 12 furniture showrooms (bedroom, bathroom and kitchen displays) plus about 10k web photos.
   - The model has never seen a study room or office: rows of desks, office chairs, lockers, whiteboards and
     monitors.
   - It maps them to the nearest showroom concept:
     - long flat desks become bed or bathtub, and the model flips between the two on the same object;
     - tall cabinets or lockers become refrigerator or wardrobe;
     - chair and desk clutter becomes toilet;
     - screens and boards become television, microwave or painting.
2. **Missing classes.** There are no desk, office-chair, monitor, whiteboard or locker classes. The model must put
   these objects in some existing class, and the scores stay high (0.9+) because nothing competes.
3. **Score calibration.**
   - The 150-epoch model is confident on its training domain, so high scores do not transfer as reliability to a
     new domain.
   - The 0.7 threshold was chosen on M42, a showroom.
4. **Prior of the training data.** Showroom frames are dense with beds, bathtubs and kitchens, so those classes
   have strong priors.

**What would fix it, in order of impact:**
1. Add **real home and office frames** to training (test homes, with consent).
2. Add missing classes: desk / office chair map to the taxonomy's `office.desk` and `office.chair`, plus monitor,
   whiteboard and locker. These go to the owner's pending-classes list.
3. Set a per-class threshold from a held-out split.
4. Use RoomPlan context to suppress impossible pairs. For example: no bathtub where RoomPlan says table; no bed in a
   room whose RoomPlan section is not a bedroom.

## 4. Catalogue (seed) gaps: items that cannot be replaced with a product
`seed/catalog.json` has 77 categories and 45 products.

### 4a. RoomPlan objects in these two rooms (saved to the room today)

| RoomPlan → taxonomy key | Catalogue slug | Seed products (with 3D) | Count in rooms |
|---|---|---|---|
| chair → `seating.chair` | sandalye | 2 (2) | 15 |
| chair → `office.chair` | **calisma-koltugu** | **0** | 4 |
| table → `tables.dining` | yemek-masasi | 2 (2) | 6 |
| table → `office.desk` | **calisma-masasi** | **0** | 1 |
| table → `tables.coffee` | sehpa | 2 (1) | 1 |
| storage → `storage.cabinet` | **depolama** (parent) | **0** | 2 |
| sofa → `seating.armchair` | koltuk | 2 (2) | 2 |

### 4b. Plausible detector items, for when detection is saved (M8-09)

| Class → key | Slug | Seed products (3D) |
|---|---|---|
| painting_frame → `decor.wall_art` | tablo | 1 (**0**) |
| potted_plant → `decor.plant` | **bitki** | **0** |
| air_conditioner → `climate.air_conditioner` | **klima** | **0** |
| television (monitors) → `electronics.television` | **televizyon** | **0** |
| ceiling_fan → `climate.ceiling_fan` | **tavan-vantilatoru** | **0** |
| cabinet → `storage.cabinet` | **depolama** | **0** |
| table → `tables` (generic) | **masa-sandalye** (parent) | **0** |
| led_panel → `lighting.ceiling` | **plafonyer** | **0** |
| track_light → `lighting.track` | **ray-spot** | **0** |
| mirror / curtain / chandelier / shelf / armchair / sofa | ayna / perde / avize-sarkit / kitaplik / koltuk / kanepe | 2–3 each |

**Not in the editor at all today:** detector items. By design (§7 deferred) they are logged only, never saved to
the room.

**Unmapped detector classes, which have no catalogue category:** sink (kitchen vs bathroom is ambiguous),
decoration, skirting_board, box, vacuum_cleaner, security_camera, glass_door, trash_can, robot_vacuum,
smoke_detector, kitchen_units, tv_upper_module, cushion, air_cooler.

**Seed priority:**
- **First, these appear in today's rooms:** calisma-koltugu, calisma-masasi, depolama (or a cabinet child), tablo
  (with 3D), bitki, klima, televizyon/monitör.
- **Next:** tavan-vantilatoru, plafonyer, ray-spot, beyaz eşya (buzdolabı, fırın, çamaşır makinesi, bulaşık
  makinesi, mikrodalga), banyo (klozet, küvet, lavabo).

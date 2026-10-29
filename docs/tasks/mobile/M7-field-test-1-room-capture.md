# M7 field test 1 — first real RoomPlan scan (open-plan ground floor of a house)

Date: 2026-10-09, iPhone 17 Pro.

**Sources:**
- the saved room (`rooms` table, source `CAPTURE`, created 2026-10-09 08:41 UTC);
- the owner's 142 s walkthrough video (kept on the owner's Mac, not in the repo);
- the owner's tape measurements.

The raw RoomPlan JSON was lost (see B3 in [M7-qa-status.md](M7-qa-status.md)). The owner-facing analysis page is
https://claude.ai/artifact/TCRrqxgGYGgzGwKdhMWsKb.

## The space
The space is not one room. From the video, it has:
- an entrance corridor with a tiled floor;
- a stair hall with stairs going up and down;
- an open living/dining area with laminate flooring;
- a sunken seating area, two steps (≈ 30 cm) lower;
- a tray ceiling (a 10–15 cm step) with cornices (kartonpiyer);
- a bulkhead/soffit over the corridor opening;
- an American kitchen (tiled floor) behind a pass-through with a bulkhead above it and a peninsula counter.

## What the scan produced
- **Room:**
  - one polygon, 9 vertices, 9.68 × 5.69 m, 50.2 m², ceiling 2.66 m;
  - kitchen, dining, living and the sunken area are all in one room;
  - the corridor and stair hall are left outside (a notch in the polygon).
- **Openings:**
  - 2 doors: 0.65 and 0.76 m;
  - 2 windows: 3.75 m (glass and balcony door merged, sill 0.37) and 1.20 m.
- **Objects:** 36 in total, all boxes: storage 14, table 6, chair 6, sofa 3, stairs 2, and TV, sink, oven,
  dishwasher, refrigerator (1 each).

## Measured against the owner

| What | Scan | Owner | Note |
|---|---|---|---|
| TV wall → kitchen entrance | 6.67 | 6.70 | good |
| Big-window wall (1.20 + 3.20 + 1.15) | 5.69 | 5.55 | good |
| Ceiling (from the sunken floor) | 2.66 | 2.60 | good |
| Step | 0.32 (`stairs` object) | 0.30 | good |
| Coffee table | 0.63 × 0.61 | 0.60 × 0.60 | good |
| Armchairs | 0.67 / 0.77 | 0.80 | −3…−13 cm |
| Sofas (curved) | 2.43 / 2.29 | 2.20 | box of a curved shape |
| TV unit | 2.00 | 1.80 | +20 cm |
| Small window | 1.20 | 1.30 | −10 cm |
| Glass + balcony door | 3.75, one window | 3.20, window + door | curtains hide the frame; the door was not separated |
| Doors (owner measured including the frame) | 0.65 / 0.76 | 0.96 / 0.85 | RoomPlan measures the clear opening; −9 cm is plausible, −31 cm is not |
| Wall between kitchen and corridor | an edge of 1.14 m | 0.33 m thick | walls have no thickness in our room model (the editor draws a fixed 10 cm body outward) |

**Summary of accuracy:**
- room size within 1–3 %;
- furniture within ±10–20 cm;
- openings are the weakest: they are off by 20–55 cm, and openings are merged.

## Findings and root causes

| Finding | Cause | Owner of the fix |
|---|---|---|
| Sunken seating area flattened; its two steps became a `stairs` box | RoomPlan gives one floor plane; it reports a level change only as a `stairs` object. We do not use that signal. | us (capture + room model; `raisedAreas` exist) |
| Staircases up/down became a 1.62 m `stairs` box | RoomPlan object; we draw it as a furniture box | us |
| The kitchen bulkhead became a "storage" box at y = 2.18 m (top at the ceiling); the peninsula became storage | RoomPlan class limits | us: reclassify (a high, thin storage that touches the ceiling is a bulkhead) and let the user correct it |
| The 33 cm wall stub between kitchen and corridor came out as a polygon edge / object | Our normalizer builds the outline from the floor polygon and drops RoomPlan's interior walls; the room model has no wall thickness, no partial walls and no columns | us + the editor (ClickUp [z8tj1hbrua](https://app.clickup.com/t/z8tj1hbrua) "kolon", Arda) |
| Tray ceiling step and soffits missing | RoomPlan has no ceiling detail. `ceilingAreas` / `ceilingFrame` exist only on `feature/editor` | us after `feature/editor` merges |
| Curtained window: 55 cm too wide, the balcony door merged in | RoomPlan; curtains hide the jambs | us: review-screen editing + scanning guidance |
| TV unit back panel → "television" + "storage" | RoomPlan has 16 classes | us: reclassify / user correction |
| Chandelier, spots, paintings, mirror, curtains, rugs, plants, AC unit missing | RoomPlan does not detect these classes at all | us: on-device detection (new requirement) + manual "my items" |
| Wall paint, parquet, kitchen tiles not reflected | RoomPlan has no colour or material. `SceneDocument` has one floor material and wall finishes from a library | us |
| Furniture drawn as grey boxes, not "wrappers" | our M7-01a decision. `ProxyMeshTemplate` (A23, admin-curated, per category with size ranges) exists and is unused by capture | us |
| Captured items cannot be tapped | M7-01a disabled raycast so placement is not blocked | us (editor) |
| Room cannot be renamed inside the editor | correction (2026-10-09): it exists but is hidden: Customise → Customise room → Dimensions tab. The editor menu shows only the design name | us (M7-06d) |
| Raw scan cannot be shared after leaving the review screen | it is kept only in memory | us (P1-1) |

## Code facts
- **`RoomCaptureSerializer.swift`** exports walls, doors (with `isOpen`), windows, openings, objects (category only) and
  floors (polygon corners). It does not export:
  - object `attributes` (iOS 17 sofa/chair/table/storage types);
  - `sections` (kitchen / living / dining labels);
  - `story`;
  - wall `polygonCorners` / curves;
  - confidence.
- **`normalizeCapture.ts`** keeps the largest floor polygon (warns `MULTIPLE_FLOORS`). It assigns openings to outline
  edges and keeps objects inside the polygon. Interior walls are not represented.
- **Scene schema:**
  - `RoomDocument` has `floorPolygon`, one `ceilingHeight`, `openings`, `capturedObjects` (box + category + `visible` +
    `userCorrected` + optional `textureUrl`) and `raisedAreas` (axis-aligned rectangles, positive elevation);
  - `SceneDocument` has `floor` (one `MaterialRef`), `defaultWall`, `walls[]` (`MaterialRef` per wall) and opening
    finishes.

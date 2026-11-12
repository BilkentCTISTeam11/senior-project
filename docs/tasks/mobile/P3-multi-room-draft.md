# P3 — multi-room and multi-storey capture: decisions for the team (draft)

Status: draft, 2026-10-09. No spec is written until the team decides the points below. Context:
[M8-00-plan.md](M8-00-plan.md) (P3 items 13–14), [M7-field-test-1-room-capture.md](M7-field-test-1-room-capture.md).

*Update 2026-11-10: kept as history. The data model (decision 1, option a) and the capture flow (decision 4, option a: one session, `StructureBuilder`) were taken and built: see [P3-0-home-model.md](P3-0-home-model.md) and [P3-2-multi-room-capture.md](P3-2-multi-room-capture.md). The design scope (decision 3) is decided in [P3-00-vision.md](P3-00-vision.md) §9 (all scopes). The current plan and status are in [P3-00-vision.md](P3-00-vision.md); open items are in [P3-open-items.md](P3-open-items.md).*

## Why
- The first real scan was an open-plan ground floor. It held a corridor, a stair hall, a living/dining area, a sunken
  seating area and a kitchen.
- Our model holds one room with one flat floor, so most of that space was flattened or cut off.
- The owner's goal is a faithful twin of whole homes, villas included.

## What exists
- **RoomPlan (iOS 17+, no newer API in the iOS 27 SDK):**
  - `StructureBuilder.capturedStructure(from: [CapturedRoom])` merges rooms into a `CapturedStructure`. That
    structure holds rooms, walls, doors, windows, openings, objects, floors and sections, each with a `story` index.
  - Rooms scanned one after another in one continuing ARSession share a world frame.
  - Separate sessions must relocalise before they can be merged.
- **Our model:**
  - `RoomDocument` holds one `floorPolygon` (≤ 40 vertices), one `ceilingHeight`, openings on outline edges,
    `capturedObjects` (≤ 150) and at most one raised area.
  - A `SceneDocument` (design) belongs to one room. Walls are a fixed 10 cm body drawn outward.
  - Request bodies are capped at 100 kB.
- **Web editor:** one room per scene. `feature/editor` adds ceiling areas, ceiling frame, cut openings and replace.

## Decisions needed
1. **Data model.** Choose one:
   - **(a)** A `Home` (or `Floorplan`) entity with levels (elevation) and rooms, each room keeping a `RoomDocument`
     plus a transform. This needs a schema v2 and a migration for designs.
   - **(b)** One multi-polygon room document.

   Recommendation: (a). It keeps today's rooms valid as one-room homes.
2. **Editor scope and owner** (Q2):
   - a level switcher, several rooms in one scene, shared walls with thickness, stair voids, doors between rooms;
   - who owns this on the web side, and when.
3. **Design scope:** is a design per room (today) or per home? Can products span rooms? How do quotas and inquiries
   count?
4. **Capture flow.** Choose one:
   - **(a)** Scan room by room in one session and merge with `StructureBuilder`, which needs a new native flow.
   - **(b)** Separate scans merged later by relocalisation.

   Recommendation: (a), because it is Apple's supported path.
5. **Limits and performance:**
   - vertex, object and body-size limits for a whole floor;
   - the WebView frame budget on mid-range phones (30 fps in Low Power Mode today).
6. **Manual "my items"** (P3-14): things still unrecognised (and classes the M8 detection spike rejects) are placed by
   hand. They do not count toward vendor analytics (Q3; default no).
7. **Floor zones:**
   - RoomPlan sections give only a label and a centre point.
   - Zones with their own material (kitchen tiles, parquet) need zone polygons and an editor feature.
   - This was moved here from M8.
8. **Catalogue:**
   - categories for white goods, air conditioners, curtains and spots are missing;
   - who manages the mapping from catalogue categories to capture categories (a proposed `Category.captureKey`)?
9. **Legal:** detector weights trained on Objects365 (academic-only) can ship only after legal review. M8 plans a
   licence-clean path.
10. **Timeline and owners** (Q2).

# P3-8a — Building model: buildings, building levels, homes as units (spec)

Status: spec, rev 1, 2026-11-14. Part of [P3-8-00-buildings-plan.md](P3-8-00-buildings-plan.md). The owner took the
recommendations of P3-8-00 §3 on 2026-11-14 (one owner, a building is one unit with at most 50 homes and none on the
free plan, an optional north angle); the sections marked **[D1]**, **[D2]**, **[D4]** follow them. Architect reviews pending.

## 1. Goal

- A user creates a **building** (apartment block, residence, office, mall, villa as a one-unit building is not needed:
  a villa stays a home).
- The building has **building levels** (floors with a nominal elevation and storey height), including basements.
- The user's **homes** become the building's **units** (a flat, a shop, an office), each placed on a building level at a
  position and rotation inside the building.
- The building view shows the units as stacked footprints per building level, rotatable and zoomable, **display only**;
  zooming in opens a unit (the existing home overview), and from there a room (owner decision 8).

## 2. Non-goals

- Automatic placement of a unit in the building (no scan relates two homes; P3-8-00 §5).
- A facade or roof (P3-9). The P3-1c exterior probe is not run.
- Common areas (owner decision 2), shared stair cores, lifts between units.
- Units owned by other users **[D1]**.
- Copying a level (P3-8b).

## 3. Current state (verified, main 534f7591)

- `Home { id, userId, name?, deletedAt }`, `HomeLevel { homeId, name, sortOrder, elevation, captureManaged }`,
  `HomeSpace { homeId, levelId, roomId (unique), kind, x, z, rotationY, elevation, placed, scanPose, ... }`,
  `HomeConnection` (`apps/api/prisma/schema.prisma:1696-1829`).
- Home frame: metres, Y up, `home = R_y(rotationY)·local + (x, levelElevation + spaceElevation, z)` (P3-0 §2).
- Locking: rows `FOR UPDATE` in id order when two homes are touched (`homes.service.ts`, move at :629); a room delete
  soft-deletes its home when it was the last live space (`afterRoomDeleted`, :390).
- Reads: the home read uses a slim SQL (`roomGeometries`, :178) for room geometry, not whole documents.
- Quota: a home is one unit, 30 rooms per home; `assertUser('room.create')` (`entitlements.service.ts:119`).
- P3-3d layout mode (web and phone) places spaces inside a home by hand (drag, 1° and 90° turns, snaps, undo, one
  atomic save, 409 reconcile).

## 4. Data model (Prisma, additive)

```prisma
enum BuildingKind { RESIDENTIAL  COMMERCIAL  MIXED  OTHER }
enum UnitKind     { FLAT  SHOP  OFFICE  STORAGE  OTHER }

model Building {
  id         String   @id @default(uuid(7))
  userId     String   @map("user_id")          // [D1] one owner
  name       String
  kind       BuildingKind @default(RESIDENTIAL)
  northAngle Float?   @map("north_angle")      // [D4] radians, plan +z to north; null = unknown
  createdAt, updatedAt, deletedAt               // as Home
  user   User @relation(...onDelete: Cascade)
  levels BuildingLevel[]
  homes  Home[]
  @@index([userId]) @@map("buildings")
}

model BuildingLevel {
  id          String @id @default(uuid(7))
  buildingId  String @map("building_id")
  name        String                          // "Zemin", "1. Kat", "-1"
  sortOrder   Int    @map("sort_order")       // 0 = lowest
  elevation   Float                           // finished floor, building frame, metres, |e| <= 500
  storeyHeight Float @map("storey_height")    // floor to floor, 2.0 .. 10.0
  building Building @relation(...onDelete: Cascade)
  homeLevels HomeLevel[]
  @@index([buildingId]) @@map("building_levels")
}
```

Additions to existing models (all nullable, no backfill):

- `Home.buildingId String?`, `Home.unitKind UnitKind?`, `Home.unitLabel String?` ("Daire 5", "B-12"),
  `Home.northAngle Float?` **[D4]**, and the unit's placement in the building frame: `Home.bx Float?`, `Home.bz Float?`,
  `Home.bRotationY Float?` (home frame → building frame, a rigid 2D transform; null while the unit is not placed).
- `HomeLevel.buildingLevelId String?`: which building level a home level sits on. The home level's own `elevation`
  stays in the home frame; the building frame elevation of a home level is the building level's `elevation`.

Rules (validated in the service, not only the schema):
- A home belongs to at most one building; only a home of the building's owner can be added **[D1]**.
- A home in a building has every live home level mapped to a **distinct** building level of that building, preserving
  `sortOrder` (a duplex flat spans two consecutive building levels; a villa-like unit spans several).
- Mapping changes keep the home's own data unchanged: a home in a building is still a valid home on its own.
- `deletedAt` on a building does **not** delete its homes: they are detached (`buildingId = null`, placement cleared,
  `buildingLevelId = null`) in the same transaction. A home's soft delete detaches it from the building.
- Limits: at most 50 homes per building and 60 building levels **[D2]**; a building counts as one unit for the plan
  quota; the free plan creates no building **[D2]**.

## 5. API

| Endpoint | Does |
|---|---|
| `GET /buildings` | the user's buildings with level and unit counts |
| `POST /buildings` | create with name, kind; optional first levels |
| `GET /buildings/:id` | building, levels, units: per unit its id, name, label, kind, placement, level mapping and a **footprint** per building level (union outline of its placed spaces, home frame → building frame), never room documents (vision §4) |
| `PATCH /buildings/:id` | name, kind, north angle; `baseUpdatedAt` for 409 like homes |
| `POST /buildings/:id/levels`, `PATCH`, `DELETE .../levels/:levelId` | levels; deleting a level with mapped home levels is refused (409 with the units) |
| `PUT /buildings/:id/units` | the whole unit layout in one atomic write: add or remove homes, level mapping, placement (like `PUT /homes/:id/placements`) |

- Footprint per unit and building level is computed server-side from the slim geometry read (`roomGeometries`) and
  cached on read only (no stored copy to go stale). Size bound: at most 64 vertices per footprint after simplification
  (5 cm), so 50 units × 60 levels stays far below the body limit; the response is paged by level when it would pass
  500 kB (estimate in the review).
- Locks: a unit layout write locks the building row, then the homes `FOR UPDATE` in id order; a room write keeps
  locking only its home (a building read may see a footprint one write old; acceptable for display).
- `GET /homes/:id` gains `building?: { id, name, unitLabel, levelMap }` so the home overview can offer "Binaya dön".

## 6. Placement of a unit (by hand)

- Reuses the P3-3d layout mode at building scale: units instead of rooms, drawn as their footprints on the chosen
  building level, drag, 1° and 90° turns, nudges, undo, one atomic save (`PUT /buildings/:id/units`), 409 reconcile.
- Snaps: unit outline to unit outline (shared party wall, 0.10–0.40 m gap accepted as a wall), unit outline to the
  building's other units on the levels above and below (stacking: the same flat type on several floors aligns), and
  90° grid. No snap to a facade (none exists until P3-9).
- A unit spanning several building levels moves as one (all its levels share one transform).
- Overlap of two units on one building level is shown and saved with a warning, like room overlaps (P3-6n spirit),
  never silently corrected.
- When P3-9 brings an exterior footprint, placement gains "fit inside the facade" as a constraint; not here.

## 7. Views

- **Building overview** (web and phone): building levels as slabs, each unit's footprint extruded to its storey height
  in a neutral colour per unit kind, unit labels; rotate and zoom; tap a unit → its home overview (existing P3-3e);
  a level selector isolates one building level (same stage model as the home overview). Display only.
- **My homes** list: buildings appear as their own cards with their units listed under them; a home not in a building
  stays as today.
- Performance: the building overview draws footprints only (one extruded polygon per unit and level, instanced
  materials). Budget check: 50 units × 8 levels on a mid-range phone at 30 fps (vision §4) is part of the test plan.

## 8. Privacy

- Single owner **[D1]**: nothing of another user is ever shown or linked.
- No address, no coordinates; the north angle is a relative angle, not a location.
- Share and export: a shared home does not reveal its building or sibling units; a building is not shareable in v1.

## 9. Tests

- Schema and service: limits, mapping rules (distinct building levels, order kept), detach on building delete and on
  home delete, 409 on stale `baseUpdatedAt`, a refused level delete with mapped units, the owner rule.
- Footprint: union of placed spaces per level, simplification bound, unplaced spaces left out, home → building
  transform (round trip).
- API e2e: create a building, add two homes, place them on two levels, read without room documents (assert the body
  holds no `document` key), delete the building and check the homes survive.
- Web and phone: building overview renders the footprints, tap opens the home, layout mode save and undo.
- Performance: synthetic 50 × 8 building on a phone and in the web overview.

## 10. Open points

- **[D1] [D2] [D4]** owner decisions (P3-8-00 §3).
- Whether a villa may also be a one-unit building (to place it on a plot later in P3-9) or the plot belongs to the home.
- Unit areas for a developer's table (net per unit): reuse P3-8c's net area table per home; gross needs P3-9.
- Joining a building another user created (option B): its own phase.

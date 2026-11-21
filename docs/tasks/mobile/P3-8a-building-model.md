# P3-8a — Building model: buildings, building levels, homes as units (spec)

Status: spec, rev 2.3, 2026-11-14 (second architect pass applied, §13) (rev 2.1 plus M9's independent review: quota formula, composite key, ETag, CSV wording). Part of [P3-8-00-buildings-plan.md](P3-8-00-buildings-plan.md). The owner took the
recommendations of P3-8-00 §3 on 2026-11-14 (one owner, a building is one unit with at most 50 homes and none on the
free plan, an optional north angle). Rev 1 was reviewed by a software architect ("rework": locks, mapping rule, delete,
quota, footprint cost) and a building architect (unit identity, level kinds, mezzanines, unit schedule); rev 2 is the
rework (§12).

## 1. Goal and audience

- **Audience:** completed buildings whose flats or shops have been scanned (an owner with several flats, an architect
  or a developer documenting a finished project). An unbuilt development has no scans and is out of scope.
- A user creates a **building** (apartment block, residence, office, mall). A villa stays a home.
- The building has **building levels**: basement, ground, normal floors, roof floor, terrace.
- The user's **homes** become the building's **units** (flat, shop, office, storage, parking, common area, technical
  room), each placed by hand on its building level(s).
- The user gets a **unit schedule** (no, block, floor, type, net m², open-area m²) and a **building view** (stacked
  footprints, display only) from which a unit opens in the existing home overview (owner decision 8: building → flat →
  room by zooming).

## 2. Non-goals

- Automatic placement of a unit (no scan relates two homes; P3-8-00 §5).
- A facade, a roof or building dimensions (P3-9; the overview is labelled "yaklaşık yerleşim").
- Common areas scanned (owner decision 2); shared stair cores and lifts between units.
- Units of other users (owner decision 1).
- Copying a level (P3-8b), a combined building plan export (by-hand placement is not survey-grade; P3-8c exports per
  home only).
- In v1 of this spec: phone building view and phone layout mode (web first), stacking snaps (§6).

## 3. Current state (verified, main 534f7591)

- `Home`, `HomeLevel`, `HomeSpace`, `HomeConnection` (`apps/api/prisma/schema.prisma:1696-1829`); home limits
  `HOME_LIMITS = { levels: 20, spaces: 200, connections: 600, rooms: 30 }` (`homes.rules.ts:7`).
- Home locks: the general home lock is an UPDATE that bumps `Home.updatedAt` (`homes.service.ts:315-330`), so every
  open home editor sees a 409 after it. Moving a space between homes locks both homes `FOR NO KEY UPDATE` in id order
  (`:629-658`; `FOR UPDATE` deadlocks with design inserts through `designs.home_id`).
- Homes are soft-deleted in three places: `sweepUser` (`:303`, bulk), `afterRoomDeleted` (`:393`, last live space) and
  `moveSpace` (`:697`). Capture creates, deletes and re-ranks capture-managed levels
  (`home-capture.service.ts:319, 399, 417`); users add, remove and reorder levels.
- Quota: `rooms.used` counts **distinct live homes** (`entitlements.service.ts:317-323`); premium plans allow 10, the
  free plan 1 (`bootstrap/plans.ts`); the room-create path is `assertRoomCreate` (`:157`).
- `roomGeometries` (`homes.service.ts:178`) reads openings, structures and stair objects per room: too heavy for a
  building of hundreds of rooms.
- `offset.ts` and `unionMulti` exist in scene-engine (outline closing, §5).
- There is no "shared home": sharing is a design-copy invite (`sharing.service.ts:337-365`); there is no home copy.

## 4. Data model (Prisma, additive; nothing on `Home` or `HomeLevel`)

Building data lives in its own tables, so a home write never touches a building row and a building write never bumps
`Home.updatedAt` (no 409 storms in open home editors).

```prisma
enum BuildingKind      { RESIDENTIAL  COMMERCIAL  MIXED  OTHER }
enum BuildingLevelKind { BASEMENT  SEMI_BASEMENT  GROUND  NORMAL  MEZZANINE  ROOF_FLOOR  TERRACE  ATTIC }
enum UnitKind          { FLAT  SHOP  OFFICE  STORAGE  PARKING  COMMON  TECHNICAL  OTHER }

model Building {
  id         String  @id @default(uuid(7))
  userId     String  @map("user_id")
  name       String
  blockName  String? @map("block_name")      // "A Blok"
  kind       BuildingKind @default(RESIDENTIAL)
  northAngle Float?  @map("north_angle")     // §7 convention
  createdAt  DateTime @default(now()) @map("created_at")
  updatedAt  DateTime @updatedAt @map("updated_at")
  user   User @relation(fields: [userId], references: [id], onDelete: Cascade)
  levels BuildingLevel[]
  units  BuildingUnit[]
  @@index([userId]) @@map("buildings")
}

model BuildingLevel {
  id         String @id @default(uuid(7))
  buildingId String @map("building_id")
  name       String                            // "Zemin", "1. Kat", "-1"
  kind       BuildingLevelKind @default(NORMAL)
  sortOrder  Int    @map("sort_order")         // 0 = lowest
  elevation  Float                             // finished floor, building frame, m, |e| <= 500
  building   Building @relation(fields: [buildingId], references: [id], onDelete: Cascade)
  unitLevels BuildingUnitLevel[]
  @@index([buildingId]) @@map("building_levels")
}

model BuildingUnit {
  homeId     String  @id @map("home_id")        // a home is in at most one building
  buildingId String  @map("building_id")
  kind       UnitKind @default(FLAT)
  unitNo     String? @map("unit_no")            // daire / kapı no, unique per building when set
  bbNo       String? @map("bb_no")              // bağımsız bölüm no (kat irtifakı / mülkiyeti), optional
  deedGrossArea Float? @map("deed_gross_area")  // user-typed tapu brüt alanı, m², display only
  // Placement: home frame -> building frame. All three set or all three null (CHECK).
  bx         Float?
  bz         Float?
  bRotationY Float?  @map("b_rotation_y")
  by         Float   @default(0)                // vertical offset: building elevation of home-frame y = 0
  createdAt  DateTime @default(now()) @map("created_at")
  updatedAt  DateTime @updatedAt @map("updated_at")
  home     Home     @relation(fields: [homeId], references: [id], onDelete: Cascade)
  building Building @relation(fields: [buildingId], references: [id], onDelete: Cascade)
  levels   BuildingUnitLevel[]
  @@index([buildingId]) @@map("building_units")
}

model BuildingUnitLevel {
  homeLevelId     String @id @map("home_level_id")
  homeId          String @map("home_id")
  buildingLevelId String @map("building_level_id")
  unit          BuildingUnit  @relation(fields: [homeId], references: [homeId], onDelete: Cascade)
  homeLevel     HomeLevel     @relation(fields: [homeLevelId], references: [id], onDelete: Cascade)
  buildingLevel BuildingLevel @relation(fields: [buildingLevelId], references: [id], onDelete: NoAction)
  @@index([buildingLevelId]) @@map("building_unit_levels")
}
```

(`Home` gains the back-relation Prisma needs. `HomeLevel` gains the back-relation and **one unique index**
`@@unique([id, homeId])`, the target of the composite foreign key `BuildingUnitLevel (homeLevelId, homeId) → home_levels
(id, home_id)`; in the Prisma block above that relation is written `fields: [homeLevelId, homeId], references: [id,
homeId]`. No columns are added to either model.)

**Migration** (timestamped after main's `20261113120000_capture_evidence` and after M9's `20261114…` ones, e.g.
`20261116…`; re-checked at each merge, see `P3-prep-merge-readiness.md`): the four tables and enums; the unique index on
`home_levels (id, home_id)`; raw SQL for the placement CHECK (`bx`, `bz`, `b_rotation_y` all null or all set) and the
partial unique index on `building_units (building_id, unit_no) WHERE unit_no IS NOT NULL`.

**Rules** (service-validated):
- **Level mapping**: many home levels may map to one building level (split levels, a raised area level, a mezzanine
  inside a shop's storey); the mapping is **monotone** in `sortOrder`. A home level without a mapping is shown with a
  warning in the building view, never blocked. Capture adding, deleting or reordering a home's levels needs no
  building write: a deleted home level drops its row by cascade; a new one is unmapped until the user maps it.
- **Height**: a unit's building elevation is `by + homeLevel.elevation + space.elevation`. When a mapped home level
  differs from its building level's elevation by more than 0.10 m the view warns ("kat yüksekliği uyuşmuyor").
  Storey height is not stored: it is `elevation[i+1] − elevation[i]`. A scanned clear height above the storey height
  minus 0.20 m warns (slab thickness, verify the figure).
- **Mezzanine and double height**: a building level of kind MEZZANINE may overlap the storey of the level below; a unit
  whose spaces are taller than its storey marks the level above as void over its footprint, except where the unit has a floor of its own on that level (2026-11-16: a duplex's overlaps over its own upstairs are real) (no overlap warning in the void).
- **Deletion**: deleting a building is a **hard** delete that cascades to its units and mappings; the homes stay
  untouched. **Account deletion hard-deletes the user's buildings** (`account-deletion.service.ts` anonymises the user
  and soft-deletes rooms but never deletes the user row, so the `User → Building` cascade would not fire; building
  names, unit numbers and deed areas must not survive account deletion; an e2e test covers it). A home that is soft-deleted (any of the three sites) is simply not read: building reads join live homes
  (`home.deletedAt IS NULL`); its unit row stays, shown as "kaldırıldı". No hook in the three delete sites. Every unit add, PATCH or DELETE on a building
  first deletes the unit rows whose home is soft-deleted, so they neither count toward the 50-unit cap nor hold a
  `unit_no`. Unit add takes the home `FOR SHARE` to check ownership and liveness; PATCH unit does not read the home.
- **Copies**: nothing copies building data (design copies, future home copies).
- **Limits**: 50 units per building, 40 building levels, unit numbers unique per building.
- **Integrity**: a `BuildingUnitLevel`'s `homeId` must equal its home level's `homeId` (checked in the service on every
  write, and by a composite foreign key `(homeLevelId, homeId)` → `home_levels (id, home_id)` with a unique index on
  that pair). `onDelete: NoAction` on the building level (checked at the end of the statement) lets a building's hard
  delete cascade in any order; deleting a single level with mappings is refused by the service first.
- **Level order**: `sortOrder` is not unique in the database (a reorder writes several rows); the service rewrites the
  whole order of a building in one transaction and checks it is a permutation.

## 5. API (web first)

| Endpoint | Does |
|---|---|
| `GET /buildings` | the user's buildings with level and unit counts |
| `POST /buildings` | create (name, block, kind; optional first levels); quota check (§8) |
| `GET /buildings/:id` | building, levels, units (home id, name, kind, unit no, bb no, placement, level mapping, live or removed) and the **unit schedule** (§6); never room documents |
| `GET /buildings/:id/footprints?levelId=` | footprints of every placed unit on one building level, with an `ETag` (§5.1) |
| `PATCH /buildings/:id` | name, block, kind, north angle; `baseUpdatedAt` → 409 |
| `POST/PATCH/DELETE /buildings/:id/levels…` | levels; deleting a level with mappings is refused (409 with the units) |
| `POST /buildings/:id/units` | add a home (409 when it is in another building; 422 when not the user's) |
| `PATCH /buildings/:id/units/:homeId` | kind, numbers, deed area, placement, `by`, level mapping, in one write |
| `DELETE /buildings/:id/units/:homeId` | remove the home from the building (the home stays) |

**5.1 Footprints.** Per unit and building level: the outline of the unit's placed spaces on the home levels mapped to
that building level. Source: the `rooms.floor_polygon` column (written together with `document` by the room update;
no detoasting of `document`), joined from `home_spaces` to live rooms (`deleted_at IS NULL`, `placed`), OUTDOOR spaces
left out. Separately scanned rooms leave 0.10–0.40 m gaps, so the outline is closed first with `closeRings(mp, 0.25)`
(`offsetRing.ts`: offset, union, offset back; when polygon-clipping fails on every grid it throws, so the same fallback
as `levelOutline` in `homeShell.ts` applies: the grow-only outline) and simplified with `simplifyRing(ring, 0.05, 3)` (the
default `minVertices` is 200; the cap loop passes 3): when more than 64 vertices remain the tolerance doubles until it
fits, the vertex cap wins. **Cache** (per process; production runs one API container, `infra/docker-compose.prod.yml`;
with more instances each keeps its own, which stays correct because the key carries the version): the closed outline is
cached per `(homeId, home.updatedAt, homeLevelId)`; the endpoint reads the level mapping fresh and unions the cached
outlines per building level. `lockRoomHome` bumps `home.updatedAt` for every floor-polygon change (room update l.451,
remove l.872, origin shifts); the worker writes only `capture_status` and `capture_report`; **any new floor-polygon
writer must call `lockRoomHome`** (a test asserts it for the existing writers). The `ETag` is the hash of, per unit: its
`home.updatedAt`, `BuildingUnit.updatedAt` and the sorted mapping tuples (mapping rows have no `updatedAt`); every PATCH
unit therefore also touches the unit row. Footprints are returned in each unit's home frame; the client applies the
placement. `If-None-Match` answers 304.

**5.2 Locks.** One global order: building row, then home rows in id order, then the user row. Building writes take
`FOR NO KEY UPDATE` on the building and never lock homes, except unit add/remove, which reads the home `FOR SHARE` to
check ownership and liveness. Home writes never lock buildings. A footprint read may be one write old; it is display
only.

**5.3 Shapes** (first slice):
- `GET /buildings/:id` → `{ building, levels[{id,name,kind,sortOrder,elevation}], units[{homeId, name, kind, unitNo, bbNo,
  deedGrossArea, placement: {bx,bz,bRotationY}|null, by, mappings[{homeLevelId, buildingLevelId}], removed}], schedule:
  {rows[], totals} }`; the schedule is computed server-side from P3-8c's net area definition (never from room documents:
  the API reads the polygons and structures it needs through slim queries) and the same rows feed the CSV.
- `POST /buildings` `{ name, blockName?, kind, levels?: [{name, kind, elevation}] }`.
- `PATCH /buildings/:id/units/:homeId` `{ baseUpdatedAt, kind?, unitNo?, bbNo?, deedGrossArea?, by?, placement?: {bx,bz,
  bRotationY}|null, mappings?: [...] }`: `mappings` is replace-all, `placement` is the whole triple or `null`,
  `baseUpdatedAt` is the unit's (409 on mismatch). A mapping insert that hits a foreign-key error (23503, a home level
  removed concurrently) answers 409.
- `PUT /buildings/:id/levels/order` `{ levelIds: [...] }`: a permutation of the building's levels (whole-order rewrite).
- Level delete with mappings: 409 `{ code: 'LEVEL_HAS_UNITS', units: [{homeId, name}] }`.

## 6. Unit schedule

Per unit: Blok | Bağımsız bölüm / daire no | Kat (building levels it spans) | Tür (unit kind, and the home's room
summary such as "3+1" from its room types) | Net m² (sum of the unit's rooms, P3-8c's definition) | Açık alan m²
(OUTDOOR spaces) | Tapu brüt (user-typed, if any) | Not (unplaced rooms, removed, unmapped level). Totals per level and
for the building, "ortak alanlar dahil değil". Web table, CSV download; the wording rules of P3-8c §8 apply ("taramadan
net alan", not a deed area).

## 7. Placement and the building view (web)

- Layout mode at building scale, reusing the P3-3d mechanics: units instead of rooms, drawn as their footprints on the
  chosen building level; drag, 1° and 90° turns, nudges, undo; save per unit (`PATCH …/units/:homeId`).
- Pivot: the unit's footprint centre on its lowest mapped level; stored as the origin-based transform. A new unit
  starts at `bRotationY = −homeViewAngle(home)` so its walls are square to the building grid.
- Snap: unit outline to unit outline on the same building level when the gap is 0.15–0.40 m (default 0.20 m, shown as
  a party wall); 90° grid. Stacking snaps (align with the unit above or below) come later.
- Overlaps of two units on one building level: shown and saved with a warning.
- **North angle** (owner decision 4): radians, measured counter-clockwise **in plan view** from the building frame's −z
  axis (the plan's "up") to north. Standalone homes keep their own north angle (`homes.north_angle`, added in the same migration as 8c-1's outer wall
  thickness so there is one `homes` migration); once a home is a unit, the
  building's angle is used and the home's is ignored.
- Building view: building levels as slabs, units as extruded footprints in a neutral colour per unit kind, unit numbers;
  rotate and zoom; a level selector isolates one level; tap a unit → its home overview. Labelled "yaklaşık yerleşim".
- Budget: a synthetic 50 units × 8 levels must hold 30 fps in the web view on a mid-range laptop and be measured on a
  phone browser (vision §4).

## 8. Quota (owner decisions 1 and 2)

- `PlanDefinition.buildingQuota` (free 0, premium 3: confirmed by the owner 2026-11-14) and a new user action
  `'building.create'` checked under the user lock, after any home lock, like `assertRoomCreate`.
- "A building counts as one unit": today `rooms.used` is `count(DISTINCT COALESCE(s.home_id, r.id))` over live rooms
  (`entitlements.service.ts:317-323`), which also counts legacy rooms that have no home. The building version is
  `count(DISTINCT COALESCE(bu.building_id, s.home_id, r.id))` with `LEFT JOIN building_units bu ON bu.home_id = s.home_id`,
  still over live rooms (a soft-deleted home's unit row stays, but its rooms are deleted, so it adds nothing). An e2e
  test covers a legacy home-less room, a home in a building, a home in two states (in and out of the building). Consequence the owner should see: a building of 50 homes ×
  30 rooms is one unit, up to 1 500 rooms; the cap of 50 homes per building and 30 rooms per home bound it.
- With `buildingQuota` 0 (a downgrade) existing buildings stay readable and editable; `building.create` is blocked. The
  SQL change is made once, at the single call site `countRoomUnits`, which also feeds the displayed `rooms.used`. The free
  plan's default is `PLAN_FREE_USER_ROOMS = 3` (not 1).
- Removing a home from a building, or deleting a building, makes its homes count again; when that goes over the plan,
  nothing is deleted, but creating new rooms or homes is blocked until under the limit (as a downgrade does today).

## 9. Privacy

- One owner: nothing of another user is ever shown or linked.
- No address, no coordinates, no ada/parsel; the north angle is relative. Unit and bağımsız bölüm numbers and the deed
  area are typed by the owner about his own property and shown only to him.
- No building data in design sharing, in P3-8c files or in any copy. The one export that carries building data is the
  unit schedule CSV (§6), owner-only.

## 10. Tests

- Schema/service: placement all-or-nothing (CHECK), monotone many-to-one mapping, unmapped level warning, capture
  re-ranking needs no building write, cascade on building delete with homes untouched, removed homes read as removed,
  unit number uniqueness, add a home that is in another building (409), level delete with mappings (409), limits.
- Locks: concurrent unit add and room move between homes, concurrent building write and home edit (no 409 on the home,
  no deadlock), under a test that runs them in parallel.
- Quota: building create on free (refused), the COALESCE count, removal making homes count again.
- Footprints: closing the gaps (two rooms 0.2 m apart become one outline), vertex cap, cache invalidation by a room
  write, ETag changes, floor-polygon-only query (assert no `document` in the response).
- Schedule: sums, open area separate, unplaced rooms noted, the wording. `GET /buildings/:id` and the schedule never
  read room documents (assert no `document` key in the response), because a premium user can reach about 4 500 rooms
  (3 buildings × 50 homes × 30 rooms, plus homes of their own).
- Web: building view, tap to home overview, layout mode save and undo, overlap warning; performance on 50 × 8.

## 11. Open points

1. ~~Premium building quota number~~ decided: 3 per premium plan.
2. Whether a villa may be a one-unit building later, so P3-9 can put it on a plot.
3. Phone building view and layout mode: after the web version is in use.
4. Joining another user's building (owner option B): its own phase.

## 13. First slice (what is built first) and what is deferred

Built first: the four tables and the migration; building, level and unit CRUD with the shapes of §5.3; the schedule JSON
and CSV; the footprints endpoint with the cache and ETag; account-deletion cleanup; the quota change; a read-only web
building view (levels as selectable slabs drawn in plan from the footprints, units labelled, a unit opens its home) and a
plain unit form with placement as numeric x / z / rotation fields. Deferred: layout-mode dragging and snapping, the 3D
extruded view and its 30 fps budget, mezzanine and clear-height warnings, the "3+1" summary, the UI of `bbNo` and deed
fields (the API carries them), the phone.

## 12. Review record (rev 1 → rev 2.3)

Rev 2.3 (second architect pass): footprint cache per home level with a fresh mapping read and a version-complete ETag;
source `rooms.floor_polygon`, `closeRings` with the grow-only fallback and `simplifyRing(…, 3)`; account deletion hard-
deletes buildings; soft-deleted unit rows cleaned on every unit write; downgrade rule and the single quota call site;
response and request shapes; a first slice.


Rev 2.1 (orchestrator's check): `NoAction` instead of `Restrict` so a building delete cascades in any order; no unique
`sortOrder` (whole-order rewrite); the home of a unit level must be the unit's home (composite key); the footprint cache
is per process. A second software-architect pass on rev 2.1 is required before building P3-8a.


Software architect, "rework": building columns on `Home`/`HomeLevel` → own tables, no home lock, `FOR NO KEY UPDATE`,
one global lock order (§4, §5.2); the strict mapping rule broke on capture, split levels and duplexes → monotone
many-to-one with `by`, unmapped is a warning, storey height derived (§4); delete at three sites, no restore → hard
delete with cascade, reads join live homes (§4); quota contradiction → named mechanism and the COALESCE count (§8);
footprint cost, gaps, vertex cap vs tolerance, 20 home levels, paging → floor-polygon query, gap closing, cap wins, per
level endpoint with ETag, a defined cache (§5.1); PUT semantics, pivot, two north angles, angle convention → per unit
endpoints, 409 rules, pivot and start rotation, one north rule (§5, §7); no shared homes exist (§3, §9); scope cut to
web first (§2).
Building architect: unit identity (block, daire no, bağımsız bölüm no, deed area) (§4); level kinds, derived storey
height, mezzanine and double height, clear height check (§4); unit schedule in v1 and the audience (§1, §6); party
wall snap 0.15–0.40 m, "yaklaşık yerleşim" (§7); north rule (§7); unit kinds for common, parking and technical (§4);
no combined building plan export (§2).

## Rev 3: build plan for the deferred parts (2026-11-15)

Status: plan, for the architect pass and then the slices below. The owner wants every item of the §13 "Deferred" list built, plus three
items the first-slice review found missing and that §13 never listed: the **elevation-mismatch warning** (§4 "Height"), the **north-angle UI**
and the **default rotation of a new unit** (§7 "Pivot", `−homeViewAngle(home)`), and the **schedule counting overlapping rooms once**
(the schedule's own `SCHEDULE_AREA_BASIS_NOTE` says it applies none). Built since rev 2.3: `apps/api/src/buildings` (CRUD, schedule,
`footprints` with ETag), `apps/web/src/buildings/*`, `pages/BuildingsPage.tsx`, `BuildingPage.tsx`. Nothing in this section changes the data
model of §4 (no migration); the only schema-visible changes are additive response fields and two endpoints (§R3.4).

### R3.1 What the code does today (verified 2026-11-15, branch `feature/p3-4-6q`)

1. **Footprints are not enough for extrusion.** `BuildingsService.footprints` returns per unit `{homeId, placement, by, fallback, outline}` for
   **one** building level (`readLevelFootprint` reads `rooms.floor_polygon`, `home_spaces.x/z/rotation_y`, nothing vertical). There is no Y
   anywhere: `GET /buildings/:id` carries `BuildingLevelView.elevation` and the unit's `by`, but `UnitMappingView` has ids only, so the client
   cannot know `homeLevel.elevation` or `space.elevation`, and no ceiling height is returned. A 3D view of N levels would also need N requests.
   `rooms.ceiling_height` is a plain `NOT NULL` column (`schema.prisma` Room), so heights need no document read.
2. **Where a unit level's storey height comes from today.** Nowhere stored (§4: storey height = `elevation[i+1] − elevation[i]` of the
   building levels). The unit's own floor is `by + homeLevel.elevation + space.elevation`; `homeShell.ts` takes the level floor as
   `lowerMedian` of the indoor, non-`STAIR_HALL` rooms' `y0` (`homeShellMeshes`, `floorY`), which the plan reuses.
3. **`homeShellMeshes` is the wrong tool for a unit.** It takes a full `DollhouseInput` (every room's openings, structures, stairs:
   `addOpenings`, `safeStairs`, `homeLevelGrounds`), i.e. the room documents the building view must never load (vision §4,
   §5.3 "never room documents"); it is also built for one home (≤ 5 000 triangles for 17 rooms, P3-3e §8.1), 50 homes would be ~150k
   triangles with windows and doors nobody sees from outside. Two face conventions exist: `levelOutline`/`outlineOf` grow rooms by
   `WALL_THICKNESS` (0.1 m, outer face) and close at `SHELL_CLOSE` + margin; the footprints endpoint uses the **floor polygon** (inner face)
   closed at 0.25 m (`closeFootprint`). Prisms from the endpoint's outlines are therefore inner-face and would show the 0.2 m party wall as a
   slit.
4. **The outline code lives in the API, not the engine.** `closeFootprint`, `capRings`, `unionOutlines`, `homeFramePolygons` and the
   `FOOTPRINT_*` constants are in `apps/api/src/buildings/buildings.footprints.ts`; they use only `scene-engine`/`scene-schema`
   (`closeRings`, `simplifyRing`, `unionMulti`, `convexHull`, `spaceToHome`). Web and a future P3-9 cannot share them as they are.
5. **Cache and ETag are safe for heights.** Every writer that changes a level or space elevation or a room goes through `HomesService.lock`
   (`updateLevel` l.645-650, room update via `lockRoomHome`) or `HomeCaptureService` (`lock` at l.482-483), which bumps `home.updatedAt`,
   the key of `FootprintCache` and part of `footprintEtag`. So heights computed with the outline can live in the same cache entry. A
   test must pin it (§R3.5, slice R3-3).
6. **The schedule reads `document`.** `BuildingsService.schedule` selects `r.document -> 'structures'`; Postgres detoasts the whole jsonb
   to extract it, so a 50-home × 30-room building reads up to 1 500 full documents per call (the spec said "never a whole document"; the
   response contains none, the query does read them). `GET /buildings/:id` runs it on every refetch, i.e. after every unit PATCH. And
   `buildSchedule` sums `roomScheduleArea` per room: no overlap rule, no stair void, no gallery void.
7. **The engine's rules are almost reusable.** In `homeAreaTable.ts`, `roomOverlaps`, `stairVoids`, `galleryVoids` are module-private, but
   `homeAreaTable(input)` returns per space `countedArea`, `netArea`, `group`, `levelId`, `overlapArea`, `stairVoid`, `galleryVoid`: exactly what a
   unit schedule needs. `HomePlanInput` (levels, spaces, connections) is buildable from slim columns: `floor_polygon`, `ceiling_height`
   (`homeSpaceVoids` → `homeVoidInput` gives a placeholder when missing), pose, `structures`, and the `STAIR` rows of `home_connections` (their
   `params`). Openings are not needed for areas.
8. **Placement reuse.** `placementDraft.ts` (`PlacementPose {x, z, rotationY}`, `createPlacementHistory`, `placementCommit`, `placementUndo`,
   `rotateAbout`, `translatePose`, nudge coalescing) maps 1:1 onto `(bx, bz, bRotationY)` with the same `rotateY` convention as
   `footprint.ts`. `placementSnap` is wall-pair snapping with the **room** band hard-coded (`SHARED_D_FLAG_MAX` 0.10, `SHARED_D_MAX` 0.30,
   `SHARED_D_HINT_MAX` 0.5, hold/gap logic) and door matching; the spec's unit band is 0.15-0.40 m, default 0.20 m. `placementPivot` is for one
   polygon; a unit's outline is a multi-polygon. `HomePlacementPanel.tsx` (1 122 lines) is bound to `HomeDetail`/`HomePlanSvg`; only its
   engine calls are reusable. `placementBlock.ts` (session blocks, `BlockPose`) and `proposeAlignment` are not needed.
9. **Phone.** There is no building code in `apps/mobile`. `/embed/home/:id` shows the pattern (`EmbedHomeView`, `PanelScope` in
   `panel/model.ts`, `usePanelBridge`). `createPanelActions.nav` **closes the panel** for any path outside the scope, so a tap on a unit
   cannot just `nav` to `/homes/:id`; it needs its own message like `homeRoom/selected`, in both copies of `protocol.ts`
   (`protocolParity.test.ts` guards them). The phone query cache is memory only (`api/queryClient.ts`, no persister).
10. **Measurement tools exist.** `PerfMeter` (`?perf=1`, counts `requestAnimationFrame` on its own loop, 20 s window, p10/p50) and
    `RendererInfoProbe` (draws and triangles, dev only). Caveat: with `frameloop="demand"` (as `HomeDollhouse`) the meter reads 60 when
    nothing renders, so the gate must run under continuous gestures or `frameloop="always"`. `EmbedHomeView` mounts neither today (P3-open-items
    records that no large-home measurement exists). The protocol of `CV3-02-validation.md` (iPhone, 60 s orbit and zoom, overlay screenshot)
    is the precedent.
11. **North.** `Building.northAngle` has a PATCH and `homes.north_angle` exists, but nothing in web, mobile or the engine reads either (no north
    arrow anywhere); the unit form never calls `homeViewAngle`. So both the UI and the first consumer are new.

### R3.2 Decisions (one sentence each)

1. **Massing, not shells.** The building view draws one extruded prism per unit level from the footprint outline; `homeShellMeshes` is not used
   for units and no room document is loaded.
2. **One owner of "the building's outline per level".** A new engine module `buildingMassing.ts` owns `buildingLevelOutline(...)`, the union of the
   placed units' outlines in the building frame (closed, capped); API, web 3D, phone and P3-9 all call it (§R3.6).
3. **The outline code moves to the engine.** `closeFootprint`, `capRings`, `unionOutlines`, `homeFramePolygons` and the `FOOTPRINT_*` constants
   move from the API file to `packages/scene-engine/src/homeFootprint.ts`; the API keeps `FootprintCache` and imports them.
4. **Heights come with the outline.** The cached per-home-level entry gains `floorY` (`lowerMedian` of `homeLevel.elevation + space.elevation` of the
   level's indoor, non-`STAIR_HALL`, placed rooms, home frame) and `maxCeiling` (`MAX(rooms.ceiling_height)` of the same rooms); `by` is added at
   response time.
5. **A prism spans `floorY` to `floorY + maxCeiling`** at the unit's own height (never snapped to the building level), so a mismatch is visible
   and warned; each building level draws a slab (0.20 m, `[E − 0.20, E]`) from `buildingLevelOutline`, and the top level a roof slab.
6. **Outer-face look.** Prisms and slabs use the closed outline grown by `WALL_THICKNESS` (0.10 m) at render time, so units 0.20 m apart (the
   default party wall) touch and the block reads as one building; the plan and the picking outlines stay inner-face.
7. **A new all-levels endpoint, the old one stays.** `GET /buildings/:id/massing` returns every placed unit's outline per building level with
   `floorY`/`topY`, ETag 304; `GET …/footprints?levelId=` is unchanged for the 2D plan.
8. **Massing outlines are coarsened.** The response applies `capRings(…, 0.10, 32)` to the cached 64-vertex rings (≤ ~230 kB for 50 × 8, gzip on);
   the plan keeps 64.
9. **Warnings are computed once, in the engine.** `unitLevelChecks` gives `ELEVATION_MISMATCH` (`|by + floorY − E| > 0.10`, 0.10 itself is silent),
   `CLEAR_HEIGHT` (`maxCeiling > storey − 0.20`, storey = next level's elevation minus this one; skipped for the top level and when the next level
   is a MEZZANINE), `UNMAPPED_LEVEL` and `OVERLAP`; the API returns them as `units[].warnings` and the web shows chips, never blocks a save.
10. **Overlap rule across units.** Two units overlapping on one building level by more than 0.05 m² warn (`unitOverlaps`, polygon-clipping
    `intersection`, bbox prefilter); a unit taller than its storey (double height) suppresses the warning on the level above over its footprint
    (§4 "Mezzanine and double height"); overlap between units is **a placement warning, never an area deduction**.
11. **Schedule by the home's own area table.** The schedule calls `homeAreaTable` on a slim per-home `HomePlanInput` and sums each space's
    `countedArea` by home level and group, so overlap-once, stair void and gallery void apply exactly as in the home's own table; the result is
    cached per `(homeId, home.updatedAt)` like the footprints (`HomeAreaCache`), and a parity test ties the unit's net to
    `homeAreaTable(home).total`.
12. **"3+1" is a hint.** `roomSummary(types)`: rooms = `BEDROOM` + `KIDS`, salons = `LIVING`; shown as "3+1 (tahmini)" in the schedule's "Tür"
    column and the unit card, never in a deed field; `null` when neither exists (§Q1).
13. **Layout mode saves atomically.** A new `PATCH /buildings/:id/placements` writes up to 50 `{homeId, baseUpdatedAt, placement|null, by?}` items in
    one transaction under the building lock; one stale item rejects the batch (409 names the unit), so a drag session never half-saves.
14. **Snap by parametrising, not forking.** `placementSnap` gains an optional `band` (`flagMax`, `max`, `hintMax`, `gapTarget`; defaults = today's
    `SHARED_*` values, so room behaviour and its tests are untouched) and a new `unitSnap.ts` feeds it unit outlines (each outer ring as a
    door-less pseudo-space) with the party band 0.15-0.40 m / default 0.20 m plus a 90° grid snap of the rotation (within 3°).
15. **Pivot and start pose.** The pivot is the area centroid of the unit's multi-polygon on its lowest mapped level (`outlineCentroid`, new); a
    newly placed unit gets `bRotationY = −homeViewAngle(home)` (normalised to (−π, π]) and is put 2 m right of the level's current footprints
    (at the origin on an empty level); the stored transform stays origin-based.
16. **North.** The building header gets a "Kuzey" field in degrees (stored as radians, counter-clockwise from plan-up, §7) and the plan and the 3D
    view draw a north arrow when it is set; P3-8c-2 must read `building.northAngle ?? home.northAngle` through one helper
    (`effectiveNorthAngle`, engine) so there is one rule.
17. **Rendering budget by merging.** Unique prisms cannot be instanced; the 3D view merges each building level into one `BufferGeometry` (vertex
    colour by unit kind, a `[triStart, triCount]` range per unit) plus one slab mesh per level: ≤ 30 draw calls and ≤ 90k triangles for 50 × 8
    even at the vertex cap. Instancing returns with P3-8b (copied typical floors share outlines).
18. **Load profile.** One building is on screen at a time (the quota's 3 buildings are a list, not a render load); an all-buildings overview is out
    of scope (it would be 3× the budget).
19. **Picking without interiors.** A tap raycasts the merged level meshes (no BVH, tap only; no hover on touch, none on desktop in v1) and maps
    `faceIndex` to a unit through the range table; the unit card then offers "Evi aç" (web: `navigate('/homes/:id')`, phone: the new
    `buildingUnit/open` message); the home overview's own outside → level → room stages take over there.
20. **Phone is read-only and in-memory.** A buildings list and a read-only building screen (WebView on `/embed/building/:id`); no create, edit,
    layout, schedule or CSV on the phone; no `bbNo`/deed area on the phone; no `share/image`; nothing persisted on the device; reads take no quota
    action and a downgraded user (`buildingQuota` 0) still reads their buildings.
21. **Perf gate is two-part.** CI asserts hard proxies (draw calls, triangles, build time, JSON size); the fps gate is a device measurement with
    `?perf=1` under continuous rendering (§R3.7).

### R3.3 Cost and budget notes (estimates are labelled; the gates measure them)

- Prism triangles: an outer ring of `n` vertices gives `2n` side triangles plus `n − 2` for the top (the bottom is hidden by the slab): `3n − 2`.
  Typical flat after simplification (n ≈ 16-20) ≈ 46-58; vertex cap 32 (massing) ≈ 94 (estimate). 400 unit-levels ≈ 18-24k typical, ≤ 40k at cap
  32, plus slabs: far under the 90k gate. At the endpoint's own 64-vertex cap the worst case is ~76k (why the gate is 90k).
- Draw calls: 8 level meshes + 8 slabs + 8 edge `LineSegments` + ground + compass ≈ 26; the gate is ≤ 30. Level isolation toggles `visible`, adds no draw.
- Massing JSON: ≤ 32 vertices × 2 numbers × ~9 chars ≈ 0.6 kB per unit-level; 400 ≈ 230 kB worst, ~100 kB typical; ETag 304 on revisit.
- Server: the massing endpoint reuses the cached closed outlines (`FootprintCache` key `(homeId, home.updatedAt, homeLevelId)`); cold 50 homes × levels runs
  one slim query per home level plus clipping (unmeasured; gate in R3-3: ≤ 2 s cold on the 50 × 8 synthetic compute, warm ≤ 100 ms).
- Schedule cold cost: one slim query per home (30 rooms, detoasting `structures`) plus `homeAreaTable` per home on the event loop (unmeasured; the gate in
  R3-4 is ≤ 2 s cold for 50 × 30, with one `setImmediate` yield per home so the loop is never blocked for long). If it fails, the escalation is a
  derived `rooms.structures_slice` written by the room update, not a bigger cache; that is a migration and goes back to the owner.
- Snap: 50 units × 64-vertex rings is up to ~4 000 edge pairs per neighbour per pointer move; neighbours are prefiltered by outline bbox grown by
  `radius + band.hintMax`, and the budget is ≤ 8 ms per move on a laptop (soft test, recorded).
- Memory on the phone: ≤ 2 MB of geometry; the page is lazy-loaded like `HomeDollhouse` and disposes geometries on unmount (as `disposeBoxSet`).

### R3.4 API additions (all additive)

- `GET /buildings/:id/massing` → `{ levels[{id, elevation, kind, sortOrder}], units[{homeId, kind, unitNo, name, placement, by, levels[{levelId, outline, floorY, topY}], warnings[]}] }`, `ETag`
  over every unit's `home.updatedAt`, `BuildingUnit.updatedAt`, mappings and the building level rows (`massingEtag` in `buildings.rules.ts`);
  owner-only, 404 for foreign ids; **no `document`, no room names, no `deedGrossArea`/`bbNo`**.
- `GET /buildings/:id` → `units[].warnings[]` and `units[].roomSummary`; the schedule shape gains `rows[].roomSummary` and the basis constant becomes
  `HOME_AREA_TABLE` with a new note (the old `SCAN_NET_PER_ROOM` note stops being true); `packages/api-client` is regenerated.
- `PATCH /buildings/:id/placements` as in decision 13.
- The `/footprints` endpoint and every first-slice shape stay as they are.

### R3.5 Slices (engine first)

Each slice: spec section = this one, architect pass on the slice, then implementation, then the reviewers named, then local commit. Branch and
checks as in AGENTS.md. "Leaves out" is binding.

| Slice | Content | Needs | Parallel with |
|---|---|---|---|
| R3-1 | Engine: footprint move, massing, prisms, checks, summaries | none | R3-2, R3-5a |
| R3-2 | Engine: unit snap, pivot, overlap clipping helper | none | R3-1, R3-5a |
| R3-3 | API: massing endpoint, heights, warnings, batch placements | R3-1 | R3-4 (see note), R3-5a |
| R3-4 | API: schedule on the home area table, `roomSummary` | R3-1 | R3-3 (see note), web slices |
| R3-5 | Web: north, `bbNo`, deed, default rotation (5a); warnings and "3+1" (5b) | 5a none; 5b R3-3, R3-4 | R3-1, R3-2 (5a) |
| R3-6 | Web: 3D building view | R3-1, R3-3 | R3-7 |
| R3-7 | Web: layout mode (drag, snap, undo, save) | R3-2, R3-3, R3-5a | R3-6 |
| R3-8 | Phone: protocol, embed route, list and screen | R3-6 | R3-9 (fixture part) |
| R3-9 | Perf gate: dev page, proxies, device protocol, evidence | R3-6 (phone leg R3-8) | R3-8 |

Conflicts: R3-3 and R3-4 both edit `buildings.service.ts` (different methods: `massing`/`readLevelFootprint` vs `schedule`), so give them to one
implementer in sequence or merge carefully; R3-5a lands the three-tab skeleton in `BuildingBody.tsx` (Plan | 3D | Yerleştir, the last two disabled)
so R3-6 and R3-7 touch separate files.

**R3-1 Engine A.** Files: `packages/scene-engine/src/homeFootprint.ts` (moved code), `buildingMassing.ts` (`buildingStoreys`, `unitLevelPrism`,
`buildingLevelOutline`, `buildingMassing`, `buildingMeshes` returning `MeshData` per level using `areaRegion` triangulation (earcut), unit range
table, slab and edge meshes), `buildingUnit.ts` (`unitLevelChecks`, `unitOverlaps`, `roomSummary`, `outlineCentroid`, `ringsViewAngle`,
`effectiveNorthAngle`, `syntheticBuilding(units, levels, seed)` fixture), `offsetRing.ts` (`intersectMulti`), `index.ts`; the API file
`buildings.footprints.ts` re-imports (its existing spec moves with the functions and must stay green). Tests: ported footprint tests; storeys and
floor/top heights (`by`, lowerMedian, STAIR_HALL excluded); 0.20 m gap closes to a touching block after the 0.10 grow; `buildingLevelOutline` of
two units; warning table at the boundaries (0.10 / 0.11 mismatch; ceiling 2.80 / 2.85 on a 3.00 storey; MEZZANINE next level; top level; unmapped);
overlap sliver < 0.05 m² silent, real overlap area right, double-height suppression; `roomSummary` table (3+1, 2+1, 1+0 studio, none, KIDS counts,
STUDY ignored); `ringsViewAngle` equals `homeViewAngle` for the same rotated home; mesh budget on `syntheticBuilding(50, 8)` (triangles ≤ 90k, ≤ 30
meshes, build ≤ 150 ms with a 3× CI allowance, deterministic output); a clipping failure falls back (like `closeFootprint`) and never throws.
Leaves out: API, DOM, three, any network type. Reviewers: code review, building-architect on heights and the 0.10/0.20 rules.

**R3-2 Engine B.** Files: `placementSnap.ts` (optional `band`, defaults unchanged), `unitSnap.ts` (`unitSnapSpaces`, `snapUnit`, `gridSnapRotation`,
bbox prefilter), `placementDraft.ts` untouched. Tests: every existing `placementSnap*` test unchanged and green; new tables for two rectangles (held
0.20 m while sliding, below 0.15 goes to 0.20, above 0.40 free), an L-shaped and a multi-polygon unit with a hole, hysteresis (release at 1.5 radii),
rotation parallel within 3° then 90° grid, no door output, pose result convention equals `(bx, bz, bRotationY)`, snap compute budget (50 units × 64
vertices, ≤ 8 ms soft). Leaves out: stacking snaps (aligning with the unit above or below), alignment proposals, doors. Reviewers: code review.

**R3-3 API massing.** Files: `buildings.service.ts` (`massing`, `readLevelFootprint` also returns `floorY`, `maxCeiling` from `home_levels`/`home_spaces`/`rooms.ceiling_height`
columns, `updatePlacements`), `buildings.controller.ts`, `buildings.rules.ts` (`massingEtag`), `dto/building.dto.ts` + `building.response.ts`, regenerated
api-client. Tests (`buildings.massing.spec.ts`, extending `buildings.footprints.spec.ts`): shape, no `document`/`bbNo`/`deedGrossArea` key, 304, 404 for a
foreign user; **the ETag and cache key change on** a room edit, a home-level elevation PATCH (`HomesService.updateLevel`), a space elevation PATCH, a
unit PATCH and a mapping change; the `/footprints` response is byte-identical to before; warnings present in `GET /buildings/:id`; batch placements
are atomic (one stale `baseUpdatedAt` writes nothing and names the unit), keep the lock order (building row first, no home lock), respect the
all-or-null CHECK; cold/warm budget on the synthetic fixture. Leaves out: schedule, any home-side write. Reviewers: code, API, security (ownership,
batch size, ETag leakage).

**R3-4 API schedule.** Files: `buildings.areas.ts` (slim loader: levels, spaces with `floor_polygon`, `ceiling_height`, `structures` slice, pose,
`STAIR` connections; `HomeAreaCache` size-capped like `FootprintCache`), `buildings.schedule.ts` (sum of `countedArea` by home level and group via
`homeAreaTable`; `roomSummary` per unit; new basis constant and note; CSV "Tür" = kind + summary), `buildings.service.ts` (`schedule()` only),
`SchedulePanel.tsx` text. Tests: **parity** (a unit's net and open area equal `homeAreaTable(full home).total` and the OUTDOOR subtotal on one
fixture with a stair void, a gallery, a nested room and an unplaced room); an overlapping pair counted once; stair void on the upper room only;
per-level totals and the unmapped bucket unchanged in meaning; cache hit, and invalidation by a room edit; no `document` in the response; cold
budget (≤ 2 s compute for 50 × 30, recorded); CSV wording and formula-injection tests intact; api-client regenerated. Leaves out: any change of the
mapping rules, a derived column (only if the cold gate fails, owner first). Reviewers: code, API, building-architect (area wording).

**R3-5 Web forms and warnings.** 5a (no dependency): `BuildingBody.tsx` header "Kuzey (°)" field (0-359.9, PATCH `northAngle` with `baseUpdatedAt`,
cleared = `null`), a north arrow in `BuildingPlan.tsx`, `UnitsPanel.tsx` fields `bbNo` and "Tapu brüt alan (m²)" ("kendi beyanınız", > 0, display
only) and the default rotation and start pose on "Yerleştir", the tab skeleton, i18n tr/en, `degToRad`/`radToDeg` reused from `footprint.ts`. 5b
(after R3-3/R3-4): warning chips on units and in the plan legend, the "3+1" in the schedule. Tests: PATCH bodies (radians, null on clear, invalid
rejected), a home rotated 30° gets `bRotationY ≈ −30°` and axis-aligned walls in the building frame, 409 notice keeps the form, chips per warning
code, a11y names. Leaves out: dragging, 3D. Reviewers: web/editor, code.

**R3-6 Web 3D.** Files: `BuildingMassView.tsx` (lazy R3F `Canvas`, `frameloop="demand"`, `dpr={[1, 1.5]}` like `HomeDollhouse`; `frameloop="always"` only with
`?perf=1`), `massingMeshes.ts` (MeshData → `BufferGeometry` per level, vertex colours, range table, `disposeMassing`), `massingPick.ts`, `massingCamera.ts`
(fit to building, fly to unit ≈ 0.4 s, none under reduced motion), `buildings.api.ts` (`useMassing`), unit labels as an HTML overlay with the
overlap rule of `overviewLabels.ts` (selected level only), level chips (all / only / up to), north arrow, unit card ("Evi aç", warnings, no deed
data), `PerfMeter` + `RendererInfoProbe` mounted under `?perf=1`. Tests: mesh budget on the 50 × 8 fixture (≤ 30 meshes, ≤ 90k tris, exact range
table, disposal frees every buffer), pick maps a ray to the right unit and to nothing outside, component tests for chips/card/open (same mocking as
the `HomeDollhouse` tests), Playwright `building-3d.spec.ts` (`renderer.info.render.calls` ≤ 30, tap → card → "Evi aç" lands on `/homes/:id`).
Leaves out: interiors, facade, shadows, hover, continuous zoom-through into the flat (§Q3), edit. Reviewers: web/editor, code.

**R3-7 Web layout mode.** Files: `UnitLayoutMode.tsx`, `unitLayout.ts` (pure draft/history over `placementDraft`, pivot, start pose),
`useSavePlacements` in `buildings.api.ts`. SVG pointer → building frame through `getScreenCTM().inverse()`. Level chooser; drag; ±1°, 90° and nudge
buttons and keys (1 cm / 10 cm); undo/redo (100 steps, coalescing as `PLACEMENT_NUDGE_COALESCE_MS`); snap toggle and the drawn snap line;
live overlap highlight (`unitOverlaps`, throttled); unplaced tray; one Save (batch), a 409 reloads and keeps the unconflicted drafts; unsaved-change
guard like `onDirtyChange` of `HomePlacementPanel`. Tests: pure reducer tests; component drag/snap/undo/save payload; Playwright `building-layout.spec.ts`
(drag two units to a 0.20 m party wall, save, reload, same pose). Leaves out: stacking snaps (aligning with the unit above or below; §7 already
deferred them), multi-select, alignment proposal, phone. Reviewers: web/editor, code.

**R3-8 Phone.** Files: `apps/web/src/embed/protocol.ts` and `apps/mobile/src/editor/protocol.ts` (`buildingUnit/open {homeId}`, kept in step; parity
test), `apps/web/src/embed/EmbedBuildingView.tsx` + route `/embed/building/:id` in `router.tsx` (outside the app it redirects to `/buildings/:id`; never
calls `useHome`; no CSV, no schedule, no `share/image`), `apps/mobile/src/panel/model.ts` (`PanelScope` adds `/embed/building/${string}`),
`usePanelBridge.ts` (the message → callback), `apps/mobile/src/app/buildings/index.tsx` (list from `GET /buildings`, empty state "Binaları web'de
oluşturabilirsiniz"), `buildings/[id].tsx` (AppBar + WebView + unit open → `router.push('/homes/<id>')` after the id regex of `3d.tsx`), the entry row
(§Q2), i18n tr/en. Tests: `panel/model` scope tests, protocol parity, list screen states (loading, empty, error, free plan), unit-open routing with a
bad id rejected, the embed page without a principal waits for the host token like `EmbedHomeView`. Leaves out: create/edit, layout, schedule, offline,
`bbNo`/deed. Reviewers: code, security (host messages, id validation), mobile.

**R3-9 Perf gate.** Files: `apps/web/src/buildings/BuildingPerfPage.tsx` at `/dev/building-perf` (`import.meta.env.DEV` only; query
`units`, `levels`, `vertices`; feeds `syntheticBuilding` straight to `BuildingMassView`, no API, no DB), Playwright proxy spec, and
`docs/tasks/mobile/P3-8a-perf-gate.md` (the evidence table of §R3.7). Leaves out: GPU frame timing in CI (not reliable in headless).

### R3.6 What P3-9 (exterior envelope, not specified yet) will want from this, so the two do not diverge

- **The owner function is `buildingLevelOutline` in `scene-engine/src/buildingMassing.ts`** (decision 2): units' outlines in the building frame, closed,
  capped, per building level, with its source tagged (`'UNITS'` today). P3-9 adds an optional `exterior` input (the scanned facade footprint per level)
  that wins as the **shell** outline when present; the units' prisms then render inside it as the "units" mode. The view consumes a `BuildingMassing`
  value (levels with `y0/y1`, `outline`, units), never the API shape, so a different source changes nothing in the renderer.
- It will also want the same **storey heights and level elevations** (`buildingStoreys`), the **building frame and north** (`effectiveNorthAngle`),
  and the **unit-to-facade relation** (which outline edge a unit touches), which `buildingLevelOutline` should be able to return as edge indices
  later; v1 does not compute it.
- Face convention is fixed now (outer face = closed floor outline + `WALL_THICKNESS`), because the facade's measured plane is an outer face; an exterior
  scan's footprint can then be compared with the units' union directly (a mismatch is a P3-9 warning, not a P3-8a one).
- Interior placement constrained by the exterior footprint (vision §9) is a P3-9 snap target: `unitSnap` takes extra fixed outlines, so the exterior
  outline can be passed in as an obstacle/limit without touching the room snap.

### R3.7 FPS measurement method and gate

Fixture: `syntheticBuilding(50, 8)` (50 units over 8 levels, 5-7 units per level, outlines of 12-20 vertices, a few L-shapes with a hole; a second
profile at the 32-vertex cap) served by the dev page `/dev/building-perf?units=50&levels=8&perf=1`. No DB seeding: real homes are quota- and
DB-bound, and the render cost does not depend on where the outlines came from.

- **CI proxies (hard gates):** engine mesh build ≤ 150 ms (3× allowance on CI), ≤ 30 meshes, ≤ 90k triangles; massing JSON ≤ 250 kB
  uncompressed for 50 × 8 at the 32 cap; Playwright reads `renderer.info.render.calls` ≤ 30 and `triangles` ≤ 90k after the first frame; pick ≤ 5 ms per tap
  (measured in the page). A regression in any of them fails the build.
- **Laptop gate:** the owner's Mac, Chrome, CPU throttled 4× (DevTools Performance → CPU: 4× slowdown) as the "mid-range laptop" proxy, `?perf=1`
  (continuous rendering), 60 s of orbit, zoom and level switching: **p10 ≥ 45**, p50 ≥ 55.
- **Phone gate (as `CV3-02-validation.md`):** the owner's iPhone, 60 s of continuous orbit and zoom, overlay screenshot, first in Safari on the dev
  page, then in the app's WebView on a real building screen (dev-client builds append `perf=1`): **Normal: p10 ≥ 45. Low Power Mode: p50 ≥ 29 and
  p10 ≥ 25** (vision §4: 30 fps in Low Power is the floor). Record draws and triangles from the overlay.
- **Rules:** continuous rendering during measurement (the meter's own `requestAnimationFrame` loop reads 60 when `frameloop="demand"` is idle, so an
  idle reading is invalid); numbers go into `P3-8a-perf-gate.md` with device, iOS version, mode, date and screenshot; **a miss blocks the phone
  slice and sends the view back to merging fewer meshes / coarser outlines, not to a lower gate.** Real homes' building views (real outlines) are
  measured once more at the owner test.

### R3.8 Cihaz adımları (Türkçe, ev sahibi testi; her slice bittiğinde ilgili kısım)

Ortam: orkestratör dev yığınını açar ve adresi verir (`http://<Mac IP>:<web portu>`); telefon ve Mac aynı Wi-Fi'de olmalı.

1. **Performans (R3-9).** iPhone Safari'de `/dev/building-perf?units=50&levels=8&perf=1` adresini aç. Sol üstte "fps · p50 · p10" ve "draws · tris" yazısını
   gör. 60 saniye boyunca iki parmakla sürekli döndür ve yakınlaştır (durma). Ekran görüntüsü al. Ayarlar → Pil → Düşük Güç Modu'nu aç, aynısını
   tekrarla, ikinci ekran görüntüsü. İki görüntüyü bana gönder (hedef: normalde p10 ≥ 45; Düşük Güç'te p50 ≥ 29, p10 ≥ 25).
2. **Web 3B (R3-6).** Mac'te Binalar → bir bina → "3B" sekmesi. Katlar üst üste görünmeli, her dairenin numarası yazmalı, "Yaklaşık yerleşim" ibaresi olmalı.
   Kat çiplerinden "Sadece bu kat" seç; bir daireye tıkla: kamera yaklaşır, kartta daire adı ve uyarılar görünür; "Evi aç" ev sayfasını açar. Geri dön.
3. **Yerleştirme (R3-7).** "Yerleştir" sekmesi: bir kat seç, bir daireyi sürükle; yanındaki daireye yaklaştırınca yaklaşık 20 cm'de yapışmalı ve çizgi
   görünmeli. 90° döndür, ok tuşlarıyla it, geri al (Cmd+Z), ileri al. İki daireyi üst üste getir: "üst üste biniyor" uyarısı çıkmalı ama kayıt
   engellenmemeli. Kaydet; sayfayı yenile; konumlar aynı kalmalı. Kaydetmeden başka sayfaya geçmeyi dene: uyarı sormalı.
4. **Formlar (R3-5).** Bina başlığında "Kuzey (°)" yaz, kaydet; plan ve 3B'de kuzey oku görünsün; boşaltınca ok kaybolsun. Dairede "BB no" ve "Tapu brüt alan"
   yaz, kaydet, yenile: değerler kalsın. Bir evi yeni dairenin yerine koy: duvarlar bina ızgarasına paralel gelmeli (döndürmeye gerek kalmadan). Kat
   eşlemesinde ev katı ile bina katı arasında 10 cm'den fazla fark varsa "kat yüksekliği uyuşmuyor" çıkmalı; kat yüksekliğinden uzun tavan için
   "tavan kat yüksekliğinden büyük, kontrol edin" çıkmalı.
5. **Çizelge (R3-4).** Çizelgede bir dairenin net alanı, o evin kendi "Alan tablosu" toplamıyla aynı olmalı (üst üste binen odalar bir kez, merdiven boşluğu
   düşülmüş). "Tür" sütununda "Daire 3+1 (tahmini)" gibi yazmalı.
6. **Telefon (R3-8).** Uygulamada Odalar → Binalarım (liste yalnızca binan varsa görünür, bkz. soru 2) → bina → 3B açılır. Kata dokun, daireye dokun, "Evi aç" ev
   ekranını açsın; geri tuşu binaya dönsün. Bu ekranda tapu/BB no görünmemeli, düzenleme ya da paylaşma olmamalı. İlk açılışta ve uçak modundan sonra
   hata ve yeniden dene davranışına bak. Performans ölçümünü 1. adımdaki gibi bu ekranda da yap (geliştirme sürümünde `perf=1` otomatik).

### R3.9 Owner questions (recommendation first)

**Q1 — "3+1" counting.** *Recommendation:* count `BEDROOM` and `KIDS` as rooms, `LIVING` as the salon, ignore study and others, show it as
"3+1 (tahmini)" and give no manual override in v1. Alternative: the owner types the plan type per unit (more exact, one more field, and it can
contradict the scan). Which one?

**Q2 — Where the phone's building list lives.** *Recommendation:* a "Binalarım" row at the top of the Rooms tab that appears only when the user has at
least one building (no empty entry for people who cannot create one on the free plan). Alternative: a permanent entry in the Profile menu with an empty
state "Binaları web'de oluşturabilirsiniz". Which one?

**Q3 — What "tap a unit" does in v1.** *Recommendation:* tap selects the unit, the camera flies to it (≈ 0.4 s) and a card offers "Evi aç", which opens the home
overview (a cut, not a continuous zoom into the flat); the continuous building → flat → room zoom of vision decision 8 comes with P3-9 when the
facade exists. Alternative: open the home immediately on tap (simpler, no card). Which one?

### R3.10 Not blockers, to settle inside the slices

- Cold cost of the massing and schedule queries (R3-3 and R3-4 gates); the escalation path is named in §R3.3.
- The exact snap thresholds of the party band (0.15-0.40 m, default 0.20 m) are fixed by the R3-2 test table, not argued again here.
- An Android WebView measurement needs a device; the owner's iPhone is the gate, Android is recorded when one is at hand.
- P3-8c-2 (the sheet) is the consumer of `effectiveNorthAngle`; this plan only provides the helper and the arrow in the building views.

### Rev 3 questions: decisions taken by the RoomPlan window (2026-11-15; the owner can overrule at the test)
Q1 "3+1" is counted from BEDROOM + KIDS and LIVING and shown as an estimate; Q2 the phone's building list appears only for a
user who has a building; Q3 a tap selects the unit, the camera flies to it and a card offers "Evi aç".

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
  whose spaces are taller than its storey marks the level above as void over its footprint (no overlap warning there).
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

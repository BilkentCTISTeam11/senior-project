# P3-8e — Building exterior from the placed unit boxes: build spec
Status: spec, rev 1 (2026-11-16), for software-architect review. Branch `feature/p3-next`. Parent: [P3-8-00-buildings-plan.md](P3-8-00-buildings-plan.md)
(note of 2026-11-16), [P3-9-exterior-envelope.md](P3-9-exterior-envelope.md) (the engine this reuses), [P3-8a-building-model.md](P3-8a-building-model.md),
[P3-00-vision.md](P3-00-vision.md) (owner decisions 2026-11-16, item 3). Paths are repo-relative; `file:line` are from the tree of 2026-11-16. Nothing here is built.

**Goal.** A building (apartment block, residence, mall) whose units are placed shows, in its 3D view, roof, facade skin with openings, balconies, plot, trees and
road, **without an exterior scan**. Owner 2026-11-16: "Daire kutularından cephe + çevre"; the P3-1c exterior walk (not run) corrects it later. Owner 2026-11-04:
buildings are exterior and surroundings only, each flat is its own home scan, balconies required, window views realistic but light. Display only, labelled
approximate; behind the same `?exterior=1` flag, default OFF (P3-9 owner answer 5).

## 1. What exists (verified) and what that means
| Fact | Where | Consequence |
|---|---|---|
| Massing = one prism per unit level, grown by `WALL_THICKNESS` 0.10 from the unit's closed outline, outlines coarsened (0.10 m DP, 32 vertices) | `buildingMassing.ts:30-31`, `:222` `growOutline`, `:317` `unitLevelPrism`, API `buildings.massing.ts` `massingBody` | Too coarse for facades: `facadeOpenings` matches within 0.04 m / 0.06 m (`envelopeFacade.ts` MATCH_MID/MATCH_END). **The massing body is not the facade input.** P3-9 "After S1" already rejected `buildingLevelOutline` for envelopes |
| One roof slab on the highest level with a footprint | `buildingMassing.ts:394` `roofLevelId`, `:408` | A stepped top (6-storey wing next to a 3-storey wing) gets no roof on the low wing. Replaced by envelope roofs when the skin is on |
| `/massing` reads plain columns only; OUTDOOR spaces excluded; body gate 250 kB | `buildings.service.ts` `readLevelRooms` (excludes OUTDOOR), `buildingPerf.ts:24` `PROXY_LIMITS`, `MASSING_VIEW_FORBIDDEN_KEYS` | No openings and no balconies there; a facade read is a **new** endpoint with its own gate (section 4.2) |
| `envelopeLevels(input: DollhouseInput, o)`: rooms -> `roomInfo` (y0 = level elevation + space elevation, `homeShell.ts:83-91`) -> `levelOutlineAt(polys, t)` (grow by `t`, union, `closeWithGaps(SHELL_CLOSE+0.002, SHELL_MIN_HOLE_AREA 2)`) | `envelopeLevels.ts:61,96`, `envelopeGeometry.ts:71-88`, `offsetRing.ts:287` | The whole P3-9 chain (`buildEnvelope`, `balconies`, `buildRoofs`, `envelopeMeshes`, `surroundingsGroundOf`) takes a `DollhouseInput`. **A building-frame `DollhouseInput` composed from the units' rooms runs it unchanged.** That is the core idea of this spec |
| Floor of a level = lower median of room floors; cap top, terrace, `capRegion`, `setback` from the next level | `envelopeLevels.ts:105,128` | For a building the floor must be the building level's elevation, not a median of unit floors (4.3) |
| Roof patch is `ROOF` only on the top level or with scope ALL | `envelopeRoof.ts:75` (`isRoof = lv.aboveLevelId === null \|\| settings.scope === 'ALL'`) | **Blocker for stepped tops**: a low wing's top is a level with a level above it, so it becomes a flat TERRACE. A per-patch rule is needed (4.5) |
| Door answers keyed by `RoomOpening.id`; asked only above the ground; entrance = first facade door of the lowest level | `envelopeFacade.ts:42,490,535`; `HomeExteriorSchema.doors` max 16, 3 072 B (`homeExterior.ts:22,25`) | In a block every flat entry door faces the unscanned core, and 24 flats have 24+ balcony doors: rules and caps change (4.4, 4.6) |
| `northAngle` per building, BUILDING frame; `effectiveNorthAngle`, `sunFromNorth` | `buildingMassing.ts:652`, `surroundings.ts:153` | Reused as is; the building's angle needs no unit rotation |
| Surroundings from `SurroundingsInput` (outline, groundY, homeHeight, entrance, plot, north, lod) | `surroundings.ts:170,448,658,687` | Reused; only the entrance and the seed source are new |
| `homes.exterior` column, `HomeExteriorSchema`, capability `home-exterior@1`, migration + rollback pair | `schema.prisma:1896`, `homeExterior.ts:87`, `capabilities.ts`, `prisma/migrations/20261118120000_home_exterior`, `prisma/rollbacks/20261118120000_home_exterior.sql` | Pattern to copy for `buildings.exterior` |
| Web skin: `useHomeSkin(home, exterior, ...)` memo chain; `SKIN_OPENINGS_LOW` 150; flag `exteriorSkinWanted`; `buildSurroundingsView`, `SurroundingsLayer` | `homeEnvelopeMeshes.ts:22,157-176`, `exteriorFlag.ts:9-12`, `homeSurroundings.tsx:78,245` | All take a `HomeDetail`; the shared inner steps are extracted (S5) |
| Building 3D view has **no stage machine**; it has a level filter (`ALL_LEVELS`, `shownLevelIndexes`) and unit fly-to | `buildingScene.ts:80-87`, `BuildingView3D.tsx` | "Outside" is defined here: filter `ALL_LEVELS` (6.1) |
| Phone building screen = embedded web page; `buildingPagePath` appends only `?perf=1` in dev | `apps/mobile/src/buildings/model.ts:14`, `apps/mobile/src/app/buildings/[id].tsx:59` | The flag is forwarded in dev; default stays off |
| `UnitKind` has FLAT, SHOP, OFFICE, STORAGE, PARKING, COMMON, TECHNICAL, OTHER | `schema.prisma:1986` | A COMMON unit the user placed fills the core with real scanned rooms; nothing is invented then |
| `syntheticBuilding` emits outlines only (no rooms, no openings) | `buildingMassing.ts:925` | A new room-level generator is needed for the corpus and the perf gate (9) |

Not verified: whether a scanned flat records its entry door as a DOOR connection with one side empty (the `entranceOf` "exterior connection" key,
`envelopeFacade.ts:490+`); whether `room_openings` ids equal the ids inside `rooms.document.openings` (door answers and the entry rule need the
**document** id; `RoomOpening` rows lack `kind` and `captureConfidence`, so the read is the `document -> 'openings'` slice, as the area read slices `structures`).

## 2. Model: the building envelope from unit boxes
### 2.1 Input (per building level)
- **Unit outline source.** A unit is a home. Its rooms (home frame) are mapped to building levels through `BuildingUnitLevel` (many home levels may map to one
  building level). Each room is moved into the **building frame**: `rotationY' = s.rotationY + bRotationY`, `(x', z') = rotateY((s.x, s.z), bRotationY) + (bx, bz)`
  (the `spaceToHome` / `placeOutline` convention, `home.ts:319`, `buildingMassing.ts:185`), `elevation' = by + homeLevel.elevation + s.elevation - buildingLevel.elevation`,
  `levelId' = buildingLevelId`, so `roomInfo` gives `y0 = by + home y` exactly. Unplaced units and unmapped home levels contribute nothing (as massing).
- **Level outline** = the engine's own `levelOutlineAt` on those rooms: every room polygon grown by the building wall thickness `t` (one value per building,
  4.1), unioned, closed. This is "union of placed unit outlines grown to the outer wall face, as massing already does", but at full resolution and with the
  shell's method (the P3-9 rule: one classifier, grow-then-close). Units 0.2 m apart (`UNIT_PARTY_BAND.gapTarget`, `unitSnap.ts:48`) overlap once grown by 0.30.
- **Gaps from hand placement.** Hand placement is noisier than room-to-room gaps (snap band flags 0.15 m, hint up to 0.5 m). With `t = 0.30` any inner gap
  up to 0.60 m is already inside the union. Residual slots narrower than `BUILDING_SLOT_CLOSE = 0.5` m after growth are closed (new optional `closeOpts`
  parameter of `levelOutlineAt`, default = today, so every home output stays byte-identical). A 0.35 m slot between two units must give **one continuous
  facade with no notch** (test T4).
- **The unscanned common core (decision 2).** Stair, lift and corridor are not scanned, so the union has holes and deep notches. Rule: **every enclosed hole
  is filled** (`closeOpts.holeMax = Infinity`: no skin, no openings, no roof opening); notches open to the outside stay (a light well or setback is plausible).
  Honest limit: a real inner courtyard is also filled (note `BUILDING_HOLE_FILLED`, label "tahmini"). Doors of the flats facing a filled hole or a notch are the
  flat entry doors (2.3).
- **Missing units / partly scanned floors.** Only scanned units are drawn: a level with no unit is absent (as P3-9 "Incomplete scans"), an upper level with
  nothing below floats and gets note `LEVEL_UNSUPPORTED` plus a banner "Bina eksik taranmış olabilir"; no ghost fill (owner question Q3).
- **Basements.** A `BASEMENT` level lies below ground: left out of the skin (kept in the prisms). `SEMI_BASEMENT` is skinned and clipped at the ground plane.
- **Heights.** Storey heights come from `buildingStoreys` elevations (`buildingMassing.ts:120`): the adapter passes `levels[].elevation` = building level
  elevation, and `EnvelopeOptions.levelFloors?: Record<levelId, number>` (new, default undefined = today) overrides `floorY` so the skin span is
  `[E(L), E(L+1)]`, not a median of unit floors. A unit taller than its storey raises its segment by the existing tall-room rule (`TALL_ROOM`,
  `envelopeLevels.ts:128` margin logic); `ELEVATION_MISMATCH` / `CLEAR_HEIGHT` stay warnings in `buildingChecks` (`buildingMassing.ts:555`), never errors.
- **Overlaps.** `OVERLAP` units (checks) are unioned; nothing is dropped.

### 2.2 The adapter (new, pure): `buildingDollhouse`
`buildingDollhouse(input: BuildingFacadeInput, o): { input: DollhouseInput; levelFloors; notes }` composes the building-frame input of 2.1. Rooms sent by the API are
(a) a **unit shell pseudo-room** per unit level (the closed footprint outline the cache already holds, `kind 'OTHER'`, ceiling = the level's largest), standing in for every
room without an opening, (b) every room that has at least one WINDOW/DOOR/glazing opening (real polygon, pose, openings, ceiling), (c) OUTDOOR spaces. The shell room never
carries openings. Equivalence of "shell + opening rooms" with "all rooms" is a test (T2), because the closed footprint differs slightly from a room-wise union
(P3-9 measured 0.015-0.15 m2 per level on Evim).

### 2.3 Facade skin per level, openings, which face outside
- Segments, openings, split/clip/overlap rules: `buildEnvelope` unchanged (`envelopeFacade.ts:362` `facadeSegments`, `:318` `facadeOpenings`, `:581` `buildEnvelope`).
  An opening is on the facade only when its whole span lies on the **building** outline (the closed union), so windows on **party walls and on filled holes vanish
  by construction**; windows facing an open notch or the outside stay.
- **Flat entry doors.** A DOOR of a unit whose key says "exterior connection" (the `entranceOf` key) is a **flat entry door**: in building mode it is not a facade door,
  is never asked about and is drawn as wall, except a `SHOP`/`OFFICE` unit on the lowest level (a shopfront door stays a facade door). New `FacadeOpening.kind`
  addition is not needed: the adapter strips those openings from the room it sends (`entryOpeningIds` in the API body, 4.2). If the connection data turns out not to exist (open
  point, section 1), the fallback is: a DOOR whose segment faces a notch or filled hole is plain wall.
- Storey bands, plinth (0.40 m), soffits, reveals, LOW/HIGH detail: `envelopeMeshes` unchanged.

### 2.4 Roof: winged gable/hip/flat on the top outline, one roof per top patch
- Reuse `roofPatches` / `roofFor` / `buildRoofs` (`envelopeRoof.ts:67,328,449`), including the wing splitter (`envelopeWings.ts:595`) for L and T plans, which are
  the **normal** building plans. `capRegion` of a level already excludes what the level above covers, so each patch is "nothing stands over this".
- **Change (S2):** `RoofSettings.scope` gains `'WINGS'`, and line `envelopeRoof.ts:75` becomes
  `isRoof = lv.aboveLevelId === null || scope === 'ALL' || (scope === 'WINGS' && meanWidth(polygon) >= ENVELOPE_ROOF_WING_MIN_WIDTH)`
  with `ENVELOPE_ROOF_WING_MIN_WIDTH = 4.0` m (estimate: a setback strip in front of a penthouse is 1.5-4 m and stays a flat terrace with a parapet; a lower wing is wider).
  Homes keep `TOP` (default and schema unchanged); **building default is `WINGS`** through `BuildingExteriorSchema.roof.scope` (`z.enum(['TOP','ALL','WINGS']).default('WINGS')`
  built with `ExteriorRoofSchema.extend`, so `HomeExteriorSchema` does not change). Per-patch refusals (`ROOF_SHAPE_UNSUPPORTED`, `ROOF_NOT_CONVEX`) fall back to flat per patch with a note.
- Roof type, pitch, overhang, ridge: the building's `roof` settings; default **Beşik (gable 30 degrees, overhang 0.5 m)** as for homes (owner 2026-11-15); an apartment
  block with a flat roof is one tap. A building whose kind is a mall defaults to FLAT (proposal, not asked).
- `ROOF_BELOW_CEILING` stays; `ROOF_SCHEMATIC` always. The massing roof slab is not drawn when the skin is on.

### 2.5 Balconies and outdoor spaces of units
Same as P3-9 section 2.5, fed with the OUTDOOR spaces of the adapter (`balconies(input, env)`, `envelopeBalconies.ts:105`): slab, edge band, guard 1.10 m on free runs
and glazed edges (cam balkon, 60 % rule), loggia (70 % inside), terrace on a lower cap, cantilever depth notes. **Slabs and guards exist only where scanned.**
Unscanned: a DOOR/folding glazing above the ground with no OUTDOOR beyond is asked (balcony / unscanned room / exterior door), stored **per building** (4.1). Because a block
has dozens, the card offers **one bulk answer** (`doorsDefault`, Q4) and per-door exceptions in `doors`; unanswered doors stay plain wall, nothing invented (P3-9 rule). Balconies of adjacent
units that touch are not merged. `BalconyModel.support` `IN_BUILDING` already exists in the type (`envelopeTypes.ts:318`); the building uses ON_GROUND / ON_TERRACE / CANTILEVER.

### 2.6 Ground, plot, entrance, surroundings
- **Ground plane.** `groundY` = elevation of the building level of kind `GROUND` (else the lowest level) minus `ground.floorAboveGround` (typed, 0..60, default 0). The
  engine's `floorAboveGround` option is `lowestSkinnedFloor - groundY` (>= 0 after basements are left out). Flat ground only (slope needs P3-1c ground lines).
- **Plot and trees** = `surroundingsLayout` unchanged (`surroundings.ts:448`) on the union of every skinned level's outer outline (`footprintOf` inside `surroundingsGroundOf`,
  `:658`), `homeId` = **building id** as seed source, style default SUBURB; margin 8 m, plot 12..120 m (`SURROUNDINGS_PLOT_*`), tier caps as P3-9 (<= 40 trees / 12 neighbours touch).
  `homeHeight` = top of the highest roof - groundY: neighbours stay <= 1.3x it, so a 20 m block gets 15-26 m CITY neighbours at most.
- **Entrance without a scan.** The main door is in the unscanned core, so nothing can be derived. Stored as a **building-frame point** `entrance: {x, z}` (not a derived segment id),
  snapped at derive time to the nearest lowest-level facade segment within 3 m; beyond that it is ignored with note `ENTRANCE_STALE`. A drawn door is **estimated** (1.10 x 2.10 m,
  "tahmini") and flagged "Giriş tahminidir". Unanswered default: no door, and the road goes to the **longest lowest-level segment** (seeded tie-break); the card asks "Bina girişi hangi
  cephede?" with a tap on the 3D facade (like the P3-9 door answers, Q2). New `buildingEntrance(env, entrance, surr)` returns `SurroundingsEntrance` (`surroundings.ts:163`) for `surroundingsInputFor` (`:687`).
- North and sun: `effectiveNorthAngle(building, null)` then `sunFromNorth` (worked example test already exists); no home north is read (units' angles are ignored).

## 3. Architectural correctness (licensed-architect view)
- **What it is.** A massing of a building from flat boxes plus assumptions, **not** a survey, elevation or permit drawing: label (extend `homes.overview.roofSchematic`
  with a building text): "Dış görünüm, daire kutularından yaklaşık üretilmiştir; rölöve, cephe çizimi veya ruhsat çizimi değildir." No dimension of skin, roof, entrance, core or plot is exported as measured.
- **Must be "tahmini":** wall thickness (default 0.30 m; insulated hollow-brick or stone-faced 0.25-0.40 typical, ask the user to measure), filled core and courtyards, entrance and its door,
  roof type, pitch, eave, parapet, slab zones, plinth, all finishes, ground (flat), plot, neighbours, storey heights between levels with no scanned unit. Not an estimate: unit window/door sizes and sills (scan, +-1-2 cm target for 1/50, still unverified outdoors), level elevations the user typed.
- **Articles (verified 2026-11-04 on mevzuat.gov.tr per the architect brief; re-check before quoting):** PAİY 38 (guards >= 1.10 m, 0.10 m sphere, sill < 0.90 m needs guarding: notes `NEEDS_GUARD`, never errors),
  PAİY 41 (çıkma <= 1.50 m, >= 2.40 m clear below: note `CANTILEVER_DEPTH` only; the allowed projection also depends on the plan notes and street width: verify in current text),
  PAİY 28 (storey zone = floor-to-floor minus clear height >= 2.60 m: a storey height under about 2.8 m between levels is a note, not a rule).
- **Verify in current text, not quoted here:** BYKHY provisions on exterior cladding and on the vertical gap between openings of adjacent storeys, and the definition and threshold of a
  *yüksek bina* (I recall a yapı yüksekliği around 21.50 m; unverified). The app **shows the computed height in the card only as "yaklaşık"** and states no class. TS 825 (insulation thickness changes the real
  wall: why `t` is user-adjustable). Parcel lines, çekme mesafeleri, emsal, TAKS/KAKS are never drawn; the plot is a lawn.
- **Structure.** A cantilever balcony, a setback, a transfer over a hole in the stack: shown as scanned/derived; any edit is "structural engineer required"; the building view is display only.
  Floating storeys and stacked units that do not carry are **warnings of incompleteness**, never a structural claim (no soft-storey or pilotis analysis).
- **Fire and escape:** nothing here shows escape stairs, shafts or the common core; no BYKHY compliance is implied.
- **KVKK / CON-12.** Geometry only: openings, polygons, poses. No room names, no `document`, no deed area, no bağımsız bölüm number in the facade body (forbidden-key list like `MASSING_VIEW_FORBIDDEN_KEYS`); no address, no coordinates, no map, no photo. Owner-only (option A: one owner for the building and all homes).

## 4. Storage and API
### 4.1 `buildings.exterior` (derived data is never stored)
```ts
// packages/scene-schema/src/buildingExterior.ts (new, strict zod, versioned like HomeExterior)
BuildingExterior = {
  v: 1,
  wallThickness?: 0.05..1.0,            // one value for the building; default 0.30 (tahmini); units' own homes.outer_wall_thickness are ignored here
  roof?: ExteriorRoof with scope 'TOP'|'ALL'|'WINGS' default 'WINGS',
  facade?: ExteriorFacade,               // byLevel keyed by BUILDING level id (<= 40)
  ground?: { floorAboveGround?: 0..60 },
  plot?: ExteriorPlot,                   // seed: random per building
  entrance?: { x: number, z: number },   // building frame, rounded to mm; a coordinate, never a derived id
  doors?: Record<openingId, 'BALCONY'|'UNSCANNED_ROOM'|'EXTERIOR_DOOR'>, // <= 64 entries
  doorsDefault?: 'BALCONY' | 'ASK',      // bulk answer for unanswered upper-floor doors; default 'ASK'
}
BUILDING_EXTERIOR_MAX_BYTES = 8192; BUILDING_EXTERIOR_DOORS_MAX = 64   // a block has more doors than a home (home: 3 072 B / 16)
```
Reuses the exported sub-schemas of `homeExterior.ts:26-85`. A test asserts no location-like field (as for `HomeExterior`).
**Door answers per building, not per home.** A unit's `homes.exterior.doors` would be replaced whole by `PATCH /homes` and each write bumps `home.updatedAt`, which churns the footprint cache
and the massing/facade ETags of the whole building. The building view reads building answers first and **falls back to the unit's own `homes.exterior.doors`** for an opening the building
has not answered (no re-asking; returned in the facade body, 4.2). Ignored once a home is a unit (P3-9 section 2.1: "the building's settings win"): `roof`, `facade`, `ground`, `plot`.
### 4.2 API (additive)
- **Migration** `apps/api/prisma/migrations/20261120120000_building_exterior/migration.sql` (timestamp after `20261119120000_home_designs`, re-checked at merge): `SET LOCAL lock_timeout = '10s'; ALTER TABLE "buildings" ADD COLUMN "exterior" JSONB;`
  nullable, no default, no backfill, no index. Rollback `apps/api/prisma/rollbacks/20261120120000_building_exterior.sql` in the style of the home one (drop the column and delete the `_prisma_migrations` row in one transaction; run only after the API code is rolled back, after a manual backup). Prisma model `Building` (`schema.prisma:1997`) gains `exterior Json?`.
- **`GET /buildings/:id`** returns `exterior` (null = derived defaults); **`PATCH /buildings/:id`** (`buildings.service.ts:336-352`) accepts `exterior`: an object replaces, `null` clears,
  400 `EXTERIOR_INVALID` with `{path, reason}` (same helper style as `homes.exterior.ts`), 409 `BUILDING_CHANGED` on a stale `baseUpdatedAt`. It bumps only `buildings.updated_at`: the massing and facade ETags
  do **not** include the building row, so editing a roof pitch refetches nothing heavy. Capability `building-exterior@1` in `capabilities.ts` (+ its spec), `packages/api-client` regenerated.
- **`GET /buildings/:id/facade`** (new; owner only; ETag/304 like massing; `Cache-Control: private, no-cache`): per placed unit of a live home: `placement`, `by`, `kind`, `wallThickness` (home value or null),
  `homeDoorAnswers`, and per **building level** the unit shell outline (HOME frame, closed footprint, mm), the opening-bearing rooms and OUTDOOR spaces (polygon, pose, `elevation`, `ceilingHeight`, `openings` with `kind`/`captureConfidence`,
  `roomType` only as `'OUTDOOR'|null`) and `entryOpeningIds`. Source: a slim read next to `readLevelRooms` using `document -> 'openings'`; cached per `(homeId, home.updatedAt, homeLevelId)` like `FootprintCache`.
  Size estimate: about 1 kB per opening-bearing room, 24 units x 6 levels about 150-250 kB raw (unmeasured); **gate 300 kB raw for the corpus building B1 and gzip enabled**; the 50 x 30 worst case is **not** claimed to fit (a measured figure and a
  fallback "facade for the first N units" are an S3 task). Forbidden keys: `document`, `name`, `bbNo`, `deedGrossArea`, any image/mesh/texture key.

## 5. Engine functions (new, `packages/scene-engine/src/`, pure, no three/React)
| Function | Job |
|---|---|
| `buildingDollhouse(body, o)` | 2.2: building-frame `DollhouseInput`, `levelFloors`, notes (`BUILDING_HOLE_FILLED`, `LEVEL_UNSUPPORTED`, basement skipped) |
| `levelOutlineAt(polys, t, closeOpts?)`, `envelopeLevels` option `levelFloors` | optional, default = today; shell and every home test stay byte-identical |
| `buildBuildingEnvelope(body, exterior)` | `buildingDollhouse` -> `buildEnvelope` (with door answers = building `doors` over home fallbacks, `doorsDefault`, flat-entry rule) -> `Envelope` + `entrance` |
| `RoofSettings.scope 'WINGS'` | 2.4 |
| `buildingEntrance(env, entrance, ground)` | 2.6 |
| `buildingExteriorStats(env, bal, roofs)` | `envelopeStats` + openings count + `surroundingsStats`, for the budget tests |
Balconies, roofs, meshes, surroundings: the existing functions, unchanged.

## 6. Web and phone
### 6.1 Web (`apps/web/src/buildings/`)
- **"Outside" = level filter `ALL_LEVELS`** (`buildingScene.ts:80`). With `?exterior=1` (`exteriorSkinWanted`, same flag, default OFF) and a successful build: the skin (one merged mesh per material group over the **whole building**,
  six groups: skin, plinth, band, frame, glass, roof) and the surroundings (instanced, <= 8 draws) are drawn; unit prisms stay as **pick proxies** (no colour write) so tap-to-fly and labels still work. Isolating a level (`only` / `upTo` below the top)
  hides skin and roof and shows the prisms of that level as today; the surroundings are hidden and disposed on unmount (as P3-9 section 5). Flag off, build failure or `skin.triangles === 0`: today's view exactly (no blank building).
- New `useBuildingSkin(massingBody, facadeBody, exterior, {enabled, lowDetail})` and `useBuildingSurroundings(...)`; S5 first **extracts** the shared steps of `useHomeSkin` (`homeEnvelopeMeshes.ts:157-176`: `buildSkin`, `skinMaterials`, `pickDetail`) so the home overview output is unchanged (its tests stay green). Memo chain as P3-9: envelope <- (facade body, exterior), balconies, roofs <- roof settings only (typing a pitch never rebuilds the envelope), meshes <- detail; never on the click path.
- **"Dış görünüm" card** on the building page (a sheet, like the home card; reuse the draft logic of `exteriorDraft.ts`, verify its reusability): roof type/pitch/overhang, wall thickness, ground height, plot style, entrance (tap a facade), bulk door answer and the per-door list, the notes (`LEVEL_UNSUPPORTED`, `BUILDING_HOLE_FILLED`, `DOOR_UNDECIDED`), the approximate label. PATCH with `baseUpdatedAt`; a 409 reloads.
- Window view from a unit's room (P3-9 section 4.1): out of scope here; it needs this layout to be shared with the home view (later slice, after the building layout is stable).
### 6.2 Phone
The building screen embeds the web page; `buildingPagePath` (`model.ts:14`) forwards `exterior=1` in dev builds, nothing else changes, no native module, no dev-client rebuild. The default stays OFF until the owner has seen it and the frame rate is measured on the phone (P3-gates.md).

## 7. Performance budget (proposals; nothing measured yet)
Target block: **6 storeys, 24 units** (4 per level, L plan, one stepped wing), `LOW` on touch (24 units give about 100-200 facade openings, near `SKIN_OPENINGS_LOW` 150, `homeEnvelopeMeshes.ts:22`).
| Metric | Gate (CI proxy, from `buildingExteriorStats` and `renderer.info`) |
|---|---|
| Skin triangles | <= 15 000 LOW, <= 40 000 HIGH (home 4-level budget is 8 000 / 25 000, `envelopeTypes.ts:54`) |
| Draw calls, exterior ON, outside view | <= 45 total: 6 skin groups (merged **across levels**, not x levels: 6 x 6 = 36 would break everything) + surroundings <= 8 + prisms/slabs/lines/ground/compass as today (about 26 for 8 levels, `P3-8a` R3.3) |
| Draw calls, exterior OFF | <= 30, today's gate (`PROXY_LIMITS`), unchanged |
| Total triangles | <= 90 000 existing gate + skin; surroundings <= 6 000 touch (P3-9) |
| Build time of `buildBuildingEnvelope` + roofs + meshes | <= 400 ms on CI (3x allowance), memoised, off the click path; unmeasured |
| Facade body | <= 300 kB raw for B1 |
**How measured:** engine counts in vitest (`buildingExteriorStats`); the dev page `/dev/building-perf` (`buildingPerf.ts`) gets `exterior=1` and the room-level generator, Playwright reads `renderer.info.render.calls/triangles` after the first frame; the fps gate is R3.7's
(laptop CPU 4x throttle p10 >= 45; phone Normal p10 >= 45, Low Power p50 >= 29 / p10 >= 25), recorded in `P3-gates.md`. A miss sends the skin back to fewer merges / LOW, not to a lower gate. P3-9's own S0 baseline (overview fps) is still missing.

## 8. Slices (engine first; each testable alone)
| Slice | Content | Needs |
|---|---|---|
| S1 | Engine: `levelOutlineAt` closeOpts, `levelFloors`, `buildingDollhouse`, `buildBuildingEnvelope`, basement and hole rules; all unit tests in rotated frames | none |
| S2 | Roof scope `WINGS` (`envelopeRoof.ts:75`), per-patch refusal, `buildingEntrance`, `buildingExteriorStats` | S1 types |
| S3 | `BuildingExteriorSchema`, migration + rollback, API GET/PATCH `exterior`, `GET /facade` + cache + ETag, capability, api-client, API unit + e2e (isolated DB of this worktree) | S1 types |
| S4 | Corpus generator + synthetic buildings in the acceptance gate (section 9), perf page `exterior=1` | S1, S2 |
| S5 | Web: extract shared skin steps, `useBuildingSkin`, surroundings, flag, outside/level behaviour, card, labels (Turkish) | S1-S3 |
| S6 | Phone flag forwarding, Playwright step, owner device steps, gates recorded | S5 |
| later | Window views from units; exterior capture (P3-1c) overriding outline/ground/entrance; per-side ground; unit-snap against the exterior outline (P3-8a R3.6) | P3-1c GO |

## 9. Tests
- **Engine, rotated frames (S1/S2):** the same building built (a) axis-aligned and (b) with every unit given `bRotationY` in {0, 0.7 rad, pi/2, pi} and a shift (13.7, -8.4) and the whole building turned: level `outer` areas equal within 1e-6, opening counts and widths equal, segment lengths sum to the ring perimeter, roofs edge-manifold, roof never below the eave. Pose composition: a room's building-frame polygon equals `placeOutline(spaceToHome(...))` for both orders. Heights: `y0 = by + home y`.
- **T2 equivalence:** envelope from the full rooms vs from "shell + opening rooms": level area within 0.5 m2, identical opening sets.
- **T3 party walls:** adjacent units: no opening on the shared line; a window facing a 1.0 m notch stays; a window facing a filled hole is dropped. **T4** 0.35 m slot -> one facade run.
- **T5 stepped top:** 6-storey wing + 3-storey wing -> two ROOF patches under scope WINGS; a 2 m setback in front of a penthouse -> TERRACE; scope TOP/ALL unchanged for homes (existing `envelopeRoof.test.ts` green).
- **T6** basement skipped; semi-basement clipped; `floorAboveGround` default and typed; mixed storey heights (unit 0.15 m off) -> skin spans `[E(L), E(L+1)]`, `ELEVATION_MISMATCH` still a warning; **T7** flat entry doors never asked or drawn; shop door drawn; bulk `doorsDefault`; stale `doors` keys listed; building answer beats the home's; entrance point stale >3 m ignored.
- **Corpus (S4):** `packages/scene-engine/src/__fixtures__/buildingCorpus.ts` with a **room-level generator** (`syntheticBuildingRooms`, `syntheticBuilding` has no rooms/openings), added to gate 1 (`homeCorpus.test.ts`, P3-gates.md) as "wider gate: building exteriors": B1 straight block 4 x 6; B2 L plan, 6 + 3 storeys; B3 core hole (15 m2) + an open light well; B4 mall (SHOP ground + 2 levels, flat roof); B5 partly scanned (missing unit, floating storey); B6 basement + ground + 3; B7 non-orthogonal wing (diagonal wall: gable refused for that patch, flat fallback); B8 rotated copy of B2; B9 hand-placed gaps 0.1-0.6 m. Per building: every exterior opening once, none on party walls, `buildingExteriorStats` within budget, deterministic (same input, deep-equal), no throw on any seeded rigid motion (24 as the home gate).
- **API (S3):** unit tests for schema (bad pitch, extra key, over-cap doors/bytes, location-like keys absent) and the facade body (forbidden keys, mm rounding, ETag moves on unit/home/mapping change, **not** on a building `exterior` PATCH). e2e on the isolated DB (`apps/api/test/buildings.e2e.ts` style): PATCH ok / invalid / stale 409 / null clears / another user's building 404; GET facade 200 then 304; migration applied and rolled back on the e2e DB only.
- **Web:** component test with the mocked-`Canvas` pattern: skin only at `ALL_LEVELS`, hidden on isolating a level, surroundings disposed (geometry `dispose` spy), flag off = today's output unchanged, build failure = today's view. **Playwright** (new `apps/web/e2e/building-exterior.spec.ts`, no building e2e exists yet; seed through the API like `homeSeed.ts`): building page `?exterior=1` draws skin, `renderer.info` within the gates, tap on a unit still flies to it.
- **Turkish device steps (owner):** 1) Binayı aç, `?exterior=1` ile dış görünümde çatı, cephe, arsa ve ağaçları gör. 2) Çatıyı Beşik/Düz/Kırma yap; farklı yükseklikteki kanatlarda ayrı çatı görünmeli. 3) Pencere ve kapılar taranan dairelerin olduğu yerde olmalı; ortak alan (çekirdek) kapısı cephede görünmemeli. 4) Balkonu taranmış dairede korkuluklu balkon, taranmamışta "Balkonu tara". 5) Bina girişini bir cepheye dokunarak seç. 6) Bir kata izole et; cephe ve ağaçlar kaybolmalı, kat eskisi gibi görünmeli. 7) `?perf=1` ile kare hızı (telefonda yöntem doğrulanmadı).

## 10. Open questions for the owner (answer with one word)
1. **Wall thickness of the building: Tek or Daire?** Recommendation: **Tek** (one value for the whole building, default 0.30 m "tahmini"; units' own `outer_wall_thickness` are ignored in the building view).
2. **Entrance without a scan: Sor or Otomatik?** Recommendation: **Sor** (no door until the user taps a facade; road at the longest ground-floor side meanwhile).
3. **Floors with missing units: Boş or Doldur?** Recommendation: **Boş** (draw only scanned units, banner "eksik taranmış olabilir"; filling from the floor above is the P3-8b typical-floor decision).
4. **Unscanned balcony doors in a block: Sor or Korkuluk?** Recommendation: **Korkuluk** as the bulk default (`doorsDefault: 'BALCONY'`: guard only, no slab, hint "Balkonu tara"), single doors overridable; "Sor" would mean dozens of questions.
5. **Enclosed holes (stair core, court): Doldur or Bırak?** Recommendation: **Doldur** (filled and labelled "tahmini"; a real inner courtyard is lost until the exterior scan).
6. **Door answers stored: Bina or Daire?** Recommendation: **Bina** (building row, flats' own answers only as a fallback; no home write, no cache churn).
Not asked again: default roof Beşik, skin flag default OFF, migration approved in principle for `homes.exterior` only: **the `buildings.exterior` column needs its own owner approval** (additive, nullable, rollback file).

## 11. Self-critique: what could not be verified
- **Nothing was run.** Every number (budgets, 150-250 kB, 400 ms, 4.0 m wing width, 0.5 m slot close, 3 m entrance snap, 8 kB cap) is a proposal; the real constants come from the corpus and a measurement slice.
- **Not verified in code:** entry-door "exterior connection" data on scanned flats; document-opening ids vs `room_openings` ids; whether `levelOutlineAt` with `holeMax = Infinity` stays stable on unions of 24 rooms-with-shell (polygon-clipping failures fall back to `fallback: true`, a test must force it); that `buildEnvelope` stays correct when many "rooms" are one unit shell with no walls to match openings (T2 is the proof); whether skin + surroundings plus prisms fit 45 draws on a phone; whether prisms with `colorWrite=false` still pick in three.js (and cost nothing); reusability of `ExteriorCard`/`exteriorDraft`; BYKHY and PAİY texts beyond the articles cited (re-check on mevzuat.gov.tr before quoting).
- **Weak spots.** (1) The shell pseudo-room hides exact room walls: segment `sources` point to the shell, so "which room this window belongs to" is lost in the building view (fine for display, wrong for a future facade DXF). (2) A uniform `t` over-thickens real party walls at the building edge when units sit offset. (3) Filling holes invents mass in perimeter blocks with courtyards. (4) The roof wing threshold separates a lower wing from a terrace by width only; a wide terrace becomes a roof. (5) 24 flats make the facade body and cold compute heavy; the 50 x 30 cap is unsolved here. (6) Mall facades (shopfront glazing, signage, canopies) are generic; shop units are only a door/kind rule.
- **Rejected:** feeding the massing body (coarse, no openings), storing a derived outline or segment ids, door answers on each home, one roof slab per building, a per-level skin draw (36 draws), map tiles or street imagery.

## Rev 2 (2026-11-16): architect review ("ready with changes"); overrides the sections above
Code corrections: `resolveRoofSettings` (`envelopeRoof.ts:56`) maps any scope but `'ALL'` to `'TOP'`; the shell's closed footprint is the
FOOTPRINT outline (`homeFootprint.ts:8-10`), not the massing outline, and can sit > `MATCH_MID` outside walls; `levelOutlineAt` keeps only the
biggest polygon when the union fails; `entranceOf` (`envelopeFacade.ts:490`) is used by `buildEnvelope` and `surroundingsGroundOf`;
`levelFloors` moves only `floorY`; `room_openings.id` = document opening id (`rooms.service.ts:685, :1231`); buildings are owner-only.
Required:
1. No shell pseudo-room (T2 dropped). The facade body sends each placed indoor room's plain columns plus a slim openings slice (id, wallIndex,
   type, kind, width, height, sill, offset) for WINDOW/DOOR/OPENING.
2. The adapter passes `connections: []`, `stairs: []`, asserts unique space and opening ids and fails closed with a note on a collision.
3. `EnvelopeOptions.entrance: 'AUTO' | 'NONE'` (default AUTO = today). Buildings use NONE in `buildEnvelope`, `applyDoorAnswers`,
   `surroundingsGroundOf`; the stored entrance point is applied afterwards.
4. `resolveRoofSettings` accepts a resolved building settings type; the home enum is unchanged; test: home output identical to today.
5. Roof edges against a higher wing get no overhang; test: no roof crosses a higher skin.
6. Union fallback in building mode: each unit's union side by side + `LEVEL_APPROXIMATE`; a test forces the failure.
7. Level kinds: SEMI_BASEMENT = BASEMENT in v1; MEZZANINE/ATTIC/ROOF_FLOOR get explicit rules (a mezzanine never caps a double-height storey).
8. `doorsDefault` expanded into `doorAnswers` before the call; schema default = the owner's answer.
9. `levelFloors` text corrected, or `baseY`/`capTop` overridden too (decide in S1, test it).
10. **S0 first:** golden hashes of `buildEnvelope`, `buildRoofs`, `envelopeMeshes`, `surroundingsGroundOf` and the shell over the home corpus;
    S1-S5 keep them byte-identical; the `useHomeSkin` extraction gets a snapshot test.
11. The room-level generator (`syntheticBuildingRooms`) and the `BuildingFacadeBody` type move to S1. S3 (migration) waits for the owner.
12. Facade ETag = massing ETag inputs + building level kinds (not `buildings.exterior` while the client computes).
13. Surroundings ground computed from the built envelope (no second `envelopeLevels`).
Performance: client compute first (option A), measured in S1 with the generator (gate 400 ms desktop, phone measured); if 50 homes x 30 rooms
fails, move the envelope to the API (option B: only derived geometry leaves the server). Any future building share serves derived geometry only.

### Owner answers (2026-11-16)
- Migration `buildings.exterior` (`20261120120000_building_exterior`) approved. Default roof for buildings: HIP (kırma), user-changeable.
- Doors to unscanned outside: ask per door as in P3-9, plus a one-tap "make all balcony guards" button; the building entrance is marked by the user
  on the plan; until marked, no road and no entrance are drawn ("invent nothing").
- Taken as recommended (not asked separately): one wall thickness for the building; missing units leave the level empty; enclosed core holes filled;
  door answers stored per building.

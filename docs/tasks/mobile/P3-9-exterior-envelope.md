# P3-9 — Exterior envelope and surroundings: build spec
Status: spec, rev 1 (2026-11-15), for architect review. Branch `feature/p3-4-6q`. Parent: [P3-00-vision.md](P3-00-vision.md) §1, §4, §7, §9
(decisions of 2026-10-31 and 2026-11-04). Inputs read: [P3-1c-exterior-probe.md](P3-1c-exterior-probe.md),
[P3-1c-run-protocol.md](P3-1c-run-protocol.md), [P3-open-items.md](P3-open-items.md), [P3-8a-building-model.md](P3-8a-building-model.md),
`docs/agents/building-architect.md`. Paths are repo-relative. Nothing in this spec is built.

**Goal.** In the home overview's "outside" stage the home looks like a good building standing in a living area (plot, trees, neighbours, sky),
with facade openings from the scanned windows and doors, balconies, a user-chosen roof and facade materials. From a window of a room the user sees
a believable, light outside. Display only. Entering the building drops the city; the city is a low-detail backdrop; 30 fps in the phone WebView.

**Two halves.** Slices 1–7 are built from the interior scans plus a small settings object, with **no exterior capture**. Slice 8 needs the owner's
P3-1c walk (not run yet, [P3-open-items.md](P3-open-items.md)) and is kept separate (§6); no earlier slice depends on it.

## 1. What exists today (verified in the code, 2026-11-15)
| Topic | What the code does | Where |
|---|---|---|
| Level outline | Each placed, drawable indoor room polygon (the scan's inner face) is grown by `WALL_THICKNESS` = 0.10 m (`grownRoom`, `roomInfo`), unioned per level (`outlineOf`, `levelOutline`), then closed with `closeWithGaps(outline, SHELL_CLOSE 0.15 + 0.002, SHELL_MIN_HOLE_AREA 2)`; `gaps = closed - outline` | `packages/scene-engine/src/homeShell.ts` |
| Caps and storeys | `homeShellMeshes(input, {stairs})` returns per level `cap` (0.20 m slab, top at next floor - 0.10 = terrace when a smaller level stands on it, else a **flat** roof at the highest ceiling), `capRegion` (closed minus the upper outline shrunk 0.05, tall rooms, stairwell rings), `gapSides`, `topUps` (the E22f slit fix, test `homeShell.storeyGap.test.ts`), `windows`, `doors`, `outdoor` | same |
| Openings on the shell | `addOpenings`: only `type` WINDOW or DOOR; a PASSAGE (`OPENING`) is skipped; drawn only when the whole opening lies in one boundary interval of the closed outline; dark rectangle 1 cm proud, sill clamped at the floor, head at the room top. No frames, reveals, glass or kinds | same |
| Balconies | `isOutdoorSpace` (kind or roomType OUTDOOR) rooms are not in the outline. `addOutdoor`: slab at the room's floor y, slab edge down by 0.10 m, a **solid** 1.10 m parapet (`SHELL_PARAPET_HEIGHT`, 0.10 m thick) except within 0.15 m of the closed boundary (the door side) | same |
| Ground | `ground` = convex hull of the lowest closed outline grown 3 m (`GROUND_MARGIN`) at lowest `baseY - 0.01`; `homeLevelGrounds` = per-level plate with stairwell holes plus a 60 m depth-only occluder (`OCCLUDER_MARGIN`) | same |
| Outside stage | `apps/web/src/rooms/HomeOverview.tsx` `buildVisuals` = baked walls and slabs per level (`bakeHomeLevels`) + closing parts (`cap`, `facade` = gapSides + topUps, `window`, `door`) + `outdoor` + grounds. The closing fraction is `shellShown(tg) = tg.capsOn`, and `capsOn` is true **only** in stage `out` (`overviewStage.ts` `stageTarget`); balconies also show for the chosen level (`outdoorShown`). The page says `homes.overview.roofSchematic` | `HomeOverview.tsx`, `overviewStage.ts` |
| Lights, sky | Overview and `HomeDollhouse.tsx`: `ambientLight 0.9` + directional `[6,10,4]` 1.6 + `[-5,6,-6]` 0.6, flat background `#f7f4ef`, `dpr [1,1.5]`, `frameloop="demand"`. No sky, fog, environment, shadows or sun from north. Room editor (`editor/three/Lights.tsx`, `Viewport.tsx`): `ExteriorLightSchema` (azimuth 0 = -z, 90 = +x, clockwise, elevation, SUN/MOON), `sceneBackground` flat grey `#eef0f2`/`#bfc0c0`; `SkylightSkyCard` is a canvas-gradient `MeshBasicMaterial` card (precedent for a cheap procedural sky) | files named |
| Exterior classifiers | Two exist and **disagree on closed gaps**: the shell uses `boundaryIntervals` against the closed outline; `exteriorWallRanges` (`exteriorWalls.ts`, 0.25 m samples, probes 0.2 and 0.5 m beyond the inner face, other room with >= 0.5 m height overlap, shared bodies) is used only by the classic 3B (`HomeDollhouse.tsx`, `tallWalls.ts`) | files named |
| Openings data | `RoomDocument.openings` (`RoomOpeningSchema`): `wallIndex`, `type` DOOR/WINDOW/OPENING, `width`, `height`, `sillHeight >= 0` (no maximum since `d4574866`), `offset`, `kind` (DOOR, SLIDING_DOOR, WINDOW, FIXED_GLAZING, FOLDING_GLAZING, PASSAGE), `captureConfidence`. E22c/E22g keep captured elevation, stacked and elevated apertures as observed; conflicts are repaired in review. `structureOpenings` belong to interior walls and never reach the facade | `packages/scene-schema/src/index.ts`, [P3-E22c](P3-E22c-evidence-wall-openings.md), [P3-E22g](P3-E22g-elevated-captured-apertures.md) |
| Outdoor spaces | Phone chip `balcony` -> `OUTDOOR/OUTDOOR` (`apps/mobile/src/capture/homePlacement.ts` `CHIP_SPACE`); no terrace or garden chip. RoomPlan captured the owner's three balconies (3.1 x 3.6 m floor; the glazed ones have windows as their "walls") but **cannot** capture open areas ([P3-1-results.md](P3-1-results.md) §3c). The plan lists them under "Açık alan", outside the totals (`homeAreaTable.ts`), with no wall lines (`planDrawing.ts`) | files named |
| Thickness, north | `homes.outer_wall_thickness` (0.05–1.0 m, nullable, "estimate, never changes an area") is read **only** by `planDrawing.ts` (dashed `outerFaceEstimate` line). `homes.north_angle` and `buildings.north_angle` are stored and PATCHable but **nothing reads them**. The convention is written only for buildings (radians, counter-clockwise in plan view from -z to north, [P3-8a](P3-8a-building-model.md) §7); for homes it is **unverified** | `apps/api/prisma/schema.prisma`, `homes.service.ts` |
| Buildings | `Building`, `BuildingLevel` (kind GROUND, NORMAL, ROOF_FLOOR, TERRACE, ATTIC...), `BuildingUnit` (`bx`, `bz`, `bRotationY`, `by` = building elevation of home y = 0). `GET /buildings/:id/footprints?levelId=` returns per-unit closed outlines (`closeRings 0.25`, `simplifyRing(.05, 3)`, <= 64 vertices, `FootprintCache` keyed `(homeId, home.updatedAt, levelId)`). No facade, roof or exterior fields | `apps/api/src/buildings/` |
| Finishes | No home-level facade finish exists. Finishes live in the per-room design `SceneDocument` (`defaultWall`, `walls[]`, `MaterialRef = {productId?, variantId?, key, colorHex?}`). `WALL_MATERIALS` (`apps/web/src/editor/materials.ts`) is **procedural** (canvas textures; kinds paint, brick, stripes...) and has **no stone or render**; the owner's house is stone plus render | files named |
| Guards | `guardEdgeRails(runs, floorY, height, {style BAR/BALUSTER/GLASS})` (`stairRailings.ts`), `VOID_GUARD_HEIGHT` 1.10, `stairCompliance.ts` checks the edge guard >= 1.10 m (PAİY 38) | files named |
| Fixture | `evimStairHome.json`: 2 levels (0 and 3.258 m), 9 spaces, a 4.97 m stair hall reaching into the upper level, WINDOW sills 0.57–1.75 m (0.70 on the ground floor, 0.57 on the upper), **no OUTDOOR space**, no entrance classification | `packages/scene-engine/src/__fixtures__/` |

Not measured anywhere: fps, draw calls or triangles of the existing overview on a phone (open item "Performance budget check"). The overview facade
strip (E29-c, owner 2026-11-12) was reported **after** the E22f fix (`8d1d007a`, 2026-11-11); whether it still occurs is not known and is reproduced
first (§8, S0).

## 2. The envelope model
### 2.1 Scope and precedence
- **v1 envelope = a standalone home or villa** (a home with no `BuildingUnit`). For a flat that is a unit the outline includes party walls and an
  unscanned common core (decision 2), so a roof, a plinth, a plot or a facade finish would be false. A unit home shows its own block as today, with
  facade openings and balconies only, and the label "daire". Building-level roof, facade and plot belong to a later `Building.exterior`; once a
  home is a unit, the building's settings win (same rule as the north angle, P3-8a §7). The building envelope (union of unit footprints per building
  level) needs the exterior capture or a user-confirmed outline (§6).
- **One classifier.** Facade segments are the boundary of the closed outline at the envelope thickness (the shell's method). `exteriorWallRanges`
  stays for the classic 3B fade only.
- **Display only.** Nothing here edits a wall. Any cantilever, overhang or wall-opening change is "structural engineer required" and never automatic.

### 2.2 Stored versus derived
Stored: one small object `HomeExterior` (< 2 kB). Everything else (outlines, segments, openings, balconies, roofs, meshes, the surroundings layout)
is **derived** and never stored, so a rescan or a room move cannot leave stale ids. Finishes are stored per home or per level as `MaterialRef`, never
keyed by derived segment ids.

```ts
// packages/scene-schema/src/home.ts (new, strict zod; versioned so v2 can add `capture`)
HomeExterior = {
  v: 1,
  roof: { type: 'FLAT'|'GABLE'|'HIP'|'SHED', pitchDeg?: 5..50 (default 30; SHED 12), overhang?: 0..1.0 m (default 0.5; FLAT 0),
          ridge?: 'LONG'|'SHORT', fall?: number /* SHED azimuth, home plan deg */, parapet?: 0.15..1.40, accessible?: boolean,
          scope: 'TOP'|'ALL' /* default TOP: only the top level's roof patches; the rest are flat terraces */ },
  facade: { wall?: MaterialRef, plinth?: MaterialRef, roofing?: MaterialRef, frames?: ColorHex, byLevel?: Record<levelId, MaterialRef> },
  ground: { floorAboveGround?: number /* m, 0..60, default 0 = today's plate */ },
  plot: { style: 'SUBURB'|'VILLAGE'|'CITY'|'NONE', seed: uint31, width?: 12..120, depth?: 12..120 /* default: outline + 8 m each side, min 20 */ },
}
```

- **Where it lives.** A new nullable `jsonb` column `homes.exterior` on `Home` (`apps/api/prisma/schema.prisma`). **A migration is needed**: additive,
  nullable, no backfill, timestamp after `20261117120000_home_space_session_pose` and re-checked at merge, with a rollback file like the buildings one.
  Why a column and not the scene: a `SceneDocument` is per room and per design; the exterior belongs to the home, is edited by the same owner, and the
  home PATCH already carries `outerWallThickness`/`northAngle` under `baseUpdatedAt` (`homes.service.ts` `updateHome`). The PATCH gains `exterior`
  (validated by the shared schema), `HomeDetail` returns it, capability `home-exterior@1`, `packages/api-client` regenerated. A PATCH bumps
  `home.updatedAt`, which also invalidates the footprint cache for that home (accepted: a recompute is cheap).
- **Reused fields, not new ones:** thickness `t = outerWallThickness ?? ENVELOPE_DEFAULT_WALL (0.30 m, estimate)`; north from `homes.north_angle`.
- **`floorAboveGround`** is the answer to "how high does this home sit?": the ground plate sits at the lowest level's `baseY` today, so a flat on the
  6th floor would get a ground-floor window view and a slope house (street side storey 1, garden side storey 2) cannot be shown. Default 0 keeps today.
  For a unit it is derived from `BuildingLevel.elevation` and `BuildingUnit.by`. Per-side ground (slope) waits for the P3-1c ground lines (§6).

### 2.3 Pure engine functions (`packages/scene-engine/src/`, no three.js, no React)
| Function | Signature (sketch) | Job |
|---|---|---|
| `envelopeLevels` | `(input: DollhouseInput, o: {wallThickness: number; stairs?: readonly HomeStair[]}) => EnvelopeLevel[]` | Per level: `outer` (union of rooms grown by `t`, closed), `floorY`, `baseY`, `capTopY`, `capRegion`, `overhang = upper.closed - lower.closed`, `setback = lower.closed - upper.closed`, `notes[]`. Needs one backward-compatible change: `grownRoom`/`roomInfo`/`outlineOf` take an optional growth (default `WALL_THICKNESS`), so `homeShellMeshes` output stays byte-identical (existing shell tests and snapshots unchanged) |
| `facadeSegments` | `(lv: EnvelopeLevel, input, o) => FacadeSegment[]` | Ring edges after `simplifyRing(0.02)`; each carries `a`, `b`, outward normal, `y0`, `y1`, `sources[{spaceId, wallIndex, u0, u1}]`, compass label from north (label only), and `openings` |
| `facadeOpenings` | `(seg, rooms) => FacadeOpening[]` | Maps `room.openings` (same maths as `addOpenings`, projected out by `t`) to `{kind: 'WINDOW'\|'FIXED'\|'DOOR'\|'ENTRANCE'\|'BALCONY_DOOR'\|'SLIDING'\|'FOLDING'\|'PASSAGE', u0, u1, sill, head, openingId, spaceId, confidence}`. PASSAGE is kept (a void), not skipped. An opening that straddles two boundary intervals is split, not dropped. Overlapping apertures: first wins, the other gets note `FACADE_OPENING_OVERLAP`. Window or door sill below 0.90 m on a storey above ground gets `NEEDS_GUARD` (PAİY 38, a note) |
| `entranceOf` | `(env, input) => {segmentId, openingId} \| null` | The first DOOR (`entranceOpeningIndex`) of the lowest level's exterior wall; defines the generic "front" (road, driveway side). No entrance: the seed decides |
| `balconies` | `(input, env, o) => BalconyModel[]` | §2.5 |
| `roofPatches` / `roofFor` | `(env, settings) => RoofPatch[]` / `(patch, settings, rooms) => RoofResult` | §2.6 |
| `envelopeMeshes` | `(env, balconies, roofs, exterior, detail: 'HIGH'\|'LOW') => EnvelopeMeshes` | Merged `MeshData` per level and per **material slot** (`skin`, `plinth`, `band`, `frame`, `glass`, `reveal`, `parapet`, `guard`, `roof`, `soffit`); the engine knows slot names, the web layer maps slots to materials |
| `envelopeStats` | `(m: EnvelopeMeshes) => {triangles, drawCalls}` | Static budget numbers for tests (like `HomeShell.triangles`) |

### 2.4 Outlines, thickness and the facade skin
- The polygon is the scan's inner face. The outer face is the inner face plus `t` on **every** boundary edge (uniform growth, then the same union and
  gap closing as the shell). With `t = 0.30` gaps up to 0.60 m between separately scanned rooms already overlap; `SHELL_CLOSE` still handles notches.
- **Hollow bands.** `bakeHomeLevels` walls are 0.10 m. The skin is therefore a **separate layer at stage `out` only**, gated by the same `capsOn`
  fraction as today's closing parts, so no air gap shows at wall tops, at the level-stage clip cut or at reveals. At level and room stages the skin is
  hidden and the baked walls show exactly as now. Each opening gets reveal quads (depth `min(t - 0.05, 0.25)`) so the 0.10 baked wall behind it is not
  seen as a hole. A null `exterior` means **derived defaults, not today's shell**: roof per Q1, `t` default, seed = hash of `home.id` (stable, not personal data); settings are never written just because a page was viewed. Only the S6 flag `?exterior=1` off falls back to `homeShellMeshes`.
- **Storey continuity.** The skin of level L spans `[baseY(L), baseY(L+1)]` with a `band` (slab edge) over the slab zone, so no light strip appears at
  a floor boundary (absorbs E29-c for the outside stage). Where the upper outline is within 0.08 m of the lower one and parallel it is snapped to it
  (scan misalignment, not a design step). The level previewed on hover (E22a/b) takes its skin look from the preview look, so an opaque skin never hides the isolated level. A 0.40 m `plinth` band (estimate) runs along the ground-touching skin. Genuine overhangs (>= 0.08 m) get a soffit; setbacks get a terrace (§2.6).
- **Stair hall and tall rooms.** A facade segment's top is `max(level capTopY, max source room top + slab)`; those rooms stay subtracted from the
  cap (`TALL_MARGIN`), as in the shell. A hall with no scanned openings is a blank segment.
- **Rectangular decomposition.** A segment's face is the rectangle minus its opening rectangles (stacked or elevated apertures allowed); use the exact
  decomposition helper named in E22g (verify its file) instead of the cursor extrusion.
- **Detail.** `HIGH`: frames (mullion/sash lines), glass pane, reveals, sill and lintel bands, balcony guards. `LOW` (touch tier or > N openings):
  flat dark quads as today plus the skin, no frames, no soffit detail.

### 2.5 Balconies, terraces and the unscanned balcony
Each OUTDOOR space becomes a `BalconyModel {spaceId, levelId, slab ring, slabY, depth, support, kind, attached segment ids, free runs, guard}`.
- **Support.** `ON_GROUND` (slab y within 0.30 m of the ground: a paved terrace, no guard unless it steps down >= 0.50 m, an app rule), `ON_TERRACE`
  (slab within 0.15 m of a lower `capTopY`: it is just that terrace), else `CANTILEVER`. Cantilever depth > 1.50 m gets a note (PAİY 41 limits a
  çıkma to 1.50 m with >= 2.40 m clear below; **a note, never an error: scans are as-built**), and "structural engineer required" for any edit.
- **Open balcony.** Slab 0.15 m (estimate) with edge band, guard on the free runs (not within 0.15 m of the building) at 1.10 m (PAİY 38; the repo
  check is `stairCompliance.ts`). Style option `SOLID` (today's parapet, default for compatibility) or `RAILING` via `guardEdgeRails` (BAR, BALUSTER
  with the 0.10 m sphere rule, GLASS). Balcony doors on the building wall get kind `BALCONY_DOOR`.
- **Glazed balcony (cam balkon).** An OUTDOOR space whose scan walls carry WINDOW, FIXED_GLAZING or FOLDING_GLAZING openings covering >= 60 % of an
  edge is drawn as glazing from slab to its `ceilingHeight` on that edge (glass slot, thin frames) with a roof slab, not as an open terrace. Common on
  Turkish houses and present on the owner's.
- **Loggia.** An OUTDOOR polygon >= 70 % inside `closed` is a recess: slab plus a guard on the mouth edge, no cantilever.
- **A balcony that was not scanned.** No slab is invented. A DOOR (or FOLDING_GLAZING) on an exterior wall above the ground, with no OUTDOOR space
  beyond it within 0.15 m, gets a **French-balcony guard** across the opening (1.10 m, `guardEdgeRails`) and a facade note `BALCONY_NOT_SCANNED`
  with the hint "Balkonu tara". The user may promote it to a default balcony (depth 1.20 m, door width + 0.30 m, marked "tahmini") by an explicit tap.
- **Terraces** are the `setback` regions (`capRegion` pieces): flat, with a waterproofing upstand or guard on free edges (§3).

### 2.6 Roofs
A roof patch is a connected piece of a level's `capRegion` that no storey stands on; `scope TOP` roofs only the highest level's patches, the others are
flat terraces. All pitched roofs are a surface over the patch grown by `overhang`; eave height = the level's `capTopY`.

| Type | Parameters | How it closes over an irregular footprint | Refused |
|---|---|---|---|
| FLAT | `parapet` (default 0.50 non-accessible; 1.10 if `accessible`), slab 0.20 | Cap as today plus a parapet ring on free edges (not along an upper storey) | never refused |
| SHED | `pitchDeg`, `fall` azimuth (default: across the shorter side of the patch's minimum-area oriented rectangle) | One plane over any simple polygon; vertical faces from each edge up to the plane (earcut for the top) | none |
| GABLE | `pitchDeg`, `ridge` axis (default LONG of the oriented rectangle), `overhang` | Plane function `h = eave + tan(p) * (half - abs(u - ridge))` clipped by the grown polygon (intersection via `differenceMulti(A, differenceMulti(A, B))`, since only union and difference exist in `offsetRing.ts`); gable ends are the walls extended up | `ROOF_SHAPE_UNSUPPORTED` when patch area / oriented-rectangle area < 0.88 or it has more than one reflex vertex (L and T shapes: v2 splits into wings) |
| HIP | `pitchDeg`, `overhang` | Convex patches only: each edge's plane clipped by the bisector half-planes (Sutherland-Hodgman), exact and O(n^2) | `ROOF_NOT_CONVEX` (hull fill < 0.97): falls back to FLAT with a note. A general straight skeleton is **not** in the repo; a library needs a licence check first, so it is not specified |

Checks (all notes, not errors): `ROOF_BELOW_CEILING` (the roof underside at any top-level room vertex is below that room's top, e.g. attic rooms with
knee walls, which RoomPlan flattens: P3-1 results §3d), `RIDGE_HIGH` (ridge > 4 m above eave: verify), `ROOF_SCHEMATIC` always (the roof is not
surveyed). The user's choice is never overridden.

## 3. Architectural correctness (licensed-architect view)
- **What this is.** An approximate massing for design and communication, not a survey, an elevation or a permit drawing. The outside stage keeps the
  label (extend `homes.overview.roofSchematic`): "Dış görünüm yaklaşık gösterimdir; rölöve veya ruhsat çizimi değildir." No dimension from the skin, the
  roof, the plot or the neighbours may be exported as measured. DXF elevations (görünüş) stay a later task and would reuse `FacadeSegment`.
- **Must be labelled "tahmini":** outer wall thickness (default 0.30 m: typical insulated hollow-brick or stone-faced wall is roughly 0.25–0.40 m;
  ask the user to measure at a window reveal, as the plan-export dialog does), slab zone, parapet and upstand heights, plinth, the whole roof (type,
  pitch, eave, ridge), the facade finish, the ground and slope, the plot and every neighbour. Not an estimate: opening width, height and sill (scan,
  working target about +-1–2 cm for a 1/50 plan, still unverified outdoors), storey heights from level elevations and ceilings.
- **Verified articles used (mevzuat.gov.tr, 2026-11-04, re-check before quoting):** PAİY 28 (habitable clear height >= 2.60 m: storey zone = floor-to-floor
  minus clear; the owner's home is 3.258 m with 2.75 m ceilings), PAİY 38 (guards >= 1.10 m; gaps must not pass a 0.10 m sphere; a window with sill < 0.90 m
  needs guarding), PAİY 41 (çıkma up to 1.50 m, >= 2.40 m clear below). Cantilever depth, guard height and sill guarding are therefore **notes**, never
  errors (app rule: as-built).
- **Practice, not verified, no article quoted (verify in the current text or the plan notes of the parcel):** roof pitch (plan notes often cap pitch
  and eave height; the app range 10–45 degrees with default 30 is a modelling choice), eave overhang (0.4–0.6 m typical), parapet on a non-accessible
  flat roof (waterproofing upstand ~0.15 m minimum, 0.50 m default here), garden setbacks and building distances (not checked: the plot is decoration).
- **Never shown on the plot:** parcel lines, emsal, TAKS/KAKS or setbacks. The plot is a lawn, not a cadastral shape.
- **Structure.** Cantilevers, overhangs and stair-hall walls are shown as scanned; editing them is "structural engineer required".
- **Incomplete scans.** The skin covers scanned rooms only. A level with no scanned room draws nothing. Rooms with `placed: false` use the existing `homes.overview.unplaced` text (`HomeShell.unplaced`); rooms that were
  **never scanned are invisible to the system** (no count is claimed), so the label says the outside "may be incomplete". Garages, shafts and cores are not invented.

## 4. Surroundings v1
Generic, address-free, deterministic. No map, no geolocation, no photo, no download.

- **`surroundingsLayout(p) => SurroundingsLayout`** (pure, `surroundings.ts`). Input: plot (`style`, `seed`, `width`, `depth`), the lowest closed outline,
  `entranceOf` (front side), north angle, `floorAboveGround`, `tier: 'touch'|'desktop'`. PRNG: mulberry32 on `seed` (`exterior.plot.seed`, else the hash of `home.id`; never from an address or time). Output: `ground` ring, `road` strip on the front side (the entrance side; else seeded), `driveway`, `hedge/fence` runs,
  `trees[{x,z,scale,rot,variant,tint}]`, `neighbours[{x,z,w,d,h,rot,roof,tone}]`, `contactShadows[]`.
- **Rules.** Trees: Poisson-disc, radius >= 3 m, none within 3 m of the building or on the driveway. Neighbours: ring beyond the plot, never closer than
  8 m to the outline, height <= 1.3x the home's height in the outside view so the home stays the hero (SUBURB 6–9 m gabled, CITY 15–30 m flat with a
  repeated window texture, VILLAGE 4–6 m). **The window view uses the same layout** (§4.1) so the outside and the inside agree.
- **"Living area" at 30 fps (proposed counts, to be confirmed by S0 measurement):** touch tier <= 40 trees, <= 12 neighbours, desktop <= 80 and <= 24.
  Trees are 3 low-poly variants (<= 40 triangles) in one `InstancedMesh` with `instanceColor`; neighbours are one instanced box mesh plus one instanced
  roof mesh with a shared procedural window canvas texture (one 128 px texture); ground, road and contact-shadow decals are 3 more draw calls.
  **Total <= 8 draw calls and <= 6 000 triangles on touch, <= 20 000 on desktop.** Nothing animates (no wind, no moving clouds: either would break
  `frameloop="demand"`).
- **Sky and sun.** `scene.background` is a procedural vertical gradient canvas (as `SkylightSkyCard`, `MeshBasicMaterial`-style, `toneMapped=false`) and a
  linear `Fog` in the horizon colour hides the plot edge. One `hemisphereLight` plus **one** directional sun. **No shadow maps on the touch tier**;
  desktop may add a single 1024 px map for the building only. Baked "blob" decals give contact shadows under the building and trees.
  Fixed generic sun: compass azimuth 180 (south) at elevation 40, rotated by the north angle. When `north_angle` is null, the sun is today's fixed light.
- **Stage lighting.** The existing three-light setup stays for the level and room stages. Sky colour, fog and sun intensity are lerped with the stage's
  `closing` fraction, so the look does not pop when the city drops.
- **North chain and sign.** `Building.northAngle` = counter-clockwise in plan view from -z (P3-8a §7); `ExteriorLight.azimuth` = clockwise from -z. A naive
  sum is a sign bug. Home plan azimuth of a compass azimuth A is `A_plan = A - northDeg (mod 360)`; the room editor's value additionally subtracts the
  room's `rotationY`, and for a unit the chain is room -> home -> building (`bRotationY`) -> north. Required test with a worked example: north angle +90 degrees
  (north points to the plan's left, -x), sun from the south (A = 180) -> `A_plan = 90` (the light comes from +x). `homes.north_angle`'s convention
  is unverified and is **pinned in S5** (a UI that sets it shows a north arrow on the plan first).

### 4.1 The window view from inside a room
- **What the user sees:** sky, horizon haze, trees, neighbours and ground at the correct height and orientation (an upper floor looks over the trees), the
  sun from the right direction, from the **same generic layout** as the outside, plus the home's own wings at `LOW` detail (courtyards and near walls read right, not as fake sky).
- **How (cheap).** The home side renders the surroundings **once** into an equirect or cube texture (1024 x 512 on touch, 2048 x 1024 on desktop;
  `CubeCamera` at the room's centre, level floor + 1.5 m + `floorAboveGround`), cached per `(home.updatedAt, exterior hash, level)`, disposed on leaving
  the room. Each exterior window's glass is a **portal**: a quad over the glass bounds (`OpeningGlass.bounds` already reports them; the opening rectangle
  for procedural windows) with a tiny `ShaderMaterial` sampling the texture by the view ray (no parallax, correct from every angle), depth-write off.
  Cost: one draw call per window, one texture. Fallback on a low-end device or an upload failure: today's flat background.
- **No `editor.store.ts` change** (owned by another team). The panorama is not document state: the page that mounts the editor for a home room
  passes `{texture, yawRad, eyeHeight}` through a new React context `WindowViewProvider` in `apps/web/src/windowView/` (RoomPlan window owns it).
  The editor side needs one consumer hook in `three/glazedOpenings.ts` or the glass material, reviewed by the editor team. Ownership of
  `Viewport.tsx` and `glazedOpenings.ts` is **not verified**; only `editor.store.ts` is confirmed as the other team's.

## 5. Performance and loading
| Stage | Loads and draws | Drops |
|---|---|---|
| `out` | baked rooms as today + envelope skin (`HIGH` or `LOW`) + surroundings (instanced) + sky/fog + sun lerped in | nothing |
| `level` | chosen level and its context band as today (E22b), the level ground plate (`homeLevelGrounds`) | skin, roof, surroundings **hidden** at the end of the move (kept, not rebuilt on return); **disposed** in the room stage or on unmount |
| `room` | the focused room (and portal rooms) as today + the window-view texture of that room | everything else exterior |

- **Memoise** (pure functions, `useMemo` after the home loads, never on the click path): envelope by `(home.updatedAt, exterior hash, t, detail)`;
  layout by `(seed, plot, outline bbox rounded 0.5 m, north, style, tier)`; panorama by `(updatedAt, exterior hash, levelId, tier)`. The outside stage
  must not recompute on a stage change.
- **LOD.** `deviceTier() === 'touch'` (only `desktop|touch` exist in `apps/web/src/lib/device.ts`) selects `LOW` and the touch counts; a home with
  more than 150 facade openings also goes `LOW`. Roof overhang soffits and frames are `HIGH` only. Vision §4 still holds: no interiors for a building
  view (P3-8 view loads shells only).
- **Proposed budget for the outside stage on the phone:** <= 120 draw calls, <= 80 000 triangles, <= 16 MB textures, 30 fps at the 5th percentile in
  Low Power Mode. Envelope (4-level home): <= 25 000 triangles `HIGH`, <= 8 000 `LOW`, <= 6 draw calls per level (skin/frame/glass/band/roof/guard,
  merged across a level).
- **Measuring.** Slice S0 records the **current** overview baseline first (`?perf=1` mounts `apps/web/src/embed/PerfMeter.tsx`, which posts fps
  to the host; `RendererInfoProbe` gives draw calls and triangles in dev builds) on Evim in the web page and on the owner's phone. Static budgets run in
  CI through `envelopeStats` and a `surroundingsStats` count. The numbers above are proposals until S0 exists.

## 6. What needs the exterior capture (later slice, S8)
P3-1c has not been run; the protocol is [P3-1c-run-protocol.md](P3-1c-run-protocol.md) (Turkish). GO needs F1, G1, G2, D1, D2, T1 (a full run adds A1/A2);
NO-GO means the envelope stays as built here. If GO, the result is **numbers only** (CON-12) stored in `HomeExterior` v2 as `capture`:

| Capture output | Constrains | Rule |
|---|---|---|
| Ground footprint from the walked path and facade planes (F1, F2: <= max(1.5 %, 5 cm)) | the ground-level outline | Compare with the interior-derived outline by `footprintFit`; inclusion >= 95 % and wall gap within +-10 cm (A1/A2) else a warning and no snap; the interior outline wins where it exists |
| Eave and ridge heights (tap at the roof edge, H1 <= 5 %) | roof | Proposes `pitchDeg`; never overrides the user's choice; the interior heights (cm-accurate) win for levels that were scanned |
| Per-side ground lines (H1 pass) | terrain | Replaces the flat `floorAboveGround` with per-side ground (the owner's slope house) |
| Garden, pool, car-port corners (G1 <= max(3 %, 10 cm)) | plot and OUTDOOR ground spaces | The garden becomes part of the home (`SpaceKind.OUTDOOR`, decision 2026-10-30), not a RoomPlan scan |
| Balcony overhang (G2 <= 10 cm) | balcony depth | Check or override of the interior-derived depth |
| Material labels per facade (Taş, Sıva; chips Sokak/Bahçe/Yan) | `facade.byLevel` suggestions | **Labels only**, never images or meshes; recognition is M9 |

The building envelope (apartment block, mall) also waits here: units give only their own outlines and the common core is unscanned (decision 2).

## 7. Privacy, licences, cost
- **KVKK / CON-12.** No address, coordinates, geocoding, map tile or photo anywhere; `HomeExterior` holds no location (a test asserts the zod schema
  has no such field). The seed is random. Real map context stays a **later opt-in** with a licence check (OSM is ODbL with share-alike and attribution;
  commercial 3D city tiles usually forbid caching; neither is decided here). User data is not used for training (consent doc 2026-11-10).
- **Licences.** Everything is procedural: trees, neighbours, sky, window canvas, stone and render textures. No glTF pack, no downloaded texture, no new
  dependency (no GPL/AGPL; no straight-skeleton library). If an asset pack is ever added, record its licence in the PR and in
  `docs/tasks/mobile/` before merge; prefer CC0.
- **Cost.** No paid model, no storage beyond a < 2 kB column, no network. Engine work is pure CPU on the client.

## 8. Slices (engine first; each testable alone)
| Slice | Content | Needs | Parallel |
|---|---|---|---|
| S0 (prerequisite, not a slice) | Baseline: reproduce E29-c on Evim; record fps/draw calls/triangles of today's overview (web, phone) in a results file; no code | owner's phone | with everything |
| S1 | `envelopeLevels`, `facadeSegments`, `facadeOpenings`, `entranceOf`, optional growth parameter, types file `homeEnvelopeTypes.ts` | S0 optional | first; freezes the types |
| S2 | Roofs (`roofPatches`, `roofFor`, FLAT, SHED, GABLE, HIP convex, refusals) | S1 types | with S3, S4, S5 |
| S3 | `balconies` (open, glazed, loggia, terrace, French guard, unscanned rule) | S1 types | with S2, S4, S5 |
| S4 | `surroundingsLayout`, `envelopeStats`, `surroundingsStats`, north/sun helper with the worked-example test | none | with S2, S3, S5 |
| S5 | `HomeExteriorSchema`, migration, API PATCH/GET, capability `home-exterior@1`, api-client regeneration, API unit and e2e (isolated DB of this worktree only), pin `homes.north_angle` convention | none | with S1–S4 |
| S6 | Web: `envelopeMeshes` to materials, procedural `stone`/`render` kinds in a new `apps/web/src/rooms/facadeMaterials.ts` (not in `editor/`), outside stage behind `?exterior=1`, surroundings instanced meshes, sky/fog/sun lerp, "Dış görünüm" card with a north control (plan arrow), labels | S1–S5 | none |
| S7 | Window view: `WindowViewProvider`, cube render, portal material, fallback; editor hook handed to the editor team | S4, S6 | after S6 |
| S8 | Exterior capture import, ground lines, building envelope | P3-1c GO | later |

**Tests.**
- *Engine (S1)*: on `evimStairHome.json`: (a) with `t = 0.10` each level's `outer` area equals `homeShellMeshes(...).levels[i].closed` area within 1e-6 (the new
  code agrees with the shell); (b) every WINDOW/DOOR on a boundary wall appears exactly once in the segments with its width, sill and height, none from
  interior walls; (c) the sum of segment lengths equals the ring perimeter and the ring is simple; (d) area grows monotonically with `t`; (e) the 4.97 m
  hall raises its segment top; (f) `outerWallThickness` null falls back to 0.30 and sets the "tahmini" note; (g) real sills: the upper living window (sill 0.57) gets `NEEDS_GUARD`, the ground one (0.70) does not.
- *Synthetic fixtures (the real fixture has no OUTDOOR space and only 2 levels)*: an upper-floor balcony 3.1 x 3.6 m (open, glazed, cantilever 1.80 m
  note), a terrace on a lower roof, a door with no OUTDOOR (French guard + `BALCONY_NOT_SCANNED`), an L-shaped top level (GABLE refused, HIP refused,
  SHED fine), a 3-level setback home, a ground-floor entrance door (front side), a 6th-floor unit (`floorAboveGround`).
- *Properties*: roof meshes are closed over the grown patch (no gap above the eave, edge-manifold), roof height never below the eave, `ROOF_BELOW_CEILING`
  fires on a known attic case; segment openings never overlap after resolution.
- *S4*: same seed -> deep-equal layout, different seed differs; no instance inside the outline grown 3 m; counts <= caps; no instance on the driveway; north worked example.
- *Web*: component test with the mocked `Canvas` pattern of `HomeOverview.test.tsx`: skin only at `out`, hidden at `level`/`room`, surroundings disposed
  (geometry `dispose` spy), flag off = today's output unchanged. API: PATCH validation (bad pitch, extra keys), `baseUpdatedAt` conflict, 304 caches unaffected.

**Turkish device steps (owner, phone and web 5573).** 1) Evim'i aç, "Dışarıdan" aşamasında bina, çatı, cephe, arsa ve ağaçları görmeli. 2) "Dış görünüm"
kartından çatıyı Beşik/Düz/Kırma/Tek eğimli seç; çatı yaklaşık etiketi görünmeli. 3) Pencere ve kapılar taranan yerde olmalı; balkon varsa korkuluklu.
4) Bir kata in; ağaçlar ve komşular kaybolmalı, kat ve oda açılışı eskisi gibi kalmalı. 5) Bir odaya gir, pencereden gökyüzü ve ağaçlar görünmeli; üst kat
daha yüksekten bakmalı. 6) Kuzey açısını ayarla; gölge/güneş yönü planla uyuşmalı. 7) Web'de `?perf=1` ile kare hızını ölç (telefonda yöntem doğrulanmadı). 8) Balkon kapısı
olup balkonu taranmamış bir odada "Balkonu tara" uyarısı çıkmalı, balkon uydurulmamalı.

## 9. Open questions for the owner (answer with one word)
1. **First roof for a home that has none chosen: Beşik or Düz?** Recommendation: **Beşik** (gable, 30 degrees, eave 0.5 m): your own house and most Turkish houses; the user can change it.
2. **A door to an unscanned balcony: Korkuluk, Balkon or Hiç?** Recommendation: **Korkuluk** (only a French-balcony guard and the hint "Balkonu tara"; no slab is invented).
3. **How high does the home stand above the ground: Girsin or Türet?** Recommendation: **Girsin** (the user types metres above ground, default 0 = today; a flat that is a building unit derives it from the building later).
4. **Where do the exterior settings live: Kart or Sekme?** Recommendation: **Kart** (a "Dış görünüm" card on the home page opening one sheet; the views stay display-only).

(Real map context as a later opt-in is already recorded in the brief and is not asked again.)
## 10. Self-critique and what could not be verified
- **No measurements exist.** Every budget is a proposal; S0 must record the baseline before the numbers are trusted. I could not run anything (reading only).
- **Not verified:** who owns `Viewport.tsx`, `glazedOpenings.ts` and the page that mounts the editor for a home room (only `editor.store.ts` is
  confirmed as the other team's); where the E22c exact rectangle-decomposition helper lives; the sign convention of `homes.north_angle` and of
  `rotationY` in the room-editor azimuth chain (the worked-example test settles it); whether E29-c still occurs after E22f; the 8 000/25 000
  triangle and 16 MB figures; whether the phone WebView can hold a 2048 px cube or an extra `ShaderMaterial` portal per window inside the 30 fps
  budget (the touch size 1024 x 512 is a guess); whether `homeShellMeshes`' `Builder` API can be reused for roofs without export changes.
- **Regulation limits.** Only PAİY 28, 38 and 41 are cited, as in the architect brief. Roof pitch, eave, parapet on a non-accessible roof and setbacks are
  "practice, verify". The 0.30 m default wall is a typical figure, not a rule. The guard rule "step >= 0.50 m" for a ground terrace is an app rule.
- **Weak spots.** (1) A uniform `t` on all boundary edges over-thickens a wall that is really a party wall at the building edge; v1 scope (standalone homes)
  limits this. (2) GABLE and HIP refuse L/T shapes, which are common in villas; the fallback is FLAT with a note, and wing splitting is v2. (3) The glazed
  balcony threshold (60 %) and loggia threshold (70 %) are guesses to be tuned on the owner's balconies. (4) The cube-map window view has no parallax and
  shows a generic city, not the real street; that is the intended trade-off. (5) `floorAboveGround` is one number, not terrain; the owner's slope house is
  only approximated until S8. (6) A single `home.updatedAt` bump on every exterior edit invalidates the footprint cache; cheap now, worth watching at
  50 units per building.
- **Rejected.** Raising `WALL_THICKNESS` globally (changes every snapshot, hollow bands); a stored derived outline (stale on rescan); map tiles or street
  imagery (KVKK, licences); billboards for the window view (wrong when the camera orbits).

### Owner answers (2026-11-15, asked in the RoomPlan window)
1. First roof: gable (30 degrees, eave 0.5 m); a footprint it cannot close falls back to flat with a note.
2. A door to an unscanned balcony: a guard only, with the hint "Balkonu tara"; no slab is invented.
3. Height above ground: typed by the user, default 0 (recommendation, not asked separately).
4. Settings live in a "Dış görünüm" card on the home page (recommendation, not asked separately).
The nullable `homes.exterior` column and its additive migration are approved.
5. Demo default (asked after the web slices): **the skin stays OFF** (`EXTERIOR_SKIN_DEFAULT = false`, `apps/web/src/rooms/exteriorFlag.ts`). The owner
   tries it on the web with `?exterior=1`; it is switched on (web and phone) only after he has seen it and the frame rate is measured (§5, P3-gates.md).

### After S1 (2026-11-15): findings on Evim and the owner's answers
- Evim's upper outline has a notch, so the default gable was refused and fell back to flat. Owner: **build a gable on notched (L, T) plans by splitting
  the patch into rectangular wings** (valleys and ridges computed); a new engine slice, S1b.
- Three doors of an upper room open to the outside of the closed outline and got a guard with "Balkonu tara"; they are probably doors to rooms
  that were never scanned. Owner: **ask the user per such door** (balcony / unscanned room / exterior door) in the "Dış görünüm" card; until
  answered it is drawn as plain wall, no guard is invented. The answers are stored in `HomeExterior` (by opening id).
- S1 does not take its level outline from `buildingLevelOutline`: that one simplifies the outline (0.02 to 0.16 m² off the shell on Evim). The
  envelope uses the shell's own method. Unifying the two is a separate task.


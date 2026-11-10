# CV2-23 — Editor ceiling types (spec)

Status: rev 2, 2026-11-10 (owner and coordinator answers folded in, §9). Spec only, no product code. Base `origin/main` c4bd444f, branch `feat/cv2-23-ceiling-types`
(worktree `/Users/ulasctmac/projects/wt-23`). Needs an independent architect review before C0 is dispatched.

## 0. Owner request and context

- Owner, 2026-11-10: plan **all** ceiling types together:
  - finished flat;
  - suspended grid: 600×600 tiles, plus 600×1200 and 300×1200 modules;
  - exposed/industrial: no flat-plane look, often painted black, beams and ducts;
  - slat/baffle;
  - coffered;
  - sloped/beamed: the ceiling is not one flat plane.
- On a grid ceiling, panel, linear and spot fixtures must **snap to the tile grid**.
- The room-scan detector (keyif-41 window) adds a ceiling-type classifier, phase C1 of
  `/Users/ulasctmac/projects/keyif-detector-folds/docs/tasks/mobile/DETECTOR-CLASSES-03-expansion-plan.md` §5:
  - rev 2: the classifier has 9 labels: `flat`, `suspended_grid`, `slat_baffle`, `coffered`, `exposed`, `beamed`,
    `vaulted_sloped`, `stretch_membrane`, `wood_panel`, plus `abstain` (§6 has the mapping);
  - frames are voted and **the user confirms**;
  - phase C2 adds the detector classes `ceiling_duct` and `ceiling_beam`;
  - phase C3 adds segmentation and lifting to 3D.
- The scan **proposes** the editor value and the user **confirms** it.

## 1. Current state (verified on c4bd444f)

### 1.1 Model

- **Room geometry** (`RoomDocument`, `packages/scene-schema/src/index.ts`):
  - one flat `ceilingHeight` (l.225);
  - `ceilingAreas`: dropped rectangles (l.143-145, l.234). `validateCeilingAreas` allows at most one
    (`packages/scene-engine/src/ceilingAreas.ts:73-90`);
  - `ceilingFrame`: a tray border band (l.154-158, l.236);
  - `structures`: kinds `COLUMN` and `WALL` only (l.170-184), always floor to ceiling;
  - `surfaceColors.ceiling`: a captured colour (l.110).
- **Design finish** (`SceneDocument.ceiling`, l.618) is a `MaterialRef`: `key` plus an optional
  `productId`/`variantId` (l.396-401).
  - Repeat size, paint hex and PBR maps are **not** in the scene. They come from the product's `ProductSurfaceSpec`
    (`apps/api/prisma/schema.prisma:643-659`), exposed to the editor as `SurfaceSpec`
    (`apps/web/src/editor/surfaceProducts.ts:7-23`, ceiling resolution at l.47, l.119-121).
- **Recess holes are not stored.** `ceilingHoles` are derived per render from recessed ceiling guests
  (`packages/scene-engine/src/ceilingHoles.ts:20,54,84,144`, `apps/web/src/editor/ceilingHoleSelectors.ts:70`).
- **Capture keys** `structure.beam`, `structure.bulkhead` and `structure.tray_ceiling_step` exist
  (`packages/scene-schema/src/taxonomy/registry.ts:158-160`). Only `structure.bulkhead` becomes geometry: a
  `ceilingArea` (`apps/mobile/src/capture/structures.ts:81-136`). A beam is a captured object only.
- **Nothing exists** for a ceiling type, a grid, cell snapping or a ceiling member (beam or duct) on main.
  - Sloped ceilings exist only on `feature/p3-0-home-model` (LV-5e, §1.5).
- **Fixtures:**
  - the fixture types are `SPOT`, `PANEL`, `LINEAR`, `PENDANT`, `CHANDELIER`, `LED_STRIP`, …
    (`packages/scene-engine/src/lighting.ts:9-19`);
  - PANEL and LINEAR are downward cones (l.112-122, l.164-168);
  - flush fixtures are `SPOT`, `LED_STRIP`, `PANEL` and `LINEAR` (`mountRules.ts:37`).

### 1.2 Ceiling height readers

- **`ceilingElevationAt(room, x, z)`** (`ceilingAreas.ts:150-167`) reads one point.
  - An area wins over the frame; otherwise the result is `ceilingHeight`.
- **`localCeilingOver`** (`ceilingFit.ts:41-50`) is the minimum at the **centre and the four corners**. It is main's
  only "footprint minimum".
  - Callers: `verticalFit` (l.196-210, used by the validator `validation.ts:651-672`), `capturedOverflow`
    (`ceilingCheck.ts:139`), the drop helpers and `editor.store.ts:1299-1300`.
  - It **misses a narrow lower region** (for example a beam) that crosses the middle of a footprint.
- **Centre-point readers** (peer notes confirmed):
  - AI layout CEILING candidates: `layout/candidates.ts:460,661`;
  - wall-mount candidate height: l.609;
  - `layout/livingPair.ts:204`;
  - default spots: `defaultSpots.ts:338`;
  - web: `buildPlacedItem.ts:98`, `editor.store.ts:3839,3996,4403,4447`, `PlacedItemMesh.tsx:226,571`,
    `MountSwitch.tsx:100`, `FamilyOptionsSection.tsx:44`.
- **Cornice (CV3-04)** `corniceCells` (`runs/parts.ts:240-275`) samples a 3×3 grid over the module and 3×2 points per
  box. Run top alignment (`runs/layout.ts:74-82`) samples the centre and corners.
  - Both are correct for flat steps that are wider than the sample spacing.
  - Both are wrong for a narrow member and for a pit-shaped slope.
  - The validator, by contrast, uses `localCeilingOver`. The peer was right: they should share one footprint minimum.
- **Curtain-rail ceiling mount:** `railMount` lowest ceiling (`curtainRails.ts:60-90`) samples t = 0, ½, 1 plus the
  crossings with area and frame edges. Members would need their edges added there.

### 1.3 Recess

- `RECESS_ENABLED` is off by default (`apps/api/src/config/env.schema.ts:20`).
  - While it is off, the guest depth resolves to 0 and the ceiling host is never reached (`recessCeiling.ts:1-10`).
  - The share guard is at `sharing.service.ts:219`.
- **Hosts:** a ceiling **plane** per region: `flat`, `frame`, `area:i` (`recessCeiling.ts:39-60,156-177`).
  - Usable depth = drop below `ceilingHeight` + `CEILING_EDGE_THICKNESS` (0.10, `extrude.ts:34`) − `RECESS_CLEARANCE`
    0.02 (`recessCeiling.ts:187-196`). A flat ceiling therefore allows 0.08.
- **Rules:**
  - 3 cm margin from every boundary of the region (`RECESS_MARGIN`, `recessPlacement.ts:23`);
  - flange lip 8 mm (l.37);
  - at most 64 holes (l.44);
  - circular SPOT only (`validation.ts:1163-1167`);
  - issues via `ceilingRecessIssues` (`validation.ts:1198-1199`).

### 1.4 Rendering and lighting (web)

- **Meshes:**
  - the ceiling slab: `ceilingTop`, `ceilingEdge` (the 10 cm rim);
  - `droppedCeilingTops/Risers` and `ceilingFrameTops/Risers` (`extrude.ts:136-196, 624-725`);
  - the main plane mesh at `ceilingHeight` (`RoomShell.tsx:1226-1229`);
  - the per-plane hole geometry from the hole feed (l.612-638).
- **Visibility:**
  - `ceilingVisible(cam.y, room.ceilingHeight)` (`scene-engine/src/visibility.ts:60`) hides the ceiling the moment the
    camera rises above it;
  - otherwise the ceiling fades in (`RoomShell.tsx:1018-1040`);
  - `shellFade.ceiling` (`shellFade.ts:9`) drives the items;
  - ceiling items fade to at least `CEILING_ITEM_GHOST = 0.3` (`shellFade.ts:24,39`);
  - the ceiling is pickable only while `ceilingSolid()` (≥ 0.5, `RoomShell.tsx:1874`);
  - its raycast pushes hits back by 1 mm so flush spots win (l.1880-1890).
- **Lighting:**
  - there is **no ceiling bounce on main**;
  - interior base light is one `ambientLight` (`Lights.tsx:63-65`; task 57-A removed the hemisphere);
  - a lamp-scaled ground-only hemisphere ("P3b") is proposed in CV2-20 (`feat/cv2-20-spot-optics`,
    `CV2-20-spot-optics.md` §11.4), owner decision pending;
  - CV2-20 also makes the **default spot recessed** for new placements.
- **Ceiling drag** intersects a frozen horizontal plane (`three/ceilingDrag.ts:10`, `PlacedItemMesh.tsx:1597`).
  - There is no ceiling snapping.
  - Floor items snap to walls (`snap.ts:7`, 12 cm).

### 1.5 LV-5e sloped ceilings (only on `feature/p3-0-home-model`)

Commits 3debaa60, 1cab91e8, 56a5d3d2, ae9a10c4, b4ceb525 and 0bdc600f. Spec
`docs/tasks/mobile/LV-5e-sloped-ceiling-transition.md` on that branch.

- **Model:**
  - `CeilingTransitionSchema = CHAMFER{run} | FULL`, optional on `CeilingArea` and `CeilingFrame`;
  - areas may carry `polygon` and `split` (LV-5c step line);
  - `elevation` stays the largest drop.
- **Engine** `ceilingSurface.ts`:
  - `ceilingFaces(room)` (l.48) gives planar faces;
  - `ceilingElevationAt` returns the **minimum** over the faces containing a point (an area over the frame now gives
    the lower one);
  - `minCeilingOverFootprint(room, corners)` (l.271) clips the footprint to each face.
- **Callers:** validation, mount rules and wall re-projection use it; web ceiling items use it (LV-5e-m2).
- **Recess:** refused on an inclined face (0bdc600f).
- **Hanging walls (P3-2g-i):** a `RoomStructure` of kind `WALL` with `drop` hangs from the ceiling (`structures.ts:43-53`
  on that branch). This is geometrically what a downstand beam is.

**Consequence for CV2-23:**
- Sloped ceilings are **not** a new geometry. They are LV-5e areas (a FULL split for a single slope, two FULL splits on
  one line for a gable) shown under a ceiling-type preset.
- Members (beams and ducts) are added as **faces of the same ceiling surface**, so every footprint-minimum consumer
  handles them without new code.
- This makes C0 (§8) depend on LV-5e's engine reaching main.

## 2. Data model

### 2.1 Decisions

1. **Two levels**, matching the existing split between room geometry (`RoomDocument`) and design finish
   (`SceneDocument`):
   - **Room (building fact, from the scan):**
     - slopes (LV-5e);
     - ceiling members, `ceilingMembers` (beams, ducts);
     - the scan's proposal, `ceilingCapture`.
   - **Design (renovation choice):** `SceneDocument.ceilingSystem`.
     - Each design may choose a different system. "What if I put in a grid ceiling" is a sales case.
     - The scan only proposes it.
2. **`room.ceilingHeight` keeps its meaning.** It is the **mount plane**, the lowest finished plane fixtures attach to:
   - the grid face (GRID);
   - the underside of the slats (SLAT);
   - the underside of the ribs (COFFERED);
   - the deck underside (EXPOSED).
   - System depth (plenum, coffer pockets, the backing behind the slats) lies **above** that plane.
   - So every existing clearance, headroom and fit rule stays correct for GRID, SLAT and COFFERED without reading the
     scene. Only members and slopes change local ceiling heights, and those are room-level.
3. **Absent = legacy flat.**
   - `ceilingSystem` absent, `ceilingMembers` absent and `ceilingCapture` absent behave exactly as today.
   - Mesh output is byte-identical, there are no new issues and no capability is required.
4. **No schema version bump.** Everything is additive and optional.

### 2.2 Types (scene-schema)

```ts
/** The picker / scan vocabulary (detector C1 labels map 1:1; 'unknown' = no proposal). */
export const CeilingTypeSchema = z.enum(['FLAT', 'GRID', 'EXPOSED', 'SLAT', 'COFFERED', 'SLOPED']);

/** Grid module, millimetres U×V along the grid axes; U is the axis at `angle`. */
export const GridModuleSchema = z.enum(['600x600', '600x1200', '1200x600', '300x1200', '1200x300']);

const GridFrame = {                       // shared by GRID, SLAT, COFFERED
  /** Plan angle of the U axis, radians in [0, π); the UI writes a picked wall's direction (or +90°). */
  angle: z.number().finite().min(0).max(Math.PI),
  /** One grid-line intersection (GRID/COFFERED) or one slat centre line point (SLAT), room coordinates. */
  origin: Vec2Schema,
};

export const CeilingSystemSchema = z.discriminatedUnion('type', [
  /** Explicit flat: the user answered the scan proposal with "flat" (absent = never asked). */
  z.object({ type: z.literal('FLAT') }).strict(),
  z.object({
    type: z.literal('GRID'),
    ...GridFrame,
    module: GridModuleSchema,
    /** Void above the grid face, metres: recess allowance for lay-in panels and downlights. */
    plenum: z.number().finite().min(0.1).max(1),
    /** T-bar face width: 24 mm standard, 15 mm "narrow"; colour default white. */
    lineWidth: z.union([z.literal(0.015), z.literal(0.024)]),
    lineColor: ColorHexSchema.optional(),
    /** Tile finish (a CEILING surface product of `tavan-kaplama`); absent = platform key `ceiling/mineral-tile`. */
    tile: MaterialRefSchema.optional(),
  }).strict(),
  z.object({
    type: z.literal('SLAT'),
    ...GridFrame,                          // slats run along U; `origin` lies on one slat's centre line
    pitch: z.number().finite().min(0.04).max(0.4),
    slatWidth: z.number().finite().min(0.015).max(0.15),
    slatDepth: z.number().finite().min(0.015).max(0.3),
    /** What shows between slats: black acoustic felt or the ceiling finish (`scene.ceiling`). */
    backing: z.enum(['BLACK', 'CEILING']),
    material: MaterialRefSchema.optional(),  // absent = platform `ceiling/slat-oak`
  }).strict(),
  z.object({
    type: z.literal('COFFERED'),
    ...GridFrame,
    cellU: z.number().finite().min(0.4).max(2.5),
    cellV: z.number().finite().min(0.4).max(2.5),
    depth: z.number().finite().min(0.05).max(0.3),
    ribWidth: z.number().finite().min(0.05).max(0.4),
    /** Plain band along the walls before the first rib, metres (≥ ribWidth). */
    border: z.number().finite().min(0.05).max(1.2),
  }).strict(),
  z.object({
    type: z.literal('EXPOSED'),
    /** Deck look: flat slab (concrete / paint) or trapezoidal metal deck (ribbed normal + small geometry). */
    deck: z.enum(['SLAB', 'METAL_DECK']),
    /** Members painted like the deck (typical black/white spray) or in their own finish. */
    membersLikeDeck: z.boolean(),
    memberFinish: MaterialRefSchema.optional(),
  }).strict(),
]);
```

Rules and choices:

- **SLOPED is not a scene system.** It is room geometry (LV-5e). A sloped room renders its finish with `scene.ceiling`
  (FLAT system) in v1.
  - The picker's "Eğimli / kirişli" card opens the room ceiling editor (§5.3).
- **`scene.ceiling` stays the plain finish.** It covers the deck (EXPOSED), the coffer pockets and ribs (COFFERED),
  the SLAT backing when `backing: 'CEILING'`, and every dropped area and frame.
  - GRID tiles and SLAT slats have their own refs (`tile`, `material`), so pricing can tell the m² apart.
- **Where a system applies:** only the **main plane region**, which is `floorPolygon` minus dropped areas, the frame
  band and LV-5e faces, i.e. the existing `flat` recess plane.
  - Dropped areas and the frame keep the plain finish. A gypsum border around a grid is the common real case.
- **Grid module and tile product:** picking a tile sets `module` from the tile product's `repeatWidth × repeatHeight`
  (±2 mm, either orientation). A mismatch is an INFO issue (§3.6).

### 2.3 Room-level additions

```ts
/** A beam or duct under the ceiling (EXPOSED rooms mainly; also timber beams of a beamed/sloped ceiling). */
export const CeilingMemberSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(['BEAM', 'DUCT']),
  shape: z.enum(['RECT', 'ROUND']),        // ROUND = horizontal cylinder (ducts); BEAM is RECT
  x: z.number().finite(), z: z.number().finite(),   // centre in plan
  length: z.number().finite().positive().max(30),
  width: z.number().finite().min(0.05).max(2),      // plan width (= diameter for ROUND)
  /** Bottom of the member, metres below the local ceiling surface it hangs from (≥ its own height). */
  drop: z.number().finite().min(0.05).max(1.2),
  /** Gap between the ceiling and the member's top (ducts on hangers), metres; absent = 0 (beam). */
  gap: z.number().finite().min(0).max(0.8).optional(),
  rotationY: z.number().finite(),
  source: CapturedObjectSourceSchema.optional(),    // ROOMPLAN / DETECTOR / MANUAL
});
RoomDocument += {
  ceilingMembers: z.array(CeilingMemberSchema).max(40).optional(),
  /** The scan's ceiling-type proposal (detector C1); never written by the editor except `confirmed`. */
  ceilingCapture: z.object({
    type: CeilingTypeSchema,
    /** stretch_membrane / wood_panel are finishes, not geometry: type FLAT plus this hint (null/absent = none). */
    finishHint: z.enum(['STRETCH_MEMBRANE', 'WOOD_PANEL']).nullable().optional(),
    /** The raw detector label, for provenance and audits (one of the 9 labels; abstain is never stored). */
    label: z.string().max(40).optional(),
    confidence: z.number().min(0).max(1),
    model: z.string().max(40).optional(),
    confirmed: z.boolean().default(false),
  }).optional(),
}
```

Why members are a new array and not new `StructureKind` values (BEAM, DUCT):

- **(a) Old clients would break.** `StructureKindSchema` is a strict enum. Old mobile builds parse the whole room with
  `RoomDocumentSchema.safeParse` (`apps/mobile/src/app/rooms/[id]/scan-summary.tsx:39`,
  `capture/normalizeCapture.ts:533`), so one unknown kind fails the whole document. An unknown optional key is just
  stripped.
- **(b) Every `structures` consumer would need a branch.** They all treat structures as floor-to-ceiling solids:
  - validation BLOCKs at `validation.ts:548,814`;
  - `structureObstacles` for placement (`editor.store.ts:3829-3833`);
  - the extruded prisms.
- **(c) A ROUND duct is a horizontal cylinder**, not an extruded footprint.

Alignment with P3-2g-i hanging walls (a WALL with `drop`):

- Both feed the ceiling surface as lowered faces (§3.1), through one engine helper,
  `ceilingObstructions(room)`, that returns hanging walls (once P3 lands) and members.
- A partition downstand stays a hanging WALL, because it can carry openings and finishes as a wall. A beam or duct is a
  member.

Server and API:

- `RoomDocument` is rebuilt field by field in `rooms.service.ts` (PATCH carry-forward l.273-345; positional
  `buildDocument` l.880+). Both new keys need explicit carry, DTO fields and an OpenAPI/api-client regen.
- That is an **API change with no DB migration**: the document is JSON.
- An older web tab that omits the key keeps the stored value, which is PATCH semantics (as the LV-5e stale guard).

### 2.4 Capability and flag

- **Scene capability:**
  - Add `'ceiling-system-v1'` to `SCENE_CAPABILITIES` (`scene-schema/src/capabilities.ts:9`) when
    `scene.ceilingSystem` is present and not `FLAT`.
  - It maps to a new `FeatureFlagKey` `CEILING_SYSTEMS_ENABLED` (l.12-22) and a new API env flag next to
    `RECESS_ENABLED` (`env.schema.ts:20`), default false.
  - Without the capability, an older web client would strip `ceilingSystem` on save.
  - An explicit `{type:'FLAT'}` needs no capability. If an older client drops it, the only effect is that the
    proposal banner appears again.
- **Room keys:** `ceilingMembers` and `ceilingCapture` need no capability (PATCH carry-forward). They are gated by the
  same flag in the editor UI only.

## 3. Engine (packages/scene-engine)

### 3.1 One ceiling surface: heights and footprint minimum

- **C0 prerequisite.** LV-5e's `ceilingSurface.ts` (`ceilingFaces`, `minCeilingOverFootprint`) must be on main. Then:
  - **Members become faces.**
    - Each member contributes a flat face: its plan rectangle at `surfaceAt(x,z) − gap − drop`.
    - Under a slope, the member's outline is clipped to each slope face and offset by `−gap−drop` on that face's plane,
      so a timber beam follows a sloped ceiling.
    - `ceilingElevationAt` is already "minimum over faces", so under a beam it returns the beam bottom.
      - Consequences: a pendant under a beam hangs from the beam, through the existing `dropOf`/`localCeilingOver`
        path, and a wardrobe under a beam is clipped there.
  - **One footprint minimum.** `localCeilingOver` (`ceilingFit.ts:41`) delegates to `minCeilingOverFootprint`.
  - **Every centre-point reader switches** for footprint questions (§1.2):
    - AI candidates `candidates.ts:460,661` (ceiling y);
    - `livingPair.ts:204` (the gap check uses the footprint of the pair's middle span);
    - `defaultSpots.ts:338`;
    - cornice `parts.ts:253-267` and run tops `layout.ts:74-82`. The 3×3 sampler is replaced by
      `minCeilingOverFootprint` of the module box (one per box for the returns).
    - web `buildPlacedItem.ts:98` and `editor.store.ts:3839,3996`.
    - Point readers that really mean "at this point" stay. One example is the rod top of a pendant above its centre.
  - **Curtain rails.** `railMount` (`curtainRails.ts:66-79`) adds member outline edges (and LV-5e face boundaries) to
    its crossing list.
    - On a FULL slope along the wall, the lowest point along the rail is at an end, which the t = 0/1 samples already
      catch.
    - The rail stays horizontal at the lowest point. A rail that follows the slope is out of scope; this is the LV-5e
      accepted limitation.
- **Byte-identical guard.** For rooms without members or transitions, `ceilingElevationAt` point results and the
  `extrudeRoom` output are unchanged.
  - `validateScene` may now catch a footprint that straddles a narrow area while every sampled point misses it. LV-5e
    already lists this as a fix.

### 3.2 Wall heights

- No change. Walls stay at `ceilingHeight`.
- System depth above the mount plane (coffer pockets, slat backing, grid plenum) is closed by a **perimeter liner**
  owned by the system mesh (§4).
  - For depth ≤ 0.10 the existing slab rim `ceilingEdge` (`extrude.ts:170-174`) already covers it.
  - So `extrudeRoom` keeps taking only `room`.
- Members never touch walls. A member that runs into a wall is clipped at the wall's inner line.

### 3.3 Validation of the system

New pure `validateCeilingSystem(room, scene)`. Issue codes (all new; Turkish copy in §5.5):

| code | level | when |
|---|---|---|
| `CEILING_SYSTEM_PARAMS` | BLOCK (API 400) | out-of-range or inconsistent params: `slatWidth ≥ pitch − 0.005`; `ribWidth ≥ min(cellU, cellV)/2`; `border < ribWidth` |
| `CEILING_SYSTEM_TILE_MODULE` | INFO | tile product repeat ≠ `module` (±2 mm) |
| `CEILING_GRID_SLIVER` | INFO | a cut border tile narrower than 1/3 module on any wall; offers "Izgarayı ortala" |
| `CEILING_MEMBER_BELOW_SYSTEM` | WARNING | GRID, SLAT or COFFERED in a room with members: they hang below the new face (no `drop` for systems in v1, §9 Q2) |
| `CEILING_FIXTURE_OFF_GRID` | INFO | a PANEL on a GRID ceiling that is neither a lay-in (§3.5) nor clear of the T-bars |
| `CEILING_ITEM_STRADDLES_MEMBER` | INFO | a flush ceiling item with part of its footprint under a member and its centre not |

Room-level members (`validateCeilingMembers`, run by the API room save and the editor):
- inside the room, within the range limits;
- headroom `≥ MIN_HEADROOM` under the member over the highest raised floor (as `validateCeilingAreas`);
- at most 40 members;
- members may cross each other (beam grids).

### 3.4 Recess hosting per type

The model extends `CeilingRecessModel` (`recessCeiling.ts:53-60`) with an optional `system` argument. Absent means
today's model.

| type | where a recessed guest may go | usable depth | new refusal `details.reason` |
|---|---|---|---|
| FLAT | as today | as today (0.08 flat, more under a drop) | — |
| GRID | inside one cell, with the 3 cm margin to the T-bar line edges (cell rectangle minus `lineWidth/2`); a lay-in PANEL (§3.5) replaces the cell | `plenum − RECESS_CLEARANCE` | `recess-grid-line` (ring crosses a T-bar) |
| SLAT | not in v1 (the ring would cut slats) | — | `recess-system` (`host: 'slat'`) |
| COFFERED | a pocket: plane key `coffer:i,j` at `ceilingHeight + depth`, margin to the pocket walls; not on ribs | `CEILING_EDGE_THICKNESS − RECESS_CLEARANCE` above the pocket top | `recess-rib` |
| EXPOSED | none (no void above a deck) | — | `recess-system` (`host: 'exposed'`) |
| SLOPED | LV-5e: flat faces only, refused on inclined faces | per face | (LV-5e) |
| member | never on a member | — | `recess-member` |

**The hole cap stays 64**, and a lay-in counts as one hole. Lay-ins need **rectangular holes**:
- `ceilingHolePolygons` (`ceilingHoles.ts:84`) gains a `RECT` hole kind;
- the hole feed already carries polygons, so `ceilingPlaneGeometry` needs no new shape type.

**Default spots** (CV2-16c2, now recessed by CV2-20):
- on EXPOSED and SLAT, fall back to the surface default spot;
- on GRID, each spot is moved to the nearest cell centre, keeping the lux count;
- on COFFERED, to pocket centres. With pockets larger than the default pitch, there is one spot per pocket.

### 3.5 Fixture snapping (pure: `snapCeilingFixture`)

```ts
snapCeilingFixture(room, system, input: { cx, cz, rotationY, width, depth, fixture: FixtureType | null },
                   opts?: { radius?: number /* 0.15 */ }) →
  { cx, cz, rotationY, kind: 'LAY_IN' | 'CELL_CENTRE' | 'LINE' | 'POCKET' | 'SLAT_GAP' | null, cells: string[] }
```

**GRID**, in the grid frame (`angle`, `origin`):
- **PANEL**, footprint equal to one module or to two adjacent cells (±2 cm, either orientation; 600×600 in a 600×600
  grid, 600×1200 spanning two 600×600 cells, 300×1200 in a 300×1200 grid):
  - centre on the cell, or on the shared edge of the two cells;
  - rotation to the grid axis (0/90 relative to `angle`);
  - `kind: 'LAY_IN'`;
  - it sits flush at `ceilingHeight` (its recess into the plenum is visual: the tile is removed and the panel fills
    the cell).
- **LINEAR:**
  - its long axis on the nearest grid axis;
  - its centre on the nearest cell centre line, or on a T-bar line when `width ≤ lineWidth + 0.01` (a slim profile in
    the T-bar);
  - its centre along the axis such that its ends fall on grid lines when its length is a multiple of the module,
    otherwise centred in a cell;
  - `kind: 'LINE'`.
- **SPOT, PENDANT, CHANDELIER:** centre to the nearest cell centre (`CELL_CENTRE`); rotation unchanged.
- **Anything else** (LED strip, other): no snap.

**Other types:**
- **COFFERED:** any CEILING fixture snaps to the nearest pocket centre (`POCKET`). Its mount plane is the pocket top,
  `ceilingHeight + depth`:
  - `verticalFit` allows the item top up to the pocket top, through the same `recess` allowance argument it already
    takes (`ceilingFit.ts:196-210`);
  - the validator computes the allowance from the snapped pocket. The item must lie inside the pocket minus 3 cm,
    otherwise there is no allowance.
- **SLAT:** LINEAR rotates along the slats and centres on a gap (`SLAT_GAP`); everything else is unaffected.
- **EXPOSED:** a flush or hanging item whose centre is within 0.15 m of a BEAM's centre line, and whose footprint
  fits the beam width, snaps under the beam centre line (`CELL_CENTRE` with `cells: ['member:<id>']`).

**Where the snap runs:**
- the drag (`PlacedItemMesh.tsx` ceiling drag) and `addItem`/bundle placement for CEILING anchors;
- the AI candidate generator (§6).

**Snapping is placement-time only.** Positions are stored as today, with **no host binding**. A lay-in, cell or pocket
relation is **derived** at render and validation time by `ceilingFixtureFit(room, system, item)` within 1 cm / 1°.
- If the user later moves the grid origin, the items stay where they are and become `CEILING_FIXTURE_OFF_GRID`.
- The ceiling toolbar then offers "Armatürleri ızgaraya hizala", one undo entry, which re-snaps every fixture within
  0.3 m.

**Turning snapping off:** hold Alt (desktop) or use a toolbar toggle, "Hizala" with a magnet icon, default on (phone).

### 3.6 Grid and cell math (pure: `ceilingCells`)

- **Grid frame:** U along `angle`, V perpendicular to it. Cell size comes from `module`.
- **Cells:** rectangles `origin + i·U + j·V`, clipped to the main plane region (§2.2). The function returns:
  - the full cells;
  - the cut cells (polygons);
  - the T-bar segments, clipped to the region;
  - a deterministic key `i,j`.
  - Cap: 6,000 cells, i.e. 45 m × 45 m at 600 mm. Beyond the cap it returns `{ tooMany: true }` and the renderer falls
    back to a texture-only grid.
- **Layout presets** (UI writes `origin`):
  - `Ortala (karo)`: a cell centred on the region's bounding-box centre;
  - `Ortala (çizgi)`: a T-bar line through the centre;
  - `Duvardan başlat`: the first full tile against the picked wall.
- **Shared math:** the same frame math serves SLAT (lines every `pitch`) and COFFERED (cells `cellU×cellV` inside an
  inset of `border`).

## 4. Rendering (web) and products

### 4.1 Per type

All system meshes:
- are built from pure engine output (`ceilingCells` and friends) in a `CeilingSystemMesh` component under `RoomShell`;
- use static geometry, rebuilt only when room, system or holes change;
- have `castShadow` false (the plain ceiling casts none today either);
- receive no shadows on the touch tier.

| type | geometry | draw calls (added) | triangles (6×5 m room) |
|---|---|---|---|
| GRID | main plane UV-mapped so the tile texture repeats per cell with `offset = origin` (the existing plane mesh, new UV transform); T-bars = one merged BufferGeometry of thin boxes (`lineWidth` × 10 mm, 5 mm below the face); lay-in cells come from the hole feed (rect holes) | +1 | ≤ 2 k |
| SLAT | one `InstancedMesh` of unit boxes (instance = clipped slat run: scanline intervals of the region per slat line); backing plane at `h + slatDepth` (black or `scene.ceiling`); a perimeter liner `h..h+slatDepth` along the region boundary | +2 | ≤ 400 instances × 12 |
| COFFERED | ribs = one `InstancedMesh` (clipped segments); pocket tops = one plane at `h + depth` (holes per pocket allowed); a perimeter liner | +2 | ≤ 300 instances |
| EXPOSED | deck = the existing plane with the `scene.ceiling` finish, plus a METAL_DECK normal map (CC0, §4.3) or a corrugated strip geometry on desktop; members = one `InstancedMesh` per shape (RECT boxes, ROUND cylinders, 12 segments) with the deck or member finish | +1..2 | ≤ 40 members |
| SLOPED | LV-5e faces (already in `droppedCeilingTops`), members on faces via the member mesh | 0..+1 | — |

**Budgets** (asserted in Playwright through `renderer.info`, §8):
- **touch tier:** ≤ +3 draw calls and ≤ +6 k triangles for any one system; textures ≤ 1024² (512² tile);
- **desktop:** ≤ +4 draw calls, ≤ +20 k triangles;
- **frame time:** no regression above 1 ms median on the iPhone WebKit profile in a 6×5 m room. This is measured
  against the C2 baseline with the same scene and system off.

### 4.2 Fade, ghost, pick, lighting

- **Fade group.** Every system mesh, liner and member joins the ceiling fade group. It takes `ceilingAlpha` as
  `ceilingMesh` does (`RoomShell.tsx:1029-1036`), with `depthWrite > 0.5`.
- **Visibility threshold.** `ceilingVisible` uses the **highest** ceiling point, i.e. `ceilingHeight + system depth
  above` (pockets, backing), so a camera between `h` and the pocket tops does not see half a ceiling.
- **Members** fade with the ceiling. They are part of the ceiling surface for the user ("Tavan").
- **Pick.**
  - System meshes use `ceilingRaycast` (pick = ceiling, l.1880-1890).
  - Members pick as a member, `shellHandlers({kind:'ceilingMember', id})`, only while `ceilingSolid()`.
  - T-bars do not raycast: the plane below takes the hit.
- **Ghost.** `CEILING_ITEM_GHOST` is unchanged. Snapped fixtures keep the item fade.
- **Lighting:**
  - **No new lights.** Ceiling albedo follows the material, so a black EXPOSED deck renders dark, as in reality.
  - **CV2-20 P3b** (lamp-scaled ground hemisphere, if the owner picks it) lights the underside of slats, ribs and
    members the same as the plain ceiling. P3b needs no system-specific term.
  - **Lay-in PANEL:**
    - the emitting face sits at `h`, flush with the tile plane;
    - `resolveFixtureLights` already places PANEL light at the body's face (`lighting.ts:467-495`);
    - for a lay-in, the light origin is moved to the face plane `h − 0.005` so the cone is not inside the plenum.
  - **COFFERED pocket fixtures:** the light origin moves to the pocket top minus the fixture height. The same
    adjustment applies, read from `ceilingFixtureFit`.
- **Plan view** (`FloorPlanView.tsx`): GRID lines, SLAT lines and coffer cells are drawn faint dashed in the ceiling
  layer. Members are drawn as dashed outlines with their bottom height label (`2,42 m`).

### 4.3 Products and assets

- **GRID tiles:** surface products in the `tavan-kaplama` leaf (`role: material`, `CEILING`, `M2`, tree JSON
  `catalog-cv216-tree-v1.json`).
  - **Seed set:**
    - 600×600 mineral fibre (fine fissured, plain, perforated);
    - 600×1200 plain;
    - 300×1200 metal (white);
    - 600×600 metal perforated.
  - `repeatWidth/Height` = module.
  - Textures are **procedural, made in the Blender pipeline** (`tools/catalog-cv216/blender`), so the licence is clean
    by construction. ambientCG and Poly Haven CC0 are considered first, per the sourcing decision; each asset's licence
    is recorded in the manifest.
- **SLAT materials:** surface products, oak, walnut and black-stained veneer (targets `CEILING`, and `WALL` for
  matching wall slats), priced per m² of ceiling.
  - Slat geometry is a scene parameter, not product data, in v1.
  - A product preset (width, depth, pitch) would need new `ProductSurfaceSpec` columns, which is a DB migration;
    deferred to C9b.
  - `duvar-paneli-cita` is `role: object`, so it cannot be a ceiling finish. Ceiling slats go in `tavan-kaplama`.
- **Baffles:** a SLAT system with large depth and pitch (100×300 mm @ 300). Felt baffle finishes in grey, black and
  white are surface products in `tavan-kaplama`.
- **Stretch ceiling (gergi tavan)** and **wood panelling (ahşap lambri)** (rev 2, detector `stretch_membrane` /
  `wood_panel`): plain FLAT-ceiling finishes, i.e. `scene.ceiling` surface products in `tavan-kaplama`, no geometry.
  - Gergi tavan: gloss and matte, white plus 2–3 colours. Gloss uses low roughness and a mild environment
    reflection (no screen-space reflections on the touch tier).
  - Ahşap lambri: tongue-and-groove boards (oak, pine, white-washed) as a texture with a normal map; the board
    direction follows the UV angle.
  - Blender procedural or CC0, licences recorded (C9).
- **EXPOSED:** finishes reuse `boya` (including black RAL 9005 and white) and `beton-mikrocement`.
  - A METAL_DECK normal map (ambientCG "CorrugatedSteel"-type, CC0) or a Blender bake.
  - Members (steel I-beam, timber beam, round and rectangular galvanised duct) are **geometry**, not products.
    Their finish is a material ref.
- **Fixtures:**
  - `panel-armatur`: 600×600, 300×1200 and 600×1200 lay-in panels with exact module footprints (dimension check in
    the importer, ±2 mm);
  - `lineer-armatur` and `led-profil`: lengths 1200/1500.
  - **Leaf `yuksek-tavan-armaturu` (Yüksek Tavan Armatürü)**, for high-bay and industrial pendants (detector Tier B
    `high_bay_light`): **owned by CV2-22** (`/Users/ulasctmac/projects/wt-22`, its category migration and products).
    - CV2-23 only references it: in EXPOSED ranking (§6) and M9 matching. It does **not** add the leaf or a migration.
- **Pricing and BOM** (`surfaces.ts:65` `surfaceReferences`, `cost.ts:225`):
  - tile and slat material refs are added as surface references;
  - tile m² = main-plane region area;
  - `scene.ceiling` m² = everything else (areas, frame, deck, pockets);
  - grid waste from cut tiles uses the existing waste path (`surfaceWaste.ts`) with the cut-cell count;
  - T-bar and suspension pricing is out of scope (no product).
- **API surface-ref checks.** The design save validates surface refs (target `CEILING`), as for `scene.ceiling`.

## 5. Editor UX (web desktop and phone WebView)

### 5.1 Entry

- Select the ceiling. The ceiling toolbar (`ShellSelectionToolbar.tsx:82`) gains a chip, **"Tavan tipi: Düz ▾"**,
  which opens the **"Tavan tipi"** sheet: a bottom sheet on the phone, the side panel on desktop.
- The DimensionsTab "Tavan" section keeps heights, areas and frame. It links to the same sheet ("Tavan tipini değiştir").

### 5.2 The picker: six cards with an icon, a name and one line

| type | card title | line |
|---|---|---|
| FLAT | Düz tavan | Alçı ya da sıva, boyalı düz yüzey |
| GRID | Asma tavan (ızgara) | 60×60 ya da 60×120 karolar, gömme panel armatür |
| EXPOSED | Açık tavan (endüstriyel) | Döşeme, kiriş ve kanallar görünür; çoğunlukla siyah boya |
| SLAT | Ahşap çıta / baffle | Paralel çıtalar ya da akustik baffle'lar |
| COFFERED | Kasetli tavan | Derin kasetler ve nervürler |
| SLOPED | Eğimli / kirişli | Çatı eğimi ya da görünür kirişler |

- Choosing a card applies defaults at once. It is one undo entry and the change is visible immediately.
- Then the per-type fields appear. Fields use cm, comma or dot input, and the clamped range is shown as a limit line,
  as in P3-6j.

### 5.3 Per-type fields (Turkish labels; defaults in brackets)

- **GRID:**
  - Modül: `60×60 | 60×120 | 30×120` [60×60];
  - Yön: "Duvara hizala" (tap a wall) and `0° / 90°`;
  - Yerleşim: `Ortala (karo) | Ortala (çizgi) | Duvardan başlat`, plus "Kaydır" nudge arrows of 1 cm and ½ module;
  - Karo: a tile product picker (`tavan-kaplama`);
  - Taşıyıcı rengi: Beyaz / Siyah / Gri / custom;
  - Profil: `24 mm | 15 mm (ince)`;
  - Plenum (gömme için boşluk) [15 cm].
- **SLAT:**
  - Yön, as in GRID;
  - Aralık (merkezden merkeze) [10 cm];
  - Çıta genişliği [4 cm];
  - Çıta yüksekliği [4 cm];
  - Arka yüzey: `Siyah keçe | Tavan rengi`;
  - Malzeme picker;
  - preset chips: "İnce çıta 4×4 @10", "Baffle 10×30 @30".
- **COFFERED:**
  - Kaset ölçüsü (en × boy) [120×120];
  - Kaset derinliği [12 cm];
  - Nervür genişliği [12 cm];
  - Kenar bandı [30 cm];
  - Yön.
- **EXPOSED:**
  - Döşeme: `Beton | Trapez sac`;
  - Tavan rengi: the ceiling paint picker with a **"Siyah (RAL 9005)"** quick chip. Choosing or accepting EXPOSED keeps the current colour; it is never painted black automatically (Q6);
  - "Kirişler ve kanallar tavanla aynı renk" switch;
  - **Kirişler ve kanallar:** a list with "Kiriş ekle" / "Kanal ekle". Each row has length, width, sarkma (drop),
    yön; tap a row to select it in 3D and drag it.
- **SLOPED:** no system fields. Shows "Tavan eğimi oda ölçülerinde düzenlenir" and a button **"Eğimi düzenle"**, which
  opens the LV-5e Geçiş editor of the room. A **"Kiriş ekle"** list as in EXPOSED; beams follow the slope.

### 5.4 Scan proposal and confirmation

- **On the phone, at the end of the scan** (`capture-review.tsx`):
  - a chip row "Tavan tipi" with the proposal preselected and the confidence as a dot (yüksek/orta/düşük);
  - the user taps to confirm or change;
  - this writes `room.ceilingCapture` with `confirmed: true`.
- **In the editor**, when `scene.ceilingSystem` is absent and `room.ceilingCapture` proposes a non-FLAT type, a
  banner appears in the ceiling sheet and once as a toast on first open:
  - unconfirmed: "Tarama bu tavanı **asma tavan (ızgara)** olarak algıladı. Uygulansın mı?"
    [Uygula] [Düz kalsın] [Sonra];
  - confirmed on the phone: the system is applied on first load (like `applyNewRoomDefaults`), with a one-time toast:
    "Tavan tipi taramadan alındı: asma tavan (ızgara). Değiştir".
  - Uygula writes the type defaults. Düz kalsın writes `{type:'FLAT'}`. Sonra does nothing; the banner stays in the
    sheet only.
  - SLOPED is proposed by the scan only through LV geometry. The banner text is "Tavan eğimli görünüyor — Eğimi
    düzenle".
  - **Finish hint** (rev 2): with `finishHint`, the banner also suggests a matching `tavan-kaplama` finish:
    - STRETCH_MEMBRANE: "Tavan gergi tavan gibi görünüyor. Gergi tavan kaplaması uygulansın mı?" [Parlak] [Mat]
      [Hayır];
    - WOOD_PANEL: "Tavan ahşap lambri gibi görünüyor. Lambri kaplaması uygulansın mı?" [Uygula] [Hayır];
    - accepting writes `scene.ceiling` only (the system stays FLAT); the current finish is never replaced silently.
  - **beamed** (FLAT + BEAM members): the banner says "Tavanda kirişler görünüyor — Kirişleri ekle". Members come
    from detector C2 boxes when present, otherwise the member list opens empty for manual entry.
- **Detected members** (detector C2) arrive as `capturedObjects` of `structure.beam` / `utilities.duct_box`.
  - They are shown as member candidates in scan review, with the same confirm/off pattern as structure candidates
    (`capture/structures.ts`).
  - Confirmed ones become `ceilingMembers`.

### 5.5 Snapping feedback and issue copy

- **While dragging a ceiling fixture over a GRID ceiling:**
  - the grid lines brighten (opacity 0.6 → 1);
  - the target cell(s) get the selection outline colour;
  - a lay-in shows the tile lifted (hidden) under the fixture;
  - a small label at the pointer reads "Izgaraya oturdu" (LAY_IN), "Karo ortası" (CELL_CENTRE), "Hat üstünde" (LINE),
    "Kaset ortası" (POCKET), "Kiriş altı" (member).
  - With snapping off, there is no highlight.
- **Phone:** the "Hizala" toggle in the item toolbar persists per session.
- **Copy (tr; en in the i18n files):**
  - `CEILING_FIXTURE_OFF_GRID`: "Panel ızgaraya oturmuyor. Hizalamak için sürükle ya da 'Armatürleri ızgaraya hizala'."
  - `CEILING_GRID_SLIVER`: "Kenardaki karolar çok dar kesiliyor. 'Ortala' ile dengele."
  - `CEILING_SYSTEM_TILE_MODULE`: "Seçilen karo {{tile}} ölçüsünde, ızgara {{module}}."
  - `CEILING_MEMBER_BELOW_SYSTEM`: "Kirişler/kanallar yeni tavan yüzeyinin altında kalıyor."
  - `CEILING_ITEM_STRADDLES_MEMBER`: "Armatürün bir kısmı kirişin altında. Kiriş altına ya da yanına taşı."
  - `recess-grid-line`: "Gömme spot taşıyıcı profile denk geliyor; bir karonun içine taşı."
  - `recess-system`: "Bu tavan tipinde gömme montaj yok (boşluk yok). Sıva üstü seç."
  - `recess-rib`: "Gömme spot nervüre denk geliyor; kasetin içine taşı."
  - `recess-member`: "Kirişe gömme yapılamaz."

### 5.6 Accessibility

- Cards are radio buttons with labels.
- Snapping state is announced through the existing live region ("Izgaraya oturdu").
- Every field has a typed alternative to a slider.

## 6. AI and M9 hooks

- **AI layout** (`layout/candidates.ts`):
  - CEILING candidates use `minCeilingOverFootprint` (C0);
  - on GRID and COFFERED, PANEL/SPOT candidates are generated at cell or pocket centres (`snapCeilingFixture`), so AI
    layouts are grid-true;
  - on EXPOSED, pendants and high-bay fixtures are ranked above recessed spots, and no recessed candidate is offered.
- **AI propose and explain:** the system type and params are in the room summary given to the assistant. A text such
  as "asma tavan, 60×60, plenum 15 cm" lets it suggest panel counts and lay-ins. The AI never changes `ceilingSystem`
  itself. It suggests, and the user applies (owner rule 2026-11-03).
- **M9 (scan → catalogue match):**
  - `troffer_light` and `led_panel` detections on a GRID proposal are matched to `panel-armatur` module products and
    snapped with `snapCeilingFixture` once the user confirms;
  - `high_bay_light` is matched to `yuksek-tavan-armaturu`;
  - `linear_light` is matched to `lineer-armatur`, along the grid or slats;
  - C2 `ceiling_beam` / `ceiling_duct` boxes become member candidates (long axis → length, short → width,
    `ceilingHeight − bottom` → drop, round/rect from the class);
  - grid origin and angle from a scan are a C3 item (T-bar segmentation). Until then the proposal uses `Ortala (karo)`
    along the longest wall.
- **Vocabulary (frozen, rev 2):** `CeilingTypeSchema` = `FLAT | GRID | EXPOSED | SLAT | COFFERED | SLOPED`, plus
  `finishHint`. The 9 detector C1 labels map deterministically (one shared table, `ceilingProposalOf(label)` in
  scene-schema, unit-tested label by label):

  | detector label | `ceilingCapture.type` | extra |
  |---|---|---|
  | `flat` | FLAT | — |
  | `suspended_grid` | GRID | — |
  | `slat_baffle` | SLAT | — |
  | `coffered` | COFFERED | — |
  | `exposed` | EXPOSED | member candidates only when C2 detects beams/ducts |
  | `beamed` | FLAT | BEAM member candidates (§5.4) |
  | `vaulted_sloped` | SLOPED | slope faces via LV geometry |
  | `stretch_membrane` | FLAT | `finishHint: 'STRETCH_MEMBRANE'` |
  | `wood_panel` | FLAT | `finishHint: 'WOOD_PANEL'` |
  | `abstain` | — | no proposal, nothing stored |

  The enum names stay stable: renaming or adding a value needs the detector and M9 windows' agreement. The
  coordinator informs the detector and M9 windows (2026-11-10).

## 7. Risks

1. **The LV-5e dependency.** The ceiling surface and slopes live on the unmerged P3 branch. Porting part of it to main
   risks a conflict with the P3 merge. Waiting for the P3 merge delays C0.
   - Decided (Q3): a separate small PR brings the LV-5e ceiling engine to main, **coordinated with the P3 /
     level-capture window (`renoda-roomplan-27` / roomplan-kot-plan) as a prerequisite of C0**.
   - Mitigation: C0 is a **port of exactly the LV-5e engine commits** (cherry-pick of 3debaa60 and 1cab91e8, schema
     parts included), agreed with the P3 window, so the later merge is a no-op for those files.
2. **Clearance semantics** (`ceilingHeight` = mount plane). A scan of a coffered or slat ceiling may measure an average
   height, not the rib or slat underside. The proposal flow must show the measured height and let the user correct
   it.
3. **No system `drop` in v1.** Closing an exposed ceiling with a grid below the members cannot be expressed. The
   validator warns instead. Adding a `drop` later means a scene-derived room (`ceilingRoomOf(room, scene)`) at every
   entry point, which is larger work (§9 Q2).
4. **Old clients.**
   - The scene capability protects `ceilingSystem`.
   - Room keys rely on PATCH carry. A client that sends a **full** member list replaces it. Only the new editor sends
     members.
   - Old mobile builds strip the room keys on parse, which is harmless because they never write room documents
     wholesale. Verify in C6.
5. **Performance on phones.** Slat instancing in large rooms, plus the 64-hole cap shared with lay-ins.
   - Mitigation: the caps in §3.6 and §4.1, `renderer.info` assertions, and a texture-only fallback above the cell cap.
6. **Snapping fights other drags.** It must not override wall snapping or fight the ceiling drag's frozen plane.
   - Snapping runs after the plane hit and only for CEILING anchors.
   - The radius stays small (15 cm).
   - Alt or the toggle turns it off.
7. **Pricing surprises.** Tile m² moves cost out of `scene.ceiling`. The cost tests must pin both totals for legacy
   designs (unchanged).
8. **Lighting expectations.** A black exposed ceiling reads very dark without CV2-20 P3b. The owner's P3/P3b choice
   affects how EXPOSED looks, so the screenshot review is needed after that choice.
9. **Recess flag coupling.** Lay-in panels are not "recessed spots". They must work with `RECESS_ENABLED` off, because
   they are flush PANEL items whose hole is a render feature under `CEILING_SYSTEMS_ENABLED` (§9 Q4).

## 8. Steps

Each step is a separate spec section and commit set, with code review, web review (UI steps) and API review (API
steps).

| step | content | DB / API | depends |
|---|---|---|---|
| **C0** | Prerequisite: agreement with the P3 / level-capture window (`renoda-roomplan-27` / roomplan-kot-plan). Then a separate small PR brings the LV-5e ceiling engine (`ceilingFaces`, `minCeilingOverFootprint`, transitions in schema) to main; switch every footprint reader listed in §3.1 (AI candidates, livingPair, default spots, cornice, run tops, curtain-rail crossings, web placement) | none (schema additive, as LV-5e) | P3 / level-capture window agreement |
| **C1** | Schema `CeilingTypeSchema`, `CeilingSystemSchema`, `scene.ceilingSystem`; capability `ceiling-system-v1` + flag `CEILING_SYSTEMS_ENABLED`; `validateCeilingSystem`; `ceilingCells`; `snapCeilingFixture`; `ceilingFixtureFit`; surface refs and cost for tile/slat | small API (env flag, capability map, surface-ref check); **no DB** | C0 |
| **C2** | GRID render (UV per cell, T-bars, fade, pick, plan view) + the "Tavan tipi" sheet with FLAT/GRID, fields, presets | none | C1 |
| **C3** | GRID fixture snapping (drag, add, bundle), lay-in RECT holes, recess per §3.4 for GRID, `CEILING_FIXTURE_OFF_GRID`, realign action, default spots and AI candidates on grid cells | none | C2 |
| **C4** | SLAT/baffle render + fields + recess refusal + LINEAR gap snap | none | C2 |
| **C5** | COFFERED render + pocket hosts (recess, mount allowance, pocket snap, light origin) | none | C2 |
| **C6** | EXPOSED: room `ceilingMembers` (schema, engine faces, `validateCeilingMembers`), API DTO + PATCH carry + api-client, member render/pick/drag, member editor list, EXPOSED system (deck, colours), recess refusals, pendant-from-beam | **API (no DB)** | C0, C1 |
| **C7** | SLOPED preset: picker card → LV-5e editor; gable helper (two FULL splits on one line); members on slope faces | none beyond C6 | C0, C6 |
| **C8** | Scan proposal: `room.ceilingCapture` (capture DTO + carry), mobile scan-review chip, editor banner + first-load apply, `finishHint` finish suggestion, `ceilingProposalOf` label table, member candidates from detector C2 | **API (no DB)** | C1, detector C1 |
| **C9** | Catalogue: tile, slat, baffle, gergi tavan (gloss/matte) and ahşap lambri surface products (Blender procedural, licence recorded), panel module checks in importer (no new leaf: `yuksek-tavan-armaturu` is CV2-22's) | **seed import only (no category migration)** | C2 |
| C9b (later) | Slat/baffle product presets in `ProductSurfaceSpec` | DB schema migration | C4, owner |

### Acceptance and tests per step

- **C0:**
  - unit: footprint minimum parity across every switched reader (shared fixtures: rect area, split, frame, chamfer,
    and a 0.2 m strip across a 2 m footprint);
  - legacy byte-identity of `extrudeRoom` and point `ceilingElevationAt`;
  - cornice cells under a narrow drop;
  - AI candidate y under a frame edge;
  - Playwright: the existing ceiling e2e suite (`ceiling-elevation.spec.ts`, `recessed-*.spec.ts`) green on desktop
    and iPhone WebKit.
- **C1:**
  - schema round-trip, and old scenes parse unchanged;
  - capability needed only for non-FLAT;
  - API 409 `SCENE_CAPABILITY_REQUIRED` without the header; 400 on bad params;
  - `ceilingCells`: counts and clips in rect, L and 30°-rotated rooms; the cap;
  - snap table tests per fixture and module (including 600×1200 over two cells and 300×1200);
  - cost: legacy totals unchanged, tile m² split.
- **C2:**
  - Playwright desktop + iPhone WebKit: choose GRID, change module and origin, undo/redo; save, reload, same render;
  - **pixel probe** (pattern of `CV2-20-baseline.md` on `feat/cv2-20-spot-optics`):
    - walkthrough camera looking up, sample a T-bar pixel and a tile-centre pixel;
    - with a black line colour: line Lp ≤ tile Lp − 40;
    - origin nudge of ½ module moves the line sample;
  - `renderer.info`: draw calls and triangles within §4.1 budgets;
  - legacy room screenshot hash unchanged with the flag on.
- **C3:**
  - drag a 600×600 panel near a cell: it ends at the cell centre ±1 mm and rotation 0/90, and the tile under it is gone
    (pixel probe: the panel face colour at the cell centre, not the tile);
  - a 600×1200 panel spans two cells;
  - a spot snaps to the cell centre, and with `RECESS_ENABLED` on gets a hole inside the cell;
  - Alt or the toggle disables snapping;
  - realign action = one undo entry;
  - default spots of a new GRID room lie on cell centres;
  - validator: `recess-grid-line`, `CEILING_FIXTURE_OFF_GRID`.
- **C4:**
  - slat counts and clip in an L room;
  - pixel probe alternation (slat vs black gap) across 5 samples;
  - LINEAR snaps along slats;
  - recess refused with copy.
- **C5:**
  - pocket host tests (margin, allowance);
  - a pendant in a pocket hangs from the pocket top (rod length);
  - pixel probe: pocket-top vs rib luminance differ under a centred spot.
- **C6:**
  - API e2e: PATCH without `ceilingMembers` keeps them, with an empty list clears them;
  - validator: a beam lowers the local ceiling (wardrobe under the beam BLOCK, pendant drop from the beam);
  - curtain rail under a crossing beam;
  - Playwright: add a beam, drag it, black deck pixel Lp ≤ 30 at night (with the CV2-20 baseline camera), members fade
    with the ceiling from above.
- **C7:**
  - a gable via two FULL splits renders two faces meeting at the ridge (`ceilingElevationAt` symmetric);
  - a beam on a slope follows the face (bottom at `face − drop` at both ends).
- **C8:**
  - mobile unit: chip preselect and confirm write;
  - `ceilingProposalOf`: all 9 labels plus `abstain` map as in §6; a finish hint is suggested and written to `scene.ceiling` only on accept;
  - API capture e2e stores `ceilingCapture`;
  - editor banner: Uygula/Düz kalsın/Sonra outcomes, and a confirmed capture applies once.
- **C9:**
  - manifest licence fields present;
  - importer rejects a `panel-armatur` whose footprint is not a module (±2 mm) when flagged as lay-in;
  - seed import runs on the scratch DB only (CV2-20 runner pattern), never on shared DBs.

**Ordering:** C0 → C1 → C2 → C3 is the owner-visible "grid + snap" path. After that, C4, C5 and C6 can run in
parallel; C7 follows C6; C8 waits for detector C1; C9 can start after C2 (assets in parallel).

**Run environment:** all Playwright runs use the scratch-DB runner pattern (`run-cv220-baseline.cjs`: API 3101, web
5274, Redis DB 6), never ports 3000/5173/8081/3100/5273/8082 or shared databases.

## 9. Decisions (2026-11-10)

| # | question | answer | by |
|---|---|---|---|
| Q1 | Ceiling system per design; members, slopes and the scan capture per room? | Yes (§2.1) | coordinator |
| Q2 | Room height = grid face; plenum default 15 cm; no lowering of the grid below beams in v1? | Yes: v1 only warns (`CEILING_MEMBER_BELOW_SYSTEM`) | owner |
| Q3 | LV-5e engine to main: separate PR or wait for P3? | Separate small PR with `ceilingFaces` and `minCeilingOverFootprint`, coordinated with the P3 / level-capture window (`renoda-roomplan-27` / roomplan-kot-plan); that coordination is a prerequisite of C0 | coordinator |
| Q4 | Lay-in panels tied to `RECESS_ENABLED`? | No: new flag `CEILING_SYSTEMS_ENABLED`, independent; round recessed spots stay on `RECESS_ENABLED` | coordinator |
| Q5 | New leaf and products? | `yuksek-tavan-armaturu` is owned by CV2-22 (`wt-22`), only referenced here. Grid tile, slat and baffle products under `tavan-kaplama` as C9 (Blender procedural or CC0, licences recorded): yes | coordinator |
| Q6 | Colour when EXPOSED is proposed? | Keep the current colour; quick option "Siyah (RAL 9005)" in the picker; never automatic black | owner |

The ceiling-type enum names are frozen (§6). Rev 2, coordinator via the detector window: the 9 C1 labels map as in
§6; `stretch_membrane` and `wood_panel` are finishes (FLAT + `finishHint`), not geometry; `beamed` is FLAT + BEAM
members; `abstain` gives no proposal. C9 adds gergi tavan (gloss/matte) and ahşap lambri finishes.

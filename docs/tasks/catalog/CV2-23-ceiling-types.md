# CV2-23 — Editor ceiling types (spec)

Status: rev 5, 2026-11-12.
- rev 2: owner and coordinator answers (§9).
- rev 3: the 21 required items of the first architect review and the coordinator's choices (§10 ADR, §11 index).
- rev 4: the binding points agreed with the LV window (roomplan-kot-plan) for ADR-23-1, and the 4 remaining items of
  the architect re-review (§12).
- rev 5: re-baseline on `origin/main` 82253d27 (merged into this branch, 30194e84), where P3 / LV-5e is already on main.
  The "main-native mirror" and the LV signature gate are gone; C0 is split into C0a-d and C6 into C6a-c. The 12 must-fix
  items and the minor items of `CV2-23-architect-review-2.md` are folded in (§13 maps them). Open owner decisions are in
  §14. Spec only, no product code. Needs a short architect re-check of rev 5 before C0b is dispatched.
- Branch `feat/cv2-23-ceiling-types` (worktree `/Users/ulasctmac/projects/wt-23`). All file:line refs below were re-pinned
  on the merged tree (rev 5); lines drift, so re-check them when a step starts.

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
  - `ceilingAreas`: dropped areas (rectangle, optional `polygon`/`split`/`transition` from LV-5c/5e; l.143-145, l.234).
    `validateCeilingAreas` is at `ceilingAreas.ts:368`;
  - `ceilingFrame`: a tray border band, optional `transition` (l.154-158, l.236);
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
- **Nothing exists** for a ceiling type, a grid, cell snapping or a ceiling member (beam or duct) on main (grep clean for
  `ceilingMembers`, `ceilingSystem`, `ceilingCapture`, `mountAllowance`, `CEILING_SYSTEMS_ENABLED`).
  - Sloped ceilings, the ceiling surface and the footprint minimum **are** on main (P3 / LV-5e, §1.5).
- **Fixtures:**
  - the fixture types are `SPOT`, `PANEL`, `LINEAR`, `PENDANT`, `CHANDELIER`, `LED_STRIP`, …
    (`packages/scene-engine/src/lighting.ts:9-19`);
  - PANEL and LINEAR are downward cones (l.112-122, l.164-168);
  - flush fixtures are `SPOT`, `LED_STRIP`, `PANEL` and `LINEAR` (`mountRules.ts:37`).

### 1.2 Ceiling height readers (re-baselined, rev 5)

- **The surface exists.** `packages/scene-engine/src/ceilingSurface.ts` (292 lines) exports `CeilingRoomLike`,
  `CeilingFace` (`source: 'AREA' | 'FRAME'`, `kind: 'FLAT' | 'SLOPE'`, `wholeRoom`), `ceilingFaces` (memo by field identity
  of `floorPolygon`, `ceilingAreas`, `ceilingFrame`, `ceilingHeight`, l.48-75), `faceHeightAt`, `faceContains`,
  `minFaceHeightAt`, `FaceClip`, `clipFacesToFootprint` (l.245) and `minCeilingOverFootprint` (l.271).
  `CeilingTransitionSchema`, `split` and `polygon` are in `scene-schema/src/index.ts:244-267`. The web footprint reader
  `apps/web/src/editor/lowestCeilingOverItem.ts` (33 lines) exports `lowestCeilingOverFootprint` and `lowestCeilingOverItem`.
- **`ceilingElevationAt(room, x, z)`** (`ceilingAreas.ts:522`) is a **hybrid**. With any area or the frame carrying a
  `transition` it returns `minFaceHeightAt(ceilingFaces(room), x, z) ?? ceilingHeight` (l.527-529). Otherwise it runs the
  **legacy loop** (l.530-543): the minimum over the containing areas (polygon outline, else the rectangle, boundaries
  inclusive) and the frame band. So the legacy loop is a fast path that bypasses the faces. This matters for members (§3.1).
- **Already footprint-based on main** (they call `minCeilingOverFootprint`, directly or through `lowestCeilingOver*`):
  - `ceilingFit.ts:41` `localCeilingOver`, hence `verticalFit` (l.192-205, used by the validator), `liftUnderCeiling`
    (l.161), `keepHangingDrops` (l.120-121), the drop helpers (l.49-68), `dropHandle.ts:14` and `capturedOverflow`
    (`ceilingCheck.ts:139`);
  - `mountRules.ts:140` `pinnedHeight`, `wallReproject.ts:113`;
  - web `buildPlacedItem.ts:101`, `editor.store.ts:1546,3095,4467,4631,5118`, `PlacedItemMesh.tsx:258,578`.
  - The two "behaviour changes" rev 3/4 listed (area-over-frame now the lower; exact footprint minimum instead of five
    points) **shipped with P3**. They are not C0 changes and need no C0 pinning or grandfathering.
- **Still point readers (`ceilingElevationAt`)**, classified in §3.1: `curtainRails.ts:128`; `captureChecks.ts:154,256,314`;
  `structures.ts:361`; `mountRules.ts:101`; `defaultSpots.ts:357`; `layout/livingPair.ts:204`; `layout/candidates.ts:471,620,672`;
  `runs/parts.ts:258,267`; `runs/layout.ts:81`; web `editor.store.ts:1755,1822,5074`, `FamilyOptionsSection.tsx:44`,
  `MountSwitch.tsx:100`, `PlacedItemMesh.tsx:573` (`rodCeiling`).
- **Direct `ceilingFaces` users** (they build or read faces themselves, so a member must reach them too):
  `extrude.ts:765` (builds a derived object `{floorPolygon, ceilingHeight, ceilingAreas, ceilingFrame}`, mesh only),
  `recessCeiling.ts:272` (SLOPE refusal), `roomStairwell.ts:159`, `structures.ts:355` (with `clipFacesToFootprint`),
  `captureChecks.ts:134`, web `FloorPlanView.tsx:222`.
- **Narrow room types.** `ceilingFit.ts:30` `CeilingRoom`, `ceilingAreas.ts:523`, `lowestCeilingOverItem.ts:6,27` are
  `Pick<RoomDocument, ...>` without `ceilingMembers` (§3.1 item 3).
- **Cornice (CV3-04)** `corniceCells` (`runs/parts.ts:240-275`) samples a 3×3 grid over the module and 3×2 points per box;
  run top alignment (`runs/layout.ts:74-82`) samples the centre and corners. Correct for flat steps wider than the sample
  spacing, wrong for a narrow member. **Curtain-rail** `railMount` samples t = 0, ½, 1 plus the crossings with area and
  frame edges (`curtainRails.ts:60-130`); members would need their edges added there.

### 1.3 Recess

- `RECESS_ENABLED` is off by default (`apps/api/src/config/env.schema.ts:20`).
  - While it is off, the guest depth resolves to 0 and the ceiling host is never reached (`recessCeiling.ts:1-10`).
  - The share guard is at `sharing.service.ts:219`.
- **Hosts:** a ceiling **plane** per region: `flat`, `frame`, `area:i` (`recessCeiling.ts:39-60,156-177`).
  - Usable depth = drop below `ceilingHeight` + `CEILING_EDGE_THICKNESS` − `RECESS_CLEARANCE` 0.02
    (`recessCeiling.ts:187-196`). `CEILING_EDGE_THICKNESS = WALL_THICKNESS` (`extrude.ts:43`, `WALL_THICKNESS = 0.1` at
    `extrude.ts:36`), so a flat ceiling allows 0.10 − 0.02 = 0.08 (re-verified rev 5; quote the constant, not a literal).
  - `ceilingRecessGeometry` already refuses a ring on or within the margin of a `SLOPE` face (`recessCeiling.ts:270-278`)
    before any depth read. `planeKeyAt` (l.66-74) documents itself as "the same rule as `ceilingElevationAt`" (§3.4).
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
  - the main plane mesh at `ceilingHeight` (`RoomShell.tsx:1298-1301`);
  - the per-plane hole geometry from the hole feed (`RoomShell.tsx` ~l.640-670).
- **Visibility:**
  - `ceilingVisible(cam.y, room.ceilingHeight)` (`scene-engine/src/visibility.ts:60`) hides the ceiling the moment the
    camera rises above it;
  - `ceilingVisible(cam.y, room.ceilingHeight, ...)` is called at `RoomShell.tsx:1088`; the ceiling then fades in
    (`ceilingAlpha`, l.1069-1134);
  - `shellFade.ceiling` (`shellFade.ts:9`) drives the items;
  - ceiling items fade to at least `CEILING_ITEM_GHOST = 0.3` (`shellFade.ts:24,39`);
  - the ceiling is pickable only while `ceilingSolid()` (≥ 0.5, `RoomShell.tsx:1919`, used at l.898);
  - its raycast (`ceilingRaycast`, l.1928) pushes hits back by 1 mm so flush spots win.
- **Lighting:**
  - there is **no ceiling bounce on main**;
  - interior base light is one `ambientLight` (`Lights.tsx:102`; task 57-A removed the hemisphere);
  - a lamp-scaled ground-only hemisphere ("P3b") is proposed in CV2-20 (`feat/cv2-20-spot-optics`,
    `CV2-20-spot-optics.md` §11.4), owner decision pending;
  - CV2-20 also makes the **default spot recessed** for new placements.
- **Ceiling drag** intersects a frozen horizontal plane (`three/ceilingDrag.ts:10`, `PlacedItemMesh.tsx:1597`).
  - There is no ceiling snapping.
  - Floor items snap to walls (`snap.ts:7`, 12 cm).

### 1.5 LV-5e sloped ceilings and the ceiling surface (on main since 82253d27; rewritten in rev 5)

P3 / LV-5e is merged. Spec `docs/tasks/mobile/LV-5e-sloped-ceiling-transition.md`.

- **Model:** `CeilingTransitionSchema = CHAMFER{run} | FULL`, optional on `CeilingArea` and `CeilingFrame`; areas may carry
  `polygon` and `split` (LV-5c step line); `elevation` stays the largest drop.
- **Engine** `ceilingSurface.ts` (§1.2): planar faces; `ceilingElevationAt` takes the face minimum when a transition
  exists; `minCeilingOverFootprint` clips the footprint to each face.
- **Callers:** validation, mount rules, wall re-projection, `localCeilingOver` and the web ceiling items use the footprint
  minimum (§1.2).
- **Recess:** refused on an inclined face (`recessCeiling.ts:270-278`).
- **Hanging walls (P3-2g-i):** a `RoomStructure` of kind `WALL` with `drop` hangs from the ceiling (`structures.ts:43-53`,
  height rule `structures.ts:355-361`). Geometrically this is a downstand beam.

**Consequence for CV2-23 (rev 5; replaces ADR-23-1 of rev 3/4, see §10):**
- There is **no mirror, no signature gate and no merge-resolution rule**. C0 extends `ceilingSurface.ts` **in place**:
  `'MEMBER'`/`memberId` on `CeilingFace.source`, `obstructionFaces`, `ceilingSurfaceFaces`, a separate member cache. The LV
  window (roomplan-kot-plan) is informed because it still owns the file's semantics, but nothing waits on it.
- Members (beams and ducts) feed the **height surface** (`ceilingSurfaceFaces`, §3.1). Every footprint-minimum consumer
  handles them without new code; the point readers need an explicit decision (§3.1 table).
- **C7 (sloped preset) is no longer gated on a merge.** Only the gable question remains (§14 Q-D).
- Hanging walls (P3-2g-i) stay **out** of the v1 height surface.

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
/** The picker / scan vocabulary. The 9 detector C1 labels map onto these 6 values through `ceilingProposalOf` (§6); `abstain` = no proposal. Names are frozen. */
export const CeilingTypeSchema = z.enum(['FLAT', 'GRID', 'EXPOSED', 'SLAT', 'COFFERED', 'SLOPED']);

/** Grid module, millimetres U×V; U is the axis at `angle`. Three canonical modules; the 90° orientation is `angle + π/2`. */
export const GridModuleSchema = z.enum(['600x600', '600x1200', '300x1200']);

const GridFrame = {                       // shared by GRID, SLAT, COFFERED
  /**
   * Plan angle of the U axis, radians in [0, π). Canonicalised on write (`canonicalGridAngle`): modulo π, and modulo
   * π/2 for a square module (600x600, COFFERED with cellU = cellV), so one layout has exactly one stored angle.
   */
  angle: z.number().finite().min(0).lt(Math.PI),
  /** One grid-line intersection (GRID/COFFERED) or one slat centre line point (SLAT), room coordinates. */
  origin: Vec2Schema,
};

export const CeilingSystemSchema = z.discriminatedUnion('type', [
  /** Explicit flat: the user answered the scan proposal with "flat" (absent = never asked). */
  z.object({ type: z.literal('FLAT') }),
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
  }),
  z.object({
    type: z.literal('SLAT'),
    ...GridFrame,                          // slats run along U; `origin` lies on one slat's centre line
    pitch: z.number().finite().min(0.04).max(0.4),
    slatWidth: z.number().finite().min(0.015).max(0.15),
    slatDepth: z.number().finite().min(0.015).max(0.3),
    /** What shows between slats: black acoustic felt or the ceiling finish (`scene.ceiling`). */
    backing: z.enum(['BLACK', 'CEILING']),
    material: MaterialRefSchema.optional(),  // absent = platform `ceiling/slat-oak`
  }),
  z.object({
    type: z.literal('COFFERED'),
    ...GridFrame,
    cellU: z.number().finite().min(0.4).max(2.5),
    cellV: z.number().finite().min(0.4).max(2.5),
    depth: z.number().finite().min(0.05).max(0.3),
    ribWidth: z.number().finite().min(0.05).max(0.4),
    /** Plain band along the walls before the first rib, metres (≥ ribWidth). */
    border: z.number().finite().min(0.05).max(1.2),
  }),
  z.object({
    type: z.literal('EXPOSED'),
    /** Deck look: flat slab (concrete / paint) or trapezoidal metal deck (ribbed normal + small geometry). */
    deck: z.enum(['SLAB', 'METAL_DECK']),
    /** Members painted like the deck (typical black/white spray) or in their own finish. */
    membersLikeDeck: z.boolean(),
    memberFinish: MaterialRefSchema.optional(),
  }),
]);
```

Rules and choices:

- **Non-strict objects (rev 5, review item 7).** `CeilingSystemSchema` variants and `CeilingMemberSchema` are plain
  `z.object` (unknown keys are stripped), like `RoomDocumentSchema` and the LV transition fields. A `.strict()` stored
  sub-object makes a rollback, a cached older web bundle or a rolled-back API fail the whole `SceneDocumentSchema` / room
  parse (the scene would not load) when it reads a design written with a future key. Compatibility for a later
  parameter (for example a system `drop`) is the **capability bump** (`ceiling-system-v2` with its own entry), not a
  parse failure. Range checks and `refine`s stay; only unknown-key rejection is dropped.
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
/** A beam or duct under the ceiling (EXPOSED rooms mainly; also timber beams of a beamed ceiling). */
export const CeilingMemberSchema = z.object({
  id: z.string().min(1).max(64),
  kind: z.enum(['BEAM', 'DUCT']),
  shape: z.enum(['RECT', 'ROUND']),        // ROUND = horizontal cylinder (ducts); BEAM is RECT
  x: z.number().finite(), z: z.number().finite(),   // centre in plan
  length: z.number().finite().positive().max(30),
  width: z.number().finite().min(0.05).max(2),      // plan width (= diameter for ROUND)
  /**
   * Bottom of the member, metres below the MAIN PLANE: bottom = `ceilingHeight − drop` (absolute, flat face; rev 5 decision,
   * review item 4). It is NOT relative to a dropped area, the frame or a slope under the member.
   */
  drop: z.number().finite().min(0.05).max(1.2),
  /** Gap between the ceiling and the member's top (ducts on hangers), metres; absent = 0 (beam). */
  gap: z.number().finite().min(0).max(0.8).optional(),
  /** Normalised on write to [0, π) (a member is symmetric end to end). */
  rotationY: z.number().finite().min(0).lt(Math.PI),
  source: CapturedObjectSourceSchema.optional(),    // ROOMPLAN / DETECTOR / MANUAL
}).refine((m) => m.drop - (m.gap ?? 0) >= 0.05 - 1e-9, { message: 'A member must be at least 5 cm high.' })
  .refine((m) => m.shape !== 'ROUND' || Math.abs(m.drop - (m.gap ?? 0) - m.width) <= 0.001,
          { message: 'A round duct is as high as it is wide.' });
RoomDocument += {
  /** Ids unique within the array (superRefine, as `walls`). */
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
  `capture/normalizeCapture.ts:661`), so one unknown kind fails the whole document. An unknown optional key is just
  stripped (`RoomDocumentSchema` is non-strict). Narrowed claim (rev 5, review item 12): old builds **neither fail nor wipe**
  members, because their write paths build partial payloads (`HomeRoomOpenings.tsx:561`) or a validation-only object
  (`interiorWallEdits.ts:97`). But the mobile validators (`validateCeilingAreas`, `validateStructures`, `captureChecks`) are
  **not member-aware**, so scan review will not flag a beam in any build until C8 (§14 Q-E).
- **(b) Every `structures` consumer would need a branch.** They all treat structures as floor-to-ceiling solids:
  - validation BLOCKs at `validation.ts:548,814`;
  - `structureObstacles` for placement (`editor.store.ts:3829-3833`);
  - the extruded prisms.
- **(c) A ROUND duct is a horizontal cylinder**, not an extruded footprint.

Alignment with P3-2g-i hanging walls (a WALL with `drop`):

- A partition downstand stays a hanging WALL, because it can carry openings and finishes as a wall. A beam or duct is a
  member.
- **Hanging walls stay out of the v1 height surface** (rev 3, item 17). `obstructionFaces(room)` (§3.1) returns members
  only. Adding hanging walls is a later, separate decision with the LV window.

**Member geometry** (rev 3, item 5; reference fixed in rev 5):
- `bottom = ceilingHeight − drop` (the main plane, absolute and flat), and the member's own height is `drop − gap`, at
  least 5 cm. Its body spans `[ceilingHeight − drop, ceilingHeight − gap]`.
- **Hidden members.** Under a dropped area, the frame or a slope the local surface can be lower than `ceilingHeight − drop`,
  so a member can be entirely above the visible ceiling. `validateCeilingMembers` gives INFO `CEILING_MEMBER_HIDDEN` when
  the member bottom is not below the local face at its centre. The member keeps its geometry and stays in the list; it has no
  effect on heights (the face minimum already wins).
- **Slope consequence (C7).** A member on an inclined face needs a plane face. `CeilingFace` already carries one `y` per
  vertex, so C7 shares C6's face type: an inclined member face is built by `obstructionFaces` from the face's plane. No
  second face type is needed. v1 (C6) members are always flat at `ceilingHeight − drop`.
- **ROUND:** a horizontal cylinder whose diameter is `width`, so `drop − gap = width` (±1 mm). Choice: there is no
  separate height field; a non-circular duct is a RECT DUCT.
- Plan outline: the `length × width` rectangle around `(x, z)` at `rotationY`, **clipped to the room polygon** for
  heights and rendering.

Server and API (rev 3, items 6 and 7):

- **Carry-forward.** `RoomDocument` is rebuilt field by field in `rooms.service.ts` (PATCH carry-forward ~l.273-360,
  `ceilingAreas` handling at l.350; positional `buildDocument` further down; re-pin when C6a starts). Both new keys need:
  - explicit carry;
  - DTO fields;
  - an OpenAPI/api-client regen.
- **No DB migration**: the document is JSON.
- **Stale tabs.** An older web tab that omits the key keeps the stored value (PATCH semantics, as the LV-5e stale
  guard).
- **Optional key, migration-safe (LV binding).** `ceilingMembers` is `.optional()` with **absent = none**: no zod
  default, no backfill, and no change to `CeilingAreaSchema`, `CeilingFrameSchema` or `AreaBaseSchema` (never on main,
  LV binding).
  - Any `RoomDocument` / `ceilingAreas` schema change on main must keep LV's `transition`/`split` fields in mind, and
    roomplan-kot-plan is told first.
- **Stale-client guard (rev 5, review item 8; specified once).** `ceilingMembers` follows plain PATCH semantics: a PATCH that
  **omits** the key keeps the stored list (as the other room keys); one that sends a list replaces it, and then runs
  61-H. There is **no cm-rounded equality guard**: `keepStoredCeilingTransitions` (`rooms.service.ts:1430`) only restores a
  key that is absent per id and never compares rounded values, so "like `keepStoredCeilingTransitions`" overclaimed. The
  only rounding is in the web draft (members are cm-rounded when the editor writes them), so a stale tab that re-sends its
  rounded copy of an unchanged list changes nothing (identical values); a stale tab that re-sends an old list overwrites
  by design and is judged by 61-H like any edit.
- **Capture with the flag off (rev 4):**
  - a capture upload never writes `ceilingMembers`;
  - beam and duct candidates stay `capturedObjects` until they are confirmed in a flag-on client;
  - `ceilingCapture` is still stored.
- **Polygon re-anchor.** When only the polygon is re-sent, members move with `shiftIntoNewFrame` like the areas
  (l.283-302).
  - After the shift, a member whose centre is outside the polygon is refused with 400 `CEILING_MEMBER_OUTSIDE`.
  - A member that only overhangs a wall is kept, and its outline is clipped (above).
- **Every creation path** passes both keys:
  - `create` (l.150-185);
  - template (l.193, the template document's keys are carried);
  - capture create (l.232, positional call: the new arguments are appended);
  - the share/room copy paths.
- **61-H.** `ceilingShapeChanged` (`rooms.service.ts:89`, a `JSON.stringify` of `[ceilingHeight, ceilingAreas, ceilingFrame,
  raisedAreas, floorPolygon]`) gains `ceilingMembers ?? []`.
  - A member edit therefore runs `assertDesignsFit` (call at l.423, definition l.689, `newCeilingOffenders` l.699). Today
    members are not in that key, so without this change a member edit would skip 61-H entirely.
  - Policy is today's 61-H: **refuse the room PATCH** with `ROOM_ITEMS_ABOVE_CEILING` and the offending design and
    item list. Nothing is moved or clamped.
  - The editor's refusal list links to each design (optional item taken).
  - 61-H judges ceiling items with `mountAllowance`, which reads each design's system through
    `ceilingSystemOf(scene, flags)`.
  - CV2-20 §14.15.7 should align with the same policy.
- **Openings.** `assertOpeningsFit` (call l.410, definition l.660) also checks members over door and window heads. A member whose
  bottom is below an opening head within its wall span gets 400 `OPENING_ABOVE_CEILING` with a member reason.
- **Members do meet walls.** Rev 2 claimed they never touch walls; that claim is withdrawn.

### 2.4 Capability and flag (rev 3, item 8)

- **Scene capability (five registries, rev 5 review item 6).** `'ceiling-system-v1'` is added to all of these in C1:
  1. `SCENE_CAPABILITIES` (`scene-schema/src/capabilities.ts:9`);
  2. `SCENE_CAPABILITY_FLAGS` (l.16, a `Record`) and the `FeatureFlagKey` union (l.13), new key `CEILING_SYSTEMS_ENABLED`;
  3. `SCENE_FEATURE_CHECKS` (`apps/api/src/rooms/designs.service.ts:127`, `satisfies Record`);
  4. the sharing `refusals: Record<SceneCapability, ...>` (`apps/api/src/sharing/sharing.service.ts:197`);
  5. the **web** `SUPPORTED_SCENE_CAPABILITIES` (`apps/web/src/editor/editor.api.ts:262`, which feeds the
     `X-Scene-Capabilities` header via `sceneCapabilityHeaders`) and the pinned list in
     `EditorPage.capability.test.tsx:238`. Without it every non-FLAT save is refused with 409 `SCENE_CAPABILITY_REQUIRED`.
     The WebView editor in the mobile app is this served web bundle, so its header also comes from here.
  - 1-4 are compile-time exhaustive; 5 is **not** (a plain array), hence the test. Note for the owner of that work
    (not this spec): the web list currently omits `item-params-v1` and `item-host-v1` (§14 Q-F).
  - The capability is required when `scene.ceilingSystem` is present and not `FLAT`.
  - The new API env flag sits next to `RECESS_ENABLED` (`env.schema.ts:20`), default false.
  - `requiredSceneCapabilities`'s `Pick` (l.40-41) widens to include `'ceilingSystem'`.
  - Without the capability, an older web client would strip `ceilingSystem` on save.
  - An explicit `{type:'FLAT'}` needs no capability. If an older client drops it, the only effect is that the
    proposal banner appears again.
- **Write check.** A new `assertCeilingSystem` entry in `SCENE_FEATURE_CHECKS` (`designs.service.ts:127`, run by
  `assertFeatures`, l.772-777):
  - with the flag off, a **new or changed** non-FLAT `ceilingSystem` gives 422 `FEATURE_DISABLED {feature:
    'ceiling-system-v1'}`;
  - an **unchanged** stored system stays saveable (MOD-1a pattern).
- **Copy.** `sharing.service.ts:195` `assertCopyFeatures` (`refusals` Record at l.197) gets a `'ceiling-system-v1'` entry with
  `uses: needs.has('ceiling-system-v1')`.
  - With the flag off, the copy is refused (422), consistent with the modular and params entries.
  - It is not like `recess-ceiling-v1`, which never refuses because a recessed spot degrades to a flush spot. A grid
    would degrade to a flat ceiling.
- **Room members:** with the flag off, a room PATCH or create that adds or changes `ceilingMembers` gets 422
  `FEATURE_DISABLED {feature: 'ceiling-members'}`. Unchanged stored members are kept.
  - `ceilingCapture` is written by capture only and needs no flag. The editor banner is flag-gated.
- **Flag-off read path (inert, like recess):**
  - The editor, the validator and the API 61-H read a stored GRID/SLAT/COFFERED/EXPOSED as **FLAT**. There is no
    system mesh, no snapping and no system issues, and no hole, mount allowance or pocket is derived.
  - `ceilingSystemOf(scene, flags)` is the single reader.
  - Stored **members** render and validate with the flag off: they are building facts and change heights.

## 3. Engine (packages/scene-engine)

### 3.1 One ceiling surface: extend `ceilingSurface.ts` in place (rev 5; replaces rev 3/4 §3.1)

`ceilingSurface.ts`, `lowestCeilingOverItem.ts` and the footprint-minimum readers already exist on main (§1.2). C0 is
**extension, not a mirror**. There is no LV signature gate, no type-level "equals LV" test and no merge-resolution rule.

**C0b, the engine surface (no schema, no API, no behaviour change without members):**
- `CeilingFace.source` gains `'MEMBER'` and the face an optional `memberId` (`ceilingSurface.ts:22`).
- `obstructionFaces(room): CeilingFace[]` gives one flat face per member (`source: 'MEMBER'`, `memberId`, plan outline
  clipped to the polygon, `y = ceilingHeight − drop`, `kind: 'FLAT'`). It returns `[]` until `ceilingMembers` exists on
  the room (C6a). It does not include hanging walls (v1).
- `ceilingSurfaceFaces(room) = ceilingFaces(room) ∪ obstructionFaces(room)` is the **height surface**. `ceilingFaces`
  stays mesh-only (`extrude.ts:765`, `FloorPlanView.tsx:222`, `recessCeiling.ts:272` SLOPE refusal keep reading it).
- **Caches.** `ceilingFaces` keeps its field-identity memo. A **separate** member cache (key: the `ceilingMembers`
  array identity plus `ceilingHeight` and `floorPolygon`) serves `ceilingSurfaceFaces`. With no members it returns
  the `ceilingFaces` array itself (same identity), so nothing allocates for member-less rooms.
- `minCeilingOverFootprint` and `clipFacesToFootprint` read `ceilingSurfaceFaces`. `localCeilingOver`
  (`ceilingFit.ts:41`) already delegates and keeps its name and signature.
- **`ceilingElevationAt` is not a one-line hunk (review item 2).** It has the legacy fast path (`ceilingAreas.ts:530-543`)
  that never reads faces. **Decision: option (b), a member branch.** The condition at l.527 becomes
  `some area/frame transition || room.ceilingMembers?.length` and then returns `minFaceHeightAt(ceilingSurfaceFaces(room), x, z)
  ?? ceilingHeight`. Rooms without transitions and without members keep the legacy loop untouched, so their results and
  perf are identical by construction (the byte-identity claim needs no new proof for them). Option (a), always reading the
  faces, is a later simplification that needs a perf test on the hottest point reader first and is **not** part of C0.
  **Required parity test:** because a room with a member **and** an ordinary dropped area now moves from the legacy loop to
  the faces, C0b adds a legacy-loop vs faces parity test for point heights over rect areas, polygon areas, split areas, the
  frame and a `wholeRoom` frame, including boundary points (the loop is boundary-inclusive; the faces' `faceContains`
  must agree or the difference is pinned and documented).
- **Narrow room types (review item 3).** Many signatures are `Pick<RoomDocument, ...>` without `ceilingMembers`, and a caller
  that passes a rebuilt subset silently loses members (and misses the memo). C0b enumerates and widens every one:
  `CeilingRoomLike` (`ceilingSurface.ts:14`, add `Partial<Pick<RoomDocument, 'ceilingMembers'>>`), `CeilingRoom`
  (`ceilingFit.ts:30`, with its `& Pick<..., 'raisedAreas'>` uses at l.63,106-107,192), `ceilingElevationAt`'s parameter
  (`ceilingAreas.ts:523`), `lowestCeilingOverItem.ts:6,27`, and the derived object at `extrude.ts:765` (mesh only: it keeps
  not passing members, with a comment). Direct `ceilingFaces` users that ask a **height** question move to
  `ceilingSurfaceFaces`: `roomStairwell.ts:159`, `structures.ts:355-361`, `captureChecks.ts:134` (each read in C0b and
  classified; the default is `ceilingSurfaceFaces` for height facts and `ceilingFaces` for mesh facts). **Test:** build a
  room through each entry point (validator, mount rules, web store/`lowestCeilingOverItem`, runs, layout candidates,
  captureChecks, stairwell, structures) with a test-only member and assert the member is seen.
- **Members follow from the surface.** Under a beam, a pendant hangs from the beam bottom (existing
  `dropOf`/`localCeilingOver` path), and a wardrobe under it is clipped there.
- **No grandfathering in C0 (review item 5, rev 5).** The two behaviours rev 3/4 wanted to grandfather already shipped
  with P3. Members are room-level and already refused by 61-H (`newCeilingOffenders`, `rooms.service.ts:699`). `legacyCeilingBaseline`
  (a new id-set API) is **dropped**. Main has the real mechanism: `runGeometryBaselineOf` / `RUN_SOFTENED_ITEM_CODES`
  (`validation.ts:882-960`) computes the baseline under the **current** room, the only sensible meaning ("identical to
  stored" must be judged against the new room). If the owner wants a P3-regression baseline for ceiling codes, it is a
  **separate step that reuses that shape** (§14 Q-A), not part of C0.
- **Byte identity.** For rooms without members and without transitions, `extrudeRoom` output and every
  `ceilingElevationAt` result are unchanged by C0b (legacy path untouched). For rooms with transitions the face path is
  unchanged too (`obstructionFaces` returns `[]`).

**Reader classification (rev 5, re-pinned).** F = footprint question (switches to `minCeilingOverFootprint` /
`lowestCeilingOver*`); P = point question that stays on `ceilingElevationAt` (it sees members through the surface, but only
at that one point, so a beam beside the point is missed: each P below is a **deliberate** centre-only read).

*Already switched on main (no work; listed so nobody re-does them):* `ceilingFit.ts:41` and all its dependants,
`ceilingCheck.ts:139`, `dropHandle.ts:14`, `mountRules.ts:140` (`pinnedHeight`), `wallReproject.ts:113`, `buildPlacedItem.ts:101`,
`editor.store.ts:1546,3095,4467,4631,5118`, `PlacedItemMesh.tsx:258,578`.

| reader (current line) | class | decision / note | step |
|---|---|---|---|
| `mountRules.ts:101` recess `available` | P | the recess hole is at the centre; member refusal is ordered before any depth read (§3.4); with a system it goes through `mountAllowance` (§3.7) | C0b/C6b |
| `editor.store.ts:1755,1822,5074` wall remount | P | deliberate: their own comment says the footprint after the remount is unknown (LV-5e) | none |
| `PlacedItemMesh.tsx:573` `rodCeiling` | P | deliberate: the rod reaches the ceiling above the item centre | none |
| `FamilyOptionsSection.tsx:44`, `MountSwitch.tsx:100` | F | the item and its size are known; use `lowestCeilingOverItem` with the item's wall/position so they agree with the store's `wallMountRefusal` (`editor.store.ts:1546`) | C0d |
| `captureChecks.ts:154` wall top samples | P | already samples along the wall line; its cut list (l.128-136) adds the face outlines only `if` a transition exists, so that condition also triggers on members and uses `ceilingSurfaceFaces` | C0c |
| `captureChecks.ts:256,314` captured object inside/anchor | F | the object's footprint (width, depth, rotationY) where the capture has them; centre-only stays when it has no extent | C0c |
| `curtainRails.ts:128` rail line | line | member outline edge crossings are added to the crossing list next to area/frame edges (l.120-127) | C0c |
| `structures.ts:361` hanging wall drop | P (grid) | a point grid over the wall footprint (l.340-349) plus face-clip vertices added only when a transition exists (l.352-359); the grid sees members through `ceilingElevationAt`; the clip-vertex block also triggers on members and reads `ceilingSurfaceFaces` | C0b |
| `defaultSpots.ts:357` | F | the spot footprint (Ø 0.1) | C0c |
| `layout/candidates.ts:471,672` CEILING y | F | + the snap for GRID/COFFERED (§6) | C0c |
| `layout/candidates.ts:620` wall-mount default height | F | the footprint at the wall point | C0c |
| `layout/livingPair.ts:204` | F | the footprint of the pair's middle span | C0c |
| `runs/parts.ts:258,267` cornice | F | `minCeilingOverFootprint` of the module box, and one per return box | C0c |
| `runs/layout.ts:81` run tops | F | per member footprint, then the line minimum | C0c |

- **CV3 runs.** A beam over one wall module lowers the **whole** upper-cabinet line, because run tops are aligned to the
  line minimum (`runs/layout.ts:74-82`). Intended (one straight line of upper cabinets). C6b adds a test for it.
- **Curtain rails.** On a slope the rail stays horizontal at its lowest point (LV-5e limitation). The CV2-21 interaction is
  in §3.10 (CV2-21 is on main: `curtain-layers-v1`, `capabilities.ts:9`).
- Every conversion needs a **parity test** (store clamp = validator = field max for the web rows).

### 3.2 Wall heights and members at walls

- No change to wall heights. Walls stay at `ceilingHeight`.
- System depth above the mount plane (coffer pockets, slat backing, grid plenum) is closed by a **perimeter liner**
  owned by the system mesh (§4).
  - For depth ≤ 0.10 the existing slab rim `ceilingEdge` (`extrude.ts:170-174`) already covers it.
  - So `extrudeRoom` keeps taking only `room`.
- **Members do meet walls.** A beam typically bears on a wall.
  - Its outline is clipped at the wall's inner line.
  - Its bottom lowers the local ceiling at that wall: wall items, curtain rails and cornices see it through the
    footprint min.
  - Openings are checked against it by `assertOpeningsFit` (§2.3).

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
| member | never on a member: member outlines are added as refusal regions in `recessCeiling.ts` next to the SLOPE refusal (`recessCeiling.ts:270-278`), **ordered before any depth read**; `planeKeyAt` is **not** restructured | — | `recess-member` |

**Recess parity comment (review item 9).** `recessCeiling.ts:66-74` documents `planeKeyAt` as "the same rule as
`ceilingElevationAt`". Once members enter `ceilingElevationAt` that is false under a beam, and `mountRules.ts:101` reads
`ceilingElevationAt` for recess `available`. C6b therefore (1) refuses a ring on or within the margin of a member
outline with `recess-member` **before** any plane/depth read (so a depth is never derived from a member-lowered height),
(2) updates the comment to say members are handled by the refusal, not by the plane key, and (3) adds a test that a spot
under a beam is refused with `recess-member` and never yields a depth.

**The hole cap stays 64**, and a lay-in counts as one hole. Lay-ins need **rectangular holes**:
- `ceilingHolePolygons` (`ceilingHoles.ts:84`) gains a `RECT` hole kind;
- the hole feed already carries polygons, so `ceilingPlaneGeometry` needs no new shape type.

**Default spots** (CV2-16c2, now recessed by CV2-20):
- **sequencing with CV2-20 (item 14):** placement first snaps to the grid or pocket. CV2-20's default-spot stamping
  (`stampSpotLook`) runs **after** that, and washer eligibility (wall distance ≤ 0.9 m) is recomputed on the snapped
  position;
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
  - the allowance comes from `mountAllowance` (§3.7): the pocket depth for an item lying inside one pocket minus 3 cm,
    otherwise 0;
  - `verticalFit` and every guard read it from there.
- **SLAT:** LINEAR rotates along the slats and centres on a gap (`SLAT_GAP`); everything else is unaffected.
- **EXPOSED:** a flush or hanging item whose centre is within 0.15 m of a BEAM's centre line, and whose footprint
  fits the beam width, snaps under the beam centre line (`CELL_CENTRE` with `cells: ['member:<id>']`).

**Where the snap runs:**
- the drag (`PlacedItemMesh.tsx` ceiling drag) and `addItem`/bundle placement for CEILING anchors;
- the AI candidate generator (§6).

**Snapping is placement-time only.** Positions are stored as today, with **no host binding**. A lay-in, cell or pocket
relation is **derived** at render and validation time by `ceilingFixtureFit(room, system, item)` within 1 cm / 1°.
- If the user later moves the grid origin, the items stay where they are and become `CEILING_FIXTURE_OFF_GRID`.
- The ceiling toolbar then offers "Armatürleri ızgaraya hizala", one undo entry. Its rules (delta move, fallback,
  tie-break, exclusions) are in §3.11.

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

### 3.7 One mount allowance (rev 3, item 9)

```ts
/** How far above `minCeilingOverFootprint` an item's top may reach: a recessed spot's usable depth (as today),
 *  a lay-in panel 0, a coffer pocket's depth for an item inside one pocket, otherwise 0 (or the 54-B slab recess). */
mountAllowance(room, system: CeilingSystem | null, item, dims, scene): number
```

- **Single source.** It is the only source of "how high may this ceiling item go".
- **Callers:**
  - `verticalFit` (replaces the `recess` argument computed by `effectiveCeilingRecess`, `mountRules.ts:88-101`);
  - `isAboveCeiling`, `liftUnderCeiling`, `capturedOverflow` (0 for captured objects);
  - `pinnedHeight`;
  - web `buildPlacedItem.ts:101`, `editor.store.ts:3095,4467,4631,5118` (maxY, all through `lowestCeilingOver*`);
  - `PlacedItemMesh.tsx:578`;
  - API 61-H `newCeilingOffenders`.
- `system` comes from `ceilingSystemOf(scene, flags)` (§2.4), so with the flag off it is `null` and every value is
  today's.
- **Room PATCH.** It loads each design's `ceilingSystem` along with the scene (`loadRoomDesigns` already loads
  scenes). 61-H thus judges a coffer-pocket pendant against its pocket.

### 3.8 Call sites that receive `scene.ceilingSystem` (rev 3, item 10)

| site | what it does with the system |
|---|---|
| `mountRules.ts` `ceilingRecessAvailable` / `effectiveCeilingRecess` | via `mountAllowance`: plenum (GRID), pocket (COFFERED), 0 (SLAT/EXPOSED) |
| `validation.ts:1198` `ceilingRecessIssues` + `recessCeiling.ts` `buildModel` | system-aware plane model: `coffer:i,j` pockets, GRID cell boundaries, refusals of §3.4 |
| `validation.ts` (new) `validateCeilingSystem`, `CEILING_FIXTURE_OFF_GRID`, member issues | §3.3 |
| `apps/web/src/editor/ceilingHoleSelectors.ts:70` `selectCeilingHoles` | adds lay-in RECT holes from `ceilingFixtureFit` |
| `apps/api/src/rooms/designs.service.ts` `loadCatalogue` (~l.923) / catalogue facts | passes the system to the validator; recess facts unchanged |
| `lighting.ts` `resolveFixtureLights` | lay-in face and pocket light origin (§4.2) |
| `layout/candidates.ts`, API AI candidate query (`apps/api/src/ai`) | snap positions (§6) |
| `defaultSpots.ts` | grid/pocket snap and fallback (§3.4) |
| `surfaces.ts:65` / `cost.ts:225` | tile/slat refs and m² split (§4.3) |

- **Lay-in holes do not depend on `RECESS_ENABLED`.** The RECT hole path (`ceilingFixtureFit` → `selectCeilingHoles`
  → `ceilingPlaneGeometry`) is gated by `CEILING_SYSTEMS_ENABLED` only.
  - A lay-in PANEL is not a recess guest: `resolvedRecessDepth` stays 0 and `recess-ceiling-v1` is not needed.
  - Round recessed spots stay on `RECESS_ENABLED`.

### 3.9 System or member change over recessed fixtures (rev 3, item 11)

- **System change.** Switching a design's system so that a stored recessed guest no longer has a host converts the
  guest to a **surface mount**, in the **same undo entry** as the system change, with a notice: "{{n}} gömme spot sıva
  üstüne alındı (yeni tavan tipinde gömme boşluğu yok)". This covers:
  - FLAT/GRID → SLAT or EXPOSED;
  - a COFFERED item outside the new pockets;
  - a GRID spot now crossing a T-bar.
  - The CV2-20 recessed default spots are included: they are swapped to the surface default spot (stamps kept).
  - "Surface mount" means the recessed product is replaced by the family's surface member when one exists
    (`swapFamilyMember`). Otherwise the item stays and its recess is cleared, so it renders as a flush spot.
- **Member change.** Adding or moving a member over a recessed spot (room level) does the same for each design, but on
  the room PATCH. The 61-H refusal lists those spots (`recessSpotIds`, as today). The editor offers "Sıva üstüne al ve
  kaydet", which converts in each open design and then retries.
  - Designs not open are listed and are not changed silently.

### 3.10 CV2-21 layered curtain rods (rev 3, item 15)

From `docs/tasks/catalog/CV2-21-layered-curtain-rods.md` (branch `feat/cv2-21-layered-curtains`):
- **Mount plane.** A ceiling korniş mounts at `h`, i.e. the T-bar face (GRID), the slat underside (SLAT) or the
  rib/border underside (COFFERED). It never mounts into the plenum, a gap or a pocket.
- **COFFERED border.** The border must cover the rail's layer standoffs: 0.31 m for two layers and 0.40 m for three
  (CV2-21). With a narrower border, the rail line falls under a pocket. Then:
  - `validateCeilingSystem` gives INFO "Kenar bandı korniş katmanlarına yetmiyor";
  - the rail still mounts at `h` (rib plane), with an invisible bracket.
- **Members.** A rail under a member drops to the beam bottom (lowest along the rod line, §3.1 crossings).
- **Lay-in holes** must not cross `ceilingRailSegments` (`recessCeiling.ts:375,432,558`). A panel snap that would cut a
  rail line is refused with `recess-rail`, the same rule as the existing ring check.
- **Registries.** CV2-20 and CV2-21 are on main (`curtain-layers-v1` is in `capabilities.ts:9`), so the old merge order
  "CV2-20 → CV2-21 → CV2-23" is moot: C1 simply adds its entries to main's five registries (§2.4).

### 3.11 Realign and snap radii (rev 3, item 12)

- **Drag snap radius** is 0.15 m. It is separate from realign.
- **"Armatürleri ızgaraya hizala"** after an origin or angle change:
  - every ceiling fixture that **fitted the old grid** (`ceilingFixtureFit` against the previous system) is moved by the
    origin/angle delta. It is translated, then rotated about the new origin by Δangle, so the relation to its cells is
    kept exactly.
  - a fixture that did not fit the old grid falls back to the nearest snap within 0.3 m. Ties go to the lowest `i`,
    then the lowest `j` (fixed, deterministic).
  - Excluded: items with `host`, `compositionId` or `runId`, and SURFACE guests.
  - It is one undo entry.
- **Old-grid memory (rev 4).** The store keeps `systemBeforeGridEdit`, the system as it was at the **first** origin,
  angle or module change of a sheet session.
  - It is cleared on realign, sheet close and reload.
  - Without it, realign uses the nearest-snap fallback for every fixture.
  - Square modules are canonicalised modulo π/2, so a 90° turn gives Δ = 0 and the fixtures correctly stay where they
    are.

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
- **touch tier** (`deviceTier() === 'touch'`, `apps/web/src/lib/device.ts:10`, i.e. `isTouchFirst()`): ≤ +3 draw calls and ≤ +6 k triangles for any one system; textures ≤ 1024² (512² tile);
- **desktop:** ≤ +4 draw calls, ≤ +20 k triangles;
- **frame time:** no regression above 1 ms median on the iPhone WebKit profile in a 6×5 m room. This is measured
  against the C2 baseline with the same scene and system off.

**Per-tier caps (rev 3 item 19; mechanism fixed in rev 5, review item 10).**

- **Mechanism.** The caps are one pure table `ceilingSystemBudget(tier: DeviceTier)` in `packages/scene-engine` **beside
  `lightBudget(tier)`** (`lighting.ts:319`, same `DeviceTier` type), not an ad-hoc `if`. The web passes
  `deviceTier()` (`apps/web/src/lib/device.ts:10`) exactly as `StyleSheets.tsx:1349` passes it to `lightBudget`. The Playwright
  budget tests run it on the desktop and the iPhone WebKit projects, so both values are asserted.

| | touch | desktop |
|---|---|---|
| slat instances | 300 | 1,200 |
| T-bar segments (merged geometry) | not drawn as geometry: lines come from the composited tile map below, 0 extra draw calls | 600 segments |
| rib instances | 200 | 800 |
| member instances | 40 (schema cap) | 40 |

- **Touch T-bars are composited at runtime (replaces "baked into the tile texture by UV", which was undefined).** Tile
  textures are product assets (`ProductSurfaceSpec` maps), so lines cannot be authored into them. On the touch tier the
  GRID **colour map** is composited once per `(tile map, module, lineWidth, lineColor)` onto a canvas: the tile image
  tiled to one cell, T-bar lines of `lineWidth` drawn on the cell's lower and left edges, in `lineColor`, **max 1024²**,
  cached in an LRU of 4 and used as the main-plane material's `map` with `repeat` = 1 cell and `offset` = grid origin (own
  material instance, below). Normal and roughness maps are not composited (the line reads flat-colour on the colour
  map only; acceptable, to be confirmed by the C2 pixel probe). **Memory:** a 1024² RGBA canvas texture is 4 MB (about 5.3 MB
  with mipmaps) per cached entry, so at most about 21 MB, released on dispose; at 512² it is 1.3 MB with mipmaps.
  Desktop draws real T-bar geometry (one merged BufferGeometry) and needs no composite. A shader alternative was
  considered and not chosen (it would fork the shared PBR material).

- **Above a cap:**
  - slats and ribs switch to a texture-baked fallback on the backing plane (stripes or cells drawn into a runtime canvas
    texture by the same composite mechanism, max 1024², no geometry), with an INFO in the console only;
  - a T-bar segment count above the cap on desktop also falls back to the baked lines.
- **Touch GRID T-bars** are always the composited line map above (optional item taken): one material, no extra mesh.
- **Material instance.** The main plane gets its **own material instance** under GRID (optional item taken), so the
  tile UV transform never leaks into the shared ceiling material of areas and the frame.
- **Large-room check.** Playwright measures a large room too: 20×15 m GRID 600×600 (about 830 cells) and SLAT @ 0.05
  (300 lines, cap hit on touch). It asserts the caps, the fallback and the draw-call budget.

### 4.2 Fade, ghost, pick, lighting

- **Fade group.** Every system mesh, liner and member joins the ceiling fade group. It takes `ceilingAlpha` as
  `ceilingMesh` does (`RoomShell.tsx:1096-1102`), with `depthWrite > 0.5`.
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

- **Platform keys (rev 3, item 20)** ship with the step that first needs them, not with C9:
  - `ceiling/mineral-tile` in **C2**: a procedural 600×600 mineral-fibre texture, colour, normal and roughness,
    512²/1024²;
  - `ceiling/slat-oak` in **C4**: a procedural oak veneer.
  - Both are generated in the Blender pipeline (or taken from CC0 ambientCG/Poly Haven), with the licence recorded in
    the platform material manifest next to the existing `floor/…`/`wall/…` keys (`apps/web/src/editor/materials`).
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
- **SLOPED** (rev 5: slopes are on main, so the card ships with C7, no longer behind a merge). It has no system fields. It shows "Tavan eğimi oda ölçülerinde düzenlenir" and a button **"Eğimi
  düzenle"**, which opens the LV-5e Geçiş editor of the room. It also has a **"Kiriş ekle"** list as in EXPOSED, and
  beams follow the slope.
- **Two saves for EXPOSED + beams** (optional item taken, UX note). The system is a design save, and members are a
  room PATCH (room level).
  - The sheet makes this visible: the member list carries the caption "Kirişler odaya kaydedilir, bu odanın bütün
    tasarımlarında görünür".
  - Member edits save immediately through the room PATCH, with their own error surface (61-H refusal list).
  - The system change stays in the design's undo stack. Member edits are not undoable from the design stack.
- **Members in dollhouse and top views** (optional item taken): members are drawn and outlined like structures in
  DOLLHOUSE, TOP_DOWN and TOP_3D views, as dashed plan outlines with their bottom height, even while the ceiling is
  hidden. The 3D bodies still fade with the ceiling.

### 5.4 Scan proposal and confirmation

- **On the phone, at the end of the scan** (`capture-review.tsx`):
  - a chip row "Tavan tipi" with the proposal preselected and the confidence as a dot (yüksek/orta/düşük);
  - the user taps to confirm or change;
  - this writes `room.ceilingCapture` with `confirmed: true`.
- **In the editor**, when `scene.ceilingSystem` is absent and `room.ceilingCapture` proposes a non-FLAT type, a
  banner appears in the ceiling sheet and once as a toast on first open:
  - unconfirmed: "Tarama bu tavanı **asma tavan (ızgara)** olarak algıladı. Uygulansın mı?"
    [Uygula] [Düz kalsın] [Sonra];
  - confirmed on the phone: the system is applied on first load, with a one-time toast. Rev 3, item 14: this happens
    **before** `applyNewRoomDefaults` (so the default spots are laid out on the grid), and only when all of these hold:
    `scene.ceilingSystem` is absent, the flag is on, the client declares `ceiling-system-v1`, and it is the first
    time for this design. Once per design is guaranteed by the data: applying writes `ceilingSystem`, so it is no
    longer absent and never applies again. The toast reads:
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
  - CEILING candidates use `minCeilingOverFootprint` (C0c);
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

1. **The LV-5e dependency (rev 5: resolved).** P3 / LV-5e is on main, so `ceilingSurface.ts` is extended in place (§3.1).
   Residual risk: the LV window still owns that file's semantics (transitions, `wholeRoom`). Mitigation: C0b is small and
   additive, has the parity test, and the LV window (roomplan-kot-plan) is informed of the diff (information only, no gate).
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
   - Old mobile builds strip the room keys on parse (`RoomDocumentSchema` is non-strict) and their write paths build partial
     payloads, so they neither fail nor wipe members (verified rev 5, §2.3). Their validators are not member-aware (§14 Q-E).
     The C6a mobile test pins the strip behaviour.
   - Scene sub-objects are non-strict (§2.2): an older reader strips a future key instead of failing to load.
5. **Performance on phones.** Slat instancing in large rooms, plus the 64-hole cap shared with lay-ins.
   - Mitigation: the caps in §3.6 and §4.1 (`ceilingSystemBudget(tier)`), `renderer.info` assertions, and a texture-only fallback above the cell cap.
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
| **C0a** | This spec, rev 5 (docs only): re-baseline on main (§1.2, §1.5, §3.1, §10), decisions of review 2 folded in (§13). Independent architect re-check of rev 5 before C0b is dispatched. | none | — |
| **C0b** | Engine surface, **no schema, no API, no behaviour change without members** (§3.1): `'MEMBER'`/`memberId`, `obstructionFaces` (`[]`), `ceilingSurfaceFaces`, separate member cache; `ceilingElevationAt` member branch; `minCeilingOverFootprint`/`clipFacesToFootprint` read the surface; every `Pick`/derived room widened (`CeilingRoomLike`, `CeilingRoom`, `ceilingElevationAt` param, `lowestCeilingOverItem`, `extrude.ts:765` comment), direct `ceilingFaces` height readers moved (`roomStairwell`, `structures`, `captureChecks:134`). One commit; reviewer: code | none (engine + the web `Pick` in `lowestCeilingOverItem.ts`) | — |
| **C0c** | Point to footprint conversions, **engine** (§3.1 table, class F/line): `layout/candidates` + `livingPair` + `defaultSpots`; `runs/layout` + `runs/parts`; `curtainRails` member crossings; `captureChecks`. **One commit per family**, each with its parity test. Reviewers: code + the owning area (CV3 runs, curtains) | none | C0b |
| **C0d** | Point to footprint conversions, **web**: `FamilyOptionsSection.tsx:44`, `MountSwitch.tsx:100` (the store and `PlacedItemMesh` rows are already switched; the P rows stay). Reviewer: web/editor | none | C0b |
| C0e (only if the owner asks, §14 Q-A) | A ceiling-code baseline for P3 regression that **reuses** `runGeometryBaselineOf` / `RUN_SOFTENED_ITEM_CODES` (`validation.ts:882-960`), judged under the current room. Not a new id-set API | none | C0b |
| **C1** | Schema `CeilingTypeSchema`, `CeilingSystemSchema` (non-strict, canonical angle), `scene.ceilingSystem`; capability `ceiling-system-v1` in **all five registries incl. the web `SUPPORTED_SCENE_CAPABILITIES` + its pinned test** (§2.4), flag `CEILING_SYSTEMS_ENABLED`, `assertCeilingSystem` in `SCENE_FEATURE_CHECKS`, sharing copy entry, flag-off inert read (`ceilingSystemOf`); `mountAllowance`; `validateCeilingSystem`; `ceilingCells`; `snapCeilingFixture`; `ceilingFixtureFit`; `ceilingSystemBudget(tier)`; surface refs and cost for tile/slat; `ceilingProposalOf`. LV bindings still apply (no field on `CeilingAreaSchema`/`CeilingFrameSchema`/`AreaBaseSchema`; any `RoomDocument` change told to roomplan-kot-plan first) | API (env flag, capability map, feature check, copy check, surface-ref check); **no DB** | C0b (C0c/C0d may run in parallel; rebase on main's registries) |
| **C2** | GRID render (own material instance, UV per cell, T-bars desktop / baked lines touch, caps, fade, pick, plan view) + the "Tavan tipi" sheet with FLAT/GRID, fields, presets; platform key `ceiling/mineral-tile` | none | C1 |
| **C3** | GRID fixture snapping (drag, add, bundle), lay-in RECT holes (independent of `RECESS_ENABLED`, not across rail segments), recess per §3.4, `CEILING_FIXTURE_OFF_GRID`, realign §3.11, system-change conversion §3.9, default spots (CV2-20 stamping after snap) and AI candidates on grid cells | none | C2, CV2-20 landed or rebased |
| **C4** | SLAT/baffle render (instance caps, baked fallback) + fields + recess refusal + LINEAR gap snap; platform key `ceiling/slat-oak` | none | C2 |
| **C5** | COFFERED render + pocket hosts (recess, mount allowance, pocket snap, light origin) | none | C2 |
| **C6a** | Members, schema + server: `CeilingMemberSchema` (non-strict, §2.3), `RoomDocument.ceilingMembers`, DTO, PATCH carry (omit keeps stored), polygon shift + `CEILING_MEMBER_OUTSIDE`, every create/copy/capture path, `ceilingShapeChanged` + members (61-H), `assertOpeningsFit` members, 422 `FEATURE_DISABLED {feature:'ceiling-members'}` with the flag off, flag-off capture upload; OpenAPI/api-client regen. Reviewers: **API + security** (the PATCH paths) | **API (no DB)** | C0b, C1 |
| **C6b** | Members, engine: geometry rules, `obstructionFaces` populated, `validateCeilingMembers` (+ `CEILING_MEMBER_HIDDEN`, `CEILING_MEMBER_BELOW_SYSTEM`, `CEILING_ITEM_STRADDLES_MEMBER`), recess `recess-member` refusal before any depth read + the `planeKeyAt` comment, member-over-spot conversion rules, pendant-from-beam, the CV3 run test, member edges in curtain rails. Reviewer: code | none | C6a |
| **C6c** | Members, web: render (instanced boxes/cylinders), pick/drag, member list UI (two-saves), dollhouse/top outlines, the EXPOSED system (deck, colours), the sheet. Reviewer: web/editor | none | C6b, C2 |
| **C7** | SLOPED preset: picker card → LV-5e editor; members on slope faces (plane faces, same face type as C6, §2.3); gable shape revisited with the LV window when C7 starts (their preference: N areas, LV-5b decision 3b, needs the owner, §14 Q-D) | none beyond C6 | C6 (slopes are on main; **no merge gate**) |
| **C8** | Scan proposal: `room.ceilingCapture` (capture DTO + carry), mobile scan-review chip (the **only** step that needs a new native build; the WebView editor is the served web bundle), editor banner + first-load apply, `finishHint` finish suggestion, `ceilingProposalOf` label table, member candidates from detector C2; mobile member-aware validators only if the owner decides so (§14 Q-E) | **API (no DB)** | C1, detector C1 |
| **C9** | Catalogue: tile, slat, baffle, gergi tavan (gloss/matte) and ahşap lambri surface products (Blender procedural, licence recorded), panel module checks in importer (no new leaf: `yuksek-tavan-armaturu` is CV2-22's) | **seed import only (no category migration)** | C2 |
| C9b (later) | Slat/baffle product presets in `ProductSurfaceSpec` | DB schema migration | C4, owner |

### Acceptance and tests per step

- **C0a:** architect re-check verdict APPROVE (or REVISE items folded); every cited file:line re-verified.
- **C0b:**
  - legacy-loop vs faces **parity** for point heights: rect, polygon, split areas, frame, `wholeRoom` frame, area over frame,
    boundary points (§3.1);
  - byte identity: `extrudeRoom` output and `ceilingElevationAt` over a grid of points identical for member-less rooms
    (fixtures: flat, rect area, frame, area over frame, `wholeRoom`, a transition room);
  - memo: `ceilingFaces` identity kept; `ceilingSurfaceFaces(room) === ceilingFaces(room)` with no members; the member cache
    keys on the `ceilingMembers` array identity;
  - a **test-only fake member** room object proves each reader sees it: `ceilingElevationAt`, `minCeilingOverFootprint`,
    `localCeilingOver`, `verticalFit`, `pinnedHeight`, `wallReproject`, `lowestCeilingOverItem`, `roomStairwell`,
    `structures`, `captureChecks`; and a rebuilt-subset room through each `Pick` entry point still sees it;
  - a 0.2 m strip (beam) across a 2 m footprint is caught by the footprint minimum;
  - type-check: no `Pick<RoomDocument, ...>` ceiling signature left without `ceilingMembers` (grep in the review);
  - Playwright: the existing ceiling e2e suite (`apps/web/e2e/ceiling-elevation.spec.ts`, `ceiling.spec.ts`, `recessed-*.spec.ts`)
    green on desktop and iPhone WebKit.
- **C0c:** per family, a parity test that the converted reader equals `minCeilingOverFootprint` of its footprint and, for a
  room with a test-only member, sees it: cornice cells under a narrow drop; AI candidate y under a frame edge and under a member;
  run top line minimum; default-spot y; living-pair y; rail crossings include the member outline edge; captureChecks cuts.
  Legacy results unchanged for member-less rooms. Owning-area reviewers (CV3 runs, curtains) sign off their family.
- **C0d:** web parity tests: store clamp = validator = field max for `FamilyOptionsSection` and `MountSwitch`; Playwright
  smoke of the wall-mount switch on desktop and iPhone WebKit.
- **C0e (if requested):** a stored over-ceiling item unchanged by the edit is downgraded, a moved one is not; judged under the
  current room.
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
- **C6a (API + schema):**
  - API e2e: PATCH without `ceilingMembers` keeps them, with an empty list clears them, with a list replaces them (61-H runs);
  - `ceilingShapeChanged` covers members (a member-only PATCH reaches `assertDesignsFit`);
  - old-schema parse (below).
- **C6b (engine):**
  - validator: a beam lowers the local ceiling (wardrobe under the beam BLOCK, pendant drop from the beam);
  - `CEILING_MEMBER_HIDDEN` when the member bottom is not below the local face at its centre;
  - curtain rail under a crossing beam.
- **C6c (web):**
  - Playwright: add a beam, drag it, black deck pixel Lp ≤ 30 at night (with the CV2-20 baseline camera), members fade
    with the ceiling from above.
- **C7:**
  - a gable (single agreed transition kind) renders two faces meeting at the ridge (`ceilingElevationAt` symmetric);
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

**Rev 3 test additions (item 21):**
- **C0:** rev 3/4 additions removed in rev 5 (both behaviour changes and the area-over-frame rule already shipped with P3;
  grandfathering dropped). The per-row parity tests are in C0b-d above.
- **C1:**
  - the web `SUPPORTED_SCENE_CAPABILITIES` contains `ceiling-system-v1` (the pinned list in `EditorPage.capability.test.tsx` is
    updated) and a non-FLAT design save from the web client does not 409;
  - an unknown key on `CeilingSystem` / `CeilingMember` is stripped, not a parse failure (non-strict);
  - angle canonicalisation (π/2 period for square modules; `lt(π)`);
  - the three canonical modules only;
  - flag off: a stored GRID renders and validates as FLAT, and a new or changed non-FLAT system gives 422
    `FEATURE_DISABLED` while an unchanged one saves;
  - **share copy** of a GRID design is refused with 422 when the flag is off and allowed when on.
- **C3:**
  - realign moves fitted fixtures by the delta (from `systemBeforeGridEdit`), with the fallback tie-break (lowest i,
    then j) and the exclusions;
  - without `systemBeforeGridEdit` (after reload) every fixture uses the fallback;
  - a 90° turn of a square module gives Δ = 0;
  - a system change converts recessed spots (including the CV2-20 default) in one undo entry with the notice;
  - default spots are stamped after the snap, with washer eligibility recomputed;
  - a lay-in hole is never across a ceiling rail segment;
  - the lay-in works with `RECESS_ENABLED` off.
- **C6a, API e2e:**
  - a member PATCH that puts a design item above the ceiling → 400 `ROOM_ITEMS_ABOVE_CEILING` with the design/item
    list;
  - a member below a window head → 400 `OPENING_ABOVE_CEILING`;
  - a polygon-only PATCH shifts members, and a member outside after the shift → 400;
  - flag off → 422 `FEATURE_DISABLED` for new or changed members, unchanged members kept;
  - a stale PATCH without `ceilingMembers` keeps them (no cm-rounded equality guard, §2.3);
  - a **flag-off capture upload with beam boxes** → 201, no `ceilingMembers`, `ceilingCapture` present, beams kept as
    `capturedObjects`;
  - template, capture and copy paths carry members.
- **C6b, engine:**
  - a recessed spot over (or within the margin of) a member outline → `recess-member`, refused **before** any depth read, and
    never yields a depth; the SLOPE refusal is untouched;
  - duct `gap` (bottom = `surface − drop`, height `drop − gap`; a gap changes the body, not the bottom), the 5 cm minimum and the
    ROUND diameter rule;
  - the CV3 run test: a beam over one module lowers the whole upper line;
  - unique member ids; `rotationY` normalised.
- **C6a, mobile:** an **old-schema** `RoomDocumentSchema.safeParse` (a fixture built from main before C6) of a room with
  `ceilingMembers` and `ceilingCapture` succeeds and strips the keys (scan-summary path).
- **C2/C4 large room:** caps, baked fallback and draw-call budget on 20×15 m.

**Ordering (rev 5):** C0b → C1 → C2 → C3 is the owner-visible "grid + snap" path. C0c and C0d depend only on C0b, so they
**run in parallel with C1/C2** (they do not need the system schema). After C3, C4, C5 and C6a-c can run in parallel
(C6c also needs C2); C7 follows C6 (no merge gate); C8 waits for detector C1; C9 can start after C2 (assets in parallel).

**Run environment:** all Playwright runs use the scratch-DB runner pattern (`run-cv220-baseline.cjs`: API 3101, web
5274, Redis DB 6), never ports 3000/5173/8081/3100/5273/8082 or shared databases.

## 9. Decisions (2026-11-10)

| # | question | answer | by |
|---|---|---|---|
| Q1 | Ceiling system per design; members, slopes and the scan capture per room? | Yes (§2.1) | coordinator |
| Q2 | Room height = grid face; plenum default 15 cm; no lowering of the grid below beams in v1? | Yes: v1 only warns (`CEILING_MEMBER_BELOW_SYSTEM`) | owner |
| Q3 | LV-5e engine to main: separate PR or wait for P3? | **Moot (rev 5):** P3 / LV-5e is on main (82253d27). `ceilingSurface.ts` is extended in place in C0b; the LV window is informed, nothing is gated on it | coordinator |
| Q4 | Lay-in panels tied to `RECESS_ENABLED`? | No: new flag `CEILING_SYSTEMS_ENABLED`, independent; round recessed spots stay on `RECESS_ENABLED` | coordinator |
| Q5 | New leaf and products? | `yuksek-tavan-armaturu` is owned by CV2-22 (`wt-22`), only referenced here. Grid tile, slat and baffle products under `tavan-kaplama` as C9 (Blender procedural or CC0, licences recorded): yes | coordinator |
| Q6 | Colour when EXPOSED is proposed? | Keep the current colour; quick option "Siyah (RAL 9005)" in the picker; never automatic black | owner |

The ceiling-type enum names are frozen (§6). Rev 2, coordinator via the detector window: the 9 C1 labels map as in
§6; `stretch_membrane` and `wood_panel` are finishes (FLAT + `finishHint`), not geometry; `beamed` is FLAT + BEAM
members; `abstain` gives no proposal. C9 adds gergi tavan (gloss/matte) and ahşap lambri finishes.

## 10. ADR-23-1 (rev 5): extend the main ceiling surface in place

Supersedes the rev 3/4 ADR ("main-native mirror before the P3 branch merge"), whose premise is gone: P3 / LV-5e is on main.

- **Context.** Members need the exact footprint minimum. `packages/scene-engine/src/ceilingSurface.ts` already exports
  everything the rev 4 ADR wanted to mirror (§1.2), and `apps/web/src/editor/lowestCeilingOverItem.ts` exists. The LV window
  (roomplan-kot-plan) still owns the semantics of that file (transitions, `wholeRoom`).
- **Decision.** C0b **extends the file in place**:
  - `CeilingFace.source` gains `'MEMBER'` and an optional `memberId`;
  - new `obstructionFaces(room)`, `ceilingSurfaceFaces(room)` and a separate member cache;
  - `ceilingElevationAt` (stays in `ceilingAreas.ts`) gets a **member branch** (it has a legacy fast path, so this is not
    a one-line hunk; §3.1) and `minCeilingOverFootprint` reads the surface;
  - no transitions are added or changed, `ceilingFaces` stays mesh-only, hanging walls stay out of the height surface;
  - member refusals sit next to the SLOPE refusal in `recessCeiling.ts`; `planeKeyAt` is not restructured.
- **Dropped from rev 3/4:** the mirror, the signature-check gate, the type-level "equals LV's signatures" test, the merge
  resolution rule, the `legacyCeilingBaseline` grandfathering (both behaviours already shipped; §3.1).
- **Process (information, not a gate).** The C0b diff is sent to roomplan-kot-plan for information. A reply can request a
  change, but C0b does not wait for one.
- **Constraints still in force (LV binding, rev 4, also in C1):**
  1. Main never adds fields to `CeilingAreaSchema`, `CeilingFrameSchema` or `AreaBaseSchema`.
  2. Any `RoomDocument` / `ceilingAreas` schema change keeps LV's `transition`/`split` fields in mind, and roomplan-kot-plan
     is told first.
  3. `ceilingMembers` is optional, **absent = none**, no zod default, no backfill.
  4. (Rev 4 point 4, "stale guard compares the stored value rounded to the cm", is **withdrawn**: §2.3.)
- **Out of scope.** Hanging walls in the v1 height surface. Gables: no design now (§14 Q-D).
- **Consequences.** C0b is independent of every other window. C7 is no longer gated on a merge.

## 11. Rev 3 index of the architect review's required items

(Rev 5: rows 1, 3 and 18 are superseded by §10 and §13; the others still point at the right sections.)

| item | where |
|---|---|
| 1 C0 option A, ADR, slopes behind P3 | §1.5, §10, §5.3, §8 C0/C7 |
| 2 `ceilingFaces` mesh-only, `ceilingSurfaceFaces`, memo key | §3.1, §10 |
| 3 behaviour changes, grandfathering | §3.1, tests C0 |
| 4 reader classification | §3.1 table |
| 5 member geometry, strict, ids, rotation | §2.3 |
| 6 polygon shift, creation and copy paths | §2.3 server |
| 7 61-H on members, refusal policy, openings | §2.3 server, §3.2 |
| 8 flag wiring (feature check, copy, Pick, members 422, inert read) | §2.4 |
| 9 `mountAllowance` | §3.7 |
| 10 call sites, lay-in independent of recess flag | §3.8 |
| 11 recessed fixtures on system/member change | §3.9 |
| 12 realign rules, radii | §3.11, §3.5 |
| 13 schema angle, modules, mapping comment, strict → v2 | §2.2 |
| 14 CV2-20 sequencing, first-load apply | §3.4, §5.4 |
| 15 CV2-21 rails, registry merge order | §3.10 |
| 16 CV3 runs under a beam | §3.1, tests C6 |
| 17 hanging walls out of v1 heights | §1.5, §2.3, §3.1 |
| 18 C7 after the P3 branch merge; gable shape revisited with the LV window (rev 4: no GABLE kind now) | §8 C7, §10 |
| 19 per-tier caps, baked fallback, large room | §4.1 |
| 20 platform keys in C2/C4 | §4.3, §8 |
| 21 test additions | §8 "Rev 3 test additions" |
| optional (taken) | members in dollhouse/top views (§5.3), two-saves UX (§5.3), touch T-bars as UV texture and own material instance (§4.1) |

## 12. Rev 4 changes (historical; the mirror, signature check and cm-rounded guard are superseded by §10 and §13)

**LV window (roomplan-kot-plan) binding points, all folded into §10, §3.1, §3.4 and C0/C1:**
1. Exact mirror of the exports, plus a `'MEMBER'` face source.
2. `ceilingElevationAt` stays in `ceilingAreas.ts`; the switch is a one-line hunk.
3. A frame with no open centre is one `wholeRoom` face.
4. Field-identity memo, with a separate member cache.
5. Readers aligned with LV's, including `lowestCeilingOverItem.ts`.
6. Member refusals sit next to the SLOPE refusal; `planeKeyAt` is unchanged.
7. No fields on the area or frame schemas; the members stale guard rounds to the cm; members are optional with
   absent = none.
8. Gable deferred: the LV window prefers N areas, which needs the owner.
9. Hanging walls stay out; the grandfathering covers LV's behaviour changes.
- Plus: C0 acceptance sends the diff to roomplan-kot-plan for a signature check.

**Architect re-review, 4 remaining items:**
1. Grandfathering on design save only, with its exact definition. The room PATCH has none, because
   `newCeilingOffenders` already reports only new or worse offences. C0 no longer has an API scope.
2. A flag-off capture never writes `ceilingMembers`; beams stay `capturedObjects`; `ceilingCapture` is still stored;
   an API e2e covers it.
3. `systemBeforeGridEdit` in the store for realign; the nearest-snap fallback when it is absent; Δ = 0 for a 90° turn
   of a square module.
4. Stale text fixed: the C0 fixtures, and COFFERED now reads its allowance from `mountAllowance`.
- Optional, taken: the refusal list links to each design; 61-H uses `ceilingSystemOf(scene, flags)` through
  `mountAllowance`.

## 13. Rev 5 changes: the architect review 2 items

`docs/tasks/catalog/CV2-23-architect-review-2.md` (verdict REVISE), all verified against the merged tree before writing.

| review item | rev 5 |
|---|---|
| 1 Re-baseline C0 / ADR | §1.2, §1.5, §3.1, §10, §7 risk 1, §9 Q3, §8 C0a-d, C7 |
| 2 `ceilingElevationAt` fast path | §3.1: option (b), member branch; legacy loop vs faces parity test in C0b; option (a) deferred |
| 3 Narrow `Pick` room types | §1.2 list, §3.1 enumerated and widened in C0b, entry-point test |
| 4 Member `drop` reference | §2.3: `ceilingHeight − drop` (main plane); `CEILING_MEMBER_HIDDEN` INFO; slope consequence for C7 |
| 5 `legacyCeilingBaseline` | §3.1: dropped from C0; optional C0e reusing `runGeometryBaselineOf` (§14 Q-A) |
| 6 Web capability list | §2.4 (five registries incl. `SUPPORTED_SCENE_CAPABILITIES` + pinned test), C1 |
| 7 `.strict()` hazard | §2.2, §2.3: non-strict; compatibility via capability bump |
| 8 Stale-client guard text | §2.3: omit keeps stored; cm-rounded guard withdrawn; ADR constraint 4 withdrawn |
| 9 Recess parity comment | §3.4 and C6b: refusal before any depth read, comment update, test |
| 10 Touch-tier caps | §4.1: `ceilingSystemBudget(tier)` beside `lightBudget`, runtime canvas composite (1024 max, LRU 4, ~21 MB worst case) |
| 11 Reader table | §3.1: already-switched rows removed; F/P re-pinned per row; deliberate centre-only reads named |
| 12 Mobile / WebView | §2.3 (a), §7 risk 4, C8: narrowed (no fail/wipe; validators not member-aware; only the scan chip needs a native build) |
| Minor | `CEILING_EDGE_THICKNESS = WALL_THICKNESS` (`extrude.ts:43`, 0.1): 0.08 on a flat ceiling re-verified (§1.3); `ceilingVisible` at `RoomShell.tsx:1088` and all RoomShell/Lights/rooms.service/designs.service refs re-pinned |
| Recommended split | C0a-d, C6a-c in §8; C0c/C0d parallel to C1/C2 |

Corrections found while verifying (not in the review): `ceilingShapeChanged` (`rooms.service.ts:89`) is a `JSON.stringify`
that does **not** contain members, so a member-only PATCH would skip 61-H unless it is extended (§2.3);
`structures.ts:361` and `captureChecks.ts:128-136` add face-clip points / cuts only `if` a transition exists, so those
conditions must also trigger on members (§3.1); `lightBudget` lives in `scene-engine/src/lighting.ts:319` (the web only calls
it from `StyleSheets.tsx:1349`).

## 14. Owner questions (open; not decided in rev 5)

- **Q-A, P3 baseline.** Does the owner want a ceiling-code **baseline** (an identical stored item that newly BLOCKs is a
  WARNING) for P3's regression? Default: **no** (dropped from C0). If yes: a separate step C0e that reuses
  `runGeometryBaselineOf`, judged under the current room.
- **Q-B, order of C0c/C0d vs the owner-visible path.** Recommended: run C0c/C0d in parallel with C1/C2 (they do not
  depend on the system schema). Confirm, or serialise them before C1 to keep one reviewer stream.
- **Q-C, `CEILING_MEMBER_HIDDEN` level.** Set to INFO in rev 5 (a hidden member harms nothing). Say if the owner prefers
  WARNING.
- **Q-D, gable.** N dropped areas (LV-5b open decision 3b) or a GABLE transition kind? The LV window prefers N areas; either
  needs the owner. Decide when C7 starts.
- **Q-E, mobile scan review and beams.** Mobile validators (`validateCeilingAreas`, `validateStructures`, `captureChecks`)
  are not member-aware, so scan review will not flag a beam even after C6. Accept for v1, or add member-aware mobile
  validators in C8 (needs a native build)?
- **Q-F, not this spec.** The web `SUPPORTED_SCENE_CAPABILITIES` omits `item-params-v1` and `item-host-v1`
  (`editor.api.ts:262`). Flag to the owner of that work; CV2-23 only adds `ceiling-system-v1`.


## Backlog notes from the C0b review
- C6b: a member beam crossing a stairwell hole does not refuse the cut in C0b (decision R2, `roomStairwell.ts` keeps mesh-only `ceilingFaces`); decide and test in C6b.
- C6b: `mountRules.ts:101` reads member-lowered heights while `recessCeiling.ts:272` is mesh-only; the C6b test must cover that the two agree.

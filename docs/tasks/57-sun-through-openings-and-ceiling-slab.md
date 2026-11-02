# 57: Daylight only through openings, ceiling slab rim, korniş and rail

Status: implemented (A+B 434e5a50, C 4e2043cc, D this commit); local only, not pushed
Branch: `fix/editor-sun-ceiling`, from `origin/main` dee0643a
Environment:
- API 3610, web 5683, DB `keyif_editor_light`, Redis DB 14, bucket `keyif-editor-light`.
- Use `RATE_LIMIT_ENABLED=false`.

ClickUp tasks:
- z8tj1hgkur: sun/moon only through glass and openings (parts A and B).
- z8tj1hgkty: ceiling slab as a thick box everywhere (part C).
- z8tj1hu1ve: ceiling korniş + adjustable wall rail; curtains only on them (part D).

Commit order: A+B first (light), then C, then D. Each part gets its own commit.

## Measured root causes (evidence: `docs/tasks/57-evidence/before/`, probe `apps/web/e2e/_evidence-57.spec.ts`)

**H1 (confirmed).** The sun and moon do **not** pass through the ceiling. Setting the sun to 0
leaves the sealed-room floor unchanged. All floor light in a sealed 8×6 room comes from the
unshadowed `hemisphereLight` (`apps/web/src/editor/three/Lights.tsx:28-32,54-56`): 0.9 by day and
0.315 by night, sky colour daylight white.

Mean floor luminance, sealed 8×6 room, interior lamps off (0–255):

| view / mode | as is | hemisphere = 0 | sun = 0 | shadow stand-ins hidden |
|---|---|---|---|---|
| inside (walkthrough), day | 100.2 | 0 | 102.2 | 167.9 |
| inside (walkthrough), night | 45.2 | 0 | 45.2 | 62.2 |
| orbit, day | 103.9 | 0 | 103.9 | 169.3 |
| orbit, night | 46.2 | 0 | 46.2 | 63.3 |

Because of this the floor looks "lit through the ceiling" in every view. At night the fill is
twice the moon (0.16).

**H2 (confirmed).** Fitted door and window GLBs block all sunlight.
- `PlacedItemMesh.tsx:796-800` makes every mesh cast a shadow.
- The seed window GLBs (`window-single`, `-double`, `-grid`) have a `Frame` mesh that is a solid
  24-vertex box covering the whole opening, with the glass panes (alphaMode BLEND, opacity 0.35)
  inside it.

Floor patch behind the window (0–255):

| case | sun on | sun off |
|---|---|---|
| procedural window | 166 | 105 |
| fitted product, as is | 105 | 105 |
| fitted product, glass `castShadow` off | 105 | 105 |
| fitted product, all meshes `castShadow` off | 166 | 105 |

The solid frame box also hides the glass visually (`h2-product-asIs.png`).

**H3 (confirmed).** No ceiling slab is drawn over the room.
- `ceilingTop` is a shadow stand-in only (`RoomShell.tsx:1358`). Its visible mesh was removed in
  bfe668ad, and the comment at `extrude.ts:154-163` is stale.
- In orbit only the roof bands of walls that have not faded remain, together with the convex
  corner pieces. One band floats over the bay (`h3-bay-orbit-high.png`).
- The ceiling plane sits at `h` and the bands span `h`..`h+0.1`. Seen from the side just below
  `h`, that offset reads as a 10 cm step (`h3-*-orbit-side-below-h.png`).
- Dollhouse removes every roof piece (52-C).
- Reflex corners are **not** a gap source: the bands meet at the mitre point.

**Refuted:**
- Light camera frustum or far plane.
- Bias.
- The ceiling missing from the shadow pass (the stand-ins work).
- Layer filtering.

## Part A: fill light that respects the shell

**Goal:** a room with no openings stays dark from the sun and moon. Light comes in only where the
sun or moon can reach through glass or an opening.

1. **Base light.** Replace the `hemisphereLight` with a low, neutral, non-directional base:
   - `ambientLight` (or a hemisphere with equal sky and ground colour, so nothing reads as "from
     above").
   - Constants live in `packages/scene-engine/src/lighting.ts`: `INTERIOR_BASE_DAY` ≈ 0.12 and
     `INTERIOR_BASE_NIGHT` ≈ 0.03 (tune with the probe).
   - Target for a sealed room, inside view, lamps off: daytime floor below 35/255 (now 100) and
     night below 15 (now 45). Placed products must stay readable: no pure black.
2. **Window fill.** Add a new pure function in scene-engine, `windowFillLights(room, scene,
   exterior, opts)`, that returns one description per light-admitting opening:
   - Which openings count: a WINDOW (procedural or fitted product), a door with glazing, or an
     open doorway or passage without a leaf.
   - Each description holds the inside-face centre and a size equal to the opening. It points
     inward along `inwardNormal`.
   - Intensity is `k × exterior intensity × facing`, where `facing = clamp(dot(sunDirXZ,
     -inwardNormal), 0.25, 1)`. Sky light is still present on the shaded side.
   - Colour follows the exterior light colour.
   - Cap the count at `maxWindowFills` (desktop 8, touch 4), largest area × facing first. Skip
     when the exterior intensity is 0.
3. **Rendering.** `Lights.tsx` renders the fills as `RectAreaLight`s, calling
   `RectAreaLightUniformsLib.init()` once (three/examples).
   - RectAreaLight casts no shadows and only lights Standard/Physical materials. That is
     acceptable: the shell and products are Standard.
   - The light sits 2 cm inside the inner wall face so it does not light the wall it is on.
4. **Unchanged:** the sun/moon DirectionalLight, the stand-ins, and interior fixture lights.
   Interior lamps are out of scope.
5. **Day/night presets** keep their meaning. Night means a dim moon plus a very dim base and dim
   window fill.

## Part B: glass in fitted door and window products

1. **No shadows from glass.** In `Model` (`PlacedItemMesh.tsx`), meshes that count as glass do not
   cast shadows. Add a pure helper `isGlassMaterial(material, meshName)` (web, unit-tested). It
   returns true when any of these holds:
   - `transmission > 0`;
   - `transparent && opacity < 0.9`;
   - the material or mesh name matches `/glass|glazing|pane|cam/i`.
2. **The solid Frame box.**
   - The fitted opening product's own shadow comes from its GLB meshes only for parts **outside**
     the opening's clear rectangle.
   - Concretely: for fitted opening products (the `RoomShell` fitted-opening `Model` path) set
     `castShadow = false` on all GLB meshes.
   - The shadow comes instead from the procedural frame stand-in: the same frame-ring caster
     `OpeningMesh` already produces for a procedural window of that size (`castShadow` on the
     frame, not on the pane).
   - This makes a fitted window behave exactly like a procedural one for sunlight. It also fixes
     the faded-wall case, because the stand-in sits in the wall-independent `ShadowCaster` set
     (`RoomShell.tsx:1353-1420`).
   - Door leaves without glazing still block: a door product gets a full-leaf stand-in when it
     has no glass meshes.
3. **Visual.** If the Frame box hides the glass, that is an asset issue. Record it in the report
   and do not change GLBs in this task.

## Part C: ceiling slab rim, continuous (owner choice 2026-11-02)

**Owner decision:** a continuous rim in both 3D and dollhouse, like the floor slab's edge.
- 10 cm thick, the same height everywhere (`h`..`h+0.1`), around the whole room including bays
  and L shapes.
- Outer faces in the wall body colour.
- The top over the room stays cut away, so the interior stays visible.
- The no-step rule: when the camera is above `h`, nothing at `h` may read as a lower ledge.

1. The roof bands, corner roofs and their outer side faces form the rim. They **no longer fade
   with their wall**: each wall's `roofSectionBase`/alpha handling for roof pieces goes. A 10 cm
   rim does not block the view the way a wall does.
2. Dollhouse shows the rim too. This deliberately revises 52-C (z8tj1hgkua: "no pale,
   half-transparent roof in dollhouse"): the rim is opaque, never semi-transparent, and there is
   still no roof top over the room.
3. **The step.**
   - When the camera is above `h`, the ceiling plane at `h` is hidden. That is already true;
     confirm it with the fade threshold.
   - The rim's inner cut face (`sideStrip(w.start, w.end, h, roofY, inwardNormal)`) is drawn in
     the ceiling colour, so from inside or from just below `h` the rim reads as the slab's
     thickness and not as a step.
   - Below `h`, from inside, the ceiling plane at `h` meets the rim's inner face flush.
   - Verify with side views just below and just above `h`.
4. Reflex corners need no new geometry, since the evidence shows the bands meet. Add an
   `extrude.test.ts` case asserting that rim pieces cover the outer ring of a bay polygon with no
   gap. One check: the area of the ring union equals the outer polygon minus the room polygon.
5. Fix the stale doc comment in `extrude.ts:154-163`.
6. Keep working: dropped ceiling (`ceilingAreas`), `ceilingFrame`, recessed spots in the slab
   (54-B), and ceiling-fixed items fading (54-E).

## Part D: korniş (ceiling) and rail (wall, adjustable) (owner 2026-11-02)

**Today:** one wall-mounted "Korniş" per window, fixed height (window head + 15 cm). Curtains hang
only from it (54-C).

1. **Schema** (`packages/scene-schema` `CurtainRailSchema`). Additive optional
   `mount: z.enum(['CEILING', 'WALL']).optional()`; absent means `WALL`, so existing documents read
   as rails.
   - `height` stays required for WALL.
   - For CEILING the effective height is always `ceilingHeight − rod drop` (rod drop ≈ 4 cm, a
     constant). It follows ceiling height changes. The stored height is ignored and written as
     that value.
   - API validation picks it up through the shared schema. Check the API DTO, if one exists.
2. **Engine** (`curtainRails.ts`):
   - `railForWindow(..., mount)`: WALL keeps today's default height; CEILING uses the ceiling
     rule.
   - Add `railHeight(rail, ceilingHeight)`. `curtainOnRail`, `railAt` users, `mountRules`
     `pinnedHeight` and `validation.ts:537` use the effective height.
   - Clamp WALL height to `[opening head, ceilingHeight − CEILING_CLEARANCE]`, with a minimum of
     0.5 m when no opening is used.
3. **Editor window card** (StyleSheets / opening card):
   - Two buttons: "Tavan kornişi ekle" (CEILING) and "Rail ekle" (WALL). A window can have one of
     either type.
   - A rail shows "Rail yüksekliği (cm)" plus the existing length field. A CEILING korniş shows
     only its length.
   - Add tr and en i18n keys. Rename the existing "Korniş" wording: CEILING = "Korniş (tavan)",
     WALL = "Rail".
4. **Rendering** (`RoomShell.tsx`):
   - A CEILING korniş is a ceiling track: a thin box flush under the ceiling with small ceiling
     brackets, at the rail standoff from the wall. It fades with the ceiling.
   - A WALL rail keeps the rod and wall brackets at its height.
5. **Curtains attach only to a korniş or a rail.**
   - Placement, drag-snap, validation and server validation all reject anything else. Error key
     `CURTAIN_NOT_ON_RAIL`, with the text updated to name both.
   - Changing a rail's height or switching the mount moves its curtains: they keep the rod at the
     top, and their height is clamped so the bottom stays ≥ 0.
   - Deleting a rail or korniş with curtains on it removes those curtains or blocks the delete,
     whichever 54-C does today. Keep it consistent.
6. **Tests:**
   - Unit (curtainRails, validation, schema).
   - e2e (extend `curtain.spec.ts`):
     - no curtain on a window without a rail;
     - a curtain on a ceiling korniş hangs from the ceiling;
     - changing a rail's height moves its curtain;
     - save and reload keep all of this.

## Tests and evidence (all parts)

**Unit:**
- `lighting.test.ts`: `windowFillLights` (count cap, facing, zero at intensity 0, door with and
  without glass, open passage).
- `isGlassMaterial`.
- `extrude.test.ts`: rim ring coverage.
- `curtainRails.test.ts` and `validation.test.ts`: D.

**e2e** (`editor-visible-bugs.spec.ts`; update its sealed-room test, which assumed the old fill):
- A sealed room from inside, lamps off: daytime floor < 35, night < 15.
- A window room: the floor patch behind the window is lit by at least 40 over a solid-wall patch.
- A fitted window product: the same patch is lit, matching the procedural window within ±15.
- Ceiling: in orbit and dollhouse the rim is visible over every wall, including faded walls and
  the bay. No `shell-roof-*` mesh is hidden while the camera is above `h`.
- Update `lighting.spec.ts` / `render.spec.ts` expectations that depend on the hemisphere.

**Screenshots** go to `docs/tasks/57-evidence/after/` and must match the `before/` set:
- a room seen from inside, day and night, sealed and with a window;
- the fitted window;
- the bay and L ceiling from the side;
- the korniş, the rail and a curtain.

**Checks:** `pnpm lint`, `pnpm typecheck`, unit tests, and the touched Playwright suites with
`--workers=1`. Known baseline failures: `walkthrough:80` and `walkthrough:131`.

## Out of scope

- Interior lamp behaviour.
- GLB asset changes.
- Global illumination or bounce beyond the window fill.
- Mobile app.

## Architect review: resolutions (2026-11-02, these override the sections above)

Owner decision: **the same low base light in every camera mode (realistic)**. A sealed room is dark
in orbit, dollhouse and top views too. There is no per-mode boost. The e2e asserts the orbit view
as well.

### A: lighting

- **A2 inputs.** `windowFillLights` stays pure. Each opening type is handled as follows:

  | opening | gets a fill |
  |---|---|
  | WINDOW (procedural or product) | always |
  | OPENING | always |
  | procedural DOOR | only when `style === 'GLAZED'` |
  | product DOOR | when the web passes `glazedOpeningIds` (collected from `Model` through an `onGlass` callback, like `onGlowModel`) |
  | door that is open (`openDoors[id]`) | yes |

  Only `room.openings` count, never `structureOpenings`. When a window is covered by a curtain
  hanging over it (`railAt` and the curtain span), its fill is scaled by ×0.35.
- **Sky-side colour.** Fills on the sky side use a neutral sky tint, not the sun colour.
- **Facing.** Use the normalised XZ sun direction. When the sun is near the zenith, use the floor
  value 0.25.
- **A3 rendering.**
  - Call `RectAreaLightUniformsLib.init()` once at module scope in `Lights.tsx`
    (`three/examples/jsm/lights/RectAreaLightUniformsLib.js`).
  - Use **fixed slots**: always mount `maxWindowFills` lights (desktop 6, touch 2). Unused slots
    stay at intensity 0 so shaders never recompile.
  - Place each light at the inner face + 2 cm. A RectAreaLight emits on one side only.
- **Accepted limits** (record them in the report):
  - The fill lights the back faces of structures and interior walls.
  - Products with Basic, Lambert or unlit materials do not respond to it.
  - The editor renders a single room, so light cannot leak into another room.
- **Out of scope:** `recessHarness.ts` keeps its own HemisphereLight. Do not edit it.

### B: fitted openings

- `Model` gets a `castShadows?: boolean` prop (default true), applied inside its clone memo.
  `OpeningProduct` (RoomShell.tsx ~201) passes `false`.
- Add a new pure engine helper, `openingFrameCaster(opening, wall)`. It returns MeshData for the
  frame ring in world space and is rendered as a `ShadowCaster` in the wall-independent group
  (RoomShell.tsx ~1353).
  - A door product with no glass gets a full-leaf caster. While the door is open, the caster is
    dropped.
  - These casters work only in the exterior shadow pass, so lamp shadows from window frames are
    lost. This is accepted.

### C: ceiling rim

- Move the roof band, band side and corner-roof meshes out of the wall and corner fade groups
  into a non-fading `<group name="shell-rim">`.
  - Delete `roofSectionBase` and the `cameraMode !== 'DOLLHOUSE'` filters.
  - Rim materials are opaque.
  - Check the z-sorting against the 0.85-opacity walls in dollhouse.
- **The step.** The inner face is already drawn in the ceiling colour, so the earlier fix was a
  no-op. The real cause to fix: the hysteresis in `surfaceVisible` keeps the ceiling plane at `h`
  visible just above `h`.
  - The ceiling plane, dropped areas and `ceilingFrame` are hidden whenever the camera is above
    `h`, with no hysteresis on that side.
  - Prove it with an e2e assertion at `h+0.05`, with before and after side shots.
  - If the step is still visible, investigate further and report.
- **C4 unit test.** Add L and bay fixtures, compare areas with a tolerance, and check that every
  rim piece's y range is exactly `[h, h+0.1]`.

### D: korniş and rail

- **Local ceiling height.** For a CEILING korniş the effective height is the minimum local ceiling
  along its span, minus `ROD_DROP` (0.04 m).
  - The local ceiling is the elevation from `ceilingFrame` and `ceilingAreas`, sampled at the
    rail's ends, its midpoint and every crossed area edge. Reuse or add a
    `ceilingElevationAt`-style helper.
  - `railHeight(rail, room)` also clamps a WALL rail at read time:
    `min(localCeiling − clearance, max(head, h))`. The ceiling wins.
  - The opening "head" counts only when a WINDOW overlaps the rail; otherwise the minimum is 0.5.
- **One rail per window.**
  - The card offers "Korniş ekle (tavan)" and "Rail ekle (duvar)". Once one exists, a mount
    toggle switches it in place.
  - `addCurtainRail` refuses a second rail over the same window.
- **Delete.** Removing a rail also removes its curtains in the same history step (undo restores
  both). Show a confirmation when there are curtains on it. Validation BLOCK at
  `validation.ts:537` already exists.
- **Stored height.** CEILING keeps writing the effective height to `height`, so an old bundle
  (which strips `mount`) still gets a WALL rail at the right height.
  - No server DTO change: `designs.service.ts` validates with the shared schema and
    `validateScene`.
- **Rail height normalisation and curtain re-hanging** run in the editor's load and attach path,
  next to `pinFixedItems` (editor.store.ts ~1536, ~2925), and on every mount or height change.
  - Curtain y = `max(0, rod − product height)`; products are never scaled.
  - Align the ±0.3 m tolerance in `hangCurtains` with the exact span used by `railAt`.

### Probe

`apps/web/e2e/_evidence-57.spec.ts` is committed as `e2e/evidence-57.spec.ts`. It is the
before/after evidence generator, writes into `docs/tasks/57-evidence/<label>/`, and is skipped
unless `EVIDENCE_57=1`.

## Implementation notes A+B (2026-11-02, as built; these override the sections above)

### Final constants (`packages/scene-engine/src/lighting.ts`, `openingCasters.ts`)

| constant | value |
|---|---|
| `INTERIOR_BASE_DAY` / `INTERIOR_BASE_NIGHT` (ambient, `#ffffff`, every camera mode) | 0.15 / 0.07 |
| `WINDOW_FILL_GAIN` (× exterior intensity × facing) | 3 |
| `WINDOW_FILL_MIN_FACING` (shaded side, sun near zenith) | 0.25 |
| `WINDOW_FILL_CURTAIN_FACTOR` | 0.35 |
| `WINDOW_FILL_INSET` | 0.02 m |
| `SKY_FILL_COLOR` (fill on the side away from the sun) | `#e6edf5` |
| `GLAZED_DOOR_MIN_FILL` (floor of a shut glazed door product's fill share) | 0.15 |
| `maxWindowFills` (most fills lit at once) | desktop 4, touch 2 |
| `WINDOW_FILL_BUCKETS` (slots mounted) | 0, 2, 4 |
| `OPENING_FRAME_WIDTH` (fitted-product frame caster, = `OpeningMesh` `F`) | 0.06 m |

### Fill slots: buckets instead of fixed slots

The fixed six RectAreaLights cost every lit fragment even in a sealed room. `Lights` now mounts
`windowFillSlots(needed, max)` = the fills needed (capped at `maxWindowFills`) rounded up to a
bucket of 0, 2 or 4; unused slots in the bucket sit at intensity 0. The light count is part of the
material shader key, so shaders recompile only when a room crosses a bucket (e2e: a second window
in the same bucket leaves `renderer.info.programs.length` unchanged). A sealed room mounts none.

Frame cost, walkthrough in the 8×6 evidence room, 60 synchronous renders + 1×1 readPixels each
(headless Chromium software GL, so only the ratio matters; probe `evidence-57` H5):

| room | before (6 fixed slots) | after (buckets) |
|---|---|---|
| sealed | 79–83 ms/frame (6 lights) | 43–46 ms/frame (0 lights) |
| one window | 74–85 ms/frame (6 lights) | 50–53 ms/frame (2 lights) |

### Fitted door/window products (B)

- `Model`'s `onGlass` reports the union x/y bounds of the loaded model's glass meshes
  (`isGlassMaterial`: transmission, see-through transparency, or a glass name). `OpeningProduct`
  converts them to the opening's local frame (x along the wall, y up, both from its centre, door
  shut) and registers them in `glazedOpenings.ts`. Each report is registered separately and removed
  only by its own unregister (one instance unmounting cannot delete another's entry); the store is
  cleared when another design loads, and models re-report for the new design.
- `fittedOpeningIds(room, scene, products, draftId)` (`editor/openings.ts`) is the single list of
  openings drawing a fitted model, used by RoomShell (sun caster) and Lights (fill). Both further
  keep only openings whose model has loaded: a product still loading, or whose GLB failed, falls
  back to the procedural finish style for both the caster (the procedural frame casts its own
  shadow) and the fill (`style === 'GLAZED'` for a door).
- Sun caster (`openingFrameCaster`): a window keeps the frame ring. A shut fitted door casts its
  full leaf, with a rectangular hole at its glass bounds when the model has glass. An open fitted
  door casts only the frame ring.
- Fill: a shut glazed door product's fill is scaled by glass area / opening area (min 0.15);
  an open door gets the full fill. Seed "Camlı İç Kapı" (0.44 × 0.7 pane in 0.8 × 2): fill ratio
  shut/open 0.19; floor patch behind it shut 102 vs open 189 vs unlit wall 27 (0–255).
- Glass names are split into words first (camelCase, digits, `_`/`-`/space; Turkish ı/İ fold to i):
  "WindowPane", "DoorCam", "KapıCamı" count, "Panel", "Camera", "Campaign" do not. A glass word
  followed by a frame word ("Cam_Frame", "GlassFrame", "CamCerceve") is not glass: the rule errs
  toward opaque, since a false glass lets a whole door's worth of sun in while a missed pane only
  keeps the door darker.

### Measured (after A+B, `docs/tasks/57-evidence/after-AB/`, e2e `editor-visible-bugs`)

- Sealed 8×6 room floor, lamps off: orbit/walk by day 24 / 24 (target < 35), by night 9 / 9
  (target < 15) in the e2e; the evidence probe H1 (walkthrough hint not dismissed) reads day
  orbit 24, above 25, walk 30, night 9–10.
- Window patch vs beside it (sun 45°, from above): 185 vs 76. Fitted window product vs procedural:
  169 vs 169.

### Accepted limitations

- The fill lights the back faces of structures and interior walls (RectAreaLights cast no shadow).
- Products with Basic, Lambert or unlit materials do not respond to the fill.
- Fitted-opening casters work only in the exterior (sun/moon) shadow pass, so lamp shadows from
  window frames are lost.
- An open fitted door's swung leaf casts no sun shadow (only the frame ring does).
- The curtain factor (0.35) is the same for blackout and sheer curtains.
- Asset issue, handed to the catalog window: seed window/door GLBs carry a solid Frame/Housing box
  over the whole opening that hides the glass visually (the sun stand-ins above work around it for
  light, not for the look).

## Implementation notes C (2026-11-02, as built; these override the sections above)

### Rim

- `RoomShell` draws the rim in its own `<group name="shell-rim">`, outside every wall and corner
  fade group: per wall the band (`shell-roof-band`: top + face toward the room in the ceiling
  colour; outer edge + both end faces in the wall body colour) and per convex corner the square
  (`shell-roof-corner`: top in the ceiling colour, two outer edges in each wall's colour).
- Materials are opaque (`transparent` off, opacity 1), in every camera mode (orbit, dollhouse, top,
  walkthrough). `roofSectionBase` and the `cameraMode !== 'DOLLHOUSE'` filters are gone; the corner
  groups keep only the wall-body wedges, the floor slab and the baseboard posts.
- Dollhouse sorting: the opaque rim renders in the opaque pass and writes depth, so the 0.85-opacity
  walls (transparent pass) depth-test against it; the rim never blends with a wall. Checked in
  `after-C/h3-*-dollhouse-default.png`.
- Geometry is unchanged (`extrudeRoom` already produced a gap-free ring); only the stale doc comments
  in `extrude.ts` were rewritten. Shadow stand-ins are unchanged.

### The step: actual cause

The inner face was already ceiling-coloured. The step came from two things:
1. The bands faded with their walls, so in a side view part of the perimeter had a 10 cm band and
   part had none (and one band floated over the bay in `before/h3-bay-orbit-high.png`).
2. `surfaceVisible(cam.y, h, 'below', previous)` kept the ceiling plane at `h` shown up to
   `h + 0.05` (hysteresis), and its damped fade-out kept it a few frames longer. From just above `h`
   that plane read as a floor 10 cm under the rim top.

Fix: the rim never fades (1), and the new `ceilingVisible(cameraY, h, previous)`
(`scene-engine/visibility.ts`) hides the ceiling as soon as `cameraY > h`; hysteresis only remains on
the way back in (shown again below `h − 0.05`). On hide `RoomShell` sets the ceiling alpha to 0 at
once (no damped fade-out); fade-in stays damped. The ceiling plane, dropped areas and `ceilingFrame`
share that alpha; ceiling-fixed items (54-E) follow it through `shellFade.ceiling` and go to their
ghost (0.3) at once. `shellFade.ts` is unchanged.

### Tests and evidence

- `extrude.test.ts`: bay, L (8×6) and small L: the rim tops' area equals outer polygon − room
  (|Δ| < 1e-4 m²), every top triangle lies outside the room and inside the outer polygon, and every
  band/corner piece spans exactly `[h, h + 0.1]`.
- `visibility.test.ts`: `ceilingVisible` (hidden above `h` whatever the previous state, hysteresis
  only below).
- e2e `editor-visible-bugs` "57-C": bay room, orbit and dollhouse, three views above `h` (just above
  from beyond the bay, high over the bay, from the west): all 34 `shell-roof-*` meshes shown and
  opaque, at least one wall faded, ceiling plane hidden; then camera at `h − 0.1` (ceiling shown) →
  `h + 0.05`, 100 ms later the ceiling plane is hidden. Replaces the old "dollhouse removes roof
  meshes" test (the shadow-caster double-sided check is kept). Review fix: the ceiling meshes are
  named (`shell-ceiling`, `shell-ceiling-dropped-top/riser`, `shell-ceiling-frame-top/riser`) and the
  test asserts on those names; the bay room also gets a `ceilingAreas` entry and a `ceilingFrame`, so
  plane, dropped area and frame are all checked hidden above `h` (incl. the `h + 0.05` step) and
  shown again from inside (walkthrough).
- e2e "sealed room stays dark": in the default orbit view the rim over the near (faded) walls
  crosses floor sample points on screen and read as 54 (light rim) instead of floor. The test now
  hides the camera-only `shell-rim` group while sampling the orbit view (shadow stand-ins stay):
  orbit 24 / 9, walk 24 / 9 (day / night), as after A+B.
- Evidence: `docs/tasks/57-evidence/after-C/` (bay and L: orbit-high, orbit-side-below-h,
  orbit-side-above-h, dollhouse-default, plus JSON inventories).

### Known behaviour and out-of-scope notes (review)

- Rim colour: the rim top and its room-facing face use `ceilingColorOf` (`surfaceProducts.ts`), the
  colour the ceiling plane resolves to: a vendor ceiling paint's `paintHex`, else the resolved
  ceiling key's library colour (unit-tested), so the rim matches the plane.
- The rim stays visible over faded walls: the owner chose a continuous rim. The reviewer's
  screenshot noted the opaque rim crossing over the faded near walls in orbit; this is accepted.
- Ceiling-fixed items (54-E) now pop to their 0.3 ghost instantly when the camera rises above `h`
  (they follow the ceiling alpha, which now drops to 0 at once); fade-in stays damped.
- In TOP_DOWN the north rim edges read dark (pre-existing lighting of the outer faces, not new
  with 57-C).
- `apps/web/e2e/placement-and-view.spec.ts` has 6 stale failures unrelated to 57: `addItem` now
  returns a `PlacementResult` `{ ok, value }`; the 54-B recess field and the 54-D item-measurement
  test id are absent; the "Dekorasyon" menu item was removed by the catalog-v2 nav. Out of scope;
  to be filed separately.

## Implementation notes D (2026-11-02, as built; these override the sections above)

### Model and engine

- Schema: `CurtainRailSchema.mount?: 'CEILING' | 'WALL'` (`CurtainRailMountSchema`), additive;
  absent = WALL, so every 54-C design reads as a wall rail. No API DTO change (shared schema +
  `validateScene`).
- `curtainRails.ts`: `ROD_DROP = 0.04`, `RAIL_CEILING_CLEARANCE = 0.05` (was the private
  `CEILING_CLEARANCE`), `RAIL_MIN_HEIGHT = 0.5`; `railMount`, `railLocalCeiling(rail, room)`,
  `railHeight(rail, room)`, `railOverWindow(rails, opening)`, `normaliseCurtainRails(room, scene)`.
  `railForWindow(opening, wall, room, id, mount = 'WALL')` now takes the room (the local ceiling
  rule needs it). `curtainOnRail(..., rod = rail.height)` takes the effective rod height.
- Local ceiling: sampled on the rod line (the rail standoff in front of the wall) at the ends, the
  midpoint and 0.1 mm either side of every crossed `ceilingAreas` edge and ceiling-frame open-polygon
  edge. The elevation is piecewise constant between those edges, so this is the exact minimum.
- `railHeight`: CEILING = local ceiling − ROD_DROP; WALL = `min(localCeiling − 0.05, max(head, h))`
  where head is the highest overlapping WINDOW's `sill + height`, else 0.5 m.
- `pinFixedItems` first runs `normaliseCurtainRails` (writes `railHeight` back to `height`), then
  re-pins curtains on the rod via `pinnedHeight`, which now uses `railHeight`. So load, attach
  (`setRoom`: ceiling height, ceiling areas, ceiling frame, openings) and undo/redo history all
  carry korniş and curtains. Curtain y = `max(0, rod − product height)`; products never scale.
- Found while taking the evidence (a 54-C bug): a curtain hung on its rod line (the 22 cm standoff)
  raised `WALL_ITEM_DETACHED` ("0.16 m from its wall"), and `repairDetachedWallItems` (load) /
  `reprojectWallItems` (room edit) pulled it flush, through the window. Now validation accepts a
  curtain on a rail up to `CURTAIN_RAIL_STANDOFF + tolerance` from its wall, and the editor's load
  and `setRoom` paths run `hangCurtains` after `pinFixedItems`, putting curtains back on the rod.
- Validation: the CURTAIN_NOT_ON_RAIL BLOCK also fires for a curtain-category item with any anchor
  other than WALL (floor, ceiling, surface). Message names both ("ceiling korniş or a wall rail").

### Editor

- Store: `addCurtainRail(openingId, mount)` returns false and changes nothing when the window
  already has a rail (`railOverWindow`); `setCurtainRailMount` (in place, same id; a korniş turned
  rail keeps its height clamped under the ceiling); `setCurtainRailHeight` (WALL only, clamped by
  `railHeight`, mm-rounded); `removeCurtainRail` removes the curtains on it (`curtainsOnRail`) in
  the same commit and clears the selection if it was one of them; undo restores both.
- `hangCurtains` uses `railAt` (the exact span validation uses) instead of ±0.3 m; with the scene
  before the edit, a curtain that was on a rail follows it by id (a shortened rail keeps its curtain).
- Curtains attach only to a rail everywhere: `addItem` (hangs on the rail nearest the drop point,
  else the first rail with no curtain, else refuses with `editor.curtainRail.needRail`; a non-WALL
  curtain product: `editor.curtainRail.only`), `addBundle` (curtain members likewise, all or
  nothing), `replaceItem` (into a curtain only where a rail is), `setItemAnchor` (a curtain never
  leaves the wall), drag (`moveItem` snaps to the nearest rail on the wall; a curtain on a rail
  is not moved to a wall with none). There is no duplicate/paste in the editor.
- Window card (`StyleSheets.tsx` `CurtainRailControls`): "Korniş ekle (tavan)" / "Rail ekle
  (duvar)"; with one: a mount chip toggle, length (both), "Rail yüksekliği (cm)" (WALL only), and
  "Kornişi kaldır" / "Raili kaldır". With curtains on it the remove asks inline in the card (the
  ReviewsSection pattern: text + Kaldır / Vazgeç), no browser dialog.
- Rendering: wall rails stay in the wall fade group (rod, finials, and now two wall brackets) at
  `railHeight`. `three/CeilingKornis.tsx` draws a ceiling korniş as a 26 mm track under 8 mm ceiling
  brackets (~1 m apart, both ends) with its top at the local ceiling, fading like a 54-E ceiling
  item (`itemFadeAlpha({anchor:'CEILING'})`, ghost 0.3). Both groups keep the name
  `curtain-rail-<id>`.
- i18n tr/en: `editor.curtainRail.*` (addCeiling, addWall, mount, mountCeiling, mountWall,
  lengthCeiling, lengthWall, height, removeCeiling, removeWall, confirmRemove_one/_other, confirm,
  needRail, only), `CURTAIN_NOT_ON_RAIL` text names both.

### Known limitations

- A korniş over a span whose ceiling steps (part under a dropped area) is drawn straight at the
  lowest ceiling: under the higher part there is a gap above the track. Splitting is out of scope.
- Rails only on the room's outer walls (as 54-C); a window in an interior wall gets no card.
- The API keeps the previously loaded package build until `nest --watch` restarts; after
  rebuilding scene-schema/scene-engine the API source had to be touched once to reload (before that
  it silently stripped `mount`).

### Tests and evidence

- Unit: scene-schema `scene.test.ts` (back-compat, mount values); scene-engine
  `curtainRails.test.ts` (korniş height, wall clamp incl. ceiling wins, local ceiling under
  `ceilingAreas` incl. a narrow area between samples and `ceilingFrame`, `railOverWindow`,
  normalise + pin + ceiling change, non-WALL curtain BLOCK); web `editor.store.test.ts` (add/one per
  window, refuse without a rail, floor curtain/anchor switch refused, mount toggle + undo, height
  clamp + undo, korniş ignores height, remove with curtains + undo, dropped ceiling area re-hang).
- e2e `curtain.spec.ts`: API floor-curtain BLOCK, no curtain without a rail, korniş hangs from the
  ceiling (track top measured in the scene) + save/reload, rail height moves the curtain + clamps
  + mount toggle + save/reload, remove with confirmation + undo. `placement-and-view.spec.ts` label
  updated ("Rail ekle (duvar)").
- Evidence: `evidence-57.spec.ts` H6 → `docs/tasks/57-evidence/after-D/`.

## Review of D (2026-11-02; two reviews, no blockers; orchestrator decisions, as built)

1. **Replace into a curtain** (`replaceItem`, so also `swapFamilyMember`'s replace path): the new
   curtain hangs on the rail's rod via `curtainOnRail(..., railHeight(rail, room), width)` (rail
   standoff, top at the rod), not at `wallMountPoint`. A family swap that remounts into a curtain
   (`remountForSwap`) hangs it on the nearest rail too, or is refused (`needRail` / `only`).
2. **Legacy non-WALL curtains** (old designs with a FLOOR perde): an item unchanged since the stored
   design (same id, product, anchor via `previousAnchors`, as C1's `ANCHOR_NO_LONGER_ALLOWED`) gets
   `CURTAIN_NOT_ON_RAIL` as a **WARNING** with `details.reason = 'legacy-anchor'` (UI text
   `editor.issues.CURTAIN_LEGACY_ANCHOR`: move it onto a korniş/rail or delete it); a new or changed
   non-WALL curtain stays **BLOCK**. In the editor `setItemAnchor(curtain, 'WALL')` succeeds when a
   rail exists (hung on the nearest one); without one it raises `needRail`, any other anchor `only`.
3. **Rail height**: `setCurtainRailHeight` rounds the input to whole cm first, then clamps
   (`railHeight`) and stores the clamped value as is, so `normaliseCurtainRails` never rewrites it.
   The cm fields show the stored value to the mm (`railCm`, e.g. 232.5), so field and store agree.
4. **`RailCmField`** (`sheets/RailCmField.tsx`, length and height): Enter/blur commit only the
   current draft (held in a ref, cleared on commit); Escape restores the stored value and blurs
   without committing; a stale draft can't be committed by a later, unrelated click.
5. **Whole curtain on its rail**: `curtainCentreOnRail` keeps the centre in
   [offset + w/2, offset + length − w/2], or the rail's middle when the rail is shorter than the
   curtain; `curtainOnRail` takes the width, used by drop, move, replace, bundle, `hangCurtains`
   (rail edits, load, room changes) and `setItemAnchor`.
6. **Bundles**: several curtain members share the chosen rail, each centred in its own equal share
   of it (then clamped), so they no longer stack.
7. Nits: a curtain dragged to a wall without a rail raises `needRail` (at the drop mid-drag, after
   the commit otherwise); `CeilingKornis` memoises its layout; brackets cast shadows like the track.
8. **Adjacent windows**: `railForWindow(..., others)` trims the overhang short of a neighbouring
   rail on the same wall (windows < 30 cm apart); `addCurtainRail` still refuses if the trimmed rail
   would overlap one (`railsOverlap`).
9. Phone: the remove confirmation keeps "Kaldır" and "Vazgeç" on one line at Pixel 7 width (the
   text takes its own line; the two buttons sit in a no-wrap group); asserted in `curtain.spec.ts`.

Owner notes and known data:

- Curtain products are never scaled: a 2.3 m curtain under a 2.7 m ceiling korniş (rod 2.66 m)
  hangs ~36 cm above the floor. Expected by design; longer or made-to-measure curtains are a
  catalogue question.
- `openings.spec.ts:129` fails in this env because the seeded bed asset has no `heightMap`
  (pre-existing environment data, not this branch).
- Before deploying, check live designs for non-WALL `perde` items: they load and save (WARNING),
  but the user has to move them onto a korniş/rail or delete them.

Tests added: scene-engine `curtainRails.test.ts` (legacy WARNING vs new/changed BLOCK, whole
curtain on rail incl. short rail, adjacent-window trim + `railsOverlap`); web `editor.store.test.ts`
(replace onto the rod, legacy floor curtain → wall on a rail / refused without, whole-cm then clamp
+ normalisation keeps it, bundle spread, adjacent trim, `needRail` notice on move; the 54-C drag
test now expects the clamped centre 2.05), `sheets/RailCmField.test.tsx` (Enter, blur, Escape,
no stale commit, exact display); e2e `curtain.spec.ts` (Escape in the height field, one-line
confirm buttons, desktop + mobile).

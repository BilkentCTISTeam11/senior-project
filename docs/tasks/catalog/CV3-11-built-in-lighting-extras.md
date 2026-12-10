# CV3-11 — Built-in lighting extras (kartonpiyer LED, gölge boşluğu, lineer slot, duvar yıkayıcı, niş ekleri, basamak ışığı)

Status: spec rev 1 (2026-12-09), no code. ClickUp: z8tj1hu16u (owner Dilara), the items left after CV3-10.
Base: the CV3-10 branch (`feature/cv3-09m`, 10-0..10-5 as built). Language: English; user-facing copy Turkish. Ulaş merges and deploys.
Photo references in the ticket are design references only: no copying of a product, profile drawing or image.

## 1. Goal

Finish the "gizli aydınlatma" family on top of the CV3-10 hidden-LED model (`CV3-10` §4.2: one strip section, one look,
one price constant, one switch), so a designer can light a room the way Turkish fit-out jobs are sold:

1. **Kartonpiyer / asma tavan LED** (ceiling cove LED): a strip on the ledge behind the cove lip, washing the ceiling.
2. **Gölge boşluğu LED** (shadow-gap profile): a recessed line where wall meets ceiling or floor.
3. **Lineer slot ışık** (linear slot light): a flush line cut into the ceiling, straight segments.
4. **Duvar yıkayıcı** (wall washer): a ceiling line close to a wall that washes the wall face down.
5. **Niş ekleri** (niche extras): side strips, shelf under-light and back glow for CV3-10 recesses.
6. **Basamak ışığı** (stair step light): under-nosing strips or wall step lights on a home stair.

### Non-goals

- No real-time light per strip. The 6 interior slots (`INTERIOR_SLOTS`, `scene-engine/src/lighting.ts:173`) stay for fixtures.
- No colour choice: 3000 K only (`BUILT_IN_LED_KELVIN`, `scene-schema/src/designZones.ts:113`; CV3-10 Q4 decided). No RGB, no dimmer.
- No new catalogue products. Catalogue LINEAR / LED_STRIP fixtures (CV2-16a, `lighting.ts:39, 141`) stay as they are; this is the
  built-in (sold by length, part of the fit-out) path. Owner Q3 decides if a slot light should instead become a LINEAR product.
- No cutting of the room shell beyond what the design layer already draws (CV2-16 §0b).
- No driver / transformer / wiring model; price per metre includes them (as CV3-10).
- No light inside storage beyond CV3-09r §6g.

## 2. As-is findings

| Area | What exists | Ref |
|---|---|---|
| Hidden LED model | `ledRuns(zone)` → boxes of section `LED_STRIP {height 0.008, depth 0.016, setback 0.03, inset 0.01}`, `kelvin` | `scene-engine/src/wallTreatments.ts:294-330`; `storage/constants.ts:60` |
| LED price | `LED_STRIP_PER_M_KURUS = 45 000` (alias `STORAGE_LED_PER_M_KURUS`), integer mm × rate; band `WALL_TREATMENT_SPREAD_BP = 2 000` | `runs/storagePrice.ts`; `wallTreatments.ts:15-46, 363-381` |
| LED look | `three/ledLook.ts`: `LED_LOOK`, `createLedMaterial`, `setLedOn`, `builtInLedOn(lighting)`, `ledWashOpacity(preset, mode)`, 1 × 64 wash gradient, `createLedWashMaterial` (additive) | CV3-10 §6 10-2 as built |
| Switch | `lighting.builtInLedOn?: boolean` (absent = on), "Gizli LED" in the lights sheet (`BuiltInLedControls`, `defaultSpotsUi.tsx`), count copy `builtInLedCount_*` | `tr.json:3655-3659` |
| Render view | `userData.ledWash` dropped, `userData.ledDiffuser` → `withGlow` emitter (GLOW_NITS × 3000 K), `report.ledEmitters` | `render/buildRenderScene.ts`, `renderMaterials.ts:224` |
| Cove lip | `FrameStep.thickness` marks the LAST entry of a ceiling-frame profile as a thin slab after a flat ledge of the same drop; `frameSlabOf(frame)` → `{k, thickness}`; rules `CEILING_SLAB_INVALID` (`SLAB_*` reasons), `SLAB_MIN_WALL_GAP 0.1` | `scene-schema/src/index.ts:324-337`; `scene-engine/src/frameProfile.ts:35-40, 89-121`; `ceilingAreas.ts:833` |
| Frame owners | room `ceilingFrame` (room document, `index.ts:490`, `CeilingFrameSchema` is a plain `z.object`, strips unknown keys) and design `CEILING_PRESET.frame` (`index.ts:1067-1075`, `.loose()`); lip editor `editor/sheets/FrameProfileFields.tsx` | |
| Frame rings | `frameProfileGeometry(floorPolygon, frame)` → `rings[k]` (outline inset by the cumulative run) | `frameProfile.ts:303` |
| Recess | `WallRecessSchema {id, from, to, bottom, top, depth, shelves 0–6, led: boolean, backFinish}` `.loose()`; `WALL_TREATMENT_LIMITS` | `index.ts:1117`; `designZones.ts:91-110` |
| Design kinds | `DESIGN_ZONE_KINDS` (8 kinds, unknown fallback), `DESIGN_LIMITS`, container cap 160 | `designZones.ts:8-33` |
| Capabilities | `wall-treatments-v1` ↔ `WALL_TREATMENTS_ENABLED`; one key per flag (test asserts) | `capabilities.ts:38, 59, 117, 137`; `apps/api/src/config/env.schema.ts:148` |
| Stairs | home-level: `StairParamsSchema` (`z.strictObject`, version 1/2/3) in a connection's `params` (≤ 4 kB, `CONNECTION_PARAMS_MAX_BYTES`), validated by the API (`homes/homes.rules.ts:42-51`); no price | `scene-schema/src/home.ts:35-240` |
| Stair geometry | `stairLayout` → `StairLayout {flights, landings, rises, winders, radial}`; `stairMesh`; dollhouse `stairMeshes` | `scene-engine/src/stairs.ts:65-93, 488`; `homeDollhouse.ts:357` |
| Stair in the room editor | `HomeStairsLayer`: read-only, one neutral material, no `userData`, no raycast | `apps/web/src/editor/three/HomeStairsLayer.tsx` |
| Stair editor | `rooms/StairEditorPanel.tsx` (831 lines) with sections `MerdivenSection`, `KorkulukSection` (87 lines), `GozSection`, `SpiralSection`, `YonetmelikSection`; saves via `updateStair` | `rooms/stairEditor/*` |
| Budgets | storage S0/S1/S2 (CV3-09r §5); wall treatments 4 zones = **16 calls, at the cap** | `CV3-09r-storage-realism.md` §5; `CV3-10-validation.md` §3 |

Conclusions: (1) items 1–4 are straight lines of the same strip, differing only in host and wash direction → **one new design
kind `LIGHT_LINE`**, not four; (2) item 5 is a pure extension of `WallRecessSchema`; (3) item 6 lives on the home stair, which is
not in the design JSON → owner Q1 picks home-level vs design-level; (4) the CV3-10 call budget has no room left, so every new
line must batch into **one shared draw** per kind of geometry for the whole room.

## 3. Where each feature belongs

| Feature | Home | Why |
|---|---|---|
| Cove LED | `LIGHT_LINE {type: 'COVE', host: FRAME}` | the lip belongs to a frame (room or preset); the LED is a design choice, must not touch the room document |
| Shadow gap | `LIGHT_LINE {type: 'SHADOW_GAP', host: WALL edge CEILING/FLOOR}` | a span along one wall, like a WALL_ZONE but no lining |
| Slot light | `LIGHT_LINE {type: 'SLOT', host: CEILING segment}` | a straight cut in a ceiling plane |
| Wall washer | `LIGHT_LINE {type: 'WASHER', host: WALL edge CEILING, offset}` | a ceiling line parallel to a wall, washing that wall |
| Niche extras | `WallRecessSchema.ledSides / ledShelves / backGlow` | belongs to the recess, priced with it |
| Step light | recommended: design kind `STAIR_LIGHT` keyed by stair `connectionId` (Q1) | pricing and "Gizli LED" are per design; `StairParams` is strict and home-wide |

## 4. Design per feature

### 4.1 Shared: `LIGHT_LINE`

- One kind, four `type`s. Engine function `lightLineRuns(zone, ctx)` returns the same `LedRun` shape as `ledRuns` (box in the
  host frame, `kelvin`, metres), plus a `wash` descriptor `{plane: WALL|CEILING|FLOOR, dir, height}` and an optional
  **profile body** (the aluminium channel / plaster groove) as boxes with role `LED_PROFILE`.
- Strip section stays `LED_STRIP` (8 × 16 mm). Profile sections are new engine constants in `scene-engine/src/lightLines.ts`
  (`SHADOW_GAP_PROFILE {width 0.02, depth 0.02}`, `SLOT_PROFILE {width [0.03, 0.10, 0.05], depth 0.06}`, `WASHER_OFFSET [0.2, 0.6, 0.3]`):
  there is no existing constant for them.
- Price: metres × `LED_STRIP_PER_M_KURUS` **plus** a per-metre profile rate per type (`LIGHT_LINE_PROFILE_PER_M_KURUS[type]`,
  placeholders COVE 0 (the lip is ceiling work), SHADOW_GAP 35 000, SLOT 60 000, WASHER 40 000; `TODO(owner Q2)`), band
  `WALL_TREATMENT_SPREAD_BP`. Lines go into `estimate.walls` as `lightLine` per type (shown as its own
  cost group per Q5); never in the vendor grand total, never in `estimate.low/mid/high` (CV3-10 10-3 rule).
- `builtInLedOn: false` darkens these strips and drops their washes, prices unchanged (same switch, same count copy extended).

### 4.2 Cove LED (`COVE`)

- Host `{kind: 'FRAME', zoneId?: string}`: absent `zoneId` = the room's own `ceilingFrame`; else a `CEILING_PRESET` id in this design.
- Needs a valid lip: `frameSlabOf(frame) !== null`, else `LIGHT_COVE_NEEDS_LIP` (the frame without a lip gives no hidden place).
- Geometry: the strip lies on the ledge (entry `k − 1`) at `LED_STRIP.setback` behind the lip's inner face, along the ring
  `rings[k − 1]` (closed polygon; corners mitred). Metres = ring perimeter − openings in the frame. Wash: on the **ceiling** plane
  above the open centre band, from the lip edge inward, height `min(0.35, open width / 4)`, opacity via `ledWashOpacity`.
- A frame changed in the room editor re-derives the ring; if the lip disappears the line is kept and reported
  `LIGHT_COVE_NEEDS_LIP` (WARNING when stored, BLOCK when new/changed), drawn not at all (CV3-10 recess precedent).
- One cove line per frame (`LIGHT_COVE_DUPLICATE`).

### 4.3 Shadow gap (`SHADOW_GAP`)

- Host `{kind: 'WALL', wallId, from, to, edge: 'CEILING' | 'FLOOR'}`. The groove is drawn as a dark 20 × 20 mm channel along the
  junction (the shell is not cut: a dark inset box flush with the wall face, CV2-16 §0b), the strip inside at the back.
- Wash: 15 cm on the wall face (CEILING: downward; FLOOR: upward), lower opacity (`× 0.7`, one constant).
- FLOOR edge drops the skirting on that span (reuse `treatedZoneDropsSkirting` logic) and is refused under a door
  (`LIGHT_LINE_OVER_OPENING`). CEILING edge is refused where a ceiling frame band covers the wall (`LIGHT_LINE_UNDER_FRAME`: use COVE).

### 4.4 Slot light (`SLOT`)

- Host `{kind: 'CEILING', a: [x, z], b: [x, z], plane?: areaId}` in the room frame; straight only; `width` 3–10 cm (default 5).
- Rules: inside one ceiling plane (main ceiling or one dropped area / frame band: the plane under both ends must be the same
  height, `LIGHT_SLOT_CROSSES_PLANE`), ≥ 10 cm from walls (`LIGHT_LINE_AT_WALL`), length 0.3–6 m (`LIGHT_LINE_LENGTH`), max 12
  segments per design (`DESIGN_LIMITS.lightLines`, counted in the 160 cap). Crossing segments allowed (an "L" or "+" is two lines).
- Look: a flush diffuser face (white emissive, the `ledDiffuser` path) in a thin dark reveal; no wash on the ceiling itself, a soft
  **floor pool** is out of scope (no real light). For the Render view the diffuser is an emitter like 10-2.
- Note: Q3 asks whether a slot should rather add a downward light to a slot (real light). Default no.

### 4.5 Wall washer (`WASHER`)

- Host `{kind: 'WALL', wallId, from, to, edge: 'CEILING', offset}`: a ceiling slot `offset` m (20–60 cm, default 30) from the wall
  face, parallel to it. Same rules as SLOT for the ceiling plane, plus `LIGHT_LINE_OVER_OPENING` is **not** applied (a washer over a
  window is normal).
- Wash: on the wall face, from the ceiling down, height `min(1.2, wall height × 0.5)`, gradient starting at 0.8 × the normal
  opacity. This is the one effect that sells it; draw it on top of panel zones too (CV3-10 lambri + washer is a common combination).

### 4.6 Niche extras

- `WallRecessSchema` gains (all optional, `.loose()` already keeps them):
  - `ledSides?: boolean` → two vertical strips at the recess sides, `height − 2 × inset`, wash over the recess back from both sides.
  - `ledShelves?: boolean` → one strip under the front edge of every shelf (`shelves > 0` needed, `RECESS_SHELF_LED_NO_SHELVES`), wash
    on the back below each shelf.
  - `backGlow?: boolean` → the back face becomes a diffuser panel (frosted, emissive at `LED_LOOK × 0.5`), priced per m² of back at
    `RECESS_BACKLIGHT_PER_M2_KURUS` (placeholder 150 000, `TODO(owner Q2)`); exclusive with `backFinish` (`RECESS_BACKGLOW_WITH_FINISH`).
- Existing `led: true` (top strip) unchanged; any combination allowed. Metres add to the `led` line.
- Body niches (`WALL_ZONE.niche`, ≤ 8 cm) get no LED in this task (Q6).

### 4.7 Stair step light

- Recommended (Q1 default): design kind `STAIR_LIGHT {connectionId, mode: 'NOSING' | 'WALL_SPOT', every: 1 | 2 | 3, side?: LEFT|RIGHT}`.
  - `NOSING`: a strip under every `every`-th tread nosing across the width − 2 × 5 cm, wash on the riser below (or on the next
    tread for `openRisers`).
  - `WALL_SPOT`: a small square step light (8 × 8 cm, emissive face) in the side wall 30 cm above every `every`-th tread; needs a wall
    on `side` (`wallSide`), else `STAIR_LIGHT_NO_WALL`.
  - Geometry from `stairLayout(...)` (flights + winders; radial stairs: `NOSING` along the wedge's front edge, `WALL_SPOT` refused
    for SPIRAL). Stair gone or no longer visible in this room → `STAIR_LIGHT_STAIR_MISSING` (WARNING, not drawn, not priced).
  - Price: metres × `LED_STRIP_PER_M_KURUS` (NOSING) or pieces × `STAIR_LIGHT_SPOT_PIECE_KURUS` (placeholder 75 000, `TODO(owner Q2)`).
- Editor: a section "Aydınlatma" in `StairEditorPanel` (pattern of `KorkulukSection`) is **only** for Q1 = home-level. With the
  default, the control lives in the design: tapping the stair in the room editor is impossible today (`HomeStairsLayer` has no
  raycast), so the entry is the lights sheet row "Basamak ışığı" listing the stairs in view, plus a short "Merdiven ışığı tasarımda
  ayarlanır" link in the stair editor.
- Rendering in the room editor: `HomeStairsLayer` gets one extra merged mesh per stair (strips + washes in one geometry per
  material); the dollhouse / walk views show nothing (design-level data, Q1).

## 5. Data model (scene JSON only, **no DB migration**)

- `DESIGN_ZONE_KINDS` += `'LIGHT_LINE'`, `'STAIR_LIGHT'` (appended; old clients see them as the unknown fallback and keep them).
- `LightLineSchema` (`.loose()`): `...ZoneBase, kind: 'LIGHT_LINE', type: 'COVE'|'SHADOW_GAP'|'SLOT'|'WASHER'`, `host` discriminated by
  `kind` (`FRAME {zoneId?}`, `WALL {wallId, from, to, edge, offset?}`, `CEILING {a, b, plane?}`), `width?` (SLOT), and superrefine:
  type ↔ host kind (`LIGHT_LINE_HOST_MISMATCH`), `from < to`, `offset` only for WASHER.
  A WASHER is on the `CEILING` edge only (`LIGHT_LINE_HOST_MISMATCH` in the schema; decided in S2, §4.5): there is no floor washer.
- `StairLightSchema` (`.loose()`): `...ZoneBase, kind: 'STAIR_LIGHT', connectionId: string(1..64), mode, every, side?`. One per
  `connectionId` (`STAIR_LIGHT_DUPLICATE`).
- `WallRecessSchema` += `ledSides?`, `ledShelves?`, `backGlow?` (booleans).
- Caps (both intended): at most 12 `SLOT` lines (§4.4) and 24 light lines of all types together.
- `DESIGN_LIMITS` += `lightLines: 24` (any type), `stairLights: 4`; limits/ranges in one table `LIGHT_LINE_LIMITS` next to
  `WALL_TREATMENT_LIMITS` (`designZones.ts`).
- Helpers: `sceneUsesLightLines(scene)` (any LIGHT_LINE / STAIR_LIGHT, or a recess with an extra), `designZoneVertexCount` = 2 per line.
- Capability `light-lines-v1` appended to `SCENE_CAPABILITIES` → flag `LIGHT_LINES_ENABLED` (one key ↔ one flag, the existing test).
  A stale client save → 409 `SCENE_CAPABILITY_REQUIRED`; flag off → 422 `FEATURE_DISABLED` for a new/changed line (engine
  `changedLightLines`, same shape as `changedWallTreatments`); removal passes.
- A stored scene parses byte-equal (all optional / new kinds only).

## 6. Engine rules (`scene-engine`)

- New `src/lightLines.ts` (exported): `LIGHT_LINE_PROFILE_PER_M_KURUS`, `RECESS_BACKLIGHT_PER_M2_KURUS`, `STAIR_LIGHT_SPOT_PIECE_KURUS`,
  profile constants (§4.1); `lightLineRuns(zone, room, design)`, `stairLightRuns(zone, stairs)`, `lightLinePrice(design, ctx)`.
  Reuse `LED_STRIP`, `LED_STRIP_PER_M_KURUS`, `BUILT_IN_LED_KELVIN`, `WALL_TREATMENT_SPREAD_BP`, `frameSlabOf`, `frameProfileGeometry`,
  `stairLayout`; **no copies** of these numbers.
- `wallTreatments.ts`: `ledRuns` adds the recess extras; `wallTreatmentPrice` adds `backGlow` m².
- Validation codes (BLOCK for new/changed, WARNING when stored; through `designLayerIssues`; API save refuses them like the
  other layer codes; tr/en texts so `issues.test.ts` stays exhaustive): `LIGHT_LINE_HOST_MISMATCH`, `LIGHT_LINE_HOST_MISSING`
  (wall/frame/preset gone), `LIGHT_COVE_NEEDS_LIP`, `LIGHT_COVE_DUPLICATE`, `LIGHT_LINE_OVER_OPENING`, `LIGHT_LINE_UNDER_FRAME`,
  `LIGHT_LINE_AT_WALL`, `LIGHT_LINE_LENGTH`, `LIGHT_SLOT_CROSSES_PLANE`, `RECESS_SHELF_LED_NO_SHELVES`, `RECESS_BACKGLOW_WITH_FINISH`,
  `STAIR_LIGHT_STAIR_MISSING`, `STAIR_LIGHT_NO_WALL`, `STAIR_LIGHT_DUPLICATE`.
- `snapDesignZones`: line `from/to/offset` and slot ends to 1 cm; slot `width` to 1 mm (CV3-10 10-3 precedent).
- `summarizeCost(..., {estimate})`: lines `lightLine:<type>`, `stairLight` and recess extras inside `estimate.walls`.

## 7. Budgets (adds to CV3-09r §5 and CV3-10 §7)

CV3-10 wall zones already use the full +16 calls; these features get **their own** room-wide allowance:

| Group (whole room, merged) | Calls | Tris | Textures |
|---|---|---|---|
| All `LIGHT_LINE` strips + profiles (one material each) | 2 | ≤ 2k | none |
| All `LIGHT_LINE` washes (one additive geometry) | 1 | ≤ 400 | the shared 1 × 64 gradient |
| All slot / washer diffuser faces | 1 | ≤ 200 | none |
| Stair lights (strips + washes + spots) | ≤ 2 | ≤ 1k | none |
| Recess extras | 0 (they merge into the zone's existing strip / wash / lining draws) | +≤ 300 per zone | none |

Room cap: **≤ +6 calls, ≤ +4k tris, +0 texture bytes**. `window.__wallPerf` gains `lightLines {calls, tris}`; `__wallPerf.calls`
keeps meaning wall zones only. No shadow casting, no real-time light. Fallback order if the phone gate fails: washes of
SHADOW_GAP off on phone → stair washes off → cove wash height halved → recess shelf strips merged into the top strip.

## 8. Rendering notes (cheap GPU look)

- Strip: the existing `createLedMaterial` (emissive, tone-mapped), never a separate bloom pass; the "glow" is only the additive
  wash quad with the procedural gradient, opacity from `ledWashOpacity(preset, mode)`.
- Profile / groove: a dark matt box (`#1a1a1a`, roughness 0.9) that reads as a shadow line in daylight; with LED on at night the
  strip inside is not seen from eye height (cove, shadow gap) or seen as a flat diffuser (slot, washer).
- Cove: the wash sits 2 mm below the ceiling plane to avoid z-fighting; mitre the wash at corners (no overlap → no double-bright corners).
- Washer: draw order after wall panels; depth-test on, depth-write off (like CV3-10 washes).
- Render view (tracer): washes dropped (`userData.ledWash`), diffuser faces become emitters (`userData.ledDiffuser`, GLOW_NITS × 3000 K),
  strip bodies lose their glow; recess `backGlow` is one diffuser; `report.ledEmitters` counts all of them.

## 9. Editor UX slices (one Sonnet implementation pass each, small commits, Opus review per slice)

| Slice | Scope | Files | Tests |
|---|---|---|---|
| **S1 Contracts + flag** | §5 schema, kinds, limits table, capability `light-lines-v1`, API env `LIGHT_LINES_ENABLED` + `features.lightLines`, `changedLightLines` guard, issue code stubs + tr/en issue texts | `scene-schema/src/index.ts`, `designZones.ts`, `capabilities.ts`, `apps/api/src/config/env.schema.ts`, `.env.example`, `infra/.env.production.example`, design features DTO, OpenAPI regen | `scene.test.ts` (old scenes byte-equal, round-trip, superrefine), `capabilities.test.ts`, `designs-capabilities.spec.ts` (409, 422, removal passes), `design-flags-guard.spec.ts` |
| **S2 Engine** | `lightLines.ts` (runs, rules, price), recess extras in `ledRuns` / price, snap, `estimate.walls` lines | `scene-engine/src/lightLines.ts` (+ test, golden), `wallTreatments.ts`, `designZones.ts`, `cost.ts` | goldens per type × 2 rooms (rect, L-shaped frame), every BLOCK code, metres of a cove ring with a window, storage + CV3-10 goldens unchanged |
| **S3 Web render** | one merged mesh set for all lines, diffuser faces, cove ring wash, washer wash, recess extras in `wallTreatmentMeshes`, switch, tracer, `__wallPerf.lightLines` | new `three/LightLines.tsx`, `three/lightLineMeshes.ts`, `wallTreatmentMeshes.ts`, `render/buildRenderScene.ts` | draw-call counts ≤ §7, `builtInLedOn` hides all, tracer swap; own Mac GPU screenshots (§11) |
| **S4 Niche extras UI** | three switches in the recess block of `WallToolSheet` ("Yan şeritler", "Raf altı LED", "Arkadan aydınlatma"), BLOCK texts | `editor/wallTool/WallToolSheet.tsx`, `wallToolActions.ts`, `tr.json`/`en.json` | extend `WallTool.recess.ui.test.tsx`: each switch one undo step, shelf LED disabled at 0 shelves, back glow clears/blocks `backFinish` |
| **S5 Cove + shadow gap UI** | lights sheet section "Gizli aydınlatma hatları": "Kartonpiyer LED" toggle per frame with a lip (room frame + each preset; hint when no lip: "Önce tavan çerçevesine dudak ekleyin"), "Gölge boşluğu" pick-a-wall flow (reuse `KitchenPlanPicker roomWallsOnly` + span steppers + edge chips Tavan/Zemin) | new `editor/lightLines/*`, `defaultSpotsUi.tsx` | `LightLines.ui.test.tsx`: toggle cove, no-lip hint, shadow gap create/edit/remove, one undo step each, hidden without both flags |
| **S6 Slot + washer UI** | slot: plan tap A → tap B (plan picker in a "line" mode, 1 cm snap, ≥ 10 cm from walls shown live), width chips 3/5/8 cm; washer: pick wall → span + offset stepper (20–60 cm) | `editor/lightLines/*`, plan picker line mode | ui tests: draw/edit/remove, `LIGHT_LINE_AT_WALL` / `LIGHT_SLOT_CROSSES_PLANE` texts, 12-segment cap disables "Ekle" |
| **S7 Stair light** | per Q1: default = `STAIR_LIGHT` kind, lights sheet row "Basamak ışığı" (stairs in view, mode chips Basamak altı / Duvar spotu, every 1/2/3, side), `HomeStairsLayer` extra mesh, engine `stairLightRuns`; stair editor shows the pointer line only | `scene-engine/src/lightLines.ts`, `three/HomeStairsLayer.tsx`, `editor/lightLines/*`, `rooms/StairEditorPanel.tsx` (one line) | engine: runs for STRAIGHT / L winders / U landing / SPIRAL (WALL_SPOT refused); `HomeStairsLayer.test.tsx` draws ≤ 2 extra calls; ui test create/edit/remove; stale stair → WARNING row |
| **S8 E2E + validation** | one Playwright spec, budgets, validation doc, screenshots | `apps/web/e2e/light-lines.spec.ts`, `CV3-11-validation.md`, `CV3-11-after/` | desktop + iphone: cove on a lipped frame, shadow gap, 2 slots, washer over a lambri, niche with all extras, stair light (if the seed home has a stair), Gizli LED off/on, save + reload equal, `__wallPerf` ≤ §7 |

Order: S1 → S2 → S3 → S4 ∥ S5 → S6 → S7 → S8. S4 is the smallest user-visible win and can ship alone behind the flag. If Q1 chooses
home-level stairs, S7 is replaced by "S7h" (§14 Q1) and moves after S8 as its own task.

## 10. Feature flags

- API env `LIGHT_LINES_ENABLED` (default false) → `features.lightLines`; capability `light-lines-v1`.
- Web: the lights-sheet section and the recess switches need `features.lightLines` **and** `features.wallTreatments` (recess extras
  write WALL_ZONEs) **and** `features.designWalls` for shadow gap / washer (wall-hosted design zones). Cove alone needs only
  `features.lightLines` + `DESIGN_ZONES_ENABLED` (it writes a design zone). No new `VITE_*` flag.
- **Ulaş on deploy**: one env value (`LIGHT_LINES_ENABLED`, off until the owner round), no migration, API restart for the snap.

## 11. Visual checklist (implementing agent, Mac GPU, not handed to the owner)

1. Cove on the room frame with a 3 cm lip, night: even ceiling glow band, no bright corners, strip hidden from eye height.
2. Shadow gap at the ceiling, day: reads as a thin dark line; night: soft wall wash 15 cm.
3. Two crossing slots in a dropped area: flush white lines, clean reveal, no z-fight.
4. Washer over a SLAT lambri: grazing light across the slats (wash on top of the panel), day and night.
5. Niche with sides + shelf LED + back glow: no double-bright overlaps, shelves not floating.
6. Stair NOSING every step, night: even riser wash, nothing on the dollhouse view (design-level, as intended).
7. "Gizli LED" off: all of the above dark, prices unchanged. Render view of 1 and 4: no fireflies, washes gone.
8. Phone 390 px: same look; sheet controls ≥ 44 px.

## 12. i18n keys (tr / en, under `editor`)

`lightLines.title` "Gizli aydınlatma hatları"; `lightLines.type.COVE` "Kartonpiyer LED", `.SHADOW_GAP` "Gölge boşluğu LED",
`.SLOT` "Lineer slot ışık", `.WASHER` "Duvar yıkayıcı"; `lightLines.edge.CEILING` "Tavan", `.FLOOR` "Zemin";
`lightLines.width` "Genişlik", `lightLines.offset` "Duvara mesafe", `lightLines.add` "Hat ekle", `lightLines.remove` "Hattı kaldır",
`lightLines.coveNoLip` "Önce tavan çerçevesine dudak ekleyin", `lightLines.slotHint` "Tavanda başlangıç ve bitiş noktasına dokunun",
`wallTool.recess.ledSides` "Yan şeritler", `wallTool.recess.ledShelves` "Raf altı LED", `wallTool.recess.backGlow` "Arkadan aydınlatma",
`stairLight.title` "Basamak ışığı", `stairLight.mode.NOSING` "Basamak altı", `stairLight.mode.WALL_SPOT` "Duvar spotu",
`stairLight.every` "Her {{n}} basamakta", `stairLight.designNote` "Merdiven ışığı tasarımda ayarlanır";
cost lines `cost.walls.lightLine.<TYPE>`, `cost.walls.stairLight`, `cost.walls.recessBackGlow`; issue texts `issues.<CODE>` for every §6
code; `builtInLedCount_*` copy becomes "{{count}} şerit · panel, niş, tavan, merdiven ve dolap içi".

## 13. Risks

- **Call budget**: CV3-10 zones are at their cap; a careless per-line mesh blows the phone gate. Mitigation: room-wide merge, §7
  asserted in the e2e spec.
- **Room frame edited elsewhere**: the cove depends on room data the design does not own; a lip removed in the room editor drops the
  light silently. Mitigation: WARNING row in the lights sheet with a fix hint, price drops with it.
- **Stair data across homes/designs**: connection ids change if a stair is deleted and re-added; the design light orphans (WARNING).
- **Ceiling plane detection** for slots on sloped / transition ceilings: refuse anything not on a flat plane in v1.
- **Wash on top of other washes** (washer over a panel with TOP LED): additive overlap can clip to white; cap combined opacity at
  0.8 in the shader (`min`), one unit test.
  Not done (S3): the washes are separate additive draws, so a `min` in one shader cannot cap their sum.
- **Price trust**: all rates are placeholders; the estimate must keep its "tahmini" label.

## 14. Owner questions (recommended default in bold)

1. **Stair light home-level or design-level?** Home-level shows in the dollhouse/walk and every design but needs a strict
   `StairParams` change (`lighting` field, editor section in `StairEditorPanel`, no price line). Design-level is priced, follows the
   "Gizli LED" switch and touches no home data. **Default: design-level (`STAIR_LIGHT`), dollhouse shows nothing.**
2. **Prices** (placeholders, `TODO(owner Q2)`): profile per metre SHADOW_GAP 350 / SLOT 600 / WASHER 400 TL on top of the LED
   450 TL/m; niche back glow 1 500 TL/m²; stair wall spot 750 TL/piece; cove = LED only. **Default: keep placeholders, labelled tahmini.**
3. **Slot light as built-in or catalogue product?** A catalogue LINEAR fixture gives a real light slot but costs one of 6 slots.
   **Default: built-in, no real light (glow only).**
4. **Cove without a lip?** Allow an LED on a plain frame edge (strip visible) or require the lip. **Default: require the lip.**
5. **Estimate grouping**: keep the lines inside "Duvar (tahmini)" or a new group "Aydınlatma (tahmini)". **Default: new group
   "Gizli aydınlatma (tahmini)" for LIGHT_LINE + stair; recess extras stay in Duvar.**
6. **Body niche (≤ 8 cm) LED**: add a strip to the old niche too? **Default: no (CV3-10 recesses cover it).**
7. **Which first?** **Default: S4 niche extras → cove → shadow gap → washer → slot → stair.**

## 15. Migration and deploy

No DB migration (scene JSON only; home data untouched with the Q1 default). Deploy items for Ulaş: env `LIGHT_LINES_ENABLED`
(off until the owner round); `WALL_TREATMENTS_ENABLED` and `DESIGN_WALLS_ENABLED` must be on where wall-hosted lines are offered.
Capability `light-lines-v1` ships with S1 before any writer.

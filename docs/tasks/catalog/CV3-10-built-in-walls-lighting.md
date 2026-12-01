# CV3-10 — Built-in lighting and wall designs (gizli LED, niş, gömme raf, TV duvarı, çıtalı panel / lambri)

Status: spec rev 1 (2026-12-01), no code. ClickUp: z8tj1hu16u (owner Dilara; the same id CV2-16 §16e lists for "design looks").
Base: `feature/cv3-09m`. Language: English; user-facing copy Turkish. Ulaş merges and deploys.

## 1. Goal

Let a user build the "iç mimar" wall features that Turkish homes order with their furniture, inside the existing design layer and
custom-design hub, without a second system:

- **Çıtalı panel → Lambri** (vertical slats / boards, full or half height) and **Duvar paneli** (framed / flat panels, boiserie): the two
  "yakında" hub cards become one wall-panel tool with two starting presets.
- **Gizli LED** (hidden LED): a strip behind a panel edge, in a niche, or in storage (exists), with one look, one price model and one switch.
- **Niş** (wall recess) and **gömme raf** (built-in shelves in a recess), deeper than today's 8 cm by building out the wall.
- **TV duvarı**: a preset that composes the pieces above with the existing storage TV unit. Not a new object type.

Out of scope: ceiling cove LED (L1; the ceiling cove lip exists, `scene-schema/src/index.ts:333`, a follow-up can reuse §4.2),
catalogue LED profile products (16e0 LINEAR strips with a WALL host already cover them), floating LED shelf P4 (a catalogue product),
cutting the real wall (CV2-16 §0b: "the room's wall is never cut" beyond the existing niche).

## 2. As-is findings

| Area | What exists | Ref |
|---|---|---|
| Hub cards | `wallPanel` and `wainscot` cards, group `wall`, `tool: null` (= "yakında"), flag `customStorage` | `apps/web/src/editor/customDesignTypes.ts:32-33`; hub `CustomDesignHub.tsx:93-121` |
| Card copy | "Duvar paneli — Çıtalı duvar panelleri", "Lambri — Duvar lambrisi ve boiserie" | `apps/web/src/i18n/locales/tr.json:5251-5258` |
| Earlier plan | CV2-16 looks P1 slat + LED, P2 lambri, N1 niche, N2 recessed shelves, N3 TV wall, L8 niche light; build-out 100–400 mm; units M2 / PIECE / METRE | `CV2-16-catalogue-completion-plan.md:336-380, 617-635`; CV3-CD-00 §3 (`:103, :134, :147, :157`); Jarvis handoff `CV3-09-HANDOFF-jarvis.md:119` |
| Wall zone (LV-8f) | `WALL_ZONE {wallId, from, to, bottom?, top?, finish?, protrusion? (lining 1–30 cm), niche? (2–25 cm), opening?}`, `.loose()`; protrusion XOR niche | `scene-schema/src/index.ts:1092-1113` |
| Niche depth | niche is cut into the wall body: `nicheDepthMax = min(body − NICHE_BACK 0.02, 0.25)` → 8 cm on a 10 cm wall; deeper is kept, drawn at the cap | `scene-engine/src/wallThickness.ts:15, 51-56`; `designZones.ts:154-157` |
| Joinery | `JOINERY {type tv-unit|wardrobe|shelving|bench|custom, depth, height, baseY}` renders as a plain box, unpriced, "reserved for CV3" | `scene-schema/src/index.ts:1130-1147`; presets `designWalls/designWallActions.ts:30-36` |
| Wall editor gate | `VITE_DESIGN_WALLS_EDIT=1` + `VITE_DESIGN_ZONES_EDIT=1` + `features.designWalls` (`DESIGN_WALLS_ENABLED`); stored zones always render | `designWalls/designWallsGate.ts:4-10`; `editor.store.ts:467` |
| Wall zone render | finish overlays, lining returns, niche backs, joinery boxes | `apps/web/src/editor/three/DesignWallZones.tsx:16-91` |
| Capabilities | `design-walls-v1` covers WALL_ZONE/NEW_WALL/JOINERY; each key maps to one flag (a test asserts it) | `scene-schema/src/capabilities.ts:25, 40-58, 82-129` |
| Persistence | the scene is one JSON column | `apps/api/prisma/schema.prisma:1907` (`scene Json`) |
| Storage LED (09r-6) | `interior.led` optional boolean; role `LED_STRIP` 8 × 16 mm (`storage/constants.ts:60`); one shared emissive `LED_LOOK` (`three/storageInteriorLight.ts:18, 100`), +1 draw per module; price metres × `STORAGE_LED_PER_M_KURUS` 45 000 (450 TL/m placeholder) | `CV3-09r-storage-realism.md` §6g (`:304-325`); `scene-engine/src/runs/storagePrice.ts:14, 29` |
| TV unit | storage preset `tv` (one low module ≤ 2.4 m) | `apps/web/src/editor/storage.ts:30, 50`; `scene-engine/src/storage/plan.ts:115, 242` |
| Params + WALL host | `PlacedItem.params`, `host {kind: WALL, wallIndex, from, to}`; `ProductParamSpec` with `priceUnit`, `hostKinds` | `scene-schema/src/index.ts:591-611, 659-661`; `schema.prisma:835-857` |
| Lights | 6 interior light slots (`INTERIOR_SLOTS`), per-item `lighting.fixtures[].on`, exterior `mode SUN|MOON` (night), presets `DAYLIGHT|WARM_EVENING|COOL_WHITE|DIM` | `scene-engine/src/lighting.ts:173, 329`; `scene-schema/src/index.ts:866, 877-915, 1261-1275` |
| Render view | tracer: lamp glow capped in nits (`GLOW_NITS`), selection emissive and interior lift cleared, storage LED kept as a light source | `apps/web/src/editor/render/renderMaterials.ts:34-42, 127-134, 224` |
| Pricing of the layer | design zones only feed surface areas (finish m²); linings, niches, joinery have no price line | `scene-engine/src/cost.ts:68, 169` |
| Realism rules | procedural textures in the shared `grains` cache, same look on phone, budgets S0/S1/S2 and fallback order | `CV3-09r-storage-realism.md:85-96` |

Conclusions: (1) every feature here is a **wall-attached treatment** that belongs on `WALL_ZONE` (lining = build-out, already in
collision via `designOf` obstacles), except the TV unit, which stays a **storage run**; (2) nothing is a placed product; (3) no table changes.

## 3. Where each feature belongs

| Feature | Home | Why |
|---|---|---|
| Lambri (slats, boards) | `WALL_ZONE.panel` on a lining | it is a wall finish with relief; a lining already gives depth, area, collision, skirting cut |
| Duvar paneli (framed / flat) | `WALL_ZONE.panel` | same; style differs only in geometry |
| Gizli LED on a panel | `WALL_ZONE.panel.led` | its length comes from the zone edges |
| Niş, gömme raf | `WALL_ZONE.recesses[]` on a lining (build-out) | today's body niche stays for ≤ 8 cm; real niches (9–30 cm) need the lining depth |
| Niche LED | `recesses[].led` | strip under the recess top |
| Storage LED | unchanged (`interior.led`) | reuse look, price, switch |
| TV duvarı | editor preset = lining + panel + recesses + LED + a storage `tv` run | composition; each piece stays editable in its own tool |
| `JOINERY tv-unit/shelving` | unchanged, not offered by the new tool | plain boxes; retire from the "Duvar" sheet later (owner Q5) |

## 4. Design per feature

### 4.1 Wall panel tool (Lambri, Duvar paneli)

- Entry: hub cards `wainscot` (Lambri) and `wallPanel` (Duvar paneli) get `tool: 'wall'` and a `preset` (`SLAT` / `FRAMED`). Flow = the storage
  tool shell: pick a wall (existing wall pick mode), span handles `from/to` (snap to wall ends, openings, other zones), height (full,
  or half: `top` 0.9–1.2 m), style, finish, LED. One undo step per sheet commit (`designWallActions` pattern, schema-parsed before commit).
- Styles (`panel.style`): `SLAT` (çıta width 15–60 mm, depth 10–25 mm, gap 8–40 mm, back board on/off), `BOARD` (T&G lambri, board
  80–150 mm, V-groove), `FRAMED` (boiserie: rail at 0.9 m, frame inset 60–120 mm, moulding 20–60 mm), `FLAT` (plain MDF accent, no relief).
- The panel sits on a lining whose `protrusion` = back board + relief depth (min 1.8 cm), set by the tool; the user never sees
  "protrusion". Openings: the panel is cut around scanned/designed openings with a 1 cm reveal (reuse `wallZonePieces`).
- Finishes: storage wood / lake keys from the shared `grains` cache (09r), so a lambri can match the wardrobe; `FLAT` and `FRAMED` also take paint.
- Price line `wallPanel`: m² of the zone face × `WALL_PANEL_PER_M2_KURUS[style]` (engine constants, `TODO(owner Q1)`), plus LED metres.

### 4.2 Hidden LED (one model for panel, niche and storage)

- Data: `panel.led?: 'TOP' | 'BOTTOM' | 'BOTH'` (shadow-gap strip at the lining's top/bottom edge, facing the wall); `recesses[].led?: true`.
  Storage keeps `interior.led`.
- Geometry: the 09r `LED_STRIP` section (8 × 16 mm); length = zone span (panel) or recess width − 2 × inset.
- Look: extract `LED_LOOK` + `createLedMaterial` from `storageInteriorLight.ts` into `three/ledLook.ts` (one material for the whole scene).
  Add a **wash**: one additive quad per lit edge with a procedural vertical gradient (canvas 1 × 64, cached), 25 cm tall on the wall
  above/below the strip, or over the recess back. No real-time light (the 6 slots stay for fixtures). All strips and washes of one zone merge
  into one geometry each: ≤ 2 draws per zone.
- Price: metres × one shared constant `LED_STRIP_PER_M_KURUS` (rename of `STORAGE_LED_PER_M_KURUS`, kept as an alias), so storage and
  walls cost the same per metre (owner Q1).
- Switch "Gizli LED" in the lights sheet next to "Varsayılan spotlar" (`defaultSpotsUi.tsx`): `lighting.builtInLedOn?: boolean`, absent = on.
  Off hides strip glow and wash everywhere (storage strips too) but keeps them priced, like `defaultSpotsOn` (`index.ts:1275`).
- Night / presets: emissive intensity is fixed (the LED does not dim with the sun); the wash opacity follows the ambient level:
  `DAYLIGHT` + `SUN` 0.25, `WARM_EVENING` / `DIM` / `MOON` 0.6 (one table, `ledWashOpacity(preset, mode)`, unit-tested). That gives the
  night shot its "gizli LED" read without a light slot. Colour fixed at 3000 K in v1 (owner Q4 for 4000 K / RGB).
- Render view (tracer): wash quads are removed (`userData.ledWash`, like `userData.interiorLift`); strip material becomes an emitter at a
  capped luminance (reuse the `GLOW_NITS` path, `renderMaterials.ts:224`) on a 16 mm diffuser face, not the 8 mm strip, to cut fireflies.
  `builtInLedOn: false` → strips are plain metal in the tracer.

### 4.3 Niş and gömme raf

- Keep the body niche (`niche`, ≤ 8 cm) as is. New `recesses[]` on a lining zone (`protrusion` ≥ 10 cm; the tool sets 10/15/20 cm
  "duvar önüne çıkma"): each `{id, from, to, bottom, top, depth, shelves?, led?, backFinish?}`, depth ≤ protrusion − 1.8 cm
  (front board stays). Max 4 per zone; ≥ 5 cm of lining around each; no overlap; not over an opening.
- Shelves: `shelves` 0–6, evenly spaced, 25 mm, same finish as the panel (or `backFinish` for the back). `shelves > 0` = "gömme raf".
- Validation BLOCKs in `designLayerIssues` (`designZones.ts:992`), same codes on web and API: `RECESS_OUTSIDE_ZONE`, `RECESS_OVERLAP`,
  `RECESS_TOO_DEEP`, `RECESS_OVER_OPENING`, `RECESS_NEEDS_LINING`.
- Items: v1 does not place products inside a recess (owner Q6; 09s shelf hosting can be reused later).
- Price: `WALL_RECESS_PIECE_KURUS` per recess + `WALL_SHELF_PIECE_KURUS` per shelf + build-out m² `WALL_BUILDOUT_PER_M2_KURUS` for a lining
  that only exists for recesses (owner Q1).

### 4.4 TV duvarı (composition)

- A third starting preset of the wall tool ("TV duvarı", hub card `tvWall`, group `wall`): one commit creates (a) a full-height lining 15 cm
  with `panel` (`SLAT` centre band + `FLAT` sides, two adjacent zones), (b) optional side recesses with shelves, (c) `panel.led: 'TOP'` or a
  recess LED, and (d) a storage run from the existing `tv` preset in front of the lining, through the storage tool's own create action
  (same undo step via a combined history entry).
- Zones carry `group?: string` (same id on each piece, loose schema) only so the hub's "Tasarımımdaki özel işler" lists one "TV duvarı"
  row and deleting it offers "hepsini sil". The TV unit stays a normal storage run (editable, priced by the storage card).
- A TV product, if placed, is an ordinary catalogue item; the preset only leaves the space (TV width + 50–100 cm each side, CV2-16 N3).

### 4.5 Phone UX

- Same sheet as storage on phone (bottom sheet, 44 px targets, steppers not sliders, wall pick by tap). Span handles reuse the 16e0 span
  handles. Style chooser = 4 picture chips (procedural thumbnails, no images). The estimate line shows under the sheet like storage.

## 5. Data and schema changes (scene JSON only — **no DB migration**)

- `WallZoneSchema` (`index.ts:1092`): add `panel?: WallPanelSchema` (`style`, style params with zod ranges, `finish`, `led?`) and
  `recesses?: WallRecessSchema[]` (max 4), `group?: string(1..64)`. Superrefine: `panel` and `recesses` need `protrusion`;
  `recesses` exclude `niche`. A stored scene keeps parsing (all optional).
- `lighting.builtInLedOn?: boolean`.
- Capability `wall-treatments-v1` (in `SCENE_CAPABILITIES`, flag map, `requiredCapabilities` when any zone has `panel`/`recesses` or
  `builtInLedOn` is set); stale client save → 409 `SCENE_CAPABILITY_REQUIRED` like the others.
- Flag: API env `WALL_TREATMENTS_ENABLED` (default false) → `features.wallTreatments`; the hub `wall` cards need `customStorage` and
  `wallTreatments`; the web wall tool does not need `VITE_DESIGN_WALLS_EDIT` (it is its own entry), but saving needs `DESIGN_WALLS_ENABLED`
  too, since it writes WALL_ZONEs. **Ulaş**: two env values on deploy (`WALL_TREATMENTS_ENABLED`, and `DESIGN_WALLS_ENABLED` on prod), no migration.
- API: no new endpoint; scene save/check already runs the scene-schema parse and `validateScene`/layer rules; add the new BLOCKs to the
  layer rule list and the `DESIGN_LIMITS` byte budget check (recesses count toward it).
- Pricing constants live in the engine (like 09r-6), not in a rate card table; a later rate card version can carry them.

## 6. Parts (one Sonnet agent each; small commits per step; Opus reviewer per part)

| Part | Scope | Files | Done when |
|---|---|---|---|
| **10-0 Contracts + flag** | §5 schema, capability, flag, API features, layer BLOCK codes (engine stubs) | `scene-schema/src/index.ts`, `capabilities.ts`, `designZones.ts` (schema), `apps/api/src/config/env.schema.ts`, design features DTO, `capabilities.test.ts`, `scene.test.ts` | old scenes parse byte-equal; new fields round-trip; capability → flag test passes; API returns `features.wallTreatments`; stale-client 409 unit test |
| **10-1 Engine geometry + price** | pure functions `wallPanelParts(zone)` (slats/boards/frames as boxes), `recessParts`, `ledRuns`, recess validation, price lines `wallPanel`/`recess`/`led`, `LED_STRIP_PER_M_KURUS` alias | new `scene-engine/src/wallTreatments.ts` (+ test, golden), `designZones.ts`, `cost.ts`, `runs/storagePrice.ts` | goldens for 4 styles × 2 widths; BLOCK tests; estimate shows lines; storage LED price unchanged |
| **10-2 Web render** | panel meshes (instanced slats, merged frames), lining with recess holes, shelves, `ledLook.ts` extraction, wash quads, `ledWashOpacity`, `builtInLedOn`, tracer handling | `three/DesignWallZones.tsx`, new `three/wallTreatmentMeshes.ts`, `three/ledLook.ts`, `storageInteriorLight.ts`, `render/renderMaterials.ts`, `render/buildRenderScene.ts` | unit tests for draw counts and opacity table; `__storagePerf`-style counter `window.__wallPerf` reports calls/tris; own Mac GPU screenshots (§8) |
| **10-3 Wall panel tool** | hub cards live, wall tool sheet (pick, span, height, style, finish, LED), phone layout, estimate line, hub list rows | `customDesignTypes.ts`, `CustomDesignHub.tsx`, new `editor/wallTool/*`, `designWallActions.ts`, `tr.json`/`en.json` | `WallTool.ui.test.tsx` covers create/edit/undo/LED; cards show only with both flags; phone screenshot at 375 px |
| **10-4 Niş, raf, TV duvarı, switch** | recess editor in the sheet, TV duvarı preset (combined undo with storage run), `group` delete, "Gizli LED" switch | `editor/wallTool/*`, `storage` create action, `defaultSpotsUi.tsx`/`StyleSheets.tsx`, `editor.store.ts` | ui tests for recess BLOCK messages, preset creates 2 zones + run in one undo, switch hides storage + wall LED |
| **10-5 E2E + validation** | one Playwright spec, perf numbers, validation doc | `apps/web/e2e/wall-treatments.spec.ts`, `docs/tasks/catalog/CV3-10-validation.md`, screenshots `CV3-10-after/` | spec green on the mirror CI; budgets in §7 recorded; owner checklist answered by screenshots |

Order: 10-0 → 10-1 → 10-2 ∥ 10-3 → 10-4 → 10-5. If the owner picks one feature first (Q2), 10-1..10-4 shrink to that feature.

### 10-0 as built (2026-12-01, branch `feature/cv3-09m`)

- Schema (`scene-schema/src/index.ts`): `WallPanelSchema {style SLAT|BOARD|FRAMED|FLAT, slatWidth/slatDepth/slatGap/backBoard, boardWidth/vGroove,
  railHeight/frameInset/moulding, finish, led TOP|BOTTOM|BOTH}` and `WallRecessSchema {id, from, to, bottom, top, depth 0.02–0.30, shelves 0–6, led: boolean,
  backFinish}`, both `.loose()`; `WALL_ZONE.panel`, `WALL_ZONE.recesses` (zod max 4). Superrefine codes: `WALL_PANEL_NEEDS_LINING`, `RECESS_NEEDS_LINING`
  (no `protrusion`; covers "never with `niche`"), `RECESS_ID_DUPLICATE`, `RECESS_BOTTOM_ABOVE_TOP`. `lighting.builtInLedOn?: boolean`.
- **No new `group` field**: every zone already has `ZoneBase.groupId` (display-only, same pattern); 10-4 uses it for the TV duvarı rows.
- Ranges, defaults and rule numbers live in one table, `WALL_TREATMENT_LIMITS` (`scene-schema/src/designZones.ts`); `BUILT_IN_LED_KELVIN = 3000` (owner Q4)
  is a constant, not a schema field yet. Style names are neutral geometry kinds; which card shows which style (Lambri / Duvar paneli, Q3) stays web copy.
- `designZoneProductIds` includes panel and recess-back finish products. Helpers `hasWallTreatment`, `sceneUsesWallTreatments`.
- Capability `wall-treatments-v1` appended last to `SCENE_CAPABILITIES` (flag `WALL_TREATMENTS_ENABLED`), required for a zone with `panel`/`recesses` or a set
  `builtInLedOn` (a treated zone also needs `design-walls-v1`). The web does **not** declare it yet (10-2/10-3 do once it renders), so such a design opens
  read-only on web today.
- API: env `WALL_TREATMENTS_ENABLED` (default false; `.env.example`, `infra/.env.production.example`, pinned by `design-flags-guard.spec.ts`),
  `features.wallTreatments` on the design read/save, check `assertWallTreatments` (engine `changedWallTreatments`: a new or changed treated zone or a new
  switch value; removal and unchanged content pass) → 422 `FEATURE_DISABLED {feature: 'wall-treatments-v1', flag}`; share copy refused while off.
  Stale client → 409 via the generic capability guard. OpenAPI and `api-client/src/schema.d.ts` regenerated.
- Engine stubs: `RECESS_OUTSIDE_ZONE | RECESS_OVERLAP | RECESS_TOO_DEEP | RECESS_OVER_OPENING | RECESS_NEEDS_LINING` in `DesignIssueCode` and messages; web issue
  texts (tr/en) added so `issues.test.ts` stays exhaustive.
- Not done here: `snapDesignZones` does not snap recess coordinates to 1 cm (only the zone's own); add it with 10-3 if the tool writes free values.

### 10-1 as built (2026-12-01)

- `scene-engine/src/wallTreatments.ts` (exported from the package): pure boxes in the WALL frame (`s` along the wall, `y` above the floor, `d` from the wall face
  into the room, lining = `0..protrusion`, panel front = lining front).
  - `wallPanelParts(zone, holes?)`: SLAT (optional 8 mm back board, çıtas centred, `n = floor((span+gap)/(width+gap))`), BOARD (16 mm boards from `from`, 3 mm
    V-groove, last board cut), FRAMED (16 mm back, 6 cm chair rail at `bottom + railHeight` only when the zone is taller, frames ≈ 60 cm wide of 4 mouldings per
    band), FLAT (18 mm sheet). Opening cut with 1 cm reveal (guard only: `resolveDesign` already drops a lining over an opening). `wallPanelDepth(panel)`.
  - `recessParts(zone)`: back face + evenly spaced 25 mm shelves. `ledRuns(zone)`: panel strip per lit edge over the span, recess strip `width − 2 × 2 cm` under
    the recess top, section `LED_STRIP` (8 × 16 mm), `kelvin: 3000`.
  - `wallTreatmentPrice(design)`: lines `wallPanel` (net face m² minus recesses × `WALL_PANEL_PER_M2_KURUS[style]`), `recess` (pieces + shelves, + build-out m²
    when the lining has no panel), `led` (integer mm × `LED_STRIP_PER_M_KURUS`); band ± `WALL_TREATMENT_SPREAD_BP`. All rates are placeholder constants marked
    `TODO(owner Q1)` (SLAT 2 200, BOARD 1 600, FRAMED 2 800, FLAT 1 200 TL/m², recess 3 500, shelf 600, build-out 900 TL/m², spread ±20 %).
- `runs/storagePrice.ts`: `LED_STRIP_PER_M_KURUS = 45 000` with `STORAGE_LED_PER_M_KURUS` as an alias (same value; storage tests unchanged).
- `resolveDesign`: recess rules run per recess on an applied lining (needs lining ≥ 10 cm → too deep (> protrusion − 1.8 cm) → outside the zone with 5 cm margin →
  over an opening → closer than 5 cm to an earlier recess). A failing recess is reported with `details.recessId` and left out; the lining stays (like
  `WALL_ZONE_NICHE_TOO_DEEP`). BLOCK for new/changed zones, WARNING when stored, through `designLayerIssues`; the API save refuses them like the other layer
  codes. `ResolvedWallZone` now carries `panel` and the applied `recesses` (only when present, so every existing golden is unchanged).
- `summarizeCost(..., {estimate})`: `estimate.walls = {lines, low, mid, high}` when the design has a treatment. **Not** added to `estimate.low/mid/high` (those
  stay kitchen + storage, byte-identical); 10-3 decides how the sheet shows it. `builtInLedOn: false` does not change prices.
- Tests: `wallTreatments.test.ts` (+ golden snapshot, 4 styles × 1.2 / 3.05 m), schema tests in `scene.test.ts` / `capabilities.test.ts`, API tests in
  `designs-capabilities.spec.ts` (409, 422 flag, stored stays saveable, features, `RECESS_TOO_DEEP` on save).


### 10-2 as built (2026-12-01)

- `three/ledLook.ts`: `LED_LOOK` + `createLedMaterial` moved here (re-exported from `storageInteriorLight.ts`; same numbers and material name, so the storage
  strip looks exactly as before, pinned by `ledLook.test.ts`), `setLedOn`, `builtInLedOn(lighting)` (absent = on), `ledWashOpacity(preset, mode)` (MOON /
  WARM_EVENING / DIM 0.6, else 0.25), the shared 1 × 64 wash gradient (a `DataTexture`, procedural, no canvas; 256 B) and `createLedWashMaterial` (additive,
  `userData.base` = opacity so the wall fade scales it). Storage: the switch darkens `interior.led` strips (and drops the LED part of the open-interior lift).
- `three/wallTreatmentMeshes.ts` (pure): per zone ONE merged static geometry each for the panel, the lining (face at the panel's back with recess holes, ends,
  top/bottom where visible, recess cavities, backs, shelves), the strips, the diffuser faces and the wash; recess backs with a `backFinish` get one geometry per
  finish. Metre UVs with U along a face's longer side (grain runs like the storage fronts) and `aEdge` (09r-2 edge band). **Merged, not instanced** (spec §7 allows
  either): one draw either way, the grain stays continuous across slats and the path tracer needs no instancing support. The panel is cut around openings and
  recesses through `wallPanelParts(zone, holes)` (1 cm reveal). Washes: TOP on the wall above a partial lining (on the ceiling for a floor-to-ceiling one),
  BOTTOM on the wall below a raised lining (on the floor otherwise), recess on its back; 25 cm, v = 0 at the strip.
- `three/WallTreatmentZone.tsx`, mounted by `DesignWallZones` for every treated zone (inside the wall's fade group): cabinet finish keys (`front.*` / `carcass.*`)
  use `createCabinetMaterial` (shared `grains` cache, relief, env map with the day/night strength, edge band); other finishes use the shell's `SurfaceMaterial`.
  A panel without a finish starts from `front.oak-light` (SLAT, BOARD) or `front.white-matt` (FRAMED, FLAT). Live cost per zone ≤ 4 calls (panel, lining, strips,
  wash; +1 per distinct recess `backFinish`); no shadow casting, no real-time light. Treated zones are left out of `wallFinishPieces` and the plain lining returns;
  a floor-to-ceiling treated lining keeps its structure (collision, skirting, picking) as an invisible pick box (`render: exclude`, `pick-box`).
- `window.__wallPerf` (dev or `?perf=1`): zones, calls, triangles, texture bytes. GPU check (3 zones: TV wall 3.4 m SLAT + 2 recesses + LED, half-height BOARD with
  TOP LED, FRAMED boiserie): 10 calls, 1 978 triangles, 256 B (§7: ≤ 16 calls / 18k tris / 0.1 MB).
- Render view (`buildRenderScene`): `userData.ledWash` meshes dropped (`excluded['led-wash']`); the hidden diffuser quad (`userData.ledDiffuser`, `render: keep`,
  only present with the switch on) becomes a `withGlow` emitter (GLOW_NITS × 3000 K) on the 16 mm face; the strip body (`userData.ledStrip`) loses its glow.
  `report.ledEmitters` counts them. Storage strips keep their 09r-6 behaviour.
- Web declares `wall-treatments-v1` (designs with treatments open editable; the API still gates writes by `WALL_TREATMENTS_ENABLED`).
- Screenshots `CV3-10-after/` (Chromium ANGLE Metal, 5374 dev server, design injected through the editor store; the API flags stay off, so nothing was saved —
  no PUT was sent): TV wall day / night / night with "Gizli LED" off, half-height walnut lambri day / night, FRAMED boiserie, lit recess close-up, phone 375 px.
  The Render view itself was not run on the GPU (needs a `VITE_RENDER` dev server); it is covered by `buildRenderScene.test.ts`.
- Known gaps: `builtInLedOn` has no UI yet (10-4). Review fixes (2026-12-01): SLAT çıtas stop `WALL_SLAT_LED_GAP` short of a lit edge (the strip was a
  dotted line between çıta tops); a floor-standing treated lining drops its structure skirting when it would cover a bottom LED or a recess below the
  skirting top (`treatedZoneDropsSkirting`); the Render view counts LED emitters as light (no "No light is on" note). Render view checked on the GPU
  (`CV3-10-after/review-render-*`).

### 10-3 as built (2026-12-01)

- Hub (`customDesignTypes.ts`, `CustomDesignHub.tsx`): `wainscot` = **Lambri** (SLAT, BOARD) and `wallPanel` = **Duvar paneli** (FRAMED, FLAT) get `tool: 'wall'` and a
  `wallFamily` (owner Q3); no TV duvarı card. Live only with `features.wallTreatments` **and** `features.designWalls` (the tool writes WALL_ZONEs, which the API
  gates by both); otherwise they stay "yakında" exactly as before. "Tasarımımdaki özel işler" lists one row per treated zone ("Lambri · Çıtalı · Duvar 1"),
  a tap reopens the tool on it. Store: `wallTreatmentsEnabled` (from the design read), sheet `'wallTool'`.
- Tool (`editor/wallTool/`): `wallTool.store.ts` (family, zone, re-pick, notice; no draft), `wallToolActions.ts`, `WallToolSheet.tsx` (non-modal, phone half
  ratio 0.55, the storage editor's sticky footer, 44 px targets, steppers). Step 1 is the plan picker limited to room walls (`KitchenPlanPicker roomWallsOnly`);
  a tap lays the family's first style, full height, over the wall's **longest stretch free of doors/windows and other wall zones** (a lining over an opening
  is dropped by the engine), lining = panel depth rounded up to the cm. Then style (2 picture chips per family), height (Tavana kadar / Yarım boy 90–120 cm,
  default 100), span (start/end ±5 cm, "Boşluğu doldur"), finish (cabinet keys from the shared `grains` cache), Gizli LED (Yok/Üstte/Altta/İkisi, 3000 K),
  "Duvarı değiştir", "Kaldır". Every edit is one `commitChecked` (exported from `designWallActions`, now with a notice sink) = one undo step; an undo of the
  creation returns to the wall step. The camera frames the zone above the sheet (`frameCamera`, like the storage editor).
- 1 cm snap (review): `snapDesignZones` snaps recess `from/to/bottom/top/depth` and the panel `railHeight` to 1 cm (a pair that would collapse keeps its
  values), and the panel's profile sizes (slat, board, inset, moulding) to **1 mm** (a 1 cm snap would turn a 15 mm çıta into 20 mm). Server and client both
  use it, so the API needs a restart to snap on save.
- Estimate (review): `estimate.walls` is shown **like the other build families**: its own cost-summary group "Duvar (tahmini)" (lines per panel / LED /
  recess with wall number and quantity, "Duvar toplamı" band), its own floating chip "+ Duvar ~₺X–Y tahmini" and the tool's footer line; never in the vendor
  grand total. It is **not** folded into `estimate.low/mid/high`: no screen shows that sum (everything goes through `familyBand`), so folding would only turn
  the kitchen band into a three-way difference and change the 10-1 goldens. Prices stay the placeholder constants (`TODO(owner Q1)`).
- Tests: `wallTool/WallTool.ui.test.tsx` (cards by both flags, create in one undo step and undo back to the wall step, style/height/span/finish/LED one commit
  each, move, remove, no free stretch), snap test in `scene-engine/src/wallTreatments.test.ts`. Screenshots `CV3-10-after/10-3-*` (ANGLE Metal, 5374 + API 3201
  with both flags; the design autosaved, PUT 200): hub, Lambri SLAT + top LED, Duvar paneli FRAMED, cost walls group, phone 390 px sheet.
- Not here (10-4): recess editor, TV duvarı preset, "Gizli LED" switch, `groupId` delete. The panel style parameters (slat width/gap, board width, rail) keep
  their defaults in the UI (schema fields exist).

### 10-4 as built (2026-12-01)

- **Niche editor** (`WallToolSheet` "Niş ve raf", actions in `wallToolActions.ts`): chips per recess + "Niş ekle" (max 4, then the button is disabled).
  The first recess deepens a thin panel lining to 15 cm; "Duvar önüne çıkma" chips 10 / 15 / 20 cm (a deeper recess follows a thinner lining);
  removing the last recess returns the lining to `liningFor(panel)`. A new recess is 60 × 60 cm at 90 cm above the zone bottom, centred in the
  widest gap (5 cm margins), depth = lining − 1.8 cm to the cm. Per recess: steppers for position from the panel's left (moves the pair), width,
  height above the floor (moves the pair), height, depth (±1 cm), shelves 0–6, a niche LED switch (3000 K), "Nişi kaldır". Every edit is one
  `commitChecked` (one undo step, 1 cm snap from 10-3); fit / overlap / depth are the engine `RECESS_*` BLOCKs shown with their tr/en issue text,
  the recess stays (like the other layer refusals). The steppers do not pre-clamp geometry, only the schema (depth 2–30 cm, shelves 0–6, ≥ 15 cm).
  No decor hosting inside recesses (owner Q6). Panel style sizes keep their defaults (10-4 does not call for them).
- **TV duvarı** (owner: a preset of the wall tool, no hub card): the wall step shows "Düzen: Tek lambri/panel | TV duvarı" (only with `customStorage`;
  choosing it reads the storage line catalogue). One wall pick: the storage `tv` run through `createStorage` (the flow's look, standard height and
  1.8 m width snapped to buildable widths, centred), a SLAT centre band over the unit (bottom = unit top + 10 cm, to the ceiling, `led: 'TOP'`,
  thin panel lining), and up to two FLAT side panels (≤ 1.0 m, or to the stretch end when < 40 cm would be left; 15 cm lining, one lit recess
  with 3 shelves). **Deviation from §4.4 (a): the centre is not a full-height 15 cm lining behind the unit** — the storage planner does not see
  wall linings (a run stands on the wall face; a lining behind it is `STRUCTURE_COLLISION` / `JOINERY_RUN_OVERLAP`), so the unit is planned
  first and the panels are laid around it. One undo step: the zones' commit and the storage commit are merged (the history entry between them is
  dropped); a storage refusal restores the state. Refusals: `tvLoading`, `tvUnavailable`, `tvNoRoom`. The zones share `groupId` (existing
  `ZoneBase.groupId`, no schema change): the tool shows a parts bar (Sol panel / Orta bant / Sağ panel) and "Hepsini sil" (zones only; the TV
  unit stays a storage run with its own card and row, said in the sheet); the hub lists one "TV duvarı · Duvar N" row. A raised band hides the
  height control (changing it would drop the band onto the unit).
- **"Gizli LED" switch** (`BuiltInLedControls` in `defaultSpotsUi.tsx`, lights sheet above "Lambalar", shown with any strip or while off): counts
  lit panel edges + lit recesses + storage modules with `interior.led`; `setBuiltInLedOn` (editor store) off writes `lighting.builtInLedOn: false`,
  on removes the key; one commit; prices unchanged. Rendering reuses 10-2 (`ledLook.builtInLedOn` read by the wall zones and `StorageItemMesh`).
- Tests: `wallTool/WallTool.recess.ui.test.tsx` (niche add/lining/shelves/LED/remove, `RECESS_TOO_DEEP` / `RECESS_OUTSIDE_ZONE` texts, cap,
  TV duvarı 3 zones + 1 run in one undo + undo, Hepsini sil + hub row, catalogue not ready, switch). Web typecheck 0.
- Screenshots `CV3-10-after/10-4-*` (ANGLE Metal, web 5374 + API 3201 with both flags; real UI clicks; "Kaydet" → PUT 200): lambri with 2 lit
  niches, TV duvarı preset (sheet), day, night with Gizli LED on / off, lights sheet switch, phone 390 niche editor (no target < 44 px, the last
  control clears the sticky footer at full scroll). Console: only the pre-existing three.js / `GL_INVALID_OPERATION` warnings (72 already in the
  empty room, none added).
- No package or API change: no server restart needed.

### 10-5 as built (2026-12-01)

- **Review fixes (10-4)**: a TV duvarı part cannot change wall on its own ("Duvarı değiştir" hidden on group parts, `moveTreatment`
  refuses a zone with `groupId`), and a side panel's span stops at the group's raised centre band, i.e. at the TV unit (the clamp is in
  `setTreatmentSpan`; "Boşluğu doldur" on a part fills only the free stretch it stands in). The niche steppers clamp to the panel less
  its 5 cm margin (a move keeps the size) and the depth stepper to the lining (`recessMaxDepth`), so `RECESS_OUTSIDE_ZONE` /
  `RECESS_TOO_DEEP` only show for stored data past those limits (the next edit shows the text; the depth stepper brings it back).
- **E2E**: `apps/web/e2e/wall-treatments.spec.ts`, desktop + `iphone` (added to the iphone project's `testMatch`; the Pixel `mobile`
  project skips it, like the storage shelf-hosting spec): hub cards live, Lambri SLAT half height + LED top, a niche with 2 shelves,
  TV duvarı in one undo step (undo/redo), Gizli LED off/on through the lights sheet, `__wallPerf` against §7, save + reload keeps
  everything (zones equal to the saved ones, the run, `builtInLedOn: false`). Both projects pass (web 5374 + API 3201).
- **Budget** (`CV3-10-validation.md` §3): 4 zones = 16 calls (at the cap), 2 022 tris (cap 18k), 256 B texture; per zone ≤ 4 calls,
  panel ≤ 1 320 tris, lining ≤ 52, LED 14. Gizli LED off: 12 calls. The spec asserts the per-zone and room limits.
- Replaced from §8: the night-screenshot diff is the `__wallPerf` wash drop (the look was checked on the GPU in 10-2 / 10-4).
  Not run here: the mirror CI and a real iPhone frame rate (owner round). No package or API change: no server restart.

## 7. Performance budget (adds to CV3-09r §5)

| Per wall treatment zone | Calls | Tris | Textures |
|---|---|---|---|
| Panel (any style) | 1 (instanced / merged) | ≤ 3k | shared `grains` key (no new maps) |
| Lining + recesses + shelves | 1 | ≤ 1.5k | same key |
| LED strips + wash | ≤ 2 | ≤ 200 | 1 shared 1 × 64 gradient |

Room cap: 4 treatment zones visible, ≤ +16 calls, ≤ +18k tris, ≤ +0.1 MB texture. Same geometry and look on phone. Fallback order if
the phone gate fails: frames to 2-segment mouldings → slats merged per wall into one static geometry (no instancing) → wash quad
1 per zone → textures 128² (09r order). No real-time light is added at any tier.

## 8. Test plan

- Unit (engine): schema bounds and superrefine; capability detection; `wallPanelParts` counts per style (pitch math, cut around an
  opening); recess BLOCKs; LED metres (panel span, recess width); price lines and the shared LED constant; storage price golden unchanged.
- Unit (web): `ledWashOpacity` table; `builtInLedOn` hides glow (storage + wall); draw-call count per zone ≤ budget; tracer swap
  (`userData.ledWash` removed, emitter on diffuser); wall tool sheet edit/undo; hub cards by flag.
- API: scene save with the new fields when the flag is on; 409 for a stale capability header; flag off → save of a scene with `panel` refused
  the same way as other gated content.
- Playwright (one spec, `wall-treatments.spec.ts`): hub → Lambri → pick wall → half height, SLAT, LED TOP → estimate shows panel + LED lines
  → add a niche with 2 shelves → save → reload → zones and LED are back → toggle "Gizli LED" off → night (MOON) screenshot diff is darker
  on the wall band. Runs at desktop and 375 px.

## 9. Visual checklist (done by the implementing agent on the Mac GPU, not handed to the owner)

1. Lambri SLAT oak, full height, day and night: slats read as relief (shadow lines), grain matches a wardrobe in the same oak.
2. Lambri half height (1.0 m) with paint above: clean top edge, skirting cut.
3. Duvar paneli FRAMED white lake: mouldings even, frames cut around a door.
4. Gizli LED TOP at night: warm wash on the wall above, strip itself not visible from standing eye height.
5. Niş 15 cm with 2 shelves and LED: back lit, shelves not floating, front board thickness visible.
6. TV duvarı preset: centre slat band, side recesses, TV unit in front, nothing overlaps (collision).
7. Render view of shots 4 and 6: no fireflies on the strip, wash gone, bounce light on the wall.
8. Phone 375 px: same look as desktop for 1, 4, 6; sheet usable one-handed.
9. "Gizli LED" off: storage LED and wall LED both dark, prices unchanged.

## 10. Owner questions

**Decided 2026-12-01 (Dilara: "the proposals are fine"):** (2) order Lambri + Duvar paneli with LED first, then niş/raf, then TV duvarı;
(3) Lambri = SLAT/BOARD, Duvar paneli = FRAMED/FLAT; TV duvarı is a preset inside the wall tool, not its own hub card; (4) 3000 K only
in v1; (5) the old joinery boxes stay for now (revisit after ship); (6) decor in niches later, not v1; (7) no photo references — tune
defaults ourselves. Still open: (1) real prices — placeholders stay, marked `TODO(owner Q1)`, montaj not a separate line until answered.

1. **Prices** (placeholders until answered): lambri SLAT / BOARD per m² (placeholder 2 200 / 1 600 TL), Duvar paneli FRAMED / FLAT per m²
   (2 800 / 1 200 TL), niche per piece (3 500 TL), shelf per piece (600 TL), build-out per m² (900 TL), LED per metre (450 TL, same as
   storage)? Montaj included or a separate line?
2. **Which first?** Recommended: Lambri + Duvar paneli with LED (both cards are waiting), then niş/raf, then TV duvarı.
3. **Card mapping.** The hub copy puts "Çıtalı" under Duvar paneli; the brief says çıtalı becomes lambri. Proposed: Lambri = slats and
   boards (çıtalı / ahşap lambri), Duvar paneli = framed and flat panels (boiserie). OK, and should "TV duvarı" be its own card?
4. **LED colour**: only 3000 K warm in v1, or offer 4000 K / RGB?
5. **Joinery boxes** (`tv-unit`, `shelving` in the "Duvar" sheet): hide them once this ships?
6. **Items in niches**: should decor be placeable inside a recess/shelf in v1, or later?
7. **Look references**: 2–3 photos per style (slat pitch, boiserie frame size, niche LED) you like, to tune defaults.

## 11. Migration and deploy

No DB migration (scene JSON, `schema.prisma:1907`; no table change). Deploy items for Ulaş: env `WALL_TREATMENTS_ENABLED` (off until the owner
round), and `DESIGN_WALLS_ENABLED` must be on where the tool is offered. Capability `wall-treatments-v1` ships with 10-0 before any writer.

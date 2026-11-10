# CV2-21: layered curtain rods (korniş up to 3 layers, one curtain per layer)

Status: rev 6 (2026-11-10). 21a to 21c are built; the 21d R11 check failed and the owner chose option B (the editor splits the panels at load time, §4.4). Earlier status: rev 5 (re-review text fixes N1–N4 and P1–P3 applied), rev 4. The architect review of rev 2 (R1–R12, optional O1–O7) is applied; §10 lists where. Owner answers are in
§8. Base: line refs refreshed against `origin/main` c4bd444f (PR #103), which is merged into this branch. Ready for re-review.
ClickUp: under z8tj1hpghn (doors, windows, curtains as products bound to openings). Related: z8tj1hpgxy (stretch) and G4 (sold rails).
Owner request (2026-11-10): "Korniş'i max 3 katmanlı şekilde ayarlayabilmeliyiz, her bir katmana bir adet perde takılabilmeli eğer
istenirse. Bu da perdelerin arka arkaya takılabilmesi ve bunun editörde düzgün bir şekilde görünebilmesi gerekiyor."
In short: a rail can have 1–3 layers, each layer can hold at most one curtain (optional), curtains hang one behind another, and the
editor draws this correctly.

## 0. Summary

- The rail stays what it is today: a scene-level fitting (`scene.curtainRails`), not a catalogue product. It gains an optional
  `layers` array (1–3 entries, index 0 = back, next to the window). Each entry can name **one** curtain item and store an open fraction.
- Layer `k` hangs `CURTAIN_RAIL_STANDOFF + k × pitch` from the wall. The pitch is 0.09 m for a ceiling korniş and 0.10 m for a wall rail.
  Layer 0 stays exactly at today's 0.22 m, so every existing curtain keeps its pose.
- Scene side: no DB change, only one optional rail field. Catalogue side (owner Q4): one new 1:1 table `product_curtain_specs` holds a
  real curtain type (`SHEER`/`DRAPE`/`BLACKOUT`, §3.5). Its migration backfills the 33 live G3a curtains with a frozen list. The
  vendor and admin panels can set the type.
- The scene field needs a new scene capability key `curtain-layers-v1` behind a new flag `CURTAIN_LAYERS_ENABLED`, because an older
  client would strip `layers` when it saves.
- Scenes **without** `layers` behave byte-for-byte as today, flag on or off.
- Geometry, validation and daylight are driven by the data: a stored `layers` renders and validates with the flag off too.
- The flag gates only the UI and new or changed layer writes (§3.1 R3).
- Rendering: one rod or track per layer on shared brackets. Deep generated folds (measured 9.8–13.5 cm) are compressed per rail along z
  so neighbouring layers never intersect. The transparent tül gets a render order per layer. Daylight on layered rails combines layers by role and open
  fraction. Legacy rails keep exactly today's 0.35.
- Editor: a "Katmanlar" block on the rail card with one row per layer (add, change, remove, move forward or back, open or closed),
  layer chips on the selection toolbar, and front layers fade while a back curtain is selected.
- Sold korniş products (single, double and triple track, rustik), priced per metre, are a later step (21f, with G4). v1 rails stay
  unpriced, as today.

## 1. Current model (verified on `origin/main` 7e86d9a3)

### 1.1 Scene schema (`packages/scene-schema/src/index.ts`)

- **Rails are scene geometry, not items.** `CurtainRailSchema` (:433-440) has these fields: `id`, `wallIndex`, `offset`, `length` (≤ 20),
  `height` and `mount` (`CEILING`/`WALL`, absent = WALL, :431). `SceneDocument.curtainRails` is optional (:626).
  - `CurtainRailSchema` is a plain `z.object`, so unknown keys are stripped. An older client therefore silently drops any new rail field
    when it saves.
  - A rail has no product, no price and no layer concept.
- **Curtains are ordinary `PlacedItem`s of category `perde`** with anchor `WALL`. Fields used: `position`, `rotationY`, `wallIndex`.
- **No item field links a curtain to its rail.**
  - Membership is implicit: `railAt(rails, wallIndex, along)` (`curtainRails.ts:279-290`) checks whether the curtain's centre along its
    wall falls inside a rail span.
  - 16d0 deliberately dropped an `openingId` on curtains (`CV2-16d0-openings-rebase.md:103`, `:273`).
- **Params and host fields exist but are unused for curtains.**
  - `PlacedItem.params {width, depth, height, open}` (:321-329) and `PlacedItem.host {kind:'RAIL', railId} | OPENING | WALL` (:335-354)
    are in the schema (CV2-16e0a).
  - They are gated by capability keys `item-params-v1`/`item-host-v1` and the flag `ITEM_PARAMS_ENABLED`, which defaults to false
    (`apps/api/src/config/env.schema.ts:33`).
  - The web does not declare them as supported (`apps/web/src/editor/editor.api.ts:258`).
  - `params.open` needs `paramSpec.openEnabled` (`packages/scene-engine/src/paramValidation.ts:68`).
  - No curtain has a param spec, and the stretch kit renderer (16e0c/d) is not on main. So **width, fullness and open state cannot be
    stored per curtain today.**
- **Capabilities.**
  - `SCENE_CAPABILITIES`, `SCENE_CAPABILITY_FLAGS` and `requiredSceneCapabilities` are in `packages/scene-schema/src/capabilities.ts:9-61`.
    `requiredSceneCapabilities` only looks at `items`, `kitchenRuns` and `compositions`.
  - The API refuses with 409 `SCENE_CAPABILITY_REQUIRED` and 422 `FEATURE_DISABLED` (`apps/api/src/rooms/designs.service.ts:684`, `:751-790`).

### 1.2 Engine (`packages/scene-engine/src`)

- **Rod line.** `CURTAIN_RAIL_STANDOFF = WINDOW_SILL_INWARD_REACH + 0.1` = 0.22 m (`curtainRails.ts:17`; sill reach 0.12, `geometry.ts:334`).
  - Overhang is 0.15 per side and above the head (:19).
  - A ceiling korniş's rod is `ROD_DROP` 0.04 under the **lowest local ceiling sampled along the rod line at the standoff**
    (`railLocalCeiling` :55-89, `railHeight` :170-175).
- **Hanging.**
  - `curtainOnRail` (:336-350) centres a curtain at the standoff, keeps it whole on the rail (`curtainCentreOnRail` :323-328) and sets
    `y = rod − height`.
  - Products are never scaled. The GLB origin is bottom-centre with z-centre on the rod line (G3a §9.4).
- **Ownership.**
  - `railForOpening` (:183-218) builds a rail of window + 2 × 0.15. `railOverOpening` (:228-242) and `openingOfRail` (:124-141) apply
    one rail per opening, with the window/door rules of CV2-16g1b-3.
  - `openingTakesCurtainRail` (:99-105) excludes plain openings and SURFACE barns.
- **Validation (`validation.ts`).**
  - `CURTAIN_NOT_ON_RAIL` is a BLOCK for a wall curtain with no rail (:760-768). A non-WALL curtain also gets it, as a WARNING for an
    unchanged legacy item (:1187-1195).
  - `CURTAIN_NOT_ON_WINDOW` is a WARNING (:739-759).
  - The expected wall distance for a curtain on a rail is exactly `CURTAIN_RAIL_STANDOFF` (`wallCentreDistance` :166-178, used at
    :708). Anything else is `WALL_ITEM_DETACHED` (WARNING, :716-724).
  - A curtain is exempt from its own window's frame collision (:776-797).
- **Two curtains on one rail are allowed but physically coincide.**
  - `wallPairLayered` (`wallItemChecks.ts:33-48`, commit 88c25450 in PR #102) exempts window dressing (`perde`, `kornis`, `stor`, `tul`,
    :17) from the wall-overlap BLOCK. Its comment notes that tül behind blackout is normal and that the 2026-11-10 deploy check found
    such designs.
  - Both curtains still get the **same** pose: the same standoff 0.22 and the same rod. Their meshes interpenetrate and z-fight.
  - There is no refusal and no depth separation.
- **Height.** `perde` is ceiling-hung (`mountRules.ts:39`), so its height is not adjustable. `pinnedHeight` hangs it from the rod
  (:106-121).
- **Opening edits.**
  - `reconcileOpeningBindings` (`openingBindings.ts:33-141`) moves or resizes a rail with its window or door.
  - Curtains hung on it move along by the same delta, keeping their own wall distance (:129-137).
  - Rails are copied with spread (`{ ...rail, offset, length }`), so extra rail fields survive. The server fan-out to other designs runs
    the same pure function.
- **Daylight.**
  - `WINDOW_FILL_CURTAIN_FACTOR` = 0.35 (`lighting.ts:724`) applies once if *any* curtain covers the opening (`curtainCovers` :879).
  - Sheer and drape are not distinguished, and there is no open state.

### 1.3 Web editor (`apps/web/src/editor`)

- **Store (`editor.store.ts`).**
  - `addCurtainRail` (:4588-4607) adds one rail per opening and refuses overlap.
  - `setCurtainRailLength`, `setCurtainRailMount` and `setCurtainRailHeight` (:4608-4671).
  - `removeCurtainRail` (:4672-4688) deletes the curtains on the rail in the same undo step.
  - `hangCurtains` (:869-899) re-hangs every curtain at the standoff.
  - `curtainPlacement` (:988-1022) puts a new curtain on the nearest rail. When none is given, it uses the first empty rail. A bundle's
    curtains are spread **side by side** along one rail (`slot {index, count}`).
  - `curtainsOnRail` (:963).
  - Duplicate (`findDuplicatePlacement` :1991, curtain branch :2036-2043) offsets the copy *along* the rail.
  - Replace (`computeReplacement` :2688, :2731-2738).
  - Drag (`moveItem` :4161, task-64 wall clamp :4231-4249, curtain snap :4250-4265).
- **Rendering.**
  - A wall rail is one 24 mm rod with spherical finials and 2 brackets (`three/RoomShell.tsx:1453-1488`).
  - A ceiling korniş is one 26 × 34 mm track with brackets every ~1 m (`three/CeilingKornis.tsx:8-92`).
  - Curtains are plain GLBs (`three/PlacedItemMesh.tsx`). Glass detection (`isGlassMaterial`, :882-889) turns off shadows for the tül
    (BLEND, alpha 0.85).
  - There is no render-order or depth handling between curtains.
- **Picking.**
  - Desktop raycasts the first hit, so a curtain behind another is not reachable in 3D.
  - Touch picks by bounding box (`PlacedItemMesh` clone, :862). Two stacked curtains share almost the same box.
  - There is no "select the one behind" gesture.
- **UI.**
  - `CurtainRailControls` (`sheets/StyleSheets.tsx:633-765`) on the window card handles add (ceiling or wall), mount chips, length and
    height (cm), and remove with a confirm.
  - Copy lives in `i18n/locales/tr.json` `editor.curtainRail.*` (:3879-3895), for example "Korniş ekle (tavan)" and "Rail ekle (duvar)".

### 1.4 Catalogue and generator

- **`perde`.**
  - 33 G3a products: 11 look × colour SIZE families × widths 140/200/280, all 250 cm long. A pair is one product, and no product contains
    a rod.
  - Description: "Ray dahil değildir." Panels cannot be positioned separately (`CV2-16g3a-validation.md` §6-7).
  - Plus the demo-seed `perde` products (lal-ev: blackout, tül, desenli; `apps/api/prisma/seed/buildingElementModels.ts:596-603`).
  - Curtains have **no** `product_opening_specs` row (`openingSpecOf` returns null for `perde`). Doors and windows only
    (`schema.prisma:661-678`).
- **Measured G3a depth (frozen receipts, `measured.outer.depth`).**
  - tül şantuk 0.101–0.106, kruşe tül 0.125–0.129.
  - keten fon 0.098–0.105, kadife fon 0.112–0.135.
  - `rodOffsetZ` −0.003…−0.010.
  - Triangles 4k–21k per pair.
  - Generator: `tools/catalog-cv216/blender/gen_textile.py` (fold depth by pile :315, z-recentre and `rodOffsetZ` :922).
- **`kornis`** ("Korniş ve Perde Rayı", `apps/api/prisma/seed/catalog-v2-tree.json:2004-2026`).
  - The category exists (role `opening`, mount wall, `category-placement-v1.json:1146`), but **no product is in it**.
  - Sold rails were planned for G4/16d3 as `curtainRails[].productId` behind 16x (`CV2-16g-realistic-openings-textiles.md:30,221`;
    `CV2-16d0-openings-rebase.md:269-277`).
- **`stor`** ("Stor ve Jaluzi") also has no products yet.
- **Soft hosts (PR #102, `softHost.ts`, `category-soft-host-v1.json`).** These are for cushions on sofas and beds and do not touch
  curtains. PR #102's only curtain effect is the layered-pair exemption above.
- **AI.** The proposal pipeline allows one curtain per window (`apps/api/src/ai/propose/slots.ts:279-281` `ONE_CURTAIN_PER_WINDOW`,
  `pipeline.ts:1080-1083` `WINDOW_FULL`).

### 1.5 Answers to the explicit questions

| Question | Today |
|---|---|
| Does a curtain include its rod? | No. A rod is a scene rail drawn by the engine; rings and hooks are in the curtain GLB. |
| Are rods separate products? | No. The `kornis` category is empty; rails are free scene fittings. |
| Where are width, height, fullness and open state stored? | Width and height are the product's fixed dims (SIZE family). Fullness is product data (`params.fullness` in the import sources, description text). There is no open state. `params.width/open` exist but are flag-gated and unused. |
| How do two curtains on one window interact? | Both are allowed (no BLOCK since PR #102). Both hang on the same rod line at 0.22 m, so the meshes intersect and z-fight. A bundle spreads them side by side instead. AI places only one. Daylight counts "curtained" once. |

## 2. Domain (interior-architecture norms used here)

- **Layer order from the window outward.**
  1. Tül, sheer or voile (privacy by day, light diffusion).
  2. Fon or drape, or blackout (closing at night, darkening).
  3. Optionally a front decorative layer: a second fon for a "kruvaze" look, a valance or fırfır, or a thin decorative sheer in front.
  - A stor or jaluzi sits *inside the reveal or on the frame*, not on the korniş, so it is **not a layer** (OPENING host, 16e0 §5, later).
  - Turkish usage: "çift kanallı korniş" (tül + fon) is by far the most common, "üç kanallı" is less common.
- **Hardware.**
  - Ceiling track ("tavan rayı", aluminium U profile, gliders every 8–10 cm): single, double or triple channel. The channels sit 3–6 cm
    apart on one profile, or separate tracks sit 6–9 cm apart on shared clips.
  - Wall rod ("rustik", 16–28 mm, mostly 25 mm, with finials): double and triple brackets with 8–12 cm between rod centres.
  - Bracket projection: 8–15 cm to the first rod.
- **Spacing used here.**
  - Layer pitch is **0.09 m for ceiling tracks and 0.10 m for wall rods**.
  - This is deliberately wider than the bare channel spacing (5–6 cm in `CV2-16r-realism-brief.md:92`). The generated folds are 10–13.5 cm
    deep peak to peak (§1.4), and real fabric compresses where our meshes would intersect. §4.2 compresses folds for the rest.
- **Rod line from the wall.**
  - Engine standoff 0.22 m for the back layer, kept because it clears the sill (0.12) and window handles.
  - Front layers sit at 0.31/0.40 (ceiling) or 0.32/0.42 (wall).
  - Known limitation: a typical Turkish "perde kutusu" ceiling pocket of 15–20 cm cannot hold this geometry. Ceiling pockets are out of
    scope.
- **Rod length vs window width (stack-back).**
  - Rod length = window width + 15–25 cm per side for a sheer, and 20–30 cm per side for a heavy fon, so the open stack does not cover
    the glass. Today's rail is window + 15 cm per side.
  - v1 keeps that default and shows a hint when a fon is added (§5.4). It never resizes a rail on its own.
- **Height.** All layers share one rod height: tracks on one profile, or rods on one bracket. The hem is 1–2 cm above the floor (G3a).
- **Brackets.** Wall rods: end brackets 10–15 cm in from the finials, intermediate brackets every ≤ 1.2 m (≤ 1.0 m with 2–3 layers).
  Ceiling tracks: clips every ≤ 1.0 m (≤ 0.8 m with 2–3 layers).
- **Curtain width vs rail.** A pair's hung width should cover the rail span (the window plus stack-back). With fixed widths
  (140/200/280) we pick the nearest family member (§3.3). True fit comes with stretch (G5/16e0).

## 3. Data model

### 3.1 Scene schema (the only schema change; no DB migration)

```ts
/** CV2-21: one layer of a rail; index 0 is the back layer (next to the window). */
export const CurtainRailLayerSchema = z.object({
  /** The curtain item hanging on this layer; absent = empty layer. */
  itemId: z.string().min(1).max(64).optional(),
  /** 0 = closed (drawn across), 1 = fully open (stacked to the sides). Absent = closed. Step 21d. */
  open: z.number().min(0).max(1).optional(),
}).strict();

export const CurtainRailSchema = z.object({
  ...existing fields...,
  /** CV2-21: 1–3 layers, back to front. Absent = legacy single layer (today's behaviour, see 3.2). */
  layers: z.array(CurtainRailLayerSchema).min(1).max(3).optional(),
}).refine(unique non-empty itemIds within the rail, { path: ['layers'] });
```

- **Layer slots live on the rail, not on the item.** The rail holds the curtain reference.
  - "One curtain per layer" then holds by construction (one `itemId` per slot).
  - `PlacedItem` gets no new key, which follows the 16d0 rule that curtains carry no rail or opening id.
  - Rail membership stays overlap-based (`railAt`), as 16e0 §2.4 requires. The slot only picks the layer.
  - Precedent for an id reference from a scene record to an item: `lighting.fixtureItemId` and `lighting.defaultSpotIds` (index.ts:635-645).
    A dangling id is tolerated (the slot counts as empty) and cleared on the next edit.
- **Pitch and standoff are not stored.**
  - New constants `CURTAIN_LAYER_PITCH = { CEILING: 0.09, WALL: 0.10 }` in `curtainRails.ts`.
  - `railLayerStandoff(rail, k) = CURTAIN_RAIL_STANDOFF + k × pitch(railMount(rail))`.
  - A later sold-rail product may override the pitch (21f).
- **Capability.**
  - `SCENE_CAPABILITIES` gains `curtain-layers-v1`, required when any rail has `layers`. `requiredSceneCapabilities` takes `curtainRails`
    in its `Pick`, and every caller already passes a whole scene.
  - `FeatureFlagKey` gains `CURTAIN_LAYERS_ENABLED`. The API env default is false and the flag reaches the web as
    `design.features.curtainLayers`, as `itemParams` does.
  - `DesignsService` gets `assertCurtainLayers`: new or changed `layers` (compared by rail id with the stored scene) with the flag off
    gives 422 `FEATURE_DISABLED {feature:'curtain-layers-v1', flag:'CURTAIN_LAYERS_ENABLED'}`. Removal-only changes are not flag changes (below).
  - **Not flag changes** (option a): removal-only edits. These are clearing a slot's `itemId`, dropping a slot (shrinking `layers`),
    removing `layers`, or removing the rail. A design with stored layers stays editable and cleanable with the flag off.
  - **Flag changes**: a new rail with `layers`; a slot that newly names an item or names a different item; a grown `layers`; a changed
    `open`.
  - API e2e covers each case.
  - The web adds the key to `SUPPORTED_SCENE_CAPABILITIES`.
  - Deploy order is API first, then web. After the first write the API is not rolled back below this release, the same rule as 16e0 §2.5.
- **Why not `host:{kind:'RAIL', railId, layer}`?** It would tie the feature to `ITEM_PARAMS_ENABLED`, which stays off until stretch
  ships. It would also allow two items on one layer, needing a cross-item uniqueness check. When G5 turns stretch on, a curtain may carry
  `host:{RAIL}` *in addition*, and the rail slot stays the layer authority.

### 3.2 Backward compatibility and migration (no breaking change, no server rewrite)

| Stored scene | Meaning | Behaviour |
|---|---|---|
| Rail without `layers` | Legacy single layer. Every curtain on the rail hangs on layer 0 at 0.22, any number of them, exactly as today. | Rendered, validated and saved unchanged. No capability needed. |
| Rail without `layers` and ≥ 2 curtains overlapping along it | Legacy stack (z-fights today) | Loaded unchanged and never rewritten on load. When the flag is on, the rail card shows "Bu kornişte üst üste {{count}} perde var." with the button **"Katmanlara ayır"**. The first edit of that rail in the layer UI does the same split (§3.4). With the flag off, nothing changes. |
| Rail with `layers` | Explicit | §3.3 / §4 |

- The split (`splitLegacyStack`, pure engine) works as follows.
  - **O5: only the overlapping stack is split.**
    - Group the rail's curtains into clusters that overlap along the rail.
    - Only a cluster of ≥ 2 curtains, a real stack, is layered: ordered by role rank (SHEER, BLACKOUT, DRAPE), then by product name,
      and assigned to layers 0..n−1. A cluster of more than 3 curtains leaves the extras unassigned.
    - Side-by-side curtains (single-curtain clusters, e.g. a legacy bundle spread) stay exactly where they are, unassigned, on the
      layer 0 line.
    - A rail with no stack gets no split button.
    - Test: a stack of tül + fon next to a separate bundle curtain gives the tül and fon two layers; the bundle curtain's pose is
      unchanged and no warning appears.
  - Re-hang everything (`hangCurtains`).
  - It is one undo step and makes the design dirty, so the user saves it.
- The server never splits: not on load, not in the opening fan-out, not in AI merges. `reconcileOpeningBindings` already preserves
  `layers` through its spread copies; a test pins this.
- Old clients cannot strip `layers`: they get 409 `SCENE_CAPABILITY_REQUIRED` and open the design read-only (existing path).

### 3.3 Engine rules (`packages/scene-engine/src/curtainRails.ts`, `validation.ts`, new `curtainLayers.ts`)

- **`effectiveLayers(rail)`** returns `rail.layers ?? [{}]`.
- **`layerOfCurtain(scene, railId, itemId)`** returns the slot index, or null for an unassigned curtain. An unassigned curtain on a
  legacy rail hangs at 0.22 as layer 0.
- **Hanging.** `curtainOnRail(rail, wall, along, height, rod, width, layer = 0)` uses `railLayerStandoff(rail, layer)`.
  - Every caller passes the slot index (`layerOfCurtain`).
  - Engine callers:
    - `openingBindings.ts:127` (reconcile and server fan-out);
    - `layout/candidates.ts:394` (AI solver);
    - the test scenarios `windowRailScenario.ts:87,113` and `windowDoorRailScenario.ts:73`.
  - Editor callers: `hangCurtains` :869, `curtainPlacement` :988, `findDuplicatePlacement` :2043, `computeReplacement` :2737, and
    `moveItem` :4254.
- **`wallCentreDistance` gets a new signature (R1).**
  - It is `wallCentreDistance(dims, scene, item, along)`. It resolves the rail (`railAt`) and the item's slot (`layerOfCurtain`) and
    returns `railLayerStandoff(rail, layer)` for a curtain; other items are unchanged.
  - The old `(dims, rails, wallIndex, along)` form is removed, so tsc finds every caller.
  - Callers that must move to it:
    - `validation.ts:708`;
    - `wallReproject.ts:253` (`reprojectWallItems`, uses the old rail's along);
    - `wallReproject.ts:297` (`repairDetachedWallItems`). That one runs on **every load**; with the old signature it would pull every
      front-layer curtain back to 0.22.
  - The doc comment at `wallReproject.ts:272` is updated.
- **Other users of `CURTAIN_RAIL_STANDOFF` become layer-aware.**
  - `layout/scoring.ts:182`: the AI solver's curtain strip reach uses the frontmost occupied layer's standoff plus half the depth.
  - `recessCeiling.ts:374-392` `ceilingRailSegments`: one segment **per layer track** (R2).
  - `CeilingKornis.tsx:58-60` and `RoomShell.tsx:1463,1482-1483`: per layer, §4.1.
  - `curtainRails.ts:59-60` `railLocalCeiling`: every layer line, below.
- **O7: task 64 structure clamp (PR #103, on `origin/main` c4bd444f), confirmed.**
  - In `moveItem` the wall-item clamp (`editor.store.ts:4231-4249`) runs **before** the curtain snap (:4250-4265).
  - The clamp may shorten a curtain's *along* move at a column or interior wall: `blockedWallSpans` with `size.depth`, then
    `clampAlongClear`. The snap then re-hangs the curtain on its rail (`curtainOnRail`, standoff and rod), so the snap is unaffected
    and stays authoritative for z and y.
  - `nearestMountWall`'s new `usable` filter (`wallMount.ts`) is not on the curtain path.
  - 21c change: for a curtain on a layered rail, the clamp's reach becomes `railLayerStandoff + depth/2` instead of `size.depth`, so
    a column standing 0.3 m off the wall also stops a front-layer curtain.
  - Test: a front-layer curtain dragged into a column stops at it and stays on its layer line.
- **Load and edit round-trips (R1 tests).** A front-layer curtain keeps its pose (x, z unchanged within 1e-9) through each of:
  - `load()` (incl. `repairDetachedWallItems`);
  - `relevelForRoom`;
  - a window move through `reconcileOpeningBindings` (editor and server fan-out);
  - `reprojectWallItems` after a wall-length change.
- **Recessed spots vs layer tracks (R2).**
  - `ceilingRailSegments` (`recessCeiling.ts:375`, used at :432 and :558) returns one segment per layer track, so the existing
    `recess-overlap` and clearance rules see the front tracks too.
  - The editor refuses adding a layer to a ceiling korniş when the new track would cross an existing recessed spot. Message
    (`editor.curtainRail.layers.recessBlocked`): "Yeni katmanın rayı tavandaki bir spotun üzerinden geçiyor. Önce spotu taşıyın."
  - The same refusal applies to switching a 2–3 layer rail from WALL to CEILING when any of its tracks would cross a recessed spot
    (P1). It uses the same message.
  - Test: a 2→3 layer change over a spot is refused, and with the spot moved it is accepted. A WALL→CEILING switch of a 2-layer rail
    over a spot is refused.
  - **Step split (21a review).** 21a delivers the engine side: `ceilingRailSegments` emits one segment per track and `recess-overlap`
    is reported once per rail per guest. **21c carries the refusals** ("adding a layer refused over a spot", the WALL→CEILING switch) and
    their store tests, because the actions that add a layer or switch the mount are 21c.
- **Ceiling.** `railLocalCeiling` samples the rod lines of **all** layers (back and front standoffs) and takes the minimum. A dropped
  ceiling edge between the back and front tracks then lowers all of them together: one profile, one height.
  - **O2: consequence.** Going from 1 to 2 or 3 layers can **lower the rod**, when a front line runs under a lower ceiling area (a
    dropped border or ceiling frame).
    - The existing back curtain then moves down with it, through `hangCurtains`. It may stand on the floor if the rod drops below its
      height (`curtainOnRail` clamps y at 0).
    - This is intended (one profile, one height). The layer-count change shows a one-time notice when the rod height changes:
      "Ön katmanın rayı daha alçak bir tavanın altına denk geliyor; korniş {{cm}} cm aşağı indi."
    - Test: with a dropped area edge between the 0.22 and 0.31 lines, 1→2 layers lowers `railHeight` and the back curtain's y by the
      same amount, and 2→1 restores both.
- **Role.** `curtainLayerRole(product)` returns `'SHEER' | 'DRAPE' | 'BLACKOUT'`.
  - It reads `product.curtainType` (§3.5).
  - Only when that is `null` (an untyped legacy or demo product) does it fall back to a word token in the name or slug:
    `tül|tul|sheer|vual|voile` gives SHEER, `blackout|karartma` gives BLACKOUT, anything else DRAPE.
  - Pure function, with tests for both paths.
- **Auto order.** Rank SHEER 0, BLACKOUT 1, DRAPE 2. A new curtain takes the free layer that keeps the rail's curtains in rank order
  from back to front: SHEER the backmost free layer, DRAPE the frontmost, BLACKOUT between them when 3 layers are free. Equal ranks
  keep insertion order.
  - If the rail is full, the editor offers to add a layer (up to 3) or to replace a curtain. It never stacks.
  - The user can reorder (§5) and the engine never re-sorts afterwards.
  - **AI (R10).** A curtain placed by the AI on a layered rail goes to the auto-order free layer: proposal application in
    `apps/web/src/editor/ai/mergeProposal.ts:294-313` and code placement in `layout/candidates.ts:394`. With no free layer the rail
    counts as full (`WINDOW_FULL`). Existing curtains are never moved. Test: the AI adds a fon to a 2-layer rail holding a tül, and the
    fon lands on the front layer.
- **New validation codes** (parity server/editor, all through `validateScene`).

| Code | Severity | When |
|---|---|---|
| `CURTAIN_LAYER_DUPLICATE` | BLOCK | One item id in slots of two rails. Within a rail, schema refine refuses it. |
| `CURTAIN_LAYER_STALE` | WARNING | The slot names a missing item, a non-curtain item, or a curtain not hanging on this rail (`railAt`). The slot is treated as empty and the editor clears it on the next edit. |
| `CURTAIN_LAYER_UNASSIGNED` | WARNING | A rail with `layers` carries a curtain that is in no slot **and** overlaps, along the rail, the curtain in slot 0. It hangs at layer 0's line, so the two would intersect. An unassigned curtain beside the slotted ones (O5) is legitimate and silent. Message: "Bu perde bir katmana takılı değil." |

- `CURTAIN_NOT_ON_RAIL` / `CURTAIN_NOT_ON_WINDOW` are unchanged. No new BLOCK can fire on stored legacy content: the only new BLOCK
  needs `layers`, which only a flag-on client writes.
- **Width.**
  - Products are never scaled. On add to a layer, the editor picks the family member (SIZE family, `swapFamilyMember` :4080) with the
    largest hung width ≤ layer span + 0.05, or the smallest member if none fits. The span is `windowRailSpan`, or the rail length for a
    free rail.
  - A single non-family product keeps its width. A curtain wider than the rail stays centred (`curtainCentreOnRail`), as today.
  - With G5 stretch later, the layer span drives `params.width` instead.
- **Opening binding.** Unchanged: the rail follows its window or door and the curtains follow the rail, keeping their layer.
  - A deleted opening leaves the rail, its layers and its curtains in place.
  - A door rail (CV2-16g1b-3) gets layers in the same way. A SURFACE barn still gets no rail.
- **Clearances.**
  - Layer 0 at 0.22 with a half-depth of at most 0.07 keeps its back face ≥ 0.15 from the wall. That clears the engine sill ledge
    (0.12, G2a: PVC inner denizlik ≈ +0.08) and a tilt-turn handle (≈ 0.07 from the sash inside the reveal).
  - Radiators under the window stay "layered by design" (`wallPairLayered`). No new check.
  - Window dressing stays exempt from wall-vs-floor checks (`wallItemChecks.ts:113`).
  - Front layers reach about 0.48 m from the wall; that is accepted.

### 3.4 Editor actions (store, one undo step each; only with `design.features.curtainLayers`)

| Action | Effect |
|---|---|
| `setCurtainRailLayerCount(railId, n)` (1..3) | Grow: append empty layers. Shrink: occupied layers above `n` are compacted into free lower layers first. If curtains are still left over, the UI asks first ("Ön katmandaki perde de kaldırılacak.") and deletes them in the same step. `n = 1` with ≤ 1 curtain writes `layers: [{itemId?}]`. It never deletes `layers` back to absent, so it stays explicit. |

**Compaction is a gated change (21a review).** Moving a curtain to another slot of its rail, including the compaction of `[{a},{},{b}]` into
`[{a},{b}]` on a shrink, makes a slot "newly name" an item, so `assertCurtainLayers` treats it as a flag change (422 with the flag off).
Only clearing a slot or dropping an empty or trailing slot is removal-only. This is the intended behaviour; compaction is a flag-on action.

**N4 guard (21a review).** Already enforced in the 21a store: `curtainPlacement` (new curtain, re-mount, set anchor), the duplicate and a
drag onto another rail refuse a layered target rail with `editor.curtainRail.layers.full` while `design.features.curtainLayers` is off. With
the flag on they take the auto-order free layer (`autoOrderLayer`) or refuse when none is free. A drag to another rail clears the old
slot. A bundle's curtain members refuse a layered rail until 21c lays bundles out in layers. The AI treats a layered rail as full while the
flag is off (`curtainLayersEnabled` in the pipeline and in `mergeAiProposal`).
| `addCurtainToLayer(railId, k, product)` | Places the curtain (family size fit), writes the slot, re-hangs. A filled slot is refused (UI offers "Değiştir"). |
| `swapCurtainLayers(railId, a, b)` | Swaps two slots (also an empty one) and re-hangs both. |
| `setCurtainLayerOpen(railId, k, open)` | Step 21d. Sets `layers[k].open` (closed removes the key); needs a curtain in the slot; one undo step; flag on only. |
| Delete a curtain | Removes the item and clears its slot (same step). The layer stays, empty. |
| Any commit (O1) | `pruneCurtainLayers(scene)` (pure engine) runs inside the editor's commit and clears slots that name a missing or non-curtain item, so `CURTAIN_LAYER_STALE` only appears on content the editor has not touched. It is a removal-only change, so it is not gated (R3). |
| Replace a curtain (`computeReplacement`) | Same item id, so it keeps the slot. Re-hung on the slot's line. |
| Duplicate a slotted curtain | The copy goes to the next free layer of the same rail (auto order). With none free: refused with "Bu kornişin tüm katmanları dolu." Today's along-the-rail offset stays for legacy rails only. |
| Drag a slotted curtain along its rail | Stays in its slot. Dragged onto another rail: it moves to a free layer there (auto order), else it snaps back with "Bu kornişin tüm katmanları dolu." |
| Remove the rail / switch mount / length / height | As today: curtains go with the rail. A mount switch keeps the layers and re-hangs them at the new pitch. |
| `addBundle` with ≥ 2 curtains onto one rail | If the rail has layers enabled and enough free layers, the curtains go into layers (auto order) instead of side by side. Otherwise legacy spread, unchanged. |

**Flag off (N4).**
- Every layer control is hidden.
- Rails **without** `layers` behave exactly as today.
- Rails **with stored** `layers` keep the data-driven rules:
  - deleting a curtain clears its slot;
  - `pruneCurtainLayers` runs;
  - curtains hang on their slot lines;
  - a mount switch keeps the layers;
  - removing the rail works.
- Adding, duplicating or dragging a curtain onto a layered rail is refused with the `full` message ("Bu kornişin tüm katmanları
  dolu…"). Such a write would need the flag.
- Store test: flag off, with a stored 2-layer rail. Delete clears the slot. Add, duplicate and drag onto the rail are refused with
  `full`. A legacy rail behaves as today.

### 3.5 Curtain type: "perde türü" (owner Q4: a real field now; DB change)

**Where it lives: a new 1:1 spec table, not `product_opening_specs` and not a `products` column.**

- `product_opening_specs` does not fit:
  - `opening_type` (DOOR/WINDOW) and `operation` are NOT NULL there.
  - G3a deliberately writes **no** opening row for `perde` (`opening_block_unexpected`; `openingSpecOf` returns null).
  - `isOpeningFixture` and the editor treat an opening row as "this is a door or window".
- A `products` column would put a curtain-only fact on every product row.
- A spec table follows the house pattern (`product_surface_specs`, `product_opening_specs`, `product_param_specs`): 1:1, cascade, its own
  content-touch trigger.

```prisma
/// CV2-21: what kind of curtain a `perde` product is; drives the default layer order and daylight. Stor/jaluzi are NOT here (own category).
enum CurtainType {
  SHEER     // Tül
  DRAPE     // Fon
  BLACKOUT  // Karartma (blackout)
}
/// CV2-21: 1:1 with an OBJECT product of the `perde` leaf. No row = type unknown (the engine falls back to the name, §3.3).
model ProductCurtainSpec {
  productId   String      @id @map("product_id")
  curtainType CurtainType @map("curtain_type")
  product     Product     @relation(fields: [productId], references: [id], onDelete: Cascade)
  @@map("product_curtain_specs")
}
// Product gains: curtain ProductCurtainSpec?
```

**Nullability.** The column is NOT NULL. "No type" is the absence of a row, as for the other spec tables. API and DTOs expose it as
`curtainType: CurtainType | null`.

**Database guards** (migration `2026111xxxxxxx_product_curtain_specs`, house pattern of `20261109120000_opening_slide_mode`):

- `SET LOCAL lock_timeout = '10s'`. The `CREATE TYPE "CurtainType"` and `CREATE TABLE` carry FK `ON DELETE CASCADE`.
- **Object-only guard (R6)** reuses the shared `require_object_product_parent` function, exactly as `product_param_specs` does
  (`20261107200000_product_param_specs/migration.sql:64-65`):
  - `product_curtain_spec_object_only_ins`: BEFORE INSERT.
  - `product_curtain_spec_object_only_upd`: BEFORE UPDATE OF `product_id` WHEN `NEW.product_id IS DISTINCT FROM OLD.product_id`.
  - Both carry the argument `'product_curtain_spec_object_only'`.
  - They are created **before** the backfill, so the backfill is checked too.
- **Category is not a DB CHECK.** A cross-table CHECK is impossible and a category trigger would fight the category-move flow. The API
  enforces it instead (below).
  - A row on a product that has left `perde` is kept and ignored (R8 option a, below). A test pins this.
- **Content touch (R6).** Trigger `curtain_spec_content_touch_trg` runs AFTER INSERT OR UPDATE (no DELETE), the same as
  `param_spec_content_touch_trg` (:91) and `opening_spec_content_touch`.
  - It bumps `products.content_updated_at`/`content_version` on insert, and on update only when `curtain_type IS DISTINCT FROM` the old
    value. A same-value UPDATE does not bump.
  - **Why no DELETE trigger:** this follows the precedent. A cascade delete from a gone product must not touch it, and S3 tests that
    such a cascade does not error.
  - Removing a type through the API is the only intentional delete. The API bumps the product's content version itself, in the same
    transaction (vendor update and admin PATCH).
  - It is created **after** the backfill.
- **Frozen backfill of the 33 live G3a curtains**, placed **before** the content-touch trigger is created. The backfill must not bump
  `content_version`, which would push 33 reviewed products back into the admin review queue (`moderatedVersion < contentVersion`).

  ```sql
  INSERT INTO product_curtain_specs (product_id, curtain_type)
  SELECT m.product_id, v.t::"CurtainType"
    FROM (VALUES ('<g3a modelKey 1>', 'SHEER'), ... 33 literal rows ...) AS v(k, t)
    JOIN catalog_source_models m ON m.model_key = v.k AND m.category_slug = 'perde'
  ON CONFLICT (product_id) DO NOTHING;
  DO $$ DECLARE n int; BEGIN
    SELECT count(*) INTO n FROM product_curtain_specs;
    IF n NOT IN (0, 33) THEN RAISE EXCEPTION 'CV2-21 curtain backfill: expected 0 or 33 rows, got %', n; END IF;
  END $$;
  ```

  - The 33 `model_key` literals are generated once from the frozen sources by the delta's own identity function, and committed as
    literals. A test regenerates them and compares.
    - Source: `opening-sources-g3a.json`, sha `7ea442da…` (`CV2-16g3a-validation.md` freeze evidence).
    - Identity function: `opening-delta.ts:533` `identity.modelKey`.
  - Type mapping by `params.look`: `santuk-tul`, `kruse-tul` → SHEER (15); `keten-fon`, `kadife-fon` → DRAPE (18). No G3a product is
    BLACKOUT.
  - A fresh, CI or e2e database has no G3a rows, so the result is 0 rows and the guard passes. A database where the import has run gets
    exactly 33. Anything else aborts the migration.
  - **O6: the migration header states the rationale for the 0/33 guard.**
    - Why: a partial typing on live would silently leave curtains untyped.
    - Who it hits: dev and other worktree databases with a **partial** G3a import (e.g. a canary only, 1 row) abort. Their fix is to
      roll the partial import back, or finish it, before `migrate deploy`. The header names that fix.
    - **The guard is a tripwire, not the gate.** The real gate is the rehearsal on a restored live copy (live rollout step 3), which
      must show exactly 33 before the owner go.
  - The INVERSE (`--|` lines, one transaction) follows `20261109120000_opening_slide_mode`. It drops the triggers, the touch function,
    the table and the type, then runs `DELETE FROM _prisma_migrations WHERE migration_name = '<this>'`. Only the types are lost.
- **Demo-seed curtains** (lal-ev tül/blackout/desenli).
  - `apps/api/prisma/seed/catalog.ts` writes their spec rows for fresh databases (SHEER, BLACKOUT, DRAPE).
  - On live they stay untyped (name fallback) unless the owner wants them typed. Then it is a separate audited admin edit, not the
    migration.
- **Migration chain (`apps/api/test/run-migration-chain.cjs`).**
  - S1 and S2 apply cleanly.
  - S3 gains row-level cases:
    - an enum value outside the set is refused;
    - a SURFACE product's row is refused on insert and on a `product_id` update;
    - an insert and a changed-value update bump `content_version`, and a same-value update does not;
    - deleting the product cascades through the spec row without error.
  - The 1-row-mismatch guard is tested in the scratch-DB backfill test (21a0), not in S3.
  - S4 drift is covered by the Prisma model.
  - S5 is untouched.
  - **S6 data parity is unaffected.** S6 compares only `categories` and `category_placement_rules` (:684-735). This migration writes
    neither, and its only data write (the backfill) inserts 0 rows on both the fresh (S1) and the upgraded (S2) database.

**Importer (future curtain imports).**

- **Import (R7, type source N3 option a).** One shared constant module, `packages/catalog-manifest/src/curtain-types-g3a.ts`, exports a
  frozen `modelKey → CurtainType` map of 33 entries. Two consumers use it:
  - the regeneration test that checks the migration's literals equal the map;
  - `insertRecord` (via the textile branch of `apps/worker/src/catalog/opening-descriptors.ts`).
  The type is never read from the frozen sources or receipts, so **no pinned digest changes** (sources, overlay, manifest, upload
  plan). A model key missing from the map is an import error for a textile record.
  - `apply.ts` adds `product_curtain_specs` to the `ImportTable` union (:283) and to `KIND_INSERT_COLUMNS` (:230).
  - `insertRecord` writes the spec row **before** the final `UPDATE products SET moderated_version=content_version` (:793), so the
    content touch on insert is absorbed and the new product is not queued for review.
- **NOOP reason (corrected).** A re-apply over the live 33 classifies the products as NOOP by `recordSha256` before any write. The spec
  row is never re-inserted, whether or not it exists. The live 33 get theirs only from the migration backfill.
- **Rollback (R7).** `apps/worker/src/catalog-import/rollback.ts` `MINIMUM_REFERENCES` (:45-59) and both delete lists (:239, :384) add
  `product_curtain_specs` next to `product_opening_specs`. A rollback test covers a typed curtain.
- **Owner import tool.** `tools/ops/owner-import` (`core.mts:730`, `snapshot.sql:31`) gets **no** `hasCurtainType`.
  - Justification: the tool's drift guard protects what a design import needs to render and price a mapped product (surface spec,
    opening spec, asset).
  - A curtain type changes only the default layer order and daylight, and a NULL type falls back to the name. A type edit between the
    snapshot and the import cannot break an imported design.
- The g3a pins (sources, overlay, manifest, upload plan) stay byte-identical, because the type is derived in code, not stored in the
  frozen files. A test asserts the pins.

**API and DTO.**

- **O4: nested, like `surface`, `opening` and `paramSpec`.** `CreateProductDto`/`UpdateProductDto` gain
  `curtain?: CurtainSpecDto | null`, where `CurtainSpecDto` is `{ curtainType: CurtainType }`.
  - Setting it is allowed only for kind OBJECT in the `perde` leaf; otherwise 400 `CURTAIN_TYPE_INVALID`.
  - `curtain: null` removes the row.
  - The admin PATCH body is `{ curtain: CurtainSpecDto | null }`.
  - In the rest of this section `curtainType` means `curtain.curtainType`.
- **Option (a), R8: a stale row is harmless.** The type is exposed and used **only while the product's leaf is `perde`**.
  - Responses return `curtain: null` for any other leaf, and the engine ignores it there.
  - A category move away therefore needs no delete. The row is kept and comes back if the product returns to `perde`. This replaces
    rev 2's delete-on-move.
- **"Required" is checked at activation only** (R8, the same pattern as `IMAGE_REQUIRED`).
  - Activating a `perde` product without a type gives 400 `CURTAIN_TYPE_REQUIRED`.
  - Drafts, creates, moves and edits never require it.
  - Products that are already ACTIVE and untyped stay active and editable.
  - CSV-imported curtains stay untyped and use the name fallback; activating one from the CSV path follows the same activation rule.
- Responses include `curtain: { curtainType } | null` (null for no row, and for a non-`perde` leaf per R8):
  - vendor detail and list;
  - public product detail and summary;
  - the editor's product payload (`products.service.ts` mappings :342 and :576, include `curtain: true` next to `opening: true` at :409
    and :486);
  - admin detail.
- OpenAPI and `@keyif/api-client` are regenerated.

**Vendor panel** (`apps/web/src/pages/vendor/VendorProductEditPage.tsx`, next to `OpeningSpecFields` :797).

- New `CurtainTypeField`, shown only when the leaf category is `perde`.
- Label **"Perde türü"**. Options **"Tül"**, **"Fon"**, **"Karartma (blackout)"**.
- Help text: "Editörde perdelerin korniş katmanlarına sıralanmasında ve gün ışığında kullanılır."
- Required when activating a `perde` listing. The message is "Perde türünü seçin.", shown on the activate action and next to the field.

**Admin.**

- `PATCH /admin/products/:id/curtain-type` (`@AdminAreas('catalog')`): body `{ curtain: { curtainType } | null }` (`CurtainSpecDto | null`).
- Audited in the same style as `updateFamilyMember` (`admin-products.controller.ts:212-222`), with action `product.curtain_type_update`
  and before/after values in the metadata.
- `AdminProductDetailPage.tsx` gets the same select (with "Belirtilmemiş" for null) on `perde` products.
- **Moderation (R9).** In the same transaction, when the product was moderated-current before the edit
  (`moderated_version = content_version`), the PATCH sets `moderated_version = content_version` after the touch. An admin's own type
  edit does not queue the product for review. A product that was already pending stays pending.
  - The optional live demo typing uses this same PATCH, so the same rule applies.

**Editor.**

- `EditorProduct` carries `curtain?.curtainType` as `curtainType`. `curtainLayerRole` (§3.3) reads it.
- The name fallback is used **only** for `curtainType === null`.
- The server's `validateScene` does not need the type, because no validation rule depends on it.
- The editor treats a type on a non-`perde` product as absent (R8).

**Live rollout.** A data-touching migration, so the owner's rules apply.

1. The PR is merged to `main` only with the owner's go.
2. **Manual backup** first (`CV2-05h-ops-runbook.md` §1.3).
3. **Rehearsal** on a restored copy of the live dump, the same pattern as the earlier m12/m13 live migrations (runbook §1.4–1.5):
   - `migrate deploy` on the copy;
   - assert exactly 33 rows (15 SHEER / 18 DRAPE);
   - unchanged `content_version`/`moderated_version` for those 33;
   - a `migrate status` that is clean.
   The evidence goes in `CV2-21a0-validation.md`.
4. Owner go, then `infra/deploy.sh origin/main`.
5. Post-deploy read-only check: the same counts on live, and `GET /products/:id` of one tül shows `curtain: { curtainType: "SHEER" }`.
6. Rollback is the INVERSE lines and needs no data loss beyond the types.

## 4. Rendering (`apps/web/src/editor/three`)

### 4.1 Rods and tracks

- **Rails with no `layers`, or with exactly 1 layer, render exactly as today (R5).** The current code path is kept:
  - the same meshes and names, confirmed in the code:
    - `CeilingKornis.tsx:63,65,77`: group `curtain-rail-<id>`, `kornis-track`, `kornis-bracket`;
    - `RoomShell.tsx`: group `curtain-rail-<id>`, `rail-bracket`;
  - a wall rail keeps 2 brackets at inset `min(0.1, L/4)`;
  - a ceiling korniş keeps clips every ~1 m;
  - `userData.base` stays for the fade.
  A snapshot test of the scene graph pins this.
- **2–3 layers only** get the new path.
  - Wall (`RoomShell.tsx:1453-1488`):
    - one 24 mm rod per layer at `railLayerStandoff(rail, k)`, with a finial per rod end;
    - brackets reach to the frontmost rod, with a cradle per rod;
    - bracket count `max(2, ceil(L / 1.0) + 1)`, end brackets 0.10 in from the ends.
  - Ceiling (`CeilingKornis.tsx:36-90`):
    - one track per layer;
    - clips deepened to `BRACKET.deep + (n − 1) × pitch`, every 0.8 m.
  - Each material's parts are merged into one `BufferGeometry` (≤ 2 draw calls per rail). The meshes keep `userData.base` and the same
    name prefixes, so fade and tests find them.

### 4.2 Curtains: separation, no z-fighting, no interpenetration

- **Separation.** Distinct rod lines (≥ 9 cm apart) remove coplanar z-fighting. The remaining risk is folds of neighbouring layers
  crossing, because generated depths reach 0.135.
- **Fold compression per rail.** This is a render-only scale on the curtain mesh's local z: the GLB is not changed, and the product dims,
  pose, validation footprint and price are untouched.
  - `s = clamp(min over adjacent occupied pairs of (pitch − 0.01) / ((dA + dB) / 2), 0.6, 1)`, where `d` is the product's depth.
  - The same `s` applies to every curtain on that rail, so all layers look alike.
  - Examples:
    - Ceiling, keten + kadife (0.10 + 0.13): s ≈ 0.70.
    - Wall, same pair: s ≈ 0.78.
    - Worst case, kruşe + kadife-gri-280 on the ceiling (0.128 + 0.135): s = 0.61.
  - A single-layer or legacy rail has s = 1, so existing curtains are unchanged.
  - **O3.** When the unclamped `s` is below 0.6, which means a residual overlap remains, the engine reports WARNING
    `CURTAIN_LAYER_TIGHT` on the rail's curtains: "Bu katmanlardaki perdeler çok kalın; birbirine değiyor olabilir." Nothing is
    blocked.
  - Pure helper `layerFoldScale(rail, depths)` in scene-engine, with tests.
- **Transparency.**
  - The tül is BLEND alpha 0.85 (G3a §9.5).
  - On a layered rail, `renderOrder = BASE + k` is set on **every child mesh** of the curtain's cloned model (R5). A group's
    renderOrder does not propagate in three. The back layer is drawn first.
  - Opaque fon in front of a tül: the opaque pass writes depth and hides it correctly.
  - A tül in front of an opaque fon, or two tüls: renderOrder gives back-to-front for every camera on the room side. From outside the wall
    (top or elevation views with faded walls) the order may invert; that is accepted and noted.
  - `depthWrite` stays as G3a ships it.
- **Shadows.** Unchanged: the tül casts none (glass rule) and receives them; fon casts.
- **Daylight** (`lighting.ts:723-850`; architect decision R4).
  - **Legacy rails (no `layers`) keep exactly today's rule.** Any covering curtain gives 0.35, whatever its type and however many
    there are. No golden changes and no owner OK is needed.
  - **Rails with `layers`:** `factor = Π over layers k of (1 − cover_k × (1 − t_k))`.
    - The product runs **over layers only**.
    - Inside one layer, or one legacy rail, curtains combine by coverage (the union of their spans over the opening, i.e. max). They
      are never multiplied. This fixes the rev 2 bug where two side-by-side curtains went 0.35 → 0.1225.
    - `t_SHEER` = 0.75, `t_DRAPE` = 0.35, `t_BLACKOUT` = 0.08.
    - `cover_k = 1 − open_k × 0.75`.
    - Clamped at ≥ 0.05.
  - `Lights.tsx:183-195` passes each curtain's role, layer and open state.
  - Tests:
    - legacy tül-only and two side-by-side curtains stay 0.35;
    - layered SHEER + DRAPE is 0.2625;
    - layered single DRAPE is 0.35;
    - BLACKOUT;
    - open.

### 4.3 Mobile performance and LOD

- **Budget.**
  - A G3a pair is ≤ 25k triangles (mobile cap, no simplification). Three layers on one window add ≤ 75k, typically 20–35k with tül and
    fon.
  - Measured acceptance: on the reference phone (mobile WebView), a room with 3 windows × 3 layers keeps the 16e0 Q4 budget (+10 %
    frame time against the same room with 1 layer each).
- **Occlusion skip** (touch devices only, deterministic). A back-layer curtain is not drawn when all three hold:
  - a front layer on the same rail is DRAPE or BLACKOUT and closed (`open` ≤ 0.05);
  - that front layer covers the back one's span along the rail;
  - the camera is on the room side of the wall.
  - The skip is reverted while that back curtain is selected.
- **No new LOD levels.** The existing mobile derivative (`buildMobileDerivative`) stays the LOD. Fold compression costs nothing (a
  matrix).

### 4.4 Open state (step 21d, rev 6: owner decision B)

- Per layer `open` 0..1 (`layers[k].open`, absent = closed). Only curtains on a rail with `layers` can open; a curtain on a legacy rail stays
  closed exactly as today and is never split.
- **R11 result (2026-11-10, `CV2-21d-validation.md`).** The check failed. All 33 frozen G3a GLBs and their 33 `buildMobileDerivative`
  outputs are three flat nodes named after their materials (`Velvet`/`VelvetHem`/`Carrier`, `Linen`/`LinenHem`/`Tape`,
  `Sheer`/`SheerHem`/`Tape`, `Gauze`/`GauzeHem`/`Ring`): `gen_textile.py:843` runs `merge_by_material()` before export, so `panel0`/`panel1`/
  `ring{n}`/`carrier{n}` exist only as Blender objects. The geometry is still recoverable: in all 66 files each of body, hem and tape is exactly two
  connected components (the two panels, overlapping 0 to 3 cm), and every ring or carrier is a small separate component.
- **Owner decision B: the editor splits the panels at load time. No catalogue change, no new freeze, no import revision.**
  - `splitCurtainPanels(scene)` runs once per loaded URL (the primary and the mobile derivative each have their own result) on the shared glTF scene
    and is cached with it (`WeakMap`). It reads each mesh's index buffer only.
  - Each mesh is cut into connected components (union-find over the triangles). A mesh with exactly two components (body, hem, tape) is a *panel
    mesh*: the left one (smaller min x in model space) is panel 0, the other panel 1. A mesh with more components (rings, carriers) is a *mark mesh*;
    the faces of one ring or carrier are separate components, so components whose boxes touch (within 1 mm) are first joined into one mark.
  - Each mark component goes to the panel whose body vertices are nearest to its centre in x and y. When the two distances differ by less than 2 mm
    (the pair centre, inside the overlap strip) the tie is broken by the sign of the centre x: `x <= 0` is panel 0, else panel 1. Deterministic.
  - The result is two index arrays per mesh over the **same vertex attributes** (no vertex copy). Memory cost is one extra index buffer per
    mesh and URL. Cost: one union-find pass per mesh, linear in its triangles, measured in `CV2-21d-validation.md`.
  - **Plausibility (rev 6.1).** A two-component mesh is a panel mesh only if both components are at least a quarter of the pair wide; its halves must be within 3:1
    in triangles and x extent; a mark cluster wider than 25 cm or a quarter of the pair, or all marks on one panel, is refused. A refused split is fallback C.
  - **Touch.** A curtain whose layer is open has two touch hit boxes (one per panel, each `1 - open × 0.75` of its half at its outer edge) so a tap in the gap reaches the
    curtain behind; `open` leaves with the curtain when it leaves its slot.
  - **Fallback C (whole-pair squeeze).** If any panel mesh does not give exactly two components, or a mesh node carries a rotation (the split
    assumes translation and scale, as the G3a pipeline writes), the model is not split: `open` then scales the whole model along x about its
    centre by the same factor.
- **Panels.** Each instance gets groups `panel0` and `panel1`, their origin on the panel's outer edge (panel 0 on its left edge, panel 1 on its
  right edge), holding that panel's meshes with the instance's own materials. Open scales the group along x: width factor `1 − open × 0.75`,
  anchored at the outer edge, so the fabric gathers toward its stack side with denser folds; rings and carriers scale with their panel.
- **Animation.** 300 ms ease from the current fraction to the target, driven by the frame loop of the instance (no React state per frame). The
  daylight rule already reads `open` (`cover_k = 1 − open × 0.75`).
- **Occlusion.** `OCCLUSION_MAX_OPEN` tightens from 0.05 to 0.02: a nearly closed front curtain no longer counts as covering.
- **UI (behind `CURTAIN_LAYERS_ENABLED`).** A per-layer `Açık` / `Kapalı` toggle on the rail card row and on the selection toolbar of a curtain on a
  layered rail; `setCurtainLayerOpen(railId, k, open)` is one undo step and a flag change for the server (§3.1).
- Drag-to-open stays 16d3.

## 5. Editor UX (desktop and mobile)

### 5.1 Rail card (window or door card, `CurtainRailControls`)

- New block **"Katmanlar"** under the mount chips, shown only when the flag is on.
  - **"Katman sayısı"** chips: `Tek` · `Çift` · `Üç`.
  - One row per layer, front first, the way the user sees it. Labels:
    - 3 layers: "Ön katman (odaya yakın)" / "Orta katman" / "Arka katman (pencereye yakın)".
    - 2 layers: "Ön" / "Arka".
- Each row shows the curtain's thumbnail and name, or "Boş".
  - Buttons: `Perde ekle` (empty) or `Değiştir` · `Kaldır` (filled).
  - Order: `Öne al` / `Arkaya al` (icon buttons with aria labels).
  - Open state (21d): `Açık` / `Kapalı` toggle.
- `Perde ekle` opens the `perde` picker scoped to that layer, titled "{{layer}} için perde seç". The picker shows a hint:
  - "Tül arka katmanda, fon ön katmanda en iyi görünür." (informational; the user's choice wins)
- Legacy stack notice and button (§3.2): "Bu kornişte üst üste {{count}} perde var." and `Katmanlara ayır`.
- Stack-back hint, shown once when a fon is added to a rail ≤ window + 0.30:
  - "Fon perde açıkken camı kapatmasın diye kornişi her yandan 20–25 cm uzun tutabilirsiniz."
- Phone width:
  - Rows stack vertically with 44 px targets.
  - The row action group never wraps under the name (as `curtain-rail-confirm-actions` today).
  - The sheet scrolls; no horizontal scroll.

### 5.2 Selection toolbar on a curtain of a layered rail

- **Layer chips** `Arka` · `Orta` · `Ön` show which layer the selection is on. Tapping a chip selects that layer's curtain.
  - Selecting a hidden or back curtain therefore needs no 3D pick.
  - Empty layers show as disabled chips with a `+` that opens the scoped picker.
- `Öne al` / `Arkaya al` in the toolbar overflow.
- **Ghosting.** While a back or middle curtain is selected, the curtains in front of it on the same rail fade to 0.35 alpha via the
  existing item fade (`shellFade.applyItemFade`), so the selection outline is visible.
  - The fade is restored on deselect.
  - It is render-only and never saved.
- **3D picking.**
  - Desktop: the raycast picks the front-most curtain, as today; the chips reach the others.
  - Touch: when the tapped box belongs to a layered rail, the pick prefers the **front-most** curtain. That is deterministic, because
    boxes nearly coincide.
  - No new "tap again to cycle" gesture (it would conflict with existing tap semantics).

### 5.3 Turkish copy (draft, `editor.curtainRail.layers.*`; en mirrors it)

| Key | tr |
|---|---|
| `title` | Katmanlar |
| `count` | Katman sayısı |
| `one` / `two` / `three` | Tek / Çift / Üç |
| `front` / `middle` / `back` | Ön katman (odaya yakın) / Orta katman / Arka katman (pencereye yakın) |
| `frontShort` / `middleShort` / `backShort` | Ön / Orta / Arka |
| `empty` | Boş |
| `add` / `change` / `remove` | Perde ekle / Değiştir / Kaldır |
| `forward` / `backward` | Öne al / Arkaya al |
| `pickTitle` | {{layer}} için perde seç |
| `orderHint` | Tül arka katmanda, fon ön katmanda en iyi görünür. |
| `full` | Bu kornişin tüm katmanları dolu. Katman ekleyin ya da bir perdeyi değiştirin. |
| `max` | Korniş en fazla 3 katmanlı olabilir. |
| `shrinkConfirm_one` / `_other` | Kaldırılan katmandaki perde de silinecek. / Kaldırılan katmanlardaki {{count}} perde de silinecek. |
| `legacyStack` / `split` | Bu kornişte üst üste {{count}} perde var. / Katmanlara ayır |
| `stackBack` | Fon perde açıkken camı kapatmasın diye kornişi her yandan 20–25 cm uzun tutabilirsiniz. |
| `open` / `closed` | Açık / Kapalı |
| issues `CURTAIN_LAYER_DUPLICATE` | Aynı perde iki katmana birden takılı. |
| issues `CURTAIN_LAYER_STALE` | Bu katmandaki perde bulunamadı; katman boş sayıldı. |
| issues `CURTAIN_LAYER_UNASSIGNED` | Bu perde bir katmana takılı değil. |
| issues `CURTAIN_LAYER_TIGHT` | Bu katmanlardaki perdeler çok kalın; birbirine değiyor olabilir. |
| `recessBlocked` | Yeni katmanın rayı tavandaki bir spotun üzerinden geçiyor. Önce spotu taşıyın. |

## 6. Catalogue, pricing, licences, M9

- **v1 (21a0–21d) needs no new products.**
  - The 33 G3a curtains get their type rows from the 21a0 backfill. The demo curtains are typed in the seed.
  - Rails stay free scene fittings with no price line, as today (owner Q1).
- **21f: sold korniş products** (with G4; behind 16x and `curtainRails[].productId`, CV2-16d0 §4.4).
  - Generator `gen_rail.py`, sharing `gen_common.py`. Generated by Renoda, CC0 1.0, no third-party assets, same receipt and freeze rules
    as G3a.
  - Families:
    - Tavan rayı: tek / çift / üç kanallı, beyaz and antrasit.
    - Rustik 25 mm: tek / çift, siyah, meşe, beyaz and krom, with kugel finials.
  - Layer count is a family axis (variant), and the rail's `layers.length` must be ≤ the product's channel count (validation BLOCK for
    new or changed).
  - Pricing per metre per channel through 16e0 METRE pricing (`base + price × length`, with a minimum). Example band to be fixed in 21f:
    tavan rayı 150–250 TRY/m per channel, rustik 300–600 TRY/m.
  - The rail's mesh (SCALE stretch: caps plus a uniform middle) replaces the engine-drawn rod for rails with a product.
- **Stor and jaluzi** stay outside the korniş (reveal or frame mount, OPENING host); not part of CV2-21.
- **Notify M9.** Per the standing instruction, when 21c (editor layers) is merged to a branch that M9 consumes, or ships live, and again
  when 21f rail products ship, message `renoda-m9-23` (verify the pane first). Include branch, commits, the new scene key
  `curtainRails[].layers`, capability `curtain-layers-v1`, and the standoff and pitch constants. M9's opening and curtain detection
  should emit at most one curtain per layer.

## 7. Steps, acceptance and tests

Each step is one reviewable PR-sized unit on `feat/cv2-21-*`, with architect and reviewer passes as usual (API, security and DB review
for 21a0). 21a0–21d are the owner's scope. 21e and 21f are follow-ons.

### 21a0: curtain type (DB, API, vendor/admin, importer, backfill)

- Everything in §3.5: migration, Prisma model, triggers, frozen backfill and guard, importer mapping, DTO and responses, vendor field,
  admin PATCH and select, seed rows for the demo curtains, tr/en copy, OpenAPI and api-client.
- Tests:
  - Migration chain S1–S6, with the new S3 cases and S6 unchanged.
  - `model_key` literals regenerated from the frozen sources and equal to the migration's.
  - Scratch-DB test of the backfill:
    - 0 rows on fresh;
    - 33 rows after a g3a scratch import plus the migration;
    - the 1-row mismatch raises;
    - no `content_version` change.
  - API: activating a `perde` product without a type gives 400 while draft, create and edit do not; setting a type on a non-`perde` product
    gives 400; after a category move away the row is kept and the response shows `curtain: null`; the admin PATCH keeps moderation
    current (R9); the
    admin PATCH is audited; the response shapes are right.
  - Importer re-apply over the 33 is NOOP, and the g3a pins are unchanged.
  - Vendor and admin component tests at 375 px.
- Acceptance:
  - All of the above.
  - Live rollout per §3.5: backup → rehearsal on a restored live copy (evidence) → owner go → deploy → read-only check.

**Ordering (R12).**
- 21a0 and 21a both regenerate OpenAPI and `@keyif/api-client`. They are built in parallel but **merged one after the other**; the
  second rebases and regenerates.
- 21a–21c may ship before 21a0. Until 21a0 lands, `curtainType` is absent and the editor uses the name fallback.

### 21a: schema, capability, engine (no UI)

- Schema `CurtainRailLayerSchema` and `layers` with refine.
- Capability `curtain-layers-v1`, flag `CURTAIN_LAYERS_ENABLED`: API env, `design.features.curtainLayers`, sharing features,
  `assertCurtainLayers` (422) and the web `SUPPORTED_SCENE_CAPABILITIES`. OpenAPI and api-client regenerated if the features DTO changes.
- Engine:
  - `railLayerStandoff`, `effectiveLayers`, `layerOfCurtain`;
  - a layer param on `curtainOnRail` and all its callers;
  - the new `wallCentreDistance` signature and all its callers (R1);
  - `railLocalCeiling` over all layer lines;
  - `ceilingRailSegments` per track (R2);
  - layer-aware AI scoring and candidates (R1, R10);
  - `pruneCurtainLayers` (O1);
  - `curtainLayerRole` (type first, name fallback only for null), `splitLegacyStack`, `layerFoldScale`;
  - the validation codes, incl. `CURTAIN_LAYER_TIGHT` (O3);
  - the daylight rule from R4.
- Tests:
  - Schema: legacy parse unchanged, 0/4 layers refused, duplicate within a rail refused, a strip test showing why the key is needed.
  - Capabilities: required iff layers.
  - API e2e (R3):
    - a client without the key gets 409;
    - with the flag off, a new or grown layer or a newly named slot gets 422;
    - with the flag off, clearing a slot, shrinking `layers`, removing `layers` or removing the rail is accepted;
    - unchanged stored layers stay saveable with the flag off.
  - Round-trips (R1): a front-layer curtain is unchanged through `load()`, `relevelForRoom`, the reconcile fan-out and
    `reprojectWallItems`.
  - Recess (R2): one segment per track, and adding a layer is refused over a spot.
  - AI (R10): the fon goes to the free front layer, and a full rail gives `WINDOW_FULL`.
  - Engine: layer standoffs for both mounts, legacy rail byte-identical poses (golden `window-rails.json`/`window-door-rails.json`
    unchanged), the reconcile fan-out preserves layers, the ceiling minimum over front lines (a dropped area edge between tracks), each
    validation code with a mutation, `splitLegacyStack` ordering (SHEER back, BLACKOUT middle, DRAPE front) and the >3 overflow, fold scale
    examples from §4.2, daylight per R4 (legacy stays 0.35 incl. side-by-side; layered SHEER + DRAPE 0.2625).
- Acceptance: all package tests and tsc are clean, and **no existing golden changes**.

### 21b: rendering

- Multi rods and tracks with merged geometry, bracket rules, fold compression, renderOrder and the touch occlusion skip.
- Tests:
  - Unit: the legacy and 1-layer scene-graph snapshot is unchanged (R5); mesh and draw-call counts for 2–3 layers; renderOrder set on
    every child mesh.
  - Playwright (isolated 3101/5274): desktop and mobile viewport screenshots of tül + kadife on a 2-layer korniş and a 3-layer wall rod
    with no console errors.
  - Pixel check: no z-fighting flicker between two frames with a tiny camera jitter (diff below threshold in the overlap region).
- Acceptance:
  - Evidence screenshots in `CV2-21b-validation.md`.
  - Device glance on the phone WebView, with an owner phone-test artifact if requested.
  - The §4.3 frame-time measurement recorded.

### 21c: editor UX

- Store actions from §3.4, the rail card block (§5.1), toolbar chips, ghosting, picker scope and size fit, duplicate, drag, bundle and
  delete rules, the legacy split button, and the tr/en copy.
- Tests:
  - Store: every action incl. undo, shrink confirm, full refusal, family fit 1.5 m → 140, 2.1 m → 200, and drag between rails.
  - Component tests for the card at 375 px width.
  - Playwright: add korniş → Çift → add tül to Arka and kadife to Ön → reorder → select the back one via a chip → delete the rail.
  - The flag-off run shows no layer UI, and scenes without layers save byte-identical (R3).
- Acceptance: the owner flow works on desktop and phone; validation evidence doc.

### 21d (in scope, owner Q3): open/closed per layer (rev 6, decision B)

- **R11 check: done, failed** (§4.4). Evidence and the split cost in `CV2-21d-validation.md`.
- The load-time split (`splitCurtainPanels`, per URL, primary and mobile derivative) with the fallback C, the `panel0`/`panel1` groups, the 300 ms
  animation, `layers[k].open`, `OCCLUSION_MAX_OPEN` 0.02, the `Açık`/`Kapalı` toggle (rail card row and toolbar), daylight through `cover_k` (already in).
- Tests:
  - Split: a synthetic G3a-like pair (two overlapping panels as one mesh per material, rings and carriers as small components) gives two panel
    meshes per material, marks on the nearest panel (the faces of one ring or carrier, separate components, are one mark: boxes within 1 mm join), the tie at
    x = 0 to the left, the same vertex attributes shared, and the fallback for a one-component mesh, a model with no two-component mesh, a rotated, nested
    or unindexed node. Also run against the real frozen GLBs (primary and mobile) as a report.
  - Panel transforms per open value (0, 0.5, 1; outer edge fixed) and the whole-pair fallback; animation ends at the target; a legacy curtain is never split.
  - Store toggle with undo, flag off refused, daylight values with open, occlusion at the 0.02 limit.
  - Playwright (desktop and iPhone WebKit): open and closed screenshots of a 2-layer window.

### 21e (follow-on): AI

- Placement onto layered rails is already in 21a (R10). 21e lets the proposal *plan* for layers: per-window capacity becomes the layer
  count of its rail.
- The proposal may add tül + fon to an empty two-layer rail. It never touches existing curtains (standing rule on existing items).
- `ONE_CURTAIN_PER_WINDOW` stays for windows without layers.

### 21f (with G4): sold korniş products

- §6 generator, import set, pricing, `curtainRails[].productId`.

## 8. Owner decisions (2026-11-10)

| # | Question | Decision |
|---|---|---|
| Q1 | Korniş price | Stays a free scene part for now. Sellable 1/2/3-channel rods come later with G4, priced per metre and per channel (21f). |
| Q2 | Existing designs with stacked curtains | Never changed automatically. A "Katmanlara ayır" button and a split on the first layer edit; the server never rewrites (§3.2). |
| Q3 | Open/closed per layer | Yes, a simple per-layer `Açık`/`Kapalı` in v1. 21d is **in scope** and starts by checking the G3a panel nodes (§7 21d). |
| Q4 | Tül/fon recognition | **A real "perde türü" field now** (§3.5, step 21a0): `SHEER`/`DRAPE`/`BLACKOUT`; stor is excluded (own category). The name-based fallback applies only to products with no type. |

No open owner questions remain. Orchestrator-level choices made in this spec:

- the spec-table placement;
- curtain type required at activation, everything else optional (R8a);
- `t_BLACKOUT` 0.08;
- typing the live demo curtains only through a separate admin edit if wanted.

## 9. Out of scope

- Stretchable curtain width (G5/16e0c-d).
- Ceiling pocket ("perde kutusu").
- Stor, jaluzi and plise mounting.
- Valance products.
- Curtains on interior-wall openings (not in `room.openings`).
- Per-panel positioning of a pair.
- Changing the rail-per-opening rule.

## 10. Architect review items and where they are applied (rev 3–5)

| Item | Where |
|---|---|
| R1 `wallCentreDistance` signature, all `curtainOnRail`/standoff callers, round-trip tests | §3.3 Hanging, `wallCentreDistance`, other users; 21a |
| R2 per-track `ceilingRailSegments`, layer add refused over a recessed spot | §3.3 Recessed spots; §5.3; 21a |
| R3 data-driven geometry; flag gates UI and new writes; removal-only is not gated | §0; §3.1 Capability; 21a, 21c tests |
| R4 legacy daylight exactly 0.35; product over layers only, coverage union within a layer | §4.2 Daylight |
| R5 legacy and 1-layer rails render as today; renderOrder per child mesh | §4.1; §4.2 Transparency; 21b |
| R6 shared object-only trigger, touch without DELETE, same-value no bump, INVERSE, S3 cases | §3.5 Database guards |
| R7 importer write order, rollback lists, NOOP reason, owner-import justification | §3.5 Importer |
| R8 option (a), required at activation, CSV untyped | §3.5 API; vendor panel; editor |
| R9 admin PATCH keeps moderation current | §3.5 Admin |
| R10 AI placement onto the auto-order free layer | §3.3 Auto order; 21a; 21e |
| R11 per-panel fabric and rings incl. mobile derivative | §4.4 (failed; owner decision B, load-time split); 21d |
| R12 sequential merges of the OpenAPI regenerations; 21a–21c may precede 21a0 | §7 Ordering |
| O1 `pruneCurtainLayers` in commit | §3.4 |
| O3 `CURTAIN_LAYER_TIGHT` WARNING when s < 0.6 | §4.2 |
| O2 rod may drop when layers are added; notice and test | §3.3 Ceiling |
| O4 nested `curtain: { curtainType }` DTO and response | §3.5 API and DTO |
| O5 split only overlapping stacks; side-by-side curtains stay, silently | §3.2 split; §3.3 `CURTAIN_LAYER_UNASSIGNED` |
| O6 0/33 guard rationale in the migration header; the rehearsal is the real gate | §3.5 backfill |
| O7 task 64 clamp order confirmed; layered reach in 21c | §3.3 O7 |
| N1 §8 wording R8a | §8 |
| N2 nested `curtain` everywhere | §3.5 API, admin, rollout step 5 |
| N3 shared modelKey→type constant module, no pinned digest changes | §3.5 Import |
| N4 flag-off behaviour on layered rails | §3.4 Flag off |
| P1 recess refusal on a WALL→CEILING switch | §3.3 Recessed spots |
| P2 mesh names confirmed | §4.1 |

## Review log

| Rev | Date | Change |
|---|---|---|
| 1 | 2026-11-10 | First draft from the owner request; code facts verified on `origin/main` 7e86d9a3 |
| 2 | 2026-11-10 | Owner answers Q1–Q4. New §3.5 and step 21a0 (curtain type table, frozen G3a backfill, triggers, API, vendor and admin, rollout). Role is SHEER/DRAPE/BLACKOUT with a type-first rule. 21d is in scope with the panel-node check first. Daylight gains BLACKOUT. |
| 3 | 2026-11-10 | Architect review R1–R12 + O1/O3 (§10); line refs refreshed against `origin/main` c4bd444f |
| 4 | 2026-11-10 | Optional review items O2, O4–O7 |
| 5 | 2026-11-10 | Re-review text fixes N1–N4 and P1–P3 |
| 6 | 2026-11-10 | 21d: R11 check failed (merged by material); owner decision B (load-time split by connected components, tie rule, fallback C), `OCCLUSION_MAX_OPEN` 0.02, UI and tests |

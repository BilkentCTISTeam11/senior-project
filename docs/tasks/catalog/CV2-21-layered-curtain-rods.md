# CV2-21: layered curtain rods (korniş up to 3 layers, one curtain per layer)

Status: rev 1 (spec draft, 2026-11-10). Base: `origin/main` 7e86d9a3 (PR #102 merged). Awaiting architect review.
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
- No DB migration. The schema change is one optional rail field. It needs a new scene capability key `curtain-layers-v1` behind a new
  flag `CURTAIN_LAYERS_ENABLED`, because an older client would strip `layers` when it saves.
- With the flag off, behaviour is byte-for-byte today's.
- Rendering: one rod or track per layer on shared brackets. Deep generated folds (measured 9.8–13.5 cm) are compressed per rail along z
  so neighbouring layers never intersect. The transparent tül gets a render order per layer. Daylight combines the layers by role
  (sheer or opaque) and by open fraction.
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
  - `addCurtainRail` (:4502-4521) adds one rail per opening and refuses overlap.
  - `setCurtainRailLength`, `setCurtainRailMount` and `setCurtainRailHeight` (:4522-4585).
  - `removeCurtainRail` (:4586-4602) deletes the curtains on the rail in the same undo step.
  - `hangCurtains` (:862-890) re-hangs every curtain at the standoff.
  - `curtainPlacement` (:981-1016) puts a new curtain on the nearest rail. When none is given, it uses the first empty rail. A bundle's
    curtains are spread **side by side** along one rail (`slot {index, count}`).
  - `curtainsOnRail` (:956).
  - Duplicate (`findDuplicatePlacement` :1939, curtain branch :1984-1991) offsets the copy *along* the rail.
  - Replace (`computeReplacement` :2636, :2679-2686).
  - Drag (`moveItem` :4099, curtain snap :4159-4180).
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
  - `CurtainRailControls` (`sheets/StyleSheets.tsx:626-760`) on the window card handles add (ceiling or wall), mount chips, length and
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
    gives 422 `FEATURE_DISABLED {feature:'curtain-layers-v1', flag:'CURTAIN_LAYERS_ENABLED'}`. Removing `layers` is no change.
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
  - Order the rail's curtains by role, SHEER first, and by product name within the same role.
  - Assign up to 3 layers. Side-by-side curtains that do not overlap along the rail cannot share a layer, so if the result would need
    more than 3 layers, extra curtains stay unassigned (§3.3 `CURTAIN_LAYER_UNASSIGNED`).
  - Re-hang everything (`hangCurtains`).
  - It is one undo step and makes the design dirty, so the user saves it.
- The server never splits: not on load, not in the opening fan-out, not in AI merges. `reconcileOpeningBindings` already preserves
  `layers` through its spread copies; a test pins this.
- Old clients cannot strip `layers`: they get 409 `SCENE_CAPABILITY_REQUIRED` and open the design read-only (existing path).

### 3.3 Engine rules (`packages/scene-engine/src/curtainRails.ts`, `validation.ts`, new `curtainLayers.ts`)

- **`effectiveLayers(rail)`** returns `rail.layers ?? [{}]`.
- **`layerOfCurtain(scene, railId, itemId)`** returns the slot index, or null for an unassigned curtain. An unassigned curtain on a
  legacy rail hangs at 0.22 as layer 0.
- **Hanging.** `curtainOnRail(rail, wall, along, height, rod, width, layer = 0)` uses `railLayerStandoff(rail, layer)`. Every caller
  passes the slot index: `hangCurtains`, `curtainPlacement`, `findDuplicatePlacement`, `computeReplacement`, `moveItem` and
  `reconcileOpeningBindings`. `wallCentreDistance` (validation :166) expects the layer standoff, so a front-layer curtain is not
  `WALL_ITEM_DETACHED`.
- **Ceiling.** `railLocalCeiling` samples the rod lines of **all** layers (back and front standoffs) and takes the minimum. A dropped
  ceiling edge between the back and front tracks then lowers all of them together: one profile, one height.
- **Role.** `curtainLayerRole(product)` returns `'SHEER' | 'OPAQUE'`.
  - v1 matches a word token in the product name or slug: `tül|tul|sheer|vual|voile` gives SHEER, anything else OPAQUE. This is pure and
    reviewed. Fixtures: all 33 G3a names ("Şantuk Tül", "Kruşeli Tül") and the demo `tul-perde`.
  - Owner Q4 covers a typed field later.
- **Auto order.** On add, a SHEER takes the **backmost** free layer and an OPAQUE takes the **frontmost** free layer.
  - If the rail is full, the editor offers to add a layer (up to 3) or to replace a curtain. It never stacks.
  - The user can reorder (§5) and the engine never re-sorts afterwards.
- **New validation codes** (parity server/editor, all through `validateScene`).

| Code | Severity | When |
|---|---|---|
| `CURTAIN_LAYER_DUPLICATE` | BLOCK | One item id in slots of two rails. Within a rail, schema refine refuses it. |
| `CURTAIN_LAYER_STALE` | WARNING | The slot names a missing item, a non-curtain item, or a curtain not hanging on this rail (`railAt`). The slot is treated as empty and the editor clears it on the next edit. |
| `CURTAIN_LAYER_UNASSIGNED` | WARNING | A rail with `layers` carries a curtain that is in no slot. It hangs at layer 0's line. Message: "Bu perde bir katmana takılı değil." |

- `CURTAIN_NOT_ON_RAIL` / `CURTAIN_NOT_ON_WINDOW` are unchanged. No new BLOCK can fire on stored legacy content: the only new BLOCK
  needs `layers`, which only a flag-on client writes.
- **Width.**
  - Products are never scaled. On add to a layer, the editor picks the family member (SIZE family, `swapFamilyMember` :4018) with the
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
| `addCurtainToLayer(railId, k, product)` | Places the curtain (family size fit), writes the slot, re-hangs. A filled slot is refused (UI offers "Değiştir"). |
| `swapCurtainLayers(railId, a, b)` | Swaps two slots (also an empty one) and re-hangs both. |
| `setCurtainLayerOpen(railId, k, open)` | Step 21d. |
| Delete a curtain | Removes the item and clears its slot (same step). The layer stays, empty. |
| Replace a curtain (`computeReplacement`) | Same item id, so it keeps the slot. Re-hung on the slot's line. |
| Duplicate a slotted curtain | The copy goes to the next free layer of the same rail (auto order). With none free: refused with "Bu kornişin tüm katmanları dolu." Today's along-the-rail offset stays for legacy rails only. |
| Drag a slotted curtain along its rail | Stays in its slot. Dragged onto another rail: it moves to a free layer there (auto order), else it snaps back with "Bu kornişin tüm katmanları dolu." |
| Remove the rail / switch mount / length / height | As today: curtains go with the rail. A mount switch keeps the layers and re-hangs them at the new pitch. |
| `addBundle` with ≥ 2 curtains onto one rail | If the rail has layers enabled and enough free layers, the curtains go into layers (auto order) instead of side by side. Otherwise legacy spread, unchanged. |

The flag off hides every layer control, and every action above behaves exactly as today.

## 4. Rendering (`apps/web/src/editor/three`)

### 4.1 Rods and tracks

- **Wall rail** (`RoomShell.tsx:1453-1488`).
  - One rod per layer at `railLayerStandoff(rail, k)`: same height and length, 24 mm, with a finial per rod end.
  - Brackets reach to the frontmost rod, with a cradle per rod (one box per rod on a common arm).
  - Bracket count: `max(2, ceil(length / s) + 1)`, where s = 1.2 m for 1 layer and 1.0 m for 2–3 layers. End brackets sit 0.10 in from
    the ends. Today's 2-bracket layout stays for a 1-layer rail ≤ 1.3 m, so golden images of existing rails don't move.
- **Ceiling korniş** (`CeilingKornis.tsx`).
  - One `kornis-track` box per layer at its standoff. Clips are deepened to span all tracks (`BRACKET.deep + (n − 1) × pitch`).
  - Clip spacing is 1.0 m for 1 layer (today) and 0.8 m for 2–3 layers.
- Draw calls: each rod, track or bracket of a rail is merged into one `BufferGeometry` per material, which gives ≤ 2 draw calls per rail
  whatever the layer count. A unit test counts meshes.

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
  - Pure helper `layerFoldScale(rail, depths)` in scene-engine, with tests.
- **Transparency.**
  - The tül is BLEND alpha 0.85 (G3a §9.5). Curtain meshes on a layered rail get `renderOrder = BASE + k`, with the back layer drawn
    first.
  - Opaque fon in front of a tül: the opaque pass writes depth and hides it correctly.
  - A tül in front of an opaque fon, or two tüls: renderOrder gives back-to-front for every camera on the room side. From outside the wall
    (top or elevation views with faded walls) the order may invert; that is accepted and noted.
  - `depthWrite` stays as G3a ships it.
- **Shadows.** Unchanged: the tül casts none (glass rule) and receives them; fon casts.
- **Daylight** (`lighting.ts:723-850`).
  - The single factor becomes a product over the covering curtains: `factor = Π_k (1 − cover_k × (1 − t_role))`.
    - `t_SHEER` = 0.75 and `t_OPAQUE` = 0.35, the existing value.
    - `cover_k = 1 − open_k × 0.75`: an open curtain leaves its stacked quarter over the glass.
  - The product is clamped at ≥ 0.1.
  - A single opaque curtain stays exactly 0.35, so goldens of opaque-curtain scenes are unchanged.
  - Intentional visible change: a legacy design whose only curtain is a tül brightens from 0.35 to 0.75. The golden is updated and the
    change is named in the PR.
  - `Lights.tsx:183-195` passes role and open per curtain instead of width only.

### 4.3 Mobile performance and LOD

- **Budget.**
  - A G3a pair is ≤ 25k triangles (mobile cap, no simplification). Three layers on one window add ≤ 75k, typically 20–35k with tül and
    fon.
  - Measured acceptance: on the reference phone (mobile WebView), a room with 3 windows × 3 layers keeps the 16e0 Q4 budget (+10 %
    frame time against the same room with 1 layer each).
- **Occlusion skip** (touch devices only, deterministic). A back-layer curtain is not drawn when all three hold:
  - a front layer on the same rail is OPAQUE and closed (`open` ≤ 0.05);
  - that front layer covers the back one's span along the rail;
  - the camera is on the room side of the wall.
  - The skip is reverted while that back curtain is selected.
- **No new LOD levels.** The existing mobile derivative (`buildMobileDerivative`) stays the LOD. Fold compression costs nothing (a
  matrix).

### 4.4 Open state (step 21d)

- Per layer `open` 0..1.
- The pair GLB's two panels (`panel0`/`panel1` nodes from `gen_textile.py:649`) are scaled along x toward their outer ends: width factor
  `1 − open × 0.75`, anchored at the outer edge. This reads as gathered fabric with denser folds.
- Animated 300 ms, like `useOpenProgress` for sliding doors.
- **Precondition:** the frozen G3a GLBs must expose the two panel nodes separately. 21d starts by checking this and refuses itself, with
  a note, if they are merged.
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

## 6. Catalogue, pricing, licences, M9

- **v1 (21a–21d) needs no new catalogue rows.** The 33 G3a curtains and the demo curtains work as they are. Rails stay free scene
  fittings: no price line, as today.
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

Each step is one reviewable PR-sized unit on `feat/cv2-21-*`, with architect and reviewer passes as usual. 21a–21c are the owner's
request; 21d–21f are optional follow-ons.

### 21a: schema, capability, engine (no UI)

- Schema `CurtainRailLayerSchema` and `layers` with refine.
- Capability `curtain-layers-v1`, flag `CURTAIN_LAYERS_ENABLED`: API env, `design.features.curtainLayers`, sharing features,
  `assertCurtainLayers` (422) and the web `SUPPORTED_SCENE_CAPABILITIES`. OpenAPI and api-client regenerated if the features DTO changes.
- Engine:
  - `railLayerStandoff`, `effectiveLayers`, `layerOfCurtain`;
  - a layer param on `curtainOnRail`, layer-aware `wallCentreDistance`, `railLocalCeiling` over all layer lines;
  - `curtainLayerRole`, `splitLegacyStack`, `layerFoldScale`;
  - the three validation codes;
  - the daylight product rule.
- Tests:
  - Schema: legacy parse unchanged, 0/4 layers refused, duplicate within a rail refused, a strip test showing why the key is needed.
  - Capabilities: required iff layers. API e2e: 409 for a client without the key, 422 flag off, unchanged stored layers saveable with the
    flag off.
  - Engine: layer standoffs for both mounts, legacy rail byte-identical poses (golden `window-rails.json`/`window-door-rails.json`
    unchanged), the reconcile fan-out preserves layers, the ceiling minimum over front lines (a dropped area edge between tracks), each
    validation code with a mutation, `splitLegacyStack` ordering (tül back) and the >3 overflow, fold scale examples from §4.2, daylight
    (single opaque stays 0.35, tül 0.75, tül + fon 0.2625, open).
- Acceptance: all package tests and tsc clean. No change in any existing golden except the named daylight-tül one.

### 21b: rendering

- Multi rods and tracks with merged geometry, bracket rules, fold compression, renderOrder and the touch occlusion skip.
- Tests:
  - Unit: mesh and draw-call counts per layer count, bracket counts, a 1-layer ≤ 1.3 m rail unchanged.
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
  - The flag-off run shows no layer UI and saves byte-identical scenes.
- Acceptance: the owner flow works on desktop and phone; validation evidence doc.

### 21d (optional, owner Q3): open/closed per layer

- Preconditions in §4.4: panel nodes separate, toggle, animation, daylight.

### 21e (follow-on): AI

- Capacity per window becomes the layer count of its rail.
- The proposal may add tül + fon to an empty two-layer rail. It never touches existing curtains (standing rule on existing items).
- `ONE_CURTAIN_PER_WINDOW` stays for windows without layers.

### 21f (with G4): sold korniş products

- §6 generator, import set, pricing, `curtainRails[].productId`.

## 8. Open owner questions (each with a recommendation)

1. **Korniş fiyatı.** Recommendation: unpriced in v1, as today. Sold korniş products priced per metre and per channel come later with G4
   (21f).
2. **Existing designs with two curtains on one rail.** Recommendation: never change them automatically on load. A "Katmanlara ayır"
   button on the rail card does the split, and the user's first layer edit on that rail does it too.
3. **Open/closed per layer in v1?** Recommendation: yes, as a simple `Açık`/`Kapalı` toggle (21d). Drag-to-open stays with stretch
   (16d3/G5).
4. **Tül vs fon recognition.** Recommendation: from the product name (tül/sheer) for now, with no DB change. A "perde türü" field in the
   vendor panel comes when vendors start uploading curtains.

## 9. Out of scope

- Stretchable curtain width (G5/16e0c-d).
- Ceiling pocket ("perde kutusu").
- Stor, jaluzi and plise mounting.
- Valance products.
- Curtains on interior-wall openings (not in `room.openings`).
- Per-panel positioning of a pair.
- Changing the rail-per-opening rule.

## Review log

| Rev | Date | Change |
|---|---|---|
| 1 | 2026-11-10 | First draft from the owner request; code facts verified on `origin/main` 7e86d9a3 |

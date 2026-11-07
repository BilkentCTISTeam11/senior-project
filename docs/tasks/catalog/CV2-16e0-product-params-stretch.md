# CV2-16e0 — Product params, stretch kit and host binding (foundation)

Status: spec rev 1 (not yet architect-reviewed). Base: `origin/main` 202a6d57 (live). ClickUp: z8tj1hpgxy (stretchable products); also
serves z8tj1hu16u and z8tj1hpght. Language of this doc: English; user-facing copy is Turkish (section 6).
Part of CV2-16 (`CV2-16-catalogue-completion-plan.md`, "16e", lines 336-380); item 8 of `CV2-00-catalog-plan.md`.

16e0 is the **mechanism only**: the data model, the scene field, the stretch kit, pricing, host binding and the editor handles. It
ships with two proof families (LED strip, radiator). Curtain and blind content lands in 16d3, looks in 16e4/16e5, skirting in 16e4.

## 0. Who needs 16e0

| Consumer | Needs from 16e0 | Source |
|---|---|---|
| 16c LED profiles / linear lighting | stretch length, edge host, METRE price | plan :310-320, :372 |
| 16d2 `cam-bolme` partitions | stretchable frame kit | plan :317 |
| 16d3 curtains, rails, blinds | `params.width`, `params.open` (0..1), RAIL / OPENING host | `CV2-16d0-openings-rebase.md` §4.4 (branch `docs/cv2-16d0-openings`; 16d0 explicitly excludes 16e0) |
| 16e1-16e5 looks | params items, wall-span host, price units | plan :336-380 |
| Skirting per metre | profile kit, WALL span host, METRE price | plan :50, :376; `CV2-10-skirting-presets.md` presets stay until then |

## 1. Verified baseline and the gap

All citations are file:line on `origin/main` 202a6d57.

### 1.1 Scene

- `PlacedItemSchema` (`packages/scene-schema/src/index.ts:321-348`) has: id, productId, variantId, assetVersion, position, rotationY,
  anchor, wallIndex, parentItemId, origin, and the CV3/MOD optionals `config` (:336), `runId`, `slot`, `runOffset`, `compositionId`
  (:347). **There is no params field and no host field.**
- The doc comment (:317-320) states "Scale is always 1 (FR-VND-07) ... Dimensions come from the product record, never from here,
  except for a configured module (CV3 `config`)". So today size is fixed per product.
- `config` is the one existing size override: `PlacedItemConfigSchema` carries width/height/depth with CV3 maxima (:300-306, `.strict()`).
- `CurtainRailSchema` (:389-396) is a scene-level list `curtainRails` (:582): id, wallIndex, offset, length (>0, <=20), height, mount.
  A curtain is an ordinary `perde` item that must stand on a rail: `CURTAIN_CATEGORIES = {'perde'}`
  (`packages/scene-engine/src/validation.ts:123`), wall-distance exemption on a rail (:543-550), `railAt`
  (`packages/scene-engine/src/curtainRails.ts`); height rule `CEILING_HUNG_CATEGORIES` (`mountRules.ts:34`).
  Curtain width is the product width: it cannot adapt to the rail or window.
- `BaseboardSchema` (index.ts:409) is a room-wide strip, not a product (CV2-10 presets are specs only, see 1.5).

### 1.2 Dimensions, bounds, collision

- `geometricSize` (`scene-engine/src/geometricSize.ts`) uses the measured GLB bounds (`boundsWidth/Depth/Height`) and falls back to the
  listing dimension. `productDimsOf` (`productDims.ts:48`) is the one mapper shared by server (`DesignsService.catalogFor`) and web
  (`dimsOf`).
- `itemDims(item, catalogue)` (`itemDims.ts:45-52`) and `effectiveProduct` (:30-43) are the **single seam** for per-item size: with
  `item.config` they replace width/depth/height and null the height map. `itemDims.guard.test.ts` enforces that every size read in
  engine and editor goes through them (header comment `itemDims.ts:1-8`). Lighting already reads size through it
  (`lighting.ts:6`, `:415`), so a stretched length flows into light placement for free once `itemDims` knows params.
- The web draws an item's GLB with `useGLTF(url)` and clones the scene per instance (`apps/web/src/editor/three/PlacedItemMesh.tsx:888-891`).
  A mesh literally named `Glow` is the fixture's emissive part (:925). A configured module is drawn procedurally by
  `ConfiguredItemMesh.tsx` (CV3), a precedent for "geometry computed from stored numbers, not from a fixed GLB".
- Editor drag handles exist (`dropHandle.ts:36` `TOUCH_HANDLE_RADIUS = 0.14`; `PlacedItemMesh.tsx` handle meshes around :1212).

### 1.3 Capabilities (this corrects the plan)

- `packages/scene-schema/src/capabilities.ts:9-20`: `SCENE_CAPABILITIES = ['custom-furniture-v1','custom-furniture-v2','modular-v1']`;
  `SCENE_CAPABILITY_FLAGS` maps each to a `FeatureFlagKey` (`'CUSTOM_FURNITURE_ENABLED' | 'MODULAR_ENABLED'`), and a test asserts every
  key has a flag. `requiredSceneCapabilities(scene)` (:31-47) derives the needed keys from scene content; header `X-Scene-Capabilities`
  (:23).
- The API refuses a write with `409 SCENE_CAPABILITY_REQUIRED` (`details.missing`) when stored **or** submitted scene needs an
  undeclared key (`apps/api/src/rooms/designs.service.ts:575-588`; header read in `designs.controller.ts:27`).
- The web declares only `['custom-furniture-v1','custom-furniture-v2']` (`apps/web/src/editor/editor.api.ts:243`); `modular-v1` is not
  declared (flag off). Flags live in `apps/api/src/config/env.schema.ts:20,26`.
- **Plan correction.** CV2-16 line 90 says the `features` marker and `409 CLIENT_OUTDATED` exist only in the CV2-04 spec, and 16x
  proposes building them. On main the equivalent mechanism **already exists** (CV3-01a Part D). 16x for params therefore reduces to
  "add keys to `capabilities.ts`"; no new marker or error code. CV2-10's `skirting-presets-v1` is not in the list (spec only).
  This should be fed back into the CV2-16 plan (16x text) and CV2-16d0.

### 1.4 Cost

- `CostLine` (`scene-engine/src/cost.ts:28-35`) has `unitPrice` only, no quantity or unit; one line per placed item
  (:152-159), vendor subtotal adds `unitPrice` (:187). Surfaces are the only quantity lines: `SurfaceCostLine` with `unit: 'M2'|'LITRE'`,
  `quantity` (ceil to 0.01 m², :232-235) and `total = round2(quantity * unitPrice)` (:236); `round2` at :263.
  Door/window products use an `opening:<id>` line (:161-178). CV3 configured modules and runs are listed with no price (:122-147).
- `Product.price` is a single Decimal (`apps/api/prisma/schema.prisma:604`); there is no per-metre price or unit on an OBJECT.

### 1.5 Lighting and worktop, curtain rails, skirting

- `FixtureType` already has `LED_STRIP` and `LINEAR` (`lighting.ts:8-18`); `FIXTURE_PROFILES.LED_STRIP` at :74, `LINEAR` at :121;
  `LINEAR_SPLIT_LENGTH = 1.2` m (:167): a body this long gets two lights. `FLUSH_FIXTURES` includes both (`mountRules.ts:~25`).
- **Worktop is already parametrised by CV3, but only inside kitchen runs.** `KitchenRun.worktop` is `{ finish }` only; the slab is
  derived per run and never stored (`index.ts:555-559`); `WORKTOP_MAX_PIECE = 3.6` splits at module boundaries
  (`runs/constants.ts:43`), front overhang and open-end rules (:39-41), cost lines in `runs/runCost.ts` (no price, quote-only, cost.ts:86).
  Capability `custom-furniture-v2` covers it (`capabilities.ts:39`). **16e0 must not touch kitchen-run worktops.**
- Skirting today: only the room-wide baseboard (index.ts:409). CV2-10 is a spec (`skirting-presets-v1`, `baseboard.preset`), not on main.
- Worker GLB allow-list (`apps/worker/src/catalog/glb-budget.ts:4-19`) has meshopt, quantization, texture transform, clearcoat,
  transmission etc.; **no `EXT_mesh_gpu_instancing`**.

### 1.6 The gap

1. No way to size a sold OBJECT per placement (only CV3 `config`, which is cabinet-specific and unpriced).
2. No scene field for a binding (rail/opening/wall span) other than the curtain's implicit overlap and CV3's `runId`.
3. No pricing by length or area for OBJECT items.
4. No authoring/runtime convention for a GLB that can be stretched without distorting its ends.
5. No catalogue data for allowed ranges (`product_param_specs` does not exist).

## 2. Data model

### 2.1 Axis names (decision, resolves plan-vs-16d3 wording)

The plan says `{length?, width?, height?, depth?}` (CV2-16 :338); 16d0 §4.4 says `params.width` and `params.open`. One vocabulary:
**axes are the item's three size names** (`width` = local X, `depth` = local Z, `height` = local Y), so `itemDims` stays a simple
substitution. A linear item is authored along local X, hence "length" is `width`. Plus `open` (0..1) for curtains and blinds.
No `length` key exists.

### 2.2 `product_param_specs` (Prisma, new migration; 1:1 with an OBJECT product)

Modelled on `product_opening_specs` (`schema.prisma:590-596`, `onDelete: Cascade`).

| Column | Type | Rule |
|---|---|---|
| `product_id` | uuid PK, FK Product | OBJECT products only (a trigger/check, like CV2-03r's SURFACE rule); a product with a spec must have a current validated asset whose kit (2.5) passes |
| `axes` | jsonb | array, 1-2 entries `{axis:'width'\|'height'\|'depth', min, max, step, default, mode:'SCALE'\|'REPEAT'}`; zod-validated on write; `0 < min <= default <= max`, `step > 0`, `(max-min)` multiple of `step` within 1e-6; `mode` per axis (section 3.2) |
| `open_enabled` | bool default false | curtain/blind `params.open` |
| `price_unit` | enum `PIECE`/`METRE`/`M2`/`SLICE` | section 4 |
| `base_price` | decimal(12,2) default 0 | fixed part, TRY |
| `min_billable` | float default 0 | minimum quantity charged (e.g. 1.0 m2 for a blind) |
| `host_kinds` | enum[] | allowed host kinds (2.4); empty = free placement |
| `kit` | jsonb null | worker-derived measurements (2.5), never hand-typed |
| `revision` | int default 1 | bumped on any change; stored with the receipt (section 7) |

The listing dimensions of the product (`width/depth/height`, `schema.prisma:609-611`) mean the **default assembly** (the `default` of
each axis); the GLB bounds measure the same default assembly. Existing `products_dims_positive_finite` still applies.
Catalogue API: product DTOs gain `paramSpec` (null when absent); the vendor/admin screens show it read-only in 16e0.

### 2.3 `PlacedItem.params` (scene-schema)

```
params: z.object({
  width: z.number().positive().max(PARAM_MAX_M.width).optional(),
  depth: ..., height: ...,
  open: z.number().min(0).max(1).optional(),
}).strict().optional()
```
- Absent = the product's default size, exactly as today (byte-identical old scenes, no migration).
- `PARAM_MAX_M` is a schema-level hard ceiling (proposal: width 12, depth 4, height 4) so a stored scene can never carry absurd
  values; the per-product range in `axes` is the real rule (engine, section 6.1).
- Mutual exclusion: an item with `config` must not have `params` (`PARAM_ON_CONFIG_ITEM`, BLOCK in `validateScene`). Old clients drop
  nothing they never wrote because of the capability gate below.
- Stored as the **chosen value**, not a derived pose. Derived caches (slice count, world pose of a host-bound item) are recomputed on
  load, so changing a spec never silently rewrites a design.
- `itemDims` and `effectiveProduct` (`itemDims.ts`) gain a params branch: width/depth/height substituted from `params` (default from
  the spec), height map nulled (like config, :45-52). `itemDims.guard.test.ts` is extended so a direct `product.width` read is still
  a test failure. Config and params branches are exclusive.
- `PlacedItem.host` (2.4) is a second optional field.

### 2.4 `PlacedItem.host`

```
host: z.discriminatedUnion('kind', [
  { kind:'RAIL',    railId },                                   // curtain, blind, sold rail accessory
  { kind:'OPENING', openingId, place:'BELOW'|'ABOVE'|'FILL' },  // radiator under window, blind in reveal
  { kind:'WALL',    wallIndex, from, to },                      // span in metres along the wall: skirting, LED at wall/ceiling edge
  { kind:'ITEM',    itemId },                                   // reserved; not accepted in 16e0 (worktop-to-cabinet is CV3's)
]).optional()
```
- The host is **intent**; `position`/`rotationY`/`wallIndex` stay as the cache, like CV3's `runOffset` (index.ts, ADR-03-1). A pure
  `applyHosts(scene, room)` in `scene-engine` (new `hosts.ts`) derives the cache from the host + params and is run after load and after
  any room, opening or rail edit (the same place 16d0's `reconcileOpeningBindings` runs; ordering: openings/rails first, hosts after).
- Curtains keep their 16d0 identity rule: rail membership stays overlap-based and `CURTAIN_NOT_ON_RAIL` stays BLOCK (16d0 §4.4); for a
  curtain `host:{kind:'RAIL'}` is an optional convenience that (a) clamps and centres `params.width` on the rail, (b) lets the editor
  move the curtain with the rail. If the two disagree the overlap rule wins and the host is dropped with `HOST_LOST`.
- Edge cases: host target removed -> keep last pose, drop `host`, WARNING `HOST_LOST` (never delete the item); host span partly outside
  the wall after a wall resize -> clamp, WARNING `HOST_CLAMPED`.

### 2.5 Capability keys and flag

- New keys in `SCENE_CAPABILITIES`: **`item-params-v1`** (any item with `params`) and **`item-host-v1`** (any item with `host`), both
  mapped in `SCENE_CAPABILITY_FLAGS` to a new `FeatureFlagKey` **`ITEM_PARAMS_ENABLED`** (API `env.schema.ts`, default false; web build flag).
  `requiredSceneCapabilities` derives them from the scene (`items.some(i => i.params !== undefined)`), so the existing 409
  `SCENE_CAPABILITY_REQUIRED` (`designs.service.ts:578`) applies unchanged; nothing is written by an old client.
- Two keys, one flag: curtains/blinds/radiators use both; skirting/LED edge use host. A split lets 16e0a land without host.
- The web adds the keys to `SUPPORTED_SCENE_CAPABILITIES` (`editor.api.ts:243`) only when the flag is on, so with the flag off a design
  that needs them opens read-only (existing behaviour at :245-247).
- With the flag off the server rejects a new `params`/`host` write with the same 422 code family as other flag-gated content
  (follow `CUSTOM_FURNITURE_ENABLED` handling); existing stored values still load.
- Deploy order: API first, then web. After the first such write the API is not rolled back below this release (same as plan :291-297).

## 3. The stretch kit

### 3.1 Asset structure

One GLB, three named top-level nodes (names are the contract; the importer and worker enforce them):

```
Kit (root, no transform)
 ├─ CapStart   end piece at x = 0 .. capStartLen          (non-stretching)
 ├─ Middle     exactly one slice, x = 0 .. sliceLen, origin at slice start
 └─ CapEnd     end piece, authored at x = 0 .. capEndLen
```
- Axis: long axis is +X; the assembled default length is `capStartLen + n0*sliceLen + capEndLen` where `n0` is the authored slice count
  of the default assembly. The GLB stores **only the three parts** (smaller, one source of truth); the default assembly is built at
  runtime with `n0`. The worker derives bounds
  for the default assembly and writes them to `asset.bounds*`, so listing, search and the catalogue card keep working.
- A fixture's emissive part stays a mesh named `Glow` inside `Middle` (and caps if needed), preserving `PlacedItemMesh.tsx:925`.
- A second stretch axis (blind height, `cam-bolme` height) uses the same convention on +Y with nodes `CapBottom`/`MiddleV`/`CapTop`;
  at most two axes per product. Patterns that need both axes at once (a window pane) are out of scope.
- Origin/pivot: kit origin is the centre of the default assembly footprint; the runtime recentres after assembly, so stretching is
  symmetric around the item position unless the editor stretches from one end (section 6.2).

### 3.2 Two modes per axis

- `REPEAT`: the slice is repeated `n = round((len - caps)/sliceLen)` times; the length is quantised to `capsLen + n*sliceLen`, and the
  spec `step` must equal `sliceLen` (importer check). Used for radiator sections, curtain pleats, bookcase modules, blind slats.
- `SCALE`: `Middle` is stretched continuously along the axis to `len - caps`; the spec `step` is a UX step (e.g. 1 cm). Valid only when
  Middle has a uniform cross-section (extrusion-like): LED strip, worktop slab, rail, skirting, light profile.
- Caps never scale. Cap length is read from the worker-derived `kit`.

### 3.3 Authoring in Blender (documented for the asset window; not code)

1. Model the product at default size, +X long, units metres, applied transforms, origin at the footprint centre.
2. Split at two cut planes perpendicular to X: everything left of the first plane is `CapStart`; one repeating period between
   plane 1 and plane 2 is `Middle`; the rest is `CapEnd`. Cut planes must lie on loops with identical vertex layout so the slice tiles
   without seams (REPEAT) or have constant cross-section (SCALE).
3. UVs: for SCALE, U in metres along X so texture density is constant (the runtime scales U with X, see 3.4); for REPEAT, a slice's
   UV tile is identical per slice.
4. Name the three nodes exactly; one material per distinct look; no modifiers left unapplied; export glTF binary, meshopt allowed.
5. Budget (mobile): `CapStart + CapEnd + Middle` <= 4k triangles combined; default assembly <= 6k; max assembly <= 20k (checked by the
   worker from `kit` and the spec's max axis).
6. Fixture kits: `Glow` mesh name; `Middle` emissive surface uses a shared material so stretching does not multiply draw calls.

### 3.4 Runtime assembly in the web

- New `StretchKitMesh` in `apps/web/src/editor/three/`, used by `PlacedItemMesh` when the product has a `paramSpec` (replacing the plain
  clone path at :888-891; the existing tint/glow/shadow handling at :925+ is reused on the assembled group).
- Pure helper in `scene-engine` (no three.js): `kitPlan(kit, spec, params) -> { n, len, partOffsets[] }` (the unit-test target).
  Web side builds geometry from the plan:
  - clone each part's geometry; for SCALE, bake the X scale into the vertex positions and multiply UV U by the same factor
    (no mesh `scale`, so normals/lighting and texture density stay correct); for REPEAT, translate copies.
  - merge slices per material with `mergeGeometries` into one mesh per material (so draw calls = material count, independent of n).
  - cache by `(productId, assetVersion, planKey)`; at most 8 cached assemblies per product; dispose on unload.
- No `EXT_mesh_gpu_instancing` (not in the worker allow-list, `glb-budget.ts:4-19`; adding it is explicitly not needed here).
- Interaction: while a handle is dragged, the preview re-plans per animation frame from the pure `kitPlan` and reuses cached slice
  geometry; the full merge runs on pointer-up (touch) or throttled to 30 Hz (desktop).
- `open` (curtains/blinds) is applied as a runtime morph over the same plan (stack-side gather via per-slice offset along X; blind slat
  block scaled in Y keeping `CapBottom`). The slice-level hook exists in 16e0 (`openFraction` in `kitPlan`); the visuals and drag
  gesture are 16d3.

### 3.5 Bounds and collision with the stretched size

- All engine footprints, wall-distance, floor and ceiling checks read `itemDims`, which now returns the stretched size (2.3), so
  validation, snapping, `lighting.ts` and `mountRules.ts` pick it up without per-site changes. Rotated footprints use the existing
  `footprintCorners` helpers.
- Height map is null for a params item (like config), so surface-support falls back to the box top.
- Opening/door collision: a floor radiator or tall partition that stretches into a door swing is a `BLOCK` for a new/changed value and
  a `WARNING` for a kept stored one, matching the diff-against-stored rule 16d0 uses (§2.2 sliding clearance).
- Max extent: `validateScene` rejects `width` over the spec max and over the wall length when `host.kind:'WALL'`.
- Server and editor share the engine; `itemDims.parity.test.tsx` (web) is extended with a params case.

### 3.6 Mobile performance

- Limits: <= 64 slices per axis per item (importer rejects a spec that allows more); default assembly <= 6k triangles, max <= 20k.
- One draw call per material per item; shadows: only the merged mesh casts; fixture kits share one `Glow` material.
- Measure on the reference phone with the existing touch profile: 20 radiators + 10 LED strips + 4 curtains at max stretch, frame time
  not worse than the same scene with fixed items by more than a stated budget (proposal: 10 %). Result goes into the validation doc.
- Touch: assembly runs on pointer-up, drag shows a cheap bounding-box ghost (the same approach touch picking already takes,
  `PlacedItemMesh.tsx:~890` comment about touch raycast).

## 4. Pricing

### 4.1 Model

`price` (existing) is the **unit price**; `product_param_specs` adds `price_unit`, `base_price`, `min_billable`.

```
quantity = PIECE: 1
           METRE: length along the stretched axis, metres
           M2:    width * height, m2
           SLICE: n (REPEAT slice count; radiator sections, shelf bays)
billable = max(quantity, min_billable)           // only when min_billable > 0
line     = round2( base_price + billable * (price + variant.priceDelta) )
```
- Rounding: METRE and M2 quantities round **up** to 0.01 (same rule as surfaces, `cost.ts:232-235`); SLICE and PIECE are integers; the
  line total uses `round2` (:263). The variant delta applies per unit (so a colour upcharge scales with length).
- `unitPrice` in the existing `CostLine` keeps meaning "price of one unit"; `CostLine` gains optional `unit`, `quantity`, `lineTotal`
  (absent = today's behaviour for every fixed item). `summarizeCost` uses `lineTotal ?? unitPrice` for vendor subtotal and grand total
  (:187 today adds `unitPrice`). Surfaces keep `SurfaceCostLine`; no `CostLine` redesign (16d0 §5 keeps that out of scope too).
- Inquiry snapshots and vendor subtotals include the quantity and unit so a quote can show "3.40 m x 120 TL/m".
- Examples: LED strip METRE (no base); worktop METRE; curtain METRE of width with `base_price` for hardware; blind M2 with
  `min_billable 1.0`; radiator SLICE with `base_price` for valves/fittings.

### 4.2 Which model for which family (recommendation)

| Family | Unit | Base | Why |
|---|---|---|---|
| LED strip, skirting, rail | METRE | 0 | sold by cut length |
| Radiator | SLICE (sections) | yes | sold by section count; fixings are a base |
| Curtain | METRE of width | optional | fabric by width |
| Blind | M2, min 1 m2 | optional | industry rule |
| Worktop (free-standing) | METRE | 0 | |

Band pricing (plan :48 "deterministic bands in an overlay file") supplies `price`, `base_price`, `min_billable`; the owner checks the
sample sheet.

### 4.3 Quota and events

A params item is one placed item for `entitlements.assertUser` and PLACE events (plan :98). Host-generated looks are 16e1's concern.

## 5. Host binding behaviour (engine rules)

All rules are pure functions in `scene-engine/src/hosts.ts`, used identically by `validateScene` (server) and the editor.

| Host | Placement result | Params clamp | Notes |
|---|---|---|---|
| `RAIL` (curtain, blind) | centred on the rail span, at standoff `CURTAIN_RAIL_STANDOFF` (`curtainRails.ts:17`), height from `railHeight` | `width <= rail.length`; min/max from spec | rail trimmed/moved by 16d0 reconcile -> `applyHosts` re-clamps. Overlap rule still authoritative (2.4). |
| `OPENING` `BELOW` (radiator) | wall = the opening's wall, centred on the opening, bottom at the product's mount height, flush to wall | `width <= opening.width` (spec `max` may be smaller) | opening resize/move recentres; removal -> `HOST_LOST` |
| `OPENING` `FILL` (blind in reveal, later) | inside the reveal | width/height = opening reveal | only after 16d3 |
| `WALL` span (LED at edge, skirting) | along the wall from `from` to `to`; anchor WALL or CEILING per product | `width = to - from` (stretch drives `to`) | cut at floor-level openings is skirting's own rule (16e4); wall-end clamp |
| `ITEM` | not accepted in 16e0 | | worktop-to-cabinet is CV3's (see below) |

- **LED strip along an edge.** Light type stays `LED_STRIP`/`LINEAR` (`lighting.ts:8-18`); `LINEAR_SPLIT_LENGTH` (:167) already adds a
  second light for long bodies, so stretching changes light count with no new code. Emissive geometry always, real lights within the
  existing slots (plan :349-350). Edge hosts for **ceiling perimeter** are `WALL` span + `anchor CEILING`; coves belong to 16e1.
- **Worktop.** CV3 already derives the kitchen-run worktop and its splits/cutouts/cost (1.5). 16e0 therefore provides **no cabinet
  binding**. A free-standing worktop product (vanity top, bar counter, desk surface) uses SCALE stretch with METRE/M2 pricing and no host;
  it is the last family and optional (owner question Q4). A kitchen worktop stays in CV3.
- **Curtain and rail.** `scene.curtainRails` (index.ts:582) stays the rail model; 16d3 adds the optional rail `productId`. 16e0 only
  needs `RAIL` hosts to reference `rail.id`.

## 6. Validation and editor UX

### 6.1 Validation codes (engine, parity server/editor)

| Code | Severity | Rule |
|---|---|---|
| `PARAM_NOT_ALLOWED` | BLOCK | `params` on a product with no spec, or an axis the spec does not list |
| `PARAM_OUT_OF_RANGE` | BLOCK (new/changed), WARNING (stored, spec revised) | outside `[min,max]` |
| `PARAM_OFF_STEP` | WARNING + snap | not on a step; the server never rewrites, the editor snaps |
| `PARAM_ON_CONFIG_ITEM` | BLOCK | both `config` and `params` |
| `HOST_KIND_NOT_ALLOWED` | BLOCK | kind not in `host_kinds` |
| `HOST_INVALID` | BLOCK | target id missing or on another wall |
| `HOST_SPAN_OUT_OF_WALL` | BLOCK new / `HOST_CLAMPED` WARNING stored | span outside `[0, wallLength]` |
| `HOST_LOST` | WARNING | see 2.4 |

The API fills a `paramSpecs` map from the catalogue snapshot (as `designs.service.ts` collects catalogue ids), the editor from `products`.
"New or changed" is diffed against the stored scene, the same method 50-A and 16d0 use.

### 6.2 Editor UX

- Selecting a params item shows **two end handles** on the stretch axis (and top/bottom for a second axis). Dragging an end moves that end
  and keeps the other fixed; the item position is re-derived. Handles reuse the existing handle system (`handleDrag.ts`,
  `handlePriority.ts`, `TOUCH_HANDLE_RADIUS` 0.14 m) so they do not conflict with camera orbit or item drag; touch targets are >= 44 px.
- Values snap to `step` (REPEAT: to whole slices). While dragging, a dimension label shows the live length (existing `DimensionLine.tsx`).
- Beyond the range the handle stops at the limit with a short toast; no negative or zero length is reachable.
- Properties sheet: numeric field(s) per axis (cm), min/max shown, stepper buttons (+/- one step), and for priced items the estimate line.
- Host: "Pencerenin altına yerleştir" / "Rayın üzerine yerleştir" picks, then the item follows its host; unhosting leaves it in place.
- Duplicate and undo/redo preserve `params`/`host` exactly (extends `editor.duplicate.test.ts`); copy to another design keeps values.
- Pre-16e3 look wizard flows are not part of 16e0.

### 6.3 Turkish copy (draft; the owner/Dilara may adjust)

| Context | Text |
|---|---|
| Length field | `Uzunluk (cm)` |
| Width / height / depth | `En (cm)`, `Yükseklik (cm)`, `Derinlik (cm)` |
| Range hint | `{min}-{max} cm arası, {step} cm adımlarla` |
| Min / max | `En az {min} cm`, `En fazla {max} cm` |
| Sections | `Dilim sayısı` (radiator: `Dilim sayısı`), `{n} dilim` |
| Price line | `{qty} m x {price} TL/m = {total} TL (tahmini)` |
| Host picks | `Pencerenin altına yerleştir`, `Rayın üzerine yerleştir`, `Duvar boyunca yerleştir` |
| Rail missing | `Önce bir ray ekleyin. Perde rayın üzerine asılır.` |
| Host lost | `Bağlı olduğu {pencere/ray} silindi; ürün olduğu yerde kaldı.` |
| Clamped | `Ürün, duvar/pencere ölçüsüne sığacak şekilde kısaltıldı.` |
| Spec changed | `Ürünün ölçü aralığı değişti; ölçü en yakın geçerli değere getirildi (kaydedilmedi).` |
| Out of range block | `Bu ölçü bu ürün için geçerli değil.` |

## 7. Importer: param specs and pinning

- Param specs travel as a **pinned overlay** `param-specs.json` next to the existing overlays (precedent: `category-roles-bulk-r1.json`,
  plan :95-99). Entry: `{ sourceId, axes, openEnabled, priceUnit, basePriceBand, minBillable, hostKinds }`; zod-validated by
  `packages/catalog-manifest` with a freeze test and the spec hash recorded in the import receipt, like other pinned files.
- Prices are not in the overlay: the bands file still sets `price` (plan :48). `basePriceBand` indexes into that bands file.
- The **worker** derives `kit` (cap lengths, slice length, node names present, triangle counts, uniform-cross-section check for SCALE)
  from the GLB; the importer compares kit vs. spec: REPEAT requires `step == sliceLen` within 1e-4; `min/max/default` must satisfy
  `caps + n*slice` for all allowed n; default assembly must equal the listing dimension within 1 cm; triangle budget (3.3).
  A mismatch is a gate reason (`param_spec_kit_mismatch`), never auto-corrected.
- Gate: `role_unsupported` (`gate.ts:281`) is lifted for stretch records of allow-listed generator sources only (same pattern as 16d1-lite
  openings), and the ceiling-origin rule (plan :89) needs the receipt-bound `originPolicy` path for `renoda-fixture` LED strips (16c).
- Write: the spec row is written in the **same transaction** as the product (CV2-03r style); re-import with a changed overlay bumps
  `revision`; a placed item pinned at `assetVersion` (index.ts:325) keeps working because the kit is versioned with the asset.
- Existing placed items when a spec changes: values are clamped on load with `PARAM_OUT_OF_RANGE` WARNING; nothing is rewritten until the
  user saves (Q7).

## 8. Slice plan

Each part is one spec-sized, reviewable PR (architect then code/web/API/security reviewers, per the working agreement).

| Part | Size | Content | Depends on |
|---|---|---|---|
| **16e0a** schema + capabilities | S | `params`/`host` in `PlacedItemSchema`, `item-params-v1`/`item-host-v1`, `ITEM_PARAMS_ENABLED`, `requiredSceneCapabilities`, round-trip tests, web declared list behind the flag | none |
| **16e0b** catalogue data + API | M | `product_param_specs` migration, DTO `paramSpec`, engine `itemDims`/`effectiveProduct` params branch, `validateItemParams`, `paramSpecs` snapshot in designs service, parity tests | 16e0a |
| **16e0c** cost | S | `CostLine` optional `unit/quantity/lineTotal`, subtotal change, inquiry snapshot, rounding tests | 16e0b |
| **16e0d** kit runtime | M | `kitPlan` (pure), `StretchKitMesh`, merge/cache, perf harness, programmatically generated fixture kit in tests, Blender authoring note | 16e0b |
| **16e0e** editor | M | end handles, snap, sheet fields, Turkish copy, price line, duplicate/undo, Playwright desktop + touch | 16e0c, 16e0d |
| **16e0f** importer + gate | S-M | overlay, worker `kit` derivation, mismatch gate, same-transaction write, receipt pin | 16e0b (parallel to 16e0d) |
| **16e0g** host binding | M | `hosts.ts` (`applyHosts`), RAIL/OPENING/WALL rules, `HOST_*` codes, editor host pick, reconcile ordering with 16d0 | 16e0b, 16e0e; reconcile hook needs 16d0b to be merged first |

16e0g can be cut into 16e0g1 (OPENING + WALL, needed by the radiator and LED strip proofs) and 16e0g2 (RAIL, waits for 16d0b/16d3).

### 8.1 Order of the five families

1. **LED strip.** SCALE, WALL-span/edge host, existing `LED_STRIP`/`LINEAR` lighting; no dependency on 16d. Proof for 16e0d/e/g1. Feeds 16c.
2. **Radiator.** REPEAT by section, OPENING `BELOW` host, SLICE price. Proof of REPEAT and base price. No 16d dependency (windows exist).
3. **Curtain.** SCALE or REPEAT pleats, RAIL host, `open`. Content and the open/close gesture are 16d3; it needs 16d0b rail reconcile.
4. **Blind.** Two axes, M2 price, `min_billable`; 16d3, and the NVIDIA comparison in 16g-lite.
5. **Worktop (free-standing).** SCALE, METRE; lowest priority; may be dropped (Q4). Kitchen worktops stay CV3.

Skirting and looks wave use the same mechanism in 16e4 (profile kit with `Middle` only, caps optional, mitre logic in 16e4).

## 9. Out of scope

- Kitchen-run worktop (CV3, `custom-furniture-v2`) and any cabinet host (`ITEM` reserved but rejected).
- Looks (`scene.looks[]`, cove, niche, wainscot, backlit ceiling): 16e1+.
- Curtain/blind content, pleat deformation visuals, open/close drag gesture, daylight tied to `open`: 16d3 (only the `open` field and
  `openFraction` plan hook land here).
- Door/window scaling (16d0 keeps ±5 cm fit and no render stretch).
- Recessed hosts and ceiling recess (04g, CV2-09 flag).
- Skirting presets (CV2-10) and per-wall skirting UI; the skirting product itself is 16e4.
- `EXT_mesh_gpu_instancing` and any GPU instancing.
- Two-axis simultaneous patterns (window panes), bendable or curved stretch, non-axis-aligned stretch.
- Real ordering/cart; waste factor (separate branch `docs/cv2-waste-factor`).
- Mobile app native editor; only the shared web editor/WebView path is covered.

## 10. Tests and acceptance

**Unit (scene-schema/scene-engine)**
- Schema: params/host strict; old scenes parse identical; `requiredSceneCapabilities` returns the new keys exactly when needed; every key
  has a flag (existing test extended).
- `itemDims`/`effectiveProduct` params branch: width/depth/height substitution, height map null, config exclusive; the guard test fails
  on a direct product-size read.
- `kitPlan`: REPEAT counts at min/default/max, quantised snapping, SCALE exact length, caps never scale, 64-slice cap, `openFraction`.
- `validateItemParams`: range, step, unknown axis, params on config item, spec revision (stored WARNING vs new BLOCK).
- Cost: METRE/M2/SLICE/PIECE rounding boundaries (0.001 up to 0.01, exact 0.01, min_billable, base price, variant delta, vendor subtotal,
  grand total); an item without spec has byte-identical lines to today.
- Hosts: each kind x (apply, resize host, move host, delete host, wall resize clamp), idempotence (`applyHosts` twice is identity).

**API**
- 409 `SCENE_CAPABILITY_REQUIRED` for params/host with an old client header; flag off rejects new writes; stored values still load.
- Catalogue DTO exposes `paramSpec`; migration constraint tests (`min<=default<=max`, OBJECT only, cascade).
- Cost snapshot parity: server and editor produce the same lines for the same scene.

**Web**
- `StretchKitMesh` renders default, min and max assemblies from a generated kit (no Blender in CI); draw-call count independent of n;
  dispose on unload.
- Playwright (desktop + touch): place LED strip, drag the end handle, value snaps and label updates, save, reload, equal; radiator under a
  window follows a window resize; stale-client save returns 409 and reload works; undo/redo and duplicate keep params.
- `itemDims.parity.test.tsx` params case.

**Importer/worker**
- Kit derivation on three fixture GLBs (SCALE, REPEAT, broken names); mismatch reasons; same-transaction spec write; re-import bumps
  `revision`; freeze test of `param-specs.json`.

**Acceptance**
1. An LED strip and a radiator can be placed, stretched within their ranges on desktop and touch, priced at the right unit with the
   rounding above, lit (LED), saved, reloaded and shared with identical results.
2. Old clients never lose params/host (409 path), and with the flag off nothing new can be written.
3. Collision, lighting and cost all read the stretched size (no stale fixed dimension anywhere; guard test green).
4. Mobile budget (3.6) is measured and recorded in the validation doc.
5. Kitchen-run worktops, rails, openings and every old scene behave exactly as before (existing suites unchanged).

## 11. Owner questions (each with a recommendation)

| # | Question | Options | Recommendation |
|---|---|---|---|
| Q1 | Naming: `params.width` (linear = width) vs `params.length` | A: width/height/depth/open (matches 16d0 §4.4 and `itemDims`); B: add `length` | **A**, one vocabulary, no extra key |
| Q2 | Radiator stretch | A: whole sections only (REPEAT); B: any width | **A**, radiators are sold by sections; B only for panel-type radiators later |
| Q3 | Pricing shape | A: per unit only; B: base + per unit (+ optional minimum) | **B** (fittings, hardware, blind minimum) with the bands file feeding `price/base/min` |
| Q4 | Free-standing worktop product | A: include as the 5th family; B: drop for now (CV3 covers kitchens) | **B**; keep SCALE kit ready, decide when a bathroom/bar need appears |
| Q5 | Quantity rounding | A: ceil to 0.01 (as surfaces); B: ceil to 0.1 m (retail cut) | **A**, same rule everywhere; revisit if vendors sell in 10 cm cuts |
| Q6 | Capability keys | A: two (`item-params-v1`, `item-host-v1`), one flag; B: one key | **A**, lets params land before host |
| Q7 | Spec changes after designs exist | A: clamp on load, WARNING, no auto-save; B: block opening; C: auto-rewrite | **A** |
| Q8 | Host removed (window/rail deleted) | A: keep pose, drop host, warn; B: delete item; C: block delete | **A** |
| Q9 | Mobile limits | 64 slices, 6k default / 20k max triangles, +10 % frame budget | **Accept as proposed**; adjust after the 16e0d measurement |
| Q10 | Should the plan text (16x "features marker / CLIENT_OUTDATED") be amended now that CV3's `X-Scene-Capabilities` is on main | A: yes, amend CV2-16 and CV2-16d0; B: leave | **A**, in the 16x slice, one-line edits |

# CV2-16d0 — Openings rebase: CV2-04 rev 2 onto what main has today

ClickUp z8tj1hpghn (doors, windows, curtains as products bound to openings), with z8tj1hpgxy (stretch, later) and z8tj1hrf0t (04g, out of scope).
Status: SPEC rev 4, 2026-11-07, decisions recorded (rev 1 got "revise first" from the architect review; see the review log at the end). Spec only. No code, no database, no server, no push.
Base: `origin/main` 202a6d57 (live on renoda.app). Every "today" claim below cites `file:line` on that commit.
Inputs: `CV2-04-openings-and-legacy-products.md` rev 2 (§2–§5, §9), `CV2-04-architect-review.md`, `CV2-16-catalogue-completion-plan.md`
(16d0–16d4, 16x, 16e0, 0a decisions). Owner decisions of CV2-04 §0 and "Owner answers Q-A..Q-D" stay binding unless this spec says
"supersedes", and each supersession is listed in section 1.2 and asked in section 7.

## 0. Summary

CV2-04 was written before task 50-A. 50-A already shipped most of the *shape* CV2-04 wanted, with a different mechanism:
the product is drawn at scale 1 and **the opening is resized to the product**, through the room PATCH. There is no stretch, no
`effectiveFit`, no new table. This spec therefore:

1. Keeps 50-A's model (resize opening to product, ±5 cm tier, `OpeningFinish.productId`, `opening:<id>` cost line, 422
   `OPENING_PRODUCT_INVALID`) and **extends** `product_opening_specs` with five nullable columns. It adds no second table.
2. Defines `effectiveFit` as a pure *classifier and patch builder* (what the picker shows and what resizing to the product changes), not a
   render scale. FR-VND-07 (scale 1) stays intact in 16d0.
3. Defines `reconcileOpeningBindings` for what main really has: opening finishes (by opening id) and curtain rails (by overlap with a
   window). Curtains need no `openingId` on `PlacedItem`: they hang from `scene.curtainRails` (57-D).
4. Needs **no new scene key**, so it ships **without 16x**. 16x is needed later, by 16d3 (open fraction, rail products), and shrinks
   to adding capability keys because main already has the 409 mechanism (section 3).
5. Splits the work into three code parts (16d0a API/migration, 16d0b engine, 16d0c editor) and the waves of section 4.

## 1. Verified baseline

### 1.1 What main has (file:line)

**Catalogue data**
- `OpeningProductType {DOOR, WINDOW}` and `OpeningOperation {SINGLE_LEAF, DOUBLE_LEAF, SLIDING, FIXED, TILT_TURN}`:
  `apps/api/prisma/schema.prisma:563-573`. `ProductOpeningSpec` (1:1, `product_id` PK, `opening_type`, `operation`): `:590-596`;
  `Product.opening` relation `:659`. Created in `migrations/20261011173430_surface_and_opening_products/migration.sql:42-47`.
- OBJECT-only guarantee by triggers `product_opening_spec_object_only_ins/_upd`:
  `migrations/20261027213000_surface_integrity_on_specs/migration.sql:125-126`.
- A spec is only accepted for an OBJECT whose `anchorType` is WALL: `apps/api/src/catalog/surface-spec.ts:39`. DTO:
  `catalog/dto/surface-spec.dto.ts:34-38` (`openingType`, `operation` only); responses `catalog/dto/product.response.ts:19,171,267`;
  editor batch type `apps/web/src/editor/editor.api.ts:31`; vendor form `apps/web/src/vendor/OpeningSpecFields.tsx`.
- The migration-chain test already knows the table: `apps/api/test/run-migration-chain.cjs:152,292`, fixtures `test/fixtures/chain-{base,head}.sql:34`.
- Dev seed only: 3 doors + 3 windows (`mera-form`, `seed/catalog.json:2311-2432`) with GLBs `seed/assets/models/{door-flat,door-glazed,door-paneled,window-single,window-double,window-grid}.glb`
  (CC0, generated, `seed/assets/LICENSES.md:47-52`). Commit 67b2728a made their frames hollow rings with real `Glass*` panes.
  Their spec rows come from `apps/api/prisma/seed/surfaces.ts:213-226` (`SINGLE_LEAF` for every door, `FIXED` for every window).
  These are the legacy "yapı elemanları" of CV2-04 §1.1, not the 8 new ones.
- The 8 CC0 Renoda doors and windows are **not in the catalogue**. They sit in
  `packages/catalog-manifest/data/selection-r2-sources/fixture-sources.json` (5 doors, 3 windows) and are excluded by policy:
  `fixture-policy.ts:13-14` (kind to category), `:18-26` and `:40-43` (`opening_cv2_04`), `:56-64` (observed set 36/8/26).
  Declared sizes are **outer**: doors 1.04 × 2.17 × 0.13 ("900x2100"), balcony 1.00 × 2.20 × 0.25, double 1.30 × 1.30, single 0.70 × 1.30.
  The two kinds are `door` and `window`; the balcony model is kind `window`, so it would land under `pencere`, which contradicts the owner's Q6 (balcony door under Kapı).
- Importer: `gate.ts:281` fails every non-`object` role with `role_unsupported`; `kapi` and `pencere` are role `opening`
  (`data/category-roles.json:1219,1232`, origin rule `opening-bottom-centre` for `renoda-fixture`, literal in `schema.ts:48`, test `manifest.test.ts:699`).
  The importer writes no opening spec: only the surface path writes specs (`apps/worker/src/catalog-import/surface.ts`); the object path has no `opening`
  branch; batches are kind `SEED` (`apply.ts:371`).
- Tree: `cam-bolme` leaf exists on main (CV2-16a): `apps/api/prisma/seed/catalog-cv216-tree-v1.json:25`, role `object`, mount `floor`, **all origin rules `null`**
  (`data/category-roles-cv216.json:28-41`). `kornis`, `perde`, `stor` are role `opening`, mount `wall` (`seed/category-placement-v1.json`).

**Opening binding (50-A)**
- Fit: `OPENING_PRODUCT_TOLERANCE = 0.05` m absolute per axis, on the product's frame-inclusive `width`/`height`:
  `packages/scene-engine/src/openingProducts.ts:14,57-66`. Refs: `:34-50` (a finish whose opening left the room is ignored).
- Picker: lists `kapi`/`pencere` with `has3d`, **first page of 40, no "more"**: `apps/web/src/editor/sheets/OpeningProductPicker.tsx:45`;
  splits fitting/others `:57-58`; on pick it resizes the opening to the product's `width`/`height` **only** (no sill, no swing) through `resize`
  and then `setOpeningProduct` (`:66-69`, store `editor.store.ts:3613`). `resize` is the room PATCH of `StyleSheets.tsx:769-796`
  (`validateOpeningResize`, then `persist`). Mounted `StyleSheets.tsx:1017-1021`.
- Scene: `OpeningFinish {openingId, productId?, variantId?, style?, color?}` `packages/scene-schema/src/index.ts:471-478`; `SceneDocument.openings` `:578`.
  `RoomOpening` has `type DOOR|WINDOW|OPENING`, `width`, `height`, `sillHeight`, `offset`, `swing` (`NONE`, 4 hinged values; **no sliding**) `:58-64,80-93`.
- Render: `OpeningProduct` draws the GLB at **scale 1**, bottom-centre origin on the sill, centred in the wall (`RoomShell.tsx:185-240`, used `:1346,1459-1462`);
  falls back to the procedural frame while loading or on error. Glass of the model drives window fill and sun shadow (`three/glazedOpenings.ts`).
  No scale, no mirror. `PlacedItemSchema` still says scale is always 1 (`index.ts:317`).
- Server: 422 `OPENING_PRODUCT_INVALID` only for a **new or changed** ref (active, approved vendor, same type, variant belongs):
  `apps/api/src/rooms/designs.service.ts:331-363`. Catalogue snapshot collects opening product ids `:754`. Test `apps/api/test/opening-products.e2e.ts:54-98`.
- Cost: one line per fitted product, `itemId = 'opening:<openingId>'`, `unitPrice = price + variant.priceDelta`, wrong type or unknown is `unpriced`:
  `packages/scene-engine/src/cost.ts:162-181` (shape `:29-36`). Unit tests `openingProducts.test.ts:80-102`.
- Room edits: ids of existing openings survive a PATCH (`apps/api/src/rooms/rooms.service.ts:867-885`); a draft's id changes on confirm and the editor
  re-keys `scene.openings` in scene and history (`editor.store.ts:758,4064-4072`). The only design-wide check on a room PATCH is the **ceiling** one
  (`rooms.service.ts:391-425`); nothing checks or prunes opening finishes.
- Nothing stops a product that has an opening spec from being placed as a free WALL item (category rule only; no server rule).

**Curtains and rails (57-D)**
- `scene.curtainRails: CurtainRail {id, wallIndex, offset, length, height, mount}` `index.ts:389-397,582`. A rail is scene geometry, has **no window id and no
  price**; `railOverWindow` finds "its" window by span overlap, `railForWindow` builds one (`packages/scene-engine/src/curtainRails.ts:116-155`).
  Added only by `addCurtainRail` (`editor.store.ts:3432-3440`); UI `StyleSheets.tsx:513-560`.
- Curtains are ordinary `perde` items, ceiling-hung (`mountRules.ts:34`), width fixed to the product (no stretch). A curtain must hang from a rail:
  `CURTAIN_NOT_ON_WINDOW` is a WARNING (`validation.ts:585`); **`CURTAIN_NOT_ON_RAIL` is a BLOCK** for a wall curtain with no rail under it (`validation.ts:594`, constant `:123`).
  Only the non-WALL variant is downgraded to WARNING for an unchanged stored item (`:989-992`, using the `unchanged` baseline test of `:902-903`); the wall variant is never downgraded and stays that way. So a rail that narrows or moves away from its curtains would make the design unsaveable today.
- **No code moves a rail when its window moves or is resized**: `railForWindow` has one caller (`addCurtainRail`); `setRoom` runs `relevelForRoom`
  (`editor.store.ts:3938-3965`, `:847-860`) which only re-normalises rail *heights* (`mountRules.ts:116`).

**Compat mechanism (16x's premise changed)**
- Main already has scene capabilities: request header `X-Scene-Capabilities`, `requiredSceneCapabilities(scene)`, and **409 `SCENE_CAPABILITY_REQUIRED`** on a write that
  needs a key the client did not declare: `packages/scene-schema/src/capabilities.ts:1-50`, `designs.service.ts:289,465,577-588`, web `editor.api.ts:243-247`,
  `EditorPage.tsx:83-125`. The file's header already says "CV2-04 and CV2-10 add their keys here". Keys today: `custom-furniture-v1/v2`, `modular-v1`.
  Every key must map to a feature flag (`SCENE_CAPABILITY_FLAGS`, `capabilities.ts:18-22`, asserted by a test).
- `SceneDocumentSchema` is a plain `z.object` (`index.ts:564`): unknown keys are still stripped by a client that does not know them.
- Not on main: `product_param_specs`, `params`, host binding (16e0), `scanMatch`, `OPENING_PRODUCT_AS_ITEM`, `features` marker, `CLIENT_OUTDATED`, sliding clearance.
  16e0 and 16x have no spec file yet (`docs/tasks/catalog/` lists only 16a, 16b1a/b, 16c1, 16c2).

### 1.2 Where CV2-04 rev 2 no longer holds

| # | CV2-04 rev 2 says | Main today | Resolution in 16d0 |
|---|---|---|---|
| 1 | New table `product_opening_profiles` (§2.1) | `product_opening_specs` exists, 1:1, OBJECT-only triggers | **Extend it** (5 nullable columns). No second table (16 plan 0b). |
| 2 | `effectiveFit` stretches up to 8 percent, scale X/Y (§2.4, Q2) | Product drawn at scale 1; picking resizes the opening; tolerance is **±5 cm** absolute | **Supersedes Q2.** Fit stays ±5 cm (16 plan 0b). `effectiveFit` classifies and builds the opening patch; no render scale. |
| 3 | Q1/Q-A: resizing the room opening is a new explicit action (§2.5) | Already the only mechanism (`resize` room PATCH, confirm-less, `StyleSheets.tsx:769`) | Keep; add the missing pieces: sill, swing, `designCount` note. |
| 4 | `PlacedItem.openingId` for curtains; rebind on window edits (§2.2, §3) | Rails are scene geometry; curtains hang from rails; no `openingId` | **Drop `openingId`.** Bind rail to window by overlap; reconcile moves the rail. |
| 5 | `features` marker + 409 `CLIENT_OUTDATED` (§2.3), built by 16x | `X-Scene-Capabilities` + 409 `SCENE_CAPABILITY_REQUIRED` exist | Reuse. 16d0 needs no key (section 3). |
| 6 | Door types HINGED/DOUBLE/SLIDING/BALCONY as a new column (§2.9) | `operation` already has SINGLE_LEAF, DOUBLE_LEAF, SLIDING | Map onto `operation`. Balcony is not a column: it is a DOOR whose model is glazed (derived from the model's `Glass*` meshes) plus a style tag. |
| 7 | `OPENING_PRODUCT_AS_ITEM` blocks free placement (§2.6) | Not built; nothing stops a spec product as a WALL item | Keep, as the one new server rule (section 2.5). |
| 8 | Gate: lift `role_unsupported` for fixtures, new `opening` block (§7) | Same gap; plus the importer has **no opening-spec writer** | Gate block and a spec writer, both in 16d1-lite (section 4.1). |
| 9 | Door clear size vs outer, units from `gen_fixture.py` (§5.1) | Fit and card use the product's `width`/`height` = **outer** | Fit on outer; show nominal clear size on the card (two display columns). |
| 10 | `scanMatch` pricing, `CostLine.kind/owned` (§4) | No auto-matcher exists; user replacement of a captured object (M8-12) already creates an ordinary priced item (`capturedEdits.ts`) | **Deferred** to the matcher's owner. 16d0 keeps the `opening:<id>` line and adds nothing for `owned`. |
| 11 | Sill from the product is implicit | Picker sends only width/height; a balcony door (2.2 m) on an opening with sill 0.9 is refused by `validateOpeningResize` | `sill_height` column; patch carries it. The picker still never edits `type` (a balcony window opening stays a window; question 11). |
| 12 | Catalogue legacy retirement T0–T3 with the editor re-pointing | Unchanged; depends on replacements being ACTIVE | 16d4, out of scope. |

## 2. The 16d0 engine

### 2.1 Data: five nullable columns on `product_opening_specs` (migration, additive)

| Column | Type | Meaning | Constraint |
|---|---|---|---|
| `clear_width` | float | Nominal clear passage in m (the "90" of a "90 × 210" door); display and sort only | `> 0`, null ok |
| `clear_height` | float | Nominal clear height in m | `> 0` |
| `sill_height` | float | Sill the product is meant for (window 0.9, balcony door 0, glazed door 0) | `>= 0`; DOOR rows must be `0` or null |
| `slide_depth` | float | Depth of the surface track/stack in front of the wall plane (SLIDING only) | `> 0`, `<= 0.30`; **only when `operation = SLIDING`** |
| `stack_hint` | text | `LEFT`, `RIGHT` or null: the side the moving panel stacks to in the model as drawn | enum CHECK; SLIDING only |

Rules: product `width`/`height`/`depth` stay the **outer** frame-inclusive size that 50-A fits on (`products` columns, unchanged).
`clear_* <= outer` is checked by the importer gate and by the vendor DTO (a CHECK cannot read `products`). Existing rows keep all five NULL and behave exactly as today.
Migration rules (16 plan rollback section): forward-only, inverse SQL as a comment, content-version touch on `products` when a spec changes, added to
`run-migration-chain.cjs` (insert with and without the columns, the CHECKs, the SLIDING-only refusals) and to `chain-{base,head}.sql`.
No enum change: `OpeningOperation` is enough (`SINGLE_LEAF` hinged, `DOUBLE_LEAF` double, `SLIDING` sliding; `TILT_TURN` and `FIXED` stay for windows).
Curtains, rails and blinds get **no** opening spec in 16d0 (16d3 decides, section 4.4).

### 2.2 `effectiveFit` (pure, `packages/scene-engine/src/openingProducts.ts`)

```
effectiveFit(spec, product: {width, height}, opening: {type, width, height, sillHeight, swing})
  -> { state: 'EXACT' | 'FIT' | 'RESIZE' | 'TYPE_MISMATCH',
       dWidth, dHeight,                       // product minus opening, metres
       patch: { width, height, sillHeight?, swing? } | null,
       needsSwing: boolean }
```
- `TYPE_MISMATCH` when `spec.openingType !== opening.type`.
- Else `EXACT` when both deltas are within 1 mm, `FIT` when both within `OPENING_PRODUCT_TOLERANCE` (0.05, unchanged constant), otherwise `RESIZE`.
- `patch` is what picking does: product outer `width`/`height`, **recentred**: `offset' = clamp(offset - dWidth/2, 0, wallLength - width')` (rev 2; today's picker leaves `offset` and grows to the right), `sillHeight = spec.sill_height` when set (else the opening's own); `swing` is added only
  when `needsSwing` is true, to the first valid value (below). `patch` is null for `EXACT` and for `TYPE_MISMATCH`. The patch is checked with `validateOpeningResize` (wall ends, neighbours, sill + height <= ceiling); a failing patch makes the product `RESIZE_BLOCKED` in the picker (disabled, with the reason: `TOO_WIDE`, `TOO_TALL`, `OVERLAPS`). `effectiveFit` returns that reason when the caller passes the wall and ceiling.
- `needsSwing`: `operation` SINGLE_LEAF/DOUBLE_LEAF on a door with `swing = NONE`; or SLIDING without a stack side (`INWARD_LEFT/RIGHT` are reused as "stacks left/right", inward/outward ignored,
  as CV2-04 §2.9). Hinged default: `INWARD_LEFT`; sliding default: `stack_hint`, else `INWARD_LEFT`. The picker shows the chosen swing and lets the user flip it
  (the existing opening swing control, `StyleSheets.tsx`, still edits it).
- `productFitsOpening` stays as a thin wrapper (`state` is `EXACT` or `FIT`), so existing callers and tests keep working.
- Sorting in the picker: `EXACT`, `FIT`, then `RESIZE` (labelled "oda ölçüsü değişir"), mismatches never listed.
- **No scale.** The render path (`RoomShell.tsx:185-240`) is unchanged in 16d0 except for the sliding door below. A stored finish whose product no longer fits after a manual resize still renders at scale 1
  (gap or overlap in the wall hole) and gets a WARNING (2.4).

Sliding door render and clearance (16d2 lifts balcony-sliding; a plain sliding door ships in the 16d1 door wave):
- Render: the model is drawn closed, mirrored in X when the opening's stack side differs from `stack_hint` (negative X scale with winding fixed). This is the one render transform in 16d0.
- Clearance: `effectiveDoorClearance(opening, spec?)` in `packages/scene-engine/src/geometry.ts` next to `doorSwingPolygon`: HINGED returns today's arc (`validation.ts:383,666`), DOUBLE two quarter arcs of radius `width/2`, SLIDING a rectangle `slide_depth` deep over the stack-side half of the opening, door height. New code `DOOR_SLIDE_CLEARANCE`: BLOCK for a wall item or tall floor item inside it **only for a new or changed assignment** (diffed against the stored scene, like surfaces and 50-A's 422), WARNING for a kept one.
- Input: `ValidationOptions` (`validation.ts:264`) gets `openingSpecs?: ReadonlyMap<openingId, {operation, slideDepth, stackHint}>`; the API fills it from the catalogue snapshot (`designs.service.ts:754` already collects the ids), the editor from `products`. With no product the behaviour is exactly today's.
- Frame volume: the gate z limit for sliding doors is `[-WALL_THICKNESS, slide_depth]`; collision frame stays `OPENING_FRAME_DEPTH` (`geometry.ts:219`, `validation.ts:632`) plus the slide volume.

### 2.3 `reconcileOpeningBindings` (pure, new `packages/scene-engine/src/openingBindings.ts`)

Signature: `reconcileOpeningBindings(oldRoom | null, newRoom, scene, products) -> { scene, notes[] }`; returns the **same scene object** when nothing changes.
Called from `relevelForRoom` (`editor.store.ts:847`) right after `reprojectWallItems` and **before** `pinFixedItems`/`hangCurtains`, so rails move first and curtains follow;
this is the `setRoom` path (`:3938`), which already maps it over `past` and `future` (`:3961-3962`), and `load` (with `oldRoom = null`). Opening ids persist across a PATCH, so identity is by id.

| Event (old to new room) | Opening finish (`scene.openings`) | Rail (`scene.curtainRails`) and its curtains |
|---|---|---|
| Opening **moved** (same id, offset changed) | unchanged (keyed by id) | The rail whose span overlapped the old window (max overlap) moves by the window-centre delta; its curtains translate by the same delta along the wall (`hangCurtains` re-hangs height). Clamped to the wall ends. |
| Opening **resized** | unchanged; fit state is recomputed (`effectiveFit`), not stored | Rail shifts by the centre delta and its `length` changes by `(newWidth - oldWidth)`, clamped to `[0.3, wall length]` (a user-lengthened rail keeps its extra). Curtain items keep their own width (no stretch before 16e0). **Every curtain stays on its rail**: the curtain centre is clamped into `[rail.offset, rail.offset + rail.length]` (translated by the same delta first, then clamped), so `railAt` (`curtainRails.ts`) still finds a rail and the BLOCK at `validation.ts:594` cannot start firing. A curtain wider than the shortened rail keeps its centre on the rail and is reported by the existing frame/wall checks, never by a new BLOCK. |
| Opening **deleted** | Finish is **pruned** (it is already ignored by cost and validation, `openingProducts.ts:34-50`; today it lingers forever). Pruned in scene and history by the same relevel mapping. | Rail and curtains stay where they are (never deleted or silently moved); `CURTAIN_NOT_ON_WINDOW` (WARNING) shows if nothing is under them. The rail still exists, so `:594` does not fire. |
| Opening **type** differs from the product's spec (type edited, or stale data) | Finish kept, product ignored for render and cost as today; WARNING `OPENING_PRODUCT_TYPE_MISMATCH` (new, stored case; new assignments keep the 422) | n/a |
| Wall index changed / wall count changed | Treated as delete plus new: finish pruned only if the id is gone, else kept | Rail untouched (its own `wallIndex` handling in `reprojectWallItems` stays) |
| Draft confirm (id changes) | Re-keyed by the existing `moveOpeningFinishId` (`editor.store.ts:758,4064-4072`); nothing new, no item remap is needed because items carry no opening id | A rail over a draft window has no old identity: unchanged |
| Loaded design, other design of the same room | `oldRoom = null`: prune orphans only, never move a rail (no pre-edit geometry). Not dirty. | Not moved; the rail may sit over nothing until the user edits (documented limitation; today's behaviour) |

**Server fan-out (rev 2; supersedes rev 1's "no fan-out").** On a room PATCH whose openings changed, the server runs the same pure `reconcileOpeningBindings(current, next, scene, dims)` for **every live design of the room**, so a rail in another design is not stranded.
- Where: `rooms.service.ts` PATCH, next to `assertDesignsFit` (`:322` calls it only when the ceiling shape changed; `:391-425` loads the room's designs and one `catalogFor` snapshot). **`designsStamp` is computed and the designs are loaded when `openingsChanged(current, next)` (moved, resized, deleted, type) OR `ceilingShapeChanged`** (rev 4; today the stamp exists only for the ceiling case, so an openings-only PATCH would have no race guard). New `reconcileDesigns(roomId, current, next)` shares that loader.
- Write path (rev 4): the designs are loaded and the pure reconcile is run **outside** the transaction, right after the loader. Inside the existing `$transaction` (`:327-361`), after the room `updateMany` and its compare-and-set on `updatedAt`, and under the `designsStamp` guard (`ROOM_DESIGNS_CHANGED`, `:344-349`), only the writes run: for each design whose reconciled scene differs, `design.updateMany({where: {id, version}, data: {scene, version: {increment: 1}, itemCount}})`. A failed compare-and-set rolls the whole PATCH back and returns `ROOM_DESIGNS_CHANGED` (client retries). Unchanged designs are not written. Unparsable scenes are skipped and logged, as `assertDesignsFit` does (`:402-405`).
- Cap and telemetry: the fan-out handles at most **50 live designs per room**; above that the PATCH is refused with 422 `ROOM_TOO_MANY_DESIGNS` (`details.count`, `details.limit: 50`) before anything is written. Each run logs `room.openings_reconcile` with the design count, the number rewritten and the duration in ms.
- Capabilities: the fan-out needs **no capability check** (`X-Scene-Capabilities`, `designs.service.ts:577`): it writes no new scene key, only existing `curtainRails`, item positions and `openings` entries, so no client can lose a field because of it.
- The PATCH response gains `designVersions: [{id, version}]` for the designs it rewrote. The editor, which also ran the pure function in `setRoom`, **always adopts the server's returned design** for the open design (scene and version), with no scene comparison; an unsaved local edit made after the PATCH is applied on top by the normal autosave. The field is additive: older clients ignore it (and would hit `VERSION_CONFLICT` once, reload, and continue, as for any concurrent save).
- No validation BLOCK is introduced by this write; a reconciled scene is the user's scene with rails and curtains moved together.
- `normalise` (`designs.service.ts`, via `catalogFor`) also prunes orphan finishes on a normal save. A stored misfit gets one WARNING (2.4).

### 2.4 Validation codes (engine, editor/server parity)

| Code | Severity | When |
|---|---|---|
| `OPENING_PRODUCT_MISFIT` | WARNING | A finish's product is `RESIZE` for its opening (the hole no longer matches the product) |
| `OPENING_PRODUCT_TYPE_MISMATCH` | WARNING | Stored finish whose spec type differs from the opening's |
| `OPENING_PRODUCT_AS_ITEM` | BLOCK for a new reference, WARNING for a stored one. Stored baseline = the C1 baseline `previousAnchors` (same productId and anchor in the stored design), the very `unchanged` test of `validation.ts:902-903` that `:989` uses | A `PlacedItem.productId` that has an opening spec (2.5) |
| `DOOR_SLIDE_CLEARANCE` | BLOCK new/changed, else WARNING | 2.2 |

`CURTAIN_NOT_ON_RAIL` (`validation.ts:594`) is **left exactly as it is** (rev 4; rev 2's downgrade is dropped): the reconcile and the fan-out keep curtains on their rails, and a baseline built only from `productId`/`anchor` would also demote a curtain dragged off its rail, weakening the existing BLOCK.
A stored finish never blocks saving after the room changed (CV2-04 finding 8). The 422 `OPENING_PRODUCT_INVALID` is unchanged.

### 2.5 API contract (smallest set)

1. `OpeningSpecDto`/response (`surface-spec.dto.ts:34-38`, `product.response.ts:19`): add the five optional fields; vendor DTO cross-field rules (SLIDING-only columns, `clear <= outer`).
   OpenAPI and `packages/api-client/src/schema.d.ts` regenerated. `OpeningSpecFields.tsx` gains the fields (vendor can edit them; platform products get them from the importer).
2. Editor batch returns the new fields with `opening` (type at `editor.api.ts:31`).
3. `designs.service.ts`: `catalogFor` passes the opening specs to `validationOptions`; new refs of products with an opening spec as `PlacedItem` are refused with `OPENING_PRODUCT_AS_ITEM` (a `hasOpeningSpec` flag on `ProductDims`);
   orphan finishes pruned in `normalise`.
4. **One new write operation for picking (atomic, rev 2).** `POST /designs/:id/opening-product` with `{openingId, productId, variantId?, baseVersion, patch}` (or `productId: null` to clear). In one transaction it: locks the room row (`FOR UPDATE`, compare on `updatedAt`), validates the opening patch with the same rules as the room PATCH (`assertOpeningsFit`, overlap, sill+height under the ceiling), applies it to the room, runs the 2.3 fan-out for all designs of the room, then sets the finish on this design (compare-and-set on `baseVersion`, same 422 `OPENING_PRODUCT_INVALID` rules as `designs.service.ts:331-363`). Either everything lands or nothing: no half state where the room changed and the finish did not. The room PATCH and the scene PUT keep working unchanged for every other flow. Returns the design (as a save does) plus the room view.
   Fallback if the architect rejects a new endpoint: the client keeps the two calls and, when the scene save fails after the room PATCH succeeded, **reverts the room PATCH** to the stored previous opening geometry (a second room PATCH with the saved previous values) and shows `editor.openingProducts.pickFailed` (tr: "Ürün uygulanamadı, oda ölçüleri eski haline getirildi."); a revert that itself fails tells the user the exact previous size. The single operation is preferred.
   No other new error code besides `OPENING_PRODUCT_AS_ITEM` and the validation codes; no change to `OPENING_PRODUCT_INVALID`.
5. Deploy order: migration, API, web, importer data. Rollback: set the batch's products INACTIVE (kill switch); the columns are inert when null.

### 2.6 Pricing by size

- A door or window is a fixed-size product. **Size is a product (or a 05v `SIZE` family member), price is that product's price** plus `variant.priceDelta`:
  `cost.ts:162-181` stays correct and unchanged. Family members of one style are sibling products (`FamilyAxis SIZE` exists, `products.service.ts` imports it); the picker offers siblings as size chips.
- 16d0 centralises the line in one function `openingLinePrice(product, variant) -> {unitPrice, unit: 'PIECE'}` in `cost.ts` so 16d3 and 16e0 can add `METRE`/`M2` (curtains by width) without touching callers. No behaviour change in 16d0.
- Door and window prices count in the design total (CV2-04 Q3, already true on main). Prices of platform products come from `seed-import-defaults` overlay rows for `kapi`/`pencere`/`perde`/`kornis`/`cam-bolme`
  (the pinned files stay untouched; overlay pattern as `category-roles-cv216.json` and `seed-import-defaults-cv216.json`).
- The vendor subtotal and inquiry snapshot already carry `opening:<id>` lines; a vendor sees them as items. Unchanged.

### 2.7 Editor (16d0c)

- `OpeningProductPicker`: facets (type chips derived from `operation`, style from tags), "Daha fazla" for page 2 (the 40 cap at `:45` will bite in 16d1: ~28 doors and ~22 windows plus sizes),
  tier labels from `effectiveFit`, a pick calls the atomic operation of 2.5 (item 4) with the `effectiveFit` patch (width, height, offset, `sillHeight`, `swing`), nominal size on the card, and a note "N diğer tasarım bu odayı kullanıyor" from the rooms API `designCount`
  (`rooms.service.ts:83`) shown in the existing resize path (Q-A: no copy-room option, no extra confirm for `designCount = 1`).
- Catalogue "place" on a product with an opening spec routes to the picker's "which opening?" step (`usePlaceProduct`); a stale client is stopped by the server rule 2.5.
- `OpeningProduct` (`RoomShell.tsx:185`): sliding mirror only.
- i18n tr/en keys; both phone and desktop layouts.

## 3. How 16x relates

**16d0 does not need 16x and 16d1-lite/16d1/16d2 do not either.** Reasons, all verified above:
- 16d0 writes **no new scene key**: finishes already use `OpeningFinish.productId` (live since 50-A); rails are existing `curtainRails`, only their numbers change; curtains stay ordinary items; door type and sliding live on the product spec.
  A stale browser tab that lacks 50-A already strips `productId` today; 16d0 does not widen that exposure.
- The 409 mechanism exists (`SCENE_CAPABILITY_REQUIRED`). The CV2-16 text "exists only in the CV2-04 spec" (plan §1) is outdated; **16x is reduced** to: add capability keys, extend `requiredSceneCapabilities` (`capabilities.ts:32`),
  teach the web to send them (`editor.api.ts:243`), relax the one-flag-per-key rule (a key without a runtime flag, or a flag per feature), and add the stale-client fixture. No `features` marker, no `CLIENT_OUTDATED`.
- What **does** need a key: 16d3 open fraction (`params`, 16e0), sold rails (`curtainRails[].productId`), any 16e0 `host`. Those waves wait for 16x + 16e0. No such field is written before its key is live (plan rollback rule).
- Order consequence: 16d1-lite can ship first (no code beyond importer and gate); 16d0a/b/c can run parallel to 16x and 16e0 specs.

## 4. Waves

Common rules: each wave is a separate DRAFT batch, kind `SEED` superset selection (CV2-04 §7.4: `apply.ts:371`, new records CREATE, unchanged NOOP), platform vendor `renoda-studyo`,
owner photo review as the quality gate, licences recorded per record (CC0 generator version and params hash; CC BY credit on `/credits`, 16h first), no push or live write without the owner's go and a backup.
Source order per the catalog-sourcing decision (CV2-16 §0a.2–3): licensed CC0 / CC BY first, Blender where none exists, and where both exist render at equal size, triangle and texture budget and keep the better (16g-lite).

### 4.1 16d1-lite — gate block, then doors and windows on 50-A as-is (S)

Dependencies: none beyond main. Does not need 16d0.
- **Gate block.** In `gate.ts`, lift `role_unsupported` (`:281`) **only** for `source: renoda-fixture` records whose category role is `opening`, and add an `opening` block: nominal vs outer size, signed z extents against `[-WALL_THICKNESS, max(OPENING_FRAME_DEPTH, WINDOW_SILL_INWARD_REACH)]`, origin receipt (`opening-bottom-centre`, rule already in roles), `Glass*` mesh present for glazed styles, tint material names, new reason codes, tests. `fixture-policy.ts`: point at a **new** source file `fixture-sources-openings.json` instead of editing the pinned 36-row set (`:56-64`); the 8 exclusions are lifted by that file; reclassify the balcony model to kind `door`. Pinned roles/defaults untouched: overlay files.
- **Spec writer.** The object path writes one `product_opening_specs` row per product in the same transaction (type from the category, `operation` from the record). 16d1-lite writes only `opening_type` and `operation`; the 16d0a columns stay null. `cam-bolme` never gets a spec row (4.3).
- **Assets.** The 8 existing CC0 renders (A's `gen_fixture.py`, "generated by Renoda"). Size data: outer, as declared (doors 1.04 × 2.17; windows per source) so the 50-A ±5 cm fit holds. Note the consequence: a door labelled "90 × 210" opens a 1.04 × 2.17 hole. Show the nominal in the name until 16d0a lands.
- **Acceptance of the writer:** `kapi` and `pencere` map to mount `wall` and anchor `WALL` (`category-roles.json:1219-1232`; the importer writes `anchor_type` from the record, `apply.ts:525`). A test proves the writer refuses (or the DB refuses) a spec row for a product with another anchor or for a SURFACE: `surface-spec.ts:39` for the API path, the OBJECT-only trigger (`20261027213000...migration.sql:125-126`) for the importer path.
- **Implementation notes (16d1-lite code, 2026-11-07).** The gate block, the pinned file `fixture-sources-openings.json` (raw sha256 in `fixture-policy.ts`, `validateOpeningFixtureRows`) and the spec writer (`opening.ts`, `apply.ts` `insertRecord`, rollback ignore list) are in code. **Deferred to the descriptor/adapter step of the live wave:** the loader that reads the openings file, builds the `renoda-fixture` records with their `opening` block and enforces `validateOpeningFixtureRows` in the real pipeline (it needs A's GLBs for the measured `Glass*` mesh and material names, and the `kapi`/`pencere` price defaults). z extents are measured with z = 0 at the wall centre: `[-(T/2 + OPENING_OUTER_REACH), T/2 + max(OPENING_FRAME_DEPTH, WINDOW_SILL_INWARD_REACH)]`; `OPENING_OUTER_REACH = 0.15` is provisional until the real GLBs are measured.
- Decided (section 7, question 2): nominal size on cards. Owner decides: publish the 8 as ACTIVE or keep DRAFT until the 16d1 wave (recommend ACTIVE, they show at once in the existing picker).

### 4.2 16d1 — door and window waves 1a/1b (M)

Dependencies: 16d0a (columns), 16d0b (engine), 16d0c (picker) merged; 16d1-lite gate block live; 16c is independent.
- **Sources.** No licensed CC0/CC BY door or window model has been found for this style of product (ABO has none: CV2-04 §1.2). Default Blender (`gen_fixture.py` door/window kinds, CC0). Before generating, spend one hour searching Poly Haven and NVIDIA `simready-assets` for door/window models; any hit enters the equal-budget comparison (16g-lite). Counts from CV2-16: ~28 doors, ~22 windows.
- **Contents.** 1a: hinged styles at 80/90/100 × 210, one DOUBLE_LEAF 140 × 210, one SLIDING 180 × 210 (needs 2.2), windows in the size set 0.6/0.9/1.2/1.5/1.8 wide, heights 1.2/1.4, plus balcony doors as DOORS (hinged 0.9 × 2.2 and sliding 2.1 × 2.2, `sill_height 0`). 1b: the remaining sizes and colour variants (COLOUR family axis).
- **Generator contract (frozen with A, CV2-04 §5.1):** explicit `clear_*`, outer size, `sill_height`, `slide_depth`, `stack_hint`, closed pose, left hinge, origin at the clear opening centre on the inside wall face, hash-pinned, triangle and texture budget line.
- Owner decides: size set and the first sliding door; whether windows ship with `TILT_TURN` (recommend `FIXED` and `SINGLE_LEAF` windows first, tilt later).

### 4.3 16d2 — glass doors and `cam-bolme` glass partitions (M)

Dependencies: 16d1 gate and 16d0 (glazed doors); partitions also need **16e0 params** (stretch) and 16x (a capability key if they carry `params`); pre-merge gate G1 (section 7): the owner confirms Dilara (`z8tj1h9n52`, owner of the glass/mirror task and of 50-A) was informed. Agents do not contact her.
- **Glass doors** (`full_glass`, hinged and sliding balcony): same pipeline as 4.2; the glazed look comes from the model's `Glass*` meshes and the existing `onGlass` reporting (`glazedOpenings.ts`), so they light the room and cast sun correctly with no new field.
  Measure transmission cost in the mobile WebView first (CV2-16 plan §16d2); if too high, touch uses the alpha fallback. Worker GLB allow-list already has transmission, IOR, volume (CV2-16 §1 Worker GLB row).
- **`cam-bolme`** (`apps/api/prisma/seed/catalog-cv216-tree-v1.json:25`, role `object`, floor mount, origin rules all `null`): floor-to-ceiling item, frame profile kit plus panes, stretch by `params`. Its origin rule needs a receipt-bound `originPolicy` (`gate.ts:393-402`, as CV2-16c uses). It is **not** an opening product (no wall hole): it is a floor item with a stretch kit, so it belongs to 16e0, not to `product_opening_specs`.
- **Source.** Blender (nothing licensed fits a parametric partition); compare against any NVIDIA glass wall found at equal budget.
- Owner decides: the transmission budget result (alpha fallback or not), glass finish set (clear/frosted/fluted/tinted/mirror from the 0a.7 preset list), partition width range.

### 4.4 16d3 — curtains, rails, blinds incl. drag open/close (M, last)

Dependencies: 16x (new capability key), **16e0 params and host binding**, 16d0b rail reconcile, 16h credits before any NVIDIA blind, 16g-lite for the blind pick.
- **What ships without 16e0:** fixed-width curtains (today's model, hung on rails, priced as items) and the rail reconcile of 2.3 need neither 16e0 nor 16x, so the first curtain batch can ship right after 16d0b. **Sold rails** need 16x (capability key) but not 16e0. Stretch (`params.width`) and drag open/close need both.
- **Binding.** Curtains stay ordinary `perde` items on a rail (no `openingId`). 16d3 adds to the rail: an optional `productId` (sold korniş/rail, priced as an item line) and, through 16e0, the curtain's `params.width` (stretch kit) and `params.open` (0..1). Rail-to-window identity stays overlap-based plus 2.3.
- **Sources.** Curtains: Blender pleats × CC0 fabrics (ambientCG, Poly Haven) (ABO's 17 "perde" are wall art, 14 move to `tablo`, CV2-04 Q8); NVIDIA curtains and `blinds_window_*` (CC BY, 152k–609k triangles) decimated and compared at equal budget against parametric blinds; rails: Blender.
  Blinds merge slats into one mesh, or `EXT_mesh_gpu_instancing` is added to the worker allow-list with a viewer test (CV2-16 §1 Worker GLB row).
- **Drag open/close.** `params.open` stored per item (saved, shared); one-finger drag on the panel or a blind's bottom rail, no conflict with camera orbit; curtains gather to the stack side by a baked pleat deformation, blinds scale the slat block; clamped to the window; daylight follows the fraction. Mouse and touch.
- Owner decides: fabric palette size, whether blinds ship in the first curtain batch or after the NVIDIA comparison.

## 5. Out of scope

- **04g recessed spot** (separate spec, `docs/cv2-04g-recessed-spot` branch; needs CV2-09 recess flag and a ceiling host).
- **Waste factor** (separate branch `docs/cv2-waste-factor`; surfaces and per-metre items).
- **Legacy `mera-form` retirement** T0–T3, e2e repointing, seed split, vendor removal (16d4, after the replacements are ACTIVE).
- `scanMatch`/"owned" pricing and any auto-matcher; `CostLine` redesign.
- Render stretch of doors or windows; the CV2-04 8 percent stretch.
- Animated door opening beyond today's `openDoors` view state (`editor.store.ts:599`).
- Room copy before resize (Q-A answered: not built).
- 16e0 itself (params, host, stretch kit) and 16x itself.

## 6. Tests and acceptance

**Unit (scene-engine)**
- `effectiveFit` matrix: EXACT/FIT/RESIZE at 0, 1 mm, 5 cm, 5 cm + 1 mm per axis; TYPE_MISMATCH; sill patch for a balcony door on a 0.9-sill window; `needsSwing` for each operation; `productFitsOpening` wrapper unchanged (existing `openingProducts.test.ts:46-61` stay green).
- `effectiveFit` recentre and limits: `offset' = offset - dWidth/2` clamped at both wall ends; sill patch pushing sill + height over the ceiling gives `TOO_TALL`; neighbour overlap gives `OVERLAPS`.
- **Narrowing opening with a curtain present** (the review blocker): a window narrows or moves, its rail shrinks or shifts, every curtain centre is still inside the rail, and `validateScene` on the result has no `CURTAIN_NOT_ON_RAIL` BLOCK; same assertion for a curtain wider than the new rail.
- `CURTAIN_NOT_ON_RAIL` stays BLOCK: dragging an already-stored curtain (same id, product, anchor as the stored design) off its rail is still a BLOCK; no downgrade path exists.
- `reconcileOpeningBindings` matrix: window move, resize (wider, narrower, user-lengthened rail), delete, wall change, type change, draft confirm re-key in history, `oldRoom = null`; same-object identity when unchanged; two windows on one wall; a rail trimmed by its neighbour.
- `effectiveDoorClearance`: hinged equals today's polygon; double; sliding rectangle; BLOCK only for new or changed assignment; parity editor store vs server `validateScene` on one scene.
- `openingLinePrice` equals today's line for every existing fixture (`openingProducts.test.ts:80-102`).

**API**
- Migration and chain test: columns, CHECKs, SLIDING-only refusals, OBJECT-only triggers still fire, inverse SQL commented; `run-migration-chain.cjs` and chain fixtures extended.
- `opening-products.e2e.ts` extended: 422 unchanged for wrong type/unknown; `OPENING_PRODUCT_AS_ITEM` (new BLOCK, stored WARNING); orphan finish pruned on save; `DOOR_SLIDE_CLEARANCE` new vs kept; snapshot returns specs.
- Vendor DTO: cross-field rules, `clear <= outer` refusal, OpenAPI diff reviewed.
- Fan-out: PATCH an opening on a room with two designs (one open, one other) both holding a rail and a curtain; both designs' rails and curtains move, versions increment once, an unchanged third design is not written, a concurrent design save yields `ROOM_DESIGNS_CHANGED` with nothing written (also for an openings-only PATCH, which had no stamp before), a room with 51 designs is refused with `ROOM_TOO_MANY_DESIGNS` and nothing written, the log line carries count and duration, a scene without new keys needs no `X-Scene-Capabilities`, and the response lists `designVersions`.
- Atomic pick: the operation applies room patch and finish together; with a forced failure at the finish step the room is unchanged (rollback), a stale `baseVersion` returns the version conflict with the room unchanged, and an `OPENING_PRODUCT_INVALID` product leaves the room unchanged. Fallback path (if chosen): scene save fails after the room PATCH, the client reverts to the stored previous geometry and shows the Turkish message; a failing revert shows the previous size.
- `cam-bolme` is excluded from opening specs: the importer writes no spec row for it, the API refuses one (not WALL anchor / not an opening type), and the trigger test covers a floor-anchored OBJECT with a spec.
- Importer: gate unit tests for the `opening` block and each new reason code; idempotent re-run (second run NOOP); rollback of an openings batch; the spec row is written in the same transaction; a record with `opening` role but source other than `renoda-fixture` still fails `role_unsupported`.

**Editor (Vitest + Playwright, desktop and mobile viewports)**
- Picker: tiers and labels, pagination past 40, sill and swing applied, sliding mirror, nominal size shown, no-fit message, flow unchanged for products with null columns.
- Moving or resizing a window in the room sheet moves its rail and curtains; undo and redo restore them (history relevel); another design of the room opens without mutation and not dirty.
- Editor: after a window edit the open design adopts the server's returned design (no comparison) and the next autosave does not conflict.
- Place from the catalogue on an opening product routes to the picker; a stale client drop is refused by the server.
- E2E on isolated stack (API 3101, web 5274, DB `keyif_catalog_e2e`, Redis 6): pick door, resize, price in the cost sheet, save, reload, delist product then save.

**Acceptance (16d0 done when)**
1. Every existing 50-A flow is unchanged for a product whose five columns are null (regression run of the existing opening tests).
2. A balcony door product fits a **DOOR** opening of any sill: the patch sets `sillHeight` to 0 and the resize is not refused. (Converting an existing balcony *window* opening into a door is out of scope, see question 11: the picker never edits `type`.)
3. Moving or resizing a window moves its rail and curtains in this design **and in every other design of the room** (server fan-out); every curtain stays on its rail, so no `CURTAIN_NOT_ON_RAIL` BLOCK appears; deleting the window leaves rail and curtains in place with the existing warning.
3b. The fan-out has its guard (stamp for openings and ceiling changes, work outside the transaction, 50-design cap with `ROOM_TOO_MANY_DESIGNS`, count and duration logged) and needs no capability check; `CURTAIN_NOT_ON_RAIL` is unchanged.
4. No scene key was added; the capability header behaviour is untouched; `SceneDocumentSchema` round-trips every stored fixture byte for byte.
5. Cost for a fitted door is identical before and after; one function owns the line.
6. Independent architect review of this spec, then code, web/editor, API and security reviewers per part; evidence recorded in a `CV2-16d0-validation.md`.

## 7. Decisions (2026-11-07)

Owner decisions are marked **Owner**; technical decisions taken by the orchestrator on the recommended option are marked **Orchestrator**. All dated 2026-11-07.

| # | Question | Decision | By | Effect on this spec |
|---|---|---|---|---|
| 1 | Fit rule (supersedes CV2-04 Q2) | Product at its own size, opening resized to it, ±5 cm tier, no stretch | Orchestrator | 2.2; no render scale |
| 2 | Door size labels | Cards show the nominal clear size ("90×210"); fit uses the outer size | **Owner** | `clear_*` columns (2.1), picker card (2.7) |
| 3 | Balcony doors | Under Kapı as DOORS (already CV2-04 Q6) | Orchestrator | 4.1/4.2: balcony models reclassified from kind `window` to `door` |
| 4 | Sliding door side | Room swing L/R is the stack side; the picker sets it | Orchestrator | 2.2 `needsSwing` |
| 5 | Rails | Sold, priced products in 16d3; free scene parts until then | **Owner** | 4.4: `curtainRails[].productId` behind 16x |
| 6 | Order | 16d1-lite ships first | Orchestrator | 3, 4.1 |
| 7 | Dilara | The owner tells her personally. Agents never contact her. No notify step exists in this plan | **Owner** | Pre-merge gate G1 below |
| 8 | Live read-only count of legacy opening specs | Yes; the orchestrator runs it before 16d0a | Orchestrator | Input to `OPENING_PRODUCT_AS_ITEM` baseline (2.4) |
| 9 | Glass transmission fallback | Alpha fallback on touch if too heavy | Orchestrator | 4.3 |
| 10 | `scanMatch` / "Sende var" pricing | Deferred until an auto-matcher exists | Orchestrator | Out of scope (5) |
| 11 | Balcony window opening to a door | Out of scope; the user adds a door opening instead | Orchestrator | Acceptance 2 |
| 12 | Atomic pick | One API operation, with the client-revert fallback kept | Orchestrator | 2.5 item 4 |
| 13 | Fan-out to the room's other designs | Yes | Orchestrator | 2.3 |

### Pre-merge gates

- **G1 (before 16d0a merges, and again before 16d2 merges):** the owner confirms "Dilara was informed". Without that confirmation the PR is not merged. This is the only Dilara-related step; no agent messages her.
- **G2 (before 16d0a work starts):** the read-only live count of decision 8 is done by the orchestrator and its result recorded in `CV2-16d0-validation.md`.

## 8. Review log

| Rev | Date | Change |
|---|---|---|
| 1 | 2026-11-07 | First spec on main 202a6d57. |
| 2 | 2026-11-07 | Architect review "revise first" applied. Blocker: `CURTAIN_NOT_ON_RAIL` is a BLOCK (`validation.ts:594`), baseline corrected; reconcile keeps curtains on rails; `:594` gets the `:989` unchanged-baseline downgrade; narrowing-opening test. Should-fix: balcony acceptance reworded to DOOR openings, window-to-door conversion asked (Q11); server fan-out of reconcile to all designs of the room with write path, transaction and `designVersions` (2.3); resize recentres with sill/TOO_TALL cases; atomic pick endpoint with revert fallback (2.5, Q12); importer writer mapping test (4.1). Nits: what 16d3 ships without 16e0 (4.4); AS_ITEM stored baseline named (2.4); question references tidied (4.1 points at question 2); tests added for cross-design fan-out and `cam-bolme` exclusion. |
| 3 | 2026-11-07 | Owner and orchestrator decisions recorded; section 7 is now a decisions table with gates G1 (owner confirms Dilara was informed) and G2 (live count). The agent-notifies-Dilara step is removed. |
| 4 | 2026-11-07 | Re-review fixes: the `:594` downgrade dropped (BLOCK unchanged, test that a stored curtain dragged off its rail stays BLOCK); race guard covers openings changes, reconcile runs outside the transaction, CAS writes only inside; 50-design cap (`ROOM_TOO_MANY_DESIGNS`), count and duration logged; editor always adopts the returned design, `designVersions` additive; no capability check needed for the fan-out. Tests and acceptance updated. |

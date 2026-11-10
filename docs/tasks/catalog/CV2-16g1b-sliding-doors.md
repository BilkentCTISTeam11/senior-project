# CV2-16g1b: sliding doors (barn, pocket, sürme) in the editor and the catalogue, and curtain rails for doors

Status: rev 2 (orchestrator, 2026-11-09). Architect review (APPROVE WITH CHANGES) is applied in §9, which overrides §1–§8 where they conflict; factual errors of rev 1 are also fixed inline. Branch `feat/cv2-16g1b-sliding` from `origin/main` 5a5c3982. File:line references are on that commit unless a branch is named.
Parents: CV2-16g (§10 rev 2, §3), CV2-16g1a-door-import (rev 2 §7: mirror, registry), CV2-16g3a-curtains (rev 2 §9: `OPENING_SETS`), CV2-16g2a-windows (rev 2 §8.5 and §9 on `feat/cv2-16g2a-imp`; generator `gen_window.py` and the foil bakes on `feat/cv2-16g2a-windows`), CV2-16d0-openings-rebase (§2.2 sliding intent, never fully built).
Owner (ClickUp z8tj1hwdwz "Editörde sürgülü ve farklı açılan kapılar"): sliding doors in the editor and the catalogue; balcony doors get a curtain rail.

## 1. Verified facts

### 1.1 Gate and database
- The gate already admits `SLIDING` on a DOOR (`DOOR_OPERATIONS`, `packages/catalog-manifest/src/opening.ts:14`, check `:126`). `slideDepth`/`stackHint` are SLIDING-only (`:182`) and `slideDepth` is required for SLIDING (`:184`, max 0.30 `:42`).
- z extent is measured around the wall centre: `[-(0.05+0.15), +(0.05+0.12)]` ±0.005, total ≤ 0.375 (`:139-150`). So the inward limit is **+0.175**. A surface barn leaf at z ≤ 0.145 fits; **no z-extent change is needed** (§4.3).
- `record.dimensions` must equal the measured bounds (`gate.ts:460`, `dimsMatch`). `outer − nominal` ∈ [-0.005, 0.20] per axis (`opening.ts:132-137`). Origin `opening-bottom-centre` demands x-centred bounds and `min y = 0` within 5 mm (`gate.ts:26,115-118`).
  - Consequence: a barn GLB that includes its 2×-wide rail fails x-centring, outer−nominal and the hole rule at once. The rail therefore cannot be in the GLB (§2.5).
- DB: `product_opening_specs` has `operation` (enum incl. SLIDING), `clear_width/height`, `sill_height`, `slide_depth` (> 0, ≤ 0.30), `stack_hint` (LEFT/RIGHT), all SLIDING-only CHECKs (`apps/api/prisma/schema.prisma:650-662`, migration `20261107140000_opening_spec_dimensions`). `clear_*` is "display and sort only" (same migration, header comment). No catalogue product we ship is SLIDING, **but vendors can create SLIDING products today** through the vendor form (`vendor/OpeningSpecFields.tsx`, `vendor/products.api.ts`) on the live API, so the sliding paths below are reachable on live (see the arc defect in §1.4).
- `swing` is the Postgres enum `SwingDirection` on `room_openings` (`schema.prisma:1412-1440`) and a zod enum in the room/structure-opening schemas (`packages/scene-schema/src/index.ts:59-66,93,203`). Both `RoomOpening` and `StructureOpening` carry it. There is no sliding value.

### 1.2 Engine: fit and pose
- `effectiveFit` (`packages/scene-engine/src/openingProducts.ts:118`): the hole becomes the product's **outer** size (`patch.width = product.width`, `:154-163`). `needsSwing` is true for SLIDING with `swing = NONE` (`:136-137`); the patch then carries `INWARD_RIGHT` when `stackHint = RIGHT`, else `INWARD_LEFT` (`:138-142`). "Inward/outward is ignored" for sliding is a comment only (`:112-116`).
  - `OpeningFitSpec` (`:62`) and `productDimsOf` (`packages/scene-engine/src/productDims.ts:83-97`) carry `slideDepth`/`stackHint`/`sillHeight` but **not** `clearWidth/clearHeight`.
  - The outer size is the listing size, not model bounds (`productDims.ts:83`).
- `openingProductPose` (`apps/web/src/editor/three/RoomShell.tsx:192-209`) is door-hinge only: `hingeX = ±width/2` and an open door always gets `angle = ±π/2`. `OpeningProduct` (`:220-289`) wraps the GLB in a pivot group at `hingeX` (`:266`) and a mirror group (`:270`, `scale -1` when the swing ends in RIGHT on a DOOR). **A sliding product that is "open" would therefore swing 90° like a hinged door**, and it is mirrored by `swing` alone, ignoring `stackHint` (CV2-16d0 §2.2 specified "mirror when the stack side differs from `stack_hint`"; never built).
- The model origin is the wall centre: group at `z = -wallThickness/2` in the opening frame, where z = 0 is the inner wall face (`:213-217,261`). Outer walls use `WALL_THICKNESS = 0.1` (`packages/scene-engine/src/extrude.ts:27`; `OpeningProduct` default `:224`). Interior walls pass `host.depth` (`RoomShell.tsx:1545`), range 0.05–0.50, default 0.10 (`structures.ts:24,28`).
- Interior-wall openings: the product is drawn on **face 0 only** (`RoomShell.tsx:1543-1546`, `side === 0 ? … : null`); `INWARD` leaves turn toward face 0, `OUTWARD` through the wall (`:1551-1553`).
- The product's glass bounds feed daylight and the sun shadow (`glazedOpenings.ts:43`, `RoomShell.tsx:240-258`). A shut door casts a solid leaf with a glass hole, an open one only a frame ring (`openingCasters.ts:34-56`, `RoomShell.tsx:769-793`); an open door admits full daylight (`lighting.ts:857`).

### 1.3 How open/closed works today
- `openDoors: Record<string, true>` in the editor store, `toggleDoorOpen` (`editor.store.ts:772-773,5109-5116`). It is not part of the design (not saved, no undo) and not read by the share views.
- UI: the shell toolbar (`ShellSelectionToolbar.tsx:173-197`) and the opening sheet (`StyleSheets.tsx:517-552`) show an aç/kapat button only when `swing !== NONE`. Both also show the three hinged choices (inward / outward / none) and the sheet five chips; `sideOf` (`ShellSelectionToolbar.tsx:40`) is "LEFT/RIGHT from the swing".
- **There is no animation**: the angle is set directly (`RoomShell.tsx:200-205`, `OpeningMesh.tsx:90-96`). Precedent for `useFrame` timing exists (`FadingOpening`, `RoomShell.tsx:312-345`, 300 ms; `prefers-reduced-motion` is honoured there). The canvas runs the default frame loop.
- The mobile app embeds the same web editor (`apps/mobile/src/panel/PanelWebView.tsx`, `app/editor/[designId].tsx`), so there is one render path. No other renderer places an opening GLB (CV2-16g1a-validation, "Renderers checked").

### 1.4 Clearance and validation
- `effectiveDoorClearance` (`geometry.ts:231-258`) already models SLIDING: a rectangle `slideDepth` deep over the **stack-side half of the opening**. That fits an in-frame sürme, not a barn. It is used only by `openingProductIssues` (`validation.ts:1350-1402`).
- `DOOR_SLIDE_CLEARANCE` (`validation.ts:230,1383-1400`): BLOCK when the product is new or changed on the opening, WARNING otherwise; wall items above the head and floor items ≤ 0.3 m are ignored (`:1339`). It skips **interior-wall openings** (`:1383`, `'wallIndex' in opening`). The atomic pick runs it server-side (`apps/api/src/rooms/rooms.service.ts:518`, `openingProductRuleIssues` `validation.ts:1408`).
- **Defect, reachable on live today (a vendor SLIDING product):** the floor swing arc ignores the product. `doorArcs` (`validation.ts:461-464`) uses `doorSwingPolygon(opening)` from `swing` alone, and `itemIssues` BLOCKs floor items in it (`:734-748`). A sliding product with `INWARD_*` would block a quarter disc of radius = width. The same arc is drawn in 3D (`RoomShell.tsx:565-571,1444`) and in the plan (`FloorPlanView.tsx:184`; `rooms/FloorPlanSvg.tsx:121` has no product knowledge).
- Door frames collide 6 cm into the room (`geometry.ts:265,314-330`); the shadow stand-in is a frame ring with `OPENING_FRAME_WIDTH` 0.06 (`openingCasters.ts:7,41-56`).
- `validateOpeningResize` takes `wallLength`, `ceilingHeight`, `siblings` (`openings.ts:93-119`); `OpeningFitContext` has the same three (`openingProducts.ts:74-80`). **There is no wall thickness in it.**
- The size of a fitted opening is locked in the sheet (`StyleSheets.tsx:975,986`, CV2-19 A). The misfit hint compares `product.width − opening.width` (`:1003`); `validation.ts:1375` and AI paths (`candidate-fit.ts:70`, `useOpeningResize.ts:93`) use `productFitsOpening`, all on the outer size.

### 1.5 Curtain rails
- Rails exist only for windows: `addCurtainRail` (`editor.store.ts:4479`), the sheet guard (`StyleSheets.tsx:1076`), `fitOpeningScene` (`editor.store.ts:918`), `windowHeadUnder` (`curtainRails.ts:92-100`), `reconcileOpeningBindings` (`openingBindings.ts:77,101`), curtained daylight (`lighting.ts:817`).
- `railForWindow` (`curtainRails.ts:116-143`) = opening ± 0.15, height = head + 0.15, clamped by `railHeight` (`:108-113`, local ceiling − 0.05, never below the window head, 0.5 floor without one). `railOverWindow` (`:145`) and `curtainOnRail` (`:248`) are already type-agnostic. `CURTAIN_RAIL_STANDOFF` is 0.22 (`:17`).
- G3a curtains are 250 cm long; a curtain longer than the rod "stands on the floor" (`curtainOnRail` header), so a wall rail at head + 0.15 = 2.35 m over a 2.2 m door leaves the heading 15 cm above the rod.
- `perde` items are ceiling-hung WALL items; `DOOR_SWING` only blocks FLOOR items (`validation.ts:735`), so nothing checks a curtain against an opening leaf.

### 1.6 Generator and import
- `gen_opening.py` is hinged-door specific (`derived` `:228`, `frame` `:372`, `hardware` `:343`, `build_leaf` `:399`). `merge_by_material` returns **one object per material** (`gen_common.py:572`), so a GLB is one node per material; `gen_window.py` (branch `feat/cv2-16g2a`) goes further to one node. A sliding GLB needs **separate moving nodes**; no generator or importer supports that yet.
- The mobile derivative runs `dedup(), prune()` and meshopt (`apps/worker/src/glb.ts:148`) and keeps node names; node transforms after meshopt quantisation are untested for this use.
- Registry: `OPENING_SETS = { g1a, g3a }`, kinds `opening`/`textile`, per-set `priceBand`, families, names, drift check (`packages/catalog-manifest/src/opening-sets.ts:45-122`). `g2a` is a third set on `feat/cv2-16g2a-imp` (importer) and `feat/cv2-16g2a-windows` (generator), **not on main**. That branch also changes `effectiveFit` (§9: a picked window keeps the sill).

## 2. Design

### 2.1 Three operations, one new spec column
The existing columns cannot tell barn, pocket and in-frame apart, but hole size, travel and clearance differ. Add **`slide_mode`** to `product_opening_specs` (nullable TEXT, CHECK in `SURFACE | POCKET | IN_FRAME`, SLIDING-only like `stack_hint`; NULL = today's behaviour = IN_FRAME clearance). Additive migration; existing vendor SLIDING rows (if any) get NULL, which behaves as before. The content-touch trigger gains the column (`20261107140000` pattern). `swing` and `room_openings` do **not** change.

| | SURFACE (barn) | POCKET (cep kapı) | IN_FRAME (sürme) |
|---|---|---|---|
| Hole cut by `effectiveFit` | spec `clear_width × clear_height` (leaf overhangs the hole), only through `openingHoleOf` | outer size | outer size |
| GLB | leaf + hangers + floor guide; **rail is not in it** | leaf + floor strip | whole unit: frame, fixed panel, moving panel |
| Moves when open | `Slide*` nodes (leaf + hangers) | `Slide*` (leaf) | `Slide*` (front panel) |
| Travel toward the stack side | `(outer.w + clear.w)/2` | `outer.w − 0.04` (pull edge stays) | `outer.w/2` (rev 2; the generator asserts `clear = outer` or the half-width) |
| Floor/wall clearance | strip beside the hole, `slide_depth` deep | none in the room | today's half-opening rectangle |
| Wall requirement | free run ≥ `outer.w + 0.02` on the stack side | same, and wall depth ≥ 0.125 | none |
| Anchoring | room wall face, group z = −0.05 relative to the face (§9.2) | wall centre | wall centre |
| Where | outer walls and interior walls (face 0 and face 1, §9.10) | **interior walls only** (outer walls are 0.10) | outer walls and interior walls |

`POCKET_MIN_WALL_DEPTH = 0.125` is an assumption (40 mm leaf + clearances + boards); the interior architect confirms (§8 Q6).

### 2.2 What `swing` means (no new scene field)
Keep CV2-16d0b: for a SLIDING product `INWARD_LEFT/RIGHT` = "stacks left/right", seen from inside the room (as for hinges). Changes:
- `effectiveFit` normalises a sliding pick to `INWARD_*`, keeping the opening's current side and choosing the default from `stackHint` only when `swing = NONE`. If the current side lacks space it flips to the other side in the same patch; if neither has space it returns `blocked: 'NO_STACK_SPACE'`.
- `OUTWARD_*` is treated as the same side (as comment says). The one exception is interior-wall SURFACE: `OUTWARD` = face 1 (§2.8, second step).
- The authored side is `stack_hint`; **all g1b GLBs are authored stack-LEFT** and ship `stack_hint = LEFT`. Render mirror = `side(swing) ≠ (stackHint ?? 'LEFT')`, one rule for every sliding product.
- So **no DB or API migration for `swing`**, one for `slide_mode` only.

### 2.3 Engine render
`openingProductPose(swing, open, width, type, spec?)` returns `{ kind: 'swing' | 'slide', … }`:
- Sliding: no pivot group, no rotation; `mirror` from the §2.2 rule; `slide = { travel, dir }` with the §2.1 travel. The existing hinged branch and `openingProductMirror.test.tsx:92-103` stay unchanged.
- `Model` (`PlacedItemMesh.tsx:806`) gets an optional `slide` prop. After cloning, it collects the nodes whose name starts with `Slide` (three sanitises names: no dots or spaces, so `Slide_Leaf`) and a `useFrame` sets `node.position.x = base + dx·ease(t)` in model space, **inside the mirror group**, so mirroring flips the direction for free.
  - Without `Slide*` nodes: SURFACE and POCKET move the whole model; IN_FRAME and NULL stay closed (never wrong, just static).
  - `t` eases to 1 over 280 ms when `openDoors[id]` is set. `prefers-reduced-motion` and test environments snap. The hinged swing stays instant (out of scope, §10).
- Pocket: the moving leaf is z-inside the wall (|z| ≤ 0.04), so the opaque wall body hides it. No change to wall meshes. Seen through a faded wall, it shows, which is acceptable.
- Collision with the room mesh is not needed for SURFACE: the leaf is drawn at z ≥ wall face + 0.03.

### 2.4 Open state and the viewer
- Same store flag, same buttons, same labels (aç/kapat), shown for sliding when `swing !== NONE`.
- Open sliding door: full daylight (`lighting.ts:857`, no change), shadow caster = the empty hole **without** the frame ring for SURFACE/POCKET (new `bare` option of `openingFrameCaster`; today it would add a 6 cm jamb ring for a frame-less hole). Shut: solid leaf with the glass hole as today.
- The catalogue product viewer (`ProductViewerCanvas`) shows the bare GLB (a barn leaf without rail). It draws the rail too (§2.5) when the product has `slide_mode = SURFACE`.

### 2.5 The barn rail is drawn by the engine
- The GLB holds the leaf, two hanger straps and a floor guide (min y = 0 satisfies the origin rule). The **rail bar, two wall standoffs and end stops** are procedural meshes (`SlideRail`, shared `Part` style so they fade with the wall, `OpeningMesh.tsx:15`) placed in model space:
  - x from `-(C/2 + W + 0.02)` to `+(W/2 + 0.02)` for stack-left (overshoot 0.02 = `SLIDE_RUN_MARGIN`, rev 3, §9.13) (C = `clear.w`, W = `outer.w`), then mirrored with the model (rev 2: rev 1 had `W/2` and `C/2` swapped);
  - bar 40 × 8 mm; `outer.height` is the **GLB top** (it equals the measured bounds, `gate.ts:460`), the bar top is `outer.height + 0.008`, and TOO_TALL uses that value; front face at wall face + `slide_depth`;
  - black steel (`#1a1a1c`, roughness 0.45).
- The generator and the engine share the constants (`packages/scene-engine/src/slidingTrack.ts`, mirrored in `params-16g-g1b.json`); a test pins them equal and a Python test asserts the hanger tops stop at the bar's underside.
- Why not in the GLB: §1.1 (x-centring, outer−nominal, hole). The alternative with three gate exceptions is §8 Q1.

### 2.6 Hole, fit and the size lock
One helper `openingHoleOf(spec)` in scene-engine (`SURFACE`: clear size; otherwise outer) replaces `product.width/height` in: `effectiveFit` (state, patch, `unchanged`), `openingProductIssues` MISFIT (`validation.ts:1375`), the sheet's misfit hint (`StyleSheets.tsx:1003`), `productFitsOpening` callers (`useOpeningResize.ts:93`, `candidate-fit.ts:70`; AI then treats a barn as a RESIZE candidate and never mis-sets it). `OpeningFitSpec`/`productDimsOf` gain `clearWidth`, `clearHeight`, `slideMode`.
- SURFACE also checks `sill + outer.height + 0.008 ≤ ceiling` (the rail top), as a `TOO_TALL`.
- New blocks in `OpeningFitBlock`: `NO_STACK_SPACE`, `WALL_TOO_THIN` (POCKET; `OpeningFitContext` gains `wallDepth`, filled by the sheet from the room wall = 0.1 or `host.depth`). i18n for `BLOCK_KEY` (`OpeningProductPicker.tsx:21`).

### 2.7 Clearance and validation
`effectiveDoorClearance(wallFace, opening, spec)` takes a wall face (`WallSegment`-like), not a polygon, so interior-wall faces work (`structureOpenings.ts:50`); the polygon form stays as a wrapper.
- SURFACE: one rectangle on the room face, `slide_depth + 0.02` deep, along the union of the shut and open leaf: from `hole non-stack edge − 0.05` to `stack edge + outer.w`. It replaces the half-opening rectangle.
- POCKET: no room zone.
- IN_FRAME/NULL: unchanged.
- **Stack space** = the free run beyond the hole on that side: wall end (corner) or the nearest sibling opening, minus 0.02, must be ≥ `outer.w`. Implemented in `effectiveFit` from `context.wallLength` and `context.siblings` (no new input).
- Codes (all in the `DOOR_SLIDE_CLEARANCE` style: BLOCK when the product is new or changed, WARNING for a kept one, BLOCK of the atomic pick server-side):
  - `DOOR_SLIDE_CLEARANCE`: now also for interior-wall openings (face 0), with the SURFACE strip. Wall items below `head + 0.15` and floor items > 0.3 m stay the tested set (`validation.ts:1388-1392`).
  - `OPENING_SLIDE_NO_SPACE`: a sibling opening or wall end inside the run (e.g. a window added later).
  - `OPENING_POCKET_WALL_THIN`: wall depth < 0.125.
- **Fix the latent arc defect (§1.4) in this task**: `doorArcs` (`validation.ts:461`, `itemCheckContext`) and the editor overlays skip a door whose fitted product is SLIDING and draw/test the clearance zone instead. `itemCheckContext` needs the products map (`validateScene` has it). `FloorPlanSvg` and the mobile/AI normalisers have no product knowledge and keep the quarter arc (documented limitation).
- Flipping the stack side by the toolbar changes `swing` through the room PATCH, not the atomic pick, so the server only warns. The web pre-checks the target side (`slideSideBlocked`) and disables a side with no space or a blocking item, with the reason as the button's `unavailable` text.
- A barn on a wall item region: wall-mounted items above the hardware are allowed; the check uses the item's `position.y` like today.
- Skirting (z8tj1hpght): the leaf's back face stands 0.03 off the wall, the leaf bottom 0.02 above the floor; typical skirting projects ≤ 0.02, so no clash. Re-check when the skirting presets land.

### 2.8 Editor UI
- **Toolbar/sheet:** when the fitted product is SLIDING, replace the three hinge buttons by two **stack-side buttons** ("Sola toplan" / "Sağa toplan", `ArrowLeftToLine`/`ArrowRightToLine`), same `ToolbarButton` and `setSwing` flow with `INWARD_LEFT/RIGHT`; hide "içe/dışa/yok". The sheet's `DoorSwingControls` (`StyleSheets.tsx:517`) gets the same two chips. The aç/kapat button stays. i18n tr/en keys `editor.slideSide.*`.
- **Picker:** category stays `kapi`. Add facet chips **Tümü / Açılır / Sürgülü** (client-side on `product.opening.operation`, labelled by `slide_mode`: "Ray (barn)", "Duvar içi", "Çerçeve içi"). The list is paged at 40 (`OpeningProductPicker.tsx:17`); g1a 15 + g2a 6 + g1b 21 = 42 doors, so "Daha fazla" is needed and a facet over loaded pages only is acceptable; a server `operation` filter is deferred (§9.11). Cards: `stackSet` note exists (`:164-171`); add the "needs N cm free wall" note and the block texts.
- **Interior-wall SURFACE:** face 0 first; (G1b-1c, built: §9.16) `OUTWARD` was disabled for SURFACE on interior walls until G1b-1c added face 1 (`OUTWARD` = face 1, the face-1 frame `interiorWallFaces(host)[1]`, a mirror matrix test, LEFT/RIGHT stays "seen from face 0"). G1b-1c is required before the barn goes live (§9.10).
- **Vendors:** `slide_mode` is importer-only. Vendors never send it and the vendor form gets no such field (NULL ≡ IN_FRAME); the vendor DTO refuses it (§9.6).

### 2.9 Curtain rail for doors (G1b-3)
- **Eligible:** an outer-wall DOOR (rails are keyed by room `wallIndex`; interior-wall openings are excluded as for windows, `StyleSheets.tsx:1076`) whose fitted product is not SURFACE. Not conditioned on glass (a curtain on a solid door is the user's choice; daylight only changes for glazed doors, below).
- `railForWindow` → `railForOpening(opening: DOOR | WINDOW, …)`; keep `railForWindow` as a window alias so AI code (`code-placed.ts:1`, `layout/candidates.ts:3`) is untouched. For a DOOR the default wall height is `room.ceilingHeight`, which `railHeight` clamps to `ceiling − 0.05` (2.55 m), so a 250 cm curtain hangs with its top at the rod; head + 0.15 would leave 15 cm above the rod (§1.5). CEILING mount (korniş) stays the first offered choice.
- Generalise the window-only filters, each with a test: `addCurtainRail` and `fitOpeningScene` (`editor.store.ts:918,4479`), the sheet guard and `CurtainRailControls` prop, `windowHeadUnder` → `openingHeadUnder` (**also counts DOOR heads** so a rod never runs through a door head; a rail over a window that happens to span a door head within its ±0.15 overhang is raised once on normalisation, §7 R4), `reconcileOpeningBindings` (`openingBindings.ts:77,101`: the rail follows a moved/resized door too), `curtained` in `windowFillLights` (`lighting.ts:817`: a curtain over a **glazed or open** door dims its fill by 0.35; `admitsDaylight` already filters).
- Standoff 0.22 clears a hinged balcony door's frame (0.07) and a sürme frame (≤ 0.14 incl. tracks). An inward-swung leaf passes through the curtain; nothing checks it, as for windows. Accepted and noted in the doc.
- Rail over a SURFACE barn: refused (button hidden), because the leaf's travel zone is in front of the wall where the rail would hang.

## 3. Products (prices as decided by the owner, §11)

Vendor `renoda-studyo`, source `renoda-fixture`, licence `CC0 1.0 (generated by Renoda, no third-party assets)`, category `kapi`, TRY, PIECE, multiples of 50, strictly increasing with width inside a family. Sizes are the **hole** (açıklık), which the card shows (`nominalSize`, `OpeningProductPicker.tsx:36-42`); the outer size shows below it.

| Product | Op / mode | Hole (w × h) | Outer | Prices TRY (by width) |
|---|---|---|---|---|
| Barn, ahşap çıtalı (meşe, 5 cm çıta, siyah ray) | SLIDING / SURFACE, glazed no | 80, 90, 100 × 210 | leaf 90, 100, 110 × 220 (to rail top) | 9,500 / 10,500 / 11,500 |
| Barn, siyah çerçeveli camlı (çelik görünümlü çerçeve, buzlu cam) | same, glazed | same | same | 11,500 / 12,500 / 13,500 |
| Barn, beyaz lake (düz, flat pull) | same | same | same | 10,000 / 11,000 / 12,000 |
| Cep kapı, beyaz lake (düz) | SLIDING / POCKET | 80, 90, 100 × 210 | = hole | 14,500 / 15,500 / 16,500 |
| PVC sürme balkon kapısı, beyaz | SLIDING / IN_FRAME, glazed | 150, 180, 210 × 220 | = frame | 20,000 / 24,000 / 28,000 |
| … antrasit (+15 %) | same | same | same | 23,000 / 27,600 / 32,200 |
| … altın meşe (+20 %) | same | same | same | 24,000 / 28,800 / 33,600 |

Reasoning:
- Barn: CV2-16g §5 band 9,000–14,000 including rail. Beyaz lake sits at the hinged lake band (8,000–11,000) plus the kit; çıtalı is melamin-class wood plus kit; camlı adds the 1,000–2,000 glass uplift. All stay inside the band.
- Cep kapı: no market line in CV2-16g §5. Derived as lake leaf (≈ 9,500) + pocket hardware and kaset set. **The kaset is not modelled but the price includes it; the description says "kaset dahil" (owner decision, §11.2).**
- Sürme: owner decision §11.1, option (b): about 6,000 TRY/m² (the g2a window market line; 3.3, 3.96, 4.62 m²) with the g2a colour premiums, exact multiples of 50. (Rev 1 proposed about 5,100 TRY/m², which CV2-16g2a §8.8 found low for large sizes.)
- The kapi band of the g1a defaults file (4,000–12,000) is exceeded. Use the registry's per-set `priceBand`: g1b = 9,000–35,000. The g1a overlay and pin stay byte-identical (g2a §8.3 precedent: per-set defaults file `seed-import-defaults-openings-g1b.json`).

Names (Turkish), e.g. `Barn Sürgülü Kapı, Ahşap Çıtalı — 90 cm açıklık (kanat 100 cm)`, `Cep Kapı, Beyaz Lake — 90 cm`, `PVC Sürme Balkon Kapısı, Antrasit — 180 × 220 cm`. Descriptions: ray ve montaj seti dahil (barn), açıklığın yanında kanat boyu kadar boş duvar gerekir, toplanma yönü editörde seçilir, "kaset" line per §8 Q5. No tilt claims for sürme (no render of one).
Counts: 9 barn + 3 pocket + 9 sürme = **21 assets**, 84 objects (GLB, mobile GLB, 2 renders), **7 SIZE families** of 3 (barn per look, pocket, sürme per colour). Ids: `kapi-barn-citali-90`, `kapi-barn-camli-90`, `kapi-barn-lake-90`, `kapi-cep-lake-90`, `kapi-surme-antrasit-180x220`. `familyKey = sha256("g1b:" + type + ":" + variant)[:32]`. Canary: `kapi-barn-lake-90`.

## 4. Generator, import set, gate, mobile

### 4.1 Generator `gen_sliding.py` (dispatched from `gen_opening.py` by `"set": "cv216-16g-g1b"`, as g2a does)
- Shared: `gen_common.py` pipeline (bake, patch, receipt, determinism), glass naming, budgets (barn ≤ 10k triangles, pocket ≤ 8k, sürme ≤ 20k, all under the mobile cap 25k of `derive-mobile.ts:20`; §9 Q9).
- **Node contract:** `merge_by_material` takes a group function; static parts export as node `Body`, movable parts as `Slide_*`. Names carry no dots or spaces. The receipt records each node's bounds and the measured travel (`measured.slide`), and `opening-sources` drift refuses a mismatch with the §2.1 formula (±5 mm).
- Authored **stack-LEFT**, `stack_hint = LEFT`, `slide_depth` measured: `max z − T/2` (floored at 0.01 for in-frame because the DB needs > 0).
- Barn: leaf 40 mm at z ∈ [0.08, 0.12], bottom at y 0.02, hanger straps up to the rail underside, flat pull to z ≤ 0.145, floor guide at y 0 (so min y = 0), z ∈ [0.07, 0.145] and `slide_depth` 0.10. Looks: slatted oak (baked wood bake, g1a), black-frame glazed (`GlassFrosted`, frame `BlackMatt`), white lake (g1a lake material).
- Pocket: leaf 40 mm z ∈ [-0.02, 0.02], 3 mm gap, 8 mm floor strip (min y 0), flush pull, no frame.
- Sürme: PVC frame 120 mm deep z ∈ [-0.06, 0.06] (two tracks), fixed rear panel, `Slide_Panel` front, one shared `Glass` material, reuse G2a materials and the foil bakes (beyaz, antrasit, altın meşe), threshold 2 cm, lift handle on the moving panel.
- Renders: studio front + room (barn with the engine's rail dummy drawn in the Blender scene as a non-product object, as the render rooms already do), plus an open-state studio render per product for the contact sheet. Pinned-image double run on ai-server as for g1a/g3a.

### 4.2 Importer
- `OPENING_SETS.g1b = { kind: 'opening', categories: ['kapi'], assetIds (21), canary, objectCount 84, priceBand 9,000–30,000, families (7), nameTr, descriptionTr, sourcesDrift, priceViolations, validateRows }`. `OpeningSetName` gains `'g1b'`; the g1a and g3a pins do not move (byte-identity test, as g3a did).
- New modules mirror g3a: `opening-g1b-core.ts` (measured table), `opening-g1b.ts`, `scripts/generate-opening-sources-g1b.mjs`, embedded data and pins after freeze, worker fixtures, rehearsal and live runbook from CV2-16g1a §3.7.
- Expectation types per asset carry `operation SLIDING`, `slideMode`, `slideDepth`, `stackHint`. `openingSpecOf`/`OpeningSpecRow` gain `slideMode`; the worker spec writer (`apps/worker/src/catalog-import/apply.ts`) and the API DTO/response/OpenAPI/`api-client` schema carry it.
- Dependency: rebase on `feat/cv2-16g2a-imp` when it merges first (registry, widened expectation types, `effectiveFit` §9). If g1b merges first, g2a rebases.

### 4.3 Gate deltas (all in `openingBlockViolations`, no change for non-sliding records)
- `opening_slide_mode_missing` (SLIDING in a g1b record), `opening_slide_mode_invalid`, `opening_slide_mode_only` (mode on a non-SLIDING record); mirrors the DB CHECK.
- `outer − nominal` for SURFACE: width ∈ [0.08, 0.14] (two overlaps), height ∈ [0.05, 0.20]; other modes keep ≤ 0.20 (`opening_nominal_invalid` unchanged).
- `opening_slide_depth_mismatch`: `slideDepth` within 5 mm of `max z − 0.05` (floor 0.01).
- `opening_pocket_z_extent`: POCKET bounds |z| ≤ 0.04.
- **No z-extent change.** Worked numbers: barn z ∈ [0.07, 0.145] vs limit +0.175 (margin 0.03); sürme [-0.06, +0.06] + handle ≤ +0.10; `slide_depth` ≤ 0.30. CV2-16d0 §2.2's idea of a `[-T, slide_depth]` window is not needed.
- Gate test fixtures for the three modes, each with a mutation per code.

### 4.4 Mobile derivative
- Same derivation (`buildMobileDerivative`). Add a worker test: the derivative keeps every `Slide_*` node name and the nodes' relative translation (meshopt quantisation puts transforms on nodes; the engine adds to `position.x` in the parent space, which is unaffected by node scale), keeps the glass names (`opening_mobile_glass_mismatch`), and the bounds (`mobile_bounds_mismatch`).
- The engine rail is procedural, so the mobile GLB is smaller than a rail-in-GLB would be. Sürme glass follows G2a §8.6 (panes merged into one `Glass`, spacers dropped), so one transmissive material.

## 5. Parts (reviewable, each with its own architect + reviewer round)

| Part | Scope | Depends on |
|---|---|---|
| **G1b-1a** model and validation | migration `slide_mode`; manifest/API/OpenAPI/api-client/worker spec writer; vendor rule; `openingHoleOf`, `effectiveFit` (hole, stack space, side flip, new blocks, `wallDepth` in context); `effectiveDoorClearance` on a face; new issue codes + the sliding-aware `doorArcs`; gate codes; set registry entry shell (no assets yet) | main |
| **G1b-1b** render and UI | `openingProductPose` slide branch, `Slide*` nodes in `Model`, mirror rule, animation, `SlideRail`, `bare` caster, plan/3D clearance overlay; toolbar/sheet stack-side buttons, picker facets and notes, i18n; Playwright (isolated 3101/5274, desktop + mobile viewport) with a synthetic GLB fixture | 1a |
| **G1b-2** generator and import set | `gen_sliding.py`, `params-16g-g1b.json`, tests, 21 assets, set `g1b`, freeze, live runbook | 1a for the manifest field; 1b only to look at renders in the editor |
| **G1b-3** door curtain rails | §2.9 | 1a (SURFACE exclusion); otherwise independent |

The part list and order of §5 are **replaced by the table in §9.10** (G1b-0 first; G1b-1c required before the barn goes live).

## 6. Tests (headline list)
- scene-engine: `effectiveFit` per mode (hole, patch, EXACT/FIT/RESIZE, side keep/flip/`NO_STACK_SPACE`, `WALL_TOO_THIN`, SURFACE TOO_TALL); mirror rule with `stackHint` LEFT/RIGHT; `effectiveDoorClearance` on outer and interior faces; **sliding product with `INWARD_*` no longer yields `DOOR_SWING`** (regression); `DOOR_SLIDE_CLEARANCE` BLOCK vs WARNING; `OPENING_SLIDE_NO_SPACE` when a window is added; editor/server parity on one scene.
- catalog-manifest/worker: gate mutation per new code; registry (g1a/g3a byte-identity, g1b); drift; scratch-DB plan/apply/rollback of 21 products and 7 families; migration chain (`run-migration-chain.cjs`) with the new column, its CHECKs and the inverse.
- api: vendor DTO refuses SURFACE/POCKET; atomic pick returns `OPENING_PRODUCT_BLOCKED` for a barn onto an occupied strip.
- web (unit): pose table; `Model` moves `Slide_*` and falls back per mode; toolbar shows two stack buttons for a sliding product and the three hinge buttons otherwise; facet chips; rail pose numbers equal the params.
- web (Playwright): barn/pocket/sürme open and close on desktop and mobile viewport with no console errors.
- Python: params validation, determinism, node names, travel formula, bounds/origin/z, budgets, glass name agreement, hanger/rail contact.
- G1b-3: rails over a door (ceiling and wall defaults), follow on move/resize, `openingHeadUnder`, curtained fill, existing window tests unchanged.

## 7. Risks
- **R1** The hole ≠ outer rule for SURFACE touches six call sites (§2.6). One helper plus a grep-based test that no `product.width` is compared to an opening outside it.
- **R2** `swing` reinterpretation: an opening that carries a hinged swing and gets a sliding product keeps its side (fine), but `OUTWARD_*` left over from a hinged door is silently the same side. Normalised on the next pick, not retroactively.
- **R3** Flipping the stack side bypasses the atomic server check (§2.7): web pre-check plus a server WARNING only.
- **R4 (revised in the G1b-3 review)** `openingHeadUnder` counts a DOOR head only for the rail over that door (the door owns the rail, `openingOfRail`). A window rail beside a door is never changed: live scenes stay identical (owner rule), pinned by a golden from `5e2ec158`. A rail belongs to the window it overlaps, or to a door whose centre lies within it (`openingOfRail`); a window wins when both qualify.
- **R5** g2a conflicts: both change `effectiveFit` (g2a §9) and the registry; sequence the merges.
- **R6** Mobile WebView: `Slide_*` node moves after meshopt (§4.4 test); one extra `useFrame` consumer per open sliding door.
- **R7** Pocket leaf is visible through a faded wall; the barn's engine rail is not part of the downloaded/product-page GLB (viewer draws it, §2.4).
- **R8** `slide_depth` for in-frame sürme has no physical meaning beyond "protrusion"; it only sizes the clearance rectangle.

## 8. Questions for the architect
1. **Rail location.** Engine-drawn rail (this spec) vs rail in the GLB with three gate exceptions (x-centring for SURFACE, outer−nominal, a `dimensions` basis that excludes the rail). Is the shared-constants coupling acceptable?
2. **`slide_mode` column** vs inferring the mode from existing columns (`slide_depth`, `clear_*`). Is an additive nullable column with importer-only SURFACE/POCKET right, or should the mode live in the category/leaf?
3. **Travel by formula** (§2.1) vs a stored `slide_travel` column or glTF extras read by the inspector. The formula avoids another column; the generator asserts it.
4. **Hole size by `clear_*`** for SURFACE: acceptable overload of a "display and sort" column, or should the hole be a new `hole_width/height` pair for all products?
5. **Pocket kaset:** price and description with or without the kaset (the product renders only the leaf). Is a pocket product without its cassette honest in the catalogue? The owner decides; the architect says whether the editor should refuse a pocket door where the wall cannot take a kaset (depth, adjacent opening).
6. `POCKET_MIN_WALL_DEPTH = 0.125` and outer walls (0.10) excluded: right? Should the editor offer to thicken an interior wall?
7. Is face 1 for interior-wall barn (G1b-1c) needed for a first release, or do users flip the wall? (Interior partitions are the main barn use case.)
8. Facet filtering client-side over paged results vs a server `operation` query on `GET /products`; the page size is 40 and `kapi` will exceed it.
9. Sürme triangle budget vs the 25k mobile cap (two glazing panes, hardware): simplify, or cap the generator at 25k.
10. Rail for any outer-wall door, or only glazed ones (needs a spec flag or the loaded model's glass, `useOpeningGlass`)? Default wall height `ceiling − 0.05` for doors acceptable?
11. Should the hinged swing also animate (shared `useOpenProgress`)? Cheap once sliding has it; kept out of scope here.

## 9. Rev 2: architect review applied (overrides §1–§8 where they conflict)

Verdict APPROVE WITH CHANGES. Numbers refer to the review's list.

1. **Rail geometry.** For stack-left the bar runs from `-(C/2 + W + 0.02)` to `+(W/2 + 0.02)` (C = `clear.w`, W = `outer.w`; the overshoot was 0.03 in rev 2 and is 0.02 since the G1b-1b-render review, §9.13). `outer.height` is the GLB top and must equal the measured bounds (`gate.ts:460`); the bar top is `outer.height + 0.008`, and `TOO_TALL` for SURFACE is `sill + outer.height + 0.008 ≤ ceiling`. The engine constants come from `params-16g-g1b.json`; a drift test pins `slidingTrack.ts` to it. (§2.5 and §2.6 are fixed inline.)
2. **SURFACE anchoring.** A SURFACE model anchors to the **room wall face**: the group sits at z = −0.05 relative to the face for any wall thickness T, so the leaf stands at the same distance from the face on a 0.05–0.50 m interior wall (`RoomShell.tsx:213-217,261`; `structures.ts:22-24`). The `slide_depth`/z numbers of §4.1 are then relative to the face (barn z ∈ [0.07, 0.145] from the wall centre of a 0.10 wall equals [0.02, 0.095] from the face; the gate sees the 0.10 reference). POCKET and IN_FRAME stay wall-centred. `OpeningProduct` gets the anchor from the spec's `slideMode`, not from the GLB.
3. **Curtain generalisation (G1b-3), extra sites**, each with a test:
   - `validation.ts:646-663` `CURTAIN_NOT_ON_WINDOW` (a WARNING when the span overlaps no WINDOW): counts an outer-wall DOOR that is not SURFACE;
   - `openingBindings.ts:40` `windowOfRail` and the `:77` `oldWindows` filter (plus the `:101` type check): doors are eligible, so the rail follows a door;
   - `layout/solve.ts:90` (the AI's soft-code list containing `CURTAIN_NOT_ON_WINDOW`): consistent with the change above.
   - **Snapshot test:** the existing window rails and the 33 g3a curtains (heights, offsets, lengths, normalisation output, daylight factors, validation issues) are identical before and after. Rails over doors only appear for doors.
4. **Missed call sites for the hole/spec change (§2.6, §4.2).**
   - `apps/web/src/editor/newRoomDefaults.ts:82-94` `openingFitContext` (add `wallDepth`: 0.1 for outer walls, `host.depth` for interior);
   - `newRoomDefaults.ts:123-131` `chooseDefaultDoor` (uses `effectiveFit`; test that a barn never wins a default and the 15 g1a doors behave as before);
   - `apps/api/src/rooms/designs.service.ts` ~983-988 (server dims are built from `p.opening`): carry `clearWidth`, `clearHeight`, `slideMode` so the atomic pick and the editor judge alike (parity test);
   - web types `apps/web/src/editor/surfaceProducts.ts:32` and `apps/web/src/vendor/products.api.ts:84` (`OpeningSpec` gains `slideMode`).
5. **New part G1b-0, shipped first: the floor-arc fix.** §1.4's defect is reachable on live today (vendors can create SLIDING products), so it ships alone before any feature: `doorArcs`/`itemIssues`/overlays use the sliding clearance (or nothing) for a SLIDING product, `FloorPlanView` hides the quarter arc for a sliding product (`FloorPlanSvg` keeps it, no product knowledge). **Bit-identity tests** stand in for the 15 live g1a doors: `effectiveFit` and `openingProductPose` are asserted identical for every hinged case (SINGLE_LEAF/DOUBLE_LEAF, all five swings, open/shut, mirrored/not) against golden values generated from main before the change.
6. **DB.**
   - Migration CHECK: `slide_mode = 'SURFACE'` requires non-null `clear_width` and `clear_height`.
   - `CREATE OR REPLACE FUNCTION opening_spec_content_touch()` to include `slide_mode` (8 columns); the commented inverse restores the 7-column body of `20261107140000`.
   - Update the "display and sort only" wording for `clear_*` in the migration header comment and in `schema.prisma:650-662`: "hole size for SURFACE, otherwise display and sort".
   - `slide_mode` is importer-only: vendors never send it, the vendor DTO refuses it, **the vendor-form field is dropped** (NULL ≡ IN_FRAME). §2.8's vendor paragraph is replaced accordingly.
   - `openingHoleOf` is the only code path that may read `clear_*` as the hole.
7. **Dependencies and registry.**
   - G1b-2 depends on both g2a branches: `feat/cv2-16g2a-windows` (`gen_window.py`, foil bakes, glass conventions) and `feat/cv2-16g2a-imp` (registry, widened types, `effectiveFit` §9). G1b-1a-i and G1b-1a-ii do not.
   - The `g1b` registry entry sets `defaultsFile` (`seed-import-defaults-openings-g1b.json`), `defaultsSha256`, `mobileGlass: 'merged'` (as g2a) and a `recordCheck` (pinned outer size, `slide_depth`, travel, bounds per asset, from the receipts).
   - The expectation union gains `slideMode`, `slideDepth`, `stackHint`.
8. **Prices: decided by the owner on 2026-11-09 (§11).**
   - Sürme: option (b), about 6,000 TRY/m² (white / antrasit +15 % / altın meşe +20 %, multiples of 50, increasing with width): beyaz 20,000 / 24,000 / 28,000; antrasit 23,000 / 27,600 / 32,200; meşe 24,000 / 28,800 / 33,600; the g1b band goes up to 35,000. (Option (a), about 5,100 TRY/m², is dropped.)
   - Pocket price (14,500 / 15,500 / 16,500) **includes the kaset**; the description says "kaset dahil".
   - The pocket run gets a **WARNING for WALL items over the pocket run** (the cassette wall cannot take fixings), in addition to §2.7's checks.
9. **Clearance and travel.** The SURFACE clearance strip follows the leaf's real extents: from the leaf's shut extent on the non-stack side, `(W − C)/2` outward of the hole edge, to the open leaf's far edge `stack edge + W`. (Rev 1 used a fixed 0.05.) The stack-space requirement is `W` beyond the hole edge plus 0.02. IN_FRAME travel is `outer.w/2`, or the generator asserts `clear = outer`.
10. **Re-split and order.**

| Part | Scope |
|---|---|
| **G1b-0** | floor-arc fix and the hinged bit-identity tests (item 5). Ships first, alone |
| **G1b-3** | door curtain rails (§2.9 + item 3): any outer-wall door that is not SURFACE |
| **G1b-1a-i** | migration, manifest field and gate codes, registry shell, API DTO/response/OpenAPI/api-client, worker spec writer, web types. **No behaviour change** |
| **G1b-1a-ii** | engine: `openingHoleOf`, `effectiveFit`, clearance on a face, new codes, `wallDepth`, the call sites of item 4 |
| **G1b-1b-render** | pose, `Slide_*` nodes, mirror rule, animation (`useOpenProgress`), `SlideRail`, `bare` caster, anchoring (item 2) |
| **G1b-1b-UI** | toolbar and sheet stack-side buttons, picker facets and notes, i18n, Playwright |
| **G1b-2** | generator `gen_sliding.py` + set `g1b` (item 7), freeze |
| **G1b-1c** | interior-wall face 1: required **before the barn goes live, not before merge** |
| live import | runbook of CV2-16g1a §3.7 |

   G1b-3 needs the SURFACE exclusion only as a stub (`slideMode` comes in 1a-i): until then the exclusion is "no fitted SLIDING product".

### Answers to the §8 questions (recorded)
1. Engine-drawn rail; constants from `params-16g-g1b.json`, with a drift test.
2. Yes: the `slide_mode` column.
3. Travel by formula; the receipt records `measured.slide`; no column.
4. `clear_*` is the hole for SURFACE only, behind `openingHoleOf`, with the CHECK (item 6).
5. Kaset included in the price and the description (owner decision 2026-11-09, §11.2).
6. `POCKET_MIN_WALL_DEPTH` stays 0.125. `DEFAULT_INTERIOR_WALL_THICKNESS` is 0.10 (`structures.ts:28`), so `WALL_TOO_THIN` carries the minimum and offers a one-tap, undoable "Duvarı 12,5 cm yap" patch of that wall's depth (owner decision 2026-11-09, §11.3).
7. Face 1 is required before the barn import goes live (G1b-1c).
8. Client-side facets; revisit above about 100 doors.
9. Triangle budgets: barn 10k, pocket 8k, sürme 20k (all under the 25k mobile cap, so no simplification). §4.1's 20k/15k/30k are replaced.
10. Rails for any outer-wall door that is not SURFACE; default wall height `ceiling − 0.05`; CEILING korniş stays the first choice.
11. Hinged-swing animation is out of scope; the hook is named `useOpenProgress`.

### Notes
- `useFrame` early-outs once the slide has settled (no per-frame work for a static door).
- No shadow-caster rebuild on `openDoors` for sliding doors beyond the existing `fullLeaf` flag.
- Sürme daylight: an open sürme keeps its fixed pane and clears a strip as wide as the travel, so `open = shut * (1 - cleared) + cleared` with `cleared = travel / width` (§9.13); opening never lowers the fill. (Rev 2 scaled by the fixed share alone, which lowered the fill when open.)
- §4.4 gets an explicit **node-translation test**: after `buildMobileDerivative`, translating a `Slide_*` node by Δ in its parent space moves exactly that node's vertices by Δ in world space, for a quantised (meshopt) node.

### 9.11 G1b-0 known gaps (as built, after the review)

What G1b-0 removes is the quarter arc of an **outer-wall** door whose fitted product is SLIDING **with `slideDepth` > 0** (`slidingDoorIds`, `isSlidingDoor`): no arc, no `DOOR_SWING`, in validation, the editor 3D overlay and the editor plan. The arc stays wherever no clearance zone stands in for it:
- **Interior-wall sliding doors keep the arc.** `openingProductIssues` builds the `DOOR_SLIDE_CLEARANCE` zone for outer-wall openings only; G1b-1 adds a structure clearance and then drops the arc for them too (validation, `RoomShell` interior `ArcOverlay`).
- **A sliding product with no `slideDepth`** (null or <= 0) keeps the arc: `effectiveDoorClearance` is empty for it.
- **`validateStructures` / `STRUCTURE_DOOR_SWING`** still uses the quarter arc for sliding doors. It moves to G1b-1 with a signature change (it needs the products map); pocket doors need it.
- **A delisted sliding product:** the editor keeps the arc (the procedural swinging leaf is drawn), but validation has no availability flag and skips it. Fix in G1b-1a-i: an availability flag on `ProductDims`/`openingSpec` from `productDimsOf`.
- **The AI pipeline's `validateScene`** has no opening products, so it keeps the arc. Conservative and accepted.
- **Duplicate finishes:** the schema allows two finishes with one `openingId`; `slidingDoorIds` uses the first, like the web `find` (`openingProductIssues` still judges every finish).

### 9.12 G1b-1a-ii as built (notes)
- Pocket run length: `outer.w + 0.02` beside the hole on the stack side (a 2 cm strip on each face of the interior wall); **pending interior-architect confirmation** (with `POCKET_MIN_WALL_DEPTH`, §8 Q6).
- On interior walls only a sliding product WITH a `slide_mode` drops the swing arc and gets the face-0 clearance; a NULL-mode sliding door there keeps the legacy arc.
- `validateStructures(room, { slidingDoors })` exists in the engine but is **not wired** (editor or server) until the server room PATCH can pass the design's products; both keep the quarter arc.
- A SURFACE door's wall-item clearance reaches up to the rail top (`outer.height + 0.008`), not the hole head.

### 9.13 G1b-1b-render review (rev 3)
- **Open sürme daylight is `shut * (1 - cleared) + cleared`**, `cleared = travel / opening width` (`openGlazedShare`, `slidingTrack.ts`); the engine also lifts any open share to at least the shut share, so opening never lowers the fill (barn, pocket and hinged doors still give the full fill).
- **Rail overshoot 0.02** (end stop inside the bar's end), equal to `SLIDE_RUN_MARGIN`: a barn at the minimum run (`W + 0.02` beside the hole) in a corner keeps its rail inside the wall. The stack-space rule (`W + 0.02`) is unchanged.
- **A slide door is open only with a side set** (`swing != NONE`) in the pose, the sun caster and the window fill; a stale `openDoors` flag changes none of them.

### 9.14 G1b-2 generator as built (notes)
- `gen_sliding.py` behind `gen_opening.py` (`"set": "cv216-16g-g1b"`, `params-16g-g1b.json`, 21 assets). The GLB has one node and one mesh per group, identity transforms (vertices authored in place): `Body` (static) and `Slide_Leaf` (barn, pocket) or `Slide_Panel` (sürme). A material used by two groups (the sürme's `Sash`, `Glass`) is one glTF material, baked once.
- Barn (SURFACE): leaf 2.10 m (y 0.02..2.12) at z [0.08, 0.12], strap and wheel hangers whose tops are `outer.height` = 2.20 (the engine bar's underside), flat pull and floor-guide pin at z 0.145 (= bar front = face + `slide_depth` 0.095); `Body` holds only the guide. Hole 2.10 high, leaf 0.10 wider and 0.10 taller than the hole.
- Pocket: leaf z [-0.021, 0.021] (flush pulls 1 mm proud), 8 mm floor strip in `Body`, `slide_depth` floored at 0.01.
- Sürme: PVC frame z [-0.06, 0.06], threshold 2 cm, two tracks; fixed rear panel (`Body`) `W/2 + 0.03` wide, moving front panel `W/2 - 2 * (frame face + gap)` wide so its measured travel is exactly `W/2` (the engine's rule); the panels meet with a 3 cm overlap. Lift handle to z 0.075, `slide_depth` 0.025. Foil bakes and glazing are the g2a materials (copied into the params).
- Receipts: `measured.slide` = per-node bounds, `travel` measured from those bounds by mode (SURFACE: the open leaf's far edge stands at the hole edge; POCKET: pull edge 4 cm inside; IN_FRAME: panel stops at the frame's inner edge), the formula, the open bounds; the generator refuses a travel more than 5 mm off the formula.
- Renders (1024 px): `studio.webp`, `studio-3q.webp`, `studio-open.webp`, `room.webp`, `room-open.webp`; the barn's engine rail is drawn as a non-product object from the params constants.

- Known approximation (generator review, accepted for now): the open-sürme daylight `cleared = travel / width` (§9.13) overestimates the clear strip by about 8 % of W. The sürme panel widths are not changed (the travel stays exactly `W / 2`); the daylight fill of an open sürme is therefore slightly generous.
- Pocket pull (generator review): `geometry.cep.pullInset` is 0.02, so the 35 mm pull plate lies wholly on the 4 cm strip of the open leaf that stays in the hole (`pullInset + pullWidth / 2 <= pocketPullKeep`, checked by the validator and by a generator test).

### 9.15 G1b-2 import set as built (notes)
- **Registry** (`OPENING_SETS.g1b`, `packages/catalog-manifest/src/opening-g1b.ts`): 21 products in category `kapi` (row `kind: door`, operation SLIDING), 84 objects, canary `kapi-barn-lake-90`, 7 SIZE families (`sha256("g1b:" + type + ":" + look)[:32]`, type `barn|cep|surme`, members ordered by width, default member 90 / 90 / 180), `defaultsFile` `seed-import-defaults-openings-g1b.json` (kapi band 9,000-35,000, rounding 50; the unused `pencere` leaf is carried from the g1a overlay because every overlay names both leaves), `mobileGlass: 'merged'` with the per-node flag, and `recordCheck` (`g1bRecordViolation`).
- **Rows:** `clear_*` is the hole for SURFACE and the outer size otherwise, `sillHeight` 0, `slideMode`, `slideDepth` (0.095 / 0.01 / 0.025), `stackHint` LEFT; glazed for the camli barn and every sürme. The importer's `buildOpeningBlock` carries the three sliding columns from the expectation into the record, and so into `product_opening_specs.slide_mode`.
- **Record check:** outer size (barn leaf = hole + 0.10 wide and 2.20 high, others = hole), bounds, x centring, min y 0, the type's z extent, the triangle cap, `nominal` = the hole, slide depth, stack side, mode, and the node contract: the meshes are exactly `Body` and `Slide_Leaf` / `Slide_Panel` (`opening_slide_nodes_mismatch`).
- **Receipts:** the reader refuses dry-run receipts and reads `measured.outer`, `clear`, `nodes`, `slide` (travel against the §2.1 formula, 5 mm) and the top-level `slideMode`, `stackHint`, `slideDepth`, `priceTry`.
- **Mobile glass:** the sürme's `Glass` material sits in both nodes, so the derivative merges panes per mesh and never across nodes; the mobile glass primitive count must equal the primary's (`mobileGlassPerNode`). Nodes, names and hierarchy survive `buildMobileDerivative` (tested on a meshopt-quantised file, including a node-translation test).
- **Pins:** `OPENING_DELTA_PINS_G1B` has every freeze slot `null` until the Mac freeze; `verify --set g1b` fails closed with `opening_delta_unpinned`.

## 10. Out of scope
- Double barn (bypass), folding (katlanır), accordion, shutters, sliding windows, roof windows.
- Hinged-swing animation; sound/physics; door collision with the room mesh beyond the clearance zone.
- A rail "owner/id" on `CurtainRail` (a rail still belongs to the opening it overlaps most).
- AI proposals for sliding doors or door curtains (the AI paths keep windows only and treat a barn as a RESIZE candidate).
- Sold curtain rails and per-product heading offsets (G4), skirting changes, a `GET /products` operation filter (§8 Q8).

## 11. Owner decisions 2026-11-09

1. **Sürme price:** option (b), about 6,000 TRY/m². Beyaz 20,000 / 24,000 / 28,000 for 150 / 180 / 210 × 220. Antrasit +15%: 23,000 / 27,600 / 32,200. Altın meşe +20%: 24,000 / 28,800 / 33,600. The g1b price band goes up to 35,000.
2. **Pocket door:** the price includes the kaset, 14,500 / 15,500 / 16,500 for 80 / 90 / 100. The description says "kaset dahil". Only the leaf is modelled.
3. **`WALL_TOO_THIN` on a pocket pick in an interior wall:** offer a one-tap, undoable "Duvarı 12,5 cm yap" action that sets the structure depth to 0.125. Keep `POCKET_MIN_WALL_DEPTH` at 0.125.

### 9.16 G1b-1c as built (notes)
- **Face rule:** a SURFACE door on an interior wall hangs on face 1 (`interiorWallFaces(host)[1]`) when its swing is `OUTWARD_*`, else on face 0 (`slideFaceOf(swing, mode, interior)`, `slidingDoors.ts`). LEFT/RIGHT stays "seen from face 0", i.e. the along-wall side: both faces share `dir`, so offsets, the stack-space run and the clearance's along range are identical on both faces; only the strip's side of the wall and the model's mirror differ. POCKET, IN_FRAME, outer walls, hinged and NULL-mode doors keep face 0 whatever the swing.
- **Fit:** `OpeningFitContext.interiorWall` (set by `openingFitContext` and the sheet for an interior-wall opening) makes `effectiveFit` keep `OUTWARD_<side>` for a SURFACE door instead of normalising it to `INWARD_<side>`. Without the flag (an outer wall, no context) OUTWARD still normalises, so the live shapes are unchanged.
- **Validation:** `DOOR_SLIDE_CLEARANCE` takes the strip on the face the swing names; the swing arc is still dropped for a slide-mode door on either face.
- **Render:** the product group goes in face 1's frame; `slidePose(..., face)` mirrors once more (`mirror = (side != authored) XOR (face == 1)`) and reports `alongMirror` for the glass bounds. The anchor is the same -0.05 from the face (SURFACE_GROUP_Z); the rail is drawn on that face in the same mirror group.
- **UI:** for a SURFACE door on an interior wall the toolbar and the sheet show **Bu yüz / Diğer yüz** (`editor.slideFace.*`) next to the stack-side buttons; the face keeps the side and a side button keeps the face (`faceAction`, `stackSideAction(..., faceChoice)`).
- **Review round:** the stored side stays "seen from face 0", but the stack-side **labels are viewer-relative**: on face 1 "Sola topla" is the stored RIGHT and "Sağa topla" the stored LEFT (`flipSideForFace`, display only; the pressed state, the blocked text and the saved swing follow the stored side). A hint under the face chips says so (`editor.slideFace.hint`). A face button is pressed exactly when pressing it saves nothing (`faceButtonPressed`): with `swing = NONE` neither is pressed and either press saves `INWARD_/OUTWARD_<effective side>`. A hinged OUTWARD interior door swapped to a barn keeps its swing, so it lands on face 1 (OUTWARD = the other room).

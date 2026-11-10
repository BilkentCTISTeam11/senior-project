# CV2-04g — Recessed ceiling spot ("gömme spot")

Status: SPEC rev 6 (2026-11-07): architect review (rev 2), owner decisions (rev 3), re-review fixes (rev 4), the owner's range decisions (rev 5: two recessed families, no size picker outside the editor) and the rev 5 review fixes (rev 6: Family B default and placement fallback, picker scope per family, price/placement semantics; review log §13). **S1 (6cdc8640) and S2 (23a9baae) are merged on `main`; this rev changes only the not-yet-built parts (S3 asset wave, importer, the picker scope, one small engine/copy follow-up).** Needs a re-review of the new parts before code. Base `origin/main` 202a6d57 (the live code).
ClickUp z8tj1hrf0t. Plan source: `CV2-04-openings-and-legacy-products.md` §6; recess platform: `CV2-09-recessed-items.md` and 09a1/09a2/09b1/09b2;
product line: `CV2-16c1-spot-product.md`, `CV2-16c2-default-spots.md`; glow: `CV2-14-fixture-light-visibility.md`.
Size L: S1/S2 merged; remaining S3 (asset wave), S4 (catalogue picker scope), S2b (small engine/copy follow-up) and one go-live step (§10.3). No code, database, server or push in this document.

## 0. Summary

A recessed spot is a ceiling item whose body sinks into the ceiling, leaving a trim ring and a lit lens visible. Today the engine can
sink a ceiling spot into the slab by a user-typed amount (54-B) but cuts no hole, validates no margins or overlaps, and knows no
product-level depth. The CV2-09 recess platform is built and merged but only for SURFACE guests on object hosts, rectangular, max 4 holes,
behind `RECESS_ENABLED` (off in the repo). 04g adds the **room ceiling as a virtual recess host**, a **circle** shape, a **per-plane hole
cap large enough for a lit room**, **nine products in two SIZE families** (A: fixed round recessed downlight, 5 sizes; B: deep anti-glare recessed downlight, 4 sizes; §6), and the importer fields to ship them. Spot families show **one card and no SIZE chooser in the catalogue**; the size is chosen in the editor (§6.2).

Decisions this spec takes (each is challengeable in the architect review, §10.2):
1. The hole is drawn by **ceiling geometry with holes**, not by the 09b2 shader discard (§5.1). It removes the 4-cutout cap and the material patching.
2. Depth for an eligible ceiling guest comes from the product (`recess_depth`); the per-item 54-B `recess` is ignored for it, so no saved-scene change.
3. No new scene field, no new IssueCode, one small additive migration (allow shape `CIRCLE`), no second feature flag. A **picker-hide while the flag is off** (§9.1) and a **scene capability** (§4.1) protect flag/environment rollbacks and stale tabs.

## 1. Verified baseline (origin/main 202a6d57) and the gap

| # | Fact today | Where |
|---|---|---|
| B1 | `RECESS_ENABLED` is `bool.default(false)`, read only through `AppConfigService`. Production example sets it `false`. | `apps/api/src/config/env.schema.ts:18`, `infra/.env.production.example:31` |
| B2 | The gate is applied in exactly three places: editor batch, product detail, design `catalogFor`. Off gives `resolvedRecessDepth 0 / recessEligible false / reason null` for every product. | `apps/api/src/catalog/products.service.ts:346,495`, `apps/api/src/rooms/designs.service.ts:746`, `apps/api/src/catalog/recess.ts` (`assembleRecess`) |
| B3 | Depth is read only from the strict current VALIDATED asset (`pickCurrentValidated`). Admission needs shape `RECTANGLE` and `depth < boundsHeight`. `RECESS_SHAPES = ['RECTANGLE']`. | `packages/scene-engine/src/recessMetadata.ts:16,34,78,86-95` |
| B4 | The DB forbids anything but `RECTANGLE` and forbids a positive depth without `RECTANGLE`. | `apps/api/prisma/migrations/20261027190000_catalog_recess_metadata/migration.sql:6-9` |
| B5 | The shared mapper turns a positive depth without an authored `RECTANGLE` into a loud `recess-shape` request. | `packages/scene-engine/src/productDims.ts:51-53` |
| B6 | The engine activates depth only for `anchor === SURFACE`; FLOOR/WALL/CEILING ignore it. The root must be a parentless FLOOR/WALL item; a CEILING root is `invalid-host`. | `packages/scene-engine/src/recessPlacement.ts:299,307-308`; `CV2-09a2-recess-engine.md` §2 |
| B7 | Categories that host recess: `tezgah`, `mutfak-dolabi`, `lavabo-dolabi` (+ CV3 kitchen leaf `mutfak-modulu`, still gated). Ceiling is not a host. | `apps/api/prisma/seed/category-recess-v1.json`, `migrations/20261030120100_cv3_kitchen_module_leaf/migration.sql:5`, `recessPlacement.ts:37` |
| B8 | Constants: margin 0.03, clearance 0.02, inset 0.015, band 0.001, max 4 cutouts, overlap epsilon 1e-7. | `recessPlacement.ts:23-35` |
| B9 | The hole is a per-instance shader discard on rectangular descriptors, fixed arrays `[4]`, program key `recess-mask-v1-4`. | `apps/web/src/editor/three/recessMaterials.ts:23,90-103`; `CV2-09b2-recess-render.md` §3 |
| B10 | 54-B (flag-independent): `lighting.fixtures[].recess` 0..0.3 sinks a SPOT; `maxRecess = min(CEILING_EDGE_THICKNESS 0.1, height - 0.002)`; `pinnedHeight` adds it to the item height; `verticalFit` caps it at 0.1. A "Tavana gömme (cm)" field exists. No hole, no margin, no overlap rule. | `packages/scene-schema/src/index.ts:436`; `packages/scene-engine/src/mountRules.ts:32,57-100`; `ceilingFit.ts:193-212`; `extrude.ts:27,34`; `apps/web/src/editor/three/PlacedItemMesh.tsx:384,667,697`; `apps/web/e2e/placement-and-view.spec.ts:60-90` |
| B11 | Ceiling model: `shell-ceiling` is one plane at `ceilingHeight` over the whole floor polygon (it reuses the floor geometry, double-sided); a dropped `ceilingAreas` rectangle and the `ceilingFrame` band are extra planes lower by `elevation` (0.02..1.00); the slab above the room is **not drawn**. `ceilingElevationAt` returns the local plane (areas first, then frame). The ceiling fades or hides when the camera rises above it. | `apps/web/src/editor/three/RoomShell.tsx:817-880,1045-1060`; `packages/scene-engine/src/extrude.ts:151-196,315,624-630,710`; `ceilingAreas.ts:150`; `packages/scene-schema/src/index.ts:143,233-235` |
| B12 | Today's ceiling-item checks: `ROOM_BOUNDARY` (square footprint inside the polygon), `STRUCTURE_COLLISION` (BLOCK, any anchor), `OPENING_FRAME_COLLISION` (BLOCK, any anchor), `verticalFit`. **No** ceiling-area edge rule and **no** ceiling-vs-ceiling overlap rule (pair warnings are FLOOR-only). | `packages/scene-engine/src/validation.ts:470-477,600-657,1013-1020` |
| B13 | SPOT light: fixed profile, light point 2 cm below the model bottom (`offsetY -0.02`, `heightFactor 0`), brightness scaled by `lumenScale(productId)` from `SPOT_LUMEN_BY_PRODUCT_ID`. The `Glow` mesh keeps the 1/0 emissive convention. | `packages/scene-engine/src/lighting.ts:65-69,450-462`; `defaultSpotProduct.ts:46-83`; `apps/web/src/editor/three/fixtureEmission.ts:28` |
| B14 | 16c1/16c2 code is on main: object importer with SIZE families, `gen_light.py` (`spot_surface`), default spots keyed by one product id. The worker writes `assets_3d.recess_depth` as NULL only (no field for it). | `packages/catalog-manifest/src/object-import.ts:65,113,188,318,404-450`; `tools/catalog-cv216/blender/gen_light.py:34`; `packages/scene-engine/src/defaultSpots.ts`, `defaultSpotProduct.ts:14`; no `recess_depth` in `apps/worker/src/catalog-import/object.ts` |
| B15 | The "recessed spot hidden from the picker while the flag is off" rule of CV2-04 §6 is **not implemented**: no web or API code filters by `recessEligible`. Rev 2 builds it in S1/S2 (§9.1). | grep of `apps/web/src`, `apps/api/src` |
| B16 | Commit 6fdf23ff is docs-only: it adds row **D12** to `CV3-00-custom-furniture-plan.md`: the owner approved turning `RECESS_ENABLED` on **for CV3-06** (sink/hob recessed into the worktop) and the live deploy of `main` after PR #66, through `infra/deploy.sh` after a manual backup, run by the owner. It enables nothing by itself, does not mention ceiling spots, and says nothing about the live value. | `git show 6fdf23ff`; `docs/tasks/catalog/CV3-00-custom-furniture-plan.md:32` |
| B17 | The legacy "Gömme LED Spot" is a dev-seed ceiling SPOT (54-B toolbar test uses it by exact name). The owner stated on 2026-11-03 that live `spot` held 0 products; verify live before the hide step. | `apps/api/prisma/seed/generateFixtureModels.ts:213`; `CV2-16c1-spot-product.md` §1; e2e `lighting.spec.ts:116`, `placement-and-view.spec.ts:60,99` |
| B18 | Licensed sources were screened in CV2-16: NVIDIA SimReady "not in the set: downlights, track lights, troffers..."; Poly Haven has only `modern_ceiling_lamp_01`. | `CV2-16-catalogue-completion-plan.md:586-592` |

**Gap to a recessed ceiling spot.** (G1) no ceiling host and no ceiling depth budget; (G2) circle shape not admitted anywhere (DB, resolver, DTO, admin
UI); (G3) the shader hole supports 4 rectangles, a lit room needs dozens; (G4) no margin to ceiling-area edges and no ceiling pair overlap;
(G5) the importer cannot write recess fields; (G6) no recessed asset; (G7) no lumen entries for the new products; (G8) the picker-hide rule is
missing (now built, §9.1); (G9) no ceiling-vs-ceiling overlap rule; (G10) scene capabilities cannot express "needs ceiling recess" (`packages/scene-schema/src/capabilities.ts:9-18`).

## 2. Ceiling as a recess host

A ceiling is not a placed item, so it is a **virtual host** computed from the room. It never appears in `scene.items` and never gets a `parentItemId`.

**Guest.** A `PlacedItem` with `anchor: CEILING`, no `parentItemId`, whose product (via `ProductDims`) has `resolvedRecessDepth > 0`,
`recessEligible`, `recessShape: 'CIRCLE'`, and `fixtureType === 'SPOT'`. The fixture set is a code constant `RECESS_CEILING_FIXTURES = {SPOT}`;
later parts (L3 slot, L5 washer, 16e5) extend it, each with its own review. The product's `allowedAnchors` must include CEILING (existing rule).
A CIRCLE guest on a SURFACE anchor, or a RECTANGLE guest on a CEILING anchor, is a `recess-shape` BLOCK (per-item check in validation; the
shared mapper cannot know the item anchor).

**Depth meaning for a ceiling guest.** The model is Y-up, origin bottom-centre, the visible face at the bottom (16c1 convention). `recess_depth` =
model height minus the visible flange thickness `t`: the distance from the model top down to the flange's top face, which lies in the ceiling plane.
Pose: `y = localCeiling - height + depth` — exactly `pinnedHeight(..., recess = depth)` (`mountRules.ts:78-100`). Ring protrudes `t`
below the plane (target 3 mm); the cavity part is above the plane. This differs from SURFACE ("base to rim underside") and must be written into
the 09a1 DTO description and the admin control copy.

**Local plane and region (exact).** `ceilingRecessHostAt(room, x, z)` returns `{ planeKey, planeY, regionSegments }` with the same precedence as
`ceilingElevationAt` (`ceilingAreas.ts:150-167`): the first `ceilingAreas` rectangle containing the point (array order, boundaries inclusive), else the
frame band (point outside `ceilingFrameOpenPolygon`), else the flat ceiling. The **region of a plane** is: flat = room polygon minus every area rectangle minus the
frame band; area *k* = its rectangle clipped to the room polygon, minus the rectangles of areas *before* it in array order; frame = floor polygon minus the open centre,
minus the areas. Cases pinned by fixtures (S1):
- **Overlapping areas A (first) and B:** the overlap belongs to A (first match, as `ceilingElevationAt`). Edges of B that lie inside A are **not** boundaries (the plane is A's there); B's remaining edges and A's edges are.
  `validateCeilingAreas` allows at most one area today (`ceilingAreas.ts` check `room.ceilingAreas.length > 1`), so the multi-area cases are defence for crafted or future scenes; they must never throw or disagree with `ceilingElevationAt`.
- **Area extending past the room polygon:** the part outside the polygon is not part of the region; the room walls stay the boundary there and `ROOM_BOUNDARY` still applies; an area edge outside the room is ignored.
- **Validity in one sentence:** a circle is valid only if the plane at its centre equals `ceilingElevationAt` there **and** the distance from the centre to every region boundary segment is `>= R + 0.03`. Boundary segments are the room walls plus the edge segments of each area/frame that border a *different* plane.
- Fixtures: (1) flat room, no areas; (2) one inner area; (3) two overlapping areas; (4) area partly outside an L-shaped room; (5) frame band with open centre; (6) frame plus area. Each asserts `ceilingRecessHostAt` agrees with `ceilingElevationAt` at 200 random points and lists the boundary segments.

**Usable depth.** `available(x, z) = (ceilingHeight - planeY) + CEILING_EDGE_THICKNESS - RECESS_CLEARANCE` = **0.08 m on a flat ceiling**,
`elevation + 0.08` under a drop. The 0.10 term is a **void/plenum allowance** above the ceiling plane (the modelled 10 cm above-ceiling zone, as 54-B uses; a drop adds its own plenum); the slab is not drawn, so the word "slab" is not used for this budget. Rule: `depth <= available`.
Where each family can be placed (depth = model height - 3 mm flange, §6.1):
- **Family A** (depth 0.057-0.077) fits a flat ceiling (0.08) and every drop.
- **Family B** (deep anti-glare, body 85-120 mm, depth 0.085-0.120) does **not** fit a flat ceiling (0.085 > 0.08): it is **placeable only under a dropped ceiling area or the ceiling frame**, which is also where such fixtures are installed in practice (they need a suspended ceiling's void). Minimum drop elevation `e` with `depth <= e + 0.08`: cut-out Ø60 (0.085) e >= 5 mm, Ø75 (0.095) e >= 15 mm, Ø90 (0.105) e >= 25 mm, Ø110 (0.120) e >= 40 mm; the editor minimum drop is 0.02 (`validateCeilingAreas`), so Ø60 and Ø75 fit under any drop, Ø90 needs a drop of 3 cm or more and Ø110 4 cm or more.
- No new rule, no per-product "minimum void" field: the existing `recess-clearance` check (`recessCeiling.ts:189,238-239`) now fires for real data, which also makes the guard the user-visible rule for Family B. Owner Q8 (§10.1) records the alternative (a larger flat allowance) and why it is not taken.
- **Validation copy.** The current `clearance` text (`apps/web/src/i18n/locales/tr.json:3666`, "Tavanın üstünde bu kadar derin bir spot için yeterli boşluk yok. Daha sığ bir ürün seçin.") is replaced by numbers and a way out: issue `details` carry `depthCm` and `availableCm` (added in S2b if absent), key `editor.recess.reasons.clearance`, TR: "Bu spot {{need}} cm boşluk ister; burada {{have}} cm var. Asma tavan (tavan alanı) altına yerleştirin ya da daha küçük boyut seçin." EN: "This spot needs {{need}} cm of space above the ceiling; there is {{have}} cm here. Place it under a dropped ceiling or pick a smaller size." **Placement fallback (rev 6, closes the "default does not fit" trap).** When the user places a member that does not fit at the chosen point (`recess-clearance` from `ceilingRecessGeometry`), the store tries the **largest smaller member of the same family that fits** (members from the loaded family, the same candidate validation), places it and shows the notice `editor.recess.fallbackSize` (TR "Seçtiğiniz boyut buraya sığmadı; Ø{{size}} yerleştirildi." / EN equivalent). If **no member fits** (a flat ceiling, or a drop below the smallest member's minimum) the placement is refused with the dedicated key `editor.recess.reasons.dropOnly`, TR "Bu spot yalnızca asma tavan altına yerleştirilebilir.", EN "This spot can only be placed under a dropped ceiling." (used instead of the generic clearance copy when the product's smallest family depth exceeds the flat allowance; the generic copy stays for other cases). Because the default is Ø75 (min drop 15 mm) a tap from a card/page succeeds under any legal drop without fallback; the fallback serves Ø90/Ø110 picked from the editor catalogue swatches. A size swap that would not fit goes through the same candidate validation (`swapFamilyMember`) and shows the same notice; nothing is silently skipped.

**Circle geometry.** Outer ring radius `R = min(width, depth) / 2` of the strict-current geometry; hole radius `r = R - RECESS_CIRCLE_LIP`
with `RECESS_CIRCLE_LIP = 0.008` (`recessPlacement.ts:37`; the flange must cover the cut by 8 mm; the CV2-16 plan seed lists downlight cut-outs 68–205 for Ø 85–225, i.e.
the same 8 mm lip). So Family A (nominal = ring) cuts Ø64 / 84 / 104 / 134 / 184 for Ø80 / 100 / 120 / 150 / 200. The constant lives once in `recessPlacement.ts` next to B8 and feeds engine, renderer and the
listing text.

**Cut-out rule for small sizes (Family B).** The 8 mm lip per side is kept for every product: a ring that covers the cut by less would not hide a drywall edge, and GU10 housings need cut-outs of 55-75 mm. So **for Family B the nominal size is the cut-out**, the ring is `cut-out + 16 mm`: nominal Ø60 / 75 / 90 / 110 has ring Ø76 / 91 / 106 / 126. (A ring named Ø60 would cut only Ø44, too small for any GU10 or MR16 housing.) The engine is unchanged (it derives `r = R - lip` from the asset's width); only the listing text differs, "montaj deliği Ø60 mm" and "dış halka Ø76 mm". A new floor `RECESS_CIRCLE_MIN_CUTOUT = 0.050` (cut-out diameter) turns anything smaller into the existing `cutout-size` BLOCK instead of only `r <= 0` (S2b). Open Q-b asks for the owner's wording preference.

## 3. Validation

New pure module `packages/scene-engine/src/recessCeiling.ts` (host query, `ceilingRecessGeometry`, `ceilingRecessCutouts`), called from
`validateScene` for every CEILING guest with `isCeilingRecessGuest(dims)`. Reuses the 09a2 reason vocabulary (`details.reason`, code
`ANCHOR_SURFACE`, no new IssueCode); the editor copy keys stay under `editor.recess.reasons.*` (`apps/web/src/editor/recessNotices.ts:14-39`) with ceiling-aware wording.

| Rule | Reason (severity) | Detail |
|---|---|---|
| Depth > available | `recess-clearance` (BLOCK) | `depth > available(cx, cz)`; checked at the circle centre; the circle must also lie in one plane (next row) |
| Circle spans two planes or is too near a plane edge | `recess-margin` (BLOCK) | distance from the centre to **every** boundary segment of the plane region (room walls, each `ceilingAreas` rectangle edge, the frame's open-polygon edge) `>= R + RECESS_MARGIN (0.03)` |
| Missing/invalid depth or shape | `recess-depth`, `recess-shape` (BLOCK) | as 09a2; no current asset with a positive default is not applicable (category default stays null) |
| Degenerate hole | `cutout-size` (BLOCK) | `r <= 0` |
| Two recessed guests overlap | `recess-overlap` (BLOCK) | ring circles on the same plane intersect: `dist < R1 + R2 - RECESS_OVERLAP_EPSILON`; touching is allowed; one BLOCK per pair, no duplicate warning |
| Recessed guest overlaps **any other CEILING item** | `recess-overlap` (BLOCK) | the ring circle against the other item's footprint polygon `p.corners` (placed entries in `validation.ts`), same plane, same epsilon, touching allowed. Covers PANEL, LINEAR, LED_STRIP, legacy 54-B spots, 16c2 default surface spots and any other ceiling item. Ceiling curtain rails (`CeilingKornis`) are not placed items: they are `scene.curtainRails` records (`packages/scene-schema/src/index.ts:389-397,582`: `wallIndex`, `offset`, `length`, `height`, `mount`). Each ceiling-mounted rail is turned into its rod line (the segment along its wall at `CURTAIN_RAIL_STANDOFF` = 0.22 m in front of it, start at `offset`, `length` long, as `railLocalCeiling` models it) and tested with the **same rule**: the recessed ring circle against the segment, same plane, same epsilon, touching allowed, BLOCK `recess-overlap`. Wall-mounted rails are ignored. No placed-item branch |
| Too many holes on one plane | `cutout-limit` (BLOCK) | `RECESS_CEILING_MAX_HOLES = 64` per plane (§5.1); host itemIds = all positive-depth guests of that plane |
| Opening / wall | existing | wall distance is the margin row; `OPENING_FRAME_COLLISION` (validation.ts:600-640) and `STRUCTURE_COLLISION` (:645-657) already apply to every anchor and stay unchanged |

Notes:
- Rod-hung items (chandelier, pendant) are also CEILING items and fall under the overlap rule by footprint; intended (a hole under a canopy is wrong too). The pair test runs only when at least one side is a recessed guest, so existing ceiling scenes without recessed guests see no new issue.
- **No `base-height` BLOCK for ceiling guests.** Height is pinned (load `pinFixedItems`, drag and add all call `pinnedHeight`), so a stored
  `y` mismatch is repaired, never a save-blocker. This avoids the "stale saved item blocks every PUT" class of 09a2 (`CV2-09a2-validation.md` "Stale saved sinks").
- Margin is measured from the **ring** outer radius (conservative, ring never touches a wall or a riser). The 16c2 default layout already keeps
  0.6 m from walls and `0.05 + 0.15` from area edges (`defaultSpots.ts` obstacles), so it always passes.
- `verticalFit` (`ceilingFit.ts:193-212`) caps the allowance at `min(0.1, fixtures[].recess)`. For an eligible guest it must use the effective
  depth and the cap `(ceilingHeight - localCeiling) + 0.1`, otherwise a depth taller than 0.1 under a drop would raise `VERTICAL_BOUNDARY`.
  **Signature change:** `verticalFit(room, scene, item, size)` becomes `verticalFit(room, scene, item, size, recess)`, where `recess` is the already-resolved effective depth from `effectiveCeilingRecess(scene, item, dims)`; `verticalFit` never reads the scene's `fixtures[].recess` itself any more. Callers, all updated in S1: `validation.ts:483`, `apps/web/src/editor/roomChangeImpact.ts:123` and `:126` (the old-room call uses the same item's effective recess), `packages/scene-engine/src/ceilingCheck.ts:128`. A parity test runs one fixture set (flat, drop, frame; legacy 54-B spot, eligible guest, depth above 0.1 under a drop) through all three call sites and asserts identical `{belowFloor, overflow}`; `roomChangeImpact` must not flag a recessed guest as above-ceiling when the ceiling height changes by less than its depth.
- Saved scenes: a saved ordinary spot (depth 0) is untouched. If a product later gains depth (data change or flag on), `pinFixedItems` re-pins it
  on load; no saved-design BLOCK appears from depth alone. New BLOCKs only concern recessed guests and are visible on GET, as 09a2.
- **Shrinking or removing a drop under a placed recessed guest** (the drop's elevation reduced, the area moved or deleted, the frame narrowed) makes the guest's own check fail (`recess-clearance` or `recess-margin`). The room edit is **refused with a notice** that lists the affected spots, like the existing above-ceiling impact (`apps/web/src/editor/roomChangeImpact.ts:112-128`) and the server room-save gate (`packages/scene-engine/src/ceilingCheck.ts:128`); nothing is clamped, moved or hidden silently, and the user first moves, resizes or deletes the spot. Both call sites share one predicate (parity test, §11). Slice S2b.
- Capability downgrade (a guest saved while eligible, product later ineligible): treated as an ordinary flush spot, pinned flush; no warning needed.
- Server and browser use the same module through `DesignsService.catalogFor` and the web `dimsOf`; parity tests as 09a2 §6.

## 4. Per-item recess and the editor

- Effective recess for a ceiling item: `isCeilingRecessGuest(dims) ? dims.resolvedRecessDepth : existing 54-B value`. The two callers that
  pass `0` today (`editor.store.ts:3826` add, `:2937`) and the three that use `recessOf` (`:1425`, `:3160`, `mountRules.ts:124`) all call the one helper.
- `fixtures[].recess` is ignored for an eligible guest and the "Tavana gömme (cm)" field is hidden for it (`PlacedItemMesh.tsx:384,667,697`):
  depth is a product property, not a per-item setting. Legacy spots keep the field.
- Placement (09b1 pattern): the picker, drag and copy queries run the ceiling rules on the candidate scene before commit and show the
  `editor.recess.reasons.*` notice on refusal. A candidate that would exceed 64 holes is refused before commit.
- Mobile WebView uses the same web build; recess guests keep their **primary** GLB (no mobile derivative) via `editor.api.ts:205-224`
  (`resolvedRecessDepth > 0`), which already holds for ceiling guests once the resolver returns a depth. The three assets are small (<= 2k triangles).

### 4.1 Scene capability for stale tabs

A tab opened before the deploy would pin a recessed spot flush (it ignores the product depth), re-save a wrong `y` and show no hole. Use the existing mechanism
(`packages/scene-schema/src/capabilities.ts`, header `X-Scene-Capabilities`, `DesignsService.assertSceneCapabilities` at `apps/api/src/rooms/designs.service.ts:574`, 409 `SCENE_CAPABILITY_REQUIRED`, web declaration `apps/web/src/editor/editor.api.ts:237`):
- New key `recess-ceiling-v1` in `SCENE_CAPABILITIES`; `SCENE_CAPABILITY_FLAGS['recess-ceiling-v1'] = 'RECESS_ENABLED'` (`FeatureFlagKey` gains `'RECESS_ENABLED'`; the existing "every capability has a flag" test covers it).
- `requiredSceneCapabilities(scene)` cannot know products, so it gains an optional second argument `recessedCeilingItemIds: ReadonlySet<string>` (empty default keeps every current caller and test unchanged). The server computes it from `catalogFor` (eligible CIRCLE guests on a CEILING anchor); the web computes it from the same `productDimsOf`. A scene with at least one such item requires the key, for stored and submitted scenes alike.
- **The web build declares `recess-ceiling-v1` only when it ships the ceiling-recess code** (the declaration list in `editor.api.ts:237` gains the key in the same change as the engine/render code, never earlier and never from a config value). An old bundle therefore never declares it and can never pass for a scene that needs it. The optional `recessedCeilingItemIds` argument defaults to empty, so every existing caller and test is unchanged.
- Old tabs get the existing 409 and refresh flow. With the flag off no item is a recessed ceiling guest, so nothing requires the key.
- Tests: required with a recessed guest, not without, declared by the new web build and absent from a build list without the code (a test pins the declared list), 409 for an undeclaring client, flag off yields none; sharing copy (`sharing.service.ts`) keeps working.

## 5. Rendering

### 5.1 Hole technique (architect checkpoint A1)

Recommended: **ceiling plane geometry with circular holes** in `RoomShell.tsx`, built per plane (flat ceiling, each dropped area, the frame band)
from the plane polygon and the circles of the guests on that plane. In three this is `Shape` + `holes` + `ShapeGeometry` (earcut inside three,
no new dependency); a hole is a 32-segment circle of radius `r`. Reasons over reusing the 09b2 shader discard:

| | A. Geometry holes (recommended) | B. 09b2 discard on ceiling meshes |
|---|---|---|
| Hole count | 64 per plane, no uniform limit | `RECESS_MAX_CUTOUTS = 4` fixed arrays; 36 default spots would need a texture or large arrays and a new program key |
| Materials | none touched; the ceiling fade code keeps working (`RoomShell.tsx:842-880` writes `mesh.material` opacity per frame) | per-instance material clones on faded, textured ceiling surfaces; patch hooks vs the fade code |
| Picking, shadows | native: raycast and shadow maps see the hole | CPU predicate must mirror GLSL; extra depth/distance materials |
| Cost | geometry rebuild on commit, not while dragging (below) | none per move, higher shader cost per fragment |
| Risk | the flat ceiling currently shares the floor geometry (`floorGeo`) and needs its own geometry; hole polygons must not touch edges (guaranteed by the margin rule) | the 4-hole cap contradicts a lit room |

**Pure builder (S2, unit-tested, in scene-engine) and web adapter.** Split in two so scene-engine stays three-free:
- `ceilingHolePolygons(plane, circles)` in `packages/scene-engine/src/ceilingHoles.ts` (next to `extrude.ts`) returns the plane **outline** (CCW) and the **hole polygons** (CW, 32-segment circles of radius `r`, one per valid guest) and **validates hole/edge clearance** (each hole inside the outline, no hole touching an edge or another hole, otherwise that guest is dropped from the list and reported). No triangulation, no `triangulate` option from `extrude.ts`, no own hole bridging.
- A thin **web adapter** (`apps/web/src/editor/three/ceilingHoleGeometry.ts`) turns that into a `BufferGeometry` with three's `Shape` (outline) + `holes` + `ShapeGeometry` / `ShapeUtils.triangulateShape` (earcut, already inside three, no new dependency). Conventions pinned by tests:
- three's `Shape`/`ShapeGeometry` live in the **XY** plane. Map plane coordinates `(x, z)` to shape `(X = x, Y = z)`, triangulate, then emit positions `(x, planeY, z)`: shape Y becomes world **Z** with no negation. That mapping reverses orientation, so winding is re-checked and indices flipped until the normal is `-Y` (faces down, as `planeMesh(poly, y, false)` does for the ceiling).
- UV = `(x, z)` in metres, identical to `planeMesh` (`extrude.ts:322`), so paint/texture tiling does not shift; a test compares the uv of a vertex far from any hole before and after.
- Zero circles gives a mesh equal to today's `planeMesh` in area and bounds (test), so a room without recessed guests renders exactly as before.

Rules for A: only guests with **no BLOCK** of their own cut a hole (an invalid circle would break triangulation: the guest is drawn uncut and the
existing issue shows); the hole belongs to the plane containing the centre; the flat plane above a drop is never cut (the spot body stays visible in the plenum,
and from below the drop plane is what you see); the plane uv stays `(x, z)` so textures do not shift; double-sided and `receiveShadow` unchanged; geometry
disposed on change (`RoomShell.tsx` already disposes its geometries).

**Dragging.** While a recessed spot is dragged or previewed, **holes are frozen**: the geometry is not rebuilt per pointer move; the dragged spot is drawn **uncut** with a ring preview at the candidate position, and its previous hole is closed for the duration (the guest is excluded from the hole list during the drag). Holes rebuild once on commit; cancel restores the old state; undo/redo and load rebuild once.

**Performance budget (acceptance).** One plane with 36 holes rebuilds in p95 < 8 ms and 64 holes < 20 ms in the unit benchmark (machine recorded); no rebuild during a drag (geometry identity unchanged between pointer moves, asserted); a plane with 64 holes stays under 6,000 triangles; no per-frame allocation from the hole path; geometry count returns to baseline after unmount. The **64-hole benchmark (adapter included, machine recorded) is an acceptance item**: if it misses 20 ms the hole circles drop from 32 to **16 segments** (constant `RECESS_HOLE_SEGMENTS`, one place) and the benchmark is re-run; the 8 ms figure for 36 holes is recorded first and becomes a gate after a baseline, as 09b2 D7 did for frame time. If the architect prefers B, §5.1 becomes: add a circle flag to the descriptor
(`recessMaskContainsPoint` ellipse test, `RECESS_PROGRAM_KEY` v2), raise the ceiling cap via a data texture, install on `shell-ceiling`, dropped tops and frame tops only.

### 5.2 What is visible

Through the hole you see the product's cavity: the space above the plane is not drawn (B11), so the asset must be a **closed can**: an open-bottom shell whose
inner wall and top cap lie above the plane, radius >= `r + 4 mm`, so no ray through the hole reaches the background at any viewing angle (also checked obliquely, §11). The `Glow` lens disc sits inside the can
(about 8 mm above the plane for Ø80, growing to 16 mm for Ø200; Family B lenses sit deep in the can, 60-100 mm above the plane, which is what the anti-glare look needs and why the hole must show the inside), facing -Y, with a matte reflector cone between ring and lens. Seen from below: white ring, dark reflector, lit lens.
Ceiling hidden or faded above (`RoomShell.tsx:842`): the item fades with it, as every ceiling item does today (54-E).

### 5.3 Light and glow (CV2-14, 16c2)

- Light: unchanged. The SPOT profile puts the light point 2 cm below the model bottom (`lighting.ts:65-69`), which is below the plane because the face is at `plane - t`.
  The 6-light budget, merge rules (`lighting.ts` merge radius 1.5 m / 0.3 m) and `lumenScale` apply as for surface spots.
- Glow: the `Glow` mesh convention is unchanged (1/0 emissive, no map glow, no proxy, `fixtureEmission.ts:28`); `verify` keeps the existing Glow rule. The `on` state removes light and glow.
- Estimate: add the nine product ids to `SPOT_LUMEN_BY_PRODUCT_ID` (`defaultSpotProduct.ts:46`) and the canonical `OBJECT_LUMEN_BY_ASSET` (`object-import.ts:188`); an API test already pins the
  mirror equality for surface spots and is extended. `lumenScale` and the low-light estimate then treat a recessed Ø100 (1000 lm) like the default spot.
- Shadows: the fixture mesh keeps casting only while lit. Holes do not change shadow casting (the ceiling is a receiver; the sealed-roof stand-in `ShadowCaster geometry={ceilingTopGeo}` stays).

## 6. Products and assets

**Licensed first.** B18: the screened licensed sets (NVIDIA SimReady CC-BY, Poly Haven CC0, ambientCG CC0) hold no downlight; the CV2-16 plan §16c rule
"compare a sourced model with a Blender model" therefore has nothing to compare. A bounded re-check (one search of the same indexes on the ai-server by the
main orchestrator window; no new source) precedes asset work; **if a licensed, gate-passing downlight appears it is compared at equal budget, otherwise Blender (CC0, generated)**.
Not blocking.

**Blender.** Add kinds `spot_recessed` (Family A) and `spot_recessed_deep` (Family B) to `tools/catalog-cv216/blender/gen_light.py` (`KINDS`, line 34) with their own params blocks and `--check-params` rules; same container, no sudo, bytes pinned by `freeze` on the Mac (16c1 §3). Common build (Y-up, metres, origin bottom-centre, 32 segments, <= 2,000 triangles, factor-only PBR, matte white ring base 0.92 / rough 0.5; `Glow` emissive `[1, 0.93, 0.82]` factor 1). `params-04g.json` carries all nine assets.
The earlier Ø80/Ø100/Ø120 GLBs were generated on the ai-server but **never frozen** (no pin exists), so they are regenerated in the **same single run** as the new sizes; the run's receipt covers all nine and the Mac compares `shasum -a 256` for each (16c1 §3 pattern).
Generator self-checks (params, not pixels): can radius >= `r + 0.004`, top cap present, lens above the plane line, flange covers the cut by >= 8 mm, `depth == height - flange`, depth <= 0.12.

### 6.1 The two families (nine products)

**Family A, fixed round recessed downlight** (`renoda-blender:spot-rec`, mirrors surface slim, 16c1 §11.3). Nominal = ring Ø. Default Ø100.
| assetId | ring Ø | H (mm) | flange | depth (m) | cut-out Ø | Glow Ø | lumen | price TRY |
|---|---|---|---|---|---|---|---|---|
| `spot-rec-80` | 80 | 60 | 3 | 0.057 | 64 | 52 | 700 | 200 |
| `spot-rec-100` (default) | 100 | 68 | 3 | 0.065 | 84 | 70 | 1000 | 250 |
| `spot-rec-120` | 120 | 72 | 3 | 0.069 | 104 | 88 | 1400 | 350 |
| `spot-rec-150` | 150 | 76 | 3 | 0.073 | 134 | 114 | 2000 | 550 |
| `spot-rec-200` | 200 | 80 | 3 | 0.077 | 184 | 158 | 3000 | 800 |

**Family B, deep anti-glare recessed downlight** ("derin ışık kesici gömme spot", `renoda-blender:spot-rec-deep`, mirrors surface cylinder). Nominal = **cut-out Ø** (see §2). **Default Ø75** (rev 6: it fits every legal drop, minimum 20 mm, so a card tap can always place the default under any drop; the surface cylinder keeps its own default Ø90). Body depth follows market practice (80-120 mm).
| assetId | nominal = cut-out Ø | ring Ø | H (mm) | flange | depth (m) | Glow Ø / lens above plane | lumen | price TRY | min drop |
|---|---|---|---|---|---|---|---|---|---|
| `spot-recd-60` | 60 | 76 | 88 | 3 | 0.085 | 46 / 60 mm | 400 | 100 | 5 mm |
| `spot-recd-75` (default) | 75 | 91 | 98 | 3 | 0.095 | 61 / 70 mm | 600 | 150 | 15 mm |
| `spot-recd-90` | 90 | 106 | 108 | 3 | 0.105 | 76 / 85 mm | 800 | 200 | 25 mm |
| `spot-recd-110` | 110 | 126 | 123 | 3 | 0.120 | 96 / 100 mm | 1200 | 300 | 40 mm |

Prices and lumens come from the 16c1 rule `round50(100 + 700*(lumen-400)/2600)` on the same lumen as the surface family of the same index (slim 700/1000/1400/2000/3000, cylinder 400/600/800/1200): 200 / 250 / 350 / 550 / 800 and 100 / 150 / 200 / 300, all inside the `spot` band 100-800, monotone, "tahmini". Ø150 and Ø200 check: `round50(530.8) = 550`, `round50(800) = 800`. `lumenScale` (`defaultSpotProduct.ts:46-83`, clamp 0.4-3): A 0.7 / 1.0 / 1.4 / 2.0 / 3.0, B 0.4 / 0.6 / 0.8 / 1.2. These **nine lumen entries are mirrored** in the canonical `OBJECT_LUMEN_BY_ASSET` (`object-import.ts:189`, through the size table) and the web `SPOT_LUMEN_BY_PRODUCT_ID` with the API equality test, and their `lumenScale` values are asserted. The fixed SPOT render profile (50 degree half-angle) is kept for Family B too; a narrower anti-glare beam default is a follow-up (16c1 also ignores beam).

**Families and sizes (as 16c1 §11).** Two ordinary-product SIZE families, both inside `spot`: members are ordinary SPOT products with their own asset, images, dims, price; sizes are fixed before the freeze so `family_drift` (16c1 §11.4) cannot occur. `swapFamilyMember` re-pins CEILING items with `pinnedHeight` (16c1 §11.2), so a size swap changes depth and height correctly (test, §11).
Naming: Family A `Gömme Downlight LED Ø80` ... `Ø200`; Family B `Derin Işık Kesici Gömme Spot Ø60` ... `Ø110` (Ø = cut-out). Descriptions state the ring Ø and the cut-out ("montaj deliği Ø64 mm", derived from the constant) and say "gömme spot"; Family B uses **cut-out wording** ("montaj deliği Ø75 mm, dış halka Ø91 mm") and adds "asma tavan gerektirir". The names must **not** contain the substring "Gömme LED Spot" while the legacy dev product exists, because e2e finds it by name (`lighting.spec.ts:116-117`, `placement-and-view.spec.ts:60,99`): neither pattern does. No brand token (`brand_name` rule).
Internal photometry (not in listings): as the table, 3000 K.

### 6.2 No size picker in the catalogue for spot families (owner decision 2, corrected in rev 6)

Owner rule: both surface and recessed spot families appear as **one card** in Keşfet and on the product page **without a SIZE chooser**; the size is chosen in the editor (after placement in the variant sheet, or by the size swatches of the editor's catalogue sheet). Rev 6 narrows the hide to the web product page, the web card and the mobile screen and card.

Verified today (SIZE families render a picker on all of these):
| Surface | Where | Today |
|---|---|---|
| Web product page | `apps/web/src/pages/ProductPage.tsx:64` (`familyIsEffective`), `:137-144` renders `FamilyPicker` (`apps/web/src/components/catalog/FamilyPicker.tsx:45`) | picker shown for any effective family |
| Web catalogue card | `apps/web/src/components/catalog/ProductCard.tsx:20-36` (`FamilySwatches`, rendered `:175`) | swatches/chips under the card |
| Web editor catalogue sheet | `apps/web/src/editor/sheets/CatalogSheet.tsx:658-710` (swatch row; a tap adds that member, `:674`) | swatches before placement; **kept** (owner rev 6: size is chosen in the editor) |
| Web editor after placement | `apps/web/src/editor/sheets/FamilyOptionsSection.tsx:98` inside the variant sheet (`StyleSheets.tsx:1612-1621`, opened from `PlacedItemMesh.tsx:361` via `hasFamily`, `variants.ts:9`) | **the place to choose the size** (`familySwapPlan`, one undo step) |
| Mobile product screen | `apps/mobile/src/app/product/[slug].tsx:70` renders `apps/mobile/src/catalog/FamilyPicker.tsx:32` | picker shown |
| Mobile card | `apps/mobile/src/catalog/ProductCard.tsx:14,29-38` (`FamilySwatches`) | swatches under the card |
| Mobile editor | the editor is the same web build in a WebView (`CV2-09` index §1), so it shows `FamilyOptionsSection` | unchanged |

Minimal change (slice S4, independent of recess, can ship any time):
1. **One scope field, derived once per family.** The API adds `pickerScope: 'ALL' | 'EDITOR'` to the card family and the detail family responses (`apps/api/src/catalog/dto/product.response.ts:63-67` area). One pure helper `familyPickerScopeOf(members)` in `apps/api/src/catalog/product-families.ts`, called by **both** `cardFamilyOf` (`product-families.query.ts:257`) and `familyDetailOf` (`:273`), returns `EDITOR` only if **every visible member** is in a leaf category listed in `EDITOR_ONLY_FAMILY_CATEGORIES = ['spot']` **and** the union axis is `SIZE`; otherwise `ALL` (so a mixed family, or a colour family inside `spot`, keeps its picker). `FamilyMemberRow` and `MEMBER_SELECT` gain the member's leaf category slug if absent. A **seed test** asserts every slug in `EDITOR_ONLY_FAMILY_CATEGORIES` exists in the category tree seed (a rename fails CI instead of silently showing pickers). Regenerate `packages/api-client`. Absent (older API) means `ALL`. *Stored-flag alternative* (a column such as `product_families.picker_scope`, written by the importer or admin): rejected, it needs a migration, a backfill of the live surface families, importer/admin writes and drift handling, while the category derivation needs no data.
2. **Hidden when `pickerScope === 'EDITOR'`:** web `FamilyPicker` on the product page (`ProductPage.tsx:137`), web `FamilySwatches` on catalogue cards (`ProductCard.tsx:175`), and, in the mobile app, `FamilyPicker` (`[slug].tsx:70`) and card swatches (`catalog/ProductCard.tsx:29`). **Not hidden:** the editor's `CatalogSheet` swatches (`:658-710`), where a swatch tap places that member: choosing the size there is choosing it "in the editor".
3. **Still shown:** the editor `CatalogSheet` swatches, the editor `FamilyOptionsSection` (variant sheet) and the admin `FamilyPanel`; the editor and admin read the detail family and ignore the scope. **Mobile builds already shipped ignore `pickerScope` and keep showing their working picker** (accepted, owner rev 6); the hide reaches mobile users with the next mobile build.
4. **Price and placement, exactly.** *Card:* shows the family minimum, the existing "₺X'den" (`catalog.family.priceFrom`, `ProductCard.tsx:164-167`), no swatches. *Which product a card represents:* the family's default member, except a search hit whose predicate matches only non-default members, where the card's own product is the matched member (`cardFamilyOf`'s `matching`, `product-families.query.ts:315-325`). *Product page:* shows the price and dimensions of the product it was opened for (the card's own product, i.e. the default member unless the card came from such a search hit), a one-line note `catalog.family.sizeInEditor` ("Boyut, yerleştirdikten sonra editörde seçilir") and, for Family B, the line "asma tavan gerektirir" (`catalog.family.needsDrop`, shown when the product's category is `spot` and its `recess` depth exceeds the flat allowance; the same words are in the description). *Place from card or page:* adds the **product that card/page represents** (default member, or the matched member of a search hit), never a different size; for Family B the §2 fallback applies if it does not fit. *Editor catalogue sheet:* card tap places the card's product, a swatch tap places that member.
5. A direct link to a non-default member (`/p/<slug>`) still opens that member's page (no picker) and shows that member's price; placement and the editor are unaffected.
Alternative (client-only slug check, three copies) is rejected: it repeats the rule in web, editor and mobile.
Tests: API (scope for `spot` SIZE families `EDITOR`, `ALL` for a colour family in `spot` and for other categories, a mixed-category family `ALL`, detail agrees with card via the one helper, the seed-slug test), web (page and card hide for `EDITOR`, `CatalogSheet` swatches still shown and a swatch tap places that member, variant sheet shows the options, `ALL` families unchanged, **an API response without `pickerScope` keeps today's picker**), a search card whose matched member is not the default (card price "from", page and placement use the matched member), mobile (new build hides; a test pins that the old behaviour is `ALL`), and one Playwright path: card -> product page (no picker, note shown) -> place -> variant sheet size change -> cost and pose update.

**Importer.** Reuse kind `object` (`BULK_OBJECT`, no new kind, no `rollback.ts` change) with additive set fields:
- `OBJECT_SIZE_TABLE` (`object-import.ts:174-183`, rows `sizeRow(assetId, profile, [Ø, H, glow, W, lm, price])`) gains the profiles `recessed` and `recessed-deep` with extra columns (flange, depth, cut-out); `objectListingFor` (name/description) gets the two branches; `OBJECT_LUMEN_BY_ASSET` (`:189`) then contains nine more entries; **`OBJECT_FAMILY_ORDER` (`object-import.ts:92-95`) is extended** with `renoda-blender:spot-rec` and `renoda-blender:spot-rec-deep` (key `recessed-deep` for Family B), and the check at `:629-634`, which today requires the slim family first, becomes "the set's families follow the relative order of this array", so the c1 set (slim then cylinder) is unchanged and the `rec` set is **A then B, Family A being the canary**.
- Record gets optional `recess: {depth, shape: 'CIRCLE'}`; `verify` adds `recess_invalid` (depth in 0.005..1.5, `< bounds height`, shape CIRCLE, mount `ceiling`, fixture SPOT, `depth == height - flange` within 1 mm from generator params) and `cavity_open` (params flag), re-checked for the new geometry: ring Ø = cut-out + 16 mm for Family B (and ring - 16 for A), can radius >= cut-out radius + 4 mm, top cap present, and for Family B the lens (`Glow`) **60-100 mm above the plane** and at least 10 mm below the can top; the same rules in `gen_light.py --check-params` (no `bpy`) and mirrored in `verify`.
- `apply` writes `assets_3d.recess_depth` and `recess_shape` (today only NULL), within the existing transaction; NOOP/CONFLICT logic unchanged.
- **How the fields reach the identity.** `record_sha256` is `objectRecordSha256(record)` (`object-import.ts`, used at plan time near `:975-994`), a hash of the whole strict record, so the new `recess` field enters every record that carries it. The schema keeps it optional and omits it from the canonical JSON when absent, and a test pins the c1 record hashes unchanged. The new set file `data/object-set-cv216-04g.json` has its own `setSha256`; `verify --kind object` writes `out/verify.json`, which now embeds the recess rules; both are recorded in a new pin `OBJECT_SET_PINS.rec = {setSha256, verifyReportSha256}` beside `c1` (`object-import.ts:48-52`; `freeze` rewrites exactly the marked line). A later depth or shape change alters `record_sha256` (planned as `source_revision_changed` CONFLICT) and the pin; the c1 pin is untouched.
- Adding a size to an existing family is `family_drift` in the importer (16c1 §11.4); both size lists are **decided before freeze** (owner: Family A five sizes, Family B four, plus Q3's earlier Ø80/Ø100/Ø120 inside Family A), so the set holds **two families, nine records, frozen only after the complete nine-asset set is final** (one ai-server run, receipts compared on the Mac; a partial freeze is refused) (anchor/default Ø100 and Ø75, sort order by diameter, labels `Ø<D> mm`, `SIZE` axis), 9 x (GLB + mobile derivative + 2 renders) and the family blocks in `setSha256`. The family verify rules (strictly increasing diameters, non-decreasing prices 200/250/350/550/800 and 100/150/200/300, <= `OBJECT_FAMILY_MAX_MEMBERS` 40) are tested with all nine. The pin is `OBJECT_SET_PINS.rec` (set `cv216-04g-spots`).
- Files: `object-import.ts` (+ test), new frozen `data/object-set-cv216-04g.json`, `apps/worker/src/catalog-import/object.ts` (+ test), runner `apps/worker/test/run-catalog-object.cjs`, `infra/catalog-import.sh` wave line, runbook `CV2-05h-ops-runbook.md` §11.

**Hiding the legacy `gomme-led-spot` (T1) after go-live.** Only after: recessed products live, flag on in that environment, canary verified in a real editor session (§10.3), and the owner's go. Hide = the
importer `deactivate`/04f T1 path (status), never delete: saved designs keep the item, shown "unavailable" and still priced in the owner's own views (`CV2-16c2` §2.3). The e2e seed is untouched
(its tests keep using the legacy spot). If live `spot` holds 0 legacy products (B17) the step is a no-op and is recorded as such.

## 7. Default spots (CV2-16c2)

Out of scope for go-live; recorded as an **owner option** (Q6). Today the default is the surface slim Ø100 (`DEFAULT_SPOT_PRODUCT_ID`, `packages/scene-engine/src/defaultSpotProduct.ts:11`), placed once for new rooms by `addDefaultSpots` at
`recess 0`, and exempt from the placement quota by product id. Independently of this option, the **overlap rule of §3 already covers default surface spots**: a recessed guest cannot be placed over one. To let new rooms start recessed later:
1. `isDefaultSpot`, `defaultSpotCap`, quota exemption and PLACE-event skipping take a **set** of default product ids (small change in `defaultSpotProduct.ts`/`defaultSpots.ts` and the API mirror test).
2. `addDefaultSpots` pins with `effectiveCeilingRecess`, and the product resolution step of 16c2 §2.3 requires `recessEligible` (so with the flag off or the product missing it falls back to the surface default).
3. The layout needs no change (margins B12 satisfied); hole count up to 36 < 64. Merge and estimate unchanged (same lumen).
It never changes existing designs (16c2 rule: new rooms only). Recommended: keep surface default now; revisit after the recessed products have a soak period.

## 8. Migration and API changes (smallest set)

| Change | Where | Note |
|---|---|---|
| Allow shape `CIRCLE` | one migration `<ts>_recess_shape_circle` replacing `assets_3d_recess_shape_check` and `assets_3d_recess_positive_shape_check` with `IN ('RECTANGLE','CIRCLE')` (the positive-depth check written as `COALESCE(recess_shape,'') IN (...)` so a NULL shape cannot pass); `lock_timeout`, inverse in `apps/api/prisma/rollbacks/` (refuses while a CIRCLE row exists), `schema.prisma` comment | additive, no data change, live write at deploy = backup + owner go (09 index §4 rule) |
| Shape constants | `recessMetadata.ts:16,78`: `RECESS_SHAPES = ['RECTANGLE','CIRCLE']`, `isRecessShape` accepts both; the **category fallback still opts in only RECTANGLE** (ceiling depth is per asset, never category-wide) | `productDims.ts:53` generalised to "shape admitted" |
| API DTOs and edit | `object-promotion.ts:61` type, `admin-placement.controller.ts` / `product.response.ts:151` descriptions + enum, regenerate `packages/api-client` (OpenAPI), `AssetRecessControls.tsx`, `admin/products.api.ts`, `vendor/model.api.ts` (shape select, ceiling copy) | vendors stay unable to edit depth outside ADMIN_REVIEW (09a1 rule unchanged) |
| Resolver for ceiling guests | none: `resolveRecessMetadata` already returns depth per product; only the engine used to ignore it for CEILING | no API response shape change; `recessEligible` now true for the new products when the flag is on |
| Engine | new `recessCeiling.ts` (+ tests); `validation.ts` call + `isCeilingRecessGuest`; `mountRules.ts` / `ceilingFit.ts` use `effectiveCeilingRecess`; `index.ts` exports; `recessPlacement.ts` constants | scene schema unchanged, no new IssueCode |
| Web | `RoomShell.tsx` ceiling geometry with holes (+ pure builder `ceilingHoles.ts`), `PlacedItemMesh.tsx` field hide, `editor.store.ts` callers of `pinnedHeight`, `recessNotices.ts` + `tr.json`/`en.json` | no store shape change except a selector `selectCeilingHoles` (memoised, like `recessSelectors.ts`) |
| Picker-hide | `products.service.ts` list/search and `editorBatch` filter (§9.1); web `addItem`/replace/copy refusal | read-only filter, no schema change |
| Capability | `capabilities.ts`, `designs.service.ts:574` caller, web declaration `editor.api.ts:237` (§4.1) | one key, one flag mapping |
| Picker scope | `product.response.ts` family DTOs + `product-families.query.ts`, regenerate `packages/api-client`; web `ProductPage.tsx`, `ProductCard.tsx`, `CatalogSheet.tsx`; mobile `[slug].tsx`, `catalog/ProductCard.tsx` (§6.2) | one additive response field, no migration |
| Engine/copy follow-up | `RECESS_CIRCLE_MIN_CUTOUT` floor, `depthCm`/`availableCm` in `recess-clearance` details, new `clearance` copy TR/EN (§2) | S2b, no schema change |
| Manifest/worker | §6 importer | one set file, no schema migration beyond the CHECK |

No new env variable, no scene-format version, no new endpoint. The `recessPreflight.ts` script needs no change (it diffs gate-off/on `validateScene`; it will list new ceiling BLOCKs automatically).

## 9. The `RECESS_ENABLED` flag: what else it turns on, risk, and rollout order

Turning the flag on (B2) switches on, for every environment it is set in:
1. **Tezgah / lavabo / kitchen-module recess** (CV3-06 and the 09 sink flow): hosts in B7 accept recessed guests; any SURFACE product whose current asset has a positive `recess_depth` becomes a recessed guest.
   Risk: saved designs with an ordinary-top sink of a product that now resolves a depth return the `base-height` BLOCK on get/check/save until relevelled (`CV2-09a2-validation.md` "Stale saved sinks"). Mitigation: run `recessPreflight.ts` read-only first (enable-step checklist there).
2. **Stored recess metadata becomes live**: raw `recess_depth` may already be stored while the flag is off (accepted decision E2); the preflight lists assets that resolve to `recess-depth`.
3. **Phone model weight**: positive-depth guests keep the primary GLB on touch (`editor.api.ts:205-224`).
4. **Shader hole on hosts** (09b2): a per-instance material patch on every host with recessed children; performance is record-only (D7).
5. **04g (new)**: ceiling guests with depth resolve; with no ceiling product carrying depth this is inert. Because the flag can be switched off again (rollback, another environment), §9.1 makes the catalogue hide recess products while it is off.
6. Stale open tab after the switch: the existing `base-height` BLOCK until reload (accepted D5).

### 9.1 Picker-hide while the flag is off (S1 API, S2 web)
While `RECESS_ENABLED` is false, a product whose **current VALIDATED asset has `recess_shape = 'CIRCLE'`** (the recessed ceiling spots only; RECTANGLE sink/hob products of CV2-09/CV3-06 stay visible exactly as today; live holds 0 assets with any recess_shape, checked read-only, so this is a design choice and not a live effect) is:
- excluded from the product list/search and card results (`products.service.ts` list query and `cardsByIds`, a filter on the current asset; no schema change), and from product detail (`detailBySlug` 404) and `/:id/family` (null);
- excluded from `editorBatch` by default: **new placement is the server default** (fail-safe direction: hide). A caller that resolves ids already in a saved design or share passes `?placement=saved` (web editor load and family swap, `DesignSnapshotCard`, the share service), and then gets the product with `available` true and the inert triple, so existing designs keep rendering and pricing (as ordinary flush spots, §9 rollback). Add/replace/copy paths need nothing. Today the API's own callers are the web editor, the mobile snapshot card and the sharing service; any other future caller of `/products/batch` for stored ids must send `placement=saved`;
- refused by placement in the editor: `addItem`/replace/copy of a product whose raw shape is set while its resolved depth is 0 returns the notice `editor.recess.reasons.flagOff` (TR/EN), never an ordinary flush placement.
Rationale: without this, a recessed product placed with the flag off would hang at full height like a surface spot, and a flag or environment rollback would expose it. Tests in §11 (unit mocks plus an opt-in scratch-DB check, `apps/api/test/recess-picker-hide.db-check.ts`).

**Accepted behaviour while the flag toggles (S2 review F3).** The scene stores a spot's `y` but not the product depth. With the flag off, a stored recessed guest is re-pinned flush on load (depth resolves to 0, an ordinary spot). When the flag is on again the next load pins it back to its depth. Neither direction changes a stored field other than the item's `y`, and saving between the two persists the `y` of the state it was saved in. This is accepted (no scene field for depth); the stale-tab protection is the `recess-ceiling-v1` capability (§4.1).

**Verified approval status (B16).** Commit 6fdf23ff / D12 approves the flag for CV3-06 only. The repo cannot tell whether live already has it on (the example file says false); the owner checks the live env first.
Enabling it for 04g is the same switch, so it needs no new decision if CV3-06 turns it on first; if 04g is ready first, the enable step and its preflight are the same step and also exercise the worktop sink flow.

**Proposed order**
1. Owner checks the live value (`RECESS_ENABLED`) once; record it.
2. Merge 04g slices S1 and S2 to `main` with the flag as it is. Inert: no ceiling product has depth. (Dev/e2e run with the flag on and fixtures.)
3. Flag on for CV3-06 per D12 (own deploy, preflight counts recorded, manual backup, owner's go). 04g does not block this and this does not wait for 04g.
4. Slice S3 asset wave: import to the scratch DB, then live **canary** (one family, chunk size 1) only when the flag is on; check `GET /products/batch?ids=...` returns `resolvedRecessDepth > 0`, `recessEligible true` and place the spot in a real editor session (desktop + phone).
5. Rest of the wave; soak 7 days; then T1-hide the legacy spot (§6); then consider §7.
Rollback: importer `deactivate` (reversible) removes the product from lists; placed spots remain valid designs (priced, rendered, "unavailable"). Flag off returns depth 0: placed recessed spots then render as ordinary flush spots hanging at full model height (about 6 cm, a surface look), no BLOCK and no data change.

## 10. Open questions, size, slices

### 10.1 Owner decisions (2026-11-07)

Q1 to Q7 were decided on 2026-11-07 (Q2 by D12; Q3's size list is superseded by Q8 below). Rev 5 records the owner's range decisions Q8 to Q11.

| # | Question | Decision | Effect on this spec |
|---|---|---|---|
| Q1 | Visible hole or "lite" | **Full version with a visible hole** (orchestrator) | §5 as written; "lite" is dropped |
| Q2 | Flag timing | **Decided by D12 (commit 6fdf23ff): the flag goes on together with CV3-06**; 04g follows with its canary | §9 order |
| Q3 | Sizes | Ø80, Ø100, Ø120 (owner) - **now the first three members of Family A (Q8)** | §6.1 |
| Q4 | Usable depth under a drop | **Void/plenum allowance (0.08) plus the drop** (orchestrator) | §2 formula unchanged |
| Q5 | Price | **The 16c1 lumen rule**: Ø80 200, Ø100 250, **Ø120 350 TRY** (1400 lm, `round50(369.2)`), "tahmini", no premium (orchestrator) | §6 pricing |
| Q6 | Recessed default spots | **Not at go-live**; revisit after the 7-day soak (orchestrator) | §7 stays an option |
| Q7 | Legacy "Gömme LED Spot" | **Hide (T1) 7 days after the canary, never delete**; no-op if live has none (orchestrator) | §6 hide step |

| Q8 | Family A | **Fixed round recessed downlight, 5 sizes Ø80/100/120/150/200**, mirroring slim; cut-outs 64/84/104/134/184 (ring - 16); lumen and price from the 16c1 rule of the same slim size: 700/1000/1400/2000/3000 lm, 200/250/350/550/800 TRY (owner) | §6.1 |
| Q9 | Family B | **Deep anti-glare recessed downlight ("derin ışık kesici gömme spot"), 4 sizes Ø60/75/90/110**, mirroring cylinder: 400/600/800/1200 lm, 100/150/200/300 TRY, body depth 85-120 mm (owner; sizes and depths resolved here; default Ø75, rev 6). **Resolved in this spec:** (a) usable depth: unchanged formula, Family B is placeable under a drop only, with minimum drops 5/15/25/40 mm and the new clearance copy (§2); (b) cut-out rule: 8 mm lip kept, nominal Ø = cut-out, ring = cut-out + 16 (§2) | §2, §6.1 |
| Q10 | Size chooser | **No SIZE picker in Keşfet (web card), the web product page and the mobile screen and card for spot families (surface and recessed); one card per family. The size is chosen in the editor: the editor's catalogue-sheet swatches stay, and the variant sheet after placement (owner, corrected rev 6)** | §6.2, slice S4 |
| Q11 | Later spot types | **Out of scope for this rev**, recorded as a follow-up list (§12): adjustable recessed, square recessed (needs rectangular ceiling holes), square surface, adjustable cylinder, track spot | §12 |

#### Open points for the owner (new in rev 5, each with a recommendation)
- **Q-a (Family B on plain ceilings).** Deep spots cannot be placed on a flat ceiling in the editor (they need a dropped area). Recommend keeping it: it matches site practice and the engine needs no new rule. Alternative: a larger void allowance (for example 0.15 m instead of 0.10, giving 0.13 available) would let all four sizes sit on a flat ceiling, at the cost of a physically unrealistic bare-slab install and a change to `verticalFit`'s cap for every eligible guest; if chosen, only the constant changes (`CEILING_EDGE_THICKNESS` term in `recessCeiling.ts:189`).
- **Q-b (naming of Family B).** Nominal = cut-out (Ø60/75/90/110, rings 76/91/106/126) as recommended, or nominal = ring (cut-outs 44/59/74/94, too small for GU10/MR16)? Recommend the cut-out convention.
- **Q-c (Family B default size). DECIDED rev 6: Ø75** (the smallest default that fits every legal drop, minimum 20 mm, so a card or page tap always places; the cylinder surface family keeps Ø90). Placement falls back to the largest fitting member, and refuses only when none fits (§2).

### 10.2 Architect checkpoints
A1 geometry holes vs shader discard (§5.1); A2 hole cap 64 and where the cap error shows; A3 `effectiveCeilingRecess` as the one read for `recessOf`/`pinnedHeight`/`verticalFit` (does any other reader of `fixtures[].recess` exist, e.g. export or AI proposals, `grep recess` found none beyond B10);
A4 shape x anchor coupling enforced in the engine, not the DB; A5 whether `pinFixedItems` on load must also re-pin spots whose product just gained depth for rooms saved with 54-B values (proposed: yes, it already runs on load); A8 (rev 5): `pickerScope` as an API field vs a client rule (closed in rev 6: API field derived once per family, §6.2); A9: Family B's drop-only behaviour via the existing `recess-clearance` guard plus the placement fallback and `dropOnly` copy (§2). A6 and A7 are closed in rev 4 (rails are `curtainRails` records tested as segments, §3; triangulation is three `ShapeUtils`/`ShapeGeometry` in a web adapter, §5.1).

### 10.3 Slices (each reviewable on its own)

| Slice | Content | Gate |
|---|---|---|
| **S1 engine + data + API** (M) | **Merged** (`6cdc8640`). CHECK migration, shape constants, `recessCeiling.ts`, validation, capability, picker-hide | inert without data |
| **S2 render + editor** (M) | **Merged** (`23a9baae`). Ceiling holes, drag freeze, editor rules | inert without data |
| **S2b engine/placement follow-up** (S-M) | `RECESS_CIRCLE_MIN_CUTOUT`, `depthCm`/`availableCm` in `recess-clearance` details, new `clearance`, `fallbackSize` and `dropOnly` copy TR/EN, **family placement fallback** in the store (largest fitting member, else refuse), **room-edit refusal when a drop shrinks/disappears under a placed recessed guest** (`roomChangeImpact.ts` + `ceilingCheck.ts`, one predicate), tests (§11) | before the asset wave is imported |
| **S3 asset + importer** (M-L) | **Rework list:** (1) the `rec` wave holds two families, nine records; (2) `OBJECT_FAMILY_ORDER` gains the two keys, `recessed-deep` for Family B, canary order A then B, check at `:629-634` relaxed to relative order; (3) `cavity_open` and the gen_light params rules re-checked for ring = cut-out + 16 and lens depth 60-100 mm (Family B); (4) nine lumen mirrors (A 0.7/1/1.4/2/3, B 0.4/0.6/0.8/1.2) in the manifest, web map and API equality test; (5) listing text with cut-out wording for Family B and the "asma tavan gerektirir" line; (6) **freeze only after the complete nine-asset set is final**. Plus `gen_light.py` kinds, `params-04g.json`, one ai-server run, `OBJECT_SIZE_TABLE` profiles, object-set `recess` field, `OBJECT_SET_PINS.rec`, worker apply, runner, scratch rehearsal, runbook wave | needs the owner's ai-server session; live canary only after the flag is on |
| **S4 catalogue picker scope** (S-M) | `pickerScope` API field derived once per family (`familyPickerScopeOf`, used by `cardFamilyOf` and `familyDetailOf`) + seed-slug test + api-client; hide on the **web product page, web card, mobile screen and card** (the editor catalogue sheet keeps its swatches); `sizeInEditor` / `needsDrop` copy; tests (§6.2). Shipped mobile builds ignore the field and keep their picker (accepted) | independent of recess; also changes the already-live surface spots on web |
| **Go-live step** (S, not code) | flag check, preflight, backup, canary (Family A Ø100 first, then Family B Ø75 under a 20 mm drop and refusal on a flat ceiling), owner smoke, legacy hide | owner's go per environment |

Rough effort for the remaining work: S2b ~0.5 day, S3 ~3-4 days of agent work plus a server session (nine assets, two families), S4 ~1-2 days, then the owner-gated deploy. Optional §7 default switch stays small.

## 11. Tests and acceptance

**Engine (`packages/scene-engine`)**
- Overlap with other ceiling items: a recessed Ø100 over a 16c2 default surface spot (BLOCK `recess-overlap`), over a PANEL and a LINEAR footprint (BLOCK), touching (pass), same circle on another plane (pass), legacy 54-B spot (BLOCK); a scene with no recessed guest gets no new issue.
- Region fixtures (§2, six cases) and the `ceilingRecessHostAt` vs `ceilingElevationAt` property test.
- `recess-clearance` synthetically (depth 0.2 on a flat ceiling), since no real product reaches it.
- `verticalFit` parity across `validation`, `roomChangeImpact` and `ceilingCheck` (§3).
- Capability: `requiredSceneCapabilities` with and without recessed ceiling ids; flag-mapping test.
- `ceilingHolePolygons`: outline and CW holes, clearance validation drops a guest touching an edge or another hole, 36 and 64 holes. Web adapter: zero holes equals `planeMesh` in area and bounds, hole count, normal `-Y`, uv `(x, z)`, 64-hole benchmark with the 16-segment fallback. Rail segment: overlap with a ceiling rail BLOCK, wall-mounted rail ignored, touching passes.
- Depth: flat ceiling 0.08 pass/fail at 0.0799/0.0801; under a drop of 0.05, 0.13 allowed, 0.131 refused; frame band; free of `fixtures[].recess`.
- Margin: circle near each wall of a rotated and an L-shaped room, near an area edge from inside and outside, across the frame's open edge (BLOCK `recess-margin`); exact 3 cm threshold with the ring radius.
- Overlap: touching passes, 1 mm overlap is one BLOCK, no duplicate warning; two planes (flat and drop) with nearby circles do not conflict.
- Cap: 64 pass, 65 `cutout-limit` marking all guests of that plane; candidate refusal before commit.
- Shape x anchor: CIRCLE on SURFACE and RECTANGLE on CEILING both `recess-shape`; category fallback never opts in CIRCLE.
- Pinning: `pinnedHeight` equals `localCeiling - height + depth`; load re-pin; `verticalFit` no false `VERTICAL_BOUNDARY` at depth 0.065 under a 0.03 drop.
- Gate off (as 09a2 S-01): `validateScene` output identical to today's for scenes with populated ceiling recess metadata. FLOOR/WALL items still ignore depth.
- Server/browser parity matrix (`productDimsOf`, `catalogFor`, store `dimsOf`): identical `(resolvedRecessDepth, recessEligible, reason)` and identical ceiling issues.

**API**
- Picker-hide: flag off, a product whose current asset has `recess_shape` is absent from list/search and refused for new placement via `editorBatch`, but still returned for an id in a saved design; flag on, present; a non-current asset never counts.
- Capability 409 for an undeclaring client when the scene holds a recessed ceiling guest.
- Migration on a restored copy: existing rows unchanged, CIRCLE accepted, positive depth without a shape refused, inverse refused while CIRCLE rows exist.
- Admin/vendor PATCH accepts CIRCLE only through the moderated path; DTO enum; OpenAPI regenerated and committed.
- Product list/detail/batch: flag off gives the inert triple; flag on gives depth and `recessEligible` for the new products; non-current asset never read.

**Web**
- Unit: hole assignment (no hole for a guest with a BLOCK; one per valid guest; per-plane; dragged guest excluded; geometry identity stable between pointer moves; rebuild on commit/cancel/undo); placement refusal with the `flagOff` notice; store selector memoisation; field hidden for eligible guests only; swap Ø80 to Ø100 re-pins; copy/move refusal notices (TR/EN).
- Playwright (desktop + mobile emulation, WebGL asserted first, API 3101 / web 5274 / `keyif_catalog_e2e` / Redis 6 only): place a recessed spot flat, in a dropped area, near the area edge (refused), two spots overlapping (refused); pixel probes: hole interior shows the can and lit lens, ring intact, no background colour through the hole, **including an oblique probe (camera about 60 degrees off the ceiling normal, near a room edge)** so a thin can edge cannot leak (negative control: the probes fail when the hole is removed or the can's top cap is deleted); stale-tab test: a tab without the capability gets 409 and refreshes; spot off removes light and glow; undo/redo, reload, ortho and walkthrough; ceiling fade keeps the hole aligned.
- Lighting: `Lights` tests with recessed ids: same 6-light budget and merge, `lumenScale` 0.7 / 1.0 / 1.4, estimate equals surface spot of the same lumen.
- Regression: legacy spot 54-B toolbar e2e, `defaultSpots` suites, 16c2 quota exemption, CV3 sink recess e2e, `surfaceGuestPicking`.

**Rev 6 gaps closed**
- Shrinking a drop under a placed Family B (elevation below the member's minimum, area moved off the spot, area deleted, frame narrowed): the room edit is refused with a notice listing the spots, and the server room-save gate agrees; no clamp, no silent move (parity of the shared predicate in `roomChangeImpact` and `ceilingCheck`).
- Placement fallback: Ø110 chosen under a 20 mm drop places Ø75 with the `fallbackSize` notice; a flat ceiling refuses every Family B member with the `dropOnly` copy; Family A is never refused for depth.
- A swap (variant sheet or `swapFamilyMember`) that does not fit: refused with the clearance notice, item unchanged, no undo entry.
- Moving a placed spot across a drop edge: refused inside `R + 3 cm` of the edge (`recess-margin`), allowed outside; both directions (flat to drop, drop to flat).
- An API response without `pickerScope`: web and mobile keep the picker (older API / shipped build).
- A search card whose matched member is not the default: card shows the family minimum, page and placement use the matched member.
- Family B oblique visual: camera about 60 degrees off the ceiling normal near an edge, the **can wall rendered from inside** (back faces visible, no background pixel through the hole, lens 60-100 mm up the can); the probe fails when the hole is removed or the can wall/top is deleted.
- Playwright: place Family B Ø75 under a 20 mm drop (placed, hole shown, pose `plane - height + depth`), place Family B on a flat ceiling (refused with the `dropOnly` copy), place Ø110 under 20 mm (falls back to Ø75 with notice).
- Synthetic test for the 50 mm floor: a product with cut-out 0.049 gives `cutout-size`, 0.050 passes (no real product reaches it).

**Catalogue and families (rev 5)**
- Engine: Family A depths 0.057-0.077 pass on a flat ceiling; Family B depths 0.085-0.120 refuse on a flat ceiling with `recess-clearance` and pass exactly at the minimum drops (5/15/25/40 mm, with a hair above and below); a cut-out below `RECESS_CIRCLE_MIN_CUTOUT` is `cutout-size`; the new copy renders `{{need}}`/`{{have}}`.
- Size swap in the editor within a family: Ø200 to Ø80 and back re-pins height, a Family B swap that would not fit shows the clearance notice and changes nothing (one undo step otherwise).
- Importer: nine records, two families, price/lumen tables above, pin `rec`, c1 pin and c1 record hashes unchanged, mirror test of `SPOT_LUMEN_BY_PRODUCT_ID` (nine more ids), generator `--check-params` for both kinds, `depth == height - flange`.
- Picker scope (§6.2): API (derivation helper, seed slug test), web, mobile and the Playwright path described there; `ALL` families unchanged; `CatalogSheet` swatches still place the tapped member.
- Visual: Family B can interior at oblique angles (lens deep in the can, no background through the hole) as the oblique probe of the main E2E.

**Importer**
- Manifest verify fixtures (both families): missing `recess`, depth >= height, wrong shape, mount not ceiling, `depth != height - flange`, open cavity; plan classes; scratch runner apply / NOOP / deactivate / rollback with a design-referenced product retained; `--kind object` wrapper tests.
- Generator `--check-params` (no `bpy`), receipts re-derived on the Mac with `shasum -a 256` (16c1 §3).

**Acceptance for the owner** (live canary, desktop and phone): the Ø100 recessed spot shows a ring, a dark reflector and a lit lens, sits flush in a flat ceiling and in a dropped area, is refused near an area edge and when overlapping, the cost sheet prices it "tahmini", turning it off darkens it, a saved design reloads identically, and the legacy spot is hidden only afterwards.

## 12. Out of scope and follow-up list
**Follow-up spot types (owner decision Q11, none in this rev; each needs its own spec):** (1) adjustable (tiltable) recessed spot, (2) square recessed spot (needs **rectangular ceiling holes**: a RECTANGLE ceiling shape in `ceilingHolePolygons` and in the engine's circle-only geometry, plus a ceiling rectangle overlap test), (3) square surface spot, (4) adjustable cylinder, (5) track spot (`ray-spot-armaturu` replacement, CV2-04 §7). Narrow-beam default for anti-glare spots rides with (1) or (4).

Not planned here:
Slot / washer / LED-profile ceiling recess (L3/L5, 16e5), elliptical masks for other hosts, per-item depth override, depth under beams (no beam type exists), wall recess for the ceiling guests, exported-model or offline-render holes
(shader or geometry holes live only in the web renderer), any paid model call, any live write without the owner's go.

## 13. Review log

| Rev | Date | Source | Change |
|---|---|---|---|
| 6 | 2026-11-07 | Rev 5 architect review plus coordinator decisions | Blocker: Family B default Ø75 (fits any legal drop), placement falls back to the largest fitting member with a notice, refuses with the `dropOnly` copy when none fits, page note "asma tavan gerektirir" (§2, §6.1, Q-c). `CatalogSheet` keeps size swatches; hide only on the web page, web card and mobile screen/card (§6.2, Q10, S4). `pickerScope` derived once per family by one helper used by `cardFamilyOf` and `familyDetailOf`, seed-slug test, stored-flag alternative noted and rejected. Price/placement semantics made exact (card "from", page = shown product, placement = that product, search hit = matched member). S3 rework list. Shipped mobile builds ignore `pickerScope` (accepted). Tests for drop shrink/removal, non-fitting swap, drop-edge move, API without `pickerScope`, non-default search hit, Family B oblique can-wall visual, Playwright under 20 mm and flat, 50 mm floor. |
| 5 | 2026-11-07 | Owner range decisions (Q8-Q11) | Two recessed families, nine products: Family A fixed round (5 sizes, cut-outs 64-184) and Family B deep anti-glare (4 sizes; nominal = cut-out, ring + 16; drop-only placement via the existing `recess-clearance` guard with minimum drops and new copy). Cut-out rule for small sizes, 50 mm floor. Spot families show no SIZE picker outside the editor: web/mobile call sites cited, `pickerScope` API field, slice S4. S1/S2 marked merged; slice plan, pins, prices, Blender params, tests and follow-up list updated; open points Q-a to Q-c. |
| 4 | 2026-11-07 | Re-review "revise, then ready" plus coordinator choices | Capability declared by the web build only when it ships the ceiling-recess code, optional `recessedCeilingItemIds` default empty (§4.1). A7 closed: three `ShapeUtils`/`ShapeGeometry` in a web adapter; scene-engine builder only produces outline + hole polygons and validates clearance; own bridging and `extrude.ts triangulate` options removed; 16-segment fallback if the 64-hole benchmark misses 20 ms, benchmark in acceptance (§5.1). A6 closed: rails are `scene.curtainRails` records (`index.ts:389-397,582`), segment overlap test, no placed-item branch (§3). |
| 3 | 2026-11-07 | Owner and orchestrator decisions | §10.1 became a decisions table. Q3 decided: Ø80, Ø100, Ø120 (three-member family; Ø120: ring H 72, flange 3, depth 0.069, Glow Ø88, cut-out Ø104, 1400 lm, 350 TRY, lumenScale 1.4). Every two-variant statement updated (§0, §2, §5.2, §6, §11). |
| 2 | 2026-11-07 | Architect review "revise first" plus coordinator decisions | Blocker 1: picker-hide while the flag is off, in S1/S2 (§9.1, B15, §8, §11). Blocker 2: `recess-overlap` against every other CEILING footprint from `p.corners` (§3, §11). Should-fix 3: `verticalFit` gets an explicit `recess` argument; callers `validation.ts:483`, `roomChangeImpact.ts:123,126`, `ceilingCheck.ts:128`; parity test (§3). 4: scene capability `recess-ceiling-v1` mapped to `RECESS_ENABLED` (§4.1). 5: holes frozen while dragging, perf budget, pure builder in scene-engine with the Shape XY to XZ and uv rules (§5.1). 6: exact region definition, overlapping and outside areas, six fixtures (§2). Nits: `recess-clearance` guard-only and tested synthetically; "slab" renamed void/plenum allowance; Q2 marked decided (D12); oblique pixel probe; importer fields to `record_sha256` and `OBJECT_SET_PINS.rec`; `defaultSpotProduct.ts` citation fixed to line 11. Q3 stays open, recommended Ø80 + Ø100. |
| 1 | 2026-11-07 | First draft | Baseline B1-B18, ceiling host, circle recess, SIZE family, flag rollout. |

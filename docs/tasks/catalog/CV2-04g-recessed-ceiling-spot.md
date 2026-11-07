# CV2-04g — Recessed ceiling spot ("gömme spot")

Status: SPEC rev 1 (2026-11-07), needs architect review before any code. Base `origin/main` 202a6d57 (the live code).
ClickUp z8tj1hrf0t. Plan source: `CV2-04-openings-and-legacy-products.md` §6; recess platform: `CV2-09-recessed-items.md` and 09a1/09a2/09b1/09b2;
product line: `CV2-16c1-spot-product.md`, `CV2-16c2-default-spots.md`; glow: `CV2-14-fixture-light-visibility.md`.
Size L: three implementation slices plus one go-live step (§10.3). No code, database, server or push in this document.

## 0. Summary

A recessed spot is a ceiling item whose body sinks into the ceiling, leaving a trim ring and a lit lens visible. Today the engine can
sink a ceiling spot into the slab by a user-typed amount (54-B) but cuts no hole, validates no margins or overlaps, and knows no
product-level depth. The CV2-09 recess platform is built and merged but only for SURFACE guests on object hosts, rectangular, max 4 holes,
behind `RECESS_ENABLED` (off in the repo). 04g adds the **room ceiling as a virtual recess host**, a **circle** shape, a **per-plane hole
cap large enough for a lit room**, two products (Ø80, Ø100) as a SIZE family, and the importer fields to ship them.

Decisions this spec takes (each is challengeable in the architect review, §10.2):
1. The hole is drawn by **ceiling geometry with holes**, not by the 09b2 shader discard (§5.1). It removes the 4-cutout cap and the material patching.
2. Depth for an eligible ceiling guest comes from the product (`recess_depth`); the per-item 54-B `recess` is ignored for it, so no saved-scene change.
3. No new scene field, no new IssueCode, one small additive migration (allow shape `CIRCLE`), no second feature flag (the product data is the gate).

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
| B15 | The "recessed spot hidden from the picker while the flag is off" rule of CV2-04 §6 is **not implemented**: no web or API code filters by `recessEligible`. | grep of `apps/web/src`, `apps/api/src`; flagged in §9 |
| B16 | Commit 6fdf23ff is docs-only: it adds row **D12** to `CV3-00-custom-furniture-plan.md`: the owner approved turning `RECESS_ENABLED` on **for CV3-06** (sink/hob recessed into the worktop) and the live deploy of `main` after PR #66, through `infra/deploy.sh` after a manual backup, run by the owner. It enables nothing by itself, does not mention ceiling spots, and says nothing about the live value. | `git show 6fdf23ff`; `docs/tasks/catalog/CV3-00-custom-furniture-plan.md:32` |
| B17 | The legacy "Gömme LED Spot" is a dev-seed ceiling SPOT (54-B toolbar test uses it by exact name). The owner stated on 2026-11-03 that live `spot` held 0 products; verify live before the hide step. | `apps/api/prisma/seed/generateFixtureModels.ts:213`; `CV2-16c1-spot-product.md` §1; e2e `lighting.spec.ts:116`, `placement-and-view.spec.ts:60,99` |
| B18 | Licensed sources were screened in CV2-16: NVIDIA SimReady "not in the set: downlights, track lights, troffers..."; Poly Haven has only `modern_ceiling_lamp_01`. | `CV2-16-catalogue-completion-plan.md:586-592` |

**Gap to a recessed ceiling spot.** (G1) no ceiling host and no ceiling depth budget; (G2) circle shape not admitted anywhere (DB, resolver, DTO, admin
UI); (G3) the shader hole supports 4 rectangles, a lit room needs dozens; (G4) no margin to ceiling-area edges and no ceiling pair overlap;
(G5) the importer cannot write recess fields; (G6) no recessed asset; (G7) no lumen entries for the new products; (G8) the picker-hide rule is
missing, so rollout order carries the safety (§9).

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

**Local plane and region.** `ceilingRecessHostAt(room, x, z)` returns `{ planeY, region }` using the same precedence as `ceilingElevationAt`
(`ceilingAreas.ts:150`): the first `ceilingAreas` rectangle containing the point, else the frame band, else flat. `region` is the polygon of
that plane.

**Usable depth.** `available(x, z) = (ceilingHeight - planeY) + CEILING_EDGE_THICKNESS - RECESS_CLEARANCE` = **0.08 m on a flat ceiling**,
`elevation + 0.08` under a drop (flat uses the modelled 10 cm slab, as 54-B does; a drop adds its plenum). Rule: `depth <= available`.
The Ø80/Ø100 products (depth 0.057 / 0.065) fit on a flat ceiling and under any drop.
Open owner question Q4 asks whether to drop the slab term under a drop (stricter, closer to site practice).

**Circle geometry.** Outer ring radius `R = min(width, depth) / 2` of the strict-current geometry; hole radius `r = R - RECESS_CIRCLE_LIP`
with `RECESS_CIRCLE_LIP = 0.008` (the flange must cover the cut by 8 mm; the CV2-16 plan seed lists downlight cut-outs 68–205 for Ø 85–225, i.e.
the same 8 mm lip). So Ø80 cuts Ø64 and Ø100 cuts Ø84. The constant lives once in `recessPlacement.ts` next to B8 and feeds engine, renderer and the
listing text.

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
| Two guests overlap | `recess-overlap` (BLOCK) | ring circles on the same plane intersect: `dist < R1 + R2 - RECESS_OVERLAP_EPSILON`; touching is allowed; one BLOCK per pair, no duplicate warning |
| Too many holes on one plane | `cutout-limit` (BLOCK) | `RECESS_CEILING_MAX_HOLES = 64` per plane (§5.1); host itemIds = all positive-depth guests of that plane |
| Opening / wall | existing | wall distance is the margin row; `OPENING_FRAME_COLLISION` (validation.ts:600-640) and `STRUCTURE_COLLISION` (:645-657) already apply to every anchor and stay unchanged |

Notes:
- **No `base-height` BLOCK for ceiling guests.** Height is pinned (load `pinFixedItems`, drag and add all call `pinnedHeight`), so a stored
  `y` mismatch is repaired, never a save-blocker. This avoids the "stale saved item blocks every PUT" class of 09a2 (`CV2-09a2-validation.md` "Stale saved sinks").
- Margin is measured from the **ring** outer radius (conservative, ring never touches a wall or a riser). The 16c2 default layout already keeps
  0.6 m from walls and `0.05 + 0.15` from area edges (`defaultSpots.ts` obstacles), so it always passes.
- `verticalFit` (`ceilingFit.ts:201-210`) caps the slab term at `min(0.1, fixtures[].recess)`. For an eligible guest it must use the effective
  depth and the cap `(ceilingHeight - localCeiling) + 0.1`, otherwise a depth taller than 0.1 under a drop would raise `VERTICAL_BOUNDARY`.
  Both reads go through one helper `effectiveCeilingRecess(scene, item, subject)` (§8).
- Saved scenes: a saved ordinary spot (depth 0) is untouched. If a product later gains depth (data change or flag on), `pinFixedItems` re-pins it
  on load; no saved-design BLOCK appears from depth alone. New BLOCKs only concern recessed guests and are visible on GET, as 09a2.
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
  (`resolvedRecessDepth > 0`), which already holds for ceiling guests once the resolver returns a depth. The two assets are small (<= 2k triangles).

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
| Cost | geometry rebuild when a spot moves (earcut with <= 64 holes, a few ms) | none per move, higher shader cost per fragment |
| Risk | the flat ceiling currently shares the floor geometry (`floorGeo`) and needs its own geometry; hole polygons must not touch edges (guaranteed by the margin rule) | the 4-hole cap contradicts a lit room |

Rules for A: only guests with **no BLOCK** of their own cut a hole (an invalid circle would break triangulation: the guest is drawn uncut and the
existing issue shows); the hole belongs to the plane containing the centre; the flat plane above a drop is never cut (the spot body stays visible in the plenum,
and from below the drop plane is what you see); the plane uv stays `(x, z)` so textures do not shift; double-sided and `receiveShadow` unchanged; geometry
disposed on change (`RoomShell.tsx` already disposes its geometries). If the architect prefers B, §5.1 becomes: add a circle flag to the descriptor
(`recessMaskContainsPoint` ellipse test, `RECESS_PROGRAM_KEY` v2), raise the ceiling cap via a data texture, install on `shell-ceiling`, dropped tops and frame tops only.

### 5.2 What is visible

Through the hole you see the product's cavity: the slab above is not drawn (B11), so the asset must be a **closed can**: an open-bottom shell whose
inner wall and top cap lie above the plane, radius >= `r + 4 mm`, so no ray through the hole reaches the background. The `Glow` lens disc sits inside the can
(about 8 mm above the plane for Ø80, 10 mm for Ø100), facing -Y, with a matte reflector cone between ring and lens. Seen from below: white ring, dark reflector, lit lens.
Ceiling hidden or faded above (`RoomShell.tsx:842`): the item fades with it, as every ceiling item does today (54-E).

### 5.3 Light and glow (CV2-14, 16c2)

- Light: unchanged. The SPOT profile puts the light point 2 cm below the model bottom (`lighting.ts:65-69`), which is below the plane because the face is at `plane - t`.
  The 6-light budget, merge rules (`lighting.ts` merge radius 1.5 m / 0.3 m) and `lumenScale` apply as for surface spots.
- Glow: the `Glow` mesh convention is unchanged (1/0 emissive, no map glow, no proxy, `fixtureEmission.ts:28`); `verify` keeps the existing Glow rule. The `on` state removes light and glow.
- Estimate: add the two product ids to `SPOT_LUMEN_BY_PRODUCT_ID` (`defaultSpotProduct.ts:46`) and the canonical `OBJECT_LUMEN_BY_ASSET` (`object-import.ts:188`); an API test already pins the
  mirror equality for surface spots and is extended. `lumenScale` and the low-light estimate then treat a recessed Ø100 (1000 lm) like the default spot.
- Shadows: the fixture mesh keeps casting only while lit. Holes do not change shadow casting (the ceiling is a receiver; the sealed-slab stand-in `ShadowCaster geometry={ceilingTopGeo}` stays).

## 6. Products and assets

**Licensed first.** B18: the screened licensed sets (NVIDIA SimReady CC-BY, Poly Haven CC0, ambientCG CC0) hold no downlight; the CV2-16 plan §16c rule
"compare a sourced model with a Blender model" therefore has nothing to compare. A bounded re-check (one search of the same indexes on the ai-server by the
main orchestrator window; no new source) precedes asset work; **if a licensed, gate-passing downlight appears it is compared at equal budget, otherwise Blender (CC0, generated)**.
Not blocking.

**Blender.** Add kind `spot_recessed` to `tools/catalog-cv216/blender/gen_light.py` (`KINDS`, line 34) with its own params block and `--check-params` rules; same
container, no sudo, bytes pinned by `freeze` on the Mac (16c1 §3). Built objects (Y-up, metres, origin bottom-centre, 32 segments, <= 2,000 triangles, factor-only PBR, matte white
ring base 0.92 / rough 0.5; `Glow` emissive `[1, 0.93, 0.82]` factor 1):
`spot-rec-80` Ø80 ring, H 60, flange t 3, depth 0.057, `Glow` Ø52; `spot-rec-100` Ø100 ring, H 68, t 3, depth 0.065, `Glow` Ø70. Both depths are below 0.08 and below the model height.
Generator self-checks (params, not pixels): can radius >= `r + 0.004`, top cap present, lens above the plane line, flange covers the cut by >= 8 mm.

**Family and sizes (as 16c1 §11).** Two ordinary SPOT products in one SIZE family `renoda-blender:spot-recessed` (anchor and default Ø100), one catalogue card with a size picker, each size priced "tahmini".
`swapFamilyMember` re-pins CEILING items with `pinnedHeight` (16c1 §11.2), so a size swap changes depth and height correctly (test, §11).
Naming: `Gömme Downlight LED Ø80` / `Ø100`; description states Ø, the cut-out ("montaj deliği Ø64 mm", derived from the constant) and says "gömme spot". The names must **not** contain the substring
"Gömme LED Spot" while the legacy dev product exists, because e2e finds it by name (`lighting.spec.ts:116-117`, `placement-and-view.spec.ts:60,99`). No brand token (`brand_name` rule).

**Pricing.** The 16c1 lumen rule `round50(100 + 700*(lumen-400)/2600)` within the `spot` band 100–800: Ø80 (700 lm) = 200, Ø100 (1000 lm) = 250 TRY, shown "Tahmini". No separate band. Q5 asks about a premium.
Internal photometry (not in listings): 700 lm and 1000 lm, 3000 K, as the surface slim Ø80/Ø100.

**Importer.** Reuse kind `object` (`BULK_OBJECT`, no new kind, no `rollback.ts` change) with additive set fields:
- Record gets optional `recess: {depth, shape: 'CIRCLE'}`; `verify` adds `recess_invalid` (depth in 0.005..1.5, `< bounds height`, shape CIRCLE, mount `ceiling`, fixture SPOT, `depth == height - flange` within 1 mm from generator params) and `cavity_open` (params flag).
- `apply` writes `assets_3d.recess_depth` and `recess_shape` (today only NULL), within the existing transaction; NOOP/CONFLICT logic unchanged (`record_sha256` covers the new fields, so the wave identity changes: new set `cv216-04g-spots`, `OBJECT_SET_PINS.rec`).
- Adding a size to an existing family is `family_drift` in the importer (16c1 §11.4), so the size list is decided before freeze (Q3).
- Files: `object-import.ts` (+ test), new frozen `data/object-set-cv216-04g.json`, `apps/worker/src/catalog-import/object.ts` (+ test), runner `apps/worker/test/run-catalog-object.cjs`, `infra/catalog-import.sh` wave line, runbook `CV2-05h-ops-runbook.md` §11.

**Hiding the legacy `gomme-led-spot` (T1) after go-live.** Only after: recessed products live, flag on in that environment, canary verified in a real editor session (§10.3), and the owner's go. Hide = the
importer `deactivate`/04f T1 path (status), never delete: saved designs keep the item, shown "unavailable" and still priced in the owner's own views (`CV2-16c2` §2.3). The e2e seed is untouched
(its tests keep using the legacy spot). If live `spot` holds 0 legacy products (B17) the step is a no-op and is recorded as such.

## 7. Default spots (CV2-16c2)

Out of scope for go-live; recorded as an **owner option** (Q6). Today the default is the surface slim Ø100 (`DEFAULT_SPOT_PRODUCT_ID`, `defaultSpotProduct.ts:14`), placed once for new rooms by `addDefaultSpots` at
`recess 0`, and exempt from the placement quota by product id. To let new rooms start recessed later:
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
| Manifest/worker | §6 importer | one set file, no schema migration beyond the CHECK |

No new env variable, no scene-format version, no new endpoint. The `recessPreflight.ts` script needs no change (it diffs gate-off/on `validateScene`; it will list new ceiling BLOCKs automatically).

## 9. The `RECESS_ENABLED` flag: what else it turns on, risk, and rollout order

Turning the flag on (B2) switches on, for every environment it is set in:
1. **Tezgah / lavabo / kitchen-module recess** (CV3-06 and the 09 sink flow): hosts in B7 accept recessed guests; any SURFACE product whose current asset has a positive `recess_depth` becomes a recessed guest.
   Risk: saved designs with an ordinary-top sink of a product that now resolves a depth return the `base-height` BLOCK on get/check/save until relevelled (`CV2-09a2-validation.md` "Stale saved sinks"). Mitigation: run `recessPreflight.ts` read-only first (enable-step checklist there).
2. **Stored recess metadata becomes live**: raw `recess_depth` may already be stored while the flag is off (accepted decision E2); the preflight lists assets that resolve to `recess-depth`.
3. **Phone model weight**: positive-depth guests keep the primary GLB on touch (`editor.api.ts:205-224`).
4. **Shader hole on hosts** (09b2): a per-instance material patch on every host with recessed children; performance is record-only (D7).
5. **04g (new)**: ceiling guests with depth resolve; with no ceiling product carrying depth this is inert. B15: nothing hides a recessed product while the flag is off; such a product placed with the flag off would hang full height like a surface spot (wrong look, no data damage). Hence the order below.
6. Stale open tab after the switch: the existing `base-height` BLOCK until reload (accepted D5).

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

### 10.1 Owner questions (each with a recommendation)

| # | Question | Recommendation |
|---|---|---|
| Q1 | Is a visible hole worth the work? Alternative "lite": same product with a ring + lens flush with the plane using today's 54-B depth, no hole, no new validation (can ship without any flag). | Full 04g. The cavity and reflector are what separates a gömme spot from a thin surface disc, and margins/overlap checks protect real layouts. Lite stays as a fallback if the schedule matters more. |
| Q2 | Turn the flag on for 04g alone, or only together with CV3-06? | Together with CV3-06 (D12 already approves it); 04g follows with its canary. |
| Q3 | Sizes: only Ø80 and Ø100, or add Ø120/Ø150 now? Adding a size later needs a new set and hits `family_drift`. | Ø80 + Ø100 + Ø120 now if a third is wanted at all; otherwise Ø80/Ø100 as asked. The CV2-16 seed lists downlights from Ø85, so Ø80 is slightly below it; Ø85 is an equal alternative. |
| Q4 | Usable depth under a dropped ceiling: slab (0.08) plus the drop, or only the drop's plenum? | Slab plus drop (simple, consistent with 54-B). Stricter plenum-only is a one-line change if the owner wants site realism. |
| Q5 | Price: the 16c1 lumen rule (200 / 250 TRY) or a premium over surface spots? | Same rule, "tahmini"; a premium is a catalogue note, not code. |
| Q6 | May new rooms later start with recessed default spots (16c2)? | Not at go-live. Revisit after a 7-day soak; the change is small (§7) and never touches existing designs. |
| Q7 | Hide the legacy "Gömme LED Spot" (T1) 7 days after the canary, never delete? | Yes; no-op if live has none. |

### 10.2 Architect checkpoints
A1 geometry holes vs shader discard (§5.1); A2 hole cap 64 and where the cap error shows; A3 `effectiveCeilingRecess` as the one read for `recessOf`/`pinnedHeight`/`verticalFit` (does any other reader of `fixtures[].recess` exist, e.g. export or AI proposals, `grep recess` found none beyond B10);
A4 shape x anchor coupling enforced in the engine, not the DB; A5 whether `pinFixedItems` on load must also re-pin spots whose product just gained depth for rooms saved with 54-B values (proposed: yes, it already runs on load).

### 10.3 Slices (each reviewable on its own)

| Slice | Content | Gate |
|---|---|---|
| **S1 engine + data + API** (M) | CHECK migration + inverse, shape constants/DTO/admin control, `recessCeiling.ts`, validation rules, `effectiveCeilingRecess` in `mountRules`/`ceilingFit`/`pinFixedItems`, parity tests | merges with the flag as is; inert without data |
| **S2 render + editor** (M) | ceiling hole geometry, closed-can fixtures, notices/i18n, picker/drag/copy refusal, hide 54-B field, Playwright with real WebGL | after S1; inert without data |
| **S3 asset + importer** (M) | `gen_light.py spot_recessed`, params, `freeze`, object-set fields, worker apply, runner, scratch rehearsal, lumen map entries, runbook wave | can start in parallel with S1/S2 once §2/§6 constants are fixed; needs the ai-server run by the owner |
| **Go-live step** (S, not code) | flag check, preflight, backup, canary, owner smoke, legacy hide | owner's go per environment |

Rough effort: three implementation slices of medium size (S1 ~2–3 days of agent work including reviews, S2 ~3, S3 ~2–3 plus a server session), then one owner-gated deploy. Optional S4 (§7 default switch) is small.

## 11. Tests and acceptance

**Engine (`packages/scene-engine`)**
- Depth: flat ceiling 0.08 pass/fail at 0.0799/0.0801; under a drop of 0.05, 0.13 allowed, 0.131 refused; frame band; free of `fixtures[].recess`.
- Margin: circle near each wall of a rotated and an L-shaped room, near an area edge from inside and outside, across the frame's open edge (BLOCK `recess-margin`); exact 3 cm threshold with the ring radius.
- Overlap: touching passes, 1 mm overlap is one BLOCK, no duplicate warning; two planes (flat and drop) with nearby circles do not conflict.
- Cap: 64 pass, 65 `cutout-limit` marking all guests of that plane; candidate refusal before commit.
- Shape x anchor: CIRCLE on SURFACE and RECTANGLE on CEILING both `recess-shape`; category fallback never opts in CIRCLE.
- Pinning: `pinnedHeight` equals `localCeiling - height + depth`; load re-pin; `verticalFit` no false `VERTICAL_BOUNDARY` at depth 0.065 under a 0.03 drop.
- Gate off (as 09a2 S-01): `validateScene` output identical to today's for scenes with populated ceiling recess metadata. FLOOR/WALL items still ignore depth.
- Server/browser parity matrix (`productDimsOf`, `catalogFor`, store `dimsOf`): identical `(resolvedRecessDepth, recessEligible, reason)` and identical ceiling issues.

**API**
- Migration on a restored copy: existing rows unchanged, CIRCLE accepted, positive depth without a shape refused, inverse refused while CIRCLE rows exist.
- Admin/vendor PATCH accepts CIRCLE only through the moderated path; DTO enum; OpenAPI regenerated and committed.
- Product list/detail/batch: flag off gives the inert triple; flag on gives depth and `recessEligible` for the new products; non-current asset never read.

**Web**
- Unit: hole builder (no hole for a guest with a BLOCK; one hole per valid guest; counts; per-plane assignment; uv preserved); store selector memoisation; field hidden for eligible guests only; swap Ø80 to Ø100 re-pins; copy/move refusal notices (TR/EN).
- Playwright (desktop + mobile emulation, WebGL asserted first, API 3101 / web 5274 / `keyif_catalog_e2e` / Redis 6 only): place a recessed spot flat, in a dropped area, near the area edge (refused), two spots overlapping (refused); pixel probes: hole interior shows the can and lit lens, ring intact, no background colour through the hole (negative control: probe fails when the hole is removed); spot off removes light and glow; undo/redo, reload, ortho and walkthrough; ceiling fade keeps the hole aligned.
- Lighting: `Lights` tests with recessed ids: same 6-light budget and merge, `lumenScale` 0.7 / 1.0, estimate equals surface spot of the same lumen.
- Regression: legacy spot 54-B toolbar e2e, `defaultSpots` suites, 16c2 quota exemption, CV3 sink recess e2e, `surfaceGuestPicking`.

**Importer**
- Manifest verify fixtures: missing `recess`, depth >= height, wrong shape, mount not ceiling, `depth != height - flange`, open cavity; plan classes; scratch runner apply / NOOP / deactivate / rollback with a design-referenced product retained; `--kind object` wrapper tests.
- Generator `--check-params` (no `bpy`), receipts re-derived on the Mac with `shasum -a 256` (16c1 §3).

**Acceptance for the owner** (live canary, desktop and phone): the Ø100 recessed spot shows a ring, a dark reflector and a lit lens, sits flush in a flat ceiling and in a dropped area, is refused near an area edge and when overlapping, the cost sheet prices it "tahmini", turning it off darkens it, a saved design reloads identically, and the legacy spot is hidden only afterwards.

## 12. Out of scope
Slot / washer / LED-profile ceiling recess (L3/L5, 16e5), elliptical masks for other hosts, per-item depth override, depth under beams (no beam type exists), wall recess for the ceiling guests, exported-model or offline-render holes
(shader or geometry holes live only in the web renderer), any paid model call, any live write without the owner's go.

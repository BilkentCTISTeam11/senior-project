# CV2-04 architect review (spec rev 1, 2026-10-28)

Reviewer: independent architect sub-agent. Scope: `docs/tasks/catalog/CV2-04-openings-and-legacy-products.md` (292 lines)
against branch `feature/catalog-v2-next` (including the uncommitted CV2-12 tree), the local `keyif_catalog` DB (read-only `psql`)
and the data files under `packages/catalog-manifest/data` and `docs/tasks/catalog/assets`. Nothing was changed except this file.

## Verdict: APPROVE WITH CHANGES

The product direction is right and cheap to reverse in the early parts: the room keeps the geometry, the design chooses the product,
curtains are linked items, all schema changes are additive, retirement is tiered. But four assumptions in the spec do not hold in the
code (no-scale invariant, "gate unchanged", the reproject pass, old-client stripping), and section 5/7 understate the importer work. These
must be corrected in the spec before 04a is dispatched. None needs a different architecture. 04a (schema-only, no writers) can start
once findings 1, 4, 5 and 6 are settled in the text.

Severity: HIGH = wrong or unsafe as written; MED = must be specified before the affected part starts; LOW = correction or hygiene.

## What was verified and holds

- 17 of 17 ABO models in `perde` are wall art (`abo-mapped.json`: all `pt: CURTAIN`, names "Wall Art / Print / Poster / Mural on Canvas",
  depth 0.013 to 0.07 m). The regex scan for curtain, drape, sheer, valance finds no hit in any category; the door, window and rod hits are
  cabinets, planters, pillows, garden items. Claim 1.2 and Q8 are correct on the data. 3 of the 17 are already `tablo` overrides
  (`category-overrides-r3.json`, B073P1RDKL, B075HXBCKQ, B075YLTF7Q), leaving 14 (05f spec line 60, 82).
- `OpeningFinishSchema`, `PlacedItemSchema` are plain `z.object` (not strict) (`packages/scene-schema/src/index.ts:186-199, 282-288`),
  so adding optional keys parses old documents unchanged. `SCHEMA_VERSION` is a literal 1 (`:16`). Room owns openings
  (`RoomOpeningSchema :64-77`), design owns `openings: OpeningFinish[]` (`:303`).
- `CURTAIN_NOT_ON_WINDOW` is a geometric WARNING only (`packages/scene-engine/src/validation.ts:466-486`), and the curtain is exempt only from the
  frame of the window it overlaps (`:496-520`). `CURTAIN_CATEGORIES = {perde}` (`:87`), `perde` is ceiling-hung (`mountRules.ts:27`).
- `catalogFor` filters `kind OBJECT`, `deletedAt null` only, no status (`apps/api/src/rooms/designs.service.ts:269-285`); `editorBatch` returns
  INACTIVE and deleted rows with `available:false` (`products.service.ts:309-336`, `:268`). So T1 "still resolves" is true.
- `fixture-sources.json` lists exactly the 5 doors and 3 windows with the declared sizes quoted in 1.3; `FIXTURE_KIND_CATEGORY` maps door and window, no
  curtain, rod, spot (`fixture-policy.ts:5-17`); r2/r3 selection exclude the 8 with reason `owner 2026-10-25: openings (CV2-04)`.
- The room geometry reads only `room.openings` and the editor adds doors and windows only through the draft flow (`editor.store.ts:2215-2300`).
- Legacy DB numbers: 45 ACTIVE across `lal-ev` 16, `mera-form` 24, `odak-nesne` 5; 4 bundle rows as bundle and 4 as member; 31 variants, 45
  images, 40 assets, 19 events, 1 inquiry, 1 model request, 0 favourites. Reproduced.

## Findings

### HIGH

**1. Non-uniform scaling breaks the "scale is always 1" invariant and the engine/dims parity (spec 2.1 line 98-102, 2.2 line 124-127, risks line 266).**
`PlacedItemSchema` documents "Scale is always 1 (FR-VND-07) ... dimensions come from the product record" (`index.ts:181-185`). Every collision,
footprint, `WALL_TOO_SHORT`, curtain-overlap and frame-exemption check uses `ProductDims.width` (`validation.ts:468-486, 496-520`). A curtain
scaled to `window.width + 0.5` in the renderer only is wider or narrower than what the validator and the server checked. The spec has no
definition of the effective size.
Fix: define one pure engine function `effectiveFit(opening|window, openingFit|curtainFit) -> {scaleX, scaleY, width, height}`, derived (never stored),
used by `validateScene`, `reprojectWallItems`, the renderer and the server. Collision and WALL_TOO_SHORT use `effective width` for bound curtains.
For doors and windows the transform affects only the render (collision volume stays `OPENING_FRAME_DEPTH` x opening). State this as a deliberate, bounded exception
to FR-VND-07 and add a parity test (editor store, server `validateScene`). Cap curtain width to the free span between neighbours (finding 9).

**2. "Admission is the 05b gate unchanged" (line 149) and section 5 are not true; the importer needs more work than listed.**
- `gate.ts:281` fails every record whose role is not `object` (`role_unsupported`); `kapi`, `pencere`, `perde`, `kornis` are role `opening` in
  `category-roles.json` (e.g. `kapi` at line 1219). Lifting this is a gate change, an `opening` block, a new reason set and tests, not "reuse".
- `category-roles.json` has `spot` with `renoda-fixture: null` ceiling origin rule (line 428): spots cannot be admitted until a ceiling origin is attested
  (this is the reason the island hood was excluded earlier, `fixture-policy.ts:36-37`). The raw sha of this file (`2eb2704c...6fd9`) is a 05f pin
  (`CV2-05f-bulk-abo-pipeline.md:60`), so editing it ripples into `BULK_REVIEWED_PINS`. Decide: add the rows in a separate additive role file for the delta, or re-pin both.
- `seed-import-defaults.json` has no leaf for `kapi`, `pencere`, `perde`, `kornis`: `seedProductDefaults` throws `defaults_category_missing`
  (`seed-import.ts:262`, `:494`), so no price can be produced. `spot` is `fixtureType: NONE` there, the spec wants SPOT (4.4). The file is embedded and pinned
  (`seed-data.ts`).
- `fixture-policy.ts` `validateFixtureSelection` with `requireObservedSet` hard-codes 36 rows, 8 openings, 26 selected (`:56-64`). New curtain, rod or spot
  records must not be appended to the pinned 36-row `fixture-sources.json` (sha `071f4d4d...` is a `sourceArtifact` of r3); use a new source file and a new converter
  path, and un-exclude the 8 by pointing at a separate set, not by editing the observed-set constants of 05a3.
- "Delta batch of kind `OPENING_PRODUCTS`" (line 212): `apply.ts:229` writes `kind: 'SEED'` and `rollback.ts:111, 249` accept only `kind === 'SEED'`. A new kind needs
  rollback, verify, report and smoke changes. The existing plan already classifies unchanged records as NOOP and new ones as CREATE, so the cheaper design is a
  superset selection with the same kind (tripwire counts updated), as r4 does for the bulk. Pick one and say so; do not claim "no new importer, no enum change"
  without the rollback edits.
- "Selection revision 5": revision 4 already exists as the bulk pair `selection-r4-bulk.json` + `selection-r4-families.json` (`selection-r4.ts`), which is not a
  `SelectionSchema.policy` revision. Two selections each extending r3 (bulk and openings) cannot both be the base of the next import. Define the ordering: openings
  delta applied before or after the 05f bulk, based on r3 or r4, and keep the artifacts independent of 05f's candidate pins.
Fix: rewrite section 5 as a concrete list: gate (role lift for generated fixtures only, opening block), role-file strategy, defaults leaves incl. price source, converter
for the new source file, batch kind decision, selection base, pins to regenerate. Split 04e into 04e1 (doors, windows: sizes known, no origin gap) and 04e2 (curtain,
rod, spot: needs texture provenance field, ceiling origin, glow gate).

**3. The follow pass does not exist where the spec puts it (spec 2.2 line 128-130, risks line 267, 04b/04c).**
`reprojectWallItems` returns the same scene when the polygon and ceiling are unchanged (`wallReproject.ts:159`), and it takes only product dims. A window move or resize
(draft confirm calls `setRoom(confirmedRoom)` with the same polygon, `editor.store.ts:2282-2295`) never reaches the curtain logic, and the existing link is purely geometric on
the OLD room (`:203-216`). Further gaps:
- The room is shared by several designs (`Room.designs`, `rooms.service.ts` `designCount`); `setRoom` fixes only the open design. Another design with a bound curtain keeps the
  old pose until opened, and `load` only runs `repairDetachedWallItems` (`editor.store.ts:1162`), which handles detachment, not binding. Add a load-time reconcile (not dirty, like 12b) and a
  server `OPENING_BINDING_STALE` WARNING; do not promise a server fan-out.
- Draft openings change id on confirm: the server keeps client ids only for openings already on the room, else `randomUUID()` (`rooms.service.ts:451-455`), and the editor remaps only
  `scene.openings` with `moveOpeningFinishId` (`editor.store.ts:343`, applied to past and future, `:2273-2274, 2297-2298`). `PlacedItem.openingId` and `OpeningFinish.productId`
  bindings created on a draft window would be orphaned. The remap must cover items, finishes, history stacks and the cancel path.
- Wall resolution for a bound item must come from the opening id in the NEW room (also when the wall count changes), not from `nearestMountWall`.
Fix: make the bound-follow a separate pure function `reconcileOpeningBindings(room, scene, dims)` called from `setRoom`, `load` and after confirm, ordered before the 12b proportional pass, with
a unit matrix (window move, resize, delete, wall count change, draft confirm, undo). 04b depends on 12b being merged, not only 04c.

**4. Old-client safety is asserted, not handled (spec 2.1 line 90, 2.3 line 140, section 7 line 255-256).**
Zod object parsing strips unknown keys. Both the server (`SceneDocumentSchema.parse(design.scene)` on read `designs.service.ts:107, 181, 231, 357`, and on save `:164`) and any
stale browser bundle will silently drop `OpeningFinish.productId` and `PlacedItem.openingId` on the next autosave. Also a rolled-back API deploy would erase the fields on the
next save. The mobile app is not at risk (the editor is the server-served WebView, `apps/mobile/src/app/editor/[designId].tsx`; native code only touches rooms), so the exposure is stale tabs
and rollback, but it is real data loss for bindings.
Fix (cheap): add an optional top-level scene marker (for example `features: ['openingProducts']`) that the writer sets whenever a binding exists; the server `save` compares with the
stored scene and rejects (409 `CLIENT_OUTDATED`) a save that lacks the marker when the stored scene has it. Deploy order: API first, then web; no rollback of the API once any binding is stored
(or keep a read-compat release). Add a schema round-trip test for old documents (the spec has it) and for stripping detection. Mention it under Risks.

**5. Opening products must never become ordinary placed items, and the discriminator is not in the DB (3.3 line 176-180, 7 line 259).**
- `placementMode: OPENING` does not exist; placement is `allowedAnchors` (enum FLOOR, WALL, CEILING, SURFACE, `schema.prisma:531`), set per category (`CategoryPlacementRule :449`). A per-product switch "by
  presence of `openingFit`" is the per-product override that CV2-12 defers to 12d. Section 2.3 lists no such change.
- The role `opening` lives only in the manifest JSON, not in the database, so "product must be ACTIVE OBJECT of role `opening`" cannot be checked at save time. Use the profile row (finding 6) as the
  discriminator.
- A stale tab, a cached catalogue card or the mobile deep link (`product/[slug]/place.tsx`, `?place=`) can still try to place a new door as a WALL item. Server rule: any `PlacedItem.productId` with an opening
  profile is `OPENING_PRODUCT_AS_ITEM` (BLOCK for new references, compat baseline for stored ones, as C1).
Fix: replace 3.3 with: new products have no free-placement anchor; `ProductDims`/editor batch carry `openingProfile`; the picker and the place flow route on it; the server enforces it.

### MEDIUM

**6. Storage shape: prefer a 1:1 profile table over `Product.openingFit Json?` (2.3 line 141).**
The repo already has the precedent for kind-specific data: `ProductSurfaceProfile` (own table, deferred constraint triggers, content-version touch, `schema.prisma:649`). A nullable JSON on the hot
`products` table loses numeric CHECKs (positive sizes, tolerance 0.02..0.15), indexed filtering by `openingType`, and the "OBJECT only" guarantee, and it mixes `curtainFit` into a discriminated
blob. Use `product_opening_profiles(product_id PK, kind DOOR|WINDOW|CURTAIN|ROD, clear_width, clear_height, sill_height, tolerance, swings[], depth_min_z, depth_max_z, overhang..., )` with CHECKs and a content touch. The list filter `openingType=CURTAIN` then
becomes a column, and the public product list can exclude these kinds from "place" affordances cleanly. Also cap array and JSON sizes on scene fields (finishes at most the room's opening count).

**7. The fit rule needs numbers that match real data (2.1 line 98-103, 4.1, 4.2).**
- "tolerance 0.08 of each side" mixes ratio and metres (risk table says 8 percent). Fix the definition as a ratio of clear size, per axis, and cap absolute error too.
- Editor default window is 1.2 x 1.2, sill 0.9 (`openings.ts:31`); the only 1200 window product is 1.2 x 1.3: height off by 8.3 percent of the opening, so the default path is MISFIT out of the box. Doors fit
  (0.9 x 2.1). Scan-derived rooms will produce arbitrary sizes, so MISFIT will be common with 3 widths. Provide the size set from the real distribution (heights 1.2, 1.3, 1.4, 1.5; widths 0.6 to 2.0 in 0.3 steps) or
  accept that the main path is "resize opening" and design that flow (below).
- "Resize opening to this size" edits the shared room document: it changes every other design on that room and can invalidate their bound curtains. Make it explicit in the confirm text, or limit the action to rooms with
  `designCount === 1`.
- The doors in `fixture-sources.json` carry only `{finish, style}` params; `width_mm`/`height_mm` exist for windows only (verified). Deriving the clear size from the "900x2100" name suffix is fragile; require A to emit
  explicit `clearWidth/clearHeight` (and sill height) in the generator output, hash-pinned.
- Declared sizes: door 0.9 clear -> 1.04 outer (casing 0.07 per side), window 0.6 -> 0.70 and 1.2 -> 1.3 (0.05 per side) with equal height. The gate rule "clear within declared outer minus frame" is satisfiable only as `clear <= outer`;
  say what a window frame does vertically (inside the hole).
- Depth: the declared depths are 0.13 (door) and 0.25 (window), the engine frame is `OPENING_FRAME_DEPTH = 0.06` plus sill reach 0.12 (`geometry.ts:206-212`) and the wall slab is 0.1 (`extrude.ts`). The line "depth beyond OPENING_FRAME_DEPTH must be inside
  the existing collision volume (importer gate)" cannot be satisfied by a single `depth` number. Pin the z origin (the polygon edge, inside face, as `OpeningMesh` does) and gate the signed extents `[zMin, zMax]` against `[-WALL_THICKNESS, max(OPENING_FRAME_DEPTH, WINDOW_SILL_INWARD_REACH)]`; require A to attest the origin (receipt), since the generic bbox bottom-centre origin check does not cover "centre of the clear opening in the wall plane".

**8. Validation codes: do not BLOCK on type mismatch for stored finishes (2.1 line 109-112).**
A room can change after a design is saved, and the server evaluates the whole scene on every save (`designs.service.ts:331-339`). A stored finish that later mismatches would stop all saves. Apply the C1 baseline idea: BLOCK only a
new assignment (diff against `stored`), WARNING for kept ones; fall back to the procedural look. `OPENING_PRODUCT_UNAVAILABLE` needs an `available` flag in the catalogue snapshot, which `catalogFor` does not carry (it has no status field).
Balcony door (Q6): the opening type is a room fact; let the product declare `openingType: DOOR` with category `pencere`/`kapi` irrelevant to the check. Q6 then disappears from the owner list.

**9. Curtain geometry rules conflict with each other and with collisions (2.2 line 119-134).**
- Curtain is ceiling-hung (top at the ceiling line) while the rail is placed 0.15 m above the window head: with a 2.6 m ceiling and 2.1 m head the rail floats 35 cm below the curtain top. Decide: rail at the ceiling line (consistent with `mountRules.ts`), or curtain
  hangs from the rail; the spec must pick one and the validation must treat the pair.
- Width `window.width + 2 x 0.25` can overlap a neighbouring door frame or run past the wall end: a BLOCK on save through the frame collision (only the owning window is exempt). Clamp to the free span between neighbours and the wall ends.
- "Nearest size member of the curtain family" requires 05v-2/5/6 (product swap with price change) which are not delivered; the schema has only 05v-1 (`product_families`). Automatic product swap on a room edit also silently changes price and variant.
  Remove it from stage 1: stay within `[minWidth, maxWidth]` and warn (`CURTAIN_WIDTH_MISMATCH`) when outside.
- Define the lifecycle: dragging a bound curtain off its window (unbind or constrain), duplicate, replace-product (keep `openingId`), `setItemAnchor` (drop), undo of bind, window type change, deleted opening.
- CV2-12 12b maps the curtain proportionally inside the window; the binding rule centres it. State that the binding supersedes it and that the unbound path stays as implemented (it is uncommitted; align with its owner).

**10. Cost, quota and analytics: spec covers only one line (2.1 line 113).**
- `catalogFor` collects product ids from `scene.items` only (`designs.service.ts:275`); the opening products must be added, together with the editor's `editorBatch` id list.
- `CostLine` is item-keyed (`cost.ts`, `CostSheet.tsx:61 key={l.itemId}`); add `openingId` and a line kind; the message snapshot already drops `itemId` (`messaging.service.ts:20`).
- The placement quota counts `scene.items.length` (`designs.service.ts:179`), `Design.itemCount` (`:201`) and the PLACE event / `place_count` diff use items (`:193-210`). State: opening products are outside the item quota (bounded by room openings) and
  still emit a PLACE event on first assignment, or say they do not.
- Price: no leaf default for the four categories (finding 2). Name the source for prices and the vendor (`renoda-studyo` today routes to a platform vendor); legacy `mera-form` lines move to another vendor on T2, so inquiry totals change.

**11. Renderer integration is under-specified (2.3 line 144, 7 line 249).**
`OpeningMesh` parts are transparent materials with `userData.base` so the wall-fade loop in `RoomShell` treats openings like the wall (`OpeningMesh.tsx:12-17`; `OpeningTransition`/`FadingOpening`). A GLB branch must clone materials, set the same
`userData.base`, keep raycast behaviour for `DraggableOpening`, handle load and error fallback to the procedural look, shadows and disposal. Origin conversion: `OpeningMesh` is centred vertically on the opening, the product origin is bottom-centre. Also `setOpeningFinish`
merges patches (`editor.store.ts:1952-1964`); define a "clear product" action and how the existing style and colour pickers (`StyleSheets.tsx:692, 709`) behave when `productId` is set. Add these to the 04c tests (wall fade, selection, fallback).

**12. Retirement: contract does not exist yet, and two consumers will break (section 6, 04f).**
- `legacy-replacement-v1.json` is referenced but absent in the repo, and 05L is a section in the 05b plan (`CV2-05b-seed-import-plan.md:482-506`), not a spec. 04f cannot "reuse" it. Either write 05L first and make 04f an instance, or make
  section 6 normative here and have 05L import it (tiers T0 to T3 are good; put them in one place).
- `apps/web/e2e/curtain.spec.ts:52` fetches `/api/v1/products/blackout-perde`, and CI runs `pnpm seed` (`.github/workflows/ci.yml:169`). T1 (INACTIVE) makes the public detail 404 (`products.service.ts:350` requires ACTIVE) and T3 plus a seed guard breaks CI. Move e2e fixtures to replacement
  products before T1; list `generateBuildingElementModels.ts`, `generateFixtureModels.ts` in the guard work.
- T2 rewrites user designs: bump `version`, respect `baseVersion` conflicts, include deleted designs or state why not, and keep inquiry snapshots untouched (they are captured JSON).
- T2 converting a legacy WALL item to a finish needs the same overlap test as the validator and a deterministic choice among several overlapping openings; unmatched items are reported (good).

**13. Blender pipeline: licences and provenance gaps (3, 3.2).**
- Blender, `bpy` and the generator scripts are GPL tooling; the exported GLBs and renders are not derivative and nothing GPL is shipped in the app, which satisfies the AGENTS rule. Record the tool version and container digest in provenance; keep the scripts out of the web bundle.
- The gate requires a single model licence `CC0-1.0` and a generator for `renoda-fixture` (`gate.ts:361-367`); there is no field for third-party inputs. Fabric textures (ambientCG, Poly Haven) and HDRIs for studio renders are CC0 but must be recorded per input (URL, sha256, licence
  page capture). Add `inputs[]` to provenance (schema change) or the curtain batch cannot show per-texture licences, as the spec promises (line 156, 217).
- The ai-server container should stay network-less; textures are fetched on the dev machine, hash-pinned and copied through the owner's pane (the same rule as 05a). Say so.
- Photos: the gate already accepts `studio_render` and `room_render` as CC0 images (`gate.ts:478-486`), so the line "at least 2 genuine photos" is misleading for generated products; say "renders" and keep the owner photo review as the quality gate (the DRAFT-until-approved step is good).
- Triangle and texture budgets: pleated cloth and 4K fabric maps will hit `DEFAULT_ASSET_BUDGET` and the mobile derivation; add a budget line to 04d.

**14. Q8 (reclassify 14 `perde` to `tablo`) is correct but touches 05f pins.**
The 14 are in the pinned candidate list and quarantined as `role_unsupported` (`a09-adapter.ts:94`; 05f spec line 82, 105). Do not edit pinned inputs. Use a revision of `category-overrides` (as 05a5 did for 3) or handle them in a later small delta,
and note they then enter the `tablo` front-screen sample. The doc should also say what happens if 05f has already run when the decision arrives.

### LOW

**15. Spec inventory corrections (section 1.1 line 26).**
"13 design rows mention one (5 live designs)": the local DB has 69 designs, 64 deleted; all 13 mentioning rows are soft-deleted and 0 are live (5 is the total of live designs). The legacy vendors have 46 product rows (one deleted `lal-ev` product). The local
DB is e2e-polluted, so T0 on the live DB (owner go) is the only meaningful number. Reword.

**16. Part order and dependencies (section 7 line 244-257).**
- 04a does not depend on 04-0; 04d does depend on a frozen contract (clear size, z extents, origin, swing, glow, tint material names, texture provenance) from the spec, so add a step 04-0b "asset contract freeze" with A before 04d starts; "none (parallel)" is wrong.
- 04b depends on 12b merged (it edits `wallReproject.ts`, which is still uncommitted), not just 04c; the tree also has uncommitted edits in `PlacedItemMesh.tsx`, `Viewport.tsx`, `EditorPage.tsx`, `StyleSheets.tsx` that 04c will touch.
- 04e needs the gate and role-file work of finding 2; spots additionally need CV2-14 glow and the ceiling origin; curtains need the stage-1 width rules (finding 9).
- 04f depends on the 05L contract and the e2e fixture move; T2 depends on 04b (conversion to finish).
- Suggested order: 04-0, 04-0b, 04a, 04b (after 12b), 04e1 gate/importer in parallel with 04d assets, 04c, 04e2, 04f (T1 per group, then T2, T3 separately).

**17. Minor.**
- `roller-blind` is excluded in r3 with no reason string (`selection-r3.json` policy.excluded); the spec keeps `opening_cv2_04` for `stor`, make the two consistent.
- Q9 counts: doors 5 styles x 3 sizes = 15 products is above what the photo gate and owner review can absorb in a first wave; consider 5 doors at 900 plus 2 widths of the best style.
- Add to the security notes: `productId` references to DRAFT or foreign-vendor products are accepted by `catalogFor` today for items; for new references use the same viewability test as the catalogue (`ACTIVE`, not taken down, vendor APPROVED).

## Answers to the review focus

- Schema additivity: yes for parsing; not safe against stale writers (finding 4). Fix with a scene marker and a server guard.
- Fit rule: sound idea, wrong numbers and no effective-size definition (findings 1, 7).
- Cost and quota: one line is not enough (finding 10).
- Curtain follow vs 12b: mismatch in trigger and data (findings 3, 9).
- Importer delta, pins, provenance: not "no new importer" (finding 2, 13).
- Retirement tiers: good structure; contract file missing, e2e/CI dependency, T2 conversion details (finding 12). Existing designs, bundles (4+4), variants (31), inquiry (1), model request (1) are all handled by T1 (INACTIVE keeps resolving) and not deleted before T3.
- Blender and licences: acceptable with the provenance field and offline texture rule (finding 13).
- Part order: needs 04-0b, 04b after 12b, and the 04e split (finding 16).

# GENEL-28: Hidden LED on furniture and between ceiling steps

ClickUp: z8tj1hbrud (step, gap, step), z8tj1hu16u (built-in lighting), z8tj1hreu0 (LED strip along walls and steps; partly).
Status: reviewed by an architect agent on 26 December 2026; the changes are in this text. Part B (between two ceiling steps) is in this PR, branch
`feat/genel-kademe-led`, from `main` 15d037952, approved by Ulaş on 26 December 2026. Part A (light on an item) comes later in a PR of its own.

## Goal

Ulaş, 26 December 2026: the hidden LED may also sit in the gap between two ceiling steps, and it must be possible to put a hidden LED on
products: wardrobes, a TV unit, behind a wall-mounted TV unit, and the many similar places.

## What exists

The LED look, the "Gizli LED" switch, the price per metre and the Render/bake emitters are shared (CV3-10, CV3-11): `three/ledLook.ts`,
`lighting.builtInLedOn`, `LED_STRIP_PER_M_KURUS`, `LED_STRIP`. Hosts today: cells of made-to-measure storage (`interior.led`), wall panels, wall
recesses, `LIGHT_LINE` (cove, shadow gap, slot, washer), `STAIR_LIGHT`. A catalogue product, a kitchen module and the OUTSIDE of a storage unit
cannot have one. A cove LED needs a lip as the last entry of the frame profile (`frameSlabOf`), so it can never sit between two steps.

## Part A: light on an item

**Data.** A new design zone kind `ITEM_LIGHT { id, kind, itemId, edges: ('BACK' | 'UNDER' | 'TOP')[] }`, one per item (`ITEM_LIGHT_DUPLICATE`).

- Not a field of `PlacedItem`: its schema strips unknown keys, so an older client would open the design as editable and lose its edits to a 409.
  Not a new host of `LIGHT_LINE`: a known kind with an unknown host does not parse. An unknown KIND is kept verbatim. No database migration.
- An older web build opens such a design read-only and loses nothing; an older API answers 409 `design-zones-future`.
- Capability `item-lights-v1`, flag `ITEM_LIGHTS_ENABLED` (default false), wired like `light-lines-v1`. An unchanged stored zone stays saveable when
  the flag is off. `DESIGN_LIMITS.itemLights` = 40, 0 vertices.
- `builtInLedOn` needs `WALL_TREATMENTS_ENABLED` today (`scene-engine/src/designZones.ts:1211`): accept it when any hidden-LED flag is on, or
  switching the LED off with only the new flag on makes the save fail.

**The zone follows its item.**
- One place removes orphans: `pruneItemLights` beside `pruneCurtainLayers` in the store's `commit`. Removal only, not behind the flag, the same array when
  nothing changed, the key dropped when empty. Also in `filterSceneItems` (a public share leaves out unpublished items).
- `withDuplicate` copies the zone with the new item id, only while the flag is on (otherwise the copy is new content and every save is 422).
- Replace keeps the item id, so it keeps the zone; an edge that no longer fits is kept and dark. Nothing is dropped, no message.
- A swap that gives the item a new id (match pick, newly planned kitchen or storage modules, added sofa modules) loses the light. Accepted in v1.

**Resolver.** `resolveItemLights(scene, room, dims, layout)` in a new pure file `itemLights.ts`, used by mesh, price, panel and `validateScene` (after
`deriveRuns`). Not in `resolveDesign`: `effectiveRoom` is memoised without items. An edge that does not fit is always a WARNING, never a BLOCK, or
dragging an item off the wall would stop saving. Reuse: `itemDims`, `placedItemRotationY`, `footprintOf`, `footprintCorners`, `backFaceMidpoint`,
`itemWallSegment`, `nearestMountWall`, `wallProjection`, `structureFaces`, `localCeilingOver`, `floorElevationAt`, `levelOfFootprint`. New: "which item top is
under this one".

| Edge | Typical use | Light on | Offered when |
|---|---|---|---|
| `BACK` "Arkasına" | TV unit, wall TV unit, headboard, mirror, picture, bookcase | the wall around the outline, free sides only | the back is parallel to a wall, gap at most 15 cm |
| `UNDER` "Altına" | wall cabinet over a worktop, floating TV unit, bathroom cabinet, shelf, bed on legs | what is below when it is within 0.9 m; the wall behind | a wall item: at least 5 cm free below. A floor item: its height map shows at least 5 cm free under the front row; no map = not offered |
| `TOP` "Üstüne" | wardrobe, wall cabinet, bookcase | the ceiling up to 0.6 m above, else the wall behind | at least 5 cm of air above |

- Strip 8 x 16 mm as everywhere. Items stand 0.5 mm from the wall, so a strip inside the outline is inside the model and lights nothing in Render:
  the emitter is a face 16 mm wide, hidden in the live view, just OUTSIDE the box: at the back edge facing away from the item, under it facing down, on it
  facing up.
- Odd shapes: `BACK` is refused when an outer column of the height map misses the box by more than 5 cm (round mirror, curved sofa); no map = box.
- Not offered: carpets, curtains, bedding, lamps, coverings, items on a carrier (`SURFACE`) and scanned boxes.
- Strips on one line within 2 mm of each other are joined in the mesh step, so kitchen modules show no seam. No other knowledge of runs in v1.

**Drawing.** Two mesh sets, strip and wash each (4 draw calls while dragging, 2 at rest): items at rest, built once, and items being moved, rebuilt per move
(their pose differs from `dragStartScene`). Mounted last with a constant mesh count (the bake numbers shell meshes in scene order); the moving set is tagged
`exclude`. Follows `itemFadeAlpha` / `runFade`, reads `aiPreview ?? scene`, hidden while inspecting an item.

**Look, switch, price.** Same strip, wash and colour (3000 K), the same "Gizli LED" switch, no real-time light. Metres of the edges that fit x
`LED_STRIP_PER_M_KURUS` in "Gizli aydınlatma (tahmini)", also when switched off.

**Screen.** In the panel of the selected item a section "Gizli LED": a switch per edge, metres and estimated price; an edge that does not fit is disabled with
the reason. The lights sheet counts them and jumps to the item. Desktop and 390 px, 44 px targets, tr and en. One undo step per switch. To check first:
whether kitchen and storage modules share that panel.

## Part B: light between two ceiling steps

- `LIGHT_LINE` COVE gets an optional `gap: 1`: the first gap counted from the wall; absent = the lip, as today. A number of the place and not the entry's index,
  because a new entry in the profile would move the light unnoticed. Older clients keep the field and draw the light at the lip or report
  `LIGHT_COVE_NEEDS_LIP`; one that switches the cove off removes both lines.
- **A gap**: neighbouring entries i..j of equal drop, all with `run > 0` and no `thickness`, total run at least 3 cm, and all of: `i >= 2`,
  `steps[i-1].run == 0`, `steps[i].drop == steps[i-1].drop`, `steps[i-2].drop - steps[i].drop >= 0.03`; `steps[j+1].run == 0`,
  `steps[j+1].drop - steps[j].drop >= 0.03`. A slope beside it does not count: it has no face to hide the strip.
- One gap per frame: a profile has at most 8 entries, two gaps need 9. A lip beside one gap fits. The gap's ceiling lies at least 1 cm under the main ceiling
  (`FLAT_AT_CEILING`); the validator stays as it is and the text says so.
- The strip lies at the INNER side, behind the wall-facing face of the next step: `d = [cum_j - 0.016, cum_j]`, top at ceiling height minus drop, metres =
  perimeter of `rings[j]`. What is seen lit is the outer riser and the gap's ceiling, so the wash descriptor gets a height and a riser part
  (`coveWash` in `three/lightLineMeshes.ts` assumes the main ceiling).
- Refusals reuse `LIGHT_COVE_NEEDS_LIP`; `details.context` picks the words: `gap` (no such gap in the steps) or `fit` (the steps do not fit the room, for
  the lip too). A stored line is compared with the saved one regardless of key order, so a place that goes away later is a WARNING, never a blocker.
- One line per (frame, gap) instead of one per frame; `setCove` and `CoveCard` must look at `gap` too.
- Screen: "Kartonpiyer LED" lists "Son dudak" and "Basamak arası"; without a place the text says which steps make one.
- It has no flag of its own: it appears wherever `LIGHT_LINES_ENABLED` is on (default off).

## Files

Part B: `scene-schema/src/index.ts`, `scene-engine/src/lightLines.ts`, `designZones.ts`, `planCeiling*.ts` (tests), web `lightLines/`,
`three/lightLineMeshes.ts`, locales.
Part A: also `designZones.ts` and `capabilities.ts` of the schema, engine `itemLights.ts`, `cost.ts`, `validation.ts`, `sceneFilter.ts`, `planCeilingConflicts.ts`,
`planUnfoldingLeftOut.ts`, `wallUnfolding.ts`; API `env.schema.ts`, `designs.service.ts`, `sharing.service.ts`, feature list; api-client (generated); web
`three/ItemLights.tsx`, `Viewport.tsx`, `wallPerf.ts`, `editor.store.ts`, `editor.api.ts`, `EditorPage.tsx`, `defaultSpotsUi.tsx`, `wallTool/WallEstimate.tsx`, `issues.ts`,
the item panel; `.env.example`, `infra/.env.production.example`.
Lists that must learn the new kind: the pinned capability and flag tests, `UNFOLDING_ZONES`, `UNFOLDING_CONFLICTS`, `ZONES_NOT_DRAWN`, `SCENE_FEATURE_CHECKS`, the share
`refusals` table, and the source guards of scene-engine (`itemDims`, `itemWalls`, `guestBase`). Run every package's tests, not only the app's.

## Acceptance

1. A TV unit at a wall, "Arkasına": the wall around it glows by night, the strip is not seen from eye height or above the unit. The same in Render.
2. A wall-mounted TV unit: `BACK` and `UNDER` together; a wall cabinet lights the worktop under it.
3. A wardrobe with `TOP` under a 2.7 m ceiling and under a lowered ceiling.
4. Drag, turn, resize, undo, redo, delete, copy, replace, save, reload, share link, presentation: the light follows its item or goes with it. An item pulled off
   the wall can be saved, and lights again when it is pushed back.
5. A profile "step, gap, step": the gap glows, the step hides the strip; lit together with the lip.
6. A build without part A opens the design read-only and loses nothing. A build without part B edits and saves it, and `gap` is still there.
7. Switch off: dark, price unchanged, save works with only the new flag on. Flag off: everything as before, a duplicate can be saved.
8. 20 lit items: at most 4 draw calls (`__wallPerf`).
9. Unit, API e2e, typecheck, lint, all packages' tests; browser at 1280 and 390 px with pictures by day and by night.

## Not in this task

Colour, dimming, real light from a strip, LED tape as a product of free length (z8tj1hreu0, z8tj1hpgxy), light inside catalogue cabinets (not modelled), plinth light
of closed cabinets, two gaps in one frame. For later: skirting, curtain pelmet, kitchen island and worktop edge, stair railing.

## Conflicts and order

Two PRs. Part B first: it meets the open PRs only in the locale files. Part A after #328, #337, #343 and #350 (`editor.store.ts`, `validation.ts`, `WallEstimate.tsx`,
`editor.api.ts`, `issues.ts`, openapi).

## Decisions taken without asking (Ulaş may overrule)

One price per metre as for the other hidden LEDs, marked "tahmini"; warm white only; off by default until Ulaş has seen it.

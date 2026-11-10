# CV2-16g1b-1a-ii validation record

Part G1b-1a-ii (engine) of `CV2-16g1b-sliding-doors.md` (rev 2, section 9 overrides sections 1-8, section 11 owner decisions). Branch
`feat/cv2-16g1b-1a-engine`, on top of G1b-0, G1b-3 and G1b-1a-i (PR #97, merged with main ce0a6f3c). Local commits only, nothing pushed.
No render or UI work (that is 1b-render and 1b-UI): no `Slide*` nodes, no pose, no toolbar buttons, no "Duvarı 12,5 cm yap" button yet.

## What changed

| Area | Change |
|---|---|
| `slidingDoors.ts` (new, scene-engine) | `openingHoleOf(spec, outer)`: the only reader of `clear_*` as a hole (SURFACE with positive clear size; everything else the outer size). `slideModeOfSpec`, `slideSideOf`, `slideRunBeyond`, `slideStackSpace`, constants `POCKET_MIN_WALL_DEPTH` 0.125, `SLIDE_RUN_MARGIN` 0.02, `SURFACE_RAIL_TOP` 0.008, `POCKET_PULL_KEEP` 0.04, `SLIDE_STRIP_EXTRA` 0.02. Exported from the index. |
| `effectiveFit` | State, patch, recentring and the `unchanged` test use the hole. A SLIDING product with a mode normalises the side to `INWARD_<side>` (keeps the opening's side, `stackHint` only for `swing = NONE`, OUTWARD is the same side). SURFACE and POCKET need `outer.w + 0.02` of free wall beside the hole (wall end or nearest sibling): a side without it flips to the other in the same patch, neither is `blocked: NO_STACK_SPACE`. SURFACE: `sill + outer.height + 0.008 <= ceiling` else `TOO_TALL`. POCKET: `context.wallDepth < 0.125` is `blocked: WALL_TOO_THIN` and `minWallDepth: 0.125` is on the result (key present only then). Order: resize rules, rail height, stack space, wall depth. A WINDOW keeps the opening's sill (main section 9 rule, untouched). `OpeningFitContext.wallDepth` is optional (absent = no depth check). |
| Clearance | `effectiveDoorClearanceOnWall(wall face, opening, spec)`; `effectiveDoorClearance(polygon, ...)` is a wrapper. SURFACE: one strip on the face, `slideDepth + 0.02` deep, from `(W - C) / 2` past the non-stack hole edge to `W` past the stack edge (stack-left: `offset - W` .. `offset + C + overhang`). POCKET: no room zone; `pocketRunZones` is the cassette run beside the hole (`W + 0.02`, a 2 cm strip on a face). IN_FRAME and NULL: the half-opening rectangle as before (same float arithmetic). `DoorClearanceSpec` gains `slideMode` and `width`. |
| Validation | New `slidingDoorSpecs` (ids = `slidingDoorIds`, now also interior-wall doors). `openingProductIssues` handles interior walls (face 0, `interiorWallFaces`): `DOOR_SLIDE_CLEARANCE` on the SURFACE strip or the in-frame rectangle; `OPENING_SLIDE_NO_SPACE` (SURFACE/POCKET, sibling or wall end inside the run) and `OPENING_POCKET_WALL_THIN` (POCKET below 0.125; details carry `depth` and `minDepth`), both BLOCK when the product is new or changed and WARNING when kept (same rule as `DOOR_SLIDE_CLEARANCE`); `DOOR_POCKET_RUN_ITEM`, always a WARNING, for a WALL item over the pocket run on either face (items above the head ignored, floor items ignored). An outer wall counts as 0.10 deep. The interior-wall arc of a sliding door is dropped in `itemCheckContext`. The atomic pick (`openingProductRuleIssues`) gets all of it. |
| `validateStructures` | `validateStructures(room, { slidingDoors })`: an outer-wall door in the map is tested against its clearance instead of the quarter arc (G1b-0 known gap). Default behaviour is unchanged. |
| Web call sites | `openingFitContext` (`newRoomDefaults.ts`) and the opening sheet (3 contexts, `stableContext` deps) carry `wallDepth`; the sheet's misfit hint and the scan tolerance in `chooseDefaultDoor` read the hole; `chooseDefaultDoor` skips any product with a `slideMode` (a barn never wins a default); `useOpeningResize` compares the hole; the picker has texts for `NO_STACK_SPACE` and `WALL_TOO_THIN` (tr/en); `isSlidingDoor` and the `RoomShell` interior arcs accept interior-wall doors (validation and 3D agree again). Three new issue codes have tr/en texts and are in the exhaustive `issues.test.ts` map. |
| API | `candidate-query` (AI candidates, `frameSizeM`) and the proposal pipeline's stale check use `openingHoleOf`. `designs.service.ts` needed no change: server dims come from the shared `productDimsOf` (1a-i), verified by the existing parity test (`catalogFor` dims equal the web `productDimsOf`) and `openingProductRuleIssues`. |

## Tests (new or changed)

- `liveShapesUnchanged.test.ts` + `__golden__/live-product-shapes.json` (544 KB) + `liveShapesScenario.ts`: **golden generated on the base commit 7bd586d0** in a separate
  detached worktree (the scenario uses only base APIs). 11 live product shapes: g1a single and double doors (clear size set, not read), g2a windows (tilt, fixed, single, sills 0.9/1.1) and
  balcony doors (double, tilt), SLIDING with a NULL mode (stack LEFT, RIGHT, no hint, no depth, clear size set). Cases: `effectiveFit` 1595 (3 size deltas x 4 swings x 2 sills x 2 offsets x
  3 contexts + type mismatch), `effectiveDoorClearance` 167, `validateScene` and `openingProductRuleIssues` 528 (4 swings x fit/misfit x 3 baselines), `validateStructures` 16. All equal.
  The existing goldens (`hinged-doors.json`, `window-rails.json`, `window-door-rails.json`, `opening-product-pose.json`, `window-rails-store.json`, `window-door-rails-store.json`) pass unchanged.
- `slidingModes.test.ts` (32): `openingHoleOf`, sides and runs; `effectiveFit` per mode (SURFACE hole/EXACT/FIT/RESIZE, rail TOO_TALL boundaries, side default/keep/OUTWARD, flip, `NO_STACK_SPACE`
  with a sibling and at the exact 1.92 m wall, recentred hole, resize-before-slide order; POCKET `WALL_TOO_THIN` at 0.1 / 0.125 / 0.3 / absent, `minWallDepth` key, no-space beats thin, no rail rule;
  IN_FRAME; NULL mode unchanged); `effectiveDoorClearanceOnWall` (barn strip numbers both sides, overhang, POCKET empty plus run numbers, IN_FRAME rectangle equal to the polygon form, interior faces 0 and 1,
  hinged wall form equal to the polygon form); validation (barn strip BLOCK/WARNING, no arc, wall item above the head, `OPENING_SLIDE_NO_SPACE` BLOCK/WARNING/mirrored/wall end, atomic pick,
  MISFIT against the hole; `OPENING_POCKET_WALL_THIN` BLOCK/WARNING/0.125/0.2/outer wall/barn and sürme exempt; pocket run WARNING both faces, no floor zone, no arc; interior barn on face 0; interior sürme);
  structure swing with and without `slidingDoors`; `slidingDoorSpecs` filters.
- `slidingArc.test.ts` (G1b-0): the interior-wall case now asserts no arc for a sliding product and a `DOOR_SLIDE_CLEARANCE` on face 0; hinged and no-product interior doors keep the arc.
- `openingHole.guard.test.ts` (spec R1): fails on a new direct `product.width - opening.width` or a product handed to `productFitsOpening`/`openingFits`/`withinResizeCaps` in the engine, web or API.
- Web: `OpeningProductPicker.test.tsx` (barn fits by hole and picks with the side, no free wall disabled with reason, pocket disabled at 10 cm and offered at 12.5 cm), `StyleSheets.fittedSize.test.tsx` (barn is no
  misfit on its hole, misfit hint names the hole), `editor.newRoomDefaults.test.ts` (no slide-mode product is chosen, existing answers identical, `openingFitContext` wall depth outer and interior),
  `slidingDoorArc.test.tsx` and `slidingDoorPlan.ui.test.tsx` (interior sliding door has no arc, a hinged one keeps it).
- API: `candidate-query.service.spec.ts` (barn judged and shown by its hole, IN_FRAME and POCKET by the outer size).

## Checks (one package at a time; no server, no port, no database)

Setup only: `pnpm install --frozen-lockfile --offline --ignore-scripts` in the worktree, builds of scene-schema, scene-engine, jobs, catalog-manifest and api-client, `prisma generate` with a placeholder `DATABASE_URL` (no connection).

| Check | Result |
|---|---|
| scene-engine `vitest run` | 103 files, 2066 tests passed |
| scene-engine `tsc --noEmit` | clean |
| web `vitest run` (all) | 215 files, 2503 passed, 1 skipped |
| web `tsc --noEmit -p tsconfig.app.json` | clean |
| api `vitest run src/ai src/rooms` | 71 files, 1371 tests passed |
| api `tsc --noEmit` | clean |
| worker `vitest run` (placeholder env as CI) | 70 files, 1032 passed, 20 skipped (opt-in DB files); `tsc --noEmit` clean |
| eslint `--max-warnings 0` on every changed or new .ts/.tsx file | clean |

Not run: Playwright and the e2e files that need a live API or DB, the opt-in scratch-DB worker tests (nothing in the migration, manifest or worker changed), catalog-manifest (untouched).

## Deviations and decisions

1. **Normalisation and stack space apply only to a SLIDING product that has a `slideMode`.** A NULL mode keeps today's behaviour exactly (an `OUTWARD_*` swing is kept, no space check), as the owner requirement of bit-identical live shapes asks and the golden pins. IN_FRAME normalises the side but never checks space or wall depth.
2. **`validateStructures` is not wired into the web editor or the room PATCH.** The engine takes `{ slidingDoors }`, but the server's room PATCH (`rooms.service.ts`) has no scene or products, so a relaxed editor would accept a drop the server rejects with `STRUCTURE_INVALID`. Both callers keep the quarter arc (conservative, in agreement) until the server can pass the design's products. Pocket doors need nothing from it (interior only).
3. **Pocket run** is `outer.w + 0.02` long beside the hole on the stack side (the same figure as the wall requirement), a 2 cm strip on each face of the interior wall; spec section 9.8 gave the warning but not the length. The interior architect should confirm.
4. **Interior-wall clearance is on face 0 only**, for SURFACE and IN_FRAME alike (spec section 2.8 / 9.10: face 1 and `OUTWARD` come with G1b-1c). Pocket run warnings cover both faces.
5. `effectiveFit` can return `blocked` with `patch: null` (EXACT and nothing to change but the wall cannot take it): the picker disables on `blocked`, so this is the verdict, not a missing patch.
6. The web sheet, toolbar stack-side buttons, the "Duvarı 12,5 cm yap" action, picker facets and `wallDepth` for other `OpeningFitContext` builders (all builders in the repo are covered: `newRoomDefaults.ts`, the sheet) are 1b-UI; this part only adds the engine fields and texts.
7. The G1b-0 known gap "interior-wall sliding doors keep the arc" and "`STRUCTURE_DOOR_SWING` for sliding doors" are closed in the engine (see 2 for the call sites). The AI pipeline's `validateScene` still has no opening products and keeps the arc (accepted).
8. The golden is large (544 KB) because it covers 11 shapes across the whole grid; `fit` cases are stored as compact arrays.

## Review round (independent review: no blocker; A, B, D applied, new commits)

- **A. NULL-mode sliding doors on interior walls behave as before.** `slidingDoorSpecs` (and so `slidingDoorIds`, the arc in `itemCheckContext`) and `openingProductIssues` take an interior-wall
  door only when its product has a `slideMode`. A vendor SLIDING product with a NULL mode keeps the legacy quarter arc there (face 0 for INWARD, face 1 for OUTWARD) and gets no slide rules.
  Web: `isSlidingDoor` (takes `structureId`) and so the `RoomShell` interior arcs agree. `liveShapesScenario.ts` has an `interior` group (100 cases: hinged single/double and NULL-mode sliding
  doors on an interior wall, 5 swings, probes on both faces, `validateScene` and `openingProductRuleIssues`, two baselines), **regenerated from base 7bd586d0 in a detached worktree (removed)**.
  The regeneration only adds the new group (existing groups byte-identical); the test passes at HEAD, and fails with fix A reverted (checked).
- **B. SURFACE head check.** `position.y` of a wall item is its base (the existing checks use `y + height` as its top; the door-front check uses no height). The "clear above" line for a SURFACE
  door is `sill + max(opening.height, outer height + SURFACE_RAIL_TOP)`, so an item based between the hole head and the rail top inside the strip is judged; other modes keep the hole head.
  Tests: base 2.0 / 2.15 / 2.207 judged, 2.209 clear; sürme unchanged.
- **D.** `candidate-query.service.ts` computes the hole once.
- **Pocket run length (`outer.w + 0.02`) is pending interior-architect confirmation** (spec section 8 Q6 together with `POCKET_MIN_WALL_DEPTH`); it is a constant-free derivation (`pocketRunZones`) and easy to change.
- **`validateStructures({ slidingDoors })` stays unwired** (web editor and server) until the server room PATCH can pass the design's products (spec section 9.11 gap, deviation 2 above).

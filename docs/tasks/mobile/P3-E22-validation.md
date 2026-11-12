# E22 follow-up validation — 2026-11-11

Baseline: `9837b217`, branch `feature/p3-0-home-model`. Changes in this session are local and uncommitted until independent
reviews and checks complete. No push, deployment, owner-home write or device installation performed in this session.

## Scope and architecture

- Sol Software Architect wrote E22a–g and the Turkish `P3-E22-test-checklist.md`, covering owner findings 1–12.
- Astra Building Architect reviewed A/C/D/E/G. D approval amendments are recorded in its spec. G's bounded amendments are
  recorded by the openings implementer. Physical scan completeness is not claimed.
- Implementation agents: `gpt-6.1-terra`, reasoning `medium`, separately own rendering (A/B/F), stair fitting and conflicts
  (E/D), and opening evidence/capture (C/G). They resumed after the owner reported restored quota.

## Coordinator-run checks on the initial A/E + partial B working tree

These results predate the complete B/C/D/G implementation; they are not final acceptance of those parts.

- `pnpm --filter @keyif/scene-engine exec vitest run src/stairFitBest.test.ts src/stairWallFit.e22e.test.ts
  src/stairEditor.test.ts src/stairFromScan.test.ts src/stairFromScanEditor.test.ts src/stairFromScanCost.test.ts
  src/homeDollhouse.test.ts`: **7 files, 164 tests passed**, exit 0.
- `pnpm --filter @keyif/web exec vitest run src/rooms/HomeOverview.test.tsx src/rooms/StairEditorPanel.test.tsx`
  (plus the now deleted `levelSlice.test.ts`): **3 files, 71 tests passed**, exit 0.
- `pnpm --filter @keyif/mobile exec jest src/__tests__/stairEditor3b.test.tsx --runInBand`: **15 tests passed**, exit 0.
- Engine `typecheck`, web `tsc -p tsconfig.app.json --noEmit`, mobile `tsc --noEmit`: all exit 0.
- `git diff --check`: clean at that checkpoint.

## Independent initial code review

The Code Reviewer ran **3169 engine tests** (152 files; 1 skipped, 1 todo) and **71 focused web tests** successfully, then
confirmed defects with executable reproductions rather than treating the green tests as acceptance:

1. Fit could choose terminal-edge contact instead of flight-side contact.
2. Fit could report no fit while the original pose remained valid and unblocked.
3. Exterior hover could resume during an active orbit.

These were returned to the respective Terra implementers. The review explicitly did not accept incomplete B as delivered.

## Environment verification and limits

- Initial sandbox HTTP requests to web 5383/API 3210 returned no connection. This does not prove the owner's host services are
  stopped: the sandbox PostgreSQL probe also returned `EPERM`, while the escalated read succeeded.
- A credential-silent, read-only escalated SQL probe confirmed `current_database() = keyif_roomplan_e2e`, with **72 finished
  migrations**. Connection settings were loaded locally; only the database name and count were printed. No schema/data writes
  occurred in this probe.
- A subsequent escalated HTTP status probe returned **web 5383: 200**, while API 3210 remained unreachable. The running web
  service can serve an isolated synthetic browser harness; no API or owner account is needed for that fixture.
- API test setup and helpers were inspected: they create/remove a dedicated E2E admin and test-created users/data. Any E2E
  execution must explicitly select `keyif_roomplan_e2e` and Redis DB 13 and must be recorded separately.
- No real browser/WebGL, physical phone, fresh RoomPlan scan or current owner-home reproduction has yet been completed in this
  session. Old-session results do not substitute for those checks.
- The inherited Claude artifact source path no longer exists in this environment; no update to that remote artifact is claimed.
  The Turkish checklist in the repository is the durable test record.

## Renderer worker (B1/B3/B2-minimal/F/classic low walls) — 2026-11-11, uncommitted

Changed: `apps/web/src/rooms/{HomeOverview.tsx,HomeDollhouse.tsx,overviewStage.ts,cutWalls.ts(new)}` + tests, `packages/scene-engine/src/homeShell.ts`
+ `homeShell.storeyGap.test.ts` (new). Specs updated: E22b (status/limits), E22f (result). Engine dist rebuilt once (see below).

Commands and results (this session, working tree incl. other agents' WIP):

- `packages/scene-engine`: `npx tsc --noEmit` exit 0; `npx vitest run src/homeShell.storeyGap.test.ts src/homeShell.test.ts` 56+34 passed;
  full `npx vitest run`: 3258 passed, **1 failed** `src/validation.test.ts` "extrudes watertight shell geometry" (expects wall opening 2.7, gets
  2.1) = extrude*/opening-evidence agent's in-flight work, not touched here. `src/layout/performance.test.ts` alone: 11 passed.
  The overhang tests of the new file FAILED before the `homeShell.ts` fix (verified), pass after.
- `pnpm --filter @keyif/scene-engine build` ran once after tsc passed (it also bundled the stair/extrude agents' uncommitted sources of
  that moment).
- `apps/web`: `npx tsc -p tsconfig.app.json --noEmit` exit 0; focused `vitest run src/rooms/{HomeOverview,HomeDollhouse,overviewStage,
  wallCap,dollhouseView,overviewLabels}.test.* src/embed`: 248 passed, 1 failed (HomeDollhouse "P3-3f: a draft stair that
  moves the stair hall's inferred opening": the hall gets no inferred opening from the dist; it also failed before my dist rebuild, as did
  HomePlanSvg "tall stair hall ... dashed": shared-wall/stair-hall inference WIP, not mine).
  `vitest run src/rooms src/pages src/embed`: 35 failed after the dist rebuild, 33 of them StairEditorPanel*/StairEditorH2c/ScreenNudge
  (stair save no longer fires). Before the rebuild only the 2 above failed, so the rest comes from `stairEditor.ts` (modified 18:30 by the
  stair agent) being bundled mid-edit; rebuild the dist once that agent settles and rerun.
- eslint `--max-warnings 0` on HomeOverview.tsx, HomeDollhouse.tsx, cutWalls.ts, overviewStage.ts, their tests, homeShell.ts and the new
  test: clean.
- Changed expectations in existing tests (old ghost-level behaviour superseded by E22b): `overviewStage.test.ts` (levels carry full
  bands; lower level's band is the chosen-floor cross-section; stairs get `alpha`, only stairs touching the chosen level are drawn;
  band lerps instead of snapping). New tests: orbit damping tail, outdoor/closing fractions, cross-section of a short room vs a tall
  hall on real baked geometry with clip-plane signs, shell mixing, separated handrail request, classic low-wall caps.

Not verified: no browser/WebGL run, no screenshots, no device, no owner-home data. Owner eyes needed: level/room stage isolation from
both orbit sides (tall hall wall cut, incoming stair through its opening), transitions out<->level<->room and level<->level
(no pop, rails fading), rails not floating, classic 3D low walls from 360 degrees incl. stair preview, Outside overhang junction.

## Final checks / independent reviews

Rendering/stair-fit/conflict parts: pending (other owners). Openings part (E22c/E22g) below.

## Openings part (E22c evidence-based wall openings, E22g elevated captured apertures) — 2026-11-11

Uncommitted, same working tree. Physical scan completeness is NOT claimed: this work only keeps what RoomPlan measured and refuses
to invent or enlarge it. No device, no real home rescan and no browser/WebGL check was done; an elevated opening on a fresh device
scan stays owner validation.

### Rule implemented (capture -> save -> API)

- Captured aperture bottom/height are kept (sub-centimetre floor noise snaps to 0; a bottom further below the floor keeps its
  observed top, is shortened and counted as `SILLS_CLAMPED`; a top above the ceiling is cut at the ceiling; under 0.30 m nothing is
  representable and it is dropped with an `INVALID_SIZE` diagnostic). No 3 m clamp, no zero-forcing for doors/passages.
- Overlap is the 2-D rectangle test (`apertureRectanglesOverlap`). Same offset, different heights = stacked, not an overlap.
- Same type, same vertical extent: exact rectangle union (<= 6 m), lower confidence, both source indices kept.
- Same type, different vertical extent: exact union as non-overlapping cells (larger observation whole, the other keeps only the
  cells outside it); a cell under 0.30 m is not representable, so BOTH complete observations stay.
- Different types, or a manual mark: both complete rectangles stay, never trimmed/dropped; the overlap is a blocking review issue
  (`validateCapturedOpenings` for outer walls, `STRUCTURE_OPENING_OVERLAP` for interior walls). Save and `buildCapturePayload` refuse
  until the user fixes it (`CaptureOpeningConflictError`). An interior junction shift that would create such a conflict rolls the
  host back instead.
- Home capture: a room held back by a conflict is `failed/OPENING_CONFLICT` with the conflicting raw scan entries listed
  (`openingConflicts`, local); `home-review` offers "leave out" checkboxes, stores `excludedOpenings` (original entry numbers) and
  retries. Nothing is deleted before the user chooses. Single-room review shows the issues and blocks Save (interior overlap too).
- API: `sillHeight` has no `Max(3)` (room, structure-opening and opening-product DTOs); 2-D overlap predicate for `OPENING_OVERLAP`;
  an id sent without `sillHeight` keeps its stored sill, a new opening without one gets 0. The room-height check stays as it was
  (`OPENING_ABOVE_CEILING` on a ceiling change only); capture normalisation already cuts tops at the ceiling.
- Mobile validators: `HEIGHT` stays a non-blocking warning; `OPENING` with a sill is valid; `validateOpenings` no sill cap;
  `OpeningList` sill stepper no 3 m cap. Web `StyleSheets` door resize keeps an existing bottom (inherited change, unchanged).

### Contract changes (OpenAPI not exported by this worker)

- `OpeningInputDto.sillHeight`, `StructureOpeningInputDto.sillHeight`, `OpeningProductPatchDto.sillHeight`: `maximum: 3` removed
  (still `minimum: 0`). No field added or removed; the generated client types are unchanged (`number`). `openapi.json`/api-client
  regeneration still to be run by the owner of the export step.
- Local-only (never on the wire): `CaptureMeta.openings[].sourceIndices`, `CaptureMeta.structureOpeningSources`,
  `LedgerRoom.openingConflicts` / `excludedOpenings`.

### Checks run (this session, exact commands and results)

- `cd packages/scene-engine && npx tsc --noEmit`: exit 0. `npx vitest run`: **159 files, 3259 passed, 1 skipped, 1 todo**
  (`src/validation.test.ts` extrusion test made vertex-order independent; `src/layout/performance.test.ts` passed alone, 11 tests).
  Engine dist not rebuilt by this worker (no engine source changed by it).
- `cd apps/mobile && npx tsc --noEmit`: exit 0. `npx jest src/__tests__ --silent`: **147 of 148 suites passed, 2712 tests passed,
  1 failed**; the failure is `homeStairs.test.tsx` "rotates a quarter turn and flips the turn of an L stair" (stair placement, owned
  by the stair-fit agent, unrelated to openings). New/updated: openingOverlaps, openingExclusions, captureNormalizer, interiorWalls,
  captureFieldScans (real salon scan: the 2 cm passage/door overlap is now a blocking conflict, not a silent trim),
  upperCabinetsCeiling, capturedOpenings, configurator, homeUploader (conflict hold-back, leave-out retry), homeCaptureScreens.
- `cd apps/api && npx tsc --noEmit`: exit 0. `npx vitest run src/rooms src/homes`: **17 files, 340 passed**.
- E2E, isolated (`DATABASE_URL=<.env URL with database keyif_roomplan_e2e>`, `REDIS_URL=redis://localhost:6379/13` on the command line):
  `npx vitest run --config vitest.e2e.config.ts test/rooms.e2e.ts test/capture.e2e.ts test/homes-capture.e2e.ts`: **3 files, 101 passed**;
  after adding the E22g capture test (elevated 3.2 m passage over a door, partial 2-D overlap -> `OPENING_OVERLAP`),
  `test/capture.e2e.ts` alone: **50 passed**.
- `cd apps/web && npx tsc -p tsconfig.app.json --noEmit`: exit 0. `npx vitest run src/rooms`: **21 files passed, 8 failed (35 tests)**;
  the 2 openings-related tests (`HomeDollhouse`/`HomePlanSvg` asserting the removed inferred stair opening) were rewritten to the
  E22c regression rule and pass (60 tests in those two files). The remaining 33 failures are in `StairEditor*` tests (stair
  panels owned by the stair agent, in flux) and were not touched.
- `eslint --max-warnings 0` on every file this worker touched (mobile, api, web tests, engine test): clean.

### Not done / open

- E22c C2 exact neighbour-aperture transfer UI/plan legend (C3) and the web plan note were not part of this slice; the engine body
  split by the 2-D grid is the previous worker's (tests above pass).
- Legacy zero-base apertures are not reconstructed (by design). Window parts still merge only through the user's explicit "merge
  parts" action in review.
- Real-device elevated-opening scan, real-home rescan, browser/WebGL screenshots: not run.


## Stair part: E22d solid conflicts (D1-D3 partial) and E22e wall fit — 2026-11-11 (Claude, local, uncommitted)

Not committed, not pushed, no OpenAPI export, no deployment. D4 (other geometry mutation paths) is NOT done, so E22d is not
fully delivered. Independent code/API/web reviews of this stair part are still required.

What exists now
- Engine: `stairSolidConflicts.ts` (volumes from the real mesh solid sink and the closed flight/winder bodies; every mesh
  triangle as a true surface; 1 mm linear tolerance; no invented thickness; UNRESOLVED only for unreadable/non-convex input),
  `stairSolidObstacles.ts` (outer walls as exact mitred trapezoids with `u`/`y` aperture cells, interior walls/columns,
  shared wall bodies), `stairSolidCheck.ts` (`createStairSolidChecker` / `stairSolidCheck`, caches shared walls and room solids),
  `stairs.ts` `stairMesh(..., solids?)` sink. Shared bodies replace both rooms' own walls over a shared interval, so a neighbour's wall
  never intrudes into a hall (discriminating test with a 7 cm gap). Known limit: a thin obstacle wholly inside a surface-only shell
  (radial steps, open-riser undersides) crosses no surface and is not reported.
- Editor: `stairEditorValidation` adds `STAIR_SOLID_CONFLICT` (with `conflict: {spaceId, obstacleId, obstaclePart}`, at most 3
  distinct obstacles) and `STAIR_GEOMETRY_UNRESOLVED`; both disable Save on web and mobile. Fit and the default placement refuse
  poses with a confirmed conflict; a failed Fit keeps the draft and says why (`fitFailed`, plus `fitBlockedBySolid`).
  A context whose rooms carry no `ceilingHeight` (plan-only fixtures) is not evaluated (the server always has it).
- API: `homes.solids.ts`; POST/PATCH STAIR connection and `PUT /homes/:id/placements` run the check in the home-lock transaction from
  database rows. 409 `STAIR_GEOMETRY_CONFLICT`, 422 `STAIR_GEOMETRY_UNRESOLVED`, details are ids, part names and a rounded witness only.
  Placement rule: every stair is checked on the final state; it blocks only when an endpoint moved, a conflict involves a moved
  room, or it was clear before; an unchanged distant legacy conflict does not freeze a placement. Rollback is the transaction.

Findings while wiring
- The handrail/newel geometry extends 2-3 cm beyond the flight footprint ends (newel overshoot, handrail overhang). A stair seated
  with its end flush on a wall therefore penetrates it by the rule (a flight SIDE seated flush is clear: tested). Fit and the default
  placement now skip such poses. Fixing the rail overshoot itself is a stairRailings decision, not done here.
- Several existing fixtures placed stairs through walls (a 4 m stair in a 4 m room, a U stair turning out of the room, rooms
  stacked at the origin). They were corrected: e2e rooms enlarged / origins moved, a size-only test placed far away, UI-mechanics
  web/mobile fixtures without `ceilingHeight` (so the check is not evaluated there) plus dedicated tests with it, one stale
  stairPlacementRules centre, one mobile quarter-turn assertion.

Commands and results (this worktree, 2026-11-11)
- Engine: `cd packages/scene-engine && npx tsc --noEmit` exit 0; `npx vitest run` 159 files, 3262 passed (1 skipped, 1 todo);
  `npx vitest run src/layout/performance.test.ts` 11 passed. New/changed: stairSolidCheck.test.ts (9), stairSolidConflicts.test.ts (5),
  stairEditorSolid.test.ts (5), stairPlacementRules.test.ts, existing stairSolid*/stairConvexSolids/stairWallFit tests.
  Engine dist rebuilt with `npx tsup` in packages/scene-engine only after tsc passed.
- API: `cd apps/api && npx tsc --noEmit` exit 0; `npx vitest run src/homes` 7 files, 118 passed (homes.solids.spec.ts is new);
  e2e on the isolated DB: `DATABASE_URL=<keyif_roomplan_e2e> REDIS_URL=redis://localhost:6379/13 npx vitest run --config
  vitest.e2e.config.ts test/homes.e2e.ts test/homes-capture.e2e.ts` 2 files, 79 passed (2 new E22d tests: POST/PATCH conflict,
  legacy row, placement conflict, rollback, resolve by moving, distant legacy conflict not blocking).
- Web: `npx tsc -p tsconfig.app.json --noEmit` exit 0; `npx vitest run src/rooms/StairEditor` 10 files, 133 passed.
- Mobile: `npx tsc --noEmit` exit 0; `npx jest --runInBand src/__tests__/stair src/__tests__/homeStairs` 13 suites, 292 passed.
- `eslint --max-warnings 0` on every touched file of the four packages: clean.
- NOT run: a real browser/WebGL pass, a device pass, the owner's E22 hall, the other e2e suites, the Postgres-backed API suites
  outside homes. No manual or physical evidence is claimed.

Open findings and deviations (stair part)
- Finding 3 vs finding 5 in the rail geometry: the start newel post (9 cm box centred 3 cm in from the flight side, plus a 2 cm
  finial) enters a flush wall by 15-20 mm when `wallHandrail` is explicit (BOTH/LEFT/RIGHT) with newels; handrail/newel ends overshoot
  the flight ends by 2-3 cm. By the owner's rule these are conflicts, so Fit refuses those flush poses (it never returns a conflicting
  pose and may then not seat flush) and the editor reports the rail. No tolerance was added. The fix belongs to the rail generator
  (inset newels by half their size, clip handrail ends at wall faces); with automatic wall handrail and newels, flush side seats are
  clear (tested).
- Fit retains the current heading when a seated pose exists at it (side contact first, then heading, then smallest move); this
  fixed a regression found in `homeStairs.test.tsx` (L stair re-seated to heading pi/2); that test keeps its original assertion.
- Cost (node, 8-room home, U stair, BALL newels, BOTH wall handrails): first validation 10 ms (builds shared walls and room solids),
  later validation of a new draft about 7 ms (max 9.5 ms), one Fit 273 ms. A phone is several times slower, so drag frames can
  stutter and Fit can take seconds; deferring the solid check to drag end is a suggested follow-up (not built).
- Placement affected-set rule differs from the spec's bounds-sweep rule: a stair blocks when an endpoint moved, a conflict involves a
  moved room, or it was clear before the move.
- A neighbouring room with an unreadable document is skipped (it has no drawable position), not reported UNRESOLVED; a room whose
  geometry is readable but incomplete near the stair (no ceilingHeight) is UNRESOLVED.
- Surface-only limit (radial steps, open-riser undersides): a thin obstacle wholly inside is not detected.
- D4 paths (updateLevel, updateSpace, moveSpace, RoomsService.update, capture seeding/layout) are not guarded. `PUT /placements` and
  STAIR POST/PATCH are. Client placement panels have no dedicated message for the new codes yet (web `placementErrorKind` and
  mobile `placementsWriteError` return 'other', not 'changed', so there is no reload loop).
- `homes.solids.ts` and `homes.service.ts` import each other (the functions are used only at call time); a reviewer may prefer
  moving `roomGeometries`/`homeSpaceView`/`LIVE_SPACE` into a third module.
- OpenAPI descriptions changed in `apps/api/src/homes/homes.controller.ts` only (not exported, API client not regenerated):
  PUT /homes/:id/placements description (final-state solid rule) and its 409/422 descriptions; POST and PATCH
  /homes/:id/connections gained 409 (STAIR_OVERLAP / STAIR_GEOMETRY_CONFLICT) and 422 (STAIR_GEOMETRY_UNRESOLVED, STAIR_PARAMS,
  STAIR_ROOM_NOT_ELIGIBLE, STAIR_FLOOR_HEIGHT) response descriptions.
- Other e2e suites: a search of `apps/api/test` for STAIR connections and `/placements` found only homes.e2e.ts and
  homes-capture.e2e.ts; no other suite was affected.

## Review-fix round (renderer), 2026-11-11

Findings fixed: classic 3D floating wall rails (stairs built with `separateWallHandrails`, wall-rail mesh not drawn, since every wall is cut
there); lower-storey cross-section caps (`cutWalls.ts` `buildContextCaps`, `HomeOverview.tsx`); storey-gap test made non-vacuous; hover
resume; per-frame clip-plane allocation; `bandFull` (no planes for a full band); `levelSlice.*` deleted.

- Scope note: the rewritten HomeDollhouse test about the inferred hall opening ("P3-3f: a draft stair that moves the stair hall's inferred
  opening") belongs to the E22c openings change, not to the rendering story; it stays as is and should be reviewed/committed with E22c.
- New tests: `homeShell.storeyGap.test.ts` (69 cases; every case asserts the lower wall line and the upper wall line, plus two-room and
  L-shaped outlines, a 2.55 m door and a window under the ceiling on a wall with cap edges, and a 3 mm z-fight check on a flush wall);
  `HomeOverview.test.tsx` (context cap: tall hall yes, 2.6 m rooms no, chosen level no, outside no); `overviewStage.test.ts` (`bandFull`);
  `cutWalls.test.ts` (`contextCapY`).
- `packages/scene-engine`: `npx tsc --noEmit` exit 0; `vitest run src/homeShell.storeyGap.test.ts`: 69 passed; full `vitest run`: 162 files,
  3282 passed, 1 skipped, 1 todo (no failures). `homeShell.ts` not touched this round: no dist rebuild.
- `apps/web`: `npx tsc --noEmit -p tsconfig.app.json` exit 0; `npx vitest run src/rooms src/pages src/embed` results below;
  `npx eslint --max-warnings 0` on the touched web files and on `homeShell.ts` + its test: clean.
- `apps/web` after deleting `levelSlice.*`: tsc exit 0; `vitest run src/rooms src/pages src/embed`: **61 files, 783 tests passed**, 0 failed.
- Not done: removing the dead `registry`/`WallGroup` camera-visibility plumbing in `HomeDollhouse.tsx` (nit, left to avoid churn); no browser/WebGL
  check of the context caps or the hover resume (jsdom only).

## E22c/E22g review fixes (2026-11-11)

- `extrude.ts`: the 2-D cell grid is now used only when two apertures of one wall share part of its length (stacked/overlapping); every
  other wall keeps the sequential path of HEAD. In the grid path vertically adjacent solid cells of a column are one quad, and apertures
  that reach the ceiling remove the cap only there (the legacy cap rule is untouched). Verified with a scratch vitest (deleted afterwards)
  comparing `git show HEAD:.../extrude.ts` against the working tree with `toEqual` for: one door, window only, door+window, a full-height
  door, doors/windows on all four walls, CW polygon, L polygon, rotated polygon, adjacent door+window, zero-height window, each also with
  `skipWallIntervals`: 10 cases, all deep-equal.
- `extrudeLegacyRegression.test.ts`: fixtures `doorOnly`, `windowOnly`, `doorAndWindow` with hashes computed from the HEAD implementation.
  `validation.test.ts` position-order assertion restored to HEAD (no longer needed). `extrude.test.ts`: grid-path test (finite values,
  indices valid, face normals opposite, winding vs normal, merged solid = 10 triangles, ceiling-reaching aperture cuts the cap).
- Mobile: `OPENING_CONFLICT` now carries its reasons (`capture.openings.reasons.*`) and, when no scanned entry is named (manual mark or
  interior opening), the review lists every scanned opening of the room with "leave out" checkboxes plus "Yine de dene"; excluded entry
  numbers are sanitised on read; different-type scanned overlaps under 5 cm AND under 25 % of the narrower are edge-trimmed (counted as
  merged, `meta.edgeTrimmed`, sources kept; manual marks never trimmed); `saveCapture` shows the blocking reason as a toast instead of
  returning silently; `structureOpeningsWithDefaults` / `structureOpeningOverlaps` extracted in `flow.ts`.
  Consequence: the 2026-11-03 salon field scan (2 cm passage/door overlap on an interior wall) is now trimmed, not blocked (tests updated).
- Checks: `packages/scene-engine` `npx tsc --noEmit` exit 0; full `vitest run` 161 files, 3268 passed, 1 skipped, 1 todo; `npm run build`
  (dist rebuilt after tsc). `apps/mobile` `npx tsc --noEmit` exit 0; `npx jest --testPathPattern "capture|opening|homeReview|homeUploader|
  homeCapture|configurator|interiorWalls|normalizer"`: 145/148 suites on the first full run, the 3 failures were the two tests changed by the
  edge-trim rule (fixed, 26/26) and `homeStairs.test.tsx` (21 s timeout under load; 38/38 alone). `apps/api` `npx tsc --noEmit` exit 0;
  `vitest run src/rooms`: 11 files, 226 passed; e2e (`DATABASE_URL` keyif_roomplan_e2e, `REDIS_URL` redis://localhost:6379/13)
  `rooms.e2e.ts capture.e2e.ts homes-capture.e2e.ts`: 102 passed. `apps/web` `npx tsc --noEmit -p tsconfig.app.json` exit 0;
  `vitest run src/rooms`: 29 files, 461 passed. `eslint --max-warnings 0` on the touched engine and mobile files: clean.

## E22d/E22e review fixes (2026-11-11, solid-conflict review findings)

- MUST 1 (narrow niche made every stair unresolved): `stairSolidPrimitives.ts` gets `convexPieces` (convex polygon kept as is; a
  self-intersecting outline split at its crossing into lobes; a simple concave outline ear-clipped; no slivers) and `polygonIsConvex` (moved
  there, re-exported by `stairSolidConflicts.ts`). `stairOuterWallObstacles` covers each edge's mitre trapezoid with those pieces, so the
  `polygonIsConvex(prism.polygon)` gate no longer trips on a niche < 2 x WALL_THICKNESS. `stairSolidConflicts` now returns
  `unresolvedSpaceIds` (every unresolved branch records `obstacle.spaceId`, also the old nit) and `stairSolidCheck` merges them into the 422 ids.
  Tests (`stairSolidCheck.test.ts`): niche and side niche of widths 0.04/0.15/0.19/0.21 and depths 0.05/0.3, outward pilasters of the same
  widths: CLEAR with `unresolvedSpaceIds: []`; confirmed failing (12 cases) with `convexPieces` bypassed; a stair pushed into a 15 cm niche wall
  is still a conflict. `stairSolidPrimitives.test.ts`: convex kept, bow-tie lobes, ear clipping, degenerate; `stairSolidConflicts.test.ts`: id of
  an unresolved prism.
- MUST 2 (flush seat reported by wall-mounted rail parts), fixed in the generator `stairRailings.ts` (no tolerance class): (a) the free end of a
  wall handrail is cut plumb (the oblique end cap pushed its lower corner `0.04 * tan(slope)` past the path end); (b) wall-handrail end brackets
  stand `BRACKET_END_MARGIN` (2.5 cm) in from the rail ends (wall direction still taken at the nominal position); (c) with newels on, the side
  chains sit half the post's widest part in from the edge (BALL radius 0.05 / FLAT cap 0.055 instead of 0.03), the foot post stands on the first
  tread and the free top post on the last tread instead of half over the edge; (d) the first and last baluster of an open inner/outer rail stand
  half their width in from the path ends (guards unchanged). `stairSolidCheck.test.ts`: the KNOWN CONFLICT test now asserts CLEAR (explicit
  wallHandrail BOTH, flush seat, Fit still clear); new matrix STRAIGHT/L/U x winders 0/2/3/4 x 4 rail setups in the 4.2 x 2.4 hall: the Fit seat
  is never a conflict; a wall handrail that really enters the wall is still reported. `stairFitBest.test.ts`: rounded synthetic copies of the owner
  hall (tab 0.33 x 0.19, 3.4 x 2.2 and 3.8 x 2.4) with L 3-4 winders, width 0.9/1.0, 15 risers, tread 0.22, three rail setups: Fit with the solid
  check finds a seat, and the plain seat is already clear. (The literal 2.99 x 1.64 hall is too small for those stairs: no seat exists, Fit
  correctly reports it.) Tests changed because they pin rail geometry: `stairRailings.test.ts` end newels (x = rail end - 0.055) and
  `roomStairView.test.ts` mesh hash of the U stair (mesh only; the guard and cut-floor hashes are unchanged).
- SHOULD 3 `homes.solids.ts assertPlacementSolids`: only a moved LOWER endpoint always re-judges; a moved upper room blocks only when a
  conflict involves a moved room or it is new compared with `before` (unchanged legacy conflict/unresolved does not freeze); spec test added.
  Nit: comment on `connections: []`; stray blank lines removed (homes.service.ts, homes.solids.ts).
- SHOULD 4 `stairSolidCheck.ts`: a placed room on the stair's levels with an invalid document, no polygon or a non-finite pose gives UNRESOLVED
  with its id (was skipped); test added (empty polygon, `invalid: true`).
- SHOULD 5 placement errors: web `placementErrorKind` -> `stairSolid` / `stairSolidUnresolved`, `HomePlacementPanel` shows
  `homes.placement.errors.stairSolid*`; phone `placementsWriteError` -> same kinds, `useHomePlacement` toasts `homes.placement.stairSolid*`
  (tr/en, one insertion per locale file). Tests: `homes.api.test.tsx`, `homeStairs.test.tsx` (kinds were 'other').
- SHOULD 6 `stairEditor.ts` `fit`: the scan's own placement first (P3-6l) when type matches, it fits and it is clear of stairs and solids; the
  weakened `stairFromScanEditor.test.ts` origin assertions are restored (0.6 / 0). `StairEditorPanel.test.tsx`: the old `toEqual(base.origin)` is
  not true by design (E22e retains a valid current heading: the quarter turn is already a wall seat), so the assertion now pins that Fit leaves the
  rotated, valid pose unchanged and does not jump back to `base.origin`.
- SHOULD 7 phone `StairEditor.tsx`: while a plan or 3B drag lasts the solid validation and save payload judge a copy of the state refreshed at most
  every 120 ms (trailing throttle, last verdict kept); the exact check runs on the live state when the finger lifts. No jest drag harness exists
  for the editor, so this is covered by the existing editor suites and eslint (react-hooks/refs clean) only; not exercised by a gesture test.
- Checks: engine `npx tsc --noEmit` exit 0, full `vitest run` 159 files, 3379 passed, 1 skipped, 1 todo; `npm run build` (dist rebuilt after tsc).
  API `npx tsc --noEmit` exit 0; `vitest run src/homes` 7 files, 119 passed; e2e (`DATABASE_URL` keyif_roomplan_e2e, `REDIS_URL`
  redis://localhost:6379/13) `homes.e2e.ts homes-capture.e2e.ts`: 79 passed. Mobile `npx tsc --noEmit` exit 0; jest
  `--testPathPattern "stairEditor|homeStairs|Placement|placement"` 13 suites, 346 passed (a wider stair/placement pattern: 148 suites, 2721 passed).
  Web `npx tsc --noEmit -p tsconfig.app.json` exit 0; `vitest run src/rooms` 29 files, 461 passed. `eslint --max-warnings 0` on every touched
  file of the four packages: clean.

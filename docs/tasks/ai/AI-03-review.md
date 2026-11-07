# AI-03 layout solver: independent review

Reviewer: Code Reviewer (independent, read-only; did not write this code).
Scope: `packages/scene-engine/src/layout/*` (types, relations, candidates, scoring, solve, tests), the export in `packages/scene-engine/src/index.ts:43`, the `zod` 4.6.1 dependency in `packages/scene-engine/package.json` (lockfile entry present, same version as scene-schema).
Spec: `docs/tasks/ai/AI-03-layout-solver.md`.

Verification run: `vitest run src/layout` (70/70 pass, but see M1 on timings) and `tsc --noEmit -p packages/scene-engine` (clean). I also bundled the working tree with esbuild into the scratchpad and ran four throw-away probes (large-room benchmark, a baseline-overlap probe, a wall-item probe, a sampling-coverage probe). Nothing in the repo was modified.

## Summary

The design is sound and most of the hard invariants are really implemented: purity (`structuredClone`, no mutation), determinism (stable lexical tie-breaks, no clock or random), fixed MANUAL items kept unless `allowMoveManual`, atomic host/guest groups, previous-state maps derived once from the original scene, and walkway parity with the validator's obstacle rules. The geometry conventions are consistent (front is +Z, `atan2(nx, nz)` for the inward normal, `(cos, -sin)` for the local X axis, extents measured per probe rotation, CW rooms rejected instead of reversed so wall indices stay valid). The extra non-floor volume overlap pass (pendant over a wardrobe, wall vs wall) is a good addition beyond `validateScene`.

Three problems block approval: it is far too slow to run inside an API request, a baseline-warning exemption lets a moved item land on top of a fixed item and still return COMPLETE, and floor sampling only ever looks at a ~2.5 m square around the room centre so large rooms are mostly left unplaced.

## Must-fix

### M1. Worst-case runtime is minutes, not milliseconds (and the template tests are near the default 5 s test timeout)

`solve.ts:204-255` (`evaluate`), `solve.ts:382-428` (`select`), `solve.ts:254`.

Measured on this machine (node, bundled working tree, no other load):

| Scenario | Result | Time |
| --- | --- | --- |
| 10x8 m, 40 small floor items, no relations | 14 placed, 26 unplaced | 93.7 s |
| 10x8 m, 40 small floor items, half with `against` | 34 placed, 6 unplaced | 108.3 s |
| 12x10 m, 40 large floor items, no relations | 5 placed, 35 unplaced | 196.5 s |
| 10x8 m, 20 items | 14 placed | 43 s |
| the six real template fixtures (3 to 5 items each) | pass | 0.6 s to 4.6 s each |

`fixtures.test.ts` has no explicit timeout and the package has no vitest config, so the default 5000 ms applies. dining-room took 4597 ms, studio 4415 ms, bedroom-small 3808 ms. These will flake on a slower CI runner.

Cause, per trial (measured: one `validateScene` with 20 items in a 10x8 room costs 2.6 ms, of which 2.4 ms is the walkway raster and 0.2 ms is everything else):
1. The 10 cm walkway raster runs twice per trial: once inside `validateScene` (walkway enabled) and again in `layoutUnreachableOpenings` (`solve.ts:254`) over the identical obstacle set. The second call can never differ from the `WALKWAY_CLEARANCE` issue the first one produced.
2. The raster runs for candidates that cannot change it (WALL, CEILING, SURFACE guests, rugs). Only a non-rug FLOOR item (or a moved one) can alter the obstacle set.
3. There is no early exit. `select` scans every candidate (up to 512) for every item and keeps the best, even when the first candidate already has a perfect residual. 40 items times 512 candidates is about 20,000 full validations in the normal case, not only in the failure case.
4. The spec's own bound (32,768 trials) times a few ms per trial is 100 to 200 s, so the "bounded" guarantee does not bound wall time. The room-size guard (`solve.ts:150`, 250,000 raster cells) allows a 50x50 m room whose raster alone is two orders of magnitude slower per trial than the 10x8 case above.

Suggested fix (in order of payoff):
- In `evaluate`, call `validateScene` with `skipWalkway: true` and keep only the explicit `layoutUnreachableOpenings` check (or reuse the single walkway result). That alone is roughly a 2x gain.
- Skip the walkway raster entirely when the trial's added/moved items are not non-rug FLOOR items and the baseline already passed.
- Order candidates by their cheap relation residual first (positions are known before validation) and stop at the first admissible candidate whose residual is within epsilon of zero, or after K admissible candidates. Only keep scanning when no admissible candidate has been found.
- Validate incrementally (candidate against the retained scene: its own boundary/frame/structure/door/pair checks) instead of re-running the O(n squared) whole-scene validation, and the O(n squared) extra pass, per candidate.
- Express the budget in cost units (for example trials times raster cells), not only trial counts, and add a test that places about 40 items in a 10x8 room under a generous bound (for example 3 s) so the runtime cannot regress silently. Add `testTimeout` to the package vitest config or reduce the fixture cost.

Target for acceptance: 40 items in a 10x8 room completes in about 1 to 2 s.

### M2. Baseline-warning exemption lets a moved item overlap a fixed item and still return COMPLETE

`solve.ts:269-277` (`baselineWarnings`, `admissible`) with `issueKey` at `solve.ts:53-54`.

`admissible` ignores any `unsafeCodes` issue whose key `[code, sorted itemIds, details.kind]` already existed in the baseline. For a request that moves an existing item, the item's id is part of those keys, so any new position that still produces the same pair of ids (or, for `CAPTURED_OVERLAP`/`DOOR_CLEARANCE`, the same single item id) is waved through, even if it is a different and much worse overlap.

Reproduced: room 5x4, fixed MANUAL box B at (2.5, 0.25), AI item A at (2.7, 0.25) already overlapping B (a baseline warning), request A `against` wall 0 centred on wall 0. Result: `status: COMPLETE`, A moved to (2.50, 0.25), exactly B's centre, `validation.issues = ITEM_OVERLAP[B,A]`. This breaks the spec invariant "No candidate may newly collide with a fixed manual item" and the Step 5 rule that overlaps, door clearance and walkway warnings are rejected. The same hole applies to `CAPTURED_OVERLAP` (key has no captured id: a moved item may slide from one captured obstacle onto another) and `DOOR_CLEARANCE` (moved item may land in a different door's strip).

Suggested fix: never exempt an issue that involves an id in the current move set. Build `baselineWarnings` from the original scene with every requested id's issues removed, or evaluate exemptions per trial as "issue involves only non-requested items and existed in the baseline". If a requested item currently sits in a warning state, the moved placement must be warning-free. Add a test for this probe (it is also missing from `solve.test.ts`).

### M3. Floor sampling only covers a ~2.5 m square around the room centre; large rooms are mostly unplaced and mislabelled SEARCH_LIMIT

`candidates.ts:94-129` (`floorSamples`) and `candidates.ts:335-347`, with the 512 cap at `candidates.ts:163`.

For FLOOR items without a wall relation the sample order is: the preferred point, the room centre, 12 offsets within 0.5 m of the preferred point, then a centre-out grid of the room (not of the preferred point). Each point yields 4 to 5 rotations and generation stops at 512 unique tuples, so the grid never gets past roughly ring 5 (about plus or minus 1.25 m from the room centre). Measured: in a 10x8 m room, 20 small items all landed in x 3.88 to 6.38, z 2.88 to 5.38 and the remaining 6 (14 placed of 20; 14 of 40 in the larger run) were reported `SEARCH_LIMIT` with `ITEM_OVERLAP`, although more than 70 m2 of floor is free. Consequences:
- Any non-wall item in a big room is effectively placed in a cluster at the centre (poor layouts) and fails once that cluster is full.
- A `zone` or `centeredOn: zone` relation whose zone is away from the room centre can only slide at most 0.5 m from the zone centre if its centre is blocked; the grid is not centred on the zone and is not restricted to it.
- `SEARCH_LIMIT` is reported when the 512 cap is simply hit by the central cluster; the caller cannot tell "no space" from "did not look".

Suggested fix: centre the grid on `preferred` (zone centre when present), visit cells ordered by distance from `preferred` (zone polygon cells first, then the rest of the floor), and try 2 rotations per point before the remaining ones so the 512 budget spans more positions. Include wall-adjacent samples for non-wall floor items. Report `NO_FIT` when the generator is exhausted without hitting the cap, `SEARCH_LIMIT` only when the cap truncated a still-productive generator. Add a test where the only feasible spot is more than 3 m from the room centre.

## Should-fix

### S1. WALL items without an explicit wall only ever try one wall
`candidates.ts:268-272`. When `against`/`centeredOn: wall` is absent, `nearestMountWall(walls, preferred, preferred, width)` picks one wall (nearest to the room or zone centre, lowest index on ties) and all samples are on that wall. If it is blocked, the item reports `BLOCKED`/`NO_WALL` although other walls are free. Reproduced: 5x4 room, two wide fixed items along walls 0 and 2, a TV request with no relation: `BLOCKED` while walls 1 and 3 are empty. Suggest iterating walls in a deterministic order (distance from preferred, then index), within the same candidate budget, honouring `facing` if given.

### S2. Relation errors are not attributable; one bad relation fails every request with the same reason
`solve.ts:124-127, 186-198` and `relations.ts:174-235`. `validateLayoutRelations` returns bare codes (`UNKNOWN_ITEM`, `NO_SUPPORT`, ...) without the item that caused them, and `invalid()` marks every request with one reason (for example all requests become `NO_SUPPORT` because one lamp lacks a host). AI-04 needs to know which relation to repair or drop. Return `{code, itemId}` and set the reason only on the offending requests (others `INVALID_RELATION` or a distinct "not evaluated" reason), keeping the closed enum and no free text.

### S3. `beside` left/right convention is undefined and the tests are tautological
`candidates.ts:44-50`, `scoring.ts:255-272`. `right` is mapped to +local X (`cos, -sin`). With front at +Z and Y up (right-handed), +X is the right-hand side of someone standing in front of the object looking at it, but it is the LEFT of the object's own occupant (a person lying in a bed whose head is at the back wall). The solver, `besidePoint` and the tests all use the same formula, so they cannot detect a flipped convention. Decide and document one definition (recommend "from the viewer in front of the item", since LLM prompts and users describe rooms that way), and add one test with a hand-computed expected coordinate that does not call the same formula.

### S4. Tests do not cover the risky paths found above
- No test with about 40 items or any timing bound (M1); fixtures are 3 to 5 items.
- No test where a requested, already-overlapping existing item is moved (M2).
- No test for sampling coverage in a large room or an off-centre zone (M3).
- "Bounded completion" is asserted with a 4x4 m room and a handful of items (38 ms), which does not exercise the 512/32,768 budgets or the room-size guard.

### S5. `layoutUnreachableOpenings` is exported publicly but duplicates the validator obstacle rule
`index.ts:3`, `solve.ts:57-82`. It re-implements the validator's walkway obstacle selection (floor non-rug items, effective captured obstacles, structures). It matches today, but a future validator change will silently diverge. Prefer exporting the obstacle builder from `validation.ts` and reusing it (or deriving the result from the validator's single walkway call, see M1).

## Nits

- `solve.ts:86`: `structuredClone(input.scene)` runs before input validation, so a non-cloneable scene throws instead of returning `INVALID_INPUT`; `invalid()` also assumes `input.requests` is an array. Validate shape first.
- `relations.ts:111-141`: in zod 4 the `.max()` array checks run after element parsing, so a huge `relations` array from the model is fully parsed before rejection. Add an `Array.isArray(...) && length <= 64` pre-check in `solveLayout` (the API layer should also cap JSON size).
- `solve.ts:343-358`: `readyRoots` is sorted once per pass and dependants whose dependency is placed later in the same pass wait for the next pass. This is deterministic and acceptable, but a large-area dependant can end up after smaller independent items. Document it or re-sort after each placement.
- `scoring.ts:358`: the first score component is a constant 0 ("hard relation satisfaction"), so the lexicographic comment in the spec is not literally what is ranked; the hard relations are enforced by candidate generation. Either drop the slot or compute it.
- `solve.ts:116-121`: `unlitFixtureItemIds` includes every unlit fixture in the scene, not only requested ones; the spec says "requested fixture ids". Probably fine, but the doc should say so.
- A curtain on a rail (standoff 0.22 m) always leaves a `WALL_ITEM_DETACHED` warning in `validation` (not in `unsafeCodes`). This matches existing editor behaviour; mention it so AI-04 does not treat it as a solver failure.
- `solve.ts:269-277` / `unsafeCodes` does not include `WALL_ITEM_DETACHED` or `ANCHOR_NO_LONGER_ALLOWED`; new AI items can only produce these via the saved-id exemption, which is the intended behaviour.

## What I checked and found correct

- Rotation and footprints: `footprintCorners` local axes, `placedItemRotationY` for WALL items, `atan2(nx, nz)` front direction, per-probe `normalExtent`/`alongExtent` (centre at origin), `wallMountPoint` depth/width semantics, curtain position via `curtainOnRail`, ceiling `ceilingElevationAt - height`.
- Wall indices: solver rejects CW polygons instead of reversing; schema documents CCW; indices in relations, openings, wall items, and rails all refer to the input polygon edges. The validator's `ensureCounterClockwise` is the identity for accepted rooms.
- WARNING-only geometry: DOOR_SWING is a BLOCK; DOOR_CLEARANCE, ITEM_OVERLAP, CAPTURED_OVERLAP, WALKWAY_CLEARANCE, WALL_TOO_SHORT and CURTAIN_NOT_ON_WINDOW are rejected as new issues, and the explicit reachability check uses the same obstacle rules as the validator (modulo M2's exemption bug). Rug and table/chair exceptions are preserved. Non-floor pairs are checked by the extra volume pass with vertical overlap, and recessed guests are excused correctly.
- Fixed manual items: unrequested items are never touched (same object references); a requested MANUAL item without `allowMoveManual` becomes `FIXED_ITEM`; a failed relocation leaves the original in place; hosts with fixed or unrequested guests are `FIXED_ITEM`; group trials restore the whole group.
- Determinism and purity: no `Math.random`/`Date`, lexical tie-breaks, stable ordering of results by request order, inputs are not mutated (tested with a deep freeze).
- Dependency handling: cycles detected per member, dependants become `DEPENDENCY_UNPLACED`, soft `facing` never creates a cycle, termination guaranteed by the `progressed` guard.
- Prompt-injection surface: relations are strict zod objects with bounded ids/arrays; results use a closed reason enum and validator issue codes only; no model text is echoed.

## Verdict

Request changes. Fix M1 (runtime), M2 (baseline exemption) and M3 (sampling coverage) before AI-03 is wired into the API; S1 and S2 are strongly recommended in the same pass because AI-04 depends on actionable failure reasons.

## Fixes applied

Date: 2026-10-29. All changes are in `packages/scene-engine/src/layout/**`, plus an internal refactor of
`packages/scene-engine/src/walkway.ts` (exported `walkwayClearance` keeps identical behaviour, proven by
`src/walkway.test.ts` against a transcription of the old raster) and the AI-03 spec.

### Measured before and after

Scenario definitions are in `layout/performance.test.ts` (rectangular room with one door on wall 0 and one
window on wall 1, no relations unless stated). Same machine (Apple silicon), node via vitest, no other load.
"Before" was measured by running the same test file against a copy of the unfixed code.

| Scenario | Before | After |
| --- | --- | --- |
| 40 small (0.5x0.5) floor items, 10x8 m | 26 placed, 114.7 s | 40 placed, about 0.37 s |
| 40 large (1.6x0.9) floor items, 12x10 m | 5 placed, 137.7 s | 40 placed, about 0.57 s |
| 40 small items, half with `against`, 10x8 m | 40 placed, 130.2 s | 40 placed, about 0.31 s |
| 8 items of 1.4 m in a 3x3 m room (floor genuinely full) | `SEARCH_LIMIT`, 4.8 s | `NO_FIT`, about 0.01 s |
| 64 requests that cannot fit (9x7 m in 12x10 m) | not measured (minutes) | 1 placed, about 0.45 s |
| the six template fixture tests | 3.8 to 4.6 s each | 8 to 32 ms each |

Targets were 40 items in 10x8 under 3 s and 40 large items in 12x10 under 6 s: met by a factor of 8 to 10.
The regression tests allow 10 s / 15 s budgets (explicit per-test timeouts of 20 s / 30 s, commented in the
file) so a loaded runner does not flake. Every other test in the package is under 0.6 s.

### Finding to fix

- **M1 runtime.** Cause and fix, in order of payoff:
  1. The walkway raster was run twice per trial and rebuilt from scratch. `walkway.ts` now exposes
     `createWalkwayGrid`: the obstacle-independent mask (inside polygon, away from walls) is built once, each
     obstacle contributes a cached list of blocked cells (per placed-item object via a `WeakMap`), and the
     flood fill uses an index queue instead of `Array.shift`. The solver validates trials with
     `skipWalkway: true` and uses this cached raster for the single explicit reachability check.
  2. The raster is skipped when the candidate cannot change reachability (anything except a non-rug FLOOR item;
     the retained scene is already known to be reachable because obstacles are only ever removed from it).
  3. Early exit: candidates arrive best-first, a perfect score (zero residual, facing and clearance deficit)
     is taken at once and otherwise at most 8 admissible alternatives are compared (previously all 512).
  4. Cheap exact pre-filter before `validateScene` for FLOOR candidates (room boundary, solid overlap with the
     table/chair exception left to the validator, captured-obstacle overlap). Pre-filtered candidates do not
     use the 512-validation budget. Baseline and final results still use the validator's own walkway search
     and `layoutUnreachableOpenings`, so the returned `validation` is unchanged.
  5. Budgets: the 512/32,768 limits now count fully validated trials; generation has its own 16,384 bound;
     new `LAYOUT_LIMITS.cost = 3,000,000` (items squared per validation, plus raster size for obstacle-adding
     trials) bounds wall time (about 2 microseconds per unit; the 40-item scenarios use 125k to 200k units).
  - Tests: `performance.test.ts` (4 timing/coverage tests plus the NO_FIT/SEARCH_LIMIT and off-centre cases) and
    `walkway.test.ts` (grid vs reference raster).
  - Not done: validating only the candidate and its neighbours instead of the whole scene
    (`validateScene` is about 1.7 ms at 40 items, 59 ms at 256), because the cost budget and pre-filter already
    bring the scenarios far under target and a partial validation would duplicate validator rules.
- **M2 baseline exemption.** A baseline warning is now tolerated only while every item it names is still the
  untouched original object (identity check against the cloned input). A moved or newly placed item must be
  warning-free, including `CAPTURED_OVERLAP` and `DOOR_CLEARANCE` keys. Tests: the review's reproduction (moved
  A, fixed B) and a door-clearance variant that the pre-filter cannot mask (verified to fail with the old
  exemption restored), a requested item left untouched when no clean spot exists, and a check that an
  unrelated a/b baseline overlap is still tolerated while a new item is placed.
- **M3 sampling.** The floor grid is centred on the preferred point (zone centre when a zone is named), visits
  the zone's own cells first and then the whole floor by distance (Chebyshev rings, sorted within each ring),
  and tries the two footprint-distinct quarter turns everywhere before the half-turn mirrors. `NO_FIT` means
  the generator was exhausted and only geometric collisions were seen; `SEARCH_LIMIT` only when a bound cut a
  still-productive search (the generator reports truncation through its return value). Tests: 40 items in 10x8
  m now all placed (before 14 in the review's run and 26 in mine), an item whose only free floor is more than
  3 m from the room centre, a zone in a far corner, `NO_FIT` for a full room, `SEARCH_LIMIT` for a budget cut
  versus `BLOCKED` when the generator is exhausted.

### Should-fix

- **S1.** WALL items without a wall try every wall: the `nearestMountWall` choice first (or, with `facing`,
  the wall whose normal points at the target), then by distance and index; walls shorter than the item are
  skipped. Test: TV with two tall fixed items along walls 0 and 2 is placed on wall 1 or 3.
- **S2.** `layoutRelationErrors` returns `{code, itemId, requestIndex, relationIndex}`; `validateLayoutRelations`
  keeps its code-only signature. `LayoutResult.relationErrors` carries them and only the offending request gets
  the specific reason; others get `INVALID_RELATION` / `RELATION_NOT_EVALUATED`. Document-level problems
  (count, zone outside) have null attribution and fail all requests.
- **S3.** Convention fixed as "right-hand side of a viewer in front of the target, looking at it" (the existing
  `+local X` mapping was already this, so no behavioural change). Documented in the schema JSDoc and
  `.describe()` and in the spec; tested at `rotationY` 0, PI/2 and PI with coordinates computed by hand
  (for example target (2, 2), widths 1.0 and 0.5, gap 0.1: right is (2.85, 2) at rotation 0 and (2, 1.15) at
  PI/2).
- **S4.** Covered by the tests above (40-item timing, moved-and-overlapping item, large room and off-centre zone).
- **S5 (not done).** `layoutUnreachableOpenings` and the cached raster still re-state the validator's obstacle
  rule; baseline and final results are cross-checked against the validator's own walkway search, so a future
  divergence would surface as a rejected final scene rather than a silent difference. Extracting the obstacle
  builder from `validation.ts` was outside the allowed file list.

### Nits taken

- A non-cloneable scene and an oversized `relations.items` array now return `INVALID_INPUT` instead of throwing
  or parsing thousands of elements (test: "untrusted input shape").

### Verification

`pnpm --config.verify-deps-before-run=false --filter @keyif/scene-engine typecheck` clean; whole-package
`vitest run`: 41 files, 722 tests passed; `pnpm exec eslint packages/scene-engine --max-warnings 0` clean;
`... --filter @keyif/scene-engine build` succeeds.


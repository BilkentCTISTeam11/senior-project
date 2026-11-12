# AI-29 step 3a results (flag `AI_SEATING_GROUPS`): ghost fix on every fallback, dining group

Offline scripted FakeAi, real pipeline, 25 scenes (24 fixtures + a-capture-1), no live calls. Arms: A = flag off, B = flag on with generator off (ghost fix only), C = flag on.
Reproduce: `cd apps/api && TSX_TSCONFIG_PATH=test/placement-bench/tsconfig.json node --import tsx test/placement-bench/arms-step3.ts --run-id <id> --ref <ref-id>`
Rating sheets (arm C results, 3-way control: A and B are in `results-A-full.json` / `results-B-full.json` in the same folder):
`out/placement-bench/ai29-step3a-r1/index.html`, `out/placement-bench/ai29-step3a-r2/index.html`. Reference run at HEAD d974e6f9: `out/placement-bench/ai29-step3-pre`.

## Re-verified diagnosis (before coding)

a-bedroom / a-small-bedroom: flag on gave FALLBACK NO_SEATING and `arrangeAndSolve` ran `plain()` (no `dropMovedGhosts`); arm B (ghost fix only) differed from arm C in the pre run for both, and equals arm A's result for b-bedroom / b-small-bedroom. Confirmed: not a missing group. a-dining-office / b-dining-office are a genuine missing group.

## Commit 1 (d5d558cb): ghost fix on the flag-on rearrange fallback

`!plan.committed` (NO_SEATING and every generator reason code or error) now runs `arrangeAndSolveCore` with the ghost-fix option instead of `plain()`. Not changed on purpose: the ALREADY_GOOD result and the final "all candidates failed" fallback still return today's result (arm A, so living direct-use scenes stay byte-identical); `arrangeFullRoom` has no moved items, so the ghost fix does not apply; the `!allowMoveManual` branch has no moved items either.

Run `ai29-step3a-r1` (ref ai29-step3-pre), HEAD d974e6f9.

| Scene | Flow | Room | Rated | Arm C outcome | Mandatory A -> C | BLOCK | Placed | Path m | Window-blocked seats | C vs A | C vs B | C vs ref |
|---|---|---|---|---|---|---|---:|---:|---:|---|---|---|
| a-owner | A | LIVING | unusable | COMMITTED | PASS -> PASS | - | 1.00 | 0.6 | 0 | CHANGED | diff | same |
| a-narrow | A | LIVING | small-fix | COMMITTED | PASS -> PASS | - | 1.00 | 0.9 | 1 | CHANGED | diff | same |
| a-wide | A | LIVING | unusable | COMMITTED | PASS -> PASS | - | 1.00 | 0.9 | 0 | CHANGED | diff | same |
| a-bedroom | A | BEDROOM | small-fix | FALLBACK NO_SEATING | PASS -> PASS | - | 1.00 | 0.9 | 0 | CHANGED | same | CHANGED |
| a-small-bedroom | A | BEDROOM | direct-use | FALLBACK NO_SEATING | FAIL -> PASS | - | 1.00 | 0.8 | 0 | CHANGED | same | CHANGED |
| a-dining-office | A | OFFICE | small-fix | FALLBACK NO_SEATING | PASS -> PASS | - | 1.00 | 0.9 | 0 | CHANGED | same | CHANGED |
| a-partly-furnished | A | LIVING | small-fix | COMMITTED | PASS -> PASS | - | 1.00 | 0.9 | 0 | CHANGED | diff | same |
| a-irregular | A | LIVING | direct-use | ALREADY_GOOD | PASS -> PASS | - | 1.00 | 0.9 | 0 | same | same | same |
| a-balcony | A | LIVING | unusable | COMMITTED | PASS -> PASS | - | 1.00 | 0.9 | 0 | CHANGED | diff | same |
| a-inward-door | A | LIVING | direct-use | ALREADY_GOOD | PASS -> PASS | - | 1.00 | 0.9 | 0 | same | same | same |
| a-outward-door | A | LIVING | direct-use | ALREADY_GOOD | PASS -> PASS | - | 1.00 | 0.9 | 0 | same | same | same |
| a-cannot-fit | A | BEDROOM | unusable | FALLBACK NO_SEATING | FAIL -> FAIL (proposalProduced,openingAccess) | DOOR_SWING,OPENING_FRAME_COLLISION,ROOM_BOUNDARY | 0.00 | 0.0 | 0 | same | same | same |
| b-owner | B | LIVING | unusable | COMMITTED | PASS -> PASS | - | 1.00 | 0.9 | 0 | CHANGED | diff | same |
| b-narrow | B | LIVING | direct-use | COMMITTED | PASS -> PASS | - | 1.00 | 0.9 | 0 | CHANGED | diff | same |
| b-wide | B | LIVING | unusable | COMMITTED | PASS -> PASS | - | 1.00 | 0.9 | 0 | CHANGED | diff | same |
| b-bedroom | B | BEDROOM | direct-use | FALLBACK NO_SEATING | PASS -> PASS | - | 1.00 | 0.9 | 0 | same | same | same |
| b-small-bedroom | B | BEDROOM | direct-use | FALLBACK NO_SEATING | PASS -> PASS | - | 1.00 | 0.8 | 0 | same | same | same |
| b-dining-office | B | OFFICE | small-fix | FALLBACK NO_SEATING | PASS -> PASS | - | 1.00 | 0.9 | 0 | same | same | same |
| b-partly-furnished | B | LIVING | unusable | COMMITTED | PASS -> PASS | - | 1.00 | 0.9 | 0 | CHANGED | diff | same |
| b-irregular | B | LIVING | direct-use | ALREADY_GOOD | PASS -> PASS | - | 1.00 | 0.9 | 0 | same | same | same |
| b-balcony | B | LIVING | small-fix | ALREADY_GOOD | PASS -> PASS | - | 1.00 | 0.9 | 0 | same | same | same |
| b-inward-door | B | LIVING | direct-use | ALREADY_GOOD | PASS -> PASS | - | 1.00 | 0.9 | 0 | same | same | same |
| b-outward-door | B | LIVING | direct-use | ALREADY_GOOD | PASS -> PASS | - | 1.00 | 0.9 | 0 | same | same | same |
| b-cannot-fit | B | BEDROOM | unusable | FALLBACK NO_SEATING | FAIL -> FAIL (openingAccess) | - | 0.50 | 0.0 | 0 | same | same | same |
| a-capture-1 | A | LIVING | unusable | COMMITTED | PASS -> PASS | - | 1.00 | 0.8 | 0 | CHANGED | diff | same |

- Mandatory pass: A 22/25, B 23/25, C 23/25. New BLOCKs: A 0, B 0, C 0.
- Window-blocked seats (sum over scenes): A 1, C 1.
- Owner-rated direct-use scenes (10) changed C vs A: a-small-bedroom, b-narrow; vs ref: a-small-bedroom.
- Scenes changed C vs ref: a-bedroom, a-small-bedroom, a-dining-office.
- Flag off vs stored F0 baseline: 25 compared, all identical.
- Determinism (arm C): all scenes replay identically.

Verdict (r1 vs pre): living scenes and all owner-rated direct-use scenes unchanged (identical item poses); changed: a-bedroom, a-small-bedroom, a-dining-office (all rearrange NO_SEATING). Arm C now equals arm B on every non-living scene. a-small-bedroom goes FAIL -> PASS (proposalProduced), placed 1.00; a-bedroom still PASS. a-cannot-fit unchanged (still FAIL, 3b scope). Flag off identical to F0.

## Commit 2: dining group generator (scene-engine `diningArchetypes.ts`, wiring in `seating-group.ts` / `pipeline.ts`)

- Generator: table (`yemek-masasi`) + 2..8 chairs (`sandalye`) + optional single rug. Enumerates table centre (20 cm grid plus flush-to-wall spots) x turn x chair pattern (long sides A/B, short ends, mirrored), chairs 6 cm from the table edge, evenly spread. Hard gates: inside room and clear of fixed items, 0.6 m pull-out behind every chair, walkway raster >= 0.6, real `validateScene` (door swing, opening frames). Cost terms in the trace per candidate: symmetry, endChairs, crowd, facing, overlap, frontGap, pullout (0.75-0.9 ideal), centring (free-floor centroid), axis, rug (table + 0.6 m), windowBlock (shared function with the seating generator), doorSwing, path. Informational notes (never a fallback): TABLE_AGAINST_WALL, PULLOUT_TIGHT, CHAIRS_ASYMMETRIC, RUG_SHORT, RUG_LEFT_TO_SOLVER. Reason codes: NO_DINING, CHAIR_COUNT (outside 2..8), LOCKED_OR_UNSUPPORTED, INVALID_ROOM, INVALID_INPUT, NO_FEASIBLE_CANDIDATE, plus MIXED_GROUPS (planner: living seating and a dining table requested together, falls back).
- Wiring: a dining table among the requested items routes `planSeatingGroup` to the dining planner; FULL_ROOM builds virtual table/chairs/rug (only when no living seating). Candidate retry (max 3), fallback reasons and the trace work as for seating. `SeatingRecord` gets `group` and `notes`.
- Gate (owner rule, added in this step): for rearrange the input layout AND today's solver result are scored with the dining cost and hard gates. The keeper is the cheapest valid layout within the margin (5) of the best candidate (ties: input). Solver keeper = ALREADY_GOOD (arm A result); input keeper = the input poses of the group are committed (`INPUT_KEPT`, `committedRank` 0) and the rest is solved around them; no keeper = best candidate. A rearrange result is therefore never worse than a valid input under the group cost. FULL_ROOM has no input layout: only today's solver result is judged.
- No bedroom or work archetype: the bench shows no evidence that they are needed (b-bedroom and b-small-bedroom are direct-use; a-bedroom is fixed by the ghost fix alone).
- Per-scene tuning: none. One constant set; the 20 cm grid and the 0.4 end-chair cost were fixed from the unit tests (a 4-chair table preferring two end chairs) before the bench.

Run `ai29-step3a-r2` (ref ai29-step3a-r1), HEAD d5d558cb.

| Scene | Flow | Room | Rated | Arm C outcome | Mandatory A -> C | BLOCK | Placed | Path m | Window-blocked seats | C vs A | C vs B | C vs ref |
|---|---|---|---|---|---|---|---:|---:|---:|---|---|---|
| a-owner | A | LIVING | unusable | COMMITTED | PASS -> PASS | - | 1.00 | 0.6 | 0 | CHANGED | diff | same |
| a-narrow | A | LIVING | small-fix | COMMITTED | PASS -> PASS | - | 1.00 | 0.9 | 1 | CHANGED | diff | same |
| a-wide | A | LIVING | unusable | COMMITTED | PASS -> PASS | - | 1.00 | 0.9 | 0 | CHANGED | diff | same |
| a-bedroom | A | BEDROOM | small-fix | FALLBACK NO_SEATING | PASS -> PASS | - | 1.00 | 0.9 | 0 | CHANGED | same | same |
| a-small-bedroom | A | BEDROOM | direct-use | FALLBACK NO_SEATING | FAIL -> PASS | - | 1.00 | 0.8 | 0 | CHANGED | same | same |
| a-dining-office | A | OFFICE | small-fix | COMMITTED | PASS -> PASS | - | 1.00 | 0.9 | 0 | CHANGED | diff | CHANGED |
| a-partly-furnished | A | LIVING | small-fix | COMMITTED | PASS -> PASS | - | 1.00 | 0.9 | 0 | CHANGED | diff | same |
| a-irregular | A | LIVING | direct-use | ALREADY_GOOD | PASS -> PASS | - | 1.00 | 0.9 | 0 | same | same | same |
| a-balcony | A | LIVING | unusable | COMMITTED | PASS -> PASS | - | 1.00 | 0.9 | 0 | CHANGED | diff | same |
| a-inward-door | A | LIVING | direct-use | ALREADY_GOOD | PASS -> PASS | - | 1.00 | 0.9 | 0 | same | same | same |
| a-outward-door | A | LIVING | direct-use | ALREADY_GOOD | PASS -> PASS | - | 1.00 | 0.9 | 0 | same | same | same |
| a-cannot-fit | A | BEDROOM | unusable | FALLBACK NO_SEATING | FAIL -> FAIL (proposalProduced,openingAccess) | DOOR_SWING,OPENING_FRAME_COLLISION,ROOM_BOUNDARY | 0.00 | 0.0 | 0 | same | same | same |
| b-owner | B | LIVING | unusable | COMMITTED | PASS -> PASS | - | 1.00 | 0.9 | 0 | CHANGED | diff | same |
| b-narrow | B | LIVING | direct-use | COMMITTED | PASS -> PASS | - | 1.00 | 0.9 | 0 | CHANGED | diff | same |
| b-wide | B | LIVING | unusable | COMMITTED | PASS -> PASS | - | 1.00 | 0.9 | 0 | CHANGED | diff | same |
| b-bedroom | B | BEDROOM | direct-use | FALLBACK NO_SEATING | PASS -> PASS | - | 1.00 | 0.9 | 0 | same | same | same |
| b-small-bedroom | B | BEDROOM | direct-use | FALLBACK NO_SEATING | PASS -> PASS | - | 1.00 | 0.8 | 0 | same | same | same |
| b-dining-office | B | OFFICE | small-fix | COMMITTED | PASS -> PASS | - | 1.00 | 0.9 | 0 | CHANGED | diff | CHANGED |
| b-partly-furnished | B | LIVING | unusable | COMMITTED | PASS -> PASS | - | 1.00 | 0.9 | 0 | CHANGED | diff | same |
| b-irregular | B | LIVING | direct-use | ALREADY_GOOD | PASS -> PASS | - | 1.00 | 0.9 | 0 | same | same | same |
| b-balcony | B | LIVING | small-fix | ALREADY_GOOD | PASS -> PASS | - | 1.00 | 0.9 | 0 | same | same | same |
| b-inward-door | B | LIVING | direct-use | ALREADY_GOOD | PASS -> PASS | - | 1.00 | 0.9 | 0 | same | same | same |
| b-outward-door | B | LIVING | direct-use | ALREADY_GOOD | PASS -> PASS | - | 1.00 | 0.9 | 0 | same | same | same |
| b-cannot-fit | B | BEDROOM | unusable | FALLBACK NO_SEATING | FAIL -> FAIL (openingAccess) | - | 0.50 | 0.0 | 0 | same | same | same |
| a-capture-1 | A | LIVING | unusable | COMMITTED | PASS -> PASS | - | 1.00 | 0.8 | 0 | CHANGED | diff | same |

- Mandatory pass: A 22/25, B 23/25, C 23/25. New BLOCKs: A 0, B 0, C 0.
- Window-blocked seats (sum over scenes): A 1, C 1.
- Owner-rated direct-use scenes (10) changed C vs A: a-small-bedroom, b-narrow; vs ref: none.
- Scenes changed C vs ref: a-dining-office, b-dining-office.
- Flag off vs stored F0 baseline: 25 compared, all identical.
- Determinism (arm C): all scenes replay identically.

### a-dining-office and b-dining-office (arm C, run r2)

| Scene | Layout | Dining cost | Notes |
|---|---|---:|---|
| a-dining-office | input | 0.00 | valid, within margin; chairs 2.5 / 3.5 and 1.83 / 3.37 around the table at (3.0, 2.6) |
| a-dining-office | today's solver result | 11.84 | chairs bunched on x 3.0 / 3.6, fronts inside the table edge |
| a-dining-office | best candidate | 0.00 | same score as the input |
| a-dining-office | committed | input (INPUT_KEPT, rank 0) | bookcase (not a group member) is placed by the solver on the west wall |
| b-dining-office | today's solver result | 11.84 | |
| b-dining-office | committed | best candidate rank 1, score 0.00 | table (2.90, 2.45), chairs 2.45 / 3.35 at z 1.68 / 3.23, symmetric, pull-out >= 0.75 |

Both dining scenes changed versus r1 (the only changed scenes); all 23 other scenes (living, bedroom, cannot-fit, all owner-rated direct-use scenes) have identical item poses to r1. Fallback rate for eligible living scenes: 0 of the living scenes in the group-eligible set (unchanged: COMMITTED / ALREADY_GOOD only); non-living fallbacks left: bedrooms (NO_SEATING, ghost fix only, by design) and the two cannot-fit scenes. The 30% STOP line is not approached. Mandatory pass A 22/25, C 23/25 (a-small-bedroom now passes), new BLOCKs 0, determinism identical, flag off identical to F0.

### Visual read (Playwright screenshots of the r2 sheet, written by the implementing agent, not an owner rating)

- a-dining-office, input vs result: the result is now the input group (table centred in the room, two chairs per long side, mirrored, pull-out wide on both sides, door corner and window wall clear). The bookcase moved from the SW area to the middle of the west wall, rotated to face east, 0.16 m from the wall; reads as a sensible office/dining split but the bookcase is the solver's choice, not the generator's. Caveat: the table floats in the middle of a 6 x 5 m room, the rest of the floor is empty; the chairs are small against the 1.8 m table so gaps between them look wide.
- b-dining-office, from scratch: table centred slightly west of the room centre, symmetric 2 + 2 chairs (pitch 0.9 m), bookcase on the west wall facing east. Clean. Same caveat: lots of empty floor, no rug in the inventory.
- Visual caveats are picture-based expectations; no owner rating exists yet for the changed scenes.

## Limits and notes

- Dining group needs 2..8 chairs and one table; round tables are treated as rectangles (the catalogue has none); a bench or banquette is not modelled.
- Mixed rooms (living seating plus a dining table) fall back with MIXED_GROUPS (not in the bench).
- The seating-generator functions `windowBlockCost` and `pathWidth` are now exported from `seatingArchetypes.ts` (type-only parameter narrowing, same code).
- `packages/scene-engine/dist` is git-ignored: the api typecheck needs `pnpm build` in `packages/scene-engine` after this change.
- Extra A5 / model calls: none added by the generator; the existing candidate retry still costs at most 2 extra relations calls, and only when an attempt fails. Input-kept commits use one rest-solve (one relations call), like a committed candidate.
- Part 3b (does not fit) not started.

---

# AI-29 step 3b results (flag `AI_SEATING_GROUPS`): "does not fit"

Run `ai29-step3b-r1` (ref `ai29-step3a-r2`), base HEAD b85e2b10, same 25 scenes and arms A/B/C. Sheet (arm C, explanation text shown per unplaced item): `out/placement-bench/ai29-step3b-r1/index.html`; report fragment `out/placement-bench/ai29-step3b-r1/report.md`.
Reproduce: `cd apps/api && TSX_TSCONFIG_PATH=test/placement-bench/tsconfig.json node --import tsx test/placement-bench/arms-step3.ts --run-id ai29-step3b-r1 --ref ai29-step3a-r2`.

## What was built

- `apps/api/src/ai/propose/fit-argument.ts` (pure, no search over layouts). Every check is lenient toward "fits" (items shrunk 2 cm per side, 5 cm pose grid, windows ignored), so a claim is a proof that no layout exists:
  1. per item: any pose (rotation multiple of 90) inside the room? no -> `ROOM_TOO_SMALL`; any pose clear of the door swing and frame? no -> `WOULD_BLOCK_DOOR`; any pose also clear of the fixed items? no -> `NO_CLEAR_WALL`.
  2. total footprint: in importance order (bed 100 > wardrobe/sofa > nightstand 40 > lamp 20; `fitRank`), the footprints already accepted plus a 0.6 m2 walkway allowance (a 0.6 x 1 m strip, only with a door) must stay below free floor (room minus door swings minus fixed items); the item that would exceed it -> `ROOM_TOO_SMALL` (`byArea`).
  Only FLOOR-anchored, non-rug, non-curtain, non-code-placed items are screened; items that may sit on a wall/surface are never claimed.
- Behaviour (pipeline, flag on only): `screenFit` runs at the top of `arrangeAndSolve` (rearrange and FULL_ROOM). A claimed item leaves the request and, if it was a moved item, the working scene (its old pose is then no obstacle and no baseline BLOCK); the rest is placed by the unchanged paths. If nothing at all is left to place, the proposal is still returned (no `NOTHING_PLACED`) with the explanations.
- Service (flag on, rearrange only): a baseline blocked ONLY by items the argument proves unfit (every BLOCK names one of them) no longer throws `BASELINE_BLOCKED`; the pipeline handles it. A baseline blocked by anything else still throws. This is where the real `a-cannot-fit` used to die (the bench calls the pipeline directly and saw the solver's BASELINE_BLOCKED).
- Data in the proposal (extends the existing `unplaced` rows, nothing new invented): `reason` stays `NO_FIT`; new optional `fitReason` (`ROOM_TOO_SMALL | NO_CLEAR_WALL | WOULD_BLOCK_DOOR`, present only when the argument proved it) and `explanation { code, en, tr }`. Solver search failures (`NO_FIT/BLOCKED/WALKWAY_BLOCKED/NO_WALL/SEARCH_LIMIT`) get a plain `explanation` with code `NO_SPACE_FOUND` (not a "does not fit" claim). Flag off: none of these fields exist; the schema fields are optional so old receipts parse. No web file touched (the web interface types simply ignore the new fields until wired).

## Result

| Scene | Flow | Claim | Unfit item | Explanation (EN) | Placed | Owner rule | Mandatory A -> C |
|---|---|---|---|---|---:|---|---|
| a-cannot-fit | A | ROOM_TOO_SMALL | bed | The bed (1.72 x 2.14 m) does not fit in this room (1.5 x 2 m), in any orientation. | 0.50 (lamp) | MET | FAIL -> FAIL (openingAccess, rearrangeProductsAndCounts) |
| b-cannot-fit | B | ROOM_TOO_SMALL | bed | same | 0.50 (lamp) | MET | FAIL -> FAIL (openingAccess) |

TR text: "Yatak (1,72 x 2,14 m) bu odaya (1,5 x 2 m) hiçbir yönde sığmıyor."
Owner rule = proposal produced, the lamp (fits) is placed, every unplaced item has a reason and an explanation, no new BLOCK. Before: a-cannot-fit ended `BASELINE_BLOCKED` with no proposal and no text (FAIL, proposalProduced); b-cannot-fit listed the bed as bare `NO_FIT` (`ROOM_BOUNDARY`) without text.

- Scenes with a NO_FIT claim: exactly `a-cannot-fit` and `b-cannot-fit`. No other scene got a claim or any explanation (a-small-bedroom, b-small-bedroom, a-bedroom, b-bedroom, both dining scenes, all living scenes: none).
- Scenes changed C vs ref (r2): `a-cannot-fit` only (it now produces a proposal). All 24 other scenes have identical item poses to r2, including the 10 owner-rated direct-use scenes (changed C vs A: a-small-bedroom, b-narrow, unchanged from 3a; changed vs ref: none).
- Mandatory pass: A 22/25, B 23/25, C 23/25 (unchanged). New BLOCKs 0/0/0. Window-blocked seats A 1, C 1. Determinism: all arm C scenes replay identically. Flag off vs stored F0 baseline: 25 compared, all identical; arms A and B carry no `fitReason` or `explanation` on any scene.
- Fallback rate for group-eligible scenes: unchanged from 3a (STOP line 30% not approached).
- Tests: `fit-argument.spec.ts` (7: a-cannot-fit bed too small and lamp fits, a-small-bedroom set never unfit, door-swing, fixed-item, total-footprint importance order, rank, TR/EN text), `test/placement-bench/step3b.spec.ts` (6: both cannot-fit scenes flag on/off, small bedrooms never claimed, every-item-unfit returns a proposal), 3 new service tests (blocked only by an unfit item runs with flag on; flag off and a block naming another item still `BASELINE_BLOCKED`). Also run: `pipeline.spec.ts`, `propose.service.spec.ts`, `step2.spec.ts` (all green); api typecheck and eslint of the touched files clean. scene-engine untouched (no dist rebuild).
- Extra A5/model calls: none (the argument is pure; a fully unfit request makes no relations call at all).

## Honest caveats

- The two cannot-fit scenes still show FAIL on the bench's mandatory list, by design of the metrics, not of the owner rule: `rearrangeProductsAndCounts` fails in a-cannot-fit because the bed is (correctly) not in the proposed scene, and `openingAccess` fails in both because the solver puts the floor lamp mid-room (0.9, 1.0), which leaves the bench's 0.6 m entry access check unsatisfied although the validator and reachability checks pass. A corner pose for the lamp exists; improving the solver's choice for a wall-less lamp is not part of 3b. I did not change the metrics.
- Rearrange semantics: an existing item the argument proves unfit (a-cannot-fit's bed) is dropped from the proposed scene, because leaving it at its old out-of-room pose can only produce a BLOCK. Accepting that proposal in the editor would therefore remove the user's bed from the design; the UI wiring (not in this task) must show the explanation and ask before applying. The bed was already invalid in the user's own scene.
- The argument is a necessary-condition test for the room; it never says a layout exists. Items that fit individually but not together are only caught by the footprint-area check (needs the sum to exceed free floor minus 0.6 m2), so a tight room can still end with the solver's own plain `NO_SPACE_FOUND` explanation rather than a claim. Rooms with fixed items stored as wall/ceiling items, raised areas and captured objects are not obstacles in the argument (lenient).
- Playwright screenshots of the r1 sheet (a-cannot-fit, b-cannot-fit; written by the implementing agent, not an owner rating): the "Not placed, and why" block with the EN and TR sentence renders above the plans; the Result plan shows an empty 1.5 x 2 m room with the door swing and the lamp mid-floor, just in front of the swing arc; the Input plan shows the bed far larger than the room. The sheet header still says FAIL for both scenes (mandatory list above).
- The service-level change is covered by unit tests with a mocked baseline, not by a live request.

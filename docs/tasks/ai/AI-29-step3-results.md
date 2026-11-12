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

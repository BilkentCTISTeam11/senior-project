# AI-29 step 5: floor-lamp corner rule and minimal movement of non-group items

Base HEAD: 58c8d5f1. Offline FakeAi, real pipeline, no live calls. Flag `AI_SEATING_GROUPS` only.

## Diagnosis (step4-rug-r1, real pipeline)

- Floor lamp: the lamp's relation in the solver input is `{ item }` (no relation). Nothing pulls a free floor item toward a wall or a corner, so the solver's generic search leaves it on open floor: a-partly-furnished (5, 4.7) -> (3.62, 1.88), 2.65 m from the nearest corner, between TV unit and coffee table; b-partly-furnished (from scratch) (1.88, 1.62), 2.48 m from a corner. The input lamp in a-partly sat in the SE corner (both wall gaps 0.24 m).
- Spots: `spot` is a code-placed category (`CODE_PLACED`, `codeRelations`): moved spots are re-spread over the server zones round-robin, so the input arrangement is always replaced by a fixed grid (a-capture-1, and the same 16 spots in captures 2-4).

## Rules (new pure module `packages/scene-engine/src/layout/accentPlacement.ts`; `solve.ts`, `scoring.ts`, `seatingArchetypes.ts` untouched)

Called from the API as a post-pass (`ProposalPipeline.accentPass`) over every flag-on result that is COMPLETE/PARTIAL (committed, ALREADY_GOOD and fallback paths alike). Flag off: the wrapper returns the solver result before the pass, identical to F0.

(a) FLOOR LAMP (`lambader`, FLOOR, placed by this run, not a group member; skipped when no seat is placed). Candidates: solver pose, input pose (rearrange), every convex room corner (footprint 3 cm off both walls), 10/30 cm beside each seat end (also pushed against the nearest wall). Admissible = real `validateScene` (no new unsafe issue vs the solved scene), no non-floor volume overlap, all openings reachable at 0.6 m, and not inside a 0.5 m strip in front of any door/window. Cost (points, per-term in `seating.accents` of the trace):

| Term | Value |
|---|---|
| corner | 0 both wall gaps <= 0.25 m (footprint edge); 1.5 against one wall; 3 + min(gap,1) free-standing |
| seatDist | max(0, distance to nearest seat - 1.5 m), capped at 2 |
| tvUnit | 2 when within 0.6 m of a TV unit |

corner (free = 3+) outweighs seatDist (cap 2). Weights are generic constants chosen once, not tuned per scene.

(b) MINIMAL MOVEMENT (rearrange, moved items only): a lamp keeps its input pose when it is admissible and its cost <= (cheapest admissible candidate + 0.5 margin); ties go to the input. Deviation from the brief: the comparison is against the cheapest admissible candidate (a superset of the proposed pose), so a mid-room input does not beat an available corner. Ceiling spots in the input are put back at their input pose when admissible (all at once, else one by one; an invalid one keeps the solver pose). Nothing touches the A5 input or committed rows.

## Bench ai29-step5-r1 (30 scenes: 25 + 5 captures)

Comparison base: a fresh flag-on run at the same HEAD with the pass bypassed (`ai29-step5-base`), because 58c8d5f1 itself changes b-narrow vs ai29-step4-rug-r1.

| Scene | vs step4-rug-r1 | Detail |
|---|---|---|
| a-partly-furnished | changed (lamp only) | lamp (3.62,1.88) -> (5.00,4.70) = INPUT kept, cost 0 vs proposed 4, 0.71 m to corner vertex (2.65 before). Sofa/armchair/coffee untouched |
| b-partly-furnished | changed (lamp only) | lamp (1.88,1.62) -> (0.29,4.91) SW corner, cost 0 vs 4, 0.41 m to corner (2.48 before) |
| a-capture-1 | changed (16 spots) | all 16 spots back at input poses; armchair/seat swap not implemented |
| b-narrow | changed (4 items) | NOT from this step: identical to base at HEAD; caused by 58c8d5f1 (rug gate). Reported, not justified further |
| a-capture-2/3/4 | changed (16 spots each) | same spots restore (outside the 25) |
| b-capture-6 | changed (lamp) | (5.2,4.1) -> (0.15,8.06), 6.62 -> 0.21 m to corner; outside the 25 |
| other 19 of the 25 | unchanged | a-cannot-fit/b-cannot-fit lamps (0.9,1) untouched (no seat placed) |

Versus the pass-bypassed base at the same HEAD only a-partly, b-partly, a-capture-1..4 and b-capture-6 differ.

- Mandatory pass: 28/30 (23/25 in the original 25: same two expected failures a-cannot-fit, b-cannot-fit as before). New validator BLOCKs: 0 (`noNewHardViolation` true in all scenes).
- Flag off (`ai29-step5-off`): finalScene, unplaced and measurements identical to `f0-baseline-20261110` in all 25 stored scenes (5 captures have no F0 counterpart).
- Lamp positions (x,z; distance to nearest convex corner vertex): see the table above for a-partly, b-partly, b-capture-6; cannot-fit pair unchanged at (0.9,1.0), 1.17 m.
- Playwright screenshots of the sheet read for the three scenes: a-partly lamp stays in the SE corner; b-partly lamp in the SW corner (south of the TV unit, outside the door swing); a-capture-1 spots on the input grid.

## Verification

- `cd packages/scene-engine && pnpm exec vitest run --maxWorkers=2 src/layout/accentPlacement.test.ts` - 6 passed, <1 s. `apps/api` seating-group.spec + seating-gate.spec - 14 passed.
- tsc + eslint of scene-engine and api touched files clean; scene-engine dist rebuilt.
- Bench commands: `AI_SEATING_GROUPS=1 pnpm --filter @keyif/api bench:placement --run-id ai29-step5-r1` (also `-base`, `AI_SEATING_GROUPS=0 ... -off`). F0 markdown report restored after each run.

## Caveats

- Owner ratings are the only evidence; these changes are not certified until the sheet `out/placement-bench/ai29-step5-r1/index.html` is rated.
- b-partly lamp lands in a corner 1.25 m from the seats (no corner is adjacent in that room); a-partly keeps a corner 1.16 m from the sofa end.
- a-capture-1 armchair/seat swap not done. Wall-spot-beside-seat candidates and the tvUnit term are covered only indirectly by the benchmark (no scene selects them).
- The post-pass runs after the solver, so it never re-solves the rest; trace is attached only when a seating record exists.

# AI-29 step 2 results (FULL_ROOM, bench arms A / C)

Run: `ai29-step2-r1`. Offline scripted FakeAi, real pipeline, the 12 B-flow (FULL_ROOM) scenes. No live calls, no DB.
Arms: **A** = HEAD, flag off. **C** = `AI_SEATING_GROUPS=1`, generator on (virtual members, ALREADY_GOOD gate on today's solver result only).
Reproduce: `cd apps/api && TSX_TSCONFIG_PATH=test/placement-bench/tsconfig.json node --import tsx test/placement-bench/arms-step2.ts --run-id ai29-step2-r1`.
Sheet for the owner (arm C results, 3-way rating control): `out/placement-bench/ai29-step2-r1/index.html`.

## Summary

| Arm | Mandatory pass | New validator BLOCKs (sum) | coffeeOutsideComfort (living) | noGoodFocalSeat (living) | Product multiset vs A |
|---|---:|---:|---:|---:|---:|
| A | 11/12 | 0 | 3 | 0 | 0 |
| C | 11/12 | 0 | 2 | 1 | 0 |

- coffeeOutsideComfort, living scenes: A: b-owner, b-narrow, b-partly-furnished | C: b-owner, b-wide
- noGoodFocalSeat, living scenes: A: none | C: b-narrow

## Fallback rate (arm C)

- Eligible FULL_ROOM living scenes: 8; COMMITTED 4 (b-owner, b-narrow, b-wide, b-partly-furnished); ALREADY_GOOD 4 (b-irregular, b-balcony, b-inward-door, b-outward-door); FALLBACK 0 = 0%.
- Fallback reasons: none.
- Non-living scenes (never eligible): b-bedroom=FALLBACK NO_SEATING; b-small-bedroom=FALLBACK NO_SEATING; b-dining-office=FALLBACK NO_SEATING; b-cannot-fit=FALLBACK NO_SEATING.

## Per-scene, arm C

| Scene | Rated | Mandatory | BLOCK / WARNING | Seating outcome | Items | Placed | Path m | Coffee gaps m | Seat TV gap/angle | Flags (x coffee, F focal) |
|---|---|---|---|---|---:|---:|---:|---|---|---|
| b-owner | unusable | PASS | - / - | COMMITTED | 7 | 1.00 | 0.9 | 0.7, 0.35, 0.35 | ai-bowner000-s1-2:2.28m/0° ai-bowner000-s1-2:2.34m/0° | x |
| b-narrow | direct-use | PASS | - / - | COMMITTED | 4 | 1.00 | 0.9 | 0.42, 0.39 | ai-bnarrow00-s1:1.39m/0° | F |
| b-wide | unusable | PASS | - / - | COMMITTED | 6 | 1.00 | 0.9 | 0.35, 0.7, 0.63 | ai-bwide0000-s1-2:2.57m/0° | x |
| b-bedroom | direct-use | PASS | - / - | FALLBACK NO_SEATING | 4 | 1.00 | 0.9 | - | - |  |
| b-small-bedroom | direct-use | PASS | - / - | FALLBACK NO_SEATING | 3 | 1.00 | 0.8 | - | - |  |
| b-dining-office | small-fix | PASS | - / - | FALLBACK NO_SEATING | 6 | 1.00 | 0.9 | - | - |  |
| b-partly-furnished | unusable | PASS | - / - | COMMITTED | 6 | 1.00 | 0.9 | 0.35, 0.35 | ai-bpartlyfur-s1:2.32m/0° |  |
| b-irregular | direct-use | PASS | - / - | ALREADY_GOOD | 5 | 1.00 | 0.9 | 0.45, 0.45 | ai-birregular-s1:1.64m/0° |  |
| b-balcony | small-fix | PASS | - / - | ALREADY_GOOD | 5 | 1.00 | 0.9 | 0.45, 0.45 | ai-bbalcony0-s1:2.00m/0° |  |
| b-inward-door | direct-use | PASS | - / - | ALREADY_GOOD | 3 | 1.00 | 0.9 | 0.45 | ai-binwarddoo-s1:3.14m/0° |  |
| b-outward-door | direct-use | PASS | - / - | ALREADY_GOOD | 3 | 1.00 | 0.9 | 0.45 | ai-boutwarddo-s1:3.14m/0° |  |
| b-cannot-fit | unusable | FAIL (openingAccess) | - / - | FALLBACK NO_SEATING | 1 | 0.50 | 0.0 | - | - |  |

## Per-scene, arm A (HEAD)

| Scene | Rated | Mandatory | BLOCK / WARNING | Seating outcome | Items | Placed | Path m | Coffee gaps m | Seat TV gap/angle | Flags (x coffee, F focal) |
|---|---|---|---|---|---:|---:|---:|---|---|---|
| b-owner | unusable | PASS | - / - | - | 7 | 1.00 | 0.7 | 0.87, 0.45, 0.45 | ai-bowner000-s1-1:2.33m/14° ai-bowner000-s1-1:2.39m/14° | x |
| b-narrow | direct-use | PASS | - / - | - | 4 | 1.00 | 0.9 | 0.45, 0.1 | ai-bnarrow00-s1:1.75m/0° | x |
| b-wide | unusable | PASS | - / - | - | 6 | 1.00 | 0.9 | 0.39, 0.45, 0.45 | ai-bwide0000-s1-1:1.75m/0° |  |
| b-bedroom | direct-use | PASS | - / - | - | 4 | 1.00 | 0.9 | - | - |  |
| b-small-bedroom | direct-use | PASS | - / - | - | 3 | 1.00 | 0.8 | - | - |  |
| b-dining-office | small-fix | PASS | - / - | - | 6 | 1.00 | 0.9 | - | - |  |
| b-partly-furnished | unusable | PASS | - / - | - | 6 | 1.00 | 0.9 | 0.12, 0.45 | ai-bpartlyfur-s1:2.62m/0° | x |
| b-irregular | direct-use | PASS | - / - | - | 5 | 1.00 | 0.9 | 0.45, 0.45 | ai-birregular-s1:1.64m/0° |  |
| b-balcony | small-fix | PASS | - / - | - | 5 | 1.00 | 0.9 | 0.45, 0.45 | ai-bbalcony0-s1:2.00m/0° |  |
| b-inward-door | direct-use | PASS | - / - | - | 3 | 1.00 | 0.9 | 0.45 | ai-binwarddoo-s1:3.14m/0° |  |
| b-outward-door | direct-use | PASS | - / - | - | 3 | 1.00 | 0.9 | 0.45 | ai-boutwarddo-s1:3.14m/0° |  |
| b-cannot-fit | unusable | FAIL (openingAccess) | - / - | - | 1 | 0.50 | 0.0 | - | - |  |

## Owner-rated direct-use B scenes under arm C

- b-narrow: CHANGED (COMMITTED; mandatory PASS)
- b-bedroom: unchanged (identical item poses)
- b-small-bedroom: unchanged (identical item poses)
- b-irregular: unchanged (identical item poses)
- b-inward-door: unchanged (identical item poses)
- b-outward-door: unchanged (identical item poses)

Changed: b-narrow (1/6).

## Unusable (or small-fix balcony) B scenes under arm C

- b-owner: changed (COMMITTED)
- b-wide: changed (COMMITTED)
- b-partly-furnished: changed (COMMITTED)
- b-balcony: UNCHANGED (ALREADY_GOOD)
- b-cannot-fit: UNCHANGED (FALLBACK NO_SEATING)

## Flag off is byte-identical (arm A vs the stored F0 baseline run)

12 scenes compared field by field: all identical.

## Determinism (arm C, two runs per scene)

All scenes replay identically (finalScene, unplaced, measurements).

Metadata:

```json
{
  "runId": "ai29-step2-r1",
  "gitHead": "83f012a996d774a174a2c4487133d155969ef262",
  "capturedAt": "2026-11-12T10:59:43.232Z",
  "scenes": 12
}
```

## What changed (step 2)

- `seating-group.ts`: `virtualSeatingItems` / `withVirtual` (pure, unit-tested) build AI-origin virtual members (seating, one table, one rug, one TV unit with its hosted TV, or a lone floor/wall TV) at the room centre; `planSeatingGroup` gets `allowMoveManual` and the gate takes `extra` items (new items the solver placed outside the group, judged as fixed obstacles).
- `pipeline.ts`: `arrangeAndSolve` routes FULL_ROOM (flag on only) to `arrangeFullRoom`. Today's path runs first (its result is the fallback and the only ALREADY_GOOD candidate, margin 5). Virtual members are only the instances today's solver actually placed, so density drops (ROOM_FULL) are respected. The committed group becomes fixed poses (committed ids are removed from the A5 instances, so their relations vanish exactly as in step 1, and `relationsPrefixFor(intent)` applies to the rest); the rest is solved by the existing core on a base scene = existing items + committed items. Any generator reason, blocked/invalid rest-solve or a previously placed item lost in the rest-solve returns today's result with the reason in the trace. Flag off: `arrangeAndSolve` returns `plain()` before anything else (arm A identical to the stored F0 baseline, verified above). No scene-engine change.
- Bench: `test/placement-bench/arms-step2.ts` (arms A and C over the 12 B scenes; arm B is not meaningful here because the ghost fix needs moved items). Wiring test through the real pipeline: `test/placement-bench/step2.spec.ts`.

## Visual verdict (screenshots of `out/placement-bench/ai29-step2-r1/index.html`, arm C; written by the implementing agent, not an owner rating)

- b-owner (unusable today): U group (two sofas + armchair) around a centred table with a rug, TV unit on the west wall, group about 2.3 m from the TV, door corner clear. Reads as a designed group, but it floats mid-room with dead floor south and east; coffee gaps 0.7 / 0.35 / 0.35 (one flagged `x`, 0.7 m on the armchair side). Plausible direct-use, not certain.
- b-wide (unusable today): group centred in the upper half, TV unit on the south wall, 2.6 m seat-to-TV, rug under table and seat fronts. The right sofa half sits on the rug edge and is close to the window wall side; a wide empty band remains beside the group. Coffee gaps 0.35 / 0.7 / 0.63 (flagged `x`). Plausible direct-use, the empty floor is the weak point.
- b-partly-furnished (unusable today): sofa facing the TV unit (west wall) across the room, armchair south, lamp north, bookcase untouched in the SE corner (kept as obstacle). Clean and symmetric; no rug in the inventory; most of the room is still empty. Likely direct-use.
- b-balcony (small-fix today): ALREADY_GOOD, identical to arm A. TV unit on the south wall next to the balcony door, rug larger than the group and overlapping the sofa body (the same rug issue that made it small-fix). Not improved.
- b-narrow (direct-use today) CHANGED and is the one regression risk: the A layout (sofa and armchair, coffee gap 0.1 m to the armchair) is not evaluable by the gate (hard gate: a seat closer than 0.3 m to the table), so the generator replaced it. The new layout is tidy (coffee gaps 0.42 / 0.39) but the sofa is only 1.39 m from the TV edge in the 2.8 m wide room and the upper half of the room stays empty; `noGoodFocalSeat` now fires (was `coffeeOutsideComfort` in A). Owner should look at this scene first.
- Honest count: of the 3 unusable scenes (b-owner, b-wide, b-partly-furnished) I would expect the owner to rate 2 to 3 as direct-use, with b-wide and b-owner the doubtful ones. That is an expectation from pictures, not a rating.

## r2 (run `ai29-step2-r2`): window-front cost term

Trigger: owner feedback on b-narrow (from-scratch result of r1): a seat partly blocks the window; sliding it a little so the window front is open would make it direct-use. Cause: the generator had no cost for seating bodies covering a window.

Change (generator only, flag-off untouched): new soft cost term `windowBlock` in `seatingArchetypes.ts` (`worldCosts`, so it is in every candidate's `costs`/trace and in `evaluateSeatingLayout`). For each window: items taller than sill - 0.1 m that overlap the window span (+0.1 m each side) within 0.5 m of the wall count; covered share of the window width s; cost 0 if s = 0, up to 1 point while s <= 15%, else 3 + 3 * (s - 0.15) / 0.85 (3 to 6 points). Low items under the sill are free. Soft only: a room where every candidate blocks the window just ranks them. ALREADY_GOOD gate (`seating-group.ts`): the existing layout is scored with the same term, and a layout with `windowBlock >= 3` is not "already good" while the best candidate has less (if every candidate blocks, the gate decides by cost as before). Bench metric `windowBlockedSeats` (any seat taller than sill - 0.1 m overlapping the window span +0.1 m within 0.5 m of the wall, on the final scene) added to `arms.ts` rows and both result docs.

| Arm | Mandatory | BLOCKs | coffeeOutsideComfort | noGoodFocalSeat | windowBlockedSeats |
|---|---:|---:|---:|---:|---|
| A (flag off) r2 | 11/12 | 0 | 3 | 0 | 1 (b-wide) |
| C r1 (measured afterwards with the new metric) | 11/12 | 0 | 2 | 1 | 1 (b-narrow) |
| C r2 | 11/12 | 0 | 2 | 1 | 0 |

- Flag off is byte-identical to the stored F0 baseline (12/12 compared, no differences). Arm C is deterministic. Seating outcomes are the same as r1 in all 12 scenes.
- Changed vs r1 (arm C): only b-narrow. All other 11 scenes have identical item poses, including the other 5 owner-rated direct-use scenes. b-wide (the only scene where today's flag-off path blocks a window) has no blocked seat in C in both r1 and r2.
- b-narrow (screenshot of `out/placement-bench/ai29-step2-r2/index.html`, compared with r1): the group is mirrored. r1 had the sofa on the window (east) wall in front of the window; r2 has the sofa on the west wall facing east, the TV unit (low, under the sill) on the window wall, berjer south. Nothing taller than the sill stands in front of the window. Coffee gaps 0.42 / 0.39 and sofa-to-TV 1.39 m are unchanged, so `noGoodFocalSeat` still fires (1.39 m is below 1.5 m) and the upper half of the room is still empty. Caveats: the TV unit now clips the lower window edge and the TV wall is a window wall (existing `focalWall` glare cost, 1.5 points, was accepted by the ranking). Whether the owner now rates it direct-use is not known; this is a picture-based expectation, not a rating.

## r3 (run `ai29-step2-r3`): try the next candidate when the rest-solve fails

Same change as step 1 r7 (see `AI-29-step1-results.md`, section r7): up to 3 candidates in total on `BASELINE_BLOCKED`, `INVALID_INPUT` or a lost item, in `arrangeFullRoom` too; trace has `committedRank` and `attempts`. At most 2 extra relations (A5) calls per proposal, only when an attempt fails.

| Arm | Mandatory | BLOCKs | coffeeOutsideComfort | noGoodFocalSeat | windowBlockedSeats |
|---|---:|---:|---:|---:|---|
| A (flag off) r3 | 11/12 | 0 | 3 | 0 | 1 (b-wide) |
| C r3 | 11/12 | 0 | 2 | 1 | 0 |

- Flag off is byte-identical to the stored F0 baseline (12/12 compared, no differences). Arm C is deterministic.
- Changed vs r2 (arm C): none, all 12 scenes have identical item poses. Every COMMITTED scene commits rank 1 (`attempts [{1}]`), so no FULL_ROOM scene exercises the new path in the bench (it is covered by the pipeline unit test on b-owner). Fallback rate unchanged: 0 of 8 living scenes.

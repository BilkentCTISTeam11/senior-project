# AI-31 C1 / C2 / C6: coffee table, rug and glare advice (spec v2)

The architect reviewed v1 on 2026-11-24, and v2 applies every required change. v1's facts that the review corrected are listed at the end.

- Branch: `feat/ai-design-rules`.
- Bench baselines: `out/placement-bench/ai31-t7c` (active) and `ai31-t7c-shadow`, at commit aa42c77c.
- Delivery order: Part 1 (C6, C2b, C1), then Part 2 (C2a).
- Status: Part 1 implemented 2026-11-24 (C6, C2b, C1; uncommitted on `feat/ai-design-rules`). Bench diffs: active 0 and shadow 0 placement changes; `seating.orphanCoffee:active` changes s31-3 only (coffee table (3.375, 4.625) -> (2.25, 1.561)). Implementation notes: `placeOrphanCoffee` also takes an optional `allowMoveManual`, the dining table is inflated by 0.1 m like the chairs (the spec's 2.8 - 0.1 - 0.6 arithmetic), and C2b reports no oversize signal (a-capture-8 reads as 2 uncovered legs, undersize 0). Part 2 (C2a) is not started.
- Part 2 implemented 2026-11-24 (C2a + C2b oversize signal; uncommitted on `feat/ai-design-rules`), after an independent review. `designRules.rugNoTable` is set by `designRuleOptions()` only when `seating.rugCoversSeats` is active (the key is absent otherwise, so shadow and off are byte-identical). Bench `ai31-c4`: active (rule shadow) 0 placement changes and `seating.rugCoversSeats:active` 0 placement changes on all 54 scenes; a-capture-8 reads "rug left out, oversize reported" (rugOversizeM 0.065). Deviations from the spec text: (1) a rug is emitted only when one pose covers EVERY front leg within the limits, else it is left out; its generation cost is 0 and the 0.1 m^-1 centre pull only picks the pose (never added to the score), so a candidate is never worse than today; (2) the limits are the table case's oversize (> group + 0.3 m), 0.35 m on a seat, plus a 0.45 m per-side overhang and room fit; (3) on the existing-layout path an input no-table rug is charged 0.35 per uncovered leg only when the best generated candidate carries a rug (else 0), and one that breaks the same limits counts as left out (0); there is no `rugRule` signal; (4) Stage B retries a candidate without the rug when the group does not fit with it; `similarItems` compares only the ids present in both lists when the lengths differ (equal lengths unchanged), and the candidate sorts break score/tie ties toward more items so a rug-bearing twin wins; (5) a square rug has one turn and the oversize pre-check runs before any leg work; (6) `rugCoversSeats`: an axis that already fits keeps the rug's size in the fit text, and a rug oversize on one axis and undersize on the other gets one sentence (EN/TR) with `carryLongM` x `carryShortM`.
- Part 1 review fixes (2026-11-24, uncommitted): (1) C1 moves only a `sehpa` named in the request's placed/moved ids (the stand-alone AI-origin clause is gone) and is skipped for a targeted move; (2) the pass and the rule apply to room type LIVING (open plan) or unknown only (`rooms: ['LIVING']`; bedroom, office and the rest are skipped); (3) under a wall TV, floor furniture touching the TV wall is part of the wall (no NO_SPOT) and the 0.6 m gap is measured from its front; (4) WALL items hanging below table height + 0.1 m count as obstacles; (5) lane, gaps and chair/dining inflation are re-judged at every lateral offset; (6) after a move the pass refreshes `result.validation` and the unreachable list, and its outcome is a `SolvedArrangement.orphanCoffee` field that reaches the seating trace (a minimal `{ flag, orphanCoffee }` record when the run has none); (7) the rule shares the pass's `movableCoffee` guard (difference: no request ids, so a MANUAL sehpa moved this request is movable for the pass but not counted by the rule, and a non-MANUAL sehpa the request left fixed is counted by the rule but never moved); (8) C2b judges only the seats of the rug's group (within 0.5 m of the rug, transitively), picks the rug with the largest group (ties: lowest id) instead of n/a, and the advised size enlarges only the axis that falls short (a-capture-1 now reads 2.44 x 2.1 m). Deviation from the spec text: the dining table is inflated like the chairs, and `placeOrphanCoffee` takes `allowMoveManual` and `roomType`. The two new `itemDims.guard` allowlist entries fix the guard for the T7 lookups (`isDining`, `shapeOf` in `pipeline.ts`), which were already unlisted at HEAD.

## Facts (verified by the architect)

**s31-3** (flow B, FULL_ROOM, `arrangeFullRoom`)
- There is no seat: the kanepe slot is `NO_MATCH`.
- The dining group is committed.
- The `sehpa` (1.1 x 0.62) has no relation, and the solver puts it at (3.38, 4.62), about 0.07 m from the east chair.
- TV unit at z 0.21 with depth 0.42, so its front is at z 0.42.
- The table (1.6 x 0.9, turned) occupies x 1.8..2.7, z 2.8..4.4.
- The owner wants the coffee table between the TV and the table.

**a-capture-1..4 and b-owner**
- Rug 2.44 x 1.53 m.
- The bounding box of the front-leg points is 2.42 x 1.74, so the rug is 0.21 m too shallow.
- No position covers every front leg.

**a-capture-8**
- No coffee table.
- Every rug term in `scoreGroup` sits inside `if (T)`, and `materialise` emits the rug only when `g.table && ctx.table`. The rug is therefore not a committed member and the solver places it.
- Under the table-case hard limits the rug is oversized: 2.87 > groupH 2.5 + 0.3.

**Glare**
- `hitFraction` is 0.19999999999999998 for a-narrow, exactly 0.2 for a-capture-8, and 0.538 for h31-3.

**Explain text**
- `evaluate.ts` only calls `explain(m, 'en')`.

## Part 1

### C6: glare advice in the explain text

- In `tv.screenGlare` `explain`: when `Math.round(hitFraction * 100) >= 20`, append the advice "A blind or curtain on the window is advised." (TR: "Pencereye stor veya perde önerilir.").
- Thread a locale through `evaluateRules`: an optional `locale: 'en' | 'tr'`, default `'en'`, used by every rule's `explain`.
  - The bench and pipeline observer stay on `'en'`.
  - TR becomes reachable for the later chat-explanation work.
- No cost or placement change. The `rules[].explain` text in bench `results.json` will change for glare >= 20 % (among them a-narrow, a-capture-8, h31-3 and the 100 % captures). Placements stay byte-identical.
- Tests: update the `tv.test.ts` explain assertions. Check 0, 0.19, 0.19999999999999998, 0.2 and 0.54, in both locales.

### C2b: `seating.rugCoversSeats` (report-only rule, shadow)

- Post-hoc, on the final scene, independent of the generator.
- **Applies when:** there is a seating group (at least one SEAT slug) and exactly one `hali` within 0.5 m of the seats' footprint union.
- **Measure:**
  - Front-leg points per seat: ±0.35·w laterally, (depth/2 − 0.1) forward from the seat centre, in the seat frame.
  - `uncoveredLegs`: how many of those points lie outside the rug rectangle.
  - Leg bounding box `L` in the rug's own frame. For each of the two turns (rug width or depth along `L`'s long side), the shortfall is `max(0, Lx − rugX, Lz − rugZ)`.
  - `rugUndersizeM`: the minimum shortfall over the two turns. It is 0 when the rug is large enough.
  - Advised size: `ceil((L + 0.3 margin) / 0.1) * 0.1` per axis, capped by the generator's oversize rule (≤ group footprint + 0.3).
- **Cost:** `0.35 * uncoveredLegs`. It is report-only, so the cost is never fed back into placement.
- **Explain:**
  - "The rug is small for this group; a rug of about {X} x {Y} m would carry all front legs."
  - Otherwise, for `uncoveredLegs > 0` with `rugUndersizeM == 0`: "The rug could be moved to carry all front legs."
- **Registry:** `defaultMode: 'shadow'`, `needs: []`, `rooms: ['ANY']`. `measure` returns null when there is no seating group or no rug.
- **Tests:**
  - a-capture-1 reports `rugUndersizeM` ≈ 0.21 (0.15..0.3) and an advised size.
  - A unit test for a rug that is large enough but misplaced.
  - A unit test for the turn choice.

### C1: orphan coffee table post-pass (`seating.orphanCoffee`)

**Pure scene-engine function.**
- Add `placeOrphanCoffee(input: { room, scene, products, fixtures, ids: string[] }): { item: PlacedItem } | { reason: string }` in a new file under `packages/scene-engine/src/layout/`.
- `placeAccents` is the precedent: same validation helpers, same `baselineIssues` no-new-issue check.

**Pipeline call.**
- `arrangeAndSolve` calls it on the final scene right before `accentPass`, inside `seatingGroupsEnabled()`.
- It runs only when the rule mode of `seating.orphanCoffee` is `active`.
- In shadow, the rule only reports.
- It covers every return path: commit, ALREADY_GOOD, NO_SEATING and other fallbacks, and FULL_ROOM.

**Trigger.** All of these must hold:
- no SEAT-slug item in the final scene;
- a `sehpa` that was moved in this request or has AI origin, has no item whose `parentItemId` is that sehpa, and is not a MANUAL item when `allowMoveManual` is false;
- a TV: a `tv-unitesi` carrying a `televizyon`, or a wall TV. With several TVs, take the lowest id in lexical order.

**Position.**
- Axis: the TV unit's (or wall TV's) front normal through its centre.
- Long side of the table parallel to the TV wall.
- Near-edge gap from the table to the TV unit's front: at least 0.6 m.
- Gap from the table's far edge to the foreign footprint: at least 0.6 m. The foreign footprint is the union of the footprints of the dining table, the chairs (each inflated by 0.1 m) and any other FLOOR item on the axis.
- The feasible interval along the axis runs from the TV-side gap to the foreign-side gap. If there is no foreign item along the axis, the far limit is the room wall minus 0.6 m.
- **Choice:** the midpoint of the interval, snapped to a 0.05 m grid. Lateral offsets are tried in the order 0, +0.05, −0.05, +0.1, −0.1, ... up to ±0.3.
- **Acceptance:** the first pose that is inside the room, overlaps no solid item, is outside every door swing, adds no new `baselineIssues`, and keeps the walkway grid connected at 0.8 m (`layoutUnreachableOpenings` empty, every opening reachable).
- If no pose is accepted: `{ reason: 'ORPHAN_COFFEE_NO_SPOT' }` and the scene is unchanged.
- For s31-3: interval z ≈ 1.02..1.89 (table depth 0.62, near edge ≥ 0.42 + 0.6, far edge ≤ 2.8 − 0.1 − 0.6 = 2.1), so the centre is near z 1.45.

**Rule `seating.orphanCoffee`.**
- `defaultMode: 'shadow'` (changed to `active` on 2026-11-25 after the owner rated s31-3 "better"; see `AI-31-C4-C5-spec.md`).
- `measure` returns null when a seat exists, and otherwise gives `{ axisOffsetM, betweenTvAndForeign: 0 | 1 }`.
- `cost = axisOffsetM <= 0.3 && between ? 0 : 1 + axisOffsetM`.
- Explain: "The coffee table stands in front of the TV, between the screen and the dining group." on a pass. On a penalty, the text names the offset.

**Determinism.** Fixed grid and fixed candidate order. No `Date`, no randomness. The same scene always gives the same pose.

**Tests.** Scene-engine unit tests:
- the s31-3 geometry gives a centre z within 1.3..1.6 and x within 2.25 ± 0.05;
- a blocked axis gives `ORPHAN_COFFEE_NO_SPOT`;
- a door swing on the axis forces a lateral offset or NO_SPOT;
- a sehpa with children is skipped;
- a MANUAL sehpa with `allowMoveManual` false is skipped;
- a second identical call returns an identical pose.

Bench tests (with `AI_DESIGN_RULES_OVERRIDES=seating.orphanCoffee:active` plus `AI_DESIGN_RULES=active`):
- s31-3 passes the mandatory checks;
- the coffee table is on the axis and between the TV and the table;
- shadow leaves the placement unchanged and reports a penalty;
- flag off is unchanged.

**Flag-off identity.** The new code is reachable only under `seatingGroupsEnabled()` and an active rule mode. Test the off and shadow arms against `ai31-t7c-shadow` with a bench diff of 0 placement changes.

## Part 2

### C2a: rug position without a coffee table (flagged)

- **Option.** Behind a new `designRules.rugNoTable` option on `SeatingOptions`, set by `designRuleOptions()` when the rule `seating.rugCoversSeats` is active.
- **Generation.**
  - The no-table branch searches rug offsets on a 0.05 m grid within ±0.6 m of the leg bounding-box centre, for both turns.
  - It minimises the uncovered-leg cost (0.35 per leg) plus a 0.1 m⁻¹ tie-break toward the leg bounding-box centre.
  - It may not put the rug more than 0.35 m onto a seat body (`RUG_ON_SEAT_M`).
  - If the rug is oversized or no pose meets that limit, the rug is left out of the group. That is today's behaviour, so no candidate is ever rejected for the rug.
- **Data flow.** Store the chosen rug rectangle and turn in `Geom`. `materialise` emits the rug when one was chosen. `geomOfItems` / `existingRug` scores an existing no-table rug with the same soft term.
  - Under this option no `rugRule` gate signal is raised for a no-table rug. The owner decides that after rating.
- **Gate parity.** `evaluateSeatingLayout` goes through the same code.
- **C2b oversize signal (added after Part 1).** `seating.rugCoversSeats` gains `rugOversizeM`: per turn, the larger of how far the rug exceeds the group footprint + 0.3 m on each axis, minimum over the two turns, 0 when the rug fits. Explain text when `rugOversizeM > 0`: "The rug is larger than this group; a rug of about {X} x {Y} m fits it." (TR: "Halı bu grup için büyük; yaklaşık {X} x {Y} m bir halı uygun."). X and Y are the group footprint + 0.3, rounded down to 0.1. Report only.
- **Expectation for a-capture-8.** The rug is oversized by the generator rule, so the expected result is "rug left out, oversize reported by C2b", not "all legs on the rug".
- **Tests.**
  - Unit: a no-table U with a rug that fits gives all legs covered; an oversized rug is left out and the candidate is still produced.
  - Bench: diff active and shadow, and report any keep-input scene that flips.
- **Timing.** Seating generator `elapsedMs` at most baseline + 30 % on no-table-rug scenes (a-capture-8 baseline 267 ms), and unchanged elsewhere.

## Corrections to v1

- The coffee table in s31-3 has no relation.
- "Rug width < front span" was not a valid test; it is replaced by the 2-D leg bounding box per turn.
- The C2a centroid centring would have regressed a-capture-8.
- C6 `>= 0.2` missed a-narrow.
- `zones.ts` is not a valid foreign-footprint definition for C1.
- The C1 hook "after group commit" missed the ALREADY_GOOD and fallback paths.
- The TR text was unreachable without a locale parameter.

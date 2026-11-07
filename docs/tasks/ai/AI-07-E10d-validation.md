# AI-07 E10d validation: optional items yield in tight rooms

Spec: `AI-07-E10-spec.md` 4.5 (with sections 3, 7, 8, 9, 11; review `AI-07-E10-spec-review.md` findings 1, 6, 12, 14, Q1,
Q11; registered proxy in `AI-07-E10-replay.md`). Base `feature/ai-assistant` `9f50ed37` (E10b); uncommitted at the time of
writing. Implementation: Claude sub-agent. No paid call, no `pnpm install`, no DB access; nothing under
`apps/api/test/live/eval/out/` written; `judge-history/` untouched. Owner decision 1: optional low-priority non-rug FLOOR items
may yield as `ROOM_FULL` in tight rooms; light fixtures and essentials never yield.

**Summary: mechanism correct and safe, proxy gate missed.** T = 2 (pre-registered) stays. The hard-suite CRAMPED proxy moves
−3.4% / −3.7% (gate −30%), because cramped hard rooms are crowded by essentials and almost no p ≤ 2 items are placed. T = 3 is
not adopted: it breaks the ROOM_FULL and eval-essential gates. Every other E10d gate is met.

## Changes (`packages/scene-engine/src/layout`)

1. **New `yield.ts`.** It holds `YIELD_OPTIONS = { maxPriority: 2, walkwayM: 0.8, maxYields: 4 }` (frozen) and the pure post-pass
   `yieldOptional(input, result, budget, options)`:
   - **Trigger.** Either no `walkwayM` walkway between the openings (`walkwayClearance` over `layoutFloorObstacles`), or a
     use-zone intrusion pair between a yieldable item and an essential item (`useZoneOverlap` > `pairAreaM2`, not exempt by
     `useZoneExemptions`, at least one of them zoned; the same pair test as the `useZoneIntrusions` metric).
   - **Yieldable (3.3).** A placed request that is not essential, has priority ≤ T, is FLOOR-anchored, and is no rug, no light
     fixture and no existing scene item.
   - **Candidate order (Q1).** Priority ascending, then larger footprint, then item id.
   - **Dependents.** Surface guests, model and effective `beside`/`under`/`above`/`centeredOn`/kind-pair items, and group
     members, followed transitively. A candidate yields together with all of them, and only when every one is a non-essential
     request and no light.
   - **Accept.** The removal lifts the walkway, or removes a trigger pair. It may add no new trigger. The revalidated scene
     (`validateScene` with the solver's options plus the solver's layout-volume overlaps, `layoutUnreachableOpenings`) may have
     no new BLOCK and no new unreachable opening.
   - **Greedy loop.** At most `maxYields` yields; it stops when the trigger is gone.
   - **Budget.** Each trial and each revalidation is charged to `total` and `cost`. When the budget runs out the pass reports
     `skipped`.
   - **Report.** A yielded request becomes unplaced `ROOM_FULL` (`issueCodes: []`), the status becomes `PARTIAL` and lights are
     resolved again.
2. **`solveLayoutWith` (4.5.1, finding 1).** It now wraps `solveRetries`:
   `hasImportance(input) ? yieldOptional(input, winner, limits − winner.search, yieldOptions) : winner`. This covers every
   return path, so `COMPLETE` rooms are included. INVALID_INPUT and BASELINE_BLOCKED results pass through. The new sixth
   parameter `yieldOptions` (default `YIELD_OPTIONS`) is the T-calibration seam. It is not in the package index.
3. **`types.ts`.** `UnplacedReason` gains `'ROOM_FULL'` (already in the API's `UNPLACED_CODES`, `tr.json`/`en.json`; it is not
   in `REPAIRABLE`, and the receipt passes solver reasons through at `pipeline.ts:1080-1084`). `search.yielded?: { count,
   walkway, useZone, skipped? }` is set only when importance is present **and** the trigger fired.

Without importance the pass never runs: the result object is `solveRetries`' own, so it is byte-identical (gate below).

## Tests

- **New `yield.test.ts`, 19 tests.**
  - Full solves go through `solveTwice` and `reversed`. On a 5 x 1.6 m hall, a p2 armchair blocking the 0.8 m path in a
    `COMPLETE` input yields: `PARTIAL`, `ROOM_FULL`, `yielded {1, walkway 1}`, 0.8 m restored, validator ok, within
    `LAYOUT_LIMITS`.
  - A p3 armchair does not yield at T = 2 and does at T = 3 (seam).
  - An essential armchair never yields. Without fields the result has no `yielded` and equals the yield-off solve byte for byte.
  - Hand-built scenes through `yieldOptional`:
    - Items that never yield: an essential, a rug, a `lambader` fixture, an existing scene item (which also counts as essential
      for the trigger), and a SURFACE table lamp. The lamp also keeps its host from yielding.
    - A removal that fixes nothing is charged but not accepted, and no trigger leaves the result untouched.
    - Budget: `0/0` → `skipped`; `total: 1` → skipped before the revalidation.
    - A p2 console in an essential wardrobe's front strip yields (useZone), also with reversed requests. An intrusion between
      two optional items is no trigger.
    - An anchor yields with its non-essential `beside` guest as one yield and stays when the guest is essential.
    - `maxYields` 4 and 2 follow the priority → footprint → id order, and the order is independent of request/scene order.
- **Runs.**
  - `pnpm --filter @keyif/scene-engine test`: **49 files, 880 passed** (861 before). `tsc --noEmit` is clean. Dist rebuilt;
    the replay reports `dist/index.cjs` sha256 `e4b0f05b90c03063`.
  - `@keyif/api` `vitest run src/ai`: **44 files, 786 passed**. `tsc --noEmit` is clean.
  - Web `AiSheet.test.tsx` (spec 4.8, receipt reason): **54 passed**.

## $0 gates (replay, `--out` in the scratchpad)

| replay | result |
| --- | --- |
| `e9e-* --gate --expect-identical` (4.8, no importance) | **495/495 byte-identical**, deterministic 495/495, moved 0, **exit 0** |
| `e9e-* --importance --reversed-check --gate` | deterministic 495/495, reversed 495/495, essentialLost 0, yield drops 5, essential trades 2 (b14 perde, as E10b), **exit 0** |
| `e9c0-* --importance --density --reversed-check --gate` | deterministic 497/497, reversed 497/497, essentialLost 0 (+ the 3 allow-listed b10 cells only), yield drops 6, essential trades 2 (as E10b), **exit 0** |

`reproduced byte for byte` on `e9e --importance` is 370/495, against 463 for E10b. The difference is inputs whose trigger fired
without a yield: they now carry `search.yielded` and the trial cost, while their placed sets are unchanged.

yieldDrops (items the captured arm placed that the T = 2 arm reports as solver `ROOM_FULL`):
- e9e: b20|studio|2, b16|bedroom-small|1, b10|bedroom-small|3 and c35|3 (`yatak-basligi`), and c34|c34-uzun-dar-studyo|3
  (`tv-unitesi` p2).
- e9c0: four `yatak-basligi`, b14|dining-room|3 `yan-sehpa` (p2) and b16|living-room|3 `komodin` (p2).

The headboards are the E9g simulation of `--importance` (p0, non-essential, Q7). Live never sends a headboard with a bed to
the solver, so on live inputs T = 2 yields 1 item on `e9e` and 2 on `e9c0`.

## Spec 4.5 gate numbers (per-input arms in one process, `src` solver = dist)

Arms: E9 (no importance; `e9e` equals the captured arm), E10b (importance, `maxYields: 0`), T = 2 and T = 3. `e9c0` uses the
density drop. Core = train + validation.

| corpus / split | CRAMPED proxy E9 / E10b / T2 / T3 | solver ROOM_FULL inputs T2 (T3) | eval essentials lost to yields T2 (T3) | essentials lost vs E10b T2 / T3 | essentialPlacedShare E9 → T2 | evalEssentialCoverage E10b → T2 | placed E10b → T2 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| e9e hard (97) | 29 / 29 / 28 / 21 | 2 = 2.1% (13) | 2 (12) | 0 / 0 | .958 → .958 | .956 → .951 | 658 → 656 |
| e9e train (271) | 79 / 77 / 76 / 66 | 2 (20) | 0 (0) | 0 / 0 | .969 → .971 | .976 → .976 | 1541 → 1539 |
| e9e validation (127) | 23 / 23 / 23 / 20 | 1 (4) | 0 (0) | 0 / 0 | .990 → .990 | .987 → .987 | 798 → 797 |
| e9e core (398) | 102 / 100 / 99 / 86 | **3 = 0.75%** (24 = 6.0%) | 0 (0) | 0 / 0 | .978 → .979 | .980 → .980 | 2339 → 2336 |
| e9e all (495) | 131 / 129 / 127 / 107 | 5 (37) | **2 = 0.40/100** (12 = 2.42/100) | 0 / 0 | .974 → .975 | .973 → .972 | 2997 → 2992 |
| e9c0 hard (99) | 27 / 26 / 26 / 16 | 0 (11) | 0 (8) | 0 / 0 | .946 → .949 | .927 → .927 | 669 → 669 |
| e9c0 train (271) | 74 / 73 / 71 / 66 | 6 (24) | 0 (0) | 0 / 0 | .965 → .969 | .971 → .971 | 1547 → 1541 |
| e9c0 validation (127) | 24 / 24 / 24 / 21 | 0 (4) | 0 (1) | 0 / 0 | .990 → .990 | .984 → .984 | 803 → 803 |
| e9c0 core (398) | 98 / 97 / 95 / 87 | **6 = 1.51%** (28 = 7.0%) | 0 (1) | 0 / 0 | .976 → .978 | .975 → .975 | 2350 → 2344 |
| e9c0 all (497) | 125 / 123 / 121 / 103 | 6 (39) | **0** (9 = 1.81/100) | 0 / 0 | .970 → .972 | .962 → .962 | 3019 → 3013 |

The two e9e "eval essentials lost to yields" at T = 2 are c34|3 `tv-unitesi` (p2, non-mustHave in the brief) and c35|3
`yatak-basligi` (the simulated headboard, which the brief lists as an eval essential).

| gate (4.5) | T = 2 | verdict |
| --- | --- | --- |
| hard CRAMPED proxy −30% vs E9 arm (mechanism check, finding 14) | e9e 29 → 28 (−3.4%); e9c0 27 → 26 (−3.7%; vs E10b 26 → 26) | **missed** |
| solver ROOM_FULL ≤ 3% of core inputs | 0.75% / 1.51% | met |
| eval essentials lost to yields ≤ 1 / 100 inputs | 0.40 / 0.00 | met |
| essentialLost 0 (except the 3 allow-listed b10 cells) | 0 / 0 (+3 allowed) | met |
| validator ok, reachable, deterministic, `--reversed-check` | unshippable 1 (e9e) / 2 (e9c0) in every arm, none new; deterministic and reversed clean | met |
| S2 elsewhere (vs E9 / E10b) | see below | met |
| solve p95 ≤ 1.5x E9 arm, every input < 2 s | e9e 194 → 225 ms (1.16x); e9c0 342 → 366 ms (1.07x); max 1800 ms (E9 arm 1806 ms, loaded machine) | met |

**S2** (means, all inputs; E9 | E10b | T2):

| metric | e9e | e9c0 |
| --- | --- | --- |
| floatingRatio | .0397 / .0397 / .0398 | .0273 / .0279 / .0270 |
| orientationErrorsNamed | .2061 / .2101 / .2020 | .1871 / .1871 / .1791 |
| relatedExcessGapM | .1805 / .1811 / .1814 | .1925 / .1909 / .1917 |
| walkwayWidthM | .8352 / .8360 / .8366 | .8330 / .8338 / .8352 |
| densityRatio | .2084 / .2091 / .2090 | .2083 / .2083 / .2082 |
| groupCohesion | .8021 / .8000 / .8000 | .8011 / .8001 / .8006 |
| useZoneIntrusions | .1495 / .1495 / .1434 | .1549 / .1549 / .1469 |
| windowFrontItems | .0808 / .0808 / .0788 | .0865 / .0885 / .0885 |

Every move is within the absolute tolerances (±0.02 ratio, ±1 count per 100) or improves. The per-split tables are in
the scratchpad `analyse-*.txt`.

## T calibration (4.5.6)

The pre-registered rule is T = 2 unless T = 2 misses the proxy gate **and** T = 3 meets every gate. T = 2 misses the proxy gate.
T = 3 also fails:
- solver ROOM_FULL in core inputs: 6.0% / 7.0%;
- eval essentials lost to yields: 2.42 / 1.81 per 100 (gardirop, tv-unitesi, konsol-dresuar, vitrin, makyaj-masasi on the hard
  suite);
- proxy on `e9e-hs`: −27.6% (`e9c0-hs` −40.7%).

**T = 2 stays.** The choice and both arms are recorded in `AI-07-E10-replay.md`.

Why the proxy hardly moves (diagnostic over the 29 flagged `e9e-hs` inputs):
- Most of them are crowded by essentials. The intrusion pairs are essential–essential (desk–chair, bed–wardrobe,
  table–chair), or the walkway is lost to essential or p3–p4 items, so no single optional removal restores 0.8 m.
- Only 4 of the 29 have any T = 2 candidate other than a simulated headboard; 19 have a T = 3 candidate.
- Placed non-essential, non-rug, non-lamp FLOOR items on the hard suite by priority: p0 6 (headboards), p2 14, p3 128, p4 56.
  290 of 540 placed FLOOR items are essential.

This is the shrinking pool that review finding 14 expected, and E10e (more items marked `mustHave`) shrinks it further.

## Deviations and notes (for the reviewers)

1. **Proxy gate missed.** The orchestrator and owner decide. Options: accept E10d as a safety valve (pre-registered T kept),
   or revisit (T = 3 breaks ROOM_FULL and eval-loss gates; a multi-removal walkway rule is a spec change). No rule was changed to
   rescue the gate.
2. **Fixture rule.** Read as "a `fixtures` entry with `fixtureType !== 'NONE'`". The literal
   `fixtures.get(id)?.fixtureType !== 'NONE'` would be true for every product without an entry and would make nothing
   yieldable.
3. **Intrusion trigger.** It uses the metric's symmetric pair test (`useZoneOverlap`) between a yieldable and an essential
   item, not only "the yieldable footprint in the essential zone". A scene item that is no request (existing furniture) counts
   as essential for the trigger, following the partial-presence rule that unknown means essential.
4. **"No new trigger" guard.** It is not stated in the spec. A removal that newly fails the walkway or creates a new trigger
   pair (for example by changing group exemptions) is not accepted.
5. **Dependents.** The union of model relations, effective relations (kind pairs, group anchors) and surface parents, followed
   transitively; this errs conservative. A dependent light (a table lamp on a side table) blocks its host's yield, because
   lights never yield.
6. **Walkway acceptance is single-removal.** A candidate counts for the walkway only when its own removal restores 0.8 m (the
   spec's "lifts the walkway from failing to passing"). Two optional items that block it together are never yielded for it.
7. **Budget charge.** Each trial is `total + 1` and `cost + items² + 1 raster`. Each revalidation is `total + 1` and
   `cost + items² + 2 rasters` (validator walkway and reachability), in the units of `solveWith`'s `count`.
8. **`yielded` field.** It is present only when the trigger fired (count 0 included), so an untriggered importance input is
   byte-identical to E10b. `maxYields: 0` returns the input result, which is the E10b arm in the calibration.
9. **No replay CLI flag for T.** `solveLayoutWith` is not exported from the package index, so the T = 3 arm was measured with a
   scratch script that imports `src`. The scripts are `arms.ts` and `analyse.py` in the scratchpad.
10. **No new API spec.** The receipt passes solver reasons through generically (`pipeline.ts:1080-1084`), `ROOM_FULL` is not
    repairable, and the web text and test exist. API and web tests were run unchanged.
11. **E9g confound** (finding 13). 4 of 5 (e9e) and 4 of 6 (e9c0) T = 2 yields are simulated `yatak-basligi`. They will not
    occur live, which leaves the mechanism even fewer cases.

## Files

- New: `packages/scene-engine/src/layout/yield.ts`, `yield.test.ts`, this file.
- Changed: `packages/scene-engine/src/layout/solve.ts` (wrapper and import), `types.ts` (`ROOM_FULL`, `search.yielded`),
  `docs/tasks/ai/AI-07-E10-replay.md` (T calibration section).
- Scratchpad (not committed):
  `/private/tmp/claude-501/-Users-ulasctmac-projects-keyif-catalog-v2/c64d75fc-c2ba-43ae-a70f-78a4fe4fef33/scratchpad/e10d/`
  (`arms.ts`, `analyse.py`, `arms-*.json`, `analyse-*.txt`, `diag.ts`, `g-*` replay outputs and logs).

## Decision (orchestrator, 2026-10-31): not shipped

Following `AI-07-E10d-review.md` (finding 1): the main gate is missed and the live-shaped effect on the hard-suite proxy is
zero (the only clearing yield is a simulated headboard; the one live-shaped yield removed an eval essential). The solver part
is reverted; the full change is kept as `AI-07-E10d-yield.patch` for a later attempt. The diagnosis (review finding 2):
cramped hard rooms are crowded by essentials and by optional p3/p4 items whose removal costs brief-evaluated items; no single
p2 removal restores 0.8 m. The CRAMPED lever moves upstream (brief capacity), pending an owner decision. The spec 6 round-4
condition on yield counts is dropped.

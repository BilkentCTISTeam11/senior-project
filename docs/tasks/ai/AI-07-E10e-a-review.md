# AI-07 E10e-a independent code review (dead-code check, evidence tooling)

Reviewer: Claude code-review sub-agent, 2026-11-01. Read-only review of the uncommitted tree on `feature/ai-assistant` at HEAD
`dab85755`. No edits to the reviewed files, no commit, no install, no stash, no paid call. Requirements: `AI-07-E10-spec.md`
revision 2, 4.6.1 (E10e-a) and section 11c.

## Verdict: approve with minor changes

No blockers. The guard is out of production code. The evidence tooling is correct, and its headline numbers reproduce exactly.
The findings below are a misleading reference comment, one attribution error in the docs, one simulation edge case that only
touches the `--density` arms, missing test coverage, and stale doc counts. None of them changes the E10e-a conclusion (the guard
misses its gate and does not ship).

## What was checked, with evidence

| check | result |
| --- | --- |
| `git diff --quiet 4f0e1b30 -- slots.ts slots.spec.ts` | empty (identical) |
| `git diff 4f0e1b30 HEAD --name-only` | docs only (spec and spec review), so HEAD equals `4f0e1b30` for code |
| `grep -rn capacityGuard apps/api/src` | one hit: `src/ai/eval/eval-layout.spec.ts` (import at :18, tests at :716-786). See F2 |
| production importers of `propose/capacity` | none. Only `capacity.spec.ts`, `test/live/eval/capacity-sim.ts`, `capacity-calibrate.ts` and `layout-replay.ts` (type import) use it |
| `pnpm exec vitest run src/ai` (api) | 45 files, **849 passed**, as the validation doc states |
| `tsc --noEmit --incremental false -p tsconfig.json` (api, includes `test/`) | exit 0 |
| `layout-replay e9e-ta e9e-tb e9e-v e9e-hs --gate --expect-identical` (4.8) | 495/495 byte-identical, deterministic 495/495, moved 0, exit 0 |
| `layout-replay e9e-* --capacity g1 emulated --gate` (a = 2.0) | exit 0. Guard acts in hard 0/97 and core 30/398 (train 25 + validation 5). 43 rows, 0 essentials lost. Hard proxy 29 → 29; core 102 → 96. Within guide 465/495 |
| `layout-replay e9e-* --capacity g1 raw --gate` (a = 2.0) | exit 0. Guard acts in hard 12/97 and core 32/398. 68 rows, 16 essentials lost in 12 cells (the categories the doc lists). Hard proxy 29 → 28. `evalEssentialCoverage` hard .956 → .928. Within guide 451/495 |
| reports compared with the implementer's scratch `e10ea/d5-g1{em,raw}-e9e/report.md` | 4 differing lines each (timings only) |
| `withoutInstances` extraction | the body is the former step 3 of `simulateDensity` verbatim. `products` is `input.products`, as before. The orphan list is sorted at return, as before. `gone` is mutated, as before, and `simulateDensity` does not read it after the call. `capacity-sim.ts:114` passes a copy. The E9 and E10b `e9c0` arms reproduce E10d (27 and 26), per the doc. The 4.8 gate above is byte-identical |

Floor table (`capacity.ts:15-51`) against `vocabulary.ts` `CATEGORY_TREE`. The test at `capacity.spec.ts:22-26` proves that
table ∪ not-table equals the leaf set and that the two are disjoint. I spot-checked every leaf against
`packages/catalog-manifest/data/category-roles.json` `defaultMount`:
- Every `floor`-default leaf is in the table, except:
  - `hali` (rug);
  - `lambader` (light, per spec);
  - `tezgah`;
  - `televizyon`;
  - `parke` and `fayans` (materials).
- Every non-floor leaf is out, except `yatak-basligi` (in; see F1).

The borderline calls are acceptable:
- **`tezgah` out.** It is `carriesItems`, and in practice it sits on `mutfak-dolabi`, which is counted.
- **`televizyon` out.** A TV normally stands on a `tv-unitesi` (counted) or hangs on the wall.
- **`bitki`, `kutu-sepet`, `supurge`, `vantilator`, `ses-sistemi` and `semsiye-tente` in.** All have floor as their default
  mount in the role table.
- **`set` in.** It is a floor bundle that is never plannable (`vocabulary.ts:129`), so including it is harmless.

`roomCapacity` semantics (`capacity.ts:100-106`) are correct:
- `fixedM2` comes from `densityCells`. That is the raster union of existing non-rug FLOOR footprints and captured floor
  obstacles, over in-polygon cells that are not structure. A chair tucked at a table counts once.
- `floorArea` already subtracts structures, so nothing is subtracted twice.
- The function is pure and room-only. Item order cannot matter, because it is a raster union.

`capacityGuard` (`capacity-sim.ts:165-213`):
- The priority direction is right: higher priority means more important (`slots.ts:137`), and the trim sorts ascending.
- The seat-rule branches behave as documented. I traced the test cases at `eval-layout.spec.ts:755-780` by hand.
- I could not diff the "moved unchanged" claim, because the pre-move version was never committed. The 10 moved tests pass with
  the expectations the validation doc describes.

## Findings

1. **Low: the reference comment cites a role-table state that this tree does not have.**
   - `capacity.ts:11-13` and the validation doc say "after the CV2-12a narrowing (`yatak-basligi` FLOOR only, `televizyon`
     WALL/SURFACE)".
   - In this branch, `category-roles.json` says something else:
     - `yatak-basligi`: mounts `[wall, floor]`, default **wall**;
     - `televizyon`: mounts `[floor, wall, surface]`, default **floor**.
   - So the table's two exceptions are not derived from the cited reference. A later reader will "fix" the table against the
     role table and flip both decisions.
   - Fix: state the real reasons. `yatak-basligi`: the eval fixture's headboards are FLOOR-anchored and stand beside the bed.
     `televizyon`: a TV stands on a counted `tv-unitesi` or hangs on the wall. Or cite the commit or branch where the CV2-12a
     narrowing lives. Optional: a short note in `NOT_FLOOR_OBJECT_CATEGORIES` that `yatak-basligi` can double-count a bed's
     floor (it is in the table).

2. **Low (accepted deviation): `grep capacityGuard apps/api/src` is not literally empty.**
   - The one hit is `src/ai/eval/eval-layout.spec.ts`. This is the home that spec 4.6.1 Drop-2 itself names for the moved tests.
   - It ships nothing: `tsconfig.build.json` excludes both `**/*.spec.ts` and `src/ai/eval/**`.
   - There is precedent: the file already imports eight `test/live/eval` modules (`:6-21`).
   - No non-spec file under `src/` imports `capacity-sim.ts`. `capacity.ts` mentions it only in a comment.
   - I accept this. Fix: reword the spec's gate to "no hit outside `*.spec.ts`" (for example
     `grep -rn capacityGuard apps/api/src --exclude='*.spec.ts'` is empty), so the gate and the spec agree.

3. **Low: the `e9c0` scan numbers mix the importance fill with the guard, and the spec summary overstates them.**
   - `capacity-calibrate.ts:203` measures the `e9c0-hs` "E9" arm as `--density` without importance.
   - Every G1 arm runs with importance filled, because `fillImportanceToo` is set (`layout-replay.ts:865`).
   - So part of the −3.7% at a ≤ 2.75 (27 → 26) is the E10b importance effect, not the guard. The E10b arm is already 26, and
     the emulated guard acts on 0/99 hard inputs there.
   - The spec's summary (4.6, "−3.4% (`e9e-hs`) and −7.4% (`e9c0-hs`) at every `a`, including N = 0") is wrong for a ≤ 2.75. At
     those values `e9e-hs` is 0% and `e9c0-hs` is −3.7%.
   - The validation doc's own tables are correct, and they show the E9 → E10b → G1 column.
   - Fix:
     - reword the spec sentence to "at best, from a ≥ 3.0";
     - in `capacity-calibrate.ts`, measure the guard's change against the E10b arm (`importance: true`) as well as E9, or label
       the scan columns "vs E9 (includes importance fill)".
   - The conclusion does not change.

4. **Low: the `--density` arm after the guard re-adds removed requests that the solver had left unplaced.**
   - `simulateDensity` (`density-sim.ts:226-231`) adds every `capture.proposal.core.unplaced` entry whose `itemId` is not in
     the current `input.requests`.
   - Solver-unplaced requests are in `core.unplaced` with their `itemId` (`pipeline.ts:1080-1083`).
   - When `layout-replay` feeds the guard-stripped input to `simulateDensity` (`layout-replay.ts:463-466`), a request that the
     guard removed and that the captured solve left unplaced counts again in the density estimate. It can then cause extra
     density drops of other items.
   - Only the `e9c0` `--density` G1 arms are affected. The effect makes the guard look slightly stronger, so the miss stands.
   - Fix: in `simulateDensity`, skip `unplaced` entries whose `itemId` is in the capture's original request set
     (`capture.input.requests`), not the current one. Alternatively, pass the guard's `removedRequests` as an exclusion. Then
     re-run the `e9c0` G1 rows once.

5. **Low: the `roomCapacity` tests do not cover captured floor obstacles or structures.**
   - `capacity.spec.ts:52-77` tests:
     - an empty room;
     - a wardrobe;
     - a rug;
     - item order.
   - The doc comment (`capacity.ts:88`, `:96-97`) promises that captured floor obstacles and structures are subtracted. The
     review brief asked about exactly that.
   - Fix: add one case with a room that has a captured floor obstacle (`isCapturedFloorObstacle`) and one with a structure. Each
     lowers `usableFloorM2` by about its footprint. Then add a wardrobe that overlaps the obstacle, and assert that the union
     subtracts the overlap once.

6. **Nit: the validation doc's Tests section is stale after the move.**
   - "New `capacity.spec.ts`, 57 tests" is now 47: 2 table tests, plus 40 fixture-category cases (40 distinct OBJECT categories
     in `catalogue.fixture.json`, not 37), plus 5 `roomCapacity` and band tests.
   - The `capacityGuard` and `slots.spec.ts` bullets describe the pre-decision tree.
   - The owner-decision section corrects the totals (849), but the Tests section still reads as current.
   - Fix: add a one-line "superseded by the owner-decision section" note, and correct 37 → 40.

7. **Nit: the guard's "is deterministic" test is weak** (`eval-layout.spec.ts:783-786`).
   - It calls a pure function twice with the same input, so it cannot fail.
   - The behaviour that matters is already pinned by the exact-order tests.
   - Fix: drop the test, or assert that the input array is not mutated.

8. **Nit: the CLI does not check `--capacity-a` without `--capacity`** (`layout-replay.ts:906-917`).
   - Given alone, `--capacity-a` is silently ignored.
   - Fix: add it to `capacityBad` when `capacityAt < 0`.

9. **Nit: readability and cost in `capacity-calibrate.ts`.**
   - `calibrationRows` gets plan counts by calling `simulateCapacity` with the sentinel rule `a: 1e-6` (`:137`). A small
     `plannedFloorItemsOf(capture, meta)` helper would say what it means.
   - `coreActed` reloads the three `e9e` core corpora for every scan step (`:232-245`, 19 loads). Load them once outside the
     loop.

## Summary for the orchestrator

- E10e-a meets every 4.6.1 gate:
  - `slots.ts` and `slots.spec.ts` are identical to `4f0e1b30`;
  - `src` has no production use of the guard;
  - vitest passes 849/849, and tsc is clean;
  - the 4.8 gate is 495/495;
  - the `--capacity` replay at a = 2.0 reproduces the doc's table.
- One exception: the literal `grep` gate. It hits the spec file the spec itself designates (F2).
- Recommended before commit: F1 (the comment) and F3's spec sentence, because both are doc text that will mislead.
- F4 and F5 can land with E10e-b, when `roomCapacity` gets its first production caller.

## Review fixes (implementer, 2026-11-01)

All nine findings are applied; the details are in `AI-07-E10e-a-validation.md`, "Review fixes".

1. **Reference comment.** `capacity.ts` and the validation doc now give the real reasons for the two exceptions: `yatak-basligi`
   is in because the fixture headboards are FLOOR-anchored, and it may double-count a bed; `televizyon` is out because a TV stands
   on a counted `tv-unitesi` or hangs on the wall. The CV2-12a reference is removed.
2. **Grep gate.** The validation doc states the gate as `grep -rn capacityGuard apps/api/src --exclude='*.spec.ts'`, which is
   empty.
3. **Scan numbers.**
   - The spec 4.6 sentence now reads: at best −3.4% / −7.4%, from a ≥ 3.0 and at N = 0; 0% / −3.7% for a ≤ 2.75. Only that
     sentence of the spec was edited.
   - The calibrate scan labels its change columns "vs E9 (incl. importance fill)" and reports the E10b arms beside them.
4. **Density re-add.** `simulateDensity` skips unplaced entries that were captured requests. The `e9c0` G1 arms were re-run:
   guard tables and proxies are unchanged.
5. **`roomCapacity` coverage.** One new test covers the captured obstacle, the column, and the union of a wardrobe over the
   obstacle.
6. **Stale Tests section.** It is marked superseded, and the fixture-category count is corrected from 37 to 40.
7. **Weak test.** The guard's "deterministic" test now asserts that its input is not mutated.
8. **`--capacity-a` alone.** It now exits with the usage text.
9. **Calibrate readability and cost.** The `plannedSlotsOf` helper replaces the sentinel-rule call, and the core corpora are
   loaded once per scan.

Checks:
- `vitest run src/ai`: 45 files, 850 passed.
- `tsc` is clean.
- The `--capacity` arms on `e9e-*` (both exit 0) and `e9c0-*` reproduce the earlier guard tables.

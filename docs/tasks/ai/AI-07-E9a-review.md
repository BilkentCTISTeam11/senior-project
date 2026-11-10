# AI-07 E9a independent code review (commit `bb7fe90d`)

Reviewer: independent code-review sub-agent, 2026-10-30. Scope: `git show bb7fe90d` against
`AI-07-E9-layout-spec.md` (5.E9a, 6.1, 6.2, 6.4, 11) and `AI-07-E9-spec-review.md` (R12, R13, S12).
No code was modified.

## Verdict

**Approve with required changes (no blockers).** The solver is unchanged, the observer is safe, and the
capture/replay structure matches R12. Five medium findings (M1-M5) should be fixed before the paid corpus
run (M1, M2) or before E9b is measured on the corpus (M3-M5). The low findings can go into the same fix
commit or later.

## Evidence (run by the reviewer)

| check | result |
| --- | --- |
| `pnpm --filter @keyif/scene-engine exec vitest run src/layout` | 5 files, 106 tests passed |
| `pnpm --filter @keyif/api exec vitest run src/ai/eval src/ai/propose/layout-kinds.spec.ts src/ai/propose/pipeline.spec.ts` | 13 files, 232 tests passed |
| `tsc --noEmit` scene-engine and api | clean |
| **Differential solver check** (scratch only, outside the repo): pre-commit `36111482` `packages/scene-engine/src` (via `git archive`) against the committed solver on 160 seeded random inputs (rectangular and L rooms, 40% with a column, door + window, 2-9 requests from 15 kinds incl. rug/curtain/WALL items, random `against`/`facing`/`beside`/`under`/`onWindow`); 130 COMPLETE, the rest PARTIAL | `JSON.stringify(new minus search) === JSON.stringify(old)` on all 160; new solver deterministic on all; `layoutUnreachableOpenings` old == new on every result; `layoutQuality` deterministic and never threw |

All `pnpm` runs used `--config.verify-deps-before-run=false`. No install, no stash, no paid or live call.

## What was checked and holds

1. **Solver behaviour unchanged.** `layoutFloorObstacles` is the old obstacle list moved verbatim, and
   `layoutUnreachableOpenings` calls it with the same 0.6 m width. `total`/`cost` are only moved above
   `finish` (no shadowing, no TDZ: the early `invalid()` paths now read 0/0). Every return path
   (`solve.ts:181, 191, 200, 213, 224, 234, 241, 245, 247, 272, 406, 809, 813`) goes through `finish`, so
   every `LayoutResult` carries `search`. Nothing reads `search` as an input. The differential check above
   confirms byte identity apart from the new field.
2. **No production writes, no leak.** `ai.module.ts:35` builds the pipeline without `observe`. The call is
   once, after `best` (`pipeline.ts:822-824`), inside `try/catch`, and the spec test proves a throwing
   observer leaves `aiItemIds` unchanged. `LayoutResult.search` does not reach the API response: the core
   copies named fields only (`pipeline.ts:991`). `tsconfig.build.json` excludes `test` and `src/ai/eval/**`.
   No `src/` file imports `test/live/eval/layout-*`. The cost in production is two `clock.now()` calls per solve.
3. **Capture design (R12).** One capture per proposal, with `best.solverInput`. `products`/`fixtures` are
   id-sorted entries with every field (JSON copy, so `heightMap`/recess are kept). Temp-file-plus-rename
   writes. The capture is written before the cell line. The manifest has the R12 fields plus
   `catalogueHash` and orphans. `AI_EVAL_CAPTURE_LAYOUT` stays out of `BEHAVIOUR_ENV`, and that is
   documented at `eval.live.ts:38-39`. A capture of another `configHash` throws. Runs of different
   `headSha`/`diffHash`/render/catalogue are refused.
4. **Replay.** It checks byte identity against the captured result and determinism over two solves. It
   reports per-metric paired deltas, curtain unplaced per reason, items moved > 0.5 m, and cost/total. Both
   judge arms go through the same `rebuildCore` path (the baseline is also rebuilt, not the live render), so
   rendering is symmetric. `key.json` stays outside `inbox/`.
5. **Kinds table** matches spec 3.1 exactly. The tall-shallow heuristic is reachable only for unlisted FLOOR
   slugs. The coverage spec iterates the tree leaves and the fixture catalogue, so a new slug fails until
   someone classifies it.

## Findings

### M1 (medium): the `--expect-identical` gate passes on an incomplete corpus
`apps/api/test/live/eval/layout-replay.ts:230` exits 0 when `identical == deterministic == inputs > 0`,
even with `summary.missing > 0`. A cell that reports a layout but has no capture (for example from a session
resumed without `AI_EVAL_CAPTURE_LAYOUT=1`) silently drops out of the corpus. Spec 5.E9a.6 says the gate
"proves the capture is complete". `loadCorpus` (`layout-capture.ts:187-219`) also never compares
`manifest.count`/`bytes` with what it loaded, never checks `manifest.runId === runId`, and accepts the same
runId twice, which doubles every entry.
**Fix:** fail `--expect-identical` when `missing > 0`. In `loadCorpus`, throw when the loaded captures
of a run differ from `manifest.count`/`bytes`, when `manifest.runId` differs, or when a runId repeats.

### M2 (medium): a stale capture can attach to a re-run cell after a resume
`eval.live.ts:171` writes the capture only when `out.layoutCapture` is set, and nothing deletes an earlier
`<cellKey>.json`. Sequence: a crash between `writeCapture` and `appendFileSync` leaves an orphan. The resume
re-runs that cell, and this time it produces no capture (capture flag off in the resumed session, or a
failure before the solve), or a different one. The orphan's key is now in `cells.jsonl`, so `loadCorpus`
(`layout-capture.ts:206-216`) loads it as that cell's input. Even with `AI_EVAL_REUSE_BRIEF=1` a re-run is not
guaranteed to be identical, because the 5 s candidate-phase deadline makes `unfinished` slots timing-dependent.
**Fix:** before `runCell`, remove `layout-inputs/<cellKey>.json` if it exists. In `loadCorpus`, also require
`cell.layout` to be present and to agree with the capture (`placed`, `requests`, `solveMs`). Otherwise count
the file as an orphan.

### M3 (medium): `floatingRatio` omits the spec's "or share a group with" clause
Spec 6.1: an item is floating if it is neither near a wall nor "within 0.6 m edge gap of an item they relate
to **or share a group with**". `quality.ts:301-323` uses relation edges only, plus the free-standing exemption.
So a dining chair or a desk seat that the solver put at its table without a relation edge (A5
`forgotten`/`bare`, `pipeline.ts:46`) counts as floating, which is a false positive. In the other direction,
the free-standing exemption (`kinds.ts:107-116`) exempts a coffee table if any seating stands anywhere in the
room, even 4 m away, which is a false negative. E9b's acceptance target is "`floatingRatio` down ≥ 30%"
(6.2), so both errors feed straight into the gate, and the deviation is not documented.
**Fix:** add the group clause now from the kind tables (tucking/solid seat ↔ table, `komodin` ↔ bed,
coffee table ↔ seating, pouf/armchair ↔ coffee table). Measure it as "nearest group partner within 0.6 m",
not "group present in the room". Alternatively, document the deviation in `quality.ts` and in the E9a
validation note, and report the floating items per kind in the replay so the false positives are visible.

### M4 (medium): `windowFrontItems` counts window treatments and wall decor
`quality.ts:376-387` counts every FLOOR **or WALL** item except `perde` and rugs. A `stor` blind (fixture
`ai-eval-stor-lora-1`, WALL, 1.13 x 1.43 m), which normally hangs on the window (`onWindow` is not
restricted to curtains, `relations.ts:186`), counts as blocking the window. So does a mirror, a painting or a
shelf hung beside the window inside the 0.4 m band. The spec's intent is furniture standing in front of the
window ("items taller than the sill"). E9b's rule 3 and its acceptance use this metric.
**Fix:** restrict the metric to FLOOR items, matching spec 3.3's E9b `windowFront` key (m² of *footprint*), or at least
exclude WALL items whose relation is `onWindow` and the window-treatment slugs (`stor`, `kornis`). Add a
test with a `stor` on the window.

### M5 (medium, before E9b): replay arms do not report validity, so the judge may see unshippable arms
`armStats` (`layout-replay.ts:67-75`) does not record `result.validation.ok`, `unreachableOpeningIds.length`
or `status`. `rebuildCore` (`layout-capture.ts:105-138`) moves `proposalTotal` without checking
`band.max`. The live pipeline would reject such an arm with `SAVE_RULES` (BLOCK issues, unreachable opening,
total > max; `pipeline.ts:402-412`). Yet `--render` would put that arm in front of the blind judge as a
proposal, with a "proposal total" above the band. Spec 6.2 requires "validator `ok` and reachable on 100% of
results" for every part after E9a. For E9a the arms are identical, so nothing breaks yet.
**Fix:** add `ok`, `unreachable`, `status` and `overBand` per arm to `ReplayRow`/summary and to the report's
differing-inputs table. Make `--expect-identical` (or a new `--gate`) fail on any candidate arm that is not
ok or not reachable. Leave pairs out of `writeReplayJudge` when the candidate arm would fail final
validation, and list them in the report.

### L1 (low): hard-coded solver limits in the report
`report.ts:168-169` prints "limit 3 000 000" and "limit 32 768". Import `LAYOUT_LIMITS` (`types.ts:59-66`)
so the label cannot go stale.

### L2 (low): the observer keeps live references and serialises later
`run-cell.ts:114` stores the `LayoutCapture` by reference. `serialiseLayoutInput` and the `JSON.parse(JSON.
stringify(result))` copy run only after the pipeline returns. Today nothing mutates `best.result` or
`input.working` afterwards (`composeFinishes` clones, and the zod parse returns new objects), and the
byte-identical gate would catch a later mutation. Still, a future in-place post-pass would break the corpus
without anyone noticing until the replay. A `structuredClone` inside the callback costs a few ms against a
~20 s proposal. Alternatively, add a comment at `pipeline.ts:822` saying that `best` must not be mutated
after the observer call.

### L3 (low): the solve-time comparison mixes environments
The baseline `solveMs` is measured inside the live pipeline (event loop shared with I/O). The candidate time
is a cold `performance.now()` around the first `solveLayout` in the replay, which includes JIT warm-up on the
first entry. The report states this (`layout-replay.ts:159`), but spec 6.2's "p95 ≤ 1.5x" would then compare
unlike quantities. **Fix:** time the second (`again`) solve, or the faster of the two, and get baseline
times by running the replay from a worktree at the capture commit on the same machine.

### L4 (low): the replay may run a stale `dist`
The replay resolves `@keyif/scene-engine` through `dist` (`layout-replay.ts:14`). If someone forgets to
rebuild after an E9b change, the replay re-solves with the old solver and reports "identical, Δ = 0".
**Fix:** record a hash of `packages/scene-engine/dist/index.cjs` (or a `SOLVER_VERSION` constant) in
`replay.json`/`report.md`, and warn when `src/layout` is newer than `dist`.

### L5 (low): `rebuildCore` details
- `layout-capture.ts:112`: when no fixture is placed, compose keeps the **pre-compose** scene's
  `fixtureItemId` (`compose.ts:61`), but `rebuildCore` keeps the shell's post-compose id, and only if that
  item is in the arm. The two can differ when the arm drops the solver-placed fixture. The render's `light`
  line may then differ. This is cosmetic.
- `layout-capture.ts:120`: slot `itemIds` follow request order, while the pipeline follows instance
  insertion order (`pipeline.ts:394-397`). The two are equal today, and the "rebuilds exactly" test covers
  that. A PLACE_ONLY moved instance that is unplaced in the capture and placed in the arm would join its slot,
  which the pipeline never does (`inst.moved`). The eval runs propose mode, so this does not bite yet.

### L6 (low): metric coverage of the judge failures
`orientationErrors` covers wall-anchored items only. The E8 judge's orientation complaints are mostly
facing-type (sofa not facing the TV, chairs not facing the table), which E9a does not measure. They land in
E9c's `groupCohesion`. `densityRatio` and `walkwayWidthM` are a reasonable proxy for CRAMPED. Also note that
`layoutDensity` drops a tucked chair entirely (`quality.ts:213-217`), including the part that sticks out of
the table. This matches spec E9e.1 ("excluding tucking seats"), but a raster union already avoids counting
twice, so the exclusion under-counts slightly. Keep this in mind when calibrating the E9e cap.

### L7 (low): mixing runs needs one HEAD
`SAME` (`layout-capture.ts:180`) includes `headSha`, so a docs-only commit between the core capture run and
the hard capture run makes them impossible to mix. This behaviour is correct. Run both capture runs on the
same HEAD, and write that down in the E9a run instructions.

### L8 (low): test gaps
- `quality.test.ts` uses one rectangular room. Add tests for: an L-shaped polygon (wall contact on the
  reflex walls, density raster outside the notch); a column structure (wall contact via `structures`, density
  excluding the column area, walkway with the column); a scene with only WALL items (`floorItems 0`,
  `floatingRatio null`); a room without openings (`walkwayWidthM 0.9`); a bed checked for orientation.
- `pipeline.spec.ts` observer test: it covers "repair wins" only. Add the case where the repair is not
  better, so `best = first` is the captured solve, and the neutralise path.
- `eval-layout.spec.ts`: no test for a stale orphan re-attached after a resume (M2), for `missing > 0`
  failing the gate (M1), or for `--expect-identical` exit codes.

## Outstanding E9a acceptance (not code)

The real E9a acceptance (5.E9a.5-6) is the corpus run: one core full matrix with `AI_EVAL_REUSE_BRIEF=1`
plus the hard probes, both with capture on, then `layout-replay --expect-identical` over both. The commit
proves this only on synthetic cells. Fix M1 and M2 before the paid corpus run, so that run's gate is
meaningful.

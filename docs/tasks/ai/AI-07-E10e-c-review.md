# AI-07 E10e-c independent review: compact-first A3 in tight rooms

Reviewer: Claude Code Reviewer sub-agent (read-only), 2026-11-01.
Scope: uncommitted work on `feature/ai-assistant` at `f43b0140`: `compact.ts` (+spec), `capacity.ts`, `pipeline.ts` (+spec),
`stage-runner.ts`, eval tooling (`compact-sim.ts`, `eval-compact.spec.ts`, `capacity-calibrate.ts`, `config-hash.ts`,
`eval.live.ts`, `run-cell.ts`, `cell-types.ts`, `layout-replay.ts`), `AI-07-E10e-c-validation.md` incl. Addendum,
`AI-07-E10-replay.md`. Requirements: `AI-07-E10-spec.md` 4.6.3, 4.6.4, 11c (R2-2, R2-5, R2-6).

Checks run: api `vitest run src/ai`: **47 files, 867 passed** (vitest 5 rejects `--config.verify-deps-before-run=false`, so it
ran without that flag; nothing was installed). No edits apart from this file, no commits, no paid calls.

## Verdict

**Approve with minor changes.** Keeping compact-first on is fine. Nothing blocks. The wiring only applies to FULL_ROOM. When the
room is not tight, in other modes, or with the option off, the output is byte-identical. `compactFirst` matches spec 4.6.3.4,
including the floor, the 6+2 split, the exclusions, dedupe and the tie-break. The eval flags cannot be reached from production.
No secret is in the repo or the docs. Two items should be fixed or recorded before the P2 / round 3 numbers are read: F1 (the
real-catalogue runs reuse the fixture's catalogue hash and cell keys) and F2 (the round-3 warning precision is measured on the
same inputs that were used to fit a=2.5).

## What is good

- `compactFirst` is small, pure and easy to check. The `kept` set dedupes. The strict path always keeps the cheapest product,
  because `rest` takes at least 2 from the price-ascending order. This protects `minimumTotal` and the downgrade ladder.
- The gate is placed well: `slotIds` is empty unless the room is tight, so non-tight proposals take exactly the old
  `limit: 8` / `today.slice(0, 8)` path (`pipeline.ts:576-578`).
- `roomCapacity` uses the whole `working` scene, which matches the calibration's `fixedSceneOf` for FULL_ROOM (requests are all
  new items).
- `AI_EVAL_CACHE_ONLY` passes `real: null` to `ReplayAi` (`run-cell.ts:107`), so a cache miss throws instead of calling the
  provider. It is refused outside candidates mode (`eval.live.ts:87`).
- The validation doc is candid about the fixture's limits and the emulation artefact.

## Findings

### F1 (Medium, eval hygiene): the real-catalogue copy uses the fixture's catalogue hash, so its cell keys collide with fixture runs

- `scratchpad/e10ec/scripts/seed-compact.ts:32` stores `verifyFixtureHash(loadFixture())` in `keyif_ai_eval_compact`, so the
  harness's catalogue check passes on a different catalogue. The note field records this, but no tool reads it.
- Confirmed: the first cell of `out/e10ec-cand-on-v` and of `out/e10ec-real-on-v` has the same `cellKey`
  (`a939a360…c3efd7`). `results.json` of the real runs records the fixture catalogue hash.
- Risk: any tool that joins by `cellKey`, or by `briefId|templateKey|repeat` (`compact-sim.ts:21`, judge matching), can mix
  real-catalogue cells with fixture cells without any warning. A propose-mode run against this DB would also be labelled as
  fixture evidence.
- Fix (any one):
  - drop `keyif_ai_eval_compact` now that the Addendum is recorded;
  - or store a distinct hash (for example the hash of the copied product rows) and accept it through an explicit env such as
    `AI_EVAL_CATALOGUE_HASH_OVERRIDE`, which enters `OPTIONAL_BEHAVIOUR_ENV`;
  - in any case, add a line to the validation Addendum: "`e10ec-real-*` cell keys equal the fixture runs' keys; never pool or
    join them with fixture runs".

### F2 (Medium, measurement validity): the frozen a=2.5 is fitted on the same hard-suite inputs that round 3 will judge

- The fit (`capacity-calibrate.ts:195-199`, `:266`) uses the E8 judge renders joined to `e9c0` rows. In practice these are
  `e9c0-hs` hard-suite inputs.
- Spec 4.6.6 then reports the warning's "precision against the judge's CRAMPED tags in round 3". Round 3 judges the same 35
  hard-suite briefs × rooms (`e9c0-*` as E8, `e9e-*`, `e10e-*`). The warning fires on inputs (requested count vs usable floor),
  not on renders, so on those inputs its precision is **in-sample**. It will be optimistic.
- The tight trigger built on this `a` drives compact-first in round 3, and the round-3 CRAMPED gate is no-regression. The bias
  points toward passing, so it is mild and not a reason to refit.
- The selection itself is weak evidence. With ~32 CRAMPED positives, BA 0.715 (a=2.5) vs 0.710 (2.75) vs 0.691 (3.0) is within
  noise. The 15% core cap is what actually pins a=2.5. In addition, E8 scenes tagged in both rounds enter the 196 renders twice
  (within-round duplicates are excluded, cross-round repeats are not). This weights some inputs double.
- No leakage into the P2 gates themselves: P2 compares `e10e-*` with `e9e-*` on proxy, footprint and outcome metrics, and none
  of them was fitted.
- Fix (documentation only, no code change):
  - in `AI-07-E10-replay.md`, record that a=2.5 is "selected by the core cap; BA differences among 2.25-3.0 are within noise";
  - pre-register that round-3 warning precision is reported as in-sample on the hard suite. Where possible, also report it
    separately for any input not in the 196-render fit set;
  - state whether cross-round repeats were deduplicated by `cellKey`.

### F3 (Low): on the relaxed paths compact-first can drop the cheapest of today's offers

- On the strict path, today's order is price ascending, so the cheapest product always survives (see above).
- On the relaxed and roomType-retry paths (`pipeline.ts:585`, `:611`), today's order is `nearestToBudget`. Here the 8 offered
  are 6 compact products from the 20-row pool plus the 2 products nearest to budget. A product that was in today's 8 and was
  cheaper than all of these is no longer offered.
- Effect: `minimumTotal` (BUDGET_TOO_LOW) can rise, and `enforceBudget` has fewer downgrade options.
- This conforms to the spec ("first of today's order"), and the real-catalogue run shows 0 BUDGET_TOO_LOW. It still bears on the
  P2 side-effect gate "no new BUDGET_TOO_LOW" and on "total within band ±2 points".
- Suggestion: either guarantee the cheapest pool member a slot in `rest` (one-line change in `compactFirst`, a spec deviation
  that needs a spec note), or list it as a watch item for P2 attribution.

### F4 (Low): tests do not cover some paths they could

- No pipeline test drives compact-first through the relaxed path or the roomType retry (the `ranked(wide.candidates,
  nearestToBudget(...))` branches). Today these are covered only by reasoning.
- No pipeline test shows that `yatak`, or `yemek-masasi` with seats, keeps `limit: 8` in a tight room. The unit tests cover
  `compactEligible` and `compactPlan`, but not the wiring.
- `compactPlan` with a **pinned** `sandalye` (which should exclude `yemek-masasi`) is not tested.
- `pipeline.spec.ts`, "a room that is not tight …": the test never asserts that `happy()` is actually non-tight, for example
  through the observer (`seen[0].tight === false`). If `happy()` ever planned no eligible slots, the test would pass vacuously.
- `pipeline.spec.ts`, "the compact slot offers the same candidates …": the sofa list has 2 entries, so "smaller first" can
  coincide with "cheaper first". A fixture where the smaller sofa is the more expensive one would make the test prove the
  reorder.

### F5 (Low): extra work on every FULL_ROOM proposal

- `roomCapacity(room, working, baseCatalog.dims)` (`pipeline.ts:387`) now runs a `layoutDensityEstimate` raster on every
  FULL_ROOM proposal, including non-tight rooms and the off arm. The function is pure and is already exercised later by
  `densityDrops`. Strictly, a throw there would now fail before A3 instead of later, but the behaviour is otherwise identical.
- Acceptable. If latency p95 in P2 is close to the +1 s gate, this is a cheap place to cache.
- The 20-row pool costs little:
  - `CANDIDATE_PAGE_SIZE` is 60, so a limit of 20 is still one page in almost every case. Only a slot with more than 40
    rejected rows on page 1 reads more pages (cap 5).
  - `truncated` changes with the limit, but only `alternatives.service.ts:84` reads it, not the pipeline.
  - Measured A3 p95 is unchanged (17-29 ms locally).

### F6 (Nit)

- `eval.live.ts:86`: `oneOf<'off'>(…, ['off'], 'off')`. The default value `'off'` reads as "compact is off by default", but an
  unset variable means on. A comment, or `oneOf<'off' | ''>(…, ['off', ''], '')`, would avoid the misreading.
- `compact.ts:56`: the `- 1e-12` tolerance is harmless, but footprints are products of mm-rounded metres. A comment saying it
  only absorbs float error at exactly 0.6 × median would help.
- The `CompactStats` observer re-finds each slot with `plan.slots.find` per slot id (O(n²) on ≤ 40 slots). Fine.

## Checklist against the request

| check | result |
| --- | --- |
| FULL_ROOM-only wiring | yes: `mode === 'FULL_ROOM'` (`pipeline.ts:386`); PICK_ONLY and PLACE_ONLY get `null`, tested |
| byte-identical when not tight, in other modes or off | yes: empty `slotIds` gives `limit: 8` and `slice(0, 8)`, as before; 495/495 `--expect-identical` per validation; spec test |
| 0.6 × median floor | yes, over today's top 8 OBJECT footprints (`compact.ts:54`); unit-tested |
| 6 + 2 split | yes: `COMPACT_KEEP` 6, `rest` ≥ 2 |
| exclusions | `yatak` always; `yemek-masasi` when `sandalye`/`tabure` are planned in slots or pins (`compact.ts:87`); frozen sets |
| dedupe, determinism, tie-break | yes: `kept` id set; sort is footprint → max side → price → id; independent of pool order, tested |
| 20-row pool cost | one DB page in practice; price window and all filters unchanged; A3 query count unchanged (asserted); see F5 |
| pinned / pick slots | pinned categories are counted toward planned floor instances; pinned products never go through A3; opening slots excluded |
| CAPACITY_RULE a=2.5, TIGHT_FLOOR_M2=12 | the method follows spec 4.6.4.1; tight share .379 core ≤ .40; see F2 for in-sample leakage into round-3 reporting |
| `compactSelection` and eval flags unreachable in prod | yes: `ai.module.ts` builds the pipeline with default options; `AI_EVAL_*` is read only in `test/live/eval/` |
| config hash | `AI_EVAL_COMPACT` is added only when set (tested), so older hashes are stable; `AI_EVAL_CACHE_ONLY` is non-behavioural and correctly left out; code changes enter via `diffHash` |
| tests assert what they claim | mostly; see F4 |
| secrets | clean (below) |

## Security: the copy DB build

- `build-db.sh` and `seed.sh` derive the URL from the repo `.env` into an exported variable and never echo it. `q.sh` uses
  `docker exec … psql -U keyif` inside the container, so no password appears on the command line.
- No `postgres://`, password, `sk-ant` or fal key appears in the diff, the new files, the validation or replay docs, the
  `e10ec-*` run outputs or the scratchpad logs (grep-checked).
- The seeded users are synthetic (`*@eval.invalid`, `passwordHash: 'x'`). `vendors.csv` holds only vendor UUIDs and statuses.
  No PII was copied.
- `out/` is gitignored (`apps/api/.gitignore:1`).
- The DB guard regex was not weakened. The one integrity issue is F1: the catalogue hash was deliberately spoofed.

## Files

- Review: `/Users/ulasctmac/projects/keyif-ai/docs/tasks/ai/AI-07-E10e-c-review.md`
- Main code: `/Users/ulasctmac/projects/keyif-ai/apps/api/src/ai/propose/compact.ts`,
  `/Users/ulasctmac/projects/keyif-ai/apps/api/src/ai/propose/pipeline.ts` (lines 383-401, 573-612)

## Review fixes (implementer, 2026-11-01)

Compact-first stays on.

- **F1.**
  - `keyif_ai_eval_compact` was dropped. The exact name was confirmed before `DROP DATABASE … WITH (FORCE)`; afterwards the
    remaining `keyif_ai*` databases are `keyif_ai_demo`, `keyif_ai_e2e` and `keyif_ai_eval`.
  - The validation Addendum states that `e10ec-real-*` cell keys equal the fixture runs' keys and must never be pooled or
    joined with fixture runs.
  - It also states that the build scripts were scratch-only.
- **F2.** Documentation only, in the validation doc and `AI-07-E10-replay.md`:
  - the in-sample caveat;
  - that the choice is pinned by the core cap, with the BA differences among a = 2.25-3.0 within noise;
  - that cross-round repeats were not deduplicated by `cellKey` (the 98 E8 scenes count twice);
  - pre-registered: round-3 warning precision is reported as in-sample, and separately outside the fit set where possible.
- **F3.**
  - `compactFirst` now always keeps the cheapest of today's top 8 among the offered 8, on every path, so `minimumTotal` and the
    downgrade options cannot get worse than today's.
  - Unit test: the cheapest product sits last in a nearest-to-budget order and is still offered.
  - This is a deviation from spec 4.6.3.4 wording. The spec note is left to the orchestrator; the spec file was not edited.
- **F4.** New `pipeline.spec.ts` tests:
  - the relaxed path: strict query empty, relaxed query at limit 20, compact order;
  - `yatak` and `yemek-masasi` with planned chairs keep limit 8 in a tight room, while `sandalye` and `sehpa` get 20;
  - the smaller but more expensive sofa comes first;
  - the non-tight byte-identity test now asserts `tight: false`.

  New `compact.spec.ts` test: a pinned `sandalye` excludes `yemek-masasi`.
- **F5.** Accepted; the latency is a P2 watch item.
- **F6.**
  - The `AI_EVAL_COMPACT` default is `''` (on), with a comment.
  - The 1e-12 tolerance is commented.
  - The observer uses a slot→category map.

Checks: api `vitest run src/ai` 47 files, 871 passed; `tsc --noEmit` clean. No solver change.

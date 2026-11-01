# AI-07 E10b review: essential-aware retries (code + architect re-read)

Reviewer: independent Claude sub-agent (Code Reviewer), 2026-10-31. Scope: the uncommitted E10b diff on `feature/ai-assistant`
(base `24741b52`): `packages/scene-engine/src/layout/{solve.ts,types.ts,noLoss.test.ts,importance.test.ts}`, the new fixtures
`__fixtures__/e9-e10b-b10.json` and `e9-e10b-b16.json`, and `AI-07-E10b-validation.md`. I checked it against spec
`AI-07-E10-spec.md` 3.2, 4.4, 8 and 11, architect review findings 1-4, Q2, Q3 and Q12, and the E10a1/E10a2 reviews. I made no
edits to the repo, ran no paid calls and did not run `pnpm install`.

## Verdict

**Approve with minor changes.** I found no blocker. With importance the keep rules never lose an essential, and this holds on
every path, including the reseat fallback's equal-count clause. Without importance the solver is byte-identical to E9: I re-ran
the gate and got 495/495, dist sha256 `7185ef80…`, not stale. Both new paths are deterministic and do not depend on input order.
The deviations the implementer lists are sound. The one gate miss (`essentialPlacedShare` flat on `e9e-hs`) comes from the design,
not from a bug: on that suite, displacement cannot help essentials that are competing with other essentials (evidence below).
The findings are about effectiveness, docs and test strength. Findings 1-3 should be fixed or recorded before the commit; the
rest can be follow-ups.

## Evidence I produced (scratchpad only)

- `vitest run src/layout/noLoss.test.ts src/layout/importance.test.ts`: 30/30 passed.
- `layout-replay e9e-ta e9e-tb e9e-v e9e-hs --gate --expect-identical`: 495 identical, 495 deterministic, moved 0, exit 0.
- I copied `src` into the scratchpad and solved it with a debug hook that captured the displacement candidate. The replays used
  the frozen brief index with `fillImportance` (and `simulateDensity` on `e9c0`). They reproduce the validation figures:
  - e9e: 1753/1798 essentials placed, 2997 items placed, displacement rejected 30 times.
  - e9c0: 1757/1807 essentials placed, 3019 items placed, displacement kept 1, rejected 31.
- What the triggered displacements look like:
  - **e9e-hs (7 triggered):** 6 have an empty `defer` set, and 5 of those 7 give exactly the winner's `placed`. None loses an
    essential: there is simply nothing to displace.
  - **e9e all (30 triggered):** 12 have an empty `defer` set. In 14 the displaced solve loses an essential: a bed in 12, a
    nightstand in 2, a sofa in 1. The promoted essential, usually the wardrobe, takes the bed's wall.
  - **e9c0 (32 triggered):** 11 have an empty `defer` set. In 18 the displaced solve loses an essential (a bed in 14).
- On `e10b-b10` the displacement candidate places all 7 items. It loses nothing and gains the wardrobe. The only reason it is
  rejected is the essential drift check (`pinnedDrift(..., essential)` is true). On `e10b-b16` the candidate is kept: it gives up
  `gardirop` and gains `calisma-koltugu`, `kitaplik` and `hali`.
- I also tested strict deferral across readiness rounds: deferred roots wait while any root that is not deferred is still pending,
  with the existing no-progress release. It changed **0** results on e9e and on e9c0 (see finding 4).

## Answers to the four questions

### Q1. Reseat trigger as a union: correct and safe

The trigger is now `hasRoomlessStandalone || roomlessEssentials` (`solve.ts:362-364`). I agree with the union.

- **It is safe.** Whatever starts the fallback, the result can only replace the winner through `keepReseatFallback`
  (`solve.ts:482-492`). That check rejects any candidate that drops an essential the winner placed: either through
  `keepWithImportance`, which calls `keepsEssentials` first, or through the explicit guard at `:483` in front of the
  equal-count clause. The equal-count clause still requires every root to be kept, no extra pinned drift (checked on all items, so
  stricter than the essential-only check) and at most one more side-on item. So the extra trigger can only cause trades between
  non-essentials, by the E9 reseat rule. That is exactly what spec 3.2 asks for: "non-essential for non-essential trades are
  judged by the E9 rule".
- **It is more faithful to the spec's intent than the literal text.** A plain replacement would have switched off an E9
  behaviour whenever importance is present: c34|3's `tv-unitesi` and the per-split `evalEssentialCoverage` loss. That would
  contradict "otherwise exactly E9". Without importance, `roomlessEssentials` is empty, so the trigger is the E9 trigger.
- **Cost.** The fallback runs at most once and its budget is shared, so the union adds no new search risk.
- **Action.** The architect should note in spec 4.4.2 that the trigger is "the E9 standalone trigger, or an essential unplaced
  for `RELAX_REASONS`". Then the spec matches the code. No code change.

### Q2. Transitive defer protection, deferred members as group heads, displacement with an empty defer set

- **Transitive protection** (`deferredFor`, `solve.ts:437-468`) is correct. It follows the model's dependencies and the
  effective group anchors, starting from a sorted stack, and the resulting set is sorted. It is a superset of finding 4, and a
  superset only protects more, so the risk is that displacement does less, never that it does harm.
  - It reads `dependenciesOf` from the **model** relation, while the solver's `dependencies` come from the relations it is
    solving with. With `reseatBesideChains` on, a model `beside` chain between chairs can protect a chair the solver no longer
    depends on. That is conservative and harmless (nit, finding 9).
- **A deferred member of an anchor that is not deferred is treated as its own head** (`:1366`, `:1736`). This is right:
  otherwise `groupOf` would still sort it right after its anchor and it would not really go last. Solving a member on its own is
  already a supported path ("members it does not place are released and solved alone later").
  - One limitation: `groupEnvelopes` is computed without looking at `defer`. The protected anchor (for example the dining table)
    still reserves its envelope, deferred chair included. So deferring a member frees less room than the spec text suggests
    (finding 5, low).
- **An empty defer set:** I would keep the run for E10b but stop paying for exact repeats (finding 2).
  - With `defer` empty, the displacement is "promote only the roomless essentials, with the winner's variant". That differs from
    the no-loss retry whenever the retry also promoted non-essentials, or the variant changed, so it is not always waste.
  - On e9e-hs, though, 5 of the 7 triggered runs gave exactly the winner, which makes them pure budget consumers. Today that is
    free: the displacement is the last solve. From E10d on, `yieldOptional` receives `left` after the displacement, so this
    duplicate solve eats directly into the yield pass's budget.

### Q3. The three b10 wardrobe residuals: keep the veto

**I agree with the orchestrator: keep the essential drift veto and record the three cells as explained residuals.**

- **The veto is the only reason they fail** (my hook output on `e10b-b10`). The displaced candidate loses nothing and adds the
  wardrobe, but moves an essential nightstand 2.2 m from its `beside` point. A nightstand on the far side of the room from the
  bed is an obvious semantic error. The judge will see it, and so will a user. It is worse than a missing wardrobe, which the user
  can add by hand.
- **The spec and the architect already decided this.** Spec 3.2 and Q2 say that drift of an essential point-relation item always
  vetoes. Only non-essential items may drift, and only in the essential branch. Relaxing that for one brief would reopen a
  reviewed decision on the evidence of 3 cells from one brief and one room size.
- **The geometry is at its limit.** The room is about 3.4 x 3.1 m. Bed plus two nightstands takes about 2.6 m of one wall, the
  bed is about 2.1 m deep, and the wardrobe is 2.29 x 0.6 m. With walkway clearance, I see no wall that takes the wardrobe without
  overlapping a nightstand slot. E8 "solved" it the same way, with the same 2.3 m drift.
- **Recording.** The `e9c0 --importance --gate` run exits 1 on exactly these three cell keys. Record them as an explicit,
  reviewed allow-list in the E10b validation (`5a2c7b30f7ed`, `caf94fd797ca`, `df182ee181bc`, plus the reason). Do not leave an
  exit-1 gate that has to be explained again in every later part (finding 3).
- **The real fix is upstream.** A brief that marks two nightstands, a large wardrobe and a bed as must-have in a 10 m² room is
  over-specified. Today E10d (yield) and E10e (brief lever) do not help either: E10e makes more items must-have. If the owner
  wants this fixed, it is a brief or density question, not a solver keep-rule question.

### Q4. Determinism, order independence, budget and `skipped` reporting, byte identity, test seams and test gaps

- **Determinism and order independence: correct.**
  - `roomlessEssentials` and `deferredFor` return sorted sets, and the comparator only tests set membership.
  - Ties fall back to `basePriority`, then `lexical`.
  - The `reversed` check passes 495/495 and 497/497 (validation), and my two-mode replays are stable.
- **Budget: correct, with one edge.**
  - The early return (`:316-326`) reports `displaceRetry: 'skipped'` only when an essential is unplaced for `RELAX_REASONS`.
  - That is complete: such a result is PARTIAL and its item is in `promote`, because `RELAX_REASONS ⊂ PROMOTED_REASONS`.
  - The late path reports `skipped` when `rest` is ≤ 0.
  - Edge: an essential unplaced for `SEARCH_LIMIT` triggers nothing and reports nothing. That matches the spec ("for want of
    room"), but should be written down (finding 9).
- **Byte identity without importance: confirmed** (gate re-run above). Walking the code:
  - `roomlessEssentials` returns empty when importance is absent.
  - `keepWithImportance` becomes `keepNoLossRetry`.
  - The extra guard in `keepReseatFallback` sits behind `hasImportance`.
  - An empty `defer` adds 0 to the comparator, and the two new filters pass everything through.
  - The `roomless` value is now computed before `reseatedSeats > 0` short-circuits (`:362-364`). That changes no result, only a
    little time (nit).
- **Test seams: acceptable.**
  - `solveLayoutWith(…, limits)` has a default and is not in the package index.
  - `deferredFor` is exported only from `solve.ts`, like `keepReseatFallback`. I checked that neither is exported from
    `layout/index.ts` or the package index, and that `apps/api` uses neither.
- **Tests that do not assert what they claim:** see finding 6.

## Findings

| # | sev | file:line | finding | fix |
| --- | --- | --- | --- | --- |
| 1 | Medium (process) | validation "Spec 4.4 gate check"; spec 8 | `essentialPlacedShare` is flat on `e9e-hs`, so the E10b gate is not met. Spec 8 makes that the trigger for the contingent E10f. My replay shows it is structural: 6/7 hs displacements have no deferrable item, and across both corpora the displaced solve mostly loses the **bed** to the promoted wardrobe (12/14 e9e, 14/18 e9c0). These are essentials competing with essentials, which displacement by design cannot solve. E10f (essential roots first in the placement order) is aimed at exactly this. | The orchestrator records the miss and the decision explicitly. My recommendation: accept E10b as its safety and keep-rule part. Defer the E10f decision until after E10e, when the brief lever makes more items essential and this competition grows. Put the per-case figures (empty defer / bed lost / drift veto) in the validation as the E10f motivation. |
| 2 | Low | `solve.ts:378-398` | The displacement re-solves even when it is provably the same as a solve already made: an empty `defer`, `essentials` equal to the retry's `promote`, and the same variant. 5/7 e9e-hs runs returned the winner's `placed` unchanged. Harmless now, but it eats E10d's `left` budget. | Before E10d: skip, or reuse the earlier result, when `defer.size === 0` and the promote set and variant match a solve already done. Report it distinctly (for example keep `rejected` with a doc note, or add a value) so the 5% `skipped` gate is not distorted. Optional for E10b. |
| 3 | Low (process) | validation deviation 7; `layout-replay` gate | The `e9c0 --importance --gate` run still exits 1 on the three b10 cells, so every later part has to re-explain a red gate. | Add a reviewed allow-list of the three cell keys with the reason (essential nightstand drift veto, spec 3.2/Q2) to the validation, and if the tooling allows, to the gate. Keep the veto (Q3 above). |
| 4 | Low (doc) | `solve.ts:770` (`solveCore` doc), `:1429` | `defer` is described as "roots go last, after every other root". The comparator only orders within one readiness round: a root that is not deferred but waits on a dependency (a FLOOR item `beside` another root) is solved in a later round, after the deferred roots of round 1. I measured strict cross-round deferral: 0 changed results on e9e or e9c0, so this has no current effect. | Change the doc to "last within each readiness round (spec 4.4.3 comparator)". No code change unless E10f needs it; the experiment patch (deferred roots wait while any non-deferred root is pending, released by the existing no-progress rule) is in the scratchpad notes. |
| 5 | Low | `solve.ts:1366`, `:1736`; `groupEnvelopes` | A deferred member of a protected anchor leaves the transaction, but the anchor's envelope still reserves that member's slot. Deferring such a member frees less room than the spec suggests. | Note it in the doc comment. If a case shows up, compute the envelope without the deferred members in the displacement solve only. |
| 6 | Medium (tests) | `noLoss.test.ts:537`, `:431`, `:522-535`, `:578`; `importance.test.ts:103` | Several tests are weaker than their names: (a) **c34|3 "runs on its variant"**: the displacement is `rejected`, so the final result is the winner whatever variant it used. The test cannot tell finding 3 from a regression. (b) **b10 "essential ones veto"** asserts `rejected` but not why; it would also pass if the candidate lost the bed. (c) **The defer-set tests** check only set contents, not that a deferred member is really solved alone and last, or that a coffee table follows its deferred sofa. (d) **"every E9 fixture solves as before"** only checks that `displaceRetry` is absent; byte identity is covered only by the replay gate. (e) **The `importance.test.ts` case** compares `preferenceResolve` and `promoted`, not the first solve's layout. (f) The spec 4.4 case "a non-essential `beside` item is **dropped**" (as opposed to drifting) has no test. | (a) Add a seam to observe the variant: for example record `search.displaceVariant` in tests only, or have the test-only `limits` seam take a callback. Or pick a fixture where the default-variant displacement would be kept and the reseat-off one rejected (or the reverse), and assert the outcome. (b) Assert the reason directly: `keepsEssentials` is satisfied and the essential `pinnedDrift` vetoes, for example by comparing `strict` with the `loose` layout under the strict input: `keepWithImportance(input, strict, looseResult) === false` and `pinnedDrift(input, looseResult, strict, true, isEssential) === true`. (c) Add a full-solve case where only order can explain the outcome. (d) Rename it to "carries no displacement field" and point to the gate. (e) Fine as it is; rename it to say what it checks. (f) Add a synthetic keep-rule case. |
| 7 | Nit | `solve.ts:362-364` | `roomless` (two relation parses) is computed before the cheap `reseatedSeats(input) > 0` check. | `if (reseatedSeats(input) > 0 && (hasRoomlessStandalone(...) \|\| roomlessEssentials(...).size))`. |
| 8 | Nit | `noLoss.test.ts:557-576` | The budget totals 400 and 1150 are magic numbers tied to today's search cost, so they break silently when the cost changes. | Derive them from a measured `search.total` of the unlimited solve (for example the first solve's total + 1), or comment how they were chosen. |
| 9 | Nit | `solve.ts:437-468`, `roomlessEssentials` | `deferredFor` follows **model** dependencies, not the solver's own relations: conservative, but undocumented. An essential unplaced for `SEARCH_LIMIT` or `DEPENDENCY_UNPLACED` never triggers displacement or `skipped`: per spec, but undocumented. | One sentence each in the JSDoc. |

## What is good

- Pulling `keepsEssentials` out and calling it first in `keepWithImportance` and `keepReseatFallback` gives one hard invariant
  for every E10 keep path. That makes the safety argument short.
- `SolveVariant` is set at each point a winner is replaced. That resolves finding 3 without threading flags through the code.
- The `deferredFor` closure is small, sorted and pure, and protects more rather than less, which is the right failure direction
  for a retry.
- The validation is unusually honest. It reports the gate miss, classifies the rejected displacements and reports the union
  deviation with the reason the literal version failed. I reproduced its figures independently.

## Scratchpad

The scripts and outputs are under
`/private/tmp/claude-501/-Users-ulasctmac-projects-keyif-catalog-v2/c64d75fc-c2ba-43ae-a70f-78a4fe4fef33/scratchpad/e10b-review/`.
`pkg/` is the patched copy of `src` with the debug hook and the `DEFER_ROUNDS` experiment. `fx.ts` checks the fixtures,
`corpus.ts` replays a corpus, `rows-*.json` holds the per-input rows, and `replay-identical/` holds the gate re-run.

## Review fixes (implementer, 2026-10-31)

Orchestrator decisions: keep the essential drift veto; accept E10b; decide E10f after E10e. Applied:

- **Finding 2.** When `defer` is empty, the variant is the first one and the roomless essentials equal the no-loss retry's
  promote set, the displacement is not solved: it would only repeat the retry, whose verdict is already known (the winner is
  the retry, or the first result that the same keep rule preferred to it). It is reported as the new value
  `displaceRetry: 'duplicate'` (`types.ts`), so the 5% `skipped` gate is not distorted. Deterministic: the condition reads only
  sorted sets and the variant identity. Effect: e9e 10 of 30 triggered are `duplicate` (hs 5 of 7), e9c0 9 of 32 (hs 5 of 8);
  the placed sets of both corpora are identical to the pre-fix run, input by input.
- **Finding 3.** `ESSENTIAL_LOST_ALLOWED` in `layout-replay.ts`: exactly the cell keys `5a2c7b30f7ed`, `caf94fd797ca` and
  `df182ee181bc` with lost categories `['gardirop']` and the reason (essential nightstand drift veto, spec 3.2/Q2). A row is
  allowed only when its cell and its lost categories match exactly; any other or additional loss still fails. Allowed rows are
  listed in the report ("reviewed residuals"). Tests in `eval-layout.spec.ts`: exact match allowed and gate empty; one more
  category or another category fails. `e9c0 --importance --density --reversed-check --gate` now exits 0.
- **Finding 4.** `solveCore` doc: deferred roots go last within each readiness round. **Finding 5:** noted in the same doc
  (the anchor's envelope still counts a deferred member).
- **Finding 6.** New test seam `solveLayoutWith(…, limits, trace)` (observer of the displacement solve, never changes the
  result; tests assert the traced solve equals `solveLayout`). (a) c34: asserts the displacement ran with `reseatBesideChains:
  false`, no relaxed walls and only the sofa promoted. (b) b10: asserts the displaced solve keeps every essential of the winner
  and adds the wardrobe, and that the essential `pinnedDrift` is what makes `keepWithImportance` false. (c) New full-solve case
  (2.6 x 2.6 m, synthetic): displacement `kept`; the displaced scene order is wardrobe, table, chair-1, coffee, chair-2, so the
  protected table group goes before the deferred heads and the deferred chair-2 leaves its table and goes last; b16 asserts
  its deferred wardrobe finds no room. (d), (e) renamed to what they check. (f) New keep-rule case: a non-essential `beside`
  item may be dropped for an essential (E9 rule alone: not), an essential one never.
- **Finding 7.** `reseatedSeats(input) > 0` is checked before the two relation parses.
- **Finding 8.** Budget totals are named (`EARLY`, `LATE`) with how they were chosen, and a guard that the unlimited solve uses
  more than `LATE`.
- **Finding 9.** `deferredFor` JSDoc: follows model dependencies (conservative); `roomlessEssentials` JSDoc: `SEARCH_LIMIT` /
  `DEPENDENCY_UNPLACED` trigger nothing, not even `skipped`.
- **Q1.** Spec 4.4.2 now says the trigger is "the E9 standalone trigger, or an essential unplaced for `RELAX_REASONS`"; 4.4.3
  lists `duplicate`.

Checks after the fixes: scene-engine 861 tests passed (859 before), `tsc` clean, dist rebuilt sha256 `fbfc1d508c68cb37`;
`@keyif/api` `vitest run src/ai` 786 passed, `tsc` clean. Replays: `e9e-* --gate --expect-identical` 495/495, exit 0;
`e9e-* --importance --reversed-check --gate` exit 0 (reversed 495/495, essentialLost 0); `e9c0-* --importance --density
--reversed-check --gate` exit 0 (reversed 497/497, essentialLost 0, reviewed residuals 3). Metrics against the previous run:
essentialPlacedShare, evalEssentialCoverage, placed counts, trades and the four targets unchanged (e9e hard .958/.958, all
.974 → .975; e9c0 hard .946 → .949, all .970 → .972); `displaceRetry` e9e duplicate 10 / rejected 20 (was rejected 30), e9c0
duplicate 9 / kept 1 / rejected 22 (was kept 1 / rejected 31), skipped 0; solve p95 E9 → E10b 182 → 202 ms (e9e, 1.11x) and
186 → 194 ms (e9c0, 1.04x), max 986 ms (timing noise between runs of a few ms).

## E10b2 review

Reviewer: the same independent sub-agent, 2026-11-01. Scope: the uncommitted E10b2 diff on HEAD `69a04c92`:
- `solve.ts`, `layout/index.ts`, `noLoss.test.ts`
- `layout-replay.ts` `tradesOf`, `eval-layout.spec.ts`
- the new fixture `e9-e10b2-c31.json` and `AI-07-E10b2-validation.md`

I checked it against spec 4.4b and re-review 2 R2-1. Read-only apart from this section.

**Verdict: approve.** I found no blocker. Two small test additions are recommended (E2-3).

Evidence I re-ran:
- **Tests:** `vitest run src/layout` 227/227; `eval-layout.spec.ts` 33/33.
- **4.8 byte-identical gate:** 495/495 identical and deterministic, exit 0, dist not stale (sha256 `809ffb36ade83ea2`).
- **Emulated e9c0 gate:** `e9c0-* --capacity g1 emulated --capacity-a 0.1 --density --reversed-check --gate` exits **0**.
  - essentials lost: 0
  - residuals: the 3 b10 wardrobes
  - essential trades: b16 gardirop, c19|1 yatak-basligi
  - no `(e)` row: against the captured E8 arm, c31|1 shows no curtain loss, because E8 did not place it either

Findings:
- **E2-1 Correctness: OK.**
  - `essentialTradeOk` matches 4.4b's formula: roots are absolute, and `essentialPlaced(c) − essentialPlaced(f) ≥ 2 × lost`, as
    a net difference.
  - The net reading matches E9's `gain >= 2 * dropped`. The tests pin it down: net 0 and net +1 rejected, net +2 kept.
    Spec 4.4b's test bullet "2-for-1 is kept" means net; one word in the spec would help ("net").
  - Whenever an essential is lost and the rule passes, `essentialPlaced(candidate) > essentialPlaced(first)`. So
    `keepWithImportance` always takes the essential branch, with its side-on cap and drift veto. A traded essential never
    reaches the E9 branch.
  - In `keepReseatFallback`, the equal-count clause is at least as strict as the essential branch on both side-on (≤ 1) and drift
    (every item, not only essentials). So it cannot accept a trade that branch rejects.
- **E2-2 Root identity: as specified.** `rootsOf` (`solve.ts:485-506`) is a FLOOR request with no dependency on another
  *requested* item that is not another request's group member. That is the spec's "standalone FLOOR or group anchor". Its
  edges:
  - A FLOOR item with an item dependency (a wardrobe `beside` the bed) counts as a non-root, so the tier could trade it. But
    `beside`, `under` and `centeredOn` have a measurable point distance, so the unchanged essential drift veto
    (`pinnedDrift(…, dropped = true, essential)`) blocks dropping it.
  - When the relations do not parse, every FLOOR item is a root: conservative.
  - `rootsOf` uses the default `GROUP_OPTIONS`, not the winner's variant. That is harmless: the reseat-off chairs keep their
    model `beside` dependency, so they are non-roots either way.
- **Orchestrator position, drift veto over the 2-for-1 tier: agree.** In practice the tier then trades only essentials without a
  measurable point relation: curtains on a window, wall, ceiling and wall-relative items. That is exactly the c31|1 class.
  - An essential lamp `onSurface` a desk, or a nightstand `beside` a bed, is never dropped. That is the right conservative default
    before the judge sees P2.
  - The implementer measured the alternative and it made no difference on c31|1, so nothing pushes toward relaxing the veto now.
- **E2-3 Tests (Low): two cases worth adding.**
  - (a) The veto overriding the tier: an essential `beside` or `onSurface` item given up for net +2 essentials is rejected by
    `keepWithImportance`. This pins the orchestrator's decision, which today only a doc comment states.
  - (b) A mixed loss: a root plus a non-root essential given up for a large net gain is rejected. In `tradesOf` both must then
    stay in `essentialLost`, not `(e)`. The current spec covers only a member TV unit.
  - The c31 fixture test is good: `solveTwice` plus `reversed`, validator ok, reachable.
- **E2-4 Replay classification: does not hide real losses (Low note).**
  - `tradesOf` relabels a lost essential as `category(e)` only when `essentialTradeOk(ref, baseline, candidate)` holds across
    the arms. It is still listed per cell, and a root loss or a net shortfall leaves every lost essential in `essentialLost`.
  - `essentialTradeOk` counts items in `excluded` (the density drop) that the baseline placed. It does not exclude them, so
    that can only make the result more conservative (more losses), never fewer.
  - The relabel does not apply the drift veto or the side-on cap: it is a cross-arm accounting rule, not the solver decision. Say
    so in the `tradesOf` doc, and keep `(e)` rows in the report so the judge can see them.
  - On today's corpora the path fires 0 times (a curtain or wall essential traded in core rooms: 0, per the validation and my
    run).
- **E2-5 Determinism, reversed, byte identity: OK.**
  - The functions are pure and sort-free, with set and count arithmetic only.
  - Reversed 497/497 on the emulated gate.
  - Without importance `essentialTradeOk` is never called: `keepWithImportance` returns first, the reseat guard is behind
    `hasImportance`, and `tradesOf` runs only for `important` inputs. 4.8 holds at 495/495.
  - Exporting it from the package index is justified by the replay. The API does not call it directly, only through
    `keepWithImportance` and `keepLayoutSolve`, which is intended (4.4b).

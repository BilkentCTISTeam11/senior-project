# AI-07 E10b validation: essential-aware no-loss, reseat and displacement retry

Spec: `AI-07-E10-spec.md` 4.4 (with sections 3, 7, 9, 11; review `AI-07-E10-spec-review.md` findings 1-4, Q2, Q3, Q12; the
orchestrator decision at the end of `AI-07-E10a2-validation.md` naming four target inputs). Base `feature/ai-assistant`
`24741b52` (E10a2); uncommitted at the time of writing. Implementation: Claude sub-agent (the session was restarted once; the
partial edits were re-read and finished). No paid call, no `pnpm install`, no DB access; nothing under
`apps/api/test/live/eval/out/` was written; `judge-history/` was not touched.

## Changes (`packages/scene-engine/src/layout`)

1. **`solveRetries` (spec 4.4.4, finding 1).** The body of `solveLayoutWith` moved into `solveRetries(input, zones, comfort,
   full)`; `solveLayoutWith` only calls it, so E10d can wrap every return path there. `solveLayoutWith` takes an optional fourth
   argument `limits` (default `LAYOUT_LIMITS`), a test seam to exhaust the budget on purpose.
2. **Keep rule (4.4.1).** The no-loss retry and its relaxed variant keep by `keepWithImportance` (without importance it is exactly
   `keepNoLossRetry`). `keepsEssentials` is factored out of `keepWithImportance`.
3. **Reseat fallback (4.4.2).** Trigger with importance: the E9 standalone trigger **or** an essential request unplaced for
   `RELAX_REASONS` (any anchor/group); still only when `reseatedSeats > 0` (deviation 1). Keep rule (`keepReseatFallback`):
   `keepWithImportance`, else the E9 equal-count reseat clause only when no essential is lost.
4. **Displacement retry (4.4.3, findings 3-4, Q12).** `winnerVariant = { keys, relax, groupOptions }` is tracked beside the
   winner (first solve and promoted retry: default; relaxed retry: its `relax`; kept reseat fallback: `reseatBesideChains:
   false`). After the reseat fallback, when the winner leaves an essential unplaced for `RELAX_REASONS`
   (`roomlessEssentials`), one more `solveCore` runs with the winner's variant, those essentials in `promote` and a new `defer`
   set (`deferredFor`): every non-essential FLOOR request the winner places, except the targets and group anchors that a
   promoted request depends on, followed transitively through model dependencies and effective group anchors. `solveCore` /
   `solveWith` take `defer`; the root comparator is `promote(hb) - promote(ha) || defer(ha) - defer(hb) || basePriority` on group
   heads; a deferred member of a non-deferred anchor leaves the group head (sorted on its own, last) and leaves the anchor's E9c
   transaction (`softMembers`). Kept by `keepWithImportance` against the winner, with the budget left;
   `search.displaceRetry: 'kept' | 'rejected' | 'skipped'` (new field in `types.ts`).
5. **Budget skip (4.4.4).** The early `noLossRetry: skipped` return also sets `displaceRetry: 'skipped'` when an essential is
   unplaced for `RELAX_REASONS`; the late path sets `skipped` when the retries left no budget.
6. Without importance `roomlessEssentials` is empty, so no displacement or new trigger runs and `displaceRetry` is absent.
   `deferredFor` is exported for tests only (not in the package index).

## Tests

- `pnpm --filter @keyif/scene-engine test`: **48 files, 859 tests passed** (849 before; `noLoss.test.ts` +10, describe
  "AI-07 E10b essential-aware retries"). Every solve case goes through `solveTwice` and, where a layout is asserted, `reversed`:
  - keep rule (synthetic results): a p2 traded 1-for-1 for an essential is kept (E9 rule alone: not), the reverse is not; one
    more p4 never beats a non-essential p3 root with its p2 guest although `better(counts)` prefers it; an essential is never
    traded for any number of non-essentials (E9 rule alone would keep +4 for one non-root), also through `keepReseatFallback`;
  - decision 3 / Q2 on new fixture `e9-e10b-b10.json` (e9c0 b10|home-office|2, filled + density): with the brief's essential
    nightstands the displacement places the wardrobe only by moving a nightstand 2.2 m off its `beside` point and is
    `rejected`; with the nightstands non-essential the promoted retry is kept with the wardrobe and the drift;
  - displacement `kept` on new fixture `e9-e10b-b16.json` (e9c0 b16|home-office|3): the optional p3 wardrobe gives way to the
    essential desk chair and the bookcase `against` the window wall; the stripped (E9) input keeps the wardrobe, no field;
  - defer set: placed non-essentials deferred, the sofa anchor together with its coffee table; an essential chair promoted in a
    non-essential dining group keeps its table out of `defer`, its non-essential sibling chair deferred alone (finding 4);
  - c34|3 style (`e9-e9e-c34.json`, dining group, bed, wardrobe and sofa essential): reseat fallback `kept`, then the
    displacement runs on the fallback's variant (`rejected`), fallback essentials and the chair row kept; unmarked input: E9;
  - budget: `limits.total` 400 → `noLossRetry: skipped` and `displaceRetry: skipped`; 1150 → `displaceRetry: skipped` after the
    retries; deterministic; without fields absent on both paths;
  - without fields: every E9 fixture and the two new fixtures stripped carry no `displaceRetry`; all earlier no-loss tests pass
    unchanged.
  - `importance.test.ts`: the E10a1 case "the fields change no solve" no longer holds by design; it now asserts the first
    (preference) solve and the promoted count are unchanged by the fields and the marked solve is deterministic.
- `tsc --noEmit` `@keyif/scene-engine`: clean. `pnpm --filter @keyif/api exec vitest run src/ai`: **44 files, 786 passed**;
  `tsc --noEmit` `@keyif/api`: clean. Dist rebuilt (`pnpm --filter @keyif/scene-engine build`), sha256 `7185ef809d56ea93`, no
  stale-dist warning.

## $0 gates

`pnpm --filter @keyif/api exec tsx test/live/eval/layout-replay.ts … --out <scratchpad>`; frozen brief index list sha256
`21c33eb1…f0c` (1412 files).

| replay | result |
| --- | --- |
| `e9e-* --gate --expect-identical` (standing gate 4.8) | **495/495 byte-identical**, 495/495 deterministic, moved 0, **exit 0** |
| `e9e-* --importance --reversed-check --gate` | 463/495 identical to E9, deterministic 495/495, reversed 495/495, placedDrops 0, essential trades 2 (b14 perde), essentialLost 0, **exit 0** |
| `e9c0-* --importance --density --reversed-check --gate` | deterministic 497/497, reversed 497/497, inputs losing ≥ 2 placed 0, essential trades 2 (b16 gardirop, c03 konsol-dresuar), **exit 1: `essentialLost` 3** (the three b10 targets below, as in E10a2) |
| `e9c0-* --density --reversed-check --gate` (E9 arm) | reversed 497/497, exit 0 |

The replay compares against the captured arm (E9 on `e9e`, E8 on `e9c0`). For the spec's E10b-vs-E9 gates both solver arms were
also solved per input with the same reference essentials (scratch script over `replayEntry`, `--importance` fill vs none, density
on `e9c0`):

| corpus / split | essentialPlacedShare E9 → E10b (n) | evalEssentialCoverage E9 → E10b (n) | eval losses / gains | essentials lost / gained vs E9 | placed E9 → E10b | displaceRetry | p95 ms E9 → E10b | max ms |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| e9e hard | .958 → .958 (331) | .956 → .956 (432) | 0 / 0 | 0 / 0 | 658 → 658 | rejected 7 | 203 → 202 | 974 |
| e9e train | .969 → .971 (864) | .974 → .976 (757) | 0 / 2 | 0 / 2 | 1539 → 1541 | rejected 17 | 174 → 192 | 581 |
| e9e validation | .990 → .990 (603) | .987 → .987 (376) | 0 / 0 | 0 / 0 | 798 → 798 | rejected 6 | 133 → 153 | 699 |
| e9e all | .974 → .975 (1798) | .972 → .973 (1565) | 0 / 2 | 0 / 2 | 2995 → 2997 | rejected 30 | 178 → 196 (1.10x) | 974 |
| e9c0 hard | .946 → .949 (336) | .925 → .925 (452) | 0 / 0 | 0 / 1 | 669 → 669 | rejected 8 | 191 → 190 | 970 |
| e9c0 train | .965 → .969 (865) | .968 → .971 (758) | 0 / 2 | 0 / 3 | 1544 → 1547 | kept 1, rejected 17 | 181 → 216 | 569 |
| e9c0 validation | .990 → .990 (606) | .984 → .984 (377) | 0 / 0 | 0 / 0 | 803 → 803 | rejected 6 | 115 → 121 | 187 |
| e9c0 all | .970 → .972 (1807) | .960 → .961 (1587) | 0 / 2 | 0 / 4 | 3016 → 3019 | kept 1, rejected 31 | 182 → 187 (1.03x) | 970 |

Inputs where the arms differ: e9e b14|home-office|1 and |3 (promoted retry kept: +kanepe essential +hali, −perde p4); e9c0
b14|home-office|3 (same), b16|home-office|3 (displacement kept: +calisma-koltugu, +kitaplik essential, +hali, −gardirop p3), c31|1
(retry kept: −gardirop non-essential, +s6, eval coverage equal), c03|2 (retry kept: +essential s1, −konsol-dresuar, non-essential). The
replay's own per-split table (vs the captured arm) gives the same candidate shares (e9c0 hard .938 → .949, eval .905 → .925).

Spec 4.4 gate check:
- validator ok / reachable / deterministic / reversed: unshippable arms 1 (e9e) and 2 (e9c0) in both arms, none regressed;
  deterministic and reversed clean everywhere. **Met.**
- `evalEssentialCoverage` losses − gains ≤ 0 per split: 0 − 0, 0 − 2, 0 − 0 on both corpora. **Met.**
- `essentialPlacedShare` up on the hard suite and not down elsewhere: e9c0-hs .946 → .949 (up); **e9e-hs .958 → .958 (flat:
  not met)**; nowhere down.
- placedDrops within the gate, placed-count drop ≤ 2%: placed counts never drop (both corpora +2/+3); `essentialTrades` listed
  above. **Met.**
- S2 tolerances: e9e `--importance` vs E9 paired deltas ≤ 0.004 on every quality metric (orientationErrorsNamed +0.004,
  groupCohesion −0.002, walkway +0.001); e9c0 importance vs E9 arm differ by ≤ 0.001 on every mean. **Met.**
- solve p95 ≤ 1.5x E9 arm, every input < 2 s: 1.10x (e9e), 1.03x (e9c0); max 974 ms. **Met.**
- `displaceRetry: skipped` ≤ 5% of triggered hs inputs: 0 of 7 (e9e-hs), 0 of 8 (e9c0-hs). **Met.**
- c34 inputs by cell: e9e-hs c34|1-3 and e9c0-hs c34|1-3 solve exactly as the E9 arm (no essential unplaced for room, no trade);
  the wardrobe stays non-essential until E10e, as the spec expects.

## The four named target inputs (orchestrator decision, `AI-07-E10a2-validation.md`)

| target (e9c0) | E9 arm | E10b | outcome |
| --- | --- | --- | --- |
| b14\|home-office\|3 `745165b903ac` | 3 placed, `kanepe` (essential) lost vs E8 | 4 placed, `kanepe` placed (promoted retry kept by the essential branch; perde p4 traded) | **recovered** |
| b10\|bedroom-small\|2 `5a2c7b30f7ed` | `gardirop` unplaced | unplaced; displacement `rejected` | explained |
| b10\|home-office\|1 `caf94fd797ca` | `gardirop` unplaced | unplaced; displacement `rejected` | explained |
| b10\|home-office\|2 `df182ee181bc` | `gardirop` unplaced | unplaced; displacement `rejected` | explained |

Explanation of the three b10 inputs (same brief, 3.2-3.4 x 3.1-3.6 m rooms): bed, both nightstands (`beside` the bed, model
point relations), wardrobe and rug are all must-have. The displacement retry does place the 2.29 m wardrobe (in home-office|2 it
places all 7 items), but only by moving an essential nightstand 1.8-2.2 m off its `beside` point. E8 did the same: its captured
layouts have a nightstand 2.33 m off its point (and in bedroom-small|2 the second nightstand unplaced). Spec 3.2/Q2 makes an
essential point-relation item's drift a veto, so the result is rejected; with the nightstands non-essential the same input keeps
the wardrobe (test above). Recovering them would need either relaxing the essential drift veto or a different placement (E10f
territory); not changed without a decision. E10b adds no essential loss against the no-importance arm (0 on both corpora).

## Displacement outcomes (e9e `--importance`, 30 triggered, all rejected)

Classified by re-running the triggered inputs with a temporary debug hook (removed): no deferrable item 12 (the promoted
essential competes only with essentials); the displaced solve loses another essential 9 (mostly a bedroom-small where the
promoted wardrobe takes the bed's wall: b20, b23, b24); no essential gain 5; essential drift veto 4 (b10 nightstands as above,
b17 lambader). On e9c0 one displacement is kept (b16|home-office|3).

## Deviations and notes

1. **Reseat fallback trigger is a union, not a replacement.** Spec 4.4.2 says that with importance the trigger *is* "an essential
   unplaced for `RELAX_REASONS`". Implemented literally, e9e-hs c34|3 lost its non-essential `tv-unitesi` (an eval essential)
   that the E9 fallback places, failing the per-split `evalEssentialCoverage` gate (hard .956 → .954). The trigger is now the E9
   standalone trigger or an essential one; the importance keep rule still forbids giving up an essential. For the architect
   re-read.
2. **Transitive protection in `deferredFor`.** Targets and anchors of promoted requests are protected through chains (model
   dependencies and effective group anchors, transitively), a superset of "direct group members or dependents".
3. **Deferred members.** A deferred member of a non-deferred anchor is sorted as its own head (so it really goes last) besides
   leaving the anchor's transaction; a member of a deferred anchor stays with it.
4. **Displacement runs even with an empty `defer`** (spec: "solve once more"); 12 of the 30 e9e runs are such repeats of a
   promoted solve. Cheap (p95 within 1.10x) and reported as `rejected`; skipping them would be a spec change.
5. **Test seams.** `solveLayoutWith(…, limits?)` for the budget tests; `deferredFor` exported for tests. The deferred-sofa /
   coffee-table ordering and the "essential chair not deferred" cases are tested on the `defer` set (unit), not by a full solve
   that observes the order; the c34 case shows the displacement ran after a kept fallback but cannot observe the variant
   directly (asserted through the outcome: fallback chairs and essentials kept).
6. **Gate shortfall:** `essentialPlacedShare` is flat on `e9e-hs` (up on `e9c0-hs`). Per spec section 8 a missed E10b gate is the
   condition for the contingent E10f; decision is the orchestrator's.
7. The `e9c0 --importance` gate still exits 1 on the three b10 inputs (strict `essentialLost` vs the captured E8 arm, kept strict
   by the orchestrator decision); b14|home-office|3 no longer fails it.

## Files

- Changed: `packages/scene-engine/src/layout/solve.ts`, `types.ts`, `noLoss.test.ts`, `importance.test.ts`.
- New: `packages/scene-engine/src/layout/__fixtures__/e9-e10b-b10.json`, `e9-e10b-b16.json` (e9c0 captures with importance filled
  from the frozen brief index and the density drop applied; synthetic eval briefs and fixture catalogue only), this file.

## Review fixes

`AI-07-E10b-review.md` (approve with minor changes): findings 2-9 and Q1 applied; details and re-run numbers in its "Review
fixes" section. In short: displacement that would only repeat the no-loss retry is reported `duplicate` and not solved (e9e 10,
e9c0 9 of the triggered runs; no placed set changes); the three b10 cells are a reviewed allow-list (`ESSENTIAL_LOST_ALLOWED`)
in the replay gate, so `e9c0 --importance --gate` exits 0 and any other essential loss still fails; tests strengthened with a
`trace` seam; spec 4.4.2/4.4.3 updated. Deviations 4 and 7 above are superseded by these fixes. Scene-engine 861 tests, dist
sha256 `fbfc1d508c68cb37`.

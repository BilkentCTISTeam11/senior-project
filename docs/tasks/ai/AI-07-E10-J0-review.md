# AI-07 E10 J0 review: three-arm judge tooling

Date 2026-11-01. Reviewer: independent code reviewer (Claude sub-agent). Scope: the uncommitted J0 diff on
`feature/ai-assistant` @ `f38db23f`: `apps/api/test/live/eval/{judge-arms.ts (new), judge.ts, aggregate.ts, layout-replay.ts,
judge-merge.ts}`, `apps/api/src/ai/eval/eval-judge-arms.spec.ts` (new) and `docs/tasks/ai/AI-07-E10-J0-validation.md`, against
`AI-07-E10-spec.md` 4.7 and 6. `AI-07-E10e-P2-diag.md` was not reviewed.

## Verdict: approve with fixes

The core is sound. Pairing by `briefId|templateKey|repeat`, the left-out list, the per-split paired statistics, the exact sign
test and McNemar, and the "original grade only" convention are all correct. That convention reproduces both published rounds
exactly, which is the strongest test in the suite. Blinding of the inbox content holds on the real corpora (checks below).

Fix F1 and F2 before the round starts. F3 (the "also reported" warning and tight-room numbers) is small; build it before
grading so it is not an ad-hoc join done after the grades are seen. The rest are low.

## What I checked (evidence)

- Tests: `vitest run src/ai/eval/eval-judge-arms.spec.ts`: 11/11 pass. `eval-judge.spec.ts` and `eval-layout.spec.ts`: 45/45 pass.
  `tsc --noEmit` exit 0.
- Two-arm compatibility: the two-arm opaque ids (`${run}:${cellKey}`, `dup:${run}:${cellKey}`, anchors) and the 10% duplicate
  rule are byte-for-byte the code at HEAD. `mergeJudge` only skips entries that have `arm`, and history keys have none.
  `judge-history/e9` and `e9e` reproduce the published tables (tests 10 and 11).
- Real dry run, scratch only:
  `--render-arms e9c0-hs+e9c0-v:E8,e9e-hs+e9e-v:E9,e10e-hs+e10e-v:E10 --count --slice 40 --slice-seed 11`, then `--select`
  rendered to the scratchpad. Hard suite 90, validation 121 complete, 38 left out, 390 renders, 30 duplicates (10 per arm).
- Blinding of the content: I compared line patterns across all 390 original renders (digits and quoted strings normalised).
  - No line pattern differs between arms by more than 15 percentage points.
  - The differences that exist are content, not format: for example, E10 more often chooses a non-paint-white wall finish.
  - `ROOM_OVER_CAPACITY` is never printed. The renderer prints no warnings, so E10's arm-only warning cannot leak.
  - Inbox file names are 8-hex opaque ids, batch files list ids in a seeded order, and there is no run id, cell key or arm name.
- Statistics:
  - `binomialCdf` sums in log space; it is exact to about 1e-15 for n ≤ a few hundred.
  - `signTest = min(1, 2·P(X ≤ min(w,l)))` drops ties, which is the standard exact two-sided form.
  - McNemar `pAWorse = P(X ≥ aOnly | n = aOnly+bOnly, ½)` is correct, and A = E10 in `E10-E9`.
  - SD is the sample SD (n−1) and SE = SD/√n.
  - All pairings share the denominator "requests with every arm graded", as spec 6 requires.

## Findings

### F1 (Medium): a re-run of a rejected batch can never be accepted
`judge-arms.ts:287-289`: `seen.add(out.batch)` runs before the completeness and anchor checks, and a second output for the same
batch is rejected as `unknown`.

**Scenario.** Batch 07 fails the anchor check. Per the protocol ("discarded, re-run once"), the orchestrator keeps the failed
file and adds the re-run as `outbox/batch-07-rerun.json`. Files are read in sorted order, so the failed `batch-07.json` is read
first and rejected (`anchors`). The valid re-run is then rejected as `unknown`. The batch's ~10 requests drop out of every
pairing and the merge stays `inconclusive`.

The reverse order is a problem too. If the re-run sorts first, a stale second output is silently ignored, so behaviour depends
on file naming. `mergeJudge` has no such dedupe, so it would use both outputs.

**Fix.** Accept the **first valid** output per batch: mark the batch seen only once it is accepted. Report every other output
for that batch (`rejected: anchors/incomplete`, or `superseded` once one is accepted). Add a test with a failed output plus a
valid re-run under another file name. Alternatively, document that a re-run must overwrite `batch-NN.json`, but the code fix is
about 3 lines.

### F2 (Medium): the McNemar gate's sidedness, and the gate verdicts themselves, are not pre-registered in the tool
`judge-arms.ts:240,384-388`, `aggregate.ts:408-411`. The report prints both `pTwoSided` and `pAWorse`. Spec 6 says the McNemar
"does not show E10 worse at p < 0.1", and neither the tool nor the validation doc says which p decides that.

The two readings differ. With 8 vs 3 discordant pairs (E10-only vs E9-only):

| reading | p | at p < 0.1 |
| --- | --- | --- |
| one-sided (`pAWorse`) | 0.113 | E10 not shown worse; passes |
| two-sided (`pTwoSided`) | 0.227 | passes |

With 9 vs 3 discordant pairs:

| reading | p | at p < 0.1 |
| --- | --- | --- |
| one-sided (`pAWorse`) | 0.073 | E10 worse; fails |
| two-sided (`pTwoSided`) | 0.146 | passes |

A two-sided p alone also cannot say "worse": a small two-sided p with E10 better would wrongly read as a fail unless the reader
also checks `aOnly > bOnly`.

More generally, the pass and veto rules are left for a human to read off tables:
- the deltas are printed to 3 decimals, while the thresholds compare at the boundaries (≤ −0.3, ≥ +0.30, ≥ 0);
- `count ≤ E9 + 3` and the held-out direction must be assembled by hand from separate tables.

**Fix.**
1. Record in the spec or the validation doc, before the round, that the CRAMPED McNemar uses the one-sided `pAWorse` (E10 =
   A in `E10-E9`) with "worse" meaning `pAWorse < 0.1`. That is the natural reading of a directional "not worse" rule.
2. Better: add a small `round3Gates(analysis)` that evaluates every section-6 rule on unrounded numbers and prints
   PASS/FAIL/VETO per rule for `hard`, plus the held-out check on `validation`. Each rule is a one-liner over the existing
   analysis. Test it on the synthetic three-arm fixture.

### F3 (Medium): the warning share and the tight-room breakdown ("also reported", spec 6) are missing
Validation doc decision 7. These are report-only, not gates. But they are part of the pre-registered round 3 report, and doing
them later as a manual join after the grades are visible is the kind of post-hoc step the protocol tries to avoid.

The data exists and the change is small:
- `CellResult.warnCodes.ROOM_OVER_CAPACITY`: 32 cells in `e10e-hs` and 27 in `e10e-v`. Only E10 can carry it.
- `CellResult.candidateFootprints.tight`: 42 of 103 cells in `e10e-hs` and 58 of 143 in `e10e-v`. It is present only on E10
  cells.

**Fix (about 40-60 lines and one test).**
1. In `writeArmsJudge`, write per request into `key.json` (orchestrator only):
   - `overCapacity` per arm, from each arm's own cell;
   - `tight`, from the E10 cell. Pre-register that tightness is defined by E10's own cell and applied to all three arms of the
     request.
2. In `analyseArms`, report:
   - for E10, the warned renders, CRAMPED among warned (precision) and warned among CRAMPED;
   - per split, the existing pairing and tag block restricted to tight requests and to the others. Reuse the same code over a
     filtered `requests` list.

### F4 (Low): the default pairing direction depends on the CLI arm order
`judge-arms.ts:55-59,277`. `defaultPairings` takes "later minus earlier" in the order the arms were given. If
`--render-arms e10e-hs:E10,e9e-hs:E9,e9c0-hs:E8` is typed, the pairings become `E8-E10`, `E8-E9`, `E9-E10`. Every Δ then flips
sign, and `pAWorse` becomes "E8 worse".

The report labels the pairings correctly, but the section-6 gates name `E10-E8` and `E10-E9`, which would not exist.

**Fix.** Either fix round 3's pairings explicitly (a `--pairings E10-E8,E10-E9,E9-E8` option stored in the key), or have F2's
gate evaluator refuse a key without `E10-E8` and `E10-E9`.

### F5 (Low): an existing judge directory is overwritten without warning
`judge-arms.ts:198-208`. A second `--render-arms --out <same dir>` (for example after a seed or selection change) rewrites
`key.json` and adds new inbox files beside the old ones. Any outbox already graded against the old key is then unreadable
(every batch becomes `incomplete`). The old key, which is the only map from ids to arms, is lost.

`judge-export.ts` and `--render` have the same gap, so this is not a regression. It matters more here, though, because round 3
is one pre-registered, roughly 42-batch paid run.

**Fix.** Refuse when `<out>/judge/key.json` exists, unless `--force` is given.

### F6 (Low): the opaque ids can be reproduced by anyone who can read the repo
`layout-replay.ts:1014`, `judge.ts:138`. The ids cannot be predicted from the inbox alone. But the seed derives only from the
`--render-arms` text plus the selection hash, which will be written in the round report, and the cell keys are in
`out/*/cells.jsonl`. A subagent with repo read access could therefore recompute `opaqueOf(seed, "E8:e9c0-hs:<cellKey>")` for
every id.

`key.json` also sits in the same `judge/` directory as `inbox/`, which is the same as rounds 1 and 2. The protocol relies on
subagents reading only `inbox/` and `rubric.md`.

**Fix (cheap hardening).**
- Mix a random nonce (`crypto.randomBytes(16)`) into the seed and record it only in `key.json`. Reproducibility is unaffected,
  because the key stores every mapping.
- Optionally write `key.json` one level up (`<out>/key.json`) so that the directory handed to subagents contains no key.

### F7 (Low): requests excluded because of an arm's failure are not visible in the merge report
`judge-arms.ts:136-142`, `renderArmsReport`. Exclusion is asymmetric:

| arm | renderable cells | failures |
| --- | --- | --- |
| E8 | 226 | |
| E9 | 224 | |
| E10 | 215 | E10-only timeouts and BUDGET_TOO_LOW, for example c13 ×3 and c28/c30/c31 |

Requests where only E10 failed leave the judged set, which can flatter E10 if the failures sit in harder rooms. Spec 6 accepts
"pairs present in all three runs; missing arms listed". The list is in `key.json` and on stdout at render time, but not in the
report the gates are read from.

**Fix.** Have `renderArmsReport` add a line per split: "left out: N; arm-only failures: E8 a, E9 b, E10 c" (from
`key.missing`).

### F8 (Low): a selection without a split restricts every split
`judge-arms.ts:83,138`. `readSelection` accepts a bare array (`{ keys }` with no `split`). That restricts **all** splits, so an
array-form `selection.json` would silently cut the hard suite down to the slice keys.

**Fix.** Require `split` (`--slice` always writes it), or reject the array form.

### F9 (Low): test gaps
- No test for F1: a duplicate output, or a re-run, for one batch.
- `eval-judge-arms.spec.ts:204` compares `pAWorse` with `mcnemarExact(3, 3).pAWorse`, which is tautological. Assert the number
  instead: `P(X ≥ 3 | 6) = 0.65625`.
- Blinding is asserted for one inbox file and one pattern (`run-a|run-b|cfg-`). Assert over **all** inbox `.txt` and
  `batch-*.json` files that no arm name, run id, cell key or `split` appears.
- No test that arms are mixed across batches: for example, with 3 arms × 30 requests, no batch is single-arm, and every arm
  appears in at least 80% of batches.
- The `--slice` CLI path (the default `validation` split and the written `selection.json`) is not exercised end to end. Only
  `pickSlice` is tested.

### F10 (Low, doc): the batch count in the validation doc is wrong
`AI-07-E10-J0-validation.md`, "Combined inbox": it says "130 requests, 390 renders, plus 30 duplicates, gives **42 batches**".
The tool gives **39** batches: duplicates join existing batches rather than opening new ones. 30 batches hold 11 cells and 9
hold 10, plus 2 anchors in each. I reproduced this with the same arguments and seed 11; the batch count does not depend on the
seed.

Spec 6's "about 42" was an estimate. Correct the doc so the subagent plan (7-10 subagents) is sized on 39.

## Notes (no change needed)

- Rendering is the captured result, rebuilt with `rebuildCore(p, input, captured, captured)`. The implementer's check that this
  equals the live `renders/<cellKey>.txt` for 363/363 is the right evidence that it is "that run's own plan".
- The held-out slice:
  - uses only complete-in-all-arms presence, never render content;
  - is stratified round-robin by brief, independent of input order, and restricted to `validation` by default;
  - gives 40 requests over 7 briefs (6/6/6/6/6/5/5) on the real data.
  The seed is the orchestrator's choice. Record the chosen seed in the spec before rendering (it is also stored in
  `key.selection`).
- Duplicates are placed deterministically into the smallest other batch. That is the same rule as rounds 1 and 2; it reveals
  no arm.
- The E8 test-retest against rounds 1-2 (spec 6 "Reported") is also not in J0. It is feasible with a `cellKey` join: 89 of the
  98 `judge-history/e9`/`e9e` baseline cell keys are E8 cells in this inbox. It could be bundled with F3.

## Verification of fixes (2026-11-01, same reviewer)

Scope: the uncommitted fix diff on `feature/ai-assistant` (HEAD `87bf4085`, with the pre-registration in `41017257`) and the
"Review fixes" section of `AI-07-E10-J0-validation.md`. I made no repo changes and no API calls ($0). All trial output went to
the scratchpad (`.../scratchpad/j0-review/v2/`).

### Evidence

- **Tests and typecheck.** `vitest run` of `eval-judge-arms`, `eval-judge` and `eval-layout`: 64/64 pass, including the
  `judge-history/e9` and `e9e` reproductions. `tsc --noEmit`: exit 0.
- **Real end-to-end run.** Arms given in reversed order (`--render-arms e10e-hs+e10e-v:E10,e9c0-hs+e9c0-v:E8,e9e-hs+e9e-v:E9`),
  then `--count --slice 40 --slice-seed 11 --out`, then `--select ... --out`:
  - 390 renders in 39 batches; pairings `E10-E8, E10-E9, E9-E8`; a 32-hex nonce; `tightFrom` E10, with 55 tight requests over
    hard and validation;
  - a second `--slice` into the same `--out` and a second render both refused, with exit 1.
- **Synthetic outbox.** I graded every batch with exact anchors and random scores and tags, then ran
  `judge-merge --dir ... --retest judge-history/e9,judge-history/e9e`:
  - graded 390/390 and 39/39 batches accepted;
  - every gate row was evaluated and checked by hand (below);
  - left out per split: hard 15 (E10 7, E9 2, several arms 6); validation 23 (E10 6, several arms 17);
  - the E10 warning row: 28 warned, precision 0.25, recall 7/23;
  - tight and other blocks: hard 37/53, validation 18/22;
  - retest: 89 E8 cells matched against each history round.

### Findings

| finding | status | note |
| --- | --- | --- |
| F1 | Fixed | `acceptOutputs` uses the first complete output with anchors in range per batch. A later output is `superseded`, failed outputs keep their reason, and a batch with only failed outputs is no longer counted as missing (it was answered). Tests cover both file orders. The two-arm `mergeJudge` is unchanged; this is not a regression. |
| F2 | Fixed | Spec 6 now pre-registers one-sided `pAWorse` < 0.1 in `E10-E9` (`41017257`). `round3Gates` implements it (rules below). `binomialUpper` sums the upper tail directly. The recurrence `p(i+1) = p(i)(n−i)/(i+1)` from `0.5^n` stays representable for n ≤ 1000 (2^-1000 ≈ 9e-302), and log space is used above that. Check: 17 vs 13 gives `pAWorse` 0.2923, which is correct for P(X ≥ 17 \| 30). |
| F3 | Fixed | Per request, `key.json` gets each arm's own `overCapacity` and E10's `tight` (null when unknown; pre-registered in `TIGHT_FROM`). Per split, the merge reports the warning precision and recall per arm, and the full pairing/tag/McNemar block for tight and other rooms. The E8 test-retest against `judge-history` is joined by cell key. |
| F4 | Fixed | `E<n>` arms are ordered numerically. A key without `E10-E8` and `E10-E9` makes `round3Gates` not applicable. |
| F5 | Fixed | An existing `<out>/judge` or `selection.json` is refused. The CLI catches the error and exits 1. |
| F6 | Fixed | A `randomBytes(16)` nonce is mixed into the seed and stored only in `key.json`. The two-arm ids are unchanged. The optional move of `key.json` out of the judge directory was not done; that is acceptable (it is the same protocol as rounds 1-2). |
| F7 | Fixed | The per-split "left out at render" line splits the count by the one arm that was missing. |
| F8 | Fixed | `split` is required, a bare list is refused, and the selection restricts only its own split. |
| F9 | Fixed | The tautology is replaced (0.65625). The blinding test now covers every inbox file. The arm-mixing test and the `--slice` end-to-end test were added. |
| F10 | Fixed | The doc says 39 batches, and `--count` prints `batchesFor`. |

### `round3Gates` rule by rule against spec 6

All comparisons use unrounded means. A delta is an integer sum divided by n once, so an exact ±0.30 compares correctly at the
boundary; the test covers 0.30 and 0.29999999.

| id | spec 6 text | code | verdict |
| --- | --- | --- | --- |
| P1 | E10 vs E8 placementSense Δ ≥ +0.30 (hard) | `E10-E8 placementSense.delta >= 0.3` | correct |
| P2a | E10 CRAMPED count ≤ E9 + 3 | `tags.CRAMPED.a <= b + 3` in `E10-E9` (a = E10) | correct; 23 vs 19 gave FAIL as expected |
| P2b | McNemar does not show E10 worse at p < 0.1, one-sided (pre-registered) | `!(pAWorse < 0.1)` in `E10-E9` | correct; P2 passes only when P2a and P2b both pass |
| P3 | BLOCKS_DOOR not higher than E8 | `E10-E8 BLOCKS_DOOR a <= b` | correct |
| P4 | E10 vs E9 placement Δ ≥ 0 | `E10-E9 placementSense.delta >= 0` | correct |
| V1 | MISSING_ESSENTIAL: E10 above E9 + 3 | VETO when `a > b + 3` | correct |
| V2 | briefFidelity Δ ≤ −0.3 vs E9 | VETO when `E10-E9 briefFidelity.delta <= -0.3` | correct |
| V3a/b | overall Δ ≤ −0.3 vs either arm | VETO per pairing (E10-E8 and E10-E9) | correct |
| H1 | validation: E10 vs E8 placement Δ > 0 | strict `> 0` | correct |
| H2 | validation: E10 CRAMPED not above E9 | `a <= b` (counts) | correct; 9 vs 4 gave FAIL, printed as "overfitting: blocks acceptance" |

Every gate uses the shared denominator "requests with every arm graded" within its split, as spec 6 requires. A split that is
absent or has no graded requests gives N/A, and so do the overall lines (`null`).

### Residual notes (Low, no change required before the round)

- **R1. Verdicts are still filled in on an incomplete merge.** When grading is incomplete, `passed`, `vetoed` and `heldOut` are
  still booleans. The report header says INCONCLUSIVE, and `arms-merged.json` carries `inconclusive: true` beside the gates.
  Anyone reading the JSON must check that flag. Optionally, set the three overall lines to null when `inconclusive`.
- **R2. The test-retest assumes earlier rounds rendered the same text.** The join assumes a history round's `baseline` render of
  a cell key is byte-identical to this round's E8 render. History keys carry no sha, so this cannot be checked from the files.
  The implementer's round-2-vs-round-1 cross-check (98 matched, the published drift) supports it. State this assumption in the
  round 3 report.

### Final verdict: approve

All ten findings are fixed and tested. The gate logic matches spec 6 and its one-sided McNemar pre-registration rule for rule.
I found no regression in two-arm compatibility, blinding or the statistics. The tooling is ready for round 3, once the
orchestrator records the slice seed before rendering.

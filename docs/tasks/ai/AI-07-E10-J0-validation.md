# AI-07 E10 J0 validation: three-arm, cross-run judge tooling

Date 2026-11-01, branch `feature/ai-assistant` on `f38db23f` (not committed). Spec: `AI-07-E10-spec.md` 4.7 (J0) and 6 (round 3).
$0: no Anthropic call, no eval run, no judging. Nothing under `apps/api/test/live/eval/out/` or `judge-history/` was written;
the trial renders went to the scratchpad (`.../scratchpad/j0/`).

## What was built

| file | change |
| --- | --- |
| `apps/api/test/live/eval/judge-arms.ts` (new) | `parseRenderArms`, `loadArms`, `matchArms` (pairing by `briefId\|templateKey\|repeat`, left-out list with the reason per arm), `pickSlice` (held-out slice), `capturedRender`, `writeArmsJudge`, `renderArmCount`; merge: `analyseArms`, `analyseJudgeDir`, `renderArmsReport` |
| `apps/api/test/live/eval/judge.ts` | `ArmRenderItem`; `KeyEntry` cell form `{ kind, arm, run, cellKey, pairId, split, sha, duplicate }` beside the unchanged two-arm form; `armOf`; `buildJudgeBatches` takes arm items (10 duplicates per arm, `DUPLICATES_PER_ARM`) and refuses an opaque-id collision; the two-arm ids and duplicate rule are unchanged; `mergeJudge` skips J0 entries |
| `apps/api/test/live/eval/aggregate.ts` | `binomialCdf`, `signTest`, `mcnemarExact`, `pairedStats` (exact, log space) |
| `apps/api/test/live/eval/layout-replay.ts` | `--render-arms` mode (`renderArmsCli`): `--count`, `--slice/--slice-seed/--slice-split`, `--select`, `--out` |
| `apps/api/test/live/eval/judge-merge.ts` | `--dir <judgeDir> [--write <dir>]` (`mergeArmsDir`); the `<candidateRunId>` form is unchanged |
| `apps/api/src/ai/eval/eval-judge-arms.spec.ts` (new) | 19 tests (below) |

### Rendering

```
pnpm --config.verify-deps-before-run=false --filter @keyif/api exec tsx test/live/eval/layout-replay.ts \
  --render-arms <run>[+<run>]:<arm>,... (--count [--slice <n> --slice-seed <seed> [--slice-split validation] [--out <dir>]] | --out <dir> [--select <file>])
```

- Each arm is the **captured** result of its own run(s), rebuilt from that run's `ProposalCore`
  (`rebuildCore(p, input, captured, captured)`); no solve. Check on the real validation corpora: the rebuilt render equals the
  live run's own `renders/<cellKey>.txt` for **363/363** renders (`e9c0-v`, `e9e-v`, `e10e-v`, every complete request).
- A request is renderable in an arm when its cell is not excluded, its outcome is `OK`, and a capture with a proposal loaded.
  Otherwise it is left out and listed with the reason per arm (`no cell`, `excluded`, `outcome X`, `no capture`, `no proposal`).
  The left-out list goes to stdout and to `key.json` (`missing`).
- Runs are loaded one by one (`loadCorpus` refuses to mix v1 and v2 captures or code states, which arms always do). `+` joins
  several runs into one arm, so the hard suite and the validation slice can share one inbox. A request that one arm holds twice,
  or that two arms put in different splits, is refused.
- `--count` is the dry sizing check (R9). It prints the per-arm cells and renderable counts, the complete requests per split and
  the left-out list. It builds no render.
- `--slice <n> --slice-seed <s>` picks `n` complete requests of the split, stratified by brief: briefs go in a seeded order, each
  brief's requests in a seeded order, taken round-robin. With `--out` it writes `selection.json` (`{ split, seed, n, keys }`).
  Only arm presence is used, never a render.
- `--select <file>` restricts the selection's split; other splits are unrestricted.
- `--out <dir>` writes `<dir>/judge/` as `judge-export.ts` does: `inbox/` (render and batch files), `rubric.md`,
  `judge.meta.json`, an empty `outbox/`, and the orchestrator-only `key.json`. Besides the two-arm fields, `key.json` holds
  `arms: { E8: { runs, renders }, … }`, `pairings`, `cells`, `requests`, `missing` and `selection`.
- Each opaque id is a fresh seeded id. Ten duplicates per arm go into another batch, and two anchors into every batch. More than
  99 batches is refused (the outbox schema takes `batch-NN`).

### Merge

```
pnpm --config.verify-deps-before-run=false --filter @keyif/api exec tsx test/live/eval/judge-merge.ts --dir <judgeDir> [--write <dir>]
```

- Batches are accepted as in `mergeJudge`: the batch must answer exactly its ids, and the anchors may deviate by at most 1 point.
  Rejected batches (`anchors`, `incomplete`, `unknown`), missing batches and invalid outbox files are listed. A partial merge is
  marked `inconclusive`.
- Per split, over the requests whose every arm has a grade:
  - for each named pairing (`E10-E8`, `E10-E9`, `E9-E8` = later minus earlier, or the key's `pairings`) and for each score
    (placementSense, overall, briefFidelity, styleCoherence): the means of A and B, the paired Δ, SD, SE, win / tie / loss and an
    exact two-sided sign test;
  - per-arm counts of every tag;
  - per pairing, an exact paired McNemar on CRAMPED presence (`A only`, `B only`, two-sided p, one-sided p that A is worse), and
    the same for BLOCKS_DOOR and MISSING_ESSENTIAL;
  - a null control per pairing: the pairs whose two renders are byte-identical (by the `sha` in the key, else the inbox file), with
    their Δ.
- Per arm, the duplicate agreement: pairs, mean absolute difference per score, and the per-cell SD of `overall`. Per anchor kind,
  the mean absolute deviation.
- Two-arm keys (`arms: { baseline, candidate }`, or none) are read as arms `baseline` and `candidate`, with the pairing
  `candidate-baseline` and split `all`.

## Decisions on ambiguous points (minimal option)

1. **Original grade only.** The primary numbers use each render's original grade. Duplicates only measure agreement. This is the
   convention that reproduces both published rounds exactly. Averaging the two grades of a duplicated render, as `mergeJudge`
   does, gives different numbers: round 2 placement would be 2.90 / 3.08 and 27 / 11. The two-arm `judge-export` path and
   `mergeJudge` are unchanged.
2. **Requests in a pairing.** Every pairing uses the requests where **all** arms are graded (spec 6: "paired over requests with
   all three arms"), so all pairings share one denominator.
3. **Renderability.** Shippability is not re-checked for captured arms. An `OK` cell was shipped by its own pipeline, so it
   qualifies as is.
4. **Slice seed.** The seed is the orchestrator's choice. The dry run below uses `20261101` only to show the tool. The slice is
   drawn from requests complete in all three arms (presence only), so it always yields 40 renderable requests.
5. **Duplicates.** "10 per arm" is taken literally in multi-arm mode. The two-arm mode keeps 10% overall.
6. **Extra key fields.** Each J0 entry also carries `kind`, `pairId`, `split` and `sha` (sha256 of the render). Only the
   orchestrator reads `key.json`. The fields carry the split and the null control.
7. **Warning share and tight rooms.** These were first left out. Review F3 added them; see "Review fixes" below.

## Tests

`apps/api/src/ai/eval/eval-judge-arms.spec.ts`: 11 tests at first, 19 after the review fixes, all pass.

- **Exact statistics.** McNemar exact p on tiny known cases: (5, 0) gives p 0.0625 two-sided and 0.03125 one-sided; (3, 1)
  gives 0.625 and 0.3125. The sign test for 23/5 gives 0.000912, as published for round 1. Paired SD and SE are checked.
- **Arm parsing and pairing names.**
- **Cross-run matching.** Requests are paired by request, not by `cellKey`. Every missing arm is left out and listed with its
  reason (`no proposal`, `excluded`, `no capture`, `outcome BUDGET_TOO_LOW`, `no cell`). The selection restricts its split only.
  A request held twice, or held in two splits, is refused.
- **Slice.** It is deterministic, independent of input order, changes with the seed, and the per-brief counts differ by at most 1.
- **End-to-end on two synthetic capture runs** (different config hashes, so different cell keys). `--count` renders nothing and
  lists `b02 … A: ok; B: no cell`. The rendered `key.json` has arm, run, request and split per id, and pairing `B-A`. The renders of
  the same pipeline are byte-identical, with the same sha: a null-control pair. The inbox holds neither the key nor any run id.
- **Synthetic three-arm key and outbox** (12 hard + 3 validation requests):
  - pair counts 12 / 12 / 12;
  - E10-E8 placement Δ +16/12 (8 / 4 / 0);
  - E10-E9 placement Δ +4/12 (8 / 0 / 4), fidelity Δ +1;
  - CRAMPED McNemar E10-E9: 3 vs 3 (p 1); E10-E8: 3 vs 1 (one-sided p 0.3125);
  - null control per split [0, 0, 3] (hard) and [0, 0, 3] (validation);
  - duplicates: 10 per arm, E10 mean absolute difference 1 and SD √½.
  A batch with wrong anchors and one with a missing id are rejected, and the merge is then inconclusive.
- **`judge-history/e9e`** (read-only) reproduces round 2 (`AI-07-E9-judge.md`). Each row is E8 / final, then Δ (SE), then
  better / worse:

  | score | E8 / final | Δ (SE) | better / worse |
  | --- | --- | --- | --- |
  | placementSense | 2.91 / 3.09 | +0.18 (0.06) | 26 / 10 |
  | overall | 2.62 / 2.66 | +0.04 (0.05) | 13 / 9 |
  | styleCoherence | 3.42 / 3.44 | +0.02 (0.04) | 10 / 8 |
  | briefFidelity | 3.19 / 3.17 | −0.02 (0.05) | 7 / 10 |

  Tags match too: FLOATING_ITEM 31 → 24, CRAMPED 15 → 15, BLOCKS_DOOR 3 → 1, MISSING_ESSENTIAL 51 → 53,
  ODD_PRICE_BALANCE 5 → 10. All 20 batches are accepted and 196/196 renders graded. The null control is reported as
  unavailable: the history has no inbox and no shas.
- **`judge-history/e9`** reproduces round 1. Placement: 2.79 / 2.98, Δ +0.194, SD 0.53, SE 0.054, 23 / 5 / 70, p 0.0009.
  Overall: +0.112, SD 0.43, SE 0.043, 15 / 4 / 79, p 0.019. Fidelity: −0.112. BLOCKS_DOOR 6 → 1.

Commands and results:

- `pnpm --config.verify-deps-before-run=false --filter @keyif/api typecheck`: exit 0.
- `pnpm --config.verify-deps-before-run=false --filter @keyif/api test`: **Test Files 1 failed | 104 passed (105); Tests 1
  failed | 1458 passed (1459)**.
  - The one failure is `src/entitlements/entitlements.service.spec.ts` › "needs only an AI-enabled plan: no allowance check and
    no allowance write". Its fixture allowance period is `2026-10-01` and it reads the real clock. Today is 2026-11-01, so the
    allowance has reset and the expected rejection no longer happens.
  - The failure is date-dependent and pre-existing. J0 does not touch `src/entitlements` (no diff) or anything it imports. It
    fails alone too (`vitest run src/entitlements/entitlements.service.spec.ts`: 1 failed / 30 passed).
  - Every eval spec passes, including `eval-judge.spec.ts`, `eval-layout.spec.ts` and the new `eval-judge-arms.spec.ts`.
- Standing gate (4.8), although J0 changes no solver code: `layout-replay.ts e9e-ta e9e-tb e9e-v e9e-hs --gate
  --expect-identical` exits 0, reproduced byte for byte 495/495, deterministic 495/495 (dist sha256 `809ffb36ade83ea2`).

## Dry-run arm counts (R9 sizing; nothing rendered)

`layout-replay.ts --render-arms e9c0-hs:E8,e9e-hs:E9,e10e-hs:E10 --count`:

| arm | run | cells | renderable |
| --- | --- | --- | --- |
| E8 | e9c0-hs | 105 | 99 |
| E9 | e9e-hs | 105 | 97 |
| E10 | e10e-hs | 105 | 93 |

**Hard suite: 90 requests have all three arms. That is ≥ 85, so the R9 power note is not triggered.** 15 requests are left out:

- c14 ×3: no capture in any arm (`imkansiz-butce`);
- c29 ×3: BUDGET_TOO_LOW or no capture (c29|1 is only E10-OK);
- c13 ×3: E10 BUDGET_TOO_LOW;
- c28|1, c30|3, c31|2: E10 AI_TIMEOUT;
- c15|2: E10 RETRIES_EXHAUSTED;
- c04|3, c32|3: E9 RETRIES_EXHAUSTED.

`layout-replay.ts --render-arms e9c0-v:E8,e9e-v:E9,e10e-v:E10 --count --slice 40 --slice-seed 20261101`:

| arm | run | cells | renderable |
| --- | --- | --- | --- |
| E8 | e9c0-v | 144 | 127 |
| E9 | e9e-v | 144 | 127 |
| E10 | e10e-v | 144 | 122 |

**Validation: 121 requests have all three arms.** 23 are left out:

- b01: 18 requests; all its rooms are BUDGET_TOO_LOW in at least one arm;
- b03 bedroom-small|1 and home-office|2: E10 BUDGET_TOO_LOW;
- b07 ×2 and b22|bedroom-large|1: E10 AI_TIMEOUT.

The demo slice (seed 20261101) has 40 requests over 7 briefs (b03, b07, b10, b15 and b22 six each; b17 and b21 five each). b01
has no complete request.

Combined inbox (`--render-arms e9c0-hs+e9c0-v:E8,e9e-hs+e9e-v:E9,e10e-hs+e10e-v:E10 --select <slice> --count`): 130 requests,
390 renders, gives **39 batches** (review F10). Duplicates join existing batches rather than opening new ones: 30 batches hold 11
cells and 9 hold 10, plus 2 anchors in each. Spec 6's "about 42" was an estimate; size the subagent plan on 39.

Trial render (scratchpad only, not for judging):

- The hard suite gives 270 renders, 27 batches and 10 duplicates per arm.
- The slice gives 120 renders and 12 batches.
- Byte-identical pairs across runs, by key sha (counts only, no render was read):

  | pairing | hard | slice |
  | --- | --- | --- |
  | E10-E8 | 0 | 0 |
  | E10-E9 | 0 | 0 |
  | E9-E8 | 4 | 0 |

  The null control is rare across runs, as the spec expects.
- `judge-merge --dir` on the trial inbox with an empty outbox reports `graded 0/270 (inconclusive)` and lists all 27 batches as
  missing.
- Superseded by review F6: the seed now also takes a random nonce kept only in `key.json`, so a re-render gives new ids. The
  key keeps every mapping. A judge directory is never overwritten (F5).

## Review fixes (`AI-07-E10-J0-review.md`, approve with fixes)

All findings were fixed in the same worktree (uncommitted, $0). Nothing under `out/` or `judge-history/` was written.

| finding | fix | test |
| --- | --- | --- |
| F1 batch re-run | `acceptOutputs`: per batch, the **first** output that is complete with anchors within 1 point is used. A failed output is listed as `anchors` or `incomplete`, a later output after an accepted one as `superseded`, and a batch the key does not hold as `unknown`. File-name order no longer matters. | Failed output, then valid re-run: accepted, coverage 45/45. Reverse order: valid used, later `superseded`. |
| F2 gates | `round3Gates(analysis)` evaluates every spec 6 rule on unrounded numbers (list below) and prints PASS / FAIL / VETO / CLEAR / N/A per rule plus three overall lines; it is in the merge report and in `arms-merged.json` (`--write`). | Fixture: all pass, H1 FAIL (Δ 0). Edited numbers: 9 vs 3 has `pAWorse` 0.073 → FAIL while the two-sided p is 0.146; Δ exactly 0.30 → PASS and 0.29999999 → FAIL; fidelity −0.3 → VETO. A two-arm key is not applicable; a missing split gives N/A. |
| F3 warning and tight rooms; E8 test-retest | `key.json` gets `tightFrom` and `requestInfo[request] = { split, overCapacity: { arm: bool }, tight }`. Each arm's `overCapacity` comes from its own cell (`warnCodes.ROOM_OVER_CAPACITY > 0`). **Pre-registered:** tightness is E10's own `candidateFootprints.tight`, applied to every arm of the request; null when E10 lacks it. Per split the merge reports, per arm, the warned renders, CRAMPED among warned (precision) and warned among CRAMPED, and repeats the pairing / tag / McNemar block over tight rooms and over the others. Test-retest: `judge-merge --dir <d> --retest judge-history/e9,judge-history/e9e` joins this round's E8 originals with the earlier rounds' `baseline` originals by cell key (read only). | `requestInfoOf` on synthetic cells. The fixture gives precision 2/3, recall 2/4, tight Δ 2 vs other 4/6, and validation unknown 3. Synthetic retest gives matched 12 and placement −0.5. Real data: round 2 against round 1 (same byte-identical E8 renders) gives 98 matched, placement +0.12, overall +0.08, the drift published in `AI-07-E9-judge.md`. |
| F4 pairing direction | `defaultPairings` orders `E<n>` arms by n, so any CLI order gives `E10-E8, E10-E9, E9-E8`. `round3Gates` is not applicable without `E10-E8` and `E10-E9`. | `['E10','E9','E8']` and `['E9','E10','E8']` give the canonical pairings. Real `--render-arms e10e-hs:E10,e9c0-hs:E8,e9e-hs:E9` writes the canonical pairings. |
| F5 overwrite | `writeArmsJudge` refuses an existing `<out>/judge`, and `--slice` refuses an existing `selection.json`. The CLI prints the message and exits 1. | Second render into the same `--out` throws; second `--slice` returns code 1. |
| F6 nonce | `randomBytes(16)` is mixed into the opaque-id seed and stored only in `key.json` (`nonce`). The two-arm form and its ids are unchanged. | Two renders of the same arguments give different nonces and ids. |
| F7 exclusions | Per split, the report shows "left out at render: N; only one arm missing: E8 a, E9 b, E10 c; several arms missing: m" from `key.missing`. | The fixture gives hard 3 (E10 2, several 1) and validation 1 (E9 1). |
| F8 selection split | `readSelection` refuses a bare list and a selection without `split`. `Selection.split` is required and restricts only that split. | Covered by its own test. |
| F9 tests | Covered by the rows above, plus the items listed below the table. | — |
| F10 doc | Batch count corrected to 39; `--count` now prints the batch count. | Real `--count`: 390 renders, 39 batches. |

F2 rules evaluated by `round3Gates`:

| id | split | rule | verdict when the rule holds / fails |
| --- | --- | --- | --- |
| P1 | hard | E10-E8 placement Δ ≥ +0.30 | PASS / FAIL |
| P2a | hard | E10 CRAMPED ≤ E9 + 3 | PASS / FAIL |
| P2b | hard | not (one-sided `pAWorse` < 0.1) in E10-E9, as pre-registered in 41017257 | PASS / FAIL |
| P3 | hard | BLOCKS_DOOR E10 ≤ E8 | PASS / FAIL |
| P4 | hard | E10-E9 placement Δ ≥ 0 | PASS / FAIL |
| V1 | hard | MISSING_ESSENTIAL E10 > E9 + 3 | VETO / CLEAR |
| V2 | hard | fidelity E10-E9 Δ ≤ −0.3 | VETO / CLEAR |
| V3a, V3b | hard | overall Δ ≤ −0.3 vs E8, vs E9 | VETO / CLEAR |
| H1 | validation | E10-E8 placement Δ > 0 | PASS / FAIL |
| H2 | validation | E10 CRAMPED ≤ E9 | PASS / FAIL |

The overall lines are pass, veto and held-out; a held-out FAIL is printed as "overfitting: blocks acceptance". A split without
graded requests gives N/A, and an incomplete merge is labelled INCONCLUSIVE.

F9 test changes besides those in the table:
- The tautological McNemar assertion is replaced by the number: P(X ≥ 3 | 6) = 0.65625.
- Blinding is checked over **every** inbox `.txt` and `batch-*.json` file: no arm name, run id, config, cell key or split
  appears.
- Arm mixing: with 3 arms × 30 requests, no batch is single-arm and every arm appears in ≥ 80% of batches.
- `--slice` is exercised end to end: default `validation`, the written `selection.json`, then `--select`.

Statistics change: the one-sided McNemar tail is now summed directly from the exact Bin(n, ½) recurrence (log space only above
n = 1000), not as `1 − cdf`. 42/64 now comes out as exactly 0.65625.

Real-data checks after the fixes (scratchpad only):
- `--render-arms e10e-hs:E10,e9c0-hs:E8,e9e-hs:E9` (reversed order) gives canonical pairings, `tightFrom` E10, 37 tight / 53
  other / 0 unknown requests and 28 E10 renders with `ROOM_OVER_CAPACITY` of 90. All match the `e10e-hs` cells.
- A re-render into the existing `hs/` is refused.
- On the empty outbox, `round3Gates` prints N/A for every rule and is labelled INCONCLUSIVE.

Checks after the fixes:
- `vitest run` of `eval-judge-arms`, `eval-judge` and `eval-layout`: 3 files, **64 passed, 0 failed**.
- `tsc --noEmit` (`@keyif/api typecheck`): exit 0.
- Full `@keyif/api test`: 105 files, **1467 passed, 0 failed**. The date-dependent entitlements failure from the first run no
  longer occurred; `src/entitlements` is unchanged by J0.

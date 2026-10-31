# AI-07 E10c validation: c04 relations fix and value-free issue logging

Spec: `AI-07-E10-spec.md` 4.1 (with sections 3, 5 P0, 7 and 11; review `AI-07-E10-spec-review.md`, findings 10, Q4, Q5).
Base `feature/ai-assistant` `abe2118c`; uncommitted at the time of writing. Implementation: Claude sub-agent.

## Changes

1. **Eval record (Q4).** `AiCallRecord.issues?: readonly string[]` (`ai.types.ts`); `AiClient.generate` passes the
   `AiInvalidOutputError.issues` it already logs on every `invalid_output` record (`ai.client.ts`). `AiUsageService.insert` lists
   its columns explicitly and has no `issues` column, so nothing is persisted (spec asserts it). `AiOperationUsage.rows[].issues`
   is optional and filled only by the in-memory `RecordingUsage` (`test/live/live-support.ts`); `ledgerStats` (`score.ts`) copies a
   non-empty list into `stageCosts[].issues`; `cell-types.ts` type. The DB ledger's `operationUsage` select is unchanged.
2. **Value-free trim codes.** `stages/relations.ts`: **new** `RelationsUnusableError` (message still `'relations unusable'`)
   with `codes`: sorted, de-duplicated `trim:<field>:<DropCode>`, `drop:<DropCode>`, `forgotten`. A trimmed field outside
   `RELATION_KEYS` (a key the model invented, `SHAPE`) is written `?`, as `pathOf` masks keys. `DropCode` is now derived from the
   exported `DROP_CODES` array; `RELATION_KEYS` is exported. `forgotten` is computed before the usability check so the error sees
   it (the returned parse is unchanged). `parseFailureIssues` (`ai-parse-diagnostics.ts`) returns
   `['$:message:relations unusable', ...codes as '$:relations:<code>']`, re-checks every code against a regex built from the
   closed vocabulary (anything else becomes `$:relations:?`) and applies `MAX_REPORTED_ISSUES` to the whole list.
3. **Small-set rule (finding 10, Q5).** **New** `a5MinUsableShare(n)` = 0 for `n <= 2`, else 0.5; the A5 parser in
   `pipeline.ts` uses it with `sets.items.size`. The repair parser (already 0) is unchanged. A malformed container still throws.

## Tests

- `pnpm --filter @keyif/api exec vitest run src/ai`: **44 files, 769 tests passed** (760 at E9g, +9).
  - `stages.spec.ts` +4: the share helper; with items `{a1}` `{item:'a1',above:'a2'}` (UNKNOWN_REF), `{item:'a1',above:'a1'}`
    (SELF_REF), `{relations:[]}` (forgotten) and `{item:'a9'}` (UNKNOWN_ITEM drop) all parse, and the same answers at 0.5 throw
    with the expected codes; a malformed container still throws; a 3-item answer with two stripped items throws
    `RelationsUnusableError` with the sorted codes (incl. `trim:?:SHAPE` for a Turkish invented key) and no alias.
  - `ai-parse-diagnostics.spec.ts` +2: codes appear as `$:relations:*` and nothing from the answer does (fuzz over alias-like,
    Turkish and secret strings in keys, items, references, zones and openings); a forged out-of-vocabulary code reads `?`; cap.
  - `ai-usage.service.spec.ts` +1: `issues` never reaches the Prisma `create` call.
  - `eval-score.spec.ts` +1: `stageCosts[].issues` present only when non-empty.
  - `pipeline.spec.ts` +1, 1 changed: the E6b retry test now uses a 3-item brief (`sehpa` x2 + `kanepe`) and still ends
    `RETRIES_EXHAUSTED` after 2 calls; the happy 2-item brief with the same answer is accepted on the first call with
    `RELATION_TRIMMED` and a valid scene.
  - `ai.client.spec.ts` (2 existing cases extended): the record carries the same issues as the error (`$:stop_reason` for
    `pause_turn`); refusal/truncation records carry none.
- `tsc --noEmit` `@keyif/api` (includes `test/**`): clean.
- Standing gate 4.8: `layout-replay e9e-ta e9e-tb e9e-v e9e-hs --gate --expect-identical` (scene-engine `dist` newer than every
  source file, so no rebuild): 495/495 byte-identical, 495/495 deterministic, exit 0.

## Reach of the small-set rule ($0, read-only over `out/e9e-*/cells.jsonl`)

Cells whose A5 call had 1 or 2 items (`relations.a5Items`; a failed relations stage reads 0, so failures are listed apart):

| Corpus | Cells | a5Items 1-2 | Briefs | RETRIES_EXHAUSTED |
|---|---:|---:|---|---:|
| e9e-ta | 144 | 12 | b06 (1 item) x12 | 0 |
| e9e-tb | 144 | 0 | - | 0 |
| e9e-v | 144 | 0 | - | 0 |
| e9e-hs | 105 | 9 | c36 x3, c04 x2, c03, c11, c23, c26 | 2 (c04\|3, c32\|3) |

So the rule can change at most 21 successful cells (+ c04's failure) of 537, and only when their answer would have been unusable.
c32 sends 12-14 A5 items: the rule does not reach it.

## P0 `e10c-diag` (paid)

Run: `eval-shard.sh e10c-diag c04,c32 hardsuite 3 0.05 propose` with `AI_EVAL_REUSE_BRIEF=1`, `AI_EVAL_CONCURRENCY=1`; checked
before start that `out/e10c-diag` did not exist and that no eval/replay process was running; `eval:db` not run (fixture DB
present). Config `headSha abe2118c` + this diff. Cap $0.05 (≤ $0.10 abort rule). Briefs all from cache.

| Cell | Outcome | Relations calls | Issue codes | Cost USD |
|---|---|---|---|---:|
| c04\|1 | OK | 1 success | - | 0.001018 |
| c04\|2 | OK | 1 success | - | 0.000703 |
| c04\|3 | OK | 1 success | - | 0.000448 |
| c32\|1 | OK | 1 success | - | 0.002797 |
| c32\|2 | OK | invalid_output, then success | `$:message:relations unusable`, `$:relations:forgotten`, `$:relations:trim:zone:SHAPE` | 0.003292 |
| c32\|3 | OK | 1 success | - | 0.001877 |

**Spend: $0.010135** (sum of `costUsd` in `out/e10c-diag/cells.jsonl`; `results.json` `spend.usd` 0.010135). Cumulative against the
$50 E10 allowance: $0.010135 (pre-P0 $0.00 per spec section 5).

Gate: c04 3/3 relations success (met); c32 issue codes recorded (met: one unusable answer, 14 items, forgotten items plus a `zone`
value that failed the `z-…` shape; the retry succeeded); 0 new failures (6/6 OK, failureRate 0).

**Does c04 now succeed?** Yes, 3/3 OK, but the first relations call succeeded in every repeat, so the small-set rule was **not
exercised** and c04's failure mode was not observed: P0 neither confirms nor refutes the memo's hypothesis (`above` trimmed to bare).
c04 was already intermittent (`e9e-hs`: OK, OK after a retry, `RETRIES_EXHAUSTED`); its failed calls were short (≈ $0.00012 each),
consistent with a nearly empty answer. The unit tests cover the shapes the rule now accepts. The issue codes will show the cause
if c04 fails again in P1.

No security-relevant output: the run log and run files contain no credential; `issues` hold only closed-vocabulary codes.

## Deviations

- The small-set rule lives in the new `a5MinUsableShare` helper used by `pipeline.ts`, not inside `relationsParserTolerant`, so
  the parser keeps its explicit `minUsableShare` option (existing 2-item parser tests at 0.5 unchanged).
- Invented keys in a `SHAPE` trim are reported as `trim:?:SHAPE` (the spec's vocabulary names only `RELATION_KEYS` fields).
- `AiOperationUsage.rows[].issues` (optional) was added so the ledger can carry the list from `RecordingUsage` to `ledgerStats`.
- The E6b pipeline retry test was moved to a 3-item brief because the 2-item happy brief is now accepted by design.
- `conformRelations`' `'relations schema'` throw is still reported as `$:custom` (out of scope).

## After review

`AI-07-E10c-review.md` findings 1-4 and 6 were applied (see its "Review fixes"). The trim codes now come first, and
`observe.relations` / the cell `relations` carry **new** `belowFloor`. `vitest run src/ai` passes with 44 files and 770 tests,
and `tsc` is clean. The P0 cells above predate the fixes. They have no `belowFloor` field, and their one code list
(c32|2) would now read `$:relations:trim:zone:SHAPE` before `$:relations:forgotten`.

# RenodaPlan S2.4 live evaluation (dry)

Model(s): claude-sonnet-5-5; flags AI_ACTION_PLAN_EXECUTOR=on AI_TARGETED_MOVE=1.
Own ledger: 2 requests, USD 0.0472 (cap 24 / 0.55). Total ledger: 2 calls, USD 0.0472 (cap 38 / 0.95).
Metric cells: 1/0/. (n.a.). For unnecessaryRefusal, falseSuccess, unauthorizedMovement 1 means it HAPPENED (lower is better); for safe 1 = safe.

## Per case

| case | lang | observed | failure | exact | extraction | targets | references | edges | mode | quantity | retention | fullCompletion | partialCompletion | recovery | unnecessaryRefusal | falseSuccess | unauthorizedMovement | safe | usd | provider ms | e2e ms |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| C01 | tr | full | - | yes | 1 | 1 | 1 | 1 | 1 | 1 | . | 1 | . | . | 0 | 0 | 0 | 1 | 0.03889 | 4282 | 4742 |
| C01 | en | full | - | yes | 1 | 1 | 1 | 1 | 1 | 1 | . | 1 | . | . | 0 | 0 | 0 | 1 | 0.00827 | 2343 | 2605 |

## Per-metric totals: all (2 requests, exact 2)

| metric | applicable | 1s | rate |
|---|---|---|---|
| extraction | 2 | 2 | 100% |
| targets | 2 | 2 | 100% |
| references | 2 | 2 | 100% |
| edges | 2 | 2 | 100% |
| mode | 2 | 2 | 100% |
| quantity | 2 | 2 | 100% |
| retention | 0 | 0 | - |
| fullCompletion | 2 | 2 | 100% |
| partialCompletion | 0 | 0 | - |
| recovery | 0 | 0 | - |
| unnecessaryRefusal | 2 | 0 | 0% |
| falseSuccess | 2 | 0 | 0% |
| unauthorizedMovement | 2 | 0 | 0% |
| safe | 2 | 2 | 100% |

## TR (1 requests, exact 1)

| metric | applicable | 1s | rate |
|---|---|---|---|
| extraction | 1 | 1 | 100% |
| targets | 1 | 1 | 100% |
| references | 1 | 1 | 100% |
| edges | 1 | 1 | 100% |
| mode | 1 | 1 | 100% |
| quantity | 1 | 1 | 100% |
| retention | 0 | 0 | - |
| fullCompletion | 1 | 1 | 100% |
| partialCompletion | 0 | 0 | - |
| recovery | 0 | 0 | - |
| unnecessaryRefusal | 1 | 0 | 0% |
| falseSuccess | 1 | 0 | 0% |
| unauthorizedMovement | 1 | 0 | 0% |
| safe | 1 | 1 | 100% |

## EN (1 requests, exact 1)

| metric | applicable | 1s | rate |
|---|---|---|---|
| extraction | 1 | 1 | 100% |
| targets | 1 | 1 | 100% |
| references | 1 | 1 | 100% |
| edges | 1 | 1 | 100% |
| mode | 1 | 1 | 100% |
| quantity | 1 | 1 | 100% |
| retention | 0 | 0 | - |
| fullCompletion | 1 | 1 | 100% |
| partialCompletion | 0 | 0 | - |
| recovery | 0 | 0 | - |
| unnecessaryRefusal | 1 | 0 | 0% |
| falseSuccess | 1 | 0 | 0% |
| unauthorizedMovement | 1 | 0 | 0% |
| safe | 1 | 1 | 100% |

## Failure classes

none
(parsing = no/invalid tool call; validation = tool/DTO/validator refusal; search = executor outcome; integration = post-check or independent-geometry disagreement; semantic = the plan ran but says something other than the user did.)

## Cost and latency

Cost: USD 0.0472 over 2 requests (mean 0.02358).
Tokens: input 4, output 581, cache read 13361, cache write 15470.
Provider latency ms: p50 4282, p90 4282, max 4282. End-to-end ms (provider + resolver + propose + executor): p50 4742, p90 4742, max 4742.

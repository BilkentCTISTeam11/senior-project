# S4.5 regression (HEAD 9ee3c18c5), serial runs, ANTHROPIC_API_KEY blank
| name | command (short) | exit | result | time |
|---|---|---|---|---|
| se-tsc | scene-engine tsc --noEmit | 0 | clean | 4s |
| se-alternatives | vitest src/layout/alternatives (excl. adjudication-eval, *.gen.test.ts) | 0 | 8 files / 144 pass | 263s |
| se-alternatives-eval | evaluation-v2/alternatives-eval.test.ts | 0 | 1/1 | 416s |
| se-visual-v2 | v2/visual-v2.test.ts | 0 | 38/38 | 3s |
| se-evaluation-v2-pins | evaluation-v2 dir minus v2-alternatives, alternatives-eval | 0 | 7 files / 21 pass | 277s |
| se-s45-policy-eval | RENODA_S4_5_POLICY_EVAL=1 s45-policy-eval.test.ts | 0 | 1/1 | 143s |
| se-itemdims-guard | itemDims.guard.test.ts | 1 | 1 fail / 1 pass | 1s |
| api-tsc | apps/api tsc --noEmit | 0 | clean | 11s |
| api-vitest | src/ai/propose, ai/layout-alternatives, config, capture, 2 ai capture specs | 1 | 1 fail / 1785 pass | 39s |
| api-solver-runner-rerun | solver-runner.spec.ts alone | 0 | 7/7 | 5s |
| bench | placement-bench vitest config (incl. renoda-bench) | 1 | 2 fail / 1097 pass / 12 expected-fail | 60s |
| web-tsc-b | tsc -b --noEmit | 0 | clean | 1s |
| web-tsc-e2e | tsc -p tsconfig.e2e.json | 0 | clean | 2s |
| web-vitest | editor/alternatives, src/dev, src/i18n, itemDims.parity | 0 | 6 files / 51 pass | 3s |
| se-v2-alternatives | single fork, testTimeout 1800000 (rerun; first attempt used a vitest-v3 flag, exit 1 in 0s) | 0 | 1/1 | 703s |

## Failures
- itemDims.guard "no product-keyed lookup ... outside reviewed lines": received 352 vs expected 347 lines, 5 extra, all additions:
  3 in apps/api/src/ai/chat/design-tools.ts (2x `const ctx: ResolveContext = {...catalogue.dims.get(item.productId)...}`, 1x `const failure = idsGroupFailure({...})`) = the documented pre-existing 3;
  2 NEW in apps/web/src/editor/alternatives/DesignAlternativesPanel.tsx (`const productOf = ... products[it.productId]` at lines 28 and 41, added by S4.5 commit 11539fae1).
  NOT exactly the 3 documented lines.
- api-vitest: solver-runner.spec.ts "shares the solve queue with optimization ..." failed (1779ms); rerun alone passed 7/7 -> known timing flake.
- bench presentation-checklist.spec.ts (documented 2): "9. targeted move ... > sofa has 1.5 m of room in front" (Error: Expect test to fail) and "... > the sofa moved" (moved 0.00 m).

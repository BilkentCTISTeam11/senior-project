# Renoda S2.2 correctness remediation

2026-12-05, branch `feat/ai-design-rules`. Fixes the five defects confirmed in `RENODA_S2_2_REVIEW.md` against checkpoint `a99a889c0`.

## Summary

- All five defects are fixed, and all five review probes are now permanent regression tests that pass.
- The S2.2 coordinated-search behaviour is preserved:
  - P05, P06 and P07 still have greedy failing and the coordinated search succeeding.
  - P09 still holds locks, support relationships and inventory exactly.
  - P12 is still a partial that needs approval.
  - Count-budget determinism holds.
- S1 single-action behaviour and the S1 proposal pipeline are unchanged.
- Constraints kept: no paid calls, no production activation, no push, no S2.3. The plan executor is still not wired to any route.

## The five fixes

### 1. Complete authoritative verification (`authoritative-intent.ts`, `plan-executor.ts`)

- **New verifier.** `verifyAuthoritativeIntentComplete` returns every verdict row and every measure, with nothing cut off.
- **S1 output unchanged.** `verifyAuthoritativeIntent` now runs the complete verifier and then applies the old display cut-offs (64 requirement rows, 40 measures), so its output is the same as before.
- **The executor decides only from the complete ledger.** For each action:
  - each bound `(intentId, requirementId)` and target pair needs exactly one row, and that row must be `satisfied`;
  - a missing, duplicated, `unverified` or otherwise non-satisfied row means the action is unmet;
  - every prohibition × target pair needs exactly one row;
  - any keep or prohibition row that is not `satisfied` (including `unverified`) makes the scene unsafe, so it is never returned as applicable or approvable.
- `ActionVerdict.requirements` is now only a display slice, cut after the decision is made.

### 2. Action-effect semantics (`plan-executor.ts`)

- **Movement clauses (`closer`, `farther`) get a separate effect check.** The executor rebuilds the final scene with the action's moving items put back at their original poses. It then evaluates the clause twice against the reference's final pose: "before" from the target's original position, "after" from its final position. The target's own translation is what counts.
  - Moving in the opposite direction, or a reference moving toward the target, earns no credit.
  - With a fixed reference this equals the S1 predicate, so S1 semantics are unchanged.
- **Displacement** already measured the target's own translation, so it is unchanged.
- **End-state clauses (`near`, `distance`, `between`)** need no movement. A relationship that is already satisfied is a legitimate no-op.
- **New fields on each action verdict:**
  - `effect: 'moved' | 'unchanged'` (`moved` means the target translated at least 5 mm);
  - `effects[]`, the target's own measured contribution for each closer/farther clause.
- No global minimum-displacement rule was added.

### 3. Final-scene safety (`save-gate.ts`, `pipeline.ts`, `plan-executor.ts`)

- **One shared save gate.** `finalSaveGate` (zero BLOCK issues and zero unreachable openings) is the S1 hard check moved into its own module. The pipeline now calls it: same behaviour, same issue codes. The unpriced-item check stays in the pipeline.
- **The executor uses the same gate** for `satisfied` (applicable) and `partial` (approvable).
- **New outcome `unsafe`.** A verified scene that fails the gate, for example because of an inherited blocker outside the movement scope or an inherited unreachable opening, returns the original scene with `unsafe`. It is neither applicable nor approvable, and `geometry` lists the blockers.
- **Inherited blockers are never repaired by moving furniture outside the plan.** If the original scene already fails the gate and no planned target or carried item is named by a blocking issue, the executor stops before searching.

### 4. Unified search budget (`targeted-executor.ts`, `plan-executor.ts`)

- **The S1 executor accepts a shared budget.** `runTargetedExecutor` takes an optional `evaluations` counter and an optional `baselineGeometric`. When both are absent, S1 behaviour is unchanged.
- **The single-action path shares the plan's counter.** The original scene's geometry is not validated twice. The winner's already-computed geometry is reused at the final check, so finishing costs no extra evaluation.
- **The cap holds on every path:** `trace.evaluations ≤ maxSceneEvaluations`. The cap is clamped to at least 1, because the original scene is always evaluated.
- **Time-limit checks were added** to the greedy loop, beam expansion and the final verification loops. They stop only after keeping the best fully verified result found so far.

### 5. Immutable validation binding (`action-plan.ts`, `plan-executor.ts`)

- **The validation result is sealed.** A successful `validateActionPlan` result carries a `binding`:
  - `designId` and `baseVersion`;
  - `sceneDigest`, a sha256 of the original scene in canonical key order;
  - `authorityDigest`, a sha256 of the requirement ledger;
  - `digest`, covering the plan, moves, groups, scope, protected IDs and both digests.

  The authority is a private copy, and the whole result is deep-frozen. New exports: `planBindingOf` and `sceneDigestOf`.
- **`current` replaces `currentVersion` and `currentScene`.** `PlanExecutionArgs.current = { designId, version, scene }` is the server's authoritative design state. The executor checks in this order:

  | Check | Result |
  |---|---|
  | Recomputed binding differs (tampered moves, authority or scope), or the design ID differs | `rejected` |
  | Version differs, or the current scene's digest differs | `stale` |
  | Caller's original scene does not match the bound snapshot | `rejected` |

- **Limit:** a digest protects integrity inside one process. It is not a signature; see Remaining limitations.

## Review probes before and after

"Before" is `/tmp/renoda-s2-2-review/probe.log`. "After" was measured on the fixed code (`/tmp/renoda-s2-2-fix/opus-after.log`) and is also covered by `renoda-bench/plan-remediation.spec.ts`.

| Probe | Before | After |
|---|---|---|
| 8 lamps × 9 east clauses + shared `notCloser` cabinet (the 64-row incident) | `satisfied`, applicable; all 8 lamps moved closer; 0 prohibition rows reported | `not_found`, not applicable, no lamp moved (104 evaluations, beam). A control without the prohibition is satisfied. |
| P15 test witness: chair 1 cm **away** while the table approaches | closer credited, `satisfied` | target contribution < 0, so unmet |
| Stationary target + moving reference (`closer`) | credited | never satisfied, under any count cap |
| `near`, chair not moved, table moves (end state) | `satisfied`, no effect reported | `satisfied`, `effect: 'unchanged'`, an allowed no-op |
| P15 original | `satisfied` | `satisfied`; chair `effect: 'moved'`, own contribution 0.10 m |
| P08 single action, `maxSceneEvaluations: 1` | 29 evaluations, `budget_exhausted` | **1** evaluation, `budget_exhausted`, original scene |
| P08, cap 40 | not measured | `satisfied`, 28 evaluations |
| P01 + inherited out-of-room lamp | `satisfied`, applicable, 1 blocking issue | `unsafe`, not applicable, nothing moved, blocker reported |
| P01 + fixed shelf at (3.8, 0.4), window unreachable | `satisfied`, applicable | `unsafe`, not applicable, nothing moved, `window` reported |
| Edited chair pose used as both `baseline` and current scene, with the original validation | `satisfied`, applicable | `stale` |

Adversarial bindings were also added:

| Case | Result |
|---|---|
| Authority, moves or scope mutated after validation | `rejected` |
| Wrong design ID | `rejected` |
| Version ±1 | `stale` |
| Only the current scene edited | `stale` |
| Only the original scene edited | `rejected` |
| Attempt to mutate the frozen result | throws |

## Test results

Run by the orchestrator after all edits; logs are in `/tmp/renoda-s2-2-fix/`.

| Check | Result |
|---|---|
| `pnpm --filter @keyif/api typecheck` | clean |
| `src/ai/propose` (incl. pipeline, authoritative intent, executor unit tests; 16 plan-executor unit tests) | 56 files, 1232 passed |
| RenodaBench `plan-executor` + new `plan-remediation` (38 tests) + S1 set (`executor`, `adaptive-targeted-search`, `authoritative-regression`, `action-plan`, `targeted-intent`, `multi-turn`, `safety-flags`) + `exact-scenario-7` + `objective-compare` | 11 files, 520 passed + 10 known expected fails |

No full suite was run. The scene-engine is unchanged in this remediation.

## Remaining limitations

- **The binding is a digest, not a signature.** In-process code that rebuilds a consistent binding could pass. S2.3 must keep the validation server-side and bind approval to the materialized revision.
- **Blockers on unreachable openings name no items.** If the original scene already has an unreachable opening, the executor refuses as `unsafe` even when a planned target is what blocks it. This is conservative; a dedicated "target clears the opening" path would need evidence first.
- **An inherited blocker refuses the whole plan.** The user has to fix the inherited problem first, or the plan has to include the offending item. Nothing outside the plan is moved.
- **Effects are evaluated only for closer/farther.** End-state clauses report `effect` but have no contribution metric.
- **Search limits from the S2.2 report still apply:** crowded competition can end partial, the beam does not search over group orders, and finalization verifies at most 16 gate-passing scenes per pass.
- **Wall-clock limits are a backstop only.** Determinism is guaranteed only for count budgets.
- **No route or editor adapter exists yet.** The adapter must carry exact authority and per-action effects, recheck the save gate and intent after any post-processing, and apply atomically. That is S2.3.

## Git checkpoint

Branch `feat/ai-design-rules`, base `a99a889c0`. The remediation is committed locally in one commit (see `git log -1`) that includes `RENODA_S2_2_REVIEW.md`. Nothing is pushed. The pre-existing untracked `apps/mobile/modules/capabilities/android/.gradle/` stays excluded.

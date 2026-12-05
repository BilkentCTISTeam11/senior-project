# S2.2 remediation progress (resume file)

Spec: owner's "Renoda S2.2 — Correctness Remediation" prompt (2026-12-05). Reviewed checkpoint `a99a889c0`. Review: `RENODA_S2_2_REVIEW.md`.
Probe evidence: `/tmp/renoda-s2-2-review/probe.ts` + `probe.log` (do not edit). Verbose logs: `/tmp/renoda-s2-2-fix/`.
Constraints: no paid calls, no full suite, no production activation, no push, no S2.3. Focused tests + tsc only.
Commit trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Never commit `apps/mobile/modules/capabilities/android/.gradle/`.

## Status
DONE 2026-12-05: W1 fixes 1-5, W2 regressions (plan-remediation.spec.ts, 38 tests), Opus review + focused runs green,
RENODA_S2_2_REMEDIATION_REPORT.md written, local commit. S2.3 not started.

## Ownership
- **W1:** `apps/api/src/ai/propose/{plan-executor.ts, action-plan.ts, authoritative-intent.ts, targeted-executor.ts, pipeline.ts}` and new
  `apps/api/src/ai/propose/save-gate.ts`. W1 may minimally adapt EXISTING call sites in `plan-executor.spec.ts` (unit) to compile.
- **W2:** new `apps/api/test/placement-bench/renoda-bench/plan-remediation.spec.ts`; adapt `renoda-bench/plan-executor.spec.ts` and
  `renoda-bench/plan-cases.ts` (args shape only + P15 witness correction); new unit tests may go in `plan-remediation.spec.ts` only.
- Nobody edits scene-engine (`intent.ts` S1 semantics stay as they are).

## Decisions and frozen interface

### Fix 1 — complete verification ledger (`authoritative-intent.ts`)
- New `verifyAuthoritativeIntentComplete(args)` = today's body WITHOUT slicing (all verdicts, all measures).
- `verifyAuthoritativeIntent(args)` = complete result, then the existing presentation slices (requirements 64, measures 40). S1 output byte-identical.
- Plan executor uses ONLY the complete ledger. Reconciliation per action (fail closed): for every bound `(intentId, requirementId)` and the
  action's target there must be exactly one verdict row, status `satisfied`. Missing / duplicated / `unverified` / any other status -> action
  unmet. Every prohibition row in every authority entry: any status other than `satisfied` -> scene unsafe (never applicable, not partial).
  Each prohibition requirement whose rule scope includes a moved target must produce ≥1 row, else unsafe (fail closed).
- `ActionVerdict.requirements` stays a presentation slice (≤64); decisions never read it.

### Fix 2 — action-effect semantics (`plan-executor.ts`)
- Clause classes: **movement** = `closer`, `farther`, `displacement`; **end-state** = `near`, `distance`, `between`.
- For every `closer`/`farther` clause of an action, besides the normal final-scene verdict, an **effect check**: evaluate the same clause with
  `evaluateDestination` on a context whose `baseline` is the FINAL scene with the action's moving set restored to its ORIGINAL poses (so the
  "before" gap is subject-original vs reference-final and translation is the subject's own). Must be `satisfied`. Opposite-direction motion or
  pure reference motion fails it. Displacement already measures the subject's own translation (unchanged).
- End-state clauses: no movement required; an already-satisfied relation with no subject motion is satisfied.
- `ActionVerdict` gains `effect: 'moved' | 'unchanged'` (subject translated ≥ 5 mm) and
  `effects: readonly { requirementId: string; kind: 'closer' | 'farther'; contributionM: number; status: 'satisfied' | 'unmet' }[]`.
- S1 single-action path keeps S1 semantics; with a fixed reference the effect check is equivalent to the S1 predicate.

### Fix 3 — final save gate (`save-gate.ts`, shared with `pipeline.ts`)
- `export function finalSaveGate(g: { validation: ValidationResult; unreachableOpeningIds: readonly string[] }):
  { passed: boolean; blockCodes: string[]; blocks: ValidationIssue[]; unreachableOpeningIds: string[] }` — passed iff zero `severity==='BLOCK'`
  issues and zero unreachable openings (exactly the S1 hard-check at pipeline.ts ~949-987; pipeline refactored to call it, behaviour identical;
  the unpriced check stays in the pipeline).
- Plan executor: `satisfied` (applicable) and `partial` (approvable) both require `finalSaveGate(final).passed`. A verified scene that fails it
  (inherited out-of-scope blocker / inherited unreachable opening) -> new outcome **`'unsafe'`**: baseline scene returned, not applicable, not
  approvable, `geometry` reports the blockers. Never move unauthorized furniture to repair. A baseline that fails the gate before search ->
  `'unsafe'` immediately unless a target is itself a blocker (then search, still gated).
- `PlanOutcome` adds `'unsafe'`.

### Fix 4 — one evaluation budget
- `ExecutorArgs` (targeted-executor) gains optional `evaluations?: { remaining(): number; consume(): void }` and optional
  `baselineGeometric?: CandidateInput['geometric']`. When absent, S1 behaviour unchanged. When present every `geometricOf` call consumes one,
  none happens at `remaining() <= 0`, and the baseline geometry is reused (not re-validated).
- Plan executor passes its counter into the nested executor, then transfers the winner's geometry (`result.validation` +
  `unreachableOpeningIds`) into its geometry cache so finalization needs no new evaluation. `trace.evaluations` never exceeds
  `maxSceneEvaluations` on any path. The best fully verified incumbent is kept when a budget expires (P08 with `maxSceneEvaluations: 1` ->
  evaluations ≤ 1, `budget_exhausted`, baseline; with a cap that lets the fast path finish, its verified winner is returned).

### Fix 5 — immutable validation binding (`action-plan.ts` + executor)
- `validateActionPlan` ok-result gains `binding: { designId: string; baseVersion: number; sceneDigest: string; authorityDigest: string;
  digest: string }`; sha256 over a canonical (sorted-key) JSON of: the baseline scene (`sceneDigest`), the authority ledger
  (`authorityDigest`), and plan + moves + groups + scopeIds + protectedIds + sceneDigest + authorityDigest (`digest`). The ok-result is deep-frozen.
  Export `planBindingOf(validation)` (recompute) and `sceneDigestOf(scene)`.
- `PlanExecutionArgs`: replace `currentVersion`/`currentScene` with
  `current: { designId: string; version: number; scene: SceneDocument }` (the server's authoritative design state). Executor refuses as
  **`'stale'`** if `current.version !== binding.baseVersion` or `sceneDigestOf(current.scene) !== binding.sceneDigest`, and as **`'rejected'`**
  if `current.designId !== binding.designId`, `sceneDigestOf(args.baseline) !== binding.sceneDigest`, or the recomputed binding differs
  (tampered moves/authority). Edited baseline == edited current with the original validation -> `stale`.

## Probe → regression map (W2)
| Probe (review) | Expected after fix |
|---|---|
| truncated prohibition (8 lamps × 9 clauses + notCloser) | not applicable; prohibition rows complete; outcome `unsafe` or not `satisfied`; no lamp moved closer in an applicable result |
| P15 witness: chair moves away 1 cm, table moves | chair `closer` effect unmet -> not satisfied |
| near, chair not moved (end-state) | satisfied allowed, `effect: 'unchanged'` |
| P08 `maxSceneEvaluations: 1` | evaluations ≤ 1, `budget_exhausted`; a cap of ~40 returns the fast-path verified winner |
| inherited out-of-room lamp / inherited unreachable window | `unsafe`, not applicable, no unauthorized movement |
| rebinding (edited baseline + current, original validation) | `stale` |
Plus adversarial: changed authority after validation, wrong designId, stale version, mutated moves; and P05–P07, P09, P12, P14 preserved.

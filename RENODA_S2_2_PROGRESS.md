# S2.2 progress (resume file)

Spec: owner's "Renoda S2.2 — Coordinated Multi-Action Execution" prompt (2026-12-05). Base checkpoint `9f44f082a` (S2.1).
Constraints: no paid calls, no full suite, no production activation, no push, no S2.3, no chat producer / editor UX. Focused tests + tsc only.
Verbose logs: `/tmp/renoda-s2-2/` (never commit). Commit trailer: `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
Never commit `apps/mobile/modules/capabilities/android/.gradle/`.

## Status
DONE 2026-12-05. W1 executor + joint fix; W2 bench (20 cases, 101 tests); Opus tightened greedy intermediate safety (isUnsafeLayoutIssue),
focused regressions green, RENODA_S2_2_REPORT.md written, local checkpoint commit. Next milestone: S2.3 (not started).

## File ownership
- **W1:** `apps/api/src/ai/propose/plan-executor.ts` (new), `apps/api/src/ai/propose/plan-executor.spec.ts` (new, small unit tests only),
  additive exports only in `targeted-executor.ts` (no S1 behaviour change).
- **W2:** `apps/api/test/placement-bench/renoda-bench/plan-executor.spec.ts`, `plan-cases.ts` (new); additive helpers only in
  `renoda-bench/geometry.ts` and `renoda-bench/harness.ts`.
- **Opus:** this file, report, review, commit. Nobody else edits `action-plan.ts`, `authoritative-intent.ts`, `pipeline.ts`, scene-engine.

## Frozen interface (`apps/api/src/ai/propose/plan-executor.ts`)
```ts
export interface PlanBudget {
  maxCandidatesPerAction: number;   // default 24 (generated offsets per action per branch state, after dedupe)
  maxJointCombinations: number;     // default 64 (cartesian cap per joint group per branch state)
  beamWidth: number;                // default 6 (spatially distinct partial states kept per group step)
  maxBacktracks: number;            // default 2 (re-runs with widened beam / adaptive offsets after a dead end)
  maxSceneEvaluations: number;      // default 400 (validateScene calls, the dominant cost)
  maxMs: number;                    // default 2500 (wall-clock backstop only; tests use count limits)
}
export const DEFAULT_PLAN_BUDGET: PlanBudget;

export interface PlanExecutionArgs {
  validation: Extract<ActionPlanValidation, { ok: true }>;   // from validateActionPlan
  currentVersion: number;            // re-checked at execution: !== plan.baseVersion -> 'stale'
  currentScene: SceneDocument;       // must deep-equal the validated baseline, else 'stale'
  room: RoomDocument;
  products: ReadonlyMap<string, ProductDims>;
  baseline: SceneDocument;           // the ORIGINAL scene (context.arrange.baseline); all relative semantics anchored here
  intent: ArrangeIntent;
  policy: PreservationPolicy;
  entities: readonly GraphEntity[];
  completeness: CompletenessSpec;
  viewHeadingRad?: number;
  budget?: Partial<PlanBudget>;
  greedy?: boolean;                  // run ONLY the greedy sequential baseline (for before/after comparison)
}

export type PlanOutcome =
  | 'satisfied'          // every mandatory requirement verified, safe -> applicable
  | 'partial'            // safe scene, >=1 action satisfied, >=1 unmet -> requiresApproval, never auto-applied
  | 'infeasible'         // an evaluator verdict proves a requirement infeasible (no satisfied safe scene)
  | 'not_found'          // bounded space fully explored, no proof, no progress
  | 'budget_exhausted'   // a count/time budget stopped search before a satisfied scene
  | 'unsupported' | 'contradictory' | 'unresolved' | 'stale' | 'rejected';  // validation / pre-execution refusals

export interface ActionVerdict {
  actionId: string; targetId: string;
  status: 'satisfied' | 'unmet';
  requirements: readonly RequirementVerdict[];   // from verifyAuthoritativeIntent, per authority entry
}

export interface PlanExecution {
  outcome: PlanOutcome;
  scene: SceneDocument;              // final materialized scene; === baseline content when nothing safe was found
  applicable: boolean;               // outcome === 'satisfied' only
  requiresApproval: boolean;         // outcome === 'partial' only
  satisfiedActionIds: readonly string[];
  unmetActionIds: readonly string[];
  verdicts: readonly ActionVerdict[];
  unmetReason?: 'infeasible' | 'not_found' | 'budget_exhausted';   // set on 'partial'
  geometry: { blockingIssues: number; newHardIssues: number; unreachableOpeningIds: readonly string[] };
  trace: {
    strategy: 'fast' | 'greedy' | 'beam' | 'refused';
    groups: number; evaluations: number; backtracks: number; beamWidth: number;
    budgetHit?: keyof PlanBudget; ms: number;
  };
}

export function executeActionPlan(args: PlanExecutionArgs): PlanExecution;
/** Maps an `ok:false` ActionPlanValidation to a refusal outcome (no scene change). */
export function refusedPlanOutcome(v: Extract<ActionPlanValidation, { ok: false }>): PlanOutcome;
```

## Semantics (decided by Opus)
1. **Verification** always uses the true original `baseline` and the complete candidate scene, once per `validation.authority` entry
   (never merge intents). Destination measurement reads the reference from the candidate scene, so a dependent action is checked
   against the reference's FINAL pose; closer/farther "before" gap and reference-frame direction stay anchored to the original scene.
2. **Generation** for a dependent action uses two contexts, deduped by `candidateIdOf` and capped: (a) original baseline,
   (b) baseline with the prerequisite groups' branch poses applied (target itself still at its original pose).
3. **No accumulated progress:** a target's pose on a branch = original pose + offset (moving set incl. support descendants). Never offset
   an already-displaced state.
4. **Intermediate states need not be valid** (swap). Branch ranking uses requirement progress + soft collision count; only COMPLETE
   scenes get the hard gate: no new hard issues / restriction breaches (`selectLayout` key), no new unreachable openings, protected items
   deep-equal, same item-id set and productId per item, all moves inside `validation.scopeIds` (+ carried descendants).
5. **Fast path:** single-action plan -> `runTargetedExecutor` (unchanged S1). Multi-action: greedy first; if its final scene verifies
   satisfied + safe -> return (`strategy:'greedy'`); else beam.
6. **Greedy baseline** = groups in schedule order, each committed to its best candidate given the committed scene, rejecting candidates
   whose committed intermediate scene is unsafe (classic greedy). Same final verifier.
7. **Determinism:** stable sorts, ties by `candidateIdOf`. Beam states deduped by a coarse 10 cm cell per moved item.
8. A dependent canonical clause satisfied only because the reference moved still counts as satisfied (it is a final-scene predicate);
   tested and documented.
9. No env flag: exported pure function, no route wiring.

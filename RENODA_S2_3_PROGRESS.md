# S2.3 progress (resume file)

Spec: owner's "Renoda S2.3 — Secure Chat and Editor Integration" (2026-12-05). Base `d8777c746`. Inputs: RENODA_S2_2_REPORT.md,
RENODA_S2_2_REMEDIATION_REPORT.md, RENODA_S2_2_VERIFICATION_REPORT.md (probe: /tmp/renoda-s2-2-verification/probe.ts).
Rules: no paid calls, no production activation, no push, no S2.4, focused tests + tsc only, logs in /tmp/renoda-s2-3/.
Final chat reply ≤3 lines (report path, verdict, checkpoint); everything else goes into RENODA_S2_3_REPORT.md.
Commit trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Never commit `apps/mobile/modules/capabilities/android/.gradle/`.

## Status
- [x] W1 Phase A DONE (prereq 39, bench 349, probe fixed: finding2 partial, finding3 unsafe, finding4 INVALID_BUDGET); [x] W2 B+C DONE (api 698 tests; Opus fixed partial applicable=false) | W2 Phase B+C API (behind flag, default off)
- [x] Gate: Phase A regressions green (else revert route exposure, document blocker)
- [~] Round 2: W3 Phase D web DONE (web 621 tests, tsc clean) | W4 Phase E: integration 29/29; browser found aiItemIds defect (Opus fixed), rerun in progress
- [x] Opus review, report, commit

## Ownership (round 1)
- **W1 (Phase A):** `apps/api/src/ai/propose/{plan-executor.ts, action-plan.ts, authoritative-intent.ts, save-gate.ts, plan-executor.spec.ts}`,
  `apps/api/test/placement-bench/renoda-bench/{plan-cases.ts, plan-executor.spec.ts, plan-remediation.spec.ts}` + new `plan-prereq.spec.ts`.
  Additive scene-engine exports only if needed (`appendLayoutVolumeIssues`).
- **W2 (Phase B+C):** `apps/api/src/ai/chat/design-tools.ts` (+ its spec), chat event/placement types it needs, new
  `apps/api/src/ai/propose/plan-proposal.ts` (+ `plan-proposal.spec.ts`), `propose.dto.ts`, `propose.service.ts` (+ spec),
  `apps/api/src/config/env.schema.ts` (+ spec). Must not edit W1 files; consumes the frozen interface below.

## Frozen interface

### A1 movement semantics (W1)
- `authoritative-intent.ts`: `export type MovementMode = 'move' | 'achieve' | 'maintain'`. Canonical/followup_hint requirements gain optional
  `mode?: MovementMode` (absent = S1 semantics, S1 output unchanged).
- `action-plan.ts`: `PlannedMove.mode: MovementMode` = the common mode of the action's bound clause requirements; absent everywhere ⇒ `'move'`
  (conservative). Mixed modes in one action ⇒ `CONTRADICTORY_ACTIONS`. `achieve`/`maintain` with closer/farther/displacement ⇒
  `INVALID_REQUIREMENT_BINDING` (comparative/displacement are movements by definition). Mode is covered by the binding digest.
- Executor (`ActionVerdict.mode` added): `move` ⇒ clauses satisfied AND subject's own translation ≥ the S1 progress threshold
  (`TARGET_PROGRESS_M`) AND comparative effect checks; `achieve` ⇒ clauses satisfied in the final scene (no movement needed);
  `maintain` ⇒ satisfied in BOTH original and final scene. Exact incident to reproduce: verification report §2 ("Move the chair near the
  table", only the table moves, cap 2) ⇒ chair action unmet / not applicable; "Keep the armchair next to the coffee table" (maintain) stays valid.

### A2 physical safety (W1)
- `save-gate.ts`: `export function finalPhysicalSafetyGate(g: SaveGateInput & { scene; room; products }): SaveGateResult & { unsafeWarnings: PlacementIssue[] }`
  = `finalSaveGate` + no issue with `isUnsafeLayoutIssue` (BLOCK or unsafe warnings such as ITEM_OVERLAP), after
  `appendLayoutVolumeIssues` (shared solver policy). `finalSaveGate` and the S1 pipeline stay unchanged.
- Executor: `satisfied` and `partial` require `finalPhysicalSafetyGate.passed`; otherwise `'unsafe'` (never applicable/approvable). Baseline
  failing it with no planned target/carried item named by an unsafe issue ⇒ `'unsafe'` before search. Supported contacts (surface children)
  must still pass (P09).

### A3 budget validation (W1)
- `export function validatePlanBudget(b: Partial<PlanBudget> | undefined): { ok: true; budget: PlanBudget } | { ok: false; field: keyof PlanBudget; reason: string }`.
  Integer counts with ranges: maxCandidatesPerAction 1..96, maxJointCombinations 1..256, beamWidth 1..32, maxBacktracks 0..4,
  maxSceneEvaluations 1..2000; maxMs finite 1..10000. Non-finite / fractional / negative / out-of-range ⇒ executor refuses `'rejected'` with
  `PlanExecution.refusal = { code: 'INVALID_BUDGET', detail: field }`. `PlanExecution.refusal?: { code: string; detail?: string }` is also set
  for other refusals (STALE, BINDING, POLICY, VALIDATION codes, UNSAFE_BASELINE).

### B/C server plan path (W2)
- Env: `AI_ACTION_PLAN_EXECUTOR: strictModeFlag(['off','shadow','on'], 'off')`; `on` forbidden when NODE_ENV=production.
- Chat tool `propose_rearrange`: an optional `actions` parameter is advertised ONLY when the flag ≠ off (off ⇒ tool schema and behaviour
  byte-identical). Model input per action: `{ target (same descriptor as moveTargets item), mode, references? (descriptors), destination?
  (S1 flat slot clauses using ref1/ref2), dependsOn?/jointWith? (action indexes) }`, plus top-level `unsupported?: string[]` (requirements it
  cannot express — never dropped) and existing `keepTargets`. The tool resolves descriptors with the existing resolver (ambiguity/missing ⇒
  existing error codes, model asks), runs S1 `canonicalVeto` per action, and emits ONE rearrange card whose placement carries an untrusted
  `planProposal: { designId, designVersion, userRequest, actions: [{ id, targetId, mode, destination: SpatialDestination[] (real ids),
  dependsOn?, jointWith? }], unsupported?, keepItemIds? }`. No extra LLM call. Never downgrade a multi-action request to a legacy card.
- DTO: `ProposeDto.plan?: PlanProposalDto` (strictly validated, untrusted). Client-sent validation/authority/scope/binding/digests are not
  accepted fields (whitelist + forbidNonWhitelisted or explicit rejection).
- Service (`plan-proposal.ts` builds the trusted side): ownership (`designs.owned`), version check (existing 409), authoritative SAVED scene
  (an editor `scene` that differs from the saved scene ⇒ 409 stale/unsaved), server-built ledger per action via `authoritativeIntentOf` +
  `intentSafetyOf(userRequest)` prohibitions + keep requirements, with `mode` on canonical requirements; `unsupported` text ⇒ an
  `unsupported` plan action (refusal, never silently dropped); `validateActionPlan` with a server ArrangeIntent (scope = targets + carried);
  `executeActionPlan` with `current = { designId, version: design.version, scene: saved }` and a server-owned budget (validated).
  Post-checks on the materialized scene: catalog `evaluate` + `finalSaveGate` + `finalPhysicalSafetyGate`, `assertProductRules`,
  entitlements, complete-ledger re-verification. Flag off ⇒ 400 `PLAN_EXECUTOR_DISABLED` (no legacy fallback); shadow ⇒ executes, records
  the trace, returns a no-scene `PLAN_SHADOW` refusal (applied scene never changes); on ⇒ returns the plan result.
- Response: existing `ProposalResponse` (stored via the existing receipt/idempotency path = server-owned plan storage, keyed to user,
  design, requestKey and input hash incl. the plan) plus `plan: PlanReport = { outcome, applicable, requiresApproval, baseVersion,
  sceneDigest (of the returned scene), actions: [{ actionId, targetId, mode, status, effect, movedM, effects, requirements (display slice) }],
  unmetReason?, refusal? }`. `satisfied` ⇒ normal proposal; `partial` ⇒ scene + intent status `partial` (existing editor partial-approval
  guard); `unsafe` and refusals ⇒ no applicable scene (recovery-style response with reason code).

# Renoda S2.3: Secure chat and editor integration

Date: 2026-12-05. Branch `feat/ai-design-rules`, base `d8777c746`.

Inputs read before starting: `RENODA_S2_2_REPORT.md`, `RENODA_S2_2_REMEDIATION_REPORT.md` and `RENODA_S2_2_VERIFICATION_REPORT.md`. The last is the owner's reviewer report and stays untracked.

How the work was run:
- The Opus orchestrator froze the shared interfaces first, in `RENODA_S2_3_PROGRESS.md`.
- Four Sonnet workers did the implementation, at most two at a time, with no overlapping files:
  - W1: Phase A
  - W2: Phases B and C
  - W3: Phase D
  - W4: Phase E
- Opus reviewed each hand-back and made two fixes itself (C.3 and D.2).

Constraints kept: no paid provider calls, no production activation, no push, no S2.4 work.

## Verdict: GO for S2.4 live evaluation, flag-gated

The verdict comes with conditions:
- Run only with `AI_ACTION_PLAN_EXECUTOR=shadow` or `on`, and only outside production. The env schema forbids `on` in production.
- The default is `off`, and with `off` behaviour is byte-identical to S1.
- Fix the limitations in the last section, or measure them in S2.4, before any production decision.

## A. Prerequisite fixes and probe replays

### A1. Explicit movement semantics

Files: `authoritative-intent.ts`, `action-plan.ts`, `plan-executor.ts`.

Every action carries a trusted `MovementMode`:
- `move` is the default when no mode is given.
- `achieve` and `maintain` must be explicit.

The mode is stored on the canonical requirements of the server-built ledger. `authoritativeIntentOf` takes it through its `movementMode` input, because `mode` was already taken by `PipelineInput`. The mode is part of the binding digest.

What each mode requires:

| Mode | Requirement |
|---|---|
| `move` | The clauses are satisfied, and the subject's own translation is at least `TARGET_PROGRESS_M` (the existing S1 progress constant, now exported), and the closer/farther effect checks pass. |
| `achieve` | The clauses are satisfied in the final scene. The subject may stay where it is. |
| `maintain` | The clauses are satisfied in both the original and the final scene. |

Validation and search rules:
- Mixed modes in one action are refused with `CONTRADICTORY_ACTIONS`.
- `achieve` or `maintain` combined with closer, farther or displacement is refused with `INVALID_REQUIREMENT_BINDING`.
- During search, a `move` action whose clause is true while the subject is stationary ranks as partial.
- During search, `achieve` and `maintain` actions may stay in place, so a relation that already holds is not disturbed.

None of this uses regex or text heuristics. The mode comes from the structured tool input and travels through the trusted ledger.

### A2. Inherited unsafe collisions

New gate: `save-gate.ts` `finalPhysicalSafetyGate`. It passes only when:
1. `finalSaveGate` passes;
2. after the shared `appendLayoutVolumeIssues` supplement, no issue matches the shared `isUnsafeLayoutIssue` policy. That policy covers BLOCK issues and unsafe warnings such as `ITEM_OVERLAP`.

How the executor uses it:
- `satisfied` and `partial` results both require the gate to pass.
- An unsafe original scene is refused before search with `UNSAFE_BASELINE`.

Unchanged: `finalSaveGate` itself and the S1 pipeline. Supported contacts still pass; for example, P09's lamp on a table is satisfied with exact poses.

### A3. Budget validation

`validatePlanBudget` accepts only integers within these ranges:

| Field | Allowed range |
|---|---|
| `maxCandidatesPerAction` | 1–96 |
| `maxJointCombinations` | 1–256 |
| `beamWidth` | 1–32 |
| `maxBacktracks` | 0–4 |
| `maxSceneEvaluations` | 1–2000 |
| `maxMs` | finite, 1–10000 |

Any other value makes the plan `rejected` with `refusal {code:'INVALID_BUDGET', detail:<field>}`, and zero evaluations are spent.

`PlanExecution.refusal` now also carries the codes `BINDING`, `STALE`, `POLICY` and `UNSAFE_BASELINE`.

The fixed `maxMs` of 600000 in the bench fixtures became 10000. No assertion was weakened.

### Probe replays

The probe was `/tmp/renoda-s2-2-verification/probe.ts`, copied to `/tmp/renoda-s2-3/probe.ts` with `maxMs` set to 10000. Log: `/tmp/renoda-s2-3/w1-probe-after.log`.

| Verification finding | Before (d8777c746) | After |
|---|---|---|
| §2 "Move the chair near the table": only the table moves, cap 2 | satisfied, applicable | partial; chair action unmet, approval required, not applicable |
| §3 fixed lamp overlapping the fixed sofa (inherited `ITEM_OVERLAP`) | satisfied, applicable | `unsafe` / `UNSAFE_BASELINE`; nothing moves |
| §4 `maxSceneEvaluations: 1.5` | satisfied after 2 evaluations | `rejected` / `INVALID_BUDGET` after 0 evaluations |
| Opposite-direction replay, the two rejection cases, the cap-40 case | as before | unchanged |

Phase A gate: green. That covers `plan-prereq.spec.ts` (39 tests) and the bench run (349/349). Round 2 started only after the gate passed.

`plan-prereq.spec.ts` checks each mode with independent geometry:
- `maintain` that held at the start is a valid no-op;
- `maintain` that was not true at the start is unmet;
- `achieve` holds without any movement;
- mixed modes are refused;
- `achieve` combined with `closer` is refused;
- stationary or opposite-direction `closer` gets no credit.

It also checks the fixed-overlap case (unsafe, no movement) and supported contacts in P09, and covers the budget values 1.5, NaN, Infinity, -1, 0 and 1e9. With valid budgets, the shared counter never exceeds the cap and the best result found so far is still kept.

## B. Trust architecture

The client never supplies authority. It supplies only an untrusted plan proposal, and the server rebuilds everything else.

### 1. Chat producer

File: `chat/design-tools.ts`, tool `propose_rearrange`.

The new `actions` parameter (2–8 actions) and `unsupported[]` are advertised only when `AI_ACTION_PLAN_EXECUTOR` is not `off` and `AI_TARGETED_MOVE` is on. With the flag `off`:
- the tool schema and description are byte-identical (tested);
- `actions` is rejected with `INVALID_TOOL_INPUT`.

How descriptors are resolved and checked:
- Each action's target and reference descriptors go through the existing resolver, so ambiguous, missing and stale-context errors keep their existing codes, with `action: n` added.
- The `ref1`/`ref2` slots map to real IDs the same way as S1's `canonicalFromSlots`.

The S1 veto against the user's own message is split in two:
- The prohibition veto runs per action, except for `maintain` actions.
- The quantity check runs once over all clauses. A per-action quantity veto would wrongly return `MISSING_QUANTITY` when the number belongs to a different action.

What the tool emits:
- On success, one rearrange card with an untrusted `planProposal`: `{designId, designVersion, userRequest, actions:[{id, targetId, mode, destination, dependsOn?, jointWith?}], unsupported?, keepItemIds?}`. The card deliberately has no `moveItemIds`.
- The tool never emits a legacy card for a multi-action request. Its errors instead are: `ACTIONS_EXCLUSIVE`, `ACTION_TARGET_NOT_SINGLE`, `ACTION_TARGET_DUPLICATE`, `ACTION_LINK_INVALID`, `UNSUPPORTED_NEEDS_ACTIONS`, `PLAN_INVALID`, `PROHIBITED_BY_USER`, `CONTRADICTORY`, `AMBIGUOUS_INSTRUCTION`, `MISSING_QUANTITY`.

No extra LLM call is made.

### 2. DTO

File: `propose.dto.ts`. `ProposeDto.plan` is validated by a `ValidateBy` rule over a strict zod schema:
- IDs are at most 128 characters, and there are at most 8 actions.
- `mode` must be one of the enum values, and `dependsOn`/`jointWith` must name actions in the plan.
- A shared `DestinationSchema` check is applied.

Forged keys are refused with `PLAN_FIELD_FORBIDDEN`, both at plan level and at action level. This covers anything resembling validation, authority, scope, binding, digest, ledger, requirement, intent or budget.

A plan cannot be combined with the legacy move fields, `userRequest`, pins or images (`PLAN_EXCLUSIVE`). It requires `mode: PLACE_ONLY` and `allowMoveManual` (`PLAN_NEEDS_MOVE_CONSENT`).

### 3. Service

Files: `propose.service.ts` `proposePlan` and `plan-proposal.ts` `buildServerPlan`. The steps run in this order:
1. Ownership check (`designs.owned`). A foreign design returns the existing `NOT_FOUND`.
2. Flag gate: `off` returns 400 `PLAN_EXECUTOR_DISABLED` and consumes nothing.
3. Forged-field and shape checks.
4. Input hash, which includes the plan.
5. Replay.
6. Version check: 409 `VERSION_CONFLICT`. A card version that differs from the design gives 409 `PLAN_STALE`.
7. The saved scene is authoritative. An editor scene that differs from it gives 409 `SCENE_STALE`.
8. Entitlements and the lease, then the replay is checked again inside the lease.
9. Trusted rebuild:
   - instances = targets plus carried children;
   - targeted policy with `implicitNear: false`;
   - one ledger per action, from `authoritativeIntentOf` plus the `intentSafetyOf(userRequest)` prohibitions plus keep requirements, with each action's mode;
   - `unsupported` text becomes an `unsupported` action, so the plan is refused rather than the text being dropped.
10. `validateActionPlan`.
11. `executeActionPlan` with the server's `current = {designId, version, scene: saved}` and a server-owned budget checked by `validatePlanBudget`.
12. Post-checks on the materialized scene: catalog `evaluate`, `finalSaveGate`, `finalPhysicalSafetyGate`, `assertProductRules`, the entitlement place count, and a re-verification of the complete ledger.
13. `finalize`: the existing receipt and idempotency store, keyed by user, design, `requestKey` and input hash. This is the server-owned plan storage.

The plan path has no provider call and no fallback to the S1 targeted path.

### 4. Approval binding

The binding is held by the server-side receipt. `accept` works from the stored proposal (request key, user and design), and the design save goes through the normal versioned save, which needs `baseVersion`. A stale apply therefore fails on the server even if the client gate were bypassed.

### Security tests

Scripted, in `plan-proposal.spec.ts`, `propose.service.spec.ts`, `propose.dto.spec.ts` and `s23-integration.spec.ts`:

| Case | Result |
|---|---|
| Forged digest, validation or authority fields | rejected by both the DTO and the service |
| Modified authority | impossible: the server rebuilds the ledger and never reads one from the client |
| Cross-user design | `NOT_FOUND` |
| Wrong design ID | `PLAN_DESIGN_MISMATCH` |
| Stale card | `PLAN_STALE` |
| Stale request version | `VERSION_CONFLICT` |
| Editor scene differs from the saved scene | `SCENE_STALE` |
| Altered distance | `CONTRADICTORY` from the tool, `PLAN_VETO` from the service |

## C. Proposal integration

1. **Flag.** `AI_ACTION_PLAN_EXECUTOR` uses `strictModeFlag` with values off, shadow and on; the default is `off`, and `on` is rejected when `NODE_ENV=production` (env spec tests). Behaviour per value:
   - `off`: S1 behaviour unchanged.
   - `shadow`: executes and traces, then returns the saved scene with `plan.refusal.code = PLAN_SHADOW` and status `recovery_needed`. The design never changes.
   - `on`: returns the plan result.
2. **Response.** The existing `ProposalResponse` gains `plan: PlanReport`. The new `PlanReportSchema` is in `propose.types.ts`, and `input-hash.ts` takes an optional `plan`; a request without a plan hashes exactly as before. The fields are:
   - `outcome`, `applicable`, `requiresApproval`, `baseVersion`, `sceneDigest`;
   - `actions[{actionId, targetId, mode, status, effect, movedM, effects, requirements}]`;
   - `unmetReason?`, `refusal?`.
3. **Outcome mapping.** Opus fix, made during review:
   - Only `satisfied` is `applicable: true`.
   - `partial` returns the preview scene with `applicable: false, requiresApproval: true` and intent status `partial`, so the existing editor partial-approval guard applies.
   - W2 had first marked partials applicable. The `withScene` option of `planReportOf` keeps the per-action detail visible for partials.
   - Unsafe, shadow, infeasible, not_found, budget_exhausted, unsupported, unresolved, contradictory and stale results return the saved scene with a status the editor never applies. Their codes include `UNSAFE_BASELINE`, `POST_SAVE_GATE`, `POST_PHYSICAL_SAFETY`, `POST_PRODUCT_RULES` and `POST_LEDGER`.
4. **`aiItemIds` fix.** Opus fixed a defect that the browser test (Phase E) found. The plan path returned `aiItemIds: []`, so the editor's `mergeAiProposal` merged nothing and the preview was empty. It now returns every item whose record differs between the saved and the returned scene, including carried children. Refusals still return `[]`. The integration tests compare it against an independently computed changed-ID set.
5. **Allowance.** A veto, an unknown item or a stale or wrong-design plan returns an HTTP error and consumes no allowance. Shadow and executor refusals are stored receipts and consume the allowance like any proposal. Daily and monthly AI-spend limits are not applied, because there is no provider spend; `assertAiPropose` still runs.

## D. Editor integration (W3)

Files, under `apps/web/src`:
- New: `editor/ai/planView.ts`, `assistant/PlanSummary.tsx`, `editor/useChatPlacement.plan.test.tsx`.
- Edited: `ai.types.ts`, `ai.api.ts`, `ai.store.ts`, `ai-panel.store.ts`, `interactionLog.ts`, `useChatPlacement.tsx`, `chat.api.ts`, `DesignCards.tsx`, `ApplyFooter.tsx`, and i18n `assistant.design.plan.*` in both TR and EN.

How the editor handles a plan card:
- **Request.** A card with `planProposal` is always treated as a plan. The editor sends one request: `plan`, built by copying a whitelist of fields, plus `baseVersion`, `PLACE_ONLY`, `allowMoveManual`, `brief` and `scene`. It never sends `moveItemIds`, authority, scope or digest fields. A card with an unknown field is refused at parse time.
- **Display.** One versioned card shows:
  - the requested actions: target, mode and destination;
  - the actual movement per action (`movedM`, `effect`);
  - satisfied and unmet requirements;
  - the reason for each refusal, in TR and EN.
- **Satisfied.** Applied through the existing `applySelected` path as one commit, which is one undo step.
- **Partial.** A preview with Approve and Reject:
  - Approve applies that exact preview once, as one undo step.
  - Reject discards it, and the saved scene stays unchanged.
- **Unsafe and every refusal.** No preview and no apply button; the store gate blocks these as well.
- **Stale cards.** A card is refused before anything is sent if the editor version differs from the card's `designVersion`, the editor has unsaved changes, or the design ID differs. The server codes `SCENE_STALE`, `PLAN_STALE` and `VERSION_CONFLICT` map to the same message.
- **Interaction log.** Each card is one operation group. Per-action target, reference, kind, `achievedM` and `afterPose` are kept on the client and read with `operationGroupOf`. The server's strict `InteractionOperation` schema receives the aggregate. The statuses are proposed, previewing, applied, rejected and undone, the same as S1, so follow-ups, rejection and undo work the same way.

## E. Validation results

Logs are in `/tmp/renoda-s2-3/`.

| Check | Result |
|---|---|
| `pnpm --filter @keyif/api typecheck` | clean (`final-api-tsc.log`) |
| web `tsc -b --noEmit` | clean (`final-web-tsc.log`) |
| api `src/ai/chat` + `src/ai/propose` + `src/config` | 85 files, 1855 passed, 1 failed (`final-api-unit.log`): `solver-runner.spec.ts`, a timing test on the shared thread pool that S2.3 did not touch. Rerun alone: 7/7 passed (`final-solver-runner.log`). Recorded as a pre-existing flake. |
| RenodaBench: all `renoda-bench` specs, `exact-scenario-7`, `objective-compare` | 15 files, 629 passed + 10 known expected fails (`final-bench.log`) |
| web `editor/ai`, `ai-panel`, `useChatPlacement`, `assistant`, `i18n` | 34 files, 621 passed (`final-web.log`) |
| `s23-integration.spec.ts` (W4) | 29/29 (`w4-integration.log`) |
| Playwright `e2e/s2-plan-preview.spec.ts`, desktop | 1/1 passed, 1.3 min (`w4-playwright.log`) |

### Integration scenarios

These are scripted TR/EN runs: the real chat resolver produces the card, and the card goes through the real `AiProposeService` and executor. Fake ports are used, and the S1 pipeline is a stub that throws, so any accidental provider call would fail the test. All scenarios passed.

**Planning and movement**
- Two independent moves, in TR and in EN.
- A dependent move (P02) and a joint move (P04).
- A greedy dead end rescued by the coordinated search (P05).
- A swap (P07).
- P09 protected items and support: the lamp travels with its table, and the sofa, rug and chair keep exact poses.
- `move`, `achieve` and `maintain` on P15, with independent geometry checks.

**Refusals and partial results**
- Unsupported text refuses the whole plan; it is never dropped.
- A missing or ambiguous item gives a tool error and no card.
- A real partial (P12) needs approval and is not applicable.
- An inherited overlap returns `unsafe` with nothing moved.

**Security and staleness**
- Forged fields, cross-user access, a wrong design ID, a stale card, a stale version and a stale scene: see the security table in section B.

**Flags and S1**
- `off`: refused with `PLAN_EXECUTOR_DISABLED`, and the tool schema is byte-identical.
- `shadow`: no scene is changed. `on`: the result is returned.
- With the flag on, a legacy single-item S1 request still produces the S1 card and goes through the S1 pipeline.

### Browser evidence

The run used real login, propose, accept and design saves on the local stack, with only the chat SSE scripted. The blocked-provider list stayed empty.

| Step | Result |
|---|---|
| Partial plan preview | per-action rows show satisfied and unmet; the saved scene is untouched |
| Reject | the saved scene is unchanged |
| Approve | only the satisfiable move is saved; version +1 with the exact pose |
| One undo | restores the original exactly (version +2) |
| Satisfied plan apply | version +3 with exact poses: table 0.3 m north, TV unit 0.3 m south, TV carried with the unit |
| Manual edit, then the old card | refused on the client with no request sent; the same stale plan POSTed directly returns 409 `PLAN_STALE`, saved scene unchanged |

Screenshots are in `apps/web/test-results/s2-plan-preview-…-desktop/` (gitignored): `plan-partial-preview.png`, `plan-partial-approved.png`, `plan-satisfied.png`, `plan-applied.png`, `plan-stale-card.png`. Real response dump: `/tmp/renoda-s2-3/w4-propose-responses.json`.

Run setup:
- The API ran on 3029 and the web app on 5202, because stale S1-gate processes still hold 3019 and 5192. Those processes were left running, and W4's servers were stopped afterwards.
- The fixture was a fresh seed made from a copy of the S1 seed script. `/tmp/renoda-s1-final-20261204` was not touched.
- No blocker needs the owner.

## Limitations

1. **Plans need at least two actions.** A single action goes through the S1 targeted path, which is unchanged. Single-action modes such as `maintain` are therefore not yet expressible through the S1 path.
2. **Two P15 `move` integration tests branch on the outcome.** If the chair is satisfied, its own movement and contribution are asserted. Otherwise the test asserts that the plan is not applicable. Either branch enforces the safety rule (no credit without movement), but the test does not pin which outcome the search reaches.
3. **No client-side digest check.** The web does not compare `plan.sceneDigest` with the previewed scene. Integrity relies on the server receipt plus the versioned save.
4. **Unordered references.** If an action references another action's target without `dependsOn`, the validator refuses the plan with `UNORDERED_REFERENCE`. The model must emit the dependency, which S2.4 should measure.
5. **The executor runs on the API event loop**, bounded by the 2.5 s default budget (at most 10 s), not on the solver pool. With the flag on, this is a latency risk under load.
6. **Shadow and executor refusals consume the proposal allowance.**
7. **Interaction log detail stays on the client.** Per-action detail is not persisted on the server, which stores only the aggregate.
8. **Remaining S2.2 limits:**
   - the binding is a digest inside one process, not a signature (the server rebuilds it, so this is acceptable);
   - blockers on unreachable openings name no items;
   - an inherited blocker refuses the whole plan;
   - the beam does not search over group orders.
9. **No live model behaviour has been measured.** It is unknown how reliably a real provider fills `actions`, `mode` and `dependsOn`. That is the purpose of S2.4.

## Git status and checkpoint

- One local commit on top of `d8777c746`; see `git log -1`. Nothing is pushed.
- The commit includes this report and `RENODA_S2_3_PROGRESS.md`.
- Left untracked on purpose:
  - `RENODA_S2_2_VERIFICATION_REPORT.md` (the owner's reviewer file);
  - `apps/mobile/modules/capabilities/android/.gradle/`.
- `docs/evals/` frozen baselines are unchanged.

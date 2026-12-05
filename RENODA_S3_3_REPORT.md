# Renoda S3.3: Intelligent recovery and bounded replanning

Date: 2026-12-05. Branch `feat/ai-design-rules`. Base: the S3.2 report commit `d5d7f9e23`, on top of the verified implementation checkpoint `e2ec7b244`. The S3.3 checkpoint is the local commit that adds this report; see the Git section.

**Roles.** Opus was architect and orchestrator:
- froze the interfaces;
- added the flags;
- froze the S3.2 first attempts into a committed fixture;
- wired the web approval of approval-gated satisfied results;
- adjudicated a pre-existing failure;
- applied the fixes from the independent review;
- wrote this report.

Sonnet workers, at most two at a time:

| Worker | Task |
|---|---|
| WA | Tool recovery, normalisation, fractions, recovery state machine, per-turn ledger |
| WB | Geometric replanning and approval gates |
| WC | Scripted-provider browser test |
| WD | S3.4 evaluation preparation (not run) |

An independent Sonnet reviewer checked the combined diff and found no high-severity issue; its findings are handled in §9.

**Constraints observed.**
- No paid provider call: `ANTHROPIC_API_KEY` was blank in every test. The browser test used a local scripted provider with a dummy key.
- Not done: production activation, push, full-suite run, or S3.4 execution.
- All new behaviour sits behind default-off flags, which `env.schema.ts` refuses when `NODE_ENV=production`:
  - `AI_TOOL_RECOVERY=off|on`;
  - `AI_PLAN_REPLAN=off|on`;
  - the existing `AI_SEMANTIC_CORRECTION`.
- Frozen files are unchanged:
  - `renoda-plan-cases.ts`, sha256 `a0fe3654…c5be064`;
  - `renoda-s32-cases.ts`;
  - `docs/evals/**`.

## Verdict: CONDITIONAL GO for S3.4

Offline results (detail in §3, §4, §5 and §6):
- All four recorded S3.2 first-attempt failures become valid server-issued cards through deterministic, provenance-tagged normalisation, with no model call and no retry.
- The four correct first attempts are byte-identical, with no retry.
- Recovery is one bounded attempt per turn, shared by tool repair and semantic correction. Repairs can neither widen authorization nor drop residuals, keeps or modes.
- Geometric replanning finds known feasible alternatives inside the same budget. It is never attempted for proven infeasibility, unsafe, stale or unsupported outcomes, and it never returns a worse incumbent.
- Corrected and replanned results are always approval-gated.
- The real browser path passed 17/17 checks with only the provider scripted.

**Conditions:**
1. **Live behaviour is unmeasured.** First-attempt accuracy and recovery success are unmeasured with the live model. The S3.4 evaluation is prepared (§8) and needs the owner's budget authorization.
2. **Repairs with recovery but no semantic verifier rest on two checks only:** the tool's own validation and the approval gate. Destination and reference changes inside the authorized targets are not locked (§9, review finding 2). S3.4 arm B should run with `AI_SEMANTIC_CORRECTION=on`.
3. **Known product gaps found during S3.4 preparation (§7):**
   - the legacy proposal path is unusable by the old S2.4 `check` phase;
   - "leave the rest of the room alone" is refused as `PROHIBITED_BY_USER`;
   - plans with distinct directions or numbers are always approval-gated.

## 1. The four recorded S3.2 failures: root causes and fixes

The source is the frozen copy `apps/api/test/placement-bench/renoda-bench/s33-recorded-first-attempts.json`, sha256 `a9fa0e63…ef76`. It holds 8 records copied verbatim from `/tmp/renoda-s3-2/live/runs-s32-baseline.jsonl` (source sha recorded inside).

The four `USER_REQUEST_UNBOUND` records (C05 TR/EN, N01, N03) came from the old harness stub. Those first attempts are correct and serve as no-retry controls.

| Case | Recorded failure | Root cause | Fix (`AI_TOOL_RECOVERY=on`) |
|---|---|---|---|
| C04:tr | `EXCHANGE_INVALID` | Reciprocal `original_pose_of {ref1}` actions with `references: []`. The schema let ref1 point at nothing, and the hint did not say "the other item". | `tool-normalize.ts` fills each action's single reference with the OTHER action's target, but only for exactly two well-formed exchange actions (mode move, the clause alone, references empty, jointWith absent or reciprocal). Anything else keeps the error, with the hint "references: [the other item]". Provenance: `EXCHANGE_REFERENCES_FILLED`. |
| C14:tr, C14:en | `UNSUPPORTED_NEEDS_ACTIONS` | The model named the painting in `deferred`, which S3.1 asked for, but kept the legacy `moveTargets` form. Residuals require the structured `actions` form. | One `moveTargets` descriptor + `destination` + `deferred`/`unsupported`, and no other legacy-only field, becomes one `{mode:'move'}` action with the residual lists kept verbatim. Several targets, followUp, extraConstraints, addProductIds or no destination keep the error with a specific hint. Provenance: `LEGACY_MOVE_TO_ACTION`. This shape was refused before, so no previously accepted call changes meaning. |
| N02:tr | `CONTRADICTORY` ("0.5 m is none of 0.3 m") | `quantitiesOfBrief` did not know "yarım metre". | A small closed number-word lexicon inside the existing parser: yarım, çeyrek, "<n> buçuk", half, quarter, "<n> and a half/quarter". It is converted to decimals before the existing unit tokeniser. A fraction word with no unit gives no quantity. All existing quantity checks (`canonicalQuantityCheck`, `planQuantityCheck`, `quantityCounts`) use the same switch (`toolRecoveryEnabled()`). |

**Valid single-action plans with residuals:** C14 becomes exactly this, one executable action plus the deferred painting. Through the real service path it is partial, approval-gated, with `residual[{deferred}]` (S3.1 contract).

**Schema clarity:** with the flag on, the `propose_rearrange` description gains a "CALL SHAPE" suffix covering exchange references, actions vs moveTargets with residuals, and single action with residual. The input schema itself stays byte-identical, which is asserted.

Nothing is invented. Normalisation never creates a reference, quantity or target the call did not already name; an unresolvable target leaves no recovery scope, so only clarification is possible.

## 2. Recovery state machine and shared budgets

**`chat/recovery-turn.ts`** maps the codes and failure categories the system already reports to 7 categories and one mechanism each. It is pure and detects nothing new.

| Category | Examples | Mechanism |
|---|---|---|
| tool_contract | EXCHANGE_INVALID, UNSUPPORTED_NEEDS_ACTIONS, ACTIONS_EXCLUSIVE, ACTION_TARGET_NOT_SINGLE, DESTINATION_INVALID | planner retry (shared single attempt) |
| semantic | CONTRADICTORY, MISSING_QUANTITY, verifier failures (wrong target or reference, quantity, direction, missing requirement) | planner retry (shared single attempt) |
| ambiguous | ITEM_AMBIGUOUS, CONTEXT_*, AMBIGUOUS_*, MISSING_DESTINATION, MISSING_REFERENCE (review fix) | clarify; no retry |
| search_exhaustion | NOT_FOUND, BUDGET_EXHAUSTED, REPLAN_EXHAUSTED | report; no chat retry (replanning happens inside the executor) |
| physical_infeasibility | INFEASIBLE, UNSAFE_BASELINE, POST_* | report |
| unsupported | UNSUPPORTED_OPERATION, COMPOSITION_MEMBER_UNSUPPORTED, EXCHANGE_NOOP | report |
| security_revision | USER_REQUEST_*, STALE*, VERSION_CONFLICT, CORRECTION_*, ACCEPT_*, PROHIBITED_BY_USER, unknown codes | stop (fail closed) |

**One budget per user turn.**
- `SemanticCorrectionTurn.failTool` (tool repair) and `inspect` (semantic correction) share a single phase state, so a turn has exactly one correction attempt, whichever mechanism uses it. A second failure leads to clarification.
- In the retry round only `propose_rearrange` may be called; after a non-retryable failure further calls get `RECOVERY_NO_RETRY`.

**Repair integrity.** `scopeIntegrity` checks the repair against the scope the server derives from the failed first raw input, using the same resolver, never the repair itself. The scope holds:
- the movement targets (the ceiling);
- keep items;
- the mode of every resolved item (review fix: multi-item descriptors now record a mode per item, and conflicting modes are unmatchable);
- residual strings;
- design and revision.

Adding a target, changing a mode, losing a keep, dropping a target or residual, adding products, or changing the revision is refused (`CORRECTION_*`) and goes to clarification. With no derivable scope (an unresolvable target), the only outcome is clarification.

**Lineage.** A repaired card carries `parentAttemptId` (`recoveryParentOf`). The S3.2 card seal and the residual-retention check apply unchanged. After a repair the same authoritative tool validation runs, and with `AI_SEMANTIC_CORRECTION=on` also the semantic verifier.

**One per-turn ledger.** `SemanticTurnBudget` (alias `TurnLedger`) counts planner, verifier, correction and **routing** calls plus provider HTTP requests, including count_tokens and retries, through the existing `beforeProviderRequest` hook. The ledger is created before `router.choose`, so the pre-loop routing call counts against the experimental caps (30 HTTP / USD 0.40). The usage log gains `routingCalls`, `normalized` and `recoveryCategory`.

**Fast path.** A valid first attempt makes no extra call: planner 2 (tool round plus final text), verifier 0, correction 0, asserted in `chat.service.spec`.

**Auto-application held.** Every corrected or repaired card (with a parent) is served `applicable:false, requiresApproval:true, corrected:true` while `AI_TOOL_RECOVERY` or `AI_SEMANTIC_CORRECTION` is on.

## 3. Replanning architecture

There is no new engine. `propose/plan-replan.ts` holds the pure helpers; `plan-executor.ts` has small hooks (`replanSearch`, an optional order in `beam`, failure evidence in `finalize`, `env.widen`).

**Trigger.** `AI_PLAN_REPLAN=on`, passed by the service as `replan:true`, plus all of the following:
- a multi-action plan;
- the base decision is `not_found`, or `partial` with `unmetReason` `not_found`;
- budget remaining.

Never triggered for:
- satisfied results;
- infeasible results (including partial-infeasible) and unsafe results;
- `UNSAFE_BASELINE`, stale, binding, policy and budget refusals, and the greedy fast path.

Validation refusals (unsupported, unresolved, contradictory, `STALE_REVISION`) never reach the executor.

**Evidence.** The unmet actions of the incumbent (all actions when there is none), plus actions whose moving items are named by new unsafe issues of rejected candidates. These are the blocked actions.

**Alternatives, at most `REPLAN_MAX_PHASES` = 8 phases.** Each phase is one beam pass plus the unchanged `finalize` (physical gate plus ledger verification):
1. Up to 6 dependency-compatible group orders: blocked-first, reversed, then lexicographic topological orders. jointWith groups stay whole.
2. Widened candidates for the blocked actions only: ×4 adaptive probes, capped at the validated per-action maximum of 96 (review fix; was 192). Run in the original order and then the first alternative order.

**One budget.** The same `Env` is reused: the evaluation counter, geometry cache and wall clock carry over. There is no fresh budget and no restart. `maxSceneEvaluations` and `maxMs` are still enforced in `geometric()`.

**Incumbent.**
- Replaced only by `strictlyBetter`: strictly more satisfied actions, or the same set with a strictly better global objective key.
- A non-improving replan restores the search state and leaves the base decision unchanged.
- All mandatory requirements are re-verified on the final scene.
- A no-scene result after a failed replan carries `refusal.code = REPLAN_EXHAUSTED` (failure category `search_exhaustion`).

**Approval.**
- An improved replan returns `applicable:false, requiresApproval:true` and `PlanReport.replanned:true`, even when satisfied.
- Partial alternatives remain approval-gated.
- The replan searches the same ledger, so it never changes the user's goal.
- `accept` now treats satisfied+requiresApproval like partial: it needs `approvedPartial:true`, the saved version and the digest.
- The web (Opus):
  - `useChatPlacement` and `ai.store.applySelected` route satisfied+requiresApproval into the explicit approval flow;
  - the accept carries `approvedPartial`;
  - without approval nothing applies (new `ai.store.test`).

## 4. Before and after: offline replay

The spec is `renoda-bench/s33-replay.spec.ts` (24 tests). Each test is labelled by evidence kind.

| Record | **Archived-response replay**, flag off | **Deterministic normalisation**, flag on |
|---|---|---|
| C04:tr | `EXCHANGE_INVALID` (reproduced) | Valid exchange card. Through the service plan path it is satisfied, with each item on the other's saved centre. |
| C14:tr | `UNSUPPORTED_NEEDS_ACTIONS` (reproduced) | One action plus the deferred painting kept verbatim. Through the service it is partial and approval-gated, with the painting as a residual. |
| C14:en | `UNSUPPORTED_NEEDS_ACTIONS` (reproduced) | Same as C14:tr. |
| N02:tr | `CONTRADICTORY` (reproduced) | Accepted as sent (0.5 m and 0.3 m). It is approval-gated because two distinct numbers are model-attributed (S3.1 rule). |
| C05:tr/en, N01:en, N03:en | Cards | Byte-identical; no rewrite, no retry. |

Not rewritten, and kept as errors with precise hints:
- a lone exchange action;
- three actions;
- a mixed pair;
- two actions naming the same item;
- legacy multi-target, followUp-like fields, extraConstraints, addProductIds, or no destination.

**Scripted model correction** is covered separately (`s33-recovery.spec.ts`, `chat.service.spec`, scripted provider rounds):
- a tool error followed by a valid repair gives one retry and a card with its parent;
- a tool error followed by a semantic failure gives clarification;
- a repair that adds an unauthorized target, or drops a deferred residual, gives clarification;
- ambiguous references, search exhaustion and unsupported give no retry;
- an exhausted HTTP or cost budget stops the turn;
- routing is counted;
- flags off is compatible.

Count for the 4 recorded failures: **0/4 valid cards before, 4/4 after**, with no model call.

The 8-request S3.2 matched cohort would move from 4/8 to 8/8 valid first-round cards on replay. This is a deterministic replay of the archived responses, not new live behaviour. Completion as auto-applied results stays lower because of the approval gates.

## 5. Independent geometry measurements

`renoda-bench/s33-replan.spec.ts` (29 tests) and `s33-replan-service.spec.ts` (10 tests) measure the returned scene from the poses alone, not from executor verdicts:
- `measureRequirements` on every clause;
- `sceneIssues(margin 0.04)`;
- `compareScenes` for inventory and out-of-scope changes.

**Known feasible alternatives.** Feasibility is proven by hand-placed `alternativePoses` that pass the same measurements. Both cases run under a narrow base budget (`beamWidth 1`, `maxBacktracks 0`, `maxCandidatesPerAction 2`, 400 evaluations); with the default budget the base search succeeds and no replan is attempted (asserted).

| Case | Flag off | Flag on | Independent measurements |
|---|---|---|---|
| P05 | partial/not_found, 4 evaluations | satisfied, 6 evaluations; the replan used 2 in 1 phase. An alternative ORDER (chair first) succeeded. | Table x strictly between sofa and TV; chair z within 1.5 mm of 3.0 (1.5 m north of 4.5); positive table/chair footprint gap. |
| P06 (two chairs competing for one stretch) | partial/not_found, 5 evaluations | satisfied, 22 evaluations; the replan used 17 in 2 phases. One alternative order failed, then widened candidates succeeded. | Both chairs strictly between sofa (x 1.2) and TV (x 4.05), within 0.10 m of the z=3 axis; positive chair gap; no scene issues; inventory intact. |

In every run, replan evaluations equal the flag-on total minus the flag-off total.

**No-retry evidence.** These cases show no replan and identical evaluation counts and scenes:
- P10 and P12 (proven infeasible, default and narrow budget);
- stale P13b/c;
- `UNSAFE_BASELINE`;
- satisfied bases;
- `budget_exhausted` P14.

**Budget and incumbent evidence.**
- A headroom sweep (0/1/2/4/8/12 evaluations left) never exceeds the cap and always preserves the incumbent; a failed replan leaves the base outcome, and headroom 0 is not attempted.
- A sweep over P04–P09 × candidate caps × widths never ends with fewer satisfied actions. Results are unchanged when not improved and approval-gated when improved.

**Flag off.** Byte-identical to the recorded pre-change executor output for every executable plan case, coordinated and greedy, with `trace.ms` removed. Fixture: `s33-replan-flagoff-baseline.json`.

**Crowded plans.** The executor already reorders crowded moves without `dependsOn` in the base search. So crowded multi-action plans are covered by the P04–P09 sweep and the P06 two-chairs case. A crowded case where only the replan succeeds is P06.

## 6. Focused regression and browser evidence

**Final runs** (`ANTHROPIC_API_KEY` blank; logs in `/tmp/renoda-s3-3/`):

| Suite | Result | Log |
|---|---|---|
| API `src/ai/propose` + `src/ai/chat` + `src/config` | 91 files, 1994/1995 | `final-api-units.log` |
| Bench `renoda-bench` | 21 files, 589/589 | `final-bench.log` |
| Web `src/editor/ai`, `s24-preflight`, `src/editor/sheets`, `src/assistant`, `useChatPlacement` | 74 files, 1246/1246 | `final-web.log` |
| tsc api and web | clean | `final-api-tsc.log`, `final-web-tsc.log` |

The one API failure is the known `solver-runner.spec.ts` pooled-runner timing flake. It passes 7/7 alone, and the solver files are untouched.

**Required regressions and where they are:**

| Regression | Location |
|---|---|
| The four recorded failures | `s33-replay` |
| Fractional TR/EN quantities | `semantic-contract.spec` |
| Single action plus deferred painting | `s33-replay`, S3.1 `s31-intent` |
| Exchange reference recovery | `s33-replay` |
| Correct first attempt with no retry | `s33-replay`, `chat.service.spec` |
| One retry shared across mechanisms | `recovery-turn.spec`, `chat.service.spec` |
| Unauthorized-movement repair | `recovery-turn.spec`, plus the review-fix mode test |
| Residual-dropping repair | `recovery-turn.spec` |
| Search exhaustion with a known feasible alternative | `s33-replan` P05/P06 |
| Crowded plans and alternative orders | `s33-replan` |
| Proven infeasibility without retry | `s33-replan` |
| Shared budget exhaustion | `s33-replan`, `recovery-turn.spec` |
| Best incumbent preserved | `s33-replan` |
| Card integrity and stale revision | S3.2 specs, `s33-replan-service` |
| Partial approval and atomic undo | `ai.store.test`, `s33-replan-service`, browser |
| Flag-off compatibility | `s33-replay`, `s33-replan`, `chat.service.spec` |

**Pre-existing assertions changed: one.** `s24-preflight.spec.ts`, probe "FIXED (S3.1): …userRequest…", last line: `PLAN_VETO` became `PLAN_CARD_MISMATCH`.
- This probe **already failed at the S3.2 checkpoint**, verified on a clean temporary worktree at HEAD (`/tmp/renoda-s3-3/headcheck-s24.log`).
- S3.2's card seal rejects a card whose stored turn text changed after issuance, which is stricter than the S3.1 veto.
- Every other change only added tests.

**Browser** (WC; `apps/web/e2e/s33-recovery-approval.spec.ts` plus `apps/web/e2e/support/s33-scripted-provider.mjs`; evidence in `/tmp/renoda-s3-3/browser/`):
- **Setup:** a real login, editor, chat SSE, API chat loop, card issuance, `/ai/propose`, save, accept and undo. Only the provider is a local scripted Anthropic-compatible server on 127.0.0.1. Any unscripted request returns 500.
- **Isolation:** an isolated stack (API 3041, web 5214, provider 8911, DB `keyif_ai_rules` as in S2.4) with a disposable fixture user and design.
- **Flags:** `AI_TOOL_RECOVERY=on`, `AI_SEMANTIC_CORRECTION=off`, `AI_PLAN_REPLAN=off`.
- **Result:** 1/1 test, **17/17 checks PASS**, 41 s.

| Check | Evidence |
|---|---|
| Initial tool error | The round-2 provider request carries `tool_result` with `is_error` and `ACTIONS_EXCLUSIVE`. The recorded C04 shape could not be used, because the normaliser fixes it with no retry. |
| Bounded correction | Exactly one retry: turn 1 = 3 messages + 3 count_tokens. |
| Corrected server-issued card | Stored row `01a247a7-…` names its parent attempt; 2 actions. |
| Real propose | satisfied, `applicable:false`, `requiresApproval:true`, `corrected:true`. Preview made no save and no accept. |
| Explicit Approve | Version 2. The persisted scene equals the response scene for the 3 moved items (table, TV unit, TV child, each dz −0.3), all others unchanged, editor = saved. |
| Server acceptance receipt | `interaction_events` AI_ACCEPT with `approvedPartial:true`, `savedVersion:2`. |
| Next turn and context | The second turn's provider request contains `interaction.lastApplied` (table and TV unit). The partial card was rejected and the scene kept (version 2, no extra accept). |
| Atomic undo | One undo restored the baseline exactly (JSON-identical) and saved it as version 3. |
| Provider accounting | 12 requests (6 messages + 6 count_tokens), all 200, none unexpected. |

The router classifier made no call, because a design-bound message routes as "standard", so the routing count is covered by unit tests only.

The wording was adapted: "30 cm north" and "30 cm south" would be partial (DIRECTION_MODEL_ATTRIBUTED, the S3.1 conservative rule), so the test uses the same direction twice to reach satisfied+approval.

**This is scripted-provider evidence, not live-model validation.** About five disposable `s33-rec-*@test.local` users remain in `keyif_ai_rules` from reruns; nothing else was written.

## 7. Remaining limitations

1. **Live accuracy unmeasured.** No live-model measurement of first-attempt accuracy, recovery success, friction or false success under S3.3. This is S3.4.
2. **Repair checks.** With `AI_TOOL_RECOVERY` on and `AI_SEMANTIC_CORRECTION` off, a repair is checked for scope (targets, keeps, modes, residuals, revision) but not for destination or reference changes within the authorized targets. The tool veto and the mandatory approval gate are the remaining guards. Run S3.4 arm B with the verifier on.
3. **Fraction lexicon gaps.** "iki ve yarım metre" and hyphenated "half-metre" yield only 0.5 m or nothing, so a correct 2.5 m answer can be refused as MISSING_QUANTITY. A few unlikely word collisions exist, such as "on and a half". Flag on only.
4. **Trace inconsistency.** The replan may set `trace.budgetHit` while the reported outcome stays the base `not_found`.
5. **Budget accounting edges.**
   - With only the S3.2 flag on, the turn ledger is now created before routing, so routing cost slightly reduces the S3.2 verifier budget.
   - A failed or aborted routing call's cost is not added to the ledger.
6. **Provenance gap.** `normalized` provenance is in the tool output and logs, not on the `Placement` card type.
7. **The editor's AI sheet** (`AiReview`) has no approval UI for satisfied+requiresApproval proposals. It shows them as blocked, which is safe. The chat placement flow has the approval UI.
8. **Approval friction.** Conservative attribution (S3.1) gates every plan with distinct numbers or directions. Correct multi-direction requests always need approval.
9. **S1 intent safety** refuses "leave the rest of the room alone" as `PROHIBITED_BY_USER` (found by WD; S3.4 case S22).
10. **The old S2.4 harness `check` phase** fails with `USER_REQUEST_UNBOUND` since S3.2 (server-issued cards only). It was not repaired; the new phases issue cards properly.
11. **Tracked integration limitations, still open:**
    - **Event loop:** the plan executor, now including the replan phases, runs synchronously on the API event loop within the 2.5 s server budget (at most 10 s), not on the solver pool.
    - **Interaction context:** the per-action context stays client-side; the server persists only the aggregate operation.
    - **Allowance policy:** shadow, executor and replan refusals consume the allowance; HTTP-level refusals do not.

## 8. Proposed S3.4 evaluation (prepared, not run)

**Files:**
- `apps/api/test/live/renoda-s34-cases.ts`: 30 requests, sha256 `3e443410993f168fdbcf2896414e1c18d805da08a451518f7280282891745c6c`.
  - 27 held-out cases (14 EN / 13 TR, new wording checked against every S2.4/S3.2 brief): control 5, dependent 2, exchange 2, move+unsupported 2, fractional 2, partial-impossible 1, infeasible 2, ambiguous 3, keep-trap 3, crowded 3, unsupported 2.
  - 3 anchors replaying the S3.2 recorded failures, excluded from the headline.
- `renoda-s34-score.ts`.
- New phases `s34-check` (offline) and `s34` (paid) in `renoda-plan-semantics.live.ts`, plus an optional `caps` parameter in `s32-ledger.ts`.
- Plan: `docs/evals-plans/S3_4_EVALUATION_PLAN.md`.

**Arms:**
- **A:** flags off, one planner request.
- **B:** replays A's recorded first attempt with the recovery flags on, so A vs B isolates recovery on matched first attempts.
- **C (optional):** a fresh flag-on sample.

**Metrics**, reported separately:
- first-attempt accuracy;
- recovery success;
- full completion, plus `full-approval` for exact results gated by the approval rule;
- partial completion;
- false success;
- unnecessary clarification;
- unauthorized movement;
- latency p50/p90;
- cost;
- request count.

**Offline check.** `s34-check` passed 12/12 (`/tmp/renoda-s3-3/wd-s34-check.log`):
- the schema is valid and every baseline is safe;
- every ideal answer scores correct through the real resolver, service and executor with recovery off and on; wrong answers score wrong;
- the anchors fail in A and are fixed in B with 0 correction calls;
- the ledger refuses before any network call.

**Proposed budget.**
- A+B: 200 HTTP / USD 2.00 hard cap. Expected 162 HTTP / USD 1.22; worst case at max_tokens 234 / 5.75. The ledger reserves cost before each dispatch, so the cap holds.
- Arm C: 200 HTTP / USD 1.80, separate authorization.
- Per case: 12 HTTP / USD 0.20.
- The paid phase refuses to start unless `S34_CASES_SHA256` matches and an owner token is set.

**Caveat.** The harness mirrors the chat loop without the routing classifier, so routing requests are not measured there.

**Owner authorization needed:** budget, running the flags in a dev process, the success criteria (plan §8), and a separate go for arm C.

## 9. Independent review and Opus fixes

**Seams and adjudications by Opus:**
- the env flags;
- the frozen fixture of the first attempts;
- the web approval of satisfied+requiresApproval (`useChatPlacement`, `ai.store`, plus a test);
- the s24 probe adjudication (§6).

**Independent review: no high-severity issue.** Verified clean:
- normalisation invents nothing;
- there is a single shared retry;
- the replan uses the same budget and only eligible outcomes;
- the incumbent is replaced only by a strictly better result;
- `boundProposal` uses the server-issued card, so a client cannot strip the parent;
- accept needs approval for gated results;
- flag-off paths are unchanged.

Fixed:
- **(1) MEDIUM:** a multi-item first descriptor recorded no mode, so a split repair could weaken one item to maintain or achieve. Every resolved item now records its mode, and a conflict is unmatchable (regression in `recovery-turn.spec`).
- **(3) LOW/MEDIUM:** `MISSING_DESTINATION` and `MISSING_REFERENCE` were retried with a model-filled value. They now go to clarification.
- **(4) LOW:** the widened candidate cap was 192, above the validated maximum of 96. It is now 96, and the replan tests still pass.

Documented, not fixed (§7):
- (2) no destination or reference lock without the verifier;
- (5) fraction gaps;
- (6) routing ledger edges;
- the budgetHit trace;
- the AiReview approval UI;
- the POST_* category nit;
- `normalized` provenance not on the card.

## Git checkpoint

- Base: `d5d7f9e23` (S3.2 report) on top of the verified checkpoint `e2ec7b244`. S3.3 is one local commit on `feat/ai-design-rules` (see `git log -1`). Nothing is pushed.
- The commit contains: the API and web source and tests above, the s33 bench specs and fixtures, the browser spec and scripted provider, the S3.4 cases, scorer and harness phases, `docs/evals-plans/S3_4_EVALUATION_PLAN.md`, `RENODA_S3_3_PROGRESS.md` and this report.
- Left untracked on purpose:
  - `RENODA_S2_2_VERIFICATION_REPORT.md` (the owner's file);
  - `apps/mobile/modules/capabilities/android/.gradle/`.
- Unchanged frozen files:
  - `renoda-plan-cases.ts` (sha `a0fe3654…`);
  - `renoda-s32-cases.ts`;
  - `docs/evals/**`;
  - `s33-recorded-first-attempts.json` (sha `a9fa0e63…`), unchanged since it was created.

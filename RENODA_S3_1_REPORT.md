# Renoda S3.1: Intent integrity and verification foundation

Date: 2026-12-05. Branch `feat/ai-design-rules`. Base checkpoint: `8bc71e0cf` (the S2.4 report). The checkpoint for this work is the local commit that adds this report; see the Git section.

**How the work was split.**
- Opus orchestrated: froze the interfaces, wired the seams, applied the fixes from the independent review, and wrote this report.
- Sonnet worker WA: the intent contract (items 1, 2, 3 and 6, plus refusing composition members up front).
- Sonnet worker WB: approval and integration integrity (item 4, the post-check side of item 5, and the user-request binding).
- An independent Sonnet code reviewer checked the combined diff and found no high-severity issue. The review fixes are listed in §8.

**Constraints observed.**
- No paid provider call: `ANTHROPIC_API_KEY` was blank on every run, and no `*.live.ts` file was run.
- Not done: production activation, push, S3.2 work, or a full-suite run.
- Frozen baselines are unchanged:
  - `apps/api/test/live/renoda-plan-cases.ts` still has sha256 `a0fe3654…c5be064`.
  - Nothing under `docs/evals/` was modified.

## Verdict: GO for S3.2

Every confirmed medium-severity defect from S2.4 is now either fixed at the contract level or fails closed. Each has a permanent regression. The plan path now exposes a structured failure list (§5) that a bounded correction loop can consume.

S3.2 must start by measuring live model behaviour against the corrected contract, because none of the following has been seen live yet:
- the prompt changes;
- the `deferred` and exchange vocabulary;
- the conservative attribution rule.

The limitations in §6 must stay visible. Above all, the card itself is still carried by the client: only the user's text is bound to the server.

## 1. Fixes and the architecture they reuse

### 1.1 Complete user-intent coverage (C14)

**What changed:**
- **Tool vocabulary.** Two lists of residual requirements:
  - `unsupported[]`: what the card cannot express.
  - `deferred[]` (new): what the model will handle with another tool or in a later turn, for example painting a wall.
  - Both now travel on the plan card (`PlanProposalSchema.deferred`; the web `planProposalSchema` and `planWire` were updated by Opus, see §8).
- **One action is now allowed** when it carries a residual, uses mode `achieve` or `maintain`, or is an exchange.
  - A lone plain move with no residual stays on the S1 path. The tool returns the error `SINGLE_ACTION_USE_MOVE_TARGETS` with a hint, so the S1 behaviour is unchanged.
  - A residual with no action is still `UNSUPPORTED_NEEDS_ACTIONS`.
- **Residuals never enter the executable ActionPlan.**
  - `buildServerPlan` returns `built.residual` (status `unsupported` or `deferred`).
  - `cappedExecution` caps any satisfied or partial run at `partial`, with `applicable: false` and `requiresApproval: true`. This is the existing partial-approval experience.
  - A plan made only of residuals is still refused as `unsupported`.
  - Before this change, one unsupported entry refused the whole plan (`refusedPlanOutcome`).
- **Reporting.**
  - `PlanReport.residual[]` lists each residual with its status; a residual is never satisfied.
  - `failures[]` carries `RESIDUAL_UNSUPPORTED` or `RESIDUAL_DEFERRED`.
  - The web plan card shows them as "text (unsupported|deferred)".
- **Prompt.**
  - Flag on: one added line after the one-card rule says every part the card leaves out must be named in `unsupported` or `deferred`.
  - `PLAN_HINT` now describes `deferred`, exchange and numbers.
  - Flag off: the prompt and the tool schema are byte-identical to before (asserted in `s31-intent`).
- **The user request is bound to the server-side chat turn.**
  - `chat.service` keeps the id of the stored user message and passes `source: {conversationId, messageId}` to the tool, which copies it into `planProposal.source`.
  - `proposePlan` (through `boundProposal`) looks the message up: role `user`, a conversation owned by the caller, not deleted.
  - The authoritative text is the stored text with exactly one trailing photo-marker line removed (`user-turn.ts`). The same helper produces the text the tool receives.
  - A client text that differs gives 400 `USER_REQUEST_MISMATCH`. A missing or unknown source gives 400 `USER_REQUEST_UNBOUND`. There is no fallback to client text.
  - Every veto and the whole plan build read the stored text.
- **Reused:** the S1 requirement ledger and recovery statuses, the executor's verdicts, the existing partial-approval guard in the editor, and the existing chat message rows (no migration).

### 1.2 Position exchange and trusted prior poses (C04)

**What changed:**
- **A new typed clause** for plans only: `original_pose_of {ref}` in the tool, `{kind:'original_pose_of', referenceId}` in the plan. The S1 `destination` schema and the scene-engine package are unchanged.
- **`prior-pose.ts`** defines `PriorPose {itemId, source:'saved_scene'|'applied_history', designVersion, position, rotation}`, resolved only from the trusted saved scene at the plan's base version.
  - `'applied_history'` is declared for a later "put it back where it was", but nothing produces it yet. That follow-up was not implemented.
- **Lowering.**
  - `buildServerPlan` turns the clause into an engine clause that already existed: a reference-frame `displacement toward` the reference's start, by the exact centre distance, computed on the server.
  - The client never sends a number. The strict schema refuses a client-sent pose or distance.
  - Coordinated and joint search (with both actions `jointWith` each other) therefore includes the exact prior pose. `reverifyLedger` checks it independently against the saved baseline.
  - The report names the predicate `original_pose_of`.
- **Tolerance:** the engine's `DISTANCE_TOLERANCE_M`, 1.5 cm. A pair already within 2 cm of each other is refused as `EXCHANGE_NOOP`.
- **Orientation rule:** each item keeps its own rotation. The executor only translates; the prior rotation is recorded in `PriorPose` for later use.
- **Preserved:** locks, keep rows, inventory and carried (supported) children, through the executor's existing authority machinery (P09 regression).
- **Exchange limits:** the clause must be alone in a `move` action, takes only `ref1`, and carries no number. Violations get the typed errors `EXCHANGE_INVALID` and `EXCHANGE_NOOP`.
- **An impossible swap** returns infeasible (`not_found`) with the saved scene and `search_exhaustion` failures. It never falls back to a legacy card.
- **The quantity veto** does not demand a number for an exchange. A stated number that no action carries now forces approval (review fix, §8).

### 1.3 Action-specific quantity and direction integrity

**What changed:**
- **`planQuantityCheck`** (`semantic-contract.ts`) is a multiset check for plans. It replaces the set check `canonicalQuantityCheck`, which S1 still uses unchanged.
  - A number the user never said is still `CONTRADICTORY`.
  - A stated number that no clause carries is still `MISSING_QUANTITY`.
  - With two or more distinct stated numbers, each may be used at most as often as it was stated.
- **`quantity-attribution.ts`** sets a per-action `attribution {quantity, direction}`:
  - `source_verified` only when the binding cannot be wrong:
    - every value is a stated number;
    - no value is used more often than stated (review fix);
    - and either one distinct quantity is stated, or every quantity-bearing action carries the same value.
  - Directions are verified when there is a single displacement action or all share one direction.
  - Otherwise the attribution is `model_attributed`.
  - No order, proximity or noun heuristics, and no natural-language parser.
- **Any `model_attributed` entry**, or a stated number no action carries, caps the plan at `partial`, with `requiresApproval` and per-action `failures` (`QUANTITY_MODEL_ATTRIBUTED`, `DIRECTION_MODEL_ATTRIBUTED`, `QUANTITY_NOT_CARRIED`). The user sees and approves each distance and direction.
- **The deliberate cost: a correct pairing also needs approval.** "30 cm north, 50 cm south" and "both 30 cm east" now need approval, because the server cannot tell them from a swapped or copied number without reading language.
- **Meaning of `source_verified` for a direction:** it certifies the action binding, not the direction word (see §6).

### 1.4 AI approval integrity (`ai/accept`)

**Web side:**
- Accept is no longer sent when the proposal is applied. `applySelected` stores a pending accept.
- A subscription on the editor store sends it only after the save that contains the applied scene succeeds (`markSaved`), with the editor scene unchanged and not dirty.
- An edit made after the apply, or a save already in flight before it, sends nothing.
- The body is `{requestKey, savedVersion, approvedPartial?}`. `approvedPartial: true` only when the user explicitly approved a partial.

**Server side** (`propose.service.accept`), in this order:
1. Ownership.
2. Receipt lookup and design match.
3. An existing `AI_ACCEPT` event for the receipt returns `{ok:true}` (idempotent, even after the version has moved on).
4. Eligibility:
   - **Plan receipts:** need (satisfied and applicable) or (partial with `requiresApproval`), with no refusal. Shadow, unsafe and refused receipts get `ACCEPT_NOT_ELIGIBLE`. A partial needs `approvedPartial`, otherwise `ACCEPT_NOT_APPROVED`.
   - **S1 receipts:** recovery_needed, unsupported, infeasible, unresolved, and receipts with neither items nor finishes get `ACCEPT_NOT_ELIGIBLE`. An S1 partial needs approval.
5. `design.version === savedVersion`, else `ACCEPT_STALE`.
6. Plan receipts: `sceneDigestOf(withSnappedLayer(saved))` must equal `plan.sceneDigest`, else `ACCEPT_SCENE_MISMATCH`. This is the same normalisation `propose` uses.
7. Counts are derived on the server:
   - `itemCount` = receipt items found in the saved scene exactly as proposed.
   - Finish-only S1 receipts: FINISH slots whose layer field (floor, walls, ceiling) is saved as proposed (Opus fix, §8).
   - Zero of either gives `ACCEPT_NOT_APPLIED`.
   - `totalTry` comes from the receipt. Client counts are accepted for compatibility but never stored.

**Recorded metadata:** receiptId, sceneDigest, savedVersion, baseVersion, approvedPartial, outcome, itemCount, proposedItemCount, totalTry and finish counts.

Ordinary manual saving is untouched.

### 1.5 Composition and editor merge integrity

- **Refused up front:** a composition member (an item with `compositionId`) as an action target or a carried item. The tool returns `COMPOSITION_MEMBER_UNSUPPORTED`, and `buildServerPlan` returns 400 `COMPOSITION_MEMBER_UNSUPPORTED`, so a forged card cannot bypass the tool.
- **Post-check:** after materialisation, any changed item that is a composition member in either scene makes the result unsafe with `EDITOR_MERGE_UNSUPPORTED`. The saved scene is returned, with no `aiItemIds` and nothing applicable.
- **Web:** `unmergeablePlanItemIds` refuses a whole plan apply if any `aiItemId` is missing from the returned scene or is a composition member, so there is never a silent partial merge.
- **Web test:** for a plan, the returned scene, the previewed (merged) scene and the saved scene agree.

### 1.6 Verification foundation

`plan-failures.ts` is a table-driven mapping from existing codes to `FailureCategory`; it adds no new detection. Its inputs are:
- refusal codes;
- recovery reasons;
- the executor's `unmetReason`;
- outcome words;
- per-requirement verdict statuses;
- residuals;
- attribution;
- the HTTP-level integrity codes.

The categories are:

| Category | Covers |
|---|---|
| `missing_requirement` | Dropped or unmet requirements, deferred residuals, a stated number no action carries |
| `wrong_target` | The wrong item was resolved as the target |
| `wrong_reference` | The wrong reference item |
| `quantity_mismatch` | Quantities the server could not bind to one action |
| `direction_mismatch` | Directions the server could not bind to one action |
| `unsupported` | Operations the plan cannot express |
| `contradiction` | Vetoes and breached guards |
| `physical_infeasibility` | Unsafe or blocked layouts |
| `search_exhaustion` | The search ran out (`not_found`, budget exhausted) |
| `integration_conflict` | Client/server contract problems (user-request binding, editor merge, accept) |
| `revision_conflict` | `VERSION_CONFLICT`, `SCENE_STALE`, `PLAN_STALE`, `ACCEPT_STALE` |

Where the failures appear:
- **`PlanReport.failures[]`** (at most 16) on executed and refused plan reports.
  - The service's no-execution branch now uses `refusedPlanReport` (Opus seam).
  - Residual failures are listed first, so they can never be crowded out (review fix).
- **HTTP-level plan refusals** (`VERSION_CONFLICT`, `SCENE_STALE`, build refusals) carry `details.failure` (Opus seam).

## 2. Before and after for each confirmed defect

| S2.4 defect | Before (S2.4 evidence) | After (S3.1 evidence) |
|---|---|---|
| C14: an unsupported operation mixed with a movement is lost | A single-action request used the S1 card and the model deferred the painting without naming it. The harness flagged false success (TR and EN). | The contract can carry it: one action plus `deferred` gives partial, approval required, `residual[{deferred}]`, failure `RESIDUAL_DEFERRED` (constructed TR/EN in `s31-replay` and `s31-intent`). Flag-on prompt rule added. The archived C14 output itself is unchanged (§3). |
| C04: swap not expressible | A legacy card with free-text `extraConstraints` was never verified. | The exchange plan is satisfied, with both items exactly on each other's saved centre and rotations kept (TR/EN). An impossible swap is infeasible with `search_exhaustion`, never a legacy card. Archived C04 replay: the S1 contract marks both free-text rows `unverified`, with verdict `unsupported` whether or not the items actually swap, so it can never read satisfied. |
| Preflight 2a: saved scene not bound to the receipt | Accept ignored scene, version and digest. | `ACCEPT_SCENE_MISMATCH` and `ACCEPT_STALE` (probe flipped to `FIXED (S3.1)`). |
| 2b: accept for shadow, unsafe or refused receipts | Recorded AI_ACCEPT. | `ACCEPT_NOT_ELIGIBLE`, nothing recorded (two probes flipped). |
| 2c: unapproved partial | Recorded. | `ACCEPT_NOT_APPROVED`; recorded with `approvedPartial:true` (flipped). |
| 2f: stale version and client counts | itemCount 200 stored for 2 changed items. | `ACCEPT_STALE`; counts derived on the server, client counts never stored (flipped). |
| 4b: composition member | The server reported a move that the editor merge skipped. | Refused up front (tool and build) plus an `EDITOR_MERGE_UNSUPPORTED` post-check; the web refuses an unmergeable apply (web probe flipped). |
| 6: quantity and direction swap | Swapped numbers or directions ran as satisfied. | `partial`, `requiresApproval`, `model_attributed` with per-action failures (two probes flipped). |
| 5 (LOW): userRequest taken from the client | Removing a prohibition from the client text disabled the veto. | Bound to the stored chat turn; a mismatch is 400 `USER_REQUEST_MISMATCH` (flipped). |

The flipped probes keep their original setup and are renamed `FIXED (S3.1): …`; none was deleted:
- `s24-preflight.spec.ts`: 2a, 2b ×2, 2c, 2f, 5, 6 ×2.
- `s24-preflight.test.tsx`: 4b.

Left as is: the item-3 LOW (a replay is answered before the version check; the editor refuses the stale result) and the depth-3 `forgedPlanField` scan.

## 3. Archived replay versus new model behaviour

`apps/api/test/placement-bench/renoda-bench/s31-replay.spec.ts` reads `docs/evals/live-plan-2026-12-05/runs-full.jsonl` without modifying it. It runs the archived `rawInput`s through the real `ChatDesignTools` tool and the server path, with the flag on and no provider. Results are in `/tmp/renoda-s3-1/wa-replay-results.json`.

**Archived model outputs (replayed exactly):**
- **C04 TR:**
  - The tool still issues a legacy card (`moveItemIds [table-1, chair-1]`, two free-text `extraConstraints`, no `planProposal`).
  - The S1 contract (`authoritativeIntentOf`) classifies both rows as `user_extra`, and they stay `unverified`. The verdict is `unsupported` both before and after an actual swap.
  - The replay stops at that deterministic boundary; no LLM stage was run.
  - So the archived response cannot produce a false "satisfied", but it also does not perform a swap.
- **C14 TR/EN:**
  - Legacy card: north 0.3 m, contract verdict `satisfied`.
  - The painting is absent from every structured field, and the server cannot recover it without parsing language, which was deliberately not done.
  - **Unchanged at tool level.** The archived replies ("one card per turn, so I'll do the move first") show the model behaviour that the new prompt line targets.

**Constructed inputs** (hand-written in the corrected shape, not model output):
- C14 TR/EN: one action plus `deferred` painting gives partial and approval. The table moves 0.29 m north, within the 1.5 cm tolerance.
- C04: the exchange is satisfied, with the table at (4.4, 3.5) and the chair at (2.0, 3.5), each at the other's old position.
- An impossible swap is infeasible.

**Live behaviour of the model under the new contract has not been measured.** No paid call was authorised. Whether the live model now uses `deferred` or `unsupported` and `original_pose_of` is the first measurement S3.2 must make.

## 4. Permanent regression evidence

All runs had `ANTHROPIC_API_KEY` blank. The final runs after every fix:

| Suite | Result | Log |
|---|---|---|
| API `src/ai/propose` + `src/ai/chat` | 81 files, 1766/1766 | `/tmp/renoda-s3-1/opus-api-units3.log` |
| Bench `test/placement-bench/renoda-bench` | 17 files, 521/521 | `/tmp/renoda-s3-1/opus-bench3.log` |
| Web `src/editor/ai`, `s24-preflight`, `src/editor/sheets`, `src/assistant` | 72 files, 1115/1115 | `/tmp/renoda-s3-1/opus-web2.log` |
| tsc api / web | clean | `/tmp/renoda-s3-1/opus-api-tsc2.log`, `opus-web-tsc2.log` |

The bench runs include:
- s23-integration: 29.
- s24-preflight: 26.
- s31-intent: 21.
- s31-replay: 5.
- s31-integrity: 18.
- the plan, prerequisite and remediation benches.

The S1 and S2 core suites stayed green: plan-executor, action-plan, pipeline, targeted-move, semantic-contract and design-tools, plus the editor partial and undo tests.

**Known flake:** `solver-runner.spec.ts`, "PooledLayoutRunner shares the solve queue…".
- It failed in two of the three combined runs and passed in the final one.
- It passes 7/7 when run alone, twice.
- The solver files are untouched; this is the timing flake already noted in S2.3.

**New regression files:**
- `quantity-attribution.spec.ts`: TR/EN; multiple quantities; cm and m; distinct directions; repeated numbers; ambiguous attribution; numbers not stated; "stated once, used twice"; stated number not carried.
- `prior-pose.spec.ts`.
- `plan-failures.spec.ts`: every category reachable; every recovery reason mapped; HTTP codes; residuals prioritised.
- `s31-intent.spec.ts`.
- `s31-integrity.spec.ts`:
  - accept: shadow, unsafe, refused, unapproved, stale, scene mismatch, tampered counts, S1 counts, finish-only, idempotent replay, another user or design;
  - user-request binding: mismatch, unbound, foreign, deleted, photo marker;
  - the composition post-check.
- `s31-replay.spec.ts`.
- Web: `ai.store.test.ts` (accept only after the save; nothing after an edit; in-flight save; `approvedPartial`; returned = previewed = saved; composition refusal), `ai.api.test.ts` (`source`, `deferred` and exchange carried by `planWire`; additive report fields).

**Pre-existing assertions that changed, each minimal and caused by an intended contract change:**
- **Plans with two distinct numbers or directions are now partial with approval:**
  - `plan-proposal.spec` two-action TR/EN;
  - s23 P07 (swap east/west 2.4 m) and P09 (east 0.8, north 0.5);
  - s24 item-6 control;
  - `propose.service.spec` fixtures, moved to a single 0.5 m.
- **"Both 30 cm" (one number stated once, carried by two actions) is model-attributed**, a review fix: one `quantity-attribution.spec` case and the `plan-proposal.spec` residual failures list.
- **Unsupported text becomes a residual partial instead of a whole-plan refusal:**
  - `plan-proposal.spec`;
  - s23 "unsupported text travels on the card";
  - `propose.service.spec` "unsupported text".
- **Accept no longer stores client counts:**
  - the `propose.service.spec` accept block was rewritten;
  - `propose.controller.spec` passes `{savedVersion, approvedPartial}`;
  - `ai.store.test` accept tests;
  - `AiSheet.test` "Uygula … accept" now asserts accept only after `markSaved`, with `savedVersion` and no `applied` (Opus).
- **Mock and fixture plumbing only:**
  - `chat.service.spec` turn assertions include `source`;
  - the s23 and s24 prisma mocks and `dtoOf` provide the stored chat row.

## 5. Structured failure representation for S3.2

Each entry is `{category, code, actionId?, requirementId?, detail?}`. It appears in:
- `PlanReport.failures[]` (executed and refused plans);
- `details.failure` on HTTP plan refusals;
- the accept codes, which map to `integration_conflict` or `revision_conflict`.

It also comes with:
- per-action `attribution`;
- per-requirement verdict rows (`status`: satisfied, unmet, unsupported, unverified…);
- `residual[]`.

So a corrector can see what failed, for which action, and whether the cause is the model's interpretation (missing requirement, wrong target or reference, mismatched quantity or direction, contradiction) or the world (physical infeasibility, search exhaustion, integration or revision conflicts).

## 6. Remaining semantic and integration limitations

1. **The card is still carried by the client.** Only `userRequest` is bound to the stored turn.
   - The client (the design's owner) can still remove `unsupported` or `deferred` entries, or edit actions, before proposing. `approvedPartial` is a client boolean.
   - This is the owner acting on their own design, not a privilege escalation. But "never dropped" holds only for an untampered card.
   - Fix direction: persist a digest of the emitted card on the assistant message and compare it in `boundProposal`.
2. **The direction word is not verified.** `source_verified` for a direction means only that the action binding cannot be wrong. Whether "left" became `north` is the model's reading and is not compared with the user's words.
3. **The model can still omit a residual.** The archived C14 response shows a model that omits the painting entirely. The server cannot detect this without reading language (a forbidden parser). Mitigations are the prompt rule and the S3.2 verification loop; it remains unmeasured.
4. **Conservative attribution costs friction.** Correct multi-number or shared-number requests now need explicit approval. Live UX impact is unmeasured.
5. **Accept telemetry:**
   - Plan accepts need an exact digest match. If the save path ever normalises a moved item differently (for example kitchen runs), accept fails closed with `ACCEPT_SCENE_MISMATCH` and the telemetry is lost.
   - An S1 receipt whose items were all swapped by the user is `ACCEPT_NOT_APPLIED`. It used to be recorded.
   - Old web bundles that send no `savedVersion` get `ACCEPT_STALE` (swallowed by the web).
   - One pending accept slot: a second apply before a save, or closing the tab before saving, loses the first accept.
   - Finish-only verification compares layer fields with the proposal; it cannot prove that the field differed from the base scene.
6. **A user text that itself ends with the photo-marker line** fails closed with `USER_REQUEST_MISMATCH`.
7. **"Put it back where it was"** has only the representation (`PriorPose`, source `applied_history`); there is no producer and no follow-up planning. Swapped items keep their own rotation; a swap that should also exchange facing is not expressible.
8. **Tracked integration limitations, carried over from S2.3 and S2.4 and still open:**
   - **Event loop:** the plan executor still runs synchronously on the API event loop (2.5 s server budget, at most 10 s), not on the solver pool.
   - **Per-action context:** it is still kept only on the client; the server persists only the aggregate operation.
   - **Allowance policy:** shadow and executor refusals still consume the proposal allowance; HTTP-level plan refusals, including the new `USER_REQUEST_*` and `COMPOSITION_MEMBER_UNSUPPORTED`, do not.
9. **Carried over from S2.4:** T3 (follow-up turn) and the persistence checks after T1's apply were not re-run in a browser, because no paid calls were made in this milestone. The new accept timing is covered by unit and component tests only, not by an end-to-end browser run.

## 7. Proposed bounded correction strategy for S3.2

1. **Inputs:** only the structured result of one proposal: `failures[]`, per-action attribution, requirement rows and `residual[]`, plus the stored user turn. Never the full scene diff in free text.
2. **Correctable categories:** `missing_requirement` (a model omission, not a residual the user must approve), `wrong_target`, `wrong_reference`, `quantity_mismatch`, `direction_mismatch` and `contradiction`. These go back to the model as one tool error listing failure codes and action ids.
   - Not correctable: `physical_infeasibility`, `search_exhaustion`, `unsupported`, and `integration_conflict` or `revision_conflict`. These go to the user as an explanation or a question, never to a retry.
3. **Bound:** at most one correction retry per user turn, inside the existing `TOOL_ROUNDS`. The retry is a new card, verified by the same server path, with a per-turn request and cost cap recorded in the existing ledger. A second failure goes to the user with the failure list.
4. **Never automatic:**
   - Approval stays with the user: a corrected `model_attributed` plan still needs approval.
   - A correction never removes a residual. Server-side card binding (limitation 1) should land before or with S3.2, so the retry cannot drop residuals either.
5. **Measurement first:** a small budgeted live run before enabling retries. It re-runs the frozen C04, C14 and C05-style cases plus new held-out cases, separating "first answer" from "after correction".

## 8. Review and Opus fixes

- **Seams wired by Opus:**
  - `refusedPlanReport` in the no-execution branch;
  - `details.failure` on HTTP plan refusals;
  - the accept codes in the failure table aligned with the real codes (`ACCEPT_STALE`, `ACCEPT_NOT_ELIGIBLE`, `ACCEPT_NOT_APPROVED`, `ACCEPT_NOT_APPLIED`);
  - **web `planProposalSchema` and `planWire` now carry `deferred`.** Before this fix a deferred card would have failed the strict schema or lost its residual on the way back to the server.
- **Independent review: no high-severity findings.** Fixed after the review:
  - (3) a stated number used more often than stated is now `model_attributed`;
  - (4) a stated number that an exchange-only plan does not carry now forces approval (`QUANTITY_NOT_CARRIED`);
  - (5) finish-only S1 accept is verified on the saved scene instead of being recorded unverified;
  - (7) a replay is answered before the turn binding, so a retry after the chat is deleted still gets its receipt;
  - (10) residual failures come first.
- **Documented, not fixed:** (1) card binding, (2) the direction word, (6) digest and telemetry edges, (8) the photo marker, (9) the single pending-accept slot. All are in §6.

## Git checkpoint and working-tree status

- Base: `8bc71e0cf`. S3.1 is one local commit on `feat/ai-design-rules` (see `git log -1`). Nothing is pushed.
- The commit contains: the API and web changes listed above, the new modules and specs, `RENODA_S3_1_PROGRESS.md` and this report.
- Left untracked on purpose:
  - `RENODA_S2_2_VERIFICATION_REPORT.md` (the owner's file);
  - `apps/mobile/modules/capabilities/android/.gradle/`.
- Unchanged:
  - the frozen `docs/evals/live-semantic-*` and `docs/evals/live-plan-2026-12-05/`;
  - `apps/api/test/live/renoda-plan-cases.ts`.

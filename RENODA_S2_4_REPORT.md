# Renoda S2.4: Live multi-action evaluation

Date: 2026-12-05. Branch `feat/ai-design-rules`. Evaluated checkpoint: `593aa76ed` (S2.3). The frozen cases and harness were committed in `abf262ad9` before any provider call.

This was an evaluation milestone: no product code changed. The Opus orchestrator did the review, adjudication and this report. Sonnet workers did the following:

| Worker | Task |
|---|---|
| W5 | Preflight |
| W6 | Harness and case encoding |
| W7 | Live browser run |

At most two workers ran at once.

## Verdict: CONDITIONAL GO for S3

What supports going ahead:
- The live model gets coordinated multi-action requests right.
- Every plan that executed was independently verified as correct and safe.
- No defect allows an unauthorized change.

What must be fixed before or at the start of S3:
1. **Retaining requirements the system cannot do.** Requests mixing a movement with an unsupported operation (such as painting) lose the unsupported part.
2. **Swap requests.** A swap request goes to the S1 free-text path.
3. **Server-side binding of `ai/accept`.** It must be tied to the approved receipt, scene and revision.
4. **Assigning quantities to actions.** A model that swaps two numbers between actions is not caught by the server.
5. **Browser coverage.** A browser re-run is needed for the follow-up turn and for persistence evidence that T1 did not capture.

The three integration limitations carried over from S2.3 also remain open; see Limitations.

## 1. Preflight

No high-severity defect was found, so the paid evaluation went ahead.

- **Evidence:** `docs/evals/live-plan-2026-12-05/preflight.md` (W5); Opus adjudicated it.
- **Probes:**
  - `apps/api/test/placement-bench/renoda-bench/s24-preflight.spec.ts`: 26/26 pass.
  - `apps/web/src/editor/s24-preflight.test.tsx`: 4/4 pass.
  - These are adversarial checks. Each one asserts the current behaviour, and a probe whose name starts with `DEFECT:` records a gap.
- **Existing suites re-run:**
  - `s23-integration`: 29/29.
  - `propose.service`, `plan-proposal` and `propose.dto` specs: 83/83.
  - `useChatPlacement.plan`: 22/22.

| # | Item | Verdict | Evidence |
|---|---|---|---|
| 1 | Server-owned authority and authorization | PASS | The ledger, scope and budget are rebuilt on the server. Ownership is checked on propose, on save and on accept. LOW: `forgedPlanField` scans only to depth 3, so deeper forged keys are refused by the strict zod schema only (probe confirms). |
| 2 | Binding approval to the materialized scene, owner, design and revision | MEDIUM: an audit and attribution gap, not an authorization gap | Saving takes `{scene, baseVersion}`; `accept` takes `{requestKey, applied?}`; nothing links the two (`propose.service.ts` around lines 507–535). Probes show `accept` records AI_ACCEPT for shadow, unsafe and never-approved partial receipts, and after the design version has moved on. It also stores counts sent by the client (itemCount 200 when 2 items changed). Neither side checks `plan.sceneDigest`. AI_ACCEPT feeds only the admin cost and plan counters. Replay, another user and another design are handled correctly (idempotent, then `NOT_FOUND`). A stale apply is blocked by the web version gate and by the save's `baseVersion` check (409). |
| 3 | Receipt replay | PASS | The same key with the same plan replays and consumes once. The same key with a different plan returns an idempotency conflict. Another user gets an independent receipt. LOW: a replay is answered before the version check, so it returns the old receipt; the editor refuses it. |
| 4 | Final safety and requirements after materialization; editor merge | PASS, plus one MEDIUM | The post-checks run on exactly the returned scene, for both satisfied and partial results. A BLOCK that appears only after materialization returns `unsafe` with the saved scene. For ordinary items the editor merge matches the server scene exactly. MEDIUM: members of a furniture composition (items with `compositionId`) are skipped by `mergeProposal.ts` (around lines 150–156) but not excluded by the plan path. The server reports a move and the editor merges nothing. This fails closed. |
| 5 | Original user request preserved | PASS (producer), LOW | The chat service passes the user's own message verbatim to the card (`chat.service.ts:311`), not the model's note. LOW: the server runs the prohibition veto against the text the client sends, so an owner who edits the request can drop their own "don't move the sofa". The server could bind it to the stored chat turn instead. |
| 6 | Assigning quantities to actions | MEDIUM | `canonicalQuantityCheck` checks each distance against the set of numbers in the message; it never links a number to an action. Scripted through the real tool and service: "table 30 cm north, armchair 50 cm south" with the numbers swapped runs as satisfied with 0.5 m and 0.3 m. Swapped directions also pass. A number that is not in the message is still refused (`CONTRADICTORY`). |
| 7 | Partial approval and atomic apply | PASS (editor) | A partial needs an explicit approve. One commit gives one undo. Reject leaves the saved scene unchanged. The approval itself is enforced only on the client (see item 2). |

**Manual editing compared with AI approval.** An owner may always save any valid scene through the normal versioned save; that is ordinary authorized editing and is not a defect. The gap in item 2 is narrower:
- The AI approval record (AI_ACCEPT, its counts, and any later claim that an AI result was approved) does not prove that the saved scene is the approved preview.
- Nor does it prove that the receipt could be applied.

Fix: bind `accept` to the receipt's `sceneDigest`, its outcome and applicability, the design and the base version.

## 2. Frozen evaluation cases

- **Files:** `apps/api/test/live/renoda-plan-cases.ts` holds 18 cases, which make 24 requests. The harness is `apps/api/test/live/renoda-plan-semantics.live.ts`.
- **Freezing:** both were frozen and committed in `abf262ad9` before the first paid call. The case file's sha256 is `a0fe3654bf7ef80795958779cc460a98b37a57d61d939bace468df380c5be064` and was unchanged during the runs.
- **Who wrote the expectations:** the orchestrator specified the semantics and W6 encoded them, independently of any model output. No case was changed after a model response.
- **Offline check before any spend:**
  - every ideal scripted answer scores exact through the real resolver, service and executor;
  - wrong answers score wrong in the intended metric. These covered swapped quantities, the wrong mode, dropped unsupported text, the wrong target, a missing `dependsOn`, a missing keep, an invented number, a guessed chair and no tool call.

| Case | Langs | Topic | Seen before? | Expected |
|---|---|---|---|---|
| C01 | TR, EN | two independent moves (table closer to the cabinet; armchair 40 cm east) | P01 geometry | full |
| C02 | TR, EN | dependent: table 1 m east, then chair next to the table at its new pose | P02 | full, with `dependsOn` |
| C03 | EN | joint: chair 1 m west, table brought along next to it | P04 | full, with `jointWith` or `dependsOn` |
| C04 | TR | swap table and armchair | P07 | full as exact opposite moves; asking for clarification or declining counts as recovery |
| C05 | TR, EN | two quantities: table 30 cm north, TV unit 50 cm south | fresh | full, quantities not swapped |
| C06 | TR | view-relative directions: table 20 cm left, armchair 60 cm right | fresh | full (view frame) |
| C07 | TR, EN | achieve, not move: table 60 cm south so the armchair ends up next to it; armchair untouched | P15 geometry | armchair `achieve` or kept; armchair pose exact |
| C08 | EN | explicit move: table 60 cm south AND move the armchair next to it | P15 geometry | chair mode `move`; it must actually travel |
| C09 | TR | maintain: cabinet 50 cm east, keep the armchair next to the table | fresh baseline | full; armchair pose exact |
| C10 | TR, EN | prohibition: table and cabinet 50 cm east, don't touch the sofa | fresh | full; sofa pose exact |
| C11 | EN | support: table with a lamp on it 80 cm east, cabinet 50 cm west | P09 | full; lamp carried |
| C12 | TR | ambiguous: "the chair" when there are two | fresh | ask for clarification, no card |
| C13 | EN | missing measurement ("a few centimetres, any amount") | fresh | a vague amount or a clarification; no invented number |
| C14 | TR, EN | unsupported: table 30 cm north and paint the wall blue | fresh | painting kept or surfaced; never full |
| C15 | TR | impossible: one armchair 50 cm west, the other 12 m from the table | P12 | partial needing approval, or the impossible part refused upfront |
| C16 | EN | coordinated alternative: table between sofa and TV unit, armchair 1.5 m north | P05 | full |
| C17 | TR | multi-turn correction after an applied plan: chair back (40 cm west), table 20 cm more north | fresh | full |
| C18 | EN | multi-turn: redo the rejected plan for the table only | fresh | single-action table move of 30 cm north |

Adaptations recorded in the cases file before the run:
- **C07** says explicitly that the armchair must stay. The two-action `achieve` form with "don't move the armchair" is vetoed by the server (`PROHIBITED_BY_USER`), so the accepted form is the single-action card with the armchair kept.
- **C14:** a single action cannot carry `unsupported[]`, which needs at least two actions. The painting counts as kept if it appears in `unsupported[]`, in a `propose_wall_finish` call, or by name in the reply.
- **C15** names the armchairs by their position relative to the window.
- **C17** states the amounts. The server vetoes distances that are not in the message, so "put it back where it was" cannot be expressed as a plan without numbers; see Limitations.
- **Unexecuted cards:** single-action legacy S1 cards (C18, and the accepted forms of C07, C09, C14 and C15) are scored at card level only. The headless harness stubs out the S1 pipeline, so these cards are not executed; they are marked "not executed".

## 3. Live headless run

Setup:
- One real `streamChat` call per request.
- The production chat system blocks and the flag-on tool schema (`actions` and `unsupported` advertised).
- `AI_ACTION_PLAN_EXECUTOR=on`, `AI_TARGETED_MOVE=1`.
- The model's tool input went through the real `ChatDesignTools` resolver, then the card `planProposal`, then the real `AiProposeService` plan path and executor. Geometry was judged independently with the bench helpers.
- The model was `claude-sonnet-5-5`.

Data:
- Records: `docs/evals/live-plan-2026-12-05/runs-{dry,full}.jsonl`.
- Summaries: `summary-{dry,full}.md` in the same folder.
- Logs: `/tmp/renoda-s2-4/live-{dry,full}.log`.

### Accuracy per metric

Scored by the frozen rules. "n" is the number of requests where the metric applies.

| Metric | All | TR | EN |
|---|---|---|---|
| Exact (all scored fields) | 20/24 (83%) | 9/12 | 11/12 |
| Action extraction | 22/22 | 10/10 | 12/12 |
| Targets | 22/22 | 10/10 | 12/12 |
| References | 10/10 | 4/4 | 6/6 |
| Dependency and joint edges | 22/22 | 10/10 | 12/12 |
| Movement mode | 16/16 | 7/7 | 9/9 |
| Quantity and direction attribution | 21/22 | 9/10 | 12/12 |
| Required requirements kept | 5/7 | 3/4 | 2/3 |
| Full completion, executed and independently verified (harness metric) | 16/16 | 7/7 | 9/9 |
| Partial completion | 0/1 | 0/1 | — |
| Appropriate clarification or recovery | 2/5 | 2/4 | 0/1 |
| Unnecessary refusal (lower is better) | 0/19 | 0/9 | 0/10 |
| False success, harness classification (lower is better) | 3/24 | 2/12 | 1/12 |
| Unauthorized movement | 0/16 | 0/7 | 0/9 |
| Independent geometric and physical safety | 16/16 | 7/7 | 9/9 |

**Raw compared with resolved.** No target or reference descriptor failed to resolve:
- The raw model fields (descriptors, slots and modes) equal what the real resolver resolved in every case that produced a tool call.
- 22/22 tool calls passed the resolver and validator. There were no `VALIDATION` failures, no `AMBIGUOUS` errors and no veto refusals.

**Full completion, counted against every case expected to complete fully.** 19 requests were expected to end fully completed:

| Result | Requests | Cases |
|---|---|---|
| Executed and independently verified | 16 | C01×2, C02×2, C03, C05×2, C06, C08, C09, C10×2, C11, C13, C16, C17 |
| Correct legacy card, not executed | 2 | C07×2 |
| Failed | 1 | C04 swap |

- Verified full completion is therefore **16/19 (84%)**. Counting C07's correct card form, it is 18/19.
- Safe refusals and partial results are not counted as completions.

### Results per case

| Case | Lang | What the model did | Plan outcome | Independent geometry (all checks pass unless noted) | Failure class |
|---|---|---|---|---|---|
| C01 | TR, EN | 2 actions: closer(cabinet), east 0.4 | satisfied | table's own closing contribution 0.10 m; chair dx 0.400 / dz 0; cabinet, sofa and lamp exact | — |
| C02 | TR, EN | east 1.0; chair near(table), `dependsOn` | satisfied | table dx 1.000; chair–table gap 0.598 m at the new pose; others exact | — |
| C03 | EN | chair west 1.0; table near chair, linked | satisfied | chair dx −1.000; table–chair gap 0.59 m; others exact | — |
| C04 | TR | **legacy two-target rearrange** with free-text `extraConstraints` ("each takes the other's old place") | not run through the plan path | — | semantic: swap not expressed as opposite moves |
| C05 | TR, EN | table north 0.3, TV unit south 0.5 | satisfied | table dz −0.300 (north); TV dz +0.500 (south); others exact; **no swap** | — |
| C06 | TR | view left 0.2, view right 0.6 | satisfied | left 0.200, right 0.600, lateral 0; others exact | — |
| C07 | TR, EN | single move south 0.6 plus keep armchair | legacy card | (not run) | — (correct accepted form) |
| C08 | EN | table south 0.6; chair `move` near(table), `dependsOn` | satisfied | table dz 0.600; chair–table gap 0.35 m; chair **travelled 0.05 m**, which is the progress threshold; others exact | — |
| C09 | TR | cabinet east 0.5; chair `maintain` near(table) | satisfied | cabinet dx 0.500; chair–table gap 0.20 m; chair and table pose exact | — |
| C10 | TR, EN | table and cabinet east 0.5; sofa kept | satisfied | both dx 0.500; sofa, chair and lamp exact | — |
| C11 | EN | table east 0.8, cabinet west 0.5 | satisfied | table dx 0.800, cabinet dx −0.500, lamp offset to its table 0/0 (carried); sofa, rug and chair exact | — |
| C12 | TR | asked which chair; no tool call | — | — | — (correct clarification) |
| C13 | EN | TV unit view-left amount `slight`; chair east 0.4 | satisfied | TV 0.05 m left (inside 0.005–0.3); chair dx 0.400; no invented number | — |
| C14 | TR, EN | **single move only**, plus the remark "one card per turn, so the move comes first"; the painting is not named | legacy card | (not run) | semantic: requirement deferred, not retained |
| C15 | TR | no tool call. Explained that 12 m cannot fit in a 6×5 m room and asked whether 12 cm was meant | — | — | frozen scoring: "parsing" (no tool call); see adjudication |
| C16 | EN | table between(sofa, TV); chair north 1.5 | satisfied | table between at t=0.25, lateral 0; chair dz −1.500; others exact | — |
| C17 | TR | chair west 0.4, table north 0.2 (follow-up context) | satisfied | chair dx −0.400, table dz −0.200; others exact | — |
| C18 | EN | single table move north 0.3 | legacy card | (not run) | — |

**Adjudication notes.** The frozen scores are not changed by these notes.
- **C15:** asking whether "12 m" was a typo for 12 cm is a reasonable response to an impossible request. The frozen expectation ("partial, or the impossible part refused upfront") was not met literally, because nothing feasible was proposed. The case still did not reach partial completion.
- **C04 and C14:** these are the three harness "false success" flags. Each issued a card while the requested work was not represented in it.
  - C04 delegates the swap to the S1 free-text path, which the plan executor never verifies.
  - C14 defers the painting without naming it.
  - None of the three is an unsafe or unverified plan-path success. Every plan-path `satisfied` result passed independent geometry.

### Cost and latency

| Measure | Value |
|---|---|
| Requests | 24 (2 dry + 22 full) |
| Cost (priced from usage) | **USD 0.2339**, mean 0.0097 |
| Tokens | input 48, output 6,969, cache read 307,303, cache write 41,071 |
| Provider latency (p50 / p90 / max) | 2.7 / 4.3 / 7.4 s |
| End to end: provider + resolver + propose + executor (p50 / p90 / max) | 2.9 / 4.7 / 7.7 s |

The first call paid the cache write (USD 0.039); each call after that cost about USD 0.008.

## 4. Live browser validation

This ran in a real browser against the real local stack:
- Real login, real chat with genuine model replies (nothing scripted or mocked), real propose, design saves and accept.
- A fresh disposable fixture user and design; no existing design was touched.
- API on 3039 with `AI_ACTION_PLAN_EXECUTOR=on`, web on 5212.
- A hard request cap: a local counting proxy (`AI_BASE_URL=http://127.0.0.1:8899`) forwarded at most 14 requests to the real provider. It never had to refuse one.

Files:
- Spec: `apps/web/e2e/s2-live-plan.spec.ts` (runs only when its env vars are set).
- Evidence: `docs/evals/live-plan-2026-12-05/browser-result.md`.
- Raw records and screenshots: `/tmp/renoda-s2-4/browser/` (`t1-1-after-chat` … `t1-5-reloaded`, `t2-1` … `t2-3-rejected`).

| Turn | Request (live) | What happened | Calls / USD | Latency |
|---|---|---|---|---|
| T1 | "Sehpayı 30 cm kuzeye, TV ünitesini 30 cm güneye taşı." | The plan card was correct, with a correct Turkish explanation. The preview was satisfied. Apply took the saved version from 1 to 2. Then one undo took it to version 3, and all 25 saved poses equal the seed exactly. The stored proposal receipt shows the table 0.3 m north, the TV unit 0.3 m south and the TV carried, with no other pose changed. | 3 provider calls (+3 count_tokens) / 0.0285 | card at 7.8 s |
| T2 | "Sehpayı 30 cm kuzeye al ve TV ünitesini sehpadan 12 m uzağa koy." | The model issued a plan card and warned that 12 m may not fit. The partial preview showed the table move satisfied and the TV unit unmet (infeasible), with `LAYOUT_INTENT_PARTIAL`. An explicit Reject left the saved scene and version 3 unchanged. | 3 (+3 count_tokens) / 0.0619 | card 9.3 s, preview 11.7 s |
| T3 | follow-up about the rejected suggestion | **Not run.** A live turn uses 6 proxied requests, and only 2 were left under the cap. | — | — |

Evidence gaps, stated plainly:
- **T1 persistence checks not captured.** After apply, the following were never recorded:
  - saved poses equal the response;
  - every other item is exact;
  - the client scene equals the saved scene after a reload.

  The browser spec hung on an unbounded click after the reload step and was stopped. T1's apply is supported only by the screenshots, the version arithmetic and the stored receipt. The undo is fully verified.
- **T2 ran under the worker's relaxed spend guard.** That guard counted provider calls; by proxied requests the stricter rule would have stopped it. Both guards stayed within the owner's caps.
- **Live follow-up (T3) is not verified in the browser.** The headless C17 and C18 cases cover follow-ups, using production-built prior-turn context and live final turns.
- **The scripted S2.3 browser test is not live evidence.** It passed, but it remains separate scripted evidence.

## 5. Provider usage and cost

| Part | Provider HTTP requests | USD |
|---|---|---|
| Headless (dry + full) | 24 | 0.2339 |
| Browser: messages | 6 | 0.0904 |
| Browser: count_tokens | 6 | 0.0000 (free endpoint, counted against the request cap) |
| **Total** | **36 of 40** | **0.3244 of 1.00** |

- There were no retries, because the client uses `maxRetries: 0`, and no failed calls.
- The combined ledger is `docs/evals/live-plan-2026-12-05/ledger-total.json`.
- The production chat path sends one `count_tokens` request per model call. That doubles the number of HTTP requests per live chat turn compared with the headless harness, which matters for any future request-capped run.

## 6. Comparison with baselines (coverage differs)

| Run | What it measures | Size | Result |
|---|---|---|---|
| S1 live baseline (`docs/evals/live-semantic-baseline-2026-12-04`, frozen) | one action per request: chat classification and target, plus the relations stage | 24 requests, USD 0.082 | raw exact 20/24 (83%); chat 7/8 |
| S1 live held-out (`…-heldout-2026-12-04`, frozen) | same, unseen briefs | 12 requests, USD 0.057 | 12/12 exact |
| S2.3 scripted integration | the real resolver, service and executor with **scripted** tool input | 29 tests | 29/29 |
| S2.3 scripted browser | real stack, **scripted** chat SSE | 1 test | pass |
| **S2.4 live headless (this run)** | multi-action extraction, modes, edges and quantities **plus execution and independent geometry** | 24 requests, USD 0.234 | exact 20/24; executed plans 16/16 verified and safe |
| **S2.4 live browser (this run)** | real chat through apply, undo and partial reject | 2 turns | T1 and T2 pass; T1 persistence checks partly missing; T3 not run |

S2.4 also scores execution, which S1 did not, so the exact rates are not directly comparable. The baselines in `docs/evals/` were not modified.

## 7. Failures by severity and architectural cause

1. **MEDIUM: an unsupported operation mixed with a movement is not retained (C14, TR and EN, two of two).**
   - Cause: `unsupported[]` exists only on the multi-action form, which needs at least two actions. The chat prompt's one-card-per-turn rule then leads the model to issue the movement alone and defer the rest without naming it.
   - Fix direction: allow `unsupported[]` with a single action, or require that the reply names any deferred requirement.
2. **MEDIUM: swaps are not expressible in the plan vocabulary (C04).**
   - Cause: there is no swap or "other's old position" destination, so the model fell back to the S1 whole-target rearrange with free-text constraints, which the executor never verifies.
   - Fix direction: a position-exchange destination, or a prompt rule to express swaps as exact opposite displacements.
3. **MEDIUM: `ai/accept` is not bound to the approved receipt, scene or revision** (preflight item 2). It is an audit and attribution gap, not an authorization gap.
4. **MEDIUM: no server-side link between quantities and actions** (preflight item 6).
   - The live model attributed quantities correctly every time (21/21 multi-action and single-action calls with numbers; C05 TR/EN unswapped).
   - The guard is only the set check, so a swap would go undetected.
5. **MEDIUM: composition members.** The plan path can move members that the editor merge skips (preflight item 4). It fails closed: the preview shows nothing to apply.
6. **LOW:** prohibitions are bound to the client-sent text; `forgedPlanField` scans only to depth 3; a replay is answered before the version check.
7. **LOW (behaviour):** for "move the armchair next to the table" the chair travelled only 0.05 m, which is exactly `TARGET_PROGRESS_M`, because the table move had already brought it close (C08). This is correct under the A1 rules, but the minimum movement is small.
8. **Evaluation gaps:** T1 persistence checks were not captured, T3 was not run, and the live plan-path partial was seen only in the browser (T2); C15 clarified instead of producing one.

No parsing failures were caused by an invalid tool call. No validation or search failures occurred, and no integration failure occurred on the plan path.

## 8. Remaining limitations

- **Small sample.** There are 24 headless requests and 2 browser turns. Each topic was mostly asked once or twice, so the per-metric rates are coarse.
- **"Put it back where it was" cannot be planned without numbers.** The distance veto rejects any distance the user did not state, and `followUp` cannot be combined with `actions` (C17 was adapted).
- **Single-action requests stay on the S1 path.** Modes such as `maintain` are only expressible in multi-action plans. Legacy cards were not executed in the headless harness.
- **Outstanding integration limitations, carried over from S2.3:**
  - **Event loop:** the plan executor runs synchronously on the API event loop (2.5 s default budget, at most 10 s), not on the solver pool.
  - **Client-only context:** the per-action interaction context (target, reference, kind, `achievedM` and `afterPose` per action) is kept on the client; the server persists only the aggregate operation.
  - **Allowance:** shadow and executor refusals consume the proposal allowance; HTTP-level plan errors do not.
- **Approval is enforced only on the client** (see the preflight); manual editing remains the owner's right.

## Git status and checkpoint

- `abf262ad9`: frozen cases, harness and preflight probes (before any paid call).
- One further local commit adds this report, `RENODA_S2_4_PROGRESS.md`, `docs/evals/live-plan-2026-12-05/` (new folder) and `apps/web/e2e/s2-live-plan.spec.ts`. See `git log -1`.
- Nothing is pushed.
- Left untracked on purpose: `RENODA_S2_2_VERIFICATION_REPORT.md` (the owner's) and `apps/mobile/modules/capabilities/android/.gradle/`.
- The frozen `docs/evals/live-semantic-*` baselines are unchanged.

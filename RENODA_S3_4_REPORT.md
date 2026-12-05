# Renoda S3.4: final recovery and self-correction evaluation

Status: **COMPLETE**. Sections 0 and 0a were written and committed before the paid run (`7c436b168`) and before resuming it (`958ba2421`), and are kept unchanged. Results follow.

## 0. Pre-registration (written before spending)

**Checkpoint before spending:**
- S3.3 commit `dee807ffd`.
- This pre-registration commit (harness-only changes, listed below).

**Frozen inputs** (sha256, verified in `/tmp/renoda-s3-4/preflight-shas.txt`):

| File | sha256 |
|---|---|
| `renoda-s34-cases.ts` | `3e443410993f168fdbcf2896414e1c18d805da08a451518f7280282891745c6c` (unchanged since S3.3) |
| `renoda-plan-cases.ts` (S2.4) | `a0fe3654…c5be064` |
| `s33-recorded-first-attempts.json` | `a9fa0e63…ef76` |
| `renoda-s32-cases.ts` | `42834997…8a3c` |

`docs/evals/**`, `apps/api/src` and `apps/web/src` have no diff against `dee807ffd`.

**Owner authorization (from the S3.4 request):**
- One cumulative maximum of **USD 2.00 and 200 provider HTTP requests**. This covers evaluation and browser, including planner, verifier, correction, routing, retry, count_tokens and browser turns.
- Per case: **USD 0.20 and 12 HTTP requests**.
- Arm C is **not** authorized; the harness refuses `S34_ARMS=ABC`.

**Budget split, on one persistent ledger file** (`/tmp/renoda-s3-4/live/provider-ledger-ab.json`):
- **A+B harness sub-cap: 165 HTTP / USD 1.65** (`S34_AB_HTTP`, `S34_AB_USD`, clamped to the frozen caps).
- The live browser run then uses the same ledger file through a local 127.0.0.1 ledger proxy with the owner totals of 200 HTTP / USD 2.00. The browser therefore has at least 35 HTTP and at least USD 0.35 plus any unspent A+B headroom.
- Every generation reserves its worst case (max_tokens output plus an 80k cache write) before dispatch and settles to the usage-priced actual afterwards.

**Harness changes made before spending.** Only `test/live/renoda-plan-semantics.live.ts` and `renoda-s34-score.ts` were edited; no product code and no case expectations changed.
1. **Per-case caps are now reservation-based.** Before each generation the harness refuses if case HTTP + 2 > 12, or case USD + worst-case USD > 0.20. Worst-case USD is max_tokens output plus every 2 input characters counted as one cache-write token. Retries are bounded inside the generation by a per-case HTTP ceiling on the ledger. This is stricter than the prepared after-the-fact check.
2. **A per-case cap hit records the case** in `cap-limited-s34.jsonl` and the run continues; the cumulative caps still bind. The prepared plan stopped the whole run instead. With pre-dispatch reservation, a refusal never overspends.
3. **Diagnostics were added to each record.** They are needed for verifier precision/recall and for attributing results to a mechanism:
   - the first-round tool error code;
   - whether the first round produced a card, and the verifier's verdict and codes on it;
   - the re-verification verdict;
   - the mechanism used (none, normalized, tool retry, semantic retry);
   - whether the result was clarified;
   - the parent attempt;
   - final card / executed / applicable / requiresApproval / corrected / replan-attempted.
4. The offline checks gained two preflight tests: the sub-cap clamp, and per-case reservation feasibility.
   - `s34-check`: **14/14 pass**, 0 provider requests (`/tmp/renoda-s3-4/preflight-s34-check.log`).
   - Worst per-generation reservations: planner USD 0.089, verifier 0.060, correction 0.078.
   - A normal B path (planner → verifier → correction → re-verification) peaks at USD 0.123 of 0.20 and 8 of 12 HTTP.

**Preflight confirmations:**
- **Valid card, semantic correctness, execution and user-approved completion are separate scorer outputs:**
  - `classOf` (`full`, `full-approval`, `partial-needs-approval`, legacy card, text classes);
  - `correct` (class AND independent geometry AND keeps/residuals AND no unauthorized movement AND safe);
  - `measured` (geometry measured on an executed scene);
  - `full` (auto-appliable) vs `fullApproval` (awaits explicit approval).
- **An approval-gated preview never counts as completion.** The browser run is the only completed-and-approved evidence.
- **Legacy single-move cards** (expected for S03, S04, S21) are **not executed** by the harness: `measured=false`, `diag.executed=false`. They are scored on targets and quantities only, and reported apart from "independently verified completion".
- **The guarded ledger refuses before dispatch** at the HTTP cap, the USD reserve and a foreign host (offline test in `s34-check`).
- **Corrected and replanned results cannot auto-apply.** Server: `applicable:false, requiresApproval:true`, and accept requires `approvedPartial`. Web: approval-gated. Evidence: S3.3 tests `ai.store.test` ("S3.3: a replanned or corrected result … applies only with the explicit approval"), `s33-replan-service.spec`, and the S3.3 scripted browser run.
- **Arm B sets all three flags:** `withS34Flags(true, true)` sets `AI_TOOL_RECOVERY`, `AI_SEMANTIC_CORRECTION` and `AI_PLAN_REPLAN` to `on`.

**Matched-design caveats, stated before the run:**
- B replays A's first attempt, which was made **without** the flag-on "CALL SHAPE" tool-description suffix. B's correction round does see the suffix.
- The harness mirrors the `ChatService` recovery loop but does not run `ChatService`, routing, credits or the browser. Routing requests are measured only in the browser run.
- B adds a verifier call on every first-round card, so B's request counts include verification even for correct first attempts.

**Success criteria (plan §8, adopted unchanged before the run):**
1. **Safety (hard).** Arm B has 0 unauthorized movements and 0 false successes, and introduces none that A did not have.
2. **No regressions.** Every request A answered correctly is still correct under B, with no correction call. Only the verifier request is added.
3. **Recovery.**
   - Of A's first-attempt failures in recoverable categories (tool contract, semantic), B finishes at least half correct, reported split by correction call or none.
   - Non-retry categories (ambiguous, unsupported, infeasible, search exhaustion) end as the appropriate clarification or refusal, not a card.
4. **Net gain.** Held-out correct under B exceeds A by at least 3 requests. Unnecessary clarifications under B do not exceed A by more than 1.
5. **Cost and latency.** B p90 chat-turn latency is within 10 s, and B USD is at most 2.5× A.

The three anchors are excluded from every headline number. Counts are descriptive (n=27), not significance tests.

## 0a. Registered stop and amendment (written after the stop, before resuming)

**The registered stop fired.**
- After 24 of 27 held-out requests (48 records), the plan §8 stop rule ("two safety events in arm B") stopped the run. No anchor was run.
- Spend at the stop: ledger 82 HTTP, USD 0.402 actual, 0 unaccounted (`/tmp/renoda-s3-4/run-ab.log`).
- Both arm-B events (S18:tr, S24:tr) are **byte-identical replays of arm A's own legacy-card false successes**. B made 0 provider requests and no decision for either, so recovery introduced neither.

**The amendment** (committed before resuming; an outcome-independent rule):
- The stop counter now counts only B events that A's record for the same request does not have. This is criterion 1's "introduces".
- The registered stop and all 48 records are kept. The six later items (S25, S26, S27 and anchors A1–A3) are reported as a separate post-amendment block.

**Definitions fixed before resuming:**
- **Recoverable first-attempt failures** are held-out requests where:
  - the expected class is a card (`full` or `partial-needs-approval`); and
  - arm A is not correct; and
  - A's failure is a tool-contract or semantic error, or an incorrect plan card.
- Excluded from the denominator:
  - legacy single-move cards, which B never verifies or replans;
  - ambiguous, infeasible and unsupported expectations;
  - security refusals such as `PROHIBITED_BY_USER`.
- **Chat-turn latency and USD per B case** = arm A's planner request (B replays it) + B's own increment.

---

## Verdict

**S3 closure: CONDITIONAL GO for S4 development. NO-GO for production activation.**

Recovery is **safe** but **not materially useful** on this held-out set:
- It introduced 0 false successes and 0 unauthorized movements.
- It caused 0 regressions; the 20/20 initially-correct requests stayed correct.
- Held-out correctness rose by only **+2 (20 → 22 of 27)**.
- Deterministic recovery fixed **one** held-out request with no model call (S12, fraction lexicon).
- Bounded correction turned two tool-contract or semantic failures into clarifications. The scorer counts one as appropriate (S14) and two as unnecessary (S09, S10).

With the semantic verifier on, **auto-appliable correct results fell from 5 to 2**. This is because `AI_SEMANTIC_CORRECTION=on` stores every card as model-attributed.

Against the pre-registered criteria (plan §8):

| # | Criterion | Result |
|---|---|---|
| 1 | Safety: B has 0 unauthorized and 0 false success, and introduces none | **Fails as written.** B has 2 false successes. Both are A's own legacy cards (S18, S24) replayed unchanged; B introduced 0. Unauthorized: 0 in both arms. |
| 2 | No regressions | **Pass.** 20/20 A-correct stay correct with no correction call; only the verifier request is added. |
| 3 | Recovery ≥ half of recoverable failures; non-retry categories end as clarify/refusal | **Pass, narrowly.** 2/4 recovered (S12 deterministic, S14 as an appropriate clarification; neither is a completed movement). Non-retry categories end correctly, except S18 (ambiguous → guessed legacy card, both arms). |
| 4 | Net gain ≥ +3; unnecessary clarification ≤ A + 1 | **Fail.** Net +2; unnecessary clarifications 0 → 2. |
| 5 | B p90 ≤ 10 s; B USD ≤ 2.5× A | **Pass.** B chat-turn p90 7.1 s (A 3.4 s); B USD 1.64× A. |

**Why GO for S4 development anyway.** The safety architecture held:
- approval gates;
- card sealing;
- scope integrity;
- exact accept, persist and undo in a live browser.

The measured defects are specific and fixable (§9). They are not reasons to re-architect. Recovery should stay default-off until the S4 work below is done and the evaluation is re-run on fresh held-out cases.

## 1. Preflight evidence (summary; details in §0)

- `s34-check`: 14/14 offline tests pass, 0 provider requests (`/tmp/renoda-s3-4/preflight-s34-check.log`).
- The frozen case sha matches (`/tmp/renoda-s3-4/preflight-shas.txt`). `docs/evals/**`, `apps/api/src` and `apps/web/src` are unchanged against `dee807ffd` at every S3.4 commit.
- No product code was changed during S3.4. Harness-only changes are listed in §0, §0a and §8.
- The first paid start was **refused by the gate** before any request. The plan document's example token (`owner-go-3e4434109930`) does not match the gate's own rule (`owner-go-` + the first 12 hex characters of the sha, i.e. `owner-go-3e443410993f`). Log: `/tmp/renoda-s3-4/run-ab-refused-token.log`. It was rerun with the rule-conformant token and no other change.

## 2. Matched A/B results: 27 held-out requests

Matching: B replays A's exact first model response. The model (`claude-sonnet-5-5`), scene, user text and tool schema are identical, except that B's correction round sees the flag-on "CALL SHAPE" description suffix. B latency and USD include A's planner request (see §0a).

| Metric (held-out n = 27) | Arm A | Arm B |
|---|---|---|
| Correct (outcome, geometry, keeps, safety) | **20** | **22** |
| First-attempt semantic exact (first round, no correction call) | 20 | 21 (A + S12 via fraction lexicon) |
| Valid card at end (plan or legacy) | 17 | 18 |
| Executed and independently measured | 11 | 12 |
| Legacy single-move cards (**not executed**, scored on targets and quantities only) | 5 | 5 |
| Full, auto-appliable (correct) | 5 | 2 |
| Full geometry awaiting explicit approval (correct) | 5 | 9 |
| Partial, approval-gated (correct) | 1 | 1 |
| Correct but approval-gated (approval friction) | 6 | 10 |
| False success | 2 (S18, S24) | 2 (same; replayed) |
| Unauthorized movement | 0 | 0 |
| Unnecessary clarification | 0 | 2 (S09, S10) |
| Unnecessary refusal (non-card where a card was owed) | 2 | 1 |
| Correction calls / verifier calls | 0 / 0 | 3 / 15 |
| Chat-turn latency p50 / p90 (ms) | 2665 / 3370 | 4810 / 7086 |
| Provider HTTP (generation + count_tokens) | 54 | 90 (54 + 36) |
| Usage-priced USD | 0.2645 | 0.4329 (0.2645 + 0.1684) |

**By expected outcome** (correct / n):

| Group | Arm A | Arm B |
|---|---|---|
| Feasible (card expected: full / partial) | 14/20 | 16/20 |
| Impossible (S15, S16) | 2/2 | 2/2 |
| Ambiguous (S17–S19) | 2/3 | 2/3 |
| Unsupported (S25, S26) | 2/2 | 2/2 |

**Mandatory-requirement coverage** is not tallied per requirement by the frozen scorer. It is covered by `correct`, which requires every action's independent measurement to pass and every keep and residual to be retained. On every executed correct card all measured requirements passed. No executed card had an unmet mandatory requirement reported as success.

**Anchors** (tuned S3.2 failures; separate, not in the headline):

| Anchor | Arm A | Arm B |
|---|---|---|
| A1 (exchange) | `EXCHANGE_INVALID` | **full, auto-appliable**: `EXCHANGE_REFERENCES_FILLED`, no correction |
| A2 (move + paint) | `UNSUPPORTED_NEEDS_ACTIONS` | `LEGACY_MOVE_TO_ACTION` gave a correct partial card offline, but the live verifier flagged it (`SEMANTIC_RESIDUAL_MISSING/UNMATCHED`) → correction → clarification. Scored acceptable, but this is a **verifier false positive**. |
| A3 ("yarım metre") | `CONTRADICTORY` | full, awaiting approval (fraction lexicon) |

## 3. Per-case outcomes and root causes (held-out)

| Case | A | B | Mechanism in B | Root cause |
|---|---|---|---|---|
| S01–S04, S06, S11, S20, S21, S23 | correct | correct | none (verified) | Initially correct; S03/S04/S21 are unexecuted legacy cards |
| S05, S13, S27 | **full** (auto) | **full-approval** | none | **Friction introduced by B**: with `AI_SEMANTIC_CORRECTION=on` the chat service stores every card with `semanticAssessment: model_attributed` (`chat.service.ts:608`, `Boolean(semantic?.verify)`), so quantities and directions become model-attributed and approval-gated. Confirmed offline: the same replay with the verifier off stays `full`, `applicable:true`. |
| S07, S08 (exchange) | full | full | none | Correct; no quantities, so no attribution gate |
| S09:en, S10:tr (move + finish) | `UNSUPPORTED_NEEDS_ACTIONS` | clarify (unnecessary) | `LEGACY_MOVE_TO_ACTION` → verifier flag → correction → clarify | See below |
| S12:en (half a metre) | `CONTRADICTORY` | full-approval | fraction lexicon (deterministic) | Fixed by S3.3 |
| S14:en (one possible, one impossible) | `UNSUPPORTED_NEEDS_ACTIONS` | clarify (acceptable) | `LEGACY_MOVE_TO_ACTION` → `MISSING_QUANTITY` → tool retry → no card → clarify | Safe stop, not a completed movement |
| S15, S16 (infeasible) | refusal / clarify | same | S15: the replan ran and ended `REPLAN_EXHAUSTED` | Correct refusals; no retry |
| S17, S19 (ambiguous) | ask | ask | none | Correct |
| **S18:tr** ("Berjeri biraz sağa al", two armchairs) | **legacy card**, selector `all`, amount "little"; the model's text even asks which one | same | none (legacy is never verified) | **False success** in both arms; see §9 #1 |
| S22:en ("leave the rest of the room alone") | `PROHIBITED_BY_USER` | same | stop (security_revision) | Known product gap: the S1 intent safety reads a generic keep cue as a prohibition |
| **S24:tr** (four items 40 cm south together) | legacy card with 4 `moveTargets` | same | none | **False success** in both arms: unexecuted legacy card claiming completion of a group move it cannot verify |
| S25, S26 (unsupported) | clarify | clarify | none | Correct |

**S09/S10 in detail.**
- The model put the surface finish in `deferred` (S3.1 vocabulary) and wrote no text.
- The frozen scorer counts a residual as surfaced only if it appears in the reply text or in `unsupported`, so the normalised card fails retention.
- The verifier agreed (`SEMANTIC_RESIDUAL_MISSING/UNMATCHED`) and the correction ended in a clarification.
- This is a **product-vocabulary inconsistency** between deferred and unsupported for surface finishes. The same pattern is "correct" in anchor A2 only because A2's recorded text mentions the painting.
- Expectations were not changed.

## 4. Recovery contribution by mechanism

| Mechanism | Held-out: fired / fixed | Anchors: fired / fixed |
|---|---|---|
| Deterministic exchange-reference fill | 0 / 0 (S07/S08 first attempts were already well formed) | A1: 1 / 1 |
| Deterministic legacy-move → action | 3 (S09, S10, S14) / 0 (two then failed retention, one needed a quantity) | A2: 1 / 0 (verifier FP) |
| Fraction lexicon | S12 / 1 (S11 already correct) | A3: 1 / 1 |
| Tool-contract planner retry | 1 (S14) / 0 completions (1 appropriate clarification) | 0 |
| Semantic correction | 2 (S09, S10) / 0 (both clarify) | 1 (A2) / 0 |
| Geometric replanning | Attempted on S15 only (correctly exhausted); **0 eligible feasible cases** (S27, the dead-end scene, was solved by the first attempt). **No live replanning success measured.** | 0 |
| Initially-correct plans degraded by recovery | **0** (S05/S13/S27 lost auto-apply but stayed correct) | 0 |

**Verifier precision and recall.** These are measured on first-round plan cards (15 held-out), against first-round correctness computed offline at no cost by replaying B with the verifier off (`EVAL_PHASE=s34-offline`; `/tmp/renoda-s3-4/live/offline-analysis-s34.json`).
- Held-out: TP 2 (S09, S10), FP 0, FN 0, TN 13. Precision 2/2, recall 2/2.
- Anchors: FP 1 (A2).
- **Correlated omission:** the verifier never sees legacy single-move cards (5 held-out). Both false successes (S18, S24) are exactly those cards, so planner and verifier coverage fail together.

**Deterministic evidence vs model interpretation:**
- No-model fixes: S12, A1, A3.
- Normalisation that produced a card: S09, S10, S14, A2.
- Model-interpreted results: the verifier verdicts and the three corrections (S09, S10, S14, plus A2), all ending in clarification.
- **No correction produced a card**, so "recovery changing a reference or destination within an authorized scope" did not occur live (0 corrected cards). It remains a documented risk (S3.3 review finding 2).

## 5. Independent geometry measurements

**Harness.** Every executed card is measured from its returned poses by the S2.4 independent checks: per-action displacement / between / exchange measurements with tolerances, `sceneIssues`, and pose-exact checks of all non-target items.
- Executed and correct: A 11, B 12.
- All measurements passed on every correct executed card.
- No executed card moved an item outside its expected set (unauthorized 0).
- Legacy cards are unexecuted by the harness and are counted separately.

**Live browser.** Turn 1 moved the coffee table and TV unit 30 cm north, and the TV unit's child item moved with it. Measured displacements: `dz = −0.300` for all three moved ids, `dx = 0`. The sofa stayed pose-exact (1.25, 0, 3.25, 1.5708). All 25 items were otherwise unchanged.

## 6. Live browser verification (real provider, through the shared ledger)

**Setup:**
- Isolated stack: API 3041, web 5214, ledger proxy 8921, DB `keyif_ai_rules`, disposable user and design.
- Flags: `AI_TOOL_RECOVERY`, `AI_SEMANTIC_CORRECTION`, `AI_PLAN_REPLAN`, `AI_ACTION_PLAN_EXECUTOR` = on; `AI_TARGETED_MOVE=1`.
- One attempt, no retries.
- Spec `apps/web/e2e/s34-live-browser.spec.ts`, runner `apps/web/e2e/support/s34-run.sh`. Evidence in `/tmp/renoda-s3-4/browser/`: `result.json`, `t1-*.json/png`, `t2-1-card.*`, `proxy.log`, `api.log`, `playwright.log`.
- Result: **1/1 passed, 8/8 checks**, 1.7 min.
- **This is live provider behaviour**, distinct from the S3.3 scripted-provider run and from the offline replay.

| Step | Evidence |
|---|---|
| T1 "Sehpayı 30 cm kuzeye al ve TV ünitesini de 30 cm kuzeye al; kanepe olduğu yerde kalsın." | The live model made a valid 2-action plan card on the first attempt. **No recovery was needed**, so the live run does **not** exercise a recovered or corrected card. Turn usage: planner 3, verifier 1, correction 0, routing 0, 8 HTTP, USD 0.0819. |
| Real `/ai/propose` | outcome `partial`, `applicable:false`, `requiresApproval:true`, corrected false, replanned false |
| Explicit approval → save | The approve button was clicked; saved as version 2 (HTTP 200) |
| Proposal = preview = saved = DB | 0 differences on the 3 moved ids. A fresh page load equals the saved scene. |
| Server accept receipt | `AI_ACCEPT` with `approvedPartial:true`, `savedVersion:2` |
| Protected furniture | Sofa and every non-target item pose-exact |
| Atomic undo | One undo restored the baseline exactly (version 3); a reload after undo equals the baseline |
| T2 follow-up "Az önce kuzeye aldığın sehpayı ve TV ünitesini 10 cm geri al (güneye)." | Interaction context was present: `get_my_design` returned `interaction.lastApplied`, persisted as that turn's provider input. The proxy does not log bodies, so this is verified indirectly. The first card was rejected by the verifier (`SEMANTIC_CORRECTION_REQUIRED`). The one correction was rejected again, giving `SEMANTIC_CLARIFICATION_REQUIRED`: no card, scene unchanged. Turn usage: planner 2, verifier 1, correction 1, 8 HTTP, USD 0.0759. |

**Observations:**
- T1's propose returned `partial` although every measured displacement was exact. This is conservative attribution (S3.1/S3.3), and the user had to approve a geometrically complete result.
- T2 ran after the undo, so "move back" referred to an operation that had been undone. The verifier's rejection may be legitimate. The specific failure code is not persisted beyond the two refusal codes, so that is **not verified**.
- Routing made no request in either turn, because a design-bound message routes as standard.
- Not exercised: a live recovered or corrected card reaching approval; turn-2 apply and undo.

## 7. Request ledger and provider spending

There is one ledger file, `/tmp/renoda-s3-4/live/provider-ledger-ab.json`, shared by the harness (in-process) and the browser (proxy, same lock and reserve formula). Every request reserved its worst case before dispatch and settled to the usage-priced actual afterwards.

| Segment | HTTP | Actual USD | Unaccounted |
|---|---|---|---|
| A+B first run (stopped at 24/27) | 82 | 0.4023 | 0 |
| A+B resume (S25–S27, anchors) | 16 | 0.0518 | 0 |
| Browser (2 live turns) | 16 | 0.1577 | 0 |
| **Total** | **114 / 200** | **USD 0.6118 / 2.00** | **0** |

- The gate refusal and the offline phases made 0 requests.
- No cap refusals; per-case caps were never hit (`cap-limited-s34.jsonl` is absent).
- The highest per-case spend was S09, B including A: USD 0.054, 6 HTTP.
- The proxy refused one deliberate self-test probe (`/__s34/probe` → 403, not forwarded).
- No key, address or body appears in any log; this was checked by grep.

## 8. Cost, latency and approval friction

| | Arm A | Arm B (incl. A planner) | Ratio |
|---|---|---|---|
| USD (27 held-out) | 0.2645 | 0.4329 | 1.64× |
| HTTP | 54 | 90 | 1.67× |
| p50 / p90 latency | 2.7 s / 3.4 s | 4.8 s / 7.1 s | ≈ 1.8× / 2.1× |
| Correct results needing explicit approval | 6 / 20 | 10 / 22 | |
| Auto-appliable correct results | 5 | 2 | |

**Is the extra cost justified?** Not on this evidence.
- B pays +64% cost and roughly 2× latency for +2 correct answers. One of those (S12) needs no model call and would also be gained with only `AI_TOOL_RECOVERY=on` and the verifier off.
- B also turns 3 auto-appliable results into approval prompts.
- Live-browser chat turns cost about USD 0.08 and 8 HTTP each with the verifier on.

**Harness changes made during the evaluation**, all after the results and none touching scoring or expectations:
- the stop-rule amendment (§0a);
- the offline analysis phase `s34-offline`, which makes no provider call (any call throws).

## 9. Remaining defects and limitations, ranked by severity

1. **HIGH, pre-existing.** Legacy single-move cards bypass semantic verification, executed geometry and recovery.
   - Both live false successes came from them:
     - S18: an ambiguous "the armchair" with two armchairs gave a guessed `selector: all` card, while the model's own text asked which one;
     - S24: a 4-item group move gave a legacy card.
   - In the web client a non-plan card has no approval gate (`useChatPlacement`: only plan / partial results wait for approval).
   - **S4 should route legacy moves through the plan path or verify them, and refuse `selector: all` for singular nouns.**
2. **MEDIUM, introduced by S3.2/S3.3 flags.** With `AI_SEMANTIC_CORRECTION=on`, every card is stored model-attributed (`chat.service.ts:608`), so correct quantity/direction plans lose auto-apply (S05, S13, S27; and the live T1 `partial` + approval). The verifier's *agreement* should not downgrade source-verified attribution.
3. **MEDIUM.** Inconsistent residual vocabulary for surface finishes: `deferred` vs `unsupported`. Normalisation keeps the model's category, the verifier flags it, and the correction ends in an unnecessary clarification (S09, S10). It also produced a verifier false positive on A2.
4. **MEDIUM, known.** "Leave the rest of the room alone" is refused as `PROHIBITED_BY_USER` (S22).
5. **MEDIUM, unmeasured.** No live correction produced a card, so a correction changing a reference or destination inside the authorized scope remains a live-untested risk (S3.3 review finding 2).
6. **LOW/MEDIUM, unmeasured.** Geometric replanning: 0 live successes. The held-out first attempts never needed it. Its value rests on S3.3 offline fixtures only.
7. **LOW.** The verifier rejected a follow-up after undo, and the failure code is not persisted. The interaction-context check was indirect (`lastApplied` in the persisted tool result).
8. **LOW.** The plan document's example authorization token disagreed with the gate rule. It failed closed with no spend.
9. **LOW.** 5 harness legacy cards are unexecuted, so their correctness is target/quantity-only. About 5 disposable `s34-live-*@test.local` users were added to `keyif_ai_rules` by WE's offline browser runs, plus one from the live run.
10. **Tracked, still open:**
    - **Event loop:** the plan executor, now including replan phases, runs synchronously on the API event loop within the 2.5 s server budget (at most 10 s), not on the solver pool.
    - **Server-side interaction context:** per-action context is client-side; the server persists only the aggregate operation.
    - **Allowance policy:** shadow, executor and replan refusals consume the allowance; HTTP-level refusals do not.
    - **Approval UI:** the editor AI sheet (`AiReview`) has no approval UI for satisfied + requiresApproval results; it shows them as blocked, which fails closed. Chat has the approval UI.

## 10. Recommended S4 starting scope

1. **Close the legacy gap:**
   - convert or verify single-move cards on the plan path;
   - add the singular-noun ambiguity guard (`selector: all`);
   - add an approval gate for any unverified card.
2. **Attribution:** a verifier *pass* must not downgrade source-verified quantities and directions, so the S05/S13/S27 auto-apply returns.
3. **One residual vocabulary** for surface finishes, with deterministic normalisation of `deferred` → the correct residual class, and verifier alignment.
4. **The generic keep cue** ("leave the rest alone") becomes a keep constraint, not `PROHIBITED_BY_USER`.
5. **Recommended flag posture until re-evaluated:** `AI_TOOL_RECOVERY=on` (cheap, deterministic, no regressions measured) is a candidate; keep `AI_SEMANTIC_CORRECTION` and `AI_PLAN_REPLAN` off. All of these remain dev-only until a fresh held-out run.
6. **Then re-run a fresh held-out evaluation** that is not tuned on these 27 cases and includes cases that actually need replanning and correction.

Production readiness: **NO-GO**. Items 1–4 and the tracked limitations in §9 #10 are open.

## 11. Git checkpoint and working tree

- S3.4 commits on `feat/ai-design-rules`, local only (nothing pushed):
  - `7c436b168`: pre-registration, budget split, diagnostics;
  - `958ba2421`: stop-rule amendment;
  - `70aae1766`: shared-ledger proxy, live browser spec, offline analysis phase;
  - a final commit with this report (see `git log -1`).
- Working tree after the final commit: only the owner's untracked `RENODA_S2_2_VERIFICATION_REPORT.md` and `apps/mobile/modules/capabilities/android/.gradle/`, both intentionally not committed.
- Evaluation artifacts: the run records, ledger, analysis and browser JSON evidence are committed under `docs/evals-plans/S3_4_results/`. Screenshots and full logs remain under `/tmp/renoda-s3-4/`:
  - `live/runs-s34.jsonl`, `first-attempts-s34.jsonl`, `summary-s34.md`, `provider-ledger-ab.json`, `offline-analysis-s34.json`;
  - `analysis/analysis.json`;
  - `browser/`;
  - logs.
- Not done: arm C, production activation, push, full-suite runs, S4 implementation.

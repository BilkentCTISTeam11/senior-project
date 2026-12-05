# Renoda S3.4: final recovery and self-correction evaluation

Status: **PRE-REGISTRATION**. This section was written and committed before any paid provider request. The results sections are added after the run.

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

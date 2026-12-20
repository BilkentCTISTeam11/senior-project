# OC-29: DETAILED cost reductions (spec)

Status: implemented under `sc-4c` (unreleased) on `feature/oc27-step2b`. No paid call, no live system. sc-3, sc-4a and sc-4b
keep their texts and behaviour byte for byte (their pins and tests are unchanged).

## 1. Why

Paid run 1 (OC-27 §5.0f, `sc-4c`, test stack) cost **2.39 USD** for the armchair (COMPLEX, 22 calls) and **1.89 USD** for the
sehpa (MODERATE, 34 calls). The owner: too expensive for vendors.

| Tier | Target | Stretch |
|---|---|---|
| COMPLEX | ≤ 1.20 USD | 1.00 USD |
| MODERATE | ≤ 0.60 USD | |
| SIMPLE | ≤ 0.30 USD | |

The targets must be met without losing quality.

## 2. Where the money went (replays of the recorded calls)

Prices are from the claude-api skill (cached 2026-11-03), in USD per million tokens:

| Model | Input | Output | Cache read | 5-minute cache write |
|---|---|---|---|---|
| Opus 5.5 | 4 | 20 | 0.20 | 5 |
| Sonnet 5.5 | 2 | 10 | 0.10 | 2.5 |
| Haiku 5.5 | 0.10 | 0.50 | 0.01 | 0.125 |

Both runs: output (thinking included) was about 50 % of the cost, cache writes about 38 %, and cache reads 8–12 %.

- **Armchair.**
  - At call 19 of the run (agent call 12, counting agent calls from 0) the prompt was 90.2k tokens, over the 90k prune trigger
    (`AGENT_PRUNE_ABOVE_TOKENS`). The next call (agent call 13) went out pruned: `pruneImages` replaced 17 earlier images with
    stubs. That edited six earlier turns (transcript seq 27) and re-wrote
    55.5k cache tokens, about 0.28 USD.
  - The spend then crossed the 75 % budget line (2.25 of 3.00 USD). The agent was told "Budget nearly used" and finished
    with failing form checks.
  - The claude-api docs also say an edit of earlier turns invalidates every later thinking block on Opus 5.5 and Sonnet 5.5.
- **Sehpa.**
  - Builds 1 and 2 both failed in forma's strict check, both NON_MANIFOLD on the same lofted apron cut.
    `AGENT_ESCALATE_BUILD_FAILURES = 2` moved the round to Opus at call 12, with a cold 52k cache write (0.31 USD).
  - Opus then failed the same way. The split-solids line came only after that, because it is given only to rounds that
    cannot escalate.
  - The reviewer cost 0.59 USD: 9 Opus-high calls over two checks. Review 2 took 6 calls, at one or two zooms per call.
- **Rework was 20–24 % of each run:**
  - refused measures: the armchair re-sent its whole 7-part table twice. The sehpa's `update: true` was refused with
    "there is none yet" and it re-sent the whole table;
  - a first build refused by the coverage gate: the sehpa had 9 of the 10 zooms it needed;
  - failed builds;
  - a reviewer sent back for too few zooms: the armchair, 6 zooms for 7 parts;
  - a finish refused for its colour regions.

Earlier what-if (cost1/whatif.py, rows picked by hand), as the baseline for §6:

| Run | Recorded | No prune / no escalation | And no rework (upper bound) | And one review |
|---|---|---|---|---|
| Armchair | 2.389 | 2.158 | 1.588 | n/a (one review already) |
| Sehpa | 1.886 | 1.317 | 1.061 | 0.740 |

## 3. Levers implemented (all gated to `sc-4c`)

### A1. No client-side pruning

- **Context limit.** The claude-api skill lists a 1M context window for both `claude-opus-5-5` and `claude-sonnet-5-5`.
- **How large a prompt may be.**
  - The provider is not what binds. The client's look-ahead prices `maxPromptTokens` as a cache write: Opus at 1M
    would make every look-ahead about 5.4 USD.
  - The unpruned armchair reaches about 108k by its 16th agent call, growing about 4.5k per call. A COMPLEX round of
    ≈35 agent calls would reach about 180k.
  - So an `sc-4c` agent call carries `maxPromptTokens: 200_000` (new optional field of `AiConverseRequest`, at most
    `AI_CONVERSE_LIMITS.maxPromptTokensCeiling` = 200k). Its look-ahead prices 200k: Opus 1.40 USD worst case, against
    0.90 at 100k.
  - Every other call, older versions and the reviewer included, keeps 100k and today's look-ahead.
  - **Trade-off.** Near a monthly ceiling an sc-4c vendor waits about 0.50 USD earlier (Opus), also after `fitCall`'s
    short-call fallback.
  - An alternative is a limit from `work.promptTokens` plus headroom. It was not taken: the look-ahead would then price
    less than the client may reserve after its count.
- **No edits of history.** Under `sc-4c` the loop never calls `pruneImages`, not for tokens, image count or image bytes.
  The history is append-only.
- **Images.** The image cap stays 64 and the image-data cap stays 12 MiB: the provider's per-request image cap was not
  confirmed, so neither was raised.
  - The unpruned recorded runs hold 36 images (armchair) and 35 (sehpa).
  - Measured on the pack's photos: about 180k base64 characters per overview photo and 210k per zoom. sc-3's stored
    previews are 58–100k each (a clay preview was not measured).
  - The armchair unpruned is therefore about 5.7M characters, under the 11.5M limit.
- **"Conversation nearly full".** Once a round the turn's message ends with "Conversation nearly full: finish with your
  best build now.". It is given when any of these holds:
  - the previous prompt was ≥ 150k tokens;
  - the conversation holds ≥ 48 images;
  - the previous request carried ≥ 7.9M characters of image data (`work.imageChars`), so that one more turn of 12 zooms
    and 3 previews still fits.

  The line is near-end like the budget line: no gate refusals after it.
- **Fallback.** A request over a limit is never sent (`finishOrFail('AI_INPUT_TOO_LARGE')`). This covers the client's
  count above 200k, more than 64 images, or more image data than the cap.
  - With a passing build, the round finishes with its last passing build. It is a forced finish: no swatches or colour
    regions in a first round.
  - Without one, the round fails with AI_INPUT_TOO_LARGE.
  - The image-data branch has no loop test (it needs over 11.5M characters of images). Its decision is unit-tested
    (`agentContextAction`).

### A2. No escalation on same-kind build failures

- A failure's kind is its build status and its forma error class (`PYTHON_FAILED:OTHER`, `STRICT_FAILED:NON_MANIFOLD`, ...).
  The error class alone reads every Python error as `OTHER`.
- `BUILD_FAILURES` escalates only when the last two builds failed in *different* kinds. Same-kind failures are a tool
  limit that Opus does not fix (the sehpa).
- They now get the split-solids line on any tier, once a round (never after a Python failure, as in §5.0f).
- `REVIEW_DIFFERENCES` with one review per round (C): every check is the last one, so the "two at the last check" clause
  would escalate at 2. Under `sc-4c` only ≥ 3 differences escalate (`AGENT_ESCALATE_DIFFERENCES`).
- BUDGET and CALLS (75 % used with no passing build) are unchanged.
- An escalation adds no check under `sc-4c`.
- **Open for the owner:** the sehpa's one review listed exactly 3 differences (`reviewCount` on its `c1`), so it still
  escalates there, with a cold Opus write. §6 gives both numbers.

### B. Less rework

1. **`update: true` against a refused table.**
   - A table refused for its content (not its shape) is kept as `gates.draft`. A later `update: true` merges into the
     draft if there is one (it is newer than the accepted table), else into the accepted table.
   - An accepted table clears the draft.
   - The refusal says the table is kept and to send only the fixes with `update: true`.
   - The answer stays a function of the input and the stored tables, so the three reads (the tools step, the turn's
     results, the commit after a build or check) give the same text.
2. **Zoom count before the gate refuses.** After a turn whose measure was accepted, while the first build is still to
   come and the coverage gap is open, the turn's message gets one line: zooms so far, photos so far, what the first build
   needs. It is computed in `commitTurn` from the current tier (never in the system prompt or tools: `minZooms` depends
   on the tier).
3. **The reviewer's zoom rule up front.**
   - The sc-4c reviewer task names the number: "Zoom at least N regions before your final answer", with N = min(parts, 8).
     It also says that up to 12 zooms fit in one turn and that it has at most 4 turns.
   - The reviewer is told, before its last call, to answer now.
4. **Prelude helper errors (verified, no change).**
   - p2's refusals say how to fix the call, or list the accepted forms (see `photo-model-prelude.ts`, `P2_REPLACEMENTS`).
   - Two describe themselves without a fix: "a number is not finite" and "two axis points coincide". Neither occurred in
     the runs, so no p3 (that would need a worker deployment).

### C. One review per round

- `effectiveTier(work, { oneReview })` gives 1 check under `sc-4c`, escalated and revision rows included. The check
  tool says "Once per round, on a passing build".
- `check` is answered without a review when the last build that gave a model did not pass the loop's checks.
- The reviewer has at most 4 calls (`AGENT_REVIEW_MAX_CALLS_SC4C`, was 8). At the cap a reviewer that was asked again
  keeps its first answer.
- `finish` still requires that one review (checkFirst), within its bounds.

### Colour regions (product-neutral)

- sc-4c's finish text gains: a colour region lies on a lit face of its material that faces up or toward the camera. Never
  a recess, a shaded inner face or a highlight.
- This reverses OC-27 §5.0f's "no face rule". On that run the lit seat gave the photo's hue and chroma (47° / 16.8 against
  49° / 16.9), against 31° / 11.3 from the agent's shaded inner back.
- The lit region renders about 7 L* light, because the render relights a colour that already carries the photo's light.
  That is open as step 3 (C1).

### Budget line

- The 75 % line and its near-end skipping are unchanged.
- §6 reports where it would fire in the replays. Without escalation the sehpa keeps MODERATE's 1.20 USD budget, so its
  line is at 0.90 USD.

## 4. Out of scope (described, not implemented)

### D. Effort and thinking

- Output, which is mostly thinking, is half the cost. Two forms:
  - Top-level `output_config.effort` per route. Opus 5.5's default is `medium`; the tier table sends `high`.
  - Per-message effort: a `{role: "system", content: [], output_config: {effort}}` message, beta
    `mid-conversation-output-config-2026-07-01`, supported on Opus 5.5 and Sonnet 5.5 with thinking on.
- **Caching.** A top-level effort change invalidates the messages cache (Invalidation hierarchy). The per-message form
  does not.
- **Thinking blocks.** The per-message message must be appended after everything already sent and never moved or removed.
  Otherwise later thinking blocks are invalidated (preserved thinking).
- **When it applies.** A change placed after a user turn of only `tool_result` blocks waits for the next user turn with
  new input. Whether our turns that end with a text line count as new input is *to verify* (the docs read do not say).
- **The simplest form is cache-safe.** One fixed top-level effort for the whole round, or for the reviewer's own
  conversation, invalidates nothing. Only a change in the middle of a conversation does.
- **Plan.** Lower effort for zoom-only and finish turns, keep `high` for measure and builds, and run the reviewer at
  `medium` throughout. This needs an A/B on the same products (quality is judged by the owner) before any default
  changes.

### E. Sonnet build phase for COMPLEX

- Opus measures. A fresh Sonnet conversation (system, tools, overview, the accepted table) then builds.
- Caches are model-scoped and there is no escape hatch: a model switch inside one conversation rebuilds the whole cache,
  and Sonnet 5.5 cannot read Opus 5.5's thinking blocks (they are dropped, unbilled). So it must be a new conversation,
  not a switch.
- The earlier what-if put the armchair at about 1.35 USD.
- It changes who builds the hardest products, so it needs the owner's go and a quality comparison.

## 5. Verification (no paid calls)

1. **Unit tests for each change.**
   - Client: `maxPromptTokens` validation and count.
   - Loop under sc-4c: no prune at tokens, images or bytes, and the finish fallback; the nearly-full line once.
   - Escalation: same-kind failures do not escalate and get the split line; different kinds escalate; ≥ 3 differences.
   - Measure draft: merge, idempotent re-read, cleared on acceptance.
   - The zoom line, the reviewer rule, the answer-now line and the call cap; one check, on a passing build; the colour
     text.
   - Older versions unchanged.
2. **Replay over the recorded runs.** `apps/api/scripts/oc29-replay.ts`, with the logic in `scripts/lib/oc29-replay.ts`.
   The test `oc29-replay.spec.ts` uses synthetic runs always, and the recorded ones when `OC29_REPLAY_RUNS` names them;
   transcripts stay out of git. It drives the loop's own pure decisions with the recorded inputs and asserts:
   - no earlier-turn edit under sc-4c (the recorded run had one at seq 27);
   - no model switch on same-kind failures;
   - a single review;
   - the reviewer within its cap.
   It also replays the recorded measure inputs through `parseMeasureInput` with the draft, and reports where the budget
   line fires. It reprices each run with the rules: an estimate, with its assumptions printed.
3. **Checks.**
   - api, worker and jobs typecheck; lint on the touched directories.
   - Tests against the baseline: 7 api runner specs, the config-lines seed error, and 4 worker env-load suites already
     fail.
   - The f1 harness identity: the armchair pack still gives `31cd83ae…` (`OC27_REFINISH_PACK`).
4. **Needs the owner (not done here).** One paid run per tier with the owner's go, to measure what the replay estimates.

## 6. Replay results

Source: `oc29-replay.ts` on paid1/armchair1 (5e548f91) and paid1/sehpa (b608402b), with no AI call.

- **What is measured.** The loop's own decisions on the recorded inputs.
- **What is estimated.** The reprice: dropped calls, shifted cache reads, and the same tokens on another model. A replay
  cannot know what the model would have written differently.
- **Prices.** The app's price table, which matches the skill. No long-context tier for Opus 5.5 or Sonnet 5.5, so a
  200k prompt is priced like a 100k one.

### 6.1 Decisions (asserted by `oc29-replay.spec.ts` with `OC29_REPLAY_RUNS`)

**Earlier-turn edits.**
- Armchair: seq 27, the prune at agent call 13.
- Under sc-4c none: the decision is "send" at every call.
- The unpruned prompt peaks at about 108k tokens and 36 images, under 150k / 48, so no "nearly full" line.

**Escalation.**
- Armchair: none (COMPLEX).
- Sehpa before OC-29: BUILD_FAILURES at agent call 11, as recorded.
- Sehpa under sc-4c: none on the builds. REVIEW_DIFFERENCES at agent call 14, because its one review lists 3 differences.

**Reviews.**
- Armchair: 1 review of 5 calls (2 of them after "asked again").
- Sehpa: 2 reviews, 3 and 6 calls.
- sc-4c allows 1 review, at most 4 calls.

**Measures (accepted as recorded / with the draft).**

| Agent call | Armchair | Sehpa |
|---|---|---|
| 3 | refused / refused | |
| 4 | refused / refused | refused / refused |
| 5 | accepted / accepted | update: refused "none yet" / **accepted** |
| 6 | | accepted / accepted |
| 19 | | update: refused / refused |
| 20 | | update: accepted / accepted |

- The sehpa's own recorded update would have been accepted, so its full re-send was not needed.
- The armchair re-sent whole tables: it did not know an update could fix a refused one.

### 6.2 Reprice (USD, cumulative)

| Run | Recorded | A1 | A2 | B | C (final) | Target |
|---|---|---|---|---|---|---|
| Armchair, COMPLEX | 2.389 | 2.154 | 2.154 | 2.026 | **2.03** | 1.20 |
| Sehpa, MODERATE, with the escalation after its one review | 1.886 | 1.886 | 1.840 | 1.770 | **1.33** | 0.60 |
| Sehpa, without that escalation (open decision) | 1.886 | | | | **0.90** | 0.60 |

**Armchair breakdown.**
- Agent: output 1.05 and cache writes 0.49.
- Reviewer: 0.27.
- Half of what is left is the agent's output, mostly thinking.

**Sehpa without the review escalation.**
- Agent (Sonnet): 0.57.
- Reviewer: 0.33. Priced at the recorded Opus-high tokens; a MODERATE round's reviewer runs at Opus medium, so this is
  an upper bound.

**Not counted, both ways:**
- *Could add cost.* Without the budget line the armchair agent would have tried to fix its failing form checks before
  finishing: 1–3 more builds at about 0.10 USD each.
- *Could save cost.*
  - The split-solids line after the sehpa's second failure may save its third failed build.
  - The colour-region text may save its refused finish.
  - Thinking may shrink where rework is gone.

### 6.3 Budget line (75 %)

| Run | Recorded | Repriced: spend before the last agent call, against the line |
|---|---|---|
| Armchair (line at 2.25 USD) | fired at agent call 15 (2.30 USD) | 1.94 against 2.25: margin 0.31 |
| Sehpa, with the review escalation (line at 2.40) | never | 1.28 against 2.40 |
| Sehpa, without it (line at 0.90) | never | **0.88 against 0.90: margin 0.02** |

- "It would rarely fire" is **not** supported for MODERATE: in the variant, one more call fires it.
- The armchair's 0.31 margin is about three builds, roughly what fixing its form checks would take.
- When the line fires, the swatch, colour-region and form refusals are skipped (near-end), which is the quality cost
  the owner left open in OC-27 §5.0f.
- The review reserve does not bind in these replays. The first reviewer call starts at 0.44 USD on the sehpa, against
  the 0.93 USD that `reserveHolds` allows a MODERATE round (1.20 minus the 0.12 finish reserve and the 0.15 first-call
  estimate), and at 1.33 on the armchair, against 2.50.
- The threshold is left as it is (task). It interacts with the MODERATE budget, which now stays at 1.20 USD without the
  build escalation; that is for the owner.

### 6.4 Conclusion

- The levers here remove the waste: the prune, the same-kind escalation, rework, and the second review.
- **They do not reach the targets.**
  - COMPLEX: about 2.0 USD against 1.20.
  - MODERATE: 0.9 to 1.3 against 0.60, depending on the owner's decision on escalating after the one review.
- Reaching the targets needs D (effort, mostly the agent's thinking) and, for COMPLEX, E (Sonnet build phase). Both are
  described in §4 and need a quality comparison and the owner's go.

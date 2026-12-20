# OC-29: DETAILED cost reductions (spec)

Status: A, B and C implemented under `sc-4c` (unreleased) on `feature/oc27-step2b`; D and E implemented behind
`PHOTO_MODEL_COST_MODE=lean` (§7, off by default). No paid call, no live system. sc-3, sc-4a and sc-4b keep their texts and
behaviour byte for byte (their pins and tests are unchanged), and so does `sc-4c` with the flag off.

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

## 4. D and E as first described (implemented in §7)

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
  now implemented behind a flag (§7); their estimate does not reach the targets either (§7.5).

## 7. D and E behind `PHOTO_MODEL_COST_MODE=lean`

### 7.1 Flag and run state

- `PHOTO_MODEL_COST_MODE`: `standard` (default) or `lean`. PREPARE records `work.lean` for an `sc-4c` round only; nothing
  reads the env after that. Older prompt versions are never lean.
- No new version letter: the mode is in run state, so a resumed run keeps it. The lean texts are used only when
  `work.lean` is set.
- With the flag off nothing changes. A loop test compares every request of an `sc-4c` round with no flag and with
  `standard`, and of an `sc-4b` round with and without `lean`: they are byte-identical.
- New `work` fields, each kept by `detailedWorkOf`:
  - `lean`;
  - `effortsOff` (D's fallback);
  - `buildPhase.from` (where the Opus conversation ended);
  - `buildPhaseOff`.
- Code: `agent-lean.ts` (pure), `agent-loop.ts` (`leanRules`), `agent-tier.ts`, `ai.client.ts`.

### 7.2 D: effort

**What the API offers.** From the claude-api skill (cached 2026-11-03):
- **No thinking budget on either model.** "`budget_tokens` is ... rejected with a 400 on ... Sonnet 5.5 / ... Opus 5.5".
  Opus 5.5: "thinking can't be disabled ... effort is the only control, and its default is `medium`". Sonnet 5.5: "Effort
  still defaults to `high`, but the levels are recalibrated".
- **A top-level effort change breaks the cache.** prompt-caching.md, Invalidation hierarchy: "Thinking and `effort` changes
  always invalidate the messages cache ... pin thinking and effort settings per route rather than varying them per
  request."
- **The per-message form keeps it.** Same file: "Three of these rows have a cache-preserving escape hatch ... the `effort`
  row - each by moving the change out of the top-level request and into a system message inside `messages[]`, after the
  cached prefix." Its form is `{"role": "system", "content": [], "output_config": {"effort": ...}}` on Claude Opus 5.5 and
  Claude Sonnet 5.5, "(thinking on only), behind `mid-conversation-output-config-2026-07-01`".
- **When a change applies.** model-migration.md, per-message effort:
  - "Placed directly after a `user` turn with new input, the message sets the level for Claude's reply to that turn ... A
    `user` turn that holds only `tool_result` blocks doesn't count as new input, so a change placed after one in a tool-use
    loop waits."
  - "inserting it before turns already sent, or moving or removing it later, invalidates the thinking blocks in the
    assistant turns after it".
  - "Lowering effort this way is reliable; raising works best for large jumps".
- **Thinking is on in our calls.** The per-message form needs it: "Per-message effort needs adaptive thinking". `converse`
  sends no `thinking` field, which on both models means adaptive.

**What is implemented.**
- **The agent's top-level effort never changes** (the tier's, `high`), so its cache is never invalidated.
- **The level is lowered inside the conversation:**
  - `high` until the round's first build result: seeing, zooming, measuring and the first build;
  - `medium` from the first build result on: retries after a failure, the check, verifying zooms, rebuilds;
  - `low` once the agent is told to finish (E4, the budget line, "nearly full") or a review lists no difference.
- **How a change is stored.** It goes on that turn's user message (`StoredMessage.effort`), written once and never moved
  or removed. The client sends it as the effort-only system message right after that message. Such a request goes to the
  beta endpoint with the beta, on the count and on the message. Requests without a change are unchanged.
- **Deviations from the brief.**
  - Zoom planning before the first build stays `high`. The level must be set before the model chooses its tool, so a turn
    that will zoom and one that will measure cannot be told apart. Raising back for the measure is not reliable (quote
    above). Zoom planning after the first build (verifying a review) is at `medium`.
  - A build a gate refuses (units, stretch, coverage, measure first, verify) is not a build result: its retry keeps the
    level in effect, so before the first build result it stays `high`. Lowering there would run the first real build at
    `medium`, with no reliable way back.
- **New input (assumption to verify).** A marked message that holds only tool results gets the line "Results above.". The
  docs say only that a turn of only `tool_result` blocks is not new input. Whether tool results plus a text line count as
  new input is not stated: the paid plan checks it (§7.6).
- **The reviewer** runs at a fixed top-level `medium` in its own conversation (COMPLEX's was `high`), which is cache-safe.
- **Exempt.** A precision revision (OC-22, the owner's Opus high) keeps `high` for its agent and its reviewer.
- **Fallback.** A request the provider refuses (`AI_PROVIDER_REQUEST`) while no reply has followed any change: the
  changes go off for the round (`work.effortsOff`) and the call is made again without them. Dropping them edits nothing a
  reply depends on. Without this, a refusal before a passing build would fail the round.

### 7.3 E: Sonnet build phase (COMPLEX first rounds)

- **The handoff.** At the commit of the turn after which the first build is due, the builds move to a new conversation:
  Opus's table is accepted, the coverage gate's zooms are met (this turn's included), there is no build yet, and nothing
  says finish.
  - It is a newer seq of the agent transcript, written first; then one guarded `saveWork` points the round at it.
  - `work.buildPhase.from` keeps where the Opus conversation ended, so a resumed run continues in the right
    conversation.
- **The seed** (its first message):
  - the overview photos;
  - up to 12 of Opus's zooms, the newest of each part first, with their part and line;
  - the opening's facts: size, hint and exact colours;
  - the accepted table, and "Begin with the first build.".
  - The system prompt and the tools are the same, so the helpers' signatures come with `build`'s description.
  - The fixed cache mark is on the seed's last image.
- **The model.** Sonnet with COMPLEX's caps and budget; the reviewer stays Opus (at `medium`, §7.2). The skill: "Model
  switch has no escape hatch: caches are model-scoped", and Opus 5.5's thinking blocks are read only by Fable / Mythos, so
  this is a new conversation, not a switch.
- **Falling back to Opus.** The build phase escalates as a MODERATE round does (A2's different-kind build failures, the
  budget or calls with no passing build, or four review differences, §7.4).
  - It goes back to Opus on COMPLEX's own row (3.00 USD, 40 calls, its long calls), not the escalated MODERATE row.
  - It stays in the build conversation; Opus 5.5 reads Sonnet 5.5's thinking blocks on the Claude API.
- **Handoff failures** (the owner's condition):
  - A seed that cannot be made or written is not handed off: the Opus conversation goes on (`buildPhaseOff`).
  - A first build-phase call refused by the provider or the model is undone: the Opus conversation is written again as a
    newer seq of the same messages (byte for byte, so its cache still matches) and the round finishes there.
- **Measured state of the build conversation.** Its prompt starts again from the seed (`promptTokens` 0), as after a prune.

### 7.4 Escalation threshold

- **The rule.** Under lean, one review escalates at 3 or more differences with at least one structural (shape or joint),
  when the reviewer's answer says which are structural (`reviewStructural`, an `aspect` per difference). Otherwise it
  escalates at 4 or more.
- **Today it is the 4.** Since `sc-4b` the reviewer judges clay renders, is told not to judge colour, gloss or texture,
  and names no kind per difference.
- **The sehpa.** Its one review listed 3 differences (`c1`, replayed), so it no longer escalates: 1.33 becomes 0.90 USD
  before D.
- **Without lean** 3 still escalate (the existing test is unchanged).

### 7.5 Replay estimate (`oc29-replay.ts`, no AI call)

Kinds of number:
- *decision*: the code's own rule on the recorded inputs (exact as a decision; the money is the §6 variant's estimate).
- *rate*: the recorded tokens repriced on another model (exact arithmetic). Two assumptions: Sonnet writes as many tokens
  as Opus did, and the seed is about 35k tokens (the first call's prompt, 11 zooms at the run's own 1,167 tokens each, and
  the table).
- *assumption*: a lower effort cuts a reply's thinking (output less its visible tool inputs and text, at 3.5 characters
  a token) by 30 % at `medium` and 50 % at `low`. Each cut is carried into the same conversation's later cache writes
  and reads, because thinking blocks stay in context. Nothing measured backs the 30/50.

| USD | Armchair (COMPLEX) | Sehpa (MODERATE) |
|---|---|---|
| sc-4c, flag off (§6.2) | 2.03 | 1.33 |
| Threshold (decision) | 2.03 | 0.90 |
| E: Sonnet build phase from agent call 6 (rate) | 1.65 | n/a |
| D: agent `medium` after the first build result (assumption) | 1.61 | 0.86 |
| D: reviewer at `medium` (assumption) | **1.57** | **0.80** |
| Target | 1.20 | 0.60 |
| If the changes waited (no in-conversation saving) | 1.62 | 0.84 |
| If Sonnet wrote 30 % more | 1.62 | n/a |
| Sensitivity, not lean: the agent at `medium` from its first call | 1.35 | 0.74 |

- **Neither target is reached.** What is left on the armchair is Opus seeing, zooming and measuring (agent calls 0 to 5):
  about 0.59 USD of output, the measure turn alone 15.7k tokens, and their cache writes.
- **On the sehpa** lean's own effect is the threshold (1.33 to 0.90, a decision) and D on the agent (about 0.04,
  assumed). The reviewer step (0.06) is a correction, not a lean saving: the standard rules run that reviewer at `medium`
  too, so §6.2's 0.90 was an upper bound. The Opus reviewer is a third of what is left (0.27).
- **D is small and unverified.** It is worth at most about 0.08 USD on either run, and all of its in-conversation part
  rests on reading tool results plus a text line as new input (§7.2).
- **Levers left for the owner** (not implemented):
  - `medium` for Opus's seeing and measuring (one top-level level for that conversation, cache-safe; about 1.35);
  - Sonnet for seeing and measuring too;
  - Sonnet as the MODERATE and SIMPLE reviewer.

### 7.6 Paid verification plan (needs the owner's go; about 3 to 4 USD)

0. **Free, first.**
   - One `count_tokens` request with an effort-only system message and the beta, on each model: it must not be refused.
   - Deploy with `PHOTO_MODEL_COST_MODE=lean` on the test stack only.
1. **Armchair, lean** (estimate 1.6 USD). Check:
   - the handoff (`work.buildPhase`) and the seed call's cache write (estimate 35k tokens);
   - the call after the handoff reads the cache: the seed is not written twice;
   - after the first build result, the cache read stays the whole prefix (the change keeps the cache) and output falls
     against the recorded turns (the change takes effect with "Results above.");
   - the owner judges the model against paid run 1's.
2. **Sehpa, lean** (estimate 0.8 USD): no escalation after its one review, the same effort checks, and the owner's
   judgement.
3. **One SIMPLE product, lean** (estimate 0.3 to 0.4 USD).
4. **If 1 to 3 cost under about 2.8 USD:** the sehpa with the flag off (0.9 to 1.3 USD), so lean and standard compare on
   one product.

- **Stop rule.** A run that fails or looks worse to the owner stops the plan. Its numbers then go here as §7.7.
- **Measure from the ledger, not the replay.** `oc29-replay.ts` reads one agent conversation (`earlierTurnEdits`,
  `agentTurns`); a lean COMPLEX run has two (the build phase is a newer seq that does not extend the Opus one), so the
  replay would misread it as a prune. The paid checks come from `ai_calls.csv`, `work.calls` and the run log.
- **Tests and checks (no paid call).**
  - Client: wire form, beta endpoint, strict validation, unchanged requests without a change.
  - Transcript: round trip, refused shapes.
  - `agent-lean.spec.ts`: the effort rule, the seed, the zoom pick.
  - `agent-tier.spec.ts`: threshold, build-phase escalation, COMPLEX's row, `work` fields.
  - Eleven loop tests (`OC-29 D and E`): off byte for byte, D's levels and fallback, revisions and precision, E's
    handoff, its wait for coverage, its undo (provider, model and client refusals) and escalation, and the threshold.
  - The real client takes the seed at the largest photo set (12 photos, 12 zooms: 61 blocks, 24 images) and a turn with
    a change. A seed the request limits refuse is undone too.
  - The replay's lean estimate on synthetic and recorded runs.

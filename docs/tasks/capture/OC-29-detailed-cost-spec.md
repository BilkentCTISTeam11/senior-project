# OC-29: DETAILED cost reductions (spec)

Status: A, B and C implemented under `sc-4c` (unreleased) on `feature/oc27-step2b`. D and E implemented behind
`PHOTO_MODEL_COST_MODE=lean` (§7, off by default), revised after the architect review and the owner's decisions of
2026-12-21 (§7, §8). No paid call, no live system. sc-3, sc-4a and sc-4b keep their texts and behaviour byte for byte
(their pins and tests are unchanged), and so does `sc-4c` with the flag off. The paid plan (§9) waits for the owner's go.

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

## 4. D and E as first described (superseded by §7)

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
  now implemented behind a flag (§7); their estimate does not reach the targets either (§7.7).

## 7. Lean mode (`PHOTO_MODEL_COST_MODE=lean`), after the architect review

Revised on 2026-12-21: the architect review (items A to H) and the owner's decisions 1 and 2 (§8). The first version
(per-message effort, high until the first build result) is gone from the code; §4 keeps its reasoning as history.

### 7.1 Flag and run state

- `PHOTO_MODEL_COST_MODE`: `standard` (default) or `lean`. PREPARE records `work.lean` for an `sc-4c` round only;
  nothing reads the env after that. Older prompt versions are never lean. No new version letter: a resumed run keeps it.
- With the flag off nothing changes. A loop test compares every request (the agent's and the reviewer's) of an `sc-4c`
  round with no flag and with `standard`, on a round that reaches the "nearly full" line and the reviewer's last call,
  and of an `sc-4b` round with and without `lean`: byte-identical.
- `work` fields, each kept by `detailedWorkOf`: `lean`; `buildPhase.from` (where the Opus conversation ended, with its last
  `promptTokens`); `buildPhaseOff`; `check.rereview.from` (the Sonnet review an Opus review follows). `effortsOff` is no
  longer read.
- Code: `agent-tier.ts` (`leanAgentTier`, `leanReviewerTier`, thresholds), `agent-lean.ts` (the seed), `agent-gates.ts`
  (`seedTableText`, `acceptedObligations`), `agent-loop.ts` (`leanRules`), `ai.client.ts` (`toolChoice`).

### 7.2 Effort: one fixed level per conversation (A, decision 1)

From the claude-api skill (cached 2026-11-03), prompt-caching.md, "Invalidation hierarchy": "Thinking and `effort` changes
always invalidate the messages cache ... pin thinking and effort settings per route rather than varying them per request."
So each conversation gets one top-level effort, chosen when it starts:

| Conversation | Model, effort |
|---|---|
| COMPLEX first round: seeing, zooming, measuring (and building if there is no handoff) | Opus, medium (decision 1) |
| COMPLEX build phase | Sonnet, medium |
| SIMPLE and MODERATE first rounds (the whole conversation) | Sonnet, medium (implementer's choice: the skill says for Sonnet 5.5 "start at `medium` for agentic coding and multistep tool use") |
| Ordinary revision | its row's model, medium |
| After any escalation (MODERATE to Opus, build phase back to Opus) | Opus, high (the escalated row as it is) |
| Precision revision (OC-22) | Opus high, unchanged |
| Reviewer | medium (§7.5 for the model); a precision revision's stays Opus high |

- Open for the owner: a COMPLEX round with no handoff (a seed that could not be written) or an undone one is built by Opus
  at medium, and has no escalation path (COMPLEX escalates only from its build phase). Raising it to high there would be
  cache-safe only from the conversation's start, which cannot be known then.
- After an escalation the level may change freely: an escalation switches the model, and "Model switch" rebuilds every
  cache tier anyway (same table). The rescue runs at high.
- An undone handoff takes the Opus conversation up again at the same model and level, so its cache still matches
  (tested: the Opus calls before and after the undo are `claude-opus-5-5:medium`, the messages byte-equal).
- Removed: the beta per-message effort (`mid-conversation-output-config-2026-07-01`), the stored `effort` on user
  messages, the client's beta path, the "Results above." line and the `effortsOff` fallback (nothing is left for it to
  undo). `git diff origin/main` on `ai.client.ts` and `ai.types.ts` shows only A1's `maxPromptTokens` and F's `toolChoice`.

### 7.3 E: the build phase (COMPLEX first rounds)

- **Handoff.** At the commit of the turn after which the first build is due: Opus's table accepted, the coverage gate's
  zooms met (this turn's included), no build yet, nothing says finish, and (review B) **no refused table kept as the
  draft** (`gates.draft`): the build phase sees only the accepted table, so its `update: true` would merge into a draft it
  never saw. The handoff then waits for the fix to be accepted (tested).
- **Seed** (review B), built by `buildPhaseSeed`:
  - the overview photos; up to 12 of Opus's zooms, the newest of each part first, with their part and line;
  - the opening's facts, found as the text that ends with "Begin." (`agentOpeningText`), not by position. A cut-off
    first call appends `TEXT.cutOff` to the same message (`withUserNote`); those notes are left out (tested with two);
  - the whole accepted table (`seedTableText`): the rows and thicknesses (`tableText`), the scales, each profile with its
    part, height and traced points ([along_mm, depth_mm]), and the acceptance's obligations ("Mirror-symmetric ...",
    "Tapered ...", from the same `acceptedObligations` the acceptance text uses, byte for byte);
  - "Begin with the first build.". The system prompt and the tools are the same; the fixed cache mark is on the last image.
- **Model.** Sonnet medium, COMPLEX's caps and budget; the reviewer stays Opus (decision 2).
- **Safety net** (review C):
  - The build phase goes back to Opus when its one review lists **2** differences or more
    (`AGENT_ESCALATE_BUILD_PHASE_DIFFERENCES`; a MODERATE round keeps 4), on different-kind build failures, or on the
    budget or calls with no passing build. It goes back on COMPLEX's own row (3.00 USD, 40 calls, Opus high).
  - A model refusal (AI_REFUSAL) of any later call of an unescalated build phase escalates (`REFUSAL`, once) and the same
    request is made again on Opus, in the build conversation. The skill (Sonnet 5.5, model-migration.md): "thinking blocks
    are tied to the model and the conversation (only Claude Opus 5.5 on the Claude API and Google Cloud Vertex AI, and
    Fable / Mythos 5.2, read its blocks ...)", so Opus keeps Sonnet's reasoning. A refusal after the escalation takes the
    usual path (the round finishes with its last passing build).
  - The first build-phase call refused by the provider, the client or the model still goes back to the Opus conversation
    (the undo), where the cache exists; it is not handed off again.
- **Server-side `fallbacks`: not used.** The skill recommends them for Opus 5.5 and Sonnet 5.5 code; they fail "keeps cost
  accounting correct" for our call shape:
  - "top-level `usage` covers only the attempt that produced the returned message"; "fallback attempts bill at the
    fallback model's rates". The client books one ledger row priced at the model it sent, from top-level usage.
  - Sonnet 5.5: `fallbacks: "default"` "retries `cyber` and `frontier_llm` declines on Claude Sonnet 5; it doesn't retry
    `bio`, `reasoning_extraction`, or `general_harms`", and "a fallback runs without Claude Sonnet 5.5's thinking blocks
    unless it goes to Claude Opus 5.5". Opus 5.5: targets are "expect Claude Opus 5 / claude-opus-4-8", and "A fallback model
    runs without Claude Opus 5.5's thinking blocks". None of those models is priced or approved for capture here.
  - "Sticky routing: once a conversation falls back, later requests with `fallbacks` ... are served directly by the
    fallback model for ~1 hour": outside the tier table.
  - Our own escalation goes to Opus 5.5 (priced, approved, reads Sonnet's thinking), one ledger row per call.
- **State.** The build conversation starts from the seed (`promptTokens` 0); `buildPhase.from.promptTokens` keeps Opus's,
  restored on undo (review D).

### 7.4 Escalation thresholds (lean)

| Round | One review escalates at |
|---|---|
| MODERATE | 4 differences, or 3 with one structural when the answer names aspects (it does not today) |
| COMPLEX build phase | 2 differences (fix C) |
| SIMPLE, COMPLEX before the handoff | never (owner's table) |

Without lean `sc-4c` keeps 3 (unchanged tests). The count is the final review's: an Opus review's when one was made (§7.5).

### 7.5 Reviews: Sonnet for SIMPLE and MODERATE (decision 2), F

- **Model.** A SIMPLE or MODERATE round that has not escalated is reviewed on Sonnet medium; COMPLEX (its build phase
  too), escalated rounds and the Opus review below on Opus medium (`leanReviewerTier`). Sonnet is approved for
  `capture-review` (`AI_MODEL_APPROVED_FEATURES`).
- **Reading of "it escalates to Opus on many differences".** SIMPLE rounds never escalate, so it is read as the review: a
  Sonnet review that lists **3** differences or more (`AGENT_LEAN_REREVIEW_DIFFERENCES`, the codebase's own "many",
  implementer's choice), or that the model refused, is reviewed again on Opus:
  - in its own conversation (a newer seq of the check's transcript holding only its first message: photos, renders, task;
    `rereview`), with its own 4 calls; not a second check;
  - only when the round's budget holds the Opus review's first call over the finish reserve (`reserveHolds`);
  - the round, its escalation and the verify gate read the Opus answer; when Opus gives none (a failure, a refusal, a zoom
    at its cap) the Sonnet answer stands.
- **F, the reviewer's last call** (`state.calls + 1 = 4`) is sent with `tool_choice: {type: "none"}`. The skill: forced
  `any`/`tool` 400 on Opus 5.5 and Sonnet 5.5, "`{type: "none"}` is unaffected". Price: the tools and system caches hold,
  the messages cache is written again ("`tool_choice`, images: Tools cache Yes, System cache Yes, Messages cache No"),
  about 20-30k tokens once: up to 0.15 USD on Opus, 0.075 on Sonnet. The alternative, refusing the zooms in-band at the cap,
  keeps the cache but loses the review (no call is left). On the replayed runs no review reaches its fourth call (§7.7).
  A zoom asked for at the cap anyway runs nothing: the earlier answer, or the Sonnet one, stands (tested).

### 7.6 D, E, H

- **D, look-ahead.** The lean agent call is priced at min(200k, max(100k, previous prompt + 40k))
  (`leanLookAheadTokens`), also for the budget wait after a refused call. The call's own limit stays 200k, so a prompt that
  grew more than 40k in one turn is never AI_INPUT_TOO_LARGE; at worst the client's reserve after its count refuses
  (AI_BUDGET_EXCEEDED, a budget wait). Without lean an `sc-4c` agent call prices 200k as before.
- **E, "conversation nearly full".** Under lean only once a passing build exists. Without one the line would only stop the
  gates and an escalation (`toldToFinish`, `nearEnd`); the request limits still apply (A1's fallback).
- **H, zooms.** The lean system prompt replaces the per-part zoom line: "Ask for every zoom you can already name in one
  turn, for several parts at once (up to 12 a turn), rather than a few at a time: each turn re-reads the whole
  conversation, so fewer turns cost less." (paid run 5e548f91: 11 zooms in 3 Opus turns, 0.40 USD).
- **Log lines** (so §9's "unexplained" is checkable): handoff, undo, each escalation (with `REFUSAL`), the Opus review,
  the Sonnet answer kept, the budget line and the nearly-full line, each with run, round and numbers.

### 7.7 Replay estimate (`oc29-replay.ts`, no AI call)

Kinds of number:
- *decision*: the code's own rule on the recorded inputs (exact as a decision).
- *rate*: recorded tokens repriced on another model (exact arithmetic on the assumptions named: Sonnet writes as many
  tokens as Opus did; the seed from the loop's own builder is the first call's prompt, its zooms at the run's tokens per
  zoom, and its text at 3.5 characters a token).
- *assumption*: medium cuts a reply's thinking (output less its visible tool inputs and text) by 30 % against the
  recorded high (printed at 0 and 50 % too); H removes the re-reads of the zoom-only turns before the first measure but the
  first (their output and cache writes kept: batching moves that work, it does not delete it). Nothing measured backs either.

| USD | Armchair (COMPLEX) | Sehpa (MODERATE) |
|---|---|---|
| sc-4c, flag off (§6.2) | 2.03 | 1.33 |
| Threshold (decision) | 2.03 | 0.90 |
| E: Sonnet build phase, back to Opus at agent call 11 (rate) | 2.11 | n/a |
| Decision 2: Sonnet review, Opus review again at 3 (rate) | n/a | 1.07 |
| F (rate) | 2.11 | 1.07 |
| D: medium throughout, 30 % cut (assumption) | 1.84 | 0.88 |
| H: zooms batched, re-reads only (assumption) | **1.83** | **0.87** |
| D at 0 % / 50 % (with H) | 2.10 / 1.65 | 1.06 / 0.75 |
| Armchair if the build phase stayed on Sonnet | 1.34 | |
| Build phase alone (agent from the handoff, and its review) | 1.13 (0.65 without going back) | |
| Target | 1.20 | 0.60 |

Exact facts behind it (decisions): the armchair hands off at agent call 6; its seed has 11 zooms and 3,490 characters of
text (about 35k tokens); its one review lists **2** differences, so under fix C the build phase goes back to Opus at agent
call 11 with a cold write of the build conversation. The sehpa's one review lists **3**: no escalation (4 needed), but an
Opus review after the Sonnet one. No review reaches a fourth call after B3, so F costs nothing here.

- **Neither target is reached.** The armchair is at 1.83, or 1.34 if its build phase stayed on Sonnet: fix C's
  two-difference rule costs about 0.49 here, and without a medium saving (2.10) lean would cost more than standard (2.03).
  The sehpa is at 0.87: decision 2's Opus review after a
  three-difference Sonnet review makes the review 0.17 dearer than the Opus review alone, and the review count is Opus's on recorded tokens (a Sonnet
  reviewer's count is not known).
- D now carries decision 1 and is still unmeasured: on it the armchair moves from 2.10 (no saving) to 1.65 (a 50 % cut).

## 8. Owner decisions of 2026-12-21

1. COMPLEX seeing and measuring stays on Opus, at medium (not Sonnet): §7.2.
2. SIMPLE and MODERATE: Sonnet does the final review, with an Opus review on many differences; COMPLEX review stays on
   Opus: §7.5 (and its reading of "it escalates").
3. Credits are priced per product class: §8.3.

### 8.3 Credits per product class

**What exists.**
- main: `VendorScanCreditsService` (S6-5): monthly grants of the plan's `scanCreditsMonthly`, spendable 3 months; one
  `vendor_scan_spends` row per charge, unique per (vendor, operation key); refunds return credits to the same grants. A
  product scan is 10 credits; `VENDOR_SCAN_KINDS` (`product_scan`, `image_to_3d`) are held by a DB CHECK.
- this branch: the photo model's port `charge.ts`, bound to `NoCharge` (it only logs "would charge"); the real adapter
  (P0b, after the merge with main) adds the photo-model kinds to main's CHECK. Costs: FAST 10, DETAILED 20, a revision 5,
  the first revision free. A round is charged when it is queued (`run-store.enrol`, key `pm-<run>-<round>`) and refunded
  when it fails without a version.

**What is implemented (shape only).** `PHOTO_MODEL_DETAILED_TIER_CREDITS` (SIMPLE, MODERATE, COMPLEX), each today's 20, and
`photoModelTierDifference(tier, charged)` (more owed, some owed back, or none). Nothing reads it: no round is charged
differently. Reason: the class is known only after CLASSIFY, which runs after the charge, and the owner gave no amounts.

**Options for the owner** (each keeps the condition that nothing new stops a vendor getting a result):
- (a) Classify before the charge: the classifier (one Haiku call, about 0.001 USD) runs when the vendor starts, the class
  price is shown before they confirm, and that price is charged at enrolment. Cleanest for the vendor; it moves CLASSIFY
  before the run is queued (route and app change).
- (b) Charge the highest class price at the start and give back the difference after CLASSIFY. Never blocks after the
  start; needs a partial refund in main's service (today a refund returns a whole charge).
- (c) Charge the lowest class price at the start and the difference after CLASSIFY under its own key. A difference the
  vendor cannot pay must not stop the round, so it would be owed or forgiven: a policy decision.

Recommended: (a). Amounts per class and the option are the owner's; then the wiring is a separate change.

## 9. Paid plan (needs the owner's go; about 8.5 USD, 5.9 to 9.3)

### 9.1 Free, first

- One `count_tokens` request per model (Opus 5.5, Sonnet 5.5) in our request shape with `tool_choice: {type: "none"}`: it
  must not be refused.
- Deploy with `PHOTO_MODEL_COST_MODE=lean` on the test stack only.
- Cold cache: on one model, system and tools (and a pack's photos) are shared across runs within the 5-minute TTL. Start
  each run at least 6 minutes after the last call of the one before on the same model; otherwise reprice the first call's
  cache reads as writes. Both seeded runs share their whole seed, so they must be spaced.

### 9.2 Pass criteria (fixed before any run)

1. **Cost** from `ai_calls.csv` (`cost_micro_usd` summed per run), counted from a cold cache (§9.1): COMPLEX ≤ 1.20 USD,
   MODERATE ≤ 0.60, SIMPLE ≤ 0.30. The build-phase-alone runs have no tier target; their cost is reported.
2. **No unexplained event.** Every fallback (undo), escalation, Opus review, budget line and nearly-full line in the run
   log has its reason in the log line and in the transcript (the review count, the build kinds, the refusal).
3. **Form checks pass at finish**: the version's build report has `forced: null` and no declared crown or rounded edge held
   (`formHeld`) at finish.
4. **Review differences of the final build no worse than control**, counted by the same reviewer model: Opus for the
   armchair (paid run 1's review) and for the sehpa (the control's Opus review against the lean run's Opus review when one
   was made). Where a lean run's final review is Sonnet's only, this criterion is not evaluated (Sonnet and Opus counts are
   not comparable) and criterion 5 decides.
5. **The owner's blind pick** (lean against paid run 1's model, and against the control for the sehpa) is not worse.

The plan stops at the first run that fails 1 to 3 or looks worse to the owner; its numbers go here as §9.5.

### 9.3 Runs

| # | Run | Estimate (USD) |
|---|---|---|
| 1-2 | The Sonnet build phase alone, seeded from the recorded armchair table, twice | 1.13 each if its review sends it back to Opus, as the recorded review would; 0.65 if not |
| 3-4 | The armchair, lean, twice | 1.83 each with the build phase back to Opus (1.65-2.10 on the effort range); 1.34 if it stays on Sonnet |
| 5 | The sehpa, lean | 0.87 (0.75-1.06) |
| 6 | One SIMPLE product, lean | 0.25-0.40 (no recorded SIMPLE run: assumption from the tier table's "Sonnet about 0.2 USD a product" plus a Sonnet review) |
| 7 | The sehpa, lean off (control), if the budget allows | 1.33 (sc-4c escalates at three differences, §6.2); 0.90 if its review lists fewer |
| | **Total** | **about 8.5 (5.9 to 9.3); without run 7, about 7.1 (5.0 to 7.9)** |

- **Runs 1-2, how they start.** A test-stack script (to be written and reviewed before the plan; not on this branch)
  creates a new armchair run with the recorded Opus conversation of paid run 5e548f91 up to the accepted measure's results
  (unpruned) as the agent transcript, and writes what the loop's own `handOff` would write: the seed (`buildPhaseSeed`
  with `seedTableText` of the replayed accepted table) as the next seq, and `work` with tier COMPLEX, `lean`, the replayed
  `gates` and `buildPhase.from` pointing at the Opus transcript, at AGENT. (A transcript that already ends with the
  measure's results would make the next call Opus's, which builds and rules the handoff out.) The first call is then the
  build phase's; no Opus agent call is sent. What they check: the seed call's cache write (about 35k tokens) and the next
  call's read of it; Sonnet's builds, form checks and review count against paid run 1's Opus builds.
- **Runs 3-4**: the handoff and its seed, the Opus medium calls before it, whether the build phase goes back to Opus (and
  why), the review count, and the owner's pick.
- **Run 5**: no escalation at three differences; whether the Opus review comes and what it costs; the zoom turns (H).
- The zoom tool's own line follows H under lean (`LEAN_TEXT.zoomTool`), so the tool and the system prompt agree.
- **Run 6**: Sonnet medium throughout and a Sonnet review.
- **Measure from the ledger, not the replay**: `oc29-replay.ts` reads one agent conversation; a lean COMPLEX run has two
  (the build phase is a newer seq that does not extend the Opus one), and an Opus review is a newer seq of its check.

### 9.4 Tests and checks (no paid call)

- Client: `tool_choice: none` on the count and the message, refused otherwise; no per-message effort left.
- `agent-tier.spec.ts`: `leanAgentTier`, `leanReviewerTier`, the build phase's two differences, `REFUSAL` read back.
- `agent-lean.spec.ts` and `agent-symmetry.spec.ts`: the seed after a cut-off, `seedTableText`, the acceptance text unchanged.
- Loop tests (`OC-29 lean`, 20): off byte for byte (reviewer, nearly full, last reviewer call); one effort per
  conversation; the COMPLEX handoff and its seed; the seed after a cut-off; the handoff waiting for coverage and for a
  draft's fix; the undo at the same effort; a refusal later in the build phase (and after the escalation); the effort
  after escalation; the build phase's two differences; the look-ahead; the nearly-full line with a passing build only;
  `tool_choice: none` on the last reviewer call; the Opus review (its own conversation, escalation on its count, the
  Sonnet answer kept, a refused Sonnet review, a zoom at the cap); revisions and precision revisions.
- `charge.spec.ts`: the per-class shape. `oc29-replay.spec.ts`: G (two prunings) and the lean estimate.
- api, worker and jobs typecheck; lint on the touched directories; tests against the baseline (7 api runner specs, 4
  worker env-load suites); the f1 harness identity (`31cd83ae…`, `OC27_REFINISH_PACK`).

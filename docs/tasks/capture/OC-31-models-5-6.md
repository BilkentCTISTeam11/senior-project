# OC-31: capture pipeline on Claude Opus 5.6 and Sonnet 5.6

Owner decision, 21 Dec 2026: the photo-to-3D pipeline moves to `claude-opus-5-6` and `claude-sonnet-5-6`. 5.5 is neither an
option nor a comparison arm. Haiku stays `claude-haiku-5-5`. No paid call was made for this work.

**Scope.** Capture settings (build, judge, refine), the DETAILED tier table, escalation, reviewer and lean rows,
`AI_CONVERSE_MODELS`, the capture approval lists, the price table, the capture live tests' defaults, the env examples.
**Not in scope:** chat (`AI_CHAT_MODEL_*`, still Sonnet 5.5 and Opus 5.5), room, proposal and enrichment features (Haiku 5.5).

## 1. What the live guides say (read 21 Dec 2026)

Sources: the Opus 5.6 and Sonnet 5.6 migration guides, Pricing, Prompting Claude Opus 5.6, and "Preserved thinking" with its
"Prefix checks" and "Fix a thinking block bound to a different conversation" pages.

| Fact | Effect here |
|---|---|
| Prices equal 5.5: Opus 4 / 20 / 5 / 0.20, Sonnet 2 / 10 / 2.50 / 0.10 USD per M (input, output, 5 min write, read) | two new rows, same rates; budgets and reserves unchanged |
| Prefix check: a thinking block sent back needs `system`, `tools` and every earlier message unchanged, else 400. On 5.5 it was only a *possible* 400 | §3 |
| Not compared: `model`, `effort`, `max_tokens`, `tool_choice`, `cache_control`, JSON key order | moving cache mark, `tool_choice: none` and escalation are safe |
| The check covers 5.5 blocks sent to 5.6 too; token counting can return the same 400 | normally caught by our free count, before anything is billed |
| Opus 5.6 blocks: read by Opus 5.6 only. Sonnet 5.6 blocks: read by Sonnet 5.6 and Opus 5.6. Blocks a model cannot read are dropped, never an error | Sonnet to Opus keeps its reasoning; we never go Opus to Sonnet inside one conversation (the lean hand-over starts a new one) |
| Thinking cannot be off; default effort is medium | we send no `thinking` and always send `effort` |
| Forced `tool_choice` any/tool is a 400; `none` is allowed | we send only `none` |
| `schema_enforcement_failed` (HTTP 200); JSON is in the *last* text block, an earlier one may be unfinished | §4 |
| Most nonstandard schema keywords are a 400 | `providerSchema` is an allowlist of standard keywords |
| Opus 5.6 needs 30-day retention unless the organisation qualifies under ZDR, else 400 | an account setting the owner checks (§7) |
| Thinking counts towards `max_tokens` | §5 |

## 2. Models, approval, prices

- `AI_PRICES` gains `claude-opus-5-6` and `claude-sonnet-5-6`; a new `AI_PRICING_VERSION`. The 5.5 rows stay: old ledger rows,
  the replay scripts and chat price from them. A stored cost is never recomputed.
- Capture approval: Opus 5.6 in general; Sonnet 5.6 for `capture-build` and `capture-review` only; Opus 5.5 and Sonnet 5.5
  for no capture call. A capture setting that still names 5.5 is logged by name at start, and each call on it fails with
  `AI_MODEL_UNPRICED` before any reserve (the existing rule: a bad capture model never stops the API).
- `AI_CONVERSE_MODELS`, every tier row, the build phase and the lean reviewer name 5.6. Call entries that name 5.5 are plain
  strings in `work.calls` and reports, and still read.

## 3. Append-only conversations

Every place that builds a request of a DETAILED conversation:

| Place | Before | Now |
|---|---|---|
| Agent pruning (`pruneImages`), sc-1 to sc-4b | replaces images in earlier tool results: **400 on 5.6** | only runs already recorded with those versions; sent with `drop_block`, §3.1 |
| Agent, sc-4c and later | never prunes | unchanged |
| Build-source stubs (`pruneBuildSources`) | not called | not called |
| Cut-off note (`withUserNote`) | adds a block at the end of the newest user message; the cut-off answer was not stored, so no thinking follows that message | safe |
| System prompt and tools | from the version, the tier's checks, the round's recorded `lean`, the photo sizes and slots: constant in a round, except across a deploy that changes the forma reference | §3.2 |
| Overviews, zooms, outlines | re-made from references each time; other bytes, or a missing file (a text line instead), were "a cache miss": **now a 400** | §3.2 |
| Reviewer | append-only; "asked again" and the last-turn line are new messages | unchanged |
| Opus review after a Sonnet one; lean hand-over; undoing it | a new conversation from the first message; a seed without thinking; the stored Opus conversation as it was | safe |
| Revision rounds | a new conversation from the base's program, no thinking | safe |
| Judge, pre-check, refine, FAST, classifier | single requests without thinking blocks sent back | not affected |

### 3.1 Old prompt versions (sc-1 to sc-4b)

1. **New runs** get sc-4c or later. sc-3, sc-4a and sc-4b in `PHOTO_MODEL_DETAILED_PROMPT_VERSION` refuse the start, with a message
   that names the setting and what to use, while `PHOTO_MODEL_DETAILED_ENABLED` is on. With it off they are ignored, so a leftover
   line never stops an API that does not use DETAILED.
2. **Default:** `sc-4f` instead of sc-3. It is sc-4e, the version paid batch 1 ran, plus that batch's run-control fixes, and
   the plan already names it for the next batch.
3. **Production finish pairings** (f2 or later for sc-4c to sc-4e, f3 or f4 for sc-4f and sc-5a; after the OC-30 integration also f4 for
   sc-4h and sc-5e, on every stack) are checked only while DETAILED is on:
   the new default needs f3, and an API without DETAILED must start with neither set. With DETAILED on and nothing else set,
   production refuses the start: a deliberate choice, because f3 in production needs the owner's go.
4. **Runs already recorded with an old version** keep it for reading, resuming and revising: same texts, same loop, same limits
   and reserves. A run's version is fixed at enrolment, so refusing them would end corrections on every existing product. When
   such a round prunes (over 90 000 tokens or 56 images), it records `work.dropThinking`, and its calls from then on send
   `drop_block`, which the guide allows for a planned drop. Cost: the reasoning after the first pruned image is lost.

The first draft stopped old runs from pruning. The architect review showed that a long round without a passing build would
then fail where it used to go on, and that its look-ahead reserve would rise; keeping the pruning avoids both.

### 3.2 When a prefix changes anyway

Causes left: a deploy in the middle of a round (image library, forma reference), a stored file that is gone or no longer draws,
or a round whose history was pruned before this release. The guide's recovery is used:

- `AiClient` recognises the 400 by the guide's only stable text, "The block is bound to a different conversation", in the free
  count or the message, and throws `AiPrefixMismatchError` (code still `AI_PROVIDER_REQUEST`). Nothing is billed.
- The loop logs it as an error, gives the call's count back, records `work.dropThinking` and makes the call again. From then on
  every call of the round, reviewer included, sends `thinking.block_binding.prefix_mismatch_behavior: "drop_block"` with the beta
  header, on the count and the message. A second mismatch takes the old path (finish with the last passing build, or fail).
- Each such call logs how many blocks were dropped for a changed prefix (`AI_THINKING_DROPPED`), so a later change still shows.
- It is never sent by default, so a change of ours that breaks the rule stays visible.

## 4. Stop reasons

- `converse`: no strict tools and no output schema, so `schema_enforcement_failed` cannot come from it; any unknown stop reason is
  `AI_INVALID_OUTPUT`, billed and booked, and the agent is told once that its answer was cut off.
- `generate`: `schema_enforcement_failed` is already `AI_INVALID_OUTPUT` through `$:stop_reason`, booked, with each caller's bounded
  retry. **Changed:** with a schema, a capture answer is read from its last text block; more than one was refused before.

## 5. Effort and output limits

Effort levels stay as they are. The guides say to start at medium and that a level does not mean the same amount of thinking
as on 5.5: a reason to measure, not to change blind.

`maxTokens` stays 16 000 (20 000 with `PHOTO_MODEL_COMPLEX_LONG_CALLS`). The guide suggests far more for agentic coding, but our
limit is tied to the 400 s build lease (about 90 tokens a second measured) and the reserves. A cut-off call is billed, not
stored, and the agent is told once; the second one ends the round. The next batch must count cut-offs.

## 6. Tests

- For each version a new run can have (sc-4c and later): a full mocked round (thinking blocks, zooms, a build, a review), also at
  a prompt size that used to prune. Each request repeats the one before it byte for byte, cache marks aside.
- The fake client runs the provider's check on every request: what stood before each answer sent back must be, byte for byte,
  what the answer was given with. Every round in the detailed runner's spec is held to it, old versions, revisions, lean
  hand-overs, second reviews and outlines included. One existing test breaks it on purpose (an outline whose file is broken).
- The mismatch path in the client (count and message) and in the loop (agent and reviewer, once, then the old path).
- Prices, approvals, env refusals, the default and the pairing rule; the last-text-block rule.

## 7. Deploy

1. Owner: check in the Claude Console that the organisation has 30-day retention, or a ZDR arrangement that covers Opus 5.6.
2. Change the env lines, then deploy the API. No worker code changes here, but moving from sc-3 to sc-4b or later sends the worker
   `mode: 'plan'` and the Python prelude: the deployed worker must already have both (OC-27 step 2). A 5.5 capture model left in the env fails its calls, so
   the env and the code change go together.
3. Best with no DETAILED round in progress; one that is goes on under §3.2.

Rollback: the previous API with the previous env lines. It knows sc-4f, but not `dropThinking`: a round recovered that way can
get the 400 again and end with its last passing build.

The next paid batch must measure: quality and cost per product by tier and effort; cut-offs at 16 000 and 20 000 tokens;
prefix-mismatch log lines (expected: none); refusals; `schema_enforcement_failed` on the judge and refine calls.

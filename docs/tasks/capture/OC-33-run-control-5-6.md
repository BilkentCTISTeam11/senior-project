# OC-33: run control for Claude 5.6 (`sc-5g`)

22 Dec 2026. The first paid smoke on Claude 5.6 (`sc-5f` + `f4`) gave 3 of 4 products READY, at about double batch 1's cost on the
box-like ones. This fixes the causes in the run control. No AI call was made for this work; a repeat smoke needs the owner's go.

Evidence (private): `/home/ulas/work/oc27-tmp/smoke/run/<id>/` (transcripts, `ai_calls.csv`, reports), batch 1 in `/home/ulas/work/oc27-tmp/batch1/<id>/`.

## 1. Causes, checked in code and transcript

| # | Claim | Finding |
|---|---|---|
| 1 | Sonnet 5.6 at `high` writes 3.6 to 4.3 times batch 1's output, mostly before the first `measure` | **Confirmed.** M49 44,898 tokens against 10,553, 41,560 of them before the first `measure`; M60 42,451 against 9,955, 37,955 before; M19 47,419 of 59,834 before. In 7 to 9 zoom turns (batch 1: 1 or 2; 5 at most) |
| 2 | 41 to 44 zooms bring "nearly full" before the first `measure` | **Confirmed for M49 (42 zooms) and M60 (40).** The limit that binds is our own 48 images of 64, not tokens (72k). The line also sets `nearEnd`, which switches every gate off, and says "finish with your best build" when there is none. M19 (27 zooms) never got it and did declare 8 joints and 5 marks |
| 3 | The reviews spent both calls on zooms | **Confirmed, and the cause is money, not calls.** The cap was 4 calls. `lastCall` (no tools) is decided by the count of calls only; before the third call `reserveHolds` found the round's budget short (M49: 0.91 of 1.00 spent, 0.12 + 0.08 needed) and gave up. The reviewer was never told that its second call was its last. Batch 1's M49 failed the same way. The reserve also prices a later review call at 0.08; measured 0.13 to 0.18 |
| 3b | *(architect review)* | **A verdict would have been wasted.** Past 75 % of the budget the turn that delivers it also says "budget nearly used: finish now" |
| 2b | *(architect review)* | The first `measure` was refused in all 21 recorded runs, mostly for a photo without a scale or a thickness edge not zoomed for that part. Each costs a turn; the prompt never said either rule |
| 4 | Four calculator builds cost 0.917 USD | **Confirmed in kind, corrected in the amount: 0.622 USD.** The 16,301-token turn (0.381) was the first `measure`, not a build. None of the four programs holds `units(`; each fits its own cameras, which `measure`'s marks do in code. The prompt never says that a build is not for calculating |
| 4b | The run then did not fit under the ceiling | **Corrected: the look-ahead overstates.** It prices the agent's next call at 200,000 prompt tokens (1.32 USD at the short limits, 1.31 left). The prompt was 87,000 tokens; the client's own reserve, made on the counted prompt, would have been about 0.76 |
| 5 | M60's legs got no region | **Corrected.** The agent gave one; it was dropped (`REGION_MATERIALS`): regions are read for 4 materials (a limit made for photo swatches) and M60 has 5. The legs then took the library's default dark wood, darker than the colour the build declares |
| 5 | M19's top fell back to a default colour | **Confirmed.** 28 % of the surface; the gate asks for missing regions only together with another reason, or when no material has any |
| 5 | M60's glass is dark | **Confirmed:** the agent built 25 flutes into the pane, and the library glass has the flutes in its own map: they refract twice |
| 5 | M49's veins and oak | Confirmed, not run control: §7 |

## 2. What the 5.6 guides say (read 22 Dec 2026)

Migration, prompting and effort pages of Opus 5.6 and Sonnet 5.6. Both: start at `medium`, the default; a level is not the same amount of thinking as on 5.5, so
test several. Sonnet 5.6 "works more thoroughly than Claude Sonnet 5.5 and can use more tokens on the same task"; at `low` it costs less and "often still gives better
results than Claude Sonnet 5.5". Lower effort gives "fewer and more-consolidated tool calls". Opus 5.6 "can read more than Claude Opus 5.5 does, and sometimes more than
the task needs"; at `low` or `medium` it can miscalculate when it answers with a number only. Top-level effort must stay the same within a conversation or the cache is lost.
`tool_choice: none` is allowed. Thinking counts towards `max_tokens`.

## 3. Rules of `sc-5g`

`sc-5g` is `sc-5f` with the rules below, asked by name (`PHOTO_MODEL_RUN_CONTROL_VERSIONS`), never by order. Order 4.07. It needs `f4` and production refuses it, as `sc-5f`.
Older versions keep their bytes, their effort and their run control. State: one new closed record, `work.control`. New pure module: `agent-run-control.ts`.

### 3.1 Effort by role

| Role | sc-5f | sc-5g | Why |
|---|---|---|---|
| Agent, SIMPLE and MODERATE (Sonnet 5.6) | high | **medium** | the guide's start; the measured excess is thinking at `high` |
| Agent, COMPLEX (Opus 5.6) | high | **medium** | the same; M09's turns of 8,000 to 16,000 tokens |
| Agent after an escalation (Opus 5.6) | high | high | the rescue: rare, and the model switch empties the cache anyway |
| Precision revision (OC-22) | high | high | the owner's rule |
| Reviewer, all tiers (a precision revision's stays high) | medium; COMPLEX and escalated high | **medium** | one look and a verdict |
| Classifier (Haiku 5.5) | low | low | unchanged |

**Uncertain:** nobody has measured `medium` on these products, neither its cost nor its quality. If shape or proportions fall in the repeat smoke, the agent row is the first
thing to raise, for the tier that fell. `low` is not taken: the guide says it checks its work less, and this task is measuring. One fixed effort per conversation, as OC-29.

### 3.2 Zooms that end in a `measure` (first rounds)

- *One call, several regions.* `zoom` takes `regions`, up to 12, each `{photo, x0, y0, x1, y1, part}`. `part` may name several parts, separated by commas. Every region is its own image in the one result. The old form (one region at
  the top level) is still read. The per-turn limit of 12 counts regions.
- *The budget.* Before the first `measure`: at most **18 regions in at most 3 zoom turns**. After the first `measure` *sent* (accepted or not), after each real build, a review and a refused `finish`: **8 more**, counted anew. Batch 1's first `measure` came after 3 to 15 regions and its first
  accepted table after 4 to 17, so 18 covers all 17 runs; 3 turns covers 16 of 17. The coverage gate can always be met: regions are shown past the budget while its count (6, 10 or 8) or its three different photos are missing.
- *Told ahead.* Every zoom turn before the first `measure` ends with how many regions and turns are left; the last one says that the next call is `measure`, joints and marks included, and names the two rules that refused every first table. A region over the budget is answered in words, no image, no cost of a crop. Three turns in a row of nothing but refused zooms end the round with what it has.
- *Room.* Without a passing build no zoom is shown that brings the request over 40 images (48 is "nearly full"; two builds' previews and the outline take 7).
- *"Nearly full"* is said only when a passing build exists (OC-29's lean rule), so it can no longer come before a `measure`, and no longer switches the gates off with nothing built. From 48 images without a passing build the line of §3.5 is said instead.

### 3.3 A review that ends in a verdict

- *Planned once, at its start,* from the round's calls and money: **two turns** (all zooms together, then the verdict) when `spent + 0.27 + kept <= budget`; else **one turn** (the verdict from photos and renders, no zoom) when
  `spent + 0.15 + kept <= budget`; else it is **not started**: the agent is told, nothing is paid, and `finish` needs no check. `kept` is 1.5 times the finish reserve: the finish and one rebuild. The measured price of two turns on Opus 5.6 is 0.21 to 0.26 USD.
- *Kept.* No later money check inside a review: a planned call may pass the round's budget by up to 0.50 USD; the product's cap, the monthly ceilings and the call cap hold. The last planned call is always sent with `tool_choice: none` and the line that it is the last. The reviewer's task says how many turns there are; the old text said four.
- *One repair.* An answer that is empty or not JSON, a cut-off answer, and a transient provider error each get one more call, once a review in all. That it was used is saved before the call is sent.
- *Acted on.* A verdict with differences comes with "one more build, then finish" in place of "finish now", which waits until that build is back. A verdict given without a zoom never escalates a round to Opus.
- *What can still end without a verdict,* logged as such: the model refuses, the product's cap, the call cap or a monthly ceiling is crossed in between, storage fails, the consent ends, or the repair fails too.

### 3.4 Calculator builds

A Python program that never writes `units(` cannot print a model. On all recorded Python builds this separates 4 of 4 calculators from every real program (count in §6).
- The system prompt and the first refusal say it: a build prints the model; the code fits the front camera from marks; arithmetic belongs in thinking or inside the program that prints the parts.
- The first one in a round runs (it is paid for already) and its output comes back with that line. **The next two are refused before they run**; after two refusals one runs again, so that a false alarm cannot hold a round.
- It is no build: the first real program still meets the first build's gates, and it is no failure that sends a round to Opus. One that prints a model after all is a build like any other.

### 3.5 Ending with the best passing build

- *Look-ahead.* An agent call is priced at its last prompt plus 40,000 tokens, at least 100,000 (OC-29's `leanLookAheadTokens`), not at 200,000.
- *A crossed monthly ceiling* with a passing build: the crossing is looked at once more after ten minutes (it counts what other runs have in flight), then the round finishes with that build (`forced: AI_BUDGET_EXCEEDED` or `VENDOR_BUDGET`) instead of waiting. A crossing inside a review ends only the review. Without one it waits, as today: there is nothing to finish with.
- *Something that passes, early.* Once a round, when 50 % of its budget is spent and no build passes, the agent is told to build the simplest complete version that passes, then refine (first rounds, after the first `measure`). 75 % still escalates a MODERATE round.
- Round budget, product cap and call cap already finish with the last passing build.

### 3.6 Materials: only what is general and cheap

- Regions are read for 8 materials instead of 4 (swatches stay at 4).
- The one materials question is also asked by itself when materials without a usable region cover 15 % of the surface or more. At most one `finish` turn, as before.
- One sentence: fluted or ribbed glass is a flat pane whose pattern comes from its name.

## 4. Append-only

Nothing edits an earlier message. New lines stand after the tool results of the turn they belong to. The tools, the system prompt and the effort are fixed for a round. The reviewer's `none` is not part of the prefix check (OC-31 §1) but empties the
messages cache once: about 4,500 tokens written again, 0.02 USD, in the price of §3.3. A zoom result with several images re-crops to the same bytes, each with its own sha. The mocked rounds run under the fake client's prefix check. `maxToolResultBlocks`, our own limit, goes from 16 to 32: twelve regions are 24 blocks.

**Rollback.** An older API reads `sc-5g` by its order, without its named rules, and drops `work.control`: other tools and another system prompt in the middle of a conversation. End or cancel every live `sc-5g` round first.

## 5. Tests

Unit tests of `agent-run-control.ts`; loop tests (mocked `converse`) for each rule, among them an agent that only zooms, a reviewer that only zooms, a reviewer that answers in prose, budgets at each threshold, four calculators, a ceiling crossed with
and without a passing build, 12 photos with 3 crops. New pins `AT_SC5G`; every older pin unchanged.

## 6. Offline gate (written before scoring)

`scripts/oc33-run-control-replay.ts` replays the 4 smoke runs and the 17 batch-1 runs under §3. **Counted:** calls the rules do not make, at recorded tokens, and the later calls' smaller cache reads. **Assumed:** the effort factor on output tokens (0.4 / 0.6 / 0.8), what a
rebuild after a new verdict costs, half of the thinking of a removed zoom turn moving into the `measure`, and the rest of M09's run. Each is printed apart.

1. Every review of a mocked round that starts ends in a verdict that parses, the zoom-only reviewer and every budget included; one that cannot be paid is not started.
2. No mocked round reaches "nearly full" before its first `measure`.
3. The counted part makes none of the 21 runs dearer. *(Architect review: count the added calls too.)*
4. After §3.2 no run has more than 18 regions or 3 zoom turns before its first `measure`, or a coverage minimum it cannot meet.
   4b. *(Added on the architect's advice, before scoring.)* Each recorded first `measure`, read again with only the regions the budget admits, gets at most one more "not zoomed for this part".
5. Calculators: 4 of 4 found, no false alarm on any recorded program.
6. Every pin of sc-3 to sc-5f is unchanged, and the existing tests pass unedited except for lists of versions and the two limits changed on purpose (32 blocks a result, 8 materials on a stored read).

The expected cost against P1's criterion (batch 1 + 0.06 USD) is reported, not a gate: it rests on the effort factor.

## 7. Not fixed here

- *M49's veins:* the pool has one black marble, strongly veined. It needs a quieter one, or a vein strength read from the photo.
- *M49's oak, paler and greyer than the photo:* the measured region is L\* 76, C\* 19 where the build declares a warmer oak; region choice and light, not run control.
- *A material without a region takes the library's default, not the declared colour* (M60's legs). A rule of step 2, chosen there; the repeat smoke shows whether it still happens now that all regions are read.
- *M19's region in a lamp's sheen* is left out although `sc-5f` asks for one out of it: only asked again now.
- Joints and marks stay optional. With room and gates back they are expected again; nothing forces them.
- *Effort and zoom budget change together.* If the repeat smoke loses shape, it cannot say which of them did it. Batch 1's zoom counts, which the budget allows, speak for effort.

## 8. Results (22 Dec 2026, no AI call)

| Gate | Result |
|---|---|
| 1 Reviews | **Pass** in the mocked rounds: a reviewer that only zooms, with 2 and with 1 turn, at the money's edges; prose, a zoom without the tool, a cut-off call, a timeout and an empty answer are each repaired. By construction: the fake reviewer obeys `none`, as the provider does. Not started above 0.67 USD spent (SIMPLE), 0.87 (MODERATE) |
| 2 "Nearly full" | **Pass**, by construction: it needs a passing build |
| 3 Not dearer | **As written, fails once the added calls are counted.** Six batch-1 runs are dearer by 0.018 to 0.026: the review's last call without tools writes its messages anew. M49 dresser +0.074: it now gets a verdict and a rebuild. The other 14 are cheaper or equal; batch 1 in all 20.32 to 19.70. Accepted: it is the price of a certain verdict |
| 4 Budget | **Pass**: at most 18 regions in 3 turns |
| 4b First `measure` | **Fails on one of 21**: batch 1's M09 asked for 9 regions in its first three turns (15 in five) and gets two more refusals. It was not told that it had three turns; `sc-5g` is. The rule was not moved. The other 20: none added |
| 5 Calculators | **Pass**: 4 of 84 recorded Python programs, all M09's |
| 6 Older versions | **Pass**: all pins of sc-3 to sc-5f unchanged |

**Expected cost per product** at effort `medium`, with a verdict and a rebuild in each. The first number is counted (recorded tokens, `high`); the range is assumed (0.4 / 0.6 / 0.8 of the output).

| Product | Smoke | Counted | Assumed | Batch 1 + 0.06 |
|---|---|---|---|---|
| M49 dresser | 0.93 | 0.62 | 0.53 / 0.62 / 0.70 | 0.46 |
| M60 | 0.91 | 0.65 | 0.54 / 0.62 / 0.71 | 0.54 |
| M19 | 1.16 | 0.87 | 0.68 / 0.81 / 0.94 | 1.44 |
| M09 | 1.69, no model | n/a | 1.44 / 1.71 / 1.97 (rest from batch 1) | 2.38 |

So **M49 and M60 will probably miss P1's cost bar**: about 0.22 USD of each is the Opus review, and batch 1's M49 had neither verdict nor rebuild. A Sonnet review (`PHOTO_MODEL_COST_MODE=lean`) would take about 0.10 off; not chosen here.

**Code review (22 Dec), applied.** No blocker. Fixed: refused zooms on both sides of a build no longer add up to "no progress"; a revision is never told to simplify the model it edits; words in a two-turn review's first turn no longer use up its repair; a verdict without zooms
does not escalate; a flagged program that does build is a build; the replay had left the moved thinking out of later cache costs (figures above are the corrected ones). Tests added for the rules that could be removed unnoticed. Still without a loop test: the 8 region materials, the 15 % question
(both have unit tests) and the 48-image trigger of the "make one that passes" line.

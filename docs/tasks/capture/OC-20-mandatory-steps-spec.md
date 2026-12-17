# OC-20: mandatory process steps for the DETAILED agent loop (prompt version `sc-3`)

Date 2026-12-14. Branch `feature/object-capture`, base `7be932578`. Line numbers are at that commit.
Source: `OC-18-model-study.md` §4 (C1–C12) and §6.1, which the owner accepted in full on 2026-12-14. That acceptance
includes the one change to the tier table of 2026-12-13 (OC-17 spec §17 item 55): **when Sonnet builds, the reviewer
runs on Opus at effort medium**.

Already in `7be932578` (prompt version `sc-2`, OC-17 spec §17 items 93–100), so not repeated here: C1 (rulers and the
coordinate frame), C6 (the two forma rules), and the main part of C9 (swatch guards checked when `finish` is called, with
feedback in words).

## 1. Version gate

- `PHOTO_MODEL_PROMPT_VERSION_DETAILED` becomes **`sc-3`** (`runner-rules.ts:49`). New DETAILED runs are enrolled with
  it (`photo-model.service.ts:339`). A run keeps the version it was enrolled with, for all its rounds.
- `agent-loop.ts:418` currently reads `sc2 = promptVersion === CURRENT`. Bumping the constant would turn `sc-2` off for
  runs already enrolled with `sc-2`, so this is replaced by two predicates:
  - `sc2(run)`: the version is `sc-2` or `sc-3`;
  - `sc3(run)`: the version is the literal `sc-3` (`PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC3`), never the moving current
    version, so a later `sc-4` does not silently inherit or drop these steps.
- Everything in this spec runs only when `sc3(run)` is true. That includes the reviewer's model, the new tool, the new
  texts, the gates, the reserve and the new build-report keys.
- `sc-1` and `sc-2` runs keep their texts byte for byte. A committed test (`agent-prompts.versions.spec.ts`) holds
  sha256 hashes taken from 7be932578's `agent-prompts.ts`: system prompt, both tool sets, reviewer tools and task,
  revision texts, and the tool-result lines. They also keep their behaviour: no gate, the same reviewer model, and the same `work` keys.
- The prompt builders keep their signatures and gain trailing arguments: `sc3 = false` (`agentTools`,
  `agentSystemPrompt`, `reviewerTaskText`), and `revision = false` for `agentSystemPrompt`.

## 2. The steps

**How each step is enforced:**

- **G** (hard gate): the tool use is refused, and its result names exactly what is missing.
- **A** (automatic check): code computes a fact and states it to the agent or the reviewer.
- **P** (prompt rule): a line in the system prompt or a tool's text.

**Rules that apply to every gate (G):**

- **Bounded per gate:** each gate refuses at most `AGENT_GATE_MAX_REFUSALS` times in a round: coverage 2, measure 3
  (a rejected `measure` table counts as one), units 2, check-first 2, verify 2, evidence 1, no-swatch 1, stability 1.
- **Bounded in all:** all gates together refuse at most `AGENT_GATE_TOTAL_REFUSALS` = 6 times in a round. Every
  refusal is one paid agent call, so this caps what the gates can cost. (OC-21 raised it to 8; the owner approved 8 per
  round on 2026-12-14, see `OC-21-fixes-spec.md`.)
- After a bound is reached, the tool use is let through, and `bypassed[gate]` counts each such let-through.
- **Never near the end of a round:** no gate refuses once the agent has been told to finish (the E4 line or the budget
  line), once `budgetWarned` is set, or when `callCap − roundCalls ≤ AGENT_FINISH_NOW_CALLS`. This is the same
  "near the end" rule as `7be932578`'s swatch refusals (`agent-loop.ts:858`). Also none once a round has used half its
  call cap without a build (`AGENT_GATE_NO_BUILD_SHARE`). A gate therefore never costs a round its own finish. Forced
  finishes (`finishOrFail`) pass no gate.
- **Refused builds are not builds:** they are not written to `buildLog` and do not raise `work.builds`, so they never
  fire the escalation trigger `BUILD_FAILURES`.
- **Recorded:** `work.gates.refusals` and `work.gates.bypassed` (counts per gate) go into `build_report.gates`.
- **First rounds only:** the coverage (C2), measurement (C3) and check-before-finish (C7.1) gates apply only to first
  rounds. A revision round (part A5) edits a program that already passed, has 16 calls and 1 check, and is told to zoom
  only where the request needs it. It keeps the reviewer model (C7.3), the units gate (C5), the size rule (C4), the
  reserve (C10), the verify-before-apply gate (C8), and the stability check (C11, skipped when the floor parts are the
  base's). The C2 evidence check and the C9
  no-swatch refusal are also first-round only, and a revision round is offered no `measure` tool.

### C2. Zoom coverage before the first build (G)

- The `zoom` tool takes an optional `part` ("which part you are measuring"). Only the `sc-3` tool text has it
  (`zoomTool`, `agent-prompts.ts:40`).
- **`work.gates.zooms`** is the agent's zoom log, not the reviewer's:
  - `n` (count), `photos` (distinct photos), `parts` (`{part, photos[]}` for labelled zooms; labels must match
    printable ASCII of 1–64 characters, at most 64 labels), and `after` (the check number current when the newest zoom
    was made).
  - It is updated in `commitTurn` from the turn's answered zoom results, and never inside `zoom()`, which the reviewer
    shares and which runs again on a replay.
- **The gate** sits in `agentTools`, in the `build` branch (`agent-loop.ts:831-837`). The **first** build of a first
  round is refused until the logged zooms add up to at least `minZooms`, in at least `min(3, photos in the set)` different
  photos. Only zooms of earlier turns count: zooms asked for in the build's own turn have not been seen by the agent
  when it writes the build.
  - `minZooms` is a new field of `AgentTier` (`agent-tier.ts:21-31`): SIMPLE 6, MODERATE 10, COMPLEX 8, escalated 8.
  - The refusal names the count, the photos seen so far and how many are missing.
- **At `finish`** (A, refused once): each part's evidence photos must include at least one photo that was zoomed with a
  label matching that part.
  - Loose match (`sameLoosely`): either name contained in the other (lower case, letters and digits only, a trailing
    plural `s` or a digit dropped), or one name's words all among the other's, with side abbreviations spelled out
    (`door_l` matches "left door", `leg_fl` matches "front left leg"). Members of a merged part count for it.
  - Labels are written before the script names its parts, so this check refuses only once. The refusal lists the parts.
- **Cost:** about 6 more zooms on Sonnet, in one or two calls: +0.03–0.05 USD. Opus already zooms this much.

### C3. A measurement table before the first build (G + A)

- **The `measure` tool** is offered only in an `sc-3` first round, from the round's first call, and is never added later
  (tool definitions are fixed for a round, item 57). Its input:
  - `scales: [{photo, known: "W"|"D"|"H", px, mm_per_px}]`
  - `parts: [{part, top_width_mm, bottom_width_mm, height_mm, z0_mm, photos: [int], single?: bool}]`
  - `profiles: [{edge, length_mm, photos: [int], points: [[along_mm, depth_mm], …]}]` (may be empty)
- **What the code checks** (pure, in `agent-gates.ts`; `parseMeasureInput`):
  - every photo named by a part or a profile has a scale;
  - each scale is self-consistent: `declared(known) / px` is within 5 % of `mm_per_px`, and `px` is at most the photo's
    diagonal;
  - every part has both widths above 0 and at least two different photos, or `single: true` (the reviewer is told
    which parts are single-photo);
  - no width is above the footprint's diagonal `hypot(W, D)` by more than 2 % (+10 mm), so diagonal braces and rails
    pass;
  - stacking: the highest top, `max(z0 + height)`, is H within `max(10 mm, 2 %)`. The lowest `z0` is within the same
    tolerance of 0. No part goes above H. These rules hold for parts placed side by side as well as stacked;
  - each profile has 8–200 points that cover at least 80 % of its `length_mm`;
  - bounds: 64 parts, 16 profiles, 64 scales.
- **Answer:** `Measurements accepted: …` or `Measurements not accepted:` followed by a list. The answer is computed
  from the input, the photo sizes and the declared size alone. That lets it be recomputed with the same bytes in
  `turnResults` when the turn is committed after a build or a check.
- **At most one per turn**, but not exclusive with build, check or finish. It may share a turn with a build: the
  table is decided first, so a build in the same turn sees it. A second `measure` in the same turn is answered "one
  measure per turn".
- **The gate:** the first build of a first round is refused without an accepted table. A later accepted table replaces
  the earlier one. A rejected table counts as one of the measure gate's 3 refusals, so three rejected tables release the
  first build.
- **Stored** in `work.gates.table`: scales and part rows as numbers and validated names; profiles as counts only (their
  points stay in the transcript).
- **After each build (A):** the build result lists the table rows whose part's z-range differs from `z0_mm` or
  `height_mm` by more than `max(10 mm, 10 %)`, and the rows for which the build has no part. Widths are not compared,
  because a part's box spans every instance (four legs). These are information lines, not refusals.
- **To the reviewer (A):** the table rows go into its task. The table is also stored in `build_report.measurements`.
- **Cost:** 1.5–3 k output tokens once: Sonnet +0.02–0.03 USD, Opus +0.03–0.06, plus one call per refused table.

### C4. The declared size is ground truth (P + A)

- **P:** an `sc-3` system-prompt line: "If your measurements do not add up to the declared size, your reading of the
  perspective is wrong: measure again in a straight-on photo. Never scale one axis to fit."
- **A:** C3's stacking check enforces it.
- **A:** in `endCheck` (`agent-loop.ts:1228`), the reviewer's differences whose `part` is the overall size, height,
  width, depth, proportions or dimensions (`isOverallSizePart`) are dropped. Words that name the product itself
  (table, product, model, item, of, the) are ignored, so "table height", "total height of the product" and "Height
  (overall)" are dropped, while "leg height" stays. This happens before the agent sees the
  answer and before `reviewDifferences` counts it for escalation. When something is dropped, the answer is re-serialised
  as JSON.
- **Cost:** none.

### C5. Unit gate for forma (G)

- `build` with `language: "forma"` and no `units("mm")` line is refused before the worker round trip.
- A gate like the others (`units`): at most 2 refusals, within the total of 6, and none near the end of a round.
- Python output is still checked by the worker and by `geometryCheck` (`agent-checks.ts:212-217`).
- **Cost:** it saves a build round trip when it fires.

### C7. A check before finish, by a reviewer held to coverage (G + A)

1. **The gate (first rounds):** `finish` is refused until `checksUsed ≥ 1` **and** at most one passing build came after
   the build the last check reviewed (`work.gates.checkedBuild`, set in `startCheck`).
   - The gate is released when no check is left (`checksUsed ≥ tier.checks`), so a SIMPLE round that checked build 1 and
     then rebuilt twice can still finish.
   - A review answered "review unavailable" still counts as a check, as it did before.
2. **A part-by-part reviewer (A):** the reviewer's task (`reviewerTaskText`, `sc-3`) carries the checked build's parts
   with their boxes and C3's table rows. Its answer shape becomes
   `{"parts":[{"part","verdict":"ok"|"differs","photos","evidence"}],"missing":[],"invented":[],"differences":[…]}`.
   - It is asked once more (one extra reviewer call, `check.asked`) when the answer skips a part, or when it zoomed fewer
     regions than `min(parts, 8)`.
   - It is not asked again when the reviewer's 8 calls are used up, or when the reserve (C10) stops it.
   - What escalation counts (`reviewCount`): the number of differences, or the number of distinct parts named by
     `differs` verdicts, `missing` and `invented` (loosely matched), whichever is larger. A part named in both places is
     counted once. So the stronger reviewer does fire `REVIEW_DIFFERENCES`, without double-counting.
   - The agent's copy of the answer (`agentReviewCopy`) puts `differences` first, then `missing`, `invented` and only
     the `differs` verdicts. `ok` verdicts are dropped. This keeps what matters inside the 8 000-character cut.
3. **The reviewer's model (A, the owner's tier change):** `AgentTier` gains `reviewerModel` and `reviewerEffort`:

   | Tier | Builder | Reviewer (`sc-3`) | Reviewer (`sc-1`, `sc-2`) |
   |---|---|---|---|
   | SIMPLE | Sonnet 5.5 high | **Opus 5.5 medium** | Sonnet 5.5 high |
   | MODERATE | Sonnet 5.5 high | **Opus 5.5 medium** | Sonnet 5.5 high |
   | COMPLEX | Opus 5.5 high | Opus 5.5 high | Opus 5.5 high |
   | MODERATE after escalation | Opus 5.5 high | Opus 5.5 high | Opus 5.5 high |

   - `check()` (`agent-loop.ts:1203`) calls `converse(run, 'capture-review', reviewerTier, …)`, where
     `reviewerTier = sc3(run) ? {...tier, model: tier.reviewerModel, effort: tier.reviewerEffort} : tier`.
   - `callEntry` records the reviewer's own model and effort.
   - **Model gate confirmed:** `assertAiModelPriced(model, 'capture-review')` (`ai.client.ts:698`) passes Opus 5.5,
     which is priced and not in `AI_PRICED_NOT_APPROVED` (`ai-pricing.ts:44`). The converse envelope accepts
     `model: 'claude-opus-5-5'` (`ai.client.ts:889`) and effort `medium` (`:885`). There is no config change.
   - A test (`ai.client.converse.spec.ts`) sends the reviewer's request through the real `AiClient.converse` with a
     mocked SDK. The request reaches the
     SDK with Opus and `output_config.effort: 'medium'`, and is booked as a `capture-review` row on Opus.

### C8. Verify a reviewer claim before applying it (G)

- When a check's counted differences are more than 0, `work.gates.claims = {j, count}` is set in `endCheck`.
- The next build is refused unless a zoom was made in a turn after that review and before the build's turn
  (`zooms.after ≥ j`). A zoom in the build's own turn does not count, because the agent has not seen it.
- The build tool (`sc-3`) takes an optional `responses: [{difference, action: "apply"|"reject", photo}]`. The counts of
  apply and reject are stored on that build's `buildLog` entry; the text is not.
- `claims` is cleared when the next build passes the gates and is sent to the worker, whatever that build's result.
- **Cost:** 1–3 zooms and one more call: under 0.04 USD on Sonnet.

### C9 (rest). A patterned material without a swatch (G, once)

- An `sc-3` first-round `finish` is refused once (`noSwatch`) when it gives no swatch for a build material whose name
  says wood, veneer, fabric, leather or stone (walnut, oak, ash, beech, teak, velvet, linen, bouclé, marble, travertine,
  and so on).
- To keep a flat colour on purpose, the agent lists the material in `plain`. This is a new optional `finish` field, read
  only for `sc-3` and not stored.
- A material whose swatches the guards already refused in this round (`work.swatchWarned`) counts as plain. The
  refusal's advice told the agent it may leave such a swatch out.

### C10. Finish reserve and stop rules (A)

- **The reserve:** before each reviewer call (`check()`, before `note`), round spend is read from the ledger
  (`roundSpend`). The call must leave the reserve whole:
  - the first call of a check needs `budget − spent ≥ finishReserveMicroUsd + reviewStartMicroUsd`;
  - later calls, and the re-ask, need `finishReserveMicroUsd + reviewCallMicroUsd`.
  - Otherwise the review ends with `TEXT.reviewUnavailable`, or keeps its first answer when it was being asked again.
  - New `AgentTier` fields: `finishReserveMicroUsd` (about two agent calls at the builder's price: 0.12 USD on Sonnet
    tiers, 0.30 on Opus tiers); `reviewStartMicroUsd` / `reviewCallMicroUsd` 0.15 / 0.08 USD for an Opus medium
    reviewer and 0.20 / 0.12 for Opus high.
  - A read that fails does not stop the review. The round's own budget still stops every call in `note`.
- **The split-solids hint:** after two consecutive builds that fail with the same forma error class (`NON_MANIFOLD`,
  `EXPECTED_MESH`, `EMPTY` or `OTHER`, kept as `buildLog[].errorClass`) in a round that cannot escalate (SIMPLE,
  COMPLEX, or already escalated), the build result adds one line, once per round: build the failing part as separate
  overlapping solids.
- **Minimum builds before finish:** not added. OC-18 §4 C10 advises against it; C7 is the floor.

### C11. Hidden symmetric parts and stability (P + A + G)

- **P:** "A hidden counterpart of a visible symmetric part (back legs) is modelled by symmetry; say so in the summary."
- **A:** `stabilityCheck(report)`. The centre of the model's box must lie inside the convex hull of the footprints of
  the parts whose bottom is within 2 mm of the floor, with a 5 mm tolerance. A failure becomes a line in the build
  result.
- **G:** the same failure refuses `finish`, once (`stability`, bound 1). The line adds: "If the photos show the product
  like this (a weighted base, wall-mounted, hanging), say so in the summary and finish again." An arc floor lamp is
  flagged once and then finishes.
- The check is kept out of `geometryCheck` and `passed`, so a false positive can never leave a round without a passing
  build, and a forced finish ignores it.
- A revision whose floor parts are the base's (same names, each within 5 mm in x and y; `sameFloorParts`) skips it.

### C12. Batch the zooms (P)

- "Ask for all the zooms you need for one part in one turn (up to 12)."

### Prompt (P) summary for `sc-3`

- **System prompt:** C4, C11 and C12. In a revision round, the measure line and the check-required line are left out,
  because those gates are off there; the zoom, verify, size and symmetry lines stay. Step 1 says to call `measure` with the table before the first build. Step 3 says
  `check` is required before `finish`, and that a zoom is needed between a review and the build that applies it.
- **Tools:** zoom has `part`; build has `responses`; finish has `plain`; `measure` is added.
- **Reviewer task:** the part list, the table, and the per-part answer shape.

## 3. State, resume and the transcript

- `work.gates` (`GateState`) is parsed field by field in `detailedWorkOf` through `gateStateOf`. It holds closed shapes
  only: names that match the NAME pattern, integers and finite numbers, all with bounded lengths.
- `work.check.asked` and `work.check.parts` (the checked build's part names) are parsed in the same way. A row whose
  `gates` does not read is dropped to the empty state, not refused: the gates are bounded nudges, and an empty state
  only makes them refuse again within their bounds.
- `gates` is written only through the turn's `change` in `commitTurn`, the `waiting` work in `startBuild`, or the
  `next` work in `startCheck` and `endCheck`. That way a yield, a lost claim or a replay re-derives nothing.
- Each tool use is still answered exactly once. `measure` is answered in `turnResults` on all three paths (AGENT,
  AGENT_BUILD and AGENT_CHECK) from its own input.
- **New `build_report` keys** (`sc-3` only, closed shapes):
  - `gates: {refusals, bypassed, zooms, zoomedPhotos}`;
  - `measurements` (the table's part rows and scale count);
  - per build: `errorClass` and `responses`.

## 4. Interaction with tiers, caps and escalation (`agent-tier.ts`)

- **Caps unchanged:** call caps, check counts and budgets are not changed, because those are the owner's numbers.
  - Every refusal is an agent call inside the call cap, so the cap and the round budget still bound the round.
  - Per-gate bounds, the total of 6 and the near-end rules keep refusals from reaching the cap.
  - Worst case: 6 refusal calls in a round, about 0.17 USD on Sonnet or 0.50 on Opus. In practice it is 0–3.
- **Escalation:**
  - Refused builds never count as failed builds.
  - The CALLS (75 %) and BUDGET triggers can fire sooner when gates add calls before the first passing build, so a
    Sonnet round that cannot satisfy the gates goes to Opus as intended.
  - REVIEW_DIFFERENCES now counts the per-part verdicts (C7.2).
- **Tools fixed for the round:** the `sc-3` tool set is chosen from the version and from whether the round is a
  revision, never from its state. Escalation still announces its extra check in text only.
- **Escalated rounds:** an escalated MODERATE round's reviewer is Opus high (`AGENT_ESCALATED_TIER.reviewerModel`).
  Opus caches are per model; the reviewer's conversation is new for every check, so a reviewer on a different model
  breaks no cache. Its first call writes its own cache, as a Sonnet reviewer's did.

## 5. Cost impact (per product, from OC-18's measured unit costs)

| Tier | `sc-2` (measured) | `sc-3` (estimate) | What changes |
|---|---|---|---|
| SIMPLE / MODERATE (Sonnet builder) | 0.19–0.35 USD | 0.45–0.60 USD | +zooms 0.03–0.05, +table 0.02–0.03, +mandatory check with an Opus medium reviewer 0.10–0.20 (a Sonnet reviewer was 0.09), +verification zooms ≤0.02, refusals 0–0.10 |
| COMPLEX (Opus high) | 0.82–1.50 USD | about the same, +0–0.10 | already zooms, checks and verifies; the table adds 0.03–0.06 and the batch-zoom line saves about that |
| Escalated MODERATE | 1.0–1.6 USD | +0.2–0.4 USD | the Sonnet part before the escalation now pays for the gates and an Opus medium review, and the escalated part adds an Opus high review |

- All estimates stay under the tier budgets (0.80, 1.20, 3.00 and 3.20 USD) and the 6 USD product cap.
- SIMPLE's budget raised from 0.80 to 1.00 USD (owner 2026-12-14) so the gates and the mandatory review hold in costly rounds; `gates.bypassed`
  records how often a gate gave way, and that data will inform the answer.
- The Opus medium reviewer costs more per call than Sonnet but makes fewer calls. Measured: 0.095 USD for two calls on
  the armchair.

## 6. Files

- `apps/api/src/photo-model/agent-gates.ts` (new, pure): `GateState` and `gateStateOf`, `parseMeasureInput` and its
  answer text, `measureDeltas`, `coverageGap`, `evidenceZoomGaps`, `stabilityCheck`, `isOverallSizePart`,
  `dropOverallSizeDifferences`, `reviewCount`, `agentReviewCopy`, `reviewerAnswerGaps`, `formaErrorClass`,
  `patternedWithoutSwatch`, `sameLoosely` and `nameTokens`, and `sameFloorParts`.
- `agent-tier.ts`: `minZooms`, `reviewerModel`, `reviewerEffort`, `finishReserveMicroUsd`, `reviewStartMicroUsd` and
  `reviewCallMicroUsd` on every row, and `reviewerTierOf`.
- `agent-prompts.ts`: the `sc-3` texts, the `measure` tool, and `AGENT_TOOL_NAMES` (with `measure`).
- `agent-loop.ts`: `sc2` and `sc3`, the gates, the reviewer model, the reserve, `commitTurn`'s zoom log, `detailedWorkOf`,
  and the build report.
- `runner-rules.ts`: `sc-3`, `PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC2` and `PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC3`.
- **Tests (no paid call):**
  - `agent-gates.spec.ts`: the pure rules;
  - `agent-prompts.versions.spec.ts`: the `sc-1` and `sc-2` hashes;
  - `photo-model.runner.detailed.spec.ts` "OC-20" (14 cases):
    - C2, C3 and C7 in one round across yields: same-turn zooms do not count, and the Opus medium reviewer is asked
      once more;
    - C4 and C8, where a zoom in the build's own turn does not count;
    - escalation from part-by-part verdicts, after which the reviewer is Opus high;
    - C5 and the bounds: per gate, the total of 6, and the call count;
    - rejected tables counted against the measure bound;
    - no refusal near the end of a round, or after half the calls without a build;
    - the C10 reserve, on the first reviewer call and on a later one;
    - C11, C2 and C9 at finish, refused once;
    - the C10 split line on COMPLEX;
    - an `sc-3` revision round;
    - a refused swatch counting as plain;
    - a forced finish when the budget is spent;
    - an `sc-2` run beside an `sc-3` run;
  - `ai.client.converse.spec.ts`: Opus medium accepted for `capture-review`;
  - `photo-model.controller.spec.ts`: moves to `sc-3` on purpose.

## 7. Left open

- SIMPLE's budget is 1.00 USD (owner 2026-12-14).
- Fable as a reviewer or as a second escalation (OC-18 §6.2): not in scope.
- A paid three-product run on `sc-3` (Sonnet tiers), about 1.5–2 USD, to confirm the estimates. This is the owner's
  call.

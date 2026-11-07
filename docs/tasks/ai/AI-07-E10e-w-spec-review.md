# AI-07 E10e-w spec — independent architect review

Reviewed: `docs/tasks/ai/AI-07-E10e-w-spec.md` (draft), against the working tree of `feature/ai-assistant` on 2026-11-01.
Evidence read: `AI-07-E10e-P2-diag.md` §1, `AI-07-E10-spec.md` §4.6. Cost $0: no API calls, no source edits, nothing under
`apps/api/test/live/eval/out/` touched. The scratchpad `sim.py` numbers (§5.1) were not re-run; they agree with the diag's
per-cell table (15 `pencere` A3 `NO_FIT`, `kapi` slots fit).

## Verdict

**Approve with changes.** The rule itself is right: an opening slot is planned only when `named`, enforced in the pure
`planSlots` after the merge and before the cap, quota and id minting. Silent reporting (D1) is right as well. Two items must
be fixed in the spec before implementation:
- F1: the `metaOf` fix misses post-w1 captures.
- F3: the test-churn list misses the web contract fixture.

F2 does not block a local w1 commit. It should gate the push of w1, not only w2.

## Claims verified (correct)

- `layerOf` returns DOOR for `kapi` and WINDOW for `pencere` (`vocabulary.ts:156-158`). `kornis` is excluded
  (`vocabulary.ts:129`).
- `isItemSlot` is at `slots.ts:60-61`. The pinned skip is at `:93`. `named` is computed for objects only (`:105`) and ORed on
  merge (`:118`). The kept loop starts at `:130`, the cap at `:141`, the quota at `:150-171`, minting at `:175`, the expansion
  test at `:177` and the expansion at `:181-191`. Dropped ids continue from `kept.length + 1` (`:201`).
  - Removing slots inside the kept loop keeps the ids contiguous, as the spec says.
- `named: z.boolean()` is required (`stages/brief.ts:20`). The kind is printed as `object` (`:103`). The named rule is at
  `:130` and the door/window sentence at `:132`. `BriefTrimStats` is at `:64`.
- `pipeline.ts:355` is the PLACE_ONLY guard, `:376` the `planSlots` call and `:381` the observer. `unitBudgets` only funds
  `present` layers (`budget.ts:121-133`), so the `openings` share rescales automatically.
- `planSlots` has exactly three callers: `pipeline.ts:376`, `run-cell.ts:152` and `density-sim.ts:83`.
  - There is no re-plan path for stored receipts or alternatives, so old receipts are unaffected.
  - `layout-replay.ts` never calls `planSlots` directly. It reaches it only through `metaOf`.
- The brief cache key (`replay-ai.ts:57-62`) covers the prefix, schema, messages and repeat, and never `config.hash`. A
  byte-identical prefix therefore keeps every `e10e-*` cache entry valid. `AI_EVAL_CACHE_ONLY=1` fails on a miss
  (`run-cell.ts:60`), which is a hard proof that no paid call can happen.
- The opening products are not in the eval `essentials` of any brief file. Coverage of essentials is therefore unaffected.

## Findings

### F1 — High — `metaOf` cannot find the brief of a post-w1 capture at all

**Where.**
- `density-sim.ts:66` indexes each cached brief by `keyOf(brief.slots.map(category))`.
- `density-sim.ts:79` looks it up by `keyOf(core.slots.map(category))`.
- `keyOf` is at `:40`.

**Scenario.** After w1, a cell's brief plans an unnamed `pencere`. The rule removes it silently: it is in neither
`plan.slots` nor `plan.dropped`, so `core.slots` has no `pencere`. The cached brief still has it, so its key contains
`pencere` and the core's key does not. The lookup returns no bucket, and the match is `none`. That happens before any
`NAMED_ONLY`/`ALL` plan is tried.

The spec's §6.4 fix (a `PlanInput.openings` mode with an `ALL` fallback) only handles pre-w1 captures, whose key still
contains the opening category. Every post-w1 corpus that needs `--importance`, `--density` or `--capacity` would lose its
affected cells to `none`:
- `e10ew-*`;
- the next paid re-buy;
- `capacity-calibrate.ts:140` (`calibrationRows`).

**Fix.**
- In the `BriefIndex` constructor, register each brief under two keys:
  - all of its categories;
  - its categories without the unnamed opening slots, using the same `isOpeningCategory` and `named === true` test as
    `planSlots`.
  - De-duplicate the briefs per key.
- `metaOf` then tries `NAMED_ONLY` first, then `ALL`, per brief, as the spec proposes. Report how many matches came from the
  legacy mode, so a fallback is never silent.
- Add a test: a post-w1 capture (the brief has an unnamed `pencere`, the core has none) matches `exact`. Keep the spec's
  pre-w1 test as well.

### F2 — Medium (a pre-push gate) — w1 alone can turn today's "probably served" request into a silent miss

**Where.**
- `stages/brief.ts:130`: "asks to **add** ... not one they already have".
- `room-summary.ts:53-74`: the room summary lists every door and window to the model.

**Scenario.** A user writes "kapıyı değiştir". Before w1, the model's unnamed `kapi` slot was planned anyway, so the user
likely got a door. After w1, the slot survives only if Haiku sets `named: true` for a door it can already see in the room.
The current prompt's own wording ("add", "already have") pushes it toward `false`. The precision evidence (0 of 23 falsely
named) says nothing about this case. The removal is silent (D1), so neither the user nor the eval sees the miss: no eval
brief asks for openings.

w1 therefore trades a measured precision problem for an unmeasured recall regression that hits exactly the users who asked.
The orchestrator's plan ("w1 at $0, probe later with w2") defers the only evidence about it.

**Fix.**
- Split the §5.3 probe. Its **current-prompt arm** (24 calls, about $0.04) changes no prefix and no cache, so it can run on
  its own at any time.
- Make it a gate for pushing w1, not for committing it:
  - if positive recall is ≥ 11/12, w1 ships alone;
  - otherwise w2 becomes required before push. In that case the w2 arm of the probe and the brief re-buy are bundled as
    planned.
- Record the result in the w1 validation doc.

### F3 — Medium — the test-churn list (§6.1) misses the contract fixture and two eval specs

**1. `propose/__fixtures__/contract-fixture.ts:29,40`.** The contract fixture's brief has `kapi` and `pencere` with
`named: false`.
- The pipeline generates the committed `apps/web/src/editor/ai/__fixtures__/proposal.full-room.json` from this brief, and the
  web `aiTestKit.ts` consumes it.
- `contract-fixture.spec.ts:17-20` fails on any drift.
- `contract-fixture.spec.ts:38-43` asserts the E6f `pencere` `NO_FIT` resize suggestion.
- Under w1 all door and window rows, and the resize suggestion, vanish from the API and web contract.

Fix: set `named: true` on those two slots.
- The helper already defaults `mustHave: true`, and `named` is not in the response.
- The committed JSON should therefore stay byte-identical. Make that an explicit gate: no `UPDATE_AI_CONTRACT_FIXTURE=1`, and
  the web tests untouched.

**2. `eval/support.ts:23` `briefOut`.** It has `kapi` and no `named` field. It is shared by `pipeline.spec.ts`,
`eval-run-cell.spec.ts`, `eval-score.spec.ts` and `eval-layout.spec.ts`.
- `kapi` is last, so the ids do not move.
- The 0.08 openings share does rescale, so price and budget assertions can shift.
- Fix: decide per test whether it gets `named: true` (keeping today's behaviour) or asserts the removal.

**3. `eval-run-cell.spec.ts:125`.** `expect(out.cell.briefTrim).toEqual({ slots: 2, style: 1, accents: 0 })` breaks once
`openings` is added. Update it to include `openings: 0`.

### F4 — Medium — the "prefix snapshot unchanged" gate (§6.3, §8) does not exist

**Where.** `stages.spec.ts:19-35` snapshots the provider **schemas** only. The prefix tests (`:37-60`) check content, not
bytes.

**Scenario.** An implementer adds a helper import or reorders text in `stages/brief.ts`. The prefix changes and every cache
entry misses. The test suite stays green, and only the `CACHE_ONLY` run fails, late.

**Fix.** Add an explicit assertion: `sha256(briefPrefix())` equals the brief prompt hash recorded for the `e10e-*` runs
(`promptHashes`, `config-hash.ts:36`).
- In w1 it must stay equal.
- w2 updates it deliberately.
- The `CACHE_ONLY` run with zero misses stays as the operational proof.

### F5 — Medium — what the $0 measurement can and cannot show; metric restatement

**What it measures.** `AI_EVAL_MODE=candidates` with `CACHE_ONLY` is valid for A3, because the cache keys are unchanged
(see "Claims verified"). It measures:
- the opening queries removed;
- `briefTrim.openings`;
- the A3 `NO_FIT`/`NO_MATCH` counts;
- the candidate lists, including any change from the about 5% budget rescale.

**What it does not measure.**
- A3b `minimumTotal`, `enforceBudget` and `BUDGET_TOO_LOW`;
- the proposal totals;
- the solver result of the 9 affected cells, where the rescale can change picks and so the layout;
- the "hard `NO_FIT` 23 → 8" figure. It is a simulation: correct for the 15 pre-solver rows, but it assumes no knock-on effect.

**Metric shift.** Removing failing opening rows raises `slotCoverage` and `layerCoverage` in the affected cells, because
`score.ts:12` counts DOOR and WINDOW as finish layers (`:106`). `budgetFit` moves with the removed door prices. These are
artefacts of the rule, not quality gains.

**Fix.**
- D3 and the w1 validation doc label 23 → 8 as "simulated (A3 removal)".
- Any comparison of w1 cells with `e10e`/`e10ec` restates coverage, score and `budgetFit`, or leaves out the 9 affected cells.
- The solver and budget effects are confirmed in the next paid propose run.

### F6 — Low — slot ids shift in affected briefs; pair by content, not id

**Scenario.** A brief has `[kanepe, pencere(unnamed), hali]`.
- Before w1: `s1`, `s2-o*`, `s3`.
- After w1: `s1`, `s2`, so `hali` moves from `s3` to `s2`.

The function stays pure and deterministic, so this is not a determinism problem. `layout-replay --expect-identical` is
unaffected: it replays captured solver inputs and reaches `planSlots` only through `metaOf`. Stored receipts are never
re-planned.

The §5.2 check "every non-affected cell has byte-identical candidates" is still sound. However, the per-slot diff of the 9
affected cells must pair slots by `(category, surfaceTarget, openingId)`, not by `slotId`. Otherwise every later slot reads
as "changed".

### F7 — Low — make the §5.2 counts exact

The gate says "14 hard / 2 v on the captured cells; cells without a capture may add more". That gate cannot fail.

Fix: before the run, compute the expected `omittedOpenings` per cell with a scratch script. Run every cell's cached brief
through the same rule; the brief cache is keyed by cell and repeat. Then require an exact per-cell match. Take the "9 affected
cells" from that list rather than from the captures, since 2 of the 486 captures are ambiguous.

### F8 — Low — line references and typing details

- **`propose.types.ts:195-200` does not exist.** The file has 124 lines. The `TOO_MANY_SLOTS` and `BED_HAS_HEADBOARD`
  precedents are at `propose.types.ts:18-23`.
- **`pipeline.ts:584-585` is not the A3 query.** The query wrapper is at `:575`. The E6f any-size query is at `:626-636`, not
  `:628-635`.
- **`pipeline.ts:354` declares `plan` with an inline type** `{ slots; dropped; share }`. Reading `plan.omittedOpenings` at
  `:381` will not typecheck. Change it to `SlotPlan`, with `omittedOpenings: 0` in the default value, next to the
  `EMPTY_PLAN` change.
- **`isOpeningCategory` "follows automatically" only partly.** `layerOf` hard-codes the slugs, so a new opening category still
  needs a `layerOf` edit. The candidate opening-fit path also keys on `openingKind`. Reword the claim.
- **Add `capacity-calibrate` (`capacity-calibrate.ts:140`) to the `metaOf` gate.** Its rows over the frozen corpora must be
  unchanged, which protects the frozen `CAPACITY_RULE` evidence.

### F9 — Low — production observability of the recall risk

D1 silent is the right UX, but the production miss stays invisible after deploy.

Fix: emit a content-free server metric or log field (`omittedOpenings` per proposal). Optionally add a boolean "the brief text
mentions kapı/kapı-/pencere/door/window". This is a **monitoring** signal only, never a decision input. It keeps the rejected
lexical check out of the decision while still flagging likely misses. No text is logged, so there is no privacy cost.

## Assessment of the questions asked

**Opening definition.** Correct: DOOR/WINDOW from `layerOf`, one helper, and `perde`/`stor` (TEXTILE) untouched. `perde`'s
`NO_WINDOW` check comes after the new line, but it is independent of it.

**`named` + pinned as the "asked" signal.** It is the right signal for w1.
- It is already required in the schema, merged by OR, and set by the same model call. There is no schema change, and the
  Haiku limits (0 optional, 0 unions) are preserved.
- `mustHave` without `named` is correctly excluded.
- PICK_ONLY shares the brief, so the same rule applies. PLACE_ONLY has no brief.
- Existing room openings are not slots.
- A user-pinned door is skipped at `:93`, before the rule, so it is unaffected. (A pinned door's `p<i>` slot has no
  `openingId`; that is pre-existing and out of scope.)
- Replayed receipts are never re-planned.
- The weak point is the semantics of "replace" (F2), not the signal.

**Placement.** Removing after the merge and before the cap, quota and minting is right.
- An unasked opening cannot take a cap seat or create an id gap.
- The budget rescale is the intended "no money for nothing" behaviour.
- The id shift in affected briefs is harmless for determinism, receipts and `--expect-identical`. It needs only F1 and F6.

**`metaOf` legacy option.** It is needed, but as written it is incomplete (F1). Without a mode report, a silent fallback hides
which era a capture came from.

**Test churn.** Moderate. Add the contract fixture, `eval/support.ts` and the run-cell `toEqual` (F3). The contract fixture can
stay byte-identical, and should.

**D1 silent vs reported.** Agree: silent. Reporting would show a line for something the user never wanted, on almost every
proposal. A side benefit: today a FULL_ROOM proposal can replace the user's existing door or window products without being
asked, and w1 stops that. The silence is acceptable only with the eval counter, the F9 metric and the F2 gate.

**w1/w2 split and $0 validity.** The split is sound. The cache-only run is valid for A3 and nothing beyond it (F5). The
orchestrator's leaning is acceptable with one change: run the current-prompt half of the probe (about $0.04) before w1 is
pushed, not bundled with w2.

**Main risk.** A silently lost door or window that the user really asked for. It is mitigated by F2 (measure the current
prompt), w2 if needed, the editor's own opening panel (not verified in this review) and F9.

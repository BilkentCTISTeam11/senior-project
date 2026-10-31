# AI-07 E9g code review (headboard with a bed, `BED_HAS_HEADBOARD`)

Scope: uncommitted working tree on `feature/ai-assistant` (`propose.types.ts`, `pipeline.ts`, `pipeline.spec.ts`,
`eval-score.spec.ts`, `tr.json`/`en.json`, `AiSheet.test.tsx`, the E9g docs). Requirements: `AI-07-E9g-headboard-spec.md`
("Review resolution" wins) and `AI-07-E9g-spec-review.md`. Read-only review; no code changed.

Check run: `vitest run src/ai/propose src/ai/eval/eval-score.spec.ts` (`@keyif/api`): 17 files, 301 tests passed.

## Verdict

**Approve with suggestions.** No blocker. The rule sits where the resolution says it should: right after `densityDrops`, and
only against beds that survived it. The exemption is limited to `userPinned` and moved items, a brief `mustHave` is skipped,
fixed beds are found over `input.working.items` through `catalog.dims`, and the bed list is `LAYOUT_KIND_SLUGS.bed`. The skipped
instance does not leak anywhere (see finding 7). Finding 1 is the only one with an effect users can see. It sits upstream of the
new block, and the validation doc calls it "harmless" when it is not.

## Findings

1. **Medium: the skipped headboard is still paid for by the budget stages, so it can cost the user other items or fail the
   proposal.** The headboard slot goes through A3, A4, `minimumTotal` (`pipeline.ts:340-341`) and `enforceBudget`
   (`pipeline.ts:365`, `budget.ts:165-202`) before the skip at `pipeline.ts:736-747`. A brief `mustHave` headboard (the c19/c35
   case the rule was written for) is never an `OVER_BUDGET` victim (`budget.ts:192`). So on a tight band:
   - `minimumTotal` includes it, and the proposal can fail with `BUDGET_TOO_LOW` because of an item that would have been
     skipped anyway;
   - `enforceBudget` downgrades the bed or other slots, or drops a non-must-have (for example a `komodin`) as `OVER_BUDGET`,
     to pay for the headboard. The headboard then leaves as `BED_HAS_HEADBOARD`, so the user loses the nightstand for nothing;
   - A3 unit budgets (`unitBudgets`, `pipeline.ts:329`) give part of the money to the headboard slot.

   `AI-07-E9g-validation.md` "Notes / Pricing" calls this harmless. That holds for the feasibility number only, not for the
   drops, downgrades and possible failure. Fix options, from cheapest:
   (a) at minimum, record it as an accepted residual and correct the validation note;
   (b) when the working scene already holds an unmoved bed, the skip is certain before A3. Drop the non-pinned headboard slot
       at planning time with `BED_HAS_HEADBOARD`. That also saves its A3 query and A4 tokens;
   (c) when the plan has a bed slot with candidates, treat a non-pinned headboard as `mustHave: false` with the lowest
       priority for `minimumTotal` and `enforceBudget` only, so the budget sheds it first.
   If (b) or (c) is done, add one test with a tight band where a `komodin` survives.

2. **Low: the moved-headboard test swallows every error and asserts only the A5 request** (`pipeline.spec.ts:1633-1643`).
   `.catch(() => undefined)` also hides an unrelated failure before or after A5. The test still catches a removed `!i.moved`
   exemption, because A5 would then see only `yatak`. But it never checks the outcome: the moved headboard is neither reported
   as `BED_HAS_HEADBOARD` nor left out of the solver. Fix: assert the failure,
   `await expect(...).rejects.toMatchObject({ reason: 'BASELINE_BLOCKED' })`. Better, place the two items so the baseline is
   not blocked (bed against a wall, headboard clear of the walkway). Then assert
   `out.unplaced.some((u) => u.reason === 'BED_HAS_HEADBOARD') === false` and that `my-head` is still in `out.scene.items`.
   Line 1483 (the E9e moved test) has the same `.catch` pattern; it is outside this change.

3. **Low: the fixed-bed test does not pin the reason for review finding 4** (`pipeline.spec.ts:1617-1623`). With one item in
   the scene, detection over the 40-capped `fixed` list would pass too. If the cap matters (that is why the code reads
   `input.working.items`), add a case with more than 40 items where the bed is beyond the cap. Otherwise drop the cap
   rationale from the code comment at `pipeline.ts:737-738`.

4. **Nit: the `movedIds` exclusion is redundant** (`pipeline.ts:740-742`). A moved bed is always an instance with
   `keep: true`, so `densityDrops` never drops it, and the first `some(...)` already finds it. Excluding moved ids from the
   working-items scan therefore changes no result. It is harmless and documents the intent; either keep it with a short
   "also an instance" note or simplify it.

5. **Nit / product question: `LAYOUT_KIND_SLUGS.bed` includes `besik` and `cocuk-karyolasi`** (`kinds.ts:45`). An existing
   crib in the room (for example a parents' bedroom where the user asks for an adult headboard and keeps their own bed outside
   the catalogue) skips the adult headboard as "the bed has its own headboard". The spec lists `ranza`/`besik` rules as out of
   scope, so this is only a note. Consider restricting to `yatak`/`ranza` if the owner agrees.

6. **Low (accepted by the spec): the headboard still counts in the density estimate.** A brief `mustHave` headboard is
   `keep`, so `densityDrops` (`pipeline.ts:722-727`) cannot drop it. In a room right at its cap, its about 0.13 m² footprint can
   push a non-must-have out as `ROOM_FULL`, and then the headboard itself is skipped. The resolution (finding 2) accepts this;
   no test covers it. No action unless finding 1 (b) moves the skip earlier, which would remove this case for fixed beds too.

7. **Confirmed correct (no action):**
   - `userPinned = pick.pinned || slot.pinnedProductId !== undefined` (`pipeline.ts:680`). Moved instances get `false` and
     rely on `!i.moved`. The first spec test (a `mustHave` headboard is skipped) is the one that tells `userPinned` apart from
     `keep`.
   - The skip comes after `WINDOW_FULL` and `densityDrops`, and `hasBed` reads the filtered `instances`, so a bed dropped as
     `ROOM_FULL` does not trigger it (tested at `pipeline.spec.ts:1645`).
   - No leaks: `sets`, `map.alias`, `rows`, `aliasOfRequest`, `translate`/`solve`, repair lines and the neutralise pass all use
     the filtered `instances`/`a5Instances`. `code.relations` holds only code-placed categories. The stale `instanceOf` entry
     cannot reach `placedBySlot`, which keys on `placedIds`. `finalPicks` drops the 0-instance slot, so `proposalTotal` and the
     band exclude it. `respond` reports it once, from `preSolveUnplaced`. No warning is added. The slot row is `UNPLACED` with
     `productId`/`unitPrice` set, as for `ROOM_FULL`, and gets no review or swap row on the web.
   - Exhaustive handling: the API has only `UNPLACED_CODES` → `z.enum` (response and stored receipt). The web renders
     `t('editor.ai.unplaced.<reason>')` with a `generic` fallback (`AiReview.tsx:463`), and both locales now carry the key.
     `apps/mobile` has no unplaced rendering. The eval histograms key by string.
   - `PICK_ONLY` never reaches `arrangeAndSolve`. In `PLACE_ONLY` the rule never fires (only pinned and moved instances
     exist).

## Summary of requested changes

- Finding 1: at least correct the validation note and record the budget effect as accepted. Preferably skip the headboard
  slot before A3 when a fixed bed exists, and/or shed it first in the budget when the plan has a bed.
- Finding 2: make the moved-headboard test assert its failure reason or its real outcome.
- Findings 3-6: optional.

## Review fixes

1. **Fixed.** With a bed in the plan (a bed slot or pick) or the room, a headboard the user did not pin is left out of
   `minimumTotal`, and when the picks are over the band it is shed first as `BED_HAS_HEADBOARD` (slot-level, `itemId: null`)
   before `enforceBudget` downgrades or drops anything. Tests: a band that fits bed + nightstand only is no `BUDGET_TOO_LOW`;
   over the band the nightstand stays, there is no downgrade and the dearer bed is kept. Accepted residual: a bed that
   `enforceBudget` drops itself does not bring the headboard back. A3 unit budgets are unchanged. Validation note corrected.
2. **Fixed.** The moved test now uses positions that do not block (bed in the east half, headboard along the far wall) and asserts
   the real outcome: no `BED_HAS_HEADBOARD`, `my-head` in `out.scene.items`, both sent to A5. No `.catch`. (Line 1483, E9e, left.)
3. **Fixed.** New test: 40 ceiling pendants and the bed as item 41 (beyond the `existingAliases` limit); the headboard is skipped.
4. **Fixed.** The `movedIds` exclusion is gone; the comment notes that a moved bed is also an instance.
5. **Fixed.** The bed set is `LAYOUT_KIND_SLUGS.bed` filtered to `yatak`; spec Change section updated. Test: a `ranza` plus a
   headboard does not skip it. The $0 measurement is unchanged (all 143 hits had a `yatak`).
6. **Fixed.** In the same case the headboard instance enters `densityDrops` with priority 0 and `keep: false`. Test: in a room
   just over its cap the headboard leaves as `ROOM_FULL` and the nightstand stays.
7. No action.

Mutation check: with the budget and density yielding disabled, the three new budget/density tests fail and the other E9g tests
pass. Checks after the fixes: API `vitest run src/ai` 44 files / 759 tests passed; web `AiSheet.test.tsx` 54 passed; `tsc` clean
for `@keyif/api` and `@keyif/web`.

## Verification (reviewer, read-only)

Re-checked the working-tree fixes (`pipeline.ts` diff, new tests at `pipeline.spec.ts:1617-1722`). Check run:
`vitest run src/ai/propose src/ai/eval/eval-score.spec.ts`: 17 files, 306 tests passed.

**Verdict: approve.** Findings 1-6 are resolved as described. The new `yieldsToBed` budget and density path is sound:
- A shed headboard sets `dropped` to `BED_HAS_HEADBOARD`, and its pick leaves `picks`. `respond` then emits one `UNPLACED` slot
  row and one unplaced row (`itemId: null`), with no duplicate from the later `dropped` loop.
- `suggestResizes` only reads `NO_FIT`. The `settled.dropped` lookup now uses `affordable`, which is correct.
- Pinned headboards are `pinnedPicks`, never in `fresh.ok`, and the slot has `pinnedProductId`, so they are never shed.
- Moved and pinned instances are excluded from the density yielding (`!i.userPinned && !i.moved`).
- Give-back in `densityDrops` still returns the headboard when only a dropped bed needed the room (the "bed dropped as
  ROOM_FULL" test still holds).
- `PLACE_ONLY` has no eligible slots, so the budget path cannot fire.

Remaining issues, none blocking:

1. **Low: a pinned bed is not counted in the feasibility check** (`pipeline.ts:350-352`). `planHasBed` reads `roomHasBed` and
   `eligible` only. Pinned categories are removed from the plan, so a pinned `yatak` plus a brief must-have headboard still
   counts the headboard in `minimumTotal`, and the proposal can fail `BUDGET_TOO_LOW`. The over-band shed a few lines later does
   count `pinnedPicks`, so the two checks disagree. Fix:
   `const planHasBed = roomHasBed || pinnedPicks.some((p) => BED_CATEGORIES.has(p.slot.category)) || eligible.some(...)`,
   plus one test (pinned bed, band below bed + headboard).
2. **Low (label): a headboard that the density drop removes while the bed stays is reported as `ROOM_FULL`, not
   `BED_HAS_HEADBOARD`.** The test at `pipeline.spec.ts:1714` asserts `ROOM_FULL` for this case. The real reason, and the one
   the user would have seen before the fix, is the bed. Optional fix: after the drop, when `hasBed` still holds, relabel the
   `roomFull` ids that `yields` as `BED_HAS_HEADBOARD`. The eval effect is the same either way, since both count as missed.
3. **Doc: `PICK_ONLY` now depends on the band.** Under the band the headboard stays `PICKED` and priced. Over the band, with a
   bed picked, it is shed as `BED_HAS_HEADBOARD`. The spec and validation notes still say "`PICK_ONLY` headboard stays `PICKED`
   and priced". Add "(within the band)", or keep `PICK_ONLY` out of the shed if that is preferred.
4. **Accepted residual, now documented:** a non-must-have bed that `enforceBudget` drops after the headboard was shed leaves
   neither.

### Verification resolutions

1. **Fixed.** `planHasBed` also counts `pinnedPicks`. Test: a pinned `yatak` + must-have headboard (3 000) + must-have
   nightstand (6 000) on a 36 500 band (each fits the 6 500 window, together 39 000 do not) → the headboard is
   `BED_HAS_HEADBOARD`, the nightstand stays, no `BUDGET_TOO_LOW`. Without the `pinnedPicks` term the test fails (mutation check).
2. **Fixed.** When `densityDrops` removes a yielding headboard while a bed survives (an instance not dropped, or an existing
   bed), it is reported as `BED_HAS_HEADBOARD`; `ROOM_FULL` only when no bed survives. The at-cap test now asserts
   `BED_HAS_HEADBOARD` and no `ROOM_FULL` at all.
3. **Fixed.** Spec (Review resolution 5, Code review resolution 9-10) and validation now say: `PICK_ONLY` keeps the headboard
   `PICKED` within the band; over the band, with a bed picked or in the room, it is shed as `BED_HAS_HEADBOARD`.
4. Accepted residual, unchanged.

Checks: API `vitest run src/ai` 44 files / 760 tests passed; web `AiSheet.test.tsx` 54 passed; `tsc` clean for `@keyif/api` and
`@keyif/web`.

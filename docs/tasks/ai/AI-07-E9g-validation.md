# AI-07 E9g validation: headboard with a bed

Spec: `AI-07-E9g-headboard-spec.md` (its "Review resolution" applies). Review: `AI-07-E9g-spec-review.md`.

## Checks (local, $0, no provider call)

- API `vitest run src/ai` (`@keyif/api`): 44 files, 760 tests passed (13 E9g pipeline tests, 1 eval-score test).
- Web `vitest run src/editor/sheets/AiSheet.test.tsx`: 54 passed (1 new).
- `tsc` typecheck: `@keyif/api` and `@keyif/web` clean.

## Measurement: how often the rule can fire ($0, read-only)

Captured `layout-inputs` (`apps/api/test/live/eval/out/{e9c0,e9e}-*/layout-inputs/*.json`, `manifest.json` excluded). A cell
counts when its A5 requests (plus scene items) hold both a bed and `yatak-basligi`; the bed set was then all of
`LAYOUT_KIND_SLUGS.bed`, but every hit was a `yatak` (no `ranza`/`cocuk-karyolasi`/`besik` in these cells), so the count holds
for the final `yatak`-only rule.

| Corpus | Inputs | Bed + headboard | Briefs |
|---|---:|---:|---|
| e9c0-hs | 99 | 6 | c19 3, c35 3 |
| e9c0-ta | 127 | 12 | b11 11, b02 1 |
| e9c0-tb | 144 | 45 | b20 18, b24 17, b16 10 |
| e9c0-v | 127 | 9 | b10 9 |
| e9e-hs | 97 | 6 | c19 3, c35 3 |
| e9e-ta | 127 | 11 | b11 11 |
| e9e-tb | 144 | 45 | b20 18, b24 17, b16 10 |
| e9e-v | 127 | 9 | b10 9 |
| **Total** | **992** | **143** (14.4%) | |

This is an **upper bound** (review finding 9): the captured inputs are post-A5 and carry no pin flag, so a pinned headboard
(which stays) cannot be told apart. Over the planned slots (`proposal.core.slots`) the count is 146; the three extra cells
(one each in e9c0-tb, e9e-ta, e9e-tb) planned both but had no bed in the A5 requests (the bed left before A5, e.g. `ROOM_FULL`),
which is exactly where the rule does not fire (bed dropped keeps its headboard). No replay change is expected: replay inputs
are captured after the pre-A5 filters.

## Expected eval effect (no harness change)

A skipped headboard is not a placed item id, so `scoreAdj` counts it as a missed slot instance, like `ROOM_FULL` (decision 3).

- **c19, c35** (hard suite): `yatak-basligi` is an essential (`hardsuite-briefs.json`; c19 has 8 essentials, c35 has 9), so
  in every cell where the headboard was placed before, `essentialCoverage` drops by 1/8 (c19) or 1/9 (c35), that is
  -0.050 / -0.044 on the composite (weight 0.4), plus 0.3 x 1/(requested instances) on `slotCoverage`. This drop is the
  intended consequence of owner decision 6a, not a regression. (`suiteExpect.mustCategories` also lists it, but it is not
  scored.)
- **b02, b10, b11, b16, b20, b24** (`briefs.json`): the headboard is not an essential there; only `slotCoverage` drops by one
  instance in the affected cells.
- The judged FLOATING headboard cases (`AI-07-E9-layout-spec.md` section 1 cases 2-3) should disappear; this needs a later paid
  run to confirm and is not claimed here.

## Notes

- Mode paths: `PICK_ONLY` never reaches the solver (within the band the headboard stays `PICKED` and priced; over the band, with a bed
  picked or in the room, it is shed first as `BED_HAS_HEADBOARD`); `PLACE_ONLY` holds only pinned or
  moved instances, so the rule never fires there; a skipped slot has no "başka öner" row, as with `ROOM_FULL`.
- Budget (code review finding 1; the earlier "harmless" note was wrong): before the fix a must-have headboard counted towards
  `minimumTotal` and could not be an `OVER_BUDGET` victim, so on a tight band it could fail the proposal (`BUDGET_TOO_LOW`),
  downgrade the bed or drop a nightstand, and then be skipped anyway. Now, with a bed in the plan or the room, it is left out of
  `minimumTotal` (a pinned bed counts as the bed) and shed first (`BED_HAS_HEADBOARD`) when the picks are over the band; in the
  density drop it ranks lowest and, if dropped while a bed stays, is reported as `BED_HAS_HEADBOARD`.
  A3 unit budgets still give the headboard slot its share (not changed).
- Rollback: an older build cannot parse a stored receipt with `BED_HAS_HEADBOARD`; acceptable on this unpushed branch.

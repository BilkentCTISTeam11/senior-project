# AI-07 E9g: headboard with a bed (owner decision 6a)

Owner decision 2026-10-31: option (a) of `AI-07-E9-layout-spec.md` 10.6. A separately requested `yatak-basligi` is not placed
when the proposal already has a bed; the user sees an honest reason. Option (b) (editor reprojection of an item flush against a
carried item) is not done.

## Why

The catalogue beds are 0.95-1.16 m high and carry their own headboard. E9c places the bed flush to the wall (R9 option a), so a
separate headboard cannot stand between bed and wall; the solver puts it on another wall or beside the bed, where the judge
reads it as an unrelated FLOATING item (`AI-07-E9-layout-spec.md` section 1 cases 2-3).

## Change

1. `UNPLACED_CODES` (`apps/api/src/ai/propose/propose.types.ts`): add `BED_HAS_HEADBOARD` after `ROOM_FULL`, with a one-line
   comment like its neighbours.
2. `pipeline.ts`, in the pre-A5 block, after the `WINDOW_FULL` filter and **before** `densityDrops` (a skipped headboard must
   not count towards the density estimate or push another item out as `ROOM_FULL`):
   - a bed is present when any remaining instance or any existing scene item has the adult bed category `yatak`, filtered from
     the scene-engine `LAYOUT_KIND_SLUGS.bed` (not copied). `ranza`, `cocuk-karyolasi` and `besik` carry no headboard and do not
     count (code review finding 5);
   - then every remaining instance with category `yatak-basligi` that is not `keep` and not `moved` (the user's own or
     moved item is never dropped) leaves the proposal as `{ reason: 'BED_HAS_HEADBOARD', issueCodes: [] }` in
     `preSolveUnplaced`, exactly like `ROOM_FULL`: A5 never sees it, not repairable, no extra warning, priced nowhere;
   - no bed: nothing changes (a headboard alone is placed as today).
3. Web: `editor.ai.unplaced.BED_HAS_HEADBOARD` in both locales.
   - tr: "Yatağın kendi başlığı var: ayrı başlık eklenmedi"
   - en: "The bed has its own headboard: no separate one added"
   - Any exhaustive map or type over unplaced codes in web or API compiles with the new code.
4. Eval: no harness change. Like `ROOM_FULL` (decision 3), the skipped instance is not a placed item id, so `scoreAdj` counts
   it as a missed slot instance. Record this in the doc.

## Tests

- API `pipeline.spec.ts`: (i) bed + headboard instances → headboard unplaced `BED_HAS_HEADBOARD`, not in the scene, not in the
  A5 request, not priced; (ii) headboard without a bed → placed path unchanged; (iii) fixed existing bed in the room + new
  headboard → skipped; (iv) `keep`/moved headboard with a bed → not skipped; (v) the density estimate excludes the skipped
  headboard (order before `densityDrops`).
- Web `AiSheet.test.tsx`: the row shows the new reason; both locales carry the text.
- `eval-score.spec.ts`: one case that the new code counts as missed (same shape as the `ROOM_FULL` case).

## Measurement ($0)

Count, over the captured `e9c0-*` and `e9e-*` corpora, the cells whose proposals contain both a bed and a headboard instance
(how often the rule fires). No paid run; no replay change is expected (replay inputs are captured after A5).

## Out of scope

Prompt changes (asking the brief stage not to plan a headboard with a bed), option (b), `ranza`/`besik` specific rules.

## Review resolution (`AI-07-E9g-spec-review.md`, approve with required changes)

These override the sections above where they differ.

1. **Exemption** (finding 1): only the user's own choice (pinned slot / `pinnedProductId`) and moved items are exempt. A brief
   `mustHave` headboard **is** skipped (owner decision: the bed already has one; the user is told why). Add an `Instance` field
   (e.g. `userPinned`) instead of reusing `keep`. Tests: `mustHave` headboard + bed → skipped; pinned headboard + bed → kept.
2. **Order** (finding 2): the skip runs **right after** `densityDrops`, against the beds that survive it (instances not dropped
   as `ROOM_FULL`, plus fixed beds). The headboard footprint (≈0.14 m²) does not move the density estimate, so test (v) of the
   Tests section is replaced by: a bed dropped as `ROOM_FULL` keeps its headboard in the proposal. Accepted residual: a bed that
   the solver later leaves unplaced (`NO_FIT`) after its headboard was skipped; one test documents it.
3. **Eval** (finding 3): in c19/c35 `yatak-basligi` is an essential, so the skip lowers `essentialCoverage` too. Harness unchanged;
   an `eval-score.spec.ts` case covers the essential path; the doc records the expected c19/c35 score drop.
4. **Fixed beds** (finding 4): detect over `input.working.items` minus moved ones, category via
   `catalog.dims.get(productId)?.categorySlug` (not the 40-capped `fixed` list).
5. **Modes** (finding 5): `PICK_ONLY` never reaches the solver (within the band the headboard stays picked and priced; over
   the band, with a bed picked or in the room, it is shed first as `BED_HAS_HEADBOARD`, item 9); `PLACE_ONLY` holds only
   pinned/moved instances (rule never fires); a skipped slot has no "başka öner" row, as with `ROOM_FULL`.
6. **Bed list** (finding 8): `LAYOUT_KIND_SLUGS.bed` from `@keyif/scene-engine`, restricted to `yatak` after code review
   finding 5 (`AI-07-E9g-review.md`).
7. **Rollback** (finding 7): an older build cannot parse a receipt with the new code; acceptable on this unpushed branch, noted.
8. **Measurement** (finding 9): the $0 corpus count is an upper bound (captured inputs carry no pin flag).

## Code review resolution (`AI-07-E9g-review.md`)

9. **Budget** (code review finding 1): with a bed in the plan (a bed slot or pick, pinned included) or the room, a headboard the user did not pin
   is left out of `minimumTotal` and, when the picks are over the band, is shed (as `BED_HAS_HEADBOARD`, slot-level, no item
   id) before `enforceBudget` downgrades or drops anything. It never causes `BUDGET_TOO_LOW`, a bed downgrade or another item's
   `OVER_BUDGET`. Accepted residual: a bed that `enforceBudget` then drops itself does not bring the headboard back.
10. **Density** (code review finding 6): in the same case the headboard instance enters `densityDrops` with priority 0 and
   `keep: false`, so it goes first and never pushes another item out as `ROOM_FULL`; when the drop takes it while a bed stays,
   it is reported as `BED_HAS_HEADBOARD` (the bed is the reason), as `ROOM_FULL` only when no bed survives. The brief's `mustHave` is otherwise
   unchanged. The post-density skip stays as in item 2.

# AI-07 E9g spec review (architect)

Spec: `AI-07-E9g-headboard-spec.md`. Context: owner decision 6 (`AI-07-E9-layout-spec.md` section 10). Reviewed against
`feature/ai-assistant` working tree, read-only.

## Verdict

**Approve with required changes** (findings 1-3). The insertion point, the `ROOM_FULL`-style exit and the reuse of the
scene-engine bed list are right; nothing leaks into pricing, A5 or repair. Finding 1 decides whether the rule fires at all on the
target cases.

## Findings

1. **Required: `keep` exempts the brief's `mustHave`, so the rule is likely a no-op exactly where it matters.**
   `keep = mustHave || pinned || pinnedProductId !== undefined` (`apps/api/src/ai/propose/pipeline.ts:673`). The two eval briefs
   behind the judged cases ask for the headboard explicitly ("Çift kişilik yatak ve yatak başlığı", c19, and c35,
   `apps/api/test/live/eval/hardsuite-briefs.json:743`, `:1425ff`), which is what A1 marks `mustHave`. Decision 6a says a
   *separately requested* headboard is not placed, so `mustHave` must not exempt it.
   Resolution: exempt only the user's own choices: pinned slots (`p<n>`, `pinned.ts:26`; or `pick.pinned` /
   `slot.pinnedProductId`) and `moved`. `Instance` only carries the merged `keep`, so add a field (e.g. `userPinned`) in
   `buildInstances` rather than reading `keep`. Add test: bed + `mustHave` headboard → `BED_HAS_HEADBOARD`; pinned headboard →
   kept. (The headboard's price then still counts towards `minimumTotal`, `pipeline.ts:336`. That is harmless but worth one line.)

2. **Required: a bed that is itself dropped later leaves the user with neither.** "Any remaining instance" counts a bed that
   `densityDrops` may then drop as `ROOM_FULL` (non-`keep` beds are droppable, `density.ts:90`), or that the solver leaves
   unplaced. Resolution: before `densityDrops`, count only beds that cannot be density-dropped (fixed, `moved`, or `keep`). If the
   only bed is non-`keep`, run the same headboard filter right after `densityDrops` on the surviving instances. The headboard's
   footprint is about 0.14 m² (fixture depth 0.08 m, `fixture-spec.ts:76`), so leaving it in the estimate in that branch changes
   nothing measurable. Document the remaining solver-failure case (bed `NO_FIT` after the headboard is gone) as accepted, and add
   a test for it.

3. **Required: the eval cost is larger than "a missed slot".** In c19 and c35, `yatak-basligi` is an **essential** (and a
   `suiteExpect.mustCategories` entry), so a skip lowers `essentialCoverage` (weight 0.4) as well as `slotCoverage` (0.3)
   (`apps/api/test/live/eval/score.ts:91,103,110`). Each cell loses 1/8 or 1/9 essentials. Counting it as missed is consistent
   with decision 3 and keeps the brief set comparable, so no harness change is needed. Resolution: state both effects in the
   spec section 4 and in the validation doc, and name c19/c35 as the expected score delta, so a drop there is not read as a
   regression. Add an `eval-score.spec.ts` case for the essential term too, not only the slot term.

4. **Fixed-bed detection: name the source and avoid the 40-item cap.** Fixed items expose their category only via the catalogue:
   `catalog.dims.get(item.productId)?.categorySlug` (`room-summary.ts:87`). The catalogue covers every `working.items` product
   (`pipeline.ts:386`). The `fixed` argument is `existingAliases(...)`, sliced to 40 (`room-summary.ts:81-82`). Resolution:
   detect over `input.working.items` minus `movedIds` (or note the cap as accepted). With `allowMoveManual`, existing beds arrive
   as `moved` instances whose `category` is already the dims slug (`pipeline.ts:682`), so "remaining instance" covers them.

5. **Mode paths: state them in the spec (no change needed).**
   - `PICK_ONLY` never calls `arrangeAndSolve` (`pipeline.ts:381-384`), so the headboard stays `PICKED` and is priced. That is
     consistent with "not placed" (nothing is placed there), but say so.
   - `PLACE_ONLY` has no brief slots, only pinned (`mustHave: true`, `pinned.ts:26`) and moved instances. After finding 1 these
     are exempt, so the rule is a no-op there.
   - "başka öner": an `UNPLACED` slot gets no review row (`apps/web/src/editor/ai/aiReview.ts:100`), so it has no swap button.
     The server endpoint would still accept the slot because `productId` is set (`alternatives.service.ts:59`, slot filled at
     `pipeline.ts:976-984`), which is the same as `ROOM_FULL` today. Acceptable.

6. **No leaks (confirmed).** A5 `TolerantSets`, the alias map and `rows` are built from the filtered `instances`
   (`pipeline.ts:733-751`). Repair and solve use that same list. Pricing goes through `finalPicks`, which drops 0-instance object
   slots (`pipeline.ts:411-413`). The receipt lists the instance only under `unplaced` (`pipeline.ts:992`). The stale entry in
   `instanceOf` (`pipeline.ts:389`) is harmless because `placedBySlot` keys on `placedIds`.

7. **Exhaustive code maps: only one place to change.** The API has `UNPLACED_CODES` → `z.enum` (`propose.types.ts:12-23,88`);
   `UnplacedCode` users are unions, not switches. The web side has no typed union: `AiReview.tsx:463` uses `t(...)` with a
   `generic` fallback, so the locale keys are the only web change. The eval code (`cell-types.ts`, `layout-replay.ts`,
   `unplacedStats`) keys histograms by string. Note: once stored, a receipt with the new code fails `StoredProposalSchema` on any
   older build (rollback only).

8. **Bed list reuse: available.** `LAYOUT_KIND_SLUGS.bed` is exported through `export * from './layout'`
   (`packages/scene-engine/src/index.ts:43`). It is already imported by the API (`layout-kinds.spec.ts:1`). Use
   `LAYOUT_KIND_SLUGS.bed`, not a copy.

9. **Measurement limit.** The captured `layout-inputs` are post-A5 and carry no `mustHave`/`keep`, and `cells.jsonl` has none
   either. So the $0 count gives bed+headboard co-occurrence only, not how often the final rule fires. State it as an upper bound.

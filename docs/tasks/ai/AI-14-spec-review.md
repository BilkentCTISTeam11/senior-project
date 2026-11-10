# AI-14 spec review (architect, 2026-11-02)

Verdict: **approve with changes**. The diagnosis holds against the code. F11, F7 and F9a are sound with the fixes below. F8 is under-specified, and F9b/F10 need tighter rules. All replay claims need to be split by commit.

## Required changes

1. **F8 is not a form tweak. Budget is required in 9+ places**: `propose.dto.ts:22` (`priceBand!`), `propose.service.ts:61` (`max <= 0` → 400), `ai.api.ts:56,101`, `pipeline.ts:408` (`available` drives `unitBudgets`), `:447` BUDGET_TOO_LOW, `:474/481/536/556`, `:1172` (`proposal.band`), `AiReview.tsx:59,363-367,495`, brief prompt `brief.ts:166-168,206`, and selection `selection.ts:51` ("price near unitBudgetTry"). An "unlimited" cap would push selection to the dearest items. **The owner must decide what no budget means** (for example an implied band from area × tier, or no unit budget plus "mid-price" wording) before any code. `proposal.band` must become nullable in the contract and fixture. Changing the brief prefix invalidates the pinned prefix (`stages.spec.ts:48`). Ship F8 as its own commit.
2. **F9a clipping**: `clipConvex` (`structureOpenings.ts:67`) needs a convex clip and a CCW subject. It cannot report separate pieces, so "keep the largest piece" needs a real algorithm. Option: clip the polygon to the rect and accept the result only when it is a single ring. Otherwise use the largest axis-aligned rectangle with ≥ 60 % of the quadrant. Rectangles keep `rect` semantics (`pipeline.ts:916`), stay convex and change no consumer. I recommend the rectangle option. Either way, `centre`/`polygonCentre` (`candidates.ts:35`, `scoring.ts:15`) must stay byte-identical for rectangles, or `--expect-identical` breaks on float noise.
3. **F9a zone size: pick one.** The spec says 50 %×50 % for `z-centre`; the diagnosis says the middle third. The spec must also say that `z-centre` overlaps every half/quadrant zone. That turns on `zonesOverlap` group cohesion (`effective.ts:350-352`) for more members. Add a test for it.
4. **F9a compass/endpoints must go to the relations stage only.** `roomSummary` also feeds the brief message (`pipeline.ts:371`), and `briefCacheKey` hashes messages (`replay-ai.ts:63`). Every cached brief would miss. Pass a slim summary to the brief stage. "Top = north" is an assumption: the plan has no real heading. The owner needs to confirm the wording, for example "plan top", not geographic north.
5. **F9b ordering conflict.** A *free* seat facing a placed TV already follows the TV (`effective.ts:186-191`, rule `front`). "TV waits for seat" applies only when the seat has a positional field. Otherwise both rules hit the mutual-pair breaker (`:227-235`), which then orders by alias. Define "projection" precisely: the ray along the seat's facing hits the named wall, falling back to a perpendicular projection. Say what happens when the named wall is not in the seat's view. Defaults never override model fields (`:117`), so do not rewrite the wall there. Implement it as a preferred point fed into `samplesOn`'s `projected` (`candidates.ts:466-472`) plus the pair residual, not only as a sample order. Without the score term, an earlier key can still pick the midpoint. Tests needed:
   - a deferred seat (E10b `defer`, `solve.ts:1417-1429`) must not push the TV to the end, so skip the edge when the seat is deferred;
   - `relaxWallPose` (`solve.ts:1248`) behaves the same;
   - the TV still places when its seat ends NO_FIT.
6. **F10 balcony doors are out of scope.** `curtainWindows` only takes `WINDOW` (`code-placed.ts:21-24`), and the solver and relation check accept `onWindow` only on windows. Drop "balcony doors" or make it its own task.
7. **F10 clamp location and semantics.** Clamp in `planSlots` (`slots.ts:151`) to `curtainWindows(room).length`, before selection, so no budget share or query goes to curtains that will be dropped. The brief has no "pairs" flag, so "a second only when the brief asks for pairs" cannot be implemented. Either keep today's fit rule (`code-placed.ts:69-74`) or have the owner decide one per window. The dropped count must reach the `dropped` list honestly (no silent loss). This is API-only, so the replay cannot measure it: captures exclude WINDOW_FULL items before the solve. A unit spec is enough.
8. **F10 span ranking scope.** Apply it only to windows that carry an `onWindow` relation in this solve; otherwise every under-window sofa is penalised. Cover both the wall branch (`candidates.ts:486-500`) and free-floor samples.
9. **F11 data source.** `proposal.cost` is the whole-room cost from the server and goes stale after a swap. Use the client's `next.surfaceLines` minus `current.surfaceLines` (`AiReview.tsx:52-55`), keyed by `productId:variantId:target`, with the accent wall in `wallIndexes` (`cost.ts:129`). An unselected row must give 0 (`aiReview.ts:306-310`).
10. **F7.** The AI-12 pattern is a sticky footer *inside* the scroll container (`AiReview.tsx:492`, `Sheet.tsx:397`), so the "outside the scroll container" test is wrong. Assert `data-sheet-footer` plus sticky instead. Keep the submit button inside `<form>`. Remove the "NOT sticky" doc comment (`AiForm.tsx:59`); `keyboardInset` (`Sheet.tsx:191`, `AiSheet.tsx:53`) now covers iOS. Do a manual check in the Android WebView (adjustResize).

## Suggestions

- F9b alternative: a prompt rule "TV: facing only, no against" makes existing R1b fire with no solver change, but 39/39 relations today carry against, so it is weak alone.
- Add a zone-geometry snapshot for all 39 eval rooms (zones lost before and after).
- Live cost estimate: about $0.006 × 9 proposals plus briefs re-bought ≈ $0.06, within the ≤ $0.10 cap.

## Commit split

1. F11 web finish totals (web only, unit test).
2. F7 sticky footer (web only).
3. F9a zones and relations-only room summary (API; replay `--expect-identical` must pass).
4. F10a curtain clamp in `planSlots` (API spec; replay unaffected).
5. F9b prompt and solver (scene-engine and relations prefix; replay `--gate` plus judge renders).
6. F10c curtain span ranking (scene-engine; `--gate`, expect fewer curtain NO_FIT than the 28/497 baseline).
7. h4 fixture and live hard run (evidence doc).
8. F8 budget optional, after the owner decides (API, contract and web).

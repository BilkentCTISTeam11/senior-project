# AI-07 E9e — independent review (code + API + web)

Date 2026-10-31. Reviewer: independent Claude sub-agent (no part in the implementation). Range `bb112984..2f87f46c` on
`feature/ai-assistant`: 60eb8267 (reseat on + no-loss suggestions), 8b95c4db (`layoutDensityEstimate`), d177374f (API cap and
`ROOM_FULL` before A5), 5ef64224 (calibration / replay tooling), 4829c8aa (web text), 2f87f46c (docs). Read against
`AI-07-E9-layout-spec.md` 5.E9e and section 10, `AI-07-E9-spec-review.md` R10/R11 and architect re-read 6, and
`AI-07-E9e-replay.md`. No repo code changed.

## Verdict

**Approve with suggestions.** No blockers. The drop sits where R11 asked (after the `WINDOW_FULL` filter, before
`a5Instances`), so A5 never sees a dropped instance and no relation can dangle; `ROOM_FULL` is not repairable, adds no warning,
and is priced nowhere (the band total is rebuilt from `placedBySlot`). Group-aware ranking is correct for every case I traced
(no anchor goes while it keeps a member; must-have, pinned and moved instances are never dropped; PLACE_ONLY cannot drop
anything because its objects are pinned (must-have) or moved). The code is deterministic. The contract change is safe for the
current consumers. The open items are about *what the cap buys* (findings 1, 2, 4) and the reseat cost in c34 (finding 3). A
narrow guard for c34 is possible without slot priority.

## Evidence (run by the reviewer)

| check | result |
| --- | --- |
| scene-engine `vitest run` | 47 files, 838 passed |
| scene-engine `tsc --noEmit` | clean |
| API `vitest run src/ai` | 44 files, 741 passed |
| API `tsc --noEmit` | clean |
| web `vitest run src/editor/sheets src/ai src/i18n` | 6 files, 87 passed |
| web `pnpm typecheck` | clean |
| `layout-replay.ts e9c0-ta e9c0-tb e9c0-v e9c0-hs --gate --density` | exit 0; dist `index.cjs` sha256 `0b91dd7939584054` (matches); 497 inputs, deterministic 497/497, unshippable regressed 0, `>= 2` placed losses 0; ROOM_FULL 7 inputs / 9 instances (7 placed by baseline), must-have 0, essentials lost by the drop 0, brief match exact 415 / ambiguous 82; placed 2992 → 3008; cohesion .470 → .804; named orientation .527 → .185; walkway .812 → .834; essentials lost vs baseline 6 (incl. c34\|3 `gardirop`). All match `AI-07-E9e-replay.md`. Output: `/private/tmp/claude-501/-Users-ulasctmac-projects-keyif/c64d75fc-c2ba-43ae-a70f-78a4fe4fef33/scratchpad/e9e-review-replay/` |

No `pnpm install`, `git stash`, paid/live call or `eval:db`; nothing written under `apps/api/test/live/eval/out/`.

## What is good

- Drop point and plumbing (`pipeline.ts:707-718`): the same shape as `WINDOW_FULL`, before `sets`/`rows`/`aliasOfRequest`, so
  `relationsParserTolerant` would reject any alias of a dropped instance anyway. `needsRepair` (`pipeline.ts:799-801`) reads
  only solver `unplaced`/`relationErrors`, and `ROOM_FULL` is in neither and not in `REPAIRABLE` (`pipeline.ts:112`).
- `densityDrops` (`density.ts:61-105`): the unit rule ("an anchor only once none of its remaining members takes floor or is
  kept, then with its zero-floor members") enforces "never an anchor without members" structurally, not by ordering luck. The
  numerator is kept incrementally and equals `estimate.ratio` at the start, so `before`/`after` are consistent.
- One shared raster (`densityCells`) for `layoutDensity` and the estimate: no second definition of free floor or obstacles.
- The ≤ 2% rule holds robustly: 7 of 432 core cells are above 0.65 at all (1.6%), so even if every ambiguous brief match were
  resolved the other way and every one of those cells dropped, the gate would still hold.
- The keep rule of the no-loss retry became a pure exported function with tests (`solve.ts:326-340`). That is a good refactor.
- Web: `AiReview.tsx:463` falls back to `unplaced.generic`; the OpenAPI/web types do not enumerate unplaced codes; `apps/mobile`
  does not consume proposals (the WebView loads the same web bundle). Both locale strings are present and tested.
- Security/privacy: nothing new is logged, observed or returned except the enum value. The calibration tooling only reads the
  brief cache and writes to `--out`.

## Findings

1. **🟡 Medium: the drop runs even when the cap cannot be reached, and then only costs placed items.**
   `apps/api/src/ai/propose/density.ts:80-103`. The loop drops every droppable unit until `ratio <= cap` or nothing is left. In
   the b23 cells the must-haves alone exceed the cap (report open issue 3). There the bookcase is dropped, the estimate stays
   above 0.65 (0.738 → 0.706, 0.657 → 0.628, ...), and in 3 of 5 cells the solve simply places one item fewer (827e0f59 2 → 1,
   cf404829 4 → 3, eacb5f37 2 → 1). Only 149e64d4 gains a 0.9 m walkway. The same rule drops *every* non-must-have floor item in
   a FULL_ROOM whose existing furniture alone is above 0.65 (`fixedM2 / freeM2 > cap`). If nothing else (no finishes, no
   must-have) is left, that ends as `NOTHING_PLACED` instead of a list of honest unplaced items.
   **Fix (owner decision; one line in the spec):** before the loop, compute the ratio with every droppable unit removed. If it
   is still above the cap, either (a) drop nothing and let the solver's `NO_FIT`/walkway rules decide (my recommendation; the
   cap is a tail guard, see finding 4), or (b) keep today's behaviour but record it in 5.E9e as intended. Add a unit test for
   whichever is chosen and for the "fixed alone above the cap" case.

2. **🟡 Medium: strict priority order over-drops, and a give-back pass fixes it without changing the ranking.**
   `density.ts:80-103` (report open issue 2). In b16 bedroom-small\|3 the nightstand and headboard go before the wardrobe that
   actually brings the room under the cap. The group gate makes this worse: a low-priority anchor can force a higher-priority
   floor member out first.
   **Fix:** keep the ranking (the spec fixes it). Once the ratio is at or below the cap, walk `dropped` units in reverse drop
   order and re-admit each unit whose area still keeps the ratio at or below the cap. A member may come back only if its anchor
   is not dropped (the anchor is always dropped after its members, so reverse order re-admits members before their anchor; skip
   a member whose anchor stays out). This is deterministic and O(units). On b16 it should leave only the wardrobe dropped. Test:
   the b16 shape, plus "a member is never re-admitted without its anchor".

3. **🟡 Medium: c34 wardrobe lost under reseat. A narrow guard is possible without slot priority.**
   `packages/scene-engine/src/layout/effective.ts:38-40, 337-345`; `solve.ts:261-317`. Reseat makes the seated dining envelope
   wider than the chair row, so the long-narrow studio has no length left for the wardrobe (e9c0\|3 5 → 4 placed; e9d\|2, \|3).
   The loss shows up as a *count* loss (the candidate places one fewer than reseat off), so slot priority is not needed to
   detect it. `effectiveRelations` already takes `options: GroupOptions` (`effective.ts:124`).
   **Fix:** thread `GroupOptions` into `solveCore`. In `solveLayoutWith`, when (i) at least one seat was actually re-seated (have `effectiveRelations` report the count), and (ii) the winner leaves a placed-able FLOOR root that is not a group member unplaced
   `NO_FIT`/`WALKWAY_BLOCKED`, run one solve with `reseatBesideChains: false` within the remaining budget (as the relaxed retry
   does). Keep it only by `keepNoLossRetry(input, winner, candidate)`: more items placed, roots kept, pinned drift guard. Report it
   as `search.reseatFallback: 'kept' | 'rejected' | 'skipped'`. Acceptance on both corpora: the 3 c34 inputs recover their
   wardrobe, cohesion loss limited to those inputs, deterministic, `search.cost` within `LAYOUT_LIMITS`. Alternatively, accept
   the cost as an owner-approved trade-off (3 of ~990 inputs) and record it in section 10 next to decision 5.

4. **🟡 Low-Medium: the calibration shows the cap is safe, not that it helps. One R10 item is unreported.**
   `AI-07-E9e-replay.md` "Calibration"; spec 5.E9e.2. R10 and 5.E9e.2 ask for the distribution "against the judge's CRAMPED
   tags". The report gives room-type quantiles only. The judged CRAMPED cases named in the spec (c01, c15, c35) are not among the
   7 affected cells, and the replay delta of the drop is -7 placed items for +1 input with a 0.8 m walkway, -1 named
   orientation and -0.002 intrusions. The 0.65 value is therefore well-founded against the ≤ 2% budget (robustly, see above)
   but has no quality evidence yet. The bedroom margin is thin: core p98 0.621, and the R10 bedroom is ≈ 0.60, so one dresser
   (≈ 0.5 m² in 10.5 m²) crosses the cap. A side note on the hard set: hard BEDROOM p90-max is 0.900 and hard OFFICE max 0.781,
   but only 1 hard cell drops, because those rooms hold must-haves only. That is consistent with finding 1.
   **Fix:** add one sentence to the report and to section 10 saying that the cap is a tail guard with no measured quality gain
   and that the CRAMPED cross-tab is deferred to the 6.4 judge. Add the CRAMPED-tagged cells' estimates to the calibration
   output. For the 6.3 live ROOM_FULL ≤ 2% check, consider an `observe.density?.({ before, after, dropped })` hook: the eval
   unplaced histogram covers the eval, but nothing would show the live rate.

5. **💭 Low: the estimate and `densityRatio` are different quantities. Do not compare thresholds across them.**
   `packages/scene-engine/src/layout/density.ts:45-55` vs `quality.ts:144-160`. (a) Tucked chairs: pre-solve uses kind-table
   group membership, where dining seat capacity is `Infinity` (`groups.ts:206`), so 10 chairs at a 4-seat table add 0.
   Post-solve uses geometric overlap with any `table`-kind footprint. (b) Requests are summed, not rasterised. (c) Pre-solve
   counts every request; post-solve counts placed items only (affected cells: estimate 0.738 vs `densityRatio` 0.325). The
   docs say "as in densityRatio" for the tucked rule, but the two agree only in the common case.
   **Fix:** a doc comment in `layoutDensityEstimate` naming these three differences, and in the report state that 0.65 is on the
   estimate scale (not `densityRatio`). Optionally cap tucked seats per table at the seat-slot count of 5.E9c.5 so an overfull
   table's extra chairs count.

6. **💭 Low: a dropped host can still trigger a paid repair, indirectly.** `pipeline.ts:112, 799-803`. A SURFACE-only guest
   (a lamp) whose intended host (a nightstand) was dropped still goes to A5. If no other host fits, the solver returns
   `NO_SUPPORT`, which is `REPAIRABLE`, so one `layout-repair` round can be spent on an item the drop orphaned (report open
   issue 4; 1 case on `e9c0`). It is bounded by `canRepair` and the cost cap, so it is not a blocker.
   **Fix:** either accept it and count it in the 6.3 run, or, after the drop, mark SURFACE-only instances with no remaining
   FLOOR host candidate in the instance set *and* the fixed scene as `ROOM_FULL` too (a dependency of the drop).

7. **💭 Low: budget downgrades predate the drop.** `pipeline.ts:354` (`enforceBudget`) runs on the full pick set, so a slot can
   stay downgraded although a `ROOM_FULL` drop freed the money, and `band.downgrades` still lists it. This behaves like any
   other unplaced item (`NO_FIT`), so no change is required. Note it in 5.E9e, or later re-run `enforceBudget` when a drop freed
   budget.

8. **💭 Low (deploy note): `ROOM_FULL` is forward-only.** `propose.types.ts:21`; `StoredProposalSchema.parse` at
   `propose.service.ts:169` would reject a stored receipt with `ROOM_FULL` after a rollback, as with `WINDOW_FULL` (spec S9).
   No consumer switches on unplaced codes (`AiReview.tsx:463` uses a defaulted `t`; eval treats all unplaced alike, and
   `eval-score.spec.ts` covers the missed slot). **Fix:** none in code. Keep the S9 line in the PR description / deploy notes.

9. **💭 Nit: code relations are computed before the drop.** `pipeline.ts:691-699` (`codeRelations` on `codePlaced`) vs the drop
   at `:709-718`. This is safe today because curtains/spots take no floor and are never group members (`groups.ts` roles), so
   they cannot be dropped. **Fix:** add a one-line comment, or filter `code.relations` by the surviving aliases, so a future
   code-placed floor category cannot leave a dangling code relation.

10. **💭 Nit: the simulation double-counts moved items.** `apps/api/test/live/eval/density-sim.ts:146-160, 162`. It passes
    `input.scene` (the solver scene = `input.working`, which still holds the moved items) *and* the moved requests, while the
    pipeline passes `fixed` only (`pipeline.ts:386`, `:709-713`). This only affects PLACE_ONLY+move captures and errs towards
    over-dropping (conservative for the ≤ 2% claim). **Fix:** remove request ids from `input.scene.items` before the estimate.

11. **💭 Nit: tooling.** "must-have dropped 0" is true by construction (`keep` includes `mustHave`), so it is not evidence; say so
    in the report line. `simulateDensity` runs three times per entry (`layout-replay.ts:175-177`, `:420-423`); cache it per entry.

12. **💭 Nit: tests.** The pipeline tests cover must-have keep but not pinned or moved keep at the `buildInstances` level
    (`pipeline.ts:668, 678`), or a kept tucked chair keeping its table. Add a test each when touching finding 1 or 2.

## Recommended next steps

1. Owner decision on finding 1 (drop nothing when the cap is unreachable) and on finding 3 (guard vs accepted cost).
2. Implement finding 2 (give-back) and finding 1 together in `density.ts`, then re-run `--density` on `e9c0` and `e9d`.
3. Doc touch-ups for findings 4, 5, 7 and 11. Then the 6.3/6.4 paid steps per the owner's spend decision.

## Verification of 96eb6227

Date 2026-10-31, same reviewer, read-only. **Verdict: verified. The fixes are accepted, including the `keepReseatFallback`
deviation.** Nothing blocks.

**Evidence (run by the reviewer).**

| check | result |
| --- | --- |
| scene-engine `vitest run` / `tsc` | 47 files, 841 passed / clean |
| API `vitest run src/ai` / `tsc` | 44 files, 746 passed / clean |
| `layout-replay.ts e9c0-ta e9c0-tb e9c0-v e9c0-hs --gate --density` | exit 0; dist `index.cjs` sha256 `6a769d9280ddd9ba` (matches); deterministic 497/497; unshippable regressed 0; `>= 2` losses 0; essentials lost vs baseline 5 (c34 gone); ROOM_FULL 4 inputs / 4 instances (1 placed by baseline), must-have 0 (by construction), essentials lost by the drop 0; placed 3016; cohesion .801; named orientation .187; intrusions .155; walkway .833; p95 193 ms, max 1009 ms; search cost max 100,145 (≪ `LAYOUT_LIMITS.cost` 3,000,000). All match the "Review fixes" section. Output: `/private/tmp/claude-501/-Users-ulasctmac-projects-keyif/c64d75fc-c2ba-43ae-a70f-78a4fe4fef33/scratchpad/e9e-verify-replay/` |

**Findings 1 and 2 (`apps/api/src/ai/propose/density.ts`): correct.**
- No drop without gain: after the ranked loop, if the ratio is still above the cap, the function returns `dropped: []` with
  `after = before`. This covers both cases: kept floor above the cap, and fixed furniture alone above it. NOTHING_PLACED can no
  longer come from the cap. Tests for both cases are present.
- Give-back: units are re-admitted in reverse drop order while `(used + gain) / free <= cap`. Each member's anchor is looked up
  in `anchorOf`, which is built only from request anchors. An anchor unit is always dropped after its floor members, so reverse
  order considers it first. A member whose anchor stays out stays out. A member of a kept or scene anchor can come back. An
  anchor's unit carries its zero-floor members back with it. The invariant "no member without its anchor" holds, and the final
  ratio is at or below the cap. The b16 shape now drops only the wardrobe (7 → 7 placed).

**Finding 3, reseat fallback (`packages/scene-engine/src/layout/solve.ts:306-324, 344-375`): accepted.**
- Trigger: `reseatedSeats(input) > 0` and a FLOOR request outside every effective group is unplaced `NO_FIT` or
  `WALKWAY_BLOCKED`. The fallback is one `solveCore` call with `reseatBesideChains: false` on the remaining shared budget, and it
  is reported as `search.reseatFallback`. It sits after the early return, so it runs only for PARTIAL results with promoted
  items, which is exactly the c34 situation.
- `keepReseatFallback` cannot trade a root. Both paths require `keepsRoots(candidate, first)`: the no-loss rule calls it
  internally, and the tie path checks it explicitly. The tie path also needs an equal or higher item count, more roots placed,
  at most +1 named side-on, and no pinned drift. So at an equal count it can only trade non-roots (chairs, members) for roots.
  I see no route where cohesion is the objective that gets gamed. Cohesion is not in the rule at all, and the fallback is an
  existing configuration (reseat off), not a new search.
- **b21 bedroom-large|2** (cohesion 0.78 → 0.11, 10 → 11 placed) **is acceptable.** The fallback result is byte-equivalent in
  quality to the earlier reseat-off replay of the same input (`e9e/e9c0-reseatoff`): floor items 10, `densityRatio` 0.225,
  walkway 0.8, `groupCohesion` 0.111. It also places the same 11 items as the E8 baseline. The previous reseat-on arm (10 placed,
  walkway 0.7, one `WALKWAY_BLOCKED`) was the regression. The fallback returns that input to its pre-decision-5 layout, so it
  does not create a new bad state, and the no-loss principle (count first) outranks cohesion, which is diagnostic (S12). The
  cost is visible as the whole −0.003 cohesion delta.
- Residual risk (💭, no action now): the fallback turns re-seating off for the whole input, not just the group that crowded the
  standalone item. In a room with two tables this could also undo a harmless reseat. A per-group switch would be finer, but no
  corpus input needs it. e9d c34|2 still loses its wardrobe; covering it needs slot priority (option c), as reported.

**Finding 4, observer: correct.** `observe.density?.({ before, after, cap, dropped })` carries counts only: no ids, no user
text. It is wrapped in try/catch like the other observers. When `dropped` is 0 and `before` is above the cap, it marks the
"unreachable, nothing dropped" case. Production never sets the observer. The CRAMPED cross-tab is now reported, and the report
now states plainly that the cap is a tail guard with no measured quality gain.

**Findings 5 and 8–12:** addressed as described (doc comment on the estimate scale, deploy note, code-relations comment,
simulation no longer double-counts moved items, the "by construction" wording, pinned/moved keep tests). Findings 6 and 7 are
accepted with notes. With the give-back, no orphaned surface guest occurs on either corpus.

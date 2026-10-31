# AI-07 E9e — density cap and ROOM_FULL; reseat chains on; no-loss verification suggestions

Date 2026-10-31. Branch `feature/ai-assistant`, base `bb112984`. All numbers $0 and offline: replays of the captured corpora
(`e9c0-*` = E8 captures, 497 inputs; `e9d-*` = E9d captures, 495 inputs). No paid or live call, no `pnpm install`, no `eval:db`,
nothing written under `out/`. Solver dist sha256 `0b91dd7939584054` (previous: E9d no-loss fixes `27c09e70b1f836a9`).
Spec: `AI-07-E9-layout-spec.md` 5.E9e (as built), section 10 (owner decisions of 2026-10-31), 6.2 (S2 exception).

**The section "Review fixes" at the end supersedes the drop behaviour and the numbers of the sections before it** (review
`AI-07-E9e-review.md`; dist `6a769d9280ddd9ba`).

## Owner decisions applied (2026-10-31)

- **1, density cap: yes**, calibrated on the replay corpus (at most 2% of core cells drop an instance); union of footprints incl.
  fixed and captured obstacles (R10). Result: one cap, **0.65**, for every room type.
- **3, `ROOM_FULL` counts as a missed slot** in the eval score: `rowsFromCore` counts placed item ids, so a `ROOM_FULL` instance
  is a missed instance with no harness change (new test in `eval-score.spec.ts`).
- **5, `reseatBesideChains` on** (narrow rule unchanged: no bar stools, only `beside` chains that reach the table).
- **S2 exception** for `orientationErrorsNamed` (+9-11%) from the no-loss small-room recovery (c31, b14): recorded in spec 6.2.
- Still open, unchanged: 2 (walkway soft), 6 (headboards), 7 (`zoneCentreYields` on), 8 (`pinPointRelations` on).

## What was built

**Scene-engine.**
- `layout/density.ts` (new): `layoutDensityEstimate(room, scene, products, requests)`, the pre-solve density of 5.E9e.1. Fixed
  scene items and captured floor obstacles as a union on the 10 cm raster of `layoutDensity` (shared `densityCells`); each
  request adds its own width x depth (non-rug FLOOR only; requests have no position, so they are summed); a tucking seat
  (validator `chair`) that `detectGroups(…, [])` seats at a dining table or desk adds 0, as `densityRatio` leaves a tucked
  chair out. Returns the per-request areas and the kind-table groups. Pure, order-independent; 4 unit tests.
- `GROUP_OPTIONS.reseatBesideChains = true` (decision 5); the E9c test now asserts on and checks off explicitly.
- No-loss verification suggestions (`AI-07-E9-noloss-review.md`):
  1. the relaxed retry's walls come only from promoted items unplaced `NO_FIT` / `WALKWAY_BLOCKED` (`RELAX_REASONS`): it runs
     only when a promoted item failed for want of room on a blocker's wall;
  2. `search.noLossRetry.relaxed: 'rejected' | 'skipped'` when the relaxed retry applied but was not kept (`skipped` = no budget
     left); the replay prints both counts;
  3. the keep rule is the exported pure `keepNoLossRetry(input, first, candidate)` (not in the package index) with unit tests:
     side-on cap `gain + 1` kept and `gain + 2` rejected; a 1-for-1 non-root swap rejected, 2-for-1 kept; a root never given up.

**API.**
- `propose/density.ts` (new): `DENSITY_CAPS` (`DEFAULT: 0.65`, no per-type override needed), `densityCapFor(roomType)` (PLACE_ONLY
  without a brief takes the default), and `densityDrops` (group-aware ranking, below).
- `pipeline.ts`: right after the `WINDOW_FULL` filter in `arrangeAndSolve` (the R11 point, before `a5Instances`), the instances
  (with slot priority, instance number and a keep flag: must-have, pinned or moved) go through `densityDrops`; dropped ones are
  pushed to `preSolveUnplaced` as `ROOM_FULL` and removed from `instances`, so A5 never sees them and no relation can reference
  them. Not in `REPAIRABLE`; no warning; the band total drops them like any unplaced instance (`placedBySlot`).
- `propose.types.ts`: `ROOM_FULL` appended to `UNPLACED_CODES` (forward-only, as `WINDOW_FULL`). Contract fixture unchanged (its
  test passes; no regeneration needed).

**Ranking (spec 5.E9e.3 + architect re-read 6).** A unit is one instance, or a group anchor with its remaining members. Units are
ranked by slot priority (lowest first), then the later instance of a multi-count slot, then the larger footprint, then id.
Groups are `detectGroups(…, [])` (kind tables only; no relations before A5). A member that takes floor (coffee table, armchair,
pouf, nightstand, solid desk seat) is its own unit and always goes before its anchor: an anchor is eligible only when none of
its remaining members takes floor and none is kept, and it then takes those members (tucked chairs, rug, pendant) with it, so
no member is left without its anchor and a kept member keeps its anchor. Items without floor are never dropped alone. Must-have,
pinned and moved instances are never dropped. The drop stops as soon as the estimate is at or below the cap.

**Web.** `editor.ai.unplaced.ROOM_FULL`: tr "Oda dolu: bu ürün için yeterli boş alan kalmadı", en "Room is full: not enough
free floor left for this item". `AiSheet.test.tsx` renders a `ROOM_FULL` row and checks both locale strings.

## How the drop is simulated on the corpus

A capture holds the solver input after A5 and no slot priority, so `test/live/eval/density-sim.ts` rebuilds what the pipeline has
at the drop point:
1. **Slot priority / must-have / room type** from the brief cache (`out/brief-cache`, read only): the brief whose `planSlots`
   for the captured room gives exactly the captured slots (ids, categories, instance counts) and whose summary, room type and
   styles equal the proposal's `summary`. Match on `e9c0-*`: 415 exact, 82 ambiguous (several cached briefs agree on slots and
   summary but not on priorities: resolved conservatively, must-have if any says so, the highest priority), 0 unmatched (an
   unmatched capture would keep everything).
2. **Instances**: every request with its product's primary anchor (the anchor before A5 chose `onSurface`/`above`), plus the
   instances that never reached the solver (`WINDOW_FULL`, `ANCHOR_NOT_ALLOWED`) from the captured unplaced list.
3. **Removal**: `densityDrops` with `densityCapFor(roomType)`; dropped requests and their relation items are removed, and every
   reference to a dropped id in a surviving relation (`beside`, `facing`, `under`, `centeredOn` an item, `above`, `onSurface`)
   is deleted, as if A5 had never seen it. A SURFACE-only guest whose host was dropped (one lamp on a dropped nightstand,
   b16 bedroom-small|3 on `e9c0`) is removed too and counted apart (A5 would have hosted it elsewhere or left it unplaced;
   which is unknown). On both corpora: 0 relation references stripped otherwise, 0 requests re-anchored.

`layout-replay.ts --density` applies this to the candidate arm; dropped instances are reported on their own line and are left
out of the `>= 2 placed` gate line, `lostItems` and the solver's essentials line (spec 6.2: E9e drops reported separately).
`density-calibrate.ts` prints the distribution and the per-cap effect.

## Calibration (`density-calibrate.ts --core e9c0-ta,e9c0-tb,e9c0-v --hard e9c0-hs --solve`)

432 core cells, 398 with a capture; 99 hard captures. Pre-solve estimate per room type (room type from the matched brief):

| room type | set | n | p50 | p90 | p95 | p98 | max |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BEDROOM | core | 103 | 0.340 | 0.569 | 0.609 | 0.621 | 0.680 |
| BEDROOM | hard | 15 | 0.377 | 0.900 | 0.900 | 0.900 | 0.900 |
| LIVING | core | 187 | 0.186 | 0.408 | 0.484 | 0.726 | 0.738 |
| LIVING | hard | 45 | 0.142 | 0.229 | 0.496 | 0.512 | 0.512 |
| DINING | core / hard | 54 / 5 | 0.126 / 0.113 | | | 0.217 / 0.125 | 0.217 / 0.125 |
| OFFICE | core / hard | 36 / 12 | 0.097 / 0.157 | | | 0.195 / 0.781 | 0.195 / 0.781 |
| STUDY | core / hard | 18 / 3 | 0.106 / 0.134 | | | 0.175 / 0.168 | 0.175 / 0.168 |
| KIDS, KITCHEN, HALLWAY, WC, RETAIL | hard | 6, 6, 3, 3, 1 | | | | | ≤ 0.419 |

Core cells above a single cap: 0.50 → 24 (5.6% of cells), 0.55 → 20 (4.6%), **0.60 → 13 (3.0%)**, **0.65 → 7 (1.6%)**,
0.70 → 4, 0.75 → 0. At 0.60, 12 core cells would drop (2.8%), above the 2% gate; at **0.65, 6 core cells drop (1.39% of core
cells, 1.51% of captured ones)** (the seventh above it has only must-haves left). The ordinary rooms stay below 0.65 in every
room type (the R10 example bedroom, ≈ 0.6, is not touched), and the cells above it are the overloaded briefs (b23 "bed, sofa,
dining table" in a small bedroom or home office), so one value suffices and no room type needs its own.

**Cap 0.65, per room type** (`e9c0` corpus; working-tree solve before and after the drop):

| room type | cap | core cells affected | core items dropped | hard cells affected | hard items dropped |
| --- | --- | --- | --- | --- | --- |
| BEDROOM | 0.65 | 1 / 103 | 3 | 1 / 15 | 1 |
| LIVING | 0.65 | 5 / 187 | 5 | 0 / 45 | 0 |
| DINING, OFFICE, STUDY, KIDS, KITCHEN, HALLWAY, WC, RETAIL | 0.65 | 0 | 0 | 0 | 0 |

| cell | brief / room / rep | type | estimate before → after | dropped (ROOM_FULL) | placed full → cut | densityRatio full → cut | walkway full → cut |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 149e64d47755 | b23 home-office 1 | LIVING | 0.738 → 0.706 | kitaplik | 8 → 7 | 0.325 → 0.296 | 0.6 → **0.9** |
| 827e0f59c6cb | b23 bedroom-small 1 | LIVING | 0.657 → 0.628 | kitaplik | 2 → 1 | 0.370 → 0.344 | 0.6 → 0.6 |
| 96d50f262998 | b23 bedroom-small 2 | LIVING | 0.670 → 0.642 | kitaplik | 1 → 1 | 0.344 → 0.344 | 0.6 → 0.6 |
| cf404829ef68 | b23 home-office 3 | LIVING | 0.738 → 0.706 | kitaplik | 4 → 3 | 0.603 → 0.574 | 0.6 → 0.6 |
| eacb5f37f288 | b23 bedroom-small 3 | LIVING | 0.726 → 0.691 | kitaplik | 2 → 1 | 0.385 → 0.344 | 0.6 → 0.6 |
| c065ff48e07e | b16 bedroom-small 3 | BEDROOM | 0.680 → 0.531 | komodin, yatak-basligi, gardirop (+ lamp on the komodin, simulation) | 7 → 4 | 0.536 → 0.503 | 0.7 → 0.7 |
| 5045b1333378 (hard) | c25 genc-odasi 1 | BEDROOM | 0.675 → 0.540 | gardirop | 3 → 3 | 0.467 → 0.467 | 0.9 → 0.9 |

- **Must-have instances dropped: 0** (by construction, and counted). Brief essentials: c25's `gardirop` is an essential of the
  hard-suite brief but not a Haiku must-have; it is dropped as an instance, but the solve did not place it before either
  (placed 3 → 3), so the replay's "essentials lost by the drop" line is 0 on both corpora.
- In the b23 cells the remaining load is all must-have (bed, sofa, dining table and its chairs), so the drop stops at the bookcase
  and the estimate stays above the cap. The cap cannot help a brief whose must-haves alone overfill the room.
- b16 bedroom-small|3: the nightstand and the headboard (priority 2) go before the wardrobe (priority 4), but only the wardrobe
  takes the estimate under the cap. Strict priority order costs two extra low-priority items here (see open issues).

## Replay: E9d no-loss (`27c09e70`) → final (`0b91dd79`)

"solver" = this branch's solver without the density drop; "final" = with `--density` (the pipeline as built). Baseline columns
are the documented E9d no-loss numbers (`AI-07-E9d-replay.md`, "review fixes"). Means per input unless a count.

| metric | E8 (`e9c0`) | E9d no-loss (`e9c0`) | solver (`e9c0`) | **final (`e9c0`)** | E9d no-loss (`e9d`) | solver (`e9d`) | **final (`e9d`)** |
| --- | --- | --- | --- | --- | --- | --- | --- |
| placed, all / hard suite | 2992 / 659 | 3015 / 668 | 3015 / 668 | **3008 / 668** | 2993 / 658 | 2993 / 658 | **2988 / 658** |
| ROOM_FULL: inputs / instances (placed by baseline) | - | - | - | 7 / 9 (7) | - | - | 7 / 8 (5) |
| inputs losing >= 2 items vs baseline (gate, E9e left out) | - | 0 | 0 | 0 | 0 | 0 | 0 |
| inputs losing a brief essential vs baseline (solver) | - | 5 | 6 | 6 | 0 | 2 | 2 |
| essentials lost by the drop / must-haves dropped | - | - | - | 0 / 0 | - | - | 0 / 0 |
| groupCohesion, core / hard / all | .503 / .321 / .470 | .752 / .569 / .719 | .829 / .688 / .804 | **.830 / .688 / .804** | .743 / .532 / .707 | .825 / .653 / .796 | **.825 / .653 / .796** |
| floatingRatio, all | .047 | .027 | .027 | .028 | .036 | .035 | .035 |
| useZoneIntrusions, all (hard) | .209 (.273) | .171 (.273) | .151 (.212) | **.149 (.212)** | .149 (.265) | .145 (.194) | **.145 (.194)** |
| walkwayWidthM; inputs at 0.8 m or wider | .812; 338 | .833; 382 | .833; 384 | **.834; 385** | .824; 363 | .826; 370 | **.826; 370** |
| densityRatio | .214 | - | .208 | .208 | - | .207 | .206 |
| orientationErrorsNamed, all (items) | .527 (262) | .183 (91) | .187 (93) | **.185 (92)** | .198 (98) | .198 (98) | **.198 (98)** |
| no-loss retries: run / promoted kept / relaxed kept / first | - | 66 / 10 / 1 / 55 | 65 / 9 / 1 / 55 | 65 / 9 / 1 / 55 | 66 / 10 / 1 / 55 | 66 / 10 / 1 / 55 | 66 / 10 / 1 / 55 |
| relaxed retry rejected / skipped (new report) | - | not reported | 23 / 0 | 21 / 0 | not reported | 16 / 0 | 16 / 0 |
| solve ms p50 / p95 / max | 39 / 155 / 470 (capture) | 26 / 182 / 771 | 25 / 190 / 795 | 26 / 177 / 790 | 25 / 186 / 611 | 26 / 197 / 600 | 27 / 198 / 601 |
| search cost max / validations max | 94960 / 961 | 86614 / 2199 | 79927 / 1980 | 79927 / 1980 | 138573 / - | 138573 / 1499 | 138573 / 1499 |

`--gate` exit 0 on all four replays; deterministic 497/497 and 495/495; unshippable regressed 0; scene-engine dist not stale.
Outputs: `/private/tmp/claude-501/-Users-ulasctmac-projects-keyif/c64d75fc-c2ba-43ae-a70f-78a4fe4fef33/scratchpad/e9e/`
(`e9c0-solver`, `e9c0-density`, `e9d-solver`, `e9d-density`, `e9c0-reseatoff`, `e9d-reseatoff`).

**Attribution (replay with `reseatBesideChains` off, same dist otherwise).** With reseat off, the no-loss suggestion changes alone
reproduce the E9d no-loss numbers exactly on `e9c0` (placed 3015 / 668, cohesion .719, named orientation .183 (91), 66 / 10 / 1 /
55, validations max 2199) and on `e9d` (placed 2993, 0 essentials lost): suggestion 1 changed no kept result; it now names
its runs (24 relaxed runs of 66 retries on `e9c0`, 17 on `e9d`). Everything else in the solver columns is reseat:
- **gains:** cohesion +.085 all on `e9c0` (core .752 → .829, hard .569 → .688) and +.089 on `e9d`; hard-suite use-zone
  intrusions .273 → .212 and .265 → .194; inputs with a 0.8 m walkway 382 → 384 and 363 → 370;
- **costs:** c34 uzun-dar-studyo (long, narrow studio) loses its wardrobe, a hard-suite essential, on `e9c0`|3 and `e9d`|2, |3
  (the seated dining group takes the length the wardrobe had); one fewer kept promoted retry on `e9c0` (65 retries, 9 kept);
  named orientation +2 items on `e9c0` (91 → 93; the S2 exception covers the no-loss part, not this +2.2% relative, which is
  within S2's 5%); the c01 fixture keeps a 0.7 m walkway instead of 0.8 m (unit test expectation adjusted and commented).

**Density drop on top:** placed -7 / -5 (exactly the dropped instances the baseline placed), named orientation -1 item, intrusions
-0.002, 0.8 m walkways +1 on `e9c0`; nothing else moves. ROOM_FULL inputs: 6 of the core inputs and 1 hard on each corpus, the
same cells as the calibration (on `e9d`, b16 bedroom-small|3 drops only nightstand and headboard: its E9d brief draw differs).

**Spec 6.2 gate.** Deterministic, validator ok and reachable on every shippable input, no regressed arm; placed count up against
E8 (+16 final on `e9c0`), E9e drops reported apart; `NO_FIT` / `SEARCH_LIMIT` not up; p95 177-198 ms vs the E8 capture's 155 ms
(1.14-1.28x, within 1.5x), max < 0.8 s on a loaded machine (load average ~12 during the runs); ROOM_FULL in 1.4% of core cells
(≤ 2%); named orientation within the owner's exception.

## Tests

- scene-engine: 47 files, 838 tests (new `density.test.ts` 4; `noLoss.test.ts` +2 keep-rule tests; E9c reseat test on/off; E9d
  c01 walkway 0.7 with a comment); `tsc --noEmit` clean; eslint clean on the changed files.
- API: 101 files, 1305 tests (new in `pipeline.spec.ts`: cap value, drop before A5 with ROOM_FULL and no repair/warning/price,
  nothing below the cap, must-have kept, five `densityDrops` ranking tests incl. group order, kept member, tucked chairs with
  their table, order independence; `eval-score.spec.ts` ROOM_FULL as missed slot; `eval-layout.spec.ts` E9e exclusions in
  `lostCategories` and `placedDrops`); `tsc --noEmit` clean; `nest build` ok; contract fixture unchanged.
- web AI: 9 files, 162 tests (new ROOM_FULL row + both locales); `pnpm typecheck` clean.
- `validateScene`, `CHAIR_CATEGORIES`, the editor validator and `LayoutInput` are unchanged.

## Open issues

1. **c34 wardrobe vs reseat** (decision 5 cost): 3 inputs of the long narrow studio lose a hard-suite essential wardrobe because
   the seated dining group is wider than the chair rows. The layout input has no slot priority, so the solver cannot know the
   wardrobe matters more; option (c) of the no-loss review (slot priority in `LayoutInput`) would cover it.
2. **Strict priority order in the drop** can remove low-priority items that do not get the room under the cap before the item
   that does (b16 bedroom-small|3: nightstand and headboard before the wardrobe). Alternative: prefer the smallest set of units
   that reaches the cap within the lowest priority band. Not done: the spec fixes the ranking.
3. **Must-haves alone over the cap** (b23): the drop stops at the bookcase; the room stays crowded and the solver places 1-3 of
   the must-haves. The cap is a tail guard, not the CRAMPED fix; a brief-level warning or plan-time check is outside E9e.
4. **Surface guests of a dropped host**: in production A5 decides (another host, or unplaced). The simulation removes them
   (1 lamp on `e9c0`); the live confirmation run (6.3) will show what A5 does.
5. **Brief match ambiguity** on the corpus (82 of 497 captures) is resolved conservatively; it can only under-drop.
6. Not done here (needs the owner's spend): 6.3 paid confirmation (ROOM_FULL ≤ 2% live) and the 6.4 blind judge after E9e.

## Review fixes (after `AI-07-E9e-review.md`)

Solver dist sha256 `6a769d9280ddd9ba`. What changed:

- **Finding 1, no drop without gain.** `densityDrops` runs the ranked loop as before, but when even every droppable unit cannot
  bring the estimate to the cap (must-haves or existing furniture alone above it), it drops nothing: the solver's `NO_FIT` and
  walkway rules decide, and the cap can never turn a proposal into `NOTHING_PLACED`. Tests: kept floor alone above the cap,
  fixed scene furniture alone above the cap.
- **Finding 2, give-back.** After the cap is reached, the dropped units are re-admitted in reverse drop order while the estimate
  stays at or below the cap; a member unit only when its anchor is not dropped. The ranking is unchanged. Tests: the b16 shape
  (only the large unit stays out), a member never re-admitted without its anchor, the pipeline test (the lamp comes back).
- **Finding 3, reseat fallback (c34).** When `reseatBesideChains` actually re-seated seats (`reseatedSeats(input) > 0`) and the
  winner of `solveLayoutWith` leaves a FLOOR item outside every group unplaced `NO_FIT`/`WALKWAY_BLOCKED`, one more solve with
  re-seating off runs on what the shared `LAYOUT_LIMITS` budget has left (`solveCore` now takes `GroupOptions`). It is kept by
  `keepReseatFallback`: `keepNoLossRetry`, or at an equal item count a result that places every root the winner places plus at
  least one more, with no pinned drift and at most one more item side-on to a named wall. Deviation from the review's
  "`keepNoLossRetry` only": with that rule e9d c34|2 and |3 tie on count (the seated chair is traded for the wardrobe) and stay
  lost; the tie variant recovers |3, never trades a root, and is unit-tested. Reported as `search.reseatFallback: 'kept' |
  'rejected' | 'skipped'`. Fixture `__fixtures__/e9-e9e-c34.json` (the e9c0 capture of c34|3): the wardrobe is placed again,
  `reseatFallback: 'kept'`, cost within `LAYOUT_LIMITS`, order-independent.
- **Finding 4.** `observe.density?.({ before, after, cap, dropped })` (counts only, no ids or text; production never sets it);
  the eval harness stores it as `CellResult.density`, so the 6.3 live run reports its ROOM_FULL rate. `density-calibrate.ts
  --judge <dir>` cross-tabulates the estimate with the judge's CRAMPED tags (below).
- **Finding 5.** `layoutDensityEstimate`'s doc comment names the three differences to `densityRatio` (tucked rule by group
  membership vs overlap; summed vs rasterised; every request vs placed items). **The 0.65 cap is on the estimate scale, not
  the `densityRatio` scale** (an overfull room estimates 0.74 and measures 0.33 after the solve).
- **Finding 9.** Comment at the drop point: code relations (curtains, spots) are computed before the drop; they take no floor and
  are never group members, so they cannot be dropped; a future code-placed floor category must filter `code.relations`.
- **Finding 10.** `density-sim.ts` no longer double-counts moved items (the scene passed to the estimate excludes requests, as
  the pipeline's `fixed`). **Finding 11.** The replay caches the simulation's must-have count; the report says the 0 is by
  construction. **Finding 12.** Pipeline tests for pinned and moved instances (never dropped).
- **Finding 6 (accepted, not changed):** a SURFACE-only guest of a dropped host still goes to A5 and may end `NO_SUPPORT`, which is
  repairable, so one bounded `layout-repair` round can be spent on it; with the give-back no such guest occurs on either corpus
  (0 on both). **Finding 7 (note):** `enforceBudget` runs before the drop, so a slot can stay downgraded although a `ROOM_FULL`
  drop freed money; it behaves as for any unplaced item.
- **Finding 8, deploy note:** `ROOM_FULL` is forward-only. After a rollback, `StoredProposalSchema.parse`
  (`propose.service.ts:169`) rejects a stored receipt that contains it (as with `WINDOW_FULL`, spec S9). Put this line in the PR
  description and the deploy notes; no consumer switches on unplaced codes (the web falls back to `unplaced.generic`).

### Calibration after the fixes (`e9c0`, cap 0.65)

| room type | core cells affected | core items dropped | hard cells affected | hard items dropped |
| --- | --- | --- | --- | --- |
| BEDROOM | 1 / 103 | 1 | 1 / 15 | 1 |
| LIVING | 2 / 187 | 2 | 0 / 45 | 0 |
| other types | 0 | 0 | 0 | 0 |

Core cells with a drop: **3 of 432 (0.69%)** (before the fixes 6). The three b23 cells whose must-haves alone are above the cap
(0.706 after any drop) now drop nothing. b16 bedroom-small|3 drops only the wardrobe (0.680 → 0.561; placed 7 → 7: the
nightstand, headboard and lamp stay). b23 bedroom-small|1, |2 drop the bookcase (0.657 → 0.628, 0.670 → 0.642). Hard c25 drops
the unplaced wardrobe (3 → 3 placed). Must-haves dropped 0 (by construction), essentials lost by the drop 0.

**Estimate against the judge** (`AI-07-E9-judge.md` renders of the hard suite, `e9c0-hs` cells, 98 renders per arm):

| arm | estimate | renders | CRAMPED | rate | placement mean |
| --- | --- | --- | --- | --- | --- |
| E8 solver | < 0.30 | 75 | 8 | 0.11 | 2.88 |
| E8 solver | 0.30-0.45 | 12 | 4 | 0.33 | 2.67 |
| E8 solver | 0.45-0.60 | 5 | 3 | 0.60 | 2.20 |
| E8 solver | ≥ 0.65 | 6 | 2 | 0.33 | 2.33 |
| E9d solver | < 0.30 | 75 | 8 | 0.11 | 3.07 |
| E9d solver | 0.30-0.45 | 12 | 4 | 0.33 | 2.92 |
| E9d solver | 0.45-0.60 | 5 | 5 | 1.00 | 2.60 |
| E9d solver | ≥ 0.65 | 6 | 1 | 0.17 | 2.33 |

(No judged render is in 0.60-0.65.) CRAMPED rises with the estimate up to 0.6; above 0.65 it falls, because those rooms hold
must-haves that the solver cannot place (fewer items, less crowding, and the cap drops nothing there now). **The cap is a tail
guard with no measured quality gain**: it is safe against the 2% budget (robustly: only 7 of 432 core cells are above it at
all), but the judge data put the crowding at 0.45-0.60, where a cap would cost ordinary bedrooms (R10). The quality evidence
is deferred to the 6.4 judge; the CRAMPED lever remains use zones (E9d) and the solver's `NO_FIT`.

### Replay after the fixes (`--gate --density`, final = this branch as built)

| metric | E9d no-loss (`e9c0`) | first E9e (`e9c0`) | **fixed (`e9c0`)** | E9d no-loss (`e9d`) | first E9e (`e9d`) | **fixed (`e9d`)** |
| --- | --- | --- | --- | --- | --- | --- |
| placed, all / hard suite | 3015 / 668 | 3008 / 668 | **3016 / 669** | 2993 / 658 | 2988 / 658 | **2991 / 658** |
| ROOM_FULL inputs / instances (placed by baseline) | - | 7 / 9 (7) | **4 / 4 (1)** | - | 7 / 8 (5) | **4 / 5 (2)** |
| essentials lost by the drop / must-haves dropped | - | 0 / 0 | 0 / 0 | - | 0 / 0 | 0 / 0 |
| inputs losing a brief essential vs baseline (solver) | 5 | 6 | **5** | 0 | 2 | **1** |
| c34 wardrobe lost (inputs) | 0 | 1 | **0** | 0 | 2 | **1** (c34\|2) |
| reseat fallback kept / rejected | - | - | 2 / 1 | - | - | 1 / 3 |
| inputs losing >= 2 items (gate) | 0 | 0 | 0 | 0 | 0 | 0 |
| groupCohesion, core / hard / all | .752 / .569 / .719 | .830 / .688 / .804 | **.827 / .682 / .801** | .743 / .532 / .707 | .825 / .653 / .796 | **.825 / .647 / .795** |
| useZoneIntrusions, all (hard) | .171 (.273) | .149 (.212) | **.155 (.232)** | .149 (.265) | .145 (.194) | **.143 (.184)** |
| walkwayWidthM; inputs at 0.8 m or wider | .833; 382 | .834; 385 | **.833; 385** | .824; 363 | .826; 370 | **.826; 370** |
| orientationErrorsNamed (items) | .183 (91) | .185 (92) | **.187 (93)** | .198 (98) | .198 (98) | **.198 (98)** |
| no-loss retries run / promoted / relaxed kept; relaxed rejected | 66 / 10 / 1 | 65 / 9 / 1; 21 | 65 / 9 / 1; 21 | 66 / 10 / 1 | 66 / 10 / 1; 16 | 66 / 10 / 1; 16 |
| solve ms p50 / p95 / max | 26 / 182 / 771 | 26 / 177 / 790 | **25 / 188 / 994** | 25 / 186 / 611 | 27 / 198 / 601 | **26 / 201 / 771** |
| search cost max / validations max | 86614 / 2199 | 79927 / 1980 | 100145 / 2546 | 138573 / - | 138573 / 1499 | 138573 / 1975 |

`--gate --density` exit 0 on both corpora; deterministic 497/497 and 495/495; unshippable regressed 0; dist not stale. Outputs:
`/private/tmp/claude-501/-Users-ulasctmac-projects-keyif/c64d75fc-c2ba-43ae-a70f-78a4fe4fef33/scratchpad/e9e3/` (replays),
`.../scratchpad/e9e2/calib/` (calibration with the judge cross-tab).

- Per input against the first E9e replay, the fixes change 6 inputs on `e9c0` and 4 on `e9d`, every one up in placed count or
  equal: the b23 cells that no longer drop place one more item each; b16 bedroom-small|3 places 7 instead of 4 (cohesion
  0.50 → 0.25, its nightstands are no longer dropped but stand apart); the reseat fallback is kept on c34|3 (both corpora;
  wardrobe back, cohesion 0.50 → 0, the chairs return to the model's row) and on b21 bedroom-large|2 (`e9c0`, 10 → 11 placed,
  cohesion 0.78 → 0.11: a standalone item recovered at the price of the seated dining group). The whole cohesion change
  (-0.003 all, -0.006 hard on `e9c0`) comes from these inputs. Max solve 994 ms (< 2 s) and validations max 2546 (one extra
  solve in the worst input; `cost max` 100,145 is the summed effort of all solves of that input).
- p95 is 1.21-1.30x the E8 capture's 155 ms, within the 1.5x gate (loaded machine).
- **Remaining c34 loss:** e9d c34|2 (one re-seated chair) still loses the wardrobe: the fallback solve places no extra root
  without losing one, so it is rejected. Covering it needs slot priority in `LayoutInput` (no-loss review option c).

### Tests after the fixes

- scene-engine: 47 files, 841 tests (new: c34 fallback on the fixture, no fallback without re-seating, `keepReseatFallback`
  tie rule); `tsc` clean.
- API: 101 files, 1310 tests (new: unreachable cap x2, give-back x2, pinned keep, moved keep; existing expectations updated for
  the give-back); `tsc` clean; `nest build` ok.
- web AI: 9 files, 162 tests. eslint clean on the changed files.

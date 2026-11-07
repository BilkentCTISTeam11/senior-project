# AI-07 E9b independent review (commit b4e4eccf)

Reviewer: independent code-review sub-agent, 2026-10-30. Scope: `git show b4e4eccf` (base efb380df) against
`AI-07-E9-layout-spec.md` sections 3, 5 E9b, 6 and 11, the architect review (R1-R4, R8) and `AI-07-E9b-replay.md`.

## Verdict

**Approve with two medium fixes (findings 1 and 2), which can go in a small follow-up before E9c.** The effective-relation
layer is sound. It fills only absent fields, adds no dependency and does not mutate the input. Order edges cannot deadlock or
drop items. The single score vector and `isPerfect` match spec 3.3. The replay is honest and I reproduced it byte for byte.
The two missed acceptance criteria are explained correctly, and accepting them is reasonable if the gate amendment is recorded
(finding 5).

## What I ran (evidence)

| check | result |
| --- | --- |
| `pnpm build` (scene-engine at b4e4eccf, clean tree) | dist `index.cjs` sha256 `96cb03201c6f1db5…`, the same as the replay report |
| scene-engine `typecheck` | clean |
| scene-engine `test` | 43 files, 767 tests passed (includes `performance.test.ts` and `e9b.test.ts`, 31 tests together) |
| `layout-replay.ts e9c0-ta e9c0-tb e9c0-v e9c0-hs --gate --out <scratchpad>/e9b-review-replay` | exit 0. Report identical to the committed one except one timing cell (max 203 ms vs 197 ms) |
| Order independence (throwaway script, per-id canonical comparison) | 497/497 inputs give the same placements when `requests` are shuffled (2 seeds) or `relations.items` are shuffled (2 seeds) |
| Remaining orientation errors, by relation | 83/83 are on a model-named wall (`yatak-basligi` 49, `komodin` 11, `yatak` 9, others 14); 0 on default-wall items |
| Replay without the side-on fallback (patched copy of dist in the scratchpad) | orientationErrors 0, NO_FIT 108, placed 2909. Confirms the report's claim |
| Explicit `zone` vs wall default (bare wall-hugging/bed/focal items that have a zone) | 0 such items end outside their zone in either arm |
| Explicit `facing` on a default-wall item | 59 items, 0 with the target behind them (> 90°) |
| Wall-default stress (bare items, 10x8 m room, a window on every wall) | 40 `gardirop` 236 ms; 40 `kitaplik` 171 ms; 64 `gardirop` 561 ms (53 placed, 11 NO_FIT) |
| Per-split replay | validation split: floatingRatio 0.042 → 0.020, orientationErrors 0.496 → 0.102 (as large as the train split) |
| Unchanged files | `validation.ts` (`validateScene`, `CHAIR_CATEGORIES`), `wallReproject.ts`, `kinds.ts`, `apps/**` and the editor are not touched by the commit; `besidePoint`/`relationPoint`/`candidateScore` have no callers outside `src/layout` |

## Findings

### 1. Medium: the R1b TV target depends on the order of `relations.items`
`packages/scene-engine/src/layout/effective.ts:161-171`. When two seats face the same free TV unit, the first relation in
input order sets `focal.pair`, and the second is skipped (`focal.pair` already set). A probe (5 x 6 m room, sofa `against`
wall 3 and berjer `against` wall 0, both `facing` a bare `tv-unitesi`) puts the TV at (4.77, 3.00, -90°) in one relation
order and at (2.50, 5.77, 180°) when the two seat relations are swapped. The result is still deterministic for a given input,
but which seat gets the TV depends on the order Haiku lists the items, which is arbitrary. The corpus has no input with two
seats facing one focal item, so the replay cannot show this. A sofa and an armchair both facing the TV is a normal living-room
brief, though.
**Fix:** pick the seat deterministically, e.g. the largest footprint first, then the smaller id. Do this by iterating
the candidate seats sorted that way instead of in `relations.items` order. Add a test that permutes `relations.items`; the
existing mutual-pair test only reverses `requests`.

### 2. Medium: an armchair facing a model-placed TV unit gets the 1 m `front` rule (0.6 m from the TV)
`effective.ts:150-153`. R1b only applies when the TV unit is free. If Haiku placed the TV (`against`), a seat that faces it
and is no larger than it (e.g. `berjer` 0.69 x 0.89 vs a 1.8 m TV unit) falls through to the generic
`front` rule: its centre goes 1.0 m in front of the TV's front edge. Corpus evidence: hard cell `f551f73bf788` (c32), berjer
→ `tv-unitesi`, edge gap 0.60 m. Spec 3.2 and the 6.1 cohesion predicate want 1.5-3.5 m between seating and the focal item.
The comment on line 151 says seating facing a TV is handled by the inverted rule, but the guard tests `!isSeating(target)`,
not `!isSeating(own) || !isFocal(target)`.
**Fix:** exclude `isSeating(own) && isFocal(target)` from the `front` fallback, or give that pair a viewing-distance offset
(e.g. 2.0 m from the TV edge plus half the seat depth, clamped by the room). Add a test with a named-wall TV and a small
armchair.

### 3. Low: explicit and default violations have the same weight
`scoring.ts:198-208`. A broken explicit `zone` and a missed default wall each add 1 to `violation`. The rule that an explicit
relation always wins (spec 3.4, R8) therefore depends on the tie-break. Between an in-zone free-floor pose (default violated)
and an out-of-zone wall pose (zone violated), both score 1. The next key is `windowFront`, which ranks before the residual,
so an in-zone pose in front of a window would lose to a wall pose outside the zone. The corpus never hits this (0 of the
zone-carrying default items left their zone), so this is a latent issue.
**Fix:** count explicit violations before default ones, e.g. `violation = 2 * explicit + default`, or split the key into
`[hard, explicitViolation, defaultViolation, …]`. Either way, `isPerfect` and the replay stay the same in practice.

### 4. Low: a stalled round ignores every order edge, not only the cycle
`solve.ts:575-596, 792-796`. When no root can progress, the next round sets `ignoreOrder` for all pending roots and places
them in priority order. The behaviour is correct: there is no deadlock, the round count is bounded, a failed target releases
its waiter, and order edges never produce `DEPENDENCY_*` (tests at `e9b.test.ts:473-532`). However, an unrelated waiter whose
target is placeable in the same round also loses its order. 3-cycles are not broken statically (only mutual pairs are,
`effective.ts:173-182`). With the current rules a 3-cycle of order edges is unlikely, so this is a refinement.
**Fix (optional):** in a stalled round, release only the highest-priority waiter (or the waiters whose `after` target is
itself waiting), then return to normal ordering.

### 5. Low (process): record the two missed acceptance criteria as a gate amendment
`docs/tasks/ai/AI-07-E9b-replay.md` (Acceptance table). Both explanations hold:
- **orientationErrors 0.167, not 0.** Every remaining error is a model-named wall where no back-to-wall pose was admissible.
  The wall pass yields every back-to-wall candidate before any side-on one (`candidates.ts:475-477`), and a back-to-wall
  candidate has a lower `violation`. I reproduced the no-fallback variant: 0 errors, but NO_FIT 47 → 108 and placed
  2992 → 2909. That breaks two hard gates, so keeping the spec's own fallback (E9b.1, "the other angles stay as a fallback")
  is the right call. 49 of the 83 are headboards on the bed's wall, which is owner decision 6, not a solver defect.
- **Hard-suite floatingRatio -24%, not -30%.** The corpus-level target is met (-32%; core -36%; validation split -52%).
  Floating items on the hard suite fell 39 → 24 (-38%). The per-input ratio falls less because the hard rooms have fewer
  FLOOR items each. Of the 24 that remain, 16 rely only on `zone` or `centeredOn` a zone, or have no relations. 4 are
  `facing`+`zone` items whose target lies outside their zone: the explicit zone wins, which is correct. 3 are `beside`+`zone`
  and 1 is a bookcase with `against`+`zone`. The report's wording ("no usable relation") is slightly too broad. The substance
  holds, though: these items belong to E9c groups or are explicit-zone conflicts.

Accepting E9b with these misses is reasonable. Spec 6.2 still reads "orientationErrors = 0", so record the amendment in
the spec or a decision note: "0 on default/admissible items; named-wall fallbacks reported separately". Better still, report
named-wall fallbacks as their own count in `layoutQuality`, so E9c/E9d keep a clean `= 0` gate for the rest. Do not
change the metric to hide the headboards before decision 6.

### 6. Low: per-cell placement losses are hidden by the aggregate
Replay: WALKWAY_BLOCKED 63 → 70 (+11%) and DEPENDENCY_UNPLACED 52 → 57 (+10%). Both are above the 5% relative tolerance of
S2 if it is applied to reason counts (the spec gates only placed, NO_FIT and SEARCH_LIMIT explicitly). 13 cells lose items
for these reasons and 5 gain. Six cells lose two or more items: 4 home-office and bedroom-small cells in the 3.4 x 3.1 m
templates, plus `c31`. I inspected two:
- `a90bfb8163b8`: the sofa named `against` wall 1 now has its back to that wall, where E8 had it side-on. The berjer beside
  it then has no room before the door, and the rug under both follows it.
- `50c7a8b9b336`: the bed named `against` and `centeredOn` wall 3 is now head-to-wall, where E8 had it side-on. The sofa no
  longer leaves a 0.6 m walkway.

Both match the report's "honest infeasibility" explanation: E8 placed them by breaking the explicit intent. The aggregate
"placed +3" still hides a 5 → 2 home-office result, which a user would notice.
**Fix:** list the cells that lose two or more items in the replay report, and track them for E9e (density, honest drop). No
code change is needed for E9b.

### 7. Nit: window-span sampling and `windowFront` use different height tests
`candidates.ts:463` checks `dims.height > o.sillHeight`. `scoring.ts:135-147` uses `position.y + dims.height` against the
sill **and** the window top. On a raised floor area the two disagree, so a sample can be ranked "clear" yet still score
`windowFront > 0`, or the other way round. Ranking only, no correctness impact. **Fix:** share one predicate.

### 8. Nit: wording in the replay report
"83 fewer placed items" is measured against the E8 baseline (2992 → 2909). Against E9b (2995) it is 86. One word in the
report would fix it.

## Other questions from the brief

- **Determinism and input order.** Deterministic (497/497, two solves byte-identical). Placements do not depend on the order
  of `requests` or `relations.items` on the corpus. The one order dependence is finding 1. The mutual-pair break uses the
  rank, then the id, over id-sorted entries, so it does not depend on input order.
- **Score vector and `isPerfect`.** `[hard, violation, intrusion, windowFront, comfort, residual, facing, clearance, sample]`
  as in spec 3.3. `isPerfect` is `slice(0, 8)` (`solve.ts:81`), i.e. every key but the sample. The residual is scaled by the
  bbox diagonal (S11). A missed zone is now a `violation`; before, it added `1 + distance` to the residual (R8).
- **Order edges.** Order edges come only from pairs and only to a request outside the waiter's own group. A failed or placed
  target releases the waiter, and a stalled round ignores order edges, so items are never starved or dropped. Order edges
  never enter `dependencies`, so no `DEPENDENCY_*` comes from them (tested).
- **Wall default and windows.** The default applies only to FLOOR items without a positional field (`free()`,
  `effective.ts:104-107`). It continues into the free-floor search (`candidates.ts:541`) and never turns the item side-on.
  Window spans rank last across all walls, and `windowFront` ranks before the residual. Curtain NO_FIT 28 → 13.
  `code-placed.ts` is unchanged and its relations (`onWindow`) are positional, so curtains never get a default.
- **`beside`.** One shared `besidePoint`, used by `relationPoint` and the scorer. The back shift along the target's local -Z
  by `(targetDepth - ownDepth) / 2` is correct for the `frameOf` convention (front = (sin, cos)).
- **Late rotation skip.** Skips named walls, default items that stand back to a wall, and `beside` targets
  (`solve.ts:807-818`), as E9b.2 requires. Default items that fell back to the free floor can still be turned toward their
  target, which is the intended behaviour.
- **An explicit Haiku relation wins over a code default.** Defaults never overwrite a field, and there is no positional
  conflict by construction. Explicit `facing` loses to the default wall orientation, as E9b.2 sanctions; in practice
  orderedMountWalls picks the wall toward the target. The zone/default tie is finding 3.
- **Performance.** Solve p95 is 50 ms over the corpus (max 197-203 ms). `performance.test.ts` passes. The wall-default
  stress test peaks at 561 ms for 64 items, well under the 2 s per-input limit.
- **Overfitting to the five hard fixtures.** Low risk. The code has no special case for a fixture or a slug beyond the spec
  tables. The offsets are the spec 3.2 values, not tuned. The validation split improves as much as the train split. The
  fixtures only pin lower and upper bounds in `e9b.test.ts:613-638`. Those bounds are tight (`floating <= 0`, so later parts
  may need to relax them), and that is acceptable for a regression pin.

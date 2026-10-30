# AI-07 E9d independent review (use zones and the 0.8 m comfort walkway)

Commit `247f1564` on `feature/ai-assistant` (base `f6f6a1a3`). Read against `AI-07-E9-layout-spec.md` (3.3, 5 E9d with its
"As built" paragraph, 6, 10 decisions 2 and 8), `AI-07-E9-spec-review.md` (architect re-read of E9c, required change 4),
`AI-07-E9d-replay.md` and `AI-07-E9c-review.md`. No repo code was changed. Probes were throwaway scripts in the session
scratchpad. They ran against `git archive` copies of `f6f6a1a3` and `247f1564`; in the `247f1564` copy `solveCore` was
exported so the two solves could be called separately. No paid or live call was made, no `eval:db`, and nothing was
written under `out/`.

## Verdict

**Accept E9d with an amended gate, after two required changes (R1, R2) and the wording fixes in R3.**

The core is sound:
- the use-zone geometry is correct;
- the score vector and transaction vector match spec 3.3 and architect re-read 4;
- the plain solve is byte-identical to E9c on the whole corpus;
- the fallback never drops an item that E9c placed;
- the replay numbers reproduce exactly.

The two required changes:
1. **R1, behaviour, owner-visible.** The comfort key still moves items pinned by a model point relation, by up to 2.9 m. The
   code comment and owner decision 8 say this never happens.
2. **R2, performance.** The second solve breaks the `LAYOUT_LIMITS.cost` contract and doubles the worst case. In crowded
   rooms the preference solve alone now uses up a budget that E9c stayed under.

Neither shows on the corpus, where every input is < 2 s, but R1 is a visible placement regression.

## Evidence (run here)

| check | result |
| --- | --- |
| scene-engine `vitest run` | 45 files, 821 tests pass |
| scene-engine `typecheck` | clean |
| dist | `dist/index.cjs` sha256 `0fd67d3d5c87c9cb`; a scratch rebuild of `247f1564` (`tsup --out-dir <scratch>`) gives the same hash, and nothing in `src/layout` is newer than dist |
| replay `e9c0-ta e9c0-tb e9c0-v e9c0-hs --gate` | exit 0. Deterministic 497/497; regressed 0. Matches `AI-07-E9d-replay.md` exactly: useZoneIntrusions 0.209 -> 0.165, placed 2992 -> 2997, cost mean 5436 / max 86108. Hard-suite groupCohesion E9d 0.569 and useZoneIntrusions 0.253 (recomputed from `replay.json`). Solve p95 74 ms, max 222 ms, 0 inputs > 2 s |
| `performance.test.ts` (verbose) | 9/9 pass: salon 25 items 322 ms; 40 small 477 ms; 40 large 860 ms; 64 oversize 569 ms. None of the crowd cases has a category slug, so the suite never exercises a use zone or the second solve (finding 5) |
| E9c vs E9d, same process, faster of two solves, 497 inputs | E9c p50 / p95 / max 11.6 / 57.6 / 206 ms. E9d 17.2 / 80.6 / 276 ms: p95 1.40x E9c, max 1.34x. Largest per-input ratio 3.5x (79 -> 276 ms) |
| plain solve (`intrusion: false, comfort: false`) vs E9c `solveLayout` | **byte-identical on 497/497, `search` included** |
| second solve | preference solve PARTIAL in 70 inputs; it ranked a candidate, so the input was solved twice, in 67; the plain result was kept in 40. Where the preference result was kept, every item E9c placed is still placed (0 violations) |

## Findings

### 1. Comfort moves model point-relation items off their point, contrary to decision 8 (major, R1)

Location: `solve.ts:778-783` (`softKeys`), `scoring.ts:258-260`, `useZones.ts:30-35`.

**What happens.** `pinPointRelations` moves only the `intrusion` term into the residual. `comfort` (key 4) still ranks before
`residual` (key 5), and pinned items are treated like any other.

**What was measured.** Of 751 model `beside` items on the corpus:
- 25 end > 0.3 m further from their `besidePoint` than in E9c;
- 14 of the 25 return exactly to their E9c distance when comfort is off. Two examples:
  - `e5eba6431705`: a nightstand `beside` the bed (right, plus `against` wall 3) goes from 0.09 m to **2.96 m** off its
    point;
  - `3bb247291e7d`: an item goes from 0.02 m to 2.75 m off its point.

**Why it matters.** Three statements say the opposite:
- `useZones.ts:34`: "may slide a little but never swaps sides or leaves its target";
- spec decision 8: "keeps a `beside`/`centeredOn`/`under`/... item at the point Haiku named";
- the replay's own table: "on the requested side 594 (E9c 605)", the same 594 with the switch off, so the swaps are not
  caused by the use zones.

A nightstand moved across the room so that a 0.6 m walkway becomes 0.8 m is the kind of placement the judge marks down.

**Fix (recommended).** For pinned items, take comfort out of key 4 too. Either drop it, or add it to the residual with a
bounded weight such as 0.5 m. The replay's "Tuning done" section already measured "comfort ignored for pinned items":
`beside` moves 54 -> 43, and 0.8 m inputs 404 -> 381, still +22 against E9c.

**Alternative.** Keep the behaviour, but:
- correct the comment, the As-built paragraph and decision 8;
- put "comfort may move a pinned item" to the owner as part of decision 8.

**Test.** Add a unit test with a pinned `beside` item whose point breaks 0.8 m but keeps 0.6 m.

### 2. The second solve breaks the cost contract and doubles the worst case (major, R2)

Location: `solve.ts:215-247`.

**What is wrong.** `LAYOUT_LIMITS.cost` is documented as the "wall-clock proxy for the whole solve" (`types.ts`). Each of
the two solves gets the full 3,000,000. The returned `search.cost` is their sum, so it can reach 6,000,000. On the
corpus the largest cost is 86,108, so nothing binds there.

**Synthetic probes** (64 FLOOR requests with slugs; two doors and a window):

| input | E9c | E9d |
| --- | --- | --- |
| 64 wardrobes 1.6 x 0.9 m in 8 x 6 m | cost 3.0 M, 5.6 s | cost 6.0 M, 14.6 s |
| 64 dining tables 1.6 x 0.9 m in 10 x 8 m | 2.8 M, 5.1 s | 5.8 M, 11.1 s. The preference solve hit the cap and placed 25 instead of 29; the fallback rescued it |
| 64 wardrobes in 14 x 12 m | **COMPLETE**, 2.24 M, 3.7 s | the preference solve hits the cap (PARTIAL 62), then the plain solve: 5.24 M, 8.7 s |
| 64 desks in 12 x 10 m, half `against` | 1.03 M, 1.8 s | 2.40 M, 4.5 s |

Run separately, the cost-to-time ratio is the same in both solves (1.2-1.8 µs per unit). So the intrusion work that is not
charged to `cost` is negligible, and the extra time comes from the second solve plus the higher search cost.

**Why the preference solve runs out of budget.** An intruding candidate counts half towards `ADMISSIBLE_ALTERNATIVES`, so up
to 2x the validations per item. In crowded rooms this exhausts the budget where E9c finishes. The fallback hides it.

**Fix.** Keep the total within one `LAYOUT_LIMITS.cost` / `.total`, for example by threading a budget into `solveWith`:
- the preference solve gets at most half;
- the plain solve gets what is left.

The corpus maximum is 86k, so the replay does not change. Add a `performance.test.ts` case with zoned slugs that ends
PARTIAL, for example 64 wardrobes in 8 x 6 m. Assert `search.cost <= LAYOUT_LIMITS.cost` and a time budget.

### 3. The fallback can hide regressions in the preference solve (minor)

Location: `solve.ts:226-246`.

**The problem.** Nothing in the result says the second solve ran, or which solve won. Two cases are invisible from outside:
- a preference solve that loses items to its own budget (finding 2);
- a preference solve that loses items to a future bug in the keys.

Today they only show up as higher `cost`. The "68 PARTIAL, 41 as E9c" figures in the replay report had to be derived offline.

**Fix.**
- Add diagnostics such as `search.preferenceResolve?: { ran: true; kept: 'preference' | 'plain'; preferenceUnplaced: n }`,
  and count it in the replay report.
- Re-solve only when the preference solve has a search-dependent unplaced reason (`NO_FIT`, `WALKWAY_BLOCKED`, `BLOCKED`,
  `SEARCH_LIMIT`, `DEPENDENCY_UNPLACED`), not for pre-failures such as `INVALID_RELATION`, `NO_SUPPORT` or `FIXED_ITEM`.

**What is right.** The comparison rule itself is correct and conservative: keep the preference result only when it places
more items, or as many and a superset of the plain set. The plain arm is exactly E9c.

### 4. The returned `search` mixes summed and single-solve fields (nit)

Location: `solve.ts:239-246`.

`cost` and `total` are summed over both solves, but `transactions` and `transactionCost` come from the winning solve only.
Either sum all four, or document that the transaction fields belong to the winner.

### 5. `performance.test.ts` does not cover E9d (minor)

Location: `performance.test.ts:48-75`.

The crowd products have no `categorySlug`, so `useZoneSpec` returns undefined, intrusion is always 0 and the second solve
never runs. The salon is COMPLETE. See finding 2 for the missing case.

### 6. The hard-comfort test does not tell hard from soft (minor)

Location: `e9d.test.ts:371-377`.

The soft solve of the same input already reaches 0.8 m (the test at `:364`), so this test would pass if `hard` did nothing.
Use an input where soft accepts < 0.8 m and hard leaves the item unplaced or in another pose. Also state in the
`ComfortOptions` comment that the gate is relative to the base: once the base has lost 0.8 m, every candidate is admitted.
A hard rejection is reported as `WALKWAY_BLOCKED` while the 0.6 m rule is still met, which the user-facing reason does not
explain. This only matters if decision 2 flips.

### 7. The transaction "intruding member kept" test is pure (nit)

Location: `e9d.test.ts:349-355`.

The test exercises `transactionScore`, not the pose loop. The code path is correct as read: `solve.ts:1104-1142`
- uses `score[3]` (Σintrusion) for the half count;
- computes comfort once against `retained`;
- scores members with comfort 0.

An integration test would guard it better.

### 8. The rest is correct (no change needed)

- **Use-zone geometry.**
  - `useZoneShape` builds strips in the item frame: front +Z across the width, sides along the depth, no corners.
  - `useZoneBlockedArea` clips the room as subject and the convex strip as window. Sutherland-Hodgman keeps the signed area
    correct for a concave subject, so this is right for L/T rooms.
  - A bed's foot strip counts as its single front, as documented.
  - `useZoneOverlap` is symmetric.
- **Exemptions.** The solver (requests plus fixed items) and the metric (final scene) use the same `useZoneExemptions`.
- **Determinism.** Every cache is a WeakMap keyed by object identity and never iterated. Determinism holds on 497/497.
- **Score vector.** `[hard, violation, intrusion, windowFront, comfort, residual, …]` as in 3.3. The transaction vector is
  `[hard, Σviolation, missed, Σintrusion, ΣwindowFront, comfort(anchor only), Σresidual, …]` per re-read 4 (a) and (b).
  Members are scored with comfort 0, so comfort counts once per pose.
- **`pinPointRelations`.** It reads only model relations, so code defaults yield. The intrusion-to-residual weight is
  m² / scale against m / scale, that is 1 m² ≈ 1 m. A nightstand (≈ 0.2 m² footprint plus a 0.25 m² front strip) can
  therefore slide at most ≈ 0.45 m for its own intrusion, which is sane. Zones never swap its side: the side swaps are
  comfort (finding 1).
- **Comfort raster.**
  - Second `createWalkwayGrid` at 0.8 m, with its own WeakMap cell cache and the same 0.1 m cells, so `rasterUnits`
    is the right charge.
  - The base check is cached per base object and charged once; each trial is charged.
  - A base that has already lost 0.8 m costs nothing further and gives 0 to every candidate.
- **Untouched.** `validateScene`, `CHAIR_CATEGORIES`, wall reprojection and the editor are unchanged: the diff touches only
  the files listed in the commit. `solveLayoutWith` is not exported from the package. `USE_ZONE_OPTIONS` and
  `COMFORT_OPTIONS` are frozen module constants.
- **Kinds table** matches spec E9d.1 (`sifonyer` = chest, `dolap` = sideboard; the bed comes from the `bed` kind).
- **Metrics.** `useZoneIntrusions` (pairs > 0.05 m², exemptions applied, zone-less pairs skipped), `useZoneIntrusionM2` and
  `useZoneWallBlocked` match spec 6.1. They are wired into `LAYOUT_METRICS`, and the API literal is extended.

## Honesty of the reported misses

The replay report is honest and reproducible: every number checked here matches. It states the −50% miss, the −46%
achievable with decision 8 off, the hard-suite cohesion breach and the doubled worst case.

Two statements overreach:
- **"never leaves the point Haiku named"** (finding 1). The report's own side-count row (594 vs E9c 605, the same with the
  switch off) shows that comfort moves pinned items.
- **"Code cannot clear these without overriding the model."** True as stated, but it omits that comfort already overrides
  the model for 14 `beside` items.

The hard-suite groupCohesion figure, −5.6% relative (0.603 -> 0.569), is real, and the five causes listed are plausible:
- two desk chairs turned away for 0.8 m;
- a dining seat yielding to a display cabinet's zone;
- a bunk-room chair.

They are code-default seats yielding to comfort and zones. R1 does not affect them, because those seats are not pinned.

## Recommended amended gate (for the owner)

Accept E9d when R1 and R2 are done and the replay is rerun. The amended gate:

1. useZoneIntrusions ↓ ≥ 20% against E8 with `pinPointRelations` on (measured −21%). The −50% target moves to the
   cumulative E9e (density) + E9f (prompt) gate.
2. **New guard:** no model point-relation item ends > 0.3 m further from its point than in E9c because of an E9d key. With
   R1 this should be 0 from comfort and only the bounded intrusion slide remains. Report the count.
3. Hard-suite groupCohesion: accept a one-off −6% relative against E9c, on condition that the 6.4 blind judge comparison does
   not score E9d worse on hard inputs. If it does, revisit comfort for code-default seats.
4. Keep the rest of 6.2 as is: deterministic, 0 cells lose items against E9c, p95 ≤ 1.5x E8, every corpus input < 2 s. Add:
   `search.cost ≤ LAYOUT_LIMITS.cost` on every input, including the synthetic zoned crowd case.

Decision 2 (comfort soft) stays as proposed. Decision 8 should be put to the owner with R1's behaviour, so that "pinned"
means pinned against both E9d keys.

# AI-07 E9d replay (use zones and the 0.8 m comfort walkway)

Working-tree solver with E9d against the captured E8 solver and the E9c solver on the frozen E9a corpus ($0, no Haiku, no
paid call). Spec: `AI-07-E9-layout-spec.md` 5 E9d (with its "As built" paragraph) and 6.2.

Gate command, twice (both exit 0, `replay.json` identical apart from timings), solver dist sha256 `0fd67d3d5c87c9cb`:

`pnpm exec tsx test/live/eval/layout-replay.ts e9c0-ta e9c0-tb e9c0-v e9c0-hs --gate --out <scratchpad>/e9d-replay-final`

and once over the E9b captures (`e9b-ta e9b-tb e9b-v e9b-hs`, 494 inputs): exit 0, deterministic 494/494, regressed 0.

The E9c column re-solves the same inputs with the dist built at `f6f6a1a3` (sha256 `25862aefe94e2905`, the dist of
`AI-07-E9c-replay.md` revision 2). Every arm is scored by the working-tree `layoutQuality`, so `useZoneIntrusions` is
back-computed for E8 and E9c (S1). Solve times: the faster of two solves on this machine; the E8 column is the capture
pipeline's time.

## Review fixes (revision 2, after `AI-07-E9d-review.md`)

This section supersedes the numbers further down, which are revision 1 (`247f1564`, dist `0fd67d3d`). Gate over `e9c0-*` twice
(both exit 0, `replay.json` identical apart from timings) and over `e9b-*` (exit 0), dist sha256 `74ab3f484ada1076`.

What changed:
- **R1, comfort and pinned items.** With `pinPointRelations` on, the soft comfort key is 0 for an item whose model relation
  fixes its point; the hard gate still applies. In addition, the second-solve choice rejects a preference result that leaves a
  point-relation item more than 0.3 m further from its point than the plain solve. Corpus cell `e5eba6431705`: its right
  nightstand was 2.96 m off its point and is now within 0.1 m. That cell is a unit test (`__fixtures__/e9-d-pinned.json`).
  `pointRelationDistance` (`scoring.ts`) measures the distance for the solver and for the replay's pinned guard.
- **R2, one budget.** The preference solve may use the whole `LAYOUT_LIMITS` budget while no E9d key has ranked a candidate;
  without ranked keys it is the plain (E9c) solve and no second solve runs. Once a key has ranked a candidate, its cap drops
  to half the budget, and the plain solve gets what is left. The second solve now runs only when an item is unplaced for a
  search reason: `NO_FIT`, `WALKWAY_BLOCKED`, `BLOCKED`, `SEARCH_LIMIT`, `DEPENDENCY_UNPLACED` or `NO_WALL`. Overshoot is at
  most one validation, as before E9d.
  - `performance.test.ts`: 64 wardrobes (8 x 6 m) and 64 dining tables (10 x 8 m), two doors, with zoned slugs.
  - Measured on this machine: cost 3,000,238 and 3,000,912 (`LAYOUT_LIMITS.cost` 3,000,000 plus one validation), 5.0 s and
    3.8 s. Before the fix the review measured 6.0 M / 14.6 s and 5.8 M / 11.1 s.
- **Findings 3, 4.** `search.preferenceResolve: { kept, preferenceUnplaced }` is present when the second solve ran. `layout-replay.ts`
  prints the count. `transactions` and `transactionCost` are now summed over both solves like `cost` and `total`, and the
  E9c test that counts transactions expects 2 when the input was solved twice.
- **Findings 6, 7.** The hard-comfort test now uses a table with a named zone. The soft key keeps the table in that zone at
  0.6-0.8 m; the hard gate takes it out of the zone at 0.8 m or more. The test fails if `hard` does nothing. A solver-level
  test runs a group transaction in which the only coffee-table poses intrude on a wardrobe zone: the coffee table is placed.
  The `ComfortOptions` comment states that the gate is relative to the base and that a hard rejection reads `WALKWAY_BLOCKED`.
- **R3 wording.** "Never leaves the point Haiku named" was false in revision 1: comfort moved 14 model `beside` items, one of
  them by 2.9 m. The corrected statement: neither E9d key moves a pinned item far by itself. The intrusion residual lets it
  slide by at most about 0.45 m. It can still end further away when a neighbour or its target is placed differently; the
  pinned guard below counts those cases.

### E8 -> E9c -> E9d revision 2 (`e9c0-*`, 497 inputs)

| metric | E8 | E9c | E9d rev 2 |
| --- | --- | --- | --- |
| useZoneIntrusions, core / hard / all | 0.193 / 0.273 / 0.209 | 0.176 / 0.323 / 0.205 | 0.146 / 0.263 / **0.169** |
| intruding pairs, all | 104 | 102 | 84 |
| useZoneIntrusions, train / validation | 0.251 / 0.071 | 0.229 / 0.063 | 0.196 / 0.039 |
| useZoneWallBlocked, all | 0.133 | 0.056 | 0.018 |
| walkwayWidthM, core / hard / all | 0.810 / 0.819 / 0.812 | 0.821 / 0.832 / 0.824 | 0.829 / 0.847 / 0.833 |
| inputs with a 0.8 m walkway or wider | 338 | 359 | 381 |
| groupCohesion, core / hard / all | 0.503 / 0.321 / 0.470 | 0.761 / 0.603 / 0.732 | 0.758 / **0.575** / 0.725 |
| groupCohesion, train / validation | 0.556 / 0.393 | 0.796 / 0.688 | 0.792 / 0.687 |
| floatingRatio, all | 0.047 | 0.031 | 0.028 |
| placed | 2992 | 2994 | 2996 |
| NO_FIT / SEARCH_LIMIT / WALKWAY_BLOCKED / DEPENDENCY_UNPLACED | 47 / 0 / 63 / 52 | 32 / 0 / 71 / 57 | 30 / 0 / 71 / 57 |
| curtain unplaced | 28 | 15 | 15 |
| solve ms p50 / p95 / max | 39 / 155 / 470 | 12 / 53 / 183 | 14 / 77 / 267 |
| search cost mean / max | 4483 / 94960 | 3841 / 85220 | 4876 / 85460 |
| second solve run / plain kept | - | - | 65 / 10 |
| pinned guard: point-relation items > 0.3 m further from their point than in E9c | - | - | 16 of 1692 |

Cells losing items against E9c: 0; 2 gain one item. Validator ok and every opening reachable: 495/497 (the same two
INVALID_INPUT cells). Deterministic 497/497.

Pinned guard, attribution. With the pinned intrusion residual switched off in a scratch build, 11 of the 16 remain. So 5 are
the bounded intrusion slide, and 11 are items whose point moved or was blocked because a neighbour or the target was placed
differently. Most of those 11 are dining chairs in model `beside` chains whose table yielded to a zone (cells 7929f4a227ce,
fdeb108e8761, f4c62d255e85), plus one rug `under` a desk chair. None comes from comfort.

On the E9b captures (`e9b-*`, 494 inputs; first column the E9b capture):

| metric | E9b capture | E9c | E9d rev 2 |
| --- | --- | --- | --- |
| useZoneIntrusions, core / hard / all | 0.168 / 0.375 / 0.209 | 0.171 / 0.292 / 0.194 | 0.133 / 0.250 / 0.156 |
| useZoneIntrusions, train / validation | 0.218 / 0.063 | 0.221 / 0.063 | 0.181 / 0.031 |
| inputs with a 0.8 m walkway or wider | 360 | 367 | 382 |
| groupCohesion, core / hard / all | 0.686 / 0.492 / 0.653 | 0.764 / 0.605 / 0.737 | 0.759 / 0.558 / 0.725 |
| placed | 2969 | 2966 | 2969 |
| second solve run / plain kept; pinned guard | - | - | 68 / 6; 13 of 1649 |

0 cells lose items against E9c; deterministic 494/494, regressed 0.

### Acceptance against the amended gate (spec 6.2, after the review)

| criterion | result |
| --- | --- |
| useZoneIntrusions down >= 20% against E8 (pinPointRelations on) | **missed by one pair on `e9c0-*`**: -19.1% (0.209 -> 0.169; 104 -> 84 pairs). Met on `e9b-*`: -25% (0.209 -> 0.156). The review measured -21% before R1. Taking comfort away from pinned items gave back 2 pairs and 23 inputs at 0.8 m (404 -> 381). Not tuned further |
| pinned guard reported | 16 of 1692 (`e9c0-*`), 13 of 1649 (`e9b-*`): 5 bounded slides, 11 from neighbours; 0 from comfort |
| search.cost <= LAYOUT_LIMITS.cost on every input, synthetic zoned crowd included | met up to one validation of overshoot, as before E9d: corpus max 85,460; zoned crowds 3,000,238 and 3,000,912 |
| hard-suite groupCohesion at most -6% against E9c, subject to the 6.4 judge | -4.6% (0.603 -> 0.575): inside the S2 5% as well. The judge comparison is still due |
| deterministic, 0 cells lose items, p95 <= 1.5x E8, every input < 2 s | met: 497/497 and 494/494; 0 and 0; p95 77 ms (E8 155); max 267 ms |

### Tests (revision 2)

- scene-engine: 45 files, 825 tests. `e9d.test.ts` has 19 tests (new: the pinned fixture, the distinguishing hard-comfort
  test, the solver-level transaction test). `performance.test.ts` has 11 tests (the two zoned crowds). The E9c transaction-
  count test is updated. Typecheck and eslint are clean.
- API: 101 files, 1291 tests, typecheck clean, `nest build` ok. The contract fixture is unchanged (not regenerated). Web AI
  tests: 9 files, 162 tests.

The sections below are revision 1 and are kept for the record.

## What E9d changed

- **Use zones (E9d.1).** `USE_ZONE_SLUGS` / `useZoneSpec` in `kinds.ts`. Wardrobe and display cabinet have a 0.7 m front.
  Chest (`sifonyer`), nightstand, sideboard (`dolap`), console and TV unit have a 0.5 m front. Beds (the `bed` kind) have
  0.6 m on each long side and 0.5 m at the foot. A desk has a 0.8 m front, a sofa or armchair (`kanepe`, `moduler-kanepe`,
  `koltuk`, `berjer`) a 0.45 m front, and a dining or meeting table 0.6 m all round. The strips are rectangles in the item's
  frame (`useZoneShape`, new `layout/useZones.ts`). Seats, lamps, rugs, plants and poufs have no zone. Solver and metric
  only: `validateScene`, `CHAIR_CATEGORIES`, wall reprojection and the editor are untouched.
- **`intrusion` (E9d.2, key 2 of the 3.3 vector).** This is the m² (rounded to 0.01) of this item's footprint in other floor
  items' zones, plus their footprints in its own zone. It also counts the part of its own single front strip that lies behind
  a wall or inside a structure (`useZoneBlockedArea`). Without that term, a desk turned to face the wall, because that keeps
  its front out of everyone's way (corpus cell f0712e885397). Two kinds of pair may overlap: members of one detected group
  (`useZoneExemptions` over `detectGroups`, e.g. a seat in its desk zone) and items joined by a model relation edge. The
  key ranks after `violation`, so a named zone or wall always wins (unit test). An intruding admissible candidate counts half
  towards `ADMISSIBLE_ALTERNATIVES`, in `select` and in the pose loop.
- **Model point relations outrank the use zones (new owner decision 8, `USE_ZONE_OPTIONS.pinPointRelations`, default on).**
  Without this rule, the replay moved model-`beside` items off their point to clear other items' zones. In one hard-suite
  room (28636ec0c7ff) a nightstand Haiku put `beside` the bed on the left moved to the right. Now an item whose model
  relation fixes its point (`beside`, `centeredOn` an item or a wall, `under`, `above`, `onSurface`, `onWindow`) carries its
  intrusion in its distance residual (1 m² weighs as 1 m off the point). It may slide a little, but (revision 1 wording, corrected above: comfort still moved it) it never leaves the point
  Haiku named to clear a zone. Items bound only to a wall or a zone, free items and code defaults (group positions, default
  walls) still yield. Numbers for both settings are below.
- **Comfort tier (E9d.3, key 4), owner decision 2 as proposed: soft.** A second cached `createWalkwayGrid` at 0.8 m is used,
  with its own per-object cell cache. For admissible floor-obstacle candidates, `comfort` is 1 when the candidate breaks a
  0.8 m walkway that its base scene still had. A base that already fails 0.8 m gives every candidate 0, because adding an
  obstacle never widens a walkway, so the key never decides anything there. Each raster pass is charged to `cost` (R7). In
  the transaction it enters once per pose, against the scene without the anchor and its members (architect re-read 4a).
  `COMFORT_OPTIONS.hard` turns it into a solver gate (tested); `validateScene` keeps 0.6 m.
- **The E9d keys never cost an item.** Spec E9d.2 says "Soft: no new `NO_FIT`". The first replay lost 6 items in 5 cells.
  The causes: a desk taking the window wall, after which the curtain and headboard did not fit, and a dining table leaving
  the bed's zone, after which its chairs and a bookcase lost the walkway. All were small rooms, including the known b23/b24
  cells. The fix is a second solve: when a PARTIAL solve ranked any candidate with an E9d key, the same input is solved again
  without the keys. The preference solve is kept only when it places more items, or as many items including every item the
  plain solve places. Without the second condition, one cell traded a desk for a curtain. Both solves are pure; the result's
  `search` is their sum. 68 of 497 inputs end PARTIAL; 41 of them end exactly as in E9c.
- **Transaction vector with non-zero intrusion (architect re-read, required change 4).** `[hard, Σviolation, missed,
  Σintrusion, ΣwindowFront, comfort, Σresidual, facing, clearance, sample]` holds as built. A soft member with intrusion is
  kept, not shed, and `comfort` counts once (unit test).
- **Metrics (`layoutQuality`, eval `LAYOUT_METRICS`).** `useZoneIntrusions` (spec 6.1: pairs of non-rug floor items whose
  overlap exceeds 0.05 m², with the solver's exemptions; groups detected over the final scene like `groupCohesion`).
  `useZoneIntrusionM2` (summed overlap). `useZoneWallBlocked` (report only: items whose front strip is more than 0.05 m²
  behind a wall).

## E8 -> E9c -> E9d (`e9c0-*`, 497 inputs; mean per input unless a count)

| metric | E8 | E9c | E9d |
| --- | --- | --- | --- |
| useZoneIntrusions, core / hard / all | 0.193 / 0.273 / 0.209 | 0.176 / 0.323 / 0.205 | 0.143 / 0.253 / **0.165** |
| intruding pairs, all (count) | 104 | 102 | **82** |
| useZoneIntrusions, train / validation | 0.251 / 0.071 | 0.229 / 0.063 | 0.188 / 0.047 |
| useZoneIntrusionM2, core / hard / all | 0.085 / 0.105 / 0.089 | 0.079 / 0.164 / 0.096 | 0.062 / 0.116 / 0.073 |
| useZoneWallBlocked, all | 0.133 | 0.056 | **0.016** |
| walkwayWidthM, core / hard / all | 0.810 / 0.819 / 0.812 | 0.821 / 0.832 / 0.824 | 0.839 / 0.855 / **0.842** |
| inputs with a 0.8 m walkway or wider, all | 338 | 359 | **404** |
| groupCohesion, core / hard / all | 0.503 / 0.321 / 0.470 | 0.761 / 0.603 / 0.732 | 0.757 / 0.569 / 0.724 |
| groupCohesion, train / validation | 0.556 / 0.393 | 0.796 / 0.688 | 0.793 / 0.684 |
| floatingRatio, all (floating / floor items) | 0.047 (96 / 2193) | 0.031 (49 / 2184) | 0.027 (40 / 2187) |
| relatedExcessGapM / relatedFarShare, all | 0.191 / 0.162 | 0.188 / 0.135 | 0.187 / 0.131 |
| orientationErrorsDefault / Named, all | 0 / 0.527 | 0 / 0.165 | 0 / 0.163 |
| windowFrontItems, all | 0.113 | 0.089 | 0.089 |
| placed, all | 2992 | 2994 | **2997** |
| NO_FIT / SEARCH_LIMIT / WALKWAY_BLOCKED / DEPENDENCY_UNPLACED | 47 / 0 / 63 / 52 | 32 / 0 / 71 / 57 | 29 / 0 / 71 / 57 |
| curtain unplaced, all | 28 | 15 | 15 |
| solve ms p50 / p95 / max, all | 39 / 155 / 470 | 13 / 64 / 242 | 18 / 87 / 274 |
| search cost mean / max | 4483 / 94960 | 3841 / 85220 | 5436 / 86108 |

Cells losing items against E9c: **0**; gaining: 3 (b20 home-office twice, b24 home-office). The known small-room cells of
`AI-07-E9b-replay.md` (b14 home-office and bedroom-small, b24, b16, c31) keep exactly the E9c placed counts. 108 items move
more than 0.5 m against E9c. Validator ok and every opening reachable: 495/497, the same two INVALID_INPUT cells as before.

### On the E9b captures (`e9b-*`, 494 inputs, fresh Haiku draws; first column = the E9b capture)

| metric | E9b capture | E9c | E9d |
| --- | --- | --- | --- |
| useZoneIntrusions, core / hard / all | 0.168 / 0.375 / 0.209 | 0.171 / 0.292 / 0.194 | 0.131 / 0.260 / **0.156** |
| useZoneIntrusions, train / validation | 0.218 / 0.063 | 0.221 / 0.063 | 0.177 / 0.031 |
| inputs with a 0.8 m walkway or wider | 360 | 367 | 405 |
| groupCohesion, core / hard / all | 0.686 / 0.492 / 0.653 | 0.764 / 0.605 / 0.737 | 0.759 / 0.558 / 0.725 |
| placed | 2969 | 2966 | 2969 |
| NO_FIT / WALKWAY_BLOCKED | 37 / 65 | 37 / 67 | 35 / 66 |
| solve ms p95 / max | 142 / 278 | 70 / 252 | 102 / 240 |

Cells losing items against E9c: 0; gaining 3.

### Owner decision 8, measured (`pinPointRelations`, `e9c0-*`)

| | on (shipped) | off (spec 3.3 literally) |
| --- | --- | --- |
| useZoneIntrusions, all (pairs) | 0.165 (82), -21% vs E8 | 0.113 (56), -46% vs E8 |
| useZoneIntrusions, train / validation | 0.188 / 0.047 | 0.137 / 0.039 |
| groupCohesion, all / hard | 0.724 / 0.569 | 0.721 / 0.565 |
| placed | 2997 | 2995 |
| model `beside` items moved > 0.3 m relative to their target (of 757) | 54 | 67 |
| model `beside` items on the requested side of their target | 594 (E9c 605) | 594 |
| `centeredOn` item / `under` items moved > 0.3 m | 10 / 5 | 11 / 8 |

## Acceptance (spec 6.2, E9d)

| criterion | result |
| --- | --- |
| two replays byte-identical; validator ok and reachable on 100% of results | met: 497/497 and 494/494 deterministic, regressed 0, same two INVALID_INPUT cells unshippable in both arms |
| useZoneIntrusions down >= 50% | **not met**: -21% against E8 (0.209 -> 0.165), -20% against E9c; e9b corpus -25% against its capture. With decision 8 off: -46%. The remaining 82 pairs: 33 are in inputs that end exactly as in E9c (the plain solve was kept, or nothing could move); 38 involve an item whose point a model relation fixes (`beside`, `under`, `centeredOn`, a headboard), mostly a bed `centeredOn` a wall against a desk, wardrobe or dining table Haiku put in the same small room; 11 others. Code cannot clear these without overriding the model; that is E9e (density) and E9f (prompt) territory. (Review R3: in revision 1 the comfort key did override the model for 14 `beside` items; fixed in revision 2) |
| placed drops <= 2%; NO_FIT / SEARCH_LIMIT not up > 1 pp | met: 2994 -> 2997; NO_FIT 32 -> 29, SEARCH_LIMIT 0 -> 0 |
| E9d does not lose items in the known small rooms | met: 0 cells lose an item against E9c, on both corpora |
| solve p95 <= 1.5 x E8, every input < 2 s | met: p95 87 ms (E8 155 ms), max 274 ms |
| no other regression (S2) | core cohesion 0.761 -> 0.757 and all 0.732 -> 0.724 are within 5%; **hard-suite groupCohesion 0.603 -> 0.569 (-5.6% relative) is just outside it** (5 hard inputs lose a predicate: a desk chair turned away from its desk to keep 0.8 m in a 2.2 x 2.5 m room, twice; a default dining seat leaving its slot in front of a display cabinet; a bunk-room desk chair). floatingRatio, relatedExcessGapM, relatedFarShare, windowFrontItems, orientation and curtains are equal or better |
| comfort tier preferred and charged | met: inputs with a 0.8 m walkway 359 -> 404; the 0.8 m raster is charged to `cost` (mean 3841 -> 5436, which also includes the second solves) |

## Tuning done on the replay (general rules; validation moved like train)

1. Without the wall term, `useZoneWallBlocked` stayed at 0.052 (E9c 0.056) because desks turned to face a wall. With the term
   it fell to 0.002 in that version (0.016 as shipped, where model point relations keep their place).
2. The first version lost 6 items. The second solve with the "count, then same set" rule restored them all; a count-only
   rule had kept a desk -> curtain trade.
3. Tried and dropped, no gain: a third solve with the use zones but without comfort (53 pairs vs 52); `windowFront` ranked
   before `intrusion` (no change); a quarter-weight count of intruding candidates (-4 pairs, slower; the spec's half is kept);
   a guard against intrusion in the facing post-pass (no change); comfort ignored for pinned items (beside moves 54 -> 43,
   but 0.8 m inputs 404 -> 381).

## Tests

- scene-engine: 45 files, 821 tests. The new file `e9d.test.ts` (17 tests) covers:
  - the zone table and its slugs;
  - overlap area both ways, wall and structure blocking, exemptions;
  - a wardrobe front kept free;
  - the named zone winning (R8);
  - a nightstand keeping its side, with the switch off moving it;
  - a desk never facing the wall;
  - the transaction vector with intrusion;
  - comfort, soft and hard;
  - a corpus fixture whose preference solve loses two items, now all placed (`__fixtures__/e9-d-fallback.json`, geometry
    and dims only);
  - the five E9 corpus fixtures with no intrusion, 0.8 m walkways and input-order independence.

  `performance.test.ts` budgets unchanged and passing. Typecheck and eslint are clean.
- API: 101 files, 1291 tests (`eval-layout.spec.ts` quality literal extended), typecheck clean, `nest build` ok. The contract
  fixture is unchanged (`contract-fixture.spec.ts` passes without `UPDATE_AI_CONTRACT_FIXTURE`). Web AI tests: 9 files,
  162 tests pass.

## Open issues

- **Gate miss**: `useZoneIntrusions` -21%, against a target of -50% (above). The owner decides decision 8. The judge (6.4)
  remains the arbiter of placement.
- Hard-suite `groupCohesion` -5.6% relative to E9c (S2 tolerance 5%), from the comfort tier and from seat defaults yielding
  to zones.
- The second solve doubles the worst-case solve time for PARTIAL inputs: each solve keeps its own `LAYOUT_LIMITS.cost`, and
  the reported `search` is the sum.
- `yatak-basligi` beside a bed counts as an intrusion into the bed's side zone (decision 6 is still open).
- Reviews still due (spec section 8): code and performance review of E9d; the 6.4 judge comparison is pre-registered after E9d.

## No-loss retry (judge follow-up, after `AI-07-E9-judge.md`)

Queued fix from the blind judge: c31|1 (`c31-misafir-ofis-karma`, repeat 1, cell `ad801e069e51`) lost desk, bookcase and lamp
under E9b/E9c (E8 6 placed, E9d 4). Haiku named the west wall (3.2 m) for the 2.29 m wardrobe, the desk and the bookcase; E9d
put the wardrobe flat on it first (largest footprint goes first) and the other two found no admissible pose. $0 replay, no
Haiku, no paid call. Solver dist sha256 `a99796d2ea7db5df` (the measurement build `e456866fafad755e` differed only in
formatting; both replays reproduce byte for byte apart from timings) (E9d rev 2: `74ab3f484ada1076`, rebuilt from `0dcfdb5b` for the
paired timings and the pinned guard below; identical sha).

What changed (`solve.ts`, `solveLayoutWith`; `validateScene`, `CHAIR_CATEGORIES`, the editor and every relation, pose rule and
score key are unchanged):
- **Retry with the failed items first.** When the kept solve (preference or plain) is PARTIAL with an item unplaced for lack of
  an admissible pose (`NO_FIT`, `WALKWAY_BLOCKED`, `BLOCKED`, `NO_WALL`; not `SEARCH_LIMIT`, not `DEPENDENCY_UNPLACED`, whose
  target is promoted itself), the input is solved once more with those items' roots at the front of the solve order (same
  footprint order among them), with the keys of the kept solve. This is the judge's "item placed after the failed slots",
  general rather than wardrobe-specific: the large item that took the room is now solved after them.
- **Promoted dependents go with their target.** A promoted item that depends on a placed one (an armchair `beside` a sofa)
  cannot go first. Its target is solved in an E9c transaction with it (25% of the remaining budget, as in E9c.4), where a member
  left out weighs as one broken model field (`EXPLICIT_VIOLATION_WEIGHT`), so the target may take the side-on pose on its named
  wall that E9b.1 already allows as a fallback; the search looks at up to 4x the poses while every pose sheds a member (like a
  zone-bound member in E9c). Order edges of such a member are ignored (order only).
- **Keep rule.** The retry is kept only when it places more items and leaves no item of a model point relation more than 0.3 m
  further from its point than the first result (the R1 pinned guard). `LayoutInput` carries no slot priority or must-have flag,
  so the count decides; a tie keeps the first result. Tried and dropped on the replay: a footprint-area tie-break (it kept 6
  equal-count trades with lower cohesion), and the retry without the pinned guard (+71 items instead of +56, but 16 pinned items
  ended 0.4-3.0 m off their point, nightstands away from their bed: explicit relations must win).
- **One budget.** The retry gets what the solves before it left of `LAYOUT_LIMITS` and does not run when nothing is left (the two
  64-item zoned crowds of `performance.test.ts` exhaust it: no retry, cost 3,000,238 / 3,000,912 as before). `search` sums all
  solves; `search.noLossRetry: { kept: 'retry' | 'first', promoted }` says what happened. Deterministic and input-order
  independent (unit tests reverse requests, relation items and the product map).
- **Replay gate line** (`layout-replay.ts`): any input whose candidate places 2 or more items fewer than the baseline arm is
  listed in the report (`brief|template|repeat cell (b -> c)`) and fails `--gate` (`PLACED_DROP_GATE`, `placedDrops`, unit
  test in `eval-layout.spec.ts`). Against E8 it would have failed E9d on 6 `e9c0-*` inputs: c31|1 (6 -> 4), b09 home-office|2
  (5 -> 3), b14 home-office|1 (5 -> 2), b14 home-office|2, b14 bedroom-small|1 and |2 (4 -> 2 each). All six now place as many
  as E8.

Gate commands (`--gate`, exit 0 on both; `e9c0-*` run twice, `replay.json` identical apart from timings):
`layout-replay.ts e9c0-ta e9c0-tb e9c0-v e9c0-hs --gate` and `layout-replay.ts e9d-ta e9d-tb e9d-v e9d-hs --gate`.

### E9d -> no-loss retry

`e9c0-*` (497 inputs, E8 capture as baseline; E9d column from the rev 2 replay). `e9d-*` (495 inputs, fresh Haiku draws
captured with the E9d solver: 429/495 candidates byte-identical to their capture, the other 66 are the inputs the retry ran on).

| metric | E8 (`e9c0`) | E9d (`e9c0`) | retry (`e9c0`) | E9d (`e9d` capture) | retry (`e9d`) |
| --- | --- | --- | --- | --- | --- |
| placed, all | 2992 | 2996 | **3052** | 2978 | **3031** |
| placed, hard suite | 659 | 665 | 672 | 655 | 659 |
| inputs losing items against E8 (>= 2 items) | - | 14 (6) | 7 (**0**) | - | - |
| inputs losing items against E9d | - | - | 0 | - | 0 |
| inputs gaining items against E9d | - | - | 23 | - | 22 |
| NO_FIT / WALKWAY_BLOCKED / DEPENDENCY_UNPLACED | 47 / 63 / 52 | 30 / 71 / 57 | 27 / 55 / 20 | 30 / 64 / 60 | 29 / 51 / 21 |
| curtain NO_FIT | 28 | 13 | 8 | 16 | 11 |
| groupCohesion, core / hard / all | 0.503 / 0.321 / 0.470 | 0.758 / 0.575 / 0.725 | 0.746 / 0.563 / 0.713 | 0.750 / 0.532 / 0.713 | 0.736 / 0.532 / 0.701 |
| floatingRatio, all | 0.047 | 0.028 | 0.028 | 0.035 | 0.035 |
| useZoneIntrusions, all (pairs) | 0.209 (104) | 0.169 (84) | 0.169 (84) | 0.147 (73) | 0.154 (76) |
| walkwayWidthM, all; inputs at 0.8 m or wider | 0.812; 338 | 0.833; 381 | 0.835; 386 | 0.826; 369 | 0.824; 363 |
| orientationErrorsNamed, all | 0.527 | 0.165 | 0.185 | 0.182 | 0.196 |
| pinned guard: point-relation items > 0.3 m further than in E9d | - | - | 0 of 1683 | - | 0 of 1711 |
| solve ms p50 / p95 / max (paired, same machine, faster of 2) | 39 / 155 / 470 (capture) | 13 / 67 / 228 | 12 / 82 / 292 | 13 / 65 / 248 | 13 / 86 / 241 |
| search cost mean / max | 4483 / 94960 | 4876 / 85460 | 5533 / 85460 | 5047 / 138573 | 5670 / 138573 |
| retry run / kept | - | - | 66 / 23 | - | 66 / 22 |
| unshippable baseline / candidate, regressed | 2 / 2, 0 | | 2 / 2, 0 | 2 / 2, 0 | 2 / 2, 0 |

- **c31|1 recovers**: 6 placed (sofa, desk, desk chair, bookcase, lamp on the desk, curtain); the wardrobe is now the one
  `WALKWAY_BLOCKED`. Desk and bookcase stand on their named west wall. c31|2 gains one item (6 -> 7), c31|3 is unchanged.
- Every metric change comes from the 23 / 22 inputs where the retry was kept: on every other input the result is identical to
  E9d (quality byte-equal on `e9c0`, result byte-identical to the capture on `e9d`). The cohesion dip (all -1.7% on `e9c0`,
  -1.7% on `e9d`; hard -2.1% / 0%) and the named-orientation rise are the price of the extra items: they are mostly side-on
  anchors on their named wall in 3.1-3.4 m rooms (E9b.1's own fallback), and an added item that joins a group it cannot fully
  complete. The `e9d` intrusions (+3 pairs) and 0.8 m walkways (-6 inputs) are the same 22 inputs carrying more furniture.
  All within the S2 5%.
- Remaining single-item losses against E8 (7, all present in E9d too): b14 dining-room|1, b24 bedroom-small|1, b14
  home-office|3, b16 dining-room|2, b21 dining-room|1, b10 home-office|1 and |2. In six of them (all but b10 home-office|1) a
  retry that placed the item was rejected by the pinned guard (it pushed a `beside` nightstand or dining chair off its point).
- Solve time: p95 +15-21 ms against E9d on the same machine, still well under E8's 155 ms; max < 0.3 s.

### Tests

- scene-engine: 46 files, 830 tests. New `noLoss.test.ts` (5 tests): c31|1 fixture (`__fixtures__/e9-nl-c31.json`) places desk,
  bookcase and lamp on the named wall, retry kept, input-order independent; the dependent transaction (`e9-nl-b09.json`, corpus
  cell a90bfb8163b8, COMPLETE as in E8); the pinned guard (`e9-nl-b10.json`, corpus cell 32125a68e97f: the retry that would push a
  nightstand 2.8 m off its bed is not kept); no retry on a COMPLETE input; a tie keeps the first result. The E9c release test now
  expects 3 transactions (the retry is a third solve) and `noLossRetry: { kept: 'first' }`. Typecheck and eslint clean.
- API: 101 files, 1292 tests (new gate-line test), typecheck clean, `nest build` ok. Web AI tests: 9 files, 161 tests pass (no
  web change).

## No-loss retry, review fixes (after `AI-07-E9-noloss-review.md`)

This section supersedes the numbers of the previous one (`29d5678e`, dist `a99796d2`). The review found that the count-only keep
rule traded brief essentials (beds, sofas) for groups of small items in 12 of the 22 kept retries on `e9d-*`. That section's
"0 inputs lose items against E9d" compared counts only: per item, 13 of those 22 retries dropped something. Its "all within S2"
was wrong for named orientation. Solver dist sha256 `27c09e70b1f836a9`.

What changed:
- **Finding 1, roots are never traded.** A retry is kept only if it places every root the first result places. A root is a FLOOR
  request that depends on no other request (`onSurface`, `above`, `beside`, `under`, `centeredOn` an item) and is not a member of
  another request's E9c group: the bed, the sofa, the desk, the wardrobe, a dining table. It must also place more items, and it
  may give up a non-root item (a curtain, a guest) only for at least two more items each. `LayoutInput` is unchanged: no slot
  priority (owner / architect decision). Deviation from the requested "superset of roots": WALL, CEILING and SURFACE items are
  not roots. Under the strict rule c31|1 cannot recover at all. Every layout of its 7 items found has room for 6 at most, and
  the only one that keeps all FLOOR roots is E8's own, without the curtain.
- **Relaxed second retry (needed for c31|1 under finding 1).** If the promoted retry is not kept, the input is solved once more
  in the usual order. The roots that share a model-named wall with a promoted item may stand side-on on that wall, and there
  their side-on poses rank first (`relaxWallPose`, set only by this retry): c31|1's 2.29 m wardrobe on the wall of the desk and
  the bookcase. It reuses what the budget has left, and the same keep rule applies. On c31|1 it reproduces E8's layout: the same
  6 items, none moved more than 0.5 m.
- **Finding 2.** In the retry, the pinned guard counts an item of a model point relation that the first result places and the
  retry leaves out as a violation. `pinnedDrift` is exported for its unit test. The E9d preference / plain choice still uses the
  old form; its keep rule already demands a superset at equal count.
- **Finding 3.** The extra transaction weight now counts only promoted members left out, not E9c group-default members. In
  addition, a retry may turn at most one more item side-on to its named wall than it places extra items. That rejects e.g. a
  relaxed b16 dining-room|2 retry: +1 item, +3 side-on. Named orientation is still above the S2 5%: see the open decision below.
- **Finding 4.** The transaction runs only when `softMembers()` really contains a promoted dependent; otherwise the head keeps
  the envelope path.
- **Finding 5.** `search.noLossRetry.kept` is now `retry | relaxed | first | skipped`; `skipped` means no budget was left. The
  `types.ts` comment of `transactions` / `transactionCost` says they sum every solve: search effort, not the returned scene.
- **Finding 6.** `layout-replay.ts` lists per input the categories the candidate drops against the baseline arm (`lostItems`,
  a report column). It also lists the inputs that lose a brief essential: `essentialDrops`, from `essentials` in `briefs.json`,
  `hard-briefs.json` and `hardsuite-briefs.json` by brief id. Report only, not a gate: against the E8 baseline of `e9c0-*`, E9d
  already loses an essential on 11 inputs. The 5 that remain (b14 home-office|3 sofa, b10 wardrobe x3, c19 headboard) are older
  than this change, so a gate would fail on known, accepted cells. Unit-tested.

### E9d -> no-loss retry, review fixes

Columns as in the previous table. `e9d` baseline = the E9d capture: 429/495 byte-identical, the rest are the inputs the retry ran on.

| metric | E8 (`e9c0`) | E9d (`e9c0`) | fixed (`e9c0`) | E9d (`e9d`) | fixed (`e9d`) |
| --- | --- | --- | --- | --- | --- |
| placed, all / hard suite | 2992 / 659 | 2996 / 665 | **3015 / 668** | 2978 / 655 | **2993 / 658** |
| inputs losing >= 2 items vs baseline (gate) | - | 6 | **0** | - | 0 |
| inputs losing a brief essential vs baseline | - | 11 | 5 | - | 0 |
| retry run: promoted kept / relaxed kept / first / skipped | - | - | 66: 10 / 1 / 55 / 0 | - | 66: 10 / 1 / 55 / 0 |
| kept retries dropping a root / an essential vs E9d | - | - | 0 / 1 (c31|1 curtain) | - | 0 / 0 |
| kept retries dropping any item vs E9d | - | - | 1 (c31|1 curtain) | - | 1 (b14 home-office|3 curtain, not essential) |
| pinned guard vs E9d (left out counted) | - | - | 0 | - | 0 |
| groupCohesion, core / hard / all | .503 / .321 / .470 | .758 / .575 / .725 | .752 / .569 / .719 | .750 / .532 / .713 | .743 / .532 / .707 |
| floatingRatio, all | .047 | .028 | .027 | .035 | .036 |
| useZoneIntrusions, all (hard) | .209 (.273) | .169 (.263) | .171 (.273) | .147 (.255) | .149 (.265) |
| walkwayWidthM; inputs at 0.8 m or wider | .812; 338 | .833; 381 | .833; 382 | .826; 369 | .824; 363 |
| orientationErrorsNamed, all | .527 | .165 | **.183 (+10.9%)** | .182 | **.198 (+8.8%)** |
| solve ms p50 / p95 / max, paired against E9d on a loaded machine (E9d itself ran about 2x slower than in the previous table) | - | 25 / 127 / 416 | 26 / 182 / 771 | 25 / 123 / 445 | 25 / 186 / 611 |
| search cost max | 94960 | 85460 | 86614 | 138573 | 138573 |

Gate commands as before, `--gate` exit 0 on both corpora; deterministic 497/497 and 495/495; unshippable regressed 0.

- **c31|1** places sofa, desk, desk chair, bookcase, lamp and wardrobe, the same 6 items and positions as E8 (relaxed retry). The
  curtain is the one essential it gives up against E9d, for desk, bookcase and lamp. c31|2 gains one item without a drop.
- **Item level against E9d:** across both corpora, exactly two kept retries drop an item: the curtain on c31|1 and the curtain
  on b14 home-office|3 (not an essential there). Both drops pay for 2 net extra items. No kept retry drops a root or a
  point-relation item. The review's 13 swaps (beds and sofas for dining groups, c25's bed for a desk and a wardrobe) are gone.
- **Placed:** +19 on `e9c0-*` and +15 on `e9d-*`, against +56 / +53 for the count-only rule. All 6 inputs that lost 2 or more
  items against E8 recover, so the gate line passes.
- **Solve time:** p95 is 1.43-1.51x E9d paired. That is mostly the relaxed second retry, which runs on most of the 55 inputs
  where the promoted retry is not kept. Max < 0.8 s on the loaded machine.

### Open decision (owner / architect): named orientation is outside S2

`orientationErrorsNamed` is +10.9% relative on `e9c0-*` (82 -> 91 side-on items) and +8.8% on `e9d-*` (90 -> 98). S2 allows 5%.
The extra side-on items belong to the cells the >= 2 gate line requires to recover. They are E8's layouts of those cells: c31|1
alone adds 3, because wardrobe, desk and bookcase all stand side-on on the 3.2 m wall, exactly as in E8. The b14 home-office /
bedroom-small cells (2 -> 4 items) add 1 each.

Rules tried on the replay, each keeping the root and pinned guards:
- side-on increase <= extra items: c31|1 not recovered, so the >= 2 gate fails;
- <= extra items - 1: same;
- no increase at all: c31|1 and the b14 cells not recovered;
- <= extra items + 1 (shipped): the gate passes.

So the gate line and S2 named orientation cannot both hold with the information the solver has. Options: (a) accept an S2
exception for named orientation, recorded here, with the c31|1 judge pair re-run; (b) drop the relaxed retry and the
transaction weight, keeping only promoted retries without side-on poses, and live with c31|1 and the b14 losses (gate line
off); (c) carry slot priority / essentials into `LayoutInput`, so a retry can be limited to inputs that lose an essential.

### Tests (review fixes)

- scene-engine: 46 files, 832 tests; typecheck and eslint clean. `noLoss.test.ts` has 7 tests:
  - c31|1 kept by the relaxed retry, with the wardrobe side-on on its named wall;
  - the root veto on corpus cell b23 bedroom-small|1 (`__fixtures__/e9-nl-b23.json`, the E9d capture input): the bed stays;
  - the dropped-item pinned veto (`pinnedDrift`);
  - the dependent transaction, the pinned guard, no retry on a COMPLETE input, a tie keeps the first.
- API: 101 files, 1293 tests (new: `lostCategories`, the essentials report line), typecheck clean, `nest build` ok. Web AI: 9
  files, 161 tests. `validateScene`, `CHAIR_CATEGORIES` and the editor are unchanged. `LayoutInput` is unchanged.

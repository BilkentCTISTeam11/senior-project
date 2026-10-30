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
  intrusion in its distance residual (1 m² weighs as 1 m off the point). It may slide a little, but it never leaves the point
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
| useZoneIntrusions down >= 50% | **not met**: -21% against E8 (0.209 -> 0.165), -20% against E9c; e9b corpus -25% against its capture. With decision 8 off: -46%. The remaining 82 pairs: 33 are in inputs that end exactly as in E9c (the plain solve was kept, or nothing could move); 38 involve an item whose point a model relation fixes (`beside`, `under`, `centeredOn`, a headboard), mostly a bed `centeredOn` a wall against a desk, wardrobe or dining table Haiku put in the same small room; 11 others. Code cannot clear these without overriding the model; that is E9e (density) and E9f (prompt) territory |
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

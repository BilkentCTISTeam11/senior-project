# AI-07 E9c replay (functional groups)

Working-tree solver with E9c against the captured E8 solver and the E9b solver on the frozen E9a corpus ($0, no Haiku, no
paid call). Gate command (exit 0, two runs identical apart from timings, solver dist sha256 `3957754c2f72c2f8`):

`pnpm exec tsx test/live/eval/layout-replay.ts e9c0-ta e9c0-tb e9c0-v e9c0-hs --gate --out <scratchpad>/e9c-replay-final`

The E9b column comes from re-solving the same 497 inputs with the E9b dist built at `4d1318cc` (sha256 `efc421bdba0ab210`,
the dist of `AI-07-E9b-replay.md`), with every arm scored by the working-tree `layoutQuality` (so `groupCohesion` is
back-computed for E8 and E9b, S1). Solve times: the faster of two solves on this machine; the E8 column is the capture
pipeline's time (E8 on this machine, from the E9b report: core p95 43 ms, hard p95 111 ms).

## Review fixes (revision 2, after `AI-07-E9c-review.md` and the architect re-read of E9c)

This section supersedes the numbers further down, which are the first revision (`0a60510e`, dist `3957754c`). Gate over
`e9c0-*` twice (exit 0, identical apart from timings, dist sha256 `25862aefe94e2905`) and over `e9b-*` (exit 0).

What changed:
- **Finding 1 (major), zones.** A member whose model zone does not overlap its anchor's model zone gets no group default
  (overlapping zones, e.g. a coffee-table zone inside the living zone, keep it). A group position outside the member's zone
  goes straight to the zone's own sample grid, and `select` looks at up to 4 x 8 admissible candidates while all of them miss
  the zone. Replay (`e9c0-*`): 128 group-default members, 119 with a model zone, **107 take the `zoneCentreYields` path, 0 end
  outside their zone** (before: 14); on `e9b-*`: 124 / 123 / 95 / 0. Unit tests for both repros (`centeredOn` and `zone`-only)
  and for an anchor without a zone.
- **Findings 2, 3.** Only a `hali` takes a rug slot by the kind tables; a kind-table step prefers a group that already holds an
  edge neighbour, and member edges are followed once more after it.
- **Finding 5 / S-E9c-1 / S-E9c-2.** Comments and spec say "admits no intact pose (no violation, a default wall included)";
  the per-pose budget check and the kept `facing` are documented.
- **Finding 6.** The tautology is replaced by a test: a bare nightstand of a failed bed is placed, its default `beside` never a
  dependency. **Architect 1:** spec 3.4, E9c.2 and the R5 row describe the built design; test: armchair anchor facing its coffee
  table resolves its mutual order edges deterministically.
- **Finding 7.** `groupCohesion` is now the mean of per-group shares (spec 6.1); pooled counts stay as `groupPredicates`/
  `groupSatisfied`. The values below are therefore not directly comparable with the first revision (E8 0.464 -> 0.470).
- **Finding 8, architect 2, 6.** Spec text: detection tie-break, ring ends first, `zoneCentreYields` recorded as owner
  decision 7 (open) with the E9f prompt lever as the durable fix, group-aware E9e drop ranking noted (no E9e code).
- **Architect 3.** Released soft members get their per-item allowance back (cheap; at most 64 checks were charged anyway).
- **Architect 4.** Transaction vector `[hard, Σviolation, missed, Σintrusion, ΣwindowFront, comfort, Σresidual, facing, clearance,
  sample]`, with `comfort` once per pose (`transactionScore`, unit-tested: a member with a soft cost is kept, not shed).
- **Architect 5.** New gate metrics `relatedExcessGapM` and `relatedFarShare` (spec 6.1/6.2); `nearestRelatedGapM` report-only.
- **Owner decision 5.** Narrowed rule behind `reseatBesideChains` (default still **off**): no bar stools (`tabure`,
  `bar-taburesi`), and only chains whose `beside` links, seat to seat, reach the table. 377 seats (e9c0) / 397 (e9b) would be
  re-seated when on.

### E8 -> E9b -> E9c (revision 2), switch off (shipped) and on

| metric (mean per input) | E8 | E9b | E9c off | E9c on |
| --- | --- | --- | --- | --- |
| groupCohesion, core / hard / all | 0.503 / 0.321 / 0.470 | 0.693 / 0.474 / 0.653 | 0.761 / 0.603 / **0.732** | 0.838 / 0.724 / 0.818 |
| groupCohesion, train / validation | 0.556 / 0.393 | 0.736 / 0.604 | 0.796 / 0.688 | 0.870 / 0.773 |
| relatedExcessGapM, core / hard / all | 0.170 / 0.292 / 0.191 | 0.188 / 0.224 / 0.194 | 0.182 / 0.217 / **0.188** | 0.187 / 0.213 / 0.191 |
| relatedFarShare, all | 0.162 | 0.139 | **0.135** | 0.146 |
| nearestRelatedGapM, all (report only) | 0.381 | 0.361 | 0.385 | 0.397 |
| floatingRatio, core / hard / all | 0.036 / 0.093 / 0.047 | 0.023 / 0.071 / 0.032 | 0.023 / 0.063 / 0.031 | 0.022 / 0.062 / 0.030 |
| orientationErrorsDefault / Named, all | 0 / 0.527 | 0 / 0.167 | 0 / 0.165 | |
| placed, all | 2992 | 2995 | 2994 | 2994 |
| NO_FIT / SEARCH_LIMIT / WALKWAY_BLOCKED, all | 47 / 0 / 63 | 32 / 0 / 70 | 32 / 0 / 71 | 32 / 0 / 71 |
| curtain unplaced, all | 28 | 15 | 15 | |
| solve ms p95 / max, all | 155 / 470 | 49 / 191 | 45 / 175 | 41 / 103 |

On the E9b captures (`e9b-*`, 494 inputs, baseline = E9b capture), switch off: groupCohesion 0.653 -> 0.737, relatedExcessGapM
0.199 -> 0.188, relatedFarShare 0.152 -> 0.143, floatingRatio 0.039 -> 0.036, placed 2969 -> 2966, deterministic 494/494,
regressed 0. Input-order independence: 497/497 (requests and relations shuffled, two seeds).

### Acceptance (revision 2)

| criterion | result |
| --- | --- |
| deterministic, validator ok and reachable | met: 497/497 and 494/494, two replays identical, regressed 0 |
| groupCohesion up >= 0.15 absolute | met: +0.262 paired against E8 (0.470 -> 0.732); +0.079 against E9b |
| relatedExcessGapM down against E8, not up against E9b beyond S2 | **borderline**: mean 0.191 -> 0.188 against E8 but the paired delta over the 443 shared inputs is +0.0002 (flat); against E9b 0.194 -> 0.188 (down; on `e9b-*` paired -0.011). `relatedFarShare` falls clearly: 16.2% -> 13.5% (paired -0.0185). The zone fix costs part of the first revision's gain (the reviewer back-computed 0.183 then): members now stay in their own zone, away from a partner in another zone |
| explicit zone wins | met: 0 group-default members outside their model zone |
| placed, NO_FIT, SEARCH_LIMIT, curtains, time | met: 2994 vs 2992; 32 vs 47; 0; 15 vs 28; p95 45 ms, max 175 ms |
| floatingRatio | 0.047 -> 0.031 (E9b 0.032); the hard suite gives back part of the first revision's gain (0.052 -> 0.063), the cost of the zone fix |
| switch on (decision 5) | cohesion 0.818, placed and unplaced unchanged; relatedExcessGapM 0.188 -> 0.191 and relatedFarShare 13.5% -> 14.6% (not analysed further); not shipped |

The sections below are the first revision, kept for the record. Its statement that remaining zone conflicts are resolved "the
zone wins" was not true in 14 cases (review finding 1); it is now.

## What E9c changed

- **`layout/groups.ts` (new): detection (E9c.1).** Anchors: every sofa (else the largest armchair), dining/meeting table, bed,
  desk. Members first through relation edges (pass 0: an edge to an anchor in either direction; later passes: an edge to a
  member), then through the kind tables into the compatible group with the largest anchor footprint, then the smaller id
  (S3); a desk chair prefers a desk, a pendant a dining table, else a seating group with a coffee table. Capacities by kind:
  one coffee table, rug and pendant per group, two nightstands per bed, one seat per desk. Pure, input-order independent.
- **Group defaults (E9c.2, `effective.ts`).** Only for members without a positional field: coffee table 0.45 m in front of
  the sofa (facing it); armchair/pouf around the coffee table, ends first, facing it; seating rug in front of the sofa so it
  covers the whole coffee table and the sofa's front (far edge 0.1 m past the coffee table); bed rug under the lower two
  thirds; nightstand `beside` the bed, the free side left then right, 0.05 m gap; dining/desk seat at a slot per spec 3.2
  (`productKind`), facing the table; pendant `above` the dining table, else the coffee table. Defaults only fill absent
  fields, never touch the input, add no dependency (so no `DEPENDENCY_*`, no cycle, `layoutRelationErrors` unchanged).
- **Two switches, `GROUP_OPTIONS`** (an optional third argument of `effectiveRelations`, tested both ways):
  `reseatBesideChains: false` (owner decision 5, conservative default: a seat Haiku chained with `beside` is not re-seated) and
  `zoneCentreYields: true` (a coffee table, armchair, seat or rug whose only positional field is `centeredOn` a zone keeps the
  zone as a `violation` constraint but takes its group position inside it; 105 of 150 coffee tables in the corpus are
  zone-centred, the main FLOATING source after E9b). Flip either constant to change the behaviour.
- **Placement (E9c.3).** Members the group positions sort right after their anchor (role order, then id); everything else,
  including members the model positioned, keeps the footprint order. The anchor is first searched with its footprint grown
  by the group envelope (coffee table or desk seat in front, nightstands on their sides, dining seats along the long sides);
  an envelope pose that breaks a model relation (side-on to a named wall, outside a zone) is discarded, so the envelope never
  outranks explicit intent.
- **Transaction fallback (E9c.4, R6, R7).** Only when the envelope admits no anchor pose and the anchor has ready soft
  members: the existing host/guest pose loop (bound surface guests unchanged and indivisible) plus up to 8 soft members, each
  placed with 8 candidates per pose; a member that does not fit adds 1 to the residual; vector = spec 3.3 summed over anchor
  and placed members, then the anchor's facing, clearance, sample. Sub-budget: 25% of the remaining `cost` and `total`.
  Unplaced soft members are released and solved alone later; a pre-failed, existing-scene or not-ready member is left out.
  Soft members are the members E9c positions (`groupDefault`); see "Tuning" for why. `result.search.transactions` /
  `transactionCost` report it (present only when a transaction ran).
- Smaller: the zone centre no longer pulls an item with a group position or a seat/ring/focal kind pair (the `violation`
  key keeps it in its zone); a rug takes its anchor's rotation first; the facing post-pass also skips pair targets and group
  anchors (S5).
- **`groupCohesion` (spec 6.1, `cohesion.ts`)** in `layoutQuality` (`groupCohesion`, `groupPredicates`, `groupSatisfied`) and in
  the eval `LAYOUT_METRICS`; placed members only. Diagnostic (S12).
- **Harness fix (`aggregate.ts`, `report.ts`, `eval.live.ts`).** `compareRuns` takes σ from the baseline's repeats, else the
  candidate's, else the pooled train repeats of the batch runs named in `AI_EVAL_NOISE_RUNS` (e.g. `e9b-ta,e9b-tb` for
  `e9b-v`); without any it reports `nonInferior: null`, printed as **sigma unavailable** (not NO), with a `sigma from` column.
  Old `results.json` files with σ = 0 also print "sigma unavailable". Unit test in `eval-aggregate.spec.ts`.
- `apps/web/src/editor/ai/__fixtures__/proposal.full-room.json` regenerated with `UPDATE_AI_CONTRACT_FIXTURE=1` (the solver now
  places that fixture's coffee table group differently); no editor code changed; the 162 web AI tests pass on it.

## E8 -> E9b -> E9c (same 497 inputs)

| metric (mean per input) | core E8 | core E9b | core E9c | hard E8 | hard E9b | hard E9c | all E8 | all E9b | all E9c |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| groupCohesion | 0.496 | 0.686 | **0.768** | 0.320 | 0.461 | **0.609** | 0.464 | 0.646 | **0.739** |
| group predicates satisfied / judged | 539/1220 | 716/1220 | 803/1220 | 82/321 | 109/322 | 161/322 | 621/1541 | 825/1542 | 964/1542 |
| floatingRatio | 0.036 | 0.023 | 0.019 | 0.093 | 0.071 | 0.052 | 0.047 | 0.032 | 0.025 |
| floating items / placed non-rug FLOOR | 57/1682 | 33/1673 | 28/1672 | 39/511 | 24/512 | 12/512 | 96/2193 | 57/2185 | 40/2184 |
| orientationErrorsDefault (gate 0) | 0 | 0 | **0** | 0 | 0 | **0** | 0 | 0 | **0** |
| orientationErrorsNamed | 0.565 | 0.188 | 0.188 | 0.374 | 0.081 | 0.081 | 0.527 | 0.167 | 0.167 |
| nearestRelatedGapM | 0.359 | 0.357 | 0.380 | 0.485 | 0.381 | 0.385 | 0.381 | 0.361 | 0.381 |
| walkwayWidthM | 0.810 | 0.822 | 0.822 | 0.819 | 0.821 | 0.837 | 0.812 | 0.822 | 0.825 |
| densityRatio | 0.224 | 0.219 | 0.220 | 0.174 | 0.176 | 0.176 | 0.214 | 0.211 | 0.211 |
| windowFrontItems | 0.098 | 0.075 | 0.078 | 0.172 | 0.131 | 0.121 | 0.113 | 0.087 | 0.087 |
| placed | 2333 | 2331 | 2329 | 659 | 664 | 665 | 2992 | 2995 | 2994 |
| NO_FIT / SEARCH_LIMIT | 34/0 | 23/0 | 24/0 | 13/0 | 9/0 | 8/0 | 47/0 | 32/0 | 32/0 |
| WALKWAY_BLOCKED / DEPENDENCY_UNPLACED | 44/42 | 52/47 | 53/47 | 19/10 | 18/10 | 18/10 | 63/52 | 70/57 | 71/57 |
| curtain unplaced | 22 | 12 | 13 | 6 | 3 | 2 | 28 | 15 | 15 |
| solve ms p50 / p95 / max | 38/118/244 | 10/37/77 | 9/33/89 | 46/220/470 | 13/89/207 | 11/82/110 | 39/155/470 | 11/51/207 | 10/49/107 |
| search cost mean / max | 3671/46019 | 2952/30004 | 3054/46922 | 7744/94960 | 6522/86470 | 6079/47114 | 4483/94960 | 3663/86470 | 3656/47114 |

Splits (generalisation): train cohesion 0.546 -> 0.726 -> 0.802, validation 0.392 -> 0.603 -> 0.698 (E9b -> E9c +0.076 train,
+0.095 validation); floating train 0.024 -> 0.021, validation 0.020 -> 0.016; placed validation 800 -> 801.

Remaining floaters (E9c, all inputs): calisma-koltugu 7, berjer 7, lambader 6, sehpa 10 (E9b 21), sandalye 3, yan-sehpa 2,
komodin 2, others 3. Most are explicit-zone conflicts (the item's zone excludes its partner, the zone wins) or model `beside`
chains.

On the E9b-solver captures (`e9b-ta e9b-tb e9b-v e9b-hs`, 494 inputs, fresh Haiku draws; baseline = the E9b capture):
groupCohesion 0.646 -> 0.747, floatingRatio 0.039 -> 0.030, placed 2969 -> 2966, NO_FIT 37 -> 37, WALKWAY_BLOCKED 65 -> 67,
deterministic 494/494, regressed 0 (gate exit 0).

Transactions: they ran in 9 of 991 inputs (both corpora), at most 3 569 cost units each (25% cap: 750 000).

## Acceptance (spec 6.2, E9c)

| criterion | result |
| --- | --- |
| two replays byte-identical; validator ok and reachable on 100% | met: 497/497 deterministic, two replays identical; unshippable 2 = 2 (the same two INVALID_INPUT cells), regressed 0; 497/497 input-order independent (requests and relations shuffled, two seeds) |
| groupCohesion up >= 0.15 absolute | met: +0.275 against E8 (0.464 -> 0.739; core +0.272, hard +0.289); +0.093 against E9b |
| nearestRelatedGapM down | **not met**: 0.381 -> 0.381 against E8 (paired +0.007), up from E9b's 0.361. Cause: E9b left 79 of 112 coffee tables closer than 0.3 m to their sofa (cramped, at the zone centre); E9c puts 65 of them in the 0.3-0.6 m band of spec 3.2/6.1, which is a larger gap by design. Seats, desks and chairs moved closer (negative deltas). The metric rewards the cramped placement here; reported, not tuned |
| placed down <= 2% | met: 2992 -> 2994 (E9b 2995) |
| NO_FIT / SEARCH_LIMIT not up > 1 pp | met: 47 -> 32 / 0 -> 0 |
| orientationErrorsDefault = 0 (E9b amendment) | met: 0; named fallbacks 0.167, unchanged from E9b |
| curtain unplaced not up | met: 28 -> 15 (E9b 15) |
| solve p95 <= 1.5x E8, every input < 2 s | met: core p95 33 ms, hard 82 ms, max 110 ms |
| no other regression (S2) | WALKWAY_BLOCKED 63 -> 71 (E9b 70, +1 from E9b); 3 cells lose an item against E9b, 2 gain; same small-room pattern as E9b (track for E9e) |

## Owner decision 5, measured (not shipped)

With `reseatBesideChains: true` (seats Haiku chained with `beside` to their table or another seat re-seated around the
table), on the same replay: groupCohesion 0.739 -> **0.846** (core 0.862, validation 0.811, hard 0.777), placed 2994 (same),
unplaced reasons unchanged. The judges' "chairs in a row" tag comes from these chains (219 of 497 dining chairs are `beside`
another chair, 168 `beside` the table). The default stays off until the owner decides.

## Tuning done on the replay (general rules, validation improved like train)

1. An envelope pose that broke a named wall made 18 desks and 4 sofas side-on; such poses are now discarded (orientation
   named 0.201 -> 0.167).
2. Ordering every member, including model-positioned nightstands, right after its anchor cost 9 items in small bedrooms;
   only group-positioned members are moved forward now.
3. The transaction with all members committed lost 9 items (2986 placed) for +0.001 cohesion; with soft members limited to
   the members E9c positions (R6 "soft members are E9c group members") placed is 2994 and cohesion the same.
4. Dropping the zone centre for E9b's generic `front` rule pushed an armchair 1 m in front of a bed (fixture c35 floating);
   the generic rule keeps its E9b zone compromise.
5. The seating rug was first `under` [sofa, coffee table] (bbox centre): it covered only 71% of the coffee table; it is now
   placed by reach in front of the sofa.

## Tests

- scene-engine: 44 files, 794 tests (new `e9c.test.ts`: detection from edges/kinds and order independence, bedroom armchair
  vs bed rug, desk-chair preference, defaults fill only absent fields / no dependency / no relation error, pre-failed member
  never fails the anchor, failed anchor releases members, both switches, envelope path sofa+coffee+rug+armchair, bed with
  nightstands and rug, six chairs on a 1.8 m table fill both long sides, transaction runs/releases/stays within 25%, bound
  guest indivisible, budget left for later items, cohesion predicates and convex intersection, five corpus fixtures keep or
  raise cohesion and are order-independent; `performance.test.ts`: 25-item salon, 3 groups, 8 x 6 m < 3 s); typecheck clean.
- API: 101 files, 1291 tests (new sigma test), typecheck clean, `nest build` ok. Web AI tests (162) pass on the regenerated
  contract fixture.

## Open issues

- Reviews still required by spec section 8: code review and an architect re-read of the transaction.
- nearestRelatedGapM criterion missed for a reason above; decide whether to keep it as an E9c gate.
- Owner decision 5 (data above) and decision 6 (headboards: still side-on fallbacks and losses in small bedrooms).
- The pre-registered judge comparison (6.4) is after E9d; no render was judged here.
- WALKWAY_BLOCKED stays +8 against E8 in small rooms (E9b +7): E9e territory.

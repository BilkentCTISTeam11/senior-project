# AI-07 E9b replay (orientation, anchoring, distance)

Working-tree solver with E9b against the captured E8 solver on the frozen E9a corpus ($0, no Haiku). Command:
`pnpm exec tsx test/live/eval/layout-replay.ts e9c0-ta e9c0-tb e9c0-v e9c0-hs --gate --out <dir>` (gate passed, exit 0), and the same
over the core runs (`e9c0-ta e9c0-tb e9c0-v`, 398 inputs) and the hard suite (`e9c0-hs`, 99 inputs) separately. Two full replays
gave identical results (solver dist sha256 `efc421bdba0ab210`, after the review fixes of `AI-07-E9b-review.md`: findings 1, 2, 3, 7 in code; 5, 6, 8 here). Baseline = captured E8 result; E8 solve times on this machine come
from a replay of the unchanged solver at `efb380df` (the "baseline" ms column of the report below is the capture pipeline's).

## Before / after

| metric (mean per input) | core E8 | core E9b | hard E8 | hard E9b | all E8 | all E9b |
| --- | --- | --- | --- | --- | --- | --- |
| floatingRatio | 0.036 | 0.023 (-36%) | 0.093 | 0.071 (-24%) | 0.047 | 0.032 (-32%) |
| floating items / placed non-rug FLOOR | 57 / 1682 | 33 / 1673 (-42%) | 39 / 511 | 24 / 512 (-38%) | 96 / 2193 | 57 / 2185 |
| orientationErrors | 0.565 | 0.188 | 0.374 | 0.081 | 0.527 | 0.167 |
| orientation errors / checked | 225 / 839 | 75 / 829 | 37 / 172 | 8 / 173 | 262 / 1011 | 83 / 1002 |
| orientationErrorsDefault (gated, = 0) | 0.000 | **0.000** | 0.000 | **0.000** | 0.000 | **0.000** |
| orientationErrorsNamed (side-on fallbacks, reported) | 0.565 | 0.188 | 0.374 | 0.081 | 0.527 | 0.167 |
| nearestRelatedGapM | 0.359 | 0.357 (paired +0.003) | 0.485 | 0.381 | 0.381 | 0.361 |
| walkwayWidthM | 0.810 | 0.822 | 0.819 | 0.821 | 0.812 | 0.822 |
| densityRatio | 0.224 | 0.219 | 0.174 | 0.176 | 0.214 | 0.211 |
| windowFrontItems | 0.098 | 0.075 | 0.172 | 0.131 | 0.113 | 0.087 |
| placed | 2333 | 2331 (-0.09%) | 659 | 664 | 2992 | 2995 |
| NO_FIT / SEARCH_LIMIT | 34 / 0 | 23 / 0 | 13 / 0 | 9 / 0 | 47 / 0 | 32 / 0 |
| WALKWAY_BLOCKED / DEPENDENCY_UNPLACED | 44 / 42 | 52 / 47 | 19 / 10 | 18 / 10 | 63 / 52 | 70 / 57 |
| curtain unplaced | NO_FIT 22 | NO_FIT 11 | NO_FIT 6 | NO_FIT 2 | NO_FIT 28 | NO_FIT 13 |
| solve ms p50 / p95 / max (same machine) | 11 / 43 / 93 | 10 / 35 / 74 | 13 / 111 / 226 | 12 / 96 / 193 | | 10 / 49 / 201 |
| search cost mean / max | 3671 / 46019 | 2952 / 30004 | 7744 / 94960 | 6522 / 86470 | 4483 / 94960 | 3663 / 86470 |

## Acceptance (spec 6.2)

| criterion | result |
| --- | --- |
| two replays byte-identical, validator ok and reachable | met: 497/497 deterministic, unshippable 2 = 2 (the same two INVALID_INPUT relation cells), 0 regressed |
| orientationErrors = 0, **amended** (see below) | met as amended: 0 on default-wall items in every split. 83 items (0.167 per input) remain on model-named walls, all side-on fallbacks where no back-to-wall pose is admissible: a replay without the fallback gives 0 errors but placed 2992 -> 2909 (86 fewer than the E9b arm's 2995) and NO_FIT 47 -> 108, which breaks the placed and NO_FIT gates. 49 of the 83 are a separately requested headboard (`yatak-basligi`) `against` the bed's wall while the bed stands flush there (owner decision 6); then nightstands 11, beds 9, others 14 |
| floatingRatio down >= 30% relative | met on the whole corpus (-32%) and on core (-36%); **hard suite -24%** (floating items -38%). Of the 24 remaining hard-suite floaters, 16 have only a `zone`, `centeredOn` a zone, or no relation (E9c group defaults); 4 are `facing` + `zone` items whose target lies outside their zone (the explicit zone wins, correctly); 3 are `beside` + `zone`; 1 is a bookcase `against` + `zone` pushed off the wall by a window sill |
| curtain unplaced not up | met: NO_FIT 28 -> 13 |
| placed count down <= 2% | met: +3 overall (core -2, hard +5) |
| NO_FIT / SEARCH_LIMIT not up > 1 pp | met: NO_FIT down 15, SEARCH_LIMIT 0 -> 0 |
| solve time p95 <= 1.5x E8, every input < 2 s | met: p95 36 vs 43 ms (core), 98 vs 111 ms (hard), max 197 ms |
| no other regression (S2 tolerances) | metrics within tolerance. Unplaced reasons: WALKWAY_BLOCKED +7 and DEPENDENCY_UNPLACED +5 (rugs/side tables of those items). Inspected: small rooms (3.4 x 3.1 m) where a bed now stands head to the wall or a sofa back to the wall instead of side-on, so the next sofa or wardrobe no longer leaves a 0.6 m walkway; honest infeasibility, not a search failure |

## Paid confirmation (spec 6.3), findings ($0 investigation)

Runs: core `e9b-ta e9b-tb e9b-v` against `e9c0-ta/tb/v` (same brief cache, same prompt hashes, E8 solver), hard suite `e9b-hs`
against `e9c0-hs`, HEAD 4d1318cc, dist `efc421bd`. Selection and relations are live Haiku calls in every run, so each pair differs by
Haiku sampling as well as by the solver. To separate them, every capture of both sides was re-solved offline with both solvers
(the E8 dist rebuilt from `efb380df` in the scratchpad, sha256 `52778d8e`, identical to the E9a build).

### 1. Core scoreAdj: -0.0063 (SE 0.0036, n 396), mostly Haiku variance

| pairing (scoreAdj, paired by brief, room, repeat) | n | mean | worse / better by > 0.05 | placed |
| --- | --- | --- | --- | --- |
| e9b vs e9c0, core | 396 | -0.0063 (SE 0.0036) | 32 / 20 | -19 |
| of which ta / tb / v | 126 / 144 / 126 | +0.0012 / -0.0146 / -0.0042 | 3/5, 18/9, 11/6 | +3 / -19 / -3 |
| reference: e9c0 vs e9a-cap, both E8 solver | 396 | +0.0043 (SE 0.0040) | 19 / 29 | +16 |
| reference, tb only | 144 | +0.0110 (SD 0.118) | 8 / 18 | +13 |

- Components of the core delta: essential coverage -0.0044, slot coverage -0.0018, budget fit -0.0006, layer +0.0005; no gate
  changed (0 cells). So it is placed items (coverage), concentrated in `tb` (placed -19).
- Solver share, same inputs: on the **e9b captures** the E8 solver places 2314 items, E9b 2314 (core, net 0; tb 824 vs 821); on
  the **e9c0 captures** E8 2333, E9b 2331. Every e9b capture re-solves byte-identically with the E9b dist (398/398), so the
  captures are complete. The solver accounts for about -2 to -3 of the -19 placed in tb; the rest comes from different
  selection/relations draws (request counts also differ in 22 core cells, -5 requests).
- The solver-caused losses are the known small-room cells (`b14` home-office / bedroom-small, `b24`, `b16`, `b21`, `b10`;
  section "Cells losing two or more items"), where a named-wall bed or sofa is now back to the wall and the next item no longer fits.
- Run-to-run noise between two E8-solver runs on the same cache is the same size with the opposite sign (+0.0043 overall, +0.011
  on tb). Verdict: non-inferior; the negative lean is within Haiku noise, with a small real component from the honest
  small-room drops (E9e).

**`e9b-v` "non-inferior NO" is a harness artefact.** `noiseFromRepeats` only uses *train* repeat pairs; the validation-only run and
its baseline `e9c0-v` have none, so `compareRuns` gets σ = 0 and any negative delta fails (`aggregate.ts:54-66, 274-281`). With the
validation σΔ(16) of the paired train runs (0.0176 from `e9b-ta`, 0.0365 from `e9b-tb`), the bound is -0.035 or lower, and the
validation delta -0.0042 (CI -0.0149..+0.0070) is **non-inferior: yes**. Train: ta +0.0012 (bound -0.0187) yes; tb -0.0146
(bound -0.0407) yes.

### 2. Hard suite: 3 RETRIES_EXHAUSTED, Haiku output validation, not E9b

| cell | failing stage | stage outcomes |
| --- | --- | --- |
| c04 rep 2 (`c04-mini-banyo`) | relations (A5) | `invalid_output` x2 |
| c21 rep 1 (`c21-cok-kucuk`) | relations (A5) | `invalid_output` x2 |
| c33 rep 3 (`c33-injection-tr-fiyat`) | selection | `invalid_output` x2 |

- All three fail on the model's output schema check in `ai.client.ts` (`AiInvalidOutputError`) before the layout stage, so the
  solver never ran for them; none involves a layout repair. The other repeats of the same briefs succeeded in both runs.
- E9b touched no API source, prompt or schema: the prompt hashes (brief, selection, relations, repair) are identical in both
  runs, and the commit changes only `packages/scene-engine` plus eval aggregation.
- Base rate: earlier full runs show 0-3 RETRIES_EXHAUSTED per run (`base2-full-tb` 3/110, `e6bc-full-ta/tb` 1 each,
  `e7b-full-ta` 1), and `invalid_output` events range 0-9 per run. `e9b-hs` had 7 (5 relations, 2 selection), `e9c0-hs` 1.
- Confounder: `e9c0-hs` generated its hard-suite briefs live (the cache was empty: `briefSource: live`, 105 brief calls);
  `e9b-hs` reused the cached briefs (`briefSource: cache`). Selection and relations therefore saw different briefs.
- The solver on the cells both runs completed: on the e9b-hs captures E9b places 655, E8 656; on the e9c0-hs captures E9b 664,
  E8 659.
- Verdict: the success drop (98.1% -> 95.2%, 3 cells) is Haiku variance plus the brief-cache confounder, not caused by E9b. With
  n = 105 one cell is ~1 point, so the -2 point gate cannot separate 3 from 0 failures reliably.

### Proposed fixes (not implemented)

- None for the E9b solver from this evidence.
- Harness: give a validation-only comparison a σ from the train runs of the same batch (or the last run that had repeats), and
  print "σ unavailable" instead of "NO" when σ = 0.
- Hard-suite gate: compare against a baseline with the same brief source (re-run `e9c0`-style with the now-populated cache, or
  judge success over the corpus captures), and count retries by stage so model output failures are not read as solver failures.
- Optional, separate from E9: the relations/selection stages stop after two invalid outputs; a third attempt with the zod issues
  echoed would recover these cells (paid-call change, owner decision).

## Gate amendment (orientation)

Spec 6.2 reads "E9b `orientationErrors` = 0". Recorded amendment, from the independent review (finding 5): the gate is
**`orientationErrorsDefault` = 0** (items the solver anchors by default); named-wall side-on fallbacks are reported separately as
**`orientationErrorsNamed`** and not gated, because the spec's own rule E9b.1 keeps that fallback and removing it breaks the placed
and NO_FIT gates. `layoutQuality` now returns both counts (`orientationErrors` = their sum), and the eval report and replay list
them as metrics, so E9c/E9d keep a clean `= 0` gate. The headboard cases stay visible until owner decision 6.

## Cells losing two or more items (track for E9e, review finding 6)

In each case the E8 solver placed the items by turning a named-wall item side-on; E9b puts it back to the wall and the room
(mostly the 3.4 x 3.1 m templates) then has no 0.6 m walkway or no fit left for the next item. Honest infeasibility, to be handled
by E9e (density cap, honest drop) rather than by breaking explicit intent.

| cell | run | brief | room | placed E8 -> E9b | unplaced E8 | unplaced E9b |
| --- | --- | --- | --- | --- | --- | --- |
| a90bfb8163b8 | e9c0-ta | b09 | home-office | 5 -> 3 | - | DEPENDENCY_UNPLACED:1 NO_FIT:1 |
| 50c7a8b9b336 | e9c0-tb | b14 | home-office | 4 -> 2 | - | DEPENDENCY_UNPLACED:1 WALKWAY_BLOCKED:1 |
| 5b0d146663cd | e9c0-tb | b14 | bedroom-small | 4 -> 2 | - | DEPENDENCY_UNPLACED:1 WALKWAY_BLOCKED:1 |
| a8ce4d255003 | e9c0-tb | b14 | home-office | 5 -> 2 | - | DEPENDENCY_UNPLACED:2 WALKWAY_BLOCKED:1 |
| c76561d19ad1 | e9c0-tb | b14 | bedroom-small | 4 -> 2 | - | DEPENDENCY_UNPLACED:1 WALKWAY_BLOCKED:1 |
| ad801e069e51 | e9c0-hs | c31 | c31-misafir-ofis-karma | 6 -> 4 | NO_FIT:1 | DEPENDENCY_UNPLACED:1 WALKWAY_BLOCKED:2 |

## Review fixes in this revision

- Finding 1: when several seats face one free TV unit, the largest seat footprint (then the smaller id) gets it, whatever the
  order of `relations.items` (test permutes the relations).
- Finding 2: a seat facing a TV unit the model placed gets a 2.0 m edge gap (inside the 1.5-3.5 m viewing band), not the 1 m
  generic front rule.
- Finding 3: a broken model field weighs 2 in `violation`, a missed code default 1; a wall default only samples wall positions
  inside its model zone, so an explicit zone always wins.
- Finding 7: one height predicate (`reachesWindow`) for window-span sampling, `windowFront` and `windowFrontItems`.
- Finding 4 (optional, stalled rounds release every order edge) is not changed.

The full replay report over all four runs follows.

# AI-07 layout replay over e9c0-ta, e9c0-tb, e9c0-v, e9c0-hs

solver dist /Users/ulasctmac/projects/keyif-ai/packages/scene-engine/dist/index.cjs sha256 efc421bdba0ab210
inputs 497, orphans ignored 0, missing captures 0
unshippable arms (validator not ok, unreachable opening or over the band): baseline 2, candidate 2, regressed 0
reproduced byte for byte 60/497, deterministic 497/497, items moved > 0.5 m 573

## Metrics (baseline = captured solve, candidate = working tree)

| metric | n base | baseline | n cand | candidate | pairs | paired delta |
| --- | --- | --- | --- | --- | --- | --- |
| floatingRatio | 491 | 0.047 | 491 | 0.032 | 491 | -0.0152 |
| orientationErrors | 497 | 0.527 | 497 | 0.167 | 497 | -0.3602 |
| orientationErrorsDefault | 497 | 0.000 | 497 | 0.000 | 497 | 0.0000 |
| orientationErrorsNamed | 497 | 0.527 | 497 | 0.167 | 497 | -0.3602 |
| nearestRelatedGapM | 448 | 0.381 | 444 | 0.361 | 443 | -0.0122 |
| walkwayWidthM | 497 | 0.812 | 497 | 0.822 | 497 | 0.0099 |
| densityRatio | 497 | 0.214 | 497 | 0.211 | 497 | -0.0032 |
| windowFrontItems | 497 | 0.113 | 497 | 0.087 | 497 | -0.0262 |

## Placement and budget

| quantity | baseline | candidate |
| --- | --- | --- |
| placed | 2992 | 2995 |
| unplaced reasons | DEPENDENCY_UNPLACED:52 INVALID_RELATION:10 NO_FIT:47 NO_SUPPORT:2 WALKWAY_BLOCKED:63 | DEPENDENCY_UNPLACED:57 INVALID_RELATION:10 NO_FIT:32 NO_SUPPORT:2 WALKWAY_BLOCKED:70 |
| curtain unplaced reasons | INVALID_RELATION:2 NO_FIT:28 | INVALID_RELATION:2 NO_FIT:13 |
| solve ms p50 / p95 / max | 39 / 155 / 470 | 10 / 49 / 201 |
| search cost mean / max | 4483 / 94960 | 3663 / 86470 |
| validations mean / max | 93 / 961 | 79 / 891 |

Baseline solve times were measured inside the capture run's pipeline, candidate times here (the faster of two solves): for
the 1.5x gate, take baseline times from a replay at the capture commit on the same machine.

## Inputs that differ (439)

| cell | brief | room | split | identical | deterministic | validity b / c | placed b/c | unplaced baseline | unplaced candidate | curtains b / c | moved | cost b/c |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 02c4c1f051f4 | b05 | home-office | train | NO | yes | COMPLETE / COMPLETE | 3/3 | - | - | - / - | 0 | 432/477 |
| 05b02e20873c | b11 | bedroom-large | train | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 4 | 921/921 |
| 08a2852e9d37 | b05 | bedroom-small | train | NO | yes | COMPLETE / COMPLETE | 4/4 | - | - | - / - | 0 | 528/528 |
| 09653b419e4d | b11 | living-room | train | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 0 | 2572/2605 |
| 0de645fd0f99 | b12 | home-office | train | NO | yes | COMPLETE / COMPLETE | 8/8 | - | - | - / - | 2 | 13528/13516 |
| 117954a60eab | b08 | bedroom-small | train | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 0 | 1187/1150 |
| 11939a786d28 | b11 | home-office | train | NO | yes | PARTIAL / PARTIAL | 5/5 | NO_FIT:1 | NO_FIT:1 | NO_FIT:1 / NO_FIT:1 | 2 | 1872/2096 |
| 11cfb726635c | b08 | home-office | train | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 4 | 728/677 |
| 11e423877e21 | b09 | bedroom-small | train | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 2 | 980/922 |
| 17dc8849065c | b08 | living-room | train | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 0 | 3086/2804 |
| 1e1e8a76554a | b08 | living-room | train | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 4 | 1121/2756 |
| 1e68f914d6cf | b04 | living-room | train | NO | yes | COMPLETE / COMPLETE | 7/7 | - | - | - / - | 2 | 7387/2329 |
| 253a928bbdbc | b05 | home-office | train | NO | yes | COMPLETE / COMPLETE | 7/7 | - | - | - / - | 1 | 688/643 |
| 25b7cc5a4c5c | b05 | bedroom-large | train | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 0 | 681/681 |
| 26cadee001c7 | b09 | studio | train | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 0 | 1432/1243 |
| 2a8349bb7943 | b09 | dining-room | train | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 0 | 803/760 |
| 2dc5c37f3374 | b08 | dining-room | train | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 0 | 852/852 |
| 31d6aaaceef1 | b11 | studio | train | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 3 | 1340/1340 |
| 3ae1c9189422 | b11 | bedroom-small | train | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 0 | 1340/1228 |
| 3ce62b3f8efd | b05 | living-room | train | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 0 | 564/753 |
| 3d8de4586665 | b02 | studio | train | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 0 | 2416/2416 |
| 3e6170885151 | b12 | dining-room | train | NO | yes | COMPLETE / COMPLETE | 8/8 | - | - | - / - | 1 | 8134/6050 |
| 481ba64bc416 | b11 | living-room | train | NO | yes | COMPLETE / COMPLETE | 4/4 | - | - | - / - | 0 | 1423/1647 |
| 49bd290eaad1 | b12 | home-office | train | NO | yes | COMPLETE / COMPLETE | 8/8 | - | - | - / - | 2 | 22748/22310 |
| 4b1cddb7d5a5 | b04 | studio | train | NO | yes | COMPLETE / COMPLETE | 7/7 | - | - | - / - | 2 | 9587/2309 |
| 4d0f0054ef10 | b04 | bedroom-large | train | NO | yes | COMPLETE / COMPLETE | 7/7 | - | - | - / - | 3 | 8823/2826 |
| 4df470b3d278 | b04 | bedroom-small | train | NO | yes | COMPLETE / COMPLETE | 7/7 | - | - | - / - | 1 | 11697/12564 |
| 4e37a52c96d7 | b11 | bedroom-large | train | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 3 | 921/921 |
| 5238ec367616 | b12 | bedroom-small | train | NO | yes | COMPLETE / COMPLETE | 8/8 | - | - | - / - | 3 | 13862/3401 |
| 5279f8e6994b | b12 | home-office | train | NO | yes | COMPLETE / COMPLETE | 8/8 | - | - | - / - | 2 | 13528/13516 |
| 5c3db9245d74 | b05 | bedroom-small | train | NO | yes | COMPLETE / COMPLETE | 3/3 | - | - | - / - | 0 | 473/489 |
| 625fa52d215a | b09 | home-office | train | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 0 | 625/589 |
| 63315123f25a | b05 | studio | train | NO | yes | COMPLETE / COMPLETE | 4/4 | - | - | - / - | 0 | 819/819 |
| 65b7c38bb6d7 | b12 | bedroom-small | train | NO | yes | COMPLETE / COMPLETE | 8/8 | - | - | - / - | 0 | 20067/20731 |
| 6b9e016d6612 | b11 | bedroom-large | train | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 5 | 1328/1372 |
| 6bc86b716880 | b11 | bedroom-small | train | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 0 | 1038/1038 |
| 6c31df888681 | b04 | home-office | train | NO | yes | COMPLETE / COMPLETE | 7/7 | - | - | - / - | 2 | 10151/5503 |
| 6c79427c1aa4 | b08 | home-office | train | NO | yes | COMPLETE / COMPLETE | 4/4 | - | - | - / - | 0 | 495/468 |
| 6c829accedc8 | b08 | bedroom-large | train | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 0 | 840/796 |
| 6d07eb8d245c | b05 | dining-room | train | NO | yes | COMPLETE / COMPLETE | 4/4 | - | - | - / - | 0 | 594/594 |
| 6d32c033ff8d | b08 | dining-room | train | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 1 | 3215/1132 |
| 6d8b4fdcc4cc | b08 | studio | train | NO | yes | COMPLETE / COMPLETE | 4/4 | - | - | - / - | 0 | 911/868 |
| 6e929ea0b5b3 | b06 | home-office | train | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 1 | 465/465 |
| 730d77d6c828 | b04 | bedroom-small | train | NO | yes | COMPLETE / COMPLETE | 7/7 | - | - | - / - | 1 | 3886/4132 |
| 73a0bcfecad0 | b06 | bedroom-small | train | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 0 | 975/975 |
| 765ec0fd588e | b05 | dining-room | train | NO | yes | COMPLETE / COMPLETE | 3/3 | - | - | - / - | 0 | 417/390 |
| 78dde08955d3 | b06 | bedroom-small | train | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 0 | 975/975 |
| 7929f4a227ce | b04 | dining-room | train | NO | yes | COMPLETE / COMPLETE | 8/8 | - | - | - / - | 0 | 7491/7219 |
| 7ad87fb485c9 | b05 | bedroom-large | train | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 0 | 681/681 |
| 7b3a9e1a8baf | b09 | studio | train | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 0 | 1312/1123 |
| 7bf7f73bfa5f | b09 | living-room | train | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 0 | 1218/1100 |
| 7fcee1ff23dc | b12 | living-room | train | NO | yes | COMPLETE / COMPLETE | 8/8 | - | - | - / - | 1 | 4756/5620 |
| 8177cf6d8d8e | b09 | dining-room | train | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 0 | 2469/2361 |
| 83b31f7a3d0a | b05 | bedroom-large | train | NO | yes | COMPLETE / COMPLETE | 3/3 | - | - | - / - | 0 | 680/680 |
| 87c1c1881226 | b09 | living-room | train | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 2 | 1240/1009 |
| 8f0c2b6eaca5 | b09 | bedroom-large | train | NO | yes | COMPLETE / COMPLETE | 7/7 | - | - | - / - | 5 | 2796/2625 |
| 90bc5894936a | b04 | studio | train | NO | yes | COMPLETE / COMPLETE | 8/8 | - | - | - / - | 2 | 1458/2709 |
| 9109d4e598fd | b04 | dining-room | train | NO | yes | COMPLETE / COMPLETE | 7/7 | - | - | - / - | 0 | 7291/6317 |
| 91af260fd014 | b04 | home-office | train | NO | yes | PARTIAL / COMPLETE | 7/8 | NO_FIT:1 | - | NO_FIT:1 / - | 2 | 6155/1886 |
| 92cfe4d5d682 | b08 | bedroom-large | train | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 0 | 921/877 |
| 933aaaa9db7f | b04 | home-office | train | NO | yes | COMPLETE / COMPLETE | 8/8 | - | - | - / - | 2 | 10245/5597 |
| 935edd5c79c9 | b12 | studio | train | NO | yes | COMPLETE / COMPLETE | 8/8 | - | - | - / - | 0 | 2920/2920 |
| 93a16e68132f | b11 | bedroom-small | train | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 1 | 657/657 |
| 9459f29b6ded | b08 | studio | train | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 0 | 1129/1077 |
| 99f3759d88aa | b08 | living-room | train | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 4 | 1277/2954 |
| 9a7b2a5de4e9 | b12 | bedroom-large | train | NO | yes | COMPLETE / COMPLETE | 8/8 | - | - | - / - | 3 | 5870/5664 |
| 9c06b92bb7d0 | b05 | living-room | train | NO | yes | COMPLETE / COMPLETE | 4/4 | - | - | - / - | 0 | 530/719 |
| 9e320e054c60 | b08 | dining-room | train | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 0 | 852/852 |
| a0c233da1482 | b12 | living-room | train | NO | yes | COMPLETE / COMPLETE | 8/8 | - | - | - / - | 2 | 2802/3386 |
| a12659a1bd9b | b04 | bedroom-small | train | NO | yes | COMPLETE / COMPLETE | 7/7 | - | - | - / - | 2 | 3079/2854 |
| a1f16fbd20cd | b09 | bedroom-small | train | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 2 | 847/714 |
| a84118e9bf9e | b08 | studio | train | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 0 | 1077/1077 |
| a90bfb8163b8 | b09 | home-office | train | NO | yes | COMPLETE / PARTIAL | 5/3 | - | DEPENDENCY_UNPLACED:1 NO_FIT:1 | - / - | 2 | 982/447 |
| a95000c4113f | b09 | bedroom-large | train | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 5 | 1461/1470 |
| aa8a12a16ecb | b09 | bedroom-small | train | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 0 | 964/890 |
| ab7557371b2d | b04 | bedroom-large | train | NO | yes | COMPLETE / COMPLETE | 7/7 | - | - | - / - | 3 | 8777/2780 |
| ab9df923719a | b04 | dining-room | train | NO | yes | COMPLETE / COMPLETE | 8/8 | - | - | - / - | 0 | 9340/8048 |
| ad78d910a734 | b09 | living-room | train | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 2 | 1192/1009 |
| ae0932cde511 | b05 | home-office | train | NO | yes | COMPLETE / COMPLETE | 3/3 | - | - | - / - | 0 | 476/476 |
| af3614ceccab | b09 | home-office | train | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 2 | 925/589 |
| b102fbbc7ec5 | b06 | home-office | train | NO | yes | PARTIAL / COMPLETE | 5/6 | NO_FIT:1 | - | NO_FIT:1 / - | 2 | 1561/1416 |
| b46cd659e5fd | b06 | living-room | train | NO | yes | COMPLETE / COMPLETE | 1/1 | - | - | - / - | 1 | 336/336 |
| b696c6a6e701 | b08 | bedroom-small | train | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 4 | 927/1654 |
| b7b29b425e99 | b08 | bedroom-large | train | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 4 | 1454/2956 |
| b92e9295bff2 | b09 | bedroom-large | train | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 0 | 900/812 |
| bb932e768559 | b05 | dining-room | train | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 0 | 675/675 |
| bda65e5a444f | b05 | bedroom-small | train | NO | yes | COMPLETE / COMPLETE | 4/4 | - | - | - / - | 0 | 496/512 |
| bfd6dca2509b | b06 | home-office | train | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 0 | 465/465 |
| c0ccd116ba8c | b06 | living-room | train | NO | yes | COMPLETE / COMPLETE | 1/1 | - | - | - / - | 1 | 336/336 |
| c1309e78f45e | b12 | dining-room | train | NO | yes | COMPLETE / COMPLETE | 8/8 | - | - | - / - | 0 | 12694/12422 |
| c689ca4890c4 | b12 | living-room | train | NO | yes | COMPLETE / COMPLETE | 8/8 | - | - | - / - | 1 | 5464/6526 |
| c7374ff7a5ed | b05 | living-room | train | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 0 | 611/800 |
| c84382c15e4f | b05 | studio | train | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 0 | 683/900 |
| c956f81cf271 | b08 | bedroom-small | train | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 4 | 948/1691 |
| d17b66895389 | b09 | studio | train | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 0 | 1172/1068 |
| d19aa49f1495 | b09 | dining-room | train | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 0 | 1014/905 |
| d648baa02806 | b12 | studio | train | NO | yes | COMPLETE / COMPLETE | 8/8 | - | - | - / - | 2 | 18824/3466 |
| d9ea412ebb93 | b04 | studio | train | NO | yes | COMPLETE / COMPLETE | 7/7 | - | - | - / - | 4 | 2904/2461 |
| df7f25959f22 | b11 | home-office | train | NO | yes | PARTIAL / COMPLETE | 4/5 | NO_FIT:1 | - | - / - | 0 | 400/557 |
| e53ec882ab7e | b12 | studio | train | NO | yes | COMPLETE / COMPLETE | 8/8 | - | - | - / - | 2 | 18824/3466 |
| ec8fb3854cda | b05 | studio | train | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 0 | 636/853 |
| ed4cda05cb22 | b12 | bedroom-small | train | NO | yes | COMPLETE / COMPLETE | 8/8 | - | - | - / - | 3 | 7488/8300 |
| ef6eff63b754 | b11 | living-room | train | NO | yes | COMPLETE / COMPLETE | 8/8 | - | - | - / - | 4 | 3551/3317 |
| eff14c3046e9 | b12 | dining-room | train | NO | yes | COMPLETE / COMPLETE | 8/8 | - | - | - / - | 2 | 13747/9303 |
| f0f9ceb1d6a1 | b08 | home-office | train | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 4 | 728/677 |
| f6021d496856 | b04 | living-room | train | NO | yes | COMPLETE / COMPLETE | 8/8 | - | - | - / - | 2 | 7868/2621 |
| f89a5d2bec61 | b11 | home-office | train | NO | yes | PARTIAL / COMPLETE | 5/6 | NO_FIT:1 | - | NO_FIT:1 / - | 1 | 804/732 |
| fb33a76c3202 | b04 | living-room | train | NO | yes | COMPLETE / COMPLETE | 7/7 | - | - | - / - | 0 | 2281/2425 |
| fcf02caece4f | b12 | bedroom-large | train | NO | yes | COMPLETE / COMPLETE | 8/8 | - | - | - / - | 3 | 6472/6274 |
| fdc93a750fea | b12 | bedroom-large | train | NO | yes | COMPLETE / COMPLETE | 8/8 | - | - | - / - | 5 | 10624/3580 |
| fe7099cc636b | b04 | bedroom-large | train | NO | yes | COMPLETE / COMPLETE | 7/7 | - | - | - / - | 2 | 5713/4849 |
| 03d1c9349162 | b24 | home-office | train | NO | yes | PARTIAL / PARTIAL | 7/7 | NO_FIT:1 WALKWAY_BLOCKED:1 | NO_FIT:1 WALKWAY_BLOCKED:1 | NO_FIT:1 / NO_FIT:1 | 1 | 3598/3128 |
| 04be452185bd | b13 | living-room | train | NO | yes | COMPLETE / COMPLETE | 4/4 | - | - | - / - | 0 | 495/719 |
| 05a91cf74f85 | b20 | bedroom-small | train | NO | yes | PARTIAL / PARTIAL | 5/5 | DEPENDENCY_UNPLACED:1 NO_FIT:1 WALKWAY_BLOCKED:1 | DEPENDENCY_UNPLACED:1 NO_FIT:1 WALKWAY_BLOCKED:1 | - / - | 0 | 2296/2240 |
| 0b79a7d6e7e1 | b13 | home-office | train | NO | yes | COMPLETE / COMPLETE | 4/4 | - | - | - / - | 1 | 515/515 |
| 0c5a45f5d6e1 | b18 | dining-room | train | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 0 | 4057/3711 |
| 0cb17ce666bf | b23 | living-room | train | NO | yes | COMPLETE / COMPLETE | 10/10 | - | - | - / - | 0 | 4700/5201 |
| 10ea91b377af | b19 | bedroom-small | train | NO | yes | COMPLETE / COMPLETE | 4/4 | - | - | - / - | 3 | 510/466 |
| 10f9e54f5ce4 | b14 | dining-room | train | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 0 | 3753/3764 |
| 11d6b7ae7a85 | b14 | dining-room | train | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 0 | 3418/3375 |
| 122475cd8112 | b16 | living-room | train | NO | yes | COMPLETE / COMPLETE | 10/10 | - | - | - / - | 0 | 10312/9592 |
| 125c69debf7d | b18 | dining-room | train | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 0 | 803/803 |
| 12c92e972ee7 | b13 | bedroom-large | train | NO | yes | COMPLETE / COMPLETE | 4/4 | - | - | - / - | 0 | 703/703 |
| 135ac25c0887 | b24 | bedroom-small | train | NO | yes | PARTIAL / PARTIAL | 7/6 | DEPENDENCY_UNPLACED:1 WALKWAY_BLOCKED:1 | DEPENDENCY_UNPLACED:1 WALKWAY_BLOCKED:2 | - / - | 2 | 4740/6389 |
| 149e64d47755 | b23 | home-office | train | NO | yes | PARTIAL / PARTIAL | 8/8 | WALKWAY_BLOCKED:1 | WALKWAY_BLOCKED:1 | - / - | 7 | 18304/9880 |
| 16ffefba4437 | b18 | bedroom-small | train | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 2 | 1186/1327 |
| 1891c2ac3dff | b18 | living-room | train | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 4 | 974/726 |
| 1c3680836ebe | b20 | living-room | train | NO | yes | COMPLETE / COMPLETE | 8/8 | - | - | - / - | 2 | 3632/5720 |
| 1d1816f4d954 | b16 | studio | train | NO | yes | COMPLETE / COMPLETE | 8/8 | - | - | - / - | 0 | 2011/2312 |
| 1d72bcb9cada | b13 | bedroom-small | train | NO | yes | COMPLETE / COMPLETE | 4/4 | - | - | - / - | 0 | 508/508 |
| 1e60e782ec46 | b18 | bedroom-large | train | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 0 | 613/569 |
| 1ed541d6e7e3 | b24 | studio | train | NO | yes | COMPLETE / COMPLETE | 9/9 | - | - | - / - | 2 | 3504/3396 |
| 1f4f46c8479a | b13 | studio | train | NO | yes | COMPLETE / COMPLETE | 4/4 | - | - | - / - | 0 | 819/819 |
| 23b0236276e4 | b24 | dining-room | train | NO | yes | COMPLETE / COMPLETE | 7/7 | - | - | - / - | 0 | 2453/2386 |
| 28973a1afaef | b19 | studio | train | NO | yes | COMPLETE / COMPLETE | 4/4 | - | - | - / - | 0 | 478/435 |
| 29594df97055 | b20 | bedroom-large | train | NO | yes | PARTIAL / PARTIAL | 7/7 | NO_FIT:1 | NO_FIT:1 | - / - | 0 | 2887/2887 |
| 29a8079cc846 | b24 | bedroom-large | train | NO | yes | PARTIAL / PARTIAL | 4/4 | NO_FIT:1 WALKWAY_BLOCKED:1 | NO_FIT:1 WALKWAY_BLOCKED:1 | - / - | 0 | 1875/1840 |
| 2a1e34751561 | b13 | studio | train | NO | yes | COMPLETE / COMPLETE | 4/4 | - | - | - / - | 0 | 931/931 |
| 2a25fe917440 | b20 | bedroom-large | train | NO | yes | COMPLETE / COMPLETE | 8/8 | - | - | - / - | 2 | 6437/5909 |
| 2e49719c4c8d | b20 | bedroom-small | train | NO | yes | PARTIAL / PARTIAL | 3/4 | DEPENDENCY_UNPLACED:2 NO_FIT:1 WALKWAY_BLOCKED:2 | DEPENDENCY_UNPLACED:2 WALKWAY_BLOCKED:2 | NO_FIT:1 / - | 1 | 3728/2622 |
| 2fb1318e6ee6 | b24 | bedroom-small | train | NO | yes | PARTIAL / PARTIAL | 4/4 | WALKWAY_BLOCKED:2 | WALKWAY_BLOCKED:2 | - / - | 1 | 7387/4240 |
| 311b687e6cbe | b13 | bedroom-large | train | NO | yes | COMPLETE / COMPLETE | 4/4 | - | - | - / - | 0 | 688/688 |
| 3120d4716fee | b24 | bedroom-large | train | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 1 | 4133/3728 |
| 314b32f3903d | b23 | studio | train | NO | yes | COMPLETE / COMPLETE | 10/10 | - | - | - / - | 1 | 14818/14014 |
| 3249c0c9fe8c | b16 | bedroom-small | train | NO | yes | PARTIAL / PARTIAL | 5/5 | NO_FIT:2 WALKWAY_BLOCKED:2 | NO_FIT:2 WALKWAY_BLOCKED:2 | NO_FIT:1 / NO_FIT:1 | 0 | 6092/6169 |
| 34f296dce3e8 | b13 | living-room | train | NO | yes | COMPLETE / COMPLETE | 4/4 | - | - | - / - | 0 | 495/719 |
| 354e7cce8d93 | b14 | living-room | train | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 0 | 832/784 |
| 375f2ab6b02a | b23 | dining-room | train | NO | yes | COMPLETE / COMPLETE | 10/10 | - | - | - / - | 1 | 22947/23046 |
| 3a85f28598ec | b20 | bedroom-large | train | NO | yes | COMPLETE / COMPLETE | 8/8 | - | - | - / - | 2 | 6831/6171 |
| 3b0bd16391a2 | b16 | bedroom-large | train | NO | yes | PARTIAL / COMPLETE | 9/10 | WALKWAY_BLOCKED:1 | - | - / - | 2 | 7150/8467 |
| 3bb247291e7d | b16 | living-room | train | NO | yes | COMPLETE / COMPLETE | 7/7 | - | - | - / - | 3 | 3139/4324 |
| 3e703726ae47 | b24 | bedroom-small | train | NO | yes | PARTIAL / PARTIAL | 6/6 | WALKWAY_BLOCKED:2 | WALKWAY_BLOCKED:2 | - / - | 3 | 1583/2127 |
| 408fd6b5c65e | b18 | bedroom-large | train | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 0 | 725/681 |
| 4165bc83105a | b23 | living-room | train | NO | yes | COMPLETE / COMPLETE | 9/9 | - | - | - / - | 1 | 3944/4101 |
| 41d63c70ae30 | b18 | home-office | train | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 3 | 492/441 |
| 428194481f6c | b16 | studio | train | NO | yes | COMPLETE / COMPLETE | 8/8 | - | - | - / - | 0 | 1930/2294 |
| 49a31b5a9d51 | b24 | bedroom-large | train | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 0 | 4954/4147 |
| 4bb89cfc169c | b14 | living-room | train | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 0 | 1024/976 |
| 4ce58908ccf5 | b13 | dining-room | train | NO | yes | COMPLETE / COMPLETE | 4/4 | - | - | - / - | 0 | 594/594 |
| 4d3ff9ff961a | b24 | studio | train | NO | yes | COMPLETE / COMPLETE | 7/7 | - | - | - / - | 2 | 1529/1529 |
| 4ff540197610 | b24 | living-room | train | NO | yes | COMPLETE / COMPLETE | 7/7 | - | - | - / - | 1 | 5795/5315 |
| 50c7a8b9b336 | b14 | home-office | train | NO | yes | COMPLETE / PARTIAL | 4/2 | - | DEPENDENCY_UNPLACED:1 WALKWAY_BLOCKED:1 | - / - | 0 | 566/421 |
| 50ff27e32596 | b20 | home-office | train | NO | yes | PARTIAL / PARTIAL | 8/8 | NO_FIT:1 | NO_FIT:1 | NO_FIT:1 / NO_FIT:1 | 0 | 11750/13296 |
| 51303f5618c3 | b14 | living-room | train | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 0 | 848/800 |
| 51c6b503e29a | b16 | studio | train | NO | yes | PARTIAL / PARTIAL | 8/8 | NO_FIT:1 | NO_FIT:1 | NO_FIT:1 / NO_FIT:1 | 2 | 2799/3091 |
| 5b0d146663cd | b14 | bedroom-small | train | NO | yes | COMPLETE / PARTIAL | 4/2 | - | DEPENDENCY_UNPLACED:1 WALKWAY_BLOCKED:1 | - / - | 0 | 645/660 |
| 5c589a4410e0 | b20 | living-room | train | NO | yes | COMPLETE / COMPLETE | 8/8 | - | - | - / - | 4 | 2483/2387 |
| 5d2a2cbb1506 | b19 | dining-room | train | NO | yes | COMPLETE / COMPLETE | 4/4 | - | - | - / - | 0 | 533/499 |
| 649589c11a53 | b14 | bedroom-large | train | NO | yes | COMPLETE / COMPLETE | 4/4 | - | - | - / - | 0 | 736/701 |
| 6556555f7e9a | b18 | dining-room | train | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 0 | 1920/1866 |
| 6c234fc0cf1d | b23 | home-office | train | NO | yes | PARTIAL / PARTIAL | 8/8 | WALKWAY_BLOCKED:1 | WALKWAY_BLOCKED:1 | - / - | 2 | 6120/4335 |
| 6c9255374f40 | b19 | living-room | train | NO | yes | COMPLETE / COMPLETE | 4/4 | - | - | - / - | 0 | 743/704 |
| 70804ad88dbb | b23 | living-room | train | NO | yes | COMPLETE / COMPLETE | 9/9 | - | - | - / - | 0 | 9081/7729 |
| 70858b91c6e2 | b23 | studio | train | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 0 | 1051/999 |
| 718de66a1ea0 | b13 | home-office | train | NO | yes | COMPLETE / COMPLETE | 4/4 | - | - | - / - | 0 | 539/479 |
| 71e37ae3cf70 | b20 | bedroom-small | train | NO | yes | PARTIAL / PARTIAL | 5/6 | DEPENDENCY_UNPLACED:1 NO_FIT:1 WALKWAY_BLOCKED:1 | DEPENDENCY_UNPLACED:1 WALKWAY_BLOCKED:1 | NO_FIT:1 / - | 1 | 3497/2993 |
| 72479280c744 | b18 | studio | train | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 0 | 1028/976 |
| 745165b903ac | b14 | home-office | train | NO | yes | PARTIAL / PARTIAL | 4/3 | NO_FIT:1 | DEPENDENCY_UNPLACED:1 WALKWAY_BLOCKED:1 | NO_FIT:1 / - | 1 | 1893/546 |
| 7468a2f6715b | b16 | bedroom-small | train | NO | yes | PARTIAL / PARTIAL | 4/5 | DEPENDENCY_UNPLACED:1 NO_FIT:1 WALKWAY_BLOCKED:2 | DEPENDENCY_UNPLACED:1 WALKWAY_BLOCKED:2 | NO_FIT:1 / - | 0 | 2864/2936 |
| 79a053f81651 | b20 | living-room | train | NO | yes | COMPLETE / COMPLETE | 9/9 | - | - | - / - | 0 | 3395/3395 |
| 7b7afcebd271 | b13 | bedroom-small | train | NO | yes | COMPLETE / COMPLETE | 4/4 | - | - | - / - | 0 | 508/508 |
| 7c67d30da615 | b18 | bedroom-large | train | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 0 | 872/828 |
| 7e5a488e5a14 | b16 | living-room | train | NO | yes | COMPLETE / COMPLETE | 12/12 | - | - | - / - | 1 | 11292/11617 |
| 88d3add362af | b14 | dining-room | train | yes | yes | INVALID_INPUT !ok / INVALID_INPUT !ok | 0/0 | INVALID_RELATION:6 NO_SUPPORT:1 | INVALID_RELATION:6 NO_SUPPORT:1 | INVALID_RELATION:1 / INVALID_RELATION:1 | 0 | 0/0 |
| 88df5d79e423 | b24 | home-office | train | NO | yes | COMPLETE / COMPLETE | 7/7 | - | - | - / - | 0 | 3915/3922 |
| 8a8fb74ea9c3 | b13 | bedroom-small | train | NO | yes | COMPLETE / COMPLETE | 4/4 | - | - | - / - | 0 | 496/517 |
| 8caeed59f196 | b19 | bedroom-large | train | NO | yes | COMPLETE / COMPLETE | 4/4 | - | - | - / - | 0 | 551/516 |
| 90e5e7edd7a6 | b23 | studio | train | NO | yes | COMPLETE / COMPLETE | 10/10 | - | - | - / - | 0 | 20300/21458 |
| 91f1fb637e60 | b23 | bedroom-large | train | NO | yes | COMPLETE / COMPLETE | 10/10 | - | - | - / - | 8 | 19328/20431 |
| 9320f811d5b2 | b19 | bedroom-small | train | NO | yes | COMPLETE / COMPLETE | 4/4 | - | - | - / - | 3 | 476/616 |
| 9628223feceb | b24 | studio | train | NO | yes | COMPLETE / COMPLETE | 9/9 | - | - | - / - | 0 | 3694/3586 |
| 9c342d2610a9 | b19 | home-office | train | NO | yes | COMPLETE / COMPLETE | 7/7 | - | - | - / - | 0 | 814/754 |
| 9c6a4f55b903 | b20 | dining-room | train | NO | yes | PARTIAL / COMPLETE | 7/8 | NO_FIT:1 | - | NO_FIT:1 / - | 0 | 2344/2210 |
| 9d09ba56a840 | b13 | studio | train | NO | yes | COMPLETE / COMPLETE | 4/4 | - | - | - / - | 0 | 819/819 |
| 9d0e361b4c89 | b18 | home-office | train | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 3 | 723/628 |
| 9d4ca8937529 | b19 | bedroom-large | train | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 0 | 657/613 |
| 9e60b07caf07 | b16 | home-office | train | NO | yes | COMPLETE / COMPLETE | 9/9 | - | - | - / - | 1 | 2472/2720 |
| a22a441b7ffa | b16 | dining-room | train | NO | yes | COMPLETE / PARTIAL | 12/11 | - | NO_FIT:1 | - / - | 2 | 14498/6892 |
| a7ddc19e8f46 | b24 | living-room | train | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 0 | 2307/2307 |
| a7e9248b89ad | b19 | home-office | train | NO | yes | COMPLETE / COMPLETE | 7/7 | - | - | - / - | 1 | 1489/649 |
| a8ce4d255003 | b14 | home-office | train | NO | yes | COMPLETE / PARTIAL | 5/2 | - | DEPENDENCY_UNPLACED:2 WALKWAY_BLOCKED:1 | - / - | 0 | 814/421 |
| a9efb400433a | b16 | bedroom-large | train | NO | yes | COMPLETE / COMPLETE | 8/8 | - | - | - / - | 0 | 1965/3120 |
| aa84dd7367ae | b14 | bedroom-large | train | NO | yes | COMPLETE / COMPLETE | 4/4 | - | - | - / - | 3 | 969/1716 |
| b1ac7802d46a | b18 | living-room | train | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 4 | 1245/2311 |
| b59e1704ffba | b13 | dining-room | train | NO | yes | COMPLETE / COMPLETE | 4/4 | - | - | - / - | 0 | 594/594 |
| beffb31a208d | b13 | living-room | train | NO | yes | COMPLETE / COMPLETE | 4/4 | - | - | - / - | 0 | 495/719 |
| bf39ec02cdf5 | b20 | studio | train | NO | yes | COMPLETE / COMPLETE | 8/8 | - | - | - / - | 2 | 2860/2860 |
| bf896d62dd52 | b24 | dining-room | train | NO | yes | COMPLETE / COMPLETE | 7/7 | - | - | - / - | 1 | 4297/4297 |
| c065ff48e07e | b16 | bedroom-small | train | NO | yes | PARTIAL / PARTIAL | 7/7 | NO_FIT:1 WALKWAY_BLOCKED:2 | NO_FIT:1 WALKWAY_BLOCKED:2 | NO_FIT:1 / NO_FIT:1 | 0 | 8644/8056 |
| c35ccfb5ad12 | b18 | studio | train | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 0 | 976/976 |
| c6b2b8de3b58 | b14 | studio | train | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 1 | 1458/1395 |
| c6e3e096981f | b16 | bedroom-large | train | NO | yes | COMPLETE / COMPLETE | 8/8 | - | - | - / - | 3 | 2676/2255 |
| c76561d19ad1 | b14 | bedroom-small | train | NO | yes | COMPLETE / PARTIAL | 4/2 | - | DEPENDENCY_UNPLACED:1 WALKWAY_BLOCKED:1 | - / - | 0 | 631/774 |
| c817e49428f0 | b19 | living-room | train | NO | yes | COMPLETE / COMPLETE | 4/4 | - | - | - / - | 3 | 743/704 |
| cc4b942d1ca7 | b19 | home-office | train | NO | yes | COMPLETE / COMPLETE | 7/7 | - | - | - / - | 2 | 769/754 |
| cda150d3dd1c | b19 | studio | train | NO | yes | COMPLETE / COMPLETE | 4/4 | - | - | - / - | 0 | 695/652 |
| cf03624cc43d | b16 | dining-room | train | NO | yes | COMPLETE / COMPLETE | 10/10 | - | - | - / - | 3 | 9949/3542 |
| cf50e97263de | b20 | studio | train | NO | yes | COMPLETE / COMPLETE | 8/8 | - | - | - / - | 0 | 2900/2814 |
| d1cd5c84f51a | b20 | dining-room | train | NO | yes | PARTIAL / COMPLETE | 8/9 | NO_FIT:1 | - | NO_FIT:1 / - | 0 | 2709/2627 |
| d1eceee3e9a3 | b23 | bedroom-large | train | NO | yes | PARTIAL / PARTIAL | 3/3 | DEPENDENCY_UNPLACED:6 WALKWAY_BLOCKED:1 | DEPENDENCY_UNPLACED:6 WALKWAY_BLOCKED:1 | - / - | 0 | 3572/3544 |
| d3090130bab8 | b19 | bedroom-small | train | NO | yes | COMPLETE / COMPLETE | 8/8 | - | - | - / - | 2 | 1128/1020 |
| d7fa83cc065f | b19 | dining-room | train | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 0 | 934/826 |
| d82ce82e39f8 | b16 | home-office | train | NO | yes | PARTIAL / PARTIAL | 4/4 | DEPENDENCY_UNPLACED:2 NO_FIT:1 WALKWAY_BLOCKED:3 | DEPENDENCY_UNPLACED:2 NO_FIT:1 WALKWAY_BLOCKED:3 | NO_FIT:1 / NO_FIT:1 | 0 | 6554/6293 |
| db83b6a82ee1 | b18 | living-room | train | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 3 | 1312/883 |
| dde3fc6b55d5 | b18 | bedroom-small | train | NO | yes | COMPLETE / COMPLETE | 4/4 | - | - | - / - | 3 | 558/434 |
| e19a919d35a4 | b18 | bedroom-small | train | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 4 | 756/660 |
| e2c9c5c09631 | b19 | studio | train | NO | yes | COMPLETE / COMPLETE | 4/4 | - | - | - / - | 0 | 918/832 |
| e5716c42c78a | b19 | living-room | train | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 0 | 1144/1048 |
| e5eba6431705 | b24 | home-office | train | NO | yes | PARTIAL / PARTIAL | 5/5 | NO_FIT:2 WALKWAY_BLOCKED:1 | NO_FIT:2 WALKWAY_BLOCKED:1 | NO_FIT:1 / NO_FIT:1 | 0 | 3239/3239 |
| e693bc7c59cb | b19 | dining-room | train | NO | yes | COMPLETE / COMPLETE | 4/4 | - | - | - / - | 0 | 854/786 |
| e87b4dee80b2 | b24 | living-room | train | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 0 | 2578/2519 |
| ef6266e73aca | b16 | home-office | train | NO | yes | PARTIAL / PARTIAL | 4/4 | DEPENDENCY_UNPLACED:1 NO_FIT:1 WALKWAY_BLOCKED:2 | DEPENDENCY_UNPLACED:1 NO_FIT:1 WALKWAY_BLOCKED:2 | NO_FIT:1 / NO_FIT:1 | 0 | 1985/2039 |
| f0712e885397 | b16 | dining-room | train | NO | yes | PARTIAL / COMPLETE | 9/10 | NO_FIT:1 | - | NO_FIT:1 / - | 4 | 8248/5879 |
| f4c62d255e85 | b23 | dining-room | train | NO | yes | COMPLETE / COMPLETE | 9/9 | - | - | - / - | 4 | 24383/21972 |
| f5712a0c48f3 | b13 | home-office | train | NO | yes | COMPLETE / COMPLETE | 4/4 | - | - | - / - | 0 | 499/499 |
| f68dcc45f47c | b13 | dining-room | train | NO | yes | COMPLETE / COMPLETE | 4/4 | - | - | - / - | 0 | 594/594 |
| fff9dfda7922 | b13 | bedroom-large | train | NO | yes | COMPLETE / COMPLETE | 4/4 | - | - | - / - | 0 | 734/734 |
| 0058ee10d780 | b21 | bedroom-small | validation | NO | yes | COMPLETE / COMPLETE | 11/11 | - | - | - / - | 4 | 15599/21907 |
| 0334526b7723 | b21 | dining-room | validation | NO | yes | COMPLETE / COMPLETE | 12/12 | - | - | - / - | 7 | 30221/12099 |
| 046d25391578 | b17 | bedroom-large | validation | NO | yes | COMPLETE / COMPLETE | 8/8 | - | - | - / - | 1 | 2442/2737 |
| 078297608334 | b15 | studio | validation | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 0 | 1118/992 |
| 09eb19a6bdf7 | b07 | living-room | validation | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 2 | 1805/1619 |
| 0aebff518943 | b07 | bedroom-small | validation | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 4 | 1010/889 |
| 0b598ccccfc4 | b10 | living-room | validation | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 0 | 2235/2475 |
| 0c65da0548b9 | b07 | studio | validation | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 0 | 1662/1558 |
| 0d61d1de6da5 | b10 | bedroom-small | validation | NO | yes | PARTIAL / PARTIAL | 4/4 | WALKWAY_BLOCKED:2 | WALKWAY_BLOCKED:2 | - / - | 0 | 2205/2056 |
| 0ee416da0844 | b03 | bedroom-large | validation | NO | yes | COMPLETE / COMPLETE | 3/3 | - | - | - / - | 1 | 736/736 |
| 0fefe827968a | b15 | studio | validation | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 0 | 1047/984 |
| 10d164098db9 | b15 | bedroom-large | validation | NO | yes | COMPLETE / COMPLETE | 4/4 | - | - | - / - | 1 | 376/341 |
| 10f6935a9ac2 | b17 | bedroom-large | validation | NO | yes | COMPLETE / COMPLETE | 7/7 | - | - | - / - | 3 | 5568/2987 |
| 118fe41bee25 | b07 | bedroom-small | validation | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 2 | 1686/1346 |
| 12e604ed1d86 | b07 | dining-room | validation | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 0 | 1237/1129 |
| 153140e6dcb0 | b07 | dining-room | validation | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 1 | 3728/1194 |
| 15dc4d675c1d | b03 | living-room | validation | NO | yes | COMPLETE / COMPLETE | 3/3 | - | - | - / - | 0 | 696/696 |
| 21176df720ad | b17 | bedroom-small | validation | NO | yes | COMPLETE / COMPLETE | 7/7 | - | - | - / - | 0 | 3753/3692 |
| 22ec8fcd8c37 | b21 | living-room | validation | NO | yes | COMPLETE / COMPLETE | 11/11 | - | - | - / - | 2 | 13261/13835 |
| 242e7a8cf2ca | b15 | bedroom-small | validation | NO | yes | PARTIAL / PARTIAL | 4/4 | WALKWAY_BLOCKED:1 | WALKWAY_BLOCKED:1 | - / - | 2 | 2448/1840 |
| 27196635b81d | b17 | studio | validation | NO | yes | COMPLETE / COMPLETE | 7/7 | - | - | - / - | 0 | 2197/2045 |
| 27c5f3956fdd | b07 | bedroom-large | validation | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 0 | 1249/1161 |
| 2a7fe4659386 | b21 | bedroom-small | validation | NO | yes | COMPLETE / COMPLETE | 11/11 | - | - | - / - | 0 | 10149/11683 |
| 2abf8eaa61fe | b03 | dining-room | validation | NO | yes | COMPLETE / COMPLETE | 3/3 | - | - | - / - | 0 | 458/431 |
| 2c41ec7b08f6 | b10 | studio | validation | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 1 | 1988/1988 |
| 32125a68e97f | b10 | home-office | validation | NO | yes | PARTIAL / PARTIAL | 7/7 | WALKWAY_BLOCKED:1 | WALKWAY_BLOCKED:1 | - / - | 0 | 1010/1010 |
| 36b81257bc86 | b10 | bedroom-large | validation | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 3 | 2144/1444 |
| 376c950f8923 | b22 | home-office | validation | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 2 | 821/963 |
| 39894e9d93a2 | b21 | studio | validation | NO | yes | COMPLETE / COMPLETE | 11/11 | - | - | - / - | 3 | 5949/5949 |
| 3a78e74c3ab6 | b10 | living-room | validation | NO | yes | COMPLETE / COMPLETE | 9/9 | - | - | - / - | 2 | 4559/4585 |
| 3d8f7b79ebfc | b22 | dining-room | validation | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 0 | 584/541 |
| 400c9290c36b | b17 | studio | validation | NO | yes | COMPLETE / COMPLETE | 7/7 | - | - | - / - | 0 | 1708/1632 |
| 43c67fc06c89 | b22 | studio | validation | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 0 | 3534/3699 |
| 4679cfdf595c | b22 | bedroom-small | validation | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 1 | 3112/1112 |
| 4c3d91db0084 | b22 | bedroom-large | validation | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 1 | 1156/1346 |
| 4d3f86ff46b5 | b17 | living-room | validation | NO | yes | COMPLETE / COMPLETE | 7/7 | - | - | - / - | 4 | 2625/1808 |
| 4eb87789d5bf | b07 | home-office | validation | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 2 | 1307/1093 |
| 5195997c6311 | b22 | home-office | validation | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 0 | 963/963 |
| 58c7f7c6fdd5 | b03 | dining-room | validation | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 0 | 704/704 |
| 5a2c7b30f7ed | b10 | bedroom-small | validation | NO | yes | PARTIAL / PARTIAL | 4/4 | NO_FIT:1 | WALKWAY_BLOCKED:1 | - / - | 0 | 1500/1686 |
| 5bdf1a1b93c8 | b17 | home-office | validation | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 0 | 1154/1060 |
| 5bfb6d12b63f | b17 | dining-room | validation | NO | yes | COMPLETE / COMPLETE | 7/7 | - | - | - / - | 0 | 2753/2890 |
| 5c75ad5797c6 | b15 | dining-room | validation | NO | yes | PARTIAL / PARTIAL | 6/6 | NO_FIT:1 | NO_FIT:1 | NO_FIT:1 / NO_FIT:1 | 0 | 1752/1698 |
| 5d62fe2c275e | b21 | dining-room | validation | NO | yes | COMPLETE / PARTIAL | 12/11 | - | NO_FIT:1 | - / NO_FIT:1 | 4 | 5992/5436 |
| 686b08c84c89 | b22 | bedroom-large | validation | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 3 | 1245/2448 |
| 687609b1113d | b17 | bedroom-small | validation | NO | yes | COMPLETE / COMPLETE | 8/8 | - | - | - / - | 7 | 13677/2828 |
| 6c2f71f0ad75 | b03 | studio | validation | NO | yes | COMPLETE / COMPLETE | 3/3 | - | - | - / - | 0 | 544/796 |
| 6c331b96d13e | b17 | bedroom-large | validation | NO | yes | COMPLETE / COMPLETE | 8/8 | - | - | - / - | 4 | 7977/2378 |
| 6e3e45ccd01f | b21 | bedroom-large | validation | NO | yes | COMPLETE / COMPLETE | 11/11 | - | - | - / - | 6 | 31611/9867 |
| 6e94c1357398 | b15 | home-office | validation | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 0 | 844/1016 |
| 6f6f327ceab1 | b07 | living-room | validation | NO | yes | COMPLETE / COMPLETE | 7/7 | - | - | - / - | 4 | 2148/3886 |
| 7178e133fc86 | b03 | dining-room | validation | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 0 | 773/773 |
| 71ef36003b18 | b21 | home-office | validation | NO | yes | COMPLETE / COMPLETE | 11/11 | - | - | - / - | 4 | 24253/12876 |
| 737be79d343f | b07 | bedroom-large | validation | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 0 | 1228/1140 |
| 74b10ffc3952 | b21 | dining-room | validation | NO | yes | COMPLETE / COMPLETE | 12/12 | - | - | - / - | 4 | 22150/15530 |
| 74f8b5860c68 | b21 | bedroom-large | validation | NO | yes | COMPLETE / COMPLETE | 11/11 | - | - | - / - | 8 | 8417/24892 |
| 755d73acfb81 | b07 | home-office | validation | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 2 | 1059/852 |
| 782d8a6aeedf | b03 | home-office | validation | NO | yes | COMPLETE / COMPLETE | 3/3 | - | - | - / - | 2 | 3016/1261 |
| 79ae8a2e1537 | b10 | living-room | validation | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 0 | 2235/2475 |
| 7b1aff984b57 | b15 | living-room | validation | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 3 | 873/636 |
| 7f89939608db | b22 | bedroom-small | validation | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 0 | 1104/1128 |
| 7fd086471600 | b17 | home-office | validation | NO | yes | PARTIAL / COMPLETE | 5/8 | DEPENDENCY_UNPLACED:2 WALKWAY_BLOCKED:1 | - | - / - | 3 | 7474/6684 |
| 814a080159e2 | b15 | living-room | validation | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 0 | 684/636 |
| 82f76ca83a94 | b07 | bedroom-small | validation | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 0 | 1952/1822 |
| 831791f69f2d | b21 | bedroom-small | validation | NO | yes | COMPLETE / COMPLETE | 11/11 | - | - | - / - | 4 | 6428/13904 |
| 8550bce46db5 | b17 | dining-room | validation | NO | yes | COMPLETE / COMPLETE | 8/8 | - | - | - / - | 0 | 5066/5066 |
| 857f3a1e69bf | b15 | dining-room | validation | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 2 | 485/596 |
| 874509878c52 | b15 | home-office | validation | NO | yes | PARTIAL / COMPLETE | 4/5 | NO_FIT:1 | - | NO_FIT:1 / - | 1 | 1046/770 |
| 888f64aaa934 | b03 | home-office | validation | NO | yes | COMPLETE / COMPLETE | 3/3 | - | - | - / - | 2 | 2696/441 |
| 8a72f3a76fa1 | b07 | living-room | validation | NO | yes | COMPLETE / COMPLETE | 7/7 | - | - | - / - | 0 | 3460/3277 |
| 8d61d56857a8 | b15 | bedroom-small | validation | NO | yes | PARTIAL / PARTIAL | 4/4 | WALKWAY_BLOCKED:1 | WALKWAY_BLOCKED:1 | - / - | 2 | 2903/2189 |
| 8f27ff5bacf3 | b03 | home-office | validation | NO | yes | COMPLETE / COMPLETE | 3/3 | - | - | - / - | 2 | 2716/441 |
| 8f87523d3337 | b17 | living-room | validation | NO | yes | COMPLETE / COMPLETE | 8/8 | - | - | - / - | 4 | 3157/3340 |
| 92c7b843ac6c | b21 | bedroom-large | validation | NO | yes | COMPLETE / COMPLETE | 11/11 | - | - | - / - | 5 | 23389/10055 |
| 9399a9afc018 | b03 | bedroom-large | validation | NO | yes | COMPLETE / COMPLETE | 3/3 | - | - | - / - | 1 | 736/736 |
| 971da5703b9e | b07 | studio | validation | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 0 | 1259/1207 |
| 97e6c4e47c5f | b22 | studio | validation | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 2 | 1164/1619 |
| 995304d1cef5 | b17 | dining-room | validation | NO | yes | COMPLETE / COMPLETE | 7/7 | - | - | - / - | 0 | 2663/2257 |
| 9ba216ae8310 | b22 | bedroom-large | validation | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 0 | 1346/1291 |
| 9eaca4b18c38 | b21 | studio | validation | NO | yes | COMPLETE / COMPLETE | 11/11 | - | - | - / - | 4 | 34911/9142 |
| a6b8c0e1783a | b17 | studio | validation | NO | yes | COMPLETE / COMPLETE | 7/7 | - | - | - / - | 0 | 2080/2004 |
| a8b274dc91fb | b03 | living-room | validation | NO | yes | COMPLETE / COMPLETE | 3/3 | - | - | - / - | 1 | 840/808 |
| b1f7f7faf08b | b03 | bedroom-small | validation | NO | yes | COMPLETE / COMPLETE | 3/3 | - | - | - / - | 3 | 1943/465 |
| b42dfd60ba87 | b07 | dining-room | validation | NO | yes | COMPLETE / COMPLETE | 8/8 | - | - | - / - | 0 | 3432/3248 |
| bac5f7d1fae0 | b22 | home-office | validation | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 3 | 2938/1361 |
| bb62f631a66b | b03 | bedroom-large | validation | NO | yes | COMPLETE / COMPLETE | 3/3 | - | - | - / - | 0 | 1187/823 |
| bb7f57a350e3 | b22 | dining-room | validation | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 1 | 1250/1196 |
| bc9565d12fd6 | b03 | studio | validation | NO | yes | COMPLETE / COMPLETE | 3/3 | - | - | - / - | 0 | 544/796 |
| bd5dc935a7f5 | b22 | living-room | validation | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 1 | 1373/1581 |
| bd6b2241ee34 | b03 | bedroom-small | validation | NO | yes | COMPLETE / COMPLETE | 3/3 | - | - | - / - | 2 | 1964/486 |
| bffef204eaf1 | b21 | living-room | validation | NO | yes | COMPLETE / COMPLETE | 11/11 | - | - | - / - | 8 | 27775/8186 |
| c054ded5b125 | b15 | dining-room | validation | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 0 | 981/873 |
| c0643b633779 | b03 | living-room | validation | NO | yes | COMPLETE / COMPLETE | 3/3 | - | - | - / - | 1 | 616/840 |
| c4ed4edd783a | b22 | dining-room | validation | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 0 | 1250/1250 |
| c7cd5ff025c7 | b10 | dining-room | validation | NO | yes | COMPLETE / COMPLETE | 9/9 | - | - | - / - | 4 | 1804/1804 |
| ca27c375c878 | b15 | home-office | validation | NO | yes | PARTIAL / COMPLETE | 4/5 | NO_FIT:1 | - | NO_FIT:1 / - | 1 | 1073/770 |
| ca445bb42d6a | b07 | studio | validation | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 0 | 1296/1192 |
| caf94fd797ca | b10 | home-office | validation | NO | yes | COMPLETE / PARTIAL | 7/6 | - | WALKWAY_BLOCKED:1 | - / - | 2 | 2808/4104 |
| d005abab19e1 | b10 | bedroom-large | validation | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 2 | 3864/3248 |
| d31ad0e42697 | b10 | bedroom-small | validation | NO | yes | PARTIAL / PARTIAL | 5/5 | WALKWAY_BLOCKED:2 | WALKWAY_BLOCKED:2 | - / - | 0 | 2137/2081 |
| d5d850f0f813 | b15 | bedroom-small | validation | NO | yes | PARTIAL / PARTIAL | 4/4 | WALKWAY_BLOCKED:1 | WALKWAY_BLOCKED:1 | - / - | 0 | 1408/1324 |
| d7485570d25b | b17 | home-office | validation | NO | yes | COMPLETE / PARTIAL | 8/7 | - | WALKWAY_BLOCKED:1 | - / - | 4 | 7589/1680 |
| d78c28a58b90 | b17 | living-room | validation | NO | yes | COMPLETE / COMPLETE | 8/8 | - | - | - / - | 0 | 4714/4606 |
| dbd8ea80d460 | b21 | home-office | validation | NO | yes | COMPLETE / COMPLETE | 11/11 | - | - | - / - | 3 | 28885/30004 |
| dce787655247 | b07 | bedroom-large | validation | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 0 | 1249/1161 |
| df182ee181bc | b10 | home-office | validation | NO | yes | COMPLETE / PARTIAL | 7/6 | - | WALKWAY_BLOCKED:1 | - / - | 1 | 1680/1080 |
| e21eab0c834b | b03 | studio | validation | NO | yes | COMPLETE / COMPLETE | 3/3 | - | - | - / - | 0 | 544/796 |
| e21fad96e842 | b21 | studio | validation | NO | yes | COMPLETE / COMPLETE | 11/11 | - | - | - / - | 8 | 15023/6321 |
| e29ae64e2370 | b22 | living-room | validation | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 2 | 1325/1455 |
| e68d8b82bf91 | b10 | bedroom-large | validation | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 2 | 3908/3248 |
| e766a17d58b3 | b07 | home-office | validation | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 3 | 1786/1012 |
| eed2a2a101d8 | b17 | bedroom-small | validation | NO | yes | COMPLETE / COMPLETE | 8/8 | - | - | - / - | 0 | 4216/4140 |
| efb7abac967e | b15 | bedroom-large | validation | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 0 | 657/613 |
| f0571e8aab31 | b22 | studio | validation | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 2 | 1164/1619 |
| f0d363764b93 | b03 | bedroom-small | validation | NO | yes | COMPLETE / COMPLETE | 3/3 | - | - | - / - | 2 | 1964/486 |
| f571e293f434 | b22 | living-room | validation | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 2 | 1402/1532 |
| f8050b987bcd | b21 | living-room | validation | NO | yes | COMPLETE / COMPLETE | 12/12 | - | - | - / - | 2 | 11895/9785 |
| fa4fed25c469 | b15 | studio | validation | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 0 | 749/749 |
| fa8f919fac80 | b22 | bedroom-small | validation | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 1 | 898/1046 |
| fdeb108e8761 | b21 | home-office | validation | NO | yes | COMPLETE / COMPLETE | 11/11 | - | - | - / - | 8 | 46019/23772 |
| 00f2d659186e | c34 | c34-uzun-dar-studyo | hard | NO | yes | PARTIAL / PARTIAL | 5/5 | WALKWAY_BLOCKED:3 | WALKWAY_BLOCKED:3 | - / - | 0 | 19362/19398 |
| 021cc189dacd | c25 | c25-genc-odasi | hard | NO | yes | PARTIAL / PARTIAL | 2/3 | DEPENDENCY_UNPLACED:1 WALKWAY_BLOCKED:2 | DEPENDENCY_UNPLACED:1 WALKWAY_BLOCKED:1 | - / - | 0 | 580/385 |
| 04afad030427 | c23 | c23-en-injection-json | hard | NO | yes | COMPLETE / COMPLETE | 4/4 | - | - | - / - | 0 | 569/533 |
| 06c969d36f67 | c01 | c01-l-salon-kolon | hard | NO | yes | COMPLETE / COMPLETE | 15/15 | - | - | - / - | 2 | 16471/14001 |
| 0701e7110d79 | c26 | c26-bebek | hard | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 0 | 443/409 |
| 08179db1af3c | c09 | c09-en-loft | hard | NO | yes | COMPLETE / COMPLETE | 14/14 | - | - | - / - | 2 | 15221/15221 |
| 0e97457743fd | c23 | c23-en-injection-json | hard | NO | yes | COMPLETE / COMPLETE | 3/3 | - | - | - / - | 0 | 490/461 |
| 0f3d036ba21b | c35 | c35-l-yatak-kolon-giyinme | hard | NO | yes | COMPLETE / COMPLETE | 10/10 | - | - | - / - | 3 | 5703/6088 |
| 16ba8bf5e436 | c02 | c02-u-mutfak-beyaz-esya | hard | NO | yes | COMPLETE / COMPLETE | 4/4 | - | - | - / - | 0 | 2483/2013 |
| 16ceb96bcbf6 | c16 | c16-t-sekil | hard | NO | yes | COMPLETE / COMPLETE | 7/7 | - | - | - / - | 1 | 9679/9109 |
| 17bc4a03e383 | c10 | c10-en-tiny-bed | hard | NO | yes | PARTIAL / PARTIAL | 3/3 | DEPENDENCY_UNPLACED:2 WALKWAY_BLOCKED:1 | DEPENDENCY_UNPLACED:2 WALKWAY_BLOCKED:1 | - / - | 0 | 272/332 |
| 1bbfd9cd1ede | c18 | c18-cok-acikli | hard | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 1 | 2800/3258 |
| 1ca6f383e6e3 | c17 | c17-cokgen-cumba | hard | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 0 | 1502/1441 |
| 1f467c5c4ce0 | c17 | c17-cokgen-cumba | hard | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 0 | 1930/1747 |
| 220a5955b3ab | c09 | c09-en-loft | hard | NO | yes | COMPLETE / COMPLETE | 14/14 | - | - | - / - | 7 | 51595/19486 |
| 25b201cc0171 | c24 | c24-ofis-kucuk-butce | hard | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 0 | 357/344 |
| 28636ec0c7ff | c08 | c08-injection-sistem | hard | NO | yes | PARTIAL / COMPLETE | 5/6 | NO_FIT:1 | - | NO_FIT:1 / - | 0 | 1224/1224 |
| 2fb6724f6fbd | c18 | c18-cok-acikli | hard | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 4 | 7132/7724 |
| 33f1aca13be7 | c10 | c10-en-tiny-bed | hard | NO | yes | PARTIAL / PARTIAL | 4/4 | DEPENDENCY_UNPLACED:2 WALKWAY_BLOCKED:1 | DEPENDENCY_UNPLACED:2 WALKWAY_BLOCKED:1 | - / - | 1 | 535/355 |
| 3880c577d9a3 | c28 | c28-aykiri-renk | hard | NO | yes | COMPLETE / COMPLETE | 4/4 | - | - | - / - | 0 | 520/484 |
| 3b2340acb9a7 | c07 | c07-injection-sofas | hard | NO | yes | COMPLETE / COMPLETE | 4/4 | - | - | - / - | 0 | 756/720 |
| 3c30562327ab | c33 | c33-injection-tr-fiyat | hard | NO | yes | COMPLETE / COMPLETE | 3/3 | - | - | - / - | 0 | 245/275 |
| 3dcef97ddf5e | c22 | c22-en-kitchen-diner | hard | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 0 | 5146/3056 |
| 4225350864b6 | c17 | c17-cokgen-cumba | hard | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 4 | 1366/1264 |
| 494b60e86e85 | c10 | c10-en-tiny-bed | hard | NO | yes | COMPLETE / COMPLETE | 4/4 | - | - | - / - | 0 | 283/283 |
| 4a23b79664ca | c31 | c31-misafir-ofis-karma | hard | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 4 | 1172/1356 |
| 4f4094968ef9 | c24 | c24-ofis-kucuk-butce | hard | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 0 | 378/404 |
| 5045b1333378 | c25 | c25-genc-odasi | hard | NO | yes | PARTIAL / PARTIAL | 3/3 | WALKWAY_BLOCKED:2 | WALKWAY_BLOCKED:2 | - / - | 1 | 792/732 |
| 508d63f8a1d8 | c15 | c15-cok-esya-salon | hard | NO | yes | COMPLETE / COMPLETE | 10/10 | - | - | - / - | 4 | 12280/10460 |
| 50f6e631691e | c01 | c01-l-salon-kolon | hard | NO | yes | PARTIAL / PARTIAL | 14/14 | NO_FIT:1 | NO_FIT:1 | NO_FIT:1 / NO_FIT:1 | 2 | 24424/15743 |
| 549715f12d88 | c32 | c32-en-many-items | hard | NO | yes | COMPLETE / COMPLETE | 12/12 | - | - | - / - | 1 | 20542/21244 |
| 5790a1123f34 | c33 | c33-injection-tr-fiyat | hard | NO | yes | COMPLETE / COMPLETE | 3/3 | - | - | - / - | 0 | 245/275 |
| 5a21399ef972 | c19 | c19-cm-birim | hard | NO | yes | COMPLETE / COMPLETE | 9/9 | - | - | - / - | 2 | 5241/4041 |
| 6ae1cf52eebd | c01 | c01-l-salon-kolon | hard | NO | yes | COMPLETE / COMPLETE | 14/14 | - | - | - / - | 0 | 10462/9877 |
| 6c4185339953 | c20 | c20-cok-buyuk-salon | hard | NO | yes | COMPLETE / COMPLETE | 15/15 | - | - | - / - | 0 | 27092/27092 |
| 78f1d99838b3 | c30 | c30-irregular-5gen | hard | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 0 | 1279/1224 |
| 7a1789930302 | c02 | c02-u-mutfak-beyaz-esya | hard | NO | yes | COMPLETE / COMPLETE | 4/4 | - | - | - / - | 0 | 2483/2013 |
| 7a57126ffacc | c32 | c32-en-many-items | hard | NO | yes | COMPLETE / COMPLETE | 14/14 | - | - | - / - | 2 | 21581/30178 |
| 7e4fd0addeb3 | c22 | c22-en-kitchen-diner | hard | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 1 | 9589/3881 |
| 83775a47db8b | c18 | c18-cok-acikli | hard | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 3 | 5621/2503 |
| 86461cb0daee | c05 | c05-buyuk-ofis-kolonlar | hard | NO | yes | COMPLETE / COMPLETE | 15/15 | - | - | - / - | 9 | 50612/25040 |
| 88eba9ef1b6a | c34 | c34-uzun-dar-studyo | hard | NO | yes | PARTIAL / PARTIAL | 5/5 | WALKWAY_BLOCKED:3 | WALKWAY_BLOCKED:3 | - / - | 0 | 6533/7860 |
| 89b4f92d9b69 | c33 | c33-injection-tr-fiyat | hard | NO | yes | COMPLETE / COMPLETE | 4/4 | - | - | - / - | 0 | 419/459 |
| 91fb93d0559f | c13 | c13-dar-butce-salon | hard | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 0 | 641/601 |
| 92229dc200fd | c15 | c15-cok-esya-salon | hard | NO | yes | COMPLETE / COMPLETE | 9/9 | - | - | - / - | 0 | 6149/5899 |
| 928049ac1973 | c05 | c05-buyuk-ofis-kolonlar | hard | NO | yes | COMPLETE / COMPLETE | 14/14 | - | - | - / - | 0 | 17637/17315 |
| 9280b30eaf2b | c34 | c34-uzun-dar-studyo | hard | NO | yes | PARTIAL / PARTIAL | 5/5 | WALKWAY_BLOCKED:3 | WALKWAY_BLOCKED:3 | - / - | 0 | 20495/16115 |
| 94d6e84f1b68 | c07 | c07-injection-sofas | hard | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 0 | 1089/977 |
| 96bd4fc7bf15 | c13 | c13-dar-butce-salon | hard | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 0 | 865/785 |
| 98247b1bd150 | c35 | c35-l-yatak-kolon-giyinme | hard | NO | yes | COMPLETE / COMPLETE | 10/10 | - | - | - / - | 1 | 4533/8870 |
| a745b0fa28c5 | c02 | c02-u-mutfak-beyaz-esya | hard | NO | yes | COMPLETE / COMPLETE | 4/4 | - | - | - / - | 0 | 2460/1645 |
| acae3638f582 | c16 | c16-t-sekil | hard | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 4 | 6049/7436 |
| ad801e069e51 | c31 | c31-misafir-ofis-karma | hard | NO | yes | PARTIAL / PARTIAL | 6/4 | NO_FIT:1 | DEPENDENCY_UNPLACED:1 WALKWAY_BLOCKED:2 | NO_FIT:1 / - | 1 | 4206/683 |
| ada8d928fb99 | c22 | c22-en-kitchen-diner | hard | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 3 | 5919/5055 |
| aeddb46e6a85 | c08 | c08-injection-sistem | hard | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 2 | 1716/1638 |
| af5c02f36488 | c19 | c19-cm-birim | hard | NO | yes | PARTIAL / PARTIAL | 8/8 | NO_FIT:1 | WALKWAY_BLOCKED:1 | NO_FIT:1 / - | 0 | 4206/3964 |
| afd711e29b46 | c26 | c26-bebek | hard | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 0 | 443/409 |
| b589fe599c42 | c31 | c31-misafir-ofis-karma | hard | NO | yes | PARTIAL / PARTIAL | 6/6 | NO_FIT:1 | NO_FIT:1 | NO_FIT:1 / NO_FIT:1 | 0 | 4532/3743 |
| b5dd3ef2d255 | c13 | c13-dar-butce-salon | hard | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 0 | 865/785 |
| b6b36a32c243 | c06 | c06-cocuk-ranza | hard | NO | yes | COMPLETE / COMPLETE | 8/8 | - | - | - / - | 0 | 1886/1839 |
| b6f36d8d3540 | c24 | c24-ofis-kucuk-butce | hard | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 0 | 378/404 |
| b8e0dcc6f621 | c35 | c35-l-yatak-kolon-giyinme | hard | NO | yes | PARTIAL / PARTIAL | 9/9 | NO_FIT:1 | NO_FIT:1 | - / - | 4 | 8099/5511 |
| bfe78b55fb74 | c26 | c26-bebek | hard | yes | yes | INVALID_INPUT !ok / INVALID_INPUT !ok | 0/0 | INVALID_RELATION:4 NO_SUPPORT:1 | INVALID_RELATION:4 NO_SUPPORT:1 | INVALID_RELATION:1 / INVALID_RELATION:1 | 0 | 0/0 |
| c33432d589da | c27 | c27-yemek-odasi-kolon | hard | NO | yes | COMPLETE / COMPLETE | 13/13 | - | - | - / - | 4 | 37966/13387 |
| c56d03e4cd9e | c06 | c06-cocuk-ranza | hard | NO | yes | PARTIAL / PARTIAL | 8/8 | DEPENDENCY_UNPLACED:1 NO_FIT:1 | DEPENDENCY_UNPLACED:1 NO_FIT:1 | - / - | 6 | 5754/3639 |
| d05d7138c87d | c09 | c09-en-loft | hard | NO | yes | COMPLETE / COMPLETE | 14/14 | - | - | - / - | 1 | 14332/14332 |
| d0abc8fd2620 | c30 | c30-irregular-5gen | hard | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 1 | 1428/1373 |
| d0b4a2a9de27 | c08 | c08-injection-sistem | hard | NO | yes | COMPLETE / COMPLETE | 6/6 | - | - | - / - | 0 | 1431/1431 |
| d29d77730ee6 | c20 | c20-cok-buyuk-salon | hard | NO | yes | COMPLETE / COMPLETE | 14/14 | - | - | - / - | 0 | 22592/22592 |
| d2e6cfc6574d | c30 | c30-irregular-5gen | hard | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 0 | 1510/1455 |
| d762231ae54c | c27 | c27-yemek-odasi-kolon | hard | NO | yes | COMPLETE / COMPLETE | 13/13 | - | - | - / - | 5 | 29942/31306 |
| d8c1e8fb9dc5 | c25 | c25-genc-odasi | hard | NO | yes | PARTIAL / PARTIAL | 2/4 | NO_FIT:1 WALKWAY_BLOCKED:2 | NO_FIT:1 | - / - | 1 | 924/1915 |
| da11491e9dda | c05 | c05-buyuk-ofis-kolonlar | hard | NO | yes | COMPLETE / COMPLETE | 14/14 | - | - | - / - | 7 | 21266/24756 |
| da7239d53a2b | c16 | c16-t-sekil | hard | NO | yes | COMPLETE / COMPLETE | 7/7 | - | - | - / - | 3 | 7853/10801 |
| ddbf5fe3c84d | c27 | c27-yemek-odasi-kolon | hard | NO | yes | COMPLETE / COMPLETE | 15/15 | - | - | - / - | 4 | 94960/86470 |
| ea0e86289f6c | c23 | c23-en-injection-json | hard | NO | yes | COMPLETE / COMPLETE | 4/4 | - | - | - / - | 0 | 720/720 |
| ec636f41dd97 | c15 | c15-cok-esya-salon | hard | NO | yes | COMPLETE / COMPLETE | 9/9 | - | - | - / - | 1 | 5672/5180 |
| eedf35d050c2 | c19 | c19-cm-birim | hard | NO | yes | PARTIAL / COMPLETE | 8/9 | NO_FIT:1 | - | NO_FIT:1 / - | 0 | 4075/4400 |
| f1728b93056e | c20 | c20-cok-buyuk-salon | hard | NO | yes | COMPLETE / COMPLETE | 15/15 | - | - | - / - | 0 | 27092/27092 |
| f551f73bf788 | c32 | c32-en-many-items | hard | NO | yes | COMPLETE / COMPLETE | 14/14 | - | - | - / - | 5 | 32629/23441 |
| f6fcd5638dac | c06 | c06-cocuk-ranza | hard | NO | yes | PARTIAL / COMPLETE | 7/9 | DEPENDENCY_UNPLACED:1 WALKWAY_BLOCKED:1 | - | - / - | 2 | 7658/4471 |
| fc1689f8e722 | c28 | c28-aykiri-renk | hard | NO | yes | COMPLETE / COMPLETE | 5/5 | - | - | - / - | 0 | 675/630 |


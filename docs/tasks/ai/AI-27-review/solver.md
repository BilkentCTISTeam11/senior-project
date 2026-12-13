# Layout solver review (packages/scene-engine/src/layout/, feat/ai-chat, read-only; file refs are relative to that dir)
## Verdict
The solver is a deterministic, safe, well-tested *item-by-item greedy search with lexicographic penalties*. It is good at
"never produce an illegal scene" and bad at "compose like a designer". Group intelligence (E9c) is bolted on as default
relations plus a mini-transaction, not modelled as a unit. Seven months of patches are visible as stacked retry solves and
keep-rules. Recommendation: stop patching the general solver for seating/bed/dining/desk groups. Place groups as rigid
archetypes first, and let the solver place only the remainder.
## 1. Model of the problem
- Representation: `LayoutRequest` (item/product/anchor/priority) plus an LLM-authored `LayoutRelations` JSON (against, beside,
  centeredOn, facing, zone, under, above...). `effectiveRelations` (effective.ts:175) overlays code defaults (wall default,
  kind-pair `PairRule` seat/front/ring/focal/flank, group defaults) onto it.
- Search (solve.ts:1520-1700): while-loop over "ready roots", sorted by footprint (`basePriority`, solve.ts:1437).
  For each root, `layoutCandidates` (candidates.ts, generator, 25 cm grid + relation points + quarter turns) yields poses
  best-first. Each pose gets a quick reject, then a FULL `validateScene` (solve.ts:1130), then `candidateScore`. The solve
  stops after 8 admissible poses (`ADMISSIBLE_ALTERNATIVES`, :104) or a perfect score. So: sample positions, take the best
  of the first 8, never look back.
- Scoring (scoring.ts:359): one lexicographic vector `[hard, violation, intrusion, windowFront, comfort, residual, facing,
  clearance, sample]`. Lexicographic means "hard rules" are really priority tiers, not trade-offs (a sofa 1 mm off a named
  wall always beats a perfect conversation distance). Weights are ad hoc: explicit=2, missedDefault=1, FACING_VIOLATION_WEIGHT.
- Groups: `detectGroups` (groups.ts:107) finds seating/dining/bed/desk by slug tables. Members are positioned one at a time
  relative to the anchor (`groupDefaults`, effective.ts:413-630); the anchor reserves an "envelope" (solve.ts:176) and an
  E9c "transaction" tries member sets per anchor pose (solve.ts ~1700-1830). So groups are reasoned about as *anchor + members
  in sequence*, not as a composed shape. There is no notion of "conversation area", U/L/facing formation, shared axis or rug
  footprint as a joint decision. The sofa picks its spot first (largest footprint first), the rest adapts.
- Design knowledge encoding: three places that disagree.
  (a) rules as code: scoring.ts/effective.ts constants; (b) rulebook-like tables in kinds.ts (slug->kind, use zones);
  (c) metrics in quality.ts/cohesion.ts (a *different* set of thresholds, used only as keep-rules and eval).
  The rulebook's 4.3 score is not implemented anywhere as the objective.
## 2. Accretion (concrete)
1. Meta-pattern "solve, rewrite input, solve again, keep if metrics not worse" exists at THREE levels:
   - inside `solveRetries` (solve.ts:327-451): preferenceSolve (2 solves, :794), no-loss retry, relaxed retry, reseat fallback,
     displacement retry = up to 6 greedy solves, each with its own `keep*` predicate (keepNoLossRetry :575, keepReseatFallback
     :526, keepWithImportance :611, keepCoffeeFront coffeeFront.ts:96).
   - coffeeFront.ts:131 wraps that (x2 solves) because a patch (47e2109b) was reverted (46529510) and redone as a second solve.
   - apps/api/src/ai/propose/seat-retarget.ts runs livingPairRetarget/floatingSeatRetarget and up to 2 more full solves.
   Worst case per proposal is roughly 2 x 6 x (1+2) = ~36 greedy solves. The `search` result type (types.ts:44-92) carries
   five nested diagnostics only to explain which retry won.
2. Special-case modules that exist because the base model cannot express the case:
   - livingPair.ts (423 lines, options a-e): rewrites the *LLM's relations* (moves the TV to another wall, floats the seat) so the
     solver can satisfy the viewing band. This is a layout planner in disguise, sitting outside the solver.
   - coffeeFront.ts: undoes a model field (`centeredOn` sofa) that the solver reads literally.
   - effective.ts `armchairBesideYields`, `reseatBesideChains`, `zoneCentreYields` (:38-50): three flags that reinterpret
     model fields; `reseatBesideChains` then needs its own fallback solve (solve.ts:526-565) when it costs the wardrobe.
   - AI-19 H curtain strips (scoring.ts:~315, `stripRanked`, `curtainStandoff`) special-case the TV.
3. Overlapping/conflicting rules: facing is enforced by F1 (30 deg to TV), F3 (90 deg to coffee table), `notAwayFrom`, `faceWall`,
   `preferredFacingAngle` + `axisSnapped` (15 deg snap), `residual += facing` for ring seats (scoring.ts:~440), plus
   livingPair `viewingOf` and cohesion's own predicates. A seat's orientation is judged by six mechanisms with six thresholds.
   Use-zone `intrusion`, `comfort` walkway (0.8 soft), hard walkway (0.6), and `windowFront` all fight over the same free floor.
4. Magic numbers: candidates GRID 0.25, ADMISSIBLE_ALTERNATIVES 8, ZONE_SEARCH_FACTOR 4, PAIR_OFFSETS (effective.ts:100),
   WALL_FLUSH 0.02, WALL_ANGLE 10 deg, AXIS_SNAP 15 deg, clearance cap 0.15 (scoring.ts:470), cost 3,000,000 "about 1 unit
   per microsecond" (types.ts:109), OPPOSITE_DOT -0.7 (livingPair.ts), QUALITY_LIMITS, COHESION_LIMITS. Several are duplicated
   by hand with a test asserting equality ("kept equal by a test; not imported because cohesion.ts imports this module",
   effective.ts:123) which is a circular-import smell.
5. Order dependence: root order is footprint area desc then height (solve.ts:1437). A big wardrobe processed before a sofa
   takes the best wall; the no-loss retry exists specifically to "promote" the loser and re-run (solve.ts:327). A single greedy
   pass with a budget cut (`SEARCH_LIMIT`) makes results depend on item count (budget is shared across all retries).
6. Index-based score vectors: candidateScore returns 9 slots, transactionScore 10 with shifted indices (scoring.ts:489-510);
   `select` reads `score[1]`, `score[2]` literally (solve.ts:~1620). Inserting a key silently breaks consumers.
7. Slug tables duplicated and inconsistent: ARMCHAIRS in groups.ts:33 = {koltuk, berjer}; effective.ts:141 adds puf and
   armut-koltuk; SOFAS/SOFA_SLUGS in groups.ts:32 and effective.ts:143; seatingArchetypes.ts:74,166,300 hard-codes
   'tv-unitesi', 'yan-sehpa', 'kanepe' again instead of using kinds.ts `layoutKinds`. solve.ts is one 1100-line closure
   (`solveWith`, :877-2012) with ~25 nested helpers capturing mutable state; hard to unit test except via end-to-end fixtures.
8. History evidence: 53 commits in this directory since 2026-10-25; reverts 46529510 and 7f136a76 each undo a patch that moved
   one metric and hurt another; fixture regeneration in 993e3222 ("rug moves") shows the contract is the output, not a rule.
9. Dead code: none obvious; `density.ts`, `importance.ts` paths and most `LayoutResult.search.*` diagnostics serve only evals.
## 3. Performance and determinism (measured, this machine, vitest 5)
- Determinism: good. No Math.random/Date/performance.now in layout/*.ts; cost budget is a deterministic counter; ties use
  `lexical` ids. Caveat: the budget (`cost: 3_000_000`) is calibrated as a wall-clock proxy, so a result can flip to
  `SEARCH_LIMIT` when the model adds items or when constants change, not when hardware changes.
- Timing: solve.test.ts 0.8 s (60 tests), e9c 2.5 s, ai19 1.7 s, seatingArchetypes 1.2 s total (11 tests, incl. transform);
  noLoss.test.ts 17 s (one test 5.5 s: reseat fallback + displacement), performance.test.ts 14 s (64 wardrobes 6.2 s, 64 dining
  tables 4.8 s). vitest.config.ts raises the timeout to 30 s "for shared CI", i.e. real solves can take seconds, and the API
  can multiply that by the retarget solves above.
- Root cause: every candidate runs `validateScene` (O(n^2) pairs + walkway flood fill, solve.ts:1130-1170), up to 512 per
  item x retries. The archetype generator avoids this: cheap geometry rejection first, then validation on the best 16 only.
## 4. Rulebook coverage (docs/tasks/ai/AI-27-interior-design-rulebook.md)
Present: overlap/boundary/door swing (validator), main path as reachability at 0.6 m hard + 0.8 m soft (comfort), window
front area (soft rank 4), coffee table in front at 0.45 m gap, armchair faces coffee table (F3), seat faces TV within 30 deg,
viewing band, bed head to wall + 2 nightstands (0.05 m), dining seat slots, pendant over table, wall-hugging kinds, use zones
(front 0.45-0.8 m), fill cap (density.ts, 0.65 on a different scale than the rulebook's 0.45-0.60), curtain strips.
Missing entirely: radiator zones, sockets, entry sightline, visual balance/wall share, symmetry of pairs, light layers,
turning circle, balcony-door access, bed side/foot clearance (60/90), desk-window relation, DESK chair clearance, tall-item
rules (door hinge side, boxing a window), conversation distance 210-300 / seat isolation, sofa-length vs wall, free-floor %,
TV_UNIT_WIDTH, coffee/sofa ratio and height, console behind floating sofa, kids play floor, ZONE rules for studios.
Contradicted or only loosely matched:
- Hard walkway 0.6 m (solve.ts:1046) vs rulebook main path 90 rec / 80 min; 0.8 m is only soft.
- Tall (>=140) item in front of a window is HARD in the rulebook; in code it is a soft rank-4 key (`windowFrontArea`).
- Sofa-to-focal angle: rulebook <=10 deg; code accepts 30 deg (`VIEWING_ANGLE_RAD`). Distance: rulebook 1.5-2.5 x TV diagonal;
  code uses an absolute 1.5-3.5 m edge gap (`VIEWING_BAND`), ignoring TV size. (seatingArchetypes does use the diagonal.)
- Rug: rulebook wants seating front legs on the rug; default rug (effective.ts:572-580) ends 0.1 m past the coffee table,
  so front legs are usually off. seatingArchetypes checks front-leg points (correct).
- Rulebook allows armchairs at 15-45 deg; candidates are quarter turns plus a 15 deg snap, so angled chairs are unreachable.
- Axis tolerance: rulebook 2 deg vs code 10 deg (WALL_ANGLE) / 15 deg (AXIS_SNAP).
- Rulebook process (zone -> circulation -> anchors) vs solver order (biggest footprint first, no zoning/circulation/focal choice); only archetypes models "choose focal wall first".
## 5. Recommendations (ranked by layout-quality impact / effort)
1. REPLACE for seating (highest impact, low-medium effort): wire seatingArchetypes as stage 1. Treat the seating group
   (sofa + armchairs + coffee table + rug + side tables + TV unit) as a rigid template with locked poses, then call the general
   solver with those items as fixed scene items (it already honours non-requested items as obstacles). Fall back to the
   general solver when `seatingArchetypes()` returns []. Before wiring, harden it: it only handles cardinal walls, <=3 seats,
   TV/fireplace/free-wall focals, and re-encodes door swing, window zones and walkway rules itself (seatingArchetypes.ts:213-267)
   and slug lists. Extract those into a shared `constraints.ts` used by both, or the two will drift like livingPair vs solver.
2. REPLACE bed, dining and desk groups the same way (medium effort, high value): bed (headboard wall, nightstand pair,
   rug 2/3), dining (table + n chairs + pendant, 90-100 cm clearance), desk (window-perpendicular, chair clearance). These
   are 4 of the 5 rulebook anchors and currently live in `groupDefaults`.
3. SIMPLIFY the retry stack once 1-2 land (medium effort): measure which of no-loss, relaxed, reseat and displacement
   still ever win on the fixtures; delete the rest and `reseatBesideChains`, `armchairBesideYields`, `zoneCentreYields`.
   Cap total solves at 2 (preference + one retry). Delete `search.*` diagnostics not used by CI.
4. REDUNDANT after 1: livingPair.ts (all options), coffeeFront.ts, apps/api seat-retarget.ts, `focal`/`flank`/`ring` pair
   rules, F1/F3/`notAwayFrom`/`faceWall`/AXIS_SNAP facing machinery, cohesion's seating predicates (turn them into a test of the
   archetype output). Keep cohesion/quality as eval-only.
5. KEEP: validator + walkway grid, candidate generator for loose items (wardrobes, bookcases, lone chairs, plants), the
   lexicographic score for the remainder, relations schema, `kinds.ts` as the single slug taxonomy, determinism/cost budget,
   fixtures (they are the regression net).
6. Cleanup (low effort): one slug table (kinds.ts); named score object instead of indices; split `solveWith`; main path 80 cm hard;
   tall-in-front-of-window hard.
7. Add missing high-value rulebook checks as *scoring on archetype candidates* (cheap there): balance, sightline from door,
   radiators/sockets when data exists, conversation distance, console behind floating sofa. Do not add them to the greedy solver.
## Risks
- "0.1 s" is the caller's figure (its test file runs in 1.2 s). ~36 solves is an upper bound from reading code, not measured.
- seatingArchetypes returns [] silently for hosted/config'd/non-FLOOR members; add an explicit reason before relying on it.

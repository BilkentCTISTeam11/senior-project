# Renoda Phase 3 implementation and verification report

## 1. Executive decision

**CONDITIONAL GO for controlled candidate-selection research. NO-GO for production enforcement or a general claim of professional layout quality.** The selector can prevent a measurable regression in a genuinely functional eight-object room. The evidence is strongest for preserving an available good arrangement. Evidence for producing a better new arrangement from a poor start is substantially weaker. The exact bad-start comparisons yield the same poses as legacy. One selected alternative worsens viewing angle and displacement.

This report assesses the uncommitted working tree on feat/ai-design-rules above 0b43c3ff. Source locations below are relative to that tree. Sections 11–14 distinguish fixture measurements from source-level counterexamples. No Phase 4 search, paid calls, changes to implementation, or recalibration were performed during this verification.

## 2. Applied owner decisions

Phase 1 is checkpoint 16876fc2. Owner decisions D3–D5 and Phase 2 share 0b43c3ff because the graph extraction moved the functions changed by those decisions. This avoids a synthetic intermediate state. Production policy remains quality.floor shadow, AI_RELATIONS_CONTEXT off. The previous live pose-context A/B is separate evidence about prompting, not evidence for this selector.

Accepted graph semantics are ARMCHAIR_REASSIGNED, CHAIR_FACING_SIDE_NORMAL, SUPPORT_FLOOR_ALLOWED, SEAT_REASSIGNED, FOCAL_REASSIGNED, HEURISTIC_ROLE and MEMBER_REASSIGNED. Uncertain assignments still affect the confidence of an evaluation. Graph-only violations have a separate GraphExtraViolation contract; provisional preferences carry zero objective weight.

The 5 cm table-leg inset is an assumption about unknown meshes. Approximately 8 cm tuck is preferred where feasible; pulled-out slots remain available and go through safety checks. Screen-size-aware TV distance remains in use. tvAvailableDepthM now distinguishes grazing a concave boundary from leaving the room. Conversation intent suppresses the distance floor in livingFloorCheck. The small-TV upper bound remains provisional; the generator's crossDepth still uses first contact. Neither the geometry of individual table legs nor preferred distances in large rooms have been validated by these fixture results.

## 3. Role registry migration

The pre-migration inventory counted 20 parity-verified tables; migration notes identify nine further equivalent uses. The literal parity suite records 28 entries (uses and test entries are different counts). The type-only leaf layout/graph/registry.ts holds POPULATIONS and POPULATION_SETS. roles.ts re-exports the registry; geometry consumers no longer need a dependency on role inference. groups.ts, effective.ts, archetypes, rule evaluators and API helpers use the shared data. The ordered literal comparisons in graph/roles.parity.test.ts protect membership and order. Mixed dining obstacle lists, bed-only checks, rug-only checks, stool hosts and accent lighting retain narrower task-specific semantics. Role compatibility alone would change their behavior.

## 4. Objective architecture

Engine paths in this report start at packages/scene-engine/src/layout. API paths start at apps/api/src/ai/propose. The key contracts, shown with abbreviated signatures, are:

```ts
prepareObjective(graph, policy, context, candidates): PreparedObjective
layoutObjectiveOf(graph, candidate, prepared, evaluation?): LayoutObjective
selectLayout(pool, graph, policy, context, options?): SelectionResultWithGraphs
```

graph/objective.ts:158 indexes baseline edges, computes baseline geometric admissibility and derives pool-wide exclusions. At line 228 the objective evaluates a complete scene against graph terms and compares its physical inventory to the baseline and request. Graph measurements and DESIGN_STANDARDS supply furniture knowledge. graph/select.ts:351 prepares the reference once, evaluates candidates, applies a preservation policy, and returns a winner, breakdown, unresolved issues and timing. The observer consumes traces; experimental selection does not require one.

## 5. Mathematical objective

For excess magnitude m in units of the underlying measure, s(m) = m/(1+m) for positive m and zero otherwise. Unit examples are 0.5 m and 30 degrees. Each retained term stores the magnitude, measured value and limit where available. Unplaced terms receive 1. For each group/family cell, the penalty is half the maximum plus half the mean of tier-weighted term penalties. Comfort is the sum over cells of family weight times that penalty. Floor excess uses the same aggregate with zero for non-floor terms. Displacement averages s(translation/0.5 m + wrapped yaw difference/30 degrees) over present in-scope baseline objects.

graph/objective.ts:412 derives display bands: 0 for detected hard or restriction defects, 1–39 for missing required/request unmet, 40–59 for recognized floor violations, 60–100 otherwise. This is not a calibrated human rating. With no weighted evidence a scene can receive 100 if the preceding checks pass. It does not prove functionality.

## 6. Constraint hierarchy and algorithm audit

graph/select.ts:53 compares eleven integers in order: invalid status/lost baseline item indicator, new hard issues, movement restriction breaches, request unmet, missing required count, missing optional count, quantized optional weight, affected floor cells, floor terms, newly broken previously satisfied floor edges, quantized floor excess. Lower wins at the first difference. Only an exact head tie reaches comfort and movement. Thus comfort cannot compensate for a detected new collision. A relative hard check is not an absolute feasibility certificate: objective.ts subtracts baseline BLOCK keys and unreachable openings, and select.ts:82 requires absolute baseline admissibility only for a candidate marked baseline. A non-baseline pose can inherit an existing geometric defect without paying that component. Upstream validation may exclude it; the selector alone cannot certify it.

Restrictions compare horizontal translation and yaw. A pure vertical displacement or a support-parent change is represented in pose identity but does not, by itself, trigger the locked-movement test. A valid alternative support can therefore matter even when geometric validation succeeds. These are code-path counterexamples, not observed benchmark incidents.

## 7. Normalization and calibration

graph/objective.config.ts gives primary families (view, dining, work, zones, bed access) weight 1, secondary families (coffee, support, bedside) 0.5, and extras 0. Tier weights are floor 1, comfort 1, aesthetic 0.25 and unplaced 1. Chains contribute one representative, chosen by non-ok status and registry precedence. Cells prevent a long table from dominating simply by summation, although the number of violating subjects still affects the higher-priority floor count. Max-plus-mean preserves one severe defect without making averages insensitive to other seats. Raw excess survives in the breakdown; saturation and 0.02 floor quantization can still tie severe defects. These constants are provisional. They were not adjusted for any result in this report.

## 8. Preservation and determinism

select.ts:120 anchors near ties at the minimum comfort cost in the best head set. The ordinary band is max(0.05, 2% of that minimum); a good baseline gets max(0.15, 5%). Other near ties use quantized movement, quantized comfort, then lexical ID. Anchoring at one minimum avoids non-transitive pairwise epsilon comparisons. Bad baselines do not receive the good-layout margin. If all head-tied options are unacceptable, an admissible baseline meeting the request and mandatory inventory may be retained with an explicit rationale. A request for change requires at least 0.25 m translation or 15 degrees yaw. This is a change detector; alone it cannot establish that the requested destination was reached.

Full-room evaluation counts standing functional defects; targeted scoring compares in-scope edges to their baseline and checks leakage outside targets and descendants. select.ts:37 sorts item IDs and rounds poses to four decimals; :224 merges matching hash IDs and sorts outputs. Tests cover repeated evaluation, six pool permutations, identical poses with multiple origins, and set selection versus comparison of the same two candidates. This supports determinism for a fixed pool and metadata. Time-limited candidate generation can supply different pools. Pose rounding and finite-width hashing are also assumptions about equivalence.

## 9. Candidate pool and intended relations

candidate-pool.ts:186 classifies moved, kept and pinned items as mandatory. Around :467 the pool adds baseline and legacy winner, deduplicates complete scenes, and can expand existing ranks. pipeline.ts:1274 and the single, mixed, joint, bedroom, kitchen and full-room routes supply available rest-solved candidates. Limits are 16 eager entries, three lazy solves, 16 traced candidates and eight traced terms. Lazy expansion replays cached semantic responses; missing replay data or time budget can prevent expansion. Later post-passes still matter. Some routes materialize a new pose with a legacy seating record and an origin note. A trace is not always an exact per-route reconstruction.

Every candidate is evaluated against the reference graph. There is a material exception to strict single-graph comparison: select.ts:378 also evaluates candidate-specific semantic graphs when provided and keeps the worse lexicographic key. This prevents evasion of reference penalties, but candidates can face different additional obligations. The post-review comparison recorded graph mismatches in 11 scenarios; only a-owner scored worse under its own graph. Geometric motion should not redefine intended membership. Distinct intended assignments should eventually be explicit alternatives with the same policy for comparing them. Deferred or ambiguous focal assignments are demoted, leaving uncertainty visible without imposing a speculative floor.

## 10. Flag and rollback

AI_GLOBAL_LAYOUT_SCORE accepts off (default), shadow and experimental; invalid values fail startup. Experimental is rejected in production configuration. Off uses legacy selection. Shadow can score observed eager candidates and emit a comparison while returning the legacy result. Experimental selects a complete candidate even without an observer. Traces contain graph and pose identities, origins, breakdowns, legacy comparison, rationale and timing. Official Phase 3 results below are controlled offline tests. No live chat-to-editor verification of Phase 3 was performed here.

## 11. Independent candidate-ranking evidence

The detailed paired observations in Appendix A use a separate quality gate and geometric measurements. They are independent of the objective's scalar display score, but share engine geometry and design standards. They are not an independent designer's assessment. Of 26 paired scenarios, six changed winner. Four reduced measured floor count, one reduced displacement with zero floors in both arms, and one worsened viewing angle and displacement.

* GOOD_START_FLOOR with legacy group flags off: 3 → 0 violations, all eight items retained, 4.672 → 0 m reported displacement, minimum pull-out 0.12 → 1.20 m, zone gap 0.029 → 1.431 m. Both have clear sight and zero blocks. This is the mandatory preservation case.
* Two tables: six → zero floor violations, ten items retained, but pull-out declined from 1.00 to 0.86 m. The aggregate win has a measurable cost.
* a-owner: generated rank 2 wins; main sofa angle worsens from 56.675° to 59.732°, distance changes from 2.983 to 1.921 m, displacement rises from 2.367 to 2.532 m. Both have two independent floor violations. The winner is marked NO_ACCEPTABLE_BEST with a floor warning. It is not a demonstrated improvement.

## 12. Placement evidence and scope

The exact scene has a table, four chairs, sofa, TV and stand, without rug or coffee table. Each arm retains eight physical items. Bad-start runs show a clear sight line, all items placed and zero independent floors with either selector. Neither demonstrates extra repair attributable to Phase 3. No paired scene records an inaccessible opening in either arm; this reachability measure does not establish comfortable width throughout a room. cl-4 retains only 0.587 m of separation. In several cases the legacy solution and baseline are the only available poses. Study, bedroom, ambiguous and unknown roles have deterministic coverage of varying depth; these results should not be extrapolated to arbitrary rooms or human preferences.

## 13. Regression verification

The final archived run (final2) recorded engine 8,944 passed, one failed, one skipped; API 4,763 passed; web 7,043 passed, three skipped. All three TypeScript checks and the engine build passed. Nineteen of twenty placement test files passed. objective-compare had 27 passing tests (26 paired rows); exact-scenario-7 had 151 passes plus ten expected failures. Expected failures document unmet behavior. Test evidence comprises synthetic engine tests and offline fixture/replay pipeline comparisons. It does not measure live LLM accuracy.

Rug test comparison: Phase 1 final, Phase 2 final and Phase 3 final2 all fail the same named a-capture-1 test with the same TypeError at test/placement-bench/scenes.ts:46, worldFor reading room from undefined. It fails before rug geometry, advice or on/off pose equality is measured. There is no observed worsening of the harness failure. Rug quality parity for that specific capture is **unverified**. A stable, resolvable capture fixture is needed before this test can answer the design question.

## 14. Performance investigation

The failing 1,652.55 ms benchmark builds synthetic building meshes, not a room layout. src/buildingPerfProxies.test.ts times buildingMeshes(buildingMassing(sb)) after a warm-up and uses the faster of two builds. The stress input is 50 units × eight levels, 32-vertex stacked profiles. Neither the test nor buildingMassing.ts has a Phase 3 diff. Its direct imports are geometry, polygons and scene-schema helpers; the timed call does not invoke the global objective.

On the same worktree, five sequential fresh single-worker invocations of the full perf file passed all three tests; suite durations were 4.54, 4.59, 4.74, 3.94 and 3.89 s. Three further isolated stress invocations passed with scale explicitly set to 1. To reproduce from packages/scene-engine:

```sh
for trial in 1 2 3; do
  PERF_BUDGET_SCALE=1 pnpm exec vitest run src/buildingPerfProxies.test.ts --maxWorkers=1 -t 'stress: 400'
done
```

A direct Node v26.13.1/tsx probe using the same geometry and warm-up procedure gave the following rounded milliseconds. Each round constructed a fresh fixture in the same process.

| Round | Timed builds | Minimum |
|---|---|---:|
| 1 | 673, 677 | 673 |
| 2 | 925, 836 | 836 |
| 3 | 690, 688 | 688 |
| 4 | 768, 760 | 760 |
| 5 | 709, 719 | 709 |

Median minimum was 709 ms against the original 1,500 ms budget. The full-suite miss is real, but isolated trials do not reproduce a sustained slowdown. Transient contention is consistent with these observations. No system-load telemetry for the original failure or matched before/after full-suite runs exists here to establish its precise cause; additional suite workload could indirectly contribute. Do not increase the threshold.

In the paired room benchmarks the selector cost ranged from 0.76 to 18.32 ms, distinct from total request latency. For example the floor-off pair took 40 → 48 ms, and a-small-bedroom 18 → 28 ms. Single paired timings do not establish a latency percentile or a uniform percentage overhead.

## 15. Remaining correctness risks

* **Optional items versus floors (confirmed ordering).** An extra optional item outranks clearing a known floor violation when earlier fields tie. select.test.ts explicitly asserts this policy. This can select an unacceptable furnished room over an otherwise functional one. A required item deserves stronger protection than an optional accent.
* **Required-item denominator (source-level risk).** objective.ts:168 intersects intrinsically unplaced IDs across solved candidates; :144–150 filters these IDs even out of required completeness. An infeasible request can yield an apparently complete reduced inventory. Preserve separate requested, intrinsically infeasible and achieved totals before presenting completeness.
* **Unmeasured intent and uncertainty.** A targeted object may move far enough in the wrong direction. Generic moved-to-reference preference is in the zero-weight extra family. Without another enforced relation or upstream filter, the objective cannot certify arrival. Similarly a room with no applicable weighted terms can have a perfect presentation score. Report coverage alongside quality.
* **Absolute safety and pose identity.** Current horizontal lock tests and relative hard issues have the limitations in section 6. A baseline with inherited defects must not create an exemption for a future full-room generator. Canonical pose hashes should not be treated as certificates of semantic equivalence.
* **Conflicting measurements.** Chain precedence suppresses duplicate defects but can suppress a more severe later term. The conservative reference/own-graph mechanism preserves the reference comparison for every candidate but does not create a common final objective for all. The a-owner outcome is direct evidence that the ranking can disagree with independent design measures. The other risks in this section describe paths admitted by the objective; they are not claims of observed user incidents.

## 16. Decisions requiring owner approval

Before changing behavior, decide whether optional completeness follows mandatory floors; whether all full-room contenders must pass absolute geometry, lock/parent and mandatory inventory checks; how to represent no coverage or an infeasible request; and whether distinct semantic assignments must compete as named alternatives. Determine when an explicit request for a different arrangement sets arrangeVariant. Calibrate comfort trade-offs against blind ratings including a-owner, and retain uncertainty around small screens and provisional furniture geometry. No thresholds or ranking semantics were changed for this report.

## 17. Phase 4 readiness and interface recommendation

Keep CandidateInput as a complete scene with origin, immutable assignment identity, validated geometry, required inventory and a faithful materializer. Keep prepareObjective, layoutObjectiveOf and selectLayout independently callable. Require a future search to supply alternative poses under one intended assignment; expose assignment changes as separate hypotheses. Compare the applied result after post-passes, preserving both geometric and semantic evidence. Add adversarial tests for the risks above before allowing a new generator to optimize this objective. Retain GOOD_START_FLOOR, two-tables and a-owner as independent acceptance cases. Require evidence for bad-start improvement and independent design ratings before promotion. The measurable preservation benefit justifies further offline research. Safety, comparable intent and candidate coverage are conditions for rollout. Phase 4 has not started.

## Appendix A. Offline paired measurements

The following table is transcribed from the saved objective-compare run. “Floor” counts independent functional violations. Distances, pull-out, separation and displacement use metres. Parentheses after displacement count moved objects. Flags on/off in scenario names describe the legacy group configuration, with both selectors evaluated within each configuration.
| scenario | legacy | experimental | better | worse | why | score ms |
|---|---|---|---|---|---|---|
| ex7-good-on | floor 0 / view 0deg 2.101m / sight true / pull 1.2 / sep 1.781 / placed 8 / blocks 0 / disp 1.563m (6) / 1309ms | floor 0 / view 0deg 2.101m / sight true / pull 1.2 / sep 1.781 / placed 8 / blocks 0 / disp 1.563m (6) / 1251ms | - | - | LEGACY_BEST_IN_POOL:comfort | 12.96 |
| ex7-good-off | floor 6 / view 5.319deg 1.48m / sight true / pull 0.1 / sep 0.112 / placed 8 / blocks 0 / disp 5.025m (8) / 37ms | floor 0 / view 0deg 3.694m / sight true / pull 1.2 / sep 1.562 / placed 8 / blocks 0 / disp 0m (0) / 44ms | gateFloor, viewAngle, pullOut, separation, displacement | - | CHANGED:floor | 4.52 |
| ex7-bad-on | floor 0 / view 13.611deg 1.946m / sight true / pull 1.2 / sep 1.014 / placed 8 / blocks 0 / disp 3.701m (8) / 1299ms | floor 0 / view 13.611deg 1.946m / sight true / pull 1.2 / sep 1.014 / placed 8 / blocks 0 / disp 3.701m (8) / 1325ms | - | - | LEGACY_BEST_IN_POOL:comfort | 7.95 |
| ex7-bad-off | floor 0 / view 0deg 2.051m / sight true / pull 1.12 / sep 0.767 / placed 8 / blocks 0 / disp 4.482m (8) / 38ms | floor 0 / view 0deg 2.051m / sight true / pull 1.12 / sep 0.767 / placed 8 / blocks 0 / disp 4.482m (8) / 45ms | - | - | NO_ALTERNATIVE_IN_POOL (only the legacy winner and the baseline; Phase 4: solver variants) | 4.41 |
| ex7-floor-on | floor 0 / view 0deg 2.252m / sight true / pull 1.2 / sep 1.431 / placed 8 / blocks 0 / disp 0m (0) / 372ms | floor 0 / view 0deg 2.252m / sight true / pull 1.2 / sep 1.431 / placed 8 / blocks 0 / disp 0m (0) / 377ms | - | - | LEGACY_BEST_IN_POOL:floor | 5.66 |
| ex7-floor-off | floor 3 / view 0deg 1.551m / sight true / pull 0.12 / sep 0.029 / placed 8 / blocks 0 / disp 4.672m (8) / 40ms | floor 0 / view 0deg 2.252m / sight true / pull 1.2 / sep 1.431 / placed 8 / blocks 0 / disp 0m (0) / 48ms | gateFloor, gateComfort, pullOut, separation, displacement | - | CHANGED:floor | 4.51 |
| ex7-floor-tv65-on | floor 0 / view 0deg 2.78m / sight true / pull 1.2 / sep 1.786 / placed 8 / blocks 0 / disp 0.528m (6) / 1254ms | floor 0 / view 0deg 2.78m / sight true / pull 1.2 / sep 1.786 / placed 8 / blocks 0 / disp 0.528m (6) / 1262ms | - | - | LEGACY_BEST_IN_POOL:comfort | 6.78 |
| ex7-floor-tv65-off | floor 4 / view 0deg 1.58m / sight true / pull 0.12 / sep 0.029 / placed 8 / blocks 0 / disp 4.672m (8) / 41ms | floor 0 / view 0deg 2.281m / sight true / pull 1.2 / sep 1.431 / placed 8 / blocks 0 / disp 0m (0) / 49ms | gateFloor, pullOut, separation, displacement | - | CHANGED:floor | 4.48 |
| cl-1 | floor 0 / view 0deg 2.314m / sight true / pull - / sep - / placed 6 / blocks 0 / disp - / 298ms | floor 0 / view 0deg 2.314m / sight true / pull - / sep - / placed 6 / blocks 0 / disp - / 301ms | - | - | LEGACY_BEST_IN_POOL:floor | 2.74 |
| cl-2 | floor 2 / view 0deg 2.061m / sight true / pull 0.72 / sep 1.357 / placed 10 / blocks 0 / disp - / 99ms | floor 2 / view 0deg 2.061m / sight true / pull 0.72 / sep 1.357 / placed 10 / blocks 0 / disp - / 97ms | - | - | NO_ALTERNATIVE_IN_POOL (only the legacy winner and the baseline; Phase 4: solver variants) | 2.65 |
| cl-3 | floor 0 / view -deg -m / sight - / pull 1.2 / sep - / placed 5 / blocks 0 / disp - / 23ms | floor 0 / view -deg -m / sight - / pull 1.2 / sep - / placed 5 / blocks 0 / disp - / 27ms | - | - | NO_ALTERNATIVE_IN_POOL (only the legacy winner and the baseline; Phase 4: solver variants) | 2.33 |
| cl-4 | floor 1 / view 0deg 2.061m / sight true / pull 0 / sep 0.587 / placed 10 / blocks 0 / disp - / 41ms | floor 1 / view 0deg 2.061m / sight true / pull 0 / sep 0.587 / placed 10 / blocks 0 / disp - / 47ms | - | - | NO_ALTERNATIVE_IN_POOL (only the legacy winner and the baseline; Phase 4: solver variants) | 3.72 |
| cl-5 | floor 0 / view -deg -m / sight - / pull 1.2 / sep 1.374 / placed 6 / blocks 0 / disp 5.556m (5) / 1044ms | floor 0 / view -deg -m / sight - / pull 1.2 / sep 1.374 / placed 6 / blocks 0 / disp 5.556m (5) / 1044ms | - | - | NO_ALTERNATIVE_IN_POOL (only the legacy winner and the baseline; Phase 4: solver variants) | 4.1 |
| cl-6 | floor 0 / view -deg -m / sight - / pull - / sep - / placed 4 / blocks 0 / disp - / 29ms | floor 0 / view -deg -m / sight - / pull - / sep - / placed 4 / blocks 0 / disp - / 32ms | - | - | NO_ALTERNATIVE_IN_POOL (only the legacy winner and the baseline; Phase 4: solver variants) | 2.66 |
| cl-7 | floor 0 / view 0deg 1.575m / sight true / pull - / sep - / placed 4 / blocks 0 / disp - / 89ms | floor 0 / view 0deg 1.575m / sight true / pull - / sep - / placed 4 / blocks 0 / disp - / 91ms | - | - | LEGACY_BEST_IN_POOL:floor | 1.63 |
| cl-8 | floor 0 / view -deg -m / sight - / pull - / sep - / placed 2 / blocks 0 / disp - / 11ms | floor 0 / view -deg -m / sight - / pull - / sep - / placed 2 / blocks 0 / disp - / 12ms | - | - | NO_ALTERNATIVE_IN_POOL (only the legacy winner and the baseline; Phase 4: solver variants) | 0.76 |
| cl-9b | floor 1 / view 41.927deg 2.606m / sight true / pull - / sep - / placed 3 / blocks 0 / disp 2.363m (1) / 15ms | floor 1 / view 41.927deg 2.606m / sight true / pull - / sep - / placed 3 / blocks 0 / disp 2.363m (1) / 19ms | - | - | NO_ALTERNATIVE_IN_POOL (only the legacy winner and the baseline; Phase 4: solver variants) | 2.14 |
| cl-10 | floor 0 / view 0deg 2.734m / sight true / pull 1.2 / sep 1.809 / placed 10 / blocks 0 / disp 1.689m (8) / 1608ms | floor 0 / view 0deg 2.734m / sight true / pull 1.2 / sep 1.809 / placed 10 / blocks 0 / disp 1.689m (8) / 1578ms | - | - | LEGACY_BEST_IN_POOL:floor | 8.54 |
| two-tables | floor 6 / view -deg -m / sight - / pull 1 / sep - / placed 10 / blocks 0 / disp 2.325m (10) / 47ms | floor 0 / view -deg -m / sight - / pull 0.86 / sep - / placed 10 / blocks 0 / disp 0m (0) / 57ms | gateFloor, displacement | pullOut | CHANGED:displacement | 6.04 |
| a-bedroom | floor 0 / view -deg -m / sight - / pull - / sep - / placed 4 / blocks 0 / disp 0m (0) / 40ms | floor 0 / view -deg -m / sight - / pull - / sep - / placed 4 / blocks 0 / disp 0m (0) / 55ms | - | - | LEGACY_BEST_IN_POOL:displacement | 8.51 |
| a-small-bedroom | floor 0 / view -deg -m / sight - / pull - / sep - / placed 3 / blocks 0 / disp 2.35m (3) / 18ms | floor 0 / view -deg -m / sight - / pull - / sep - / placed 3 / blocks 0 / disp 2.35m (3) / 28ms | - | - | NO_ALTERNATIVE_IN_POOL (only the legacy winner and the baseline; Phase 4: solver variants) | 6.18 |
| a-irregular | floor 0 / view 0deg 1.639m / sight true / pull - / sep - / placed 5 / blocks 0 / disp 3.374m (5) / 324ms | floor 0 / view 0deg 1.639m / sight true / pull - / sep - / placed 5 / blocks 0 / disp 3.374m (5) / 324ms | - | - | NO_ALTERNATIVE_IN_POOL (only the legacy winner and the baseline; Phase 4: solver variants) | 3.4 |
| b-irregular | floor 0 / view 0deg 1.639m / sight true / pull - / sep - / placed 5 / blocks 0 / disp - / 229ms | floor 0 / view 0deg 1.639m / sight true / pull - / sep - / placed 5 / blocks 0 / disp - / 214ms | - | - | NO_ALTERNATIVE_IN_POOL (only the legacy winner and the baseline; Phase 4: solver variants) | 2.15 |
| a-dining-office | floor 0 / view -deg -m / sight - / pull 1.2 / sep - / placed 6 / blocks 0 / disp 1.303m (1) / 387ms | floor 0 / view -deg -m / sight - / pull 1.2 / sep - / placed 6 / blocks 0 / disp 0m (0) / 381ms | displacement | - | CHANGED:displacement | 4.75 |
| a-owner | floor 2 / view 56.675deg 2.983m / sight true / pull - / sep - / placed 7 / blocks 0 / disp 2.367m (5) / 532ms | floor 2 / view 59.732deg 1.921m / sight true / pull - / sep - / placed 7 / blocks 0 / disp 2.532m (5) / 523ms | - | viewAngle, displacement | CHANGED:floor | 18.32 |
| s31-3 | floor 0 / view 0deg 2.186m / sight true / pull 1.2 / sep 0.685 / placed 15 / blocks 0 / disp - / 1923ms | floor 0 / view 0deg 2.186m / sight true / pull 1.2 / sep 0.685 / placed 15 / blocks 0 / disp - / 1846ms | - | - | LEGACY_BEST_IN_POOL:completeness | 4.61 |

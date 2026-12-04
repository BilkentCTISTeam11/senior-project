# Renoda Phase 4 implementation report

## 1. Executive summary and verdict

**CONDITIONAL GO for opt-in development and offline evaluation. NO-GO for production selection.** Renoda now generates alternative complete rooms from the intended relationship graph, tests their geometry and ranks them alongside the earlier solver's results. The clearest improvement is in rooms where an available placement had put two activity areas too close together. The clearest remaining gap is task-specific usable space. A layout can pass the floor checks while leaving much less room to pull a work chair out.

The comparison covers 28 matched cases, including variants of the same eight-object room. Its unit of observation is a scene/configuration pair. This is evidence of improvements on particular layouts, not a professional rating or a population estimate. The baseline for this work is the reviewed local Phase 3 checkpoint `88b09c1f`. Phase 4 remains uncommitted for review.

## 2. Correctness prerequisites and adversarial verification

| Failure mode | Implemented behavior and evidence |
|---|---|
| Optional inventory could outweigh a serious functional violation | The integer head in `packages/scene-engine/src/layout/graph/select.ts:55` orders geometry, restrictions, request satisfaction, required misses, floor violations, then optional misses. The anchored comfort near-tie and displacement comparison follow. Tests compare conflicting candidate pairs directly. |
| All candidates omitted the same requested item | `prepareObjective` and `layoutObjectiveOf` keep required IDs in the denominator. A missing upright item taller than the ceiling has a geometric impossibility certificate. Other unresolved missing items are reported as not found. Retried instances cease to count as missing only when present in an evaluated scene. |
| Inherited defects or changed locked poses could appear acceptable | Full-room ranking includes absolute solver-unsafe conditions and unreachable openings. Scoped moves can inherit unrelated baseline issues. Checks cover horizontal and vertical position, yaw, anchor, wall, support parent, run/offset, host and slot. Losing a baseline item is invalid. The final API check can be stricter than the scoped ranking. |
| Moving an object anywhere could fulfil a destination request | Structured arrangement variants travel through chat, card, DTO and proposal. A generic logical rearrangement permits preserving the input. For a targeted request, the shared intent evaluator measures supported destination fields and checks the explicit reference when present. An absent destination without a usable reference stays unresolved. A test places a chair near its reference but facing the wrong direction. |
| No weighted evidence could yield a perfect presentation score | Coverage reports measured terms, unknown IDs, unresolved assignments and missing/infeasible IDs. Outcomes distinguish acceptable, partial, unresolved and infeasible. Zero measured weight yields presentation score zero. |
| Candidates could evade obligations by changing assignment | Candidates share the same prepared graph, bound subjects and reference assignment. Other graph hashes are diagnostic hypotheses. A chain contributes its most severe applicable violation, then its largest magnitude, with stable tie-breaking. A rotated sofa still answers for its intended focal object. |

Prerequisites were checked before search implementation (204 engine, 192 API and 121 web checks, followed by a 26-case control comparison). A subsequent independent benchmark found a further safety gap: search initially admitted editor-level overlap warnings in cl-3 and cl-6. The solver already treated these as unsafe. The objective and search now reuse its unsafe-code policy and cross-anchor volume checks, including the existing tucked-chair, rug and recessed-support semantics. The final experimental API response also checks safety after restoration and normalization. Regressions cover the editor-warning/solver-rejection distinction and the benchmark's combined physical-safety/access check. An unsafe baseline is excluded when a safe alternative exists. If every option is unsafe, their defects remain comparable and the experimental API rejects an unsafe final scene.

Historical controls: the original `a-capture-1` rug poses and catalogue were recovered from `ai31-c2-on`. The stable fixture in `apps/api/test/placement-bench/capture-rug.json` reproduces the historical 0.205 m deficit. The modern replay has 23 pieces and five different poses. Separate assertions cover the recording and modern replay. The historical building-performance threshold remains 1,500 ms. The Phase 3 report retains both the original timing failure and the isolated repetitions.

## 3. Architecture

```text
proposal intent, baseline, scope and inventory
  -> existing solver and specialized generators -> pool of complete candidates
  -> fixed relationship graph + corrected global selection -> search seed
  -> zone plans -> group pose variants -> diverse beam -> local improvement
  -> bounded offers of complete scenes -> same global selector
  -> materialize winner -> final API validation -> editor preview/apply/undo
```

The search port is `optimizeLayout(request: OptimizationRequest): OptimizationResult` in `packages/scene-engine/src/layout/search/optimizer.ts:27,148`. The request contains the seed, graph, objective context, preservation policy, eligible missing instances, operation budget and optional absolute deadline. The result contains candidate scenes and statistics. No search state depends on an LLM response generated for an individual candidate.

## 4. Functional zone planning

`search/zones.ts:13` (`zonePlans`) starts with graph group membership, closes over support descendants and admits remaining floor roots as singleton groups. Fixed anchors and larger footprint estimates take precedence. The seed configuration is one plan. Further plans score 5 × 5 cell centres inside the actual polygon by clearance from boundaries, structural and fixed obstacles, opening centres and previously reserved group centres. Reservations use a radius derived from footprint area. An alternative first centre can change the allocations of all subsequent groups. Groups may have overlapping use zones. Final validation decides whether the physical scene fits.

This supports more than two groups and concave polygons. It approximates clearances and entrances during planning. It does not model a cabinet door sweep or solve an exact free-space partition. Narrow pockets between the sample points can be missed.

## 5. Relationship-driven candidate generation

`search/poses.ts:33,59,170` (`aroundSlots`, `relationLinks`, `groupVariants`) translate bound generation templates into relative poses. The primitives include mirrored side slots, facing at a measured distance, relative or centred alignment, wall slots using actual segment normals and interior floor slots. Member offsets compose and invert as planar rigid transforms. Row capacity comes from dimensions and design-standard chair spacing; the same slot code can serve a work chair and a dining group of varying size. Where measured geometry is unavailable the existing tuck and viewing-distance heuristics still apply.

Groups can move around a fixed anchor. Support descendants move with their host; independent moves that would detach them are refused. The search may retry selected missing floor or surface items using their actual dimensions and supported anchor. It uses the existing surface placement routine for a supported guest. Existing fit, validation and walkway code remains authoritative. The generator implements a subset of graph primitives: it cannot translate every evaluable edge into a pose, nor resolve an unknown catalogue role just by moving the item.

## 6. Beam search and complexity

`partialRank` (optimizer.ts:100) evaluates settled objects and their evaluable relationships. It orders by unsafe geometry, distinct floor-violation chains, their excess, soft penalties and deviation from the zone centre. Unscheduled furniture does not incur a missing-inventory penalty. `diverse` (:122) retains distinct plan/anchor-position/quarter-turn bins before filling remaining places; pose and plan IDs break ties. A retained state is also materialized with the remaining seed poses so a deadline can leave a usable complete incumbent.

With depth G, beam width W, plans Z and up to V variants per group/anchor seed, the uncapped expansion count is on the order of (Z + GW)V. Unique partial evaluations and complete evaluations have separate hard operation caps. Validation and edge evaluation cost depend on the furniture, graph size and walkway raster. The finite beam can discard a feasible branch. Alternative plans, mirrored slots, retained incumbents and multiple local starts provide bounded recovery. Exhausting this search does not prove the room impossible.

## 7. Local optimization

`transform`, `swapCentres` and the local loop in `search/optimizer.ts` explore translations, quarter-turn rotations, group swaps, alternative anchoring and relationship-driven member repositioning. Up to two complete incumbents start a pass. Translation steps are 0.25 m divided by the one-based pass number. Every offer is deduplicated by pose identity, evaluated in the whole room and retained only within the bounded best set. Support trees and movement restrictions apply during both generation and comparison. Local search can improve circulation indirectly through validated trial moves; it has no continuous gradient or dedicated storage-access optimizer.

## 8. Budgets and calibration

| Profile | Zone plans | Beam | Variants | Expansions | Complete evaluations | Local passes |
|---|---:|---:|---:|---:|---:|---:|
| Compact | 2 | 2 | 4 | 48 | 12 | 1 |
| Default | 3 | 4 | 8 | 144 | 36 | 2 |
| Wide | 4 | 6 | 12 | 240 | 72 | 3 |

The engine also clamps configuration overrides. The benchmark sweep warms each profile once and measures three repetitions on each of three fixtures. Default width is a provisional compromise between diversity and cost. The deadline is shared with the proposal and capped at two seconds of optional search. The engine checks it between operations. A validation or primitive already in flight can overrun that check. A worker/queue refusal or expired optional budget leaves the completed pre-search result available. Determinism is tested under identical operation budgets; varying deadline truncation can yield different pools.

## 9. Global selection and final validation

`apps/api/src/ai/propose/candidate-pool.ts:489` prepares the reference graph, ranks existing candidates and offers the winner as seed. Search candidates join the same final comparison with the baseline, L1, specialized group and available fallback candidates. Each scored entry represents a complete room, even if some requested inventory remains missing. Floor severity precedes optional inventory. Comfort is aggregated by family/group with duplicate chains collapsed. Movement decides near-ties, with a margin for a good baseline. Graph-only preferences retain the approved calibration.

`pipeline.ts:763,836,861,1281` connects the pool to the actual proposal. A newly generated winner bypasses the subsequent furniture-moving accent passes. Existing-route winners retain their own materialization path. The API checks the normalized response after applying finishes and restoring targeted locks, records the final pose ID, and surfaces unresolved intent, quality-floor, required-item and coverage warnings. The pose ID includes rounded geometry and support bindings; equal IDs do not certify equality of unrelated proposal metadata. The editor replay separately compares scene objects.

## 10. Flags, execution and rollback

`apps/api/src/config/env.schema.ts:266,299` validates `AI_HIERARCHICAL_LAYOUT=off|shadow|experimental`; the default is off and production startup rejects experimental. Off preserves the configured legacy or global route. Shadow can build a diagnostic candidate pool while retaining the pre-search placement. With both selection systems in pure shadow, no observer means no diagnostic pool. Experimental permits the global selector to use the new offers and works without an observer. Set hierarchical search to off to remove those offers. The independently configured global selector then controls selection.

`apps/api/src/ai/propose/solver-runner.ts:72` dispatches through the existing worker pool and supports inline execution. Statistics include graph hash, seed/winner/final IDs, distinct poses, beam diversity, evaluations, deadline/budget exhaustion and runtime. Production settings were untouched; the owner's quality-floor shadow and relations-context-off decisions stand.

## 11. Matched benchmark and placement results

A is original placement. B is corrected Phase 3 selection over existing candidates. C enables Phase 4 generation on the same semantic inputs. B is an executable control on this working tree; the archived Phase 3 binary can differ. Bench measurements use full-scene validation, the independent functional quality evaluator and physical measurements such as chair pull-out and centre-to-target viewing angle. These share geometry and design standards with the engine; they do not use the new objective's presentation score.

| Matched measure | A · legacy | B · corrected selector | C · new search |
|---|---:|---:|---:|
| Completed comparisons | 28 | 28 | 28 |
| Non-ceiling items in final scenes, summed | 189 | 189 | 189 |
| Reported unplaced / lost initial items | 0 / 0 | 0 / 0 | 0 / 0 |
| Independent minimum-functional violations | 26 | 7 | 3 |
| Independent comfort violations | 17 | 15 | 5 |
| Cases with a validator block, blocked opening or validator overlap | 0 | 0 | 0 |

C returned a pose different from its B seed in **17/28** cases. The selected and actual final pose IDs agreed in **28/28**. The number of changed scenes is not the number of improved scenes. The independent composite opening/access check (which also tests for new physical overlaps and boundary violations) passed all final C cases. Earlier search output failed that check on cl-3 and cl-6; the final run includes the safety correction described in §2.

| Case | Independent result, B → C | Interpretation |
|---|---|---|
| Eight items, bad start, group rules on | Sofa facing error 13.611° → 8.039°; viewing distance 1.946 → 1.884 m; group gap 1.014 → 1.039 m | Improved facing. Eight items, supported TV, clear sight line and 1.20 m chair pull-out in both. |
| Same bad start, group rules off | Group gap 0.767 → 1.223 m; minimum pull-out 1.12 → 1.20 m; viewing distance 2.051 → 2.134 m | New candidate opened the space between activities. Zero-degree facing error in both. |
| GOOD_START_FLOOR and two-tables | No movement and zero independent floor violations in the original screen-size floor fixture under either group-rule setting, and in two-tables | Preserves the designated good layout and two separate dining groups. |
| cl-2 / cl-4 | cl-2 minimum pull-out 0.72 → 1.20 m, floor violations 2 → 0. cl-4 group separation 0.587 → 0.991 m, floor violations 1 → 0 | Independent gains. A chair-clearance ray on cl-4 still measures zero; the group-separation result does not resolve that chair. |
| cl-6 / s31-3 | Storage-front ray 0.30 → 1.20 m in cl-6. Living–dining gap 0.685 → 0.935 m in s31-3 | cl-6 originally regressed to zero with the incomplete collision check. The corrected selection improves both access and geometry. |
| a-owner | Sofa facing error A 56.675°, historical Phase 3 59.732°, corrected B 44.624°, C 0°. Two independent floor violations remain in C | C resolves the measured sight-line issue but leaves coffee-table gaps for two seats. The graph accepts a case the independent evaluator still flags. |
| cl-9b, scoped sofa move | Main sofa-to-screen error unchanged at 41.927°; the graph's bound focal measurement is 45.577° | The final trace marks the facing floor unresolved. Changing a nearby locked item was outside the request. |
| Held-out study-guest / reading-work-dining | Work-chair pull-out 1.20 → 0.68 m / 1.20 → 0.94 m. In the L-shaped mixed room, group separation 0.025 → 1.816 m and one fewer floor violation | The context-specific trade-off is visible on measures the objective itself does not prioritize. |

**Other adverse changes.** In cl-8 work-chair pull-out fell from 1.20 to 0.48 m. In cl-1/cl-7 frontal TV angle rose from 0° to 4.859°/9.665°. In ex7-good-off B retained the input, whereas C moved an item up to 1.58 m and added 5.174° of viewing error. In the 65-inch floor fixture with group rules off, maximum movement rose from zero to 1.463 m while group separation fell from 1.431 to 1.326 m. Maximum rotation reached 180° in both eight-item bad-start variants and in study-guest. Maximum displacement rose from 2.034 to 3.029 m in a-owner and from 3.943 to 5.219 m in reading-work-dining. These costs matter even when the shared objective prefers C. The [raw comparison](docs/tasks/ai/phase4-evidence/comparison.json) includes arm-by-arm values and traces for every case. A null measurement denotes inapplicability or absence of a measurement, not successful satisfaction.

## 12. Visual comparisons

[Open the local blind review sheet](docs/tasks/ai/phase4-evidence/blind-plans.html). It contains three plans per case, 84 in total, rendered with the same catalogue dimensions, scale and orientation for that room. A seeded hash permutes the three arms separately per case. The letters in the sheet are anonymous positions. Keep the [assignment key](docs/tasks/ai/phase4-evidence/review-key.json) away from raters until their choices and reasons have been recorded. No independent human evaluation has taken place.

## 13. Generalization

The engine fixtures include two tables, multiple seating groups and focals, a separate reading corner, study, bedroom, unknown items, locks, targeted moves and missing/unplaceable inventory. A reversed study chair has a dedicated direction-repair regression. Phase 4 also exercised two additional mixed-use API fixtures outside the budget calibration set: a 5.6 × 6.8 m guest bedroom with a desk, and an L-shaped reading/work/dining room. The latter gained group separation while losing desk-chair pull-out. These tests demonstrate reuse of placement primitives across combinations. They do not establish performance on arbitrary catalogues, arbitrary concavities or unseen relationship assignments.

## 14. Performance

| Elapsed time, ms | Median | p95 (nearest rank) | Maximum |
|---|---:|---:|---:|
| A · whole offline proposal | 86 | 1,655 | 1,929 |
| B · whole offline proposal | 90.5 | 1,607 | 1,896 |
| C · whole offline proposal | 290.5 | 1,800 | 2,127 |
| Search operation within C | 151.44 | 237.30 | 362.62 |

Median of the **paired** C−B proposal differences was **+155.5 ms**. Across 28 cases, 27 reached the complete evaluation limit and the median maximum beam diversity was four bins. Timings include catalogue/pipeline test harness overhead and exclude model network latency. Each matched proposal contributes one timing observation per arm. This is an engineering benchmark on one machine, not a service p95 estimate.

The three repeated engine trials per profile yield median compact/default/wide search times of **63/161/292 ms** for the poor eight-item layout, **7/16/25 ms** for the study, and **8/24/40 ms** for multiple seating groups. The corresponding diversity counts were **2/4/6**, **1/2/2**, and **2/4/6**. Each scene/profile produced one winner ID across its three measured runs; all had zero independent floor/comfort violations on these microfixtures. The wider profile supplies more alternatives at a measurable cost. The sweep does not establish that the wider layouts are more desirable. [Calibration samples](docs/tasks/ai/phase4-evidence/budget-sweep.json)

## 15. Regression and application verification

| Verification | Result |
|---|---|
| Engine objective, selector, search and solver after the safety correction | 198 passed |
| Full scene engine, final rerun | 8,965 passed, one skipped, including the original building-performance suite at its unchanged threshold |
| Full API | 4,764 passed, 285 files |
| Placement bench (standard run) | 358 passed, 13 expected failures in the legacy acceptance/checklist coverage |
| Three-arm evidence run with the two additional held-out cases | 29 passed, including the dedicated good-start acceptance assertion |
| Full web regression during implementation | 7,046 passed, three skipped; final worker-fixture/editor and chat-hook rerun 115 passed |
| Type checking | Scene engine and API passed after rebuilding; web app type check passed during integration |
| Real Chromium replay | Browser 158.0.8127.91 loaded the production stores; preview and apply selected c:190840fd, all eight items present, single undo restored the input |

A prior API run exposed three integration/assertion failures which were corrected before the full green run. An engine regression initially failed on the reading-corner preservation case: all candidates inherited unsafe geometry and the baseline was being excluded even when there was no safe alternative. The selector now compares residual defects in that case; returning an unsafe scene as a successful experimental proposal is independently blocked. The item-dimension guard also caught two renamed catalogue accesses after extracting the existing volume check. Its reviewed entries were updated without adding an exception class. The independent benchmark assertions were strengthened to check new physical safety failures.

Reproduction from the worktree root, using repository dependencies:

```sh
pnpm --filter @keyif/scene-engine build
cd apps/api
PHASE4_EVIDENCE_DIR=../../out/phase4-review OBJECTIVE_COMPARE_DIR=../../out/phase4-control pnpm exec vitest run -c test/placement-bench/vitest.config.ts test/placement-bench/objective-compare.spec.ts
pnpm exec vitest run -c test/placement-bench/vitest.config.ts test/placement-bench/hierarchical-layout.spec.ts
pnpm exec tsx ../../packages/scene-engine/scripts/search-budget.ts ../../out/phase4-review/budget-sweep.json
```

The exact-room pipeline replays the archived/reconstructed semantic response shapes. Other API fixtures use scripted relations and an in-memory catalogue. A real Node worker returns the eight-piece candidate through the production proposal pipeline. The serialized proposal feeds the web editor test in `apps/web/src/editor/ai/ai.store.test.ts:72`: preview identity, apply, and one-step undo are checked using the editor stores with mocked transport. The chat hook tests separately exercise warnings and placement outcomes. In a real headless Chrome session, the harness bundled the production editor stores, intercepted all HTTP and replayed the worker proposal through the browser's actual fetch client. It checked the request, preview candidate ID, application of all eight items, acceptance request and exact undo. Run from `apps/web` with `CHROME_CHANNEL=chrome node e2e/harness/phase4-replay.mjs` (omit the channel to use an installed Playwright Chromium). This was browser execution of the application state transitions; rendered chat controls, 3D canvas interaction, authenticated persistence and live semantic interpretation remain unverified.

## 16. Limitations and unresolved functionality

- Bounding geometry and pull-out rays cannot verify mesh intersections at legs and armrests. The approved chair-tuck heuristic remains provisional. The visibility check measures a segment and dining-footprint interference, not a full volumetric view from every seat.
- Missing inventory recovery starts after catalogue selection and applies to retryable geometric failures for floor and surface items. A total legacy solve failure can prevent search from starting. Unsupported wall, ceiling, installed joinery or composition placements are not generically rebuilt.
- The intended graph stays fixed for comparable candidates. An incorrect semantic binding can therefore bias every candidate. Alternative assignment hypotheses remain diagnostic.
- The search can move an otherwise adequate object for an improvement elsewhere. Work-chair usability, storage access, unnecessary displacement and independent-vs-graph disagreements require further review. There is no calibrated human score for those trade-offs.
- Bounded candidate generation, coarse zone sampling and limited yaw choices can miss feasible poses. Existing decisions that preserve unrelated pre-existing defects during scoped changes do not authorize an unsafe new placement. Some checks at the final API boundary may conservatively withhold a scoped result.
- Operation budgets are reproducible. Interactive latency on other hardware, simultaneous production requests and deadline-induced selection variability remain unmeasured.

## 17. Bounded live-model verification plan (requires owner approval)

Use four fixed scenes: floor-passing mixed room, poor mixed room, a targeted move with locked neighbours, and a study with a tight access lane. Freeze model, prompts, catalogue, baseline, token limits and flags. Capture one semantic response per trial and replay it through A/B/C so placement differences have the same input. Allow at most two trials per scene, eight paid requests including retries, and a proposed total limit of US$1. Confirm the actual worst-case reservation fits the approved limit before each call. Record tokens, spend, inferred relations, geometry, intent and latency separately. Stop on either cap. Rendered UI and authenticated persistence checks, as well as blind human judgments, can be performed independently of this spend. No paid calls were made in Phase 4.

## 18. Production readiness and review handoff

Keep experimental selection limited to controlled development. Before any rollout, collect blind ratings, agree on acceptable work-seat and storage-access evidence, verify candidate identity and undo through an authenticated browser against saved designs, and measure worker latency under representative concurrent load. Review adverse cases alongside the favorable ones. The local Phase 3 checkpoint provides rollback context. The Phase 4 changes, evidence and progress ledger await owner review.

# Renoda S1.1: targeted intent reliability

Date: 2026-12-04. Branch `feat/ai-design-rules`, on top of `45faa623`. The work is uncommitted; nothing was pushed and no production flag was changed.

**Evidence:**
- deterministic engine and API tests;
- a replay of the archived capture through the real pipeline, with scripted model answers.

No paid or live model calls were made, so the end-to-end UI path is not verified.

## 1. Existing functionality reused
Most of S1.1 was already implemented in the uncommitted tree before this session. It was kept as is and backed up before any edit. This session's changes are listed in section 2.

**Structured destination contract** (`packages/scene-engine/src/layout/relations.ts`, `DestinationSchema`):

| Clause | Meaning |
|---|---|
| `closer` | move toward the reference |
| `farther` | move away from the reference |
| `near` | proximity to the reference |
| `distance{distanceM}` | absolute footprint gap |
| `displacement{distanceM, direction?: toward\|away, referenceId?}` | move by a distance, optionally toward or away from a reference |
| `between{referenceId, otherReferenceId}` | between two objects |

Existing `centeredOn` zone and item clauses are reused.

**Parsing:** `apps/api/src/ai/propose/stages/relations.ts` `parseDestinations`. It keeps the valid clauses when a sibling clause is malformed.

**Compatibility fallback:** `comparativeMoveOf` in `targeted-move.ts`, applied in `pipeline.ts` around line 2452. When the answer has no destination but a reference was resolved, it reads closer or farther from the user's wording:
- Turkish: `yaklaştır`, `daha yakın`, `uzaklaştır`, `daha uzak`
- English: `closer`, `nearer`, `farther`, `away from`

A brief that states a number is left to the model.

**Evaluation against baseline geometry:** `packages/scene-engine/src/layout/graph/intent.ts`, `evaluateDestination`.
- `closer` and `farther` need at least 5 mm of footprint-gap progress, measured against the start (`TARGET_PROGRESS_M`).
- There is no absolute 0.60 m requirement. `near` keeps its own ≤ 0.60 m proximity standard.
- Absolute distances are checked to ±0.015 m.
- Displacement is checked along and across the reference axis.
- A target beyond the room diagonal is reported as infeasible.

**Candidate generation:** `destinationOffsets` produces reference-directed translations from the start pose:
- `closer`, `farther`, `near`: steps of 2.5, 5, 10, 15, 25 and 50 cm;
- exact deltas for `distance` and `displacement`;
- 25, 50 and 75 % points for `between`;
- the zone or item centre for `centeredOn`.

**Objective:** `graph/objective.ts`, `requestUnmet` codes `INFEASIBLE_DESTINATION`, `UNSUPPORTED_DESTINATION`, `REFERENCE_UNSATISFIED` and `TARGET_NOT_MOVED`. The generic 0.25 m / 15° "changed" threshold no longer applies to targeted moves.

**User reporting:** response warnings `LAYOUT_INTENT_INFEASIBLE`, `_UNSUPPORTED`, `_PARTIAL` and `_UNRESOLVED`, mapped to distinct Turkish and English chat messages in `useChatPlacement.tsx`. Locked objects stay protected by `enforceTargetedLock`.

## 2. Changes and decisions in this session

1. **An implicit proximity requirement no longer overrides an explicit request**: `graph/intent.ts`, new `hasExplicitPosition` around line 92, used at line 179.
   - Before, a server-resolved reference always added `near(reference)` (≤ 0.60 m) unless a `destination` clause was present. A zone-centering answer therefore became unsatisfiable.
   - This was the mechanism behind the capture's `NO_ACCEPTABLE_BEST`; the comparative fallback had only hidden it for "closer" briefs.
   - The implicit `near` now applies only when the relation has no positional clause at all. Positional clauses are `destination`, `centeredOn`, `beside`, `against`, `under`, `above`, `onSurface` and `onWindow`. `facing` and plain zone membership are not positional.
2. **An unmeetable targeted request keeps the input**: `graph/select.ts`, around lines 154-160 and 183.
   - In targeted mode, when the baseline is admissible and no candidate meets the request or makes partial progress, the baseline wins.
   - Rationale is `NO_ACCEPTABLE_BASELINE` and `decidedBy` is `baselineNearTie`, both existing codes.
   - Before, an infeasible "closer" on a table already touching the TV moved it 1.38 m away for unrelated quality gains. Full-room and place modes are unchanged.
3. **RenodaBench foundation**, in `apps/api/test/placement-bench/renoda-bench/`:
   - `cases.ts` holds 22 inline cases;
   - `geometry.ts` measures results independently (footprint gap, along and lateral displacement, between-axis projection, zone-centre distance) and does not call `evaluateDestination`;
   - `targeted-intent.spec.ts` and `README.md`.

   Each case is checked three ways:
   - **semantic:** the clauses that reach `LayoutInput`;
   - **geometric:** the independent measurement;
   - **outcome:** the response warning, plus an exact-pose lock check on every non-target item.

   The bench vitest config now also includes `renoda-bench/*.spec.ts`. Results are written to `$RENODA_BENCH_OUT`, which defaults to the OS temp directory.

## 3. Capture `proposal-193068e6de467e60` (targeted "closer to the TV", TV unit resolved as the reference)

| | Outcome | Table movement | Gap to TV unit |
|---|---|---|---|
| Before (owner's run) | `NO_ACCEPTABLE_BEST` | moved 0.125 m sideways, 0 toward the TV | 1.939 m (unchanged) |
| After (replay) | satisfied, no warning | 0.025 m toward the TV, 0 lateral | 1.914 m |

The model answer in the capture was `centeredOn zone z-right`. In the replay, the clause that reaches the layout is `closer → TV unit` from the fallback. All 24 other items keep their exact poses. With the model's own zone clause and the reference, the same scene now centres on the zone instead of failing (case `zone-centering-with-reference`).

## 4. Test results (2026-12-04)

| Check | Result |
|---|---|
| RenodaBench `targeted-intent.spec.ts` | 22/22 (TR + EN closer, farther, distance, displacement and fallback cases) |
| scene-engine `src/layout/graph/` | 691 passed |
| scene-engine `tsc` and build | clean |
| api: bench `targeted-intent` + `exact-scenario-7` | 173 passed + 10 known expected fails, unchanged |
| api: `objective-compare` | 27/27, no regression |
| api: `targeted-move`, `pipeline-score` | 39 passed |
| api: `targeted-move`, `candidate-pool` | 53 passed |
| api `tsc` | clean |

Full suites were not run, per the brief.

| RenodaBench case | Key measurement (independent) | Outcome |
|---|---|---|
| closer (TR/EN, old-style and explicit) | gap 2.100 → 2.075 m, no 0.60 m requirement | satisfied |
| near | gap 0.39 m ≤ 0.60 | satisfied |
| farther | 2.100 → 2.125 m | satisfied |
| 1.5 m away (TR/EN) | 1.510 m (±0.015) | satisfied |
| 10 cm toward the TV (TR/EN) | along 0.100, lateral 0.000 | satisfied |
| between sofa and armchair | t = 0.764, lateral 0.026 m | satisfied |
| zone centring (with and without reference) | centre distance 0 | satisfied |
| locked crowded room (9 fixed) | all locks exact | satisfied |
| 20 m away | beyond the 8.6 m diagonal, item kept | infeasible |
| closer when touching | gap 0 → 0, item kept | infeasible |
| 6.5 m (max reachable 6.04) | 2.1 → 2.2 m | partial, reported honestly |
| farther from the farthest corner | 6.03 → 6.03 | unresolved |
| no resolved reference | not moved | unsupported |

## 5. Remaining unsupported or limited operations
- **Cardinal and egocentric directions** ("10 cm left", "toward the window wall" without a resolved item) are not in the contract. Only toward or away from a reference item is supported; `displacement` without a reference tries ±x and ±z only.
- **Vague comparatives move very little.** "biraz daha yaklaştır" is satisfied by about 2.5 cm, because there is no minimum-movement threshold by design and ties are broken by least displacement. A noticeable default step for vague comparatives is a product decision.
- **A partial result is reported, then discarded on the client** (`intentPartial`: "Eşyalar yerinde kaldı"). Whether to apply partial progress is a product decision.
- **No path modelling.** A locked partition cannot block a destination; the solver places poses, not trajectories.
- **Zone references:** wall and opening references, and multi-item subjects ("move the dining set closer"), are untested.
- **Unknown live-model accuracy.** How often the live model emits each clause type has not been measured (no paid calls).

## 6. Recommended next task
S1.2: run a small, budget-capped live-model check (with approval) of the RenodaBench Turkish and English briefs, to measure clause accuracy per operation. In the same task:
- add egocentric and cardinal directions to the contract;
- add a default step size for vague comparatives.

Both need an owner decision first.

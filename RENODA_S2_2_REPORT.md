# Renoda S2.2: coordinated multi-action execution

2026-12-05, branch `feat/ai-design-rules`, on top of S2.1 (`9f44f082a`).

## Summary

- **What was built:** `executeActionPlan`, an executor that solves a validated ActionPlan as one coordinated geometric problem instead of moving one item at a time. It is a pure, exported function and is not connected to any route.
- **Results on the 20 new RenodaBench plan cases:**
  - **Coordinated search:** all 10 feasible cases are satisfied.
  - **One-item-at-a-time (greedy) baseline:** 7 of those 10 are satisfied. It fails the dead-end, space-competition and swap cases.
  - **The other 10 cases end as designed:** one partial, one infeasible, one budget-exhausted and seven refusals.
- **Constraints kept:** no paid calls, no production activation, no push, no chat producer or editor UX.

## Architecture and reused components

| Concern | Reused component |
|---|---|
| Input | `validateActionPlan` result (S2.1): moves, topologically ordered groups (joint components), `scopeIds`, `protectedIds`, server-owned `authority` |
| Candidates | `destinationOffsets`, `adaptiveDestinationOffsets` (scene-engine graph intent), `movingSetOf` / `translate` (S1 targeted executor) |
| Geometry | `validateScene`, `layoutUnreachableOpenings`, `isUnsafeLayoutIssue` (the solver's unsafe-issue policy, newly exported) |
| Global scoring | `buildRelationGraph` over every relation in the plan, `selectLayout` / `compareObjectiveKeys` with the caller's `PreservationPolicy` |
| Final verification | `verifyAuthoritativeIntent`, called once per authority entry against the **original** baseline |
| Single-action fast path | `runTargetedExecutor`, unchanged S1 |

There is no new layout engine.

**New files:**
- `apps/api/src/ai/propose/plan-executor.ts` (≈620 lines);
- its unit spec, 11 tests;
- the bench files `renoda-bench/plan-cases.ts` and `renoda-bench/plan-executor.spec.ts`.

**Additive edits:**
- the `translate` export in `targeted-executor.ts`;
- the `isUnsafeLayoutIssue` export in the scene-engine layout index;
- independent geometry helpers in `renoda-bench/geometry.ts`.

No S1 code path changed behaviour. No environment flag was added, because nothing is wired to a route. S2.3 decides activation.

### Semantics

- **Anchoring:** every item's position is its original pose plus an offset. Search never adds offsets on top of each other, so progress cannot accumulate across attempts or backtracks.
  - Relative measures stay anchored to the original scene: the "before" gap for closer/farther, and reference-frame directions.
  - Proximity predicates (near, distance, between, the "after" gap for closer) read the reference's **final** pose in the candidate scene.
- **Dependent actions** get candidates from two contexts, deduplicated:
  - the original baseline;
  - the baseline with the prerequisite groups' poses from the current search branch applied.
- **Joint groups:** each rotation of the member order is placed one member at a time, so each member sees its partners' candidate poses. The independent cartesian product is added after that. Everything is capped.
- **Intermediate states may be invalid**, for example a swap in progress. Only complete scenes pass the hard gate:
  - the `selectLayout` key is admissible: no invalid layout, no new hard issues, no restriction breaches;
  - no new unreachable openings;
  - protected items are deep-equal to the original;
  - the same item IDs and `productId` per item;
  - every changed item is inside `scopeIds`, which includes carried descendants.
- **"Fully satisfied"** means every bound mandatory requirement is verified on the final scene. Any unmet keep or prohibition verdict makes the scene unsafe, so it is excluded.
- **A dependent `closer`** that holds only because the reference moved counts as satisfied, because it is a final-scene predicate. Case P15 pins this down.

## Search strategy and budgets

1. **Refusals, with no scene work.** A stale plan (the plan version, the current version or the scene differs) returns `stale`. A policy that does not cover the plan returns `rejected`. A failed validation maps through `refusedPlanOutcome`:
   - STALE_REVISION → `stale`
   - CONTRADICTORY_ACTIONS → `contradictory`
   - UNSUPPORTED_OPERATION → `unsupported`
   - UNRESOLVED_ACTION, AMBIGUOUS_REFERENCE or MISSING_REFERENCE → `unresolved`
   - anything else → `rejected`
2. **A single action** runs the S1 executor, then the same final gate.
3. **Greedy first.** Groups are placed in schedule order. Each group commits to its best candidate whose committed intermediate scene is applicable on its own: no more unsafe issues than the original (BLOCK or `ITEM_OVERLAP`) and no new unreachable opening. If the final scene is satisfied and safe, it is returned with `strategy: 'greedy'`.
4. **Otherwise beam search.** Each group step expands every beam state. Intermediate states are ranked by requirement progress, then soft unsafe count, then displacement, then `candidateIdOf`. They are deduplicated by a 10 cm cell per moved item, so alternatives stay spatially distinct. Complete leaves go through the final gate and verification.
5. **Backtracking.** After a dead end the search restarts from the original scene with a doubled beam width, a larger candidate cap and adaptive offsets. It keeps the best incumbent: more satisfied actions first, then the objective key, then the ID.

| Budget | Default |
|---|---|
| `maxCandidatesPerAction` | 24 (×(1+attempt)) |
| `maxJointCombinations` | 64 |
| `beamWidth` | 6 (×2^attempt) |
| `maxBacktracks` | 2 |
| `maxSceneEvaluations` (`validateScene` calls, the main cost) | 400 |
| `maxMs` (backstop only) | 2500 |

Count budgets bound the search. Ties are broken deterministically (no randomness or time in the ranking), and `trace.budgetHit` names the budget that stopped it.

### Outcomes

| Outcome | Meaning |
|---|---|
| `satisfied` | applicable |
| `partial` | safe, with ≥1 satisfied and ≥1 unmet action; needs approval and is never applicable; carries `unmetReason` (`infeasible`, `not_found` or `budget_exhausted`) |
| `infeasible` | an evaluator verdict proved it impossible |
| `not_found` | the bounded search finished with no proof |
| `budget_exhausted` | a budget stopped the search |
| `unsupported`, `contradictory`, `unresolved`, `stale`, `rejected` | refusals |

## Before and after: greedy baseline vs coordinated

Measured on the 20 RenodaBench plan cases (`/tmp/renoda-s2-2/metrics.json`). Rooms are a 6×5 m rectangle or a non-convex L shape, each with a door swing and a window. Furniture covers sofa, TV, coffee table, armchairs, cabinet, shelf, floor lamp, rug and a table lamp on a table. Requests are in Turkish and English.

| Case | Greedy | Coordinated | Evaluations | ms |
|---|---|---|---|---|
| P01 two independent moves | satisfied | satisfied (greedy path) | 3 | 9 |
| P02 dependent, uses the reference's final pose | satisfied | satisfied | 3 | 7 |
| P03 reference-frame displacement while the reference moves | satisfied | satisfied | 3 | 9 |
| P04 joint (`jointWith`) | satisfied | satisfied | 3 | 8 |
| P05 greedy dead end | **partial** | **satisfied** (beam) | 8 | 21 |
| P06 two chairs competing for one free stretch | **partial** | **satisfied** (beam, 1 backtrack) | 94 | 253 |
| P07 swap of two occupied positions | **not_found** | **satisfied** (beam) | 4 | 9 |
| P08 two mandatory clauses on one target (L room) | satisfied | satisfied (S1 fast path) | 30 | 83 |
| P09 protected furniture + carried table lamp | satisfied | satisfied | 3 | 7 |
| P10 impossible distances | infeasible | infeasible | 12 | 23 |
| P11a–d unsupported / unresolved / contradictory / unordered | refused | refused | 0 | 0 |
| P12 one feasible, one impossible | partial | partial (`unmetReason: infeasible`) | 6 | 12 |
| P13a–c stale plan version, current version, changed scene | stale | stale | 0 | 0 |
| P14 count budget too small (`maxSceneEvaluations` 1) | budget_exhausted | budget_exhausted | 1 | 3 |
| P15 closer satisfied because the reference moved | satisfied | satisfied | 3 | 8 |

Notes:
- The joint case P04 does not separate the two strategies, because greedy also treats a joint group as one unit with the same chained expansion.
- In review, the swap case first passed with greedy. The greedy safety check counted only BLOCK issues, and `ITEM_OVERLAP` is a WARNING. Greedy now uses the solver's own unsafe-issue policy, so greedy correctly fails P07 while coordinated succeeds.

**Outcome counts:**

| Strategy | Full | Partial | Infeasible | Budget exhausted | Not found | Refused (stale, unsupported, unresolved, contradictory, rejected) |
|---|---|---|---|---|---|---|
| Coordinated | 10 | 1 | 1 | 1 | 0 | 7 (3, 1, 1, 1, 1) |
| Greedy | 7 | 3 | 1 | 1 | 1 | 7 |

## Independent intent and geometry measurement

The bench spec never compares executor coordinates. For every case and both strategies it checks:
- each mandatory clause, measured with the bench's own geometry (`measureClause`: footprint gaps, between-axis lateral offset, displacement along the right frame) on the original and final poses;
- room containment, including the non-convex L room;
- pairwise footprint overlap = 0;
- door-swing clearance;
- protected items pose-exact;
- identical inventory;
- carried children keeping their offset to their host;
- every change inside the authorized scope;
- no new hard issues and no unreachable opening.

For P05, P06 and P07 a known feasible coordinated alternative is built inside the test and proven valid with that geometry. It is never passed to the executor. The test then asserts that greedy fails and coordinated succeeds.

**Partial (P12):** the test asserts `requiresApproval`, `applicable: false`, the exact satisfied and unmet action IDs, and `unmetReason: infeasible`.

**Determinism:** 13 feasible cases run twice and produce byte-identical scenes. The budget case uses a count budget with `maxMs` set very high, so it is not timing-dependent.

## Performance

Measured offline in Vitest with one worker. No model calls take part.

| Case type | Evaluations | Time |
|---|---|---|
| Straightforward multi-action plans (greedy path) | 3 | 7–9 ms |
| Single action (S1 path) | 30 | 83 ms |
| Beam rescues | 4–94 | up to 253 ms |
| W1 exploratory crowded scene (four items near one TV) | ≈374, budget-bounded | ≈1 s; partial 3 of 4 |

## Focused regression results (Opus run after the final edit)

| Check | Result |
|---|---|
| scene-engine build + typecheck | clean |
| api typecheck | clean |
| `plan-executor.spec.ts` (unit) | 11/11 |
| RenodaBench `plan-executor.spec.ts` | 101/101 |
| S1 set: renoda-bench executor, adaptive-targeted-search, authoritative-regression, action-plan, targeted-intent, multi-turn, safety-flags + exact-scenario-7 | 8 files, 353 passed + 10 known expected fails |
| objective-compare (full-room route) | 27/27 |

Logs are in `/tmp/renoda-s2-2/` (`opus-*.log`, `w1-*.log`, `w2-*.log`). No full suite was run.

## Remaining limitations

- **Crowded competition.** Several items competing for space around one reference can still end partial; four items near one TV satisfy 3 of 4. The beam does not search over alternative group orders, and widening it is bounded by the budget.
- **Infeasible plans keep searching.** When a requirement is proven infeasible up front, the beam still runs its backtracks (P10: 12 evaluations). A short-circuit would save that work.
- **Partial verdict detail.** A zero-satisfied outcome returns the original scene and marks every action unmet. The per-requirement verdicts still show the original-scene measurement.
- **Carried children in the caller's wiring.** The caller's `instances` and policy must include carried children, or the executor refuses with `rejected` (P09). S2.3 has to wire this.
- **No additions.** Additions, unsupported relationship kinds (zones, corners, facing, on/under) and free-text extras remain outside the plan executor, as in S2.1.
- **Live accuracy unmeasured.** Live chat-model plan quality has not been measured; there is no producer yet.

## Proposed S2.3 integration

1. **Producer:** a chat tool emits an ActionPlan. Its ledger is the authoritative intents built by the server per target, with the existing slot references and `keepTargets`. The server runs `validateActionPlan` and then `executeActionPlan` behind a new dev-only flag `AI_ACTION_PLAN_EXECUTOR=off|shadow|on` (forbidden in production by the env schema, like the hierarchical optimizer).
2. **Card boundary:** one versioned card per plan, with per-action verdicts.
   - `satisfied` → apply as **one** editor undo transaction.
   - `partial` → explicit approval UI that lists the satisfied and unmet actions.
   - Refusals → recovery questions (reuse the S1.5 recovery reasons).
   - Keep the S1.5 revision and working-scene checks at proposal and at apply.
3. **Shadow mode:** compare against the current single-card path on archived captures before any `on`.
4. **Then:** short-circuit on proven infeasibility, search over group orders for crowded scenes, and a live eval with an explicit owner budget.

## Git status

Branch `feat/ai-design-rules`, base `9f44f082a`. S2.2 is committed locally in one checkpoint commit (see `git log -1`). Nothing is pushed. The pre-existing untracked `apps/mobile/modules/capabilities/android/.gradle/` stays excluded.

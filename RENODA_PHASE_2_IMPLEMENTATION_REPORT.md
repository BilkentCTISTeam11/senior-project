# Phase 2 implementation report: generic Spatial Relationship Graph (shadow only)

Repo: `/Users/utkukaya/renoda/senior-project-ai-design-rules` (worktree `senior-project-ai-design-rules`, branch `feat/ai-design-rules`). Report date: 2026-12-02. All Phase 2 work, and the owner-decision work before it, is **uncommitted** on top of `16876fc2` (Phase 1). Nothing was committed, pushed, stashed, reset or reverted.

Abbreviations: SE = `packages/scene-engine/src`, L = `SE/layout`, G = `L/graph`, API = `apps/api/src/ai/propose`, FQ = `L/functionalQuality.ts`, DS = `DESIGN_STANDARDS` (`L/designStandards.ts`).

Evidence labels:
- **[T]**: observed in a test run. The log or JSON is in the scratch folder, or the orchestrator or an agent reported the run.
- **[C]**: checked in the code at the cited file and line on 2026-12-02, with grep or read. Lines in `pipeline.ts`, `effective.ts` and `env.schema.ts` may shift, because post-review fixes are being applied to those files now.
- **[N]**: not verified.

**Scope of evidence, stated plainly**
- Phase 2 is **shadow-only**. The graph is built and evaluated only when `AI_RELATION_GRAPH=shadow` **and** a proposal observer exists. It writes only a trace field.
- **Placements are unchanged by Phase 2**, and **Phase 2 did not improve any layout.**
- Layouts did change in some bench scenes because of the owner-approved decisions D3, D4 and D5 and the ALREADY_GOOD fix (section 0). Those changes are not Phase 2.
- The only evidence is deterministic engine and API tests plus captured-LLM replays (scripted `FakeAi`).
- The separate, owner-approved live A/B of `AI_RELATIONS_CONTEXT` is the only live-model run. It did not involve the graph.
- **The graph has had no live LLM test**, no end-to-end HTTP run, no browser run and no real-catalogue run.

---

## 0. Owner decisions implemented before Phase 2 (D1-D5)

Sources: scratch `phase2/owner-decisions-report.md`, `RENODA_RELATIONS_CONTEXT_AB.md`, `RENODA_PHASE_2_PROGRESS.md`.

| # | Decision (2026-12-01) | Result |
|---|---|---|
| D1 | `quality.floor` stays shadow; no enforcement until the Phase 2 graph evaluator is validated | Nothing to change. Still shadow [C]. |
| D2 | Live A/B of `AI_RELATIONS_CONTEXT` (cap 3 USD) | 48 runs, **0.0875 USD**. Verdict: **do not enable** [T] (details below). |
| D3 | Chairs partly tucked where geometry allows; pulled-out stays an alternative; one measure for solver, generator and gate | Done (details below) [T][C]. |
| D4 | TV viewing distance depends on screen size, with preferred and floor bands, aware of the room | Done (details below) [T][C]. |
| D5 | Guard chair-facing fix (centre + table-side normal), with 6- and 8-chair tests | Done [T]. |

**D2 A/B result** (`RENODA_RELATIONS_CONTEXT_AB.md`) [T]
- **Setup.** Model `claude-haiku-5-5`. Only the relations and layout-repair stages were live. Flags in both arms: `AI_SEATING_GROUPS=true` and `AI_DESIGN_RULES=active`. 3 scenes × 2 arms × 8 trials, ABBA order.
- **Final layout:** identical in 46 of 48 runs.
- **relAcc first:** off 0.871, context 0.789 (p = 0.22, not significant).
- **Cost of the context arm:** about 4% more input tokens and about 9% slower.
- **Why it cannot help here:** with `AI_SEATING_GROUPS=true`, the code's seating plan (`INPUT_KEPT` / `JOINT_ZONING`) decides nearly every final scene.
- **Harness:** `apps/api/test/live/ab-relations-context.live.ts` (new, uncommitted).

**D3 tuck** [C]
- **One signed measure everywhere:** the chair front-edge centre relative to the table edge of its side, along the outward normal. Negative means tucked under the top.
- **Where it lives:** new `L/diningMeasure.ts` (`tableFrameOf`, `seatSideOf`, `chairAtTable`, `diningChairFacingRad`) and the DS fields `dining.chairFrontOffsetM` and `dining.tuck`.
- **When tucking is allowed:** the validator kinds are chair + table, the table is at least 0.65 m high, and the chair sits at least 5 cm inside the side ends (leg positions are unknown).
- **Depth limit:** min(0.3 × depth, depth/2 − 0.05). The default pose is max(−0.08, −limit); otherwise the chair is pulled out at +0.06.
- **Rows:** a side tucks only if every chair on it may tuck.
- **Gate:** an offset over 0.30 is floor; over 0.12 is comfort; over-tuck beyond the limit + 2 cm is comfort.

**D4 TV distance** [C]
- **Basis:** D = screen width / 0.87.

  | Band | Range |
  |---|---|
  | floor | 1.2D to 3.5D |
  | preferred | 1.5D to 2.5D |
  | target | 2.0D |

- **Absolute clamps:** floor minimum within [1.5, 2.0] m; floor maximum within [3.0, 5.0] m.
- **Room:** preferred is clipped to `tvAvailableDepthM`; the floor is never clipped.
- **Legacy:** the flags-off solver keeps `solverBandM` 1.5–3.5 / 2.0 m.

**D5** [T]: the guard now uses `diningChairFacingRad`, min(centre angle, side-normal angle), like the gate. 3+3, 4+4 and 3+3+1+1 tables have no penalty.

**API fix exposed by D3** (`pipeline.ts`, ALREADY_GOOD; about lines 1354-1384 now, shifting) [C]
- **Problem:** tucked chairs no longer pay `overlap`, so today's s31-3 solver result tied the best dining candidate. ALREADY_GOOD then kept a result that had dropped the sofa.
- **Fix:** today's result qualifies for ALREADY_GOOD only if it loses no moved item, or leaves no requested item unplaced (FULL_ROOM).

**Layout changes caused by D3/D4/ALREADY_GOOD** (owner-approved; not Phase 2) [T]
- **exact-7, flags on:** chairs move from 6 cm out to 8 cm under the top.
- **exact-7, flags off, good start:** living-dining gap 0.242 → 0.112 m and pull-out 0.26/0.24 → 0.12/0.10 m. Both are numeric regressions in scenarios that were already failing.
- **step2 b-dining-office:** COMMITTED → ALREADY_GOOD.
- **dining-serving s31-4:** NO_FEASIBLE_CANDIDATE → ALREADY_GOOD (poses identical).
- **seating-quality s31-3:** hashes changed; 4 chairs moved 0.14 m inward.
- **noLoss 2.6 × 2.6 room:** the optional coffee table is now NO_FIT.

---

## 1. Executive summary

Phase 2 added a **generic, data-driven Spatial Relationship Graph** in a new engine module, `L/graph/`: 13 source files, 3,274 lines [C]. It is wired into the API as a **shadow trace only** (`AI_RELATION_GRAPH=off|shadow`, default off) [C].

What exists:
1. **Functional role registry** (`G/roles.ts`): category slug → candidate roles, with capabilities read through `itemDims` and dims/anchor heuristics for unregistered slugs. The heuristics can never produce a seat, focal, dining, work or sleeping role [C]. 102 role and parity tests [T].
2. **Relationship template registry** (`G/templates.ts`): 33 serialisable templates, no closures. Every number is a literal or a DS path, validated at module init [C].
   - 21 templates carry a legacy mapping and together reproduce all 12 Phase 1 gate rules. That is 18 for seating, dining, zones, support and bed, plus 3 work-seat twins. The agent-C summary said "18".
   - 7 are graph-only extras and 5 are membership templates.
3. **Deterministic binding and grouping** (`G/bind.ts`), in a fixed order:
   1. nodes;
   2. support;
   3. reading corners;
   4. anchors;
   5. focal matching with `FOCAL_TIE`;
   6. seats → tables (Kuhn–Munkres over capacity slots);
   7. a legacy port of `detectGroups`;
   8. context members;
   9. roles and unresolved records.

   Provenance precedence is user > llmRelation > template > sceneContext > engine. Losers are kept as `superseded` edges [C].
4. **The intended-relation graph** (`G/graph.ts`): stable fnv1a ids, a hash, deep-frozen and deterministic [C]. It holds **no measured values**.
5. **Evaluator** (`G/evaluate.ts`): measures how far one candidate scene **satisfies** each bound edge (`EdgeResult`). It never rebinds. It produces a full `LayoutQualityReport` through FQ's own `reportOf`, so `compareLayoutQuality` works unchanged [C].
6. **Shadow diff** (`G/diff.ts`): legacy report vs graph report. Every difference must be explained by one of 7 documented intentional reasons; otherwise it is listed as `unexplained` [C].
7. **Legacy adapter** (`G/adapter.ts`, `toLayoutGroups`) and the **Phase 3/4 type contracts** (`G/phase3.ts`) [C].
8. **API integration** (`API/relation-graph.ts`, 4 call sites in `pipeline.ts`, `proposal-trace.ts`, `env.schema.ts`): never throws, never touches the response [C].

What the data say:
- **Parity with the legacy options:** zero differences on 75 fixtures (98 counted + 14 ignored violations, all 20 rule:severity combinations) [T].
- **Default options:** 0 unexplained differences on 75 fixtures [T] and on all 10 generalisation scenes [T].
- **Bench graph arms** (`on-graph`, `off-graph`): final scene, warnings and failures are identical to the arms without the graph. The trace is complete, capture-safe, and has unexplained = 0 [T].
- **Cost:** build 0.35–3.28 ms, evaluation 0.14–2.2 ms. The one outlier is a 15.7 ms bedroom evaluation [T].
- **Final suites before the post-review fixes** [T]:

  | Suite | Result |
  |---|---|
  | tsc (engine, api, web) | 0 errors |
  | engine | 8817 passed, 1 skipped |
  | api | 4717/4717 |
  | web | 7043 passed |
  | bench | 18 of 19 files green; the 1 failure is the known `design-rules-c` a-capture-1 |

- **Not done:** the B2 re-pointing of legacy slug tables to the registry. The graph is not used by any placement decision.

---

## 2. Implemented graph architecture (diagram + module map)

```
apps/api  pipeline.ts (non-PICK_ONLY branch)                                       [C] pipeline.ts:729-746, 806-813
  intent = arrangeIntentOf(input, instances)
     ├──► QualityRun (Phase 1 gate, unchanged) ──► finalQuality (legacy LayoutQualityReport)
     └──► RelationGraphRun   (only if ports.observe.proposal && AI_RELATION_GRAPH=shadow)
             finish(finalScene, keptRelations, finalQuality, geometric)   never throws -> {error:'GRAPH_FAILED', stage}
                │
scene-engine  layout/graph/
  roles.ts ── capabilitiesOf (itemDims) / candidateRoles ──┐
  templates.ts ── RELATION_TEMPLATES (validated at init) ──┤
                                                           ▼
  bind.ts  bindGraph(args, options)  9 fixed steps ──► graph.ts buildRelationGraph(args)
                                                         edges + provenance precedence + ids (hash.ts fnv1a) + deepFreeze
                                                         = RelationGraph   (INTENDED; no measured value)
                                                           │                    │
            measures.ts + tiers.ts ──►  evaluate.ts evaluateRelationGraph(graph, scene, ctx)    adapter.ts toLayoutGroups(graph)
                                          = GraphEvaluation { edges: EdgeResult[] (SATISFIED),     -> legacy LayoutGroup[]
                                                              report, extras, unknownItems }
                                                           │
                                        diff.ts diffQualityReports(legacy, graph.report, g, e, legacyCtx) = QualityDiff
                │
  graphTraceOf(...) ──► 'hard-check' observer event, field `graph` (ProposalTrace.graph?: unknown). Never in the HTTP response.
```

| File | Lines | Role | Key exports [C] |
|---|---|---|---|
| `G/types.ts` | 672 | Frozen M0 contract (amended 2026-12-02) | `Role`, `RelationTemplate` (309), `IntendedEdge` (390), `GraphGroup` (416), `RelationGraph` (477), `EdgeResult` (519), `GraphEvaluation` (559), `QualityDiff` (578), Phase 3/4 types (595-672), `LEGACY_GRAPH_OPTIONS` (464), `DEFAULT_GRAPH_OPTIONS` (469), `PROVENANCE_RANK` (149) |
| `G/roles.ts` | 255 | Role registry | `ROLE_REGISTRY` (134), `POPULATIONS` (172), `capabilitiesOf` (196), `candidateRoles` (243) |
| `G/templates.ts` | 372 | Template registry | `RELATION_TEMPLATES` (57), `TEMPLATE_INDEX` (297), `templateById` (300), `resolveDSPath` (310), `validateTemplates` (330); init check at 371-372 |
| `G/bind.ts` | 779 | Binding and grouping | `bindGraph` (295), `diningCapacity` (284), `hungarian` (253, internal), heuristic constants (41-47) |
| `G/graph.ts` | 212 | Graph builder | `buildRelationGraph` (51), `edgeIdOf` (48); deepFreeze (39), precedence (64) |
| `G/hash.ts` | 43 | Determinism | `fnv1a` (10), `stableJSON` (25), `hashOf` (43) |
| `G/measures.ts` | 184 | Pure measures moved out of FQ | `buildPieces` (46), `viewAngle` (91), `pickViewer` (99), `tvDistanceBand` (105), `sightLineBlockers` (110), `coffeeAlong` (117), `chairFacingDeg` (136), `pulloutOf` (156), `closestSolids` (162), `bedMetrics` (172), `excessOf` (177), `keyOf` (184) |
| `G/tiers.ts` | 99 | Tier resolution | `resolveBound` (69), `resolveComputed` (50), `classify` (91) |
| `G/evaluate.ts` | 406 | Evaluator | `evaluateRelationGraph` (84), `GRAPH_TV_SLUGS` (50) |
| `G/diff.ts` | 172 | Shadow comparison | `diffQualityReports` (50), `LegacyDiffContext` (38) |
| `G/adapter.ts` | 57 | Legacy group shape | `toLayoutGroups` (33) |
| `G/phase3.ts` | 8 | Type-only re-export of the Phase 3/4 contracts | |
| `G/index.ts` | 15 | Public barrel | re-exported from `L/index.ts:115-127` |
| `API/relation-graph.ts` | 179 | Shadow run plus trace | `relationGraphMode` (18), `GRAPH_TRACE_CAPS` (23), `GraphTrace` (28), `graphEntitiesOf` (55), `graphTraceOf` (73), `RelationGraphRun.finish` (137) |

---

## 3. Functional role system

- **Roles** (`types.ts:41`): viewerSeat, diningSeat, workSeat, conversationSeat, readingSeat, focal, supportSurface, diningSurface, workSurface, storage, sleepingSurface, lighting, floorCovering, decor, unknown. Sub-classes are `SeatClass` and `SupportClass` [C].
- **Intrinsic vs contextual.** `ROLE_REGISTRY` lists the roles a slug *can* play, in preference order. `bind.ts` decides the one role it *does* play (`RoleAssignment`). For example, a koltuk is a viewerSeat in a TV group and a readingSeat in a reading corner; a tv-unitesi is the focal when a group binds it, otherwise storage [C].
- **Registry rows (agent B)** [C]:

  | Slug(s) | Candidate roles |
  |---|---|
  | sofas | viewerSeat, conversationSeat |
  | koltuk, berjer | viewerSeat, conversationSeat, readingSeat |
  | puf | conversationSeat, viewerSeat |
  | sandalye | diningSeat |
  | misafir-sandalyesi | diningSeat, workSeat |
  | calisma-koltugu | workSeat, diningSeat |
  | tabure, bar-taburesi | diningSeat (barStool) |
  | yemek-masasi | diningSurface |
  | toplanti-masasi | diningSurface, workSurface |
  | calisma-masasi | workSurface |
  | makyaj-masasi | workSurface, storage |
  | sehpa, yan-sehpa, bar-arabasi, masa | supportSurface |
  | tv-unitesi | focal, storage, supportSurface |
  | televizyon | focal |
  | komodin | supportSurface, storage |
  | beds | sleepingSurface |
  | storage slugs | storage |
  | lighting slugs | lighting (with `lightingClass`) |
  | hali, kilim, paspas | floorCovering |
  | decor slugs | decor |
  | 40 slugs | `unknown` / `outOfScope` (roles.ts:33, 126) |

- **Capabilities** (`capabilitiesOf`, roles.ts:196-226): all read via `itemDims`, never a product-keyed lookup. Fields: w/d/h/area, placed and catalogue anchor, allowed anchors, validator kind, layout kinds, flat, carries, softHost, needsSupport, fixture, hasFront, useZone [C].
- **Heuristics for unregistered slugs** (`candidateRoles`, roles.ts:243-254), first match wins [C]:
  1. flat → floorCovering;
  2. SURFACE-catalogued → decor;
  3. ceiling or wall fixture → lighting;
  4. floor and wallHugging → storage;
  5. floor, carries items, 0.35–1.1 m high → supportSurface;
  6. otherwise unknown (`unclassified`).

  A heuristic never yields a seat, focal or anchor surface. A floor-tier breach on an edge that involves a heuristic node is downgraded to comfort (`evaluate.ts:308`) [C].
- **Populations.** `POPULATIONS` derives the named slug lists that legacy modules type out by hand. `roles.parity.test.ts` pins them to literal copies: 20 tables that can be re-pointed and 15 that are kept [T].
- **Vocabulary coverage.** The API spec `roles-vocabulary.spec.ts` checks that every `CATEGORY_TREE` leaf is registered or outOfScope [T].
- **Not done (B2):** legacy modules (`groups.ts`, `effective.ts`, and others) still use their own slug tables.

---

## 4. Relationship template schema and implemented templates (table)

Schema (`types.ts:309-338`, comments trimmed) [C]:
```ts
export interface RelationTemplate {
  id: string;                                   // e.g. 'faces:viewer>focal'; ASCII, no '@'
  primitive: Primitive;                         // faces | near | distanceBand | inFrontOf | beside | around | aligned | centeredOn
                                                // | supportedBy | againstWall | clearance | sightLine | separation | symmetry | circulation
  source: RoleSelector;                         // { role, seatClass?, supportClass?, pick?: anchor|viewer|member|all|group }
  target: RoleSelector | NonRoleTarget;         // or 'room' | 'wall' | 'otherGroup'
  groupKinds: readonly GroupKind[];
  intents?: readonly SeatingIntent[];
  applicability?: TemplateApplicability;        // primaryGroupOfFocal | exactlyOneBedInScope | notPrimaryGroupOfFocal | diningOnly
  cardinality: { perSource: 'one' | 'all'; perTarget?: number | 'capacity' };
  binding: TemplateBinding;                     // groupMember | groupFocal | explicit | parent | crossGroup
  measure: MeasureId;
  measureKind: MeasureKind;                     // edgeGap | frontToScreenDistance | ... ; kinds never share a DS field
  unit: QualityUnit;
  standard: DSPath | null;                      // null only with definitional tiers
  tiers: TierSpec;                              // floor / preferred (Bound | {computed}) / target / aesthetic / definitional
  magnitude: MagnitudeFn;                       // 'excessPerUnit'
  groupForming: boolean;
  purposes: readonly TemplatePurpose[];         // generation | scoring | enforcement
  legacy?: { ruleId: QualityRuleId; chain?: number };
}
```
- **Computed tiers** (contract amendment 2026-12-02): `tvComfortBand` and `tvFloorBand` are `tvViewingDistance(width, availableDepth).preferred` and `.floor`; `diningTuckBand` is the allowed signed offset for the chair/table pair (`tiers.ts:50`) [C].
- **Init check.** `validateTemplates` throws at module init on any of these: a duplicate or non-ASCII id, a DS path that does not resolve, `null` standard without definitional tiers, or a duplicate legacy chain position [C].

Implemented templates (`templates.ts:57-295`) [C]:

| # | Template id | Legacy rule (chain) | Measure | Tiers / standard | Group-forming |
|---|---|---|---|---|---|
| 1 | faces:viewer>focal | seating.focalFacing (1), tv, primary group | viewAngle | floor ≤ `tvViewing.angleDeg.floor` | yes |
| 2 | faces:anchor>focal.conv | seating.focalFacing (1), conversation | viewAngle | floor ≤ `.conversationFloor` | yes |
| 3 | faces:seat>focal.comfort | seating.focalFacing (2) | viewAngle | preferred ≤ `.floor` | no |
| 4 | distanceBand:viewer>focal | seating.focalDistance (1) | viewDistance | floor computed tvFloorBand; preferred tvComfortBand; target 2.0D | no |
| 5 | sightLine:viewer>focal | seating.sightLine | sightLineBlockers (bool) | floor max 0 | no |
| 6 | faces:seat>groupTarget | seating.seatFacesAway | facesAwayDeg | floor ≤ `facesAwayDeg` | no |
| 7 | distanceBand:seat>coffee | seating.coffeeGap (1) | coffeeEdgeGap | floor range `coffeeTable.gapM.floor` | yes |
| 8 | inFrontOf:anchor>coffee | seating.coffeeGap (2) | coffeeAlong | floor min 0 (definitional) | no |
| 9 | distanceBand:seat>coffee.comfort | seating.coffeeGap (3) | coffeeEdgeGap | preferred range `.gapM.preferred` | no |
| 10 | aligned:anchor>coffee | seating.coffeeGap (4) | coffeeLateral | aesthetic ≤ `lateralFreeM` | no |
| 11 | faces:diningSeat>table | dining.chairFacing | chairFacingDeg (side normal) | floor `floorDeg`; preferred acos(preferredMinCos) | yes |
| 12 | distanceBand:diningSeat>table | dining.chairTucked (1) | chairEdgeGap (signed offset, D3) | floor ≤ 0.30; preferred ≤ 0.12 | no |
| 13 | near:diningSeat>table.overTuck | dining.chairTucked (2) | chairEdgeGap | preferred computed diningTuckBand | no |
| 14 | clearance:diningSeat.back | dining.chairPullout (diningOnly) | chairPullout | floor `pulloutM.hard`; preferred `.preferred` | no |
| 15–17 | faces / distanceBand / near:workSeat>desk(.overTuck) | work-seat twins of 11–13 | same | same | 15 yes |
| 18 | separation:group<>group | zones.separation (cross-group) | groupSeparation | floor / preferred `zones.separationM` | no |
| 19 | supportedBy:guest>host | support.surface (binding parent) | supportState | floor max 0 (definitional) | no |
| 20 | clearance:bed.sides | bed.sideAccess (one bed in scope) | bedSideOpen | floor ≥ 1, preferred ≥ 2 (definitional) | no |
| 21 | beside:bedside>bed | bed.nightstand | bedNightstandGap | preferred ≤ `nightstandGapM.preferredMax` | yes |
| 22 | around:seats>table | extra | seatsPerSide | preferred 0 / `dining.seatPitchM` | no |
| 23 | clearance:storage.front | extra | storageFrontClear | preferred ≥ `circulation.walkwayM.hard` | no |
| 24 | againstWall:storage | extra | edgeGap | preferred ≤ `wall.contactM` | no |
| 25 | againstWall:bed | extra | edgeGap | preferred ≤ `wall.contactM` | no |
| 26 | near:readingSeat>lamp | extra | edgeGap | preferred ≤ `reading.lampReachM` (0.6, new DS) | yes |
| 27 | near:moved>reference | extra (user, explicit) | edgeGap | preferred ≤ `targeted.nextToMaxGapM` (0.6, new DS) | no |
| 28 | symmetry:bedside | extra | bedNightstandGap (difference) | aesthetic ≤ preferredMax | no |
| 29 | near:member>anchor | membership | edgeGap | preferred ≤ `armchairMetric.reachM` | yes |
| 30 | near:side>seat | membership | edgeGap | preferred ≤ `wall.seatEndClearM` | yes |
| 31–33 | centeredOn:rug>group, centeredOn:pendant>group, near:workMember>desk | membership, generation only | edgeGap | definitional, no tier | yes |

Purposes [C]:
- Legacy-mapped templates (1–21): `ALL` = generation, scoring, enforcement.
- Extras (22–30): `SHADOW` = generation, scoring.
- 31–33: `GEN` = generation only.

---

## 5. Relationship inference and conflict resolution

- **Edge sources and their provenance** [C]:
  - **user**: `referenceId` (targeted move → `near:moved>reference`) and `seatingIntent`.
  - **llmRelation**: kept solver relations, namely `facing`, `beside.itemId`, `under[]`, `onSurface` and `centeredOn{type:'item'}`. `zone` equality adds score but cannot create an edge on its own.
  - **template**: role compatibility.
  - **sceneContext**: baseline poses, used only to break ties.
  - **engine**: legacy defaults and `parentItemId`.
- **Precedence** (`PROVENANCE_RANK` user 5 > llmRelation 4 > template 3 > sceneContext 2 > engine 1, `types.ts:149`) [C]:
  - For each slot (source + binding key), the highest rank wins. On a tie, the higher integer evidence score wins; on a further tie, the lexically smaller target id wins.
  - Losers stay in `edges` with `status: 'superseded'` and `supersededBy` (`graph.ts:64`, 180).
  - When a user or LLM proposal loses, the graph records `PROVENANCE_CONFLICT`.
- **Evidence scores** (`bind.ts:49-50`): integer, categorical weight × 1e6 (user 10000, llm 1000, role 100, zone 50, intent / secondary 10). Baseline proximity is round(1e6 / (1 + gap)), always below the smallest categorical step, so it can only break ties [C].
- **Ambiguity is recorded, not guessed.** Each case becomes an `Unresolved { code, nodeIds, candidates, chosen? }`. The codes are `ROLE_AMBIGUOUS`, `CAPACITY_EXCEEDED`, `NO_TARGET`, `PROVENANCE_CONFLICT`, `FOCAL_TIE`, `SHARED_RUG` and `UNPLACEABLE_ROLE` [C]. Observed in scenes [T]:
  - `FOCAL_TIE(sofa)=unitA` (scene 8);
  - `CAPACITY_EXCEEDED` ×2 with 14 chairs (scene 4);
  - `ROLE_AMBIGUOUS` for a midway chair, chosen atable (scene 4);
  - `NO_TARGET` for a floor lamp in the study (scene 6).
- **Determinism** [C][T]:
  - Inputs are sorted by id, and there is no Date, random or env read in the graph.
  - Floats are compared with EPS 1e-9, and ties break lexically.
  - `hash = fnv1a32(stableJSON(graph without hash))`.
  - Group ids are `'g:'+kind+':'+fnv1a(sorted anchors)`.
  - Test: 3 shuffles give the same hash and deep-equal JSON.

---

## 6. Functional grouping algorithm

`bindGraph` (`bind.ts:295`) runs in this order [C]:
1. **Nodes.** Capabilities and candidate roles. Scope comes from the intent: locked / moved / new / targeted / reference. A televizyon on a tv-unitesi is not a focal node; its focal identity is the unit.
2. **Support.** guest → `parentItemId`, or LLM `onSurface`. A guest with no host gets a bound edge to `room`, so it reports.
3. **Reading corners** (`armchairBinding: 'context'`). An armchair becomes a reading seat when both hold: its edge gap to the nearest seating anchor or coffee table is over `coffeeTable.armchairMetric.reachM` (2.5 m), **and** one of these is true:
   - a lamp is within 1.2 m (`READING_LAMP_BIND_M`);
   - a side table is within a 0.6 m gap (`READING_SIDE_BIND_M`);
   - its LLM zone differs from every seating member.
4. **Anchors.** FLOOR diningSurface → dining; calisma-masasi → work; sleepingSurface → sleeping; FLOOR sofa → seating. With no sofa, the largest non-reading armchair becomes the anchor.
5. **Focals** (`'matching'`):
   - Score: LLM facing +1000·1e6; `USER_INTENT_TV` +10·1e6 within 6 m; plus baseline view.
   - Max-score bipartite matching: brute force for n ≤ 6, otherwise greedy.
   - Two focals within 5° and 0.1 m of each other give `FOCAL_TIE`, with the lexically smaller one chosen.
   - In legacy mode: LLM edge, else best view at baseline, else `focalBinding: 'deferred'`.
6. **Seats → tables** (`'capacity'`):
   - Capacity = `min(8, 2·max(1,⌊L/0.6⌋) + 2·ends)` (`diningCapacity`, bind.ts:284). A desk holds 1.
   - LLM links propagate through neighbouring seats to a fixpoint.
   - Assignment is Kuhn–Munkres (`hungarian`, bind.ts:253) over seats × capacity slots. A pair with no role match and no LLM/user evidence is forbidden.
   - A seat that lands on a padding column gets `CAPACITY_EXCEEDED` or `NO_TARGET`.
7. **Coffee table, then the legacy port.** A coffee table joins the nearest anchor at baseline (context mode). Every node not decided above then goes through a faithful port of `groups.ts detectGroups` (edges to anchors, kind tables with capacities, edges to members).
8. **Context members:** side tables, rugs by convex coverage (`SHARED_RUG` when within 10%), nightstands by proximity (2 per bed), and work-zone lamp / bookcase (≤ 1.0 m).
9. **Roles and unresolved records.**

Rules [C][T]:
- Only `groupForming` templates create membership.
- Cross-group templates (separation) are instantiated after grouping, between legacy-typed groups of different kinds. They never merge groups.
- An item never belongs to two groups.

With `LEGACY_GRAPH_OPTIONS`, nothing is pre-assigned, the port alone runs, and `toLayoutGroups` equals `detectGroups` (adapter parity test) [T].

`GraphGroup` (`types.ts:416-427`) [C]:
```ts
export interface GraphGroup {
  id: string;                       // 'g:' + kind + ':' + fnv1a(sorted anchorIds joined by '|')
  kind: GroupKind;                  // 'seating' | 'dining' | 'work' | 'sleeping' | 'reading'
  anchorIds: readonly string[];
  members: readonly GraphGroupMember[];   // { nodeId, role }, ordered by legacy ROLE_ORDER then id
  focalId?: string;                 // for a TV on a unit this is the unit
  legacyType?: GroupType;           // absent for 'reading'
}
```

---

## 7. Intended vs satisfied semantics

- **INTENDED** (`RelationGraph`, `IntendedEdge`): "these two things are meant to stand in this relation."
  - Bound **once** from intent, baseline poses and kept relations.
  - Holds no measured value, is deep-frozen, and is never rebound per candidate scene.
  - Poor geometry never drops an intended relation: a sofa facing away keeps its TV, and a far chair keeps its table (bind.ts header) [C].
- **SATISFIED** (`EdgeResult`): how one scene meets one bound edge.
  - The tiers are `ok | floor | comfort | aesthetic | na | unplaced`.
  - `na` means the template does not apply in this scene. `unplaced` means an end of the edge is absent, which is not a violation.
  - Classification goes floor → preferred → aesthetic; the first breach wins (EPS 1e-6). The target is never classified (`tiers.ts:91`) [C].
- **Evaluation never mutates the graph.** Tested: JSON, hash and edge ids are unchanged after two evaluations [T].
- **The one documented exception:** `focalBinding: 'deferred'` (legacyBestView without baseline poses) picks the focal per scene through virtual edges with the same ids [C].

```ts
export interface IntendedEdge {                       // types.ts:390-407
  id: string;                                         // 'e:' + fnv1a(templateId|source|target)
  templateId: string;
  source: string;                                     // node id or group id
  target: string;                                     // node id, group id, 'room' or 'wall'
  groupId?: string;
  crossGroup: boolean;
  provenance: Provenance;                             // user | llmRelation | template | sceneContext | engine
  evidence: readonly EvidenceCode[];
  status: 'bound' | 'superseded';
  supersededBy?: string;
}
export interface RelationGraph {                      // types.ts:477-493
  version: 1;
  intent: GraphIntent;
  options: GraphOptions;
  focalBinding: 'bound' | 'deferred';
  nodes: readonly GraphNode[];
  roles: readonly RoleAssignment[];
  edges: readonly IntendedEdge[];
  groups: readonly GraphGroup[];
  unresolved: readonly Unresolved[];
  hash: string;
}
```
```ts
export interface EdgeResult {                         // types.ts:519-527
  edgeId: string;
  tier: 'ok' | 'floor' | 'comfort' | 'aesthetic' | 'na' | 'unplaced';
  measured?: number;
  limit?: number | Range;
  unit: QualityUnit;
  magnitude: number;                                  // excess / EXCESS_UNIT[unit], 0 when ok/na/unplaced
  standard: DSPath | null;
}
export interface GraphEvaluation {                    // types.ts:559-565
  edges: readonly EdgeResult[];
  report: LayoutQualityReport;                        // legacy-mapped templates only; FQ applyScope/reportOf semantics
  extras: readonly GraphViolation[];                  // graph-only templates; never counted, never compared
  unknownItems: number;
}
```

---

## 8. Integration with Phase 1

- **Measures moved, not copied.** `G/measures.ts` holds the pure measures moved out of FQ. FQ now imports them (functionalQuality.ts lines 1-16).
  - The move came first, with zero test edits. FQ tests, living-guard parity, pipeline-quality and exact-7 stayed green, and the 22 exact-7 metric keys were byte-identical [T].
  - FQ keeps its literal TV slugs (FQ:100) because it is the independent parity oracle [C].
- **FQ exports for the graph:** `geometricOf` (105), `applyScope` (312), `reportOf` (345). The graph report is produced by FQ's own `reportOf`, so scope, baseline, `floorExcess` and `compareLayoutQuality` (369) behave the same [C].
- **Additive optional fields on `QualityViolation`** (FQ:58-72): `templateId`, `groupId`, `provenance`, `standard`, `magnitude`, `edgeId`. Legacy FQ never sets them, so the legacy JSON is unchanged [C].
- **New DS keys:** `reading.lampReachM: 0.6` and `targeted.nextToMaxGapM: 0.6` (designStandards.ts:198, 202), pinned in its test [C].
- **API integration** (`pipeline.ts`) [C]:
  - :43 import;
  - :729-730 `let graphRun`;
  - :744-746 `intent` and `seatingIntent` factored out, and `RelationGraphRun` created only with an observer and the shadow flag;
  - :808 `finish(...)`;
  - :813 `graph` added to the 'hard-check' event.
- **Not touched:** `respond`, routes, `QualityRun`, `leastBad`.
- **Scope:** PICK_ONLY proposals never build a graph (the run is created in the non-PICK_ONLY branch).
- **`RelationGraphRun.finish`** (relation-graph.ts:137-177) [C]:
  - builds once and evaluates the baseline (full, no scope) and the final scene;
  - uses the gate's `finalQuality` as the legacy report when the gate ran, otherwise calls `evaluateLayoutQuality` directly;
  - diffs with a `LegacyDiffContext`. This is the 5-argument form, which resolves agent A's open issue 3;
  - catches everything and returns `{v:1, mode:'shadow', error:'GRAPH_FAILED', stage}`.
- **Flag** [C]:
  - `relationGraphMode` (relation-graph.ts:18): only `shadow` turns it on.
  - `env.schema.ts:244`: `z.enum(['off','shadow']).default('off')`. Any other value fails schema validation at boot; see section 14.
  - Also `.env.example` and `proposal-trace.ts:28-29` (`graph?: unknown`).
- **Trace** (`GraphTrace`, relation-graph.ts:28-43) [C]:
  - ids, slugs, codes and numbers only; no product names;
  - caps: nodes 128, edges 200, unsatisfied 100;
  - `captureSafe(trace)` equals `trace` [T].

---

## 9. Legacy quality-rule migration and parity results

**All 12 Phase 1 rules are expressed as templates** (section 4, rows 1–21) [C]:
- seating: focalFacing, focalDistance, sightLine, seatFacesAway, coffeeGap (4-step chain);
- dining: chairFacing, chairTucked (2-step chain), chairPullout;
- zones.separation, support.surface, bed.sideAccess, bed.nightstand.

**Else-if chains.** These are reproduced by `legacy.chain`: per (ruleId, head, target), the non-ok result with the lowest chain wins. One edge per nightstand collapses to FQ's one result per bed [C].

**Parity with `LEGACY_GRAPH_OPTIONS`** (`evaluate.parity.test.ts`; compared on ruleId, itemIds, severity, status, measured to 1e-9 and limit) [T]:

| Fixtures | Cases | Result |
|---|---|---|
| FQ test scenes + bed cases | 57 | identical |
| living-guard parity layouts | 10 | identical |
| exact-7 starts and finals | 8 | identical |
| **Total** | **75 cases; 98 counted + 14 ignored violations; all 20 rule:severity combinations** | **0 differences** |

Not compared: the order of violations within a report.

**Default options: documented intentional differences** (`diff.ts` classifiers, first match wins). Each one disappears under its legacy setting, except HEURISTIC_ROLE [C][T]:

| Reason | Example | Legacy setting |
|---|---|---|
| ARMCHAIR_REASSIGNED | A koltuk 3.5 m from the coffee table, next to a lamp, becomes a reading seat. Legacy reports seatFacesAway / focalFacing / coffeeGap on it | armchairBinding legacyLargest |
| CHAIR_FACING_SIDE_NORMAL | A 3+3 corner chair turned to the centre: legacy 0°, graph 35.9° | chairFacing legacyMin |
| SUPPORT_FLOOR_ALLOWED | A masa-lambasi whose allowed anchors include FLOOR, standing on the floor | supportStrict true |
| SEAT_REASSIGNED | Two tables with 4 chairs each: legacy puts all 8 chairs on the larger table | seatBinding legacyLargest |
| FOCAL_REASSIGNED | Two sofas and two TV units: matching gives sofa B unit 2 | focalBinding legacyBestView |
| HEURISTIC_ROLE | An unregistered SURFACE item on the floor: floor downgraded to comfort | n/a |
| MEMBER_REASSIGNED (amendment) | A coffee table in front of the smaller of two sofas | armchairBinding legacyLargest |

- **Unexplained differences:** 0 on 75 fixtures, with and without `legacyCtx` [T].
- **A classifier bug was fixed during the work.** It was recorded first as an `it.fails` in scenes.test.ts: scene 4 was labelled CHAIR_FACING_SIDE_NORMAL instead of SEAT_REASSIGNED. Agent A fixed it and flipped the test; `graph/` now has no `it.fails` [C][T].

**Other parity checks** [T]:
- Adapter: `toLayoutGroups` (legacy options, `legacyFocal`) deep-equals `detectGroups`.
- Roles: populations match 20 re-pointable + 15 kept legacy tables, as verbatim literal copies.
- Measures-extraction proof: exact-7 metrics are byte-identical.

---

## 10. Example graph outputs for the test scenes

**Scene-3 pipeline trace excerpt** (exact-7 floor-passing start `GOOD_START_FLOOR`, flags off + `AI_RELATION_GRAPH=shadow`; scratch `d/example-trace.json`) [T]:
```json
{"v":1,"mode":"shadow","hash":"866060a2",
 "options":{"armchairBinding":"context","chairFacing":"sideNormal","focalBinding":"matching","seatBinding":"capacity","supportStrict":false},
 "ms":{"build":0.57,"evalBaseline":0.21,"evalFinal":0.16},
 "counts":{"nodes":8,"roles":8,"edges":24,"superseded":0,"groups":2,"unresolved":0,
           "unsatisfied":{"floor":3,"comfort":1,"aesthetic":0},"extras":0,"unknownItems":0},
 "baseline":{"floorCount":0,"comfortCount":0},"final":{"ok":false,"floorCount":3,"comfortCount":1},
 "groups":[{"id":"g:seating:df49a3a6","kind":"seating","anchors":["sofa"],"members":[["unit","focal"]],"focal":"unit"},
           {"id":"g:dining:4a9c9bdf","kind":"dining","anchors":["table"],
            "members":[["chair-1","diningSeat"],["chair-2","diningSeat"],["chair-3","diningSeat"],["chair-4","diningSeat"]]}],
 "edges":[{"id":"e:d7a7045b","t":"faces:viewer>focal","s":"sofa","o":"unit","g":"g:seating:df49a3a6","p":"llmRelation","st":"bound",
           "ev":["BASELINE_VIEW","LLM_FACING","ROLE_COMPATIBLE"]}, "..."],
 "unsatisfied":[{"edge":"e:418f1377","t":"distanceBand:viewer>focal","ids":["sofa","unit"],"tier":"comfort","measured":1.5,
                 "limit":[1.5620689655172415,2.6034482758620694],"unit":"m","magnitude":0.124,"standard":"tvViewing.distanceInDiagonals"},
                {"edge":"e:595b4008","t":"clearance:diningSeat.back","ids":["chair-1","room"],"tier":"floor","measured":0.55,
                 "limit":0.6,"unit":"m","magnitude":0.1,"standard":"dining.pulloutM"}, "..."],
 "diff":{"same":4,"onlyLegacy":[],"onlyGraph":[],"severityChanged":[],"intentional":[],"unexplained":[]}}
```
Reading of this trace:
- The baseline is clean (0/0).
- The flags-off solver still wrecks this good start: the final has 3 floor + 1 comfort. The graph reports exactly what legacy reports (`same: 4`, unexplained 0).
- **The graph did not prevent the regression**, because it is shadow-only.

**The 10 generalisation scenes** (`G/scenes.test.ts`; summary in scratch `d/scenes-summary.txt`). The graph is built on the reasonable start, and the poor start is judged against **the same graph**. F = floor, C = comfort. [T]

| # | Scene | Groups / roles | Bound edges | Unresolved | Reasonable start (graph / legacy) | Poor start (graph; legacy) |
|---|---|---|---|---|---|---|
| 1 | Sofa + TV + stand | seating[sofa]{unit:focal} | 6 | — | 0 / 0 | focalFacing F, seatFacesAway F, focalDistance C; same |
| 2 | Dining + 4 chairs | dining[table]{4 diningSeat} | 17 | — | 0 / 0 | chairTucked F×2, chairFacing F, chairPullout F; same |
| 3 | Exact-7 | seating + dining, 1 separation | 24 | — | good start: focalDistance C both; floor start 0 / 0 | focalDistance F, sightLine F; same |
| 4 | Two tables | dining[atable]{4}, dining[btable]{4} (14 chairs: 12 bound + CAPACITY_EXCEEDED×2; midway chair ROLE_AMBIGUOUS→atable) | 34 | as noted | graph 0 / legacy 8 F (all chairs on atable: legacy defect, SEAT_REASSIGNED) | chairTucked F on bchair1, judged against btable |
| 5 | TV + reading corner | seating[sofa]{coffee, unit:focal} + reading[berjer]{lamp} | 11 | — | graph 0 / legacy coffeeGap F (ARMCHAIR_REASSIGNED) | lamp carried away: `near:readingSeat>lamp` C (extra only) |
| 6 | Study | work[desk]{workSeat, lamp, shelf:storage} | 7 | NO_TARGET (lamp on floor variant) | 0 / 0 | chairFacing F, chairTucked C; same |
| 7 | Bedroom | sleeping[bed]{ns-l, ns-r} + reading[berjer]{lamp}; wardrobe = storage | 8 | — | graph extra storage.front C / legacy zones.separation C | bed.nightstand C both (+ extra) |
| 8 | Two focals | seating[sofa]{unitA:focal}; unitB = storage | 7 | FOCAL_TIE(sofa)=unitA | 0 / 0 | focalFacing F, seatFacesAway F, focalDistance C; same |
| 9 | Unknown categories | kids = unknown, tall = heuristic storage, flat = heuristic floorCovering; groups unchanged | 11 | — | 0 / 0 | coffeeGap F, focalFacing F, seatFacesAway F, focalDistance C; none from unknowns |
| 10 | Locked + targeted | seating[sofa]{coffee, unit, 2 armchairs} + dining[dtable]{dchair1}; user `near:moved>reference` | 25 | — | targeted: the turned chair is ignored in both; extra near:moved>reference C | coffeeGap F (armchair-2) both; extra C |

Invariants that held on all 10 scenes [T]:
- deterministic under shuffles;
- a moved scene has no unplaced edges;
- independent groups stay independent;
- no chair is bound to two tables;
- every node that is not unknown has a role;
- user and LLM edges are never superseded by scene context;
- the poor start has more failing edges than the reasonable start;
- evaluation does not mutate the scene or the graph;
- legacy parity holds under `LEGACY_GRAPH_OPTIONS`;
- unexplained = 0.

---

## 11. Evidence of generalization beyond living and dining rooms

What was shown [T]:
- **Work** (scene 6): a desk group with workSeat, lamp `supportedBy` the desk, and a bookcase as storage member. With a dining table added, the desk chair stays on the desk (role primary 100 vs secondary 10).
- **Sleeping** (scene 7): bed + 2 bedside members, with a reading group in the same room. The wardrobe is storage with a graph-only front-clearance extra.
- **Reading** (scenes 5 and 7): a group kind legacy cannot represent (the adapter drops it; documented).
- **Ambiguity:** multiple tables (scene 4), multiple focals (scene 8) and a shared rug (code path `SHARED_RUG`) [C].
- **Unknown categories** (scene 9): heuristics classify a tall shallow item as storage and a flat item as floorCovering. An unclassified item is ignored in grouping and cannot create a floor violation [C][T].
- **Vocabulary:** every `CATEGORY_TREE` leaf is registered or outOfScope (`roles-vocabulary.spec.ts`) [T].

Why this generalises structurally [C]:
- Templates select by **role and sub-class**, not slug. The only slug-like data is the registry.
- Group kinds are 5 (vs legacy `GroupType` 4).
- Capacity comes from table size, not a constant.
- New rooms need registry rows and templates (data), not edits to the evaluator.

Limits of this evidence:
- All scenes are synthetic deterministic fixtures, not real catalogue rooms [N for real rooms].
- There are no kitchen or bathroom templates: appliances and bath fixtures are `outOfScope`.
- The placement engine still uses legacy slug tables (B2 not done), so generalisation is shown **for evaluation only**, not for placement.

---

## 12. Modified and newly created files (Phase 2 vs owner decisions vs pre-existing)

Base: `16876fc2` (Phase 1, committed). `git status` as of 2026-12-02 [C].

**Phase 2: new**
- `SE/layout/graph/` source: `types.ts`, `roles.ts`, `templates.ts`, `bind.ts`, `graph.ts`, `hash.ts`, `measures.ts`, `tiers.ts`, `evaluate.ts`, `diff.ts`, `adapter.ts`, `phase3.ts`, `index.ts` (3,274 lines).
- `SE/layout/graph/` tests and fixtures: `roles.test.ts`, `roles.parity.test.ts`, `graph.test.ts`, `bind.test.ts`, `adapter.test.ts`, `measures.test.ts`, `evaluate.parity.test.ts`, `evaluate.fixture.ts`, `diff.test.ts`, `scenes.test.ts`, `testKit.ts`, `kit.fixture.ts` (2,212 lines).
- `apps/api/src/ai/propose/relation-graph.ts`, `relation-graph.spec.ts`, `roles-vocabulary.spec.ts`.
- `RENODA_PHASE_2_PROGRESS.md`.

**Phase 2: edits to existing files**
- `apps/api/src/ai/propose/pipeline.ts` (4 graph sites; section 8).
- `proposal-trace.ts:28-29`.
- `apps/api/src/config/env.schema.ts:238-244` and `env.schema.spec.ts`.
- `.env.example`.
- `SE/layout/index.ts:115-127`.
- `SE/layout/functionalQuality.ts`: measures import, optional fields, `geometricOf` / `applyScope` / `reportOf` exports.
- `designStandards.ts` + test: `reading.lampReachM`, `targeted.nextToMaxGapM`.
- Bench `exact-scenario-7.ts` (`GOOD_START_FLOOR` :50, flag states `on-graph` / `off-graph` :150-162, `tracedGraph` :333) and `exact-scenario-7.spec.ts`.

**Owner decisions D3/D4/D5 + ALREADY_GOOD (not Phase 2)**
- New: `SE/layout/diningMeasure.ts`.
- Engine sources: `designStandards.ts`, `effective.ts`, `diningArchetypes.ts`, `functionalQuality.ts`, `cohesion.ts`, `seatingArchetypes.ts`, `index.ts`, `rules/servingPath.ts`, `rules/tableClearance.ts`.
- API: `living-guard.ts` + spec, `pipeline.ts` (ALREADY_GOOD), `pipeline-quality.spec.ts`.
- Engine tests: `ai14`, `ai19`, `e9b`, `e9c`, `noLoss`, `diningArchetypes.test`, `designStandards.test`, `functionalQuality.test`.
- Bench specs: `dining-serving`, `place-card-mixed`, `seating-quality`, `step2`, `tv-dining-bad-start`, `tv-dining-rearrange`, and `exact-scenario-7.spec` (line about 130).

**Owner decision D2 (A/B)**
- `apps/api/test/live/ab-relations-context.live.ts` (new).
- `RENODA_RELATIONS_CONTEXT_AB.md` (new).

**Files changed by both Phase 2 and the owner decisions:** `designStandards.ts`, `functionalQuality.ts`, `index.ts`, `pipeline.ts`, the exact-7 bench files, `designStandards.test.ts`.

**Pre-existing (Phase 1 / AI-31, committed):** everything else, for example `groups.ts` and the legacy slug tables, which are untouched.

**Post-review fixes in progress** (another agent, now): `pipeline.ts`, `effective.ts`, `env.schema.ts`. See section 13.

---

## 13. Test results and performance

**Final full suite** (orchestrator, 2026-12-02 05:11-05:16, run once, **before the post-review fixes**; logs in scratch `phase2/final/`) [T]

| Suite | Result |
|---|---|
| tsc engine / api / web | 0 errors |
| scene-engine (all) | 331 files, **8817 passed, 1 skipped** |
| graph unit tests (agent A run) | 9 files, 558/558 |
| api `src/ai` | 2116/2116 |
| api (all) | **4717/4717** |
| web (all) | **7043 passed, 3 skipped** |
| web AI | 505/505 |

**Bench** (19 files, each run separately) [T]

| File | Result |
|---|---|
| exact-scenario-7 | 131 + 10 xfail |
| presentation-checklist | 65 + 3 xfail |
| tv-dining-bad-start / rearrange | 3 / 6 |
| dining-serving | 14 |
| scenes-ai31 | 26 |
| seating-quality | 7 |
| seating-attempts | 6 |
| place-card-mixed | 7 |
| no-item-lost-by-rule | 3 |
| mixed-zoning | 2 |
| lone-sofa-mixed | 2 |
| step2 | 6 |
| step3b | 6 |
| step3c | 3 |
| trace | 5 |
| bench | 9 |
| d2 | 1 |
| design-rules-c | 6 + **1 failed** (known pre-existing a-capture-1, `TypeError: Cannot read properties of undefined (reading 'room')` at `scenes.ts:46`) |

- **exact-7 grew** from 114 + 8 to 131 + 10: 17 new tests and 2 new expected fails (graph arms, `GOOD_START_FLOOR`). In every arm (good, bad and floor start; `on-graph` vs `on`, `off-graph` vs `off`), the final scene, warnings and failure are identical [T].
- **API specs** (`relation-graph.spec.ts`) [T]:
  - flag off: the graph is never built;
  - shadow without an observer: not built;
  - shadow with an observer: built once, and the response plus other events are byte-identical with timings stripped;
  - a failing build leaves the response unchanged.
- **Flaky test:** the `areas.performance.test.ts` asymptotic timing tripwire failed once under load during the work and passed 6/6 when run alone [T].

**Performance** [T]

Engine, per scene (scratch `d/perf.json`):

| Scene | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 |
|---|---|---|---|---|---|---|---|---|---|---|
| nodes / edges | 3/6 | 5/17 | 8/24 | 10/34 | 6/11 | 4/7 | 6/8 | 3/7 | 7/11 | 8/25 |
| build ms | 2.28 | 1.04 | 0.80 | 0.97 | 0.58 | 0.35 | 0.42 | 0.36 | 0.47 | 0.57 |
| evaluate ms | 2.15 | 2.22 | 1.13 | 0.94 | 0.34 | 0.20 | **15.65** | 0.23 | 0.20 | 0.50 |

- Scene 1 includes first-call warm-up [N]. Scene 7's cost is the bedroom evaluation (`bedMetrics`).
- **Pipeline (bench):** build 0.57–3.28 ms, evalBaseline 0.19–1.25 ms, evalFinal 0.14–0.27 ms.
- **Default (flag off):** zero cost, because nothing is constructed [C].

### Post-review fixes (independent code review, 2026-12-02; no blockers were found)

1. **Single-group ALREADY_GOOD** (`API/pipeline.ts:1374`). The branch is now `verdict?.good && !keepInput && todayKeepsItems`.
   - A today result that lost a moved item (in its unplaced list or in `todayPre`) is never returned as ALREADY_GOOD, whichever label the gate kept.
   - Before this fix, an `input` verdict with no input group could ship it. Keeping the input works as before.
2. **FULL_ROOM ALREADY_GOOD** (`API/pipeline.ts` ~1983-1990). Today is disqualified only when it fails to place a seating-group item (`virtualSeatingItems`) or a moved item, in `today.result.unplaced` or `todayPre`.
   - This mirrors path 1 and matches the candidates, which are only held to `todayPlaced`.
   - An optional item that fits nowhere no longer blocks ALREADY_GOOD. The s31-3 case (sofa unplaced) is still disqualified.
   - New behaviour: a group item lost only in `todayPre` now also disqualifies today.
3. **Solver tuck residual band** (`L/effective.ts` ~800-810). The tucked and deep segments are clipped to `|x| <= half - width/2 - legInsetM`, and the pulled-out segment keeps the full side.
   - An end slot that cannot tuck is no longer "on target" at a tucked offset. Test: 1.3 m table, 0.45 m chair, tucked x = 0.6 gives a residual of 0.14 m (was 0).
4. **Comments only** (`apps/api/src/config/env.schema.ts:239-244`, `API/relation-graph.ts:12-13`). Values other than `off|shadow`, including `active`, are rejected at startup, like `AI_DESIGN_RULES`. The runtime reader also treats anything but `shadow` as off.

**Tests added:**
- `pipeline-quality.spec.ts`, describe "D3 follow-up", 4 tests. The two that must change were shown to fail with the pre-fix conditions restored.
- `e9c.test.ts`, "D3 residual band", 1 test.

**Re-run after the fixes** [T]:

| Check | Result |
|---|---|
| tsc (engine, api) | clean |
| engine full suite | 8818 passed + 1 skipped |
| api full suite | 4721/4721 (283 files) |
| placement benches | all 19 files equal the counts above; only design-rules-c a-capture-1 fails, as before |
| orchestrator spot check | pipeline-quality 11/11, e9c 44/44 |

The web suite was not re-run, because no web file changed after the full run.

---

## 14. Remaining limitations and regressions

**Scope**
- **Shadow-only.** No placement, score, candidate order or response is affected by the graph. No layout is better because of Phase 2 [C][T].
- **No live LLM test of the graph** [N]. All LLM relations in graph tests are scripted or captured.
- **B2 not done.** Legacy modules still use hand-typed slug tables. Only parity tests guard against drift.

**Graph model**
- **Reading groups:** the adapter drops them, because legacy cannot represent a reading group.
- **Reading-seat facing:** no template exists, so a reading chair turned to the wall is not a violation (scene 5 uses "lamp carried away" instead).
- **Extras' `ruleId`:** graph-only extras have no legacy ruleId, so `ruleId` is cast to the template id. The contract may need a dedicated field.
- **Wall-mounted TV through an LLM edge:** FQ falls back to best view, while the graph keeps the bound focal. Untested [N].
- **Shadow-only measures not owner-rated:** `storageFrontClear`, `againstWall`, `seatsPerSide`. The `chairOverlap` MeasureId is unused.
- **Local binding heuristics** (1.2 / 0.6 / 1.0 m, 5°, 0.1 m, 10%) are documented constants, not design standards.
- **The "context membership" switch** is tied to `armchairBinding: 'context'`. An open design question; see the bind.ts header.

**Flag**
- `AI_RELATION_GRAPH=active` (or any bad value) is **rejected by the env schema at boot**, while the runtime reader treats it as off [C]. Bad values crash the API at startup (review note).

**Owner-decision side effects (approved, not Phase 2)**
- **Tuck permission:** armrests are unknown, and the 5 cm leg inset is a judgement value.
- **Room depth:** `tvAvailableDepthM` on concave rooms is unverified.
- **Small TVs** (below about 39") get a far floor under 3.5 m.
- **Captured 41" input** passes the floor by 1 mm.
- **D3/D4 change flags-off production layouts:** numeric regressions in exact-7 flags-off scenarios that were already failing, the step2 / dining-serving outcome labels, the s31-3 hashes, and noLoss coffee NO_FIT.
- **The ALREADY_GOOD change** affects the live pipeline.

**Known failing or expected-fail**
- design-rules-c a-capture-1 (pre-existing).
- exact-7: 10 xfail, including the flags-off good start still wrecked (`KNOWN_MOVES`, final chairPullout 0.55 ×2, zones.separation 0.029).
- checklist: 3 xfail (cl-4, cl-6, cl-9).
- Not run: tv-dining specs with the graph flag on.

**Process:** a perf tripwire is flaky under parallel load.

---

## 15. Outstanding owner decisions

1. **Accept the 7 intentional differences as the new semantics?** ARMCHAIR_REASSIGNED, CHAIR_FACING_SIDE_NORMAL, SUPPORT_FLOOR_ALLOWED, SEAT_REASSIGNED, FOCAL_REASSIGNED, HEURISTIC_ROLE, MEMBER_REASSIGNED. Scene 4 shows a real legacy defect (8 false floor violations).
2. **D1 follow-up:** is the graph evaluator now "validated" enough to (a) replace the legacy FQ grouping as the gate's report source in shadow, and later (b) allow `quality.floor:active`? There is no live evidence yet.
3. **D2 follow-up:** keep `AI_RELATIONS_CONTEXT` off (recommended by the A/B), or re-test in rooms where the seating plan does not decide the scene?
4. **When to do B2:** re-point the legacy slug tables to `POPULATIONS`. This is the first step that touches placement code.
5. **Env behaviour for unknown `AI_RELATION_GRAPH` values:** fail at boot (current) or fall back to off?
6. **Judgement values from D3/D4:** the 5 cm leg inset, the small-TV far floor, and whether `tvAvailableDepthM` needs a concave-room fix.
7. **Thresholds of the graph-only extras** (storage front, against wall, seats per side, lamp reach 0.6, targeted next-to 0.6): owner rating before any Phase 3 use.
8. **Contract field for extras' rule ids** (instead of casting `ruleId`).
9. **Commit strategy:** everything is uncommitted on top of `16876fc2`, and the owner decisions and Phase 2 are mixed in several files.

---

## 16. Readiness for Phase 3

**Ready (verified)**
- A frozen, deterministic, serialisable graph with stable ids and hash, built once per proposal and evaluated many times without rebinding [C][T].
- Separate intended and satisfied layers. `EdgeResult` carries tier, measured value, limit, standard and normalised magnitude per edge. This is the raw material for an objective [C].
- Legacy parity under legacy options, and 0 unexplained differences under defaults on all fixtures [T].
- Templates carry `purposes` (generation, scoring, enforcement) and `target` values. The computed bands are resolvable from scene geometry [C].
- Phase 3/4 contracts exist as types (`G/phase3.ts`) [C].
- Low cost: about 1 ms per build or evaluation in typical scenes [T].
- A trace and bench arms that make before/after comparisons cheap (`on-graph` / `off-graph`, `tracedGraph`) [T].

**Not ready**
- Nothing produces or consumes the Phase 3/4 types yet: no candidate generator, no objective, no group-move search [C].
- B2 is not done: the placement engine's grouping is still legacy.
- No live-LLM evidence for graph binding from real relations [N].
- The extras' thresholds and several heuristics are not owner-rated.
- The flags-off good-start wreck is still open (the graph measures it; nothing prevents it).

**Assessment:** **ready to start Phase 3 in shadow.** A generator or objective can consume the graph and run alongside `leastBad` without risk. It is **not** ready for any active enforcement or placement change until the owner decisions in section 15 (1, 2, 4) are made and a live shadow run has been reviewed.

---

## 17. Recommended API interfaces for Global Layout Scoring

**Existing contracts** (`types.ts:595-672`) [C]:
```ts
export interface CandidateAnchor {
  edgeId: string; nodeId: string; templateId: string;
  pose: Pose2;
  tier: 'target' | 'preferred';
  slack: { alongM: number; lateralM: number; angleDeg: number };
  wallIndex?: number;
}
export type CandidateAnchorGenerator = (graph: RelationGraph, scene: SceneDocument, edge: IntendedEdge, ctx: GraphEvalContext) => readonly CandidateAnchor[];
export interface GroupTransform { dx: number; dz: number; dRotation: number; pivot: 'anchor' | 'centroid' }
export interface GroupMoveSet { groupId: string; nodeIds: readonly string[]; rigid: boolean; transforms: readonly GroupTransform[] }
export interface PreservationPolicy {
  locked: ReadonlySet<string>;
  targeted?: { ids: ReadonlySet<string>; referenceId?: string };
  preserveSatisfiedEdges: boolean;               // an edge 'ok' at baseline may not become worse
  maxDisplacementM?: Readonly<Record<string, number>>;
}
```
```ts
export interface ObjectiveTerm { edgeId: string; templateId: string; tier: 'floor' | 'comfort' | 'aesthetic'; value01: number; weight: number }
export interface LayoutObjective {
  key: readonly [geometricOk: 0 | 1, floorCount: number, floorExcess: number, comfortCount: number];
  terms: readonly ObjectiveTerm[];
  comfortScore: number; aestheticScore: number; total: number;
}
export interface LayoutComparison {
  a: LayoutObjective; b: LayoutObjective;
  winner: 'a' | 'b' | 'tie';
  decidedBy: 'geometricOk' | 'floorCount' | 'floorExcess' | 'comfortCount' | 'total' | 'tie';
  regressedEdges: readonly string[];
}
```
`LayoutObjective.key` has the same order as `compareLayoutQuality` (FQ:369: geometric ok, floorCount, floorExcess, comfortCount) [C].

**Recommended functions (proposals, not implemented [N])**
```ts
export interface ObjectiveWeights { tier: { comfort: number; aesthetic: number }; byTemplate?: Readonly<Record<string, number>> }
/** Pure: one term per scored edge (purposes includes 'scoring'), value01 = min(1, EdgeResult.magnitude); key from evaluation.report. */
export function layoutObjectiveOf(graph: RelationGraph, e: GraphEvaluation, w?: ObjectiveWeights): LayoutObjective;
/** Lexicographic on key, then total; regressedEdges = edges ok in baseline worse in candidate. */
export function compareLayouts(graph: RelationGraph, a: GraphEvaluation, b: GraphEvaluation, policy?: PreservationPolicy, w?: ObjectiveWeights): LayoutComparison;
export function regressedEdges(baseline: GraphEvaluation, candidate: GraphEvaluation): readonly string[];
export function preservationPolicyOf(graph: RelationGraph, baselineEval: GraphEvaluation, o?: { maxDisplacementM?: Record<string, number> }): PreservationPolicy;
export const candidateAnchorsFor: CandidateAnchorGenerator;             // templates with purpose 'generation'; target tier first
export function groupMoveSetsOf(graph: RelationGraph, scene: SceneDocument): readonly GroupMoveSet[];  // keeps group-forming edges ok
```

**Design rules for the scorer**
1. **Floor is a constraint, not a weight.** The `key` decides first, so a weighted sum can never trade a floor breach for comfort.
2. **Terms are normalised:** `value01 = min(1, excess / EXCESS_UNIT[unit])`, already computed as `magnitude`. Weights come from DS or a weight table, never from per-module literals.
3. **Extras score only after owner rating.** Until then their weight is 0 and they stay in the trace.
4. **`preserveSatisfiedEdges` makes "good input stays good" checkable per edge.** The exact-7 `GOOD_START_FLOOR` case is the acceptance test: a candidate that regresses any edge that was ok at baseline loses.
5. **The LLM proposes intent** (edges with `llmRelation` provenance, `seatingIntent`); **the engine chooses geometry.** The scorer must never read LLM free text.
6. **Roll out in shadow first.** Compute `LayoutComparison` next to `leastBad` and trace any disagreement. Only then reserve `AI_RELATION_GRAPH=active`, which today is rejected by the schema.
7. **Keep the API surface engine-side and pure.** `RelationGraphRun` stays the only API entry point, so the pipeline keeps one call site per proposal.

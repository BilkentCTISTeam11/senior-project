# Renoda S4.3 — Aesthetic Intelligence and Visual Composition

## Verdict

**CONDITIONAL GO for S4.4, with production activation NO-GO.** S4.4 is limited to offline, read-only personalization architecture and evaluation work.

`visual-v1` is a deterministic, read-only, versioned assessment layer. On the frozen benchmark it has:

- no false alarms without caller preferences;
- honest `unavailable` / `unmeasurable` results for missing metadata;
- no penalty for acceptable asymmetry.

The evidence for usefulness is weak in two ways:

1. **Detection recall is low.** It is 6/31 without preferences and 9/31 with them. Most dimensions are only measured and carry no verdict.
2. **The offline arm B never changed a selection.** Across 22 matched pools it reordered 0 times, kept arm A 9 times and returned retained alternatives 13 times. No improvement or regression was observed.

The layer is safe as evidence, but it is not yet a selection signal.

The conditions for S4.4 are listed in §14.

S4.3 made no provider calls and no production, proposal-path or editor changes.

## 1. Architecture

```text
Effective room + scene + catalogue dims (itemDims) + intended relation graph
  + optional caller-resolved appearance tags (item id → materials/colours/styleTags, source 'catalogue-tag')
  + optional caller preferences (balance per group, centred weight, regular rhythm)
        │
        ├─ Stage 1 (O(n), every candidate): alignment axes, group cohesion, weight proxies, proportion,
        │                                   footprint occupancy, focal organisation, intent-aware symmetry, rhythm,
        │                                   appearance availability
        ├─ Stage 2 (bounded, finalists only): existing S4.2 functional-zoning analysis + walkway raster
        └─ VisualCompositionReport: per-dimension observations, EN/TR, limitations, no score
                │
                └─ offline only: compareCandidatesVisual (re-orders only inside the selector's near-tie set)
```

Code lives in `packages/scene-engine/src/layout/visual-composition/`:

| File | Content |
|---|---|
| `knowledge.ts` | `VISUAL_KNOWLEDGE_V1` |
| `measures.ts` | Stage-1 measures |
| `appearance.ts` | Tag availability and the future contract |
| `assessment.ts` | `assessVisualComposition`, `spatialEvidenceOf`, `VisualCompositionCache` |
| `explanation.ts` | EN/TR text |
| `candidate-comparison.ts` | Offline adapter |
| `index.ts` | Exports |

The only edit outside this directory is one re-export line in `layout/index.ts`. Nothing in `apps/` imports the module, which an independent review grep confirmed. No proposal, chat, editor or solver path calls it.

## 2. Reused infrastructure

Reused rather than duplicated:

- **V1 standards:**
  - `DESIGN_STANDARDS.alignment.axisSnapDeg` (15°) and `orientationDeg` (10°);
  - `contactM`;
  - `QUALITY_LIMITS.relatedGapM` (0.6 m);
  - the focal cone of the existing templates.
- **Geometry and identities:**
  - `itemDims` / effective product dimensions;
  - `effectiveRoom`;
  - the relation graph and `RoleAssignment`;
  - the functional-zoning hierarchy (room / activity / group ids, S4.2);
  - `poseHashOf` and `candidateIdOf`;
  - FNV-1a `hashOf`.
- **Search and selection:**
  - `optimizeLayout` (hierarchical search) as the only candidate generator;
  - `selectLayout` and the `ObjectiveKey` near-tie band for arms A and B.
- **Stage 2:** the S4.2 analysis and walkway raster, unchanged.

V1 (`67fe2476`) and spatial-v1 (`94fea5fe`) were not edited. V1's own aesthetic templates (`aligned:anchor>coffee`, `symmetry:bedside`) remain in V1 and are not re-implemented.

## 3. Knowledge extension `visual-v1`

**Hash `425268b2`.** It links V1 `67fe2476` and spatial-v1 `94fea5fe`. It is immutable (deep-frozen) and pinned by `visual-composition.test.ts`.

### 3.1 Assessment inventory

| ID | Dimension | Units | Applicability | Provenance | Default evidence class |
|---|---|---|---|---|---|
| `vc:alignment.axes` | alignment | deg, count | ≥2 placed floor items, rugs excluded | reuses `DESIGN_STANDARDS.alignment`; the near-miss lower bound 0.5° is Renoda provisional | objective; divergent = outside the referenced limit |
| `vc:cohesion.group` | cohesion | ratio, m, count | functional group with ≥2 placed pieces | reuses `QUALITY_LIMITS.relatedGapM`; compactness ≥0.30 is Renoda provisional | objective / provisional recommendation |
| `vc:weight.distribution` | visualWeight | m², m³, ratio, m | group with ≥2 pieces | footprint area and bounding volume are Renoda provisional proxies (**not mass or perceived salience**); measured about the group or focal axis, not the room centre | observation only; judged only with caller preference `centred` (lateral fraction ≤0.25, provisional) |
| `vc:proportion.scale` | proportion | ratio | group with an anchor | objective size ratios; **no standard limit** | observation only |
| `vc:space.negative` | negativeSpace | ratio, m², count | room with ≥1 floor item | occupancy ≤0.45 is Renoda provisional; footprint overlaps are not subtracted in stage 1 | objective / provisional |
| `vc:focal.organisation` | focal | deg, count | a registered focal is bound (TV only) | registry knows only TV focals | observation; `unmeasurable` without a bound focal |
| `vc:balance.symmetry` | balance | m, ratio, deg | **role pattern:** bed plus two bedside supports only; any other mirror pair only with caller preference `symmetric` | position residual 0.10 m and size residual 0.10 are Renoda provisional | objective / provisional; `asymmetric` / `any` preferences are never judged |
| `vc:rhythm.repetition` | rhythm | ratio, count | ≥3 collinear items of one category | spacing CV ≤0.25 is Renoda provisional and applies only with caller preference `regular` | observation only without preference |
| `vc:appearance.availability` | appearance | count | always | catalogue tags only | `unavailable` without tags; with tags, `observed` with `catalogue_tags_unverified` and `no_harmony_or_style_compatibility_inference` |

### 3.2 Observation contract

Each observation carries:

- `id`, `version: 'visual-v1'`, `dimension`;
- `scope {roomId, zoneIds, groupIds}`, `itemIds`, `roles`;
- `status`: `observed`, `consistent`, `divergent`, `not_applicable` or `unmeasurable`;
- `measurements[{name, value, unit}]` at full precision;
- optional `reference`;
- optional `preference {intent, basis: 'role_pattern' | 'caller'}`;
- `evidenceStatus`: `objective`, `provisional-recommendation`, `subjective-preference` or `unavailable`;
- `confidence`, `reason`, `band`, `limitations[]`;
- `explanation {en, tr, params}`.

The report also carries the knowledge, base, spatial, graph and pose hashes; `byDimension`; and `missingDimensionIds`. **There is no aggregate or score field** (tested).

### 3.3 Read-only and honesty guarantees

All are tested:

- Inputs are deep-frozen in tests and never mutated.
- Repeated runs are deterministic.
- A group with any member or anchor lacking dimensions becomes `unmeasurable` with reason `missing_dimensions`, confidence low, and is excluded from ranking.
- Volume is reported only when every height is known; otherwise the limitation `volume_unmeasurable` applies and footprint area is used.
- Preferences never become constraints. They only change which observations are judged and how they are labelled.

No external citations or professional validation are claimed. Every new number is labelled Renoda provisional.

## 4. Appearance-metadata inventory

| Source | Fields | Status |
|---|---|---|
| Prisma `Product` | `materials String[]`, `colours String[]`, `styleTags String[]` (free-text catalogue tags); `width` / `depth` / `height` | Tags exist in the schema. **0 of 267** records in `seed-v2-metadata.json` populate any of them; the bulk importer does not reference them. |
| Scene `PlacedItem` | no colour, finish or material fields | — |
| Surfaces | `MaterialRef.colorHex` / `key` on floor, walls, ceiling, structure and zone finishes | Surface finishes, not furniture. |
| Lights | `colorTemp`, `intensity` | Fixture parameters only. |
| `ProductDims` (engine) | carries none of the tag fields | — |
| Texture, mass, finish, lighting quality, natural light | — | Absent. |

Consequences:

- Appearance arrives only as an optional, caller-resolved map.
- Tags are labelled as catalogue claims, not observed properties.
- No colour harmony, style compatibility, texture, salience or lighting judgement is made.
- With today's seed, `vc:appearance.availability` reports `unavailable` for every product.

**Future extension contract.** `AppearanceObservationV2` in `appearance.ts` is typed and unused. Its fields:

- measured colour (space plus value plus source: image / spec / manual);
- finish and texture descriptors;
- lighting context;
- provenance and confidence per field.

It is to be filled only by a reviewed enrichment pipeline. That pipeline is out of scope here: no image model, no external enrichment, no style classifier.

## 5. Example measured assessments

From the frozen corpus with the scene's catalogue tags; full set in `/tmp/renoda-s4-3/examples.json`.

| Scene / layout | ID | Status / evidence | Measurements | EN / TR |
|---|---|---|---|---|
| multipurpose / misaligned work corner | `vc:alignment.axes` | divergent / provisional recommendation | aligned 5, near-miss 1, max near-miss 11.459° | "Alignment with the room axes — outside the referenced limit (…)" / "Oda eksenleriyle hizalama — başvurulan sınırın dışında (…)" |
| bed and nightstands / one shifted | `vc:balance.symmetry` | divergent / provisional recommendation (`basis: role_pattern`) | position residual 0.30 m, size 0, facing 0° | text states it is implied by the furniture pattern, not a user preference (fixed in `2243a304e`) |
| bed and nightstands / mirrored | `vc:balance.symmetry` | consistent / objective | residuals 0 m, 0, 0° | — |
| aligned group | `vc:weight.distribution` | observed / objective (no verdict) | footprint 2.75 m², volume 2.041 m³, lateral offset 0 m | limitations `proxy_not_mass`, `axis_is_anchor_facing` |
| aligned group | `vc:space.negative` | observed | occupancy 0.092, occupied 2.75 m², max quadrant share 1 | limitations `footprint_overlaps_not_subtracted`, `no_free_space_raster_in_stage_1` |
| any scene without a TV | `vc:focal.organisation` | unmeasurable / unavailable | — | "No registered focal object is bound." / "Bağlı kayıtlı bir odak nesnesi yok." |
| balanced, asymmetric living | `vc:cohesion.group` | divergent / provisional recommendation | compactness 0.295, max gap 2.9 m, detached 3 | Known wording issue: the divergence comes from the provisional compactness band but is worded "referenced limit" because the descriptor's reference is `relatedGapM`. Tracked in §12. |

## 6. Frozen benchmark and methodology

The benchmark was authored by an independent worker (WA) **before any assessment code existed**, using its own oracle and importing only `@keyif/scene-schema` types and schemas. It was committed first in `b521f2ebe`.

The assessment author (WB) stayed blind to `benchmark/**` and `evaluation/**` throughout, and the independent reviewer also did not open them.

**Pins:**

- corpus SHA-256 `891343ba1e831dd68e3b424217b9a048e0ae6cbcdb0cf031b9ab7c194b7397fb`;
- oracle source SHA-256 `1ddafe63ab20492443fbe87d3108db338184020dbe41995bb98cf98c598ca6e8`.

The freeze test passes 47/47.

**Corpus.** 19 scenarios, 58 layouts, 35 probes (34 geometry-basis and 1 synthetic judgment, `conversation-feel`, which is validated structurally only), 33 pairs and 6 unseen specs. Covered cases:

- aligned vs misaligned groups;
- balanced vs concentrated weight;
- acceptable asymmetry;
- appropriate symmetry (bed with nightstands, sofa flanked by lamps);
- disproportion (oversized sofa, undersized rug and table);
- competing focals;
- weak vs coherent seating;
- fragmented vs concentrated negative space;
- a multipurpose room and an L-shaped room;
- missing style metadata and missing dimensions;
- mirrored ties;
- two trade-offs where aesthetics would harm circulation or ergonomics (entry clearance, knee clearance);
- a preference-dependent pair;
- rhythm for dining chairs and a shelf run.

**Labels.** "Geometry" labels are reproduced by the independent oracle under authored tolerances. All tolerances are "Renoda provisional benchmark tolerance". No expert or interior-designer validation is claimed. The `tv` height of 1.3 m and the unseen specs' protected rectangles are authored placeholders.

**Selection methodology** (frozen in `corpus.ts` / `methodology.md`):

- Priority order: (1) safety and authorization, (2) mandatory intent and protected objects, (3) functional and circulation, (4) ergonomic and aesthetic.
- A gate failure can never be offset by aesthetics.
- A repair of a gate failure earns no aesthetic credit.
- Tie bands are authored.
- The outcome "no satisfactory alternative" exists.
- Up to 3 valid alternatives are retained when unresolved.

**Arm-A freeze.** The arm-A selections and the oracle judgements of every pooled candidate were frozen in `7e77a8aa4` (sha `2c1089ff42ba9eaa75926b2d92cffeb64694951fe6fe06ed1670006f24aca5dd`) **before arm B was wired**. The later edit to `pools.testkit.ts` is additive: it exposes the pool, the selection and the selector timing. It was inspected, and the pin still passes.

## 7. Assessment results (projection of frozen probes)

The probe→assessment mapping was written from the API description before results were seen:

| Mapping kind | Cells |
|---|---:|
| Direct | 34 |
| Proxy | 28 |
| Observation-only | 25 |
| Coverage gap | 17 |

The 17 gap cells are the shared-centre-line spread of the alignment probes, which `visual-v1` does not measure.

Denominators: 104 probe×layout cells, of which 31 are labelled issues, 60 acceptable and 13 controls. Pass/fail coverage is counted over the 91 non-control cells.

**Definitions:**

- Precision = TP/(TP+FP).
- Recall = TP/labelled issues. Gaps, observation-only cells and absent observations count as misses.
- "Observed, no judgment" is a measurement without a verdict and is never a detection.

### 7.1 Overall

| Config | Precision | Recall | Pass/fail coverage | False alarms (acceptable) | Control agreement | Observed, no judgment |
|---|---:|---:|---:|---:|---:|---:|
| neutral (no preferences) | **6/6** | **6/31** | 20/91 | **0/60** | 9/13 | 46/91 |
| preferred (benchmark-implied caller preferences: regular rhythm, centred weight, symmetric where symmetry is required) | **9/12** | **9/31** | 26/91 | **3/60** | 9/13 | 40/91 |

Preferred-config misses by cause: 12 observed-no-judgment, 4 gap, 4 absent (no pair formed), 1 predicted acceptable, 1 other.

### 7.2 Per assessment, neutral (preferred where different)

| Assessment | Labelled issues | Precision | Recall | Pass/fail coverage | False alarms | Control agreement |
|---|---:|---:|---:|---:|---:|---:|
| `vc:alignment.axes` | 2 | 2/2 | 2/2 | 12/12 | 0/10 | – |
| alignment centre-line (gap) | 4 | – | 0/4 | 0/16 | 0/12 | 0/1 |
| `vc:balance.symmetry` | 6 | 3/3 | 3/6 | 4/9 | 0/3 | 3/3 |
| `vc:cohesion.group` | 2 | 1/1 | 1/2 | 4/4 | 0/2 | – |
| `vc:rhythm.repetition` | 2 | – (pref. 1/1) | 0/2 (pref. 1/2) | 0/5 (pref. 1/5) | 0/3 | 1/1 |
| `vc:weight.distribution` | 4 | – (pref. 2/5) | 0/4 (pref. 2/4) | 0/14 (pref. 5/14) | 0/10 (pref. **3/10**) | 0/2 |
| `vc:focal.organisation` | 2 | – | 0/2 | 0/4 | 0/2 | – |
| `vc:space.negative` | 1 | – | 0/1 | 0/8 | 0/7 | – |
| `vc:proportion.scale` | 5 | – | 0/5 | 0/12 | 0/7 | 0/1 |
| `vc:appearance.availability` | 3 | – | 0/3 | 0/7 | 0/4 | **5/5** |

Notes on the results:

- Appearance availability matches every missing-metadata control (5/5). This confirms that missing metadata produces no false evidence. Its 3 "issues" are tag-coherence labels, which `visual-v1` deliberately does not judge.
- The 3 preferred-config false alarms come from the caller-preference `centred` weight check flagging acceptable off-centre groups. A caller preference that conflicts with the author's acceptability label is exactly the subjective layer that later personalization must weigh. It never acts as a constraint.

### 7.3 Pairwise ordering

The ordering is a dimension-count Pareto view of two reports. The neutral config is shown; the preferred config is identical except that one `a` pair moves from indeterminate to agree.

| Expected | Agree | Indeterminate | Disagree / differs |
|---|---:|---:|---:|
| `a` (18) | 4 | 12 | 1 |
| `b` (3) | 0 | 2 | 1 |
| `tie` (9) | 8 | – | 1 |
| `tradeoff-functional-wins` (2) | 2 × no aesthetic preference expressed (functional gate decides; correct) | | |
| `preference-dependent` (1) and synthetic (2) | no preference expressed (reported separately) | | |

The one `a` pair not shown in the table has no counted verdict in the artifact.

Ordering is mostly indeterminate because most dimensions are observation-only.

## 8. Matched offline candidate comparison

**Setup.** Arms A and B use identical pools, constraints and preservation:

- 22 pools: 16 benchmark scenarios seeded from their worst-labelled layout, plus 6 unseen specs seeded by the production `solveLayout`.
- All candidates come from the existing `optimizeLayout` with offline caps: beam 16, 256 evaluations, no deadline.
- **Arm A:** existing `selectLayout`.
- **Arm B:** `compareCandidatesVisual` over the same pool and selection. It may re-order only inside the selector's near-tie set and re-checks per member:
  - head equality on all 12 objective head fields;
  - safety, intent and restriction fields;
  - status;
  - the unplaced `{itemId, reason}` set;
  - unreachable openings;
  - pool and id consistency.
- **Arm B falls back to arm A** when:
  - the decision was a baseline decision;
  - `acceptable` is false;
  - the graph is unresolved;
  - the band holds fewer than 2 candidates;
  - visual evidence is unavailable;
  - a ranked dimension is not measured by every band member.
- Ranking is a Pareto comparison of divergence counts over alignment, cohesion, negative space and focal, plus balance and rhythm only with intent. There is no score.

**Results** against the frozen oracle (identical for the neutral and preferred configs):

| Outcome | Pools |
|---|---:|
| B re-ordered | **0/22** |
| B kept A (`a_retained`) | 9/22 (6 A not acceptable, 2 baseline decision, 1 band too small) |
| B reported a visual tie and retained alternatives | 13/22 |
| Oracle class: improved / regressed | **0 / 0** |
| unchanged | 6 |
| retained-alternatives | 13 |
| no satisfactory alternative | 3 (`l-shaped-room`, `unseen-l-shaped-living-dining`, `unseen-narrow-living`) |
| B selected outside A's near-tie set or with different head fields | **0/22** |
| B turned a gate-passing A choice into a gate-failing one | **0/22** |

**Selection vs generation:**

- A gate-passing candidate exists in 19/22 pools.
- The oracle's best candidate beats arm A in 7/22 pools. In all 7 it lies inside A's near-tie set (7/7), and it lies in B's band in 4/7.
- B retains it as an alternative in 4/7. In the other 3, B abstains because A is not acceptable.
- So the engine *generates* better candidates in about a third of pools, but `visual-v1`'s ranked dimensions do not *select* them. The 13 ties come from identical ranked-dimension profiles across whole bands, not from the stage-2 budget.

**Trade-off safety.**

- `tradeoff-entry-clearance`: B kept A (not acceptable).
- `tradeoff-knee-clearance`: retained alternatives with no re-order.
- No aesthetic preference overrode a functional gate.

**Finding to carry forward.** The retained-alternative sets are large (14–17) and are not filtered by the oracle's protected-rectangle gate. In `unseen-living-tv-west`, 14 of 16 retained alternatives fail the oracle's authored protected-area gate, and `unseen-studio-multipurpose` has 10 such. They pass the engine's own head fields, so the authored protected rectangles are not part of the engine's intent. **Any future presentation of alternatives must re-run authoritative intent, protection and final verification per alternative and cap the list.** This matters for S4.4; see §14.

## 9. Performance and evaluation budget

**Stage 1** (`assessVisualComposition`, warm, per candidate):

| Items | n | Median | p95 |
|---|---:|---:|---:|
| 3–4 | 205 | 0.11 ms | 0.23 ms |
| 5–6 | 102 | 0.15 ms | 0.24 ms |
| 7–9 | 34 | 0.20 ms | 0.32 ms |
| 10+ | 17 | 0.19 ms | 0.23 ms |

**Adapter.**

- Cold, per pool where it ran: about 68–154 ms. This is dominated by the 3 stage-2 S4.2 analyses (about 25–50 ms each at these room sizes, consistent with S4.2).
- Warm repeat: about 1 ms, with no new stage-1 or stage-2 work.
- Arm A's selector takes 0.3–106 ms on the same pools.

**Counts.** Per band of 16, the adapter runs 16 stage-1 assessments and 3 stage-2 analyses. Across the 13 tie pools, stage 2 runs 39 times in total. In the full raster model every candidate would need a raster: 22 pools × 17 candidates.

**Finalist budget:**

| Finalists | Stage-2 total | Total time | Outcomes |
|---:|---:|---:|---|
| 1 | 13 | 555 ms | identical |
| 3 (default) | 39 | 1,597 ms | identical |
| 5 | 65 | 2,626 ms | identical |

Extra stage-2 budget buys nothing on these pools.

**Cache and determinism.**

- Keys:
  - immutable room facts are keyed by floor polygon;
  - scene-dependent results are keyed by pose hash, the full room document, scene fields other than items, per-item resolved dims, params, config and variant, the graph hash, the knowledge hash, appearance and preferences.
- Cached reports are deep-frozen.
- Invalidation tests cover room, opening, product dimension, params, variant and pose changes. Obstacle-dependent stage-2 results are never reused across scene changes.
- Two cold processes gave equal semantic hashes for all 22 pools in both configs.

**Interaction paths.** Nothing runs on editor pointer movement or rendering paths. Solver-pool migration was not attempted.

## 10. Independent review

A blind reviewer (Code Reviewer, Sonnet) audited `93d2e005e` with executable probes. All findings were fixed in `2df15f190`, and the layer was then measured.

**HIGH:**

1. The cache key omitted room, openings, products and params. A probe got a stale occupancy of 0.323 vs a fresh 0.0808.
2. The adapter treated an absent dimension as zero divergence. Moving a nightstand so that balance became not-applicable "won".
3. Greedy, order-dependent symmetry pairing flagged staggered dining chairs.

**MEDIUM:**

- unplaced sets compared by count only;
- the selection/pool pair not cross-checked;
- shared mutable cached reports;
- partial groups with missing dimensions reported at normal confidence.

**LOW:** explanation wording. An Opus follow-up (`2243a304e`, text only, 87/87 tests re-run) also separated "implied by the furniture pattern" from "caller preference" and localised the intents in Turkish.

**Not re-reviewed:** the round-2 fixes were not given a second independent review. They are covered by their own regression probes and by the blind benchmark run.

## 11. Regression results

All runs had `ANTHROPIC_API_KEY` blank. Logs are in `/tmp/renoda-s4-3/`.

| Suite | Result | Log |
|---|---|---|
| Engine: `visual-composition`, `design-knowledge` (incl. **V1 legacy-baseline 18/18 fingerprints**, S4.1 freeze and benchmark), `functional-zoning` (S4.2 freeze and benchmark), `graph`, `designStandards`, `walkway` | 29 files, **900/900** | `final-engine.log` |
| `visual-composition` after the explanation fix | 6 files, 87/87 | `expl-tests.log` |
| `itemDims.guard` | 1 failed / 1 passed: **pre-existing**, only `apps/api/src/ai/chat/design-tools.ts` lines (the documented 325 / 431 / 610 set). No hit from `visual-composition`. Assertions and allowlist unchanged. | `final-guard.log` |
| Scene-engine and API `tsc --noEmit` | clean / clean | `final-engine-tsc.log`, `final-api-tsc.log` |
| API `src/ai/propose`, `src/ai/layout`, `src/ai/capture` | 1,351/1,352. The one failure is the known `PooledLayoutRunner` timing test ("shares the solve queue…"); 7/7 on two isolated reruns. No `apps/` file changed since S4.2 (`git diff 4ba32ed63` touches no `apps/` or engine-core path). | `final-api.log` |
| Bench `renoda-bench` (S1–S4.0 scripted, safety and authoritative regressions) | 26 files, **740/740** | `final-bench.log` |
| `presentation-checklist` | 64 passed, 2 expected failures, **2 ordinary failures, both pre-existing**: scenario 9 "sofa has 1.5 m of room in front" and "the sofa moved". Same as S4.1/S4.2; assertions unchanged. | `final-checklist.log` |
| Frozen inputs | S4.1 corpus and oracle, S4.2 corpus and oracle, `docs/evals/**`, `docs/evals-plans/**` and S3.x frozen cases: no diff since `4ba32ed63`. The S4.3 freeze test passes 47/47 and the arm-A pin passes. | — |

Not run: no full suite, no live or paid evaluation, no browser run.

**Reproduce:**

```sh
RENODA_S4_3_ARTIFACT=/tmp/renoda-s4-3/s43 \
  pnpm --filter @keyif/scene-engine exec vitest run src/layout/visual-composition --maxWorkers=1
```

Artifacts are written to `/tmp/renoda-s4-3/s43.{assessment,matched-ab,performance,budget,pools}.json`. Pool generation takes tens of seconds under load.

## 12. Remaining evidence and metadata gaps

- **Measured but not judged.** Visual weight, proportion and negative-space distribution are measured but mostly unjudged. Proportion has no standard limit. Weight is judged only under a caller preference. The stage-1 occupancy ignores footprint overlaps.
- **Not measured.** Shared centre-line alignment spread is not measured (17 gap cells).
- **Focal.** Focal organisation knows TV focals only. Fireplace, art, window and bookcase focals are unavailable, so competing-focal detection is 0/2.
- **Symmetry.** Symmetry recall is 3/6. Three labelled breaks form no comparable pair.
- **Appearance.** Appearance data is absent in the seed (0/267). Colour, material and style coherence are not judged, by design.
- **Wording.** The cohesion divergence wording conflates the provisional compactness band with the referenced gap limit. `knowledge.ts` applicability text for symmetry still mentions opposite-side pairs, which since the fix apply only under caller preference. Correcting either changes the `visual-v1` hash, so it is deferred to `visual-v2`. The TR label "Ima edilen" should read "İma edilen", also deferred to `visual-v2`.
- **Benchmark limits.**
  - It is a single-author synthetic benchmark of small scenes.
  - The selection seeds are mostly engine-invalid authored layouts, so 6/22 A winners are "not acceptable" and B abstains.
  - There is no expert, user or live evidence.
- **Alternatives filtering.** Retained alternatives are not filtered by authoritative per-alternative verification (§8).
- **Carried forward from S4.0–S4.2:**
  - off/shadow legacy multi-target paths and silent conversion fallback;
  - approval friction for group and paired moves;
  - scope and residual lexical limits;
  - the slot-vs-parent `targetedMoveIds` mismatch;
  - solver event-loop isolation and the `PooledLayoutRunner` timing flake;
  - server-side per-action interaction history;
  - proposal allowance policy;
  - approval UI consistency;
  - English alias source and group attribution;
  - no new live correction or replanning evidence.

## 13. Proposed S4.4 personalization architecture (not implemented)

1. **Preference profile.**
   - A versioned, user-owned `DesignPreferenceProfile`:
     - activity priorities, such as conversation over TV, or work over guest;
     - functional-zone priorities;
     - balance intent per group (symmetric, asymmetric, any);
     - weight centring;
     - rhythm regularity;
     - style and appearance preferences stated as tag sets.
   - Every field carries provenance (explicit statement, accepted suggestion, or inferred) and a confidence.
   - Inferred fields never override explicit ones.
   - The profile is stored server-side with its own revision, and it is not client-trusted.
2. **Weighting over separate dimensions.**
   - Personalization weights the `visual-v1` and spatial-v1 dimensions, and the V1 ergonomic preference tiers, *after* the lexicographic hard levels: safety, authorization, mandatory intent, protected objects, functional floor and circulation.
   - Weights are explicit, bounded and shown in explanations ("chosen because you prioritise conversation; costs 0.2 m extra walk").
   - There is no global score. A ranking is a profile-weighted Pareto ordering inside the existing near-tie band, or within an explicit, user-visible relaxation of the comfort band.
3. **Multiple valid alternatives.**
   - Present up to K (≤3) alternatives that each pass authoritative intent, protection and final verification *individually*, closing the §8 gap.
   - Each alternative comes with a structured trade-off table.
   - When preferences are unresolved, alternatives are retained rather than a forced winner.
4. **Explanations.** Bilingual structured explanations cite rule IDs, knowledge versions, measured values and the preference fields that decided.
5. **Execution path unchanged.**
   - Any suggestion becomes a sealed action-plan card: server-owned request, authorization, revision integrity, physical safety, final verification, and **explicit approval** (design suggestions are always approval-gated and attributed as `design_suggestion`).
   - There is no auto-apply.
6. **Evaluation first.**
   - Freeze a held-out personalization benchmark before implementation: the same scenes under conflicting profiles, with expected preference-dependent orderings and must-not-override cases.
   - Run a matched offline A/B against the current selector, reporting per-profile agreement, regressions and the functional cost paid.

## 14. Verdict for S4.4: CONDITIONAL GO

The read-only layer is safe and honest, and preferences demonstrably change which observations are judged (§7). That is the hook personalization needs.

S4.4 may proceed, offline and read-only, under these conditions:

- **(a) Verify alternatives individually.** Implement per-alternative authoritative verification and capping before any alternative is surfaced.
- **(b) Improve detection before relying on selection.**
  - Bring detection to usable coverage before using `visual-v1` as a selection signal: centre-line alignment, non-TV focals, stage-2 negative space and judged proportion.
  - Do this in a `visual-v2` with a **new** frozen held-out benchmark, not by tuning to this one.
- **(c) Get a non-zero selection effect.** Show a non-zero, independently judged selection effect on engine-valid seeds. The current evidence shows 0 improvements and 0 regressions.
- **(d) Keep the execution path.** Every suggestion goes through the sealed plan, approval and verification path.

Production activation remains **NO-GO**.

## 15. Git checkpoint

All S4.3 commits are on branch `feat/ai-design-rules`:

| Commit | Content |
|---|---|
| `b521f2ebe` | benchmark freeze |
| `7e77a8aa4` | arm-A freeze |
| `93d2e005e` | `visual-v1` implementation |
| `2df15f190` | review fixes (all measured results are against this commit) |
| `370d7d57b` | evaluation harness, projection, A/B and performance |
| `2243a304e` | explanation wording |

- Starting point: S4.2 report `4ba32ed63`; reviewed S4.2 implementation `d2f1fc4a2cf8452ba62c2687a3326e0e566a3171`.
- This report is committed separately on top of `2243a304e`. No push, no merge, no S4.4 implementation.
- Working tree after the report commit contains only the pre-existing untracked `RENODA_S2_2_VERIFICATION_REPORT.md` and `apps/mobile/modules/capabilities/android/.gradle/`.

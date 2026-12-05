# Renoda S4.1 — Versioned Design Knowledge Layer

**Verdict: GO for S4.2 development as a read-only zoning layer. Production activation remains NO-GO.** V1 attaches versioned explanations to existing measurements and exposes where the engine lacks evidence. The independent benchmark found circulation and conversation gaps that S4.2 should carry forward explicitly. S4.1 made no placement or authorization decisions and performed no provider calls.

## Architecture and compatibility

```text
Design standards + graph templates + role registry + objective configuration
            │
            └── compileDesignKnowledge ── immutable v1 catalogue and content hash

Existing intended graph + materialized scene + catalogue dimensions + effective room
            │
            ├── graph measurements and tier resolution
            ├── geometry, layout-volume and opening-access checks
            └── assessDesignKnowledge ── per-rule evidence, EN/TR explanations, per-family coverage
```

Source paths below are relative to `packages/scene-engine/src/`.

- [`layout/design-knowledge/catalog.ts:127`](packages/scene-engine/src/layout/design-knowledge/catalog.ts#L127) describes the package and `compileDesignKnowledge` at line 437 compiles it on load. It validates the template and objective registries, stable IDs, selectors, role and measure vocabularies, unit and standard references, finite and ordered bounds, tier nesting, supported computed combinations, applicability and provenance. Templates, roles and standards remain the authoritative sources. The frozen snapshot contains derived values. Its content hash uses canonical key ordering, existing FNV-1a, order-sensitive template lists and a separate representation of the legacy infinite sentinel. The hash identifies catalogue data for reproducibility. It is a diagnostic identifier.
- [`layout/graph/evaluate.ts:93`](packages/scene-engine/src/layout/graph/evaluate.ts#L93) adds an optional measurement observer. It receives the exact measured subject and context, including computed TV bands, strict coffee-axis bounds and demoted floor results. The graph output schema and objective inputs retain their previous shape. The existing solver's hard opening-width references now read `DESIGN_STANDARDS.circulation.walkwayM.hard` at the existing 0.60 m value. The lower-layer editor validator and snapper retain the existing literal parity checks to preserve their dependency boundary.
- [`layout/design-knowledge/assessment.ts:116`](packages/scene-engine/src/layout/design-knowledge/assessment.ts#L116) binds the actual scene to the intended graph and uses the existing evaluator with intended subjects. It reuses `effectiveRoom` and the existing design-layer resolver, geometry checks, volume checks and walkway raster. It reports actual rule evidence with subject IDs, contextual roles, provenance, units, limits, physical issue codes and uncertainty. Missing dimensions use the existing `itemDims` path. A missing intended subject is unmeasurable, and a rule whose conditions do not apply has a separate state. Measurements and required dimensions are checked before showing recommendations. The result exposes per-family counts and contains no overall rating.
- [`layout/design-knowledge/explanation.ts:58`](packages/scene-engine/src/layout/design-knowledge/explanation.ts#L58) generates English and Turkish from the same evidence, with localized display numbers and full precision retained in the structured fields. `DesignSuggestionEvidence` in `assessment.ts:73` cites the graph, version, rule, item IDs, measurement and limits and requires approval. A future consumer would submit suggestions through the existing sealed card and action plan, validate authorization and revision, check physical safety and final intent, and obtain explicit approval. There is no chat, preview, editor, provider or new production flag integration here.

## V1 inventory, classifications and evidence

**Version `v1`, content hash `67fe2476`.** The inventory contains 36 stable IDs, including 34 existing graph templates and two safety descriptors. There are 15 functional role IDs, 100 compatibility registry entries, and 121 numeric standard leaves with unit and provenance. Of these, 97 are design or user-context values and 24 are operational. A V1 rule refers to 48 distinct leaves. The remaining leaves remain inventoried for consumers such as existing relationship binding, generator-side measurements, table and rug rules, and interaction handling.

- **Safety** `safety:geometry` and `safety:opening-access` record validator and layout-policy issues. Some validator warnings are layout-blocking under the existing policy, including door clearance and an unreachable opening. Other validator warnings remain advisory where reported. The route check reports the tested width and the opening IDs from the same raster pass as the save validator. This avoids a known divergence in the legacy solver's obstacle population for hanging dividers. A single-opening room can still have a physical door-swing issue.
- **Functional** 16 tiers, including viewing alignment, viewing distance, sight line, chair facing, pull-out, support, bed access and group separation. A functional finding does not assert a physical violation. The support relationship measures support state and does not model every contact surface.
- **Ergonomic** 19 tiers, for example chair pull-out comfort, seating and coffee-table distance, storage reach and lamp proximity. **Aesthetic** four tiers cover alignment, wall placement and bedside symmetry. **User preference** one tier covers explicit reference proximity. **Generation** six target tiers remain planning hints and do not produce pass/fail judgments. Safety has four catalogue tier descriptors for hard and advisory findings.
- [`layout/design-knowledge/provenance.ts:3`](packages/scene-engine/src/layout/design-knowledge/provenance.ts#L3) records ten repository source entries. Design values, objective calibration and tunable template literals are Renoda provisional. Roles, templates and interaction or search parameters are internally maintained. Definitions and the validator describe implemented behavior. Nothing in V1 establishes professional, accessibility or building-code validation. The dynamic TV bands depend on a catalogue width and room geometry. A TV-unit proxy or missing screen width produces no viewing-distance recommendation. Likewise, existing tuck calculations lack verified armrest, apron and leg geometry.

Example rows from the checked evaluation artifact:

| Rule and fixture | Actual measurement | Assessment |
| --- | --- | --- |
| `distanceBand:seat>coffee`, sofa and coffee table in `too-close` | 0.13 m between footprint edges, measured against the 0.30–0.55 m functional band | Functional violation. EN “Seat-to-table edge gap is 0.13 m.” TR “Oturma yeriyle sehpanın kenarları arasındaki boşluk 0,13 m.” |
| `distanceBand:viewer>focal`, `in-band` | 2.45 m from the seat front to the bound focal front. The room- and screen-dependent preferred band is 2.069–3.448 m | Satisfied. A missing TV product with the same unit produces an unmeasurable distance assessment. |
| `clearance:workSeat.back`, `ready` | 0.90 m pull-out measure, functional minimum 0.60 m and preferred minimum 0.75 m | Satisfied. These are existing engine values. |
| `safety:opening-access`, targeted regression with a divider | Window unreachable at the 0.60 m tested width | Hard layout-policy violation. The empty control is reachable. |

## Frozen benchmark and results

The pre-adapter freeze commit is `ab5c2774f`. The labelled corpus contains 15 independently constructed room scenarios, 39 layouts, 81 probes and 21 pairs. `benchmark/corpus.ts` freezes dimensions, poses, fixture thresholds, expected states, tie and trade-off labels. Its serialized SHA-256 is `524251ca1cbca564151b7d8d7e34a8130ea2f10a23bdd092079b6d336f40a6ef`. The independently implemented geometry oracle SHA-256 is `1e6a9c4fc5678d94df0e43ff98c0743dc6045771f36cefd980780232d7957597`. It uses its own footprint, angle, edge-distance, door-sweep, local approach and concave containment calculations. It imports document types only. Authored tolerances, useful paths, ergonomic preferences and symmetric choices are provisional judgments. The existing 18 graph/objective scenes form a separate compatibility tranche with pre-adapter fingerprints and no additional quality labels. No expert-rated or live-production tranche was collected.

`assessment-benchmark.test.ts` maps each independent probe to an existing rule or a coverage gap. It uses one intended graph per pair and keeps both the objective-key order and the selector result. Precision is TP divided by TP plus FP among labelled pass/fail observations. Recall is TP divided by all labelled failures, so unsupported failures count as misses. Coverage counts pass/fail measurements over all pre-registered observations, including availability controls.

| Family | Labelled probes | Pass/fail coverage | Precision | Recall |
| --- | ---: | ---: | ---: | ---: |
| Viewing | 19 | 18/19 | 4/4 | 4/4 |
| Living and conversation | 15 | 12/15 | 3/3 | 3/4 |
| Dining | 8 | 8/8 | 3/4 | 3/3 |
| Work | 13 | 13/13 | 3/3 | 3/3 |
| Circulation | 16 | 5/16 | undefined | 0/4 |
| Physical safety | 8 | 5/8 | 2/2 | 2/2 |
| Grouping | 2 | 2/2 | 1/1 | 1/1 |
| **Overall** | **81** | **63/81** | **16/17** | **16/21** |

Per-rule precision and recall denominators are `TP/(TP+FP)` and `TP/labelled failures`:

| Rule | Precision | Recall |
| --- | ---: | ---: |
| `faces:viewer>focal` | 1/1 | 1/1 |
| `distanceBand:viewer>focal` | 3/3 | 3/3 |
| `distanceBand:seat>coffee` | 2/2 | 2/2 |
| `inFrontOf:anchor>coffee` | 1/1 | 1/1 |
| `faces:diningSeat>table` | 1/1 | 1/1 |
| `distanceBand:diningSeat>table` | 1/2 | 1/1 |
| `clearance:diningSeat.back` | 1/1 | 1/1 |
| `faces:workSeat>desk` | 1/1 | 1/1 |
| `distanceBand:workSeat>desk` | 1/1 | 1/1 |
| `clearance:workSeat.back` | 1/1 | 1/1 |
| `safety:opening-access` | 1/1 | 1/3 |
| `safety:geometry` | 1/1 | 1/1 |
| `separation:group<>group` | 1/1 | 1/1 |

The other 23 rule IDs have no independent per-rule accuracy denominator. Totals include **1/52** false alarms among acceptable observations and **0/14** measured scenes flagged among 17 scenes whose authored applicable probes all pass. Three of those 17 have no matched negative observation and are excluded from the false-alarm rate. The dining false alarm occurs on a reversed chair. The oracle judges footprint gap while the existing rule measures the signed chair-front offset, so the two meanings diverge. The five misses are two longer door approaches, two window measures and one conversation-seat orientation. The door/sill probes do not measure continuous entrance-to-opening paths. Separate divider regressions exercise blocked connectivity, an empty-room control and a reachable route under a hanging divider. See the artifact for the full projection and independent measured values.

Of the 81 probes, 63 produced pass/fail, two were unmeasurable, three were not applicable and 13 were unsupported by the projection. Four of eight availability controls matched exactly. The remaining differences are unsupported sill measurements and a coffee table intentionally absent from a candidate but present in the immutable graph. Across every emitted rule row, including rows without an independent probe, there were 241 satisfied, 44 violated, 10 unmeasurable and 1,129 not applicable.

Objective ordering agreed with **19/20** scored pairs. The selector chose the independently preferred layout on **19/19** directional comparisons. The mirrored pair is a labelled design tie. The existing movement term ranks its baseline ahead. The remaining pair is an unscored door-approach and viewing trade-off with no pre-registered winner. This verifies comparisons among given layouts only. It provides no evidence of new candidate generation or improved live arrangements.

Two processes matched semantic result hash `2200ef37` with exact equality across five repeat assessments per layout. On this Mac, 195 timed assessments per process took 0.209 and 0.218 ms median, 0.362 and 0.435 ms p95. This includes the read-only assessment with geometry checks on the fixture set. It excludes graph construction, objective ranking and proposal or browser latency. No proposal route calls this adapter.

## Targeted verification and reproducibility

Logs and the full structured evaluation are under `/tmp/renoda-s4-1/`. Key evidence is `design-quality-v1.json`, `v1-review-probe.json`, `verification-status.txt`, `scene-engine.log`, `post-freeze-guards.log`, `itemDims-before.log`, `api-focused.log`, `renoda-bench.log` and both checklist logs. To reproduce the verification locally, run `bash /tmp/renoda-s4-1/verify.sh` from the worktree. The dataset can be measured separately:

```sh
RENODA_DESIGN_QUALITY_ARTIFACT=/tmp/renoda-design-quality-v1.json \
  pnpm --filter @keyif/scene-engine exec vitest run src/layout/design-knowledge --maxWorkers=1
```

- Engine targeted graph, standards, functional-quality, design-zone and structural verification **1,011 passed, one pre-existing dimension guard failed**. The post-review knowledge subset passed **38/38**. The test-only oracle uses raw frozen catalogue geometry in the repository's existing `.testkit.ts` convention. No allowlist changed. An isolated archive of `50b1efd85` reproduces the same three pre-existing hits in `apps/api/src/ai/chat/design-tools.ts:325,431,610`. The item-wall guard passes. The recorded test-only rename preserved the oracle SHA and corpus digest.
- `legacy-baseline.test.ts` matches the full old graph-report and objective fingerprints for **18/18** scenarios, including the exact living/dining, locked, targeted, unknown-category, concave and screen-size cases. Numeric standards and evaluated output remain unchanged. An independent review caught and the focused regression tests cover the hanging-divider false positive, the selected-screen metadata fallback, and unrelated ruled-out roles incorrectly treated as unmeasurable. Door-swing coverage and the acceptable-scene denominator were corrected in the benchmark projection without changing labels or thresholds. Engine and API type checks and the engine distribution build passed.
- API layout and capture units **43/43**. Scripted S4.0 and targeted/S1 safety tests **163/163** across seven bench files. Earlier frozen replay inputs under `docs/evals` and `docs/evals-plans` have no S4.1 diff.
- Presentation checklist before and after each has **64 passed, 2 expected failures and 2 ordinary failures**. Both ordinary failures are scenario 9, “sofa has 1.5 m of room in front” and “the sofa moved” when the requested wall already has a TV unit. Existing assertions and thresholds are retained. No full suite or live evaluation was run.

## S4.2 boundary and remaining risks

Start with a derived hierarchy of room, activity zone, group and role. Use the effective room polygon and existing design zones, immutable relation graph membership and provenance, and the existing opening and free-space measurements. Let incompatible activities share uncertain or overlapping regions in the read model, and expose cross-zone circulation and missing evidence as distinct assessments. Freeze new labelled circulation cases before adding coverage. Use the current search's zone representation only as a downstream consumer after the attribution and safety reviews. Preserve all operator authority in the existing sealed, revision-checked and verified execution paths.

Evidence gaps include continuous circulation across irregular rooms, window sill reach, conversation orientation without a bound focal, untested rule families, lighting reach, scale and culture-dependent aesthetic preferences, unverified chair and TV product metadata, and lack of expert-reviewed tolerances. Deliberately separate physically unsafe cases from safe but poorly supported design choices. Environment and placement flags retain their current settings.

S4.0 constraints remain open. Off/shadow multi-target legacy cards can still escape structured verification, and a declined conversion can fall back silently. Group and paired movement approval remains conservative. Closed lexical scope and residual rules can request unnecessary clarification, and parent-only `targetedMoveIds` still differs from the slot-first guard. Carry forward solver event-loop isolation, the earlier `PooledLayoutRunner` timing flake, server-side per-action history, proposal allowance policy, approval UI consistency, group attribution and the English alias source. There has been no new live correction or replanning evidence.

## Git

- Branch `feat/ai-design-rules`. Starting report commit `50b1efd85`, S4.0 implementation `43efc8ea1`. Corpus and original behavior freeze `ab5c2774f`.
- Reviewed local implementation checkpoint `945720832f5695b8eb5a8288fa11c93add2486c8`. After the implementation commit there were no staged or unstaged tracked changes. The report is a separate local commit. No push or merge.
- Pre-existing untracked `RENODA_S2_2_VERIFICATION_REPORT.md` and `apps/mobile/modules/capabilities/android/.gradle/` remain outside the checkpoint.

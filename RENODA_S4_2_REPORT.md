# Renoda S4.2 — Functional Zoning and Spatial Intelligence

**Verdict: GO for S4.3 development as a read-only visual-composition layer. Production activation remains NO-GO.** The analysis closes the four independently labelled circulation misses in the S4.1 projection and measures focal-free conversation. It does not generate, rank, apply or authorize a layout. The advisory raster is too costly to run synchronously for every optimizer candidate or editor pointer movement.

## Architecture and knowledge contract

```text
Effective room + materialized scene + catalogue dimensions + intended relationship graph
    ├─ Activity hierarchy, explicit room areas, design-layer annotations
    ├─ Physical footprints, use-region polygons and unavailable metadata
    ├─ Opening checks and connected free-space samples
    └─ Conversation, use-region intrusions and shared-area findings
       → prioritized evidence → optional approval-gated suggestion evidence
```

- [`functional-zoning/hierarchy.ts`](packages/scene-engine/src/layout/functional-zoning/hierarchy.ts) builds the room → activity → existing functional group → contextual role hierarchy. It reuses `effectiveRoom`, `designOf`, `resolveZones`, the immutable graph and the catalogue role registry. A TV focal and a conversation intent can attach two activities to one group. Unassigned objects and graph ambiguities stay visible. Inferred areas have confidence, provenance, linked room areas and lists of measured footprint and use-region IDs. Spatial extent is the observed geometry, without an enclosing rectangle that would claim the gaps. Authored room zoning and design-layer annotations have separate namespaces. Outlines from a stored but invalid overlapping room-zone layer remain diagnostic geometry with a resolution status, and a failed split stays unresolved.
- [`functional-zoning/use-regions.ts`](packages/scene-engine/src/layout/functional-zoning/use-regions.ts) uses the existing item footprints, `useZoneShape` and the same strip builders used by the chair pull-out and bedside-access scorers. Physical furniture, use strips and traversable cells are distinct. The advisor reports the largest known intrusion and its blockers rather than summing overlapping obstacles. Ordinary matched group furniture is exempted from the approach-strip intrusion test. The pull-out sweep still checks other group members. Overlap of actual use regions is observable independently of footprint collisions. Shared geometry is compatible under alternating use. A simultaneity conflict requires supplied timing and a material-overlap tolerance.
- [`functional-zoning/circulation.ts`](packages/scene-engine/src/layout/functional-zoning/circulation.ts) reuses `createWalkwayGrid`, the existing raster geometry and shared four-neighbour expansion in [`walkway.ts`](packages/scene-engine/src/walkway.ts). The advisor samples at 5 cm. The existing physical validator retains its 10 cm policy and existing opening rules. Each tested width labels every free component. An opening uses its own throat cells. Explicit probes check the exact point and the short connection to its containing cell. Each connected result identifies common-component size and witness endpoints. Each blocked result distinguishes a disconnected component, blocked end, narrow aperture or ceiling. Bottleneck evidence is the widest successful and next wider failed sample. The normal width ladder is reused, with caller widths added. Limits are 160,000 grid cells, 12 widths and 256 compared connections. Skipped work is reported.
- [`functional-zoning/geometry.ts`](packages/scene-engine/src/layout/functional-zoning/geometry.ts) resolves furniture dimensions through graph pieces and applies existing captured-object, structure, design-obstacle and opening-geometry helpers. Four separate questions are reported for exterior openings: swing geometry, local plan approach, continuous route and window height-band clearance. Handle reach and operation remain unmeasurable when product data cannot establish them. The optional height-band profile includes known support guests, hanging obstructions and nominal door headroom. The default profile is horizontal. Interior wall cells reuse the existing wall-aperture prism builder and keep fixed glazing solid. Raised floors, detailed dropped ceilings and ceiling frames are reported as vertically unmeasurable. Missing floor geometry cannot establish a clear route. A sampled cut created by known obstacles remains blocked even with missing furniture elsewhere.
- [`functional-zoning/conversation.ts`](packages/scene-engine/src/layout/functional-zoning/conversation.ts) uses the established conversation intent and contextual seat roles. Each seat can face a different peer. It reports pair angles, footprint gaps, centre spacing and mutually oriented components. The default 60° comes from the existing conversation angle with provisional application to peers. There is no new default distance band. Caller-defined distance is reported separately from footprint gap. A single seat has no partner. Physical access and competing use come from the same hierarchy's routes and use-geometry findings.
- [`functional-zoning/knowledge.ts`](packages/scene-engine/src/layout/functional-zoning/knowledge.ts) adds `spatial-v1`, ten stable assessment IDs and content hash `94fea5fe`, linked to unchanged Design Knowledge `v1` hash `67fe2476`. Findings carry applicability, evidence status, advisory severity, purpose, already measured units and limits, and English and Turkish explanations. Existing appearance rules remain in V1. The extension has no universal score, external ergonomics claim or accessibility certification.

Example evidence from the fixed corpus:

| Scene | Evidence | Meaning |
| --- | --- | --- |
| Two sideboards with a 0.50 m physical cut | Entry approach clear. Route reaches both ends at 0.44 m. The next sampled failure is 0.60 m | The local doorway is open and the interior route fails the 0.68 m request. 0.44 m is a sampled result. |
| Solid divider vs hanging version | At the same width, the front area stays reachable. The back area is disconnected with the solid divider and connected under the hanging divider | A horizontal route and an optional tested headroom band are distinct. |
| Identical shared dining and study area | 0.975 m² overlap. Alternating-use fixture passes. Simultaneous use with its authored 0.50 m limit is flagged | The application does not infer schedules. |
| Sofa plus armchair and no focal | Facing peers measures 0°. Rotating the guest away measures 180°. The pair remains graph-bound | No focal object is needed to observe a conversation cue. |

## Frozen benchmark and results

The added fixture and independent oracle were committed first in `ba1e21ded`. Corpus SHA-256 `e9f9c07a1a94023fa31aa9465ddf499d4d98520ab3b5ad39c5c82281de4f8052`. Oracle SHA-256 `9e68f1be44a20d14bdf6db4f620fc5d6f989cfbdee68111f21166466e4a5874d`. It uses an independently enumerated orthogonal free-space arrangement and exact axis-aligned obstacles, plus direct checks of angle, shared area and distance. Authored timing, pose preferences and equivalence are synthetic judgments. The S4.1 fixture, oracle and result digest `2200ef37` remain unchanged. The new dataset has 10 scenarios and 32 probes across 17 layouts. Precision counts true detections over all positive predictions. Recall counts detections over all labelled failures. Measured coverage counts pass or fail only.

| Matching S4.1 subset | Coverage V1 → S4.2 | Detection precision V1 → S4.2 | Detection recall V1 → S4.2 |
| --- | --- | --- | --- |
| Local approaches and window band | 5/16 → 13/16 | undefined → 4/4 | 0/4 → 4/4 |
| Inward door swing | 3/6 → 3/6 | 1/1 → 1/1 | 1/1 → 1/1 |
| Conversation without focal | 0/2 → 2/2 | undefined → 1/1 | 0/1 → 1/1 |

The three old unmeasured opening controls are absent windows. The original approaches use each probe's own width and depth. The window band measures obstacle volume inside the authored height band, with no claim about manual operation. The original conversation cue was a directed angle to the sofa. The matched peer row measures that angle toward the same sofa and uses the provisional default. Its 0° and 180° examples lie on opposite sides of both the authored and the production bounds. S4.1 had no matched exact-width path, activity-endpoint or scheduling projection for the new corpus. The old hard opening raster remains in use with its existing semantics.

| New corpus | Matched coverage | Precision | Recall |
| --- | ---: | ---: | ---: |
| Short local links | 3/3 | undefined | undefined |
| Continuous opening routes | 12/13 | 3/3 | 3/3 |
| Activity reach | 8/11 | 1/1 | 1/1 |
| Focal-free conversation | 2/3 | 1/1 | 1/1 |
| Concurrent/shared use | 2/2 | 1/1 | 1/1 |
| **Total** | **27/32** | **6/6** | **6/6** |

False alarms are **0/21** acceptable observations. Five availability controls match, including one missing floor-footprint case and four inapplicable rows. No unsupported projection counted as a pass. The seven exact authored membership checks match, covering 15 present item-to-activity assignments. This small membership sample checks the view's projection of graph bindings. It does not establish correctness of unconstrained group discovery. The mirrored route-preserving layouts both pass and the read-only layer chooses no winner.

## Performance, reproducibility and checks

The benchmark builds its intended graph once per scenario, then measures the complete default advisory pass including geometry, raster and use findings. Each layout ran three warm repetitions. The larger 8- and 18-item inputs are synthetic timing controls outside the labelled corpus.

Two independent processes returned the same semantic hash `115697ff`, and repeated outputs within each process were deeply equal. Latency varied with system load. One process recorded the following, with 99 observations in total. Times exclude graph construction and proposal execution.

| Room area | Items | Samples | Median | p95 |
| --- | ---: | ---: | ---: | ---: |
| Up to 22 m² | 2 | 21 | 24.76 ms | 25.32 ms |
| Over 22 to 35 m² | 0–5 | 66 | 35.70 ms | 63.73 ms |
| Over 35 m², labelled fixtures | 4 | 6 | 50.93 ms | 51.23 ms |
| 63 m² control | 8 | 3 | 99.45 ms | 100.65 ms |
| 130 m² control | 18 | 3 | 245.20 ms | 312.68 ms |

The 18-item median was 211.72 ms in the second process. The two scale rows have three samples each, so their p95 is the maximum observed and has limited statistical meaning.

Logs and full observations are in `/tmp/renoda-s4-2/`. The main files are `spatial-v1.json`, `spatial-v1-confirmed.json`, `s41-compat.json` and `verification-status.txt`. To reproduce the targeted checks on this machine, run `bash /tmp/renoda-s4-2/verify.sh` from the worktree. To reproduce only the measurement from the code:

```sh
RENODA_S4_2_ARTIFACT=/tmp/renoda-spatial.json \
  pnpm --filter @keyif/scene-engine exec vitest run \
  src/layout/functional-zoning/assessment-benchmark.test.ts --maxWorkers=1
```

- New freeze tests **13/13**. The V1 legacy graph and objective fingerprints matched **18/18**. The new deterministic checks cover door swing and approach separation, finite-grid cut bounds, exact endpoint clearance, disconnected activity reach, fixed glass, paired volume occupancy, uncertain ceiling profile, unknown items, focal-free conversation and read-only results.
- Engine **403 passed** with the same pre-existing `itemDims.guard` failure at `apps/api/src/ai/chat/design-tools.ts:325,431,610`. The final spatial and raster subset passed 38/38. The item-wall guard passes. No allowlist or production assertion changed. Engine and API type checks and the distribution build pass. API layout/capture units **43/43** and focused S4.0/S1 safety and authoritative tests **163/163**.
- Presentation checklist **64 passed, 2 expected failures, 2 ordinary failures**. Both ordinary failures remain scenario 9: “sofa has 1.5 m of room in front” and “the sofa moved.” No paid calls, full suite, production flag changes or live verification. No change to frozen evaluation inputs.
- Independent review regressions preserve fixed glazing as a solid, check low aperture headroom, withhold vertical clearance under unmodelled ceiling profiles, inspect exact anchor geometry and prevent missing metadata from masking a known raster cut.

## Remaining gaps and S4.3 handoff

The raster models sampled width in the effective room. It does not reconstruct a continuous exact clearance optimum or classify wheelchair access, level change, door operation, handle reach, furniture mesh articulation, enclosed use states or occupancy behavior. Window and door local checks use materialized geometry and catalogue bounds. Room-boundary openings have dedicated local findings. Interior apertures contribute to route connectivity, while detailed local swing/approach evidence for both interior wall faces is deferred. Scheduling and comfort thresholds remain provisional or caller-context. The corpus has limited scales and mostly orthogonal obstacles. It supplies no live, expert-reviewed or placement-generation evidence.

For S4.3, attach versioned visual-composition observations to the same room/activity/group identities. Keep measurable alignment, sightline and visual-weight proxies separate from taste. Preserve uncertainty for missing mass, color, texture and lighting data. Freeze independent rating fixtures first. In later planning, supply read-only region bounds, connectivity failures and measured composition issues as candidate evidence to the existing objective and hierarchical search. Cache per-room raster and use it for a bounded candidate set off the interaction loop. Route any proposed edits through the sealed action plan, explicit authorization, revision integrity, physical safety, final verification and approval.

Carry forward the S4.0/S4.1 reliability limitations: unstructured legacy multi-target paths with the executor off or in shadow, silent conversion fallback, approval friction for group/paired moves, scope and residual ambiguity, slot-versus-parent alignment, solver event-loop isolation and the earlier timing flake, per-action server history, proposal allowance policy, approval UI consistency, English alias and group attribution gaps, and no new live correction or replanning evidence.

## Git

- Branch `feat/ai-design-rules`. Starting S4.1 report `4ea20ab04`, reviewed implementation `945720832f5695b8eb5a8288fa11c93add2486c8`. S4.2 corpus freeze `ba1e21ded`.
- Reviewed local implementation checkpoint `d2f1fc4a2cf8452ba62c2687a3326e0e566a3171`. The report is a separate local commit. No tracked edits remain after recording the report.
- Only the two pre-existing untracked items remain after checkpointing: `RENODA_S2_2_VERIFICATION_REPORT.md` and `apps/mobile/modules/capabilities/android/.gradle/`. No push, merge or S4.3 implementation.

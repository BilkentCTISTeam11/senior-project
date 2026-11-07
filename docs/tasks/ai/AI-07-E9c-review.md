# AI-07 E9c independent review (commit 0a60510e)

Reviewer: independent code-review sub-agent, 2026-10-31. Scope: `git show 0a60510e` (base f964fd0d) against
`AI-07-E9-layout-spec.md` sections 3, 5 E9c, 6, 7 and 11, the architect review (R5-R7, R9, and its "Architect re-read (E9c)"),
`AI-07-E9c-replay.md` and `AI-07-E9b-review.md`. Read-only on repo code; probes were throwaway scripts in the session scratchpad.

## Verdict

**Approve with required changes: finding 1 (major) before E9c is accepted, findings 2-3 in the same follow-up; the rest are
small.** Group detection is deterministic and input-order independent. Group defaults only fill absent fields, never mutate
the input, and never add a dependency. Explicit model fields are preserved on the whole corpus. The transaction keeps surface
guests indivisible and stays within its budget. The replay reproduces the report exactly. The fixture change has no effect on
web behaviour.

One claim does not hold: "a member centred on a zone keeps the zone". In 14 cases on the corpus a group member ends outside
the zone the model named, although E8 had kept it inside (finding 1). The architect's re-read accepted `zoneCentreYields`
because "the item never leaves the zone the model named". That premise is false for these cases.

## What I ran (evidence)

| check | result |
| --- | --- |
| scene-engine dist | `tsup` rebuild of HEAD into the scratchpad: `index.cjs` byte-identical to `packages/scene-engine/dist/index.cjs`, sha256 `3957754c2f72c2f8` (= report) |
| scene-engine `test` / `typecheck` | 44 files, 794 tests passed / clean |
| web AI tests (every consumer of `proposal.full-room.json`: `src/editor/ai`, `editor.ai.test.ts`, `AiSheet.test.tsx`, `EmbedHost.test.tsx`) | 9 files, 162 tests passed |
| API `vitest run src/ai` (incl. `eval-aggregate.spec.ts`, `eval-layout.spec.ts`, `contract-fixture.spec.ts`) / `tsc --noEmit` | 44 files, 727 tests passed / clean |
| `layout-replay.ts e9c0-ta e9c0-tb e9c0-v e9c0-hs --gate --out <scratchpad>/e9c-review-replay` | exit 0. Same numbers as the report: cohesion 0.464 → 0.739; floating 0.047 → 0.025; placed 2992 → 2994; NO_FIT 47 → 32; WALKWAY_BLOCKED 63 → 71; DEPENDENCY_UNPLACED 52 → 57; deterministic 497/497; unshippable 2/2, regressed 0. Timing differs: p95 53 ms, max 125 ms |
| Order independence (requests, `relations.items` and the product map shuffled, 3 seeds; scene items reversed; per-id comparison) | 497/497 identical, 0 differences |
| Input immutability (`requests` and `relations` deep-frozen before `solveLayout`) | 497/497 solve identically, no throw, input JSON unchanged |
| Explicit fields (every field of every parsed model relation vs `effectiveRelations`) | 0 changed, apart from the documented `centeredOn` zone → `zone` relaxation |
| Zone containment of group-default members, centre in polygon, E8 capture vs E9c | see finding 1: 14 leave their named zone |
| `relatedExcessGapM` (architect required change 5), back-computed | E8 0.191 → E9c 0.183 m; share of related items > 0.6 m from their nearest partner 14.8% → 11.1% |
| Coffee-table to sofa edge gap, seating groups (142) | E8: < 0.3 m 115, 0.3-0.6 m 4, 0.6-1.2 m 8, > 1.2 m 13. E9c: < 0.3 m 15, 0.3-0.6 m 121, 0.6-1.2 m 5, > 1.2 m 0 |
| Unchanged | `validation.ts` (`validateScene`, `CHAIR_CATEGORIES`, `productKind`), `wallReproject.ts`, `relations.ts` (schema, `dependenciesOf`) and the editor code are not touched. The only web change is the fixture |

## Findings

### 1. Major: a group member can leave the zone the model named (`zoneCentreYields`, and `zone`-only members)

`effective.ts:292-311`, `scoring.ts:63-67`, `solve.ts:806`, `candidates.ts:143-168`

- **Evidence.** 115 group-default members had `centeredOn` a zone relaxed to `zone`. 11 of them end with their centre outside
  that zone, although E8 placed them inside. Another 3 of the 15 members with only a model `zone` field (no positional field,
  so not covered by the switch) end outside too. In all 14 cases the anchor sits in a different named zone. Examples: coffee
  table `centeredOn z-right` with the sofa `against` wall 5 in `z-left` (cells 6c829acc, 046d2539, 10f6935a, 91fb93d0); dining
  chair `z-top` with the table `centeredOn z-bottom` (3e617088); `calisma-koltugu` in `z-bottom` with a desk elsewhere
  (928049ac).
- **Minimal repro.** 6 x 4 m room. The sofa is `against` wall 3 with `zone: A` (x < 2.5). The coffee table is
  `centeredOn: {type: zone, zoneId: B}` (x > 2.5). Result: coffee table at (1.65, 2.00), in A and not in B. With only
  `zone: B` on the coffee table the result is the same, and the switch cannot turn that case off.
- **Mechanism.** The relaxed relation keeps `zone`, so leaving it costs `violation` 2. But `select` stops after
  `ADMISSIBLE_ALTERNATIVES = 8` admissible candidates (`solve.ts:806`). `floorSamples` yields the pair point, the other pair
  points and 12 neighbourhood offsets before the zone grid. When the pair point is outside the zone, all eight admissible
  candidates can be outside it, and no in-zone candidate is ever scored. The violation key ranks first only among the
  candidates that were scored.
- **Impact.** This contradicts three documents: the code comment ("keeps that zone as a constraint"), the replay report ("the
  zone wins" for the remaining floaters), and the architect's acceptance condition for this switch. It also breaks spec
  3.4/R8: explicit intent outranks code defaults. The layout result may still look better to a user, because the coffee
  table sits next to the sofa. But that is a product decision (the architect's proposed decision 7). It must not be a side
  effect of the sampler.
- **Fix.** Pick one, and add the repro as a unit test.
  - (a) Do not apply the group default, or the relaxation, when the member's named zone and the anchor's model zone differ.
    This is cheap, pre-solve and deterministic.
  - (b) In `select`, while the best score so far carries a zone violation and the relation names a zone, do not count
    admissible candidates towards `good` until the zone grid has been reached. Or yield pair points that lie inside the zone
    first. (b) also covers anchors without a model zone.

  Either way, report in the replay how many `relaxedZone` members end with a zone violation (architect RC2 asks for this).

### 2. Medium: any thin floor item or doormat can take the seating or bed rug slot

`groups.ts:123`, `:70`, `:91-93`, `:207-217`

- `isRug` uses `productKind(...) === 'rug'`. That covers `hali`, `kilim`, `paspas` and any FLOOR item ≤ 3 cm high. Spec 3.1
  gives the kind-table rug as `hali` only.
- The kind tables allow one rug per group, and the first id takes it. Probe: sofa, coffee table, a 2.3 x 1.6 m `hali` and a
  0.8 x 0.5 m `paspas` with id `a-mat`. The doormat becomes the seating rug and is placed in front of the sofa. The real rug
  gets no group.
- This is latent: the corpus has no `paspas` or `kilim` request. The live catalogue tree does have them.
- **Fix.** Use `layoutKinds(...).includes('rug')` (`hali`) for kind-table membership. Keep `productKind` for edge membership.
  Add a unit test.

### 3. Low: edge membership does not pass through a member that joined by the kind tables

`groups.ts:172-192` vs `:218-241`

- Edge passes look only at edge-joined members. Example: a rug `under: ['coffee']`, with a bare coffee table that joins the
  sofa by the kind tables. The rug then also falls to the kind tables and joins the larger anchor. Probe: bed, sofa, bare
  coffee table and that rug give `bed: [rug]`, `seating: [coffee]`.
- The solver is unaffected, because the rug has a model `under`, so no default applies and it is not reordered. But
  `groupCohesion` then judges no seating rug, and `e.group` labels the rug as a bed member.
- **Fix.** After the kind-table step, run the edge passes once more for still-free items. Or let the kind-table step prefer
  a group that already contains a neighbour.

### 4. Low (corrects the architect's required change 3): per-item budget exhaustion of a released member is not reachable

`solve.ts:856-868`, `:878-886`, `:913`

- In `poseLoop` the anchor's own admissibility is checked (`:860`) before guests and soft members run. A pose with members
  is then admissible, because each member `select` returns only admissible trials. So every such pose increments `good`, and
  members run in at most `ADMISSIBLE_ALTERNATIVES = 8` poses.
- Each member call is `select(member, base, 8)`, with at most 8 validations. A member's `checks` therefore grow by at most
  64 per transaction, and only its own anchor ever runs one. That is far below `perItem` = 512.
- The snapshot and restore that RC3 asks for is harmless hardening, but it is not a fix for an observable failure. A unit
  test that "a released member is not SEARCH_LIMIT" would pass today.
- Suggestion: replace RC3 with a code comment stating the ≤ 64 bound. Keep the restore only if the 8/8 constants may grow.

### 5. Low: the transaction also runs when the envelope did admit a pose, and the guard counts code defaults

`solve.ts:963-985`

- `accepted && envelope && lastScore[1] > 0` drops an admitted envelope pose, and the transaction then runs. The
  report and comments say the transaction runs "only when the envelope admits no anchor pose".
- `score[1]` also contains `missedDefault` (a wall default, weight 1), not only model relations. The behaviour is
  reasonable, because a bed not back to a wall is worth retrying.
- **Fix.** Make the comment, the report and spec E9c.4 say "admits no intact pose (no violation, including a default
  wall)".

### 6. Nit: one assertion in the E9c tests is a tautology

`e9c.test.ts:229`

- `expect(dependenciesOf(r)).toEqual(dependenciesOf(r))` compares a value with itself.
- The intended property is covered only by the following `DEPENDENCY_*` check.
- Either remove it, or assert something real. For example: a bare nightstand of a pre-failed bed is placed and is not
  `DEPENDENCY_UNPLACED`, while `effective.get(stand).beside` names the bed.

### 7. Nit: `groupCohesion` aggregation and detection differ slightly from the spec and the solver

`cohesion.ts:78-82`, `:195-197`, `quality.ts:316`

- **Aggregation.** The value is pooled (`satisfied / predicates` over all groups of a room). Spec 6.1 says "mean share of
  satisfied predicates". With pooling, a 6-chair dining group outweighs a bed group.
- **Detection.** Groups are detected over placed items only. If the sofa fails, the largest armchair becomes the seating
  anchor in the metric but not in the solver. An unplaced member also removes its own (failing) predicate. The placed-count
  gate guards against that.
- **Fix.** State the pooled definition in spec 6.1 (or switch to per-group mean), and note both effects in the S12 caveat.

### 8. Nit: record two more deviations in the spec

Both behaviours are fine; only the spec text is out of date.

- **Detection tie-break.** Kind-table members go to the largest anchor across all compatible groups, then by id. Spec E9c.1
  says "among anchors of one type, the first by id". The implementation is better, for example for two sofas.
- **Ring order.** `pairGeometry` now takes the ends first for `ring` (`effective.ts:479-481`). This also changes E9b's
  model-`facing` armchairs, not only group defaults.

These go alongside the architect's RC1 (`frontOf`/`seatOf`) and RC2 (both switches as reinterpretations).

### 9. Nit: the harness cannot tell "σ = 0" from "no σ"

`aggregate.ts:306`, `report.ts:150`

- `n.pairs >= 2 && n.sigmaC > 0` skips a source whose repeats are identical. An old `results.json` with `sigmaDelta === 0`
  also prints "sigma unavailable".
- A run with real repeats and zero noise therefore loses its strict `mean >= 0` test and reads as "unavailable".
- No gate consumes `nonInferior`; I checked all uses, and it is report-only. The validation-only artefact the fix targets is
  handled correctly, and the `batch` source and the unit test are sound.
- Optional: accept `sigmaC === 0` when `pairs >= 2`, and label it `sigma 0`.

## Questions from the brief

- **`groups.ts` correctness and determinism.**
  - Entities are sorted by id. Edges become sorted neighbour lists. Groups are ranked by area (ε 1e-12), then id.
  - Edge passes use a per-pass snapshot (`joined`). Kind joins are ranked by role order, then id.
  - No result depends on input order; the probe confirmed this on 497/497 inputs.
  - Correctness gaps: findings 2 and 3, plus capacities that apply only to kind joins. Two coffee tables with edges to one
    sofa both join as `coffee`. That is harmless, because they keep their own model pairs.
- **`effective.ts` defaults.**
  - The defaults write only to the per-solve shallow copies in `out`; arrays are replaced, never mutated.
  - Model fields win, with three exceptions: the two documented switches, and a coffee table's E9b generic `front` pair,
    which was itself a code default.
  - `facing ??=` keeps a model `facing`. The corpus probe found 0 changed model fields.
- **`zoneCentreYields`.** It is not safe as claimed. See finding 1. Flipping the switch off restores `centeredOn` (test
  `e9c.test.ts:306-310`), but does not cover `zone`-only members.
- **`GROUP_OPTIONS`.**
  - The constant is frozen, and the third parameter is optional and test-only; `solveLayout` always uses the default.
  - `reseatBesideChains` is off and is tested both ways.
- **Solver.**
  - The ordering comparator is a valid total order: it compares by the anchor's footprint key, then role order, then id.
  - The envelope geometry matches `pairGeometry` (front reach = gap + depth; seat sides follow the long axis; `beside`
    left/right follows the relation convention). The envelope filter runs before `count`, so rejected poses cost nothing.
  - Transaction:
    - bound guests stay indivisible (`if (!trial) continue`);
    - soft members are `groupDefault` only;
    - codes and `searchLimited` are saved and restored;
    - the 25% cap is checked per pose, with at most one pose of overshoot.
  - Released members stay `pending` and are solved alone; finding 4 covers their budget.
- **`groupCohesion` vs spec 6.1.**
  - Every predicate matches the table: focal 30° / 1.5-3.5 m; coffee 0.3-0.6 m; rug ≥ 80% / ≥ 15%; armchair ≤ 2.5 m / 45°;
    seat 0.1 m / 30°; pendant 0.3 m; bed back to a wall; nightstand ≤ 0.15 m and back ≤ 0.3 m from the head.
  - `convexIntersectionArea` is a correct Sutherland-Hodgman clip for convex footprints.
  - The aggregation differs (finding 7).
- **Contract fixture.**
  - Only the AI items s7/s8/s9/s12 moved or rotated; `item-user-1` is unchanged.
  - The web tests select items by category (`aiTestKit.ts:72-90`), and no web code or test reads these positions.
  - `contract-fixture.spec.ts` passes, so the fixture equals the current pipeline output.

## Is the acceptance honest?

Yes on the numbers, with one mechanism misstated:

- **Numbers.** I reproduced every replay figure.
- **`groupCohesion` +0.275.** Met, but circular (S12), as the report says.
- **`nearestRelatedGapM` miss.**
  - The explanation is correct. Coffee tables move from mostly < 0.3 m (115 of 142 in E8) into the 0.3-0.6 m band of
    spec 3.2 (121 of 142), and the tables more than 1.2 m away drop from 13 to 0.
  - A minimum-gap metric must rise when that happens.
  - The architect's replacement metric, back-computed here, does improve: `relatedExcessGapM` 0.191 → 0.183 m, and the
    far share 14.8% → 11.1%.
  - So E9c does pull related items together where it matters. Adopting RC5 with these numbers closes the criterion.
- **Misstated mechanism.** The replay report says the remaining zone conflicts are resolved with "the zone wins". In 14
  cases the group wins instead (finding 1). The report should say so until the fix lands.
- **WALKWAY_BLOCKED.** +8 against E8 (+1 against E9b) is reported openly.

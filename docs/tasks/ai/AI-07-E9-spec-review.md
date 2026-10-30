# AI-07 E9 spec review (architecture, read-only)

Reviewed: `docs/tasks/ai/AI-07-E9-layout-spec.md` (untracked) against `feature/ai-assistant` at `53fa2e0f`. I read
`packages/scene-engine/src/layout/{candidates,scoring,solve,relations,types,index,performance.test}.ts`,
`packages/scene-engine/src/{validation,walkway,wallReproject}.ts`,
`apps/api/src/ai/propose/{pipeline,code-placed,propose.types,slots}.ts`, the eval harness
(`apps/api/test/live/eval/{config-hash,eval.live,run-cell,cell-types,score,render-proposal,out-dir}.ts`, `catalogue.fixture.json`),
the web i18n (`apps/web/src/i18n/locales/tr.json`) and the judge evidence in the session scratchpad (`judge-hard/key.json`,
`outbox/batch-0{1..6}.json`, `inbox/`). No code, spec, commit or paid call was made.

**Verdict: approve with required changes.** The diagnosis is right and is backed by the code. The order (instrument first,
small orientation fixes next, groups, then zones, then a density cap) is right. "Haiku decides, code executes" is kept. Most
of E9b can go ahead once R1-R4 are in the spec. E9c-E9e have design gaps that would either make the rules ineffective or
cause regressions:
- the `facing` pull cannot work for the sofa → TV case (R1);
- the group defaults need relation operators that do not exist (R5);
- the transaction semantics clash with the indivisible surface groups (R6);
- the intrusion key outranks explicit relations (R8);
- the density cap would drop items from ordinary bedrooms (R10);
- the drop happens after A5, so it creates dangling references (R11).

The measurement design is good. It needs one structural change: judge the solver on replayed inputs, not on fresh Haiku
runs (R13).

## Verified claims

| Spec claim | Code | Result |
| --- | --- | --- |
| Judge counts (n 32/34, placement 2.84/2.82, distributions, FLOATING 15/15, CRAMPED 4/12, BLOCKS_DOOR 2/2, MISSING 20/17) | recomputed from `key.json` + `outbox/batch-0{1..6}.json` without `batch-01-second` | Confirmed exactly. Paired placement over 31 pairs: mean 0.00, SD 0.856, SE 0.154 |
| c16 chair at (4.3, 3.5), rotated -43°, about 1.5 m from the desk; bbox centre (4.0, 3.5) | `inbox/` render `j06a04998` | Confirmed |
| Fallback to zone or room bbox centre | `candidates.ts:81-83` | Confirmed |
| Free-floor search is centre-out | `candidates.ts:147-170`, `:505-527` | Confirmed |
| FLOOR wall branch only with a named wall | `candidates.ts:429-432` | Confirmed |
| Residual 0 without centre/beside/wall terms; perfect stops the search | `scoring.ts:78-101`, `solve.ts:77,653` | Confirmed |
| Bare/forgotten items become `{ item }` | `pipeline.ts:849` | Confirmed (also the neutralised path at `pipeline.ts:801-806`) |
| `facing` only adds angles plus a facing key after the residual | `candidates.ts:313-321`, `scoring.ts:117-123` | Confirmed |
| Facing post-pass rotates in place, also `against` items | `solve.ts:765-778` (skips only WALL items and hosts with guests, `:769-770`) | Confirmed |
| FLOOR `against` tries the wall angle plus all relation/quarter angles; the residual measures only the flush distance | `candidates.ts:441`, `scoring.ts:94-98` | Confirmed. Also, the **clearance** key (`scoring.ts:121-123`), not only `facing`, can make a side-on candidate win when the item is not perfect |
| `beside` offsets from the target centre along its width | `candidates.ts:47-60`, `scoring.ts:20-37` | Confirmed |
| Placement order by footprint area; the only transaction is host/guests | `solve.ts:539-547`, `:498-508`, `:659-723` | Confirmed |
| `under` targets the bbox centre of the listed items | `candidates.ts:62-71` | Confirmed |
| Clearance key capped at 0.15 m; walkway 0.6 m | `scoring.ts:121-123`, `solve.ts:106,258,263` | Confirmed |
| `ADMISSIBLE_ALTERNATIVES = 8`, `LAYOUT_LIMITS` | `solve.ts:65`, `types.ts:55-62` | Confirmed |
| `orderedMountWalls` ranks by facing | `candidates.ts:212-243` | Confirmed |
| `observe` port, `RelationStats` | `pipeline.ts:57`, `:46` | Confirmed (`observe` exists; E9a adds a `layout` key to it) |

Line-reference nits (fix in passing):
- `arrangeAndSolve` starts at `pipeline.ts:667`. `:747` is the `layout.run` inside the local `solve`, which runs up to four
  times (first, after exclusion, repair, neutralised: `:752,:763,:795,:807`).
- `UNPLACED_CODES` is `propose.types.ts:12-23`.
- The seat-centre rule is the validator's `validation.ts:707-717`. `solve.ts:470-475` is only the pre-filter exemption.

## Required changes

### R1. E9b rule 4: `facing` is not a dependency, so the pull usually has nothing to pull towards
- Code: `dependenciesOf` leaves out `facing` (`relations.ts:107-119`). Readiness only waits for dependencies
  (`solve.ts:557-560`). The candidate generator resolves `facing` only against items already in the scene
  (`candidates.ts:313`). The order is largest footprint first (`solve.ts:539-547`).
- Effect: a sofa (fixture `kanepe` about 1.6-2.0 m²) is placed **before** its TV unit (`tv-unitesi` about 0.7 m²). The
  "sofa → TV 2.2 m" rule can therefore never fire, and that is the spec's own example 4. Armchair (0.6-0.8 m²) versus coffee
  table (`sehpa` 0.5-0.6 m²) is a coin toss. Only desk → chair works reliably.
- Change: pick one approach and state it.
  - (a) Order-only `facing` edges: they influence the ready order but are never a hard dependency. They never produce
    `DEPENDENCY_UNPLACED`/`DEPENDENCY_CYCLE`, and a mutual `facing` pair is broken deterministically, for example by
    kind-pair table direction, then id.
  - (b) Invert the rule for the pairs in the table: the smaller focal item (TV unit) is placed relative to the already
    placed seat.
- Add a unit test: sofa facing TV unit, with the sofa larger, ends within the 1.5-3.5 m band.

### R2. E9b rule 3 (wall-hugging default) needs an effective relation, a free-floor fallback and window awareness
- Code: the FLOOR wall branch ends with `return` (`candidates.ts:502`), so "falls back to the free-floor search only when no
  wall works" requires restructuring the branch. `candidateScore` scores the flush distance only when `r.against` is set
  (`scoring.ts:83-101`). If the default is not expressed as an internal effective relation (`against` on the chosen wall), a
  wall candidate scores the same as a mid-room one. Rule 2 and the `orientationErrors` metric also need to know which items
  were default-placed.
- Code: the curtains are code-placed WALL items (`code-placed.ts:8`) and are placed **after** large floor items, because
  their footprint is tiny (`solve.ts:539-547`). The layout volume check rejects a curtain overlapping a FLOOR item
  (`solve.ts:320-367`). A wardrobe pushed against a window wall by the new default would bring back curtain `BLOCKED`, which
  E8 took from 14 to 0. The wall samples avoid openings only in the one `findFreeOffsetOnWall` sample
  (`candidates.ts:457-467`).
- Change:
  - Define the default as a per-solve "effective relation" map built before `dependencies` (`solve.ts:483`), never written
    back to the input.
  - For items taller than a window's sill, add an ordering key (or a wall-ranking key) that avoids window spans. This makes
    `windowFrontItems` an actual target rather than an orphan metric.
  - The replay gate must report curtain unplaced counts per reason.

### R3. `layout/kinds.ts` must classify the real category tree explicitly; the unknown-slug heuristic misfires on the catalogue
- Evidence (`catalogue.fixture.json`):
  - `calisma-koltugu` (desk chair) is 1.04-1.19 m high and 0.6-0.71 m deep. `lambader` (floor lamp) is 1.48-1.82 m high and
    0.4-0.49 m deep. Both match `height >= 1.0 && depth <= 0.7`.
  - Wall-hugging slugs missing from the spec's prose list: `dolap`, `vitrin`, `sifonyer`, `konsol-dresuar`, `kitaplik`,
    `ayakkabilik-portmanto`, `makyaj-masasi`.
  - The spec names `kose-kanepe`, which does not occur anywhere in `apps/` or `packages/`.
- Change:
  - List the exact slugs per kind (wall-hugging, seating, focal, table, chair, rug, lamp) in the spec, checked against the
    category tree.
  - Apply the heuristic only to slugs absent from every list, and never to the chair, seating or lamp kinds.
  - Add a unit test that iterates over the fixture categories, so a new slug is a visible decision.

### R4. E9b rule 4 desk-chair distance must respect the validator's kinds (editor parity)
- Code: `CHAIR_CATEGORIES = {sandalye, tabure, bar-taburesi}` and `TABLE_CATEGORIES` includes `calisma-masasi`
  (`validation.ts:105-106`). `calisma-koltugu` is therefore `solid`, and any overlap with the desk is `ITEM_OVERLAP`
  (`solve.ts:468-476`, `validation.ts:707-717`). `misafir-sandalyesi` is `solid` too, which matters for E9c dining slots.
- Change:
  - State the offsets per `productKind`. A `chair` may tuck (centre outside the top). A `solid` seat keeps a positive gap
    (for example its half depth plus 0.05 m from the front edge). "0.35 m tucked" is ambiguous and must go.
  - State explicitly that `CHAIR_CATEGORIES` is **not** extended in E9. Extending it would change `validateScene` and the
    web editor.

### R5. E9c member defaults need internal relation operators the schema does not have
- Code: `Relation` is `.strict()` with exactly `against`/`centeredOn`/`facing`/`beside`/`under`/`onWindow`/`onWindowAlign`/
  `above`/`onSurface`/`zone` (`relations.ts:14-70`).
  - "Coffee table in front of the sofa", "headboard between bed and wall" and "dining chair → seat slot" cannot be expressed
    with these. `centeredOn item` would put the coffee table at the sofa's centre (`candidates.ts:76-80`), which is an overlap.
  - Defaults that add `beside`/`under`/`above` also add **dependencies** (`relations.ts:107-119`) and run through
    `layoutRelationErrors` (`under` needs a rug, `above` needs CEILING: `relations.ts:214-221`). A default that creates a
    cycle fails both items with `DEPENDENCY_CYCLE` (`solve.ts:510-519`).
- Change:
  - Name the new internal fields, for example `frontOf: { itemId, gapM }`, `behind: { itemId }`, `seatOf: { itemId, slot }`.
  - Mark them internal like `onWindowAlign` (`relations.ts:44-48`): they are set by server or solver code only, never in a
    model schema, so `stages.spec.ts` stays green.
  - Include them in `dependenciesOf`/`itemReferences`.
  - Apply defaults before the dependency map (`solve.ts:483-485`).
  - Never add a default edge that would close a cycle (skip the default instead).
  - Unit tests for each guard.

### R6. E9c transaction semantics must not weaken the indivisible surface group
- Code: today a group fails as a whole. A failed member fails all members (`solve.ts:563-567`). A guest that does not fit
  rejects the host pose (`:701-704`). The end result is one reason for all members (`:753`). This is deliberate for saved
  surface groups (`solve.ts:497`).
- Change:
  - Specify two member classes. **Bound** members are surface guests: indivisible, current behaviour. **Soft** members are
    E9c group members: releasable.
  - A soft member's pre-failure (`UNKNOWN_PRODUCT`, `FIXED_ITEM`, `ANCHOR_NOT_ALLOWED`) must not fail the anchor.
  - The release rule ("not placeable with any of the first 8 anchor poses") must be specified against the existing
    `good`/`ADMISSIBLE_ALTERNATIVES` loop (`:669-721`).
  - "Anchor score plus the sum of member residuals" mixes a lexicographic vector with scalars. Define the combined vector,
    for example `[hard, Σ intrusion, anchor residual + Σ member residual, ...]`, and the tie-break order.
  - Group membership must not create a readiness deadlock. A member whose external dependency is outside the group and not
    yet placeable is left out of the transaction (`solve.ts:557-560,756-761`).

### R7. E9c budget: a group transaction must not starve the items placed after it
- Code: `cost` is global (`solve.ts:524-538`) and each validation costs `items² + raster`. With 8 members x 8 candidates per
  anchor pose and up to 8 admissible poses (plus the inadmissible ones), one salon group can use thousands of validations.
  Every later item then ends as `SEARCH_LIMIT` (`:740-741`).
- Change:
  - Give the transaction an explicit sub-budget, for example at most 25% of the remaining `cost`. When it runs out, take
    the best pose found so far and release the members.
  - Report per-solve `cost`/`total` used in the replay. The ≤ 1 pp `SEARCH_LIMIT` gate then has a mechanism behind it.
  - Charge the second (0.8 m) raster of E9d in `count` as well (`solve.ts:534-538`).

### R8. E9d intrusion key must not outrank explicit relations
- Code: the proposed vector puts `intrusion` (and the comfort tier) before `residual`. Today `residual` already encodes
  hard-intent violations, for example `+1` for leaving the named zone (`scoring.ts:102-104`) and the flush distance to a named
  wall (`:97-98`).
- Effect: with intrusion first, an item leaves its Haiku zone, or its wall offset, to avoid a 0.05 m² overlap. That
  contradicts the spec's own rule that "an explicit relation field from Haiku always wins over a code default" (spec
  lines 8-9).
- Change: split the residual.
  - First a **relation-violation** term, before intrusion: outside the named zone, not flush to the named wall, or (after
    E9b) back not to the wall.
  - Then `intrusion` and `comfort`.
  - Then the continuous distance residual.
- Also fix the vector inconsistency. Item 2 defines 6 keys with `isPerfect` over the first five. Item 3 adds a seventh key.
  State the final vector once, and update `isPerfect` (`solve.ts:76-77`) and both selection paths (`:649-653`, `:716-718`).

### R9. E9c bed stand-off breaks wall reprojection
- Code: `reprojectWallItems` carries a FLOOR item along a moved wall only when its back is within `WALL_CONTACT_BAND = 0.05` m
  of the wall and it faces in (`wallReproject.ts:27,29,115-135,171-176`). Fixture headboards (`yatak-basligi`) are 0.07-0.08 m
  deep.
- Effect: a bed standing off by the headboard depth is not carried when the user edits the room. The headboard is carried,
  so bed and headboard separate in the editor.
- Change: pick one and test it with `reprojectWallItems`.
  - (a) Keep the bed flush and drop or skip a separate headboard when the bed already has one (the fixture beds are
    0.95-1.16 m high).
  - (b) Teach the reprojection to carry an item that stands flush against a carried item. This touches the web editor, so
    it needs editor review.

  Positive interaction to note in the spec: E9b rule 1 makes `against` items back-to-wall, which is exactly what
  `wallBehind` requires. Side-on items are currently **not** carried.

### R10. E9e density cap: derive it from the corpus, and fix the arithmetic definition
- Arithmetic with fixture products: a 3 x 3.5 m bedroom (10.5 m²) holds a bed (about 3.4-4.1 m²), two nightstands
  (about 0.35), a wardrobe (1.3-1.6) and a desk with chair (about 1.1). That is about 6.5 m², or 0.6 > 0.40. The 0.40 cap
  would drop furniture from an ordinary bedroom.
- Dining chairs that legitimately tuck under the table are counted twice.
- The signature `layoutDensity(room, products, requests)` has no `scene`, yet the definition includes fixed items. Captured
  floor obstacles (`isCapturedFloorObstacle`) are not mentioned.
- Change:
  - Define the numerator as the union of non-rug FLOOR footprints (or exclude chairs tucked at a table). Include fixed items
    and captured obstacles; pass `scene`.
  - Do **not** present 0.40 to the owner as the default. E9a captures the corpus first. Report the `densityRatio`
    distribution per room type against the judge's CRAMPED tags. Propose a cap (possibly per room type) that drops at most
    2% of core cells **on the replay**, before any paid run.

### R11. E9e drop point: before A5, not before the first solve
- Code: the spec drops "before `:752`", which is after A5 has been asked about every instance (`pipeline.ts:718-729`).
- Effect: any surviving relation that references a dropped instance (`beside`, `under`, `facing`) becomes `UNKNOWN_ITEM`.
  The result is an `INVALID_RELATION` cascade, a paid repair (`needsRepair`, `pipeline.ts:770-773`), or neutralisation.
- Change:
  - Drop where E6c drops curtains beyond capacity, right after `codeRelations` (`pipeline.ts:686-690`, the `WINDOW_FULL`
    precedent), so A5 never sees the dropped instances.
  - Keep `ROOM_FULL` out of `REPAIRABLE` (`pipeline.ts:107`).
  - The extra `ROOM_FULL` warning duplicates the unplaced list. Drop it, or justify it: `WINDOW_FULL` has none.

### R12. E9a capture: path, trigger, integrity and the hard suite
- The observer must be called once, after `best` is chosen (at the `return` of `arrangeAndSolve`, `pipeline.ts:810-818`),
  with `best.solverInput`. It must not be called per `solve`.
- `products`/`fixtures` are `Map`s (`types.ts:17-18`). Specify the serialisation, including `heightMap`/recess fields, which
  affect support and therefore determinism.
- Integrity:
  - Write each file atomically (temp file + rename) under `out/<runId>/layout-inputs/`.
  - The replay loads only the captures whose `cellKey` is in `cells.jsonl`. A resumed run (`eval.live.ts:160`) can leave an
    orphan or a missing capture.
  - Store a corpus manifest (`configHash`, `headSha`, `diffHash`, `RENDER_VERSION`, count, bytes). The replay refuses to mix
    manifests.
  - `AI_EVAL_CAPTURE_LAYOUT` correctly stays out of `BEHAVIOUR_ENV` (`config-hash.ts:14`). Say so.
- **E9a acceptance**: re-running the unchanged solver over the corpus reproduces every captured `LayoutResult` byte for byte.
  This proves the capture is complete.
- Hard suite: E8's hard suite ran through the API server on `keyif_ai_demo` with scratchpad scripts (`AI-07-experiments.md`
  note 6). A "scratch flag in the suite runner" cannot reach the pipeline's `observe` port inside the Nest process, because
  production never sets it (`pipeline.ts:56`). Pick one:
  - (a) Run the hard probes through the harness (`AI_EVAL_MATRIX=hard`, `eval.live.ts:33`). Note that the catalogue then
    differs from the demo DB used by the judged E8 renders.
  - (b) A dev-only observer wired only when `NODE_ENV !== 'production'` and an explicit flag is set, writing outside the repo.
    This needs a security reviewer.

  Do not add a file-writing observer to the production module.

### R13. Judge design: compare solvers on identical relations
- As written, the judge rerun compares E8 renders against **fresh** E9 runs. Every pair then differs by Haiku brief,
  selection and relation sampling as well as by the solver.
- The observed paired placement SD on fresh runs is 0.86 (31 pairs, SE 0.15). That noise is exactly what the replay corpus
  removes.
- Change: the pre-registered judge comparison for E9 is **E8-solver vs E9-solver on the same captured inputs**.
  - Render both arms with `renderProposalText` (`render-proposal.ts:78`). This needs the capture to include the
    `ProposalCore` minus the scene, or the finishes and names needed to rebuild it.
  - Mix and anonymise both arms. Judge only, $0 Haiku.
  - Keep one live hard-suite run, but only for success rate, latency and non-inferiority.
- Restate the power claim from the observed paired SD, not from the judge MAD:
  - +0.30 is about 1.95 SE at SD 0.86 with n = 31. That is fine as a pre-registered bar.
  - On replayed pairs the SD should be lower. Report it, and also the win/tie/loss sign test.

## Suggestions

- **S1 (E9a scope).** `layoutQuality` needs group detection (`groupCohesion`) and use zones (`useZoneIntrusions`), which land in
  E9c and E9d, yet the E9a rollout row lists only `quality.ts`/`kinds.ts`. Ship floating, orientation, walkway, density and
  window in E9a. Add cohesion and intrusion with E9c and E9d, and back-compute them on the corpus's captured E8 results.
  Quality is pure, so the baseline costs $0 later.
- **S2 (relative thresholds).** "No other metric regresses beyond 5% relative" is undefined for metrics near zero
  (`orientationErrors` → 0, small intrusion counts). Use absolute tolerances for counts and ratios below about 0.1.
- **S3 (group detection).** The seating anchor falls back to "largest armchair", and "first match in table order" lets a
  bedroom armchair (`berjer`/`koltuk`) pull the rug and pendant away from the bed group. Prefer relation edges, then the group
  whose anchor has the largest footprint. "Nearest anchor by id order" has no positions at detection time: say "first anchor
  by id".
- **S4 (one beside function).** `relationPoint` (`candidates.ts:47-60`) and `besidePoint` (`scoring.ts:20-37`) duplicate the
  geometry, and E9b rule 5 changes both. Extract one function. Note that "the item takes the target's rotation first" already
  holds (`candidates.ts:316-318`). When the target stands off the wall (R9 option b), align the back to the wall, not to the
  target.
- **S5 (facing post-pass).** Also skip the post-pass for items that are `beside`/group targets. Rotating a bed or sofa at the
  end (`solve.ts:765-778`) after its nightstands and lamps were back-aligned breaks the alignment.
- **S6 (simpler group placement first).** Before the anchor-pose transaction, try placing the anchor with its footprint
  inflated by the group envelope (sofa + coffee-table gap + table depth; bed + nightstand widths), then the members
  sequentially with their template relations. Use the transaction only when the envelope fails. This is cheaper and easier
  to review, and R7 then matters less.
- **S7 (E9c bed corner pose).** "The bed takes the corner pose" has no mechanism. Specify it as a candidate set (against two
  adjacent walls) or drop it from E9c.
- **S8 (comfort tier).** `walkwayClearance` only tests that every opening can be reached from the first door
  (`walkway.ts:41-47`). The 0.8 m tier does not measure bed-side or wardrobe-front access, which are what CRAMPED is about.
  Keep it, but do not expect it to move CRAMPED alone. The use zones are the lever.
- **S9 (contract).** The `ROOM_FULL` enum extension is forward-only. Old receipts parse, but a receipt containing `ROOM_FULL`
  fails `StoredProposalSchema` (`propose.types.ts:118`) if E9e is ever reverted (same as `WINDOW_FULL`). The web falls back to
  `unplaced.generic` (`tr.json:3351`), so an older web build degrades gracefully. Add both `tr.json` and `en.json` keys.
  `apps/mobile` does not consume proposals, so no mobile change is needed. Decision 3 (missed slot) needs no harness change:
  `scoreAdj` only exempts fixture-empty categories (`score.ts:88-105`).
- **S10 (paired baseline).** Pair the paid confirmations against the E9a capture run (same brief cache, same catalogue, E8
  solver), not against `e8-full-*`. The E9a run is a fresher and more exact control.
- **S11 (residual scale).** `scale` is the distance between `floorPolygon[0]` and `floorPolygon[2]` (`scoring.ts:73-76`). That
  is the diagonal only for rectangles; for L/T rooms it can be a short edge. The new orientation term (0..2) and the
  kind-pair distance terms will dominate or vanish depending on this. Use the bbox diagonal, or keep the new terms in
  separate keys.
- **S12 (metric/solver circularity).** `groupCohesion` uses the same detection and the same distance table that E9c optimises,
  so it will improve by construction. Keep the judge as the final arbiter, as the spec says. Also report one metric not
  derived from `kinds.ts`, for example the mean nearest-related-item gap.

## Order and independence

E9a → E9b → E9c → E9d → E9e is sound, and each part is measurable on the frozen corpus once R12 holds. E9b is independent and
low risk after R1-R4. E9c depends on R5-R7. E9d depends on R8 and can be measured without E9c if the use-zone table ships in
`kinds.ts`. E9e is independent of E9c and E9d (R10, R11) and could even go before E9d, because its cap is calibrated on the
replay. Determinism and purity hold as long as every new table lives in `packages/scene-engine` and every tie-break ends in id
order. The tests already planned (solve twice, compare `JSON.stringify`) cover this. `validateScene` and the web editor are
unaffected provided R4 holds (no change to `CHAIR_CATEGORIES`) and the use zones and the 0.8 m tier stay solver-only.

# AI-07 E9 — Layout solver: orientation, anchoring, functional groups, clearances, density

Status: implementation specification only, 2026-10-30, revised after `AI-07-E9-spec-review.md` (approve with required changes; R1-R13 and S1-S12 resolved, section 11). No code, dependency, migration, commit or paid call is part of writing
this file. It builds on `feature/ai-assistant` with E5, E6a-g, E7b and E8 accepted (`AI-07-experiments.md` note 6). Every file,
symbol and line reference was read in this worktree on 2026-10-30; a symbol marked **new** does not exist yet. The rule is
unchanged: **Haiku decides, code executes**. Haiku (`claude-haiku-5-5`) returns relations (A5); `packages/scene-engine/src/layout`
turns them into coordinates; Haiku never produces a coordinate. Everything E9 adds to the solver is pure and deterministic (no
DB, no clock, no randomness, no LLM), lives in `packages/scene-engine`, and only *fills or refines* what the relations leave
open: an explicit relation field from Haiku always wins over a code default. Section 1 uses the judged E8 renders as motivation; every E9 comparison runs on a captured replay corpus (section 5, E9a).

## 1. Problem

### 1.1 Judge evidence (hard suite, rubric.v1, render.v2)

Source: blind Sonnet verdicts `judge-hard/outbox/batch-0{1..6}.json` mapped through `key.json` (66 renders: baseline 32, E8 34;
every render graded). `batch-01-second.json` is the double-grading of batch-01 and is left out of the counts (with it the
numbers move by at most 1; the reported overall 2.53 → 2.62 is reproduced exactly without it).

| | baseline (n=32) | E8 (n=34) |
| --- | --- | --- |
| overall / placementSense (mean) | 2.53 / 2.84 | 2.62 / **2.82** |
| placementSense distribution (1/2/3/4/5) | 2/9/13/8/0 | 0/13/14/7/0 |
| FLOATING_ITEM | 15 | **15** |
| CRAMPED | 4 | **12** |
| BLOCKS_DOOR | 2 | 2 |
| renders with any placement tag (FLOATING, CRAMPED, BLOCKS_DOOR) | 18 (56%) | 22 (65%) |
| MISSING_ESSENTIAL / ODD_PRICE_BALANCE / NONE | 20 / 7 / 6 | 17 / 4 / 4 |

No render in either run scored placement 5. CRAMPED tripled because E8 placed more items (proposal success 87.6% → 96.2%,
fewer slots lost to truncation) into the same rooms; the solver has no notion of density or use space, so more items means
more crowding.

### 1.2 Example rooms (E8 renders in `judge-hard/inbox/`)

1. **c16-t-sekil, `j06a04998`** (FLOATING, placement 3). Desk against the SW wall at (2.9, 5.0); desk chair at (4.3, 3.5),
   rotated -43°, 1.5 m from the desk. The room's bbox centre is (4.0, 3.5): the chair had `facing` only, so its preferred
   point fell back to the room centre and the facing post-pass rotated it in place.
2. **c35-l-yatak-kolon-giyinme, `jf494f682`** (FLOATING + CRAMPED, placement 2). Bed rotated 90° with its *long side* on the
   S wall (`against` satisfied by flush distance alone); headboard placed separately on the S wall; both nightstands
   1.3-1.6 m from the bed; armchair rotated 53° near the door.
3. **c19-cm-birim, `j9ffd3fbe`** (FLOATING, placement 3; baseline `j729fe2ba` same tag). Bed head on the W wall, headboard
   free-standing at the bed's foot (2.1, 2.1); both nightstands stacked in the SW corner, 1.4 and 1.9 m from the bed.
4. **c01-l-salon-kolon, `j35b3a2a0`** (CRAMPED, placement 3). Sofa on the W wall facing a TV unit on the E wall 6.4 m away
   with the dining table between them; rug at (1.1, 3.2) not under the sofa/coffee table; TV unit 0.6 m from dining chairs.
5. **c15-cok-esya-salon, `j8bf5f697`** (CRAMPED + FLOATING). Eight dining chairs in one straight row beside the table and
   against the TV unit; rug not under the seating group. Also c06 `j524f88a3`: wardrobe side-on to the S wall, 1 m off the
   W wall with the rug between; c03 `j4dab1d6d`: console leaves ~73 cm of a 1.1 m corridor.

### 1.3 Causes in the code

| Failure (tag) | Code path |
| --- | --- |
| Item with no positional relation lands mid-room (FLOATING) | `relationPoint` falls back to the zone or **room bbox centre** (`layout/candidates.ts:81-83`); the free-floor branch searches centre-out (`floorSamples`, `:147-170`; `:505-527`). The FLOOR wall branch runs only when `against`/`centeredOn wall` names a wall (`:429-432`). With no centre/beside/wall term the residual is 0 (`scoring.ts:78-101`), so the first admissible point near the centre is "perfect" (`solve.ts:77`, `:653`). Items the model forgot or sent bare get `{ item }` (`apps/api/src/ai/propose/pipeline.ts:849`) and take this path. |
| `facing` without position: chair far from desk, sofa 6 m from TV (FLOATING) | `facing` only adds angle candidates (`candidates.ts:315-321`) and a facing error that ranks **after** the residual (`scoring.ts:117-123`); nothing pulls the item towards its target. The post-pass then rotates the item in place to face the target (`solve.ts:764-778`). |
| `against` satisfied side-on; wall items rotated off the wall | FLOOR `against` candidates try the wall angle **plus** all relation/quarter-turn angles (`candidates.ts:441`); the residual measures only the flush distance (`scoring.ts:94-98`), not orientation. A rotated candidate with a smaller facing error then wins (`facing` key, `scoring.ts:123`). The facing post-pass rotates `against` items too (`solve.ts:765-777`). |
| Nightstand beside the middle of the bed or anywhere | `beside` targets the referenced item's **centre** offset along its width axis (`candidates.ts:47-60`, `scoring.ts:20-37`), so a 0.38 m nightstand next to a 2.0 m bed sits at the bed's mid-length, and if that fails the search spreads over the room. |
| No group: rug, coffee table, armchairs, chairs, headboard unrelated (FLOATING, CRAMPED) | Placement order is footprint area (`solve.ts:539-547`), item by item. The only multi-item transaction is a surface host with its guests (`solve.ts:498-508`, `:659-723`). A rug `under` targets the bbox centre of whatever it lists (`candidates.ts:62-71`), so a scattered seating "group" gives a rug in the gap between them. Dining chairs follow Haiku's `beside` chains into a row. |
| Crowding, blocked fronts, narrow passages (CRAMPED, BLOCKS_DOOR) | The clearance key is the nearest-neighbour gap capped at **0.15 m** (`scoring.ts:121-123`): 15 cm counts as perfect. The walkway rule only checks that openings stay reachable at **0.60 m** (`solve.ts:106`, `:258`); nobody checks the space in front of a wardrobe, beside a bed or behind a desk chair. There is no density limit: every selected item is placed if it fits geometrically. |

Also relevant: `facing` is not a dependency (`relations.ts:107-119`), so the ready order is footprint area alone and a sofa is
placed before its TV unit (R1); the clearance key, not only `facing`, can let a side-on `against` candidate win (`scoring.ts:121-123`).

## 2. Goal and scope

In: pure solver changes in `packages/scene-engine/src/layout`; a pure layout-quality module shared by tests and the eval; an
eval-only capture of the winning solver input for $0 offline replay and replay-based judging; (E9e) a pre-A5 density drop with
one new unplaced code.

Out: any Haiku schema or prompt change (section 4); `validateScene` and the web editor (no change to `CHAIR_CATEGORIES`,
`TABLE_CATEGORIES` or wall reprojection; use zones and the comfort walkway are solver-only); catalogue content
(MISSING_ESSENTIAL); the judge rubric and renderer (`render.v2` stays); any file writing in the production module.

## 3. Shared definitions (land with E9a in **new** `layout/kinds.ts`)

### 3.1 Category kinds (exact slugs of `CATEGORY_TREE`, `apps/api/src/ai/propose/vocabulary.ts:12-129`)

| kind | slugs |
| --- | --- |
| wall-hugging | `gardirop`, `dolap`, `kitaplik`, `vitrin`, `tv-unitesi`, `konsol-dresuar`, `sifonyer`, `ayakkabilik-portmanto`, `makyaj-masasi`, `calisma-masasi`, `komodin`, `mutfak-dolabi`, `lavabo-dolabi`, `buzdolabi`, `camasir-makinesi`, `kurutma-makinesi`, `bulasik-makinesi`, `su-sebili`, `yatak-basligi` |
| bed (head to wall) | `yatak`, `ranza`, `cocuk-karyolasi`, `besik` |
| seating | `kanepe`, `moduler-kanepe`, `koltuk`, `berjer`, `armut-koltuk`, `puf` |
| focal | `tv-unitesi`, `televizyon` (FLOOR) |
| table | `yemek-masasi`, `toplanti-masasi`, `sehpa`, `yan-sehpa`, `calisma-masasi`, `bar-arabasi` |
| seat, tucking (validator `chair`) | `sandalye`, `tabure` (validator also `bar-taburesi`) |
| seat, solid (validator `solid`) | `calisma-koltugu`, `misafir-sandalyesi` |
| rug | `hali` (validator also `kilim`, `paspas`) |
| lamp | `lambader` (FLOOR), `masa-lambasi` (SURFACE) |
| free-standing allowed | `yemek-masasi`, `toplanti-masasi`, `sehpa`, `puf`, `armut-koltuk`, `bitki`, `bar-arabasi`, `bahce-mobilyasi` |

The heuristic `height >= 1.0 m && depth <= 0.7 m` → wall-hugging applies **only** to FLOOR slugs absent from every row, never
to seats, seating or lamps (`calisma-koltugu` and `lambader` would match it). A unit test iterates over the categories of
`apps/api/test/live/eval/catalogue.fixture.json` and the leaves of `CATEGORY_TREE`, so every new slug is a visible decision.
`CHAIR_CATEGORIES` (`validation.ts:105-106`) is **not** extended in E9: that would change `validateScene` and the editor.

### 3.2 Kind-pair functional positions (front = the target's local +Z)

| item → target | position | by `productKind` |
| --- | --- | --- |
| tucking seat → table | seat centre 0.10 m outside the table edge, facing the table centre (validator seat-centre rule, `validation.ts:707-717`) | `chair` |
| solid seat → desk/table | front edge gap 0.05 m: centre at table edge + own half depth + 0.05 m | `solid` |
| coffee table → sofa/armchair | 0.45 m edge gap in front | `table` |
| armchair/pouf → coffee table | 0.45 m edge gap, facing it | `solid` |
| TV unit → sofa (inverted, R1b) | on the wall the sofa faces, centred on the sofa axis; sofa-TV 1.5-3.5 m | `solid` |
| other `facing` without position | 1.0 m in front of the target | any |

### 3.3 Score vector (one definition, used everywhere)

`[hard, violation, intrusion, windowFront, comfort, residual, facing, clearance, sample]`

- `violation` (count): outside a named zone; not flush (> 0.02 m) to a named or effective wall; back not to that wall
  (> 10°). These are explicit-intent violations and rank first (R8). Before E9d `intrusion`/`comfort` are 0.
- `intrusion` (m², rounded 0.01, E9d); `windowFront` (m² of footprint within 0.4 m of a window span, items taller than the sill;
  E9b); `comfort` (0 if openings stay reachable at 0.8 m, else 1; E9d).
- `residual`: the continuous distance terms only (centre, beside, wall offset along, kind-pair point), normalised by the room
  **bbox diagonal** instead of `floorPolygon[0]`-`[2]` (`scoring.ts:73-76`; wrong for L/T rooms).
- `isPerfect` (`solve.ts:76-77`) is every key except `sample`; both selection paths (`solve.ts:649-653`, `:716-718`) use it.

### 3.4 Effective relations

A per-solve map `effective: Map<itemId, LayoutRelation>` built in `solveLayout` **before** `dependencies` (`solve.ts:483-485`)
from the parsed relations plus code defaults; the input is never mutated. Defaults only fill fields that are absent, never
overwrite a model field, and are skipped when they would close a dependency cycle or fail `layoutRelationErrors`
(`relations.ts:154-224`, e.g. `under` only for rugs). Each default carries an internal `source: 'default'` marker (not in any
model schema) so the post-pass rule and `orientationErrors` know which items were default-placed.

As built in E9c (architect re-read of E9c, required change 1; replaces the planned `frontOf`/`seatOf` operators): group
positions are effective kind-pair rules (`pair`: `front`, `ring`, `seat`) plus default `beside` (nightstand) and `above`
(pendant), with order-only `after`/`waits` edges. They live only in the per-solve effective map, never in `dependencies`, so they
never yield `DEPENDENCY_*` and cannot close a dependency cycle; a failed target releases the waiter (the member is placed alone).
Order cycles are broken by the mutual-pair pass (`after`) or by the round-without-progress rule (any order edge).

Two group rules reinterpret a model field, each behind one constant in `GROUP_OPTIONS` (`effective.ts`): `reseatBesideChains`
(decision 5, accepted 2026-10-31: default on) and `zoneCentreYields` (decision 7, default on): a coffee table, armchair, seat or rug whose only
positional field is `centeredOn` a zone keeps that zone as a `violation` constraint and takes its group position inside it. A
member whose model zone does not overlap its anchor's model zone gets no group default (review finding 1), and a group position
outside the member's zone is searched in the zone's own grid first, so the explicit zone wins.

## 4. Haiku schema and prompt

No change in E9a-E9e. (The long-term fix for `zoneCentreYields`, decision 7, is an E9f prompt lever: ask the model to use
`zone`, not `centeredOn` a zone, for group members.) The rules interpret existing fields or fill empty ones, like E6c's code-placed items
(`apps/api/src/ai/propose/code-placed.ts:8`). The schema stays within the measured limits (no `oneOf`, no
`minimum`/`maximum`/`maxItems`, ≤ 16 union parameters, ≤ 10 optional properties, list cuts on the server). Prompt hashes and the
brief cache stay valid. A prompt lever (E9f) is a separate later experiment, only if the replay shows that missing model
intent (`forgotten`/`bare`, `pipeline.ts:46`) limits the groups.

## 5. Proposed changes, smallest first

### E9a — Instrument (no behaviour change)

1. `layout/kinds.ts` (section 3) and **new** `layout/quality.ts`: `layoutQuality(input, result)`, pure. E9a ships
   `floatingRatio`, `orientationErrors`, `walkwayWidthM`, `densityRatio`, `windowFrontItems` and `nearestRelatedGapM` (a metric
   not derived from the kind tables, S12). `groupCohesion` lands with E9c and `useZoneIntrusions` with E9d; both are
   back-computed on the corpus's captured E8 results ($0, quality is pure).
2. Capture, eval only:
   - `observe.layout?(capture)` on the existing `observe` port (`pipeline.ts:57`), called **once**, at the `return` of
     `arrangeAndSolve` (`pipeline.ts:810-818`), with `best.solverInput`, `best.result` and the solve time. Never per `solve`
     (it runs up to four times: `:752`, `:763`, `:795`, `:807`). Production never sets the observer, and the production
     module never writes files.
   - The eval observer (`run-cell.ts`) serialises `products`/`fixtures` (`types.ts:17-18`) as id-sorted entry arrays with every
     `ProductDims`/`FixtureDims` field, including `heightMap`, recess and support fields (they affect support and determinism),
     plus the `ProposalCore` without the scene and the render names needed by `renderProposalText` (R13). Synthetic eval briefs
     only; no user data.
   - `AI_EVAL_CAPTURE_LAYOUT=1` (**new**) writes `out/<runId>/layout-inputs/<cellKey>.json` atomically (temp file + rename).
     It stays out of `BEHAVIOUR_ENV` (`config-hash.ts:14`) because it does not change behaviour.
   - A corpus manifest `layout-inputs/manifest.json` (`configHash`, `headSha`, `diffHash`, `RENDER_VERSION`, count, bytes) is
     written at the end of the run. The replay loads only captures whose `cellKey` is in `cells.jsonl` (a resumed run,
     `eval.live.ts:160`, can leave orphans or gaps) and refuses to mix manifests.
3. `CellResult.layout?` (optional, old cells read as absent) and a report section with metric means, `solveMs` p50/p95, the
   solver's `cost`/`total` used, and paired deltas.
4. **New** `apps/api/test/live/eval/layout-replay.ts`: re-solves a corpus with the working-tree solver; prints per-metric
   baseline vs candidate, per-input diffs (placed count, unplaced reasons **including curtains per reason**, items moved
   > 0.5 m) and, with `--render`, writes both arms' judge renders (R13).
5. Corpus: one core full-matrix run of the unchanged E8 code with `AI_EVAL_REUSE_BRIEF=1` and capture on, plus one hard-probe
   run through the harness (`AI_EVAL_MATRIX=hard`, `eval.live.ts:33`). The hard probes use the eval catalogue, not the
   `keyif_ai_demo` DB of the judged E8 renders, so the E8 judge numbers in section 1 are motivation only; every E9 comparison
   uses the corpus.
6. **Acceptance:** re-solving the corpus with the unchanged solver reproduces every captured `LayoutResult` byte for byte
   (proves the capture is complete); the replay is deterministic across two runs.

### E9b — Orientation, anchoring, distance (5 rules)

1. **`against` means back to the wall.** Orientation error becomes a `violation` (section 3.3). FLOOR wall candidates yield the
   wall angle first; the other angles stay as a fallback.
2. **Facing post-pass** (`solve.ts:765-778`) skips items with `against`/`centeredOn wall`, default wall-placed items, and items
   that are a `beside`/group target (rotating a bed after its nightstands were aligned breaks them, S5).
3. **Wall-hugging default.** A FLOOR request of a wall-hugging or bed kind (3.1) with no positional field gets an effective
   `against` (3.4). Walls are ordered by `orderedMountWalls` (`candidates.ts:212-243`; facing target, then distance, then
   index). The FLOOR wall branch, which today ends with `return` (`candidates.ts:502`), is restructured so that a default
   (not a model `against`) continues into the free-floor search when no wall works. Wall samples for items taller than a
   window's sill rank window spans last, and `windowFront` (3.3) penalises the rest, so curtains keep their place (E8 took
   curtain `BLOCKED` from 14 to 0; the replay reports curtain unplaced reasons).
4. **`facing` pulls (R1).** (a) `facing` becomes an *order-only* edge for the pairs in 3.2: the ready order (`solve.ts:553-560`)
   prefers the focal/target item first, but it is never a dependency, never yields `DEPENDENCY_UNPLACED`/`DEPENDENCY_CYCLE`, a
   failed target releases the waiter, a mutual pair is broken by table direction then id, and a round without progress
   ignores order edges. (b) For sofa/armchair → TV the rule is inverted: the TV unit is placed relative to the already placed
   seat (3.2), because the sofa is larger. With a target placed and no positional field, the kind-pair point (3.2) enters the
   residual.
5. **`beside` aligns backs.** One shared function replaces `relationPoint`'s beside branch (`candidates.ts:47-60`) and
   `besidePoint` (`scoring.ts:20-37`) (S4): offset along the target's width and shifted along its local -Z by
   `(targetDepth - ownDepth) / 2`. The target's rotation is already tried first (`candidates.ts:316-318`).

Positive side effect: back-to-wall items now satisfy `wallBehind` in `reprojectWallItems` (`wallReproject.ts:115-135`), so they
follow wall edits in the editor; side-on items are not carried today.

### E9c — Functional groups

1. **Detection (new `layout/groups.ts`).** Groups seating, dining, bed, desk (anchors and members from 3.1). Membership comes
   first from relation edges (`under`, `beside`, `facing`, `centeredOn item`, `above`; either direction, then through members);
   an item without an edge joins the compatible group whose anchor has the largest footprint across all compatible groups, then
   the smaller anchor id (S3; as built, better than "first by id among one type", e.g. for two sofas), preferring a group that
   already holds an item it has an edge to; only a `hali` takes a rug slot by the kind tables (other rugs need an edge). An item
   is in at most one group.
2. **Defaults (effective relations, 3.4)** for members without a positional field: coffee table 0.45 m in front of the sofa
   (`pair front`); armchair/pouf around the coffee table (`pair ring`, ends first; the E9b `ring` for model-`facing` armchairs
   takes the ends first too); rug in front of the sofa covering the coffee table and the sofa's front (or the bed's lower two
   thirds); nightstand `beside` bed left, then right; dining/desk seat at a slot (`pair seat`, 3.2 position), facing the table;
   pendant `above` dining table, else coffee table.
3. **Placement, simple path first (S6).** The anchor is placed with its footprint inflated by the group envelope (sofa +
   0.45 m + coffee-table depth; bed + nightstand widths on both sides); the members then follow sequentially with their
   effective relations. The envelope is only a candidate filter for the anchor; members are validated normally.
4. **Transaction fallback (R6, R7)**, used only when the envelope admits no intact anchor pose (none without a `violation`, a
   missed default wall included). Soft members are the members E9c positions (`groupDefault`):
   - Two member classes. *Bound* members are surface guests: indivisible, exactly today's behaviour (`solve.ts:497-508`,
     `:563-567`, `:701-704`). *Soft* members are E9c group members: releasable; a soft member's pre-failure (`UNKNOWN_PRODUCT`,
     `FIXED_ITEM`, `ANCHOR_NOT_ALLOWED`) never fails the anchor, and a soft member with an unmet external dependency is left out
     of the transaction (no readiness deadlock, `solve.ts:557-560`, `:756-761`).
   - Pose vector (as built, architect re-read 4): `[hard, Σviolation, missed, Σintrusion, ΣwindowFront, comfort, Σresidual,
     anchor facing, anchor clearance, sample]`; per-item keys summed over anchor and placed members, scene-level keys (`comfort`)
     once, the count of members the pose could not place right after `violation`, so no soft preference sheds a member.
   - In the existing `good`/`ADMISSIBLE_ALTERNATIVES` loop (`solve.ts:669-721`) a pose counts as admissible when the anchor
     and all bound members fit; soft members that do not fit in that pose count in `missed`. After the loop, soft members
     not placed in the chosen pose are released (their per-item allowance restored) and solved alone afterwards.
   - Sub-budget: at most 25% of the remaining `cost` (`solve.ts:524-538`); when exhausted the best pose so far is taken and
     soft members are released. At most 8 soft members per transaction.
5. **Dining seat slots.** Seat candidates: slots on both long sides at 0.6 m pitch, then the ends, positions per 3.2 by
   `productKind`, alternating sides. A model `beside` chain maps to slots only with `reseatBesideChains` (owner decision 5,
   accepted 2026-10-31: default on) and only when its `beside` links, seat to seat, reach the table; bar stools (`tabure`,
   `bar-taburesi`) never.
6. **Bed group.** Head to the wall (rule E9b.3), nightstands back-aligned at the head, rug under the lower two thirds. The bed
   stays flush to the wall (R9 option a: a stand-off by headboard depth, 0.07-0.08 m in the fixture, exceeds
   `WALL_CONTACT_BAND` 0.05 m, `wallReproject.ts:27`, and would separate bed and headboard on a wall edit). A separately
   requested `yatak-basligi` with a bed is **not** handled in E9c; it keeps today's behaviour until owner decision 6. The
   "corner pose" is dropped (S7).
7. `groupCohesion` (section 6.1) ships here.

### E9d — Use zones and comfort walkway

1. **Use zones** (table in `kinds.ts`): wardrobe, display cabinet front 0.7 m; chest, nightstand, sideboard, console, TV unit
   front 0.5 m; bed each accessible long side 0.6 m and foot 0.5 m; desk front 0.8 m; sofa/armchair front 0.45 m; dining table
   0.6 m around. Members of the same group may enter (seat in a desk zone, coffee table in a sofa zone).
2. **`intrusion`** (3.3): overlap of this item with others' zones plus others' footprints with this item's zone. It ranks after
   `violation`, so it never moves an item out of its named zone or off its named wall (R8). Soft: no new `NO_FIT`. An
   intruding admissible candidate counts half towards `ADMISSIBLE_ALTERNATIVES` (`solve.ts:65`).
3. **Comfort tier 0.8 m** for admissible candidates only, with a second cached `createWalkwayGrid` (`solve.ts:263`), charged
   in `count` (`solve.ts:534-538`). The hard gate stays 0.6 m. It tests reachability between openings only
   (`walkway.ts:41-47`), not bed-side or wardrobe access; the use zones are the lever for CRAMPED (S8).
4. `useZoneIntrusions` (section 6.1) ships here.

As built (E9d, `AI-07-E9d-replay.md`): the table is `USE_ZONE_SLUGS`/`useZoneSpec` in `kinds.ts` (chest `sifonyer`, sideboard
`dolap`); the geometry, exemptions (one detected group, or a model relation edge) and switches live in `layout/useZones.ts`.
Four additions, each forced by a replay finding: (a) an item's single front strip behind a wall or in a structure counts as
intrusion (`useZoneBlockedArea`), else a desk turns to face the wall to keep its zone clear; (b) `comfort` is 1 only when the
candidate breaks a 0.8 m walkway its base scene still had (a base without it gives every candidate 0, so nothing is ranked by
it); (c) the E9d keys never cost an item: a solve in which they ranked a candidate and that leaves an item unplaced for a search
reason (`NO_FIT`, `WALKWAY_BLOCKED`, `BLOCKED`, `SEARCH_LIMIT`, `DEPENDENCY_UNPLACED`, `NO_WALL`) is solved again without them,
and the preference solve is kept only when it places more items, or as many and all the plain solve places, and leaves no
model point-relation item more than 0.3 m further from its point than the plain solve; both solves share one `LAYOUT_LIMITS`
budget (the preference solve at most half once an E9d key has ranked a candidate, the plain solve the rest; overshoot at most
one validation, as before), and `search.preferenceResolve` says which result was kept (review R2, findings 3-4); (d) owner
decision 8 (`USE_ZONE_OPTIONS.pinPointRelations`, default on): an item whose model relation fixes its point (`beside`,
`centeredOn` an item or a wall, `under`, `above`, `onSurface`, `onWindow`) carries its intrusion in its distance residual
(1 m² as 1 m) instead of the `intrusion` key, and its soft `comfort` key is 0 (review R1). A use zone may therefore slide it a
little, and neither key moves it far from its point by itself. It can still end further away when a neighbour or its target
was placed differently (the replay reports this count as the pinned guard). Decision 2 ships as proposed (soft, `COMFORT_OPTIONS.hard`
false; the hard switch is tested). Metrics: `useZoneIntrusions` (pairs > 0.05 m²), `useZoneIntrusionM2`, `useZoneWallBlocked`.

### E9e — Density cap with an honest drop

1. **New** `layoutDensity(room, scene, products, requests)`: area of the **union** of non-rug FLOOR footprints (requests, fixed
   scene items, captured floor obstacles via `isCapturedFloorObstacle`) on a 10 cm raster, excluding tucking seats
   (validator `chair`) placed at a table, over free floor (polygon minus structures).
2. **Cap from the corpus (R10).** After E9a, report `densityRatio` per room type against the judge's CRAMPED tags and against
   ordinary rooms (a 3 x 3.5 m bedroom with bed, two nightstands, wardrobe and desk is already ≈ 0.6). Propose a cap, possibly
   per room type, that drops instances in at most 2% of core cells **on the replay**, before any paid run. No value is preset.
   **Group-aware ranking (architect re-read of E9c, 6):** detect groups at the drop point with `detectGroups(…, [])` (kind
   tables only, no relations before A5); never drop an anchor while keeping its members; rank kind-table members (a second
   armchair or pouf, a side table) before their anchor; if an anchor must go, drop its group-positioned members with it; count
   tucked seats as in `densityRatio`; unit test in `pipeline.spec.ts`.
3. **Drop point (R11):** right after `codeRelations`, where E6c drops curtains beyond capacity (`pipeline.ts:686-690`), so A5
   never sees the dropped instances and no relation can reference them. Rank: not `mustHave`, then slot priority, then later
   instances of a multi-count slot, then largest footprint, then id. Never a must-have, pinned or moved item.
4. Unplaced `ROOM_FULL` (new in `UNPLACED_CODES`, `propose.types.ts:12-23`); not in `REPAIRABLE` (`pipeline.ts:101`). No extra
   warning: the unplaced list already says it, as for `WINDOW_FULL`. `tr.json` and `en.json` keys; an older web build falls
   back to `unplaced.generic`; `apps/mobile` does not consume proposals. The extension is forward-only (a receipt with
   `ROOM_FULL` would not parse if E9e were reverted, as with `WINDOW_FULL`) (S9).

As built (E9e, `AI-07-E9e-replay.md`): `layoutDensityEstimate` (`layout/density.ts`) is the pre-solve form of 5.E9e.1: the union
of fixed and captured floor footprints on the `layoutDensity` raster plus each request's own footprint (requests have no position,
so they are summed); a tucking seat that `detectGroups(…, [])` seats at a dining table or desk adds 0. The drop is
`densityDrops` (`apps/api/src/ai/propose/density.ts`): units ranked by slot priority, later instance, larger footprint, id; a group
member that takes floor is its own unit and goes before its anchor; an anchor goes only when none of its remaining members takes
floor or is kept, and then with them (tucked chairs, rug, pendant); a member is never left without its anchor; must-have, pinned
and moved instances never go; the drop stops at the cap. The cap is one value, 0.65 for every room type (`DENSITY_CAPS.DEFAULT`):
on the `e9c0` corpus it drops instances in 6 of 432 core cells (1.4%); 0.60 would drop in 12 (2.8%). Eval scoring: `ROOM_FULL`
instances are missed slot instances (`rowsFromCore` counts placed item ids; no harness change, decision 3).
After the E9e review (`AI-07-E9e-review.md`): nothing is dropped when the cap cannot be reached at all (must-haves or existing
furniture alone above it); after the cap is reached, units not needed for it come back in reverse drop order (a member only with
its anchor). The cap is on the estimate's scale, not `densityRatio`'s, and is a tail guard with no measured quality gain (the
judge's CRAMPED tags peak at estimates 0.45-0.60); quality evidence is deferred to 6.4. A reseat fallback solve (re-seating off)
covers a standalone FLOOR item that re-seated chairs crowd out (c34). `ROOM_FULL` is forward-only: a rollback cannot parse a stored
receipt with it (deploy note).

## 6. Metrics and acceptance

### 6.1 Code-scored metrics (`layoutQuality`)

| metric | definition | dir |
| --- | --- | --- |
| `floatingRatio` | placed non-rug FLOOR items neither within 0.12 m of a wall/structure face nor within 0.6 m edge gap of an item they relate to or share a group with, over placed non-rug FLOOR items; free-standing kinds (3.1) with their group present are exempt | ↓ |
| `orientationErrors` | wall-anchored (model or default) items > 10° off the wall normal | → 0 |
| `nearestRelatedGapM` | mean edge gap from each item to the nearest item it has a relation edge with (no kind tables); report only since E9c (it rewards a coffee table pushed against its sofa over the 3.2 gap) | report |
| `relatedExcessGapM` (E9c) | over the same items, mean of `max(0, nearest related gap − 0.6 m)` (the `floatingRatio` threshold, no kind table) | ↓ |
| `relatedFarShare` (E9c) | share of those items whose nearest related gap exceeds 0.6 m | ↓ |
| `groupCohesion` (E9c) | mean over a room's groups of each group's share of satisfied predicates (pooled counts reported as `groupPredicates`/`groupSatisfied`; groups detected over placed items, so a failed sofa makes the largest armchair the metric's anchor, and an unplaced member drops its own predicate; S12 caveat): seating (focal within 30° of the sofa front and 1.5-3.5 m; coffee table 0.3-0.6 m gap; rug overlaps coffee table ≥ 80% and sofa ≥ 15%; armchairs ≤ 2.5 m from the coffee table, facing within 45°), dining (seat per 3.2 within 0.1 m, facing within 30°; pendant ≤ 0.3 m from table centre), bed (head to wall; nightstands ≤ 0.15 m from the side within 0.3 m of the head), desk (seat per 3.2 within 0.1 m, facing within 30°) | ↑ |
| `useZoneIntrusions` (E9d) | item pairs with use-zone overlap > 0.05 m² | ↓ |
| `walkwayWidthM` | largest of 0.6/0.7/0.8/0.9 m keeping every opening reachable (`walkwayClearance`) | ↑ |
| `densityRatio` | `layoutDensity` of the final scene | report |
| `windowFrontItems` | non-curtain items taller than the sill within 0.4 m of a window span | ↓ |

`groupCohesion` is optimised by the same tables it measures (S12): it is a diagnostic, not the acceptance target; the judge is.

### 6.2 Replay gate (every part, $0, before any paid run)

- E9a: byte-identical reproduction (5.E9a.6). Every later part: two replays byte-identical; validator `ok` and reachable on
  100% of results.
- Target metric: E9b `orientationErrors` = 0, `floatingRatio` ↓ ≥ 30% relative, curtain unplaced not up; E9c `groupCohesion`
  ↑ ≥ 0.15 absolute, `relatedExcessGapM` ↓ against E8 and not up against E9b beyond the S2 tolerance (replaces
  `nearestRelatedGapM` ↓, architect re-read 5); E9d (amended after `AI-07-E9d-review.md`): `useZoneIntrusions` ↓ ≥ 20% against E8 with `pinPointRelations` on (the −50% target
  moves to the cumulative E9e + E9f gate), the pinned guard (model point-relation items ending > 0.3 m further from their point
  than in E9c) reported, `search.cost` ≤ `LAYOUT_LIMITS.cost` on every input (one validation of overshoot, as before E9d), and
  hard-suite `groupCohesion` down by at most 6% relative against E9c, accepted only if the 6.4 judge comparison does not score
  E9d worse on hard inputs; E9e cap per 5.E9e.2.
- **S2 exception (owner, 2026-10-31):** `orientationErrorsNamed` may rise +9-11% relative (above the 5% of S2) from the no-loss
  retry's small-room recovery (c31, b14: the cells the >= 2 placed-items gate line requires to recover stand side-on on their
  named wall, as in E8). Recorded here; the replay still reports the metric.
- No regression elsewhere (S2): ratios and counts below 0.1 or 5 use absolute tolerances (± 0.02 ratio, ± 1 count per 100
  inputs); larger values ≤ 5% relative.
- Placed count drops ≤ 2% of items (E9e drops reported separately); `NO_FIT` and `SEARCH_LIMIT` each not up by more than
  1 percentage point, with the solver's `cost`/`total` per input reported so a budget cause is visible.
- Solve time p95 ≤ 1.5 x the E8 solver on the corpus, every input < 2 s on the dev machine.

### 6.3 Paid confirmation (after E9b, E9d, E9e)

Paired against the E9a capture run (same brief cache, catalogue and E8 solver; a fresher control than `e8-full-*`, S10):
- core full matrix, `AI_EVAL_REUSE_BRIEF=1`: Δ scoreAdj ≥ -2σΔ (E6 non-inferiority); 0 new failures; latency p95 not worse by
  more than 1 s (E8: 21.4 s); metrics move as on the replay; `ROOM_FULL` in ≤ 2% of core cells.
- hard probes (`AI_EVAL_MATRIX=hard`, one repeat): proposal success not lower than the E9a run minus 2 points; no unreachable
  opening. This live run is for success, latency and non-inferiority only.

### 6.4 Blind judge on identical inputs (R13)

The pre-registered comparison is **E8 solver vs E9 solver on the same captured hard-probe inputs** (after E9d, and after E9e
if it changes a render): `layout-replay.ts --render` writes both arms with `renderProposalText` (`render-proposal.ts:78`),
rebuilt from the captured `ProposalCore` with each arm's scene and unplaced list; both arms are mixed and anonymised (new ids,
new `key.json`), rubric.v1, render.v2, batch-01 double-graded. $0 Haiku.

Pass: **placementSense paired Δ ≥ +0.30**, FLOATING_ITEM and CRAMPED each at most half of the E8-solver arm's count,
BLOCKS_DOOR not higher, overall not lower (veto at -0.3). Power: the observed paired SD on fresh runs is 0.86 (31 pairs,
SE 0.15), so +0.30 is ≈ 1.95 SE; replayed pairs remove Haiku variance and should have a lower SD. Report the SD and the
win/tie/loss sign test. If placement does not move, E9 is not accepted regardless of code metrics.

## 7. Test plan

- **Unit**: `kinds.ts` covers every fixture category and tree leaf (3.1); heuristic never applies to seats/lamps. E9b:
  side-on `against` loses to back-to-wall (also when clearance differs); post-pass skips wall-anchored and beside targets;
  bare wardrobe goes to a wall, and falls back to free floor when every wall is blocked; wall-hugging item avoids a window
  span when another wall is free and a curtain on that window still places; sofa facing a TV unit, sofa larger, ends
  1.5-3.5 m apart (R1); desk seat by `productKind` (`calisma-koltugu` keeps a positive gap and causes no `ITEM_OVERLAP`,
  `sandalye` tucks); `beside` back-aligned for four rotations next to the convention test (`relations.ts:21-28`); order edges
  never create `DEPENDENCY_*` and a mutual pair resolves deterministically. E9c: detection from edges and from the kind
  tables, a bedroom armchair does not steal the bed's rug; defaults never overwrite model fields, never close a cycle, never
  fail `layoutRelationErrors`; envelope path places sofa, coffee table and rug; transaction: bound guest still indivisible,
  soft member released, pre-failed soft member does not fail the anchor, sub-budget leaves budget for later items; six chairs
  on a 1.8 m table fill both long sides. E9d: intrusion area; wardrobe front stays free when possible; an item never leaves
  its named zone to avoid intrusion (R8); 0.8 m tier preferred and charged. E9e: union area, tucked chairs not double-counted,
  fixed and captured obstacles included, drop ranking, must-have/pinned/moved never dropped, A5 never sees dropped aliases.
- **Fixtures**: extend the six templates (`fixtures.test.ts`) with seating, dining and bed sets and assert `layoutQuality`
  bounds; commit 5 anonymised corpus inputs (c16, c35, c19, c01, c15 analogues; geometry and dims only) as
  `layout/__fixtures__/e9-*.json`.
- **Editor parity**: `reprojectWallItems` test: an E9b back-to-wall FLOOR item follows a wall move (R9).
- **Determinism**: every new test solves twice and compares `JSON.stringify`.
- **Performance**: existing budgets unchanged; new "salon 25 items, 3 groups, 8x6 m" < 3 s; 64-oversize still < 15 s.
- **API / web (E9e)**: `pipeline.spec.ts` (drop point before A5, ranking, no repair); contract fixture; `tr.json`/`en.json`
  key and an unplaced-list component test.

## 8. Rollout

| part | content | review |
| --- | --- | --- |
| E9a | `kinds.ts`, `quality.ts` (5 metrics + nearest gap), `observe.layout`, atomic capture + manifest, `layout-replay.ts` (+ `--render`), report; corpus run | code + security (eval file writes, observer never wired in production) |
| E9b | 5 rules, score vector 3.3 (violation, windowFront, residual scale) | code |
| E9c | groups, effective-relation defaults with `frontOf`/`seatOf`, envelope path, transaction fallback, seat slots, `groupCohesion` | code + architect re-read of the transaction |
| E9d | use zones, intrusion, comfort tier, `useZoneIntrusions` | code + performance |
| E9e | `layoutDensity`, calibrated cap, pre-A5 drop, `ROOM_FULL` | code + API + web |

Order E9a → E9b → E9c → E9d; E9e depends only on E9a and may go before E9d. Each part is one commit after review, replayed
first. E9b is low risk and acceptable on its own if E9c slips.

## 9. Risks

- More unplaced items: new keys are preferences, not gates (except E9e); placed-count and `NO_FIT`/`SEARCH_LIMIT` gates.
- Budget starvation by groups: envelope path first, 25% sub-budget, 8-member cap, comfort raster only for admissible
  candidates and charged; cost/total reported per input.
- Overriding the model: defaults fill only empty fields; `violation` ranks before every code preference; two rules
  reinterpret a model field, each behind a constant: seat chains of one table (decision 5, on since 2026-10-31) and
  `centeredOn` a zone for group members (decision 7, on).
- Lexicographic surprises: 3.3 is the single vector; unit tests pin it; the replay lists items moved > 0.5 m for a manual look
  at 10 samples.
- Metric circularity: cohesion is diagnostic; acceptance is the judge on identical inputs.
- Corpus drift: recapture after any relations-affecting change (E9f) or catalogue change; the manifest refuses mixing.
- Hard probes vs demo DB: the corpus catalogue differs from the judged E8 renders; both judge arms come from the corpus.

## 10. Owner decisions

Decided 2026-10-31 (owner):

1. **Density cap: yes.** The value is calibrated on the replay corpus (drops instances in at most 2% of core cells), per room type
   only if needed; the numerator is the union of footprints including fixed and captured obstacles (R10). Calibrated value 0.65
   for every room type (`AI-07-E9e-replay.md`).
3. **`ROOM_FULL` in `scoreAdj`: counts as a missed slot** (no harness change: unplaced instances are not placed item ids).
5. **Dining seat slots: yes.** `reseatBesideChains` default on: code seats dining chairs that Haiku chained with `beside` around
   the table, with the narrow rule as implemented (no bar stools; only chains whose `beside` links reach the table). A reseat
   fallback solve with re-seating off recovers a standalone FLOOR item the seated group crowded out when it places one more root
   and loses none (E9e review finding 3; 2 of 3 c34 inputs recovered, `AI-07-E9e-replay.md`).
- **S2 exception accepted** for `orientationErrorsNamed` (+9-11% relative) from the no-loss small-room recovery (c31, b14);
  recorded in the 6.2 gate.

Still open (unchanged, shipped as described):

2. **Comfort walkway**: 0.8 m as a soft solver preference (shipped as the E9d default) or a hard solver gate
   (`COMFORT_OPTIONS.hard`, tested; editor unchanged either way).
4. **Spend**: corpus run (core with brief reuse ≈ $0.7, hard probes ≈ $0.3), three confirmations ≈ $1 each; Sonnet usage for
   one or two replay judge rounds (Haiku $0).
6. **Headboard with a bed**: (a) skip a separately requested `yatak-basligi` when a bed is placed (the fixture beds are
   0.95-1.16 m high and have one) with an honest new unplaced code, or (b) teach `reprojectWallItems` to carry an item standing
   flush against a carried item (web editor change, editor review), then stand the bed off by the headboard depth.
7. **`zoneCentreYields`** (E9c, default on): a group member whose only positional field is `centeredOn` a zone keeps the zone
   but takes its group position in it (the main FLOATING/CRAMPED fix for coffee tables: 105 of 150 are zone-centred). Off
   restores the literal centring; the durable fix is the E9f prompt lever.
8. **Use zones and comfort vs model point relations** (E9d, default on): `pinPointRelations` takes a `beside`/`centeredOn`/
   `under`/... item out of both E9d keys: its intrusion only enters its distance residual, and the soft comfort key is 0 for
   it. Free items, items bound only to a wall or zone, and code defaults still yield. Off follows 3.3 literally (`intrusion`
   and `comfort` before every residual): `useZoneIntrusions` falls further (−46% against E8 on the first revision's replay,
   instead of −19% with the switch on after the review fixes), but more model `beside` items move off their point
   (`AI-07-E9d-replay.md`).

## 11. Review resolution (`AI-07-E9-spec-review.md`, approve with required changes)

| item | resolution | section |
| --- | --- | --- |
| R1 `facing` pull has nothing to pull to | order-only facing edges (a) plus inverted sofa → TV rule (b); test | 3.2, 5 E9b.4, 7 |
| R2 wall default: effective relation, fallback, windows | effective relations before `dependencies`; restructured wall branch with free-floor fallback for defaults; `windowFront` key and window-last sampling; curtain reasons in replay | 3.3, 3.4, 5 E9b.3, 5 E9a.4 |
| R3 explicit slugs | exact slug table; heuristic only for unlisted slugs, never seats/lamps; fixture-iterating test; `kose-kanepe` removed | 3.1, 7 |
| R4 desk-seat distance vs validator kinds | offsets per `productKind`; `CHAIR_CATEGORIES` not extended | 3.1, 3.2 |
| R5 missing operators | as built: effective `pair` rules plus default `beside`/`above` with order-only edges, never dependencies (no cycle by construction); defaults before the dependency map; relation-error guards | 3.4, 5 E9c.2 |
| R6 transaction vs surface groups | bound vs soft members, pre-failure rule, pose vector, release rule in the `good` loop, deadlock rule | 5 E9c.4 |
| R7 group budget | envelope path first; 25% sub-budget; cost/total reported; comfort raster charged | 5 E9c.3-4, 5 E9d.3, 6.2 |
| R8 intrusion outranks relations | single vector with `violation` first | 3.3, 5 E9d.2 |
| R9 bed stand-off vs reprojection | bed flush (option a); headboard deferred to decision 6; reprojection test | 5 E9c.6, 7, 10.6 |
| R10 density cap value and definition | union area with scene, captured obstacles, tucked chairs excluded; cap calibrated on the replay, no preset | 5 E9e.1-2, 10.1 |
| R11 drop point | after `codeRelations` before A5 (WINDOW_FULL point); not repairable; no extra warning | 5 E9e.3-4 |
| R12 capture design | once after `best`; serialisation incl. heightMap/recess; atomic writes; manifest; cells.jsonl filter; byte-identical gate; no production file writes; hard probes via `AI_EVAL_MATRIX=hard` | 5 E9a.2-6 |
| R13 judge design | E8 vs E9 solver on the same captured inputs, rendered by the replay; power from paired SD 0.86 plus sign test | 6.4 |

Suggestions: adopted S1 (metrics phased, back-computed), S2 (absolute tolerances), S3 (detection order), S4 (one beside
function), S5 (post-pass skips beside targets), S6 (envelope first), S7 (corner pose dropped), S8 (comfort tier caveat), S9
(contract notes, both locales), S10 (pair with the E9a run), S11 (bbox diagonal; orientation as `violation`), S12 (nearest-gap
metric, cohesion diagnostic). None rejected. Line nits fixed: `arrangeAndSolve` starts at `pipeline.ts:667` (observer at its
return, `:810-818`); `UNPLACED_CODES` is `propose.types.ts:12-23`; the seat-centre rule is `validation.ts:707-717`.

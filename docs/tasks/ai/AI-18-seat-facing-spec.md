# AI-18: seats face their TV (and armchairs never turn their back to the group)

Status: spec rev 2 (2026-11-03), implemented (commits 549c76dc..4b344736, see `AI-18-validation.md`). Rev 1 below kept as written; the
"Rev 2" section and "Implementation notes" at the end override it.
Owner goal: "layouts must look like an interior architect made them". The top complaint: a seat the model gave no wall ends up
turned away from its TV (AI-17 h4: sofa 2.83 m from the TV, **135°** off axis, facing the east window with the TV behind it;
c15 armchairs 136-163° off the TV in both AI-17 arms). Inputs: AI-16 spec rev 2 open issues 1-2, `AI-16-validation.md`,
`AI-17-validation.md` open issues 1-2.

Evidence: every number below is a $0 re-solve of captured layout inputs (`apps/api/test/live/eval/out/*/layout-inputs`) with a
scratch copy of `packages/scene-engine/src` (`base/` = HEAD 9ea8f1a9, `fix/` = HEAD + the env-gated prototypes of section 3).
Scratch dir `/private/tmp/claude-501/-Users-ulasctmac-projects-keyif-catalog-v2/c64d75fc-c2ba-43ae-a70f-78a4fe4fef33/scratchpad/ai18/`:
`diag.ts` (per-seat pose vs facing target and TV), `metrics.ts` (corpus metrics, two solvers, optional API mirror), `variants.ts`
and `tvwall.ts` (re-target variants), `diffcount.ts` (blast radius), `fx.ts` (scene-engine fixture diff); traces `h4-s4.trace`,
`c15.trace`; logs `m-*.log`.

## 1. Root causes (verified 2026-11-03)

### h4 (`ai17-h4`, owner room, 18/18 placed)

Relations: sofa `{facing: TV, zone: z-bottom}` (no wall), TV `{against: wall 2, centeredOn: wall 2, facing: sofa}`, berjer
`beside` the sofa, coffee table `centeredOn` z-bottom, dining table `centeredOn` z-centre. `z-bottom` (z 2.85-5.7, full width)
overlaps `z-centre` (z 1.9-3.8), i.e. the model put the dining table in the TV's viewing line. The capture re-solves byte-equal:
sofa (6.88, 3.48) rot 90° (east), TV (4.87, 5.47) on the south wall, 135° off axis.

1. **Facing ranks after the residual.** `candidateScore` returns `[hard, violation, intrusion, windowFront, comfort, residual,
   facing, clearance, sample]` (`packages/scene-engine/src/layout/scoring.ts:385-402`); `select` and the group transaction compare
   it lexicographically (`solve.ts` `compareScores`, `transactionScore`). Nothing makes "turned away from the TV" a violation, so
   0.006 m of residual beats 85° of facing. Trace (`h4-s4.trace`, envelope pass): pose 388 (6.88, 3.48) rot 90°, residual 0.379,
   facing 2.36 rad **wins** over pose 411 (6.88, 3.98) rot 0°, residual 0.385, facing 0.93 rad. This is also AI-16 open issue 2
   (a floated seat at the `front` point taking a non-facing rotation; 5/27 e10e and 7/27 e9c0 re-targets were rejected by the API
   guard for exactly this).
2. **The envelope keeps a turned-away pose.** `solve.ts:1846` drops an envelope pose only when it carries a `violation`; a sofa
   facing away has none, so the group transaction (which could reshape the group around a facing pose) never runs. Every pose
   facing the TV near its front point was cut by the envelope (coffee table in front, no room before the TV:
   `SENV` at (4.88, 4.22..4.47) rot 0°/±15°/±27°).
3. **The front-pair point is unreachable.** A free seat facing a placed TV gets `pair {rule: front, offsetM: viewGap + depth/2}`
   (`effective.ts:212-217`): (4.87, 2.83), 2 cm outside `z-bottom` and inside the dining group. The pair residual pulls towards a
   point no admissible pose reaches; position wins over orientation (cause 1).
4. **The facing post-pass cannot repair it.** It skips group anchors and `beside` targets (`solve.ts:1936`, `:1945`); the sofa
   anchors berjer, coffee table, rug and lamp.
5. **The API pair check never looks at it.** `livingPairRetarget` skips a pair unless both have a named wall
   (`livingPair.ts:205`); F9b `aim` (TV follows the seat) needs a seat with a positional field (`effective.ts:269`). AI-16 prompt C
   tells the model to leave the sofa free, so this is now the common case.

### c15 (`ai17-big-c15` chunked, `ai17-ab-unchunked` unchunked)

6. **Armchairs copy their neighbour's rotation.** The two `koltuk` are positioned by the model with `beside` (a side table / the
   other armchair) and have no `facing`. Candidates try the `beside` target's rotation first (`candidates.ts:326-332`
   `relationAngles`), and group defaults skip members that have a positional field (`effective.ts:409`), so nothing keeps them
   turned towards the coffee table: koltuk 144° / 163° off the TV and 105° / 144° off the coffee table (chunked arm).
7. **Unchunked sofa 106° off axis**: cause 1 again (zone `z-centre`, TV against wall 0 in `z-nw`, front point (2.0, 2.95) outside
   the zone).
8. **Chunked sofa 0° but diagonal (rot −130°).** A berjer that also `facing`s the TV gets the same `front` pair point
   (`effective.ts:212-217` applies to every seat facing the TV) and stands at (2.00, 2.84) first; the area near the point is
   `ITEM_OVERLAP` for the sofa (`c15.trace`: 111 quick rejects), the only facing pose left is diagonal. Not fixed here (section 4).

### Corpus (e10e replay corpus, 486 inputs, 62 seat-TV pairs)

Most e10e seats have a wall (`against`), so the corpus shows the issue only at its tail: solver-only 1 pair > 90°, 29 in band
(edge gap 1.4-3.6 m and ≤ 30°); with the API re-target mirror 51 in band, 5 re-targets rejected by the viewing guard.

## 2. Measured prototypes (all $0)

Metrics (`metrics.ts`, arm A = base solver, arm B = prototype; "+A" = the API `livingPairRetarget` mirror of `pipeline.ts:1100-1108`;
"+EXT" = the new wall-less re-target of 3.3; *secAway* = another seat within 3.5 m of the main seat turned > 90° from both the
TV and the coffee table / pair centre; *diagonal* = main seat > 10° off the room axes):

| corpus / arm | pairs | in band | angle p50/p90 | pairs > 90° | secAway | diagonal | placed | entries with fewer placed | essentials lost | A kept/rejected | EXT kept/rejected | solve |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| e10e base, solver only | 62 | 29 | 0.0/10.4 | 1 | 0 | 0 | 3010 | - | - | - | - | 18.7 s |
| e10e F1 only, solver only | 62 | 30 | 0.0/10.1 | 0 | 0 | 1 | 3010 | 0 | 0 | - | - | 16.9 s |
| e10e base +A | 62 | 51 | 0.0/10.2 | 1 | 2 | 0 | 3010 | - | - | 22/5 | - | 20.3 s |
| e10e F1 only +A | 62 | 57 | 0.0/9.1 | 0 | 2 | 2 | 3010 | 0 | 0 | 27/0 | - | 18.9 s |
| **e10e F1+F3 +A +EXT (chosen)** | 62 | **59** | 0.0/9.1 | **0** | **0** | 2 | 3010 | **0** | **0** | **27/0** | 2/0 | 19.3 s |
| e9c0 base +A (informative) | 60 | 52 | 0.0/10.2 | 2 | 2 | 0 | 3018 | - | - | 20/7 | - | 19.9 s |
| **e9c0 chosen** | 60 | **57** | 0.0/4.5 | **0** | 1 | 1 | 3018 | **0** | **0** | 24/3 | 1/0 | 19.0 s |

Blast radius (solver only, F1+F3): 5 of 486 e10e inputs change, 10 items move > 0.5 m, 5 only rotate (`diffcount.ts`).
`packages/scene-engine` layout tests on the prototype: 255/255 pass (`fixtures.test.ts` only fails to find its seed path from the
scratch copy; it is path-bound, not a regression). An earlier F3 variant (armchair gets a real `facing` to the coffee table) failed
`e9d.test.ts` "c15 … 0.8 m walkway" (0.9 → 0.7 m: the armchair rotated 16° into the walkway); the chosen F3 (a turn-away guard
only, 3.2) passes.

Live captures (chosen config, each run solved on its own, +A +EXT as the API would):

| capture | seat | base: off axis / edge gap | chosen: off axis / edge gap | secondary seats away (base → chosen) |
|---|---|---|---|---|
| `ai17-h4` | kanepe | **135°** / 1.14 m | **27°** / 1.27 m (sofa (2.38, 4.22) facing east, TV ahead-left on the south wall) | 0 → 0 |
| `ai15-h4` | koltuk | 0° / in band (A) | 0° / in band | 1 → 0 (berjer was 109° off the TV, 136° off the coffee table) |
| `ai15-h4b` | koltuk | 0° / in band (A) | 0° / in band | 1 → 1 (berjer 110° off the TV, 93° off the pair midpoint; no coffee table near, F3 does not apply) |
| `ai16-h4` | kanepe | 0° / 1.85 m | unchanged | 0 → 0 |
| `ai17-big-c15` | kanepe | 0° (diagonal −130°) / 1.43 m | unchanged (cause 8) | **3 → 1** (koltuk 105° off the coffee table: no admissible pose clears 90° beside its side table) |
| `ai17-ab-unchunked` c15 | kanepe | **106°** / 1.54 m | **0°** / 2.32 m (diagonal −132°) | **2 → 0** |
| `ai16-hs` c01 | kanepe | **110°** / 3.23 m | **0°** / 2.94 m via EXT (seat floats in front of the TV) | 0 → 0 |
| `ai15-hs` | | 1 of 2 in band | 2 of 2 in band (+A kept 2/0, was 1/1) | 0 → 0 |
| `ai17-big-c09`, `-c20` | no TV pair | unchanged | unchanged | - |

Placed and essentials are unchanged in every capture above.

Rejected or deferred prototypes:

| prototype | result | decision |
|---|---|---|
| F1 weight 2 (= a broken model field, ties a zone) | h4 identical to weight 1 | keep weight 1 (3.1) |
| SQ: prefer a seat square to the TV (anti-parallel residual + facing key) | 0 change on h4/c15/c01 (positions are decided by availability, quarter turns already sampled) | rejected |
| S5: only the largest seat facing a TV leads, the others wait for it | c15 sofa 0° → **106°** | rejected |
| E1: a zone-only seat leads and the TV follows it along its wall (F9b `aim` for zone seats + band term) | c15 square (rot 180°, 29°, 1.80 m); h4 unstable (sofa gap 0.40 m / 53°, or facing away on other walls): the transaction stops after 8 admissible poses near the zone centre and never reaches the band-feasible east end of `z-bottom` | defer (AI-19, needs search breadth) |
| EXT "TV moves to another wall" for h4 | wall 1: in band but 17/18 placed (guard rejects); wall 3: 1.08 m; walls 5-7 in band but diagonal | not in scope; h4's real fix is the zone plan (section 4) |
| EXT "seat floats" (chosen) on h4 | 0.45 m gap (dining table in the line) → rejected by `viewingOf` | h4 keeps the F1 result |

## 3. Changes (chosen)

### 3.1 F1 (scene-engine, `scoring.ts` `candidateScore`): turning away from the `facing` target is a violation

For a FLOOR item of kind `seating` (`layoutKinds`) with a `facing` target:

- target placed and of kind `focal` (TV): `facing` angle error > **30°** (the `groupCohesion` / `viewingOf` angle; export one
  constant `VIEWING_ANGLE_RAD` from `effective.ts` next to `VIEWING_BAND` and use it in `livingPair.ts` too);
- TV not placed yet but the seat turns towards its wall (`faceWall`, AI-14 follow-up 1): the same 30° against the face point;
- any other placed target (a seat facing a sofa, a coffee table, …): angle error > **90°** (turned away).

Each adds **1** to `missedDefault` (the code-default weight, below `EXPLICIT_VIOLATION_WEIGHT` 2): it outranks intrusion,
window front, comfort, residual and the facing key, but never moves a seat out of a model zone or off a model wall (spec 3.4 R8).
The existing `facing` key stays as the tie-break. Consequences (no extra code):

- the envelope pass (`solve.ts:1846`) now drops a turned-away pose, so the group transaction searches poses that face the TV;
- the transaction pose vector sums the anchor's violation, so a facing pose that keeps its members wins over one that turns away;
- AI-16 open issue 2 is closed: the floated seat at the `front` point takes the facing rotation (e10e guard rejections 5 → 0).

Not changed: candidate generation (the exact facing angle is already the first relation angle, `candidates.ts:332`; quarter turns
follow), the post-pass (`solve.ts:1929-1958`), `pairGeometry`.

### 3.2 F3 (scene-engine, `effective.ts` `groupDefaults` + `scoring.ts`): an armchair never turns its back to its coffee table

New code-only field `EffectiveRelation.notAwayFrom?: string` (never a model field, documented like `aim`/`faceWall`). In
`groupDefaults`, for a member with role `armchair` when the group has a coffee table and the member's relation has no `facing`:
set `notAwayFrom = coffee` **before** the `hasPositionalField … continue` at `effective.ts:409` (so model-positioned armchairs get
it too; it is not a position and adds no order edge). In `candidateScore`: when the `notAwayFrom` item is placed and the angle
error to it is > 90°, `missedDefault += 1`. Nothing else reads it: no candidate angle, no facing key, no post-pass rotation (the
variant that set a real `facing` rotated an armchair into the walkway, section 2).

Armchairs that already have `facing` (model or `ring` default) are covered by F1's 90° rule.

### 3.3 EXT (scene-engine `livingPair.ts` + API `pipeline.ts`): a wall-less seat that ends up outside the band floats in front of its TV

New pure export `floatingSeatRetarget(input & {relations}, scene, options: {locked})` in `livingPair.ts`, same pairing as
`livingPairRetarget` (every TV with its largest seat; a seat paired by two TVs skipped; locked/scene items never edited):
for a pair where the **seat has no named wall** (`namedWallOf` undefined; it is a request, not locked) and a zone (`zone` or
`centeredOn` a zone), the TV is placed in `scene`, and `viewingOf(input, scene, seat, tv)?.ok === false`: the seat drops its zone
(and a `centeredOn` zone; a `centeredOn` item stays) and gets `facing = tv`, so the solver's `front` pair puts it `viewGap` in front
of the TV. Change record `{tv, seat, option: 'e', tvWall: {from, to: from}, seatWall: undefined, seatZoneDropped: true}`
(`LivingPairChange.seatWall` becomes optional; `option` gains `'e'`).

`pipeline.ts` `solve()` (after the existing A block, `pipeline.ts:1100-1108`): when the kept result (`chosen`) has such a pair and
the same time floor holds (`timeLeftMs() >= max(repairMinMs, solveReserveMs())`), solve the floated input once; keep it only when
every changed pair is `viewingOf` ok and `!keepLayoutSolve(chosen, floated)` (no fewer items, no essential lost). At most one extra
solve per `solve()` call; `retargeted` collects both A and EXT changes; the `TV_RETARGETED` warning names both items (existing
text "TV ile koltuk karşılıklı yerleştirildi." fits). The eval capture keeps the kept input, as today.

Why post-solve (not in `livingPairRetarget`): only the solve knows whether the free seat reached the band; a pre-solve rule from
the zone geometry would fire on h4 (front point 2 cm outside the zone) where floating cannot help (dining table in the line).

### 3.4 Brief first max tokens (API, small)

`pipeline.ts:437` brief `firstMaxTokens` 3072 → **4096**, `retryMaxTokens` 4096 → **6144**, `ai.types.ts` `AI_TOKEN_CAPS.brief`
4096 → **6144** (the cap is the retry value and must stay larger than the first attempt, see its comment). h4 with the 50-item
ceiling wrote 3,318 brief tokens and paid one retry (~14.5 s, ~$0.0017). Worst-case reservation (Haiku 5.5 short rates, 1.5 x
2800 input): first 0.0025 USD (was 0.0020), retry 0.0035 USD (was 0.0025); per-proposal cap 0.03 unaffected. Update the
`pipeline.spec.ts:876` expectation (`[3072, 4096]` → `[4096, 6144]`) and the ai.types comment.

## 4. Not in scope (open after AI-18)

1. **h4 stays outside the band** (27°, 1.27 m edge gap, no longer turned away). The model's zones put the dining table between the
   sofa zone and the TV wall; no solver or re-target variant tried (section 2) gives a square, in-band, 18/18 layout without
   rewriting the plan. Candidates for AI-19: E1 with a wider transaction search (keep searching while every pose carries the band
   violation, like `ZONE_SEARCH_FACTOR`), or a relations-prompt rule "the living zone must not overlap the dining zone in front of
   the TV wall" (one live run to measure).
2. **Diagonal main seats** (c15 −130°/−132°, two corpus pairs 11°): a second seat facing the same TV takes the sofa's `front`
   point (cause 8). S5 (largest first) made c15 worse; needs its own design (secondary seats facing a TV get a `ring`/side slot).
3. One c15 armchair stays 105° off its coffee table (its model `beside` side table leaves no admissible pose under 90°).

## 5. Tests

scene-engine (`livingPair.test.ts`, `solve.test.ts` or a new `ai18.test.ts`; synthetic rooms, no fixtures needed):

1. F1: a free sofa (`zone` only, `facing` TV) and a TV `against` + `centeredOn` a wall whose front point lies in a blocked area
   (a table group in front): the sofa's angle to the TV ≤ 30° (before: the h4 shape gives > 90°). Order-independent (reversed
   requests and relations give the same placement).
2. F1 does not override a model zone: same room, the only facing poses lie outside the sofa's zone → the sofa stays in the zone.
3. F1 `faceWall`: an F9b seat with a named wall still turns to the TV wall (existing AI-14 tests stay green).
4. F1 90° rule: a berjer `facing` a sofa is never placed > 90° off it when a facing pose exists.
5. F3: an armchair `beside` a side table in a seating group with a coffee table: angle to the coffee table ≤ 90°; its position
   stays at the `beside` point (`pointRelationDistance` < 0.1 m); an armchair with a model `facing` is untouched by F3.
6. F3 regression guard: `e9d.test.ts` c15 0.8 m walkway stays green (it failed with a real `facing` default).
7. `floatingSeatRetarget`: (a) a wall-less zoned seat whose solved pair is out of band → change `e`, zone dropped, `facing` = TV;
   (b) viewing ok → no change; (c) seat with a named wall → no change (left to `livingPairRetarget`); (d) locked seat / scene seat
   → no change; (e) seat paired by two TVs → skipped; (f) pure (input not mutated).
8. Existing suites: the AI-16 `livingPair` tests and every layout test unchanged (255 today).

API (`pipeline.spec.ts`):

9. EXT kept: a fake layout port whose plain solve leaves the pair out of band and whose floated solve is in band → floated result
   kept, `TV_RETARGETED` names seat and TV, the capture holds the floated input.
10. EXT rejected: floated solve places fewer items, or is not `viewingOf` ok → plain kept, no warning.
11. EXT skipped below the time floor (no second solve call).
12. Brief tokens: `[4096, 6144]` on an `AI_MAX_TOKENS` retry; `AI_TOKEN_CAPS.brief` 6144.

## 6. Validation

1. Gates: scene-engine and API `tsc` + full tests; web unaffected (no schema change).
2. Replay gate: rebuild `packages/scene-engine` dist, `layout-replay … e10e-ta e10e-tb e10e-v e10e-hs --gate`: exit 0, deterministic
   486/486, essentials lost 0, inputs dropping an item 0. Expected (prototype): byte-identical ≈ 469/486 (5 inputs change),
   items moved > 0.5 m ≈ 10 (+1 today). e9c0 informative.
3. Seat metrics (`metrics.ts`, keep it in the scratch dir or move it next to `layout-replay.ts` as `seat-facing-metrics.ts` if the
   reviewer wants it reusable): e10e chosen arm expected in band **59/62** (base +A 51), pairs > 90° **0**, A re-targets
   rejected by the guard **0** (5), secAway **0** (2), placed 3010, essentials lost 0; e9c0 in band 57/60 (52).
4. $0 h4 re-solves of `ai15-h4`, `ai15-h4b`, `ai16-h4`, `ai17-h4` (+A +EXT): no seat > 30° off its TV, no secondary seat turned
   away; `ai17-h4` sofa ≤ 30° (expected 27°); `ai16-h4` unchanged (0°, 1.85 m). c15 both arms: main seat 0°, secondary away ≤ 1.
5. One live h4 run (`ai18-h4`, Haiku, `keyif_ai_eval`, `eval-shard.sh`, key from `.env` only, `AI_EVAL_REUSE_BRIEF=0` so the brief
   uses the new 4096 first attempt, `AI_EVAL_CAPTURE_LAYOUT=1`), **actual spend ≤ $0.01** (AI-17 h4 was $0.0083 including the
   truncation retry). Check: brief not truncated (1 brief call, no retry), sofa ≤ 30° off the TV, no secondary seat turned away,
   18±3 placed, notes unchanged in kind. If the model plans a different zone layout the numbers move; report as measured.
6. Attach `diag.ts` output for the live capture and a render to `AI-18-validation.md`.

## 7. Decision points (owner)

1. F1 weight: 1 (chosen; a model zone or wall still wins over facing) vs 2 (facing ties a model zone). Measured equal on h4.
2. h4 remains 27° / 1.27 m: accept as AI-18's result, and pick the AI-19 direction (wider search for "TV follows the seat", or a
   prompt rule separating the living and dining zones).

## Rev 2: architect review resolution (2026-11-03) — overrides the sections above

Verdict approve with changes; all 8 required changes adopted: (1) no `process.env` in solver paths, rejected prototypes
removed, F1/F3 constants; (2) export `VIEWING_ANGLE_RAD` from effective.ts, reused by livingPair, F1 and
`COHESION_LIMITS.focalAngleRad`; (3) candidateScore doc + §3.1: facing violation is part of `violation`, widens the
zoneBound 4x search and envelope→transaction runs, can outrank a model `beside` point near it; (4) F1 tests 1b (beside +
facing, stays within one grid step) and a relaxWallPose/faceWall case; (5) floatingSeatRetarget only when the seat has no
positional field left after dropping its zone; same zone dropped from seating-group members whose only positional field
is that zone (`membersZoneDropped`); test 7(g); (6) API keep rule: one solve on `chosen.solverInput` with all eligible
seats floated; keep only when every A and EXT change is viewingOf-ok, `!keepLayoutSolve(chosen, floated)`, every
essential still placed, and groupCohesion satisfied strictly increases; retargeted = A + EXT; tests; (7) metrics mirror
matches 5/6, re-measured numbers reported as measured; (8) AI-19 deferral recorded: owner room h4 stays ~27° / 1.27 m
(no longer turned away); AI-19 compares a wider "TV follows a zone-only seat" search vs a living/dining zone-separation
rule (prompt vs code). F1 weight 1.
Commit order: brief tokens; VIEWING_ANGLE_RAD + F1; F3; floatingSeatRetarget; EXT wiring; seat-facing-metrics eval
script + dist; spec rev 2 + AI-18-validation.md (replay gate, metrics e10e/e9c0, $0 h4/c15 re-solves, one live h4 run
≤ $0.01 with a single brief call, diagonal pairs named).

## Implementation notes (2026-11-03, after the independent code review)

1. F3 adds one candidate angle (`candidates.ts`): right after the `beside` neighbour's rotation, the quarter turn of it closest to
   facing the coffee table (square, never the exact diagonal). Without it the violation key could never pick a 180° pose: the free
   floor tries only [relation angles, 0, 90°] per point before the half turns, which come after the whole floor (synthetic c15
   shape stayed 132° off). Measured: c15 secondary away 3 -> 0 (prototype 1), e9c0 1 -> 0; e9d walkway test green.
2. F1 and F3 are not applied with `relaxWallPose` (the no-loss retry keeps its side-on ranking); F3 is skipped when the coffee
   table is also the armchair's `facing` (ring default; F1's 90° rule covers it). Score and candidate share `f3Target`.
3. Review M1: F1 and F3 on one armchair (F9b `faceWall` + `notAwayFrom`) count `FACING_VIOLATION_WEIGHT` once, so the facing
   defaults never tie with leaving a model zone.
4. EXT keep rule lives in `apps/api/src/ai/propose/seat-retarget.ts` (`retargetSeats`), shared by the pipeline and
   `test/live/eval/seat-facing-metrics.ts`, so the metrics mirror the shipped rule exactly.
5. `floatingSeatRetarget`: a named wall is a positional field, so the "no positional field left" check covers it.

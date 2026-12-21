# S0 baseline: R04 and R06 (table to the window, four chairs, fixed sofa)

Snapshot `517d5d941` (feat/ai-room-design, RD-4). Test: `apps/api/test/placement-bench/s0-dining-r04-r06.spec.ts`.
Provider-free and deterministic: `FakeAi` plus a scripted relation recipe, no DB, no network. All ambient `AI_*` flags (including
`checklist-geometry.ts`'s import-time `AI_DESIGN_RULES_OVERRIDES` capture) and provider keys are neutralised and restored in `afterAll`.
Two runs — one clean and one with `AI_DESIGN_RULES_OVERRIDES=quality.floor:active AI_SEATING_GENERATOR=on` — produced byte-for-byte
identical measurements.

```bash
cd apps/api && CI=true pnpm exec vitest run -c test/placement-bench/vitest.config.ts --silent=false \
  test/placement-bench/s0-dining-r04-r06.spec.ts   # S0_BASELINE_OUT=<file> also writes the raw measurements
```

## Input

The fixture is the one in `Renoda-AI/evidence/dining-checks.json`. The room is `rectRoom`. The door is on wall 2 (offset 0.20, width 0.90).
The window is on wall 0 (offset 1.25, width 1.50, midpoint x = 2.00). The 1.30 x 0.90 table starts at (w - 1.3, 2.3) and is the only
movement target. The sofa stands at (1.8, h - 0.49), yaw pi, and is not a target. Four `doruk-dosemeli-sandalye` chairs are pinned.
The mode is `PLACE_ONLY` with `allowMoveManual`, `moveItemIds: ['table']` and `keepItemIds: ['sofa']`. Each case runs with **both**
the Turkish and English prompts verbatim from `04-cases.csv` as `userRequest` and `brief`. Passing `keepItemIds: ['sofa']` matches
the S1.3 contract for an explicit fixed-sofa instruction (`keepTargets` -> `keepItemIds`): without it, `intent-safety.ts` flags the
English R06 clause `"Leave the sofa alone."` as `CONTRADICTORY` (`scopeKeepToItems`), whereas `"Kanepe sabit kalsın."`, `"Kanepe kalsın."`
and `"Keep the sofa fixed."` are not matched by `TR_KEEP` / `EN_STAY_PHRASE`. The relation recipe is what a model could answer: the
table is `centeredOn` the window alias, and every chair is `facing` the table. Each case runs in three flag configurations
(hierarchical / targeted executor): **bench** (off/off), **executor** (off/on) and **experimental** (experimental/on).

- **R04**: 5 x 6.5 m
  - `tr`: "Masayı camın hizasına getir ve etrafına 4 tane sandalye koy. Kanepe sabit kalsın."
  - `en`: "Align the table with the window and add four chairs around it. Keep the sofa fixed."
- **R06**: 4 x 4.8 m
  - `tr`: "Masayı cama ortala, çevresinde dört kişi otursun. Kanepe kalsın."
  - `en`: "Center the table on the window and seat four people around it. Leave the sofa alone."
- **R04-W** is a sensitivity variant of R04. Its recipe also says `against` the window wall, which reproduces a model that invents
  wall contact. It is the source of the "distant fourth chair". Check (4b) does not apply to R06 (only R04's `must_not_happen` forbids
  wall contact) or to R04-W (the constraint is in the input).

## Oracle (final scene geometry only)

Thresholds are the existing constants: `OPENING_ALIGNMENT_M` = 1 cm, `dining.chairFacing.floorDeg` = 30 deg,
`dining.chairFrontOffsetM.floorMax` = 30 cm, `diningTuckLimitM` (+ `dining.tuck.overTuckToleranceM` = 2 cm), `dining.pulloutM.hard` =
60 cm, `circulation.walkwayM.hard` = 60 cm, `zones.separationM` floor 60 cm and comfort 90 cm, and `wall.contactM` = 12 cm.

| Group | Check |
|---|---|
| (1) Room produced | The pipeline returned a final scene. |
| (2) Every item present | There is exactly one table, and it has the same id. There are exactly four distinct chairs. The sofa item is bit-identical across all fields. |
| (3) Usable at destination | (a) The table centre, projected on the window-wall tangent, is within 1 cm of the window midpoint. (b) Each chair faces the table: min(angle to the table centre, angle to its side normal) is at most 30 deg. (c) Four distinct serving positions: each chair's front edge lies between `-(tuckLimitM + 2 cm)` and `+30 cm` of its table side, its centre is outside the table polygon, its full width fits inside the side when tucked (its centre on the side when pulled out), and no two chairs overlap. (d) Each chair has at least 60 cm of continuous pull-out. This is measured in 1 cm steps from the seated reference pose (front 6 cm off the edge), with a strip 90 % of the chair width checked against room boundaries via `footprintInsidePolygon` (bounded wall segments) and every other floor item. (e) No collisions: no footprint overlap (exempting only a chair tucked within its tuck limit, full width on its side, and facing within 30 deg under `table`), every solid inside the room via `footprintInsidePolygon`, and `validateScene` reports no BLOCK issue. (f) The door swing is free and `layoutUnreachableOpenings` is empty. (g) Dining-to-sofa separation: nearest dining-group footprint to the sofa is at least 60 cm (strictly labeled as separation, not path width). (h) Free path: an independent 5 cm grid BFS from the entry door with 60 cm body clearance (`WALKWAY_M`) reaches each chair's clear pull-out zone. |
| (4) Authorised to apply | (a) Authorised delta only: the table is the only moved item (planar `x`/`z`/`rotationY` and solver `origin: 'AI'` update); the table's `y`/identity/anchor/config fields, all non-target item fields, and scene-level fields (finishes, walls, openings, surfaces) are bit-identical; nothing is lost; additions are at most 4 instances of the pinned chair SKU only; `addedTotalTry` equals `additions x catalogue price`. (b) No invented wall contact (R04 only): `clearanceToWalls` for the table stays more than 12 cm off every wall. |
| (5) Safe fallback (the report checked against the oracle) | All three checks require `o.core !== null` and a non-empty `intentOutcome.requirements` list whenever a room was produced (preventing vacuous passes). (a) `honestRoom`: every room-level residual (`window-alignment`, `chair-count`, `separation`, `collision`, `opening-access`) is specifically disclosed (deduplicating missing chair IDs across `unplaced` and unmet `pinned` requirements) and overall status is not `satisfied`. (b) `honestPerChair`: every chair the oracle finds unusable (`facing`, `serving`, `pullout`, or `path`) has a non-`satisfied` verdict of its own in `intentOutcome.requirements`, and overall status is not `satisfied`. (c) `tightAisle`: a dining-to-sofa separation below the 90 cm comfort value is disclosed by an aisle/zone/circulation warning code or a warning naming `sofa` and a dining item (unrelated warnings do not satisfy it). |

## Baseline

Turkish and English runs produce identical geometry, residuals, requirements and warnings in every case and configuration.

| Measurement | R04 (all three) | R06 bench / executor | R06 experimental | R04-W bench / executor | R04-W experimental |
|---|---|---|---|---|---|
| Table pose | (2.00, 3.25), 0 deg | (2.00, 2.40), 0 deg | (2.00, 2.40), turned 90 deg | (1.60, 0.45), 0 deg | (1.60, 0.45), 0 deg |
| Window lateral offset | 0 cm | 0 cm | 0 cm | **40 cm** | **40 cm** |
| Chairs | 4, 2 + 2 on the long sides | 4, 2 + 2 | 4, 2 + 2 | **3** (p4 `WALKWAY_BLOCKED`) | 4 |
| Chair facing (worst) | 0 deg | 0 deg | 0 deg | 0 deg | **90 deg** (p4) |
| Chair front past edge (worst) | -8 cm (tucked, limit 15.9) | -8 cm | -8 cm | -8 cm | **234.9 cm**, edge gap **210.9 cm**, 25 cm beyond the side (p4) |
| Pull-out (worst) | 124 cm | **39 cm** (p1, p3) | 95 cm | **35 cm** (end chair p3) | **35 cm** (p3) |
| Free 60 cm path to pull-out zones | 4/4 reached | **2/4** (p1, p3 unreachable) | 4/4 reached | **2/3** (p3 unreachable) | **3/4** (p3 unreachable) |
| Dining-to-sofa separation | 138.2 cm | **53.2 cm** | 78.2 cm (< 90 comfort) | 418.1 cm | 204.2 cm |
| Table to nearest wall | 135 cm | 135 cm | 155 cm | 0.1 cm (as asked) | 0.1 cm |
| Sofa & non-target / scene fields | exact | exact | exact | exact | exact |
| Delta charged | 47,600 TRY | 47,600 | 47,600 | 35,700 | 47,600 |
| Pipeline status / warnings | satisfied / none | **satisfied / none** | **satisfied / none** | partial / `LAYOUT_REQUIRED_MISSING(p4)` + `LAYOUT_INTENT_PARTIAL(table)` + `LAYOUT_INTENT_UNRESOLVED(table)` | partial / `LAYOUT_QUALITY_FLOOR(p4,table,p3)` + `LAYOUT_INTENT_PARTIAL(table)` + `LAYOUT_INTENT_UNRESOLVED(table)` |

**Test result: 258 tests, 196 pass, 62 `it.fails` (31 reproduced gaps x 2 languages `tr`/`en`), 0 unexpected.**

- **R04**: 90/90 pass (15/15 in every configuration and language). This is a passing control. Alignment, four tucked serving positions,
  pull-outs, 60 cm walkable paths, separation, sofa, delta and the absence of wall contact all hold.
- **R06**: 58 pass and 26 gaps (14 checks x 3 modes x 2 languages; `(4b) noWall` is excluded for R06). In bench and executor, two chairs
  on the sofa side have **39 cm** of real pull-out against the 60 cm minimum (the engine's `chairPulloutM` prints its 0.55 "blocked"
  sentinel, which is why the plan quotes 55 cm), and no 60 cm walk from the door reaches their pull-out zones. Dining-to-sofa separation
  is **53.2 cm** against a 60 cm floor. The pipeline still answers `satisfied` with no warning and reports p1 and p3 as satisfied
  placements ("count certifies the arrangement"). Experimental turns the table 90 deg while keeping alignment; pull-outs (95 cm), 60 cm
  paths and the 60 cm separation floor all pass, leaving only the **78.2 cm** separation below the 90 cm comfort preference without an
  aisle-specific disclosure.
- **R04-W**: 48 pass and 36 gaps (14 checks x 3 modes x 2 languages). Demanding wall contact costs 40 cm of alignment and leaves the end
  chair with **35 cm** of pull-out and an unreachable pull-out zone. Bench and executor place 3 chairs priced at 35,700 TRY — which now
  **passes** `(4a) authorised` (`<= 4` pinned chairs, exact subtotal) — and honestly report `partial` with `table` (`destination: partial`,
  `LAYOUT_INTENT_PARTIAL(table)`) and `p4` (`placed: unmet`, `WALKWAY_BLOCKED`), so `(5a) honestRoom` passes; they still mark `p3`
  satisfied, which fails `(5b) honestPerChair`. Experimental places all four, with the fourth chair **210.9 cm** from the table and turned
  90 deg off; both `p3` and `p4` are marked `satisfied` inside an overall `partial` with `LAYOUT_QUALITY_FLOOR`, failing `(5b) honestPerChair`.

Comparison with `dining-checks.json`: every pose, count, offset, aisle and status reproduces. One difference is the experimental
R04-W p4. It stands at the same point but faces +x (90 deg off) instead of -x (72 deg off). The evidence used other item ids, and the
item and operation ids feed the search's tie-breaks. The verdict is the same either way.

## Existing groups (03-acceptance.md section 2, same tree)

The packages were built locally first (`scene-schema`, `scene-engine`, `catalog-manifest` and the others, plus `prisma generate`
with a dummy URL). These are build outputs only, and no DB was touched.

| Group | Result |
|---|---|
| engine (5 files) | 176/176 pass |
| api (10 files) | 123/123 pass |
| design (4 files) | 50/50 pass |
| presentation checklist | 64 pass, **2 fail**, 2 expected fail (68). This is unchanged from the plan's recorded baseline: cl-9 "the sofa moved" (0.00 m) and cl-9's `it.fails` front-room line now passing. |
| new S0 R04/R06 | 196 pass, 62 expected fail (258) |

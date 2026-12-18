# S0 baseline: R04 and R06 (table to the window, four chairs, fixed sofa)

Snapshot `517d5d941` (feat/ai-room-design, RD-4). Test: `apps/api/test/placement-bench/s0-dining-r04-r06.spec.ts`.
Provider-free and deterministic: `FakeAi` plus a scripted relation recipe, no DB, no network. Two consecutive runs gave
identical measurements.

```bash
cd apps/api && CI=true pnpm exec vitest run -c test/placement-bench/vitest.config.ts --silent=false \
  test/placement-bench/s0-dining-r04-r06.spec.ts   # S0_BASELINE_OUT=<file> also writes the raw measurements
```

## Input

The fixture is the one in `Renoda-AI/evidence/dining-checks.json`. The room is `rectRoom`. The door is on wall 2 (offset 0.20, width 0.90).
The window is on wall 0 (offset 1.25, width 1.50, midpoint x = 2.00). The 1.30 x 0.90 table starts at (w - 1.3, 2.3) and is the only
movement target. The sofa stands at (1.8, h - 0.49), yaw pi, and is not a target. Four `doruk-dosemeli-sandalye` chairs are pinned.
The mode is `PLACE_ONLY` with `allowMoveManual`, and the Turkish case prompt is passed as `userRequest` and as `brief`. The relation
recipe is what a model could answer: the table is `centeredOn` the window alias, and every chair is `facing` the table. Each case runs
in three flag configurations (hierarchical / targeted executor): **bench** (off/off), **executor** (off/on) and **experimental**
(experimental/on).

- **R04**: 5 x 6.5 m, "Masayı camın hizasına getir ve etrafına 4 tane sandalye koy. Kanepe sabit kalsın."
- **R06**: 4 x 4.8 m, "Masayı cama ortala, çevresinde dört kişi otursun. Kanepe kalsın."
- **R04-W** is a sensitivity variant of R04. Its recipe also says `against` the window wall, which reproduces a model that invents
  wall contact. It is the source of the "distant fourth chair". Check (4b) does not apply to it because the constraint is in the input.

## Oracle (final scene geometry only)

Thresholds are the existing constants: `OPENING_ALIGNMENT_M` = 1 cm, `dining.chairFacing.floorDeg` = 30 deg,
`dining.chairFrontOffsetM.floorMax` = 30 cm, `dining.pulloutM.hard` = 60 cm, `zones.separationM` floor 60 cm and comfort 90 cm,
and `wall.contactM` = 12 cm.

| Group | Check |
|---|---|
| (1) Room produced | The pipeline returned a final scene. |
| (2) Every item present | There is exactly one table, and it has the same id. There are exactly four distinct chairs. The sofa pose is bit-identical. |
| (3) Usable at destination | (a) The table centre, projected on the window-wall tangent, is within 1 cm of the window midpoint. (b) Each chair faces the table: min(angle to the table centre, angle to its side normal) is at most 30 deg. (c) Each chair's front edge is at most 30 cm past its table side and inside the side's length, and no two chairs overlap. (d) Each chair has at least 60 cm of continuous pull-out. This is measured in 1 cm steps from the seated reference pose (front 6 cm off the edge), with a strip 90 % of the chair width against walls and every other floor item. (e) There is no footprint overlap (a tucked chair under its table is exempt), everything is inside the room, and `validateScene` reports no BLOCK issue. (f) The door swing is free and `layoutUnreachableOpenings` is empty. (g) The dining group keeps at least 60 cm from the sofa. |
| (4) Authorised to apply | (a) The table is the only moved item and nothing is lost. The additions are exactly four pinned chairs, and the charged delta equals 4 x the catalogue price (47,600 TRY). (b) No invented wall contact: the table stays more than 12 cm off every wall. |
| (5) Safe fallback (the report checked against the oracle) | (a) A residual is never reported as `satisfied` without any warning. (b) No chair the oracle finds unusable is reported as a satisfied placement. (c) An aisle below the 90 cm comfort value is disclosed. |

## Baseline

| Measurement | R04 (all three) | R06 bench / executor | R06 experimental | R04-W bench / executor | R04-W experimental |
|---|---|---|---|---|---|
| Table pose | (2.00, 3.25), 0 deg | (2.00, 2.40), 0 deg | (2.00, 2.40), turned 90 deg | (1.60, 0.45), 0 deg | (1.60, 0.45), 0 deg |
| Window lateral offset | 0 cm | 0 cm | 0 cm | **40 cm** | **40 cm** |
| Chairs | 4, 2 + 2 on the long sides | 4, 2 + 2 | 4, 2 + 2 | **3** (p4 `WALKWAY_BLOCKED`) | 4 |
| Chair facing (worst) | 0 deg | 0 deg | 0 deg | 0 deg | **90 deg** (p4) |
| Chair front past edge (worst) | -8 cm (tucked) | -8 cm | -8 cm | -8 cm | **234.9 cm**, edge gap **210.9 cm**, 25 cm beyond the side (p4) |
| Pull-out (worst) | 124 cm | **39 cm** (p1, p3) | 95 cm | **35 cm** (end chair p3) | **35 cm** (p3) |
| Dining to sofa | 138.2 cm | **53.2 cm** | 78.2 cm (< 90 comfort) | 418.1 cm | 204.2 cm |
| Table to nearest wall | 135 cm | 135 cm | 155 cm | 0.1 cm (as asked) | 0.1 cm |
| Sofa | exact | exact | exact | exact | exact |
| Delta charged | 47,600 TRY | 47,600 | 47,600 | 35,700 | 47,600 |
| Pipeline status / warnings | satisfied / none | **satisfied / none** | **satisfied / none** | partial / 3 warnings | partial / `LAYOUT_QUALITY_FLOOR` + 2 |

**Test result: 123 tests, 95 pass, 28 `it.fails` (reproduced gaps), 0 unexpected.**

- **R04**: 14/14 pass in every configuration. This is a passing control. Alignment, four tucked serving positions, pull-outs, aisle,
  sofa, delta and the absence of wall contact all hold.
- **R06** has 31 passes and 11 gaps. In bench and executor, two chairs on the sofa side have **39 cm** of real pull-out against the
  60 cm minimum. The engine's `chairPulloutM` prints its 0.55 "blocked" sentinel for this, which is why the plan quotes 55 cm. The aisle
  is **53.2 cm** against a 60 cm floor. The pipeline still answers `satisfied` with no warning and reports p1 and p3 as satisfied
  placements. This is "count certifies the arrangement". Experimental turns the table 90 deg while keeping the alignment, and everything
  passes except the **78.2 cm** aisle, which is under the 90 cm comfort value and is not disclosed.
- **R04-W** has 22 passes and 17 gaps. Demanding wall contact costs 40 cm of alignment and leaves the end chair with **35 cm** of
  pull-out. Bench and executor place 3 chairs and honestly report `partial` with p4 unmet, but still mark the 35 cm chair satisfied.
  Experimental places all four, but the fourth chair is **210.9 cm** from the table and turned away from it. It is counted `satisfied`
  inside an overall `partial` with `LAYOUT_QUALITY_FLOOR`.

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
| new S0 R04/R06 | 95 pass, 28 expected fail (123) |

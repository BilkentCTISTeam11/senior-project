# CV3-04 validation

## Owner approvals
- 2026-11-04: the owner approved ("onaylıyorum") both owner-gated dev steps after 04c: the dev line seed
  (worktop options into `keyif_cv3`) and the perf design re-seed (`01a18dcb-0356-7303-9ee3-e5ab2e32d730`,
  overwrites any phone-saved changes). Run each through the gated scripts, dry run first, and record what they wrote.
  Live seeding is not covered.

## Dev seeds 2026-11-04

Both steps ran on the dev database `keyif_cv3` (localhost:5432) only, through the gated code paths, dry run first.

### a) Line seed (worktop options) — applied
- CLI: `node apps/api/dist/config-lines/seed/cli.js --actor-email admin@keyif.local --expect-database keyif_cv3`.
- Dry run: `preconditions: ok (plans, mutfak-modulu, 3 appliance categories, actor SUPER_ADMIN)`;
  `plan: keyif_cv3 on localhost:5432, line renoda-standart 01a18dcb-0270-75bf-ab2a-ec37490b4227 (ACTIVE, contentVersion 2), 1 writes`:
  `{"op":"line.options","added":["worktop.white-stone","worktop.grey-concrete","worktop.oak","worktop.black-compact","worktop.white-quartz"],"hidden":[]}`.
  No template revision and no activation were needed, so neither `--revise-templates` nor `--activate` was passed.
- Apply (`--apply`): `applied: line kept (01a18dcb-0270-75bf-ab2a-ec37490b4227), 0 templates created, 0 revised, options updated, carcass unchanged, status unchanged`.
- Re-run dry: `contentVersion 3, 0 writes`.

### b) Perf design re-seed — refused by its own check, nothing written
- Design `01a18dcb-0356-7303-9ee3-e5ab2e32d730`: version 7 before and after (30 items, 8 runs, last saved
  2026-11-04T03:26:11Z); the stored scene is byte-identical after the attempt.
- Run through `perfSeedGate` + `seedPerfKitchen` (the code `pnpm seed` calls for this step, without its admin and
  catalogue parts), `CV3_PERF_SEED=1`, the existing perf user (`perf@keyif.local`, reused; the password is not used).
- Output: `perf design check: ok=false, 2 issues (1 BLOCK): STRUCTURE_COLLISION:BLOCK, CORNER_GAP:WARNING` →
  `Error: perf kitchen: the design does not pass the server check` (the seed writes only after a passing check).
- Cause: the perf room's partition was moved on the phone after the last design save (room updated
  2026-11-04T03:27:39Z): it now stands at x 2.586, z 1.797 instead of the seed's x 2.0, z 2.0. The seed keeps an
  existing partition (it finds it by the stored partition run). The BLOCK is the ceiling lamp `perf-lamp` (over the room
  centre) against the moved partition; the stored scene re-checked against the current room has the same BLOCK, so the
  design as stored no longer saves either. The kitchen itself has no BLOCK.
- Not done: moving the partition back (a room edit beyond the approved design re-seed). Decision needed: move the
  partition back to the seed position (x 2.0, z 2.0) with a room PATCH and re-run the re-seed, or keep the owner's
  partition and change the seed's lamp position.

### b, second run) Partition moved back, perf design re-seeded — applied
- Owner decision (2026-11-04): move the partition back to the seed position, then re-run the re-seed.
- Room `01a18dcb-0351-71cc-956b-caf4d86f9463` (dev `keyif_cv3`), through `RoomsService.update` as the perf user, PATCH
  body `{"structures":[{"id":"9f2693a0-cf21-4415-954d-3631a706b476","kind":"WALL","shape":"RECT","x":2,"z":2,"width":1.6,"depth":0.1,"rotationY":0}]}`
  (the room's only structure, id kept).
  - Before: x 2.586463308361621, z 1.7968645668309695, 1.6 × 0.1 m, rotationY 0.
  - After: x 2, z 2, 1.6 × 0.1 m, rotationY 0; the rest of the room document is unchanged (compared without
    `structures`).
- Re-seed (gate + `seedPerfKitchen`, as before): `perf design check: ok=true, 1 issues (0 BLOCK): CORNER_GAP:WARNING`
  (exactly `PERF_EXPECTED_ISSUES`) → `perf design: 01a18dcb-0356-7303-9ee3-e5ab2e32d730 written (30 items, room 01a18dcb-0351-71cc-956b-caf4d86f9463)`.
- Design version 7 → 8, 30 items before and after. What changed:
  - `kitchenRuns`: B3, B0 and B1 got `plinth {0.10, 0.05, anthracite-matt}` and `worktop {oak}`; PB got
    `worktop {white-quartz}` (default plinth); W3, W0, W1 and PW got `cornice {0.06, white-matt}`;
  - the four partition-run members moved with the partition back (perf-p1/p2 base: x 1.916/2.516 → 1.5/2.1,
    z 1.537 → 1.65; perf-p3/p4 wall: z 1.662 → 1.775);
  - every other item (modules, lamp) has the same pose and config as before: no other phone-saved change was lost.

## Owner iPhone check (2026-11-04, hotspot 172.20.10.8, perf design v8)
| Check | Result |
|---|---|
| Continuous worktop, 20 mm front overhang, butt L corner, stops at tall units | pass |
| Recessed plinth, cornice on wall runs, plinth returns at open ends | pass; owner asked whether the cornice also covers the sides (open ends) — open |
| Run parts fade with their wall, partition parts stay opaque | pass |
| Tap on worktop selects the module (incl. dishwasher) | pass |
| CostSheet worktop/plinth/cornice rows | pass |
| Smooth fade re-check | pass |
| Low Power, normal use | pass, no stutter |
| Low Power, fast zoom (optional stress) | p10 ≈ 16, p50 ≈ 24 (same profile as 03; typical-use gate only) |
| Normal mode | pass, no stutter |

Owner noted two-finger pan (pre-existing since the project start, CameraRig `TWO: DOLLY_PAN`) was undiscoverable →
ClickUp z8tj1hv0ue (gesture onboarding / help).

## Live deploy (2026-11-04)
Owner chose one combined deploy, run by the catalog-v2 window (keyif-catalog-v2-a5): main d941b504 (#66 CV3-01a..03,
#67 CV3-04, #68, #69, #70 MOD-1a) is live on api, worker and web.
- Pre-check (read-only, live): 18 non-deleted rooms, largest extent 20.00 m — none over the 1000 m cap.
- Rehearsal on a restored copy first; then 56 migrations, all 6 new ones finished (5 cv3_* + product_slug_redirects).
- Counts equal to the rehearsal: products 4725, categories 130 (+1 reserved `mutfak-modulu` leaf). config_lines 0 rows.
- CUSTOM_FURNITURE_ENABLED and MODULAR_ENABLED unset (off). Rollback floor: d941b504 or later.

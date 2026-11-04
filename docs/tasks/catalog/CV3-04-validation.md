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

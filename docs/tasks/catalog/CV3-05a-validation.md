# CV3-05a — validation notes

## Dev line seed 2026-11-04

Owner decision CV3-00 D13: the "Boy dolgu" tall filler template and the end panel in the front finish, on the dev
database only. Commits `343503be` (D13 line data) and `13b61494` (05a1a follow-ups).

**How it ran**
- Database: `keyif_cv3` on localhost:5432 only. The CLI's `--expect-database` guard checked the target.
- Order: dry run first.
- Build: `pnpm --filter @keyif/api build`, then
  `node apps/api/dist/config-lines/seed/cli.js --actor-email admin@keyif.local --expect-database keyif_cv3 --revise-templates`.
- Nothing was run against live or any other database.

**Dry run**

```
config-line seed: database=keyif_cv3 server=localhost:5432 mode=dry-run line=renoda-standart v1 revise-templates
preconditions: ok (plans, mutfak-modulu, 3 appliance categories, actor SUPER_ADMIN)
plan: keyif_cv3 on localhost:5432, line renoda-standart 01a18dcb-0270-75bf-ab2a-ec37490b4227 (ACTIVE, contentVersion 3), 2 writes
  {"op":"template.revise","seedKey":"yan-panel","productId":"01a18dcb-0318-733d-96cb-71fdc4df014c","baseRev":1,"changes":["payload"]}
  {"op":"template.create","seedKey":"boy-dolgu","moduleType":"FILLER","size":[0.05,2.17,0.6]}
dry run: 2 writes planned, nothing written (pass --apply)
```

**Apply (`--apply --revise-templates`)**

```
config-line seed: database=keyif_cv3 server=localhost:5432 mode=apply line=renoda-standart v1 revise-templates
preconditions: ok (plans, mutfak-modulu, 3 appliance categories, actor SUPER_ADMIN)
plan: keyif_cv3 on localhost:5432, line renoda-standart 01a18dcb-0270-75bf-ab2a-ec37490b4227 (ACTIVE, contentVersion 3), 2 writes
  {"op":"template.revise","seedKey":"yan-panel","productId":"01a18dcb-0318-733d-96cb-71fdc4df014c","baseRev":1,"changes":["payload"]}
  {"op":"template.create","seedKey":"boy-dolgu","moduleType":"FILLER","size":[0.05,2.17,0.6]}
applied: line kept (01a18dcb-0270-75bf-ab2a-ec37490b4227), 1 templates created, 1 revised, options unchanged, carcass unchanged, status unchanged
```

**Dry re-run:** `contentVersion 3, 0 writes` (converged).

**Result on `keyif_cv3`**
- `boy-dolgu` exists at revision 1.
- `yan-panel` is at **revision 2** (front and carcass finishes). Its revision 1 (carcass only) stays, so stored
  members pinned to it keep the carcass look.
- A freshly seeded database gets the front finish as revision 1 instead: CV3-05a "As implemented", R-mn2.
- The live seed is still not covered: it needs the owner's go and a manual backup (CV3-02c runbook).

# CV3-03b — independent API and security review

Scope: the server attack surface of `git diff 325f7983~1..7ed7d991` (CV3-03a run engine 325f7983 + 8877dca0, CV3-03b
server normalisation, share and perf seed 7ed7d991), reviewed against [CV3-03-run-engine.md](CV3-03-run-engine.md)
rev 2.1 §7. Reviewer: Application Security Engineer sub-agent, 2026-11-03. Read-only apart from this file. No e2e, no
servers, no databases. Evidence: the unit suites (`scene-engine` `src/runs`: 89/89; `apps/api`
`designs-capabilities.spec.ts`: 31/31) and throwaway engine probes under the session scratchpad (`sec03/probe*.test.ts`,
outside the repo) that call the real `validateScene`, `applyRunPoses` and `runGeometryBaselineOf`.

## Verdict: APPROVE WITH CHANGES

Nothing in the diff lets one account read or write another account's data. The flag rule, the capability guard and
the placement quota still hold, `runOffset` included. The re-parse before write holds. The share fallback cannot fail
the share. Numeric input is bounded: NaN and Infinity are refused, and nothing is negative or above `RUN_MAX_M`. No
probe found a loop that does not terminate.

One MAJOR should be fixed on this branch before `CUSTOM_FURNITURE_ENABLED` is on anywhere. The new structural pass
emits one issue per overlapping member pair. A 100 kB body then produces about 80,000 issues, and `POST /check` returns
all of them, about 20 MB. The response-size problem itself already existed before 03 (`ITEM_OVERLAP`). The MINORs are
hardening and decisions to record.

## Findings

### 1. MAJOR: quadratic run issues, and the run-item limit is checked only after the engine has run (CPU and response amplification)

- `packages/scene-engine/src/runs/structural.ts:91-101` compares every pair of members in a run and pushes one
  `RUN_MODULE_OVERLAP` per overlapping pair. `packages/scene-engine/src/runs/issues.ts:101-115` does the same for
  `RUN_STACK_CONFLICT` (wall-run member × tall base-run member on one wall). `structural.ts:74` also rebuilds the
  member array on every push (`[...(placed.get(runId) ?? []), …]`), which is O(m²) copying.
- `RUN_ITEM_LIMIT` (60, `customFurniture.ts:14,174`) is only a `validateScene` issue. Before it, the only bound is
  `MAX_SCENE_ITEMS` = 400 (`designs.service.ts:67`). So `normalise`, both baseline passes and the structural pass all
  run on up to 400 members of a single run.
- Probe: 400 configured members of one BASE run, all at `runOffset` 0. The body is 101 kB, under the 192 kB limit and
  the 64 depth limit. `validateScene` took about 140 ms and returned **80,201 issues** (79,800 `RUN_MODULE_OVERLAP`).
  Serialised, that is **19.9 MB**. 200 WALL + 200 TALL members on one wall gave 80,201 issues and 14.3 MB
  (`RUN_STACK_CONFLICT`).
- Exploit: any signed-in customer who owns a design, with the flag on and real template products, sends that body to
  `POST /designs/:id/check`. `check` returns `validation` without truncation (`designs.service.ts:387`); only `save`
  truncates, through `blockedDetails`. The default throttle is 300 requests per minute per IP. At that rate one client
  forces roughly 40-60 s of event-loop time per minute (validation plus `JSON.stringify` of 20 MB) and about 6 GB per
  minute of egress. A few clients stall the single API process. `save` costs the same CPU but returns only 10 issues.
- Not introduced here: 400 stacked floor items already give 79,800 `ITEM_OVERLAP` warnings (172 ms, 14.6 MB) on main.
  03 adds two more quadratic sources, and theirs are BLOCKs.
- Fix (this branch, the run part):
  1. Reject an over-limit run before any engine work, in `save` and `check` next to `assertItemCount`. Use 422
     `RUN_ITEM_LIMIT` when the run-item count is above `max(RUN_ITEM_LIMIT, storedCount)`, so the C1 count downgrade is
     unchanged. That alone caps both pair loops at 60 members (≤ 1,770 / ≤ 900 pairs).
  2. Emit `RUN_MODULE_OVERLAP` with a sweep over the `t0`-sorted members. Compare each member only with the earlier
     member that has the largest `t1`, which gives at most m−1 issues. Keys stay deterministic, so the baseline still
     matches. Build `placed` with `push`, not a spread.
  3. Add a unit test: 400 members at offset 0 give a 422 before `normalise`, and the issue count is linear.
- Fix (ClickUp, pre-existing): truncate `check` the way `save` is truncated (`blockedDetails`, or a separate cap such as
  200 issues with `issueCount` and `truncated`), and deduplicate `ITEM_OVERLAP` per item. Also cap
  `ValidationResult.issues` in `GET /designs/:id`. A user can store a scene that has only warnings, so every GET of it
  returns about 15 MB.

### 2. MINOR: the perf-seed DB gate can be bypassed with `?host=` / `?port=` in `DATABASE_URL`

- `apps/api/prisma/dev/perf-kitchen.ts:313-318` checks `new URL(databaseUrl).hostname`, `.port` and `.pathname`.
  `PrismaPg` hands the same string to `pg-connection-string` 2.14.0. When the query string has `host` and `port`, those
  win over the authority (`index.js:40-63`).
- So `postgresql://u:p@localhost:5432/keyif_cv3x?host=live-db.internal&port=5432` passes the gate and connects to
  `live-db.internal`. The database name still comes from the path (`index.js:67`), so the target would also need a
  `keyif_cv3*` database. The live database is `keyif`, so today this needs a deliberate misconfiguration plus a
  matching name. The step needs `CV3_PERF_SEED=1` and `PERF_PASSWORD`, and the seed runs only through `tsx` (no deploy
  hook). The answer to "can it ever run against a non-dev DB" is: not by accident, but the gate's guarantee is weaker
  than its comment claims.
- The gate is unchanged in this diff. 7ed7d991 only adds the runs and the normalised write.
- Fix: refuse any URL whose `searchParams` contain `host`, `hostaddr`, `port`, `db` or `database`. Better, parse with
  `pg-connection-string` itself and check the resolved `host`, `port` and `database`. Add a unit case for `?host=`.

### 3. MINOR: the share path catches every error silently and loads the catalogue twice per anonymous hit

- `designs.service.ts:439-446` (`normalisedForShare`) swallows every exception with `catch {}`. That includes
  programming errors such as a TypeError in the engine, which would then never show up in logs. Swallowing is right
  for the spec (the share must not fail), but it should be observable.
- `sharing.service.ts:119,131`: an anonymous `GET /public/shares/:token` (60/min/IP) now runs:
  1. a full `catalogFor` (products with assets, templates and revisions) in `normalisedForShare`;
  2. a second `catalogFor` with the published filter inside `evaluate`;
  3. inside `evaluate`, `runGeometryBaselineOf` and `customFurnitureBaselineOf` on the scene passed as `stored`, plus a
     full `validateScene`, whose result is thrown away (only `cost` is used).

  Stored scenes are bounded (≤ 8 runs, ≤ 60 run items, ≤ 400 items), so this is cost, not a DoS.
- Fix: log at `warn` with the design id and error class, without the scene, before falling back. Optionally reuse the
  first catalogue for the cost (`catalogue` argument with the published filter applied in memory), and skip validation
  on the share path (a cost-only helper).

### 4. MINOR (record in spec): share-derived WALL heights use hidden members

- With `normalisedForShare` (`sharing.service.ts:119`), the derived `y` of a published WALL-run member depends on the
  tallest **known** member of the run, unpublished or taken-down members included (`layout.ts` O1 top alignment). The
  share then removes the hidden members (`filterSceneItems`). A viewer can infer the height of a hidden module from
  where the visible wall units sit.
- The spec intends this (m7: "the share shows exactly what the owner sees"), and the leak is one dimension of a
  catalogue product. The design owner shares their own scene, so no other user's data is involved. Record it as
  accepted in §7. No code change.

### 5. INFO: `runOffset` moves are allowed with the flag off

- `customFieldsOf` (`customFurniture.ts:341`) leaves out `runOffset` by design (m13). With
  `CUSTOM_FURNITURE_ENABLED=false`, a user who already has stored runs can still move modules along their run, and the
  server re-derives the poses. Adding `runOffset` to a non-CV3 item is caught: `hasCustomFields` now includes
  `runOffset`, so the item is a change and gets 422 `FEATURE_DISABLED`. The capability guard requires
  `custom-furniture-v1` for it (409), and `RUN_OFFSET_ORPHAN` is a BLOCK as well.
- Changing `inset`, `corners` or `fixedEnd` changes `stable(run)` and is flag-gated.
- The flag-off behaviour matches the 01a rule ("unchanged stored content stays saveable"). Record it in §7 so nobody
  later reads the flag as "kitchens are frozen".

### 6. INFO: the old 01a run shape is now a hard 500

- `KitchenRunSchema` is `.strict()` and no longer has `start`, `end` or `corner`. A stored scene with a 01a-shaped run
  fails `SceneDocumentSchema.parse(design.scene)`. That breaks GET, save, check and the public share with a 500.
- The spec says the 01a shape was never on `main`, and `origin/main` has no `KitchenRun`, so the live system is not
  affected. Local and e2e databases seeded before 325f7983 need a reseed. Confirm that before any deploy, and note the
  rollback floor (the capability carry-over says the same).

## Checked and found sound

- **Termination and algorithmic cost of the engine.**
  - Guest carry (`layout.ts:213-245`): a `done` set and a growth loop; an item is processed at most once.
  - Host/guest cycles: run members are never guests (`hostOf` returns undefined for `runId`), so a cycle is never
    entered. Probe: `a↔b` cycle plus a duplicate-id self-host terminated in 0.07 ms.
  - Reversed 400-deep SURFACE chain: 3.8 ms.
  - `rootWall` is depth-capped at 8. `runScopeOf` (`validation.ts:612`) is O(n²) at worst, which is 160k steps at
    400 items.
  - `sweepClear` is a fixed number of separating-axis projections on 4-point boxes, with no iteration.
  - Corner resolution covers ≤ 8 runs, and implicit corners are per vertex × runs on two walls.
  - `RUN_OPENING_CONFLICT` and `WALL_UNIT_OVER_WINDOW` are members × openings on one wall, and room openings cannot
    overlap on a wall (`rooms.service.ts:609`), so they are linear in practice.
  - `normalise` on 400 members: 1.5 ms. Geometric baseline: 44 ms.
- **Numeric abuse.**
  - `runOffset` and `inset` are `min(0).max(30)`, so NaN is refused, and `1e999` (Infinity in `JSON.parse`) is refused
    by `max`.
  - Widths, heights and depths use the bounded config schema.
  - Positions are `.finite()`. Derived poses go through the I9 `finitePose` guard, and carried guests through
    `Number.isFinite(...)`.
  - `inset + runOffset` past the wall end is `RUN_OVERFLOW`, not a crash.
  - An unbounded sweep gives `overlap: 'unbounded'`, never `Infinity`, which would serialise to `null`.
- **Schema strictness.**
  - `KitchenRun` and `corners` are `.strict()`. A probe with an extra key on a run was refused.
  - `PlacedItem` strips unknown keys.
  - `__proto__` or `constructor` as a run id or wall id parse, but are only used as `Map` keys, `Set` members and
    strings, never as object property writes. No prototype pollution path.
- **Authorization.**
  - `save` and `check` go through `owned(userId, id)`.
  - The room is `design.roomId`, loaded on the server.
  - Runs can refer only to walls and structures of that room and to runs in the same scene.
  - `catalogFor` visibility and `assertConfiguredItems` are unchanged and run before `normalise`.
  - The share filters after normalising, and runs whose members are all hidden are dropped together with their
    `corners` entries (`sceneFilter.ts`).
- **Flag, capability and quota.**
  - `requiredSceneCapabilities` includes `runOffset`.
  - A run with no members counts as one placement.
  - Members are free only if they have `runId`, `config` and an existing run. A non-template product in a run is
    `RUN_MODULE_NOT_TEMPLATE` (BLOCK).
  - Slot guests in a run get `SLOT_GUEST_IN_RUN`.
  - Quota and validation run on the normalised scene, and normalising never changes the counts.
- **Re-parse before write** (`designs.service.ts:421-432`, 241, 385). The write stores exactly the re-parsed
  normalised scene, and `evaluate` validates the same object. The poison spec test covers 400 `SCENE_INVALID` on both
  routes with no write. The checks that ran on the submitted scene (capabilities, flag, item count, config) do not
  depend on poses, so normalising cannot invalidate them.
- **Error responses.** The `SCENE_INVALID` details are at most 10 Zod issues of the derived scene: path and type, no
  stack. `PLACEMENT_BLOCKED` details hold only the caller's own run, item and opening ids. An engine exception would
  go through the global filter as a generic 500.
- **Share fallback.** It returns the stored, already parsed scene. Room parse and normalise errors are contained, and
  only a DB error in `catalogFor` can still 500, the same as before.

## Required before the flag goes on

1. Finding 1, this-branch part: an early `RUN_ITEM_LIMIT` 422 and linear `RUN_MODULE_OVERLAP` emission, with tests.

## Recommended

2. Finding 2: harden the perf-seed gate against query-string `host` and `port`.
3. Finding 3: log the share fallback, and drop the double catalogue load and the unused validation on the share path.
4. Findings 4-6: record them in CV3-03 §7.
5. ClickUp (pre-existing, outside the branch): cap the issue lists in `check` and `GET`, and the quadratic
   `ITEM_OVERLAP`.

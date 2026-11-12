# P3-0 — Home model: verification

Date 2026-10-29. Branch `feature/p3-0-home-model`, worktree `renoda-roomplan`. Spec: [P3-0-home-model.md](P3-0-home-model.md).
Nothing has been committed or pushed; every change is in the working tree.

> **2026-11-10 (merge of `origin/main`):** the branch migrations were renamed so they sort after main's latest
> (`20261109120000_opening_slide_mode`): `20261031090000_homes` -> `20261110090000_homes`,
> `20261031100000_home_capture` -> `20261110090100_home_capture`,
> `20261109120000_home_space_placed` -> `20261110090200_home_space_placed`. The SQL is unchanged. Names below are
> historical; a database that applied the old names needs its `_prisma_migrations.migration_name` updated.

*Update 2026-11-10: committed in `90d8d1b7` on `feature/p3-0-home-model` (2026-10-29). The branch was pushed to origin as a backup on 2026-11-10; there is no PR yet.*

## Files changed

**Database**
- `apps/api/prisma/schema.prisma`: adds `Home`, `HomeLevel`, `HomeSpace`, `HomeConnection`, the enums `SpaceKind` and
  `ConnectionKind`, `Design.homeId` (nullable, Cascade, indexed), and the back-relations `User.homes` and `Room.space`.
- `apps/api/prisma/migrations/20261031090000_homes/migration.sql` (new). It contains:
  - the DDL;
  - the two hand-written partial unique backstop indexes;
  - the insert-only backfill, where ids reuse `rooms.id`;
  - the `designs.home_id` update;
  - the `DO $$ … RAISE EXCEPTION` assertion.

**API**
- `apps/api/src/homes/` (new):
  - `homes.module.ts`, `homes.controller.ts`, `homes.service.ts`;
  - `homes.rules.ts` and `homes.rules.spec.ts`;
  - `dto/home.dto.ts`, `dto/home.response.ts`.
- `apps/api/src/rooms/rooms.service.ts`:
  - `create()` writes the room and its one-room home in one transaction, and opens its own transaction when it is not
    given one;
  - `copyDocument` creates a home;
  - `buildDocument` also returns `originShift`;
  - `update` takes the home lock first, then writes the room, then runs B4 and B5;
  - `remove` takes the home lock first, then soft-deletes, hard-deletes the room's connections and soft-deletes the home
    when no live space is left;
  - `GET /rooms` and `GET /rooms/:id` run the `ensureHome` sweep;
  - room views gain `homeId` and `spaceId`.
- `apps/api/src/rooms/designs.service.ts`: `create` and `duplicate` set `homeId` through `ensureHome`, in a transaction
  that reads the space `FOR SHARE`. Design views gain `homeId`.
- `apps/api/src/rooms/dto/room.response.ts`: `RoomResponse` gains `homeId` and `spaceId`; `DesignResponse` gains `homeId`.
- `apps/api/src/rooms/rooms.module.ts` imports `HomesModule`.
- `apps/api/src/sharing/sharing.service.ts`: a copy-invite design takes `homeId` from the new room.
- `DesignsService` gained a constructor argument, so these places that build it by hand pass `{} as HomesService`
  (none of them creates designs):
  - `apps/api/prisma/scripts/recessPreflight.ts`;
  - `src/catalog/recess-gate.spec.ts`;
  - `src/rooms/designs-placement.spec.ts`;
  - `src/rooms/designs-surface.spec.ts`;
  - `src/rooms/object-scene-boundaries.spec.ts`.
- `src/rooms/rooms.service.spec.ts`: provides a mocked `HomesService` and adds one test. It checks that the lock comes
  before the room write and that the hook gets the origin shift.

**Shared types**
- `packages/scene-schema/src/home.ts` and `home.test.ts` (new), exported from `index.ts`. They contain:
  - `SpaceKindSchema`, `ConnectionKindSchema`, `HomeSpaceTransformSchema`, `ConnectionParamsSchema` (empty and
    strict) and `HomeSummarySchema`;
  - the helpers `rotateY`, `spaceToHome`, `homeToSpace` and `compensateOriginShift`;
  - the limit constants.

  `RoomDocument`, `SceneDocument` and `SCHEMA_VERSION` are unchanged.

**Clients**
- `packages/api-client/openapi.json` and `src/schema.d.ts` were regenerated.
- A semantic diff against HEAD shows only additions:
  - 8 new `/api/v1/homes…` paths;
  - 14 new schemas;
  - `homeId` on `DesignResponse` and `DesignSaveResponse`, and `homeId` and `spaceId` on `RoomResponse`;
  - no existing path changed or was removed.
- `apps/mobile/src/__tests__/roomsModel.test.ts` and `apps/mobile/src/test-utils/roomCheckFixtures.ts`: test fixtures
  only. The regenerated `Room` type requires `homeId` and `spaceId`, so the fixtures now set them to `null`. There is no
  UI change in web or mobile.

**Tests**
- `apps/api/test/homes.e2e.ts` (new, 11 tests).
- `apps/api/test/rooms.e2e.ts`: one new P3-0 test.
- `apps/api/test/sharing.e2e.ts`: the copy-invite test now asserts that the copy gets its own home and that
  `design.homeId == room.homeId`.
- `apps/api/test/run-migration-chain.cjs`: new scenarios S7 (homes backfill) and S7b (the assertion is fail-closed).

**Local only (git-ignored)**
- `apps/api/.env` points at `keyif_roomplan`, Redis DB 9 and bucket `keyif-roomplan`.

Not mine: the modified and untracked files under `apps/mobile/modules/capabilities/ios`, `apps/mobile/src/app`,
`apps/mobile/src/capture`, `apps/mobile/src/i18n`, `docs/tasks/mobile/ROOMPLAN-HANDOFF-2026-10-29.md` and the Q-A note
in the spec. They come from a parallel P3-1 session in the same worktree.

## Environment actions
- `pnpm install --frozen-lockfile` at the repo root completed.
- `prisma migrate deploy` applied all 46 migrations to `keyif_roomplan_e2e` and to `keyif_roomplan`. Both databases were
  empty before.
- The bucket `keyif-roomplan` was created in the local MinIO with the repo's own `ensureBucket` helper (bucket and
  public-read policy only).
- I read `prisma/seed.ts` and `seed/catalog.ts` before running the seed. The seed writes plans, the admin, the catalogue
  and the templates to `DATABASE_URL`, and uploads to `S3_BUCKET`.
- I ran `pnpm --filter @keyif/api seed` on `keyif_roomplan` (85 S3 objects uploaded) and on `keyif_roomplan_e2e`
  (0 uploaded), with `S3_BUCKET=keyif-roomplan` and `REDIS_URL=redis://localhost:6379/9`.
- For the full e2e run, a temporary worker ran against `keyif_roomplan_e2e` and Redis DB 9, following
  docs/ops/mobile.md. Its log is in the scratchpad. I stopped it after the run and checked that its process tree had
  exited.
- No server bound ports 3200 or 5373, and no other process was touched.
- The migration chain created scratch `chain_<hex>` databases and dropped all of them; `pg_database` lists none
  afterwards.

## Commands and results (real output)

| Command | Result |
|---|---|
| `pnpm --filter @keyif/scene-schema test` | 10 files, **149 passed** |
| `pnpm --filter @keyif/scene-schema typecheck` / `build` | pass |
| `pnpm --filter @keyif/api typecheck` | pass (0 errors) |
| `pnpm --filter @keyif/api test` (unit) | 52 files, **599 passed** |
| `pnpm --filter @keyif/api test:e2e` (`keyif_roomplan_e2e`, Redis 9, temporary worker) | 50 files, **507 passed, 1 skipped**, exit 0 |
| `vitest … test/homes.e2e.ts test/sharing.e2e.ts test/rooms.e2e.ts` (targeted, before the full run) | 3 files, 33 passed |
| `node test/run-migration-chain.cjs` (base `origin/main` 5db35a3) | S1, S2, S3 (35 cases), S4 drift, S5, S6, **S7, S7b** PASS; S2b SKIP (retired, pre-existing) |
| `pnpm --filter @keyif/web typecheck` | pass |
| `pnpm --filter @keyif/mobile typecheck` | pass (it failed on the two fixtures until `homeId`/`spaceId` were added) |
| `npx jest` for `roomsModel`, `roomCheckText`, `roomCheckPolling` and `roomCheckCard` (mobile) | 4 suites, 37 passed |
| `pnpm --filter @keyif/api-client typecheck` / `build` | pass |
| `npx eslint <every touched TS/CJS file>` | clean |
| `pnpm --filter @keyif/api openapi:export && pnpm --filter @keyif/api-client generate` | OK; output is additive (see above) |
| `pnpm --filter @keyif/api-client check` | **fails as expected**: its `git diff --exit-code` flags the regenerated, uncommitted `openapi.json` / `schema.d.ts`. Rerunning generate gives the same diff stat (+1632/−111 lines; the −111 lines are line-diff noise from alphabetical insertion, and the semantic diff shows no removals). |

The one skipped e2e test is `capture-categories.e2e.ts`, "skips missing/depth-2 parents…". It skips itself on any
database other than `keyif_mobile_e2e`, and it was already doing so before this change.

## Backfill counts on `keyif_roomplan`
The database was empty before the migration. The seed adds templates only.

| Count | Value |
|---|---|
| rooms in scope (`is_template = false AND user_id IS NOT NULL`) | 0 |
| template rooms | 6 |
| orphan rooms (`user_id IS NULL AND NOT is_template`) | 0 |
| homes / levels / spaces / connections | 0 / 0 / 0 / 0 |
| designs / designs with `home_id IS NULL` | 0 / 0 |
| `20261031090000_homes` applied | yes |

The backfill logic itself is proven by chain S7 on a scratch database:
- **Fixtures:** 3 owned rooms (one of them deleted), 1 template, 1 orphan, and 4 designs (one on the orphan).
- **Homes:** exactly 3 homes, levels and spaces, with ids equal to `rooms.id`.
- **Copied fields:** timestamps and `deleted_at` are copied from the room.
- **Defaults:** each level is "Zemin kat" with sort order 0 and elevation 0; each space is ROOM with the identity
  transform.
- **Designs:** `home_id` is set on the 3 designs of owned rooms and stays NULL on the orphan's design.
- **Cascade:** a user hard delete cascades through homes, levels and spaces, so the NoAction level FK does not block it.

S7b covers the assertion: a design on an owned template room makes `RAISE EXCEPTION 'homes backfill: 1 design(s)…'`
abort the migration, and `homes` does not exist afterwards. S2 passes with the `chain-base.sql` orphan room.

## Spec coverage (§9)
- **Creation:**
  - rect, polygon, template and capture each make a one-room home ("Zemin kat", identity transform);
  - `design.homeId == room.homeId` for create, duplicate and list;
  - copy-invite creates the copy's own home (`sharing.e2e.ts`);
  - templates answer with `homeId` and `spaceId` set to null.
- **Isolation:** 404 `NOT_FOUND` for:
  - foreign home ids in every path;
  - foreign level, space and connection ids under the caller's own home;
  - foreign `levelId`, `roomId` and `spaceAId`/`spaceBId` in bodies;
  - unknown ids.
- **Move:**
  - success, with the transform stored;
  - the source home must hold a single space (409 `SOURCE_HOME_NOT_SINGLE`);
  - the entrance connection is deleted;
  - the source home is soft-deleted and its empty level removed;
  - design and room `homeId` follow;
  - a room already in the target gets 409.
- **Connections:**
  - unknown opening gets 422 `OPENING_UNKNOWN`, including another room's opening;
  - both `openings[]` and `structureOpenings[]` work;
  - an opening already used on either side gets 409 `OPENING_IN_USE`;
  - the backstop index refuses a raw duplicate;
  - shape rules return 400 `CONNECTION_INVALID`;
  - the limit is 600;
  - a stale `baseUpdatedAt` gets `HOME_CHANGED`, and the current one passes;
  - a deleted connection answers 404 to a second delete.
- **Limits:**
  - 20 levels, 600 connections and 200 live spaces, each answering 422 `HOME_LIMIT`;
  - a deleted room's space is not counted.
- **B4:**
  - setup: a room placed at (6, 2), rotation 0.7, elevation 0.3, edited with a negative X move and a 0.5 m Z move;
  - every corner keeps its home-frame position;
  - the other room does not move;
  - the home's `updatedAt` is bumped.
- **B5:** removing an opening sets that side to NULL and marks the connection stale. The other side and the other
  connections stay unchanged.
- **Room delete:**
  - with two spaces, the room's connections are removed, the space row stays and the home survives;
  - with the last space, the home is soft-deleted, answers 404 and drops out of the list.
- **Cascade:** a user hard delete removes the homes, levels, spaces and connections (in e2e and in chain S7).
- **Sweep:** a room inserted through Prisma with no home, plus its design, gets a home on `GET /rooms`. The sweep is
  idempotent.
- **Unit tests:**
  - transform round-trip;
  - `compensateOriginShift` at four rotations;
  - schema bounds;
  - the rules (`connectionShapeError`, `prunedOpenings`, `reorderLevels`);
  - lock ordering and the origin shift in `RoomsService.update`.

## Deviations and clarifications (with reasons)
1. **B4 old origin.** `compensateOriginShift(space, [0, 0], originShift)` uses the stored frame's origin (0, 0) as
   `(oMinX, oMinZ)`. Every polygon written by `buildDocument` is anchored at (0, 0), so this equals the spec's
   `nMin − oMin`. It also stays correct for a legacy row whose stored polygon is not anchored, because the client sends
   coordinates in the stored frame. Taking the minimum of the stored polygon as `oMin` would leave such a room off by
   that minimum.
2. **Level delete adds two rules:**
   - the only level cannot be deleted (409 `LAST_LEVEL`);
   - spaces of deleted rooms on the level being deleted move to the lowest remaining level, because the NoAction FK
     would otherwise block the delete. These spaces are already excluded from emptiness.
   - Sort orders stay contiguous afterwards.
3. **`baseUpdatedAt`** is also accepted, optionally, on `PATCH levels/:id`, `PATCH spaces/:id` and `POST connections`.
   §9 needs it for the connections `HOME_CHANGED` test. It is additive.
4. **Error codes the spec does not name:**
   - `ALREADY_IN_HOME` (409, move into the room's own home);
   - `CONNECTION_INVALID` (400, shape rules);
   - `OPENING_UNKNOWN` (422);
   - `OPENING_IN_USE` (409);
   - `LAST_LEVEL` (409);
   - `ROOM_CHANGED` (409) when a move races a room write.
5. **Room-side hooks use the §5.1 lock statement itself.** It bumps the home's `updatedAt` on every geometry, opening
   or delete write of a room that has a space, not only when B4 moves the space. That is why `GET /homes/:id` shows
   current room geometry. A client holding an old `baseUpdatedAt` then gets `HOME_CHANGED`.
6. **Lock order is home → room/designs everywhere:**
   - room `update` and `remove` take the home lock as the first statement of their transaction;
   - `ensureHome` locks the room row and creates a new home, so it never waits on an existing home lock;
   - a move runs its `ensureHome` in a separate transaction before it locks the two homes `FOR UPDATE` in id order;
   - a move updates the space before the designs, and design create reads the space `FOR SHARE`, so a concurrent
     design create cannot keep a stale `homeId`.
7. **New homes after the migration** (create, copy, sweep) get their own uuid7 ids. Only the backfill reuses `rooms.id`.
8. **`GET /homes` also runs the sweep** for the caller's rooms without a space, so the list is complete. `GET /homes/:id`
   adds `customName` (the stored name, or null) next to the resolved `name`.
9. **Move details:**
   - an omitted transform defaults to the identity;
   - the source home is soft-deleted;
   - its levels without any space are hard-deleted;
   - levels still holding a deleted room's space stay with the soft-deleted home.
10. **Params:** STAIR rejects any `params` (even `{}`) until P3-6. The other kinds accept only `{}`, at most 4 kB.
11. **Rotation bound:** `rotationY` must be finite with |r| ≤ 1000 rad, a sanity bound. The spec only requires finite.

## Open problems
- **api-client `check`** stays red until the regenerated `openapi.json` and `schema.d.ts` are committed.
- **Live deploy is not done.** It needs the owner's go, a manual backup, and this order: the migration, then the API.
  Old API pods that write rooms during the window are covered by the `ensureHome` sweep.
- **Design-home invariant.** No database-level test enforces `design.homeId == space.homeId` beyond the e2e checks. It
  is planned to become NOT NULL in a follow-up, after every environment has been backfilled and swept.
- **Phone smoke test (§10)** has not been done: the owner's existing rooms opening and saving on the phone.
- **Parallel work in the worktree.** The P3-1 session is editing the same worktree (mobile Swift and TS files). Mobile
  typecheck passed with its current state, but its files were not reviewed here.

## Review fixes (2026-10-29, code review REQUEST CHANGES + security review)

| Finding | Change | Test |
|---|---|---|
| **1 BLOCKER deadlock** (move vs design create/duplicate) | `moveSpace` locks the homes `FOR NO KEY UPDATE` (was `FOR UPDATE`), with a comment explaining the deadlock. Design insert holds its space `FOR SHARE`, then needs `FOR KEY SHARE` on the home through the `designs.home_id` FK. `FOR UPDATE` blocks that, while the move then waits on the space update, giving 40P01. `NO KEY UPDATE` is also what the §5.1 lock UPDATE takes. | `src/homes/homes.service.spec.ts`: the lock statement ends in `FOR NO KEY UPDATE` and contains no `FOR UPDATE`. |
| **2 Sec L1 / N4** (foreign home row locked) | Before any lock, `moveSpace` runs `home.findFirst({ id, userId, deletedAt: null })` and returns 404 otherwise. The raw lock adds `AND user_id = ${userId}`. | `homes.service.spec.ts`: a foreign target returns 404 with no `ensureHome`, no transaction and no raw query, and the lock values include the user id. The e2e isolation test still passes. |
| **3 S1** (empty live homes visible) | `list` and `get` filter `spaces: { some: LIVE_SPACE }`. `sweepUser` (run by `GET /homes`) soft-deletes the caller's live homes that have no live space. | `homes.e2e.ts` "S1": a room soft-deleted around the API gives 404 on its home and drops it from the list, and the home row gets `deleted_at`. |
| **4 S2** (deploy-window designs) | `ensureHome` sets `home_id` on the room's designs that still lack one, in both branches (existing space and newly created home). | `homes.e2e.ts` "S2": a raw design on an API room with `home_id` NULL is filled by the next design create. |
| **5 S3 / Sec L4** (Promise.all of interactive tx) | `GET /rooms` sweeps sequentially (`for…of`). `sweepUser` was already sequential. | Covered by the existing sweep e2e. |
| **6 Sec L2** (ensureHome on any room) | `ensureHome(tx, userId, roomId)`. The space lookup joins rooms with `r.user_id = userId` (`FOR SHARE OF s`), and the room lock query also filters `user_id`. Any other user's room returns null. Callers updated: rooms list/get, design create/duplicate, move. | `homes.e2e.ts` "L2": another user gets null and no home is created; the owner gets a home; an existing space is not disclosed to another user; the call is idempotent. |
| **7 Sec L3** (full document parse, 500 on one bad room) | Home reads (`get`, connection opening checks) select only `document->'floorPolygon'`, `'openings'` and `'structureOpenings'` with JSON operators, then `safeParse` that slice. A bad slice gives a degraded space (`room.invalid: true`, empty polygon and openings) instead of a 500. `HomeSpaceRoomResponse` gains `invalid: boolean`; the api-client is regenerated. Write responses keep returning the full home detail: it is now cheap, and that keeps the client contract uniform. | `homes.e2e.ts` "L3": a malformed document in one room gives 200, that space is invalid and the other space intact; a connection on the bad room's opening gets 422 `OPENING_UNKNOWN`. |
| **8 N3** (params size) | The size check uses `Buffer.byteLength(JSON.stringify(params), 'utf8')`. | Existing `homes.rules.spec.ts` "too large" case. |

### Notes for P3-3 (home clients)
- **N1:** every room geometry, opening or delete write on a room with a space bumps its home's `updatedAt` through the
  §5.1 lock statement. A home client holding an older `baseUpdatedAt` therefore gets 409 `HOME_CHANGED` after any room
  save in that home, and must reload the home and retry.
- **N2:** `baseUpdatedAt` is compared at millisecond precision (`TIMESTAMP(3)`), so a client must send back exactly the
  `updatedAt` string it received.
- **Sweep scope:** the empty-home soft-delete in `sweepUser` is a plain `updateMany` and does not take the per-home lock.
  It only affects homes without any live space, which no API path leaves behind.

### NOT NULL follow-up
Before `designs.home_id` becomes NOT NULL, run the §4.2 designs UPDATE again in that migration
(`UPDATE designs d SET home_id = s.home_id FROM home_spaces s WHERE s.room_id = d.room_id AND d.home_id IS NULL`), then
the assertion. Designs written by the old API during the deploy window are filled only when `ensureHome` runs for their
room.

### Re-run results (real output, after the fixes)
| Command | Result |
|---|---|
| `pnpm --filter @keyif/scene-schema test` | 10 files, 149 passed |
| `pnpm --filter @keyif/api test` (unit) | 53 files, 601 passed (2 new in `homes.service.spec.ts`) |
| `pnpm --filter @keyif/api typecheck`, eslint on touched files | pass / clean |
| targeted e2e `homes` + `rooms` + `sharing` | 3 files, 38 passed (15 in `homes.e2e.ts`) |
| full `pnpm --filter @keyif/api test:e2e` (`keyif_roomplan_e2e`, Redis 9, temporary worker, stopped afterwards) | 50 files, **511 passed, 1 skipped** (the same `keyif_mobile_e2e`-gated skip), exit 0 |
| `node test/run-migration-chain.cjs` | S1, S2, S3, S4, S5, S6, S7, S7b PASS; S2b SKIP (retired); no `chain_*` database left |
| `openapi:export` + api-client `generate` | additive (`invalid` added to `HomeSpaceRoomResponse`); api-client, web and mobile typecheck pass; `check` stays red only because the regenerated files are uncommitted |

## Re-review (2026-10-29)
Independent code re-review: **APPROVE**. Its two remaining nits were fixed by the orchestrator:
- N-a: `moveSpace` rejects a target home without a live space (pre-check before any lock, re-checked under the lock as `targetLive === 0` → 404), so the lock-free empty-home sweep cannot soft-delete a home a move just filled.
- N-b: comment on `ensureHome`'s existing branch (callers must have verified the room is live).
Results after the change: `vitest run src/homes src/rooms/rooms.service.spec.ts` 29 passed; e2e `homes` + `rooms` + `sharing` on keyif_roomplan_e2e (Redis 9) 38 passed; `tsc --noEmit` and eslint clean.

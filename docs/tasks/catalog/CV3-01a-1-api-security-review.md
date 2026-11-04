# CV3-01a-1 API and security review (stable wall ids)

- Scope: `git diff ac93b18..262e42e`, API side: `apps/api/src/rooms/{rooms.service.ts,rooms.controller.ts,dto/room.dto.ts}`,
  `apps/api/src/sharing/sharing.views.ts`, `apps/api/src/bootstrap/roomTemplates.ts`, `packages/api-client`
  (openapi.json, schema.d.ts), `apps/api/test/{room-wall-ids,rooms,structure-openings}.e2e.ts`,
  `apps/worker/src/wall-ids-backfill.ts`. Clients checked for rule 9 / old-client impact:
  `apps/web/src/editor/sheets/{StructuresTab,DimensionsTab,StyleSheets}.tsx`, `apps/web/src/editor/useStructureMovePersister.ts`,
  `apps/mobile/src`.
- Spec: `docs/tasks/catalog/CV3-01a-contracts.md` Part A §3.3 rules 1–12.
- Reviewer: independent API/security reviewer (read-only; this file is the only change).

## Verdict: APPROVE WITH CHANGES

No blocking or major issue. Authorisation, concurrency and id-injection handling are correct; the
backfill is parameterised and scoped. The changes requested are one input-handling defect (500 on
`wallIds: null`) and minor documentation / operability items. All can land as a small follow-up commit
before the branch is pushed.

## Evidence (commands run)

- `apps/api`: `npx vitest run src/rooms src/sharing src/bootstrap/roomTemplates.spec.ts` → 8 files, 62 tests passed.
- `apps/worker`: `npx vitest run src/wall-ids-backfill.test.ts` → 9 tests passed.
- `packages/scene-engine`: `npx vitest run src/wallIds.test.ts` → 22 tests passed.
- Scratch test (outside the repo) running the real `UpdateRoomDto` through a `ValidationPipe` configured
  as in `apps/api/src/main.ts:29-34` with `{ floorPolygon: <rect>, wallIds: null }`:
  `DTO accepted, wallIds = null`, then the service guard expression from `rooms.service.ts:204` →
  `TypeError: Cannot read properties of null (reading 'length')` (finding 1).
- Not run: API e2e (`room-wall-ids.e2e.ts` etc.; this worktree has no e2e env), and the backfill SQL
  against a real Postgres (no `psql`/DB env here; the worker tests use stubs only).

## Checks that passed

1. **Authz / ownership.** `POST /rooms/:id/wall-ids` (`rooms.controller.ts:88-96`) has `@CustomerOnly()`,
   `ParseUUIDPipe`, and `ensureWallIds` (`rooms.service.ts:395`) reads and compare-and-sets with
   `{ id, userId, deletedAt: null }`; a stranger gets 404 (no existence oracle), templates (`userId` null)
   and deleted rooms are unreachable. `update` is unchanged in this respect, and the new `WALL_IDS_INVALID`
   check (`:204-205`) runs after the 404, so it is no oracle either.
2. **Concurrency / idempotency.** `ensureWallIds` returns 200 without a write when ids exist, mints under
   `updatedAt` compare-and-set, retries once, then 409 `ROOM_CHANGED` (rule 8). `updatedAt` is bumped by
   Prisma `@updatedAt`, so an open Ölçüler tab gets `ROOM_CHANGED`. PATCH with the same `wallIds` is
   idempotent. `roomCaptureFingerprint` excludes `walls`, so minting never re-queues capture checks.
3. **Validation.** `wallIds` has `@IsArray @ArrayMaxSize(40) @Matches(WALL_ID_PATTERN, {each})`; the pattern
   is anchored (`^[A-Za-z0-9_-]{1,64}$`), non-strings fail `matches`, extra fields are rejected by
   `forbidNonWhitelisted`. Without `floorPolygon` or with a length mismatch → 400 `WALL_IDS_INVALID`
   (also blocks the `RangeError` in `reconcileWallIds`). CW polygon with wall-keyed data → 400
   `POLYGON_WINDING` before any write; `signedArea < 0` is the exact complement of `ensureCounterClockwise`'s
   condition (zero area is left to `validatePolygon`). The document schema enforces one unique id per edge.
4. **Id injection.** A sent wall id is kept only if it is a current wall id of *this* room and not repeated
   (`wallIds.ts` `reconcileWallIds`); ids seen in a public share of another room cannot be adopted. A
   client may permute its own room's ids — that is the owner's authority (rule 2), not an escalation.
   Structure ids follow the same rule on update (`keepRoomIds`, `rooms.service.ts:856`), and openings in the
   same request follow the minted id (`:268`).
5. **Rule 9 client impact.** Web: `StructuresTab.persist` now follows the server id for a new card;
   material painting is offered only for saved cards (`!isNew`), so no scene `structureFinishes` reference
   a client id; `useStructureMovePersister` and the openings tab send only saved ids. Mobile: only the
   capture *create* path sends structures (create keeps client ids; rule 9 is update-only) and PATCH sends
   only `name` (rename shortcut). No current client breaks. A stale web bundle only loses the card
   highlight/status after adding a structure (cosmetic).
6. **Old clients and winding.** Mobile never PATCHes `floorPolygon`; the web always sends the stored (CCW)
   order, and stored rooms are always CCW (every writer goes through `buildDocument`; template rows are
   not user-editable), so `POLYGON_WINDING` should not hit any current client. Old web bundles send
   `floorPolygon` without `wallIds` → rule 3 carry / unchanged-edge rule; a rolled-back API strips the
   unknown `walls` key (zod default) and never 400s a newer client (rule 12).
7. **Public share view.** `toPublicRoom` adds `walls` from the zod-parsed document; `RoomWallSchema` is a
   strict `{id}` object (unknown keys stripped), so only random UUIDs are exposed — no PII or user linkage
   beyond what structure ids already expose.
8. **Templates.** `seedRoomTemplates` strips `walls`; `createFromTemplate` goes through `create`, which mints.
9. **Backfill SQL.** Fully parameterised (`$1` limit, `$2::jsonb`, `$3::timestamp`); `document` is JSONB so
   `?` works and node-pg leaves `?` alone; `updated_at` is `TIMESTAMP(3)` without time zone so the
   `updated_at::text` → `$3::timestamp` compare-and-set round-trips exactly. The UPDATE repeats every
   SELECT guard (`deleted_at IS NULL AND is_template = false AND NOT (document ? 'walls')`), touches only
   `document.walls` and `updated_at`, dry run is the default, production `--apply` needs `--yes`, and the
   printed DB line omits credentials.
10. **OpenAPI / client.** `openapi.json` and `schema.d.ts` both carry `wallIds` (items pattern, `maxItems`
    40) and the new operation; matches the DTO. (Error responses are undocumented, as elsewhere in the API.)

## Findings

### 1. MINOR — `wallIds: null` returns 500 instead of 400

- `apps/api/src/rooms/dto/room.dto.ts:245-249`: `@IsOptional()` skips every validator for `null` as well as
  `undefined`, so `{ floorPolygon, wallIds: null }` passes the global pipe (verified, see Evidence).
- `apps/api/src/rooms/rooms.service.ts:204`: `dto.wallIds !== undefined && dto.wallIds.length …` then throws
  `TypeError` → 500 and an error log per request. No write happens, so impact is noise / error-budget only,
  but untrusted input should never produce a 500.
- Fix: reject `null` at the DTO and make the service guard null-safe:

```ts
// room.dto.ts
@ValidateIf((_, value) => value !== undefined) // null now fails IsArray → 400 VALIDATION_FAILED
@IsArray()
@ArrayMaxSize(40)
@Matches(WALL_ID_PATTERN, { each: true })
wallIds?: string[];

// rooms.service.ts (defence in depth)
if (dto.wallIds != null && dto.wallIds.length !== dto.floorPolygon?.length) throw …WALL_IDS_INVALID…
… reconcileWallIds(current.floorPolygon, current.walls, input, dto.wallIds ?? undefined)
```

  Add `[{ floorPolygon: polygon, wallIds: null }, 'VALIDATION_FAILED']` to the e2e case table in
  `apps/api/test/room-wall-ids.e2e.ts` (and a unit case in `rooms.wall-ids.spec.ts`).

### 2. MINOR — Rule 9 changes the `structures[].id` contract without saying so, and loosens its validation

- `apps/api/src/rooms/dto/room.dto.ts:98` (`STRUCTURE_ITEM_SCHEMA.id: { type: 'string' }`, required) still
  documents the id as a client value; on PATCH it is now kept only when it names an existing structure,
  otherwise replaced. Third-party/API-client users get no hint that the response id differs.
- `apps/api/src/rooms/rooms.service.ts:856-870` (`keepRoomIds`) mints an id for an item whose `id` is missing
  or not a string, so on PATCH a structure with no id (or `id: 123`) is now accepted, where previously
  `RoomStructureSchema` (`packages/scene-schema/src/index.ts:162`, `id: z.string().min(1)`) answered 400
  `STRUCTURE_SCHEMA`. Not exploitable, but it contradicts the function comment ("Malformed values pass through
  for the schema errors") and makes create (400) and update (accepted) disagree.
- Fix: only re-mint string ids — `if (typeof sent !== 'string') return item;` before minting, so malformed ids
  still hit `STRUCTURE_SCHEMA`; and add a description to the `id` property (and to `UpdateRoomDto.structures`):
  "On update an id is kept only when it names a structure of this room; any other is replaced by a server id
  (CV3-01a). Openings in the same request that name the sent id follow it." Regenerate the client.

### 3. MINOR — Backfill can stall on invalid documents and does one batch per run

- `apps/worker/src/wall-ids-backfill.ts:50-52` selects `ORDER BY id LIMIT $1` (default 200, `:18`); rows whose
  document fails `RoomDocumentSchema` are skipped without a write (`:78-83`) and are therefore re-selected on
  every run. Once at least `limit` invalid rows sort ahead of the valid ones, `--apply` makes zero progress
  while printing "selected 200 … invalid 200". The CLI also does one batch, so the operator must re-run until
  `selected == invalid`, with nothing telling them how many rooms remain.
- Fix: page with a cursor (`AND id > $2 ORDER BY id LIMIT $1`, loop until a short page) or loop batches inside
  one run; print a final `SELECT count(*) … NOT (document ? 'walls')` as "remaining". Before the live run,
  execute `--dry-run` and one `--apply --limit 5` against the isolated e2e DB to exercise the real SQL, since
  the unit tests stub `db.query` and never run the statements on Postgres.

### 4. MINOR — Structure ids from create paths stay unbounded client strings

- Rule 9 bounds structure ids on update only. On rect/polygon/capture create the client id is stored as sent
  (`packages/scene-schema/src/index.ts:162`: `z.string().min(1)`, no charset/length cap, unlike
  `WALL_ID_PATTERN`). CV3-03 makes `{ structureId, side }` a stored reference target, so these become keys in
  more places (logs, lookups, scene references).
- Not exploitable today (room-scoped, body-size limited). Fix (hardening, can go with CV3-03): validate
  structure ids at the create DTO boundary with the same pattern as wall ids (`^[A-Za-z0-9_-]{1,64}$`; mobile
  capture already uses short local ids), or apply `keepRoomIds` with an empty `existing` set on create so all
  structure ids are server-minted, as openings are.

## Notes for later parts (not findings for 01a-1)

- **Rollback after CV3-03.** A rolled-back API strips `walls` on its next write of a room; roll-forward then
  mints new ids. Harmless in 01a-1 (nothing references ids yet); once 03 stores `{wallId}` references, the
  release notes must treat an API rollback as reference-breaking (or 03's resolver must tolerate it, which
  `RUN_DETACHED` does).
- **Ids are room-scoped and copied.** `copyDocument` keeps wall (and structure) ids, so a shared-and-copied
  room carries the source room's ids. Every 03 lookup must be keyed by `(roomId, wallId)`, never by `wallId`
  alone.
- **Live backfill.** Each updated row gets `updated_at + 1 ms`, so any editor tab open on that room gets one
  409 on its next save (the web already refreshes on 409). Run off-hours, after the manual backup the
  owner's live-write approval requires.

# P3-0 — Home model: homes, levels, spaces, connections

Status: spec, 2026-10-29. The architect review (2026-10-29, APPROVE WITH CHANGES) is applied: blockers B1–B5,
should-fix S1–S8 and the nits. Parent: [P3-00-vision.md](P3-00-vision.md) §3, §8. Branch `feature/p3-0-home-model`.

## 0. Owner decisions (2026-10-29)
1. **Design scope:** a design belongs to the whole home. A single room stays a one-room home.
2. **Who scans a building:** the model supports both, each owner scanning their own flat or one architect scanning the
   whole building. Which ships first is decided later.

## 1. Goal and non-goals
**Goal**
- Add a home layer above today's `Room` without changing current behaviour.
- Every user-owned room belongs to exactly one home.
- A home is a graph of spaces placed in one home frame and grouped into levels.

**Non-goals** (later phases)
- multi-room capture (P3-2);
- home view and onboarding UI (P3-3);
- zones (P3-4);
- stair parameters and voids (P3-6);
- home-level scenes and the multi-room editor (P3-7);
- building, project and unit (P3-8).

The editor, `SceneDocument`, `RoomDocument` and today's room endpoints keep working unchanged.

## 2. Verified current state (code map and architect check, 2026-10-29)
- **`Room`** (`schema.prisma:1136`):
  - holds `document` (RoomDocument v1), soft-deleted through `deletedAt`;
  - templates have `isTemplate=true` and `userId=null`;
  - legacy rows with `userId=null` and `isTemplate=false` exist (`test/fixtures/chain-base.sql:40`).
- **`buildDocument`** (`rooms.service.ts:508-694`) re-anchors every polygon so its minimum corner sits at (0,0)
  (534-537). This happens on create and on every `update` that sends `floorPolygon` (214, 258). Room coordinates
  are therefore local.
- **`update`** (`rooms.service.ts`):
  - an opening keeps its id only if the client re-sends it (709); otherwise it gets a new UUID;
  - it deletes and recreates every `room_openings` row (299-303);
  - interior-wall openings live in `structureOpenings` (251-257).
- **`create()`** (433) runs in a transaction only when one is passed in: capture (164) and copy-invite
  (`sharing.service.ts:216`). Rect, polygon and template creates do not (107-160).
- **`remove()`** (418-429) soft-deletes the room and its designs. Nothing in the code restores them.
- **`Design`** (`schema.prisma:1196`) has a required `roomId`, and `SceneDocument.roomId` must equal it
  (`designs.service.ts:179`).
- **Quotas** count rooms and designs per user (`entitlements.service.ts:63-67`).
- **Existing enum `RoomType`** (`schema.prisma:369`) holds KITCHEN, BATHROOM, HALLWAY, OUTDOOR and more. The
  catalogue uses it (`Category.roomTypes`).
- **E2E suites hard-delete users:**
  - `product-family-collapse.e2e.ts:127`;
  - `messaging.e2e.ts:456`;
  - `admin-users.e2e.ts:63`.

## 3. Data model (Prisma, additive)
```prisma
model Home {
  id        String    @id @default(uuid(7))
  userId    String    @map("user_id")
  name      String?   // null = show the primary room's name (no dual write)
  createdAt DateTime  @default(now()) @map("created_at")
  updatedAt DateTime  @updatedAt @map("updated_at")
  deletedAt DateTime? @map("deleted_at")
  user        User             @relation(fields: [userId], references: [id], onDelete: Cascade)
  levels      HomeLevel[]
  spaces      HomeSpace[]
  connections HomeConnection[]
  designs     Design[]
  @@index([userId])
  @@map("homes")
}

model HomeLevel {
  id        String   @id @default(uuid(7))
  homeId    String   @map("home_id")
  name      String
  sortOrder Int      @map("sort_order")  // stacking order, 0 = lowest; basements are lower levels with elevation < 0
  elevation Float                         // nominal level floor elevation in the home frame, metres, |e| <= 500
  createdAt DateTime @default(now()) @map("created_at")
  updatedAt DateTime @updatedAt @map("updated_at")
  home   Home        @relation(fields: [homeId], references: [id], onDelete: Cascade)
  spaces HomeSpace[]
  @@index([homeId])
  @@map("home_levels")
}

model HomeSpace {
  id        String    @id @default(uuid(7))
  homeId    String    @map("home_id")
  levelId   String    @map("level_id")
  roomId    String    @unique @map("room_id")
  kind      SpaceKind @default(ROOM)      // topological role
  roomType  RoomType? @map("room_type")   // function, shared vocabulary with the catalogue
  x         Float     @default(0)         // room local frame → home frame, metres
  z         Float     @default(0)
  rotationY Float     @default(0) @map("rotation_y") // radians about +Y
  elevation Float     @default(0)         // floor offset relative to its level (split levels, sunken rooms)
  createdAt DateTime  @default(now()) @map("created_at")
  updatedAt DateTime  @updatedAt @map("updated_at")
  home  Home      @relation(fields: [homeId], references: [id], onDelete: Cascade)
  level HomeLevel @relation(fields: [levelId], references: [id], onDelete: NoAction)
  room  Room      @relation(fields: [roomId], references: [id], onDelete: Cascade)
  connectionsA HomeConnection[] @relation("connA")
  connectionsB HomeConnection[] @relation("connB")
  @@index([homeId])
  @@index([levelId])
  @@map("home_spaces")
}

enum SpaceKind { ROOM CORRIDOR STAIR_HALL OUTDOOR OTHER }

model HomeConnection {
  id         String         @id @default(uuid(7))
  homeId     String         @map("home_id")
  kind       ConnectionKind
  spaceAId   String         @map("space_a_id")
  spaceBId   String?        @map("space_b_id")   // null = to outside (entrance)
  openingAId String?        @map("opening_a_id") // id in room A's document: openings[] or structureOpenings[]
  openingBId String?        @map("opening_b_id")
  stale      Boolean        @default(false)      // an opening it referenced was removed by a room edit
  params     Json?          // kind-specific, zod-validated, ≤ 4 kB; STAIR params arrive in P3-6
  createdAt  DateTime       @default(now()) @map("created_at")
  updatedAt  DateTime       @updatedAt @map("updated_at")
  home   Home       @relation(fields: [homeId], references: [id], onDelete: Cascade)
  spaceA HomeSpace  @relation("connA", fields: [spaceAId], references: [id], onDelete: Cascade)
  spaceB HomeSpace? @relation("connB", fields: [spaceBId], references: [id], onDelete: Cascade)
  @@index([homeId])
  @@index([spaceAId])
  @@index([spaceBId])
  @@map("home_connections")
}

enum ConnectionKind { DOOR OPENING STAIR RAMP LIFT }
```
- **Backstop indexes,** added by hand in the migration SQL:
  - partial unique `(space_a_id, opening_a_id) WHERE opening_a_id IS NOT NULL`;
  - partial unique `(space_b_id, opening_b_id) WHERE opening_b_id IS NOT NULL`.

  These are a backstop for the service rule that each opening belongs to at most one connection.
- **`Room`** gains the back-relation `space HomeSpace?`. Its columns do not change.
- **`Design`** gains `homeId String? @map("home_id")`:
  - relation `onDelete: Cascade`, index on `[homeId]`;
  - it is denormalised and must always equal the home of the room's space;
  - a test asserts this;
  - it becomes required in a follow-up, after every environment has been backfilled and swept (§4).
- **Level emptiness is checked in the service.** The level relation uses `NoAction`, not `Restrict`. Postgres checks
  `NoAction` at the end of the statement, so the cascade User → Home → levels and spaces still works when a user is
  hard-deleted.
- **Invariants** (service, under the home lock §5.1):
  - a space's room, level and connections belong to its home;
  - the room's `userId` equals the home's;
  - a connection's openings exist in the matching room's `openings` or `structureOpenings`, unless the connection is
    `stale`;
  - each opening is used by at most one connection;
  - limits count live spaces only: spaces whose room is not deleted.
- **Frames:** the home frame uses the RoomDocument convention (metres, Y-up, `[x, z]`, CON-07).
  `home = R_y(rotationY) · local + (x, elevation_level + elevation, z)`.

### Long-term fit (recorded, not built)
- **P3-8:**
  - a `Building` owns building levels, and `HomeLevel` gains an optional `buildingLevelId`;
  - `Home` acts as the unit (flat, shop);
  - this is additive.
- **Voids:** a separate `HomeVoid` table in P3-6.
- **Stairs:** a STAIR connection with `params`. This covers an open stair inside a living room, with no stair hall.
- **Architect path:** "room owner = home owner" means the architect owns every room until a transfer feature exists.
- **P3-7, home-level designs:** a home-level design must not die when one room is deleted. Today `remove()` deletes a
  room's designs.

## 4. Migration, backfill, sweep
One migration, `<timestamp after latest>_homes`:
1. **Create** the enums, the four tables, the backstop indexes, and `designs.home_id` with its index and FK.
2. **Backfill in SQL,** insert-only.
   - Scope: rooms with `is_template = false AND user_id IS NOT NULL`, deleted ones included.
   - Ids reuse the room id. `homes.id`, `home_levels.id` and `home_spaces.id` are all set to `rooms.id`: ids are
     opaque, each table has its own primary key, and this keeps uuid7 ordering and the join keys.
   - For each such room:
     - a home: `name` NULL, the room's `user_id`, `created_at` and `updated_at` copied from the room, `deleted_at`
       copied from the room;
     - a level: `sort_order` 0, `elevation` 0, `name` 'Zemin kat', timestamps set;
     - a space: `kind` ROOM, `room_type` NULL, identity transform, timestamps set.
   - Then `UPDATE designs d SET home_id = s.home_id FROM home_spaces s WHERE s.room_id = d.room_id`.
3. **Orphans:** rooms with `user_id` NULL that are not templates get no home. Their designs keep `home_id` NULL. The
   verification lists how many there are.
4. **Assertion:** a final `DO $$ … RAISE EXCEPTION` block checks two things and aborts the migration on a mismatch:
   - the number of spaces equals the number of in-scope rooms;
   - no design whose room has a `user_id` is left with `home_id` NULL.
5. **Sweep:** an idempotent `ensureHome(tx, roomId)` in `HomesService` covers rooms created without a home:
   - rooms written by the old API during the deploy window;
   - rooms inserted directly by fixtures (`sharing.e2e.ts:434`, `surface-support.e2e.ts:123`,
     `recess-fixture.ts:224`).

   It is called by:
   - design create and duplicate;
   - room responses (`GET /rooms`, `GET /rooms/:id`);
   - the move endpoint.

   No code assumes that every room has a space until the NOT NULL follow-up.

Applied only to `keyif_roomplan` / `keyif_roomplan_e2e`. Live needs the owner's go, with this deploy order: the
migration, then the API.

## 5. API (`apps/api/src/homes/`)
### 5.1 Home lock and guard
- **Every home write starts with the same statement inside its transaction:**
  `updateMany({ where: { id, userId, deletedAt: null, updatedAt: baseUpdatedAt? }, data: { updatedAt: now } })`.
  - Count 0 means 404, or 409 `HOME_CHANGED` when `baseUpdatedAt` was given and does not match.
  - The row lock it takes serialises the check-then-insert rules: limits and "one connection per opening".
- **The room-side hooks (§5.3) take the same lock** on the room's home.
- **Two homes** (move): rows are locked `FOR UPDATE` in id order to avoid deadlocks.
- **Ids:** foreign or unknown ids in the path or body (home, level, space, connection, room) return 404.

### 5.2 Creation hooks
- **`RoomsService.create()`:**
  - when no transaction is passed, it opens its own;
  - `persistDocument` and the home inserts share that transaction;
  - every non-template create gets a home, level 0 and a space: rect, polygon, template, capture and copy-invite
    accept.
  - `buildDocument` now also returns the applied origin shift `(minX, minZ)`. P3-0 uses it only in §5.3; P3-2 uses
    it for placement.
- **Designs:** `DesignsService.create` and `duplicate` set `homeId` from the room's space, through `ensureHome`.
  Copy-invite sets it from the new room.

### 5.3 Room-side hooks (same transaction as the room write, under the home lock)
- **Origin compensation (B4).** When `update` re-anchors a polygon, the old origin is `(oMinX, oMinZ)` and the new
  one is `(nMinX, nMinZ)`.
  - The space is moved by `space.(x, z) += R_y(rotationY) · (nMinX − oMinX, nMinZ − oMinZ)`, so the room stays
    still in the home.
  - The home's `updatedAt` is bumped.
- **Opening pruning (B5).** After the new document is built, every connection whose `openingAId` or `openingBId` no
  longer exists in that room's `openings` or `structureOpenings`:
  - has that id set to NULL;
  - gets `stale = true`.
  - The connection is kept, because the two spaces are still linked. P3-2 and P3-3 UI offers to re-link it.
- **Room delete:**
  - the room's connections are hard-deleted (nothing can restore them);
  - the space row stays with its soft-deleted room, and is hidden from responses and excluded from limits and level
    emptiness;
  - if the home has no other live space, the home is soft-deleted as well;
  - a future restore must re-validate.

### 5.4 Read
- **`GET /homes`** returns the live homes. Each item holds:
  - `id`;
  - `name`: `Home.name`, or the primary room's name when that is null;
  - `levelCount` and `spaceCount`;
  - `primaryRoomId`: the lowest `sortOrder`, then the earliest space `createdAt`;
  - `updatedAt`.
- **`GET /homes/:id`** returns:
  - the home with its `levels[]`;
  - live `spaces[]`, each with `id`, `levelId`, `kind`, `roomType`, the transform, `elevation`, and
    `room {id, name, floorPolygon, ceilingHeight, openings, structureOpenings}`;
  - `connections[]`.
- **Room responses** gain `homeId` and `spaceId`. **Design responses** gain `homeId`.

### 5.5 Write (primitives; the UI uses them from P3-2 and P3-3 on)
- **`PATCH /homes/:id`** `{name|null, baseUpdatedAt?}`. The name is 1–80 characters.
- **`POST /homes/:id/levels`** `{name, elevation, baseUpdatedAt?}`. The new level gets the next `sortOrder`.
- **`PATCH /homes/:id/levels/:levelId`** `{name?, elevation?, sortOrder?}`.
  - A `sortOrder` change shifts the others inside the transaction.
  - There is no unique constraint on `sortOrder`, so a swap needs no two-step update.
- **`DELETE /homes/:id/levels/:levelId`** returns 409 `LEVEL_NOT_EMPTY` if the level has live spaces.
- **`PATCH /homes/:id/spaces/:spaceId`** `{levelId?, kind?, roomType?, x?, z?, rotationY?, elevation?}`.
  - Values must be finite.
  - `|x|`, `|z|` ≤ 10 000; `|elevation|` ≤ 500.
  - `levelId` must belong to `:id`.
- **`POST /homes/:id/spaces/move`** `{roomId, levelId, x?, z?, rotationY?, elevation?, baseUpdatedAt?}`.
  - The room must be the caller's, live, not a template, and not already in `:id`.
  - Its source home must have exactly one live space; otherwise 409 `SOURCE_HOME_NOT_SINGLE`.
  - The source home's connections, such as an entrance, are deleted.
  - The space moves to the target level. The source home and its level are soft-deleted or removed.
  - The room's designs switch `homeId`.
- **`POST /homes/:id/connections`** `{kind, spaceAId, spaceBId?, openingAId?, openingBId?, params?}`.
  - Both spaces must belong to `:id` and must be different.
  - DOOR and OPENING need `openingAId`, plus `openingBId` when `spaceBId` is set.
  - STAIR needs both spaces. Until P3-6 it rejects `params`.
  - The openings must exist and be unused.
- **`DELETE /homes/:id/connections/:connectionId`.**
- **Limits per home,** counting live rows: 20 levels, 200 spaces, 600 connections. Above them the API returns 422
  `HOME_LIMIT`.
- **Quotas:** no change in P3-0 (Q-A).

## 6. Shared types (`packages/scene-schema`)
- `HomeSpaceTransformSchema`, `SpaceKind`, `ConnectionKind`, `HomeSummary`, and `ConnectionParamsSchema`
  (empty for every kind in P3-0).
- `spaceToHome(space, levelElevation, localPoint)` and `homeToSpace(...)`, with round-trip unit tests.
- `compensateOriginShift(space, oldMin, newMin)`. It is used by the API (§5.3) and tested on its own.
- No change to `RoomDocument`, `SceneDocument` or `SCHEMA_VERSION`.

## 7. Clients
- Regenerate the api-client with `openapi:export`, then `generate`, and run `check`.
- Web and mobile get no UI change, only types.
- Old clients ignore the new response fields.

## 8. Decisions left open
- **Q-A (owner, before P3-2 ships):** what the room and design quotas count once a home has several rooms. The
  options are homes, rooms, or spaces up to a cap per home. Today the free plan is 1 room and 1 design.
  Owner 2026-10-29: deferred; during testing the owner's test account is put on a premium plan in the local
  `keyif_roomplan` DB only (no quota code change, no live change).
- **Q-C (owner, for P3-2):** whether to store an ARWorldMap to resume across sessions. It holds sparse feature points
  derived from camera images, so CON-12 applies (from the P3-1 review).
  Owner 2026-10-30: **yes, the phone's room map may be stored** so a home scan can resume later. The P3-5 spec
  defines the details and gets its own architect and privacy review. Defaults until then:
  - the map stays on the phone, in the app's protected storage, and is excluded from backup;
  - it is deleted when its home is deleted, when the user deletes it, and at a retention limit;
  - it is never uploaded or used for training;
  - the consent text names it.

  Uploading it to the server, for example to resume on another phone, would be a separate owner decision.

## 9. Tests
**API e2e** (`apps/api/test/homes.e2e.ts`, plus updates to `rooms.e2e.ts` and `sharing.e2e.ts`):
- **Creation:** every create path yields a one-room home with `design.homeId == room.space.homeId`. Copy-invite
  creates a home.
- **Isolation:** foreign ids return 404 in every path and body field.
- **Move:**
  - success;
  - the source home must have a single space;
  - entrance connections are cleaned up;
  - `homeId` follows on the moved room's designs.
- **Connections:**
  - an opening must exist and be unused, from `openings` and from `structureOpenings`;
  - limits;
  - the `HOME_CHANGED` 409.
- **Room edits:**
  - **B4:** after a polygon edit with a negative X move, the room's home-frame corners are unchanged;
  - **B5:** removing an opening sets the connection's opening id to NULL and makes it stale.
- **Room delete:** with one space and with several spaces; the room's connections are removed.
- **Cascade:** a user hard delete cascades through homes, levels, spaces and connections.
- **Sweep:** `GET /rooms` on a room inserted by a raw fixture creates its home through `ensureHome`.

**Migration chain:**
- `run-migration-chain.cjs` S2/S3 passes with the `chain-base.sql` orphan room;
- a test seeds rooms, designs, a template and an orphan before the migration, migrates, then checks §4.2–4.4.

**Unit:**
- transform helpers;
- `compensateOriginShift`;
- service invariants.

**Existing suites** pass unchanged against `keyif_roomplan_e2e` with Redis DB 9.

## 10. Acceptance
- All suites green; the api-client `check` is clean.
- Backfill counts and the orphan count are recorded on `keyif_roomplan`.
- The owner's existing rooms open and save as before on the phone (smoke test).

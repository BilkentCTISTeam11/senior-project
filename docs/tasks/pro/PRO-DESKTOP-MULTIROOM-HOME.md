# PRO-DESKTOP-MULTIROOM-HOME — Desktop multi-room Home management & creating rooms/homes from a client project

Status: **reviewed independently (2026-12-26); all architect-review blockers (B1–B3), should-fix items (SF1–SF6), and nits (N1–N7) folded in. Open owner decisions Q1–Q6 (§7) await Ulaş's sign-off before implementation.**
Originated from the 2026-12-26 desktop interior-designer audit (audit report §1 & §3.1 — unable to build a multi-room flat on desktop without an iPhone LiDAR scan, and unable to create a room or home directly from `/projects/:id`).
Note on numbering: `PRO-V2-15` is reserved for sheet revisions (`docs/tasks/pro/PRO-V2-13-elevations.md:252`), so this spec uses a descriptive slug until assigned a ClickUp/roadmap ID.

---

## 1. Goal & motivation

Interior designers working on desktop (without an iPhone RoomPlan LiDAR scan) cannot assemble a realistic multi-room flat (e.g., 3+1 apartment: Salon + Mutfak + Koridor + Yatak Odası + Banyo, or a two-storey duplex) in Renoda today:

1. **Every room created on desktop is trapped in its own single-room `Home`.** `POST /rooms/rect`, `POST /rooms/polygon`, and `POST /rooms/from-template` always call `HomesService.createForRoom(...)` (`apps/api/src/rooms/rooms.service.ts:1349`), creating a brand-new 1-room `Home` with one level (`Zemin kat`). There is no desktop UI to add a new room into an existing `Home`, merge an existing single-room `Home` into a multi-room `Home`, manage levels (add/edit/reorder/delete), edit space roles (`kind`/`roomType`/`levelId`), or link doors between rooms outside resumed mobile capture blocks.
2. **A client project (`/projects/:id`) cannot originate rooms or homes.** `HomesCard` (`apps/web/src/pages/ProjectPage.tsx:249-321`) only offers linking already-existing unlinked homes via a dropdown (`PUT /projects/:id/homes/:homeId`). A designer starting a new client project has to leave `/projects/:id`, go to `/rooms/new`, draw a room, go back to `/projects/:id`, link the generated 1-room home, and repeat — still ending up with separate disconnected 1-room homes instead of one cohesive multi-room apartment (which prevents whole-flat DXF/PDF survey & furniture plan export, whole-flat area table, whole-flat `HomeDesign` sets, walkthrough between rooms, and multi-room client presentations).

### Acceptance criteria (end-to-end)

- **A1 (Create from project):** From `/projects/:id`, a designer can create a new room (via the configurator — rectangle, freeform mm drawing, or AI draft — or from a template) either as a **new home automatically linked to that project** or **added directly into a chosen linked home & level**, without leaving and manually re-linking.
- **A2 (Add / merge rooms into a home on desktop):** From `/homes/:id`, a user can:
  - create a new room directly into a chosen level of that home (landing back on `/homes/:id` in 2D layout placement mode on that level with the new room ready to position);
  - move an existing eligible single-room home's room into a chosen level of that home via `POST /homes/:id/spaces/move`;
  - set each space's topological role (`kind`: `ROOM`, `CORRIDOR`, `STAIR_HALL`, `OUTDOOR`, `OTHER`) and function (`roomType`, e.g., `LIVING`, `KITCHEN`, `BATHROOM`, `BEDROOM`, `HALLWAY`, `OUTDOOR`) via `PATCH /homes/:id/spaces/:spaceId`, and move a space to another level of the same home (with connection/elevation invariants guarded).
- **A3 (Multi-level management on desktop):** From `/homes/:id` (reachable from both `Genel bakış` and `Plan`/`3B` tabs), a user can add a new level (`POST /homes/:id/levels`, e.g., `1. kat`, `Bodrum kat`, elevation in m), edit level name/elevation/order (`PATCH /homes/:id/levels/:levelId`), and delete an empty level (`DELETE /homes/:id/levels/:levelId`), unlocking multi-storey flats and `StairEditorPanel` on desktop.
- **A4 (2D placement & door connections on desktop):** After adding/moving a room into a home, the designer can position & rotate it in `HomePlacementPanel` (`PUT /homes/:id/placements`) and connect two aligned room doors (or mark an exterior entrance) via `POST /homes/:id/connections` (`kind: 'DOOR'`) in single-room layout mode, and view/remove connections via `DELETE /homes/:id/connections/:connectionId`.
- **A5 (Safety & data integrity):**
  - Moving a single-room home's room into another home never silently breaks a `ProjectHome` link to a different project or a `BuildingUnit` membership, and explicitly warns when `source`'s `HomeDesign` sets will be dissolved (with member designs preserved as standalone designs on the target home).
  - Globally acyclic lock ordering (`buildings → homes (sorted ID) → users (user-lock) → projects → child rows`) prevents `40P01` deadlocks across all concurrent home/room/project/sample-request/account-deletion writes.
  - Quotas (`assertRoomCreate`, `HOME_LIMITS.rooms = 30`, `HOME_LIMITS.levels = 20`, `MAX_PROJECT_HOMES = 10`), tenant isolation (foreign IDs always return `404`), and optimistic concurrency (`baseUpdatedAt` → `409 HOME_CHANGED`) are enforced server-side.
  - Existing mobile capture flows (`P3-2`, `P3-5` block placement), single-room creation flows, `moveSpace` backwards-compatible omitted-pose behavior, `RoomDocument` / `SceneDocument` schemas, and public share pages continue working unchanged.

---

## 2. Verified live codebase state (2026-12-26)

Checked directly against `main` (`d78a309d`):

### 2.1 Backend primitives that ALREADY exist

| Capability | Endpoint & live location | Notes / verified behavior |
| --- | --- | --- |
| List / get homes | `GET /homes`, `GET /homes/:id` (`apps/api/src/homes/homes.controller.ts:34-46`) | `GET /homes/:id` returns `levels`, `spaces` (filtered by `LIVE_SPACE`), `connections`, `project` (`{ id, name } \| null`), `buildingUnit`, `updatedAt`. `GET /homes` (`HomeSummaryResponse`) currently omits `projectId` and `buildingId`. |
| Level CRUD | `POST /homes/:id/levels`, `PATCH /homes/:id/levels/:levelId`, `DELETE /homes/:id/levels/:levelId` (`homes.controller.ts:96-125`, `homes.service.ts:798-852`) | Enforces `HOME_LIMITS.levels = 20` (`422 HOME_LIMIT`), `409 LEVEL_NOT_EMPTY`, `409 LAST_LEVEL`, `baseUpdatedAt` on add/update. `removeLevel` already moves soft-deleted `HomeSpace` rows to `rest[0].id` (`line 848`) so `NoAction` FK succeeds, and cascades `BuildingUnitLevel` (`schema.prisma:3249`). **Gap:** `updateLevel` (`809-834`) does not validate `STAIR` connections when `elevation` changes or `BuildingUnitLevel` monotonicity when `sortOrder` changes. |
| Edit space metadata & level | `PATCH /homes/:id/spaces/:spaceId` (`homes.controller.ts:127-137`, `homes.service.ts:860-908`) | Supports `levelId`, `kind`, `roomType`, `x`, `z`, `rotationY`, `elevation`, `baseUpdatedAt`. Validates `TERRACE`/`GARDEN` requires `kind: 'OUTDOOR'`. **Gap:** does not validate existing `DOOR`/`OPENING`/`STAIR` connections or `GARDEN` lowest-level constraint when `levelId`/`elevation` changes. |
| Move single-room home into target home | `POST /homes/:id/spaces/move` (`homes.controller.ts:167-173`, `homes.service.ts:982-1058`) | Locks both homes in sorted ID order (`FOR NO KEY UPDATE`), checks `sourceLive === 1` (`409 SOURCE_HOME_NOT_SINGLE`) and `targetLive < 30` (`422 HOME_LIMIT`), re-parents `homeSpace` & `designs` (`homeDesignId: null`), soft-deletes source `Home` and its `HomeDesign`s. Omitted `(x, z, rotationY)` intentionally keeps `(0, 0)` and preserves `space.placed` (asserted by `apps/api/test/homes.e2e.ts:131-141, 290, 355, 443, 524`). **Gap:** does not check `projectHome` or `buildingUnit` on `source`. |
| Atomic 2D room placement | `PUT /homes/:id/placements` (`homes.controller.ts:139-165`, `homes.service.ts:910-976`) | Required `baseUpdatedAt`; validates stair rewrites & solid conflicts. |
| Connections (DOOR / OPENING / STAIR) | `POST /homes/:id/connections`, `DELETE /homes/:id/connections/:connectionId` (`homes.controller.ts:175-210`, `homes.service.ts:1060-1150`) | Validates opening ownership (`422 OPENING_UNKNOWN`), opening uniqueness (`409 OPENING_IN_USE`, `homes.service.ts:1103`), `HOME_LIMITS.connections = 600`. |
| Link / unlink home on project | `PUT /projects/:id/homes/:homeId`, `DELETE /projects/:id/homes/:homeId` (`projects.controller.ts:140-163`, `projects.service.ts:304-348`) | Idempotent; `409 HOME_IN_OTHER_PROJECT`, `409 PROJECT_HOME_LIMIT` (`MAX_PROJECT_HOMES = 10`). **Lock note:** `linkHome` currently locks `projects → homes (FOR SHARE)` (`lines 306-307`), and `unlinkHome` (`341-348`) does not lock `homes`. |
| Room creation (`withHome` hook) | `RoomsService.create(...)` (`apps/api/src/rooms/rooms.service.ts:1287-1354`) | Already accepts internal `options: { tx, withHome }`; `RoomResponse` already returns `homeId` and `spaceId`. Public create DTOs (`CreateRectRoomDto`, `CreatePolygonRoomDto`, `CreateFromTemplateDto`) do not accept destination fields. Note: `ProjectsModule` and `HomesModule` are leaf modules — zero NestJS circular dependency. |

### 2.2 Web UI state that ALREADY exists (and what is missing)

| Surface | Live file | What exists | What is missing |
| --- | --- | --- | --- |
| Project detail `HomesCard` | `apps/web/src/pages/ProjectPage.tsx:249-321` | Lists linked homes, design sets, standalone designs; dropdown to link an existing unlinked home; unlink button. | No `+ Yeni oda / ev oluştur` CTA; no `+ Oda ekle` per linked home. |
| Home detail header & room panel | `apps/web/src/pages/HomeDetailPage.tsx:144, 403-525` | Default `view` is `'overview'` (`hasOverview ? 'overview' : 'plan'`), which does **not** render level tabs (`475-492`) or `home-room-panel` (`494-523`). Header has `Evi yeniden adlandır`, `Planı dışa aktar`, and `Katı yeniden adlandır` (only when `levels.length >= 2`). Room panel has `Editörde aç`, `Odayı yeniden adlandır`, `ZonePanel`. | No `+ Oda ekle` (create or move single-room home); no `+ Kat ekle` / `Katı düzenle` / `Katı sil` reachable across all view tabs; no space `kind` / `roomType` / `levelId` editor or door-connection list in the room panel; no `?view=plan&placeSpace=` or `?addRoom=1` URL param handling. |
| Web Homes API wrapper | `apps/web/src/rooms/homes.api.ts` | Already has `useHomes`, `useHome`, `renameHome`, `renameHomeLevel`, `updateSpace` (`lines 272-288`, missing `roomType`), `deleteStair` (`lines 263-266`, hits `DELETE /homes/:id/connections/:connectionId`), `savePlacements`, `placeCaptureBlock`, `addDoorConnection`. | Missing `moveSpaceToHome` (`POST /homes/:id/spaces/move`), `addHomeLevel` (`POST /homes/:id/levels`), `updateHomeLevel` (`elevation`/`sortOrder`), `removeHomeLevel` (`DELETE /homes/:id/levels/:levelId`), `roomType` on `SpaceUpdateBody`, and generic `removeHomeConnection` alias. |
| Manual 2D placement | `apps/web/src/rooms/HomePlacementPanel.tsx` & `packages/scene-engine/src/blockDoorSnap.ts` | Single-room drag/rotate/nudge/snap/align (`PUT /homes/:id/placements`); `Kapı eşleştir` (`addDoorConnection`) exists **only** in capture-block mode (`blockKey !== null`, `line 812`) using `blockDoorSnap` (which requires `sessionPose !== null`). | Single-room door snap engine helper (`packages/scene-engine`), zero-move save when only door links changed, multi-link support, filtering already-used openings from `doorPick.eligible`, and partial-failure retry / post-placement `updatedAt` handling. |
| Room creation pages | `RoomNewPage.tsx`, `RoomConfiguratorPage.tsx`, `RoomTemplatesPage.tsx`, `useNewRoomDesign.tsx`, `roomDraft.ts` | `RoomConfiguratorPage` & `RoomTemplatesPage` always call `useNewRoomDesign.openDesign(room)` (creates a `Design` and navigates to `/editor/:designId`). `back` is hardcoded to `/rooms/new`; `RoomNewPage.tsx:16-19` `carry` only forwards `place` and `compose`; `useRoomMutation` does not invalidate `['projects']`. | Destination query params (`homeId`, `levelId`, `projectId`, `kind`, `roomType`), destination banner + 400/404 target guard, bypassing `openDesign` when returning to `/homes/:id`, `roomDraft.ts` destination preservation, and `['projects']` query invalidation. |

---

## 3. Architecture & design

### 3.1 Room creation destination — atomic server-side (Option A) vs client 2-step (Option B)

- **Option A (Recommended — additive optional destination fields on `POST /rooms/rect`, `POST /rooms/polygon`, `POST /rooms/from-template`):**
  - Optional DTO fields:
    - `targetHomeId?: string` (UUID) — create the `Room` and insert its `HomeSpace` directly into `targetHomeId` in **one transaction** (reusing `RoomsService.create(..., { tx, withHome: false })` + a new `HomesService.attachRoomToHome(tx, ...)` helper).
    - `targetLevelId?: string` (UUID) — optional level inside `targetHomeId` (defaults to the lowest `sortOrder` level of `targetHomeId`).
    - `targetProjectId?: string` (UUID) — create the single-room `Home` as today and insert the `ProjectHome` link in **one transaction** (checking ownership and `MAX_PROJECT_HOMES = 10`; does **not** require `proTools`, matching `ProjectsService.linkHome` for downgraded Pro users).
    - `kind?: SpaceKind` (default `ROOM`) and `roomType?: RoomType | null` (default `null`) — optional initial space metadata on create.
  - **Strict validation rules:**
    - Sending both `targetHomeId` and `targetProjectId` → `400 VALIDATION_FAILED`.
    - Sending `targetLevelId` without `targetHomeId` (including `targetLevelId` + `targetProjectId`) → `400 VALIDATION_FAILED`.
    - `(roomType === 'TERRACE' || roomType === 'GARDEN') && (kind ?? 'ROOM') !== 'OUTDOOR'` → `400 VALIDATION_FAILED` (matching `HomesService.updateSpace`, `homes.service.ts:882-885`).
    - Foreign or unknown `targetHomeId`, `targetLevelId` (not belonging to `targetHomeId`), or `targetProjectId` → `404 NOT_FOUND`.
    - `targetHomeId` with `0` live spaces under the home lock → `404 NOT_FOUND` (matches `home-capture.service.ts:106` & `homes.service.ts:1021`).
    - `targetHomeId` with `>= HOME_LIMITS.rooms` (30) live spaces → `422 HOME_LIMIT`.
    - `targetProjectId` with `>= MAX_PROJECT_HOMES` (10) live linked homes → `409 PROJECT_HOME_LIMIT` (whole transaction rolls back, so no orphan room is created and room quota is untouched).
  - **Default pose for a room created into `targetHomeId`:** computed server-side using the non-overlapping placement rule in §3.4 (`placed: true`, `captureManaged: false`), so the room is immediately visible beside existing rooms on the target level's 2D plan and ready to slide into position.
  - **DI / constructor compatibility:** Keep `RoomsService` constructor free of new required positional dependencies (either run the `project` / `projectHome` check directly on `tx` using `MAX_PROJECT_HOMES`, or append any new service at the end with `@Optional()`) so existing positional unit-test constructions (`parity.ts:21`, `rooms.wall-thickness.spec.ts:223`, `rooms-list-limits.spec.ts:123`) continue compiling unchanged.
  - **`RoomResponse` unchanged:** `homeId` and `spaceId` are already returned (`rooms.service.ts:156-157`).
- **Option B (Client 2-step orchestration on existing endpoints):** Client creates standalone room, then calls `POST /homes/:id/spaces/move` or `PUT /projects/:id/homes/:homeId`. Rejected as the primary design because partial failures leave orphan single-room homes and burn room quota, though noted in §7 Q1 for owner sign-off.

### 3.2 Hardening `POST /homes/:id/spaces/move` & level/space edits

1. **Preserve backwards-compatible omitted pose on `moveSpace` (Blocker B2 fix):**
   - When `x`, `z`, and `rotationY` are **all omitted** and `autoPlace` is absent/false, keep the exact existing behavior (`x: 0, z: 0, rotationY: 0`, preserving `space.placed`) so `apps/api/test/homes.e2e.ts:131-141, 290, 355, 443, 524` and the unplaced-space invariant (`schema.prisma:3299`) stay 100% intact.
   - Add an explicit optional boolean `autoPlace?: boolean` on `MoveSpaceDto` (mutually exclusive with explicit `x`/`z`/`rotationY` → `400 VALIDATION_FAILED` if combined): when `autoPlace: true`, compute a non-overlapping `(x, z)` beside existing placed rooms on `levelId` per §3.4 and set `placed: true`, `captureManaged: false`. (Alternatively, the web client may also compute and pass explicit `{ x, z, rotationY: 0 }`; supporting `autoPlace: true` on the server guarantees race-free placement under the home lock.)
2. **Building & project guards on `moveSpace` (under the sorted home locks):**
   - **Building unit guard:** If `tx.buildingUnit.findUnique({ where: { homeId: source } })` exists, refuse with `409 SOURCE_HOME_IN_BUILDING`. (Update `apps/api/test/buildings.e2e.ts:259-279` so the concurrent move-vs-unit race uses unattached rooms, and add a dedicated `409 SOURCE_HOME_IN_BUILDING` test.)
   - **Project link guard:** Query `projectHome` for `source` (including `project: { select: { id: true, name: true } }`) and `id`:
     - If `source` is linked to a project and `sourceProject.projectId !== targetProject?.projectId` (including when `target` is unlinked), refuse with `409 SOURCE_HOME_IN_OTHER_PROJECT` with `details: { projectId, projectName }`.
     - If `source` and `target` are linked to the **same** project, allow the move and delete `source`'s redundant `projectHome` row inside the transaction.
   - **`HomeDesign` dissolution notice (SF1 clarification):** Verified against `schema.prisma:3099-3101, 3414-3415`: `ProjectPresentation.homeDesignId` and `ProjectQuoteRequest.homeDesignId` have **no FK** and are self-contained snapshots (`HomeDesignsService.remove` and `ProjectsService.unlinkHome` do not block on them). What `moveSpace` *does* dissolve is any `HomeDesign` set on `source` (soft-deleted at `homes.service.ts:1053`; its member `Design`s survive as standalone designs on `target` with `homeDesignId: null`). Therefore, Q2 asks Ulaş whether same-project moves with `HomeDesign` sets should proceed with an inline UI warning in `HomeAddRoomDialog` (recommended) or be refused with a single `409 SOURCE_HOME_HAS_SETS` code.
3. **Guarding connection invariants on `PATCH /spaces/:spaceId` and `PATCH /levels/:levelId` (SF2):**
   - When `PATCH /homes/:id/spaces/:spaceId` changes `levelId` or `elevation`:
     - If the space has live `DOOR` or `OPENING` connections to another space (`spaceBId !== null`) and `levelId` changes, refuse with `409 SPACE_HAS_CONNECTIONS` (prompting the user to remove those door connections first rather than leaving cross-floor doors).
     - If the space has a `STAIR` connection and the new floor height reduces vertical rise below `STAIR_MIN_RISE` (`0.10 m`) or inverts lower/upper space order, refuse with `409 STAIR_FLOOR_HEIGHT` (or re-order if still valid — see §7 Q6).
     - If `roomType === 'GARDEN'` and the target level is not the lowest level (`sortOrder !== 0`), refuse with `400 VALIDATION_FAILED` (matching `home-capture.service.ts:114-128`).
   - When `PATCH /homes/:id/levels/:levelId` changes `elevation`: check all `STAIR` connections touching spaces on that level against `STAIR_MIN_RISE` and lower/upper ordering (`409 STAIR_FLOOR_HEIGHT` if violated).
   - When `DELETE /homes/:id/levels/:levelId` runs on a home with `buildingUnit !== null`, `BuildingUnitLevel` cascades cleanly (`schema.prisma:3249`); the web confirmation dialog explicitly notes that deleting a level unmaps it from its building.
4. **Additive `GET /homes` summary fields:**
   - Add `projectId: string | null` and `buildingId: string | null` to `HomeSummaryResponse` (`apps/api/src/homes/dto/home.response.ts:19-26`), populated from `projectHome` / `buildingUnit` in `HomesService.list`. Mark them optional (`projectId?: string | null; buildingId?: string | null`) on web `HomeSummary` (`apps/web/src/rooms/homes.api.ts:11-18`) so existing web test fixtures stay compatible without churn.

### 3.3 Globally acyclic lock ordering (Blocker B1 fix)

Verified across `user-lock.ts:13-14`, `home-capture.service.ts:104-117, 201-216`, `home-designs.service.ts:116, 158-162`, `sample-requests.service.ts:99, 198-203`, `account-deletion.service.ts:231-247`, and `projects.service.ts:306-307, 457`.

All transactions touching multiple lockable entities MUST follow one globally acyclic total order:

$$\text{buildings} \;\longrightarrow\; \text{homes (sorted UUID order)} \;\longrightarrow\; \text{users (user-lock / } \texttt{assertRoomCreate}\text{)} \;\longrightarrow\; \text{projects} \;\longrightarrow\; \text{child rows}$$

Concrete enforcement in PR A:

1. **`POST /rooms/*` with `targetHomeId`:** Lock `homes` (`FOR NO KEY UPDATE` on `targetHomeId`), verify `live > 0` (else `404`) and `live < HOME_LIMITS.rooms` (else `422`), **before** calling `entitlements.assertRoomCreate(userId, tx)` (`users` lock).
2. **`POST /rooms/*` with `targetProjectId`:** Call `entitlements.assertRoomCreate(userId, tx)` (`users` lock) **before** locking `projects` (`FOR NO KEY UPDATE` on `targetProjectId`), then verify `MAX_PROJECT_HOMES = 10` (`409 PROJECT_HOME_LIMIT`), create the room + brand-new single-room `Home` (new row, no lock needed), and insert `ProjectHome`. (Matches `SampleRequestsService` and `AccountDeletionService` `users → projects` order — zero deadlock!)
3. **`ProjectsService.linkHome` (`apps/api/src/projects/projects.service.ts:306-307`):** Flip the two lock statements to lock `homes` (`FOR SHARE`) **before** `projects` (`FOR NO KEY UPDATE`), eliminating the pre-existing 3-way lock cycle (`homes → users → projects → homes`). Both foreign/missing IDs still answer `404 NOT_FOUND`.
4. **`ProjectsService.unlinkHome` (`apps/api/src/projects/projects.service.ts:341-348`):** Take `homes` (`FOR SHARE`) before `projects` (`FOR NO KEY UPDATE`) when the home exists, closing the race where a concurrent `unlinkHome` detaches `target` while a same-project `moveSpace` is running (SF6).

### 3.4 Non-overlapping default placement geometry (SF4)

Shared pure helper (`nextSpacePoseOnLevel(levelSpaces, levelElevation, incomingPolygon)`) in `packages/scene-engine` (or `homes.rules.ts` using `spaceToHome` from `@keyif/scene-schema`):

1. Filter `levelSpaces` to spaces that are **live**, **`placed === true`**, and have a valid polygon (`floorPolygon.length >= 3`).
2. If no such placed space exists on the target level (e.g., first room on a brand-new `1. kat`), return `{ x: 0, z: 0, rotationY: 0 }`.
3. Otherwise, transform every vertex `v` of every placed space into the home frame via `spaceToHome(space, levelElevation, v)` (handling arbitrary `rotationY !== 0`), and compute `maxX` and `minZ` across all transformed vertices.
4. Compute `incomingMinX` and `incomingMinZ` of `incomingPolygon` (always `0, 0` for newly created rooms re-anchored by `buildDocument`, and safe for any moved legacy room).
5. Place at `x = maxX + 0.5 - incomingMinX`, `z = minZ - incomingMinZ`, `rotationY = 0`.
6. Clamp both `x` and `z` into `[-HOME_MAX_OFFSET, HOME_MAX_OFFSET]` (`±10_000 m`, `packages/scene-schema/src/home.ts:16`); if `maxX + 0.5` would exceed `HOME_MAX_OFFSET`, fall back to `{ x: 0, z: 0, rotationY: 0 }`.

### 3.5 Desktop Web UX flows

#### A. `/projects/:id` (`HomesCard` in `apps/web/src/pages/ProjectPage.tsx`)
1. Add **`+ Yeni oda / ev oluştur`** in `HomesCard` (links to `/rooms/new/configurator?projectId=:projectId`, with a secondary link to `/rooms/new/templates?projectId=:projectId`). Disabled with an explanatory hint when `project.homes.length >= 10` (`MAX_PROJECT_HOMES`).
2. Inside each linked home card, add **`+ Oda ekle`** linking to `/homes/:homeId?addRoom=1` (or `/rooms/new/configurator?homeId=:homeId&returnProjectId=:projectId` — note SF5: when a `homeId` is present, the configurator sends **only `targetHomeId`** to the API, never both `targetHomeId` and `targetProjectId`!).
3. Keep the existing "Mevcut evi bağla" dropdown for attaching standalone homes (e.g., LiDAR scans).

#### B. `/homes/:id` (`HomeDetailPage.tsx`, addressing SF3)
1. **Header actions (visible in ALL views — `Genel bakış`, `Plan`, and `3B`):**
   - **`+ Oda ekle`** button (disabled when `home.spaces.length >= 30` with a hint): opens `HomeAddRoomDialog` with two tabs:
     - *Yeni oda çiz / şablondan seç:* choose target level (defaults to active level; in `overview`, defaults to `stage.levelId ?? levelId`), optional `kind` and `roomType`, then navigate to `/rooms/new/configurator?homeId=:id&levelId=:levelId...` (or `/rooms/new/templates?...`).
     - *Mevcut odayı bu eve taşı:* lists eligible single-room homes (`spaceCount === 1`, `id !== home.id`, `buildingId == null`, and `projectId == null || projectId === home.project?.id`). If the chosen source home belongs to the same project or may hold `HomeDesign` sets, show a brief inline note that its designs will move as standalone designs. Submitting calls `POST /homes/:id/spaces/move` with `{ roomId, levelId, autoPlace: true, baseUpdatedAt }`, invalidates `['homes']`, `['rooms']`, and `['projects']`, switches to `Plan` on `levelId`, and opens `HomePlacementPanel` with the moved space pre-selected.
   - **`Katlar` / `+ Kat ekle`** button (accessible from the top action bar even when `view === 'overview'` or `levels.length === 1`, disabled at 20 levels): opens `HomeLevelDialog` to add a level (`POST /homes/:id/levels`, default elevation `maxElevation + 3.0` m, supports negative basement elevations), edit an existing level's name/elevation/stacking order (`PATCH /homes/:id/levels/:levelId`), or delete an empty level (`DELETE /homes/:id/levels/:levelId` when 0 live rooms and `levels.length > 1`, inline confirmation, warning if `home.buildingUnit !== null`).
2. **URL parameter lifecycle (`?view=plan&placeSpace=:spaceId`, `?addRoom=1`):**
   - Consume `placeSpace` only once `home.spaces` actually contains that `spaceId` (accounting for `useHome`'s `staleTime: 60_000` and post-mutation refetch).
   - Switch `pickedView` to `'plan'`, `picked` (`levelId`) to the target space's `levelId` (never leave the user on a different floor!), select `spaceId`, open `placing = true`, and immediately strip `placeSpace` / `addRoom` via `setSearchParams(..., { replace: true })` so closing the dialog or reloading does not re-trigger it.
3. **Selected room side panel (`home-room-panel`):**
   - Compact controls saving via `PATCH /homes/:id/spaces/:spaceId` (`baseUpdatedAt`): `kind` (`ROOM`, `CORRIDOR`, `STAIR_HALL`, `OUTDOOR`, `OTHER`), `roomType` (nullable; selecting `TERRACE`/`GARDEN` auto-sets `kind = 'OUTDOOR'`), and `levelId` (shown when `levels.length >= 2`).
   - List of the selected space's `DOOR` / `OPENING` connections (showing target room name or "Dış giriş", plus a `stale` badge when stale) with an inline delete action (`DELETE /homes/:id/connections/:connectionId`).

#### C. Single-room door connections in `HomePlacementPanel` (PR D — Blocker B3 fix)
Because `blockDoorSnap` / `blockDoorResidual` (`packages/scene-engine/src/blockDoorSnap.ts`) require `sessionPose !== null` (capture blocks only), PR D introduces dedicated, cleanly specified single-room door linking:
1. **New pure engine helper in `packages/scene-engine` (`singleRoomDoorSnap.ts`):**
   - Given the current `drawn.home.spaces` (including unsaved poses in `draft`!), a fixed reference `(spaceAId, openingAId)`, a moving `(spaceBId, openingBId)` on the same level, and desired wall-gap thickness `gapM` (default `PLACEMENT_ALIGN_BAND_MIN = 0.11 m`, or the selected wall-thickness chip): computes the exact rigid pose `(x, z, rotationY)` for `spaceB` that aligns opening B opposite opening A at distance `gapM` (reusing the same geometric math and `DOOR_MATCH` width tolerance as `blockDoorSnap`, without requiring `sessionPose`).
2. **Eligibility filtering:** Filter `doorPick.eligible` to exclude openings already referenced in `home.connections` (preventing `409 OPENING_IN_USE`) and openings on other levels.
3. **Multi-link & zero-move save semantics:**
   - Track `pendingDoorLinks: DoorLink[]` (array, not a single `DoorLink | null`) in single-room layout mode; deduplicate by opening ID and allow adding an exterior entrance (`spaceBId: null`).
   - Include `pendingDoorLinks.length > 0` in `dirty` (`const dirty = moved.length > 0 || pendingDoorLinks.length > 0`) so linking doors between two already-positioned rooms enables `Kaydet`.
   - Validate each pending link against the final `draft` poses before save using the link's own chosen `gapM` (or a realistic wall-thickness band `0.05..0.60 m`, NOT hardcoded `0.11 m` so thick-wall chips are never silently dropped!).
   - On save: if `moved.length > 0`, first `PUT /homes/:id/placements` and capture the returned `HomeDetail` (with its bumped `updatedAt`); then persist each `pendingDoorLinks` entry via `POST /homes/:id/connections` (`kind: 'DOOR'`, passing no stale pre-placement `baseUpdatedAt` or chaining the latest `updatedAt`). Reuse block mode's partial-failure retry UI (`saved: { links, failed }`) if any connection call fails after placements succeeded, instead of calling `onClose()` blindly.

#### D. `/rooms/new`, `/rooms/new/configurator`, `/rooms/new/templates` (SF5 & SF6 fixes)
- Forward `homeId`, `levelId`, `projectId`, `returnProjectId`, `kind`, and `roomType` in `RoomNewPage.tsx` `carry` (alongside `place` and `compose`).
- Show a top destination banner when `homeId` or `projectId` is present; if `useHome(homeId)` or `useProject(projectId)` returns **`400` or `404`** (malformed UUID or foreign/deleted target), show an error alert and **disable Save** instead of silently creating a standalone room!
- Compute `back` from context (`homeId` → `/homes/:homeId`, `projectId` → `/projects/:projectId`, else `/rooms/new`).
- When creating with `targetHomeId` or `targetProjectId` (under Q3), **bypass `useNewRoomDesign.openDesign`** (do not consume a Design quota unit!) and navigate directly to `/homes/:homeId?view=plan&placeSpace=:spaceId` (for `targetHomeId`) or `/homes/:newHomeId` (for `targetProjectId`).
- Extend `useRoomMutation` (`apps/web/src/rooms/rooms.api.ts:139-144`) to also invalidate `['projects']` whenever a room is created/updated/deleted.
- Extend `RoomDraft` (`apps/web/src/rooms/roomDraft.ts`) with optional destination fields (validated in `isRoomDraft`). If a quota-refused draft saved for destination A is found when the user opens destination B, show a prompt ("Önceki taslak başka bir ev için kaydedildi — sıfırla veya önceki hedefe dön") rather than silently redirecting the save.

---

## 4. Files to touch & what NOT to touch

### Planned files (split across reviewable PRs in §5)

- **Shared engine (`packages/scene-engine`):**
  - `packages/scene-engine/src/singleRoomDoorSnap.ts` (PR D) — pure single-room door-snap helper & tests.
- **API (`apps/api`):**
  - `apps/api/src/homes/homes.service.ts` — `attachRoomToHome(tx, ...)`, `nextSpacePoseOnLevel`, hardened `moveSpace` (`autoPlace`, `SOURCE_HOME_IN_BUILDING`, `SOURCE_HOME_IN_OTHER_PROJECT`, same-project `projectHome` cleanup), connection/elevation guards on `updateSpace` & `updateLevel`, `projectId`/`buildingId` on `list`.
  - `apps/api/src/homes/dto/home.dto.ts`, `apps/api/src/homes/dto/home.response.ts` — `autoPlace` on `MoveSpaceDto`; `projectId`, `buildingId` on `HomeSummaryResponse`.
  - `apps/api/src/rooms/dto/room.dto.ts`, `apps/api/src/rooms/rooms.service.ts` — optional `targetHomeId`, `targetLevelId`, `targetProjectId`, `kind`, `roomType` on create DTOs + atomic lock-ordered creation.
  - `apps/api/src/projects/projects.service.ts` — align `linkHome` & `unlinkHome` lock order to `homes (FOR SHARE) → projects (FOR NO KEY UPDATE)`.
  - `packages/api-client/` — regenerate OpenAPI client (`pnpm --filter @keyif/api-client check`).
- **Web (`apps/web`):**
  - `apps/web/src/rooms/homes.api.ts` — `moveSpaceToHome`, `addHomeLevel`, `updateHomeLevel`, `removeHomeLevel`, `roomType` on `updateSpace`, `removeHomeConnection`, optional `projectId`/`buildingId` on `HomeSummary`.
  - `apps/web/src/rooms/rooms.api.ts` — destination payload fields + `['projects']` invalidation.
  - `apps/web/src/rooms/roomDraft.ts`, `apps/web/src/rooms/useNewRoomDesign.tsx` — destination draft fields & contextual back link.
  - `apps/web/src/rooms/HomeAddRoomDialog.tsx` (new), `apps/web/src/rooms/HomeLevelDialog.tsx` (new).
  - `apps/web/src/pages/HomeDetailPage.tsx`, `apps/web/src/pages/ProjectPage.tsx`, `apps/web/src/pages/RoomNewPage.tsx`, `apps/web/src/pages/RoomConfiguratorPage.tsx`, `apps/web/src/pages/RoomTemplatesPage.tsx`.
  - `apps/web/src/rooms/HomePlacementPanel.tsx` (PR D).
  - `apps/web/src/i18n/locales/{tr,en}.json`.

### What NOT to touch

- **`packages/scene-schema/`** — `RoomDocument` and `SceneDocument` stay untouched (no schema version bump).
- **Database schema (`apps/api/prisma/schema.prisma`)** — **zero DB migration needed.**
- **Mobile capture endpoints (`POST /homes/capture/*`, `PUT /homes/:id/capture-blocks/*`)** — unchanged.
- **3D room editor (`apps/web/src/editor/*`)** — unchanged.
- **Public share routes (`/share/project/:token`, `/share/:token`)** — unchanged.

---

## 5. Phased delivery plan (reviewable slices)

| Slice | Scope | API / Migration | Dependencies |
| --- | --- | --- | --- |
| **PR A — API safety, lock order & atomic destination** | Global `homes → users → projects` lock-order alignment (`ProjectsService.linkHome`/`unlinkHome`, `RoomsService.create`); harden `moveSpace` (`SOURCE_HOME_IN_BUILDING`, `SOURCE_HOME_IN_OTHER_PROJECT`, optional `autoPlace`, keep omitted pose backwards-compatible); connection/elevation guards on `updateSpace`/`updateLevel`; additive `targetHomeId`/`targetLevelId`/`targetProjectId`/`kind`/`roomType` on `POST /rooms/{rect,polygon,from-template}`; additive `projectId`/`buildingId` on `GET /homes`; regenerate `@keyif/api-client`; API e2e + unit tests (incl. updating `buildings.e2e.ts:259-279`). | API additive only; **no DB migration**. | None |
| **PR B — Desktop Home management (`/homes/:id`)** | Web `homes.api.ts` + `rooms.api.ts` + `roomDraft.ts`; `HomeAddRoomDialog` (create into home OR move single-room home with `autoPlace: true`); `HomeLevelDialog` (add/edit/reorder/delete levels accessible from all views); room panel `kind`/`roomType`/`levelId` & connection list/delete; configurator/template `?homeId=&levelId=` banner, 400/404 guard & return-to-plan placement flow; unit + browser smoke tests. | Uses PR A. | PR A |
| **PR C — Project-originated creation (`/projects/:id`)** | `HomesCard` `+ Yeni oda / ev oluştur` & per-home `+ Oda ekle`; `RoomNewPage` param forwarding; configurator/template `?projectId=` banner & auto-link; `['projects']` invalidation; unit + browser smoke tests. | Uses PR A `targetProjectId`. | PR A |
| **PR D — Desktop single-room door connections** | Pure `singleRoomDoorSnap.ts` in `packages/scene-engine`; enable `Kapı eşleştir` (multi-link, zero-move save, already-used opening filter, thickness-band tolerance, partial-failure retry) & exterior entrance in `HomePlacementPanel`; unit + browser smoke tests. | Uses existing `POST/DELETE /homes/:id/connections`. | PR B |

---

## 6. Test plan

- **API e2e & unit (`apps/api`):**
  - `POST /rooms/{rect,polygon,from-template}` with `targetHomeId` (+ `targetLevelId`, `kind`, `roomType`): inserts into target home at non-overlapping pose (tested with empty level, rotated existing room `rotationY = π/4`, `placed: false` ignored), enforces `HOME_LIMIT` (30), enforces `assertRoomCreate`, enforces `TERRACE`/`GARDEN` → `OUTDOOR`, rejects `targetHomeId` with 0 live spaces (`404`), rejects foreign `targetHomeId`/`targetLevelId` (`404`), rejects `targetLevelId` without `targetHomeId` (`400`) and both `targetHomeId` + `targetProjectId` (`400`).
  - `POST /rooms/rect` with `targetProjectId`: atomically creates 1-room home + `ProjectHome`; works for downgraded Pro user owning the project; enforces `MAX_PROJECT_HOMES = 10` (`409 PROJECT_HOME_LIMIT`, rolls back room creation & quota); rejects foreign `targetProjectId` (`404`).
  - `POST /homes/:id/spaces/move`: preserves `{ x: 0, z: 0, placed: false }` when pose & `autoPlace` omitted; `autoPlace: true` places non-overlapping and rejects combined `autoPlace` + `x`; rejects `source` in a `BuildingUnit` (`409 SOURCE_HOME_IN_BUILDING`); rejects `source` in a different project (`409 SOURCE_HOME_IN_OTHER_PROJECT` with `details: { projectId, projectName }`); allows same-project move and removes redundant `ProjectHome`; updates `buildings.e2e.ts:259-279` + `homes.service.spec.ts:568-576`.
  - `PATCH /spaces/:spaceId` & `PATCH /levels/:levelId` connection/stair guards (`409 SPACE_HAS_CONNECTIONS`, `409 STAIR_FLOOR_HEIGHT`).
  - Lock-order concurrency test: parallel `createRect(targetProjectId)` + `createRect(targetHomeId)` + `linkHome` + `unlinkHome` + `moveSpace` + `sampleRequest` never deadlocks (`40P01`).
- **Engine unit (`packages/scene-engine`):**
  - `singleRoomDoorSnap.ts`: aligns straight & rotated rooms with wall-gap thickness, rejects incompatible door widths / cross-level pairs, preserves exact distances.
- **Web unit (Vitest):**
  - `HomeDetailPage`: add/move room modal (filters multi-room, building-unit, and other-project homes), level CRUD (`409 LEVEL_NOT_EMPTY`, `409 LAST_LEVEL`, `409 HOME_CHANGED`, building-unit warning), room panel `kind`/`roomType`/`levelId`, URL param consumption (`?view=plan&placeSpace=` switching to the space's level and stripping params).
  - `ProjectPage`: `+ Yeni oda / ev oluştur`, disabled at 10-home cap, per-home `+ Oda ekle`.
  - `RoomConfiguratorPage` / `RoomTemplatesPage` / `RoomNewPage`: destination banner, `400`/`404` invalid target disables Save, bypasses `openDesign` on destination flow, `roomDraft` destination conflict prompt, `['projects']` invalidation.
  - `HomePlacementPanel` (PR D): multi-link single-room door matching, zero-move save enabled, already-used openings excluded, partial-failure retry UI.
- **Pre-merge browser smoke test (`1280×720` + `390×844`):**
  - End-to-end designer journey: create client project → create Salon (new home auto-linked to project) → add Mutfak into same home → position Mutfak beside Salon in 2D plan and link their doors → add `1. kat` (+3.0 m) + Yatak Odası + Merdiven Holü (`STAIR_HALL`) → verify whole-flat area table, 3D Dollhouse on both levels, and multi-level PDF/DXF survey export.

---

## 7. Open decisions for Ulaş (owner sign-off required before implementation)

| # | Question | Recommendation | Status |
| --- | --- | --- | --- |
| **Q1** | Should creating a room into a home/project use **atomic server-side destination fields** (`targetHomeId`/`targetProjectId` on `POST /rooms/{rect,polygon,from-template}`, Option A) or 2-step client orchestration on existing endpoints (Option B)? | **Option A (atomic server-side)** — prevents orphan single-room homes and quota leaks on partial failure; zero DB migration needed. | Open |
| **Q2** | When moving a single-room home (`POST /homes/:id/spaces/move`) into another home, `source`'s `HomeDesign` sets are soft-deleted while its member `Design`s survive as standalone designs on `target` (note: `ProjectPresentation` and `ProjectQuoteRequest` are FK-less self-contained snapshots and are unaffected). Should the API **allow the move** with an inline UI warning when `source` has `HomeDesign` sets, or **refuse** with `409 SOURCE_HOME_HAS_SETS`? | **Allow with inline UI warning** in `HomeAddRoomDialog` (designs themselves are never lost; matches `HomeDesignsService.remove` permissiveness). | Open |
| **Q3** | After creating a room from `/projects/:id` (new home) or `/homes/:id` (add room into existing home), where should Save navigate (and skip creating an automatic `Design` so design quota is not consumed prematurely)? | Adding to an existing home → **`/homes/:homeId?view=plan&placeSpace=:spaceId`** (immediately position on the 2D plan, skipping `POST /designs`). Creating a brand-new home from `/projects/:id` → **`/homes/:newHomeId`** (so the designer can either add more rooms to build a 3+1 or click "Editörde aç"). | Open |
| **Q4** | Should desktop multi-room `Home` assembly (`+ Oda ekle`, `+ Kat ekle`, move single-room home) be available to **all signed-in users** (matching iPhone multi-room capture & `HomeDetailPage`) or gated behind `proTools`? | **Available to all signed-in users** on `/homes/:id` (subject to existing room quotas), while `/projects/:id` creation shortcuts naturally live inside the Pro-gated client projects workflow. | Open |
| **Q5** | Should PR B–D ship behind a web feature flag (e.g., `VITE_DESKTOP_MULTIROOM`) or directly on? | **No flag needed** for PR A (additive backward-compatible API); optional `VITE_DESKTOP_MULTIROOM` for PR B–D if staged rollout is desired, otherwise ship directly once smoke-tested. | Open |
| **Q6** | When `PATCH /homes/:id/spaces/:spaceId` moves a room to another `levelId` or `PATCH /homes/:id/levels/:levelId` changes `elevation` in a way that invalidates existing `DOOR`/`OPENING` or `STAIR` connections, should the API **refuse with `409`** (`SPACE_HAS_CONNECTIONS` / `STAIR_FLOOR_HEIGHT`, asking the user to remove/update connections first) or auto-delete/mark them `stale`? | **Refuse with `409`** — explicit, prevents silent loss of authored stairs or door links, and gives a clear recovery path in the UI. | Open |

# P3-7 — Home-wide design: several rooms or a whole home together

Status: spec, rev 1 (2026-11-15), for architect review. Phase P3-7 of [P3-00-vision.md](P3-00-vision.md) §8. Decisions it must honour (vision §9): all scopes are
supported (one room, several rooms, a whole home with every room on every floor, decision 1); room designs stay editable at every scope and the villa and
building views are display only; the RoomPlan window owns the multi-room web editor (decision 5); performance §4 (room view loads full models only for that room and
the rooms visible through its doors; level view shows items as proxies; data is stored and fetched per space). Constraint of this window: `apps/web/src/editor/editor.store.ts`
belongs to the editor team and is NOT changed. Code is cited by file and function; nothing was run (§10).

## 0. Verdict
Recommendation: **option A, "a named set of per-room designs"** (a `HomeDesign` groups ordinary `Design` rows, one per room), with option C (the derived "latest design of
each room" view that `GET /homes/:id/contents` already gives) as its degenerate form for homes that have no set. No scene format change, no store change; the new work is a
grouping table, a quota unit, slim read endpoints, one bulk-write endpoint, and web pages beside the single-room editor.

## 1. What the code says today (verified by reading; premises of the brief that it contradicts are marked **!**)
| Topic | Fact | Where |
|---|---|---|
| Design row | `Design { roomId, homeId?, name, scene Json, schemaVersion, version Int, itemCount, thumbnailUrl, deletedAt }`; `homeId` is the room's home, denormalised, rewritten by `moveSpace` (`tx.design.updateMany({roomId}, {homeId})`) | `schema.prisma` `Design`, `homes.service.ts` `moveSpace` |
| **!** Versions | There is **no version history**: no `DesignVersion` model. `version` is a counter used for compare-and-set (`save`: `updateMany where id, version = baseVersion`, else 409 `VERSION_CONFLICT`); the row holds only the latest scene. A set therefore cannot "pin a version" of content | `designs.service.ts` `save` |
| Quotas | `entitlementsOf`: `designs.used = db.design.count({userId, deletedAt: null})` against `plan.designQuota` (free 3, premium 30); `design.place` checks the item count of ONE design against `placementQuota` (free 100, premium 200); `assertUser('design.create')` runs in `create` and `duplicate`. Rooms already count homes: `countRoomUnits`, cap 30 rooms per home (`HOME_LIMITS.rooms`) | `entitlements.service.ts`, `bootstrap/plans.ts`, `P3-quota-home.md` |
| Scene | `SceneDocument { schemaVersion, roomId, items (PlacedItem[]), capturedEdits (<=150), floor, defaultWall, walls, ceiling, baseboard, openings, structureFinishes, curtainRails, kitchenRuns, compositions, designZones (LV-8, <=160, capabilities `design-zones-v1`, `design-walls-v1`, `design-openings-v1`), lighting }`. `roomId` is one room; `save` refuses another (`SCENE_ROOM_MISMATCH`); `MAX_SCENE_ITEMS = 400` per design; `wallIndex` and kitchen-run wall refs are room-local; `effectiveRoom(room, scene)` merges the layer of ONE room | `scene-schema/src/index.ts`, `designs.service.ts` `assertItemCount`, `scene-engine/effectiveRoom.ts` |
| **!** Body limit | `DEFAULT_BODY_LIMIT` is 100 kB; only `PUT /designs/:id` and `POST /designs/:id/check` (regex `DESIGN_ROUTE`) get `DESIGN_BODY_LIMIT` (192 kB). Every new home or set endpoint is under 100 kB, so it must carry operations and ids, never scenes | `body-parsers.ts` |
| Save pipeline | One save = parse, 1 cm snap, capability and feature checks, one catalogue load (`catalogFor`), CONFIG/COMPOSITION checks, `assertProductRules`, `design.place` quota, `evaluate` (validation + `CostSummary`), room row `FOR SHARE` with re-validation, CAS write, PLACE events | `designs.service.ts` `save` |
| List | `GET /designs` (`listMine`) returns every design **with its scene**; `useOpenRoom` loads it whole to find the latest design of a room | `designs.service.ts`, `rooms/useOpenRoom.tsx` |
| Web editor | Route `/editor/:designId` (`router.tsx`: `EmbedHost`, `CommerceOnly`, `RequireAuth`) renders `EditorPage` (`useDesign`, `useRoom`, `fetchProductsBatch`, `store.load`, 10 s autosave, `runSave`, `flushDesignSave` set on the store) and `EditorShell` (chrome). `useEditorStore` is ONE singleton: `designId, roomId, room, scene, version, past[], future[]` | `editor/EditorPage.tsx`, `EditorShell.tsx`, `editor.store.ts`, `editor.api.ts` |
| Undo | `past/future: SceneDocument[]` of the one open design; `commit()` pushes; `markSaved` keeps them; nothing is shared between designs | `editor.store.ts` |
| 3D | `three/Viewport.tsx` (R3F) with `RoomShell`, `PlacedItemMesh`, `CameraRig`; `three/HomeStairsLayer.tsx` + `useEditorHomeStairs.ts` is the one precedent of read-only home content inside the editor: `useHome` fetched inside the editor, a group placed by `view.frame`, raycast disabled, mounted at `Viewport.tsx:189` (added by commit `0333543b`, P3-6i-2, this branch) | `editor/three/` |
| Phone | `apps/mobile/src/app/editor/[designId].tsx` loads `${WEB}/editor/<designId>?...` in a WebView (`editorUrl`, `isValidDesignId`); `EmbedHost` blocks every navigation outside `/editor/*` and posts it as `nav`; the host maps it with `mapWebPathToRoute` (unknown paths close the editor). Messages: `protocol.ts` in web and `apps/mobile/src/editor/protocol.ts` (kept equal by `protocolParity.test.ts`); `placePending` is honoured only for the page's own `designId` | `embed/EmbedHost.tsx`, `embed/protocol.ts` |
| AI | `POST /designs/:id/ai/propose` targets one design (`designs.owned`, then `roomDocument(design.roomId)`); `accept` is by `requestKey`; each proposal consumes `aiAllowanceRemaining` | `ai/propose/propose.service.ts`, `entitlements.service.ts` |
| Share | `DesignShare` (token hash, per design) and `DesignCopyInvite` (copies a room + design into another account). `toPublicRoom` publishes the room's floor polygon, openings, walls | `sharing.service.ts`, `sharing.views.ts` |
| Product list | No cart exists. The list is `CostSummary` (`lines`, `surfaceLines`, `configuredLines`, `runLines`, `vendors`, `total`, `unpriced`) of ONE design, computed by `evaluate`; the vendor contact is a thread with `attachedDesignId` (`messaging.service.ts`). Surface lines round packs per room (`packs`, `packM2`) | `scene-engine/cost.ts` |
| Contents | `GET /homes/:id/contents?levelId=`: boxes of scanned objects after the **latest** design's `capturedEdits` (latest = `ORDER BY updated_at DESC` per room, `readContentsSpaces`); ETag over rooms and those designs (`contentsEtag`, `CONTENTS_ETAG_VERSION = 'v1'`); cap `HOME_BOXES_MAX = 400` per level; wire `{i,c,x,y,z,w,d,h,r,k}` with `y` the box bottom; capability `home-contents@1` | `homes/homes.contents.ts`, `scene-engine/homeBoxes.ts` |
| Bounds without GLB | `Product.width/depth/height` are non-null metres (fixed per product); `Asset3D.bounds*` and `triangleCount` are nullable measured values; a stretched item (`params`) or configured module (`config`) has its own size through `effectiveProduct` / `itemDims`; kitchen-run poses are stored already normalised | `schema.prisma`, `scene-engine/itemDims.ts` |
| **!** Doors | There is no `homeDoors` in the engine: capture-time matching is `apps/mobile/src/capture/homeDoors.ts`, thresholds `DOOR_MATCH` / `WIDTH_MISMATCH` in `scene-engine/blockDoorSnap.ts`. The stored result is `HomeConnection { kind DOOR/OPENING/STAIR/RAMP/LIFT, spaceAId, spaceBId?, openingAId/BId, stale, source }`. Doors on interior walls are not matched yet (P3-2g-d not built), so portals are incomplete. `sharedWalls()` (`scene-engine/sharedWalls.ts`) gives wall bodies and cut openings between rooms | `schema.prisma`, `P3-open-items.md` |
| Lifecycle | `RoomsService.remove` soft-deletes the room's designs (home lock first); `afterRoomDeleted` soft-deletes the home with its last room; P3-4d merge refuses a room that has a design WITH items (`ROOM_HAS_DESIGN`, `merge.rules.ts`; owner 2026-11-15: empty designs go with the merge); account deletion soft-deletes rooms and designs, then cascades after the 30-day shell (`account-deletion.service.ts`) | listed files |

## 2. What a "home design" is
### 2.1 Options
| Criterion | A. Set of per-room designs (`HomeDesign` groups `Design` rows) | B. One scene spanning rooms (items in the home frame) | C. Per-room designs + derived view only |
|---|---|---|---|
| Editor ownership | No store or scene change: each room is edited by the existing editor on its own design | Impossible without the store: `useEditorStore` holds one `roomId`/`scene`; `SCENE_ROOM_MISMATCH`, `effectiveRoom`, run and `wallIndex` refs are one room | None |
| 192 kB / 400 items | Per room, as today (vision §4) | One body for 17 rooms: over 192 kB, and 400 items for the whole home | Per room |
| Quotas | Needs the unit rule of §6.3 (17 rooms are 17 designs today) | One design, but one 200-item cap for a whole home: a quota rewrite | Unchanged (but no home object to count) |
| Undo | Per open room, as today; a bulk write has its own inverse (§5.2) | One stack for all rooms: huge snapshots in `past[]` | Per room |
| Sharing, privacy | Owner-only by default; a member keeps its existing single-room share | One link exposes the plan of the home | Same as A |
| AI proposals | N ordinary per-design proposals (§5.4) | A new multi-room prompt; the AI window rewrites | Per design |
| List and totals | A set has an id, so list and total are stable | Natural | No set, no stable total: "latest by `updated_at`" flips when ANY design is saved or duplicated |
| Variants ("yaz ve kış") | Duplicate the N designs into a second set (`duplicate` exists per design) | Copy one scene | Impossible (nothing to name) |
| Room added later, merged, deleted | Row-level and local (§6.4) | Items must be re-framed or orphaned | Automatic |
| Buildings (P3-8) | Sets belong to a home (a unit); buildings stay display only | Not applicable | Same as A |
**Recommendation: A**, built so that C is what a home without a set shows. B is rejected on code evidence, not taste (cells above). Cost of A: a new table, a quota rule, one more
object in the API, and the user must understand "set" (UI word: "Ev tasarımı").

### 2.2 Shape of A
- `HomeDesign { id, userId, homeId, name, createdAt, updatedAt, deletedAt }`. A design belongs to at most ONE set: nullable `Design.homeDesignId`. A partial unique index
  `(home_design_id, room_id) WHERE deleted_at IS NULL AND home_design_id IS NOT NULL` gives at most one live member per room.
- **Membership is by `designId`, not by version.** (Corrects the brief: no history exists.) `Design.version` is only used (a) as the write base of a bulk operation and (b) to show
  "changed since you looked" in the UI. If the owner later wants frozen snapshots ("winter as it was on 1 March") that is a new table (`DesignSnapshot`: design id,
  version, scene, ~192 kB each) and a quota cost; it is not in P3-7. Variants are separate sets made by copying (§5.5).
- Scope is a selection, not an object: single room = a plain `Design` with no set (unchanged); several rooms or a whole home = a set whose UI selection is `?rooms=a,b`
  or `?level=` in the URL. A set has members only for rooms the user touched; the others show the scan (option C) until "Tasarla" creates the member (lazily, §6.2).
- The active set of a home is the one with the newest member `updated_at` unless `?set=` says otherwise; no `Home` column.

## 3. Where the multi-room mode lives (editor ownership)
The single-room editor consists of: `apps/web/src/editor/EditorPage.tsx` (route component, load, autosave, `runSave`, share dialog), `EditorShell.tsx` (all chrome),
`editor.store.ts` (singleton state, `commit`, `past/future`, `load`, `markSaved`), `editor.api.ts` (`useDesign`, `useRoom`, `useSaveDesign`, `fetchProductsBatch`), `three/*`
(`Viewport`, `RoomShell`, `PlacedItemMesh`, `CameraRig`, `HomeStairsLayer`), `FloorPlanView.tsx`, `sheets/*`, `chrome/*`, `designZones|designWalls|designOpenings/*`, and the
route `/editor/:designId` in `router.tsx`. Because the store is a singleton, "multi-room editing" can only mean **switching which one design the store holds**, never N stores.
- **Beside it (this window, no editor-team files):** new `apps/web/src/homeDesign/` (pages, hooks, API client, level stage with proxies) and `scene-engine/src/homePortals.ts`
  and `homeDesignBoxes.ts` (pure). Route `/editor/home/:homeDesignId`, wrapped like the editor route. It must start with `/editor/`, because `EmbedHost`'s blocker only
  lets `/editor/*` through; any other path becomes a `nav` message and closes the editor on the phone.
- **Room switching = navigation** `/editor/:designId?hd=<setId>` (default, no store change): the strip (S5) awaits `flushDesignSave()` (exists today), then navigates; `EditorPage`
  already reloads the store when `designId` changes (`loaded` is `s.designId === designId`). `hd` lives in the URL only; the store never learns about sets.
- **Editor-team touch points** (each needs their agreement, §9): (E1) a chrome slot plus `hd` in `EditorShell`/`EditorPage` for the room strip and a "back to the home" target
  (S5); (E2) one web-to-host message `editor/room {designId}` in BOTH `protocol.ts` copies, because the phone host derives its `designId` from the route and `placePending`
  only matches that id (`protocolParity.test.ts` enforces the pair); (E3) an optional neighbour-proxies layer in `Viewport.tsx`, modelled on `HomeStairsLayer` (S9).
  Slices S1-S4, S6-S8 touch none of them.

## 4. The scopes UI
1. **Choosing rooms.** On the home plan and in the level stage of the overview (P3-3e: `HomeOverview`, `overviewStage.ts`) a "Seç" mode: tap rooms to select, "Bu kat" selects a
   level, "Bütün ev" all placed rooms. The selection is the scope: it feeds the bulk bar (§5.2) and the cost sheet (§5.1). Selection never changes data.
2. **Moving between rooms while editing.** Inside the editor: a room strip (E1) listing the rooms of the active set grouped by level, each with design state ("Henüz tasarım yok",
   item count, unsaved dot for the open one); a tap flushes, then navigates. Neighbour shortcuts from `HomeConnection` ("Mutfağa geç" on a door of the open room) reuse the
   same navigation. A STAIR connection offers the room above or below.
3. **Seeing a neighbour.** Overview room stage (P3-3e, read-only): focused room full, portal rooms next (§7.3), the rest proxies. In the editor v1 shows no neighbour (S9 optional).
4. **Level view with proxies.** Boxes from `homeBoxes` fed by design items: for each item of a member design, size = `itemDims(item, product)` from `Product.width/depth/height`
   (non-null, no GLB needed; stretched and configured items use their own size), pose = item pose through `spaceToHome`, `y` bottom from the anchor. Kind tone from the product
   category. Items and scan boxes share the one level cap (400, largest volume first, `truncated` counted). A scanned object a design hides or replaces (`capturedEdits`) is not drawn.
5. **Whole-home walkthrough.** Zoom, not walking (vision §9, decision 8): outside, level, room, with the existing camera fly (`FLY_MS`); a "Sonraki oda" arrow follows the
   connection graph (doors first, then by plan distance). No new camera mode.

## 5. Cross-room concerns
### 5.1 Product list and total
`GET /home-designs/:id/cost?rooms=` : per member `evaluate` with ONE shared catalogue load over the union of product ids (needs a small extraction in `DesignsService`, §6.5),
then `{ rooms: [{roomId, name, cost}], vendors (merged by vendorId, lines tagged with roomId), total = sum of room totals, unpriced, itemCount }`. Surface packs are rounded per room, so
the sum is an upper bound (two rooms with the same tile buy whole packs twice); a pooled-pack figure is a later refinement, shown as a note. Web: a CostSheet-style sheet by
room and by vendor with CSV export. Inquiry stays per room (`attachedDesignId` is one design); a vendor thread for a whole set needs `Message.attachedHomeDesignId`, out of P3-7.
### 5.2 Finishes on several rooms at once
`POST /home-designs/:id/apply` with `{ op, target: {levelId} | {roomIds}, baseVersions: {designId: version}, ... }`, ops `SET_FLOOR`, `SET_DEFAULT_WALL`, `SET_CEILING`, `SET_BASEBOARD`
(`MaterialRef` as in `SceneDocumentSchema`; `colorHex` needs `material-color-v1`). The body is an operation, never scenes (§1 body limit). Server: one transaction; lock order
**home row `FOR SHARE`, then the set row `FOR UPDATE`, then room rows `FOR SHARE` in id order, then designs by CAS** (the home-first order of `RoomsService.remove`, and `moveSpace`
takes its home lock stronger, so a move or merge waits); members that do not exist yet are created inside it; each target design runs the FULL per-design path
(feature checks, `assertProductRules`, validation) through an extracted `prepareSave` (§6.5). **All or nothing:** any BLOCK or stale `baseVersion` rolls everything back, answering
`409 VERSION_CONFLICT {designIds}` or `400 PLACEMENT_BLOCKED {perRoom}`. Zone floors (`designZones`) keep their own finish and are counted as `zonesKept` in the answer.
Response: new versions and, per room, the previous values of the touched fields (small), so the web keeps an inverse op for "Geri al" (an inverse is itself an `apply` with
`baseVersions`; refused after any further edit). **If the open editor holds one of the targets** the web first awaits `flushDesignSave()` and reloads the design after
the call; otherwise its next autosave is a 409 (`editor.conflict` banner). The op itself is a pure function in `scene-engine/homeDesignOps.ts`, shared with the preview.
### 5.3 Consistency checks (never block a save; INFO or WARN)
(a) roll-up of each member's `validation.issues`; (b) a floor or wall product that differs across an OPENING connection (open plan); (c) a shared door whose two sides carry
different opening finishes or products (`HomeConnection.openingAId/openingBId` into each scene's `openings` / `designOpenings`); (d) members whose room was deleted, moved or merged
(dropped by the lifecycle hooks, listed if a race left one). Computed by `GET /home-designs/:id/issues`; cheap, from the stored scenes.
### 5.4 AI "design the whole home" (interface note only; the AI window owns it)
It is N ordinary `POST /designs/:id/ai/propose` calls, one per member, with one shared brief (style, budget band; budget split by floor area) and `HomeSpace.roomType` per room. P3-7
provides the member design ids (`ensure-member`), the slim set summary, and the per-room apply and approval remain the existing review sheet (suggestions never change existing
items without approval). Cost: N allowance units and N leases; nothing in P3-7 changes `aiAllowanceRemaining`.
### 5.5 Copy and variants
`POST /home-designs/:id/duplicate` copies all members into a new set in one transaction ("(kopya)"), counts as one unit (§6.3), refused at the per-home set cap. A variant is
simply a second set; the "active set" switch picks it. Plan flag `variantsEnabled` already exists for plans; its meaning for sets is an owner decision (open question 1).

## 6. API and schema (all additive)
### 6.1 Migration (one, after `20261117120000_home_space_session_pose`)
1. `CREATE TABLE home_designs (id, user_id FK users CASCADE, home_id FK homes CASCADE, name, created_at, updated_at, deleted_at)` + index `(home_id)`, `(user_id)`.
2. `ALTER TABLE designs ADD COLUMN home_design_id text NULL REFERENCES home_designs(id) ON DELETE SET NULL` + index, + the partial unique index of §2.2 (hand-written, like the
   `home_connections` backstops). No backfill: existing designs stay standalone.
3. No plan column (§6.3). Capability `home-design@1` appended to `CATALOG_CAPABILITIES` (`health/capabilities.ts`); `CONTENTS_ETAG_VERSION` bumps to `v2`.
### 6.2 Endpoints (new module `apps/api/src/home-designs/`; owner only, foreign ids 404; customers only)
- `POST /homes/:id/designs` `{name, adopt: 'LATEST'|'NONE'}`: create (one unit); `LATEST` moves each room's newest standalone design into the set.
- `GET /homes/:id/designs` and `GET /home-designs/:id`: slim (members `{roomId, spaceId, designId, version, itemCount, updatedAt, thumbnailUrl}`, no scenes); `PATCH` rename; `DELETE` soft-deletes the set and its member designs (confirm in UI).
- `PUT /home-designs/:id/members/:roomId`: idempotent ensure (creates the empty design under the space `FOR SHARE`, as `create` does; no extra quota unit).
- `GET /home-designs/:id/contents?levelId=`: scan boxes with that set's `capturedEdits` plus design-item boxes; ETag over the member `id/version/updated_at` (not "latest").
  `GET /homes/:id/contents` stays as is (option C).
- `GET .../cost`, `.../issues`, `POST .../apply`, `POST .../duplicate` as in §5.
### 6.3 Quota (OWNER DECISION, numbers proposed)
Today one 17-room home is 17 designs and its winter copy 34, over the premium limit of 30. Proposal, mirroring `P3-quota-home.md`: **`designs.used` = `COUNT(DISTINCT COALESCE(home_design_id, id))`
over live designs**, i.e. a set is one unit and so is its copy; members per set are bounded by the 30 rooms of a home; at most **5 live sets per home** (proposed). `placementQuota` stays
**per member design** (free 100, premium 200; checked by `design.place` in `save`, unchanged). Free plan: 3 units, so e.g. one set and two loose rooms. A downgrade only blocks new units.
### 6.4 Lifecycle
- Room delete: member soft-deleted with the room (existing `updateMany`); the set survives (P3-0 §3 "a home-level design must not die when one room is deleted").
- Last room deleted: `afterRoomDeleted` also soft-deletes the home's sets.
- `moveSpace`: the same `design.updateMany` also sets `homeDesignId: null` (the room leaves the home, so it leaves the set).
- P3-4d merge: B's empty member goes with B's empty designs; A's member stays; a design with items still blocks (`ROOM_HAS_DESIGN`, unchanged). No code in the merge module beyond the count query.
- Room added later: no member until "Tasarla". Rooms added by later capture appear in the plan as "tasarım yok".
- Account deletion: sets are soft-deleted with the designs in the same step and cascade with the user after the shell (as rooms and designs; unlike buildings, which are hard-deleted at once because they hold no scene).
### 6.5 Concurrency and the API files touched
Per-design CAS (`version`) stays the only write guard of a scene; a set adds no version of its own (nothing but names lives on it). `DesignsService` gets two extractions with
unchanged behaviour: `prepareSave` (steps of `save` up to the transaction) and a catalogue load over several designs. This touches `designs.service.ts` (not an editor-team file; its
owner reviews S4 and S6).

## 7. Performance and portal culling
Budgets are **proposed and unmeasured** (the vision §4 gate does not exist yet, `P3-open-items.md`); S7 includes the measurement (`?perf=1`, `PerfMeter`) before they are binding.
| Scene | Loads | Budget (proposed) |
|---|---|---|
| Home overview / level stage | `contents` for ONE level; no room document, no scene; boxes instanced per room | body <= 60 kB per level, <= 400 boxes (shared cap), 304 on repeat; web >= 50 fps, phone >= 30 fps (Low Power floor) |
| Room stage (read-only) | focused room full GLBs; portal rooms (below) full while inside a triangle budget, else proxies | visible triangles <= 750k web, <= 250k phone, summed from `Asset3D.triangleCount` BEFORE loading GLBs (null counts as the product's category default) |
| Editor | exactly one design, as today | no new load; autosave and 192 kB per design unchanged; one switch = flush + one `load` |
| Set endpoints | slim reads; `cost` one catalogue load | <= 30 members; `cost` p95 < 1.5 s (proposed) |
Never use `listMine` for a home page (it ships every scene); the set endpoints are slim by design.
### 7.3 Portal rules (pure, `homePortals.ts`, input = home detail already loaded: connections, spaces, placements)
R1 focused room F is always full. R2 adjacency = `HomeConnection` of kind DOOR or OPENING with `stale = false`, else a `sharedWalls()` body that carries an opening (fallback while
P3-2g-d is unbuilt). R3 an OPENING connection is a portal always; a DOOR is a portal when its aperture lies in the camera frustum (projected rectangle test), so a closed side room
behind a wall is not loaded. R4 depth 1 only, except chains of OPENING connections (open plan) to depth 2. R5 other levels only through STAIR, RAMP or LIFT with the stair in the frustum.
R6 unplaced spaces (`placed = false`) never. R7 at most 3 full rooms (F + 2 by distance to the camera); all others are proxies; R8 the budget table wins over R3-R7.

## 8. Slices, tests, device steps
| # | Slice | Needs editor team | Parallel with |
|---|---|---|---|
| S1 | Migration, `home-designs` module (create, list, get, rename, delete, ensure-member), `home-design@1`, `contents?homeDesignId` with design-item boxes (`homeDesignBoxes.ts`, ETag v2) | no | start here |
| S2 | Quota unit, lifecycle hooks (`moveSpace`, `afterRoomDeleted`, account deletion, merge count), per-home set cap | no | after S1 |
| S3 | Web `/editor/home/:id`: set list, scope selection, level stage with design proxies, "Tasarla" opening `/editor/:designId?hd=` | no | S4, S7 |
| S4 | Cost sheet and `cost` endpoint (shared catalogue load) | no (API owner) | S3, S7 |
| S5 | Room strip and `hd` in the editor, `editor/room` host message (web + phone, parity test) | **yes (E1, E2)** | after S3 |
| S6 | Bulk `apply` + web dialog + inverse; `prepareSave` extraction | no (API owner) | after S2 |
| S7 | `homePortals.ts`, portal-culled room stage and triangle budget, perf measurement | no | S3, S4 |
| S8 | Duplicate set (variants) and `issues` roll-up | no | after S2 and S4 |
| S9 | Optional neighbour proxies inside the editor Viewport (`HomeStairsLayer` pattern) | **yes (E3)** | last |
Tests. Engine: item-to-box sizes (stretched, configured, run members), cap and ordering, `homePortals` truth tables (open plan, stale connection, unplaced room, stair), `homeDesignOps` pure ops
(incl. zones kept). API (own e2e DB `keyif_*_e2e` only): unit rule of §6.3, unique live member, 409 on stale base, all-or-nothing rollback with a BLOCK in room 3, lock-order deadlock test of `apply`
against a concurrent `save`, `moveSpace` and merge, 404 foreign, ETag moves on member save and not on another set, account deletion. Web: stage and selection state, strip flush-then-navigate with a
save error that stays put, conflict banner after a bulk write. Phone: `protocolParity.test.ts` with the new message. Not run in this task.
Turkish device steps (after S3/S5/S6): 1. Evim'de "Ev tasarımı oluştur", adı "Yaz", son tasarımları al. 2. Bir kata in; kutular ve yerleştirilmiş eşyalar kutu olarak görünsün, dışarıdan görünmesin.
3. Birkaç odayı seç; toplam fiyat odalara ve satıcılara göre dökülsün. 4. Bir odada "Tasarla"; eşya ekle; şeritten başka odaya geç; geri gel, eşya duruyor mu? 5. Kat için aynı parkeyi seç; onayla;
tüm odalarda değişsin; "Geri al" hepsini geri getirsin. 6. Editörde açık olan odayı da kapsayan bir toplu kaplama dene: işlemden önce kayıt yapılmalı, sonra oda yenilenmeli, "başka yerde değişti" uyarısı çıkmamalı. 7. Seti kopyala ("Kış"); iki seti değiştirip karıştırmadığını gör.
8. Kapı yanındaki odaya bak: komşu oda kutu, odaklanınca tam model; `?perf=1` ile kare hızı. 9. Odayı sil: set kalsın. 10. Telefonda aynı akış; oda değişince WebView yeniden yüklenmesin.

## 9. Open questions
**Owner (Turkish, recommendation first, one word):**
1. **Öneri: Bir.** Bir ev tasarım seti (17 odalı ev) kaç tasarım hakkı harcasın, kopyası (Yaz/Kış) kaç? "Bir" = set 1 hak, kopyası 1 hak; "Oda" = oda başına 1 hak (17 oda = 17, kopya 34; ücretli planda 30'u aşar).
2. **Öneri: Hayır.** Bütün ev tasarımı için herkese açık bağlantı olsun mu? (Ev planı kişisel veri; ilk sürümde yalnız sen görürsün, tek oda paylaşımı olduğu gibi kalır.)
3. **Öneri: Oda.** Eşya sınırı (ücretsiz 100, ücretli 200) oda başına mı kalsın, set toplamı mı? "Oda" / "Toplam".
4. **Öneri: Evet.** Toplu kaplama (aynı parke bir kattaki tüm odalara) odalardaki mevcut zemini onay penceresiyle ve tek adımda geri alınır biçimde değiştirsin mi? (Bölge zeminleri korunur.)

**Editor team:** E1 May `EditorShell`/`EditorPage` get a chrome slot and an `hd` query param (URL only, store untouched) for a room strip and "back to the home"? E2 Is navigating `/editor/:designId` to switch rooms,
after `await flushDesignSave()`, a supported flow (state reset, `past/future`, geometry disposal on `load`), and may we rely on `flushDesignSave` resolving the error text or `null`? E3 May `Viewport.tsx` get a second
read-only layer next to `HomeStairsLayer` (S9)? E4 Any plan to let `load()` hold two designs? (If yes, §3 changes.)

## 10. Self-critique and what could not be verified
- Nothing was run: no test, server, database or browser. Everything above is read from code at HEAD of `feature/p3-4-6q`; a few files were read only in part (`editor.store.ts` by grep; the phone editor route and `bridge.ts` top only).
- Budgets and the p95 of §7 are guesses; the gate and measurements do not exist. The triangle sums assume `Asset3D.triangleCount` is filled (nullable in the schema).
- The lock order of `apply` (home `FOR SHARE`, set, rooms, designs) was reasoned from `RoomsService.remove`, `moveSpace` (FOR NO KEY UPDATE) and `save` (room `FOR SHARE`, CAS), not tested; deadlocks with merge are the first thing the architect should challenge.
- The meaning of `PlacedItem.position.y` per anchor (centre or base) for the box `y` was not confirmed; `homeBoxes` expects the bottom. S1 must prove it with a fixture.
- Whether the WebView host reloads or keeps the page when `designId` changes by in-page navigation was not read; E2 assumes a host message is needed, which may be unnecessary if the host only reads the first route.
- Door connections are partial (P3-2g-d unbuilt); R2's `sharedWalls()` fallback was read, not exercised on the Evim fixture.
- The `COUNT(DISTINCT COALESCE(...))` rule will interact with soft-deleted members and with sets that hold zero live designs (a set with no members should count zero); not specified further.
- Riskiest assumptions: (1) a set owning designs exclusively (no sharing of one design by two sets) is acceptable to users who want "same living room in both"; (2) all-or-nothing `apply` will not annoy users when one room has a BLOCK; (3) per-room navigation, not an in-store room switch, is fast enough to feel like one editor.

### Owner answers (2026-11-15, asked in the RoomPlan window)
1. A home design set uses ONE design right; a copy uses one more; at most 5 sets per home; the item cap stays per room.
2. **Public link: YES** ("Evet, bağlantı olsun"; the recommendation was no). See Rev 2 below; this is a new slice, S10, and it does not ship before the
   lawyer has seen the text.
3. Item cap: **per room** (as today; a set has no total cap).
4. Bulk finish: **yes, with a confirmation dialog that lists the rooms, undoable in one step**; zone floors inside a room are kept (§5.2 as written).

The build still waits for the editor team's E1-E4 (S5, S9).

## Rev 2 (2026-11-15): public link for a home design set (slice S10)
This replaces the "Sharing, privacy" row of §2.1 ("owner-only") for sets. Single-design sharing (`DesignShare`) is unchanged.

**What a link exposes.** One link shows the plan of a whole home: every room's polygon, openings, levels, stairs and the placed products. That is more
than a single-room share (`toPublicRoom`) and, with an address or a name next to it, identifies a household. So:

1. **Explicit act, not a default.** A set is private until the owner creates a link. Creating one shows a dialog that states in plain Turkish what becomes
   visible ("evin bütün katlarının planı ve seçili odalardaki ürünler; bağlantıyı bilen herkes görür") and requires a tick; the API stores who, when and the
   text version (a new `ConsentType` value or a row on the share; decided with the architect, see below). No tick, no link.
2. **Owner picks the scope.** Room multi-select, all on by default; a room left out is drawn as an empty outline with no name, items or finishes (the
   outline cannot be dropped without breaking the plan). Outdoor spaces and the exterior (`homes.exterior`) are included only if ticked.
3. **Never in the public payload:** home name, address or location fields, owner name or e-mail, scan photos, raw scan files, capture session ids, internal
   ids of spaces not in scope, scanned furniture boxes of rooms not in scope, the building a home is mapped to. Room names are sent only for rooms in
   scope; a "hide room names" switch sends the room type label instead. A new `toPublicHome` view lists fields by allow-list (not by spreading the row).
4. **Revocation and expiry.** `HomeDesignShare { id, homeDesignId, tokenHash unique, createdById, createdAt, expiresAt?, revokedAt?, scope Json,
   consentVersion }`, same token hashing as `DesignShare`. Default expiry 30 days (owner may choose 7 / 30 / none); revoke is immediate; revoked, expired
   and unknown tokens all answer 404 with the same body. The set's page lists live links with "İptal et".
5. **Automatic revocation.** Deleting the set, the home or the account, and soft-deleting a room in scope, revoke (set, home, account) or shrink
   (room) the link in the same transaction; P3-4d merge of a room in scope drops it from the scope.
6. **Live, not a snapshot.** A link shows the saved state at read time, as `DesignShare` does. The dialog says so. Frozen snapshots stay out (§2.2).
7. **Crawlers and abuse.** `X-Robots-Tag: noindex, nofollow` and `Cache-Control: private, no-store` on the public read; the same throttle as the
   single-design public read (60/min); the token is never logged; no `Referer` leak (`Referrer-Policy: no-referrer` on the public page).
8. **Limits.** At most 3 live links per set. Plan gating follows single-design sharing (no new plan flag unless the owner asks).

**Blocked on (not buildable today):** (a) the lawyer pack sent 2026-11-14 does not cover publishing a home plan by link; the privacy notice and the
dialog text need a clause, so S10 waits for the lawyer's answer; (b) an architect and a security review of this revision (not done; this section is
the orchestrator's draft); (c) S1-S3 (the set itself) and E1-E4. S10 is ordered last: S1..S9 ship owner-only first.

**Tests S10 must carry:** allow-list snapshot of the public payload on the Evim fixture (no name, address, e-mail, session id); a room out of scope has
no items and no name; revoked / expired / unknown all 404 with equal bodies; delete set / home / account revokes; merge and room delete shrink the
scope; throttle; headers.

## Rev 3 (2026-11-16): walking in villas
Owner: walking is wanted in villas (supersedes §4 item 5 "Zoom, not walking" for villas only; flats keep zoom). A villa is a home whose rooms span
two or more levels connected by a stair and that is not a unit of a building. New slice S11 (after S1-S4): first-person walk across rooms of the
home (door portals from `HomeConnection`, stairs as walkable ramps from the stair geometry), reusing the single-room editor's walk controls;
portal culling of §7 applies. Spec detail is written before S11 starts.

## Rev 4 (2026-11-16): architect review of S1-S4 ("ready with changes"); these override the sections above
Verified at `56f08bdd`. Required:
1. **Phone outside S3.** S3 is web only. The phone part of S1-S4 is a native card on `apps/mobile/src/app/homes/[id].tsx`, gated by `home-design@1`
   (`api/serverCapabilities.ts`): set list, the S4 cost sheet, and "Tasarla" = ensure-member, then `router.push('/editor/<memberDesignId>')` (existing
   route). The phone level stage waits for S5. On web `?hd=` is ignored by `EditorPage` (no E1); until S5, browser back is the way back to the set.
2. **Quota (replaces §6.3's COUNT DISTINCT rule; owner: a set = one right).** `designs.used = count(live designs with home_design_id IS NULL) +
   count(live home_designs whose home is live)`. A set is one unit with or without members; ensure-member adds nothing. Create check:
   `used - adoptedStandalone + 1 <= limit`, so `adopt: 'LATEST'` works at a full quota. At most 5 live sets per home.
3. **Lock order.** Create set: home row `FOR NO KEY UPDATE` without bumping `updated_at` (not `HomesService.lock`), then the user lock (`withUserLock`,
   new `assertDesignUnitCreate`), count live sets (cap 5), then adopted designs `FOR NO KEY UPDATE` in id order, re-checked live. Rename, delete,
   ensure-member: home `FOR SHARE`, then the set row `FOR NO KEY UPDATE` (a member insert takes KEY SHARE through the FK; `homes.service.ts:849`),
   then ensure-member continues through `ensureHome`. S6 `apply` also takes the set `FOR NO KEY UPDATE`. (Prevents a 40P01 between ensure-member
   and `RoomsService.remove` of the last room.)
4. **Lifecycle (S2).** `moveSpace` soft-deletes the SOURCE home's sets (not only nulls `homeDesignId`); `sweepUser` soft-deletes sets of the homes it
   deletes; every read and the quota filter on `home.deletedAt IS NULL`; account deletion `homeDesign.updateMany({userId, deletedAt: null},
   {deletedAt: now, name: ''})`. P3-4d merge needs no code change (`bDesignIds` already includes an empty member): drop the "count query" lines of
   §6.4 and §8 S2.
5. **Schema.** Migration after `20261118120000_home_exterior`. Unique `home_designs(id, home_id)` + composite FK `designs(home_design_id, home_id)
   -> home_designs(id, home_id)`; partial index `home_designs(home_id) WHERE deleted_at IS NULL`; ensure-member catches P2002 on the partial unique
   member index and returns the live member. `DesignView` gains `homeDesignId` (additive; regenerate the api-client).
6. **Contents.** A separate `GET /home-designs/:id/contents` with its own ETag version; `/homes/:id/contents` v1 unchanged. Design-item boxes move
   from S1 to S3 (they need a catalogue load: `effectiveProduct`/`itemDims`, templates, compositions); the ETag includes the max `products.updated_at`
   of the loaded ids. A room without a member shows the raw scan, not another design.
7. **Cost (S4).** `DesignsService.catalogForScenes(scenes)` (union of item, surface, opening ids; `templateCatalogFor` over all items; modular provider
   widened to `forScenes`), `costOf(roomDoc, scene, catalogue)` (`deriveRuns`/`runCostLinesOf` + `summarizeCost`, no `validateScene`, no
   `ceilingOpeningEnv`); rooms read with one `findMany`, `effectiveRoom` per member; `withInquiryFlags` once; `?rooms=` naming a room outside the
   home is 404; a home room without a member is omitted.
8. **Stale text.** Merge refuses a design with content (items or finishes), `merge.rules.ts:11-16`; `HomeStairsLayer` at `Viewport.tsx:191`; the web
   home page is `apps/web/src/pages/HomeDetailPage.tsx`; "waits for E1-E4" applies to S5 and S9 only; the Q2 recommendation is superseded by Rev 2.
**Tests to carry:** engine item-box sizes (stretched, configured, run members) and a `position.y`-per-anchor fixture; API e2e (isolated DB): empty set
counts 1, adopt at full quota passes, 6th set refused, concurrent creates within caps, ensure-member vs ensure-member gives one member, ensure-member vs
remove of the last room has no 40P01, `moveSpace` and `sweepUser` soft-delete sets, merge with an empty member keeps the set, account deletion blanks
names, foreign ids 404, cost equals the sum of each member's `GET /designs/:id` cost; Playwright: create set, "Tasarla" opens the editor, back, cost
totals; phone card hidden without the capability. The create button is disabled while the request runs. `home-design@1` is published only when
S1-S4 have all landed.

## Editor team answers E1-E4 (2026-11-16, editor-light window, read from code at main 11-16; not owner approval)
- **E1 yes.** `EditorShell` already takes an unused `topBar?: ReactNode` (EditorShell.tsx:62, rendered :190); EditorPage would read `?hd=` with
  `useSearchParams` (store untouched) and pass a node. At 360 px the top row (y 12-56) is full and notices start at 68 px: a room strip needs its own
  offset or another place, and its own `touch-action` (`useEditorGestureLock` cancels page-wide gestures). "Back to the home" follows EditorMenu's Link.
- **E2 supported only with guards the editor team must add first:** the route switch does not remount EditorPage; `load()` resets most state but
  not `cameraMode`, `sheet`, nor EditorPage's `outdated`, `autosaveOff`, `saveError`, `shareOpen`, `loadError`; `runSave` and an in-flight save's
  `markSaved` have no designId check (a save of A could land under B's id). `flushDesignSave` never rejects, but `null` does not always mean saved:
  a safe switch is `await flushDesignSave()`, then require `null` AND `!dirty`. The editor team adds the designId guards when S5 is picked.
- **E3 yes**, copying `HomeStairsLayer`'s rules (Viewport.tsx ~225): no `userData`, raycast off, no shadows cast, owned and disposed geometry; phone
  cost measured with `?perf=1`.
- **E4 no plan.** The store is single-design throughout: keep one active design and draw neighbours read-only (§3 stands).

## Rev 5 (2026-11-21): editor team's switch guard for S5

The editor team (editor-light window) put the E2 designId guards in PR #177 (`fix/design-switch-guards`, not merged on 2026-11-21). The contract:

- `flushBeforeSwitch(expectedDesignId)` in `apps/web/src/editor/designSwitch.ts` returns `{ ok: true }` or `{ ok: false, message }`. The room strip calls
  it and, only when `ok`, navigates to `/editor/:newId?hd=<setId>` in the same tick (synchronously).
- It retries a busy save (150 ms x 3^n, up to 3 tries). It fails when the store is dirty, an AI proposal is pending, or the page flush is unavailable.
  A clean store passes only if its designId equals `expectedDesignId`.
- It never navigates or opens UI: on failure the strip shows its own notice (the `message`), and stays on the current room.
- Known limits (accepted, no confirm dialog): an edit made between the flush and the navigation is lost; the undo history is dropped by `load()` of the
  other design; `load()` of a different design closes the open sheet.
- S5 starts after #177 merges to main and main is merged into the S5 branch. `apps/web/src/editor/**` stays read-only for us: import `designSwitch.ts`
  only, no edits.

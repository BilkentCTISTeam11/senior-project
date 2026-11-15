# P3-4d — Nested or overlapping rooms become one room with zones (merge)

Status: spec, rev 1 (2026-11-15), for architect review. Part of [P3-4-open-plan-zones.md](P3-4-open-plan-zones.md) (§11 is authoritative; S1-S3 built).
Owner direction 2026-11-15: areas are scanned separately ("dış, giriş, living room"), so open areas arrive as overlapping or nested rooms.
This spec builds the MERGE direction. Split ("Ayrı oda yap") is §11 only. Paths are under the worktree root; code is cited by file and function.

## 0. What the Evim fixture showed (numbers computed from `packages/scene-engine/src/__fixtures__/evimStairHome.json` with the built engine)
These change the first draft of the plan, so they come first.
| Finding | Number | Consequence |
|---|---|---|
| "Stairs" (4.425 m²) lies 96 % inside "Corridor / Hall" (6.504 m²), `nestedPairs` share 0.96 | outside A: 0.177 m² in two pieces: a 8 cm strip along A's left wall (z 0.794 to 2.431 in A's frame) and a 24 x 19 cm tab on the right wall (z 0.798 to 0.992) | The pieces are the same wall scanned twice. A's doors on those walls (wall 3 z 0.163 to 0.875, wall 1 z 0.131 to 0.807) would be cut by a union. **Default: A's floor stays as it is (CLIP).** |
| Zone = B clipped to A | 4.246 m² (not 4.4); A's remainder 2.257 m² | Test values differ from the brief (see §9). |
| Area table total | today 102.03 (INDOOR 101.86 + CIRCULATION 0.17); after the merge 101.89 | **Not equal to today's total (-0.14).** B's clipped part counts 0.17 today; after the merge the Bathroom row rises by 0.03 (4.09 to 4.12), so B's outside piece overlapped the Bathroom (inferred from the row diff). Equality needs a union, which is rejected here. |
| Stair footprint vs rooms (`stairFits`, 2 cm) | 7.6 cm outside Stairs, 7.4 cm outside Corridor / Hall (two footprint vertices) | The "footprint must lie inside its lower room" rule does **not** pass after the merge. |
| | | The stored stair stays saveable only through the legacy grace (§7). |
| Stair solid conflicts (`stairSolidCheck`) | before 4 (outer wall of Corridor / Hall and of Stairs, VOLUME and SURFACE each); after the merge 2 (Corridor / Hall only) | The merge removes the duplicate-wall half only. |
| | | The stair still intersects A's outer wall by 7.4 cm: "yine de kaydet" stays until the stair is moved. |
| Merge, then the editor's fit (`fitStairBest`, "Sığdır") | origin moves 8.5 cm, direction unchanged (0.001 rad), `fits` true, solid check **CLEAR** (0 conflicts) | So "merge + Sığdır" solves the owner's stair case; the merge alone does not. |
| Floors and ceilings | A: elevation -0.074, ceiling 2.983 m. B: elevation 0, ceiling 4.972 m. Level 1 floor 3.258 m | Floor delta 0.074 m. B's tall ceiling is lost (§4). |
| Stair rise | lowerY 0 becomes -0.074: rise 3.199 becomes 3.273 m, riser (15) 0.213 becomes 0.218 m | Already above the 0.16 m advisory limit (`stairCompliance` RISER_MAX) today; not a new error. |
| Same level, other rooms | spaces on level 0 span elevation -0.179 to +0.144 | Scan noise alone reaches 0.3 m, so the floor-mismatch limit is 0.30 m (§4). |

## 1. Verified code facts this spec relies on
| Fact | Where |
|---|---|
| `nestedPairs` = same-level, placed, valid rooms whose intersection exceeds `NESTED_OVERLAP_SHARE` 0.3 of the **smaller** area; pairs sorted by id (a < b), not by size | `scene-engine/src/nestedPairs.ts` |
| `homePlan` flags `PlanRoom.overlaps` from the same pairs; the area table counts an overlap once, in the larger room (`roomOverlaps`) | `homePlan.ts`, `homeAreaTable.ts` |
| The overlap warning with "Birini sil / Yine de bırak" is `OverlapCard` (web, mounted in `HomeDetailPage`) and `HomeOverlapCard` (phone, mounted in `app/homes/[id].tsx`) | `apps/web/src/rooms/OverlapCard.tsx`, `apps/mobile/src/capture/HomeOverlapCard.tsx` |
| Room delete = soft delete of the Room (`deletedAt`) and its designs; the HomeSpace row **stays**; `afterRoomDeleted` hard-deletes the room's connections | `RoomsService.remove`, `HomesService.afterRoomDeleted` |
| Lock order: home first (`HomesService.lock` with `baseUpdatedAt`, or `lockRoomHome` for room writes; both UPDATE `homes.updated_at`), then rooms | `homes.service.ts`, `rooms.service.ts` |
| `RoomsService.update` reads the room outside the transaction and compare-and-sets its own `updatedAt` inside; it also rewrites the `room_openings` rows | `rooms.service.ts` `update` |
| `Design.itemCount` exists; opening a room in the phone editor creates an **empty** design (`openRoom` creates one when none exists) and the single-room capture creates one after saving | `schema.prisma` Design, `apps/mobile/src/rooms/openRoom.ts`, `capture/flow.ts` |
| `RoomOpening.id` is a global primary key; the rows of a soft-deleted room remain | `schema.prisma`; `persistDocument` comment: copies need new ids |
| `HomeConnection` partial unique indexes: `(space_a_id, opening_a_id)` and `(space_b_id, opening_b_id)` where the opening is not null | migration `20261111090000_homes` |
| A STAIR's `params` are in the **home frame** (origin, direction); only the rise is derived from the two floors. So no stair parameter is "relative to a room"; the lower space only supplies `lowerY` | `scene-schema/src/home.ts` `StairParamsSchema` |
| Building mapping is per **home level** (`BuildingUnitLevel`); a merge does not touch levels, so it is unaffected | `schema.prisma` |
| Limits: structures 20 (`MAX_STRUCTURES`), openings 20 on the DTOs, zones 8, floor 40 vertices; 150 captured objects exists **only** on the capture DTO, `RoomDocumentSchema` has none | `structures.ts`, `room.dto.ts` |
| A later capture layout naming a deleted space fails 404 `CAPTURE_SPACE_NOT_FOUND`; the phone then marks the room `deleted` and resends; a POST replay of its key answers 410 `CAPTURE_ROOM_DELETED` | `home-capture.service.ts` `replay`, `captureLayout`; `homeUploader.ts` |

## 2. Detection: four cases (server and clients use one engine function, §6)
`share` = area(B inside A) / area(B), B being the smaller room (A, B in one frame; Evim 0.96). `outside` = area(B not in A). `ratio` = area(B) / area(A).
| Case | Rule | Merge offered? |
|---|---|---|
| NESTED (the Evim case) | share >= 0.85 and outside <= 0.50 m² and ratio <= 0.80 | **Yes, CLIP.** The part of B outside A is cut off (A's walls win). |
| DUPLICATE (same room scanned twice) | share >= 0.85 and ratio > 0.80 | No. The existing "Birini sil" is the right action. |
| PARTIAL | 0.30 < share, otherwise not NESTED or DUPLICATE | Slice S4 only, **UNION** (§3.5). Before S4: not offered, the card is unchanged. |
| APART (includes two rooms that only touch along an open boundary) | share <= 0.30; these are not in `nestedPairs` | No. Touching rooms are 0.10 to 0.30 m apart (wall thickness) and have no single union polygon; the open boundary stays an OPENING connection or a P3-4 zone proposal. |
Both rooms must be placed, valid, on one level, with the same "outdoor-ness" (`SpaceKind` OUTDOOR against anything else: 422 `MERGE_KIND_MISMATCH`). A is the larger room; the card offers the action on the pair, naming the smaller one as the zone.
All thresholds are provisional (calibrate on owner scans; one real pair exists). They live in `MERGE_THRESHOLDS` next to `NESTED_OVERLAP_SHARE`.

## 3. The operation: "B becomes a zone of A" (CLIP)
### 3.1 Floor, zone, names
- A's `floorPolygon`, `walls` (ids), `surfaceColors`, `openings` and `ceilingHeight` are **unchanged**. No `reconcileWallIds`, no re-anchor, no `originShift`.
- Zone polygon: B's polygon moved into A's frame (`homeToSpace(poseA, spaceToHome(poseB, ...))`), intersected with A's floor (polygon-clipping), mm-rounded, minus A's existing zones, then `validateZones`. `id = zm_<B spaceId>` (also the idempotency marker, §5), `name` = B's room name (trimmed to 40), `roomType` = B's `HomeSpace.roomType` (Evim: null), `source: 'USER'`.
- If the zone fails (under 2 m², under 1.2 m wide, not one piece, A already has 8 zones) the merge still happens **without a zone**; the response says `zone: null` and why. The preview (§5) tells the user first.
### 3.2 What moves from B to A (frame transform B to A: position through `spaceToHome`/`homeToSpace`; `rotationY + (rotB - rotA)`; height `y + (elevB - elevA)`)
| Data | Rule |
|---|---|
| `capturedObjects` | All moved (visible flags, colours, `generatedModel` keys kept). Duplicates (the Evim stair is in both rooms) are **kept** and counted from `capturedPairOverlaps`; the re-queued capture check on A asks about them. Total over 150: 422 `MERGE_TOO_LARGE` (the capture cap is applied here too). |
| `structures`, `structureOpenings` | Moved with the transform when the footprint centre lies inside A's floor, else dropped and counted. Ids kept (re-minted on a clash); over 20 structures: `MERGE_TOO_LARGE`. |
| `openings` (doors, windows) | Only B-wall openings that lie on a wall of A's boundary (parallel within 3 degrees, plane distance <= `SHARED_D_MAX` 0.30 m, spans overlapping): if an A opening overlaps its span by >= half the narrower (`SHARED_OPENING_MERGE_RATIO`) it is the same opening and is **not** moved; otherwise it is moved onto A's wall with a **new id** (`room_openings` ids are global; B's rows stay as a tombstone) if it fits the wall. All other B openings (interior ones, doors between A and B) are dropped and counted. B's `captureConfidence` kept. |
| `raisedAreas`, `ceilingAreas`, `ceilingFrame` | Not movable (axis-aligned rectangles, one ceiling area per room). If B has any: 422 `MERGE_HAS_AREAS`. Evim has none. |
| `surfaceColors` of B | Dropped (a zone has no colour in v1; P3-4 §7). |
### 3.3 Connections (same transaction, under the home lock)
- A to B (either side): hard-deleted (the door between them disappears).
- B to X: re-pointed to A and set `source = USER` (a CAPTURE row would be diffed away by the next capture layout that names A). Opening ids are remapped to the new/matched A opening; a connection whose B opening was dropped is kept with `stale = true` and the opening cleared (the `prunedOpenings` rule); one whose new `(space, opening)` pair already exists is deleted (partial unique index).
- A re-pointed DOOR or OPENING row that would duplicate an existing A to X connection of the same kind with null opening ids is dropped as a duplicate. A STAIR row is never dropped (two stairs between the same two spaces are legal).
- STAIR rows (opening ids null): spaceA/spaceB re-pointed, `params` untouched (home frame). The merge does **not** run `assertStairPlacement` or the solid check. One eligibility rule is kept: if B was the lower space and A would not be a stair room (A.kind is not STAIR_HALL and no visible captured stair in the merged objects), 422 `STAIR_ROOM_NOT_ELIGIBLE` (existing code; the user marks A as stair room first). Evim: A has a captured stair.
- Then `afterRoomDeleted(B)` runs (nothing is left to delete) and `afterRoomDocument(A)` runs (stale openings).
### 3.4 Refusals
| Code | When |
|---|---|
| 409 `ROOM_HAS_DESIGN` (`details: roomId, name, count`) | **Pending open question 1.** Owner decision on record: any live design of B (or A) blocks. Proposed refinement: only a live design with `itemCount > 0` blocks, because the phone editor creates an empty design on open (`openRoom`) and the brief's rule would then block almost every room. **Until the owner answers, the brief's rule (any live design) is the fallback.** |
| | With the refinement: A is also checked when openings are moved onto A or (S4) A's floor changes. B's empty designs are soft-deleted with B, A's stay. |
| 422 `MERGE_NOT_NESTED` | The server's own classification is not NESTED (S4: not NESTED or PARTIAL). `details: share, ratio, outside`. |
| 422 `MERGE_FLOOR_MISMATCH` | `|floorY(A) - floorY(B)| > 0.30` (§4). B stays a room. |
| 422 `MERGE_KIND_MISMATCH`, `MERGE_HAS_AREAS`, `MERGE_TOO_LARGE`, `STAIR_ROOM_NOT_ELIGIBLE` | as above |
| 422 `MERGE_INVALID` | The merged document fails a validator of `buildDocument` (details carry its code); nothing is written. |
| 400 `OPENING_ABOVE_CEILING` | Reused: a moved opening would be taller than A's ceiling. |
### 3.5 UNION (slice S4, partial overlaps)
A's floor becomes union(A, B) in A's frame (one simple ring, <= 40 vertices, mm-cleaned like `cleanRing` in `zones.ts`; several pieces or a hole: 422 `MERGE_NOT_ONE_PIECE`). Zone = all of B. Walls: `reconcileWallIds(A.floor, A.walls, union)` (an edge keeps its id only when both ends are unchanged); `surfaceColors.walls` are re-keyed by wall id (edges that changed lose their colour; today's polygon edit drops all wall colours); A's openings follow their wall by id and, when the edge was cut, are re-attached to the new edge that still carries their span or dropped and counted. The union can reach into negative coordinates: `buildDocument` re-anchors and `afterRoomDocument` moves A's space (B4), as for any polygon edit. Designs of A with items block (`ROOM_HAS_DESIGN`). Not prototyped; the Evim case never takes this path.

## 4. Elevation and height
| Quantity | Evim | Rule |
|---|---|---|
| Floor delta = `(level + elev)` of A minus B (same level, so the elevation difference) | 0.074 m | `> 0.30` (`MERGE_MAX_FLOOR_DELTA`): refuse. No existing constant fits (`LEVEL_MATCH_TOLERANCE` 0.5 groups levels; checked captureChecks, hintThresholds, home-capture.rules). The merged room takes **A's** floor; B's objects move by the delta. The response and the confirmation give the delta and say that a STAIR from or to B gets a rise changed by the same amount (not re-validated). |
| Ceiling | A 2.983, B 4.972 | The merged room takes **A's** `ceilingHeight`. If `|A - B| > 0.30` the response carries `ceilingChange: {from, to}` and the confirmation says it. The stair void is stair-driven (`stairwellOpening`, `cutCeilingForStairwell`, shell cap `levelCrosses`), not room-height-driven, so the stair still opens the cap; **check in the dollhouse on the device**. A lost double-height room also loses its gallery void (`homeVoids`). Objects are not clamped; moved openings are (`OPENING_ABOVE_CEILING`). |

## 5. API
`POST /homes/:id/spaces/:spaceId/merge` (`:spaceId` = B, the one that becomes a zone), 200, throttled like placements, home owner only.
Body (`MergeSpaceDto`): `{ intoSpaceId: uuid (A), baseUpdatedAt: ISO (required unless dryRun), zoneName?: 1..40, dryRun?: boolean }`. No mode field: the server classifies from stored geometry (it never trusts the client's preview).
Response (`MergeSpaceResponse`): `{ home: HomeDetail, merge: MergeSummary, replay?: true }` with `MergeSummary`:
- `intoSpaceId`, `removedSpaceId`
- `zone: { id, name, area } | null`, `zoneSkipped?: 'TOO_SMALL' | 'TOO_NARROW' | 'NOT_ONE_PIECE' | 'ZONE_LIMIT'`
- `clippedArea`, `floorDelta`, `ceilingChange?: { from, to }`
- `moved: { objects, structures, structureOpenings, openings }`, `dropped: { openings, structures }`, `duplicates`
- `connections: { removed, repointed, stale }`

`dryRun` returns `merge` only (no `home`), takes no lock and writes nothing; it is the data of the confirmation. Zone ids match the DTO pattern `^[A-Za-z0-9_-]{1,64}$` (`ZONE_ID_PATTERN`, ids "kept as sent"): `zm_` plus a UUID is 39 characters, so a later `PATCH /rooms/:A { zones }` carries it back unchanged (the zone editors, S6, are not built yet: they must send stored ids back as they are).
**Transaction order** (lock order home, spaces, rooms, designs):
1. Replay check **before** the base check (see Idempotency below).
2. `HomesService.lock(tx, userId, homeId, baseUpdatedAt)` (409 `HOME_CHANGED`).
3. `SELECT ... FOR NO KEY UPDATE` on both `home_spaces` rows in id order (design creates read the space row FOR SHARE, so a concurrent design create for B waits).
4. Reload both rooms, re-check placed/valid/same level/kind, count live designs with items.
5. Engine `mergeRoomIntoZone`.
6. Document through `RoomsService` (a new `applyMergeInTx`, mirroring `createCaptureInTx`; `buildDocument` stays private so every validator runs); compare-and-set A's `updatedAt`; `captureStatus = PENDING` when `roomCaptureFingerprint` changes (zones are ignored by it, moved objects are not; enqueue after commit); replace A's `room_openings` rows.
7. Connections (§3.3).
8. Soft-delete B's room and its (empty) designs.
9. `afterRoomDocument(A)`, then `afterRoomDeleted(B)`.
10. Recount designs with items (`ROOM_HAS_DESIGN` rolls everything back).
11. Return `HomesService.get(userId, homeId, tx)`.
- **Concurrency.** `baseUpdatedAt` is the **home's**: every room write through `lockRoomHome` bumps it, so a stale client fails with `HOME_CHANGED`. Rooms have their own `updatedAt` (not in the home read); the merge uses it only as the inner compare-and-set. A name-only room rename does not bump the home (it skips `lockRoomHome`): harmless. A concurrent `PATCH /rooms/:A` then fails `ROOM_CHANGED`, a `PATCH /rooms/:B` fails `NOT_FOUND`.
- **Idempotency.** After a lost response the retry would meet `HOME_CHANGED` (the merge bumped the home). So, before any lock: if B's room is deleted, A is live and A's document has the zone `zm_<B spaceId>`, answer 200 with the current home and `replay: true`, writing nothing (the `updatePlacements` early-exit pattern). When no zone was created there is no marker: the retry answers 404 `NOT_FOUND` (`details.spaceId`) and the client reloads the home.
- **Undo: none.** B's Room row and `room_openings` stay in the database (soft delete, not purged by the merge), A's earlier document is not kept, there is no restore endpoint. The confirmation says "geri alınamaz". Deleting the zone later does not bring B back as a room (split, §11).
- **Side effects of deleting B.** The merge does **not** call `purgeRoomBestEffort(B)` as `remove` does. B's object crops (30-day rows, key `u/<user>/rooms/<B>/...`) are swept as crops of a deleted room, so moved objects lose their M9 crops (accepted; flagged accounts only). B's generated models are referenced by A's document now: `purgeGenerated` keeps keys referenced by another room (`referencedOutside`). Quota: the room quota counts homes, `HOME_LIMIT` counts live spaces: no change or one less.
- Regenerate `packages/api-client`; document 409/422 codes with `@ApiConflictResponse`/`@ApiUnprocessableEntityResponse`.

## 6. Engine (pure, `packages/scene-engine/src/roomMerge.ts`; exports through `index.ts`)
```ts
export const MERGE_THRESHOLDS = { nestedShare: 0.85, duplicateRatio: 0.80, maxOutside: 0.5, maxFloorDelta: 0.30, heightWarn: 0.30 } as const;
export type NestingKind = 'NESTED' | 'DUPLICATE' | 'PARTIAL' | 'APART';
export function classifyNesting(a: readonly Vec2[], b: readonly Vec2[]): { kind: NestingKind; share: number; ratio: number; outside: number };  // one frame
export interface MergeSide { spaceId: string; roomId: string; name: string; kind: SpaceKind; roomType: RoomType | null;
  pose: { x: number; z: number; rotationY: number; elevation: number }; levelElevation: number; document: RoomDocument; hasLiveItemsDesign: boolean; }
export type MergeRefusal = 'MERGE_NOT_NESTED' | 'MERGE_FLOOR_MISMATCH' | 'MERGE_KIND_MISMATCH' | 'MERGE_HAS_AREAS' | 'MERGE_TOO_LARGE' | 'ROOM_HAS_DESIGN' | 'MERGE_NOT_ONE_PIECE';
export type MergeResult =
  | { ok: true; document: RoomDocument; openingIdMap: Map<string, string>; summary: MergeSummary }   // A's new document in A's frame; INPUT for buildDocument, never stored as is
  | { ok: false; code: MergeRefusal; details: Record<string, unknown> };
export function mergeRoomIntoZone(a: MergeSide, b: MergeSide, options?: { zoneName?: string; mint?: () => string }): MergeResult;
```
It reuses `validateZones`/`resolveZones` and `clipZonesToFloor` (`zones.ts`), polygon-clipping (`offsetRing.ts` helpers), `spaceToHome`/`homeToSpace` (`scene-schema/src/home.ts`), `capturedPairOverlaps`, `SHARED_*` constants. It never throws for a user case: every refusal is a value with `details`. It does not touch connections; the service derives them from `openingIdMap` and the summary. The three-line summary of a refusal is what the card shows.

## 7. Effects on what is built (changes / must not change)
| Area | Changes | Must not change |
|---|---|---|
| `nestedPairs`, `homePlan.overlaps` | The merged pair disappears from the data. | The engine functions and the 0.3 threshold (other pairs, PARTIAL, DUPLICATE still use them). |
| `sharedWalls` | Nothing in code; B's walls vanish, A's are unchanged under CLIP, so shared bodies with A's neighbours do not shift. A union would likely push A's wall into the Bathroom's (B's outside piece overlaps it, §0): another reason for CLIP. | Pair rules, bands. |
| `tallWalls` `nestedLowWalls`, `nestedTwinWalls`, `exteriorLifts` | The duplicate wall and the handrail-fade twin for this pair are gone (no pair). | The functions, for pairs that stay. |
| `placementAlign` | A pair no longer exists to skip. | The NESTED skip and the 0.11 to 0.29 m band; `PLACEMENT_ALIGN_BAND_*`. |
| Door matching (`homeDoors.ts`) | Nothing: it runs on the phone before upload. Connections of the merged room are re-pointed server-side (§3.3) and marked USER. | `DOOR_MATCH`, `captureConnections`. |
| Stair rules (P3-6n) | After the merge `stored.lowerSpaceId` is A. `footprintViolation` (editor) and `assertStairFootprintInRoom` (API) skip an **unchanged** footprint, so a railing or note edit saves; moving the stair needs the footprint inside A (2 cm). The Evim stair is 7.4 cm outside A: "Sığdır" (`fitStairBest`) moves it 8.5 cm and clears the solid check (§0). Rise changes by `floorDelta` (§4). | The rules themselves; the merge never calls them. |
| Area table / plan export | Overlap deduction and the "üst üste biniyor" notes go; one row with zone sub-rows (S3 renders them: `zoneSubRows`); DXF gets the zone layer. Totals: see §0. | `roomOverlaps` for other pairs. |
| Capture ledger (phone) | B's key: a POST replay answers 410 `CAPTURE_ROOM_DELETED`; a later layout naming it 404 `CAPTURE_SPACE_NOT_FOUND`; `homeUploader` marks it `deleted` and resends (both handled today). Re-scanning B gives a new room again. | Replay semantics. A's `captureKey` and anchor are untouched. |
| Capture check | A is re-queued when objects or openings moved. | The fingerprint ignoring zones. |

## 8. UX (home views only, not `apps/web/src/editor`)
Surface: the existing overlap card, one new button, **only for NESTED pairs** (the server's classification arrives through a `dryRun`; the client may show the button when `classifyNesting` says NESTED and is corrected by the dry-run answer).
- Row text (TR, no inflected names): "{{b}} odası {{a}} odasının içinde taranmış." Buttons: **"Tek oda yap"** (new, primary), "Birini sil", "Yine de bırak".
- Tap: dry-run, then the confirmation (`ConfirmDialog` on the phone, `Alert`/dialog on the web). Title "Tek oda yapılsın mı?". Lines, only those that apply: "{{b}} odası silinir; {{a}} odasında “{{b}}” bölgesi olur ({{area}} m²)." / "{{n}} nesne ve {{m}} yapı {{a}} odasına taşınır." / "{{k}} kapı veya pencere taşınamaz, silinir." / "Tavan {{a}} odasının yüksekliğini alır: {{to}} m ({{b}}: {{from}} m)." / "Kat farkı {{cm}} cm: bu odaya bağlı merdivenin yüksekliği {{cm}} cm değişir." / "Bölge oluşmaz: {{reason}}." / "Bu işlem geri alınamaz." Buttons "Tek oda yap" / "Vazgeç".
- Refusal: `ROOM_HAS_DESIGN`: "{{name}} odasında tasarım var. Önce eşyaları kaldır ya da tasarımı sil." Others: one plain sentence per code.
- After success: the pair row is gone, the plan shows the dashed zone (S3/S6), the area table has the sub-rows; announce "Tek oda yapıldı: {{a}} ({{b}} bölge)." Two taps for Evim: "Tek oda yap", "Tek oda yap".
- No change to the room editor, the stair editor text ("Bu oda X ile iç içe taranmış" disappears with the pair), or `home-review.tsx`.

## 9. Slices, tests, device steps
| Slice | Content | Tests |
|---|---|---|
| S1 engine | `roomMerge.ts`: `classifyNesting`, `mergeRoomIntoZone` CLIP, constants, export | vitest: classification on Evim (NESTED, share 0.96, outside 0.177, ratio 0.68), synthetic DUPLICATE/PARTIAL/APART/touching; **Evim merge**: A floor and wall ids unchanged, one zone 4.246 m² (±0.01) valid under `validateZones`, `zoneAreas` remainder 2.257, `homeAreaTable` on the merged copy: total 101.89 (±0.02), zone sub-rows 4.25 + 2.25 = A's 6.50, no overlap note, `nestedPairs` empty; stair connection `spaceAId` = A; frame-transform property test (a point of B lands where `spaceToHome` puts it, object y and rotation); zone-too-small gives `zone: null`; refusals (floor 0.31, areas, 151 objects, 21 structures); no mutation of the inputs |
| S2 API | route, DTOs, `applyMergeInTx`, replay, dry run, codes, api-client | e2e (`keyif_roomplan_e2e`, Redis 13): Evim-like home end to end; connections re-pointed and `source` USER; opening id mint and `room_openings` of A; `ROOM_HAS_DESIGN` for B with items and not for an empty design; `HOME_CHANGED`; replay answers 200 and writes nothing; concurrent `PATCH /rooms/:A` and a concurrent design create; B's tombstone and `room_openings` untouched; capture replay 410 afterwards; `PUT capture-layout` naming B 404; no `purge` call |
| S3 clients | web `OverlapCard`, phone `HomeOverlapCard`, `homes.api.ts`, `homeCapture.api.ts`, i18n TR/EN | jest/vitest card tests (button only for NESTED, dialog lines, refusal texts), i18n parity; web e2e (Playwright) on a seeded nested home |
| S4 UNION (can wait) | PARTIAL path, §3.5 | Evim-like synthetic partial overlap: wall ids kept for untouched edges, colours re-keyed, openings re-attached, B4 shift; Evim forced to UNION is only a stress test (it would cut two doors) |
**Cihaz adımları (TR).** (Sayılar fixture'dan; senin canlı Evim'in tam aynısı olmayabilir. Önce birleştirmeden önceki değerleri not et, sonra farkı karşılaştır.)
1. Evim'i aç: kartta "Stairs odası Corridor / Hall odasının içinde taranmış" yazmalı, "Tek oda yap" düğmesi görünmeli. Alan tablosundaki toplamı not et.
2. Düğmeye bas: onayda bölge alanı (yaklaşık 4,25 m²), tavan değişimi (4,97 yerine 2,98 m), kat farkı (yaklaşık 7 cm) ve "geri alınamaz" yazmalı.
3. Onayla: kart kaybolmalı, planda Corridor / Hall içinde kesikli "Stairs" bölgesi çıkmalı, çift duvar kalmamalı.
4. Alan tablosu: Corridor / Hall altında iki satır (Stairs yaklaşık 4,25 · Corridor / Hall yaklaşık 2,25, toplamı 6,50). Genel toplam, taşan küçük parça kadar (yaklaşık 0,14 m²) azalmalı.
5. 3B'de merdiven yerinde mi, tavan açıklığı duruyor mu bak (tavan yüksekliği değişti).
6. Merdiven düzenleyici: duvar çakışması, çift duvarın payı kadar azalmalı (fixture'da 4'ten 2'ye). "Sığdır"a bas: merdiven yaklaşık 8 cm kaymalı ve çakışma kalmamalı. (Fixture'da böyle; canlı veride farklı çıkarsa not al.)
7. İçinde eşya olan bir tasarımı olan odada "Tek oda yap": reddetmeli ve oda adını söylemeli.
8. Aynı işlemi ağ kesikken tekrar dene: sonuç aynı olmalı, ikinci bir değişiklik olmamalı.
9. Telefondan eski bir taramayı yeniden yüklemeyi dene: silinmiş oda yeniden gelmemeli.

## 10. Open questions for the owner (answer with one word; recommendation first; Turkish because the owner answers them directly)
1. **Öneri: Hayır.** Hiç eşya konmamış (boş) bir tasarım birleştirmeyi engellesin mi? (Şu anki kararın: her tasarım engeller. "Evet" dersen Evim birleştirmesi de engellenebilir, çünkü telefonda iki odadan birini editörde açmak zaten boş bir tasarım yarattı. "Hayır" dersen sadece içinde eşya olan tasarım engeller.)
2. **Öneri: Evet.** Küçük odanın büyük odanın duvarından dışarı taşan küçük parçası (Evim'de 0,18 m², çoğu duvar kalınlığı) kesilsin mi? (Genel alan toplamı yaklaşık 0,14 m² azalır; kapılar ve duvarlar aynı kalır.)
3. **Öneri: Evet.** Birleşince tavan büyük odanın yüksekliğini alsın mı? (Evim: merdiven odası 4,97 m idi, koridor 2,98 m; onayda uyarı yazar.)
4. **Öneri: Evet.** İlk sürümde birleştirme geri alınamasın, "Ayrı oda yap" sonra gelsin; olur mu?

## 11. Split (not built): "Ayrı oda yap"
The inverse would need, on top of this spec: a zone cut into a new Room, HomeSpace and an OPENING `HomeConnection` (one transaction, same lock order, 422 when the zone is not one simple piece); frame transform A to the new room and a re-anchor of its polygon; **objects, structures and openings by position** (those on the cut edge: a full-width OPENING opening on each side, opening height on the cut equal to the ceiling minus a lintel, else the cut stays a wall); an **idempotency key** (client UUID stored as `captureKey`, since B's marker zone is gone); `ROOM_HAS_DESIGN` as in §3.4; a **shared-wall exclusion for the cut edge** in `sharedWalls` (two bodies 0 m apart are not a wall); the **0.11 to 0.29 m placement rule** in `placementAlign`: the two halves touch (d = 0), so the cut pair must be exempt like NESTED or the aligner pushes them apart; door matching must not pair the two OPENING halves as a door; wall ids for the new room (minted), zones of the parent that straddle the cut (clipped or refused), and the restored stair `lowerY`. Not specified further here.

## 12. Self-critique
**Not verified in the code**
- (a) Concurrent design create against the merge lock: read from `ensureHome` (space row FOR SHARE) and `RoomsService.remove`, not run. The residual (a design inserted after commit lands on a deleted room) is the same as for `remove`.
- (b) Captured-object frame conversion (y offset, additive `rotationY`) follows `spaceToHome`'s convention, but the Evim fixture holds no captured objects, ceiling areas, wall ids or `surfaceColors` (it is a home read view), so S1 must build synthetic rooms.
- (c) The numbers in section 0 come from a read-only node script run from the scratchpad against the built `packages/scene-engine/dist` (no tests, no server, no database). Another agent rebuilt the dist during the work (11:42, then 12:08) and the numbers were identical on both. The working tree has uncommitted changes (for example `stairRailings.ts`, `homeDollhouse.ts`) that are in neither build or only the later one. Railing solids feed `stairSolidCheck`, so the 4 to 2 to 0 conflict counts need a re-run from source in S1. The fixture is a snapshot of the owner's Evim, not his live data.
- (d) Whether the home read already carries `zones` end to end in this worktree (P3-4 S2 is being edited by others), and that the zone editors (S6, not built) send stored zone ids back unchanged.
- (e) `RoomObjectCrop` to captured-object mapping (M9): crop loss is judged from the sweep code only.
- (f) `stairCompliance` RISER_MAX was read (limit 0.16 m without a lift), not run.
- (g) Opening matching on coincident walls and all of UNION are specified, not prototyped; Evim's B has no openings.
- (h) Phone behaviour after a merge in the middle of an upload session is read from `homeUploader`, not exercised.
- (i) The web and phone dialog components were not opened beyond the two overlap cards.

**Three riskiest assumptions**
1. CLIP as the default generalises. One real pair (Evim) supports it. A nested scan with a real 0.4 m alcove sticking out would be clipped (under 0.5 m²) and lose floor; 0.85, 0.80 and 0.5 m² are guesses.
2. The stair stays usable. After the merge it survives only through the legacy grace, still has 2 solid conflicts and a rise changed by 7.4 cm, and is re-pointed without re-validation. On the fixture "Sığdır" clears it, but that was computed on a snapshot; the owner may also read "merged" as "stair fixed".
3. One transaction spans home, spaces, rooms, openings, connections and designs. Ordering errors would deadlock or orphan a design. The design gate is open: the owner's rule (any design blocks) is the fallback and the proposed refinement (only designs with items) rests on the observation that the editor creates empty designs.

### Owner answers (2026-11-15, asked in the RoomPlan window, all recommendations)
1. An empty design does not block the merge; only a design with content does. Empty designs go with the merge.
2. The part of the smaller room that sticks out of the larger one is cut (CLIP); the larger room's floor, walls and doors stay.
3. The merged room takes the larger room's ceiling height, with the warning in the confirmation (recommendation, not asked separately).
4. The first version is not undoable; the confirmation says so. "Ayrı oda yap" comes later.


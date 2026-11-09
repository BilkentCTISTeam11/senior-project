# P3-2 — Multi-room capture: scan a whole home in one session

Status: spec **rev 3**, 2026-10-30. Rev 1 had an architect review and rev 2 a re-review, both APPROVE WITH CHANGES
and both kept verbatim at the end. Every finding (1–13, R1–R6) is folded in; the "Review fixes" table (§11) maps each
finding to its section. Parent:
[P3-00-vision.md](P3-00-vision.md) §3.6, §8. Builds on [P3-0-home-model.md](P3-0-home-model.md) (model, endpoints, §8
decisions) and on [P3-1-results.md](P3-1-results.md). Branch: off `feature/p3-0-home-model` (P3-0 merged or stacked).

**Status (2026-11-10): implemented, except P3-2d.** Built and committed on `feature/p3-0-home-model` (branch pushed to origin as a backup on 2026-11-10, no PR): P3-2a API (`71b16354`), P3-2b native host (`7e0d28c3`), P3-2c JS flow (`f9261a83`), P3-2e reopen saved homes (`8e8427ca`), and the field-driven follow-ups P3-2f0–f8 (opening review), P3-2g a/b/c/f/g/h/i (interior walls and hanging walls), P3-2h (door width mismatch), P3-2i (start a scan from the web), P3-2k (merged 3D preview) and P3-2l (E13/E14 fixes); each has its own spec file in this folder. Not built: **P3-2d** (the owner phone protocol and `P3-2-validation.md`; the file does not exist. Phone tests of the built parts ran in this window's test page, E13–E20 passed on 8–9 Nov 2026; the home probe runs are in [P3-1-results.md](P3-1-results.md)), **P3-2g-d** (home door matching) and **P3-2g-e** (web plan and kind label). The room quota (§5.6, Q-A) is still the interim rule D1. Open items: [P3-open-items.md](P3-open-items.md).

## 1. Goal, non-goals, measured basis
**Goal:** the user scans several rooms on several storeys in one RoomPlan session.
- Every room is saved as soon as it is built.
- Each room becomes a `Room` plus a `HomeSpace` placed in one fixed home frame and grouped into `HomeLevel`s.
- Doors that meet after the merge become `HomeConnection`s.

**Non-goals:**
- home plan / 3D dollhouse view and plan onboarding (P3-3);
- zones, "separate room?", splitting a merged corridor + stairs (P3-4);
- resuming a scan later, ARWorldMap storage (P3-5);
- parametric stairs and voids (P3-6); home-level designs (P3-7);
- gardens: RoomPlan targets interiors and the P3-1 garden trial has not run. `Bahçe` is not a capture chip (§2.2);
- colour sampling, the detector and manual marks inside the home scanner (the single-room flow keeps them).

**Measured basis (P3-1 run 1, iPhone 17 Pro, detector off):**
- 17 rooms, 4 storeys and 33 min in one session, with no RoomPlan error; thermal never went above `fair`.
- `RoomBuilder` took 0.41–1.47 s per room; `StructureBuilder` took 0.04–0.21 s for 2–17 rooms.
- Each built room comes back **in its own frame**; StructureBuilder aligns the rooms and assigns `story`.
- Doors after the merge: median 8 cm, max 31 cm tangential.
- Stair spaces fit with 51–67 cm RMS; corridor and stairs sometimes came out merged.

## 2. User flow
### 2.1 Entry
- `src/app/rooms/capture.tsx` gets a second primary button, **"Evi tara" / "Scan a home"**
  (`testID="capture-home-start"`), under `capture-start` (capture.tsx:169-178). It uses the same consent,
  `captureEnabled` and guest gates as `capture()` (capture.tsx:59-66) and the same consent checkbox.
- **Shown only where `startHomeCapture` exists:** iOS, capability class A, iOS 17+, `RoomCaptureSession.isSupported`.
  - Android, web and devices without LiDAR never see it (M3-01 rule: no disabled capture control).
  - An old dev client without the native function hides it (feature detection as in `capture.ts:32-37`).
- **Release gate:** behind `EXPO_PUBLIC_HOME_CAPTURE=1` until the owner phone protocol (§8.4) passes (D4).
- **Intro screen** (one screen, before the camera): "Her odayı ayrı tarayın. Bir oda bitince 'Odayı bitir'e, sonra
  'Sonraki oda'ya dokunun. Merdiveni kendi başına bir oda olarak tarayabilirsiniz." / "Scan each room on its own. When
  a room is done, tap 'Finish room', then 'Next room'. You can scan the staircase as its own room." It has an optional
  home name field (default "Ev taraması {date}" / "Home scan {date}", D3).

### 2.2 In the scanner (native, `HomeCaptureHost`)
| Control | TR | EN | Enabled in phase |
|---|---|---|---|
| Room chips (scroll row) | see table below | | scanning, stopping, between (last room) |
| Finish room | Odayı bitir | Finish room | scanning |
| Next room | Sonraki oda | Next room | between |
| Change floor | Kat değiştir | Change floor | between |
| Undo last room | Son odayı sil | Remove last room | between |
| Finish home | Evi bitir | Finish home | scanning, stopping, building, between |

The mini plan of the home is in part P3-2e (§9). Without it, the status line carries the progress:
"{name} kaydedildi · {n} oda · {k} kat" / "{name} saved · {n} rooms · {k} floors".

Chips → space mapping (`HomeSpace.kind` / `roomType`, P3-0 enums):
| Chip TR | EN | kind | roomType |
|---|---|---|---|
| Salon | Living room | ROOM | LIVING |
| Mutfak | Kitchen | ROOM | KITCHEN |
| Yemek odası | Dining room | ROOM | DINING |
| Yatak odası | Bedroom | ROOM | BEDROOM |
| Çocuk odası | Kids' room | ROOM | KIDS |
| Çalışma odası | Study | ROOM | STUDY |
| Banyo | Bathroom | ROOM | BATHROOM |
| WC | WC | ROOM | WC |
| Çamaşır odası | Laundry | ROOM | LAUNDRY |
| Koridor / Hol | Corridor / Hall | CORRIDOR | HALLWAY |
| Merdiven | Stairs | STAIR_HALL | null |
| Balkon | Balcony | OUTDOOR | OUTDOOR |
| Depo | Storage | OTHER | null |
| Diğer | Other | OTHER | null |
- **Bahçe** → `OUTDOOR` is held back for the garden method chosen after the P3-1 garden trial. It is not a capture
  chip (D2).
- **Pre-selection:** when the built room has a RoomPlan section label (`livingRoom`, `kitchen`, `bedroom`, `bathroom`,
  `diningRoom`), the matching chip is pre-selected. The user can change it until "Sonraki oda". With no chip, the room
  is kind ROOM with roomType null.
- **Room name** = the chip label, numbered on repeats ("Yatak odası 2"). With no chip it is "Oda {n}" / "Room {n}". It
  can be renamed in review.

**Flow per room:**
1. Scanning.
2. **Odayı bitir:** status "Oda işleniyor…" / "Processing room…" while the room builds (about 1 s).
3. Status "{name} kaydedildi · …" / "{name} saved · …".
4. **Sonraki oda** restarts the session for the next room.

**Kat değiştir** (between rooms only):
- It shows "Merdiveni yavaşça çıkın veya inin, telefonu önünüzde tutun. Merdiveni oda olarak taramak için 'Merdiven'
  seçin." / "Walk the stairs slowly with the phone in front of you. To scan the staircase as a room, choose 'Stairs'."
- It records `storyHint: +1 | -1` for the next room. StructureBuilder still decides the storey; the hint only raises a
  review warning when the two disagree (§7).
- The ARSession keeps running between rooms (`stop(pauseARSession: false)`, as in `MultiRoomProbeHost.swift:416`), so
  walking the stairs is tracked.

**Evi bitir:** a room still being scanned is finished and built first (as `requestEnd` does in
`MultiRoomProbeHost.swift:577-595`). Then the final StructureBuilder run happens, the modal closes and JS opens the
review.

**Soft warnings** (a banner, never a block):
- at 20 rooms: "20 odayı geçtiniz; telefon zorlanabilir." / "Over 20 rooms; the phone may struggle.";
- thermal `.serious`: "Telefon ısınıyor. Bu odadan sonra kısa bir mola verin." / "The phone is getting warm. Take a
  short break after this room.";
- thermal `.critical` is not a banner: it triggers an automatic "Evi bitir" (§7).

### 2.3 Interruption, background, error
Every ending keeps the rooms already built: they are on disk (§3.3) and in the upload ledger (§5.5).
- **Background, screen lock or call:** handled as in the probe (`MultiRoomProbeHost.swift:261-265`).
  - The room being built is finished inside `beginBackgroundTask`.
  - A room still being scanned is discarded.
  - The final StructureBuilder run happens, and the host closes with `endReason: "background"`.
- **RoomPlan error on one room** (`exceedSceneSizeLimit`, `worldTrackingFailure`):
  - that room is lost;
  - the host shows "Bu oda kaydedilemedi ({reason}). Sonraki odaya geçebilir ya da evi bitirebilirsiniz." / "This room
    could not be saved ({reason}). Go to the next room or finish the home." and goes back to "between";
  - if the next `run` does not reach `didStartWith` within 5 s (the P3-1 restart gate), the home ends with
    `endReason: "restartFailed"`.
- **The home ends** on `deviceTooHot`, or when tracking is `notAvailable` for 5 s or more
  (`MultiRoomProbeHost.swift:366-369`).
- **App killed:** room files and the ledger survive. On the next launch the uploader resumes (§5.5) and a toast says
  "Yarım kalan ev taraması kaydediliyor" / "Saving an unfinished home scan". A room built after the last layout write
  cannot be placed any more (§4.2) and gets the badge `Yerleşim bulunamadı`.
- **After any ending other than `finished`,** the review shows "Tarama yarıda kaldı; {n} oda kaydedildi. Kaldığınız
  yerden devam etme sonraki sürümde gelecek." / "The scan stopped early; {n} rooms were saved. Resuming arrives in a
  later version."

### 2.4 Review screen `src/app/rooms/home-review.tsx`
- **Rooms grouped by level,** lowest first. Data comes from `GET /homes/:id` plus the ledger states.
  - Each row: name, chip, area, and the upload state (`Kaydedildi` / `Kaydediliyor…` / `Kaydedilemedi — Tekrar dene`).
  - Badges: `Yerleşim bulunamadı` (unplaced), `Kat belirsiz` (the floor hint disagrees), `Olası tekrar` (duplicate),
    `Yerleşim tahmini` (`estimated`: fit RMS > 0.25 m, typical for stairs, or a centroid-fallback match).
- **Actions per room,** enabled only when the session has ended and its final layout is acknowledged (R4, §5.3):
  - rename (`PATCH /rooms/:id`);
  - change chip (`PATCH` space kind/roomType);
  - move to another level (`PATCH` space levelId);
  - delete (`DELETE /rooms/:id`; the P3-0 §5.3 hooks drop its connections).
- **Level rows:** rename (`PATCH` level). Default names (D3) count from the datum level, room 1's floor (§4.2):
  - TR: "Zemin kat"; above it "1. kat", "2. kat", …; below it "Bodrum kat", "2. bodrum kat";
  - EN: "Ground floor", "Floor 1", …, "Basement", "Basement 2".
- **Footer:** "{d} kapı bağlantısı bulundu" / "{d} door links found". The primary button "Bitti" / "Done" goes to the
  existing room list (P3-2e adds the home screen).
- **Not in this screen:**
  - per-room opening and object corrections: each room opens in the existing room screen afterwards;
  - no design is created automatically: the single-room flow's `createDesign` (`flow.ts:88`) is not called.

## 3. Native (`apps/mobile/modules/capabilities/ios/`)
### 3.1 `HomeCaptureHost.swift` (new, **not** DEBUG)
It is derived from `MultiRoomProbeHost` by copy-and-trim. The probe stays DEBUG-only; P3-1b changes it separately.
- **Kept from the probe:**
  - lifecycle and presenter (`MultiRoomProbeHost.swift:255-308`, `848-925`);
  - one `RoomCaptureView(frame:arSession:)` with an injected `ARSession`;
  - `shouldPresent` always returns `false`, so each room is built once (`504-510`);
  - "Odayı bitir" calls `stop(pauseARSession: false)`, then `RoomBuilder(options: [.beautifyObjects])` runs in a
    `Task.detached` inside `beginBackgroundTask` (`455-502`);
  - the restart gate (`392-404`) and the ending rules (`577-653`).
- **Removed:** the sampler, battery, memory, door residuals, loop closure, scale test, `presentFallback` and the run
  document.
- **Added:**
  - chips with pre-selection, "Kat değiştir" and a thermal observer (`ProcessInfo.thermalStateDidChangeNotification`);
  - "Son odayı sil": the last room leaves memory, its room file is marked `removed`, and the uploader deletes the
    server room if it was already saved (§5.5).
- **StructureBuilder after each room,** from room 2 on:
  - it runs `StructureBuilder(options: [.beautifyObjects]).capturedStructure(from: builtRooms)` in a `Task.detached`
    and returns to the main actor only to store the result;
  - rooms built while a run is in progress are folded into one follow-up run;
  - each successful run is gauge-aligned (§3.2) before `layout.json` is written.
- **Busy guard:** a new `CapabilityOperation.homeCapture` (`CaptureUtilities.swift:7-12`), outside `#if DEBUG`.
- **Error names:** the non-DEBUG mapping of `RoomCaptureHost.swift:571-580` (`SCENE_TOO_LARGE`, `TOO_HOT`,
  `TRACKING_LOST`, `INTERRUPTED`), plus `STRUCTURE_FAILED` and `BUILD_FAILED`.

### 3.2 `HomeCaptureMath.swift` (new, not DEBUG; pure, unit-tested)
**Room ↔ structure room matching.** The matching half of `probeMergeMovement` (`MultiRoomProbeMath.swift:217-259`)
moves out of DEBUG, without metrics:
- walls come from `placementWalls` (`SurfacePlacement.swift:219`);
- matching and fitting use the non-DEBUG `matchRoomWalls` and `fitRoomWalls` (`CaptureUtilities.swift:207-279`);
- each room's fit is "room frame → structure frame".

**Identifiers are the primary path.** In run 1, every room matched all of its walls by identifier, for example 4/4 and
21/21 walls. These counts come from the run file's `mergeMovement`, which is not committed (owner geometry); P3-1b
adds `byIdentifier` to the probe output.
- The non-identifier fallback accepts pairs within 2 m and 15° only (`CaptureUtilities.swift:221-226`), but
  StructureBuilder moved rooms by 0.2–12 m.
- So, for a room with **zero** identifier matches against a candidate structure room:
  1. pre-translate the room's walls so that their centroid sits on the candidate's wall centroid;
  2. run nearest-wall matching;
  3. accept the result only if at least 3 walls match and the fit RMS is ≤ 0.25 m.
- Otherwise the room gets `fit: null`. The run 1 merge rotations (≤ 4.8°) are within the 15° window.

**Frame gauge (fixed home frame).** The home frame is room 1's own frame, so room 1 has the identity placement.
- Every StructureBuilder run k has its own frame. Native keeps `P_i`, the current room → home placement of every room
  in memory, and for each run k:
  1. Compute `G_k`, the structure_k → home transform. It is a rigid fit (`fitRoomWalls`) between walls placed by
     `F_i^k` and the same walls placed by `P_i`, over every room that has both a fit in run k and an earlier placement.
     Walls are matched by identifier inside each room.
  2. Set `P_i = G_k ∘ F_i^k` for every room fitted in run k.
  3. A room with `fit: null` keeps its earlier `P_i`, which is still valid because the home frame never moves. A room
     never placed stays unplaced.
- Rooms whose own fit has RMS > 0.25 m (typically stairs) or that matched only through the centroid fallback are left
  out of the `G_k` fit. They are still placed by `G_k ∘ F_i^k`, and the layout marks them `estimated: true` (badge
  `Yerleşim tahmini`).
- If `G_k` cannot be computed (fewer than 2 matched walls in total), the run is treated as failed for placement.
- Y uses the same fit, through `RoomRigidFit.translationY`.

**Vertical datum (fixed).** `datumY` is room 1's floor y in room 1's own frame, which is also the home frame. It is
known as soon as room 1 is built, is written to `layout.json`, and is never recomputed, even when room 1 is removed.
Every home-frame height in the layout is relative to it.
- **Re-anchoring (P3-2b iOS review 2):** the datum and anchor change only when **no placed room remains** (for
  example, room 1 is removed before any other room was placed). The earliest live room then becomes the identity
  anchor and its floor the new datum; `layout.json` reports it in `anchor`. While any placed room remains, removing
  room 1 moves nothing.
- **Estimated gauge:** when only RMS > 0.25 m identifier fits can anchor a run (room 1 = Merdiven), G_k is computed
  from them and the run's placements are `estimated`. Their error carries into later runs, because later gauges fit
  onto these placements; centroid-fallback fits never anchor G_k.

**Storey floors.** For each `story` of the latest run, the floor height is the median home-frame floor y of its rooms
that are not STAIR_HALL, because stairs span two storeys. A storey that holds only stair rooms uses their lowest floor
y.

### 3.3 `HomeCaptureStore.swift` (new; pending store on the phone)
- **Location:** `Application Support/home-captures/<ownerKey>/<sessionId>/`.
  - It is excluded from backup and uses atomic writes.
  - **File protection (privacy review P2, decided in P3-2b):** `completeUntilFirstUserAuthentication` on the folders
    and on every write, not `complete`. Reason: the data is geometry only, excluded from backup, inside the app
    sandbox and pruned after 14 days, while a room built in the background after the screen locks must still be
    written (with `complete`, writes fail about 10 s after a lock and that room would be lost).
  - Owner validation and 14-day retention work as in `RoomScanStore.swift:10-13,35-37`.
- **Files:**
  - `session.json` `{version: 1, sessionId, startedAt, homeName, end: null | {reason, at}}`;
  - `room-<index>.json` `{version: 1, index, captureKey (UUID), chip, storyHint?, removed?, scan}`. `scan` is
    `RoomCaptureSerializer.serialize(room, session:)` without colours or marks. The file is written right after the
    build;
  - `layout.json` `{revision, ok, error?, datumY, rooms: [{index, placement: {yaw, x, z, floorY} | null, story, rms,
    estimated}], stories: [{story, floorY}]}`, in the home frame (§3.2), rewritten after each run;
  - `upload.json`: the ledger, written by JS through the bridge (§5.5).
- **Deletion:**
  - `markHomeCaptureUploaded(ownerKey, sessionId, index, {homeId, roomId, spaceId})` removes the `scan` payload of a
    room file and keeps a tombstone `{index, captureKey, uploaded: true, homeId, roomId, spaceId}`, so the mapping is
    never lost and the ledger can be rebuilt without a replay (§5.5, R3);
  - the session folder is deleted when every room is terminal (saved, deleted, removed or failed-and-dismissed) and the
    last layout is acknowledged; also when the user deletes the scan, at retention, or when capture consent is
    withdrawn (the same purge hook as `usePurgeWithdrawnRoomScans`, `rawScans.ts:88`).
- **CON-12:** geometry JSON only.
  - Never stored or sent: camera image, depth, `ARFrame`, mesh, USDZ, texture, `CapturedRoomData` archive, a
    `CapturedRoom` or `CapturedStructure` encoding, ARWorldMap (P3-5).
  - `CapturedRoom` objects live in memory for StructureBuilder only and are released at teardown.

### 3.4 Bridge (`CapabilitiesModule.swift`, next to `startCapture` at 73-76)
- **`startHomeCapture(labels, {ownerKey, sessionId, homeName})`** resolves when the host closes, with
  `{sessionId, rooms, endReason}`.
- **Events** follow the pattern of `Events("onObjectReconstructionProgress")` (line 38): `onHomeCaptureRoom
  {sessionId, index}` and `onHomeCaptureLayout {sessionId, revision}`. They are only nudges: the files are the source of
  truth.
- **File functions:**
  - `listHomeCaptures(ownerKey)`;
  - `readHomeCaptureFile(ownerKey, sessionId, name)`;
  - `writeHomeCaptureLedger(ownerKey, sessionId, json)`;
  - `markHomeCaptureUploaded(ownerKey, sessionId, index, ids)`: `ids` are UUIDs, validated;
  - `deleteHomeCapture(ownerKey, sessionId)`;
  - `deleteAllHomeCaptures(ownerKey, beforeEpochMs?)` (privacy review P5): the consent-withdrawal purge, mirroring
    `RoomScanStore.deleteAll`. It interrupts a running scan first; a session still active is deleted when the host
    releases it. Any folder that cannot be removed rejects `STORAGE_FAILED`.
- **Input validation** on every function:
  - `ownerKey` passes `RoomScanStore.validateOwner` (`RoomScanStore.swift:35-37`);
  - `sessionId` must be a canonical UUID;
  - `name` must match `^(room-\d{1,3}|layout|session|upload)\.json$`;
  - the resolved URL must stay inside the session folder;
  - anything else rejects with `INVALID_ARGUMENT`;
  - the ledger JSON is capped at 256 kB and must be a JSON object.
- **Teardown:** JS module teardown interrupts a running host (as `CapabilitiesModule.swift:204-205`).

## 4. Data mapping to the P3-0 model
### 4.1 Geometry per room (unchanged single-room path)
Each room file's `scan` is normalised by `normalizeCapture` (`normalizeCapture.ts:194`) exactly like a single scan. It
is saved with the payload the single-room review would save if the user changed nothing:
- the body building of `saveCapture` (`flow.ts:47-66`) is extracted into `buildCapturePayload(state)` and reused;
- the defaults apply: structures, ceiling areas and the level candidate; a blocked raised-area candidate is dropped;
- no colours (`stripCaptureColors`).

### 4.2 Placement (room local → home frame)
`normalizeCapture` rotates by the longest-edge angle θ and shifts by `(minX, minZ)` (`normalizeCapture.ts:236-246`):
`local = rotateY(p, θ) − m`. It must return that frame, so add `meta.frame = {rotation: θ, minX, minZ, floorY}`.

Inputs:
- the gauged placement `P(p) = rotateY(p, ψ) + t` from `layout.json` (§3.2);
- P3-0's mapping `home = rotateY(local, rotationY) + (x, ·, z)`.

Result:
- `rotationY = ψ − θ`;
- `(x, z) = rotateY(m, ψ − θ) + (tx, tz)`.

This placement is relative to the **submitted** polygon. The server re-anchors the polygon
(`rooms.service.ts:565-568`) and applies `compensateOriginShift(placement, [0,0], originShift)` (`home.ts:79-86`) in
the same transaction, as B4 does on edits. The math lives in `src/capture/homePlacement.ts` (pure).

**Heights (all in the home frame, metres):**
- **Datum:** home y = 0 is `datumY`, room 1's floor (§3.2). It never moves, so level elevations never shift when a room
  is removed or deleted. When room 1 is a stair room, its floor is still the datum; that is the stair's lower floor.
- `levelElevation = storyFloorY(story) − datumY`. Basements come out below 0.
- `spaceElevation = roomFloorY − storyFloorY(story of the room)`, set to 0 when |value| < 0.05 m. Both terms are in the
  same frame.
- **Levels are matched by elevation** (±0.5 m), never by story index, because a storey scanned below the entry
  renumbers every `story`. The server also enforces this (§5.2, §5.3). `sortOrder` is the rank by elevation.
- **Names** (D3) count from the datum level: the level at elevation 0 is "Zemin kat". A name is sent only to create a
  level. The server never renames an existing level, so the user's renames survive.

### 4.3 Connections
Computed in JS (`src/capture/homeDoors.ts`, pure) for each layout. The inputs are the saved documents from
`GET /homes/:id` (server opening ids) and the placements of §4.2.
- **Candidates:** `openings[]` of type DOOR or OPENING; windows never. `structureOpenings` are left out in P3-2.
  Openings already held by a `source = USER` connection are left out too; `HomeConnectionView` carries `source`
  (§5.3).
- **Same level only:** home-frame floor heights within 0.5 m.
- **Pairs:** mutual-nearest across different spaces, with:
  - wall directions parallel (|cos| > 0.9);
  - centre distance ≤ 0.6 m;
  - tangential offset ≤ 0.35 m;
  - at least one DOOR.
- **Kind:** DOOR if either side is a DOOR. Each opening is in at most one connection. An unmatched door stays a plain
  door.
- **Stairs (minimal):** a STAIR_HALL space gets one STAIR connection (no params, P3-0 §5.5).
  - It goes to the space on the next level up whose polygon contains the stair hall's centroid in home XZ.
  - Otherwise it goes to the nearest such space within 1 m, and otherwise there is none.
  - A `stairs` object inside another room creates nothing. Open stairs, parametric stairs and voids are P3-6.

## 5. API (`apps/api/src/homes/`)
### 5.1 Decision: save per room, then a declarative layout
| Option | For | Against |
|---|---|---|
| **A. `POST /homes/capture/rooms` for each room, plus `PUT /homes/:id/capture-layout`** (chosen) | each room is durable at once; every request is ≤ 100 kB; both calls are idempotent | two endpoints; the home's placement is one call behind |
| B. One atomic `POST /homes/capture` at the end | a single transaction | nothing is saved until the end; 17 rooms of up to about 95 kB each break the 100 kB body limit (P3-00 §4) |
| C. Existing `POST /rooms/capture` + `spaces/move` + `PATCH spaces` + `POST connections` | no new endpoint | about 4 calls per room; a throwaway one-room home per room; not idempotent; no atomic layout |

### 5.2 `POST /homes/capture/rooms`
**Body** `CaptureHomeRoomDto`: `CaptureRoomDto` (`room.dto.ts:385-446`, limits unchanged) plus:
- `captureKey`: required; a crypto-random UUID v4 generated on the device (the server accepts only v4 syntax). It is
  the idempotency key and must not be guessable;
- `homeId?`: absent for the first room;
- `homeName?`: 1–80 characters, first room only;
- `levelElevation` and `levelName`;
- `kind` and `roomType?`;
- `x`, `z`, `rotationY`, `elevation`, or `placed: false`, within the P3-0 bounds (`home.dto.ts:18-20`).
  - **Stored placement of `placed: false`:** `x = z = rotationY = elevation = 0` on the level matched by
    `levelElevation`. The client sends the last known storey's elevation, or 0 (the datum level) when there is none.
    The room then sits at the home origin until a later layout places it; the review badge comes from the layout file.

**Idempotency comes first.** It is looked up with `findUnique({ captureKey })`:
- the caller's key with a live room → `200` with the original result; nothing is written, and there is no quota or
  consent check;
- the caller's key whose room is soft-deleted → `410 CAPTURE_ROOM_DELETED`; the uploader marks the room deleted;
- another user's key → `409 CAPTURE_KEY_CONFLICT`;
- concurrent duplicates: the unique constraint raises (P2002), the transaction rolls back, and the handler re-reads
  and answers as above.

**Then, in one transaction:**
1. The consent and plan checks of `createCapture` (`rooms.service.ts:186-205`), moved into a shared helper.
2. With `homeId`: `HomesService.lock` (`homes.service.ts:213`); unknown, foreign or soft-deleted → 404
   `HOME_NOT_FOUND`. Then the limits: 200 spaces and 20 levels.
3. Without `homeId`: create the home, named from `homeName`.
4. **Level:** reuse a level of the home within ±0.5 m of `levelElevation`; an existing level keeps its name and
   elevation. Otherwise create it with `levelName` and `captureManaged = true`, and re-rank `sortOrder` by elevation.
5. **`RoomsService.create` changes** (`rooms.service.ts:456-495`). Both changes keep today's callers unchanged:
   - it returns `{ room, originShift }` (today the shift is dropped at `:474`);
   - a new option `{ withHome: false }` skips `createForRoom` (today always called at `:490`);
   - `persistDocument`, the room create and the space insert all use the caller's `tx`.
6. Create the space: kind, roomType, the placement compensated by `originShift`, `captureKey` and
   `captureManaged = true`.

**After commit:** `enqueueCapture(roomId)`, as today (`rooms.service.ts:212`).

**Response:** `{homeId, levelId, spaceId, room: RoomView, home: {updatedAt}}`.

### 5.3 `PUT /homes/:id/capture-layout` (declarative, idempotent)
**Decision (blocker 2):** the body is the full desired state, and the server diffs **capture-sourced** connections.

Why not a revision number with a no-op for an equal or older revision?
- A revision guard makes the retry of one request safe, but it still needs `removeIds` and `newKey` levels, so it
  churns connection ids.
- It cannot tell capture-made connections from the user's.
- A desired-state PUT is idempotent by construction. Unchanged pairs keep their ids, and user connections are never
  touched.
- Order is guaranteed by the sequential uploader (§5.5). Each body is complete, so a replayed older body is
  overwritten by the next one.
- `baseUpdatedAt` is not used. The home lock still serialises writers.

**Body:**
```
{ levels: [{ elevation, name }],                       // desired levels of capture spaces
  spaces: [{ captureKey, levelElevation, x, z, rotationY, elevation } | { captureKey, placed: false }],
  connections: [{ kind: DOOR|OPENING|STAIR, a: {captureKey, openingId?}, b: {captureKey, openingId?} }] }
```
- **Ids:** spaces are referenced by `captureKey`, not `spaceId`, so the body survives a lost ledger. An unknown key or
  another home's key → 404.
- **Which keys (R5):** the body lists only the keys the ledger holds as `saved`, never `pending` ones. The uploader
  sends a layout after every saved room, so the saved rooms get placements and connections even while the queue is
  paused (quota, consent).
- **One transaction under the home lock:**
  1. Upsert the levels by elevation (±0.5 m, as in §5.2). An existing level keeps its name and elevation; a new one is
     created with the body's name and `captureManaged = true`. Re-rank `sortOrder`.
  2. Place the listed spaces, each compensated by its stored anchor. A `placed: false` space keeps its placement.
     **A space with `captureManaged = false` is not touched (R4)** and is reported in `skipped[]` with `USER_EDITED`.
  3. Diff the connections where `source = CAPTURE`: delete the ones not in the body, and insert the missing ones with
     every P3-0 `addConnection` rule (`homes.service.ts:532-584`, `homes.rules.ts:21-39`). Connections with
     `source = USER` are never touched, and their openings stay "in use".
     **An insert that fails with `OPENING_IN_USE` or `OPENING_UNKNOWN` is skipped, not fatal (R1):** it is reported
     in `skipped[]`, and the placements still apply. Other errors (foreign ids, limits) still fail the transaction.
  4. Delete levels left without live spaces, but only levels with `captureManaged = true`. A level the user added with
     `addLevel` is never deleted here (R6).
- **Caps:** `levels` ≤ 20, `spaces` ≤ 200, `connections` ≤ 300. The worst case is about 80 kB, under 100 kB.
- **Errors:** foreign or unknown ids → 404; limits → 422 `HOME_LIMIT`; a soft-deleted home → 404 `HOME_NOT_FOUND`.
  A capture home whose only room was moved away by `moveSpace` (`homes.service.ts:501-511`) also answers 404: its key
  went with the space, and the source home was soft-deleted. The uploader treats this as the 404 reset (§5.5, R6).
- **Response:** `HomeDetailView` plus `skipped: [{ kind: 'connection' | 'space', ref, code }]`. An identical retry
  returns the same body and writes nothing but `updatedAt`.
- **`HomeConnectionView` gains `source`** (`homes.service.ts:76`), so `homeDoors` leaves out openings held by USER
  connections (§4.3) and skips stop recurring.
- **No PUT after review edits (R4):**
  - Client rule: once the session has ended and `sentRevision` equals the final `layout.json` revision, no further
    PUT is sent for that session. The review's edit actions unlock only at that point (§2.4).
  - Server guard, for a late or resumed PUT (for example after a quota pause): `PATCH /homes/:id/spaces/:spaceId` and
    `POST …/spaces/move` set `captureManaged = false`, and step 2 skips such spaces. Level renames are never undone,
    because step 1 never renames an existing level.

### 5.4 Schema (additive migration `<ts>_home_capture`)
- **`HomeSpace.captureKey`** `String? @unique @db.Uuid @map("capture_key")`. It is a plain Prisma unique: Postgres
  allows many NULLs, so no raw partial index is needed and there is no schema drift.
- **`HomeConnection.source`** `ConnectionSource @default(USER)`, with `enum ConnectionSource { USER CAPTURE }`.
- **`HomeSpace.captureManaged`** and **`HomeLevel.captureManaged`**, `Boolean @default(false)`, set only by the capture
  endpoints; a user edit of a space clears its flag (R4). Constant defaults, so no table rewrite.
- **Copy and share never copy `captureKey`:** `copyDocument` (`rooms.service.ts:498-512`) and copy-invite
  (`sharing.service.ts:216`). A test asserts this.
- **`moveSpace`** (`homes.service.ts:468`) moves the space row, so the row keeps its key and gets
  `captureManaged = false`; the source home's 404 is handled as in §5.3.
- Applied only to `keyif_roomplan` and `keyif_roomplan_e2e`; live needs the owner's go.

### 5.5 Upload ledger (blocker 1) — `upload.json`, JS-owned
```
{ version: 1, sessionId, homeId: string | null, homeName,
  rooms: { [index]: { captureKey, state: 'pending'|'saved'|'failed'|'removed'|'deleted', roomId?, spaceId?, error? } },
  layout: { sentRevision: number | null } }
```
- **Write order for each room:**
  1. POST;
  2. on any 2xx (201 created, 200 replay), write the ledger (`saved`, ids, and `homeId` from the first room);
  3. only then `markHomeCaptureUploaded`, with the ids, which the tombstone keeps.

  If the app is killed between the commit and step 2, the retry uses the same `captureKey` and returns the original
  ids, the first room's home included. So the next room is never posted without `homeId`. Rooms are posted strictly
  one at a time.
- **Ledger loss** (corrupt or missing file), **R3 — ids in the tombstone (chosen):**
  - a tombstone already holds `{homeId, roomId, spaceId}` (§3.3), so its ledger entry is rebuilt locally as `saved`;
  - a room file that still has its `scan` was never marked, so it is replayed by POST with its key (200 or 410);
  - a stale tombstone (its room deleted on the server) shows up as a 404 or 410 on the next layout or delete, and is
    then marked `deleted`.

  Why not an owner-scoped `GET /homes/capture/rooms/:captureKey`? Under the write order, a tombstone only ever exists
  after its ids were known, so the ids cost a few bytes on the phone. A lookup endpoint would be one more API surface,
  more e2e tests, and a key-probing path to guard, all for a case the tombstone already covers.
- **"Son odayı sil":** a `saved` room → `DELETE /rooms/:id` with the ledger's `roomId`, then `deleted`. A `pending`
  room → `removed` without a POST.
- **Reset rules:**
  - **404 `HOME_NOT_FOUND`** on a room POST or a layout: the home was soft-deleted. P3-0 soft-deletes it when its last
    room goes (`homes.service.ts:274-279`), and so does `moveSpace` when the home's only room moves out. Set
    `homeId = null`, mark every `saved` room `deleted`, and post the remaining `pending` rooms without `homeId`. They
    form a new home, with no duplicates thanks to the keys.
  - **410:** mark that room `deleted`.
  - **`QUOTA_EXCEEDED`, `CAPTURE_CONSENT_*`, `FEATURE_NOT_IN_PLAN`:** the queue pauses and the rooms stay `pending`
    (§6).
  - **A normalisation error:** the room is `failed` and stays on the phone until the user dismisses it or deletes the
    scan.
- **Layout (R5):** after each saved room, and again after the final `layout.json`, the uploader sends the latest
  revision over the `saved` keys only and records `sentRevision`. Revisions waiting in between are coalesced. A pause
  stops room POSTs, not layouts. The R4 client rule ends the PUTs.

### 5.6 Quota (Q-A still deferred)
The interim rule is **owner decision D1**:
- every room of a home scan counts as one room against `room_quota`, as today (`entitlements.service.ts:93-95`);
- a replay counts nothing;
- on `QUOTA_EXCEEDED` the uploader pauses, the remaining rooms stay on the phone, and the review offers "Planınızı
  yükseltin" / "Upgrade your plan" (`/plans?reason=quota`).

The owner's test account runs on premium in the local `keyif_roomplan` DB only (P3-0 §8).

## 6. JS (`apps/mobile/src/`, parts 2c and 2e)
- **`capture/homeCapture.ts`:** the native wrapper, events, and `isHomeCaptureAvailable()`.
- **`capture/homeCapture.api.ts`:** the two endpoints, through the regenerated api-client.
- **`capture/homeUploader.ts`** + `useHomeCaptureStore` (zustand). It runs one sequential queue per session, driven by
  the ledger (§5.5).
  - **For each room:** read the file, normalise, build the payload, compute the placement, POST, write the ledger,
    then mark it uploaded.
  - **Then the layout,** after each saved room and at the end (§5.5): fetch `GET /homes/:id`, compute the doors over
    the `saved` keys while leaving out USER-held openings, then `PUT capture-layout`. Log `skipped[]` and show nothing
    to the user. No PUT once the final revision is acknowledged (R4).
  - **Retries:** with backoff on network errors and 5xx.
  - **Pausing:** the error routes come from `captureErrorRoute` (`flow.ts:33-41`).
  - **Resume:** on app start and on foreground, it lists the signed-in owner's pending sessions and resumes them.
- **Pure helpers:** `capture/homePlacement.ts` (§4.2) and `capture/homeDoors.ts` (§4.3).
- **`capture/normalizeCapture.ts`:** returns `meta.frame` (§4.2); nothing else changes.
- **`capture/flow.ts`:** extract `buildCapturePayload` (§4.1); `saveCapture` keeps its behaviour.
- **Screens in 2c:** `rooms/capture.tsx` (entry) and `rooms/home-review.tsx` (§2.4). Until 2e ships, a room of a
  multi-room home shows in the existing room list as before.
- **i18n:** `capture.home.*` in TR and EN.
- **From the P3-2b reviews (P3-2c tasks):**
  - wire `deleteAllHomeCaptures` into the consent-withdraw flow (with `usePurgeWithdrawnRoomScans`);
  - the upload queue stops while capture consent is inactive;
  - re-check `principal.id` after each `await` in the uploader (a sign-out or account switch mid-upload);
  - reset the level mapping whenever `layout.json`'s `anchor` changes (the datum was re-measured);
  - consent text (privacy review P7), added to the capture consent, and bump `CAPTURE_CONSENT_TEXT_VERSION`:
    - TR: "Bir evi birden çok odayla taradığında, oda geometrisi Renoda'ya gönderilene kadar bu telefonda en fazla
      14 gün bekleyebilir; bu izni geri çektiğinde veya taramayı sildiğinde bekleyen veriler silinir."
    - EN: "When you scan a home with several rooms, the room geometry may wait on this phone for up to 14 days until
      it is sent to Renoda; it is deleted when you withdraw this consent or delete the scan."
- **Part 2e** (§9) adds:
  - `homes/[id].tsx`: the home name and its levels with their rooms; tapping a room opens the existing room screen;
  - the `(tabs)/rooms.tsx` grouping: a home with `spaceCount > 1` becomes one row "{name} · {n} oda · {k} kat";
  - `homes.*` strings;
  - the native mini plan.

  The 2D/3D home view is P3-3.

## 7. Edge cases
| Case | Behaviour |
|---|---|
| Room build fails (`RoomBuilder` error) | the room is lost; a message is shown and the host returns to "between"; earlier rooms are untouched |
| StructureBuilder fails, or `G_k` cannot be computed | rooms are still saved; earlier rooms keep their placements (§3.2); new rooms are saved with `placed: false` and get the badge `Yerleşim bulunamadı`; the next good run places them; manual placement is P3-3 |
| Room built after the last layout write, then the app is killed | it can never be re-fitted (no `CapturedRoom` on disk, CON-12); it stays `placed: false` with the badge |
| Room without identifier matches and no centroid-fallback fit | `fit: null`; it keeps its earlier placement or stays unplaced |
| Fit RMS > 0.25 m (stairs), or a centroid-fallback match | placed, left out of the `G_k` fit, badge `Yerleşim tahmini` |
| A capture door on an opening the user already linked | the PUT skips it (`skipped[]`, `OPENING_IN_USE`); the rest applies |
| The user edits a room in review, then a late PUT arrives | the PUT skips that space (`captureManaged = false`, R4) |
| Duplicate or rescan | "Son odayı sil" during the session; in review, a room whose home-frame polygon overlaps another on the same level by more than 60 % of the smaller area gets `Olası tekrar`, and the user deletes one |
| Room too big for RoomPlan (`exceedSceneSizeLimit`) or more than 40 vertices (`TOO_COMPLEX`) | the room is not saved; hint "Odayı iki parça halinde tarayın" / "Scan the room in two parts" |
| Room 1 is `Merdiven`, or room 1 is removed | nothing moves: the home frame and the datum stay room 1's (§3.2, §4.2); only when no placed room remains does the earliest live room re-anchor the home (`anchor` changes) |
| Room on the wrong storey | a `storyHint` that disagrees with the structure → `Kat belirsiz`; fixed with "move to level" in review |
| 20+ rooms | a soft banner; the hard stop is only the API limit (200 spaces, 20 levels) |
| Thermal `.serious` / `.critical` | a banner / an automatic "Evi bitir" after the current build |
| Network down (basement) | rooms queue on the phone, and the upload resumes later |
| Stair space ceiling above `ROOM_CEILING_MAX` | clamped with `CEILING_CLAMPED` (`normalizeCapture.ts:287-292`), as today |
| All saved rooms deleted mid-upload | the home is soft-deleted, and the ledger resets (§5.5) |
| Android, no LiDAR, iOS < 17 | the entry is hidden; a call returns `UNSUPPORTED` |
| Sign-out mid-upload | the queue stops; the files stay under that owner key until retention or the next sign-in |

## 8. Tests
1. **Swift** (`modules/capabilities/tests`, synthetic data):
   - `HomeCaptureMathTests`:
     - matching by identifier;
     - the centroid fallback, with accept and reject cases;
     - a fit that recovers a known ψ and t, including the sign convention;
     - the **frame gauge across runs:** run 2 and run 3 in different frames give the same home placements within
       1 mm, and a room with `fit: null` in run 3 keeps its run 2 placement;
     - storey floors with stairs excluded, and a storey of stairs only;
     - the `fit: null` cases.
   - `HomeCaptureStoreTests`: atomic writes; owner validation; retention; mark-uploaded keeps a tombstone; the removed
     flag; ledger write and read; and bridge rejection of a bad `sessionId`, a bad name, `../`, or an oversize ledger.
   - A pure `HomeCapturePhase` state machine, extracted from the host: finish during a build, background during
     stopping, an error back to "between", thermal critical, the restart gate.
   - `HomeCaptureReleaseGuardTests.py`: the new files contain no `ARWorldMap`, no `CapturedRoomData`
     export/encode, no `USDZ`, no `capturedImage`, and no `Codable` encoding of `CapturedRoom`.
2. **API e2e** (`apps/api/test/home-capture.e2e.ts`):
   - **Creation:**
     - the first room creates home + level + space + room, and no design;
     - the next rooms go into the same home with a new level;
     - a level within ±0.5 m is reused, with no duplicate level.
   - **Idempotency:**
     - a replay returns the same ids and writes no room, consent row or quota use;
     - a parallel replay behaves the same;
     - a **replay of a deleted room** → 410;
     - **killed between the POST commit and the ledger write:** a replay without `homeId` returns the original home;
     - another user's key → 409.
   - **Isolation:** a foreign `homeId` or foreign `captureKey`s in the layout → 404; a soft-deleted home → 404
     `HOME_NOT_FOUND`.
   - **Limits:**
     - levels, spaces and connections, using seeded near-limit rows → 422;
     - a free plan at room 2 → `QUOTA_EXCEEDED`, with nothing written;
     - consent required or outdated; capture not in the plan;
     - a **room body just under 100 kB, home fields included**, passes; just over → 413.
   - **Geometry:** originShift compensation, with a polygon min ≠ 0 and the home corners unchanged.
   - **Layout:**
     - one invalid connection rolls back the placements;
     - **a retry after a lost response** gives the same result, the same connection ids and no error;
     - USER connections and their openings are never touched;
     - **R1:** a USER connection holds an opening that the capture also wants, so that connection lands in `skipped[]`
       with `OPENING_IN_USE`, while the placements and the other connections apply; the same with a vanished opening
       (`OPENING_UNKNOWN`); `HomeConnectionView.source` is returned;
     - **R4:** after `PATCH` of a space (or `move`), a PUT leaves that space alone and reports `USER_EDITED`;
     - **R2:** a level upsert reuses the level within ±0.5 m and keeps its user-given name;
     - **R5:** a PUT listing a key that is not in the home → 404;
     - empty capture levels are removed, while an empty level added by `addLevel` stays (R6).
   - **Sweep, copy and move:** `sweepUser` never deletes a capture home; copy and share never copy `captureKey`; a
     moved one-room capture home answers 404 to a later PUT.
3. **Jest:**
   - `homePlacement`:
     - a round trip: a synthetic room, rotated and translated, then normalised and placed, comes back to its home
       corners within 1 mm;
     - the elevation formulas with **`datumY` ≠ 0** (for example, room 1's floor y = −1.5);
     - a basement scanned after the ground floor;
     - **R2:** with room 1 a stair, or room 1 removed, the level elevations stay unchanged;
     - default names.
   - `homeDoors`: mutual nearest; the parallel filter; the 35 cm and 0.6 m bounds; windows ignored; one connection per
     opening; the stair rule.
   - The uploader:
     - sequential posting, ledger written before mark;
     - a retry after a network error uses the same key;
     - a pause on quota;
     - resume from the files and the ledger;
     - ledger rebuild from tombstones with ids, without a replay (R3);
     - the 404 reset (including after `moveSpace`) and the 410 drop;
     - layout coalescing; layouts continue over the `saved` keys during a quota pause (R5);
     - no PUT after the final revision is acknowledged (R4);
     - "Son odayı sil" after an upload deletes the server room.
   - Screens: `capture.tsx` entry visibility and consent gating; `home-review` grouping and badges (2e: rooms-tab
     grouping).
4. **Owner phone protocol** (dev client, unplugged, detector off). Results go into `P3-2-validation.md`.
   1. Two adjacent rooms on one floor → one DOOR connection.
   2. The whole 4-storey home in one session → 4 levels in the right order, with names; the P3-1 room count reached.
   3. Airplane mode for three rooms, then back online → every room uploads, with no duplicates.
   4. Lock the phone mid-room → the earlier rooms are kept, and the review explains.
   5. Kill the app after room 3, then relaunch → the upload resumes into the **same** home.
   6. "Son odayı sil" and a deliberate rescan → the badge `Olası tekrar`.
   7. Every saved room opens and saves in the existing room screen (regression).
   8. The single-room "Taramayı başlat" is unchanged.
   9. P3-2b device checks (review fixes):
      - **iOS 1:** tap "Evi bitir" with 2+ rooms, then background or kill the app during "finishing" → `session.json`
        has `end.reason` = the original reason (not missing) and the review opens with every saved room.
      - **iOS 4:** a StructureBuilder failure (if seen, e.g. two overlapping scans of one room) → the next room or the
        end runs StructureBuilder again; the end tries at most one retry and still closes.
      - **iOS 5:** "Evi bitir" with many rooms on a warm phone → the modal closes within about 15 s even when the
        final run is slow; rooms not placed by it show `Yerleşim bulunamadı`.
      - **iOS 8:** "Son odayı sil" → the room leaves the status count and its server room is deleted; if the status
        shows the remove-failed message, the room stays counted and is still uploaded.

## 9. Parts (each one: spec slice → implement → reviewers → commit)
- **P3-2a API:**
  - work: the migration (`captureKey`, `source`, `captureManaged` ×2), both endpoints, `source` in
    `HomeConnectionView`, the `captureManaged` reset in `PATCH space` and `move`, the `createCapture` and `RoomsService.create`
    refactor, e2e tests, api-client regeneration;
  - reviewers: API, security.
- **P3-2b native:**
  - work: the host (without the mini plan), the math including the gauge and the fallback, the store and ledger file,
    the bridge with validation, Swift tests, the release/CON-12 guard;
  - reviewers: iOS/RoomPlan, privacy.
- **P3-2c JS:**
  - work: the wrapper, the uploader and ledger, placement, doors, the `normalizeCapture` frame,
    `buildCapturePayload`, the entry and review screens, i18n, Jest;
  - depends on the contracts of 2a and 2b, and can start against mocks;
  - reviewers: code, mobile UX, accessibility.
- **P3-2d:** the owner phone protocol and `P3-2-validation.md`. It needs 2a–2c only.
- **P3-2e (optional before P3-3):** `homes/[id].tsx`, the rooms-tab grouping and the native mini plan;
  - reviewers: mobile UX, iOS.

2a and 2b can run in parallel.

## 10. Owner decisions (decided 2026-10-30: "hepsine evet", the recommended option for each)
- **D1 Quota (Q-A):** interim rule accepted. Each scanned room counts as one room against `room_quota`; replays count
  nothing. Q-A itself stays open for later.
- **D2 Chip set:** the 14 chips are confirmed: Balkon → OUTDOOR, Depo → OTHER. `Bahçe` stays hidden until a garden
  method exists.
- **D3 Naming:** the default home name is "Evim". Levels are named from the entry floor (the datum level), as in §2.4:
  "Zemin kat", "1. kat", "Bodrum kat", "2. bodrum kat", and so on. The user can rename them.
- **D4 Release:** behind `EXPO_PUBLIC_HOME_CAPTURE` (on in dev and test builds) until §8.4 passes. Turning it on by
  default is a later owner call.
- **D5 Pending store:** up to 14 days on the phone.
  - The privacy reviewer checks the consent text.
  - If it is not covered, one sentence is added to the capture consent (TR and EN) in P3-2c.
  - Privacy review result (P7): not covered. P3-2c adds, and bumps `CAPTURE_CONSENT_TEXT_VERSION`:
    - TR: "Bir evi birden çok odayla taradığında, oda geometrisi Renoda'ya gönderilene kadar bu telefonda en fazla
      14 gün bekleyebilir; bu izni geri çektiğinde veya taramayı sildiğinde bekleyen veriler silinir."
    - EN: "When you scan a home with several rooms, the room geometry may wait on this phone for up to 14 days until
      it is sent to Renoda; it is deleted when you withdraw this consent or delete the scan."

## 11. Review fixes (rev 2 and rev 3)
| # | Finding | Fixed in |
|---|---|---|
| 1 | Blocker: durable upload ledger, reset rules | §3.3 (`upload.json`, tombstones), §3.4 (`writeHomeCaptureLedger`), §5.5, §7, §8.2, §8.3 |
| 2 | Blocker: idempotent `capture-layout` | §5.1, §5.3 (declarative PUT; diff of `source = CAPTURE` connections; captureKey references; no `baseUpdatedAt`), §5.4 (`ConnectionSource`), §8.2 |
| 3 | Should: frame gauge | §3.2 (frame gauge), §4.2, §7, §8.1 |
| 4 | Should: matching relies on wall identifiers | §3.2 (run 1 `byIdentifier` counts, centroid pre-translation fallback, else `fit: null`), §7, §8.1 |
| 5 | Should: elevation formula mixes frames | §4.2 (heights), §8.3 (entry floor ≠ 0) |
| 6 | Should: `RoomsService.create` changes | §5.2 step 5 |
| 7 | Should: replay of a deleted room | §5.2 (410 `CAPTURE_ROOM_DELETED`), §5.5, §8.2 |
| 8 | Should: server-side level reuse | §5.2 step 4, §5.3 step 1, §8.2 |
| 9 | Should: plain unique; never copy `captureKey` | §5.4, §8.2 |
| 10 | Should: bridge input validation | §3.4, §8.1 |
| 11 | Nit: scope | §2.2, §2.4, §6, §9 (P3-2e) |
| 12 | Nit: entry storey fallback | §3.2 (stairs-only storey), §4.2 (fixed datum, which replaces the rev 2 entry-storey fallback; see R2), §7 |
| 13 | Nit: tests to add | §8.1 (gauge), §8.2 (layout retry, commit/ledger kill, deleted replay, near-100 kB body) |
| R1 | PUT stuck on `OPENING_IN_USE` / `OPENING_UNKNOWN` | §5.3 (skip + `skipped[]`, `source` on `HomeConnectionView`), §4.3, §6, §7, §8.2 |
| R2 | Moving vertical datum, level names | §3.2 (fixed `datumY`), §3.3, §4.2 (datum, names on create only), §5.2 step 4, §5.3 step 1, §7, §8.2, §8.3 |
| R3 | Ledger rebuild cannot replay tombstones | §3.3 and §3.4 (ids in the tombstone), §5.5 (chosen over a lookup endpoint, with the reason), §8.3 |
| R4 | A late PUT undoes review edits | §2.4 (edits unlock after the final layout), §5.3 (client rule + `captureManaged` guard), §5.4, §7, §8.2, §8.3 |
| R5 | Layout waits for a drained queue | §5.3 (saved keys only), §5.5 (layout after each saved room), §6, §8.2, §8.3 |
| R6 | Nits | §3.2 (stairs and fallback left out of `G_k`, `estimated`), §2.4 (badge), §5.2 (`placed: false` placement), §5.3 and §5.4 (`moveSpace` 404; only capture levels deleted), §8.2 |

## Architect review (2026-10-30)
**Verdict: APPROVE WITH CHANGES** (2 blockers, fix in the spec before P3-2a/2b start).

Verified correct: placement math. `fitRoomWalls` maps (x,z) → (c·x + s·z + tx, −s·x + c·z + tz)
(`CaptureUtilities.swift:255-279`), the same as `rotateY` (`home.ts:58-62`) and `normalizeCapture`'s `rotate`
(`normalizeCapture.ts:238`); Y rotations commute, so `rotationY = ψ − θ`, `(x,z) = rotateY(m, ψ−θ) + t` is right. Lock
order (home row first via `lock`, `homes.service.ts:213`) and option A over B/C are sound.

1. **Blocker — no durable upload ledger.** Room files are deleted once uploaded (§3.3) and `session.json` holds no
   `homeId`, level ids or per-index `roomId/spaceId`. After a kill between rooms, room N+1 is posted without `homeId`
   (a second home), the layout snapshot cannot name earlier `spaceId`s, and "Son odayı sil" after upload has no room id.
   Add a ledger (`upload.json` or a persisted store): `{homeId, levels:[{id, elevation}], rooms:{index:{captureKey,
   roomId, spaceId, state}}}`, written before `markHomeCaptureUploaded`; keep a tombstone instead of losing the mapping.
   Deleting the only room soft-deletes the home (`homes.service.ts:274-279`): define the ledger reset.
2. **Blocker — `capture-layout` is not idempotent.** A lost response plus retry fails: `removeIds` already deleted → 404,
   `baseUpdatedAt` already bumped → 409. It also churns connection ids and would remove connections not made by the
   capture. Make connections declarative (desired set for capture-made connections; the server diffs; mark them with a
   `source`/capture flag) or store a layout `revision` on the home and treat an equal/older revision as a 200 no-op.
3. **Should — frame gauge.** Each StructureBuilder run has its own frame; the snapshot re-places only fitted rooms. A
   room with `fit: null` in the latest run, or built after the last layout before a kill (no `CapturedRoom` survives on
   disk under CON-12, so it can never be re-fitted), is stranded in a stale frame. Align every run to the previous one
   (rigid fit over rooms fitted in both) so the home frame is fixed from room 1; then unfitted rooms stay valid.
4. **Should — matching relies on preserved wall identifiers.** The non-id fallback needs ≤ 2 m and ≤ 15°
   (`CaptureUtilities.swift:206-243`), but StructureBuilder moved rooms 0.2–12 m (P3-1 §3.1). Quote run 1's
   `byIdentifier` counts here; for rooms without id matches, pre-translate by centroid before nearest-wall matching, or
   return `fit: null`.
5. **Should — elevation formula mixes frames (§4.2).** `roomFloorY` is absolute structure Y, `levelElevation` is
   entry-relative. Use `space elevation = roomFloorY − storyFloorY(level)`; add a Jest case with entry floor ≠ 0.
6. **Should — `RoomsService.create` changes.** It drops `originShift` (`rooms.service.ts:473`) and always calls
   `createForRoom` (`:490`); state both changes (return `originShift`, opt-out flag) and that `persistDocument` and the
   space insert share the caller's `tx`.
7. **Should — replay of a deleted room.** The space survives a room soft delete, so a replay returns 200 with a deleted
   room / soft-deleted home. Return a distinct result (e.g. `410 CAPTURE_ROOM_DELETED`) so the uploader drops it.
8. **Should — server-side level reuse.** `level: {elevation, name}` should reuse an existing level within ±0.5 m under
   the lock and set `sortOrder`, as a guard against client-state loss (no duplicate levels).
9. **Should — plain unique.** A Prisma `@unique` on nullable `captureKey` already allows many NULLs in Postgres; no raw
   partial index needed, `findUnique` works, no schema drift. Copy/share paths must never copy `captureKey`.
10. **Should — bridge input.** `readHomeCaptureFile` must whitelist `room-\d{1,3}\.json|layout\.json|session\.json`
    (plus the ledger) and validate `sessionId` as a UUID (path traversal); owner key as `RoomScanStore.validateOwner`.
11. **Nit — scope.** Rooms-tab grouping, `homes/[id].tsx` and the native mini plan could be a separate part
    (P3-2e) or P3-3; the review screen is enough to validate capture.
12. **Nit — entry storey fallback** when room 1 is `Merdiven` (stairs excluded from storey floors) or is removed.
13. **Nit — tests to add:** layout retry after a lost response; kill between POST commit and ledger write; replay of a
    deleted room; frame gauge across runs; a positive near-100 kB room body with the home fields.

## Re-review (2026-10-30)
**Verdict: APPROVE WITH CHANGES.** Blockers 1 and 2 are closed in design. Findings 3–13 are addressed. No new
blocker. R1 and R2 must go into the spec before P3-2a starts; the rest can be settled in the part specs.

Closed: ledger write order (POST → ledger → mark) plus key replay covers a kill after commit; 404 and 410 reset rules;
declarative PUT keyed by `captureKey`; diff limited to `source = CAPTURE`; frame gauge; centroid fallback with
≥ 3 walls and RMS ≤ 0.25 m; elevation formula in one frame; `create` returns `{room, originShift}` with `withHome:false`;
410 replay; server-side level reuse; plain `@unique`; bridge whitelist. Migration is safe: an enum plus a column with
a constant default (no table rewrite on PG ≥ 11, old rows become USER, P3-0 `addConnection` keeps the USER default),
and a unique index on a new, all-NULL column. Lock order stays home-first in POST, PUT, `lockRoomHome` and `moveSpace`.

- **R1 (should, before 2a) — the PUT can get stuck for good.** Inserting a CAPTURE connection whose opening is already
  used by a USER connection (`OPENING_IN_USE`), or whose opening no longer exists (`OPENING_UNKNOWN`), fails the whole
  transaction on every retry. Skip those connections and report them as `skipped[]`, so placements still apply. Also
  add `source` to `HomeConnectionView` (`homes.service.ts:76`) so `homeDoors` can leave USER-held openings out. Add an
  e2e test: a USER connection on an opening the capture also wants.
- **R2 (should, before 2a) — the vertical datum moves.** §4.2 recomputes the entry storey when that room is removed.
  Every level elevation then shifts by a storey height, and `±0.5 m` matching reuses the wrong levels and keeps their
  names. The gauge already fixes the home frame, so fix the datum too: room 1's storey floor y, measured at first fit
  and never recomputed. Upserts change a level name only when the server creates the level, so the user's renames
  survive.
- **R3 (should) — ledger rebuild cannot replay from tombstones.** A tombstone has no `scan`, so it cannot form a valid
  `CaptureHomeRoomDto`, and DTO validation runs before the idempotency lookup. Add a small lookup,
  `GET /homes/capture/rooms/:captureKey` (owner-scoped; returns 200 ids, 410 or 404), or keep the ids in the tombstone.
- **R4 (should) — review edits vs a later PUT.** A PUT re-places every listed space and re-upserts levels, so a late or
  resumed PUT after the review's "move to level" undoes the user's edit. State that no PUT follows once `sentRevision`
  equals the final revision and the session has ended, or have the PUT skip spaces edited after the capture.
- **R5 (should) — the layout waits for a drained queue.** While the queue is paused (quota, consent), the saved rooms
  never get connections or a re-placement. Send the layout over the `saved` keys only (never `pending` ones, which
  would 404).
- **R6 (nit):**
  - leave fits with RMS > 0.25 m (stairs) out of the `G_k` fit;
  - give centroid-fallback matches the `Yerleşim tahmini` badge;
  - define the stored placement of a `placed: false` space;
  - a one-room capture home moved by `moveSpace` (`homes.service.ts:501-511`) takes its `captureKey` along, so a later
    PUT on the old home answers 404; treat that like the 404 reset;
  - step 4 also deletes the user's empty `addLevel` levels.

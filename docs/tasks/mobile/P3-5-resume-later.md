# P3-5 — Resume later: add rooms to a home on another day (A), snap at a shared door (B), relocalise (C)

Status: spec rev 1 for architect and privacy review, 2026-11-14. Parents: [P3-00-vision.md](P3-00-vision.md) §3.6 point 6, §9
decision 4 ("wanted in the first release unless it makes the work much harder"); [P3-0-home-model.md](P3-0-home-model.md) §8 Q-C
(owner 2026-10-30: the ARWorldMap may be stored on the device; stays there by default; details here). Builds on
[P3-2](P3-2-multi-room-capture.md), [P3-3d](P3-3d-manual-placement.md), [P3-3f](P3-3f-shared-walls.md),
[P3-1-results.md](P3-1-results.md). Code refs are `apps/mobile/...` unless stated. Nothing in this file is built.

## 1. Facts from the code and docs (what is true today)

1. **One session = one home = one app-owned `ARSession`, many RoomPlan runs.** `HomeCaptureHost` owns `private let arSession = ARSession()`
   (`modules/capabilities/ios/HomeCaptureHost.swift:110`) injected into one `RoomCaptureView`. Each room is one
   `captureSession.run(configuration: RoomCaptureSession.Configuration())` (`:476`), ended with `stop(pauseARSession: false)` (`:433`),
   built alone with `RoomBuilder` and written at once to `HomeCaptureStore` (`:595-636`). After each room `StructureBuilder` runs over the
   in-memory `CapturedRoom`s (`:691-745`); `HomeCaptureMath.swift` gauge-fits every run into the **home frame = room 1's frame**
   (P3-2 §3.2). "Evi bitir" does the final run, `stop(pauseARSession: true)`, and `tearDown()` releases rooms and the ARSession (`:745-765`, `:906`).
   The `CapturedRoom`s are never persisted (CON-12, P3-2 §3.3), so a later session cannot re-run StructureBuilder over earlier rooms.
2. **Rooms are saved one by one, but only within a session.** The uploader POSTs each room as it is built (`homeUploader.ts:40-45`,
   `POST /homes/capture/rooms`, idempotent by `captureKey`), then PUTs the whole layout (`PUT /homes/:id/capture-layout`) over the ledger's `saved` rooms only
   (`buildLayoutBody`, `homeUploader.ts:495-527`). Pending data lives in `Application Support/home-captures/<ownerKey>/<sessionId>/`, 14 days
   (`HomeCaptureStore.swift:111`).
3. **Stopping mid-home and starting again today creates a second, separate home.** `capture.tsx:181` calls
   `startHomeCapture({ ownerKey, sessionId, homeName })`: no `homeId`, the ledger starts `homeId: null` (`homeUploader.ts:318`), so the server
   makes a new `Home` (`home-capture.service.ts:123`). After any non-`finished` end, review says "Kaldığınız yerden devam etme sonraki sürümde
   gelecek" (P3-2 §2.3). The server already accepts `homeId` on `POST capture/rooms` (`home-capture.service.ts:116-122`; a room joining a live home
   costs no room-quota unit) — the phone just never sends it. `homes/[id].tsx` has no "scan more" button.
4. **Placing the second session's rooms relative to the first is manual only.** Workaround today: move spaces between homes
   (`POST /homes/:id/spaces/move`, `homes.controller.ts:124`), then use the P3-3d layout mode (`PUT /homes/:id/placements`, per room drag, snaps
   `placementSnap` incl. door-centre snap, `scanPose`, "Kaymaları düzelt" = `proposeAlignment`, P3-3d §6–§7). New rooms of one session keep their
   mutual alignment only inside their own frame; there is no group move.
5. **Two gaps in the capture layout for a resumed session (found in code, not in the specs):**
   - **G1 connections.** `captureLayout` diffs **all** `CAPTURE` connections of the home against the body (`home-capture.service.ts:240-247`,
     `diffConnections`, `home-capture.rules.ts:91`). A layout body built from the new session's rooms only would delete every door link of the earlier session.
   - **G2 frame and levels.** `placementOf` uses the new session's own frame (room 1 = identity, `datumY` = its floor). Placed as is, new rooms
     overlap the old ones at the origin, and `levelElevation` is relative to the new datum, so a session started on floor 1 would match (±0.5 m, `LEVEL_MATCH_TOLERANCE`)
     the ground level and take its name. `HomeDetail` exposes `captureManaged` but **not `captureKey`** (`homes/dto/home.response.ts:90`), so the client cannot name old spaces in a layout body.
6. **No ARWorldMap code exists.** Grep over `apps` and `packages`: the only hits are *prohibitions* — `tests/HomeCaptureReleaseGuardTests.py:5,17` (fails the build on
   `ARWorldMap|getCurrentWorldMap|worldMap`) and the header comments of `HomeCaptureStore.swift:9`, `HomeCaptureMath.swift:6`, `MultiRoomProbeHost.swift:14`. C needs a guard amendment.
7. **Measured (P3-1 results §2, §3):** one session of 17 rooms / 4 storeys / 33 min ran without a RoomPlan error, no relocalisation, tracking clean (3 s limited);
   thermal `fair`, `serious` only with the detector on after ~30 min (run 2). Doors after StructureBuilder merge: median 8 cm, max 31.4 cm tangential; merge rotation ≤ 4.8°.
   **Finding 1: each built room comes back in its own frame, not the ARKit world frame** (floor y ≈ −1.3…−1.9 m, centre near the origin on all four storeys);
   cause undecided (restart or RoomBuilder normalisation). Loop-closure rescan of room 1 gave a 37 cm / 3.2° fit.
8. **Apple API (what the repo documents, fetched 2026-10-30, `P3-1-multi-room-probe.md` §2):** `RoomCaptureSession.init(arSession:)` and
   `stop(pauseARSession:)` exist (iOS 17); the article "Scanning the rooms of a single structure" says one continuous **or relocalized** ARSession gives
   a common coordinate space. **Not verifiable from the repo — verify against Apple docs and by device probe:** (a) whether `RoomCaptureSession.Configuration`
   or `run(configuration:)` accepts or preserves an `ARWorldTrackingConfiguration.initialWorldMap`; (b) whether `run` resets the ARSession (the exterior probe
   copies `session.configuration` and calls `arSession.run(config, options: [])` directly, `MultiRoomProbeHost.swift:1235-1260`, so a direct run is possible but undocumented for RoomPlan);
   (c) `ARSession.getCurrentWorldMap` while RoomPlan runs and its `mappingStatus` (needs `.mapped`); (d) whether a relocalised RoomPlan run's `CapturedRoom` coordinates are in the old
   frame at all, given finding 1.

## 2. Problem and three levels

Owner: scan a house over several days (a floor today, the rest later) without a new home each time and without re-placing everything by hand.

| Level | What | Needs | Status |
|---|---|---|---|
| A | New session adds rooms to an existing home; the user places them (group drag, P3-3d snaps, "Kaymaları düzelt") | `homeId` into the session, layout fixes G1+G2, a "place this scan" step | partly there (server), phone missing |
| B | The user starts the new scan at a door of an already scanned room; the app proposes the group placement from the matched door | pure `doorSnapGroup` function, picker UI, A | new, no new sensor data |
| C | New session relocalises in the stored ARWorldMap and lands in the old frame | RoomPlan accepting a world map; a way to get room poses in the world frame (§1.7, §1.8) | **unknown if possible** |

**Recommendation: A → B → C, C only as the probe P3-5p.** A and B use only RoomPlan geometry the app already keeps, add no privacy surface and are
reversible. C is the only level with the privacy cost (feature points), and RoomPlan owns its session. Decision 4 is met by A+B ("resume" = continue on another day); C is a bonus if the probe passes.

## 3. A and B — design

### 3.1 UX (phone)
- **Entry points.** (1) `homes/[id].tsx`: primary button **"Odaya devam / oda ekle"** (`testID="home-add-rooms"`), shown on iOS class A where `isHomeCaptureAvailable()`
  and for the home's owner. (2) The review banner after an early end ("Tarama yarıda kaldı") gets **"Daha sonra devam et"**: it keeps the home and tells where the button is. (3) `capture.tsx` is unchanged (new home).
- **Intro** (one screen, like `homeIntro`): "Bu eve oda ekliyorsunuz: {homeName} ({n} oda). Başladığınız yere en yakın bir kapıyı seçin." Two choices:
  **"Kapıdan başlıyorum"** (B) or **"Sonra elle yerleştireceğim"** (A). Choosing a door = pick a level, a room and a door from the home (list + mini plan from `GET /homes/:id`,
  doors from `room.openings` of type door/opening, reusing `HomeRoomOpenings`/`homePlan` data). Default: the room whose connection set has an unmatched door (door without a `home_connections` row) on the top floor.
- **Capture host** (native): unchanged except a header chip "{homeName} · devam" and the existing "Kat değiştir" storyHint. Room 1 of the new session must be the room behind the chosen door
  ("Seçtiğiniz kapıdan girip bu odayı tarayın"); if the user scans another room first, B falls back to A (§3.4).
- **After "Evi bitir"** the review shows a **"Bu taramayı eve yerleştir"** card above the room list (new, `home-review.tsx`):
  - B: the proposal drawn over the old plan with the matched door highlighted, "Kapı {w} cm, kayma {d} cm", buttons **Kabul / Kapıyı değiştir / Elle yerleştir**.
  - A: the new rooms as one block beside the old plan; one-finger drag moves the **whole block**, ±1° / ±90° rotate; then the P3-3d layout mode for per-room tweaks.
  - Nothing is saved until Kabul / Kaydet. Closing without a choice leaves the rooms `placed: false` (existing badge `Yerleşim bulunamadı`, P3-3d unplaced strip).
- Texts (TR/EN keys under `capture.home.resume.*`): "Bu oda önceki taramaya {d} cm hassasiyetle bağlandı; kayma varsa 'Kaymaları düzelt'." / "Estimated from one door; use 'Fix drift' to refine."
  Always state "Kapı eşleşmesi tahmindir; ölçü değildir."

### 3.2 Data (nothing new on the API except one rule)
- **Ledger** (`HomeCaptureLedger`, `homeUploader.ts:83`): start with `homeId` set and a new field `resume?: { homeId, anchor?: { spaceId, openingId }, group?: { dx, dz, yaw, dy } }`.
  `startHomeCapture` takes optional `homeId` / `anchor` only to write them into `session.json` (`HomeCaptureSessionFile`, `homeCapture.ts:40`; additive `version: 1` fields, Swift ignores unknown keys — verify the Swift decoder).
  `scheduleHomeUpload` then POSTs rooms with that `homeId` as today.
- **`group`** is the rigid transform *new-session home frame → existing home frame* (`dx, dz` in metres, `yaw` radians, `dy` vertical in metres). It is applied in `buildLayoutBody`'s
  `placementOf` (compose before `compensateOriginShift`) and to `levelElevation`/`elevation`. It is the only new persistent number; it lives in the ledger (retention as the session) and in
  the stored `x, z, rotationY` of the spaces. `scanPose` (P3-3d) is **not** used for it: scan poses record a manual move of one room; here the capture layout writes the placement itself and rooms stay `captureManaged: true`.
- **Level names** for new elevations are derived from the *home's* sorted levels (`defaultLevelName` called with the home's datum level), not from the session datum.
- **Door match fields** (client only, in the ledger `resume.anchor` and in the proposal): old `{spaceId, openingId, width}`, new `{captureKey, openingId, width}`, `offsetAlong` (m), `gapAcross` (m), `widthDelta` (m). Cross-session door link: after the layout is
  acknowledged, one `POST /homes/:id/connections` (`kind: DOOR`, source USER by the endpoint, `homes.controller.ts:132`). USER rows are never touched by later layouts (`home-capture.service.ts:229`),
  and it needs no captureKey of the old space. **No new endpoint, no migration, no schema change.**
- **One API rule (small, additive, needs the API owner's go):** in `captureLayout` limit the CAPTURE-connection diff to rows with at least one space named in the body (fixes G1);
  today's single-session callers always name all their rooms, so their behaviour does not change. Test: a second capture's PUT leaves the first capture's door connections alone.
  Without this rule A/B cannot ship. Alternative if refused: the client sends no connections for a resumed session and creates all door links with `POST /connections` (more calls, no dedupe).

### 3.3 Engine: pure `doorSnapGroup` (new, `packages/scene-engine/src/placementDoorSnap.ts`)
- Input: old room (`HomePlanSpace` at its stored pose, the `DoorOpening`/`placementDoorSegments` of the chosen door), the new session's rooms at their capture-layout poses (home frame of the session), candidate new door.
- Output: `{ group: {dx,dz,yaw,dy}, candidates: [{newCaptureKey, openingId, widthDelta, offsetAlong, gapAcross, score}], reason }` or `NO_MATCH` / `AMBIGUOUS` / `NOT_FACING`.
- Math: from the two door segments (centre, wall direction from `placementDoorSegments`, `placementSnap.ts:189`): `yaw` makes the wall directions parallel with the new room on the **opposite** side of the wall from the old room
  (facing test by room centroids; this resolves the 180° ambiguity), `dx,dz` makes centres coincide along the wall, across the wall the gap is `max(old wall thickness, 0.10)` hold-rule of P3-3d §6
  (never snap to an invented thickness: below 0.10 m use 0.10, 0.10–0.30 keep the pair's gap — here the gap is unknown, so use the old room's measured door-frame depth if present, else 0.10 and show "≈ 10 cm"). `dy` = old floor y − new room 1 floor y (both datum-relative).
- Door pick: candidates are the new rooms' doors/openings with `|width − oldWidth| ≤ WIDTH_MISMATCH` (0.15, `homeDoors.ts:20`); `DOOR_MATCH.centre` (0.6) and `tangential` (0.35) are the **post-snap** acceptance checks reused from `captureConnections` (`homeDoors.ts:7-19`).
  One candidate in room 1 → auto; several → the user picks (door list with width and wall index).
- The group move uses `rotateAbout` / `translatePose` / `applyPlacementDraft` (`placementDraft.ts:125,131,237`). Refinement after Kabul: `proposeAlignment(input, draft, { pinned: oldSpaceIds, levelIds })`
  (`placementAlign.ts:744`) so only the new rooms move; old rooms are hard-fixed by the existing pin option; residual reasons (`DOOR_OFFSET`, `BOTH_FIXED`…) are shown as P3-3d §7 does.
- Pure and synchronous, targets under 20 ms (a handful of doors); no new dependency.

### 3.4 Fallbacks and rules
- Wrong first room, no door found, ambiguous or `NOT_FACING` → A (block beside the plan, user drags). Never place silently.
- Residual after snap above 0.35 m tangential (`DOOR_MATCH.tangential`) → "Kapı eşleşmedi" and A.
- Old room hand-placed or edited (`captureManaged: false`) is fine as anchor; its stored pose is the truth. The new group is `captureManaged: true` until the user moves a room.
- A deleted anchor room/door between choosing and saving: the proposal is dropped (409/404 handling as `reset()`, `homeUploader.ts:603`). `HOME_NOT_FOUND` on a resume session: ask "Ev silinmiş; yeni ev olarak kaydedilsin mi?" (do not silently create).
- Drift: a new session starts a fresh ARKit frame, so error is **per group** (a few cm, see door residuals) not cumulative across sessions; but chained resumes chain the door error — show the proposal's number each time.
- Level: the group's floor comes from `dy`; "Kat değiştir" storyHint stays advisory (P3-2 §2.2).

### 3.5 Tests
- Engine: `placementDoorSnap.test.ts` — facing/180° ambiguity, width gate, two candidates, `NOT_FACING`, vertical `dy`, synthetic copy of the "Evim" ground floor split into two sessions (new group placed within 5 cm / 0.5° of the single-session placement).
- API e2e: `POST capture/rooms` with `homeId` into a live home uses no room quota (`keyif_roomplan_e2e`); G1 rule: second PUT keeps the first capture's connections; foreign `homeId` 404; `POST /connections` after layout survives a later layout PUT.
- Mobile jest: `buildLayoutBody` with `resume.group` (levelElevation, names, spaces), ledger without `resume` is byte-identical output (regression), entry-point gating, intro choices, review card state machine, HOME_NOT_FOUND copy.
- Swift: `HomeCaptureStoreTests` — `session.json` with and without the new fields; `HomeCaptureReleaseGuardTests.py` stays unchanged for A/B (still forbids ARWorldMap).

### 3.5a Implementation notes for the fixes of 2026-11-15 (P3-5a, phone side)
- **Base level.** The scan starts on a level chosen on the intro card (the home's levels, or "Yeni üst kat" = highest + 3.00 m / "Yeni alt kat" = lowest − 3.00 m, a nominal storey height that is not measured; the phone has no control to change a level's height yet). It is `ledger.resume.baseElevation`; a resumed room without a group is posted unplaced at `baseElevation + own.levelElevation` (the session's own elevations are relative to its datum, the floor of its first room, so no further datum term is needed). Ledgers without it keep "lowest level" and say so in the review.
- **Review.** A resumed session without a group is reviewed as unplaced (server poses are the origin): no neighbour-door hint, no door sheet hint; duplicates are still found among the session's own rooms, from layout.json in the session frame.
- **Deleted home (§3.4).** `ledger.resume.homeGone` holds the queue (nothing is posted, scan files stay); the review asks "Ev silinmiş; yeni ev olarak kaydedilsin mi?"; only "Yeni ev olarak kaydet" clears `resume`/`homeId` and re-queues the held rooms as a new home placed by the session layout.
- **Intent on disk.** The intent is written (AsyncStorage `keyif.home-capture.resume-intents.<owner>`, no native change) and awaited before the native scan starts, and copied into the ledger by the first pass. It stays until the session is gone from `listHomeCaptures` (24 h grace) or the user chose "new home", so `reconcileLedger` can restore `resume` after a lost `upload.json`.

### 3.6 Device test steps (owner, Turkish; phone with LiDAR)
1. Evde 2 odalı bir bölüm tarayın (ör. Koridor + Banyo), "Evi bitir", "Bitti". Uygulamayı kapatın.
2. Ertesi gün: Evler → bu ev → **Odaya devam / oda ekle** → **Sonra elle yerleştireceğim** → bitişik odayı tarayın → "Evi bitir". Beklenen: oda eski odaların üstüne binmez, blok yan tarafta; bloğu sürükleyin, "Kaymaları düzelt", Kaydet. Eski kapı bağlantıları durur ("N kapı bağlantısı" sayısı azalmaz).
3. Aynı işlemi bu sefer **Kapıdan başlıyorum**: koridordaki kapıyı seçin, o kapıdan girdiğiniz odayı tarayın. Beklenen: öneri kapıyı vurgular, "kayma ≤ 10 cm" gibi bir değer; Kabul. Ölçün: iki odanın ortak kapısının merkez farkı (şerit metre) ve duvar aralığı; sonucu not edin.
4. Yanlış kapıdan başlayın (başka odanın kapısı): uygulama sessizce yerleştirmemeli, "Kapı eşleşmedi" ve elle yerleştirme sunmalı.
5. İki ayrı günde üç kez devam edin (zincir): her adımda kayma sayısını kaydedin; 3. adımda toplam kapı farkı için sayı not edin (provizyonel hedef ≤ 15 cm).
6. Eski evi silip devam etmeyi deneyin: "Ev silinmiş" iletisi çıkmalı; veri kaybı olmamalı.
Provisional acceptance: B proposal door centre error ≤ 10 cm median over 6 doors, ≤ 20 cm max; A: no overlap with old rooms on save; old connection count unchanged.

## 4. C — feasibility probe P3-5p and data/privacy rules (no product code)

### 4.1 Why it may be impossible or small
RoomPlan runs its own `ARSession` configuration (§1.8 a-d not verifiable here). Even with relocalisation, `CapturedRoom` comes back normalised to its own frame (§1.7 finding 1), and
earlier `CapturedRoom`s are not stored, so StructureBuilder cannot merge across days. C would therefore need an extra measurement: the camera world pose at room start (the app already reads `session.currentFrame?.camera` at low rate in `RoomFrameTap.swift`, no delegate)
plus a fit from room-local to world coordinates (e.g. walls vs. the camera path). The probe measures whether this is accurate enough to beat B.

### 4.2 Probe protocol (DEBUG-only host, new `ResumeProbeHost.swift` derived from `MultiRoomProbeHost`; **not** in Release; not in `HomeCaptureHost`)
Day 1: scan two rooms joined by a door (R1, R2). At "Evi bitir" call `ARSession.getCurrentWorldMap` (wait for `mappingStatus == .mapped`, record the status and time to reach it). Archive to the probe's own folder
(`Application Support/resume-probe/`, file protection `complete`, excluded from backup), record file size, plus the camera pose of R1/R2 at each room start/end and the tape measurements (owner): door width, door-centre to corner distance in both rooms, and R1-R2 shared wall thickness.
Day 2 (cold app start, same lighting?): load the map, run an ARSession with `initialWorldMap`, record time to `.normal` tracking and number of `.relocalizing` seconds, then scan R3 beyond the same door starting **in R2**.
Record: (1) whether RoomPlan accepts the map at all (which of §1.8 a-b works: `RoomCaptureSession.run` after `arSession.run(initialWorldMap)`, or via `init(arSession:)`); (2) camera pose of R3's start expressed in the Day-1 frame vs. the tape-measured spot (error in cm / degrees);
(3) R3 door-centre position in the Day-1 frame, derived via the pose fit, vs. the tape-measured door (cm); (4) the same R3 placed by B (door snap) for comparison.
Repeat: same day-change, evening vs. morning light, one furniture change (move a sofa), one run with the phone restarted. 3 runs each, iPhone class A, owner's home plus one other.
**Success (provisional, to be agreed after run 1):** relocalised in ≤ 20 s in ≥ 4 of 6 runs; door-centre error ≤ 5 cm median and ≤ 10 cm max (better than B's expected ~8–31 cm, P3-1 §2); yaw error ≤ 1°; no RoomPlan error; map ≤ 20 MB for a 2-room floor (verify against real size).
**Go** only if success holds in ≥ 5 of 6 runs *and* the room-pose fit works without storing `CapturedRoomData`. **No-go** if RoomPlan resets the session or the room frame cannot be tied to world coordinates: stop at A+B and record it in `P3-open-items.md`.

### 4.3 Data and privacy rules if C goes ahead (decided defaults; the privacy review confirms)
- Content: an ARWorldMap holds sparse feature points and keyframe data derived from camera images → CON-12 data; treat as sensitive.
- Location: app sandbox only, `Application Support/home-maps/<ownerKey>/<homeId>.worldmap`, folder `isExcludedFromBackup = true`. **File protection `complete`** (not `completeUntilFirstUserAuthentication` as for the geometry store,
  `HomeCaptureStore.swift:140`): the map is read only in the foreground, never written in the background after a lock, so the stronger class costs nothing. Optionally archive with `NSKeyedArchiver` + `requiringSecureCoding`
  and AES-GCM with a Keychain key (`kSecAttrAccessibleWhenUnlockedThisDeviceOnly`); recommended only if the probe passes (the sandbox + `complete` is already device-bound).
- Never uploaded, never in `HomeCaptureLedger`, logs, crash breadcrumbs or the API; never used for training; the consent text (the P3-2 pending-store consent wording, D5 / §5.7 area; add a map sentence) names it; no cloud backup, no sharing, no another-phone resume (separate owner decision, Q-C).
- Deletion: with the home (a new hook next to `purgeHomeCaptures`, `homeCaptureControl.ts:30`, called by the home delete), on user action ("Odanın haritasını sil" in the home menu), on consent withdrawal (same purge hook as `usePurgeWithdrawnRoomScans`, `rawScans.ts:88`), on sign-out for that owner, at retention.
- Retention: 14 days after last use and at most 10 maps per owner / 30 per device, like raw scans (`RoomScanStore.swift:57-66`, 14 days, 10 per owner, 30 per device). After expiry resume falls back to B.
- Release guard: `HomeCaptureReleaseGuardTests.py` keeps forbidding `ARWorldMap` in all files except one allow-listed `HomeWorldMapStore.swift`; the probe host stays DEBUG-only like `MultiRoomProbeHost`; add a Release-symbol check (`LV-0b` style object scan, commit `883a80f0`).
- Privacy copy must say the map is a coarse 3D fingerprint of the home that never leaves the phone.

## 5. What it does not do
- No upload or cross-device resume of any map; no ARWorldMap in A/B; no `CapturedRoomData` or `CapturedStructure` archive (CON-12 unchanged for A/B).
- No automatic placement without the user's Kabul; no merge of rooms from two sessions into one RoomPlan structure; no re-scan/replace of an existing room (separate "oda yeniden tara").
- No Android/web capture (web "Add rooms" would be the P3-2i handoff idea, out of scope); no outdoor/exterior resume; no multi-user (two phones) scanning.
- No quota change (Q-A); no new server table; no change to `PUT /placements` semantics.

## 6. Milestones, sizes, dependencies
| Id | Work | Size | Depends on |
|---|---|---|---|
| P3-5a | `startHomeCapture`/ledger `homeId`+`resume`, "Odaya devam" entry, intro, API G1 rule, `buildLayoutBody` group, level names, tests | M (3–4 d) | P3-2 (done), API owner go for G1 |
| P3-5b | "Bu taramayı eve yerleştir" block drag (group) in review + P3-3d `proposeAlignment` with pins | M (3 d) | P3-3d-5 (done, committed `9837b217`, `f349047e`), 5a |
| P3-5c | `doorSnapGroup` engine + door picker + proposal card + `POST connections` | M-L (4–5 d) | 5a, 5b, P3-2g-d (door matching on interior-wall openings; shipping before makes B cover interior doors; B works for room doors without it) |
| P3-5p | Probe host, protocol, owner device days (2 days owner time) | M (3 d code + owner) | A/B not required; independent of LV; one device |
| P3-5d | (only after Go) `HomeWorldMapStore`, relocalising start, consent text, deletion hooks, guard change | L (5–8 d) | 5p, privacy review |
Order: 5a → 5b → 5c; 5p can run in parallel on the owner's phone once a DEBUG build exists. LV (level geometry) is independent; resume must not change LV level `datumY` rules (P3-2 §3.2).

## 7. Open questions for the owner
1. **Level B first release or A only?** Recommendation: ship A (5a+5b) first, B (5c) in the same release if the device test hits the provisional numbers; B is what makes "resume" feel automatic and costs no privacy.
2. **API rule G1 (scoped connection diff in `capture-layout`)** — allowed? Recommendation: yes; it is additive and single-session behaviour is unchanged. Alternative is more client calls and no dedupe.
3. **C probe now or later?** Recommendation: run P3-5p after 5a ships, on a DEBUG build, and decide with numbers; do not build C before that. Needs two owner days and tape measurements.
4. **If C passes: store the map unencrypted-in-sandbox (`complete` protection) or add Keychain encryption?** Recommendation: `complete` protection + excluded from backup + 14 days/10 per owner; add Keychain encryption only if the privacy review asks.

## 8. Second pass — self-critique (what was wrong in the first draft and what changed)
1. *First draft assumed `capture-layout` could simply be reused for a resumed session.* Wrong: it deletes all other CAPTURE connections (G1) and cannot name old spaces (no `captureKey` in `HomeDetail`). Fixed: rule G1, cross-session door link via `POST /connections`, no client naming of old spaces.
2. *First draft used `scanPose` for the group.* Wrong semantics (it records a manual move of one capture-managed room and makes it `captureManaged: false`, P3-3d §6). Fixed: ledger `group` composed into the layout body; rooms stay capture-managed.
3. *Door snap had a 180° ambiguity and ignored levels.* Fixed: facing test by centroids, `dy` from floor heights, level names from the home's levels (G2).
4. *C was described as "store the map and relaunch".* P3-1 finding 1 shows the room frame is not the world frame, and old `CapturedRoom`s are never kept, so a restored map alone does not place a room. Fixed: §4.1 and probe items (2)-(4); Go criteria include the pose fit; Apple API claims are marked "verify".
5. *Privacy:* first draft copied the geometry store's `completeUntilFirstUserAuthentication`. That class exists for background room builds; a map is read only in the foreground, so `complete` is chosen. Retention numbers now cite `RoomScanStore.swift:57-66`.
6. *Remaining risks not resolved here:* (a) `HomeCaptureSessionFile` decoding of new fields in Swift and in `listHomeCaptures` is assumed tolerant — verify; (b) the width of the shared-wall gap in the door snap is a guess (0.10 m) until P3-3f/E-tests give a real thickness; (c) chained resumes accumulate door error; (d) the review card adds a screen state to an already large `home-review.tsx`; (e) numbers in §3.6 and §4.2 are provisional and must be set after the first owner runs; (f) iOS version behaviour of `getCurrentWorldMap` with RoomPlan is unverified.

## Owner answers (2026-11-14)
- Q1 scope: **A in the first release; B in the same release if the device test reaches the provisional numbers.**
- Q2 the scoped capture-layout rule (the connection diff touches only spaces named in the body): **approved.**
- Q3 (C probe timing): the C probe runs only after A has shipped, on a DEBUG build (relayed by M9, 2026-11-14).
- Q4 (file protection): if C works, the saved map uses iOS `complete` file protection, is excluded from backup, and is kept 14 days / at most 10 maps (relayed by M9, 2026-11-14).

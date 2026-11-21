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

## Rev 2: build plan for 5b and 5c (2026-11-15)

Status: spec rev 2 for architect review. Part A (5a) is built (`a39367c0` and the commits before it; the "Nothing in this file is built" line above is stale for A). Rev 2 was checked against the code of branch `feature/p3-4-6q`.
**Rev 2 supersedes** these statements of rev 1: §3.2 "`group` lives in the ledger" and "No new endpoint, no migration, no schema change" (5b needs one nullable column and one endpoint, D1/D7); §3.1 "Closing without a choice leaves the rooms `placed: false`" as a dead end (the block can now be placed later, D5). §3.2 "`scanPose` is not used" stays true (D2). §5 "no new server table" stays true (a column, not a table). `ledger.resume.group` / `applyResumeGroup` (`homePlacement.ts`) stay in the code unused by 5b; they are not removed in this rev.

### R2.1 What the code says (verified 2026-11-15)

1. **The session-frame pose is not on the server and is deleted on the phone.** `writeRoom` (`home-capture.service.ts`) stores a `placed: false` room at x = z = rotationY = 0 and `elevation: 0`. `captureAnchorX/Z` is the polygon's origin shift in room-local metres (`capturePlacement`, `afterRoomDocument`), not a pose. `HomeSpace.scanPose` means "where the capture had a placed, capture-managed room before the user moved it" (`scanPoseToKeep`, the restore branch of `placementPlan`, `canRestore` in `useHomePlacement.ts`); using it for a pending block would make the UI offer "restore", and `captureLayout` clears it when it places the room (`hasScanPose`). On the phone, `placementOf` (`homeUploader.ts`) discards the session pose of a resumed room without a group (`return { placed: false, levelElevation }`), and `deleteHomeCapture` (end of `runOnce`) removes `layout.json`, the ledger and the room files once `ledger.reviewed`, the final layout is acknowledged (`finalLayoutAcknowledged`) and every room is terminal. After "Bitti" nothing can rebuild the block. This is the blocker for "place later".
2. **A group-less resumed session creates no connections at all.** `buildLayoutBody` drops every `doorSpaces` entry with `!placement.placed`, so neither doors nor stairs between the new rooms are sent (5a leaves the new rooms unlinked; the §3.6 step 2 count check only holds for the old rooms).
3. **The level of an unplaced row cannot be corrected.** In `captureLayout` step 1 `landing` excludes unplaced rows and step 2 does `if (s.placed === false) continue`. `PUT /homes/:id/placements` (`updatePlacements`, `UpdatePlacementsDto`: `{ baseUpdatedAt, spaces: [{ id, x, z, rotationY }] }`; the route is `/placements`, not `/layout`) has no level or elevation field. Only `captureLayout` (placed rows) and `updateSpace` (`PATCH /homes/:id/spaces/:spaceId`) write `levelId`. Only the phone ever calls `capture-layout` (`homeCapture.api.ts`, `homeUploader.ts`); the web calls only `/placements`.
4. **Stairs cannot be seeded while a room is unplaced.** `seedStairParams` (`stairSeed.ts`) requires both spaces placed and 95 % of the stairwell inside the upper space; `seedStairs` is a private method of `HomeCaptureService`, run only from `captureLayout`. `placementStairRewrites` skips stairs with `params: null`, so an unseeded stair survives a placement write untouched.
5. **A later layout PUT deletes CAPTURE links it does not repeat.** `connectionsInScope` covers every space the body names. Any review edit after the final ack (rename, delete a room, change a level) dirties the ledger and sends another PUT naming the block's rooms; with an empty connection list it would delete connections that another path (server or web) created. Connections must therefore come from the uploader, on every PUT.
6. **How P3-3d moves a room.** One id: `selectedId` (phone `useHomePlacement`, web `HomePlacementPanel` `selectedSpaceId`). The draft is `PlacementDraft = Record<spaceId, PlacementPose>` inside a `PlacementHistory`; a drag commits one entry at gesture end (`onDrag`), rotate/nudge go through `applyToSelected` / `applyTo` (`rotatedPose`, `rotateAbout`, `translatePose`), `placementCommit` makes one undo step per commit (nudges within 500 ms coalesce), and `proposeAlignment` already commits many rooms as one step. `applyPlacementDraft` lays the draft over the home (`placed: true`, stairs of moved lower spaces re-based). `placementMoved` treats an unplaced space as moved whatever pose it gets. Save: `putHomePlacements(id, { baseUpdatedAt, spaces })` after `placementPayload`, `crossingWarnings` and `bigMoves` prompts; the server compares to the stored rows, writes `placed: true, captureManaged: false`, re-bases stairs, runs the stair overlap and solid checks, bumps `home.updatedAt` (409 `HOME_CHANGED` on a stale base). The phone draws the moving room with one shared-value matrix (`layout.transform`, 7 numbers, one id); a group needs the same rigid delta drawn for a set of ids. `homePlan` lays unplaced rooms out in a strip and still draws their links (cosmetic, no crash).
7. **Door snap today.** `placementSnap.ts` snaps a dragged room to a door only through existing `DOOR` connection rows (`doorPairs`), with `PLACEMENT_DOOR_MATCH` 0.02 m, `PLACEMENT_DOOR_ACROSS_MAX` 0.5 m, parallel within 3° (`SHARED_PARALLEL_DEG`); `placementDoorSegments` gives room-local door segments incl. interior-wall openings. Pairing two doors that have no connection exists nowhere in the engine. `captureConnections` / `DOOR_MATCH` (centre 0.6, tangential 0.35, level 0.5, parallel 0.9) and `WIDTH_MISMATCH` 0.15 live in the phone's `homeDoors.ts`. Wall gap constants: the aligner aims at `PLACEMENT_ALIGN_BAND_MIN/MAX` 0.11 to 0.29 m; `sharedWalls` accepts 0.10 to 0.30 (`SHARED_D_FLAG_MAX` 0.10, `SHARED_D_MAX` 0.30); the drag snap holds 0.10 to 0.30 and lifts anything below to 0.10. `proposeAlignment` is a refinement only (rotation cap `PLACEMENT_ALIGN_MAX_ROTATION_DEG` 3°, translation clamp 1.5 m, `pinned` = the rooms that never move; rooms with `captureManaged: false` cost 25 times more to move).
8. **Caches and rules that need no work.** Building footprints are keyed `(homeId, home.updatedAt, levelId)` (`buildings.footprints.ts`) and every home write takes the lock that bumps `updatedAt`, so a block write invalidates them; a write that moves nothing does not bump. Footprints and the schedule count placed rooms only. Stairs are checked against floor heights (`level.elevation + elevation`), which a block move in the plane does not change.

### R2.2 Decisions

- **D1 Storage.** One nullable `jsonb` column `home_spaces.session_pose` = `{ key, x, z, rotationY }` (additive migration, no backfill, no index; at most 200 spaces per home are filtered in memory): `key` is the phone's session id (UUID), the pose is the space origin's stored-frame pose in that session's frame (what `capturePlacement` would store with the identity group); the level and `elevation` go straight to their existing columns (D3), so no height is kept here.
- **D2 Not `scanPose`, not x/z.** `scanPose` keeps its "moved by hand, restorable" meaning, and storing the session pose in `x/z/rotationY` while `placed: false` is rejected because the 5a review code and the `placed` contract ("clients must use `placed`, never the position") assume the origin.
- **D3 Written by capture-layout.** `CaptureLayoutDto` space items with `placed: false` may carry `sessionPose` (submitted frame; the server applies `capturePlacement` with the row's anchor), `levelElevation` and `elevation`; only for rows that are capture-managed and still unplaced does the server write `session_pose`, `levelId` (levels of the body are upserted for them, `landing` includes them) and `elevation`; it never writes x, z or `placed`, so single-session `placed: false` behaviour and the existing specs stay unchanged. This also fixes the known limit of 5a (a resumed room posted before its layout fit lands on the previous storey).
- **D4 Cleared and kept consistent.** `session_pose` is set to null on every write that sets `placed: true` (`captureLayout` placed rows, `updatePlacements`, `updateSpace` with a pose, `moveSpace`), and compensated next to `scanPose` in `afterRoomDocument` (the same `compensateOriginShift`), or block poses would drift after a room edit.
- **D5 Block definition.** A block is the set of live unplaced spaces of one home with the same `session_pose.key` (one space is a valid block); a member placed by hand leaves the block; the phone shows the block right after "Evi bitir" (once the final layout is acknowledged) and from the home screen at any later time, and any client can, because the server holds it.
- **D6 Exposure.** `HomeSpaceView` gets `sessionPose: { key, x, z, rotationY } | null` (`homeSpaceView`, `HomeSpaceResponse`) and the api-client is regenerated; `captureKey` stays unexposed.
- **D7 Placing call.** A new `PUT /homes/:id/capture-blocks/:sessionKey/placement` in the capture module takes `{ baseUpdatedAt, spaces: [{ id, x, z, rotationY }] }` with explicit poses (the client sends poses, never deltas, as in P3-3d, so a door snap or an alignment refinement can adjust members); it requires every listed space to be an unplaced member of that key (409 `BLOCK_CHANGED` otherwise), runs the extracted core of `updatePlacements` in one transaction (lock, writes, stair rewrite, overlap and solid checks, `captureManaged: false` as for any hand placement), then `seedStairs` for the CAPTURE stairs whose two ends are both members. The core is extracted into `HomesService.updatePlacementsInTx` and the new method lives in `HomeCaptureService`, so `HomesService` never depends on the capture module (`HomeCaptureService` already depends on `HomesService`).
- **D8 Connections come from the uploader.** `buildLayoutBody` computes the new rooms' CAPTURE connections in the session frame (matching is rigid-invariant) from the unoverridden `layoutPlacement` result (home-frame level = base + own level, floor height = level + own elevation) and sends them on every PUT even while the rooms are `placed: false`; `captureLayout` accepts them (doors need only opening ids; a STAIR is inserted unseeded and seeded by D7), so a later PUT repeats them and the scoped diff keeps them. Rooms without a layout fit send no pose and no connections and stay manual.
- **D9 The group is a rigid transform of the session frame, applied to the draft.** `BlockPose { dx, dz, yaw }`; a member's pose is `x' = R(yaw)(x, z) + (dx, dz)`, `rotationY' = rotationY + yaw` (the formula of `applyResumeGroup`), so a drag, a rotation, a nudge or a door snap rewrites all member entries of the P3-3d draft from one `BlockPose`, committed in one `placementCommit` (one undo step); `applyPlacementDraft` and `placementMoved` are reused unchanged.
- **D10 Start position and marks.** The block starts to the right of the placed bounds of its level with a 1 m gap (the strip rule of `homePlan`, `STRIP_GAP`), yaw 0; overlap and crossing marks count only pairs with exactly one member in the block (a scan's own nested pairs are not a placement error); `proposeAlignment` in block mode defaults to `pinned: every non-member`, because after the write the members are `captureManaged: false` and would otherwise weigh 25 times more than the old plan.
- **D11 Planar only.** A block moves and turns in the plane; its level and floor offset come from the level the scan started on (5a) plus D3, so the `dy` of rev 1 is dropped (owner question 2).
- **D12 5c door snap is a pure engine function on top of D9.** `blockDoorSnap(oldSpace, oldDoorId, blockMembers, newSpace, newDoorId)` returns a `BlockPose` plus `{ widthDelta, offsetAlong, gapAcross, reason }` or `NO_MATCH`, `LEVEL`, `WIDTH`, `AMBIGUOUS`. Doors on a polygon edge have an inward normal that resolves the 180 degree choice (the new room goes to the other side of the old wall); an interior-wall (structure) opening has no side, so it returns both candidates and takes the one with the least overlap with the old rooms of that level, or asks. One door pair fixes the three degrees of freedom (wall direction, along the wall, gap across it); its angle error is amplified by the block's size, so the proposal offers one `proposeAlignment` refinement with `pinned` = old rooms (it can turn rooms at most 3 degrees and move them 1.5 m). Gates: same level within `DOOR_MATCH.level` (0.5 m), `|width - oldWidth| <= WIDTH_MISMATCH` (0.15 m), post-snap residual within `DOOR_MATCH.tangential` (0.35 m), else "Kapı eşleşmedi" and the manual block. The gap across the wall is `PLACEMENT_ALIGN_BAND_MIN` 0.11 m, shown as an estimate (0.10 would sit on `SHARED_D_FLAG_MAX` and the aligner would push it); the user can set the P3-3d thickness chips afterwards. The door link is created after the placement with `POST /homes/:id/connections` (USER `DOOR`, never touched by layouts); if that call fails the card keeps "Kapıyı bağla".
- **D13 Constants move to the engine.** `DOOR_MATCH` and `WIDTH_MISMATCH` move from the phone's `homeDoors.ts` to `scene-engine` and are re-imported there (mechanical), so 5c and the web share them.
- **D14 Phone first.** The owner scans and reviews on the phone, 5b's entry is the review card, and `useHomePlacement` already has the unplaced strip and the draft model; the web follows in the last slice with the same engine and endpoint (the server holds the block, so the web needs no ledger).

### R2.3 Slices (engine first; each leaves the others out)

| # | Slice | Files | Tests | Leaves out |
|---|---|---|---|---|
| S1 | **Engine: block math** | new `packages/scene-engine/src/placementBlock.ts` (+ export): `sessionBlocks(spaces)`, `blockDraft(members, BlockPose)`, `rotateBlockAbout`, `blockStartPose(bounds, members)`, `blockCrossings(shared, memberIds)`; move `DOOR_MATCH` / `WIDTH_MISMATCH` (D13) | `placementBlock.test.ts`: rigid invariance; composes with `applyPlacementDraft` and `placementCommit` (one step); **synthetic two-session home**: split the "Evim" ground floor into two sessions with different session frames (rotation and offset), place the second block with the true transform and get the single-session poses back to 1e-9, and with 5 cm / 0.5 degrees of noise within 6 cm; intra-block crossings are ignored; `placementStairRewrites` with null params is a no-op | API, UI, door snap |
| S2 | **API + schema** | `schema.prisma` + migration `session_pose`; `HomesService` (`sessionPoseOf`, `homeSpaceView`, clear in `updatePlacements`/`updateSpace`/`moveSpace`, compensate in `afterRoomDocument`, extract `updatePlacementsInTx`); `home-capture.service.ts` (`captureLayout` D3, new block placement method), `home-capture.controller.ts`, DTOs (`CaptureLayoutDto` space item, response), api-client regeneration | `home-capture.service.spec.ts` and `keyif_roomplan_e2e` (own DB only): an unplaced row with `sessionPose` gets level, elevation and pose and is never placed; single-session `placed: false` unchanged; a later `placed: false` PUT does not unplace a placed row or rewrite its cleared pose; block placement writes the poses, clears the key, seeds a stair between two members, 409 on stale base and on a partial or foreign block; connections between unplaced rows survive a repeated layout PUT; a second session's PUT leaves the first session's CAPTURE links; a user edit of a room's origin moves `session_pose` like `scanPose`; the footprint cache key changes after a block write | phone and web |
| S3 | **Phone uploader** | `homeUploader.ts` (`buildLayoutBody`, `placementOf` callers, `doorSpaces` from the unoverridden placement), `homeCapture.api.ts` body type | `homeUploader.test.ts`: a session without `resume` produces a byte-identical body (regression); a resumed group-less room sends `placed: false` + pose + level + elevation; its connections are present and identical on a second PUT; a room without a layout fit sends no pose; the first posted room keeps the base level | any UI; the `group` field stays unused |
| S4 | **Phone block UI (5b)** | `home-review.tsx` card "Bu taramayı eve yerleştir" (idle, placing, saved, dismissed), `homes/[id].tsx` "Bekleyen tarama" row for any home with a block, `useHomePlacement.ts` block mode (selection = block key; drag, rotate, nudge, undo, alignment with default pins, each one step), `HomeFloorPlan.tsx` group transform (the same rigid delta drawn for every member id), `placementLayout.ts` helpers, the `capture-blocks` call in `homeCapture.api.ts`, TR/EN strings | jest for the hook (one undo step for N members, block save body, 409 `BLOCK_CHANGED` and `HOME_CHANGED` handling, closing without saving keeps the block), card state machine, plan transform; no network in tests | web, door snap; planar only |
| S5 | **5c door snap, phone** | `placementBlock.ts` `blockDoorSnap`; phone picker (old doors and new doors with width and wall number, proposal card "Kapı {w} cm, kayma {d} cm", Kabul / Kapıyı değiştir / Elle yerleştir), `POST /connections` after Kabul | `placementBlockDoor.test.ts` on the S1 fixture: an exact door recovers the truth within 5 cm / 0.5 degrees; 3 degrees and 2 cm noise stay within `DOOR_MATCH.tangential`; wrong level, width mismatch, `NO_MATCH`; a structure opening returns two candidates; the link call is retried or kept | web, ARWorldMap (C) |
| S6 | **Web block mode** | `HomePlacementPanel.tsx` / `placementView.ts` block selection with the same engine, endpoint and door snap | vitest for the panel (block selection, one undo step, save call, door proposal), one Playwright pass on this window's e2e stack | Android, 3D preview of the block |

Order: S1 and S2 are independent and can run in parallel; S3 needs S2; S4 needs S1, S2, S3; S5 needs S4; S6 needs S1, S2 and can start after S4. S2 needs the API owner's go (D1, D3, D7) like G1 (owner question 1).

### R2.4 Risks and limits (stated, not solved here)
- The final layout is the truth for a session's mutual alignment; a block placed before "Evi bitir" would freeze members while later refits improve them. The phone gates the card on `finalLayoutAcknowledged`; the web cannot know whether a scan is still running, so it shows a pending block as it is.
- The session frame error is a few centimetres per group (P3-1); chained resumes add door error (5c shows each proposal's number).
- Stairs between the new rooms are created when the block is placed (D7); a stair that cannot be seeded stays an unseeded CAPTURE row, as for a single session.
- A block of rooms on several levels moves rigidly in the plane; overlap marks are per level.
- Old rooms that are hand-placed are fine as anchors (`captureManaged: false` is only a weight); the block's own rooms are hand-weighted after the write, hence the default pins (D10).

### R2.5 Cihaz testi (owner, Türkçe; LiDAR'lı telefon, S4 sonrası; S5 ve S6 için ayrı satırlar)
1. Hazır bir evde (en az 2 oda) Evler > ev > **Odaya devam / oda ekle** > **Sonra elle yerleştireceğim**. Bitişik 3 oda tarayın (aralarında kapı olsun), "Evi bitir". Beklenen: "Bu taramayı eve yerleştir" kartı; 3 oda tek blok halinde eski planın sağında; odaların birbirine göre konumu (kapılar karşı karşıya) bozulmamış.
2. Bloğu sürükleyin, 90° döndürün, 1° ayar yapın, **Geri al**: tek dokunuşta bütün blok geri gelir. **Kaymaları düzelt**: eski odalar yerinde kalır, yeni odalar birkaç cm oynar. **Kaydet**. Beklenen: eski ve yeni kapı bağlantı sayıları toplamı doğru ("N kapı bağlantısı"), oda sayısı ve kat doğru, bindirme uyarısı yalnızca gerçek bindirmede.
3. Aynı taramayı yerleştirmeden kartı kapatın, "Bitti" deyin, uygulamayı kapatıp açın, ev ekranında **Bekleyen tarama** satırını açıp yerleştirin. Beklenen: blok yine tek parça ve aynı iç düzen.
4. Merdiven çıkan bir oturum (alt kat + üst kat) tarayıp yerleştirin: iki kat da aynı yatay kaymayı alır, merdiven bağlantısı yerleştirmeden sonra görünür, kat adları doğru.
5. (S6) Aynı bekleyen bloğu web'de açıp yerleştirin; telefonda ev planı aynı görünür.
6. (S5) **Kapıdan yerleştir**: koridordaki kapıyı ve yeni odanın kapısını seçin. Beklenen: öneri kapıyı vurgular, "kayma ≤ 10 cm"; Kabul sonrası iki odanın ortak kapı merkezi farkını ve duvar aralığını şerit metreyle ölçüp not edin (hedef: medyan ≤ 10 cm, en çok 20 cm). Yanlış kapı veya başka kat: sessiz yerleştirme olmamalı, "Kapı eşleşmedi" ve elle yerleştirme çıkmalı.
7. Eski evi silip kartı açmayı deneyin: hata iletisi çıkmalı, veri kaybı olmamalı.

### R2.6 Owner questions (recommendation first)
1. **Recommendation: yes, store each new room's pose in its scan session's frame on the server (one nullable `jsonb` column `home_spaces.session_pose`, an additive migration, plus one new endpoint `PUT /homes/:id/capture-blocks/:sessionKey/placement`).** It is what lets the block be formed after "Bitti", on the web, or on another day, and it is a schema and API change that needs the API owner's go like G1. Alternative: no schema change, the phone keeps the session folder (`layout.json`, ledger) until the block is placed or dismissed (14-day retention, that phone only, no web, no later placement after the files expire). Do you approve the server column and endpoint?
2. **Recommendation: a block moves and turns in the plane only; its floor comes from the level chosen at scan start.** The scan's own storeys keep their offsets (a climbed stair puts the next room one storey up). Alternative: let the user also shift the block vertically (a new `dy`, a level picker in the card), which adds a level-change path to the placement call and the stair checks. Is plane-only enough for the first release?
3. **Recommendation: phone first (S1 to S5), web block mode (S6) in the same branch before the PR, so the home can be finished from either side.** Alternative: ship the phone only and put the web in a later release (the server already holds the block, so nothing is lost, but a block left pending cannot be placed from the web until then). Should the web mode be part of this release?

### Owner answers to rev 2 (2026-11-15, asked in the RoomPlan window)
1. The session pose is stored on the server (`home_spaces.session_pose`, one additive migration) with the block placement endpoint.
2. A block moves and turns in the plane only (recommendation, not asked separately).
3. The web block mode is part of this release, after the phone.


## Rev 3 (2026-11-16): "Kaymaları düzelt" in block mode keeps the block rigid

Owner decision (2026-11-16): in block mode the alignment moves the block as ONE rigid body. The block as a whole is aligned to the home, rooms inside the block never move relative to each other, and every room that is not a member of the block is fixed (D10). The result is applied at once as one undo step (client side).

Engine contract (`packages/scene-engine`, `placementAlign.ts`, `placementBlock.ts`):
- `proposeAlignment(input, draft, { rigidGroups: string[][], pinned, ... })`. All members of a group get the same transform (one turn about the group pivot, the area-weighted mean of the member centroids, then one shift). Relative poses inside a group are kept to 1e-6 m and 1e-9 rad.
- Limits apply to the group: the turn is at most `maxRotationDeg` (default 3 degrees), the pivot shift is clamped to 1.5 m, and no member's centroid may move farther than 1.5 m. A group that cannot reach a wall pair within these limits gives the pair up as `LIMIT` and is never half-applied: a group moves with all members or not at all.
- A group with a pinned member, a member held back for a stair, or the anchor of its level is fixed as a whole (pairs against it are `BOTH_FIXED`). A member is never the anchor of a level when its group has a pinned room (outside the group) on one of the group's levels, so a block with one room alone on an upper level still aligns to the pinned rooms of its other level. The engine does not pin the other rooms: the caller passes `pinned` with every non-member (D10).
- Members that are not rooms of the solve (a balcony, an invalid room, a level left out by `levelIds`) are carried: no constraint, but the same transform, listed in `moves`, `draft` and the group's `spaceIds`, so the block never tears. A member that is not placed even with the draft cannot be carried: the group is fixed and the id is listed in `groups[].uncarried`.
- A room may be in one group only: ids that are unknown, unplaced, repeated, or already taken by an earlier group are dropped; a group left with fewer than two rooms is ignored (its rooms are solved one by one, as today). Without `rigidGroups` the behaviour is unchanged.
- Wall pairs, doors, crossings and overlaps between two members of one group are not constrained, not reported as residuals and not counted in `before` / `after`. The cost of a group is the sum of its members' costs.
- The result keeps one move per room, each with an optional `groupId` (the smallest member id), plus an optional `groups` list (id, members, `fixed`, pivot shift, turn) when the option was given.
- Helper `blockDeltaFromProposal(members, block, proposal)` returns the single pose change of the block (`block`, `dx`, `dz`, `dRotation`): turn by `dRotation` about the block's own origin (`rotateBlockAbout`), then move by (`dx`, `dz`) (`translateBlock`). The group's own `pivotDx`/`pivotDz` are about the alignment pivot, not the block origin. It fits the best rigid motion, so a draft rounded to 1 mm (and 0.001 rad) is accepted when every member is within 1.5 mm and 0.001 rad; it returns null for a half-listed or non-rigid proposal.
- Known limit: the 1.5 m member limit can give up a lightly weighted constraint (a matched door) first when a member is very far (about 30 m or more) from the group pivot and a large turn is asked for; real scan sessions are tens of metres at most, so this was left as it is.

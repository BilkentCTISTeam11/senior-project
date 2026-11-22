# M9 N5 (a)+(b): home rooms get scanned colours and "Masa/raf üstü" rows (spec rev 2, 2026-11-22)

Plan: `M9-NEXT-plan-2026-11-21.md` N5 (specs now, build after N1). Parent spec: `M9-2-home-capture-detector-spec.md`
rev 5 (Phase 1 built: per-room detector, live boxes, manual marks; §1 "Out of Phase 1", §14 Phase 3, H4, H5, D10).
No code is changed by this document. Rev 2 applies the architect review (ready with changes: HIGH 1–4,
MEDIUM 5–9, LOW 10–12). Measures of done served: 4 (surface colours in home rooms) and 6 (home within
10 points of single rooms).

## 1. Verified state (branch `feature/m9-2-home-detector`, 895e9a26)

Paths: MOD = `apps/mobile/modules/capabilities/ios`, CAP = `apps/mobile/src/capture`.

Colours
- Single room samples colours live from ARKit frames: `RoomColorSampler` (MOD/RoomColorSampler.swift:10) is a
  `RoomFrameConsumer` on the host's `RoomFrameTap`, fed by a `LiveRoomMailbox` and a `RoomColorMarkMailbox`; it keeps
  only bounded numeric aggregates (:6-8). The result is read once at Done after `whenIdle`
  (`result(live:processed:marks:)`, :151; MOD/RoomCaptureHost.swift:554) and written into the raw scan by
  `applyRoomColors` (MOD/RoomColorMath.swift:265-281: `walls[].colorHex`, `objects[].colorHex`, `surfaceColors`).
- Home capture has no sampler. The per-room run (`HomeRoomRun`, MOD/RoomCapturePipeline.swift:88-137) owns a
  `LiveRoomMailbox`, a `RoomFrameTap` and the detector; `roomStarted` (:174) creates it only when the detector mode is
  not `off` (:183). `endRoom` freezes the live room (`frozenLive`, :267). `commitRoom` (:316) is documented "without
  colours or crops". The host serializes the built room in `saveRoom` (MOD/HomeCaptureHost.swift:693-696).
- JS: `buildCapturePayload` strips colours when `saveColors` is false (`stripCaptureColors`, CAP/colors.ts:16-19:
  `surfaceColors` and every `capturedObjects[].colorHex`). Home always passes `saveColors: false`
  (CAP/homeUploader.ts:706).
- API: `CaptureHomeRoomDto extends CaptureRoomDto` (apps/api/src/homes/capture/dto/home-capture.dto.ts:32) and
  `writeRoom` calls `rooms.createCaptureInTx` (home-capture.service.ts:134), so colours are accepted and stored exactly
  as for single rooms, behind the same CAPTURE consent ≥ v3 check (`CAPTURE_COLOR_CONSENT_VERSION`,
  apps/api/src/users/consent.ts:13; rooms.service.ts:347-350, 400 `CAPTURE_CONSENT_OUTDATED`). The phone's consent text
  is v4 (`apps/mobile/src/i18n/index.ts:13`); the home ledger records the accepted version (homeUploader.ts:758-759).
- No web, scene-engine or worker code reads `surfaceColors` yet (N3 builds the reader). Object `colorHex` is read by
  the editor tint and the matcher ΔE.

Rows and summary
- The detector already runs per home room and `commitRoom` writes lane rows (`detectorSurfaceRoomLocal`, keys, counts,
  sizes, room-local cm) into the room file's `marks.surfaceSuggestions` and the raw scan (RoomCapturePipeline.swift:333,
  368-374). `normalizeCapture` turns them into `meta.surfaceSuggestions`.
- Single room: the card (`CAP/SurfaceSuggestions.tsx`) shows rows, records `surfaceShown`; `shownSurfaceRows`
  (CAP/surfaceLane.ts:203-206) and `buildDetectionSummary` (:220) build the body key, gated by
  `detectionSummaryAllowed` (:196: `ROOM_DETECTOR` feature + current DETECTOR consent); a 400/413 caused by the key
  retries once without it (CAP/flow.ts:206-215, 346-350).
- API: `detectionSummary` exists only on the create body (`room.dto.ts:814`); `storeDetectionSummary`
  (rooms.service.ts:385-415) re-checks CAPTURE room, DETECTOR consent and the `ROOM_DETECTOR` flag (`FOR SHARE`, :402)
  inside a savepoint, resolves it (`rooms/detection-summary.ts`, `carrierIndex` against `capturedObjects.length`), and
  never fails the scan (`detection_summary_dropped`). Stored in `rooms.detection_summary`; read by the room-match worker
  (`apps/worker/src/room-match/db.ts:40-46`). There is **no endpoint to set it after create** (rooms.controller.ts).
- Home timing: `capture.tsx:303-305` calls `scheduleHomeUpload` and then opens `home-review`. Rooms are POSTed while or
  before the review shows, so a card in the review can never feed the create body. H4: the `marks` field dies with the
  upload tombstone.
- Home review (`apps/mobile/src/app/rooms/home-review.tsx`, `CAP/homeReview.ts`, `RoomRow` :476) has no detections list and no
  card. Tests asserting the Phase 1 absence: `__tests__/homeUploader.test.ts:170` (no `surfaceColors`), `:1639` (no
  `detectionSummary`); `apps/api/test/homes-capture-detector.e2e.ts:107-108` (summary null).

## 2. N5a: home colour sampler and `saveColors`

Scope: test accounts flagged `ROOM_DETECTOR` (no new `features` enum value, so no migration). All accounts is Q-O2
(parent §14, later, with N3 shipped).

Native (roomplan window)
1. Gates (review H4). The detector-off guard sits in three places: `HomeRoomPipelineOptions.init?`
   (RoomCapturePipeline.swift:20), the `homeRoomPipeline(` factory (:80) and `roomStarted` (:183); `hasPipeline`
   (HomeCaptureHost.swift:193, :670) follows from them. The options parse a new `colors: Bool` start option; detector
   mode ≠ off **or** `colors` creates the coordinator. Inside it the detector, overlay, model lease and
   `startDetector` are conditional on the detector mode. Native never samples when `colors` is false; DEBUG builds may
   not force it on (parent H2).
2. Run. `HomeRoomRun` gets an optional `RoomColorSampler` with its own `RoomColorMarkMailbox`, registered on the run's
   tap next to the detector. `marksChanged` offers `RoomColorMark`s to that mailbox (RoomCaptureHost.swift:257
   pattern) so marks get `colorHex` as in single room.
3. No snapshot without a detector (review H3). `HomeRoomRunState` gets `expectsSnapshot: Bool`. With the detector off,
   the tap's `whenIdle` callback fires the join (no wait on `joinDeadlineSeconds`), and `commitRoom` skips the reseat,
   the `marks` field, the detector block and `RoomScanStore.save`: an account without the detector gets no new stored
   data, only colour fields inside the scan it already uploads.
4. Read path (review M5). The sampler result is synchronous; "ready" means the tap's `whenIdle` has fired. Today that
   closure is tied to the detector snapshot (RoomCapturePipeline.swift:278-289); it sets a `colorsIdle` flag first,
   before the detector branch. Order stays `endRoom` → build → `joinRoom` → `completeBuilt` → `saveRoom` (refusals) →
   colours → `commitRoom` → room write (parent H5). `saveRoom`'s `scan` is a `let` (HomeCaptureHost.swift:696-701), so
   the host calls a new `pipeline.colors(built:marks:) -> RoomColorResult?` right after the refusals and applies
   `applyRoomColors` to a `var` copy of `scan` before `commitRoom`; the raw scan then carries colours as in single room
   (RoomCaptureHost.swift:554-556). If `colorsIdle` is not set when `joinRoom` ends (its existing
   `joinDeadlineSeconds`, armed at `endRoom`, :252), the room is saved without colours and `colorsLate` is counted in
   the `home` debug block. A room is never delayed for colours.
5. Clear (review M6). The sampler belongs to the tap queue: `release()` (:126-135), discard and `tearDown` call
   `tap.clearColorSampler(sampler)` (RoomFrameTap.swift:207), never `clear()` on main. A fresh sampler per room
   (parent D1).
6. Thermal (review L12). The tap throttles (fair 1 Hz, serious/critical 0 Hz); sampler and detector share the tap's
   serial queue. Acceptance on the owner's phone, one A/B 4-room session against Phase 1: no new thermal warning and
   detector latency p95 within +20 %. DEBUG logs sampled frames per room.
7. Host tests (`tests/run-host-tests.sh homepipe`): sampler created and cleared per room (incl. discard/teardown);
   detector off + colours on: a run without a detector, no join wait, no marks, no raw scan; colours off: no sampler;
   `colorsIdle` unset → saved without colours.

JS (roomplan window)
1. `colors` start option = `ROOM_DETECTOR` on the cached `me` **and** the session's CAPTURE consent version ≥ 3,
   computed like the server (review M8): `max(textVersion ?? 2)` over active CAPTURE rows, or the ledger
   `consentVersion` while `consent: true` is not yet recorded. `consentAllows` is not reused (it ignores versions).
   Stored in the ledger as `colors: true|false` at start.
2. `buildRoomPayload` passes `saveColors: ledger.colors === true`. A resumed ledger without the field stays `false`.
3. Fallback (review M8): `CAPTURE_CONSENT_OUTDATED` has two causes (rooms.service.ts:332 required version,
   :345-347 colour gate; `pauseFor` maps both to the `outdated` pause, homeUploader.ts:284). Only when the body carried
   colours and `details.requiredVersion === 3`: retry once with colours stripped and set `ledger.colors = false` for
   the rest of the session. Any other OUTDATED stays a pause.
4. Opt-out: the home start sheet shows the single-room colours line ("Renkler kaydedilsin", same copy) as a toggle,
   default on, only when `colors` is allowed. No review-time strip (rooms are already uploaded).
5. Jest: colours in the payload with `colors: true`; none with `false` or a legacy ledger; the version computation;
   the colour-only OUTDATED retry vs the pause; `homeUploader.test.ts:170` rewritten to the flag cases.

API: no change. One e2e: a home room POST with `surfaceColors` stores them (copy of `capture.e2e.ts:512-580`).

## 3. N5b: home review rows + `detectionSummary` (parent Phase 3, first two parts)

Because rooms are uploaded before the review, the summary is sent **after** the room exists, from the review card.

API (M9 window; small, needs a security review)
1. `PUT /api/v1/rooms/:id/detection-summary`, body = `DetectionSummaryInput` with carriers by **id** (`carrierId`)
   instead of `carrierIndex` (review H2: the stored document can change after create, and the DETECTOR strip at
   create, rooms.service.ts:337-342, changes the list length, so payload order cannot be recovered). The server
   re-checks each carrier against the current document with the create rules (category, `visible`, overhang;
   detection-summary.ts:65-68) and drops the link, not the row, when it fails.
2. Gates as `storeDetectionSummary`, inside one transaction with the same `FOR SHARE` locks (rooms.service.ts:399-405),
   so a withdrawal committing during the PUT still nulls the summary afterwards: owner, CAPTURE room,
   `ROOM_MATCH_ENABLED` summary gate, `ROOM_DETECTOR` flag, current DETECTOR consent. Home rooms only: a
   `HomeSpace` with `roomId = :id` and `captureKey IS NOT NULL` (set only in home-capture.service.ts:153; review M7 —
   Room has no `homeId`, `captureManaged` flips on a manual move). Within the raw-scan retention (reuse its constant,
   14 days) of creation.
3. Answers (review L11): 404 only when the room is not the caller's; every gate refusal, "not a home room" and "too
   old" → 204 with `detection_summary_dropped` counted (the phone learns no more than at create); malformed → 400.
   Same body-size limit as the create key; rate one PUT per room per minute.
4. Replace semantics; `lane: []` nulls the column (review M9: the user can clear after dismissing every row).
5. Matcher (review H1). The SIZE dedupe key is `(roomId, pass, docHash, cropHash, matcherVersion)`
   (room-match-enqueuer.ts:191, SIZE `cropHash` = `ROOM_MATCH_NO_CROPS` :178) and the summary lives outside
   `document`, so a plain re-enqueue does nothing. The SIZE run identity uses `md5(detection_summary)` in the SIZE
   `cropHash` slot (no migration; `ROOM_MATCH_NO_CROPS` when the column is null). On a new identity the older READY
   SIZE run is marked SUPERSEDED. Enqueue only after the transaction commits.
6. Capability `detection-summary-put@1` in `apps/api/src/health/capabilities.ts` with a doc line (as
   `capture-quality@1`); the phone sends nothing without it.
7. Tests: service spec per gate; 404 vs 204 cases; 14-day refusal; replace and `lane: []`; carrier re-check; e2e home
   room → SIZE READY → PUT → new SIZE run, old SUPERSEDED; withdrawal racing a PUT leaves the column null.

Phone (roomplan window)
1. Keep the rows: the uploader copies `meta.surfaceSuggestions` into the ledger room as `surfaceRows` (same
   `LANE_CANDIDATE_CLASSES` filter and item caps as `buildDetectionSummary`; keys, counts, sizes, room-local cm only;
   no images). Carriers: after the POST, map payload index → object id from the response
   (`result.room.document.capturedObjects`, homeUploader.ts:1128) only when the response count equals the payload
   count, else no carriers; store `carrierId`. Rows survive the tombstone (H4) and go with the session folder.
2. Privacy (review M9): on a DETECTOR withdrawal or `ROOM_DETECTOR` gone from `me`, delete every ledger `surfaceRows`
   and drop the queued PUTs (as well as on a purge).
3. Review: each saved room with rows and `detectionSummaryAllowed` shows the existing `SurfaceSuggestions` card in its
   `RoomRow` (collapsed under "Masa/raf üstü: N"). Dismiss and `surfaceShown` work as in single room, per ledger room.
4. Send: on "Bitti" and on leaving the review, for every saved room whose rows were shown, PUT
   `buildDetectionSummary(shownRows, …)`; all rows dismissed after an earlier PUT → `lane: []`; never shown → nothing.
   Queued like review edits (survives a stop, retried on resume). Without the capability the item is dropped silently.
5. Jest: rows and carrier ids in the ledger; count mismatch → no carriers; card only with consent + flag;
   shown/dismissed → body; clear; withdrawal deletes rows and queue; no PUT without the capability;
   `homeUploader.test.ts:1639` stays (no `detectionSummary` in the POST body).

Out of this spec: the per-room "Göster/Gizle" detections list (parent §14 Phase 3 first item), duplicate hints across
rooms, MATCH crops (N5c, `HOME_OBJECT_CROPS`), level candidate (N5d).

## 4. Order and owners

1. N5b API endpoint (M9 window) → 2. N5a native + JS and N5b phone (roomplan window, one PR slice each) → 3. owner
   test in the next round (new test items: home colours on/off, "Masa/raf üstü" in the home review).
Build starts after N1 (plan rule). No live flag, deploy or non-test account is touched.

## 5. Risks and open points

- R1 Thermal: two consumers on one tap for a long session. Mitigation: tap throttling, A/B run, kill switch =
  `colors: false` from JS.
- R2 The API PUT is a new write path on rooms; security review required before build (§3 API 2–4).
- R3 Colours for non-test accounts need N3 and the owner's Q-O2 decision; consent text v3 already covers colours
  (lawyer item unchanged).
- Owner question (new, for `M9-SAHIP-NOTLARI.md`): none blocking. The colours toggle default on (same as single room).

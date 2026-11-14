# M9-1f: SURFACE-first detections as unplaced "Benzerini bul" suggestions (B2) — spec rev 2, 2026-11-10

Status: rev 2. It applies the owner's answers (2026-11-10: Q1 a, Q2 a, Q3 = 12, Q4 b) and the architect review (approve with changes:
2 BLOCK, 7 SHOULD, 3 NIT). Rev 1 was the draft.

Scope: the single-room capture on `feature/m9-1a-detector`, covering the native detector and crop recorder, the capture review and the web
editor intent. Home capture (M9-2/P3) is out: the crop recorder is single-room only (`RoomCropRecorder.swift:27`). Appendix A gives the
M9-2 amendment text. Owner decision: `M9-1e-class-map-step0.md` "Follow-ups" (B2 first, B1 later).

**Value note:** B2 alone gives a list and a tray. The real win is B1, which places these items on their carriers. B2 is built so that B1
reuses its clusters, ids, crops and tray (§8).

## 1. Current code (why nothing shows today)

- **Fusion skips them.** Native fusion ray-casts and clusters only when `entry.anchors.first != "SURFACE"` (`RoomDetector.swift:258-279`).
  A SURFACE-first detection is only logged.
- **The depth shadow skips them.** `detectorDepthCandidateAllowed` excludes them (`RoomDetectorMath.swift:372`, asserted in
  `RoomDetectorTests.swift:239`). The depth shadow is logged only: "no mark, mailbox entry or placement reads them" (`RoomDetector.swift:88`).
- **A forced cluster would still fail.** `DetectorCluster.reason` has no SURFACE path to a mark (`RoomDetectorMath.swift:311-326`);
  `detectorRoomMark` needs a wall/floor/ceiling hit (`:768-777`); JS drops a SURFACE mark, which maps to `''` (`normalizeCapture.ts:394-396`).
- **Crops.** MATCH crops cover RoomPlan candidates only (`recordMatch`); cluster boxes are read only when GEN is on
  (`RoomCropRecorder.swift:96-104`); `detectorClusterBox` returns nil for any anchor other than WALL/FLOOR/CEILING (`RoomCropGen.swift:336`).
  Upload pairs crops with saved object ids (`objectCropUpload.ts:82-95`, `:105-108`). The client gate today is `cropsFlagged` (`:73-75`);
  M9-3 adds OBJECT_PHOTOS / OBJECT_PHOTOS_GEN (`M9-3-detector-consent-and-release.md:233-238`).
- **Review.** Detector boxes are memory-only `suggested` objects (`store.ts:162-183`, `ObjectCorrections.tsx:135-222`, mounted at
  `capture-review.tsx:247`).
- **Editor.**
  - `?place=` carries one product id (`bridge.ts:93`, `usePlaceProduct.ts:89,124`). It is in the WebView source URL, so a WebView
    remount re-runs the intent (`[designId].tsx:114`).
  - A SURFACE product goes to the host pick (`editor.store.ts:3523-3537`).
  - Hosts are placed scene items (FLOOR/WALL, `carriesItems`; `editor.store.ts:2042-2054`, `:2292-2318`). Captured RoomPlan tables
    never host, so in a fresh room a SURFACE product fails with `editor.surface.noHost`.
- **Room document.** `CapturedObjectSchema` requires a pose (`packages/scene-schema/src/index.ts:126-142`).

## 2. Lane classes (owner Q4 b: the misplaced ones are listed for now)

Explicit allowlist `DETECTOR_SURFACE_LANE_CLASSES`, mirrored in Swift and `tools/m9-replay`. Keys come from `detectorClasses.ts:4-76`,
slugs from `catalogCategoryForCaptureKey` (`taxonomy/catalog.ts:124`).

| class | key | slug today | class limit |
|---|---|---|---|
| decoration | decor | dekorasyon (`catalog.ts:88`) | 6 |
| cushion | textiles.cushion | none (no `textiles` entry) → row hidden | 6 |
| table_lamp | lighting.table_lamp | masa-lambasi (`:66`) | 4 |
| small_appliance | appliances.small | null (`:114`) → row hidden | 3 |
| microwave | appliances.microwave | mikrodalga (`:50`) | 1 |
| hob | appliances.hob | ocak (`:45`) | 1 |
| trash_can, box | decor | dekorasyon | 2, 3 |
| security_camera, smoke_detector | electronics | elektronik (`:90`) | 2, 2 |

- **Excluded classes.** `roomPlanDuplicate` classes (`detectorClasses.ts:77`) never enter the lane. Label-only keys
  (`DETECTOR_LABEL_ONLY_KEYS`) never enter either.
- **After CV2-22 remaps keys.** When a class gets a non-SURFACE key (decor.waste_bin, decor.box, security.*), it leaves the lane
  and becomes a normal mark.
- **Suggestion-only slugs.** Catalog-v2's suggestion-only slugs (kitchen.*, decor.sculpture/candle; editor replace off) appear through
  `catalogCategoryForCaptureKey` after CV2-22 W0b. Hidden rows then become visible.
- **Row labels.** A class shares a generic key with other classes (decor), so rows use a per-class label (`capture.surface.cls.<cls>`):
  "Dekor objesi", "Çöp kovası", "Kutu", "Güvenlik kamerası", "Duman dedektörü", and so on.

## 3. Native: the surface lane

**What it is.** A separate accumulator, `DetectorSurfaceCluster` in `RoomDetector`. It is the **first consumer of depth outside the
logged shadow**, so the comment at `RoomDetector.swift:88` changes to: "logged only, except the B2 surface lane (§3 of M9-1f), which
reads depth for counting and crop boxes, never for marks or placement".

**What it does not touch.** `DetectorCluster`, marks, C4, the 60 limit, key limits, A1c tiers and `detectorDepthCandidateAllowed`.

**Per frame.** For an allowlisted detection with `normal` tracking and score >= 0.5:
- **Thermal gate.** Skipped and counted when thermal is serious or critical, like the shadow (`RoomDetector.swift:303-304`).
- **Point.**
  - Take the near-depth statistic on the box (`roomDepthStat`, raw else smoothed; `RoomDepthShadowMath.swift:120`) and back-project
    the box centre (`:202`).
  - The fused point is the **box centre**: the near point plus half the estimated depth along the view ray (depth = 0.8 × width,
    clamped 0.05–0.6 m).
  - No valid depth means no point. The detection then counts only toward `peakFrameCount[cls]`, and the frames where that peak is
    reached are counted too.
- **Fuse.** Same class, nearest cluster centre within 0.20 m.
- **Size.** `geometry.uprightSize(rect, distance: d)` (as `RoomDetector.swift:273-274`), median per cluster.
- **Kept per cluster:**
  - `clusterId`: a UUID minted at the first fuse and never changed;
  - `n`, `maxScore`, median centre and size;
  - `bestRect`, used for the crop.

**Bounds.** At most 200 lane clusters; points and sizes capped at 30 per cluster (as `RoomDetectorMath.swift:304-309`). **Budget:**
lane cost p95 ≤ 1.5 ms per inferred frame, logged as `stats.surfaceLane.costMs` and counted in `post`.

**At snapshot** (`RoomDetector.swift:363-369`):
- **Eligible** means `n >= 3` and `maxScore >= threshold(cls)` (`detectorClasses.ts:98-104`).
- **Merge** same-class clusters whose centres lie within 0.30 m. The merged cluster keeps the id of the best-ranked member (rank by
  `detectorRank`, `RoomDetectorMath.swift:326`; ties go to the lower index). The id is therefore deterministic and survives the merge.
- **Caps.**
  - Per class: `detectorSurfaceClassLimits` (table above, default 4).
  - Per scan: `detectorSurfaceRowLimit = 12` classes, best-ranked class first (owner Q3).
  - Neither touches the 60 marks.
- **Count-only entry.** When a class has no eligible cluster but `peakFrameCount >= 1` reached in >= 5 frames at threshold score, it
  yields a count-only entry: `approx: true`, no clusterId and no crop. Rooms without LiDAR depth do not go silent. Its count shows as
  "≈N". For `decor` and `box`, which are noisy, no count is shown, only the row.

**Result field.** A new top-level field next to `marks` (`RoomCaptureHost.swift:487`). It is also stored in the raw scan, which holds
keys and numbers only:

```json
"surfaceSuggestions": [
  { "cls": "cushion", "key": "textiles.cushion", "count": 3, "approx": false, "score": 0.83,
    "items": [ { "id": "<clusterId>", "score": 0.83, "observations": 7, "size": [0.42, 0.40] } ] }
]
```

- **Positions (rev 3 amends this).** Each item may carry `at: [x, z]`: room-local metres rounded to the centimetre, in the same frame the
  review plan draws (the host converts the lane's session-frame centre with the floor-polygon frame `normalizeCapture` uses, and strips
  the internal `world` member). No height, no session or absolute coordinate. JS must never treat it as a placement; see "Rev 3".
- **Logging.** Centres, merges and reasons are logged under `detector.surfaceClusters` (reasons
  `observations|score|classLimit|rowLimit|merged|eligible`) for `tools/m9-replay` and B1 tuning.

## 4. Crops (BLOCK 1: gated by OBJECT_PHOTOS only)

- **Own mailbox.** The lane publishes `DetectorSurfaceBox`es to a new `surfaceBoxes` mailbox, separate from the GEN cluster mailbox.
- **`laneOff` flag.** The recorder gets `laneOff`, true unless the account has OBJECT_PHOTOS (and `cropsFlagged`). It is independent of
  `genOff` and of OBJECT_PHOTOS_GEN.
- **Early return.** The guard at `RoomCropRecorder.swift:98-99` becomes "no RoomPlan candidates, no GEN clusters and no lane boxes".
  `recordSurface` runs after `recordMatch`, shares the pending-encode admission (`maxPending`) and records at most one lane box per frame.
- **MATCH-grade crops.** 448 px long side, bins, at most 3 per cluster. With 12 rows × class limits, a scan has at most 40 lane
  clusters, so at most 120 small JPEGs. They count toward the existing sidecar cap. GEN is never recorded for the lane.
- **Box.** The cluster centre and size, clamped 0.05–1.0 m. Occlusion ignores the RoomPlan object whose top contains the box bottom
  (the carrier).
- **96 px floor.** The lane minimum short side is 96 px (MATCH uses 160, `RoomCropSelection.swift:24`). Crops between 96 and 159 px get
  `thumbOnly: true` and are **thumbnails only**: no matcher input, never uploaded.
- **Commit.** The manifest row is `objectId = clusterId`, `sourceId = "det:<clusterId>"`, `"lane": "surface"` (`RoomCropStore.swift:9,182`).
- **B2 crops never leave the phone.** Upload pairing finds no saved object for them (`objectCropUpload.ts:105-108`). They are purged
  with the raw scan and on OBJECT_PHOTOS withdrawal.

## 5. JS: normalisation, store, data placement

- **`normalizeCapture`** reads `surfaceSuggestions` into `meta.surfaceSuggestions`, memory only. It drops:
  - classes outside the allowlist;
  - unresolved keys and label-only keys;
  - non-finite numbers;
  - anything past 12 classes, and items past the class limit.
- **SURFACE marks stay dropped.** `normalizeCapture.ts:396` is unchanged until B1.
- **Storage: phone-only until Save. No room-document, API or schema change.**
  - `CapturedObjectSchema` needs a pose.
  - The server's 150-object cap, the visibility PATCH and Q-O1 (`M9-2-home-capture-detector-spec.md:25-33`) all assume a box.
  - Only the user's product picks survive Save, as a hand-off to the editor (§7).
  - The raw scan keeps the suggestions for replay.
- **Store (BLOCK 2: keyed by class).**
  - `surfacePicks: Record<cls, { productId, name }>` holds **one** product per class.
  - `surfaceDismissed: cls[]`.
  - Both are cleared by `discardCapture` (`store.ts:61-63`).

## 6. Review UI: "Masa/raf üstü" (owner Q2: one row per class)

- **Card.** A new `SurfaceSuggestions` card under `SuggestedObjects` (`capture-review.tsx:247`), shown only when visible rows exist.
  Header: "Masa/raf üstü". Help text: "Konumları bilinmiyor; seçtiğin ürünü odaya ekleyip sen yerleştirirsin." Nothing is drawn on the plan.
- **Row contents.**
  - The class label.
  - The count: "×3", "≈3", or none (§3).
  - A thumbnail: the best crop of the class, read with `readObjectCrop` (`objectCropUpload.ts:181-184`), or a category icon.
  - Buttons: **"Benzerini bul"** and **"Kaldır"**.
- **Hidden rows.** A row whose class has no slug, or whose category has 0 products, is not shown (NIT). It is logged in the
  capture summary only.
- **No crop.** When there is no crop (not flagged, no OBJECT_PHOTOS, count-only, or rejected), the row shows the icon and stays usable.
- **"Benzerini bul"** pushes `/rooms/capture-similar?cls=<cls>`.
  - The list: products of the slug through `useProductsInfinite({ category })` (`catalog.ts:60`) and `ProductCard`.
  - Only products with `asset.glbUrl` are listed (`editor.store.ts:3512-3513`).
  - **"Ekle"** sets the class pick. The row then shows the product name, "Değiştir" and "Kaldır".
  - Matching is not used. It moves to a worker job after Save (`M9-cross-plan-review-2026-11-10.md:60`) and can later sort this list.
- **One pick places one item**, even for "×3". The user duplicates it in the editor (task 58-A `duplicateItem`).
- **Accessibility** follows `SuggestedObjects`: focus moves after Kaldır, `announceQueued`, `maxFontSizeMultiplier`.
- **Save** never waits on this card. Unpicked rows are dropped.

## 7. Save → editor hand-off (SHOULD 6: one-shot)

**Ordering.** The list is the incoming product from `place` first, then the class picks in row order, **deduplicated, then capped at 8**.

**Why not a URL.** Putting the list in the URL would re-place items on a WebView remount: the WebView source keeps the query
(`bridge.ts:93`) while the web side re-runs the intent (`usePlaceProduct.ts:89-124`).

**The hand-off instead:**
1. Mobile keeps `pendingPlacements = { handoffId: uuid, productIds }` in memory, keyed by design id. It is not in the URL.
2. After the editor's `ready` bridge message, mobile posts `{ type: 'placePending', handoffId, productIds }` once.
3. Mobile deletes the entry when the web answers `{ type: 'placePendingAck', handoffId }`.
4. The web stores handled `handoffId`s in `sessionStorage` (wrapped in try/catch) and ignores repeats. A remount therefore places nothing twice.

**Single-product `?place=`.** The existing path from the product page stays as it is, with a remount test added. If that test shows
re-placement, the same one-shot fix is applied to it as a separate commit.

**Placement on the web side:**
- `fetchProductsBatch(ids)`.
- `placeDecision` per item against `countedPlacements + i` (quota per item).
- A non-SURFACE product goes through `addItem` at its default spot.
- A SURFACE product goes into the tray (§7a).

### 7a. Pending placements tray (owner Q1 a; SHOULD 7: generic)

- **New editor UI.** A generic `pendingPlacements` list in the editor store, `{ id, productId, source: 'capture-b2' | 'b1' | 'home' }`, so
  B1 and P3 home capture reuse it.
- **Display.** Chips titled "Yerleştirilecekler" above the toolbar.
- **Chip actions.**
  - A tap runs the existing host pick (`pickSurface`, `editor.store.ts:2478`). On success the chip is removed.
  - With no host, the chip says "Önce bir masa/sehpa ekle".
  - "×" drops the chip.
- **Storage.** Editor memory only (no schema change). A reload loses it, and a notice says so while chips remain.
- **Later.** Persisting the tray is a follow-up, decided with B1.

## 8. B1 upgrade path

- **Same cluster, same id.** B1 ray-casts lane cluster centres onto carrier top faces (RoomPlan table, storage, bed and sofa; soft hosts
  by the CV2-22 seat fractions). On a hit it emits a detected SURFACE `RoomMark` with the **same `clusterId`**. The saved `sourceId` is
  `det:<clusterId>`, and the B2 crops (non-`thumbOnly`) then upload through the existing pairing.
- **Fallback.** Unplaceable items stay in `surfaceSuggestions`. The card and the tray remain.
- **What B1 needs (its own spec):** SURFACE marks in `normalizeCapture`; a carrier link between captured objects; captured carriers as
  editor hosts (`hostEligible`, `editor.store.ts:2042-2054`).

## 9. Tests

- **Swift (`RoomDetectorTests.swift`):** allowlist, and duplicate-class detections never enter the lane; box-centre point and 0.20 m
  fuse; gates (n, score, the 5-frame count-only rule, no "≈" count for decor and box); the 0.30 m merge keeps the best member's clusterId
  (deterministic across input orders); class limits and `detectorSurfaceRowLimit`; thermal skip; lane JSON bounded, finite, with **no
  world-frame coordinate (only the room-local `at`)**; `:238-239` unchanged; lane box builder and the 96 px `thumbOnly` flag; recorder consent: OBJECT_PHOTOS only → lane
  crops and no GEN, no consent → no lane crops, GEN on with the lane off → unchanged.
- **Replay (`tools/m9-replay`):** golden run on the 2026-11-08 home scan with `marks` and `clusters` **byte-identical with the lane on
  and off**; lane counts match native; allowlist mirror check.
- **Jest:** `normalizeCapture` validation and caps, and it still drops SURFACE marks; picks keyed by class and cleared on discard; rows
  (crop, no crop, ≈ count, hidden without a slug); Kaldır focus and announce; the similar screen filters by slug and glb; hand-off (dedup,
  then the cap of 8, one post, entry deleted on ack); `cropFiles` returns no lane crops for an unsaved room (privacy pin).
- **Web (vitest):** `placePending` with several ids, quota per item, SURFACE → tray, a repeated `handoffId` ignored; a remount places
  nothing twice; tray chips (host pick, no-host text, ×); the single-`place` remount test.
- **Manual (phone, flagged account):** a coffee table with 6+ objects and a sofa with cushions → at most 12 grouped rows; two picks →
  one placed, one tray chip; reloading the editor duplicates nothing.

## 10. Privacy

- **Crops.** Lane crops are tabletop photos: documents, screens and photos may be visible. They require OBJECT_PHOTOS, are MATCH size,
  are never uploaded in B2, and are purged with the raw scan or on withdrawal. No GEN.
- **Raw scan and the rest.** Class names and numbers plus a room-local x/z per item (rev 3), with no world-frame or absolute coordinate in
  the result; the x/z lives only in the phone review state and the raw scan (which already holds the session-frame centres under
  `detector.surfaceClusters`) and is never stored on the server. No fal.ai or paid endpoint, and no API,
  schema or consent-text change.

## 11. Owner answers (2026-11-10)

Q1 (a) the "Yerleştirilecekler" tray; Q2 (a) one row per class with a count; Q3 12 rows per scan; Q4 (b) trash can, box, security
camera and smoke detector are listed until CV2-22.

## Appendix A — M9-2 amendment text (for the M9-2 owner to apply)

> **§4.x Surface suggestions per room (M9-1f).** In home capture, each room's detector snapshot also yields `surfaceSuggestions`
> (M9-1f §3). They are stored per room in the home-capture sidecar/ledger next to that room's detections, under the room's id. Each item
> keeps its `clusterId`, which must stay stable across the room commit and the processed-id mapping (like `det:<clusterId>` detections).
> They are not posted to the room document. The home review shows the M9-1f "Masa/raf üstü" card per room. Class picks are handed to the
> editor of that room's design through the M9-1f one-shot `placePending` message, and land in the shared pending-placements tray
> (`source: 'home'`). Lane crops follow `HOME_OBJECT_CROPS` + OBJECT_PHOTOS and the M9-1f §4 rules (never uploaded, purged with the
> home's scan). The Q-O1 "visible" rule does not apply to them: they have no box.

## Merge notes from P3 (2026-11-10)
- `placePending` as an embed message goes into BOTH protocol copies (`apps/web/src/embed/protocol.ts`,
  `apps/mobile/src/editor/protocol.ts`) under the 32 KB raw cap, with a parity test.
- On P3's branch `protocolParity.test.ts` checks `home(Stair|Room)` blocks (count 6) and `homeRoom/selected` gained
  `action: 'design'|'menu'` (6b922d5f). From the home overview the editor opens via `openRoom` /
  `createNamedDesignAndOpen` (`apps/mobile/src/rooms/openRoom.ts`), so a tray opened from the home view arrives after
  that call.

## Part 2 implementation notes (2026-11-10)
- **Deploy order: web before the app.** An older web build rejects `placePending` (strict message union), so the web with the tray must be
  live before an app build that sends it. As a safety net the app waits `HANDOFF_ACK_TIMEOUT_MS` (20 s) after posting; without a
  `placePendingAck` it drops the entry and reloads the editor once with the old single `?place=<first product>` path, so that product
  is never lost (the remaining products of that hand-off are not).
- **Hand-off message:** `{ type: 'placePending', designId, handoffId, productIds (1..8), source? }`. The page handles it only for its own
  design (another design's message stays queued, is never acknowledged). Raw host messages over `MAX_HOST_MESSAGE_CHARS` (32 KB) are
  ignored before `JSON.parse`, in both protocol copies.
- **Every hand-off product becomes a tray chip** (deduplicated page-side, one quota check per item); nothing is added to the scene at
  hand-off time, so a reload before Save loses nothing.
- **Tray persistence:** per-design `localStorage` record (not the scene: no schema change, no dirty flag, no second-device sync), with
  handled hand-off ids and timestamps (pruned after 30 days) and `storage`-event sync between tabs.
- **`?place=` replay:** the WebView source keeps its query, so the app drops `place` for any WebView mount after the page was ready with it
  (`useOneShotPlace`); the page itself still places whenever the URL carries `place`.

## Rev 3 (2026-11-11): where and what the items are (owner feedback after a real scan)

Owner: rows like "Kirlent ×6" did not say what or where the items were. Changes:
- **Position export.** `DetectorSurfaceSuggestion.json` carries an internal session-frame `world` [x, z] per item; `RoomCaptureHost`
  passes every row through `detectorSurfaceRoomLocal` (RoomSurfaceLane.swift), which removes `world` and adds `at` [x, z] (cm, room-local)
  from `DetectorRoomFrame`, a mirror of the `normalizeCapture` frame (largest floor, longest undirected edge, ties to the smaller angle,
  minimum shifted to the origin). No usable floors: no `at`, `world` still removed. Marks, the 60 limit and `detector.surfaceClusters` are unchanged.
- **JS.** `normalizeSurfaceSuggestions` keeps a finite `at` (|v| <= 200, rounded to cm), else the item stays without it; old scans normalise as before.
- **Plan.** Tapping a row's text or its "Planda göster" button (only when an item has a position) sets `surfaceFocus`; the review plan draws
  numbered copper dots at `at` (`FloorPlanCanvas.surfaceMarkers`) and the row says "Plan üzerinde işaretli". One focused row at a time;
  removing the row clears it; "Plana git" appears while the plan is off screen.
- **Where.** Each item gets a numbered line from the RoomPlan objects (`surfaceItemPlaces`): on an object (footprint, 10 cm tolerance),
  beside one (<= 60 cm) or "odada, eşyalardan uzakta"; object phrases per RoomPlan category in tr/en ("kanepenin üstünde",
  "masanın yanında"). No position, and count-only rows: "konumu bulunamadı"; a count-only class still lists its row.
- **Photo.** The row thumbnail is unchanged (OBJECT_PHOTOS path, no consent change). Without a crop, a reason line ("fotoğraf kapalı",
  "sayım, fotoğraf yok", "fotoğraf yok") shows in dev builds only.
- **Cushion carrier.** A cushion only looks at beds, sofas and chairs within 30 cm: "yatakta" or "koltuk/kanepede". When every item of
  the row is on a bed the slug is `CUSHION_BED_SLUG` (pillows), otherwise the class slug. **TODO:** `yastik` (under dekorasyon, CV2-22 W0b)
  is not in this branch's catalogue data, so `CUSHION_BED_SLUG` is `null` and cushions keep `kirlent`; set it when the slug ships.
- **Tests.** Jest: normalisation of `at`, places, slug choice, row lines, focus/hide/dismiss, no-position and count-only rows, dev-only photo
  reason, cushion carrier, plan dots. Host Swift: room-local conversion with known numbers, no `world`/absolute key in the result, no-frame
  and count-only rows.

## Rev 4 (2026-11-14): B1 and the server summary (privacy update to section 10)
B1 is specified in `M9-1f-B1-carriers-spec.md` (light path: carrier link in JS, guest on the carrier's replacement item; section 8's SURFACE marks and captured hosts are not built). Owner answer Q3 (a) of M9-4 changes section 10: for ROOM_DETECTOR accounts with an active DETECTOR consent, the server now stores a **detection summary** (class keys, counts, item sizes and, for items on a RoomPlan carrier, the carrier's object id plus a carrier-local offset) in `rooms.detection_summary` (`M9-4-P3-surface-lights-spec.md` section 2). It holds no photo and no absolute or session-frame coordinate; dismissed or unseen rows are not uploaded; lane crops still never leave the phone. DETECTOR withdrawal, room deletion, account deletion and ROOM_DETECTOR removal null it, and strip the copy in match proposals (the boxes stay as decided, L7).

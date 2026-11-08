# M9-1b: Catalogue match at about 95 % likeness

Status: spec draft rev 1, 2026-11-08. Branch `feature/m9-1a-detector`. Docs only: nothing here has been run, no DB write, no
migration, no download. Licence pages for the candidate embedding models were read (section C3). Each part (M9-1b1 ...) still gets
its own detailed spec, architect review and the owner's go, as in `M9-00-plan.md` section 11.

Depends on: `M9-1b-catalog-import-spec.md` (live catalogue in local Postgres; "M9-1b-0"). Feeds: M9-1c (generation) with every
object this part abstains on.

## 0. Owner requirement and what it means

Owner, 2026-11-08: a catalogue product is placed only when it is about 95 % like the scanned object in size, colour, material and
appearance. If any difference would break 95 %, the product is not placed and the object falls through to 3D generation (M9-1c).
Category + size + name alone was rejected.

Definitions used below:
- **Accepted match** = every hard gate passes and the calibrated probability `p` is at least the threshold `tau`.
- **`p`** is the estimated probability that the owner would label the pair "aynı" or "benzer" (`M9-00-plan.md` lines 428-432).
  "95 %" is a precision target on the owner's labels: of the matches the system accepts, at least 95 % are labelled aynı/benzer.
  Owner decision 1 (section 6) confirms whether "benzer" counts as correct, or only "aynı".
- **Abstain** is a first-class result. A wrong placement costs more than a generation call, so every uncertain case abstains.
- Owner-approved data scope (2026-11-08): one-time download of the live catalogue's public product images to compute embeddings
  locally (images outside the repo, deleted after the test, embeddings kept); the phone stores a few photo crops per object
  (test accounts behind `ROOM_DETECTOR` only, private storage, purgeable; never in the raw-scan JSON or the RoomDocument; CON-12 test
  exception, restated in "Boundaries" below). No paid APIs. No GPL/AGPL code or weights.

## 1. Verified inputs (what exists today)

- Capture keys to catalogue categories: `CAPTURE_CATEGORY_SLUG` and `catalogCategoryForCaptureKey()` in
  `packages/scene-schema/src/taxonomy/catalog.ts` (lines 4-132). Value `null` (e.g. `climate.heater`, `appliances.small`,
  `electronics.speaker`) means "no catalogue category": the object never matches. Several keys share one slug (`seating.sofa`,
  `seating.corner_sofa`, `seating.sofa_bed` -> `kanepe`). Import spec section 5: 17 mapped keys have zero live products
  (curtains, rods, blinds, `openings.*`, `kids.bed`, ...); they return `NO_CANDIDATES`.
- RoomPlan object attributes are serialised by `apps/mobile/modules/capabilities/ios/RoomCaptureSerializer.swift` lines 84-94 as
  strings: `chairType` (dining/stool/swivel/unidentified), `chairLegType` (four/star/unidentified), `chairArmType` and
  `chairBackType` (existing/missing), `sofaType` (rectangular/lShaped/lShapedExtension/singleSeat/unidentified), `tableType`
  (coffee/dining/unidentified), `tableShapeType` (rectangular/circularElliptic/lShaped/unidentified), `storageType`
  (cabinet/shelf/...).
- Catalogue product fields (`apps/api/prisma/schema.prisma`, `Product` ~line 671): `width/depth/height` (m), `materials`,
  `colours`, `style_tags` (text arrays, **empty for the 4,518 ABO products**), `name`, `description`; mesh bounds in
  `assets_3d.bounds_width/depth/height` (line 561); `ProductVariant` (colour variants); `ProductFamilyMember.colourHex`. Images:
  `product_images` with `embedding vector(512)` and `embedding_model_version` (lines 1016-1017), unused by any code. There are no
  facet columns (arms, legs, shape) and no material/colour data for ABO. Facets and material must be derived from images.
- Phone frame path: `RoomFrameTap.swift` samples ARKit at 2 Hz (`init(rate: 2)`, thermal throttle, 0 Hz at serious/critical) and hands
  each consumer an immutable `FrameSample` (`capturedImage`, `cameraTransform`, `intrinsics`, `imageResolution`,
  `ambientColorTemperature`, `trackingState`), valid only for the call. `RoomDetector` (a `RoomFrameConsumer`) runs YOLOX-S on the
  ANE (p50 inference 15.7 ms, `M9-1a-verification.md` section 4a) and fuses detections into world-space `DetectorCluster`s
  (position, size, surface; `RoomDetectorMath.swift` line 261). `RoomColorSampler` is a second consumer that already projects
  RoomPlan boxes into frames with `roomColorProject` and tests occlusion with `roomColorOccluded` (`RoomColorMath.swift` lines 83,
  160). Both prove that world-to-image projection of RoomPlan and detector geometry works on the phone.
- Detector box sizes are clamped estimates (4a size check: plant height capped at 120 cm, curtain width off by 17-67 %), and detector
  precision is low (about 0.36; 18 of 32 suggestions wrong in run 1). Consequences used below: detector-only sizes are not trusted by
  the size gate, and a category-confirmation gate stops false detections from reaching a placement.
- Raw scans live as JSON in `Application Support/room-scans/<sha256(owner)>/<id>.json` (`RoomScanStore.swift` lines 76-118), 14-day
  retention, `isExcludedFromBackup`, file protection `.complete`. "Paylaş" in `apps/mobile/src/app/settings/raw-scans.tsx` line 55-60
  shares only `roomScanFileURL(...)` of the JSON.
- Private bucket: `PrivateStorageService` (`apps/api/src/storage/private-storage.service.ts`: `enabled`, `put`, `head`, `delete`,
  `presignGet` <= 5 min). `apps/api/.env` already sets `S3_PRIVATE_BUCKET=keyif-m9-private` for `keyif_m9`. The flag gate is
  `user.features.includes(UserFeature.ROOM_DETECTOR)` in `detector-model.service.ts` line 32. API port 3500, web 5573.
- `apps/mobile/modules/capabilities/ios/` has no Home files on this branch: `HomeCaptureHost` / `HomeCaptureStore` /
  `MultiRoomProbe*` live on `feature/p3-0-home-model` (branch exists locally).

## 2. A. Hard gates (a failed gate means no placement, whatever the score)

A candidate product must pass all of A1-A4. Gates run in SQL/TS before any scoring so the scoring set is small (a category has
at most about 400 imported products, import spec section 5; restrict to imported-catalogue vendors as it states).

### A1. Category
1. `catalogCategoryForCaptureKey(key)` -> slug; candidates = that category and all descendants (recursive CTE on `categories.parent_id`).
   `null`/undefined slug -> abstain `NO_CATEGORY`; no products -> abstain `NO_CANDIDATES`.
2. **Category confirmation (A1b).** SigLIP zero-shot over the crops: softmax of the object crops against the labels of the sibling
   categories of the slug (e.g. `kanepe`, `koltuk`, `berjer`, `puf`, ...) plus a "not furniture" / "other" label. Require
   `p(slug) >= 0.5` aggregated over crops, else abstain `CATEGORY_UNCONFIRMED`. This is what stops the false freezers, fans and
   mirrors (4a/4b findings) from being matched. Threshold calibrated in M9-1b6.

### A2. Size (per axis, then aspect)
The object box is `(w, h, d)` metres; the product box is `assets_3d.bounds_*` of the current VALIDATED asset (the mesh that would be
placed); `products.width/height/depth` must agree with the bounds within 5 %, else the product is excluded from matching and listed
in the job report. Per axis: `|box - product| <= max(tol_rel * product, 0.03 m)`.

| Family (capture key prefixes) | w | h | d | Extra rule |
|---|---|---|---|---|
| Large furniture and appliances (`seating.sofa*`, `beds.*`, `tables.dining/bar`, `storage.*`, `appliances.*`, `office.desk`) | 10 % | 10 % | 10 % | aspect |
| Mid furniture (`seating.chair/armchair/stool/...`, `tables.coffee/side`, `beds.nightstand`, floor/table lamps) | 10 % | 10 % | 12 % | aspect |
| Flat items (`decor.wall_art`, `decor.mirror`, `textiles.rug`) | 8 % | 8 % | ignored | thickness ignored |
| Plants (`decor.plant`) | 20 % | 15 % | 20 % | no aspect check |
| Hanging lights (`lighting.chandelier/pendant`) | 12 % | ignored | 12 % | drop length is adjustable, body width decides |
| Wall units (`climate.air_conditioner`, `appliances.range_hood`) | 8 % | 8 % | 12 % | aspect |

- **Aspect check:** `|ln((w/h) / (W/H))| <= ln(1.12)` and the same for `w/d`, where capitals are the product. It is tighter than
  the per-axis bands (which alone allow about 22 % ratio drift).
- **Rotation:** product width maps to box x and depth to box z. Swapping w and d is allowed only for round/organic items
  (`tableShapeType = circularElliptic`, plants).
- **Scaling on placement:** the accepted product is scaled non-uniformly to the box, which is at most the tolerance (<= 10 %), so
  distortion is invisible.
- **Size trust:** the gate runs only when `size_source` is `roomplan`, `measured` (the "Olc" tool) or `user` (edited in review).
  `detector_estimate` sizes abstain with `SIZE_UNTRUSTED` until the owner confirms or measures the size (4a: sizes were clamped).
  The RoomPlan window agrees that RoomPlan box sizes are the trusted source.
- Numbers above are starting values; M9-1b6 reports precision per family and may tighten them. They are never loosened without
  the owner.

### A3. RoomPlan attributes -> catalogue facets
The catalogue has no facet columns and ABO has no tags. Derivation: per product, zero-shot SigLIP on its images with prompts per
facet; aggregate over the images by the majority value with its mean probability; store `(product_id, facet, value, p)` in the
product feature table (C4). Mapping:

| RoomPlan attribute (values) | Facet | Catalogue source today | Derivation | Use |
|---|---|---|---|---|
| `chairArmType` (existing/missing) | `arms` | none | zero-shot "chair with / without armrests" | veto if both known and different |
| `chairBackType` (existing/missing) | `back` | none | zero-shot | veto, same rule |
| `chairLegType` (four/star) | `legs` | none | zero-shot ("four legs", "star base") | veto |
| `chairType` (dining/stool/swivel) | `chair_kind` | category (`sandalye` vs `tabure`), name | category first, zero-shot to split swivel | veto |
| `sofaType` (rectangular/lShaped/lShapedExtension/singleSeat) | `sofa_shape` | name words ("kose", "L") sometimes; else none | zero-shot + box aspect | veto |
| `tableShapeType` (rectangular/circularElliptic/lShaped) | `table_shape` | none | zero-shot + product w/d ratio (round = ratio near 1) | veto |
| `tableType` (coffee/dining) | `table_kind` | category (`sehpa` vs `yemek-masasi`) | from A1 | via category |
| `storageType` (cabinet/shelf) | `storage_kind` | category | from A1 | via category |
| `unidentified` or absent | | | | no constraint |

Rule: a facet vetoes only when RoomPlan's value is known (not `unidentified`) **and** the product's derived value has `p >= 0.7`
**and** the two differ. Otherwise it is a soft feature in the score (B). RoomPlan's attribute accuracy on the owner's rooms is not
known; M9-1b6 measures it against the owner's labels and keeps each facet a soft feature until its agreement is at least 90 %.

### A4. Evidence
At least 3 crops from at least 2 azimuth bins (C1) and median crop quality above a floor, else abstain `INSUFFICIENT_EVIDENCE`.
Matching is never done from one lucky photo.

## 3. B. Similarity score and decision

### B1. Signals (all computed per candidate, per object)
1. **Appearance (`s_app`)** from image embeddings. Object side: up to 6 crops (C1), each embedded as a tight crop plus margin.
   Product side: all its images (about 3.8 per ABO object), embedded on a neutral background. For each crop take the max cosine
   over the product's images, then the **median** over crops (robust to one occluded crop), also report the min of the best 3
   crops (view consistency). Domain gap (clean studio shots against cluttered phone crops) is the main risk; mitigation in section 5.
2. **Colour (`s_col`)**. Foreground = box core (central 60 %) minus pixels within dE2000 8 of the surrounding ring median (wall or
   floor; the crop carries a 25 % margin and `boxInCrop`). Dominant 1-3 colours by k-means in CIELAB with weights; the same on
   product images after dropping near-white background (L > 96, chroma < 4). Palette distance = EMD with ground distance dE2000
   (3 x 3, solved exactly). Two checks:
   - *Normalised*: crops are first white-balanced with a von Kries gain from the scan's neutral reference (the ceiling colour that
     `RoomColorSampler` already estimates, else `ambientColorTemperature` per frame); report EMD dE2000.
   - *Balance-invariant*: ignore the common chroma shift: compare hue angle (difference <= 15 degrees when chroma > 15) and, for
     achromatic items (chroma < 10), compare only the lightness class (black / dark grey / light grey / white) with a wide band.
     Both must pass their floors; the second protects against a warm-lit white sofa being rejected as beige.
   Starting floors: normalised EMD dE2000 <= 12 or balance-invariant check passing with EMD <= 18. Calibrated in M9-1b6.
   No re-tinting in M9-1b: a colour miss means abstain (re-tint belongs to the M9-1c tier 2).
3. **Material (`s_mat`)**: zero-shot SigLIP (sigmoid scores) over {wood, metal, fabric, leather, glass, stone, plastic}; crop side is
   the mean over crops, product side the mean over its images, overridden by `products.materials` text when present (the 145
   Renoda Studio products). Veto when both sides' top-1 are confident (>= 0.6) and differ; otherwise a soft feature (L1 distance).
4. **Pattern / texture (`s_pat`)**: zero-shot over {plain, striped, checked, floral, geometric, textured/boucle}; plus cosine between
   embeddings of a centre patch (central 30 % of the box, resized to the model input). Veto when both confident and different.
5. **Facet agreement (`s_fac`)**: fraction of RoomPlan facets (A3) that agree, with unknown counted neutral.
6. **Set consistency**: objects that form a set (same capture key, same colour cluster, size within 5 %, within 1.5 m of a table
   for chairs) are decided together: crops are pooled across the set for the score, one product is assigned to all members, and each
   member must still pass its own A2. If one member fails A2 the set splits and that member abstains.
7. **Room style (tie-break only)**: `style_tags` overlap with the room's accepted items, available for the 145 Studio products only.
   Applied only among candidates whose `p` is within 0.02 of each other and all above `tau`. It never lifts a candidate over `tau`.

### B2. Combination and decision
Not a weighted average that lets a good score hide a bad one. Order:
1. Gates A1-A4 and the vetoes (material, pattern, facet, colour floors) remove candidates.
2. Remaining candidates get `x = [s_app_median, s_app_view_min, s_col, s_mat, s_pat, s_fac]` and
   `p = calibrate(sigmoid(w . x + b))`, with `w, b` fitted by L2 logistic regression on the owner's labels (M9-1b6) and a Platt or
   isotonic step on held-out folds. A 6-feature model is fittable from about 200 labelled pairs (40-50 objects x top-5).
3. Accept the best candidate when `p >= tau` and `p(best) - p(second) >= 0.05` unless the two are the same family
   (`product_families`, differing only in colour or size). Otherwise abstain `LOW_CONFIDENCE` or `AMBIGUOUS`.
4. Before calibration exists, shipped weights are `calibrated: false` and the engine **always abstains** (it still returns ranked
   candidates for the review page). Nothing is placed from an uncalibrated engine.

Abstain reason codes (stable strings in the API): `NO_CATEGORY`, `NO_CANDIDATES`, `CATEGORY_UNCONFIRMED`, `SIZE_UNTRUSTED`,
`SIZE_MISMATCH`, `FACET_CONFLICT`, `MATERIAL_CONFLICT`, `PATTERN_CONFLICT`, `COLOUR_MISMATCH`, `INSUFFICIENT_EVIDENCE`,
`LOW_CONFIDENCE`, `AMBIGUOUS`, `NOT_CALIBRATED`.

### B3. Calibration from the owner's labels
1. Sample 40-50 objects across anchor, mid and small families from 2-3 rooms (including the re-scanned living room and kitchen).
   Per object show the top 5 ranked candidates **and** 2 random same-category lower-ranked candidates (hard-ish negatives), so the
   fit sees rejections as well.
2. Owner labels each pair "aynı / benzer / farklı" and marks "hicbiri uymuyor" when no candidate fits (this is a valid answer and
   feeds the abstain rate).
3. Fit with leave-one-object-out cross-validation; report precision, recall (share of objects with a placeable product) and the
   threshold curve, overall and per family. Choose `tau` as the smallest value whose **cross-validated** precision is at least 95 %.
4. **Honest sample size.** With n accepted matches and zero errors, the one-sided 95 % lower bound on precision is
   `0.05^(1/n)`: 59 error-free accepts are needed to demonstrate 95 %, 45 error-free accepts to demonstrate it at 90 % confidence.
   40-50 objects give an estimate, not a proof, and the acceptance wording must say so. A second labelling round (about 100
   objects in total, plus the corrections the owner makes in daily use) is what could prove it. Owner decision 3.
5. Re-calibration is a script run (`calibration.json` is versioned); labels keep accumulating from the review page.

## 4. C. Pipeline: pieces and where they run

```
phone (single room scan)           Mac / local API (keyif_m9)                         owner
 ARKit 2 Hz frames                     |                                               |
  -> keyframe recorder (temp, local)   |                                               |
  -> scan end: project boxes,          |                                               |
     cut crops -> private sidecar      |                                               |
  -> save room, then upload crops ---> PUT /capture/rooms/:id/object-crops (flag)      |
                                       -> private bucket u/<user>/rooms/<room>/crops/  |
                                       -> tools/m9-match feature service (crops)       |
 catalogue images (assets.renoda.app) -> one-time cache -> same service -> features    |
                                       POST /capture/rooms/:id/matches                 |
                                         gates (SQL) + scoring (TS) -> top-k + flags   |
                                       web review page <------------------------------ sees factors, labels
```

### C1. Phone crop capture

**What is recorded.** A new `RoomFrameConsumer`, `RoomCropRecorder`, in a new file `RoomCropRecorder.swift`, registered next to
the detector with `frameTap.register` (`RoomCaptureHost.installDetector`, line ~106). It exists only when the detector mode is not
off, i.e. the account has `ROOM_DETECTOR`. Per frame (sync part, within the sample's lifetime):
- reject unless `trackingState == .normal`;
- sharpness: variance of a Laplacian on the luma plane downsampled to 480 x 360 (vImage); reject below 0.5 x the running median
  (motion blur);
- reject when angular speed between consecutive poses exceeds 45 degrees/s;
- keep only when the pose is new: translation >= 0.25 m or yaw >= 15 degrees from the last kept frame;
- encode the full-resolution frame as JPEG q85 (about 0.4-0.6 MB) into a temporary folder
  `Application Support/object-crops-tmp/<scanId>/` with `.complete` protection and `isExcludedFromBackup`, plus its pose,
  intrinsics, `imageResolution`, `ambientColorTemperature`, orientation and sharpness in a small index. Cap 200 frames (lowest
  sharpness evicted first); roughly 100 MB worst case, deleted after extraction. Skipped when thermal state is `serious`.
This is the only place a camera frame is written to disk. It is not in CON-12's current wording; owner decision 5 covers it.

**Targets.** At scan end (after `takeDetectorSnapshot`, with the final processed `CapturedRoom` and the detector marks), for each of:
- every RoomPlan object whose capture key has a non-null catalogue slug (box from `CapturedRoom.Object.transform` and
  `dimensions`, id = `identifier`, same as `RoomColorSampler`'s `roomColorObjects`);
- every eligible detector cluster and every manual mark, as the box `detectorRoomMark` already builds for the mark (position, size,
  yaw, `RoomMark.id`), so a crop shows the same box the review shows. Clusters that become no mark are skipped.
Crops are made for this superset (the owner may accept or drop marks later); only crops of objects that survive review are uploaded
(C2).

**Projection and selection** (per target, per stored keyframe; pure functions so they unit-test off device):
1. project the 8 box corners with `roomColorProject`; all in front of the camera; projected rectangle clipped to the image with a
   3 % margin; visible share inside the image >= 0.85;
2. distance 0.5-4.0 m; projected short side >= 160 px in the full-resolution frame, and the box covers <= 85 % of the image;
3. occlusion: 3 x 3 sample points on the box face towards the camera, tested against all other RoomPlan boxes and walls with
   `roomColorOccluded`; visible share >= 0.7;
4. score = sharpness x visibility x log(short-side px); azimuth around the object in 8 bins of 45 degrees; first pass picks the best
   frame of each bin, second pass fills up to **6 crops**, at most 2 per bin;
5. needs at least 3 crops over at least 2 bins, otherwise record what exists and flag `INSUFFICIENT_EVIDENCE` in the manifest.

**Crop.** Projected rectangle plus 25 % margin on each side, longest side resized to 448 px, JPEG q85 (about 40-60 KB). Manifest
entry per crop: `boxInCrop` (normalised rect), `cameraDistance`, `azimuthBin`, `sharpness`, `visibility`, `ambientColorTemperature`,
`frameTime`, `orientation`. Per object about 0.3 MB; a 60-object room about 15-20 MB.

**Sidecar.** `Application Support/object-crops/<sha256(owner)>/<scanId>/manifest.json` and `<objectRef>/<n>.jpg`, `.complete`
protection, `isExcludedFromBackup`. `scanId` = the `RoomScanStore` raw-scan id, so deletion joins on it. `objectRef` is the RoomPlan
identifier or `mark:<RoomMark.id>`. The temp keyframe folder is removed right after extraction and orphans are removed at app
start. The sidecar is **outside** `room-scans/`, so `RoomScanStore.list/fileURL` (which only read `*.json` under `room-scans`)
never see it.

**Deletion.** `RoomScanStore.delete`, `deleteAll` and the 14-day `prune` also remove the sidecar folder for the same `scanId`
(RoomScanStore.swift is free to change). Account sign-out clears the owner's sidecars. The server purge is in C2.

#### Boundaries (RoomPlan window)

Constraints from the RoomPlan window, so the later merge with `feature/p3-0-home-model` stays mechanical:
- **Code placement on this branch.**
  - `RoomCaptureHost.swift`: the frame hand-off (creating and registering `RoomCropRecorder`, calling extraction at scan end) is its
    own hunk. Do not touch the `roomPlanCaptureErrorCode` call sites and do not edit `CaptureUtilities.swift`.
  - `RoomDetector.swift`: crop-related code goes in its own new methods (for example `cropTargets(completion:)` reading `clusters`
    on the detector queue). Do not edit the region around line ~212 (`roomMarks` / `roomStats` in the RoomPlan window's wording,
    where `detectorFuse` and the placement row are built on this branch).
  - `CapabilitiesModule.swift`: all new `AsyncFunction`s (list/stat/delete/upload-manifest of crops) in one separate block.
  - `RoomScanStore.swift` may change freely.
  - Everything else is new files (`RoomCropRecorder.swift`, `RoomCropSelection.swift`, `RoomCropStore.swift`).
- **Single-room capture only.** No crops on the home path (`HomeCaptureHost`, `HomeCaptureStore`, `MultiRoomProbe*`, "Evi tara"
  on `feature/p3-0-home-model`). `HomeCaptureReleaseGuardTests.py` enforces CON-12 there and stays untouched. Home crops are a
  later joint spec with the RoomPlan window.
- **CON-12 test exception, stated explicitly.** The exception is the owner's of 2026-11-07 (`M9-00-plan.md` line 461-464): crops may
  be stored and uploaded **only** for the owner's and the team's test accounts that carry `ROOM_DETECTOR`, into the private bucket,
  purgeable per room (C2), with a fixed retention (default 30 days, then purged by the job). Nothing reaches other users before
  the KVKK review, consent text and carve-out exist. Crops never appear in the raw-scan JSON, the RoomDocument or any `capturedObjects`.
- **Guarantees, each with a test.**
  1. The sidecar is excluded from "Share raw scan": test that `roomScanFileURL` returns only a `*.json` path under `room-scans/`,
     that the raw-scan JSON has no `crops`/sidecar key, and that the share handler (`raw-scans.tsx`) takes nothing else.
  2. The sidecar is excluded from the raw-scan upload path: test (`apps/mobile/src/__tests__`) that no raw-scan upload payload
     builder can include a crop path or byte, and the crop upload is a separate function that returns early without the flag.
  3. The sidecar is excluded from the home-capture ledger: a guard test next to `DetectorReleaseGuardTests.py` (Python, source
     scan) asserting that crop symbols (`RoomCropRecorder`, `RoomCropStore`, `object-crops`) appear in no Home* file; re-run on the
     merge with `feature/p3-0-home-model`, where `HomeCaptureReleaseGuardTests.py` must still pass.
  4. Release safety: with the flag off the recorder is never constructed (test on `installDetector` mode `.off`), and there is no
     directory creation without it.
- **No change to RoomDocument, opening ids or shared registry keys.** Reading openings (`placementOpenings`) is fine. Match
  results live in their own tables (C2/C5), and placing an accepted product goes through the existing design placement flow, not
  RoomDocument edits.

### C2. Upload to the local API (test accounts)
- Trigger: after `POST /rooms/capture` succeeds and the room has an id, only if the account has `ROOM_DETECTOR` and
  `PrivateStorageService.enabled`. Upload only crops of objects that were kept in the saved room. Runs in the background and retries;
  failure never blocks or fails the save.
- Endpoints (new `apps/api/src/capture/object-crops.controller.ts`, `@CustomerOnly()`, throttled like `detector-model.controller.ts`,
  gate identical to `detector-model.service.ts` line 32; otherwise 404 `CROPS_DISABLED`):
  - `PUT /api/v1/capture/rooms/:roomId/object-crops/:objectRef/:index` raw `image/jpeg`, <= 200 KB, JPEG magic-byte check,
    owner-of-room check; stored with `PrivateStorageService.put` at `u/<userId>/rooms/<roomId>/crops/<objectRef>/<index>.jpg`.
  - `PUT /api/v1/capture/rooms/:roomId/object-crops/manifest` JSON (the per-crop metadata above); <= 400 crops per room.
  - `DELETE /api/v1/capture/rooms/:roomId/object-crops` purges the room's prefix and rows.
- Table `room_object_crops` (new migration, room id, object ref, index, key, bytes, sha256, `meta jsonb`, `created_at`); a row exists
  for every stored object so purge is verifiable by listing keys against rows.
- Purge: room delete (existing soft delete hooks into the purge, no undo window for crops), `DELETE` above, a script
  `pnpm crops:purge --room <id>|--all --expect-database keyif_m9` (same guard pattern as `detector:register`), and a retention sweep
  (default 30 days). Test lists the bucket prefix before and after (as `M9-00-plan.md` section 4.2 requires).
- Objects never leave the private bucket: the feature service reads them with `presignGet` (<= 300 s) or directly from the local bucket.

### C3. Embedding service on the Mac
Where: `tools/m9-match/` (Python, `uv`-pinned to a PyTorch-supported Python such as 3.12; the system Python is 3.14.7), a local-only
HTTP service on 127.0.0.1 (new port, 3520 proposed), no public exposure, started by the owner. It is a pure **feature extractor**:
input an image (or a crop list), output a vector, material/pattern/facet/category-label probabilities and a Lab palette.
Scoring, gates and persistence live in the Nest API (TS), so the decision logic has one implementation; the Python side only
exports `calibration.json` from the labels.

Model candidates (licences read on the Hugging Face model cards on 2026-11-08; dimensions from the model configs, to be
re-confirmed when the model is loaded):

| Model | Licence (card) | Params | Dim | Notes |
|---|---|---|---|---|
| `google/siglip2-base-patch16-224` (SigLIP 2) | Apache-2.0 | about 0.4 B (card; includes the text tower) | 768 | strongest zero-shot labels (material, pattern, facets, category) via text prompts; needs a new vector column/table |
| `laion/CLIP-ViT-B-32-laion2B-s34B-b79K` (OpenCLIP) | MIT; card warns the 2B-sample LAION subset is uncurated and advises against ready-made commercial products | about 0.2 B | 512 | the only candidate that fits `vector(512)` unchanged; weaker on fine detail |
| `facebook/dinov2-base` (DINOv2) | Apache-2.0 | 86.6 M | 768 | best instance-level visual matching, no text tower, so no zero-shot labels |

Weights/code to avoid: DINOv3 (custom licence, not Apache), any CC-BY-NC checkpoint, any GPL/AGPL runtime.
Recommended plan: run all three on the same images in the M9-1b2 bake-off and pick by measured results, not by name. Starting
recommendation: **SigLIP 2 for labels and appearance**, DINOv2 only if it clearly beats SigLIP 2 on the appearance retrieval test.
Embeddings are written to new tables (not to the unused `vector(512)` column) via a Prisma migration in M9-1b3 once the dimension
is known; the 512 column stays unused unless OpenCLIP wins. Apple Silicon speed is not measured here; the bake-off records images/s on
the M4 Pro via PyTorch MPS (Core ML export only if MPS is too slow). Licence record per model (URL, licence, date, commit hash) goes
into `tools/m9-match/MODELS.md`.

### C4. Catalogue image feature job
- Input: `product_images` of ACTIVE imported products whose category is a descendant of a mapped slug (priority 1), then the rest.
  Image URLs are the `assets.renoda.app` URLs stored by M9-1b-0.
- Download: one connection, 0.35 s between requests (as the catalogue crawl), identifying User-Agent, resumable, `If-None-Match`
  when the server offers it; cache in `~/m9-cache/catalog-images/` (outside the repo, `chmod 700`). 17,832 images at 0.35 s is about
  1 h 45 min of pure delay; the priority-1 subset first so the bake-off can start early. The owner's go is already given
  (one-time download); each run prints the count and total bytes first.
- Per image: embedding, material / pattern / facet probabilities, Lab palette on the background-removed product, quality flags.
  Per product: facet aggregation (A3). A dry run lists counts only.
- After the test: `--purge-cache` deletes the cached images; embeddings and features stay. Records `embedding_model_version`.
- Never writes to the live DB or to any bucket; connects only to `keyif_m9` / `keyif_m9_catalog` through the same allowlist pattern as
  the import spec section 4.

### C5. Match API
`POST /api/v1/capture/rooms/:roomId/matches` (flag-gated like C2; body `{ objectRefs?: string[], topK?: number }`, default all objects
with crops, `topK` 5) and `GET .../matches` for the stored results. Response per object:

```json
{ "objectRef": "mark:...", "captureKey": "seating.sofa", "category": "kanepe", "sizeSource": "roomplan",
  "abstain": true, "reason": "COLOUR_MISMATCH", "calibrated": false, "tau": 0.95, "evidence": { "crops": 5, "bins": 4 },
  "candidates": [ { "productId": "...", "slug": "...", "p": 0.88, "accepted": false,
      "gates": { "category": true, "size": { "ok": true, "delta": [0.04, 0.02, 0.08] }, "facets": [{ "facet": "arms", "room": "existing", "product": "existing", "p": 0.91 }] },
      "factors": { "appearance": 0.84, "appearanceViewMin": 0.77, "colour": { "emd": 14.2, "balanceInvariant": true }, "material": { "room": "fabric", "product": "fabric" }, "pattern": 0.9 },
      "credit": { "licenceId": "CC-BY-4.0", "line": "..." } } ] }
```
- An object that abstains still returns ranked candidates (for review and labels) but never an `accepted: true`.
- Stored in `room_object_matches` (room, object ref, engine version, calibration version, result `jsonb`, created_at).
- Credit line from the import spec's provenance (`creditLine`) because ABO needs attribution on screen.
- Latency target: under 1.5 s per object including embedding six crops (cached by crop sha256).

### C6. Review UI and label collection
- **Web page** (flag-gated, in `apps/web`, route fixed in M9-1b5): per object, the six crops on the left; the top candidates on the
  right with product images, the gate results and the per-factor breakdown; buttons "aynı / benzer / farklı" per candidate and
  "hicbiri uymuyor" per object. The owner is at the Mac for calibration, where side-by-side viewing is practical; the 50-object
  labelling takes one sitting.
- Labels: `match_labels` (user, room, object ref, product id, verdict, engine/calibration version, `created_at`). Every verdict is a
  calibration label, including those on abstained objects.
- **Phone (small):** the existing capture review shows an accepted match as the product thumbnail with its name and a "Degistir /
  Reddet" action; the reject is also a label. Abstained objects show nothing new in M9-1b (generation is M9-1c).
- Placement of an accepted product uses the existing catalogue placement flow (new spec M9-1b7); it never writes RoomDocument.

## 5. Risks and mitigations

| Risk | Effect | Mitigation |
|---|---|---|
| ABO images are studio shots, crops are cluttered phone photos | cosine values low and noisy | tight crop with margin, neutral background on product side, median over crops, calibrated (not raw) scores, bake-off compares models on this gap |
| Lighting and white balance | colour and material errors | von Kries from the ceiling reference, balance-invariant second check, lightness classes for achromatic items |
| Small crops, far objects | weak embeddings | 160 px floor, distance <= 4 m, abstain on `INSUFFICIENT_EVIDENCE` |
| Occlusion by other furniture | wrong colour, truncated shape | box-face occlusion test, visible share >= 0.7, median aggregation |
| Detector false positives and clamped sizes | wrong placements | A1b category confirmation, `SIZE_UNTRUSTED` for detector sizes |
| RoomPlan attribute accuracy unknown | wrong vetoes | facets stay soft until measured >= 90 % agreement |
| Catalogue coverage (ABO has few matches per item) | many abstentions, mostly correct | expected; abstain rate reported per family, goes to M9-1c |
| 95 % not provable with 40-50 labels | overstated claim | report intervals; acceptance wording says "estimated"; second labelling round optional |
| Model licence | blocks shipping | SigLIP 2 and DINOv2 Apache-2.0, OpenCLIP MIT with the LAION data caveat; record per model; re-review before any production use |
| Full frames written to phone disk | privacy | temporary, `.complete`, excluded from backup, deleted after extraction and at launch; test accounts only |
| Phone load (JPEG encode at 1 Hz) | detector/tap drops | measure `skippedBusy` and inference p50 against the 4b numbers (15.8 / 101 ms); disable the recorder at thermal `serious` |
| Crop disk and bucket growth | storage | 30-day retention sweep, per-room purge |
| CORS for product images in the review page | broken thumbnails | plain `<img>` works (import spec section 2); GLB preview is not needed for review |

## 6. D. Parts, tests and acceptance

Order: M9-1b-0 (import) -> M9-1b1 and M9-1b2 in parallel -> M9-1b3 -> M9-1b4 -> M9-1b5 -> M9-1b6 -> M9-1b7.

**M9-1b1 Phone crop recorder, local sidecar (Swift + JS, no upload).** New files only plus the host hunk and module block from the
Boundaries. Tests: Swift unit tests (beside `RoomDetectorTests.swift`) for the pure selection code (corner projection, visibility,
occlusion, azimuth binning, 6-crop pick, eviction), `RoomScanStoreTests.swift` for sidecar deletion and prune, the three
exclusion guards and the Release/flag-off guard (Boundaries). Acceptance on the owner's iPhone: re-scan the living room; per
object crop count and bin histogram; at least 80 % of RoomPlan objects have >= 3 crops over >= 2 bins; sidecar under 25 MB; temp
folder empty after the scan; `skippedBusy` and detector inference p50 within 10 % of the 4b run; the owner views a sample of his
own crops.

**M9-1b2 Mac feature service, bake-off, catalogue job.** Needs the M9-1b-0 data. Tests: unit tests for palette, EMD, white balance
and zero-shot wrappers with fixtures; throughput report. Acceptance: the three models embed the priority-1 images; retrieval
sanity (another image of the same product ranks first among its category with recall >= 95 % at top-1 and >= 99 % at top-5 over
200 sampled products); images/s recorded; `MODELS.md` licence record; one model recommended with numbers; the cache can be purged.

**M9-1b3 Upload, private storage, purge, feature tables.** Migration (`room_object_crops`, features/embeddings tables for the chosen
dimension, `room_object_matches`, `match_labels`). Tests: API unit and e2e on `keyif_m9_e2e`-style isolated DB with a fake
private bucket: flag off -> 404, wrong owner -> 403/404, non-JPEG -> 400, size cap, purge empties the prefix, retention sweep,
OpenAPI/api-client regenerated. Acceptance: phone upload from a real scan; bucket listing equals rows; purge verified by listing.

**M9-1b4 Match engine (gates, scoring, endpoint).** TS module with `calibration.json` loader, offline evaluation harness over stored
crops and labels. Tests: golden vectors for each gate (A1-A4, boundary values +/-1 % around each tolerance), colour cases (white
sofa under warm light must pass the balance-invariant check, red against beige must fail), veto rules, abstain reason codes,
parity of the sigmoid/Platt evaluation with the Python export on 20 fixtures, `NOT_CALIBRATED` always abstains. Acceptance: the
curtain test expects `NO_CANDIDATES`; a synthetic sofa crop set against `kanepe` returns ranked candidates with every factor
filled; latency under 1.5 s per object.

**M9-1b5 Review and label UI.** Web page, label API, phone accepted-match card. Tests: component tests, a11y pass (keyboard labelling),
label API e2e, mobile card test. Acceptance: the owner labels 5 objects end to end in under 5 minutes.

**M9-1b6 Calibration run with the owner.** 40-50 objects in 2-3 rooms (target 100 if the owner agrees), fit, cross-validated
threshold, per-family precision and recall, abstain-rate table, RoomPlan facet agreement rates, room-level "Bu benim odam mi?" rating
from `M9-00-plan.md` line 454-456. Acceptance: report `docs/tasks/mobile/M9-1b-calibration.md` with the cross-validated precision and its
interval; `calibrated: true` only if the estimate is at least 95 %, otherwise the engine stays abstaining and the report names the
factor that fails.

**M9-1b7 Placement of accepted matches** (small, own spec later): accepted product placed through the existing catalogue flow with
non-uniform scale <= tolerance; credit line shown; the owner can swap or remove.

All parts: commit locally only, no push, no live DB, no network except the throttled catalogue image fetch (M9-1b2) after the owner's
go for the run.

## 7. Decisions the owner still has to make

1. **What counts as 95 %:** "aynı" or "benzer" counted as correct (plan default), or only "aynı" (much fewer placements). And one
   threshold for everything, or the plan's tiers (anchor 95, mid 90, small decor 80, `M9-00-plan.md` lines 449-452)? This spec uses 95 %
   for all.
2. **Phone disk:** temporary full-resolution keyframes (up to about 100 MB, deleted after extraction) are needed to cut crops with
   the final geometry. The owner approved crops, not temporary full frames. Alternative: crop live from detector boxes only (worse
   geometry, no RoomPlan objects) or keep a small in-memory ring (heavy on RAM).
3. **How hard to prove 95 %:** 40-50 labelled objects give an estimate only (59 error-free accepts would prove it). Accept an
   estimate for the first test, or plan a second labelling round (about 100 objects)?
4. **Labelling place:** web page at the Mac (recommended) or on the phone.
5. **Embedding model:** delegate the choice to the bake-off (SigLIP 2 / DINOv2 / OpenCLIP, section C3) with Apache-2.0 or MIT only.
6. **Facet vetoes:** keep RoomPlan attributes as soft features until measured >= 90 % agreement (this spec), or veto from day one.

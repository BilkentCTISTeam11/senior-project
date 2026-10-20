# M8-01b — On-device detector during RoomPlan (dev only, first field test)

Status: open (2026-10-20). Branch `feature/mobile-m8`, worktree `~/projects/keyif-mobile-m8`.

## Why now
- The owner lifted the Core ML hold on 2026-10-20 ("yarın 11.00'a kadar uygulamada çalışacak şekilde core ml ve
  m8-01b'yi başlatacağız").
- The team will scan a teacher's room on 2026-10-21 and wants to **see** what our own detector finds while RoomPlan
  runs.
- This is a **dev-build experiment**, not the product feature:
  - M8-09 (detection in product) still waits for gate G3 and a consent-text line (G4/M8-07).
  - Go/no-go per class is decided later with tape-measured test homes. Test homes are postponed.

**The model:**
- YOLOX-S, 61 classes, trained on 12 labelled showroom stores plus public photos (run
  `yolox-second-2026-10-all-pilot`).
- Converted on ai-server to Core ML (`ml/detector-train/tools/export_coreml.py` on the m7 branch).
- Parity with PyTorch was checked on the Mac (`check_coreml_parity.py`):
  - kept boxes (score ≥ 0.25) overlap at IoU p1 ≥ 0.96 on the Neural Engine and ≥ 0.98 on GPU/CPU;
  - score gap ≤ 0.05.
- Expect modest quality: the pilot reached about 0.24 mean AP50 on web photos, and a teacher's room is a new domain
  for a store-trained model. The test shows behaviour, not accuracy.

## Rules
- No npm dependencies.
- No physical-device build or install; the owner does it. Prebuild and the simulator-only pod build are allowed.
- Never start Metro on 8081 from this worktree.
- No dev-DB, API or storage writes.
- Use `/tmp/keyif-m8-01b-*` paths for scratch files.
- Do not commit; the orchestrator commits.

## Privacy and licence
- **No pixels leave the pipeline:**
  - never save, log, serialize or upload camera pixels, crops, pixel buffers, depth or the letterboxed model input;
  - the overlay draws rectangles and text only;
  - the raw-scan `detector` block holds numbers and class names only.
- Everything is `#if DEBUG`:
  - Release builds compile no detector code and no switch;
  - the JS option is sent only when `__DEV__`.
- **Model file:**
  - `RenodaDetector.mlmodelc` is a local, **gitignored** artefact in
    `apps/mobile/modules/capabilities/ios/Detector/`;
  - it is never committed. The weights derive from private store labels, and the attribution and licence review of
    the training data is open;
  - the build must succeed without the file. When it is missing, the detector reports `MODEL_MISSING` and stays off.
- Detection runs fully on-device. Nothing new is sent to the server, except that detected items can become **marks**
  (below), which travel exactly like manual marks when the user saves the room.

## Behaviour

### 1. Dev switch (JS)
- `src/app/rooms/capture.tsx` already has a dev-only probe card. Add a second dev-only card, "Nesne tanıma
  (deneysel)", with three radio choices:
  - `off` (default);
  - `ane`: compute units `.all`;
  - `gpu`: compute units `.cpuAndGPU`.
- `src/capture/capture.ts`: pass `detector` with the other native options only when `__DEV__` and not `off`. Mirror
  how `probe` is passed.
- Also pass the detector class→taxonomy table as JSON (section 6), built in TS so the TR/EN names come from the
  taxonomy.
- Add i18n strings (TR/EN) for the card and for the overlay status line.

### 2. Model loading (Swift)
- New file `RoomDetector.swift`, all `#if DEBUG`.
- Load `RenodaDetector.mlmodelc` from the capabilities module's resource bundle with
  `MLModelConfiguration.computeUnits` from the switch.
- Load on a background queue when capture starts, and do not block the RoomPlan start. Detection begins when the
  model is ready.
- Read `labels`, `input_size` and `letterbox` from `MLModel.modelDescription.metadata[.creatorDefinedKey]`.
  - Refuse to run (`MODEL_CONTRACT`) when the labels are missing, the input is not 640×640, or the outputs `boxes`
    `[1,A,4]` and `scores` `[1,A,C]` with `C == labels.count` are absent.
- Podspec (`KeyifCapabilities.podspec`): add the folder as a resource only when it exists (Ruby `File.exist?`), so
  clean checkouts and CI still build.

### 3. Frame consumer
- `RoomDetector` conforms to `RoomFrameConsumer` and registers on the existing `RoomFrameTap`. The tap already does
  2 Hz and thermal throttling (`.fair` slows down, `.serious` stops).
- **Inside `roomFrameTap(didSample:)` (tap queue), synchronously:**
  - build the model input from `sample.capturedImage` into the detector's own 640×640 `kCVPixelFormatType_32BGRA`
    buffer from a small `CVPixelBufferPool`;
  - **never retain** the sample or its pixel buffer past this call (the existing contract).
- **Inference** runs on a separate serial detector queue with its own busy gate. If the previous inference is still
  running, skip the frame and count it as `skippedBusy`.

**Geometry, as one transform:**
1. Build a single `CGAffineTransform` `T` from sensor pixel coordinates to model-input pixels.
2. `T` covers the rotation to upright and the aspect-preserving scale `s = 640 / max(uprightW, uprightH)`, with the
   image placed at the top-left so the padding falls bottom/right.
3. Rotation to upright follows the current interface orientation, read on the main thread and stored atomically:
   - `.portrait` → `.right`;
   - `.portraitUpsideDown` → `.left`;
   - `.landscapeRight` → `.up`;
   - `.landscapeLeft` → `.down`.

   `capturedImage` is always in the sensor's landscape orientation. Verify this mapping in a test with a synthetic,
   asymmetric buffer.
4. Render through Core Image with `T` over a constant background of exactly 114/255 in every channel. Disable colour
   management on the CIContext (`workingColorSpace`/`outputColorSpace` = `NSNull`) so the padding stays 114 ± 1.
5. Map detected boxes back through `T⁻¹` to sensor pixels. Placement and overlay both use sensor pixels.

**Decoding:**
- `boxes` are `cx, cy, w, h` in input pixels; `scores` are already objectness × class.
- Keep candidates with score ≥ 0.25.
- Per-class NMS at IoU 0.5; at most 20 detections per frame.
- Drop boxes that lie mostly in the padding: the centre must be inside the scaled image.

### 4. Live overlay
- Add a transparent, non-interactive `UIView` above `RoomCaptureView`.
- For each detection with score ≥ 0.5, draw a rectangle and a short label: TR/EN taxonomy name when mapped,
  otherwise the class name, plus the score as a percentage.
- Mapping: convert sensor pixels to normalized image coordinates, then apply
  `frame.displayTransform(for: orientation, viewportSize:)` (as in `placementRay`), then scale to the view.
- Results are delivered to the main thread with their frame timestamp. Drop out-of-order results; clear boxes older
  than 1 s.
- Add a small status line: `Tanıma: N kare · p95 X ms · K nesne`. If the model is missing or refused, show
  `MODEL_MISSING` or `MODEL_CONTRACT` instead.
- The overlay must not cover or intercept the existing buttons, the mark picker, or VoiceOver focus
  (`isAccessibilityElement = false`, `isUserInteractionEnabled = false`).

### 5. 3D placement and fusion
- **When to place:** for each detection with score ≥ 0.4 that has a taxonomy key (section 6), and only while
  tracking is `.normal`.
- **Ray and surface:** cast a ray with `placementImageRay(u:v:intrinsics:cameraTransform:)` from the sample's
  intrinsics and camera transform, through a point picked by the key's **default anchor**:
  - `CEILING`: the box's top-centre (the mount point of pendants and chandeliers);
  - `WALL`: the box centre;
  - `FLOOR`: the bottom-centre (the front-bottom edge; the true centre is deeper, a known limit);
  - `SURFACE` or no key: not placed (overlay and log only).
- Intersect the ray with `PlacementRoom(latestRoom.peek())`. Use only hits whose surface kind the key allows,
  nearest first. Do not call ARKit raycast off the main thread.
- **Size estimate:** width = box width (px) × hit distance / fx, height = box height × distance / fy. Log only.
- **Fusion:** keep live-coordinate clusters per key. Merge a new hit into a cluster with the same key within
  0.35 m (`CEILING`), 0.40 m (`WALL`) or 0.60 m (`FLOOR`). Each cluster stores:
  - observation count, max score;
  - median position (keep up to 30 recent points), median size;
  - surface kind and `surfaceId`.

### 6. Class → taxonomy key table (TS, `src/capture/detectorClasses.ts`)
**Mapped classes**, still subject to the RoomPlan rule below:

| Class | Key | Class | Key |
|---|---|---|---|
| refrigerator | appliances.refrigerator | oven | appliances.oven |
| hob | appliances.hob | range_hood | appliances.range_hood |
| dishwasher | appliances.dishwasher | microwave | appliances.microwave |
| washing_machine | appliances.washing_machine | dryer | appliances.dryer |
| air_conditioner | climate.air_conditioner | chandelier | lighting.chandelier |
| pendant_light | lighting.pendant | spotlight | lighting.spotlight |
| surface_spotlight | lighting.spotlight | track_light | lighting.track |
| led_panel | lighting.ceiling | floor_lamp | lighting.floor_lamp |
| table_lamp | lighting.table_lamp | painting_frame | decor.wall_art |
| mirror | decor.mirror | curtain | textiles.curtain |
| rug | textiles.rug | potted_plant | decor.plant |
| tv_unit | storage.tv_unit | television | electronics.television |
| radiator | climate.radiator | water_dispenser | utilities.water_dispenser |
| sofa | seating.sofa | armchair | seating.armchair |
| chair | seating.chair | stool | seating.stool |
| table | tables | bed | beds.bed |
| wardrobe | storage.wardrobe | shelf | storage.shelf |
| cabinet | storage.cabinet | toilet | bathroom.toilet |
| bathtub | bathroom.bathtub | shower | bathroom.shower_enclosure |
| combi_boiler | climate.combi_boiler | water_heater | climate.water_heater |
| ceiling_fan | climate.ceiling_fan | fan | climate.fan |
| heater | climate.heater | freezer | appliances.freezer |
| coat_rack | entrance.coat_rack | room_divider | decor.room_divider |
| small_appliance | appliances.small | | |

**Unmapped** (overlay and log only): `glass_door`, `kitchen_units`, `sink`, `decoration`, `tv_upper_module`,
`skirting_board`, `security_camera`, `cushion`, `trash_can`, `box`, `vacuum_cleaner`, `air_cooler`,
`robot_vacuum`, `smoke_detector`.

**RoomPlan duplicates:** these classes are never turned into marks, because RoomPlan already captures them. They
are still placed and fused for the log, so they can be compared with RoomPlan's own boxes:
- `sofa`, `armchair`, `chair`, `table`, `bed`, `wardrobe`, `shelf`, `cabinet`, `tv_unit`;
- `refrigerator`, `oven`, `dishwasher`, `washing_machine`, `dryer`;
- `toilet`, `bathtub`, `television`.

**Validation:**
- A unit test checks that every key exists in `CAPTURE_REGISTRY`.
- Every class must appear in the table exactly once, either mapped or unmapped.
- The table must cover the model's 61 labels. Swift ignores labels missing from the table (log only), so a future
  model with new classes still runs.

### 7. Detected items become marks
- **When:** at `finish()` (scanning → processing), after `stopFrameSampling()`, wait until the tap queue and the
  detector queue are idle. Then fuse.
- **Which clusters become marks:**
  - the key is not a RoomPlan duplicate;
  - at least 3 observations;
  - max score ≥ 0.5;
  - the surface kind is allowed by the key's anchors;
  - no manual mark with the same key lies within 0.5 m.
- **How:** append them to `marks` as `RoomMark` values (method `capturedRoom`, `arDeltaCm` nil) **before**
  `reseatMarks` runs. They are then reseated, coloured, serialized and normalized exactly like manual marks.
  - Add `origin: "detected"` to their mark JSON. Manual marks get no `origin` field, or `"manual"`; keep the current
    golden tests green.
  - Check that `normalizeCapture` and the raw-scan path keep or ignore the field without rejecting the mark.
- **Limit:** the existing total of 40 marks still applies. Manual marks come first; detected marks fill the
  remaining slots in descending score order.
- The review screen then lists them like other items; the user can hide or retype wrong ones (M8-06).

### 8. Raw-scan log (numbers only)
Add `result["detector"]` in `completeScan`, under `#if DEBUG`, next to `result["probe"]`. It holds:
- **`model`:** `run_id`, `epoch`, `class_order_sha256`, class count and compute units.
- **`settings`:** all thresholds above.
- **`stats`:**
  - frames seen, inferred, `skippedBusy`, `skippedTracking`;
  - latency p50/p95/max in ms for preprocessing and for inference;
  - thermal-state seconds;
  - model load ms.
- **`frames`:** at most 1,500 rows of `{t, n, ms}`.
- **`detections`:** at most 3,000 rows of:
  - `{t, cls, score, box: [x1, y1, x2, y2]}`, with the box normalized to the sensor image and 3 decimals;
  - `placed: {surface, position, distance}` when placed.
- **`clusters`:** every cluster with `{cls, key, n, maxScore, position, size, surface, mark: bool, reason}`.
  `reason` explains why a cluster did not become a mark.

Check the existing raw-scan size limit in `RoomScanStore`. Keep the block small enough to fit, and truncate rows
before refusing.

## Tests and verification
- **Swift unit tests** in `modules/capabilities/tests/`, following how `RoomColorTests.swift` is run (see the M8-08
  verification doc). Cover:
  - the transform `T` and its inverse for all four orientations, with known points;
  - letterbox padding values 114 ± 1, using a synthetic buffer in a simulator test, or a pure function if CI cannot
    render;
  - decode and NMS;
  - the padding-centre rule;
  - anchor ray-point choice;
  - fusion merge radii and the mark gate (observations, score, duplicates, manual proximity, the 40 limit);
  - `MODEL_CONTRACT` refusal;
  - the stats percentile.
- **Jest:**
  - the table's 61-class coverage and that every key exists in the registry;
  - the dev card renders only in `__DEV__`;
  - `capture.ts` passes `detector` only in dev and only when not `off`;
  - the normalizer keeps detected marks (`origin`) and the golden tests stay green.
- **Builds and checks:**
  - mobile `eslint`, `typecheck` and `jest`;
  - `expo prebuild --platform ios` and the simulator-only pod `xcodebuild`, both **without** the model file and
    **with** a copy of the pilot model at `Detector/RenodaDetector.mlmodelc`, taken from
    `/tmp/keyif-m8-01b-model/` once the orchestrator places it there;
  - a Release-configuration simulator build, if the existing scripts support it; confirm with `nm` or `strings`
    that no `RoomDetector` symbols are present.
- Write `docs/tasks/mobile/M8-01b-verification.md`.

## Owner's morning steps (written by the orchestrator after verification)
- Build the M8 dev client from this worktree onto the phone.
- Run the M8 API, worker, web and Metro.
- Pick "Nesne tanıma: ANE" on the capture screen and scan.
- Share the raw scan from Settings → Ham taramalar afterwards for analysis.

## Architect review (2026-10-20) — overrides the text above

Verdict: approve with required fixes.

**Scope cut, orchestrator decision.** §7 (detected items → marks) is **dropped tonight**:
- Do not touch marks, `reseatMarks`, `normalizeCapture`, types or golden tests.
- For each cluster, log `wouldMark: bool` and `reason`, computed with the §7 gate (key not a RoomPlan duplicate,
  at least 3 observations, max score ≥ 0.5, surface allowed, no manual mark of the same key within 0.5 m).
- The normal save path is unchanged.
- §7 returns later as M8-01c or M8-09, with `source: 'DETECTOR'` (already in scene-schema).

**Required fixes**
1. **The detector block must never fail a capture.**
   - Every number in `result["detector"]` must be finite. Drop any value that is not, and return null percentiles
     for empty lists.
   - If `JSONSerialization.isValidJSONObject(result)` fails, remove `result["detector"]` and validate again
     before failing (RoomCaptureHost.swift:379).
   - Keep the block under 1 MB with the row caps. `RoomScanStore` has no size limit of its own.
2. **Coordinate conventions.**
   - `T` is defined in top-left pixel space. Core Image is bottom-left, so render with `flipY ∘ T ∘ flipY`. The
     synthetic-buffer test must check a **rendered marker pixel**, not only the matrix maths.
   - Build `T` from `CVPixelBufferGetWidth/Height`. If those differ from `imageResolution`, scale u/v before
     `placementImageRay`.
   - Pick the anchor point (top-centre, centre or bottom-centre) in **upright model-input space**, then map it
     through `T⁻¹`. Use the box centre for flat ceiling and floor items: `lighting.ceiling`, `lighting.spotlight`,
     `lighting.track` and `textiles.rug`.
3. **Output decoding.**
   - Read the `MLMultiArray`s by `dataType` (Float16 or Float32) and by `strides`; they may be non-contiguous.
   - For each anchor, take the best class and keep it if its score is ≥ 0.25.
   - Metadata: `labels` is a compact JSON string and `input_size` is the string `"640x640"`. The input feature is
     named `image`.
4. **Model bundling.**
   - The pod is static, so use `s.resources` guarded by `File.exist?(File.join(__dir__, 'Detector',
     'RenodaDetector.mlmodelc'))`. Load with `Bundle.main.url(forResource: "RenodaDetector", withExtension:
     "mlmodelc")`.
   - Emit `Pod::UI.warn` when the model is included.
   - The podspec is evaluated only at `pod install`, so verification uses the generated
     `Pods-*-resources.sh`/xcfilelist to show that the model is included or omitted.
   - Add `apps/mobile/modules/capabilities/ios/Detector/` to `.gitignore` and verify with `git check-ignore`.
   - Morning steps: copy the model, then run prebuild/`pod install`. After the field test, delete the folder and
     run `pod install` again.
5. **Native plumbing.**
   - In CapabilitiesModule.swift, options are `[String: String]`. Under DEBUG, parse `detector` (`off`/`ane`/`gpu`)
     and `detectorClasses`, a JSON string of `[{cls, key|null, name, anchors, roomPlanDuplicate}]` where the
     default anchor is `anchors[0]`. Pass both to the DEBUG `RoomCaptureHost.init`.
   - Do not depend on `markKeys`.
   - Register the consumer in `init`, before the tap starts (RoomFrameTap.swift:68 precondition).
6. **Threading and lifecycle.**
   - Check the detector busy gate **before** preprocessing.
   - Clusters and stats are owned by the detector queue. `completeScan` reads a snapshot taken after
     `frameTap.whenIdle`, then after the detector queue is idle, or under a lock.
   - `tearDown` stops the detector, discards in-flight results and releases the `MLModel`.
   - Every main-queue hop checks `phase == .scanning`.
   - Remove the overlay in `finish()`.
   - When the detector is off: no instance, no registration, no overlay, and no change to any code path.
7. **Host tests must compile real code.**
   - Put the transform, decode, NMS, fusion, wouldMark gate and percentile code in `RoomDetectorMath.swift`
     (Foundation, simd and CoreGraphics only).
   - Compile the swiftc harness (the M8-19 pattern) with `-D DEBUG`, so the `#if DEBUG` code is actually tested.

**Adopted optional items**
- Create the `CIContext` once (`.cacheIntermediates: false`) and use an IOSurface-backed pool.
- Pin the overlay with `insertSubview(_:aboveSubview: captureView)` and use `captureView.bounds.size` as the
  viewport, as `mark(at:)` does.
- In Jest, assert `pickableCaptureKey(key)` for every mapped key.
- Owner field tip: do a warm-up scan first, because the first Neural Engine compile can take seconds. Scan the room
  once with the detector off, then again with it on.

# LV-PHOTO-AI — photos + RoomPlan frame data → "what is where": design study

Status: research, 2026-11-16, kot-plan window. Owner question (2026-11-16): can temporary scan photos, with the per-frame
data RoomPlan/ARKit gives, be put to an AI to say what is where, and so improve RoomPlan's output? Not a spec: no code is
written from this file. Legal gate first (`LV-BEKLEYENLER.md:23`). Prices and licences fetched 2026-11-16; anything marked
**[unverified]** was not confirmed against a primary source in this session. Not legal advice.

## 0. Answer in short

1. Yes, and the repo already holds most of the plumbing (frame tap, camera models, ray casts, occlusion, multi-view votes,
   live → processed fit). What is missing is only the kept image and, for structure, the kept depth map of a few frames.
2. Split the work: **depth and RoomPlan geometry measure; the vision model only names and chooses.** A model never
   supplies a coordinate or a size. It answers closed questions about hypotheses that geometry generated and drew on the
   photo. This is what makes a wrong answer catchable.
3. Three of the five failures need little or no AI: the parallel-wall alias (side-aware matching), the missing ceilings and
   the floor step (depth grid). The photo adds the *kind* (cabinet front, tray frame, platform vs furniture), sharper
   edges, and — at zero model cost — an evidence thumbnail next to each review question.
4. Recommended order: offline on the owner's scans with free local models and a human answering the same questions (the
   upper bound) → on-device, after "Bitti", proposals only in review → cloud VLM only if the measured gap justifies it,
   behind its own consent and budget. Cloud cost, if ever: about $0.01–0.03 per scan on Haiku 5.5, $0.25–1.3 on
   Sonnet/Opus 5.5 (§3.4).

## 1. What data exists per frame

### 1.1 During the scan (session frame)

| Data | Where | Notes |
|---|---|---|
| Camera pose, intrinsics, image size, tracking state, light estimate, timestamp | `FrameSample`, `RoomFrameTap.swift:9-44` | Polled from `currentFrame` at 2 Hz, 1 Hz at thermal fair, 0 at serious (`CaptureUtilities.swift:151-156`); never the delegate, never a retained `ARFrame` (`RoomFrameTap.swift:141-189`) |
| Camera image | `FrameSample.capturedImage` (`:16`), bi-planar YCbCr (`RoomCropRecorder.swift:109`) | 1920×1440 @ 60 in RoomPlan's own session (`LV-0-results.md:26`). Alive only inside the tap call; nothing stores it today (CON-12, `M9-00-plan.md:59`) |
| LiDAR depth + confidence | `RoomDepthMap.copy`, `RoomDepthCopy.swift:9-37`; taken only when `captureDepth` is on (`RoomFrameTap.swift:37-42`) | 256×192 Float32 metres + UInt8 confidence; present in ≥ 99.7 % of sampled frames with no configuration change (`LV-0-results.md:27`, `frameSemantics = 24`); copy p95 ≤ 0.13 ms, fold 2.5–2.9 ms (`:113`). Apple forum threads report no `sceneDepth` in RoomPlan's session for other setups: re-check per iOS version |
| Live room model | `LiveRoomMailbox`, `SurfacePlacement.swift:219-220`; delegate `RoomCaptureHost.swift:593` | Walls, openings, objects as RoomPlan sees them *now*; same frame as poses and depth by construction (`LV-1-calibration-capture.md` §1) |
| Detector boxes | `RoomDetector.swift:48`, YOLOX-s 640×640, 65 classes, `cpuAndGPU` | mAP50 0.451 (`M9-1g-detector-model-swap.md:12-15`), precision about 0.36 in the first phone run (`M9-00-plan.md:344`) |
| Height grid (DEBUG) | `LevelGridMath.swift:1-27,127-135,233-260` | 5 cm cells, up/down/slope classes, 24-height reservoirs, wall-point store with angular speed (`:138`); absent from Release |

### 1.2 After "Bitti" (processed frame)

- `CapturedRoom`: walls, doors (`isOpen`), windows, openings, objects, floors — each with `transform`, `dimensions`,
  `confidence`, `completedEdges`, `polygonCorners`, `curve`, `parentIdentifier`, `story`; plus `sections` (label, centre)
  (`RoomCaptureSerializer.swift:6-51`). No ceiling surfaces, no texture coordinates (`M9-00-plan.md:75-76`,
  `LV-0-results.md:68`).
- Live → processed: `matchRoomWalls` / `fitRoomWalls` (`CaptureUtilities.swift:221,266`), one rigid fit (yaw, X/Z, Y).
- Raw scan on the phone: last 10 per owner, 14 days, file protection complete, no backup (`RoomScanStore.swift:12,66,84-99`).

### 1.3 What M9 already keeps (OBJECT_PHOTOS consent, test accounts)

- MATCH crops: 448 px, 8 azimuth bins per object, sharpness and visibility gates (`RoomCropSelection.swift:19-33`).
- GEN views: up to 4 quadrant views + 2 spares per object at ≤ 1536 px, ≤ 1 MB, with `cameraToWorld`, upright intrinsics,
  `boxToWorld`, `boxSize`, `objectRectInCrop`, light estimate, sharpness, visibility, azimuth, `fitApplied`
  (`RoomCropGen.swift:8-33,64-148`); the fit is applied to both poses at commit (`RoomCropRecorder.swift:403-415`).
- Budget rules learnt the hard way: one encode at a time, one per 1.5 s (3 s at fair), 60 MB per scan
  (`RoomCropGen.swift:22-31`); the tap-queue share is budgeted at p95 ≤ 8 ms (`RoomCropRecorder.swift:30`).
- Reusable geometry: `placementImageRay` (`SurfacePlacement.swift:89`), `placementWallHit` (`:41`), `roomColorProject`
  and `roomColorOccluded` (`RoomColorMath.swift:83,160`), `roomDepthBackProject` and `roomDepthTriangulate`
  (`RoomDepthShadowMath.swift:202,414`), `roomVoteProjectedRect` and the vote board (`RoomObjectVoteMath.swift:104-148`).

### 1.4 Must be measured (nothing below is known)

- Cost of one full-frame keyframe (1024 and 1536 px) on the GEN encoder next to GEN itself, and its thermal effect.
- Whether 2 Hz / 1 Hz leaves enough sharp, frontal views of every wall, opening and ceiling zone (coverage per surface).
- Depth-to-image pixel agreement at edges (same `ARFrame`, so time-aligned; intrinsics scale 256/1920).
- Encode timings of real scans (`genEncodeCost`, `genCropCost` exist, `RoomCropRecorder.swift:61-62`; values not read here).

## 2. Technique: photo + pose → 3D grounding

### 2.1 One keyframe record

JPEG (downscaled, upright) + intrinsics of that JPEG + `cameraToWorld` (session frame) + depth 256×192 with confidence +
timestamp, tracking state, angular speed, sharpness, thermal state. This is `RoomGenView` without the object box plus the
depth copy: extend that record, do not add a second pipeline.

### 2.2 Lifting an image-space answer

| Answer | Lift | Existing code |
|---|---|---|
| Point / pixel | Ray through the pixel; hit = LiDAR depth at that pixel (confidence high, range < 5 m), else RoomPlan plane | `placementImageRay`, `roomDepthBackProject`, `placementWallHit` |
| Box | Rays through the box edges onto the host surface; depth percentiles inside the box give distance and extent | `roomDepthStat`, `roomDepthBottomY/TopY` |
| Mask | Mask pixels → depth points → plane or oriented-box fit | new, small; the grid's normal classes help |
| Label on a hypothesis | No lift: the hypothesis already has 3D geometry; the label attaches to it | vote board |

The **residual between the two lifts** (depth hit vs RoomPlan plane) is itself the main signal: 31 cm in front of a wall
is a cabinet face before any model is asked.

### 2.3 Voting and consistency (how a wrong answer is caught)

1. Every hypothesis is projected into all keyframes that see it unoccluded (`roomColorOccluded`); only views with frontal
   incidence, enough pixels and good sharpness vote (the MATCH/GEN gates).
2. Accept only with ≥ 3 agreeing views spread over ≥ 20° of azimuth and no strong dissent (`roomDepthSpreadDeg` pattern).
3. Reprojection: geometry lifted from view A must overlap what view B shows (IoU for boxes and masks, cm for lines).
4. Geometry gate: an AI label is used only when a measured quantity supports it (table below). No support → dropped.
5. Every question has "belli değil / görünmüyor" as an answer; a model that never picks it on blank controls is rejected.
6. Nothing is applied without a tap in review (LV-3 §5 rule; AI rule "never auto-change existing items").

### 2.4 Asking: closed questions on drawn hypotheses

VLM coordinates are approximate (Claude vision docs: "coordinate and localization outputs are approximate"; VSI-Bench shows
a large model-to-human gap on indoor spatial tasks). So the app draws numbered outlines of its own hypotheses on the photo
and asks for a choice among fixed options, with structured output. Open "describe the room" prompts are not used.

### 2.5 Per failure

| Failure (evidence) | Geometry first (no AI) | Question on the photo | Views | Change to the model | Catch |
|---|---|---|---|---|---|
| Two openings merged into one 2.73 m "open door" (stair opening + neighbour) | Depth profile across the opening at 3 heights: a strip at wall depth ≥ 8 cm wide = a wall stub; per column "sees through" share | "1 numaralı bölge tek açıklık mı, aralarında duvar olan iki açıklık mı?" + per part: kapı (kanatlı) / kapısız geçit / pencere / merdiven boşluğu / dolap yüzü / ayna-cam | 2–3 frontal (≤ 30° off normal), opening fills 40–80 % of the frame, whole opening in view; one from the other room if home capture has it | Review proposal "İki açıklığa ayır" with widths from the depth profile; type change. Feeds `OpeningCorrections` / P3-2f review; never auto | Split must sit on a depth stub in ≥ 2 views; widths sum to the original ± 5 cm; door wider than 150 cm into no captured space → built-in rule (`M9-00-plan.md` §11) |
| Wall cluster 31 cm in front of the wall (cabinet face) | Already measured: per-wall peak and MAD (`LV-2-floor-extractor.md:372`); today the cause is "not decidable" | Highlight the cluster's pixels: "duvar / dolap yüzü / kapı / perde / ayna-cam / başka" | 3 views of that wall band, different azimuths | (a) alignment: the wall is an outlier *with a cause*; (b) proposal "Gömme dolap, derinlik 31 cm", wall stays behind it | Needs offset 15–80 cm, planar MAD < 2 cm and the same label in ≥ 3 views |
| Wall matched to a parallel wall 1.3 m away | Side-aware, nearest-compatible matching (`LV-2-floor-extractor.md:432`) | none | — | — | AI not needed; listed so it is not "solved" with a model |
| No ceilings (levels 269 / 259 / 238 cm measured) | Grid regions and plane fits (LV-5a/5b/5d) give heights and rough outlines | Region outline drawn on ceiling views: "çerçeve (tepsi) / asma tavan kutusu / kiriş / eğimli geçiş / mimari değil (lamba, klima, perde kutusu)" | Camera pitched up > 20°, covering the region's cells; 2–3 views | Names the kind and raises or lowers confidence of the LV-5 proposal; long straight image edges, back-projected to the measured heights, straighten the outline | Heights only from the grid; outline must agree with the grid boundary within 10 cm; kind must fit the shape (a frame touches ≥ 3 walls) |
| Floor step only as a rough `stairs` box (grid: 30 cm within 1 cm) | LV-2 regions; the edge is blurred into a 25 cm band (`:403`) | Region outline: "üzerinde yürünen zemin / mobilya / halı / yatak" | 2–3 views looking down at the edge | Veto of furniture-height regions; the nosing line in the image (millimetres per pixel vs 1.5–2 cm per depth pixel at 3 m, to be measured) fixes the edge ends | Elevation only from the grid; line must lie inside the grid's edge band |
| Objects: detector label and box not precise | Detector box → promptable segmenter mask → depth points → oriented box; replaces the class-default depths of `detectorBoxSpecs` (`RoomCropGen.swift:313-324`) | Crop + the detector's top-k (`DetectorAlternative`): "hangisi?" — the automated "Bu ne?" | Existing MATCH/GEN views | Label re-rank; measured box; feeds matcher size gate | Box reprojects into ≥ 2 other views with IoU ≥ 0.5; size inside the class range; else the detector result stays |

## 3. Model options

Assumed scan for costs: 150–250 s, 40–60 keyframes kept, 15–25 uncertain items.

### 3.1 On the phone (no data leaves; no per-use cost)

| Option | Licence | Fit | Expectation, limits |
|---|---|---|---|
| Apple Vision requests (person segmentation, face / human / text detection, foreground instance masks, rectangles, contours) | Built-in | Privacy masking before any write (already planned, `M9-00-plan.md:174`); class-agnostic object masks; straight edges | Good at people and text; no room classes (wall / cabinet / ceiling). API availability on the target iOS to confirm **[unverified]** |
| Existing YOLOX-s, 65 classes | Own model (training data under decision 17) | Keeps proposing boxes | mAP50 0.451; the weak link is the label and the box depth, both addressed in §2.5 |
| Embedding zero-shot on crops (SigLIP 2 / DINOv2, Apache-2.0, already the M9 PHOTO plan) | Apache-2.0 | Closed-set label re-rank, cabinet-vs-wall on a crop | One model shared with matching; 8-bit weights or download needed (`M9-00-plan.md` M9-A) |
| Promptable segmenter: EdgeTAM (SAM 2 family) | Apache-2.0 (model card); SAM 2 code and checkpoints Apache-2.0 | Box → mask after "Bitti" | Model card: 16 FPS on iPhone 15 Pro Max; Core ML export and memory to measure |
| SAM 3 | Meta "SAM License" (custom) | — | Needs a licence read before any use in the app; the owner's named fal endpoint is a different, hosted use |
| Open-vocabulary detectors | Grounding DINO Apache-2.0; OWLv2 Apache-2.0 **[unverified]**; Florence-2 MIT; YOLO-World GPL-3.0 and Ultralytics AGPL: **excluded** | Too heavy during a scan; possible after "Bitti" or on a server | Add little over YOLOX + closed questions for our fixed taxonomy |
| Semantic segmentation (wall / floor / ceiling / door / window / cabinet / curtain / stairs) | Code often permissive; weights trained on ADE20K-type data carry dataset terms **[unverified, needs review]** | The most direct "what is this surface" signal | Use in the offline measurement only until the licence is cleared |
| Monocular depth / normals | Depth Anything V2 Small Apache-2.0 (Base/Large/Giant CC-BY-NC: excluded); Depth Pro: Apple research licence, excluded; Metric3D v2, DSINE **[unverified]** | Only beyond LiDAR range, on glass or mirrors | Low priority: we have real depth |
| On-device VLM: Apple Foundation Models with image input | Built-in | Closed questions with no transfer and no cost | Reported for iOS 27 as beta by third-party sources; device coverage unclear **[unverified]**. Measure before relying on it |

### 3.2 Self-hosted GPU

- `ai-server` never processes user data (decision 17, `M9-00-plan.md:48,64`); the owner's training PC is restricted. Not
  assumed here. A production GPU is an owner decision taken "only once there is revenue" (`M9-00-plan.md` §9.1).
- If ever: Grounding DINO + SAM 2 + a segmenter on a per-job 24 GB GPU, order of $0.01–0.05 per scan (assumed $0.5–1.5/h,
  30–90 s per scan including load) **[unverified; cold starts dominate]**. Privacy equals cloud: frames leave the phone.

### 3.3 Cloud VLMs

- Claude (official pricing page, 2026-11-16): Haiku 5.5 $0.10 / $0.50 per MTok (prompts ≤ 100k tokens; 5× above),
  Sonnet 5.5 $2 / $10, Opus 5.5 $4 / $20; Batch API −50 %. Image cost = ⌈w/28⌉ × ⌈h/28⌉ tokens (1024×768 → 1,036;
  1536×1152 → 2,310; cap 4,784 per image). The AI assistant already uses Haiku 5.5 with a usage table and allowance
  (`docs/tasks/ai/AI-00-plan.md:147,206`), and its image rule is "sent for the request, never stored, explicit consent" (`:225`).
- Others (Gemini Flash family: roughly $0.30–0.75 per MTok input per third-party aggregators **[unverified]**; native box
  output per its documentation **[unverified]**). Not named by the owner: not used without his OK.
- Accuracy expectation, honest: strong at naming (cabinet front vs wall, door vs passage, tray frame vs lamp); weak at
  metric and relational judgements. That is why §2.4 asks only closed naming questions. Real accuracy on our questions
  is unknown until §4.1 measures it.

### 3.4 Cloud cost per scan (estimates; output includes thinking tokens, to be measured with real `usage`)

| Scenario | Input | Output | Haiku 5.5 | Sonnet 5.5 | Opus 5.5 |
|---|---|---|---|---|---|
| Targeted: 20 questions × 3 views at 1024×768 + 600 text tokens each | ≈ 74k | ≈ 10k | ≈ $0.012 | ≈ $0.25 | ≈ $0.50 |
| Sweep: 60 keyframes at 1536×1152 + 30k text | ≈ 169k | ≈ 30k | ≈ $0.03 | ≈ $0.64 | ≈ $1.27 |

Per 1,000 scans: Haiku $12–32, Sonnet $250–640, Opus $500–1,270. Latency: seconds per question online; Batch is
asynchronous (hours), usable only if answers may arrive after the review.

### 3.5 Privacy and consent fit

| Path | Data leaving the phone | Consent today | Needed |
|---|---|---|---|
| Keep temporary frames, process on the phone | none | none: `consentBody` says "görüntünün kendisi saklanmaz ve gönderilmez" (`tr.json:2330`) | New text + CON-12 change (§4.4) |
| Object crops | crops with poses | OBJECT_PHOTOS (T3), test accounts | unchanged |
| Cloud VLM or own GPU | frames or crops, cross-border | none (T3b covers only fal.ai, 4 object photos) | Separate explicit consent; provider retention terms written into the text (lawyer) |
| Model training | — | none exists | TRAINING (T8) only; never implied by the above |

## 4. Recommended architecture

### 4.1 Phase A — offline, the owner's own scans (measure value before building)

- Input: DEBUG keyframe dumps of the owner's rooms (§6) on the owner's Mac; scripts next to `apps/mobile/scripts/lv1/replay.py`.
- Four arms per failure class: (0) today; (1) geometry only (depth profile, side-aware matching, mask → box);
  (2) + free local models; (3) + **a person answering the same closed questions** (upper bound of any VLM, costs nothing).
  A paid VLM arm is added only with the owner's OK.
- Ground truth: tape — salon step 30 cm, ceiling step 11 cm (`LV-5c-validation.md:46,54`), ceiling levels 269 / 259 /
  238 cm (`LV-BEKLEYENLER.md:21`), stair risers per the LV-6 §9 protocol; owner lists per wall: real openings (count,
  type, width), cabinet fronts; object labels from the 65-class review; tape of 10 objects.
- Measures: opening count and type per wall, split position error (cm); wall-outlier cause accuracy; ceiling kind
  accuracy and outline error; floor-region veto precision/recall including the false-step case (flat room, door sill,
  sofa → zero regions); object top-1 and box size error before/after; agreement between two scans of one room;
  share of "belli değil"; per-scan tokens, on-device ms and thermal state.
- Gate per failure class: go on only if the arm fixes a clear share of today's errors and adds almost no new wrong
  proposals; and note where arm 1 already equals arm 3 (then no model is needed).

### 4.2 Phase B — first product slice (on the phone, proposals only)

1. During the scan: one more lane in `RoomCropRecorder` for coverage keyframes, **sharing** the GEN gate and encoder
   (never a new queue). Selection: per wall, opening and ceiling zone the best view by incidence, coverage and sharpness
   (the quadrant and bin logic of GEN/MATCH, keyed by surface instead of object). No inference during the scan.
2. After "Bitti" (RoomPlan stopped): geometry checks → uncertain items only → on-device models → proposals.
3. Review screen: each proposal shows its evidence thumbnail with the outline drawn ("Burada iki ayrı açıklık görünüyor.
   Ayır?" / "Bu yüzey dolap gibi görünüyor. Gömme dolap olarak işaretle?" / "Tavanda çerçeve bulundu (259 cm). Ekle?").
   The thumbnail alone lets the person decide faster, with no model at all.
4. Saved data: only what the person confirms, as geometry and keys, with `origin` and an `analysis` string naming model
   and prompt version (LV-3s). Frames are deleted (§4.4).

### 4.3 Phase C — optional cloud assistance

Off by default; separate consent; per-scan and per-user caps on the existing AI usage table; only items still uncertain
after Phase B; masked crops rather than full frames where the question allows; answers only label or reorder proposals.

### 4.4 Retention proposal for "geçici"

| Item | Proposal |
|---|---|
| Which frames | ≤ 48 coverage keyframes per room, chosen as in §4.2; cut down to the crops of uncertain items right after processing |
| Size | 1024 px long side (1536 for the measurement phase), JPEG q 0.8, ≤ 1 MB each; depth 256×192 beside it; whole set inside the existing 60 MB per-scan cap |
| Masking | Vision person / face / text regions blurred before the write, or the frame dropped when a person fills it; mirrors and screens flagged |
| Where | App support, file protection complete, excluded from backup (as `RoomCropStore.swift:63-66,91`); never in "Ham taramayı paylaş" |
| How long | Deleted when the review is saved or abandoned; hard limit 24 h; deleted at once on consent withdrawal or scan deletion; swept at app start like `sweepTmp` |
| Upload | Never, unless the Phase C consent is on, and then only the crops of that request, deleted after the answer |
| Training | Never without TRAINING consent (none exists) |

Legal items this triggers (before any code): rewrite CON-12 and its M9 carve-out list; new capture consent text and
version (the sentence quoted in §3.5 becomes false); privacy policy; update of the lawyer pack T1–T8 / L1–L13; the
relation to OBJECT_PHOTOS (full frames are more sensitive than object crops: whole room, people, documents, the home's
layout with camera path); a separate text for any transfer abroad; a purge test like `M9-3W-purge-runbook.md`.

## 5. Risks and owner decisions

### 5.1 Risks

- **Hallucination.** A VLM answers confidently when nothing is visible. Controls: §2.3–2.4; blank controls in Phase A.
- **Spatial weakness.** Never take a number from a VLM; all metric values come from depth or RoomPlan.
- **Pose and frame drift.** ARKit gives no corrected past poses (`LV-00-plan.md:57`); the live → processed fit had RMS
  39–78 cm (`LV-0-results.md:34`) and was about 36 cm off on L1 (`LV-2-floor-extractor.md:398`); RoomPlan re-splits walls
  (10 live, 14–29 processed, `LV-00-plan.md:68`). So: lift and vote in the **session frame** against live walls and depth,
  and carry only the finished answer to the processed room, through the LV-2 alignment gate. With `alignment.applied =
  none`, only non-positional answers (type, kind, label) are offered.
- **Thermals and CPU.** RoomPlan aborted under a 3-deep encode queue (`RoomCropGen.swift:22`); plain scans reach `fair`
  after 100–140 s (`LV-00-plan.md:64`) and the tap then halves, so late areas get fewer views. All inference waits for "Bitti".
- **Privacy.** People, children, faces, screens, documents, family photos, neighbours through windows, mirrors. Frames
  plus poses reveal the home's layout (T3 already says so). Masking relies on detection that is not perfect.
- **Cost.** Sweeps on Sonnet/Opus scale badly; uncertain-item-only requests and caps are mandatory.
- **Licences.** CC-BY-NC weights, GPL/AGPL code, custom model licences and dataset terms (§3.1) must not reach the app.
- **Blur, mirrors, glass, dark rooms.** Angular speed and sharpness gates; depth is wrong on mirrors and glass.
- **Scope creep.** A model that "fixes" what side-aware matching or the grid already fixes adds risk for nothing.

### 5.2 Decisions for the owner

| # | Decision | Options | Recommendation |
|---|---|---|---|
| D1 | How long temporary frames live | (a) until the review is saved, hard 24 h; (b) with the raw scan, 14 days; (c) memory only, nothing on disk | (a). (c) cannot survive the app being backgrounded during review; (b) is hard to call "geçici" |
| D2 | Which frames | (a) coverage keyframes of the whole room, cut to crops after processing; (b) only crops around items RoomPlan shows during the scan; (c) every tap frame | (a): merged openings and ceilings are known only after processing, so (b) misses them |
| D3 | Consent shape for on-device temporary frames | (a) inside the capture consent, for all; (b) its own scope shown to everyone at the first scan, declining keeps today's scan; (c) reuse OBJECT_PHOTOS | (b), unless the lawyer accepts (a). (c) mixes two purposes |
| D4 | Cloud model | (a) none; (b) Haiku 5.5, opt-in, ≈ $0.01–0.03 per scan; (c) Sonnet/Opus for hard items, ≈ $0.25–1.3 | (a) for now; decide (b) from Phase A numbers |
| D5 | Paid arm in the Phase A measurement | (a) none (human upper bound only); (b) Haiku only, < $1 for 20 scans; (c) Haiku + Sonnet + Opus comparison, ≈ $15–40 for 20 scans | (a) this week; (b) or (c) only on his word |
| D6 | Where Phase A runs | (a) the owner's Mac; (b) `ai-server` with his own scans (needs an exception to decision 17) | (a) |

## 6. First experiment (this week; no paid service, no new consent)

Two parts; the first needs no phone build.

1. **Objects, today's pipeline.** GEN/MATCH crops with manifests of one of the owner's rooms, under his existing test
   account and OBJECT_PHOTOS (to check first: `M9-audit-2026-11-15.md` found no crops on any machine; if so, one scan
   with the detector on makes them, with the current build). On his Mac: a local Apache-2.0 segmenter with `objectRectInCrop` as the box prompt on each quadrant view → shrink `boxSize` until
   its projection (`cameraToWorld`, intrinsics, `boxToWorld`) fits the masks in all views → compare width, depth and
   height with tape for 10 items; and a local embedding zero-shot over the 65 class names against the review labels.
   Result: does mask + multi-view beat the class-default depth and the detector label, and by how much.
2. **Structure, one DEBUG build** (the build LV-2 §14.6 needs anyway). A new probe setup `keyframes` in `ProbeConsumer`
   (DEBUG only, release guard as LV-1): ≤ 48 keyframes at 1024 px with pose, intrinsics and the 256×192 depth +
   confidence, chosen by coverage, stored with the raw scan on the owner's phone and exported by him to `~/Downloads`
   (never the repo). This is a CON-12 exception for the owner's own scans, like decision 3 (`LV-00-plan.md:159`); it
   needs his word but no user consent. Two scans each of the salon (L1/L2 path) and the stair hall.
3. **On the Mac:** (i) the depth profile across the 2.73 m opening: is the stub there; (ii) overlays of the three §2.5
   hypotheses (opening split, 31 cm cluster, ceiling regions) as numbered outlines on the best 3 views; (iii) the owner
   or a teammate answers the closed questions from the overlays alone (arm 3); (iv) free local models answer the same.
   Optional, only if the owner says so: a Claude Code session reads the same overlays (no new paid endpoint, but his
   home photos then go to Anthropic, as with the home videos he allowed on 2026-10-30).
4. **Report:** a table per failure — today / geometry only / local models / human — against the truth of §4.1, plus
   keyframe count, bytes, encode ms and thermal timeline. It answers D2 and D4 with numbers.

## 7. Sources

- Claude vision (token formula, limits, limitations): https://platform.claude.com/docs/en/build-with-claude/vision
- Claude pricing (model prices, Batch −50 %): https://platform.claude.com/docs/en/about-claude/pricing
- RoomPlan `CapturedRoomData` / `CapturedRoom`: https://developer.apple.com/documentation/roomplan/capturedroomdata ,
  https://developer.apple.com/documentation/roomplan/capturedroom ; `ARDepthData`:
  https://developer.apple.com/documentation/arkit/ardepthdata ; custom `ARSession`: https://developer.apple.com/wwdc23/10192
- Forum reports on depth in RoomPlan's session: https://developer.apple.com/forums/thread/808834 ,
  https://developer.apple.com/forums/thread/710134
- SAM 2 (Apache-2.0): https://github.com/facebookresearch/sam2 ; EdgeTAM: https://huggingface.co/facebook/EdgeTAM ,
  https://arxiv.org/abs/2501.07256
- Grounding DINO, Florence-2, YOLO-World, SAM 3 licences (third-party summaries, re-check the repositories):
  https://playground.roboflow.com/models/task/open-vocabulary-object-detection ,
  https://playground.roboflow.com/models/compare/grounding-dino-vs-sam-3
- Depth Anything V2 licence split: https://github.com/DepthAnything/Depth-Anything-V2 ; Depth Pro:
  https://github.com/apple/ml-depth-pro
- 2D → 3D lifting with posed RGB-D and multi-view merging: ConceptGraphs https://arxiv.org/abs/2309.16650 ; overview
  https://arxiv.org/html/2412.01539v1
- VLM spatial reasoning on indoor scenes (VSI-Bench): https://arxiv.org/abs/2412.14171
- Foundation Models image input on iOS 27 (third-party, beta): https://blakecrosley.com/blog/foundation-models-image-input-ios-27
- Gemini pricing (third-party aggregators, conflicting): https://benchlm.ai/google/api-pricing

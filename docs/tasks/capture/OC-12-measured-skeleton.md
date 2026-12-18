# OC-12 — The measured-skeleton route: a product model fitted to measurements

Owner decision: plan rule 39 (2026-11-26). Branch `feature/object-capture`. Research and the option table were given to the
owner in the session of 2026-11-26 (sources there): photogrammetry and splatting give only the seen surface and carry
AGPL/GPL/research-only parts in their default builds; image-to-3D models are not faithful to a specific product (Home3D
furniture F1@0.01 about 0.6 after scale normalisation); LiDAR gives metric scale (about ±1 cm) but is sparse on thin parts.

## 1. Idea

A scan and the photos are **measurements**, not the model. Claude picks a **category template** (its parts and how they
join); fixed code **fits** the template's numbers to the measurements; the surfaces come from our **material list**; an
unseen side is closed by the template itself and labelled. The judge, the gate, admin review and the refinement layer's
tube measurement stay.

## 2. Stages (one commit each, tests with each)

| Stage | Content | Proof without the owner |
| --- | --- | --- |
| S0 | Plan rule 39, this spec | — |
| S1 | `packages/photo-model/src/fit/`: templates (cantilever chair, four-leg chair, box cabinet), the fitter (declared size + metric point cloud + per-view silhouettes later), the material choice per part, the "not shot" label, a fit report | Synthetic products: a known template sampled to points with noise and with only a 90° arc visible; the fit recovers the size and the tube radius |
| S2 | The cost model with the price as a variable (`fit/cost.ts`) | Unit tests; numbers from measured calls (OC-08, OC-10a, the 2026-11-26 run) |
| S3 | Fitted parts → GLB (the scene-engine mesh layer), the six renders, the judge on it | A synthetic chair GLB passes `validateGlb` and the existing review renders |
| S4 | Test-stack ARKit capture screen: frames, depth maps, camera poses (behind a flag) | Unit tests of the JS side; the Swift side compiles |
| S5 | Server: depth + poses → metric point cloud → S1 fit; Claude chooses the template and the material per part | The owner's stored 2026-11-26 scan as a recorded input (no new shot) |
| S6 | Experiments D2–D6 within 8 to 12 USD | Numbers per experiment |
| Last | The owner's hand tests, in one list: tape measurements (D1), a scan with the new screen, other people trying it (D7) | — |

## 3. S1 contract

- **Coordinates:** glTF, metres, y up, the product on y = 0, centred in x and z. The front faces +z.
- **Templates:** `cantilever_chair` (two sled runners joined by a front bend, two uprights, a seat slab, a back slab),
  `four_leg_chair` (four legs, seat, back), `box_cabinet` (a box body, optional plinth, optional doors). Every part is a
  primitive the fitter can measure distance to exactly: an axis-aligned box, or a round tube along a polyline.
- **Parameters:** each template has a small set of numbers (overall width, depth, height, seat height, tube radius, slab
  thickness and so on) with bounds. The template computes its parts from them.
- **Fit:** minimise a robust point-to-part distance (Huber, δ = 1 cm) over the points, plus a penalty pulling the model's
  bounds to the declared size (weight set so a 1 % size miss costs about as much as a 1 cm point residual). Deterministic
  coordinate search with shrinking steps, no randomness, a bounded number of evaluations.
- **Unseen side:** points cover only what was seen. The template fills the rest; the report lists which template faces
  had fewer than a set share of points near them (`unseen`), and those carry the label.
- **Report:** fitted parameters; the fitted size against the declared one per axis; residual RMS on the points; unseen
  faces; the material per part with its source; evaluations used.
- **Materials:** one list entry per part from our material list (`@keyif/scene-engine` `MATERIAL_LOOKS` presets), chosen
  by a hint per part (Claude's in S5; given in the tests). Never a texture taken from a model.

## 4. Acceptance of S1 (synthetic)

- Full view, noise ±3 mm: size within 1 cm per axis, tube radius within 2 mm, residual RMS under 4 mm.
- Only a 90° front-left arc seen (back and right side unseen): the same size limits, helped by the declared size; the
  back and right faces are reported unseen.
- No points, declared size only: the template at the declared size, every face unseen.
- A wrong declared size (20 % too deep) with full points: the fit follows the points, and the report flags the declared
  size as disagreeing (more than 3 %).

## 5. Out of scope now

Silhouette fitting from photos (S5), Android depth, soft shapes (sofas), the GLB and the vendor UI (S3, later), any
change on the live server.

## 6. As built: S1 (2026-11-26)

`packages/photo-model/src/fit/` (templates, primitives, fitter, materials; not yet exported from the package index, S3 will). The spec's four
acceptance cases pass for all three templates (synthetic, ±3 mm noise): with the declared size equal to the truth, size
error 0 mm, radius error ≤ 0.13 mm, RMS 1.7 mm, 58-116 evaluations, ≤ 140 ms; the declared depth 20 % too large is followed
back to the points within 0.83 mm and flagged; no points gives the template at the declared size, every face unseen.

**Open (S1b), found by a harder added case (e)**: every axis declared 2 % too large, only the front-left arc seen. Size
errors width 8.8-15.4, depth 7.7-11.2, height 16.4-17.2 mm (target 1 cm not met; the test guards at 2 cm); the four-leg
chair's leg radius misses by 2.6 mm; the cantilever chair reports no unseen face there. Cause: the size weight (1 % ≈ 1 cm)
holds the fit at the declared size below the 3 % flag, even on an axis whose two ends are seen. Fix next: follow the points
on an axis whose two ends are both covered, and measure the unseen report against the fitted parts' own faces.

## 7. As built: S1b (2026-11-26)

The rule for an axis's size (`fit.ts`, pass 2):
- An axis follows the points when the points' own extent agrees with the declared size within 3 %. A seen edge refines a
  slightly wrong listing: a front face shows the whole width, a side the whole depth, and the height's extent is the
  points' top because the floor is y = 0.
- An axis that disagrees by more than 3 % follows the points only when both of its end faces are seen on a model built
  at the points' extent.
- Otherwise the axis keeps the declared size and reports `source: 'declared'` with its `unseenEnds`.
- Every unmeasured end is added to `unseen`, so its face carries the "not shot" label. The old "must halve the residual"
  gain test is gone.

Measured results (synthetic, ±3 mm):

| Case | Size error | Radius error | Unseen faces |
| --- | --- | --- | --- |
| (e) every axis +2 %, front-left arc only | ≤ 1.76 mm, all three templates (was 7.7–17.2 mm) | ≤ 0.56 mm (was 2.6 mm) | `right` always listed |
| (f) back 30 % never seen | depth stays declared, `unseenEnds: ['back']` | — | `back` |
| (a)–(d) | ≤ 0.77 mm; the +20 % declared depth is followed within 0.72 mm | — | — |

## 8. As built: S3 (2026-11-26)

`fit/blueprint.ts` turns the fitted parts into the existing blueprint, then into the existing builder and GLB writer
(`fitToBlueprint`, `fitToGlb`):
- **Parts:** a box is a blueprint box. A tube is one round cylinder per path segment; its two outer ends are pushed out by
  the radius, the fitted tube's round caps, so a leg stands on the floor.
- **Materials:** the material comes from the part's preset; the colour is measured when given (S5), else the preset's
  plain colour.
- **Unseen faces:** they become the blueprint's `uncertain` line "Not shot: …".
- **Exports:** the fit and the cost model are now exported from the `@keyif/photo-model` index.

What the tests prove, for all three templates:
- `packages/photo-model` `blueprint.test.ts`: the blueprint is schema-valid; no part is clamped, dropped, off the floor or
  off centre; the build reaches the fitted size within 1 mm; triangles ≤ 50k; the GLB is under 5 MB. A chrome hint gives
  exactly one metallic material, and a measured colour replaces the preset colour.
- `apps/worker` `src/photo-model/fit-glb.test.ts`: the GLB passes the worker's `readGlb`, `normalizeGlb`, `inspectGlb` and
  `validateGlb` against its declared size with no issue.

Not here, for S5: the six Blender review renders and the judge. They need the Blender worker and a call, and are run on a
recorded input there.

## 9. As built: S5a, depth frames to the product cloud (2026-11-26)

`fit/depth.ts` turns keyframes into the product's point cloud:
- **Back-projection:** each keyframe (LiDAR depth, ARKit intrinsics scaled to the depth size, camera-to-world pose) becomes
  world points. Only high-confidence pixels between 0.2 and 4 m are used.
- **Floor:** the most populated 5 mm band of the lowest 30 % of the points.
- **Product:** the points above the floor, joined through 2 cm voxels to the point nearest the first camera's line of
  sight. Furniture not touching it is left out.
- **Orientation:**
  - The footprint's sides come from the least-area bounding rectangle seen from above (0.5° steps).
  - The front's axis comes from the declared width when width and depth differ by more than 10 %; otherwise from the side
    the cameras look at most. The cameras then say which way it faces.
  - The floor goes to y = 0, and the cloud is centred on the middle of the seen extent.

Synthetic test (`depth.test.ts`): a floor, a cabinet turned 30° and a second box 0.5 m away; two 128 × 96 frames with
±3 mm noise; the declared size 2 % too large on every axis.
- The other box is excluded.
- The fit gives width 798.1 mm (truth 800), depth 398.3 mm (truth 400) and height 900.1 mm (truth 900), with RMS 1.1 mm.
  Back and right are reported unseen.
- Shot mostly from the side, the declared width keeps width and depth from being swapped.

**Open:** with an unseen back the cloud's centre lies nearer the front than the true centre; the fit keeps the declared
depth there and labels it. Still to come: the template and material choice by Claude, reading the S4 manifest, the
review renders and the judge (S5b).

## 10. The owner's flow for S4 and S5 (2026-11-26), with the "turn the product" addendum

The owner's flow has five steps (before, during, finish, server, what the vendor sees) and an addendum: the coverage ring
belongs to the product, and the vendor may turn the product in place. For each item: **now** (S4/S5 in this branch,
free), **later** (a named stage), or **not as asked** (and why). "Assumption" marks a platform claim not verified here.

### 10.1 Before the shot (phone)

| Item | When | Note |
| --- | --- | --- |
| Product and category chosen; the category picks the template and the needed views | now: the data contract carries `templateId` and `requiredViews`; later (S6): the UI | Templates today: `cantilever_chair`, `four_leg_chair`, `box_cabinet`. Any other category goes to the photo route until it has a template. |
| Device check: LiDAR iPhone, or ARCore Android; otherwise photos + size | now: iOS `isProductDepthCaptureSupported` (S4); later: Android | Android ARCore depth has no published metric accuracy (research 2026-11-26). Android gets photos + the measured size, with no depth fit, until an experiment (D3b) shows its error. |
| Consent check | now | The existing OBJECT_CAPTURE consent (v2, still a lawyer's draft). Production cannot grant it, so this runs on the test stack only. |
| Short form: W×D×H if known, against a wall, bottom visible, material hint | now: in the contract; later (S6): the form screen | "Against a wall" closes the back flat (rule 34). "Bottom visible" decides whether the turn mode is offered. The material hint feeds `materialFor`. |

### 10.2 During the shot (phone, live)

| Item | When | Note |
| --- | --- | --- |
| Every keyframe stores the photo, LiDAR depth, camera pose and ARKit light estimate | now (S4 contract; `lightEstimate` added) | ARKit `ARFrame.lightEstimate` gives ambient intensity and colour temperature. |
| Live coverage ring in the **product's** frame (front, left diagonal, side, top, close-up ring) | later (S6), after D4 | It needs the per-frame segmentation and registration of §10.6 running live. The plan is to compute it per keyframe on the phone, not per video frame. |
| "This side is enough, mark the back not shot" | now (contract field `declaredUnseen`); later: the button | The fit already labels unmeasured ends (`unseenEnds`). |
| A rough size from depth shown live; asked at once if it differs from the declared size by more than 3 % | later (S6) | The server-side check exists now (`declaredDisagrees`). Live, it needs the segmentation of §10.6 on the phone. |
| 1–2 close-ups of a thin part, a joint and a material surface | now: contract `role: 'closeup'`; later: the prompt | Close-ups also measure thin parts' thickness from the photo boundary (S5c). |
| A blurred, dark, glare or reflection frame retaken at once | later (S6) | Uses the existing sharpness score (`ObjectCaptureEvidence.swift`) and the light estimate. Glare detection is an assumption to test (D6). |
| Optional Haiku missing-view check at the end, after consent | later | The existing leave check (`capture-leave-check.service.ts`) can take the keyframes. |

### 10.3 Finish (phone)

| Item | When | Note |
| --- | --- | --- |
| The best 10–20 keyframes chosen; small previews | now (contract: ≤ 40 keyframes stored; selection later) | The existing Laplacian selection can rank them. |
| Resumable upload; the vendor may leave the screen | later (S6) | The existing evidence outbox (`useEvidenceOutbox.ts`) is the pattern. |

### 10.4 Server

| Item | When | Note |
| --- | --- | --- |
| Metric point cloud from depth and poses; floor found and removed; size cross-checked | **now: done in TS** (`fit/depth.ts`, S5a) | The owner named Open3D, which is not needed for this. TypeScript does the back-projection, the floor and the voxel join in milliseconds, with no Python dependency on the server. Open3D (MIT) stays an option for meshing (D6). |
| Structure choice by Opus, medium effort (template, parts, material per part) | later (S5b; paid: D4) | The prompt and schema are to be written; it reuses the refine call's frames budget. |
| Fit: part sizes to points and photo boundaries; thin-part thickness from the photo boundary | points: **now** (S1/S1b); photo boundary: later (S5c) | LiDAR is too sparse for 1–2 cm tubes beyond about 1 m (research: about 8 cm dot spacing at 2.5 m). Thickness must come from the image silhouette. |
| PBR per part from the material list, plus real photo texture on seen faces | presets: **now** (S3); photo texture: later (S5d) | The texture is projected from keyframes chosen for similar light (§10.6.5). |
| Unseen side: a flat panel if against a wall; else template + "not shot" label | label: **now**; wall panel: later (S5b) | — |
| Checks: size error, photo-boundary agreement, judge score; below the threshold, the vendor is told why | size: now; boundary and judge: later (paid, D4/D5) | The judge and gate are unchanged (OC-08, OC-11). |
| Admin review and publishing | unchanged | — |

### 10.5 What the vendor sees

The progress line ("Ölçüldü → Parçalar çıkarıldı → Malzeme → Kontrol"), the result card (model, found sizes, labels like
"arkası çekilmedi"), one concrete request instead of a full re-shoot ("sağ yandan bir fotoğraf daha"), "Gerçek ölçekte
önizle" and "Onaya gönder": all **later (S6)**. Every new sentence is held until the owner reads it (rule 29).

**Time and cost targets.** 3–5 min on the phone and 2–5 min on the server are achievable: the fit runs in ≤ 0.3 s
(measured) and the cloud in milliseconds; the Opus calls set the wait. 0.7–1.6 USD per model matches the S2 model
(0.67 typical / 1.82 worst).

### 10.6 Addendum: turning the product in place

1. **The ring belongs to the product.** Each keyframe's product is cut from its background: the depth above the floor,
   joined to the product (`isolateProduct`, S5a), so floor, wall and nearby furniture drop out. Each new view is then
   registered to the earlier keyframes' product. Which face was seen is then computed in the product's own frame.
   - **Now:** the per-keyframe cut and the product frame (`toProductFrame`).
   - **Later (S5e):** registration of passes by point-to-plane ICP on the cut clouds, started from the footprint's
     least-area rectangle. It is written in TS, with no new dependency.
2. **The "I turned the product" mode.** The vendor taps, or the app detects it, and a new pass starts.
   - Passes are joined by at least 25–30 % overlap. If registration fails, the app asks for one bridging keyframe, not a
     re-shoot.
   - **Why we must do this ourselves:** ARKit tracks the *world*. When the product turns, the camera poses stay in room
     coordinates, so each pass needs its own product-to-room transform, found by registration. ARKit's object tracking
     (`ARReferenceObject`) detects a pre-scanned object and does not help here (assumption: not tested).
   - **Apple Object Capture** supports flipping between passes (WWDC23 session 10191). Our capture switched it off on
     purpose (fixed-product mode, `ObjectCaptureModel.swift:169`). Its flip registration is Apple's and not exposed, so it
     cannot feed our product frame.
   - **When:** later (S5e registration, then S6 UI), after D4 shows registration works on our chair.
3. **A laid-down product's bottom fills the unseen side.** Once registered, the bottom points enter the same product-frame
   cloud. The fit then measures `bottom` and drops its "not shot" label. **Later**, with 2.
4. **Size stays metric from each keyframe's depth.** Registration is rigid (rotation and translation only, no scale), so
   turning cannot move the size. A test will assert it: a synthetic cabinet turned 90° between two passes must give the
   same size within 2 mm. **Later**, with 2.
5. **Light changes when the product turns.** Texture is taken from keyframes of similar light: ARKit ambient intensity
   within ±20 % and colour temperature within ±500 K of the pass that shows the face (thresholds to be measured in D6).
   The geometry uses all keyframes. **Later (S5d).**
   - A heavy or fixed product keeps the walk-around mode, which is today's world-pose path and needs no registration.
   - A plain surface without pattern registers by depth shape and boundary (ICP), not by image features.
   - **Risk:** a symmetric plain box can register 180° wrong. Image features or the declared orientation break the tie,
     and a failed check asks for the bridging keyframe.

### 10.7 Risks and the experiments that settle them (budget 8–12 USD; spent so far 0 USD)

| Risk | Experiment | Measured | Pass | Cost |
| --- | --- | --- | --- | --- |
| iPhone LiDAR size error on our products | D3 (S4 screen, the owner's chair and cabinet) | size from depth vs tape (D1) | ≤ 1 cm or ≤ 2 % per axis | 0 USD |
| Android depth | D3b (an ARCore phone, if available) | same | same; else Android stays photos + size | 0 USD |
| Registration of turned passes (plain surfaces, symmetry) | D4 (two passes, product turned 90°) | rotation error, size change between passes | ≤ 3°, ≤ 2 mm | 0 USD |
| Template and material choice by Opus | D4b (S5b on D3's keyframes) | the right template and parts; materials vs the owner's list | right on 6/6 products | ≈2–4 USD |
| Thin-part thickness from photo boundaries | D5c (close-ups of the chair's tubes) | radius vs caliper | ≤ 2 mm | 0 USD |
| Light and glare for texture | D6 (keyframes across turns) | texture seams, colour difference between passes | ΔE ≤ 5 between accepted frames | 0 USD |
| Generative comparison only (rule 39b) | D5 | same metrics | comparison only; never shipped | ≈1–2 USD |
| Today's route baseline | D2 | size error, judge, refine applied | baseline | ≈2–6 USD |

Running total, written before each paid experiment: **0 USD spent of 8–12 USD**. Cumulative spend outside these
experiments is listed in the session report; the 58.07 USD subscription estimate is not spend and is not counted.

### 10.8 Order

S5b (recorded input: the stored 2026-11-16 chair mesh as a point cloud, fitted; Blender renders of the fitted GLB) →
S4 finished on the test stack (the screen; its contract here) → S5c photo boundaries → S5e registration → S6 vendor UI →
D2–D6 → the owner's hand tests in one list (D1 tape, the new screen, other people trying it, D7).

## 11. As built: S3 renders and S5b on a recorded input (2026-11-26)

**S3 renders.** `apps/worker/src/photo-model/fit-glb.test.ts` has an opt-in Blender case: the fitted cantilever chair and
cabinet are normalised and rendered by the existing `renderPhotoModelViews`. It gives six 768 × 768 views, none blank, in
24–27 s each on the Mac (`RUN_BLENDER_REPAIR_INTEGRATION=1 BLENDER_MODE=local`). The judge on these renders is a paid call
and is left to D4.

**S5b, recorded input.** `fit-recorded.test.ts` is opt-in and commits no data. It reads the owner's stored 2026-11-16
chair mesh (`model.glb`, outside the repo) and samples it to 13,563 points, as a stand-in for the S4 depth cloud. The
fused floor is cut at 3 cm (the slab measured 23.4 mm in OC-11), the cloud is turned into the product frame by the declared
width, and the chair is fitted as `cantilever_chair` with the declared size 0.60 × 0.75 × 0.87 m.

| Axis | Fitted | Points' extent | Source |
| --- | --- | --- | --- |
| Width | 568.8 mm | 601.9 mm | points |
| Depth | 749.4 mm | 673.0 mm | declared |
| Height | 870.1 mm | — | points |

**This is a finding, not a pass.**
- RMS is 69.4 mm, against 1–2 mm on the synthetic cases.
- The tube radius sits at its 20 mm bound and the back thickness at its 8 cm bound.
- The back is reported unseen.

The real chair's shape does not fit the simple cantilever template: its tube path under the seat, its arms, its seat and
back shapes, and the scan's swollen chrome.

**Consequence.**
- Templates need the parts the structure choice names: arms, a tube path through measured joints, and seat and back
  profiles.
- The fit must start from the structure Claude picks (S5b-2, paid in D4b), and the thickness must come from photo
  boundaries (S5c).
- No vendor-facing step uses the fit until a recorded chair fits under 5 mm RMS.

## 12. Capture design v1 (owner 2026-11-26, supersedes the capture parts of §10 where they differ)

Apple Object Capture's model is no longer used. The product model is built only from photos, sizes and materials (the
OC-12 engine). The capture is our own guided camera on iOS (ARKit); Android comes later. Evidence is in the session
report of 2026-11-26 (mobile research, sources there). Unsourced numbers are marked *assumption*.

### 12.1 Flow (iOS v1)

1. **Product and category.**
   - The category comes from the product's catalogue record, and the vendor confirms it with one tap. No on-device
     classifier: neither Apple's nor Google's taxonomy has our furniture classes.
   - The category picks the template and the shot plan.
   - The form asks: W×D×H if known, against a wall, bottom visible, a material hint per part.
2. **Device and consent.**
   - A LiDAR iPhone uses depth. Without LiDAR, ARKit's world tracking is still metric, but the typed size becomes
     mandatory.
   - No card or A4 reference: it scales only its own plane.
   - The OBJECT_CAPTURE consent comes first (a draft text; test stack only).
3. **The product box.**
   - The floor plane comes from ARKit plane detection, and a raycast from the vendor's tap finds the product.
   - Apple Vision's `VNGenerateForegroundInstanceMaskRequest` (iOS 17) gives the product mask on stills or about 2 Hz
     preview frames.
   - The mask's high-confidence LiDAR points above the floor give the 3D box and its size. A size more than 3 % off the
     declared size is asked about at once.
   - Thin parts (15–25 mm) are not measured by LiDAR; their thickness comes from the photos (S5c).
4. **Shot plan per category, in the product's frame.** The target views are relative to the box: azimuth from the
   product's front axis, elevation and distance.
   - `cantilever_chair` / `four_leg_chair`: front, side profile, front-left three-quarter, seat top, plus close-ups of a
     tube joint and a runner or leg foot.
   - `box_cabinet`: front, side, top, plus a close-up of a door or handle.
   - Not 360°: only the views the engine needs.
5. **Guidance.**
   - Each step re-finds the box centre from the current frame (the floor, the LiDAR cluster, the mask centre). Guidance
     compares azimuth, elevation and distance to the product, not the absolute pose.
   - This change came from the mobile engineering review. ARKit drift is about 2 cm for a 45° move but 12.8–15.4 cm when
     the phone is lowered while the view changes (arXiv 2109.14757), larger than the ±10 cm target.
   - Prompts: "biraz geri", "sağa", "telefonu alçalt", "eğ".
6. **Auto-shutter.** A state machine: `ready → all gates held for N ms → capturing → stored → next target`. A new capture
   never starts before the previous one ends.
   - The gates: tracking `normal`; angular rate below a limit; exposure and ARKit light within range; the mask wholly
     inside the frame with a margin; Laplacian sharpness above a threshold; the view within the target's azimuth,
     elevation and distance tolerances. All thresholds are *assumptions* to be set in D6.
   - Stills come from `ARSession.captureHighResolutionFrame` (iOS 16+, about 12 MP, one at a time; the pose comes with the
     frame). A manual shutter is also there.
7. **"Not shot".** An unreachable view (tight space, against a wall) is marked and skipped. The engine closes that side
   with the template and labels it (`unseenEnds`).
8. **Materials.** One close-up per part plus the vendor's hint. The AI picks from the material list (the call comes in S5b-2).
9. **Turning the product by hand** waits for version 2.

### 12.2 Feasibility

| Item | iOS v1 | Android | Limitation |
| --- | --- | --- | --- |
| Segmentation | Vision foreground mask (iOS 17+) | ML Kit subject segmentation is beta, stills only, about 200 ms | Apple calls the mask resource-intensive |
| Size | LiDAR about ±1 cm on sides > 10 cm (Luetzenburg 2021) | Depth API on > 85 % of active devices, mostly depth from motion | Detection limit about 5 cm; thin parts come from photos |
| Guidance precision | relative to the product (12.1.5) | same | No published ±10°/±10 cm figure; D4-pose measures it |
| High-res stills in AR | `captureHighResolutionFrame` | high-end devices only (shared camera, 640×480 default) | One capture in flight; forum reports of an error when depth is requested and a shutter sound |
| Chrome, glass, black, thin | weak depth | weak | The engine uses photos and the template; D3c measures the share of good depth |
| Integration | our Swift ARKit view in the Expo module | Kotlin ARCore view, later | A second AVCaptureSession takes the camera from ARKit |

### 12.3 Manifest v2 (the written contract between the Swift writer and the TS reader)

The same JSON is checked by `apps/mobile/src/objectCapture/depthCapture.ts` on the phone and by
`packages/photo-model/src/fit/capture.ts` (S4R-1) on the server, both against one shared fixture.
- `schemaVersion: 2`, `captureId`, `createdAt`, `templateId`.
- `declared {width, depth, height} | null`, `againstWall`, `bottomVisible`, `materialHints {part: hint}`.
- `declaredUnseen: side[]`.
- `box {centre, size, yaw, floorY} | null`.
- `frames[]`, each with:
  - `index`, `role` (`view` | `closeup`), and `target` (`front` | `side` | `three_quarter` | `seat_top` | `top` |
    `closeup_joint` | `closeup_foot` | `closeup_detail` | `manual`);
  - `image {file, width, height}` (the high-res still);
  - `depth {file, width, height} | null` and `confidence {file} | null`;
  - `mask {file, width, height} | null`;
  - `intrinsics [fx, fy, cx, cy]` in the image's pixels, `transform` (16 numbers, column-major camera to world);
  - `light {ambientIntensity, colorTemperature} | null`, `exposure {durationS, offsetEV} | null`, `sharpness`,
    `timestamp`, `auto` (true when taken by the auto-shutter).

### 12.4 The quality rule added from the data-quality review

- A fit whose parameter sits on its bound (`boundSaturated` in the report) is "template does not match", and it is never
  shown to a vendor.
- The recorded-input result is reported with three metrics on the same fixture and commit, before and after a change:
  (a) point-to-surface RMS and median (mm); (b) the per-axis difference from the declared size; and, once D1's tape
  measurements exist, (c) the per-axis error against the tape.

## 13. As built: S5c and the rich chair template (2026-11-26)

### 13.1 Targets, written before measuring

The fixture is the recorded 2026-11-16 chair mesh (the owner's stored `model.glb`, read-only, outside the repo). It is
sampled to points as in §11, with the floor cut at 0.03 m and the declared size 0.60 × 0.75 × 0.87 m. The same fixture,
command and commit are used for before and after.

- **Today** (`cantilever_chair`, §11): RMS 69.4 mm; `tubeRadius` and `backThickness` sit on their bounds.
- **Targets:**
  - point-to-surface RMS ≤ 20 mm and median ≤ 10 mm;
  - no parameter on its bound (`boundSaturated` empty: no parameter within 0.5 % of its bound range from its min or max).
- **Reported (§12.4):**
  - (a) RMS and median (mm);
  - (b) the per-axis difference from the declared size;
  - (c) the error against the tape is not available yet (D1).
- **Not tested on this fixture:** S5c, thickness from photo boundaries, needs photos with camera poses. This mesh has
  none, so S5c is tested on synthetic masks only.

**S5d targets (light-aware texture colour), written 2026-11-26 before any measurement.**

The synthetic case:
- One part with a known albedo, seen in 8 keyframes.
- Ambient light varies 400–2000 lm and colour temperature 3000–6500 K across two passes.
- ±2 % sensor noise.
- Two frames carry a specular highlight on 30 % of their samples.

The targets:
- **(i)** The part's normalised colour is within CIE76 ΔE ≤ 3 of the albedo.
- **(ii)** The texture frames chosen for a face have ambient intensity within ±20 % and colour temperature within ±500 K of
  the reference keyframe, the one that best shows the face.
- **(iii)** The highlight samples are rejected, so the colour error with them present still meets (i).
- **(iv)** The un-normalised colour error is reported next to it, to show the step does something. It is expected to be
  well above 3.

**S6 targets (the vendor's progress line, result card and one request), written 2026-11-26 before any measurement.**

The input is the server's `SkeletonResult` contract (stage, fitted size, declared size, unseen sides, sides declared
unseen, declared-size disagreement, template match). The server end comes in S7; S6 tests the phone side against fixtures.
- **P1, progress line.** Exactly four steps in this order: "Ölçüldü → Parçalar çıkarıldı → Malzeme → Kontrol". Each step
  is done, current or waiting according to the stage; a failed stage marks its step failed. All six stages are rendered
  in tests.
- **R1, result card.**
  - The three fitted sizes are shown in cm to one decimal, each with the declared value, and flagged when off by more
    than 3 %.
  - Every side nobody shot gets one label.
  - A side declared unseen because the product stands against a wall says "closed flat, against the wall"; it is never a
    request.
- **Q1, one request at most.**
  - Priority: (1) the first unseen side not declared unseen, in the order right, left, back, top, front (never the bottom
    unless the vendor said it is visible): "one more photo from that side"; (2) else, a size disagreement: "check the
    size"; (3) else, a template mismatch: no request, only "our team will review it"; (4) else, nothing.
  - A table of at least 8 cases; no case returns more than one request.
- **A1.**
  - Every text has `maxFontSizeMultiplier`.
  - The new sentences are held (`SKELETON_RESULT_SENTENCES_RELEASED = false`) and render only behind the test-stack flag.

**Predictions, recorded before running:**
- (p1) the first run fails at least one Q1 case, which then needs one change in the priority or the bottom rule;
- (p2) P1 and R1 pass on the first run.

**S7 targets (the server end of `SkeletonResult` and the card on the guided screen), written 2026-11-26 before any
code or measurement.**

Scope and decisions:
- **S7a, this commit series.**
  - A pure core: `skeletonResultOf(manifest, bytes)` in `packages/photo-model/src/fit/skeleton.ts`.
  - A stateless API route over it.
  - The phone's client and parser.
  - The card on `GuidedCaptureScreen`, with the phone's file source injected.
- **S7b, the next part.** The phone's native file source, a Swift function that names a finished capture's files, plus
  the S4R-6 compile check. Until S7b, upload from a device is unproven.
- **Template map.**
  - Manifest `cantilever_chair` → fit `cantilever_chair_v2`: v1 saturated on the only real chair (§13.2).
  - `four_leg_chair` → `four_leg_chair`.
  - `box_cabinet` → `box_cabinet`.
- **No declared size.**
  - The cloud's own extent is fed to the fit as the declared size (the fit needs one).
  - The result has `declared: null` and `declaredDisagrees: false`.
- **§12.4.**
  - A fit with `boundSaturated` gives `templateMatch: false` and `fitted: null`: the sizes of a non-matching template are
    never sent.
  - The screen passes no preview or submit action in S7. There is no GLB on the phone yet.
- **The bottom.** It is never in `unseen` in v1:
  - all three templates stand on the floor;
  - the shot plan has no bottom view (§12.1.4);
  - the template closes the bottom.
  - The card's bottom-request path is therefore unused in v1.
- **Side names.**
  - Sides are named as by a person facing the product's front: right is +x of the fit frame.
  - `declaredUnseen` is passed through from the manifest.
- **Stages.**
  - The route is synchronous: it answers `done` or `failed`, never an intermediate stage. The phone shows `measured` as
    current while the request runs.
  - No AI material choice runs: S5b-2 is not approved, and the materials are the hint presets.
- **Out of S7.**
  - A server-side OBJECT_CAPTURE consent check: the phone asks it first, and the route is test-stack only. It must be
    added before the route leaves the test stack.
  - Storage of anything.
  - The judge.
  - Any paid call.

Targets:
- **E1, contract.**
  - The core's output for a synthetic capture passes the phone's `parseSkeletonResult`.
  - One shared fixture `packages/photo-model/src/fit/__fixtures__/skeleton-result.json` is accepted by both sides; its
    invalid cases are refused by both.
- **E2, mapping.** Each of the following is asserted:
  - the template map;
  - no declared size → `declared: null` and no disagreement;
  - a saturated fit → `templateMatch: false` and `fitted: null`;
  - the bottom never listed;
  - `declaredUnseen` passed through.
- **E3, side naming.** A synthetic cabinet is shot from the front, the left, the back and above, with the right not shot.
  - `unseen` contains `right` and not `left`.
  - The phone's `singleRequest` asks for a right photo.
  - The mirror case (left not shot) asks for left.
- **E4, failures in the result.**
  - No usable depth frame → `stage: failed`, `failedAt: measured`.
  - Fewer than 200 product points → `failed`, `measured`.
  - The fit throws → `failed`, `parts`.
- **E5, the route.**
  - `POST /api/v1/vendor/product-captures/skeleton`, multipart:
    - a `manifest` text field;
    - files in `files`, named after the manifest's `NNN.depth` / `NNN.conf`, only those;
    - each file ≤ 1 MB, at most 80 files.
  - Answers:
    - 200 with the result;
    - 404 `NOT_FOUND` while `PRODUCT_DEPTH_CAPTURE_API_ENABLED` is false (the default), before the body is read;
    - 401 without a token; 403 for a non-vendor;
    - 400 `MANIFEST_INVALID`; 400 `DEPTH_INVALID` (a file's length does not match its size, never a 500); 400
      `CAPTURE_FILE_UNEXPECTED` (a file the manifest does not name); 400 `MULTIPART_INVALID` / `MULTIPART_LIMIT`;
    - 413 `PAYLOAD_TOO_LARGE`;
    - 429 above 10 a minute per account.
  - It stores nothing, reads no database table and imports no AI module.
- **E6, the screen.**
  - After a capture ends `complete`, the card shows the progress line with `measured` current, then the result.
  - A failed request shows the card failed at `measured` and the error line.
  - Without the native file source (no S7b yet), no request is made and no card is shown.
  - The card is not shown without the test-stack flag.
- **E7, regressions.** All of these pass:
  - the S6 tests;
  - every mobile `objectCapture` suite;
  - the photo-model package tests;
  - the API tests of the new module;
  - the typecheck of api, mobile and photo-model;
  - lint on the changed files.

**Predictions, recorded before running:**
- (p3) E3 passes on the first run: the front comes from the cameras' mean, so no left/right flip.
- (p4) The first run of the route tests fails at least one error-code case of E5.

**Limitation, stated before measuring:** the synthetic light model (a black-body white point and a linear intensity
gain) is also the correction's model. Real camera white balance and tone curves differ, and D6 measures that on the
device.

### 13.2 The rich chair template `cantilever_chair_v2`

A new template id. `cantilever_chair` and its tests are unchanged.

**What the cloud showed.** Before the template was written, the recorded cloud was viewed from the side, the front and
above. These parts did not fit S1:
- The runners are joined by a floor bar at the **rear**, bowed backwards by about 7 cm, not by a front bend.
- The runners bow inwards by about 3 cm between foot and rear.
- The uprights rise about 7 cm behind the seat's front.
- The arms are at about 0.61 m and run from about z = −0.12 to +0.22 m. Each drops to the seat at both ends.
- The seat is about 0.49 m wide, narrower than the 0.60 m frame.
- The back leans back by about 15°.

**Parts** (`templates.ts`):
- Two runners, each a smooth bent tube (a sampled parabola) from its rear end through its middle to the upright's foot.
- A cross bar across the runners' rear ends, bowed at its middle, or optionally across the feet (`crossBar: 'front'`).
- Two uprights from a measured foot to a measured top under the seat.
- A seat with its own width and depth, its front the chair's front.
- A back slab with its own width, thickness and lean. It runs from a measured lower edge to the full height.
- Optional arm rests (`arms`, default on). Each is a tube with its own height, front, length, inset and radius.

**New primitive.** `slab` is a box turned about x, with exact distance, normal and bounds. The blueprint draws it as a
row of square bars whose flats face ±x and the slab's normal, so it is exact without any scene-engine change.

**Constraints.** Values held by a constraint between parameters are reported through `clamped` and so appear in
`boundSaturated`. Examples are a seat wider than the frame or an arm above the top.

**Bounds widened over S1, each for a physical reason:**
- `seatThickness` 0.10 → 0.15 m: an upholstered cushion.
- `backThickness` 0.08 → 0.12 m: an upholstered back.

**New bounds:**
- `backTilt` 0–0.5 rad (dining to lounge).
- `armRadius` up to 0.03 m (padded arms).
- The runner insets and the rear bow may be negative, so a straight tube (0) is not on a bound.

`tubeRadius` keeps the S1 bound of 0.02 m.

**Budget.** The template's own cap is 12,000 evaluations (S1: 4,000), and the report now says whether a pass ran out
(`budgetExhausted`).

**This template was designed on this same chair**, so the recorded result below is in-sample. It is not evidence that
the template fits other cantilever chairs.

**Synthetic tests** (`fit.test.ts`; truth numbers all different from the starting values, ±3 mm noise):
- The S1 acceptance cases (a) full view and (b) front-left arc pass. In case (a): size error ≤ 0.76 mm, radius error
  0.13 mm, RMS 1.69 mm, median 1.37 mm, `boundSaturated` empty, 814 evaluations.
- Recovery from the starting values: every parameter is within 1.3 mm or 1.3 mrad of the truth, with one exception.
  `backBottom` cannot be observed when the back's lower edge is hidden inside the seat: no point sees it, so it ends
  anywhere inside the seat, or up to 1 cm below it.
- The `arms: false` and `crossBar: 'front'` variants fit within 1 cm, with RMS under 4 mm.

**Recorded input, before and after** (same fixture, command and commit, cut 0.03 m, 13,563 points):

| Metric | `cantilever_chair` (before) | `cantilever_chair_v2` (after) | Target |
| --- | --- | --- | --- |
| (a) RMS | 69.4 mm | **10.7 mm** | ≤ 20 mm: met |
| (a) median | 22.2 mm | **6.7 mm** | ≤ 10 mm: met |
| `boundSaturated` | `tubeRadius`, `backThickness` | **none** | empty: met |
| (b) width − declared | −31.2 mm (−5.2 %) | +3.1 mm (+0.5 %) | — |
| (b) depth − declared | −0.6 mm (declared kept, back unseen) | −78.0 mm (−10.4 %, follows the points: 672.0 vs extent 673.0) | — |
| (b) height − declared | +0.1 mm | −16.5 mm (−1.9 %) | — |
| (c) vs tape | not available (D1) | not available (D1) | — |
| Evaluations, time | 225 / 4,000, 0.12 s | 1,474 / 12,000, 1.6 s | — |

The fitted v2 values:
- tube radius 12.4 mm;
- seat top 0.419 m, 0.487 m wide, 77 mm thick;
- back tilt 0.271 rad (15.5°), 55 mm thick;
- arms at 0.609 m, 343 mm long.

**Reading the numbers.**
- **Depth:** the fitted depth matches the points (672 vs 673 mm), 10.4 % below the declared 0.75 m, so
  `declaredDisagrees` is set. Either the listing or the scan is wrong; only D1's tape can tell.
- **Height:** −16.5 mm, of which about 6.6 mm comes from the 3 cm cut being above the fused slab's 23.4 mm top. The frame
  then sits 6.6 mm too low.
- **Where the residual is:** the largest per-part residual is on the back, whose real front face is curved (lumbar),
  while the template's slab is flat. In a diagnostic run of the straight-runner draft its RMS was 12.9 mm, over 4,656
  points.

**Open issues.**
- The coordinate search is path-dependent. In a diagnostic run with the straight-runner draft, moving the tube bound
  from 0.02 to 0.03 changed the result by 0.4 mm RMS.
- Unobservable numbers have no pull. Examples are a back edge inside the seat, or arms on a chair without arms but
  fitted with `arms: true`. They stay near their start and are never checked against data.
- The vendor gate needs "template does not match" for such parts (S5b-2: Claude picks the options).

### 13.3 S5c: tube thickness from photo boundaries

**`fit/silhouette.ts`, `measureTubeRadius(paths, views)`.** Each view is a binary product mask with:
- its own size;
- the colour image's size and intrinsics `[fx, fy, cx, cy]` in image pixels (scaled to the mask, as `depth.ts` does);
- a camera-to-product-frame transform (ARKit convention, column-major).

The measurement:
1. Along the fitted tube's axis, it takes 15 points on the middle 70 % of each segment.
2. It projects each point and walks a scanline square to the projected axis, both ways, to the mask edge. An edge is
   the start of a run of 2 px outside the mask, in 0.1 px steps.
3. Each edge pixel's ray is a tangent of the tube, so its distance to the axis line is the radius. This is the exact form
   of the spec's "pixel width at the axis depth", which reads high by 1/cos θ off the principal point.
4. Each sample averages the two edges. This cancels an axis fitted to one side.

Samples are dropped when:
- the tube is seen within 30° of its own axis;
- the scan runs past `2 × the bound` without an edge;
- the two edges differ by more than half their sum (the scan merged with another part).

The result is the median and its median absolute deviation (MAD). Fewer than 6 samples give no measurement. A malformed
view is refused (sizes, mask length, intrinsics, transform).

**`depth.ts`.**
- `ProductCloud` now returns the yaw's `pivot`.
- `worldToProduct` and `productFrameTransform` turn ARKit world poses into the fit's frame. A round-trip test checks
  them.

**In the fit.** `fit(..., { silhouettes })` measures each radius the template lists (`radii`: `tubeRadius` on runners,
bend and uprights; `armRadius` on the arms of v2). It sets each measured radius, then refits the rest with it fixed.
The report's `radii[]` gives the value and its source: `silhouette`, `points`, or `declared` (the template's start, no
data). A measured value outside the bounds is clamped, and `boundSaturated` then shows it.

**Synthetic tests** (`silhouette.test.ts`):
- The scene is an upright leaning back and a runner. A test rasteriser draws capsules and boxes.
- There are three views at 1–2 m, aimed off the tubes, so the views are oblique and off-centre.
- The masks are 480 × 360 for a 1920 × 1440 image with f = 2900 px, so 2.8 mm per mask pixel at 2 m.
- "±1 px mask noise" moves the edge of every pixel by a uniform random amount in [−1, 1] px.

| r | no noise | ±1 px noise |
| --- | --- | --- |
| 8.0 mm | −0.088 mm | −0.056 mm |
| 12.5 mm | −0.061 mm | +0.097 mm |
| 15.0 mm | +0.064 mm | +0.217 mm |

Each case used 85–87 samples from 3 views; the MAD was 0.30–0.67 mm. Every case is within the 1 mm limit.

Further cases:
- An axis 3 mm off to one side is still within 1 mm.
- The test rasteriser agrees pixel for pixel with `backProject`.
- **In the fit,** points of a chrome scan with swollen 16 mm tubes give `tubeRadius` 16.00 mm (`points`). With masks of
  the real 9.5 mm tubes it gives 9.72 mm (`silhouette`, 72 samples, 3 views). The seat and back are in the masks too, so
  the merged scanlines are dropped.

**Not on the recorded fixture:** the 2026-11-16 mesh has no photos or poses, so S5c could not be applied to it. D5c
(close-ups of the chair's tubes against a caliper) is the real test.

**Also added:** `residualMean`, the mean absolute point-to-surface distance. On the recorded fixture it is 46.5 mm for
`cantilever_chair` and 8.3 mm for `cantilever_chair_v2`; the other numbers are unchanged from §13.2.

**Targets (§13.1): met on the recorded fixture by `cantilever_chair_v2`:** RMS 10.7 mm (≤ 20), median 6.7 mm (≤ 10),
`boundSaturated` empty. This result is in-sample, as §13.2 says.

## 14. As built: S4R-6, the compile check (2026-11-26)

- **First build failed:** exit 65, 58 error lines, every one `cannot find 'ProductDepthCaptureStore' /
  'ProductDepthCapturePresenter' in scope` (`CapabilitiesModule.swift:28, 427, 637`). The Pods project's
  `KeyifCapabilities` target had been generated before the new Swift files existed, so its compile list did not include
  them. The podspec's `source_files = '**/*.{h,m,swift}'` picks them up once the project is regenerated.
- **Fix:** `cd apps/mobile/ios && pod install --no-repo-update`. It changes only ignored files (`ios/` is gitignored); no
  tracked file changed.
- **Second build:** `xcodebuild -workspace Renoda.xcworkspace -scheme Renoda -configuration Debug -sdk iphoneos
  -derivedDataPath build-oc12 CODE_SIGNING_ALLOWED=NO build` gives `** BUILD SUCCEEDED **`, 0 errors and no warning in
  the Product* files.
- **Anyone building the test stack** (`wt-oc-test`) after moving to this branch must run `pod install` before
  `xcodebuild` (or `npx expo prebuild`); otherwise the build fails exactly as above.
- **The same session's other checks:**

| Check | Result |
| --- | --- |
| jest `objectCaptureDepth`, `objectCaptureGuidance`, `objectCaptureGuided`, `objectCaptureShotPlan` | 4 suites, 187/187 passed |
| Python guard tests (5 files) | OK |
| host Swift tests (`run-host-tests.sh productcapture util`, with `TMPDIR` inside the ignored `ios/build-oc12`) | `ProductCaptureMathTests: OK` and the utilities PASS |
| mobile `tsc --noEmit` | clean |

- **Not verifiable without the device** (in the owner's final list): ARKit tracking, the Vision mask,
  `captureHighResolutionFrame`, the auto-shutter thresholds, the guidance prompts, resume with the world map.

## 15. As built: S5d, light-aware texture colour (2026-11-26)

`packages/photo-model/src/fit/texture.ts` (exported):
- `whitePoint(kelvin)`: a black-body white point, 6500 K = 1.
- `normaliseColour(rgb, light)`: the frame's white point and intensity gain divided out, to 1000 lm / 6500 K.
- `chooseTextureFrames(views)`: the face's best-covering frame is the reference; the frames within ±20 % intensity and
  ±500 K of it are kept.
- `partColour(samples)`: the light is normalised, samples brighter than 1.5 × the median luminance are dropped, and the
  per-channel median is taken.
- `linearToHex`, for the blueprint's `colours` (S3), and `deltaE76`.

Results against the §13.1 S5d targets (`texture.test.ts`, 8 keyframes in two passes, 400–2000 lm, 3000–6500 K, ±2 % noise):

| Target | Result | Met |
| --- | --- | --- |
| (i) normalised colour ΔE ≤ 3 | ΔE 0.03 | yes |
| (ii) texture frames within ±20 % / ±500 K of the reference | frames 0–3 kept, reference 0 | yes |
| (iii) highlights rejected, ΔE still ≤ 3 | all 24 highlight samples dropped, ΔE 0.02 | yes |
| (iv) the un-normalised error, reported | mixed set 1.85; pass 2 alone 19.02 raw vs 0.11 normalised | reported |

- **(iv) was predicted wrong.** §13.1 said the un-normalised error would be "well above 3"; on the mixed set it is 1.85,
  because the raw median falls on the pass-1 frames, half of which are near the reference light.
- The step's effect shows on the light-shifted pass alone, which the test now asserts (raw > 3, normalised ≤ 3).
- **Limitation (unchanged):** the synthetic light model is the correction's own model. Real camera white balance and tone
  curves differ, so D6 measures this on the device. Projecting a part's surface into the frames, to get its samples,
  comes with the device data (S4R manifests); the test feeds samples directly.

## 16. As built: S6, what the vendor sees (2026-11-26)

`apps/mobile/src/objectCapture/skeletonResult.ts` is the pure logic over the `SkeletonResult` contract:
`progressLine`, `sizeRows`, `sideLabels`, `singleRequest` and `requestKey`. `SkeletonResultCard.tsx` is the component:
the progress line, the result card, one request, then "Gerçek ölçekte önizle" and "Onaya gönder". The sentences are under
`objectCapture.skeleton.*` in tr/en and held: `SKELETON_RESULT_SENTENCES_RELEASED = false`, so the card renders only behind
the test-stack flag. The card is not yet on a screen, because the server endpoint that returns `SkeletonResult` is S7.

| Target (§13.1) | Result | Met |
| --- | --- | --- |
| P1: four steps in order, state per stage, failed marked | all 6 stages and the failure case asserted | yes |
| R1: sizes in cm to 1 decimal against the declared ones, > 3 % flagged; one label per unshot side; against the wall "closed flat", never asked | asserted, e.g. depth 67.2 vs 75.0 cm flagged, width 60.3 vs 60.0 not | yes |
| Q1: at most one request, in the stated priority (right, left, back, top, front; bottom only if visible; then size; then team review) | 11 cases pass | yes |
| A1: scale-limited texts; held sentences; nothing without the flag; tr/en keys equal | asserted | yes |

**Predictions.**
- (p1) was wrong: all 11 Q1 cases passed on the first run.
- (p2) held: P1 and R1 passed on the first run.
- The first run's three failures were in the test harness, not the logic: `render` is async in this version, and
  `UNSAFE_getAllByType` is not available.

**Tests.**
- `pnpm test -- objectCaptureSkeletonResult objectCaptureDepth objectCaptureGuidance objectCaptureGuided objectCaptureShotPlan`:
  5 suites, 205/205 passed.
- `pnpm test -- objectCapture`: 19 suites, 623/623 passed.
- Mobile `tsc --noEmit` exit 0; eslint exit 0.

## 17. As built: S7a, the skeleton route and the card on the guided screen (2026-11-26)

Commits:
- 8c3adc05: the targets (§13.1).
- 62e236f6: the server, i.e. `packages/photo-model/src/fit/skeleton.ts` and `apps/api/src/product-capture/`.
- 091e094f: the phone, i.e. `skeletonResult.ts` `parseSkeletonResult`, `skeletonRequest.ts`, `productCaptureFileSource`,
  and `GuidedCaptureScreen`.

The native file source (Swift `listProductDepthCaptureFiles`) and its compile check are S7b. Until then, upload from a
device is unproven.

| Target | Result | Test | Met |
| --- | --- | --- | --- |
| E1 contract | Both readers accept the shared fixture and refuse its 13 invalid cases. The core's synthetic output passes the server reader. | `skeleton.test.ts` "E1"; `objectCaptureSkeletonResult.test.tsx` "S7 E1" | yes on both sides. The phone reader is tested on the fixture, not on the core's own output (review 5). |
| E2 mapping | Template map; no declared size → `declared: null`; a saturated chair fit → `templateMatch: false`, `fitted: null`; bottom never listed; `declaredUnseen` passed through | `skeleton.test.ts` "E2/E3" | yes |
| E3 side naming | Right not shot → `unseen` = [right]; the mirror case → [left]. Cabinet fitted within 0.1 mm. The fixture asks for one right photo. | `skeleton.test.ts`; `objectCaptureSkeletonResult.test.tsx` | yes |
| E4 failures | No depth, only close-ups, and a floor-only view → `failed` at `measured`. A wrong file length → `CaptureDepthError`. | `skeleton.test.ts` "E4" | partly: "fit throws → parts" is not tested, and the < 200 case has 0 points (review 4) |
| E5 route | 200 contract; 404 off (gate untouched body); 400 MANIFEST_INVALID ×3, CAPTURE_FILE_UNEXPECTED ×3, DEPTH_INVALID ×2, MULTIPART_LIMIT, MULTIPART_INVALID; 413; 429; module has no storage/DB/AI provider | `product-capture.controller.spec.ts` (12), stable 10/10 runs | yes, except 401/403, which are checked as metadata only (review 6) |
| E6 screen | `measured` current while the request runs, then the card with one request; a failed request → failed card + error line; no file source → no request, no card; paused → not measured | `objectCaptureSkeletonScreen.test.tsx` (4) | yes |
| E7 regressions | photo-model 15 files 261/261; api product-capture + env 46/46; mobile objectCapture 20 suites 651/651; tsc photo-model/api/mobile exit 0; eslint on changed files exit 0 | — | yes |

**Predictions:**
- (p3) held: E3 passed on the first run.
- (p4) held: the route's first run failed 7 cases.
  - The cause was not the codes. The package did not export `capture.ts`, so `CAPTURE_MAX_FRAMES` was undefined in the API and multer refused every file.
  - Then a wrong test assumption: a flat wall is "template does not match", not "too few points".
  - Then EPIPE on the early answers (404/429 are answered before the body; the tests now send small bodies there).

**Independent review (Code Reviewer, 2026-11-26).** Open, not yet fixed:
1. **Important: the synchronous fit blocks the API.**
   - Measured by the reviewer: 40 frames of 256×192 take 4.1 s and 1.18 GB RSS; 40 frames of 512×512 (each within the
     1 MB file limit) take 24 s.
   - With 10 a minute per account allowed, this can stall the single replica.
   - Before the flag is turned on anywhere shared: cap the depth pixels per frame and in total, thin early, and run the
     core in a worker thread with a concurrency cap and a timeout.
2. **Important: the screen races a second capture.**
   - `busy` ends before the request does. A stale answer can show under a new capture.
   - Fix: a request id or AbortController, or count the request as busy.
3. **Minor: guards run before the 404 gate.** With the flag off, an unauthenticated call gets 401 and each call costs the
   tenant query.
4. **Minor: E4 test gaps** (see the table).
5. **Minor: E1 gap on the phone side** (see the table).
6. **Minor: 401/403 not exercised** through the real guards.
7. **Nits.**
   - The client test does not inspect the FormData.
   - The phone's timeout does not cover reading the body.
8. **Suspicions.**
   - The server does not check its own answer against the contract; an extent over 10 m would make the phone refuse a 200.
   - `templateMatch: true` on failed results means nothing.

**Review fixes (one commit after 31b56e54).** Each fix has a test that fails without it. Two of them were checked by
undoing the fix: the stale-reply test and the 404 test both fail.
1. **The core runs off the event loop.**
   - `run-skeleton-in-thread.ts` runs it in a `worker_threads` thread (`skeleton-thread.ts`), one run at a time.
     The next run is refused with 503 `SKELETON_BUSY`. A run over 20 s, or out of memory, gets 503 `SKELETON_TIMEOUT`.
   - A depth map over 256 × 192 is refused before any pixel is read, with 400 `DEPTH_TOO_LARGE`.
   - At most 12 such frames (0.59 M pixels) make the cloud.
   - Thinning the pixels instead was tried first and dropped: at step 2 a 30-frame capture kept 144 product points, so
     the 2 cm voxels lost their neighbours.
   - Tests:
     - the thread answers exactly what the core answers in process;
     - the event loop keeps turning while it runs, and a second request is answered meanwhile;
     - BUSY, TIMEOUT, DEPTH_INVALID and DEPTH_TOO_LARGE are each covered;
     - 60 frames → 48 used, still fitted within 1 cm.
   - Review suspicion S1: the core checks its own answer against the contract and answers `failed`/`measured` when it
     does not pass.
2. **The screen drops a stale reply.** A request id: a new capture or a newer measurement makes an older reply stale.
   Test: a reply that comes after a second capture started is not shown.
3. **The 404 gate is a middleware.** While the switch is off it answers 404 for every caller (no token, wrong role, any
   vendor) before any guard runs and before the database is read. Decision: with the switch off, the route must look
   absent.
4. **Test gaps filled.**
   - E4: a fit that throws → `failed` at `parts` (seam `deps.fit`); a product with 0 < points < 200.
   - E1: the core's synthetic output is pinned in `skeleton-result.synthetic.json` and parsed by the phone.
   - E5:
     - 401 `AUTH_REQUIRED` and `TOKEN_INVALID`;
     - 403 `ROLE_FORBIDDEN`, `VENDOR_NOT_APPROVED` and `VENDOR_MEMBERSHIP_ENDED`, through the real JWT, role and tenant
       guards;
     - the FormData's parts and their order;
     - the phone's deadline now also covers reading the body.

**S7b, the native file source.**
- **The store.** `ProductDepthCaptureStore.listFiles` and `isProductDepthUploadFile`:
  - lists a finished capture's `NNN.depth` / `NNN.conf` files only, as `{name, uri}` with a `file://` URI, in name order;
  - a draft (no `manifest.json`) answers NOT_FOUND; a capture a host is writing answers BUSY;
  - never lists another owner's capture, a path, a still, a mask, the draft or the world map.
- **The module.** `CapabilitiesModule` exposes it as `listProductDepthCaptureFiles`. It is the optional function
  `productCaptureFileSource` reads.
- **Checks.**
  - Host test `run-host-tests.sh productcapture util` passes. With the filter undone it fails (FAIL line 242).
  - `xcodebuild … -derivedDataPath build-oc12 CODE_SIGNING_ALLOWED=NO build`: `** BUILD SUCCEEDED **`, with no error
    and no warning in the changed files.
- **The host test's temporary root is `$TMPDIR` itself.** `FileManager.temporaryDirectory` ignores `TMPDIR` on macOS.
  A first run of the new check wrote under `/var/folders/.../T/`, outside the checkout; one folder of dummy 3-byte files
  was left there by a deliberately failed run.
- **Upload from a device is still unproven.** It needs the owner's device test.

**Server-side OBJECT_CAPTURE consent (the item S7 left open).**
- **What runs.** `ProductCaptureConsentInterceptor` calls the central `CaptureEvidenceService.assertObjectCaptureConsent`
  with purpose `SCAN_FRAMES`, the standing the phone's guided screen asks for.
- **Where it runs.** After the guards and before the body is read or any run starts.
- **Answers.** 400 `OBJECT_CAPTURE_CONSENT_REQUIRED` for no grant or a withdrawn one; 400 `OBJECT_CAPTURE_CONSENT_OUTDATED`
  for a grant of another wording.
- **Who is not asked.** A caller the guards refuse, and any caller while the switch is off.
- **Tests.** 5 new, over the real central check with in-memory grants. Without the interceptor 4 of them fail.
- **Open.** Which consent text should cover processing depth maps without storing them is a product and legal decision;
  `SCAN_FRAMES` (version 1) is the interim choice.

**Independent review of S7b (0148da16).** Nothing important. Minor items, open:
- A folder can be pruned or deleted while its upload reads it; the upload then fails as NETWORK.
- The store check is skipped, still printing OK, when TMPDIR is unset.
- There is no symlink case in the test. `canonicalCapturePath` resolves links, so the guard holds.
- Nit: the regex `$` also matches before a final newline; JS rejects such a name anyway.

**Also open:**
- `packages/api-client/openapi.json` was not regenerated: the export script loads the root `.env`, which this run does not
  read.
- A server-side OBJECT_CAPTURE consent check.
- The preview, submit and request actions on the card.

## 18. Status after the owner's decisions of 2026-11-26 (openapi option b; paid experiments approved)

Done:
- `KEYIF_NO_DOTENV=1` and `openapi.json` regenerated with it (61efad3c). Only the skeleton route was added.
- The server-side OBJECT_CAPTURE check (a210aa28).
- The S7b review minors (48b6baf1).

**Card actions: not started.** Each needs something that does not exist yet.
- **Gerçek ölçekte önizle.**
  - Needs the model on the phone. The route returns only `SkeletonResult`. `fit/blueprint.ts` can already make the GLB.
  - Proposal: the same stateless route also returns the GLB (or a second stateless route returns it).
  - The phone needs a GLB viewer: AR Quick Look takes USDZ. This is a mobile design item.
- **Onaya gönder.**
  - Needs a stored record that admin review can read. The route stores nothing, by decision.
  - Storing depth-derived models, and for how long, is a product and privacy decision (CLO). It ties in with the open
    question of which consent text covers depth processing.
- **The one request.** "One more photo from the right" needs a finished capture to take one more still. The store refuses to
  reopen a capture once its manifest exists.
  - Proposal: a native "append" that reopens a finished capture for exactly the requested view.
  - "Check the size" can focus the form's size fields.

**Paid experiments (approved 8–12 USD; spent so far 0 USD). Estimates before any run:**

| Experiment | Estimate | Prerequisites |
| --- | --- | --- |
| D4b | ≈2–4 USD | S5b-2's prompt, schema and parser (free, can be written now); D3's keyframes of 6 products (the owner's device captures, not taken yet) |
| D2 | ≈2–6 USD | today's route on a stored scan, run by the worker with the model key |
| D5 | ≈1–2 USD | fal-ai/sam-3/3d-objects on product photos, comparison only, never shipped |

The model keys are in the root `.env` and in `~/.config/renoda/`. The Company OS runner forbids this session to read
them, so no paid call can be started from here. Reading their presence only: `ANTHROPIC_API_KEY` is not in the shell.

**Consent text for depth processing: CLO consultation, no code.** `SCAN_FRAMES` (version 1) stays the interim check.

### 18.1 Progress, same day (the owner's second decision: paid prep by script, "Onaya gönder" after the CLO)

- **768f1d08.**
  - S5b-2's free part (`fit/structure.ts`), dry-tested on a hand-written answer in the API's format. It is not a real
    model output.
  - The D4b and D5 scripts with one ledger: D4b ≤ 4, D5 ≤ 2, total ≤ 12 USD. A paid run needs `--own-captures` /
    `--own-photos`, as the CLO asked, and D4b crops each still to its product mask.
  - `OC-12-clo-opinion.md`: the opinion, and the "Onaya gönder" schema draft and deletion flow. NO-GO for storage until
    the legal texts are released.
- **cfdaee43.** The preview's server side: `?model=glb` returns the fitted GLB of a done, matching fit.
- **Open (free):**
  - the phone's GLB viewer;
  - the native "append one still" to a finished capture;
  - the D2 command, since no single-command re-run of today's route exists.
- **Spent: 0 USD.**

### 18.2 Free work done (2026-11-26); the owner's hand tests are next

**Commits.**
- 9fa0f486, 8928f0a9: the one request (append one still to a finished capture, in the same world frame).
- 615bf186: the GLB preview.
- 35941c9e, a6fe8a73: "Onaya gönder", TEST STACK ONLY.
  - It needs `PRODUCT_CAPTURE_SUBMIT_TEST_ENABLED` and an allow-list; the API refuses to start with it on in production.
  - Submissions are kept 30 days and removed on consent withdrawal.
  - The CLO's NO-GO for real vendors stands.
- e77ab3a7: the D2 command, and Margin's conditions on the one ledger (runs one at a time, the bound written before each
  call, then settled).

**Tests.**
- api 5092/5092
- photo-model 306/306
- mobile 195 suites, 3831 passed and 1 todo
- api-client check passed

**Spent:** 0 USD.

**What comes next.**
- The owner's list: D1 tape, D3 guided scans with upload, preview, request and submit, then D7 other people.
- After D3: D4b on its captures.
- D2 and D5 can run at any time.
- After the runs: reconcile the ledger with the provider invoices.

## 19. Device test 1 (2026-11-26)

The owner's first device test ran on an iPhone 17 Pro, Release build, with `EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE=1`. The
product was a brown fabric armchair (bergère) with a loose cushion. The room was narrow and crowded: neighbouring chairs,
a rug and a step.

### 19.1 What was seen, and the causes

Line numbers are at c53b5f92.

1. **`size_check` came right after the tap.** *Confirmed in the code; the device numbers are not known.*
   - The box took every LiDAR point of Vision's instance under the tap, with no limit around the tapped product
     (`ProductDepthCapture.swift:744-746`). A merged instance (a neighbour chair, the cushion, the step) and the
     mask's edge pixels, which take the wall behind, grew W and D.
   - The live question used the 3 % rule (`ProductCaptureMath.swift:22`, `:230-233`, signalled at
     `ProductDepthCapture.swift:708-711`). That is 2.4 cm on 80 cm, below LiDAR and mask noise for soft furniture.
   - By arithmetic alone (not measured on the device), the 2nd–98th percentile extents
     (`ProductCaptureMath.swift:19`) take about 4 % off a side whose points spread evenly. That alone trips 3 %.
2. **"Nesne taranamadı" after the first automatic still, and back to the form; no `/product-captures/skeleton` call.**
   - *Chain confirmed in the code:*
     1. `stillWritten` got a nil record and called `end(.storage)` (`ProductDepthCapture.swift:514-519`).
     2. With no frame and no draft yet, `settle` discarded the folder and rejected `STORAGE_FAILED` (`:564-565`,
        `:599-602`).
     3. `objectCaptureErrorMessage` has no `STORAGE_FAILED` (`objectCapture.ts:64-73`), so it showed the generic
        `captureFailed`.
   - *Why the record was nil is not confirmed.* The most likely cause is `ProductCaptureFrameRecord.isValid` refusing a
     high-resolution still's optional metadata: `exposure.durationS > 0` or `light.colorTemperature > 0` at
     `ProductDepthCaptureStore.swift:198-199`. The other candidates are the JPEG encode and the frame write.
   - The owner said "a message *like*". A session failure ending as `INTERRUPTED` (`ProductDepthCapture.swift:780-786`,
     "Tarama kesildi") cannot be ruled out.
3. **The bottom labels broke by syllable.** The five buttons sat in one equal row (`ProductDepthCapture.swift:388`).
4. **No template fits an armchair.** Only `cantilever_chair`, `four_leg_chair` and `box_cabinet` exist.
5. **A possible extra cause, open.** The floor is the lowest horizontal plane: the lowest of the classified floors, or
   of all horizontal planes when none is classified (`ProductDepthCapture.swift:658-665`). With a step down in the room,
   a product on the upper level gains the step's height. The diagnostics file now logs `floorY` and `floorClassified`.

### 19.2 What changed

| Commit | Change |
| --- | --- |
| 329d2eed | Native root causes and the pure, host-tested parts |
| 52366c16 | Native host |
| f5304301 | Guided screen: errors and retry |
| b0396447 | The size line |
| fffcca75 | Diagnostics from JS |
| 67aca63d | The "other product" choice |

**The box (329d2eed).**
- `productCaptureNearSeed` keeps the instance's points (above the floor clearance) within a horizontal radius of the
  product's centre:
  - with a typed size, 0.6 × the longer typed side + 0.15 m;
  - without one, 1.2 m.
- The centre starts at the tapped point. It moves in three steps, each to the middle of the 2nd–98th percentile x/z
  extents within the radius. It is clamped to half the longer typed side from the tap.
- A host test builds the crowded room: the armchair, a neighbour 0.5 m away, the cushion 4 cm proud, a 0.8 cm rug, a
  step and the wall strip.
  - The merged box is 1.78 × 2.35 m, off even at 10 %.
  - The filtered box is 0.80 × 0.89 × 1.00 m for a front tap and for a seat tap, within 10 %.
  - The synthetic boxes have all four sides and the top, which a front-view LiDAR never sees. The test proves the
    filter's geometry, not its behaviour on the device.

**The size question.**
- The live question uses `liveDeclaredTolerance = 0.10`, a D6 *assumption*. The 3 % rule stays the default and is the
  server card's rule.
- The question now shows both sizes (b0396447): "ölçülen 96×88×101 cm · yazdığın 80×85×100 cm (fark +16/+3/+1 cm);
  doğruysa Deklanşör'e bas". The numbers are whole cm and the difference is taken from the rounded numbers.

**Stills (329d2eed, 52366c16).**
- A light estimate or exposure that says nothing (0) becomes null; it no longer fails the frame. Both manifest readers
  already accept null.
- A JPEG that fails at 4096 px is tried once at 3024 px.
- A failed still rejects with a code and the host stays open:
  - `STILL_ENCODE_FAILED`;
  - `STILL_INVALID`, with `invalidReason` naming the failed check in the diagnostics;
  - `STILL_WRITE_FAILED`.
- JS holds the line "kare kaydedilemedi (CODE); Deklanşör'e basıp tekrar dene" for 4 s (f5304301).
- After a failed still the auto-shutter stays off until the shutter is pressed or the step changes, so a failure does
  not loop. The line then says "hazır; Deklanşör'e bas".

**The session (52366c16).** No error ejects the vendor.
- An ARKit interruption pauses with a line, and so does the app going to the background, which no longer ends the
  capture.
- The session goes on at `sessionInterruptionEnded`, or at the next frame, with relocalisation on.
- `didFailWithError` shows `ARKIT_<code>` and "Tekrar dene". Retrying runs the configuration again:
  - the floor, seed and box are found again;
  - with frames stored, later stills are the next `segment`.
  - **Known gap:** a resumed capture relocalises to its saved map, but a new capture has none. Its stills before and
    after the retry are then not in one world frame. The server only parses `segment` and does not align segments.
- When the app is about to leave the foreground (`willDeactivate`) with frames stored, the world map is saved beside
  the draft, best effort. If iOS ends the app in the background, a resume still relocalises.
- Only endings forced from outside still end the host: teardown, the presenter and dismissal.
- A capture with frames is never discarded. A manifest or draft that cannot be written resolves `paused`
  (`endReason: storage`) while a draft stands on disk.
- The screen then says so, with the code: "Çekim bitirilemedi ya da tam kaydedilemedi (STORAGE_FAILED); N kare
  duruyor…". When only an older draft stands, N is the count in memory and the draft may hold fewer frames.

**The guided screen (f5304301).**
- Its own sentence per start/resume code (`objectCapture.guided.errors.*`), with the code in it, and "Tekrar dene"
  with the same form or draft. The released `objectCapture.errors.*` are not touched.
- Jest covers every code for start and for resume: no `Redirect`, no navigation.

**Buttons (52366c16, 329d2eed).**
- Two rows: Çekilmedi · Ara ver · Vazgeç on top, a wide Deklanşör (twice Bitir) and Bitir below.
- Each title is one line and shrinks to 0.7 at most. The title size comes from `productCaptureButtonLayout`.
- The layout is host-tested at 320 pt and at AX5 (53 pt). Labels are at most 10 characters, which keeps 17 pt at 320 pt.
- UIKit's rendering is compile-checked only. No snapshot test runs on the host.

**Another product (67aca63d).** "Başka bir ürün (koltuk, kanepe, masa…)" shows a held sentence at the start: no
template yet, use "Ürününü 3D tara". The camera does not open.

**Sentences.** All new sentences are under `objectCapture.guided.*`, in tr and en. They are held by the test-stack flag.

### 19.3 The diagnostics file (test build only)

**Where it is.**
- On the device: `Documents/ProductDepthDiagnostics/<yyyy-MM-dd>.jsonl`. The date is UTC.
- Get it with Xcode → Devices and Simulators → the app → Download Container.
- It is written only when JS passes `diagnostics: true`, which it does only with `EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE=1`.
- It is kept 7 days, pruned when a capture starts, and excluded from backup.

**Format.** One JSON line per event:
- `start`, `floor`, `tap`, `vision`, `box`, `shutter`, `still`, `stillFailed`, `interruption`, `interruptionEnded`,
  `failure`, `retry` and `end`;
- JS's `prompt` lines, marked `"by":"js"`: the prompt key, the shutter phase and the step id;
- `stillFailed` lines from JS, with the code.

**What it never holds.** Keys and values are whitelisted in `ProductDepthDiagnostics.swift`. A value is one of:
- a number;
- a flag;
- a word from a closed list;
- a plan step id (a target and a template part id);
- a code (an upper-case word of at most 32 characters).

No images, no depth, no owner key or user id, and no free text: the line and the hints are never logged. A release
guard (`RoomCropGuardTests.py`) checks that the file imports no camera framework and that only the guided capture
writes it.

### 19.4 What the next device test should look at

1. **The box.** Tap the armchair again in the same room. Read the `vision` and `box` lines (the seed filter's numbers
   are on every `vision` line, and a missed tap logs `seedSet: false`):
   - `pointsBefore` → `pointsAfter`;
   - `radius` and `centreX`/`centreZ`;
   - `boxWidth`/`boxDepth`/`boxHeight` against `declared*`, and `diffWidth`/`diffDepth`/`diffHeight`.
   Does the question still come, and are the differences under 10 %? Set D6 from this.
2. **The floor.** Read `floor` and `floorY` near the step. Is `floorClassified` true, and does `floorY` jump to the
   step's level?
3. **Stills.**
   - In `still` lines: `jpegEdge` (4096 or 3024), `lightNil`, `exposureNil` and `highResolution`. These settle cause B:
     if `exposureNil` or `lightNil` is true on high-resolution stills, the old check was the cause.
   - If a still still fails, the `stillFailed` line carries the `code` and the `check`.
4. **Interruptions.** Send the app to the background, and take a call, during a capture. The `interruption` and
   `interruptionEnded` lines should follow, and the capture should go on without ending. Check whether stills taken
   after a relocalisation line up with earlier ones.
   - Note the behaviour change: backgrounding no longer ends the host.
   - After a `failure` and `retry` on a new capture, the stills of the two segments are not aligned (the known gap
     above).
5. **Buttons.** At the default text size and at the largest accessibility size: no syllable breaks, Deklanşör wide.
6. **The error path.** With storage nearly full, a failed still should keep the host open with its code.

## 20. Capture flow v2 (owner 2026-11-26): measure with AR lines, the AI names the product, adaptive shots

**The owner's first test input.**
- Template: four_leg_chair. Hint: "nebran deri". Size: 50×60×101 cm. Bottom visible.
- The product was a fabric bergère at home, which no template fits.

**Scope.** The device-test fixes of §19 stay. The CLO limits hold (docs/tasks/capture/OC-12-clo-opinion.md):
- test stack only;
- the owner's (and team's) own captures;
- closed for real vendors.

Written before any code. Thresholds marked *assumption* are set by the device tests.

### 20.1 Flow

1. **Tap.** The vendor taps the product; Vision cuts it from the background; LiDAR measures its box (§19's seed filter).
2. **Measure in AR.**
   - Three measure lines are drawn on the box in AR, each with its value in cm:
     - width along the bottom front edge;
     - depth along the bottom side edge;
     - height up the front corner.
   - Each line has a draggable end handle. Dragging moves that end along its own axis, 1 mm resolution, from 5 cm up to
     3× the measured length. Each label updates live.
   - "Doğru" accepts: the lines disappear and the capture starts with the confirmed size. The box gets `source:
     "confirmed"`, and the confirmed size becomes the manifest's `declared`.
   - "Yeniden ölç" re-runs the measurement.
   - The form's size fields become optional. A typed size is only the starting value and is never asked about in the
     live size question while AR lines are available.
3. **The AI names the product.**
   - The form has no template choice any more.
   - After the first 2 view stills (front, then three-quarter), the phone asks the server to name the product with one
     low-cost call (below). The answer is shown as one line, e.g. "Berjer: ayak, oturak, sırt, minder, kolçak". The
     suggested template comes with one "Onayla" tap, or "Değiştir" opens the template chips.
   - **No template fits** (`template: "none"`): at once, before any more shooting, the screen says the measured-skeleton
     route cannot model it yet and offers the photo route.
   - **No network, a timeout (5 s) or a refusal:** the phone falls back to the template chips (its own rule), and the
     line says the AI could not be reached.
4. **Adaptive shots.** There is no fixed plan of 9.
   - After each still, the phone's own rules update the coverage (20.2). When online, one guidance call names the next
     view or part and says whether the last still was blurred or missed a part.
   - The next request is the AI's when it answers within 4 s, else the rules'.
   - The capture ends by itself when 20.2's stop rule holds, or at the cap.

### 20.2 Coverage, consistency and stop thresholds (*assumptions*, D6)

- **A side counts as seen** when a still meets all of:
  - sharpness ≥ `MIN_SHARPNESS` (100, guidance.ts);
  - the product mask fully inside the frame;
  - the angle between the camera's view direction and the side's outward normal is at most 50°;
  - the distance to the box centre is between 0.5 and 2.5 m.
- **The sides required:**
  - front, left, right and top;
  - back unless "against a wall" (then it is declared unseen);
  - the bottom only when "bottom visible" is set, seen from an elevation of at least 15° below the box centre's height.
- **Size consistency:** the last 3 depth box measurements agree within 3 % per axis (max − min ≤ 3 % of the mean). With
  a confirmed AR size this is only reported, not required.
- **Part visibility:** each part the AI named has been seen in at least one sharp still, by the AI's per-still judgement.
  Offline, a part counts as seen when the sides it lies on (the template's part sides) are seen.
- **Stop when** all required sides are seen, the size is consistent (or confirmed), and every named part is seen, with at
  least 4 view stills.
- **Cap:** 24 stills; then the capture ends with whatever is missing labelled "not shot".
- **Blur:** a still under the sharpness threshold is kept but counts for nothing, and the next request is the same view
  ("biraz daha sabit").

### 20.3 The AI calls (test stack only; the owner's captures)

**Route.** `POST /api/v1/vendor/product-captures/ai`. It has two kinds, `recognise` and `guide`.
- Gates:
  - the skeleton middleware (404 while off);
  - `PRODUCT_CAPTURE_AI_TEST_ENABLED` (default false; the API refuses to start with it on in production);
  - the allow-list `PRODUCT_CAPTURE_SUBMIT_TEST_USER_IDS`;
  - the OBJECT_CAPTURE consent.

**Model and effort.** `claude-haiku-5-5`, no extended thinking, `max_tokens` 300.
- Price per the repo's table: 0.10 USD/M input, 0.50 USD/M output (apps/api/src/ai/ai-pricing.ts:15-16).

**Input.**
- `recognise`: up to 2 stills cropped to the product mask (box + 10 %), longest side 768 px, plus the confirmed size and
  the hints.
- `guide`: the latest still (cropped, 768 px), the coverage state (sides seen, parts seen) and the named parts.
- No world map, no depth, no user id.

**Output (strict JSON, parsed like S5b-2).**
- `recognise` → `{ product: string ≤ 40, parts: role[] (closed list), template: CAPTURE_TEMPLATES | "armchair" | "none",
  confidence 0–1, reason ≤ 200 }`.
- `guide` → `{ blurred: bool, partsSeen: role[], next: { side | part, reason ≤ 120 } | null }`.

**Cost and latency.** Measured per call; the response carries `usd` and `ms`.
- Estimate: one 768 px image is about 800 tokens, so a guide call ≈ 1.2k in / 120 out ≈ 0.0002 USD. 24 calls a capture
  ≈ 0.005 USD; recognise ≈ 0.0003 USD.

**Budget and ledger.**
- Every call reserves its bound in the ONE experiment ledger (`OC12_LEDGER`: the same file and format as
  `packages/photo-model/experiments/oc12/budget.ts`; experiment `D4b`, since it is the structure choice's sibling) before
  the call, and settles it after.
- It is refused when the 12 USD total or the experiment cap would pass.
- Reconcile with the invoice after the tests.

**Fallback.** On any failure the phone uses its rules; the AI is never required to finish a capture.

### 20.4 The armchair template

`armchair` (fit template; capture template id `armchair`): a bergère or club chair.
- **Parts:** four short legs (`leg`), a seat base (`seat`), one or more loose seat cushions (`cushion`), the back
  (`back`), two arms (`arm`).
- **Parameters, fitted to the points and the confirmed size:** leg height, seat height, seat thickness, cushion
  thickness, back height and thickness, back tilt, arm height, width and depth. Bounds follow typical bergères (seat
  height 0.38–0.50 m, arm height 0.55–0.75 m, leg height 0.05–0.25 m).
- **Materials by role:** the hint presets of `materials.ts` ("fabric", "leather", "wood" legs).
- **Tests:**
  - a synthetic bergère fitted within 1 cm, with no parameter saturated;
  - a four-leg chair fitted as an armchair saturates (template mismatch, as in §12.4).

### 20.5 Order of work and tests

- **(1) Server and AI** (AI Engineer):
  - the armchair template;
  - the recognise/guide prompts, schemas and strict parsers with recorded-format fixtures;
  - the coverage/stop rules as a pure TS module shared with the phone, tested on synthetic poses;
  - the route with gates, ledger and measured cost/latency (fake API in tests; no paid call in tests).
- **(2) Phone** (Mobile App Builder):
  - the AR measure lines with draggable ends and "Doğru" (Swift; pure maths host-tested);
  - the form without a template choice and with optional sizes;
  - the recognise line with "Onayla" / "Değiştir" and the no-template message;
  - the adaptive loop with rule fallback and auto-stop;
  - new held sentences tr/en.
- **Device:** the owner's next test (§20 checklist in the hand-off).

### 20.6 As built: server and AI (2026-11-26)

Nothing paid was run: every test uses a fake model transport; the real call has never been made. Cost and latency below are
bounds and the test's fake usage, not measurements.

**Armchair template** (`packages/photo-model/src/fit/templates.ts` `ARMCHAIR`; capture template `armchair` in
`CAPTURE_TEMPLATES`, `SKELETON_TEMPLATE` armchair → armchair, `STRUCTURE_ROLES` and the S5b-2 system text).
- Parts: `leg` ×4 (round), `seat` (the base), `cushion` (new role in `FIT_PART_ROLES`), `back` (a tilted slab, full width,
  its top rear edge the chair's rear), `arm` ×2 (boxes from the base's top to the arm height, from the front backwards).
- Fitted numbers and bounds: width 0.45–1.3, depth 0.45–1.2, height 0.6–1.3 (the back's top, i.e. §20.4's "back height"),
  legHeight 0.05–0.25, legRadius 0.008–0.035, seatHeight 0.38–0.50 (the cushion's top), baseTop 0.10–0.46 (the base's
  top), backThickness 0.05–0.30, backTilt −0.1–0.45 rad (slightly forward allowed so an upright back is not on a bound,
  §13.2's rule), armHeight 0.55–0.75, armWidth 0.04–0.30, armDepth 0.2–1.2.
- Deviation from §20.4: the seat (base) and cushion thicknesses are fitted through the three surface heights (legHeight,
  baseTop, seatHeight) and reported by `armchairThicknesses`; they are not numbers of their own. With the cushion's
  thickness as a number, a step of the seat height also moved the cushion's underside, and a start 5 cm off stopped in a
  false minimum (seat 9 cm high, RMS 26 mm). Held by constraints: base ≥ 3 cm, cushion ≥ 4 cm. Fixed, not fitted: legs
  3 cm in from the base's edges; the cushion's front 2 cm behind the base's front (this step makes the base's top
  visible).
- Materials: `FitTemplate.materialDefaults` (new, optional) gives the armchair fabric upholstery (seat, cushion, back,
  arm) and wooden legs when no hint names a preset; a hint still wins ("metal" legs, "deri" cushion). Other templates keep
  `materialFor`'s defaults.
- GLB: the builder keeps a turned square bar inside its box conservatively, which would move a back whose top rear edge is
  on the rear bound forward by half-thickness · (1 − cos tilt). `fitToGlb` gives the builder that much more depth
  (`fitSlabMargin`); the geometry and its bounds are unchanged.
- Tests (synthetic, ±3 mm, front half seen, back unseen), `boundSaturated` empty in each:
  - a bergère: every visible number within 3.8 mm (leg height the largest), RMS 1.72 mm, 410 evaluations;
  - one far from the starting numbers (legs 7 cm, back 26 cm thick leaning 22°, arms 72 cm high and 22 cm wide): within
    3.4 mm, tilt within 0.6 mrad, RMS 1.70 mm;
  - an upright club chair (tilt 0): within 4.7 mm, RMS 1.69 mm.
  The full-view and front-left-arc acceptance loops of S1 now include it (size within 0.4 mm). The arms' rear ends sit
  inside the back, so their length is not measured (69 mm off in one case) and not asserted. A four-leg chair fitted as an
  armchair saturates (legHeight, legRadius, backThickness, armHeight, armWidth).
- Test edits: `fit.test.ts` (TRUTH and RADIUS entries; the "templates" loop gives the armchair its own sizes, 35 cm wide
  being under its bounds), `blueprint.test.ts` (a declared size), `structure.test.ts` and `skeleton.test.ts` (the lists).

**The AI contract** (`packages/photo-model/src/fit/capture-ai.ts`, pure): prompts (`CAPTURE_AI_RECOGNISE_SYSTEM`,
`CAPTURE_AI_GUIDE_SYSTEM`, `captureAiRecogniseText`, `captureAiGuideText`), schemas (embedded in the system text), and
strict readers `parseCaptureAiRequest`, `parseRecognition`, `parseGuidance`, `parseCaptureAiAnswer` (the JSON object
read out of the text with `structureJsonOf`, as S5b-2). Unknown keys, values off the closed lists, repeated items, strings
over their caps or with control characters are refused whole. `next` is exactly one of `{side, reason}` or
`{part, reason}`, or null. Fixtures (hand-written, not model output): `__fixtures__/capture-ai-recognise.json`,
`capture-ai-guide.json`, `capture-ai.invalid.json`.

**The route** `POST /api/v1/vendor/product-captures/ai` (`apps/api/src/product-capture/product-capture-ai.*`, its own
module so the skeleton module stays free of AI). Multipart: `request` (JSON text ≤ 8 KB) and `images` (JPEG, each ≤ 1 MB,
long side ≤ 1024 px by sharp's header read; 1–2 for recognise, exactly 1 for guide).
- Order: the skeleton switch middleware (404) → JWT, role, tenant guards, throttles (30 a minute per account) → the AI gate
  (404 while `PRODUCT_CAPTURE_AI_TEST_ENABLED` is off; env.schema refuses it on in production and refuses it on without
  `OC12_LEDGER`; 403 `AI_NOT_OPEN` off `PRODUCT_CAPTURE_SUBMIT_TEST_USER_IDS`) → the OBJECT_CAPTURE consent (400) →
  multer → request and image checks (400) → reserve → call → settle.
- The stills are re-encoded upright with no metadata (sharp), so no EXIF place, time or device reaches the model (CLO
  (c): an incidental transfer of a product crop). The crop to the product itself is the phone's.
- The call: `claude-haiku-5-5`, `max_tokens` 300, `thinking: disabled`, effort low, no sampling parameters, no prefill;
  the stills first, then the text; no user id, depth or world map; SDK built as `ai.client.ts` does (explicit key and
  base URL, no retries), with a hard 8 s timer that aborts the request.
- Answers: 200 `{kind, answer, usd, ms}`; 502 `AI_INVALID_ANSWER` (outside the contract, no JSON, refusal, cut off);
  504 `AI_TIMEOUT`; 503 `AI_BUDGET`, `AI_UNAVAILABLE`; 400 `AI_REQUEST_INVALID`, `AI_IMAGE_COUNT`, `AI_IMAGE_INVALID`,
  `AI_IMAGE_TOO_LARGE`; 413 `PAYLOAD_TOO_LARGE` (over 1 MB, as the sibling routes).

**Cost and latency reporting.**
- Before the call the bound (stills × 1600 + 1500 input tokens, 300 output, at `aiCostMicroUsd`: 0.00046 USD for a guide,
  0.00062 USD for a two-still recognise) is written as spent in the ONE ledger (`OC12_LEDGER`, the format of
  `experiments/oc12/budget.ts`, experiment D4b). It is refused when D4b's 4 USD or the 12 USD total of all experiments
  would pass.
- After the call the actual cost from the usage replaces it; on a timeout or a lost connection the bound stays.
  `ledger.lock` is held only around each read-modify-write, with 20 retries of 25 ms; while an experiment script holds it
  for its run, calls get 503 `AI_BUDGET`.
- A note is `capture-ai-<random> <kind> <outcome> <ms> ms`: no user id, hint, still or answer. The server log line has the
  kind, the outcome, the ms and the USD only.
- `usd` in the response is the actual cost; `ms` is the model call's wall time. A spec reads the API's ledger back with
  budget.ts's own reader.

**Not done here.**
- The coverage/stop rules of §20.2 as a module shared from `@keyif/photo-model` (§20.5 (1)): not built on the server side.
- No real call has been made, so the image token estimate (800 per 768 px still) and Haiku 5.5's answer quality are
  unmeasured. The first paid device test measures them and is reconciled with the invoice.

## 21. Device test 3 (0e297abc, 2026-11-26) and capture flow v3: faces from the photo, turning the product, fusion

### 21.1 What the test showed

Diagnostics: the owner's file `diag-0046/2026-11-26.jsonl`, the 21:39–21:44 session.

**What worked.**
- The calls went through over XHR: 1 recognise (2.0 s, 0.000246 USD) and 7 guide calls (1.3–1.7 s, about 0.00016 USD
  each). The ledger shows 0.0014 USD.
- `skeleton?model=glb` answered 200 in 645 ms.
- All 9 stills were `stored`, and the screen never closed.
- The box locked at "Doğru" (0.439 × 0.572 × 0.94 m, after dragging all three axes).

**Problem 1: the product was turned, not walked around.**
- The owner turned the product by hand in a tight space, keeping the phone on the same side. The flow assumes a fixed
  product and a walking phone.
- Against the world-locked box, the azimuth stayed between −16° and +36°.
- 232 prompts: back 41, left 40, closer 38, right 35, `shoot_here` 8. 8 of 9 stills were labelled `manual` (from the
  20 s fallback).
- The card listed every side as not shot, even the `front` still. Its `unseen` comes from the server fit of a world-frame
  cloud, which smears the turned product.

**Problem 2: the recognise answer was `four_leg_chair` for a fabric bergère.**
- The prompt does describe `armchair` (`capture-ai.ts:140`).
- The request carried the confirmed width of 0.44 m, a dining-chair width.
- The answer's parts, confidence and reason are not in the diagnostics, so the cause is not proven.

**Problem 3: no preview button.** The model's GLB comes only for a done, matching fit (§12.4).

### 21.2 The face comes from the photo (owner)

**The answer of `guide`** gains these fields:
- `face`: `front | back | left | right | top | unknown`. This is the product's side the still mostly shows, named as by
  a person facing the product's front.
- `faceYawDeg`: −180…180, the angle of the camera around the product from its front, AI estimate.
- `faceConfidence`: 0–1.

**The answer of `recognise`** gains `faces`: one `{ face, faceYawDeg, faceConfidence }` per image sent.

**A still's label** (`frame.face`, manifest) is decided in this order:
1. the AI's face when `faceConfidence ≥ 0.6`;
2. else the phone's own estimate (21.3: in turn mode the product-frame azimuth, in walk mode the world azimuth to the
   locked box);
3. else `unknown`.

`target` stays for the plan; `manual` is no longer used for a view still, including the 20 s fallback.

**Coverage (§20.2)** counts sides by these labels. The phone's geometric test is a second signal: when it disagrees with
an AI label of confidence < 0.8, the still counts for neither side.

### 21.3 Two ways to shoot: walk or turn (owner)

**The choice.** At the start, after "Doğru": "Etrafında dolaşacağım" or "Ürünü çevireceğim". "İkisi" is the default:
either is accepted.

**Turn mode: the product's yaw is tracked.**
- At each still, the product's masked LiDAR points are projected on the floor plane and aligned to the first still's
  with a 2D ICP over yaw and translation.
- The ICP starts from the previous yaw and runs at most 30 iterations on a 2 cm grid.
- The result is accepted when the RMS is ≤ 2 cm, at least 60 % of points are inliers, and the step from the previous
  still is ≤ 120°. Otherwise the yaw is unknown for that still, and the AI's face decides.
- The camera's product-frame azimuth = world azimuth − product yaw. The locked box keeps its size; its yaw follows the
  product.

**Prompts.**
- Turn mode: "Ürünü sola çevir: sağ yanı henüz yok", "Ürünü bize arkasını dönecek kadar çevir: arkası henüz yok".
- İkisi: "Sağ yanı henüz yok: etrafından dolaş ya da ürünü sola çevir".
- Distance and height prompts are unchanged.
- The §20 hysteresis and the 20 s "Buradan çek" stay.

**The dial.** A small top-view dial shows the five sides (front, right, back, left, top). Each segment is filled when its
side is seen and outlined when it is still missing.

### 21.4 Server fusion (AI Engineer)

**Manifest v2 frames gain optional fields:**
- `face` and `faceConfidence` (21.2);
- `productYaw` (radians): the phone's turn-mode estimate, in the world frame, about +y through the locked box centre.
- Older manifests read as before.

**`skeletonResultOf`, before the cloud is made:**
- Each view frame's product points (masked, above the floor) are aligned to the first view frame's points by the same
  floor-plane 2D ICP (yaw + translation).
- The initial guess is the frame's `productYaw` when present, else 0, else the face's yaw.
- Acceptance is as in 21.3. A frame that does not align is left out and counted.

**The result and report** carry `alignedFrames` and `droppedFrames`. A capture with fewer than 3 aligned view frames
fails at `measured` with a reason.

**Unseen sides** come from the aligned cloud, as before. The labels the vendor sees are the AI's face labels when the
cloud is too thin to decide (coverage < 2 % of points on a face, but a sharp still labelled with that face exists). In
that case the side is "seen, geometry estimated", not "not shot".

### 21.5 The card says what was made (owner)

- **Title.** "Ölçülerinden şablon modeli kuruldu" plus the template and the still count, e.g. "Berjer şablonu, 9 kare".
  It never says "Modelin hazır". A line says that the AI named the product and guided the shots, and that the shape is
  the template fitted to the measured size: no generated 3D model.
- **The preview button "Gerçek ölçekte önizle" is always shown after a done result.**
  - With a model it opens the view.
  - Without one it is disabled, with the reason: "Şablon bu ölçülere uymadı: ekibimiz bakacak" for template mismatch,
    or "Önizleme için yeterli kare hizalanamadı".

### 21.6 Recognise: armchair

- **The prompt states the decision rule first:**
  - upholstered with padded arms → `armchair`;
  - `four_leg_chair` only for a chair without upholstered arms;
  - the measured size is a hint, never the deciding criterion (a bergère can be 45–90 cm wide).
- **Logging.** The answer's `template`, `parts`, `confidence` and the first 120 characters of `reason` go to the
  diagnostics line and the API's structured log (model text only, no user text, no image).
- **Measured on the next test:** whether the bergère is named `armchair`. If not, the logged reason shows why. "Değiştir"
  always lets the vendor correct it.

### 21.7 Order and tests

- **AI Engineer:**
  - the contract (`face`, `faceYawDeg`, `faceConfidence`, `faces`), the prompt rule, the logging;
  - the manifest's optional fields;
  - the server fusion ICP;
  - tests: synthetic turned-product captures aligned within 3° and 1 cm, a non-aligning frame dropped, an old manifest
    unchanged.
- **Mobile App Builder:**
  - the start choice and turn mode (Swift floor-plane ICP, host-tested on a synthetic turning sequence);
  - labels from faces, with the fallback and the 20 s labels;
  - coverage by labels; prompts; the dial; the card's wording and button;
  - diagnostics;
  - tests: a turning sequence where every side is labelled and the stop rule holds; the front still counted.
- **Then** Code Reviewer, then the owner's test 4.

### 21.8 As built: server and AI (2026-11-27)

Nothing paid was run: every test uses a fake model transport or synthetic depth. The numbers below are synthetic.

**The AI contract** (`packages/photo-model/src/fit/capture-ai.ts`; shared fixtures `capture-ai-recognise.json`,
`capture-ai-guide.json`, `capture-ai.invalid.json`, hand-written).
- `CAPTURE_FACES` (`capture.ts`) = `front | back | left | right | top | unknown`.
- `guide` answer: `face`, `faceYawDeg` and `faceConfidence` are required. The angle is a number from −180 to 180,
  inclusive, in the phone's azimuth sense: 0 front, +90 the product's right, −90 its left, ±180 the back. The confidence
  is 0–1.
- `recognise` answer: `faces` is required, with 1–2 entries, one per still in their order. Each entry has exactly
  `{face, faceYawDeg, faceConfidence}`, with the same rules as the guide's.
  - `parseRecognition(value, imageCount?)` and `parseCaptureAiAnswer(kind, text, imageCount?)` take the number of stills
    sent. The route passes it, so a wrong count is a 502 `AI_INVALID_ANSWER`.
  - A fixture case with `imageCount` is read with that count.
- The readers check types and ranges only. A face that disagrees with its angle is still read; the phone weighs it.
- Both system texts state the face convention in the same words: "named as by a person standing in front of the product
  and facing it ... 0 front, 90 right, -90 left, 180 back".
- The recognise text states §21.6's decision rule before the template list:
  - padded arms → `armchair`;
  - `four_leg_chair` only for a chair without upholstered arms;
  - the size is a hint; a bergère is 45–90 cm wide.
- The user text asks for "N faces entries".
- `CAPTURE_AI_TEXT_TOKEN_BOUND` is raised from 1500 to 2000. The longest recognise text is 5310 characters; the test
  bound is 6000. The reserved bound per call is now 0.00051 USD for a guide (was 0.00046) and 0.00067 USD for a
  two-still recognise (was 0.00062).

**Logging (§21.6; supersedes §20.6's "kind, outcome, ms, USD only").** Every answer gives one structured line,
`{event: 'capture_ai.answer', kind, outcome, ms, usd, ...}`, from `captureAiLogOf`.
- Recognise adds `template`, `parts`, `confidence`, `faces` (`face/yaw/confidence`) and the first 120 characters of
  `reason`.
- Guide adds `blurred`, `partsSeen`, `face`, `faceYawDeg`, `faceConfidence` and `next` (`side:x` or `part:x`). The guide
  reason is not logged.
- An invalid answer adds its `stop` reason.
- Never logged: a still, a hint, the product name or a user id. `reason` is model text, but the model may echo a hint.
- The phone already gets the whole parsed answer.

**Manifest v2 frames, optional** (`capture.ts`; fixture: frame 2 carries all three; 9 new invalid cases).
- An absent key stays absent in the parsed output. A key that is present must be valid; `null` is refused.
- `face`: one of `CAPTURE_FACES`. `bottom` is refused.
- `faceConfidence`: a finite number from 0 to 1, only with `face`. It is the AI's confidence; it is absent when the
  label is the phone's own.
- `productYaw`: any finite number, in radians, right-handed about +y like `box.yaw`. A product point p of the first still
  is at R_y(productYaw − productYaw₀)·(p − c) + c, where c is the box centre.
- The keys are allowed on any frame. The server uses only view frames.

**The fusion** (`fusion.ts`, `skeleton.ts`).
- A manifest is a v3 one when a view frame has `face` or `productYaw`. It is fused only when some view frame has a
  `productYaw`.
- A v3 walk (labels but no `productYaw`) keeps ARKit's world poses, and all of its frames count as aligned.
  - Measured: the synthetic cabinet's front and back stills share 0 % of the footprint. No ICP can align them, while
    ARKit already placed them.
  - Older manifests take the unchanged path and get none of the new keys. `skeleton-result.synthetic.json` is unchanged.
- The ICP follows §21.3 with these deviations:
  - **Outline cells only.** It pairs only the outline cells of the 2 cm floor cells (cells with an empty 4-neighbour),
    and the 60 % inliers (within 4 cm) and the RMS ≤ 2 cm are measured on those.
    - On all cells a footprint 29° off still had 78–84 % inliers and a 9 mm RMS, the same as at the true pose. On the
      outline it had 38–40 %. At 10° off the outline had 75 % inliers but a 22 mm RMS.
  - **Growing reference.** The reference is the first frame plus each frame already aligned.
  - **Guess without `productYaw`.** Such a frame starts from the previous aligned pose, not from 0.
  - Kept as specified: at most 30 iterations, the radius shrinking from 16 cm to 4 cm, the step ≤ 120° from the previous
    aligned yaw, and at least 20 cells.
  - **Phone pose kept.** A result within 1° and 1 cm of an accepted guess keeps the guess.
- The front of a fused cloud comes from the AI labels (front, right, back or left at ≥ 0.6 on a sharp still; each camera
  turned back by its face's angle). Without labels it comes from the first still's camera. The cameras' summed
  direction would point beside a product turned 0/70/150/230° in front of a phone that stayed.
- Fewer than 3 aligned frames fails at `measured`. `SkeletonRun.reason` says why (for example "2 view frames aligned, 3
  needed (2 left out)"), for the log only.

**The result.** It gains optional `alignedFrames` and `droppedFrames` (integers ≥ 0, on every v3 result) and
`estimatedSides` (on a done v3 result).
- A side goes to `estimatedSides` instead of `unseen` when the fit finds it thin and a view frame that was not left out
  has `face` = that side, `faceConfidence` ≥ 0.6 and `sharpness` ≥ 100. A frame without depth counts.
- `skeletonResultValue`: `estimatedSides` must be distinct sides, never `bottom`, and never also in `unseen`.
- Fixtures: `skeleton-result.json` gains the three keys; `skeleton-result.invalid.json` has 9 more cases; the new
  `skeleton-result.synthetic-turned.json` is the core output for the turned cabinet.

**Tests.** The synthetic setup: 256 × 192 depth, the phone fixed 1.5 m high and 1.1 m in front, the product turned
0/70/150/230° about its centre, the yaw guess off by 0/+8/−8/+8° and the box centre 3 cm off.

| Case | Yaw error | Worst footprint corner | Fitted size |
|---|---|---|---|
| Cabinet | 0.42 / 0.19 / 0.47° | 10.0 / 13.8 / 13.8 mm | 0.7965 × 0.3911 × 0.9000 m |
| Bergère (armchair template, no parameter on a bound) | 0.12 / 0.73 / 0.62° | 5.7 / 12.3 / 12.5 mm | 0.7552 × 0.7768 × 0.9500 m |

- With the exact yaw the guess is kept, and the bergère's fit residual is under 0.1 mm.
- A bench put where the product stood: 23 % inliers, left out.
- A still of a bed elsewhere: left out.
- Two such stills out of four: failed at measured (2/2).
- 10° turns without `productYaw` align; 70° turns do not.
- Test changes:
  - `capture-ai.test.ts`: the user text and the 2000-token bound.
  - The AI route spec: a one-face answer for one-still calls, and the log test rewritten for §21.6.
  - The skeleton route spec: the flat-wall tests use the manifest without the v3 keys, plus a new test where the v3
    manifest fails at measured.

**Not met / not done.**
- **Alignment is not within 1 cm.** It is within 15 mm, and that is the asserted bound. Started at the exact pose, the
  ICP settles 9–13 mm off because the far edge of the top is seen at a grazing angle and stops up to one depth row
  short. The yaw error stays under 1°.
- **Symmetric footprints.** Without a `productYaw`, a symmetric footprint (a rectangle under 180°) can lock onto the
  flipped pose.
- **No turn detection.** A turned product with no `productYaw` at all is read as a walk and smears, as in test 3.
  Detecting that from labels that contradict the cameras is not built.
- **No real data yet.** No real capture or paid call has been run. The phone's parsers must follow the rules above.

### 21.9 Review fixes (server, 2026-11-27)

Nothing paid was run. The numbers are synthetic: 256 × 192 depth of a cabinet (0.8 × 0.4 × 0.9 m) and a bergère.
Where this section and §21.8 differ, this section wins.

**The shared contract.** The phone writes exactly this; `capture.ts` reads it. In
`capture-manifest-v2.json`, frame 2 carries both new frame keys and `captureMode` is `both`. There are 12 new invalid
cases.
- `captureMode` (top level, optional): `"walk" | "turn" | "both"`. Absent stays absent; `null`, other strings and other
  casings are refused.
- `turnEpoch` (frame, optional): an integer ≥ 0. A new epoch starts whenever the phone's turn tracker restarts its
  reference: a retry, a new tap, a re-measure, a resume or an append. Absent means epoch 0 (the d5b6d433 phones). Negative,
  fractional, string and `null` values are refused.
- `productShift` (frame, optional): `[x, z]` in metres, two finite numbers. It is relative to the first still of the
  epoch. A product point p of that still is at R_y(productYaw)·(p − c) + c + (x, 0, z) in this still, where c is the box
  centre. A key that is present must be valid.
- `productYaw` is now relative to the first still of its epoch. The server does not assume the first value is 0: it
  takes each frame relative to the first usable still of its epoch.
- There are no rules across fields. Older manifests read as before. The manifest is not part of the OpenAPI, so nothing
  was regenerated.

**When a capture is fused (finding 2).**
- `walk` never fuses.
- `turn` always fuses.
- `both`, or no mode, fuses only on a real turn. A real turn means that in some epoch a used frame's `productYaw` is
  ≥ 5° from the epoch's first, or its `productShift` is ≥ 5 cm from the first's.
- Otherwise the untouched `productCloud` path runs, and every frame counts as aligned.
- Tests: a walk with `productYaw` 0 on frame 0 returns a run that `toEqual`s the run without the field, both with the
  mode absent and with `both`. Yaws under 5° are not a turn. `walk` with real yaws is not fused. A walk read in `turn`
  mode aligns on the identity, all 4 frames within 1 cm.

**The fusion (`fusion.ts`, rewritten; finding 1).** Three causes were measured.
- **Isolation.** The 2 cm voxel fill cut each top seen at a grazing angle, because its depth rows lie 2.7–4.4 cm apart.
  At h 1.3 m, d 1.4 m only 8 cm of the 40 cm top was kept.
  - Fix: each frame's product is now the set of pixels connected to the pixel nearest the image centre, with a step of
    at most max(4 cm, 3 % of depth).
  - The fused cloud is no longer isolated a second time.
- **The ICP.** Pairing outline-cell centroids drifted 20–60 mm even from the exact pose. It is now a floor-plane
  point-to-line ICP on edges only:
  - the floor lines of vertical faces, with their outward normal (turned towards the camera);
  - the silhouette rims of horizontal faces, used only where the next depth row is ≤ 1.5 cm away.
  - Pairs must face the same way (within 37°).
  - The first 8 iterations solve the yaw only, about the product's centre. Without this, a wrong early pair slid a frame
    up to 2 cm along a face that nothing else holds.
  - Damping keeps unconstrained directions where they started.
- **The gate.** It now checks free space instead of outline overlap. Each frame's points (2 cm voxels) are looked up in
  the depth maps of the frames already aligned, and theirs in its map (3 × 3 pixels, tolerance max(3 cm, 1.5 % of
  depth)).
  - Seen within the tolerance counts as consistent. Seen through counts as a violation. Hidden or outside the view is
    not counted.
  - A pose is accepted with ≥ 40 consistent points and ≤ 8 % violations.
  - A pose that nothing can check is accepted only if it is the phone's own pose (`productYaw`/`productShift`, else the
    identity), has ≤ 5 violations, and has ≥ 90 % of its points within the box's half-diagonal + 10 cm.

Measured gate counts for the 70° frame against the first, as consistent / violations / tested:

| Phone | True pose | +8° | +30° | Flip | Bench | Stool | Bed elsewhere |
|---|---|---|---|---|---|---|---|
| 0.9 m, 1.2 m | 3050/0/4086 | 1441/872 | 648/1553 | 144/0 | 216/2173/4933 | 31/1063/2733 | 0/0 (box check drops it) |
| 1.3 m, 1.4 m | 3817/0/4846 | 2339/857 | 1486/1620 | 1196/0 | 268/3226/5917 | 31/1383/2893 | 0/0 |
| 1.6 m, 1.8 m | 4586/0/5503 | 2825/966 | 1827/1759 | 1473/0 | 383/3469/6581 | 22/2214/3811 | 0/0 |

**Candidates.** Each frame tries the phone's pose, the identity (always), the previous aligned frame's pose and the pose
from its face label. Each is refined by the ICP.
- The phone's pose is kept while it passes the gate, unless the ICP's pose has clearly fewer violations (more than
  max(3, 0.5 % of tested)).
- Otherwise the passing candidate with the most overlap wins. Overlap only breaks ties, because it favours overlap over
  truth.

**The grid test.**
- Phone heights 0.9, 1.1, 1.3 and 1.6 m; distances 0.9, 1.2, 1.4 and 1.8 m; turn sets 0/70/150/230, 0/90/180/270 and
  30° steps. That is 48 `it.each` cells, each run with exact `productYaw` and with ±8° noise, with the labels a v3 phone
  writes.
- Every frame aligns in every cell. Before the fix, 24 of 96 cell runs aligned. The worst case is a 0.6° yaw error and
  a 15 mm corner miss (`fusion.test.ts`).
- At 0.9 m with 90° steps, no two views share a surface. Those frames pass only because the phone's pose is not
  contradicted.

**Epochs (finding 3).**
- Each epoch is aligned on its own first usable still, with guesses relative to that still.
- The epochs are then joined to the first epoch by the same ICP and gate, run over all their frames. The joins start from
  the identity and from the face labels' pose ±20°.
- A join must be verified. An epoch that does not join is left out (`reason: 'epoch'`).
- Tests:
  - A cabinet and a bergère resumed after a 150° turn: all frames align (< 2°, < 2 cm), and the result is done.
  - A bergère whose second epoch has no labels: only frames 3 and 4 are dropped (`epoch`); the result is done with 3
    aligned.
  - A bergère slid by up to 25 cm with `productShift` aligns.

**The 180° flip (finding 4, server part).**
- After choosing a pose, the frame is tested against the pose turned 180°, and against any other passing candidate more
  than 90° away.
- If one of those passes with a violation share within 2 points of the chosen pose's, the frame is ambiguous. The AI
  face label decides: the candidate nearer the label's pose wins. A frame without a trusted label is dropped
  (`ambiguous`).
- The face yaw comes from the frame's `face` mapped by `FACE_YAW_DEG` (confidence ≥ 0.6, sharpness ≥ 100). The manifest
  has no `faceYawDeg`.
- Test: the cabinet turned 0/90/180/270 aligns correctly with labels. Without labels, frames 1–3 are dropped as
  `ambiguous`.

**Other changes.**
- The comment in `product-capture-ai.service.ts` now says "1600 each + 2000" instead of "+ 1500".
- The route spec's older manifest also strips `captureMode`, `turnEpoch` and `productShift`.
- The test "70° steps without productYaw do not align" now holds only without labels. With labels, the face candidate
  aligns them.

**Time.** A 12-frame fused skeleton run takes 0.56–0.93 s (synthetic, M-series laptop). The old fusion was not timed.

**Not met / gaps.**
- A 180°-symmetric product with no trusted label loses its turned frames. This follows the brief, but such a capture
  can now fail at measured.
- The face yaw has 90° steps, because the manifest has no `faceYawDeg`.
- The box-circle check assumes the product stays near the locked box. A product slid out of it, with nothing to check
  its pose, is dropped.
- No real or noisy depth has been tried; every threshold was set on exact synthetic depth.

### 21.10 Review round 2 as built

The locked box supplies a circle with the footprint's half-diagonal plus 10 cm and a ceiling 10 cm above the box height. Each still seeds its pixel component nearest the projected box centre, inside that volume. A still with too few product samples is dropped as `points`. The flood crosses a depth step over 2 cm only when a neighbouring pixel supports the slope, so it follows a grazing surface and avoids jumping a small gap to a wall. Without a box the seed still follows the image centre. Synthetic tests aim above and beside a cabinet with a wall 1 m behind it, and place a wall 2.5 cm behind the cabinet.

A verified candidate takes precedence over an unverified prior. An unchecked prior needs positive depth agreement, at most five violations and support inside the box. A verified quarter- or half-turn alternative contradicts it and drops the frame as `ambiguous`. When both orientations independently pass and the rival is within 10° and 3 cm of a half-turn about the product centre, the unlabelled frame can keep its phone or ARKit prior for size. It supplies no front direction. A trusted face can choose between plausible orientations when the label's angular advantage exceeds 2°.

The depth gate counts agreement within the larger of 3 cm and 1.5% of depth. A violation needs at least five valid neighbouring pixels and all valid pixels farther than 1.5 times that tolerance. The verified gate still needs 40 agreements and at most 8% violations among agreements and violations. The tighter band can distinguish two passing variants of a phone pose. A half-turn rival is ambiguous within the larger of 3 percentage points and half the chosen pose's violation share. Internal worker replies carry per-frame candidate, gate counts and drop reason for the API log. The public result and test submission gate are unchanged.

The table checks raw poses for the 70° still against the reference at a phone height of 0.9 m and distance of 1.2 m. Each entry gives consistent / violations / tested and the violation share. Noise is seeded iid Gaussian depth noise (seed 1 for this table). The replacements are a 1.4 × 0.6 × 0.5 m bench and a 0.38 × 0.38 × 0.5 m stool (width × depth × height).

| σ | True | +8° | −8° | Bench | Stool |
|---|---|---|---|---|---|
| 0 cm | 3050/0/4086 (0.0%) | 1141/599/4086 (34.4%) | 1441/583/4086 (28.8%) | 214/1190/3846 (84.8%) | 790/624/2909 (44.1%) |
| 1 cm | 3435/196/5801 (5.4%) | 1783/717/5801 (28.7%) | 2435/593/5801 (19.6%) | 398/989/4921 (71.3%) | 997/915/4200 (47.9%) |
| 2 cm | 2434/521/6090 (17.6%) | 1564/724/6090 (31.6%) | 2503/592/6090 (19.1%) | 484/682/4299 (58.5%) | 878/904/4313 (50.7%) |

At σ = 1 cm, all four true poses align in 18/18 synthetic sequences at distances of 1.2 m and 1.4 m. At 0.9 m distance every noisy sequence dropped at least one frame. At σ = 2 cm, every sequence also dropped at least one frame at each tested distance. Device depth remains unmeasured.

The noisy bergère exposed a reversed quarter-turn in the fit's front selection when its footprint axes were exchanged. The corrected sign keeps the chosen front pointing along +z. All five 1 cm noise seeds match with residual RMS below 25 mm using the connected per-still samples.

Epochs are keyed by `(segment, turnEpoch)`. If any still in the manifest has an epoch, every unstamped still gets its own group. An epoch anchors at its first usable still with `productYaw`, or its first usable still when none has a yaw. Optional `turnPivot: [x, z]` is the finite world floor point used by that still's phone pose. Optional `turnUnresolved: true` signals that tracking failed or was ambiguous. In explicit `both`, an unresolved depth still after its epoch's reference also activates fusion, alongside the 5° and 5 cm motion triggers. A symmetric walk can keep verified identity poses even when the tracker reports unresolved.

## 22. Device test 4 (e14fd19b, 2026-11-28) and the waves of fixes

### 22.1 What the test showed (research turn, evidence in the turn report)

- Product: beige leather dining chair, no arms; recognise `four_leg_chair` (right). Mode "turn"; 8 stills; 7 AI calls,
  0.00152 USD.
- Faces: by the contract (`capture-ai.ts` FACE_LINES: named as by a person in front of the product facing it) stills 5, 6
  and 8 show the right side; the AI said `left` on all six side views, never `right` (3 of 6 wrong under either rule). The
  phone's turn prompt (`guidedController.ts` turnLine) is right by the contract, but its words do not say whose left.
- Phone turn tracking: 5 of 8 stills unresolved, the 2 accepted ones false (−5.7° for about +99°, 0° for about −95°): the
  chair's top-view footprint is near-square (the seat dominates), starts are scored at zero shift.
- Server: frames 0, 5, 7 fused; the back still (AI `back` 0.95) dropped at the gate (4 consistent points), so the card said
  "Arkası çekilmedi"; the wrong side labels put the fused front 135° off, so four_leg_chair did not fit.
- Width: the box takes 2–98 % extents of all points pooled over height (`ProductCaptureMath.swift` productCaptureBox): the
  narrow dense backrest (54 % of points, 33–38 cm) trims the widest band (seat front edge 43–45 cm): 38.8 cm. The lines start
  at the floor corner; dragging one end moves the centre (−0.137 → −0.098).
- "Bu çekime yeni kare eklenemedi": a capture finished in one go never writes `world.map` (only paused/interrupted do),
  so the append refuses NOT_FOUND; the screen's catch drops the code.
- "Gerçek ölçekte önizle": no model (template mismatch, 283-byte answer); the disabled secondary button looks enabled.
- The material-hint field is covered by the keyboard (`Screen` has no keyboard inset).

### 22.2 Owner decisions (2026-11-28)

1. Wave 1 now. 2. Left/right is not asked of the model: it says front/back/side and where the front edge points in the
   image; code works out the face; phone and server ship together. 3. Try the new prompt on these 8 crops on Haiku
   (~0.002 USD, through the ledger), report before/after. 4. End-of-capture review: Haiku + thinking first; before Opus,
   measure and ask. 5. The button is "Modeli döndür" for now; no preview when the template does not fit (§12.4 unchanged);
   real AR (USDZ) in wave 4. 6. The symmetric-footprint safe default stays. Order: wave 1 → wave 2 (measurement first) →
   wave 3 → wave 4; each wave: spec, specialist agents, independent Code Reviewer, all tests and the iOS build, commit; no
   push. The owner installs the build after waves 1+2.

### 22.3 Wave 1 (no paid calls)

Who does what, and why:
- **Mobile App Builder (native)**: W1.1 native, W1.6, W1.7. They are Swift/ARKit code in
  `apps/mobile/modules/capabilities/ios/` with host tests; a mobile specialist owns that module.
- **Mobile App Builder (JS)**: W1.2, W1.3, W1.4, W1.5 card. React Native screens, the card logic and i18n in
  `apps/mobile/src/`; a second instance so the two file sets stay disjoint.
- **AI Engineer (server)**: W1.5 `droppedSides`. It is derived from the fusion's dropped frames and the face labels in
  `packages/photo-model/src/fit/skeleton.ts`, the AI/fusion engineer's code.
- **Code Reviewer**: independent review of the whole wave's diff.

**W1.1 The appended still (native).** At the finish (`end()` with `.finished`) the world map is fetched like a pause (the
same 1.5 s cap) and written before the manifest; without one the capture still finishes. The append path writes one
diagnostics line `{event: "append", ok, code?}`. A host test finishes a capture without a pre-seeded map and appends to
it; the append draft (`box: null`) must be resumable (`productCaptureResume`, the draft parser). Privacy (CLO limits): the
map stays on the phone (never in the skeleton or submit files, `ProductDepthCaptureStore` list), and goes with the
capture's delete and prune; a test asserts both.

**W1.2 The reason is shown (JS).** The append catch keeps the code and shows a line per code: NOT_FOUND "Bu çekime ek kare
eklenemiyor: AR haritası kaydedilmemiş. Eksik yanı da çekerek yeni bir çekim başlat."; BUSY "Çekim şu an kaydediliyor;
birkaç saniye sonra yeniden dene."; any other "Ek kare eklenemedi (<KOD>)." (en equivalents).

**W1.3 The keyboard (JS).** `Screen` gets an opt-in prop that sets `automaticallyAdjustKeyboardInsets` on its ScrollView
(the `StairEditor.tsx` pattern; not global, `auth/register/vendor.tsx` already has a KeyboardAvoidingView); the capture form
uses it. Device check in the owner's test.

**W1.4 The button (JS).** "Gerçek ölçekte önizle" becomes "Modeli döndür" (en "Rotate the model") wherever it names the
SVG turntable. A disabled secondary `Button` looks disabled (reduced opacity, `accessibilityState.disabled`); its reason
stays next to it. Too few aligned stills (`alignedFrames` < 3) is said before the mismatch reason. A mismatch still shows
no model (§12.4).

**W1.5 Shot but not measured (server + JS).** Optional `SkeletonResult.droppedSides: SkeletonSide[]`: the sides in
`unseen` that a dropped view frame's face label names with `faceConfidence` ≥ 0.9, in wave 1 only `front` and `back`
(left/right labels are not trusted until wave 2). Subset of `unseen`, disjoint from `estimatedSides`, never `bottom`/`top`;
both strict parsers (server `skeletonResultValue`, phone `parseSkeletonResult`) and the shared fixtures. The card: such a
side reads "çekildi, ölçüye katılamadı" (never "çekilmedi"), and the one request never asks for it; with `alignedFrames`
and `droppedFrames` it adds "N karenin M'si ölçüye katıldı".

**W1.6 Width from the widest band; centred drag (native).** `productCaptureBox` keeps the pooled rectangle's yaw, then
takes 2–98 % extents per 5 cm height band from 0.10 m up (a band needs at least max(30, 3 % of the points)); width and
depth are each max(the largest band's, the pooled 2–98 % extent), so the rule only widens (coordinator, after the
native agent's face-only probe gave a depth near 0), the centre along each axis that winning extent's mid. The width and depth lines are drawn at
their band's height. Dragging an end changes the size about the fixed centre. Host tests on a synthetic chair (a dense
33 cm backrest, a 45 cm seat edge band, thin legs): width 0.45 ± 0.01. The turn and fusion tests are re-run (the lock
centre is the pivot and the clip circle).

**W1.7 The live turn log (native).** Live turn alignments write a throttled diagnostics line `{event: "turnLive", yaw,
accepted, ambiguous, inliers, outline, iterations, shift}`: at most one per second, plus one on any change of accepted or
ambiguous.

Acceptance: a named test (or log line) for each of W1.1–W1.7; all unit suites, the host tests and the iOS build green.

### 22.4 Wave 1 as built (server)

W1.5 `droppedSides` (`packages/photo-model/src/fit/skeleton.ts`). Nothing paid was run, and the tests are synthetic.

- **Who emits it.** Only a done fused run, and only when the list is not empty. Without a fusion nothing is dropped, so the key is absent. A failed run has `unseen: []`, so it is absent there too.
- **What it holds.** The final `unseen` (after the estimated sides are taken out), filtered to `SKELETON_DROPPED_FACES` (`front`, `back`) that some frame in `fusion.dropped` names. That frame must have `faceConfidence` ≥ `SKELETON_DROPPED_FACE_CONFIDENCE` (0.9; a missing value does not count) and `sharpness` ≥ `SKELETON_MIN_SHARPNESS`.
- **What counts as dropped.** A frame past the pixel cap, or one without depth, never entered the fusion and does not count. Every fusion drop reason counts (`gate`, `ambiguous`, `points`, `epoch`).
- **Order.** The list follows `unseen`, which keeps `SIDES` order (front, back, left, right, top), so it is unique and a subset of `unseen`. Because `estimatedSides` is disjoint from `unseen`, the two lists are disjoint too.
- **The reader** (`skeletonResultValue`) checks only what a valid result must satisfy:
  - It refuses `null`, a non-list, unknown or duplicate sides, `top`, `bottom`, and any side not in `unseen`. That last rule also refuses a side that is in `estimatedSides`.
  - It accepts `[]`, `left`/`right` and any order. This lets the wave-2 server add the side faces without breaking a wave-1 phone. The test `§22.3 W1.5: droppedSides is optional` pins this. The phone parser should follow the same rules.
- **Fixtures.** `skeleton-result.json` gains `"droppedSides": ["back"]`; its `unseen` is `["right","back"]`. `skeleton-result.invalid.json` has 8 new cases. `skeleton-result.synthetic-turned.json` is unchanged: nothing there is dropped.
- **Tests** (`fusion.test.ts`):
  - **Setup.** A cabinet turned 0/50/180/310°. The back still (labelled `back`) is left out at the gate (`[[2, 'gate']]`), because a bench stands where the cabinet stood. This stands in for device test 4's back view, which shared too little with the first still. The synthetic cabinet's real back still is not dropped: it aligned with the exact `productYaw`, with no `productYaw`, and 60° off.
  - **Results.** `droppedSides` is `['back']` at confidence 0.95 and at exactly 0.9, and `back` is in `unseen`. The key is absent at confidence 0.89 and 0.6, at sharpness 99, for a dropped still labelled `right` (turns 0/60/180/270) or `left` (0/300/180/90) at 0.95 while that side is unseen, and for a dropped still labelled with a side that was measured.
- **API.** The route returns the run's result object unchanged (`run-skeleton-in-thread.ts`). The OpenAPI describes it only in text, so `apps/api` is unchanged and the api-client check produced no diff.

### 22.5 Wave 2: the face from the front edge, measured first

Who does what, and why:
- **AI Engineer**: W2.0 and W2.1. The prompt, the strict parsers, the face rule and the paid measurement are the capture
  AI's code (`packages/photo-model/src/fit/capture-ai.ts`, the experiments, `apps/api/src/product-capture/`).
- **Mobile App Builder**: W2.2–W2.4. Wording, the guide's visible state and the repeat-face line live in the phone's
  controller, screen and i18n.
- **Code Reviewer**: independent review of the wave's diff.

**W2.0 The measurement (owner decision 3; first).** `experiments/oc12/d6-face-eval.ts`:
- Crops: rebuilt from a capture folder's jpg + mask as the phone does (mask box + 10 %, 768 px long side, the upright turn
  of `productCaptureUprightTurns`); never committed (the owner's photos); outputs under the git-ignored
  `oc12-experiments-out/`.
- "Before": the answers recorded in device test 4 (manifest `face`/`faceConfidence`, diagnostics `ai`); no new call.
- "After": one guide call per still with the W2.1 prompt on `claude-haiku-5-5`, the same parameters as the route; a new
  ledger experiment `D6` (cap 0.05 USD), each call reserved before and settled after in the ONE ledger; `--dry-run` sends
  nothing and prints the request sizes. The API key is read from the environment only; without it the command refuses.
- Ground truth (from the photos and the depth-derived turn, not from any AI answer; the contract names a side as a person
  in front of the product facing it):

  | Still | View | Front edge in the upright image | Face |
  |---|---|---|---|
  | 1 | front | toward the camera | front |
  | 2 | side | right | left |
  | 3 | side | right | left |
  | 4 | back (three-quarter) | away | back |
  | 5 | side | left | right |
  | 6 | side (three-quarter) | left | right |
  | 7 | side | right | left |
  | 8 | side | left | right |

- Report: counts before/after per still (6 side views, one run: no percentages), cost and latency per call.

**W2.1 The contract (server + phone together, owner decision 2).** The model no longer says left or right. Guide and
recognise answer `view` (front | back | side | top | unknown) and `frontEdge` (where the product's front points in the
upright image: left | right | toward | away | unknown) with `faceConfidence`. Code works out `face` and `faceYawDeg`: front
→ front 0; back → back 180; side + front edge right → left −90; side + front edge left → right +90; top → top; anything
else → unknown (no label). The route returns the computed `face`/`faceYawDeg`/`faceConfidence` in the same shape as today,
so the manifest and the coverage keep their vocabulary; the raw `view`/`frontEdge` ride along for the diagnostics. The
earlier-stills text summary lists each still's computed face, not the model's words. Strict parsers and fixtures on both
sides; the comment "+90 the product's right" in `capture-ai.ts` is corrected to the contract's rule.

**W2.2 Whose left (phone).** "Ürünü sola çevir" becomes "Ürünü çevir: önü senin soluna baksın" (and "…sağına baksın");
the lower-case forms the same. As built, the action is chosen by the side asked (`turnAction`), which also covers the
back half and agrees with the contract (review round). The W2.3 lines show only in turn and "İkisi" modes and never
replace a safety, tracking or "stored" prompt; walk mode is unchanged.

**W2.3 A mind at work (phone).** While a guide call is out the line shows "Yapay zekâ bakıyor…"; after it, a closed
vocabulary line from the computed face and the next missing side: "Gördüğüm: sol yan (%85) · Sırada: sağ yan" (never the
model's English reason).

**W2.4 This face is done (phone).** A sharp still whose computed face is already covered says "Sol yan zaten var; önü
senin soluna baksın" (the turn that brings the next missing side, here the right; review round: the earlier example
had the direction wrong). Only in turn mode ("İkisi" adds "etrafından dolaş ya da"), only for horizontal sides, only for
the latest still, and never over a safety or tracking prompt.

Acceptance: W2.0's report; parser and face-rule tests (every view × front edge); the phone's lines tested; all suites and
the iOS build green.

### 22.6 D6 harness review fixes (wave 2 Code Review, Router expert; no paid call)

`packages/photo-model/experiments/oc12/{d6-face-eval.ts,budget.ts}`, the API's cap table, tests with fakes only.

- **The ledger.** A paid D6 run takes the ledger from `OC12_LEDGER` only. The API's rule applies (`env.schema.ts`):
  an absolute path ending in `/ledger.json`, checked on the raw value. The file must already exist (the test stack's
  ledger), so a paid run never starts a second, empty ledger in this checkout. Otherwise the run is refused before any
  file, lock or call (`requireLedgerFile`). The budget line prints the path. A dry run needs none of this and writes no
  ledger.
- **Caps.** D6 is in both tables (`budget.ts` and `apps/api/.../product-capture-ai.ledger.ts`), now at **0.01 USD** in
  both. A test asserts the two tables are equal, because an API table without D6 refuses the whole ledger once a D6 row
  exists. New: a run cap `D6_RUN_CAP_USD` = 0.005, checked as calls × bound before the first call. `D6_MAX_CALLS` = 8
  refuses a capture with more than 8 view stills (dry run too).
- **No retries.** The SDK client and each call have `maxRetries: 0`, and each still is sent once. A failed call keeps its
  bound and stops the run. The error names `--from-still N`, which resumes at view still N. The stills before N are not
  sent again: their answers are carried over from `report.json` in `--out` (only from a paid report of the same capture).
  Their requests are unchanged because `sidesSeen`/`partsSeen` still come from all earlier stills. N must name a view
  still; anything else, NaN included, is refused. The resumed run logs how many earlier answers it carried over. Resume into the
  same `--out`, with no dry run in between: a dry run rewrites `report.json`, which would leave nothing to carry over.
- **Confounds**, stated in the `report.md` header. They affect `next`, not `view` / `frontEdge` (so not the face):
  `sidesSeen` comes from the old recorded labels (never `right`, three stills wrongly `left`); still 1's `partsSeen`
  includes recognise's template parts; stills 0–1 are sent as guide calls, so recognise is not measured.
- **Money.** The bound is 0.00051 USD a call (`captureAiBoundUsd(1)`) and 8 × 0.00051 = 0.00408 USD a run, within the
  0.005 run cap and the 0.01 D6 cap. The expected actual cost, from device test 4's recorded guide calls (mean 0.0002015
  USD a call), is about 8 × 0.0002015 ≈ 0.0016 USD.
- **Dry run** on device test 4 (c6854292), with `OC12_LEDGER` unset: 8 stills, nothing sent, no ledger written.


## 23. Device test 5 (f85451d9, 2026-11-28): root causes and the observing-capture design

Research and architecture only, in `OC-12-device-test-5-design.md`: corrected facts (the chair turned, the phone stood; one
AI_INVALID_ANSWER, not three; the server read 12 of 21 stills), root causes per finding, verdicts on the options (a)–(g), phases P1–P4
with replay gates on t4/t5, the vendor-facing lines without numbers, assumptions and the owner's decisions. No code follows until the
owner decides.

Owner decisions (2026-11-28) and the P1 + P1b spec: `OC-12-device-test-5-design.md` §9–§10. Tape measure 50 × 60 × 101 cm.

### 22.7 P1 server as built (§23, `OC-12-device-test-5-design.md` §10 P1.7–P1.9; no paid call)

**P1.7 `bottom`.** `CAPTURE_AI_VIEWS` is `front, back, side, top, bottom, unknown`; both prompts say "bottom (the underside, seen from
below)". `captureAiFaceOf`: bottom → face `bottom`, `faceYawDeg` 0, whatever the front edge says; the rest of the rule is unchanged (the
face test now covers all 6 × 5 combinations). `CAPTURE_FACES` (capture.ts) gains `bottom`, so the manifest's `face` reader takes it and
the route's OpenAPI `face` enum lists it (`packages/api-client/openapi.json` and `src/schema.d.ts` regenerated: two enum entries and two
type unions, nothing else). The route's answer keeps its keys. Shared fixtures: in `capture-ai.invalid.json` the model-shape "a view
of bottom" cases and the route-shape "a face of bottom" cases (recognise and guide), and in `capture-manifest-v2.invalid.json` the
"bottom as a face" case, are removed, as all are now valid; the phone's parsers accept `bottom` (Mobile App Builder, same wave). The
skeleton route's spec checks that `failedReason` reaches the response.

**P1.8 The route.**
- A refused answer logs `rule` (a closed code, `CAPTURE_AI_REFUSAL_RULES`: `json`, `keys`, `product`, `reason`, `parts`, `template`,
  `confidence`, `faces_count`, `faces_entry`, `blurred`, `parts_seen`, `view`, `next_not_object`, `next_reason`, `next_shape`; `stop` when
  the model did not end its turn) and `keys`: the answer object's top-level keys and `next.<key>`. A key of either schema (or the old
  `face`/`faceYawDeg`) is logged as it is; any other key as `?`, because a made-up key could carry the seller's text. No value is logged.
  The readers now return the first failed rule internally (`checkRecognition`/`checkGuidance`); `captureAiRefusalOf` exposes it.
- `captureAiMessageBody` sends `system` as one text block with `cache_control: {type: 'ephemeral'}` (five-minute cache). SDK 1.3.0's
  `TextBlockParam` has `cache_control`; `system` accepts `Array<TextBlockParam>`. Only the system prefix is cached, never the stills or
  the user text. Haiku 5.5's minimum cacheable prefix is 512 tokens; the system texts are 3802 (recognise) and 2930 (guide) characters,
  estimated above it (not counted: no network call was made). The client already maps `cache_read_input_tokens` /
  `cache_creation_input_tokens` into `AiUsage`, and `aiCostMicroUsd` prices them (Haiku 5.5: write 0.125, read 0.01 USD/M); a route spec
  checks both against the ledger. The D6 harness uses the same body, so it caches too (it already reads the cache fields).
- `next.reason` over 120 characters is cut to 120 (trimmed, no half surrogate pair), not refused. Everything else stays strict: an empty,
  blank, multi-line or bidi-control reason, an extra key, or both side and part are still refused; recognise's 200-character `reason`
  is still refused when over. The model-shape "next reason over 120 characters" case is removed from `guideModel`; the route-shape case
  stays (the route never sends one).

**P1.9 `failedReason`.** `SkeletonResult.failedReason?: 'too_few_aligned' | 'no_depth' | 'template_mismatch' | 'other'`
(`SKELETON_FAILED_REASONS`), only with `stage: 'failed'`; every failed run of this server has one. Where: no view frame with depth →
`no_depth`; a fusion with fewer than `SKELETON_MIN_ALIGNED_FRAMES` aligned, or an unfused v3 capture with fewer view frames with depth
→ `too_few_aligned`; the fit threw → `template_mismatch` (at `parts`); the cloud could not be made, fewer than 200 product points, no
extent, a result outside the contract → `other`. `skeletonResultValue` refuses it on a run that is not failed, an unknown code, null or
a non-string. Shared fixtures: `skeleton-result.failed.json` (new, one valid failed result shaped like test 5: 2 aligned, 10 dropped)
and four new cases in `skeleton-result.invalid.json`. The skeleton route has no response schema in OpenAPI (description only), so
`failedReason` changes no generated file.

**Not changed, noted.** `captureAiBoundUsd` still prices the 2000 text tokens at the input rate. With caching, a cache write costs
1.25× on the system tokens: the theoretical worst case of one 1024 px still (1600 tokens) + 2000 written text tokens + 300 output is
0.000560 USD against the 0.000510 bound; a measured-size call (≈ 800 + ≈ 1000 + 87) stays far under it. Raising the bound would change
`D6_BOUND_USD` (an equality is tested), so it is left for a decision.

**Code Review of the P1 wave, server findings (2026-11-28; AI Engineer; no paid call).**
- **M7, note only (bound unchanged, pending the owner).** With `cache_control` on the system block, a cache write is priced at
  1.25× the input rate, while `captureAiBoundUsd` still prices the 2000 text tokens as plain input. In theory one 1024 px still
  (1600 tokens) + 2000 written text tokens + 300 output costs about 0.000560 USD per call against the reserved 0.000510 USD bound
  (≈ 0.000050 USD over). The ledger is not wrong by it: `settle` books the call's actual cost from its usage (`aiCostMicroUsd` prices
  `cacheWriteTokens` and `cacheReadTokens`), replacing the bound, and only a failed call or an unreadable usage keeps the bound. What
  the gap allows is a cap overshoot of at most that difference per in-flight call, because the cap is checked at `reserve` and not
  again at `settle`. A measured-size call (≈ 800 + ≈ 1000 + 87 tokens) stays far under the bound. Raising the bound changes
  `D6_BOUND_USD` (an equality is tested), so it is left unchanged until the owner decides.
- **M2.** `parseCaptureManifest` now reads the phone's optional `droppedRequests` by the phone's rule (`depthCapture.ts`
  `headerOf`; `ProductDepthCaptureStore.swift` writes it only when not empty): absent stays absent; a present key must be a list of
  distinct `CAPTURE_SIDES` (null, a non-list, a repeated or unknown side refused; an empty list is read, as the phone's reader reads
  it). It is kept on `CaptureManifest.droppedRequests` and is never merged into `declaredUnseen`. Shared fixtures: the valid
  `capture-manifest-v2.json` carries `"droppedRequests": ["bottom", "left"]`; `capture-manifest-v2.invalid.json` gains eight cases
  (null, a string, an object, a repeated side, an unknown side, a target, a number, a null item). The phone's reader keeps the key, so
  its "returns the fixture unchanged" test and the invalid list read the same.
- **M6.** The start-up error for a capture model setting that is not usable now reads "Not an approved priced model: <setting
  names>" (Sonnet 5.5 is priced but not approved); it still names the settings only, never their values.
- **Fail-closed spec.** `ai.client.spec.ts`: every capture feature configured with `claude-sonnet-5-5` is refused with
  `AI_MODEL_UNPRICED` before the SDK is constructed or called, before a lease, a ceiling read, a reserve or a ledger row.

### 22.8 P2 server as built (`OC-12-device-test-5-design.md` §12 P2.2, P2.4 and the cache-write bound; no paid call, no network)

**P2.4 All stills read.** `skeletonResultOf` no longer takes the first view frames with depth in capture order. When their pixels
fit `SKELETON_MAX_PROJECTED_PIXELS` (12 × 256 × 192, unchanged), all are read; otherwise `skeletonFramesSelected` keeps the first (the
fusion's reference) and then greedily the frame whose camera direction about the box is farthest (great-circle angle over azimuth
and elevation) from every frame chosen so far, among those that still fit, until none fits; ties go to the earlier frame; the
chosen frames keep capture order. A frame's pose (`framePosesOf`): the centre is its `turnPivot`, else the locked box centre, else
the mean look-at point (camera + forward × the median central depth), moved by `productShift`; the azimuth is a trusted AI face's
angle when the still has one (in turn mode the phone stays and only the label knows the side, device test 5 §1), otherwise the
camera's floor angle less its `productYaw`, relative to the first frame's, plus the first frame's label angle (0 without one);
the elevation is above the centre's height. `SkeletonRun.framesRead` lists the manifest indices read. `skeletonFramesWithin` stays
(exported, tested) but the route no longer uses it. Tests: all read when they fit; a device-test-5-shaped list of 21 poses (six
near-identical views from behind at 5–10) gives 12, the first kept, at most two of 5–10, the sides and in-between angles in; a
still 15 is NOT guaranteed there: with still 0 already a front view, the front still 15 is a near-duplicate of the reference and
farthest-point may leave it out (the reference already holds the front; a separate test with still 0 from behind reads 15); a
capped pick takes the opposite view before the next near-duplicate and skips a frame too large for the rest; a synthetic route run
of 60 frames whose first 50 are from behind reads the last front/side views (48 used, as before) and the front is not unseen.

**P2.2 The front from depth.** On a fused run and only for `four_leg_chair`, `cantilever_chair` and `armchair`
(`SKELETON_DEPTH_FRONT_TEMPLATES`; `box_cabinet` untouched), `depthFront` reads the fused cloud (all aligned frames, in the
reference still's placement): the height is the 98th percentile above the floor; the high band (> 0.62 of it) gives the backrest's
floor-plane normal by PCA (the smaller eigenvector of the x/z covariance), signed towards the seat band's (0.30–0.50) centroid. When
the high band is not elongated (smaller variance > 0.35 of the larger: an armchair's arms reach into it; the synthetic bergère
does), the backrest-centroid → seat-centroid direction is used instead (`method: 'centroid'`, the §1 measure). No depth front
(the seat "not seen") when the high band has < 100 points, the seat band < 150, or the seat centroid lies < 5 cm in front of the
backrest's along the normal. Where the labels' fused front (`fusedFront`: the AI faces, else the first camera) and the depth front
are more than 45° apart and the depth front exists, the depth front turns the cloud; otherwise the labels' front does, as before.
`SkeletonRun.front` and `Fusion.front` record `source` (`ai`, `camera` or `depth`), both angles and their difference; the skeleton
thread passes it (`fusionFront`) and the route logs it in `capture_skeleton.fusion` as `front` (never sent to the vendor; the
`SkeletonResult` contract is unchanged). Not applied to the unfused (walk) path, whose front stays the cameras' (`toProductFrame`).
Synthetic tests (phone fixed, product turned 135° before the first still, then 70° steps, every label wrong by 135°): the bergère
(armchair, centroid method) and a four-leg chair (PCA) both get depth 134–135° against the truth 135° (labels 6.5°, 128° apart),
source `depth`, and the bergère then fits with rms ≈ 0 and its 16 cm back slab at the back; with right labels the chair keeps
`ai` (agreeing); a box cabinet has no depth front; a cloud with the seat band removed gives none.

**Cache-write bound (§22.7 M7 closed).** `captureAiBoundUsd(images)` now prices `images × 1600` tokens at the input rate, the 2000
text tokens (`CAPTURE_AI_TEXT_TOKEN_BOUND`, which holds the cached system text) at the cache-write rate (1.25×), and 300 output: a
one-still Haiku 5.5 bound of 0.000560 USD (was 0.000510), so no usage, cache write included, can pass the reserve; pricing the user
text as written too only over-reserves. `D6_BOUND_TOKENS` is `{ input: 1600, cacheWrite: 2000, output: 300 }`, `D6_BOUND_USD`
0.00056 (its test updated; 8 calls × 0.00056 = 0.00448 stay under the 0.005 run cap), and the route spec's equality
`D6_BOUND_USD === captureAiBoundUsd(1)` holds.

Files: `packages/photo-model/src/fit/{skeleton.ts,fusion.ts}` (+ tests), `src/{skeleton-thread.ts,skeleton-thread-protocol.ts,
run-skeleton-in-thread.ts}` (the `fusionFront` field only), `experiments/oc12/{d6-face-eval.ts,experiments.test.ts}`,
`apps/api/src/product-capture/{product-capture-ai.service.ts,product-capture.service.ts}`. Not replayed on t4/t5 in this turn.

### 22.9 The server's sizes on t4 and t5 (by-path replay at b8418b9d; no fix, no paid call, no network)

`experiments/oc12/sizes-replay.ts` runs `skeletonResultOf`, which is what the skeleton thread runs for the route, on a capture folder's
`manifest.json` and its `NNN.depth`/`NNN.conf`. It has three variants: as recorded; `box.size` and `declared` replaced by the phone's auto
(pre-drag) box; and no declared size. It prints the fused cloud's extents along the box axes (full, and 2–98 % as a diagnostic, since the
fit uses the full extent) and the fit's size with its source (`pts` follows the points, `decl` echoes the declared size). It also prints
`templateMatch`, the frames read, aligned and dropped, the front's source and the fused against the box floor. The vitest
`sizes-replay.test.ts` is skipped unless `OC12_SIZES_CAPTURES` is set and asserts no tape verdict. The auto box comes from the phone's
host replay (`productreplay`, still 0, silhouette): t4 0.466 × 0.506 × 1.012 m and t5 0.465 × 0.498 × 1.005 m.

**Result: the server returns no size on either capture.** On all six runs `templateMatch` is false, because `legRadius` is saturated
at its 0.03 m maximum (on t5 `seatThickness` is saturated too). So the route's `fitted` is null whatever the declared size is. The fit's
internal sizes (cm, tape 50 × 60 × 101 ± 2):

| capture, variant | full W / D / H | fit W / D / H (source) | returned |
|---|---|---|---|
| t4 recorded (44.9 × 50.1 × 100.7) | 51.5 / 55.4 / 98.5 | 44.9 decl / 50.1 decl / 96.4 pts FAIL | none |
| t4 auto | 52.1 / 55.4 / 98.5 | 46.6 decl / 50.6 decl / 96.2 pts FAIL | none |
| t4 undeclared | 51.5 / 55.4 / 98.5 | 37.8 FAIL / 42.2 FAIL / 98.5 FAIL | none |
| t5 recorded (48.1 × 55.8 × 102.0) | 46.4 / 58.8 / 98.9 | 48.1 decl / 55.8 decl / 96.9 pts FAIL | none |
| t5 auto | 46.5 / 58.9 / 98.9 | 46.0 pts FAIL / 49.8 decl / 100.5 pts (= the declared 100.5) | none |
| t5 undeclared | 46.4 / 58.8 / 98.9 | 45.7 FAIL / 54.0 FAIL / 96.8 FAIL | none |

No measured axis passes. The only fit-level "pass" is t5 auto height 100.5, and that is the declared 100.5 echoed. Of the full extents,
t4 width 51.5 and t5 depth 58.8 fall within 2 cm, but the t4 width is not trustworthy (next paragraph).

**Why (numbers from the same runs):**
- **The fused cloud does not span the side views.** In turn mode (the phone stays and the product turns) the fusion keeps only 3 frames
  each time: t4 aligns 0, 5 and 7 of 8 read, and t5 aligns 0, 18 and 20 of 12 read (21 shot, the pixel cap reads 12). Every other frame
  is dropped at the gate (t4 frame 1: 236 consistent, 555 violations; frame 6: 848 / 899), and t5 frame 17 is dropped for too few points.
  The aligned poses span 0°, 57° and 83° on t4 and 0°, 0° and −83° on t5. So the cloud is a front-and-one-side cloud, and the back and the
  other side are absent. Loosening the gate for these frames would tune to these captures; it is not done.
- **t4's floor is 1.6 cm high.** The fused floor is −1.355 m against the box's −1.371 m. The cloud sits on a raised floor: its height
  loses about 1.6 cm, and floor and floor-near points are fitted as product (rms 5.9 cm, against 0.9 cm on t5). The 51.5 width includes
  them. On t5 the floor agrees (−1.370 / −1.368).
- **Height.** Even at the right floor (t5) the top of the cloud is at 98.9 cm. The backrest top rim falls below confidence 2. The phone
  recovers it (100.5–101.2) from the mask silhouette's top at the interior depth (P2.1).
- **No masks reach the server.** The phone stores `NNN.mask` (512 × 512) and `NNN.jpg` next to the depth. But
  `ProductCaptureService.skeleton` accepts only the depth and confidence files the manifest names and refuses any other file with
  `CAPTURE_FILE_UNEXPECTED`. So `silhouette.ts` (or the phone's band-wise silhouette edges) cannot run on the server today. Adding the
  masks to the upload is a contract change (the route, the manifest reader and the phone's uploader) for the owner to decide.

**Which part is 50 and 60 (the fused cloud's bands above the floor, t5 with the right floor; t4 similar):**
- Seat band (0.30–0.50 m): x 0.46 (full) / 0.36 (2–98 %), z 0.50 / 0.37–0.43.
- Backrest (0.50–1.10 m): x 0.33–0.39 and z 0.05–0.08 thick.
- Legs: almost absent. On t5, 0–0.30 m holds 39 points, all in one 3 cm spot, so thin legs give no confidence-2 return.
- The 60 cm depth is the seat front (z +0.29) to the backrest top tilted back (z −0.29): the full z 0.588 passes. The backrest leans
  back about 8 cm from its seat junction (z −0.21) to its top. A template without that lean, and with a 0.03 m leg bound, cannot hold
  it, hence the 54.0 and the saturation.
- The 50 cm width is wider than anything seen at confidence 2: the seat is 46, the backrest 39. It is most likely the leg or base span at
  the floor. That is the phone's 0.509 at confidence ≥ 1 (§2.6 of the design), which the server never sees: legs are missing from the
  cloud, and the server reads only confidence 2.

**What would fix it (generally, each a design item, not done here):**
- Align the turn-mode frames. The gate drops 5 of 8 and 9 of 12 frames, so try a yaw search seeded by the AI faces, or the depth
  front (P2.2), before the gate.
- Check the fused floor against `box.floorY` (t4: 1.6 cm).
- Send the masks so that the server can apply silhouette edges per still. This is a contract change.
- Give the chair template a backrest lean and review the `legRadius` bound against real chairs, with a test chair other than t4/t5.
- For the width: legs at confidence 1 near the floor, or the mask's bottom silhouette at floor depth.

Rerun (TMPDIR inside the checkout; data read by path):
`cd packages/photo-model && TMPDIR=<repo>/oc12-experiments-out/sizes/tmp OC12_SIZES_CAPTURES="t4=<t4>:t5=<t5>"
OC12_SIZES_AUTO="t4=0.466,0.506,1.012:t5=0.465,0.498,1.005" npx vitest run experiments/oc12/sizes-replay.test.ts`. The output goes to
`oc12-experiments-out/sizes/{sizes.json,table.txt}`.

Files: `packages/photo-model/experiments/oc12/{sizes-replay.ts,sizes-replay.test.ts}`. No code under `src/` changed.

### 22.10 Three general fixes to the server fit, and t4/t5 re-measured (no paid call, no network; not committed)

No constant was set from t4 or t5. Each change is tested on synthetic data; t4/t5 are only measured.

**Fix 1: turn-mode seeds (`fusion.ts`).** The gate is unchanged. A frame first runs the old starts (phone, identity,
previous, the label's yaw). Only when none of them is accepted does it run again with more starts. These are the label's
yaw ±15° and ±30° (`FUSION_FACE_OFFSETS_DEG`; a label names one of four sides, so the true turn is within ±45°, and the
ICP's turn-only start converges over about ±15°). They also include the turn that puts the frame's own depth front on the
reference's, plus 0° and ±15° (`FUSION_DEPTH_OFFSETS_DEG`, candidate `depth`). `FusionOptions.frontOf` supplies that front;
`fusionInputOf` sets it to `depthFront` for `SKELETON_DEPTH_FRONT_TEMPLATES` only, so `box_cabinet` gets no depth seed.
The more-starts pass runs only when the first fails. That way a frame that aligned before keeps its pose: adding the
offsets unconditionally moved two existing cabinet tests from below 2° to 2.7°/3.4°, so they are not added unconditionally.
Tests: a box four-leg chair (46 × 48 × 98 cm) turned 0/70/140/210/290° with the phone's yaw 60–100° wrong. With right
labels, all 5 align within 3°. Without labels, all 5 align from `depth` seeds within 3°. A box cabinet gets no `depth`
candidate.

**Fix 2: the fused floor against `box.floorY` (`fusion.ts`).** `FusionOptions.floorY` comes from the manifest box. When the
fused floor (the mode of the lowest points) is more than `FUSION_FLOOR_TOLERANCE` (= `FLOOR_CLEARANCE`, 1 cm) from it,
`Fusion.floor` (the heights' zero) is `floorY`. Points are kept above the higher of the two plus the clearance, because
points within the clearance of either estimate are floor. `Fusion.floorFused` and `floorSource` (`fused` or `box`) are
reported. A first version that clipped at `floorY` + clearance doubled t4's points (12371 → 26490) and widened its cloud to
82 × 90 cm, i.e. it let floor in, so it was replaced. Tests (synthetic cabinet): agreeing floors keep `fused`. A box floor
2 cm lower is used for heights with an identical point set. A box floor 8 mm off stays `fused`. A box floor 2 cm higher is
used and clips above itself.

**Fix 3: the chair template (`templates.ts` four_leg_chair).**
- New `backLean` parameter, −0.02 to 0.15 m: how far the backrest's rear top edge sits behind its foot. The back is a
  `tiltedSlab` whose tilt (a fixed-point solve) keeps its highest corner at `height` and its rear top edge at the depth's
  rear. The seat and the back legs start in front of the foot. Dining chairs rake 5–15° over a 40–55 cm back, i.e. 3–14 cm.
  The minimum is below 0 so that an upright back is not on its bound. A forward lean is modelled, not clamped, so the
  optimum stays at 0.
- `legRadius` max raised from 0.03 to 0.04 m. Turned feet and square legs fit 5–6 cm across, and farmhouse legs are about
  7 cm.
- Tests: a 46 × 56 × 98 chair with a 9 cm lean and 4.5 cm legs fits `backLean` 0.0900, `legRadius` 0.0225, with no bound
  saturated and rms 1.7 mm. The old upright fixture fits with `backLean` −0.0000 and no bound saturated. The old fixtures
  carry `backLean: 0`.

**t4/t5 after the fixes** (cm, tape 50 × 60 × 101 ± 2; output `oc12-experiments-out/sizes/{sizes.json,table-22.10.txt}`):

| capture, variant | aligned | templateMatch (saturated) | full W / D / H | fit W / D / H |
|---|---|---|---|---|
| t4 recorded | 0,1,6 of 8 | false (seatThickness) | 38.8 / 51.6 / 98.3 | 35.2 / 49.6 / 98.8 |
| t4 auto | 0,1,6 | false (seatThickness) | 38.8 / 51.6 / 98.3 | 35.2 / 49.8 / 99.6 (PASS) |
| t4 undeclared | 0,1,6 | false (seatThickness) | 38.8 / 51.6 / 98.3 | 35.1 / 49.8 / 97.9 |
| t5 recorded | 0,18,20 of 12 | false (legRadius) | 46.4 / 58.8 / 98.9 | 48.1 decl / 55.8 decl / 102.5 (PASS) |
| t5 auto | 0,18,20 | false (legRadius, seatThickness) | 46.5 / 58.9 / 98.9 | 45.6 / 49.8 decl / 97.2 |
| t5 undeclared | 0,18,20 | false (legRadius, seatThickness) | 46.4 / 58.8 / 98.9 | 45.7 / 55.3 / 101.1 (PASS) |

The server still returns no size on either capture.
- **t4:** the box floor is now used (fused −1.355, box −1.371). Frame 1 now aligns from a new seed, after which frames 5
  and 7, aligned before, fail the gate. The alignment is greedy and in capture order. The aligned frames span less: width
  38.8, against 51.5 before. *Corrected in §22.10.1: frame 1's pose was a false accept, checkable against the depth truth,
  and the cause was the clip, not the seeds.*
- **t5:** nothing changes in the alignment. Its 9 dropped frames fail the gate from every seed, so the seed is not the
  cause there.
- **`legRadius` on t5:** still saturated, now at 0.04. It absorbs structure the template lacks; a too-tight bound was not
  the cause.
- **Height:** passes on three runs. On t4 this is the box floor's 1.6 cm.

Open items, not done here: order-independent alignment (try every frame against the group, and re-try dropped frames
after each acceptance), the masks on the server, and legs at confidence 1.

Files: `packages/photo-model/src/fit/{fusion.ts,skeleton.ts,templates.ts}` (+ `fusion.test.ts`, `fit.test.ts`),
`experiments/oc12/sizes-replay.ts` (it prints the fused floor, the box floor and the one used).

#### 22.10.1 Code review blocker B1: the clip built from the box floor (no paid call, no network; not committed)

**Correction to §22.10.** Frame 1's pose on t4 was a false accept, and it is checkable against the depth truth. The
§22.10 run aligned frame 1 at 5.8° (`phone`) and frame 6 at 11.8° (`identity`); their truth is about +99°/+100° (§22.1:
"−5.7° for about +99°"). Both were 0°-alias accepts on a near-square footprint. The cause was not the new seeds but fix 2:
`clipOf` built the clip's `top` and `seedY` from `floor`, i.e. from `box.floorY` 1.6 cm below the fused floor. The seed
pixel moved, the flood fill started on another part of the chair, and reference frame 0 fell from 2694 to 1710 points.

**Fix (`fusion.ts`).** The clip (its top and its seed height) is built from `clipFloor` = max(`floor`, fused floor), the
same floor the points are kept above. `floor` (the box floor when it is used) is only for heights: the depth front and the
product frame. `clipFloor` equals the fused floor on t4 (the box floor is lower); it differs only when the box floor is
above the fused one, where the clip then starts above the floor that is actually removed.

**Second seed pass.** It no longer re-runs the original starts: `bestPose` keeps each start's run in a per-frame memo, so
the second call runs only the new starts and decides over all of them (same priors, rivals and ambiguity as one call).
The t4/t5 replay gives the same aligned frames, point counts and fitted sizes with and without the memo (the yaws were
not recorded on the run without it).

**Tests (`fusion.test.ts`, synthetic, no t4/t5 constant).**
- B1: a chair-like product of two parts apart in depth (a seat block whose rear top edge is 8 mm below the box's mid height,
  a detached backrest 16 cm behind it). With a box floor 1.6 cm below the fused floor the per-frame point counts, statuses
  and poses equal the fused-floor run (4592/4637/4673). With the old clip the seed takes the seat (3134/3117/3130); the test
  fails on 06b105b1.
- Wrong labels plus the seeds: the 46 × 48 × 98 chair with the phone's yaw 60–100° off and labels shifted 135°, or `left`
  on every side view (§22.1): every frame aligns within 3° of its turn (from `face` and `depth` seeds); no false accept.
- The cabinet "no depth candidate" test now uses a real cabinet with wrong phone poses and asserts that frames 0–3 align
  (within 3°) and none from `depth`; the no-labels chair test asserts frames 0–4 align. Neither can pass vacuously now.

**t4/t5 after B1** (cm, tape 50 × 60 × 101 ± 2; `oc12-experiments-out/sizes/{sizes.json,table-b1.txt}`). The fused pose yaw
has the opposite sign to the stated truth, so 57.2°/82.8° match about −50°/−77°.

| capture, variant | aligned (yaw, candidate, points) | templateMatch (saturated) | full W / D / H | fit W / D / H |
|---|---|---|---|---|
| t4 recorded | 0 (ref, 2694), 5 (57.2°, identity, 4417), 7 (82.8°, previous, 5260) | false (legRadius) | 51.5 / 55.4 / 100.1 | 44.9 decl / 46.8 / 99.6 (PASS) |
| t4 auto | 0, 5, 7 (as above) | false (legRadius) | 52.1 / 55.4 / 100.1 | 46.6 decl / 47.4 / 100.6 (PASS) |
| t4 undeclared | 0, 5, 7 (as above) | false (legRadius) | 51.5 / 55.4 / 100.1 | 38.4 / 46.6 / 99.6 (PASS) |
| t5 recorded | 0 (ref, 4416), 18 (0.0°, identity, 30827), 20 (−83.0°, identity, 5853) | false (legRadius) | 46.4 / 58.8 / 98.9 | 48.1 decl / 55.8 decl / 102.5 (PASS) |
| t5 auto | 0, 18, 20 | false (legRadius, seatThickness) | 46.5 / 58.9 / 98.9 | 45.6 / 49.8 decl / 97.2 |
| t5 undeclared | 0, 18, 20 | false (legRadius, seatThickness) | 46.4 / 58.8 / 98.9 | 45.7 / 55.3 / 101.1 (PASS) |

t4 is back to 0, 5, 7 with 12371 points and a full width of 51.5 cm. The server still returns no size on either capture
(templateMatch false). Frames 1 and 6 now fail the gate from every seed. The t4 depth (full 55.4, fit 46.8) is outside the
tape. t5 is unchanged.

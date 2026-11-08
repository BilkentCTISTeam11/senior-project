# M9-1b: Catalogue match at about 95 % likeness

Status: spec rev 2, 2026-11-08, after the owner's answers and the architect review (rev 1 = commit 3447ca05). Branch
`feature/m9-1a-detector`. Docs only: nothing here has been run, no DB write, no migration, no download. Each part (M9-1b1 ...) still
gets its own detailed spec, architect review and the owner's go (`M9-00-plan.md` section 11).

Depends on: `M9-1b-catalog-import-spec.md` (live catalogue in local Postgres, "M9-1b-0"). Feeds M9-1c (generation) with every
object this part abstains on.

## Rev 2 changes

Owner answers (2026-11-08):
1. **One bar, same product only.** "Correct" = the same or a near-identical product. "Similar but different" counts as a reject,
   the object abstains and goes to generation. No 95/90/80 tiers.
2. Temporary full frames are **not needed**: rev 2 uses the architect's live-crop design, so the owner's allowance is not used and
   no full frame is ever written to disk.
3. Two calibration rounds: round 1 (40-50 objects) sets thresholds, round 2 (about 50-100 objects, other room or home) verifies them,
   with exact Clopper-Pearson intervals.
4. The labelling page runs on the Mac (local page, C6).

Architect changes applied: (1) live-frame projection from `frozenLiveRoom`, keyed by processed id via `roomColorObjectMatches` +
`fitRoomWalls`; (2) new unclipped corner projector, crops upright (C1); (3) RoomPlan objects only, detector/manual marks and
A1b deferred; (4) live crops (about 50 KB, 0.4 MB per object, no full-res encode on the consumer queue, stop at `fair`) replace the
keyframe recorder; (5) CON-12 wording reconciled, reference fixed; (6) offline test in `tools/m9-match`; (7) Nest API, tables,
parity, phone card, placement deferred; (8) rule = gates + `t1`/`m` by LOO-CV, regression only as analysis; (9) pattern, per-product
facets, set consistency, style cut, colour from `RoomColorSampler`; (10) SigLIP 2 vs DINOv2 only, top-1 reported not gated;
(11) upload security (C2).

New order: M9-1b-0 -> (M9-1b1 live-crop recorder || M9-1b2 Python features + image job) -> M9-1b3 upload + purge ->
M9-1b4 offline match + label page -> M9-1b5 round 1 -> M9-1b6 round 2 -> later parts (section 6).

## 0. Requirement

Owner, 2026-11-08: a product is placed only at about 95 % likeness in size, colour, material and appearance; otherwise the object
falls through to generation (M9-1c). Category + size + name alone was rejected. Data scope: one-time download of the live
catalogue's public product images to compute embeddings locally (images outside the repo, deleted after the test, embeddings
kept); the phone stores a few photo crops per object (test accounts behind `ROOM_DETECTOR`, private storage, purgeable; never in
the raw-scan JSON or the RoomDocument). No paid APIs, no GPL/AGPL.
- **Accepted match** = all gates pass, no veto, decision rule B2 holds. **"95 %"** = at least 95 % of accepted matches are labelled
  "aynı" (same or near-identical) by the owner. **Abstain** is a first-class result.

## 1. Verified inputs

- `CAPTURE_CATEGORY_SLUG`, `catalogCategoryForCaptureKey()` (`packages/scene-schema/src/taxonomy/catalog.ts` lines 4-132): `null`
  slug never matches; 17 mapped keys have no live products (curtains, `openings.*`, ...; import spec section 5).
- RoomPlan attributes: `RoomCaptureSerializer.swift` lines 84-94. Catalogue: `Product` (`schema.prisma` ~671) has dims, `materials`,
  `colours`, `style_tags` (empty for the 4,518 ABO products); mesh bounds `assets_3d.bounds_*` (line 561); `product_images.embedding
  vector(512)` unused (lines 1016-1017).
- Per-object colour exists: `RoomColorSampler.result(live:processed:marks:)` (`RoomColorSampler.swift` line 151) and `applyRoomColors`
  write `colorHex` per captured object (`RoomColorMath.swift` lines 265-273).
- Live frames: `RoomFrameTap` (2 Hz, `RoomFrameBusyGate`, 1 Hz at fair, 0 Hz at serious) gives consumers a `FrameSample` valid for the call
  only. `RoomColorSampler` reads the live room (`room.peek()`, line 100), projects with `roomColorProject` (line 83, rejects outside
  5-95 %), tests `roomColorOccluded` (line 160), and maps live to processed ids with `matchRoomWalls`, `fitRoomWalls`,
  `roomColorObjectMatches` (lines 154-156; `RoomColorMath.swift` line 248). `RoomCaptureHost` freezes the live room at Done
  (`frozenLiveRoom`, lines 412, 419) and calls the sampler at line 474.
- Raw scans are JSON under `room-scans/<sha256(owner)>/<id>.json` (`RoomScanStore.swift` lines 76-118); "Paylaş"
  (`apps/mobile/src/app/settings/raw-scans.tsx` line 55-60) shares only `roomScanFileURL(...)`.
- Server: `PrivateStorageService` has `enabled/put/head/delete/presignGet`, no list; `S3_PRIVATE_BUCKET=keyif-m9-private` in
  `apps/api/.env`; body parsing is off app-wide (`apps/api/src/main.ts` line 17); the flag gate is `detector-model.service.ts`
  `activeFor` (line 32), which also throws when no model is active.

## 2. A. Hard gates (v1: RoomPlan objects)

Gates run in SQL/Python before scoring. Candidate set = ACTIVE imported products of the category (at most about 400 per category,
restricted to imported-catalogue vendors as in the import spec section 5).

### A1. Category
`catalogCategoryForCaptureKey(key)` -> slug; candidates = the category and all descendants (recursive CTE). `null` -> `NO_CATEGORY`;
none -> `NO_CANDIDATES`. (Category confirmation from the crops, A1b, belongs to the detector-objects part: RoomPlan categories are
not the false-positive source that the detector classes are.)

### A2. Size (RoomPlan sizes only)
Object box `(w, h, d)` from the processed RoomPlan object; product box = `assets_3d.bounds_*` of the current VALIDATED asset.
`products.width/height/depth` must agree with the bounds within 5 %, else the product is excluded and listed in the report. Per
axis: `|box - product| <= max(tol * product, 0.03 m)`.

| Family (capture key prefixes) | w | h | d | Extra |
|---|---|---|---|---|
| Large furniture, appliances (`seating.sofa*`, `beds.*`, `tables.dining/bar`, `storage.*`, `appliances.*`, `office.desk`) | 10 % | 10 % | 10 % | aspect |
| Mid furniture (`seating.chair/armchair/stool`, `tables.coffee/side`, `beds.nightstand`) | 10 % | 10 % | 12 % | aspect |
| Flat items (`decor.wall_art`, `decor.mirror`, `textiles.rug`) | 8 % | 8 % | ignored | no thickness |
| Wall units (`climate.air_conditioner`, `appliances.range_hood`) | 8 % | 8 % | 12 % | aspect |

- Aspect: `|ln((w/h)/(W/H))| <= ln(1.12)` and the same for `w/d`. Rotation: product width maps to box x, depth to box z; w/d swap
  only for `tableShapeType = circularElliptic`.
- On placement the product is scaled non-uniformly into the box (<= tolerance).
- Detector clusters and manual marks are out of scope (their sizes are clamped estimates, 4a; manual size is nil): they would
  abstain `SIZE_UNTRUSTED`.
- Tolerances are starting values; round 1 reports precision per family. They are tightened freely, loosened only with the owner.

### A3. Facets implied by the category (no per-product zero-shot in v1)
The catalogue has no facet columns. In v1 a RoomPlan attribute is used only when the **category already implies the facet**:

| RoomPlan attribute (values) | Used as |
|---|---|
| `chairType` dining/stool/swivel | maps to categories `sandalye` / `tabure` / `calisma-koltugu`; mismatch with the key's category -> `FACET_CONFLICT` |
| `tableType` coffee/dining | `sehpa` vs `yemek-masasi` (already the category map) |
| `storageType` cabinet/shelf | `depolama` vs `kitaplik` |
| `sofaType` singleSeat / L-shaped | `koltuk` vs `kanepe`; L-shape additionally by the product's aspect (w/d near 1 for corner sofas) |
| `tableShapeType` circularElliptic | product w/d within 8 % of 1 |
| `chairArmType`, `chairBackType`, `chairLegType` | **not used** (no catalogue source); shown on the label page to learn their accuracy; `unidentified` = no constraint |

### A4. Evidence
At least 3 crops from at least 2 azimuth bins, else `INSUFFICIENT_EVIDENCE`. Never match from one photo.

## 3. B. Score and decision

### B1. Signals
1. **Appearance `s_app`**: crops (up to 8, one per 45-degree azimuth bin, stored upright with the 25 % margin) embedded as a tight
   crop; product images (about 3.8 per ABO object) embedded on a neutral background. Per crop: max cosine over the product's
   images; per product: **median** over crops (`s_app_median`). Also logged: mean of the best 3 crops.
2. **Colour (veto)**: the object's `colorHex` from `RoomColorSampler` (white-balance handled there from the ARKit light estimate)
   versus the product's dominant colour (largest k-means cluster, k = 3, in CIELAB on the product images with the near-white
   background removed). One value: dE2000. Achromatic items (object or product chroma < 10) use a lightness class instead
   (black / dark grey / light grey / white; adjacent classes allowed). Veto `COLOUR_MISMATCH` when dE2000 > 15 (starting value).
3. **Material (veto)**: zero-shot over {wood, metal, fabric, leather, glass, stone, plastic}; crops mean vs product images mean
   (overridden by `products.materials` when present, the 145 Studio products). Veto `MATERIAL_CONFLICT` only when both top-1 are
   confident (>= 0.6) and differ.
4. **Category-implied facets** (A3) are vetoes `FACET_CONFLICT`.

### B2. Decision rule v1
Accept the best candidate iff: gates A1-A4 pass, no veto fires, `s_app_median >= t1`, and
`s_app_median(best) - s_app_median(second) >= m`, unless the two are members of the same `product_families` entry (colour/size
variants of one article). Otherwise abstain `LOW_CONFIDENCE` / `AMBIGUOUS`. Before round 1, `t1` and `m` are unset and the engine
always abstains (`NOT_CALIBRATED`) but still lists ranked candidates. Logistic regression over `[s_app_median, best-3 mean, dE2000,
material agreement]` is run only as analysis; it decides nothing in v1.

Abstain codes: `NO_CATEGORY`, `NO_CANDIDATES`, `SIZE_MISMATCH`, `FACET_CONFLICT`, `MATERIAL_CONFLICT`, `COLOUR_MISMATCH`,
`INSUFFICIENT_EVIDENCE`, `LOW_CONFIDENCE`, `AMBIGUOUS`, `NOT_CALIBRATED`.

### B3. Calibration (two rounds)
- **Labels.** Per object the page shows the top 5 candidates and 2 random lower-ranked same-category ones. The owner labels each
  pair "aynı" (same or near-identical) or "farklı" ("benzer ama farklı" is recorded as a third value but counts as reject), and marks
  "hicbiri uymuyor" when nothing fits (a valid answer; it feeds the abstain rate).
- **Round 1 (40-50 objects, 2-3 rooms incl. the re-scanned living room and kitchen):** choose `t1` and `m` by leave-one-object-out
  CV as the smallest values whose cross-validated precision on accepted matches is at least 95 %. Report precision, the share of
  objects that get a match, and per-family numbers.
- **Round 2 (about 50-100 other objects, another room or the home), thresholds frozen:** report the accepted count, errors and the
  exact Clopper-Pearson interval (two-sided 95 % and the one-sided lower bound). With zero errors the one-sided 95 % lower bound
  is `0.05^(1/n)`: 59 accepted matches prove 95 %, 45 prove it at 90 % confidence. If round 2 accepts fewer than 59, the report
  says "estimate, not proof" and the owner decides on a third batch.

## 4. C. Pipeline

```
phone: ARKit 2 Hz -> RoomCropRecorder (live boxes -> best crop per bin -> ~50 KB JPEG sidecar) -> save room -> PUT crops (flag)
Mac/API: private bucket u/<user>/rooms/<room>/crops/ + rows -> tools/m9-match (offline): crops + keyif_m9_catalog (read-only)
         + cached product images -> embeddings in files -> gates + scoring + abstain -> local label page -> labels
```

### C1. Phone: live crop recorder

**Where.** A new `RoomCropRecorder: RoomFrameConsumer` (new file `RoomCropRecorder.swift`), registered with `frameTap.register`
next to the detector in `RoomCaptureHost.installDetector` (line ~106) only when the detector mode is not off. It never touches the
home path.

**Per frame, on the shared consumer queue (budget: p95 <= 8 ms, no pixel conversion unless a crop wins).**
- Pause at thermal `serious` or worse. (Rev 3, 2026-11-08: the first M9-1b1 phone scan spent 200 of 321 s at `fair`; a stop
  at `fair` left crops for 7 of 41 objects while the recorder's own cost stayed at p95 2.4 ms, so `fair` keeps recording.)
- Read the live room with `room.peek()` like the sampler, take the cached `roomColorObjects(live)` whose capture key has a
  non-null catalogue slug. Geometry is live and un-reseated, which is consistent with the frames being projected.
- New `roomCropProjectCorners`: project the 8 box corners with the sampler's maths but **no 5-95 % clipping** (only `z < 0`). Clip in
  selection: all corners in front, projected rectangle inside the image with a 3 % margin, visible share >= 0.85, distance
  0.5-4.0 m, projected short side >= 160 px in the full-resolution frame, box <= 85 % of the image, and a 3 x 3 face-point
  occlusion test with `roomColorOccluded` against the other live objects and walls (visible share >= 0.7).
- Azimuth of the camera around the object in 8 bins of 45 degrees; `score = visibility x log(short-side px)`. Sharpness is measured on the
  cropped region. If the score beats the worst kept crop **of that bin** (or the bin is empty), convert only that YUV region to
  BGRA, scale to 448 px on the long side, rotate upright using the interface orientation the host passes (as it does for
  `RoomDetector.setOrientation`), compute the crop's Laplacian variance (reject below the object's running median x 0.5), and
  hand the small buffer to a separate bounded serial queue (drop when more than 4 are pending) that JPEG-encodes (q85) and writes
  the file. No full-resolution encode and no disk write on the consumer queue, so the tap's busy gate does not drop ticks.
- Memory and disk: at most one crop per bin per object, so 8 crops of about 50 KB = **about 0.4 MB per object at peak**; a
  20-object room under 10 MB.

**Keys.** During the scan crops are stored in `Application Support/object-crops-tmp/<sessionId>/<liveObjectId>/<bin>.jpg`. At
Done, the recorder maps live ids to processed ids exactly as `RoomColorSampler.result` does
(`matchRoomWalls` -> `fitRoomWalls` -> `roomColorObjectMatches` on `frozenLiveRoom`), drops unmatched objects, and after
`RoomScanStore.save` moves the folder to
`Application Support/object-crops/<sha256(owner)>/<scanId>/<processedObjectId>/<n>.jpg` with `manifest.json` (per crop: `boxInCrop`
normalised rect, `cameraDistance`, `azimuthBin`, `sharpness`, `visibility`, `ambientColorTemperature`, `frameTime`). Both roots use
`.complete` file protection and `isExcludedFromBackup`. The tmp root is cleared on cancel, at app start and after the move. The
sidecar is outside `room-scans/`, so `RoomScanStore.list/fileURL` never see it. `RoomScanStore.delete/deleteAll/prune` also remove
the sidecar of the same `scanId`; sign-out clears the owner's sidecars.

**CON-12 wording.** `M9-00-plan.md` line 295-296 says "Everything stores geometry only (CON-12) ... Frames and crops stay in memory and
are discarded." The owner's test exception (2026-11-07, `M9-00-plan.md` lines 461-464) **supersedes that sentence for test accounts**:
object crops (never full frames) may be written to the device sidecar and uploaded to the private bucket for the owner's and the
team's accounts that carry `ROOM_DETECTOR`, purgeable per room. Nothing reaches other users before the KVKK review, consent text and
carve-out exist. Plan line 296 gets a one-line pointer to this exception in the same change. The owner's allowance for temporary
full frames (answer 2) is not used.

#### Boundaries (RoomPlan window)

Constraints from the RoomPlan window so the later merge with `feature/p3-0-home-model` stays mechanical:
- **Code placement on this branch.**
  - `RoomCaptureHost.swift`: the frame hand-off (create and register `RoomCropRecorder`, pass orientation, call the Done mapping and
    the sidecar move) is its own hunk. Do not touch the `roomPlanCaptureErrorCode` call sites; do not edit `CaptureUtilities.swift`.
  - `RoomDetector.swift`: no change is needed in v1 (the recorder is its own consumer). If a later part needs detector clusters,
    that code goes into its own new methods and the region around line ~212 (`roomMarks` / `roomStats`) stays untouched.
  - `CapabilitiesModule.swift`: all new `AsyncFunction`s (list, stat, delete, upload) in one separate block.
  - `RoomScanStore.swift` may change freely, except `RoomScanStore.validateOwner(_:)`: keep its signature and throwing behaviour
    (`HomeCaptureStore.swift:61` calls it on `feature/p3-0-home-model`). Everything else is new files (`RoomCropRecorder.swift`, `RoomCropSelection.swift`,
    `RoomCropStore.swift`).
- **Single-room capture only.** No crops on the home path (`HomeCaptureHost`, `HomeCaptureStore`, `MultiRoomProbe*`, "Evi tara");
  `HomeCaptureReleaseGuardTests.py` enforces CON-12 there. Home crops are a later joint spec.
- **CON-12 test exception, explicit.** Crops are stored and uploaded only for test accounts behind `ROOM_DETECTOR`, into the private
  bucket, with a 30-day retention sweep and per-room purge (C2). Never in the raw-scan JSON, the RoomDocument or `capturedObjects`.
- **Guarantees, each with a test.**
  1. Excluded from "Share raw scan": `roomScanFileURL` returns only a `*.json` under `room-scans/`; the raw-scan JSON has no crop
     key or path; the share handler takes nothing else.
  2. Excluded from the raw-scan upload: no raw-scan upload payload builder can include a crop path or byte (`apps/mobile/src/__tests__`);
     the crop upload is a separate function that returns early without the flag.
  3. Excluded from the home-capture ledger: a source-scan guard next to `DetectorReleaseGuardTests.py` asserting that
     `RoomCropRecorder`, `RoomCropStore` and `object-crops` appear in no `Home*` or `MultiRoomProbe*` file (`MultiRoomProbeHost.swift`
     has its own RoomFrameTap and registers RoomDetector on that branch, so a copied `installDetector` must not pick up the recorder); re-run at the merge with
     `feature/p3-0-home-model`, where `HomeCaptureReleaseGuardTests.py` must still pass.
  4. Flag off: the recorder is never constructed (`installDetector` mode `.off`) and no directory is created.
- **No change to RoomDocument, opening ids or shared registry keys.** Reading openings is fine. Match output lives outside
  RoomDocument.

### C2. Upload to the local API (test accounts)
- Trigger: after `POST /rooms/capture` returns the room id, only with `ROOM_DETECTOR` and `PrivateStorageService.enabled`; uploads
  only the crops of objects kept in the saved room; background with retries; a failure never blocks or fails the save.
- New `apps/api/src/capture/object-crops.controller.ts` (`@CustomerOnly()`, throttled like `detector-model.controller.ts`):
  - `PUT /api/v1/capture/rooms/:roomId/object-crops/:objectRef/:index` with `Content-Type: image/jpeg`. **A raw parser only on this
    route** (`express.raw({ type: 'image/jpeg', limit: '200kb' })`, since body parsing is off app-wide); an early middleware rejects
    `Content-Length` above 204,800 with 413 before any body is read; JPEG magic bytes checked; `objectRef` must be a UUID, `index`
    an integer 0-7; at most 8 crops per object and 200 crops per room.
  - `PUT .../object-crops/manifest` (JSON, default parser) with the per-crop metadata.
  - `DELETE .../object-crops` purges the room's prefix and rows.
- **Gate.** A new shared service (for example `DetectorAccountGate.assertAllowed(userId)`: user exists, not deleted, role END_USER, not
  suspended, `ROOM_DETECTOR`, `captureEnabled`) used by the crop controller; `DetectorModelService.activeFor` is refactored to call
  it and keeps its own "no model" errors (the crop route must not fail because no model is registered). Failure answers 404
  `CROPS_DISABLED`.
- **Room-owner check:** `rooms` row with `id = :roomId, userId = caller, deletedAt: null` (as `designs.service.ts` line 277 does);
  otherwise 404.
- **`objectRef` is the saved room object id** (rev 3, 2026-11-08). The phone records crops under RoomPlan identifiers, but the
  server gives every captured object a new UUID on create. After the save the phone pairs the objects it sent with
  `room.document.capturedObjects` by position (the server keeps the order), and uploads nothing if the count or any category
  differs. The first phone scan uploaded under RoomPlan ids, so `run` found no crops for any object.
- **Storage.** Key `u/<userId>/rooms/<roomId>/crops/<objectRef>/<index>.jpg` via `PrivateStorageService.put`. New migration
  `room_object_crops` (room id, object ref, index, key, bytes, `sha256`, `meta jsonb`, `created_at`, unique on
  `(room_id, object_ref, index)`). **Idempotent retries:** the same `sha256` on the same index returns 200 without writing; a different
  `sha256` overwrites object and row. New `PrivateStorageService.list(prefix)` so a test and the purge can compare bucket keys
  with rows (listing == rows).
- **Purge** on room delete (no undo window for crops), on account deletion, on removal of the `ROOM_DETECTOR` flag, by a retention
  sweep (30 days), and by `pnpm crops:purge --room <id>|--all --expect-database keyif_m9` (same guard pattern as `detector:register`).

### C3. Features on the Mac (`tools/m9-match`, Python)
A pure offline feature extractor and matcher (`uv`-pinned Python 3.12; the system Python is 3.14.7), no service exposure other
than the label page on 127.0.0.1 (C6). Output of a run is files in `~/m9-match-data/` (outside the repo): `embeddings/<model>/*.npy` plus
an index with `image_id`, `embedding_model_version`, sha256 of the source image; brute-force cosine in numpy (<= 400 products per
category). No Nest tables in this phase; the unused `vector(512)` column stays untouched.

Models (licences read on the Hugging Face model cards, 2026-11-08):

| Model | Licence | Params | Dim (from the config; re-confirm on load) | Role |
|---|---|---|---|---|
| `google/siglip2-base-patch16-224` | Apache-2.0 | about 0.4 B (with text tower) | 768 | appearance + zero-shot material |
| `facebook/dinov2-base` | Apache-2.0 | 86.6 M | 768 | appearance only |

Bake-off: SigLIP 2 vs DINOv2 on the same catalogue images and on round-1 crops. Reported: **same-product top-1** (another image of the
same product ranked first among its category over 200 sampled products), images/s on the M4 Pro (PyTorch MPS), and later the round-1
precision/recall per model. Same-product top-1 is reported, not a gate. DINOv3 and non-commercial weights are excluded. Licence record
per model (URL, licence, date, commit hash) in `tools/m9-match/MODELS.md`.

### C4. Catalogue reads and image job
- Catalogue rows come from `keyif_m9_catalog` through a **read-only session** and a database-name allowlist (import spec guard
  pattern); never from or to the live DB. Crops are read read-only from the private bucket plus `room_object_crops` in `keyif_m9`.
- Image job: mapped-category products first. One connection, 0.35 s between requests, identifying User-Agent, resumable, cache
  `~/m9-cache/catalog-images/` (`chmod 700`, outside the repo). 17,832 images is about 1 h 45 min of delay alone; it prints count and
  bytes first. `--purge-cache` deletes the images after the test; embeddings stay.
- Per image: embedding, material probabilities, dominant Lab colour on the background-removed product, quality flags.

### C5. Offline match run
`python -m m9_match run --room <id>` reads the room's objects (processed size, key, `colorHex`, attributes) and crops, applies A1-A4,
the vetoes and B2, and writes `matches/<room>.json`: top 5 candidates, per-gate results, factors (`s_app_median`, best-3 mean,
dE2000, material pair), decision and abstain code. Fixture-testable, no network.

### C6. Local label page (Mac)
`python -m m9_match review` serves a plain page on `127.0.0.1:3520` (port proposed; refuses non-loopback binds): per object the crops
and the top candidates (product images, gates, factors); buttons "aynı / benzer ama farklı / farklı" per candidate, "hicbiri uymuyor" per
object. Labels append to `~/m9-match-data/labels.jsonl` (user, room, object, product, verdict, engine and threshold version, time).
Product images load with plain `<img>`, which works despite the R2 CORS limit (import spec section 2).

## 5. Risks

- ABO studio images vs cluttered phone crops: tight crop, neutral product background, median over crops, thresholds from labels.
- Live-to-processed id mapping fails: unmatched objects dropped and counted; same mapping as the colour feature.
- Recorder stops at `fair`: measure crops per object in M9-1b1 (section 7, decision 1).
- Tap drops: p95 <= 8 ms budget, no encode on the consumer queue; acceptance compares `skippedBusy` and inference p50 with run 4b
  (0 drops, 15.8 ms).
- ABO rarely holds the exact item: most objects abstain and go to generation; the abstain rate is reported per family.
- 95 % cannot be proved with few labels: two rounds, exact intervals, "estimate" wording below 59 accepted.
- Colour/light, small or far crops, occlusion: colour from `RoomColorSampler`, 160 px floor, distance <= 4 m, visible share >= 0.7.
- Crop privacy and model licences: test accounts, crops not frames, `.complete`, no backup, purge hooks; Apache-2.0 models only.

## 6. D. Parts, tests, acceptance

**M9-1b1 Live-crop recorder (Swift + JS tests, no upload).** New files, one host hunk, one module block (Boundaries). Tests:
Swift unit tests beside `RoomDetectorTests.swift` for the unclipped projector (corners behind the camera, partly outside the image),
selection (visible share, distance, occlusion, azimuth bin, replace-the-worst-in-bin), live-to-processed mapping with a fit,
`RoomScanStoreTests.swift` for sidecar deletion/prune, and the four Boundaries guards. Acceptance on the owner's iPhone, re-scan of
the living room: at least 80 % of RoomPlan objects with a mapped slug have >= 3 crops in >= 2 bins; sidecar < 10 MB; tmp folder
empty after the scan; `skippedBusy` and detector inference p50 within 10 % of run 4b; recorder off at `fair`; the owner views a
sample of his own crops.

**M9-1b2 Python features, bake-off, catalogue image job** (parallel to M9-1b1, needs M9-1b-0). Tests: fixtures for palette,
lightness class, dE2000, background removal, material wrapper, gates; throughput report. Acceptance: both models embed the priority
subset; same-product top-1 and images/s reported; `MODELS.md`; cache purge works; the job never touches the live DB or a bucket.

**M9-1b3 Upload, `room_object_crops`, purge.** Tests (API unit + e2e on an isolated DB with a fake private bucket): flag off -> 404,
other user's or soft-deleted room -> 404, non-JPEG -> 400, > 200 KB (header and body) -> 413, `objectRef` not a UUID or index
8 -> 400, idempotent retry (same sha256) and overwrite (different sha256), room delete / account deletion / flag removal purge,
`list(prefix)` equals rows, retention sweep, the shared gate does not require a registered model, OpenAPI/client regenerated.
Acceptance: a real phone scan uploads; bucket listing equals rows; purge verified by listing.

**M9-1b4 Offline match and label page.** Tests: golden gates (+/-1 % around each tolerance), colour cases (white sofa passes the
lightness class, red against beige fails), material veto, family exception for the margin, `NOT_CALIBRATED` always abstains,
curtain -> `NO_CANDIDATES`, loopback-only bind, label file append. Acceptance: a stored room produces `matches/<room>.json`
with every factor filled; the owner labels 5 objects in under 5 minutes.

**M9-1b5 Calibration round 1** (40-50 objects). Output `docs/tasks/mobile/M9-1b-calibration.md`: `t1`, `m` by leave-one-object-out CV,
precision, match share per family, abstain reasons, RoomPlan attribute accuracy for the unused facets, bake-off result by model,
logistic-regression analysis.

**M9-1b6 Calibration round 2** (about 50-100 objects, other room or home, thresholds frozen): accepted count, errors,
Clopper-Pearson intervals, verdict "proved" (>= 59 accepted, lower bound >= 95 %) or "estimate".

**Later, each with its own spec after round 2:** Nest match API with `room_object_matches` and feature tables and TS/Python parity;
phone accepted-match card; placement of accepted products (non-uniform scale <= tolerance, credit line, swap/remove, never RoomDocument);
detector clusters and manual marks as objects (category confirmation A1b, size from the "Ölç" tool); pattern, per-product facet zero-shot,
set consistency, style tie-break.

All parts: local commits only, no push, no live DB; network only for the throttled image fetch in M9-1b2 after the owner's go.

**rev 3 (2026-11-08): derived families and graded labels.**
- *Families.* `product_family_members` is empty for the imported ABO products, so `m9_match families` derives families into
  `~/m9-match-data/features/families.json`: union-find over products that share any image sha256 (transitive; embedding similarity never
  merges, colour variants with their own photos stay separate). Id = `fam-` + 12 hex of sha256 of the sorted members, reason
  `shared_image`. `run` uses the DB `family_id` first, else the derived one (file absent -> `families: null`, behaviour unchanged); the
  report records the file's sha256. Per object only the best-ranked member of a family is shown (`family_members` lists the hidden
  others, ranks recomputed, k = distinct families), and `decide()` skips a same-family second candidate for the margin. Calibration uses
  the same logic. `run` also writes `report-<model>.json`; `m9_match merge --room` rebuilds the labelling report (`found_by`, family
  dedupe across models).
- *Labels (label_version 2).* `same` Birebir aynı, `near` Çok benzer (%95'e yakın), `shape` Şekil aynı kaplama farklı, `different`,
  `unsure`, plus per-object `none`. Version-1 `same` is read as `near` (owner: it meant "very similar"). Calibration `correct` = `same`
  or `near`; `shape` is not correct but is reported (objects and rank) for a later "reuse shape, regenerate material" path; `unsure`
  is never correct (it stays in the accepted denominator, as before).

**rev 3: catalogue prior (2026-11-08).** The owner's labels give too few positives to calibrate (2 `near` so far), so
`m9_match selfcal --model {siglip2,dinov2} [--max-queries 3000] [--seed S] [--scope mapped|leaf]` builds a STARTING threshold from
catalogue photos alone: one image of a product (sort_order != 0 preferred, deterministic by seed, stratified over category slugs) is the
stand-in for a phone crop. Gallery = all catalogue images except those with the query image's sha256; per product `s_app` = max cosine
over its remaining images (one crop, so the median over crops is that single value). Candidates use the engine's category rule (nearest
mapped ancestor plus descendants, `fetch_candidates`) and `size_gate` with the query product's own dimensions as the box. Positive = the
query product or any member of its shared-photo family; the decision is `engine.decide` (margin against the best candidate of a
different family). `(t1, m)` is swept on a 0.005 grid and the loosest point (smallest t1, then m) whose one-sided 95 % Clopper-Pearson
lower bound on precision is >= 0.95, with at least 30 accepts, is the prior; per-category precision, correct-vs-wrong top-1 score
quantiles and the placement of a labelled room's `same`/`near` candidates are reported. Output: `calibration/prior-<model>.json`
(mode 0600) with `prior_t1` / `prior_m`, `calibrated: false` and the per-query records; the keys are deliberately not `t1` / `m`, the
engine never reads the file, `thresholds.json` is not written and the engine keeps abstaining (NOT_CALIBRATED) until real calibration
exists. Caveats: optimistic in two ways (studio photos are cleaner than phone crops; the size box is the product's own, so the gate is
easier than a scan) and pessimistic in one (visually identical listings that do not share a photo count as wrong, though the owner
would label them `near`). The prior is therefore only a starting point and a comparison baseline for phone-crop scores.

## 7. Open decisions for the owner

1. ~~Recorder stops at thermal `fair`~~ Decided 2026-11-08 from the first scan's data: record at `fair`, pause at `serious`.
2. Round 2 data: which other room or home (the 4-storey home needs the joint home spec first).
3. Fewer than 59 accepted matches in round 2: a third batch, or accept the estimate for the first test.

# M9-1a — YOLOX-S detector in production builds (flagged), detections as proxy boxes

Status: **spec 2026-10-30**. The architect review ([M9-1a-architect-review.md](M9-1a-architect-review.md),
APPROVE WITH CHANGES) is applied: blocker 1, majors 2–9, minors 10–19 and the §12 answers.
Branch: `feature/m9-1a-detector` (from `main` 5db35a3).

Context:
- [M9-HANDOFF-2026-10-30.md](M9-HANDOFF-2026-10-30.md);
- [M9-00-plan.md](M9-00-plan.md);
- [M8-01b-on-device-detector.md](M8-01b-on-device-detector.md) (§7 is the deferred "detected → marks" design);
- [M8-01b-verification.md](M8-01b-verification.md) and `M8-01b-field-results.md`;
- [M8-19-scan-mark-items.md](M8-19-scan-mark-items.md).

## 0. Owner decisions (2026-10-30)
1. **New M9 direction.** M9 is now an end-to-end flow:
   1. RoomPlan and our YOLOX-S detector produce proxy boxes for the room's contents.
   2. Each box is matched to the catalogue (about 90 %, tunable).
   3. With no match, a model is generated into the box with fal (SAM 3D `fal-ai/sam-3/3d-objects` or TRELLIS).
   4. The editor shows a room that looks like the real one.
   M9-1a is the first step: it makes the boxes.
2. **"Bring YOLOX-S to main."** The dev code has been on main since f0513fc. This spec adds the missing parts: the
   model in production builds and detections as saved boxes.
3. **Rollout.** The detector is enabled per account, for the owner's and the team's accounts first. Real users get it
   only after:
   - the licence and attribution review of the training data (teacher prelabels from grey-licence models, CC BY-SA
     attribution; decision 16.4 deferred it);
   - a quality check.
4. **The model is not stored in git.** The app downloads it from our API, pinned by version and sha256, so a new
   training run needs no app release.
5. **fal generation for the test phase.** The owner told this window, and confirmed through the roomplan window:
   - the "no catalogue match → fal generation" step is enabled for the test phase, for flagged accounts;
   - the cap is 100 TL, on the owner's own items;
   - the full research and legal (KVKK) review comes before real users.
   This step is **not** in M9-1a. It is M9-1b/1c and gets its own spec.
6. **Coordination with roomplan (2026-10-30).**
   - P3 does not touch `RoomDetector*.swift` or the capturedObjects normalizer.
   - Expect small hunks in `CaptureUtilities.swift` and `CapabilitiesModule.swift`; whichever lands second rebases.
     Ping roomplan before Part 2 starts.
   - **Object ids:** captured-object ids are minted by the **server** (`rooms.service.ts:457`) and kept on later saves
     (`:709, :732`). The normaliser sends no ids (`normalizeCapture.ts:535-539`), and the DTO has no `id` field. This
     already meets the P3 rule: unique within a room and stable across saves. M9-1a mints no ids on the phone and
     does not merge boxes into RoomPlan objects.

## 1. Current state (verified on 5db35a3)
- **Native code:**
  - `RoomDetector.swift`, `RoomDetectorInput.swift` and `RoomDetectorMath.swift` are entirely `#if DEBUG`;
  - so are parts of `RoomCaptureHost.swift` and `CapabilitiesModule.swift`.
  - Release builds compile no detector code; verification counted 0 symbols.
- **Model:**
  - loaded from `Bundle.main` as `RenodaDetector.mlmodelc` (`RoomDetector.swift:90-99`), compute units `.all` or
    `.cpuAndGPU`;
  - checked against a metadata contract (`labels`, `input_size == "640x640"`, `letterbox`, `boxes [1,A,4]`,
    `scores [1,A,C]`), with `MODEL_MISSING` / `MODEL_CONTRACT` errors;
  - `class_order_sha256` is logged only;
  - bundled only by the podspec with `KEYIF_DETECTOR=1`; `DetectorReleaseGuard.sh` fails any Release build that
    contains it;
  - `Detector/` is gitignored. No code compiles models at runtime.
- **Fusion** (`RoomDetectorMath.swift:202-245`):
  - clusters key on `cls`, `key` and `surface`;
  - each cluster keeps a median position and a median **2D** `uprightSize`, from the box in pixels × hit distance /
    focal length;
  - there is no depth and no yaw;
  - a `reason` is set: `unmapped`, `roomPlanDuplicate`, `observations`, `score`, `surface`, `manualProximity`,
    `limit` or `eligible`;
  - the result is logged only.
- **Snapshot timing:** `reseatMarks` runs in `captureView(didPresent:)` (`RoomCaptureHost.swift:534-539`). The
  detector snapshot is taken later, at preview confirm (`:409-419`).
- **Marks (M8-19):** tap → `RoomMark` → `reseatMarks` → `result["marks"]` → `normalizeCapture.ts:383-446` →
  `source: 'MANUAL'`, with the size from `markDefaults.ts`.
- **DETECTOR source:** `'DETECTOR'` is accepted by scene-schema (`index.ts:89`), the API DTO and api-client. No mobile
  code produces it.
- **Edit gates:**
  - the review UI and store gate edits on `source === 'MANUAL'`: `store.ts:108-148`, `ObjectCorrections.tsx:59`,
    `ObjectTypePicker.tsx:51`, `retypeCapturedObject.ts:36`;
  - the API retype endpoint uses the same rule (`rooms.service.ts:334`);
  - `structures.ts:57, 80, 110` trusts only `MANUAL`;
  - objects without `source` count as ROOMPLAN (`store.ts:109`).
- **Quality:**
  - showroom set M42 at 0.7: precision 0.36, recall 0.48;
  - office field test:
    - domain-shift false boxes;
    - all placements landed on walls; the floor/ceiling fix c11aa9c is unverified on a device;
    - inference p50/p95 17/22 ms;
    - first ANE load about 3 s;
    - thermal reached `fair`.
- **Infrastructure:**
  - no per-user flag;
  - one public asset bucket;
  - `presignGet` exists;
  - throttling is per IP, in memory (`app.module.ts:75`);
  - the only native download-and-cache code is `ARUsdzDownload` (`ARQuickLookPresentation.swift:149-231`).
- **Consent:** CAPTURE v3 says items are processed on the phone, but does not name automatic recognition.

## 2. Scope
In:
- **A.** Per-account feature flags.
- **B.** An optional private storage bucket (the first piece of M9-0 §4.1; M9-1b reuses it for crops and generated
  GLBs).
- **C.** A detector-model registry, a flag-gated download endpoint and a register CLI that also runs on live.
- **D.** Native model store, plus detector code compiled in Release behind the runtime flag.
- **E.** Eligible clusters become `DETECTOR` captured objects.
- **F.** Review UI for detected suggestions.
- **G.** Tests and the device check.

Out:
- catalogue matching (M9-1b);
- fal generation (M9-1c);
- surface materials and openings matched to catalogue products;
- consent text v4 (needed before real users, §9);
- retraining (the labelling window owns it);
- Android;
- merging a box into a RoomPlan object.

## 3. Part A — per-account feature flags
- **Prisma:**
  - `enum UserFeature { ROOM_DETECTOR }`; M9-1c adds `ITEM_GENERATION`;
  - `User.features UserFeature[] @default([])`, via an additive migration.
- **`/me`** returns `features: UserFeature[]`, regenerated in the api-client.
- **Admin:**
  - `PUT /v1/admin/users/:id/features` with body `{ features: UserFeature[] }` (`@IsEnum(each)`, deduplicated);
  - the handler carries `@AdminAreas('settings')`. The guard prefers handler metadata (`roles.guard.ts:43`), so only
    SUPER_ADMIN may set flags; MODERATOR and ANALYST get 403;
  - an admin audit-log row is written, following the `warn` / `suspend` pattern;
  - no web admin UI: the owner uses a documented `curl`.
- The detector also requires the plan's `captureEnabled`.

## 4. Part B — private bucket (optional)
- **Env, all optional:** `S3_PRIVATE_BUCKET`, `S3_PRIVATE_ACCESS_KEY_ID`, `S3_PRIVATE_SECRET_ACCESS_KEY`.
- **Validation:**
  - the bucket must differ from `S3_BUCKET`;
  - in `NODE_ENV=production`, the private token is required and must differ from `S3_ACCESS_KEY_ID` (the same
    rule as backups, `docker-compose.prod.yml:148`);
  - in dev and e2e, the private keys fall back to the asset token.
- **When `S3_PRIVATE_BUCKET` is unset:**
  - `PrivateStorageService` is disabled;
  - the model endpoint answers `DETECTOR_NONE`;
  - `ping` / health reports `privateStorage: off`.

  The other windows' dev APIs and the live deploy therefore keep working when they merge `main`.
- **`PrivateStorageService`:**
  - methods `put(key, body, contentType)` (no public cache header; returns the key), `presignGet(key, ttl ≤ 300 s)`,
    `delete(key)`, `head(key)`;
  - no public-URL method;
  - it creates its bucket only when `NODE_ENV !== 'production'`, and never applies CORS or a public policy (unlike
    `storage.service.ts:43-76`).
- **Local and e2e:** the MinIO bucket `keyif-m9-private` (dev) and `keyif-m9-e2e-private` (e2e).
- **Live:** the owner creates the R2 bucket `renoda-private`, with no custom domain and r2.dev disabled, plus its own
  Object Read & Write token. This happens at deploy, with the owner's go. The docs (`.env*.example`, `deploy.md`,
  `deploy-ai-server.md`) are updated.

## 5. Part C — model registry, endpoint and register CLI
- **Prisma `DetectorModel`:**

  | Field | Notes |
  |---|---|
  | `id` | |
  | `version` | unique; validated as `^[a-z0-9][a-z0-9.-]{0,63}$` |
  | `sha256` | `^[0-9a-f]{64}$` |
  | `bytes` | |
  | `storageKey` | `models/detector/<version>.aar` |
  | `classOrderSha256` | |
  | `labelsCount` | |
  | `runId` | |
  | `trainingExport` | |
  | `licenceStatus` | enum `INTERNAL_TEST_ONLY \| CLEARED`, default `INTERNAL_TEST_ONLY` |
  | `active` | at most one active row, enforced by a partial unique index |
  | `createdAt` | |

- **Artefact:**
  - an Apple Archive (`.aar`) of the `.mlpackage`, plus a sidecar `model.json` with `version`, `archiveSha256`, `bytes`,
    `classOrderSha256`, `labels`, `runId`, `trainingExport`, `epoch` and the contract;
  - both are produced on the Mac by `ml/detector-train/tools/make_model_bundle.py` (standard library only). It reads the
    labels, `class_order_sha256`, run id and epoch from the model's own `user_defined_metadata` and checks them against
    `labels.json` and `parity.json` from `export_coreml.py`. It runs `aa archive` (top-level `RenodaDetector.mlpackage/`,
    directories and regular files only, no owners, modes, times or xattrs) and enforces the phone's caps (§6.3);
  - the CLI checks that the sidecar's `archiveSha256` and `bytes` match the archive.
- **Register CLI** (`apps/api/src/scripts/detector-register.ts`):
  - built into the api image;
  - takes `<archive> <model.json>` and `--activate` / `--deactivate <version>`;
  - prints what it will write and requires `--yes`; the dry run also reads the object (HeadObject), proving the token;
  - refuses without explicit `DATABASE_URL` and `S3_PRIVATE_BUCKET`;
  - uploads with `If-None-Match: *` and reuses an existing object only when its size and sha256 match;
  - re-activation (rollback) requires the stored object's size and sha256 to match the row.
- **Running the CLI on live:**
  - through an `ops`-profile wrapper, `infra/detector-register.sh`, modelled on `infra/catalog-import.sh` and the
    `importer` service (`docker-compose.prod.yml:42-77`);
  - the archive and sidecar are mounted read-only, and only explicit env is passed;
  - the steps are documented in `deploy-ai-server.md`.
- **`GET /v1/capture/detector-model`** (authenticated):
  - 404 `DETECTOR_DISABLED` without `ROOM_DETECTOR` or capture entitlement. The flag and the account status are
    read from the DB on every call; the client's `/me` copy is never trusted, and the flag never goes into the
    JWT. Non-END_USER roles are refused. An e2e test removes the flag and expects 404 on the next call (Part 1a
    security review F2);
  - 404 `DETECTOR_NONE` when no model is active or private storage is off;
  - otherwise `{ version, sha256, bytes, classOrderSha256, url, expiresAt }`, where `url` comes from
    `presignGet(storageKey, 300)`;
  - throttled at 20 calls per hour **per account** (a route guard that runs after authentication and keys on the user id,
    falling back to the address), plus a looser 120 per hour per address from the global throttler (code review 1b
    finding 2: phones behind one NAT share an address). A 429 carries `Cache-Control: no-store`;
  - `licenceStatus` is **informational**. Today the gate is the account flag: only flagged accounts receive any
    model. Releasing to real users is a later owner decision, not a field flip.

## 6. Part D — native model store, Release compile
1. **Compile in Release.**
   - Remove `#if DEBUG` from `RoomDetector*.swift` and from the detector parts of `RoomCaptureHost` /
     `CapabilitiesModule`.
   - Keep these DEBUG-only:
     - `RoomFrameProbe`;
     - the ANE/GPU dev switch;
     - the bundled-model path (`KEYIF_DETECTOR=1`, still blocked in Release by `DetectorReleaseGuard.sh`);
     - `RoomDetectorOverlay`, the per-frame 2D debug overlay (it is **off in Release**). The live 3D world boxes of M9-6
       (`RoomLiveBoxOverlay`) are a separate Release feature, shown for accounts where the detector runs; in DEBUG the 2D
       rectangles stop drawing (its status label stays) while the 3D boxes are on.
2. **Model source order:**
   1. in DEBUG, the bundled `RenodaDetector.mlmodelc` if present;
   2. otherwise the cached downloaded model.
3. **`DetectorModelStore`** (new Swift actor, single-flight). It exposes three bridge functions.
   - **`ensureDetectorModel({version, sha256, bytes, classOrderSha256, url})`:**
     1. Validate `sha256` as `^[0-9a-f]{64}$`, `version` with the registry regex, `bytes ≤ 64 MB` and an https URL.
        This happens before any path is built.
     2. If `Application Support/detector/<sha256>/RenodaDetector.mlmodelc` exists, return ready.
     3. Download with the `ARUsdzDownload` pattern:
        - the byte cap is enforced during the transfer and on redirects (https only);
        - the size must equal `bytes`;
        - timeout;
        - redirects stay on the presigned host (plus the dev origin in Debug);
        - network (review fix 6, 2026-10-30): Low Data Mode never downloads (`allowsConstrainedNetworkAccess = false`,
          code `NETWORK_CONSTRAINED`); ordinary cellular is allowed (the model is about 17 MB). Revisit before real
          users.
     4. Verify the sha256 with CryptoKit before unpacking.
     5. Unpack by decoding the headers yourself (`ArchiveStream.decodeStream`, reading `TYP` / `PAT` / `DAT`):
        - accept only `D` and `F` entries whose path components are not empty, `.` or `..`;
        - write the files yourself;
        - caps: 200 entries, 128 MB total uncompressed, 64 MB per file.
     6. `MLModel.compileModel(at:)` the `.mlpackage`, then move the temporary `.mlmodelc` atomically into place.
     7. Exclude it from backup and delete older versions.
     8. Pre-warm: load once in the background, so the first scan does not pay the ~3 s ANE load.
   - **`detectorModelStatus()`** returns `{ state: 'ready' | 'downloading' | 'missing' | 'error', version?, code? }`.
   - **`clearDetectorModel()`** removes the cache.
4. **Contract on load:**
   - the existing metadata check still runs;
   - in addition, the model's `class_order_sha256` must equal the `classOrderSha256` pinned by the endpoint;
   - a mismatch gives `MODEL_CONTRACT` and the detector stays off.
5. **JS orchestration (Part 2):**
   - when the capture start screen opens:
     - if `/me.features` lacks `ROOM_DETECTOR`, call `clearDetectorModel()` and stay off. An older API without
       `features` counts as off;
     - otherwise call the endpoint, then `ensureDetectorModel`;
   - on `DETECTOR_DISABLED` / `DETECTOR_NONE`, sign-out or an account switch, call `clearDetectorModel()`;
   - reuse the last endpoint answer for 10 minutes instead of calling it on every open (the presigned URL is only needed
     for a download; `/me.features` is still checked on every open and still clears the cache). A reused answer whose
     `expiresAt` has passed only tells which version is current; a download always asks the endpoint for a fresh link;
   - on network errors **and on 429**, keep the cache; a 429 behaves like a network error;
   - a failed or pending download never blocks capture: the scan runs without the detector and logs
     `MODEL_MISSING`.
6. **Start options in Release:**
   - the detector is on when the flag is set and the model is ready;
   - compute units `.all`;
   - `detectorClasses` is also passed in Release (today it is `__DEV__`-only, `capture.ts:48-55`);
   - unknown labels map to `unmapped`.
7. **No pixels leave the phone.** This is unchanged from M8-01b. The raw-scan `detector` block stays numbers-only and
   < 1 MB.

## 7. Part E — eligible clusters become DETECTOR objects
**Timing.**
- Take `detector.snapshot` inside the existing `.scanning` `frameTap.whenIdle` block, before
  `captureSession.stop()` (`RoomCaptureHost.swift:393-403`), and store it.
- In `captureView(didPresent:)`, append the eligible clusters as `RoomMark`s just before `reseatMarks`, so the same
  reseat-onto-processed-room path is reused.
- The raw-scan log keeps using the stored snapshot.
- The session stops when the snapshot answers, or after 3 s (review fix, Part 3). A late snapshot is marked `late` in
  the raw-scan block; marks that arrive after the preview are dropped and counted (`lateMarksDropped`). If Confirm
  comes before any snapshot, the block is `{ status: "SNAPSHOT_LATE" }`.

**The synthesised `SurfaceHit` for each detected mark:**
- `kind` comes from the cluster surface;
- `surfaceId` comes from the cluster (the wall lookup needs it);
- `worldPoint` is the cluster's median position;
- `normal` is the surface normal: the wall normal, `+Y` for the floor, `-Y` for the ceiling. Both must be finite
  (`SurfacePlacement.swift:271-275`);
- a new `method` value: `detector`.

**Eligibility.** The checks run inside `reason()` (`RoomDetectorMath.swift:218-228`), before a `limit` slot is
taken:
- the existing rules (`unmapped`, `roomPlanDuplicate`, `observations` n ≥ 3, `surface`, `manualProximity`);
- **per-class score threshold:**
  - `maxScore ≥ threshold(cls)`, with a default of 0.7;
  - JS and native clamp every threshold to `[0.5, 1]` (0.5 is the placement score); a nonfinite value uses 0.7. Owner
    decision (Part 3 review): every suggestion still needs an explicit "Ekle", and the owner's raw scans set the
    final values;
  - the table lives in `detectorClasses.ts` (passed in the JSON) and is raised to 0.85 for the classes that misfired
    in the office field results and can actually qualify: `ceiling_fan` (troffers), `microwave`, and the mapped wall
    classes from field results §3;
  - classes marked `roomPlanDuplicate` or unmapped (bed, bathtub, toilet, refrigerator, sink) can never qualify and
    are not in the table;
  - the 0.85 classes are `ceiling_fan`, `microwave`, `mirror` and `painting_frame`;
- **manual proximity** covers the key's taxonomy family (the prefix before the first dot): a manual `lighting.pendant`
  within 0.5 m suppresses a detected `lighting.chandelier`;
- **surface:** each eligible cluster's live surface is resolved before the limit (a wall by id, else the nearest live
  wall within 0.3 m). A wall cluster without one is `unplaceable`, takes no slot and has `wouldMark: false`;
- **cross-class duplicates:** among eligible clusters on the same resolved surface (the same surface kind and, for
  walls, the same resolved live wall, not the first observation's id) within the cluster radius, keep the one with
  the higher score; the other gets `reason = duplicate` and takes no slot;
- **limit:** manual marks come first in the 40 limit, then detected clusters by score.

**Serialized mark JSON** gains `origin: "manual" | "detected"`, `size: [a, b]` (metres, detected only), `score`,
`n` and `view: [x, z]` (detected only: the mean horizontal camera-to-hit direction, turned by the reseat fit).
Payloads without `origin` mean `manual`.

**Normalizer** (`normalizeCapture.ts`), for `origin: detected`:
- `source: 'DETECTOR'`. No `id` (the server mints it) and **no `rawCategory`**, so `classifyCapturedObjects` skips
  these objects;
- **size by anchor class:**
  - upright keys (wall items, upright floor and ceiling items): width = `size[0]`, height = `size[1]`, depth from
    `markDefaults`;
  - flat keys (`textiles.rug`, `lighting.ceiling`, `lighting.spotlight`, `lighting.track`): width = `size[0]`,
    depth = `size[1]` (foreshortened), height from `markDefaults`;
  - every measured value is clamped to `[0.5×, 2×]` of `markDefaults` and to at least 0.05 m;
- **position and yaw:**
  - wall anchor: the manual wall-mark rule;
  - upright floor keys are fused at the box's bottom centre, the front-bottom edge, so the centre is half a depth
    further on: within `0.3 m + depth/2` of a wall, against that wall with its yaw; otherwise along `view`, with
    `rotationY = 0` (Part 3 review);
  - flat floor keys (`textiles.rug`) are fused at their centre: within 0.3 m of a wall they take that wall's yaw;
  - otherwise `rotationY = 0`;
- `colorHex` passes through as for MANUAL;
- the existing mark checks apply;
- **counting:** detected marks dropped by the checks are counted in their own `DETECTED_DROPPED` counter, never in
  `MARKS_DROPPED` (`normalizeCapture.ts:385-388, 498`). It is kept in the stored summary and the raw scan but not
  shown as a review-screen warning (Part 3 review).

**Schema and API.** `retypeCapturedObject.ts` (scene-schema) changes its gate to `MANUAL || DETECTOR`. The API retype
endpoint uses the same function, so this ships with the API part, as the release order requires. The schema shape is
unchanged; no `confidence` field is added.

## 8. Part F — review UI
- **Gate:** the editable-object rule is `source === 'MANUAL' || source === 'DETECTOR'` everywhere:
  - `store.ts:108, 121, 128, 148`;
  - `ObjectCorrections.tsx:59` (resize fields, Remove);
  - `ObjectTypePicker.tsx:51`;
  - `retypeCapturedObject.ts:36`.

  Legacy objects without `source` stay ROOMPLAN. `structures.ts:57, 80, 110` stays **MANUAL-only**: detected boxes
  are never trusted as structure.
- **Suggestions:**
  - detected objects arrive with `suggested: true` in the memory-only `meta.objects[i]`, which `removeObject` already
    keeps in step (`store.ts:146-160`);
  - they appear in a separate "Önerilen eşyalar (n)" group, each with Ekle / Kaldır, and the group has
    "Tümünü ekle";
  - "Ekle" clears `suggested`;
  - "Kaldır" calls `removeObject`;
  - `saveCapture` filters out entries that are still suggested, next to `convertedIds` (`flow.ts:57, 73`).
  - Reason: precision is about 0.36. False boxes would waste fal money in M9-1c and clutter the editor.
- **Exclusions:** suggestions are left out of `deriveLevelCandidate`, `deriveRoomStructure` and the object count
  (`capture-review.tsx:132`). They are drawn distinctly on the plan (no fill, `copper[600]`, 2 px, `4 3` dash; the
  selection stays 4 px), with a one-line legend under the plan while suggestions exist.
- **Focus:** after Ekle / Kaldır, accessibility focus moves to the next suggestion row, else the group header, else
  the "Eşyalar" header; the result is announced afterwards (queued on iOS). Rows are keyed by object, not index.
  Labels and announcements name the item with its size and "n/toplam".
- **Badge:** accepted DETECTOR objects show an "Algılandı" badge (en: "Detected"). They get server ids and work with
  per-design `capturedEdits` like any other object; the editor has no source-specific code.
- **Text and accessibility:** all strings are in tr/en i18n and Turkish-first. Every control has a label, and the
  badge and the suggested state are not conveyed by colour alone.

## 9. Privacy, licence and consent
- Detection is fully on-device; only boxes are uploaded, the same as manual marks.
- CAPTURE v3 covers "items processed on your phone". For the team-only test phase, there is **no consent change**.
- Before any real-user release, consent v4 adds a line about automatic recognition (tracked in the M9 plan).
- The model is `INTERNAL_TEST_ONLY` and served only to flagged accounts. Provenance (`runId`, `trainingExport`) is
  recorded per row.
- The labelling window owns training. The model file is copied from its Core ML export with the owner's permission,
  never from `~/renoda-veri`.
- YOLOX code is Apache-2.0. The training-data review of the weights stays open (decision 16.4).

## 10. Tests and checks
Each new rule gets a test.

**API unit and e2e** (`keyif_m9_e2e`, Redis DB 12, bucket `keyif-m9-e2e-private`):
- flag PUT: SUPER_ADMIN succeeds, MODERATOR and ANALYST get 403, an audit row is written;
- `/me.features` is returned;
- endpoint: 404 when the flag is off, capture is off, no model is active or private storage is off; presigned URL
  shape;
- `@Throttle`;
- the partial unique index;
- the version regex;
- env:
  - the same bucket twice is refused;
  - in production, a missing private token is refused;
  - in production, a private token equal to the asset token is refused;
  - an unset bucket leaves the feature off without failing startup;
- the private bucket gets no CORS and never appears in a `publicUrlFor` path;
- a capture with DETECTOR objects and no ids gets distinct server ids, which are stable on update;
- retype of a DETECTOR object keeps a compatible anchor and refuses an incompatible one (`RETYPE_ANCHOR`), as
  MANUAL does. A legacy object without `source` keeps the scan rule: retype is accepted and the incompatible anchor
  is cleared. Retype is not an edit gate; ROOMPLAN retype is allowed since M8-12b (corrected in Part 1a).

**Register CLI:**
- dry run;
- `--yes`;
- a sidecar sha mismatch is refused;
- `--activate` / `--deactivate`;
- refuse without explicit env.

**Jest (mobile):**
- normalizer:
  - detected mark → DETECTOR with no id and no rawCategory;
  - upright and flat size mapping, clamps, wall-near yaw;
  - `DETECTED_DROPPED` is separate from `MARKS_DROPPED`;
  - payloads without `origin` stay MANUAL;
- per-class thresholds in the JSON;
- review store and flow:
  - suggested / Ekle / Kaldır / Tümünü ekle;
  - suggestions are dropped on save;
  - suggestions are excluded from level, structure and count;
  - DETECTOR is editable, and legacy objects without `source` are not;
  - `structures.ts` ignores DETECTOR;
- orchestration:
  - the flag is checked;
  - `clearDetectorModel` runs on DISABLED / NONE / sign-out;
  - the cache is kept on network errors;
  - capture is never blocked;
  - a Release-like `__DEV__ = false` path.

**Swift harness** (`RoomDetectorTests.swift`, run by hand with `xcrun swiftc`, plus a non-DEBUG variant):
- input validation (sha, version, bytes, https);
- archive decoding: traversal, `..`, symlink, unknown type, entry, total and per-file caps;
- sha mismatch before unpacking;
- single-flight;
- the `classOrderSha256` mismatch → `MODEL_CONTRACT`;
- eligibility with per-class thresholds before the limit;
- the cross-class duplicate pass;
- `origin` serialization;
- a finite synthesised `SurfaceHit`.

**Release guard:**
- `DetectorReleaseGuardTests.py` passes;
- a Release compile contains the detector symbols, contains no bundled `RenodaDetector.mlmodelc`, and has no
  overlay.

**Checks:** typecheck, lint, the existing suites and the mobile bundle export.

**Device run (a)**, on the owner's iPhone 17 Pro (device identifier kept out of the repository; never the 14 Pro):
- Setup:
  - a Debug dev build against the local API 3500 over the LAN, with `S3_ENDPOINT` on the LAN;
  - an http origin is allowed for Debug only, like `EXPO_PUBLIC_ASSET_URL`;
  - **no** `KEYIF_DETECTOR`, so the download path is the one exercised;
  - coordinate the install with roomplan first: the same bundle id replaces their client.
- Steps:
  1. flag off → no download, cache cleared;
  2. flag on → download → ready (pre-warmed);
  3. scan one of the owner's rooms → suggestions appear → accept some, remove some → save;
  4. the editor shows the boxes with the right size and position;
  5. floor and ceiling suggestions appear (`placementDebug`; verifies c11aa9c);
  6. airplane mode on first open → the scan works without the detector;
  7. `--deactivate` → `DETECTOR_NONE` → the cache is cleared.
- Record thermal, p95 latency and the false-suggestion count.

**Device run (b):** Release compile and symbol check, locally.

A Release run against `m.renoda.app` happens only after the deploy, with the owner's go.

## 11. Delivery
Implemented by Claude sub-agents. Each part is reviewed, fixed and committed before the next starts.

| Part | Content | Reviewers |
|---|---|---|
| 1a | §3 flags, admin endpoint, `/me`, scene-schema retype gate (§7) | code, API, security |
| 1b | §4 private bucket, §5 registry, endpoint, register CLI and ops wrapper, docs | code, API, security |
| 2 | §6 native model store, Release compile, JS orchestration | code, mobile, security |
| 3 | §7 detected boxes, §8 review UI | code, mobile, accessibility |
| 4 | device runs (a) and (b), verification doc, phone checklist artifact, status rows | — |

Migrations run only on `keyif_m9` / `keyif_m9_e2e`.

**Live rollout** needs:
- the owner's go and a manual backup;
- `main` + `infra/deploy.sh origin/main`;
- the `renoda-private` bucket and token;
- `infra/detector-register.sh`.

It happens after the PR has an independent APPROVE, green CI and the owner's merge confirmation.

## 12. Resolved questions (architect, 2026-10-30)
1. **Model format:** an `.aar` of the `.mlpackage`, compiled on the device with the hardening in §6.3. iOS has no
   public unzip, and a precompiled `.mlmodelc` is tied to one compiler version.
2. **Registry metadata:** a sidecar `model.json`. Node cannot read `.aar`.
3. **Private bucket token:** a separate token now, required in production.
4. **Backups:** they keep `renoda-backups` and its own token.

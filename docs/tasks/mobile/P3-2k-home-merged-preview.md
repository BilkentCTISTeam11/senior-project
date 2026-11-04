# P3-2k — Merged 3D preview after "Evi bitir"

Status: spec **rev 2**, 2026-11-04. The architect asked for changes to rev 1; §8 applies them and overrides §2–§5 where they differ. The owner asked for it on 2026-11-03: "finish home dedikten sonra odaları
birleştirip gösteren bir … olur mu?". On 2026-11-04 he asked for this spec to be written as its own subtask.
Branch: `feature/p3-0-home-model`. Native paths are under `apps/mobile/modules/capabilities/ios/`.

## 1. Problem
**Single-room capture.** "Odayı tara" ends with RoomPlan's own 3D model of the room. That is RoomCaptureView's
built-in presentation (`RoomCaptureHost.swift:495-534`), not a point cloud.

**Home capture.** "Evi tara" shows nothing similar after "Evi bitir":
- `HomeCaptureHost.swift:533-535` returns `false` from `shouldPresent`.
- After "Evi bitir", the final StructureBuilder run (`:674-688`) is cut down to layout numbers.
- `rooms.removeAll()` (`:755`) then frees every `CapturedRoom` before JS gets the result.

**What the owner wants.** A merged look at all rooms right after the scan.

## 2. Constraints
- **CON-12 and the P3-2 rules** (`P3-2-multi-room-capture.md` §3.3):
  - no USDZ and no export;
  - no CapturedRoom encoding stored or sent;
  - no textures or images.

  `HomeCaptureReleaseGuardTests.py:15-18` enforces this.
- **Lifetime.** The preview is built only in memory, inside the host, before teardown. Nothing new is written to
  disk.
- **Platform.** The deployment target is iOS 17.0, so StructureBuilder is available. It already runs in production
  (`:622-641`).

## 3. Design: an in-memory native preview phase
**K1 Geometry.**
- After the final StructureBuilder run succeeds, a `Sendable` list of boxes is produced in the detached task:
  - kind: wall, door, window, opening or object;
  - room index;
  - dimensions;
  - a 4×4 transform.
- The `CapturedStructure` is dropped right after.
- **Fallback.** When there is a single room, the run failed, or the watchdog fired, the same boxes are built from
  each room's live `CapturedRoom`. All rooms share one ARKit world frame (`stop(pauseARSession: false)`), so they
  line up approximately.
- At most 2,000 boxes. Objects are dropped first when the list is over the cap.

**K2 Phase.**
- `HomeCapturePhaseMachine` gets a `.preview` phase after the final run, or after the watchdog.
- Interrupt, backgrounding and consent withdrawal leave `.preview` through the existing `interrupt` / `tearDown`
  paths.
- The preview geometry is released at teardown.

**K3 View.** An `SCNView` inside the host's view, with:
- **Drawing:**
  - plain `SCNBox` nodes, with no materials beyond flat colours;
  - walls in a light neutral colour, tinted per room;
  - doors and windows as darker inset boxes;
  - objects as translucent boxes;
- **Camera:** orbit, pinch and pan through `allowsCameraControl`;
- **Start:** an isometric camera framing the bounds;
- **Floors:** a level toggle when the home has more than one story;
- **Buttons:** "Devam" ("Continue") closes the preview and finishes, as today. There is no "back to scanning" from
  the preview, because the session is already over.
- **Status line:**
  - when the merge failed: TR "Odalar birleştirilemedi; yaklaşık konumlarıyla gösteriliyor" / EN "Rooms could not be
    merged; shown at their approximate positions";
  - otherwise: TR "Bu önizleme kaydedilmez" / EN "This preview is not saved".

**K4 Accessibility.**
- The SCNView is marked `accessibilityElementsHidden`.
- A text summary is announced: "{{rooms}} oda, {{levels}} kat birleştirildi" / "{{rooms}} rooms on {{levels}} floors
  merged".
- "Devam" gets focus.

**K5 JS.**
- No new bridge API is added: the preview lives inside the native modal, and `startHomeCapture` resolves after
  "Devam" exactly as today.
- New label keys are passed through the existing labels map.

**K6 Guards.**
- `HomeCaptureReleaseGuardTests.py` covers the new file and still forbids `export(`, USDZ, encoders and textures.
- A guard asserts that no `FileManager` or `write(to:` appears in the preview file.

## 4. Tests
**Swift (the existing HomeCapture test target):**
- the box reduction: counts, the cap and the kinds;
- the phase machine:
  - finish → preview → close;
  - preview + background;
  - preview + interrupt;
  - preview + withdrawal;
- the fallback when StructureBuilder fails;
- geometry released at teardown, checked with a weak reference.

**Guard script** for the new file.

**Jest:** the labels map contains the new keys, and the TR and EN texts are present.

## 5. Phone test (E14)
1. Scan two or three rooms with "Evi tara", then "Evi bitir". The merged 3D preview appears and can be rotated and
   zoomed.
2. "Devam" opens the home review as before.
3. Background the app while the preview is showing. It closes safely and the rooms are kept.
4. A single-room home shows the room, with no failure text.

## 6. Out of scope
- A server-side or web dollhouse built from saved data (P3-3).
- Saving or sharing the preview.
- Textures or colours from the camera.

## 8. Rev 2 changes (architect review of rev 1)
These override §2–§5 where they differ.

**R1 Source of geometry.**
- **Correction.** Rooms come back in their own frames (`P3-2-multi-room-capture.md:26`). They do not share a world
  frame.
- **Primary source.** The preview places each room's `CapturedRoom` surfaces using the placements in
  `HomeCaptureLayout` (`HomeCaptureMath.swift:227-291`). These are the placements written to layout.json and saved by
  home-review and the upload, so the preview matches what is saved.
- **StructureBuilder** is used only for the story assignment.
- **Rooms with no placement** are drawn in a side strip, labelled as unplaced.
- **Floor slab.** Each room also gets a thin slab built from its floor polygon.

**R2 Caching.**
- The box list is rebuilt after every room build and every layout change, and the latest one is kept.
- `scheduleStructure()` skips unchanged runs (`HomeCaptureHost.swift:626`), so the preview never depends on a final
  run.
- When the layout is partial, the status line says so: TR "Bazı odalar yerleştirilemedi" / EN "Some rooms could not
  be placed".

**R3 Identity and colour.**
- Room identity is the capture room index, which the layout already keys by.
- The colour tint follows that index.
- Shared walls are drawn once per room. The two rooms' walls sit on the same plane, so z-fighting is avoided by
  insetting each room's walls 1 cm into its own interior.

**R4 Phase machine** (`HomeCaptureMath.swift:446-462`).
- `(requestEnd, .preview)` closes the preview and completes.
- `structureBuilt` (`HomeCaptureHost.swift:648`) is ignored during `.preview`: no `layout.apply`, `persistLayout` or
  `scheduleStructure`.

**R5 `finishEnd` split** (`:694-703`).
- All durable work runs **before** the preview opens:
  - `endSession`;
  - `setActive(false)`;
  - the `onHomeCaptureLayout` nudge, so the uploader starts (`homeUploader.ts:564`).
- "Devam" only calls `complete`.
- `interrupt()` (`:723-735`) during `.preview` does not write `endSession` again. If a consent purge already removed
  the folder, it resolves `.failure("INTERRUPTED")`.

**R6 End reasons.** The preview opens only for `finished` and `trackingFailure`. It never opens for `background`,
`thermal` or `restartFailed`.

**R7 GPU and lifecycle.**
- **On `sceneWillDeactivate`:**
  - `scnView.isPlaying = false`;
  - `rendersContinuously = false`.
- **On background:** remove the SCNView, then complete.
- **While the preview shows:** the `captureView` is hidden.
- **Frame rate:** `preferredFramesPerSecond` is capped at 30 when the thermal state is `serious`.
- **Draw calls:** geometry and materials are shared per kind, and each room is a `flattenedClone()`.

**R8 Idle timer.** `isIdleTimerDisabled` is restored when the preview opens.

**R9 Labels.**
- The native labels use single-brace `{n}` / `{k}` (`homeCapture.ts:122`). The summary text is TR "{n} oda, {k} kat
  birleştirildi" / EN "{n} rooms on {k} floors merged".
- The new keys are added to `NATIVE_LABELS` (`:116-120`).

**R10 Tests.**
- **Pure Swift.** The box reduction lives in a RoomPlan-free math type, tested in `HomeCaptureTests.swift`:
  - the placement transform;
  - the cap and the order things are dropped in (objects first);
  - kinds, bounds and the story filter;
  - unplaced rooms going to the side strip.
- **Phase-machine tests** go in the same file:
  - finish → preview → Devam;
  - preview + requestEnd;
  - preview + interrupt;
  - preview + structureBuilt ignored.
- **Guard.** The new files are added to `HOME_FILES` in `HomeCaptureReleaseGuardTests.py`, so its forbidden list
  (export, USDZ, encoders, `texture`, `UIImage`, `.mesh`) covers them.
- **Phone only.** The StructureBuilder failure and the release at teardown can only be checked on the phone.

**R11 Scope.**
- P3-2 §1 lists the "3D dollhouse view" under P3-3. This preview is different: it is temporary, lives only in the
  capture host, and is never saved or reopened. The P3-3 dollhouse is built from saved server data and can be
  reopened. A note is added to P3-2 §1.
- Citation fix: the CON-12 rules are in P3-2 §1 / §3.1 (geometry only, no export). §3.3 is the store section.

**R12 Phone test E14 additions.**
- Two rooms where "Evi bitir" triggers no new run.
- The watchdog path.
- Withdrawing consent while the preview is open.
- Thermal `serious` during the preview.
- 15–20 rooms on more than one floor: check frame rate and memory.
- VoiceOver:
  - `.screenChanged` focuses "Devam";
  - the level control is a segmented "Kat 1 / 2";
  - no auto-rotation when Reduce Motion is on.

**R13 K5 note.** Resolving `startHomeCapture` later is safe, because JS has no timeout (`capture.tsx:179`). Module
teardown still runs `interrupt()`.

**R14 Parts.**
1. **A:** the native box model, caching, the `.preview` phase, the `finishEnd` split and lifecycle guards, with no
   visible UI. It comes with the math, phase-machine and guard tests.
2. **B:** the SCNView UI, accessibility, labels with their Jest tests, and E14.

Each part gets its own review. Both need a native rebuild.

## 9. Implementation notes

### Part A (2026-11-04)

**Where the model lives.**
- The box model is a new section of `HomeCaptureMath.swift`, which imports only Foundation and simd.
- It is not a separate file, because `Pods.xcodeproj` lists source files explicitly and a new file would need `pod
  install`.
- The guard checks the section with a memory-only test, which bans:
  - file writes, `URL(` and `Data(`;
  - SceneKit and UserDefaults;
  - `Codable` and encoders.

**Model.**
- **Inputs.** Each room keeps plain inputs, built at save time and held in memory only.
- **Placement.** `layout.placedRooms` shares `resolvedStory` with layout.json, and a test asserts that the two match.
- **Floor slabs** are polygons.
- **Inset side.** Each wall is moved toward whichever side has its probe point inside the floor polygon. This works
  for L-shaped rooms; the centroid is used only as a fallback.
- **Cap.** At most 2,000 elements. They are dropped in this order:
  1. objects;
  2. doors, windows and openings;
  3. slabs;
  4. walls.

  Within each kind, later rooms lose theirs first.

**Phase machine.**
- New phase `.preview` and new events `endWorkDone`, `closePreview` and `structureBuilt`.
- `finishEnd` runs `endSession` → `setActive(false)` → the layout nudge → `endWorkDone`.
- An interrupt during the preview does not write `endSession` a second time. If a consent purge removed the folder,
  it resolves `INTERRUPTED`.

**Gate.**
- `previewEnabled = false`, so behaviour is unchanged until Part B.
- While the gate is off, `rebuildPreview` does nothing.
- The extra layout nudge only schedules the uploader, which merges concurrent calls into one run.

**Checks.**
- HomeCaptureTests: pass, in both the production and the DEBUG build.
- Guards: Home 7, Probe 4 and Detector 1, all OK.
- Xcode build: succeeded.

**Added to E14** (phone only):
- withdraw consent while the preview is open → INTERRUPTED;
- an interrupt does not write a second `end` to `session.json`;
- check that the floor chosen for each room is right.

### Part B (2026-11-04)

**View.** `HomeCapturePreviewPanel` is a private class in `HomeCaptureHost.swift` (no new file, see Part A); SceneKit
is imported there only, never in `HomeCaptureMath.swift`.
- Shared unit `SCNBox` geometry per kind (walls per room tint, 8 tints), scaled per node; one `flattenedClone()` per
  room and opacity (opaque / translucent), so translucent objects and openings blend after the opaque surfaces.
- Draw thickness: walls 8 cm, doors/windows/openings 10 cm (they stand out of their wall on both sides). Shared
  walls overlap; a per-room 2 mm height step keeps the two tops apart. Slabs are 3 cm `SCNShape` extrusions of the
  floor polygon, top at the model's `y`, with a 1 mm per-room step.
- Lambert flat colours, an ambient light and a headlight on the camera; no images or files.
- Translucent room nodes have `renderingOrder = 1` (drawn after every opaque room).
- Camera: `allowsCameraControl` (turntable orbit, pinch, pan), an isometric (1, 1, 1) view framing the bounds of
  every shown node (the level's rooms, rooms without a story, the unplaced strip), re-framed on a level change. The
  field of view applies to the narrower side (updated in `layoutSubviews`). Inertia off with Reduce Motion; no
  auto-rotation exists.
- Levels (more than one story): segmented "Kat 1 … Kat N" ordered bottom to top plus "Tümü" (whole home); it starts
  on the lowest story ("Kat 1"), so labels and start agree. Unplaced side-strip rooms always show.
- Text: the summary TR "{n} oda, {k} kat birleştirildi" / EN "Merged · rooms: {n} · floors: {k}" (EN avoids
  "1 rooms"; Turkish takes the singular after numbers), rooms in the model and placed stories, then "Bazı odalar
  yerleştirilemedi; yanda ayrı gösteriliyor" (orange) when partial, else "Bu önizleme kaydedilmez". "Devam" →
  `closePreview`.

**Accessibility.** The SCNView is `accessibilityElementsHidden`; the panel is `accessibilityViewIsModal`; after
`layoutIfNeeded()`, `.screenChanged` focuses "Devam"; the summary is announced 1 s later (only while the preview
still shows).

**Foreground only.** `endWorkDone` asks for a preview only when the host's scene is `.foregroundActive`, and
`showPreview` checks again first (else `closePreview` → complete). An end that finishes in the background task (swipe
home during `.finishing`, or a pending finish in `.stopping`/`.building`) therefore never adds an SCNView.

**Lifecycle (R7).** `UIScene.willDeactivateNotification` → `stopInertia()`, `isPlaying = false`,
`rendersContinuously = false`, SCNView hidden; `didActivateNotification` shows it again. Background releases the
scene and removes the SCNView before the machine completes; teardown does the same. The panel's text and (disabled)
"Devam" stay until the host is dismissed, so the closing animation is not blank. Scanning
controls and `captureView` are hidden. Thermal `serious`/`critical` → 30 fps.

**Labels.** New `capture.home.native.*` keys: `previewContinue`, `previewSummary`, `previewNotSaved`,
`previewPartial`, `previewLevel`, `previewAllLevels`, `previewLevelPicker` (TR/EN), added to `NATIVE_LABELS`.

**Gate.** `previewEnabled = true`.

**Guard additions.** Whole host: no `drawHierarchy`, `render(in:`, `SCNRenderer`, `.snapshot`; the activation check
is present in `finishEnd` and before `previewShown` in `showPreview`; `stopInertia()`, both scene observers and
`accessibilityViewIsModal`.

**Checks** (after the review fixes). HomeCaptureTests prod + DEBUG pass; guards Home 8 (new: preview view draws numbers only), Probe 4,
Detector 1 OK; mobile tsc, eslint, full Jest (106 suites) pass; xcodebuild Debug device build succeeded.

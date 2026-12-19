# OC-11 poses spike: can the phone give each kept frame's camera pose in the model's frame?

Plan rule 34(a) (`OC-00-plan.md`): a half-day device spike before the paired comparison (render the model from a kept
frame's pose and compare it with the frame pixel by pixel). Date: 2026-11-16. Branch `feature/object-capture`.
Status: **code ready behind a build flag; the answer needs one scan on the owner's iPhone 17 Pro.**

## 1. Answer in one paragraph

**Partly yes, by the SDK; unproven on the device.** RealityKit has a public `PhotogrammetrySession.Request.poses`
(iOS 17+) that returns, per input image, a camera position and orientation "with respect to the estimated coordinate
system", and since iOS 26 the same `Pose` carries the estimated pinhole intrinsics. Images written by
`ObjectCaptureSession` also carry their own ARKit camera transform, intrinsics and the capture's bounding box, readable
through `PhotogrammetrySample(contentsOf:)` (iOS 18+). Apple does **not** document that the "estimated coordinate
system" is the frame of the `.modelFile` output, and Apple's own iOS sample (GuidedCapture) ignored `.poses` with
"Not supported yet". So the two open facts are (1) whether `.poses` returns on iOS on-device and (2) whether its frame
equals the USDZ's frame. The flag-gated build below records everything needed to settle both from one real scan.

## 2. What the SDK says (Xcode 27.2, iPhoneOS 27.2 SDK, `RealityFoundation.swiftinterface`)

| API | Availability | Gives |
|---|---|---|
| `PhotogrammetrySession.Request.poses` / `Result.poses(Poses)` | iOS 17.0+ | `Poses.posesBySample: [Int: Pose]`, `Poses.urlsBySample: [Int: URL]` (sample id to input file) |
| `PhotogrammetrySession.Pose` | iOS 17.0+ | `translation: SIMD3<Float>`, `rotation: simd_quatf`, `transform` ("unit scale") |
| `Pose.intrinsics: simd_float3x3?`, `Pose.lensDistortionData` | **iOS 26.0+** | estimated pinhole matrix of the input image; radial lookup table |
| `PhotogrammetrySample(contentsOf:)` | iOS 18.0+ | `camera: Camera?` (`intrinsics`, `transform`, `calibrationData`), `boundingBox: simd_float4x4?`, `gravity`, `captureTime` |

Docs: [PhotogrammetrySession.Pose](https://developer.apple.com/documentation/realitykit/photogrammetrysession/pose),
[PhotogrammetrySession.Poses](https://developer.apple.com/documentation/realitykit/photogrammetrysession/poses)
("mapping from the sample ID to the 6DOF algorithmically estimated pose … with respect to the estimated coordinate
system"; `urlsBySample` "simplifies the visualization of which image in the input folder corresponds to a given computed
pose"), [WWDC23 10191 Meet Object Capture for iOS](https://developer.apple.com/videos/play/wwdc2023/10191/) ("You can now
request a high-quality pose for each image … returned early in the reconstruction process before the model is
generated"; the session also says iOS reconstruction "works the same on iOS as on macOS", reduced detail only).
Against: [forum 739833](https://developer.apple.com/forums/thread/739833) (GuidedCapture's `case … .poses, .pointCloud:
// Not supported yet`, no Apple answer). DTS on capture metadata: [forum 840946](https://developer.apple.com/forums/thread/840946)
(images from `ObjectCaptureSession` carry the camera transform, intrinsics and calibration, read-only).

Not documented anywhere found: the pose frame's origin, axes and units relative to the model file; the camera axis
convention (assumed ARKit/RealityKit: camera looks down −Z, +Y up, image x right; to be confirmed on the device data).

**iOS needed.** Poses: iOS 17 (the repo's deployment target, `app.config.ts` / podspec). Estimated intrinsics: iOS 26;
capture camera and bounding box: iOS 18. The test phone (iPhone 17 Pro, current iOS) has all three; the code checks
`#available` for each and leaves a part out where it is missing.

## 3. What is recorded per kept frame

Evidence selection (`selectObjectCaptureEvidence`) now writes `Evidence/sources.json`: the `Images/` file name each slot
was picked from. After a successful reconstruction that asked for poses, `Evidence/poses.json` is written (before
`Images/` is deleted), one record per slot, matched to the reconstruction sample by file name through `urlsBySample`:

| Field | Meaning |
|---|---|
| `frame` | evidence slot 0…9 = `Evidence/NN.jpg` = the `frames` file of the same index in the evidence upload |
| `image` | the capture HEIC as stored: `width`, `height`, EXIF `orientation` (the intrinsics are in these pixels) |
| `evidenceFrame` | the JPEG as sent: upright (orientation applied) and downscaled to ≤ 1600 px |
| `pose` | `.poses` estimate: `translation` [x, y, z], `rotation` quaternion [x, y, z, w] |
| `intrinsics`, `intrinsicsSource` | [fx, fy, cx, cy]; `pose` (iOS 26 estimate) or else `capture` (ARKit, stored in the image) |
| `captureTransform` | ARKit camera-to-world of the capture session, 16 numbers column-major |
| `captureBoundingBox` | the capture's bounding-box transform in that ARKit world, 16 numbers column-major |

The file also carries `posesStatus`: `OK` (the request returned), `FAILED` (it raised a request error; the scan is not
failed by it) or `MISSING`. The file name stays on the phone; the upload carries the rest.

Mapping evidence frame pixels to stored-image pixels: undo the EXIF orientation (`image.orientation`), then scale by
`image.width / evidenceFrame.width` (after the swap for orientations 5–8). Both are exact; the server does it.

## 4. From the phone's frame to the GLB the server holds

- The phone uploads `Models/model.usdz` from `.modelFile(detail: .reduced)`. The worker (`apps/worker/src/convert.ts`,
  `USDZ_IMPORT_SCRIPT`) imports it in Blender with `scale = metersPerUnit` (logged as `KEYIF_USDZ_SOURCE`) and exports
  glTF with `export_yup=True`. For a Y-up USD (Object Capture's) Blender's import rotation and the export rotation cancel:
  **axes are unchanged, units are metres**. If a stage reports Z-up, the server must apply that rotation to the poses.
- `normalizeGlb` (`apps/worker/src/glb.ts`) then **translates** the model by (−cx, −minY, −cz) of its bounds (centred on
  X/Z, standing on Y = 0) and does not record the offset. A pose must get the same translation; the server can recompute
  it from the converted GLB's bounds before normalising, or the worker can store it (worker change, not made here).
- Later repair steps (floor removal etc.) change geometry, not the frame; the pose stays valid for the raw scan's frame.
- Open: whether `.poses`' estimated frame **is** the USDZ's frame. If it is not, `captureTransform` and
  `captureBoundingBox` give a second route: the on-device model is expected to be expressed in the capture bounding box's
  frame, and the rigid transform between `pose` and `captureTransform` across the ten frames shows whether the two
  frames differ by one fixed similarity (it should, if both are right).

## 5. Size

Ten frames with every part, six-digit numbers: about 7 KB of JSON (7,023 characters for the API test's full set), under
the new 16 KB field limit; without the two diagnostic matrices about 3 KB. Stored in `assets_3d.capture_facts` (`Json?`, `apps/api/prisma/schema.prisma`):
no migration. Phone side: one extra file of the same size in `Evidence/`, deleted with the frames.

## 6. What was built (flag `EXPO_PUBLIC_OBJECT_CAPTURE_POSES=1`, off unless set)

- Swift: `ObjectReconstruction.swift` adds `.poses` to the request list only when JS asked (`poses: "1"` in
  `reconstructObjectWithEvidence`' options; an older native build ignores the key) **and** frames exist. A poses request
  error never fails the scan; its progress is not shown on the bar. `ObjectCaptureEvidence.swift`: `sources.json`, the
  record builder and the file read/write (ImageIO + simd, host-tested). The result carries `framePoses` (the file text).
- Mobile TS: `captureFacts.ts` `posesBuildEnabled()`, `framePosesOf()` (strict, closed shape) and `captureFactsOf(…,
  { poses })`: v2 when the flag is on, frames will be sent and the file is valid; otherwise v1 exactly as before.
- API: `capture-facts.ts` accepts v1 (unchanged) or v2 (v1 fields + `framePosesStatus` + `framePoses`, ≤ 10, unique
  slots 0…9, strict keys, finite ranges); `CAPTURE_FACTS_MAX_CHARS` 512 → 16,384 (also the multer field limit).
- Consent: poses are numbers about where the camera stood, no image content, and travel only with frames that are sent
  under the existing consent. **No consent text change.**

## 7. Before the owner's test build: one worker line

`apps/worker/src/repair/closed-side.ts` `phoneFact` reads only `schemaVersion === 1`; a v2 record would make the
closed-side phone fact UNKNOWN. It must accept 2 as well (`facts.schemaVersion !== 1 && facts.schemaVersion !== 2`).
Not changed here (another agent owns `apps/worker/src/repair/*`). Production is unaffected while the flag is off.

## 8. How the owner tests it

1. In the test worktree's `apps/mobile/.env.local` add `EXPO_PUBLIC_OBJECT_CAPTURE_POSES=1`, rebuild the dev client the
   usual way (native code changed: `expo prebuild` without `--clean`, then `pod install`, `xcodebuild`, install).
2. Scan a chair with consent on, send the model. The asset's `capture_facts` holds `schemaVersion: 2`.
3. Read `framePosesStatus`: `OK` answers "does iOS give poses on-device"; `FAILED`/`MISSING` means no (then the
   `captureTransform` route of section 4 is the fallback).
4. Frame check (server side, next slice, no paid call): render the converted GLB with each frame's pose and intrinsics
   (after the normalise offset) and overlay the evidence frame. Aligned silhouettes = same frame; a constant offset or
   rotation = a fixed transform to estimate once.

## 9. Recommendation

Ship nothing to production on this. Run the one test scan; if `OK` and the overlay aligns, build slice 34(a) on the
`pose` + `intrinsics` fields and drop `captureTransform`/`captureBoundingBox` from v2 (they are spike diagnostics). If
`.poses` fails on iOS, use the capture transform route and solve the ARKit-world-to-model transform from the bounding
box, checked by the same overlay.

## 10. Checks run

Mobile `tsc --noEmit`, jest `objectCaptureFacts` + the four object-capture screen/upload suites; API `tsc --noEmit`,
`vitest run src/assets`; eslint on changed TS files; Swift host test `run-host-tests.sh evidence util`; Swift type-check
of every module file except `CapabilitiesModule.swift` against the iPhoneOS 27.2 SDK (`swiftc -typecheck -target
arm64-apple-ios17.0`). `CapabilitiesModule.swift` needs ExpoModulesCore, and this worktree's generated `ios/Pods`
project predates OC-06 (no `ObjectCaptureEvidence.swift`), so a full `xcodebuild` needs `pod install` first; its change is
one forwarded parameter.

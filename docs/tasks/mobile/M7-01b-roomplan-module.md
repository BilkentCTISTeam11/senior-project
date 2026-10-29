# M7-01b — RoomPlan Expo module (iOS) and device QA

Status: open (after M7-01a is committed)

Part 2 of 2. Read `M7-00-plan.md` and `M7-01a-…` (its `CaptureResult` type is the contract).

## What to build
1. **Local Expo module** `apps/mobile/modules/room-capture`, `platforms: ["apple"]`.
   - Option: add capture to the existing `capabilities` module instead. Pick the smaller change and say which.
   - Android/web keep the JS stub (`UNSUPPORTED`).
   - JS: `startCapture(): Promise<CaptureResult>`; `isSupported` comes from the existing `capabilityClass === 'A'`.
2. **Swift, with these traps handled:**
   - Present a host `UIViewController` full-screen, on the main queue, from
     `appContext.utilities.currentViewController()`. It must stay safe with `enableSceneSupport`.
   - `RoomCaptureView` has no Done/Cancel buttons, so the host provides them.
   - Two-step finish:
     1. Done → `captureSession.stop()`;
     2. `captureView(shouldPresent:error:)` returns `true`;
     3. `captureView(didPresent:processedResult)` shows the processed result;
     4. the user confirms → resolve with the result.
   - Use the view's built-in processing **or** your own `RoomBuilder(options: [.beautifyObjects])`, not both.
   - `RoomCaptureViewDelegate` inherits `NSCoding`, so implement `init?(coder:)` and `encode(with:)`.
   - Reject a second `startCapture` while one runs (`BUSY`).
   - Check `AVCaptureDevice.authorizationStatus` first (`CAMERA_DENIED`).
   - App backgrounding or a session error ends the scan (`RoomCaptureSessionDelegate` `didEndWith error`). Reject with
     `INTERRUPTED`; it cannot be resumed.
   - Cancel → `CANCELLED`. Processing failure → `PROCESSING_FAILED`.
   - Map `CapturedRoom.Object.Category` with an explicit `switch` (plus `@unknown default` → `"unknown"`).
   - Serialize walls, doors, windows, openings, objects and floors exactly as the `CaptureResult` type:
     - `identifier`, `parentIdentifier`;
     - the transform as 16 floats, column-major;
     - dimensions;
     - `polygonCorners`;
     - `isOpen` where the API has it.
   - No images, mesh or USDZ.
3. **`NSCameraUsageDescription`** via `app.config.ts` `ios.infoPlist`, with Turkish through `locales`. `ios/` is
   gitignored.
4. **`__DEV__`-only "Share raw scan JSON"** on the review screen (system share sheet), so we can record real scans.
5. **Golden tests:** the orchestrator records 2–3 real rooms on the iPhone 17 Pro and adds them as fixtures. Add
   golden tests that normalize them and check sane bounds (walls ≈ measured, openings on walls, objects inside the
   floor).

## Verify
- jest / typecheck / eslint;
- `expo prebuild --platform ios` (module links);
- `expo export`.

The orchestrator builds and installs the dev client on the iPhone (`docs/ops/mobile.md`) and runs the device QA. Do
not commit. Report files and the Swift module API.

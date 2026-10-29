# M7-03b — Object capture: iOS module (part 1) and the vendor "Scan a product" flow (part 2)

Status: open

Branch `feature/mobile-m7`, after M7-03a (the API accepts USDZ). Read `docs/tasks/mobile/M7-00-plan.md`,
`M7-01b-roomplan-module.md`, `M7-01b-review-fixes.md` (presentation lifecycle lessons) and `M7-02-ar-preview.md` with
`M7-02-review-fixes.md` (`ARQuickLookPresentation`). SRS: FR-AST-01/02, FR-MOB-05 (touch targets), NFR-USE-08, CON-06,
CON-07.

There are **two parts**. Do part 1, report, and wait. Part 2 comes after my review.

## Decisions (product owner, 2026-10-09 — do not change)
1. **Vendors only.** An approved vendor scans one of their own products on a supported iPhone. The model is uploaded as
   a vendor scan (`TIER3_VENDOR_SCAN`) to `POST /vendor/products/:productId/assets/upload` and waits for admin review.
2. **On-device pipeline, as in the owner's prototype:** `ObjectCaptureSession` (guided capture) →
   `PhotogrammetrySession` with `.reduced` detail → `model.usdz`. The app uploads the USDZ, and the worker converts it
   (M7-03a).
3. Android and web: no capture. Vendors there use the web panel to upload a file (unchanged).

## Reference: the owner's prototype (read only — do not build or edit it, do not copy it wholesale)
`~/projects/object capture 3d/mobile/objectCapture3d/objectCapture3d/`. Port these parts:
- `Features/ObjectCapture/ViewModels/ObjectCaptureViewModel.swift`:
  - the session state machine and feedback;
  - flip and new pass;
  - the manual shot;
  - the camera-readiness timeout;
  - pause when the app leaves the foreground.
- `Features/ObjectCapture/Views/ObjectCaptureContainerView.swift`: SwiftUI `ObjectCaptureView` and the controls.
- `Services/PhotogrammetryService/PhotogrammetryService.swift`:
  - `sampleOrdering = .sequential`;
  - `featureSensitivity = .high`;
  - the checkpoint directory;
  - `.modelFile(url:detail: .reduced)`.
- `Features/ObjectCapture/Storage/ObjectCaptureFolderManager.swift`: the Images / Snapshots / Models folders.

Do **not** port these:
- auth, `HTTPClient` and repositories;
- `LocalObjectStore` and the design system;
- the RealityView preview, `SaveObject` and `MyObjects`.

Strings come from JS (item 3). There are no English literals in Swift.

---

## Part 1 — iOS native module + TypeScript wrapper

Everything goes in `modules/capabilities`, the same module as RoomPlan and AR.

### Native
1. **Simulator and availability.**
   - Wrap every Object Capture source file (or its body) in `#if !targetEnvironment(simulator)`. The simulator SDK does
     not have these APIs.
   - On the simulator, `getObjectCaptureSupport()` returns `'unsupported'` and every other new function rejects with
     `UNSUPPORTED`.
   - Add `RealityKit` to `s.frameworks` in the podspec.
   - **`getObjectCaptureSupport(): 'supported' | 'unsupported'`** returns `supported` only when
     `ObjectCaptureSession.isSupported && PhotogrammetrySession.isSupported`. That means a LiDAR iPhone on iOS 17+.
2. **One active operation for the whole module.**
   - Replace the separate checks with one `activeOperation` enum: `room`, `ar`, `objectCapture` or `reconstruction`.
   - Every entry point checks it and rejects with `BUSY`. That includes the existing room capture and AR functions,
     and `discardObjectCapture` (BUSY while that capture is reconstructing).
3. **Labels.**
   - The capture UI takes a `labels: Record<string, string>` dictionary from JS (i18n), like `startCapture`.
   - It covers every button, hint and feedback message of the ported UI.
   - The keys go under `objectCapture.native.*` in tr/en. Turkish is informal, like the rest of the app.
4. **`startObjectCapture(labels, meta): Promise<{ captureId: string; imageCount: number }>`**, where
   `meta = { productId, productName, vendorId }`.
   - **Folder:**
     - create `Application Support/object-capture/<captureId>/{Images,Snapshots,Models}`, where `captureId` is a new
       UUID;
     - exclude it from iCloud backup;
     - write `meta.json` (meta plus `createdAt`) **before** the session starts.
   - **Presentation:** present the ported SwiftUI capture UI full screen in a `UIHostingController`, from
     `appContext.utilities.currentViewController()`.
   - **Camera permission:** handle it like RoomPlan. Request it when it is `notDetermined`, and reject with
     **`CAMERA_DENIED`** when it is denied. Wait for scene activation after the alert, as M7-01b does.
   - **Storage:** before starting, require at least 1.5 GB free (`volumeAvailableCapacityForImportantUsage`).
     Otherwise reject with `STORAGE_FULL`.
   - **Settle:**
     - resolve or reject only after the session has reached `.completed` or `.failed` and has been released;
     - a `PhotogrammetrySession` must never start while an `ObjectCaptureSession` is alive;
     - settle exactly once, with the safety net for a lost dismissal completion and handling for a dismissal during
       the present animation (M7-01b and M7-02 patterns);
     - disable the idle timer and restore the saved value on every exit.
   - **Concurrency:** call `ObjectCaptureSession` APIs on the main actor. From Expo's `.runOnQueue(.main)` closures,
     wrap them in `MainActor.assumeIsolated`.
   - **Background:** pause on `UIApplication.willResignActiveNotification` and resume on `didBecomeActiveNotification`.
     Do not use SwiftUI `scenePhase`: it is unreliable inside a `UIHostingController`.
   - **Errors:** `UNSUPPORTED`, `CAMERA_DENIED`, `STORAGE_FULL`, `CANCELLED`, `INTERRUPTED`, `BUSY`, `CAPTURE_FAILED`.
     - `CANCELLED` and `CAPTURE_FAILED` delete the folder.
     - `INTERRUPTED` keeps the images; JS finds the capture again through `listObjectCaptures()`.
5. **`reconstructObject(captureId): Promise<{ uri: string; bytes: number }>`.**
   - It runs `PhotogrammetrySession` on `Images`, with `Snapshots` as the checkpoint directory, and writes
     `Models/model.usdz`.
   - **Progress:** it emits `onObjectReconstructionProgress { captureId, fraction }` (module `Events`), throttled to at
     most 4 per second.
   - **Cancel:** `cancelReconstruction(captureId)` cancels it and rejects with `CANCELLED`, keeping the images.
   - It disables the idle timer while it runs.
   - **Interruption:** if the app is backgrounded and the session fails, reject with `INTERRUPTED` and keep the images.
     Calling it again retries.
   - **After success:** delete `Images` and `Snapshots` (about 1 GB) and keep only `Models/model.usdz` and `meta.json`.
   - **Errors:** `NOT_FOUND`, `RECONSTRUCTION_FAILED`, `INTERRUPTED`, `CANCELLED`, `BUSY`.
   - The result `uri` is a `file://` URL inside the app container.
6. **Local preview.**
   - Extend `presentARQuickLook` to accept a `file://` URL. Accept it only when the path, after resolving symlinks,
     is inside `Application Support/object-capture/`.
   - A local file skips the download and the cache, and keeps `allowsContentScaling = false`.
   - The remote rules from M7-02 stay unchanged.
7. **`discardObjectCapture(captureId): Promise<void>`** deletes the folder.
8. **`listObjectCaptures(): Promise<Array<…>>`** returns one entry per capture folder with `meta.json`:
   `{ captureId, imageCount, hasModel, bytes, createdAt, meta }`.
9. **IDs:** every function that takes a `captureId` rejects with `NOT_FOUND` unless `UUID(uuidString:)` parses it. Check
   this before building any path.
10. **Info.plist:** the existing `NSCameraUsageDescription` must also fit object capture. If it does not, propose new
    tr/en text in the report and leave the plist unchanged.

Keep the pure logic in small, reviewable functions: the free-space check, path containment, UUID validation, the label
lookup and the progress throttle. There is no XCTest target.

### TypeScript (`src/objectCapture/`)
11. A typed wrapper like `src/capture/capture.ts`.
    - Use `requireOptionalNativeModule`.
    - Fall back to unsupported on Android, on web and on older dev clients that lack the new functions.
    - Map each error code to a translated message.
    - Add a progress hook for the event.
    - Add an `objectCaptureLabels()` builder from i18n.

### Part 1 tests and verification
- Jest:
  - the wrapper fallbacks (Android, web, missing functions);
  - error mapping;
  - the label builder (every key exists in tr and en);
  - progress hook subscribe and unsubscribe.
- Run mobile eslint, typecheck and jest; `expo export --platform ios|android|web`; `expo prebuild --platform ios`;
  and the simulator-only pod `xcodebuild`.
- Confirm that RoomPlan and AR still compile and that their BUSY behaviour still works with the shared
  `activeOperation`.
- Report, then stop.

---

## Part 2 — vendor screens, upload, status, resume

12. **Entry card.**
    - On the vendor overview (`src/vendor/VendorOverview.tsx`), add a "Scan a product in 3D" card.
    - Show it only on iOS with `getObjectCaptureSupport() === 'supported'` and vendor status `APPROVED`.
    - There is no role gate: `VendorAssetsController` lets any member upload.
    - The vendor tools list does not change.
13. **Routes.** Put them inside the `VENDOR_USER` `Stack.Protected` in `src/app/_layout.tsx`.
14. **Resume.** On entry, call `listObjectCaptures()`.
    - For captures whose `meta.vendorId` is the current vendor, offer "Continue" (reconstruct, or upload if `hasModel`)
      or "Discard", before the product picker.
    - Captures from another account only offer "Discard".
15. **Pick a product.**
    - Load `GET /vendor/products` (paged). Searching by name on the client over the loaded pages is fine.
    - Each row shows the thumbnail, the name and the model state from `asset`: none, in review, live, or rejected.
    - That `asset` sorts the current version first, so a newer version in review can be hidden behind it. Label it
      "current model" and do not claim it is the latest.
16. **Before you scan.** A short tips screen, then Start:
    - steady lighting;
    - the object on a plain surface;
    - walk around it slowly;
    - flip it if the bottom matters.
17. **Capture** runs natively. Errors show the translated messages.
18. **Reconstruct.**
    - A progress bar with the percentage, and Cancel.
    - A note that it can take a few minutes and the app must stay open.
19. **Review.** Show the file size, plus "Preview" (local Quick Look), "Upload" and "Discard".
20. **Upload with `XMLHttpRequest`.** Not the shared client: its fetch always applies the 20 s timeout and has no
    upload progress.
    - **Request:**
      - `multipart/form-data` with field `file = { uri, name: 'model.usdz', type: 'model/vnd.usdz+zip' }`;
      - `xhr.timeout = 300000`;
      - progress from `xhr.upload.onprogress`;
      - Cancel calls `xhr.abort()`.
    - **Auth:** the token comes from `useSession.getState().getValidAccessToken()`. On a 401, call `refresh()` once and
      retry. If that fails too, call `onUnauthorized()`. Check `src/api/` for the exact names.
    - **Errors:**
      - 403 → `refetchVendorStatus(queryClient, 403, body)`. This controller is `approvedOnly`, so it sends
        `VENDOR_NOT_APPROVED`.
      - 413 (over 60 MB, from multer) and 400 `ASSET_FORMAT` → translated messages.
    - **After a 202:** keep the returned asset id, then discard the local capture.
21. **Status.**
    - Poll `GET /vendor/products/:productId/assets/:assetId` with the id from the 202. If that route does not exist,
      use the list endpoint and pick that id.
    - Poll every 3 s while the asset is `PENDING`, `CONVERTING` or `VALIDATING`. Stop when the screen loses focus, and
      stop after 10 minutes at most.
    - Final states:
      - `ADMIN_REVIEW` → "Sent for review";
      - `VALIDATED` → live;
      - `REJECTED` / `FAILED` → the reason.
    - **Reason:** `rejectionReason` is a JSON string (`{"issues":[{code,params}],"text"}`, see the worker's
      `reason.ts`). Parse it like the web's `lib/assetReason.ts`. Copy the web `assetIssues.*` keys into mobile tr/en,
      including the M7-03a USDZ codes, and fall back to `text`.
    - Offer "Open in web panel" (the panel route with `/vendor/products/<id>/model`) and "Done".
22. **Polish.**
    - i18n tr/en for everything.
    - Accessibility labels on every control.
    - Touch targets ≥ 44 pt.
    - Dynamic Type up to the app's 1.6 cap.

### Part 2 tests and verification
- Jest:
  - the entry-card visibility rules (platform, support, status);
  - the upload XHR:
    - field, name and type;
    - the 300 s timeout;
    - progress;
    - 401 → refresh → retry once;
    - 403 → vendor status refetch;
    - 202 → discard;
  - polling start and stop and the final states;
  - parsing `rejectionReason`;
  - resume handling, including other-account captures.
- Mobile web e2e: the vendor overview on web has no scan card, and the scan routes are not reachable for a customer.
- Run mobile eslint, typecheck, jest, the full `test:e2e:web` and `expo export --platform ios|android|web`.
- Write `M7-03b-verification.md` with the device QA steps. The owner runs them later, for all of M7 together:
  - a full scan of a chair-sized object with one flip;
  - reconstruction progress, then the local preview at true scale;
  - an upload over Wi-Fi, then the status reaches "Sent for review"; the admin approves on the web panel;
  - the product page then shows the 3D preview and "View in your room" (M7-02);
  - Cancel at each step;
  - background the app during reconstruction, then retry;
  - kill the app after capture, then resume;
  - a non-LiDAR iPhone or an Android device shows no card.

## Rules (both parts)
- No new npm dependencies.
- No physical-device build or install (I do that).
- `expo prebuild --platform ios` and the simulator-only pod `xcodebuild` are fine.
- Do not touch Android native files.
- Do not commit. Do not restart servers.

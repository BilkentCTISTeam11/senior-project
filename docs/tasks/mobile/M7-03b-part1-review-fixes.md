# M7-03b part 1 review fixes (Mobile App Builder review)

Apply these to the uncommitted M7-03b part 1 work. Same rules as part 1:
- no new dependencies;
- no physical-device build or install;
- prebuild and the simulator-only pod `xcodebuild` are fine;
- do not commit;
- do not restart servers;
- do not apply the dev DB migration.

Line numbers are from the review; re-check them.

## Must fix
1. **The controls panel covers about half of the camera view** (`ObjectCaptureModel.swift` ≈182–192).
   - The `ScrollView` takes the height the `Spacer` leaves, so the 0.8-opacity panel hides the lower half of
     `ObjectCaptureView`. That half holds the bounding-box handles, the base of the object and the capture dial.
   - Fix: make the panel only as tall as its content, e.g. `ViewThatFits(in: .vertical) { controls; ScrollView {
     controls } }` inside a `maxHeight` of about 35% of the screen.
   - Keep it usable at the app's 1.6 text-size cap.
2. **A capture that fails because of backgrounding is reported as `CAPTURE_FAILED` and deletes the images**
   (`ObjectCaptureModel.swift` ≈66–72, 87; `ObjectCapturePresentation.swift` ≈155).
   - The flag `inactive` is cleared on `didBecomeActive`, so a session that only reaches `.failed` on resume is mapped
     to `CAPTURE_FAILED`. A phone call in the middle of a scan then loses every photo.
   - Fix: use a sticky "was backgrounded" flag (like `ObjectReconstruction.swift` ≈30–33), plus a 5 s grace window
     after the app becomes active. A failure while the flag is set or inside that window maps to `INTERRUPTED`, which
     keeps the images.

## Should fix
3. **Camera-timeout message.**
   - Show the 12 s camera/tracking timeout message only in the initializing, ready and detecting phases, like the
     prototype (`ObjectCaptureViewModel.swift` ≈774–780).
   - Change the text: it must not tell the user to cancel once photos exist.
   - Hide or disable Cancel while finishing (saving photos), so a tap cannot discard a finished scan.
4. **The wait for the session to be released has no limit** (`ObjectCapturePresentation.swift` ≈115–121, 149).
   - After about 10 s, settle the promise anyway and restore the idle timer.
   - Keep `activeOperation = .objectCapture` until the session is really released, so photogrammetry still cannot
     start while a capture session is alive. Log the case.
5. **`pause()` and `resume()` in states where the session is not interactive** (`ObjectCaptureModel.swift` ≈46, 71–72).
   - Call them only in ready, detecting and capturing, like the prototype's `isInteractiveSessionState`.
   - If the session reaches `.ready` while the app is inactive, pause it then.
6. **Empty capture folders.** When the outcome is `INTERRUPTED` and `imageCount == 0`, discard the folder. Then
   `listObjectCaptures` never offers a capture with no photos.
7. **After a flip.** After `beginNewScanPassAfterFlip()`, call `resume()` if the session is still paused and the app is
   active. Add "after a flip, Detect becomes enabled again" to the device QA steps in `M7-03b-verification.md`.
8. **Polling.**
   - The 10 Hz poll re-renders the whole view, including `ObjectCaptureView`, on every tick. Assign `@Published`
     values only when they change.
   - Or switch to the session's async update sequences (`stateUpdates`, `feedbackUpdates`, …) like the prototype,
     whichever is simpler and safe.
9. **`getObjectCaptureSupport` deadlock risk** (`CapabilitiesModule.swift` ≈69–72). It uses
   `DispatchQueue.main.sync` from the JS thread. Compute the value once on the main thread (e.g. in `OnCreate`), cache
   it, and return the cached value.
10. **Final progress event** (`ObjectReconstruction.swift` ≈100). Always emit `fraction = 1.0`, bypassing the throttle.

## Accepted (document in `M7-03b-verification.md`)
Prototype features that were dropped on purpose:
- point-cloud review;
- the Restart Camera and Retry buttons (Cancel, then start again);
- the pass number;
- the flip screen that hides the camera while paused.

Then run:
- mobile eslint, typecheck and jest;
- `expo prebuild --platform ios`;
- the simulator pod `xcodebuild`;
- the device-SDK Swift typecheck you used in part 1.

Update `M7-03b-verification.md`. Report files and results, then stop. Part 2 comes after.

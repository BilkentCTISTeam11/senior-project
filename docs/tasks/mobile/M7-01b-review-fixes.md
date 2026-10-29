# M7-01b review fixes (Mobile App Builder review)

Apply these to the uncommitted M7-01b work. Same rules:
- no npm dependencies;
- no physical-device build or install (I do that);
- prebuild and simulator-only `xcodebuild` are fine;
- do not commit;
- do not restart servers.

Line numbers are from the review; re-check them.

1. **Auto-lock kills a good scan** (`RoomCaptureHost.swift` ≈ 96, `tearDown` ≈ 173–184).
   - Nothing disables the idle timer. With Low Power Mode, Auto-Lock is 30 s, and walking without touching the screen
     locks the phone: `didEnterBackground` fires, the scan ends with `INTERRUPTED` and is lost.
   - Fix: save `UIApplication.shared.isIdleTimerDisabled`, set it to `true` right before the session runs, and restore
     the saved value in `tearDown` on every exit path.
   - Add the step to the QA checklist: Low Power Mode on, a scan longer than 30 s without touches.
2. **First permission grant can fail immediately** (`CapabilitiesModule.swift` ≈ 53–58, 68–75;
   `RoomCaptureHost.swift` ≈ 88).
   - The `requestAccess` callback can run while the scene is still `.foregroundInactive` (the system alert is
     closing).
   - Fix: when the scene is `.foregroundInactive`, wait once for `UIScene.didActivateNotification`, with a timeout of
     about 3 s, then present. Fail with `INTERRUPTED` only when the scene is really in the background. Keep the
     existing background observer.
3. **Dismiss during the present animation leaves the user stuck and every later scan BUSY**
   (`CapabilitiesModule.swift` ≈ 104–108, `RoomCaptureHost.swift` ≈ 87, 106–125).
   - Fix: if `host.isBeingPresented` (or a transition is running), dismiss in the transition coordinator's
     completion.
   - In any case, `settle` must run: as a fallback, settle the promise and reset BUSY even if the dismiss completion
     never comes, e.g. a short `DispatchQueue.main.asyncAfter` safety net guarded by the existing `finishing` flag.
   - Let Cancel dismiss the host when its phase is already `.ended`.
4. **Cancel and interruption start a needless processing pass** (`RoomCaptureHost.swift` ≈ 180–182). Keep the
   delegates set while calling `captureSession.stop()` (the callbacks already ignore anything outside the right
   phase, and `shouldPresent` returns false outside `.processing`), then clear them.
5. **Double tap on Start** (`capture.tsx` ≈ 34, 40, 74–75): guard with a `useRef` flag instead of React state, so a
   second tap in the same frame is ignored without a BUSY toast. Re-enable the button only when the first call has
   settled.
6. **Turkish tone** in `src/i18n/locales/tr.json`: make the new `capture.errors.*` and `capture.native.*` strings
   informal, like the rest of the block ("dene", "başlat", "et"…). The Turkish `NSCameraUsageDescription` stays as
   it is.
7. **Tests:**
   - jest for item 5;
   - Swift logic that can be unit-tested stays as it is; there is no XCTest target.
   - Add the four device QA steps (items 1–4) to `M7-01b-verification.md`.

Then run:
- mobile eslint / typecheck / jest;
- `expo prebuild --platform ios` if native files changed;
- the simulator-only pod `xcodebuild`.

Report files and results.

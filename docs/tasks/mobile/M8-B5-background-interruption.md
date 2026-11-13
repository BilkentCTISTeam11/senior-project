# M8-B5 — background interruption message (retest first, then a narrow fix)

Status: **closed without implementation, 2026-10-31**: the device retest passed (M7-qa-status.md row B5), so no fix is needed. Original status: spec, 2026-10-30. Branch: a new branch off `main` (not `feature/p3-0-home-model`). Not yet architect-reviewed.
Source: [M7-qa-status.md](M7-qa-status.md) row B5, [ROOMPLAN-HANDOFF-2026-10-29.md](ROOMPLAN-HANDOFF-2026-10-29.md)
"Open items", [M7-06e-phone-test-fixes.md](M7-06e-phone-test-fixes.md) §1, [M7-06e-verification.md](M7-06e-verification.md).

## 1. Purpose
- B5 is listed as open: when the app goes to the background during a single-room RoomPlan scan, the scan stops and the
  next one starts from zero (expected: RoomPlan cannot resume), but **no "interrupted" message** is seen.
- Close B5 with device evidence. Make the root cause visible on the device if B5 still fails, and fix only that.
- Do not change single-room capture behaviour beyond this. CON-12 holds: nothing new is stored. The only new output is
  DEBUG-only console log lines with lifecycle names, phases and error codes (no geometry, no images).

## 2. Findings (code on `main` / this branch, HEAD f79497d)

### 2.1 The reported failure predates the fix
- B5 was observed in the 2026-10-09/10 phone test with the **dev client built 2026-10-09**
  (`M7-qa-status.md` lines 12 and 25; results committed in `f59afdb`, 2026-10-10 00:43).
- At that time the catch block in `src/app/rooms/capture.tsx` reported errors only with `toast.show(...)`
  (`git show 7ab3acb~1:apps/mobile/src/app/rooms/capture.tsx`). The toast fired while the app was in the background
  and auto-dismissed. That matches "no message".
- The fix `7ab3acb` (M7-06e, 2026-10-10 11:31) replaced the toast with a persistent inline message. `5bd2e12` (M7-05,
  2026-10-11) moved it into `ErrorText` with a foreground-deferred VoiceOver announcement.
- The fix is present on this branch (`git merge-base --is-ancestor 7ab3acb HEAD` → true).
- **Nothing records a device retest of B5 after the fix.** `M7-qa-status.md` (status 2026-10-13) still says "To fix in
  M7-06e". `M7-06e-verification.md:141` itself calls the cause "plausible, unproven" and asks for owner device QA
  (step at line 137). The handoff carried the stale row forward.

### 2.2 Current path, hop by hop (all should produce the message)
1. **Native, host observer.** `RoomCaptureHost.viewDidAppear` registers `UIScene.didEnterBackgroundNotification` for
   its own scene → `end(.failure("INTERRUPTED"))` (`ios/RoomCaptureHost.swift:334-338`).
2. **Native, module observer (backup).** `startCapture` registers `UIApplication.didEnterBackgroundNotification` →
   `finishCapture(.failure("INTERRUPTED"))` (`ios/CapabilitiesModule.swift:270-272`). It is active from Start,
   including the camera-permission wait and the presentation animation.
3. **Other RoomPlan ends.** If RoomPlan ends the session itself while `.scanning`, `didEndWith` maps the error with
   `errorCode` (nil or internal → `INTERRUPTED`, tracking → `TRACKING_LOST`, heat → `TOO_HOT`)
   (`RoomCaptureHost.swift:536-551`, `571-580`). All of these have messages.
4. **`end` → teardown → completion.** `end` runs `tearDown()` (phase `.ended`, stops the session, pauses the
   ARSession, removes observers) and calls the module completion once (`RoomCaptureHost.swift:612-652`).
5. **Promise settles.** `finishCapture` sets `finishing`, dismisses the host and settles in the dismiss completion, or
   after the 2 s safety timer if UIKit drops the completion in the background (`CapabilitiesModule.swift:338-380`;
   reject at `357`, timer at `361`). If the process is suspended first, both run on resume. The settle is guarded by
   `captureID`, so it happens once.
6. **JS bridge.** `startCapture` awaits the native call (`src/capture/capture.ts:57-58`). The rejection carries
   `code: "INTERRUPTED"`, read by `captureNativeErrorCode` (`capture.ts:64-71`).
7. **Screen.** The catch maps `INTERRUPTED` → `capture.errors.INTERRUPTED` (`src/app/rooms/capture.tsx:89-109`) and
   calls `setMessage` (`:111`). Only `CANCELLED` is silent (`:92`). The message renders inline in a `Card` right above
   Start (`:146-148`) and stays until the next Start (`:67`) or unmount.
8. **Accessibility.** `ErrorText` sets `accessibilityRole="alert"` and an assertive live region
   (`src/ui/ErrorText.tsx:6-9`). `useAnnouncement` defers the iOS announcement until `AppState` is `active`
   (`src/ui/announce.ts:17-35`).
9. **Tests.** `src/__tests__/captureFlow.test.tsx:768-800` (rejection while active / inactive / background → inline
   message, one announcement on return, cleared by Start) and `:951-974`.

### 2.3 Ruled out by reading the code
- **Cancel instead of interrupt:** `CANCELLED` comes only from the Cancel button (`RoomCaptureHost.swift:369-372`).
  Background and dismissal paths reject `INTERRUPTED` (`:331`, `:337`, `:342`, `:365`).
- **Screen remount drops the state:** the root layout unmounts the `Stack` only while `status === 'booting'`
  (`src/app/_layout.tsx:34`). The foreground handler only refreshes the token (`src/auth/session.ts:292-305`) and never
  sets `booting` for an authenticated session. The principal id stays the same, so the guard at `capture.tsx:90`
  passes. `useMe` refetches on focus (`src/api/client.ts:42`), but `isPending` stays false with cached data, and the
  message card sits above the spinner branch anyway.
- **Message on an unmounted screen:** the native UI is a modal over `/rooms/capture`. The route stays mounted, and the
  message is set on that same screen.

### 2.4 Remaining hypotheses if the retest still fails (ranked)
1. **H1 — stale observation, already fixed** (most likely; §2.1). Evidence: the retest shows the inline message.
2. **H2 — the app was not backgrounded, only resigned active.** Examples: the app switcher held without leaving, or
   Control Centre / Notification Centre pulled down. No background notification fires, so we never end the scan. If
   ARKit loses camera frames meanwhile, RoomPlan may reset its world and the scan **visibly restarts from zero inside
   the RoomPlan view, with no message**. That is the literal wording of B5. Our code cannot observe the ARSession
   delegate, because RoomPlan owns it. Evidence: DEBUG logs show `willResignActive` / `didBecomeActive` with no
   `didEnterBackground`, and no `end` line.
3. **H3 — the promise settled but the screen state was lost.** This needs an unexpected remount (for example a
   session expiry on return, `_layout.tsx:27`, which navigates away). Evidence: the logs show `settle code=INTERRUPTED`,
   but the screen has no message, or the screen is a different route.
4. **H4 — the settle never reached JS.** For example a dev-client JS reload on return (Metro reconnect), which resets
   all state. Evidence: the logs show `settle`, plus a JS bundle reload in the Metro log.

Device log that tells them apart: the DEBUG lines in §3.1, read in Console.app from the iPhone 17 Pro filtered by
`B5:`, plus the Metro terminal.

## 3. Change list

### 3.1 Always: DEBUG-only lifecycle trace (no behaviour change)
- **`ios/RoomCaptureHost.swift`:**
  - Inside `#if DEBUG`, in `viewDidAppear` next to `sceneObserver`, add observers for
    `UIScene.willDeactivateNotification`, `didActivateNotification` and `didEnterBackgroundNotification` (own scene).
    Each logs `NSLog("B5: host %@ phase=%@", event, phaseName)`. Store them in a DEBUG-only array and remove them in
    `tearDown()`.
  - In `end(_:)` (`:612`), log `NSLog("B5: host end outcome=%@ phase=%@", code or "success", phaseName)` before
    `tearDown()`.
  - In `captureSession(_:didEndWith:error:)` (`:543` block), log the mapped code and whether `phase == .scanning`.
- **`ios/CapabilitiesModule.swift`:**
  - Inside `#if DEBUG`, log in the background observer closure (`:272`): `B5: module didEnterBackground`.
  - In `finishCapture` (`:339`), log `B5: module finish code=%@`.
  - In `settle` (`:346`), log `B5: module settle via=%@ code=%@` (`dismiss` or `timer`). Pass the source with a small
    flag; the 2 s timer path is `timer`.
- The log lines contain only event names, phase names and error codes. Release builds compile none of them.

### 3.2 Always: JS regression test for the order seen on a device
- **`src/__tests__/captureFlow.test.tsx`:** add a case where `AppState.currentState = 'background'`. Then:
  - `startCapture` is still pending;
  - the test emits `change('active')` first;
  - **then** the test rejects with `{ code: 'INTERRUPTED' }`.

  Expect the inline `capture-error` text to equal `capture.errors.INTERRUPTED` and exactly one announcement. This
  covers the resumed-process case where settle runs after the app is already active (§2.2 hop 5).
- Add a case where `useMe` refetches on focus after the rejection (invalidate `['me']`). The message must stay.

### 3.3 Conditional: only if the retest fails, and only for the cause the logs show
- **H2 (resign active, the scan silently restarts):** this needs an owner decision, because it changes capture
  behaviour.
  - **Proposal:** in the host, while `.scanning`, record `willDeactivate` time. On `didActivate`, if the scene was
    inactive for at least 1.5 s, end with `INTERRUPTED`.
  - Short glances under 1.5 s (a notification banner, a brief Control Centre pull) keep the scan.
  - Put the decision in a pure helper in `CaptureUtilities.swift`:
    `roomCaptureShouldInterrupt(inactiveSeconds: Double, phase: String) -> Bool` (true only for `"scanning"` and
    ≥ 1.5).
  - Unit-test it in `tests/CaptureUtilitiesTests.swift`.
  - Do not end during `.processing` / `.preview` on resign-active alone. Processing is local and survives a short
    inactive period.
- **H3:** keep the last capture error in a module-level store (for example a field in `useCaptureStore`, cleared on
  Start) instead of component state, so a remount still shows it. Add a Jest test that remounts `Capture` after the
  rejection.
- **H4 (dev-client reload only):** no product change. Note it in the verification doc and retest on a Release build.

### 3.4 Not changed
- Message text (existing keys):
  - `capture.errors.INTERRUPTED` EN: "The scan was interrupted. Start a new scan; it cannot be resumed."
    (`src/i18n/locales/en.json:1025`);
  - TR: "Tarama kesintiye uğradı. Devam ettiremezsin; yeni bir tarama başlat." (`tr.json:1022`).
  - No new key unless H2 is accepted. Then reuse the same key.
- Native error mapping, settle logic, the 2 s safety timer, raw-scan saving and CON-12 behaviour.
- **`MultiRoomProbeHost.swift` (DEBUG only), out of scope.** It mirrors the host (`:256-276`) and ends with a saved run
  and `endReason` on background (`requestEnd("background")`, `:579-590`). Its screen shows the result in a toast
  (`src/app/dev/multiroom.tsx:55`), which has the same weakness as old B5. The run list refresh (`:60`) shows it
  anyway. A trivial follow-up, if wanted: also put the saved summary in inline text. If H2 is confirmed, the probe
  needs the same rule, but in P3-2, not here.

## 4. Edge cases (expected behaviour with the current code; verify in the retest)

| Case | Notification | Expected result |
|---|---|---|
| Home / app switch during `.scanning` | scene + app `didEnterBackground` | `INTERRUPTED`, inline message on return |
| Background during `.processing` (after Done) | same | `end` sets `.ended`; `shouldPresent` declines (`RoomCaptureHost.swift:499`); `INTERRUPTED` message |
| Background during `.preview` | same | `INTERRUPTED`, message; the scan is lost (cannot resume) |
| Background after Confirm (success already settling, module `finishing`) | same | ignored by the `!finishing` guard (`CapabilitiesModule.swift:339`); review opens on return |
| Background during camera-permission alert or presentation animation | module observer | `INTERRUPTED` via `finishCapture`; deferred dismissal path (`:372-376`) |
| Lock screen | resign active, then background | as Home |
| Incoming call answered (full-screen call UI) | resign active, then background | as Home. Call declined from the banner: the app stays active, the scan continues |
| Control Centre / Notification Centre pull | resign active only | the scan continues, no message. If the scan visibly restarts → H2 (§3.3) |
| Cancel, then background | none relevant | silent (`CANCELLED`) |

## 5. Tests and checks
- **Jest:** `npx jest src/__tests__/captureFlow.test.tsx src/__tests__/announce.test.tsx` plus the full mobile suite.
- **Swift host tests** (pattern in `M7-03b-verification.md:118-122`):
  - `CaptureUtilitiesTests` with and without `-D DEBUG`, `-warnings-as-errors`;
  - if the H2 helper is added, its cases (`scanning`/1.49 → false, `scanning`/1.5 → true, `processing`/10 → false).
- **Typecheck:** all `modules/capabilities/ios/*.swift` for iOS 17 arm64, with and without `-D DEBUG`. The Release
  check confirms that the `B5:` logs are compiled out (`strings` on a Release binary shows no `B5:`).
- `expo export --platform ios`.

## 6. Owner phone retest (iPhone 17 Pro, fresh dev client from this branch; Console.app filtered by `B5:`)
1. Start a room scan, scan for about 10 s, press Home, wait 5 s, and return. **Expect:** the capture screen with the
   message above Start (TR "Tarama kesintiye uğradı…"). With VoiceOver, it is announced once.
2. Repeat, but lock the phone instead of pressing Home.
3. Repeat during "processing" (tap Done, then Home at once).
4. Pull down Control Centre for about 3 s during scanning and return. Note whether the scan continues or visibly
   restarts.
5. Tap Start again. The message disappears.
6. Send the `B5:` log lines from steps 1 and 4.

Pass: steps 1–3 show the message and step 5 clears it. B5 is then closed in `M7-qa-status.md` (the orchestrator
updates it). If step 4 restarts silently, take the H2 decision to the owner.

# M7-05 Part A — accessibility verification

Implemented on `feature/mobile-m7`, 2026-10-11. Part B (Reality Checker) is outside
this task. The initial work and the `M7-05-review-fixes.md` corrections are
uncommitted, on HEAD `632c05f`. The M7-06i files remain unchanged.

## Changes

| Audit item | Implementation |
| --- | --- |
| iOS announcements | Renamed to `ui/announce.ts`, `announce` and `useAnnouncement`. Use `announceForAccessibilityWithOptions(text, { queue: true })` on iOS where available; older clients wait 500 ms for modal dismissal. Android/web receive no explicit speech. Inline messages wait for foreground; clearing/unmount cancels pending foreground or legacy-timer speech. |
| RoomPlan error duplication | `capture.tsx` retains its inline alert/live region and no longer also shows a toast. Already-active native returns are covered. Cancellation stays silent; retry clears the alert. |
| Other error paths | ScanFlow explicitly announces errors only. Status announces terminal status/reason, cleanup failures, timeout and poll errors. `ErrorText` keeps its assertive live Text mounted while empty. Capture, ScanFlow, status reasons/timeouts/errors and the raw library keep their regions present before messages arrive. ToastViewport likewise retains its live container while empty. Raw-scan share/delete, AR and Settings withdrawal errors use the shared toast announcement. |
| Label-in-name | EN/TR Retry, Select product, Discard, Continue and idle AR names begin with the actual visible text. Busy AR uses the same Opening AR text for its label and visible content. |
| Object-capture step changes | AppBar receives `titleRef`; `flow.step` changes call `findNodeHandle(titleRef.current)` and `setAccessibilityFocus` on iOS and Android. The effect depends only on the step, so changing/clearing an error does not move focus or explicitly speak the title again. |
| Native object capture | A `.task(id: announcement)` waits for phase/hints to remain stable for one second, cancels when they change or the view disappears, and skips the last message spoken. Product name retains its header trait. The redundant combine modifier was removed from the already-single image-count Text. |
| RoomPlan processing | Done posts the localized processing announcement before stopping the session. Existing preview announcement is retained. |
| Ceiling stepper | Adjustable with shared min/max, increment/decrement actions and saved/saving locks. `accessibilityValue.text` uses new EN/TR `capture.ceilingValue` and contains only the value, e.g. “2.7 m”; the label supplies “Ceiling height”. Existing touch buttons remain available. |
| ListRow metadata | Interactive names compose `title, meta`; consent reads “Room scan consent, Withdraw.” `metaIsDecorative` excludes the language checkmark from speech and the label. Language rows expose `accessibilityState.selected`. All meta uses ink[700] (9.00:1 on white). |
| Settings sections | Account, App and Privacy have header roles and ink[700]. Contrast is 8.20:1 on Screen's ink[50] background (9.00:1 on white). |
| Leave confirmation | ScanFlow's modal content has `accessibilityViewIsModal`. |
| Consent hint | Disabled Start explains that the consent checkbox must be ticked first. |
| Duplicate progress/plan speech | The separate percentage is hidden from accessibility; the progress bar retains its value/text. Review and summary plans are hidden from accessibility while the nearby counts remain readable, avoiding the configurator-grid description. |
| Font scaling/tips | Summary/raw-library Text has explicit `MAX_FONT_SCALE`; object-capture components use the constant instead of literal 1.6. The object-capture tips card has a translated heading. |
| Web rename feedback | EditorMenu has a persistent `role="status"` region showing localized “Saved” only after a successful room rename; editing clears it. No-op/invalid/failed saves do not show success. |

Regression coverage includes helper iOS/Android/web behavior, toast integration,
inline announcement cleanup, active/inactive/background capture return and retry,
Android's persistent live regions, EN/TR control names, title focus on both
platforms, error-only queued speech, legacy delay/cancellation, language selection,
ListRow composition, ceiling actions/value/bounds/save locks, and web rename success.
Existing tests/selectors were updated only for the intended names and inline error
behavior. The browser capture spec now places its screenshot under the configured
test output directory and uses the consent row's complete accessible name.

## Review checks — 2026-10-11

| Check | Result | Log |
| --- | --- | --- |
| Mobile eslint (`--max-warnings 0`) | Pass | `/tmp/keyif-m7-05-review-mobile-lint-final.log` |
| Mobile typecheck | Pass | `/tmp/keyif-m7-05-review-mobile-typecheck-final.log` |
| Full mobile Jest | 60 suites passed; 835 passed, 1 existing TODO | `/tmp/keyif-m7-05-review-mobile-jest-final.log` |
| Full mobile browser e2e | 36 passed (2.9 minutes), existing servers only | `/tmp/keyif-m7-05-review-e2e.log` |
| Swift simulator SDK typecheck, warnings-as-errors | Pass | `/tmp/keyif-m7-05-review-swift-typecheck.log` |
| ObjectCapture iPhoneOS SDK typecheck, warnings-as-errors | Pass; typecheck only | `/tmp/keyif-m7-05-review-object-swift-typecheck-approved.log` |
| Simulator-only KeyifCapabilities pod build | Pass | `/tmp/keyif-m7-05-review-pod-build.log` |
| Protected-file hashes | All 32 files byte-identical | `/tmp/keyif-m7-05-review-protected.json` |
| Web changes in this review | None; 4 hashes unchanged, no web test rerun required | `/tmp/keyif-m7-05-review-web.json` |
| `git diff --check` | Pass | No output |

Review regression tests check queued speech and the 500 ms fallback, cancellation
when a legacy inline message clears, persistent empty-to-error-to-empty native
nodes, the persistent toast container, iOS/Android step focus without title
announcements, decorative language metadata/selected state, and the short ceiling
value. The focus tests initially spied on a copied module namespace; they now spy
on the actual React Native module and pass. The final review Jest run emits no
`act(...)` warnings.

The first device-SDK typecheck could not launch SwiftUI's State macro plugin
inside the sandbox; its approved retry passed without compiler diagnostics.
Browser and pod checks reused their approved access for macOS browser/cache
requirements, using the same no-server config and simulator-only target below.
No dependency installs, prebuilds, device builds, commits or server restarts were
performed in this review. Web files were not touched; the initial web test/typecheck
results below remain the evidence for the unchanged EditorMenu work.

## Initial implementation checks (before review)

| Check | Result | Log |
| --- | --- | --- |
| Mobile eslint (`--max-warnings 0`) | Pass | `/tmp/keyif-m7-05-mobile-lint-final.log` |
| Mobile typecheck | Pass | `/tmp/keyif-m7-05-mobile-typecheck-final.log` |
| Full mobile Jest | 59 suites passed; 825 passed, 1 existing TODO | `/tmp/keyif-m7-05-mobile-jest-final.log` |
| Full mobile browser e2e | 36 passed (3.1 minutes), existing servers only | `/tmp/keyif-m7-05-e2e-approved.log` |
| Web unit tests | 20 suites; 127 passed | `/tmp/keyif-m7-05-web-tests.log` |
| Web typecheck | Pass | `/tmp/keyif-m7-05-web-typecheck.log` |
| Changed web component/test eslint | Pass | `/tmp/keyif-m7-05-web-lint.log` |
| Swift simulator SDK typecheck, warnings-as-errors | Pass | `/tmp/keyif-m7-05-swift-typecheck.log` |
| ObjectCapture iPhoneOS SDK typecheck, warnings-as-errors | Pass; typecheck only, no device binary/build | `/tmp/keyif-m7-05-object-swift-typecheck.log` |
| Simulator-only KeyifCapabilities pod build | Pass | `/tmp/keyif-m7-05-pod-build-approved.log` |
| `git diff --check` | Pass | No output |
| Protected-file hashes | All 32 files byte-identical to task-start snapshot | `/tmp/keyif-m7-05-protected.json` |

The first Jest run exposed a Turkish visible-label mismatch, stale consent-row
selectors and accumulated native mock calls; all were corrected before the full
passing run. The final Jest run retains an existing ScanSummary `act(...)` warning.
The first browser launch was blocked by sandbox Mach-port permissions, and the
first pod build by module-session cache permissions. Approved retries use the
same no-server browser config and simulator-only target. The successful pod build
retains upstream target-order, framework-header, no-symbol and Hermes script-phase
warnings; standalone Swift compiler checks pass with warnings-as-errors.

Commands, from the repository root:

```sh
TMPDIR=/tmp/keyif-m7-05-tmp pnpm --filter @keyif/mobile exec eslint . --max-warnings 0
TMPDIR=/tmp/keyif-m7-05-tmp pnpm --filter @keyif/mobile typecheck
TMPDIR=/tmp/keyif-m7-05-tmp pnpm --filter @keyif/mobile test --runInBand --cacheDirectory=/tmp/keyif-m7-05-jest-cache
TMPDIR=/tmp/keyif-m7-05-tmp pnpm --filter @keyif/web test
TMPDIR=/tmp/keyif-m7-05-tmp pnpm --filter @keyif/web typecheck
pnpm exec eslint apps/web/src/editor/chrome/EditorMenu.tsx apps/web/src/editor/chrome/EditorMenu.test.tsx --max-warnings 0
TMPDIR=/tmp/keyif-m7-05-tmp pnpm --filter @keyif/mobile exec playwright test --config /tmp/keyif-m7-05-playwright.config.ts
```

The temporary Playwright config sets an absolute testDir, phone Chromium project,
one worker, existing `127.0.0.1:8081` base URL and outputDir
`/tmp/keyif-m7-05-e2e-results`. It has **no `webServer` property** and cannot start
or restart servers. Specs continue to use their existing localhost origin for
API CORS. No Playwright config in the repository was changed.

```sh
TMPDIR=/tmp/keyif-m7-05-tmp xcrun swiftc -typecheck \
  apps/mobile/modules/capabilities/ios/CaptureUtilities.swift \
  apps/mobile/modules/capabilities/ios/RoomScanStore.swift \
  apps/mobile/modules/capabilities/ios/RoomCaptureHost.swift \
  apps/mobile/modules/capabilities/ios/RoomCaptureSerializer.swift \
  apps/mobile/modules/capabilities/ios/ObjectCaptureModel.swift \
  -sdk /Applications/Xcode.app/Contents/Developer/Platforms/iPhoneSimulator.platform/Developer/SDKs/iPhoneSimulator27.0.sdk \
  -target arm64-apple-ios17.0-simulator \
  -module-cache-path /tmp/keyif-m7-05-swift-cache -warnings-as-errors

TMPDIR=/tmp/keyif-m7-05-tmp xcrun swiftc -typecheck \
  apps/mobile/modules/capabilities/ios/CaptureUtilities.swift \
  apps/mobile/modules/capabilities/ios/ObjectCaptureStore.swift \
  apps/mobile/modules/capabilities/ios/ObjectCaptureModel.swift \
  -sdk /Applications/Xcode.app/Contents/Developer/Platforms/iPhoneOS.platform/Developer/SDKs/iPhoneOS27.0.sdk \
  -target arm64-apple-ios17.0 \
  -module-cache-path /tmp/keyif-m7-05-ios-sdk-cache -warnings-as-errors

TMPDIR=/tmp/keyif-m7-05-tmp CFFIXED_USER_HOME=/tmp/keyif-m7-05-xcode-home \
  xcodebuild -project apps/mobile/ios/Pods/Pods.xcodeproj -target KeyifCapabilities \
  -configuration Debug -sdk iphonesimulator -arch arm64 \
  SYMROOT=/tmp/keyif-m7-05-native-build OBJROOT=/tmp/keyif-m7-05-native-objects \
  CACHE_ROOT=/tmp/keyif-m7-05-xcode-cache MODULE_CACHE_DIR=/tmp/keyif-m7-05-clang-cache \
  CLANG_MODULE_CACHE_PATH=/tmp/keyif-m7-05-clang-cache \
  SWIFT_MODULE_CACHE_PATH=/tmp/keyif-m7-05-swift-cache \
  COMPILER_INDEX_STORE_ENABLE=NO CODE_SIGNING_ALLOWED=NO build
```

The existing Pods project was used; no prebuild or dependency install was needed.
No device build, server restart or commit was performed. The protected M7-06i
tests/helper/fixtures, `apps/worker/`, mobile package configuration, M7-06i report,
`M7-qa-status.md` and spike documents were left byte-identical. Spike private
state, scripts and review server were not accessed or changed.

## Owner phone checklist — pending VoiceOver verification

Use the owner's next normal device build; this task produced no device build.
Enable VoiceOver and repeat the relevant checks in English and Turkish.

1. **RoomPlan errors:** with consent enabled, trigger an interrupted scan and
   return while AppState remains active. Hear the translated inline error once
   and see no duplicate toast. Repeat with the app inactive/backgrounded: hear
   it once upon foreground return. Later background/foreground cycles must stay
   silent. Start clears the error; cancelling a new scan stays silent. Before
   consent, focus disabled Start and hear the checkbox hint.
2. **Error paths:** force a raw-scan loading/share/delete failure, a Settings
   withdrawal failure, and an AR open failure. Hear each new error once. In
   vendor status, check failed/rejected reason, loading error/retry and polling
   timeout. Inline messages must remain discoverable after their announcement.
3. **Names:** compare visible Retry, Select product, Discard and Continue with
   their spoken names. In Turkish, Discard starts “Kaydı sil”. AR starts
   “Odanda gör” at rest and matches “AR açılıyor…” while busy.
4. **Vendor flow:** progress through saved scans/picker/tips/capture/reconstruction/
   review/upload/status. VoiceOver focus should move to the AppBar title on a
   step change; accompanying errors should be queued once. Clearing an error
   must not re-focus or explicitly re-announce the title. Tips has a heading. During reconstruction/upload, hear one
   progress value rather than a separate duplicate percentage. Trigger Leave and
   confirm VoiceOver stays within the modal until Keep working/Leave is selected.
5. **Native capture:** product name is a heading. Image label/count is one
   element. Phases/guidance must remain stable for about one second before
   being announced. Rapid changes should cancel pending speech; returning to the
   last spoken message must not repeat it. RoomPlan Done announces Processing, followed
   by the existing preview announcement.
6. **Review/summary:** focus the adjustable ceiling and swipe up/down to change
   it by 0.1 m; hear the value (e.g. “2.7 m”) without a repeated ceiling label,
   stop at 2.0/6.0 m, and verify saved/saving
   controls cannot change it. Plans must not read configurator-grid instructions;
   nearby wall/opening/furniture counts remain available.
7. **Settings/large text:** heading navigation includes Account, App and Privacy.
   Consent reads its title plus Withdraw. Language rows speak their language
   and selected state, without reading the checkmark. At the largest supported text size,
   check raw-scan library, summary and vendor flow wrapping/scaling.
8. **Embedded editor:** rename a room successfully and hear/see Saved. A failed
   or unchanged rename must not announce success; editing again clears Saved.

9. **TalkBack (Android):** open available capture/raw-library/error paths before
   triggering an error, leave focus elsewhere, and confirm the first message is
   spoken once by the already-mounted assertive live region. Clear/retry and
   trigger a new error; verify it speaks once again, with no explicit iOS speech
   or duplicate toast. Verify a new toast is announced from its persistent
   container, short ceiling values are read, and language selection is announced
   without “checkmark”. Object capture currently has an iOS-only capability gate;
   its shared step-focus effect is covered for both platforms by Jest.

These steps remain owner device QA. Jest, browser tests, Swift typechecks and the
simulator pod build do not establish actual VoiceOver behavior on the phone.
The detection spike remains paused until the owner says its labels are done.

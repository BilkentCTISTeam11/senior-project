# M7-05 gate fixes: accessibility audit (+ Reality Checker, added when it reports)

Branch `feature/mobile-m7`.

**Rules:**
- no dependencies;
- no device build;
- `/tmp/keyif-m7-05-*` paths;
- browser e2e only with a no-server config;
- do not commit and do not restart servers.

Line numbers are from the audit (static review); re-check them.

## A. Accessibility (Accessibility Auditor, WCAG references)

### Blockers
1. **iOS VoiceOver never hears errors** (4.1.3).
   - `accessibilityRole="alert"` / `accessibilityLiveRegion` do not announce on iOS. The Toast uses
     `liveRegion="polite"` (Android only) and dismisses after 1.8 s.
   - **Fix:**
     - Add an `announceError(text)` helper (`src/ui/`). It calls `AccessibilityInfo.announceForAccessibility(text)`
       on iOS and does nothing on Android, where the live region already speaks.
     - Call it from `toast.show`.
     - On `capture.tsx`, when the inline alert renders, do not also show a toast. Announce once. RoomPlan returns
       with AppState still `active`, so the current ≈ 105 condition misses it.
     - Apply the same to `objectCapture/ScanScreen.tsx` ≈ 265, `StatusScreen.tsx` ≈ 72–79, `settings/raw-scans.tsx`
       ≈ 128 / 141, `product/ARButton.tsx` ≈ 290 and `settings/index.tsx` ≈ 33 / 42.
     - Avoid double speech on Android: the alert and the toast must not both speak.
2. **Accessible name must start with the visible text** (2.5.3).
   - Cases:
     - `ScanScreen.tsx` ≈ 277: "Retry" vs "Reload saved scans";
     - ≈ 291: "Select product" vs "Scan {name} in 3D";
     - ≈ 274: TR "Kaydı sil";
     - `ARButton.tsx` ≈ 299: TR "Odanda gör" / "Odanda artırılmış gerçeklikle gör". While busy, the label must
       match the visible "Opening AR…".
   - **Fix:** labels start with the visible text, e.g. "Retry: reload saved scans", "Select product: {name}".

### Should
3. **Object-capture step changes.** On `flow.step` change, move VoiceOver focus to the AppBar title (`titleRef`,
   `AccessibilityInfo.setAccessibilityFocus`) or announce the new title (`ScanScreen.tsx` ≈ 263–318).
4. **Native object-capture screen** (`ObjectCaptureModel.swift` ≈ 221–243).
   - Post `UIAccessibility.post(notification: .announcement, …)` when the phase or hints change.
   - Make `Text(productName)` a header.
   - Combine the image-count group.
5. **RoomCaptureHost processing state** (≈ 146). Announce `labels["processing"]` when Done is tapped (as at
   ≈ 189), or post `.layoutChanged` with `statusLabel`.
6. **Ceiling stepper** (`capture-review.tsx` ≈ 113–131). Prefer one `accessibilityRole="adjustable"` element with
   `accessibilityValue` and increment/decrement actions; at minimum, announce the new value.
7. **ListRow drops the meta text** (`ui/ListRow.tsx` ≈ 10). Compose `${title}, ${meta}` when meta exists, so the
   consent row says "Withdraw".
8. **Section labels** in Settings (the new Privacy one and the existing ones): `accessibilityRole="header"` and
   ink[700] instead of ink[500] (contrast about 4.1:1 → at least 4.5:1).
9. **Leave modal** (`ScanScreen.tsx` ≈ 310): add `accessibilityViewIsModal`.

### Nits
- `capture.tsx` ≈ 155: add an `accessibilityHint` on the disabled Start ("tick the consent first").
- `objectCapture/Progress.tsx` ≈ 312–313: hide the duplicate percent text from VoiceOver.
- `rooms/FloorPlanCanvas.tsx` ≈ 79: on capture-review and scan-summary, give the plan a summary label (counts) or
  hide it; it currently reads the configurator "grid" text.
- `scan-summary.tsx` ≈ 41 / 48 / 56 and `raw-scans.tsx` ≈ 170: add explicit `maxFontSizeMultiplier={MAX_FONT_SCALE}`.
  Object-capture files: replace the hard-coded `1.6` with `MAX_FONT_SCALE`.
- `ScanScreen` tips card (≈ 297): add a header role.
- Web `EditorMenu.tsx`: show a `role="status"` "Saved" message after a successful room rename. This is an allowed
  web file from 06d.

## B. Reality Checker
Added below when it reports.

## Tests and verify
- Add jest cases for `announceError` (iOS / Android), the capture screen speaking once, the label-in-name changes,
  ListRow composition, and the adjustable stepper.
- Run:
  - mobile eslint, typecheck and full jest;
  - the full browser e2e (no-server config);
  - the Swift typecheck and simulator pod build if Swift changed;
  - web unit tests if `EditorMenu` changed.
- Write `docs/tasks/mobile/M7-05-verification.md`, including the owner's VoiceOver steps for the phone checklist.

# M7-05 review fixes (Accessibility Auditor re-audit)

Apply these to the uncommitted M7-05 work. Same rules:
- no dependencies, no device build;
- `/tmp/keyif-m7-05-*` paths;
- e2e only with a no-server config;
- do not commit.

1. **A3, step changes on both platforms** (`objectCapture/ScanScreen.tsx` ≈ 265).
   - Put a ref on the AppBar title. On a `flow.step` change, call
     `AccessibilityInfo.setAccessibilityFocus(findNodeHandle(titleRef))` on **iOS and Android**.
   - Use the iOS announcement only for errors.
   - Clearing an error must not re-announce the title.
2. **Native object-capture speech** (`ObjectCaptureModel.swift` ≈ 238).
   - Announce only after the message has been stable for about 1 s, and skip it if it matches the last one spoken.
   - Remove the no-op `.accessibilityElement(children: .combine)` on the single `Text` (≈ 245), or wrap the real
     group.
3. **Android live regions must exist before the message** (`capture.tsx` ≈ 139, `ScanScreen.tsx` ≈ 270, and any
   other conditional error `Text`).
   - Keep the container mounted, with `accessibilityLiveRegion="assertive"`, and render the message inside it.
   - Add the TalkBack check to `M7-05-verification.md`.
4. **iOS announcement after the modal closes** (`ui/announceError.ts`).
   - Use `AccessibilityInfo.announceForAccessibilityWithOptions(text, { queue: true })` where available; otherwise
     delay about 500 ms.
   - Keep a test.
5. **Ceiling stepper** (`capture-review.tsx` ≈ 111): `accessibilityValue.text` is only the value ("2.7 m"), from a
   new i18n key.
6. **ListRow regressions.**
   - `settings/language.tsx` ≈ 30: use `accessibilityState={{ selected }}`, and keep the ✓ meta out of the label.
     For example, ListRow skips meta in the label when a `metaIsDecorative` prop is set.
   - ListRow meta colour ink[500] → ink[700], for 4.5:1.
7. **Naming.** Rename `useErrorAnnouncement` / `announceError` to `useAnnouncement` / `announce`, since they now
   carry status and success messages too, and update the call sites.

Then run:
- mobile eslint, typecheck and full jest;
- the full browser e2e (no-server config);
- the Swift typecheck and simulator pod build;
- web tests if touched.

Update `M7-05-verification.md`.

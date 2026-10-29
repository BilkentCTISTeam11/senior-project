# M8-06 — Review fixes

Code review (2026-10-12) found no blockers. Apply the items below to the same uncommitted change.

**Rules:** the same as in [M8-06-review-object-retype.md](M8-06-review-object-retype.md): jest only, no servers,
`/tmp/keyif-m8-06-*` paths, do not commit, do not edit `M8-qa-status.md`.

## Must fix
1. **Fixed footer** (`ObjectCorrections.tsx` ≈ 114–120). Done and Cancel move out of the ScrollView into a footer
   `View` placed right after it. The ScrollView gets `flexShrink: 1`, so the buttons stay visible with large text,
   VoiceOver and the iOS keyboard.
2. **No spurious retype.**
   - The draft seed and the selected-row key are `original.category`. Resolve through `toCaptureKey` only for
     `retypeCandidates` and `captureParentKey`.
   - `applyObjectCorrection` returns `'changed' | 'unchanged' | false`.
   - Announce "Type changed" only on `'changed'` with a category change.
   - Test: a legacy record (`category: 'sofa'`, no `rawCategory`) with Done and no change keeps the state reference,
     does not set `objectEdited`, and makes no announcement.
3. **Web e2e drift.** List the unrelated `capture.spec.ts` changes (`consentVersion` from M8-07, the `Sofa 1` label
   from M8-05, the screenshot path) in `M8-06-verification.md` as fixes for a spec that had drifted. Note that the
   web e2e was not run.

## Should fix
4. **One selected row.** Filter the current key out of the suggestions, building parts and search results; the
   current key is shown only at the top.
5. **Scrim colour.** Replace the hard-coded `'#0008'` with a theme token if one exists. If none exists, add a
   `colors.scrim` token and use it in `OpeningCorrections` too.
6. **Keyboard avoidance.** Use `behavior={Platform.OS === 'ios' ? 'padding' : undefined}`. Add this to the phone
   steps: on Android, open the search with the keyboard and check that the sheet does not jump.
7. Remove the redundant `accessibilityViewIsModal` from the inner View (the `Modal` covers it).
8. Add a one-line comment at `flow.ts` ≈ 63: v1 scans have no `rawCategory` and no attributes.

## Verify
Mobile eslint, typecheck, full jest and the three `expo export` platforms. Add a "Review fixes" section to
`M8-06-verification.md`.

# M8-04 verification

Implemented on `feature/mobile-m8`, starting from committed M8-02 at `ec39bea`. The task's Architect review and the subsequent `M8-04-review-fixes.md` are applied. Changes remain uncommitted.

## Behavior

- Capture review now lists localized opening type, wall and width, with edited and low-confidence badges. A modal draft editor supports type, wall, dimensions, offset, optional door swing, splitting and hiding. Done commits atomically; Cancel leaves the capture unchanged. Hiding closes the modal and clears the index-based plan highlight.
- Type changes normalize dependent fields. Wall changes center on the new wall; width changes clamp the offset. The draft commit preserves a subsequently entered explicit offset, without centering it again. Invalid intermediate width text does not poison the offset.
- The Split into door + rest action preserves the source type: WINDOW becomes WINDOW + DOOR, and OPENING becomes OPENING + DOOR with zero sill and NONE swing. The remainder stays at the source index and the door follows immediately. Existing doors retain their relative order. Both side choices produce contiguous parts, preserve total width and fit at the wall end. The default door width is `min(0.9, width - 0.3)`; sources below 0.6 m cannot enter split mode. An active split can always be turned off even after the width becomes too small or invalid. Both parts must be at least 0.3 m, and the total cannot exceed 20 openings. Door height is `min(max(source.height, 2), ceilingHeight - 0.05)`.
- The general entrance-change note appears when the current first door is retyped away from DOOR, or a new door would precede it. Width-only edits do not show that note. A separate Hiding this changes the entrance / Gizlersen giriş kapısı değişir note sits next to Hide for the current first door. Passage strokes are dashed; NONE-swing doors stay solid. The selected opening has a thicker copper stroke. Existing configurator validation remains unchanged.
- Capture validation accepts unknown door swing and passages. WALL, RANGE, FIT, SWING and COUNT block Done/Save as applicable. FIT uses lengths derived from the API's millimeter-rounded, origin-shifted polygon and its `1e-6` tolerance. OVERLAP above 1 mm and HEIGHT above the ceiling are visible, nonblocking warnings. Ceiling stepper changes revalidate immediately. Save also requires a nonempty trimmed name; `saveCapture` independently guards these conditions before any request.
- The wide-window hint action targets the widest qualifying window in the current input and disappears when none qualifies. Opening operations and object visibility changes ignore edits while saving or after a room ID exists.

## Metadata, payload and accessibility

The normalizer creates DTO/metadata pairs after dropping unusable openings, then sorts by area and caps at 20 together. Remove and split move `input.openings`, `meta.openings` and `openingEdited` together. Both split parts inherit the source confidence and are marked edited. These arrays remain in memory; discard clears them. The POST body remains the API DTO shape and contains no confidence, metadata, edit flags or generated review IDs.

The low-confidence hint counts raw openings, so its count can exceed the number of marked retained rows when normalization drops or caps openings. Badges use retained per-opening metadata, rather than the hint's raw count.

Review correction: `configurator.OPENING` and `configurator.swings.NONE` are now in the **top-level configurator block** in both locales. The earlier implementation and verification incorrectly placed/claimed them under that path while they actually lived in `rooms.openings`. Those unused copies are removed. Tests check both keys exist at the intended path and assert literal Opening / Açıklık and Unknown / Bilinmiyor UI labels. New screen copy remains under `capture.openings.*`.

Row accessibility labels begin with the visible row text. Shared Choice labels now begin with their visible value (`value, label`), and the configurator suites still pass. The modal is marked `accessibilityViewIsModal`, its title is a header, and invalid drafts render an alert/live region. The Save summary also calls `announceError` in an effect when its blocking-reasons text changes; unrelated name/ceiling changes do not repeat an unchanged summary. The iOS Jest test verifies announcements for changed reasons and no announcement when errors clear. Existing Button/Field controls supply at least 44 pt targets; text uses the app's 1.6× cap and length inputs explicitly set it.

Merge note: this branch had no M7-05 `announceError` helper. Added the minimal `src/ui/announceError.ts`: native calls `AccessibilityInfo.announceForAccessibility`; web uses the rendered alert/live region. Reconcile this helper if M7-05 introduces one later.

## Executed checks

All final commands were rerun after the review fixes and exited 0. Temporary files, caches, logs and export output use `/tmp/keyif-m8-04-*` paths.

| Check | Result | Log |
| --- | --- | --- |
| Mobile ESLint, zero warnings | Pass | `/tmp/keyif-m8-04-lint.log` |
| Mobile TypeScript | Pass | `/tmp/keyif-m8-04-typecheck.log` |
| Full mobile Jest | 59 suites passed; 863 tests passed; 1 existing todo | `/tmp/keyif-m8-04-jest.log` |
| Expo export, iOS + Android + web | Pass; all three bundles generated | `/tmp/keyif-m8-04-export.log` |
| `git diff --check` | Pass | No whitespace errors |

Commands:

```sh
TMPDIR=/tmp/keyif-m8-04-tmp pnpm --filter @keyif/mobile exec eslint . --max-warnings 0
TMPDIR=/tmp/keyif-m8-04-tmp pnpm --filter @keyif/mobile typecheck
TMPDIR=/tmp/keyif-m8-04-tmp pnpm --filter @keyif/mobile test --runInBand --cacheDirectory=/tmp/keyif-m8-04-jest-cache
CI=1 EXPO_NO_TELEMETRY=1 EXPO_OFFLINE=1 \
  LOG_EVENTS=/tmp/keyif-m8-04-export-events.log \
  __UNSAFE_EXPO_HOME_DIRECTORY=/tmp/keyif-m8-04-expo-home \
  TMPDIR=/tmp/keyif-m8-04-tmp \
  pnpm --filter @keyif/mobile exec expo export --platform all --output-dir /tmp/keyif-m8-04-export
```

Expo's batch export compiles bundles without starting a listening Metro/dev server. Its event logger, global cache and temporary bundler files are redirected through the environment above. `apps/mobile/.expo` remains absent; no symlink or `.gitignore` change was made. Export only emitted NO_COLOR/FORCE_COLOR environment warnings.

Jest covers the capture/configurator swing distinction, all validation reasons, warning thresholds, millimeter fit boundaries, type and offset normalization, both split sides for windows and passages at a wall end, height cap, minimum/decimal/count rejection, recovery out of split mode, metadata alignment after drops/sort/cap/remove/split, mutation guards, atomic draft commits, discard, current-state hint selection, Cancel/Done/Hide payloads, save gating, ceiling warning refresh, literal TR/EN labels and key placement, relevant entrance notes, row/modal/header accessibility, native draft and Save summary announcements, and real canvas SVG stroke props with animation/gesture mocks. Extended POST privacy assertions verify the metadata and edit flags are absent. Both `configurator.test.ts` and `configuratorScreen.test.tsx` pass in the full run.

Browser e2e was **not run**: the existing Expo process (PID 73386) and Vite process (PID 16124) resolve their executables under `/Users/ulasctmac/projects/keyif-mobile`, not `/Users/ulasctmac/projects/keyif-mobile-m8`. They therefore do not serve this worktree. No server was started. Runtime verification is Jest only, plus offline bundle compilation; no browser layout, screen-reader or physical-device verification is claimed.

No dependencies were added, no native files/builds were changed or run, and no dev-DB writes were made. Jest network/storage interactions use mocks. No commit was created.

## Owner phone steps — pending

Use a build containing these changes when one is available; this task did not build or install one.

1. Scan the room with the curtained balcony window. On review, check the Doors and windows rows and low-confidence badges. Open the merged wide window through the hint's Split it action and confirm its copper plan highlight.
2. Choose Split into door + rest. Set the door width and its left/right side as seen from inside; confirm both pieces touch without overlapping. Try the other side, then choose Done. Check the window and door rows, their edited badges and the disappearance of the split hint if no wide window remains. Also split a passage: its remainder must stay an Opening / Açıklık with a dashed stroke. While splitting, temporarily enter a source width below 0.6 m or invalid text and confirm you can turn split mode off. Repeat with an existing entrance door and verify its ordering is preserved; heed the note if the new door would become the entrance.
3. Open an undersized door and correct its width. RoomPlan measures inside the frame: subtract the frame allowance if your tape measurement includes the frame. Check the literal Unknown / Bilinmiyor choice and one known swing, switch walls to test centering, and test Cancel before reopening and choosing Done. In Turkish, enter a comma decimal. Verify the final width and plan position. A width-only change to the entrance must not show the general entrance-change note.
4. Hide one opening. Confirm the modal and highlight close, the row disappears, and the opening count decreases. For the first door, confirm the separate hiding note beside Hide; retyping it away from Door should show the general entrance-change note. Try a width below 0.3 m: the specific error should be announced and Done disabled. Correct it. For any blocking stored opening error, check the Save summary is announced on iOS once when its reasons change. Check an above-ceiling or overlapping opening warns without blocking Save; adjust the ceiling and confirm warnings refresh.
5. Save and check the editor: corrected dimensions/types, split placement, entrance selection and the hidden opening's absence. During save and after a saved-room retry state, correction/object controls must be frozen. Check VoiceOver/TalkBack labels, modal focus, scroll/keyboard usability, 44 pt controls and large text up to the 1.6× cap.

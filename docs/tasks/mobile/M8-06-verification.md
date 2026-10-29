# M8-06 verification

Implemented on `feature/mobile-m8` with committed M8-05 (`4c3cc63`) in its history. The Architect review at the end of [M8-06-review-object-retype.md](M8-06-review-object-retype.md) overrides the body. Changes remain uncommitted.

## Behavior

- Review now has a localized Furniture and fittings / Eşyalar ve sabit elemanlar card. Button rows start with the current name, show locale-formatted width × depth × height in metres, and include edited/hidden badges. **Index order is preserved, with no grouping by kind or sorting.** Counts still include hidden objects.
- The object sheet uses a draft for both type and visibility. Suggestions contain the first eight eligible retype candidates plus an eligible parent when missing. Building parts retain the specified eight-key order. Search folds Turkish, shows nothing for an empty query, caps results at 20, and excludes opening/surface roles and unknown. The current key is displayed at the top with selected state; selected options also expose that state.
- Restore scanned type compares the scanned base mapping with the draft. It uses rawCategory and the original in-memory RoomPlan attributes, is hidden without rawCategory, and changes only the draft. V1 scans work without attributes. Restoration can return to unknown, while unknown is excluded from all three picker sections.
- Done calls one atomic `applyObjectCorrection`. Its internal retype helper accepts only exact live canonical definitions and rejects aliases, deprecated keys and opening/surface roles. It preserves rawCategory and geometry, defaults a missing source to ROOMPLAN on retype, and clears an explicit anchor only when it is not allowed by the new key. It never derives or stores an anchor.
- Category or visibility changes set userCorrected and the matching objectEdited flag. No-change Done succeeds without changing the state reference. Invalid indices/keys and saved/saving guards return false without a partial visibility change. Existing setObjectVisible also marks real visibility changes and preserves no-op references.
- Cancel and native modal close discard the draft; Cancel remains enabled when editing is disabled. Save is disabled while either sheet is open. Selecting an object clears opening selection, and selecting an opening (including the wide-window hint) clears object selection.
- The plan uses an optional highlightObjectId, copper/thicker outlines, and a dashed unfilled outline for a selected hidden object. It uses **saved visibility**, so a draft visibility toggle does not redraw the saved object before Done. Closing the sheet removes the highlight and hides a hidden outline again. Existing opening/configurator props continue working.
- The sheet is capped at 60% height, with Done/Cancel in a fixed footer outside the shrinking ScrollView. Rows/options have at least 44 pt targets; local text and search use the 1.6× cap. The native Modal provides modal containment without a redundant accessibilityViewIsModal flag on the inner View. Its title/sections are headers, search is labelled, and visibility is a checkbox with a visible check mark. `announce()` next to announceError sends a native-only translated type-change announcement only after a changed Done that changed the category; draft selection and visibility-only changes do not announce a type change.

## Metadata, names and payload

objectEdited is initialized alongside retained captured objects, stays in memory, and clears on discard. Metadata and object counts/order remain aligned. The request still has exactly `category, rawCategory, width, depth, height, position, rotationY, visible, userCorrected, source` per normalized object, plus an existing allowed anchor when retained. Retyped and hidden objects are covered by the exact allow-list tests. No objectEdited, openingEdited, attributes, confidence, sourceId or meta enters the request.

Canonical keys continue to win over stale scanned attributes in row/sheet names. The original metadata remains available locally for restoration. Saving a local summary includes attributes only when the current category exactly matches `roomPlanBaseKey(rawCategory, attrs)`. Tests verify retyped storage drops its stale shelf details, while a hidden table that still has its scanned type retains its sanitized attributes. Restoring the scanned key permits those details again.

Hints are the original scan snapshot and are not recomputed by object edits. The review hints card now says so explicitly. Tests retain the hints reference across retype/hide and exercise the existing guidance fixtures.

## Executed checks

Built `@keyif/scene-schema` **first**, before mobile consumers. Final checks after the last UI change all exited 0.

| Check | Result | Log |
| --- | --- | --- |
| Scene-schema build | Pass | `/tmp/keyif-m8-06-schema-build.log` |
| Mobile ESLint, zero warnings | Pass | `/tmp/keyif-m8-06-lint.log` |
| Mobile TypeScript | Pass | `/tmp/keyif-m8-06-typecheck.log` |
| Full mobile Jest | 62 suites, 935 tests passed; 1 existing todo | `/tmp/keyif-m8-06-jest.log` |
| Expo batch export: iOS, Android, web | Pass; all three bundles generated | `/tmp/keyif-m8-06-export.log` |
| git diff --check | Pass | No whitespace errors |
| M8-qa-status.md unchanged | SHA-256 snapshot comparison passed | `/tmp/keyif-m8-06-qa-status.sha` |

Commands:

```sh
pnpm --filter @keyif/scene-schema build
pnpm --filter @keyif/mobile typecheck
TMPDIR=/tmp/keyif-m8-06-tmp pnpm --filter @keyif/mobile exec eslint . --max-warnings 0
pnpm --filter @keyif/mobile test --runInBand --cacheDirectory=/tmp/keyif-m8-06-jest-cache
CI=1 EXPO_NO_TELEMETRY=1 EXPO_OFFLINE=1 \
  LOG_EVENTS=/tmp/keyif-m8-06-export-events.log \
  __UNSAFE_EXPO_HOME_DIRECTORY=/tmp/keyif-m8-06-expo-home \
  TMPDIR=/tmp/keyif-m8-06-tmp \
  pnpm --filter @keyif/mobile exec expo export --platform all \
  --output-dir /tmp/keyif-m8-06-export
```

Jest covers atomic Done/no-change/guards, source/rawCategory/anchor preservation, invalid and deprecated keys (using a test-only retired-definition lookup), edited flags, building-part crossover, stale naming, Turkish search/role exclusions/caps, draft-only restore/Cancel/native close, disabled controls, announcement behavior, exact payload keys, summary attributes, selection exclusivity, Save gating, original hints, and the real canvas's hidden/visible SVG outlines.

Updated `apps/mobile/e2e/web/capture.spec.ts` to open the object row, untick visibility, and press Done; also aligned its saved names/body allow-list with the existing canonical-key/consent-version behavior and redirected its screenshot path to `/tmp/keyif-m8-06-*`. **It was not run.** Jest was the only test runner used. No browser or physical-device validation is claimed.

Offline exports compile bundles without starting a listening Metro/dev server. All temporary paths use `/tmp/keyif-m8-06-*`; apps/mobile/.expo remains absent. No new dependencies, native/API/Prisma/editor changes, migration, .expo symlink or .gitignore edits were introduced. No server or database-consuming e2e ran, no database was touched, no commit was created, and M8-qa-status.md was not edited. Git status was printed after writing this report. Export only emitted NO_COLOR/FORCE_COLOR environment warnings.

## Owner phone steps — pending

1. Scan a room with a TV unit and a bulkhead (or tall cabinet). On review, check the Furniture and fittings card, dimensions/order, and the original-scan hints note in TR and EN. Try large text and VoiceOver/TalkBack on the rows, picker, labelled search and selected state. Done and Cancel should stay visible in the fixed footer, including with large text and the iOS keyboard. On Android, open search with the keyboard and check that the sheet does not jump.
2. Open the TV unit's storage row. Search for its type and select **TV ünitesi**, then Done. Check the row uses that name and has an edited badge. Confirm the raw scanned label remains available for Restore scanned type.
3. Open the bulkhead row and select **Asma tavan kutusu** under Building parts, then Done. Check the copper plan outline while editing and the new row name afterward. Also try searching `kose` and confirm Köşe koltuk appears; opening/surface/unknown choices should be absent from picker sections.
4. Open one item, untick Odada göster, and Done. Its hidden/edited row remains in place and total counts stay unchanged. Reopen it: its saved outline should be copper and dashed. Tick visibility in the draft, then Cancel; it should remain hidden.
5. Choose another type and toggle visibility, then Cancel (also try closing the modal through the native close action). Neither change should persist. Reopen a retyped row, try Taranan türe dön, and check that Cancel discards restoration while Done restores it. Save must stay disabled while a sheet is open.
6. Save and confirm the editor still opens with the corrected categories and hidden flags. Check walkway warnings against the M8-05 predicate: visible floor-touching fixtures/floor boxes count, hidden boxes and elevated non-floor items do not. An elevated bulkhead should not become a floor obstacle merely because of retyping. Hints should still describe the original scan. On the scanning phone, open Scan summary and confirm retyped names do not inherit stale shelf/table details.

## Review fixes

Applied every item in [M8-06-review-fixes.md](M8-06-review-fixes.md) to the same uncommitted change. The results below supersede the initial verification for the affected checks.

- Done/Cancel are now in a footer View immediately after the ScrollView, which has flexShrink: 1. A component test confirms both buttons are in the footer and outside the scrolled content. Actual keyboard/large-text behavior remains in the phone checklist above.
- The draft and top selected row preserve **original.category**, including legacy `sofa` without rawCategory. toCaptureKey is used to resolve the suggestion/parent input. applyObjectCorrection returns `changed`, `unchanged` or false, bypassing retype validation when the category is unchanged. A no-op legacy Done keeps the store reference and edit flags, closes the sheet, and makes no announcement. Visibility-only legacy edits still work. Announcements require a changed result and an actual draft category change.
- The original current key is excluded from suggestions, building parts and search, so it appears only in the top row. A test starts with structure.column and searches for it, confirming it has one selected row and no duplicate picker options.
- Added colors.scrim because the theme had no existing scrim token, and used it in both object and opening sheets. The object sheet uses iOS padding keyboard avoidance and undefined behavior elsewhere. Tests inspect the passed platform configuration through a mocked KeyboardAvoidingView boundary; they do not claim to simulate native keyboard layout.
- Removed the object sheet's redundant inner accessibilityViewIsModal flag. Header, selected state, search label, native modal close and the existing accessibility tests still pass.
- Added the one-line v1/legacy summary metadata comment in flow.ts. V1 raw scans do not have attributes; older stored objects can lack rawCategory. Newly normalized v1 scans still receive rawCategory from the normalizer.

The existing **web capture spec had drifted** before M8-06. Alongside the new row → visibility → Done interaction, these unrelated compatibility fixes were retained and documented:

- The exact submitted-body allow-list gains **consentVersion**, introduced by M8-07.
- Summary labels change from `sofa 1` / `table 2` to **Sofa 1** / **Table 2**, reflecting M8-05 canonical-key names.
- Its screenshot path changes from `/tmp/keyif-m7-06e-scan-summary.png` to `/tmp/keyif-m8-06-scan-summary.png` to satisfy this task's temporary-path rule.

The web e2e spec was **not run**. Jest remains the only test runner used.

| Review verification | Final result | Log |
| --- | --- | --- |
| Scene-schema build before consumers | Pass | `/tmp/keyif-m8-06-review-schema-build.log` |
| Mobile ESLint, zero warnings | Pass | `/tmp/keyif-m8-06-review-lint.log` |
| Mobile TypeScript | Pass | `/tmp/keyif-m8-06-review-typecheck.log` |
| Full mobile Jest | 62 suites, 941 tests passed; 1 existing todo | `/tmp/keyif-m8-06-review-jest.log` |
| Expo export: iOS, Android, web | Pass; final bundles in `/tmp/keyif-m8-06-export` | `/tmp/keyif-m8-06-review-export.log` |
| git diff --check | Pass | No whitespace errors |
| M8-qa-status.md unchanged | SHA-256 comparison passed | `/tmp/keyif-m8-06-review-qa-status.sha` |

The same build/lint/typecheck/Jest/export commands documented above were used, with review logs/cache under `/tmp/keyif-m8-06-review-*`. Exports stayed offline and used `/tmp/keyif-m8-06-review-export-events.log`, `/tmp/keyif-m8-06-expo-home` and `/tmp/keyif-m8-06-tmp`. No listening Metro/dev server, API/database e2e, native build, dependency change, Prisma/editor change, .expo symlink, .gitignore edit or commit was introduced. M8-qa-status.md was not edited. Git status was printed after updating this report.

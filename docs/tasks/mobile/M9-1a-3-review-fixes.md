# M9-1a Part 3 — review fixes (2026-10-30)

This round responds to three reviews:
- [M9-1a-3-code-review.md](M9-1a-3-code-review.md): APPROVE with suggestions;
- [M9-1a-3-a11y-review.md](M9-1a-3-a11y-review.md): CHANGES REQUESTED;
- [M9-1a-2-fix-review.md](M9-1a-2-fix-review.md): the committed Part 2, c9d544a1, CHANGES REQUESTED.

It also applies the coordinator's decisions for this round.

All changes are uncommitted on `feature/m9-1a-detector`.
- Nothing was run on a phone. No Metro server was started.
- No new dependency was added.

## Code review (Part 3)

| # | Finding | Fix | Test |
|---|---|---|---|
| 1 | Upright floor boxes are centred on their front-bottom edge | **Native:** each cluster keeps the mean horizontal camera-to-hit direction (`DetectorCluster.views`/`view`, at most 30 samples). The mark JSON carries it as `view: [x, z]`, and `reseatMarks` turns it with the fit (`placementFitDirection`).<br>**Normaliser**, for upright `FLOOR` keys:<ul><li>within `0.3 m + depth/2` of a wall, the box moves against that wall and takes its yaw;</li><li>otherwise its centre moves `depth/2` along `view`;</li><li>with no usable `view`, it stays in place.</li></ul>Flat keys (rug) keep their centre and take the yaw of a wall within 0.3 m. | **Jest:** a plant 0.45 m from the wall moves against it and takes its yaw; `view` [2,0] and [0,−1] each move the centre by depth/2; a NaN `view` is ignored; a plant just beyond the threshold keeps yaw 0; a rug keeps its point and takes the wall yaw.<br>**Harness:** the view mean, nonfinite or zero inputs, the cap, the JSON `view` field, `placementFitDirection` equal to `placementFitPoint`'s rotation, and `isFinite` |
| 2 | Duplicates compare the raw `surfaceId`; manual proximity is same-key only | **Duplicates:** compared by surface kind plus the **resolved** live wall (`detectorSurfaceHit`: by id, else the nearest wall within 0.3 m) within the cluster radius.<br>**Manual proximity:** covers the key's taxonomy family, the prefix before the first dot (`detectorKeyFamily`). | **Harness:** a cluster with a stale wall id that resolves to wall A is a `duplicate`; the two walls of a corner, 0.14 m apart, are both eligible; a manual pendant suppresses a detected chandelier, while a manual mirror or a pendant 0.6 m away does not |
| 3 | Native hard floor of 0.7 | Owner decision: JS (`detectorThreshold`) and native (`markThreshold`) clamp to `[0.5, 1]`. Nonfinite values use 0.7, and the default stays 0.7. The 0.85 classes are unchanged. Spec §7 is updated. | **Jest:** clamping (0.2 → 0.5, 1.4 → 1, NaN → 0.7, 0.6 → 0.6) and every JSON row ≥ 0.5.<br>**Harness:** 0.5, 0.3, −1, 0.6, 1.5, NaN and ∞ |
| 4 | Unplaceable wall clusters take a limit slot | `detectorMarkReasons(…, liveWalls:)` resolves the live surface before the limit. A wall cluster without one is `unplaceable`: it takes no slot and has `wouldMark: false`. `snapshot(manual:liveWalls:)` receives the frozen live walls at Done. | **Harness:** with one slot left, `["unplaceable", "eligible"]` |
| 5 | Late snapshot and the raw-scan log | <ul><li>A snapshot that missed the 3 s timeout is marked `late: true`.</li><li>Marks that arrive after the preview are dropped and recorded as `lateMarksDropped`, plus an `NSLog`.</li><li>Nonfinite leftovers are recorded as `marksNonfinite`.</li><li>If Confirm comes before any snapshot, the block is `{ status: "SNAPSHOT_LATE", late: true }`.</li></ul> | iphoneos typecheck in DEBUG and RELEASE. The timing path runs on the device only. |
| 6 | Detected `colorHex` is discarded | DETECTOR objects take `normalizedColor(mark.colorHex)`, the same as MANUAL. | Jest: `#AABBCC` becomes `#aabbcc` |
| 7 | `DETECTED_DROPPED` is shown on the review screen | The review screen filters it out. It stays in the store warnings and the stored summary. | Jest (captureFlow): the warning is not rendered, and the stored summary contains it |
| 8 | act() warning in `afterEach` | `discardCapture()` and `changeLanguage` are wrapped in `act()`. | No `act` warning in the run |

## Accessibility review (Part 3)

| # | Finding | Fix | Test |
|---|---|---|---|
| 1 (serious) | Focus lost or moved to the wrong item after Ekle/Kaldır | <ul><li>Rows are keyed by object identity (a `WeakMap` key per review object), not by index.</li><li>Each row's text has a ref.</li><li>After Ekle or Kaldır, an effect moves accessibility focus (`findNodeHandle` + `setAccessibilityFocus`, the `ScanScreen` pattern) to the next suggestion row, else the group header, else the "Eşyalar" header, which `capture-review` passes in as a ref.</li><li>"Tümünü ekle" focuses the "Eşyalar" header.</li></ul> | **Jest:** Kaldır on the first row focuses the next item's row (now at the same index); Ekle on the last of two focuses the group header; the final Ekle focuses `capture-objects-header`; Tümünü ekle focuses `capture-objects-header`. Each focus comes before its announcement. |
| 2 | Labels do not identify repeated names | New `capture.suggestions.item` = "{{name}}, {{size}} ({{n}}/{{total}})". It is used in `addLabel`, `removeLabel`, `added` and `removed`. | Jest: the labels end in `(1/2)` / `(2/2)`; two plants with the same name get different labels |
| 3 | The copper outline is below 3:1 | `copper[600]`, 2 px, dash `4 3`. The selection stays 4 px and hidden objects keep the grey `6 4` dash. | Jest (capturePlan): stroke colour, width, dash, and the 4 px selection |
| 4 | No key for the plan | One line under the plan while suggestions exist (`capture.suggestions.legend`): tr "Kesik bakır çizgi: öneri · uzun gri kesik çizgi: gizli", en "Short copper dashes: suggestion · long grey dashes: hidden". Like the plan, it is hidden from screen readers. | Jest (captureFlow): shown with suggestions, gone after Tümünü ekle, hidden from screen readers |
| 5 | The announcement may be cut off | It is announced after the focus move, through `ui/announce` (`announceForAccessibilityWithOptions(…, { queue: true })` on iOS). | Jest: the order is focus, then announce; the call uses `{ queue: true }` |
| 6 | English plural for `DETECTED_DROPPED` | `_one` / `_other` in en, and both forms in tr. | Jest: "1 detected item could …" |
| 7 | Turkish wording | `help` now reads "Telefon bunları tarama sırasında algıladı. …". The type-picker header `capture.objects.suggestions` is "Önerilen türler" (en "Suggested types"). | i18n parity test |

## Part 2 fix-review (c9d544a1)

| # | Finding | Fix | Test |
|---|---|---|---|
| 1 (medium) | `install` deleted a leased folder before the download, outside the lease lock | <ul><li>Nothing is deleted before `prepare`.</li><li>`publish` replaces the folder through `DetectorModelLease.replace(staged:destination:)`, under the lease lock. If a scan holds the folder, the staging copy is discarded and the call returns `IN_USE`, which is not remembered, so the next sync retries.</li><li>When a terminal refusal (for example `MODEL_CONTRACT` in staging) hits an older copy under another pin, it uses `removeIfUnheld`. The final-path `MODEL_CONTRACT` delete also uses `removeIfUnheld`, and a held folder gives `IN_USE`.</li></ul> | **Harness:**<ul><li>the reviewer's probe: lease v1, `ensure(v2, same sha)` with a failing fetch, and the folder and its v1 pin survive;</li><li>unleased, a failed fetch keeps the cache;</li><li>`replace` and `removeIfUnheld` refuse a held folder;</li><li>real bundle: a held folder plus the same sha under `m9-relabel` gives `IN_USE` with the cache intact, a refused pin keeps the held folder, and after release the sync publishes.</li></ul>A mutant that restores the pre-delete fails the harness. |
| 2 (low) | Local I/O errors were remembered as terminal | `STORAGE_FAILED` (not terminal) is now returned for:<ul><li>`mkdir` or write errors during unpack (`detectorWriteFailure`; `EEXIST`, a duplicate entry, stays `ARCHIVE_INVALID`);</li><li>a compile failure whose error chain holds `ENOSPC`, `EDQUOT`, `EIO`, `EROFS` or a Cocoa out-of-space / read-only error (`detectorIsStorageError`);</li><li>size and sha read errors, which are no longer hidden by `try?`.</li></ul>A blob read error stays `ARCHIVE_INVALID`. | **Harness:** unpacking into a read-only folder gives `STORAGE_FAILED`; nested `NSError` and `Errno` / `CocoaError` classification; neither `STORAGE_FAILED` nor `IN_USE` is in `terminalCodes`. A mutant that maps storage errors to `ARCHIVE_INVALID` fails the harness. |
| 3 (low) | A load throw in `RoomDetector.start()` is reported as `MODEL_CONTRACT` | Now `refuse("LOAD_FAILED")`. A metadata or pin mismatch is still `MODEL_CONTRACT`. | iphoneos typecheck |
| 4 (info) | Work already in flight overlaps a scan | Recorded for device run (a); no code change. | — |
| 5 (nit) | Two endpoint calls in one failed sync | A stale answer whose refresh failed is not fetched again in the same sync. | Jest: one GET, the known version stays pending, nothing is cleared |
| 6 (nit) | Unsubscribe did not reset the hook | The returned function stops the subscription and resets the module variable, so a later install listens again. A stale unsubscribe leaves the new hook alone. | Jest |

## Checks

| Check | Command | Result |
|---|---|---|
| Typecheck | `pnpm --filter @keyif/mobile typecheck`, `pnpm --filter @keyif/web typecheck` | exit 0, exit 0 |
| ESLint | `npx eslint --max-warnings 0` on the 21 touched or new TS/TSX files | exit 0 |
| Mobile Jest | `pnpm --filter @keyif/mobile test` | `Test Suites: 87 passed, 87 total`; `Tests: 1 todo, 1287 passed, 1288 total` |
| Web i18n / retype | `npx vitest run src/i18n src/editor/capturedRetype` | `Test Files 2 passed`, `Tests 19 passed` |
| Swift harness, `-D DEBUG` and non-DEBUG, `-swift-version 5 -warnings-as-errors -Onone`, with the local model `ios/Detector/RenodaDetector.mlmodelc` and `--bundle …/scratchpad/m9-bundle` | the M8-01b command plus `ios/DetectorModelStore.swift` | Both compile with exit 0 and run with exit 0:<ul><li>"RoomDetector tests passed (… per-class thresholds, duplicates, detected marks/origin …)";</li><li>"DetectorModelStore tests passed (… lease-safe replace, STORAGE_FAILED)";</li><li>the download-delegate tests;</li><li>"Real bundle m9-yolox-s-e150: unpack + compile + contract load 0.2 s";</li><li>"DetectorModelStore real-bundle test passed (m9-yolox-s-e150, 16598384 bytes)".</li></ul>The bundle's sha256 is unchanged (29cb4722…) |
| iphoneos typecheck | `xcrun --sdk iphoneos swiftc -typecheck -D DEBUG\|RELEASE -target arm64-apple-ios17.0` over `ios/*.swift`, with the ExpoModulesCore stub | exit 0 in both; the only diagnostics are the stub's "unused result" warnings |
| Release guard | `python3 -I …/tests/DetectorReleaseGuardTests.py` | `Ran 1 test`, OK |
| Bundle export (CI) | `pnpm --filter './packages/*' build`, then `expo export --platform all` with `apps/mobile/.env.example` | exit 0, `Exported` |
| Diff | `git diff --check` | clean |

Mutation checks (scratch copies, not the tree): reverting the per-class threshold, the duplicate pass, the `origin`
field, the lease pre-delete fix or the storage mapping each makes the harness fail.

## Notes
- `scan-summary` (a saved room's scan details) still renders stored warnings, so it shows `DETECTED_DROPPED` with the
  plural strings. Only the review screen hides it, as decided. Hiding it there too is a one-line filter.
- The legend is hidden from screen readers like the plan itself, which they skip; they use the lists.
- Spec §7 and §8 are updated: the clamp, family proximity, `unplaceable`, the resolved-wall duplicates, the floor
  anchor and `view`, `colorHex`, the `DETECTED_DROPPED` display rule, the late snapshot, and the plan style, legend
  and focus order.

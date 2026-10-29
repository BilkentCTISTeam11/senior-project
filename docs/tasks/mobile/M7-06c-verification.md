# M7-06c verification — scan guidance and review hints

Branch: `feature/mobile-m7`. Base HEAD: `153c517`. Read the entire task and Architect review, which overrides the earlier rules and copy, plus `apps/mobile/AGENTS.md`. Applied `M7-06c-review-fixes.md` to the uncommitted work.

## Implemented behavior

- The capture screen always shows eight translated pre-scan tips for curtains, doors, slow movement, steps/bulkheads/columns, scanning open-plan zones separately, good light, slowing at corners/avoiding distant areas in one pass, and avoiding lingering on mirrors/glass doors. The card is above Start, with no dismissal preference.
- Pure `scanHints` returns a typed union of informational codes and parameters in the specified order, once per code. V1 returns no hints; multiple raw floors remain covered solely by the existing warning.
- `reviewCapture` normalizes once, computes hints against that scanned geometry, and stores only hints/normalized geometry/metadata plus the existing file reference. Hints stay unchanged when the user edits the ceiling, hides furniture, or chooses Continue review. Discard, successful save, and account-switch discard clear hints.
- Stairs/bulkheads use normalized object bottoms and heights, relative to the floor. Short stairs below the floor-top threshold count as STAIRS; other short stairs count as LEVEL_CHANGE. Section labels are distinct, identified, and on `raw.story`; a large normalized floor can trigger OPEN_PLAN without sections. The UI translates section labels and joins them with `', '`, using `OPEN_PLAN_AREA` when the labels are empty.
- Window hints use raw widths, including windows excluded by normalization. Confidence hints count raw doors, windows and openings. Instruction hints use recorded seconds, not transitions. Centimetre values use `Math.round(value * 100)`.
- Review shows a translated Check before saving card under the counts, without blocking Save or changing the warnings list. All 16 RoomPlan categories and literal `unknown` have translations. Cleaned attribute-specific labels take priority for the matching category; unrecognized category strings remain visible as fallback text.
- English STAIRS, POSSIBLE_BULKHEAD and LOW_CONFIDENCE_OPENINGS use i18next `_one`/`_other` keys with the existing count parameters. Turkish keeps neutral wording, with the bulkhead count interpolated. LEVEL_CHANGE no longer repeats the level-change clause.
- SCENE_TOO_LARGE, TOO_HOT and TRACKING_LOST now use their specific translated messages and preserve the existing retry behavior.
- Both card titles are accessibility headers. Each row is one accessible element with its sentence as its label; decorative icons are hidden on iOS/Android/web. Text explicitly respects `MAX_FONT_SCALE = 1.6`, shrinks/wraps, and has no fixed height.
- Hints remain memory-only and never enter room save payloads. Both privacy denylists include `hints`; a save with nonempty guidance is also tested. No API, native, or dependency changes.

## Provisional thresholds

All are exported together from `src/capture/hintThresholds.ts`; tune them after the owner's first real v2 scan.

| Constant | Value | Rule |
| --- | --- | --- |
| `stairsLevelChangeMaxHeight` | 0.6 m | Height below this is LEVEL_CHANGE unless the top is at/below the floor-top threshold; at/above is STAIRS |
| `stairsBelowFloorMaxTop` | 0.05 m | Top at/below this is STAIRS |
| `openPlanMinSections` | 2 | Distinct identified labels on the scan's story |
| `openPlanMinArea` | 40 m² | Inclusive normalized floor-area fallback |
| `wideWindowMinWidth` | 2.4 m | Raw width must be strictly greater |
| `lowConfidenceOpeningsMinCount` | 1 | Inclusive count of raw low-confidence doors/windows/openings |
| `bulkheadCeilingGap` | 0.15 m | Top within this distance above or below the scanned normalized ceiling |
| `bulkheadMinBottom` | 1.8 m | Bottom at/above this |
| `bulkheadMaxHeight` | 0.8 m | Height at/below this |
| `instructionMinSeconds` | 3 s | Inclusive turnOnLight/lowTexture/slowDown duration |

## Current review checks — 2026-10-09

| Check | Result | Evidence |
| --- | --- | --- |
| Mobile eslint (`src`, zero warnings) | PASS | `/tmp/keyif-m7-06c-review-lint.log` |
| Mobile typecheck | PASS | `/tmp/keyif-m7-06c-review-typecheck.log` |
| Full mobile Jest | PASS: 775 passed, 1 existing TODO, 54 suites | `/tmp/keyif-m7-06c-review-jest.log` |
| Dedicated i18n suite, including parity/plural checks | PASS: 16 tests | `/tmp/keyif-m7-06c-review-i18n.log` |
| Full mobile browser suite plus EN/TR layout checks | PASS: 37 tests (35 existing + 2 layout checks), 2.9 minutes | `/tmp/keyif-m7-06c-review-e2e.log` |
| Expo exports: iOS, Android, web | PASS | `/tmp/keyif-m7-06c-review-export.log`, `/tmp/keyif-m7-06c-export/metadata.json` |
| `git diff --check` | PASS | No whitespace errors |

Jest includes threshold boundary/exclusion cases, all nine-code ordering/deduplication, raw opening counts and dropped wide windows, same-story section filtering, inclusive area fallback, v1/multiple-floor behavior, category/attribute/fallback cases, English/Turkish translation parity and duplicate-key checks, translated cards, accessible text/font scaling props, hint retention/discard, Save availability and payload privacy, and the three native-code message mappings.

Review regression coverage adds an above-ceiling bulkhead whose top is `ceiling + gap + 0.01` (excluded), checks all icon wrappers in both cards for `accessibilityElementsHidden`, `importantForAccessibility="no-hide-descendants"` and `aria-hidden`, and asserts literal OPEN_PLAN sentences containing `(living room, kitchen)` and `(salon, mutfak)`. Translation tests assert literal singular/plural English text and neutral Turkish count text.

Both temporary narrow-screen layout checks passed, and the resulting English/Turkish screenshots were visually inspected: all eight rows wrap without clipping at 320 px with simulated 1.6× text; Start remains reachable by scrolling. Screenshots: `/tmp/keyif-m7-06c-tips-en-320px-1.6x.png`, `/tmp/keyif-m7-06c-tips-tr-320px-1.6x.png`.

The first review browser run had two failures: an account profile-save/navigation assertion outside the capture changes, and a capture-sample click intercepted by Expo's development warning overlay. The latter came from `accessibilityElementsHidden` being forwarded by the SVG icon to a DOM element. Removed that direct SVG prop while retaining the accessibility-hiding wrapper on each icon. The layout checks also assert that this console warning does not occur. Initial run/trace evidence is retained in `/tmp/keyif-m7-06c-review-initial-e2e.log` and `/tmp/keyif-m7-06c-review-initial-e2e-results`. The final complete run after the fix passes all 37 tests; the account failure did not recur, and account code/tests were left unchanged.

The synthetic `sampleScanV2()` variant in `capture/__fixtures__/scanGuidance.ts` uses exactly the field-test values: ceiling/walls 2.661 m; storage bottoms/heights 2.178/0.473 and 2.063/0.588 (two bulkheads), plus 1.738/0.913 twice (excluded cabinets); stairs heights 0.324 and 1.625; same-story living room/kitchen sections; a 3.75 m window; a low-confidence door; and turnOnLight lasting 4 seconds. Its assertion emits LEVEL_CHANGE (32 cm), STAIRS (count 1), OPEN_PLAN, WIDE_WINDOW (375 cm), LOW_CONFIDENCE_OPENINGS (count 1), POSSIBLE_BULKHEAD (count 2), and LOW_LIGHT. It is not a real RoomPlan recording.

Commands from the repo root:

```sh
TMPDIR=/tmp/keyif-m7-06c-tmp pnpm --filter @keyif/mobile exec eslint src --max-warnings 0
TMPDIR=/tmp/keyif-m7-06c-tmp pnpm --filter @keyif/mobile typecheck
TMPDIR=/tmp/keyif-m7-06c-tmp pnpm --filter @keyif/mobile exec jest --runInBand --cacheDirectory /tmp/keyif-m7-06c-jest-cache
TMPDIR=/tmp/keyif-m7-06c-tmp pnpm --filter @keyif/mobile exec jest --runInBand --cacheDirectory /tmp/keyif-m7-06c-jest-cache i18n.test.ts
TMPDIR=/tmp/keyif-m7-06c-tmp pnpm --filter @keyif/mobile test:e2e:web --config /tmp/keyif-m7-06c-playwright.config.ts
CI=1 COREPACK_ENABLE_NETWORK=0 EXPO_NO_TELEMETRY=1 __UNSAFE_EXPO_HOME_DIRECTORY=/tmp/keyif-m7-06c-expo-home TMPDIR=/tmp/keyif-m7-06c-tmp pnpm --filter @keyif/mobile exec expo export --platform all --output-dir /tmp/keyif-m7-06c-export
git diff --check
```

The temporary browser config imports the existing mobile config, retains all 35 tests, adds two temporary English/Turkish tips-layout tests, sets absolute test directories and `/tmp/keyif-m7-06c-e2e-results`, and sets `webServer: undefined`. It cannot start or restart a server. The layout checks use a 320 px viewport, multiply computed text size/line height by 1.6, check horizontal fit and unclipped row/card bounds, and verify Start is reachable by scrolling. This simulates browser text scaling; native font scaling/screen readers still require owner QA. The initial implementation's sandboxed browser attempt failed before test execution because macOS denied Chromium's MachPortRendezvousServer; approved runs use existing servers. Initial evidence: `/tmp/keyif-m7-06c-mobile-e2e.log`.

The initial export attempt pointed XDG cache at a fresh temporary location, causing Corepack to try fetching pnpm; network access failed before Expo ran. The successful retry used the cached pnpm, with `COREPACK_ENABLE_NETWORK=0`. No toolchain or app dependencies were installed. Initial evidence: `/tmp/keyif-m7-06c-export.log`. The exports are JS/web/Hermes bundles, not native builds or device installs.

The first full Jest attempt treated a helper under `__tests__` as a suite with no tests. The helper was moved to the capture-fixtures directory; the final complete suite passes. The existing real-scan golden TODO remains pending.

Before review fixes, the full Jest suite passed 769 tests and the original 35 browser tests passed. Those are historical results; the table above records the review run.

## Changed files

- `apps/mobile/src/capture/hintThresholds.ts` (new)
- `apps/mobile/src/capture/scanHints.ts` (new)
- `apps/mobile/src/capture/categoryLabel.ts` (new)
- `apps/mobile/src/capture/__fixtures__/scanGuidance.ts` (new synthetic fixture)
- `apps/mobile/src/capture/store.ts`
- `apps/mobile/src/app/rooms/capture.tsx`
- `apps/mobile/src/app/rooms/capture-review.tsx`
- `apps/mobile/src/i18n/locales/en.json`
- `apps/mobile/src/i18n/locales/tr.json`
- `apps/mobile/src/__tests__/scanHints.test.ts` (new)
- `apps/mobile/src/__tests__/categoryLabel.test.ts` (new)
- `apps/mobile/src/__tests__/captureFlow.test.tsx`
- `apps/mobile/src/__tests__/i18n.test.ts`
- `docs/tasks/mobile/M7-06c-verification.md` (this report)

Task/research documents supplied in the working tree were left unchanged. No native files, web/API/shared packages, dependencies or server configuration were changed. No commit and no server restart.

Review-specific changes: both capture screens, English/Turkish translations, `captureFlow.test.tsx`, `scanHints.test.ts`, `i18n.test.ts`, and this report. The extra browser tests/config are only under `/tmp/keyif-m7-06c-*`.

## Owner device checks (pending)

1. Before a scan, check all eight tips in English and Turkish on a narrow phone with text scaling at 1.6×. Confirm wrapping without clipping and that Start remains reachable by scrolling. With VoiceOver/TalkBack, each title is a header and each row reads one sentence without announcing its icon.
2. Scan the real open-plan floor with curtains **closed**: WIDE_WINDOW is expected for the curtained-window measurement. Also check OPEN_PLAN, LEVEL_CHANGE for the roughly 0.32 m step, and POSSIBLE_BULKHEAD for the kitchen bulkheads.
3. Scan the same floor with curtains **open**: the balcony door should be detected and WIDE_WINDOW should not fire. Compare the two scans. Real v2 detections depend on what RoomPlan captures; use this comparison to tune the provisional thresholds. With the exact synthetic fixture measurements above, also expect STAIRS, a low-confidence-opening hint and LOW_LIGHT.
4. Check Turkish category names in the furniture list (including attribute-specific labels) and counted bulkhead copy. Check English singular/plural hints. Change the ceiling and hide an object: the original hints stay. Leave and Continue review: hints stay. Save should remain available and open the editor normally; Scan again clears the review/hints.

No physical-device execution, actual screen-reader audit, or real v2 scan capture is claimed. Automated tests check the accessibility/scaling props and review behavior; the checks above remain owner QA.

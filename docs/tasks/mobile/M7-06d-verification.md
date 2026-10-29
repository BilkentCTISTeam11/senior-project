# M7-06d verification — Room name in the editor menu

Branch: `feature/mobile-m7`. Base commit: `92f9af0` (M7-06b). Implemented the complete task specification with its Architect review taking precedence, then applied `M7-06d-review-fixes.md` to the uncommitted work.

## Behavior

- The editor disclosure shows **Room name / Oda adı** below the design name once the room query has data. It reuses `editor.roomNameLabel`; only `editor.roomNameInvalid` was added to English and Turkish.
- The nullable draft follows the saved query name until edited. Blur or Enter trims and commits a name-only room PATCH. Unchanged names skip the request; empty/whitespace and names over 80 characters keep the typed draft with an accessible inline danger alert and send no PATCH. The input also has `maxLength={80}`. Escape restores the saved name and clears the error.
- API errors use `toErrorText(t, error, 'editor')` in the existing danger-alert pattern and keep the typed draft so Enter can retry. Pending requests use `readOnly` and `aria-busy` instead of disabling the input, preserving focus after Enter. A synchronous guard prevents an Enter/blur pair from submitting twice.
- Successful requests update the captured `['room', roomId]` cache even after the disclosure closes. Room renaming never calls the editor store's `setName` or `setRoom`, replaces geometry, marks the design dirty, or increments its version.
- First Escape with an edit/error restores the field and stops propagation; the next Escape closes the disclosure and returns focus to its trigger. Backdrop blur commits before closing. Host-back dispatches Escape to window through the new `data-editor-menu-open` selector, closes the disclosure, and discards a draft without PATCH or navigation. Closing on window Escape uses `flushSync` before focus returns to the trigger: otherwise focus would blur-submit the draft before the panel unmounted. The host-back regression waits for asynchronous mutation work to detect this timing issue.
- DimensionsTab uses a nullable name draft and sends a name only when edited, nonempty after trimming, and different from the cached name. It calls `setName(null)` after a successful save, so a later external rename follows the cache and survives the next dimensions save. Its implementation diff is limited to the state, PATCH name expression, displayed value, and successful-save draft reset; the neighboring `feature/editor` hunk still needs care during a later merge.

## Changed files

Only the permitted web files and adjacent tests changed:

- `apps/web/src/editor/chrome/EditorMenu.tsx`
- `apps/web/src/editor/chrome/EditorMenu.test.tsx` (new)
- `apps/web/src/editor/sheets/DimensionsTab.tsx`
- `apps/web/src/editor/sheets/DimensionsTab.test.tsx` (new)
- `apps/web/src/embed/EmbedHost.tsx`
- `apps/web/src/embed/EmbedHost.test.tsx`
- `apps/web/src/i18n/locales/en.json`
- `apps/web/src/i18n/locales/tr.json`
- `docs/tasks/mobile/M7-06d-verification.md` (this report)

The untracked task specification and review-fixes document were read and left unchanged. No dependencies were added, no servers restarted, no device build/install performed, and no commit made.

## Current review checks — 2026-10-09

| Check | Result | Evidence |
| --- | --- | --- |
| ESLint, all six touched TS/TSX files, zero warnings | PASS | `/tmp/keyif-m7-06d-review-lint.log` |
| Web TypeScript project build check, temporary build-info paths | PASS | `/tmp/keyif-m7-06d-review-typecheck.log` |
| Menu / dimensions / host unit tests (included in full suite) | PASS: 20 tests, 3 files | `/tmp/keyif-m7-06d-review-web-tests.log` |
| Full web unit suite | PASS: 127 tests, 20 files | `/tmp/keyif-m7-06d-review-web-tests.log` |
| `git diff --check` | PASS | No whitespace errors |

Tests use `createRoot`, React `act`, jsdom and `QueryClientProvider`, with the real room-query/mutation hooks and a mocked API transport. They cover query loading/display, external cache updates, name-only PATCH, trimming, Enter/blur de-duplication, invalid input and accessible error linkage, unchanged names, API failure, store cleanliness/geometry identity/version, Escape, actual disclosure host-back without PATCH, cache updates after unmount with captured ids, and both untouched/edited DimensionsTab cases. EmbedHost also has a selector-specific Escape-before-navigation regression test.

Review regression coverage additionally verifies focus stays in the read-only field during and after an Enter commit; invalid drafts remain visible until Escape; API failures retain the draft and permit a successful Enter retry; Escape cancels a failed draft without another PATCH; and an edited Dimensions name is saved, externally renamed through the cache, then omitted from the next dimensions PATCH.

Review-specific changes: `EditorMenu.tsx`, `EditorMenu.test.tsx`, `DimensionsTab.tsx`, `DimensionsTab.test.tsx`, and this report.

Commands, run from the repo root:

```sh
TMPDIR=/tmp/keyif-m7-06d-tmp pnpm exec eslint apps/web/src/editor/chrome/EditorMenu.tsx apps/web/src/editor/chrome/EditorMenu.test.tsx apps/web/src/editor/sheets/DimensionsTab.tsx apps/web/src/editor/sheets/DimensionsTab.test.tsx apps/web/src/embed/EmbedHost.tsx apps/web/src/embed/EmbedHost.test.tsx --max-warnings 0
TMPDIR=/tmp/keyif-m7-06d-tmp pnpm --filter @keyif/web exec tsc -b /tmp/keyif-m7-06d-tsconfig.json --noEmit
TMPDIR=/tmp/keyif-m7-06d-tmp pnpm --filter @keyif/web test --cache=false --configLoader runner
git diff --check
```

Vitest caching was disabled and the runner config loader used to avoid temporary bundled configs in the repo. Logs and browser artifacts use `/tmp/keyif-m7-06d-*`.

The additional temporary TypeScript solution inherits both web project configs, puts build-info files under `/tmp/keyif-m7-06d-*`, and resolves the same installed Vite/Node type declarations by absolute path. It does not change repo configs or install anything.

The spec's historical `favorites.api.ts` typecheck failure did not occur on this checkout. Lint was scoped to the touched files as requested; `Field.tsx:105` was not part of that command and was left unchanged.

## Initial implementation checks (before review fixes)

Before these review fixes, the full web suite passed 125 tests (`/tmp/keyif-m7-06d-web-tests.log`), both original and temporary TypeScript configs passed (`/tmp/keyif-m7-06d-typecheck.log`, `/tmp/keyif-m7-06d-typecheck-temp.log`), touched-file lint passed (`/tmp/keyif-m7-06d-lint.log`), and the full mobile browser suite passed 35 tests in 2.8 minutes (`/tmp/keyif-m7-06d-mobile-e2e-retry.log`). Mobile browser tests were not rerun for this review: the review lists touched-file eslint, web typecheck, and web unit tests.

The initial temporary Playwright config imported the existing mobile configuration, retained all 35 tests, pointed artifacts to `/tmp/keyif-m7-06d-e2e-results`, and set `webServer: undefined` so it could not start or restart a server. The first sandboxed browser attempt failed at Chromium launch (`MachPortRendezvousServer`, permission denied), before test execution. The retry used approved execution outside the sandbox against existing servers. The initial sandbox log is `/tmp/keyif-m7-06d-mobile-e2e.log`.

## Owner phone checks (pending)

1. Open a design → menu → Room name → rename → tap outside. Confirm the trimmed name remains. Test a whitespace-only name: the typed draft and error remain, and Escape restores the saved name. Confirm Enter keeps focus while saving; on an API error, the draft remains and Enter retries.
2. Go back to My Rooms: the new room name is shown.
3. Open Dimensions and save: the room name stays. Edit its name deliberately and save, rename again from the menu, then save dimensions again: the latest menu name stays.
4. On Android, press Back while the menu contains an unsaved draft: the menu closes, the editor remains, and reopening shows the saved name.

These device checks were not claimed as executed. Unit tests cover host-back dispatch; the mobile browser suite exercises the existing embedded-editor flows.

## M7 PR note

The shared web editor menu now exposes room renaming, separate from the design name. It sends a name-only room update without triggering design autosave, preserves the rename when saving dimensions, and closes correctly on mobile host-back.

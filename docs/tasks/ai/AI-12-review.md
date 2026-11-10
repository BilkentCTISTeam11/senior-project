# AI-12 F1-F5 implementation reviews (2026-11-02)

## Web: F3 mode copy, F2 room-aware examples, F1 resizable sheet
Independent code review: approve with minor changes, no blockers. Fixed before commit:
1. Non-resizable / md / landscape sheets keep the exact old DOM and classes (overscroll-contain and drag wrapper only on phones).
2. `onLostPointerCapture` ends a drag (iOS edge gestures could leave `drag.current` set).
3. ResizeObserver on `[data-sheet-footer]` re-applies snap heights when the review footer grows.
4. e2e peek check: footer below the header, inside the viewport, `ai-apply` fully visible.
5. Mode hints mention curtains and doors/windows "only if you ask"; Place only says "Picks no new products".
6. Focus-to-full only on a sheet with keyboard padding (the AI form).
7. `bed` / `bath` as whole-word room keywords.
Accepted: handle overlaps the title centre (tap cycles snaps). Open: owner iPhone check of pointer capture / touch-action
in the WebView; the e2e spec is written but not run (needs the dev stack and writes to the dev DB).
Results: web 107 files / 1249 tests passed (1 skipped), tsc app + e2e clean, eslint clean on changed files.

## API: F5 quotas, F4 off-topic guard
Independent API/security review: approve with minor fixes, no blockers. Fixed before commit:
1. Migration re-stamped to `20261102140000_ai_quota_update` (main has `20261102120000_catalog_cv216_fixture_enum`).
2. Deploy-runbook note in the spec (back up and diff `plan_definitions`; admin-edited values are overwritten; annual 600 one-off -> 300/month).
3. Migration comment corrected (custom END_USER plans recompute on first read with column defaults).
4. Lazy allowance refresh is compare-and-set on the period start it read (admin reset no longer lost), 409 `AI_ALLOWANCE_BUSY` after 3 tries.
5. Tests: aiDailyAttempts=2 -> third OFF_TOPIC is 429; room-draft uses the plan's cost cap.
6. OFF_TOPIC copy says the allowance was not used but the try counts for today.
8. One `forUser` read inside the lease (`assertAiPropose`).
9. Deprecated env vars accept any value and still log a warning.
Open: #7 off-topic false positives on short/vague briefs, measured by the F4 live probe and regression check.
Results: API unit 105 files / 1508 tests, e2e on keyif_ai_e2e 3 files / 29 tests, web admin/aiErrors/store 43 tests, tsc clean.

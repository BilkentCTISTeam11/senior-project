# M8-18f review fixes (independent code review, 2026-10-19)

Same scope and restrictions as M8-18f-codex-task.md. Fix:

1. **Timer autosave wipes Save now status (medium).** `edited()` runs inside `queueSave()`, and the
   activity timer (`if(now%30000<5000)queueSave();`) is not a local edit, yet it bumps the generation
   and clears `#saveNowStatus` within ~30 s, or suppresses success when it lands mid-request.
   Keep `queueSave()` free of `edited()`; call `edited()` only at local-edit sites (`changed()` and the
   direct local-edit `queueSave()` callers: object add/rename/delete, exhaustive, complete, etc.), or give
   the timer call a flag that skips it. Harness: capture the setInterval callback with a fake Date.now;
   Save now succeeds, run the tick, status survives; a tick during an in-flight Save now does not suppress
   success.
2. **Fit width rounding (low).** Use `Math.floor($('frameColumn').getBoundingClientRect().width)` instead
   of `clientWidth`. Make sure the fitted height cannot exceed the viewport max height (e.g. floor the
   fitted pixel sizes) so z=1 never shows scrollbars.
3. **Arrows with no keyframes (low).** `selectBox()` must be null-safe: `current()?.boxes.length||0`.
4. Nit: clearing `#saveNowStatus` also resets its className.

Verification as before (node harness, unittest command, git diff --check). Update the spec's
implementation section. Reply in Turkish.

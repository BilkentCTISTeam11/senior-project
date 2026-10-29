# CV2-08a2 — Independent web/editor baseline review

Date: 2026-10-26. Reviewer: Codex Frontend Developer sub-agent.
Base: `ca84ddec142c6605231049f090bee50691525210`.
Status: **IN PROGRESS — final implementation snapshot and real-store tests pending**.

## Scope and evidence boundary

Read AGENTS.md, CV2-08a2-support-geometry.md and the binding architect A1–A8.
Reviewed the editor store diff, every shared-validator wrapper call, the saved-binding helper,
production EditorPage save callback, current support/anchor store tests and TR/EN issue entries.
This report owns no source changes. No DB, network, service, storage, browser, mobile or visual
check was run by this reviewer. Host picking, resnap and other08b interactions are outside this
slice and are not acceptance requirements for this validation-only change.

## Initial source review

- `surfaceValidationBaseline` is a distinct map, initialized empty. `load` derives it from raw
  saved input, rather than the editable scene; the existing `pinFixedItems` helper returns copied
  items when changing Y and does not mutate that input.
- `markSaved(version, savedScene)` derives the map only from supplied authoritative scene. With
  no saved scene it retains the previous map. Existing anchor fallback remains unchanged.
- All nine current calls to `validateEditorScene` forward the surface map: load, settled drag,
  commit/transient, undo, redo, markSaved, room change and both opening-draft completion paths.
  These edit/history paths do not assign a new surface baseline.
- Production `EditorPage` calls `markSaved(result.version, result.scene)`, retaining the server
  response as the authority without changing its transport.
- New TR/EN `SURFACE_HOST_NO_LONGER_ALLOWED` text explains that the saved relationship may remain
  while the host no longer accepts new items. Existing generic overlap localization is reused.
- No placement UI, automatic resnap, movement/follow/replacement behavior was added in the current
  web diff. Existing transforms remain outside this change.

## Independent focused test execution

Executed at13:58:43 on2026-10-26. Execution transcript copied from the tool result:
`/private/tmp/cv2-08a2-web-review-focused-2026-10-26.log`.

```text
pnpm --filter @keyif/web exec vitest run src/editor/editor.surface.test.ts src/editor/editor.support.test.ts src/editor/editor.store.test.ts src/editor/editor.mount.test.ts
Test Files 4 passed (4); Tests107 passed (107); exit0
```

The new surface suite uses the actual store and shared validator. It demonstrates persisted load
WARNING, changed guest identity BLOCK across undo/redo, unchanged baseline reference across a
transient edit, omitted markSaved retaining its map, authoritative refresh, changed guest product
BLOCK, fresh-load reset, duplicate host identity BLOCK and geometry remaining hard validation.
Existing anchor fallback/regressions pass in the same run. A non-blocking test clarity suggestion
was sent to orchestration: use a second FLOOR-capable host product for the host-product replacement
case, because the current `other` product is SURFACE-only and can also fail its own anchor rule.

No concrete blocking web source finding at this interim snapshot. This is not final approval:
the orchestrator's final implementation snapshot remains pending.

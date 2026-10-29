# M8-12c — Review fixes

One read-only review (Frontend Developer); no MUST-FIX. Apply all items; the M8-12c rules still apply (web only, no
install, no servers, no browser e2e, `/tmp/keyif-m8-12c-*`, do not edit `M8-qa-status.md`, no commit).

1. **The pressed scan is the dragged scan** (`useCapturedDrag.ts` ≈ 19–25): `onPointerDown` also requires
   `event.intersections[0]?.object === event.eventObject`, so pressing an unselected scan in front never drags the
   selected scan behind it. UI test with two intersections.
2. **No keyboard edits during a drag** (`EditorPage.tsx` ≈ 120, `capturedKeyboard.ts` ≈ 13–27): while `dragging`, the
   editor key handler returns for every key (items and scans: R, arrows, Delete, undo/redo). Test: R or an arrow during a
   drag still leaves exactly one undo entry; Ctrl+Z during a drag does nothing.
3. **A second pointer cannot hijack or end a drag** (`PlacedItemMesh.tsx` ≈ 812–845, 947–953): `Draggable.onPointerDown`
   returns after `stopPropagation` when a drag is already running, and `setDragging(false, pointerId)` ignores a pointer
   that does not match the stored `dragPointerId`. Test: a second pointer on an item during a scan drag neither moves the
   item nor ends the scan drag.
4. (NIT) Put the drag plane at the hit point's y, so the scan follows the finger in perspective views; keep the grab
   offset.
5. (NIT) `setDragging(false)` adds no undo entry when the dragged scan's edit (and the item's pose, for items) ends equal
   to its start (content compare, not reference).
6. Tests: selector reference stability across undo/redo; a `Draggable` WALL and CEILING drag test pinning behaviour
   after the `pointerRay` extraction.

## Verify
Web typecheck, lint, unit tests. Add a "## Review fixes" section to `M8-12c-verification.md`.

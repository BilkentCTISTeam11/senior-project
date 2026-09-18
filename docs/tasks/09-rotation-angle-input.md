# 09 — Precise rotation: typed angle input in the selection toolbar

Status: open — implement.

## Context

Agreed in 06/08: the floating `SelectionToolbar` (`apps/web/src/editor/three/PlacedItemMesh.tsx`)
only offers ±15° nudges (`rotateItem(item.id, ±Math.PI / 12)`). Add a typed-angle input for
finer control, using the store's existing `setRotation(id, radians)` — already implemented,
already guarded against `WALL` anchor by task 07 (`editor.store.ts:176`, no-ops for `WALL`
items). `rotationY` is stored normalized to `[0, 2π)` by `normalizeAngle` — the input should work
in degrees `[0, 360)` and convert to/from radians at the boundary.

## What to build

- A small numeric input in `SelectionToolbar`, alongside the existing rotate buttons, showing the
  selected item's current `rotationY` in degrees (rounded for display, e.g. nearest integer).
- Commit the value via `setRotation` **on Enter or blur, not on every keystroke** — each commit
  goes through `store.commit()` and creates an undo entry, so typing "90" one digit at a time
  must not create three undo steps. Revert to the last committed value on blur if the field is
  left invalid/empty.
- Accept free integers or decimals; wrap/normalize out-of-range input (e.g. 370° → 10°, -10° →
  350°) the same way `normalizeAngle` does, rather than rejecting it — reuse or mirror that
  logic, don't duplicate a different rounding rule.
- **Hidden for `WALL`-anchored items**, same as the existing rotate buttons
  (`item.anchor !== 'WALL'` — see `PlacedItemMesh.tsx:60` from task 07's fix). Don't rely on the
  store's no-op alone; the control shouldn't be visible if it does nothing.
- Follow the existing toolbar's visual language (icon-only pill, `ToolbarButton` sizing) — a
  compact number field, not a full form. Use the existing `editor.rotateLeft`/`rotateRight` i18n
  entries as a style reference for a new translation key if you need a label/aria-label (add to
  both `apps/web/src/i18n/locales/{tr,en}.json`, per this repo's existing convention).

## Out of scope

Don't touch the toolbar's positioning/anchoring (that's task 10/C, sequenced right after this).
Don't touch wall/ceiling height (task 11/#1). Don't touch `A` (raised floor areas) or the
walkthrough — unrelated.

## Verify

`pnpm lint && pnpm typecheck && pnpm test`. Also check manually (or add a test): typing a value
and pressing Enter rotates the item and produces exactly one undo step; the field doesn't appear
for a wall-anchored item; an out-of-range value normalizes instead of erroring.

# 07 — Fix: WALL-anchored items' rotation controls silently desync 2D/validation from 3D

Status: open — implement.

## Confirmed bug

`apps/web/src/editor/three/PlacedItemMesh.tsx:226` renders a `WALL`-anchored item's facing
entirely from the wall it's snapped to, ignoring `item.rotationY`:

```
const rotation = item.anchor === 'WALL' && room ? [0, wallRotation(room, item.wallIndex ?? 0), 0] : [0, item.rotationY, 0];
```

That's correct and intentional — a wall-mounted item should face into the room. The bug is that
the selection toolbar (task 04) still renders rotate-left/rotate-right for `WALL` items exactly
like any other anchor, and `EditorPage.tsx`'s `R`/`Shift+R` keyboard shortcut does too. Clicking
them calls `rotateItem`/would call a future `setRotation` (task 06/B), which writes
`item.rotationY` — with **zero visible effect in the 3D viewport**, since it's never read there
for `WALL` items.

But `item.rotationY` **is** read elsewhere:

- `apps/web/src/editor/FloorPlanView.tsx:68` — `footprintCorners({ ..., rotationY: item.rotationY })`
  for the 2D floor-plan footprint.
- `packages/scene-engine/src/validation.ts:75` and `:104` — same, for clearance/overlap/walkway
  validation.

So today a user can select a wall-mounted item, click rotate a few times, see nothing happen in
3D, and have silently changed what the 2D plan draws and what validation checks against —
without any indication anything happened. Confirmed by reading `addItem` in `editor.store.ts:153`:
new items always start at `rotationY: 0`, so this only bites once a wall item's rotation is
actually touched post-placement, which is exactly what the current toolbar invites.

## Fix

Wall items shouldn't have a user-settable `rotationY` at all — it should track the wall
deterministically, the same way the 3D view already derives it. Two parts:

1. **UI**: don't render rotate-left/rotate-right in `SelectionToolbar`
   (`PlacedItemMesh.tsx`) when `item.anchor === 'WALL'`, and make the `R`/`Shift+R` keyboard
   shortcut in `EditorPage.tsx` (`s.rotateItem(...)`) a no-op for the selected item when its
   anchor is `WALL`. (Task 06/B's typed-angle input, when it lands, must follow the same rule —
   note that in that task too if it hasn't shipped yet.)
2. **Data layer, defense in depth**: rather than only hiding the buttons, make `rotateItem` and
   `setRotation` in `editor.store.ts` themselves no-op (or clamp to the wall-derived value) when
   the target item's anchor is `WALL`, so no future caller can reintroduce this by forgetting the
   UI-level guard. Your call on the exact shape — e.g. early-return if
   `items.find(i => i.id === id)?.anchor === 'WALL'`.

Decide and document (a one-line comment is enough) what `rotationY` _means_ for a `WALL` item
going forward — I'd say: unused/ignored, always whatever it was set to at placement (`0`), purely
because the schema field isn't anchor-specific. Don't change `FloorPlanView.tsx` or
`validation.ts` to derive a wall item's footprint rotation from `wallRotation()` instead of
`item.rotationY` unless you think that's meaningfully safer than just preventing `rotationY` from
ever moving away from its placement value — your judgment call, but say which you picked and why.

## Verify

`pnpm lint && pnpm typecheck && pnpm test`. Also manually sanity check (or add a test) that: a
wall item's rotate controls are absent/disabled in the toolbar, `R` does nothing to a selected
wall item, and a floor/ceiling item is unaffected (still rotates normally, controls still show).

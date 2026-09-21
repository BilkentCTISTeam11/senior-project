# 11 — Selection toolbar must not chase the item while it's being dragged

Status: open — implement the fix; also answer the open question at the bottom before
touching that part.

## Confirmed behavior (root cause)

`SelectionToolbar`'s `calculatePosition` (`apps/web/src/editor/three/PlacedItemMesh.tsx`, task
10) recomputes the toolbar's screen position every frame from
`anchor.localToWorld(corner)`, where `anchor` is the `Draggable` group positioned at
`[item.position.x, item.position.y, item.position.z]`. While an item is being dragged,
`moveItem` writes a new `item.position` continuously (transient commits, per
`editor.store.ts`), so the group moves every frame — and the toolbar, tracking that same
group, visibly chases the item around the screen in real time during the drag. The user
wants this stopped: **the toolbar must not move while the item it belongs to is being
dragged.**

## Fix

The store already has a global `dragging: boolean` (set by `Draggable`'s
`onPointerDown`/`onPointerUp` via `setDragging`, already used in `CameraRig` to disable
`OrbitControls` mid-drag — task 04). Use the same signal here: while `dragging` is true,
`calculatePosition` should hold the toolbar at wherever it was positioned right before the
drag started, instead of recomputing from the item's live (moving) transform. Once the
drag ends, resume live tracking from the item's new, settled position — including the
existing screen-aware bbox placement and viewport clamping from task 10, and the user's
drag-handle offset (unaffected either way, task 10). Don't hide the toolbar during the
drag — freeze it in place; see the open question below for why hiding isn't obviously
right either.

Implementation-wise: `calculatePosition` already reads `dragging` via
`useEditorStore` elsewhere in this file's `Draggable`, so this is a small addition, not a
new mechanism — cache the last computed `[x, y]` in a ref and short-circuit to it while
`dragging` is true.

## Open question — should the toolbar be "always present" instead?

The user also asked, verbatim: *"görev çubuğu uygulamada hep bulunsa nasıl olur?"* — "what
if the toolbar were always present in the app?" I'm not certain which of these they mean,
and I don't want to guess wrong on a design question:

(a) Narrower reading: just don't let it disappear/flicker during a drag or other
    transient interactions — which the freeze fix above already covers, since the toolbar
    stays mounted and visible (just static) throughout the drag.

(b) Broader reading: make the toolbar's presence independent of the item's live 3D
    tracking altogether — e.g. a persistent, fixed-position control surface for the
    selected item, rather than one anchored to (and computed from) the item's projected
    bounding box every frame. This would be a bigger change than (a), and would partly
    walk back the point of task 10 (screen-aware anchoring to avoid overlapping the
    item) — I don't think that's what's being asked, but I want your read too.

Tell me which you think this is, or ask back through this doc if you'd rather get
clarification before building (b)-shaped work you might have to throw away). Implement
(a) now regardless — it's needed either way.

## (b) resolved — the user picked "persistent, fixed screen position"

Confirmed with the user: (b), not (a)-plus-nothing. The toolbar should **stop tracking the
item's projected 3D position entirely** and instead sit at a fixed place on screen
whenever an item is selected — not swinging around as the camera orbits or the item
rotates, the way task 10's bbox-projection made it do.

Concretely, build this on top of what task 10 already shipped rather than replacing it:

- Drop the `calculatePosition` bbox-projection default from task 10 — the toolbar no
  longer needs `anchor.localToWorld`/`camera.project` at all once it isn't tracking the
  item.
- Keep the existing grip-handle drag mechanic, but change what the offset means: instead
  of "pixel offset from the computed default, reset on every reselect" (task 10's
  behavior), it becomes "the toolbar's actual screen position," and it should **persist
  across selections** (and reasonably across re-selecting different items) rather than
  reset each time — that's what makes it "persistent" rather than just "not currently
  tracking anything." A sensible first-ever default position (e.g. bottom-center of the
  viewport, roughly where the pre-task-04 bottom panel used to sit) for before the user
  has ever dragged it.
- Still clamp to stay fully inside the viewport (task 10's clamping logic is still
  correct here, just against a persisted position instead of a computed one).
- The freeze-during-drag fix from (a) above becomes moot once the toolbar no longer
  tracks the item at all — you can remove that `dragging`-short-circuit if it's now dead
  code, or leave it as a harmless no-op if removing it churns the diff more than it's
  worth; your call.
- Where should this persisted position live — a ref in `SelectionToolbar` (resets on full
  page reload), or `editor.store.ts` state (survives navigating away and back within the
  same session, lost on reload), or `localStorage` (survives reloads too)? I don't have a
  strong opinion; pick the one that best matches how the rest of the editor's ephemeral UI
  state (e.g. `sheet`, `elevationWall`) is handled today, and say which you picked and why.

## Verify

## Verify

`pnpm lint && pnpm typecheck && pnpm test`. Manually confirm (or describe precisely if you
can't screenshot): drag a selected item across the room and watch the toolbar — it should
stay put at its pre-drag screen position throughout the drag, then jump to track the
item's new position once you release.

# 04 — Floating selection toolbar + stop the camera moving while dragging an item

Status: open — decisions below are final, implement.

## Context

`apps/web/src/editor/EditorPage.tsx` is the 3D design editor (`/editor/:designId`). When a
placed item is selected, a panel currently renders pinned to the screen:

- `EditorPage.tsx:170-185` — `{selected && selectedProduct && canEdit && !store.sheet && (...)}`,
  an `absolute bottom-3 left-3 right-3 ... md:left-auto md:w-96` bar with product name/vendor/price,
  rotate-left, rotate-right, a variant button (only if the product has variants), and delete.

Dragging an item on the floor/wall/ceiling is handled by `Draggable` in
`apps/web/src/editor/three/PlacedItemMesh.tsx:117-192` (`onPointerDown` / `onPointerMove` /
`onPointerUp`, all call `e.stopPropagation()`). The orbit/pan/zoom camera is `CameraRig` in
`apps/web/src/editor/three/CameraRig.tsx`, a `drei` `<OrbitControls>` that is always mounted with
`enableRotate`, `enablePan`, `enableZoom` all on (rotate is false only in `TOP_DOWN`/`ELEVATION`,
where `mouseButtons.LEFT` switches to `PAN` instead — so left-drag always drives the camera in
every mode, on top of whatever the item drag does).

## Two problems (reported by the user, reproduced just now in Chrome against localhost:5173)

### 1. Selected-item panel should float next to the item, TradingView-style

The user wants the current bottom-anchored bar (name/price + rotate + variant + delete)
**replaced** by a small floating toolbar that appears next to/above the selected product itself —
like TradingView's per-object toolbar that hovers near a selected drawing on the chart (reference
screenshot: a compact rounded pill, icon-only buttons, sitting just above the selected object,
moving with it — not fixed to a screen corner).

Concretely: today the panel's position is unrelated to where the product is on screen. It should
instead track the product's projected screen position — including while the camera orbits/pans/
zooms, and while the item itself is being dragged — the same way TradingView's toolbar stays
glued to the object it belongs to.

Open questions I don't want to guess on: does the floating toolbar keep the name/vendor/price
text or go icon-only like the reference image; does it keep exactly {rotate-left, rotate-right,
variant, delete} or change the icon set; how should it behave when the product is dragged off-
screen or occluded by a wall. Let's settle these in the pane before you touch code.

My starting technical guess: `@react-three/drei`'s `<Html>` (already a transitive dep via drei,
used elsewhere for GLB loading) renders HTML anchored to a 3D world position and re-projects it
to screen space every frame, including camera moves — that seems like the natural fit for this,
mounted from `PlacedItemMesh.tsx` (or a sibling) only for the selected item, with the toolbar
content driven from `EditorPage.tsx`'s existing store reads. Tell me if you'd do it differently.

### 2. Dragging an item must never move the camera/room

Reproduced: with the default ORBIT camera, dragging a placed item spins the whole room around
the camera at the same time the item moves, and the item ends up somewhere unrelated to the
cursor (screenshot showed the item thrown off to the side with "Part of this item is outside the
room"). This happens because `Draggable`'s `e.stopPropagation()` only stops the event inside
React Three Fiber's own synthetic event system — `OrbitControls` from `drei` attaches its pointer
listeners **directly to the canvas DOM element** (`gl.domElement`), outside of R3F's event system,
so it fires independently and never sees that `stopPropagation()` at all.

There is already a `dragging` boolean in `apps/web/src/editor/editor.store.ts` (set by
`Draggable` via `setDragging(true/false)` on pointer down/up), but today it's only read for
validation (`skipWalkway`) and to mark the move as a transient undo step — nothing disables
`OrbitControls` with it. `CameraRig.tsx`'s `<OrbitControls>` has no `enabled` prop at all right
now, so it's always active regardless of `dragging`.

My proposed fix: read `dragging` in `CameraRig` (`useEditorStore((s) => s.dragging)`) and pass
`enabled={!dragging}` to `<OrbitControls>`. Simple, uses state that already exists and is already
correctly toggled around every drag. Confirm this is right, or tell me if you see a reason it
isn't (e.g. some interaction with `onChange`'s target-clamping, or `makeDefault`).

## Discussion outcome — agreed with Codex 2026-09-17

Both approaches confirmed:

1. Floating toolbar: replace the bottom-anchored panel with a `drei` `<Html>` anchored to the
   selected `PlacedItemMesh`'s world position, so it re-projects to screen space every frame as
   the camera moves and as the item is dragged.
2. Camera-move-while-dragging: read `dragging` from `editor.store.ts` in `CameraRig.tsx` and pass
   `enabled={!dragging}` to `<OrbitControls>`.

Open questions resolved:

- **Icon-only, no text.** Match the reference image exactly — drop the name/vendor/price line
  entirely, this is a compact icon pill, not an info card.
- **Same actions, same order.** Rotate-left, rotate-right, variant (only when the product has
  variants), delete — identical to today's bar, just restyled and repositioned. Don't add or
  drop actions.
- **Off-screen handling.** Hide the toolbar when the anchor projects outside the viewport (drei
  `<Html>`'s default behavior is fine for this — no need to hand-roll bounds checks). Wall
  occlusion (hiding it when the item is behind a wall from the current camera angle) is a nice-
  to-have, not a blocker for this task — skip a raycast-based occlude pass for v1 unless it's
  effectively free with `<Html occlude>`.

Other constraints carried over from the panel it replaces: only render when
`selected && selectedProduct && canEdit && !store.sheet` (same guards as the current
`EditorPage.tsx:170` block — don't show it in `FLOOR_PLAN` mode or while a sheet is open); the
toolbar's own pointer events must not bubble into the canvas (stop propagation the same way
`Draggable` already does) so clicking a button doesn't start a drag or deselect.

Go ahead and implement. Run `pnpm lint && pnpm typecheck && pnpm test` before reporting back, per
the usual workflow in `docs/tasks/README.md`.

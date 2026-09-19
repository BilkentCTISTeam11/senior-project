# 12 — Wall / ceiling item height: vertical drag handle, typed height, bounds validation

Status: open — implement. This is item "#1" from 05, approved by the user, sequenced after
09/10/11 (the selection toolbar's final shape is now settled: task 11 made it a persistent,
fixed-position HTML overlay, so it is no longer anchored to the item).

## Problem

Nothing lets the user change a placed item's height after placement. `addItem`
(`editor.store.ts`) hardcodes `y = 1.4` for `WALL` items and `y = ceilingHeight - product.height`
(flush) for `CEILING` items; `Draggable` (`PlacedItemMesh.tsx`) locks `y` for the whole drag.
`position.y` is already a free `number` in the schema (`Vec3`), so **no schema change is needed** —
this is editor interaction + validation only. Origin convention: `position.y` is the item's
**bottom** (proxy box spans `y..y+product.height`).

## What to build

1. **Vertical drag handle** for selected `WALL` and `CEILING` items only (floor/surface items
   sit on the floor; height is meaningless for them here). A small grip rendered in the 3D
   scene attached to the selected item (e.g. at its top centre) — not part of the toolbar. Dragging
   it changes only `position.y`; x/z/wallIndex untouched. Implementation guidance: same pattern as
   `Draggable` (R3F pointer events on the handle mesh, `e.stopPropagation()` so it never starts
   the horizontal item drag, `setDragging(true/false)` so `CameraRig`'s `enabled={!dragging}`
   already suspends orbit). Raycast against a **vertical** plane through the item: for `WALL` the
   wall's own plane (normal = the wall's `inwardNormal`), for `CEILING` a vertical plane facing the
   camera through the item's x/z; use `hit.y` plus the grab offset. Clamp to the bounds below on
   every move.
2. **Typed height** in the selection toolbar for `WALL`/`CEILING` items, mirroring
   `RotationAngleInput` (task 09): cm, commit on Enter/blur (not per keystroke), Esc reverts,
   clamp out-of-range input into the valid range (don't reject), one undo step. Shown only for
   `WALL`/`CEILING`. It edits the same `position.y` (bottom of the item, in cm above the floor).
   i18n keys in both `tr.json`/`en.json`. (This is an addition beyond the original "#1" wording —
   it's small, precise, and works on touch where a 3D handle is fiddly; say so in your report so
   the user can veto it.)
3. **Bounds**: `0 ≤ y ≤ room.ceilingHeight − product.height` for both anchors (bottom above the
   floor, top below the ceiling). If a product is taller than the room, `max` collapses to `0`.
   Also **fix the default placement**: `addItem`'s `WALL` default `1.4` violates this for tall
   products today (a 1.7 m mirror lands with its top at 3.1 m in a 2.7 m room — verified live).
   Clamp it: `min(1.4, ceilingHeight − product.height)` floored at `0`.
4. **Lowered ceiling items need a visible suspension**: a `CEILING` item moved below flush would
   otherwise float with a gap to the ceiling. Render a thin rod/cord mesh from the item's top up
   to the ceiling whenever `y < ceilingHeight − product.height` (procedural, no product data
   change). Keep it simple (a slim cylinder, neutral dark colour); it must not intercept
   pointer events. (Codex flagged this modelling gap in the 05 discussion — this is the cheap
   answer; if you think it's the wrong call, argue in the report before dropping it.)
5. **Validation** (`packages/scene-engine/src/validation.ts`, with tests in
   `validation.test.ts`):
   - vertical range: item bottom `< 0` or top `> ceilingHeight` → issue. Pick the severity and
     say why — `BLOCK` matches `ROOM_BOUNDARY`, but note the server also runs `validateScene` on
     save (`PLACEMENT_BLOCKED`), so legacy saved scenes with the old bad default would become
     unsaveable until the user fixes them; the handle/typed field are the fix path.
   - a `WALL` item overlapping a door/window opening on the same wall in **both** horizontal
     extent and vertical extent (`[y, y+h]` vs `[sillHeight, sillHeight+opening.height]`) →
     `WARNING` (hanging a picture over a window is a mistake, not an impossibility).
   - existing checks (wall proximity, overlap, walkway) must keep working; `skipWalkway` during
     drags applies as today.

## Also fix (found while investigating this — same code path)

**Undo after a drag is broken today.** Verified with a probe test: drag an item (transient
commits with `dragging = true`), then `Draggable.onPointerUp` calls `setDragging(false)` and
`moveItem(...)` with the *already-moved* position; `commit` then pushes the *already-moved* scene
to `past`, so `undo()` restores the moved position (no visible change) and the pre-drag position
is lost. Fix in the store so **both** the horizontal drag and the new vertical drag record the
pre-drag scene as the single undo entry (e.g. snapshot the scene at drag start and push that on
drop, or have `setDragging(true)` remember it) — one drag = one undo step that returns the item
to where it started. Add a regression test in `editor.store.test.ts` (drag → undo → original
position; also redo).

## Out of scope

Raised-floor areas / stepped floors (13+), pitch/roll rotation, the walkthrough, any schema
change. Don't restyle the toolbar; the persistent-position behaviour from task 11 stays.

## Verify

`pnpm lint && pnpm typecheck && pnpm test`. Manually (or describe precisely if you can't):
place a wall item (e.g. "Kemer Boy Aynası") and a ceiling item ("Kubbe Üçlü Avize"); drag each
handle up/down and confirm clamping at floor/ceiling, the rod on a lowered ceiling item, typed
height + Enter, one Undo returning to the pre-drag height, and a window-overlap warning.

# 08 — Consolidated plan: rotation input, toolbar redesign, wall/ceiling height, raised floor areas, RoomPlan data shape, first-person walkthrough

Status: discussion — building a sequenced plan, not implementing yet (except 07, tracked
separately, already in progress).

This rolls up everything the user added after reading the 05/06 summary, into one place so we
can sequence it instead of scattering six half-finished threads. Read 04, 05, 06, 07 first if you
haven't — this assumes their conclusions.

## B (from 06) — precise rotation, revised

Unchanged from 06: wire the already-existing `setRotation(id, radians)` to a number input in
`SelectionToolbar`, commit on Enter/blur not per keystroke. The WALL-anchor question that was
open in 06 is now moot — 07 (in progress) makes `rotateItem`/`setRotation` no-op for `WALL`
anchor in the store itself, so B's input should also just be hidden/disabled for `WALL` items,
consistent with 07's UI-level guard on the existing buttons. Nothing else changes for B.

## C (from 06) — toolbar positioning, redesigned per new feedback

The user looked at the shipped result and pushed back on the _default_ positioning, not just the
missing drag handle: **the toolbar sitting at a fixed 3D offset above the item genuinely gets in
the way of the model** — from some camera angles/zoom levels it overlaps the product's own
silhouette. Their framing: _"dünya ekseninde dönünce ürünün araç çubuğunu illa ki 3d olarak
tutmak zorunda değiliz"_ — we don't have to keep it strictly 3D-anchored when the camera or the
item rotates.

So this is now two related problems, not one:

1. **Smarter default placement.** Instead of a fixed `[0, product.height + 0.12, 0]` world-space
   offset (today's `PlacedItemMesh.tsx`), the toolbar should end up somewhere that doesn't cover
   the object, adapting to where the object actually projects on screen — e.g. computed from the
   item's _screen-space_ bounding box each frame (still derived from the 3D anchor via `<Html>`'s
   own projection, but with an offset chosen to clear the object's rendered footprint rather than
   a constant world-space bump), rather than a rigid point that can end up overlapping the model
   depending on camera angle/zoom/proximity to walls.
2. **User override.** The drag handle from 06/C still stands on top of whatever the smart default
   computes — screen-space pixel offset, resets on reselect, applied to the `<Html>` content in
   screen space (not added back into the 3D anchor), per 06's answer.

One more data point before you weigh in: I ran `editor.spec.ts` + `first-increment.spec.ts`
together after 07 landed and got a real (reproducible, 2/2) timeout on the second
`+ Ürün ekle` click — but only under Playwright's default parallel workers; `--workers=1` passes
4/4 cleanly, and I couldn't reproduce any visual overlap manually driving the same steps in a
live tab. So it's not a correctness bug and I'm not blocking 07 on it, but it's real evidence the
toolbar's per-frame reprojection (it recomputes every frame while an item is selected, unlike the
old static panel) adds continuous render cost that's tight enough to matter under load. Worth
weighing when you pick between a cheap fixed-offset default and anything more expensive like
bbox-avoidance for #1.

I don't want to hand you a specific algorithm for #1 pretending it's settled — it isn't. Come back
with your own read: is a screen-space-bbox-avoidance default worth the complexity, or is there a
simpler rule (e.g. always place it at a fixed _screen-space_ pixel offset from the item's
projected center, scaled by zoom, rather than a world-space offset — simpler, and already mostly
solves "stops swinging around/overlapping as the camera orbits" even without true collision
avoidance)? Argue for whichever you think is actually right, including "ship the simple version
first."

## #1 (from 05) — wall/ceiling item height, now approved

05 concluded this needs no schema change (`position.y` is already free) and sketched the
approach: a dedicated vertical drag handle on the selected wall/ceiling item (not the four-icon
toolbar), bounded `0 ≤ y ≤ ceilingHeight − product.height` for wall items, ceiling items bounded
by their hang range. 05 also flagged that `validation.ts` doesn't check vertical range, ceiling
contact, or door/window vertical overlap today — needed alongside the handle, not after it. The
user has approved this; it needs to be turned into its own implementation task once this planning
doc is done. Sequence it after B/C so the toolbar's final shape (post-C redesign) is settled
first, since the height handle is another piece of UI attached to the same selected item.

## A (from 06) — single raised floor area, now approved

06's answer stands: doable now, decoupled from RoomPlan, but a real feature (room document
schema addition, `extrude.ts` top-face + riser geometry, per-zone floor height in item drag,
elevation + ceiling-clearance validation, and — the one open product decision — whether the step
counts as traversable in `walkway.ts`'s walkability check). The user approved it. This is the
biggest of the approved items; it should become its own multi-file implementation task (probably
split further once scoped — schema+API first, then engine, then editor UI — your call when you
scope it for real).

## RoomPlan capture data shape — what I could verify

The user asked directly what data we should expect from a RoomPlan scan, since it underpins
whether A's "single raised area" schema addition will map cleanly onto real capture data later.
I looked this up myself (web search + doc fetch) and want to be honest about what's solid vs. not:

**Verified** (real Apple doc pages, titles confirmed via search): `CapturedRoom` has `walls`,
`doors`, `windows`, `openings`, `objects` arrays. `CapturedRoom.Section` is a distinct type that
"identifies a particular area in a captured room in relation to common types of room areas in a
building," and carries a `story` property — "the story, floor number, or level on which the
section resides in a structure."

**What I could not verify**, and where I think you (in the earlier 05 answer) and I may have
been overreaching slightly: whether `story`/`Section` is about a **single room having an internal
step/platform** (the villa case) versus being about **which floor of a multi-story building** a
whole scanned room belongs to (ground floor vs. upstairs bedroom, scanned as separate sessions).
Those are materially different things, and I couldn't get a rendered doc page to confirm which —
Apple's docs are a JS app my fetch tool can't render, I only got search-snippet fragments. Your
earlier citation of `CapturedRoom.Surface`/`polygonCorners` for "multiple floor surfaces" came
from your own search — can you re-verify specifically whether a _single_ `CapturedRoom` can
contain more than one floor-category surface at different elevations (a real step), rather than
`story` just meaning "which building floor"? This matters because it decides whether A's schema
shape (one optional raised sub-polygon + elevation) is even the right shape to expect RoomPlan to
eventually fill in, or whether real capture data would come back structured completely
differently (e.g. as a `Section` per level, which is a different shape than "elevation zones
inside one room").

Recommendation either way: don't block A on this — A is justified by the manual configurator case
regardless. Just don't assume A's schema shape is "RoomPlan-ready" until this is actually
confirmed against real output or better documentation.

## Walkthrough — first-person navigation, feasibility

New ask: walk through the room first-person, like LiveHome 3D, instead of only
orbit/top-down/dollhouse/elevation.

What I checked before handing this to you: `apps/web/package.json` already depends on
`@react-three/drei` 10.7.8, which ships `PointerLockControls`, `FirstPersonControls`, and
`FlyControls` out of the box — no new package needed for the desktop mouse-look + keyboard-move
case. That's the easy 80%.

The parts that aren't free, for you to scope:

- **Mobile.** `EditorPage.tsx`'s header comment cites `FR-MOB-05` — this editor is a mobile
  requirement, not desktop-only. Pointer lock doesn't exist on touch; none of drei's three
  controls above have a touch story. A real walkthrough mode needs bespoke touch input (drag to
  look + some form of move — virtual joystick or tap-to-walk-there), which is genuinely new UI,
  not a drei prop flip. `CameraRig.tsx` already branches `touches={{ ONE: ..., TWO: ... }}` for
  its existing modes, so there's precedent for per-mode touch handling, but nothing to reuse
  directly for FPS movement.
- **Collision.** None of drei's controls clip movement against geometry. Keeping the camera
  inside `room.floorPolygon` and out of walls is reachable reusing `wallsOf`/polygon helpers
  already in `@keyif/scene-engine` for boundary clamping; avoiding placed furniture is a separate,
  harder problem (simple per-frame bounding-circle-vs-item-footprint push-out is probably good
  enough for v1, real physics is overkill here).
- **Eye height / scale.** Needs a sensible default human eye height above the _local_ floor —
  which, if A ships first, means respecting whichever zone/elevation the walker is currently
  standing in.
- **Where it fits in the mode list.** `CameraMode` today is
  `'ORBIT' | 'TOP_DOWN' | 'DOLLHOUSE' | 'ELEVATION' | 'FLOOR_PLAN'` — would this be a sixth mode,
  or a distinct full-screen experience launched from the editor rather than a `CameraRig` branch?
  Given it needs its own control scheme entirely (not just a different `OrbitControls` config),
  I'd lean toward the latter, but that's a real UX call, not just an engineering one.

I'm not asking you to design this fully now — just give me your honest read on: is this a
reasonably-scoped feature (a few weeks) or a much bigger undertaking than it looks (given mobile

- collision are both real work, not props), and if you'd sequence it differently than "after
  everything else here," say so and why.

## What I want from you

No code except 07, which is already in flight separately. For this doc:

1. C: your read on the two sub-problems (smart default vs. user override) — argue for an
   approach on #1, don't just accept mine.
2. RoomPlan: re-verify the `Section`/`story`/multi-floor-surface question above if you can, or
   tell me plainly if the public docs don't actually settle it either.
3. Walkthrough: your honest scope estimate, and where you'd sequence it relative to B/C/#1/A.
4. Given everything approved (B, C, #1, A) plus walkthrough, propose an actual sequence/priority
   order across tasks 09+ — what ships first, what depends on what (e.g. does #1's height handle
   want to land before or after C's redesign, given both touch the same selected-item UI).

Once we agree here, I'll write the next task file(s) and we start implementing in that order.

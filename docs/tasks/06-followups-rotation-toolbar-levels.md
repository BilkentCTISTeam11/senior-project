# 06 — Three follow-ups from the vertical-placement discussion (05)

Status: discussion only — no implementation, see "What I want from you" at the bottom.

The user added three more points after reading the 05 summary. Two are small and close to
ready; one reopens part of 05 with a real example. Keep them separate — don't let the big one
block the small ones.

## B. Precise rotation by typed angle, not just the ±15° buttons

Today the floating toolbar (task 04) only offers `rotateItem(id, ±Math.PI/12)` — fixed 15°
nudges. The user wants to type an exact angle when they need finer control than the nudge
buttons give.

Good news I already confirmed reading `editor.store.ts:172`: there's an **unused**
`setRotation: (id, radians) => void` action already in the store, doing exactly
`rotationY: normalizeAngle(radians)` — an absolute set, no schema involvement (`rotationY` is
already an unconstrained `z.number().finite()`, nothing quantizes it to 15° steps anywhere
except the toolbar buttons themselves). So this is, on the surface, just wiring a number input
in `SelectionToolbar` to a store action that's already sitting there unused.

One wrinkle I found that changes what this control should even do: for `WALL`-anchored items,
`PlacedItemMesh.tsx:226` **overrides the rendered rotation entirely**:
`item.anchor === 'WALL' && room ? [0, wallRotation(room, item.wallIndex ?? 0), 0] : [0, item.rotationY, 0]`
— a wall item's facing is always derived from which wall it's snapped to, and `item.rotationY`
is never read for rendering in that case. So today, clicking the existing rotate-left/rotate-right
buttons on a wall item calls `rotateItem` and writes `rotationY`, but it's visually inert — the
item doesn't move. (Worth flagging on its own regardless of this task: is that intentional, or is
it a bug that predates 04?) Whatever the answer, a typed-angle input has to account for it — either
hide/disable it for `WALL` anchor, or decide wall items should be rotatable to face away from
their wall after all (in which case the `wallRotation` override needs to go, which is a bigger
change than this task).

## C. Let the user drag the toolbar itself somewhere else

Referencing the same TradingView toolbar image again: it has a grip handle (the "⠿" icon on the
far left) so the user can pick the whole toolbar up and move it, independent of the object it
belongs to — e.g. if it's covering something they want to see. The user wants the same for our
`SelectionToolbar` (task 04): it currently always renders at a fixed offset,
`<Html position={[0, product.height + 0.12, 0]} center>` in `PlacedItemMesh.tsx`, purely derived
from the item's world position. There's no state for a user override today.

This is view-only UI state, not design data — it shouldn't go in `SceneDocument`/`PlacedItem`.
My assumption: a screen-space pixel offset kept per selection (resets when selection changes,
not persisted), applied on top of the computed anchor position. Tell me if you'd model it
differently (e.g. keyed by item id and kept across a session, so re-selecting the same item
remembers where you dragged its toolbar).

## A. Floor/ceiling "levels" in the room configurator — not just future RoomPlan capture

This revisits part of task 05, but from a different angle. 05's conclusion was "don't design
non-flat floor support until we see real RoomPlan capture output." The user's pushback: this
isn't only a capture problem. Their own example — a real villa with **a single step up from the
ground-floor level** — is a case for the **manual room configurator** (quick rect / freeform
polygon), completely independent of whether RoomPlan exists yet. Some homes are also slightly
sloped, but the concrete, common case is a **discrete step/platform**, not a continuous slope.

So the question to actually answer: is there a minimal, scoped way to let someone manually model
"my room has one raised platform/step" in the configurator now, without redesigning
`RoomDocument` for arbitrary terrain — given (from 05) that `extrude.ts`, `walkway.ts`, and
`validation.ts` in `@keyif/scene-engine` all currently assume one flat floor at `y=0` and one flat
`ceilingHeight`. E.g.: is a second, smaller `floorPolygon` at its own elevation (a "zone") a
tractable v1, or does that cascade into walkway/validation/extrude changes big enough that it's
really the same undertaking as the RoomPlan case and should wait?

## What I want from you

No code. For each:

- **B**: confirm the store side is really this thin, and give me a straight answer on the WALL
  rotation-override question above — bug or intentional — and what a typed-angle control should
  do for wall items given it.
- **C**: sanity-check the screen-space-offset approach, or argue for something else; note
  anything about `drei`'s `<Html>` that makes a user-draggable offset awkward (it recomputes
  position from the 3D anchor every frame, so the offset needs to be added after that, not
  fight it).
- **A**: give me your honest read on whether one raised-platform "zone" is meaningfully smaller
  than full non-flat-floor support, or whether it's the same problem wearing a smaller costume.
  If it's tractable, sketch roughly what would need to change (schema + which scene-engine
  functions); if not, say so plainly rather than scoping a v1 that quietly becomes v2's problem.

Keep B/C answers short — they're close to actionable. Spend the real thinking on A.

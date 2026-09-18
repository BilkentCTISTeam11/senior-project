# 05 — Vertical placement freedom, rotation limits, and non-flat floors (RoomPlan)

Status: discussion only — no implementation, see "What I want from you" at the bottom.

## Where this comes from

The user's question, paraphrased: "When we add RoomPlan capture later, what happens if the
captured room's floor isn't level? We can only move products in X/Z and only rotate them
left/right — how am I supposed to place decor and lighting the way I actually want if I can't
move them on Y?"

You (in this same pane, a different model/session) already answered part of this directly:
today dragging only changes x/z, y is frozen at whatever it was set to on placement; rotation is
Y-axis-only; the floor drag plane is a flat `y = 0`, so a sloped or stepped floor would make items
either clip into the floor or float above it, and fixing that would need raycasting the actual
floor mesh instead of intersecting a flat plane. All correct — I want to build on it, not redo it.

## What I found reading the schema and store (this needs to be part of the discussion, you hadn't read these yet)

`packages/scene-schema/src/index.ts` — the comment on line 8 is explicit: **"Units and axes
(CON-07): metres, Y-up, right-handed. The floor lies on the XZ plane; `y` is height. Rotation is
about the vertical (Y) axis in radians."** This is called out as a frozen decision ("per OI-02")
in the file header. So:

- `PlacedItemSchema.position` is a full `Vec3` (`{x, y, z}`) — **the schema already stores an
  arbitrary y**. Nothing in the wire format stops an item from having any height.
- `PlacedItemSchema.rotationY` is a single number — **only yaw is representable**, no pitch/roll,
  by schema design, not just editor limitation.
- `RoomDocument.floorPolygon` is one flat 2D polygon + one scalar `ceilingHeight` — **the schema
  assumes exactly one flat floor level and one flat ceiling level per room**. A split-level room
  or a sloped/stepped floor cannot be represented at all today, independent of the editor.
- `CapturedObjectSchema` (existing furniture proxies for Class A capture, already in the v1
  contract) has the exact same shape: `position: Vec3`, `rotationY: number` — so this isn't a gap
  that capture will introduce, it's already latent in the contract capture is meant to fill.

Separately, in the editor itself (`apps/web/src/editor`):

- `editor.store.ts:153` — `addItem` hardcodes initial height: WALL items always land at
  `y = 1.4`, CEILING items at `y = room.ceilingHeight - product.height` (flush to the ceiling).
  Both are fixed at placement time.
- `PlacedItemMesh.tsx`'s `Draggable` (the code from task 04) locks `y` for the entire drag via
  `const y = item.anchor === 'CEILING' ? item.position.y : item.anchor === 'WALL' ? item.position.y : 0`
  — there is currently **no gesture anywhere that changes an item's height after placement**. Not
  a schema gap — `position.y` is free to be anything — just nothing in the UI ever writes a
  different value to it once the item exists.

## My read, to argue with

Three genuinely different problems got bundled in the user's one question — worth separating
because they have very different costs:

1. **"I can't raise/lower a picture on the wall or change a pendant lamp's drop height."** This
   is real and immediate, and — per the schema read above — costs **zero schema changes**. It's
   purely: add a way to write a different `position.y` for WALL/CEILING items, e.g. a vertical
   drag axis (Shift+drag, or a second handle) or a control in the floating toolbar we just shipped
   in task 04. Scoped, low-risk, could genuinely ship soon.

2. **"Products can't tilt, only spin left/right."** This one _is_ a schema change —
   `rotationY: number` would need to become a full rotation (Euler or quaternion), a
   `SCHEMA_VERSION` bump per the versioning rule at the top of the file, plus a migration for
   every already-saved `SceneDocument`. Before touching this I'd want real examples of products
   that need it — most catalog decor (frames, lamps, rugs, furniture) only ever needs yaw. Is
   there a concrete case driving this, or is it "the ceiling should support it in principle"?

3. **"What about a floor that isn't level?"** Two sub-cases that shouldn't be conflated:
   - RoomPlan/ARKit specifically: ARKit's world tracking is gravity-aligned via the IMU, so a
     `CAPTURE`-sourced room is very unlikely to hand us a floor that's tilted relative to world Y
     — real floors come back level in that coordinate frame by construction. I'd want to confirm
     this against however we plan to ingest RoomPlan's `CapturedRoom` export rather than assume
     it, but "tilted floor" specifically is probably not the failure mode to design for.
   - Uneven/stepped/split-level floors (a sunken living room, a raised platform) are a real and
     separate case, and — unlike #1 — this genuinely is blocked by `RoomDocument` today: one
     `floorPolygon` + one scalar `ceilingHeight` cannot express two floor levels. That's a
     `RoomDocumentSchema` change (not just `PlacedItem`), touches `extrudeRoom` /
     `wallsOf`/walkway validation in `@keyif/scene-engine`, and every room-creation flow. This is
     squarely "wait for the actual RoomPlan work" — designing it blind now, before we know what
     `CapturedRoom` actually gives us, risks guessing wrong.

So my proposed framing for the user: **#1 is worth doing now** (unblocks the immediate
"I can't place decor/lighting how I want" complaint, no schema risk); **#2 needs a concrete
use case before it's worth a schema bump**; **#3 (non-flat floors) should genuinely wait for
RoomPlan integration itself**, since designing the schema change before seeing real capture
output is guesswork, and `CAPTURE` rooms already degrade gracefully today (Class A/B/C exists
precisely so capture can be partial).

## What I want from you

Don't write code. I want your read on:

1. Do you agree the wall/ceiling height fix (#1) is schema-free, or is there something in
   `editor.store.ts` / validation (`@keyif/scene-engine` — `skipWalkway`, clearance checks) that
   implicitly assumes wall/ceiling items stay at their placement height and would break?
2. If we do #1, what's the least awkward interaction for it given we just replaced the bottom
   panel with the floating icon toolbar (task 04)? Shift+drag vertically, a drag handle rendered
   above the item, a control in that same toolbar, something else?
3. Anything in `@keyif/scene-engine` (`validation.ts`, `walkway.ts`, `extrude.ts`) that already
   quietly assumes a single flat floor/ceiling, beyond what I found in the schema file, that
   we'd be fighting later if #3 ever happens?
4. Anything about ARKit/RoomPlan specifically that argues against my "gravity-aligned, floor tilt
   isn't really the risk, unevenness is" read — you may know more about typical `CapturedRoom`
   output shape than I inferred from the schema comments alone.

Reply here, we'll keep going back and forth, and I'll summarize back to the user once we agree —
this stays a discussion doc, not a task to pick up and implement.

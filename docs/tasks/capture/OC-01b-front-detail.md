# OC-01b — Front detail: framed doors, recesses, edge handles

Status: built and reviewed 2026-11-13 (review findings and fixes at the end). Follows the owner's first own product
(a mirrored six-door wardrobe, see `OC-01-results.md`): the model had the right layout and sizes but read as a plain
box, and the owner said so.

## Why

The first blueprint vocabulary gives a front one shape: a flat slab with an optional round bar or knob. Looked at
beside the manufacturer's catalogue pictures of the same wardrobe, three things that make this product recognisable
had no part in the vocabulary at all:

1. each glass door is a slim metal frame around the glass;
2. the two plain outer doors carry a routed horizontal band at about 0.9 m with a rectangular recessed grip in it;
3. the handles are slim flat profiles on the opening edge of the door, about 30 cm long, not round bars on posts.

The reviewer prompt also told the model not to count "details smaller than a centimetre", so both samples were
accepted in the first round with those differences named and waved through.

## What changes

All of it is in the `fronts` entry of a blueprint; boxes and cylinders are untouched. The new fields have defaults,
so blueprints and drafts stored before this change read and build exactly as before (asserted by a test).

| Field | Meaning | Built as |
| --- | --- | --- |
| `frame: { width, material } \| null` | every front of the grid is a frame in `frame.material` around a panel of the front's own material | four bars at the front plane and the panel 3 mm behind it |
| `recesses: [{ x, y, depth, material \| null }]` (at most 8) | a rectangle sunk into every front it overlaps, in the blueprint's own coordinates: a routed band, a grip, a sunk panel | the front is cut into rectangles that share its back; a sunk one ends `depth` behind the surface it is cut into (the frame's face, or the panel's) and never leaves less than 2 mm of the front |
| `handle.kind: 'edge'` | a flat pull on the opening edge of a door (along the top edge of a drawer front) | one box 12 mm wide standing 25 mm off the front, 8 mm inside the edge, rooted inside the front |
| `handle.height` | height of a door handle's centre above the floor; 0 keeps the default | used for doors when it lies inside the door; drawers ignore it |

Rules of the cut (`frontPieces` in `packages/scene-engine/src/blueprint/expand.ts`):

- Regions are applied in order: the frame's panel first, then the recesses as written. Where recesses overlap the
  deepest wins, and the last material named at a spot is the one seen there; a recess with `material: null` keeps what
  is under it.
- A recess is clipped to each front it overlaps; one that misses a front leaves it alone. A frame that would leave a
  panel under 1 mm is left out.
- No piece is thinner than 1 mm: an edge that close to a line already cut lies on that line, and an edge within 3 mm of
  the front's own edge lies on the edge. Fronts are sized by the grid (a third of 1494 mm), recesses are written on
  whole millimetres; without this a 0.5 mm sliver is cut and then dropped by the builder with an issue against the
  whole door.
- The front photo shows on the front's own material only: a frame or a grip cup in another material never takes it.
- Alike neighbours are merged, so a plain front stays one box, a framed one is five, a band with a grip adds four.
- Every piece of one front carries that front's part id and is marked as a piece, so the coplanar check treats the
  front as one part and the duplicate check never takes two narrow pieces of one front for a part written twice.
- The instance limit rises from 400 to 1200: a framed front is five boxes, and a grid of 36 framed doors with three
  routed lines was 433 primitives and lost handles. The triangle budget is the bound that matters (a box is 12).

The model writes these in millimetres like everything else (`draft.ts`); a frame without width and a recess without
depth or area are dropped with a note. The system prompt names the three features and when to use them; the reviewer
now counts a missing frame, band, grip or wrong handle as an issue, and no longer counts what a mirror reflects.

## Not in this step

- Bevelled or profiled frame sections, curved grips, handles of other shapes.
- Seeing through glass to shelves inside: the model stays closed.
- A real environment for the product viewer. In the spike's renders reflective surfaces now reflect Blender's bundled
  interior environment instead of an empty studio, where a mirror came out as a dark two-tone slab; the renders are for
  the reviewer model and for a person's first look. What a vendor will see is the viewer and the editor, which have
  their own environment (OC-03).

## Checks

`pnpm --filter @keyif/scene-engine test` (blueprint: 56 tests, 24 new), worker `src/photo-model` tests, typecheck of
engine, worker and API, eslint on the changed files. Live: the wardrobe rebuilt twice with Opus (runs `owner-3a`,
`owner-3b`), results in `OC-01-results.md`. After a change here run `pnpm --filter @keyif/scene-engine build`: the
worker and the API read the package from `dist`.

## Code review (2026-11-13) and fixes

An independent review ran its own probes (20,000 random fronts against a point-sampling check, 20,000 hostile drafts,
a mutation run of the tests, renders with and without the room reflection). The cut itself was right: no overlap, no
hole, no throw. No blocker. Fixed after it:

- **Slivers (major):** a recess written beside a grid-sized front edge cut a 0.5 mm piece that the builder dropped
  with `PART_DROPPED` against the door; a frame could leave a 0.4 mm panel. Now edges are placed on existing lines as
  described above.
- **Instance limit (major):** see above.
- A handle height of 0 counted as an asked height when the fronts began below the floor, which moved the handles of
  stored blueprints; a recess on a framed panel did nothing unless deeper than the panel's 3 mm; two grooves under
  2 mm wide side by side were taken for one part written twice; the edge handle hovered over a panel behind a slim
  frame; a reflective frame raised `PHOTO_ON_REFLECTIVE` on a photo front; the recess limit was applied before empty
  recesses were dropped.
- Tests: 9 of 12 deliberate breaks had survived the first tests. 14 cases were added, and each of eight breaks tried
  afterwards fails one.
- The prompt now says that two fronts entries need their gap written, that `auto` handle sides pair up only inside
  one entry, and what a recess depth is measured from.
- The room reflection also lightens matte surfaces a little (measured about 5 %), so renders before and after it are
  not strictly comparable. Noted in `render.py`.

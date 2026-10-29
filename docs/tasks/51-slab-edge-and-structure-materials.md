# 51 — Floor slab edge and interior wall/column materials

Status: done
Branch: `feature/catalog-surfaces` (worktree `~/Desktop/Senior Project-worktrees/catalog-surfaces`)
Depends on: 49, 50
ClickUp:
- z8tj1hgktx: the outer (side) faces of the floor slab take the wall's material/colour.
- z8tj1hgku6: interior walls and columns can be painted or given a material, and the choice
  is made in the panel where they are created.

Both build on the material system from 46b (`MaterialRef` with optional `productId`,
`productSurfaceTextures.ts`, `surfaceTextures.ts`) and on PR #19's slabs (task 45) and
structures (task 40).

## A. Slab edge (z8tj1hgktx)

- The floor slab should read as a box with thickness, like the walls. Its side faces use
  the material of the wall above each edge (per-wall override, else `defaultWall`). That
  includes vendor surface products, with the same real-scale repeat.
- This applies to the parts that stick out past the room too (corners and transitions;
  the ticket's screenshot circles a corner). Corner pieces take the material of one of the
  two walls they join. Pick one rule, document it in a comment, and use it everywhere.
- Changing a wall's paint updates the slab edge live. Undo/redo works.
- The slab's top face keeps the floor material and its bottom keeps whatever it has today.
- Don't do the ceiling counterpart (separate ticket).
- Don't count slab edges in surface cost (`cost.ts` / `surfaces.ts` area). Say so in the
  report so it can be revisited.

## B. Interior wall and column material (z8tj1hgku6)

- Schema, additive only: interior walls and columns get an optional `material: MaterialRef`.
  Without it they render as today. Coordinate with the mobile schema rule: no renames or
  removals.
- In `StructuresTab.tsx`, where these are created and edited, add the same material picker
  the wall sheet uses (library plus catalog surface products for target WALL). Reuse that
  component. Don't fork it.
- Interior walls: one material for both faces is enough. A column uses one material for all
  its faces.
- Cost: interior walls and columns with a surface product add their painted area to the
  surface cost lines (both faces of an interior wall, the perimeter × height of a column,
  minus openings from 50-E). Extend the existing `surfaceLines` logic instead of adding a
  new path. Target: WALL.
- API save validation for these `productId`s, the same as for walls.

## Tests

- Unit: slab-edge material resolution per edge plus the corner rule, live update after a
  wall change, structure material set/clear plus undo, cost area for an interior wall
  (two faces, minus an opening) and for a column.
- Schema: old scenes without the new fields parse unchanged.
- e2e (`--workers=1`): paint a wall and check the slab edge. Add an interior wall, give it
  a seeded paint product, save, reload, check the cost line.

## Checks

`pnpm lint && pnpm typecheck && pnpm test`, `pnpm build`, API smoke on :3001 (save a scene
with an interior wall `material.productId` and show its cost line). Regenerate `api-client`
if DTOs change.

## Don't

- Commit or push. Touch other worktrees, DBs, or the main checkout.
- Do the ceiling slab, the auto skirting board on interior walls, or interior-wall dragging
  (separate tickets).

## Report

`docs/tasks/51-slab-edge-and-structure-materials.report.md`: what changed per part, the
corner rule, the cost decision, command outputs, and manual test steps. Then print
`REPORT READY: 51`.

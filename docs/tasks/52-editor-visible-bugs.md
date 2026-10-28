# 52 — Editor: dragging, sun through walls/ceiling, roof in dollhouse

Status: done
Branch: `feature/editor-fixes` (worktree `~/Desktop/Senior Project-worktrees/catalog-surfaces`, branched
from `feature/catalog-surfaces` = PR #23)
DB: `keyif_surfaces` (this worktree's `.env`). Use API port **3011** and Vite port **5183**.
Vite must proxy to 3011 (see `tmp/50-vite.config.mts`). Start your own servers and stop them at
the end.

Three separate fixes, each with its own tests. Report them separately.

## A. Items and ceiling items don't follow the cursor (ClickUp z8tj1hgkuw)

Reported on "Yeşiltepe Kat 1" (only on the deployed demo, not in local DBs; reproduce with an
L-shaped or long room of your own). While dragging, a floor item and a ceiling item don't keep
the grabbed point under the cursor: they lag, jump, or stick. Staying inside the room is correct;
the movement itself is what's wrong. Related: PR #19 task 42 (ceiling drag, `ceilingDrag.ts`),
task 35 (room clamp, `clampFootprintToPolygon`).

- Find the root cause in `PlacedItemMesh.tsx` `Draggable` (floor plane hit plus grab `offset`),
  `ceilingDrag.ts`, and the clamp/snap path in `editor.store.ts` (`moveItem`/drag).
  Likely suspects, to check:
  - The grab offset is applied before or after the clamp.
  - The clamp pushes toward the centroid on concave rooms (`clampFootprintToPolygon`'s
    fallback), so the item jumps away from the cursor.
  - The ceiling item is projected through the floor plane, not the ceiling plane.
- Expected behaviour:
  - The grabbed point stays under the cursor while the item is inside the room.
  - At the boundary the item slides along it, with no jump back or stall, including concave
    (L-shaped) rooms.
  - A ceiling item follows the cursor on the ceiling plane.
- Unit tests for the drag math. Add a Playwright check: drag a floor item and a ceiling item
  across an L-shaped room and assert the item's screen position tracks the cursor within a few
  px until the boundary.

## B. Sun/moon light goes through walls and ceiling (z8tj1hgkur)

Root-cause analysis on the old ticket z8tj1hbru9:
- The `ShadowCaster` stand-ins in `RoomShell.tsx` include upward-facing single-sided planes
  (`floorGeo` lifted to ceiling height, `ceilingTopGeo`).
- Without `shadowSide`, three.js renders the BackSide of a FrontSide material into the shadow
  map. The sun looks down at their front faces, so they never write to the shadow map and the
  ceiling casts no shadow.

- Make every shell shadow caster block the sun from any side:
  - `shadowSide = DoubleSide`, or a downward-facing copy.
  - Tune the bias so no acne or peter-panning appears.
  - Check the dropped-ceiling and ceiling-frame pieces, the roof bands and corners, and the
    wall casters.
- Light must enter only through window glass and open openings. A wall or ceiling drawn
  transparent for the camera still blocks light.
- Only the exterior sun/moon is in scope. Light fixtures are out of scope.
- Acceptance:
  - In a room with no windows and the sun overhead, the floor stays dark.
  - With a window, the sun patch falls only through the window.
  - `e2e/render.spec.ts` stays green. Update PR #19's manual test step 17 (sun shadow) in
    the report to the new behaviour.

## C. Roof visible in the dollhouse (z8tj1hgkua)

In the dollhouse camera mode the roof shows pale and half transparent. It must not show at all
in dollhouse. Related: PR #19 task 44 (`roofBands`, corner `roof`, `roofSectionBase`, ceiling top).
Hide every roof piece in dollhouse mode, including its shadow-only caster only if hiding it doesn't
change lighting (check B). Other camera modes unchanged.

## Checks

- `pnpm lint && pnpm typecheck && pnpm test`, `pnpm build`.
- Playwright `--workers=1`: the new specs, plus `editor.spec.ts`, `render.spec.ts`, and
  `walkthrough.spec.ts` if lighting touches it.
- Known baseline failures on this machine: `editor.spec:62` (camera), `wall-selection:59`
  (mobile) and `:160` (desktop) timeouts.

## Don't

- Commit or push.
- Touch the main checkout, the sharing worktree, or other DBs.
- Kill processes you didn't start.

## Report

`docs/tasks/52-editor-visible-bugs.report.md`: root cause and fix per part, command outputs
(trimmed), manual test steps. Then print `REPORT READY: 52`.

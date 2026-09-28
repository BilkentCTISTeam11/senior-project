# 32 — Baseboard corners: mitred joins like the walls (no gap, no overlap)

Status: done (local commit on feature/editor-test, not pushed). Source: manual test step 2 (Süpürgelik) of PR #6. The user's screenshot shows an inner corner of the
L-shaped template ("Geniş Yatak Odası", `templateKey: 'bedroom-large'`, the notch corner that points into the room):
the two walls' baseboard strips stop at the wall ends and leave an open gap where the wall corner shows through. The
user wants the baseboard joined the same way the walls are.

## Today (verified)

- `packages/scene-engine/src/extrude.ts` `baseboardStrips(room, height, thickness)` (~line 707) builds, per wall, one
  or more straight boxes with `baseboardSegment(wall, from, to, height, thickness)` (~line 739): the front face and
  top face span exactly `[from, to]` along the wall's own direction, offset `0 … thickness` along the wall's inward
  normal. A strip that runs to a wall end stops exactly at the polygon vertex — no mitre.
- Consequence at a **reflex** vertex (interior angle > 180°, the L's notch corner — a corner that protrudes into the
  room): the two strips' front faces end short of each other, leaving a `thickness × thickness` notch open (the
  screenshot). At a **convex** vertex (ordinary room corner, interior angle < 180°): the two boxes overlap in a
  `thickness × thickness` square (hidden today, but the top faces coincide → potential z-fighting, and it is the same
  defect).
- The walls themselves solve exactly this with mitred joins: `offsetPolygon` (`packages/scene-engine/src/offset.ts`,
  "each output vertex … is the mitre intersection of its adjacent edges", mitre capped at 2× distance) and the
  convex/concave corner handling in `extrudeRoom` (read the corner comments and `extrude.test.ts`).
- Openings: a strip is cut wherever an opening reaches the floor (doors, `sillHeight ≈ 0`) and runs on under windows.
  Task 31 made thickness user-adjustable (0.008–0.03 m), so the joins must hold across that range.

## What to build

1. **Mitred joins at every polygon vertex where both adjacent walls have a strip reaching that vertex.** Compute the
   baseboard's front outline with the same mitre logic as the walls — e.g. the room polygon offset *into the room* by
   `thickness` (mind `offsetPolygon`'s sign convention: it offsets a CCW polygon **outwards**) — and let each wall's
   front face (and top face) run between the mitre points at its two ends instead of stopping at the wall ends. Result:
   at reflex vertices the fronts extend and meet (gap closed); at convex vertices they are shortened and meet (overlap
   removed). The back edge stays on the wall's inner face. Top faces become trapezoids that meet along the mitre line.
2. **Square end caps where a strip does not continue into a neighbour:** at a door cut, and at a vertex where the
   neighbouring wall's strip is cut away (a door right in the corner). Add a small vertical end face there so the
   strip's end is closed rather than showing its hollow inside (check whether ends are open today and close them).
3. Keep UVs continuous along a wall (metres), normals/winding correct and consistent with the existing tests, and keep
   the shadow casters (`RoomShell` passes the same `baseboardStrips` output to them) working.
4. Nothing else changes: height/thickness/colour behaviour, cuts at doors, running under windows.

## Tests

- `extrude.test.ts` (unit): for the 6-vertex bedroom-large polygon (or an equivalent L polygon) with thickness 0.015
  and 0.03: at the reflex vertex the two front faces share the mitre point (no gap); at a convex vertex they share it
  too (no overlap — neither front face extends past the mitre line); a door flush against a corner produces an end cap
  instead of a mitre; normals/winding checks as for walls; existing baseboard tests stay green or are updated only
  where the geometry intentionally changed (say which).
- Visual e2e check is not required; I will verify in the browser. Existing e2e must stay green.
- `pnpm lint && pnpm typecheck && pnpm test`; rebuild `@keyif/scene-engine` after engine changes;
  `E2E_BASE_URL=http://localhost:5174 pnpm --filter @keyif/web test:e2e baseboard.spec.ts --project=desktop --project=mobile`.

## Environment

As in tasks 29–31: `/Users/ulasctmac/projects/keyif-editor`, web :5174 → API :3001 (do not kill/start API processes —
tell me if you need a restart), leave the local `apps/web/vite.config.ts` port change alone, always
`E2E_BASE_URL=http://localhost:5174`, don't edit designs you did not create.

## Verify

Do **not** commit. Report how you derived the mitre points, what happens at a door in a corner, and which existing
tests changed.

## Follow-up (user feedback after 08a29da): close the mitred ends too

When the camera fades a wall out (the wall and its baseboard strip are rendered in the same fade group,
`RoomShell.tsx` ~817-826), the neighbouring, still-visible strip ends in an **open** mitre: `baseboardSegment`
(`extrude.ts` ~839-840) only adds `endCap` at non-mitred ends (`if (!mitreStart)` / `if (!mitreEnd)`), so the strip's
hollow inside shows along the mitre line (user screenshot, 2026-09-28 21:39). Add a cap at every mitred end as well: a
vertical quad in the mitre plane, from the wall-side point (the polygon vertex on the wall's inner face) to the mitre
front point, from the floor to the strip height, facing out of its own strip (toward the neighbour). When both strips
are visible the two coplanar caps sit back-to-back inside the joined solid and are occluded; when the neighbour is
faded the cap closes the visible strip. Update the unit tests (each strip is closed at both ends, cap normals point
away from the strip, no NaN at any vertex of the bedroom-large L polygon for thickness 0.008/0.015/0.03).

## Follow-up 2 (user feedback after af21244): no diagonal cut — join like the room walls

The user does not want the diagonal (mitre) cut: when one wall fades, the remaining strip must end the way the walls
end, not in a slanted face (screenshot 2026-09-28 21:46). Replace the mitre joins with the same scheme the walls use at
their corners (`extrudeRoom` convex-corner blocks + `RoomShell`'s corner groups, which fade with
`min(alpha of prev wall, alpha of next wall)`):

- **Every strip ends square** (perpendicular to its wall), with a closed end cap, at both ends — no mitred faces
  anywhere.
  - At a **convex** room corner (interior angle < 180°): each strip stops `thickness` short of the vertex (at the
    other strip's front plane), so the strips no longer overlap.
  - At a **reflex** corner (interior angle > 180°, the L's notch): each strip stops exactly at the vertex (flush with
    the wall's end).
- **One separate corner post per joined vertex**: a `thickness × thickness × height` box filling the square between the
  two strips' ends (convex: the square in the corner against both walls; reflex: the square just outside the vertex,
  in front of both wall ends), with its visible faces closed. Expose these from the engine separately from the
  per-wall strips (e.g. `baseboardStrips` returns `{ strips, corners: { vertexIndex, prevWall, nextWall, mesh }[] }` or
  a sibling function) so the web layer can fade them independently.
- **Web:** render each corner post in a group that fades with `min(alpha of its two walls)` — reuse the existing
  corner-group fade logic in `RoomShell` rather than inventing a new one — and include the posts in the shadow casters
  like the strips. Result: with both walls visible the baseboard looks continuous; when one wall fades, its strip and
  the corner post disappear and the remaining strip ends in a clean square end, exactly like the wall above it.
- Door cuts keep their square end caps; a door in a corner means no post at that vertex.
- Tests: unit — no strip face is non-perpendicular to its wall (no mitre faces), strips don't overlap each other or the
  posts, posts exist exactly at joined vertices of the bedroom-large L polygon (convex and reflex), dimensions
  `thickness × thickness × height`, closed ends, finite coordinates for 0.008/0.015/0.03. Existing tests updated only
  where this intentionally changes the geometry. Baseboard e2e stays green.

### Correction to Follow-up 2 (user screenshot 21:56 — the strip is now too short)

At a **convex** room corner the strips must NOT stop `thickness` short: the walls reach their inner corner there, so a
visible strip must too. Convex corner: **each strip runs the full length to the vertex** (square end cap on the other
wall's plane, hidden while that wall is visible), the two strips simply overlap in the `thickness × thickness` corner
square (same colour, the exposed faces of that square are exactly the two strips' extended fronts), and there is **no
corner post** at convex corners. Reflex corner (the L's notch): unchanged from Follow-up 2 — strips stop flush at the
vertex, and a separate post in front of the vertex fades with `min(alpha of its two walls)`. Result in both cases: when
one wall fades, the remaining strip ends exactly where its wall ends.

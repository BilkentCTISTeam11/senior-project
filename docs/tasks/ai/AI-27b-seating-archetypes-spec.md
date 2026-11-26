# AI-27b: living-room seating archetypes (deterministic group layout)

Branch `feat/ai-chat`. Rulebook: `AI-27-interior-design-rulebook.md` §1, §2.1-2.5, §3.1 (living room archetypes and numbers).

## Problem
The owner arranged the reported 4.8x5.6 m living room by hand in 10 s (target, top view, TV on the door wall side):
TV unit centred on the top wall; rug + coffee table centred in the room in front of the TV; main sofa on the left
facing right (side of the group), wing armchair on the right facing left (opposite the sofa, in front of the window),
loveseat at the bottom facing the TV. A U around the coffee table, open towards the TV, everything axis-aligned,
group centred on the TV axis. The AI rearrange (relations from the model + general solver, even after 993e3222)
still does not produce such a layout. Free-form solving of a seating group from model relations is the wrong tool:
a designer picks an archetype and dimensions it.

## Change
In `packages/scene-engine/src/layout/` (verify current names: groups.ts, effective.ts, scoring.ts, code-placed logic
in apps/api/src/ai/propose/code-placed.ts, pipeline arrangeAndSolve):
1. **Archetype generator** (pure): input = room polygon + openings (door swing, windows), focal item (TV unit /
   TV / fireplace if present, else the longest free wall or window), seats (sofas, loveseats, armchairs with dims),
   coffee table, rug, side tables. Output = candidate group layouts, each a rigid set of poses:
   - `U` (sofa facing focal + two side seats facing each other), `U-open` like the owner's (two seats facing each
     other on the sides + one seat facing the focal from the far side), `L` (sofa facing focal + one side seat),
     `facing` (two sofas facing each other, perpendicular to focal), `single` (one sofa facing focal).
   - Numbers from the rulebook: coffee table 40-45 cm from seat fronts; seat-to-focal distance from screen size
     (fallback 2.0-3.0 m); side seats aligned with the coffee table ends; rug centred under the coffee table and at
     least under the front legs of all seats (sizes from catalogue; never larger than the group footprint + 30 cm);
     side tables at sofa arms; everything at 0/90/180/270°.
   - Group axis = perpendicular to the focal wall through the focal item's centre; slide along the axis to keep
     >= 90 cm main path (60 cm min) from the door to the room interior and other openings; keep door swings clear.
2. **Selection**: enumerate archetypes applicable to the seat count, mirror variants, focal candidates; reject
   those that collide or break hard rules (door swing, path < 60 cm, outside room); score the rest with a small
   function (focal facing, symmetry about the focal axis, distances in range, path width, window not blocked by
   tall backs) — reuse/extend into AI-27a's score later; pick the best. Deterministic.
3. **Wiring**: when a proposal (PLACE_ONLY rearrange and FULL_ROOM living rooms) contains a seating group with a
   focal, place the whole group with the generator first (its items become fixed), then run the existing solver
   for the remaining items. If no archetype is valid, fall back to today's path. The model may hint an archetype
   (`archetype` field in its group output, optional) but the code decides.
4. **Golden test**: the room fixture `__fixtures__/ai-rearrange-living.json` (from 993e3222) with the furniture of
   the owner's layout (TV unit, sofa, loveseat, wing armchair, coffee table, rug): assert a U/U-open result: TV
   on a wall, every seat faces the coffee table or the TV, coffee table and rug centred on the focal axis within 10
   cm, coffee-table gaps 35-50 cm, all rotations multiples of 90°, door path >= 60 cm. Plus small cases: 1 sofa
   (single), sofa+armchair (L), 2 sofas (facing or L), narrow 2.8x6 room.

## Checks (quota rule)
Run ONLY the new/affected test files (`pnpm exec vitest run <files>` in scene-engine and apps/api/src/ai/propose)
and typecheck of the touched packages. Do NOT run full suites, lint of the whole repo, or e2e; the orchestrator
does that. No live model calls, no DB writes, no server restarts, do not commit.

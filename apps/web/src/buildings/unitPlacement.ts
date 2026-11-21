import { homeViewAngle, type HomePlanInput } from '@keyif/scene-engine';

/**
 * The start rotation of a newly placed unit (P3-8a §7, Rev 3 R3.2 decision 15): `bRotationY = -homeViewAngle(home)`, so the home's
 * dominant walls come out square to the building grid. `homeViewAngle` is the SCREEN turn (`rotatePlanPoint`: a positive angle turns
 * the drawing clockwise); the building transform uses `rotateY`, which turns the other way, hence the sign. In (-pi, pi]; exactly 0
 * (never -0) when no wall direction dominates, no room is placed or the home is not known (the caller's home may still be loading).
 * The home is the `GET /homes/:id` detail the unit form already holds: its levels, spaces and rooms are `HomePlanInput`.
 */
export function defaultUnitRotation(home: HomePlanInput | undefined): number {
  if (!home) return 0;
  let a = -homeViewAngle(home);
  if (!Number.isFinite(a)) return 0;
  while (a <= -Math.PI) a += 2 * Math.PI;
  while (a > Math.PI) a -= 2 * Math.PI;
  return a === 0 ? 0 : a;
}

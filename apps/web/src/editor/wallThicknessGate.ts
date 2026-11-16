import { isDefaultThickness, wallThicknessesOf, type WallThicknessRoom } from '@keyif/scene-engine';

/**
 * LV-8k: per-wall thickness in the room editor. Default OFF in production: it exists only in a build with `VITE_WALL_THICKNESS=1` (the shell then
 * draws each wall's stored thickness and the wall panel shows the "Duvar kalınlığı" field). The parents check this env read only (no hook), so with the
 * flag off nothing is passed to the extrusion and nothing is mounted: today's editor, byte for byte; a stored thickness is never edited, it is only
 * kept (the server keeps it by wall id on every save).
 */
export function wallThicknessEnabled(flag?: string): boolean {
  return (flag ?? (import.meta.env.VITE_WALL_THICKNESS as string | undefined)) === '1';
}

/** The array `extrudeRoom` takes (`ExtrudeOptions.wallThicknesses`), or `undefined` when no wall stores a thickness (the uniform shell). */
export function shellWallThicknesses(room: WallThicknessRoom): number[] | undefined {
  const thicknesses = wallThicknessesOf(room);
  return thicknesses.every(isDefaultThickness) ? undefined : thicknesses;
}

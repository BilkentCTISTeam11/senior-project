import { designZonesEditEnabled } from '../designZones/designZonesGate';

/**
 * LV-8f-2/3: the web wall editor ("Duvar": wall zones, linings, niches, new walls, joinery). Default OFF in production: it exists only in a build with
 * `VITE_DESIGN_WALLS_EDIT=1` AND the 8e machinery (`VITE_DESIGN_ZONES_EDIT=1`: the zone store, snap toggle and finish chooser host it), and for a design
 * whose API reports `features.designWalls` (`DESIGN_WALLS_ENABLED`). The parents check this env read only (no hook), so with the flag off nothing is
 * mounted and nothing subscribes: today's editor, byte for byte. The 3D RENDER of a stored layer does not depend on it.
 */
export function designWallsEditEnabled(flag?: string, zonesFlag?: string): boolean {
  return (flag ?? (import.meta.env.VITE_DESIGN_WALLS_EDIT as string | undefined)) === '1' && designZonesEditEnabled(zonesFlag);
}

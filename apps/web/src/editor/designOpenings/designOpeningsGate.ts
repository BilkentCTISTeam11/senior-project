import { designZonesEditEnabled } from '../designZones/designZonesGate';

/** Whether this build declares `design-openings-v1`: only a dev/e2e build with `VITE_DECLARE_DESIGN_OPENINGS=1` (the one rule `editor.api` also uses). */
export const designOpeningsDeclared = (flag?: string): boolean => (flag ?? (import.meta.env.VITE_DECLARE_DESIGN_OPENINGS as string | undefined)) === '1';

/**
 * LV-8g-2: the web skylight editor ("Işıklık": add, move, resize, rotate, well depth and splay of a `CEILING_OPENING`). Default OFF: it exists only in a build
 * with `VITE_DESIGN_OPENINGS_EDIT=1` AND the 8e machinery (`VITE_DESIGN_ZONES_EDIT=1`: the zone store's snap toggle and the layer commit path host it)
 * AND a build that declares `design-openings-v1` (a build that edits ceiling openings must be allowed to save them; the web does NOT declare the key
 * unless a dev build sets `VITE_DECLARE_DESIGN_OPENINGS=1`), and for a design whose API reports `features.designOpenings`. The parents check this env
 * read only (no hook), so with the gate off nothing is mounted and nothing subscribes: today's editor, byte for byte. The 3D RENDER of a stored
 * opening does not depend on it.
 */
export function designOpeningsEditEnabled(flag?: string, zonesFlag?: string, declared: boolean = designOpeningsDeclared()): boolean {
  return (flag ?? (import.meta.env.VITE_DESIGN_OPENINGS_EDIT as string | undefined)) === '1' && designZonesEditEnabled(zonesFlag) && declared;
}

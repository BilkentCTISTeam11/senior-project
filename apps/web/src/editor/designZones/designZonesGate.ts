/**
 * LV-8e-3: the web zone editor ("Bölgeler"). Default OFF in production: it exists only in a build with `VITE_DESIGN_ZONES_EDIT=1` AND for a
 * design whose API reports `features.designZones` (the existing `design-zones-v1` machinery, `DESIGN_ZONES_ENABLED`). The parent checks this
 * env read only (no hook), so with the flag off nothing is mounted and nothing subscribes: today's editor, byte for byte.
 *
 * DEVIATION from spec §6 ("gated by `VITE_AREA_EDIT`"): the owner's task makes `VITE_DESIGN_ZONES_EDIT` the one flag, because the zone tools
 * here do not use the 8b list draft. The 3D handles additionally need the 8b 3D flag (`areaEdit3dEnabled`).
 */
export function designZonesEditEnabled(flag?: string): boolean {
  return (flag ?? (import.meta.env.VITE_DESIGN_ZONES_EDIT as string | undefined)) === '1';
}

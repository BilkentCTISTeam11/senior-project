import {
  ceilingOpeningWell,
  SKY_FILL_COLOR,
  WINDOW_FILL_GAIN,
  WINDOW_FILL_MIN_FACING,
  type ResolvedDesign,
  type ResolvedExterior,
  type WindowFillLight,
} from '@keyif/scene-engine';
import type { RoomDocument } from '@keyif/scene-schema';
import { SKYLIGHT_SLAB_THICKNESS } from './skylightGeometry';

/** How far under the glass the fill sits (m): inside the well, so it does not light the glass or the slab above it. */
export const SKYLIGHT_FILL_INSET = 0.02;

/**
 * LV-8g-2 (spec §4.4.3): the sky fill of each skylight as the SAME shape `windowFillLights` returns, so the slot buckets (`windowFillSlots`, desktop 4,
 * touch 2) and a later render path (LV-8i) can treat both alike. An area light just below the glass facing down, `intensity = gain x exterior sun
 * intensity x max(sin(elevation), floor)`, where the floor is the window facing floor (a sun at the horizon still lights through a roof window). A
 * stand-in like the window fills: no shadow, no bounce, no sky irradiance. Empty without a skylight or with the exterior light off, so a room without an
 * opening costs nothing and keeps its lighting goldens. Largest areas first, cut to `options.max`.
 * S1-03a: the live view no longer mounts these fills (the display rig lights every room); kept as data for the bake (S7).
 */
export function skylightFillLights(
  room: Pick<RoomDocument, 'ceilingHeight'>,
  design: Pick<ResolvedDesign, 'ceilingOpenings'>,
  exterior: Pick<ResolvedExterior, 'sunIntensity' | 'elevation'>,
  options: { max: number; gain?: number },
): WindowFillLight[] {
  if (design.ceilingOpenings.length === 0 || !(exterior.sunIntensity > 0) || options.max <= 0) return [];
  const gain = options.gain ?? WINDOW_FILL_GAIN;
  const facing = Math.max(Math.sin((exterior.elevation * Math.PI) / 180), WINDOW_FILL_MIN_FACING);
  const fills = design.ceilingOpenings.map((o): WindowFillLight => {
    const well = ceilingOpeningWell(room, o, SKYLIGHT_SLAB_THICKNESS);
    return {
      openingId: o.id,
      position: [o.x, well.glassY - SKYLIGHT_FILL_INSET, o.z],
      direction: [0, -1, 0],
      // The footprint's width axis is (cos r, -sin r); a light's local x turned by rotation y r is the same axis.
      rotationY: o.rotationY,
      width: o.width,
      height: o.depth,
      intensity: gain * exterior.sunIntensity * facing,
      color: SKY_FILL_COLOR,
      facing,
    };
  });
  fills.sort((a, b) => b.width * b.height * b.facing - a.width * a.height * a.facing || a.openingId.localeCompare(b.openingId));
  return fills.slice(0, options.max);
}

/**
 * Window and sky fills share ONE budget: the largest `width x height x facing` win, up to `max` (touch 2: a room with one window and one skylight shows
 * both, with three or more sources the largest win). Without a skylight fill the window list comes back untouched (same array), so a room without an
 * opening lights exactly as before.
 */
export function mergeFillLights(windows: WindowFillLight[], sky: WindowFillLight[], max: number): WindowFillLight[] {
  if (sky.length === 0) return windows;
  return [...windows, ...sky]
    .sort((a, b) => b.width * b.height * b.facing - a.width * a.height * a.facing || a.openingId.localeCompare(b.openingId))
    .slice(0, Math.max(0, max));
}

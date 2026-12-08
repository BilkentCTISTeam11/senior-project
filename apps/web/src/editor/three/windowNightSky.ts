import { type RoomOpening } from '@keyif/scene-schema';
import { skyGradient } from './skylight/skylightSky';

/**
 * S1-03c (spec L4, shot H2 "pencere dışı lacivert, hiç siyah piksel kalmasın"): at night every glazed opening of the room's own walls
 * shows a deep-blue night sky behind its glass, instead of the light grey scene background. A card the opening's size, standing just
 * inside the wall's outer face (so the wall's own reveals frame it and nothing of it shows past the hole), facing the room. Not mounted
 * by day: the day window looks exactly as before. Pure helpers here; the mesh is `WindowNightSky.tsx`.
 */

/**
 * The card's vertical gradient: the skylight's night `mid` tone (`skyGradient(true, …).mid`, #0d1a38, luma ≈ 25) at the top, a lighter
 * navy toward the horizon at the bottom. The skylight's zenith (#050b1c, luma ≈ 11) is deliberately not used: no pixel near black.
 */
export const WINDOW_NIGHT_SKY_HORIZON = '#22427a';
export function windowNightSkyColors(): { top: string; horizon: string } {
  return { top: skyGradient(true, '').mid, horizon: WINDOW_NIGHT_SKY_HORIZON };
}

/** How far (m) inside the wall's outer face the card stands: in the hole, behind any glass or frame centred in the wall. */
export const WINDOW_NIGHT_SKY_INSET = 0.005;

/**
 * Whether an opening of the room's walls looks out on the night sky (the same glazing rule as the render's daylight,
 * `admitsDaylight` in scene-engine, without its open-door case: a solid door is not glazed, open or shut):
 * - a window (procedural, fitted or designed, `dz:`): always;
 * - a fitted door: when its loaded model reported glass (`useOpeningGlass` bounds); while it loads, or without glass, no card;
 * - any other door (procedural, the draft, a designed balcony door): when its finish style is `GLAZED`.
 */
export function opensOnNightSky(input: {
  type: RoomOpening['type'];
  /** The resolved finish style (`resolveOpeningFinish`). */
  style: string;
  /** A fitted door/window product with a model is drawn for the opening (not the draft). */
  fitted: boolean;
  /** The fitted model's glass report: bounds present (true), no glass (false) or no report yet (undefined). */
  glass: boolean | undefined;
}): boolean {
  if (input.type === 'WINDOW') return true;
  if (input.type !== 'DOOR') return false;
  if (input.fitted) return input.glass === true;
  return input.style === 'GLAZED';
}

/**
 * The card in the opening's local frame (x along the wall, y up, both from the opening's centre; z into the room from the wall's room
 * side): exactly the opening's size, `WINDOW_NIGHT_SKY_INSET` inside the outer face.
 */
export function windowNightSkyCard(
  opening: Pick<RoomOpening, 'width' | 'height'>,
  wallThickness: number,
): { width: number; height: number; z: number } {
  return { width: opening.width, height: opening.height, z: -wallThickness + WINDOW_NIGHT_SKY_INSET };
}

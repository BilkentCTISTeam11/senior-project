import { degToRad, radToDeg } from './footprint';
import { parseNumber } from './parseNumber';

/**
 * The building's north angle (P3-8a §7, Rev 3 R3.2 decision 16).
 *
 * Convention: the API stores RADIANS, measured COUNTER-CLOCKWISE in plan view from the building frame's -z axis (the plan's "up")
 * to north. 0 = north points to the top of the plan, 90 degrees = north points to the left (-x), 180 = down, 270 = right.
 * The screens show and take DEGREES in [0, 359.9] (one decimal). The plan is drawn with x to the right and z downwards, so the
 * arrow's screen direction is (-sin a, -cos a) and an SVG `rotate()` (clockwise on screen) is `rotate(-degrees)`.
 */
export const NORTH_MAX_DEGREES = 359.9;

const wrapDegrees = (deg: number): number => ((deg % 360) + 360) % 360;

/** The stored radians as the text of the degrees field: [0, 360), one decimal, '' for none. Values set elsewhere (negative, beyond one turn) wrap. */
export function northToDegrees(radians: number | null): string {
  if (radians === null || !Number.isFinite(radians)) return '';
  const rounded = Math.round(wrapDegrees(radToDeg(radians)) * 10) / 10;
  return String(rounded >= 360 ? 0 : rounded);
}

export type NorthInput = { kind: 'empty' } | { kind: 'invalid' } | { kind: 'ok'; degrees: number; radians: number };

/** The typed field: empty clears the angle, anything else must be a plain number in [0, 359.9]. */
export function parseNorthDegrees(text: string): NorthInput {
  if (text.trim() === '') return { kind: 'empty' };
  const degrees = parseNumber(text);
  if (degrees === null || degrees < 0 || degrees > NORTH_MAX_DEGREES) return { kind: 'invalid' };
  return { kind: 'ok', degrees, radians: degToRad(degrees) };
}

/** Unit vector of north on the plan (x right, z down). */
export function northArrowDirection(radians: number): [number, number] {
  return [-Math.sin(radians), -Math.cos(radians)];
}

/** The SVG `transform` that turns an arrow drawn pointing up (-z) to north: counter-clockwise on screen is minus. */
export function northArrowTransform(radians: number): string {
  const turn = Math.round(wrapDegrees(radToDeg(radians)) * 1000) / 1000;
  return `rotate(${turn === 0 ? 0 : -turn})`;
}

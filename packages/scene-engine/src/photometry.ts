/**
 * LV-8i-0: photometric conversions of the render inventory. Units calibrated by the 8i-1a spike: the path tracer reads point/spot
 * `intensity` as CANDELA and rect lights as NITS; spot candela is the uniform-cone value, never three's `power` setter (cd = lm / pi).
 * Measured: POINT, SPOT, AREA_RECT. LINE, STRIP and AREA_DISC use the same L = lm / (pi A) and are NOT measured.
 */
import type { RenderLight } from './renderLights';

export type RenderRgb = [number, number, number];
export type RenderVec3 = [number, number, number];

/** LV-8i: default lamp colour temperature (product chips offer 2700 / 3000 / 4000 / 6500). */
export const DEFAULT_LAMP_CCT_K = 3000;

/** LV-8i: lumens to candela for a point: lm / 4 pi. */
export function pointCandela(lumens: number): number {
  return Math.max(0, lumens) / (4 * Math.PI);
}

/** LV-8i: beam full angles are clamped to this range before the cone maths. */
export const MIN_BEAM_DEG = 1;
export const MAX_BEAM_DEG = 180;

/** LV-8i: solid angle (sr) of a cone of full angle `beamDeg`: 2 pi (1 - cos half). */
export function coneSolidAngle(beamDeg: number): number {
  const full = Math.min(MAX_BEAM_DEG, Math.max(MIN_BEAM_DEG, Number.isFinite(beamDeg) ? beamDeg : MAX_BEAM_DEG));
  return 2 * Math.PI * (1 - Math.cos((full / 2) * (Math.PI / 180)));
}

/** LV-8i: lumens to candela for a spot as a UNIFORM cone: lm / (2 pi (1 - cos half)). */
export function spotCandela(lumens: number, beamDeg: number): number {
  return Math.max(0, lumens) / coneSolidAngle(beamDeg);
}

/**
 * LV-10: the smoothstep operates on cos(theta). Its integral over the transition is exactly half
 * the transition width. A soft cone therefore needs more peak candela than a hard cone of equal flux.
 */
export function softSpotCandela(lumens: number, beamDeg: number, penumbra: number): number {
  const full = Math.min(MAX_BEAM_DEG, Math.max(MIN_BEAM_DEG, Number.isFinite(beamDeg) ? beamDeg : MAX_BEAM_DEG));
  const half = full * Math.PI / 360;
  const soft = Number.isFinite(penumbra) ? Math.min(1, Math.max(0, penumbra)) : 0;
  return Math.max(0, lumens) / (Math.PI * (2 - Math.cos(half) - Math.cos(half * (1 - soft))));
}

/** LV-8i: smaller areas count as this big (a zero-size emitter would give infinite luminance). */
export const MIN_EMITTER_AREA_M2 = 1e-4;

/** LV-8i: luminance (nits) of a one-sided Lambertian emitter: L = lm / (pi A). */
export function areaLuminanceNits(lumens: number, areaM2: number): number {
  const area = Number.isFinite(areaM2) ? Math.max(MIN_EMITTER_AREA_M2, areaM2) : MIN_EMITTER_AREA_M2;
  return Math.max(0, lumens) / (Math.PI * area);
}

export const rectArea = (width: number, height: number): number => Math.max(0, width) * Math.max(0, height);
export const discArea = (diameter: number): number => (Math.PI / 4) * Math.max(0, diameter) ** 2;

/** LV-8i: CCT clamp; wider than the live `kelvinToHex` (2000..6500) because the same fit holds there. */
export const KELVIN_MIN = 1000;
export const KELVIN_MAX = 12000;

const srgbToLinear = (value: number): number => {
  const v = Math.min(1, Math.max(0, value / 255));
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};

/** LV-8i: relative luminance of linear sRGB. */
export const linearLuminance = (rgb: readonly number[]): number => 0.2126 * rgb[0]! + 0.7152 * rgb[1]! + 0.0722 * rgb[2]!;

/**
 * LV-8i: black-body colour (the fit `kelvinToHex` uses) as LINEAR sRGB normalised to Y = 1, so lumens carry the brightness. Equals
 * `kelvinToHex` within 2000..6500 K up to 8-bit rounding; non-finite input gives `DEFAULT_LAMP_CCT_K`.
 */
export function kelvinToLinearRgb(kelvin: number): RenderRgb {
  const k = Number.isFinite(kelvin) ? Math.min(KELVIN_MAX, Math.max(KELVIN_MIN, kelvin)) : DEFAULT_LAMP_CCT_K;
  const t = k / 100;
  let red: number;
  let green: number;
  let blue: number;
  if (t <= 66) {
    red = 255;
    green = 99.4708025861 * Math.log(t) - 161.1195681661;
    blue = t <= 19 ? 0 : 138.5177312231 * Math.log(t - 10) - 305.0447927307;
  } else {
    red = 329.698727446 * (t - 60) ** -0.1332047592;
    green = 288.1221695283 * (t - 60) ** -0.0755148492;
    blue = 255;
  }
  const linear: RenderRgb = [srgbToLinear(red), srgbToLinear(green), srgbToLinear(blue)];
  const y = linearLuminance(linear);
  return [linear[0] / y, linear[1] / y, linear[2] / y];
}

/** LV-8i: a tracer's view of a light: candela (POINT/SPOT) or nits (area kinds), plus a linear colour. */
export type RenderEmission =
  | { kind: 'POINT' | 'SPOT'; candela: number; colour: RenderRgb }
  | { kind: 'AREA_RECT' | 'AREA_DISC' | 'LINE' | 'STRIP'; nits: number; colour: RenderRgb };

/** LV-8i: emitting area (m2): disc of diameter `width`, else width x height. */
export function emitterArea(light: Pick<RenderLight, 'kind' | 'size'>): number {
  return light.kind === 'AREA_DISC' ? discArea(light.size.width) : rectArea(light.size.width, light.size.height);
}

/** LV-8i-0: a render light in the tracer's units (candela for POINT/SPOT, nits `lm / (pi A)` for area kinds) and its colour. */
export function renderEmission(light: Pick<RenderLight, 'kind' | 'lumens' | 'cctK' | 'beamDeg' | 'size'>): RenderEmission {
  const colour = kelvinToLinearRgb(light.cctK);
  if (light.kind === 'POINT') return { kind: 'POINT', candela: pointCandela(light.lumens), colour };
  if (light.kind === 'SPOT') return { kind: 'SPOT', candela: spotCandela(light.lumens, light.beamDeg ?? MAX_BEAM_DEG), colour };
  return { kind: light.kind, nits: areaLuminanceNits(light.lumens, emitterArea(light)), colour };
}

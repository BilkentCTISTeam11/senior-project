import { type LightOptic } from '@keyif/scene-schema';
import { LEGACY_BEAM_DEG, lightSpecOf } from './lightSpecs';

/**
 * CV2-20 (spec 6.1, 6.2): the pure map from a spot's `(beam, optic)` to its cone. Used by `resolveFixtureLights` only for a spot that
 * carries an explicit `beam` or `optic`; a spot with neither keeps the legacy cone, penumbra and intensity byte for byte.
 */
export type LightCookie = 'none' | 'oval' | 'wash';

export interface SpotOpticsInput {
  /** The FULL beam angle in degrees. */
  beamDeg: number;
  optic: LightOptic;
  /** WASH only (20a2 computes it from the wall geometry): the half-angle of the wash cone in degrees, clamped to 30..60. */
  wash?: { halfAngleDeg: number };
}

export interface SpotOptics {
  /** The cone's half-angle in radians. */
  angle: number;
  /** The cone's soft edge (three.js `SpotLight.penumbra`). */
  penumbra: number;
  /** The intensity factor: the optic's transmission times the flux-aware boost of the cone actually drawn. */
  gain: number;
  cookie: LightCookie;
}

/** The half-angle never goes past 75 degrees: it keeps the shadow-camera fov under 180 degrees (spec 6.1). */
export const SPOT_MAX_HALF_ANGLE_DEG = 75;
export const SPOT_MIN_HALF_ANGLE_DEG = 5;
export const BEAM_MIN_DEG = 10;
export const BEAM_MAX_DEG = 150;
/** The half-angle at which `fluxBoost` is exactly 1: the legacy cone. */
export const BOOST_REFERENCE_HALF_ANGLE_DEG = 50;
export const FLUX_BOOST_MIN = 0.7;
export const FLUX_BOOST_MAX = 3;
/** A CLEAR beam this narrow or narrower (full angle, degrees) gets the tighter edge. */
export const CLEAR_TIGHT_BEAM_DEG = 40;

/**
 * The soft edge of a wash cone. 20b finding: with the 0.5 of spec 6.4 three's cone falloff already starts at half the angle, and the top of
 * the wall (the edge ray of the cone, 42 degrees off the axis of a 45 degree cone) receives 9 % of the light (measured in the editor: the
 * upper wall read 28 Lp against 98 at the middle). The cone edge is therefore nearly hard and the cookie softens the sides.
 */
export const WASH_PENUMBRA = 0.05;
/**
 * The soft edge of an oval cone ("cookie edge", spec 6.1): the cookie draws the pool's soft edge, so the cone's own falloff must not eat the
 * ends of the long axis (measured in the editor with penumbra 0.25: the long semi-axis came out at 0.87 of nominal, the ratio at 1.64 instead of 2).
 */
export const OVAL_PENUMBRA = 0.05;
/** A wash that has no cookie to spend (beyond `COOKIE_SLOTS`) falls back to the plain aimed cone of spec 14.3: penumbra 0.5, no gradient. */
export const WASH_FALLBACK_PENUMBRA = 0.5;

/** Light transmission of each optic (spec 6.1 "Gain T"). WASH's x2 lifts the lower wall; its cookie shapes the rest (20b). */
export const OPTIC_TRANSMISSION: Readonly<Record<LightOptic, number>> = Object.freeze({
  CLEAR: 1,
  OPAL: 0.8,
  SPREAD: 0.9,
  HONEYCOMB: 0.7,
  OVAL: 0.85,
  WASH: 2,
});

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const radians = (degrees: number) => (degrees * Math.PI) / 180;

/**
 * Flux-aware intensity factor of a cone of half-angle `halfAngle` (radians): `clamp(sqrt((1 - cos 50deg) / (1 - cos a)), 0.7, 3)`.
 * Today's intensity does not depend on the cone, so a narrow spot would only lose total light; true flux conservation (1/(1 - cos a))
 * would blow out under ACES, hence the square root and the cap. Exactly 1 at 50 degrees.
 */
export function fluxBoost(halfAngle: number): number {
  const reference = 1 - Math.cos(radians(BOOST_REFERENCE_HALF_ANGLE_DEG));
  const solid = 1 - Math.cos(halfAngle);
  if (!(solid > 0)) return FLUX_BOOST_MAX;
  return clamp(Math.sqrt(reference / solid), FLUX_BOOST_MIN, FLUX_BOOST_MAX);
}

/** The cone of a spot: spec 6.1 table. `beamDeg` is clamped to 10..150 first (a stored out-of-range value never breaks the render). */
export function spotOptics(input: SpotOpticsInput): SpotOptics {
  const beam = clamp(
    Number.isFinite(input.beamDeg) ? input.beamDeg : LEGACY_BEAM_DEG,
    BEAM_MIN_DEG,
    BEAM_MAX_DEG,
  );
  const h = clamp(beam / 2, SPOT_MIN_HALF_ANGLE_DEG, SPOT_MAX_HALF_ANGLE_DEG);
  const clearPenumbra = beam <= CLEAR_TIGHT_BEAM_DEG ? 0.2 : 0.25;
  const transmission = OPTIC_TRANSMISSION[input.optic];
  let halfDeg: number;
  let penumbra: number;
  let cookie: LightCookie = 'none';
  switch (input.optic) {
    case 'OPAL':
      halfDeg = Math.min(SPOT_MAX_HALF_ANGLE_DEG, 1.25 * h);
      penumbra = 0.75;
      break;
    case 'SPREAD':
      halfDeg = Math.min(SPOT_MAX_HALF_ANGLE_DEG, 1.6 * h);
      penumbra = 0.5;
      break;
    case 'HONEYCOMB':
      halfDeg = 0.9 * h;
      penumbra = 0.06;
      break;
    case 'OVAL':
      halfDeg = h;
      penumbra = OVAL_PENUMBRA;
      cookie = 'oval';
      break;
    case 'WASH':
      halfDeg = clamp(input.wash?.halfAngleDeg ?? h, 30, 60);
      penumbra = WASH_PENUMBRA;
      cookie = 'wash';
      break;
    default:
      halfDeg = h;
      penumbra = clearPenumbra;
  }
  const angle = radians(halfDeg);
  return { angle, penumbra, gain: transmission * fluxBoost(angle), cookie };
}

/** The legacy half-angle of an entry in degrees (`angle` clamped 10..90, default 50): what a spot without `beam` renders. */
export function legacyHalfAngleDeg(angle: number | undefined): number {
  return clamp(angle ?? BOOST_REFERENCE_HALF_ANGLE_DEG, 10, 90);
}

export interface StoredLook {
  beam?: number;
  optic?: Exclude<LightOptic, 'CLEAR'>;
}

/** The soft edge of a legacy spot (mirrors `SPOT_PENUMBRA` of lighting.ts; a test pins the equality). */
export const LEGACY_SPOT_PENUMBRA = 0.25;

/**
 * The merge key of a spot (spec 14.6): `(angle, penumbra, cookie, colour)` of its STORED values, never the product-constrained ones.
 * A legacy entry (no `beam`, no `optic`) is the legacy cone (its `angle` or 50 degrees, penumbra 0.25, no cookie); an explicit CLEAR
 * 100 degree entry therefore has the same key as a legacy one with the same colour.
 */
export function storedLookKey(
  override: (StoredLook & { angle?: number }) | undefined,
  color: string,
): string {
  let angle: number;
  let penumbra: number;
  let cookie: LightCookie = 'none';
  if (override?.beam === undefined && override?.optic === undefined) {
    angle = radians(legacyHalfAngleDeg(override?.angle));
    penumbra = LEGACY_SPOT_PENUMBRA;
  } else {
    const optics = spotOptics({
      beamDeg: override.beam ?? 2 * legacyHalfAngleDeg(override.angle),
      optic: override.optic ?? 'CLEAR',
    });
    ({ angle, penumbra, cookie } = optics);
  }
  return [angle.toFixed(9), penumbra.toFixed(6), cookie, color].join('|');
}

/**
 * Spec 6.5: the values a product actually takes. `optic` only if the product accepts it, `beam` only if it is one of the product's
 * options (a product without a spec takes any beam and no accessory). Anything else is ignored (legacy look); it never blocks a save.
 */
export function effectiveLook(productId: string, stored: StoredLook): StoredLook {
  const spec = lightSpecOf(productId);
  const beam =
    stored.beam === undefined
      ? undefined
      : spec === undefined || spec.beamOptions.includes(stored.beam)
        ? stored.beam
        : undefined;
  const optic =
    stored.optic !== undefined && spec?.accepts.includes(stored.optic) ? stored.optic : undefined;
  return { ...(beam === undefined ? {} : { beam }), ...(optic === undefined ? {} : { optic }) };
}

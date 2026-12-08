import {
  type DeviceTier,
  type ExteriorMode,
  type ResolvedExterior,
  kelvinToHex,
  sunVector,
} from '@keyif/scene-engine';
import { Color, LinearSRGBColorSpace, NeutralToneMapping, PCFShadowMap } from 'three';

/**
 * S1-03a (Işık-1): the live editor's display rig. Lights exist for legibility, not realism (owner decision; real light comes from
 * the bake later): a white room reads white whether or not it has a window, and every product stands out from what is behind it.
 * Replaces task 57-A's dark "daylight only through the openings" base (0.15 ambient, a sealed room's walls ≈ 43/255).
 *
 * Irradiance budget, three r186 (physically based lights; `useLegacyLights` is gone):
 * - Lambert: outgoing radiance L = albedo · E / π for the ambient, the hemisphere and the directional key alike
 *   (`BRDF_Lambert = diffuse · RECIPROCAL_PI`; ambient irradiance = colour · intensity; hemisphere irradiance =
 *   mix(ground, sky, 0.5·n·up + 0.5) · intensity; directional = colour · intensity · max(n·l, 0)). The physical material also
 *   gives a few percent of the indirect diffuse to its specular lobe (`RE_IndirectDiffuse_Physical`), so the formula is an upper
 *   bound; the Playwright probe measured it (see the spec's validation section).
 * - NeutralToneMapping, exposure 1: subtracts a 0.04 toe once the darkest channel is ≥ 0.08, and is the identity below 0.76 after
 *   that; walls stay in the linear part, so sRGB(L − 0.04) is what the screen shows.
 * - Wall paint `#f3f0ea`: linear luminance 0.873. Targets 175 / 200 / 225 / 255 ⇔ L ≈ 0.47 / 0.62 / 0.79 ⇔ E ≈ 1.7 / 2.2 / 2.85.
 * - Colours are sRGB hex; three converts them to linear. Sky `#fffaf2` has linear luminance 0.960, ground `#e7e2db` 0.765, so the
 *   ground is g = 0.797 of the sky (a stand-in for light bounced off the floor and walls, not the floor's own tone).
 *
 * Luminance-weighted irradiance (A ambient, H hemisphere, K key, s = 0.960 sky, gd = 0.765 ground):
 * - wall (n·up = 0):     E = A + H·(s + gd)/2 + K·cos(el)·max(cos Δaz, 0) = 1.4 + 0.8·0.863 = 2.09 (+ up to 0.3·0.766 = 0.23 on
 *                         the wall the key faces) ⇒ sRGB ≈ 194 unlit, ≈ 204 key-lit at the lowest clamped elevation.
 * - ceiling (n·up = −1): E = A + H·gd = 1.4 + 0.8·0.765 = 2.01 ⇒ sRGB ≈ 191 (the key comes from above and never reaches it).
 * - floor (n·up = 1):    E = A + H·s + K·sin(el).
 * - spread between walls = the key term alone: K·cos(el) at 40° (the worst clamped elevation) with K ≤ KEY_MAX = 0.45 is 0.34,
 *   ≈ 15/255 near 195 (≈ 40/255 per unit of E there); the default K = 0.3 gives ≈ 10.
 * - ceiling against the walls' mean: the hemisphere gap (H·(s − gd)/2 ≈ 3.5/255) plus half the key spread (≈ 5 at the default,
 *   ≈ 7.5 at KEY_MAX). Measured (desktop probe, first tuning A 0.9 / H 1.3 / K 0.45): the ceiling seen at a grazing angle reads
 *   ≈ 5 below this model (the specular share of the indirect diffuse grows toward grazing; the warm-white ceiling paint `#f2eee7`
 *   is also a little darker), the walls ≈ 1.3 below, and the ceiling landed 15.7 under the mean. Hence the base is weighted
 *   toward the ambient (A 1.4, H 0.8: a hemisphere small enough that the ceiling stays near the walls, large enough that tops
 *   read lighter than undersides) and K 0.3.
 * - night (MOON): the base halves (A + H = 1.1 ⇒ walls ≈ 137, ceiling ≈ 134); the key keeps following the moon's own intensity
 *   (0.1 of the day's ⇒ K 0.03), so it adds ≈ 2/255.
 * - S1-03c night tint (spec L4): the night base is warm, 3000 K blended 50 % toward white, normalised to the day colours' luminance
 *   (`displayBaseLights`), so the budget above holds at night unchanged and the walls read a warm off-white, not orange.
 */
export const DISPLAY_SKY_COLOR = '#fffaf2';
export const DISPLAY_GROUND_COLOR = '#e7e2db';
/** Day ambient and hemisphere intensities (A + H = 2.2: the "≈ 2.0" of the spec plus the few percent the specular lobe takes). */
export const DISPLAY_AMBIENT_DAY = 1.4;
export const DISPLAY_HEMISPHERE_DAY = 0.8;
/** MOON: the base at this share of the day's (spec L4: about half). */
export const DISPLAY_NIGHT_FACTOR = 0.5;

/** The key light follows the sun handle's azimuth; its elevation is clamped so a low sun does not light one wall and shade the room. */
export const KEY_ELEVATION_MIN = 40;
export const KEY_ELEVATION_MAX = 60;
/** Key intensity per unit of the user's exterior intensity (1 = the default day), capped so walls differ by at most 20/255. */
export const KEY_PER_EXTERIOR = 0.3;
export const KEY_MAX = 0.45;

export const DISPLAY_TONE_MAPPING = NeutralToneMapping;
export const DISPLAY_EXPOSURE = 1;
/** The Canvas `shadows` prop: PCF (three r186 has dropped PCFSoft and warns), stable so R3F does not reconfigure. */
export const DISPLAY_SHADOWS = { type: PCFShadowMap } as const;
/** The Canvas `gl` props: neutral tone mapping at exposure 1 (R3F's default is ACES Filmic). */
export const DISPLAY_GL = { toneMapping: DISPLAY_TONE_MAPPING, toneMappingExposure: DISPLAY_EXPOSURE } as const;

/** S1-03c: the night base's colour temperature and how far it is blended toward white (spec L4: "3000 K blended ~50 % toward white"). */
export const NIGHT_TINT_KELVIN = 3000;
export const NIGHT_TINT_WHITE_SHARE = 0.5;

export interface DisplayBase {
  /**
   * The luminance budget, in units of the day colours (sky `#fffaf2` for the ambient and the hemisphere's sky, `#e7e2db` for its
   * ground): what the wall / ceiling model in this file and in `displayRig.test.ts` works with. Halved at night.
   */
  ambient: number;
  hemisphere: number;
  /** The colours the lights carry: the day's, or the night tint (sky) and the tint at the day's ground / sky ratio (ground). */
  sky: string;
  ground: string;
  /**
   * What the light objects' intensities are multiplied by so the tinted colours deliver the budget's luminance: 1 by day,
   * lum(day sky) / lum(night sky) at night (a tint whose largest channel is 1 is darker than the near-white day sky).
   */
  gain: number;
}

/** Linear luminance of a three colour (its components are linear: ColorManagement converts sRGB hex on `set`). */
const linearLuminance = (c: Color) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;

/**
 * S1-03c: the night tint, linear RGB with its largest channel 1: `NIGHT_TINT_KELVIN` (scene-engine's `kelvinToHex`, ≈ #ffb16e) mixed
 * `NIGHT_TINT_WHITE_SHARE` toward white in linear light. 3000 K alone turns white paint orange; half-way it is a warm off-white.
 */
export function nightTint(): Color {
  const warm = new Color(kelvinToHex(NIGHT_TINT_KELVIN));
  const tint = new Color(1, 1, 1).lerp(warm, 1 - NIGHT_TINT_WHITE_SHARE);
  return tint.multiplyScalar(1 / Math.max(tint.r, tint.g, tint.b));
}

const DAY_SKY_LUMINANCE = linearLuminance(new Color(DISPLAY_SKY_COLOR));
const DAY_GROUND_LUMINANCE = linearLuminance(new Color(DISPLAY_GROUND_COLOR));
const NIGHT_SKY = nightTint();
const NIGHT_GROUND = NIGHT_SKY.clone().multiplyScalar(DAY_GROUND_LUMINANCE / DAY_SKY_LUMINANCE);
/** sRGB hex of the night sky / ground colours (8-bit; the gain is computed from the rounded sky). */
export const DISPLAY_NIGHT_SKY_COLOR = `#${NIGHT_SKY.getHexString()}`;
export const DISPLAY_NIGHT_GROUND_COLOR = `#${new Color().setRGB(NIGHT_GROUND.r, NIGHT_GROUND.g, NIGHT_GROUND.b, LinearSRGBColorSpace).getHexString()}`;
const NIGHT_GAIN = DAY_SKY_LUMINANCE / linearLuminance(new Color(DISPLAY_NIGHT_SKY_COLOR));

/** The base rig for the exterior mode: its luminance budget, the colours and the gain the light objects use. */
export function displayBaseLights(mode: ExteriorMode): DisplayBase {
  const night = mode === 'MOON';
  const f = night ? DISPLAY_NIGHT_FACTOR : 1;
  return {
    ambient: DISPLAY_AMBIENT_DAY * f,
    hemisphere: DISPLAY_HEMISPHERE_DAY * f,
    sky: night ? DISPLAY_NIGHT_SKY_COLOR : DISPLAY_SKY_COLOR,
    ground: night ? DISPLAY_NIGHT_GROUND_COLOR : DISPLAY_GROUND_COLOR,
    gain: night ? NIGHT_GAIN : 1,
  };
}

/**
 * The base level of the mode as a share of the day's (1 by day, 0.5 at night): what the room environment on metals and cabinets
 * follows (`editorMetalEnvIntensity`, `cabinetEnvStrength`), so a fixed bright environment does not glow in a darker room. Read from
 * the luminance budget, not the light objects' intensities (the night tint's gain only makes up for the colour).
 */
export function displayBase(mode: ExteriorMode): number {
  const of = (m: ExteriorMode) => {
    const b = displayBaseLights(m);
    return b.ambient + b.hemisphere;
  };
  return of(mode) / of('SUN');
}

/** The key's elevation: the sun handle's, clamped to 40…60°. */
export function keyElevation(elevation: number): number {
  return Math.min(KEY_ELEVATION_MAX, Math.max(KEY_ELEVATION_MIN, elevation));
}

/**
 * The key's direction from the room toward the light: the exterior's azimuth at the clamped elevation. The sun handle is drawn here
 * too, so dragging it shows what the key does; the stored exterior keeps the real angles (the render and the bake use the real sun).
 */
export function keyDirection(exterior: Pick<ResolvedExterior, 'azimuth' | 'elevation'>): [number, number, number] {
  return sunVector(exterior.azimuth, keyElevation(exterior.elevation));
}

/**
 * The directional key: the exterior's azimuth and colour, the clamped elevation, and the user's exterior intensity times
 * `KEY_PER_EXTERIOR` (the default day 1 gives 0.3; the moon preset's 0.1 gives 0.03), capped at `KEY_MAX` scaled by the mode's base
 * (`displayBase`: 0.45 by day, 0.225 at night), so a moon slider pushed to 1…3 keeps the night walls in 90-150 and within 20 of
 * each other, as the day cap does by day.
 */
export function keyLight(exterior: Pick<ResolvedExterior, 'azimuth' | 'elevation' | 'intensity' | 'color' | 'mode'>): {
  direction: [number, number, number];
  intensity: number;
  color: string;
} {
  return {
    direction: keyDirection(exterior),
    intensity: Math.min(KEY_MAX * displayBase(exterior.mode), Math.max(0, exterior.intensity) * KEY_PER_EXTERIOR),
    color: exterior.color,
  };
}

/** The key's one shadow map (products only cast into it): 2048 on desktop, 1024 on touch. */
export function displayShadowMapSize(tier: DeviceTier): number {
  return tier === 'desktop' ? 2048 : 1024;
}

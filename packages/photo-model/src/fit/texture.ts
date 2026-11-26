/**
 * OC-12 S5d: light-aware texture colour. Keyframes are taken across passes and turns, so their light differs. Per face:
 * - the texture frames are those whose ARKit light (ambient intensity, colour temperature) is close to the reference
 *   frame that shows the face best;
 * - per part, the colour samples are normalised for their frame's light, specular highlights are rejected, and the
 *   robust median is taken.
 * Pure arithmetic, no I/O. The light model (a black-body white point and a linear intensity gain) is an assumption that
 * D6 checks on the device (OC-12 §13.1).
 */

export type Rgb = readonly [number, number, number];

export interface FrameLight {
  /** ARKit `ARLightEstimate.ambientIntensity` (lumens; about 1000 in a well-lit room). */
  intensity: number;
  /** ARKit `ARLightEstimate.ambientColorTemperature` (kelvin; 6500 is neutral). */
  temperature: number;
}

/** The light everything is normalised to. */
export const REFERENCE_LIGHT: FrameLight = { intensity: 1000, temperature: 6500 };
/** A texture frame's light must be within these of the reference frame's (OC-12 §10.6.5, §13.1). */
export const TEXTURE_INTENSITY_SHARE = 0.2;
export const TEXTURE_TEMPERATURE_K = 500;
/** A sample brighter than this many times the samples' median luminance is a highlight. */
export const HIGHLIGHT_FACTOR = 1.5;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** The linear-RGB white point of a black body at `kelvin`, scaled so 6500 K is (1, 1, 1) (Tanner Helland's fit). */
export function whitePoint(kelvin: number): Rgb {
  const raw = (k: number): Rgb => {
    const t = clamp(k, 1000, 40000) / 100;
    const r = t <= 66 ? 255 : 329.698727446 * (t - 60) ** -0.1332047592;
    const g = t <= 66 ? 99.4708025861 * Math.log(t) - 161.1195681661 : 288.1221695283 * (t - 60) ** -0.0755148492;
    const b = t >= 66 ? 255 : t <= 19 ? 0 : 138.5177312231 * Math.log(t - 10) - 305.0447927307;
    const lin = (c: number) => { const s = clamp(c, 0, 255) / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
    return [lin(r), lin(g), lin(b)];
  };
  const w = raw(kelvin), n = raw(6500);
  return [w[0] / n[0], w[1] / n[1], w[2] / n[2]];
}

/** A linear colour as seen under `light`, brought to the reference light (per-channel white point and intensity gain). */
export function normaliseColour(rgb: Rgb, light: FrameLight, reference: FrameLight = REFERENCE_LIGHT): Rgb {
  if (!(light.intensity > 0) || !(light.temperature > 0)) throw new Error('A frame light needs a positive intensity and temperature');
  const gain = reference.intensity / light.intensity;
  const w = whitePoint(light.temperature), r = whitePoint(reference.temperature);
  return [rgb[0] * gain * (r[0] / w[0]), rgb[1] * gain * (r[1] / w[1]), rgb[2] * gain * (r[2] / w[2])];
}

export interface FaceView {
  frame: number;
  light: FrameLight;
  /** How well this frame shows the face (e.g. the face's visible pixel share, facing-weighted). */
  coverage: number;
}

/**
 * The texture frames of one face: the reference is the frame that shows it best; the chosen ones are those whose light
 * is within ±20 % intensity and ±500 K of the reference's. Nothing when no frame shows the face.
 */
export function chooseTextureFrames(views: readonly FaceView[]): { reference: number | null; frames: number[] } {
  const seen = views.filter((v) => v.coverage > 0);
  if (seen.length === 0) return { reference: null, frames: [] };
  const ref = seen.reduce((a, b) => (b.coverage > a.coverage || (b.coverage === a.coverage && b.frame < a.frame) ? b : a));
  const frames = seen
    .filter((v) => Math.abs(v.light.intensity - ref.light.intensity) <= TEXTURE_INTENSITY_SHARE * ref.light.intensity
      && Math.abs(v.light.temperature - ref.light.temperature) <= TEXTURE_TEMPERATURE_K)
    .map((v) => v.frame)
    .sort((a, b) => a - b);
  return { reference: ref.frame, frames };
}

const luminance = (c: Rgb) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
const median = (values: number[]) => {
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

export interface TextureColourSample {
  /** Linear RGB sampled from the frame's image on the part. */
  rgb: Rgb;
  light: FrameLight;
}

/**
 * One part's colour: each sample normalised for its frame's light, highlights (luminance above 1.5× the median) left out,
 * then the per-channel median. Reports how many samples were rejected.
 */
export function partColour(samples: readonly TextureColourSample[]):{ rgb: Rgb; used: number; rejected: number } | null {
  if (samples.length === 0) return null;
  const normalised = samples.map((s) => normaliseColour(s.rgb, s.light));
  const m = median(normalised.map(luminance));
  const kept = normalised.filter((c) => luminance(c) <= HIGHLIGHT_FACTOR * m);
  const use = kept.length ? kept : normalised;
  return { rgb: [median(use.map((c) => c[0])), median(use.map((c) => c[1])), median(use.map((c) => c[2]))], used: use.length, rejected: normalised.length - use.length };
}

/** Linear RGB → sRGB `#rrggbb` (the blueprint's material colour). */
export function linearToHex(c: Rgb): string {
  const enc = (v: number) => { const x = clamp(v, 0, 1); const s = x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055; return Math.round(s * 255).toString(16).padStart(2, '0'); };
  return `#${enc(c[0])}${enc(c[1])}${enc(c[2])}`;
}

/** CIE76 ΔE between two linear-RGB colours (sRGB primaries, D65). */
export function deltaE76(a: Rgb, b: Rgb): number {
  const lab = (c: Rgb) => {
    const x = (0.4124 * c[0] + 0.3576 * c[1] + 0.1805 * c[2]) / 0.95047;
    const y = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    const z = (0.0193 * c[0] + 0.1192 * c[1] + 0.9505 * c[2]) / 1.08883;
    const f = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : (t * 24389 / 27 + 16) / 116);
    return [116 * f(y) - 16, 500 * (f(x) - f(y)), 200 * (f(y) - f(z))] as const;
  };
  const p = lab(a), q = lab(b);
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
}

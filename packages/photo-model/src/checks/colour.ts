/**
 * OC-10a part 6, D5 `COLOUR_DIFFERS` — the colour the model stated for a material against the colour of the photo at
 * the point it named, as a difference a person would see (CIEDE2000 in CIELAB, D65). The photo is the evidence; the
 * build already measured it (`ColourChoice`: stated, sampled, spread), this gives the verdict.
 */
import { MATERIAL_LOOKS, type MaterialPreset } from '@keyif/scene-engine/blueprint';
import { COLOUR_FLAT_PATCH, type ColourChoice } from '../build.js';

/**
 * Stated and sampled colour further apart than this (CIEDE2000) differ. No measurement behind it: about 1 is the
 * smallest difference seen side by side, 2 to 5 is seen at a glance, and from about 10 two patches read as different
 * colours; a photo's light alone moves a surface by several units, so the threshold sits at the upper end.
 */
export const COLOUR_DIFFERS_DELTA_E = 10;
/** A sample whose spread (0-255) is above this is an edge, a highlight or a pattern: the build's own rule (`COLOUR_FLAT_PATCH`) for not using it. */
export const COLOUR_UNSURE_SPREAD = COLOUR_FLAT_PATCH;

export type Lab = readonly [number, number, number];

/** `#rrggbb` (sRGB) as CIELAB under D65. */
export function labOf(hex: string): Lab {
  const linear = [1, 3, 5].map((at) => {
    const c = parseInt(hex.slice(at, at + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const [r, g, b] = [linear[0]!, linear[1]!, linear[2]!];
  const xyz = [(0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047, 0.2126729 * r + 0.7151522 * g + 0.072175 * b, (0.0193339 * r + 0.119192 * g + 0.9503041 * b) / 1.08883];
  const f = xyz.map((t) => (t > 216 / 24389 ? Math.cbrt(t) : ((24389 / 27) * t + 16) / 116));
  return [116 * f[1]! - 16, 500 * (f[0]! - f[1]!), 200 * (f[1]! - f[2]!)];
}

/** CIEDE2000 between two CIELAB colours (Sharma, Wu, Dalal 2005; all weights 1). */
export function deltaE2000(one: Lab, two: Lab): number {
  const rad = Math.PI / 180;
  const [L1, a1, b1] = one;
  const [L2, a2, b2] = two;
  const meanC = (Math.hypot(a1, b1) + Math.hypot(a2, b2)) / 2;
  const G = 0.5 * (1 - Math.sqrt(meanC ** 7 / (meanC ** 7 + 25 ** 7)));
  const [ap1, ap2] = [(1 + G) * a1, (1 + G) * a2];
  const [C1, C2] = [Math.hypot(ap1, b1), Math.hypot(ap2, b2)];
  const hue = (b: number, a: number) => (a === 0 && b === 0 ? 0 : ((Math.atan2(b, a) / rad) % 360 + 360) % 360);
  const [h1, h2] = [hue(b1, ap1), hue(b2, ap2)];
  const dL = L2 - L1;
  const dC = C2 - C1;
  let dh = 0;
  if (C1 * C2 !== 0) {
    dh = h2 - h1;
    if (dh > 180) dh -= 360;
    else if (dh < -180) dh += 360;
  }
  const dH = 2 * Math.sqrt(C1 * C2) * Math.sin((dh / 2) * rad);
  const L = (L1 + L2) / 2;
  const C = (C1 + C2) / 2;
  let h = h1 + h2;
  if (C1 * C2 !== 0) {
    if (Math.abs(h1 - h2) <= 180) h /= 2;
    else h = h < 360 ? (h + 360) / 2 : (h - 360) / 2;
  }
  const T = 1 - 0.17 * Math.cos((h - 30) * rad) + 0.24 * Math.cos(2 * h * rad) + 0.32 * Math.cos((3 * h + 6) * rad) - 0.2 * Math.cos((4 * h - 63) * rad);
  const SL = 1 + (0.015 * (L - 50) ** 2) / Math.sqrt(20 + (L - 50) ** 2);
  const SC = 1 + 0.045 * C;
  const SH = 1 + 0.015 * C * T;
  const RT = -2 * Math.sqrt(C ** 7 / (C ** 7 + 25 ** 7)) * Math.sin(60 * Math.exp(-(((h - 275) / 25) ** 2)) * rad);
  return Math.sqrt((dL / SL) ** 2 + (dC / SC) ** 2 + (dH / SH) ** 2 + RT * (dC / SC) * (dH / SH));
}

export type ColourOutcome =
  /** Stated and sampled are within the threshold. */
  | 'SAME'
  /** They differ and the sample is a flat patch. */
  | 'DIFFERS'
  /** They differ, but the sample is busy (an edge, a highlight, a pattern) or is the mean of a patterned patch: it may not be the material's colour. */
  | 'DIFFERS_UNSURE'
  /** They differed and the build used the sampled colour: the model shows what the photo shows. */
  | 'SAMPLED_USED'
  /** The draft named no point of a photo for this material, and it has no patch either. */
  | 'NO_SAMPLE'
  /** Glass, mirror, chrome, gloss: a photo of it shows the room, not its colour. */
  | 'NO_OWN_COLOUR';

export interface ColourResult {
  material: string;
  outcome: ColourOutcome;
  /** `sample`: the point the draft named. `swatch`: the mean of the patch its tile was cut from (no spread is known for it). */
  evidence: 'sample' | 'swatch' | null;
  /** CIEDE2000 between the stated colour and the evidence, one decimal. */
  deltaE: number | null;
  stated: string;
  seen: string | null;
  spread: number | null;
  threshold: number;
  spreadLimit: number;
}

/** The verdict on a difference and a spread: at the threshold is still the same, at the spread limit still flat. */
export function colourVerdict(deltaE: number, spread: number | null): 'SAME' | 'DIFFERS' | 'DIFFERS_UNSURE' {
  if (deltaE <= COLOUR_DIFFERS_DELTA_E) return 'SAME';
  return spread !== null && spread <= COLOUR_UNSURE_SPREAD ? 'DIFFERS' : 'DIFFERS_UNSURE';
}

/** `COLOUR_DIFFERS` of one material. `swatchColour` is the build report's `photoColour` of its tile, when it has one. */
export function checkColour(choice: ColourChoice, preset: MaterialPreset, swatchColour: string | null = null): ColourResult {
  const base = { material: choice.material, stated: choice.stated, threshold: COLOUR_DIFFERS_DELTA_E, spreadLimit: COLOUR_UNSURE_SPREAD };
  const look = MATERIAL_LOOKS[preset];
  if (look.glass || look.reflective) return { ...base, outcome: 'NO_OWN_COLOUR', evidence: null, deltaE: null, seen: null, spread: null };
  const seen = choice.sampled ?? swatchColour;
  if (seen === null) return { ...base, outcome: 'NO_SAMPLE', evidence: null, deltaE: null, seen: null, spread: null };
  const evidence = choice.sampled !== null ? 'sample' : 'swatch';
  const spread = evidence === 'sample' ? choice.spread : null;
  const deltaE = Math.round(deltaE2000(labOf(choice.stated), labOf(seen)) * 10) / 10;
  const verdict = colourVerdict(deltaE, spread);
  return { ...base, outcome: verdict !== 'SAME' && choice.used === 'sampled' && evidence === 'sample' ? 'SAMPLED_USED' : verdict, evidence, deltaE, seen, spread };
}

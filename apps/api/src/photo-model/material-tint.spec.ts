import { describe, expect, it } from 'vitest';
import { viewContrast } from './material-tint';
import {
  contrastGamma, CONTRAST_GAMMA_MAX, CONTRAST_GAMMA_MIN, hueMoveKeep, labToLinear, linearToLabExact, logContrastOfRgb, meanOf, tintGain, tintTwoPoint, twoPointBase, yOf, type LinearImage,
} from './material-tint';

/** A linear image with a sine grain along x around `mean` (per channel), amplitude `amp` (relative). */
function grain(width: number, height: number, mean: [number, number, number], amp: number): LinearImage {
  const data = new Float64Array(width * height * 3);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const k = 1 + amp * Math.sin((x / width) * Math.PI * 12 + y * 0.01);
    for (let c = 0; c < 3; c++) data[(y * width + x) * 3 + c] = mean[c]! * k;
  }
  return { data, width, height };
}
const SRGB_TO_LINEAR = (v: number) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
const meanOfSrgb = (srgb: Uint8Array): [number, number, number] => {
  const sum = [0, 0, 0];
  const n = srgb.length / 3;
  for (let p = 0; p < n; p++) for (let c = 0; c < 3; c++) sum[c]! += SRGB_TO_LINEAR(srgb[p * 3 + c]!);
  return sum.map((v) => v / n) as [number, number, number];
};

describe('OC-30 f4: the gain tint', () => {
  it('sets the mean to the target per channel (within 1 % after 8-bit rounding) and keeps the luminance detail', () => {
    const image = grain(256, 64, [0.4, 0.25, 0.1], 0.3);
    const target: [number, number, number] = [0.3, 0.18, 0.06];
    const t = tintGain(image, target, 0.5);
    expect(t.clipSteps).toBe(0);
    const mean = meanOfSrgb(t.srgb);
    for (let c = 0; c < 3; c++) expect(Math.abs(mean[c]! - target[c]!) / target[c]!).toBeLessThan(0.005);
    // The grain is still there: the first column of a period differs from the quarter-period one.
    expect(Math.abs(t.srgb[0]! - t.srgb[(5) * 3]!)).toBeGreaterThan(3);
  });

  it('the hue-move rule: chroma-keep is kept to a gain spread of 1.5, halves at 2.25 and is 0 from 3', () => {
    expect(hueMoveKeep(0.6, [1, 1.2, 1.4]).keep).toBeCloseTo(0.6);
    expect(hueMoveKeep(0.6, [1, 1.5, 2.25]).keep).toBeCloseTo(0.3);
    expect(hueMoveKeep(0.6, [1, 2, 3]).keep).toBe(0);
    expect(hueMoveKeep(0.6, [1, 2, 105]).keep).toBe(0);
    // A large hue move on the image: k falls to 0, so the result has no own-colour variation.
    const image = grain(64, 16, [0.4, 0.3, 0.004], 0.2);
    expect(tintGain(image, [0.2, 0.2, 0.2], 0.6).chromaKeep).toBe(0);
  });

  it('the contrast exponent is photo over asset contrast, clamped; 1 when either is unknown', () => {
    expect(contrastGamma(0.197, 0.29)).toBeCloseTo(0.679, 3);
    expect(contrastGamma(0.01, 0.3)).toBe(CONTRAST_GAMMA_MIN);
    expect(contrastGamma(0.5, 0.1)).toBe(CONTRAST_GAMMA_MAX);
    expect(contrastGamma(null, 0.2)).toBe(1);
    expect(contrastGamma(0.2, null)).toBe(1);
    // A lower exponent gives a flatter tile at the same mean.
    const image = grain(256, 16, [0.3, 0.2, 0.1], 0.4);
    const spread = (srgb: Uint8Array) => { let lo = 255, hi = 0; for (let i = 0; i < srgb.length; i += 3) { lo = Math.min(lo, srgb[i]!); hi = Math.max(hi, srgb[i]!); } return hi - lo; };
    expect(spread(tintGain(image, [0.3, 0.2, 0.1], 0, 0.5).srgb)).toBeLessThan(spread(tintGain(image, [0.3, 0.2, 0.1], 0, 1).srgb));
  });

  it('over the clip limit the contrast is lowered first, then the luminance (recorded)', () => {
    const image = grain(256, 16, [0.5, 0.5, 0.5], 0.9);
    const t = tintGain(image, [0.85, 0.85, 0.85], 0, 1);
    expect(t.clipSteps).toBeGreaterThan(0);
    expect(t.gamma).toBeLessThan(1);
    expect(t.clipped).toBeLessThanOrEqual(0.01);
  });
});

describe('OC-30 f4: the two-point tint (architect A3)', () => {
  /** Mostly mid-grey with a few bright (LIGHT) or dark (DARK) veins. */
  const veined = (polarity: 'LIGHT' | 'DARK'): LinearImage => {
    const w = 128, h = 32, data = new Float64Array(w * h * 3);
    for (let p = 0; p < w * h; p++) {
      const x = p % w;
      const v = x % 16 === 0 ? (polarity === 'LIGHT' ? 0.9 : 0.02) : 0.3 + 0.02 * Math.sin(p);
      data.set([v, v, v], p * 3);
    }
    return { data, width: w, height: h };
  };
  it('LIGHT: black marble keeps white veins on a black base', () => {
    const t = tintTwoPoint(veined('LIGHT'), [0.012, 0.012, 0.014], [0.7, 0.7, 0.7], 'LIGHT');
    expect(t.srgb[0]).toBeGreaterThan(200); // x = 0 is a vein
    expect(t.srgb[3 * 3]).toBeLessThan(40); // base
  });
  it('DARK: white marble keeps grey veins on a white base, in the vein colour', () => {
    const dark = tintTwoPoint(veined('DARK'), [0.8, 0.8, 0.8], [0.15, 0.15, 0.15], 'DARK');
    expect(dark.srgb[0]).toBeLessThan(130);
    expect(dark.srgb[3 * 3]).toBeGreaterThan(200);
    // The base keeps its own variation under DARK too (review item 3): the base pixels are not all one value.
    const base = new Set<number>(); for (let p = 0; p < 128; p++) if (p % 16 !== 0) base.add(dark.srgb[p * 3]!);
    expect(base.size).toBeGreaterThan(2);
    // The same veins under LIGHT are only the base's own variation (base × Y / Y_median), not the vein colour.
    const light = tintTwoPoint(veined('DARK'), [0.8, 0.8, 0.8], [0.6, 0.2, 0.2], 'LIGHT');
    expect(light.srgb[0]).toBe(light.srgb[1]);
  });
  it('the base is the reference with its L* clamped to the band (a glossy black measured as L* 43)', () => {
    const measured = labToLinear([43, 1, 2.3]);
    const { base, clamped } = twoPointBase(measured, [5, 20]);
    expect(clamped).toBe(true);
    expect(linearToLabExact(base)[0]).toBeCloseTo(20, 0);
    expect(twoPointBase(labToLinear([12, 0, 0]), [5, 20]).clamped).toBe(false);
  });
});

describe('OC-30 f4: colour helpers and contrast', () => {
  it('Lab round-trips', () => {
    for (const lab of [[50, 10, -20], [80, 2, 30], [20, 0, 0]] as const) {
      const back = linearToLabExact(labToLinear(lab));
      for (let i = 0; i < 3; i++) expect(back[i]).toBeCloseTo(lab[i]!, 1);
    }
  });
  it('logContrast: a flat raster reads 0, a grain reads clearly above the gate (0.03); a mask limits the pixels', async () => {
    const w = 128, h = 128;
    const flat = new Uint8Array(w * h * 3).fill(120);
    expect(await logContrastOfRgb(flat, w, h)).toBeLessThan(0.005);
    const striped = new Uint8Array(w * h * 3);
    for (let p = 0; p < w * h; p++) striped.fill((p % w) % 8 < 4 ? 90 : 150, p * 3, p * 3 + 3);
    expect(await logContrastOfRgb(striped, w, h)).toBeGreaterThan(0.1);
    const mask = new Uint8Array(w * h);
    for (let p = 0; p < w * h; p++) mask[p] = (p % w) % 8 < 4 ? 1 : 0; // only one stripe value
    expect(await logContrastOfRgb(striped, w, h, mask)).toBeLessThan(0.15);
  });
  it('meanOf and yOf', () => {
    expect(meanOf(grain(16, 4, [0.2, 0.2, 0.2], 0))).toEqual([0.2, 0.2, 0.2].map((v) => expect.closeTo(v, 9)));
    expect(yOf(1, 1, 1)).toBeCloseTo(1, 6);
  });
});

describe('OC-34 (R13): the pattern seen from a room\'s distance', () => {
  const at = (of: (x: number, y: number) => number, mm = 2) => { const n = 200, data = new Uint8Array(n * n * 3); for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) data.fill(Math.round(of(x, y)), (y * n + x) * 3, (y * n + x) * 3 + 3); return viewContrast(data, n, n, mm); };
  it('threads count; shade and wide folds do not', async () => {
    const threads = (await at((x, y) => 120 + 30 * (((x >> 2) + (y >> 2)) % 2 ? 1 : -1)))!;
    expect(threads).toBeGreaterThan(0.2);
    expect(await at((_x, y) => 100 + 60 * (y / 200))).toBeLessThan(0.02);
    expect(await at((x) => 130 * (1 + 0.15 * Math.sin((x * 2 * Math.PI) / 100)))).toBeLessThan(0.03);
  });
  it.each([NaN, 0, -1, 1e-300, 5, Infinity])('no scale to read at: %s', async (mm) => { expect(await at((x) => x, mm)).toBeNull(); });
});

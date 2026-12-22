/**
 * OC-27 step 1, B2 (spec §4.3 "Measuring the angle"): the streak direction of a swatch's flattened region, for the grain
 * alignment of `f2` (`agent-finish.ts`). Pure, synchronous and deterministic (plain arithmetic, no library).
 *
 *  1. Luma of the region, box-averaged to at most `GRAIN_WORK_EDGE` px on its longer side.
 *  2. A band-pass: the difference of two Gaussians (σ `GRAIN_DOG_FINE` and `GRAIN_DOG_COARSE` px of the averaged copy). It
 *     drops what is left of the light after `flattenLighting` and the photo's 8 × 8 JPEG grid.
 *  3. The structure tensor of its gradients on a 3 × 3 grid of sub-windows, each weighted by a 2-D Hann window. A
 *     sub-window's gradient direction is ½·atan2(2Jxy, Jxx − Jyy); the streaks run at right angles to it.
 *  4. The circular median of the nine doubled angles (orientations repeat every 180°), the sub-windows' spread around it
 *     (the median absolute deviation) and their median coherence (λ₁ − λ₂) ÷ (λ₁ + λ₂).
 *  5. A weave: twin peaks 90° apart in the gradients' orientation histogram.
 *
 * The angle is accepted only with a median coherence of at least `GRAIN_MIN_COHERENCE`, a spread of at most
 * `GRAIN_MAX_SPREAD_DEG` and no weave; otherwise the texture is isotropic (`angle` null, "grain: none") and is not turned.
 * The angle is in the region's own pixels: degrees from +x (right) towards +y (down), in [0, 180). The close-up's camera roll
 * is unknown, so it says only how far the tile must turn to meet the rule's direction on the product (spec §4.3 "Rotation").
 */
import type { RgbImage } from './swatch-tile';

/** The averaged copy's longer side, at most (px). */
export const GRAIN_WORK_EDGE = 384;
/** The band-pass's two Gaussians, σ in px of the averaged copy. */
export const GRAIN_DOG_FINE = 1.2;
export const GRAIN_DOG_COARSE = 6;
/** The sub-windows per side (spec: a 3 × 3 grid). */
export const GRAIN_GRID = 3;
/** Acceptance (spec start values, to calibrate): the sub-windows' median coherence and their spread around the median angle. */
export const GRAIN_MIN_COHERENCE = 0.25;
export const GRAIN_MAX_SPREAD_DEG = 15;
/** A weave: the orientation histogram's peak 90° from the main one holds at least this share of the main peak. */
export const GRAIN_WEAVE_PEAK_SHARE = 0.6;
const HISTOGRAM_BINS = 36;

/**
 * What B2 measured: `angle` null means isotropic ("grain: none"); `coherence` the sub-windows' median, `spread` their median
 * absolute deviation from the circular median (degrees), `weave` twin orthogonal peaks. Closed numbers only.
 */
export interface GrainReading { angle: number | null; coherence: number; spread: number; weave: boolean }

const round1 = (v: number): number => Math.round(v * 10) / 10;
const round3 = (v: number): number => Math.round(v * 1000) / 1000;
/** An angle difference wrapped to (−180, 180]. */
const wrap180 = (d: number): number => {
  let v = d % 360;
  if (v <= -180) v += 360;
  if (v > 180) v -= 360;
  return v;
};

/** Luma (0–1, encoded) box-averaged by a whole factor so that the longer side is at most `GRAIN_WORK_EDGE`. */
function averagedLuma(image: RgbImage): { data: Float64Array; width: number; height: number } {
  const f = Math.max(1, Math.ceil(Math.max(image.width, image.height) / GRAIN_WORK_EDGE));
  const width = Math.max(1, Math.floor(image.width / f)), height = Math.max(1, Math.floor(image.height / f));
  const data = new Float64Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let sum = 0;
      for (let j = 0; j < f; j++) {
        for (let i = 0; i < f; i++) {
          const at = ((y * f + j) * image.width + (x * f + i)) * 3;
          sum += 0.2126 * image.data[at]! + 0.7152 * image.data[at + 1]! + 0.0722 * image.data[at + 2]!;
        }
      }
      data[y * width + x] = sum / (f * f * 255);
    }
  }
  return { data, width, height };
}

/** A separable Gaussian blur (σ in px), the border clamped. */
function gaussian(src: Float64Array, width: number, height: number, sigma: number): Float64Array {
  const radius = Math.max(1, Math.ceil(3 * sigma));
  const kernel = new Float64Array(2 * radius + 1);
  let total = 0;
  for (let k = -radius; k <= radius; k++) total += (kernel[k + radius] = Math.exp(-(k * k) / (2 * sigma * sigma)));
  for (let k = 0; k < kernel.length; k++) kernel[k]! /= total;
  const across = new Float64Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let sum = 0;
      for (let k = -radius; k <= radius; k++) sum += kernel[k + radius]! * src[y * width + Math.min(width - 1, Math.max(0, x + k))]!;
      across[y * width + x] = sum;
    }
  }
  const out = new Float64Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let sum = 0;
      for (let k = -radius; k <= radius; k++) sum += kernel[k + radius]! * across[Math.min(height - 1, Math.max(0, y + k)) * width + x]!;
      out[y * width + x] = sum;
    }
  }
  return out;
}

/** The circular median of orientations (degrees, period 180) and the median absolute deviation around it. */
export function orientationMedian(angles: readonly number[]): { median: number; spread: number } {
  const doubled = angles.map((a) => 2 * a);
  let best = 0, bestCost = Infinity;
  for (const [j, candidate] of doubled.entries()) {
    const cost = doubled.reduce((sum, a) => sum + Math.abs(wrap180(a - candidate)), 0);
    if (cost < bestCost - 1e-9) { bestCost = cost; best = j; }
  }
  const centre = doubled[best]!;
  const deviations = doubled.map((a) => Math.abs(wrap180(a - centre)) / 2).sort((a, b) => a - b);
  const median = (((centre / 2) % 180) + 180) % 180;
  return { median, spread: deviations[Math.floor((deviations.length - 1) / 2)]! };
}

/** B2's reading of a flattened region (see the file's comment). */
export function grainOf(image: RgbImage): GrainReading {
  const { data, width, height } = averagedLuma(image);
  const fine = gaussian(data, width, height, GRAIN_DOG_FINE);
  const coarse = gaussian(data, width, height, GRAIN_DOG_COARSE);
  const band = new Float64Array(width * height);
  for (let p = 0; p < band.length; p++) band[p] = fine[p]! - coarse[p]!;

  const angles: number[] = [];
  const coherences: number[] = [];
  const histogram = new Float64Array(HISTOGRAM_BINS);
  for (let gy = 0; gy < GRAIN_GRID; gy++) {
    for (let gx = 0; gx < GRAIN_GRID; gx++) {
      const x0 = Math.floor((gx * width) / GRAIN_GRID), x1 = Math.floor(((gx + 1) * width) / GRAIN_GRID);
      const y0 = Math.floor((gy * height) / GRAIN_GRID), y1 = Math.floor(((gy + 1) * height) / GRAIN_GRID);
      let jxx = 0, jyy = 0, jxy = 0;
      for (let y = Math.max(1, y0); y < Math.min(height - 1, y1); y++) {
        const wy = Math.sin((Math.PI * (y - y0 + 0.5)) / (y1 - y0)) ** 2;
        for (let x = Math.max(1, x0); x < Math.min(width - 1, x1); x++) {
          const w = wy * Math.sin((Math.PI * (x - x0 + 0.5)) / (x1 - x0)) ** 2;
          const ix = (band[y * width + x + 1]! - band[y * width + x - 1]!) / 2;
          const iy = (band[(y + 1) * width + x]! - band[(y - 1) * width + x]!) / 2;
          jxx += w * ix * ix; jyy += w * iy * iy; jxy += w * ix * iy;
          const energy = w * (ix * ix + iy * iy);
          if (energy > 0) {
            const theta = ((Math.atan2(iy, ix) * 180) / Math.PI + 360) % 180;
            histogram[Math.min(HISTOGRAM_BINS - 1, Math.floor(theta / (180 / HISTOGRAM_BINS)))]! += energy;
          }
        }
      }
      const trace = jxx + jyy;
      coherences.push(trace > 0 ? Math.sqrt((jxx - jyy) ** 2 + 4 * jxy * jxy) / trace : 0);
      // The gradients' direction; the streaks run at right angles to it.
      const gradient = (0.5 * Math.atan2(2 * jxy, jxx - jyy) * 180) / Math.PI;
      angles.push((((gradient + 90) % 180) + 180) % 180);
    }
  }
  const coherence = [...coherences].sort((a, b) => a - b)[Math.floor((coherences.length - 1) / 2)]!;
  const { median, spread } = orientationMedian(angles);

  // Twin orthogonal peaks: the circularly smoothed histogram's peak and the highest bin within 10° of 90° from it.
  const smooth = Array.from({ length: HISTOGRAM_BINS }, (_, b) => (histogram[(b + HISTOGRAM_BINS - 1) % HISTOGRAM_BINS]! + 2 * histogram[b]! + histogram[(b + 1) % HISTOGRAM_BINS]!) / 4);
  let peak = 0;
  for (let b = 1; b < HISTOGRAM_BINS; b++) if (smooth[b]! > smooth[peak]!) peak = b;
  const half = HISTOGRAM_BINS / 2;
  let other = 0;
  for (let d = -2; d <= 2; d++) other = Math.max(other, smooth[(peak + half + d + HISTOGRAM_BINS) % HISTOGRAM_BINS]!);
  const weave = smooth[peak]! > 0 && other >= GRAIN_WEAVE_PEAK_SHARE * smooth[peak]!;

  const accepted = coherence >= GRAIN_MIN_COHERENCE && spread <= GRAIN_MAX_SPREAD_DEG && !weave;
  return { angle: accepted ? round1(median) % 180 : null, coherence: round3(coherence), spread: round1(spread), weave };
}

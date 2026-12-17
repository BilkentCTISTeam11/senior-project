/**
 * OC-10a part 6, D5 `PATTERN_DIRECTION`, `PATTERN_SCALE` and `PATTERN_SEAM` — the tile as it is put on the model against the patch of
 * the photo it was cut from. Both are read as pixels; nothing the model said about the pattern is used, and the
 * model's own `quarterTurn` is taken as given (this check catches what our code does to a pattern, not that choice).
 *
 * Direction: the structure tensor of each image after slow light is taken out. It gives the direction the pattern's
 * lines run in and how much of the pattern runs that way (coherence, 0 to 1). The tile is read in its four quarters:
 * a tile made of mirror images keeps a slanted pattern's direction in two quarters and reverses it in the other two,
 * which is what drew an X on the owner's plain linen.
 *
 * Scale: the tile's repeat against the patch's stated width, and the pattern's own period in metres in the tile
 * against the same in the patch.
 *
 * Seam: the step across the tile's middle lines and across its edges as they meet when it repeats, against the steps
 * the patch itself has. A line the product does not have is our code's, as a mirrored tile is.
 */
import sharp from 'sharp';
import type { DecodedPhoto } from '../photos.js';
import { SWATCH_TILE_PX, swatchSquare } from '../swatch.js';

export interface GreyImage {
  /** Row by row, any range. */
  data: Float32Array;
  width: number;
  height: number;
}

/**
 * Below this coherence a pattern has no direction to check (plain cloth, noise, a weave that runs both ways alike).
 * No measurement behind it: noise reads about 0.02 and clean stripes above 0.9 in this package's fixtures.
 */
export const DIRECTION_MIN_COHERENCE = 0.2;
/** A tile whose patch has no direction is said to have one only at twice that coherence, so that the two never flip-flop on the threshold. */
export const DIRECTION_INVENTED_COHERENCE = 2 * DIRECTION_MIN_COHERENCE;
/**
 * The tile's direction may differ from the patch's by this, degrees. No measurement behind it. A mirrored tile turns a
 * pattern slanted by a degrees by 2a, so slants from 8 degrees up are caught; resampling and JPEG move it by a degree or two.
 */
export const DIRECTION_TOLERANCE_DEG = 15;
/** The tile's repeat may differ from the stated width by this share, plus half a millimetre (the build's report rounds the repeat to a millimetre). Our own arithmetic checked a second way: exact but for rounding. */
export const REPEAT_TOLERANCE = 0.01;
export const REPEAT_ROUNDING = 0.0006;
/** The pattern's period in the tile may differ from the patch's by this share. No measurement behind it. */
export const PERIOD_TOLERANCE = 0.15;
/** A period is one only when the pattern, shifted by it, matches itself this well (autocorrelation, 0 to 1). No measurement behind it. */
export const PERIOD_MIN_MATCH = 0.3;

/**
 * A tile that matches its own mirror image this well (correlation across its middle, 0 to 1) is made of mirror images,
 * when its patch matches its own no better than `MIRROR_PATCH_MOST`. A tile of mirror images reads 0.97 and more
 * after JPEG in this package's fixtures and a wrapped tile of a slanted pattern about 0; no measurement on products.
 */
export const MIRROR_TILE_LEAST = 0.9;
export const MIRROR_PATCH_MOST = 0.6;

/**
 * A period is read only when the image holds at least this many of them across: from three or four repeats the
 * first match of a pattern with itself is off by a quarter either way (the owner's rope, three strands across its
 * patch, read 5.0 mm in the patch and 6.3 mm in its tile). Not measured beyond that.
 */
export const PERIOD_REPEATS_LEAST = 6;

/** An RGB (or grey) raster as luma. */
export function greyOf(data: Uint8Array, width: number, height: number, channels: number): GreyImage {
  const out = new Float32Array(width * height);
  for (let i = 0; i < out.length; i++) {
    out[i] = channels >= 3 ? 0.299 * data[i * channels]! + 0.587 * data[i * channels + 1]! + 0.114 * data[i * channels + 2]! : data[i * channels]!;
  }
  return { data: out, width, height };
}

/** The image without what changes slowly across it (light, a soft shadow): each pixel less the mean of a box round it. */
export function withoutSlowLight(image: GreyImage, radius = Math.max(4, Math.round(Math.min(image.width, image.height) / 8))): GreyImage {
  const { width: w, height: h } = image;
  // Summed-area table.
  const sums = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += image.data[y * w + x]!;
      sums[(y + 1) * (w + 1) + x + 1] = sums[y * (w + 1) + x + 1]! + row;
    }
  }
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const [y0, y1] = [Math.max(0, y - radius), Math.min(h, y + radius + 1)];
    for (let x = 0; x < w; x++) {
      const [x0, x1] = [Math.max(0, x - radius), Math.min(w, x + radius + 1)];
      const total = sums[y1 * (w + 1) + x1]! - sums[y0 * (w + 1) + x1]! - sums[y1 * (w + 1) + x0]! + sums[y0 * (w + 1) + x0]!;
      out[y * w + x] = image.data[y * w + x]! - total / ((x1 - x0) * (y1 - y0));
    }
  }
  return { data: out, width: w, height: h };
}

export interface Direction {
  /** The direction the pattern's lines run in, degrees from the image's right towards its bottom, 0 up to 180. */
  deg: number;
  /** 0: no direction at all. 1: every edge runs one way. */
  coherence: number;
}

/** The dominant direction in a rectangle of an image (left, top, right, bottom in pixels; the whole image by default). */
export function directionOf(image: GreyImage, rect: readonly [number, number, number, number] = [0, 0, image.width, image.height]): Direction {
  const { data, width: w } = image;
  let [xx, yy, xy] = [0, 0, 0];
  for (let y = Math.max(1, rect[1]); y < Math.min(image.height - 1, rect[3]); y++) {
    for (let x = Math.max(1, rect[0]); x < Math.min(w - 1, rect[2]); x++) {
      const at = y * w + x;
      // Sobel.
      const gx = data[at - w + 1]! + 2 * data[at + 1]! + data[at + w + 1]! - data[at - w - 1]! - 2 * data[at - 1]! - data[at + w - 1]!;
      const gy = data[at + w - 1]! + 2 * data[at + w]! + data[at + w + 1]! - data[at - w - 1]! - 2 * data[at - w]! - data[at - w + 1]!;
      xx += gx * gx;
      yy += gy * gy;
      xy += gx * gy;
    }
  }
  const total = xx + yy;
  if (!(total > 0)) return { deg: 0, coherence: 0 };
  // The gradient's direction; the lines run square to it.
  const across = 0.5 * Math.atan2(2 * xy, xx - yy);
  const deg = (((across * 180) / Math.PI + 90) % 180 + 180) % 180;
  return { deg, coherence: Math.hypot(xx - yy, 2 * xy) / total };
}

/** The angle between two directions of lines, degrees, 0 to 90. */
export const directionApart = (a: number, b: number): number => {
  const d = Math.abs(a - b) % 180;
  return Math.min(d, 180 - d);
};

/**
 * The period of a pattern whose lines run at `deg`: the image is summed along its lines into one profile across them,
 * and the first shift at which that profile matches itself best is the period, in pixels. Null when it never matches
 * itself well (`PERIOD_MIN_MATCH`) or the image holds fewer than `PERIOD_REPEATS_LEAST` of them: plain cloth, noise,
 * a few broad bands.
 */
export function periodOf(image: GreyImage, deg: number): number | null {
  const { data, width: w, height: h } = image;
  const across = ((deg - 90) * Math.PI) / 180;
  const [cx, cy] = [Math.cos(across), Math.sin(across)];
  const corners = [0, (w - 1) * cx, (h - 1) * cy, (w - 1) * cx + (h - 1) * cy];
  const low = Math.min(...corners);
  const bins = Math.ceil(Math.max(...corners) - low) + 1;
  const sum = new Float64Array(bins);
  const count = new Float64Array(bins);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const bin = Math.round(x * cx + y * cy - low);
      sum[bin] = sum[bin]! + data[y * w + x]!;
      count[bin] = count[bin]! + 1;
    }
  }
  // Bins near the ends of a slanted profile hold few pixels: only those with at least a third of the fullest are read.
  const full = Math.max(...count);
  const profile: number[] = [];
  for (let i = 0; i < bins; i++) if (count[i]! >= full / 3) profile.push(sum[i]! / count[i]!);
  const n = profile.length;
  if (n < 16) return null;
  const mean = profile.reduce((a, b) => a + b, 0) / n;
  const match = (lag: number) => {
    let [top, a, b] = [0, 0, 0];
    for (let i = 0; i + lag < n; i++) {
      const [p, q] = [profile[i]! - mean, profile[i + lag]! - mean];
      top += p * q;
      a += p * p;
      b += q * q;
    }
    return a > 0 && b > 0 ? top / Math.sqrt(a * b) : 0;
  };
  const most = Math.floor(n / PERIOD_REPEATS_LEAST);
  const values = Array.from({ length: most + 1 }, (_, lag) => match(lag));
  let lag = 1;
  while (lag <= most && values[lag]! > 0) lag += 1;
  for (; lag < most; lag++) {
    if (values[lag]! >= PERIOD_MIN_MATCH && values[lag]! >= values[lag - 1]! && values[lag]! >= values[lag + 1]!) {
      // The peak between samples, by a parabola through three.
      const [a, b, c] = [values[lag - 1]!, values[lag]!, values[lag + 1]!];
      const bend = a - 2 * b + c;
      return lag + (bend < 0 ? (0.5 * (a - c)) / bend : 0);
    }
  }
  return null;
}

/**
 * How well an image matches its own mirror image: the correlation of each pixel with the one across the image's
 * upright middle line (`flop`) and across its level one (`flip`). 1 for a tile made of mirror images; 0 for an image
 * without contrast.
 */
export function mirrorMatch(image: GreyImage): { flop: number; flip: number } {
  const { data, width: w, height: h } = image;
  let mean = 0;
  for (let i = 0; i < data.length; i++) mean += data[i]! / data.length;
  let [flop, flip, own] = [0, 0, 0];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const value = data[y * w + x]! - mean;
      own += value * value;
      flop += value * (data[y * w + (w - 1 - x)]! - mean);
      flip += value * (data[(h - 1 - y) * w + x]! - mean);
    }
  }
  return own > 1e-6 * data.length ? { flop: flop / own, flip: flip / own } : { flop: 0, flip: 0 };
}

/** A seam is looked for in stretches of this many pixels along a line: the old tile's seam showed only near the tile's edges. */
export const SEAM_STRETCH = 16;
/** The neighbours a step is compared with: this many pixels on each side of the line. */
export const SEAM_BESIDE = 8;
/**
 * A tile has a seam when the hardest step across its middle lines or its edges (where one repeat meets the next),
 * taken as a ratio to the steps between the neighbours beside it, is more than this many times the hardest such
 * ratio anywhere in the patch (a pattern has hard steps of its own: the edge of a stripe, the gap between two
 * strands). In this package's fixtures and on the owner's chair a tile without a seam reads 0.4 to 1.35 times its
 * patch, and the tiles made before 2026-11-15 that showed one read 2.8 to 32 times (the owner's rope 6.8). The
 * number sits between the two; it is not measured on other products.
 */
export const SEAM_TIMES_PATCH_MOST = 2;
/** A step under this many grey levels (of 255) is no seam whatever its ratio: on a nearly plain tile a step of one level is many times its neighbours'. About 1 % of the range; no measurement behind it. */
export const SEAM_STEP_LEAST = 3;

export interface Seam {
  /** The largest ratio of the step across a line to the step between ordinary neighbours in the same stretch. */
  ratio: number;
  /** Where: the tile's upright or level middle line, or its upright or level edge (the last column against the first, the last row against the first). */
  line: 'MID_UPRIGHT' | 'MID_LEVEL' | 'EDGE_UPRIGHT' | 'EDGE_LEVEL';
  /** Grey levels (0-255): the step across the line there, and the step between ordinary neighbours there. */
  step: number;
  usual: number;
}

/**
 * The hardest step across lines of an image. `lines` says which: `TILE` reads the two middle lines and the two edges
 * as they meet when the image repeats (where a tile can carry a seam); `ALL` reads every fourth line down and across
 * the image (what the pattern itself does, anywhere). Each line is read in stretches of `SEAM_STRETCH` pixels; a
 * stretch's step is compared with the steps between the neighbours just beside the line, in the same stretch.
 */
export function seamOf(image: GreyImage, lines: 'TILE' | 'ALL'): Seam {
  const { data, width: w, height: h } = image;
  let worst: Seam = { ratio: 0, line: 'MID_UPRIGHT', step: 0, usual: 0 };
  // `upright`: the line runs down the image between column `a` and column `b`; otherwise across it between two rows.
  const read = (line: Seam['line'], upright: boolean, a: number, b: number) => {
    const along = upright ? h : w;
    const across = upright ? w : h;
    const at = (i: number, j: number) => (upright ? data[i * w + j]! : data[j * w + i]!);
    for (let from = 0; from + SEAM_STRETCH <= along; from += SEAM_STRETCH) {
      let [step, usual] = [0, 0];
      for (let i = from; i < from + SEAM_STRETCH; i++) {
        step += Math.abs(at(i, a) - at(i, b)) / SEAM_STRETCH;
        // The steps between the neighbours just beside the line, `SEAM_BESIDE` on each side of it.
        for (let k = 1; k <= SEAM_BESIDE; k++) {
          const [left, right] = [(a - k + across) % across, (b + k) % across];
          usual += (Math.abs(at(i, left) - at(i, (left + 1) % across)) + Math.abs(at(i, right) - at(i, (right - 1 + across) % across))) / (2 * SEAM_BESIDE * SEAM_STRETCH);
        }
      }
      // A stretch with no contrast at all has no seam to show: half a grey level is the least "usual" step.
      const ratio = step / Math.max(usual, 0.5);
      if (ratio > worst.ratio) worst = { ratio, line, step, usual };
    }
  };
  if (lines === 'ALL') {
    // Clear of the image's own edges, which do not meet anything.
    for (let x = SEAM_BESIDE + 4; x < w - SEAM_BESIDE - 1; x += 4) read('MID_UPRIGHT', true, x - 1, x);
    for (let y = SEAM_BESIDE + 4; y < h - SEAM_BESIDE - 1; y += 4) read('MID_LEVEL', false, y - 1, y);
    return worst;
  }
  read('MID_UPRIGHT', true, Math.floor(w / 2) - 1, Math.floor(w / 2));
  read('MID_LEVEL', false, Math.floor(h / 2) - 1, Math.floor(h / 2));
  read('EDGE_UPRIGHT', true, w - 1, 0);
  read('EDGE_LEVEL', false, h - 1, 0);
  return worst;
}

export interface PatternSeamResult {
  /** `SEAM`: a line of the tile carries a step the patch does not have. */
  outcome: 'NONE' | 'SEAM';
  /** Two decimals; grey levels one decimal. */
  ratio: number;
  line: Seam['line'];
  stepGrey: number;
  usualGrey: number;
  /** The largest such ratio anywhere in the patch. */
  patchRatio: number;
  /** `ratio` over `patchRatio` (over 1 when the patch has less), two decimals: what `timesMost` is held against. */
  timesPatch: number;
  timesMost: number;
  stepLeast: number;
}

export type DirectionOutcome =
  /** Every quarter of the tile runs the way the patch does, and the tile is no mirror image of itself. */
  | 'KEPT'
  /** The tile is made of mirror images and the patch is not one: a symmetry the product does not have. */
  | 'MIRRORED'
  /** A quarter of the tile runs another way than the patch. */
  | 'TURNED'
  /** The patch has no direction and the tile has one. */
  | 'INVENTED'
  /** The patch has no direction, and neither has the tile: nothing to check. */
  | 'NO_DIRECTION'
  /** The patch runs different ways in its own quarters (or in some and not in others): there is no one direction to hold the tile to. */
  | 'MIXED'
  /** The patch has a direction and a quarter of the tile has too little pattern left to read one. */
  | 'FAINT';

export interface PatternDirectionResult {
  outcome: DirectionOutcome;
  /** Degrees, one decimal; coherence, two. `expectedDeg` is the patch's direction, a quarter turn added when the tile was turned. */
  patchDeg: number;
  patchCoherence: number;
  expectedDeg: number;
  /** The tile's quarters: top left, top right, bottom left, bottom right. */
  tileDeg: [number, number, number, number];
  tileCoherence: [number, number, number, number];
  /** The largest angle between a quarter of the tile and the expected direction. */
  worstDeg: number;
  toleranceDeg: number;
  /** How well the tile and the patch match their own mirror images, two decimals: across the upright middle line, across the level one. */
  tileMirror: [number, number];
  patchMirror: [number, number];
}

export type ScaleOutcome =
  /** The repeat is the stated width, and the pattern's period (when it has one) is the same in tile and patch. */
  | 'KEPT'
  /** The tile's repeat is not what the patch's stated width gives. */
  | 'REPEAT_DIFFERS'
  /** The pattern's period in metres differs between tile and patch. */
  | 'PERIOD_DIFFERS';

export interface PatternScaleResult {
  outcome: ScaleOutcome;
  /** Millimetres, one decimal. */
  repeatMm: number;
  expectedRepeatMm: number;
  /** The pattern's period on the product, mm, as the patch and as the tile show it; null where the pattern has no period that can be read. */
  patchPeriodMm: number | null;
  tilePeriodMm: number | null;
}

export interface PatternInput {
  /** The square of the photo the tile was cut from, at `SWATCH_TILE_PX` a side (`swatchPatchGrey`). */
  patch: GreyImage;
  /** The tile as it is in the model (`tileGrey`). */
  tile: GreyImage;
  quarterTurn: boolean;
  /** Metres the patch's square measures across on the product: the stated width times the square's share of the patch's width. */
  squareWidth: number;
  /** Metres one repeat of the tile covers on the model. */
  repeat: number;
}

const round1 = (value: number) => Math.round(value * 10) / 10;
const round2 = (value: number) => Math.round(value * 100) / 100;
const quarters = (image: GreyImage): [number, number, number, number][] => {
  const [mx, my] = [Math.floor(image.width / 2), Math.floor(image.height / 2)];
  return [[0, 0, mx, my], [mx, 0, image.width, my], [0, my, mx, image.height], [mx, my, image.width, image.height]];
};

/** `PATTERN_DIRECTION`, `PATTERN_SCALE` and `PATTERN_SEAM` of one material's tile. */
export function checkPattern(input: PatternInput): { direction: PatternDirectionResult; scale: PatternScaleResult; seam: PatternSeamResult } {
  const patch = withoutSlowLight(input.patch);
  const tile = withoutSlowLight(input.tile);
  const whole = directionOf(patch);
  const expected = (whole.deg + (input.quarterTurn ? 90 : 0)) % 180;
  const patchQuarters = quarters(patch).map((rect) => directionOf(patch, rect));
  const tileQuarters = quarters(tile).map((rect) => directionOf(tile, rect));
  const apart = tileQuarters.map((q) => directionApart(q.deg, expected));
  const hasDirection = whole.coherence >= DIRECTION_MIN_COHERENCE;
  const tileMirror = mirrorMatch(tile);
  // A tile that was turned a quarter shows the patch's upright middle line as its level one.
  const upright = mirrorMatch(patch);
  const patchMirror = input.quarterTurn ? { flop: upright.flip, flip: upright.flop } : upright;
  const mirrored = (['flop', 'flip'] as const).some((axis) => tileMirror[axis] >= MIRROR_TILE_LEAST && patchMirror[axis] <= MIRROR_PATCH_MOST);
  let outcome: DirectionOutcome;
  if (mirrored) outcome = 'MIRRORED';
  else if (!hasDirection) {
    // No one direction over the whole patch: either it has none anywhere, or its quarters run different ways.
    if (patchQuarters.some((q) => q.coherence >= DIRECTION_MIN_COHERENCE)) outcome = 'MIXED';
    else outcome = tileQuarters.some((q) => q.coherence >= DIRECTION_INVENTED_COHERENCE) ? 'INVENTED' : 'NO_DIRECTION';
  } else if (patchQuarters.some((q) => q.coherence < DIRECTION_MIN_COHERENCE / 2 || directionApart(q.deg, whole.deg) > DIRECTION_TOLERANCE_DEG / 2)) outcome = 'MIXED';
  else if (tileQuarters.some((q, i) => q.coherence >= DIRECTION_MIN_COHERENCE / 2 && apart[i]! > DIRECTION_TOLERANCE_DEG)) outcome = 'TURNED';
  else if (tileQuarters.some((q) => q.coherence < DIRECTION_MIN_COHERENCE / 2)) outcome = 'FAINT';
  else outcome = 'KEPT';
  const direction: PatternDirectionResult = {
    outcome,
    patchDeg: round1(whole.deg),
    patchCoherence: round2(whole.coherence),
    expectedDeg: round1(expected),
    tileDeg: tileQuarters.map((q) => round1(q.deg)) as [number, number, number, number],
    tileCoherence: tileQuarters.map((q) => round2(q.coherence)) as [number, number, number, number],
    worstDeg: round1(Math.max(...apart)),
    toleranceDeg: DIRECTION_TOLERANCE_DEG,
    tileMirror: [round2(tileMirror.flop), round2(tileMirror.flip)],
    patchMirror: [round2(patchMirror.flop), round2(patchMirror.flip)],
  };

  // The tile holds the square once across for every `SWATCH_TILE_PX` of its own width (a tile of mirror images: twice).
  const expectedRepeat = input.squareWidth * (input.tile.width / SWATCH_TILE_PX);
  let patchPeriod: number | null = null;
  let tilePeriod: number | null = null;
  if (hasDirection && outcome !== 'MIXED') {
    const inPatch = periodOf(patch, whole.deg);
    // The tile's period is read in its first square, where a tile of mirror images still shows the patch as it was.
    const side = Math.min(SWATCH_TILE_PX, tile.width, tile.height);
    const corner: GreyImage = { width: side, height: side, data: new Float32Array(side * side) };
    for (let y = 0; y < side; y++) corner.data.set(tile.data.subarray(y * tile.width, y * tile.width + side), y * side);
    const inTile = periodOf(corner, directionOf(corner).deg);
    if (inPatch !== null) patchPeriod = (inPatch * input.squareWidth) / input.patch.width;
    if (inTile !== null) tilePeriod = (inTile * input.repeat) / input.tile.width;
  }
  let scaleOutcome: ScaleOutcome = 'KEPT';
  if (Math.abs(input.repeat - expectedRepeat) > REPEAT_ROUNDING + REPEAT_TOLERANCE * expectedRepeat) scaleOutcome = 'REPEAT_DIFFERS';
  else if (patchPeriod !== null && tilePeriod !== null && Math.abs(tilePeriod / patchPeriod - 1) > PERIOD_TOLERANCE) scaleOutcome = 'PERIOD_DIFFERS';
  const scale: PatternScaleResult = {
    outcome: scaleOutcome,
    repeatMm: round1(input.repeat * 1000),
    expectedRepeatMm: round1(expectedRepeat * 1000),
    patchPeriodMm: patchPeriod === null ? null : round1(patchPeriod * 1000),
    tilePeriodMm: tilePeriod === null ? null : round1(tilePeriod * 1000),
  };
  // Seams are read on the images as they are: taking slow light out would smear a step.
  const inTile = seamOf(input.tile, 'TILE');
  const inPatch = seamOf(input.patch, 'ALL');
  const timesPatch = inTile.ratio / Math.max(1, inPatch.ratio);
  const seam: PatternSeamResult = {
    outcome: timesPatch > SEAM_TIMES_PATCH_MOST && inTile.step >= SEAM_STEP_LEAST ? 'SEAM' : 'NONE',
    ratio: round2(inTile.ratio),
    line: inTile.line,
    stepGrey: round1(inTile.step),
    usualGrey: round1(inTile.usual),
    patchRatio: round2(inPatch.ratio),
    timesPatch: round2(timesPatch),
    timesMost: SEAM_TIMES_PATCH_MOST,
    stepLeast: SEAM_STEP_LEAST,
  };
  return { direction, scale, seam };
}

/**
 * The square of a photo that a material's tile is cut from, as the build cuts it (`swatchSquare`), at
 * `SWATCH_TILE_PX` a side, and what it measures across on the product. Null when the patch is too small for a tile.
 */
export async function swatchPatchGrey(photo: DecodedPhoto, rect: readonly [number, number, number, number], width: number): Promise<{ patch: GreyImage; squareWidth: number } | null> {
  if (photo.channels !== 3) return null;
  const square = swatchSquare(photo.width, photo.height, rect);
  if (!square) return null;
  const pixels = await sharp(photo.data, { raw: { width: photo.width, height: photo.height, channels: 3 } })
    .extract({ left: square.left, top: square.top, width: square.side, height: square.side })
    .resize(SWATCH_TILE_PX, SWATCH_TILE_PX)
    .raw()
    .toBuffer();
  return { patch: greyOf(pixels, SWATCH_TILE_PX, SWATCH_TILE_PX, 3), squareWidth: width * (square.side / square.patchWidth) };
}

/** A tile (JPEG, PNG or WebP bytes) as luma. */
export async function tileGrey(tile: Uint8Array): Promise<GreyImage> {
  const { data, info } = await sharp(tile).removeAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  return greyOf(data, info.width, info.height, info.channels);
}

/** The tiles in a GLB written by `blueprintGlb`, by the index of their material in the blueprint (the image `swatch-<index>`). */
export function glbSwatchTiles(glb: Uint8Array): Map<number, Uint8Array> {
  const bytes = Buffer.from(glb.buffer, glb.byteOffset, glb.byteLength);
  const out = new Map<number, Uint8Array>();
  if (bytes.length < 20 || bytes.readUInt32LE(0) !== 0x46546c67) return out;
  const jsonLength = bytes.readUInt32LE(12);
  const json = JSON.parse(bytes.toString('utf8', 20, 20 + jsonLength)) as { images?: { name?: string; bufferView?: number }[]; bufferViews?: { byteOffset?: number; byteLength: number }[] };
  const binAt = 20 + jsonLength + 8;
  for (const image of json.images ?? []) {
    const found = /^swatch-(\d+)$/.exec(image.name ?? '');
    const view = image.bufferView === undefined ? undefined : json.bufferViews?.[image.bufferView];
    if (!found || !view) continue;
    const start = binAt + (view.byteOffset ?? 0);
    out.set(Number(found[1]), bytes.subarray(start, start + view.byteLength));
  }
  return out;
}

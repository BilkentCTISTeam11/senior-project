/**
 * OC-35 (finish `f4`, `sc-5g`): the pattern of a cloth or a leather (threads, ribs, pile, grain) taken from the product's own photo.
 *
 *  - `findPattern` (the pick): where a photo shows the material best: a box, its scale and the pattern's strength. Numbers only.
 *  - `patternTile` (the finish): that box as a seamless square of the pattern, ln light, free of light, shade, folds and brushed patches.
 *  - `patternRatio`, `patternNormal`: what the tint and the relief are made of.
 *
 * Pure apart from `sharp`, seeded and deterministic. A photo's light is not a pattern: everything wider than `PATTERN_LOW_MM` is taken off, and of
 * the photo's colour nothing is used (a phone's colour at the size of a thread is noise); the tint's target gives it.
 */
import sharp from 'sharp';
import { jpegOf, linearToLabExact, SRGB8_TO_LINEAR, yOf, type LinearImage } from './material-tint';
import { COLOUR_REGION_CLIP_LEVEL, type SwatchRegion } from './swatch-tile';

export interface PatternBox { x0: number; y0: number; x1: number; y1: number }
/** Where a material's pattern is: the photo, a box on it, millimetres a pixel there, and the pattern's strength (sd of ln Y). */
export interface PhotoPattern extends PatternBox { v: 1; photo: number; mm: number; strength: number }
/** Why a material keeps its row's pattern. */
export const PATTERN_OFF = ['NO_BOX', 'NO_SCALE', 'COARSE', 'CLOSE', 'LIMIT', 'NO_WINDOW', 'WEAK', 'DARK', 'BLURRED', 'COLOURED', 'STROKED', 'FAILED'] as const;
export type PatternOff = (typeof PATTERN_OFF)[number];
export type PatternKind = 'pile' | 'woven' | 'leather';
/** What a pick stores: a place on a photo, or a leather's drawn grain (`evenGrain`). */
export type PickPattern = (PhotoPattern & { kind: PatternKind }) | { v: 1; kind: 'leather'; even: true };
/** A pattern as the finish gets it: with its photo's bytes. */
export interface FinishPattern { pick: PickPattern; photo?: Uint8Array }

/** A stored pattern read back; null when it does not read. */
export function pickPatternOf(value: unknown): PickPattern | null {
  if (typeof value !== 'object' || value === null) return null;
  const p = value as Record<string, unknown>;
  const whole = (v: unknown, from: number, to: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= from && v <= to;
  if (p.v !== 1) return null;
  if (p.kind === 'leather' && p.even === true) return { v: 1, kind: 'leather', even: true };
  if (p.kind !== 'pile' && p.kind !== 'woven' && p.kind !== 'leather') return null;
  const { photo, x0, y0, x1, y1, mm, strength } = p;
  if (!whole(photo, 0, 63) || !whole(x0, 0, 8192) || !whole(y0, 0, 8192) || !whole(x1, 0, 8192) || !whole(y1, 0, 8192)) return null;
  if (![x1 - x0, y1 - y0].every((side) => side >= PATTERN_WINDOW[0] && side <= PATTERN_WINDOW[1])) return null;
  if (typeof mm !== 'number' || !(mm >= PATTERN_MIN_MM) || mm > PATTERN_MAX_MM || typeof strength !== 'number' || !Number.isFinite(strength)) return null;
  return { v: 1, kind: p.kind, photo, x0, y0, x1, y1, mm, strength };
}

/** The tile's edge (px), at the photo's own scale. */
export const PATTERN_EDGE = 1024;
const PATTERN_NORMAL_QUALITY = 88;
/** Wider than this (sigma, mm) is light, shade or a fold; on a pile also a brushed stroke, which is narrower. */
export const PATTERN_LOW_MM: Readonly<Record<PatternKind, number>> = { pile: 6.5, woven: 9, leather: 9 };
/** A pixel wider than this shows no thread. */
export const PATTERN_MAX_MM = 1.6;
/** … and with a finer one the square would be no wider than a library's, its repeat as plain, and the reading slow. */
export const PATTERN_MIN_MM = 0.3;
/** Under this strength there is nothing to see. */
export const PATTERN_MIN = 0.035;
/** The finest detail of a photo over the next coarser one: sharp ones read 1.4 to 2, ones blurred by 1.5 px under 0.8. A cloth of wide
 * threads reads lower than a fine one and may fail too: it then keeps its row. */
export const PATTERN_MIN_SHARP = 0.9;
/** … and a darker surface than this has only the camera's noise. */
export const PATTERN_DARK_L = 15;
/** Two colours of thread or a printed figure cannot be told by lightness alone: the row stays. A pile's hue moves with its strokes. */
export const PATTERN_MAX_HUES: Readonly<Record<PatternKind, number>> = { pile: 0.12, woven: 0.05, leather: 0.05 };
const HUE_MM = 3;
/** A brushed pile has the edges of its strokes at 2 to 9 mm; with more there than this, against its threads (energy), they would show all over the product. */
const PILE_STROKES_MAX = 0.32;
const CELL = 32;
/** The sides a window may have (px, whole cells). */
export const PATTERN_WINDOW: readonly [number, number] = [128, 480];
/** A cell of the same cloth is at most this many times stronger or weaker (energy) than the box. */
const SAME_STRENGTH = 4;
/** Cells of the same thing: (a*, b*) / (L* + 16) and L* about the seed's. */
const SAME_HUE = 0.07;
const SAME_L = 25;
const CLIPPED_MAX = 0.02;
/** Straightening: streaks this clear are set upright. */
const STREAK_COHERENCE = 0.25;
const STREAK_MM = 12;
/** … when they lean no more than this (tan 25 degrees): a twill or a herringbone leans by design. */
const STREAK_MAX_LEAN = 0.466;
const BLOCK = 96;
const TRIES = 80;
const CALM_SHARE: Readonly<Record<PatternKind, number>> = { pile: 0.2, woven: 0.4, leather: 0.4 };
/** How much of the pattern is colour, and the slope (rms) of the relief it makes. */
const COLOUR_SHARE: Readonly<Record<PatternKind, number>> = { pile: 1, woven: 1.1, leather: 0.2 };
const slopeOf = (kind: PatternKind, strength: number): number => (kind === 'pile' ? 0.12 : kind === 'leather' ? 0.08 : Math.min(0.25, Math.max(0.1, 2 * strength)));
const RELIEF_LOW_MM = 6;

interface Plane { data: Float32Array; width: number; height: number }

/** A Gaussian blur; the edge is mirrored, or goes round (`torus`). */
function blur({ data, width, height }: Plane, sigma: number, torus = false): Plane {
  const r = Math.max(1, Math.ceil(3 * sigma));
  const kernel = Float32Array.from({ length: 2 * r + 1 }, (_v, i) => Math.exp(-((i - r) ** 2) / (2 * sigma * sigma)));
  const sum = kernel.reduce((a, b) => a + b, 0);
  for (let i = 0; i < kernel.length; i++) kernel[i]! /= sum;
  const pass = (from: Float32Array, n: number, lines: number, step: number, next: number): Float32Array => {
    const out = new Float32Array(from.length), line = new Float32Array(n + 2 * r);
    const at = Int32Array.from({ length: n + 2 * r }, (_v, i) => {
      let k = i - r;
      if (torus) return ((k % n) + n) % n;
      const round = 2 * n;
      k = ((k % round) + round) % round;
      return k < n ? k : round - 1 - k;
    });
    for (let l = 0; l < lines; l++) {
      const o = l * next;
      for (let i = 0; i < line.length; i++) line[i] = from[o + at[i]! * step]!;
      for (let i = 0; i < n; i++) { let v = 0; for (let k = 0; k < kernel.length; k++) v += kernel[k]! * line[i + k]!; out[o + i * step] = v; }
    }
    return out;
  };
  return { data: pass(pass(data, width, height, 1, width), height, width, width, 1), width, height };
}

const map2 = (a: Plane, b: Plane, f: (x: number, y: number) => number): Plane => ({ data: a.data.map((v, i) => f(v, b.data[i]!)), width: a.width, height: a.height });
const median = (values: ArrayLike<number>): number => { const s = Float64Array.from(values).sort(); return s.length === 0 ? 0 : (s[(s.length - 1) >> 1]! + s[s.length >> 1]!) / 2; };
const rms = (p: Plane): number => { let s = 0; for (const v of p.data) s += v * v; return Math.sqrt(s / Math.max(1, p.data.length)); };

/** ln Y of RGB pixels. */
function lightOfRgb(rgb: Uint8Array, width: number, height: number): Plane {
  const data = new Float32Array(width * height);
  for (let p = 0; p < data.length; p++) data[p] = Math.log(Math.max(1e-3, yOf(SRGB8_TO_LINEAR[rgb[p * 3]!]!, SRGB8_TO_LINEAR[rgb[p * 3 + 1]!]!, SRGB8_TO_LINEAR[rgb[p * 3 + 2]!]!)));
  return { data, width, height };
}

/** The pattern of ln light: without what is wide, one strength all over, outliers cut. */
export function patternOf(light: Plane, mm: number, kind: PatternKind): { pattern: Plane; strength: number } {
  const sigma = PATTERN_LOW_MM[kind] / mm;
  const d = map2(light, blur(light, sigma), (a, b) => a - b);
  const local = blur({ ...d, data: d.data.map((v) => v * v) }, sigma * 1.5).data.map((v) => Math.sqrt(Math.max(1e-8, v)));
  const strength = median(local);
  const most = (kind === 'pile' ? 2.5 : 3.5) * strength;
  return { pattern: { ...d, data: d.data.map((v, i) => Math.min(most, Math.max(-most, v * Math.min(2, Math.max(0.5, strength / local[i]!))))) }, strength };
}

/** Strength of the finest detail over the next coarser one's. */
function sharpness(d: Plane): number {
  const a = blur(d, 0.7), b = blur(d, 1.4), c = blur(d, 2.8);
  return rms(map2(a, b, (x, y) => x - y)) / Math.max(1e-9, rms(map2(b, c, (x, y) => x - y)));
}

/** The box of a photo and what is round it, as planes. */
interface Cut { rgb: Uint8Array; width: number; height: number; left: number; top: number }
async function cutOf(photo: Uint8Array, box: PatternBox): Promise<Cut | null> {
  const meta = await sharp(photo).metadata(), W = meta.width ?? 0, H = meta.height ?? 0;
  // What is grown is a piece of one cushion: at most the box's longer side more, each way.
  const reach = Math.max(box.x1 - box.x0, box.y1 - box.y0, PATTERN_WINDOW[0]);
  const left = Math.max(0, Math.floor(box.x0 - reach)), top = Math.max(0, Math.floor(box.y0 - reach));
  const width = Math.min(W, Math.ceil(box.x1 + reach)) - left, height = Math.min(H, Math.ceil(box.y1 + reach)) - top;
  if (width < PATTERN_WINDOW[0] || height < PATTERN_WINDOW[0]) return null;
  const { data } = await sharp(photo).extract({ left, top, width, height }).removeAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  return { rgb: data, width, height, left, top };
}

export interface PatternPlace { photo: Uint8Array; index: number; mm: number | null; kind: PatternKind; box: SwatchRegion; /** Whether a box lies on the product, where its mask is trusted. */ on?: (box: PatternBox) => boolean }

/** Where round this box the photo shows the pattern best, with a score to compare boxes by; or why it does not. */
export async function findPattern(place: PatternPlace): Promise<{ at: PhotoPattern; score: number } | { off: PatternOff }> {
  const { mm, on, box } = place;
  if (mm === null || !(mm > 0)) return { off: 'NO_SCALE' };
  if (mm > PATTERN_MAX_MM) return { off: 'COARSE' };
  if (mm < PATTERN_MIN_MM) return { off: 'CLOSE' };
  const cut = await cutOf(place.photo, box);
  if (!cut) return { off: 'NO_WINDOW' };
  const { rgb, width: w, height: h } = cut, light = lightOfRgb(rgb, w, h);
  // The detail of each cell: threads, and what is as wide as a wrinkle, a seam or a stroke's edge.
  const at2 = blur(light, 2.2 / mm), fine = map2(blur(light, 0.6), at2, (a, b) => a - b), wide = map2(at2, blur(light, PATTERN_LOW_MM.woven / mm), (a, b) => a - b);
  const cols = Math.floor(w / CELL), rows = Math.floor(h / CELL), n = cols * rows;
  const cell = { l: new Float64Array(n), u: new Float64Array(n), v: new Float64Array(n), clipped: new Float64Array(n), fine: new Float64Array(n), wide: new Float64Array(n) };
  for (let c = 0; c < n; c++) {
    const i = c % cols, j = (c - i) / cols, sum = [0, 0, 0];
    for (let y = j * CELL; y < (j + 1) * CELL; y++) for (let x = i * CELL; x < (i + 1) * CELL; x++) {
      const p = y * w + x, r = rgb[p * 3]!, g = rgb[p * 3 + 1]!, b = rgb[p * 3 + 2]!;
      sum[0]! += SRGB8_TO_LINEAR[r]!; sum[1]! += SRGB8_TO_LINEAR[g]!; sum[2]! += SRGB8_TO_LINEAR[b]!;
      if (Math.max(r, g, b) >= COLOUR_REGION_CLIP_LEVEL) cell.clipped[c]! += 1 / CELL ** 2;
      cell.fine[c]! += fine.data[p]! ** 2 / CELL ** 2; cell.wide[c]! += wide.data[p]! ** 2 / CELL ** 2;
    }
    const lab = linearToLabExact(sum.map((s) => s / CELL ** 2));
    cell.l[c] = lab[0]; cell.u[c] = lab[1] / (lab[0] + 16); cell.v[c] = lab[2] / (lab[0] + 16);
  }
  const boxOf = (i: number, j: number, ww: number, hh: number): PatternBox => ({ x0: cut.left + i * CELL, y0: cut.top + j * CELL, x1: cut.left + (i + ww) * CELL, y1: cut.top + (j + hh) * CELL });
  // The cells whose middle the box holds; a thin box takes the ones its own middle line is on.
  const seeds: number[] = [];
  for (let c = 0; c < n; c++) {
    const b = boxOf(c % cols, Math.floor(c / cols), 1, 1), inside = (from: number, to: number, a: number, z: number): boolean => (z - a >= CELL ? (from + to) / 2 >= a && (from + to) / 2 < z : (a + z) / 2 >= from && (a + z) / 2 < to);
    if (inside(b.x0, b.x1, box.x0, box.x1) && inside(b.y0, b.y1, box.y0, box.y1)) seeds.push(c);
  }
  if (seeds.length === 0) return { off: 'NO_WINDOW' };
  const ref = (of: Float64Array): number => median(seeds.map((c) => of[c]!)), own = { l: ref(cell.l), u: ref(cell.u), v: ref(cell.v), fine: ref(cell.fine) };
  // A grey cloth's colour does not tell it from a wall; its threads do, so the pattern must be as strong as the box's own.
  const same = (c: number): boolean => cell.clipped[c]! <= CLIPPED_MAX && Math.hypot(cell.u[c]! - own.u, cell.v[c]! - own.v) <= SAME_HUE && Math.abs(cell.l[c]! - own.l) <= (place.kind === 'pile' ? SAME_L * 1.5 : SAME_L)
    && cell.fine[c]! >= own.fine / SAME_STRENGTH && cell.fine[c]! <= own.fine * SAME_STRENGTH && (!on || on(boxOf(c % cols, Math.floor(c / cols), 1, 1)));
  // The agent's own box is the material even where a stroke or a gloss pales it.
  const allowed = new Uint8Array(n), queue = seeds.filter((c) => cell.clipped[c]! <= CLIPPED_MAX);
  for (const c of queue) allowed[c] = 1;
  while (queue.length > 0) {
    const c = queue.pop()!, i = c % cols, j = (c - i) / cols;
    for (const [x, y] of [[i - 1, j], [i + 1, j], [i, j - 1], [i, j + 1]] as const) {
      const next = y * cols + x;
      if (x < 0 || y < 0 || x >= cols || y >= rows || allowed[next] || !same(next)) continue;
      allowed[next] = 1; queue.push(next);
    }
  }
  const table = (f: (c: number) => number): Float64Array => {
    const t = new Float64Array((cols + 1) * (rows + 1)), o = cols + 1;
    for (let c = 0; c < n; c++) { const i = c % cols, j = (c - i) / cols; t[(j + 1) * o + i + 1] = (allowed[c] ? f(c) : 0) + t[j * o + i + 1]! + t[(j + 1) * o + i]! - t[j * o + i]!; }
    return t;
  };
  const tables = [table(() => 1), table((c) => cell.fine[c]!), table((c) => cell.fine[c]! ** 2), table((c) => cell.wide[c]!), table((c) => cell.l[c]!), table((c) => cell.l[c]! ** 2)];
  let best: { score: number; box: PatternBox; l: number } | null = null, stroked = false;
  const [least, most] = PATTERN_WINDOW.map((px) => px / CELL) as [number, number];
  for (let hh = least; hh <= Math.min(rows, most); hh++) for (let ww = least; ww <= Math.min(cols, most); ww++) {
    const area = ww * hh, o = cols + 1;
    for (let j = 0; j + hh <= rows; j++) for (let i = 0; i + ww <= cols; i++) {
      const over = (t: Float64Array): number => t[(j + hh) * o + i + ww]! - t[j * o + i + ww]! - t[(j + hh) * o + i]! + t[j * o + i]!;
      if (over(tables[0]!) < area) continue;
      const [m1, s1, m2, l1, s2] = tables.slice(1).map((t) => Math.max(1e-12, over(t) / area)) as [number, number, number, number, number];
      if (place.kind === 'pile' && m2 / m1 > PILE_STROKES_MAX) { stroked = true; continue; }
      // More surface, one strength, no folds or strokes, no change of light, near the camera.
      const score = (place.kind === 'pile' ? 1.2 : 0.6) * Math.log(area) + 0.25 * Math.log(m1) - 0.5 * Math.log(1 + m2 / m1) - Math.sqrt(Math.max(0, s1 - m1 * m1)) / m1 - Math.sqrt(Math.max(0, s2 - l1 * l1)) / (place.kind === 'pile' ? 30 : 10) - 1.5 * Math.log(mm) - (place.kind === 'pile' ? Math.log(m2 / m1) : 0);
      if (!best || score > best.score) best = { score, box: boxOf(i, j, ww, hh), l: l1 };
    }
  }
  if (!best) return { off: stroked ? 'STROKED' : 'NO_WINDOW' };
  if (best.l < PATTERN_DARK_L) return { off: 'DARK' };
  const { x0, y0, x1, y1 } = best.box, patch: Cut = { rgb: new Uint8Array((x1 - x0) * (y1 - y0) * 3), width: x1 - x0, height: y1 - y0, left: x0, top: y0 };
  for (let y = 0; y < patch.height; y++) { const from = ((y0 - cut.top + y) * w + x0 - cut.left) * 3; patch.rgb.set(rgb.subarray(from, from + patch.width * 3), y * patch.width * 3); }
  const { pattern, strength } = patternOf(lightOfRgb(patch.rgb, patch.width, patch.height), mm, place.kind);
  // What eight bits make of an even dark surface is no pattern: a step of one level is 2.2 / level of the light.
  if (strength < Math.max(PATTERN_MIN, 2 / (2.55 * Math.max(1, best.l)))) return { off: 'WEAK' };
  if (hueSpread(patch, mm) > PATTERN_MAX_HUES[place.kind]) return { off: 'COLOURED' };
  if (sharpness(pattern) < PATTERN_MIN_SHARP) return { off: 'BLURRED' };
  return { at: { v: 1, photo: place.index, ...best.box, mm: Math.round(mm * 1000) / 1000, strength: Math.round(strength * 10_000) / 10_000 }, score: best.score };
}

/** How far the colours of a patch lie apart once threads are mixed (3 mm), light aside: a check, a stripe, a coloured tweed. */
function hueSpread({ rgb, width, height }: Cut, mm: number): number {
  const side = Math.max(2, Math.round(HUE_MM / mm)), us: number[] = [], vs: number[] = [];
  for (let y = 0; y + side <= height; y += side) for (let x = 0; x + side <= width; x += side) {
    const sum = [0, 0, 0];
    for (let b = 0; b < side; b++) for (let a = 0; a < side; a++) for (let c = 0; c < 3; c++) sum[c]! += SRGB8_TO_LINEAR[rgb[((y + b) * width + x + a) * 3 + c]!]!;
    const lab = linearToLabExact(sum.map((s) => s / side ** 2));
    us.push(lab[1] / (lab[0] + 16)); vs.push(lab[2] / (lab[0] + 16));
  }
  const sd = (of: number[]): number => { const m = of.reduce((s, v) => s + v, 0) / of.length; return Math.sqrt(of.reduce((s, v) => s + (v - m) ** 2, 0) / of.length); };
  return Math.hypot(sd(us), sd(vs));
}

/** The structure tensor's means and, per pixel, the lean of a streak from upright (dx per dy), smoothed over `STREAK_MM`. */
function streaks(d: Plane, mm: number): { coherence: number; upright: boolean; lean: Plane } {
  const a = blur(d, 0.8), { width: w, height: h } = d;
  const xx = new Float32Array(w * h), yy = new Float32Array(w * h), xy = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = y * w + x;
    const gx = (a.data[p + (x < w - 1 ? 1 : 0)]! - a.data[p - (x > 0 ? 1 : 0)]!) / 2, gy = (a.data[p + (y < h - 1 ? w : 0)]! - a.data[p - (y > 0 ? w : 0)]!) / 2;
    xx[p] = gx * gx; yy[p] = gy * gy; xy[p] = gx * gy;
  }
  const [sx, sy, sz] = [xx, yy, xy].map((data) => blur({ data, width: w, height: h }, STREAK_MM / mm).data) as [Float32Array, Float32Array, Float32Array];
  const mean = (v: Float32Array): number => v.reduce((s, x) => s + x, 0) / v.length;
  const jx = mean(sx), jy = mean(sy), jz = mean(sz);
  const lean = new Float32Array(w * h);
  for (let p = 0; p < lean.length; p++) lean[p] = Math.min(1, Math.max(-1, Math.tan(0.5 * Math.atan2(2 * sz[p]!, sx[p]! - sy[p]!))));
  return { coherence: Math.hypot(jx - jy, 2 * jz) / Math.max(1e-12, jx + jy), upright: jx >= jy, lean: { data: lean, width: w, height: h } };
}

const transpose = ({ data, width: w, height: h }: Plane): Plane => {
  const out = new Float32Array(data.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out[x * h + y] = data[y * w + x]!;
  return { data: out, width: h, height: w };
};

/** Clear streaks set on the nearer axis: the lean as a plane over the patch, traced from its middle row; twice, the second on what the first left. */
export function straightened(given: Plane, mm: number, turned = false): Plane {
  const first = streaks(given, mm);
  if (first.coherence < STREAK_COHERENCE) return given;
  if (!first.upright && !turned) return transpose(straightened(transpose(given), mm, true));
  const { width: w, height: h } = given, middle = h >> 1;
  let from: Float32Array | null = null, now = given;
  for (let pass = 0; pass < 2; pass++) {
    const lean = (pass === 0 ? first : streaks(now, mm)).lean.data;
    let c0 = 0, c1 = 0, c2 = 0, nx = 0, ny = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const u = 2 * x / (w - 1) - 1, v = 2 * y / (h - 1) - 1, t = lean[y * w + x]!; c0 += t; c1 += t * u; c2 += t * v; nx += u * u; ny += v * v; }
    c0 /= w * h; c1 /= nx; c2 /= ny;
    if (pass === 0 && Math.abs(c0) > STREAK_MAX_LEAN) return given;
    const step = (x: number, y: number): number => -(c0 + c1 * (2 * x / (w - 1) - 1) + c2 * (2 * y / (h - 1) - 1));
    const map = new Float32Array(w * h);
    for (let x = 0; x < w; x++) {
      map[middle * w + x] = x;
      for (let y = middle + 1; y < h; y++) map[y * w + x] = map[(y - 1) * w + x]! + step(map[(y - 1) * w + x]!, y - 1);
      for (let y = middle - 1; y >= 0; y--) map[y * w + x] = map[(y + 1) * w + x]! - step(map[(y + 1) * w + x]!, y + 1);
    }
    if (from) {
      const before: Float32Array = from;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const p = y * w + x, at = map[p]!, i = Math.min(w - 2, Math.max(0, Math.floor(at))); map[p] = before[y * w + i]! + (at - i) * (before[y * w + i + 1]! - before[y * w + i]!); }
    }
    from = map;
    const out = new Float32Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const at = Math.min(w - 1, Math.max(0, map[y * w + x]!)), i = Math.floor(at), t = at - i;
      const v = (k: number): number => given.data[y * w + Math.min(w - 1, Math.max(0, i + k))]!;
      const [a, b, c, d] = [v(-1), v(0), v(1), v(2)] as const;
      out[y * w + x] = b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)));
    }
    now = { data: out, width: w, height: h };
  }
  // Only columns that lay inside the patch on every row.
  let left = 0, right = w;
  const inside = (x: number): boolean => { for (let y = 0; y < h; y++) { const v = from![y * w + x]!; if (v < 0 || v > w - 1) return false; } return true; };
  while (left < right && !inside(left)) left++;
  while (right > left && !inside(right - 1)) right--;
  if (right - left < Math.min(w, h) / 2) return given;
  const out = new Float32Array((right - left) * h);
  for (let y = 0; y < h; y++) out.set(now.data.subarray(y * w + left, y * w + right), y * (right - left));
  return { data: out, width: right - left, height: h };
}

/** mulberry32: the same tile every time. */
function random(seed: number): (below: number) => number {
  let a = seed >>> 0;
  return (below) => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return Math.floor(((t ^ (t >>> 14)) >>> 0) / 4294967296 * below); };
}

/** The block origins that are calm: no more of a wrinkle's width, nowhere and overall, than most. */
function calmOrigins(d: Plane, mm: number, block: number, share: number): Int32Array {
  const m = blur(d, 2.2 / mm).data, w = d.width, cols = w - block + 1, rows = d.height - block + 1;
  const sums = (power: number): Float64Array => {
    const t = new Float64Array((w + 1) * (d.height + 1));
    for (let y = 0; y < d.height; y++) for (let x = 0; x < w; x++) t[(y + 1) * (w + 1) + x + 1] = m[y * w + x]! ** power + t[y * (w + 1) + x + 1]! + t[(y + 1) * (w + 1) + x]! - t[y * (w + 1) + x]!;
    return Float64Array.from({ length: cols * rows }, (_v, k) => { const x = k % cols, y = Math.floor(k / cols), o = w + 1; return Math.max(0, t[(y + block) * o + x + block]! - t[y * o + x + block]! - t[(y + block) * o + x]! + t[y * o + x]!) / block ** 2; });
  };
  const e = sums(2), p = sums(4).map(Math.sqrt), me = median(e) || 1, mp = median(p) || 1;
  const worst = e.map((v, k) => Math.max(v / me, p[k]! / mp)), limit = Float64Array.from(worst).sort()[Math.floor(share * (worst.length - 1))]!;
  return Int32Array.from(Array.from(worst.keys()).filter((k) => worst[k]! <= limit), (k) => Math.floor(k / cols) * w + k % cols);
}

/** Weights of the new block over an overlap (`along` lines by `across`): a soft step at the least-error path. */
function seam(along: number, across: number, error: (line: number, k: number) => number): Float32Array {
  const cost = new Float64Array(along * across);
  for (let y = 0; y < along; y++) for (let x = 0; x < across; x++) {
    let before = 0;
    if (y > 0) { before = cost[(y - 1) * across + x]!; if (x > 0) before = Math.min(before, cost[(y - 1) * across + x - 1]!); if (x < across - 1) before = Math.min(before, cost[(y - 1) * across + x + 1]!); }
    cost[y * across + x] = error(y, x) + before;
  }
  const out = new Float32Array(along * across);
  let at = 0;
  for (let y = along - 1; y >= 0; y--) {
    const from = y === along - 1 ? 0 : Math.max(0, at - 1), to = y === along - 1 ? across - 1 : Math.min(across - 1, at + 1);
    let best = from;
    for (let x = from; x <= to; x++) if (cost[y * across + x]! < cost[y * across + best]!) best = x;
    at = best;
    for (let x = 0; x < across; x++) out[y * across + x] = Math.min(1, Math.max(0, (x - at) / 4 + 0.5));
  }
  return out;
}

/** Image quilting (Efros and Freeman 2001) of a patch to a square that goes on over its edges. */
export function quilted(src: Plane, mm: number, kind: PatternKind, edge = PATTERN_EDGE, seed = 7): Plane {
  const block = Math.min(BLOCK, Math.floor(Math.min(src.width, src.height) * 3 / 4)), lap = Math.max(8, block >> 2), step = block - lap;
  const count = Math.ceil((edge + lap - block) / step) + 1, size = (count - 1) * step + block;
  const out = new Float32Array(size * size), pick = random(seed), origins = calmOrigins(src, mm, block, CALM_SHARE[kind]), sw = src.width;
  for (let j = 0; j < count; j++) for (let i = 0; i < count; i++) {
    const oy = j * step, ox = i * step;
    const candidates: { e: number; o: number }[] = [];
    for (let k = 0; k < (i + j > 0 ? TRIES : 1); k++) {
      const o = origins[pick(origins.length)]!;
      let e = 0;
      if (i > 0) for (let y = 0; y < block; y++) for (let x = 0; x < lap; x++) e += (src.data[o + y * sw + x]! - out[(oy + y) * size + ox + x]!) ** 2;
      if (j > 0) for (let y = 0; y < lap; y++) for (let x = 0; x < block; x++) e += (src.data[o + y * sw + x]! - out[(oy + y) * size + ox + x]!) ** 2;
      candidates.push({ e, o });
    }
    const least = Math.min(...candidates.map((c) => c.e)), good = candidates.filter((c) => c.e <= least * 1.1 + 1e-9), { o } = good[pick(good.length)]!;
    const differ = (y: number, x: number): number => (src.data[o + y * sw + x]! - out[(oy + y) * size + ox + x]!) ** 2;
    const across = i > 0 ? seam(block, lap, differ) : null, down = j > 0 ? seam(block, lap, (line, k) => differ(k, line)) : null;
    for (let y = 0; y < block; y++) for (let x = 0; x < block; x++) {
      const a = Math.min(across && x < lap ? across[y * lap + x]! : 1, down && y < lap ? down[x * lap + y]! : 1), p = (oy + y) * size + ox + x;
      out[p] = a * src.data[o + y * sw + x]! + (1 - a) * out[p]!;
    }
  }
  // The strip past the edge gives way to the near one, across and then down.
  const close = (p: Plane): Plane => {
    const w = p.width - lap, r = new Float32Array(w * p.height);
    const at = (y: number, x: number): number => p.data[y * p.width + x]!;
    const near = seam(p.height, lap, (y, x) => (at(y, w + x) - at(y, x)) ** 2);
    for (let y = 0; y < p.height; y++) for (let x = 0; x < w; x++) r[y * w + x] = x < lap ? near[y * lap + x]! * at(y, x) + (1 - near[y * lap + x]!) * at(y, w + x) : at(y, x);
    return { data: r, width: w, height: p.height };
  };
  const span = edge + lap, square = new Float32Array(span * span);
  for (let y = 0; y < span; y++) square.set(out.subarray(y * size, y * size + span), y * span);
  return transpose(close(transpose(close({ data: square, width: span, height: span }))));
}

/** The box of a photo as a seamless square of the material's pattern (ln light, mean 0). Throws when the box is not on the photo. */
export async function patternTile(photo: Uint8Array, at: Pick<PhotoPattern, 'x0' | 'y0' | 'x1' | 'y1' | 'mm'>, kind: PatternKind): Promise<{ tile: Plane; strength: number }> {
  const { data, info } = await sharp(photo).extract({ left: at.x0, top: at.y0, width: at.x1 - at.x0, height: at.y1 - at.y0 }).removeAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  const { pattern, strength } = patternOf(lightOfRgb(data, info.width, info.height), at.mm, kind);
  const tile = quilted(straightened(pattern, at.mm), at.mm, kind);
  const mean = tile.data.reduce((s, v) => s + v, 0) / tile.data.length;
  return { tile: { ...tile, data: tile.data.map((v) => v - mean) }, strength };
}

/** Millimetres a pixel of the even grain below. */
export const EVEN_GRAIN_MM = 0.35;
/** The pebbles' middle width, how wide the creases between them are, and the relief's slope (rms). */
const PEBBLE_MM = 2.4, CREASE_MM = 0.55, PEBBLE_SLOPE = 0.11;
/**
 * OC-35: the grain of a leather whose photos show none, drawn and not measured. OC-39: pebbles with fine creases between them, as
 * embossed furniture leather has (the first live chair's close-up); the noise before it read as hammered metal. Goes round at the edges.
 */
export function evenGrain(seed = 7): { tile: Plane; strength: number } {
  const pick = random(seed), n = PATTERN_EDGE, cells = Math.round((n * EVEN_GRAIN_MM) / PEBBLE_MM), size = n / cells, crease = CREASE_MM / EVEN_GRAIN_MM;
  // One pebble a cell, anywhere in it, each of its own height.
  const px = new Float32Array(cells * cells), py = new Float32Array(cells * cells), high = new Float32Array(cells * cells);
  for (let c = 0; c < px.length; c++) { px[c] = pick(65536) / 65536; py[c] = pick(65536) / 65536; high[c] = 0.75 + pick(65536) / 131072; }
  const data = new Float32Array(n * n);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const cx = Math.floor(x / size), cy = Math.floor(y / size);
    let first = Infinity, second = Infinity, top = 1;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      const c = ((cy + dy + cells) % cells) * cells + (cx + dx + cells) % cells;
      const d = Math.hypot((cx + dx + px[c]!) * size - x, (cy + dy + py[c]!) * size - y);
      if (d < first) { second = first; first = d; top = high[c]!; } else if (d < second) second = d;
    }
    const t = Math.min(1, (second - first) / (2 * crease));
    data[y * n + x] = top * t * (2 - t);
  }
  const d = blur({ data, width: n, height: n }, 0.6, true), mean = d.data.reduce((sum, v) => sum + v, 0) / d.data.length;
  const level = { ...d, data: d.data.map((v) => v - mean) };
  return { tile: level, strength: rms(level) };
}

/** The pattern as a grey image to be tinted (`tintGain`): its share in the colour, around 1. */
export function patternRatio(tile: Plane, kind: PatternKind): LinearImage {
  const data = new Float64Array(tile.data.length * 3);
  tile.data.forEach((v, p) => data.fill(0.2 * Math.exp(COLOUR_SHARE[kind] * v), p * 3, p * 3 + 3));
  return { data, width: tile.width, height: tile.height };
}

/** The normal map (glTF, y up): the pattern's threads as height, to the kind's slope. RGB bytes. */
export function patternNormal(tile: Plane, mm: number, kind: PatternKind, strength: number, slope = slopeOf(kind, strength)): Uint8Array {
  const { width: w, height: h } = tile, z = map2(tile, blur(tile, RELIEF_LOW_MM / mm, true), (a, b) => a - b).data;
  const gx = new Float32Array(w * h), gy = new Float32Array(w * h);
  let sum = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = y * w + x;
    gx[p] = z[y * w + (x + 1) % w]! - z[y * w + (x + w - 1) % w]!;
    gy[p] = z[((y + 1) % h) * w + x]! - z[((y + h - 1) % h) * w + x]!;
    sum += gx[p]! ** 2 + gy[p]! ** 2;
  }
  const k = slope / Math.max(1e-9, Math.sqrt(sum / (w * h)));
  const out = new Uint8Array(w * h * 3);
  for (let p = 0; p < w * h; p++) {
    const nx = -gx[p]! * k, ny = gy[p]! * k, l = Math.hypot(nx, ny, 1);
    out[p * 3] = Math.round(127.5 * nx / l + 127.5); out[p * 3 + 1] = Math.round(127.5 * ny / l + 127.5); out[p * 3 + 2] = Math.round(127.5 / l + 127.5);
  }
  return out;
}

/** The maps of a pattern, made once for every slot that shares it (a pin's split copies). */
const made = new WeakMap<FinishPattern, ReturnType<typeof mapsOf>>();
/** The drawn grain is the same for every leather. */
let grain: ReturnType<typeof mapsOf> | null = null;
export function patternMaps(pattern: FinishPattern): ReturnType<typeof mapsOf> {
  if ('even' in pattern.pick) return (grain ??= mapsOf(pattern).catch((error: unknown) => { grain = null; throw error; }));
  const known = made.get(pattern) ?? mapsOf(pattern);
  made.set(pattern, known);
  return known;
}

/** The maps of a pattern for the finish: the grey image to tint, the relief (JPEG) and the millimetres of the square. */
async function mapsOf({ pick, photo }: FinishPattern): Promise<{ ratio: LinearImage; normal: Buffer; repeatMm: number }> {
  if (!('even' in pick) && !photo) throw new Error('the pattern\'s photo is missing');
  const { tile, strength } = 'even' in pick ? evenGrain() : await patternTile(photo!, pick, pick.kind), mm = 'even' in pick ? EVEN_GRAIN_MM : pick.mm;
  return { ratio: patternRatio(tile, pick.kind), normal: await jpegOf(patternNormal(tile, mm, pick.kind, strength, 'even' in pick ? PEBBLE_SLOPE : undefined), tile.width, tile.height, PATTERN_NORMAL_QUALITY), repeatMm: PATTERN_EDGE * mm };
}

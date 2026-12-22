/**
 * OC-34 (finish `f4`): the piece of a wood surface an agent's colour region stands for. An agent boxes a small even patch, and an
 * even patch of a streaked or knotty board is one light streak: its colour is not the board's, and its contrast says there is no
 * pattern. So the box is grown, side by side, over what is still the same wood, and the board is read there.
 *
 * "The same wood" is judged free of light and shade: a lamp or a shadow multiplies a colour, which leaves a* / (L* + 16) and
 * b* / (L* + 16) where they were; a wood's own dark streaks move them a little, a wall, a lacquer, a stone or a grey floor far. How far is
 * measured against the wood's own ratio, so a pale wood has a tighter limit than a red one, and a grey wood, which has nothing to tell it
 * from a wall, is not grown at all. A strip much lighter or darker than the box is another face or another thing. A wooden floor of the same
 * colour and lightness passes all of this: only the product's mask (`on`) keeps the board off it.
 * Pure apart from `sharp`; numbers only leave it.
 */
import sharp from 'sharp';
import { linearToLabExact, logContrastOfRgb, SRGB8_TO_LINEAR } from './material-tint';
import { COLOUR_REGION_CLIP_LEVEL, type SwatchRegion } from './swatch-tile';

/** At most this much of the box's own side is added on each side: three times the box at most, still a piece of one board. */
export const REACH_MAX = 1;
/** Added in strips of this share of the box's side. */
export const REACH_STEP = 0.125;
/** A strip is the same wood when this share of its pixels is. */
export const REACH_MIN_SHARE = 0.9;
/** The largest distance of a pixel from the box in (a*, b*) / (L* + 16). */
export const REACH_MAX_DISTANCE = 0.17;
/** … and at most this share of the box's own C* / (L* + 16). */
export const REACH_DISTANCE_SHARE = 0.6;
/** Under this C* / (L* + 16) of the box nothing is grown: a grey or bleached wood, or one in the dark. */
export const REACH_LEAST_CHROMA = 0.12;
/** A strip's median L* against the box's: a dark streak is further off (M19: 18) than a lighter one. */
export const REACH_DARKER = 22;
export const REACH_LIGHTER = 12;
/** The longer side the box and its surroundings are read at: 24 boxes of a full-size photo took 60 s of the pick's 30, and a colour needs no more. */
const READ_EDGE = 512;
/** The longer side the contrast is read at (`logContrast`'s own). */
const CONTRAST_EDGE = 256;
/** A pixel is of the wood's kind of colour only with this share of the box's own C* / (L* + 16). */
export const REACH_MIN_CHROMA = 0.55;
/** Clipped pixels say nothing; more of them than this in a strip is a lamp's mirror image. */
export const REACH_MAX_CLIPPED = 0.02;

export interface Reach { x0: number; y0: number; x1: number; y1: number }
/** The board as read over its reach: the mean of its own pixels (a texture's mean is set to it), and its pattern. */
export interface BoardReading { reach: Reach; linear: [number, number, number]; contrast: number }

/** `logContrastOfRgb` over the marked pixels at `logContrast`'s size: at full size a large board of a 2048 px photo took 20 s of the finish's 30. */
async function smallContrast(rgb: Uint8Array, own: Uint8Array, width: number, height: number): Promise<number> {
  if (Math.max(width, height) <= CONTRAST_EDGE) return logContrastOfRgb(rgb, width, height, own);
  const fit = { width: CONTRAST_EDGE, height: CONTRAST_EDGE, fit: 'inside' as const };
  const small = await sharp(rgb, { raw: { width, height, channels: 3 } }).resize(fit).raw().toBuffer({ resolveWithObject: true });
  const mask = await sharp(own.map((v) => v * 255), { raw: { width, height, channels: 1 } }).resize(fit).extractChannel(0).raw().toBuffer();
  return logContrastOfRgb(small.data, small.info.width, small.info.height, mask.map((v) => (v >= 128 ? 1 : 0)));
}

/** The box grown over the same wood, inside the photo, and that wood's colour and pattern; null when too little of it is wood. `box`: whole pixels, already inside. `on`: whether a strip lies on the product. */
export async function readBoard(photo: Uint8Array, given: SwatchRegion, onProduct?: (strip: Reach) => boolean): Promise<BoardReading | null> {
  const meta = await sharp(photo).metadata();
  const wide = { x: Math.ceil((given.x1 - given.x0) * REACH_MAX), y: Math.ceil((given.y1 - given.y0) * REACH_MAX) };
  const from = { left: Math.max(0, given.x0 - wide.x), top: Math.max(0, given.y0 - wide.y) };
  const span = { width: Math.min(meta.width ?? 0, given.x1 + wide.x) - from.left, height: Math.min(meta.height ?? 0, given.y1 + wide.y) - from.top };
  const cut = sharp(photo).extract({ ...from, ...span }).removeAlpha().toColourspace('srgb');
  const { data, info } = await (Math.max(span.width, span.height) > READ_EDGE ? cut.resize({ width: READ_EDGE, height: READ_EDGE, fit: 'inside' }) : cut).raw().toBuffer({ resolveWithObject: true });
  // From here on everything is in the pixels of this reading; `back` gives the photo's.
  const kx = span.width / info.width, ky = span.height / info.height;
  const back = (r: Reach): Reach => ({ x0: from.left + Math.round(r.x0 * kx), y0: from.top + Math.round(r.y0 * ky), x1: from.left + Math.round(r.x1 * kx), y1: from.top + Math.round(r.y1 * ky) });
  const on = onProduct && ((strip: Reach): boolean => onProduct(back(strip)));
  const x0 = Math.min(info.width - 1, Math.round((given.x0 - from.left) / kx)), y0 = Math.min(info.height - 1, Math.round((given.y0 - from.top) / ky));
  const box: Reach = { x0, y0, x1: Math.max(x0 + 1, Math.round((given.x1 - from.left) / kx)), y1: Math.max(y0 + 1, Math.round((given.y1 - from.top) / ky)) };
  const w = box.x1 - box.x0, h = box.y1 - box.y0, left = 0, top = 0, right = info.width, bottom = info.height;
  const n = info.width * info.height;
  // Per pixel: a and b over (L + 16), and whether it is clipped.
  const l = new Float32Array(n), u = new Float32Array(n), v = new Float32Array(n), clipped = new Uint8Array(n);
  for (let p = 0; p < n; p++) {
    const r = data[p * 3]!, g = data[p * 3 + 1]!, b = data[p * 3 + 2]!;
    const lab = linearToLabExact([SRGB8_TO_LINEAR[r]!, SRGB8_TO_LINEAR[g]!, SRGB8_TO_LINEAR[b]!]);
    l[p] = lab[0]; u[p] = lab[1] / (lab[0] + 16); v[p] = lab[2] / (lab[0] + 16);
    clipped[p] = Math.max(r, g, b) >= COLOUR_REGION_CLIP_LEVEL ? 1 : 0;
  }
  const at = (x: number, y: number): number => (y - top) * info.width + (x - left);
  const inside: number[] = [];
  for (let y = box.y0; y < box.y1; y++) for (let x = box.x0; x < box.x1; x++) inside.push(at(x, y));
  const median = (of: Float32Array, pixels: readonly number[]): number => { const s = Float32Array.from(pixels, (p) => of[p]!).sort(); return s[s.length >> 1] ?? 0; };
  const mu = median(u, inside), mv = median(v, inside), ml = median(l, inside), chroma = Math.hypot(mu, mv);
  const reach = Math.min(REACH_MAX_DISTANCE, REACH_DISTANCE_SHARE * chroma);
  const same = (p: number): boolean => Math.hypot(u[p]! - mu, v[p]! - mv) <= reach && Math.hypot(u[p]!, v[p]!) >= REACH_MIN_CHROMA * chroma;
  const holds = (x0: number, y0: number, x1: number, y1: number): boolean => {
    const strip: number[] = [];
    let good = 0, clips = 0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const p = at(x, y); strip.push(p); if (same(p)) good++; if (clipped[p]) clips++; }
    if (strip.length === 0 || good / strip.length < REACH_MIN_SHARE || clips / strip.length > REACH_MAX_CLIPPED) return false;
    const step = median(l, strip) - ml;
    return step <= REACH_LIGHTER && step >= -REACH_DARKER && (!on || on({ x0, y0, x1, y1 }));
  };
  const out: Reach = { ...box };
  const sx = Math.max(1, Math.round(w * REACH_STEP)), sy = Math.max(1, Math.round(h * REACH_STEP));
  const grows = chroma >= REACH_LEAST_CHROMA;
  const open = { left: grows, right: grows, up: grows, down: grows };
  while (open.left || open.right || open.up || open.down) {
    if (open.left) { const to = Math.max(left, out.x0 - sx); if (to < out.x0 && holds(to, out.y0, out.x0, out.y1)) out.x0 = to; else open.left = false; }
    if (open.right) { const to = Math.min(right, out.x1 + sx); if (to > out.x1 && holds(out.x1, out.y0, to, out.y1)) out.x1 = to; else open.right = false; }
    if (open.up) { const to = Math.max(top, out.y0 - sy); if (to < out.y0 && holds(out.x0, to, out.x1, out.y0)) out.y0 = to; else open.up = false; }
    if (open.down) { const to = Math.min(bottom, out.y1 + sy); if (to > out.y1 && holds(out.x0, out.y1, out.x1, to)) out.y1 = to; else open.down = false; }
  }
  // Handles, gaps and what else lies on the board are not of its colour: only its own pixels are read.
  const rw = out.x1 - out.x0, rh = out.y1 - out.y0;
  const rgb = new Uint8Array(rw * rh * 3), own = new Uint8Array(rw * rh);
  const sum = [0, 0, 0];
  let count = 0;
  for (let y = 0; y < rh; y++) for (let x = 0; x < rw; x++) {
    const p = at(out.x0 + x, out.y0 + y), q = y * rw + x;
    for (let c = 0; c < 3; c++) rgb[q * 3 + c] = data[p * 3 + c]!;
    if (!same(p) || clipped[p]) continue;
    own[q] = 1; count++;
    for (let c = 0; c < 3; c++) sum[c]! += SRGB8_TO_LINEAR[data[p * 3 + c]!]!;
  }
  if (count < REACH_MIN_SHARE * inside.length) return null;
  return { reach: back(out), linear: sum.map((s) => s / count) as [number, number, number], contrast: await smallContrast(rgb, own, rw, rh) };
}

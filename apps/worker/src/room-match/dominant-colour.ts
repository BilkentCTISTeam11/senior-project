import sharp from 'sharp';
import { deltaE2000, srgbToLab, type Lab } from './core/colour.js';

/**
 * The dominant colour of a product photo as Lab: a port of the reference's `colour.dominant_colour` (tools/m9-match/m9_match/colour.py), so the
 * catalogue `lab` column means the object, not its backdrop. Catalogue photos are mostly on white: a histogram's most frequent colour (what
 * sharp's `stats().dominant` returns) is that white, not the product.
 *
 * Steps (reference): resize to at most 160 px; use the alpha channel as the foreground when the image has transparency; otherwise take the median
 * colour of the 2 px border ring as the background and remove the pixels within CIELAB distance 10 of it that are 4-connected to the border (a
 * border that does not agree on one colour, or under 15 % foreground, keeps the whole image); cluster the foreground in Lab with k = 3 and return
 * the centre of the largest cluster. The k-means is deterministic here (k-means++ seeded from a fixed generator, evenly spaced sample of at most
 * 4000 points) where the reference seeds numpy's RandomState: same method, not the same random draw.
 */
export const WORK_SIZE = 160;
export const BG_THRESHOLD = 10;
export const BG_RING = 2;
export const BG_RING_AGREEMENT = 0.5;
export const MIN_FOREGROUND = 0.15;
const K = 3;
const MAX_POINTS = 4000;

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); const n = s.length; return n % 2 ? s[(n - 1) / 2]! : (s[n / 2 - 1]! + s[n / 2]!) / 2; };

/** Foreground mask of an RGB(A) image of w x h (4-connected flood fill of the background candidate from the border). */
export function foregroundMask(labs: Float64Array, w: number, h: number, alpha: Uint8Array | null): Uint8Array {
  const n = w * h;
  if (alpha) {
    let all = true;
    for (let i = 0; i < n; i++) if (alpha[i]! <= 128) { all = false; break; }
    if (!all) {
      const fg = new Uint8Array(n);
      for (let i = 0; i < n; i++) fg[i] = alpha[i]! > 128 ? 1 : 0;
      return enforceMin(fg);
    }
  }
  const ring = Math.min(BG_RING, Math.max(1, Math.floor(Math.min(w, h) / 2)));
  const ringIdx: number[] = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (y < ring || y >= h - ring || x < ring || x >= w - ring) ringIdx.push(y * w + x);
  const bg: [number, number, number] = [0, 1, 2].map((c) => median(ringIdx.map((i) => labs[i * 3 + c]!))) as [number, number, number];
  const dist = (i: number) => Math.hypot(labs[i * 3]! - bg[0], labs[i * 3 + 1]! - bg[1], labs[i * 3 + 2]! - bg[2]);
  const nearRing = ringIdx.filter((i) => dist(i) <= BG_THRESHOLD).length / ringIdx.length;
  if (nearRing < BG_RING_AGREEMENT) return new Uint8Array(n).fill(1);
  const candidate = new Uint8Array(n);
  for (let i = 0; i < n; i++) candidate[i] = dist(i) <= BG_THRESHOLD ? 1 : 0;
  const bgMask = new Uint8Array(n);
  const stack: number[] = [];
  const push = (i: number) => { if (candidate[i] && !bgMask[i]) { bgMask[i] = 1; stack.push(i); } };
  for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
  while (stack.length) {
    const i = stack.pop()!;
    const x = i % w;
    if (x > 0) push(i - 1);
    if (x < w - 1) push(i + 1);
    if (i >= w) push(i - w);
    if (i < n - w) push(i + w);
  }
  const fg = new Uint8Array(n);
  for (let i = 0; i < n; i++) fg[i] = bgMask[i] ? 0 : 1;
  return enforceMin(fg);
}

/** Under 15 % foreground: the product looks like its background, so the whole image counts (the reference's low-confidence fallback). */
function enforceMin(fg: Uint8Array): Uint8Array {
  let c = 0;
  for (const v of fg) c += v;
  return c / fg.length < MIN_FOREGROUND ? new Uint8Array(fg.length).fill(1) : fg;
}

export function kmeansLargest(points: Lab[], k = K, iters = 25): Lab {
  const rng = mulberry32(0);
  const n = points.length;
  k = Math.min(k, n);
  const d2 = (p: Lab, q: readonly number[]) => (p[0] - q[0]!) ** 2 + (p[1] - q[1]!) ** 2 + (p[2] - q[2]!) ** 2;
  let centres: number[][] = [[...points[Math.floor(rng() * n)]!]];
  for (let c = 1; c < k; c++) {
    const dist = points.map((p) => Math.min(...centres.map((q) => d2(p, q))));
    const total = dist.reduce((a, b) => a + b, 0);
    if (total <= 0) break;
    let r = rng() * total;
    let pick = n - 1;
    for (let i = 0; i < n; i++) { r -= dist[i]!; if (r <= 0) { pick = i; break; } }
    centres.push([...points[pick]!]);
  }
  const labels = new Int32Array(n);
  for (let it = 0; it < iters; it++) {
    for (let i = 0; i < n; i++) {
      let best = 0;
      let bd = Infinity;
      centres.forEach((q, j) => { const d = d2(points[i]!, q); if (d < bd) { bd = d; best = j; } });
      labels[i] = best;
    }
    const next = centres.map((q, j) => {
      const mine = points.filter((_, i) => labels[i] === j);
      return mine.length ? [0, 1, 2].map((c) => mine.reduce((s, p) => s + p[c]!, 0) / mine.length) : q;
    });
    const moved = next.some((q, j) => q.some((v, c) => Math.abs(v - centres[j]![c]!) > 1e-3));
    centres = next;
    if (!moved) break;
  }
  const counts = new Array<number>(centres.length).fill(0);
  for (let i = 0; i < n; i++) counts[labels[i]!]!++;
  const top = counts.indexOf(Math.max(...counts));
  return [centres[top]![0]!, centres[top]![1]!, centres[top]![2]!];
}

/** Image bytes (already checked to be a raster image by the caller) -> the dominant colour of the product, CIE Lab. */
export async function dominantColourLab(image: Buffer): Promise<Lab> {
  const { data, info } = await sharp(image, { limitInputPixels: 50_000_000, failOn: 'error' })
    .ensureAlpha()
    .resize(WORK_SIZE, WORK_SIZE, { fit: 'inside', kernel: 'linear' })
    .raw()
    .toBuffer({ resolveWithObject: true });
  const { width: w, height: h } = info;
  const n = w * h;
  const labs = new Float64Array(n * 3);
  const alpha = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const lab = srgbToLab([data[i * 4]!, data[i * 4 + 1]!, data[i * 4 + 2]!]);
    labs[i * 3] = lab[0]; labs[i * 3 + 1] = lab[1]; labs[i * 3 + 2] = lab[2];
    alpha[i] = data[i * 4 + 3]!;
  }
  const fg = foregroundMask(labs, w, h, alpha);
  const idx: number[] = [];
  for (let i = 0; i < n; i++) if (fg[i]) idx.push(i);
  const step = Math.max(1, Math.ceil(idx.length / MAX_POINTS));
  const points: Lab[] = [];
  for (let j = 0; j < idx.length; j += step) points.push([labs[idx[j]! * 3]!, labs[idx[j]! * 3 + 1]!, labs[idx[j]! * 3 + 2]!]);
  return kmeansLargest(points);
}

export { deltaE2000 };

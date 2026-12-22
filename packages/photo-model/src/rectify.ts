/**
 * OC-01 — pixels of a photo, straightened and measured. `rectifyQuad` maps the four corners of a product's front in a
 * photo onto an upright rectangle (a homography); `sampleColour` reads the colour of a small flat patch. Each has a
 * twin that takes a photo already decoded (`photos.ts`), which is what a build uses: a photo is decoded once.
 */
import sharp from 'sharp';
import { decodePhoto, type DecodedPhoto } from './photos.js';

export type Point = readonly [number, number];
/** Top-left, top-right, bottom-right, bottom-left. */
export type Quad = readonly [Point, Point, Point, Point];

/** Solves `a · x = b` in place by Gauss-Jordan elimination with partial pivoting; null when singular. */
function solve(a: number[][], b: number[]): number[] | null {
  const n = b.length;
  for (let column = 0; column < n; column++) {
    let pivot = column;
    for (let row = column + 1; row < n; row++) if (Math.abs(a[row]![column]!) > Math.abs(a[pivot]![column]!)) pivot = row;
    if (Math.abs(a[pivot]![column]!) < 1e-12) return null;
    [a[column], a[pivot]] = [a[pivot]!, a[column]!];
    [b[column], b[pivot]] = [b[pivot]!, b[column]!];
    for (let row = 0; row < n; row++) {
      if (row === column) continue;
      const factor = a[row]![column]! / a[column]![column]!;
      if (factor === 0) continue;
      for (let k = column; k < n; k++) a[row]![k]! -= factor * a[column]![k]!;
      b[row]! -= factor * b[column]!;
    }
  }
  return b.map((value, i) => value / a[i]![i]!);
}

/**
 * The homography that takes the unit square (0,0)-(1,0)-(1,1)-(0,1) to `quad`, as a function. Null when the quad is
 * degenerate.
 */
export function unitSquareTo(quad: Quad): ((u: number, v: number) => [number, number]) | null {
  const from: Point[] = [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1],
  ];
  const a: number[][] = [];
  const b: number[] = [];
  from.forEach(([u, v], i) => {
    const [x, y] = quad[i]!;
    a.push([u, v, 1, 0, 0, 0, -u * x, -v * x]);
    b.push(x);
    a.push([0, 0, 0, u, v, 1, -u * y, -v * y]);
    b.push(y);
  });
  const h = solve(a, b);
  if (!h) return null;
  return (u, v) => {
    const w = h[6]! * u + h[7]! * v + 1;
    return [(h[0]! * u + h[1]! * v + h[2]!) / w, (h[3]! * u + h[4]! * v + h[5]!) / w];
  };
}

/** True for a convex quad given in order, covering at least `minArea` of the unit image. */
export function usableQuad(quad: Quad, minArea = 0.02): boolean {
  let area = 0;
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const [ax, ay] = quad[i]!;
    const [bx, by] = quad[(i + 1) % 4]!;
    const [cx, cy] = quad[(i + 2) % 4]!;
    area += ax * by - bx * ay;
    const turn = (bx - ax) * (cy - by) - (by - ay) * (cx - bx);
    if (Math.abs(turn) < 1e-9) return false;
    if (sign === 0) sign = Math.sign(turn);
    else if (Math.sign(turn) !== sign) return false;
  }
  // Image y runs down, so top-left → top-right → bottom-right → bottom-left has positive shoelace area.
  return area / 2 >= minArea;
}

/**
 * Straightens the region `quad` (normalised corners) of `image` into a `width × height` JPEG. Returns null when the
 * quad cannot be used.
 */
export async function rectifyQuad(image: Uint8Array, quad: Quad, width: number, height: number): Promise<Buffer | null> {
  if (!usableQuad(quad) || !unitSquareTo(quad)) return null;
  return rectifyDecoded(await decodePhoto(image), quad, width, height);
}

/** `rectifyQuad` on a photo that is already decoded (`decodePhoto`). */
export async function rectifyDecoded(photo: DecodedPhoto, quad: Quad, width: number, height: number): Promise<Buffer | null> {
  if (!usableQuad(quad)) return null;
  const map = unitSquareTo(quad);
  if (!map) return null;
  const { data } = photo;
  const out = Buffer.alloc(width * height * 3);
  const sx = photo.width - 1;
  const sy = photo.height - 1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [nx, ny] = map((x + 0.5) / width, (y + 0.5) / height);
      const px = Math.max(0, Math.min(sx, nx * photo.width - 0.5));
      const py = Math.max(0, Math.min(sy, ny * photo.height - 0.5));
      const x0 = Math.floor(px);
      const y0 = Math.floor(py);
      const x1 = Math.min(sx, x0 + 1);
      const y1 = Math.min(sy, y0 + 1);
      const fx = px - x0;
      const fy = py - y0;
      for (let c = 0; c < 3; c++) {
        const p00 = data[(y0 * photo.width + x0) * 3 + c]!;
        const p10 = data[(y0 * photo.width + x1) * 3 + c]!;
        const p01 = data[(y1 * photo.width + x0) * 3 + c]!;
        const p11 = data[(y1 * photo.width + x1) * 3 + c]!;
        out[(y * width + x) * 3 + c] = Math.round((p00 * (1 - fx) + p10 * fx) * (1 - fy) + (p01 * (1 - fx) + p11 * fx) * fy);
      }
    }
  }
  return sharp(out, { raw: { width, height, channels: 3 } }).jpeg({ quality: 86 }).toBuffer();
}

export interface ColourSample {
  /** `#rrggbb`, the per-channel median of the patch. */
  hex: string;
  /** Largest per-channel standard deviation in the patch (0-255); a flat, evenly lit area is low. */
  spread: number;
}

/** The colour of a square patch centred on the normalised point (x, y); the patch is `fraction` of the image width. */
export async function sampleColour(image: Uint8Array, x: number, y: number, fraction = 0.04): Promise<ColourSample> {
  return sampleDecoded(await decodePhoto(image), x, y, fraction);
}

/** `sampleColour` on a photo that is already decoded (`decodePhoto`): reads the patch only, decodes nothing. */
export function sampleDecoded(photo: DecodedPhoto, x: number, y: number, fraction = 0.04): ColourSample {
  const { data } = photo;
  const half = Math.max(2, Math.round((photo.width * fraction) / 2));
  const cx = Math.round(Math.max(0, Math.min(1, x)) * (photo.width - 1));
  const cy = Math.round(Math.max(0, Math.min(1, y)) * (photo.height - 1));
  const channels: number[][] = [[], [], []];
  for (let py = Math.max(0, cy - half); py <= Math.min(photo.height - 1, cy + half); py++) {
    for (let px = Math.max(0, cx - half); px <= Math.min(photo.width - 1, cx + half); px++) {
      for (let c = 0; c < 3; c++) channels[c]!.push(data[(py * photo.width + px) * 3 + c]!);
    }
  }
  const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
  const deviation = (values: number[]) => {
    const mean = values.reduce((n, v) => n + v, 0) / values.length;
    return Math.sqrt(values.reduce((n, v) => n + (v - mean) ** 2, 0) / values.length);
  };
  return {
    hex: `#${channels.map((values) => median(values).toString(16).padStart(2, '0')).join('')}`,
    spread: Math.max(...channels.map(deviation)),
  };
}

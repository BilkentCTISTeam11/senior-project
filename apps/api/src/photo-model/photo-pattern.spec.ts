import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { evenGrain, findPattern, patternMaps, patternNormal, patternTile, PATTERN_EDGE, pickPatternOf, type PatternBox, type PatternKind, type PhotoPattern } from './photo-pattern';

/** A drawn photo: `lightness` 0 to 1 in sRGB and a colour, by pixel. */
const W = 640, H = 480;
async function photo(level: (x: number, y: number) => number, colour: (x: number, y: number) => readonly [number, number, number] = () => [1, 0.86, 0.7]): Promise<Buffer> {
  const data = Buffer.alloc(W * H * 3);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const v = level(x, y), c = colour(x, y); for (let k = 0; k < 3; k++) data[(y * W + x) * 3 + k] = Math.max(0, Math.min(255, Math.round(255 * v * c[k]!))); }
  return sharp(data, { raw: { width: W, height: H, channels: 3 } }).png().toBuffer();
}
/** Noise that is the same every time. */
const noise = (x: number, y: number): number => { let h = Math.imul(x + 1, 374761393) ^ Math.imul(y + 1, 668265263); h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296 - 0.5; };
const ribs = (x: number): number => 0.5 + 0.09 * noise(x >> 1, 0);
const cloth = (x: number, y: number): number => ribs(x) + 0.05 * noise(x, y);
const box: PatternBox = { x0: 240, y0: 180, x1: 400, y1: 300 };
const find = (bytes: Buffer, kind: PatternKind = 'woven', more: Partial<Parameters<typeof findPattern>[0]> = {}): ReturnType<typeof findPattern> => findPattern({ photo: bytes, index: 2, mm: 0.8, kind, box, ...more });
const at = async (bytes: Buffer, kind?: PatternKind): Promise<PhotoPattern> => { const found = await find(bytes, kind); if ('off' in found) throw new Error(found.off); return found.at; };

describe('findPattern (OC-35 P1, P2)', () => {
  it('grows the box over the same cloth and says the photo, the scale and the strength', async () => {
    const found = await at(await photo(cloth));
    expect(found).toMatchObject({ v: 1, photo: 2, mm: 0.8 });
    expect(found.x1 - found.x0).toBeGreaterThan(160);
    expect(found.strength).toBeGreaterThan(0.035);
  });
  it('stays on the cloth: not onto a wall of its colour, which has no threads, nor off the mask', async () => {
    const wall = await at(await photo((x, y) => (x < 420 ? cloth(x, y) : 0.5)));
    expect(wall.x1).toBeLessThanOrEqual(432);
    const masked = await find(await photo(cloth), 'woven', { on: (cell) => cell.x1 <= 420 });
    expect('at' in masked && masked.at.x1).toBeLessThanOrEqual(420);
  });
  it('gives the reason when the photo cannot say', async () => {
    const good = await photo(cloth);
    expect(await find(good, 'woven', { mm: null })).toEqual({ off: 'NO_SCALE' });
    expect(await find(good, 'woven', { mm: 2.5 })).toEqual({ off: 'COARSE' });
    expect(await find(good, 'woven', { mm: 0.1 })).toEqual({ off: 'CLOSE' });
    expect(await find(await photo(() => 0.5))).toEqual({ off: 'WEAK' });
    expect(await find(await photo((x, y) => 0.1 * (1 + noise(x, y))))).toEqual({ off: 'DARK' });
    expect(await find(await photo(() => 1, () => [1, 1, 1]))).toEqual({ off: 'NO_WINDOW' });
    // Two dyed threads: a check of red and green of the same light.
    expect(await find(await photo(cloth, (x, y) => (((x >> 3) + (y >> 3)) % 2 ? [1, 0.6, 0.6] : [0.55, 0.85, 0.55])))).toEqual({ off: 'COLOURED' });
    expect(await find(await sharp(await photo((x, y) => 0.5 + 0.5 * noise(x >> 3, y >> 3))).blur(3).png().toBuffer())).toEqual({ off: 'BLURRED' });
  });
  it('refuses a pile whose strokes have hard edges all over', async () => {
    const strokes = (x: number, y: number): number => (((x + y) >> 4) % 2 ? 0.6 : 0.35) + 0.05 * noise(x, y);
    expect(await find(await photo(strokes), 'pile')).toEqual({ off: 'STROKED' });
    expect(await find(await photo((x, y) => 0.45 + 0.2 * noise(x, y)), 'pile')).toHaveProperty('at');
  });
});

describe('patternTile (OC-35 P3 to P5)', () => {
  const rows = (tile: { data: Float32Array; width: number }, a: number, b: number): number => { let s = 0; for (let x = 0; x < tile.width; x++) s += (tile.data[a * tile.width + x]! - tile.data[b * tile.width + x]!) ** 2; return s / tile.width; };
  it('is the same every time, goes on over its edges and has no light of the photo', async () => {
    const lit = await photo((x, y) => cloth(x, y) * (0.7 + 0.6 * x / W)), place = await at(lit);
    const one = await patternTile(lit, place, 'woven'), two = await patternTile(lit, place, 'woven');
    expect(one.tile.width).toBe(PATTERN_EDGE);
    expect(Buffer.from(one.tile.data.buffer).equals(Buffer.from(two.tile.data.buffer))).toBe(true);
    // Over the edge as between any two rows.
    expect(rows(one.tile, 0, PATTERN_EDGE - 1)).toBeLessThan(2 * rows(one.tile, 500, 501));
    const column = (a: number, b: number): number => { let s = 0; for (let y = 0; y < PATTERN_EDGE; y++) s += (one.tile.data[y * PATTERN_EDGE + a]! - one.tile.data[y * PATTERN_EDGE + b]!) ** 2; return s / PATTERN_EDGE; };
    const inner = [100, 301, 502, 703, 904].map((x) => column(x, x + 1)).sort((a, b) => a - b)[2]!;
    expect(column(0, PATTERN_EDGE - 1)).toBeLessThan(2 * inner);
    // No wide light and dark: the means of 128 px squares are all near 0.
    for (let j = 0; j < 8; j++) for (let i = 0; i < 8; i++) {
      let s = 0;
      for (let y = 0; y < 128; y++) for (let x = 0; x < 128; x++) s += one.tile.data[(j * 128 + y) * PATTERN_EDGE + i * 128 + x]!;
      expect(Math.abs(s / 128 ** 2)).toBeLessThan(0.25 * one.strength);
    }
  });
  it('sets leaning ribs upright, and leaves a steep diagonal, which is a twill', async () => {
    // How much of the change is across: 1 upright ribs, 0.5 a diagonal.
    const across = async (slope: number): Promise<number> => {
      const bytes = await photo((x, y) => ribs(Math.round(x + slope * y) + 400) + 0.02 * noise(x, y)), { tile } = await patternTile(bytes, { x0: 64, y0: 64, x1: 448, y1: 384, mm: 0.8 }, 'woven');
      let gx = 0, gy = 0;
      for (let y = 0; y < 1023; y++) for (let x = 0; x < 1023; x++) { const p = y * 1024 + x; gx += (tile.data[p + 1]! - tile.data[p]!) ** 2; gy += (tile.data[p + 1024]! - tile.data[p]!) ** 2; }
      return gx / (gx + gy);
    };
    expect(await across(0.25)).toBeGreaterThan(0.75);
    expect(await across(0.9)).toBeLessThan(0.7);
  });
});

describe('the maps and the stored shape', () => {
  it('draws a relief that points up and a grain without a photo', async () => {
    const { tile, strength } = evenGrain();
    const normal = patternNormal(tile, 0.7, 'leather', strength);
    let up = 0;
    for (let p = 0; p < normal.length; p += 3) up += normal[p + 2]!;
    expect(up / (normal.length / 3)).toBeGreaterThan(250);
    expect((await patternMaps({ pick: { v: 1, kind: 'leather', even: true } })).repeatMm).toBeCloseTo(716.8);
  });
  it('throws without its photo, so that the finish keeps the row', async () => {
    await expect(patternMaps({ pick: { v: 1, kind: 'woven', photo: 0, x0: 0, y0: 0, x1: 128, y1: 128, mm: 1, strength: 0.1 } })).rejects.toThrow('photo');
  });
  it('reads back only what it wrote', () => {
    const good = { v: 1, kind: 'pile', photo: 0, x0: 480, y0: 992, x1: 960, y1: 1216, mm: 0.727, strength: 0.2271 };
    expect(pickPatternOf(JSON.parse(JSON.stringify({ ...good, more: 1 })))).toEqual(good);
    expect(pickPatternOf({ v: 1, kind: 'leather', even: true })).toEqual({ v: 1, kind: 'leather', even: true });
    for (const bad of [null, 'x', { ...good, v: 2 }, { ...good, kind: 'wood' }, { ...good, x1: 500 }, { ...good, x0: -1 }, { ...good, y1: 5000 }, { ...good, mm: 0 }, { ...good, mm: 3 }, { ...good, photo: 0.5 }, { ...good, strength: null }, { v: 1, kind: 'woven', even: true }]) expect(pickPatternOf(bad)).toBeNull();
  });
});

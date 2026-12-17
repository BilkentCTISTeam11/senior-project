/**
 * OC-17 A4: synthetic swatch photos for the tile, guard and finish specs: no real photo is in the repository.
 */
import sharp from 'sharp';
import type { RgbImage } from '../swatch-tile';

/** A seeded generator, so a fixture is the same on every run. */
function prng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

/** Wood-like grain: bands slanted by `angle` degrees around `base`, with fine noise; optionally a highlight or a reflection band. */
export function woodImage(width: number, height: number, options: { base?: [number, number, number]; angle?: number; seed?: number; streak?: [number, number, number]; streakShare?: number; amplitude?: number } = {}): RgbImage {
  const base = options.base ?? [125, 82, 52];
  const angle = ((options.angle ?? 20) * Math.PI) / 180;
  const rand = prng(options.seed ?? 7);
  const data = new Uint8Array(width * height * 3);
  const streakWidth = Math.round((options.streakShare ?? 0) * width);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const t = x * Math.sin(angle) + y * Math.cos(angle);
      const grain = (options.amplitude ?? 1) * (0.18 * Math.sin(t / 3.1) + 0.08 * Math.sin(t / 11.7 + 1.3) + 0.06 * (rand() - 0.5));
      const at = (y * width + x) * 3;
      const inStreak = options.streak && x >= width / 2 - streakWidth / 2 && x < width / 2 + streakWidth / 2;
      for (let c = 0; c < 3; c++) data[at + c] = inStreak ? options.streak![c]! : Math.round(Math.max(0, Math.min(255, base[c]! * (1 + grain))));
    }
  }
  return { data, width, height };
}

/** Light stripes (or, with `check`, a grid of light lines) of `stripeWidth` px every `period` px on a flat ground. */
export function stripeImage(width: number, height: number, options: { ground: [number, number, number]; stripe: [number, number, number]; period: number; stripeWidth: number; check?: boolean }): RgbImage {
  const data = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const on = x % options.period < options.stripeWidth || (options.check === true && y % options.period < options.stripeWidth);
      data.set(on ? options.stripe : options.ground, (y * width + x) * 3);
    }
  }
  return { data, width, height };
}

/** A raster as PNG bytes (lossless, so a test knows every pixel of the 'photo'). */
export const pngOf = (image: RgbImage): Promise<Buffer> => sharp(Buffer.from(image.data), { raw: { width: image.width, height: image.height, channels: 3 } }).png().toBuffer();

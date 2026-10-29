import sharp from 'sharp';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';

const output = path.resolve(__dirname, '../../../../seed/assets/surfaces');
export const textureNames = [
  'oak',
  'walnut',
  'laminate',
  'tile',
  'ceramic',
  'wallpaper',
  'carpet',
  'stone',
] as const;
async function main() {
  await mkdir(output, { recursive: true });
  for (const [name, background] of [
    ['paint-white', '#ffffff'],
    ['paint-sage', '#a3b3a1'],
  ] as const)
    await sharp({ create: { width: 1024, height: 1024, channels: 3, background } })
      .jpeg({ quality: 92 })
      .toFile(path.join(output, `${name}.jpg`));
  for (const [index, name] of textureNames.entries()) {
    const pixels = Buffer.alloc(1024 * 1024 * 3);
    const base = [
      [183, 141, 93],
      [99, 67, 46],
      [167, 155, 127],
      [190, 192, 189],
      [215, 206, 183],
      [163, 179, 161],
      [131, 126, 114],
      [153, 154, 152],
    ][index]!;
    for (let y = 0; y < 1024; y++)
      for (let x = 0; x < 1024; x++) {
        const wave = Math.sin((x * Math.PI) / 128 + 2 * Math.sin((y * Math.PI) / 512));
        const grain = Math.sin((x * Math.PI) / 4 + Math.sin((y * Math.PI) / 256)) * 3;
        const grout = (name === 'tile' || name === 'ceramic') && (x % 512 < 8 || y % 512 < 8);
        const detail =
          name === 'wallpaper'
            ? Math.cos((x * Math.PI) / 128) * Math.cos((y * Math.PI) / 128) * 12
            : wave * 10 + grain;
        for (let c = 0; c < 3; c++)
          pixels[(y * 1024 + x) * 3 + c] = Math.max(
            0,
            Math.min(255, Math.round(grout ? 115 : base[c]! + detail)),
          );
      }
    await sharp(pixels, { raw: { width: 1024, height: 1024, channels: 3 } })
      .jpeg({ quality: 92 })
      .toFile(path.join(output, `${name}.jpg`));
  }
}
void main();

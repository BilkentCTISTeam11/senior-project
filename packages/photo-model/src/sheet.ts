/** OC-01 — a contact sheet: rows of images on one canvas, for a person or a model to compare at a glance. */
import sharp, { type OverlayOptions } from 'sharp';

const GAP = 8;

/**
 * Lays `rows` out top to bottom; every image is fitted into a `cell × cell` square. Returns a JPEG. `gap` is the
 * white space around every cell: 0 gives a sheet of exactly columns × rows cells.
 */
export async function contactSheet(rows: readonly (readonly Uint8Array[])[], cell = 320, gap = GAP): Promise<Buffer> {
  const used = rows.filter((row) => row.length > 0);
  const columns = Math.max(1, ...used.map((row) => row.length));
  const width = columns * cell + (columns + 1) * gap;
  const height = Math.max(1, used.length) * cell + (used.length + 1) * gap;
  const composite: OverlayOptions[] = [];
  for (const [r, row] of used.entries()) {
    for (const [c, image] of row.entries()) {
      const tile = await sharp(image)
        .rotate()
        .resize({ width: cell, height: cell, fit: 'contain', background: '#ffffff' })
        .flatten({ background: '#ffffff' })
        .png()
        .toBuffer();
      composite.push({ input: tile, left: gap + c * (cell + gap), top: gap + r * (cell + gap) });
    }
  }
  return sharp({ create: { width, height, channels: 3, background: '#ffffff' } }).composite(composite).jpeg({ quality: 84 }).toBuffer();
}

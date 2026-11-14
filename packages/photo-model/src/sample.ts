/**
 * A sample draft and photos made from raw pixels (the same bytes everywhere), for the package's tests and for
 * `measure.ts` when no product directory is given. Not exported from the package.
 */
import sharp from 'sharp';
import { BLUEPRINT_EXAMPLE_DRAFT } from '@keyif/scene-engine/blueprint';

/** Vertical stripes, brighter towards the right: a pattern under uneven light. A PNG, 400 x 300. */
export const striped = (): Promise<Buffer> => {
  const w = 400;
  const h = 300;
  const pixels = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const value = (Math.floor(x / 10) % 2 ? 150 : 110) * (0.7 + (0.6 * x) / w);
      pixels.fill(Math.round(value), (y * w + x) * 3, (y * w + x) * 3 + 3);
    }
  }
  return sharp(pixels, { raw: { width: w, height: h, channels: 3 } }).png().toBuffer();
};

/** A grey photo with a lighter, faintly textured rectangle at x 25-75 %, y 10-90 %. A JPEG, 400 x 500. */
export const fronted = (): Promise<Buffer> => {
  const w = 400;
  const h = 500;
  const pixels = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const inside = x >= 100 && x < 300 && y >= 50 && y < 450;
      const colour = inside ? [0xe0, 0xd8, 0xc8] : [0x80, 0x80, 0x80];
      for (let c = 0; c < 3; c++) pixels[(y * w + x) * 3 + c] = colour[c]! - (inside ? (x + y) % 7 : 0);
    }
  }
  return sharp(pixels, { raw: { width: w, height: h, channels: 3 } }).jpeg({ quality: 95 }).toBuffer();
};

const swatch = { photo: 0, left: 0.25, top: 0, right: 0.75, bottom: 1, widthMm: 400, quarterTurn: false };
const repeat = { count: 1, step: { x: 0, y: 0, z: 0 } };

/**
 * The worked example with everything a photo can add: colour samples in both photos, a front photo (photo 1), tiles
 * from photo 0 on three materials (one turned a quarter), a ring and two panels. Photos: `[striped(), fronted()]`.
 */
export const RICH_DRAFT = {
  ...BLUEPRINT_EXAMPLE_DRAFT,
  materials: [
    ...BLUEPRINT_EXAMPLE_DRAFT.materials.map((m) => (m.id === 'plinth' ? { ...m, swatch } : m.id === 'body' ? { ...m, sample: { photo: 1, x: 0.5, y: 0.5 } } : m)),
    { id: 'rope', preset: 'fabric', color: '#8e8577', sample: { photo: 0, x: 0.2, y: 0.2 }, swatch: { ...swatch, quarterTurn: true } },
    { id: 'cane', preset: 'wood_matte', color: '#a07850', sample: null, swatch },
  ],
  fronts: [{ ...BLUEPRINT_EXAMPLE_DRAFT.fronts[0], photo: true }, ...BLUEPRINT_EXAMPLE_DRAFT.fronts.slice(1)],
  frontPhoto: { photo: 1, topLeft: { x: 0.25, y: 0.1 }, topRight: { x: 0.75, y: 0.1 }, bottomRight: { x: 0.75, y: 0.9 }, bottomLeft: { x: 0.25, y: 0.9 } },
  rings: [{ id: 'hoop', role: 'frame', centre: { x: 750, y: 1200, z: 300 }, normal: { x: 0, y: 0, z: 1 }, radius: 300, tube: 15, ellipse: 1, arcStart: 0, arcEnd: 360, material: 'rope', mirror: 'none', repeat }],
  panels: [
    { id: 'seat', role: 'panel', ring: 'hoop', centre: { x: 0, y: 0, z: 0 }, normal: { x: 0, y: 0, z: 0 }, halfWidth: 0, halfHeight: 0, thickness: 0, fill: { kind: 'cords', layout: 'radial', count: 12, cordRadius: 3, angle: 0, hub: 0, sag: 0, hubRadius: 30, dome: 0 }, material: 'rope', mirror: 'none', repeat },
    { id: 'top', role: 'top', ring: null, centre: { x: 750, y: 300, z: 300 }, normal: { x: 0, y: 1, z: 0 }, halfWidth: 200, halfHeight: 200, thickness: 20, fill: { kind: 'woven', layout: 'parallel', count: 10, cordRadius: 3, angle: 0, hub: 0, sag: 0, hubRadius: 0, dome: 0 }, material: 'cane', mirror: 'none', repeat },
  ],
};

export const ALL_ON = { colour: 'sampled', frontPhoto: true, swatch: true } as const;

import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { pngOf as png, stripeImage, woodImage } from './__fixtures__/swatch-fixtures';
import {
  deltaE2000, glareOf, isGlare, linearToSrgb255, seamlessTile, seamRatio, srgbToLab, swatchDeltaE, swatchTexture, SWATCH_BAND, SWATCH_MAX_DELTA_E,
  SWATCH_MAX_EDGE, type RgbImage,
} from './swatch-tile';

const raw = async (jpeg: Buffer): Promise<RgbImage> => {
  const { data, info } = await sharp(jpeg).raw().toBuffer({ resolveWithObject: true });
  return { data: new Uint8Array(data), width: info.width, height: info.height };
};
const flop = (image: RgbImage): RgbImage => {
  const out = new Uint8Array(image.data.length);
  for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) for (let c = 0; c < 3; c++) out[(y * image.width + x) * 3 + c] = image.data[(y * image.width + (image.width - 1 - x)) * 3 + c]!;
  return { ...image, data: out };
};
const meanAbs = (a: RgbImage, b: RgbImage): number => a.data.reduce((sum, v, i) => sum + Math.abs(v - b.data[i]!), 0) / a.data.length;
const crop = (image: RgbImage, width: number, height: number): RgbImage => {
  const out = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y++) out.set(image.data.subarray(y * image.width * 3, (y * image.width + width) * 3), y * width * 3);
  return { data: out, width, height };
};

describe('OC-17 A4: the seamless tile (offset cross-fade, never mirrored)', () => {
  it('repeats without a seam where a plain crop shows one, and keeps the region itself past the band', () => {
    const patch = woodImage(300, 200);
    const tile = seamlessTile(patch);
    expect(tile.width).toBe(300 - Math.round(SWATCH_BAND * 300));
    expect(tile.height).toBe(200 - Math.round(SWATCH_BAND * 200));
    const plain = seamRatio(crop(patch, tile.width, tile.height));
    const ours = seamRatio(tile);
    // A plain crop of a slanted grain steps hard at its edges; the cross-faded tile steps like its own neighbouring pixels.
    expect(plain.across).toBeGreaterThan(2.5);
    expect(plain.down).toBeGreaterThan(2.5);
    expect(ours.across).toBeLessThan(1.5);
    expect(ours.down).toBeLessThan(1.5);
    // Past the band nothing is blended: the grain keeps its direction and scale.
    const b = Math.round(SWATCH_BAND * 300);
    const bY = Math.round(SWATCH_BAND * 200);
    for (const [x, y] of [[b, bY], [tile.width - 1, tile.height - 1], [150, 100]] as const) {
      for (let c = 0; c < 3; c++) expect(tile.data[(y * tile.width + x) * 3 + c]).toBe(patch.data[(y * 300 + x) * 3 + c]);
    }
  });

  it('has no mirror symmetry: the tile is not its own mirror image (a mirrored 2x2 tile is, exactly)', () => {
    const tile = seamlessTile(woodImage(256, 256, { angle: 30 }));
    const mirrored = flop(tile);
    // Two unrelated crops of the same grain differ by about this much; a mirror tile's halves differ by 0.
    const unrelated = meanAbs(crop(woodImage(256, 256, { angle: 30, seed: 1 }), tile.width, tile.height), crop(woodImage(256, 256, { angle: -30, seed: 2 }), tile.width, tile.height));
    expect(meanAbs(tile, mirrored)).toBeGreaterThan(0.5 * unrelated);
    // And the tile's left half is not the mirror of its right half (F0's diamond came from exactly that).
    const half = Math.floor(tile.width / 2);
    let same = 0;
    for (let y = 0; y < tile.height; y++) for (let x = 0; x < half; x++) if (tile.data[(y * tile.width + x) * 3] === tile.data[(y * tile.width + (tile.width - 1 - x)) * 3]) same++;
    expect(same / (half * tile.height)).toBeLessThan(0.2);
  });
});

describe('OC-17 A4: the colour guard (CIEDE2000, kL = 2)', () => {
  it('matches the published CIEDE2000 test pairs (Sharma et al. 2005, kL = 1)', () => {
    expect(deltaE2000([50, 2.6772, -79.7751], [50, 0, -82.7485])).toBeCloseTo(2.0425, 3);
    expect(deltaE2000([50, -1.3802, -84.2814], [50, 0, -82.7485])).toBeCloseTo(1.0, 3);
    expect(deltaE2000([2.0776, 0.0795, -1.135], [0.9033, -0.0636, -0.5514])).toBeCloseTo(0.9082, 3);
  });

  it('a blue sofa is far from a cream chair; a walnut patch lit brighter is near its walnut', () => {
    expect(swatchDeltaE([60, 80, 150], [236, 226, 204])).toBeGreaterThan(SWATCH_MAX_DELTA_E * 2);
    expect(swatchDeltaE([150, 100, 64], [125, 82, 52])).toBeLessThan(SWATCH_MAX_DELTA_E / 2);
  });

  it('reads a glTF colour factor as linear', () => {
    expect(linearToSrgb255([0.2159, 0.2159, 0.2159]).map(Math.round)).toEqual([128, 128, 128]);
    expect(srgbToLab([255, 255, 255])[0]).toBeCloseTo(100, 2);
  });
});

describe('OC-17 A4: the glare guard', () => {
  it('blown highlights (luminance > 0.92, saturation < 0.08 on more than 8 %) are glare', async () => {
    const shares = await glareOf(woodImage(200, 200, { streak: [250, 250, 248], streakShare: 0.12 }));
    expect(shares.glare).toBeGreaterThan(0.08);
    expect(isGlare(shares)).toBe(true);
  });

  it('a reflection band that is not blown (a window on dark lacquer, luminance about 0.75) is caught by the reflection rule', async () => {
    const shares = await glareOf(woodImage(400, 300, { base: [70, 42, 25], streak: [190, 188, 185], streakShare: 0.2 }));
    expect(shares.glare).toBe(0);
    expect(shares.reflection).toBeGreaterThan(0.08);
    expect(isGlare(shares)).toBe(true);
  });

  it('a fine light pattern on a dark saturated ground (a pinstripe, a check) is not a reflection: the rule reads a low-pass copy', async () => {
    for (const period of [8, 24, 40]) {
      const stripes = stripeImage(1280, 800, { ground: [120, 20, 24], stripe: [232, 224, 214], period, stripeWidth: period / 4 });
      expect(isGlare(await glareOf(stripes))).toBe(false);
      const checks = stripeImage(1280, 800, { ground: [20, 40, 110], stripe: [230, 230, 225], period, stripeWidth: period / 4, check: true });
      expect(isGlare(await glareOf(checks))).toBe(false);
    }
  });

  it('a neutral material (black lacquer) with a grey reflection band is refused: the saturation floor; a fine grey pinstripe on black is not', async () => {
    const band = await glareOf(woodImage(400, 300, { base: [22, 22, 22], amplitude: 0.2, streak: [150, 150, 150], streakShare: 0.2 }));
    expect(band.glare).toBe(0);
    expect(band.reflection).toBeGreaterThan(0.08);
    expect(isGlare(band)).toBe(true);
    const pinstripe = stripeImage(1280, 800, { ground: [22, 22, 22], stripe: [150, 150, 150], period: 12, stripeWidth: 3 });
    expect(isGlare(await glareOf(pinstripe))).toBe(false);
  });

  it('plain wood and a pale cream fabric of soft texture are not glare', async () => {
    expect(isGlare(await glareOf(woodImage(200, 200)))).toBe(false);
    expect(isGlare(await glareOf(woodImage(200, 200, { base: [228, 218, 196], angle: 0, amplitude: 0.3 })))).toBe(false);
  });

  it('recorded finding: §7\'s blown-highlight rule refuses a near-white material whose texture reaches white (it keeps its flat colour)', async () => {
    const shares = await glareOf(woodImage(200, 200, { base: [228, 218, 196], angle: 0 }));
    expect(shares.glare).toBeGreaterThan(0.08);
    expect(isGlare(shares)).toBe(true);
  });
});

describe('OC-17 A4: swatchTexture', () => {
  it('cuts the region, flattens it, tiles it at most 1024 px; one repeat is the tile\'s real size; the same bytes every time', async () => {
    const photo = await png(woodImage(1600, 1000));
    const region = { x0: 100, y0: 100, x1: 1500, y1: 900 };
    const a = await swatchTexture(photo, region, 420, [125, 82, 52]);
    const b = await swatchTexture(photo, region, 420, [125, 82, 52]);
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(createHash('sha256').update(a.jpeg).digest('hex')).toBe(createHash('sha256').update(b.jpeg).digest('hex'));
    expect(Math.max(a.width, a.height)).toBeLessThanOrEqual(SWATCH_MAX_EDGE);
    const decoded = await raw(a.jpeg);
    expect([decoded.width, decoded.height]).toEqual([a.width, a.height]);
    // The patch (1400 px for 420 mm) is worked at 1280 px; the tile is 80 % of it: 336 mm across, 192 mm down.
    expect(a.repeatMm[0]).toBeCloseTo(420 * 0.8, 0);
    expect(a.repeatMm[1]).toBeCloseTo(420 * (800 / 1400) * 0.8, 0);
    // After JPEG the block edges add a little to any column step, so the measure is held against a plain crop of the same
    // photo at the same size, encoded alike (the raw tile is about 1.0, see above).
    const plainJpeg = await sharp(photo).extract({ left: 100, top: 100, width: 1400, height: 800 }).resize(1280, 731).extract({ left: 0, top: 0, width: a.width, height: a.height }).jpeg({ quality: 85 }).toBuffer();
    const plain = seamRatio(await raw(plainJpeg));
    const ours = seamRatio(decoded);
    expect(ours.across).toBeLessThan(0.5 * plain.across);
    expect(ours.down).toBeLessThan(0.5 * plain.down);
    expect(a.deltaE).not.toBeNull();
  });

  it('refuses a swatch whose colour is far from the material (SWATCH_COLOUR) and one with glare (SWATCH_GLARE)', async () => {
    const blue = await png(woodImage(400, 400, { base: [60, 80, 150] }));
    const colour = await swatchTexture(blue, { x0: 0, y0: 0, x1: 400, y1: 400 }, 200, [236, 226, 204]);
    expect(colour).toMatchObject({ ok: false, code: 'SWATCH_COLOUR' });
    expect(colour.deltaE!).toBeGreaterThan(SWATCH_MAX_DELTA_E);
    const shiny = await png(woodImage(400, 400, { base: [70, 42, 25], streak: [190, 188, 185], streakShare: 0.2 }));
    expect(await swatchTexture(shiny, { x0: 0, y0: 0, x1: 400, y1: 400 }, 200, [70, 42, 25])).toMatchObject({ ok: false, code: 'SWATCH_GLARE' });
    expect(await swatchTexture(Buffer.from('not an image'), { x0: 0, y0: 0, x1: 100, y1: 100 }, 200, null)).toMatchObject({ ok: false, code: 'SWATCH_UNREADABLE' });
  });
});

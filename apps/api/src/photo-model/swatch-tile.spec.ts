import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { pngOf as png, stripeImage, woodImage } from './__fixtures__/swatch-fixtures';
import {
  colourPasses, deltaE2000, glareOf, isGlare, linearToSrgb255, seamlessTile, seamRatio, srgbToLab, swatchDeltaE, swatchDeltaL, swatchTexture, swatchTextureOf, SWATCH_BAND,
  SWATCH_MAX_DELTA_E, SWATCH_MAX_DELTA_L, SWATCH_MAX_EDGE, type RgbImage,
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

  it('texture fixes: the measured cases (region means against the declared mat() colours, sRGB) fall on the right side of both bounds', () => {
    const verdict = (mean: number[], declared: number[]) => {
      const sRgb = declared.map((v) => v * 255);
      return { deltaE: swatchDeltaE(mean, sRgb), deltaL: swatchDeltaL(mean, sRgb), passes: colourPasses(swatchDeltaE(mean, sRgb), swatchDeltaL(mean, sRgb)) };
    };
    // Refused: the coffee table's dim pedestal patch (run 808bfdf8: 17.2 in version 1, 19.7 after the lighter revision; F0's
    // champagne 16.0), and F0's armchair patch half on the floor, which the colour distance alone passes (10.9) and the
    // lightness bound refuses (L* 30 darker).
    for (const declared of [[0.74, 0.67, 0.55], [0.82, 0.75, 0.62], [0.72, 0.66, 0.57]]) {
      const pedestal = verdict([97, 88, 78], declared);
      expect(pedestal.deltaE).toBeGreaterThan(SWATCH_MAX_DELTA_E);
      expect(pedestal.deltaL).toBeLessThan(-SWATCH_MAX_DELTA_L);
      expect(pedestal.passes).toBe(false);
    }
    const halfFloor = verdict([152, 149, 138], [0.93, 0.91, 0.85]);
    expect(halfFloor.deltaE).toBeLessThan(SWATCH_MAX_DELTA_E);
    expect(halfFloor.deltaL).toBeLessThan(-SWATCH_MAX_DELTA_L);
    expect(halfFloor.passes).toBe(false);
    // Accepted: F0's oak tops (konsol run3, opusmed, sonnet), walnut tops (sehpa run2, run3, haiku) and the coffee table's
    // walnut grain against the run's own darker declared colour (L* 15 lighter, the widest good case).
    for (const [mean, declared] of [
      [[178, 165, 130], [0.80, 0.67, 0.49]], [[173, 160, 124], [0.80, 0.67, 0.48]], [[151, 137, 106], [0.76, 0.62, 0.42]],
      [[85, 60, 42], [0.30, 0.18, 0.10]], [[82, 56, 37], [0.30, 0.18, 0.11]], [[86, 63, 45], [0.33, 0.20, 0.13]], [[86, 61, 43], [0.2, 0.11, 0.065]],
    ] as [number[], number[]][]) expect(verdict(mean, declared).passes).toBe(true);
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

  it('texture fixes: a patch of the right hue but much darker than the material is refused by the lightness bound', async () => {
    // A light champagne pedestal photographed in shade: the hue matches, the exposure does not.
    const dim = await png(woodImage(300, 300, { base: [97, 88, 78], amplitude: 0.2 }));
    const out = await swatchTexture(dim, { x0: 0, y0: 0, x1: 300, y1: 300 }, 120, [189, 171, 140]);
    expect(out).toMatchObject({ ok: false, code: 'SWATCH_COLOUR' });
    expect(out.deltaL!).toBeLessThan(-SWATCH_MAX_DELTA_L);
  });
});

/** Wood with a broad reflection over its left `share` of the width (a window on a gloss top, or the rug beside it). */
function reflectedWood(width: number, height: number, share: number): RgbImage {
  const image = woodImage(width, height, { base: [86, 61, 43] });
  for (let y = 0; y < height; y++) for (let x = 0; x < Math.round(width * share); x++) image.data.set([190, 188, 185], (y * width + x) * 3);
  return image;
}

describe('OC-17 texture fixes: candidates and the window search', () => {
  it('a region the glare guard refuses gives its least reflective window that passes both guards; the window keeps the mm per pixel', async () => {
    const photo = await png(reflectedWood(600, 400, 0.3));
    const region = { x0: 0, y0: 0, x1: 600, y1: 400 };
    const out = await swatchTexture(photo, region, 300, [86, 61, 43]);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out).toMatchObject({ candidate: 0, window: true, glare: { glare: 0, reflection: 0 } });
    // The window lies right of the reflection (x ≥ 180) and inside the region.
    expect(out.region.x0).toBeGreaterThanOrEqual(180);
    expect(out.region.x1).toBeLessThanOrEqual(600);
    // 600 px were 300 mm: a 300 px window is 150 mm, its tile (less the band) 120 mm.
    expect(out.repeatMm[0]).toBeCloseTo(((out.region.x1 - out.region.x0) / 2) * (1 - SWATCH_BAND), 0);
    expect(Math.abs(out.deltaL!)).toBeLessThan(5);
  });

  it('a window wholly inside a broad, even reflection reads no reflection pixels, but the colour and lightness guards refuse it', async () => {
    // An even reflection over the middle 40 %: the whole region is glare. Every window mostly inside the reflection has no
    // pixel above its own median (reflection share 0) and would win on reflection alone; each is too light, so none is used.
    const photo = await png(woodImage(600, 400, { base: [86, 61, 43], streak: [190, 188, 185], streakShare: 0.4 }));
    const out = await swatchTexture(photo, { x0: 0, y0: 0, x1: 600, y1: 400 }, 300, [86, 61, 43]);
    expect(out).toMatchObject({ ok: false, code: 'SWATCH_GLARE' });
    const inside = await glareOf(woodImage(200, 200, { base: [190, 188, 185], amplitude: 0 }));
    expect(isGlare(inside)).toBe(false);
    expect(colourPasses(swatchDeltaE([190, 188, 185], [86, 61, 43]), swatchDeltaL([190, 188, 185], [86, 61, 43]))).toBe(false);
  });

  it('keeps the guard for a genuinely reflective pick: a reflection across the middle leaves no clean window', async () => {
    const shiny = await png(woodImage(400, 400, { base: [70, 42, 25], streak: [190, 188, 185], streakShare: 0.2 }));
    expect(await swatchTexture(shiny, { x0: 0, y0: 0, x1: 400, y1: 400 }, 200, [70, 42, 25])).toMatchObject({ ok: false, code: 'SWATCH_GLARE' });
  });

  it('candidates: the first whose whole region passes is used, in the agent\'s order; a colour refusal is not searched for windows', async () => {
    const blue = await png(woodImage(400, 400, { base: [60, 80, 150] }));
    const wood = await png(woodImage(400, 400, { base: [125, 82, 52] }));
    const both = await swatchTextureOf([
      { photo: blue, region: { x0: 0, y0: 0, x1: 400, y1: 400 }, widthMm: 200 },
      { photo: null, region: { x0: 0, y0: 0, x1: 400, y1: 400 }, widthMm: 200 },
      { photo: wood, region: { x0: 0, y0: 0, x1: 400, y1: 400 }, widthMm: 200 },
    ], [125, 82, 52]);
    expect(both).toMatchObject({ ok: true, candidate: 2, window: false, region: { x0: 0, y0: 0, x1: 400, y1: 400 } });
    // A region mostly of another material with a strip of the right one: refused for its colour, not searched.
    const mixed = woodImage(400, 400, { base: [60, 80, 150] });
    const strip = woodImage(400, 400, { base: [125, 82, 52] });
    for (let y = 0; y < 400; y++) mixed.data.set(strip.data.subarray(y * 1200 + 600, y * 1200 + 1200), y * 1200 + 600);
    const out = await swatchTextureOf([{ photo: await png(mixed), region: { x0: 0, y0: 0, x1: 400, y1: 400 }, widthMm: 200 }], [125, 82, 52]);
    expect(out).toMatchObject({ ok: false, code: 'SWATCH_COLOUR' });
    // Nothing readable at all.
    expect(await swatchTextureOf([{ photo: null, region: { x0: 0, y0: 0, x1: 400, y1: 400 }, widthMm: 200 }], null)).toMatchObject({ ok: false, code: 'SWATCH_UNREADABLE' });
  });

  it('across candidates: when no whole region passes, the least reflective passing window of any glare-refused candidate is used', async () => {
    const half = await png(reflectedWood(600, 400, 0.45));
    const third = await png(reflectedWood(600, 400, 0.25));
    const out = await swatchTextureOf([
      { photo: half, region: { x0: 0, y0: 0, x1: 600, y1: 400 }, widthMm: 300 },
      { photo: third, region: { x0: 0, y0: 0, x1: 600, y1: 400 }, widthMm: 300 },
    ], [86, 61, 43]);
    expect(out).toMatchObject({ ok: true, window: true });
    // Both have clean windows; the tie on reflection is broken by the colour, then the larger window: the second photo's
    // 0.75 windows fit right of its reflection, the first's do not.
    if (out.ok) expect(out.region.x1 - out.region.x0).toBe(450);
  });
});

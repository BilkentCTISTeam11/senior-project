import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { pngOf as png, stripeImage, woodImage } from './__fixtures__/swatch-fixtures';
import {
  bandMedian, bimodalSplit, colourPasses, colourRegionErosion, colourRegionMinArea, combineColourRegions, COLOUR_REGION_MAX_SPREAD, deltaE2000, f2ColourPasses, flattenLighting, flattenLightingFloat,
  gainsInRange, gainsOf, glareOf, isBimodal, isGlare, lightOf, linearToLab, linearToSrgb255, luminanceYOf, luminanceYOfLinear, meanLinear, meanLuminanceY, measureColourRegion, normaliseColour,
  mixedShare, seamlessTile, seamlessTileFloat, seamRatio, srgbToLab, SWATCH_MIXED_MAX_SHARE, swatchDeltaE, swatchDeltaE4, swatchDeltaL, swatchTexture, swatchTextureOf, SWATCH_BAND, SWATCH_CLIP_MAX_SHARE, SWATCH_F2_GUARDS, SWATCH_MAX_DELTA_E,
  SWATCH_MAX_DELTA_L, SWATCH_MAX_EDGE, type FloatImage, type RgbImage, type SwatchReference,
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

const sha = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
/** A raster of one colour. */
const flat = (width: number, height: number, rgb: [number, number, number]): RgbImage => {
  const data = new Uint8Array(width * height * 3);
  for (let p = 0; p < width * height; p++) data.set(rgb, p * 3);
  return { data, width, height };
};
/** The cream chair's patch of OC-21 that lay half on the floor: its mean is [152, 149, 138], as measured. */
const halfOnFloor = (): RgbImage => {
  const image = flat(400, 400, [236, 226, 204]);
  for (let y = 0; y < 400; y++) for (let x = 200; x < 400; x++) image.data.set([68, 72, 72], (y * 400 + x) * 3);
  return image;
};

describe('OC-27 B1 (f2): linear light, the bimodal test, the normalisation', () => {
  it('Y is the mean of every pixel in linear light, not the Y of the encoded mean colour', () => {
    expect(luminanceYOf([255, 255, 255])).toBeCloseTo(1, 4);
    expect(luminanceYOf([0, 0, 0])).toBe(0);
    expect(meanLuminanceY(flat(4, 4, [119, 119, 119]))).toBeCloseTo(luminanceYOf([119, 119, 119]), 6);
    // Half black, half white: the mean Y is 0.5; the Y of the mean colour (127.5) is about 0.21.
    const half = flat(2, 1, [0, 0, 0]);
    half.data.set([255, 255, 255], 3);
    expect(meanLuminanceY(half)).toBeCloseTo(0.5, 4);
    expect(luminanceYOf([127.5, 127.5, 127.5])).toBeLessThan(0.22);
  });

  it('bimodal: a patch half on the floor and wide stripes are two clusters; a weave, a lighting gradient, wood and a flat colour are one', async () => {
    expect(await isBimodal(halfOnFloor())).toBe(true);
    expect(await isBimodal(stripeImage(400, 400, { ground: [40, 40, 120], stripe: [220, 210, 190], period: 80, stripeWidth: 40 }))).toBe(true);
    expect(await isBimodal(stripeImage(400, 400, { ground: [90, 60, 45], stripe: [130, 95, 70], period: 6, stripeWidth: 3 }))).toBe(false);
    const gradient = flat(400, 400, [0, 0, 0]);
    for (let y = 0; y < 400; y++) for (let x = 0; x < 400; x++) { const v = 60 + (x / 399) * 150; gradient.data.set([Math.round(v), Math.round(v * 0.8), Math.round(v * 0.6)], (y * 400 + x) * 3); }
    expect(await isBimodal(gradient)).toBe(false);
    expect(await isBimodal(woodImage(400, 300))).toBe(false);
    expect(await isBimodal(flat(64, 64, [120, 90, 70]))).toBe(false);
  });

  it('the split needs both shares, the separation and the gap: a 10 % second cluster is not bimodal; two close levels are not either', () => {
    const values = (low: number, high: number, share: number, n = 1000) => Float64Array.from({ length: n }, (_, i) => (i < n * share ? high : low));
    expect(bimodalSplit(values(30, 70, 0.5)).bimodal).toBe(true);
    expect(bimodalSplit(values(30, 70, 0.1)).bimodal).toBe(false);
    expect(bimodalSplit(values(30, 36, 0.5)).bimodal).toBe(false);
  });

  it('normalises a tile\'s mean colour per channel in linear light: the mean equals the reference in L*, a* and b*; the texture keeps its variation', () => {
    // A washed-out close-up (R:B about 1.3, as the armchair's fabric) to a saturated reference (R:B about 2.3).
    const tile = floatOf(woodImage(300, 200, { base: [121, 101, 93] }));
    const reference = srgbLinear([66, 41, 32]);
    const out = normaliseColour(tile, reference);
    expect(out.capped).toBe(false);
    expect(out.clipped).toBe(0);
    // Darkening every channel, blue the most: the chroma comes back, which one gain for Y could not do.
    expect(out.gains[2]).toBeLessThan(out.gains[1]);
    expect(out.gains[1]).toBeLessThan(out.gains[0]);
    expect(out.gains[0]).toBeLessThan(1);
    const got = linearToLab(meanLinear(out.image));
    const want = linearToLab(reference);
    for (let i = 0; i < 3; i++) expect(Math.abs(got[i]! - want[i]!)).toBeLessThan(0.6);
    // Relative variation kept: a pixel twice another's linear value stays about twice it.
    const light = (image: RgbImage, p: number) => [0, 1, 2].map((c) => srgbLinear([image.data[p * 3 + c]!, 0, 0])[0]!);
    const before = woodImage(300, 200, { base: [121, 101, 93] });
    const ratio = (image: RgbImage) => light(image, 10)[0]! / light(image, 4000)[0]!;
    expect(ratio(out.image) / ratio(before)).toBeCloseTo(1, 1);
  });

  it('clipping: brightening is capped where more than 1 % of the pixels would clip in some channel; one factor scales all three gains', () => {
    // A dark tile with a 5 % highlight band: lifting it to a light reference would blow the band out.
    const tile = flat(100, 100, [40, 30, 25]);
    for (let y = 0; y < 100; y++) for (let x = 0; x < 5; x++) tile.data.set([200, 200, 200], (y * 100 + x) * 3);
    const reference = srgbLinear([200, 180, 160]);
    const uncapped = gainsOf(meanLinear(tile), reference);
    const out = normaliseColour(floatOf(tile), reference);
    expect(out.capped).toBe(true);
    expect(Math.max(...out.gains)).toBeGreaterThanOrEqual(1);
    expect(out.clipped).toBeLessThanOrEqual(SWATCH_CLIP_MAX_SHARE);
    // The cap keeps the gains' proportions (one factor on all three).
    for (let c = 1; c < 3; c++) expect(out.gains[c]! / out.gains[0]!).toBeCloseTo(uncapped[c]! / uncapped[0]!, 6);
    // Without the band, a lift that clips nothing is not capped; darkening is never capped.
    expect(normaliseColour(floatOf(flat(100, 100, [40, 30, 25])), srgbLinear([60, 45, 38])).capped).toBe(false);
    expect(normaliseColour(floatOf(tile), srgbLinear([20, 15, 12])).capped).toBe(false);
  });

  it('one guard set per reference type, at its edges: gains 0.02-3 per channel with max/min ≤ 6; Y ratio 0.2-5 (pinned, revised) or from 0.2 up (measured)', () => {
    for (const source of ['pinned', 'revised', 'measured'] as const) {
      const guards = SWATCH_F2_GUARDS[source];
      expect(guards).toMatchObject({ minGain: 0.02, maxGain: 3, maxGainSpread: 6, minYRatio: 0.2, maxDeltaE4: 12 });
      expect(gainsInRange([0.02, 0.05, 0.1], guards)).toBe(true);
      expect(gainsInRange([0.0199, 0.05, 0.1], guards)).toBe(false);
      expect(gainsInRange([3, 2, 1], guards)).toBe(true);
      expect(gainsInRange([3.01, 2, 1], guards)).toBe(false);
      expect(gainsInRange([0.3, 0.1, 0.05], guards)).toBe(true);
      expect(gainsInRange([0.3, 0.1, 0.049], guards)).toBe(false);
      expect(gainsInRange([Infinity, 1, 1], guards)).toBe(false);
      expect(f2ColourPasses(0.2, 12, guards)).toBe(true);
      expect(f2ColourPasses(0.19, 3, guards)).toBe(false);
      expect(f2ColourPasses(1, 12.01, guards)).toBe(false);
    }
    expect(f2ColourPasses(5, 3, SWATCH_F2_GUARDS.pinned)).toBe(true);
    expect(f2ColourPasses(5.01, 3, SWATCH_F2_GUARDS.pinned)).toBe(false);
    expect(f2ColourPasses(5.01, 3, SWATCH_F2_GUARDS.revised)).toBe(false);
    // OC-27 §5.0f: a measured reference bounds only brightening (Y ratio under 1): darkening the tile is harmless. Paid run
    // 5e548f91's fabric close-up was 13.2x the measured overview colour (refused at the old 10x, so shipped flat).
    expect(SWATCH_F2_GUARDS.measured.maxYRatio).toBe(Number.POSITIVE_INFINITY);
    for (const yRatio of [10, 10.01, 13.2, 40]) expect(f2ColourPasses(yRatio, 3, SWATCH_F2_GUARDS.measured)).toBe(true);
    expect(f2ColourPasses(13.2, 12.01, SWATCH_F2_GUARDS.measured)).toBe(false);
    expect(f2ColourPasses(0.19, 3, SWATCH_F2_GUARDS.measured)).toBe(false);
    // Darkening stays bounded per channel: a gain under 0.02 (a patch 50x and more too bright) is not normalised.
    expect(gainsInRange([0.124, 0.057, 0.054], SWATCH_F2_GUARDS.measured)).toBe(true);
    expect(gainsInRange([0.03, 0.019, 0.02], SWATCH_F2_GUARDS.measured)).toBe(false);
  });

  it('calibration on the OC-21 measured means (§4.2 "Calibration"), as a pinned or revised colour: the verdict path per case, against the f1 verdicts', () => {
    // Means only (no pixels): the gains and the ratio are taken on each mean colour in linear light.
    const verdicts = (mean: number[], declaredFraction: number[]) => {
      const declared = declaredFraction.map((v) => v * 255);
      const f1 = colourPasses(swatchDeltaE(mean, declared), swatchDeltaL(mean, declared));
      const [m, ref] = [srgbLinear(mean), srgbLinear(declared)];
      const guards = SWATCH_F2_GUARDS.pinned;
      const gains = gainsOf(m, ref);
      if (!gainsInRange(gains, guards)) return { f1, path: 'GAIN_OUT_OF_RANGE', f2: f1 };
      const yRatio = luminanceYOfLinear(m) / luminanceYOfLinear(ref);
      return { f1, path: 'NORMALISE', f2: f2ColourPasses(yRatio, swatchDeltaE4(m, ref), guards), yRatio };
    };
    // The dim pedestal (run 808bfdf8 v1 and v2, F0's champagne): f1 refused all three for lightness. Brightening it to the
    // declared colour needs a gain of about 4 (over 3): it is not normalised, the f1 guards keep refusing it (the rejected
    // luminance-only f2 passed two of them).
    for (const declared of [[0.74, 0.67, 0.55], [0.82, 0.75, 0.62], [0.72, 0.66, 0.57]]) expect(verdicts([97, 88, 78], declared)).toMatchObject({ f1: false, path: 'GAIN_OUT_OF_RANGE', f2: false });
    // F0's patch half on the floor: its MEAN passes the guard set (ratio about 0.37); only the bimodal test catches it (above).
    expect(verdicts([152, 149, 138], [0.93, 0.91, 0.85])).toMatchObject({ f1: false, path: 'NORMALISE', f2: true });
    // The good oak and walnut tops pass both; the coffee table's +15 L* walnut is normalised, under 5x.
    for (const [mean, declared] of [
      [[178, 165, 130], [0.80, 0.67, 0.49]], [[173, 160, 124], [0.80, 0.67, 0.48]], [[151, 137, 106], [0.76, 0.62, 0.42]],
      [[85, 60, 42], [0.30, 0.18, 0.10]], [[82, 56, 37], [0.30, 0.18, 0.11]], [[86, 63, 45], [0.33, 0.20, 0.13]], [[86, 61, 43], [0.2, 0.11, 0.065]],
    ] as [number[], number[]][]) expect(verdicts(mean, declared)).toMatchObject({ f1: true, path: 'NORMALISE', f2: true });
    expect(verdicts([86, 61, 43], [0.2, 0.11, 0.065]).yRatio!).toBeLessThan(SWATCH_F2_GUARDS.pinned.maxYRatio);
    // A blue sofa for a cream chair: refused (its red gain is about 18: the f1 guards hold it, and refuse its hue).
    expect(verdicts([60, 80, 150], [236 / 255, 226 / 255, 204 / 255])).toMatchObject({ f1: false, path: 'GAIN_OUT_OF_RANGE', f2: false });
  });

  it('the edge case (§4.2a correction 2): the armchair\'s fabric close-up against a measured overview colour normalises; the same ratio against a pin is refused', () => {
    // Measured on run 4a58fb15 (linear light): the close-up's per-pixel mean (photo 9) and the prototype's seat-and-back
    // colour (sRGB 66, 41, 32). §4.2a's "Y ratio ≈ 4.97" is the Y of the close-up's encoded mean colour; per pixel it is 5.45.
    const closeUp: [number, number, number] = [0.20764, 0.14303, 0.12365];
    const reference = srgbLinear([66, 41, 32]);
    const yRatio = luminanceYOfLinear(closeUp) / luminanceYOfLinear(reference);
    const gains = gainsOf(closeUp, reference);
    expect(yRatio).toBeCloseTo(5.45, 1);
    expect(luminanceYOf([121, 101, 93]) / luminanceYOf([66, 41, 32])).toBeCloseTo(4.97, 1);
    expect(gains[2]).toBeCloseTo(0.117, 2);
    const deltaE4 = swatchDeltaE4(closeUp, reference);
    expect(gainsInRange(gains, SWATCH_F2_GUARDS.measured) && f2ColourPasses(yRatio, deltaE4, SWATCH_F2_GUARDS.measured)).toBe(true);
    expect(f2ColourPasses(yRatio, deltaE4, SWATCH_F2_GUARDS.pinned)).toBe(false);
    // The shell's camera-facing back alone (7.8x, blue gain 0.094) still normalises against a measured colour.
    const back: [number, number, number] = [0.0382, 0.01521, 0.01161];
    expect(gainsInRange(gainsOf(closeUp, back), SWATCH_F2_GUARDS.measured)).toBe(true);
    expect(f2ColourPasses(luminanceYOfLinear(closeUp) / luminanceYOfLinear(back), swatchDeltaE4(closeUp, back), SWATCH_F2_GUARDS.measured)).toBe(true);
  });
});

describe('OC-27 B1 (f2): the float tile', () => {
  it('flattenLighting is the float flatten rounded (the same bytes); the float tile rounded is the byte tile within one level', async () => {
    const image = woodImage(240, 180, { base: [150, 110, 80], angle: 35 });
    const light = await lightOf(image);
    const float = flattenLightingFloat(image, light);
    const bytes = flattenLighting(image, light);
    expect(Uint8Array.from(float.data, (v) => Math.round(Math.max(0, Math.min(255, v))))).toEqual(bytes.data);
    const tile = seamlessTile(bytes);
    const tileF = seamlessTileFloat(float);
    expect([tileF.width, tileF.height]).toEqual([tile.width, tile.height]);
    let worst = 0;
    for (let i = 0; i < tile.data.length; i++) worst = Math.max(worst, Math.abs(Math.round(Math.max(0, Math.min(255, tileF.data[i]!))) - tile.data[i]!));
    expect(worst).toBeLessThanOrEqual(1);
  });
});

describe('OC-27 §4.2a correction 3: colour regions', () => {
  it('a thin 20 px post with floor around it reads the wood, not the floor: the box is eroded at its edges', async () => {
    const photo = flat(1536, 2048, [205, 180, 145]);
    for (let y = 1000; y < 1200; y++) for (let x = 700; x < 720; x++) photo.data.set([87, 59, 34], (y * 1536 + x) * 3);
    const wood = srgbLinear([87, 59, 34]);
    // The box overlaps the post by 2 px of floor on each side (24 x 200 = 4800 px, over the 600 px minimum).
    const read = await measureColourRegion(await png(photo), { x0: 698, y0: 1000, x1: 722, y1: 1200 });
    expect(read.ok).toBe(true);
    if (read.ok) for (let c = 0; c < 3; c++) expect(read.linear[c]).toBeCloseTo(wood[c]!, 6);
    expect(colourRegionErosion({ x0: 698, y0: 1000, x1: 722, y1: 1200 })).toBe(4);
    // A box half a post wide on the floor holds a second cluster: refused, not averaged.
    expect(await measureColourRegion(await png(photo), { x0: 690, y0: 1000, x1: 730, y1: 1200 })).toEqual({ ok: false, code: 'REGION_MIXED' });
  });

  it('the area bounds, scaled with the photo; no minimum side; the eroded box at least one pixel', async () => {
    expect(colourRegionMinArea({ width: 1536, height: 2048 })).toBe(600);
    expect(colourRegionMinArea({ width: 768, height: 1024 })).toBe(150);
    const photo = await png(flat(1536, 2048, [87, 59, 34]));
    expect((await measureColourRegion(photo, { x0: 100, y0: 100, x1: 120, y1: 130 })).ok).toBe(true);
    expect(await measureColourRegion(photo, { x0: 100, y0: 100, x1: 120, y1: 129 })).toEqual({ ok: false, code: 'REGION_SMALL' });
    expect(await measureColourRegion(photo, { x0: 0, y0: 0, x1: 4, y1: 400 })).toEqual({ ok: false, code: 'REGION_SMALL' });
    // 15 % of the photo at most (471 859 px of 3 145 728).
    expect((await measureColourRegion(photo, { x0: 0, y0: 0, x1: 768, y1: 614 })).ok).toBe(true);
    expect(await measureColourRegion(photo, { x0: 0, y0: 0, x1: 768, y1: 615 })).toEqual({ ok: false, code: 'REGION_LARGE' });
    expect(await measureColourRegion(photo, { x0: 1500, y0: 0, x1: 1600, y1: 100 })).toEqual({ ok: false, code: 'REGION_UNREADABLE' });
    expect(await measureColourRegion(new Uint8Array([1, 2, 3]), { x0: 0, y0: 0, x1: 100, y1: 100 })).toEqual({ ok: false, code: 'REGION_UNREADABLE' });
  });

  it('a second luminance cluster of 8 % or more is REGION_MIXED (under it, the band median ignores it); more than 2 % clipped is REGION_GLARE', async () => {
    // A 400 px box at (100, 100) of a full-size photo: erosion takes 60 px off each side, so a share is of the eroded 280 px.
    const withShare = (share: number, rgb: [number, number, number]) => {
      const image = flat(1536, 2048, [70, 44, 25]);
      for (let y = 160; y < 440; y++) for (let x = 160; x < 160 + Math.round(280 * share); x++) image.data.set(rgb, (y * 1536 + x) * 3);
      return png(image);
    };
    const box = { x0: 100, y0: 100, x1: 500, y1: 500 };
    expect(await measureColourRegion(await withShare(0.09, [205, 180, 145]), box)).toEqual({ ok: false, code: 'REGION_MIXED' });
    const minor = await measureColourRegion(await withShare(0.05, [205, 180, 145]), box);
    expect(minor.ok).toBe(true);
    if (minor.ok) expect(linearToSrgb255(minor.linear).map(Math.round)).toEqual([70, 44, 25]);
    expect(await measureColourRegion(await withShare(0.03, [252, 252, 252]), box)).toEqual({ ok: false, code: 'REGION_GLARE' });
    // Outside the eroded box the second colour is not read at all.
    const image = flat(1536, 2048, [70, 44, 25]);
    for (let y = 100; y < 500; y++) for (let x = 100; x < 155; x++) image.data.set([205, 180, 145], (y * 1536 + x) * 3);
    expect((await measureColourRegion(await png(image), box)).ok).toBe(true);
  });

  it('the colour is the per-channel median, in linear light, of the pixels between the 30th and 70th luminance percentiles', () => {
    // Four levels of one hue, a quarter each: the 30-70 % band holds the two middle ones; its median is their boundary.
    const image = flat(4, 100, [0, 0, 0]);
    const levels: [number, number, number][] = [[40, 25, 15], [70, 44, 25], [90, 58, 33], [200, 150, 100]];
    for (let p = 0; p < 400; p++) image.data.set(levels[Math.floor(p / 100)]!, p * 3);
    const got = bandMedian(image);
    expect(linearToSrgb255(got).map(Math.round)).toEqual([70, 44, 25]);
  });

  it('combining regions: within ΔE00 8 their per-channel median (two: the mean); further apart, three give the median-L* region and two none, both REGION_SPREAD', () => {
    const a = srgbLinear([87, 59, 34]), b = srgbLinear([75, 52, 35]), far = srgbLinear([160, 120, 80]);
    expect(combineColourRegions([])).toEqual({ linear: null, spread: null, code: null });
    expect(combineColourRegions([a])).toEqual({ linear: a, spread: null, code: null });
    const two = combineColourRegions([a, b]);
    expect(two.code).toBeNull();
    expect(two.spread!).toBeLessThanOrEqual(COLOUR_REGION_MAX_SPREAD);
    for (let c = 0; c < 3; c++) expect(two.linear![c]).toBeCloseTo((a[c]! + b[c]!) / 2, 9);
    expect(combineColourRegions([a, far])).toMatchObject({ linear: null, code: 'REGION_SPREAD' });
    expect(combineColourRegions([far, a, b])).toMatchObject({ linear: a, code: 'REGION_SPREAD' });
    const three = combineColourRegions([a, b, srgbLinear([80, 55, 33])]);
    expect(three.code).toBeNull();
    expect(linearToSrgb255(three.linear!).map(Math.round)).toEqual([80, 55, 34]);
  });
});

describe('OC-27 B1 (f2): swatchTexture', () => {
  it('f1 is the default and unchanged: the same bytes with no argument and with f1 (a reference is ignored), and no f2 record', async () => {
    const photo = await png(woodImage(500, 400, { base: [150, 110, 80] }));
    const region = { x0: 20, y0: 20, x1: 480, y1: 380 };
    const plain = await swatchTexture(photo, region, 300, [125, 82, 52]);
    const f1 = await swatchTexture(photo, region, 300, [125, 82, 52], SWATCH_MAX_EDGE, 'f1', measured([74, 48.5, 35.7]));
    expect(plain.ok && f1.ok).toBe(true);
    if (!plain.ok || !f1.ok) return;
    expect(sha(f1.jpeg)).toBe(sha(plain.jpeg));
    expect(plain).not.toHaveProperty('normalise');
    expect(plain).not.toHaveProperty('grain');
  });

  it('f2 without a reference: the f1 guards and f1\'s tile, byte for byte (NO_REFERENCE); its grain is measured', async () => {
    const photo = await png(woodImage(500, 400, { base: [150, 110, 80], angle: 40 }));
    const region = { x0: 20, y0: 20, x1: 480, y1: 380 };
    const f1 = await swatchTexture(photo, region, 300, [125, 82, 52]);
    const f2 = await swatchTexture(photo, region, 300, [125, 82, 52], SWATCH_MAX_EDGE, 'f2');
    expect(f2).toMatchObject({ ok: true, normalise: { reference: null, outcome: 'NO_REFERENCE', bimodal: null, gains: null, tileGains: null } });
    if (!f1.ok || !f2.ok) return;
    expect(sha(f2.jpeg)).toBe(sha(f1.jpeg));
    expect(f2.grain!.angle).not.toBeNull();
    // The f1 lightness bound still refuses a patch far from the declared colour: nothing is normalised to save it.
    const dark = await swatchTexture(photo, region, 300, [40, 26, 16], SWATCH_MAX_EDGE, 'f2');
    expect(dark).toMatchObject({ ok: false, code: 'SWATCH_COLOUR', normalise: { outcome: 'NO_REFERENCE' } });
  });

  it('f2 with a measured reference: a washed-out, over-exposed close-up passes and its texture\'s mean is the measured colour (L*, a*, b*), not only its Y', async () => {
    const declared = [74, 48.5, 35.7];
    const photo = await png(woodImage(500, 400, { base: [121, 101, 93], angle: 40 }));
    const out = await swatchTexture(photo, { x0: 0, y0: 0, x1: 500, y1: 400 }, 100, declared, SWATCH_MAX_EDGE, 'f2', measured([66, 41, 32]));
    expect(out).toMatchObject({ ok: true, normalise: { reference: 'measured', outcome: 'NORMALISE', bimodal: false, capped: false } });
    if (!out.ok) return;
    // As the armchair's fabric (f1: +21.6 L*, just inside the f1 bound): f1 would keep it about 22 L* too light; the measured
    // guard set holds its ratio (about 4-5x) and hue, and normalises it.
    expect(out.deltaL!).toBeGreaterThan(15);
    expect(out.normalise!.yRatio!).toBeGreaterThan(3);
    const region = await raw(photo);
    expect(out.normalise!.yRatio!).toBeCloseTo(meanLuminanceY(region) / luminanceYOf([66, 41, 32]), 3);
    // The texture as stored (after the JPEG): its mean colour within 1.5 of the reference in L*, a* and b*.
    const got = linearToLab(meanLinear(await raw(out.jpeg)));
    const want = srgbToLab([66, 41, 32]);
    for (let i = 0; i < 3; i++) expect(Math.abs(got[i]! - want[i]!)).toBeLessThan(1.5);
    expect(out.normalise!.tileGains![2]).toBeLessThan(out.normalise!.tileGains![0]);
    expect(out.grain!.angle).not.toBeNull();
  });

  it('guards follow the outcome: gains out of range or a bimodal patch keep the f1 guards and f1\'s tile; the f2 guard set refuses only a patch it would normalise', async () => {
    const region = { x0: 0, y0: 0, x1: 300, y1: 300 };
    const photo = await png(woodImage(300, 300, { base: [125, 82, 52] }));
    const f1 = await swatchTexture(photo, region, 120, [125, 82, 52]);
    // A reference over 3x brighter in a channel: GAIN_OUT_OF_RANGE, so the f1 guards hold it (it matches the declared
    // colour, so it passes) and the tile is f1's.
    const bright = await swatchTexture(photo, region, 120, [125, 82, 52], SWATCH_MAX_EDGE, 'f2', measured([240, 200, 160]));
    expect(bright).toMatchObject({ ok: true, normalise: { reference: 'measured', outcome: 'GAIN_OUT_OF_RANGE', tileGains: null } });
    expect(bright.ok && f1.ok && sha(bright.jpeg) === sha(f1.jpeg)).toBe(true);
    // The same out-of-range gain with a declared colour the f1 guards refuse: refused by them, never by the f2 set.
    const refused = await swatchTexture(photo, region, 120, [240, 200, 160], SWATCH_MAX_EDGE, 'f2', measured([240, 200, 160]));
    expect(refused).toMatchObject({ ok: false, code: 'SWATCH_COLOUR', normalise: { outcome: 'GAIN_OUT_OF_RANGE' } });
    // A patch 6x the reference's Y: the measured set (10x) normalises it, a pin's (5x) refuses it.
    const hot = await png(woodImage(300, 300, { base: [180, 128, 92] }));
    const ref = [76, 52, 36] as const;
    const asMeasured = await swatchTexture(hot, region, 120, [...ref], SWATCH_MAX_EDGE, 'f2', measured([...ref]));
    const asPinned = await swatchTexture(hot, region, 120, [...ref], SWATCH_MAX_EDGE, 'f2', { source: 'pinned', linear: srgbLinear([...ref]) });
    expect(asMeasured.normalise!.yRatio!).toBeGreaterThan(5);
    expect(asMeasured.normalise!.yRatio!).toBeLessThan(10);
    expect(asMeasured).toMatchObject({ ok: true, normalise: { outcome: 'NORMALISE' } });
    expect(asPinned).toMatchObject({ ok: false, code: 'SWATCH_COLOUR', normalise: { reference: 'pinned', outcome: 'NORMALISE', tileGains: null } });
    // A far hue against the reference, its gains in range, is refused by the f2 set (SWATCH_COLOUR, its kL = 4 distance
    // recorded) though the f1 guards would pass it against its own declared colour.
    const violet = await swatchTexture(await png(woodImage(300, 300, { base: [120, 110, 130] })), region, 120, [120, 110, 130], SWATCH_MAX_EDGE, 'f2', measured([130, 110, 90]));
    expect(violet).toMatchObject({ ok: false, code: 'SWATCH_COLOUR', normalise: { outcome: 'NORMALISE' } });
    expect(violet.normalise!.deltaE4!).toBeGreaterThan(12);
    // A far hue whose gains are out of range is not normalised: the f1 guards decide (here they pass: its declared colour).
    const blue = await swatchTexture(await png(woodImage(300, 300, { base: [60, 80, 150] })), region, 120, [60, 80, 150], SWATCH_MAX_EDGE, 'f2', measured([150, 120, 90]));
    expect(blue).toMatchObject({ ok: true, normalise: { outcome: 'GAIN_OUT_OF_RANGE', tileGains: null } });
    // The cream chair's patch half on the floor: bimodal, so the f1 lightness bound refuses it as before.
    const floor = await swatchTexture(await png(halfOnFloor()), { x0: 0, y0: 0, x1: 400, y1: 400 }, 200, [237, 232, 217], SWATCH_MAX_EDGE, 'f2', measured([237, 232, 217]));
    expect(floor).toMatchObject({ ok: false, code: 'SWATCH_COLOUR', normalise: { bimodal: true, outcome: 'BIMODAL' } });
    expect(floor.deltaL!).toBeLessThan(-SWATCH_MAX_DELTA_L);
    // Wide stripes that pass the f1 guards are applied as they are: bimodal, not normalised.
    const stripes = await swatchTexture(await png(stripeImage(400, 400, { ground: [120, 90, 70], stripe: [170, 135, 110], period: 80, stripeWidth: 40 })), { x0: 0, y0: 0, x1: 400, y1: 400 }, 200, [140, 108, 86], SWATCH_MAX_EDGE, 'f2', measured([140, 108, 86]));
    expect(stripes).toMatchObject({ ok: true, normalise: { bimodal: true, outcome: 'BIMODAL', tileGains: null } });
  });

  it('f2 is deterministic: the same bytes every time', async () => {
    const photo = await png(woodImage(400, 300, { base: [135, 98, 84] }));
    const a = await swatchTexture(photo, { x0: 0, y0: 0, x1: 400, y1: 300 }, 100, [74, 48.5, 35.7], SWATCH_MAX_EDGE, 'f2', measured([74, 48.5, 35.7]));
    const b = await swatchTexture(photo, { x0: 0, y0: 0, x1: 400, y1: 300 }, 100, [74, 48.5, 35.7], SWATCH_MAX_EDGE, 'f2', measured([74, 48.5, 35.7]));
    expect(a.ok && b.ok && sha(a.jpeg) === sha(b.jpeg)).toBe(true);
  });
});

/** sRGB 0-255 to linear 0-1, per channel. */
function srgbLinear(rgb: readonly number[]): [number, number, number] {
  return rgb.map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
}
/** A measured reference of an sRGB colour. */
function measured(rgb: readonly number[]): SwatchReference {
  return { source: 'measured', linear: srgbLinear(rgb) };
}
/** A byte raster as a float one (the tile `normaliseColour` takes). */
function floatOf(image: RgbImage): FloatImage {
  return { data: Float64Array.from(image.data), width: image.width, height: image.height };
}

describe('OC-27 §5.0f (f2): a measured reference bounds brightening only', () => {
  it('paid run 5e548f91\'s fabric: a close-up about 13x the measured overview colour (sRGB 45, 23, 20) is now normalised and applied (it was refused at the 10x bound)', async () => {
    // A weave-like patch whose mean is the close-up's (gains 0.124, 0.057, 0.054 in the run's report).
    const photo = await png(woodImage(400, 400, { base: [128, 108, 101], amplitude: 0.5, angle: 40 }));
    const reference = { source: 'measured' as const, linear: [45, 23, 20].map((v) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }) as [number, number, number] };
    const texture = await swatchTexture(photo, { x0: 0, y0: 0, x1: 400, y1: 400 }, 70, [69, 46, 33], 1024, 'f2', reference);
    expect(texture.ok).toBe(true);
    if (!texture.ok) return;
    expect(texture.normalise).toMatchObject({ reference: 'measured', outcome: 'NORMALISE', bimodal: false });
    expect(texture.normalise!.yRatio!).toBeGreaterThan(10);
    expect(texture.normalise!.deltaE4!).toBeLessThanOrEqual(12);
    // The same patch against a pin of that colour keeps the 5x bound: refused (a pin is not read from these photos).
    const pinned = await swatchTexture(photo, { x0: 0, y0: 0, x1: 400, y1: 400 }, 70, [69, 46, 33], 1024, 'f2', { ...reference, source: 'pinned' });
    expect(pinned).toMatchObject({ ok: false, code: 'SWATCH_COLOUR', normalise: { outcome: 'NORMALISE', reference: 'pinned' } });
  });
});

describe('OC-27 §5.0i (f3): the content guard', () => {
  const labelled = (): RgbImage => {
    // A wood patch with a white label and a dark stand in its upper-left quarter (M26's price card and acrylic stand).
    const image = woodImage(500, 400, { base: [150, 110, 80], angle: 40 });
    for (let y = 30; y < 130; y++) for (let x = 40; x < 110; x++) image.data.set([245, 245, 240], (y * 500 + x) * 3);
    for (let y = 20; y < 180; y++) for (let x = 130; x < 150; x++) image.data.set([30, 30, 35], (y * 500 + x) * 3);
    return image;
  };

  it('a clean wood patch passes with f2\'s bytes and its share recorded; the share is under the bound', async () => {
    const photo = await png(woodImage(500, 400, { base: [150, 110, 80], angle: 40 }));
    const region = { x0: 20, y0: 20, x1: 480, y1: 380 };
    const f2 = await swatchTexture(photo, region, 300, [125, 82, 52], SWATCH_MAX_EDGE, 'f2');
    const f3 = await swatchTexture(photo, region, 300, [125, 82, 52], SWATCH_MAX_EDGE, 'f3');
    expect(f2.ok && f3.ok).toBe(true);
    if (!f2.ok || !f3.ok) return;
    expect(sha(f3.jpeg)).toBe(sha(f2.jpeg));
    expect(f2).not.toHaveProperty('mixed');
    expect(f3.mixed).toBeLessThanOrEqual(SWATCH_MIXED_MAX_SHARE);
  });

  it('a patch with a label and a stand is not used whole: a clean window of it is (f2 used the whole patch)', async () => {
    const photo = await png(labelled());
    const region = { x0: 0, y0: 0, x1: 500, y1: 400 };
    expect(await mixedShare(labelled())).toBeGreaterThan(SWATCH_MIXED_MAX_SHARE);
    const f2 = await swatchTexture(photo, region, 300, [125, 82, 52], SWATCH_MAX_EDGE, 'f2');
    expect(f2).toMatchObject({ ok: true, window: false });
    const f3 = await swatchTexture(photo, region, 300, [125, 82, 52], SWATCH_MAX_EDGE, 'f3');
    expect(f3).toMatchObject({ ok: true, window: true });
    // The label is left out; a thin stand under the bound's share of a window may stay in it (the guard's resolution).
    if (f3.ok) expect(f3.region, JSON.stringify(f3.region)).toSatisfy((r: { x0: number; y0: number }) => r.x0 >= 110 || r.y0 >= 130);
  });

  it('a patch half on the floor is refused SWATCH_MIXED (f2 applied it unnormalised, BIMODAL); f1 and f2 never say SWATCH_MIXED', async () => {
    const photo = await png(halfOnFloor());
    const region = { x0: 0, y0: 0, x1: 400, y1: 400 };
    const reference = { source: 'measured' as const, linear: [0.8, 0.75, 0.6] as const };
    const f2 = await swatchTexture(photo, region, 300, [152, 149, 138], SWATCH_MAX_EDGE, 'f2', reference);
    expect(f2).toMatchObject({ ok: true, normalise: { outcome: 'BIMODAL' } });
    const f3 = await swatchTexture(photo, region, 300, [152, 149, 138], SWATCH_MAX_EDGE, 'f3', reference);
    // Its windows are each half on the floor too, or wholly on one side: a window wholly on the cream side passes.
    if (f3.ok) expect(f3.window).toBe(true);
    else expect(f3.code).toBe('SWATCH_MIXED');
    const f1 = await swatchTexture(photo, region, 300, [152, 149, 138]);
    if (!f1.ok) expect(f1.code).not.toBe('SWATCH_MIXED');
  });
});

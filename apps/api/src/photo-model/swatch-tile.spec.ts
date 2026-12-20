import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { pngOf as png, stripeImage, woodImage } from './__fixtures__/swatch-fixtures';
import {
  bimodalSplit, colourPasses, deltaE2000, f2ColourPasses, glareOf, isBimodal, isGlare, linearToSrgb255, luminanceYOf, meanLuminanceY, normaliseLuminance, seamlessTile, seamRatio, srgbToLab, swatchDeltaE,
  swatchDeltaE4, swatchDeltaL, swatchTexture, swatchTextureOf, SWATCH_BAND, SWATCH_CLIP_MAX_SHARE, SWATCH_F2_MAX_Y_RATIO, SWATCH_F2_MIN_Y_RATIO, SWATCH_MAX_DELTA_E, SWATCH_MAX_DELTA_L, SWATCH_MAX_EDGE,
  type RgbImage,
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

  it('normalises a bright tile to the reference\'s Y in linear light, keeping its hue (every channel the same gain)', () => {
    const tile = woodImage(300, 200, { base: [150, 110, 80] });
    const reference = [74, 48.5, 35.7];
    const out = normaliseLuminance(tile, luminanceYOf(reference));
    expect(out.gain).toBeLessThan(1);
    expect(out.capped).toBe(false);
    expect(out.clipped).toBe(0);
    expect(meanLuminanceY(out.image) / luminanceYOf(reference)).toBeCloseTo(1, 2);
    // Hue is the tile's own: the mean colour's a*/b* angle stays.
    const hue = (rgb: number[]) => Math.atan2(srgbToLab(rgb)[2], srgbToLab(rgb)[1]);
    const mean = (image: RgbImage) => [0, 1, 2].map((c) => image.data.filter((_v, i) => i % 3 === c).reduce((a, b) => a + b, 0) / (image.width * image.height));
    expect(Math.abs(hue(mean(out.image)) - hue(mean(tile)))).toBeLessThan(0.05);
  });

  it('clipping: brightening is capped where more than 1 % of the pixels would clip in some channel', () => {
    // A dark tile with a 5 % highlight band: lifting it to a light reference would blow the band out.
    const tile = flat(100, 100, [40, 30, 25]);
    for (let y = 0; y < 100; y++) for (let x = 0; x < 5; x++) tile.data.set([200, 200, 200], (y * 100 + x) * 3);
    const out = normaliseLuminance(tile, luminanceYOf([200, 180, 160]));
    expect(out.capped).toBe(true);
    expect(out.gain).toBeGreaterThan(1);
    expect(out.clipped).toBeLessThanOrEqual(SWATCH_CLIP_MAX_SHARE);
    // Without the band, a lift that clips nothing is not capped.
    expect(normaliseLuminance(flat(100, 100, [40, 30, 25]), luminanceYOf([60, 45, 38])).capped).toBe(false);
  });

  it('calibration on the measured means (spec §4.2; the guard reads the Y of a region\'s mean colour, as here): the f2 guards per case, against the f1 verdicts', () => {
    const verdicts = (mean: number[], declaredFraction: number[]) => {
      const declared = declaredFraction.map((v) => v * 255);
      const yRatio = luminanceYOf(mean) / luminanceYOf(declared);
      return { f1: colourPasses(swatchDeltaE(mean, declared), swatchDeltaL(mean, declared)), f2: f2ColourPasses(yRatio, swatchDeltaE4(mean, declared)), yRatio };
    };
    // The dim pedestal (run 808bfdf8 v1 and v2, F0's champagne): f1 refused all three for lightness. Under f2 the hue holds,
    // the luminance is normalised, and the ratio decides: 0.24 and 0.25 pass, the lighter revision's 0.19 is under 0.2.
    expect(verdicts([97, 88, 78], [0.74, 0.67, 0.55])).toMatchObject({ f1: false, f2: true });
    expect(verdicts([97, 88, 78], [0.82, 0.75, 0.62])).toMatchObject({ f1: false, f2: false });
    expect(verdicts([97, 88, 78], [0.72, 0.66, 0.57])).toMatchObject({ f1: false, f2: true });
    // F0's patch half on the floor: its MEAN passes the unimodal guards (ratio 0.37); only the bimodal test catches it (above).
    expect(verdicts([152, 149, 138], [0.93, 0.91, 0.85])).toMatchObject({ f1: false, f2: true });
    // The good oak and walnut tops pass both; the coffee table's +15 L* walnut at a ratio of 3.5 (under 5).
    for (const [mean, declared] of [
      [[178, 165, 130], [0.80, 0.67, 0.49]], [[173, 160, 124], [0.80, 0.67, 0.48]], [[151, 137, 106], [0.76, 0.62, 0.42]],
      [[85, 60, 42], [0.30, 0.18, 0.10]], [[82, 56, 37], [0.30, 0.18, 0.11]], [[86, 63, 45], [0.33, 0.20, 0.13]], [[86, 61, 43], [0.2, 0.11, 0.065]],
    ] as [number[], number[]][]) expect(verdicts(mean, declared)).toMatchObject({ f1: true, f2: true });
    expect(verdicts([86, 61, 43], [0.2, 0.11, 0.065]).yRatio).toBeLessThan(SWATCH_F2_MAX_Y_RATIO);
    // A blue sofa for a cream chair: refused by both (f2: its hue, and a ratio of 0.12).
    expect(verdicts([60, 80, 150], [236 / 255, 226 / 255, 204 / 255])).toMatchObject({ f1: false, f2: false });
  });
});

describe('OC-27 B1 (f2): swatchTexture', () => {
  it('f1 is the default and unchanged: the same bytes with no argument and with f1, and no f2 record', async () => {
    const photo = await png(woodImage(500, 400, { base: [150, 110, 80] }));
    const region = { x0: 20, y0: 20, x1: 480, y1: 380 };
    const plain = await swatchTexture(photo, region, 300, [125, 82, 52]);
    const f1 = await swatchTexture(photo, region, 300, [125, 82, 52], SWATCH_MAX_EDGE, 'f1');
    expect(plain.ok && f1.ok).toBe(true);
    if (!plain.ok || !f1.ok) return;
    expect(sha(f1.jpeg)).toBe(sha(plain.jpeg));
    expect(plain).not.toHaveProperty('normalise');
    expect(plain).not.toHaveProperty('grain');
  });

  it('f2: an over-exposed close-up (as the armchair\'s, about 4x in Y) passes and its texture has the material\'s Y; its grain is measured', async () => {
    const declared = [74, 48.5, 35.7];
    const photo = await png(woodImage(500, 400, { base: [135, 98, 84], angle: 40 }));
    const out = await swatchTexture(photo, { x0: 0, y0: 0, x1: 500, y1: 400 }, 100, declared, SWATCH_MAX_EDGE, 'f2');
    expect(out).toMatchObject({ ok: true, normalise: { bimodal: false, capped: false } });
    if (!out.ok) return;
    // f1 would refuse it for lightness; the f2 guards hold its ratio and hue.
    expect(Math.abs(out.deltaL!)).toBeGreaterThan(SWATCH_MAX_DELTA_L);
    expect(out.normalise!.yRatio!).toBeGreaterThan(3);
    expect(out.normalise!.yRatio!).toBeLessThan(SWATCH_F2_MAX_Y_RATIO);
    // The guard's ratio is the Y of the region's mean colour (the spec's metric); the per-pixel linear mean reads it higher.
    const region = await raw(photo);
    const meanRgb = [0, 1, 2].map((c) => region.data.filter((_v, i) => i % 3 === c).reduce((a, b) => a + b, 0) / (region.width * region.height));
    expect(out.normalise!.yRatio!).toBeCloseTo(luminanceYOf(meanRgb) / luminanceYOf(declared), 3);
    expect(meanLuminanceY(region) / luminanceYOf(declared)).toBeGreaterThan(out.normalise!.yRatio!);
    expect(out.normalise!.gain!).toBeLessThan(0.35);
    // The texture as stored (after the JPEG) is within 3 % of the reference's Y.
    const stored = meanLuminanceY(await raw(out.jpeg)) / luminanceYOf(declared);
    expect(stored).toBeGreaterThan(0.97);
    expect(stored).toBeLessThan(1.03);
    expect(out.grain!.angle).not.toBeNull();
  });

  it('f2 guards: a ratio outside 0.2-5 and a far hue are refused (SWATCH_COLOUR, values recorded); a bimodal patch keeps the f1 guards and is not normalised', async () => {
    const dark = await swatchTexture(await png(woodImage(300, 300, { base: [20, 14, 10], amplitude: 0.2 })), { x0: 0, y0: 0, x1: 300, y1: 300 }, 120, [200, 170, 130], SWATCH_MAX_EDGE, 'f2');
    expect(dark).toMatchObject({ ok: false, code: 'SWATCH_COLOUR', normalise: { bimodal: false, gain: null } });
    expect(dark.normalise!.yRatio!).toBeLessThan(SWATCH_F2_MIN_Y_RATIO);
    const blue = await swatchTexture(await png(woodImage(300, 300, { base: [60, 80, 150] })), { x0: 0, y0: 0, x1: 300, y1: 300 }, 120, [236, 226, 204], SWATCH_MAX_EDGE, 'f2');
    expect(blue).toMatchObject({ ok: false, code: 'SWATCH_COLOUR' });
    expect(blue.normalise!.deltaE4!).toBeGreaterThan(12);
    // The cream chair's patch half on the floor: bimodal, so the f1 lightness bound refuses it as before.
    const floor = await swatchTexture(await png(halfOnFloor()), { x0: 0, y0: 0, x1: 400, y1: 400 }, 200, [237, 232, 217], SWATCH_MAX_EDGE, 'f2');
    expect(floor).toMatchObject({ ok: false, code: 'SWATCH_COLOUR', normalise: { bimodal: true } });
    expect(floor.deltaL!).toBeLessThan(-SWATCH_MAX_DELTA_L);
    // Wide stripes that pass the f1 guards are applied as they are: bimodal, not normalised.
    const stripes = await swatchTexture(await png(stripeImage(400, 400, { ground: [120, 90, 70], stripe: [170, 135, 110], period: 80, stripeWidth: 40 })), { x0: 0, y0: 0, x1: 400, y1: 400 }, 200, [140, 108, 86], SWATCH_MAX_EDGE, 'f2');
    expect(stripes).toMatchObject({ ok: true, normalise: { bimodal: true, gain: null } });
  });

  it('f2 is deterministic: the same bytes every time', async () => {
    const photo = await png(woodImage(400, 300, { base: [135, 98, 84] }));
    const a = await swatchTexture(photo, { x0: 0, y0: 0, x1: 400, y1: 300 }, 100, [74, 48.5, 35.7], SWATCH_MAX_EDGE, 'f2');
    const b = await swatchTexture(photo, { x0: 0, y0: 0, x1: 400, y1: 300 }, 100, [74, 48.5, 35.7], SWATCH_MAX_EDGE, 'f2');
    expect(a.ok && b.ok && sha(a.jpeg) === sha(b.jpeg)).toBe(true);
  });
});

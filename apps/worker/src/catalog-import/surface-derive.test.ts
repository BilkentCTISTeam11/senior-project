import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { stableJson } from '@keyif/catalog-manifest';
import {
  SURFACE_ENCODING,
  buildTexturedSet,
  deltaE2000,
  hashDistance,
  nearDuplicateViolations,
  type DerivedSurfaceItem,
  type SurfaceSelectionItem,
  type SurfaceSet,
} from '@keyif/catalog-manifest/surface-import';
import {
  bakeAo,
  compareDecision,
  compareRecord,
  compareSheet,
  decodeRgb,
  DERIVE_PX,
  deriveItem,
  tileability,
  TILE_BAND_FLOOR,
  TILE_BAND_PX,
  TILE_BAND_RATIO_MAX,
  TILE_FLOOR,
  TILE_PERCENTILE,
  TILE_RATIO_MAX,
  COLOR_QUALITIES,
  encodeColour,
  encodeMaps,
  meanLab,
  mergeUpstreamColourways,
  normalStats,
  perceptualHash,
  recolour,
  recolourViolations,
  refuseDxNormal,
  renderTexturedThumbnail,
  resizeMap,
  integrityGaps,
  UNTRUSTED_DECODE,
  screenItem,
  surfaceSampleSheet,
  type CompareCandidate,
  type Raw,
  type ScreenInput,
} from './surface-derive.js';

const sha = (b: Uint8Array | string) => createHash('sha256').update(b).digest('hex');

// ---------- synthetic maps ----------
function rawOf(w: number, h: number, channels: 1 | 3, px: (x: number, y: number) => number[]): Raw {
  const data = Buffer.alloc(w * h * channels);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const v = px(x, y);
      for (let c = 0; c < channels; c++) data[(y * w + x) * channels + c] = v[c]!;
    }
  return { data, width: w, height: h, channels };
}
/** A tileable pattern: cosines symmetric about the wrap seam (period divides the size). */
const wave = (x: number, period: number) => Math.cos((2 * Math.PI * (x + 0.5)) / period);
const tileable = (w: number, h: number, rgb: number[], period = 64) =>
  rawOf(w, h, 3, (x, y) => {
    const k = 0.85 + 0.075 * wave(x, period) + 0.075 * wave(y, period);
    return rgb.map((c) => Math.round(c * k));
  });
const flatNormal = (w: number, h: number) => rawOf(w, h, 3, () => [128, 128, 255]);
const png = (raw: Raw) =>
  sharp(raw.data, {
    raw: { width: raw.width, height: raw.height, channels: raw.channels as 1 | 3 },
  })
    .png({ compressionLevel: 1 })
    .toBuffer();

const passing: ScreenInput = {
  source: 'ambientcg',
  repeat: { x: 1, y: 1 },
  derivedPx: {
    color: { w: 1024, h: 1024 },
    normal: { w: 1024, h: 1024 },
    roughness: { w: 1024, h: 1024 },
  },
  sourcePx: {
    color: { w: 2048, h: 2048 },
    normal: { w: 2048, h: 2048 },
    roughness: { w: 2048, h: 2048 },
  },
  tileSeam: false,
  normalMeanBlue: 0.98,
  normalFileName: 'WoodFloor001_2K-PNG_NormalGL.png',
  bytes: { color: 100_000, normal: 500_000, roughness: 100_000 },
};

describe('screens', () => {
  it('passes a clean item', () => {
    expect(screenItem(passing)).toEqual([]);
  });
  it('seam: a non-tileable gradient fails, a periodic pattern passes', () => {
    // Uneven light across a small map (a 100-level ramp; a full 0–255 ramp in 256 px would make every cut a 'seam' to the band test).
    const gradient = rawOf(256, 256, 3, (x) => {
      const v = 80 + Math.round(x * 0.4);
      return [v, v, v];
    });
    const periodic = tileable(256, 256, [180, 140, 100]);
    expect(tileability(gradient).seam).toBe(true);
    expect(tileability(periodic).seam).toBe(false);
    expect(screenItem({ ...passing, tileSeam: tileability(gradient).seam })).toEqual([
      'not_tileable',
    ]);
  });
  // Fixtures in the layout of the real ambientCG maps and the reviewer's probe: 1024 px like a derived map, joints (grout, plank ends) ON
  // the wrap edge.
  const hash = (x: number, y: number) => ((x * 73856093) ^ (y * 19349663)) >>> 0;
  const grey = (v: number) => {
    const g = Math.max(0, Math.min(255, Math.round(v)));
    return [g, g, g];
  };
  const N = 1024;
  const grout = (ramp: number) =>
    rawOf(N, N, 3, (x, y) =>
      grey((x % 64 < 3 || y % 64 < 3 ? 60 : 170) + (x * ramp) / N + (hash(x, y) % 8)),
    );
  const planks = (ramp: number) =>
    rawOf(N, N, 3, (x, y) =>
      grey(
        110 +
          ((Math.floor(x / 128) * 37 + Math.floor(y / 32) * 53) % 60) +
          (x * ramp) / N +
          (hash(x, y) % 8),
      ),
    );
  it('rev 4.1 tileability: joints on the wrap edge pass; seamless high-contrast noise passes', () => {
    for (const map of [grout(0), planks(0)]) {
      const t = tileability(map);
      expect(t.seam).toBe(false);
      // The edge is a joint: the step test alone would call it a seam (the joint is rarer than 5% of the columns) …
      expect(t.x.stepSeam).toBe(true);
      // … but the band means on both sides match.
      expect(t.x.bandSeam).toBe(false);
    }
    const noise = rawOf(128, 128, 3, (x, y) => grey(40 + (hash(x, y) % 180)));
    expect(tileability(noise).seam).toBe(false);
  });
  it('rev 4.1: a lighting ramp across the seam fails on a grout grid and on planks', () => {
    // The reviewer's smallest probe jump (20 levels across the map).
    for (const map of [grout(20), planks(20)]) {
      const t = tileability(map);
      expect(t.x.bandRatio).toBeGreaterThan(TILE_BAND_RATIO_MAX);
      expect(t.x.stepSeam).toBe(true);
      expect(t.seam).toBe(true);
    }
    // A ramp along y fails on the y axis alone (either axis fails the item).
    const yRamp = rawOf(N, N, 3, (x, y) => grey(120 + (y * 20) / N + (hash(x, y) % 8)));
    const ty = tileability(yRamp);
    expect(ty.x.bandSeam).toBe(false);
    expect(ty.y.bandSeam && ty.y.stepSeam).toBe(true);
    expect(ty.seam).toBe(true);
  });
  it('rev 4.1: one test alone is not a seam; floors; maps under 2 px fail closed', () => {
    // Step alone: the grout grid with a grout line on the edge (a joint): big step, no band shift.
    const l = tileability(grout(0));
    expect(l.x.stepSeam).toBe(true);
    expect(l.x.bandSeam).toBe(false);
    expect(l.seam).toBe(false);
    // Band alone: uneven light (a 100-level ramp across x) whose jump is blended over 24 px around the seam: the band means differ,
    // but no single boundary step stands out from its neighbours.
    const ramp = (x: number) => 80 + (100 * x) / N;
    const soft = rawOf(N, N, 3, (x, y) => {
      const d = x < 12 ? x + 12 : x >= N - 12 ? x - (N - 12) : -1;
      const v = d < 0 ? ramp(x) : ramp(N - 12) + ((ramp(12) - ramp(N - 12)) * d) / 24;
      return grey(v + (hash(x, y) % 4));
    });
    const so = tileability(soft);
    expect(so.x.bandSeam).toBe(true);
    expect(so.x.stepSeam).toBe(false);
    expect(so.seam).toBe(false);
    // Floors: a flat map whose only change is a 1-level jump at the seam stays under both floors.
    const faint = rawOf(128, 128, 3, (x) => grey(x < 64 ? 120 : 121));
    const f = tileability(rawOf(128, 128, 3, (x) => grey(x === 0 ? 121 : 120)));
    expect(f.x.seamStep).toBeLessThan(TILE_FLOOR);
    expect(f.x.stepSeam).toBe(false);
    expect(f.x.bandHigh).toBeLessThan(TILE_BAND_FLOOR);
    expect(f.x.bandRatio).toBeLessThanOrEqual(TILE_BAND_RATIO_MAX);
    expect(f.seam).toBe(false);
    expect(tileability(faint).seam).toBe(false);
    // A completely flat map: the band reference is the floor, no division by zero.
    const flat = tileability(rawOf(64, 64, 3, () => grey(100)));
    expect(flat.x.bandRatio).toBe(0);
    expect(flat.seam).toBe(false);
    // Fail closed.
    for (const [w, h] of [
      [1, 4],
      [4, 1],
    ] as const) {
      expect(tileability(rawOf(w, h, 3, () => grey(100)))).toMatchObject({
        seam: true,
        reason: 'map_too_small',
      });
    }
    expect(screenItem({ ...passing, tileSeam: true, tileReason: 'map_too_small' })).toEqual([
      'not_tileable',
      'map_too_small',
    ]);
    // Rounded report numbers and the pinned constants.
    const t = tileability(planks(0));
    for (const v of [t.x.band, t.x.bandHigh, t.y.seamStep, t.y.stepHigh, t.x.neighbourStep])
      expect(Math.abs(v * 1e5 - Math.round(v * 1e5))).toBeLessThan(1e-6);
    expect([
      TILE_BAND_PX,
      TILE_BAND_RATIO_MAX,
      TILE_BAND_FLOOR,
      TILE_RATIO_MAX,
      TILE_FLOOR,
      TILE_PERCENTILE,
    ]).toEqual([32, 2, 0.002, 1.5, 0.005, 0.95]);
  });
  it('known limit (spec §3.2): a pattern misaligned at the edge with even brightness is NOT caught (seam=false)', () => {
    // Running-bond bricks whose courses do not line up across the wrap seam: the step test sees it, the band test cannot.
    const bricks = rawOf(N, N, 3, (x, y) => {
      const row = Math.floor(y / 32);
      const shift = (row % 2) * 64 + (x >= N - 40 ? 23 : 0);
      const mortar = y % 32 < 3 || (x + shift) % 128 < 3;
      return grey((mortar ? 70 : 160) + (hash(x, y) % 8));
    });
    const t = tileability(bricks);
    expect(t.x.stepSeam).toBe(true);
    expect(t.x.bandSeam).toBe(false);
    expect(t.seam).toBe(false);
  });
  it('aspect: repeat aspect against the map px aspect within 3%', () => {
    expect(screenItem({ ...passing, repeat: { x: 1, y: 0.5 } })).toEqual(['aspect_mismatch']);
    const wide = { w: 1024, h: 512 };
    expect(
      screenItem({
        ...passing,
        repeat: { x: 1, y: 0.51 },
        derivedPx: { color: wide, normal: wide, roughness: wide },
        sourcePx: { color: { w: 2048, h: 1024 } },
      }),
    ).toEqual([]);
    expect(screenItem({ ...passing, repeat: { x: 1, y: 0.96 } })).toEqual(['aspect_mismatch']);
  });
  it('repeat range, sources, source size and equal px', () => {
    expect(screenItem({ ...passing, repeat: { x: 0.04, y: 0.04 } })).toEqual([
      'repeat_out_of_range',
    ]);
    expect(screenItem({ ...passing, repeat: { x: 5.5, y: 5.5 } })).toEqual(['repeat_out_of_range']);
    expect(screenItem({ ...passing, repeat: null })).toEqual(['repeat_out_of_range']);
    expect(screenItem({ ...passing, source: 'texturehaven' })).toEqual(['source_not_allowed']);
    const small = { w: 1024, h: 1024 };
    expect(
      screenItem({ ...passing, sourcePx: { color: small, normal: small, roughness: small } }),
    ).toEqual(['source_too_small']);
    expect(
      screenItem({ ...passing, sourcePx: { ...passing.sourcePx, ao: { w: 4096, h: 4096 } } }),
    ).toEqual(['px_unequal']);
  });
  it('DX normals are refused by name and by mean blue', () => {
    expect(refuseDxNormal('WoodFloor001_2K-PNG_NormalDX.png')).toBe(true);
    expect(refuseDxNormal('oak_nor_dx_2k.png')).toBe(true);
    expect(refuseDxNormal('oak_nor_gl_2k.png')).toBe(false);
    expect(refuseDxNormal('WoodFloor001_2K-PNG_NormalGL.png')).toBe(false);
    expect(screenItem({ ...passing, normalFileName: 'X_2K-PNG_NormalDX.png' })).toEqual([
      'normal_not_opengl',
    ]);
    expect(normalStats(flatNormal(16, 16)).meanBlue).toBe(1);
    const inverted = rawOf(16, 16, 3, () => [128, 128, 60]);
    expect(screenItem({ ...passing, normalMeanBlue: normalStats(inverted).meanBlue })).toEqual([
      'normal_not_opengl',
    ]);
  });
  it('rev 4.2 colour step-down: q85 when it fits (byte-identical), else q80/q75/q70, over the cap only past q70', async () => {
    expect(COLOR_QUALITIES).toEqual([85, 80, 75, 70]);
    const W = 1024;
    const h = (x: number, y: number) => ((x * 73856093) ^ (y * 19349663)) >>> 0;
    const noise = (base: number, amp: number) => {
      const data = Buffer.alloc(W * W * 3);
      for (let i = 0; i < data.length; i++)
        data[i] = base + (h(i % (W * 3), Math.floor(i / (W * 3))) % amp);
      return { data, width: W, height: W, channels: 3 };
    };
    // Fits at q85: byte-identical to the plain q85 encode.
    const calm = noise(100, 30);
    const fit = await encodeColour(calm);
    const plain = await sharp(calm.data, { raw: { width: W, height: W, channels: 3 } })
      .webp({ quality: 85, lossless: false, smartSubsample: false, effort: 4 })
      .toBuffer();
    expect(fit.quality).toBe(85);
    expect(fit.buffer.equals(plain)).toBe(true);
    // Over the cap at q85, fits after stepping down.
    const busy = await encodeColour(noise(60, 100));
    expect(busy.quality).toBeLessThan(85);
    expect(busy.quality).toBeGreaterThanOrEqual(70);
    expect(busy.map.bytes).toBeLessThanOrEqual(SURFACE_ENCODING.color.capBytes);
    // Still over the cap at the q70 floor: returned at q70, and the bytes screen fails it.
    const wild = await encodeColour(noise(60, 160));
    expect(wild.quality).toBe(70);
    expect(wild.map.bytes).toBeGreaterThan(SURFACE_ENCODING.color.capBytes);
    expect(screenItem({ ...passing, bytes: { ...passing.bytes, color: wild.map.bytes } })).toEqual([
      'bytes_over_cap:color',
    ]);
  }, 60_000);
  it('bytes caps: exactly the cap passes, cap + 1 fails (binary units)', () => {
    expect(SURFACE_ENCODING.normal.capBytes).toBe(2816 * 1024);
    expect(SURFACE_ENCODING.roughness.capBytes).toBe(800 * 1024);
    const at = {
      color: SURFACE_ENCODING.color.capBytes,
      normal: SURFACE_ENCODING.normal.capBytes,
      roughness: SURFACE_ENCODING.roughness.capBytes,
    };
    expect(screenItem({ ...passing, bytes: at })).toEqual([]);
    expect(screenItem({ ...passing, bytes: { ...at, normal: at.normal + 1 } })).toEqual([
      'bytes_over_cap:normal',
    ]);
    expect(screenItem({ ...passing, bytes: { ...at, roughness: at.roughness + 1 } })).toEqual([
      'bytes_over_cap:roughness',
    ]);
  });
  it('bytes caps per slot', () => {
    const cap = SURFACE_ENCODING.color.capBytes;
    expect(screenItem({ ...passing, bytes: { ...passing.bytes, color: cap + 1 } })).toEqual([
      'bytes_over_cap:color',
    ]);
    expect(
      screenItem({
        ...passing,
        bytes: {
          color: 1,
          normal: SURFACE_ENCODING.normal.capBytes + 1,
          roughness: SURFACE_ENCODING.roughness.capBytes + 1,
        },
      }),
    ).toEqual(['bytes_over_cap:normal', 'bytes_over_cap:roughness']);
  });
});

describe('maps', () => {
  it('resizes the long side to 1024 with Lanczos3, aspect kept, grey or RGB', async () => {
    const src = await png(tileable(2048, 1024, [200, 150, 100]));
    const rgb = await resizeMap(src);
    expect([rgb.width, rgb.height, rgb.channels]).toEqual([1024, 512, 3]);
    const grey = await resizeMap(src, 256, { channels: 1 });
    expect([grey.width, grey.height, grey.channels]).toEqual([256, 128, 1]);
  });
  it('bakes AO as colour × (1 − 0.5·(1 − AO))', () => {
    const colour = rawOf(3, 1, 3, () => [200, 100, 10]);
    const ao = rawOf(3, 1, 1, (x) => [[0, 255, 128][x]!]);
    const baked = bakeAo(colour, ao);
    expect([...baked.data]).toEqual([100, 50, 5, 200, 100, 10, 150, 75, 8]);
  });
  it('recolour keeps L and shifts the hue; siblings need ΔE2000 ≥ 8', () => {
    const base = tileable(64, 64, [170, 110, 70]);
    const shifted = recolour(base, { hueShiftDeg: 120, chromaScale: 1 });
    const [l0] = meanLab(base);
    const [l1] = meanLab(shifted);
    expect(Math.abs(l0 - l1)).toBeLessThan(0.5);
    const same = recolour(base, { hueShiftDeg: 0, chromaScale: 1 });
    expect(Math.max(...same.data.map((v, i) => Math.abs(v - base.data[i]!)))).toBeLessThanOrEqual(
      1,
    );
    const near = recolour(base, { hueShiftDeg: 3, chromaScale: 1 });
    expect(deltaE2000(meanLab(base), meanLab(shifted))).toBeGreaterThan(8);
    expect(
      recolourViolations([
        { key: 'oak', lab: meanLab(base) },
        { key: 'green', lab: meanLab(shifted) },
        { key: 'near', lab: meanLab(near) },
      ]),
    ).toEqual([['near', 'recolour_too_close:oak']]);
  });
  it('encodes per SURFACE_ENCODING; roughness is single-channel and decodes R = G = B', async () => {
    const color = tileable(64, 64, [200, 150, 100]);
    const normal = flatNormal(64, 64);
    const roughness = rawOf(64, 64, 1, (x, y) => [(x * 3 + y * 5) % 256]);
    const enc = await encodeMaps({ color, normal, roughness });
    for (const slot of ['color', 'normal', 'roughness'] as const) {
      expect((await sharp(enc[slot].buffer).metadata()).format).toBe('webp');
      expect(enc[slot].map).toEqual({
        sha256: sha(enc[slot].buffer),
        bytes: enc[slot].buffer.length,
        width: 64,
        height: 64,
      });
    }
    const decoded = await sharp(enc.roughness.buffer).raw().toBuffer({ resolveWithObject: true });
    for (let i = 0; i < 64 * 64; i++) {
      const o = i * decoded.info.channels;
      expect(decoded.data[o]).toBe(roughness.data[i]);
      expect(decoded.data[o + 1]).toBe(roughness.data[i]);
      expect(decoded.data[o + 2]).toBe(roughness.data[i]);
    }
    const n = await sharp(enc.normal.buffer).raw().toBuffer();
    expect(n.equals(normal.data)).toBe(true); // lossless
  });
  it('dHash and the near-duplicate rule', () => {
    const a = tileable(128, 128, [200, 150, 100]);
    const stripes = rawOf(128, 128, 3, (x) => (x % 32 < 16 ? [40, 40, 40] : [220, 220, 220]));
    const ha = perceptualHash(a);
    expect(ha).toMatch(/^[0-9a-f]{16}$/);
    expect(perceptualHash(a)).toBe(ha);
    expect(hashDistance(ha, perceptualHash(stripes))).toBeGreaterThanOrEqual(10);
    const items = [
      { key: 'a', leaf: 'parke', lab: meanLab(a), phash: ha },
      { key: 'a2', leaf: 'parke', lab: meanLab(a), phash: ha },
      { key: 'a3', leaf: 'fayans', lab: meanLab(a), phash: ha },
      {
        key: 's',
        leaf: 'parke',
        lab: meanLab(stripes),
        phash: perceptualHash(stripes),
      },
    ];
    expect(nearDuplicateViolations(items, deltaE2000)).toEqual([['a2', 'near_duplicate:a']]);
  });
});

describe('thumbnail', () => {
  const countTransitions = async (webp: Buffer) => {
    const { data, info } = await sharp(webp).raw().toBuffer({ resolveWithObject: true });
    expect([info.width, info.height]).toEqual([512, 512]);
    let n = 0;
    const row = 256;
    for (let x = 1; x < 512; x++) {
      const a = data[(row * 512 + x - 1) * info.channels]! > 128;
      const b = data[(row * 512 + x) * info.channels]! > 128;
      if (a !== b) n++;
    }
    return n;
  };
  // One dark/light period per repeat: half dark, half light.
  const stripes = rawOf(1024, 1024, 3, (x) => (x < 512 ? [30, 30, 30] : [230, 230, 230]));
  it('is byte-identical on a second run', async () => {
    const o = {
      colorRaw: stripes,
      normalRaw: flatNormal(64, 64),
      repeatWidth: 0.3,
      repeatHeight: 0.3,
    };
    const a = await renderTexturedThumbnail(o);
    const b = await renderTexturedThumbnail(o);
    expect(a.equals(b)).toBe(true);
    expect((await sharp(a).metadata()).format).toBe('webp');
  });
  it('tiles the colour map at its true repeat over 1.2 m', async () => {
    // 1.2 / 0.3 = 4 periods → boundaries at 0.15, 0.3, … 1.05 m → 7 transitions; 1.2 / 0.6 = 2 periods → 3.
    const normal = flatNormal(64, 64);
    expect(
      await countTransitions(
        await renderTexturedThumbnail({
          colorRaw: stripes,
          normalRaw: normal,
          repeatWidth: 0.3,
          repeatHeight: 0.3,
        }),
      ),
    ).toBe(7);
    expect(
      await countTransitions(
        await renderTexturedThumbnail({
          colorRaw: stripes,
          normalRaw: normal,
          repeatWidth: 0.6,
          repeatHeight: 0.6,
        }),
      ),
    ).toBe(3);
  });
});

describe('colourways and compare', () => {
  const d = (key: string, n: string, r: string) =>
    ({
      key,
      maps: {
        color: { sha256: sha(key), bytes: 1, width: 1, height: 1 },
        normal: { sha256: n, bytes: 1, width: 1, height: 1 },
        roughness: { sha256: r, bytes: 1, width: 1, height: 1 },
      },
    }) as Pick<DerivedSurfaceItem, 'key' | 'maps'>;
  it('merges upstream ids whose normal and roughness shas are equal into the first', () => {
    expect(
      mergeUpstreamColourways([
        d('a', 'n1', 'r1'),
        d('b', 'n2', 'r1'),
        d('c', 'n1', 'r1'),
        d('e', 'n1', 'r1'),
      ]),
    ).toEqual([{ base: 'a', variants: ['c', 'e'] }]);
  });
  const c = (
    key: string,
    source: string,
    totalBytes: number,
    failures: string[] = [],
  ): CompareCandidate => ({
    key,
    source,
    failures,
    totalBytes,
    thumbnailSha256: sha(key),
  });
  it('decides: screen failure loses, then owner, then bytes, then ambientCG', () => {
    expect(
      compareDecision(c('a', 'polyhaven', 1, ['not_tileable']), c('b', 'ambientcg', 9)),
    ).toEqual({
      winner: 'b',
      reason: 'screen',
    });
    expect(compareDecision(c('a', 'polyhaven', 1, ['x']), c('b', 'ambientcg', 9, ['y']))).toEqual({
      winner: null,
      reason: 'both_failed',
    });
    expect(compareDecision(c('a', 'polyhaven', 9), c('b', 'ambientcg', 1), 'a')).toEqual({
      winner: 'a',
      reason: 'owner',
    });
    expect(() => compareDecision(c('a', 'polyhaven', 9), c('b', 'ambientcg', 1), 'z')).toThrow(
      'compare_owner_unknown',
    );
    expect(compareDecision(c('a', 'ambientcg', 9), c('b', 'polyhaven', 1))).toEqual({
      winner: 'b',
      reason: 'bytes',
    });
    expect(compareDecision(c('a', 'polyhaven', 5), c('b', 'ambientcg', 5))).toEqual({
      winner: 'b',
      reason: 'source',
    });
  });
  it('writes the record and an escaped contact sheet', () => {
    const a = c('oak-<a>', 'ambientcg', 5);
    const b = c('oak-b', 'polyhaven', 6, ['not_tileable']);
    const decision = compareDecision(a, b);
    const record = compareRecord('oak-plank', a, b, decision);
    expect(record.group).toBe('oak-plank');
    expect(record.decision).toEqual({ winner: 'oak-<a>', reason: 'screen' });
    expect(record.candidates.map((x) => x.key)).toEqual(['oak-<a>', 'oak-b']);
    const html = compareSheet([{ group: 'oak-plank', a, b, decision }]);
    expect(html).toContain('oak-&lt;a&gt;');
    expect(html).not.toContain('oak-<a>');
    expect(html).toContain(`../objects/${sha('oak-b')}.webp`);
    expect(html.match(/width="256" height="256"/g)).toHaveLength(2);
  });
});

// ---------- end to end ----------
const selectionItem = (over: Partial<SurfaceSelectionItem> = {}): SurfaceSelectionItem => ({
  key: 'test-oak',
  source: 'ambientcg',
  upstreamId: 'WoodFloor901',
  leaf: 'parke',
  bucket: 'plank-medium',
  tier: 'mese-plank',
  nameTr: 'Meşe Parke <Doğal> & "Mat"',
  materials: ['meşe'],
  colours: ['kahverengi'],
  styleTags: ['doğal'],
  targets: ['FLOOR'],
  tags: ['wood', 'floor'],
  physicalSize: { x: 1, y: 1, unit: 'm' },
  scaleEvidence: 'stated',
  variants: [
    {
      key: 'koyu',
      nameTr: 'Koyu',
      colours: ['kahverengi'],
      kind: 'upstream',
      upstreamId: 'WoodFloor902',
    },
    {
      key: 'yesil',
      nameTr: 'Yeşil',
      colours: ['yeşil'],
      kind: 'recolour',
      hueShiftDeg: 120,
      chromaScale: 1,
    },
  ],
  review: { by: 'test', verdict: 'accept', note: '' },
  ...over,
});

async function writeFetched(
  root: string,
  o: {
    key: string;
    upstreamId: string;
    rgb: number[];
    px: number;
    variantOf?: string;
    physical?: boolean;
    /** Replaces the smooth tileable colour map (rev 4.2 step-down fixture). */
    colour?: Raw;
  },
) {
  const dir = join(root, 'ambientcg', o.key);
  await mkdir(dir, { recursive: true });
  const prefix = `${o.upstreamId}_2K-PNG`;
  const maps: [string, Buffer][] = [
    [`${prefix}_Color.png`, await png(o.colour ?? tileable(o.px, o.px, o.rgb))],
    [
      `${prefix}_NormalGL.png`,
      await png(rawOf(o.px, o.px, 3, (x) => [128 + Math.round(20 * wave(x, 64)), 128, 250])),
    ],
    [
      `${prefix}_Roughness.png`,
      await png(rawOf(o.px, o.px, 1, (x, y) => [140 + Math.round(30 * wave(y, 128))])),
    ],
    [`${prefix}_AmbientOcclusion.png`, await png(rawOf(o.px, o.px, 1, () => [230]))],
  ];
  const files = [];
  for (const [name, data] of maps) {
    await writeFile(join(dir, name), data);
    files.push({ name, sha256: sha(data), bytes: data.length, px: { w: o.px, h: o.px } });
  }
  const receipt = {
    source: 'ambientcg',
    upstreamId: o.upstreamId,
    key: o.key,
    url: `https://ambientcg.com/view?id=${o.upstreamId}`,
    fetchedAt: '2026-11-03T00:00:00.000Z',
    zipSha256: sha(o.upstreamId),
    files,
    skipped: [`${prefix}_NormalDX.png`],
    licence: 'CC0-1.0',
    termsUrl: 'https://docs.ambientcg.com/license/',
    termsPageSha256: sha('terms'),
    physicalSize: o.physical === false ? null : { x: 1, y: 1, unit: 'm', evidence: 'stated' },
    upstreamMeta: { file: 'upstream-meta.json', sha256: sha('meta') },
    ...(o.variantOf ? { variantOf: o.variantOf } : {}),
  };
  await writeFile(join(dir, 'receipt.json'), stableJson(receipt));
  return dir;
}

describe('deriveItem rev 4.2 step-down', () => {
  it('a recoloured variant of a stepped-down product is made from the source colour, not from the stepped-down encode', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'surface-stepdown-'));
    try {
      // Seamless (period 128 px divides 2048) high-entropy colour: over the 400 KiB cap at q85 after the 1024 px resize.
      const h = (x: number, y: number) => ((x * 73856093) ^ (y * 19349663)) >>> 0;
      const colour = rawOf(2048, 2048, 3, (x, y) => {
        // 2 × 2 source blocks, so the noise survives the 2048 → 1024 resize.
        const n = h(Math.floor(x / 2) % 64, Math.floor(y / 2) % 64);
        return [90 + (n % 140), 60 + ((n >>> 8) % 120), 30 + ((n >>> 16) % 90)];
      });
      const itemDir = await writeFetched(join(tmp, 'in'), {
        key: 'busy',
        upstreamId: 'Tiles901',
        rgb: [0, 0, 0],
        px: 2048,
        colour,
      });
      const v = {
        key: 'yesil',
        nameTr: 'Yeşil',
        colours: ['yeşil'],
        kind: 'recolour' as const,
        hueShiftDeg: 120,
        chromaScale: 1,
      };
      const res = await deriveItem({
        itemDir,
        selectionItem: selectionItem({ key: 'busy', upstreamId: 'Tiles901', variants: [v] }),
        out: join(tmp, 'out'),
      });
      if (!res.ok) throw new Error(res.failures.join(','));
      // The product colour map stepped down below q85 …
      expect(res.colorQualityStepDown.busy).toBeLessThan(SURFACE_ENCODING.color.quality);
      expect(res.item.maps.color.bytes).toBeLessThanOrEqual(SURFACE_ENCODING.color.capBytes);
      // … and the variant equals encodeColour(recolour(source colour raw, v)), the source raw being the 1024 px resize with AO baked.
      const src = await resizeMap(await png(colour), DERIVE_PX);
      const ao = await resizeMap(await png(rawOf(2048, 2048, 1, () => [230])), DERIVE_PX, {
        channels: 1,
      });
      const expected = await encodeColour(recolour(bakeAo(src, ao), v));
      expect(res.item.variants[0]!.color.sha256).toBe(expected.map.sha256);
      // Not from the stepped-down encode: recolouring its decode gives a different map.
      const fromEncoded = await encodeColour(
        recolour(
          await decodeRgb(
            await readFile(join(tmp, 'out', 'objects', `${res.item.maps.color.sha256}.webp`)),
          ),
          v,
        ),
      );
      expect(fromEncoded.map.sha256).not.toBe(expected.map.sha256);
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  }, 120_000);
});

describe('deriveItem', () => {
  let tmp: string;
  let set: SurfaceSet;
  let item: DerivedSurfaceItem;
  beforeAll(async () => {
    tmp = await mkdtemp(join(tmpdir(), 'surface-derive-'));
  });
  afterAll(async () => {
    await rm(tmp, { recursive: true, force: true });
  });

  it('derives, writes derive.json + objects, and the set builds from it', async () => {
    const fetchRoot = join(tmp, 'in');
    const out = join(tmp, 'out');
    const itemDir = await writeFetched(fetchRoot, {
      key: 'test-oak',
      upstreamId: 'WoodFloor901',
      rgb: [170, 115, 70],
      px: 2048,
    });
    const darkDir = await writeFetched(fetchRoot, {
      key: 'koyu',
      upstreamId: 'WoodFloor902',
      rgb: [90, 60, 40],
      px: 2048,
      variantOf: 'test-oak',
    });
    const sel = selectionItem();
    const args = { itemDir, selectionItem: sel, variantDirs: { koyu: darkDir }, out };
    const res = await deriveItem(args);
    if (!res.ok) throw new Error(res.failures.join(','));
    item = res.item;
    const onDisk = JSON.parse(
      await readFile(join(out, 'ambientcg', 'test-oak', 'derive.json'), 'utf8'),
    );
    expect(onDisk).toEqual(item);
    expect(item.colorChanges).toBe('resized to 1024 px, AO baked into colour, WebP');
    expect(item.physicalSize).toEqual({ x: 1, y: 1, unit: 'm', evidence: 'stated' });
    expect(item.maps.color).toMatchObject({ width: 1024, height: 1024 });
    expect(item.variants.map((v) => [v.key, v.changes])).toEqual([
      ['koyu', 'resized to 1024 px, AO baked into colour, WebP'],
      [
        'yesil',
        'resized to 1024 px, AO baked into colour, WebP, recoloured (Lab hue/chroma shift)',
      ],
    ]);
    for (const s of [
      item.maps.color.sha256,
      item.maps.normal.sha256,
      item.maps.roughness.sha256,
      item.thumbnail.sha256,
      ...item.variants.flatMap((v) => [v.color.sha256, v.thumbnail.sha256]),
    ]) {
      const bytes = await readFile(join(out, 'objects', `${s}.webp`));
      expect(sha(bytes)).toBe(s);
    }
    // Deterministic: a second run into the same root writes byte-equal files (no conflict).
    const again = await deriveItem(args);
    expect(again.ok && again.item).toEqual(item);

    set = buildTexturedSet(
      [
        {
          ...sel,
          variants: sel.variants!.map((v) => ({
            key: v.key,
            nameTr: v.nameTr,
            colours: v.colours,
          })),
        },
      ],
      {
        'ambientcg:test-oak': item,
      },
    );
    expect(set.records).toHaveLength(1);
    expect(set.records[0]!.variants!.map((v) => v.key)).toEqual(['koyu', 'yesil']);
    expect(set.records[0]!.spec).toMatchObject({ repeatWidth: 1, repeatHeight: 1 });
  }, 60_000);

  it('the sample sheet lists thumbnails, price, variants and escapes text', () => {
    const html = surfaceSampleSheet(set);
    const r = set.records[0]!;
    expect(html).toContain('Meşe Parke &lt;Doğal&gt; &amp; &quot;Mat&quot;');
    expect(html).not.toContain('<Doğal>');
    expect(html).toContain(`../objects/${r.images[0]!.sha256}.webp`);
    expect(html).toContain(`../objects/${r.images[2]!.sha256}.webp`);
    expect(html).toContain('TL/m² (tahmini)');
    expect(html).toContain('meşe plank');
    expect(html).toContain('1 m × 1 m');
    expect(html).toContain('Yeşil');
    expect(html).toContain('İmza');
  });

  it('drops an item that fails a screen and writes nothing', async () => {
    const fetchRoot = join(tmp, 'in-small');
    const out = join(tmp, 'out-small');
    const itemDir = await writeFetched(fetchRoot, {
      key: 'small',
      upstreamId: 'Tiles901',
      rgb: [200, 200, 200],
      px: 512,
      physical: false,
    });
    const res = await deriveItem({
      itemDir,
      selectionItem: selectionItem({
        key: 'small',
        upstreamId: 'Tiles901',
        variants: [],
        physicalSize: { x: 0.6, y: 0.3, unit: 'm' },
        scaleEvidence: 'measured',
        scaleNote: 'tile pitch',
      }),
      out,
    });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.failures).toEqual(['aspect_mismatch', 'source_too_small']);
    expect(existsSync(join(out, 'ambientcg', 'small', 'derive.json'))).toBe(false);
    expect(existsSync(join(out, 'objects'))).toBe(false);
    // Review item 1: a derive.json an earlier (passing) run left behind is removed when the item now fails.
    await mkdir(join(out, 'ambientcg', 'small'), { recursive: true });
    await writeFile(join(out, 'ambientcg', 'small', 'derive.json'), '{"stale":true}');
    const again = await deriveItem({
      itemDir,
      selectionItem: selectionItem({
        key: 'small',
        upstreamId: 'Tiles901',
        variants: [],
        physicalSize: { x: 0.6, y: 0.3, unit: 'm' },
        scaleEvidence: 'measured',
        scaleNote: 'tile pitch',
      }),
      out,
    });
    expect(again.ok).toBe(false);
    expect(existsSync(join(out, 'ambientcg', 'small', 'derive.json'))).toBe(false);
  });

  it('security review L3/L4: untrusted decodes are bounded; integrity gaps come from the receipt', async () => {
    expect(UNTRUSTED_DECODE).toEqual({ limitInputPixels: 8192 * 8192, failOn: 'error' });
    const big = await sharp({
      create: { width: 8200, height: 8200, channels: 3, background: { r: 1, g: 2, b: 3 } },
    })
      .png({ compressionLevel: 1 })
      .toBuffer();
    await expect(resizeMap(big)).rejects.toThrow(/pixel limit|exceeds/i);
    const truncated = (await png(flatNormal(64, 64))).subarray(0, 60);
    await expect(resizeMap(truncated)).rejects.toThrow();
    const base = {
      source: 'ambientcg',
      upstreamId: 'X',
      key: 'x',
      url: 'https://ambientcg.com/view?id=X',
      zipSha256: null,
      files: [],
      licence: 'CC0-1.0',
      physicalSize: null,
    } as const;
    expect(integrityGaps({ ...base })).toEqual(['integrity_unknown']);
    expect(integrityGaps({ ...base, integrity: { assetIdChecked: true } })).toEqual([]);
    expect(integrityGaps({ ...base, integrity: { assetIdChecked: false } })).toEqual([
      'asset_id_unchecked',
    ]);
    expect(integrityGaps({ ...base, integrity: { md5Unverified: ['a.png'] } })).toEqual([
      'md5_unverified:a.png',
    ]);
  });

  it('refuses an upstream variant whose normal or roughness differ', async () => {
    const fetchRoot = join(tmp, 'in-var');
    const out = join(tmp, 'out-var');
    const itemDir = await writeFetched(fetchRoot, {
      key: 'test-oak',
      upstreamId: 'WoodFloor901',
      rgb: [170, 115, 70],
      px: 2048,
    });
    const darkDir = await writeFetched(fetchRoot, {
      key: 'koyu',
      upstreamId: 'WoodFloor902',
      rgb: [90, 60, 40],
      px: 2048,
    });
    // Replace the variant's roughness with a different map (and fix its receipt).
    const rName = 'WoodFloor902_2K-PNG_Roughness.png';
    const other = await png(rawOf(2048, 2048, 1, () => [90]));
    await writeFile(join(darkDir, rName), other);
    const receipt = JSON.parse(await readFile(join(darkDir, 'receipt.json'), 'utf8'));
    for (const f of receipt.files)
      if (f.name === rName) Object.assign(f, { sha256: sha(other), bytes: other.length });
    await writeFile(join(darkDir, 'receipt.json'), stableJson(receipt));
    const res = await deriveItem({
      itemDir,
      selectionItem: selectionItem({ variants: [selectionItem().variants![0]!] }),
      variantDirs: { koyu: darkDir },
      out,
    });
    expect(res.ok ? [] : res.failures).toEqual(['variant_maps_not_shared:koyu']);
  }, 60_000);
});

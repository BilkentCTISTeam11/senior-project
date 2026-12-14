import { describe, expect, it } from 'vitest';
import {
  ALBEDO_RECOVERY_FLOOR,
  BAKE_BLACK_LEVEL,
  BAKE_LOG_DELTA,
  BAKE_OCCLUDED_SHARE,
  computeBakeExposure,
} from '../bake/atlasRasterizer';
import {
  autoExposure,
  BLACK_LEVEL,
  boxMean3,
  cappedKeyWeights,
  EXPOSURE_KEY,
  type HdrImage,
  KEY_ALBEDO_FLOOR,
  KEY_GRID_LONG,
  KEY_GRID_SHORT,
  KEY_IMAGE_ALBEDO,
  KEY_OCCLUDED_SHARE,
  KEY_SAMPLE_GLOSSY,
  KEY_SAMPLE_SHELL,
  KEY_WEIGHT_CAP,
  keyGridPixel,
  keySampleGrid,
  keySampleIndices,
  type KeySamples,
  LOG_DELTA,
  logAverageLuminance,
  MIN_KEY_SAMPLES,
  nightShare,
  pictureExposure,
  shellKeyLux,
} from './exposure';

/**
 * S7-07c Part B: the pure half of Render's night exposure (shell key, L̄_shell, fallback chain). Pictures are built so each
 * sample sits in its own uniform 3 × 3 block: the box mean is the block's radiance exactly.
 */
interface Spec {
  /** Linear RGB radiance of the sample's block (nits). */
  L: [number, number, number];
  albedo?: [number, number, number];
  weight?: number;
  flags?: number;
}

const COLS = 16;
function field(specs: Spec[], extraRows = 0, extra?: (data: Float32Array, width: number, firstRow: number) => void): { image: HdrImage; samples: KeySamples } {
  const rows = Math.ceil(specs.length / COLS);
  const width = COLS * 3;
  const height = rows * 3 + extraRows;
  const data = new Float32Array(width * height * 4);
  for (let i = 3; i < data.length; i += 4) data[i] = 1;
  const pixel = new Uint32Array(specs.length);
  const albedo = new Float32Array(specs.length * 3);
  const weight = new Float32Array(specs.length);
  const flags = new Uint8Array(specs.length);
  specs.forEach((s, i) => {
    const bx = (i % COLS) * 3;
    const by = Math.floor(i / COLS) * 3;
    for (let dy = 0; dy < 3; dy++) for (let dx = 0; dx < 3; dx++) data.set(s.L, ((by + dy) * width + bx + dx) * 4);
    pixel[i] = (by + 1) * width + bx + 1;
    albedo.set(s.albedo ?? [0.5, 0.5, 0.5], i * 3);
    weight[i] = s.weight ?? 1;
    flags[i] = s.flags ?? KEY_SAMPLE_SHELL;
  });
  extra?.(data, width, rows * 3);
  return { image: { data, width, height }, samples: { count: specs.length, rays: specs.length, pixel, albedo, weight, flags } };
}
const all = (n: number) => Uint32Array.from({ length: n }, (_, i) => i);
const uniform = (n: number, s: Spec): Spec[] => Array.from({ length: n }, () => ({ ...s, L: [...s.L] as Spec['L'] }));
/** Radiance of a grey surface of albedo ρ under E lux. */
const radiance = (lux: number, rho = 0.5): [number, number, number] => {
  const l = (rho * lux) / Math.PI;
  return [l, l, l];
};

describe('S7-07c key grid', () => {
  it('64 × 36 for a landscape picture, swapped for a portrait one, never more cells than pixels; row 0 = top', () => {
    expect(keySampleGrid(1920, 1080)).toEqual({ width: 1920, height: 1080, cols: KEY_GRID_LONG, rows: KEY_GRID_SHORT });
    expect(keySampleGrid(1080, 1920)).toEqual({ width: 1080, height: 1920, cols: KEY_GRID_SHORT, rows: KEY_GRID_LONG });
    expect(keySampleGrid(20, 10)).toEqual({ width: 20, height: 10, cols: 20, rows: 10 });
    const grid = keySampleGrid(1280, 720);
    expect(keyGridPixel(grid, 0, 0)).toEqual({ x: 10, y: 10 });
    expect(keyGridPixel(grid, grid.cols - 1, grid.rows - 1)).toEqual({ x: 1270, y: 710 });
  });
});

describe('S7-07c shellKeyLux (the bake key on Render pixels)', () => {
  it('shares its guards with the bake: log delta, black level, albedo floor and occlusion share are the same numbers', () => {
    expect(LOG_DELTA).toBe(BAKE_LOG_DELTA);
    expect(BLACK_LEVEL).toBe(BAKE_BLACK_LEVEL);
    expect(KEY_ALBEDO_FLOOR).toBe(ALBEDO_RECOVERY_FLOOR);
    expect(KEY_OCCLUDED_SHARE).toBe(BAKE_OCCLUDED_SHARE);
  });

  it('a uniform field (L, ρ) gives π·L/ρ, and L̄ is L', () => {
    const { image, samples } = field(uniform(40, { L: radiance(80, 0.6), albedo: [0.6, 0.6, 0.6] }));
    const key = shellKeyLux(image, samples, all(40))!;
    expect(key.keyLux).toBeCloseTo(80, 4);
    expect(key.logLuminance).toBeCloseTo((0.6 * 80) / Math.PI, 5);
    expect(key.count).toBe(40);
  });

  it('parity: the same irradiance field and weights give the bake key (computeBakeExposure) within 1e-9', () => {
    const specs: Spec[] = [];
    for (let i = 0; i < 64; i++) {
      const lux = i % 13 === 0 ? 0.002 : 10 + ((i * 37) % 90); // a few occluded samples
      const rho: [number, number, number] = [0.2 + (i % 5) * 0.1, 0.3 + (i % 3) * 0.15, 0.1 + (i % 7) * 0.08];
      specs.push({ L: rho.map((r) => (r * lux) / Math.PI) as Spec['L'], albedo: rho, weight: 0.5 + (i % 4) * 0.4 });
    }
    const { image, samples } = field(specs);
    // The bake reads the same radiance and albedo, recovered with the same rule (kept in doubles: the bake's own float32
    // storage would add ~1e-7 of rounding that is not part of the rule).
    const irr = new Float64Array(64 * 3);
    for (let i = 0; i < 64; i++)
      for (let c = 0; c < 3; c++) irr[i * 3 + c] = (Math.PI * image.data[samples.pixel[i]! * 4 + c]!) / Math.max(ALBEDO_RECOVERY_FLOOR, samples.albedo[i * 3 + c]!);
    const bake = computeBakeExposure({ irr: irr as unknown as Float32Array, valid: new Uint8Array(64).fill(1) }, 'night', samples.weight);
    const key = shellKeyLux(image, samples, all(64))!;
    expect(Math.abs(key.keyLux - bake.keyIrradiance)).toBeLessThan(1e-9);
    expect(key.count).toBe(64 - 5); // the five occluded samples are dropped by both
    expect(bake.adaptation).toBe(nightShare(key.keyLux));
  });

  it('drops samples under 1 % of the weighted mean (occluded), so a few black corners do not halve the key', () => {
    const lit = uniform(40, { L: radiance(50) });
    const withDark = [...lit, ...uniform(8, { L: radiance(0.01) })];
    const a = shellKeyLux(field(lit).image, field(lit).samples, all(40))!;
    const b = field(withDark);
    const keyed = shellKeyLux(b.image, b.samples, all(48))!;
    expect(keyed.keyLux).toBeCloseTo(a.keyLux, 6);
    expect(keyed.count).toBe(40);
  });

  it('weights matter, and one huge weight is capped at 8 × the median', () => {
    const specs = [...uniform(32, { L: radiance(20), weight: 1 }), ...uniform(32, { L: radiance(200), weight: 3 })];
    const { image, samples } = field(specs);
    const weighted = shellKeyLux(image, samples, all(64))!.keyLux;
    expect(weighted).toBeCloseTo(Math.exp((Math.log(20) + 3 * Math.log(200)) / 4), 2);
    expect(Array.from(cappedKeyWeights(new Float32Array([1, 1, 2, 1000]), [0, 1, 2, 3]))).toEqual([1, 1, 2, KEY_WEIGHT_CAP * 1.5]);
    // A single near sample with a giant weight cannot run the key.
    const giant = field([...uniform(40, { L: radiance(30) }), { L: radiance(3000), weight: 1e6 }]);
    const key = shellKeyLux(giant.image, giant.samples, all(41))!.keyLux;
    // Capped to 8 (the median is 1): 8 / 48 of the log weight, not ~100 % (which would read ~3000 lx).
    expect(key).toBeCloseTo(Math.exp((40 * Math.log(30) + 8 * Math.log(3000)) / 48), 1);
    expect(key).toBeLessThan(100);
  });

  it('null for fewer than 32 kept samples and for a black field; NaN pixels and albedos do not poison it', () => {
    const few = field(uniform(MIN_KEY_SAMPLES - 1, { L: radiance(50) }));
    expect(shellKeyLux(few.image, few.samples, all(MIN_KEY_SAMPLES - 1))).toBeNull();
    const black = field(uniform(40, { L: [0, 0, 0] }));
    expect(shellKeyLux(black.image, black.samples, all(40))).toBeNull();
    const specs = uniform(40, { L: radiance(60) });
    specs[3] = { L: [NaN, NaN, NaN] };
    specs[4] = { L: radiance(60, 0.75), albedo: [NaN, NaN, NaN] }; // read with 0.75
    const { image, samples } = field(specs);
    const key = shellKeyLux(image, samples, all(40))!;
    expect(key.keyLux).toBeCloseTo(60, 3);
    expect(key.count).toBe(39);
  });

  it('box mean: a 3 × 3 average, the edges average the pixels that exist', () => {
    const data = new Float32Array(3 * 2 * 4);
    for (let i = 0; i < 6; i++) data.set([i, 0, 0, 1], i * 4);
    const out: [number, number, number] = [0, 0, 0];
    expect(boxMean3({ data, width: 3, height: 2 }, 0, out)[0]).toBeCloseTo((0 + 1 + 3 + 4) / 4, 9);
    expect(boxMean3({ data, width: 3, height: 2 }, 4, out)[0]).toBeCloseTo((0 + 1 + 2 + 3 + 4 + 5) / 6, 9);
  });
});

describe('S7-07c key sources (S3 / S4)', () => {
  const flagged = (shell: number, shellGlossy: number, hits: number, hitsGlossy = 0) => {
    const f: number[] = [
      ...Array<number>(shell).fill(KEY_SAMPLE_SHELL),
      ...Array<number>(shellGlossy).fill(KEY_SAMPLE_SHELL | KEY_SAMPLE_GLOSSY),
      ...Array<number>(hits).fill(0),
      ...Array<number>(hitsGlossy).fill(KEY_SAMPLE_GLOSSY),
    ];
    return { count: f.length, rays: f.length, pixel: new Uint32Array(f.length), albedo: new Float32Array(f.length * 3), weight: new Float32Array(f.length).fill(1), flags: Uint8Array.from(f) };
  };
  it('the sets: shell without glossy, shell with glossy, every diffuse hit; empty under 32', () => {
    expect(keySampleIndices(flagged(40, 10, 5), 'shell')).toHaveLength(40);
    expect(keySampleIndices(flagged(20, 20, 5), 'shell')).toHaveLength(0);
    expect(keySampleIndices(flagged(20, 20, 5), 'shell-glossy')).toHaveLength(40);
    expect(keySampleIndices(flagged(10, 10, 5), 'shell-glossy')).toHaveLength(0);
    expect(keySampleIndices(flagged(10, 10, 30, 9), 'hits')).toHaveLength(40);
    expect(keySampleIndices(flagged(5, 0, 10, 50), 'hits')).toHaveLength(0);
  });

  it('the glossy relaxation is decided after the occlusion drop: 40 diffuse shell samples of which 10 occluded use the glossy ones too, not the furniture', () => {
    const specs: Spec[] = [
      ...uniform(30, { L: radiance(40) }),
      ...uniform(10, { L: radiance(0.01) }), // occluded: dropped by the 1 % floor
      ...uniform(20, { L: radiance(60), flags: KEY_SAMPLE_SHELL | KEY_SAMPLE_GLOSSY }),
      ...uniform(40, { L: radiance(400), flags: 0 }), // furniture, much brighter: must not be used
    ];
    const { image, samples } = field(specs);
    const info = pictureExposure(image, true, samples);
    expect(info.source).toBe('shell');
    expect(info.samples).toBe(50);
    expect(info.keyLux).toBeCloseTo(Math.exp((30 * Math.log(40) + 20 * Math.log(60)) / 50), 2);
  });
});

describe('S7-07c pictureExposure (B2: night normalised by the shell)', () => {
  it('day: exactly the automatic exposure, whatever samples there are', () => {
    const { image, samples } = field(uniform(40, { L: radiance(30) }));
    expect(pictureExposure(image, false, samples)).toEqual({ mode: 'day', source: 'image', exposure: autoExposure(image), share: 1, samples: 0, keyLux: null, shellLuminance: null });
  });

  it('night with shell samples: 0.18 · nightShare(E_key) / L̄_shell; a dim room is darker and a bright one brighter than its day', () => {
    for (const lux of [30, 600]) {
      // 48 samples fill whole rows: the picture is all wall, so its day exposure is the wall's.
      const { image, samples } = field(uniform(48, { L: radiance(lux) }));
      const info = pictureExposure(image, true, samples);
      const share = nightShare(lux)!;
      expect(info).toMatchObject({ mode: 'night', source: 'shell', samples: 48 });
      expect(info.share).toBeCloseTo(share, 5); // the key is read from float32 radiance
      expect(info.keyLux).toBeCloseTo(lux, 3);
      expect(info.exposure).toBeCloseTo((EXPOSURE_KEY * info.share) / info.shellLuminance!, 12);
      // The shell's displayed log-average lands at 0.18 · share.
      expect(info.exposure * info.shellLuminance!).toBeCloseTo(EXPOSURE_KEY * info.share, 12);
      // Against the day of the same picture: darker below 150 lx, brighter above.
      if (lux < 150) expect(info.exposure).toBeLessThan(autoExposure(image));
      else expect(info.exposure).toBeGreaterThan(autoExposure(image));
    }
  });

  it('dark-window regression: a dark night window in frame does not change the wall exposure (the image estimate would)', () => {
    const walls = uniform(40, { L: radiance(40) });
    const plain = field(walls);
    // The same walls with ten rows of night window (0.006 nits) under them, which are not samples.
    const windowed = field(walls, 30, (data, width, first) => {
      for (let y = first; y < first + 30; y++) for (let x = 0; x < width; x++) data.set([0.006, 0.006, 0.008], (y * width + x) * 4);
    });
    const a = pictureExposure(plain.image, true, plain.samples);
    const b = pictureExposure(windowed.image, true, windowed.samples);
    expect(b.source).toBe('shell');
    expect(b.exposure).toBeCloseTo(a.exposure, 9);
    // What the picture-wide estimate would have done: brighten the walls a lot.
    expect(autoExposure(windowed.image) / autoExposure(plain.image)).toBeGreaterThan(3);
  });

  it('too few shell samples: every diffuse hit; too few of those: the picture estimate auto · share (never silently 1); black: share 1, said so', () => {
    const hits = field([...uniform(10, { L: radiance(100) }), ...uniform(30, { L: radiance(100), flags: 0 })]);
    const viaHits = pictureExposure(hits.image, true, hits.samples);
    expect(viaHits).toMatchObject({ source: 'hits', samples: 40 });
    expect(viaHits.share).toBeCloseTo(nightShare(100)!, 6);

    const sparse = field(uniform(10, { L: radiance(20) }));
    for (const samples of [sparse.samples, null]) {
      const info = pictureExposure(sparse.image, true, samples);
      const estimate = (Math.PI * logAverageLuminance(sparse.image)) / KEY_IMAGE_ALBEDO;
      expect(info).toMatchObject({ mode: 'night', source: 'image', samples: 0, shellLuminance: null });
      expect(info.keyLux).toBeCloseTo(estimate, 9);
      expect(info.share).toBeCloseTo(nightShare(estimate)!, 9);
      expect(info.share).not.toBe(1);
      expect(info.exposure).toBeCloseTo(autoExposure(sparse.image) * info.share, 9);
    }

    const black = field(uniform(40, { L: [0, 0, 0] }));
    expect(pictureExposure(black.image, true, black.samples)).toMatchObject({ source: 'black', share: 1, exposure: 1, keyLux: null });
  });

  it('moon-only night (owner D5): the law applies literally, a dim room at share 0.15', () => {
    const { image, samples } = field(uniform(40, { L: radiance(0.03, 0.6), albedo: [0.6, 0.6, 0.6] }));
    const info = pictureExposure(image, true, samples);
    expect(info.source).toBe('shell');
    expect(info.share).toBe(0.15);
    expect(info.exposure * info.shellLuminance!).toBeCloseTo(EXPOSURE_KEY * 0.15, 9);
  });

  it('stability: two previews of the same view with different noise give exposures within 2 %', () => {
    const noisy = (seed: number) =>
      field(
        Array.from({ length: 64 }, (_, i) => {
          const n = 1 + 0.15 * Math.sin(seed * 12.9898 + i * 78.233); // ±15 % per-sample noise
          return { L: radiance(45 * n) };
        }),
      );
    const a = noisy(1);
    const b = noisy(2);
    const ea = pictureExposure(a.image, true, a.samples).exposure;
    const eb = pictureExposure(b.image, true, b.samples).exposure;
    expect(Math.abs(ea - eb) / ea).toBeLessThan(0.02);
  });
});
